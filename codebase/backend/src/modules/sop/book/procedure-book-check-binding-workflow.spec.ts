import type { ToolFixture } from './__test-utils__/binding-example-tools';
import type { BindingOperationLookup } from './procedure-book-binding-operations';
import { checkProcedureBookBindings } from './procedure-book-check-bindings';
import { normalizeProcedureBookDefinition } from './procedure-book-definition';

/**
 * 워크플로우 바인딩의 승인 검사. 근거: NERV `CLE-SOP-BOOK-CHECK` 「워크플로우」. 이름표에 고른 워크플로우는 노드 설정에만 있어서
 * 절차집만 보고 알 수 있는 것을 본다.
 */

/** 배송지를 바꿀 수 있는 주문인지 묻는 조회 계약. NERV `CLE-SOP-TOOL-SERVICE-WF` 「조립 예시」다. */
function lookupTool(): ToolFixture {
  return {
    id: 'address.check',
    type: 'read',
    access: 'owner',
    owner: { class: '주문', via: 'member_id' },
    input: { 주문번호: { kind: 'string' } },
    output: { 가능: { kind: 'boolean' } },
    binding: {
      service: 'workflow',
      operation: '배송지 변경 가능 확인',
      params: { orderId: '$input.주문번호', memberId: '$principal.userId' },
      responseExample: { ok: true, memberId: 'm1' },
      output: { 가능: 'ok' },
      owner: { path: 'memberId' },
    },
  };
}

/** 교환을 접수하는 쓰기 계약 */
function openTool(): ToolFixture {
  return {
    id: 'exchange.open',
    type: 'create',
    access: 'owner',
    owner: { class: '주문', via: 'member_id' },
    input: { 주문번호: { kind: 'string' }, 수량: { kind: 'number' } },
    output: { 접수번호: { kind: 'string' } },
    binding: {
      service: 'workflow',
      operation: '교환 접수',
      params: { orderId: '$input.주문번호', count: '$input.수량' },
      responseExample: { ticket: 'T-1' },
      output: { 접수번호: 'ticket' },
      owner: {
        check: 'address.check',
        params: { 주문번호: '$input.주문번호' },
      },
    },
  };
}

/** 워크플로우 바인딩은 operation 메타데이터를 묻지 않는다. */
const operations: BindingOperationLookup = {
  describe: () => {
    throw new Error('메타데이터를 묻지 않아야 한다');
  },
};

type WorkflowBinding = Extract<
  NonNullable<ToolFixture['binding']>,
  { service: 'workflow' }
>;

/** 두 계약을 고쳐서 검사하고 발견의 코드 · 계약 · 자리를 돌려준다. */
function check(
  mutate: (lookup: ToolFixture, open: ToolFixture) => void = () => {},
) {
  const tools = [lookupTool(), openTool()];
  mutate(tools[0], tools[1]);
  const parsed = normalizeProcedureBookDefinition({ formatVersion: 1, tools });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  return checkProcedureBookBindings(parsed.definition, operations).issues.map(
    ({ code, target, path }) => [code, target, path],
  );
}

const bindingOf = (tool: ToolFixture) => tool.binding as WorkflowBinding;

/** 조회 계약에 늘 붙는 경고 */
const READ_WARNING = [
  'binding-workflow-read-unverified',
  'address.check',
  'binding.operation',
];

describe('워크플로우 바인딩 검사', () => {
  it('조회 계약과 쓰기 계약에 모두 쓰고 조회 계약에는 경고만 낸다', () => {
    expect(check()).toEqual([READ_WARNING]);
  });

  it('파라미터의 값 식을 잎마다 본다', () => {
    const issues = check((_, open) => {
      bindingOf(open).params = {
        orderId: '$bad',
        items: [{ count: '$input.없는입력' }],
      };
    });
    expect(issues).toEqual([
      READ_WARNING,
      ['binding-bad-expression', 'exchange.open', 'binding.params.orderId'],
      [
        'binding-unknown-input',
        'exchange.open',
        'binding.params.items[0].count',
      ],
    ]);
  });

  it.each([
    [
      'output',
      (lookup: ToolFixture) => {
        lookup.access = 'public';
        delete lookup.owner;
        delete bindingOf(lookup).owner;
      },
    ],
    [
      'rows',
      (lookup: ToolFixture) => {
        lookup.output = {};
        lookup.rows = { 이름: { kind: 'string' } };
        delete bindingOf(lookup).output;
        bindingOf(lookup).rows = { path: 'items', fields: { 이름: 'name' } };
      },
    ],
    [
      'owner.path',
      (lookup: ToolFixture) => {
        lookup.output = {};
        delete bindingOf(lookup).output;
      },
    ],
  ])('%s 가 있으면 응답 예시가 있어야 한다', (_, arrange) => {
    const issues = check((lookup, open) => {
      delete open.owner;
      open.access = 'public';
      delete bindingOf(open).owner;
      arrange(lookup);
      delete bindingOf(lookup).responseExample;
    });
    expect(issues).toEqual([
      READ_WARNING,
      ['binding-http-no-example', 'address.check', 'binding.responseExample'],
    ]);
  });

  it('응답에서 읽는 것이 없으면 예시가 없어도 되고 있어도 보지 않는다', () => {
    for (const responseExample of [undefined, '객체가 아니다']) {
      const issues = check((_, open) => {
        open.output = {};
        const binding = bindingOf(open);
        delete binding.output;
        delete binding.responseExample;
        if (responseExample) binding.responseExample = responseExample;
      });
      expect(issues).toEqual([READ_WARNING]);
    }
  });

  it('응답 경로를 예시에서 찾는다', () => {
    const issues = check((lookup, open) => {
      bindingOf(lookup).output = { 가능: 'result.ok' };
      bindingOf(lookup).owner = { path: 'member' };
      // 빈 경로는 최종 출력 전체라 늘 있다.
      bindingOf(open).output = { 접수번호: '' };
    });
    expect(issues).toEqual([
      READ_WARNING,
      ['binding-path-not-in-example', 'address.check', 'binding.output.가능'],
      ['binding-path-not-in-example', 'address.check', 'binding.owner.path'],
    ]);
  });

  it('출력 매핑과 소유자 확인은 다른 바인딩과 같다', () => {
    const issues = check((lookup, open) => {
      delete bindingOf(lookup).owner;
      bindingOf(lookup).output = { 없는출력: 'ok' };
      bindingOf(open).owner = { path: 'ticket' };
    });
    expect(issues).toEqual(
      expect.arrayContaining([
        ['binding-output-unmapped', 'address.check', 'binding.output'],
        ['binding-output-unknown', 'address.check', 'binding.output.없는출력'],
        ['binding-owner-missing', 'address.check', 'binding.owner'],
        ['binding-owner-path-on-write', 'exchange.open', 'binding.owner'],
      ]),
    );
    expect(issues).toHaveLength(5);
  });
});
