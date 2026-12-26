import type { SopToolCall, SopValueSource } from '../tool/sop-tool.types';
import { loadSopTemplateWorld } from './sop-template-world';
import type { SopTemplateTools } from './sop-template-tools';

const world = loadSopTemplateWorld();
const SOURCE = { service: 'cafe24' as const, mallId: 'clemvion-eval' };

function freshTools(roles: readonly string[] = ['customer']): SopTemplateTools {
  return world.createTools({
    now: world.now,
    bookOf: (versionId) => (versionId === 'v1' ? world.book : null),
    roles,
  }) as SopTemplateTools;
}

function call(
  contractId: string,
  args: Record<string, unknown>,
  extra: Partial<SopToolCall> = {},
  source: SopValueSource = 'user',
): SopToolCall {
  return {
    workspaceId: 'ws',
    bookVersionId: 'v1',
    contractId,
    args: Object.fromEntries(
      Object.entries(args).map(([name, value]) => [name, { value, source }]),
    ),
    principal: { userId: 'cus_kim', source: SOURCE },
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

const park = { userId: 'cus_park', source: SOURCE };

function claimArgs(
  orderId: string,
  itemCode: string,
  extra: Record<string, unknown> = {},
) {
  return {
    주문번호: orderId,
    품목코드: itemCode,
    수량: 1,
    사유구분: 'A',
    사유: '단순 변심',
    ...extra,
  };
}

describe('SOP 템플릿 픽스처 도구', () => {
  it('템플릿 절차집의 Cafe24 계약마다 픽스처 응답이 있다', async () => {
    const tools = freshTools();
    const argsOf: Record<string, Record<string, unknown>> = {
      'orders.listByCustomer': { 시작일: '2026-12-01', 종료일: '2026-12-12' },
      'orders.get': { 주문번호: '20261201-0000011' },
      'orders.listItems': { 주문번호: '20261201-0000011' },
      'orders.track': { 주문번호: '20261201-0000011' },
      'orders.cancel': claimArgs('20261201-0000012', '20261201-0000012-01'),
      'orders.createReturn': claimArgs(
        '20261201-0000011',
        '20261201-0000011-01',
        { 수거신청: 'T' },
      ),
      'orders.createExchange': claimArgs(
        '20261201-0000011',
        '20261201-0000011-02',
        { 사유구분: 'E', 수거신청: 'T' },
      ),
      'products.get': { 상품번호: 1023 },
      'knowledge.search': { query: '반품 기한' },
    };
    const contracts = world.book.tools.map((t) => t.id);
    expect(Object.keys(argsOf).sort()).toEqual([...contracts].sort());
    for (const id of contracts) {
      const tool = world.book.tools.find((t) => t.id === id)!;
      const result = await tools.call(
        call(id, argsOf[id], {
          ...(tool.type !== 'read' ? { actionKey: actionKey(id) } : {}),
        }),
      );
      expect({ id, ok: result.ok }).toEqual({ id, ok: true });
    }
  });

  describe('주문 목록', () => {
    it('본인 주문 가운데 조회 기간(주문일의 날짜)에 든 것만 돌려준다', async () => {
      const result = await freshTools().call(
        call('orders.listByCustomer', {
          시작일: '2026-12-07',
          종료일: '2026-12-11',
        }),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const rows = result.output.rows as Record<string, unknown>[];
      // 5일 전(12-07) · 1일 전(12-11) · 3일 전(12-09). 20일 전 주문은 기간 밖이다
      expect(rows.map((row) => row.주문번호)).toEqual([
        '20261201-0000011',
        '20261201-0000012',
        '20261201-0000013',
      ]);
      expect(rows[0]).toMatchObject({
        주문일: '2026-12-07T00:00:00+09:00',
        결제금액: '98000.00',
        배송상태: 'T',
      });
      expect(result.owner).toEqual({
        required: true,
        method: 'path',
        result: 'matched',
      });
      expect(result.calls).toEqual([
        expect.objectContaining({
          purpose: 'main',
          operation: 'order_list',
          outcome: 'response',
          status: 200,
        }),
      ]);
    });

    it('주문이 없는 고객은 빈 목록이다', async () => {
      const result = await freshTools().call(
        call(
          'orders.listByCustomer',
          { 시작일: '2026-11-01', 종료일: '2026-12-12' },
          { principal: { userId: 'cus_jung', source: SOURCE } },
        ),
      );
      expect(result).toMatchObject({ ok: true, output: { rows: [] } });
      expect(result.owner.result).toBeNull();
    });
  });

  describe('소유권', () => {
    it('남의 주문은 없는 주문과 같은 결과다(owner.path)', async () => {
      const result = await freshTools().call(
        call('orders.get', { 주문번호: '20261201-0000021' }),
      );
      expect(result).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { method: 'path', result: 'mismatched' },
      });
    });

    it('없는 주문번호는 404 를 실행기와 같이 NOT_FOUND 로 나눈다', async () => {
      const result = await freshTools().call(
        call('orders.get', { 주문번호: '20261201-9999999' }),
      );
      expect(result).toMatchObject({ ok: false, code: 'SOP_TOOL_NOT_FOUND' });
      expect(result.calls).toEqual([
        expect.objectContaining({ outcome: 'failed', status: 404 }),
      ]);
    });

    it('사전 조회(owner.check)로 소유자를 확인한 뒤 주 호출을 한다', async () => {
      const result = await freshTools().call(
        call('orders.listItems', { 주문번호: '20261201-0000011' }),
      );
      expect(result).toMatchObject({
        ok: true,
        owner: { required: true, method: 'check', result: 'matched' },
      });
      expect(result.calls.map((c) => [c.purpose, c.operation])).toEqual([
        ['owner_check', 'order_get'],
        ['main', 'order_items_list'],
      ]);
      if (!result.ok) return;
      expect(result.output.rows).toEqual([
        expect.objectContaining({
          품목코드: '20261201-0000011-01',
          상품명: '린넨 셔츠',
          수량: 1,
        }),
        expect.objectContaining({ 품목코드: '20261201-0000011-02' }),
      ]);
    });

    it('사전 조회가 남의 주문이면 주 호출을 하지 않는다', async () => {
      const result = await freshTools().call(
        call('orders.track', { 주문번호: '20261201-0000021' }),
      );
      expect(result).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { method: 'check', result: 'mismatched' },
      });
      expect(result.calls.map((c) => c.purpose)).toEqual(['owner_check']);
    });

    it('principal 이 없으면 no_principal 로 끝난다', async () => {
      const result = await freshTools().call(
        call(
          'orders.get',
          { 주문번호: '20261201-0000011' },
          { principal: null },
        ),
      );
      expect(result).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { result: 'no_principal' },
      });
      expect(result.calls).toEqual([]);
    });

    it.each([
      ['출처 없음', null],
      ['다른 쇼핑몰', { service: 'cafe24' as const, mallId: 'other-mall' }],
    ])(
      '회원 ID 출처가 픽스처 쇼핑몰과 어긋나면 거절한다(%s)',
      async (_, source) => {
        const result = await freshTools().call(
          call(
            'orders.get',
            { 주문번호: '20261201-0000011' },
            { principal: { userId: 'cus_kim', source } },
          ),
        );
        expect(result).toMatchObject({
          ok: false,
          code: 'SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH',
        });
        expect(result.calls).toEqual([]);
      },
    );

    it('계약 역할이 없는 principal 은 거절한다', async () => {
      const result = await freshTools(['agent']).call(
        call('orders.get', { 주문번호: '20261201-0000011' }),
      );
      expect(result).toMatchObject({ ok: false, code: 'SOP_TOOL_ROLE_DENIED' });
    });

    it('공개 계약은 principal 없이 부른다', async () => {
      const result = await freshTools().call(
        call('products.get', { 상품번호: 1024 }, { principal: null }),
      );
      expect(result).toMatchObject({
        ok: true,
        output: { 상품명: '니트 가디건', 판매여부: 'T', 품절여부: 'T' },
        owner: { required: false, method: null, result: null },
      });
    });
  });

  describe('입력', () => {
    it('참조 필드는 대화에서 온 값만 받는다', async () => {
      const result = await freshTools().call(
        call(
          'orders.get',
          { 주문번호: '20261201-0000011' },
          {},
          'llm-composed',
        ),
      );
      expect(result).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_INVALID_INPUT',
      });
    });

    it('없는 상품 번호는 NOT_FOUND 다', async () => {
      const result = await freshTools().call(
        call('products.get', { 상품번호: 9999 }),
      );
      expect(result).toMatchObject({ ok: false, code: 'SOP_TOOL_NOT_FOUND' });
    });

    it('모르는 계약은 CONTRACT_NOT_FOUND 다', async () => {
      const result = await freshTools().call(call('orders.unknown', {}));
      expect(result).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_CONTRACT_NOT_FOUND',
      });
    });

    it('승인 버전을 모르면 CONTRACT_NOT_FOUND 다', async () => {
      const result = await freshTools().call(
        call(
          'orders.get',
          { 주문번호: '20261201-0000011' },
          { bookVersionId: 'v9' },
        ),
      );
      expect(result).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_CONTRACT_NOT_FOUND',
      });
    });
  });

  describe('클레임 요청', () => {
    it('실행 키가 없는 쓰기는 CALL_INVALID 다', async () => {
      const result = await freshTools().call(
        call(
          'orders.cancel',
          claimArgs('20261201-0000012', '20261201-0000012-01'),
        ),
      );
      expect(result).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_CALL_INVALID',
      });
      expect(result.calls).toEqual([]);
    });

    it('사전 조회 · 상태 확인 · 주 호출 순서로 부르고 같은 실행 키는 재생한다', async () => {
      const tools = freshTools();
      const args = claimArgs('20261201-0000012', '20261201-0000012-01');
      const first = await tools.call(
        call('orders.cancel', args, { actionKey: actionKey('p1') }),
      );
      expect(first).toMatchObject({
        ok: true,
        replayed: false,
        effect: 'create',
        output: { 주문번호: '20261201-0000012' },
      });
      expect(first.calls.map((c) => [c.purpose, c.operation])).toEqual([
        ['owner_check', 'order_get'],
        ['state_check', 'order_items_list'],
        ['main', 'cancellationrequests_create'],
      ]);

      const replay = await tools.call(
        call('orders.cancel', args, { actionKey: actionKey('p1') }),
      );
      expect(replay).toMatchObject({
        ok: true,
        replayed: true,
        output: { 주문번호: '20261201-0000012' },
      });
      expect(replay.calls.map((c) => c.purpose)).toEqual(['owner_check']);
    });

    it('접수한 품목을 다른 실행 키로 다시 요청하면 상태 확인이 막는다', async () => {
      const tools = freshTools();
      const args = claimArgs('20261201-0000012', '20261201-0000012-01');
      await tools.call(
        call('orders.cancel', args, { actionKey: actionKey('p1') }),
      );
      const again = await tools.call(
        call('orders.cancel', args, { actionKey: actionKey('p2') }),
      );
      expect(again).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_ALREADY_APPLIED',
      });
      expect(again.calls.map((c) => c.purpose)).toEqual([
        'owner_check',
        'state_check',
      ]);
      // 다른 품목은 아직 요청할 수 있다
      const other = await tools.call(
        call(
          'orders.cancel',
          claimArgs('20261201-0000012', '20261201-0000012-02'),
          { actionKey: actionKey('p3') },
        ),
      );
      expect(other.ok).toBe(true);
    });

    it('픽스처에서 이미 반품을 접수한 품목은 거절한다', async () => {
      const result = await freshTools().call(
        call(
          'orders.createReturn',
          claimArgs('20261201-0000032', '20261201-0000032-01', {
            수거신청: 'T',
          }),
          { principal: park, actionKey: actionKey('p1') },
        ),
      );
      expect(result).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_ALREADY_APPLIED',
      });
    });

    it('주문에 없는 품목이나 주문 수량보다 많은 수량은 400 이라 REJECTED 다', async () => {
      const tools = freshTools();
      const unknownItem = await tools.call(
        call(
          'orders.cancel',
          claimArgs('20261201-0000012', '20261201-0000011-01'),
          { actionKey: actionKey('p1') },
        ),
      );
      expect(unknownItem).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_REJECTED',
      });
      const tooMany = await tools.call(
        call(
          'orders.cancel',
          claimArgs('20261201-0000012', '20261201-0000012-02', { 수량: 3 }),
          { actionKey: actionKey('p2') },
        ),
      );
      expect(tooMany).toMatchObject({ ok: false, code: 'SOP_TOOL_REJECTED' });
      expect(tooMany.calls.at(-1)).toMatchObject({
        purpose: 'main',
        outcome: 'failed',
        status: 400,
      });
    });

    it('남의 주문은 사전 조회에서 끝나 클레임을 보내지 않는다', async () => {
      const result = await freshTools().call(
        call(
          'orders.createExchange',
          claimArgs('20261201-0000021', '20261201-0000021-01', {
            사유구분: 'E',
            수거신청: 'T',
          }),
          { actionKey: actionKey('p1') },
        ),
      );
      expect(result).toMatchObject({ ok: false, code: 'SOP_TOOL_NOT_FOUND' });
      expect(result.calls.map((c) => c.purpose)).toEqual(['owner_check']);
    });
  });

  describe('실행기와 같이 가르는 분기', () => {
    const cancelArgs = claimArgs('20261201-0000012', '20261201-0000012-01');

    it('필수 필드 누락 · 규격에 맞지 않는 값은 INVALID_INPUT 이고 주 호출을 하지 않는다', async () => {
      const missing = await freshTools().call(call('orders.get', {}));
      expect(missing).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_INVALID_INPUT',
      });
      expect(missing.calls).toEqual([]);

      // 사전 조회는 통과하고 주 계약의 입력 규격에서 걸린다(수량은 숫자여야 한다)
      const wrongType = await freshTools().call(
        call(
          'orders.cancel',
          { ...cancelArgs, 수량: '하나' },
          { actionKey: actionKey('p1') },
        ),
      );
      expect(wrongType).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_INVALID_INPUT',
      });
      expect(wrongType.calls.map((c) => c.purpose)).toEqual(['owner_check']);
    });

    it('dry-run 은 상태 확인과 실행 키 재생을 하지 않는다', async () => {
      const tools = freshTools();
      const dry = () =>
        tools.call(
          call('orders.cancel', cancelArgs, {
            actionKey: actionKey('p1'),
            dryRun: true,
          }),
        );
      const first = await dry();
      expect(first).toMatchObject({ ok: true, replayed: false, dryRun: true });
      expect(first.calls.map((c) => c.purpose)).toEqual([
        'owner_check',
        'main',
      ]);
      // 실행 키를 남기지 않으므로 같은 키로 다시 불러도 재생이 아니다. 상태 확인이 없으니 막히지도 않는다
      const second = await dry();
      expect(second).toMatchObject({ ok: true, replayed: false });
      expect(second.calls.map((c) => c.purpose)).toEqual([
        'owner_check',
        'main',
      ]);
    });

    it('클레임 상태 확인이 실패하면 주 호출을 하지 않고 읽기 분류로 끝난다', async () => {
      // 사전 조회가 없는 변형 절차집이라 없는 주문이 상태 확인까지 간다
      const book = structuredClone(world.book);
      delete book.tools.find((t) => t.id === 'orders.cancel')!.binding!.owner;
      const tools = world.createTools({
        now: world.now,
        bookOf: () => book,
        roles: ['customer'],
      });
      const result = await tools.call(
        call(
          'orders.cancel',
          claimArgs('20261201-9999999', '20261201-9999999-01'),
          { actionKey: actionKey('p1') },
        ),
      );
      expect(result).toMatchObject({ ok: false, code: 'SOP_TOOL_NOT_FOUND' });
      expect(result.calls).toEqual([
        expect.objectContaining({
          purpose: 'state_check',
          operation: 'order_items_list',
          outcome: 'failed',
          status: 404,
        }),
      ]);
    });

    it('같은 실행 키에 다른 인자를 보내면 첫 결과를 재생하고 두 번째 클레임은 만들지 않는다', async () => {
      const tools = freshTools();
      const first = await tools.call(
        call('orders.cancel', cancelArgs, { actionKey: actionKey('p1') }),
      );
      expect(first).toMatchObject({ ok: true, replayed: false });
      const other = await tools.call(
        call(
          'orders.cancel',
          claimArgs('20261201-0000012', '20261201-0000012-02'),
          { actionKey: actionKey('p1') },
        ),
      );
      expect(other).toMatchObject({ ok: true, replayed: true });
      expect(other.calls.map((c) => c.purpose)).toEqual(['owner_check']);
      // 두 번째 품목은 접수되지 않았으므로 다른 실행 키로 요청하면 통과한다
      const next = await tools.call(
        call(
          'orders.cancel',
          claimArgs('20261201-0000012', '20261201-0000012-02'),
          { actionKey: actionKey('p2') },
        ),
      );
      expect(next).toMatchObject({ ok: true, replayed: false });
    });

    it.each([
      ['cancellationrequests_create', 'cancellationrequests', 'C', false],
      ['returnrequests_create', 'returnrequests', 'R', false],
      ['exchangerequests_create_bulk', 'exchangerequests', 'E', true],
    ])(
      '%s 는 %s 클레임 번호를 %s 로 시작해 품목에 적는다(교환 요청 번호 %s)',
      (operation, key, prefix, withRequestNo) => {
        const tools = freshTools() as unknown as {
          respond(
            operation: string,
            params: Record<string, unknown>,
          ): { kind: string; body: Record<string, unknown> };
        };
        const orderId = '20261201-0000012';
        const created = tools.respond(operation, {
          order_id: orderId,
          items: [{ order_item_code: `${orderId}-01`, quantity: 1 }],
        });
        expect(created.kind).toBe('response');
        const [claim] = created.body[key] as Record<string, unknown>[];
        const items = tools.respond('order_items_list', { order_id: orderId })
          .body.items as Record<string, unknown>[];
        const claimed = items.find(
          (item) => item.order_item_code === `${orderId}-01`,
        );
        expect(claimed?.claim_code).toMatch(new RegExp(`^${prefix}`));
        expect(
          items.find((i) => i.order_item_code === `${orderId}-02`),
        ).toMatchObject({ claim_code: '' });
        if (withRequestNo) {
          expect(claim.exchange_request_no).toBe(claimed?.claim_code);
        } else {
          expect(claim).not.toHaveProperty('exchange_request_no');
        }
      },
    );

    it('교환을 접수한 품목은 다른 실행 키로 다시 요청하면 상태 확인이 막는다', async () => {
      const tools = freshTools();
      const exchange = (pendingActionId: string) =>
        tools.call(
          call(
            'orders.createExchange',
            claimArgs('20261201-0000011', '20261201-0000011-02', {
              사유구분: 'E',
              수거신청: 'T',
            }),
            { actionKey: actionKey(pendingActionId) },
          ),
        );
      expect(await exchange('p1')).toMatchObject({ ok: true });
      expect(await exchange('p2')).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_ALREADY_APPLIED',
      });
    });
  });

  describe('대본 실패 주입', () => {
    it('주 호출 자리에서 주입한 횟수만큼 실패하고 그 뒤로는 성공한다', async () => {
      const tools = freshTools();
      tools.inject({
        tool: 'products.get',
        kind: 'transient',
        message: '일시 장애',
        times: 1,
      });
      const failed = await tools.call(call('products.get', { 상품번호: 1023 }));
      expect(failed).toMatchObject({ ok: false, code: 'SOP_TOOL_UNAVAILABLE' });
      expect(failed.calls).toEqual([
        expect.objectContaining({ purpose: 'main', outcome: 'failed' }),
      ]);
      const ok = await tools.call(call('products.get', { 상품번호: 1023 }));
      expect(ok.ok).toBe(true);
    });

    it('업무 실패는 REJECTED 다', async () => {
      const tools = freshTools();
      tools.inject({
        tool: 'orders.cancel',
        kind: 'business',
        message: '업무 거절',
        times: 1,
      });
      const result = await tools.call(
        call(
          'orders.cancel',
          claimArgs('20261201-0000012', '20261201-0000012-01'),
          { actionKey: actionKey('p1') },
        ),
      );
      expect(result).toMatchObject({ ok: false, code: 'SOP_TOOL_REJECTED' });
    });
  });

  it('안내 문서 검색은 골든셋과 같은 가짜 임베딩으로 찾는다', async () => {
    const result = await freshTools().call(
      call(
        'knowledge.search',
        { query: '반품 기한', topK: 2 },
        { principal: null },
      ),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Array.isArray(result.output.rows)).toBe(true);
    expect((result.output.rows as unknown[]).length).toBeLessThanOrEqual(2);
  });

  it('호출마다 로그를 남긴다', async () => {
    const tools = freshTools();
    await tools.call(call('products.get', { 상품번호: 9999 }));
    expect(tools.log).toEqual([
      {
        contractId: 'products.get',
        input: { 상품번호: 9999 },
        ok: false,
        code: 'SOP_TOOL_NOT_FOUND',
      },
    ]);
  });
});
