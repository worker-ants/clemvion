/**
 * Cafe24 operation 응답 필드 생성기([CLE-C24-META] §9 「응답 필드」).
 *
 * 저장소 카탈로그 필드 문서(`codebase/api-catalogs/cafe24/<resource>/<entity>.md`)의 operation 별
 * 「응답 (Response)」 표를 읽어 `cafe24/metadata/response-fields.generated.ts` 를 쓴다. 필드 문서를 고친
 * 변경에서 다시 돌린다.
 *
 *   pnpm --filter backend generate:cafe24-response-fields
 *
 * `cafe24/metadata/response-fields.spec.ts` 가 필드 문서에서 다시 만든 값과 생성 파일을 대조한다.
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { listAllCafe24Operations } from '../nodes/integration/cafe24/metadata/index';

/** 카탈로그 필드 문서 폴더. 스크립트는 ts-node 로만 돌아서 소스 위치에서 찾는다. */
export const CAFE24_CATALOG_DIR = join(
  __dirname,
  '..',
  '..',
  '..',
  'api-catalogs',
  'cafe24',
);

const OUTPUT_FILE = join(
  __dirname,
  '..',
  'nodes',
  'integration',
  'cafe24',
  'metadata',
  'response-fields.generated.ts',
);

/**
 * `METHOD normCatalogPath(path)` → 응답 필드 경로. 응답 표 머리가 없는 operation 은 `null` 이다.
 */
export type ResponseTables = Map<string, readonly string[] | null>;

/** 생성기가 읽는 operation 메타데이터. */
export interface ResponseFieldsOperation {
  resource: string;
  operation: {
    id: string;
    method: string;
    path: string;
    responseShape?: 'list' | 'single' | 'empty';
  };
}

const OPERATION_HEADING_RE = /^### `(GET|POST|PUT|DELETE) ([^`]+)`/gm;
const RESPONSE_HEADING_RE = /^####\s+응답\s*\(Response\)/m;
const NEXT_HEADING_RE = /^#{2,4}\s/m;
const ROW_RE = /^\|\s*((?:↳\s*)*)`([^`]+)`\s*\|/;

/**
 * 카탈로그 경로와 메타데이터 경로를 같은 꼴로 맞춘다. 카탈로그 동기 검사와 같은 대응이다.
 * `/api/v2/admin/` 접두와 앞 `/` 를 지우고 `{자리표시자}` 이름을 지운다.
 */
export function normCatalogPath(path: string): string {
  return path
    .replace('/api/v2/admin/', '')
    .replace(/^\//, '')
    .replace(/\{[^}]+\}/g, '{}')
    .trim();
}

/** 필드 문서 하나의 operation 별 응답 필드 경로. 부모 없이 깊어지는 행이 있으면 던진다. */
export function parseResponseTables(raw: string): ResponseTables {
  const out: ResponseTables = new Map();
  const marks: { method: string; path: string; index: number }[] = [];
  for (const m of raw.matchAll(OPERATION_HEADING_RE)) {
    marks.push({ method: m[1], path: m[2], index: m.index });
  }
  marks.forEach((mark, i) => {
    const key = `${mark.method} ${normCatalogPath(mark.path)}`;
    const section = raw.slice(
      mark.index,
      i + 1 < marks.length ? marks[i + 1].index : raw.length,
    );
    const head = RESPONSE_HEADING_RE.exec(section);
    if (!head) {
      out.set(key, null);
      return;
    }
    const after = section.slice(head.index + head[0].length);
    const next = NEXT_HEADING_RE.exec(after);
    const block = next ? after.slice(0, next.index) : after;

    const paths: string[] = [];
    let stack: string[] = [];
    for (const line of block.split('\n')) {
      const row = ROW_RE.exec(line);
      if (!row) continue;
      const depth = (row[1].match(/↳/g) ?? []).length;
      if (depth > stack.length) {
        throw new Error(
          `${key}: 응답 표 행 \`${row[2]}\` 의 깊이 ${depth} 에 부모 행이 없다`,
        );
      }
      stack = [...stack.slice(0, depth), row[2]];
      paths.push(stack.join('.'));
    }
    out.set(key, paths);
  });
  return out;
}

function listFieldDocs(catalogDir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(catalogDir).sort()) {
    const dir = join(catalogDir, entry);
    if (!statSync(dir).isDirectory()) continue;
    for (const file of readdirSync(dir).sort()) {
      if (file.endsWith('.md')) files.push(join(dir, file));
    }
  }
  return files;
}

/**
 * 카탈로그 폴더 아래 필드 문서를 모두 읽는다. 리소스 색인(`<resource>.md`)은 폴더 밖이라 읽지 않는다.
 * 같은 operation 이 두 문서에 다른 표로 나오면 던진다.
 */
export function collectResponseTables(catalogDir: string): ResponseTables {
  const out: ResponseTables = new Map();
  const sourceOf = new Map<string, string>();
  for (const file of listFieldDocs(catalogDir)) {
    const source = relative(catalogDir, file);
    for (const [key, paths] of parseResponseTables(
      readFileSync(file, 'utf-8'),
    )) {
      if (
        out.has(key) &&
        JSON.stringify(out.get(key)) !== JSON.stringify(paths)
      ) {
        throw new Error(
          `${key}: ${sourceOf.get(key)} 와 ${source} 의 응답 표가 다르다`,
        );
      }
      out.set(key, paths);
      sourceOf.set(key, source);
    }
  }
  return out;
}

/**
 * 메타데이터 operation 을 응답 표와 `METHOD` · 경로로 맞춰 카탈로그 키(`cafe24.<resource>.<operation>`)로 묶는다.
 * 표가 있으면 표를 따른다. 표가 없으면 키를 두지 않고, `responseShape: 'empty'` 면 빈 배열이다.
 */
export function buildCafe24ResponseFields(
  tables: ResponseTables,
  operations: readonly ResponseFieldsOperation[],
): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = {};
  for (const { resource, operation } of operations) {
    const paths = tables.get(
      `${operation.method} ${normCatalogPath(operation.path)}`,
    );
    const key = `cafe24.${resource}.${operation.id}`;
    if (paths) out[key] = paths;
    else if (operation.responseShape === 'empty') out[key] = [];
  }
  return out;
}

/** 생성 파일 본문. 저장소 prettier 설정으로 맞춰 lint 가 다시 고치지 않게 한다. */
export async function renderResponseFieldsModule(
  fields: Record<string, readonly string[]>,
): Promise<string> {
  const source = [
    '// 생성 파일. 손으로 고치지 않는다.',
    '// 출처: codebase/api-catalogs/cafe24/<resource>/<entity>.md 의 「응답 (Response)」 표',
    '// 다시 만들기: pnpm --filter backend generate:cafe24-response-fields ([CLE-C24-META] §9 「응답 필드」)',
    '',
    '/** 카탈로그 키(`cafe24.<resource>.<operation>`)별 응답 본문 필드 경로. 배열 첨자는 적지 않는다. */',
    `export const CAFE24_RESPONSE_FIELDS: Readonly<Record<string, readonly string[]>> = ${JSON.stringify(fields)};`,
    '',
  ].join('\n');
  const prettier = await import('prettier');
  const options = await prettier.resolveConfig(OUTPUT_FILE);
  return prettier.format(source, {
    ...options,
    filepath: OUTPUT_FILE,
  });
}

async function main(): Promise<void> {
  const fields = buildCafe24ResponseFields(
    collectResponseTables(CAFE24_CATALOG_DIR),
    listAllCafe24Operations(),
  );
  writeFileSync(OUTPUT_FILE, await renderResponseFieldsModule(fields));
  const paths = Object.values(fields).reduce((n, p) => n + p.length, 0);
  console.log(
    `${relative(process.cwd(), OUTPUT_FILE)}: operation ${Object.keys(fields).length}개, 경로 ${paths}개`,
  );
}

// 직접 실행할 때만 쓴다. 테스트가 import 할 때는 돌지 않는다.
if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
