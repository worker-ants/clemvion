import type { SopAgentEndReason } from '@workflow/ai-end-reason';
import type {
  SopActionRecord,
  SopApprovalResult,
  SopApprovalStatus,
  SopCase,
  SopHandoffResult,
  SopTurnResult,
} from '../../../modules/sop/runner';
import { rawValues, sopToolCallId } from '../../../modules/sop/runner';
import type {
  LlmCallRecord,
  TurnDebugEntry,
} from '../../../shared/llm-tracing/llm-call-record';
import type { VerifiedPrincipal } from '../../core/trigger-identity';
import {
  carriedMessageField,
  type CarriedMessage,
} from '../shared/customer-message-carry';
import {
  SOP_TURN_DEBUG_HISTORY_LIMIT,
  type SopCheckpoint,
  type SopTokenTotals,
} from './sop-agent-checkpoint';
import {
  DEFAULT_MAX_TRANSITIONS_PER_TURN,
  DEFAULT_MAX_TURNS,
  DEFAULT_TOOL_TIMEOUT_SEC,
  approvalSettingsOf,
  countOf,
  finite,
  ratioOf,
  type SopChatMessage,
} from './sop-agent-state';
import { DEFAULT_RAG_THRESHOLD } from './sop-agent.schema';

/** `output.result.cases[].actions[]`. 실행한 action 하나 */
interface SopActionOutput {
  tool: string;
  api: string;
  callId: string;
  /** `ok` · `mocked` 또는 실패 분류(`errorClass`) */
  outcome: string;
}

/** `output.result` 의 요청 건 */
interface SopCaseOutput {
  caseId: string;
  concept: string;
  procedure: string | null;
  status: string;
  actions: SopActionOutput[];
  values: Record<string, { value: unknown; source: string }>;
  /** 승인 요청을 만든 요청 건에만 있다. 고객에게 가는 이벤트에는 싣지 않는다 */
  approval?: SopCaseApprovalOutput;
}

/**
 * `output.result.cases[].approval`. 고객이 취소한 요청 건과 담당자가 거절한 요청 건을 이 값으로 가른다
 * (CLE-SOP-APPROVAL 「넘김과 노드 출력」).
 */
export interface SopCaseApprovalOutput {
  approvalRequestId: string;
  status: SopApprovalStatus;
  decidedAt: string | null;
  result?: SopApprovalResult;
}

/** `output.result.handoff` */
interface SopHandoffOutput {
  reason: string;
  caseId: string;
  values: Record<string, { value: unknown; source: string }>;
  pendingAction: {
    tool: string;
    api: string;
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
  /** 답하지 않고 넘기는 고객 메시지. `out_of_scope` 로 끝날 때만 있다 */
  customerMessage?: string;
  /** 이 실행에서 이 노드가 마지막으로 이어받은 고객 메시지. 포트로 끝나는 출력에만 있다 */
  carriedMessage?: CarriedMessage;
}

/** 대기 · 종결 출력을 만드는 데 쓰는 노드 상태. 턴 사이에는 `_resumeState` 와 체크포인트로 이어진다. */
export interface SopSession {
  /** 이 세션을 돌리는 노드 실행. 출력의 `actions[].callId` 를 만든다 */
  nodeExecutionId: string;
  checkpoint: SopCheckpoint;
  messages: SopChatMessage[];
  /** 마지막 턴의 판단용 모델. 턴을 돌리지 않았으면 설정 값 */
  judgmentModel: string | null;
}

/** 추적 이벤트에서 토큰 · 판단용 모델을 읽는 데 쓰는 필드 */
interface SopUsageEvent {
  type: string;
  data: Record<string, unknown>;
}

/**
 * 세션을 한 턴 앞으로 옮기는 데 쓰는 턴 결과. runner 의 턴 결과가 이 모양이다. runner 예외로 끝난 턴은 노드가 턴 전
 * 상태와 그때까지 모은 추적으로 만든다.
 */
export interface SopTurnProgress {
  state: SopTurnResult['state'];
  trace: readonly SopUsageEvent[];
  timings: { totalMs: number };
}

/**
 * 턴 결과로 세션을 한 턴 앞으로 옮긴다. 토큰과 LLM 호출 기록을 더한다. 이어받는 중이라는 표지(`carriedOver`)는 그 턴에만
 * 쓰므로 옮기지 않는다.
 */
export function advanceSession(
  session: SopSession,
  result: SopTurnProgress,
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
      ...carriedMessageField(session.checkpoint.carriedMessage),
    },
    nodeExecutionId: session.nodeExecutionId,
    messages: session.messages,
    judgmentModel: usage.judgmentModel ?? session.judgmentModel,
  };
}

/**
 * 턴 추적의 `llm` 이벤트에서 토큰을 모은다. 어댑터는 응답을 받은 시도만 usage 에 더하므로 응답 없이 실패한 시도는
 * 토큰이 0 이다. 판단용 모델은 마지막 판단 호출이 쓴 모델이다.
 */
function turnUsage(trace: readonly SopUsageEvent[]): {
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
    customerMessage?: string;
    portExit: boolean;
  },
): SopAgentResult {
  const { state, sessionId, carriedMessage } = session.checkpoint;
  return {
    sessionId,
    endReason: args.endReason,
    definitionVersion: state.lastVersion,
    turnCount: state.counters.turns,
    message: args.message,
    messages: session.messages,
    cases: state.cases.map((item) =>
      caseOutput(item, args.portExit, session.nodeExecutionId),
    ),
    handoff: args.handoff ? handoffOutput(args.handoff) : null,
    principal: args.principal,
    ...(args.customerMessage !== undefined
      ? { customerMessage: args.customerMessage }
      : {}),
    ...(args.portExit ? carriedMessageField(carriedMessage) : {}),
  };
}

/**
 * 요청 건 하나의 출력. 포트로 나갈 때 `idle` 은 `done` 으로 바꾼다. 처리 넘김의 `handed_off` 는 runner 가 이미 상태에
 * 남겼다. 실행한 action 은 runner 기록 순서대로 싣는다.
 */
function caseOutput(
  item: SopCase,
  portExit: boolean,
  nodeExecutionId: string,
): SopCaseOutput {
  return {
    caseId: item.id,
    concept: item.concept,
    procedure: item.procedureId ?? item.completedProcedureId,
    status: caseStatusOutput(item, portExit),
    actions: item.actions.map((record) =>
      actionOutput(record, nodeExecutionId),
    ),
    values: rawValues(item.values),
    ...(item.approval ? { approval: approvalOutput(item.approval) } : {}),
  };
}

function approvalOutput(
  approval: NonNullable<SopCase['approval']>,
): SopCaseApprovalOutput {
  return {
    approvalRequestId: approval.approvalRequestId,
    status: approval.status,
    decidedAt: approval.decidedAt,
    ...(approval.result ? { result: approval.result } : {}),
  };
}

/** 출력 · `node_end` 추적에 싣는 요청 건 상태. 포트로 나갈 때 `idle` 은 `done` 이다. */
export function caseStatusOutput(
  item: SopCase,
  portExit: boolean,
): SopCase['status'] {
  return portExit && item.status === 'idle' ? 'done' : item.status;
}

/**
 * 실행 기록 하나의 출력([출력 케이스](CLE-NODE-SOP-OUTPUT#출력-케이스)). 성공이면 `ok`, dry-run 의 모의 응답이면
 * `mocked`, 실패면 에러 분류다. 만든 대상 ID(`id`)는 실행 기록에 없어 싣지 않는다.
 *
 * `callId` 는 runner 가 남긴 호출 순번과 턴으로 만든다(`tool_call` 추적 이벤트의 값과 같다). `api` 는 runner 가
 * 남긴 값이다. 그 필드들이 생기기 전에 저장한 상태의 기록에는 없어 빈 문자열로 둔다.
 */
function actionOutput(
  record: SopActionRecord,
  nodeExecutionId: string,
): SopActionOutput {
  return {
    tool: record.toolContractId,
    api: record.api ?? '',
    callId:
      record.callSeq === undefined
        ? ''
        : sopToolCallId(nodeExecutionId, record.turn, record.callSeq),
    outcome: record.ok
      ? record.mocked
        ? 'mocked'
        : 'ok'
      : (record.errorClass ?? 'failed'),
  };
}

/** 넘김 결과를 출력으로 옮긴다. 넘김 결과의 요청 건은 `cases` 에 있으므로 다시 싣지 않는다. */
function handoffOutput(handoff: SopHandoffResult): SopHandoffOutput {
  const pending = handoff.pendingAction;
  return {
    reason: handoff.reason,
    caseId: handoff.caseId,
    values: rawValues(handoff.values),
    pendingAction: pending
      ? {
          tool: pending.toolContractId,
          api: pending.api ?? '',
          args: rawValues(pending.params),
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

/** 고르지 않은 값(빈 문자열 · `null`)은 설정하지 않은 것으로 싣는다. */
const chosen = (value: unknown): unknown =>
  value === null || value === '' ? undefined : value;

const flag = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;

/**
 * 설정 에코. `context.rawConfig` 에서 정한 키만 나열하고 설정하지 않은 필드도 키를 둔다(CLE-NODE-OUTPUT-ECHO 「명시 나열」 규칙 4).
 * 한도 셋과 점수 하한은 기본값을 채운다. 대화 넘기기 둘은 참 · 거짓이 아니면 설정하지 않은 것으로 싣는다. 승인 처리 셋은 적혀 있는데
 * 정한 값이 아니면 실제로 쓰는 기본값을 싣는다. `workflows` 는 저장한 값 그대로 싣는다. 스키마에 필드를 더하면 여기에도 더한다.
 */
export function buildSopAgentConfigEcho(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const { approvalAction, approvalWait } = approvalSettingsOf(raw);
  const ifSet = (key: string, value: unknown) =>
    raw[key] === undefined || raw[key] === null ? undefined : value;
  return {
    procedureBookId: chosen(raw.procedureBookId),
    procedureBookName: chosen(raw.procedureBookName),
    connections: chosen(raw.connections),
    workflows: raw.workflows,
    knowledgeBaseId: chosen(raw.knowledgeBaseId),
    ragThreshold: ratioOf(raw.ragThreshold, DEFAULT_RAG_THRESHOLD),
    llmConfigId: chosen(raw.llmConfigId),
    model: chosen(raw.model),
    replyLlmConfigId: chosen(raw.replyLlmConfigId),
    replyModel: chosen(raw.replyModel),
    maxTransitionsPerTurn: countOf(
      raw.maxTransitionsPerTurn,
      DEFAULT_MAX_TRANSITIONS_PER_TURN,
    ),
    maxTurns: countOf(raw.maxTurns, DEFAULT_MAX_TURNS),
    toolTimeoutSec: countOf(raw.toolTimeoutSec, DEFAULT_TOOL_TIMEOUT_SEC),
    outOfScopePort: flag(raw.outOfScopePort),
    carryOverMessage: flag(raw.carryOverMessage),
    approvalAction: ifSet('approvalAction', approvalAction),
    approvalTimeoutHours: ifSet(
      'approvalTimeoutHours',
      approvalWait.timeoutHours,
    ),
    approverRole: ifSet('approverRole', approvalWait.approverRole),
  };
}
