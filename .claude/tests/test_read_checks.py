"""프롬프트를 다 읽지 않은 리뷰는 완료로 세지 않는다 (`.claude/_shared/read_checks.py`).

`Read` 는 한 번에 25,000 토큰까지만 돌려준다. 리뷰어 프롬프트는 중앙값이 약 8만 토큰이라
21일치 기록에서 855명 중 610명이 일부만 읽고 `STATUS=success` 로 끝났다(NERV Task
`CLE-T-SQZFXP`). 여기서는 세 가지를 본다. 쪽이 `Read` 한 번에 들어가는가, 프롬프트에 못 실은
파일이 이름으로 남는가, 덜 읽은 리포트를 세 소비자(상태 집계 · `--verify-coverage` · 제출 도구)가
모두 미완료로 보는가.

Workflow(`ai-review.js`) 쪽 판정은 `test_agent_return.mjs` 가 본다.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import _harness
from _harness import CLAUDE_DIR, REPO_ROOT

if str(CLAUDE_DIR) not in sys.path:
    sys.path.insert(0, str(CLAUDE_DIR))

from _shared import read_checks as rc  # noqa: E402
from _shared import report_paths  # noqa: E402

ORCH = (
    REPO_ROOT / ".claude" / "skills" / "code-review-agents" / "scripts"
    / "code_review_orchestrator.py"
)
PAYLOAD = REPO_ROOT / ".claude" / "tools" / "nerv_review_payload.py"

# 오케스트레이터가 쓰는 모양의 change_info. git 을 부르지 않는다.
_PREAMBLE = _harness.orchestrator_preamble(ORCH, extra="""\
def info(path, code="", content=""):
    return {"file_path": path, "change_type": "Review", "file_extension": "py",
            "code": code, "old_code": "", "full_file_content": content}

def diff(path, n):
    return ("diff --git a/%s b/%s\\n--- a/%s\\n+++ b/%s\\n@@ -0,0 +1,%d @@\\n" % (path, path, path, path, n)
            + "".join("+line %d of %s\\n" % (i, path) for i in range(n)))
""")


def _page_text(text: str, page: dict) -> list[str]:
    start = page["offset"] - 1
    return text.split("\n")[start:start + page["limit"]]


def _confirm(checks: dict, skip_pages=(), skip_files=()) -> str:
    n = len(checks["pages"])
    codes = " ".join(f"{k}/{n}={p['code']}" for k, p in enumerate(checks["pages"], 1) if k not in skip_pages)
    files = "".join(f"직접 읽음: {p}\n" for p in checks["direct_files"] if p not in skip_files)
    return f"### 읽기 확인\n읽기 확인: {codes}\n{files}"


# `Read` 한 번의 한도. 모듈의 상수와 비교하면 그 상수를 잘못 올려도 통과하므로 값을 따로 적는다.
READ_MAX_LINES = 2_000
READ_MAX_ESTIMATE = 25_000 / 1.27  # 실제 토큰 한도를 추정식의 최대 오차로 나눈 값


class PagingTest(unittest.TestCase):
    BODIES = {
        "영문": "\n".join(f"{i:5d}| const value{i} = compute({i});" for i in range(6000)),
        "한국어": "\n".join(f"{i}번째 줄에는 한국어 설명이 길게 이어진다." for i in range(4000)),
        "빈 줄": "\n" * 9000,
        "아주 긴 줄": "짧은 줄\n" + "가" * 60_000 + "\n" + "x" * 90_000 + "\n끝",
        "짧은 본문": "한 줄",
        "파일 절": "\n".join(f"### 파일 {i}: a{i}.py\n" + "x = 1  # 값\n" * 300 for i in range(40)),
    }

    def test_every_page_fits_in_one_read(self):
        for name, body in self.BODIES.items():
            text, checks = rc.assemble("# 제목", body, ["a.py"])
            for page in checks["pages"]:
                with self.subTest(body=name, page=page):
                    lines = _page_text(text, page)
                    self.assertEqual(len(lines), page["limit"])
                    self.assertLessEqual(len(lines), READ_MAX_LINES)
                    self.assertLessEqual(sum(rc._line_tokens(x) for x in lines), READ_MAX_ESTIMATE)

    def test_pages_are_contiguous_and_cover_the_whole_file(self):
        for name, body in self.BODIES.items():
            with self.subTest(body=name):
                text, checks = rc.assemble("# 제목", body)
                covered = [line for page in checks["pages"] for line in _page_text(text, page)]
                self.assertEqual("\n".join(covered) + "\n", text)

    def test_the_body_survives_except_for_folded_lines(self):
        for name in ("영문", "한국어", "파일 절"):
            with self.subTest(body=name):
                text, checks = rc.assemble("# 제목", self.BODIES[name])
                content = [x for page in checks["pages"] for x in _page_text(text, page)[:-1]]
                self.assertTrue("\n".join(content).endswith(self.BODIES[name]))

    def test_the_last_line_of_a_page_is_its_code_and_the_plan_names_the_range(self):
        text, checks = rc.assemble("# 제목", self.BODIES["영문"])
        n = len(checks["pages"])
        self.assertGreater(n, 3)
        plan = "\n".join(text.split("\n")[:40])
        for k, page in enumerate(checks["pages"], 1):
            self.assertIn(f"{k}/{n} · {page['code']}", _page_text(text, page)[-1])
            self.assertIn(f"- {k}쪽: `offset={page['offset']}`, `limit={page['limit']}`", plan)
            # 머리만 읽고 코드를 옮길 수 있으면 확인이 되지 않는다.
            self.assertNotIn(page["code"], plan)
        self.assertEqual(len({p["code"] for p in checks["pages"]}), n)

    def test_a_page_starts_at_a_file_heading_when_it_can(self):
        text, checks = rc.assemble("# 제목", self.BODIES["파일 절"])
        for page in checks["pages"][1:]:
            self.assertTrue(_page_text(text, page)[0].startswith("### 파일 "))


class ReportGapsTest(unittest.TestCase):
    CHECKS = {"pages": [{"code": "aaaaaaaa"}, {"code": "bbbbbbbb"}, {"code": "cccccccc"}],
              "direct_files": ["src/a.ts", "docs/빈 칸.md"]}

    def test_complete_report(self):
        self.assertEqual(rc.report_gaps(_confirm(self.CHECKS), self.CHECKS), [])

    def test_missing_page_wrong_code_and_missing_file(self):
        self.assertEqual(rc.report_gaps(_confirm(self.CHECKS, skip_pages=[3]), self.CHECKS), ["3/3쪽"])
        self.assertEqual(
            rc.report_gaps(_confirm(self.CHECKS).replace("bbbbbbbb", "deadbeef"), self.CHECKS), ["2/3쪽"])
        self.assertEqual(
            rc.report_gaps(_confirm(self.CHECKS, skip_files=["src/a.ts"]), self.CHECKS), ["src/a.ts"])

    def test_a_longer_path_does_not_stand_in_for_a_shorter_one(self):
        text = _confirm(self.CHECKS).replace("직접 읽음: src/a.ts", "직접 읽음: lib/src/a.ts")
        self.assertEqual(rc.report_gaps(text, self.CHECKS), ["src/a.ts"])

    def test_layouts_reviewers_actually_use(self):
        text = ("### 읽기 확인\n- 1/3 · aaaaaaaa\n- `2/3=bbbbbbbb`\n- 3/3: `cccccccc`\n"
                "- 직접 읽음: `src/a.ts`\n- 직접 읽음: `docs/빈 칸.md`\n")
        self.assertEqual(rc.report_gaps(text, self.CHECKS), [])

    def test_other_spellings_of_the_same_path(self):
        for written in ("./src/a.ts", "/Volumes/x/repo/src/a.ts", "src/a.ts:12", "`src/a.ts:1-40`",
                        "`/Volumes/x/repo/src/a.ts:3`"):
            with self.subTest(written):
                text = _confirm(self.CHECKS).replace("직접 읽음: src/a.ts", f"직접 읽음: {written}")
                self.assertEqual(rc.report_gaps(text, self.CHECKS), [])

    def test_an_absolute_requirement_inside_the_repo(self):
        root = Path(rc.__file__).resolve().parents[2]
        checks = {"pages": [], "direct_files": [f"{root}/spec/a.md"]}
        for written in ("spec/a.md", "./spec/a.md:3", f"{root}/spec/a.md"):
            with self.subTest(written):
                self.assertEqual(rc.report_gaps(f"직접 읽음: {written}\n", checks), [])
        self.assertEqual(rc.report_gaps("직접 읽음: a.md\n", checks), checks["direct_files"])
        outside = {"pages": [], "direct_files": ["/elsewhere/spec/a.md"]}
        self.assertEqual(rc.report_gaps("직접 읽음: spec/a.md\n", outside), outside["direct_files"])

    def test_a_different_file_does_not_match(self):
        checks = {"pages": [], "direct_files": ["a.ts"]}
        for written in ("src/a.ts", "./src/a.ts", "a.tsx", "/repo/ba.ts", "a.ts.bak", "../a.ts"):
            with self.subTest(written):
                self.assertEqual(rc.report_gaps(f"직접 읽음: {written}\n", checks), ["a.ts"])

    def test_a_report_that_says_nothing_about_reading(self):
        self.assertEqual(len(rc.report_gaps("# 보안\n\n### 위험도\nLOW\n", self.CHECKS)), 5)


class SharedCasesTest(unittest.TestCase):
    """Workflow(`test_agent_return.mjs`)와 같은 사례를 읽는다. 다른 판정은 사례에 `js` 로 적혀 있다."""

    DATA = json.loads((Path(__file__).parent / "fixtures" / "read_checks.json").read_text(encoding="utf-8"))

    def test_cases(self):
        checks = {"pages": [{"code": c} for c in self.DATA["codes"]], "direct_files": self.DATA["direct_files"]}
        for case in self.DATA["cases"]:
            with self.subTest(case["name"]):
                self.assertEqual(rc.report_gaps(case["text"], checks), case["python"])


class WithheldFilesTest(unittest.TestCase):
    """쪽을 다 읽어도 볼 수 없는 파일은 이름으로 남아야 한다."""

    def _withheld(self, infos: str, cap: int, max_file: int = 10_000_000) -> list[str]:
        return _harness.run_in_orchestrator(
            _PREAMBLE, f"emit(orch.build_files_section({infos}, {max_file}, {cap})[1])")

    def test_diff_cut_by_the_prompt_cap(self):
        """이름을 남긴 파일이 본문에서 diff 줄이 빠진 파일과 정확히 같아야 한다."""
        sizes = {"big.py": 900, "mid.py": 60, "small.py": 5}
        seen = set()
        for cap in (1500, 3000, 6000, 20_000, 32_000, 200_000):
            with self.subTest(cap=cap):
                text, named = _harness.run_in_orchestrator(_PREAMBLE, """
                    infos = [info(p, diff(p, n)) for p, n in ARG["sizes"].items()]
                    emit(orch.build_files_section(infos, 10**7, ARG["cap"]))
                """, {"sizes": sizes, "cap": cap})
                cut = [p for p, n in sizes.items()
                       if any(f"line {i} of {p}" not in text for i in range(n))]
                self.assertEqual(named, cut)
                seen.add(len(cut))
        self.assertGreater(len(seen), 2, f"잘린 정도가 갈리는 상한이 없다: {seen}")

    def test_sections_dropped_altogether(self):
        """diff 가 짧거나 없는 파일(이진 파일 · 이름만 바뀐 파일)도 통째로 빠지면 이름이 남아야 한다."""
        for code in ('diff("x", 1)', '""'):
            with self.subTest(code=code):
                text, named = _harness.run_in_orchestrator(_PREAMBLE, f"""
                    infos = [info("d/f%03d.py" % i, {code}) for i in range(200)]
                    emit(orch.build_files_section(infos, 10**7, 3000))
                """)
                dropped = [f"d/f{i:03d}.py" for i in range(200) if f"d/f{i:03d}.py" not in text]
                self.assertIn("d/f199.py", dropped)
                self.assertEqual([p for p in named if p in set(dropped)], dropped)
                self.assertEqual(len(named), len(set(named)))

    def test_file_without_a_diff_whose_content_is_cut(self):
        infos = '[info("a.py", "", "x = 1\\n" * 20), info("b.py", "", "y = 2\\n" * 3000)]'
        self.assertEqual(self._withheld(infos, 4000), ["b.py"])
        self.assertEqual(self._withheld(infos, 0, max_file=2000), ["b.py"])

    def test_file_without_a_diff_when_the_diffs_alone_overrun_the_cap(self):
        text, named = _harness.run_in_orchestrator(_PREAMBLE, """
            infos = [info("big.py", diff("big.py", 900)), info("nodiff.py", "", "y = 2\\n" * 5)]
            emit(orch.build_files_section(infos, 10**7, 3000))
        """)
        self.assertIn("nodiff.py", text)  # 섹션은 남고 내용만 빠진 경우다
        self.assertNotIn("y = 2", text)
        self.assertEqual(named, ["big.py", "nodiff.py"])

    def test_whole_diff_without_surrounding_content_is_not_withheld(self):
        infos = '[info("a.py", diff("a.py", 5), "x = 1\\n" * 5000)]'
        self.assertEqual(self._withheld(infos, 4000), [])

    def test_everything_fits(self):
        infos = '[info("a.py", diff("a.py", 5), "x = 1\\n" * 5), info("b.py", "", "y = 2\\n")]'
        self.assertEqual(self._withheld(infos, 100_000), [])


class ManyDirectReadsTest(unittest.TestCase):
    def _stderr(self, counts: list[int]) -> str:
        return _harness.run_in_orchestrator(_PREAMBLE, """
            import contextlib, io
            buf = io.StringIO()
            with contextlib.redirect_stderr(buf):
                orch._warn_many_direct_reads(
                    {"role%d" % i: {"direct_files": ["f"] * n} for i, n in enumerate(ARG)})
            emit(buf.getvalue())
        """, counts)

    def test_one_role_over_the_limit_is_enough(self):
        err = self._stderr([0, 21])
        self.assertIn("21개", err)
        self.assertIn("changeset 을 나눠", err)

    def test_at_the_limit_it_stays_quiet(self):
        self.assertEqual(self._stderr([20, 20]), "")

    def test_prepare_warns_and_keeps_every_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            err, files = _harness.run_in_orchestrator(_PREAMBLE, """
                import contextlib, io
                infos = [info("src/f%02d.py" % i, diff("src/f%02d.py" % i, 200)) for i in range(40)]
                buf = io.StringIO()
                with contextlib.redirect_stderr(buf):
                    sd = orch.prepare_session(infos, {
                        "output_dir": ARG, "agents": ["security"], "agents_explicit": True,
                        "route_mode": "all", "max_file_size": orch.DEFAULT_MAX_FILE_SIZE,
                        "max_prompt_size": 20_000,
                    })
                state = orch._load_state(sd)[1]
                emit([buf.getvalue(), state["read_checks"]["security"]["direct_files"]])
            """, tmp)
        self.assertGreater(len(files), 20)
        self.assertIn(f"{len(files)}개", err)


class IncompleteReportIsNotDoneTest(unittest.TestCase):
    """실제 `prepare_session` 이 만든 세션에서 소비자 셋의 판정을 함께 본다."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.sd = Path(_harness.run_in_orchestrator(_PREAMBLE, """
            infos = [info("src/big%d.py" % i, diff("src/big%d.py" % i, 1500)) for i in range(5)]
            emit(orch.prepare_session(infos, {
                "output_dir": ARG, "agents": ["security", "scope"], "agents_explicit": True,
                "route_mode": "all", "max_file_size": orch.DEFAULT_MAX_FILE_SIZE,
                "max_prompt_size": 120_000,
            }))
        """, self._tmp.name))
        self.state = json.loads((self.sd / "_retry_state.json").read_text(encoding="utf-8"))
        self.state["agents_forced"] = ["security"]
        (self.sd / "_retry_state.json").write_text(json.dumps(self.state), encoding="utf-8")

    def _write(self, name: str, **skip) -> None:
        (self.sd / f"{name}.md").write_text(
            "# 리뷰\n\n### 발견사항\n- **[INFO]** 참고\n  - 위치: `src/big0.py:1`\n  - 상세: x\n\n"
            "### 요약\n문제 없음.\n\n### 위험도\nLOW\n\n" + _confirm(self.state["read_checks"][name], **skip),
            encoding="utf-8")

    def _verdicts(self) -> tuple[bool, bool, bool, dict]:
        """(상태 집계에서 success 인가, --verify-coverage 통과, 제출 도구 통과, 제출 도구 출력)."""
        cli = subprocess.run([sys.executable, str(ORCH), "--verify-coverage", str(self.sd)],
                             cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=60)
        tool = subprocess.run([sys.executable, str(PAYLOAD), str(self.sd), "--kind", "code"],
                              cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=60)
        done = report_paths.is_complete(str(self.sd), "security", self.state)
        return done, cli.returncode == 0, tool.returncode == 0, json.loads(tool.stdout)

    def test_the_fixture_needs_more_than_one_read(self):
        prompt = (self.sd / "_prompts" / "security.md").read_text(encoding="utf-8")
        checks = self.state["read_checks"]["security"]
        self.assertGreater(rc.estimate_tokens(prompt), 25_000)
        self.assertGreater(len(checks["pages"]), 1)
        self.assertTrue(checks["direct_files"])
        inv = self.state["subagent_invocations"][0]
        self.assertEqual((inv["read_pages"], inv["read_files"]),
                         (len(checks["pages"]), len(checks["direct_files"])))
        self.assertNotIn("read_checks", inv)

    def test_a_full_read_counts(self):
        self._write("security")
        self._write("scope")
        done, cli, tool, out = self._verdicts()
        self.assertEqual((done, cli, tool), (True, True, True), out)
        security = next(s for s in out["submissions"] if s["reviewer"]["role"] == "security")
        self.assertEqual(security["summary"].split(" ")[0], "문제")
        self.assertNotIn("읽기 확인", json.dumps(out, ensure_ascii=False))

    def test_stopping_after_the_first_page_does_not_count(self):
        last = len(self.state["read_checks"]["security"]["pages"])
        self._write("security", skip_pages=range(2, last + 1))
        done, cli, tool, out = self._verdicts()
        self.assertEqual((done, cli, tool), (False, False, False))
        self.assertEqual(out["missing_forced"], ["security"])
        self.assertTrue(any("다 읽지 않은" in e for e in out["errors"]), out["errors"])

    def test_a_withheld_file_nobody_opened_does_not_count(self):
        self._write("security", skip_files=self.state["read_checks"]["security"]["direct_files"][:1])
        self.assertEqual(self._verdicts()[:3], (False, False, False))

    def test_the_state_buckets_keep_an_unfinished_role_pending(self):
        self._write("security", skip_pages=[1])
        self._write("scope")
        for flag in ("--sync-from-disk", "--summary-state"):
            with self.subTest(flag):
                cli = subprocess.run([sys.executable, str(ORCH), flag, str(self.sd)],
                                     cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=60)
                self.assertEqual(cli.returncode, 0, cli.stderr)
                state = json.loads((self.sd / "_retry_state.json").read_text(encoding="utf-8"))
                self.assertEqual((state["agents_success"], state["agents_pending"]),
                                 (["scope"], ["security"]))
            # 다음 flag 가 앞 결과에 기대지 않게 준비 시점 상태로 되돌린다.
            (self.sd / "_retry_state.json").write_text(json.dumps(self.state), encoding="utf-8")

    def test_an_optional_role_that_stopped_early_blocks_submission_too(self):
        self._write("security")
        self._write("scope", skip_pages=[1])
        done, cli, tool, out = self._verdicts()
        self.assertEqual((done, cli, tool), (True, True, False))
        self.assertTrue(out["errors"][0].startswith("scope.md:"), out["errors"])

    def test_a_session_without_read_checks_is_judged_by_existence(self):
        del self.state["read_checks"]
        (self.sd / "_retry_state.json").write_text(json.dumps(self.state), encoding="utf-8")
        (self.sd / "security.md").write_text("# 리뷰\n\n### 위험도\nLOW\n", encoding="utf-8")
        self.assertEqual(self._verdicts()[:3], (True, True, True))


if __name__ == "__main__":
    unittest.main()
