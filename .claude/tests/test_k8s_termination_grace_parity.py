"""Guard: the backend pod's `terminationGracePeriodSeconds` follows `SIGTERM_GRACE_MS`.

Why this exists — CLE-T-XB6J60 (2026-11-06). On SIGTERM the backend refuses new
executions and waits up to `SIGTERM_GRACE_MS` for in-flight node executions,
then marks what is left `failed` + `SERVER_INTERRUPTED` (CLE-EXEC-RECOVERY
「안전 종료」). Kubernetes sends SIGKILL once `terminationGracePeriodSeconds`
has passed. The manifests set neither value, so both were 30 seconds and the
pod could be killed before the backend finished marking the interrupted rows.
CLE-EXEC-RECOVERY's environment table fixes the relation:

    terminationGracePeriodSeconds = ceil(SIGTERM_GRACE_MS / 1000) + 5

The two values live in different files (`k8s/base/configmap.yaml` and
`k8s/base/backend-deployment.yaml`) and an overlay may patch either one alone.
Nothing fails at runtime when they drift — the pod just gets SIGKILL early — so
this test is the only place the drift is visible.

What it checks, read with a YAML parser:

  1. the base ConfigMap `backend-config` declares `SIGTERM_GRACE_MS` as a
     positive integer string;
  2. the base Deployment `backend` sets `terminationGracePeriodSeconds` by the
     formula above;
  3. for every overlay under `k8s/overlays/`, the EFFECTIVE pair (overlay value
     if the overlay sets one, else the base value) still follows the formula.

Scope of (3) — narrower than "any kustomize overlay". It understands the patch
forms this repository uses today: a `*.yaml` file in the overlay directory that is
itself a `ConfigMap backend-config` or `Deployment backend` (strategic merge),
and inline `patches[].patch` strings in `kustomization.yaml` that are either a
strategic-merge document or a JSON6902 op list whose `target` names the
resource. A form it does not understand (a `configMapGenerator` literal, a
remote base, a component) is not parsed. To keep that from passing silently, an
overlay whose non-comment lines mention either key but yields no parsed value
for it fails with "unrecognized form".

Overlay files must end in `.yaml`. `harness-checks.yml` lists `k8s/overlays/*/*.yaml`,
so an edit to a `.yml` file would not run this suite; an overlay that has one fails.
A `.yml` entry in that list is not an option while no such file exists, because
`test_required_check_skip_jobs.py` rejects an entry that matches nothing.
"""
from __future__ import annotations

import math
import tempfile
import unittest
from pathlib import Path

import yaml

from _harness import REPO_ROOT

BACKEND_DEPLOYMENT = REPO_ROOT / "k8s" / "base" / "backend-deployment.yaml"
BASE_CONFIGMAP = REPO_ROOT / "k8s" / "base" / "configmap.yaml"
OVERLAYS_DIR = REPO_ROOT / "k8s" / "overlays"

GRACE_KEY = "SIGTERM_GRACE_MS"
TERMINATION_KEY = "terminationGracePeriodSeconds"
DRAIN_MARGIN_SECONDS = 5

CONFIGMAP = ("ConfigMap", "backend-config")
DEPLOYMENT = ("Deployment", "backend")
GRACE_OP_PATH = f"/data/{GRACE_KEY}"
TERMINATION_OP_PATH = f"/spec/template/spec/{TERMINATION_KEY}"


class ManifestShapeError(AssertionError):
    """A value is missing or malformed — named, so the failure says where."""


def expected_termination_seconds(grace_ms: int) -> int:
    return math.ceil(grace_ms / 1000) + DRAIN_MARGIN_SECONDS


def _dig_mapping_or_empty(obj: object, *keys: str) -> dict:
    """The mapping at `obj[key]...`, or `{}` when a step is missing or not a mapping."""
    node = obj
    for key in keys:
        node = node.get(key) if isinstance(node, dict) else None
    return node if isinstance(node, dict) else {}


def _identity(doc: dict) -> tuple[object, object]:
    return doc.get("kind"), _dig_mapping_or_empty(doc, "metadata").get("name")


def parse_grace_ms(value: object, where: str) -> int:
    """ConfigMap data values are strings. Accept only a plain positive integer
    string — `"30_000"`, `"30s"` or a YAML int would be read differently by the
    backend's `Number(...)` or rejected by the API server."""
    if not isinstance(value, str) or not value.isdigit() or int(value) <= 0:
        raise ManifestShapeError(f"{where}: {GRACE_KEY} must be a positive integer string, got {value!r}")
    return int(value)


def parse_termination_seconds(value: object, where: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ManifestShapeError(f"{where}: {TERMINATION_KEY} must be a positive integer, got {value!r}")
    return value


def values_from_document(doc: object) -> tuple[object | None, object | None]:
    """(grace, termination) set by one strategic-merge style document."""
    if not isinstance(doc, dict):
        return None, None
    ident = _identity(doc)
    grace = _dig_mapping_or_empty(doc, "data").get(GRACE_KEY) if ident == CONFIGMAP else None
    termination = (
        _dig_mapping_or_empty(doc, "spec", "template", "spec").get(TERMINATION_KEY) if ident == DEPLOYMENT else None
    )
    return grace, termination


def values_from_json6902(ops: list, target: dict) -> tuple[object | None, object | None]:
    ident = (target.get("kind"), target.get("name"))
    grace = termination = None
    for op in ops:
        if not isinstance(op, dict) or op.get("op") not in ("add", "replace"):
            continue
        if ident == CONFIGMAP and op.get("path") == GRACE_OP_PATH:
            grace = op.get("value")
        if ident == DEPLOYMENT and op.get("path") == TERMINATION_OP_PATH:
            termination = op.get("value")
    return grace, termination


def overlay_values(files: dict[str, str]) -> tuple[object | None, object | None]:
    """(grace, termination) an overlay sets, or None where it sets nothing.

    `files` maps a file name in the overlay directory to its text."""
    grace = termination = None

    def take(pair: tuple[object | None, object | None]) -> None:
        nonlocal grace, termination
        if pair[0] is not None:
            grace = pair[0]
        if pair[1] is not None:
            termination = pair[1]

    for name, text in sorted(files.items()):
        docs = list(yaml.safe_load_all(text))
        if name == "kustomization.yaml":
            for kustomization in docs:
                patches = kustomization.get("patches") if isinstance(kustomization, dict) else None
                for entry in patches or []:
                    if not isinstance(entry, dict) or not isinstance(entry.get("patch"), str):
                        continue
                    patch = yaml.safe_load(entry["patch"])
                    if isinstance(patch, list):
                        take(values_from_json6902(patch, _dig_mapping_or_empty(entry, "target")))
                    else:
                        take(values_from_document(patch))
            continue
        for doc in docs:
            take(values_from_document(doc))
    return grace, termination


def mentions(files: dict[str, str], key: str) -> bool:
    """Does any overlay file name `key` outside a whole-line comment?

    Errs toward True on purpose: a trailing comment and a file other than
    `kustomization.yaml` both count, so an overlay that names a key in a place
    nothing parsed fails instead of passing on the base value."""
    return any(
        key in line
        for text in files.values()
        for line in text.splitlines()
        if not line.lstrip().startswith("#")
    )


def effective_pair(
    base_grace: int, base_termination: int, files: dict[str, str], where: str
) -> tuple[int, int]:
    """(grace_ms, termination_seconds) in force once the overlay is applied.

    Raises ManifestShapeError when the overlay mentions a key in a form that
    `overlay_values` did not parse."""
    grace, termination = overlay_values(files)
    for key, value in ((GRACE_KEY, grace), (TERMINATION_KEY, termination)):
        if value is None and mentions(files, key):
            raise ManifestShapeError(f"{where}: mentions {key} in an unrecognized form")
    grace_ms = base_grace if grace is None else parse_grace_ms(grace, where)
    seconds = base_termination if termination is None else parse_termination_seconds(termination, where)
    return grace_ms, seconds


def mismatch(where: str, grace_ms: int, seconds: int) -> str | None:
    """None when the pair follows the formula, else the failure message."""
    expected = expected_termination_seconds(grace_ms)
    if seconds == expected:
        return None
    return (
        f"{where}: effective {TERMINATION_KEY}={seconds} but {GRACE_KEY}={grace_ms} "
        f"needs ceil({grace_ms}/1000)+{DRAIN_MARGIN_SECONDS}={expected}. Patch both values together."
    )


def base_values() -> tuple[int, int]:
    grace = termination = None
    for doc in yaml.safe_load_all(BASE_CONFIGMAP.read_text(encoding="utf-8")):
        g, _ = values_from_document(doc)
        grace = g if g is not None else grace
    for doc in yaml.safe_load_all(BACKEND_DEPLOYMENT.read_text(encoding="utf-8")):
        _, t = values_from_document(doc)
        termination = t if t is not None else termination
    if grace is None:
        raise ManifestShapeError(f"k8s/base/configmap.yaml: ConfigMap backend-config has no {GRACE_KEY}")
    if termination is None:
        raise ManifestShapeError(f"k8s/base/backend-deployment.yaml: Deployment backend has no {TERMINATION_KEY}")
    return (
        parse_grace_ms(grace, "k8s/base/configmap.yaml"),
        parse_termination_seconds(termination, "k8s/base/backend-deployment.yaml"),
    )


def overlay_files(root: Path = OVERLAYS_DIR) -> dict[str, dict[str, str]]:
    """Overlay directory name → its `*.yaml` files. A `*.yml` file is an error (module docstring)."""
    found: dict[str, dict[str, str]] = {}
    for directory in sorted(p for p in root.iterdir() if p.is_dir()):
        strays = sorted(f"{directory.name}/{f.name}" for f in directory.glob("*.yml"))
        if strays:
            raise ManifestShapeError(f"{', '.join(strays)}: overlay files must end in .yaml")
        found[directory.name] = {
            f.name: f.read_text(encoding="utf-8") for f in sorted(directory.glob("*.yaml"))
        }
    return found


# A pair that follows the formula, as the base sets it, and another one an overlay could patch in.
BASE_PAIR = (30000, 35)
RAISED_GRACE_MS, RAISED_SECONDS = 60000, 65
GRACE_PATCH = f"kind: ConfigMap\nmetadata: {{name: backend-config}}\ndata: {{{GRACE_KEY}: '{RAISED_GRACE_MS}'}}\n"
TERMINATION_PATCH = (
    "kind: Deployment\nmetadata: {name: backend}\n"
    f"spec: {{template: {{spec: {{{TERMINATION_KEY}: {RAISED_SECONDS}}}}}}}\n"
)


class ExtractorBoundaryTest(unittest.TestCase):
    """Pin the extractors on injected text before trusting them on real files."""

    def test_formula(self):
        self.assertEqual(expected_termination_seconds(30000), 35)
        self.assertEqual(expected_termination_seconds(30001), 36)
        self.assertEqual(expected_termination_seconds(1), 6)

    def test_grace_must_be_positive_integer_string(self):
        for bad in (30000, "30_000", "30s", "", "0", None):
            with self.subTest(bad=bad), self.assertRaises(ManifestShapeError):
                parse_grace_ms(bad, "x")
        self.assertEqual(parse_grace_ms("45000", "x"), 45000)

    def test_termination_must_be_positive_integer(self):
        for bad in ("35", 0, -1, True, None, 35.0):
            with self.subTest(bad=bad), self.assertRaises(ManifestShapeError):
                parse_termination_seconds(bad, "x")

    def test_strategic_merge_file(self):
        self.assertEqual(
            overlay_values({"patch.yaml": f"{GRACE_PATCH}---\n{TERMINATION_PATCH}"}),
            (str(RAISED_GRACE_MS), RAISED_SECONDS),
        )

    def test_other_resource_is_ignored(self):
        text = f"kind: ConfigMap\nmetadata: {{name: frontend-config}}\ndata: {{{GRACE_KEY}: '1'}}\n"
        self.assertEqual(overlay_values({"patch.yaml": text}), (None, None))

    def test_inline_json6902_needs_matching_target(self):
        kustomization = (
            "patches:\n"
            "  - patch: |\n"
            f"      - op: replace\n        path: {GRACE_OP_PATH}\n        value: '{RAISED_GRACE_MS}'\n"
            "    target: {kind: ConfigMap, name: backend-config}\n"
            "  - patch: |\n"
            f"      - op: add\n        path: {TERMINATION_OP_PATH}\n        value: {RAISED_SECONDS}\n"
            "    target: {kind: Deployment, name: backend}\n"
            "  - patch: |\n"
            f"      - op: replace\n        path: {GRACE_OP_PATH}\n        value: '1'\n"
            "    target: {kind: ConfigMap, name: frontend-config}\n"
        )
        self.assertEqual(overlay_values({"kustomization.yaml": kustomization}), (str(RAISED_GRACE_MS), RAISED_SECONDS))

    def test_inline_strategic_merge(self):
        kustomization = (
            "patches:\n"
            "  - patch: |\n"
            "      kind: ConfigMap\n      metadata: {name: backend-config}\n"
            f"      data: {{{GRACE_KEY}: '{RAISED_GRACE_MS}'}}\n"
        )
        self.assertEqual(overlay_values({"kustomization.yaml": kustomization}), (str(RAISED_GRACE_MS), None))

    def test_mentions_skips_comment_lines(self):
        self.assertFalse(mentions({"a.yaml": f"# {GRACE_KEY} is set in base\n"}, GRACE_KEY))
        self.assertTrue(mentions({"a.yaml": f"  - {GRACE_KEY}=60000\n"}, GRACE_KEY))

    def test_mentions_counts_a_trailing_comment_and_any_file(self):
        self.assertTrue(mentions({"a.yaml": f"replicas: 2  # see {GRACE_KEY}\n"}, GRACE_KEY))
        self.assertTrue(mentions({"kustomization.yaml": "", "secret.yaml": f"x: {GRACE_KEY}\n"}, GRACE_KEY))

    def test_mismatch_names_the_place_and_the_expected_value(self):
        self.assertIsNone(mismatch("o", *BASE_PAIR))
        for seconds in (BASE_PAIR[1] - 1, BASE_PAIR[1] + 1):
            with self.subTest(seconds=seconds):
                message = mismatch("k8s/overlays/o", BASE_PAIR[0], seconds)
                self.assertIsNotNone(message)
                self.assertIn("k8s/overlays/o", message)
                self.assertIn(f"{TERMINATION_KEY}={seconds}", message)
                self.assertIn(f"={BASE_PAIR[1]}.", message)

    def test_one_sided_patch_is_a_mismatch(self):
        json6902 = (
            "patches:\n  - patch: |\n"
            f"      - op: replace\n        path: {GRACE_OP_PATH}\n        value: '{RAISED_GRACE_MS}'\n"
            "    target: {kind: ConfigMap, name: backend-config}\n"
        )
        for files, pair in (
            ({"patch.yaml": GRACE_PATCH}, (RAISED_GRACE_MS, BASE_PAIR[1])),
            ({"patch.yaml": TERMINATION_PATCH}, (BASE_PAIR[0], RAISED_SECONDS)),
            ({"kustomization.yaml": json6902}, (RAISED_GRACE_MS, BASE_PAIR[1])),
        ):
            with self.subTest(files=files):
                self.assertEqual(effective_pair(*BASE_PAIR, files, "o"), pair)
                self.assertIsNotNone(mismatch("o", *pair))

    def test_both_patched_follows_the_formula(self):
        pair = effective_pair(*BASE_PAIR, {"patch.yaml": f"{GRACE_PATCH}---\n{TERMINATION_PATCH}"}, "o")
        self.assertEqual(pair, (RAISED_GRACE_MS, RAISED_SECONDS))
        self.assertIsNone(mismatch("o", *pair))

    def test_overlay_that_sets_neither_inherits_the_base(self):
        self.assertEqual(effective_pair(*BASE_PAIR, {"kustomization.yaml": "resources: []\n"}, "o"), BASE_PAIR)

    def test_a_mention_nothing_parsed_is_rejected(self):
        generator = (
            "configMapGenerator:\n  - name: backend-config\n    literals:\n"
            f"      - {GRACE_KEY}={RAISED_GRACE_MS}\n"
        )
        for files in (
            {"kustomization.yaml": generator},
            {"kustomization.yaml": f"resources: []  # {TERMINATION_KEY}\n"},
            {"infra-redis.yaml": f"kind: ConfigMap\nmetadata: {{name: redis}}\ndata: {{note: {GRACE_KEY}}}\n"},
        ):
            with self.subTest(files=files), self.assertRaisesRegex(ManifestShapeError, "^o: .*unrecognized form"):
                effective_pair(*BASE_PAIR, files, "o")

    def test_a_malformed_patch_value_is_rejected(self):
        patch = GRACE_PATCH.replace(str(RAISED_GRACE_MS), "30s")
        with self.assertRaisesRegex(ManifestShapeError, "^o: .*'30s'"):
            effective_pair(*BASE_PAIR, {"patch.yaml": patch}, "o")

    def test_overlay_files_reads_yaml_and_rejects_yml(self):
        with tempfile.TemporaryDirectory() as tmp:
            overlay = Path(tmp) / "staging"
            overlay.mkdir()
            (overlay / "kustomization.yaml").write_text("resources: []\n", encoding="utf-8")
            (overlay / "notes.md").write_text(GRACE_KEY, encoding="utf-8")
            self.assertEqual(
                overlay_files(Path(tmp)), {"staging": {"kustomization.yaml": "resources: []\n"}}
            )
            (overlay / "patch.yml").write_text(GRACE_PATCH, encoding="utf-8")
            with self.assertRaisesRegex(ManifestShapeError, "staging/patch.yml"):
                overlay_files(Path(tmp))


class TerminationGraceParityTest(unittest.TestCase):

    def test_base_pair_follows_formula(self):
        self.assertIsNone(mismatch("k8s/base", *base_values()))

    def test_overlay_list_is_not_empty(self):
        # An empty list would make the per-overlay loop below pass vacuously.
        self.assertGreaterEqual(len(overlay_files()), 3)

    def test_each_overlay_effective_pair_follows_formula(self):
        base = base_values()
        for overlay, files in overlay_files().items():
            where = f"k8s/overlays/{overlay}"
            with self.subTest(overlay=overlay):
                self.assertIsNone(mismatch(where, *effective_pair(*base, files, where)))


if __name__ == "__main__":
    unittest.main()
