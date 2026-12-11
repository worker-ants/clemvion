import { Logger } from '@nestjs/common';
import { v7 as uuidv7 } from 'uuid';
import type { SopAgentEndReason } from '@workflow/ai-end-reason';
import type {
  ConversationThreadService,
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
  type SopHandoffResult,
  type SopTurnInput,
  type SopTurnOutcome,
  type SopTurnResult,
} from '../../../modules/sop/runner';
import { SopTraceCollector } from '../../../modules/sop/trace';
import type { LlmCallRecord } from '../../../shared/llm-tracing/llm-call-record';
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
import { EMPTY_SOP_TOKENS, readSopCheckpoint } from './sop-agent-checkpoint';
import {
  SopNodeError,
  sopErrorRetryable,
  sopLlmTurnError,
} from './sop-agent-errors';
import {
  advanceSession,
  buildConfigEcho,
  buildMeta,
  buildResult,
  type SopSession,
} from './sop-agent-output';
import {
  lastAssistantText,
  messagesOf,
  nodeRefOf,
  principalOf,
  rawConfigOf,
  readSettings,
  sopNodeConfigOf,
  stringOf,
  workspaceIdOf,
} from './sop-agent-state';
import {
  attachTraceRows,
  recordNodeEnd,
  traceScopeOf,
} from './sop-agent-trace';
import { sopAgentNodeMetadata } from './sop-agent.schema';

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
 * 재개 턴의 runner 이벤트와 포트로 나갈 때의 `node_end` 는 저장 행으로 바꿔 반환의 내부 필드에 싣는다. 엔진이
 * 체크포인트나 마지막 노드 출력과 같은 트랜잭션에 넣는다(`sop-agent-trace.ts`).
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
      nodeExecutionId: context.nodeExecutionId ?? '',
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
      nodeExecutionId: stringOf(state.nodeExecutionId) ?? '',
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
    const trace = new SopTraceCollector();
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
        trace,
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

    const scope = traceScopeOf(
      state,
      next.checkpoint.sessionId,
      settings.procedureBookId,
    );
    const endReason = PORT_OUTCOMES[result.outcome];
    if (endReason) {
      recordNodeEnd(trace, scope, {
        turnIndex,
        bookVersion: next.checkpoint.state.lastVersion,
        port: endReason,
        handoffReason: result.handoff?.reason,
        cases: next.checkpoint.state.cases,
        turns: next.checkpoint.state.counters.turns,
      });
      const output = this.endedOutput(next, {
        rawConfig,
        principal,
        endReason,
        message: result.reply.text,
        handoff: result.handoff,
      });
      return attachTraceRows(output, trace, scope, this.logger);
    }
    if (!WAITING_OUTCOMES.has(result.outcome)) {
      throw this.runnerFailure(
        new Error(`unknown SOP turn outcome: ${String(result.outcome)}`),
        stringOf(state.executionId),
      );
    }
    const waiting = this.waitingOutput(next, {
      rawConfig,
      principal,
      message: result.reply.text,
      resumeState: state,
    });
    return attachTraceRows(waiting, trace, scope, this.logger);
  }

  /**
   * 대화 종료 명령과 엔진의 재개 턴 에러 마감이 부른다. runner 를 부르지 않는다. 추적에는 `node_end` 하나만
   * 남긴다. 턴 번호는 runner 를 부르지 않은 이 턴의 번호(지금까지 돈 턴 수 + 1)다.
   */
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
      nodeExecutionId: stringOf(state.nodeExecutionId) ?? '',
      checkpoint,
      messages: messagesOf(state),
      judgmentModel: settings.model,
    };
    const ended = this.endedOutput(session, {
      rawConfig: rawConfigOf(state),
      principal: principalOf(state),
      endReason,
      message: lastAssistantText(session.messages),
      handoff: null,
    });
    const trace = new SopTraceCollector();
    const scope = traceScopeOf(
      state,
      checkpoint.sessionId,
      settings.procedureBookId,
    );
    recordNodeEnd(trace, scope, {
      turnIndex: checkpoint.state.counters.turns + 1,
      bookVersion: checkpoint.state.lastVersion,
      port: endReason,
      cases: checkpoint.state.cases,
      turns: checkpoint.state.counters.turns,
    });
    const output = attachTraceRows(ended, trace, scope, this.logger);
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
