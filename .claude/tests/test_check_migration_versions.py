"""Harness unit tests for scripts/check-migration-versions.py (검사 4, 설정 파일 이름).

Flyway 는 `V<번호>__<이름>.sql.conf` 만 읽고 `V<번호>__<이름>.conf` 는 오류 없이 무시한다.
이름이 틀려도 마이그레이션은 통과하므로 이 가드가 없으면 드러나지 않는다(NERV Task
`CLE-T-NYFE78`). 임시 git 저장소에 파일을 두고 실제 `check()` 를 부른다.
"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from _harness import REPO_ROOT, git_in, load_module_by_path

guard = load_module_by_path(
    "check_migration_versions",
    REPO_ROOT / "scripts" / "check-migration-versions.py",
)


class ConfNameTest(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.dir = self.root / guard.MIGRATIONS_DIR
        self.dir.mkdir(parents=True)
        self.add("V001__init.sql")
        git_in(self.root, "init", "-q")
        git_in(self.root, "add", ".")
        git_in(
            self.root, "-c", "user.name=t", "-c", "user.email=t@example.com",
            "commit", "-qm", "base",
        )

    def add(self, *names: str) -> None:
        for name in names:
            (self.dir / name).write_text("select 1;\n", encoding="utf-8")

    def check(self) -> list[str]:
        return guard.check(self.root, "HEAD")

    def test_sql_without_conf_passes(self):
        self.add("V002__a.sql")
        self.assertEqual(self.check(), [])

    def test_sql_conf_name_passes(self):
        self.add("V002__a.sql", "V002__a.sql.conf")
        self.assertEqual(self.check(), [])

    def test_name_flyway_ignores_fails_and_suggests_rename(self):
        self.add("V002__a.sql", "V002__a.conf")
        failures = self.check()
        self.assertEqual(len(failures), 1, failures)
        self.assertIn("Flyway does not read", failures[0])
        self.assertIn("V002__a.sql.conf", failures[0])

    def test_base_name_mismatch_fails(self):
        self.add("V002__a.sql", "V002__b.sql.conf")
        failures = self.check()
        self.assertEqual(len(failures), 1, failures)
        self.assertIn("does not match its .sql", failures[0])

    def test_conf_without_sql_fails(self):
        self.add("V002__a.sql.conf")
        failures = self.check()
        self.assertEqual(len(failures), 1, failures)
        self.assertIn("has .sql.conf but no .sql", failures[0])


if __name__ == "__main__":
    unittest.main()
