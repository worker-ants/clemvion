import {
  buildCafe24Extras,
  toPublicSupportedOperation,
} from './public-meta.js';
import {
  CAFE24_OPERATIONS_BY_RESOURCE,
  CAFE24_RESOURCES,
  findCafe24Operation,
} from './index.js';
import { CAFE24_PLANNED_BY_RESOURCE } from './planned.js';
import { CAFE24_RESPONSE_FIELDS } from './response-fields.generated.js';
import { IntegrationOps } from '../../_ops/integration-ops.js';

const READ = { effect: 'read' } as const;

/**
 * Frontend payload shape tests — `extras` shipped through
 * `GET /nodes/definitions` must:
 *   1. include every supported operation (typed projection of metadata),
 *   2. drop `method` / `path` (no URL structure leak),
 *   3. include every planned operation as `{ status: 'planned', id, label, paginated }`,
 *   4. mark each field's `required` based on `requiredFields`.
 */

describe('toPublicSupportedOperation', () => {
  it('strips method and path from the public projection', () => {
    const meta = findCafe24Operation('product', 'product_list')!;
    const pub = toPublicSupportedOperation(meta, 'product', READ);
    expect((pub as unknown as Record<string, unknown>).method).toBeUndefined();
    expect((pub as unknown as Record<string, unknown>).path).toBeUndefined();
  });

  it('preserves id, scope, paginated, description, and emits labelKey', () => {
    const meta = findCafe24Operation('product', 'product_list')!;
    const pub = toPublicSupportedOperation(meta, 'product', READ);
    expect(pub.status).toBe('supported');
    expect(pub.id).toBe('product_list');
    // INT-US-05 + spec/conventions/cafe24-api-metadata.md §7.5 — `label` is gone,
    // `labelKey` carries `cafe24.<resource>.<id>` for frontend dict lookup.
    expect(pub.labelKey).toBe('cafe24.product.product_list');
    expect((pub as unknown as Record<string, unknown>).label).toBeUndefined();
    expect(pub.scope).toBe(meta.scopeType);
    expect(pub.paginated).toBe(true);
    expect(pub.description).toBe(meta.description);
  });

  it('marks each field with the correct `required` flag', () => {
    const meta = findCafe24Operation('product', 'product_list')!;
    const pub = toPublicSupportedOperation(meta, 'product', READ);
    const shopNo = pub.fields.find((f) => f.name === 'shop_no');
    // G-1-P: docs filter param is `category` (not the old non-functional
    // `category_no` alias); it is an optional filter.
    const category = pub.fields.find((f) => f.name === 'category');
    expect(shopNo?.required).toBe(true); // requiredFields = ['shop_no']
    expect(category?.required).toBe(false);
  });

  it('forwards field.location so the UI can group path / query / body', () => {
    const meta = findCafe24Operation('product', 'product_get')!;
    const pub = toPublicSupportedOperation(meta, 'product', READ);
    const productNo = pub.fields.find((f) => f.name === 'product_no');
    expect(productNo?.location).toBe('path');
  });

  it('preserves enum and default when present', () => {
    const meta = findCafe24Operation('product', 'product_list')!;
    const pub = toPublicSupportedOperation(meta, 'product', READ);
    const display = pub.fields.find((f) => f.name === 'display');
    expect(display?.type).toBe('enum');
    expect(display?.enum).toEqual(['T', 'F']);
    const shopNo = pub.fields.find((f) => f.name === 'shop_no');
    expect(shopNo?.default).toBe(1);
  });

  it('paginated defaults to false when metadata omits the flag', () => {
    const meta = findCafe24Operation('product', 'product_get')!;
    const pub = toPublicSupportedOperation(meta, 'product', READ);
    expect(pub.paginated).toBe(false);
  });
});

describe('toPublicSupportedOperation — effect · responseFields', () => {
  it('effect 는 describe 값을 싣는다. scope 와 달라도 그대로 둔다', () => {
    const meta = findCafe24Operation('product', 'product_get')!;
    expect(meta.scopeType).toBe('read');
    const pub = toPublicSupportedOperation(meta, 'product', {
      effect: 'write',
    });
    expect(pub.effect).toBe('write');
    expect(pub.scope).toBe('read');
  });

  it('responseFields 는 있을 때만 싣는다', () => {
    const meta = findCafe24Operation('product', 'product_get')!;
    const fields = ['product', 'product.product_no'];
    expect(
      toPublicSupportedOperation(meta, 'product', {
        effect: 'read',
        responseFields: fields,
      }).responseFields,
    ).toBe(fields);
    expect(
      toPublicSupportedOperation(meta, 'product', READ),
    ).not.toHaveProperty('responseFields');
  });
});

describe('buildCafe24Extras', () => {
  const ops = new IntegrationOps();
  const extras = buildCafe24Extras((id) => ops.describe('cafe24', id));

  it('operation 마다 실행 층 describe 의 effect 와 생성 파일의 응답 필드를 싣는다', () => {
    for (const resource of CAFE24_RESOURCES) {
      for (const op of extras.operationsByResource[resource]) {
        expect(op.effect).toBe(ops.describe('cafe24', op.id)?.effect);
        const fields = CAFE24_RESPONSE_FIELDS[op.labelKey];
        if (fields) expect(op.responseFields).toBe(fields);
        else expect(op).not.toHaveProperty('responseFields');
      }
    }
    const productGet = extras.operationsByResource.product.find(
      (op) => op.id === 'product_get',
    );
    expect(productGet?.effect).toBe('read');
    expect(productGet?.responseFields).toContain('product.product_no');
    const productUpdate = extras.operationsByResource.product.find(
      (op) => op.id === 'product_update',
    );
    expect(productUpdate?.effect).toBe('write');
  });

  it('describe 가 모르는 operation 이 있으면 던진다', () => {
    const first = CAFE24_OPERATIONS_BY_RESOURCE.product[0].id;
    expect(() => buildCafe24Extras(() => null)).toThrow(
      /cafe24 operation '[a-z_]+' 을 실행 층 describe 가 찾지 못했다/,
    );
    // 일부 operation 만 null 이면 그 operation id 가 메시지에 들어간다.
    expect(() =>
      buildCafe24Extras((id) =>
        id === first ? null : ops.describe('cafe24', id),
      ),
    ).toThrow(`cafe24 operation '${first}' 을 실행 층 describe 가 찾지 못했다`);
  });

  it('has a key for every Cafe24Resource on both maps', () => {
    for (const resource of CAFE24_RESOURCES) {
      expect(extras.operationsByResource[resource]).toBeDefined();
      expect(extras.plannedByResource[resource]).toBeDefined();
    }
  });

  it('supported counts match CAFE24_OPERATIONS_BY_RESOURCE', () => {
    for (const resource of CAFE24_RESOURCES) {
      expect(extras.operationsByResource[resource].length).toBe(
        CAFE24_OPERATIONS_BY_RESOURCE[resource].length,
      );
    }
  });

  it('planned counts match CAFE24_PLANNED_BY_RESOURCE', () => {
    for (const resource of CAFE24_RESOURCES) {
      expect(extras.plannedByResource[resource].length).toBe(
        CAFE24_PLANNED_BY_RESOURCE[resource].length,
      );
    }
  });

  it('every supported operation has status=supported', () => {
    for (const resource of CAFE24_RESOURCES) {
      for (const op of extras.operationsByResource[resource]) {
        expect(op.status).toBe('supported');
      }
    }
  });

  it('every planned operation has status=planned', () => {
    for (const resource of CAFE24_RESOURCES) {
      for (const op of extras.plannedByResource[resource]) {
        expect(op.status).toBe('planned');
      }
    }
  });

  it('no operation object exposes `method` or `path` keys', () => {
    // Walk the parsed payload and assert no operation-like object carries
    // the internal HTTP dispatch keys. Substring search would false-match
    // since the convention catalog uses "path" inside English descriptions
    // (e.g. "path template").
    const round = JSON.parse(JSON.stringify(extras)) as {
      operationsByResource: Record<string, Array<Record<string, unknown>>>;
      plannedByResource: Record<string, Array<Record<string, unknown>>>;
    };
    for (const ops of Object.values(round.operationsByResource)) {
      for (const op of ops) {
        expect(op).not.toHaveProperty('method');
        expect(op).not.toHaveProperty('path');
      }
    }
    for (const ops of Object.values(round.plannedByResource)) {
      for (const op of ops) {
        expect(op).not.toHaveProperty('method');
        expect(op).not.toHaveProperty('path');
      }
    }
  });

  it('result is JSON-serializable (no functions, no circular refs)', () => {
    expect(() => JSON.stringify(extras)).not.toThrow();
    const round = JSON.parse(JSON.stringify(extras));
    expect(round.operationsByResource.product.length).toBeGreaterThan(0);
  });
});
