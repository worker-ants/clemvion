// 근거: [웹채팅 고객 식별 「트리거 출력 identity」](CLE-WEBCHAT-IDENTITY#트리거-출력-identity)
//
// 웹채팅 인스턴스로 시작한 실행의 입력 최상위 `identity` 모양이다. 웹훅 어댑터(`HooksService`)가 시작 요청 검증
// 결과로만 채운다. `$trigger.identity` 는 `isTriggerIdentity` 로 모양을 확인한 값만 보인다. 채팅 채널 어댑터의 `SetupResult.identity`(봇 계정
// 정보)와는 다른 값이라 타입 이름을 따로 둔다.

import { isPlainRecord } from '../../common/utils/plain-record';

/** 검증에 실패한 사유. 성공한 `identity` 에는 `reason` 키가 없다. */
export const TRIGGER_IDENTITY_FAILURE_REASONS = [
  'disabled',
  'missing',
  'malformed',
  'bad_signature',
  'expired',
  'future',
  'secret_unavailable',
] as const;
export type TriggerIdentityFailureReason =
  (typeof TRIGGER_IDENTITY_FAILURE_REASONS)[number];

/** 회원 ID 출처. 검증에 성공했고 인스턴스에 출처가 있을 때만 값이 있다. */
export interface TriggerIdentitySource {
  service: 'cafe24';
  mallId: string;
}

export interface TriggerIdentity {
  /** `verified` 가 `true` 일 때만 값이 있다. 받은 문자열 그대로다. */
  userId: string | null;
  verified: boolean;
  /** 검증 방식. 같은 입력의 최상위 `method`(HTTP 메서드)와 이름만 같다. */
  method: 'hmac' | null;
  source: TriggerIdentitySource | null;
  /** `verified` 가 `false` 일 때만 있다. */
  reason?: TriggerIdentityFailureReason;
}

/**
 * 최상위 `identity` 키를 뺀 얕은 사본. 객체가 아니거나 그 키가 없으면 받은 값을 그대로 돌려주고, 받은 값은 바꾸지 않는다.
 *
 * `identity` 는 웹훅 어댑터가 웹채팅 시작 검증 결과로만 채우는 칸이다. 호출자가 보낸 같은 이름의 값을 실행 입력에 남기지
 * 않을 때 쓴다. 웹채팅 시작 요청의 `body.identity`(서명 값이 실행 기록에 남지 않게, REQ-WCIDENT-023)와 수동 실행
 * 입력의 `identity`(수동 실행에는 `identity` 가 없다)가 그 경우다.
 */
export function withoutIdentityKey(
  value: Record<string, unknown>,
): Record<string, unknown>;
export function withoutIdentityKey(value: unknown): unknown;
export function withoutIdentityKey(value: unknown): unknown {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    !Object.prototype.hasOwnProperty.call(value, 'identity')
  ) {
    return value;
  }
  const { identity: _removed, ...rest } = value as Record<string, unknown>;
  return rest;
}

/**
 * 값이 {@link TriggerIdentity} 모양인가. `verified` 는 boolean, `method` 와 `source` 는 `null` 이거나 규격 값,
 * `reason` 은 있다면 허용 사유 중 하나여야 한다. 모양만 검사하고 `verified` · `userId` · `reason` 사이의 상호 제약
 * (예: `verified` 가 `true` 면 `userId` 가 문자열)은 보지 않는다. 실행 기록에서 읽은 값을 `$trigger.identity` 로
 * 옮기기 전에 쓴다.
 */
export function isTriggerIdentity(value: unknown): value is TriggerIdentity {
  if (!isPlainRecord(value)) return false;
  const v = value;
  if (typeof v.verified !== 'boolean') return false;
  if (v.userId !== null && typeof v.userId !== 'string') return false;
  if (v.method !== null && v.method !== 'hmac') return false;
  const source = v.source;
  if (source !== null) {
    if (!isPlainRecord(source)) return false;
    if (source.service !== 'cafe24' || typeof source.mallId !== 'string') {
      return false;
    }
  }
  if (
    v.reason !== undefined &&
    !(TRIGGER_IDENTITY_FAILURE_REASONS as readonly unknown[]).includes(v.reason)
  ) {
    return false;
  }
  return true;
}

/**
 * 실행 입력의 최상위 `identity` 를 모양만 확인해 복사한다. {@link isTriggerIdentity} 를 통과하지 못하면 `null` 이다.
 * 검증 성공 · 실패를 가리지 않고 규격 키(`userId` · `verified` · `method` · `source`, 실패면 `reason`)를 값 그대로
 * 옮기고 다른 키는 옮기지 않는다. 엔진이 SOP 에이전트 노드 핸들러 맥락의 `identity` 필드로 넘길 때 쓴다. runner 는 이
 * 값을 `turn_start` 추적에만 싣고 권한 판단에는 쓰지 않는다([SOP 에이전트 노드 「턴 맥락」](CLE-NODE-SOP-EXEC#턴-맥락)).
 */
export function triggerIdentityOf(identity: unknown): TriggerIdentity | null {
  if (!isTriggerIdentity(identity)) return null;
  return {
    userId: identity.userId,
    verified: identity.verified,
    method: identity.method,
    source: identity.source
      ? { service: identity.source.service, mallId: identity.source.mallId }
      : null,
    ...(identity.reason !== undefined ? { reason: identity.reason } : {}),
  };
}

/**
 * 검증된 고객. 엔진이 SOP 에이전트 노드 핸들러 맥락의 `principal` 필드로 넘긴다
 * ([SOP 에이전트 노드 「턴 맥락」](CLE-NODE-SOP-EXEC#턴-맥락)).
 */
export interface VerifiedPrincipal {
  userId: string;
  method: 'hmac';
  /** `identity.source` 를 그대로 옮긴 회원 ID 출처. 출처가 없으면 `null` 이다. */
  source: TriggerIdentitySource | null;
}

/**
 * 실행 입력의 최상위 `identity` 에서 검증된 고객을 만든다. `verified` 가 `true` 이고 회원 ID 가 비지 않은 문자열이며 검증
 * 방식이 `hmac` 일 때만 값을 만들고, 그 밖에는 `null` 이다. 서버가 검증한 결과만 옮기고 요청 본문 · 헤더는 읽지 않는다.
 */
export function verifiedPrincipalOf(
  identity: unknown,
): VerifiedPrincipal | null {
  if (!isTriggerIdentity(identity) || identity.verified !== true) return null;
  if (typeof identity.userId !== 'string' || identity.userId === '') {
    return null;
  }
  if (identity.method !== 'hmac') return null;
  return {
    userId: identity.userId,
    method: 'hmac',
    source: identity.source
      ? { service: identity.source.service, mallId: identity.source.mallId }
      : null,
  };
}
