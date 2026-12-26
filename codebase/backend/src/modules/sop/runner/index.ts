/**
 * SOP 턴 처리(runner). NestJS 에 기대지 않는 모듈이다. LLM · 절차집 · 도구 · 임베딩 · 추적 · 시계는 포트로 받는다.
 * 근거: NERV `CLE-SOP-TURN` 과 하위 문서(CASE · VALID · HITL · LLM · RESIL).
 */
export { runTurn, type SopTurnResult } from './sop-run-turn';
export {
  classifySopMessage,
  type SopMessageClassification,
  type SopMessageClassifyInput,
  type SopMessageClassifyPorts,
} from './sop-classify-message';
export {
  SopHandoffSignal,
  SopNoApprovedVersionError,
  SopSessionLimitSignal,
  SopTurnAbortedError,
  sopToolCallId,
} from './sop-turn-runtime';
export {
  sopApprovalRequestId,
  type SopApprovalRequestKey,
} from './sop-approval-id';
export {
  SOP_APPROVAL_EXPIRED_TEXT,
  SOP_APPROVAL_REJECTED_TEXT,
  SOP_APPROVAL_WAIT_TEXT,
  SOP_LIMIT_HANDOFF_TEXT,
  SOP_PROVIDER_ERROR_TEXT,
  SOP_SESSION_LIMIT_TEXT,
} from './sop-reply';
export {
  SOP_RUNNER_DEFAULT_LIMITS,
  resolveSopRunnerLimits,
} from './sop-runner-limits';
export {
  SOP_RUNNER_STATE_VERSION,
  createInitialSopRunnerState,
  readSopRunnerState,
  serializeSopRunnerState,
} from './sop-runner-state';
export {
  customerHistoryEntry,
  isConfirmationDecision,
  type SopHistoryInput,
} from './sop-history';
export { rawValues } from './sop-values';
export type { SopTurnStage, SopTurnTimings } from './sop-trace';
export * from './sop-runner.ports';
export * from './sop-runner.types';
