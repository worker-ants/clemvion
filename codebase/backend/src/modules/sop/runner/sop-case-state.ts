/**
 * 요청 건 상태 술어와 상태 전이 헬퍼. 선택 · 이행 · 응답 · 행동 모듈이 큰 선택 모듈을 거치지 않고 쓰도록 분리했다.
 * 근거: NERV `CLE-SOP-TURN-CASE`.
 */
import { SOP_TERMINAL_CASE_STATUSES, type SopCase } from './sop-runner.types';
import type { SopTurnRuntime } from './sop-turn-runtime';

export function isLive(item: SopCase): boolean {
  return !SOP_TERMINAL_CASE_STATUSES.includes(item.status);
}

/** `idle` 밖의 진행 중 상태 */
export function isInProgress(item: SopCase): boolean {
  return isLive(item) && item.status !== 'idle';
}

/** 담당자의 결정을 기다리는 요청 건. 고객이 먼저 확정한 순서이고 시각이 같으면 요청 건을 만든 순서다. */
export function casesAwaitingApproval(cases: readonly SopCase[]): SopCase[] {
  return cases
    .filter((item) => item.status === 'awaiting_approval')
    .sort((a, b) => confirmedAt(a) - confirmedAt(b));
}

function confirmedAt(item: SopCase): number {
  return Date.parse(item.approval?.requestedAt ?? '') || 0;
}

/** 지금 절차를 아직 고르지 않았거나 마친 절차에 머물러 있다. 다음 진행은 절차 선택부터다. */
export function isSelecting(item: SopCase): boolean {
  return (
    item.procedureId === null || item.completedProcedureId === item.procedureId
  );
}

export function setStatus(
  rt: SopTurnRuntime,
  item: SopCase,
  status: SopCase['status'],
): void {
  rt.setStatus(item, status);
}
