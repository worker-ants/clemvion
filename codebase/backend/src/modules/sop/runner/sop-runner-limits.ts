/**
 * runner 한도의 기본값과 턴 맥락 값의 병합.
 * 근거: NERV `CLE-SOP-TURN-RESIL` 「한도」.
 */
import { SOP_RELATION_MAX_HOPS_DEFAULT } from '../book';
import type { SopRunnerLimits } from './sop-runner.types';

/**
 * 한도 기본값. 서버 설정(환경 변수)은 여기서 읽지 않고 노드가 턴 맥락으로 넘긴다(`../sop-limits.config`). 개념 관계
 * 깊이의 기본값은 승인 검사와 같은 상수다.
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
