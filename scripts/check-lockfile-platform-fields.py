#!/usr/bin/env python3
"""
`pnpm-lock.yaml` 의 플랫폼 필드(`os` · `cpu` · `libc`)가 바뀌지 않았는지 기준 커밋과 대조한다.

같은 `name@version` 인데 이 필드가 달라질 일은 없다(npm 에 올라간 버전은 바뀌지 않는다). 달라졌다면
lockfile 을 만든 도구가 필드를 빠뜨렸거나 되살린 것이다. pnpm 10.23.0 이 축약 메타데이터로 다시 해소한
엔트리의 `libc` 를 쓰지 않아 그런 일이 커밋마다 반복됐다(CLE-T-ERDRFM). `libc` 가 빠지면 Alpine 이미지에
gnu 와 musl 두 변형이 함께 깔린다. 지금의 pnpm 핀(10.34.5)에서는 재현되지 않고, 이 검사는 재발만 본다.

기준과 작업 트리에 **둘 다 있는** 엔트리만 본다. 의존성을 더하거나 빼거나 올리면 엔트리가 한쪽에만 있으므로
통과한다. `libc:` 줄 수를 세거나 패키지 이름(gnu · musl)으로 판정하지 않는다. 의존성을 빼면 줄 수가 정당하게
줄고, 이름에 musl 이 있어도 `libc` 가 없는 패키지가 있다.

어느 쪽이 맞는지는 모른다. 기준 쪽이 이미 필드를 빠뜨렸다면 그것을 되살리는 변경도 실패한다. 이때 기준
lockfile 을 가져오면 누락된 상태로 돌아가므로, 되살린 근거를 PR 본문에 적고 사람이 판단한다.

    python3 scripts/check-lockfile-platform-fields.py --base <커밋>   # 기본값 origin/main

종료 코드: 0 = 같음, 1 = 달라진 엔트리가 있음, 2 = 판단 불가(기준 lockfile 을 못 읽음, 형식이 다름).
"""
from __future__ import annotations

import argparse
import pathlib
import subprocess
import sys
from typing import NoReturn

try:
    import yaml
except ImportError:  # pragma: no cover
    print("ERROR: PyYAML 필요 — CI 는 `pip install \"pyyaml>=6,<7\"` 후 실행한다.", file=sys.stderr)
    sys.exit(2)

ROOT = pathlib.Path(__file__).resolve().parent.parent
LOCKFILE = "pnpm-lock.yaml"
FIELDS = ("os", "cpu", "libc")


def _undecidable(reason: str) -> NoReturn:
    print(f"ERROR: 판단 불가 — {reason}", file=sys.stderr)
    sys.exit(2)


def platform_fields(text: str, where: str) -> dict[str, dict[str, list[str]]]:
    """`name@version` → 그 엔트리에 있는 플랫폼 필드."""
    try:
        data = yaml.safe_load(text)
    except yaml.YAMLError as exc:
        _undecidable(f"{where} 이 YAML 로 파싱되지 않는다: {exc}")
    packages = data.get("packages") if isinstance(data, dict) else None
    if not isinstance(packages, dict) or not all(isinstance(entry, dict) for entry in packages.values()):
        _undecidable(f"{where} 의 `packages` 가 엔트리 매핑이 아니다")
    return {
        name: {field: entry[field] for field in FIELDS if field in entry} for name, entry in packages.items()
    }


def differences(base: dict[str, dict], head: dict[str, dict]) -> list[str]:
    """둘 다 있는 엔트리 중 필드가 다른 것. 한 줄에 필드 하나."""
    return [
        f"{name}: {field} {base[name].get(field, '없음')} → {head[name].get(field, '없음')}"
        for name in sorted(base.keys() & head.keys())
        for field in FIELDS
        if base[name].get(field) != head[name].get(field)
    ]


def read_base(rev: str) -> str:
    if not rev:
        # `git show :<파일>` 은 인덱스를 읽는다. 그대로 두면 지금 lockfile 을 자기 자신과 비교해 늘 통과한다.
        _undecidable("기준 커밋이 비어 있다")
    proc = subprocess.run(
        ["git", "show", f"{rev}:{LOCKFILE}"], cwd=ROOT, capture_output=True, text=True, encoding="utf-8"
    )
    if proc.returncode != 0:
        _undecidable(f"기준 `{rev}` 의 {LOCKFILE} 을 읽지 못했다: {proc.stderr.strip()}")
    return proc.stdout


def main() -> int:
    parser = argparse.ArgumentParser(description="lockfile 플랫폼 필드 보존 검사")
    parser.add_argument("--base", default="origin/main", help="비교할 기준 커밋(기본 origin/main)")
    rev = parser.parse_args().base

    base = platform_fields(read_base(rev), f"기준 `{rev}` 의 {LOCKFILE}")
    try:
        head_text = (ROOT / LOCKFILE).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        _undecidable(f"{LOCKFILE} 을 읽지 못했다: {exc}")
    head = platform_fields(head_text, LOCKFILE)

    common = base.keys() & head.keys()
    if not common:
        # 키 표기가 바뀌면(lockfileVersion 상향) 겹치는 이름이 없어 늘 통과하게 된다.
        _undecidable("기준과 겹치는 엔트리가 하나도 없다. lockfile 형식이 바뀌었는지 본다")

    found = differences(base, head)
    if found:
        print(f"lockfile 의 플랫폼 필드가 기준 `{rev}` 와 다르다:", file=sys.stderr)
        print("\n".join(f"  {line}" for line in found), file=sys.stderr)
        print(
            "\n같은 버전의 os · cpu · libc 는 바뀌지 않는다. package.json 의 `packageManager` 에 적힌 pnpm 으로 "
            f"lockfile 을 다시 만든다: `git checkout {rev} -- {LOCKFILE}` 뒤 `pnpm install`.\n"
            "기준 쪽이 빠뜨린 필드를 되살린 변경이면 기준을 가져오지 않는다(이 스크립트의 docstring).",
            file=sys.stderr,
        )
        return 1
    print(f"OK: 기준과 겹치는 엔트리 {len(common)}개의 os · cpu · libc 가 같다")
    return 0


if __name__ == "__main__":
    sys.exit(main())
