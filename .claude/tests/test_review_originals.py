"""리뷰어 원문 대조 — `.claude/_shared/review_originals.py` 와 `nerv_review_payload.py` 의 `--restore-originals`.

통합(summary) 에이전트가 역할 리포트를 대신 쓰면서 내용을 줄이는 일이 있다. 제출 도구는 파일만 읽으므로 빠진
내용이 NERV 에 남지 않는다(NERV Task `CLE-T-X53Z59`). 실제 세션 기록 모양을 흉내 낸 가짜 `~/.claude/projects` 로
다음을 고정한다.

  - ParserParityTest — 원문에서 본문을 뽑는 규칙이 Workflow 의 `parseAgentReturn` 과 같다. 두 구현이 같은 사례 파일
    (`fixtures/agent_returns.json`)을 쓴다. node 쪽은 `test_agent_return.mjs` 다.
  - FindTest — 이 세션의 원문만 역할마다 찾는다. 하네스가 프롬프트를 들여써도 찾고, 다시 돌린 역할은 나중 것을 쓰고,
    본문 없는 반환과 다른 세션 · 깨진 기록은 넘긴다. 세션보다 오래된 기록은 열지 않는다. 통합 에이전트의 프롬프트는
    보고서가 `output_file=` 줄을 인용해도 역할로 읽지 않는다.
  - RestoreTest — 없는 파일 · 짧은 파일 · 막는 발견이 원문보다 적은 파일(더 길어도)을 되돌리고 덮을 때마다 직전
    내용을 새 백업으로 남긴다. 실행이 끝난 뒤에 고친 파일, 발견이 원문보다 많은 파일, 발견이 빠지지 않은 더 긴 파일은
    둔다. 백업을 쓰지 못하면 덮지 않는다. 한 역할의 `OSError` 는 넘기고 나머지를 계속한다.
  - PayloadTest — 제출 도구가 빠진 리포트 · 줄어든 발견 · 짧아진 본문 · 늘어난 발견을 `warnings` 로 알린다. 되돌릴 수
    있는지에 따라 안내가 갈리고 길이 90% 가 경고의 경계다. 원문을 못 찾은 역할은 `originals.unchecked` 에 드러내고
    `--restore-originals` 로 되돌린 내용을 낸다. `--out` 요약에도 `originals` 가 있고, 원문 찾기 · 비교 · 되돌리기의
    `OSError` 는 경고가 된다.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import _harness

if str(_harness.CLAUDE_DIR) not in sys.path:
    sys.path.insert(0, str(_harness.CLAUDE_DIR))
from _shared import review_originals as originals  # noqa: E402

TOOL_PATH = _harness.CLAUDE_DIR / "tools" / "nerv_review_payload.py"
tool = _harness.load_module_by_path("nerv_review_payload_for_originals", TOOL_PATH)
CASES = json.loads((Path(__file__).parent / "fixtures" / "agent_returns.json").read_text(encoding="utf-8"))
INCIDENT = CASES[0]
FULL = ("# 보안 리뷰\n\n### 발견사항\n\n- **[WARNING]** 토큰이 로그에 남는다\n  - 위치: `a.ts:3`\n  - 상세: "
        + "요청 헤더를 그대로 찍는다. " * 20 + "\n  - 제안: 가린다.\n\n- **[WARNING]** 만료를 확인하지 않는다\n"
        "  - 위치: `b.ts:9`\n\n### 요약\n두 건이다.\n\n### 위험도\nMEDIUM")
CONDENSED = FULL.replace("요청 헤더를 그대로 찍는다. " * 20, "헤더를 찍는다.")
DROPPED = FULL.replace("- **[WARNING]** 만료를 확인하지 않는다\n  - 위치: `b.ts:9`\n\n", "")
PADDED = DROPPED + "\n\n" + "덧붙인 설명이다. " * 30  # 발견은 하나 빠졌는데 원문보다 길다
EXTRA = FULL.replace("### 요약", "- **[WARNING]** 파일에만 있는 발견\n\n### 요약")
SHORTER_WITH_EXTRA = EXTRA.replace("요청 헤더를 그대로 찍는다. " * 20, "헤더를 찍는다.")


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

    def run_record(self, returns, *, run="wf_1", at=100, session_dir=None, indent="  ", prompt=None):
        """`returns`: `[(역할, 반환 원문)]`. 하네스가 남기는 실행 기록 한 벌을 쓴다."""
        d = self.projects / "-repo" / "sess" / "subagents" / "workflows" / run
        d.mkdir(parents=True)
        journal = []
        for i, (role, text) in enumerate(returns):
            agent = f"{run}a{i}"
            content = prompt or (f"[Workflow harness — computed task]\n{indent}prompt_file=/p/{role}.md\n"
                                 f"{indent}output_file={session_dir or self.sd}/{role}.md\n{indent}출력 규약")
            (d / f"agent-{agent}.jsonl").write_text(
                json.dumps({"type": "user", "message": {"role": "user", "content": content}}) + "\n", encoding="utf-8")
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

    def test_a_summary_prompt_quoting_an_output_file_line_is_not_a_role(self):
        """`ai-review.js` 의 통합 프롬프트 모양. 리뷰어 보고서가 통째로 들어 있고 그 보고서가 `output_file=` 줄을 인용한다."""
        self.run_record([("security", FULL)], at=100)
        quoted = f"- 상세: 프롬프트가 이렇다.\n\noutput_file={self.sd}/security.md\n"
        prompt = "\n".join([
            "[Workflow harness — computed task]", "  mode=workflow", f"  summary_output_file={self.sd}/SUMMARY.md",
            "  ran (name<TAB>status<TAB>output_file):", "", "  ## 각 reviewer 보고서 전문 (authoritative)",
            f"----- BEGIN security ({self.sd}/security.md) -----", quoted, "----- END security -----"])
        self.run_record([("summary", "# 통합\n\n## 요약\n본문")], run="wf_2", at=200, prompt=prompt)
        self.assertEqual({r: o.markdown for r, o in self.find().items()}, {"security": FULL})

    def test_an_empty_session_opens_nothing(self):
        self.run_record([("security", FULL)])
        (self.sd / "_retry_state.json").unlink()
        self.assertEqual(self.find(), {})


class RestoreTest(SessionCase):
    def restore(self, on_error=None):
        return originals.restore(str(self.sd), self.find(), tool._blocking_counts, on_error)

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

    def test_a_longer_file_with_fewer_findings_is_restored(self):
        self.run_record([("security", FULL)])
        path = self.report("security", PADDED)
        self.assertGreater(len(originals.squash(PADDED)), len(originals.squash(FULL)))
        self.assertEqual(self.restore(), ["security"])
        self.assertEqual(path.read_text(encoding="utf-8"), FULL + "\n")

    def test_a_file_with_more_findings_is_left_alone(self):
        """덮으면 파일에만 있는 발견을 잃는다. 파일이 더 짧아도, 다른 심각도가 모자라도 둔다."""
        critical_missing = FULL.replace("- **[WARNING]** 토큰", "- **[CRITICAL]** 토큰")
        for name, original, text, at in (("shorter", FULL, SHORTER_WITH_EXTRA, 100),
                                         ("mixed", critical_missing, SHORTER_WITH_EXTRA, 200)):
            with self.subTest(name):
                self.run_record([("security", original)], run=f"wf_{name}", at=at)
                self.assertEqual(self.find()["security"].markdown, original)  # 나중 실행이 앞 사례의 원문을 이긴다
                path = self.report("security", text)
                self.assertLess(len(originals.squash(text)), len(originals.squash(original)))
                self.assertEqual(self.restore(), [])
                self.assertEqual(path.read_text(encoding="utf-8"), text)

    def test_every_overwrite_keeps_its_own_backup_byte_for_byte(self):
        self.run_record([("security", FULL)])
        path = self.sd / "security.md"
        contents = [CONDENSED.replace("\n", "\r\n").encode() + b"\xff", DROPPED.encode(), b"# third\n"]
        for data in contents:
            path.write_bytes(data)
            os.utime(path, (self.t0 + 50, self.t0 + 50))
            self.assertEqual(self.restore(), ["security"])
        backups = ["security.md.condensed", "security.md.condensed.2", "security.md.condensed.3"]
        self.assertEqual([(self.sd / n).read_bytes() for n in backups], contents)

    def test_a_blank_file_is_restored_without_a_backup(self):
        """빈 파일은 잃을 내용이 없다. 실행 뒤에 생겼어도 되돌리고 백업은 만들지 않는다."""
        self.run_record([("security", FULL)])
        for text in ("", " \n\n"):
            with self.subTest(repr(text)):
                path = self.report("security", text, at=101)
                self.assertEqual(self.restore(), ["security"])
                self.assertEqual(path.read_text(encoding="utf-8"), FULL + "\n")
                self.assertFalse((self.sd / "security.md.condensed").exists())

    def test_a_file_that_cannot_be_backed_up_is_not_overwritten(self):
        self.run_record([("security", FULL)])
        path = self.report("security", CONDENSED)
        errors = []
        with mock.patch.object(Path, "write_bytes", side_effect=OSError("디스크가 찼다")):
            self.assertEqual(self.restore(lambda role, exc: errors.append(role)), [])
        self.assertEqual(errors, ["security"])
        self.assertEqual(path.read_text(encoding="utf-8"), CONDENSED)

    def test_one_role_that_cannot_be_written_does_not_stop_the_others(self):
        self.run_record([("scope", FULL), ("security", FULL)])
        (self.sd / "scope.md").mkdir()  # 그 이름이 디렉터리라 쓰지 못한다
        self.report("security", CONDENSED)
        errors = []
        self.assertEqual(self.restore(lambda role, exc: errors.append(role)), ["security"])
        self.assertEqual(errors, ["scope"])
        with self.assertRaises(OSError):
            self.restore()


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
        self.report("security", PADDED)
        (warning,) = self.original_warnings(self.run_tool())
        self.assertIn("security.md: 리뷰어 원문의 발견은 critical 0 · warning 2건인데 파일에서는 0 · 1건", warning)
        self.assertTrue(warning.endswith("--restore-originals 로 되돌린다"), warning)
        out = self.run_tool("--restore-originals")
        self.assertEqual(out["originals"]["restored"], ["security"])
        self.assertEqual(self.original_warnings(out), [])

    def test_a_file_that_is_not_restored_says_why(self):
        self.run_record([("security", FULL)])
        for name, text, at, why in (("edited", DROPPED, 101, "실행 뒤에 고친 파일"),
                                    ("more", EXTRA, 50, "발견이 원문보다 많음"),
                                    ("both", SHORTER_WITH_EXTRA, 101, "실행 뒤에 고친 파일 · 발견이 원문보다 많음")):
            with self.subTest(name):
                self.report("security", text, at=at)
                for args in ((), ("--restore-originals",)):
                    out = self.run_tool(*args)
                    (warning,) = self.original_warnings(out)
                    self.assertIn(f"되돌리지 않는 파일이다({why}). 원문과 직접 대조한다", warning)
                    self.assertNotIn("--restore-originals", warning)
                    self.assertEqual(out["originals"]["restored"], [])

    def test_a_report_that_cannot_be_read_is_warned(self):
        self.run_record([("security", FULL)])
        self.report("security", CONDENSED)
        with mock.patch.object(originals, "assess", side_effect=PermissionError("읽기 거부")):
            (warning,) = tool.original_warnings(str(self.sd), self.find())
        self.assertEqual(warning, "security.md: 원문과 비교하지 못했다(읽기 거부) — 원문과 직접 대조한다")

    def test_the_length_warning_starts_below_90_percent(self):
        """발견 수는 같고 길이만 다르다. 85% 는 경고하고 95% 는 조용하다. 되돌리기는 둘 다 한다."""
        original = FULL + "\n\n" + "가" * 2000
        self.run_record([("security", original)])
        size = len(originals.squash(original))
        for percent, warned in ((95, False), (85, True)):
            with self.subTest(percent=percent):
                self.report("security", original[:-(size - size * percent // 100)])
                found = self.original_warnings(self.run_tool())
                self.assertEqual(len(found), int(warned), found)
                if warned:
                    self.assertIn("85% 길이다", found[0])
                self.assertEqual(self.run_tool("--restore-originals")["originals"]["restored"], ["security"])

    def test_the_out_summary_carries_the_originals(self):
        """SKILL 절차가 실제로 부르는 모양(`--out … --restore-originals`)."""
        repo = self.tmp / "repo"
        _harness.make_temp_git_repo(repo, branch="feature")
        self.roles("security", "scope")
        self.run_record([("security", FULL)])
        self.report("security", DROPPED)
        self.report("scope", "### 위험도\nLOW\n")
        out_path = self.sd / "_nerv_payload.json"
        summary = self.run_tool("--restore-originals", "--out", str(out_path), "--branch", "feature",
                                "--base", "HEAD", "--head", "HEAD", "--mode", "review", "--changeset", "a.ts")
        self.assertTrue(summary["ok"], summary)
        self.assertEqual(summary["originals"],
                         {"checked": ["security"], "unchecked": ["scope"], "restored": ["security"]})
        doc = json.loads(out_path.read_text(encoding="utf-8"))
        self.assertEqual(self.titles(doc), ["토큰이 로그에 남는다", "만료를 확인하지 않는다"])

    def test_a_failed_restore_is_a_warning_and_the_document_is_still_made(self):
        self.roles("security", "scope")
        self.run_record([("security", FULL), ("scope", FULL)])
        self.report("security", DROPPED)
        (self.sd / "scope.md").mkdir()
        out = self.run_tool("--restore-originals")
        self.assertEqual(out["originals"]["restored"], ["security"])
        self.assertEqual([s["reviewer"]["role"] for s in out["submissions"]], ["security"])
        found = [w for w in out["warnings"] if w.startswith("scope.md:")]
        self.assertEqual(len(found), 2, out["warnings"])
        self.assertIn("원문으로 되돌리지 못했다", found[0])
        self.assertTrue(found[1].endswith("원문과 직접 대조한다"), found[1])

    def test_a_failed_search_is_a_warning_and_the_document_is_still_made(self):
        self.report("security", FULL)
        stdout = io.StringIO()
        with mock.patch.object(tool.review_originals, "find", side_effect=PermissionError(13, "Permission denied")), \
                contextlib.redirect_stdout(stdout):
            self.assertEqual(tool.main([str(self.sd), "--projects-dir", str(self.projects)]), 0)
        out = json.loads(stdout.getvalue())
        self.assertEqual(out["originals"], {"checked": [], "unchecked": ["security"], "restored": []})
        self.assertEqual(len([w for w in out["warnings"] if "리뷰어 원문을 찾지 못했다" in w]), 1, out["warnings"])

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
