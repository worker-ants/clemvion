import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildCafe24ResponseFields,
  collectResponseTables,
  normCatalogPath,
  parseResponseTables,
  renderResponseFieldsModule,
  type ResponseTables,
} from './generate-cafe24-response-fields';

/**
 * Cafe24 응답 필드 생성기의 파서 · 규칙 단위 테스트([CLE-C24-META] §9 「응답 필드」).
 * 실제 카탈로그와 생성 파일의 대조는 `cafe24/metadata/response-fields.spec.ts` 가 본다.
 */

const DOC = [
  '# 취소',
  '',
  '## 응답 속성 (Property list)',
  '',
  '| Parameter | 설명 |',
  '| --- | --- |',
  '| `ignored_property` | 응답 속성 표는 쓰지 않는다 |',
  '',
  '### `GET /api/v2/admin/cancellation/{claim_code}`',
  '',
  '#### 요청 파라미터 (Request)',
  '',
  '| Parameter | 필수 | 제약 | 기본값 | 설명 |',
  '| --- | --- | --- | --- | --- |',
  '| `claim_code` | ✓ |  |  | 취소번호 |',
  '',
  '#### 응답 (Response)',
  '',
  '> 대표 응답 샘플에 나타난 필드',
  '',
  '| Parameter | 제약 | 설명 |',
  '| --- | --- | --- |',
  '| `cancellation` |  | 취소상세 |',
  '| ↳ `order_id` |  | 주문번호 |',
  '| ↳ `refund_amounts` |  | 환불금액 |',
  '| ↳ ↳ `payment_method` |  |  |',
  '| ↳ ↳ `amount` |  |  |',
  '| ↳ `shipping_fee` |  | 배송비 |',
  '',
  '### `POST /api/v2/admin/cancellation`',
  '',
  '#### 요청 파라미터 (Request)',
  '',
  '| Parameter | 필수 | 제약 | 기본값 | 설명 |',
  '| --- | --- | --- | --- | --- |',
  '| `order_id` | ✓ |  |  | 주문번호 |',
  '',
  '### `DELETE /api/v2/admin/cancellation/{claim_code}`',
  '',
  '#### 응답 (Response)',
  '',
  '| Parameter | 제약 | 설명 |',
  '| --- | --- | --- |',
  '',
].join('\n');

describe('normCatalogPath', () => {
  it('접두와 앞 / 를 지우고 자리표시자 이름을 지운다', () => {
    expect(normCatalogPath('/api/v2/admin/orders/{order_id}/items')).toBe(
      'orders/{}/items',
    );
    expect(normCatalogPath('orders/{order_id}/items')).toBe('orders/{}/items');
  });
});

describe('parseResponseTables', () => {
  const tables = parseResponseTables(DOC);

  it('↳ 깊이대로 이름을 점으로 잇고 배열 첨자는 적지 않는다', () => {
    expect(tables.get('GET cancellation/{}')).toEqual([
      'cancellation',
      'cancellation.order_id',
      'cancellation.refund_amounts',
      'cancellation.refund_amounts.payment_method',
      'cancellation.refund_amounts.amount',
      'cancellation.shipping_fee',
    ]);
  });

  it('응답 표 머리가 없는 operation 은 null, 행 없는 표는 빈 배열이다', () => {
    expect(tables.get('POST cancellation')).toBeNull();
    expect(tables.get('DELETE cancellation/{}')).toEqual([]);
  });

  it('요청 표와 「응답 속성」 표의 행은 응답 필드로 세지 않는다', () => {
    const all = [...tables.values()].flatMap((v) => v ?? []);
    expect(all).not.toContain('claim_code');
    expect(all).not.toContain('order_id');
    expect(all).not.toContain('ignored_property');
  });

  it('부모 없이 깊어지는 행은 생성을 멈춘다', () => {
    const broken = DOC.replace(
      '| ↳ `order_id` |  | 주문번호 |',
      '| ↳ ↳ `order_id` |  | 주문번호 |',
    );
    expect(() => parseResponseTables(broken)).toThrow(/order_id/);
  });
});

describe('collectResponseTables', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cafe24-catalog-'));
    mkdirSync(join(dir, 'order'));
    writeFileSync(join(dir, 'order', 'cancellation.md'), DOC);
    // 리소스 색인은 폴더 밖이라 읽지 않는다.
    writeFileSync(join(dir, 'order.md'), DOC.replace('`order_id`', '`x`'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('리소스 폴더 아래 필드 문서만 읽는다', () => {
    const tables = collectResponseTables(dir);
    expect(tables.get('GET cancellation/{}')).toContain(
      'cancellation.order_id',
    );
  });

  it('같은 operation 이 두 문서에 다른 표로 나오면 생성을 멈춘다', () => {
    mkdirSync(join(dir, 'product'));
    writeFileSync(
      join(dir, 'product', 'copy.md'),
      DOC.replace('| ↳ `shipping_fee` |  | 배송비 |\n', ''),
    );
    expect(() => collectResponseTables(dir)).toThrow(
      /GET cancellation\/\{\}.*order\/cancellation\.md.*product\/copy\.md/,
    );
  });
});

describe('buildCafe24ResponseFields', () => {
  const op = (
    id: string,
    method: string,
    path: string,
    responseShape?: 'list' | 'single' | 'empty',
  ) => ({
    resource: 'order',
    operation: { id, method, path, responseShape },
  });

  it('카탈로그 키로 묶고 표가 있으면 표를 따른다(`responseShape: empty` 여도)', () => {
    const tables: ResponseTables = new Map([
      ['GET cancellation/{}', ['cancellation', 'cancellation.order_id']],
      ['PUT cancellation/{}', ['cancellation']],
    ]);
    const out = buildCafe24ResponseFields(tables, [
      op('cancellation_get', 'GET', 'cancellation/{claim_code}', 'single'),
      op('cancellation_update', 'PUT', 'cancellation/{claim_code}', 'empty'),
    ]);
    expect(out).toEqual({
      'cafe24.order.cancellation_get': [
        'cancellation',
        'cancellation.order_id',
      ],
      'cafe24.order.cancellation_update': ['cancellation'],
    });
  });

  it('표가 없으면 키가 없다. `responseShape: empty` 면 빈 배열이다', () => {
    const tables: ResponseTables = new Map([['POST cancellation', null]]);
    const out = buildCafe24ResponseFields(tables, [
      op('cancellation_create', 'POST', 'cancellation'),
      op('cancellation_delete', 'DELETE', 'cancellation/{claim_code}', 'empty'),
      op('cancellation_missing', 'GET', 'no/such/path', 'single'),
    ]);
    expect(out).toEqual({ 'cafe24.order.cancellation_delete': [] });
  });
});

describe('renderResponseFieldsModule', () => {
  it('export 선언과 JSON 본문을 가진 TS 모듈 문자열을 낸다', () => {
    const fields = { 'cafe24.order.order_get': ['order.order_id', 'order.x'] };
    const out = renderResponseFieldsModule(fields);
    const match = out.match(
      /export const CAFE24_RESPONSE_FIELDS: Readonly<Record<string, readonly string\[\]>> = (.*);\n/,
    );
    expect(match).not.toBeNull();
    expect(JSON.parse(match![1])).toEqual(fields);
    expect(out.startsWith('// 생성 파일.')).toBe(true);
    expect(out.endsWith('\n')).toBe(true);
  });
});
