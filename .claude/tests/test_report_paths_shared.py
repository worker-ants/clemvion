"""`.claude/_shared/report_paths.py` — the one rule two consumers must share.

The orchestrator CLI (`--verify-coverage`) and the NERV payload tool
(`.claude/tools/nerv_review_payload.py`, `missing_forced`) both answer "did this agent
leave a report?". The second consumer used to be the push/stop gate
(`hooks/_lib/review_guard`); NERV cutover stage 2 moved the gate to NERV review rounds,
and the payload tool is now the one that must not submit a round with a forced role
silently missing. When two consumers each owned a copy behind a "change both" comment
they diverged inside a single PR: one gained a non-empty requirement while
`--verify-coverage` still checked mere existence, so `touch security.md` passed one and
failed the other (measured 2026-07-17). The unit tests below pin the rule;
`AgreementTest` pins the thing that actually matters — that both consumers still answer
identically.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import _harness  # noqa: F401  — side effect: puts .claude/hooks on sys.path
from _harness import REPO_ROOT

# 지키는 파일을 모듈 상수로 적는다. `test_harness_checks_paths_coverage.py` 가 이 경로를 읽는다.
# 모듈이 `from . import read_checks` 를 쓰므로 파일 하나만 싣지 못하고 패키지로 부른다.
RP_FILE = REPO_ROOT / ".claude" / "_shared" / "report_paths.py"
if str(RP_FILE.parents[1]) not in sys.path:
    sys.path.insert(0, str(RP_FILE.parents[1]))

from _shared import report_paths as rp  # noqa: E402

ORCH = (
    REPO_ROOT / ".claude" / "skills" / "code-review-agents" / "scripts"
    / "code_review_orchestrator.py"
)
PAYLOAD = REPO_ROOT / ".claude" / "tools" / "nerv_review_payload.py"

# The shape every finished task leaves behind: `output_file` names a worktree that has
# since been deleted, while `review/**` lives on in git and is read from elsewhere.
DEAD_WORKTREE = "/Volumes/gone/.claude/worktrees/dead-1234/review/code/2026/01/01/00_00_00"

CLEAN_SUMMARY = "# x\n\n## 전체 위험도\n**NONE**\n"


def _state(names, *, output_dir, forced=None):
    s = {
        "subagent_invocations": [
            {"name": n, "output_file": os.path.join(output_dir, f"{n}.md")} for n in names
        ]
    }
    if forced is not None:
        s["agents_forced"] = list(forced)
    return s


class ReportPathsTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.sd = self._tmp.name

    def tearDown(self):
        self._tmp.cleanup()

    def test_path_is_anchored_to_the_session_dir_not_the_recorded_worktree(self):
        st = _state(["security"], output_dir=DEAD_WORKTREE)
        self.assertEqual(
            rp.report_path(self.sd, "security", st),
            os.path.join(self.sd, "security.md"),
        )

    def test_basename_comes_from_the_manifest(self):
        # So a future naming change follows automatically; only the dir is re-anchored.
        st = {"subagent_invocations": [{"name": "security", "output_file": f"{DEAD_WORKTREE}/sec-v2.md"}]}
        self.assertEqual(rp.report_path(self.sd, "security", st), os.path.join(self.sd, "sec-v2.md"))

    def test_a_name_absent_from_the_manifest_falls_back_to_name_md(self):
        self.assertEqual(
            rp.report_path(self.sd, "security", {"subagent_invocations": []}),
            os.path.join(self.sd, "security.md"),
        )

    def test_an_empty_report_is_not_a_report(self):
        # `touch security.md` must not satisfy a whitelist — "looks done, isn't".
        st = _state(["security"], output_dir=self.sd)
        Path(self.sd, "security.md").write_text("", encoding="utf-8")
        self.assertFalse(rp.has_report(self.sd, "security", st))

    def test_a_non_empty_report_counts(self):
        st = _state(["security"], output_dir=self.sd)
        Path(self.sd, "security.md").write_text("# report\n", encoding="utf-8")
        self.assertTrue(rp.has_report(self.sd, "security", st))

    def test_missing_reports_lists_only_the_ones_without_a_body(self):
        st = _state(["security", "scope", "testing"], output_dir=DEAD_WORKTREE)
        Path(self.sd, "security.md").write_text("# r\n", encoding="utf-8")
        Path(self.sd, "scope.md").write_text("", encoding="utf-8")  # empty
        self.assertEqual(
            rp.missing_reports(self.sd, ["security", "scope", "testing"], st),
            ["scope", "testing"],
        )

    def test_malformed_manifest_shapes_do_not_crash(self):
        # valid JSON, wrong types — a str would otherwise be iterated per-character
        self.assertEqual(rp.report_paths(self.sd, {"subagent_invocations": {"x": 1}}), {})
        self.assertEqual(rp.missing_reports(self.sd, "security", {}), [])

    def test_report_paths_returns_every_declared_agent_on_a_normal_manifest(self):
        # Happy-path coverage for `report_paths()` (plural) — until now only its
        # malformed-input branch (above) was exercised; a real manifest never was.
        st = _state(["security", "scope"], output_dir=DEAD_WORKTREE)
        self.assertEqual(
            rp.report_paths(self.sd, st),
            {
                "security": os.path.join(self.sd, "security.md"),
                "scope": os.path.join(self.sd, "scope.md"),
            },
        )

    # ---- basename edge cases: a directory must never be mistaken for a report --------
    #
    # `output_file` ending in `/` (basename "") or being a bare `.`/`..` resolves
    # `os.path.join` to the session dir itself or its parent — a directory. Regression:
    # the pre-refactor orchestrators each guarded this with `os.path.isfile()`; the
    # guard was dropped when the check was unified into this module (measured 64-96
    # bytes of directory-entry size, enough to pass a bare `getsize() > 0`).

    def test_a_trailing_slash_output_file_falls_back_to_name_md(self):
        st = _state(["security"], output_dir=self.sd)
        st["subagent_invocations"][0]["output_file"] = f"{self.sd}/"
        self.assertEqual(rp.report_path(self.sd, "security", st), os.path.join(self.sd, "security.md"))

    def test_a_trailing_slash_output_file_is_not_a_report_even_though_the_dir_is_not_empty(self):
        st = _state(["security"], output_dir=self.sd)
        st["subagent_invocations"][0]["output_file"] = f"{self.sd}/"
        # The session dir itself is non-empty (this very state file lives under it, plus
        # whatever else) — the old `getsize() > 0` check would have misjudged this a report.
        Path(self.sd, "_retry_state.json").write_text("{}", encoding="utf-8")
        self.assertFalse(rp.has_report(self.sd, "security", st))

    def test_a_dotdot_output_file_falls_back_to_name_md(self):
        st = _state(["security"], output_dir=self.sd)
        st["subagent_invocations"][0]["output_file"] = ".."
        self.assertEqual(rp.report_path(self.sd, "security", st), os.path.join(self.sd, "security.md"))

    def test_a_dotdot_output_file_is_not_a_report(self):
        st = _state(["security"], output_dir=self.sd)
        st["subagent_invocations"][0]["output_file"] = ".."
        self.assertFalse(rp.has_report(self.sd, "security", st))

    def test_isfile_rejects_a_directory_even_without_the_basename_fallback(self):
        # Belt-and-suspenders: has_report() must refuse a directory outright, independent
        # of report_path()'s own basename guard (e.g. a future caller that pre-sanitizes
        # `output_file` itself and hands report_path() an already-directory-shaped path).
        st = _state(["security"], output_dir=self.sd)
        os.makedirs(os.path.join(self.sd, "security.md"))
        self.assertFalse(rp.has_report(self.sd, "security", st))


class AgreementTest(unittest.TestCase):
    """The payload tool and the CLI must reach the same verdict — the point of the module.

    Driven end-to-end (two real CLI subprocesses) rather than by asserting they both call
    the shared helper: the divergence this replaces was invisible at that level too.
    """

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.sd = Path(self._tmp.name)
        (self.sd / "SUMMARY.md").write_text(CLEAN_SUMMARY, encoding="utf-8")
        (self.sd / "_retry_state.json").write_text(
            json.dumps(_state(["security"], output_dir=DEAD_WORKTREE, forced=["security"])),
            encoding="utf-8",
        )

    def tearDown(self):
        self._tmp.cleanup()

    def _cli_blocks(self) -> bool:
        r = subprocess.run(
            [sys.executable, str(ORCH), "--verify-coverage", str(self.sd)],
            cwd=str(REPO_ROOT), capture_output=True, text=True,
        )
        return r.returncode != 0

    def _gate_blocks(self) -> bool:
        """`nerv_review_payload` — exit 1 and a non-empty `missing_forced` mean "missing"."""
        r = subprocess.run(
            [sys.executable, str(PAYLOAD), str(self.sd), "--kind", "code"],
            cwd=str(REPO_ROOT), capture_output=True, text=True,
        )
        missing = json.loads(r.stdout)["missing_forced"]
        self.assertEqual(r.returncode != 0, bool(missing), r.stdout + r.stderr)
        return bool(missing)

    def test_agree_on_an_empty_report(self):
        # The exact 2026-07-17 divergence: CLI said OK, gate said missing.
        (self.sd / "security.md").write_text("", encoding="utf-8")
        self.assertEqual(self._cli_blocks(), self._gate_blocks(), "CLI and payload tool disagree on an empty report")
        self.assertTrue(self._gate_blocks(), "an empty report must not satisfy the whitelist")

    def test_agree_on_a_real_report_whose_worktree_is_gone(self):
        (self.sd / "security.md").write_text("# report\n", encoding="utf-8")
        self.assertEqual(self._cli_blocks(), self._gate_blocks(), "CLI and payload tool disagree")
        self.assertFalse(self._gate_blocks(), "a real report must count even from a dead worktree path")

    def test_agree_on_a_missing_report(self):
        self.assertEqual(self._cli_blocks(), self._gate_blocks(), "CLI and payload tool disagree")
        self.assertTrue(self._gate_blocks())


if __name__ == "__main__":
    unittest.main()
