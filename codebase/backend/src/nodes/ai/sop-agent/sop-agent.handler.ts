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
  SopNodeCheckResult,
  SopNodeRuntimePort,
  SopNodeTurnRequest,
} from '../../../modules/sop/node/sop-node-runtime';
import {
  SOP_RUNNER_STATE_VERSION,
  SopNoApprovedVersionError,
  createInitialSopRunnerState,
  serializeSopRunnerState,
  type SopHandoffResult,
  type SopTurnApprovals,
  type SopTurnInput,
  type SopTurnOutcome,
  type SopTurnResult,
} from '../../../modules/sop/runner';
import { sopServerLimits } from '../../../modules/sop/sop-limits.config';
import type { SopWorkflowRunner } from '../../../modules/sop/tool/sop-workflow-runner.port';
import { SopTraceCollector } from '../../../modules/sop/trace';
import type { LlmCallRecord } from '../../../shared/llm-tracing/llm-call-record';
import { isDryRun } from '../../core/dry-run.util';
import { rethrowIfNodeCancelled } from '../shared/llm-cancellation';
import { ErrorCode } from '../../core/error-codes';
import {
  CARRIED_OVER_FIELD,
  FIRST_TURN_INPUT_FIELD,
  isCarriedOverTurn,
} from '../../core/first-turn-input';
import { evaluateMetadataBlockingErrors } from '../../core/metadata-validation';
import type {
  AssertEndReasonDomain,
  ExecutionContext,
  NodeHandlerOutput,
  ResumableMessageOptions,
  ResumableMessageSource,
  ResumableNodeHandler,
  ResumableNodeHandlerOutput,
  SopAgentExecutionContext,
  ValidationResult,
} from '../../core/node-handler.interface';
import type { VerifiedPrincipal } from '../../core/trigger-identity';
import { attachTurnErrorOutput } from '../../core/turn-error-output';
import {
  carriedMessageBefore,
  carriedMessageField,
  carryOverOf,
  firstTurnInputOf,
  readCarriedMessage,
} from '../shared/customer-message-carry';
import {
  attachEndedApprovals,
  attachWaitingApprovals,
} from './sop-agent-approval';
import { EMPTY_SOP_TOKENS, readSopCheckpoint } from './sop-agent-checkpoint';
import {
  SopNodeError,
  sopErrorBlock,
  sopLlmTurnError,
} from './sop-agent-errors';
import {
  advanceSession,
  buildSopAgentConfigEcho,
  buildMeta,
  buildResult,
  type SopSession,
} from './sop-agent-output';
import {
  OPENED_CASE_COUNT_FIELD,
  openedCaseCountBefore,
  openedCaseCountOfState,
} from './sop-agent-reentry';
import { buildSopRetryState, type SopFailedInput } from './sop-agent-retry';
import { checkSopCardResponse } from './sop-agent-card-response';
import {
  EMPTY_SOP_PROMPTS,
  SOP_CONFIRMATION_INTERACTION_TYPE,
  SOP_NO_REPLY_FIELD,
  SOP_TURN_SKIPPED_FIELD,
  hasPendingConfirmation,
  matchChoice,
  readPendingPrompts,
  toPendingChoices,
  toPendingConfirmations,
  type SopPendingChoice,
  type SopPendingPrompts,
} from './sop-agent-prompts';
import {
  identityOf,
  lastAssistantText,
  messagesOf,
  nodeRefOf,
  principalOf,
  rawConfigOf,
  readSettings,
  sopNodeConfigOf,
  stringOf,
  workspaceIdOf,
  type SopChatMessage,
  type SopNodeSettings,
} from './sop-agent-state';
import {
  attachTraceRows,
  recordNodeEnd,
  recordTurnError,
  turnBookVersion,
  traceScopeOf,
} from './sop-agent-trace';
import { sopAgentNodeMetadata } from './sop-agent.schema';

/** 턴 결과가 대기로 이어지는 결과 */
const WAITING_OUTCOMES: ReadonlySet<SopTurnOutcome> = new Set([
  'asking',
  'answered',
  'awaiting_confirm',
  'awaiting_approval',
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
  out_of_scope: 'out_of_scope',
};

/**
 * SOP 에이전트 노드 핸들러([SOP 에이전트 노드 — 실행](CLE-NODE-SOP-EXEC), [출력과 절차 추적](CLE-NODE-SOP-OUTPUT)).
 *
 * - 첫 진입: 절차집 · 승인 버전 · 연결 · 워크플로우를 확인하고 LLM 을 부르지 않은 채 `ai_conversation` 대기에 들어간다. 확인이
 *   실패하면 대기에 들어가지 않고 `error` 포트로 나간다. 이어받기를 켰고 앞 노드가 넘긴 고객 메시지가 있으면 대기 출력에
 *   첫 턴의 입력을 함께 돌려주고 엔진이 대기하지 않고 그 턴을 돌린다(CLE-NODE-SOP-CARRY 「첫 턴」).
 * - 재개 턴: 체크포인트의 runner 상태로 `runTurn` 을 한 번 부르고 턴 결과를 대기나 포트로 옮긴다. 실패는 던져서
 *   엔진의 턴 에러 처리에 넘긴다(정상 결과로 돌려주면 노드 실행이 `completed` 로 끝난다).
 * - 대화 종료: runner 를 부르지 않고 `user_ended` 포트로 끝낸다.
 * - 결정 턴: 담당자의 결정이나 시한 만료로 재개한 턴이다. 고객이 보낸 글이 없으므로 응답만 대화 기록과 스레드에 남긴다.
 *
 * 턴이 만든 승인 요청과 반영 결과도 반환의 내부 필드에 실어 엔진이 같은 트랜잭션에서 저장하게 한다(`sop-agent-approval.ts`).
 *
 * 재개 턴의 runner 이벤트와 포트로 나갈 때의 `node_end` 는 저장 행으로 바꿔 반환의 내부 필드에 싣는다. 엔진이
 * 체크포인트나 마지막 노드 출력과 같은 트랜잭션에 넣는다(`sop-agent-trace.ts`).
 *
 * principal · identity 와 재귀 깊이, `out_of_scope` 포트의 연결 여부는 엔진이 넘긴 값만 쓴다. 첫 진입은 노드 핸들러 맥락의 같은 이름 필드, 재개는 엔진이 재개 상태에
 * 다시 넣은 값이다. 모두 메모리에만 있고 체크포인트에 넣지 않는다. 권한 판단은 principal 로만 하고 identity 는 runner 가
 * `turn_start` 추적에 싣는 데만 쓴다(CLE-NODE-SOP-EXEC 「턴 맥락」).
 */
export class SopAgentHandler implements ResumableNodeHandler<SopAgentEndReason> {
  metadata = sopAgentNodeMetadata;
  private readonly logger = new Logger(SopAgentHandler.name);

  constructor(
    private readonly runtime?: SopNodeRuntimePort,
    private readonly conversationThreadService?: ConversationThreadService,
    /** 워크플로우 바인딩의 자식 실행을 만드는 함수. 노드 등록이 엔진의 실행 함수로 만들어 넣는다. */
    private readonly workflowRunner?: SopWorkflowRunner,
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
    const { principal, identity, outOfScopePortConnected } =
      context as Partial<SopAgentExecutionContext>;
    const workspaceId = workspaceIdOf(context);
    const caseSeq = openedCaseCountBefore(context);
    const carriedMessage = carriedMessageBefore(context);
    const check = await runtime.check({
      workspaceId,
      procedureBookId: settings.procedureBookId,
      connections: settings.connections,
      workflows: settings.workflows,
    });
    if (!check.ok) {
      const error = checkFailureError(check.failure);
      return {
        config: buildSopAgentConfigEcho(rawConfig),
        output: {
          error: {
            code: error.code,
            message: error.message,
            details: { ...error.details, retryable: false },
          },
          // 대화가 시작되기 전이라 빈 요청 건 목록과 턴 수만 싣는다.
          result: {
            cases: [],
            turnCount: 0,
            ...carriedMessageField(carriedMessage),
          },
        },
        meta: {
          ...buildMeta(EMPTY_SOP_TOKENS, [], settings.model),
          // 읽은 번호를 그대로 넘긴다. 빠뜨리면 다음 방문이 번호를 1 부터 매긴다. 이어받은 메시지도 같다.
          [OPENED_CASE_COUNT_FIELD]: caseSeq,
        },
        port: 'error',
        status: 'ended',
      };
    }

    const state = createInitialSopRunnerState({ caseSeq });
    const session: SopSession = {
      nodeExecutionId: context.nodeExecutionId ?? '',
      checkpoint: {
        state,
        sessionId: uuidv7(),
        tokens: { ...EMPTY_SOP_TOKENS },
        turnDebugHistory: [],
        ...carriedMessageField(carriedMessage),
      },
      messages: [],
      judgmentModel: settings.model,
    };
    const firstTurnInput = settings.carryOverMessage
      ? firstTurnInputOf(carryOverOf(context))
      : null;
    return this.waitingOutput(session, {
      rawConfig,
      principal: principal ?? null,
      message: '',
      prompts: EMPTY_SOP_PROMPTS,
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
        identity: identity ?? null,
        outOfScopePortConnected: outOfScopePortConnected === true,
        recursionDepth: context.recursionDepth,
        conversationThreadRef: context.conversationThread,
        ...(firstTurnInput ? { [FIRST_TURN_INPUT_FIELD]: firstTurnInput } : {}),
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

    // 직전 대기에 보인 카드 · 선택지. 엔진이 직전 대기 출력에서 되돌려 넣는다.
    const shownPrompts = readPendingPrompts(state);
    const input = toTurnInput(
      userMessage,
      options?.source,
      shownPrompts.pendingChoices,
      options?.approval,
    );
    if (
      !input ||
      (input.kind === 'confirmation' &&
        !hasPendingConfirmation(checkpoint.state))
    ) {
      // 형식이 맞지 않는 카드 응답(명령 경계가 먼저 거부한다)이거나 보류 중인 카드가 없는데 온 카드 응답이다.
      // 턴을 돌리지 않고 지금 대기를 그대로 둔다([응답](CLE-NODE-SOP-CARD#응답)). 응답이 없으므로 표지를 달아
      // 엔진이 응답 이벤트 없이 같은 대기만 다시 보내게 한다.
      const waiting = this.waitingOutput(session, {
        rawConfig,
        principal,
        message: lastAssistantText(session.messages),
        prompts: shownPrompts,
        resumeState: state,
      });
      return attachWaitingApprovals(
        { ...waiting, [SOP_TURN_SKIPPED_FIELD]: true },
        state,
        {
          approvals: undefined,
          before: checkpoint.state,
          after: checkpoint.state,
        },
      );
    }

    const workspaceId = stringOf(state.workspaceId) ?? '';
    const check = await runtime.check({
      workspaceId,
      procedureBookId: settings.procedureBookId,
      connections: settings.connections,
      workflows: settings.workflows,
    });
    if (!check.ok) throw checkFailureError(check.failure);

    const llmCalls: LlmCallRecord[] = [];
    const turnIndex = checkpoint.state.counters.turns + 1;
    const trace = new SopTraceCollector();
    const userText = customerTextOf(input, userMessage);
    const turn: SopResumedTurn = {
      state,
      session,
      settings,
      rawConfig,
      principal,
      trace,
      llmCalls,
      turnIndex,
      userText,
      input: failedInputOf(userMessage, options?.source),
      startedAt: Date.now(),
    };
    let result: SopTurnResult;
    try {
      result = await runtime.runTurn(
        turnRequestOf(turn, input, check, {
          signal: options?.signal,
          workflowRunner: this.workflowRunner,
        }),
      );
    } catch (err) {
      // 노드 취소는 실패로 바꾸지 않고 엔진에 AbortError 로 넘긴다(시간 한도와 취소 「취소 신호」).
      rethrowIfNodeCancelled(err, options?.signal);
      throw this.runnerTurnError(
        this.runnerFailure(err, stringOf(state.executionId)),
        turn,
      );
    }

    if (result.outcome === 'error') {
      throw this.llmTurnError(result, turn);
    }
    const endReason = PORT_OUTCOMES[result.outcome];
    if (!endReason && !WAITING_OUTCOMES.has(result.outcome)) {
      throw this.runnerTurnError(
        this.runnerFailure(
          new Error(`unknown SOP turn outcome: ${String(result.outcome)}`),
          stringOf(state.executionId),
        ),
        turn,
      );
    }

    return this.finishedTurnOutput(turn, input, result, endReason);
  }

  /** 에러 없이 끝난 재개 턴의 출력. 노드가 끝났으면 종료 출력이고 아니면 다음 대기다. */
  private finishedTurnOutput(
    turn: SopResumedTurn,
    input: SopTurnInput,
    result: SopTurnResult,
    endReason: SopAgentEndReason | undefined,
  ): NodeHandlerOutput | ResumableNodeHandlerOutput {
    const { state, session, settings, rawConfig, principal, trace } = turn;
    const { llmCalls, turnIndex, userText } = turn;
    const next = advanceSession(session, result, llmCalls, turnIndex);
    // 이미 끝난 요청 건에 온 결정처럼 고객에게 알릴 것이 없는 결정 턴은 응답이 비어 있다. 보이는 글은 직전 응답 그대로다.
    const silent = input.kind === 'approval' && result.reply.text === '';
    const message = silent
      ? lastAssistantText(session.messages)
      : result.reply.text;
    next.messages = [
      ...session.messages,
      ...customerEntry(userText),
      // 답하지 않고 넘기는 턴에는 응답 항목이 없다.
      ...(silent || result.outcome === 'out_of_scope'
        ? []
        : [{ role: 'assistant' as const, content: result.reply.text }]),
    ];
    this.pushThread(state, userText, result.reply.text);
    const noReply = silent ? { [SOP_NO_REPLY_FIELD]: true } : {};

    const scope = traceScopeOf(
      state,
      next.checkpoint.sessionId,
      settings.procedureBookId,
    );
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
        message,
        handoff: result.handoff,
        customerMessage: result.customerMessage,
      });
      return attachTraceRows(
        attachEndedApprovals(
          { ...output, ...noReply },
          state,
          result.approvals,
        ),
        trace,
        scope,
        this.logger,
      );
    }
    const waiting = this.waitingOutput(next, {
      rawConfig,
      principal,
      message,
      prompts: {
        pendingConfirmations: toPendingConfirmations(result.reply.cards),
        pendingChoices: toPendingChoices(result.reply.choices),
      },
      resumeState: state,
    });
    return attachTraceRows(
      attachWaitingApprovals({ ...waiting, ...noReply }, state, {
        approvals: result.approvals,
        before: session.checkpoint.state,
        after: next.checkpoint.state,
      }),
      trace,
      scope,
      this.logger,
    );
  }

  /**
   * 대화 종료 명령과 엔진의 재개 턴 에러 마감이 부른다. runner 를 부르지 않는다. 턴 번호는 runner 를 부르지 않은
   * 이 턴의 번호(지금까지 돈 턴 수 + 1)다. 추적에는 `node_end` 를 남기고 `error` 종료면 그 앞에 `error` 이벤트를
   * 남긴다.
   *
   * 재개 턴에서 핸들러가 에러 출력을 미리 만들어 던졌으면 엔진은 이 메서드를 부르지 않는다
   * ({@link turnErrorOutputOf}). 여기 오는 `error` 는 턴을 돌리기 전의 실패(연결 확인 실패 등)다.
   */
  endMultiTurnConversation(
    state: Record<string, unknown>,
    endReason: SopAgentEndReason,
    errorPayload?: { code: string; message: string; details?: unknown },
    failedUserMessage?: string,
    failedUserMessageSource?: ResumableMessageSource,
  ): unknown {
    const readable = readSopCheckpoint(state);
    const checkpoint = readable ?? {
      state: createInitialSopRunnerState({
        caseSeq: openedCaseCountOfState(state.state),
      }),
      sessionId: stringOf(state.sessionId) ?? '',
      tokens: { ...EMPTY_SOP_TOKENS },
      turnDebugHistory: [],
      // 체크포인트를 읽지 못해도 이어받은 메시지는 남긴다. 빠뜨리면 다음 방문이 같은 메시지를 또 이어받는다.
      ...carriedMessageField(readCarriedMessage(state.carriedMessage)),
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
    const error =
      endReason === 'error'
        ? sopErrorBlock(
            errorPayload?.code ?? ErrorCode.SOP_TURN_FAILED,
            errorPayload?.message ?? 'SOP turn failed.',
            errorPayload?.details,
          )
        : null;
    const trace = new SopTraceCollector();
    const scope = traceScopeOf(
      state,
      checkpoint.sessionId,
      settings.procedureBookId,
    );
    const turnIndex = checkpoint.state.counters.turns + 1;
    if (error) {
      recordTurnError(trace, scope, {
        turnIndex,
        bookVersion: checkpoint.state.lastVersion,
        data: {
          scope: 'runner',
          kind: error.code,
          message: error.message,
          retryable: error.details.retryable,
        },
      });
    }
    recordNodeEnd(trace, scope, {
      turnIndex,
      bookVersion: checkpoint.state.lastVersion,
      port: endReason,
      cases: checkpoint.state.cases,
      turns: checkpoint.state.counters.turns,
    });
    const output = attachTraceRows(
      attachEndedApprovals(ended, state),
      trace,
      scope,
      this.logger,
    );
    if (!error) return output;

    const failed: SopFailedInput | null =
      failedUserMessage === undefined
        ? null
        : failedInputOf(failedUserMessage, failedUserMessageSource);
    // 체크포인트를 읽지 못한 재개는 되돌아갈 턴 전 상태가 없다. 다시 돌릴 수 없으므로 싣지 않는다.
    return withErrorBlock(
      output,
      error,
      readable
        ? () => buildSopRetryState(readable, session.messages, failed)
        : null,
    );
  }

  /**
   * runner 가 LLM 에러로 끝낸 턴의 에러 출력을 만들어 에러에 싣는다([CLE-EXEC-STATE-TURNFAIL](CLE-EXEC-STATE-TURNFAIL)).
   * 상태는 턴 전 그대로다. 턴 처리가 만든 고정 안내를 응답으로 남겨 고객이 응답 없이 끊기지 않게 한다. 그 턴의 LLM
   * 호출 기록과 runner 의 추적(`llm` · `error` · `reply` · `turn_end`)에 `node_end` 를 더해 싣는다.
   */
  private llmTurnError(
    result: SopTurnResult,
    turn: SopResumedTurn,
  ): SopNodeError {
    const err = sopLlmTurnError(
      result.error?.kind ?? 'unavailable',
      result.error?.retryAfterMs,
    );
    const reply = result.reply.text;
    const next = advanceSession(
      turn.session,
      result,
      turn.llmCalls,
      turn.turnIndex,
    );
    next.messages = [
      ...turn.session.messages,
      ...customerEntry(turn.userText),
      ...(reply !== '' ? [{ role: 'assistant' as const, content: reply }] : []),
    ];
    this.pushThread(turn.state, turn.userText, reply);
    const output = this.turnErrorOutput(err, turn, next, reply, {
      approvals: result.approvals,
    });
    return attachTurnErrorOutput(err, { output, hasReply: reply !== '' });
  }

  /**
   * runner 예외로 끝난 턴의 에러 출력을 만들어 에러에 싣는다. 상태는 턴 전 그대로이고 이번 턴의 응답은 없다. 그때까지
   * 모은 LLM 호출 기록 · 토큰과 runner 의 추적에 `error`(`scope: 'runner'`) · `node_end` 를 더해 싣는다.
   */
  private runnerTurnError(
    err: SopNodeError,
    turn: SopResumedTurn,
  ): SopNodeError {
    const next = advanceSession(
      turn.session,
      {
        state: turn.session.checkpoint.state,
        trace: turn.trace.events,
        timings: { totalMs: Date.now() - turn.startedAt },
      },
      turn.llmCalls,
      turn.turnIndex,
    );
    next.messages = [...turn.session.messages, ...customerEntry(turn.userText)];
    this.pushThread(turn.state, turn.userText, '');
    const output = this.turnErrorOutput(
      err,
      turn,
      next,
      lastAssistantText(turn.session.messages),
      { runnerError: { scope: 'runner', kind: err.code } },
    );
    return attachTurnErrorOutput(err, { output, hasReply: false });
  }

  /**
   * 재개 턴 에러의 노드 출력. `error` 포트로 끝난 출력에 `output.error` 를 싣고, 재시도할 수 있으면 턴 전 상태와 그
   * 턴의 입력을 `_retryState` 로 싣는다. `runnerError` 를 주면 `node_end` 앞에 그 `error` 이벤트를 남긴다. `approvals` 는
   * 턴이 에러로 끝나기 전에 실행한 승인 action 의 결과다. runner 가 던진 예외에는 없다.
   */
  private turnErrorOutput(
    err: SopNodeError,
    turn: SopResumedTurn,
    next: SopSession,
    message: string,
    extra: {
      runnerError?: { scope: 'runner'; kind: string };
      approvals?: SopTurnApprovals;
    },
  ): Record<string, unknown> {
    const { runnerError, approvals } = extra;
    const error = sopErrorBlock(err.code, err.message, err.details);
    const { checkpoint } = next;
    const scope = traceScopeOf(
      turn.state,
      checkpoint.sessionId,
      turn.settings.procedureBookId,
    );
    // 에러로 끝난 턴은 상태가 턴 전 그대로라 첫 턴이면 승인 버전이 없다. runner 가 이 턴에 쓴 버전을 먼저 본다.
    const bookVersion =
      turnBookVersion(turn.trace) ?? checkpoint.state.lastVersion;
    if (runnerError) {
      recordTurnError(turn.trace, scope, {
        turnIndex: turn.turnIndex,
        bookVersion,
        data: {
          ...runnerError,
          message: error.message,
          retryable: error.details.retryable,
        },
      });
    }
    recordNodeEnd(turn.trace, scope, {
      turnIndex: turn.turnIndex,
      bookVersion,
      port: 'error',
      cases: checkpoint.state.cases,
      turns: checkpoint.state.counters.turns,
    });
    const ended = this.endedOutput(next, {
      rawConfig: turn.rawConfig,
      principal: turn.principal,
      endReason: 'error',
      message,
      handoff: null,
    });
    const output = attachTraceRows(
      attachEndedApprovals(ended, turn.state, approvals),
      turn.trace,
      scope,
      this.logger,
    );
    return withErrorBlock(output, error, () =>
      buildSopRetryState(
        turn.session.checkpoint,
        turn.session.messages,
        turn.input,
      ),
    );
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

  /**
   * 고객 입력과 응답을 대화 스레드에 쌓는다. 스레드가 없으면(테스트 · 옛 경로) 건너뛴다. 이어받은 첫 턴의 고객 메시지는 앞
   * 노드가 이미 쌓았으므로 응답만 쌓는다. 결정 턴에는 고객이 보낸 글이 없다.
   */
  private pushThread(
    state: Record<string, unknown>,
    userText: string | null,
    replyText: string,
  ): void {
    const thread = state.conversationThreadRef as
      ConversationThread | undefined;
    if (!this.conversationThreadService || !thread) return;
    const holder: ThreadHolder = { conversationThread: thread };
    const node = nodeRefOf(state);
    if (userText !== null && !isCarriedOverTurn(state)) {
      this.conversationThreadService.appendAiUserMessage(holder, {
        node,
        content: userText,
      });
    }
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
      /** 이번 대기에 보일 확인 카드 · 선택지. 카드가 있으면 `sop_confirmation` 으로 기다린다. */
      prompts: Readonly<SopPendingPrompts>;
      resumeState: Record<string, unknown>;
    },
  ): ResumableNodeHandlerOutput {
    const { checkpoint } = session;
    const { pendingConfirmations, pendingChoices } = args.prompts;
    const resumeState = { ...args.resumeState };
    // 이어받는 중이라는 표지는 첫 턴에만 쓴다. 다음 턴의 고객 메시지는 대화 스레드에 쌓아야 한다.
    delete resumeState[CARRIED_OVER_FIELD];
    const result = buildResult(session, {
      endReason: null,
      message: args.message,
      principal: args.principal,
      handoff: null,
      portExit: false,
    });
    return {
      config: buildSopAgentConfigEcho(args.rawConfig),
      output: { result },
      meta: {
        ...buildMeta(
          checkpoint.tokens,
          checkpoint.turnDebugHistory,
          session.judgmentModel,
        ),
        interactionType:
          pendingConfirmations.length > 0
            ? SOP_CONFIRMATION_INTERACTION_TYPE
            : 'ai_conversation',
      },
      status: 'waiting_for_input',
      _resumeState: {
        ...resumeState,
        pendingConfirmations: [...pendingConfirmations],
        pendingChoices: [...pendingChoices],
        principal: args.principal,
        sopStateVersion: SOP_RUNNER_STATE_VERSION,
        state: serializeSopRunnerState(checkpoint.state),
        sessionId: checkpoint.sessionId,
        tokens: checkpoint.tokens,
        turnDebugHistory: checkpoint.turnDebugHistory,
        ...carriedMessageField(checkpoint.carriedMessage),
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
      /** `out_of_scope` 로 끝날 때만 준다 */
      customerMessage?: string;
    },
  ): NodeHandlerOutput & { output: Record<string, unknown> } {
    const { checkpoint } = session;
    return {
      config: buildSopAgentConfigEcho(args.rawConfig),
      output: {
        result: buildResult(session, {
          endReason: args.endReason,
          message: args.message,
          principal: args.principal,
          handoff: args.handoff,
          customerMessage: args.customerMessage,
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
        [OPENED_CASE_COUNT_FIELD]: checkpoint.state.counters.caseSeq,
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

/** 재개 턴 하나. runner 를 부르기 전에 모은 값과 그 턴의 추적 수집기 · LLM 호출 기록이다. */
interface SopResumedTurn {
  state: Record<string, unknown>;
  /** 턴 전 세션 */
  session: SopSession;
  settings: SopNodeSettings;
  rawConfig: Record<string, unknown>;
  principal: VerifiedPrincipal | null;
  trace: SopTraceCollector;
  llmCalls: LlmCallRecord[];
  turnIndex: number;
  /** 대화 기록과 스레드에 남길 고객 입력. 확인 카드 응답은 결정 문구이고 결정 턴은 null 이다 */
  userText: string | null;
  /** 다시 돌릴 때 보낼 입력 원문 */
  input: SopFailedInput;
  startedAt: number;
}

/** 재개 턴 하나를 runner 에 넘길 요청으로 옮긴다. */
function turnRequestOf(
  turn: SopResumedTurn,
  input: SopTurnInput,
  check: Extract<SopNodeCheckResult, { ok: true }>,
  deps: { signal?: AbortSignal; workflowRunner?: SopWorkflowRunner },
): SopNodeTurnRequest {
  const { state, session, settings, principal, trace, llmCalls, turnIndex } =
    turn;
  const identity = identityOf(state);
  return {
    procedureBookId: settings.procedureBookId ?? '',
    state: session.checkpoint.state,
    input,
    ctx: {
      nodeId: stringOf(state.nodeId) ?? '',
      nodeExecutionId: stringOf(state.nodeExecutionId) ?? '',
      workflowId: stringOf(state.workflowId) ?? '',
      executionId: stringOf(state.executionId) ?? '',
      workspaceId: stringOf(state.workspaceId) ?? '',
      dryRun: state.dryRun === true,
      ...(deps.signal ? { signal: deps.signal } : {}),
      principal,
      // 추적 전용. runner 가 `turn_start.identity` 에 싣고 권한 판단에는 쓰지 않는다. 펼친 객체로 넘겨 runner 맥락의
      // `Record<string, unknown>` 타입에 맞춘다.
      identity: identity ? { ...identity } : null,
      // 설정과 연결선이 모두 있어야 켠다. 하나라도 없으면 턴 처리가 전처럼 되묻는다. 연결 여부는 엔진이 넘긴 값만 본다.
      ...(settings.outOfScopePort && state.outOfScopePortConnected === true
        ? { outOfScopeAllowed: true }
        : {}),
      // 넘기지 않으면 runner 는 고객이 확정한 승인 수준 action 을 전처럼 담당자에게 넘긴다.
      ...(settings.approvalAction === 'wait'
        ? { approvalWait: settings.approvalWait }
        : {}),
      connections: check.connections,
      workflows: check.workflows,
      recursionDepth: recursionDepthOf(state),
      knowledgeBase: settings.knowledgeBaseId
        ? {
            id: settings.knowledgeBaseId,
            threshold: settings.ragThreshold,
          }
        : null,
      limits: {
        // 노드 설정에 두지 않는 한도 여덟 개. runner 는 환경 변수를 읽지 않으므로 여기서 읽어 넘긴다.
        ...sopServerLimits(),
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
    workflowRunner: deps.workflowRunner,
  };
}

/** 이 실행의 재귀 깊이. 최상위 실행은 0 이고 엔진 맥락의 기본값과 같다. */
function recursionDepthOf(state: Record<string, unknown>): number {
  return typeof state.recursionDepth === 'number' ? state.recursionDepth : 0;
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
    case 'SOP_WORKFLOW_MISSING':
      return new SopNodeError(
        ErrorCode.SOP_WORKFLOW_MISSING,
        `Workflow for "${failure.workflow}" is missing or unusable (${failure.cause}).`,
        { workflow: failure.workflow, cause: failure.cause },
      );
  }
}

/** 대화 기록과 스레드에 남길 고객 입력. 결정 턴은 고객이 보낸 글이 없어 null 이다. */
function customerTextOf(
  input: SopTurnInput,
  userMessage: string,
): string | null {
  if (input.kind === 'approval') return null;
  return input.kind === 'confirmation'
    ? CONFIRMATION_LABELS[input.decision]
    : userMessage;
}

function customerEntry(userText: string | null): SopChatMessage[] {
  return userText === null ? [] : [{ role: 'user', content: userText }];
}

/** 다시 돌릴 때 쓸 입력. 결정 턴의 `userMessage` 는 승인 요청 ID 다. */
function failedInputOf(
  userMessage: string,
  source: ResumableMessageSource = 'ai_message',
): SopFailedInput {
  return source === 'sop_approval'
    ? { approvalRequestId: userMessage }
    : { message: userMessage, source };
}

/**
 * 재개 입력을 runner 입력으로 바꾼다([턴 처리](CLE-NODE-SOP-EXEC#턴-처리)). 카드 응답은 `formData` 의 키를 그대로
 * 옮기고 형식이 맞지 않으면 null 이다. 메시지는 직전 대기에 보인 선택지 문구와 정확히 같으면 고르기 응답이다
 * ([선택지](CLE-NODE-SOP-CARD#선택지)). 결정 턴은 엔진이 승인 요청 행에서 읽은 결정을 그대로 쓰고, 결정이 없으면 null 이다.
 */
export function toTurnInput(
  userMessage: string,
  source: ResumableMessageOptions['source'] | undefined,
  pendingChoices: readonly SopPendingChoice[] = [],
  approval?: ResumableMessageOptions['approval'],
): SopTurnInput | null {
  if (source === 'sop_approval') {
    return approval ? { kind: 'approval', ...approval } : null;
  }
  if (source !== 'form_submitted') {
    const choice = matchChoice(userMessage, pendingChoices);
    return choice
      ? { kind: 'choice', ...choice }
      : { kind: 'message', text: userMessage };
  }
  let data: unknown;
  try {
    data = JSON.parse(userMessage);
  } catch {
    return null;
  }
  const checked = checkSopCardResponse(data);
  if (!checked.ok) return null;
  return { kind: 'confirmation', ...checked.value };
}

/** 카드 응답을 대화 기록과 스레드에 남길 버튼 문구 */
const CONFIRMATION_LABELS: Record<'confirm' | 'cancel' | 'modify', string> = {
  confirm: '확정',
  cancel: '취소',
  modify: '수정',
};

/**
 * 에러로 끝난 노드 출력에 `output.error` 를 싣고, 재시도할 수 있으면(`retryable`) 턴 전 상태를 `_retryState` 로 싣는다.
 * `retryState` 가 null 이면 싣지 않는다.
 */
function withErrorBlock<T extends { output: Record<string, unknown> }>(
  output: T,
  error: ReturnType<typeof sopErrorBlock>,
  retryState: (() => Record<string, unknown>) | null,
): T & Record<string, unknown> {
  return {
    ...output,
    output: { ...output.output, error },
    ...(error.details.retryable && retryState
      ? { _retryState: retryState() }
      : {}),
  };
}
