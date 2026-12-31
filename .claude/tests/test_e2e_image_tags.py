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
     failure-log step would read an empty project.

The compose file is read with a YAML parser and the Makefile by asking make itself
(`make -n` prints the recipe without running it), not by matching their text.
"""
from __future__ import annotations

import re
import subprocess
import unittest

import yaml

from _harness import REPO_ROOT

E2E_COMPOSE = REPO_ROOT / "docker-compose.e2e.yml"
MAKEFILE = REPO_ROOT / "Makefile"
E2E_WORKFLOW = REPO_ROOT / ".github" / "workflows" / "e2e.yml"

# compose fills COMPOSE_PROJECT_NAME from `-p`. `latest` is only reached by a direct
# `docker build`, which has no project.
PROJECT_TAG = "${COMPOSE_PROJECT_NAME:-latest}"
IMAGE = re.compile(r"(?P<name>clemvion-e2e/[a-z0-9-]+):(?P<tag>.+)")
# A clone directory named `clemvion` (the CI checkout) gets this project name.
CI_PROJECT = "clemvion-e2e"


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


def make_dry_run(target: str, project: str) -> str:
    return subprocess.run(
        ["make", "-n", "-f", str(MAKEFILE), target, f"COMPOSE_PROJECT={project}"],
        cwd=REPO_ROOT,
        check=True,
        capture_output=True,
        text=True,
    ).stdout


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
        removals = [
            line
            for line in make_dry_run("e2e-down", project).splitlines()
            if "docker image rm" in line
        ]
        self.assertEqual(len(removals), 1, removals)
        self.assertEqual(
            set(re.findall(r"clemvion-e2e/\S+", removals[0])),
            {f"{name}:{project}" for name in built_image_names()},
        )

    def test_ci_uses_the_project_name_the_makefile_uses(self):
        calls = workflow_compose_calls()
        self.assertTrue(calls, "no compose call found in e2e.yml")
        for call in calls:
            with self.subTest(call=call):
                match = re.search(r" -p (\S+)", call)
                self.assertIsNotNone(match, "compose call without -p")
                self.assertEqual(match[1], CI_PROJECT)


if __name__ == "__main__":
    unittest.main()
