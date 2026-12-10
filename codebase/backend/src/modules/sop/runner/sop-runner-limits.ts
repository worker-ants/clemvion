/**
 * runner 한도의 기본값과 턴 맥락 값의 병합.
 * 근거: NERV `CLE-SOP-TURN-RESIL` 「한도」.
 */
import { SOP_RELATION_MAX_HOPS_DEFAULT } from '../book';
import type { SopRunnerLimits } from './sop-runner.types';

/**
 * 한도 기본값. 개념 관계 깊이는 승인 검사와 같은 상수를 쓴다. 노드는 같은 설정값을 승인 검사의
 * `relationMaxHops` 와 이 한도에 함께 넘긴다.
 */
export const SOP_RUNNER_DEFAULT_LIMITS: Readonly<SopRunnerLimits> = {
  maxTransitionsPerTurn: 10,
  maxLlmCallsPerTurn: 30,
  maxReentries: 5,
  maxReasks: 2,
  maxActiveCases: 3,
  maxTurns: 30,
  maxLlmCallsPerSession: null,
  toolTimeoutSec: 30,
  candidateClassifyLimit: 20,
  relationMaxHops: SOP_RELATION_MAX_HOPS_DEFAULT,
  historyMessages: 20,
};

/** 턴 맥락의 한도를 기본값 위에 얹는다. `undefined` 인 항목은 기본값을 쓴다. */
export function resolveSopRunnerLimits(
  partial: Partial<SopRunnerLimits> | undefined,
): SopRunnerLimits {
  const limits: SopRunnerLimits = { ...SOP_RUNNER_DEFAULT_LIMITS };
  if (!partial) return limits;
  for (const key of Object.keys(limits) as (keyof SopRunnerLimits)[]) {
    const value = partial[key];
    if (value !== undefined) {
      (limits as unknown as Record<string, unknown>)[key] = value;
    }
  }
  return limits;
}
