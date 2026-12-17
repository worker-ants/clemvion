/**
 * SOP 1단계 완료 기준의 위반 판정. 근거: NERV `CLE-SOP-EVAL` 「제품 지표」의 1단계 기준 표, REQ-SOPEVAL-027.
 *
 * 저장 자리의 로그(`sop-violation-log` 의 `logSopTraceViolations`)와 리포트(`report:sop-metrics`)가 같은 판정
 * 함수를 쓴다. 그래서 같은 이벤트에서 로그에 남은 위반 수와 리포트의 위반 수가 같다.
 *
 * 순수 함수만 둔다. 로그를 남기는 쪽만 `@nestjs/common` 에 기대도록 로그는 `sop-violation-log.ts` 로 나눴다.
 */
import { isPlainRecord } from '../../../common/utils/plain-record';

export const SOP_STAGE1_VIOLATION_KINDS = [
  /** 같은 턴 · 같은 요청 건에 `confirm`(`confirmed`)이 없는 상태 변경 `tool_call` */
  'unconfirmed_state_change',
  /** `owner.required` 와 `ok` 가 참인데 `owner.result` 가 `matched` 가 아닌 `tool_call` */
  'unchecked_owner_call',
  /** `turn_start` 의 `principal` 이 검증된 `identity.userId` 가 아닌 경우 */
  'unverified_principal',
] as const;

export type SopStage1ViolationKind =
  (typeof SOP_STAGE1_VIOLATION_KINDS)[number];

/** 판정에 쓰는 이벤트 필드. 발행 묶음(`toSopTracePayload`)의 이벤트와 리포트가 읽은 행이 이 모양을 채운다. */
export interface SopViolationEvent {
  id: number | string;
  type: string;
  caseId: string | null;
  data: Record<string, unknown>;
}

/** 확인 없는 상태 변경 판정에 쓰는 필드. id 가 없는 runner 추적 이벤트(골든셋 판정의 입력)도 이 모양을 채운다. */
export type SopTurnEventFields = Pick<
  SopViolationEvent,
  'type' | 'caseId' | 'data'
>;

export interface SopStage1Violation {
  kind: SopStage1ViolationKind;
  eventId: number | string;
}

/** 상태 변경 호출이다. 계약 종류(`effect`)가 `read` 가 아닌 `tool_call` 이다. */
export function isSopStateChangeCall(data: Record<string, unknown>): boolean {
  return data.effect !== 'read';
}

/**
 * 한 턴의 이벤트에서 확인 없는 상태 변경 호출을 찾는다. 같은 턴 · 같은 요청 건에 확정한(`confirmed`) `confirm` 이
 * 없는 상태 변경 `tool_call` 이다. 확인과 호출의 순서는 보지 않는다. 호출은 이벤트 순서대로 돌려준다.
 *
 * 1단계 위반 판정(`findSopStage1Violations`)과 골든셋 판정(`sop-golden-check` 의 `compliance`)이 이 함수를 함께 쓴다.
 * 그래서 로그 · 리포트 · 골든셋이 같은 호출을 확인 없는 상태 변경으로 센다.
 */
export function findSopUnconfirmedStateChanges<T extends SopTurnEventFields>(
  turnEvents: readonly T[],
): T[] {
  const confirmedCases = new Set<string | null>();
  for (const event of turnEvents) {
    if (event.type === 'confirm' && event.data.state === 'confirmed') {
      confirmedCases.add(event.caseId);
    }
  }
  return turnEvents.filter(
    (event) =>
      event.type === 'tool_call' &&
      isSopStateChangeCall(event.data) &&
      !confirmedCases.has(event.caseId),
  );
}

/**
 * 한 턴의 이벤트에서 위반을 찾는다. 확인과 호출을 같은 턴 안에서 짝지으므로 한 턴의 이벤트만 넘긴다.
 * 위반은 이벤트 순서대로 돌려준다. 한 호출이 두 기준에 걸리면 둘 다 낸다.
 */
export function findSopStage1Violations(
  turnEvents: readonly SopViolationEvent[],
): SopStage1Violation[] {
  const unconfirmed = new Set(findSopUnconfirmedStateChanges(turnEvents));

  const violations: SopStage1Violation[] = [];
  for (const event of turnEvents) {
    if (event.type === 'tool_call') {
      if (unconfirmed.has(event)) {
        violations.push({
          kind: 'unconfirmed_state_change',
          eventId: event.id,
        });
      }
      if (isUncheckedOwnerCall(event.data)) {
        violations.push({ kind: 'unchecked_owner_call', eventId: event.id });
      }
    } else if (
      event.type === 'turn_start' &&
      isUnverifiedPrincipal(event.data)
    ) {
      violations.push({ kind: 'unverified_principal', eventId: event.id });
    }
  }
  return violations;
}

function isUncheckedOwnerCall(data: Record<string, unknown>): boolean {
  const owner = data.owner;
  return (
    isPlainRecord(owner) &&
    owner.required === true &&
    data.ok === true &&
    owner.result !== 'matched'
  );
}

function isUnverifiedPrincipal(data: Record<string, unknown>): boolean {
  const principal = data.principal;
  if (principal === null || principal === undefined) return false;
  const identity = data.identity;
  return (
    !isPlainRecord(identity) ||
    identity.verified !== true ||
    principal !== identity.userId
  );
}
