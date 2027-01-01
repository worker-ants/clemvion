"""Hook input — the JSON a hook receives on stdin, and the directory it names.

Every hook in `.claude/hooks/` reads its input with `read_payload`, and the ones that judge a
directory (`guard_default_branch_{edit,bash,prompt}`, `guard_nerv_owned_paths`,
`normalize_worktree_branch`, `guard_review_before_push`) take it from `payload_cwd`.
`test_default_branch_guard_hook_cwd.py` keeps a hook from growing its own copy again.

These two rules lived as a `_read_payload` copied into each hook. The copies had drifted: four of
them crashed on bytes that are not UTF-8, three of those on JSON that is not an object, and they
handed a `cwd` that no longer exists to git (NERV Tasks `CLE-T-QY5AZ3`, `CLE-T-9XNXHD`). A rule
about what the harness sends is not a rule about the default branch, so it sits here and
`branch_guard` keeps only the policy.
"""

from __future__ import annotations

import json
import os
import sys


def read_payload(stream=None) -> dict:
    """The hook input as a dict. Anything unreadable reads as `{}`, the same as no input.

    Unreadable is: empty or blank input, text that is not JSON, bytes that are not UTF-8
    (`stream.read()` raises `UnicodeDecodeError`, a `ValueError`), a stream that fails
    (`OSError`), and JSON that is not an object (`[]`, `"x"`, `3`). `stream` defaults to
    `sys.stdin`, read when the function is called so a test can swap it.
    """
    stream = sys.stdin if stream is None else stream
    try:
        raw = stream.read()
        if not raw.strip():
            return {}
        payload = json.loads(raw)
    except (ValueError, OSError):  # JSONDecodeError and UnicodeDecodeError are ValueErrors
        return {}
    return payload if isinstance(payload, dict) else {}


def payload_cwd(payload) -> str | None:
    """The directory a hook should judge: the input's `cwd` when it names an existing directory by an
    absolute path, else None.

    On None the caller uses the process directory (`branch_guard.evaluate()` does so itself, the
    other hooks write `or os.getcwd()`), the behaviour before hooks read their input. Kept in one
    place so the hooks cannot drift on what counts as a usable `cwd`.

    **A `cwd` that cannot be judged is treated like no `cwd` at all**, so the answer is the process
    directory's, which is the main checkout. That covers a value that is not a string, an empty
    string, a relative path, a path that does not exist (a session whose worktree was deleted) and a
    path that is not a directory. The other choice, passing such a value on, makes `evaluate()` call
    git in a directory it cannot enter: it reports "not inside a git repository" and allows. The
    guard would then go quiet exactly when the session's location is lost, and Write/Edit on the
    default branch of the main worktree would pass. Falling back keeps what the guard did before it
    read its input, and its refusal tells the session to create a worktree. A relative path is not
    resolved against the process directory either: the harness sends absolute paths, so a relative
    one is malformed, and resolving it would silently pick whichever directory the process sits in.

    An existing absolute directory is taken as it is, including one outside any git repository.
    `evaluate()` allows that ("not inside a git repository"): there is no default branch to protect.
    """
    if not isinstance(payload, dict):
        return None
    cwd = payload.get("cwd")
    if not isinstance(cwd, str) or not cwd:
        return None
    return cwd if os.path.isabs(cwd) and os.path.isdir(cwd) else None
