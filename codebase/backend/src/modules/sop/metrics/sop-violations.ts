/**
 * SOP 1단계 완료 기준의 위반 판정과 위반 로그.
 * 근거: NERV `CLE-SOP-EVAL` 「제품 지표」의 1단계 기준 표, REQ-SOPEVAL-027.
 *
 * 저장 자리의 로그(`logSopTraceViolations`)와 리포트(`report:sop-metrics`)가 같은 판정 함수를 쓴다.
 * 그래서 같은 이벤트에서 로그에 남은 위반 수와 리포트의 위반 수가 같다.
 */
import { Logger } from '@nestjs/common';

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

export interface SopStage1Violation {
  kind: SopStage1ViolationKind;
  eventId: number | string;
}

/** 상태 변경 호출이다. 계약 종류(`effect`)가 `read` 가 아닌 `tool_call` 이다. */
export function isSopStateChangeCall(data: Record<string, unknown>): boolean {
  return data.effect !== 'read';
}

/**
 * 한 턴의 이벤트에서 위반을 찾는다. 확인과 호출을 같은 턴 안에서 짝지으므로 한 턴의 이벤트만 넘긴다.
 * 위반은 이벤트 순서대로 돌려준다. 한 호출이 두 기준에 걸리면 둘 다 낸다.
 */
export function findSopStage1Violations(
  turnEvents: readonly SopViolationEvent[],
): SopStage1Violation[] {
  // 골든셋 판정(`sop-golden-check` 의 확인 없는 상태 변경)과 같은 규칙이다. 확인과 호출의 순서는 보지 않는다.
  const confirmedCases = new Set<string | null>();
  for (const event of turnEvents) {
    if (event.type === 'confirm' && event.data.state === 'confirmed') {
      confirmedCases.add(event.caseId);
    }
  }

  const violations: SopStage1Violation[] = [];
  for (const event of turnEvents) {
    if (event.type === 'tool_call') {
      if (
        isSopStateChangeCall(event.data) &&
        !confirmedCases.has(event.caseId)
      ) {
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
  const owner = asRecord(data.owner);
  return (
    owner !== null &&
    owner.required === true &&
    data.ok === true &&
    owner.result !== 'matched'
  );
}

function isUnverifiedPrincipal(data: Record<string, unknown>): boolean {
  const principal = data.principal;
  if (principal === null || principal === undefined) return false;
  const identity = asRecord(data.identity);
  return identity?.verified !== true || principal !== identity.userId;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 저장이 커밋된 한 노드 실행의 추적 묶음. `SopTracePayload` 가 이 모양을 채운다. */
export interface SopViolationSource {
  nodeExecutionId: string;
  events: readonly (SopViolationEvent & { turnIndex: number })[];
}

const violationLogger = new Logger('SopViolation');

/**
 * 커밋된 추적 묶음의 위반을 위반마다 error 로그 한 줄로 남기고 그 수를 돌려준다.
 *
 * 로그에는 위반 종류 · 실행 id · 노드 실행 id · 이벤트 id 만 싣는다. 요청 건 id · principal · 인자 값 같은
 * 고객 식별값과 자격 증명은 싣지 않는다(Task `CLE-T-8PSGT0` 경계). 판정이 실패해도 던지지 않는다.
 * 부르는 쪽이 이미 커밋한 저장과 그 뒤의 발행을 막지 않기 위해서다.
 */
export function logSopTraceViolations(
  executionId: string,
  source: SopViolationSource,
  logger: Pick<Logger, 'error'> = violationLogger,
): number {
  try {
    let count = 0;
    for (const turnEvents of groupByTurn(source.events)) {
      for (const violation of findSopStage1Violations(turnEvents)) {
        logger.error(
          `SOP stage-1 violation kind=${violation.kind} executionId=${executionId} nodeExecutionId=${source.nodeExecutionId} eventId=${violation.eventId}`,
        );
        count++;
      }
    }
    return count;
  } catch (err) {
    logger.error(
      `SOP stage-1 violation check failed executionId=${executionId} nodeExecutionId=${source.nodeExecutionId}`,
      err instanceof Error ? (err.stack ?? err.message) : String(err),
    );
    return 0;
  }
}

function groupByTurn<T extends { turnIndex: number }>(
  events: readonly T[],
): T[][] {
  const turns = new Map<number, T[]>();
  for (const event of events) {
    const turn = turns.get(event.turnIndex);
    if (turn) turn.push(event);
    else turns.set(event.turnIndex, [event]);
  }
  return [...turns.values()];
}
