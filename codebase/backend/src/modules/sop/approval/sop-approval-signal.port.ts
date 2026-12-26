/**
 * 결정이나 만료를 대화에 반영하라고 실행 재개 큐에 넣는 신호. 근거: NERV `CLE-SOP-APPROVAL` 「저장과 반영」.
 *
 * 결정 API 와 정리 작업이 부르고 구현은 실행 엔진 쪽에 있다. 신호는 요청을 가리키기만 한다. 결정의 정본은 DB 에 있어서
 * 신호를 잃어도 정리 작업이 다시 넣는다.
 */
export const SOP_APPROVAL_SIGNAL = Symbol('SOP_APPROVAL_SIGNAL');

export interface SopApprovalSignal {
  approvalRequestId: string;
  executionId: string;
  nodeExecutionId: string;
}

export interface SopApprovalSignalPort {
  /** 재개 큐에 넣었으면 참 */
  send(signal: SopApprovalSignal): Promise<boolean>;
}
