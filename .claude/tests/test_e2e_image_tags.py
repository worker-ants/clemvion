"""Guard: each worktree builds and runs its own e2e images.

Why this exists — 2026-12-26 22:17. Two worktrees ran `make e2e-test` at about the
same time. Both built `clemvion-e2e/backend:latest`, the later build took the tag,
and the earlier run started its backend container from the other worktree's code.
The run failed on a column that did not exist in its own branch (CLE-T-R38T88).
Containers, volumes and networks were already separated by the compose project
name; the image tag was the one thing still shared.

Each assertion names one way the sharing can come back:

  1. a service that is built has an `image:` whose tag is not the project name;
  2. `make e2e-down` removes a different set of images than the ones compose
     builds, so a renamed or added service would leave its image behind;
  3. `e2e.yml` calls compose without the project name the Makefile uses. The build
     step would then tag images that the test step never looks at, and the
     failure-log step would read an empty project;
  4. `make e2e-prune` skips the images when no compose project is left. After
     `e2e-down` a project is gone from `docker compose ls`, so images left behind
     by an interrupted run could never be removed.

The compose file is read with a YAML parser and the Makefile by asking make itself,
not by matching their text. `e2e-prune` runs for real against a fake `docker`.
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

from _harness import REPO_ROOT

E2E_COMPOSE = REPO_ROOT / "docker-compose.e2e.yml"
MAKEFILE = REPO_ROOT / "Makefile"
E2E_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "e2e.yml"

# compose always fills COMPOSE_PROJECT_NAME: from `-p`, else from the shell variable,
# else from the directory name. `latest` is only a fallback.
PROJECT_TAG = "${COMPOSE_PROJECT_NAME:-latest}"
IMAGE = re.compile(r"(?P<name>clemvion-e2e/[a-z0-9-]+):(?P<tag>.+)")

# Answers `compose ls` and `image ls` from files and writes down every call.
FAKE_DOCKER = """#!/bin/sh
here=$(dirname "$0")
echo "$*" >> "$here/calls"
case "$1 $2" in
  "compose ls") cat "$here/projects" ;;
  "image ls") cat "$here/images" ;;
esac
"""


def built_services() -> dict[str, str]:
    """`{service: image}` for the compose services that have a `build:`."""
    services = yaml.safe_load(E2E_COMPOSE.read_text(encoding="utf-8"))["services"]
    return {
        name: body.get("image", "")
        for name, body in services.items()
        if "build" in body
    }


def built_image_names() -> set[str]:
    names = set()
    for service, image in built_services().items():
        match = IMAGE.fullmatch(image)
        if match is None:
            raise AssertionError(f"{service}: unexpected image {image!r}")
        names.add(match["name"])
    return names


def e2e_down_recipe(*make_args: str, cwd: Path = REPO_ROOT) -> list[str]:
    """The commands `make e2e-down` would run.

    The target is fixed on purpose. `make -n` still runs every recipe line that holds
    `$(MAKE)`, so `make -n e2e-test` starts a real e2e run. `e2e-down` has no such line.
    """
    env = {k: v for k, v in os.environ.items() if k != "COMPOSE_PROJECT"}
    return subprocess.run(
        ["make", "-n", "-f", str(MAKEFILE), "e2e-down", *make_args],
        cwd=cwd,
        env=env,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.splitlines()


def compose_project_of(call: str) -> str | None:
    match = re.search(r" -p (\S+)", call)
    return match[1] if match else None


def makefile_ci_project() -> str:
    """The project name make picks in a checkout directory named `clemvion`, as in CI."""
    with tempfile.TemporaryDirectory() as tmp:
        checkout = Path(tmp) / "clemvion"
        checkout.mkdir()
        recipe = e2e_down_recipe(cwd=checkout)
    names = {compose_project_of(line) for line in recipe if "docker compose" in line}
    if len(names) != 1 or None in names:
        raise AssertionError(f"expected one project name, got {names}")
    return names.pop()


def workflow_compose_calls() -> list[str]:
    jobs = yaml.safe_load(E2E_WORKFLOW.read_text(encoding="utf-8"))["jobs"]
    return [
        line.strip()
        for job in jobs.values()
        for step in job.get("steps", [])
        for line in str(step.get("run", "")).splitlines()
        if line.strip().startswith("docker compose ")
    ]


class E2eImageTags(unittest.TestCase):
    def test_reads_the_services_that_are_built(self):
        # An empty dict would make the assertions below pass on nothing.
        self.assertGreaterEqual(len(built_services()), 4)

    def test_every_built_image_is_tagged_with_the_project_name(self):
        for service, image in built_services().items():
            with self.subTest(service=service):
                match = IMAGE.fullmatch(image)
                self.assertIsNotNone(match, f"unexpected image {image!r}")
                self.assertEqual(match["tag"], PROJECT_TAG)

    def test_e2e_down_removes_exactly_the_images_compose_builds(self):
        project = "clemvion-e2e-some-worktree"
        recipe = e2e_down_recipe(f"COMPOSE_PROJECT={project}")
        downs = [line for line in recipe if " down " in line]
        self.assertEqual([compose_project_of(line) for line in downs], [project])
        removals = [line for line in recipe if "docker image rm" in line]
        self.assertEqual(len(removals), 1, removals)
        self.assertEqual(
            set(re.findall(r"clemvion-e2e/\S+", removals[0])),
            {f"{name}:{project}" for name in built_image_names()},
        )

    def test_ci_uses_the_project_name_the_makefile_uses(self):
        calls = workflow_compose_calls()
        self.assertTrue(calls, "no compose call found in e2e.yml")
        expected = makefile_ci_project()
        for call in calls:
            with self.subTest(call=call):
                self.assertEqual(compose_project_of(call), expected)


@unittest.skipUnless(shutil.which("jq"), "make e2e-prune needs jq")
class E2ePrune(unittest.TestCase):
    def prune(self, projects: str, images: str | None) -> list[str]:
        """Run `make e2e-prune` with a fake `docker` and return the calls it got.

        `images=None` makes `image ls` fail, as it does when the daemon is down.
        """
        with tempfile.TemporaryDirectory() as tmp:
            fake = Path(tmp) / "docker"
            fake.write_text(FAKE_DOCKER, encoding="utf-8")
            fake.chmod(0o755)
            (Path(tmp) / "projects").write_text(projects, encoding="utf-8")
            if images is not None:
                (Path(tmp) / "images").write_text(images, encoding="utf-8")
            path = f"{tmp}{os.pathsep}{os.environ['PATH']}"
            # The real `docker` must be out of reach: this target deletes things.
            self.assertEqual(shutil.which("docker", path=path), str(fake))
            subprocess.run(
                ["make", "-f", str(MAKEFILE), "e2e-prune"],
                cwd=REPO_ROOT,
                env={**os.environ, "PATH": path},
                check=True,
                capture_output=True,
                text=True,
            )
            return (Path(tmp) / "calls").read_text(encoding="utf-8").splitlines()

    def test_removes_images_when_no_project_is_left(self):
        calls = self.prune("[]", "clemvion-e2e/backend:a\nclemvion-e2e/migrate:b\n")
        self.assertIn("image rm clemvion-e2e/backend:a clemvion-e2e/migrate:b", calls)
        self.assertFalse([call for call in calls if " down " in call], calls)

    def test_only_touches_e2e_projects_and_images(self):
        calls = self.prune(
            '[{"Name":"clemvion"},{"Name":"clemvion-e2e"},'
            '{"Name":"clemvion-e2e-a"},{"Name":"other-clemvion-e2e-b"}]',
            "clemvion-e2e/backend:a\n",
        )
        self.assertIn("compose ls -a --format json", calls)
        downs = [compose_project_of(call) for call in calls if " down " in call]
        self.assertEqual(downs, ["clemvion-e2e", "clemvion-e2e-a"])
        listings = [call for call in calls if call.startswith("image ls")]
        self.assertEqual(len(listings), 1, listings)
        self.assertIn("--filter reference=clemvion-e2e/* ", listings[0])

    def test_nothing_to_remove_is_not_a_failure(self):
        calls = self.prune("[]", "")
        self.assertFalse([call for call in calls if call.startswith("image rm")], calls)

    def test_fails_when_images_cannot_be_listed(self):
        with self.assertRaises(subprocess.CalledProcessError) as caught:
            self.prune("[]", None)
        self.assertNotIn("image 없음", caught.exception.stdout)


if __name__ == "__main__":
    unittest.main()
