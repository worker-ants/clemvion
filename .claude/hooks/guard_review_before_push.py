#!/usr/bin/env python3
"""PreToolUse hook — block `git push` when the branch carries `codebase/**`
changes that a passed NERV code-review round does not cover.

Registered in `.claude/settings.json` for the `Bash` matcher. This is the hard
gate for the "review/fix 를 PR 로 미룸" failure mode: you cannot ship the branch
(push → PR) while code changes remain unreviewed or while a review left
Critical/Warning items unresolved.

Since NERV cutover stage 2 (NERV Task `CLE-T-4ABTG7`) the verdict comes from the
NERV review gate API (N1) instead of `review/**` files — see `_lib/review_guard.py`
for the rule. The CI backstop (`scripts/check-review-gate.py`) applies the same
rule on every PR, independent of this hook's push detection, so a push this
regex misses is still caught before merge.

Contract (same as guard_default_branch_edit.py):
  exit 0 → allow the tool call.
  exit 2 → block; stderr is shown to Claude as the refusal reason.
  any other → treated as runtime error; tool call proceeds (fail-open).

Only `git push` commands are inspected; every other Bash command passes
through untouched. The gate evaluates not just the hook's own cwd but also
any other checked-out worktree the command names (by branch or by path) —
see "Which worktree(s) does this push publish?" below for why (a cwd-only
check was a working bypass). One gate runs:
  - REVIEW gate (`_lib/review_guard.py`) — unreviewed `codebase/**` changes.
    Override: `BYPASS_REVIEW_GUARD=1` (a conscious one-off).
The PLAN gate (`_lib/plan_guard.py`, "PR 전 plan 갱신/이동") left with `plan/` in
NERV cutover stage 3 (NERV Task `CLE-T-FN2JWK`): work tracking is NERV Tasks, and
the NERV done gate (evidence + `spec_impact`) replaces it.

Fail-open is OBSERVED, not silent (policy decision 2026-07-23,
harness-guard-followups §E). When a gate cannot answer — its module failed to
import, `evaluate_*()` raised, or push detection itself blew up — the push is
still allowed, but the hook emits an explicit "this push was not checked"
banner (to the model — see `_report` for which channel) and records the
CONSECUTIVE count in
`.claude/state/push_guard_failopen.json`; three in a row escalates the wording.
Only a push where EVERY gate in `_ALL_GATES` answered clears the counter. A
blocking answer counts: the gate worked. A BYPASS_* skip and a non-push are
"no evidence" — not "healthy" — and leave the streak untouched. That
predicate was wrong three times in review, each time by accepting weaker
evidence than "all of them answered", so `_report_fail_open` compares against
the named `_ALL_GATES` set rather than testing truthiness. Read it there before
changing anything here.
"""

from __future__ import annotations

import inspect
import io
import json
import os
import re
import subprocess
import sys
import traceback

THIS_DIR = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(THIS_DIR, "_lib"))

# Imported best-effort: a failure to import the gate (e.g. a syntax error
# introduced in that module) must be counted as fail-open, not crash the hook.
_REVIEW_IMPORT_ERROR = ""

try:
    from review_guard import evaluate_review  # noqa: E402
except Exception as exc:  # noqa: BLE001
    traceback.print_exc(file=sys.stderr)
    _REVIEW_IMPORT_ERROR = f"{type(exc).__name__}: {exc}"
    evaluate_review = None  # review gate disabled — counted as fail-open.

# Guarded: extracting this reporting into _lib/ means the hook now depends on a
# module that can be absent or broken. Losing it must not cost the *signal* —
# silence is the exact failure this mechanism exists to prevent — so the
# fallback still prints a banner, just without the streak counting.
try:
    import failopen_state  # noqa: E402
except Exception:  # noqa: BLE001
    failopen_state = None

# Same reasoning, for the channel itself: the allow-path banner only reaches the
# model inside the PreToolUse JSON envelope. `_deliver_to_model` keeps a local
# copy of that envelope for when this import fails.
try:
    import hook_output  # noqa: E402
except Exception:  # noqa: BLE001
    hook_output = None


# And for the input: without a payload there is no command to recognise, and the
# push would pass unseen. The stand-in reads the same two fields and lets a bad
# payload raise, which `main()` counts as DETECTION.
try:
    from hook_input import payload_cwd, read_payload  # noqa: E402
except Exception:  # noqa: BLE001
    traceback.print_exc(file=sys.stderr)

    def read_payload() -> dict:
        return json.loads(sys.stdin.read() or "{}")

    def payload_cwd(payload: dict):
        return payload.get("cwd")


# ---------------------------------------------------------------------------
# Push detection = BLIND first pass + an enumerated allowlist of releases.
#
# FIRST PASS (this regex) is deliberately ignorant: it scans raw text for
# `git … push` in any spelling. That ignorance is the point — it has no false
# NEGATIVES that a shell-aware parser would introduce. A 2026-07-17 rewrite
# that determined the git *subcommand* with shlex was REVERTED after /ai-review
# found a new false-negative class every round (`git $'push'`, `git $"push"`,
# backticks, `bash -c "… && git push"`, quote splitting …): the shell's
# text-transforming features are an UNBOUNDED surface, whereas this regex's
# defect (false POSITIVES) is a finite, enumerable one. Do not "improve" this
# regex into a parser — that trade goes the wrong way.
# SoR: 옛 plan `harness-push-guard-subcommand-detection.md`(git 이력).
#
# DO NOT EDIT this pattern. Releases belong in _redact_inert_text() below, which
# is the bounded half of the design. test_push_guard_allowlist.py pins this
# exact source string as the differential baseline.
#
# FIXED (harness-guard-followups §J, 2026-07-24). The env-prefix group used to
# be `\S+`, which stops at the space INSIDE a quoted value: with
# `GIT_SSH_COMMAND="ssh -i ~/.key" git push origin main` nothing matched at all,
# so main() returned 0 and BOTH gates were skipped without even a fail-open
# banner. The first fix (`"[^"]*"`) still lost values holding an escaped `\"`,
# so the double-quoted alternative uses the same escape-aware body `_MESSAGE_ARG`
# below already had. Byte-identical to `guard_default_branch_bash._MUTATING`;
# `EnvValueSubpatternSharedTest` fails if the two ever drift.
#
# FIXED (§L, same day), and the fix also removed a LIVE ReDoS the §J shape had
# been carrying. Two things were wrong with one alternation:
#
#   1. FALSE NEGATIVE. `A="a b"c git push` is legal shell (the value is `a bc`)
#      and nothing matched it: the quoted branch stopped at the closing quote
#      and then demanded whitespace, while `\S+` could not span the space inside
#      the quotes. Same silent bypass as §J, so the same class of damage.
#   2. CATASTROPHIC BACKTRACKING. `'…'|"…"|\S+` are NOT disjoint — a quoted
#      value that spans whitespace has a second parse in which `\S+` stops at
#      that space. When the text after it still looks like an assignment, both
#      parses stay viable at every repetition and the engine explores 2^k of
#      them. Measured on the pre-fix pattern: `A="x y=z" ` ×24 + a failing tail
#      = 6.4s, ×28 = over 15s — from a 286-BYTE command. This hook gates every
#      Bash call synchronously, so that is a frozen session or a harness timeout
#      into fail-open: the very outcome §J and §L exist to prevent.
#
# So the prefix is now TWO branches, tried in order, each internally unambiguous:
#
#   branch 1  the value is a SEQUENCE of pieces, and quotes may span whitespace
#   branch 2  the value is one `\S+` token, exactly as before §J
#
# Their union is a strict superset of every earlier pattern (`GeneratedFloorTest`
# proves it over generated inputs, not a curated list), and because the choice
# between them is made ONCE — not per repetition — neither branch can trade
# parses with the other. Branch 1's five alternatives are mutually exclusive:
#
#   'x'  "x"       a closed quoted run (the double-quoted body stays
#                  escape-aware so an embedded \" cannot end it early)
#   '    "         a quote with NO closer anywhere ahead — the negative
#                  lookahead is what keeps this disjoint from the branches above
#   [^\s'"]        exactly ONE ordinary character — deliberately not `+`, so
#                  two adjacent runs cannot be re-split
#
# No alternative shares a first character with another, so a value has exactly
# one parse; and no piece can START with whitespace, so giving a piece back can
# never let the following separator token succeed (that token is `[^\S\n]+` since
# §M below — the argument holds for either spelling). Branch 2 is unambiguous for the same
# reason. Measured, not asserted: every shape above is under 45ms at 40k
# repetitions, and `BacktrackingTest` pins the rival-parse shape that used to
# hang. Branch 2 is also why `A='x git push` still matches — that unclosed-quote
# class was the §J follow-up's 28-command regression.
#
# `_SEGMENT_IS_GIT` below deliberately keeps a bare `\S+`: it sits on the
# RELEASE path, where a miss means "not released" — i.e. still blocked, the safe
# direction. Widening a release path needs its own justification
# (`ReleasePathNarrownessTest` pins the current behaviour).
#
# FIXED (§M, 2026-07-25) — TWO coupled changes; the second is not optional.
#
# (a) The separator class listed `^ && ; |` but NOT `\n`, so a push on its OWN
# LINE — after any command that is not itself `git …push` — was invisible to the
# blind pass: `main()` returned 0 with neither gate run nor a fail-open banner.
# That is this repo's most common push form (`cd <worktree>\ngit push …`), a
# working bypass of BOTH gates from the pattern's inception (the LEGACY floor
# missed it too). The sibling `_SEGMENT_SPLIT` below AND `guard_default_branch_
# bash`'s already list `\n`; the push detector was the lone omission — which is
# why the default-branch guard fired on the same multi-line commands while this
# one stayed silent (that guard splits on separators first, this one matches the
# whole string). The corpus's only newline case (`git add -A\ngit push`) matched
# by ACCIDENT — its preceding `git` let `git\b[^&;|]*\bpush\b` walk across the
# newline — hiding the gap from every differential test.
#
# (b) But adding `\n` to the separator ALONE re-introduced a §L-class ReDoS. The
# env-value repetition closed on `\s+`, which MATCHES `\n`, so `A=v\n` had two
# parses — an env assignment ending in `\s+=\n`, OR a separator `\n` starting a
# fresh segment. Both stay viable at every repetition, and on a failing tail the
# engine explores them all: measured `A=v\n`×20000 + a non-push tail = 30s (a
# frozen PreToolUse gate → the very fail-open §J/§L exist to prevent). MULTILINE
# `^` does NOT fix this — it makes the boundary zero-width but `\s+` still eats
# the newline, so the two parses remain (measured: still 30s). The fix is to make
# them DISJOINT: the env-value repetition now closes on `[^\S\n]+` (whitespace
# EXCEPT newline), so a newline can ONLY be a separator, never part of an
# assignment. `A=v\n`×20000 + tail is then 5ms. `guard_default_branch_bash`
# splits on `\n` before matching, so its segments never contain one — the same
# `[^\S\n]+` there is behaviourally identical, and keeping the two byte-identical
# is what `EnvValueSubpatternSharedTest` enforces.
#
# (c) The SAME narrowing is required on the `\s*` that follows the separator, and
# the first §M draft missed it — /ai-review caught it as a CRITICAL. Once `\n` is
# a separator, a run of K newlines offers K distinct match STARTS, and a `\s*`
# there re-consumes (then gives back) the rest of the run at every one of them:
# O(K²). Measured on the draft: 16k newlines = 6.3s, 50k = 62s — input ×2, time
# ×4. Narrowing it to `[^\S\n]*` makes the newline belong to exactly one starting
# position (50k = 4ms) and changes nothing about what matches: a blank line or an
# indented continuation is still found, because a LATER newline in the run
# supplies the separator (`cd /x\n\n  git push` still matches — pinned in
# `NewlineSeparatorTest`).
#
# NOT DONE, deliberately: the review also suggested truncating to
# `_MAX_REDACTION_INPUT` before this first `search`. That would introduce a fresh
# BYPASS — `echo <16KB of padding>\ngit push` truncates to text with no push in
# it, so `_is_git_push` returns False and BOTH gates skip (measured). The cap
# exists only on the RELEASE path below, where exceeding it returns True (block)
# — the safe direction. A length cap may never gate DETECTION.
#
# (d) `&` — the bash BACKGROUND operator — was never in the separator class, so
# `sleep 5 & git push` and `npm run build & git push` were not detected at all
# (measured): the same total gate skip as §J/§L/§M(a), just spelled with a
# different separator. It predates §M; `guard_default_branch_bash._SEGMENT_SPLIT`
# has listed `&` all along, which is the sibling-comparison that should have
# caught it three fixes ago. Note the `&&` alternative must stay AHEAD of the
# class so a chain still matches at its first character.
#
# (e) The tail `[^&;|]*` did not exclude `\n`, and once (a) made `\n` a
# separator that turned into a fresh O(n²): every `git`-prefixed line is now a
# match START, and from each one the tail scans across all remaining lines
# looking for `push` before failing. Measured on the (a)–(c) state: 6k
# `git log x\n` lines + a failing tail = 3.7s, 12k = 14.7s (×2 input → ×4 time);
# before §M the same input was 2.8ms because only `^` could start a match.
#
# §O (2026-07-25) tried to close the one thing (e) cost — the backslash LINE
# CONTINUATION (`git \<newline>  push origin main`), which the shell joins and
# really runs, and which the LEGACY floor still catches. Two approaches, five
# CRITICALs, all reverted. The record matters more than the attempts:
#
#   pre-fold (rewrite the text, then match)
#     · ignored backslash PARITY, so `echo a\\<LF>git push` — a literal
#       backslash then a REAL newline, two commands — lost its separator;
#     · replaced with a space, so `git pu\<LF>sh` stayed `pu sh`, and sat after
#       the `push` substring check so it never even ran for that shape;
#     · fatally, merged a heredoc body's last line into its TERMINATOR, so
#       `_commit_heredoc_spans` ran the span to the end of the command and
#       blanked every `git push` after it. `_commit_heredoc_spans` and
#       `_redact_inert_text` compute offsets against the ORIGINAL text — no
#       rewriting pre-pass can be safe here.
#   continuation-aware tail (`(?:[^&;|\n\\]|\\[^\n]|\\\n)*`)
#     · pairing every backslash with a following character stopped
#       `git \push` (ordinary escaping, no newline) from reaching `push` —
#       a WIDER miss than the gap being closed;
#     · re-introduced O(n²): repeated `git`-prefixed lines each ending in a real
#       continuation made every `git` a start whose tail re-scanned the rest
#       (measured 1600 lines = 504ms vs 0.55ms here, ×2 input → ×4 time).
#
# So the tail stays as (e) left it, and the continuation gap is ACCEPTED and
# pinned in CORPUS with its reason. It is a genuine differential-floor
# violation — legacy catches `git \<newline> push` and this does not — but every
# way of closing it measured worse than leaving it open, and the shapes it costs
# (a push split across lines by a backslash) are far rarer than the shapes the
# fixes broke (heredoc commits, `git \push`). Do not reopen this without
# measuring against BOTH lists above.
# SoR: 옛 plan `harness-push-detection-split-then-match.md`(git 이력).
#
# ── 왜 이 정규식이 `_lib/` 이 아니라 훅 파일 안에 있는가 ──────────────────────
# env-value 서브패턴이 `guard_default_branch_bash._MUTATING` 과 글자 그대로 같고,
# 그 동기화를 사람 손 + `EnvValueSubpatternSharedTest` 의 사후 비교가 맡는다. "DRY 하게
# 공유 상수로 빼자" 는 제안이 반복해서 나오는데(리뷰 §M, 2회차 W2), **의도적으로
# 거절한다**:
#
#   위 import 블록은 게이트별 best-effort 다 — 실패하면 심볼을 `None` 으로 두고 훅은
#   계속 돈다(한 모듈의 고장이 다른 게이트를 침묵시키지 않게). 정규식이 같은 경로로
#   들어오면 `None.search(...)` 가 되어 `AttributeError` 로 훅이 죽고, 하네스의
#   "non-0/non-2 = allow" 규칙에 따라 **모든 push 가 무검증 통과**한다. DRY 를 얻는 대신
#   "공유 모듈 하나가 깨지면 차단 게이트가 통째로 사라지는" 실패 모드를 사는 셈이다.
#   §J·§L·§M·#1002·#1005 가 반복해 닫아온 것이 정확히 "조용한 게이트 우회" 다.
#
# 이 성질은 주석이 아니라 **테스트로** 지킨다 — `test_guard_review_before_push_main.py`
# 의 `DetectionSurvivesABroken_libTest` 가 `_lib` 세 모듈을 전부 부순 채로 push 가
# 여전히 push 로 인식되는지 본다. 주석만으로는 부족하다는 근거가 있다: "keep identical"
# 주석은 §J 에서 세 곳 중 한 곳이 누락되는 것을 막지 못했다.
#
# 전면 공유(훅까지 `_lib` import)는 import 실패를 **fail-CLOSED**(exit 2)로 뒤집어야
# 안전해지는데, 그건 "가드가 깨지면 작업이 멈춘다" 는 정책 반전이라 별도 합의가 필요하다.
# 추적: NERV Task `CLE-T-ZJ1VW6`(옛 plan `harness-env-value-subpattern-dedup.md` 의 (C), git 이력).
_GIT_PUSH = re.compile(
    r"(?:^|&&|[;|&\n])[^\S\n]*(?:"
    r"(?:[A-Za-z_][A-Za-z0-9_]*="
    r"(?:'[^']*'|\"(?:\\.|[^\"\\])*\"|'(?![^']*')|\"(?!(?:\\.|[^\"\\])*\")|[^\s'\"])*"
    r"[^\S\n]+)*"
    r"|(?:[A-Za-z_][A-Za-z0-9_]*=\S+[^\S\n]+)*"
    r")"
    r"git\b[^&;|\n]*\bpush\b"
)

# Anything the shell expands makes a text region LIVE: a `push` inside one can
# actually execute. `git commit -m "$(git push)"` really does push (round-2
# regression), so a region containing these is never released.
# Process substitution `<(…)` / `>(…)` is deliberately absent: it is not
# recognised inside quotes or a heredoc body, which are the only regions this
# module ever releases (verified against a real shell during review).
_LIVE_EXPANSION = ("$(", "`", "${")

# A backslash-escaped pipe is a literal `|` character, never a pipe OPERATOR —
# in or out of quotes. The first pass treats it as a command separator, which is
# what makes `grep -n "a\|git push\|b" f` look like a fresh `git push` segment.
# Matches an ODD run of backslashes before `|` (so `\\|` — an escaped backslash
# followed by a REAL pipe — is left alone).
_ESCAPED_PIPE = re.compile(r"(?<!\\)(\\(?:\\\\)*)\|")

# `<<[-] DELIM` / `<<[-] 'DELIM'`. Body runs to a line that is exactly DELIM.
_HEREDOC_START = re.compile(r"<<-?\s*(?P<q>['\"]?)(?P<delim>[A-Za-z_][A-Za-z0-9_]*)(?P=q)")

# A heredoc body is released only when the command that OWNS the heredoc is
# itself the message-from-stdin idiom `git commit|tag … -F -`.
#
# "Owns" matters, and an earlier draft got it wrong: testing whether the opening
# LINE merely *mentions* `git commit -F -` is fooled by
# `echo "git commit -F -" | bash <<'EOF'` — the text sits in an echo argument
# while `bash` actually runs the body. So we take the LAST segment before `<<`
# and require that segment to BE the command (anchored, env assignments allowed).
# Split into three INDEPENDENT linear probes instead of one pattern with two
# greedy `[^\n]*` runs. Those two runs overlapped, so an input that repeats
# `commit` and never reaches `-F -` made the engine try every split between them
# — O(n²) (measured: input ×2 → time ×4; 28KB of `commit ` repeats took 0.64s,
# 84KB took ~6s, while the same length of ordinary text took 0.4ms). This hook
# gates every Bash call synchronously, so that is the same hang class as the
# `_MESSAGE_ARG` ReDoS. Each probe below scans once, with no nested quantifier
# over the same text.
_SEGMENT_IS_GIT = re.compile(r"^\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S+\s+)*git\b")
_COMMIT_OR_TAG = re.compile(r"\b(?:commit|tag)\b")
_STDIN_FILE_FLAG = re.compile(r"(?<![\w-])(?:-F|--file=?)\s*-(?![\w-])")

# Naive separator split. Splitting inside a quoted string can only move the
# boundary LATER — i.e. toward a segment less likely to look like a git commit —
# so naivety errs toward "do not release", the safe direction.
#
# `guard_default_branch_bash.py` splits the same way for the opposite reason:
# there a stray boundary costs a false nudge, never a missed block. Keep the two
# in view when either changes. (§J, which lived in `_GIT_PUSH` above, is fixed —
# both hooks now carry the same escape-aware env-value alternation.)
#
# DELIBERATELY out of sync with `_GIT_PUSH` since §M(d): that one gained `&`
# (the background operator) because missing a separator there is a missed BLOCK;
# here a missing separator only merges two commands into one segment, so the
# anchored `_SEGMENT_IS_GIT` fails to recognise an owner and the heredoc is NOT
# released — i.e. still blocked. This sits on the RELEASE path, where widening
# needs its own justification (`ReleasePathNarrownessTest`), so `&` stays out
# until something actually demands it. Measured: `echo x & git commit -F - <<EOF`
# with a `push` line in the body is not released, which is the safe direction.
_SEGMENT_SPLIT = re.compile(r"&&|[|;\n]")

# How much text before a `<<` marker the ownership check may look at. The owning
# command is short (`[VAR=val …] git commit|tag … -F -`), so this is generous.
_OWNER_WINDOW = 512

# Redaction is only attempted on commands up to this size. Every scan below is
# linear today, but three review rounds each found a different super-linear
# corner in this hand-written scanning code (an ambiguous alternation, two
# accumulating re-scans). This cap bounds the whole CLASS instead of the next
# instance: past it we skip redaction and simply block, which is the safe
# direction and exactly the pre-allowlist behaviour. Real Bash commands are
# orders of magnitude smaller — the longest commit message in this repo's own
# history is a few KB.
_MAX_REDACTION_INPUT = 16_384


def _owns_heredoc_as_message(prefix: str) -> bool:
    """True when the command immediately before `<<` is `git commit|tag … -F -`.

    Three single-pass probes rather than one regex: the segment must BE a git
    command, mention commit/tag, and carry the read-from-stdin flag AFTER that
    word. Keeping them separate is what makes this linear (see the constants).
    """
    segment = _SEGMENT_SPLIT.split(prefix)[-1]
    if not _SEGMENT_IS_GIT.match(segment):
        return False
    subcommand = _COMMIT_OR_TAG.search(segment)
    if subcommand is None:
        return False
    return bool(_STDIN_FILE_FLAG.search(segment, subcommand.end()))

# `-m '…'` / `-m "…"` / `--message=…` / `-F …` values. The two quote styles need
# DIFFERENT bodies, and conflating them was a real gate bypass (review
# 2026/07/23 14_23_23 C1):
#
#   single quotes — POSIX shell does NO escape processing inside '…'; the first
#     `'` always closes it (a quote cannot even be embedded). So the body is
#     literally "up to the next quote". Treating `\'` as an escape pair made
#     `git commit -m 'a\' && git push -- 'end'` read as one long message and
#     blanked the REAL `&& git push` out of existence.
#   double quotes — `\"` does escape, so escape pairs must be consumed. The two
#     alternatives are kept DISJOINT (`[^"\\]` excludes the backslash `\\.`
#     starts with). An overlapping version backtracked exponentially on a body
#     with no closing quote (same review, C2): this hook gates every Bash call
#     synchronously, so that hang freezes the session.
_MESSAGE_ARG = re.compile(
    r"(?:(?<=\s)|^)(?:-m|--message=|-F)\s*"
    r"(?:'(?P<sbody>[^']*)'"
    r"|\"(?P<dbody>(?:\\.|[^\"\\])*)\")",
    re.S,
)


def _is_inert(region: str) -> bool:
    """True when the shell cannot execute anything inside `region`."""
    return not any(tok in region for tok in _LIVE_EXPANSION)


def _blank_spans(text: str, spans: list[tuple[int, int]]) -> str:
    """Replace every span with spaces in ONE linear rebuild.

    Length is preserved, so offsets collected against `text` stay valid. Blanking
    each span with its own slice-and-concat would copy the whole string per span
    — O(n·k), quadratic on a command with many `-m` values.
    """
    if not spans:
        return text
    parts: list[str] = []
    prev = 0
    for start, end in sorted(spans):
        if start < prev:  # overlapping span already covered by the previous one
            continue
        parts.append(text[prev:start])
        parts.append(" " * (end - start))
        prev = end
    parts.append(text[prev:])
    return "".join(parts)


def _redact_inert_text(command: str) -> str:
    """Blank regions that are provably inert TEXT, so the blind pass can be
    re-run without them.

    This is the ENUMERATED half of the design. Each rule releases one proven
    false-positive shape; everything else stays blocked. The safety property
    that makes this bounded: a rule that matches too NARROWLY just leaves the
    command blocked (today's behaviour — safe), so only over-matching is
    dangerous, and every rule below is deliberately narrow and requires the
    region to be inert. A `git push` the shell would really run survives
    redaction and still trips the first pass.

    The rules run in a fixed ORDER and it matters: (1) normalises escaped pipes
    first so the later scans see the same segment boundaries the blind pass will.
    (2) and (3) only collect spans, which are applied in a single rebuild.
    """
    # (1) escaped pipes are literal characters, not separators. One pass.
    out = _ESCAPED_PIPE.sub(lambda m: m.group(1) + " ", command)

    # (2)+(3) collect every blankable span, then rebuild once (see _blank_spans).
    spans = _commit_heredoc_spans(out)

    # -m / --message= / -F quoted values, in ONE finditer pass. (A "re-search
    # until nothing changes" loop would not terminate: a blanked body is still a
    # match, and still inert.)
    for m in _MESSAGE_ARG.finditer(out):
        group = "sbody" if m.group("sbody") is not None else "dbody"
        if _is_inert(m.group(group)):
            spans.append((m.start(group), m.end(group)))

    return _blank_spans(out, spans)


def _commit_heredoc_spans(text: str) -> list[tuple[int, int]]:
    """Spans of `git commit`/`git tag` heredoc bodies that contain no expansions.

    Returns spans rather than blanking in place so the caller can apply every
    redaction in one rebuild. The scan already skips past each body, so not
    mutating as we go changes nothing: a `<<` inside a body was never reachable.
    """
    spans: list[tuple[int, int]] = []
    pos = 0
    prev_end = 0  # end of the last `<<` marker we looked at, on this same line
    while True:
        m = _HEREDOC_START.search(text, pos)
        if m is None:
            return spans
        # Window for the ownership check. Everything here is bounded by
        # _OWNER_WINDOW, because a line of many `<<` markers otherwise re-scans an
        # ever-growing prefix once per marker — O(h²) (measured: 12k markers /
        # 118KB took 11.6s, past this suite's own 10s hang threshold). Two
        # separate accumulators had to be capped: the slice fed to the ownership
        # check, AND this backward `rfind` for the line start, which with no
        # newline in the command walked the whole prefix every time.
        #   prev_end      — text before the previous marker belongs to it, not us;
        #   _OWNER_WINDOW — the owning command (`[VAR=…] git commit … -F -`) is
        #                   short, so a fixed cap is enough. Truncating the front
        #                   can only make the anchored match FAIL, i.e. not
        #                   release — the safe direction.
        floor = max(0, m.start() - _OWNER_WINDOW)
        line_start = text.rfind("\n", floor, m.start()) + 1
        window_start = max(line_start, prev_end, floor)
        prev_end = m.end()
        # Only a commit-message heredoc — never a `bash <<EOF` script body.
        if not _owns_heredoc_as_message(text[window_start:m.start()]):
            pos = m.end()
            continue
        body_start = text.find("\n", m.end())
        if body_start == -1:
            return spans
        body_start += 1
        delim = m.group("delim")
        end_re = re.compile(rf"^[ \t]*{re.escape(delim)}[ \t]*$", re.M)
        end = end_re.search(text, body_start)
        body_end = end.start() if end else len(text)
        if _is_inert(text[body_start:body_end]):
            spans.append((body_start, body_end))
        # Strictly advance: a zero-length body must not re-scan the same opener.
        pos = max(body_end, m.end())


def _is_git_push(command: str) -> bool:
    """True when this Bash command should be treated as a `git push`.

    Blind first pass, then an enumerated allowlist that can only SUBTRACT.
    """
    if not command or "push" not in command:
        return False
    if not _GIT_PUSH.search(command):
        return False  # blind pass says no — detection is unchanged from legacy.
    if len(command) > _MAX_REDACTION_INPUT:
        # Too big to analyse under a bounded time budget — block. This hook gates
        # every Bash call synchronously, so a slow scan is a frozen session; a
        # false positive on an absurdly long command is the cheaper failure.
        return True
    if not _is_inert(command):
        # A shell expansion lives SOMEWHERE in this command. Releasing is only
        # sound when the blind match was the only reason to block; here the
        # expansion could itself be a push the blind pass never matched, and
        # blanking a message would silently unmask it. Reviewed regression
        # (2026/07/23 14_23_23 C3):
        #   git commit -m "fix: retry push bug" && echo "$(git push origin main)"
        # legacy blocked this by accidentally matching "push" in the message;
        # blanking the message dropped that match while `$(git push …)` still
        # runs. Refuse to release whenever any expansion is present.
        return True
    # Release ONLY if the match cannot survive removing provably-inert text —
    # i.e. it only ever lived inside a commit message or a grep pattern.
    return bool(_GIT_PUSH.search(_redact_inert_text(command)))


# ---------------------------------------------------------------------------
# Which worktree(s) does this push publish?
#
# The gate evaluates a *worktree* (HEAD + working tree). Historically it only
# ever evaluated the hook process's own cwd, which is wrong in a multi-worktree
# repo — this project keeps every task in `.claude/worktrees/<task>-<slug>/`, so
# an agent routinely runs `cd <other-worktree> && git push origin <its-branch>`.
# The hook's cwd is then a DIFFERENT worktree than the one being published:
#
#   - false BLOCK  — cwd worktree is mid-review, the pushed branch is clean.
#   - false ALLOW  — cwd worktree is clean, the pushed branch is unreviewed.
#     (2026-07-23 실측: evaluate_review(<fresh clean worktree>) → blocked=False
#      while evaluate_review(<branch with an unresolved gate>) → blocked=True.
#      Running the push from the clean one skipped the gate entirely.)
#
# The false ALLOW is the reason this is a correctness fix and not a convenience
# one: it is a working bypass of the review gate.
#
# HOW WE RESOLVE IT — blind text match, deliberately NOT a parser.
# `_is_git_push` above is blind on purpose (see its docstring: a 2026-07-17
# shlex rewrite was REVERTED after every review round found a new false-negative
# class). We keep that philosophy: we do NOT parse the push refspec. Instead we
# ask, for each checked-out branch in the repo, "does this branch name occur in
# the command text?" — a bounded, ignorant question with no shell semantics.
#
# Consequences, chosen deliberately:
#   - A branch named in a comment / commit message also gets evaluated. That can
#     only make the gate STRICTER (extra worktree checked), never weaker — the
#     same trade the blind push regex already makes.
#   - We match the worktree PATH as well as the branch name, because the
#     common cross-worktree form is `cd <worktree-path> && <push>` with no
#     refspec at all (upstream tracking). The branch name never appears in
#     that text, but the path does — path matching is what actually covers
#     the everyday case.
#   - RESIDUAL GAP (accepted): a push naming NEITHER — a bare push issued
#     with the tool's cwd already inside another worktree, so nothing
#     identifying appears in the command string. Only the hook's own cwd is
#     then evaluated, exactly as before this fix — no regression, but no
#     coverage either. Closing it would need something outside the command
#     text; the payload `cwd` is already used and there is nothing else the
#     hook can see. Also uncovered: a branch checked out in no worktree (no
#     working state exists to evaluate), and a path typed through a SYMLINK
#     alias — git reports the resolved path, so `cd /var/…` against a
#     worktree git calls `/private/var/…` will not match. Both degrade to
#     cwd-only, i.e. the pre-fix behaviour, never to something weaker.
# The cwd worktree is ALWAYS evaluated, so this can only add checks.
_BRANCH_CHAR = re.compile(r"[A-Za-z0-9._/-]")


def _worktree_branches(cwd: str) -> list[tuple[str, str]]:
    """`[(worktree_path, short_branch), …]` for every checked-out branch.

    Best-effort: returns [] on any failure (fail-open, same as the gates)."""
    try:
        out = subprocess.run(
            ["git", "worktree", "list", "--porcelain"],
            cwd=cwd,
            capture_output=True,
            text=True,
            # 5s: same order as the other subprocess in this hook; a
            # `worktree list` is a local metadata read, so anything
            # slower means a wedged repo → fail open rather than hang
            # a PreToolUse gate that fronts every push.
            timeout=5.0,
        )
        if out.returncode != 0:
            return []
    except Exception:
        return []
    pairs: list[tuple[str, str]] = []
    path: str | None = None
    for line in out.stdout.splitlines():
        if line.startswith("worktree "):
            path = line[len("worktree ") :].strip()
        elif line.startswith("branch ") and path:
            ref = line[len("branch ") :].strip()
            short = ref[len("refs/heads/") :] if ref.startswith("refs/heads/") else ref
            if short:
                pairs.append((path, short))
            path = None
    return pairs


def _mentions_branch(command: str, branch: str) -> bool:
    """True when `branch` occurs in `command` bounded by non-branch characters.

    Bounded so a 1-2 char branch name cannot match inside every longer token.
    This is a substring test, not tokenization — no shell semantics involved."""
    start = 0
    while True:
        i = command.find(branch, start)
        if i < 0:
            return False
        before = command[i - 1] if i > 0 else ""
        after_idx = i + len(branch)
        after = command[after_idx] if after_idx < len(command) else ""
        if not _BRANCH_CHAR.match(before or " ") and not _BRANCH_CHAR.match(
            after or " "
        ):
            return True
        start = i + 1


def _accepts_cwd(fn) -> bool:
    """True when `fn` takes at least one positional argument (the worktree).

    Probed explicitly rather than by catching TypeError from the call, because
    that catch is indistinguishable from a genuine internal error and would turn
    a signature mismatch into a SILENTLY DISABLED gate (2026-07-23: the stub
    gates in `test_guard_review_before_push_main.py` take no argument, and an
    early draft of this change made all 9 blocking tests exit 0 instead of 2).
    On an unexpected signature we degrade to the legacy single-worktree call —
    weaker than the fix, but never weaker than the behaviour it replaced."""
    try:
        params = inspect.signature(fn).parameters.values()
        return any(
            p.kind
            in (
                inspect.Parameter.POSITIONAL_ONLY,
                inspect.Parameter.POSITIONAL_OR_KEYWORD,
                inspect.Parameter.VAR_POSITIONAL,
            )
            for p in params
        )
    except Exception:
        return False


def _push_targets(command: str, cwd: str) -> list[str]:
    """Worktrees this push may publish: always cwd, plus any whose branch the
    command names. Order-stable, de-duplicated, cwd first.

    The command is truncated to `_MAX_REDACTION_INPUT` before scanning, matching
    the cap the other hand-rolled scan in this file already applies. Truncation
    can only DROP a branch mention (→ fewer targets, i.e. the pre-fix behaviour
    for that branch), never invent one — it cannot weaken the cwd check."""
    command = command[:_MAX_REDACTION_INPUT]
    targets = [cwd]
    seen = {os.path.realpath(cwd)}
    for path, branch in _worktree_branches(cwd):
        real = os.path.realpath(path)
        if real in seen or not os.path.isdir(path):
            continue
        # `path` is what `git worktree list` reports — already resolved. A
        # command normally carries that same absolute path (this repo's
        # worktrees live under a real directory), so a plain match works.
        if _mentions_branch(command, branch) or _mentions_branch(command, path):
            targets.append(path)
            seen.add(real)
    return targets


_REVIEW_MSG = (
    "BLOCKED by .claude/hooks/guard_review_before_push.py (review gate)\n"
    "  attempted: git push\n"
    "  worktree:  {worktree}\n"
    "  reason:    {reason}\n"
    "\n"
    "구현을 완료하면 test·review·critical/warning fix 는 강제 사항입니다.\n"
    "이 브랜치는 codebase/ 변경을 담고 있지만, 그것을 덮는 passed 상태의\n"
    "NERV 코드 리뷰 라운드가 없습니다. PR 로 미루지 말고 지금 끝내세요:\n"
    "\n"
    "  1. 커밋한 뒤 /ai-review  — 변경에 대한 리뷰 (REVIEW WORKFLOW)\n"
    "  2. 역할마다 nerv_review_submit(kind=code, branch, head_sha=HEAD, task_id)\n"
    "  3. 발견을 nerv_finding_resolve 로 처분 (fix 커밋은 resolution=fixed + commit_sha)\n"
    "  4. TEST WORKFLOW 재수행 후 다시 push\n"
    "\n"
    "라운드 뒤에 fix 커밋만 더했다면 그 커밋을 처분의 commit_sha 로 기록하면 통과합니다.\n"
    "같은 발견의 후속 수정(e2e 실패 뒤 등)은 커밋 메시지에 finding <발견 전체 ID> 를 적습니다.\n"
    "그 밖의 codebase/ 커밋이 생겼거나 rebase 로 라운드 head 가 사라졌으면 지금 HEAD 로\n"
    "다시 제출합니다. 판정 규칙: .claude/hooks/_lib/review_guard.py\n"
    "\n"
    "의식적 우회 (드문 경우):\n"
    "  BYPASS_REVIEW_GUARD=1\n"
)


# --- fail-open observability -------------------------------------------------
# The gates fail OPEN by design: a broken guard must not stop routine work. The
# cost is that a gate can be effectively OFF and nobody notices — this module
# calls itself the hard gate for review-before-push, so silent degradation is
# the worst shape it can take. Policy decision 2026-07-23: keep failing open,
# but make it LOUD and COUNTED (harness-guard-followups §E).
#
# Nothing here may ever raise into the guard: observability that breaks the
# thing it observes is worse than no observability.
_FAILOPEN_STATE_NAME = "push_guard_failopen.json"
# Gate identifiers. Constants rather than repeated literals: a typo in one of
# them would make `set(answered) != _ALL_GATES` permanently true, permanently
# suppressing the reset — fail-safe in direction, but invisible to every static
# check.
_GATE_REVIEW = "REVIEW"
# Every gate that must answer before the streak may be cleared. Named, not
# counted, so a future second gate cannot silently satisfy the reset with one.
# The PLAN gate left with `plan/` (stage 3); keeping it here would make "all
# answered" unreachable and pin the streak forever (`failopen_state.report`
# compares sets).
_ALL_GATES = frozenset({_GATE_REVIEW})


def _deliver_to_model(text: str) -> None:
    """Allow path: hand `text` to the model as ONE PreToolUse JSON object.

    One object, because a second `print` of its own envelope would make stdout
    two JSON objects, and Claude Code then delivers neither (measured, see
    `_lib/hook_output.py`). Callers collect first and call this once.

    The fallback writes the same envelope when `hook_output` failed to import.
    Losing a helper module must not cost the banner (the reason
    `failopen_state` has a fallback too); plain stdout would be that loss, since
    it only reaches the debug log. `test_pretooluse_hook_output.py` pins that
    both paths produce the same bytes.
    """
    try:
        if hook_output is not None:
            hook_output.emit_context(text)
            return
        text = text.strip("\n")
        if text.strip():
            envelope = {"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                               "additionalContext": text}}
            try:
                print(json.dumps(envelope, ensure_ascii=False))
            except UnicodeEncodeError:
                print(json.dumps(envelope))
    except Exception:  # noqa: BLE001 — reporting must never break the guard.
        traceback.print_exc(file=sys.stderr)


def _report(outcome, exit_code: int) -> None:
    """Route the fail-open banner and gate notes to whoever reads this exit code.

    exit 2: plain text on stderr. Claude reads it as the refusal reason, next to
    the block message, as before.
    exit 0: everything goes into a buffer, then out as one PreToolUse JSON
    object. Plain stdout on exit 0 lands in Claude Code's debug log only, so
    until 2026-10-10 this banner and these notes never reached the model
    (NERV Task `CLE-T-QBNJ81`). That was the silent fail-open §E exists to
    prevent. Buffering keeps `failopen_state.report` stream-agnostic and keeps
    the stdout to a single object even when both reporters have something.
    """
    if exit_code == 2:
        _report_fail_open(outcome, sys.stderr)
        _report_notes(outcome, sys.stderr)
        return
    buf = io.StringIO()
    _report_fail_open(outcome, buf)
    _report_notes(outcome, buf)
    _deliver_to_model(buf.getvalue())


def _report_notes(outcome, stream) -> None:
    """Surface gate advisories that did not change the verdict.

    These advisories exist for the allow path — the downgrade backstop fires when
    a session the gate is *trusting* contradicts its own checkers — so `_report`
    must hand them to the model on exit 0, not leave them where nothing reads
    them.
    """
    notes = getattr(outcome, "notes", None)
    if not notes:
        return
    try:
        for note in notes:
            print(note, file=stream)
    except Exception:  # noqa: BLE001
        pass


def _report_fail_open(outcome, stream) -> None:
    """Announce (and count) any gate that could not answer.

    `stream` is `_report`'s choice, because the exit code decides what reaches
    the model: stderr on exit 2, the JSON envelope on exit 0. A banner on the
    wrong channel is a banner nobody reads, which would quietly undo the whole
    point of this policy. That is why the stream is the caller's decision and
    not baked into `failopen_state.report`.

    The counting/reset rules and their two previous wrong versions are
    documented in `_lib/failopen_state.py`.
    """
    if failopen_state is None:
        # Degraded reporting: no counter, but never silence.
        try:
            if outcome.degraded:
                print("\n⚠️  push guard: 게이트가 판정하지 못하고 통과시켰습니다 "
                      "(fail-open). [_lib/failopen_state.py 부재 — 연속 횟수 미집계]",
                      file=stream)
                for gate, reason in outcome.degraded:
                    print(f"      {gate} gate — {reason}", file=stream)
        except Exception:  # noqa: BLE001
            pass
        return
    failopen_state.report(
        outcome,
        state_name=_FAILOPEN_STATE_NAME,
        label="push guard",
        subject="이 push",
        all_gates=_ALL_GATES,
        stream=stream,
    )


if failopen_state is not None:
    _Outcome = failopen_state.Outcome
else:  # minimal stand-in so the gates can still record what they did.
    class _Outcome:  # type: ignore[no-redef]
        def __init__(self) -> None:
            self.answered: list = []
            self.bypassed: list = []
            self.degraded: list = []
            self.notes: list = []


def _import_reason(module: str, symbol: str, error: str) -> str:
    if failopen_state is not None:
        return failopen_state.import_failure_reason(module, symbol, error)
    return f"{module} failed to import — {error}" if error else \
f"{module} imported but {symbol} is None"


def _evaluate_over_targets(evaluate, targets, *, gate, outcome, render):
    """Run ONE gate over every push target. Returns the block message or None.

    Bridges two invariants that arrived from different directions and both have
    to survive:

      - **fail-open observability** (#999 §E) — a gate that could not answer must
        be *counted*, not silent. `outcome.answered` gets the gate only when some
        target produced a verdict; `outcome.degraded` records the first failure.
        Recorded ONCE per gate, not per target: the streak counter measures "this
        gate was effectively off", and three failing worktrees are still one gate.
      - **per-target fail-open** (worktree scoping) — an internal error on one
        worktree must skip only that worktree. Returning early here would let a
        crash on the FIRST target pass the whole gate, which is the same
        false-ALLOW class the scoping exists to close.

    `_accepts_cwd` decides scoping: a gate whose signature takes no positional
    cwd is called bare, exactly as before scoping existed (legacy degrade).

    Third responsibility, added later: **advisory collection**. A decision may
    carry `notes` — observations that change no verdict — and they are drained
    into `outcome.notes` here rather than at the call sites, because they must
    survive on both paths. A note filed by a target that then blocks is the one
    most worth keeping: the session being rejected may be the very one that
    downgraded a Critical.

    Which is why blocking no longer returns from inside the loop. It used to,
    and that silently dropped the notes of every target ordered *after* the
    first blocking one — a review found the gap before any test did. The first
    blocking target still decides the message; the loop runs to the end so the
    remaining targets can still contribute advisories.
    """
    scoped = _accepts_cwd(evaluate)
    answered = False
    blocked = None
    for target in targets if scoped else [None]:
        try:
            result = evaluate(target) if scoped else evaluate()
        except Exception as exc:
            traceback.print_exc(file=sys.stderr)
            if not any(g == gate for g, _ in outcome.degraded):
                outcome.degraded.append((gate, f"{type(exc).__name__}: {exc}"))
            continue  # fail open for THIS target — keep checking the rest
        if result is None:
            # The review gate never returns None today (it always builds a
            # decision object), so this is defensive. Deliberately does NOT set
            # `answered`: a gate that returned nothing did not answer, and
            # counting it would let it reset the §E streak having decided
            # nothing. If a gate ever returns None on purpose, that silence
            # needs its own `degraded` reason here.
            continue
        answered = True
        # Advisories ride on the decision, not on a `print` inside the gate: the
        # channel depends on this hook's exit code, and these fire on the ALLOW
        # path where only the JSON envelope `_report` writes reaches the model.
        notes = getattr(outcome, "notes", None)
        if notes is None:
            # `_Outcome` may come from `failopen_state` (which predates this
            # field) or from the local fallback — attach on first use rather than
            # requiring both definitions to carry it.
            notes = []
            outcome.notes = notes
        for note in getattr(result, "notes", ()) or ():
            if note not in notes:
                notes.append(note)
        if result.push_blocks and blocked is None:
            # Remember, do NOT return. Returning here ends the loop, so any
            # target after this one never gets evaluated and its advisories are
            # lost — and the push is being refused, which is exactly when the
            # reader most needs to see every one of them. The first blocking
            # target still supplies the message; the rest only contribute notes.
            blocked = render(result, target if scoped else os.getcwd())
    if answered and gate not in outcome.answered:
        outcome.answered.append(gate)
    return blocked


def _run_gates(outcome: _Outcome, targets: list[str]) -> int:
    """Run the gate, recording into `outcome` what it did."""
    # ---- REVIEW gate -------------------------------------------------------
    if os.environ.get("BYPASS_REVIEW_GUARD") == "1":
        outcome.bypassed.append(_GATE_REVIEW)
    else:
        if evaluate_review is None:
            outcome.degraded.append((_GATE_REVIEW, _import_reason(
                "_lib/review_guard.py", "evaluate_review", _REVIEW_IMPORT_ERROR)))
        else:
            blocked = _evaluate_over_targets(
                evaluate_review,
                targets,
                gate=_GATE_REVIEW,
                outcome=outcome,
                render=lambda d, wt: _REVIEW_MSG.format(
                    reason=d.reason, worktree=wt
                ),
            )
            if blocked is not None:
                print(blocked, file=sys.stderr)
                return 2

    return 0


def main() -> int:
    # `finally` so the report happens on every exit path, including the blocking
    # one (the gate can block on one worktree after failing open on another —
    # that is exactly when it would otherwise be quietest).
    outcome = _Outcome()
    exit_code = 0
    try:
        payload = read_payload()
        tool_input = payload.get("tool_input") or payload.get("input") or {}
        command = tool_input.get("command") or ""

        if not _is_git_push(command):
            return 0  # not a push — nothing to enforce.

        # Every worktree this push may publish (cwd + any branch the command
        # names). The payload's `cwd` is the Bash tool's directory. Without a usable
        # one the process directory decides (`hook_input.payload_cwd`).
        base_cwd = payload_cwd(payload) or os.getcwd()
        try:
            targets = _push_targets(command, base_cwd)
        except Exception as exc:
            # Fail open to the legacy single-worktree check — but COUNT it.
            # A silent shrink here leaves the gates answering on a narrower
            # scope than the push actually publishes, and §E's whole point is
            # that a degraded guard must never look like a healthy one.
            # Symmetric with the DETECTION failure the outer handler records.
            traceback.print_exc(file=sys.stderr)
            outcome.degraded.append(
                ("TARGET_SELECTION", f"{type(exc).__name__}: {exc}")
            )
            targets = [base_cwd]

        exit_code = _run_gates(outcome, targets)
        return exit_code
    except Exception as exc:
        # Fail-open #3 from the plan: anything unhandled above — push DETECTION
        # itself, or a `tool_input` of the wrong shape. Such an exception used to
        # escape here and the harness's "non-0/non-2 means allow" rule let the push through with nothing
        # recorded anywhere. Same outcome, but now counted: detection is the
        # code three review rounds kept finding bugs in, so a silent failure
        # there is the worst shape this can take.
        # Input that is not a JSON object does not reach here: `read_payload`
        # reads it as `{}`, which has no command and nothing to enforce.
        traceback.print_exc(file=sys.stderr)
        outcome.degraded.append(("DETECTION", f"{type(exc).__name__}: {exc}"))
        return 0
    finally:
        _report(outcome, exit_code)


if __name__ == "__main__":
    sys.exit(main())
