#!/usr/bin/env python3
"""미충족 peer 관측 — frozen 게이트가 구조적으로 못 보는 사각지대.

## 왜 필요한가 (2026-08-28 실측)

이 저장소는 `pnpm install --strict-peer-dependencies` 를 **설치 호출부 5곳 전부**에
넣어 뒀다(옛 plan `deps-peer-gating-and-eslint10.md` §1, git 이력). 그런데 그 5곳이
**전부 `--frozen-lockfile` 과 함께** 쓴다. frozen 은 해소를 다시 하지 않으므로 pnpm 이
peer 를 재계산할 일이 없고, 따라서 **이미 lockfile 에 박혀 있는 미충족 peer 는 영원히
보고되지 않는다.**

실측표 — 같은 저장소 상태에서 명령만 바꿔 잰 것:

    조건                                                          결과
    ─────────────────────────────────────────────────────────────────────
    fresh 체크아웃(node_modules 없음)                             exit 0
      + `install --frozen-lockfile --strict-peer-dependencies`    보고 0건
      ← **CI 5곳이 실제로 도는 형태**
    node_modules 있음 + `install --strict-peer-dependencies`      exit 0
      (매니페스트 무변경 → 재해소 자체가 일어나지 않는다)          보고 0건
    `install --lockfile-only --strict-peer-dependencies`          exit 0
      (lockfile 이 최신이면 no-op)                                보고 0건
    **lockfile 제거 후** `--lockfile-only --strict-peer-…`        **exit 1, 2건**

즉 **재해소가 일어날 때만** peer 가 계산된다.

## 이 가드가 답하는 질문 둘

1. **새 해소**: lockfile 없이 지금 매니페스트로 새로 해소하면 미충족 peer 가 생기는가?
2. **기존 해소**: 지금 lockfile 의 버전을 유지한 채 재해소하면 미충족 peer 가 생기는가?

`--frozen-lockfile` 게이트가 답하는 "지금 lockfile 로 설치가 되는가" 와는 다른 질문이다.

새 해소는 lockfile 핀을 무시하고 범위 안의 최신을 고른다. 그래서 lockfile 에 없는 조합이 보고될 수
있다. 그것은 선행 경고다. 반대로 lockfile 에 남은 옛 버전의 미충족은 새 해소에 나오지 않는다. 최신
버전에서 이미 풀렸기 때문이다. 기존 해소가 그쪽을 본다.

2번이 없을 때 놓친 사례(NERV Task `CLE-T-JZN969` · `CLE-T-J54V6S`): #1666 직전 lockfile 에는
webpack `^5.112.0` 을 요구하는데 5.106.2 가 설치된 미충족이 있었다. dependabot 이 무관한 의존을
올리자 재해소가 일어나 그 PR 이 실패했고 주간 잡은 그 전까지 이를 알리지 못했다. 2027-01-02 에 그
lockfile 로 재 보니 기존 해소가 이것을 보고했다.

기존 해소는 lockfile 이 최신이면 아무 일도 하지 않는다. 그래서 사본의 `overrides` 에 트리에 없는
패키지 이름 하나(`_PROBE_OVERRIDE`)를 더해 재해소를 일으킨다. 패키지를 새로 받지 않고 기존 버전도
바꾸지 않는다. 재해소가 정말 일어났는지는 사본 lockfile 에 그 이름이 적혔는지로 확인한다.

## 왜 차단이 아니라 관측인가

미충족 peer 는 대개 **상류 사정**이다(우리가 고칠 수 없다). PR 을 막으면 남의 릴리스가
이 저장소의 main 을 빨갛게 만든다. 그래서 주간 스케줄로만 돌린다
(`.github/workflows/deps-peer-observe.yml`) — PR 체크가 아니다.

## 왜 baseline 이 있는가 — 없으면 이 잡은 죽은 신호다

착수 시점에 이미 2건이 있었다. baseline 없이 돌리면 **첫 주부터 영구 빨간불**이고, 영구
빨간불은 한 달 안에 아무도 안 본다. 그래서 `ACCEPTED` 에 등재된 것만 통과시키고 **새로
생긴 것**에서만 실패한다 — `check-pnpm-security-config.py` 의 `EXPECTED_*` 스냅샷 규약과
같은 형태다.

**양방향 fail-closed**: 등재된 항목이 **사라져도** 실패한다. 이 저장소가 반복해 배운 것이
"막을 대상이 없는 억제는 죽은 설정이고 나중에 진짜 문제를 조용히 덮는다" 이기 때문이다
(§1 이 `peerDependencyRules` 를 넣었다 되돌린 이유가 정확히 그것). 해소된 항목은 등재에서
지워야 하고, 이 가드가 그 시점을 알려준다. 두 해소 가운데 **어느 쪽에서도** 나오지 않을 때만
사라진 것으로 본다. 한쪽에만 나오는 항목이 정상적으로 있기 때문이다.
"""
from __future__ import annotations

import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
from typing import NoReturn

# 종료 코드. 1 은 "판정이 실패다"(새 미충족 · 사라진 수용 항목), 2 는 "측정하지 못했다"(설정을
# 못 읽음 · pnpm 실행 실패 · 출력 형태 변화). 형제 가드 `check-override-floors.py` 와 같은 구분이다.
_EXIT_VERDICT_FAIL = 1
_EXIT_UNDECIDABLE = 2

try:
    import yaml
except ImportError:  # pragma: no cover
    print('ERROR: PyYAML 이 필요하다 — `pip install "pyyaml>=6,<7"`.', file=sys.stderr)
    sys.exit(_EXIT_UNDECIDABLE)

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent

# 재해소 사본에 옮기는 루트 파일. lockfile 은 여기 넣지 않는다. 새 해소에는 없어야 하고 기존 해소에는
# `_resolve` 가 따로 옮긴다.
# `.npmrc` 는 pnpm 설정 파일이라 있으면 함께 옮긴다(지금은 node-linker · engine-strict 뿐이고 각
# 키가 peer 판정을 바꾸는지는 재지 않았다).
_ROOT_FILES_REQUIRED = ("package.json", "pnpm-workspace.yaml")
_ROOT_FILES_OPTIONAL = (".npmrc",)

# 사본에 옮기지 않는 해소 입력. 저장소에 생기면 사본의 해소가 실제와 갈라지므로 측정을 멈춘다.
_UNSUPPORTED_ROOT_FILES = (".pnpmfile.cjs",)
_UNSUPPORTED_WORKSPACE_KEYS = ("patchedDependencies",)

_LOCKFILE = "pnpm-lock.yaml"

# 기존 해소에서 재해소를 일으키려고 사본의 `overrides` 에 더하는 이름. 트리에 없는 패키지라 버전 선택을
# 바꾸지 않는다. pnpm 은 overrides 가 lockfile 의 기록과 다르면 재해소하고 그 값을 lockfile 에 적는다.
_PROBE_OVERRIDE = "clemvion-unmet-peer-probe"

# 재해소가 걸리는 상한. 워크스페이스 12개 · 의존성 ~2,000개 해소가 로컬에서 ~40초였고,
# CI 러너는 그보다 느리며 레지스트리 지연도 탄다. 넉넉히 준다 — 이 잡은 주간 1회다.
# 해소가 두 번 돈다. 주간 잡의 `timeout-minutes` 는 이 값의 두 배보다 길어야 이 스크립트의 메시지가 남는다.
_RESOLVE_TIMEOUT_SEC = 900

_STDERR_PREVIEW = 2000

# ── 수용된 미충족 peer 등재부 ──────────────────────────────────────────────────
#
# 키는 `(부모 패키지, peer 이름)`. 값은 **왜 무해한가** 의 근거다.
#
# 등재 기준은 이 저장소가 peer 억제에 요구하는 것과 같다 — "동작할 것이다" 가 아니라
# **"그 코드에 도달하지 않는다"** (`pnpm-workspace.yaml` §peer dependency 게이트).
# 그 수준의 실측 없이 여기 넣지 말 것. 넣으면 이 가드는 그 순간부터 거짓말을 한다.
ACCEPTED: dict[tuple[str, str], str] = {
    ("@angular-devkit/core", "chokidar"): (
        "backend 의 개발 도구 `@nestjs/cli` · `@nestjs/schematics` 가 끌어오는 전이 의존이다. core 22.3 이 "
        "선택 peer `chokidar` 를 `^6.0.0` 으로 올렸는데 `@nestjs/cli` 는 `5.0.0` 을 정확히 고정한다. core 는 "
        "chokidar 를 `node/host.js` 의 `watch()` 안에서만 부른다(지연 require). "
        "`@angular-devkit/schematics` · `schematics-cli` · `@nestjs/schematics` · `@nestjs/cli` 에는 그 호스트의 "
        "`watch()` 호출이 없다(2027-01-02, 22.2.7 · cli 12 에서 `.watch(` 전수 확인). `nest start --watch` 는 "
        "`@nestjs/cli` 가 직접 의존하는 chokidar 5 를 쓴다. "
        "해제 조건: `@nestjs/cli` 가 chokidar 6 으로 올라가면 보고가 사라지고 이 가드가 등재 삭제를 요구한다."
    ),
    # (묘비) `("typeorm", "ioredis")` 는 2027-01-02 에 지웠다. typeorm 1.1.4 의 peer 범위가
    # `^5.0.4 || ^6.0.0` 으로 넓어져 미충족이 아니다.
    # (묘비) `("nunjucks", "chokidar")` 는 2026-10-04 에 지웠다. nunjucks 는
    # `@nestjs-modules/mailer` 의 optionalDependencies 로 들어오던 전이 의존이었고, NestJS 12
    # 상향(NERV Task CLE-T-3X627J)에서 mailer 를 걷어 내면서 트리에서 빠졌다.
}

# `✕ unmet peer <이름>@<범위>: found <버전>` — pnpm 10 의 실제 출력에서 딴 것.
#
# `✕` 는 U+2715 다. 이 저장소는 박스 문자를 ASCII 로 착각해 측정 명령이 틀렸던 전례가
# 있어(U+2502 vs `|`), **마커 문자에 기대지 않고** `unmet peer` 라는 ASCII 단어에 건다.
_UNMET_RE = re.compile(r"unmet peer\s+(?P<peer>@?[^@\s]+(?:/[^@\s]+)?)@(?P<range>[^:]+):")

# 부모 패키지 줄 — `├─┬ typeorm 0.3.31` / `└─┬ nunjucks 3.2.4`.
# 여기도 트리 아트(U+251C·U+2500·U+252C…)에 기대지 않는다: 줄 끝의 `<이름> <버전>` 만 본다.
_PARENT_RE = re.compile(r"(?P<name>@?[\w.-]+(?:/[\w.-]+)?)\s+(?P<version>\d[\w.+-]*)\s*$")


def _die(msg: str) -> NoReturn:
    """측정하지 못했을 때 멈춘다(exit 2). 판정 실패(exit 1)와 구분한다."""
    print(f"\nERROR: {msg}", file=sys.stderr)
    sys.exit(_EXIT_UNDECIDABLE)


def _read_workspace(repo_root: pathlib.Path) -> dict:
    """`pnpm-workspace.yaml` 을 읽는다. 못 읽거나 매핑이 아니면 멈춘다.

    손 파서를 쓰지 않는다. `test_dependabot_npm_coverage.py` 에 같은 목적의 손 파서가 있지만
    이 스크립트는 판정 근거로 쓰므로 정본 파서(PyYAML)로 읽는다(tests README 의 PyYAML 예외와 같은 이유).
    """
    try:
        data = yaml.safe_load((repo_root / "pnpm-workspace.yaml").read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as exc:
        _die(f"pnpm-workspace.yaml 을 읽지 못했다: {exc}")
    if not isinstance(data, dict):
        _die("pnpm-workspace.yaml 이 매핑이 아니다.")
    return data


def _workspace_globs(workspace: dict) -> list[str]:
    """`packages` 글로브 목록. 비었거나 문자열 목록이 아니면 멈춘다.

    목록 없이 루트 매니페스트만으로 재해소하면 워크스페이스 패키지의 의존이 통째로 빠져
    "미충족 0건" 이 나온다. 그것은 통과가 아니라 측정 실패다(fail-closed).
    """
    globs = workspace.get("packages")
    if not isinstance(globs, list) or not globs or not all(isinstance(g, str) and g for g in globs):
        _die("pnpm-workspace.yaml 의 packages 가 비었거나 문자열 목록이 아니다 — 재해소할 워크스페이스를 알 수 없다.")
    return globs


def stage_manifests(repo_root: pathlib.Path, dest: pathlib.Path) -> list[str]:
    """재해소에 필요한 파일만 `dest` 로 복사하고 복사한 상대 경로를 정렬해 돌려준다.

    루트 `package.json` · `pnpm-workspace.yaml` · `.npmrc` 와 워크스페이스 글로브에 걸리는
    디렉터리의 `package.json` 만 옮긴다.

    - 글로브는 `pathlib.Path.glob` 으로 푼다. pnpm(fast-glob)과 의미가 갈릴 수 있으므로 `*` 와
      리터럴 경로 밖의 형태(`**`, 중괄호 등)가 생기면 이 함수를 다시 본다.
    - `!` 제외 글로브는 건너뛴다. 복사한 `pnpm-workspace.yaml` 에 그대로 남아 pnpm 이 적용한다.
    - `node_modules` 아래 매니페스트는 옮기지 않는다. `**` 글로브가 설치된 패키지까지 내려갈 수 있다.
    - 저장소 밖을 가리키는 경로(`..`)는 멈춘다. 사본이 임시 디렉터리 밖에 쓰이면 안 된다.
    """
    workspace = _read_workspace(repo_root)
    for name in _UNSUPPORTED_ROOT_FILES:
        if (repo_root / name).exists():
            _die(f"{name} 이 있다 — 재해소 사본에 옮기지 않는 입력이라 측정이 실제와 갈라진다.")
    for key in _UNSUPPORTED_WORKSPACE_KEYS:
        if key in workspace:
            _die(f"pnpm-workspace.yaml 에 {key} 가 있다 — 재해소 사본에 옮기지 않는 입력이라 측정이 실제와 갈라진다.")

    root = repo_root.resolve()
    dest_root = dest.resolve()
    copied: set[str] = set()

    def _copy(rel: pathlib.Path) -> None:
        src = (repo_root / rel).resolve()
        target = (dest / rel).resolve()
        if not src.is_relative_to(root) or not target.is_relative_to(dest_root):
            _die(f"저장소 밖을 가리키는 경로다: {rel}")
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, target)
        copied.add(rel.as_posix())

    for name in _ROOT_FILES_REQUIRED:
        if not (repo_root / name).is_file():
            _die(f"{name} 이 없다: {repo_root / name}")
        _copy(pathlib.Path(name))
    for name in _ROOT_FILES_OPTIONAL:
        if (repo_root / name).is_file():
            _copy(pathlib.Path(name))

    workspace_manifests = 0
    for pattern in _workspace_globs(workspace):
        if pattern.startswith("!"):
            continue
        for pkg_dir in sorted(repo_root.glob(pattern)):
            manifest = pkg_dir / "package.json"
            rel = manifest.relative_to(repo_root)
            if not manifest.is_file() or "node_modules" in rel.parts or rel.as_posix() in copied:
                continue
            _copy(rel)
            workspace_manifests += 1
    if workspace_manifests == 0:
        _die("워크스페이스 글로브에 걸리는 package.json 이 하나도 없다 — 루트만으로 재해소하면 0건이 나온다.")
    return sorted(copied)


def _add_probe(workspace_yaml: pathlib.Path) -> None:
    """사본 `pnpm-workspace.yaml` 의 `overrides` 에 탐침 이름을 더한다."""
    data = _read_workspace(workspace_yaml.parent)
    overrides = data.get("overrides") or {}
    if not isinstance(overrides, dict):
        _die("pnpm-workspace.yaml 의 overrides 가 매핑이 아니다. 재해소를 일으킬 수 없다.")
    data["overrides"] = {**overrides, _PROBE_OVERRIDE: "0.0.0"}
    workspace_yaml.write_text(yaml.safe_dump(data, allow_unicode=True, sort_keys=False), encoding="utf-8")


def _resolve(repo_root: pathlib.Path, *, keep_lockfile: bool) -> tuple[int, str]:
    """매니페스트 사본에서 재해소하고 (exit code, 출력) 을 돌려준다.

    `keep_lockfile` 이 거짓이면 lockfile 없이(새 해소) 돈다. 참이면 저장소 lockfile 을 함께 옮기고
    탐침을 더해(기존 해소) 돈다.

    **저장소 밖 임시 디렉터리에서 돈다.** 해소 입력만 그곳으로 복사하고(`stage_manifests`)
    거기서 `pnpm install --lockfile-only` 를 부르므로 저장소의 어떤 파일도 쓰거나 지우지 않는다.
    필요한 것: PATH 의 `pnpm`, PyYAML. 임시 디렉터리는 `tempfile` 기본 위치라 `TMPDIR` 가
    저장소 안을 가리키지 않는다는 전제 위에 있다.

    예전에는 저장소의 `pnpm-lock.yaml` 을 임시 위치로 옮기고 그 자리에서 재해소한 뒤 `finally` 로
    되돌렸다. 원복은 지켜졌지만 실행 중에는 작업 트리의 lockfile 이 없거나 새로 해소된 판이었다.
    2026-10-04 같은 worktree 에서 리뷰어 넷이 이 스크립트를 동시에 돌리는 동안 테스트(Docker 이미지가
    lockfile 을 COPY)가 돌았고 lockfile 부재가 관측됐다(NERV Task `CLE-T-DDA7V4`).
    """
    with tempfile.TemporaryDirectory(prefix="unmet-peers-") as tmp:
        work = pathlib.Path(tmp)
        stage_manifests(repo_root, work)
        lockfile = work / _LOCKFILE
        if keep_lockfile:
            source = repo_root / _LOCKFILE
            if not source.is_file():
                _die(f"{_LOCKFILE} 이 없다. 기존 해소를 잴 수 없다: {source}")
            shutil.copy2(source, lockfile)
            _add_probe(work / "pnpm-workspace.yaml")
        try:
            proc = subprocess.run(
                ["pnpm", "install", "--lockfile-only", "--strict-peer-dependencies"],
                cwd=work,
                capture_output=True,
                text=True,
                timeout=_RESOLVE_TIMEOUT_SEC,
            )
        except FileNotFoundError:
            _die("pnpm 을 찾을 수 없다 — PATH 를 확인하라.")
        except subprocess.TimeoutExpired:
            _die(f"재해소가 {_RESOLVE_TIMEOUT_SEC}s 안에 끝나지 않았다.")
        output = proc.stdout + proc.stderr
        # 재해소가 일어나지 않으면 pnpm 은 미충족이 있어도 0건 · exit 0 으로 끝난다. 통과로 읽으면 안 된다.
        # pnpm 은 미충족으로 실패할 때도 lockfile 을 먼저 쓴다(10.34.5 실측).
        if keep_lockfile and _PROBE_OVERRIDE not in lockfile.read_text(encoding="utf-8"):
            print(output[-_STDERR_PREVIEW:], file=sys.stderr)
            _die(
                "기존 해소에서 재해소가 일어나지 않았다. 사본 lockfile 에 탐침이 없다."
                f" pnpm 종료 코드 {proc.returncode}."
            )
        return proc.returncode, output


def _measure(label: str, repo_root: pathlib.Path, *, keep_lockfile: bool) -> set[tuple[str, str]]:
    """한 번 재해소하고 미충족 집합을 돌려준다. 잴 수 없었으면 멈춘다."""
    code, output = _resolve(repo_root, keep_lockfile=keep_lockfile)
    found = parse_unmet(output)
    # fail-closed — 종료 코드는 미충족을 알리는데 파서가 아무것도 못 뽑았다면, 출력 형태가
    # 바뀐 것이지 "문제 없음" 이 아니다. 조용히 통과시키면 이 가드는 그 순간부터 무의미하다.
    if code != 0 and not found:
        print(output[-_STDERR_PREVIEW:], file=sys.stderr)
        _die(
            f"{label}: pnpm 이 비영(非零)으로 끝났는데 미충족 peer 를 하나도 파싱하지 못했다.\n"
            "  출력 형태가 바뀌었거나(파서 갱신 필요) 재해소 자체가 실패한 것이다.\n"
            "  위 출력 꼬리를 보고 판단하라 — 통과시키지 않는다."
        )
    return found


def parse_unmet(output: str) -> set[tuple[str, str]]:
    """출력에서 `(부모 패키지, 미충족 peer 이름)` 집합을 뽑는다.

    부모는 `unmet peer` 줄 **위쪽**에서 가장 가까운 패키지 노드 줄이다. pnpm 은 부모마다
    한 번 찍고 그 아래에 미충족들을 나열하므로 이 방향이 맞다.
    """
    found: set[tuple[str, str]] = set()
    parent = ""
    for raw in output.splitlines():
        line = raw.rstrip()
        m = _UNMET_RE.search(line)
        if m:
            found.add((parent, m.group("peer")))
            continue
        p = _PARENT_RE.search(line)
        if p and "unmet peer" not in line:
            parent = p.group("name")
    return found


def main() -> int:
    measured = {
        "새 해소": _measure("새 해소", REPO_ROOT, keep_lockfile=False),
        "기존 해소": _measure("기존 해소", REPO_ROOT, keep_lockfile=True),
    }
    found = set().union(*measured.values())

    def _line(pair: tuple[str, str]) -> str:
        where = " · ".join(label for label, pairs in measured.items() if pair in pairs)
        return f"{pair[0]} → {pair[1]} ({where})"

    accepted = set(ACCEPTED)
    new = sorted(found - accepted)
    gone = sorted(accepted - found)

    for pair in sorted(found & accepted):
        print(f"  [수용됨] {_line(pair)}")

    if not new and not gone:
        print(f"\nOK — 미충족 peer {len(found)}건, 전부 등재된 수용 항목이다.")
        return 0

    if new:
        print("\nERROR: 등재되지 않은 미충족 peer 가 새로 생겼다.", file=sys.stderr)
        print("  상류 사정일 수 있다 — 고치기 전에 **도달 가능한 코드 경로인지** 먼저 재라.", file=sys.stderr)
        for pair in new:
            print(f"    {_line(pair)}", file=sys.stderr)
        print(
            "\n  조치: (1) 해소 가능하면 해소한다. (2) 도달 불가임을 실측했다면\n"
            "  `scripts/check-unmet-peers.py` 의 `ACCEPTED` 에 **근거와 함께** 등재한다.\n"
            "  근거 기준은 '동작할 것이다' 가 아니라 '그 코드에 도달하지 않는다' 다.",
            file=sys.stderr,
        )

    if gone:
        print("\nERROR: 수용 등재돼 있는데 더 이상 보고되지 않는 항목이 있다.", file=sys.stderr)
        for parent, peer in gone:
            print(f"    {parent} → {peer}", file=sys.stderr)
        print(
            "\n  상류가 고쳤거나 그 의존이 트리에서 사라진 것이다. **등재에서 지워라** —\n"
            "  막을 대상이 없는 수용은 죽은 설정이고, 나중에 같은 이름의 진짜 문제를\n"
            "  조용히 덮는다(§1 이 `peerDependencyRules` 를 넣었다 되돌린 이유).",
            file=sys.stderr,
        )

    return _EXIT_VERDICT_FAIL


if __name__ == "__main__":
    sys.exit(main())
