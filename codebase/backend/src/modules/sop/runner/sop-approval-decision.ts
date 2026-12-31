/**
 * 담당자의 결정이나 시한 만료를 요청 건에 반영한다. 근거: NERV `CLE-SOP-APPROVAL` 「결정 턴」, `CLE-SOP-APPROVAL-DATA`
 * 「실행 시작 표시」.
 */
import { type SopCardResponseResult, rejudge } from './sop-action';
import { approvalHandoffDetail, endWaitingCase } from './sop-approval';
import { setStatus } from './sop-case-state';
import type { SopApprovalRecord } from './sop-runner.ports';
import type {
  SopApprovalSettled,
  SopCase,
  SopTurnInput,
} from './sop-runner.types';
import { SopHandoffSignal, type SopTurnRuntime } from './sop-turn-runtime';

export type SopApprovalInput = Extract<SopTurnInput, { kind: 'approval' }>;

/** 승인 요청 행을 읽는다. 행이나 포트가 없어도 결정은 입력에 있으므로 멈추지 않는다. */
export async function readApproval(
  rt: SopTurnRuntime,
  approvalRequestId: string,
): Promise<SopApprovalRecord | null> {
  return (await rt.ports.approvals?.read(approvalRequestId)) ?? null;
}

/**
 * 앞선 결정 턴이 이미 도구를 부르고 남긴 처리 결과. 실행한 뒤 응답 작성이 실패하면 상태는 턴 전으로 돌아가지만 이 값은
 * 행에 남는다. 실행을 시작했다고 저장하고 결과를 저장하기 전에 멈췄으면 `unknown` 이다. 부른 적이 없으면 null 이다.
 */
function resultOfEarlierCall(
  row: SopApprovalRecord | null,
): SopApprovalSettled['result'] {
  if (!row) return null;
  if (row.result === null) return row.actionStarted ? 'unknown' : null;
  return row.result === 'executed' ||
    row.result === 'failed' ||
    row.result === 'unknown'
    ? row.result
    : null;
}

/**
 * 앞선 결정 턴의 쓰기가 끝났거나 끝났을 수 있는가. 그러면 다시 판정하지 않는다. 거절로 바꾸면 끝난 쓰기를 하지 않은
 * 것으로 답하게 된다. 실패한 쓰기는 반영된 것이 없으므로 처음 실행할 때처럼 다시 판정한다. 다시 연 요청에서 실행 시작
 * 표시를 지우는 `reopenSopApprovalsForRetry` 의 조건과 짝이다.
 */
export function mayHaveBeenDone(row: SopApprovalRecord | null): boolean {
  const earlier = resultOfEarlierCall(row);
  return earlier === 'executed' || earlier === 'unknown';
}

/** 결정을 이 턴이 반영할 것으로 적고 요청 건의 사본을 고친다. */
export function beginDecision(
  rt: SopTurnRuntime,
  item: SopCase,
  input: SopApprovalInput,
  row: SopApprovalRecord | null,
): void {
  rt.approvals.applied = {
    approvalRequestId: input.approvalRequestId,
    item,
    actionId: item.pendingAction!.id,
    decision: input.decision,
    customerMessage: input.customerMessage,
    resultWithoutCall:
      input.decision === 'approved'
        ? (resultOfEarlierCall(row) ?? 'not_run')
        : null,
  };
  item.approval = {
    ...item.approval!,
    status: input.decision,
    decidedAt: row?.decidedAt ?? null,
  };
}

/**
 * 결정 하나를 반영한다. 거절은 요청 건을 끝내고 만료는 담당자에게 넘긴다. 승인은 고객 역할과 조건을 저장된 값으로 다시
 * 판정한 뒤 실행으로 보낸다.
 */
export async function applyDecision(
  rt: SopTurnRuntime,
  item: SopCase,
  input: SopApprovalInput,
): Promise<SopCardResponseResult> {
  const pending = item.pendingAction!;
  const waiting = item.approval;
  const row = await readApproval(rt, input.approvalRequestId);
  beginDecision(rt, item, input, row);
  if (input.decision === 'rejected') {
    endWaitingCase(rt, item);
    return 'ended';
  }
  if (input.decision === 'expired') {
    throw new SopHandoffSignal(
      'approval_required',
      item.id,
      approvalHandoffDetail(pending, 'expired'),
    );
  }
  const procedure = rt.procedure(pending.procedureId);
  if (mayHaveBeenDone(row)) {
    // 같은 실행 키로 불러 저장된 결과를 돌려받는다.
    if (procedure?.action?.toolId !== pending.toolContractId) {
      throw cannotRun(item, pending);
    }
    setStatus(rt, item, 'active');
    return 'execute';
  }
  if (!procedure) throw cannotRun(item, pending);
  const judged = rejudge(rt, item, procedure);
  if (judged !== 'ok') return judged === 'entered' ? 'moved' : 'blocked';
  const started =
    (await rt.ports.approvals?.markActionStarted(input.approvalRequestId)) ??
    false;
  if (!started) {
    // 앞선 결정 턴이 실행하지 않기로 한 요청이다. 이제 실행할 수 있어도 저장된 처리 결과는 바꾸지 못하므로 넘긴다.
    if (row?.result === 'not_run') throw cannotRun(item, pending);
    rt.approvals.applied = null;
    rt.approvals.notStartedCaseId = item.id;
    item.approval = waiting;
    return 'blocked';
  }
  setStatus(rt, item, 'active');
  return 'execute';
}

function cannotRun(
  item: SopCase,
  pending: NonNullable<SopCase['pendingAction']>,
): SopHandoffSignal {
  return new SopHandoffSignal(
    'approval_required',
    item.id,
    approvalHandoffDetail(pending),
  );
}
