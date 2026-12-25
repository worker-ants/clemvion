/** 시나리오 테스트가 저장하고 돌려주는 상태 이름. 근거: NERV `CLE-SOP-SCENARIO` 「데이터 모델」 · 「시나리오 실행」. */

export const SOP_SCENARIO_RUN_STATUSES = [
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
] as const;
export type SopScenarioRunStatus = (typeof SOP_SCENARIO_RUN_STATUSES)[number];

/** 시나리오 실행이 `failed` 로 끝난 이유 */
export const SOP_SCENARIO_RUN_FAILURE_REASONS = [
  'draft_changed',
  'embedding_failed',
  'timeout',
  'interrupted',
  'internal_error',
] as const;
export type SopScenarioRunFailureReason =
  (typeof SOP_SCENARIO_RUN_FAILURE_REASONS)[number];

/** 시나리오 하나의 결과. `skipped` 는 시나리오 실행이 먼저 끝나 마치지 못한 것이다. */
export const SOP_SCENARIO_RESULT_STATUSES = [
  'pending',
  'running',
  'passed',
  'failed',
  'unjudged',
  'skipped',
] as const;
export type SopScenarioResultStatus =
  (typeof SOP_SCENARIO_RESULT_STATUSES)[number];

/** 시나리오를 도중에 멈춘 이유 */
export const SOP_SCENARIO_STOP_REASONS = [
  'tool_value_missing',
  'tool_value_invalid',
  'decision_target_missing',
  'model_error',
  'internal_error',
] as const;
export type SopScenarioStopReason = (typeof SOP_SCENARIO_STOP_REASONS)[number];

/** 절차집 하나의 시나리오 수 */
export const SOP_SCENARIO_LIMIT = 50;

/** 시나리오 실행 하나의 상한 */
export const SOP_SCENARIO_RUN_LIMITS = {
  scenarios: 20,
  turns: 100,
  durationMs: 15 * 60_000,
} as const;
