import type { SopAgentEndReason } from '@workflow/ai-end-reason';
import type {
  SopCase,
  SopCaseValue,
  SopHandoffResult,
  SopTraceEvent,
  SopTurnResult,
} from '../../../modules/sop/runner';
import type {
  LlmCallRecord,
  TurnDebugEntry,
} from '../../../shared/llm-tracing/llm-call-record';
import type { VerifiedPrincipal } from '../../core/trigger-identity';
import {
  SOP_TURN_DEBUG_HISTORY_LIMIT,
  type SopCheckpoint,
  type SopTokenTotals,
} from './sop-agent-checkpoint';
import {
  DEFAULT_MAX_TRANSITIONS_PER_TURN,
  DEFAULT_MAX_TURNS,
  DEFAULT_TOOL_TIMEOUT_SEC,
  countOf,
  finite,
  type SopChatMessage,
} from './sop-agent-state';

/** `output.result` 의 요청 건 */
interface SopCaseOutput {
  caseId: string;
  concept: string;
  procedure: string | null;
  status: string;
  actions: unknown[];
  values: Record<string, { value: unknown; source: string }>;
}

/** `output.result.handoff` */
interface SopHandoffOutput {
  reason: string;
  caseId: string;
  values: Record<string, { value: unknown; source: string }>;
  pendingAction: {
    tool: string;
    args: Record<string, { value: unknown; source: string }>;
    level: string;
    raisedBy?: string;
  } | null;
  detail: Record<string, unknown>;
}

interface SopAgentResult {
  sessionId: string;
  endReason: SopAgentEndReason | null;
  definitionVersion: number | null;
  turnCount: number;
  message: string;
  messages: SopChatMessage[];
  cases: SopCaseOutput[];
  handoff: SopHandoffOutput | null;
  principal: VerifiedPrincipal | null;
}

/** 대기 · 종결 출력을 만드는 데 쓰는 노드 상태. 턴 사이에는 `_resumeState` 와 체크포인트로 이어진다. */
export interface SopSession {
  checkpoint: SopCheckpoint;
  messages: SopChatMessage[];
  /** 마지막 턴의 판단용 모델. 턴을 돌리지 않았으면 설정 값 */
  judgmentModel: string | null;
}

/** 턴 결과로 세션을 한 턴 앞으로 옮긴다. 토큰과 LLM 호출 기록을 더한다. */
export function advanceSession(
  session: SopSession,
  result: SopTurnResult,
  llmCalls: LlmCallRecord[],
  turnIndex: number,
): SopSession {
  const usage = turnUsage(result.trace);
  const tokens: SopTokenTotals = {
    input: session.checkpoint.tokens.input + usage.input,
    output: session.checkpoint.tokens.output + usage.output,
    total: session.checkpoint.tokens.total + usage.input + usage.output,
    thinking: session.checkpoint.tokens.thinking + usage.thinking,
  };
  const entry: TurnDebugEntry = {
    turnIndex,
    llmCalls: llmCalls.filter((record) => record !== undefined),
    totalDurationMs: result.timings.totalMs,
  };
  return {
    checkpoint: {
      state: result.state,
      sessionId: session.checkpoint.sessionId,
      tokens,
      turnDebugHistory: [...session.checkpoint.turnDebugHistory, entry].slice(
        -SOP_TURN_DEBUG_HISTORY_LIMIT,
      ),
    },
    messages: session.messages,
    judgmentModel: usage.judgmentModel ?? session.judgmentModel,
  };
}

/**
 * 턴 추적의 `llm` 이벤트에서 토큰을 모은다. 어댑터는 응답을 받은 시도만 usage 에 더하므로 응답 없이 실패한 시도는
 * 토큰이 0 이다. 판단용 모델은 마지막 판단 호출이 쓴 모델이다.
 */
function turnUsage(trace: SopTraceEvent[]): {
  input: number;
  output: number;
  thinking: number;
  judgmentModel: string | null;
} {
  let input = 0;
  let output = 0;
  let thinking = 0;
  let judgmentModel: string | null = null;
  for (const event of trace) {
    if (event.type !== 'llm') continue;
    const usage = event.data.usage as
      { input?: number; output?: number; thinking?: number } | undefined;
    input += finite(usage?.input);
    output += finite(usage?.output);
    thinking += finite(usage?.thinking);
    if (
      event.data.role === 'judgment' &&
      typeof event.data.model === 'string'
    ) {
      judgmentModel = event.data.model;
    }
  }
  return { input, output, thinking, judgmentModel };
}

export function buildResult(
  session: SopSession,
  args: {
    endReason: SopAgentEndReason | null;
    message: string;
    principal: VerifiedPrincipal | null;
    handoff: SopHandoffResult | null;
    portExit: boolean;
  },
): SopAgentResult {
  const { state, sessionId } = session.checkpoint;
  return {
    sessionId,
    endReason: args.endReason,
    definitionVersion: state.lastVersion,
    turnCount: state.counters.turns,
    message: args.message,
    messages: session.messages,
    cases: state.cases.map((item) => caseOutput(item, args.portExit)),
    handoff: args.handoff ? handoffOutput(args.handoff) : null,
    principal: args.principal,
  };
}

/**
 * 요청 건 하나의 출력. 포트로 나갈 때 `idle` 은 `done` 으로 바꾼다. 처리 넘김의 `handed_off` 는 runner 가 이미 상태에
 * 남겼다. 실행한 action 목록(`actions`)은 아직 싣지 않는다.
 */
function caseOutput(item: SopCase, portExit: boolean): SopCaseOutput {
  return {
    caseId: item.id,
    concept: item.concept,
    procedure: item.procedureId ?? item.completedProcedureId,
    status: portExit && item.status === 'idle' ? 'done' : item.status,
    actions: [],
    values: valuesOutput(item.values),
  };
}

function valuesOutput(
  values: Record<string, SopCaseValue>,
): Record<string, { value: unknown; source: string }> {
  return Object.fromEntries(
    Object.entries(values).map(([name, entry]) => [
      name,
      { value: entry.value, source: entry.source },
    ]),
  );
}

/** 넘김 결과를 출력으로 옮긴다. 넘김 결과의 요청 건은 `cases` 에 있으므로 다시 싣지 않는다. */
function handoffOutput(handoff: SopHandoffResult): SopHandoffOutput {
  const pending = handoff.pendingAction;
  return {
    reason: handoff.reason,
    caseId: handoff.caseId,
    values: valuesOutput(handoff.values),
    pendingAction: pending
      ? {
          tool: pending.toolContractId,
          args: Object.fromEntries(
            Object.entries(pending.params).map(([name, param]) => [
              name,
              { value: param.value, source: param.source },
            ]),
          ),
          level: pending.level,
          ...(pending.raisedBy ? { raisedBy: pending.raisedBy } : {}),
        }
      : null,
    detail: handoff.detail,
  };
}

export function buildMeta(
  tokens: SopTokenTotals,
  turnDebugHistory: TurnDebugEntry[],
  model: string | null,
): Record<string, unknown> {
  return {
    durationMs: turnDebugHistory.reduce(
      (sum, entry) => sum + finite(entry.totalDurationMs),
      0,
    ),
    ...(model ? { model } : {}),
    inputTokens: tokens.input,
    outputTokens: tokens.output,
    totalTokens: tokens.total,
    thinkingTokens: tokens.thinking,
    turnDebug: turnDebugHistory,
  };
}

/** 설정 에코. `context.rawConfig` 에서 정한 키만 나열하고 한도 셋은 기본값을 채운다. */
export function buildConfigEcho(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const echo: Record<string, unknown> = {};
  for (const key of [
    'procedureBookId',
    'procedureBookName',
    'connections',
    'llmConfigId',
    'model',
    'replyLlmConfigId',
    'replyModel',
  ]) {
    const value = raw[key];
    if (value !== undefined && value !== null && value !== '') {
      echo[key] = value;
    }
  }
  echo.maxTransitionsPerTurn = countOf(
    raw.maxTransitionsPerTurn,
    DEFAULT_MAX_TRANSITIONS_PER_TURN,
  );
  echo.maxTurns = countOf(raw.maxTurns, DEFAULT_MAX_TURNS);
  echo.toolTimeoutSec = countOf(raw.toolTimeoutSec, DEFAULT_TOOL_TIMEOUT_SEC);
  return echo;
}
