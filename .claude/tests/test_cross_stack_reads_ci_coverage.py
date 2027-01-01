"""Guard: a test that reads files outside its own stack runs when those files change.

Some product tests compare two stacks by reading the other stack's source: a backend spec reads a
frontend table, a frontend test reads a backend catalog, both read `codebase/api-catalogs`. Each
stack workflow skips itself when none of its `pathspecs` changed, so a PR that edits only the other
side of the comparison passed as a no-op and the mismatch broke a later, unrelated PR.

Four such comparisons had a test of their own here, each naming one spec and the shape of the path
inside it: the API catalogs (`CLE-T-BD48J3`), the assistant error codes (`CLE-T-GXCJAB`), the node
capability copy (`CLE-T-R624B6`) and the example encryption keys (`CLE-T-2V7SBC`). Two more had none
and were not covered: the integration reference copy (`CLE-T-T4PXVZ`) and the server message labels
(`CLE-T-BPEZCP`). This file replaces the four and finds the reads instead: it takes the string
literals of every test file, resolves the ones that name a path outside the stack, and asks that
some workflow both runs the test and lists the path.

- The stack's own workflow runs every test of the stack.
- `repo-guards.yml` and `spec-link-checks.yml` run only the frontend tests their `run:` names.

How a literal becomes a path:

- relative (`'../../../frontend/src/x.ts'`): joined onto the test's directory, or onto the stack's
  when that names nothing (`process.cwd()` in a test). A directory is narrowed to the files the same
  source names under it, and stays a directory when it names none.
- consecutive literals in one `join(...)` / `resolve(...)` (`'..', '..', 'frontend'`): read as the
  one path they make. A directory made this way stays a directory: the catalog tests walk it. When
  the path does not exist, each piece is read on its own.
- a stack directory on its own (`'api-catalogs'` in a `join(...)`): all of that directory.
- a repo-root path (`'k8s/base/secret.example.yaml'`): itself. A bare root file name counts only if
  no other tracked file shares it, so `package.json` in a fixture is not read as the root manifest.
  A bare top-level directory (`'codebase/'`) does not count: tests use it as a prefix to compare.

Stated limits. Not seen: a path with a piece that is not a literal (a constant in the middle, a
`${...}` template), a relative path whose base is neither the test's directory nor the stack's, a
path without its extension, and literals after a regular expression that contains `/*`, up to the
next `*/`. `OutsideReadsTest` pins the first three. Scanned: tests under each stack's `src/`, and
helpers there in a `__tests__`, `__test-utils__`, `test-support` or `test` directory; not
`codebase/packages` and not the e2e suites. A directory narrowed by one named file hides a walk over
the rest of it. Reads inside the stack are not checked, so dropping `codebase/backend/.env.example`
from `EXAMPLE_FILES` goes unnoticed here. `production-guards.spec.ts` also reads the root
`README.md`; that name is not unique, and it is left out of `backend-checks.yml` on purpose, because
every README edit would run the backend jobs.

`repo-guards.yml` runs this file as well as `harness-checks.yml` does. A PR that adds such a read to
a product test changes nothing the harness suite triggers on, while `repo-guards.yml` runs for every
`codebase/**` change. Keep this file and the two modules it imports on the standard library: that
job installs no PyYAML. All three are in its `pathspecs`, so a PR that breaks this fails there
itself.
"""
from __future__ import annotations

import posixpath
import re
import unittest
from collections import Counter
from collections.abc import Iterable
from typing import NamedTuple

from _harness import REPO_ROOT
from test_harness_checks_paths_coverage import (
    _tracked_files,
    filter_covers_file,
    parse_pathspecs_block,
)

# stack directory → the workflow that runs all of its tests.
STACK_WORKFLOW = {
    "codebase/backend": "backend-checks.yml",
    "codebase/channel-web-chat": "web-chat-checks.yml",
    "codebase/frontend": "frontend-checks.yml",
}
# Workflows that run only the frontend tests they name.
SELECTIVE_WORKFLOWS = ("repo-guards.yml", "spec-link-checks.yml")
SELECTIVE_STACK = "codebase/frontend"

# What `backend-checks.yml` lists for itself: its own sources, the install and the CI wiring. Every
# other entry is there because a backend test reads it.
BACKEND_OWN_ENTRIES = (
    "codebase/backend/", "codebase/packages/", "pnpm-", "scripts/", ".github/",
)

# One read per way of writing it. If the scan stops seeing these it would pass on nothing. When a
# test really drops the read, replace the entry with another of the same kind.
KNOWN_READS = (
    # relative file
    ("codebase/backend/src/modules/workflow-assistant/workflow-assistant-stream-errors.spec.ts",
     "codebase/frontend/src/components/editor/assistant-panel/assistant-message.tsx"),
    # relative directory + file names passed to a helper
    ("codebase/backend/src/modules/sop/sop-connections.spec.ts",
     "codebase/frontend/src/components/procedure-book/binding-model.ts"),
    # repo-root path, and a unique bare root file name
    ("codebase/backend/src/common/config/production-guards.spec.ts",
     "k8s/base/secret.example.yaml"),
    ("codebase/backend/src/common/config/production-guards.spec.ts", "docker-compose.e2e.yml"),
    # path in pieces, in a test and in a helper that tests import
    ("codebase/backend/src/nodes/integration/cafe24/metadata/catalog-sync.spec.ts",
     "codebase/api-catalogs/cafe24/"),
    ("codebase/frontend/src/lib/i18n/__tests__/sop-tool-codes-source.ts",
     "codebase/backend/src/modules/sop/tool/"),
    # directory name on its own
    ("codebase/frontend/src/lib/repo-guards/__tests__/masked-marker-mirror-guard.ts",
     "codebase/packages/"),
)

_SOURCE = re.compile(r"\.(?:ts|tsx|mts|mjs)$")
_TEST = re.compile(r"\.(?:test|spec)\.[a-z]+$")
_TEST_SUPPORT = re.compile(r"/(?:__tests__|__test-utils__|test-support|test)/")
# Comments and strings in one alternation, so a `/**` inside a glob string does not open a comment
# and a quote inside a comment does not open a string. Strings stay on one line: a stray quote in a
# regular expression can then spoil only the rest of its line.
_TOKEN = re.compile(
    r"""/\*.*?\*/|(?<!\\)//[^\n]*|'([^'\n]*)'|"([^"\n]*)"|`([^`\n]*)`""", re.S
)
_COMMA = re.compile(r"\s*,\s*")
# What stands before the first literal of a path call: `join(`, `resolve(__dirname, `.
_PATH_CALL = re.compile(r"""\b(?:join|resolve)\((?:[^'"`;]*,)?\s*$""")
_IMPORT_SUFFIX = re.compile(r"\.(?:ts|tsx|mts|mjs|js|jsx)$")
_SELECTOR = re.compile(r"(?<![\w./-])src/[\w./-]+")


def literal_runs(source: str) -> list[list[str]]:
    """Non-empty string literals of TypeScript source, comments excluded.

    Consecutive literals of one `join(...)` / `resolve(...)` are one run; any other literal is a run
    of its own.
    """
    runs: list[list[str]] = []
    previous_end = None  # of the last literal, while it is inside a path call
    for m in _TOKEN.finditer(source):
        text = next((group for group in m.groups() if group), None)
        if text is None:
            continue
        if previous_end is not None and _COMMA.fullmatch(source, previous_end, m.start()):
            runs[-1].append(text)
        else:
            runs.append([text])
            if not _PATH_CALL.search(source[max(0, m.start() - 200):m.start()]):
                previous_end = None
                continue
        previous_end = m.end()
    return runs


def string_literals(source: str) -> set[str]:
    return {text for run in literal_runs(source) for text in run}


def directories_of(tracked: Iterable[str]) -> set[str]:
    """Every directory that holds a tracked file, at any depth."""
    found: set[str] = set()
    for path in tracked:
        parent = posixpath.dirname(path)
        while parent and parent not in found:
            found.add(parent)
            parent = posixpath.dirname(parent)
    return found


class Tree(NamedTuple):
    """The tracked files, with what the scan asks of them."""

    files: set[str]
    dirs: set[str]
    unique_names: set[str]

    @classmethod
    def of(cls, files: set[str]) -> Tree:
        names = Counter(posixpath.basename(path) for path in files)
        return cls(files, directories_of(files), {n for n, count in names.items() if count == 1})


def outside_reads(path: str, source: str, stack: str, tree: Tree) -> set[str]:
    """Repo paths outside `stack` that the source names. A directory ends with `/`."""
    runs = literal_runs(source)
    literals = {text for run in runs for text in run}

    def existing(candidates: Iterable[str]) -> str | None:
        return next((c for c in candidates if c in tree.files or c in tree.dirs), None)

    def relative(text: str) -> str | None:
        bases = (posixpath.dirname(path), stack)
        return existing(posixpath.normpath(posixpath.join(base, text)) for base in bases)

    found: set[str] = set()
    pieces: set[str] = set()
    for run in runs:
        whole = "/".join(run)
        target = None
        if len(run) > 1:
            target = relative(whole) if run[0].startswith("..") else existing(
                (whole, f"codebase/{whole}"))
        if target:
            found.add(target if target in tree.files else f"{target}/")
        else:
            pieces.update(run)
    for text in pieces:
        if text.startswith("../"):
            target = relative(text)
            if target in tree.files:
                found.add(target)
            elif target:
                named = {posixpath.join(target, other) for other in literals} & tree.files
                found |= named or {f"{target}/"}
        elif "/" not in text and f"codebase/{text}" in tree.dirs:
            found.add(f"codebase/{text}/")
        elif text in tree.files and ("/" in text or text in tree.unique_names):
            found.add(text)
        elif "/" in text.rstrip("/") and text.rstrip("/") in tree.dirs:
            found.add(f"{text.rstrip('/')}/")
    return {target for target in found if not target.startswith(f"{stack}/")}


def covered(pathspecs: Iterable[str], target: str) -> bool:
    """Does one entry match the file, or everything below the directory?"""
    probe = f"{target}any/file" if target.endswith("/") else target
    return any(filter_covers_file(spec, probe) for spec in pathspecs)


def selected_tests(workflow_text: str) -> set[str]:
    """`src/...` arguments in the workflow, comment lines excluded, as repo paths."""
    code = "\n".join(
        line for line in workflow_text.splitlines() if not line.lstrip().startswith("#")
    )
    return {f"{SELECTIVE_STACK}/{selector}" for selector in _SELECTOR.findall(code)}


def imported_modules(path: str, source: str, stack: str) -> set[str]:
    """Repo paths, extension dropped, of the modules the source names by `./`, `../` or `@/`."""
    found: set[str] = set()
    for text in string_literals(source):
        if text.startswith("."):
            found.add(posixpath.normpath(posixpath.join(posixpath.dirname(path), text)))
        elif text.startswith("@/"):
            found.add(f"{stack}/src/{text[2:]}")
    return {_IMPORT_SUFFIX.sub("", module) for module in found}


def importing_tests(path: str, imports: dict[str, set[str]]) -> set[str]:
    """The test files that execute `path`: itself, or the tests that import the helper."""
    seen, pending, tests = {path}, [path], set()
    while pending:
        current = pending.pop()
        if _TEST.search(current):
            tests.add(current)
            continue
        module = _SOURCE.sub("", current)
        names = {module, module.removesuffix("/index")}  # `./dir` imports `./dir/index.ts`
        for other, modules in imports.items():
            if other not in seen and names & modules:
                seen.add(other)
                pending.append(other)
    return tests


class StringLiteralsTest(unittest.TestCase):
    def test_reads_each_quote_style_and_skips_comments(self) -> None:
        source = "a('x/1'); b(\"x/2\"); c(`x/3`); // 'x/4'\n/** 'x/5' */\n"
        self.assertEqual(string_literals(source), {"x/1", "x/2", "x/3"})

    def test_a_glob_in_a_string_does_not_open_a_comment(self) -> None:
        source = "const a = 'codebase/packages/**';\nconst b = 'kept'; /* real */"
        self.assertEqual(string_literals(source), {"codebase/packages/**", "kept"})


class OutsideReadsTest(unittest.TestCase):
    FILES = {
        "README.md", "codebase/README.md", "only-at-root.yml", "k8s/base/secret.yaml",
        "codebase/backend/src/a/a.spec.ts", "codebase/backend/src/a/b.ts",
        "codebase/frontend/src/ui/one.ts", "codebase/frontend/src/ui/two.ts",
        "codebase/api-catalogs/x/list.md",
    }

    def reads(self, source: str) -> set[str]:
        return outside_reads("codebase/backend/src/a/a.spec.ts", source, "codebase/backend",
                             Tree.of(self.FILES))

    def test_relative_file(self) -> None:
        self.assertEqual(self.reads("'../../../frontend/src/ui/one.ts'"),
                         {"codebase/frontend/src/ui/one.ts"})

    def test_relative_directory_is_narrowed_to_the_files_named_with_it(self) -> None:
        self.assertEqual(self.reads("join(D, '../../../frontend/src'); list('ui/two.ts')"),
                         {"codebase/frontend/src/ui/two.ts"})

    def test_relative_directory_without_a_file_name_stays_a_directory(self) -> None:
        self.assertEqual(self.reads("'../../../frontend/src'"), {"codebase/frontend/src/"})

    def test_directory_name_on_its_own(self) -> None:
        self.assertEqual(self.reads("join(ROOT, 'api-catalogs')"), {"codebase/api-catalogs/"})

    def test_repo_root_paths(self) -> None:
        self.assertEqual(self.reads("'k8s/base/secret.yaml'; 'codebase/frontend/src'"),
                         {"k8s/base/secret.yaml", "codebase/frontend/src/"})

    def test_consecutive_pieces_of_a_path_call_are_one_path(self) -> None:
        one = {"codebase/frontend/src/ui/one.ts"}
        for call in (
            "join(__dirname, '..', '..', '..', 'frontend', 'src', 'ui', 'one.ts')",
            "resolve(\n  __dirname,\n  '../../..',\n  'frontend/src/ui/one.ts',\n)",
            "path.join(process.cwd(), '..', 'frontend', 'src/ui/one.ts')",
            "join(CODEBASE, 'frontend', 'src', 'ui', 'one.ts')",
            "join('codebase', 'frontend', 'src', 'ui', 'one.ts')",
        ):
            with self.subTest(call=call):
                self.assertEqual(self.reads(call), one)
        self.assertEqual(self.reads("join(ROOT, 'k8s', 'base', 'secret.yaml')"),
                         {"k8s/base/secret.yaml"})

    def test_a_directory_in_pieces_is_not_narrowed(self) -> None:
        self.assertEqual(self.reads("walk(join(X, 'frontend', 'src')); skip('ui/two.ts')"),
                         {"codebase/frontend/src/"})

    def test_pieces_that_make_no_path_are_read_one_by_one(self) -> None:
        self.assertEqual(self.reads("join(X, 'frontend', 'no-such')"), {"codebase/frontend/"})

    def test_a_list_is_not_a_path_call(self) -> None:
        self.assertEqual(self.reads("['k8s', 'base', 'secret.yaml']"), set())

    def test_what_the_scan_does_not_see(self) -> None:
        # The stated limits. A case that starts to resolve is an improvement: drop it from here.
        for source in (
            "join(ROOT, 'k8s', LAYER, 'secret.yaml')",
            "`${ROOT}/k8s/base/secret.yaml`",
            "join(SRC_DIR, '../../frontend/src/ui/one.ts')",
            "import x from '../../../frontend/src/ui/one'",
        ):
            with self.subTest(source=source):
                self.assertEqual(self.reads(source), set())

    def test_bare_name_counts_only_when_unique(self) -> None:
        self.assertEqual(self.reads("'README.md'; 'only-at-root.yml'"), {"only-at-root.yml"})

    def test_own_stack_is_ignored(self) -> None:
        self.assertEqual(self.reads("'../a/b.ts'; 'backend'; 'codebase/backend/src/a/b.ts'"), set())


class WorkflowReadingTest(unittest.TestCase):
    def test_a_directory_needs_an_entry_for_all_of_it(self) -> None:
        self.assertTrue(covered(["codebase/**"], "codebase/backend/"))
        self.assertFalse(covered(["codebase/backend/src/modules/**"], "codebase/backend/"))
        self.assertFalse(covered(["k8s/*.yaml"], "k8s/"))

    def test_selected_tests_come_from_code_lines(self) -> None:
        text = "      # src/lib/old.test.ts\n        vitest run\n          src/lib/new.test.ts\n"
        self.assertEqual(selected_tests(text), {"codebase/frontend/src/lib/new.test.ts"})

    def test_a_helper_is_run_by_the_tests_that_import_it(self) -> None:
        sources = {
            "s/src/a/__tests__/a.test.ts": "import { x } from './helper';",
            "s/src/b/b.test.ts": "import { y } from '@/a/__tests__/helper';",
            "s/src/b/__tests__/c.test.ts": "import { z } from '../../a/__tests__/middle';",
            "s/src/b/__tests__/other.test.ts": "import { x } from './helper';",
            "s/src/a/__tests__/middle.ts": "export * from './helper';",
            "s/src/a/__tests__/helper.ts": "",
        }
        imports = {path: imported_modules(path, text, "s") for path, text in sources.items()}
        self.assertEqual(
            importing_tests("s/src/a/__tests__/helper.ts", imports),
            {"s/src/a/__tests__/a.test.ts", "s/src/b/b.test.ts", "s/src/b/__tests__/c.test.ts"},
        )

    def test_a_helper_is_found_by_directory_and_by_js_extension(self) -> None:
        sources = {
            "s/src/a/a.test.ts": "import { x } from './test/fixtures';",
            "s/src/a/b.test.ts": "import { x } from './test/fixtures/index.js';",
            "s/src/a/other.test.ts": "import { x } from './test';",
        }
        imports = {path: imported_modules(path, text, "s") for path, text in sources.items()}
        self.assertEqual(importing_tests("s/src/a/test/fixtures/index.ts", imports),
                         {"s/src/a/a.test.ts", "s/src/a/b.test.ts"})


class CrossStackReadsCiCoverageTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.files = _tracked_files()
        tree = Tree.of(cls.files)
        workflows = REPO_ROOT / ".github" / "workflows"
        cls.workflow_text = {
            name: (workflows / name).read_text(encoding="utf-8")
            for name in (*STACK_WORKFLOW.values(), *SELECTIVE_WORKFLOWS)
        }
        cls.pathspecs = {
            name: parse_pathspecs_block(text) for name, text in cls.workflow_text.items()
        }
        cls.selected = {name: selected_tests(cls.workflow_text[name]) for name in SELECTIVE_WORKFLOWS}
        cls.imports: dict[str, dict[str, set[str]]] = {}
        cls.reads: dict[str, set[str]] = {}
        for stack in STACK_WORKFLOW:
            sources = {
                path: (REPO_ROOT / path).read_text(encoding="utf-8")
                for path in cls.files
                if path.startswith(f"{stack}/src/") and _SOURCE.search(path)
                and (_TEST.search(path) or _TEST_SUPPORT.search(path))
                and (REPO_ROOT / path).is_file()  # deleted in the working tree, not yet committed
            }
            cls.imports[stack] = {
                path: imported_modules(path, source, stack) for path, source in sources.items()
            }
            for path, source in sources.items():
                found = outside_reads(path, source, stack, tree)
                if found:
                    cls.reads[path] = found

    def workflows_running(self, test: str, stack: str) -> list[str]:
        running = [STACK_WORKFLOW[stack]]
        for name, selectors in self.selected.items():
            if any(test == s or (s.endswith("/") and test.startswith(s)) for s in selectors):
                running.append(name)
        return running

    def test_the_scan_sees_every_way_of_writing_a_read(self) -> None:
        for path, target in KNOWN_READS:
            with self.subTest(path=path, target=target):
                self.assertIn(target, self.reads.get(path, set()),
                              "the scan no longer finds this read — see KNOWN_READS")

    def test_every_read_triggers_a_workflow_that_runs_the_test(self) -> None:
        for path, targets in sorted(self.reads.items()):
            stack = next(s for s in STACK_WORKFLOW if path.startswith(f"{s}/"))
            tests = importing_tests(path, self.imports[stack])
            with self.subTest(path=path):
                self.assertTrue(tests, f"{path} reads {sorted(targets)}, but this scan finds no "
                                       f"test that imports it, so it cannot tell which workflow "
                                       f"runs the read")
            for test in sorted(tests):
                running = self.workflows_running(test, stack)
                for target in sorted(targets):
                    with self.subTest(test=test, target=target):
                        self.assertTrue(
                            any(covered(self.pathspecs[name], target) for name in running),
                            f"{path} reads {target}, but no workflow that runs {test} lists it "
                            f"({', '.join(running)}). A PR that edits only {target} would skip "
                            f"the test. A backend test: list the file in backend-checks.yml. A "
                            f"frontend test that reads the backend: add the test to the vitest "
                            f"step of repo-guards.yml",
                        )

    def test_selected_tests_exist(self) -> None:
        # vitest ignores a filter that matches nothing as long as another one matches.
        for name, selectors in self.selected.items():
            self.assertTrue(selectors, f"{name}: no `src/...` argument found")
            for selector in selectors:
                with self.subTest(workflow=name, selector=selector):
                    self.assertTrue((REPO_ROOT / selector).exists(), f"{name} names a missing path")

    def test_files_listed_for_the_backend_are_still_read(self) -> None:
        # Also the floor for lists in the specs: dropping `k8s/overlays/local/secret.yaml` from
        # `EXAMPLE_FILES` would shrink the comparison with nothing else failing.
        read = set().union(*(t for p, t in self.reads.items() if p.startswith("codebase/backend/")))
        listed = [s for s in self.pathspecs["backend-checks.yml"]
                  if not s.startswith(BACKEND_OWN_ENTRIES)]
        self.assertTrue(listed)
        for spec in listed:
            with self.subTest(spec=spec):
                self.assertTrue(
                    any(covered([spec], target) for target in read),
                    f"no backend test reads {spec} any more. If the test should still read it, put "
                    f"it back there; if not, drop the entry, which runs the backend jobs "
                    f"for nothing",
                )

    def test_repo_guards_runs_this_file_and_triggers_on_its_modules(self) -> None:
        here = ".claude/tests/"
        text = self.workflow_text["repo-guards.yml"]
        self.assertRegex(text, r"(?m)^\s+run: python3 -m unittest .*"
                               r"'test_cross_stack_reads_ci_coverage\.py'")
        for name in ("_harness", "test_cross_stack_reads_ci_coverage",
                     "test_harness_checks_paths_coverage"):
            with self.subTest(module=name):
                self.assertTrue(covered(self.pathspecs["repo-guards.yml"], f"{here}{name}.py"))


if __name__ == "__main__":
    unittest.main()
