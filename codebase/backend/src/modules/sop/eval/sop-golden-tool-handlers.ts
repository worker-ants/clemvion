/**
 * SOP 골든셋 픽스처 도구의 연산 처리기. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「재생 규칙」.
 *
 * agent-demo `MockToolBackend`(커밋 2bf41b0)를 옮겼다. 처리기는 시나리오의 픽스처 행을 읽고 제자리에서 바꾼다.
 * 계약 찾기 · 역할 · 입력 규격 · 멱등 재실행 · 결과 규격은 실행기 쪽(`sop-golden-tools.ts`)이 본다. 바꾼 점은 아래와 같다.
 *
 * - 남의 주문이나 없는 주문은 실행기의 소유권 실패처럼 `SOP_TOOL_NOT_FOUND` 로 돌려준다(agent-demo 는 업무 실패였다).
 * - 업무 거절은 `SOP_TOOL_REJECTED` 다(「변환 규칙」).
 */
import type { SopToolCode } from '../tool/sop-tool-codes';
import type { SopPrincipal } from '../tool/sop-tool.types';
import type {
  SopGoldenCustomer,
  SopGoldenData,
  SopGoldenOrder,
} from './sop-golden-world';

/** 처리기 안에서 던지는 실패. 호출 경계에서 실행기 실패 결과로 바뀐다. */
export class SopFixtureFailure extends Error {
  constructor(
    readonly code: SopToolCode,
    message: string,
  ) {
    super(message);
  }
}

const notFound = (): SopFixtureFailure =>
  new SopFixtureFailure('SOP_TOOL_NOT_FOUND', '해당 주문을 찾을 수 없습니다');
const rejected = (message: string): SopFixtureFailure =>
  new SopFixtureFailure('SOP_TOOL_REJECTED', message);

/** 계약 하나의 연산. 입력 규격 검사를 지난 값과 유효한 principal 을 받는다. */
export type SopGoldenToolHandler = (
  input: Record<string, unknown>,
  principal: SopPrincipal | null,
) => Record<string, unknown> | Record<string, unknown>[];

/**
 * 픽스처 데이터 하나에 묶인 처리기 표(계약 id → 연산). 행을 제자리에서 바꾸고 접수번호를 이어 매기므로 시나리오마다
 * 새로 만든다.
 */
export function createSopGoldenToolHandlers(
  data: SopGoldenData,
): ReadonlyMap<string, SopGoldenToolHandler> {
  const handlers = new Map<string, SopGoldenToolHandler>();
  let seq = 0;
  const on = (id: string, handler: SopGoldenToolHandler): void => {
    handlers.set(id, handler);
  };

  const nextId = (prefix: string): string => {
    seq += 1;
    return `${prefix}-${String(seq).padStart(4, '0')}`;
  };

  /** principal 의 회원 행. principal 의 회원 ID 가 픽스처 고객 id 다. */
  const self = (principal: SopPrincipal | null): SopGoldenCustomer => {
    const row = data.customers.find((c) => c.id === principal?.userId);
    if (!row)
      throw new SopFixtureFailure(
        'SOP_TOOL_NOT_FOUND',
        '계정을 찾을 수 없습니다',
      );
    return row;
  };

  /** 소유권 판정. 없는 주문과 남의 주문을 구분하지 않는다. */
  const ownedOrder = (
    orderNo: unknown,
    principal: SopPrincipal | null,
  ): SopGoldenOrder => {
    const row = data.orders.find((o) => o.주문번호 === String(orderNo));
    if (!row || principal === null || row.customerId !== principal.userId) {
      throw notFound();
    }
    return row;
  };

  on('orders.get', (p, pr) => ({ ...ownedOrder(p['주문번호'], pr) }));

  on('orders.listByCustomer', (_p, pr) =>
    data.orders
      .filter((o) => o.customerId === pr?.userId)
      .map((o) => ({
        id: o.주문번호,
        주문번호: o.주문번호,
        상품: o.상품,
        구매일: o.구매일,
        결제수단: o.결제수단,
        상태: o.상태,
      })),
  );

  on('orders.createReturn', (p, pr) => {
    const order = ownedOrder(p['orderId'], pr);
    // agent-demo 처리기의 상태 값을 그대로 둔다. 대본 기대가 이 동작으로 만들어졌다.
    if (order.상태 === 'returned') throw rejected('이미 반품된 주문입니다');
    order.상태 = 'returned';
    return { id: nextId('RT') };
  });

  on('orders.createExchange', (p, pr) => {
    ownedOrder(p['orderId'], pr);
    return { id: nextId('EX') };
  });

  on('service.createRepair', (p, pr) => {
    ownedOrder(p['orderId'], pr);
    return { id: nextId('AS') };
  });

  on('logistics.schedulePickup', (p, pr) => {
    ownedOrder(p['orderId'], pr);
    return { id: nextId('PU'), 날짜: p['date'] ?? '2026-09-12' };
  });

  on('orders.track', (p, pr) => {
    const o = ownedOrder(p['주문번호'], pr);
    return {
      주문번호: o.주문번호,
      상태: o.상태,
      운송장: o.운송장 ?? '',
      배송지: o.배송지 ?? '',
    };
  });

  on('orders.changeAddress', (p, pr) => {
    const o = ownedOrder(p['orderId'], pr);
    if (!['결제완료', '배송준비'].includes(o.상태)) {
      throw rejected('배송이 시작되어 배송지를 바꿀 수 없습니다');
    }
    o.배송지 = textOf(p['address'], '');
    return { id: nextId('AD'), 배송지: o.배송지 };
  });

  on('orders.cancel', (p, pr) => {
    const o = ownedOrder(p['orderId'], pr);
    if (o.상태 === '취소됨') throw rejected('이미 취소된 주문입니다');
    if (!['결제완료', '배송준비', '결제실패'].includes(o.상태)) {
      throw rejected('배송이 시작되어 취소할 수 없습니다');
    }
    o.상태 = '취소됨';
    return { id: nextId('CN'), 환불예정액: o.금액 ?? 0 };
  });

  on('orders.createPartialReturn', (p, pr) => {
    const o = ownedOrder(p['orderId'], pr);
    const want = Number(p['quantity'] ?? 0);
    if (want < 1 || want > (o.수량 ?? 1)) {
      throw rejected(`반품 수량은 1개에서 ${o.수량 ?? 1}개 사이여야 합니다`);
    }
    o.상태 = '반품접수';
    return { id: nextId('PR'), 반품수량: want };
  });

  on('refunds.status', (p, pr) => {
    const o = ownedOrder(p['주문번호'], pr);
    if (!['반품접수', '취소됨'].includes(o.상태)) {
      throw rejected('환불 진행 중인 건이 아닙니다');
    }
    return { 단계: '환불 처리 중', 예상완료일: '영업일 기준 3~5일' };
  });

  on('service.trackRepair', (p, pr) => {
    ownedOrder(p['주문번호'], pr);
    return { 단계: '점검 중', 예상완료일: '영업일 기준 5~7일' };
  });

  on('products.get', (p) => {
    const row = data.products.find((x) => x.상품 === String(p['상품']));
    if (!row) throw rejected('해당 상품을 찾을 수 없습니다');
    return { ...row };
  });

  on('stock.notify', (p) => {
    const row = data.products.find((x) => x.상품 === String(p['product']));
    if (!row) throw rejected('해당 상품을 찾을 수 없습니다');
    if (row.재고 > 0) throw rejected('재고가 있어 알림이 필요하지 않습니다');
    return { id: nextId('NT'), 상품: row.상품 };
  });

  on('payments.retry', (p, pr) => {
    const o = ownedOrder(p['orderId'], pr);
    if (o.상태 !== '결제실패') throw rejected('결제 실패 상태가 아닙니다');
    o.상태 = '결제완료';
    o.결제수단 = textOf(p['method'], o.결제수단);
    return { id: nextId('PY'), 상태: o.상태 };
  });

  on('receipts.issue', (p, pr) => {
    const o = ownedOrder(p['orderId'], pr);
    if (o.상태 === '결제실패')
      throw rejected('결제가 끝나지 않아 발급할 수 없습니다');
    return { id: nextId('RC'), 종류: textOf(p['form'], '소득공제') };
  });

  on('accounts.get', (_p, pr) => {
    const me = self(pr);
    return {
      id: me.id,
      계정상태: me.계정상태 ?? '정상',
      등급: me.등급 ?? '일반',
    };
  });

  // 역할 계약은 실행기의 역할 검사가 먼저 막는다. 처리기는 담당자 역할로 들어온 호출만 받는다.
  on('accounts.unlock', (p) => {
    const row = data.customers.find((c) => c.id === String(p['customerId']));
    if (!row) throw rejected('계정을 찾을 수 없습니다');
    if (row.계정상태 !== '잠김') throw rejected('잠긴 계정이 아닙니다');
    row.계정상태 = '정상';
    return { id: nextId('UL'), 계정상태: row.계정상태 };
  });

  on('accounts.updateInfo', (p) => {
    const row = data.customers.find((c) => c.id === String(p['customerId']));
    if (!row) throw rejected('계정을 찾을 수 없습니다');
    return { id: nextId('UI'), 바뀐필드: textOf(p['field'], '') };
  });

  on('coupons.listByCustomer', (_p, pr) =>
    data.coupons
      .filter((c) => c.customerId === pr?.userId)
      .map((c) => ({
        id: c.코드,
        코드: c.코드,
        이름: c.이름,
        할인: c.할인,
        만료일: c.만료일,
        상태: c.상태,
      })),
  );

  on('points.get', (_p, pr) => {
    const me = self(pr);
    return { 적립금: me.적립금 ?? 0, 등급: me.등급 ?? '일반' };
  });

  return handlers;
}

/** 입력 규격 검사를 지난 글자 · 숫자 값. 값이 없으면 기본값이다. */
function textOf(value: unknown, fallback: string): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return fallback;
}
