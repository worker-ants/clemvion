import type { Config } from 'jest';

/**
 * Backend Jest configuration.
 *
 * Extracted from package.json (commit history) because JSON does not allow
 * comments. It was extracted to annotate a hand-maintained
 * transformIgnorePatterns allowlist; that allowlist is gone, and what needs
 * annotating now is why its absence is deliberate and what holds it up — see
 * the comment on transformIgnorePatterns below.
 */
const config: Config = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    '^.+\\.(t|j)s$': 'ts-jest',
  },
  // **Default on purpose — node_modules is never transformed.**
  //
  // This used to be a hand-maintained allowlist that fed ESM-only packages
  // (uuid, p-limit, yocto-queue, otplib, @otplib, @scure, @noble) through
  // ts-jest so they came out as CJS. Every package that went ESM had to be
  // appended by hand, and the list could only ever grow.
  //
  // Jest now loads them as ESM natively: `package.json` runs jest under
  // `node --experimental-vm-modules`, which exposes `vm.SourceTextModule` and
  // flips jest-runtime's `supportsSyncEvaluate` — the gate behind its
  // `require(ESM)` support. (The gate is the flag, NOT the Node version: CI was
  // already on Node 24.20 and still failed, because jest probes
  // `vm.SourceTextModule.prototype.hasAsyncGraph`, which only exists with the
  // flag. Jest's own error text points at the Node version and misleads.)
  //
  // **The two changes are a pair — reverting either one alone breaks the suite.**
  // Under vm-modules jest evaluates a `type: module` package as ESM, so if
  // ts-jest had already rewritten it to CJS the module body throws
  // `ReferenceError: exports is not defined` (measured with uuid@13).
  //
  // This also unblocks dependencies that CANNOT be downleveled at all —
  // `@nestjs/typeorm@12` uses `import.meta.url`, which has no CJS form.
  transformIgnorePatterns: ['/node_modules/'],
  collectCoverageFrom: ['**/*.(t|j)s'],
  coverageDirectory: '../coverage',
  testEnvironment: 'node',
  // Allow imports to omit `.js` suffix (NestJS pattern): resolves `./foo.js`
  // to the corresponding `.ts` source during tests.
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  // **Pairs with `--experimental-vm-modules`.** Under that flag the module code a
  // spec file loaded stays on the worker's heap after the file ends, even after a
  // full GC (the same files without the flag leave nothing behind). Dropping
  // references inside specs does not release it, so the heap grows with the number
  // of files a worker has run. Measured 2026-12-19 with 3 workers and a 4 GB heap
  // limit: every worker peaked at 3.7-3.8 GB, and CI lost one to
  // "Jest worker ran out of memory and crashed".
  //
  // Jest compares the worker's heap with this value after each file and starts a
  // fresh worker when it is over. With 1.5 GB the peak was 1.52 GB and the run
  // was no slower (84 s, against 105-107 s without the limit). 1 GB and 2 GB took
  // about the same time (82 s and 87 s). Raising the Node heap limit instead would
  // only postpone the crash as specs are added.
  //
  // With a limit set jest always uses workers, so a single-file run pays about
  // 0.1 s to start one. `--runInBand` (`test:debug`) still has no worker to
  // restart. test/jest-e2e.json is a separate config and does not set this.
  workerIdleMemoryLimit: '1.5GB',
  // No forceExit: the unit suite exits on its own. The single open handle that
  // forceExit previously masked was a process-lifetime `CustomGC` libuv handle
  // from the native `@napi-rs/canvas` addon, which `pdf-parse` (via pdfjs-dist)
  // loaded at *import* time — pulled in transitively by knowledge-base parser
  // specs that never actually parse a PDF. `pdf.parser.ts` now `require`s
  // pdf-parse lazily on first parse, so the addon never loads during unit tests
  // and `pnpm test -- --detectOpenHandles` reports zero handles. If a future
  // change reintroduces a leak, that flag is the diagnostic; close the resource
  // in afterAll rather than re-adding forceExit. The run-test.sh watchdog
  // remains the backstop for a hang *during* execution.
  //
  // test/jest-e2e.json drops forceExit for the same reason (JSON can't carry
  // this note): e2e specs are black-box HTTP against a container — they own no
  // Nest app and no native addon, only a `pg` Client per spec, which every spec
  // that opens one now closes via `await db.end()` in afterAll (specs that issue
  // no DB query, e.g. health.e2e-spec, open no handle at all). Specs that must
  // reproduce a window HTTP can't open (e.g. trigger-update-save-window) also open a
  // TypeORM DataSource and close it with `ds.destroy()` in the same afterAll; specs
  // that inspect BullMQ close their Queue there too. detectOpenHandles
  // across all e2e suites reports zero handles, so don't re-add forceExit there
  // on a hang — find the spec that forgot db.end() instead.
};

export default config;
