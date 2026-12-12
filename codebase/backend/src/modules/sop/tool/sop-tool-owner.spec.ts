import type { ProcedureBookBinding, ProcedureBookTool } from '../book';
import { args, makeTool } from './__test-utils__/tool-fixtures';
import {
  effectivePrincipal,
  CAFE24_CLAIM_CREATE_OPERATIONS,
  findBindingConflict,
  findServiceConflict,
  ownerCheckArgs,
  ownerMatchesAt,
  ownerResultForRows,
  ownerValueMatches,
  principalRoles,
} from './sop-tool-owner';
import { SopBindingInvalidError } from './value-expression';

const httpGet = {
  service: 'http',
  method: 'GET',
  path: '/orders/{id}',
  params: { path: { id: '$input.orderId' } },
  output: {},
};

const lookup = makeTool({
  id: 'orders.get',
  access: 'owner',
  input: { orderId: { kind: 'string' } },
  binding: { ...httpGet, owner: { path: 'customerId' } },
} as Partial<ProcedureBookTool>);

function writeTool(owner: unknown, access: 'owner' | 'public' = 'owner') {
  return makeTool({
    id: 'orders.createReturn',
    type: 'create',
    access,
    input: { orderId: { kind: 'string' } },
    binding: { ...httpGet, method: 'POST', owner },
  } as Partial<ProcedureBookTool>);
}

describe('ownerValueMatches', () => {
  it.each([
    ['the same string', 'kim01', 'kim01', true],
    ['a string with other case', 'Kim01', 'kim01', false],
    ['a string with surrounding spaces', ' kim01 ', 'kim01', false],
    ['a string without the leading zero', '42', '042', false],
    ['an integer as its decimal text', 1001, '1001', true],
    ['an integer against a zero-padded id', 42, '042', false],
    ['a fraction', 1.5, '1.5', false],
    ['an unsafe integer', 2 ** 60, String(2 ** 60), false],
    ['a boolean', true, 'true', false],
    ['null', null, 'null', false],
    ['an empty string', '', '', false],
    ['an object', { id: 'kim01' }, 'kim01', false],
    ['an array', ['kim01'], 'kim01', false],
  ])('%s', (_label, value, userId, expected) => {
    expect(ownerValueMatches(value, userId)).toBe(expected);
  });

  it('does not normalise unicode', () => {
    // 같은 글자로 보이는 NFC 와 NFD 는 다른 회원 ID 다.
    expect(ownerValueMatches('café', 'café')).toBe(false);
  });
});

describe('ownerMatchesAt', () => {
  it('reads the owner path from the root it is given', () => {
    expect(
      ownerMatchesAt({ order: { member: 'm-1' } }, 'order.member', 'm-1'),
    ).toBe(true);
    expect(
      ownerMatchesAt({ order: { member: 'm-2' } }, 'order.member', 'm-1'),
    ).toBe(false);
  });

  it('treats a broken path as a mismatch', () => {
    expect(ownerMatchesAt({ order: null }, 'order.member', 'm-1')).toBe(false);
    expect(ownerMatchesAt('text', 'order.member', 'm-1')).toBe(false);
  });

  it('never matches without a principal', () => {
    expect(ownerMatchesAt({ member: 'm-1' }, 'member', null)).toBe(false);
  });
});

describe('effectivePrincipal and principalRoles', () => {
  it('treats an empty user id as no principal', () => {
    expect(effectivePrincipal({ userId: '', source: null })).toBeNull();
    expect(effectivePrincipal(null)).toBeNull();
    const principal = { userId: 'm-1', source: null };
    expect(effectivePrincipal(principal)).toBe(principal);
  });

  it('gives every principal the customer role and nobody else a role', () => {
    expect(principalRoles({ userId: 'm-1', source: null })).toEqual([
      'customer',
    ]);
    expect(principalRoles(null)).toEqual([]);
  });
});

describe('findBindingConflict', () => {
  const conflictOf = (tool: ProcedureBookTool, tools = [lookup, tool]) =>
    findBindingConflict(tool, tool.binding!, tools);

  it('accepts an owner contract checked by owner.path', () => {
    expect(conflictOf(lookup)).toBeNull();
  });

  it('accepts a write checked by owner.check against a read with owner.path', () => {
    const tool = writeTool({
      check: 'orders.get',
      params: { orderId: '$input.orderId' },
    });
    expect(conflictOf(tool)).toBeNull();
  });

  it('refuses an owner contract without owner', () => {
    const tool = makeTool({
      ...lookup,
      binding: { ...httpGet },
    } as Partial<ProcedureBookTool>);
    expect(conflictOf(tool)).toBe('owner-missing');
  });

  it('refuses an owner with neither or both of path and check', () => {
    expect(conflictOf(writeTool({}))).toBe('owner-invalid');
    expect(
      conflictOf(writeTool({ path: 'customerId', check: 'orders.get' })),
    ).toBe('owner-invalid');
  });

  it('refuses owner.path on an owner write', () => {
    expect(conflictOf(writeTool({ path: 'customerId' }))).toBe(
      'owner-path-on-write',
    );
  });

  it('refuses owner.path on a write even when the contract is not an owner contract', () => {
    // 응답 뒤 대조는 쓰기가 이미 처리된 뒤다. 실패 기록은 not_executed 라 같은 실행 키로 다시 보내게 된다.
    expect(conflictOf(writeTool({ path: 'customerId' }, 'public'))).toBe(
      'owner-path-on-write',
    );
  });

  it.each([
    ['a missing contract', { check: 'nope' }, [lookup]],
    ['the contract itself', { check: 'orders.createReturn' }, [lookup]],
    [
      'a write contract',
      { check: 'other.write' },
      [
        makeTool({
          id: 'other.write',
          type: 'update',
          binding: { ...httpGet, owner: { path: 'x' } },
        } as Partial<ProcedureBookTool>),
      ],
    ],
    [
      'a read without owner.path',
      { check: 'plain.read' },
      [
        makeTool({
          id: 'plain.read',
          binding: { ...httpGet },
        } as Partial<ProcedureBookTool>),
      ],
    ],
    [
      'a read that checks with owner.check itself',
      { check: 'nested.read' },
      [
        makeTool({
          id: 'nested.read',
          binding: { ...httpGet, owner: { check: 'orders.get' } },
        } as Partial<ProcedureBookTool>),
      ],
    ],
    [
      'a guides contract',
      { check: 'faq' },
      [makeTool({ id: 'faq', returns: 'guides' })],
    ],
  ])('refuses owner.check against %s', (_label, owner, others) => {
    const tool = writeTool(owner);
    expect(findBindingConflict(tool, tool.binding!, [...others, tool])).toBe(
      'owner-check-invalid',
    );
  });
});

describe('ownerCheckArgs', () => {
  const main = makeTool({
    id: 'orders.createReturn',
    input: {
      orderId: { kind: 'string' },
      note: { kind: 'string', optional: true },
    },
  });

  it('carries $input arguments with their own source', () => {
    const resolved = ownerCheckArgs(
      { orderId: '$input.orderId' },
      main,
      args({ orderId: 'A-1' }, 'previous-output'),
      'm-1',
    );
    expect(resolved.args).toEqual({
      orderId: { value: 'A-1', source: 'previous-output' },
    });
    expect([...resolved.trusted]).toEqual([]);
  });

  it('marks principal and literal arguments as exempt from the source check', () => {
    const resolved = ownerCheckArgs(
      { member: '$principal.userId', channel: 'sop', escaped: '$$5', count: 2 },
      main,
      {},
      'm-1',
    );
    expect(resolved.args).toEqual({
      member: { value: 'm-1', source: 'default' },
      channel: { value: 'sop', source: 'default' },
      escaped: { value: '$5', source: 'default' },
      count: { value: 2, source: 'default' },
    });
    expect([...resolved.trusted].sort()).toEqual([
      'channel',
      'count',
      'escaped',
      'member',
    ]);
  });

  it('leaves out an $input argument the caller did not give', () => {
    const resolved = ownerCheckArgs({ note: '$input.note' }, main, {}, 'm-1');
    expect(resolved.args).toEqual({});
  });

  it('refuses an $input field the main contract does not have', () => {
    expect(() =>
      ownerCheckArgs({ x: '$input.other' }, main, {}, 'm-1'),
    ).toThrow(SopBindingInvalidError);
  });

  it('refuses an unknown expression and a principal expression without principal', () => {
    expect(() => ownerCheckArgs({ x: '$session.id' }, main, {}, 'm-1')).toThrow(
      SopBindingInvalidError,
    );
    expect(() =>
      ownerCheckArgs({ x: '$principal.userId' }, main, {}, null),
    ).toThrow(SopBindingInvalidError);
  });
});

describe('ownerResultForRows', () => {
  it('뺀 행이 있으면 남은 행 수와 무관하게 mismatched 다', () => {
    expect(ownerResultForRows(1, 0)).toBe('mismatched');
    expect(ownerResultForRows(2, 3)).toBe('mismatched');
  });

  it('뺀 행이 없고 남은 행이 있으면 matched 다', () => {
    expect(ownerResultForRows(0, 2)).toBe('matched');
  });

  it('견준 행이 없으면 null 이다', () => {
    expect(ownerResultForRows(0, 0)).toBeNull();
  });
});

describe('findServiceConflict', () => {
  const makeshopRead = {
    service: 'makeshop',
    operation: 'get-product',
    params: { uids: ['$input.productId'] },
  } as ProcedureBookBinding;
  const cafe24Read = {
    service: 'cafe24',
    operation: 'product_get',
    params: { product_no: '$input.productId' },
  } as ProcedureBookBinding;
  const readTool = makeTool({ input: { productId: { kind: 'string' } } });

  it('HTTP 바인딩에는 서비스 줄이 없다', () => {
    expect(
      findServiceConflict(
        makeTool({ type: 'create', access: 'owner' }),
        httpGet as ProcedureBookBinding,
        true,
      ),
    ).toBeNull();
  });

  it('소유자 확인이 없는 읽기 계약의 읽기 operation 은 통과한다', () => {
    expect(findServiceConflict(readTool, makeshopRead, false)).toBeNull();
    expect(findServiceConflict(readTool, cafe24Read, false)).toBeNull();
  });

  it.each([
    ['access: owner', makeTool({ access: 'owner' }), makeshopRead],
    ['owner.path', readTool, { ...makeshopRead, owner: { path: 'member_id' } }],
    [
      '$principal.userId 를 쓰는 입력',
      readTool,
      { ...makeshopRead, params: { userids: ['$principal.userId'] } },
    ],
  ])('MakeShop 바인딩의 %s 는 makeshop-owner 다', (_label, tool, binding) => {
    expect(
      findServiceConflict(tool, binding as ProcedureBookBinding, false),
    ).toBe('makeshop-owner');
  });

  it('MakeShop 바인딩의 쓰기 계약과 쓰기 operation 은 makeshop-write 다', () => {
    expect(
      findServiceConflict(makeTool({ type: 'update' }), makeshopRead, false),
    ).toBe('makeshop-write');
    expect(findServiceConflict(readTool, makeshopRead, true)).toBe(
      'makeshop-write',
    );
  });

  it.each([
    ['access: owner', makeTool({ access: 'owner' }), cafe24Read],
    ['owner.check', readTool, { ...cafe24Read, owner: { check: 'x' } }],
    [
      '$principal.userId',
      readTool,
      { ...cafe24Read, params: { member_id: '$principal.userId' } },
    ],
  ])(
    'Cafe24 바인딩의 %s 는 출처 확인이 붙을 때까지 막는다',
    (_label, tool, binding) => {
      expect(
        findServiceConflict(tool, binding as ProcedureBookBinding, false),
      ).toBe('cafe24-owner-closed');
    },
  );

  // REQ-SOPTOOL-046 — Cafe24 쓰기는 429 재전송을 끄고 보내므로 연다. 실행기가 주 호출에 `rateLimitRetry: 'off'` 를 넘긴다.
  it('소유자 확인이 없는 Cafe24 쓰기 계약과 쓰기 operation 은 통과한다', () => {
    const write = {
      service: 'cafe24',
      operation: 'product_update',
    } as ProcedureBookBinding;
    expect(
      findServiceConflict(makeTool({ type: 'update' }), write, true),
    ).toBeNull();
    expect(findServiceConflict(readTool, write, true)).toBeNull();
    expect(
      findServiceConflict(makeTool({ type: 'create' }), cafe24Read, false),
    ).toBeNull();
  });

  it('Cafe24 쓰기 계약이어도 소유자 경로는 계속 막는다', () => {
    expect(
      findServiceConflict(
        makeTool({ type: 'create', access: 'owner' }),
        {
          service: 'cafe24',
          operation: 'order_memos_create',
        } as ProcedureBookBinding,
        true,
      ),
    ).toBe('cafe24-owner-closed');
  });

  it.each([...CAFE24_CLAIM_CREATE_OPERATIONS])(
    'Cafe24 클레임 생성 operation %s 는 쓰기와 따로 막는다',
    (operation) => {
      expect(
        findServiceConflict(
          makeTool({ type: 'create' }),
          { service: 'cafe24', operation } as ProcedureBookBinding,
          true,
        ),
      ).toBe('cafe24-claim-create-closed');
    },
  );

  it('클레임 생성 operation 은 여섯이다', () => {
    expect(CAFE24_CLAIM_CREATE_OPERATIONS.size).toBe(6);
  });
});
