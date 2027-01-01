"""Which target documents survive the budget when the review target does not fit.

`test_consistency_bundle_priority` pins the ranking. Ranking was never the whole
story: NERV Task `CLE-T-TR583V` measured a tail-drop loop that threw away every
file behind one that did not fit. In the 2026-09-10 case rank 1 was 82,740
characters, rank 2 (29,470) did not fit the 22,078 left, and rank 3 (8,289), which
did, died with it. Replaying PR #1654, the implementation diff (30,605 characters)
was cut from all four prompts because it sat behind seven covering documents.

So the subject of every test here is survival: a file that fits is in the prompt, a
file that does not fit is named where the checker will act on it, and the cap is
never exceeded.

Since NERV Task `CLE-T-7TRV24` only the review target is carried as text, so this
applies to the target alone. Reference documents are a path list
(`test_consistency_prompt_shape`).

Fresh-interpreter convention as in the sibling suites: importing the
orchestrator in-process collides on the name `_lib`.
"""

from __future__ import annotations

import random
import re
import textwrap
import unittest

import _harness
from _harness import REPO_ROOT

ORCH = (
    REPO_ROOT / ".claude" / "skills" / "consistency-checker" / "scripts"
    / "consistency_orchestrator.py"
)

_PREAMBLE = _harness.orchestrator_preamble(
    ORCH,
    imports="os",
    extra=textwrap.dedent(
        """
        class Args:
            spec = impl_prep = impl_done = diff_base = focus = diff_paths = None
            def __init__(self, **kw):
                for k, v in kw.items():
                    setattr(self, k, v)
        """
    ),
)


def run_in_orchestrator(snippet: str, arg=None):
    return _harness.run_in_orchestrator(_PREAMBLE, snippet, arg)


_CONSTS = run_in_orchestrator(
    """
    emit({"sentinel": orch._BUNDLE_FILE_SENTINEL,
          "heading": orch.OMITTED_FILES_HEADING,
          "priority_heading": orch.PRIORITY_OMITTED_HEADING})
    """
)
_SENTINEL = _CONSTS["sentinel"]
HEADING = _CONSTS["heading"]
PRIORITY_HEADING = _CONSTS["priority_heading"]


def bundle(*pairs):
    """Build a bundle the way `format_file_bundle` does, without touching disk."""
    parts = ["### 라벨\n"]
    for rel, body in pairs:
        parts.append(f"{_SENTINEL}#### `{rel}`\n```\n{body}\n```\n")
    return "".join(parts)


def chunk_len(rel, body):
    return len(f"{_SENTINEL}#### `{rel}`\n```\n{body}\n```\n")


def fit(text, budget):
    """`_fit_bundle` → {"text", "dropped"}."""
    return run_in_orchestrator(
        """
        text, dropped = orch._fit_bundle(ARG[0], ARG[1])
        emit({"text": text, "dropped": dropped})
        """,
        [text, budget],
    )


def kept_bodies(text):
    """Paths whose BODY is in the output (a stub carries the path but no fence)."""
    return re.findall(r"^#### `([^`]+)`\n```\n", text, re.M)


def notice_sections(text):
    """{"priority", "unreadable"} → the names listed under each notice heading."""
    sections = {"priority": [], "unreadable": []}
    at = text.find(HEADING)
    if at < 0:
        return sections
    current = None
    for line in text[at:].splitlines():
        if line.startswith(PRIORITY_HEADING):
            current = "priority"
        elif line.startswith(UNREADABLE_MARK):
            current = "unreadable"
        else:
            m = re.match(r"^- `([^`]+)`$", line)
            if m and current:
                sections[current].append(m.group(1))
    return sections


UNREADABLE_MARK = run_in_orchestrator("emit(orch.UNREADABLE_OMITTED_HEADING)")
DIFF_LABEL = "<git diff origin/main...HEAD -- codebase>"
# What `session.truncate_to_budget` leaves when it clips (the nothing-fits fallback).
CLIPPED = "truncated due to size limit"


class GreedyFillTest(unittest.TestCase):
    """A file that fits is carried even when one ranked ahead of it does not."""

    # The 2026-09-10 sizes recorded on the Task, as chunk lengths.
    SHARE = 104_857

    def _case(self):
        sizes = {"spec/CLE-A/CLE-A-1.md": 82_740, "spec/CLE-A/CLE-A-2.md": 29_470,
                 "spec/CLE-A/CLE-A-3.md": 8_289}
        pairs = []
        for rel, size in sizes.items():
            pairs.append((rel, "x" * (size - chunk_len(rel, ""))))
        # The rest of the scope: many ordinary documents behind the three.
        for i in range(20):
            rel = f"spec/CLE-Z/CLE-Z-{i}.md"
            pairs.append((rel, "z" * 20_000))
        return pairs

    def test_rank_three_survives_when_rank_two_does_not_fit(self):
        """Canary (i). Tail drop killed rank 3 together with rank 2."""
        pairs = self._case()
        out = fit(bundle(*pairs), self.SHARE)
        kept = kept_bodies(out["text"])
        self.assertIn("spec/CLE-A/CLE-A-1.md", kept)
        self.assertIn("spec/CLE-A/CLE-A-3.md", kept,
                      "rank 3 fits after rank 1 and must not die with rank 2")
        self.assertNotIn("spec/CLE-A/CLE-A-2.md", kept)
        self.assertIn("spec/CLE-A/CLE-A-2.md", notice_sections(out["text"])["priority"])
        self.assertLessEqual(len(out["text"]), self.SHARE)

    def test_an_oversized_first_document_does_not_empty_the_bundle(self):
        """Canary (ii). Measured: `CLE-CHAT-CORE` (101,434) led the bundle and 0 of 134 survived."""
        first = "spec/CLE-CHAT/CLE-CHAT-CORE.md"
        pairs = [(first, "c" * 101_434)] + [
            (f"spec/CLE-Z/CLE-Z-{i}.md", "z" * 22_708) for i in range(133)]
        out = fit(bundle(*pairs), self.SHARE)
        kept = kept_bodies(out["text"])
        self.assertNotIn(first, kept)
        self.assertGreaterEqual(len(kept), 3, "the documents behind the oversized one fit and were dropped")
        self.assertEqual(kept[:3], ["spec/CLE-Z/CLE-Z-0.md", "spec/CLE-Z/CLE-Z-1.md",
                                    "spec/CLE-Z/CLE-Z-2.md"], "the fill must follow bundle order")
        self.assertIn(first, notice_sections(out["text"])["priority"])

    def test_a_dropped_file_really_did_not_fit(self):
        """Greedy, not merely "something survives": no dropped file fits in what is left."""
        pairs = self._case()
        out = fit(bundle(*pairs), self.SHARE)
        room = self.SHARE - len(out["text"])
        sizes = {rel: chunk_len(rel, body) for rel, body in pairs}
        for rel in out["dropped"]:
            with self.subTest(rel=rel):
                self.assertGreater(sizes[rel], room)


class GeneratedBundleInvariantTest(unittest.TestCase):
    """The invariants the curated cases cannot cover, over generated bundles.

    Sizes, counts and budgets come from a seeded generator so a
    failure reproduces. Invariants: never over budget; every file either whole
    in the body or named exactly once; kept files in bundle order; and no
    dropped file would have fit in the room left (greedy maximality).
    """

    def test_invariants_hold_for_generated_bundles(self):
        rng = random.Random(20261107)
        cases = []
        for _ in range(60):
            n = rng.randint(1, 40)
            pairs = [(f"spec/CLE-G/CLE-G-{i}.md", "g" * rng.choice(
                [1, 5, 40, 300, 2_000, 9_000, 30_000])) for i in range(n)]
            text = bundle(*pairs)
            budget = rng.randint(200, max(201, len(text) + 500))
            cases.append({"pairs": pairs, "text": text, "budget": budget})
        results = run_in_orchestrator(
            """
            out = []
            for case in ARG:
                text, dropped = orch._fit_bundle(case["text"], case["budget"])
                out.append({"text": text, "dropped": dropped})
            emit(out)
            """,
            cases,
        )
        for i, (case, res) in enumerate(zip(cases, results)):
            with self.subTest(case=i):
                text, dropped = res["text"], res["dropped"]
                rels = [rel for rel, _ in case["pairs"]]
                self.assertLessEqual(len(text), case["budget"])
                kept = kept_bodies(text)
                self.assertEqual(kept, [r for r in rels if r in kept], "kept files out of order")
                self.assertEqual(sorted(kept + dropped), sorted(rels),
                                 "a file is neither kept whole nor reported dropped")
                if CLIPPED in text:
                    # Not even the notice fits (budgets of a few hundred characters):
                    # the pre-existing fallback clips it, so only the accounting holds.
                    continue
                if dropped:
                    self.assertIn(HEADING, text)
                    sections = notice_sections(text)
                    self.assertEqual(sorted(sections["priority"]),
                                     sorted(dropped), "the notice does not name the drops")
                if HEADING in text and len(text) < case["budget"]:
                    room = case["budget"] - len(text)
                    for rel, body in case["pairs"]:
                        if rel in dropped:
                            self.assertGreater(chunk_len(rel, body), room, rel)


class OmissionNoticeTest(unittest.TestCase):
    """What the checker reads about the files it did not get."""

    def test_every_drop_is_listed_with_an_instruction_and_leaves_a_stub(self):
        text = bundle(("spec/a.md", "A" * 400), ("spec/p.md", "P" * 3_000),
                      ("spec/q.md", "Q" * 3_000))
        out = fit(text, 1_600)["text"]
        self.assertEqual(sorted(notice_sections(out)["priority"]), ["spec/p.md", "spec/q.md"])
        self.assertIn("Read", out)
        self.assertIn("미검증 관점", out, "the checker is not told how to report what it did not read")
        body = out.split(HEADING)[0]
        self.assertIn("#### `spec/p.md`", body)
        self.assertIn("#### `spec/q.md`", body)


class FallbackTest(unittest.TestCase):
    """The two branches for budgets below "every body dropped"."""

    _SMALL = ("spec/CLE-F/CLE-F-small.md", "s" * 20)
    _PAIRS = [(f"spec/CLE-F/CLE-F-{i}.md", "f" * 2_000) for i in range(10)] + [_SMALL]

    def _floor(self):
        """(head length, notice length) with every file dropped."""
        return run_in_orchestrator(
            """
            text = ARG
            head = text.split(orch._BUNDLE_FILE_SENTINEL)[0]
            rels = [orch._chunk_rel(orch._BUNDLE_FILE_SENTINEL + c)
                    for c in text.split(orch._BUNDLE_FILE_SENTINEL)[1:]]
            emit([len(head), len(orch._omitted_notice(rels))])
            """,
            bundle(*self._PAIRS),
        )

    def test_stubs_are_given_up_before_the_names_and_the_files(self):
        """Ten stubs (~150 characters each) do not fit; the names and the small file do.

        Giving up the stubs is what leaves room for the small file. Going
        straight to the nothing-fits branch also drops the stubs, so only the
        small file tells the two apart.
        """
        head, notice = self._floor()
        budget = head + notice + chunk_len(*self._SMALL) + 30
        out = fit(bundle(*self._PAIRS), budget)
        big = [rel for rel, _ in self._PAIRS[:-1]]
        self.assertLessEqual(len(out["text"]), budget)
        self.assertNotIn(CLIPPED, out["text"], "the notice fits and must not be clipped")
        self.assertNotIn("본문 생략됨", out["text"], "stubs that do not fit were kept")
        self.assertEqual(kept_bodies(out["text"]), [self._SMALL[0]])
        self.assertEqual(sorted(notice_sections(out["text"])["priority"]), sorted(big))
        self.assertEqual(sorted(out["dropped"]), sorted(big))

    def test_nothing_fits_reports_every_file_dropped_within_the_budget(self):
        head, notice = self._floor()
        budget = head + notice // 2
        out = fit(bundle(*self._PAIRS), budget)
        self.assertLessEqual(len(out["text"]), budget)
        self.assertEqual(sorted(out["dropped"]), sorted(rel for rel, _ in self._PAIRS))
        self.assertIn(HEADING, out["text"], "the notice heading is the first thing to survive")


class UnreadableChunkTest(unittest.TestCase):
    """A dropped `--impl-done` diff is not a file: it must not be listed as one to `Read`.

    Code round 1 on `CLE-T-TR583V` caught the target bundle sending the diff
    label to the priority list with a `Read` instruction it cannot satisfy. The
    record must still carry it: losing the diff is the cut that matters most.
    """

    _TEXT = bundle((DIFF_LABEL, "D" * 3_000), ("spec/a.md", "A" * 400))

    def test_the_notice_lists_the_diff_apart_from_the_files_to_read(self):
        out = fit(self._TEXT, 1_600)
        self.assertEqual(out["dropped"], [DIFF_LABEL])
        sections = notice_sections(out["text"])
        self.assertEqual(sections["unreadable"], [DIFF_LABEL])
        self.assertEqual(sections["priority"], [])
        self.assertNotIn(PRIORITY_HEADING, out["text"])
        self.assertIn("git -C", out["text"], "the checker is not told how to see the diff")
        self.assertIn("미검증 관점", out["text"])

    def test_stderr_samples_what_checkers_open_and_lists_what_nobody_compares(self):
        must_open = [DIFF_LABEL] + [f"/w/spec/CLE-S/CLE-S-{i}.md" for i in range(6)]
        err = run_in_orchestrator(
            """
            import contextlib, io
            buf = io.StringIO()
            with contextlib.redirect_stderr(buf):
                named = [f"spec/CLE-C/CLE-C-{i}.md" for i in range(9)]
                orch._report_target_omissions({c: (None, ARG, named, False) for c in ("one", "two")})
            emit(buf.getvalue())
            """,
            must_open,
        )
        lines = err.strip().splitlines()
        self.assertEqual(len(lines), 12, err)
        self.assertIn("[one · two]", lines[0])
        self.assertIn(", ".join(must_open[:5]) + " 외 2개", lines[0])
        self.assertNotIn(must_open[5], lines[0])
        # 이름만 남긴 문서는 대조하지 않은 것이라 몇 편을 접지 않고 모두 적는다.
        self.assertIn("문서 9개는 본문을 대조하지 않는다", lines[1])
        self.assertEqual([x.strip() for x in lines[2:11]], [f"spec/CLE-C/CLE-C-{i}.md" for i in range(9)])


_MINI = textwrap.dedent(
    """
    def big_mirror(tmp, sizes, *, extra_files=(), commit_after=True):
        '''sizes: {key: (area, type, chars)}. main has everything; `work` adds `extra_files`.'''
        root = os.path.join(tmp, "repo")
        _harness.make_temp_git_repo(root)
        for key, (area, type_, n, body) in sizes.items():
            _harness.write_mirror_doc(root, key, area=area, type_=type_, body=body + "x" * n + "\\n")
        _harness.git_in(root, "add", "-A")
        _harness.git_in(root, "commit", "-qm", "base")
        _harness.git_in(root, "update-ref", "refs/remotes/origin/main", "HEAD")
        _harness.git_in(root, "checkout", "-qb", "work")
        for rel, body in extra_files:
            path = os.path.join(root, rel)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as fh:
                fh.write(body)
        if extra_files and commit_after:
            _harness.git_in(root, "add", "-A")
            _harness.git_in(root, "commit", "-qm", "work")
        return root

    def heads(text):
        import re
        return re.findall(r"^#### `([^`]+)`\\n(?:```|\\n```diff)", text, re.M)
    """
)


class ImplDoneSurvivalTest(unittest.TestCase):
    """Canary (iii): the diff and the declared scope outlive the added documents.

    The order itself is pinned in `test_consistency_bundle_priority`
    (`test_the_diff_leads_then_the_scope_then_the_covering_documents`); this is
    what the order buys under a real budget.

    Replaying PR #1654 put seven `## 구현 위치` documents (tier 1) ahead of the
    diff, and the four scope documents filled the budget, so the diff was
    cut from every prompt. A dropped spec document can still be opened by path;
    the diff label is not a file, and the recorded incidents are checkers that
    judged "spec vs implementation" without the implementation.
    """

    def _run(self, budget):
        impl = "## 구현 위치\n\n- `codebase/a/**`\n\n"
        return _harness.run_in_orchestrator(
            _PREAMBLE + _MINI,
            """
            import tempfile
            with tempfile.TemporaryDirectory() as tmp:
                root = big_mirror(tmp, {
                    "CLE-AAA-SCOPE": ("CLE-AAA", "feature", 6_000, "범위 문서\\n"),
                    "CLE-BBB-COVER": ("CLE-BBB", "feature", 17_000, ARG["impl"]),
                }, extra_files=[("codebase/a/x.ts", "export const changed = 1;\\n")])
                ctx = orch.collect_context(Args(impl_done="CLE-AAA-SCOPE", diff_base="origin/main"), root)
                target, must_open, named, _ = orch._fit_target(ctx, ARG["budget"], ctx["exact_docs"])
                emit({"all": heads(ctx["target_doc"]), "kept": heads(target),
                      "text": target, "must_open": must_open, "named": named})
            """,
            {"budget": budget, "impl": impl},
        )

    def test_a_large_covering_document_does_not_push_out_the_diff_or_the_scope(self):
        # The diff with either document fits,
        # all three do not: the cover (≈17K) goes in ahead of the scope (≈6K) only if
        # it is ranked first, which is the order this replaced.
        out = self._run(24_000)
        self.assertTrue(any(h.startswith("<git diff") for h in out["kept"]), out["kept"])
        self.assertIn("spec/CLE-AAA/CLE-AAA-SCOPE.md", out["kept"])
        self.assertNotIn("spec/CLE-BBB/CLE-BBB-COVER.md", out["kept"])
        self.assertIn("export const changed", out["text"])
        self.assertEqual(out["must_open"], [], "a covering document is not demanded")
        self.assertEqual(out["named"], ["spec/CLE-BBB/CLE-BBB-COVER.md"])


if __name__ == "__main__":
    unittest.main()
