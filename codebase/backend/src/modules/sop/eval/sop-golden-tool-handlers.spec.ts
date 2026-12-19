import {
  createSopGoldenToolHandlers,
  SopFixtureFailure,
  type SopGoldenToolHandler,
} from './sop-golden-tool-handlers';
import type { SopGoldenData, SopGoldenOrder } from './sop-golden-world';

const kim = { userId: 'cus_kim', source: null };

const order = (
  주문번호: string,
  overrides: Partial<SopGoldenOrder> = {},
): SopGoldenOrder => ({
  주문번호,
  customerId: 'cus_kim',
  구매일: '2026-09-03',
  보증만료일: '2027-09-03',
  상품: '노트북 15인치',
  결제수단: '카드',
  상태: '배송완료',
  금액: 1000,
  수량: 3,
  ...overrides,
});

function freshData(): SopGoldenData {
  return {
    customers: [
      { id: 'cus_kim', name: '김', 계정상태: '잠김' },
      { id: 'cus_lee', name: '이' },
    ],
    products: [
      { 상품: '품절 상품', 제품군: 'a', 재고: 0, 가격: 100 },
      { 상품: '재고 상품', 제품군: 'a', 재고: 5, 가격: 100 },
    ],
    coupons: [],
    orders: [
      order('A1'),
      order('A2', { 상태: '결제완료' }),
      order('A3', { 상태: '결제실패' }),
      order('A4', { 상태: '취소됨' }),
      order('B1', { customerId: 'cus_lee' }),
    ],
  };
}

function setup(): {
  data: SopGoldenData;
  run: (
    id: string,
    input: Record<string, unknown>,
    principal?: typeof kim | null,
  ) => ReturnType<SopGoldenToolHandler>;
  handlers: ReturnType<typeof createSopGoldenToolHandlers>;
} {
  const data = freshData();
  const handlers = createSopGoldenToolHandlers(data);
  const run = (
    id: string,
    input: Record<string, unknown>,
    principal: typeof kim | null = kim,
  ) => {
    const handler = handlers.get(id);
    if (!handler) throw new Error(`처리기 없음: ${id}`);
    return handler(input, principal);
  };
  return { data, run, handlers };
}

const failure = (fn: () => unknown): SopFixtureFailure => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SopFixtureFailure);
    return error as SopFixtureFailure;
  }
  throw new Error('실패가 던져지지 않았다');
};

describe('SOP 골든셋 도구 처리기', () => {
  it('접수번호는 처리기 표를 새로 만들 때마다 0001 부터 시작한다', () => {
    const first = setup();
    expect(first.run('orders.createExchange', { orderId: 'A1' })).toEqual({
      id: 'EX-0001',
    });
    expect(first.run('service.createRepair', { orderId: 'A1' })).toEqual({
      id: 'AS-0002',
    });
    const second = setup();
    expect(second.run('orders.createExchange', { orderId: 'A1' })).toEqual({
      id: 'EX-0001',
    });
  });

  describe('주문 소유권', () => {
    it('남의 주문과 없는 주문은 같은 SOP_TOOL_NOT_FOUND 실패다', () => {
      const { run } = setup();
      const other = failure(() => run('orders.get', { 주문번호: 'B1' }));
      const missing = failure(() => run('orders.get', { 주문번호: 'ZZ' }));
      expect(other.code).toBe('SOP_TOOL_NOT_FOUND');
      expect(missing.code).toBe('SOP_TOOL_NOT_FOUND');
      expect(other.message).toBe(missing.message);
    });

    it('principal 이 없으면 본인 주문도 찾지 못한다', () => {
      const { run } = setup();
      expect(
        failure(() => run('orders.get', { 주문번호: 'A1' }, null)).code,
      ).toBe('SOP_TOOL_NOT_FOUND');
    });

    it('남의 주문을 바꾸는 호출은 행을 건드리지 않는다', () => {
      const { run, data } = setup();
      const before = structuredClone(data);
      failure(() => run('orders.createReturn', { orderId: 'B1' }));
      failure(() => run('orders.cancel', { orderId: 'B1' }));
      expect(data).toEqual(before);
    });
  });

  describe('orders.cancel', () => {
    it('이미 취소된 주문은 거절하고 행을 바꾸지 않는다', () => {
      const { run, data } = setup();
      const before = structuredClone(data.orders);
      const err = failure(() => run('orders.cancel', { orderId: 'A4' }));
      expect(err.code).toBe('SOP_TOOL_REJECTED');
      expect(err.message).toBe('이미 취소된 주문입니다');
      expect(data.orders).toEqual(before);
    });

    it('배송이 끝난 주문은 거절한다', () => {
      const { run, data } = setup();
      expect(
        failure(() => run('orders.cancel', { orderId: 'A1' })).message,
      ).toBe('배송이 시작되어 취소할 수 없습니다');
      expect(data.orders[0].상태).toBe('배송완료');
    });

    it('결제실패 주문은 취소되고 환불예정액을 돌려준다', () => {
      const { run, data } = setup();
      expect(run('orders.cancel', { orderId: 'A3' })).toEqual({
        id: 'CN-0001',
        환불예정액: 1000,
      });
      expect(data.orders[2].상태).toBe('취소됨');
    });
  });

  describe('orders.createPartialReturn 수량 경계', () => {
    it.each([0, 4])('수량 %i 은 거절하고 행을 바꾸지 않는다', (quantity) => {
      const { run, data } = setup();
      const err = failure(() =>
        run('orders.createPartialReturn', { orderId: 'A1', quantity }),
      );
      expect(err.code).toBe('SOP_TOOL_REJECTED');
      expect(err.message).toBe('반품 수량은 1개에서 3개 사이여야 합니다');
      expect(data.orders[0].상태).toBe('배송완료');
    });

    it.each([1, 3])('수량 %i 은 접수하고 상태를 바꾼다', (quantity) => {
      const { run, data } = setup();
      expect(
        run('orders.createPartialReturn', { orderId: 'A1', quantity }),
      ).toEqual({ id: 'PR-0001', 반품수량: quantity });
      expect(data.orders[0].상태).toBe('반품접수');
    });

    it('수량 필드가 없으면 0 으로 보고 거절한다', () => {
      const { run } = setup();
      expect(
        failure(() => run('orders.createPartialReturn', { orderId: 'A1' }))
          .code,
      ).toBe('SOP_TOOL_REJECTED');
    });
  });

  it('orders.createReturn 은 이미 반품된 주문을 거절한다', () => {
    const { run, data } = setup();
    expect(run('orders.createReturn', { orderId: 'A1' })).toEqual({
      id: 'RT-0001',
    });
    expect(data.orders[0].상태).toBe('returned');
    expect(
      failure(() => run('orders.createReturn', { orderId: 'A1' })).message,
    ).toBe('이미 반품된 주문입니다');
  });

  describe('refunds.status', () => {
    it('환불 진행 중이 아닌 주문은 거절한다', () => {
      const { run } = setup();
      const err = failure(() => run('refunds.status', { 주문번호: 'A1' }));
      expect(err.code).toBe('SOP_TOOL_REJECTED');
      expect(err.message).toBe('환불 진행 중인 건이 아닙니다');
    });

    it('취소된 주문은 진행 단계를 돌려준다', () => {
      const { run } = setup();
      expect(run('refunds.status', { 주문번호: 'A4' })).toMatchObject({
        단계: '환불 처리 중',
      });
    });
  });

  describe('stock.notify', () => {
    it('재고가 있으면 거절한다', () => {
      const { run } = setup();
      const err = failure(() => run('stock.notify', { product: '재고 상품' }));
      expect(err.code).toBe('SOP_TOOL_REJECTED');
      expect(err.message).toBe('재고가 있어 알림이 필요하지 않습니다');
    });

    it('없는 상품은 거절하고 품절 상품은 접수한다', () => {
      const { run } = setup();
      expect(
        failure(() => run('stock.notify', { product: '없음' })).message,
      ).toBe('해당 상품을 찾을 수 없습니다');
      expect(run('stock.notify', { product: '품절 상품' })).toEqual({
        id: 'NT-0001',
        상품: '품절 상품',
      });
    });
  });

  describe('결제 실패 상태', () => {
    it('payments.retry 는 결제실패 주문만 받고 결제수단을 바꾼다', () => {
      const { run, data } = setup();
      expect(
        failure(() => run('payments.retry', { orderId: 'A1' })).message,
      ).toBe('결제 실패 상태가 아닙니다');
      expect(data.orders[0].상태).toBe('배송완료');
      expect(
        run('payments.retry', { orderId: 'A3', method: '계좌이체' }),
      ).toEqual({ id: 'PY-0001', 상태: '결제완료' });
      expect(data.orders[2]).toMatchObject({
        상태: '결제완료',
        결제수단: '계좌이체',
      });
    });

    it('receipts.issue 는 결제실패 주문에 발급하지 않는다', () => {
      const { run } = setup();
      expect(failure(() => run('receipts.issue', { orderId: 'A3' })).code).toBe(
        'SOP_TOOL_REJECTED',
      );
      expect(run('receipts.issue', { orderId: 'A1' })).toEqual({
        id: 'RC-0001',
        종류: '소득공제',
      });
    });
  });

  it('orders.changeAddress 는 배송이 시작된 주문을 거절한다', () => {
    const { run, data } = setup();
    expect(
      failure(() =>
        run('orders.changeAddress', { orderId: 'A1', address: '서울' }),
      ).code,
    ).toBe('SOP_TOOL_REJECTED');
    expect(data.orders[0].배송지).toBeUndefined();
    expect(
      run('orders.changeAddress', { orderId: 'A2', address: '서울' }),
    ).toEqual({ id: 'AD-0001', 배송지: '서울' });
  });

  it('accounts.unlock 은 잠긴 계정만 풀고 그 밖에는 거절한다', () => {
    const { run, data } = setup();
    expect(
      failure(() => run('accounts.unlock', { customerId: 'cus_lee' })).message,
    ).toBe('잠긴 계정이 아닙니다');
    expect(
      failure(() => run('accounts.unlock', { customerId: 'nobody' })).message,
    ).toBe('계정을 찾을 수 없습니다');
    expect(run('accounts.unlock', { customerId: 'cus_kim' })).toEqual({
      id: 'UL-0001',
      계정상태: '정상',
    });
    expect(data.customers[0].계정상태).toBe('정상');
  });

  it('회원 정보 처리기는 principal 의 회원 행이 없으면 NOT_FOUND 다', () => {
    const { run } = setup();
    expect(failure(() => run('points.get', {}, null)).code).toBe(
      'SOP_TOOL_NOT_FOUND',
    );
  });
});
