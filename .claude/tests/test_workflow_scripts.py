"""Syntax + shared-block drift guards for `.claude/workflows/*.js`.

## Why a bespoke syntax check

A workflow script has `export const meta = …` (ESM-only) *and* a top-level `return`
(CJS-only), so it is valid as neither module kind on its own — only the harness's VM
wrapper makes it parseable. `node --check` on these files therefore **exits 0 even for a
duplicate `const`** (verified 2026-07-17: `node --check` catches that error in a normal
file, but silently passes these). Anyone reaching for `node --check` here gets a false
green — exactly the class of failure the workflows themselves were fixed for.

We reproduce the harness's wrapping (async function body) and let Node parse *that*.

## Why a drift guard

The workflow sandbox cannot import: static `import` → "SyntaxError: import call expects
one or two arguments"; dynamic `import()` → "Error: import() is not available in workflow
scripts" (both measured 2026-07-17). So the report-return contract must be duplicated in
all three fan-out workflows, and the read check in the two whose prompts are split into pages.
`_lib/*.mjs` holds the canonical text; this guard fails the build when a copy drifts from it. The bug that made this
contract necessary was itself a duplicated comment that drifted — so the duplication is
kept honest mechanically, not by intention.
"""

from __future__ import annotations

import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from _harness import REPO_ROOT

WORKFLOWS_DIR = REPO_ROOT / ".claude" / "workflows"
LIB_DIR = WORKFLOWS_DIR / "_lib"
FAN_OUT = ["ai-review.js", "consistency-check.js", "merge-coordinate.js"]
# 공유 블록 이름(`_lib/<이름>.mjs`) → (블록에 있어야 하는 이름, 복사본을 두는 workflow).
# merge 세션의 프롬프트는 쪽으로 나누지 않으므로 read-coverage 를 쓰지 않는다.
SHARED_BLOCKS = {
    "agent-return": ("parseAgentReturn", FAN_OUT),
    "read-coverage": ("readGaps", ["ai-review.js", "consistency-check.js"]),
}


def _extract_block(text: str, block: str) -> str | None:
    end = f"<<< SHARED-BLOCK: {block}"
    i = text.find(f">>> SHARED-BLOCK: {block}")
    j = text.find(end)
    if i < 0 or j < 0:
        return None
    # Include the end marker line so a truncated paste cannot pass.
    return text[i:j + len(end)]


def _check_syntax(path: Path) -> subprocess.CompletedProcess:
    src = path.read_text(encoding="utf-8")
    # Strip the ESM-only `export` and wrap in the async body the harness supplies, so the
    # top-level `return` and `await` are legal. This is the only parse that matches how
    # the script actually runs.
    body = re.sub(r"^export\s+const\s+meta\s*=", "const meta =", src, count=1, flags=re.M)
    wrapped = (
        "void (async function(args, agent, parallel, pipeline, log, phase, workflow, budget){\n"
        + body
        + "\n});\n"
    )
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False, encoding="utf-8") as t:
        t.write(wrapped)
        tmp = t.name
    try:
        return subprocess.run([_node(), "--check", tmp], capture_output=True, text=True)
    finally:
        Path(tmp).unlink(missing_ok=True)


def _node() -> str:
    return "node"


class WorkflowScriptSyntaxTest(unittest.TestCase):
    def test_every_workflow_parses_as_the_harness_wraps_it(self):
        for name in sorted(p.name for p in WORKFLOWS_DIR.glob("*.js")):
            with self.subTest(workflow=name):
                r = _check_syntax(WORKFLOWS_DIR / name)
                self.assertEqual(r.returncode, 0, f"{name} failed to parse:\n{r.stderr}")

    def test_the_check_actually_catches_a_duplicate_declaration(self):
        # Without this, a silently-broken checker would make every test above vacuous —
        # which is what `node --check` alone does to these files.
        src = (WORKFLOWS_DIR / "consistency-check.js").read_text(encoding="utf-8")
        with tempfile.TemporaryDirectory() as d:
            sabotaged = Path(d) / "consistency-check.js"
            sabotaged.write_text(src + "\nconst usable = 1\n", encoding="utf-8")
            r = _check_syntax(sabotaged)
        self.assertNotEqual(r.returncode, 0, "syntax guard is vacuous — it passed a duplicate const")


class SharedBlockDriftTest(unittest.TestCase):
    def test_lib_defines_the_canonical_blocks(self):
        self.assertEqual(sorted(SHARED_BLOCKS), sorted(p.stem for p in LIB_DIR.glob("*.mjs")))
        for block, (symbol, _) in SHARED_BLOCKS.items():
            with self.subTest(block=block):
                text = _extract_block((LIB_DIR / f"{block}.mjs").read_text(encoding="utf-8"), block)
                self.assertIsNotNone(text, f"{block}.mjs lost its SHARED-BLOCK markers")
                self.assertIn(symbol, text)

    def test_workflows_mirror_the_blocks_verbatim(self):
        for block, (_, workflows) in SHARED_BLOCKS.items():
            canonical = _extract_block((LIB_DIR / f"{block}.mjs").read_text(encoding="utf-8"), block)
            for name in workflows:
                with self.subTest(block=block, workflow=name):
                    got = _extract_block((WORKFLOWS_DIR / name).read_text(encoding="utf-8"), block)
                    self.assertIsNotNone(got, f"{name} is missing the SHARED-BLOCK — paste it from {block}.mjs")
                    self.assertEqual(
                        got,
                        canonical,
                        f"{name}'s {block} block drifted from {block}.mjs. Edit the _lib file, "
                        f"then paste the marked block verbatim into all of: {', '.join(workflows)}",
                    )

    def test_guard_filename_references_point_at_this_file(self):
        """마커 **밖**의 헤더 주석도 이 파일을 가리켜야 한다.

        `_extract_block()` 은 마커 사이만 비교하므로, 그 위 4~5줄의 "MIRROR of…" 헤더
        주석은 **구조적으로 이 가드의 사각지대**다. 실제로 그 자리에서 드리프트가 났다:
        가드 테스트 파일이 `test_workflow_shared_block.py` → `test_workflow_scripts.py`
        로 바뀌었는데 마커 줄만 갱신되고 헤더 주석 3곳이 옛 이름을 계속 가리켰다.
        존재하지 않는 파일을 "이걸 돌려라" 로 안내하는 상태였다(`20_21_06` 다수 지적).

        파일명을 하드코딩하지 않고 **이 테스트 파일 자신의 이름**과 대조한다 — 다음에
        이름이 또 바뀌면 이 단언이 같이 따라간다.
        """
        me = Path(__file__).name
        stale = re.compile(r"\.claude/tests/(test_\w+\.py)")
        for path in sorted(LIB_DIR.glob("*.mjs")) + [WORKFLOWS_DIR / n for n in FAN_OUT]:
            text = path.read_text(encoding="utf-8")
            for lineno, line in enumerate(text.split("\n"), 1):
                for referenced in stale.findall(line):
                    with self.subTest(file=path.name, line=lineno):
                        self.assertEqual(
                            referenced,
                            me,
                            f"{path.name}:{lineno} points at `{referenced}`, which is not "
                            f"this guard (`{me}`). The SHARED-BLOCK markers are checked "
                            f"verbatim but this line sits outside them — that blind spot "
                            f"is exactly where the last drift happened.",
                        )

    def test_no_fan_out_workflow_still_defaults_a_missing_status_to_success(self):
        # The exact regression: `return m ? m[1] : 'success'` turned a contract-breaking
        # agent into a fake success and dropped its findings from the verdict.
        for name in FAN_OUT:
            with self.subTest(workflow=name):
                src = (WORKFLOWS_DIR / name).read_text(encoding="utf-8")
                self.assertNotIn(
                    "'success'\n}", src.replace(" ", ""),
                    f"{name} appears to default a missing STATUS to success again",
                )
                self.assertIn("no_status", src, f"{name} lost the no_status default")


if __name__ == "__main__":
    unittest.main()
