import { checkProcedureBook, type ProcedureBookTool } from '../book';
import { createBindingOperationLookup } from '../book/procedure-book-binding-metadata';
import {
  findProcedureBookTemplate,
  listProcedureBookTemplates,
} from './procedure-book-templates';

// 근거: NERV `CLE-SOP-BOOK-UI` 「템플릿」 · 「계약과 operation」, `CLE-SOP-BOOK` 「템플릿」.
describe('procedure book templates', () => {
  it('lists cafe24-cs-standard with its name and services, without the definition', () => {
    expect(listProcedureBookTemplates()).toEqual([
      {
        key: 'cafe24-cs-standard',
        name: 'Cafe24 쇼핑몰 CS 표준 절차집',
        services: ['cafe24'],
      },
    ]);
  });

  it('returns undefined for an unknown key', () => {
    expect(findProcedureBookTemplate('own-site-cs-standard')).toBeUndefined();
  });

  it('hands out a copy so a caller cannot change the next copy', () => {
    const first = findProcedureBookTemplate('cafe24-cs-standard')!;
    first.definition.procedures.length = 0;
    first.services.push('http');
    const second = findProcedureBookTemplate('cafe24-cs-standard')!;
    expect(second.definition.procedures.length).toBeGreaterThan(0);
    expect(second.services).toEqual(['cafe24']);
  });
});

describe('cafe24-cs-standard', () => {
  const template = findProcedureBookTemplate('cafe24-cs-standard')!;
  const tools = new Map(
    template.definition.tools.map((tool) => [tool.id, tool]),
  );
  const tool = (id: string): ProcedureBookTool => {
    const found = tools.get(id);
    if (!found) throw new Error(`no tool ${id}`);
    return found;
  };
  /** Cafe24 바인딩의 입력. HTTP 바인딩은 입력 모양이 달라 여기서 쓰지 않는다. */
  const cafe24Params = (id: string): Record<string, unknown> => {
    const binding = tool(id).binding;
    if (binding?.service !== 'cafe24') throw new Error(`${id} is not cafe24`);
    return binding.params ?? {};
  };

  it('has no approval check errors', () => {
    const result = checkProcedureBook(template.definition, {
      operations: createBindingOperationLookup(),
    });
    expect(result.issues.filter((issue) => issue.severity === 'error')).toEqual(
      [],
    );
    expect(result.ok).toBe(true);
  });

  // 사유 작성 단계는 `collected.<사유구분>` 을 재료로 쓴다(CLE-T-MYGAXW).
  it('resolves every compose.from item to the conversation or a value name', () => {
    const result = checkProcedureBook(template.definition, {
      operations: createBindingOperationLookup(),
    });
    expect(
      result.issues.filter((issue) => issue.code === 'compose-unknown-source'),
    ).toEqual([]);
  });

  // 작성 재료 예약어 `conversation` 이 같은 이름의 값을 가리지 않는다(CLE-T-JGYZER).
  it('has no value that the compose.from conversation item hides', () => {
    const result = checkProcedureBook(template.definition, {
      operations: createBindingOperationLookup(),
    });
    expect(
      result.issues.filter(
        (issue) => issue.code === 'compose-conversation-shadows-need',
      ),
    ).toEqual([]);
  });

  // 「계약과 operation」 표가 정본이다. 계약 ID 는 agent-demo 도구 카탈로그의 ID 이고 주문 품목만 새 ID 다.
  it.each([
    ['orders.listByCustomer', 'read', 'owner', 'order_list'],
    ['orders.get', 'read', 'owner', 'order_get'],
    ['orders.listItems', 'read', 'owner', 'order_items_list'],
    ['orders.track', 'read', 'owner', 'order_shipments_list'],
    ['orders.cancel', 'create', 'owner', 'cancellationrequests_create'],
    ['orders.createReturn', 'create', 'owner', 'returnrequests_create'],
    [
      'orders.createExchange',
      'create',
      'owner',
      'exchangerequests_create_bulk',
    ],
    ['products.get', 'read', 'public', 'product_get'],
  ])('maps %s (%s · %s) to Cafe24 %s', (id, type, access, operation) => {
    const contract = tool(id);
    expect(contract.type).toBe(type);
    expect(contract.access).toBe(access);
    expect(contract.binding).toMatchObject({ service: 'cafe24', operation });
  });

  it('searches guides without a binding', () => {
    const search = tool('knowledge.search');
    expect(search.returns).toBe('guides');
    expect(search.binding).toBeUndefined();
  });

  it('has exactly the nine contracts of the table', () => {
    expect([...tools.keys()].sort()).toEqual(
      [
        'knowledge.search',
        'orders.cancel',
        'orders.createExchange',
        'orders.createReturn',
        'orders.get',
        'orders.listByCustomer',
        'orders.listItems',
        'orders.track',
        'products.get',
      ].sort(),
    );
  });

  it('checks the owner the way the table says', () => {
    expect(tool('orders.listByCustomer').binding).toMatchObject({
      params: { member_id: '$principal.userId' },
      owner: { path: 'member_id' },
    });
    expect(tool('orders.get').binding?.owner).toEqual({
      path: 'order.member_id',
    });
    for (const id of [
      'orders.listItems',
      'orders.track',
      'orders.cancel',
      'orders.createReturn',
      'orders.createExchange',
    ]) {
      expect(tool(id).binding?.owner).toEqual({
        check: 'orders.get',
        params: { 주문번호: '$input.주문번호' },
      });
    }
    expect(tool('products.get').binding?.owner).toBeUndefined();
  });

  it('takes the order item code as an internal row field', () => {
    expect(tool('orders.listItems').rows?.품목코드).toEqual({
      kind: 'string',
      internal: true,
    });
    expect(tool('orders.listItems').binding?.rows?.fields.품목코드).toBe(
      'order_item_code',
    );
  });

  it.each(['orders.cancel', 'orders.createReturn', 'orders.createExchange'])(
    '%s sends one item and its quantity as one items element',
    (id) => {
      expect(cafe24Params(id).items).toEqual([
        { order_item_code: '$input.품목코드', quantity: '$input.수량' },
      ]);
    },
  );

  it('uses Cafe24 reason_type codes as slot values and names each code', () => {
    const procedures = new Map(
      template.definition.procedures.map((p) => [p.id, p]),
    );
    const reasonNeeds = [
      ['model.order.cancel', '취소사유구분', ['A', 'B', 'G', 'I']],
      ['model.return.create', '반품사유구분', ['A', 'E', 'K', 'J', 'I']],
      ['model.exchange.create', '교환사유구분', ['A', 'E', 'K', 'J', 'I']],
    ] as const;
    for (const [procedureId, need, codes] of reasonNeeds) {
      const type = procedures.get(procedureId)?.needs[need].type;
      expect(type).toMatchObject({ kind: 'enum', values: [...codes] });
      expect(Object.keys(type?.labels ?? {}).sort()).toEqual([...codes].sort());
    }
  });

  // 설명은 질문 재료로 LLM 에 그대로 들어간다. 코드를 적으면 고객 답변에 코드가 나온다(CLE-T-X2K23B).
  it('keeps codes out of descriptions and names every value that has codes', () => {
    const codeInText = /(^|[^A-Za-z])[A-Z] [가-힣]/;
    for (const procedure of template.definition.procedures) {
      for (const need of Object.values(procedure.needs)) {
        expect(need.description ?? '').not.toMatch(codeInText);
        for (const value of need.type.values ?? []) {
          expect(need.type.labels?.[value]).toEqual(expect.any(String));
        }
      }
    }
    for (const { description } of template.definition.tools) {
      expect(description ?? '').not.toMatch(codeInText);
    }
  });

  it('names the Cafe24 status codes that order and product lookups return', () => {
    const shipping = {
      F: '배송 전',
      M: '배송 중',
      T: '배송 완료',
      W: '배송 보류',
      X: '발주 전',
    };
    expect(tool('orders.get').output.배송상태.labels).toEqual(shipping);
    expect(tool('orders.listByCustomer').rows?.배송상태.labels).toEqual(
      shipping,
    );
    const base = template.definition.procedures.find(
      (procedure) => procedure.id === 'model.base.order',
    );
    expect(base?.needs.배송상태.type.labels).toEqual(shipping);
    expect(tool('products.get').output.판매여부.labels).toEqual({
      T: '판매함',
      F: '판매 안 함',
    });
    expect(tool('products.get').output.품절여부.labels).toEqual({
      T: '품절',
      F: '품절 아님',
    });
  });

  it('asks the customer how to send back a return or an exchange (request_pickup T · F)', () => {
    const procedures = new Map(
      template.definition.procedures.map((p) => [p.id, p]),
    );
    for (const procedureId of [
      'model.return.create',
      'model.exchange.create',
    ]) {
      const pickup = procedures.get(procedureId)?.needs.수거신청;
      expect(pickup?.type).toEqual({
        kind: 'enum',
        values: ['T', 'F'],
        labels: { T: '택배 기사 방문 수거 신청', F: '고객이 직접 발송' },
      });
      expect(pickup?.acquire).toContain('ask');
    }
    expect(cafe24Params('orders.createReturn').request_pickup).toBe(
      '$input.수거신청',
    );
  });

  // 직접 처리 클레임 · 배송지 변경 · 현금영수증 · 적립금 · 쿠폰은 템플릿에 넣지 않는다(「계약과 operation」).
  it('does not bind direct claim, address, receipt, mileage or coupon operations', () => {
    const operations = template.definition.tools.flatMap((t) =>
      t.binding && t.binding.service === 'cafe24' ? [t.binding.operation] : [],
    );
    for (const banned of [
      'order_cancellation_create',
      'order_return_create',
      'order_exchange_create',
      'order_receivers_update',
    ]) {
      expect(operations).not.toContain(banned);
    }
    expect(
      operations.filter((op) => /cashreceipt|mileage|coupon/.test(op)),
    ).toEqual([]);
  });

  it('tells the customer that the shop processes accepted requests', () => {
    const guides = new Map(
      template.definition.guides.map((guide) => [guide.id, guide]),
    );
    for (const id of ['kb.cancel', 'kb.return-policy', 'kb.exchange']) {
      expect(guides.get(id)?.body).toContain('상점이 확인한 뒤 처리');
    }
    for (const id of [
      'orders.cancel',
      'orders.createReturn',
      'orders.createExchange',
    ]) {
      expect(tool(id).description).toContain('처리는 상점이 한다');
    }
  });

  it('confirms every request before running it', () => {
    for (const procedure of template.definition.procedures) {
      if (procedure.action?.type === 'create') {
        expect(procedure.automation).toBe('confirm');
        expect(procedure.action.idempotencyKey).toEqual([
          '주문번호',
          '품목코드',
        ]);
      }
    }
  });
});
