"""`scripts/check-pnpm-security-config.py` — pnpm 보안 설정 스냅샷 가드의 회귀 테스트.

이 스크립트는 `pnpm-workspace.yaml` 을 자기 안의 `EXPECTED_*` 와 대조한다. 형제
`check-override-floors.py` 는 `test_override_floors.py` 가 실패 클래스를 고정하는데 이쪽에는 테스트가
없었다(CLE-T-KTCP03). 두 가지를 본다.

  1. **대조** — 핀 · 허용 목록 · 수용한 CVE 가 어느 쪽에서든 어긋나면 exit 1 이고 이름이 출력된다.
  2. **판단 불가** — 파일을 못 읽거나 타입이 기대와 다르면 exit 2 다. 테스트를 쓰면서 찾은 결함이
     둘 있다. `overrides` 가 리스트면 traceback 과 exit 1 로 끝나 "불일치" 와 구별되지 않았고,
     `onlyBuiltDependencies` 가 매핑이면 키 집합이 baseline 과 같아 **통과했다**.

워크스페이스 파일은 스크립트의 `EXPECTED_*` 로 만든다. 저장소의 실제 파일이 baseline 과 맞는지는
`deps-security-checks.yml` 의 config-guard 잡이 본다. 여기서 실제 파일을 읽으면 핀을 바꾸다 baseline 을
빠뜨린 PR 에서 같은 원인으로 이 스위트까지 실패한다.
"""
from __future__ import annotations

import copy
import importlib.util
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

from _harness import REPO_ROOT

SCRIPT = REPO_ROOT / "scripts" / "check-pnpm-security-config.py"


def _baseline() -> dict:
    """스크립트의 `EXPECTED_*` 와 정확히 일치하는 워크스페이스 설정."""
    spec = importlib.util.spec_from_file_location("check_pnpm_security_config", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return {
        "packages": ["codebase/*"],
        "overrides": dict(mod.EXPECTED_OVERRIDES),
        "onlyBuiltDependencies": sorted(mod.EXPECTED_ONLY_BUILT),
        "auditConfig": {"ignoreCves": sorted(mod.EXPECTED_IGNORED_CVES)},
        "minimumReleaseAge": mod.EXPECTED_MINIMUM_RELEASE_AGE,
        "minimumReleaseAgeExclude": sorted(mod.EXPECTED_RELEASE_AGE_EXCLUDE),
    }


BASELINE = _baseline()


def run(workspace: bytes | None) -> subprocess.CompletedProcess:
    """임시 저장소에 스크립트 사본과 `workspace` 를 두고 돌린다. None 이면 파일을 두지 않는다."""
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "scripts" / SCRIPT.name
        script.parent.mkdir()
        script.write_bytes(SCRIPT.read_bytes())
        if workspace is not None:
            (Path(tmp) / "pnpm-workspace.yaml").write_bytes(workspace)
        return subprocess.run([sys.executable, str(script)], capture_output=True, text=True)


def run_config(config: object) -> subprocess.CompletedProcess:
    return run(yaml.safe_dump(config, sort_keys=False, allow_unicode=True).encode())


def changed(edit) -> dict:
    config = copy.deepcopy(BASELINE)
    edit(config)
    return config


class BaselineComparisonTest(unittest.TestCase):
    """축 1 — 어긋난 항목은 exit 1 이고 어느 항목인지 나온다."""

    def assert_drift(self, config: dict, *needles: str) -> None:
        r = run_config(config)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        for needle in needles:
            self.assertIn(needle, r.stderr)

    def test_matching_config_passes(self):
        r = run_config(BASELINE)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("baseline 일치", r.stdout)

    def test_each_override_is_compared(self):
        """baseline 의 키마다 삭제와 값 변경을 모두 본다. 한 키만 보면 일부만 대조해도 통과한다."""
        weakened = {name: "^0.0.1" for name in BASELINE["overrides"]}
        r = run_config(changed(lambda c: c.update(overrides=weakened)))
        self.assertEqual(r.returncode, 1)
        for name, expected in BASELINE["overrides"].items():
            self.assertIn(f"핀 값 변경(약화 위험): {name}: '^0.0.1' (기대 {expected!r})", r.stderr)
        r = run_config(changed(lambda c: c.update(overrides={})))
        self.assertEqual(r.returncode, 1)
        for name in BASELINE["overrides"]:
            self.assertIn(f"baseline 핀이 사라짐(보안 회귀 위험): {name}\n", r.stderr)

    def test_one_removed_override(self):
        self.assert_drift(changed(lambda c: c["overrides"].pop("ws")), "사라짐", ": ws")

    def test_one_weakened_override(self):
        self.assert_drift(changed(lambda c: c["overrides"].update(ws="^8.0.0")), "ws: '^8.0.0'")

    def test_valueless_override(self):
        """`ws:` 뒤에 값이 없으면 None 이다. 키는 남아 있어 키만 보면 통과한다."""
        self.assert_drift(changed(lambda c: c["overrides"].update(ws=None)), "ws: None")

    def test_unregistered_override(self):
        self.assert_drift(changed(lambda c: c["overrides"].update({"left-pad": "^1.3.0"})), "미등록", "left-pad")

    def test_build_allowlist_both_ways(self):
        self.assert_drift(
            changed(lambda c: c["onlyBuiltDependencies"].append("evil")), "onlyBuiltDependencies", "evil"
        )
        self.assert_drift(
            changed(lambda c: c["onlyBuiltDependencies"].remove("bcrypt")), "onlyBuiltDependencies", "bcrypt"
        )

    def test_ignored_cves_both_ways(self):
        cves = BASELINE["auditConfig"]["ignoreCves"]
        self.assertTrue(cves, "수용한 CVE 가 없으면 아래 삭제 사례가 성립하지 않는다")
        self.assert_drift(
            changed(lambda c: c["auditConfig"]["ignoreCves"].append("CVE-0000-1")), "ignoreCves", "CVE-0000-1"
        )
        self.assert_drift(changed(lambda c: c["auditConfig"]["ignoreCves"].pop(0)), "ignoreCves", cves[0])

    def test_release_age_is_compared(self):
        expected = BASELINE["minimumReleaseAge"]
        for label, edit in (
            ("줄임", lambda c: c.update(minimumReleaseAge=expected - 1)),
            ("늘림", lambda c: c.update(minimumReleaseAge=expected + 1)),
            ("없음", lambda c: c.pop("minimumReleaseAge")),
        ):
            with self.subTest(label):
                self.assert_drift(changed(edit), "[minimumReleaseAge]", f"기대 {expected}")

    def test_release_age_exclude_is_compared(self):
        self.assert_drift(
            changed(lambda c: c["minimumReleaseAgeExclude"].append("evil@1.0.0")),
            "minimumReleaseAgeExclude", "evil@1.0.0",
        )

    def test_absent_lists_count_as_empty(self):
        """목록의 키가 없거나 값이 비면 pnpm 은 빈 목록으로 읽는다. 대조에서 사라진 항목으로 나온다."""
        for config in (
            changed(lambda c: c.pop("onlyBuiltDependencies")),
            changed(lambda c: c.update(onlyBuiltDependencies=None)),
        ):
            self.assert_drift(config, "onlyBuiltDependencies", "bcrypt")
        for config in (
            changed(lambda c: c.pop("auditConfig")),
            changed(lambda c: c.update(auditConfig=None)),
            changed(lambda c: c.update(auditConfig={})),
        ):
            self.assert_drift(config, "ignoreCves", BASELINE["auditConfig"]["ignoreCves"][0])


class UndecidableTest(unittest.TestCase):
    """축 2 — 대조할 수 없으면 exit 2 다. 통과(0)도 불일치(1)도 아니다."""

    def assert_undecidable(self, r: subprocess.CompletedProcess, needle: str) -> None:
        self.assertEqual(r.returncode, 2, r.stdout + r.stderr)
        self.assertIn("판단 불가", r.stderr)
        self.assertIn(needle, r.stderr)
        self.assertNotIn("Traceback", r.stderr)

    def test_missing_file(self):
        self.assert_undecidable(run(None), "읽지 못했다")

    def test_invalid_utf8(self):
        self.assert_undecidable(run(b"overrides:\n  ws: \xff\xfe\n"), "읽지 못했다")

    def test_yaml_syntax_error(self):
        self.assert_undecidable(run(b"overrides:\n\tws: ^8.21.0\n"), "YAML")

    def test_top_level_is_not_a_mapping(self):
        for text in (b"", b"- overrides\n", b"overrides\n"):
            with self.subTest(text=text):
                self.assert_undecidable(run(text), "최상위")

    def test_overrides_is_not_a_mapping(self):
        names = list(BASELINE["overrides"])
        for label, edit in {
            "키 없음": lambda c: c.pop("overrides"),
            "오타": lambda c: c.update(override=c.pop("overrides")),
            "값 없음": lambda c: c.update(overrides=None),
            "문자열": lambda c: c.update(overrides=" ".join(names)),
            "이름만 있는 리스트": lambda c: c.update(overrides=names),
        }.items():
            with self.subTest(label):
                self.assert_undecidable(run_config(changed(edit)), "`overrides`")

    def test_build_allowlist_is_not_a_list_of_strings(self):
        names = BASELINE["onlyBuiltDependencies"]
        for value in (dict.fromkeys(names, False), " ".join(names), [*names, {"evil": True}]):
            with self.subTest(value=value):
                self.assert_undecidable(
                    run_config(changed(lambda c: c.update(onlyBuiltDependencies=value))), "`onlyBuiltDependencies`"
                )

    def test_audit_config_has_the_wrong_shape(self):
        cves = BASELINE["auditConfig"]["ignoreCves"]
        self.assert_undecidable(run_config(changed(lambda c: c.update(auditConfig=cves))), "`auditConfig`")
        self.assert_undecidable(
            run_config(changed(lambda c: c.update(auditConfig={"ignoreCves": dict.fromkeys(cves, "")}))),
            "`auditConfig.ignoreCves`",
        )

    def test_release_age_is_not_an_integer(self):
        """`1440` 을 따옴표로 감싸거나 `true` 로 적으면 값을 비교하기 전에 멈춘다."""
        for value in ("1440", True, [1440]):
            with self.subTest(value=value):
                self.assert_undecidable(
                    run_config(changed(lambda c: c.update(minimumReleaseAge=value))), "`minimumReleaseAge`"
                )


if __name__ == "__main__":
    unittest.main()
