"""Git probes shared by the push-gate guards and two skill orchestrators.

The consumer set outgrew "the guards" when `branch_diff_files` was added:
`code_review_orchestrator` and `consistency_orchestrator` import this module too,
so it now spans the hook layer and the skill layer. The `_`-prefixed probes below
are the hook-layer set (each guard delegates to them by name, which
`test_branch_diff_shared.py` (`GitProbesAreNotReDuplicatedTest`) derives and
enforces); `branch_diff_files` is public because it is consumed from outside this
package rather than delegated to.

The guards are `review_guard.py` and `branch_guard.py`. A third, `plan_guard.py`,
left with `plan/` in NERV cutover stage 3 (NERV Task `CLE-T-FN2JWK`); the history
below names it because the drift it describes happened there. `_merge_base` was
its only caller and went with it.

The rest of this docstring is the record from when `plan_guard` existed.

`review_guard.py` and `plan_guard.py` each carried byte-identical copies of these
five functions. AST-compared before extracting (docstrings excluded): all five
were identical, and only `push_blocks` genuinely differs between the two modules.

The extraction is not tidiness. The pair drifted, twice, in the way this repo has
now recorded three times over (`report_paths`, `retry_state`, the doc-sync matrix):

  · Round 7 found `_run_git` doing `p.stdout.strip()`, which ate the leading space
    of `git status --porcelain`'s `" M path"` and made the fixed-width parse chop
    the first character off every unstaged-modification path. Fixed — in
    `review_guard.py` only.
  · Round 8 found the identical line still in `plan_guard.py`, reproduced it on
    this repository's own working tree, and noted the direction was worse there:
    the review gate had fail-opened, but the plan gate false-BLOCKS — an updated
    plan reads as untouched and the push is refused, inverting that module's own
    documented "a parse failure always means NOT blocked".

Both suites hid it the same way: they mock the git helpers, so `_run_git`,
`_repo_root`, `_merge_base` and `_default_branch` were never executed by any test
in either copy. One implementation with real-repository tests replaces twelve untested ones.

Round 9 moved five of them here and round 10 found a sixth (`_current_branch`)
still duplicated between `plan_guard` and `branch_guard` — the consolidation had
been driven by a hand-written list, which is the same shape as the problem. The
guard now derives the set from the modules themselves instead. `branch_guard`'s
`_origin_default_branch` moved here too, so `_shared` no longer reaches back into
`hooks/_lib` to borrow it.
"""

from __future__ import annotations

import os
import re
import subprocess


def _current_branch(cwd: str) -> str | None:
    """Return current branch name, or None for detached HEAD / unknown."""
    rc, out, _ = _run_git(["symbolic-ref", "--short", "HEAD"], cwd)
    if rc == 0 and out:
        return out
    return None  # detached HEAD or other non-branch state


def _origin_default_branch(cwd: str) -> str | None:
    """Resolve origin's default branch.

    Priority:
      1. `git symbolic-ref refs/remotes/origin/HEAD` — fully local, fast.
         Returns refs/remotes/origin/<name> on success.
      2. None. The network probe moved to `_origin_default_branch_over_network`,
         which `_default_branch` calls only after every local option is spent.
    """
    # Step 0: does origin remote exist at all?
    rc, out, _ = _run_git(["remote"], cwd)
    if rc != 0:
        return None
    remotes = {line.strip() for line in out.splitlines() if line.strip()}
    if "origin" not in remotes:
        return None

    # Method 1: symbolic-ref of origin/HEAD (local cache; no network).
    rc, out, _ = _run_git(
        ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], cwd,
    )
    if rc == 0 and out:
        # `out` looks like "origin/main" — strip the remote prefix.
        prefix = "origin/"
        if out.startswith(prefix):
            return out[len(prefix):]
        return out  # unexpected format; pass through

    return None


def _origin_default_branch_over_network(cwd: str) -> str | None:
    """Ask the remote. Last resort — every other probe is local and free.

    Ordered last on purpose. It used to run before the local remote-tracking
    guesses, and round 11's note claimed "that path is no longer reached" — which
    was wrong in the one environment that matters. Under `actions/checkout` there
    is no `refs/remotes/origin/HEAD`, so the local method above always misses and
    this call always ran; measured at ~2.6s against its own 2.0s cap, i.e. it
    times out and contributes nothing, on every PR, before the local
    `refs/remotes/origin/<name>` probe that answers correctly for free.

    Correctness is unchanged by the move: `refs/remotes/origin/HEAD` (above) is
    still consulted first and is the authoritative statement of origin's default.
    What now precedes this call are only the local *guesses*, and this call could
    not have improved on them — when it succeeds it agrees with them, and when it
    fails it returns nothing.
    """
    rc, out, _ = _run_git(["remote", "show", "origin"], cwd, timeout=2.0)
    if rc == 0 and out:
        for line in out.splitlines():
            stripped = line.strip()
            if stripped.startswith("HEAD branch:"):
                name = stripped.split(":", 1)[1].strip()
                if name and name != "(unknown)":
                    return name
    return None


# `core.quotePath=false`: git otherwise C-quotes any path with a non-ASCII byte —
# `"\355\225\234\352\270\200.ts"`, complete with the surrounding double quotes.
# Nothing downstream decodes that, so such a path (a) never matches a real one in
# `_dirty_set`, making a freshly edited file read as clean and therefore old, and
# (b) is handed straight to `git log -- <path>` by `_newest_commit_time`, which
# matches nothing and returns 0.0 — at which point Gate 1 accepts ANY resolved
# review in the repository, however old. Both directions are fail-open, and both
# are the same root cause as the leading-space bug round 7 fixed one layer up.
#
# Applied at this chokepoint rather than at each call site: there are three
# consumers of path output and the next one would have to remember.
#
# Measured before adding it: `codebase/**` currently holds 2,464 tracked files
# and **zero** with a non-ASCII byte or a quote, so this is unreachable today.
# It is a one-flag fix at a single gate, not a redesign, so it goes in on
# correctness rather than waiting for the first Korean filename to prove it.
# (Residual: git still quotes paths containing `"`, `\`, or control characters
# even with this off. Registered in the plan rather than hand-rolling a decoder.)
def _run_git_raw(args: list[str], cwd: str, timeout: float = 5.0) -> tuple[int, str, str]:
    """`_run_git` without the whitespace trimming — stdout exactly as git wrote it.

    Split out for the one caller that parses a NEWLINE-SEPARATED LIST of paths.
    `_run_git`'s `rstrip()` is right for every scalar probe below (`rev-parse`,
    `merge-base`, `log` — none can produce meaningful trailing whitespace), but a
    path list is different: a file named `"trail .ts"` is emitted verbatim by git
    (measured — git C-quotes non-ASCII bytes, not spaces), so trimming the last
    line silently renames the last path in the list.

    That is the same failure `_run_git`'s own comment records from the other end:
    a `strip()` that ate a LEADING space and shifted a whole line. Rather than
    weaken the trimming for the scalar callers, the list caller reads raw.

    **`errors="surrogateescape"`, and it is load-bearing.** `text=True` alone
    decodes as strict UTF-8, so a byte sequence git cannot round-trip raises
    `UnicodeDecodeError` — which is a `ValueError`, NOT an `OSError`, so it went
    straight through the `except` below and out of every caller. `core.quotePath
    =false` above makes that reachable rather than theoretical: it is precisely
    the flag that stops git from C-quoting non-ASCII bytes, so an undecodable
    filename (a latin-1 name created on Linux, say — this repo's CI runs there)
    arrives here as raw bytes. Measured: `printf "bad\\344name.ts"` from a fake
    `git` raises; with surrogateescape it comes back as `"bad\\udce4name.ts"` and
    re-encodes to the original bytes, so the path stays usable against the
    filesystem instead of being corrupted the way `errors="replace"` would.

    The `except` stays NARROW, deliberately. The two orchestrator copies each
    wrapped their git call in `except Exception`, and restoring that promise is
    right for *them* — but this function is also the primitive the push-gate
    guards run on, and there a swallowed `TypeError` becomes "git failed",
    which `review_guard` reads as fail-open (and the retired `plan_guard` read
    as a false BLOCK). A guard degrading silently is the exact failure class this repo keeps
    getting burned by; a guard crashing is loud and gets fixed. So the broad
    catch lives on `branch_diff_files` instead, scoped to the callers whose
    documented contract asks for it. Encoding is the one thing fixed for
    everyone, because that removes a crash without widening what is swallowed.
    """
    try:
        p = subprocess.run(
            ["git", "-c", "core.quotePath=false"] + args,
            cwd=cwd,
            capture_output=True,
            text=True,
            errors="surrogateescape",
            timeout=timeout,
        )
        return p.returncode, p.stdout, p.stderr
    except (subprocess.TimeoutExpired, FileNotFoundError, OSError):
        return 1, "", ""


def _run_git(args: list[str], cwd: str, timeout: float = 5.0) -> tuple[int, str, str]:
    # `rstrip()`, NOT `strip()`. `git status --porcelain` emits a two-column
    # status code, and the most common shape — a tracked file modified but
    # not staged — is `" M path"` with a LEADING SPACE. Stripping it shifted
    # every line left by one, and `_porcelain_path`'s fixed-width parse then
    # returned `"odebase/backend/src/a.ts"` for `codebase/backend/src/a.ts`.
    # That path matches nothing, so the file lost its "just edited" signal
    # and the gate fail-opened — on the most ordinary flow there is (edit one
    # file, push). Found in review round 7 and reproduced directly.
    #
    # Trailing whitespace still goes: every other caller (`rev-parse`,
    # `merge-base`, `log`) wants the bare value without its newline, and
    # none of them can produce meaningful leading whitespace. The one caller
    # for which that is NOT true reads `_run_git_raw` instead.
    rc, out, err = _run_git_raw(args, cwd, timeout)
    return rc, out.rstrip(), err.strip()


def branch_diff_files(base_ref: str, cwd: str, *, timeout: float = 30.0,
                      on_error=None, head: str = "HEAD") -> list[str]:
    """Repo-relative paths this branch changed against `base_ref`. `[]` on failure.

    The fourth git probe to be shared, and the first that was duplicated between
    the two SKILL orchestrators rather than between the hooks:
    `consistency_orchestrator._branch_changed_rels` and
    `code_review_orchestrator.get_git_branch_diff_files` ran the same command
    behind a "change both" comment — the arrangement this module exists to
    replace. They had already drifted, measured 2026-08-07 on one fixture:

      · a file named `" lead.ts"` came back as `"lead.ts"` from the code-review
        copy (`.strip().splitlines()`) and correctly from the consistency copy
        (`.split("\\n")`). That is round 7's leading-space bug, in a third place.
      · both C-quoted a non-ASCII filename, because neither passed
        `core.quotePath=false` — the flag this module's `_run_git` already sets.
      · the same failure had a 10s cap on one side and 30s on the other, and
        both directions of failure return an EMPTY changeset, which reads
        downstream as "nothing changed" rather than "the probe failed". The
        longer cap wins on that asymmetry.

    THREE-DOT, and not negotiable: `A...HEAD` diffs against `merge-base(A, HEAD)`,
    so a `base_ref` that has advanced past this branch's fork point does not turn
    changes that landed on the base into reverse deletions here. Both copies
    documented this independently; see `_collect_code_diff` for the long form.

    No `-- .` pathspec. The consistency copy had one and its own docstring said
    "whole-repo on purpose" — true only because `root` is the process cwd and the
    orchestrator is run from the repo root. Dropping it makes the function match
    what both copies documented regardless of where it is invoked.

    `on_error` receives a one-line reason when git fails, so each orchestrator
    keeps logging through its own `debug_log` rather than this module inventing a
    logging channel. Failure is otherwise silent and empty, as before.

    `head` is `HEAD` unless the caller names the commit it reviewed. The NERV
    payload tool (`nerv_review_payload.py`) does: its `--head` is the commit the
    review ran on, which is not always the checkout's HEAD, and it used to run
    its own two-dot `git diff` for that (NERV Task `CLE-T-CD9131`).

    **"Empty on any failure" is enforced HERE, not in `_run_git_raw`**, and the
    difference matters. Both copies this function absorbed wrapped their git call
    in `except Exception`; narrowing that during the extraction was a silent
    contract break, and the failure mode went from "empty changeset" to
    "orchestrator crashes" (measured: an undecodable path raised
    `UnicodeDecodeError`, which is a `ValueError`, not an `OSError`). But pushing
    the broad catch down into `_run_git_raw` would have applied it to the three
    push-gate guards too, where swallowing a programming error as "git failed"
    degrades a guard silently. Scoping it to this function restores exactly the
    promise the two orchestrators had, for exactly the two callers that had it.
    """
    try:
        rc, out, err = _run_git_raw(
            ["diff", "--no-renames", "--name-only", f"{base_ref}...{head}"],
            cwd, timeout=timeout,
        )
    except Exception as exc:  # noqa: BLE001 — see "empty on any failure" above
        if on_error is not None:
            on_error(f"{base_ref}...{head}: {type(exc).__name__}: {exc}"[:240])
        return []
    if rc != 0:
        if on_error is not None:
            reason = err.strip()[:200] or f"rc={rc} (timeout or git unavailable)"
            on_error(f"{base_ref}...{head}: {reason}")
        return []
    return [line for line in out.split("\n") if line]


_FULL_COMMIT_RE = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")


def is_full_commit_id(value) -> bool:
    """True when `value` is a whole commit hash (40 hex, or 64 in a SHA-256 repository).

    The one definition of "full SHA": `resolve_commit` accepts only what matches it, and the handoff tool
    (`nerv_review_handoff.py`) checks a disposition's `commit_sha` with it instead of a pattern of its own.
    """
    return isinstance(value, str) and _FULL_COMMIT_RE.fullmatch(value) is not None


def _option_like(*revs) -> bool:
    """True when any of `revs` is empty, not a string, or starts with `-`.

    git would read such a value as an option, not a revision. Every probe below that takes a caller-supplied
    revision stops here instead of handing it over. Today's callers pass hashes `rev-parse` already printed, so
    this is depth, but it is the promise the docstrings make and one helper keeps the three from drifting.
    (`resolve_commit` appends `^{commit}`, so a leading `-` never forms a real option there and no input tells the
    guard from git's own refusal. The tests assert that git is not called at all.)
    """
    return any(not isinstance(r, str) or not r or r.startswith("-") for r in revs)


def resolve_commit(rev: str, cwd: str) -> str | None:
    """`rev` as the full commit hash git resolves it to, or None.

    The NERV payload tool records `base_sha` / `head_sha` and builds an idempotency key from them, so a
    short or guessed value must not pass: only what `rev-parse` itself printed counts, and only when it
    is a commit (`^{commit}` peels tags). A `rev` that looks like an option is refused instead of being handed
    to git (`_option_like`).
    """
    if _option_like(rev):
        return None
    rc, out, _ = _run_git(["rev-parse", "--verify", "--quiet", f"{rev}^{{commit}}"], cwd)
    return out if rc == 0 and is_full_commit_id(out) else None


def local_branch_tip(branch: str, cwd: str) -> str | None:
    """Full hash of the local branch `branch` (`refs/heads/<branch>`), or None when this repository has no such branch.

    Worktrees share refs, so a branch checked out in a sibling worktree resolves here too. Both NERV review tools
    ask this question (is the named branch a local one, and where is its tip); they used to answer it twice.
    """
    if not isinstance(branch, str) or not branch:
        return None
    return resolve_commit(f"refs/heads/{branch}", cwd)


def in_work_tree(cwd: str) -> bool:
    """True when `cwd` is inside a git work tree. Tells "the session is not in a repository" from "that value is bad"."""
    rc, out, _ = _run_git(["rev-parse", "--is-inside-work-tree"], cwd)
    return rc == 0 and out == "true"


def merge_base(a: str, b: str, cwd: str) -> str | None:
    """Full hash of the best common ancestor of two commits, or None (no common history, or git failed)."""
    if _option_like(a, b):
        return None
    rc, out, _ = _run_git(["merge-base", a, b], cwd)
    return out if rc == 0 and is_full_commit_id(out) else None


def is_ancestor(sha: str, target: str, cwd: str) -> bool:
    """True when `sha` is `target` or reachable from it."""
    if _option_like(sha, target):
        return False
    rc, _, _ = _run_git(["merge-base", "--is-ancestor", sha, target], cwd)
    return rc == 0


def diff_text(base_ref: str, cwd: str, pathspecs: list[str] | None = None, *,
              timeout: float = 30.0, on_error=None) -> str:
    """`git diff <base_ref>...HEAD -- <pathspecs>` as text. `""` on failure.

    The sibling of `branch_diff_files`: that one answers *which* files changed,
    this one carries the change itself. They were NOT extracted together, and
    the gap showed: `consistency_orchestrator._collect_code_diff` kept its own
    `subprocess.run(..., text=True)` and its own
    `except (OSError, TimeoutExpired)`, so the `errors="surrogateescape"`
    hardening in `_run_git_raw` never reached it. `text=True` alone decodes
    strict UTF-8, and `UnicodeDecodeError` is a `ValueError` — not an `OSError` —
    so an undecodable byte in the diff body went straight through that `except`
    and crashed `--impl-done` session preparation, breaking the function's own
    documented "empty on failure" contract.

    THREE-DOT for the same reason `branch_diff_files` documents: a base that has
    advanced past this branch's fork point must not turn other people's landed
    work into reverse deletions here.

    Callers split the output on its `diff --git a/… b/…` lines, so the user's
    `diff.noprefix`, `color.ui`, `diff.external` and textconv settings are overridden.
    """
    args = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/",
            f"{base_ref}...HEAD", "--"]
    if pathspecs:
        args.extend(pathspecs)
    try:
        rc, out, err = _run_git_raw(args, cwd, timeout=timeout)
    except Exception as exc:  # noqa: BLE001 — same "empty on any failure" contract
        if on_error is not None:
            on_error(f"{base_ref}...HEAD: {type(exc).__name__}: {exc}"[:240])
        return ""
    if rc != 0:
        if on_error is not None:
            reason = err.strip()[:200] or f"rc={rc} (timeout or git unavailable)"
            on_error(f"{base_ref}...HEAD: {reason}")
        return ""
    return out


def worktree_changed_files(cwd: str, *, pathspecs=(), timeout: float = 30.0,
                           on_error=None) -> list[str]:
    """Repo-relative paths changed in the WORKING TREE. `[]` on failure.

    `branch_diff_files` answers "what did this branch commit"; this answers "what
    is the author editing right now". The two are disjoint at the moment that
    matters most: the project requires a consistency check **before** the spec
    write lands (`CLAUDE.md`: planner runs `--spec` 직전, developer runs
    `--impl-prep` 착수 직전), so the files under edit are uncommitted by
    construction and a committed-only probe cannot see them.

    Measured 2026-08-10 on `spec/5-system/` (18 files): an uncommitted edit does
    not enter the branch diff at all, and the file ranks 8th in the bundle —
    inside the drop zone for that directory. That is the reported symptom of
    "the bundle drops the very document being reviewed".

    Staged, unstaged and untracked all count, and `-uall` lists untracked files
    individually rather than collapsing a new directory to `dir/`, which would
    match no file path. Renames report the destination (`_porcelain_path`).

    `pathspecs` limits the answer, in the same form `diff_text` takes.

    Callers use this for RANKING, where an over-broad answer is harmless: a file
    the author touched is relevant by definition, and to COUNT what a commit-based diff leaves out. Do not use it as a
    changeset.
    """
    try:
        rc, out, err = _run_git_raw(
            ["status", "--porcelain", "-uall", "--", *pathspecs], cwd, timeout=timeout,
        )
    except Exception as exc:  # noqa: BLE001 — same "empty on any failure" contract
        if on_error is not None:
            on_error(f"status --porcelain: {type(exc).__name__}: {exc}"[:240])
        return []
    if rc != 0:
        if on_error is not None:
            reason = err.strip()[:200] or f"rc={rc} (timeout or git unavailable)"
            on_error(f"status --porcelain: {reason}")
        return []
    paths = (_porcelain_path(line) for line in out.split("\n") if line)
    return [path for path in paths if path]


def _repo_root(cwd: str) -> str | None:
    rc, out, _ = _run_git(["rev-parse", "--show-toplevel"], cwd)
    if rc != 0 or not out:
        return None
    return out


# The default branch has TWO return shapes, and callers must pick one by name:
#
#   `_default_branch(cwd)`     → `main`         a branch NAME, for the guards. May ask the
#                                               network once every local option is spent.
#   `default_branch_ref(cwd)`  → `origin/main`  a remote-tracking REF, for a diff base.
#                                               Local only, never the network.
#
# The orchestrators each resolved it themselves until NERV Task `CLE-T-K00P5H`:
# code review read `origin/HEAD`, consistency hard-coded `origin/main` and merge tried
# only `main`. On a repository whose default branch is `trunk` they gave three answers.
def default_branch_ref(cwd: str) -> str | None:
    """`origin/<default>`, or None when no remote-tracking ref says what it is.

    `origin/HEAD` first, then whichever of `origin/main` · `origin/master` exists. A name
    passed straight to `git diff <ref>...HEAD` has to be a ref that resolves here, so a
    local branch of the same name is not offered: it is often behind the remote, and a
    stale base puts other people's merged work in the diff.
    """
    name = _origin_default_branch(cwd)
    if name:
        return f"origin/{name}"
    for name in ("main", "master"):
        rc, _, _ = _run_git(["rev-parse", "--verify", "--quiet", f"refs/remotes/origin/{name}"], cwd)
        if rc == 0:
            return f"origin/{name}"
    return None


def _default_branch(cwd: str) -> str | None:
    # The broad `except Exception` below predates the narrow/broad split
    # documented on `_run_git_raw`, and is a deliberate exception to it: this is
    # a FALLBACK CHAIN, so a swallowed probe falls through to the next option and
    # a total failure returns `None` — it cannot misreport a programming error as
    # "git said no", which is what makes swallowing dangerous in the primitive.
    #
    # Local options first, in order of how much they prove.
    #
    # The remote-tracking probe is the one that matters in CI. `actions/checkout`
    # builds the worktree with `init` + `remote add` + `fetch`, and never runs
    # `git remote set-head`, so `refs/remotes/origin/HEAD` does not exist; it also
    # fetches only the PR ref, so there is no local `refs/heads/main` either. That
    # left `_origin_default_branch`'s NETWORK call as the only path, and when it
    # fails the whole gate reads as "no codebase changes — allowed": base is None,
    # so the committed-changes list is empty, so nothing looks changed. Reproduced
    # in an isolated repo built the way `actions/checkout` builds one, with an
    # unreachable origin — a modified `codebase/` file and no review at all came
    # back as `통과`, exit 0. The backstop was inert in exactly the environment it
    # was written for.
    #
    # `refs/remotes/origin/<name>` is present in that topology and costs no
    # network. Checked before `refs/heads/<name>` because a local branch of the
    # same name is the weaker claim about what the DEFAULT branch is.
    try:
        ref = default_branch_ref(cwd)
        if ref:
            return ref[len("origin/"):]
    except Exception:  # noqa: BLE001
        pass
    for name in ("main", "master"):
        rc, _, _ = _run_git(["rev-parse", "--verify", f"refs/heads/{name}"], cwd)
        if rc == 0:
            return name
    # Only now the network. See `_origin_default_branch_over_network`.
    try:
        return _origin_default_branch_over_network(cwd)
    except Exception:  # noqa: BLE001
        return None


def _porcelain_path(ln: str) -> str:
    """Extract the (destination) path from one `git status --porcelain v1` line.

    Format: "XY <path>" where the status code is the first two columns and the
    path starts at column 3. For a rename the payload is "<old> -> <new>" — we
    want <new>. The split is anchored on git's literal `" -> "` separator (with
    surrounding spaces) and only applied when the status code's first column is
    `R`/`C`; a bare `"->"` substring inside an ordinary filename must not split.
    """
    if len(ln) < 4:
        return ""
    code = ln[:2]
    path = ln[3:].strip()
    if code and code[0] in ("R", "C") and " -> " in path:
        path = path.split(" -> ", 1)[1].strip()
    # `status` (unlike `diff --name-only`) also quotes a path that merely has a space. A
    # backslash inside means git escaped something too; that form stays as git wrote it.
    if len(path) > 2 and path[0] == path[-1] == '"' and "\\" not in path:
        path = path[1:-1]
    return path
