import type { ProcedureBookGuide, ProcedureBookTool } from '../book';
import type { SopToolCall } from '../runner/sop-runner.ports';
import { SOP_SCENARIO_ERROR_CLASSES } from './sop-scenario-definition';
import type { SopScenarioToolValue } from './sop-scenario-definition';
import { SopScenarioStopError, SopScenarioTools } from './sop-scenario-tools';

function tool(overrides: Partial<ProcedureBookTool>): ProcedureBookTool {
  return {
    id: 'orders.get',
    type: 'read',
    access: 'public',
    requiredRoles: [],
    input: {},
    output: {},
    returns: 'data',
    ...overrides,
  } as ProcedureBookTool;
}

const guide = (id: string, roles: string[] = []): ProcedureBookGuide => ({
  id,
  title: `제목 ${id}`,
  body: `본문 ${id}`,
  acl: { roles },
});

const TOOLS: ProcedureBookTool[] = [
  tool({
    id: 'orders.get',
    output: {
      상태: { kind: 'string' },
      금액: { kind: 'number', optional: true },
    },
  }),
  tool({
    id: 'orders.list',
    output: { 합계: { kind: 'number', optional: true } },
    rows: { 번호: { kind: 'string' }, 메모: { kind: 'text', optional: true } },
  }),
  tool({ id: 'guides.search', returns: 'guides' }),
  tool({ id: 'kb.search', returns: 'guides', source: 'knowledge_base' }),
  tool({ id: 'orders.cancel', type: 'update' }),
];

function tools(
  values: Record<string, SopScenarioToolValue[]>,
  guides: ProcedureBookGuide[] = [],
): SopScenarioTools {
  return new SopScenarioTools(
    { tools: TOOLS, guides, ontology: { classes: [] } } as never,
    values,
  );
}

function call(
  contractId: string,
  overrides: Partial<SopToolCall> = {},
): SopToolCall {
  return {
    workspaceId: 'ws',
    bookVersionId: 'v1',
    contractId,
    args: {},
    principal: { userId: 'member-1', source: null },
    connections: {},
    workflows: {},
    knowledgeBase: null,
    dryRun: false,
    signal: new AbortController().signal,
    nodeExecutionId: 'ne',
    executionId: 'e',
    recursionDepth: 0,
    workflowId: 'wf',
    nodeId: 'n',
    ...overrides,
  };
}

const search = (overrides: Partial<SopToolCall> = {}) =>
  call('guides.search', {
    args: { query: { value: '반품', source: 'user' } },
    ...overrides,
  });

const output = (상태: string): SopScenarioToolValue => ({
  kind: 'output',
  output: { 상태 },
});

async function stopOf(
  promise: Promise<unknown>,
): Promise<SopScenarioStopError> {
  const [settled] = await Promise.allSettled([promise]);
  const reason: unknown =
    settled.status === 'rejected' ? settled.reason : undefined;
  expect(reason).toBeInstanceOf(SopScenarioStopError);
  return reason as SopScenarioStopError;
}

describe('시나리오의 도구 값', () => {
  it('n번째 호출에 n번째 값을 주고 모자라면 마지막 값을 되풀이한다', async () => {
    const port = tools({
      'orders.get': [output('준비'), output('배송')],
      'orders.cancel': [
        { kind: 'failure', errorClass: 'unavailable' },
        { kind: 'output', output: {} },
      ],
    });
    const statuses: unknown[] = [];
    for (let i = 0; i < 3; i += 1) {
      const result = await port.call(call('orders.get'));
      statuses.push(result.ok && result.output.상태);
    }
    expect(statuses).toEqual(['준비', '배송', '배송']);

    // 순서는 계약마다 따로 센다
    const actionKey = {
      executionId: 'e',
      nodeId: 'n',
      caseId: 'c1',
      pendingActionId: 'p1',
    };
    expect(await port.call(call('orders.cancel', { actionKey }))).toMatchObject(
      { ok: false, errorClass: 'unavailable', effect: 'update' },
    );
    expect(await port.call(call('orders.cancel', { actionKey }))).toMatchObject(
      { ok: true, output: {} },
    );
  });

  // 이 포트에는 워크플로우를 부를 길이 없다. 턴 맥락에 고른 워크플로우가 없어도 시나리오에 적은 값으로 답한다.
  it('워크플로우 바인딩도 적은 값을 돌려주고 값이 없으면 멈춘다', async () => {
    const binding = {
      service: 'workflow',
      operation: '교환 접수',
      params: {},
      output: { 접수번호: 'ticket' },
    } as const;
    const spec = { 접수번호: { kind: 'string' } } as const;
    const port = new SopScenarioTools(
      {
        tools: [
          tool({ id: 'exchange.open', type: 'create', binding, output: spec }),
          tool({ id: 'exchange.get', binding, output: spec }),
        ],
        guides: [],
        ontology: { classes: [] },
      } as never,
      {
        'exchange.open': [{ kind: 'output', output: { 접수번호: 'T-1' } }],
      },
    );
    const actionKey = {
      executionId: 'e',
      nodeId: 'n',
      caseId: 'c1',
      pendingActionId: 'p1',
    };
    expect(await port.call(call('exchange.open', { actionKey }))).toMatchObject(
      { ok: true, output: { 접수번호: 'T-1' } },
    );
    const stop = await stopOf(port.call(call('exchange.get')));
    expect(stop.reason).toBe('tool_value_missing');
  });

  it('실행기 판정에 걸린 호출은 도구 값을 쓰지 않는다', async () => {
    const port = tools({ 'orders.cancel': [{ kind: 'output', output: {} }] });
    expect(await port.call(call('orders.cancel'))).toMatchObject({
      ok: false,
      code: 'SOP_TOOL_CALL_INVALID',
    });
    expect(port.calls).toMatchObject([{ valueIndex: null }]);
  });

  it('값이 없는 계약은 다른 값으로 넘어가지 않고 멈춘다', async () => {
    const port = tools({});
    const stop = await stopOf(port.call(call('orders.get')));
    expect(stop).toMatchObject({
      reason: 'tool_value_missing',
      contractId: 'orders.get',
    });
    expect(port.calls).toMatchObject([
      { contractId: 'orders.get', result: 'stopped' },
    ]);
  });

  it('계약 이름이 객체의 기본 속성과 같아도 값이 없으면 멈춘다', async () => {
    const port = new SopScenarioTools(
      {
        tools: [tool({ id: 'constructor' })],
        guides: [],
        ontology: { classes: [] },
      } as never,
      {},
    );
    const stop = await stopOf(port.call(call('constructor')));
    expect(stop.reason).toBe('tool_value_missing');
  });

  it.each([
    ['필수 필드가 없다', { kind: 'output', output: {} }, '상태', 'missing'],
    [
      '필수 필드가 null 이다',
      { kind: 'output', output: { 상태: null } },
      '상태',
      'missing',
    ],
    [
      '종류가 다르다',
      { kind: 'output', output: { 상태: '준비', 금액: '1000' } },
      '금액',
      'kind',
    ],
    ['단건 계약에 행을 적었다', { kind: 'rows', rows: [] }, null, 'value_kind'],
    [
      '단건 계약에 안내 문서를 적었다',
      { kind: 'guides', guideIds: [] },
      null,
      'value_kind',
    ],
  ] as [string, SopScenarioToolValue, string | null, string][])(
    '계약과 맞지 않는 값에서 멈춘다: %s',
    async (_, value, field, problem) => {
      const stop = await stopOf(
        tools({ 'orders.get': [value] }).call(call('orders.get')),
      );
      expect(stop).toMatchObject({
        reason: 'tool_value_invalid',
        contractId: 'orders.get',
        field,
        problem,
      });
    },
  );

  it('출력 규격의 필드만 돌려주고 규격에 없는 필드는 버린다', async () => {
    const result = await tools({
      'orders.get': [
        { kind: 'output', output: { 상태: '준비', 금액: null, 옛이름: 1 } },
      ],
    }).call(call('orders.get'));
    expect(result).toMatchObject({ ok: true, replayed: false, droppedRows: 0 });
    expect(result.ok && result.output).toEqual({ 상태: '준비' });
  });

  it('목록 계약은 행마다 규격을 본다', async () => {
    const good = await tools({
      'orders.list': [
        { kind: 'rows', rows: [{ 번호: 'A1' }], output: { 합계: 1 } },
      ],
    }).call(call('orders.list'));
    expect(good.ok && good.output).toEqual({ 합계: 1, rows: [{ 번호: 'A1' }] });

    const bad = await stopOf(
      tools({
        'orders.list': [{ kind: 'rows', rows: [{ 번호: 'A1' }, { 번호: 2 }] }],
      }).call(call('orders.list')),
    );
    expect(bad).toMatchObject({ field: 'rows[1].번호', problem: 'kind' });

    const single = await stopOf(
      tools({ 'orders.list': [{ kind: 'output', output: {} }] }).call(
        call('orders.list'),
      ),
    );
    expect(single.problem).toBe('value_kind');
  });

  it.each(SOP_SCENARIO_ERROR_CLASSES)(
    '실패 값은 그 분류의 실행기 코드로 돌려준다: %s',
    async (errorClass) => {
      const result = await tools({
        'orders.get': [{ kind: 'failure', errorClass }],
      }).call(call('orders.get'));
      expect(result).toMatchObject({ ok: false, errorClass });
      expect(!result.ok && result.code).toMatch(/^SOP_TOOL_/);
      expect(!result.ok && result.message).not.toBe('');
    },
  );
});

describe('시나리오의 안내 문서 값', () => {
  const guides = [guide('g1'), guide('g2', ['staff']), guide('g3')];

  it('적은 차례대로 모두 돌려주고 고객이 볼 수 없는 문서는 뺀다', async () => {
    const port = tools(
      { 'guides.search': [{ kind: 'guides', guideIds: ['g3', 'g2', 'g1'] }] },
      guides,
    );
    const result = await port.call(
      search({
        args: {
          query: { value: '반품', source: 'user' },
          topK: { value: 1, source: 'default' },
        },
      }),
    );
    expect(result).toMatchObject({ ok: true, effect: 'read' });
    expect(result.ok && result.output).toEqual({
      rows: [
        { docId: 'g3', title: '제목 g3', body: '본문 g3', score: 0 },
        { docId: 'g1', title: '제목 g1', body: '본문 g1', score: 0 },
      ],
    });
    // 뺀 문서는 기록에만 있다
    expect(port.calls).toMatchObject([
      {
        hiddenGuides: [{ guideId: 'g2', roles: ['staff'] }],
        // 본문은 기록에 남기지 않는다
        output: {
          rows: [
            { docId: 'g3', title: '제목 g3' },
            { docId: 'g1', title: '제목 g1' },
          ],
        },
      },
    ]);
    expect(JSON.stringify(port.calls)).not.toContain('본문');
  });

  it('같은 문서를 여러 번 적어도 한 번만 돌려준다', async () => {
    const port = tools(
      {
        'guides.search': [
          { kind: 'guides', guideIds: ['g3', 'g2', 'g3', 'g1', 'g2', 'g3'] },
        ],
      },
      guides,
    );
    const result = await port.call(search());
    expect(result.ok && result.output.rows).toMatchObject([
      { docId: 'g3' },
      { docId: 'g1' },
    ]);
    expect(port.calls[0].hiddenGuides).toEqual([
      { guideId: 'g2', roles: ['staff'] },
    ]);
  });

  it('검증된 고객에게는 customer 문서가 보인다', async () => {
    const values: Record<string, SopScenarioToolValue[]> = {
      'guides.search': [{ kind: 'guides', guideIds: ['g'] }],
    };
    const customerOnly = [guide('g', ['customer'])];
    const known = await tools(values, customerOnly).call(search());
    expect(known.ok && known.output.rows).toHaveLength(1);
    const anonymous = await tools(values, customerOnly).call(
      search({ principal: null }),
    );
    expect(anonymous.ok && anonymous.output.rows).toEqual([]);
  });

  it('절차집에 없는 문서를 적었으면 멈춘다', async () => {
    const stop = await stopOf(
      tools(
        { 'guides.search': [{ kind: 'guides', guideIds: ['g1', 'nope'] }] },
        guides,
      ).call(search()),
    );
    expect(stop).toMatchObject({
      reason: 'tool_value_invalid',
      field: 'nope',
      problem: 'guide_not_found',
    });
  });

  it('값이 없으면 멈추고 실패 값이면 실패를 돌려준다', async () => {
    expect((await stopOf(tools({}, guides).call(search()))).reason).toBe(
      'tool_value_missing',
    );
    expect(
      await tools(
        { 'guides.search': [{ kind: 'failure', errorClass: 'unavailable' }] },
        guides,
      ).call(search()),
    ).toMatchObject({ ok: false, errorClass: 'unavailable' });
    expect(
      (
        await stopOf(
          tools({ 'guides.search': [{ kind: 'output', output: {} }] }).call(
            search(),
          ),
        )
      ).problem,
    ).toBe('value_kind');
  });
});

describe('시나리오의 지식 저장소 문서 값', () => {
  const kbSearch = (overrides: Partial<SopToolCall> = {}) =>
    search({ contractId: 'kb.search', ...overrides });
  const documents = (count: number): SopScenarioToolValue => ({
    kind: 'documents',
    documents: Array.from({ length: count }, (_, i) => ({
      title: `문서 ${i + 1}`,
      body: `내용 ${i + 1}`,
    })),
  });

  it('노드가 저장소를 고르지 않아도 적은 차례대로 모두 돌려준다', async () => {
    const port = tools({ 'kb.search': [documents(3)] });
    const result = await port.call(
      kbSearch({
        principal: null,
        knowledgeBase: null,
        args: {
          query: { value: '반품', source: 'user' },
          topK: { value: 1, source: 'default' },
        },
      }),
    );
    expect(result).toMatchObject({ ok: true, effect: 'read' });
    expect(result.ok && result.output).toEqual({
      rows: [1, 2, 3].map((n) => ({
        docId: `document-${n}`,
        title: `문서 ${n}`,
        body: `내용 ${n}`,
        score: 0,
      })),
    });
    // 본문은 기록에 남기지 않는다
    expect(port.calls).toMatchObject([
      {
        valueIndex: 0,
        result: 'succeeded',
        output: {
          rows: [
            { docId: 'document-1', title: '문서 1' },
            { docId: 'document-2', title: '문서 2' },
            { docId: 'document-3', title: '문서 3' },
          ],
        },
      },
    ]);
    expect(JSON.stringify(port.calls)).not.toContain('내용');
    expect(port.calls[0].hiddenGuides).toBeUndefined();
  });

  it('빈 목록은 찾은 문서가 없는 검색이다', async () => {
    const result = await tools({ 'kb.search': [documents(0)] }).call(
      kbSearch(),
    );
    expect(result.ok && result.output).toEqual({ rows: [] });
  });

  it('실패 값이면 실패를 돌려주고 값이 없으면 멈춘다', async () => {
    expect(
      await tools({
        'kb.search': [{ kind: 'failure', errorClass: 'unavailable' }],
      }).call(kbSearch()),
    ).toMatchObject({ ok: false, errorClass: 'unavailable' });
    expect((await stopOf(tools({}).call(kbSearch()))).reason).toBe(
      'tool_value_missing',
    );
  });

  it.each([
    [
      '절차집 안을 찾는 계약에 문서를 적었다',
      'guides.search',
      { kind: 'documents', documents: [] },
    ],
    [
      '지식 저장소에서 찾는 계약에 안내 문서 ID 를 적었다',
      'kb.search',
      { kind: 'guides', guideIds: ['g1'] },
    ],
    [
      '단건 계약에 문서를 적었다',
      'orders.get',
      { kind: 'documents', documents: [] },
    ],
    [
      '목록 계약에 문서를 적었다',
      'orders.list',
      { kind: 'documents', documents: [] },
    ],
  ] as [string, string, SopScenarioToolValue][])(
    '찾을 곳과 맞지 않는 값에서 멈춘다: %s',
    async (_, contractId, value) => {
      const stop = await stopOf(
        tools({ [contractId]: [value] }, [guide('g1')]).call(
          search({ contractId }),
        ),
      );
      expect(stop).toMatchObject({
        reason: 'tool_value_invalid',
        contractId,
        field: null,
        problem: 'value_kind',
      });
    },
  );
});

describe('도구 호출 기록', () => {
  it('인자와 결과를 부른 차례대로 남기고 가져가면 비운다', async () => {
    const port = tools({
      'orders.get': [output('준비'), { kind: 'failure', errorClass: 'auth' }],
    });
    await port.call(
      call('orders.get', {
        args: { 주문번호: { value: 'A1', source: 'user' } },
      }),
    );
    await port.call(call('orders.get'));
    expect(port.takeCalls()).toEqual([
      {
        contractId: 'orders.get',
        effect: 'read',
        args: { 주문번호: 'A1' },
        valueIndex: 0,
        result: 'succeeded',
        output: { 상태: '준비' },
      },
      {
        contractId: 'orders.get',
        effect: 'read',
        args: {},
        valueIndex: 1,
        result: 'failed',
        errorClass: 'auth',
        code: 'SOP_TOOL_AUTH_FAILED',
      },
    ]);
    expect(port.takeCalls()).toEqual([]);
  });
});
