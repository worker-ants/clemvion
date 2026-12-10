import type { ProcedureBookBinding } from '../book';
import { args, makeTool } from './__test-utils__/tool-fixtures';
import {
  checkToolInput,
  mapToolOutput,
  mockToolOutput,
  referenceFieldNames,
} from './field-spec';

const tool = makeTool({
  input: {
    orderId: { kind: 'string' },
    qty: { kind: 'number', optional: true },
    reason: { kind: 'enum', values: ['broken', 'changed_mind'] },
    pickup: { kind: 'boolean', optional: true },
  },
});

describe('checkToolInput', () => {
  const refs = new Set(['orderId']);

  it('passes matching input and drops absent optional fields', () => {
    expect(
      checkToolInput(
        tool,
        args({ orderId: 'A-1', reason: 'broken', qty: null, pickup: '' }),
        refs,
      ),
    ).toEqual({ ok: true, input: { orderId: 'A-1', reason: 'broken' } });
  });

  it.each([
    [{ reason: 'broken' }, 'orderId', 'missing'],
    [{ orderId: '', reason: 'broken' }, 'orderId', 'missing'],
    [{ orderId: 3, reason: 'broken' }, 'orderId', 'kind'],
    [{ orderId: 'A-1', reason: 'other' }, 'reason', 'kind'],
    [{ orderId: 'A-1', reason: 'broken', qty: Number.NaN }, 'qty', 'kind'],
    [{ orderId: 'A-1', reason: 'broken', qty: '2' }, 'qty', 'kind'],
    [{ orderId: 'A-1', reason: 'broken', pickup: 'yes' }, 'pickup', 'kind'],
    [{ orderId: { $ne: 1 }, reason: 'broken' }, 'orderId', 'kind'],
  ])('rejects %p at %s (%s)', (values, field, reason) => {
    expect(checkToolInput(tool, args(values), refs)).toEqual({
      ok: false,
      field,
      reason,
    });
  });

  it('requires a reference field to come from user, api or previous-output', () => {
    for (const source of ['user', 'api', 'previous-output'] as const) {
      expect(
        checkToolInput(
          tool,
          args({ orderId: 'A-1', reason: 'broken' }, source),
          refs,
        ).ok,
      ).toBe(true);
    }
    for (const source of [
      'user-classified',
      'llm-composed',
      'default',
    ] as const) {
      expect(
        checkToolInput(
          tool,
          args({ orderId: 'A-1', reason: 'broken' }, source),
          refs,
        ),
      ).toEqual({ ok: false, field: 'orderId', reason: 'source' });
    }
  });

  it('ignores arguments the contract does not declare', () => {
    expect(
      checkToolInput(
        tool,
        args({ orderId: 'A-1', reason: 'broken', extra: 'x' }),
        refs,
      ),
    ).toEqual({ ok: true, input: { orderId: 'A-1', reason: 'broken' } });
  });
});

describe('referenceFieldNames', () => {
  it('collects class identifiers', () => {
    expect(
      referenceFieldNames({
        classes: [{ identifier: 'orderId' }, {}, { identifier: 'productNo' }],
      }),
    ).toEqual(new Set(['orderId', 'productNo']));
    expect(referenceFieldNames(undefined)).toEqual(new Set());
  });
});

describe('mapToolOutput', () => {
  const listTool = makeTool({
    output: {
      status: { kind: 'enum', values: ['paid', 'shipped'] },
      total: { kind: 'number' },
      memo: { kind: 'text', optional: true },
    },
    rows: { sku: { kind: 'string' }, qty: { kind: 'number', optional: true } },
  });
  const binding = {
    service: 'http',
    method: 'GET',
    path: '/orders/{id}',
    output: {
      status: 'order.status',
      total: 'order.total',
      memo: 'order.memo',
    },
    rows: { path: 'order.items', fields: { sku: 'sku', qty: 'qty' } },
  } as ProcedureBookBinding;

  it('copies only mapped fields and builds rows', () => {
    expect(
      mapToolOutput(listTool, binding, {
        order: {
          status: 'paid',
          total: 1000,
          secret: 'not copied',
          items: [{ sku: 'S1', qty: 2, price: 9 }, { sku: 'S2' }],
        },
      }),
    ).toEqual({
      ok: true,
      output: {
        status: 'paid',
        total: 1000,
        rows: [{ sku: 'S1', qty: 2 }, { sku: 'S2' }],
      },
      droppedRows: 0,
    });
  });

  it('keeps an empty list', () => {
    expect(
      mapToolOutput(listTool, binding, {
        order: { status: 'paid', total: 1, items: [] },
      }),
    ).toEqual({
      ok: true,
      output: { status: 'paid', total: 1, rows: [] },
      droppedRows: 0,
    });
  });

  it('drops rows the filter refuses before mapping them', () => {
    const owned = (item: unknown) =>
      (item as { member?: unknown }).member === 'm-1';
    expect(
      mapToolOutput(
        listTool,
        binding,
        {
          order: {
            status: 'paid',
            total: 1,
            // 남의 행은 규격에 맞지 않아도 빼므로 output_mismatch 가 되지 않는다.
            items: [
              { sku: 'S1', member: 'm-1' },
              { qty: 'bad', member: 'm-2' },
              { sku: 'S3', member: 'm-1' },
            ],
          },
        },
        owned,
      ),
    ).toEqual({
      ok: true,
      output: {
        status: 'paid',
        total: 1,
        rows: [{ sku: 'S1' }, { sku: 'S3' }],
      },
      droppedRows: 1,
    });
  });

  it('still fails a kept row that does not match the row spec', () => {
    expect(
      mapToolOutput(
        listTool,
        binding,
        { order: { status: 'paid', total: 1, items: [{ qty: 1 }] } },
        () => true,
      ),
    ).toEqual({ ok: false, field: 'rows.sku', reason: 'missing' });
  });

  it.each([
    [{ order: { total: 1, items: [] } }, 'status', 'missing'],
    [{ order: { status: 'paid', total: '1', items: [] } }, 'total', 'kind'],
    [{ order: { status: 'lost', total: 1, items: [] } }, 'status', 'kind'],
    [
      { order: { status: 'paid', total: 1, memo: { a: 1 }, items: [] } },
      'memo',
      'kind',
    ],
    [{ order: { status: 'paid', total: 1 } }, 'rows', 'rows_not_array'],
    [
      { order: { status: 'paid', total: 1, items: {} } },
      'rows',
      'rows_not_array',
    ],
    [
      {
        order: { status: 'paid', total: 1, items: [{ sku: 'S1' }, { qty: 1 }] },
      },
      'rows.sku',
      'missing',
    ],
  ])('fails %p at %s (%s)', (body, field, reason) => {
    expect(mapToolOutput(listTool, binding, body)).toEqual({
      ok: false,
      field,
      reason,
    });
  });

  it('fails a required field that the binding does not map', () => {
    const t = makeTool({ output: { name: { kind: 'string' } } });
    expect(
      mapToolOutput(
        t,
        { ...binding, output: {}, rows: undefined } as ProcedureBookBinding,
        {
          name: 'x',
        },
      ),
    ).toEqual({ ok: false, field: 'name', reason: 'missing' });
  });
});

describe('mockToolOutput', () => {
  it('fills required fields by kind and adds empty rows for lists', () => {
    expect(
      mockToolOutput(
        makeTool({
          output: {
            name: { kind: 'string' },
            total: { kind: 'number' },
            paid: { kind: 'boolean' },
            status: { kind: 'enum', values: ['received', 'done'] },
            memo: { kind: 'text', optional: true },
          },
          rows: { sku: { kind: 'string' } },
        }),
      ),
    ).toEqual({
      name: 'dry-run',
      total: 0,
      paid: false,
      status: 'received',
      rows: [],
    });
  });
});
