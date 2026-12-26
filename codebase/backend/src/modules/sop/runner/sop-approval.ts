/**
 * 고객 요청 승인의 대기: 승인 요청 만들기, 기다리는 카드의 응답, 요청 닫기, 턴 결과와 추적에 싣기.
 * 담당자의 결정을 반영하는 쪽은 `sop-approval-decision.ts` 다. 절차집 승인과 다른 승인이다.
 * 근거: NERV `CLE-SOP-APPROVAL` 「승인 대기」 「대화가 끝날 때」, `CLE-SOP-APPROVAL-DATA` 「상태」.
 */
import type { CompiledProcedure } from '../book';
import { sopApprovalRequestId } from './sop-approval-id';
import { setStatus } from './sop-case-state';
import type { SopApprovalRecord } from './sop-runner.ports';
import type {
  SopApprovalActionCopy,
  SopApprovalCloseReason,
  SopApprovalSettled,
  SopCase,
  SopPendingAction,
  SopTurnApprovals,
  SopTurnInput,
} from './sop-runner.types';
import type { SopAppliedApproval, SopTurnRuntime } from './sop-turn-runtime';
import { namedActionParams } from './sop-value-names';
import { rawValue } from './sop-values';

/** `approval_required` 넘김의 `detail`. 승인을 기다리다 넘기면 기다림이 끝난 까닭을 함께 싣는다. */
export function approvalHandoffDetail(
  pending: SopPendingAction,
  approvalEndedBy?: 'expired' | 'max_turns',
): Record<string, unknown> {
  return {
    procedureId: pending.procedureId,
    level: pending.level,
    raisedBy: pending.raisedBy,
    ...(approvalEndedBy ? { approvalEndedBy } : {}),
  };
}

/* ─────────── 시작 ─────────── */

/**
 * 고객이 확정한 action 의 승인 요청을 만들고 담당자의 결정을 기다린다. 기다릴 수 없으면 거짓을 돌려준다. 같은 ID 의
 * 요청이 이미 결정됐으면 그 결정은 앞선 대화의 것이라 이어 쓰지 않는다. 닫힌 요청은 다시 연다.
 */
export async function startApprovalWait(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
  pending: SopPendingAction,
): Promise<boolean> {
  const config = rt.ctx.approvalWait;
  const port = rt.ports.approvals;
  if (!config || !port) return false;
  const approvalRequestId = sopApprovalRequestId({
    executionId: rt.ctx.executionId,
    nodeId: rt.ctx.nodeId,
    caseId: item.id,
    actionId: pending.id,
  });
  if (isDecided(await port.read(approvalRequestId))) return false;
  item.approval = {
    approvalRequestId,
    status: 'pending',
    requestedAt: rt.ports.clock.now().toISOString(),
    decidedAt: null,
  };
  rt.approvals.requested.push({
    approvalRequestId,
    caseId: item.id,
    actionId: pending.id,
    bookId: rt.version.bookId,
    bookVersion: pending.version,
    action: actionCopy(rt, item, procedure, pending),
    approverRole: config.approverRole,
    timeoutHours: config.timeoutHours,
  });
  rt.approvals.touched.set(approvalRequestId, {
    caseId: item.id,
    status: 'pending',
  });
  setStatus(rt, item, 'awaiting_approval');
  return true;
}

/** 담당자에게 보일 사본. 값은 고객이 카드에서 본 이름으로 싣고, 카드에 숨긴 내부용 값도 담는다. */
function actionCopy(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
  pending: SopPendingAction,
): SopApprovalActionCopy {
  const params = namedActionParams(rt, item, procedure.id, pending.params);
  return {
    procedureId: procedure.id,
    procedureLabel: procedure.label,
    toolContractId: pending.toolContractId,
    toolLabel:
      rt.tool(pending.toolContractId)?.description?.trim() ||
      pending.toolContractId,
    effect: pending.effect,
    api: pending.api ?? null,
    params: Object.entries(params).map(([name, param]) => ({
      name,
      label: param.label,
      value: structuredClone(rawValue(param)),
      source: param.source,
      internal: param.internal === true,
    })),
    checks: structuredClone(pending.checks),
  };
}

function isDecided(row: SopApprovalRecord | null): boolean {
  return row !== null && row.status !== 'pending' && row.status !== 'closed';
}

/* ─────────── 기다리는 동안 ─────────── */

/** 그 승인 요청의 결정을 기다리는 요청 건 */
export function caseAwaiting(
  cases: readonly SopCase[],
  approvalRequestId: string,
): SopCase | undefined {
  return cases.find(
    (item) =>
      item.status === 'awaiting_approval' &&
      item.pendingAction !== null &&
      item.approval?.approvalRequestId === approvalRequestId,
  );
}

/**
 * 기다리는 카드의 응답. 취소만 받는다. 이 필드를 모르는 화면이 보낸 확정 · 수정은 실행하거나 값을 바꾸지 않고 카드를 다시
 * 보인다. 담당자가 먼저 결정했으면 취소도 받지 않는다. 그 결정은 결정 턴이 반영한다.
 */
export async function respondToWaitingCard(
  rt: SopTurnRuntime,
  item: SopCase,
  input: Extract<SopTurnInput, { kind: 'confirmation' }>,
): Promise<void> {
  const pending = item.pendingAction;
  if (
    pending &&
    input.decision === 'cancel' &&
    input.actionId === pending.id &&
    input.version === pending.version
  ) {
    const closed = await closeRequest(rt, item, 'customer_cancelled');
    if (closed !== null) {
      cancelWaitingCase(rt, item, pending);
      return;
    }
  }
  rt.trace.emit('confirm', item.id, {
    procedureId: pending?.procedureId,
    actionId: input.actionId,
    version: input.version,
    state: 'stale',
  });
}

/** 고객의 취소를 받아 요청 건을 끝낸다. 승인 요청은 이미 닫혔다. */
export function cancelWaitingCase(
  rt: SopTurnRuntime,
  item: SopCase,
  pending: SopPendingAction,
): void {
  rt.trace.emit('confirm', item.id, {
    procedureId: pending.procedureId,
    actionId: pending.id,
    version: pending.version,
    state: 'cancelled',
  });
  endWaitingCase(rt, item);
}

/** 실행하지 않고 요청 건을 `cancelled` 로 끝낸다. 고객의 취소와 담당자의 거절이 함께 쓴다. */
export function endWaitingCase(rt: SopTurnRuntime, item: SopCase): void {
  item.pendingAction = null;
  rt.releaseLocks(item.id);
  setStatus(rt, item, 'cancelled');
}

/**
 * 승인 요청을 바로 닫고 닫힌 까닭을 돌려준다. 담당자가 먼저 결정했으면 그대로 두고 null 을 돌려준다.
 *
 * 턴이 저장되기 전에 멈춰 다시 돌면 행은 이미 닫혀 있다. 그때는 저장된 까닭을 돌려줘 앞선 처리와 같게 이어 간다. 행이
 * 없으면 닫을 것이 없으니 닫은 것으로 본다.
 */
export async function closeRequest(
  rt: SopTurnRuntime,
  item: SopCase,
  reason: 'customer_cancelled' | 'version_changed',
): Promise<SopApprovalCloseReason | null> {
  const approval = item.approval;
  if (!approval) return reason;
  const row =
    (await rt.ports.approvals?.close(approval.approvalRequestId, reason)) ??
    null;
  if (isDecided(row)) return null;
  const closeReason = row?.closeReason ?? reason;
  item.approval = { ...approval, status: 'closed' };
  rt.approvals.touched.set(approval.approvalRequestId, {
    caseId: item.id,
    status: 'closed',
    closeReason,
  });
  return closeReason;
}

/* ─────────── 턴 끝 ─────────── */

/**
 * 반영한 결정의 처리 결과를 요청 건과 추적에 적는다. 넘김 결과가 요청 건을 복사하기 전과 턴 끝에 부른다. 여러 번 불러도
 * 같다.
 */
export function settleApproval(rt: SopTurnRuntime): SopApprovalSettled | null {
  const applied = rt.approvals.applied;
  if (!applied) return null;
  const { approvalRequestId, item, decision } = applied;
  const result = decision === 'approved' ? resultOf(applied) : null;
  if (result !== null && item.approval) item.approval.result = result;
  rt.approvals.touched.set(approvalRequestId, {
    caseId: item.id,
    status: decision,
    ...(result !== null ? { result } : {}),
  });
  return { approvalRequestId, result };
}

/** 승인한 action 의 마지막 실행 기록으로 처리 결과를 정한다. 결과 확인 조회로 성공한 기록은 `ok` 다. */
function resultOf(applied: SopAppliedApproval): SopApprovalSettled['result'] {
  const record = applied.item.actions.findLast(
    (entry) => entry.pendingActionId === applied.actionId,
  );
  if (!record) return applied.resultWithoutCall;
  if (record.ok) return 'executed';
  return record.errorClass === 'unknown_outcome' ? 'unknown' : 'failed';
}

/**
 * 턴 결과의 `approvals`. 남길 것이 없으면 undefined 다. `error` 턴은 상태를 되돌리므로 만들려던 요청을 싣지 않는다. 이미
 * 실행한 action 의 처리 결과는 싣는다.
 */
export function turnApprovals(
  rt: SopTurnRuntime,
  options: { error?: boolean } = {},
): SopTurnApprovals | undefined {
  const settled = settleApproval(rt);
  const requested = options.error ? [] : rt.approvals.requested;
  if (settled === null && requested.length === 0) return undefined;
  return { requested, settled: settled === null ? [] : [settled] };
}

/** 이 턴에 바뀐 승인 요청마다 `approval` 이벤트를 하나 남긴다. */
export function traceApprovals(
  rt: SopTurnRuntime,
  options: { error?: boolean } = {},
): void {
  settleApproval(rt);
  for (const [approvalRequestId, { caseId, ...data }] of rt.approvals.touched) {
    if (options.error && data.status === 'pending') continue;
    rt.trace.emit('approval', caseId, { approvalRequestId, ...data });
  }
}
