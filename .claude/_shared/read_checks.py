"""프롬프트 파일을 `Read` 한 번에 들어가는 쪽으로 나누고, 리뷰어가 다 읽었는지 확인한다.

## 왜 있는가

`Read` 는 한 번에 25,000 토큰까지만 돌려주고 256KB 를 넘는 파일은 인자 없이 읽으면 오류를 낸다.
코드 리뷰 프롬프트는 중앙값이 약 8만 토큰이라 인자 없는 `Read` 한 번으로는 앞부분만 읽힌다.
2026-12 의 21일치 서브에이전트 기록에서 2,000줄을 넘는 프롬프트를 받은 리뷰어 855명 중 245명만
끝까지 읽었고, 610명은 일부만 읽은 채 `STATUS=success` 로 끝났다(NERV Task `CLE-T-SQZFXP`).
호출한 쪽은 그 사실을 알 수 없어서 못 본 파일이 "문제 없음" 으로 집계됐다.

## 방법

1. `assemble` 이 본문을 쪽으로 나누고 머리에 쪽마다 `offset` · `limit` 을 적는다.
2. 쪽마다 마지막 줄에 그 쪽 내용으로 만든 코드를 둔다. 코드는 머리에 적지 않는다.
3. 리뷰어는 리포트 끝에 코드를 옮겨 적는다. `gaps` 가 세션 상태의 값과 대조한다.

일관성 검토도 같은 방법을 쓴다(`CLE-T-7TRV24`). 그쪽 checker 는 1,024명 중 1,019명이 일부만 읽었다.

프롬프트에 내용이 다 실리지 않은 파일은 쪽을 읽어도 못 본다. 그 파일은 머리에 이름을 적고
리포트에 `직접 읽음: <경로>` 줄을 요구한다.

## 보장 범위

코드가 맞으면 그 쪽의 **마지막 줄이 리뷰어에게 전달됐다**는 뜻이다. 표식만 검색해 옮기거나 읽고도
검토하지 않은 경우는 가려내지 못한다. `직접 읽음` 줄은 자기 신고라 더 약하다. 막으려는 것은
모르고 덜 읽은 리뷰어이지 일부러 속이는 리뷰어가 아니다.
"""

from __future__ import annotations

import hashlib
import math
import re
from pathlib import Path

# `Read` 의 실제 한도는 25,000 토큰이다. 아래 추정식의 실제/추정 비율이 최대 1.27 이어서
# (오류 문구에 적힌 실제 토큰 수 438건으로 맞춤) 25,000 / 1.27 을 내려 잡는다.
PAGE_TOKENS = 19_000
PAGE_LINES = 2_000
_TOKENS_PER_ASCII = 0.42
_TOKENS_PER_WIDE = 1.6

# 한 줄이 한 쪽보다 길면 나눌 자리가 없어 `Read` 가 오류를 낸다(압축된 번들 등). 그런 줄은 접는다.
MAX_LINE_CHARS = 8_000
_WRAP_PREFIX = "    | "

HEADING = "읽기 확인"
DIRECT_PREFIX = "직접 읽음:"

# 역할 하나가 프롬프트 밖에서 직접 읽을 것이 이보다 많으면 범위를 나누라고 알린다. 일관성 검토는 잘린 파일별
# diff 가 이보다 많으면 전체 diff 명령 하나로 묶기도 한다(`consistency_orchestrator._fit_target`).
DIRECT_READ_WARN_LIMIT = 20

# 줄을 나눠 적거나 표식의 `·` 를 그대로 옮긴 리포트도 읽는다. 값이 맞아야 하므로 넓게 찾아도 된다.
_CODE_RE = re.compile(r"(\d+)\s*/\s*(\d+)\s*[=·:]\s*`?([0-9a-f]{8})\b")


# 이 파일은 `<저장소>/.claude/_shared/` 에 있어서 두 단계 위가 저장소 루트다.
_REPO_PREFIX = f"{Path(__file__).resolve().parents[2]}/"

_LINE_SUFFIX_RE = re.compile(r":\d+(?:-\d+)?$")


def _names_file(written: str, required: str) -> bool:
    """리포트에 적은 `written` 이 `required` 파일을 가리키는가.

    `./` 접두와 `:12` · `:1-40` 접미는 떼고 본다. 절대경로는 `/<required>` 로 끝나면 되고
    상대경로는 완전히 같아야 한다. `required` 가 저장소 안의 절대경로면 저장소 기준 상대경로도 같은 파일이다.
    """
    required = required.removeprefix("./")
    if required.startswith(_REPO_PREFIX):
        required = required[len(_REPO_PREFIX):]
    for form in (written, _LINE_SUFFIX_RE.sub("", written)):
        form = form.removeprefix("./")
        if form == required or (form.startswith("/") and form.endswith("/" + required)):
            return True
    return False


def estimate_tokens(text: str) -> float:
    ascii_chars = sum(1 for c in text if c < "\x80")
    return ascii_chars * _TOKENS_PER_ASCII + (len(text) - ascii_chars) * _TOKENS_PER_WIDE


def _line_tokens(line: str) -> float:
    # `Read` 는 줄마다 `<번호>\t` 를 붙인다. 번호는 넉넉히 다섯 자리로 본다.
    return estimate_tokens(line) + 7 * _TOKENS_PER_ASCII


def _wrap_long_lines(text: str) -> list[str]:
    out: list[str] = []
    for line in text.split("\n"):
        if len(line) <= MAX_LINE_CHARS:
            out.append(line)
            continue
        out.append(line[:MAX_LINE_CHARS])
        step = MAX_LINE_CHARS - len(_WRAP_PREFIX)
        out.extend(_WRAP_PREFIX + line[i:i + step] for i in range(MAX_LINE_CHARS, len(line), step))
    return out


def _marker(k: int, n: int, code: str) -> str:
    return f"<!-- {HEADING} {k}/{n} · {code} -->"


def _plan(pages: list[tuple[int, int]], direct_files: int) -> list[str]:
    n = len(pages)
    lines = [
        "## 읽기 계획 (반드시 지킬 것)",
        "",
        f"이 파일은 {n}쪽입니다. 인자 없이 `Read` 하면 앞부분만 돌아오거나 오류가 납니다. "
        "판정하기 전에 아래 범위를 **모두** `Read` 하세요. 한 번에 여러 쪽을 함께 불러도 됩니다.",
        "",
        *(f"- {k}쪽: `offset={offset}`, `limit={limit}`" for k, (offset, limit) in enumerate(pages, 1)),
        "",
        f"쪽마다 마지막 줄에 `{HEADING} <쪽>/{n} · <코드>` 가 있습니다. 보고서 맨 끝에 아래 절을 넣고 "
        "쪽마다 코드를 옮겨 적으세요. 이 절은 출력 파일과 반환하는 전문에 똑같이 들어가야 합니다.",
        "",
        "```",
        f"### {HEADING}",
        f"{HEADING}: 1/{n}=<코드>" + (f" 2/{n}=<코드> …" if n > 1 else ""),
        *([f"{DIRECT_PREFIX} <경로>"] if direct_files else []),
        "```",
        "",
        "표식만 검색해서 옮기지 마세요. 읽지 못한 쪽이 있으면 그 쪽의 코드를 빼고 적으세요. "
        "호출자가 코드를 대조해 빠진 쪽이 있는 보고서는 완료로 세지 않습니다.",
        "",
    ]
    if direct_files:
        lines[-1:-1] = [
            "",
            f"**프롬프트에 다 실리지 않은 파일이 {direct_files}개** 있습니다. 목록은 「직접 읽을 파일」 절에 "
            f"있습니다. 직접 읽고 파일마다 `{DIRECT_PREFIX} <경로>` 를 한 줄씩 적으세요. 읽지 않은 파일은 적지 마세요.",
        ]
    return lines


def _split(lines: list[str], first_room: float, first_lines: int, is_boundary) -> list[list[str]]:
    """`lines` 를 쪽으로 나눈다. 쪽이 반 넘게 찼으면 마지막 경계에서 끊고, 아니면 찬 자리에서 끊는다."""
    chunks: list[list[str]] = []
    start = 0
    room, max_lines = first_room, first_lines
    used = 0.0
    boundary = None
    costs = [_line_tokens(line) for line in lines]
    i = 0
    while i < len(lines):
        full = used + costs[i] > room or i - start >= max_lines
        if full and i > start:
            cut = boundary if boundary is not None else i
            chunks.append(lines[start:cut])
            start = i = cut
            room, max_lines = PAGE_TOKENS - _MARKER_TOKENS, PAGE_LINES - 1
            used, boundary = 0.0, None
            continue
        if i > start and is_boundary(lines[i]) and used > room / 2:
            boundary = i
        used += costs[i]
        i += 1
    chunks.append(lines[start:])
    return chunks


_MARKER_TOKENS = _line_tokens(_marker(999, 999, "0" * 8))


def assemble(title: str, body: str, direct_files: list[str] | None = None) -> tuple[str, dict]:
    """`(프롬프트 전문, read_checks)`. `title` 은 첫 줄들, `body` 는 나머지다.

    `read_checks` 는 세션 상태 파일의 `read_checks[<역할>]` 에 싣는 값이다:
    `{"pages": [{"offset", "limit", "code"}, …], "direct_files": [경로, …]}`.
    """
    direct = list(dict.fromkeys(direct_files or []))
    if direct:
        body = (
            "## 직접 읽을 파일\n\n"
            "아래 파일은 크기 제한 때문에 내용이 이 프롬프트에 다 실리지 않았습니다. "
            "`Read` 로 직접 여세요. 바뀐 줄만 보려면 `git diff` 를, 삭제된 파일은 `git show <기준>:<경로>` 를 쓰세요. "
            "`<git diff …>` 꼴은 파일이 아니라 명령입니다. 워킹트리에서 돌려 보고 이름표를 그대로 적으세요.\n\n"
            + "".join(f"- `{p}`\n" for p in direct) + "\n" + body
        )
    head = title.rstrip("\n").split("\n") + [""]
    lines = _wrap_long_lines(body)

    # 쪽 계획의 길이는 쪽 수에 달렸고 쪽 수는 첫 쪽에 남는 자리에 달렸다. 쪽 수의 상한으로 계획을
    # 한 번 그려 자리를 잡는다. 둘째 쪽부터는 대개 반 넘게 차므로 아래 값이면 넉넉하다(아주 긴 줄이
    # 이어지면 모자랄 수 있지만 계획 한 줄은 40토큰쯤이라 `PAGE_TOKENS` 의 여유 안이다).
    total = sum(_line_tokens(line) for line in lines)
    bound = math.ceil(total / (PAGE_TOKENS / 2)) + math.ceil(len(lines) / (PAGE_LINES / 2)) + 2
    reserve = head + _plan([(99_999, PAGE_LINES)] * bound, len(direct))
    first_room = PAGE_TOKENS - _MARKER_TOKENS - sum(_line_tokens(line) for line in reserve)
    chunks = _split(
        lines, max(first_room, 0.0), max(PAGE_LINES - 1 - len(reserve), 1),
        lambda line: line.startswith(("### ", "## ")),
    )

    n = len(chunks)
    head_len = len(head) + len(_plan([(1, 1)] * n, len(direct)))
    ranges: list[tuple[int, int]] = []
    offset = 1
    for k, chunk in enumerate(chunks):
        limit = len(chunk) + 1 + (head_len if k == 0 else 0)
        ranges.append((offset, limit))
        offset += limit
    chunks[0] = head + _plan(ranges, len(direct)) + chunks[0]

    out: list[str] = []
    pages = []
    for k, (chunk, (page_offset, limit)) in enumerate(zip(chunks, ranges), 1):
        digest = hashlib.sha256("\n".join([title, str(k), *chunk]).encode("utf-8", "surrogatepass"))
        code = digest.hexdigest()[:8]
        out += [*chunk, _marker(k, n, code)]
        pages.append({"offset": page_offset, "limit": limit, "code": code})
    return "\n".join(out) + "\n", {"pages": pages, "direct_files": direct}


def sample(items: list[str], limit: int = 10) -> str:
    more = f" 외 {len(items) - limit}개" if len(items) > limit else ""
    return ", ".join(items[:limit]) + more


def _checks_of(name: str, state: dict) -> dict | None:
    by_name = state.get("read_checks") if isinstance(state, dict) else None
    checks = by_name.get(name) if isinstance(by_name, dict) else None
    return checks if isinstance(checks, dict) and isinstance(checks.get("pages"), list) else None


def report_gaps(text: str, checks: dict) -> list[str]:
    """리포트 본문이 읽었다고 밝히지 못한 쪽과 파일. 비면 다 읽은 것이다."""
    pages = checks.get("pages") or []
    n = len(pages)
    seen: dict[int, set[str]] = {}
    direct_lines: list[str] = []
    for line in text.splitlines():
        for k, total, code in _CODE_RE.findall(line):
            if int(total) == n:
                seen.setdefault(int(k), set()).add(code)
        if DIRECT_PREFIX in line:
            direct_lines.append(line.split(DIRECT_PREFIX, 1)[1])
    out = []
    for k, page in enumerate(pages, 1):
        if page.get("code") not in seen.get(k, ()):
            out.append(f"{k}/{n}쪽")
    named = {token for line in direct_lines for token in re.split(r"[`\s,]+", line) if token}
    whole = {line.strip().strip("`").strip() for line in direct_lines}  # 공백이 든 경로
    out += [p for p in checks.get("direct_files") or [] if not any(_names_file(w, p) for w in named | whole)]
    return out


def gaps(name: str, state: dict, path: str) -> list[str]:
    """`name` 의 리포트(`path`)에서 읽지 않은 부분. 확인 정보가 없는 세션은 늘 빈 목록이다.

    예전 세션과 쪽을 나누지 않는 세션(merge)에는 `read_checks` 가 없다.
    """
    checks = _checks_of(name, state)
    if checks is None:
        return []
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return report_gaps(f.read(), checks)
    except OSError:
        return []  # 리포트가 없는 것은 `report_paths.has_report` 가 답한다
