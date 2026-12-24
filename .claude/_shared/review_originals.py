"""리뷰어가 Workflow 에 돌려준 원문을 세션 기록에서 찾아 세션 디렉터리의 역할 리포트와 맞춘다.

역할 리포트(`<session_dir>/<role>.md`)는 리뷰어가 쓰기도 하고 통합(summary) 에이전트가 대신 쓰기도 한다.
통합 에이전트는 받은 전문을 그대로 옮기라는 지시를 받지만 줄여 쓰는 일이 있다. 2026-12-24 에 이 저장소의
기록 약 900건을 재 보니 통합 에이전트가 쓴 파일 445개 중 167개가 원문보다 10% 넘게 짧았다. 제출 도구는
파일만 읽으므로 그때 빠진 내용은 NERV 에 남지 않는다(NERV Task `CLE-T-X53Z59`). 모델에게 다시 부탁하는 대신
제출 직전에 원문과 비교한다.

원문은 Claude Code 의 세션 기록에 있다.
  - `<projects-dir>/<폴더>/<세션>/subagents/workflows/<실행>/journal.jsonl` 의 `type=result` 줄: 반환 전문과 `agentId`
  - 같은 폴더 `agent-<agentId>.jsonl` 의 첫 줄: 프롬프트. `output_file=<경로>` 로 어느 역할인지 안다.

한계
  - Workflow 로 돌린 리뷰만 찾는다. 평문 Agent fan-out(`code-review-agents` SKILL §5)이나 기록이 지워진 세션은
    원문이 없다. 찾지 못한 역할은 호출하는 쪽이 드러낸다.
  - 세션 디렉터리를 만든 뒤에 쓰인 기록만 연다(모두 열면 20초가 넘는다). 파일 시각을 새로 매긴 사본에서는 못 찾는다.
  - 발견 수를 세는 파서는 `tools/nerv_review_payload.py` 에 있다. 이 모듈은 tools 를 import 하지 않고 세는
    함수를 인자로 받는다.

파일과 원문의 비교는 `assess` 하나가 한다. 제출 도구의 경고와 `restore` 가 같은 판정을 쓴다.
  - 되돌린다: 파일이 없거나 비었다. critical 이나 warning 수가 원문보다 적다(파일이 더 길어도). 공백을 뺀
    길이가 원문보다 짧다.
  - 되돌리지 않는다: 실행 기록보다 나중에 고친 파일. critical 이나 warning 이 하나라도 원문보다 많은 파일
    (덮으면 그 발견을 잃는다).
"""

from __future__ import annotations

import json
import os
import re
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

DEFAULT_PROJECTS_DIR = "~/.claude/projects"
BACKUP_SUFFIX = ".condensed"  # `<role>.md.condensed[.n]`. `.md` 로 끝나지 않아 역할 리포트로 세지 않는다

# 아래 규칙은 `.claude/workflows/_lib/agent-return.mjs` 의 `parseAgentReturn` 을 옮긴 것이다. 두 쪽이
# `tests/fixtures/agent_returns.json` 의 같은 사례로 테스트된다. 그 사례가 덮는 동작은 한쪽만 바꾸면
# 실패하고, 사례에 없는 차이는 잡지 못한다.
DELIM = "===REPORT_MARKDOWN_BELOW==="
_DELIM_LINE = re.compile(rf"^[ \t`*]*{DELIM}[ \t`*]*$", re.M)
_STATUS_LINE = re.compile(r"^[ \t>*`#-]*STATUS[ \t]*[=:][ \t]*[A-Za-z_]+.*$", re.M)
_LAST_STATUS_LINE = re.compile(r"(?:^|\n)[ \t>*`#-]*STATUS[ \t]*[=:][^\n]*\Z")
_WEIGHT = re.compile(r"^ {0,3}#{1,6}[ \t]|\[(?:CRITICAL|WARNING|INFO)\]", re.I | re.M)
# 하네스가 계산된 프롬프트를 두 칸 들여쓴다. 줄 첫머리만 보면 원문을 하나도 못 찾는다(2026-12-25 실측).
_OUTPUT_FILE = re.compile(r"^[ \t]*output_file=(.+?)\s*$", re.M)
# 통합(summary) 에이전트의 프롬프트에만 있는 줄. 그 프롬프트에는 리뷰어 보고서가 통째로 들어 있어, 보고서가
# 인용한 `output_file=` 줄로 통합 에이전트의 반환이 그 역할의 원문이 될 수 있다.
_SUMMARY_PROMPT = re.compile(r"^[ \t]*summary_output_file=", re.M)


@dataclass(frozen=True)
class Original:
    """역할 하나의 원문. `returned_at` 은 그 실행 기록이 마지막으로 쓰인 시각(epoch 초)이다."""

    markdown: str
    returned_at: float


def report_weight(markdown: str) -> int:
    """리포트 구조(제목 · 심각도 표지)의 수. 0 이면 「파일에 저장했습니다」 같은 말뿐이다."""
    return len(_WEIGHT.findall(markdown))


def body_of(text: str) -> str:
    """에이전트 반환에서 STATUS 줄과 구분자를 뺀 리포트 본문."""
    d = _DELIM_LINE.search(text)
    lead = text[:d.start()] if d else text
    around = _LAST_STATUS_LINE.sub("", _STATUS_LINE.sub("", lead, count=1).strip()).strip()
    after = text[d.end():].strip() if d else ""
    return after if after and report_weight(after) >= report_weight(around) else around or after


def squash(text: str) -> str:
    """공백을 뺀 글자. 줄바꿈 차이를 내용 차이로 세지 않으려고 쓴다."""
    return re.sub(r"\s+", "", text)


def find(session_dir: str, projects_dir: str | None = None) -> dict[str, Original]:
    """`{역할: 원문}`. 리포트 구조가 없는 반환은 뺀다. 같은 역할을 여러 번 돌렸으면 나중 것이 남는다."""
    session = os.path.realpath(session_dir)
    since = _started_at(session)
    root = Path(os.path.expanduser(projects_dir or DEFAULT_PROJECTS_DIR))
    journals = []
    for path in root.glob("*/*/subagents/workflows/*/journal.jsonl"):
        try:
            mtime = path.stat().st_mtime
        except OSError:
            continue
        if mtime >= since:
            journals.append((mtime, path))
    found: dict[str, Original] = {}
    for mtime, path in sorted(journals):
        for agent_id, text in _results(path):
            target = _output_file(path.with_name(f"agent-{agent_id}.jsonl"))
            if not target or os.path.realpath(os.path.dirname(target)) != session:
                continue
            markdown = body_of(text)
            if report_weight(markdown):
                found[Path(target).stem] = Original(markdown, mtime)
    return found


CountFn = Callable[[str], dict[str, int]]  # 리포트 본문 → 심각도별 발견 수(critical · warning)


@dataclass(frozen=True)
class Check:
    """역할 리포트 파일 하나를 원문과 비교한 결과."""

    missing: bool  # 파일이 없거나 비었다
    fewer: bool  # 어느 심각도의 발견이 원문보다 적다
    more: bool  # 어느 심각도의 발견이 원문보다 많다
    edited: bool  # 실행 기록보다 나중에 고쳤다
    ratio: float  # 공백을 뺀 길이의 원문 대비 비율
    want: dict[str, int]  # 원문의 발견 수
    got: dict[str, int]  # 파일의 발견 수

    @property
    def kept_because(self) -> list[str]:
        """되돌리지 않는 파일이면 그 이유. 없는 파일과 빈 파일은 잃을 내용이 없어 이유도 없다."""
        if self.missing:
            return []
        return [why for held, why in ((self.edited, "실행 뒤에 고친 파일"), (self.more, "발견이 원문보다 많음")) if held]

    @property
    def restorable(self) -> bool:
        return self.missing or ((self.fewer or self.ratio < 1) and not self.kept_because)


def assess(path: Path, original: Original, count: CountFn) -> Check:
    """`path` 의 역할 리포트를 원문과 비교한다. 파일이 있는데 읽지 못하면 `OSError` 를 던진다."""
    current = path.read_text(encoding="utf-8", errors="replace") if path.is_file() else ""
    missing = not current.strip()
    want, got = count(original.markdown), count(current)
    return Check(missing=missing,
                 fewer=any(want[s] > got[s] for s in want),
                 more=any(got[s] > want[s] for s in want),
                 edited=not missing and path.stat().st_mtime > original.returned_at,
                 ratio=len(squash(current)) / len(squash(original.markdown)),
                 want=want, got=got)


def restore(session_dir: str, originals: dict[str, Original], count: CountFn,
            on_error: Callable[[str, OSError], None] | None = None) -> list[str]:
    """`assess` 가 되돌릴 수 있다고 본 역할을 원문으로 되돌리고 그 역할 이름을 돌려준다.

    덮기 전 내용은 `<role>.md.condensed` 에 바이트 그대로 남긴다. 그 이름이 있으면 `.condensed.2` · `.3` 을 쓴다.
    `on_error` 를 주면 `OSError` 가 난 역할을 넘기고 나머지를 계속한다. 없으면 예외를 그대로 던진다.
    """
    done = []
    for role, original in sorted(originals.items()):
        path = Path(session_dir) / f"{role}.md"
        try:
            if not assess(path, original, count).restorable:
                continue
            _back_up(path)
            path.write_text(original.markdown + "\n", encoding="utf-8")
        except OSError as exc:
            if on_error is None:
                raise
            on_error(role, exc)
            continue
        done.append(role)
    return done


def _back_up(path: Path) -> None:
    """덮기 직전 내용을 비어 있지 않으면 새 이름의 백업 파일에 남긴다."""
    data = path.read_bytes() if path.is_file() else b""
    if not data.strip():
        return
    backup, n = path.with_name(path.name + BACKUP_SUFFIX), 1
    while backup.exists():
        n += 1
        backup = path.with_name(f"{path.name}{BACKUP_SUFFIX}.{n}")
    backup.write_bytes(data)


def _started_at(session: str) -> float:
    """세션 디렉터리에서 가장 오래된 파일의 시각. 준비 단계가 쓴 파일이라 리뷰어 실행보다 앞선다.

    디렉터리가 없거나 비었으면 무한대다. 0 으로 두면 기록을 모두 연다."""
    times = [entry.stat().st_mtime for entry in os.scandir(session)] if os.path.isdir(session) else []
    return min(times, default=float("inf"))


def _results(journal: Path):
    """실행 기록에서 `(agentId, 반환 문자열)` 을 순서대로 낸다. 읽지 못하는 줄은 건너뛴다."""
    try:
        lines = journal.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return
    for line in lines:
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if isinstance(entry, dict) and entry.get("type") == "result" and isinstance(entry.get("result"), str):
            yield entry.get("agentId"), entry["result"]


def _output_file(transcript: Path) -> str | None:
    """서브에이전트 기록 첫 줄(프롬프트)의 첫 `output_file` 값. 통합 에이전트의 프롬프트는 None 이다."""
    try:
        with transcript.open(encoding="utf-8", errors="replace") as fh:
            content = json.loads(fh.readline())["message"]["content"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if isinstance(content, list):
        content = "\n".join(b.get("text", "") for b in content if isinstance(b, dict))
    if not isinstance(content, str) or _SUMMARY_PROMPT.search(content):
        return None
    m = _OUTPUT_FILE.search(content)
    return m.group(1) if m else None
