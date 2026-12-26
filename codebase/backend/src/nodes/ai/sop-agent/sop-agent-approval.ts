/**
 * SOP 에이전트 노드의 턴이 승인 요청에 남길 것. 정본은 NERV `CLE-SOP-APPROVAL` 「저장과 반영」 · 「남은 요청 닫기」다.
 *
 * 노드는 DB 를 쓰지 않는다. 턴 결과의 `approvals` 를 핸들러 반환의 내부 필드({@link SOP_APPROVAL_TURN_FIELD})에 싣고
 * 엔진이 재개 체크포인트나 마지막 노드 출력을 저장하는 트랜잭션에서 저장한다
 * (`modules/execution-engine/utils/sop-agent-engine.ts`).
 */
import type { SopApprovalTurnWrite } from '../../../modules/sop/approval/sop-approval-request.store';
import type {
  SopRunnerState,
  SopTurnApprovals,
} from '../../../modules/sop/runner';
import { stringOf } from './sop-agent-state';

/**
 * 핸들러 반환의 최상위 내부 필드. 엔진의 출력 정규화(`adaptHandlerReturn`)는 모르는 최상위 필드를 버리므로 노드 출력 ·
 * 캐시 · DB 에 남지 않는다.
 */
export const SOP_APPROVAL_TURN_FIELD = '_sopApprovals';

/** 대기로 이어지는 턴의 저장 값을 싣는다. 승인 요청과 상관없는 턴이면 반환을 그대로 둔다. */
export function attachWaitingApprovals<T extends object>(
  output: T,
  resumeState: Record<string, unknown>,
  turn: {
    approvals: SopTurnApprovals | undefined;
    before: SopRunnerState;
    after: SopRunnerState;
  },
): T {
  // 남길 것이 없는 턴이라도 기다리는 요청 건이 있으면 싣는다. 멈춘 턴을 새 노드 실행으로 다시 돌린 뒤 저장이 요청 행의
  // 노드 실행 ID 를 새 값으로 맞추지 않으면 결정 신호가 옛 노드 실행을 가리켜 재개하지 못한다.
  if (
    !turn.approvals &&
    !awaitsApproval(turn.before) &&
    !awaitsApproval(turn.after)
  ) {
    return output;
  }
  return withApprovalTurn(output, resumeState, {
    requested: turn.approvals?.requested ?? [],
    settled: turn.approvals?.settled ?? [],
    nodeEnded: false,
  });
}

/**
 * 노드가 끝나는 턴의 저장 값을 싣는다. 남은 요청을 닫아야 하므로 `approvals` 가 없어도 늘 싣는다. 체크포인트를 읽지 못해
 * 기다리는 요청 건이 있는지 모를 때도 닫는다.
 */
export function attachEndedApprovals<T extends object>(
  output: T,
  resumeState: Record<string, unknown>,
  approvals?: SopTurnApprovals,
): T {
  return withApprovalTurn(output, resumeState, {
    requested: approvals?.requested ?? [],
    settled: approvals?.settled ?? [],
    nodeEnded: true,
  });
}

function awaitsApproval(state: SopRunnerState): boolean {
  return state.cases.some((item) => item.status === 'awaiting_approval');
}

function withApprovalTurn<T extends object>(
  output: T,
  resumeState: Record<string, unknown>,
  turn: Pick<SopApprovalTurnWrite, 'requested' | 'settled' | 'nodeEnded'>,
): T {
  const write: SopApprovalTurnWrite = {
    executionId: stringOf(resumeState.executionId) ?? '',
    nodeExecutionId: stringOf(resumeState.nodeExecutionId) ?? '',
    nodeId: stringOf(resumeState.nodeId) ?? '',
    workspaceId: stringOf(resumeState.workspaceId) ?? '',
    dryRun: resumeState.dryRun === true,
    ...turn,
  };
  return { ...output, [SOP_APPROVAL_TURN_FIELD]: write };
}
