import type {
  OperationOpTarget,
  OpTarget,
} from '../../../nodes/integration/_ops/integration-ops.types';

/**
 * Cafe24 클레임 상태 확인의 판정. 정본은 NERV `CLE-SOP-TOOL-SERVICE` 「클레임 상태 확인」이다.
 * 클레임 생성 operation 의 주 호출 전에 주문 품목 목록을 읽어 대상 품목이 이미 접수됐는지 본다.
 * 이 모듈은 판정만 한다. 호출 기록 · 연결 · 신호는 실행기(`SopToolExecutor`)가 다룬다.
 */

/**
 * Cafe24 클레임 생성 operation 여섯. 고객 요청을 접수하는 요청 operation 셋과 주문 상태를 바로 바꾸는 직접 처리
 * operation 셋이다. 여섯 모두 주 호출 전에 상태를 확인한다.
 */
export const CAFE24_CLAIM_CREATE_OPERATIONS: ReadonlySet<string> = new Set([
  'cancellationrequests_create',
  'returnrequests_create',
  'exchangerequests_create_bulk',
  'order_cancellation_create',
  'order_return_create',
  'order_exchange_create',
]);

/** 상태 확인에 쓰는 operation. 여섯 operation 모두 주문 품목 목록 하나로 확인한다. */
export const CLAIM_STATE_CHECK_OPERATION = 'order_items_list';

/** 이미 접수된 것으로 보는 품목 `status_code` 값. */
const CLAIMED_STATUS_CODES: ReadonlySet<string> = new Set([
  'C1',
  'C2',
  'C3',
  'E1',
]);

/** 이미 접수된 것으로 보는 품목 `order_status` 의 첫 글자. 취소 · 반품 · 교환 계열이다. */
const CLAIMED_ORDER_STATUS = /^[CRE]/;

/** 상태 확인이 필요한 주 호출인가. Cafe24 클레임 생성 operation 이면 그렇다. */
export function isCafe24ClaimCreate(
  target: OpTarget,
): target is OperationOpTarget {
  return (
    target.service === 'cafe24' &&
    CAFE24_CLAIM_CREATE_OPERATIONS.has(target.operationId)
  );
}

/**
 * 상태 확인 operation 입력. 주문번호는 주 호출 입력의 `order_id` 다. 주 호출에 쇼핑몰 번호(`shop_no`)를
 * 적었으면 같은 쇼핑몰의 품목을 읽도록 함께 넘긴다. 없으면 두 operation 모두 기본값 1 이다.
 *
 * 주 호출 입력에 `order_id` 가 없으면 키를 빼고 넘긴다. 실행 층이 경로 인자를 채우지 못해 보내기 전에 실패하고,
 * 실행기는 그 실패를 상태 확인 실패로 분류한다.
 */
export function claimStateCheckParams(
  mainParams: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  if (mainParams.order_id !== undefined) params.order_id = mainParams.order_id;
  if (mainParams.shop_no !== undefined) params.shop_no = mainParams.shop_no;
  return params;
}

/**
 * 대상 품목 코드. 주 호출 입력 `items[].order_item_code` 에 있는 코드들이다.
 *
 * `null` 이면 주문의 모든 품목이 대상이다. `items` 가 없거나 비었을 때와, 품목 코드가 없는 원소가 하나라도
 * 있을 때다. 코드가 없는 원소는 어느 품목을 가리키는지 알 수 없어서 넓게 본다.
 */
export function claimTargetItemCodes(
  mainParams: Readonly<Record<string, unknown>>,
): ReadonlySet<string> | null {
  const items = mainParams.items;
  if (!Array.isArray(items) || items.length === 0) return null;
  const codes = new Set<string>();
  for (const item of items) {
    const code = itemCode(item);
    if (code === null) return null;
    codes.add(code);
  }
  return codes;
}

/** 품목 하나가 이미 클레임에 들어갔는가(「클레임 상태 확인」 4번 표). */
export function itemAlreadyClaimed(
  item: Readonly<Record<string, unknown>>,
): boolean {
  const { claim_code: claimCode, order_status: orderStatus } = item;
  if (claimCode !== undefined && claimCode !== null) {
    if (typeof claimCode !== 'string' || claimCode.trim() !== '') return true;
  }
  if (
    typeof orderStatus === 'string' &&
    CLAIMED_ORDER_STATUS.test(orderStatus)
  ) {
    return true;
  }
  const statusCode = item.status_code;
  return typeof statusCode === 'string' && CLAIMED_STATUS_CODES.has(statusCode);
}

/**
 * 상태 확인 응답의 판정.
 *
 * - `clear`: 대상 품목 가운데 이미 접수된 것이 없다. 주 호출을 보낸다.
 * - `already_applied`: 대상 품목 하나 이상이 이미 접수됐다.
 * - `malformed`: 응답에 품목 목록 `items` 배열이 없거나 원소가 객체가 아니다. 판정할 수 없다.
 *
 * 대상 품목 코드가 응답에 없으면 그 코드로는 막지 않는다. 남은 판단은 주 호출의 응답이 한다.
 *
 * @param body 실행 층이 돌려준 `order_items_list` 응답 본문.
 * @param targets `claimTargetItemCodes` 의 결과. `null` 이면 모든 품목을 본다.
 */
export function judgeClaimState(
  body: unknown,
  targets: ReadonlySet<string> | null,
): 'clear' | 'already_applied' | 'malformed' {
  if (!isRecord(body) || !Array.isArray(body.items)) return 'malformed';
  let applied = false;
  for (const item of body.items as unknown[]) {
    if (!isRecord(item)) return 'malformed';
    if (applied) continue;
    if (targets !== null) {
      const code = itemCode(item);
      if (code === null || !targets.has(code)) continue;
    }
    applied = itemAlreadyClaimed(item);
  }
  return applied ? 'already_applied' : 'clear';
}

/** 품목 코드. 문자열이나 숫자이고 비어 있지 않을 때만 쓴다. 숫자는 글자로 바꿔 견준다. */
function itemCode(item: unknown): string | null {
  if (!isRecord(item)) return null;
  const code = item.order_item_code;
  if (typeof code === 'number' && Number.isFinite(code)) return String(code);
  if (typeof code === 'string' && code.trim() !== '') return code;
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
