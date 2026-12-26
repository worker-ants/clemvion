import type { SopToolCall } from '../tool/sop-tool.types';
import { sopEvalFakeEmbedding } from './sop-eval-shared';
import { SopGoldenTools } from './sop-golden-tools';
import {
  loadSopGoldenWorld,
  resolveSopGoldenData,
  type SopGoldenData,
} from './sop-golden-world';

const world = loadSopGoldenWorld();

function freshTools(roles: readonly string[] = ['customer']): {
  tools: SopGoldenTools;
  data: SopGoldenData;
} {
  const data = resolveSopGoldenData(world.raw);
  const tools = new SopGoldenTools(
    data,
    (versionId) => (versionId === 'v1' ? world.book : null),
    roles,
  );
  return { tools, data };
}

function call(
  contractId: string,
  args: Record<string, unknown>,
  extra: Partial<SopToolCall> = {},
): SopToolCall {
  return {
    workspaceId: 'ws',
    bookVersionId: 'v1',
    contractId,
    args: Object.fromEntries(
      Object.entries(args).map(([name, value]) => [
        name,
        { value, source: 'user' as const },
      ]),
    ),
    principal: { userId: 'cus_kim', source: null },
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
    ...extra,
  };
}

const actionKey = (pendingActionId: string) => ({
  executionId: 'ex',
  nodeId: 'n',
  caseId: 'c1',
  pendingActionId,
});

describe('SOP 골든셋 픽스처 도구', () => {
  it('픽스처 절차집의 도구 계약마다 처리기가 있다', () => {
    const { tools } = freshTools();
    const contracts = world.book.tools
      .filter((t) => t.returns !== 'guides')
      .map((t) => t.id)
      .sort();
    expect(tools.implemented().sort()).toEqual(contracts);
  });

  it('주문 조회는 계약 출력 규격의 필드만 돌려주고 소유권이 맞았다고 적는다', async () => {
    const { tools } = freshTools();
    const result = await tools.call(call('orders.get', { 주문번호: 'A1001' }));
    expect(result).toMatchObject({
      ok: true,
      effect: 'read',
      owner: { required: true, method: 'path', result: 'matched' },
      dryRun: false,
      durationMs: 0,
      calls: [
        { purpose: 'main', contractId: 'orders.get', outcome: 'response' },
      ],
    });
    if (!result.ok) throw new Error('unreachable');
    expect(result.output).toEqual({
      주문번호: 'A1001',
      구매일: '2026-09-03',
      상품: '노트북 15인치',
      결제수단: 'CARD',
      보증만료일: '2027-09-03',
      상태: '배송완료',
      수량: 1,
      금액: 1590000,
    });
    expect(result.output).not.toHaveProperty('customerId');
  });

  it('지식 저장소에서 찾는 계약은 픽스처 절차집의 안내 문서로 대신하지 않는다', async () => {
    const book = {
      ...world.book,
      tools: world.book.tools.map((tool) =>
        tool.returns === 'guides'
          ? { ...tool, source: 'knowledge_base' as const }
          : tool,
      ),
    };
    const contractId = book.tools.find((t) => t.returns === 'guides')!.id;
    const search = (used: typeof world.book) =>
      new SopGoldenTools(resolveSopGoldenData(world.raw), () => used, [
        'customer',
      ]).call(call(contractId, { query: '반품' }));

    expect(await search(world.book)).toMatchObject({ ok: true });
    expect(await search(book)).toMatchObject({
      ok: false,
      errorClass: 'auth',
      code: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
    });
  });

  it('남의 주문과 없는 주문을 구분하지 않고 not_found 로 돌려준다', async () => {
    const { tools } = freshTools();
    for (const orderNo of ['B2001', 'Z9999']) {
      const result = await tools.call(
        call('orders.get', { 주문번호: orderNo }),
      );
      expect(result).toMatchObject({
        ok: false,
        errorClass: 'not_found',
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { result: 'mismatched' },
      });
    }
  });

  it('principal 이 없으면 소유 계약을 부르지 않고 not_found 다', async () => {
    const { tools } = freshTools();
    const result = await tools.call(
      call('orders.get', { 주문번호: 'A1001' }, { principal: null }),
    );
    expect(result).toMatchObject({
      ok: false,
      code: 'SOP_TOOL_NOT_FOUND',
      owner: { result: 'no_principal' },
      calls: [],
    });
  });

  it('목록 계약은 행을 output.rows 에 담고 principal 의 행만 준다', async () => {
    const { tools } = freshTools();
    const result = await tools.call(call('orders.listByCustomer', {}));
    if (!result.ok) throw new Error(result.message);
    const rows = result.output.rows as Record<string, unknown>[];
    expect(rows.map((r) => r.주문번호)).toEqual([
      'A1001',
      'A1002',
      'A1003',
      'A1101',
      'A1102',
      'A1103',
      'A1104',
      'A1105',
      'A1106',
      'A1107',
      'A1108',
      'A1109',
    ]);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['id', '주문번호', '상품', '구매일', '결제수단', '상태'].sort(),
    );
  });

  it('입력 규격에 맞지 않으면 invalid_input 이다', async () => {
    const { tools } = freshTools();
    const missing = await tools.call(call('orders.get', {}));
    expect(missing).toMatchObject({
      ok: false,
      code: 'SOP_TOOL_INVALID_INPUT',
    });
    const badEnum = await tools.call(
      call(
        'orders.cancel',
        { orderId: 'A1101', reason: '그냥' },
        { actionKey: actionKey('p1') },
      ),
    );
    expect(badEnum).toMatchObject({
      ok: false,
      code: 'SOP_TOOL_INVALID_INPUT',
    });
  });

  it('쓰기 계약은 action 키가 없으면 부르지 않는다', async () => {
    const { tools } = freshTools();
    const result = await tools.call(
      call('orders.cancel', { orderId: 'A1101', reason: '단순변심' }),
    );
    expect(result).toMatchObject({ ok: false, code: 'SOP_TOOL_CALL_INVALID' });
  });

  it('같은 action 키로 다시 부르면 처음 결과를 되돌려주고 픽스처를 다시 바꾸지 않는다', async () => {
    const { tools, data } = freshTools();
    const args = { orderId: 'A1101', reason: '단순변심' };
    const first = await tools.call(
      call('orders.cancel', args, { actionKey: actionKey('p1') }),
    );
    const again = await tools.call(
      call('orders.cancel', args, { actionKey: actionKey('p1') }),
    );
    expect(first).toMatchObject({
      ok: true,
      replayed: false,
      output: { 환불예정액: 1590000 },
    });
    expect(again).toMatchObject({ ok: true, replayed: true });
    if (!first.ok || !again.ok) throw new Error('unreachable');
    expect(again.output).toEqual(first.output);
    expect(data.orders.find((o) => o.주문번호 === 'A1101')?.상태).toBe(
      '취소됨',
    );
  });

  it('업무 거절은 rejected, 주입한 일시 실패는 unavailable 이다', async () => {
    const { tools } = freshTools();
    const shipped = await tools.call(
      call(
        'orders.cancel',
        { orderId: 'A1102', reason: '단순변심' },
        { actionKey: actionKey('p1') },
      ),
    );
    expect(shipped).toMatchObject({
      ok: false,
      errorClass: 'rejected',
      code: 'SOP_TOOL_REJECTED',
    });

    tools.inject({
      tool: 'orders.createExchange',
      kind: 'transient',
      message: '일시 오류',
      times: 2,
    });
    tools.inject({
      tool: 'orders.createExchange',
      kind: 'business',
      message: '재고 없음',
      times: 1,
    });
    const args = { orderId: 'A1001', reason: '하자' };
    const codes: string[] = [];
    for (let i = 0; i < 4; i++) {
      const result = await tools.call(
        call('orders.createExchange', args, { actionKey: actionKey(`x${i}`) }),
      );
      codes.push(result.ok ? 'ok' : result.code);
    }
    expect(codes).toEqual([
      'SOP_TOOL_UNAVAILABLE',
      'SOP_TOOL_UNAVAILABLE',
      'SOP_TOOL_REJECTED',
      'ok',
    ]);
  });

  it('고객 역할로는 담당자 계약을 부르지 못한다', async () => {
    const { tools } = freshTools();
    const result = await tools.call(
      call(
        'accounts.unlock',
        { customerId: 'cus_choi' },
        { actionKey: actionKey('p1') },
      ),
    );
    expect(result).toMatchObject({ ok: false, code: 'SOP_TOOL_ROLE_DENIED' });
  });

  it('픽스처 역할을 principal 에 붙이고 그 역할로 담당자 계약을 부른다', async () => {
    const { tools, data } = freshTools(['customer', 'agent']);
    expect(tools.principalRoles({ userId: 'cus_choi', source: null })).toEqual([
      'customer',
      'agent',
    ]);
    expect(tools.principalRoles({ userId: '', source: null })).toEqual([]);
    expect(tools.principalRoles(null)).toEqual([]);

    const result = await tools.call(
      call(
        'accounts.unlock',
        { customerId: 'cus_choi' },
        {
          principal: { userId: 'cus_choi', source: null },
          actionKey: actionKey('p1'),
        },
      ),
    );
    expect(result.ok).toBe(true);
    expect(data.customers.find((c) => c.id === 'cus_choi')).toMatchObject({
      계정상태: '정상',
    });
  });

  it('모르는 승인 버전이나 계약이면 계약을 찾지 못한다', async () => {
    const { tools } = freshTools();
    expect(
      await tools.call(
        call('orders.get', { 주문번호: 'A1001' }, { bookVersionId: 'v9' }),
      ),
    ).toMatchObject({ ok: false, code: 'SOP_TOOL_CONTRACT_NOT_FOUND' });
    expect(await tools.call(call('orders.nope', {}))).toMatchObject({
      ok: false,
      code: 'SOP_TOOL_CONTRACT_NOT_FOUND',
    });
  });

  it('안내 문서 검색은 볼 수 있는 문서만 점수 순으로 돌려준다', async () => {
    const { tools } = freshTools();
    const result = await tools.call(
      call('knowledge.search', { query: '반품 정책이 궁금해요', topK: 10 }),
    );
    if (!result.ok) throw new Error(result.message);
    const rows = result.output.rows as { docId: string; score: number }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((r) => r.docId)).not.toContain('kb.internal-escalation');
    const scores = rows.map((r) => r.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  it('가짜 임베딩은 agent-demo 와 같은 벡터를 낸다', () => {
    const vector = sopEvalFakeEmbedding('반품');
    expect(vector).toHaveLength(64);
    expect(Math.hypot(...vector)).toBeCloseTo(1, 10);
    expect(sopEvalFakeEmbedding('  반품 ')).not.toEqual(vector);
    expect(sopEvalFakeEmbedding('ABC')).toEqual(sopEvalFakeEmbedding('abc'));
  });
});
