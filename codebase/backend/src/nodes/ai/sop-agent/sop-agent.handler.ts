import { Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import type { SopAgentEndReason } from '@workflow/ai-end-reason';
import type {
  ConversationThreadService,
  NodeRef,
  ThreadHolder,
} from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import type { ConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';
import type {
  SopNodeCheckFailure,
  SopNodeRuntimePort,
} from '../../../modules/sop/node/sop-node-runtime';
import {
  SOP_RUNNER_STATE_VERSION,
  SopNoApprovedVersionError,
  createInitialSopRunnerState,
  serializeSopRunnerState,
  type SopCase,
  type SopCaseValue,
  type SopHandoffResult,
  type SopTraceEvent,
  type SopTurnInput,
  type SopTurnOutcome,
  type SopTurnResult,
} from '../../../modules/sop/runner';
import type {
  LlmCallRecord,
  TurnDebugEntry,
} from '../../../shared/llm-tracing/llm-call-record';
import { isDryRun } from '../../core/dry-run.util';
import { ErrorCode } from '../../core/error-codes';
import { evaluateMetadataBlockingErrors } from '../../core/metadata-validation';
import type {
  AssertEndReasonDomain,
  ExecutionContext,
  NodeHandlerOutput,
  ResumableMessageOptions,
  ResumableNodeHandler,
  ResumableNodeHandlerOutput,
  SopAgentExecutionContext,
  ValidationResult,
} from '../../core/node-handler.interface';
import type { VerifiedPrincipal } from '../../core/trigger-identity';
import {
  EMPTY_SOP_TOKENS,
  SOP_TURN_DEBUG_HISTORY_LIMIT,
  readSopCheckpoint,
  type SopCheckpoint,
  type SopTokenTotals,
} from './sop-agent-checkpoint';
import {
  SopNodeError,
  sopErrorRetryable,
  sopLlmTurnError,
} from './sop-agent-errors';
import { sopAgentNodeMetadata } from './sop-agent.schema';

/** 노드 설정의 한도 기본값([출력 「설정 에코」](CLE-NODE-SOP-OUTPUT#설정-에코)) */
const DEFAULT_MAX_TRANSITIONS_PER_TURN = 10;
const DEFAULT_MAX_TURNS = 30;
const DEFAULT_TOOL_TIMEOUT_SEC = 30;

type ConnectionKey = 'http' | 'cafe24' | 'makeshop';
const CONNECTION_KEYS: readonly ConnectionKey[] = [
  'http',
  'cafe24',
  'makeshop',
];

/** 평가를 마친 노드 설정에서 노드가 쓰는 값 */
interface SopNodeSettings {
  procedureBookId: string | null;
  connections: Partial<Record<ConnectionKey, string>>;
  llmConfigId: string | null;
  model: string | null;
  replyLlmConfigId: string | null;
  replyModel: string | null;
  maxTransitionsPerTurn: number;
  maxTurns: number;
  toolTimeoutSec: number;
}

/** AI 에이전트 멀티턴과 같은 대화 기록 항목 */
interface SopChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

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
interface SopSession {
  checkpoint: SopCheckpoint;
  messages: SopChatMessage[];
  /** 마지막 턴의 판단용 모델. 턴을 돌리지 않았으면 설정 값 */
  judgmentModel: string | null;
}

/** 턴 결과가 대기로 이어지는 결과 */
const WAITING_OUTCOMES: ReadonlySet<SopTurnOutcome> = new Set([
  'asking',
  'answered',
  'awaiting_confirm',
  'awaiting_choice',
  'blocked_on_lock',
]);

/** 턴 결과마다 나가는 출력 포트 */
const PORT_OUTCOMES: Readonly<
  Partial<Record<SopTurnOutcome, SopAgentEndReason>>
> = {
  completed: 'completed',
  handoff: 'handoff',
  user_ended: 'user_ended',
  max_turns: 'max_turns',
};

/**
 * SOP 에이전트 노드 핸들러([실행과 확인 카드](CLE-NODE-SOP-EXEC), [출력과 절차 추적](CLE-NODE-SOP-OUTPUT)).
 *
 * - 첫 진입: 절차집 · 승인 버전 · 연결을 확인하고 LLM 을 부르지 않은 채 `ai_conversation` 대기에 들어간다. 확인이
 *   실패하면 대기에 들어가지 않고 `error` 포트로 나간다.
 * - 재개 턴: 체크포인트의 runner 상태로 `runTurn` 을 한 번 부르고 턴 결과를 대기나 포트로 옮긴다. 실패는 던져서
 *   엔진의 턴 에러 처리에 넘긴다(정상 결과로 돌려주면 노드 실행이 `completed` 로 끝난다).
 * - 대화 종료: runner 를 부르지 않고 `user_ended` 포트로 끝낸다.
 *
 * principal 은 엔진이 넘긴 값만 쓴다. 첫 진입은 노드 핸들러 맥락의 `principal`, 재개는 엔진이 재개 상태에 다시 넣은
 * `principal` 이다. 둘 다 메모리에만 있고 체크포인트에 넣지 않는다.
 */
export class SopAgentHandler implements ResumableNodeHandler<SopAgentEndReason> {
  metadata = sopAgentNodeMetadata;
  private readonly logger = new Logger(SopAgentHandler.name);

  constructor(
    private readonly runtime?: SopNodeRuntimePort,
    private readonly conversationThreadService?: ConversationThreadService,
  ) {}

  validate(config: Record<string, unknown>): ValidationResult {
    // 노드 경고(`sop_agent:no-procedure-book`)와 설정 모양(`validateConfig`)을 함께 본다.
    const errors = evaluateMetadataBlockingErrors(this.metadata, config);
    return { valid: errors.length === 0, errors };
  }

  async execute(
    _input: unknown,
    config: Record<string, unknown>,
    context: ExecutionContext,
  ): Promise<NodeHandlerOutput> {
    const runtime = this.requireRuntime();
    const settings = readSettings(config);
    const rawConfig = { ...(context.rawConfig ?? config) };
    const principal = (context as Partial<SopAgentExecutionContext>).principal;
    const workspaceId = workspaceIdOf(context);
    const check = await runtime.check({
      workspaceId,
      procedureBookId: settings.procedureBookId,
      connections: settings.connections,
    });
    if (!check.ok) {
      const error = checkFailureError(check.failure);
      return {
        config: buildConfigEcho(rawConfig),
        output: {
          error: {
            code: error.code,
            message: error.message,
            details: { ...error.details, retryable: false },
          },
          // 대화가 시작되기 전이라 빈 요청 건 목록과 턴 수만 싣는다.
          result: { cases: [], turnCount: 0 },
        },
        meta: buildMeta(EMPTY_SOP_TOKENS, [], settings.model),
        port: 'error',
        status: 'ended',
      };
    }

    const state = createInitialSopRunnerState();
    const session: SopSession = {
      checkpoint: {
        state,
        sessionId: uuidv7(),
        tokens: { ...EMPTY_SOP_TOKENS },
        turnDebugHistory: [],
      },
      messages: [],
      judgmentModel: settings.model,
    };
    return this.waitingOutput(session, {
      rawConfig,
      principal: principal ?? null,
      message: '',
      resumeState: {
        executionId: context.executionId,
        workflowId: context.workflowId,
        nodeId: context.nodeId,
        nodeExecutionId: context.nodeExecutionId,
        workspaceId,
        dryRun: isDryRun(context),
        rawConfig: Object.freeze({ ...rawConfig }),
        sopNodeConfig: { ...config },
        principal: principal ?? null,
        conversationThreadRef: context.conversationThread,
      },
    });
  }

  async processMultiTurnMessage(
    userMessage: string,
    state: Record<string, unknown>,
    options?: ResumableMessageOptions,
  ): Promise<unknown> {
    const runtime = this.requireRuntime();
    const checkpoint = readSopCheckpoint(state);
    if (!checkpoint) {
      // 엔진이 재개 상태를 만들 때 먼저 걸러 재개를 거절한다. 여기 닿으면 엔진 밖에서 부른 것이다.
      throw new SopNodeError(
        ErrorCode.SOP_TURN_FAILED,
        'SOP turn failed: resume state is unreadable.',
      );
    }
    const settings = readSettings(sopNodeConfigOf(state));
    const rawConfig = rawConfigOf(state);
    const principal = principalOf(state);
    const session: SopSession = {
      checkpoint,
      messages: messagesOf(state),
      judgmentModel: settings.model,
    };

    const input = toTurnInput(userMessage, options?.source);
    if (!input) {
      // 형식이 맞지 않는 카드 응답이다. 턴을 돌리지 않고 지금 대기를 그대로 둔다.
      return this.waitingOutput(session, {
        rawConfig,
        principal,
        message: lastAssistantText(session.messages),
        resumeState: state,
      });
    }

    const workspaceId = stringOf(state.workspaceId) ?? '';
    const check = await runtime.check({
      workspaceId,
      procedureBookId: settings.procedureBookId,
      connections: settings.connections,
    });
    if (!check.ok) throw checkFailureError(check.failure);

    const llmCalls: LlmCallRecord[] = [];
    const turnIndex = checkpoint.state.counters.turns + 1;
    let result: SopTurnResult;
    try {
      result = await runtime.runTurn({
        procedureBookId: settings.procedureBookId ?? '',
        state: checkpoint.state,
        input,
        ctx: {
          nodeId: stringOf(state.nodeId) ?? '',
          nodeExecutionId: stringOf(state.nodeExecutionId) ?? '',
          workflowId: stringOf(state.workflowId) ?? '',
          executionId: stringOf(state.executionId) ?? '',
          workspaceId,
          dryRun: state.dryRun === true,
          ...(options?.signal ? { signal: options.signal } : {}),
          principal,
          connections: check.connections,
          limits: {
            maxTransitionsPerTurn: settings.maxTransitionsPerTurn,
            maxTurns: settings.maxTurns,
            toolTimeoutSec: settings.toolTimeoutSec,
          },
        },
        models: {
          judgment: {
            llmConfigId: settings.llmConfigId,
            model: settings.model,
          },
          reply: settings.replyLlmConfigId
            ? {
                llmConfigId: settings.replyLlmConfigId,
                model: settings.replyModel,
              }
            : null,
        },
        onCallRecord: (event) => {
          if (event.turnIndex === turnIndex) {
            llmCalls[event.callIndex] = event.record;
          }
        },
      });
    } catch (err) {
      throw this.runnerFailure(err, stringOf(state.executionId));
    }

    if (result.outcome === 'error') {
      throw sopLlmTurnError(result.error?.kind ?? 'unavailable');
    }

    const userText =
      input.kind === 'confirmation'
        ? CONFIRMATION_LABELS[input.decision]
        : userMessage;
    const next = advanceSession(session, result, llmCalls, turnIndex);
    next.messages = [
      ...session.messages,
      { role: 'user', content: userText },
      { role: 'assistant', content: result.reply.text },
    ];
    this.pushThread(state, userText, result.reply.text);

    const endReason = PORT_OUTCOMES[result.outcome];
    if (endReason) {
      return this.endedOutput(next, {
        rawConfig,
        principal,
        endReason,
        message: result.reply.text,
        handoff: result.handoff,
      });
    }
    if (!WAITING_OUTCOMES.has(result.outcome)) {
      throw this.runnerFailure(
        new Error(`unknown SOP turn outcome: ${String(result.outcome)}`),
        stringOf(state.executionId),
      );
    }
    return this.waitingOutput(next, {
      rawConfig,
      principal,
      message: result.reply.text,
      resumeState: state,
    });
  }

  endMultiTurnConversation(
    state: Record<string, unknown>,
    endReason: SopAgentEndReason,
    errorPayload?: { code: string; message: string; details?: unknown },
  ): unknown {
    const checkpoint = readSopCheckpoint(state) ?? {
      state: createInitialSopRunnerState(),
      sessionId: stringOf(state.sessionId) ?? '',
      tokens: { ...EMPTY_SOP_TOKENS },
      turnDebugHistory: [],
    };
    const settings = readSettings(sopNodeConfigOf(state));
    const session: SopSession = {
      checkpoint,
      messages: messagesOf(state),
      judgmentModel: settings.model,
    };
    const output = this.endedOutput(session, {
      rawConfig: rawConfigOf(state),
      principal: principalOf(state),
      endReason,
      message: lastAssistantText(session.messages),
      handoff: null,
    });
    if (endReason !== 'error') return output;

    const code = errorPayload?.code ?? ErrorCode.SOP_TURN_FAILED;
    const baseDetails =
      errorPayload?.details && typeof errorPayload.details === 'object'
        ? { ...(errorPayload.details as Record<string, unknown>) }
        : {};
    const retryable = sopErrorRetryable(code, baseDetails);
    if (!retryable) delete baseDetails.retryAfterSec;
    return {
      ...output,
      output: {
        ...output.output,
        error: {
          code,
          message: errorPayload?.message ?? 'SOP turn failed.',
          details: { ...baseDetails, retryable },
        },
      },
    };
  }

  private requireRuntime(): SopNodeRuntimePort {
    if (!this.runtime) {
      throw new Error('SOP Agent node runtime is not wired.');
    }
    return this.runtime;
  }

  /** runner 예외를 노드 에러로 바꾼다. 분류되지 않은 예외의 원문은 서버 로그에만 남긴다. */
  private runnerFailure(
    err: unknown,
    executionId: string | null,
  ): SopNodeError {
    if (err instanceof SopNodeError) return err;
    if (err instanceof SopNoApprovedVersionError) {
      return checkFailureError({ code: 'SOP_BOOK_NOT_APPROVED' });
    }
    this.logger.error(
      `SOP turn failed (execution ${executionId ?? '-'}): ${
        err instanceof Error ? (err.stack ?? err.message) : String(err)
      }`,
    );
    return new SopNodeError(ErrorCode.SOP_TURN_FAILED, 'SOP turn failed.');
  }

  /** 고객 입력과 응답을 대화 스레드에 쌓는다. 스레드가 없으면(테스트 · 옛 경로) 건너뛴다. */
  private pushThread(
    state: Record<string, unknown>,
    userText: string,
    replyText: string,
  ): void {
    const thread = state.conversationThreadRef as
      ConversationThread | undefined;
    if (!this.conversationThreadService || !thread) return;
    const holder: ThreadHolder = { conversationThread: thread };
    const node = nodeRefOf(state);
    this.conversationThreadService.appendAiUserMessage(holder, {
      node,
      content: userText,
    });
    if (replyText !== '') {
      this.conversationThreadService.appendAiAssistantMessage(holder, {
        node,
        content: replyText,
      });
    }
  }

  private waitingOutput(
    session: SopSession,
    args: {
      rawConfig: Record<string, unknown>;
      principal: VerifiedPrincipal | null;
      message: string;
      resumeState: Record<string, unknown>;
    },
  ): ResumableNodeHandlerOutput {
    const { checkpoint } = session;
    const result = buildResult(session, {
      endReason: null,
      message: args.message,
      principal: args.principal,
      handoff: null,
      portExit: false,
    });
    return {
      config: buildConfigEcho(args.rawConfig),
      output: { result },
      meta: {
        ...buildMeta(
          checkpoint.tokens,
          checkpoint.turnDebugHistory,
          session.judgmentModel,
        ),
        interactionType: 'ai_conversation',
      },
      status: 'waiting_for_input',
      _resumeState: {
        ...args.resumeState,
        principal: args.principal,
        sopStateVersion: SOP_RUNNER_STATE_VERSION,
        state: serializeSopRunnerState(checkpoint.state),
        sessionId: checkpoint.sessionId,
        tokens: checkpoint.tokens,
        turnDebugHistory: checkpoint.turnDebugHistory,
        messages: session.messages,
        turnCount: checkpoint.state.counters.turns,
      },
    };
  }

  private endedOutput(
    session: SopSession,
    args: {
      rawConfig: Record<string, unknown>;
      principal: VerifiedPrincipal | null;
      endReason: SopAgentEndReason;
      message: string;
      handoff: SopHandoffResult | null;
    },
  ): NodeHandlerOutput & { output: Record<string, unknown> } {
    const { checkpoint } = session;
    return {
      config: buildConfigEcho(args.rawConfig),
      output: {
        result: buildResult(session, {
          endReason: args.endReason,
          message: args.message,
          principal: args.principal,
          handoff: args.handoff,
          portExit: true,
        }),
      },
      meta: {
        ...buildMeta(
          checkpoint.tokens,
          checkpoint.turnDebugHistory,
          session.judgmentModel,
        ),
        interactionType: 'ai_conversation',
      },
      port: args.endReason,
      status: 'ended',
    };
  }
}

const _endReasonLock: AssertEndReasonDomain<
  SopAgentHandler,
  SopAgentEndReason
> = true;
void _endReasonLock;

/** 턴 결과로 세션을 한 턴 앞으로 옮긴다. 토큰과 LLM 호출 기록을 더한다. */
function advanceSession(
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

function buildResult(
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

function buildMeta(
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
function buildConfigEcho(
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
  echo.maxTransitionsPerTurn =
    raw.maxTransitionsPerTurn ?? DEFAULT_MAX_TRANSITIONS_PER_TURN;
  echo.maxTurns = raw.maxTurns ?? DEFAULT_MAX_TURNS;
  echo.toolTimeoutSec = raw.toolTimeoutSec ?? DEFAULT_TOOL_TIMEOUT_SEC;
  return echo;
}

function readSettings(config: Record<string, unknown>): SopNodeSettings {
  const connections: Partial<Record<ConnectionKey, string>> = {};
  const rawConnections = config.connections;
  if (rawConnections && typeof rawConnections === 'object') {
    for (const key of CONNECTION_KEYS) {
      const id = stringOf((rawConnections as Record<string, unknown>)[key]);
      if (id) connections[key] = id;
    }
  }
  return {
    procedureBookId: stringOf(config.procedureBookId),
    connections,
    llmConfigId: stringOf(config.llmConfigId),
    model: stringOf(config.model),
    replyLlmConfigId: stringOf(config.replyLlmConfigId),
    replyModel: stringOf(config.replyModel),
    maxTransitionsPerTurn: countOf(
      config.maxTransitionsPerTurn,
      DEFAULT_MAX_TRANSITIONS_PER_TURN,
    ),
    maxTurns: countOf(config.maxTurns, DEFAULT_MAX_TURNS),
    toolTimeoutSec: countOf(config.toolTimeoutSec, DEFAULT_TOOL_TIMEOUT_SEC),
  };
}

/** 첫 진입 · 재개 턴 확인 실패를 에러로 옮긴다. 모두 재시도할 수 없다. */
function checkFailureError(failure: SopNodeCheckFailure): SopNodeError {
  switch (failure.code) {
    case 'SOP_BOOK_NOT_FOUND':
      return new SopNodeError(
        ErrorCode.SOP_BOOK_NOT_FOUND,
        'Procedure book not found.',
      );
    case 'SOP_BOOK_NOT_APPROVED':
      return new SopNodeError(
        ErrorCode.SOP_BOOK_NOT_APPROVED,
        'Procedure book has no approved version.',
      );
    case 'SOP_CONNECTION_MISSING':
      return new SopNodeError(
        ErrorCode.SOP_CONNECTION_MISSING,
        `Connection for ${failure.service} is missing or unusable (${failure.cause}).`,
        { service: failure.service, cause: failure.cause },
      );
  }
}

/**
 * 재개 입력을 runner 입력으로 바꾼다([턴 처리](CLE-NODE-SOP-EXEC#턴-처리)). 카드 응답은 `formData` 의 키를 그대로
 * 옮기고 형식이 맞지 않으면 null 이다.
 */
export function toTurnInput(
  userMessage: string,
  source: ResumableMessageOptions['source'] | undefined,
): SopTurnInput | null {
  if (source !== 'form_submitted')
    return { kind: 'message', text: userMessage };
  let data: unknown;
  try {
    data = JSON.parse(userMessage);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const form = data as Record<string, unknown>;
  const decision = form.decision;
  if (
    decision !== 'confirm' &&
    decision !== 'cancel' &&
    decision !== 'modify'
  ) {
    return null;
  }
  if (
    typeof form.caseId !== 'string' ||
    typeof form.actionId !== 'string' ||
    typeof form.version !== 'number' ||
    !Number.isInteger(form.version)
  ) {
    return null;
  }
  const changes = form.changes;
  if (
    changes !== undefined &&
    (changes === null || typeof changes !== 'object' || Array.isArray(changes))
  ) {
    return null;
  }
  return {
    kind: 'confirmation',
    caseId: form.caseId,
    actionId: form.actionId,
    version: form.version,
    decision,
    ...(decision === 'modify' && changes
      ? { changes: changes as Record<string, unknown> }
      : {}),
  };
}

/** 카드 응답을 대화 기록과 스레드에 남길 버튼 문구 */
const CONFIRMATION_LABELS: Record<'confirm' | 'cancel' | 'modify', string> = {
  confirm: '확정',
  cancel: '취소',
  modify: '수정',
};

function workspaceIdOf(context: ExecutionContext): string {
  return stringOf(context.variables?.__workspaceId) ?? '';
}

function sopNodeConfigOf(
  state: Record<string, unknown>,
): Record<string, unknown> {
  const config = state.sopNodeConfig;
  return config && typeof config === 'object'
    ? (config as Record<string, unknown>)
    : rawConfigOf(state);
}

function rawConfigOf(state: Record<string, unknown>): Record<string, unknown> {
  const raw = state.rawConfig;
  return raw && typeof raw === 'object'
    ? { ...(raw as Record<string, unknown>) }
    : {};
}

function principalOf(state: Record<string, unknown>): VerifiedPrincipal | null {
  const principal = state.principal;
  if (!principal || typeof principal !== 'object') return null;
  const value = principal as Partial<VerifiedPrincipal>;
  if (typeof value.userId !== 'string' || value.method !== 'hmac') return null;
  return {
    userId: value.userId,
    method: 'hmac',
    source: value.source ?? null,
  };
}

function messagesOf(state: Record<string, unknown>): SopChatMessage[] {
  if (!Array.isArray(state.messages)) return [];
  return (state.messages as unknown[]).filter(
    (m): m is SopChatMessage =>
      !!m &&
      typeof m === 'object' &&
      ((m as SopChatMessage).role === 'user' ||
        (m as SopChatMessage).role === 'assistant') &&
      typeof (m as SopChatMessage).content === 'string',
  );
}

function lastAssistantText(messages: SopChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'assistant') return messages[i].content;
  }
  return '';
}

function nodeRefOf(state: Record<string, unknown>): NodeRef {
  const id = stringOf(state.nodeId) ?? '';
  return { id, label: id, type: 'sop_agent', config: rawConfigOf(state) };
}

function stringOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function countOf(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : fallback;
}

function finite(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
