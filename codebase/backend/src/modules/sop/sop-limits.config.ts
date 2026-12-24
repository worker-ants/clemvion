import { SOP_RUNNER_DEFAULT_LIMITS } from './runner/sop-runner-limits';
import type { SopRunnerLimits } from './runner/sop-runner.types';

/**
 * SOP 한도 가운데 서버 설정(환경 변수)으로 정하는 여덟 개를 읽는다. 근거: NERV `CLE-SOP-TURN-RESIL` 「한도」 · 「서버 설정의 값」.
 *
 * runner 모듈은 환경 변수를 읽지 않는다. SOP 에이전트 노드가 이 값을 턴 맥락의 `limits` 로 넘긴다. 골든셋 평가는
 * 시나리오에 적은 한도만 넘기므로 실행하는 곳의 환경 변수와 무관하다.
 */

/** 서버 설정으로 정하는 한도. 나머지 셋(전이 수 · 최대 턴 · 도구 시한)은 노드 설정이다. */
export type SopServerLimits = Omit<
  SopRunnerLimits,
  'maxTransitionsPerTurn' | 'maxTurns' | 'toolTimeoutSec'
>;

type Env = Record<string, string | undefined>;

/**
 * 한도마다 읽는 환경 변수와 받는 최솟값. `0` 은 재진입 수에서만 뜻이 있다(한 번도 되돌아가지 않는다).
 * 나머지는 `0` 이면 요청을 하나도 처리하지 못하거나 뜻이 뒤집혀서 1 부터 받는다.
 */
const SERVER_LIMIT_ENV: Readonly<
  Record<keyof SopServerLimits, { name: string; min: 0 | 1 }>
> = {
  maxLlmCallsPerTurn: { name: 'SOP_MAX_LLM_CALLS_PER_TURN', min: 1 },
  maxLlmCallsPerSession: { name: 'SOP_MAX_LLM_CALLS_PER_SESSION', min: 1 },
  maxReentries: { name: 'SOP_MAX_REENTRIES', min: 0 },
  maxReasks: { name: 'SOP_MAX_REASKS', min: 1 },
  maxActiveCases: { name: 'SOP_MAX_ACTIVE_CASES', min: 1 },
  candidateClassifyLimit: { name: 'SOP_CANDIDATE_CLASSIFY_LIMIT', min: 1 },
  relationMaxHops: { name: 'SOP_RELATION_MAX_HOPS', min: 1 },
  historyMessages: { name: 'SOP_HISTORY_MESSAGES', min: 1 },
};

/** 최솟값 이상의 정수만 받고 나머지(빈 값 포함)는 runner 의 기본값을 쓴다. */
function readLimit<K extends keyof SopServerLimits>(
  env: Env,
  limit: K,
): SopServerLimits[K] | number {
  const { name, min } = SERVER_LIMIT_ENV[limit];
  const fallback = SOP_RUNNER_DEFAULT_LIMITS[limit];
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= min ? value : fallback;
}

/** 서버 설정 한도 여덟 개. 호출마다 읽어서 테스트가 값을 바꿀 수 있다. */
export function sopServerLimits(env: Env = process.env): SopServerLimits {
  return {
    maxLlmCallsPerTurn: readLimit(env, 'maxLlmCallsPerTurn'),
    maxLlmCallsPerSession: readLimit(env, 'maxLlmCallsPerSession'),
    maxReentries: readLimit(env, 'maxReentries'),
    maxReasks: readLimit(env, 'maxReasks'),
    maxActiveCases: readLimit(env, 'maxActiveCases'),
    candidateClassifyLimit: readLimit(env, 'candidateClassifyLimit'),
    relationMaxHops: readLimit(env, 'relationMaxHops'),
    historyMessages: readLimit(env, 'historyMessages'),
  };
}

/**
 * 개념에서 관계를 따라가는 깊이. 절차집 승인 검증이 runner 와 같은 값을 쓰려고 이 함수로 읽는다(`CLE-SOP-BOOK-CHECK`
 * 「입력과 범위」).
 */
export function sopRelationMaxHops(env: Env = process.env): number {
  return readLimit(env, 'relationMaxHops');
}
