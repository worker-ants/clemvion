import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

/**
 * `metrics` 의 Nest 경계. 판정 · 계산 · 인자 파서 · 리포트는 Nest 를 불러오지 않는다. `@nestjs/common` 은 위반
 * 로그(`sop-violation-log.ts`)만 쓰고 그 파일은 배럴에 넣지 않는다(`index.ts` 머리말).
 */

const LOG_FILE = 'sop-violation-log.ts';

/** `@nestjs/` 를 가져오는 구문. `from`(`import type` · `export … from` 포함) · 부수 효과 import · `require` · 동적 import 를 따옴표 종류와 상관없이 잡는다. */
const NEST_IMPORT = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"]@nestjs\//;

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
