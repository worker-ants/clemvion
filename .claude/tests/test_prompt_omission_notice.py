"""A file dropped from a reviewer prompt must say so.

`build_files_section` fills the whole-file-content budget smallest-file-first
and stops at the first file that does not fit (`break`). Every LARGER file then
received its header and nothing else. When the review is prepared from explicit
file arguments there is no diff either, so those sections carried only the two
metadata lines — and a reviewer cannot tell "this file is empty" from "this file
was withheld", so it reports on the file as though it had read it.

Measured on `review/code/2026/07/31/11_07_48` — this repo's own review of the
branch that added this test: the changeset's two largest files,
`.claude/hooks/_lib/review_guard.py` and
`.claude/skills/code-review-agents/scripts/code_review_orchestrator.py`, came
out as 31-byte sections in **all 14** reviewer prompts with no marker of any
kind. They were that PR's two core files. Several reviewers rescued themselves
by running `git diff`, but that is per-reviewer and unreliable — the same
uneven-workaround pattern already recorded for the consistency bundler.

This is the code-review-side twin of the fix `test_consistency_context_budget`
pins on the consistency side: cut on file boundaries, and NAME what was cut.

Fresh-interpreter convention as in `test_consistency_context_budget`: importing
the orchestrator in-process collides on the name `_lib`.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
import textwrap
import unittest

import _harness
from _harness import REPO_ROOT

ORCH = (
    REPO_ROOT / ".claude" / "skills" / "code-review-agents" / "scripts"
    / "code_review_orchestrator.py"
)

_PREAMBLE = _harness.orchestrator_preamble(
    ORCH,
    imports="re",
    extra="""\
# `build_cli_change_info` falls back to `get_git_diff_content()` whenever the
# diff is falsy — and `diff_content=""` IS falsy — so every fixture path
# (none of which exist) spawned two real git processes. At 1,200 files that
# is 2,400 subprocesses: cProfile put 29.35s in the builder against 0.166s in
# `build_files_section`, the function actually under test, and the suite's
# 30s timeout fired. Stub it, as `test_review_changeset_warning` does.
orch.get_git_diff_content = lambda path: ""

def change_info(path, body):
    # Real builder, not a hand-rolled dict — the shape it produces is the
    # thing under test, and guessing it wrong hides real failures.
    return orch.build_cli_change_info(path, diff_content="", file_content=body)

def sections(body):
    out = []
    for p in re.split(r"(?m)^### ", body)[1:]:
        name, _, rest = p.partition("\\n")
        out.append({"name": name.strip(), "body": rest})
    return out
""",
)


def run_in_orchestrator(snippet: str, arg=None):
    return _harness.run_in_orchestrator(_PREAMBLE, snippet, arg)


def build(files, max_total):
    """Return per-section {name, body, has_content, has_notice}."""
    return run_in_orchestrator(
        """
        cis = [change_info(p, b) for p, b in ARG["files"]]
        body = orch.build_files_section(cis, 10_000_000, ARG["max_total"])[0]
        out = []
        for s in sections(body):
            out.append({
                "name": s["name"],
                "size": len(s["body"]),
                "has_content": orch.FULL_CONTEXT_HEADING in s["body"]
                               and "```" in s["body"],
                "has_notice": "전혀 실리지 않았습니다" in s["body"],
            })
        emit(out)
        """,
        {"files": files, "max_total": max_total},
    )


SMALL = ("small.py", "x = 1\n")
BIG = ("big.py", "y = 2\n" * 4000)
BIGGER = ("bigger.py", "z = 3\n" * 5000)

# Content is included smallest-first and the loop `break`s at the first file
# that does not fit — that file still gets a TRUNCATED body (the `available >
# 200` branch), so it was never the silent one. The silent ones are the files
# AFTER the break, which the loop never reaches. That is the production shape
# too: 11 files, budget exhausted partway, the two largest left blank.
_CASE = [SMALL, BIG, BIGGER]
_MAX = 2000


class OmittedContentIsAnnouncedTest(unittest.TestCase):
    def test_file_after_the_break_is_named_not_left_blank(self):
        out = build(_CASE, max_total=_MAX)
        by = {s["name"].split(": ", 1)[1]: s for s in out}
        self.assertTrue(by["small.py"]["has_content"], "small file should fit")
        self.assertFalse(by["bigger.py"]["has_content"],
                         "the file past the break should carry no content")
        self.assertTrue(by["bigger.py"]["has_notice"],
                        "a dropped file must announce itself")

    def test_the_notice_names_the_path_to_read(self):
        body = run_in_orchestrator(
            """
            cis = [change_info(p, b) for p, b in ARG["files"]]
            emit(orch.build_files_section(cis, 10_000_000, ARG["max_total"])[0])
            """,
            {"files": _CASE, "max_total": _MAX},
        )
        self.assertIn("bigger.py", body)
        self.assertIn("Read", body, "the notice must tell the reviewer what to do")

    def test_no_section_is_left_unexplained(self):
        """The property that failed in production: a section with neither
        content nor an explanation. Asserted over ALL sections rather than a
        named one — the original bug dropped TWO files, so an assertion that
        happened to name the other would still have passed."""
        out = build(_CASE, max_total=_MAX)
        silent = [s["name"] for s in out
                  if not s["has_content"] and not s["has_notice"]]
        self.assertEqual(silent, [])

    def test_notices_are_paid_for_out_of_the_same_budget(self):
        """The notice is document text, so it must fit inside `max_total_size`.

        The first version of this feature appended notices AFTER the budget was
        spent, so a payload with many omissions overran its own cap — measured
        at 143,620 against a 143,605 cap (14 notices ≈ 2,042 chars). The
        existing `test_line_anchors` size-cap test caught it, but only by
        accident of repo state: it picks a real commit out of history, so which
        changeset it exercises drifts with every commit. This case is fixed
        input — it cannot stop exercising the overflow.
        """
        many = [(f"f{i:02d}.py", f"v{i} = 0\n" * 300) for i in range(20)]
        for max_total in (5_000, 8_000, 12_000):
            with self.subTest(max_total=max_total):
                body = run_in_orchestrator(
                    """
                    cis = [change_info(p, b) for p, b in ARG["files"]]
                    emit(orch.build_files_section(cis, 10_000_000,
                                                  ARG["max_total"])[0])
                    """,
                    {"files": many, "max_total": max_total},
                )
                notices = body.count("전혀 실리지 않았습니다")
                self.assertGreater(notices, 1,
                                   "case is vacuous unless notices accumulate")
                self.assertLessEqual(len(body), max_total)

    def test_many_files_collapse_to_one_notice_and_still_fit(self):
        """Reserving per-file notices only works while a budget for them exists.

        Past enough files the headers alone eat the cap, nothing gets content,
        and one notice per file overruns anyway — measured at 1,200 files:
        192,087 against the production 141,557 cap (1.36x). Reserving harder
        cannot fix that, so the notices collapse into a single aggregate one.

        The 20-file case above cannot see this: it never drives the budget
        negative. The two assertions together are the real contract — stay under
        the cap AND still tell the reviewer files were withheld. Dropping the
        notice entirely would satisfy the first and defeat the feature.
        """
        cap = 141_557  # DEFAULT_MAX_PROMPT_SIZE, the production value
        many = [(f"f{i:04d}.py", f"v{i} = 0\n" * 300) for i in range(1200)]
        body = run_in_orchestrator(
            """
            cis = [change_info(p, b) for p, b in ARG["files"]]
            emit(orch.build_files_section(cis, 10_000_000, ARG["max_total"])[0])
            """,
            {"files": many, "max_total": cap},
        )
        self.assertLessEqual(len(body), cap)
        self.assertIn("실리지 않았습니다", body)
        self.assertIn("Read", body)

    def test_diff_only_overflow_branch_also_announces(self):
        """`build_files_section` has TWO overflow paths and both can hide files.

        When headers + diffs alone exceed the cap, the function returns early on
        a separate branch that never looks at `full_content` — so no file got
        whole-file context and, before this, nothing said so. The first fix only
        touched the other branch, and the fixtures above never reach this one
        because they carry no diff.
        """
        files = [(f"d{i}.py", f"q{i} = 0\n" * 200) for i in range(4)]
        body = run_in_orchestrator(
            """
            cis = []
            for p, b in ARG["files"]:
                ci = change_info(p, b)
                ci["code"] = "@@ -1 +1 @@\\n+" + b   # force a large diff
                cis.append(ci)
            emit(orch.build_files_section(cis, 10_000_000, ARG["max_total"])[0])
            """,
            {"files": files, "max_total": 1500},
        )
        self.assertIn("어떤 파일의 전체 내용도 실리지", body)
        self.assertIn("Read", body)
        # No cap assertion here on purpose. This branch already overruns
        # `max_total_size` on origin/main — measured 1,681 against a 1,500 cap
        # for this same fixture — because its diff-trimming loop appends
        # `_truncated_note` / the "diff 생략" placeholder without charging their
        # length to `cut`. That is a separate pre-existing defect (tracked in
        # harness-review-gate-ci-backstop.md); this change budgets for the note
        # it adds and comes out marginally SMALLER (1,678). Asserting the cap
        # here would fail for a defect this test does not own.

    def test_a_twice_cut_file_reports_its_real_total(self):
        """The second cut must measure source, not the first cut's annotation.

        A file can be cut twice — once against `max_file_size`, then again
        against the prompt budget. The second cut used to recount lines from a
        string that already carried the first cut's note, so it announced the
        truncated length as the file's size: a real 1,531-line file came out as
        "356/580" and 1,531 appeared nowhere.

        Every other test here passes `max_file_size=10_000_000`, so the first cut
        never fires and this path was never entered — the fix went in with no
        test, and reverting it left the suite GREEN. This is the fixture that
        makes both cuts happen.
        """
        total = 1531
        body = "\n".join(f"line {i}" for i in range(1, total + 1))
        out = run_in_orchestrator(
            """
            ci = change_info("big.py", ARG["body"])
            emit(orch.build_files_section([ci], ARG["max_file"], ARG["max_total"])[0])
            """,
            {"body": body, "max_file": 8000, "max_total": 5000},
        )
        reported = re.findall(r"(\d+)/(\d+) 줄만 표시", out)
        self.assertTrue(reported, "no truncation note — both cuts must fire")
        for _kept, said_total in reported:
            self.assertEqual(int(said_total), total,
                             f"note claims {said_total} lines; the file has {total}")

    def test_silent_when_everything_fits(self):

        out = build([SMALL, ("small2.py", "b = 2\n")], max_total=1_000_000)
        self.assertTrue(all(s["has_content"] for s in out))
        self.assertFalse(any(s["has_notice"] for s in out),
                         "no omission notice when nothing was omitted")


if __name__ == "__main__":
    unittest.main()


class DiffOnlyBranchRespectsTheCapTest(unittest.TestCase):
    """헤더가 들어가는 한 상한을 지킨다 (백로그 §1).

    `base_size >= max_total_size` 분기는 diff 를 잘라 예산을 맞추는데, **줄어든 양을
    `cut` 으로 셈했다.** 대체 텍스트는 잘림 note 나 placeholder 를 덧붙이므로 실제
    감소분이 `cut` 보다 작고, 짧은 diff 에서는 placeholder 가 원본보다 길어 오히려
    늘어난다. 실측(수정 전): cap 1500·12파일·diff 300자 → **1,822자(+322)**,
    cap 8000·30파일 → +90.

    **구조적으로 불가능한 경우와 갈라서** 단언한다. 파일이 아주 많으면 헤더만으로 상한을
    넘고(§4), 그때는 어떤 계상 수정으로도 못 지킨다 — 파일 단위로 버리는 기능이 없기
    때문이다. 그래서 각 조합마다 "헤더만" 크기를 먼저 재고, 그게 상한 안일 때만 결과를
    상한과 비교한다. 이 구분이 없으면 §4 케이스가 이 테스트를 영원히 빨갛게 만들거나,
    반대로 상한을 느슨하게 잡아 §1 을 못 잡는다.
    """

    _MATRIX = [(1500, 6, 400), (1500, 12, 300), (1500, 30, 200), (1500, 120, 80),
               (3000, 12, 300), (3000, 30, 200), (3000, 50, 150), (8000, 30, 200),
               (8000, 50, 150), (8000, 120, 80), (20000, 120, 80),
               (50000, 300, 50), (141557, 1000, 50), (141557, 3000, 30)]

    def _section(self, n, diff_len, cap):
        return run_in_orchestrator(
            """
            # diff 는 **생성 시점**에 넣어야 한다. 나중에 키를 꽂는 방식은 빌더가 읽는
            # 필드와 달라 diff 가 0인 섹션이 나왔고, 그 상태로 상한 단언이 전부
            # vacuous 하게 통과했다(동반 vacuity 검사가 exercised=0 으로 잡았다).
            infos = [
                orch.build_cli_change_info(
                    "codebase/f%d.ts" % i,
                    diff_content="D" * ARG["diff_len"],
                    file_content="",
                )
                for i in range(ARG["n"])
            ]
            emit(len(orch.build_files_section(infos, 100000, ARG["cap"])[0]))
            """,
            {"n": n, "diff_len": diff_len, "cap": cap},
        )

    def test_cap_holds_at_every_scale(self):
        """§1 처분 시점엔 헤더가 들어가는 경우만 단언하고 나머지는 skip 했다.

        §4(파일 단위 드롭)가 들어오면서 **그 예외가 사라졌다** — 헤더만으로 상한을
        넘어도 파일 섹션을 버려서 지킨다. skip 을 남겨 두면 §4 가 되돌아가도 이 테스트가
        조용히 통과한다.
        """
        for cap, n, diff_len in self._MATRIX:
            with self.subTest(cap=cap, files=n, diff=diff_len):
                self.assertLessEqual(
                    self._section(n, diff_len, cap), cap,
                    "상한을 넘었다 — 감소분 계상 누락(§1)이거나 파일 단위 드롭 부재(§4)",
                )

    def test_dropping_whole_files_says_so(self):
        """버린 사실을 말하지 않으면 리뷰어는 그 파일이 안 바뀌었다고 읽는다."""
        body = run_in_orchestrator(
            """
            infos = [
                orch.build_cli_change_info("codebase/f%d.ts" % i,
                                           diff_content="D" * 30, file_content="")
                for i in range(ARG["n"])
            ]
            emit(orch.build_files_section(infos, 100000, ARG["cap"])[0])
            """,
            {"n": 3000, "cap": 141557},
        )
        self.assertLessEqual(len(body), 141557)
        self.assertIn("개 파일 섹션이 통째로", body)
        # 개수를 실제로 세어 말하는가 — "일부" 같은 뭉뚱그림이면 추적이 안 된다.
        import re as _re
        m = _re.search(r"\*\*(\d+)/(\d+)개 파일 섹션", body)
        self.assertIsNotNone(m, "버린 개수/전체를 숫자로 말해야 한다")
        self.assertEqual(int(m.group(2)), 3000)
        self.assertGreater(int(m.group(1)), 0)

    def test_the_matrix_actually_exercises_the_diff_only_branch(self):
        """행렬이 그 분기를 실제로 타는지 — 안 타면 위 단언이 vacuous 하다."""
        exercised = 0
        for cap, n, diff_len in self._MATRIX:
            if self._section(n, 0, 10 ** 9) > cap:
                continue
            # 헤더+diff 가 상한을 넘어야 그 분기로 들어간다.
            if self._section(n, diff_len, 10 ** 9) > cap:
                exercised += 1
        self.assertGreaterEqual(exercised, 5,
                                "행렬이 diff-only 분기를 거의 타지 않는다")
