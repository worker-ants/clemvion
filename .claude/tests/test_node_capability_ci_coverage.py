"""Guard: `backend-checks` runs when the frontend file the node capability spec reads changes.

Why this exists — NERV Task `CLE-T-R624B6`, code round finding
`01a28ca7-782a-7753-8bc1-130b63ef3034`. The backend unit test
`node-capability-frontend-copy.spec.ts` reads the frontend file `node-types.ts` and checks its
capability sets (conversation nodes, nodes that accept a last-turn retry) against the backend.
The frontend file is outside `codebase/backend/**`, so without its own pathspec a PR that
edits only that file skips the backend unit job and the mismatch surfaces on a later,
unrelated backend PR. Same class as `test_assistant_error_codes_ci_coverage.py`
(`CLE-T-GXCJAB`), whose path parser this test reuses.

The frontend path is read from the spec itself, so moving the file in the spec demands the new
path in the pathspecs without touching this test. The spec is also listed in
`harness-checks.yml`'s pathspecs, so a PR that edits only the spec runs this guard.
"""
from __future__ import annotations

import unittest

from _harness import REPO_ROOT
from test_assistant_error_codes_ci_coverage import frontend_file_read_by_spec
from test_harness_checks_paths_coverage import filter_covers_file, parse_pathspecs_block

SPEC = "codebase/backend/src/nodes/ai/shared/node-capability-frontend-copy.spec.ts"
WORKFLOW = ".github/workflows/backend-checks.yml"
HARNESS_WORKFLOW = ".github/workflows/harness-checks.yml"
FRONTEND_ROOT = "codebase/frontend/"


def _pathspecs(workflow: str) -> list[str]:
    return parse_pathspecs_block((REPO_ROOT / workflow).read_text(encoding="utf-8"))


class NodeCapabilityCiCoverageTest(unittest.TestCase):
    def test_the_frontend_file_triggers_backend_checks(self) -> None:
        frontend_file = frontend_file_read_by_spec(
            (REPO_ROOT / SPEC).read_text(encoding="utf-8"), SPEC
        )
        # A path under `codebase/backend/` would be covered by `codebase/backend/**` and
        # pass the last assertion for the wrong reason.
        self.assertTrue(
            frontend_file.startswith(FRONTEND_ROOT),
            f"{SPEC} now reads {frontend_file!r}, which is not under {FRONTEND_ROOT}",
        )
        self.assertTrue(
            (REPO_ROOT / frontend_file).is_file(),
            f"{SPEC} reads {frontend_file!r}, which does not exist",
        )
        self.assertTrue(
            any(filter_covers_file(spec, frontend_file) for spec in _pathspecs(WORKFLOW)),
            f"{frontend_file} is read by {SPEC} but no pathspec in {WORKFLOW} matches it — "
            f"a PR that edits only that file would skip the backend unit job",
        )

    def test_the_spec_triggers_harness_checks(self) -> None:
        # `test_harness_checks_paths_coverage.py` drops `codebase/` paths as product paths,
        # so the entry is pinned here.
        self.assertTrue(
            any(filter_covers_file(spec, SPEC) for spec in _pathspecs(HARNESS_WORKFLOW)),
            f"{SPEC} is not in {HARNESS_WORKFLOW}'s pathspecs — a PR that edits only the "
            f"spec (moves the frontend path, say) would not run this guard",
        )


if __name__ == "__main__":
    unittest.main()
