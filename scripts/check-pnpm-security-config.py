#!/usr/bin/env python3
"""
pnpm 보안 설정(overrides / onlyBuiltDependencies / auditConfig.ignoreCves / minimumReleaseAge) 스냅샷 가드.

pnpm 10.23 이 package.json 의 `pnpm` 필드를 더 이상 읽지 않아, CVE 상향 핀(overrides)과
native lifecycle-script 허용목록(onlyBuiltDependencies)은 pnpm-workspace.yaml 로 이전됐다
(옛 plan `pnpm-migration-followups.md` §1 부수 발견, git 이력). 그런데 `--frozen-lockfile` CI
는 pnpm-workspace.yaml 에서 override 를 지우거나 값을 약화(downgrade)하고 lockfile 을 함께
재생성해도 (manifest ↔ lockfile 이 정합하므로) **통과**한다 — 즉 CVE 상향 핀이 조용히
사라지거나 취약 버전대로 되돌아갈 수 있다(OWASP A06/A08). 본 가드는 기대 baseline 과 실제
pnpm-workspace.yaml 을 대조해 아래를 PR 단계에서 fail-fast 로 잡는다.

  1. overrides       — 키(패키지명) **와 값(버전 범위)** 을 모두 대조. 삭제·값 약화·무단
                       추가를 모두 검출한다(review 08_25_10/13_00_33: 키만 보면 값 약화가
                       빠져나감).
  2. onlyBuiltDependencies — native build-script 허용목록의 정확한 집합 대조.
  3. auditConfig.ignoreCves — 수용(accept)한 CVE 목록 대조. audit 실패를 무력화하는 가장
                       강력한 레버라, 이것도 무단 변경을 잡아야 거버넌스가 완결된다.
  4. minimumReleaseAge(Exclude) — 갓 나온 버전을 받지 않는 기간과 그 예외 목록 대조. 기간이 줄거나
                       예외가 남아 있으면 그 보호가 조용히 없어진다. 늘린 값도 불일치로 본다.

핀/허용목록/수용 CVE 를 **의도적으로** 바꿀 때는 이 파일의 EXPECTED_* 도 함께 갱신한다 —
이 2-place 편집(설정 + baseline) 자체가 리뷰 게이트다. 근거: review/code/2026/07/14/08_25_10
및 13_00_33 의 security WARNING.

종료 코드: 0 = baseline 과 일치, 1 = 불일치, 2 = 판단 불가(파일을 못 읽음 · YAML 이 아님 · 설정의 타입이
기대와 다름). 형제 `check-override-floors.py` 와 같은 구분이다. 타입을 보지 않고 대조하면 목록 자리에 온
매핑이 키만으로 baseline 과 같아져 통과하고(`onlyBuiltDependencies`), 리스트로 온 `overrides` 는 값을
꺼내다가 traceback 과 exit 1 로 끝나 불일치와 구별되지 않는다. 회귀 테스트:
`.claude/tests/test_pnpm_security_config.py`.
"""
import pathlib
import sys
from typing import NoReturn

try:
    import yaml
except ImportError:  # pragma: no cover
    print("ERROR: PyYAML 필요 — CI 는 `pip install \"pyyaml>=6,<7\"` 후 실행한다.", file=sys.stderr)
    sys.exit(2)

# --- baseline: pnpm-workspace.yaml 과 정확히 일치해야 하는 보안 설정 ---
# 변경 시 pnpm-workspace.yaml 과 여기를 함께 수정한다.

# 이름 → 기대 버전 범위 (값까지 정확히 대조 — 핀 약화 검출).
EXPECTED_OVERRIDES = {
    "picomatch": "^4.0.4",
    "ip-address": "^10.7.1",
    "express-rate-limit": "^8.5.1",
    "protobufjs": "^7.6.5",
    "fast-uri": "^3.1.8",
    "hono": "^4.13.16",
    "socket.io-parser": "~4.2.7",
    "ws": "^8.21.0",
    "@grpc/grpc-js": "^1.14.5",
    "multer": "^2.4.0",
    "form-data": "^4.0.6",
    "nodemailer": "^10.0.9",
    "next>postcss": "^8.5.18",
    "nanoid": "^3.3.18",
    "eslint-plugin-react-hooks": "7.0.1",
    "undici@>=8.0.0 <8.10.2": "^8.10.2",
    "vite": "^8.3.7",
    "@babel/core": "^7.29.7",
    "@hono/node-server": "^2.1.6",
    "qs": "^6.16.0",
    "sharp": "^0.35.4",
    "js-yaml@>=4.0.0 <4.3.3": "^4.3.3",
    "js-yaml@>=3.0.0 <3.15.3": "^3.15.3",
    "brace-expansion@<2.0.0": "^1.1.21",
    "brace-expansion@>=2.0.0 <5.0.12": "^5.0.12",
    "engine.io": "~6.6.12",
    "cross-spawn": "^7.1.0",
    "proxy-addr": "^2.0.8",
    "source-map-js": "^1.2.2",
    "js-yaml@3>argparse": "^2.0.1",
    "handlebars": "^4.7.10",
    "gcp-metadata@8>gaxios": "^7.3.1",
    "glob@>=10.0.0 <15.0.14": "^15.0.14",
    "minimatch@>=11.0.0 <11.0.25": "^11.0.25",
    "parse5@>=7.0.0 <8.1.1": "^8.1.1",
}
EXPECTED_ONLY_BUILT = {
    "isolated-vm",
    "bcrypt",
    "esbuild",
    "@swc/core",
    "@tailwindcss/oxide",
}
# 검토 후 수용(accept)한 CVE. 사유 · 근거 · 해소 조건의 정본은 pnpm-workspace.yaml 의 auditConfig
# 주석이다. 항목을 더하거나 뺄 때는 그 주석과 **함께** 고친다.
EXPECTED_IGNORED_CVES: set[str] = {
    "CVE-2026-93687",
    "CVE-2026-118764",
    "CVE-2026-140006",
}

# 새로 해소하는 버전이 게시된 뒤 지나야 하는 시간(분).
EXPECTED_MINIMUM_RELEASE_AGE = 1440
# 그 기간을 기다리지 않고 받는 `<패키지>@<버전>`. 급한 보안 패치에만 쓰고 기간이 지나면 지운다.
EXPECTED_RELEASE_AGE_EXCLUDE: set[str] = set()


def _check_set(label, expected, actual, errors):
    missing = expected - actual
    extra = actual - expected
    if missing:
        errors.append(f"  [{label}] baseline 에 있으나 사라짐: {sorted(missing)}")
    if extra:
        errors.append(f"  [{label}] baseline 미등록 항목(무단 추가?): {sorted(extra)}")


def _undecidable(reason: str) -> NoReturn:
    print(f"ERROR: 판단 불가 — {reason}", file=sys.stderr)
    sys.exit(2)


def _load_workspace(path: pathlib.Path) -> dict:
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError) as exc:
        _undecidable(f"{path.name} 을 읽지 못했다: {exc}")
    except yaml.YAMLError as exc:
        _undecidable(f"{path.name} 이 YAML 로 파싱되지 않는다: {exc}")
    if not isinstance(data, dict):
        _undecidable(f"{path.name} 의 최상위가 매핑이 아니다({type(data).__name__})")
    return data


def _names(value: object, label: str) -> set[str]:
    """이름 목록. 키가 없거나 값이 비면 빈 집합이고, baseline 대조가 사라진 항목을 보고한다."""
    if value is None:
        return set()
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        _undecidable(f"`{label}` 가 문자열 목록이 아니다: {value!r}")
    return set(value)


def main() -> int:
    root = pathlib.Path(__file__).resolve().parent.parent
    ws = _load_workspace(root / "pnpm-workspace.yaml")

    # 키가 없거나 오타(`override:`)면 여기서 None 이다.
    actual_overrides = ws.get("overrides")
    if not isinstance(actual_overrides, dict):
        _undecidable(f"`overrides` 가 매핑이 아니다({type(actual_overrides).__name__})")
    only_built = _names(ws.get("onlyBuiltDependencies"), "onlyBuiltDependencies")
    audit_config = ws.get("auditConfig")
    if audit_config is not None and not isinstance(audit_config, dict):
        _undecidable(f"`auditConfig` 가 매핑이 아니다({type(audit_config).__name__})")
    ignored_cves = _names((audit_config or {}).get("ignoreCves"), "auditConfig.ignoreCves")

    release_age = ws.get("minimumReleaseAge")
    if release_age is not None and (not isinstance(release_age, int) or isinstance(release_age, bool)):
        _undecidable(f"`minimumReleaseAge` 가 정수가 아니다: {release_age!r}")
    release_age_exclude = _names(ws.get("minimumReleaseAgeExclude"), "minimumReleaseAgeExclude")

    errors = []

    # 1. overrides — 키 + 값 대조 (핀 삭제·약화·무단 추가 모두 검출)
    for name, expected_ver in EXPECTED_OVERRIDES.items():
        if name not in actual_overrides:
            errors.append(f"  [overrides] baseline 핀이 사라짐(보안 회귀 위험): {name}")
        elif str(actual_overrides[name]) != expected_ver:
            errors.append(
                f"  [overrides] 핀 값 변경(약화 위험): {name}: "
                f"{actual_overrides[name]!r} (기대 {expected_ver!r})"
            )
    for name in actual_overrides:
        if name not in EXPECTED_OVERRIDES:
            errors.append(f"  [overrides] baseline 미등록 핀(무단 추가?): {name}")

    # 2. onlyBuiltDependencies — 집합 대조
    _check_set(
        "onlyBuiltDependencies",
        EXPECTED_ONLY_BUILT,
        only_built,
        errors,
    )

    # 3. auditConfig.ignoreCves — 집합 대조 (무단 CVE 억제 방지)
    _check_set(
        "auditConfig.ignoreCves",
        EXPECTED_IGNORED_CVES,
        ignored_cves,
        errors,
    )

    # 4. minimumReleaseAge — 값 대조와 예외 집합 대조
    if release_age != EXPECTED_MINIMUM_RELEASE_AGE:
        errors.append(
            f"  [minimumReleaseAge] 값 변경: {release_age!r} (기대 {EXPECTED_MINIMUM_RELEASE_AGE!r})"
        )
    _check_set(
        "minimumReleaseAgeExclude",
        EXPECTED_RELEASE_AGE_EXCLUDE,
        release_age_exclude,
        errors,
    )

    if errors:
        print(
            "pnpm 보안 설정 드리프트 — pnpm-workspace.yaml 이 기대 baseline 과 불일치:",
            file=sys.stderr,
        )
        print("\n".join(errors), file=sys.stderr)
        print(
            "\n의도한 변경이면 scripts/check-pnpm-security-config.py 의 EXPECTED_* 를 "
            "함께 갱신하세요(설정 + baseline 2-place 편집 = 리뷰 게이트).",
            file=sys.stderr,
        )
        return 1

    print(
        f"OK: overrides {len(actual_overrides)}건(값 포함) · "
        f"onlyBuiltDependencies {len(EXPECTED_ONLY_BUILT)}건 · "
        f"ignoreCves {len(EXPECTED_IGNORED_CVES)}건 · "
        f"minimumReleaseAge {EXPECTED_MINIMUM_RELEASE_AGE}분 baseline 일치"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
