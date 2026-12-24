"""리뷰어 원문 대조 — `.claude/_shared/review_originals.py` 와 `nerv_review_payload.py` 의 `--restore-originals`.

통합(summary) 에이전트가 역할 리포트를 대신 쓰면서 내용을 줄이는 일이 있다. 제출 도구는 파일만 읽으므로 빠진
내용이 NERV 에 남지 않는다(NERV Task `CLE-T-X53Z59`). 실제 세션 기록 모양을 흉내 낸 가짜 `~/.claude/projects` 로
다음을 고정한다.

  - ParserParityTest — 원문에서 본문을 뽑는 규칙이 Workflow 의 `parseAgentReturn` 과 같다. 두 구현이 같은 사례 파일
    (`fixtures/agent_returns.json`)을 쓴다. node 쪽은 `test_agent_return.mjs` 다.
  - FindTest — 이 세션의 원문만 역할마다 찾는다. 하네스가 프롬프트를 들여써도 찾고, 다시 돌린 역할은 나중 것을 쓰고,
    본문 없는 반환과 다른 세션 · 깨진 기록은 넘긴다. 세션보다 오래된 기록은 열지 않는다.
  - RestoreTest — 짧은 파일과 없는 파일만 되돌리고 덮기 전 파일을 남긴다. 실행이 끝난 뒤에 고친 파일과 더 긴 파일은 둔다.
  - PayloadTest — 제출 도구가 빠진 리포트 · 줄어든 발견 · 짧아진 본문을 `warnings` 로 알리고, 원문을 못 찾은 역할을
    `originals.unchecked` 에 드러내고, `--restore-originals` 로 되돌린 내용을 낸다.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import _harness

if str(_harness.CLAUDE_DIR) not in sys.path:
    sys.path.insert(0, str(_harness.CLAUDE_DIR))
from _shared import review_originals as originals  # noqa: E402

TOOL_PATH = _harness.CLAUDE_DIR / "tools" / "nerv_review_payload.py"
CASES = json.loads((Path(__file__).parent / "fixtures" / "agent_returns.json").read_text(encoding="utf-8"))
INCIDENT = CASES[0]
FULL = ("# 보안 리뷰\n\n### 발견사항\n\n- **[WARNING]** 토큰이 로그에 남는다\n  - 위치: `a.ts:3`\n  - 상세: "
        + "요청 헤더를 그대로 찍는다. " * 20 + "\n  - 제안: 가린다.\n\n- **[WARNING]** 만료를 확인하지 않는다\n"
        "  - 위치: `b.ts:9`\n\n### 요약\n두 건이다.\n\n### 위험도\nMEDIUM")
CONDENSED = FULL.replace("요청 헤더를 그대로 찍는다. " * 20, "헤더를 찍는다.")
DROPPED = FULL.replace("- **[WARNING]** 만료를 확인하지 않는다\n  - 위치: `b.ts:9`\n\n", "")


class SessionCase(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(os.path.realpath(tempfile.mkdtemp(prefix="review-originals-")))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.sd = self.tmp / "repo" / ".review" / "code" / "2026" / "12" / "19" / "12_26_33"
        self.sd.mkdir(parents=True)
        self.projects = self.tmp / "projects"
        self.t0 = (self.sd.stat().st_mtime // 1) - 1000  # 세션 준비 시각. 실행 기록은 여기서 +100 초에 끝난다
        self.roles("security")

    def roles(self, *names):
        path = self.sd / "_retry_state.json"
        path.write_text(json.dumps({"agents_forced": [], "subagent_invocations": [
            {"name": n, "output_file": str(self.sd / f"{n}.md")} for n in names]}), encoding="utf-8")
        os.utime(path, (self.t0, self.t0))

    def run_record(self, returns, *, run="wf_1", at=100, session_dir=None, indent="  "):
        """`returns`: `[(역할, 반환 원문)]`. 하네스가 남기는 실행 기록 한 벌을 쓴다."""
        d = self.projects / "-repo" / "sess" / "subagents" / "workflows" / run
        d.mkdir(parents=True)
        journal = []
        for i, (role, text) in enumerate(returns):
            agent = f"{run}a{i}"
            prompt = (f"[Workflow harness — computed task]\n{indent}prompt_file=/p/{role}.md\n"
                      f"{indent}output_file={session_dir or self.sd}/{role}.md\n{indent}출력 규약")
            (d / f"agent-{agent}.jsonl").write_text(
                json.dumps({"type": "user", "message": {"role": "user", "content": prompt}}) + "\n", encoding="utf-8")
            journal += [{"type": "started", "agentId": agent}, {"type": "result", "agentId": agent, "result": text}]
        path = d / "journal.jsonl"
        path.write_text("".join(json.dumps(j) + "\n" for j in journal), encoding="utf-8")
        os.utime(path, (self.t0 + at, self.t0 + at))
        return path

    def report(self, role, text, *, at=50):
        path = self.sd / f"{role}.md"
        path.write_text(text, encoding="utf-8")
        os.utime(path, (self.t0 + at, self.t0 + at))
        return path

    def find(self):
        return originals.find(str(self.sd), str(self.projects))


class ParserParityTest(unittest.TestCase):
    def test_same_body_as_the_workflow_parser(self):
        self.assertGreater(len(CASES), 10)
        for case in CASES:
            with self.subTest(case["name"]):
                self.assertEqual(originals.body_of(case["text"]), case["markdown"])


class FindTest(SessionCase):
    def test_finds_the_incident_return_by_role(self):
        self.run_record([("side_effect", INCIDENT["text"]), ("security", FULL)])
        found = self.find()
        self.assertEqual({r: o.markdown for r, o in found.items()},
                         {"side_effect": INCIDENT["markdown"], "security": FULL})

    def test_an_unindented_prompt_is_found_too(self):
        self.run_record([("security", FULL)], indent="")
        self.assertEqual(list(self.find()), ["security"])

    def test_other_sessions_are_ignored(self):
        self.run_record([("security", FULL)], session_dir=self.sd.with_name("12_26_33_2"))
        self.assertEqual(self.find(), {})

    def test_the_later_run_of_a_role_wins(self):
        self.run_record([("security", FULL)], run="wf_9", at=100)
        self.run_record([("security", DROPPED)], run="wf_1", at=200)
        self.assertEqual(self.find()["security"].markdown, DROPPED)

    def test_a_return_without_a_report_is_not_an_original(self):
        self.run_record([("security", "STATUS=success PATH=/x/security.md"), ("scope", "STATUS=success\n\n파일에 저장했습니다.")])
        self.assertEqual(self.find(), {})

    def test_broken_records_are_skipped(self):
        path = self.run_record([("security", FULL), ("scope", FULL)])
        at = path.stat().st_mtime
        path.write_text("{broken\n[]\n" + path.read_text(encoding="utf-8"), encoding="utf-8")
        os.utime(path, (at, at))
        (path.parent / "agent-wf_1a1.jsonl").unlink()
        self.assertEqual(list(self.find()), ["security"])

    def test_records_older_than_the_session_are_not_opened(self):
        self.run_record([("security", FULL)], at=-10)
        self.assertEqual(self.find(), {})

    def test_an_empty_session_opens_nothing(self):
        self.run_record([("security", FULL)])
        (self.sd / "_retry_state.json").unlink()
        self.assertEqual(self.find(), {})


class RestoreTest(SessionCase):
    def restore(self):
        return originals.restore(str(self.sd), self.find())

    def test_condensed_and_missing_files_are_restored_with_a_backup(self):
        self.run_record([("security", FULL), ("scope", FULL)])
        path = self.report("security", CONDENSED)
        self.assertEqual(self.restore(), ["scope", "security"])
        self.assertEqual(path.read_text(encoding="utf-8"), FULL + "\n")
        self.assertEqual((self.sd / "scope.md").read_text(encoding="utf-8"), FULL + "\n")
        self.assertEqual((self.sd / "security.md.condensed").read_text(encoding="utf-8"), CONDENSED)
        self.assertFalse((self.sd / "scope.md.condensed").exists())
        self.assertEqual(self.restore(), [], "두 번째 실행은 할 일이 없다")

    def test_a_file_edited_after_the_run_is_left_alone(self):
        self.run_record([("security", FULL)])
        path = self.report("security", CONDENSED, at=101)
        self.assertEqual(self.restore(), [])
        self.assertEqual(path.read_text(encoding="utf-8"), CONDENSED)

    def test_a_longer_file_is_left_alone(self):
        self.run_record([("security", CONDENSED)])
        path = self.report("security", FULL)
        self.assertEqual(self.restore(), [])
        self.assertEqual(path.read_text(encoding="utf-8"), FULL)


class PayloadTest(SessionCase):
    def run_tool(self, *args):
        r = subprocess.run([sys.executable, str(TOOL_PATH), str(self.sd), "--projects-dir", str(self.projects), *args],
                           capture_output=True, text=True, timeout=60)
        self.assertIn(r.returncode, (0, 1), r.stderr)
        return json.loads(r.stdout)

    def original_warnings(self, out):
        return [w for w in out["warnings"] if "원문" in w]

    def titles(self, out):
        return [f["title"] for s in out["submissions"] for f in s["findings"]]

    def test_a_dropped_finding_is_warned(self):
        self.run_record([("security", FULL)])
        self.report("security", DROPPED + "\n\n" + "덧붙인 설명이다. " * 30)  # 길이는 원문보다 길다
        (warning,) = self.original_warnings(self.run_tool())
        self.assertIn("security.md: 리뷰어 원문의 발견은 critical 0 · warning 2건인데 파일에서는 0 · 1건", warning)

    def test_a_condensed_body_is_warned(self):
        self.run_record([("security", FULL)])
        self.report("security", CONDENSED)
        (warning,) = self.original_warnings(self.run_tool())
        self.assertRegex(warning, r"security\.md: 리뷰어 원문의 \d+% 길이다")

    def test_a_missing_report_is_warned(self):
        self.roles("security", "scope")
        self.run_record([("security", FULL), ("scope", FULL)])
        self.report("security", FULL)
        (warning,) = self.original_warnings(self.run_tool())
        self.assertIn("scope.md: 리포트가 없거나 비었는데", warning)

    def test_the_same_report_is_quiet_and_whitespace_does_not_count(self):
        self.run_record([("security", FULL)])
        self.report("security", FULL.replace("\n\n", "\n\n\n") + "\n")
        out = self.run_tool()
        self.assertEqual(self.original_warnings(out), [])
        self.assertEqual(out["originals"], {"checked": ["security"], "unchecked": [], "restored": []})

    def test_a_role_without_an_original_is_named(self):
        self.report("security", FULL)
        out = self.run_tool()
        self.assertEqual(out["originals"], {"checked": [], "unchecked": ["security"], "restored": []})

    def test_restore_submits_the_original(self):
        self.run_record([("security", FULL)])
        self.report("security", DROPPED)
        self.assertEqual(self.titles(self.run_tool()), ["토큰이 로그에 남는다"])
        out = self.run_tool("--restore-originals")
        self.assertEqual(self.titles(out), ["토큰이 로그에 남는다", "만료를 확인하지 않는다"])
        self.assertEqual(self.original_warnings(out), [])
        self.assertEqual(out["originals"]["restored"], ["security"])

    def test_the_backup_is_not_read_as_a_report(self):
        self.run_record([("security", FULL)])
        self.report("security", CONDENSED)
        out = self.run_tool("--restore-originals")
        self.assertEqual([s["reviewer"]["role"] for s in out["submissions"]], ["security"])
        self.assertFalse([w for w in out["warnings"] if "condensed" in w])


if __name__ == "__main__":
    unittest.main()
