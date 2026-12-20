import {
  createSopGoldenToolHandlers,
  SopFixtureFailure,
  type SopGoldenToolHandler,
} from './sop-golden-tool-handlers';
import type { SopGoldenData, SopGoldenOrder } from './sop-golden-world';

const kim = { userId: 'cus_kim', source: null };
const lee = { userId: 'cus_lee', source: null };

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

const coupon = (
  코드: string,
  customerId = 'cus_kim',
): SopGoldenData['coupons'][number] => ({
  코드,
  customerId,
  이름: '가을 할인',
  할인: 10,
  만료일: '2026-12-31',
  상태: '사용가능',
});

function freshData(): SopGoldenData {
  return {
    customers: [
      {
        id: 'cus_kim',
        name: '김',
        계정상태: '잠김',
        등급: 'VIP',
        적립금: 300,
      },
      { id: 'cus_lee', name: '이' },
    ],
    products: [
      { 상품: '품절 상품', 제품군: 'a', 재고: 0, 가격: 100 },
      { 상품: '재고 상품', 제품군: 'a', 재고: 5, 가격: 100 },
    ],
    coupons: [coupon('K1'), coupon('L1', 'cus_lee'), coupon('K2')],
    orders: [
      order('A1'),
      order('A2', {
        상태: '결제완료',
        운송장: 'T-2',
        배송지: '부산',
      }),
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
  } catch (err) {
    expect(err).toBeInstanceOf(SopFixtureFailure);
    return err as SopFixtureFailure;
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

    it.each([
      ['orders.get', '주문번호'],
      ['orders.track', '주문번호'],
      ['refunds.status', '주문번호'],
      ['service.trackRepair', '주문번호'],
      ['orders.createReturn', 'orderId'],
      ['orders.createExchange', 'orderId'],
      ['orders.createPartialReturn', 'orderId'],
      ['orders.changeAddress', 'orderId'],
      ['orders.cancel', 'orderId'],
      ['service.createRepair', 'orderId'],
      ['logistics.schedulePickup', 'orderId'],
      ['payments.retry', 'orderId'],
      ['receipts.issue', 'orderId'],
    ])('%s 는 남의 주문을 찾지 못하고 행을 바꾸지 않는다', (id, field) => {
      const { run, data } = setup();
      const before = structuredClone(data);
      expect(failure(() => run(id, { [field]: 'B1' })).code).toBe(
        'SOP_TOOL_NOT_FOUND',
      );
      expect(data).toEqual(before);
    });
  });

  describe('조회 처리기', () => {
    it('orders.get 은 행의 사본을 돌려준다', () => {
      const { run, data } = setup();
      const row = run('orders.get', { 주문번호: 'A1' });
      expect(row).toEqual(data.orders[0]);
      expect(row).not.toBe(data.orders[0]);
    });

    it('orders.listByCustomer 는 본인 주문만 목록 필드로 돌려준다', () => {
      const { run } = setup();
      const rows = run('orders.listByCustomer', {}) as { id: string }[];
      expect(rows.map((r) => r.id)).toEqual(['A1', 'A2', 'A3', 'A4']);
      expect(rows[0]).toEqual({
        id: 'A1',
        주문번호: 'A1',
        상품: '노트북 15인치',
        구매일: '2026-09-03',
        결제수단: '카드',
        상태: '배송완료',
      });
      expect(run('orders.listByCustomer', {}, lee)).toEqual([
        expect.objectContaining({ id: 'B1' }),
      ]);
      expect(run('orders.listByCustomer', {}, null)).toEqual([]);
    });

    it('coupons.listByCustomer 는 본인 쿠폰만 돌려준다', () => {
      const { run } = setup();
      const rows = run('coupons.listByCustomer', {}) as { id: string }[];
      expect(rows.map((r) => r.id)).toEqual(['K1', 'K2']);
      expect(rows[0]).toEqual({
        id: 'K1',
        코드: 'K1',
        이름: '가을 할인',
        할인: 10,
        만료일: '2026-12-31',
        상태: '사용가능',
      });
      expect(run('coupons.listByCustomer', {}, null)).toEqual([]);
    });

    it('orders.track 은 운송장과 배송지가 없으면 빈 글을 돌려준다', () => {
      const { run } = setup();
      expect(run('orders.track', { 주문번호: 'A2' })).toEqual({
        주문번호: 'A2',
        상태: '결제완료',
        운송장: 'T-2',
        배송지: '부산',
      });
      expect(run('orders.track', { 주문번호: 'A1' })).toEqual({
        주문번호: 'A1',
        상태: '배송완료',
        운송장: '',
        배송지: '',
      });
    });

    it('products.get 은 상품 행을 돌려주고 없는 상품은 거절한다', () => {
      const { run } = setup();
      expect(run('products.get', { 상품: '재고 상품' })).toEqual({
        상품: '재고 상품',
        제품군: 'a',
        재고: 5,
        가격: 100,
      });
      const err = failure(() => run('products.get', { 상품: '없음' }));
      expect(err.code).toBe('SOP_TOOL_REJECTED');
      expect(err.message).toBe('해당 상품을 찾을 수 없습니다');
    });

    it('service.trackRepair 는 진행 단계를 돌려준다', () => {
      const { run } = setup();
      expect(run('service.trackRepair', { 주문번호: 'A1' })).toEqual({
        단계: '점검 중',
        예상완료일: '영업일 기준 5~7일',
      });
    });

    it('accounts.get 과 points.get 은 본인 행을 읽고 빈 값은 기본값으로 채운다', () => {
      const { run } = setup();
      expect(run('accounts.get', {})).toEqual({
        id: 'cus_kim',
        계정상태: '잠김',
        등급: 'VIP',
      });
      expect(run('points.get', {})).toEqual({ 적립금: 300, 등급: 'VIP' });
      expect(run('accounts.get', {}, lee)).toEqual({
        id: 'cus_lee',
        계정상태: '정상',
        등급: '일반',
      });
      expect(run('points.get', {}, lee)).toEqual({ 적립금: 0, 등급: '일반' });
    });
  });

  it('logistics.schedulePickup 은 날짜가 없으면 정해 둔 날짜로 접수한다', () => {
    const { run } = setup();
    expect(
      run('logistics.schedulePickup', { orderId: 'A1', date: '2026-10-01' }),
    ).toEqual({ id: 'PU-0001', 날짜: '2026-10-01' });
    expect(run('logistics.schedulePickup', { orderId: 'A1' })).toEqual({
      id: 'PU-0002',
      날짜: '2026-09-12',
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

    // 전체 반품은 상태를 'returned' 로, 부분 반품은 '반품접수' 로 바꾼다. agent-demo 처리기의 동작 그대로다.
    it('부분 반품 뒤에는 진행 단계를 돌려주고 전체 반품 뒤에는 거절한다', () => {
      const { run } = setup();
      run('orders.createPartialReturn', { orderId: 'A1', quantity: 1 });
      expect(run('refunds.status', { 주문번호: 'A1' })).toMatchObject({
        단계: '환불 처리 중',
      });
      run('orders.createReturn', { orderId: 'A2' });
      expect(
        failure(() => run('refunds.status', { 주문번호: 'A2' })).message,
      ).toBe('환불 진행 중인 건이 아닙니다');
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

  it('accounts.updateInfo 는 바꾼 필드 이름을 돌려주고 없는 계정은 거절한다', () => {
    const { run } = setup();
    expect(
      run('accounts.updateInfo', { customerId: 'cus_lee', field: '연락처' }),
    ).toEqual({ id: 'UI-0001', 바뀐필드: '연락처' });
    const err = failure(() =>
      run('accounts.updateInfo', { customerId: 'nobody', field: '연락처' }),
    );
    expect(err.code).toBe('SOP_TOOL_REJECTED');
    expect(err.message).toBe('계정을 찾을 수 없습니다');
  });

  describe('글자로 받는 입력', () => {
    it.each([
      { value: 1234, text: '1234' },
      { value: 0, text: '0' },
      { value: true, text: 'true' },
      { value: false, text: 'false' },
    ])('$value 는 글자로 바꿔 쓴다', ({ value, text }) => {
      const { run, data } = setup();
      expect(
        run('orders.changeAddress', { orderId: 'A2', address: value }),
      ).toEqual({ id: 'AD-0001', 배송지: text });
      expect(data.orders[1].배송지).toBe(text);
      expect(run('receipts.issue', { orderId: 'A1', form: value })).toEqual({
        id: 'RC-0002',
        종류: text,
      });
    });

    it.each([{ value: undefined }, { value: null }, { value: { a: 1 } }])(
      '$value 는 기본값으로 바꾼다',
      ({ value }) => {
        const { run, data } = setup();
        run('payments.retry', { orderId: 'A3', method: value });
        expect(data.orders[2].결제수단).toBe('카드');
        expect(run('receipts.issue', { orderId: 'A1', form: value })).toEqual({
          id: 'RC-0002',
          종류: '소득공제',
        });
      },
    );
  });

  it.each(['accounts.get', 'points.get'])(
    '%s 는 principal 의 회원 행이 없으면 NOT_FOUND 다',
    (id) => {
      const { run } = setup();
      expect(failure(() => run(id, {}, null)).code).toBe('SOP_TOOL_NOT_FOUND');
    },
  );
});
