import { readdirSync, readFileSync } from 'fs';
import { basename, dirname, join, relative, resolve, sep } from 'path';

/**
 * `metrics` 의 Nest 경계. 판정 · 계산 · 인자 파서 · 리포트는 Nest 를 불러오지 않는다. `@nestjs/common` 은 위반
 * 로그(`sop-violation-log.ts`)만 쓰고 그 파일은 배럴에 넣지 않는다(`index.ts` 머리말).
 *
 * 반대 방향도 검사한다. 배럴을 가져오는 곳은 `src/scripts` 뿐이다. 실행 엔진은 `sop-violation-log` 를 직접
 * 가져오므로 지표 · 인자 파서 · 리포트를 불러오지 않는다.
 */

const LOG_FILE = 'sop-violation-log.ts';

/** `backend/src` */
const SRC_ROOT = join(__dirname, '..', '..', '..');

/** 배럴을 가져와도 되는 디렉터리. `report:sop-metrics` 스크립트가 여기 있다. */
const SCRIPTS_DIR = join(SRC_ROOT, 'scripts');

/** 모듈을 가져오는 구문의 앞부분. `from`(`import type` · `export … from` 포함) · 부수 효과 import · `require` · 동적 import 를 따옴표 종류와 상관없이 잡는다. */
const IMPORT_HEAD = String.raw`(?:\bfrom|\bimport|\brequire)\s*\(?\s*`;

/** `@nestjs/` 를 가져오는 구문 */
const NEST_IMPORT = new RegExp(`${IMPORT_HEAD}['"]@nestjs/`);

/** 가져오는 구문의 경로 문자열. 첫 캡처가 경로다. */
const IMPORT_PATH = new RegExp(`${IMPORT_HEAD}['"]([^'"]+)['"]`, 'g');

/**
 * `file` 의 소스에서 배럴(이 디렉터리 또는 그 `index`)을 가리키는 경로 문자열을 모두 돌려준다. backend 에는 경로
 * 별칭(`paths` · `baseUrl`)이 없어 이 디렉터리에는 상대 경로로만 닿으므로 상대 경로만 푼다.
 */
function barrelImports(file: string, source: string): string[] {
  const found: string[] = [];
  for (const [, specifier] of source.matchAll(IMPORT_PATH)) {
    if (!specifier.startsWith('.')) continue;
    let target = resolve(dirname(file), specifier).replace(/\.(?:js|ts)$/, '');
    if (basename(target) === 'index') target = dirname(target);
    if (target === __dirname) found.push(specifier);
  }
  return found;
}

/** `src` 아래 `.ts` 파일 중 이 디렉터리와 `src/scripts` 밖에 있는 것 */
function sourcesOutsideBarrel(dir = SRC_ROOT): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full === __dirname || full === SCRIPTS_DIR) continue;
      if (entry.name === 'node_modules') continue;
      files.push(...sourcesOutsideBarrel(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(full);
    }
  }
  return files;
}

/** 테스트 파일과 위반 로그를 뺀 이 디렉터리의 소스 파일 전부 */
function nestFreeSources(): string[] {
  return readdirSync(__dirname)
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
    .filter((file) => file !== LOG_FILE)
    .sort();
}

/** `backend/node_modules/@nestjs` 에 설치된 패키지 이름 */
function nestPackages(): string[] {
  const backendRoot = join(__dirname, '..', '..', '..', '..');
  return readdirSync(join(backendRoot, 'node_modules', '@nestjs')).map(
    (name) => `@nestjs/${name}`,
  );
}

/**
 * Nest 패키지를 불러오면 던지게 해 두고 파일 하나를 새 모듈 레지스트리로 불러온다. 진입 파일이 없는 패키지
 * (`@nestjs/cli` 같은 도구)는 코드가 불러올 수도 없으므로 건너뛴다.
 */
function loadWithNestBlocked(file: string): void {
  const blocked: string[] = [];
  jest.isolateModules(() => {
    for (const name of nestPackages()) {
      try {
        require.resolve(name);
      } catch {
        continue;
      }
      jest.doMock(name, () => {
        throw new Error(`${name} loaded`);
      });
      blocked.push(name);
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require(join(__dirname, file));
    } finally {
      for (const name of blocked) jest.dontMock(name);
    }
  });
  expect(blocked).toContain('@nestjs/common');
}

describe('metrics 의 Nest 경계', () => {
  it('검사할 파일 목록은 디렉터리에서 읽고 위반 로그와 테스트 파일만 뺀다', () => {
    const files = nestFreeSources();

    expect(files).toEqual(
      expect.arrayContaining([
        'index.ts',
        'sop-metrics-args.ts',
        'sop-metrics-report.ts',
        'sop-product-metrics.ts',
        'sop-trace-turns.ts',
        'sop-violations.ts',
      ]),
    );
    expect(files).not.toContain(LOG_FILE);
    expect(files.some((file) => file.endsWith('.spec.ts'))).toBe(false);
  });

  it.each(nestFreeSources())('%s 는 @nestjs/ 를 가져오지 않는다', (file) => {
    const source = readFileSync(join(__dirname, file), 'utf8');
    expect(source).not.toMatch(NEST_IMPORT);
  });

  it.each([
    `import { Logger } from '@nestjs/common';`,
    `import { Logger } from "@nestjs/common";`,
    `import type { Logger } from '@nestjs/common';`,
    `export { Logger } from '@nestjs/common';`,
    `import '@nestjs/common';`,
    `const { Logger } = require('@nestjs/common');`,
    `const nest = await import("@nestjs/common");`,
  ])('가져오는 구문 %s 를 잡는다', (line) => {
    expect(line).toMatch(NEST_IMPORT);
  });

  it('주석 속 `@nestjs/common` 표기는 잡지 않는다', () => {
    expect(' * `@nestjs/common` 의 `Logger` 는 이 파일만 쓴다.').not.toMatch(
      NEST_IMPORT,
    );
  });

  it('배럴은 불러오는 파일 전부에서 Nest 를 불러오지 않는다', () => {
    expect(() => loadWithNestBlocked('index')).not.toThrow();
  });

  it('위반 로그를 불러오면 검사가 Nest 로드를 잡는다', () => {
    expect(() => loadWithNestBlocked('sop-violation-log')).toThrow(
      '@nestjs/common loaded',
    );
  });
});

describe('metrics 배럴을 가져오는 곳', () => {
  const ENGINE = join(
    SRC_ROOT,
    'modules',
    'execution-engine',
    'ai-turn-orchestrator.service.ts',
  );

  it('src/scripts 밖에서는 배럴을 가져오지 않는다', () => {
    const files = sourcesOutsideBarrel();
    // 실행 엔진도 검사 대상에 든다. 이 디렉터리와 스크립트 디렉터리는 빠진다.
    expect(files).toContain(ENGINE);
    expect(files.some((file) => file.startsWith(__dirname + sep))).toBe(false);
    expect(files.some((file) => file.startsWith(SCRIPTS_DIR + sep))).toBe(
      false,
    );

    const offenders = files.flatMap((file) =>
      barrelImports(file, readFileSync(file, 'utf8')).map(
        (specifier) => `${relative(SRC_ROOT, file)}: ${specifier}`,
      ),
    );
    expect(offenders).toEqual([]);
  });

  it('리포트 스크립트가 배럴을 가져오는 구문을 잡는다', () => {
    const script = join(SCRIPTS_DIR, 'report-sop-metrics.ts');
    expect(barrelImports(script, readFileSync(script, 'utf8'))).toEqual([
      '../modules/sop/metrics',
    ]);
  });

  it.each([
    `import { buildSopMetricsReport } from '../sop/metrics';`,
    `import { buildSopMetricsReport } from "../sop/metrics";`,
    `import type { SopMetricsArgs } from '../sop/metrics';`,
    `export { buildSopMetricsReport } from '../sop/metrics';`,
    `export * from '../sop/metrics/index';`,
    `import '../sop/metrics/index.js';`,
    `import { a } from '../sop/metrics/';`,
    `const { buildSopMetricsReport } = require('../sop/metrics');`,
    `const metrics = await import("../sop/metrics");`,
  ])('실행 엔진의 구문 %s 를 잡는다', (line) => {
    expect(barrelImports(ENGINE, line)).toHaveLength(1);
  });

  it('sop 디렉터리의 `./metrics` 도 배럴로 본다', () => {
    const file = join(SRC_ROOT, 'modules', 'sop', 'example.ts');
    expect(barrelImports(file, `import { a } from './metrics';`)).toEqual([
      './metrics',
    ]);
  });

  it.each([
    `import { logSopTraceViolations } from '../sop/metrics/sop-violation-log';`,
    `import { findSopStage1Violations } from '../sop/metrics/sop-violations';`,
    ` * 실행 엔진은 sop/metrics 배럴을 가져오지 않는다.`,
  ])('배럴이 아닌 구문 %s 는 잡지 않는다', (line) => {
    expect(barrelImports(ENGINE, line)).toEqual([]);
  });
});
