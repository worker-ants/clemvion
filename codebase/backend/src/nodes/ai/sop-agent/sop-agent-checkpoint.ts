import {
  SOP_RUNNER_STATE_VERSION,
  readSopRunnerState,
  type SopRunnerState,
} from '../../../modules/sop/runner';
import type { TurnDebugEntry } from '../../../shared/llm-tracing/llm-call-record';
import {
  CARRIED_OVER_FIELD,
  isCarriedOverTurn,
} from '../../core/first-turn-input';
import {
  carriedMessageField,
  readCarriedMessage,
  type CarriedMessage,
} from '../shared/customer-message-carry';

/**
 * SOP 에이전트 노드의 재개 체크포인트 필드([SOP 에이전트 노드 — 실행 「재개 체크포인트」](CLE-NODE-SOP-EXEC#재개-체크포인트)).
 * 엔진의 `buildResumeCheckpoint` 가 `_resumeState` 에 `sopStateVersion` 이 있을 때만 이 키들을 옮긴다.
 *
 * 넣지 않는 것은 실행 식별 필드 · principal · 연결 맵 · 모델 설정 · 절차집 본문 · 자격 증명이다. 재개할 때
 * 엔진(`buildRetryReentryState`)이 실행 입력과 노드 설정에서 다시 만든다.
 */
export const SOP_CHECKPOINT_KEYS = [
  'sopStateVersion',
  'state',
  'sessionId',
  'tokens',
  'turnDebugHistory',
] as const;

/** 고객 메시지를 이어받았을 때만 있는 체크포인트 필드. 뜻과 수명은 {@link SopCheckpoint} 에 적는다. */
export const SOP_CARRY_CHECKPOINT_KEYS = [
  CARRIED_OVER_FIELD,
  'carriedMessage',
] as const;

/** `meta.turnDebug` 와 체크포인트 `turnDebugHistory` 에 남기는 최근 턴 수 */
export const SOP_TURN_DEBUG_HISTORY_LIMIT = 50;

/** 노드 진입부터 쌓은 토큰. 응답을 받은 LLM 호출만 더한다. */
export interface SopTokenTotals {
  input: number;
  output: number;
  total: number;
  thinking: number;
}

export const EMPTY_SOP_TOKENS: Readonly<SopTokenTotals> = Object.freeze({
  input: 0,
  output: 0,
  total: 0,
  thinking: 0,
});

/** 체크포인트에서 꺼낸 SOP 필드. 형식이 맞지 않으면 {@link readSopCheckpoint} 가 null 을 돌려준다. */
export interface SopCheckpoint {
  state: SopRunnerState;
  sessionId: string;
  tokens: SopTokenTotals;
  turnDebugHistory: TurnDebugEntry[];
  /**
   * 이어받은 메시지로 첫 턴을 돌리는 중이면 참. 엔진이 첫 턴을 시작할 때 더하고 그 턴이 대기나 포트로 끝나면 뺀다. 그 턴의
   * 크래시 재구동과 에러 뒤 재시도에는 남아 있어 고객 메시지를 다시 쌓지 않는다.
   */
  [CARRIED_OVER_FIELD]?: boolean;
  /**
   * 이 실행에서 이 노드가 마지막으로 이어받은 고객 메시지. 첫 진입에서 앞 방문의 값을 읽고 새로 이어받으면 바꾼다. 노드가 끝날
   * 때까지 유지하고 끝난 출력에 남긴다.
   */
  carriedMessage?: CarriedMessage;
}

/** `_resumeState` 에서 체크포인트로 옮길 SOP 필드만 고른다. 없는 키는 싣지 않는다. */
export function pickSopCheckpointFields(
  resumeState: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of [...SOP_CHECKPOINT_KEYS, ...SOP_CARRY_CHECKPOINT_KEYS]) {
    if (resumeState[key] !== undefined) out[key] = resumeState[key];
  }
  return out;
}

/**
 * 재개 상태의 SOP 필드를 읽는다. `sopStateVersion` 이 지금 runner 상태 형식과 다르거나 상태 · 대화 ID 를 읽을 수
 * 없으면 null 이다. 엔진은 null 이면 턴을 돌리지 않고 재개를 거절한다([턴 처리](CLE-NODE-SOP-EXEC#턴-처리) 1단계).
 */
export function readSopCheckpoint(
  resumeState: Record<string, unknown>,
): SopCheckpoint | null {
  if (resumeState.sopStateVersion !== SOP_RUNNER_STATE_VERSION) return null;
  const state = readSopRunnerState(resumeState.state);
  if (!state) return null;
  const sessionId = resumeState.sessionId;
  if (typeof sessionId !== 'string' || sessionId === '') return null;
  return {
    state,
    sessionId,
    tokens: readTokens(resumeState.tokens),
    turnDebugHistory: Array.isArray(resumeState.turnDebugHistory)
      ? (resumeState.turnDebugHistory as TurnDebugEntry[]).slice(
          -SOP_TURN_DEBUG_HISTORY_LIMIT,
        )
      : [],
    ...(isCarriedOverTurn(resumeState) ? { [CARRIED_OVER_FIELD]: true } : {}),
    ...carriedMessageField(readCarriedMessage(resumeState.carriedMessage)),
  };
}

function readTokens(raw: unknown): SopTokenTotals {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_SOP_TOKENS };
  const value = raw as Record<string, unknown>;
  const num = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
  return {
    input: num(value.input),
    output: num(value.output),
    total: num(value.total),
    thinking: num(value.thinking),
  };
}
