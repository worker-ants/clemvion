import { execSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { CAFE24_OPERATIONS_BY_RESOURCE, CAFE24_RESOURCES } from './index.js';
import type { Cafe24OperationMetadata, Cafe24Resource } from './types.js';

/**
 * G-3m — metadata ↔ field-level 카탈로그(docs SoT) 드리프트 가드.
 *
 * `catalog-sync.spec.ts` 는 metadata ↔ top-level index `<resource>.md` 만 본다.
 * 둘 다 과거 Chrome 식별 기반이라 **같은 오류를 공유하면 검출하지 못한다**
 * (실제로 translation 단/복수, order/{order_id} 잉여, salesreport namespace 등
 * 36건 드리프트가 그렇게 누락됐다 — plan G-3).
 *
 * 본 가드는 metadata 의 모든 supported operation `(method, path, scope)` 가
 * **field-level 카탈로그**(`codebase/api-catalogs/cafe24/<resource>/<entity>.md`,
 * Cafe24 공식 docs 전체 페이지 HTML 에서 결정적 추출 — `_overview.md §7`) 에
 * 동일하게 존재하는지 검증한다. metadata → docs 단방향: docs 에 우리보다 많은
 * operation 이 있는 것은 정상(미구현)이나, **우리가 docs 에 없는 path/method/scope 를
 * 가리키면 fail**.
 *
 * 면제: docs 에 없지만 운영상 유지 중인 op(plan G-2 — 공식 문서 재확인이나 production 검증 전까지
 * 보류)는 `KNOWN_DOCS_ABSENT` allowlist 로 명시 제외한다. 신규 op 가 docs 와 어긋나면
 * allowlist 에 없으므로 즉시 fail → 드리프트 조기 검출.
 */

function resolveRepoRoot(): string {
  try {
    return execSync('git rev-parse --show-toplevel', {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    // git 부재 fallback: 본 파일 위치
    // backend/src/nodes/integration/cafe24/metadata/ → repo root 까지 7 단계 상위.

    console.warn(
      '[catalog-docs-drift] git rev-parse 실패 — __dirname 7-up fallback 사용. ' +
        '경로가 어긋나면 REPO_ROOT 산출을 점검하라.',
    );
    return join(__dirname, '..', '..', '..', '..', '..', '..', '..');
  }
}

const CATALOG_DIR = join(
  resolveRepoRoot(),
  'codebase',
  'api-catalogs',
  'cafe24',
);

/** path 정규화: `/api/v2/admin/` 접두 제거 + `{param}` → `{}` (param 명 차이 무시). */
export function normPath(p: string): string {
  return p
    .replace('/api/v2/admin/', '')
    .replace(/^\//, '')
    .replace(/\{[^}]+\}/g, '{}')
    .trim();
}

/**
 * docs 부재이나 운영상 유지 중인 operation (plan G-2 — 현행 유지, JSDoc ⚠).
 * 공식 문서에 올라온 것을 확인하면 제거한다. `<resource>/<id>` 형식.
 * 무분별한 항목 추가로 가드가 우회되지 않도록 크기를 테스트로 고정한다(아래 it).
 *
 * 2026-06-27 (plan G-3l): docs 에 없다고 본 9개 seed op(customer_get/update · coupon_get/delete ·
 * applications_list · webhooks_list · mains_update/delete · socials_apple_settings_get)을
 * metadata 에서 제거 → allowlist 비움.
 * 2027-01-02 정정: 이 가운데 mains_update/delete 는 공식 문서에 있다. 근거는 `_overview.md` Rationale 의
 * G-3l 항목에 있다. 여기에 올리기 전에 필드 문서와 공식 문서의 operation 페이지를 함께 본다(`_overview.md` §8).
 * 향후 docs 부재 op 를 다시 supported 로 둘 경우에만 여기 추가하고 아래 size 테스트를 갱신한다.
 */
const KNOWN_DOCS_ABSENT = new Set<string>([]);

interface DocsOp {
  scope: 'read' | 'write' | null;
}

/**
 * 단일 field-level 카탈로그 markdown 본문에서 operation 을 파싱한다 (순수 함수 — 단위 테스트 가능).
 *
 * ⚠ 파싱 포맷은 `codebase/api-catalogs/cafe24/_overview.md §7.2` 규약에 종속된다 —
 * operation heading `### \`METHOD /api/v2/admin/PATH\` — title` + `- **Scope**: \`mall.<read|write>_..\``.
 * 카탈로그 생성기(`_generator.py`)·포맷이 바뀌면 본 정규식도 동시 갱신해야 가드가 무력화되지 않는다.
 */
export function parseOperationsFromMarkdown(raw: string): Map<string, DocsOp> {
  const out = new Map<string, DocsOp>();
  const headingRe = /^### `(GET|POST|PUT|DELETE) ([^`]+)`/gm;
  const marks: { method: string; path: string; idx: number }[] = [];
  let m: RegExpExecArray | null;
  while ((m = headingRe.exec(raw)) !== null) {
    marks.push({ method: m[1], path: m[2], idx: m.index });
  }
  marks.forEach((mark, i) => {
    const section = raw.slice(
      mark.idx,
      i + 1 < marks.length ? marks[i + 1].idx : raw.length,
    );
    const sm = section.match(/- \*\*Scope\*\*: `mall\.(read|write)_/);
    out.set(`${mark.method} ${normPath(mark.path)}`, {
      scope: sm ? (sm[1] as 'read' | 'write') : null,
    });
  });
  return out;
}

/** field-level 카탈로그 전체 파일을 읽어 operation 맵으로 집계한다 (I/O + aggregation). */
function loadDocsOperations(): Map<string, DocsOp> {
  const out = new Map<string, DocsOp>();
  for (const resource of CAFE24_RESOURCES) {
    const dir = join(CATALOG_DIR, resource);
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.md'))) {
      const raw = readFileSync(join(dir, file), 'utf-8');
      for (const [k, v] of parseOperationsFromMarkdown(raw)) out.set(k, v);
    }
  }
  return out;
}

/** 검증 대상(allowlist 제외) supported op 들을 (resource, op) 로 평탄화. */
function* opsForDriftCheck(): Generator<{
  resource: Cafe24Resource;
  op: Cafe24OperationMetadata;
}> {
  for (const resource of CAFE24_RESOURCES) {
    for (const op of CAFE24_OPERATIONS_BY_RESOURCE[resource] ?? []) {
      if (KNOWN_DOCS_ABSENT.has(`${resource}/${op.id}`)) continue;
      yield { resource, op };
    }
  }
}

describe('Cafe24 metadata ↔ field-level catalog (docs) drift guard — G-3m', () => {
  let docsOps: Map<string, DocsOp>;

  beforeAll(() => {
    docsOps = loadDocsOperations();
  });

  it('parses the field-level catalog without regression (fail-loud, not silent-empty)', () => {
    // sanity floor: 카탈로그는 2026-06-03 기준 ~513 op. 파싱이 깨지면 맵이 작아지므로
    // 하한선을 두어 "조용히 비어 green" 을 차단한다. (정상치 513 의 ~88%)
    expect(docsOps.size).toBeGreaterThan(450);
  });

  it('scope is parsed for the vast majority of operations (scope 정규식 퇴행 검출)', () => {
    // scope 검증(아래)은 null scope 를 건너뛴다 — 파싱이 깨져 전부 null 이 되면
    // scope 가드가 무력화된다. null 비율 상한으로 그 상황을 fail-loud 처리.
    const total = docsOps.size;
    const nullScope = Array.from(docsOps.values()).filter(
      (v) => v.scope === null,
    ).length;
    expect(nullScope / total).toBeLessThan(0.2);
  });

  it('KNOWN_DOCS_ABSENT allowlist 크기 고정 (무분별 추가로 가드 우회 방지)', () => {
    // 항목 추가/삭제 시 본 수치와 plan G-2/G-3l 을 함께 갱신할 것.
    expect(KNOWN_DOCS_ABSENT.size).toBe(0);
  });

  it('every supported metadata operation matches a docs operation by method+path', () => {
    const drift: string[] = [];
    for (const { resource, op } of opsForDriftCheck()) {
      const key = `${op.method} ${normPath(op.path)}`;
      if (!docsOps.has(key)) {
        drift.push(
          `${resource}/${op.id}: ${key} — 공식 docs 카탈로그에 없음 (path/method 드리프트). ` +
            `docs 가 맞다면 metadata 정정, 운영상 의도된 docs 부재면 KNOWN_DOCS_ABSENT 에 추가(plan G-2 근거).`,
        );
      }
    }
    if (drift.length > 0) {
      throw new Error(
        `metadata 가 공식 docs 와 어긋나는 operation ${drift.length}건:\n` +
          drift.join('\n'),
      );
    }
  });

  it('matched operations agree on scope (read/write) with docs', () => {
    // path 가 일치하는 op 에 한해 scope 를 비교한다 — path 불일치는 위 테스트에서 잡힌다.
    const mismatch: string[] = [];
    for (const { resource, op } of opsForDriftCheck()) {
      const doc = docsOps.get(`${op.method} ${normPath(op.path)}`);
      if (doc && doc.scope && doc.scope !== op.scopeType) {
        mismatch.push(
          `${resource}/${op.id}: scope metadata='${op.scopeType}' vs docs='${doc.scope}' (${op.method} ${op.path})`,
        );
      }
    }
    if (mismatch.length > 0) {
      throw new Error(
        `scope 불일치 ${mismatch.length}건:\n${mismatch.join('\n')}`,
      );
    }
  });
});

describe('normPath', () => {
  it.each([
    ['/api/v2/admin/orders/benefits', 'orders/benefits'],
    ['orders/{order_id}/coupons', 'orders/{}/coupons'],
    ['themes/{skin_no}/pages/{page_path}', 'themes/{}/pages/{}'],
    ['/carriers', 'carriers'],
    ['customers/{member_id}/wishlist/count', 'customers/{}/wishlist/count'],
  ])('normalizes %s → %s', (input, expected) => {
    expect(normPath(input)).toBe(expected);
  });
});
