"""`scripts/check-lockfile-platform-fields.py` — lockfile 플랫폼 필드(`os` · `cpu` · `libc`) 보존 가드.

판정 기준은 하나다. 기준 커밋과 작업 트리에 **둘 다 있는** `name@version` 의 세 필드가 같아야 한다
(CLE-T-ERDRFM). 임시 저장소에 기준 lockfile 을 커밋하고 작업 트리의 것을 바꿔 스크립트를 실제로 돌린다.
픽스처는 저장소 lockfile 의 표기(`libc: [glibc]` 인라인 목록, 엔트리 사이 빈 줄)를 따른다.

`WorkflowWiringTest` 는 CI 잡이 기준 커밋을 실제로 읽을 수 있게 배선됐는지 본다. 얕은 체크아웃이면 모든
PR 이 exit 2 로 막히고, 기준 표현식이 비면 이벤트 하나에서만 조용히 다른 것과 견준다.
"""
from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

from _harness import REPO_ROOT, git_in

SCRIPT = REPO_ROOT / "scripts" / "check-lockfile-platform-fields.py"
WORKFLOW = REPO_ROOT / ".github" / "workflows" / "deps-security-checks.yml"

MUSL = """\
  '@img/sharp-linuxmusl-x64@0.35.6':
    resolution: {integrity: sha512-a}
    cpu: [x64]
    os: [linux]
    libc: [musl]

"""
# 이름은 musl 인데 `libc` 가 없는 실제 사례와 같은 모양이다.
NO_LIBC = """\
  '@unrs/resolver-binding-linux-arm-musleabihf@1.11.1':
    resolution: {integrity: sha512-b}
    cpu: [arm]
    os: [linux]

"""
PLAIN = """\
  zod@4.6.7:
    resolution: {integrity: sha512-c}

"""


def lockfile(*entries: str) -> str:
    return "lockfileVersion: '9.0'\n\npackages:\n\n" + "".join(entries) + "snapshots: {}\n"


BASE = lockfile(MUSL, NO_LIBC, PLAIN)


class PlatformFieldsTest(unittest.TestCase):

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name)
        (self.repo / "scripts").mkdir()
        self.script = self.repo / "scripts" / SCRIPT.name
        self.script.write_bytes(SCRIPT.read_bytes())
        git_in(self.repo, "init", "-q")
        git_in(self.repo, "config", "user.email", "t@example.com")
        git_in(self.repo, "config", "user.name", "t")
        self.write(BASE)
        git_in(self.repo, "add", "-A")
        git_in(self.repo, "commit", "-qm", "base")

    def write(self, text: str) -> None:
        (self.repo / "pnpm-lock.yaml").write_text(text, encoding="utf-8")

    def run_script(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, str(self.script), *args], capture_output=True, text=True)

    def check(self, base: str = "HEAD") -> subprocess.CompletedProcess:
        return self.run_script("--base", base)

    def assert_changed(self, head: str, line: str) -> None:
        self.write(head)
        r = self.check()
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn(line, r.stderr)

    def assert_undecidable(self, r: subprocess.CompletedProcess, needle: str) -> None:
        self.assertEqual(r.returncode, 2, r.stdout + r.stderr)
        self.assertIn(needle, r.stderr)
        self.assertNotIn("Traceback", r.stderr)

    def test_unchanged_lockfile_passes(self):
        r = self.check()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("엔트리 3개", r.stdout)

    def test_dropped_libc_line_fails(self):
        self.assert_changed(
            BASE.replace("    libc: [musl]\n", ""), "sharp-linuxmusl-x64@0.35.6: libc ['musl'] → 없음"
        )

    def test_reappearing_libc_line_fails(self):
        self.assert_changed(
            BASE.replace("    cpu: [arm]\n    os: [linux]\n", "    cpu: [arm]\n    os: [linux]\n    libc: [musl]\n"),
            "musleabihf@1.11.1: libc 없음 → ['musl']",
        )

    def test_each_field_is_compared(self):
        for before, after, line in (
            ("cpu: [x64]", "cpu: [arm64]", "cpu ['x64'] → ['arm64']"),
            ("os: [linux]", "os: [darwin]", "os ['linux'] → ['darwin']"),
            ("libc: [musl]", "libc: [glibc]", "libc ['musl'] → ['glibc']"),
        ):
            with self.subTest(after=after):
                self.assert_changed(BASE.replace(before, after, 1), line)

    def test_removed_added_and_bumped_entries_pass(self):
        """엔트리 수와 `libc:` 줄 수가 달라져도 겹치는 엔트리가 같으면 통과한다."""
        for label, head in {
            "엔트리 삭제": lockfile(NO_LIBC, PLAIN),
            "엔트리 추가": lockfile(MUSL, MUSL.replace("-x64@", "-arm64@"), NO_LIBC, PLAIN),
            "버전을 올리며 libc 가 빠짐": lockfile(
                MUSL.replace("0.35.6", "0.35.7").replace("    libc: [musl]\n", ""), NO_LIBC, PLAIN
            ),
            "다른 필드만 변경": BASE.replace("sha512-c", "sha512-d"),
        }.items():
            with self.subTest(label):
                self.write(head)
                r = self.check()
                self.assertEqual(r.returncode, 0, r.stderr)

    def test_unreadable_base_is_undecidable(self):
        """새 브랜치 push 의 `github.event.before` 는 0 뿐이고, 얕은 체크아웃에는 기준 커밋이 없다."""
        for base in ("0" * 40, "deadbeef" * 5):
            with self.subTest(base=base):
                self.assert_undecidable(self.check(base), "pnpm-lock.yaml 을 읽지 못했다")
        self.assert_undecidable(self.check(""), "기준 커밋이 비어 있다")
        git_in(self.repo, "rm", "-q", "--cached", "pnpm-lock.yaml")
        git_in(self.repo, "commit", "-qm", "no lockfile")
        self.assert_undecidable(self.check(), "pnpm-lock.yaml 을 읽지 못했다")

    def test_default_base_is_origin_main(self):
        """기본값이 `HEAD` 면 커밋한 뒤의 로컬 실행이 늘 통과한다. 이 저장소에는 원격이 없어 판단 불가가 된다."""
        self.assert_undecidable(self.run_script(), "기준 `origin/main`")

    def test_unreadable_head_is_undecidable(self):
        lock = self.repo / "pnpm-lock.yaml"
        lock.unlink()
        self.assert_undecidable(self.check(), "읽지 못했다")
        lock.write_bytes(b"packages: \xff\n")
        self.assert_undecidable(self.check(), "읽지 못했다")
        for text, needle in (
            ("packages:\n\tzod: 1\n", "YAML"),
            ("lockfileVersion: '9.0'\n", "`packages`"),
            ("- packages\n", "`packages`"),
            ("packages:\n  zod@4.6.7:\n", "`packages`"),
        ):
            with self.subTest(text=text):
                self.write(text)
                self.assert_undecidable(self.check(), needle)

    def test_no_common_entry_is_undecidable(self):
        """키 표기가 바뀌면 겹치는 이름이 없다. 통과시키면 그 뒤로 아무것도 보지 않는다."""
        self.write(BASE.replace("@img/", "/@img/").replace("@unrs/", "/@unrs/").replace("zod@", "/zod@"))
        self.assert_undecidable(self.check(), "겹치는 엔트리")


class WorkflowWiringTest(unittest.TestCase):

    def setUp(self):
        self.jobs = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]
        self.found = [
            (job, step) for job in self.jobs.values() for step in job.get("steps", []) if SCRIPT.name in step.get("run", "")
        ]

    def test_one_step_runs_the_script_against_the_event_base(self):
        self.assertEqual(len(self.found), 1)
        _, step = self.found[0]
        self.assertIn('--base "$BASE_SHA"', step["run"])
        self.assertEqual(
            step["env"]["BASE_SHA"],
            "${{ github.event.pull_request.base.sha || github.event.before || 'HEAD^' }}",
        )

    def test_the_job_checks_out_the_base_commit(self):
        job, _ = self.found[0]
        checkout = [s for s in job["steps"] if s.get("uses", "").startswith("actions/checkout@")]
        self.assertEqual([s.get("with", {}).get("fetch-depth") for s in checkout], [0])

    def test_changing_the_lockfile_or_the_script_runs_the_job(self):
        pathspecs = self.jobs["changes"]["with"]["pathspecs"].split()
        self.assertLessEqual({"pnpm-lock.yaml", f"scripts/{SCRIPT.name}"}, set(pathspecs))


if __name__ == "__main__":
    unittest.main()
