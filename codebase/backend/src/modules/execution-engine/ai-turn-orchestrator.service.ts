import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import {
  Execution,
  ExecutionStatus,
} from '../executions/entities/execution.entity';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
import { Node } from '../nodes/entities/node.entity';
import {
  ExecutionContext,
  NodeHandlerOutput,
  ResumableMessageSource,
  ResumableNodeHandler,
  SopApprovalTurnInput,
  isResumableNodeHandler,
} from '../../nodes/core/node-handler.interface';
import { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import {
  isCarriedOverTurn,
  takeFirstTurnInput,
} from '../../nodes/core/first-turn-input';
import { turnErrorOutputOf } from '../../nodes/core/turn-error-output';
import { conversationConfigEchoOf } from '../../nodes/ai/shared/conversation-config-echo';
import { extractAiTurnErrorPayload } from '../../nodes/ai/shared/llm-error-payload';
import { ExecutionContextService } from './context/execution-context.service';
import { latestRowInCall } from './utils/node-execution-rows';
import type { ResumeState } from './utils/resume-state.schema';
import type { TransitionOptions } from './state/state-machine';
import { ExecutionEventEmitter } from './events/execution-event-emitter.service';
import {
  ExecutionEventType,
  NodeEventType,
} from '../websocket/websocket-events.types';
import { redactThreadForPublic } from '../../shared/conversation-thread/thread-renderer';
import {
  deepRedactSecrets,
  redactSecrets,
} from '../../shared/utils/sanitize-error-message';
import {
  adaptHandlerReturn,
  storedOutputAsStructured,
  toEngineFlatShape,
  toRoutedFlatOutput,
} from './handler-output.adapter';
import {
  PARK_RELEASED,
  type ProcessTurnResult,
} from '../../shared/execution-resume/process-turn-result';
import type { ResumeTurnContext } from './resume-turn-dispatch';
import type { ContinuationPayload } from './queues/continuation-execution.queue';
import { parallelDepthOf } from './graph/parallel-precheck';
import { ExecutionCancelledError } from './workflow-errors';
import { assertLinkedTransitionApplied } from './linked-transition-guard';
import { withCallDepth } from './retry-call-path';
import {
  RehydrationError,
  aiPersistedInteractionTypeOf,
  aiWaitingInteractionTypeOf,
  withConversationMeta,
  withInteractionMeta,
  withSourceMarker,
  buildConversationConfigFromOutput,
  buildConversationMetaFromResumeState,
  buildAiMessageDebugFromResumeState,
  buildAiResumedSnapshot,
  userMessageSignalApplies,
  type AiResumeInteraction,
} from './ai-conversation-helpers';
// C-1 step3 (W3) — `WaitingInteractionType` 정의는 interaction-type-registry.md
// §1.1 핀에 따라 엔진 파일에 잔류한다. 타입 전용 import 라 런타임에 소거되어
// orchestrator→엔진 값 순환을 만들지 않는다 (값 helper 는 위 helper 모듈에서).
import type { WaitingInteractionType } from './execution-engine.service';
import {
  ENGINE_DRIVER,
  type AiTurnEngineDriver,
  type LinkedTransactionWrite,
} from './engine-driver.interface';
import {
  SOP_AGENT_NODE_TYPE,
  restoreSopPendingPrompts,
  sopApprovalTurnInputOf,
  sopConversationPromptsOf,
  sopNodeEndWriteOf,
  sopResumedFormData,
  sopTurnEndedWithoutReply,
  sopTurnRecordOf,
  sopTurnWithoutReply,
  withSopConversationPrompts,
  type SopTurnRecord,
} from './utils/sop-agent-engine';
import { SopApprovalNotifier } from '../sop/approval/sop-approval-notifier';
import { readSopApprovalSignal } from '../sop/approval/sop-approval-request.store';
import { logSopTraceViolations } from '../sop/metrics/sop-violation-log';

/**
 * 재개 턴 하나를 저장할 때 함께 할 일. 노드 실행을 저장하는 상태 전이(재대기 · 노드 마감)에 넘긴다.
 *
 * - `writeInTransaction`: 그 저장과 같은 트랜잭션에서 쓰는 그 턴의 기록(SOP 추적 이벤트 · 고객 요청 승인).
 * - `afterCommit`: 저장이 커밋된 뒤 보내는 그 턴의 이벤트(`execution.ai_message`, SOP 추적 묶음 `execution.sop_trace`,
 *   후속 `execution.waiting_for_input` 순서). 종결 가드가 저장을 막으면 보내지 않는다(CLE-NODE-SOP-EXEC 「실시간 이벤트」).
 *   커밋된 뒤이므로 던져도 호출부로 전파하지 않고 로그만 남긴다(`runAfterCommit`).
 */
interface AiTurnSaveHooks {
  writeInTransaction?: LinkedTransactionWrite;
  afterCommit?: () => Promise<void>;
}

/** 재개 턴 하나의 입력 */
interface ResumeTurnInput {
  /**
   * 입력 origin 신호. spec/4-nodes/3-ai/1-ai-agent.md §6.2 step 2.c.bypass —
   * `pendingFormToolCall` set + `source: 'ai_message'` 면 handler 가 cancelled
   * tool_result fallback 으로 분기한다.
   */
  source: ResumableMessageSource;
  /** 고객 메시지. 폼 제출이면 폼 값을 JSON 으로 바꾼 것이고 담당자의 결정이면 승인 요청 ID 다. */
  message: string;
  /** 폼 제출 값. 재개 스냅샷의 `output.interaction.data` 에 싣는다. */
  formData?: Record<string, unknown>;
  /** 저장된 담당자의 결정. 이미 반영했거나 닫힌 요청이면 없다. */
  approval?: SopApprovalTurnInput;
}

/**
 * 재개 스냅샷을 노드 실행 행에 쓸 수 있는 행 상태. 재개 claim 뒤(`running`)이거나
 * claim 없는 옛 진입(`waiting_for_input`)일 때만 쓴다. 그사이 취소 등으로 종결된 행은 덮지 않는다.
 */
const RESUME_SNAPSHOT_PERSISTABLE_ROW_STATUSES: NodeExecutionStatus[] = [
  NodeExecutionStatus.RUNNING,
  NodeExecutionStatus.WAITING_FOR_INPUT,
];

/**
 * C-1 step2 (strangler-fig) — AI 멀티턴 생명주기를 god-class
 * `ExecutionEngineService` 에서 추출한 전담 orchestrator.
 *
 * **책임**: 최초 진입(`waitForAiConversation`. 입력 대기로 들어가되 핸들러가 첫 턴의 입력을
 * 실었으면 대기하지 않고 그 턴을 돌린다)·§7.5 rehydration resume
 * (`handleAiResumeTurn`/`processAiResumeTurn`)·단발 turn 처리(`handleAiMessageTurn`)·
 * 대화 종료/오류 finalize. 엔진 잔류 상태/라이프사이클 메서드는
 * `AiTurnEngineDriver`(소비자별 ISP slice; token `ENGINE_DRIVER`,
 * `useExisting: ExecutionEngineService`) 경유로 호출한다.
 * 메서드 본문은 추출 전과 **완전히 동일**하게 보존됐고, `this.<engine-stays>`
 * 호출만 `this.driver.<…>` 로 재배선됐다.
 *
 * 엔진의 public 진입점(`continueAiConversation`/`endAiConversation`)과 resume
 * registry(`ai_conversation` 항목)는 본 orchestrator 로 위임한다.
 */
@Injectable()
export class AiTurnOrchestrator {
  private readonly logger = new Logger(AiTurnOrchestrator.name);

  constructor(
    private readonly handlerRegistry: NodeHandlerRegistry,
    private readonly contextService: ExecutionContextService,
    private readonly eventEmitter: ExecutionEventEmitter,
    @InjectRepository(NodeExecution)
    private readonly nodeExecutionRepository: Repository<NodeExecution>,
    @Inject(ENGINE_DRIVER)
    private readonly driver: AiTurnEngineDriver,
    private readonly approvalNotifier: SopApprovalNotifier,
  ) {}

  /**
   * Multi-turn AI 재개(§7.5) handler — `_resumeCheckpoint` 로 `_resumeState` 를
   * 재구성(`buildRetryReentryState` 는 retry 재진입과 공유하는 재구성기)해
   * nodeOutputCache 에 seed 한 뒤, 도착 turn(payload)을 단발 처리한다
   * (`processAiResumeTurn`). 계속이면 re-park(`PARK_RELEASED`)로 세그먼트 종료,
   * 종료면 `void` 반환 후 호출측 그래프 순회로 이어진다. 재구성 실패(schema drift /
   * 손상)는 graceful `RESUME_INCOMPATIBLE_STATE`.
   */
  async handleAiResumeTurn(ctx: ResumeTurnContext): Promise<ProcessTurnResult> {
    let resumeState: Record<string, unknown>;
    try {
      ({ resumeState } = this.driver.buildRetryReentryState(
        ctx.savedExecution,
        ctx.node,
        ctx.context,
        ctx.resumeCheckpoint as Record<string, unknown>,
        // #501 회귀 — resume 턴의 통합 usage-log attribution 을 위해 대기
        // NodeExecution row id 를 재구성 state 에 재주입한다 (checkpoint 미영속).
        {
          resumeMode: true,
          nodeExecutionId: ctx.nodeExec?.id,
          ...(ctx.outOfScopePortConnected !== undefined
            ? { outOfScopePortConnected: ctx.outOfScopePortConnected }
            : {}),
        },
      ));
    } catch (err) {
      throw new RehydrationError(
        'RESUME_INCOMPATIBLE_STATE',
        `Multi-turn AI 노드(${ctx.node.type}) _resumeCheckpoint 재구성 실패: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    // SOP 에이전트 노드는 직전 대기에 보인 확인 카드 · 선택지를 대기 저장 출력에서 이어 받는다(체크포인트에 없다).
    restoreSopPendingPrompts(ctx.node.type, resumeState, ctx.cachedOutput);
    // 재구성한 `_resumeState` 를 nodeOutputCache 에 주입 (handleAiMessageTurn /
    // emitAiWaitingForInput 양쪽이 올바른 shape 을 보도록). 재개 턴이 끝나면
    // finalize 가 두 캐시를 다시 쓰므로 여기서는 시드만 한다.
    this.contextService.seedNodeOutput(
      this.driver.contextKeyOf(ctx.context),
      ctx.node.id,
      {
        ...(ctx.cachedOutput ?? {}),
        _resumeState: resumeState,
      },
    );
    return this.processAiResumeTurn(
      ctx.savedExecution,
      ctx.executionId,
      ctx.node,
      ctx.context,
      ctx.nodeExec,
      resumeState,
      ctx.payload,
    );
  }

  async waitForAiConversation(
    savedExecution: Execution,
    executionId: string,
    node: Node,
    context: ExecutionContext,
  ): Promise<ProcessTurnResult> {
    const nodeOutput = context.nodeOutputCache[node.id] as Record<
      string,
      unknown
    >;
    // WARN #18 — resumeState 가 undefined 일 때 buildConversationMetaFromResumeState
    // 호출이 TypeError 던지던 문제 해소. 핸들러가 _resumeState 를 누락한 비정상
    // 상황에서도 빈 객체로 fallback 하여 nullable propagation 차단.
    const resumeState =
      (nodeOutput._resumeState as ResumeState | undefined) ?? {};

    // ENG-RC-* — multi-turn resume 핸들러는 ExecutionContext 가 아닌 state 만
    // 인자로 받으므로 (`processMultiTurnMessage(message, state)`), 첫 turn 이
    // waiting_for_input 으로 진입할 때 엔진이 raw config snapshot 을 state 에
    // 자동으로 합쳐 후속 turn 에서 `state.rawConfig` 로 일관되게 접근할 수 있게 한다.
    // 핸들러가 명시적으로 설정한 rawConfig 가 있다면 존중한다 (덮어쓰지 않음).
    if (!('rawConfig' in resumeState)) {
      resumeState.rawConfig = Object.freeze({ ...(node.config ?? {}) });
    }

    const nodeExec = await this.nodeExecutionRepository.findOne(
      latestRowInCall(executionId, node.id, context),
    );

    // 핸들러가 첫 턴의 입력을 실었으면 대기하지 않고 재개 턴과 같은 길로 한 번 돌린다(CLE-NODE-SOP-CARRY 「첫 턴」).
    const firstTurn = takeFirstTurnInput(resumeState);
    if (firstTurn && this.canReceiveReply(executionId, context)) {
      Object.assign(resumeState, firstTurn.resumeFields);
      await this.driver.saveDurableResumeSnapshot(savedExecution, context);
      return this.processAiResumeTurn(
        savedExecution,
        executionId,
        node,
        context,
        nodeExec,
        resumeState,
        { type: 'ai_message', message: firstTurn.message },
      );
    }

    await this.emitAiWaitingForInput(
      savedExecution,
      executionId,
      node,
      context,
      nodeExec,
      nodeOutput,
      resumeState,
    );

    // exec-park D6 full B3 — turn-park: 초기 AI 응답 emit + park 가 끝났으므로 루프
    // 없이 즉시 PARK_RELEASED 반환(세그먼트 종료, 코루틴 해제). top-level / 중첩
    // executeInline 공통. 다음 turn 입력은 새 continuation job → §7.5 rehydration 의
    // 단발 turn 처리({@link processAiResumeTurn})로 재개한다. emitAiWaitingForInput 가
    // _resumeCheckpoint + conversation_thread + user_variables 를 durable 영속했으므로
    // 무손실. 옛 in-memory 장수 루프(runAiConversationLoop)는 제거됐다 — 응답 없는
    // 대화도 in-process 메모리 0 점유(bounded).
    return PARK_RELEASED;
  }

  /**
   * 대기한 뒤 고객의 다음 메시지를 받아 이어 갈 수 있는 자리인가. 아니면 첫 턴을 돌리지 않고 입력을 버린다. 거기서
   * 돌리면 고객이 답할 수 없는 대화가 시작된다.
   *
   * - Background 본문: 맥락의 키가 실행 ID 가 아니다.
   * - 컨테이너 회차 · Parallel 분기: 바로 놓인 노드도 거기서 부른 서브 워크플로우 안의 노드도 여기 오기 전에 엔진이
   *   막는다. 그 앞단이 빠져도 답할 수 없는 대화를 시작하지 않게 여기서도 본다.
   */
  private canReceiveReply(
    executionId: string,
    context: ExecutionContext,
  ): boolean {
    return (
      this.driver.contextKeyOf(context) === executionId &&
      !context.itemContext &&
      !context.loopContext &&
      // 1 은 Parallel 분기 밖이다.
      parallelDepthOf(context) === 1
    );
  }

  /**
   * exec-park D4/D6 — §7.5 rehydration 의 멀티턴 AI **단발 turn 처리기**. 옛 in-memory
   * 장수 루프를 대체한다(top-level + 중첩 executeInline 공통, full B3): 도착한
   * continuation `payload` 1건만 처리하고, 대화가 **계속**되면 다음 turn 을 위해
   * re-park(durable 영속 +
   * `waiting_for_input` 전이)한 뒤 `PARK_RELEASED` 를 반환해 세그먼트를 종료한다
   * (코루틴 해제 — 응답 없는 대화도 in-process 메모리 0 점유). 대화가 **종료**되면
   * {@link finalizeAiNode} 로 노드를 단말 마킹하고 `void` 를 반환해 caller
   * (`driveResumeAwaited`)가 남은 그래프 순회를 잇게 한다.
   *
   * 호출 시점 Execution 은 RUNNING(driveResumeAwaited 전이). re-park 시
   * {@link emitAiWaitingForInput} 가 RUNNING→WAITING_FOR_INPUT 으로 되돌리며
   * `_resumeCheckpoint`(§1.3) + `conversation_thread`(V084) + `user_variables`(V085)
   * 를 durable 영속 → 다음 turn rehydration 무손실. (응답은 `handleAiMessageTurn` 가
   * `AI_MESSAGE` 로, 이어 re-park 가 `EXECUTION_WAITING_FOR_INPUT` 로 emit.)
   *
   * @param opts 재진입 opt-in. `applyRetryLastTurn` 만 켜고 일반 resume turn 은 넘기지
   *   않는다. 종료 turn 의 `finalizeAiNode` 와 계속 turn 의 re-park 에 그대로 넘긴다
   *   (불변식은 {@link TransitionOptions}).
   * @returns 계속(re-park) 시 `PARK_RELEASED`, 종료 시 `void`.
   */
  async processAiResumeTurn(
    savedExecution: Execution,
    executionId: string,
    node: Node,
    context: ExecutionContext,
    nodeExec: NodeExecution | null,
    resumeState: Record<string, unknown>,
    payload: unknown,
    opts?: TransitionOptions,
  ): Promise<ProcessTurnResult> {
    const contextKey = this.driver.contextKeyOf(context);
    // W10 (ai-review) — `payload` 는 §7.5 rehydration 의 새 진입점이라 방어적 null
    // guard. null/비객체(또는 `type` 부재) continuation 은 `action.type` 접근 전에
    // 걸러 warn 후 re-park 한다 (옛 loop 의 unknown 분기와 동형 — 대화 alive 유지).
    if (
      payload === null ||
      typeof payload !== 'object' ||
      typeof (payload as { type?: unknown }).type !== 'string'
    ) {
      this.logger.warn(
        `[processAiResumeTurn] malformed continuation payload (type 부재/비객체) for execution=${executionId} — re-park`,
      );
      await this.reparkAiResumeTurn(
        savedExecution,
        context,
        nodeExec,
        node,
        opts,
      );
      return PARK_RELEASED;
    }
    const action = payload as ContinuationPayload;

    // 대화 종료 신호 — 노드 단말 마킹 후 caller 가 그래프 진행.
    if (action.type === 'ai_end_conversation') {
      const record = this.handleAiEndConversation(
        executionId,
        contextKey,
        node,
        resumeState,
        nodeExec,
      );
      // 대화 종료에는 응답이 없다. 커밋 뒤 `node_end` 추적 묶음을 노드 완료 이벤트 앞에 보낸다.
      await this.finalizeAiNode(
        savedExecution,
        executionId,
        node,
        context,
        nodeExec,
        'COMPLETED',
        opts,
        {
          writeInTransaction: record?.write,
          afterCommit: () =>
            Promise.resolve(this.emitSopTrace(executionId, node, record)),
        },
      );
      return;
    }

    const input = await this.resumeTurnInputOf(executionId, node, action, opts);
    // 정상 turn (ai_message / form_submitted: AI render_form 응답 / sop_approval: 담당자의 결정) — 한 turn 처리.
    if (input) {
      const turn = await this.handleAiMessageTurn(
        executionId,
        contextKey,
        node,
        input,
        resumeState,
        nodeExec,
      );
      if (turn.finalStatus === 'FAILED') {
        await this.finalizeAiNode(
          savedExecution,
          executionId,
          node,
          context,
          nodeExec,
          'FAILED',
          opts,
          turn.hooks,
        );
        return;
      }
      if (turn.ended) {
        await this.finalizeAiNode(
          savedExecution,
          executionId,
          node,
          context,
          nodeExec,
          'COMPLETED',
          opts,
          turn.hooks,
        );
        return;
      }
      // 계속 — 다음 turn 을 위해 re-park (durable 영속 + WAITING 전이). 응답 이벤트는 커밋 뒤에 보낸다.
      await this.reparkAiResumeTurn(
        savedExecution,
        context,
        nodeExec,
        node,
        opts,
        turn.hooks,
      );
      return PARK_RELEASED;
    }

    // spec/4-nodes/6-presentation/0-common.md §10.9 line 407 — ai_conversation 대기
    // 중 presentation 본체 버튼은 표시·라우팅 안 됨. 도달(stale telegram
    // inline_keyboard 재시도 등) 시 graceful: 상태 변경 없이 re-park (대화 alive 유지).
    if (action.type === 'button_click') {
      this.logger.warn(
        '[processAiResumeTurn] button_click received during ai_conversation — stale inline_keyboard, re-park',
        { executionId, nodeId: node.id },
      );
      await this.reparkAiResumeTurn(
        savedExecution,
        context,
        nodeExec,
        node,
        opts,
      );
      return PARK_RELEASED;
    }

    // 알 수 없는 action.type — silent skip 회피. warn 후 re-park (다음 입력 대기).
    // (옛 loop 의 MAX_UNKNOWN_SKIPS in-memory 누적 cap 은 turn-park 에선 각 turn 이
    // 별 continuation job 이라 비적용 — BullMQ attempts/dedup 이 폭주를 제한한다.)
    this.logger.warn(
      `[processAiResumeTurn] unknown continuation action.type=${String(
        action.type,
      ).slice(0, 64)} for execution=${executionId} — re-park`,
    );
    await this.reparkAiResumeTurn(
      savedExecution,
      context,
      nodeExec,
      node,
      opts,
    );
    return PARK_RELEASED;
  }

  /** 턴을 돌릴 continuation 이면 그 턴의 입력. 턴을 돌리지 않는 종류면 null 이다. */
  private async resumeTurnInputOf(
    executionId: string,
    node: Node,
    action: ContinuationPayload,
    opts: TransitionOptions | undefined,
  ): Promise<ResumeTurnInput | null> {
    if (action.type === 'ai_message') {
      return { source: 'ai_message', message: action.message };
    }
    if (action.type === 'form_submitted') {
      return {
        source: 'form_submitted',
        message: JSON.stringify(action.formData ?? {}),
        formData: toFormDataRecord(action.formData),
      };
    }
    if (action.type === 'sop_approval' && node.type === SOP_AGENT_NODE_TYPE) {
      // 신호에는 ID 만 있다. 결정은 저장된 행이 정본이다. 반영할 수 없으면 `approval` 이 없고 핸들러가 턴을 돌리지 않는다.
      const row = await readSopApprovalSignal(
        this.nodeExecutionRepository.manager,
        action.approvalRequestId,
      );
      const approval = sopApprovalTurnInputOf(row, {
        executionId,
        nodeId: node.id,
        isRetry: opts?.allowRetryReentry === true,
      });
      return {
        source: 'sop_approval',
        message: action.approvalRequestId,
        ...(approval ? { approval } : {}),
      };
    }
    return null;
  }

  /**
   * Phase B (PR-B2, exec-park D4) — 계속되는 멀티턴 AI turn 후 **re-park**.
   * `handleAiMessageTurn` 가 이미 credential-strip 된 `_resumeCheckpoint` 를
   * NodeExecution.outputData 에 실어 두었으므로(턴 기록이 없으면 먼저 영속까지), re-park 는
   * (a) `conversation_thread`/`user_variables` durable 스냅샷 스테이징과
   * (b) RUNNING→WAITING_FOR_INPUT 전이(NodeExecution 동반 save)만 수행한다.
   * 그 턴의 기록(`hooks.writeInTransaction`, SOP 추적 · 고객 요청 승인)은 (b) 트랜잭션에서 함께 쓰고, 응답 이벤트
   * (`hooks.afterCommit`)는 (b) 가 커밋된 뒤 이 메서드가 보낸다. 종결 가드가 (b) 를 막으면 취소를 전파하고
   * 보내지 않는다. 노드 마감 쪽 `finalizeAiNode` 와 같은 책임 분담이다.
   * `emitAiWaitingForInput` 를 재호출하지 않는 이유: 그 persist 는 top-level-only
   * `_resumeState` strip 이라 `handleAiMessageTurn` 의 `setNodeOutputs` 가 만든 nested
   * `output._resumeState`(systemPrompt/llmConfigId 포함)를 재영속 시 누락(credential
   * 유출)시킨다 — 재영속 자체를 제거해 회피한다. button_click/unknown(상태 미변경)
   * re-park 도 동일 경로(기존 checkpoint 보존 + WAITING 복귀).
   * @throws {ExecutionCancelledError} 짝 전이 terminal 가드가 동시 Stop 을
   *   관측하면(`shouldProceed === false`) — 짝 `NodeExecution` 을 CANCELLED 로
   *   마킹한 뒤 던진다({@link assertLinkedTransitionApplied}).
   */
  private async reparkAiResumeTurn(
    savedExecution: Execution,
    context: ExecutionContext,
    nodeExec: NodeExecution | null,
    node: Node,
    // 재진입에서 turn 이 계속되면 이 re-park 이 `FAILED → WAITING_FOR_INPUT` 전이다.
    // opts 가 빠지면 `assertTransition` 이 매번 동기 throw 한다(ai-review CRITICAL #1,
    // 2026-07-30). multi-turn 재진입에서 가장 흔한 경로다.
    opts?: TransitionOptions,
    // 그 턴의 기록(SOP 추적 · 고객 요청 승인)과 커밋 뒤 응답 이벤트. 기록은 re-park 의 짝 전이 트랜잭션에서 함께 쓴다.
    hooks?: AiTurnSaveHooks,
  ): Promise<void> {
    // 재개 진입 원자 claim(CLE-EXEC-RECOVERY-REHYDRATE) 이후 nodeExec 는 RUNNING 으로 로드된다
    // (claim 이 WFI→RUNNING 페어링 전이). re-park 는 이를 다시 WAITING_FOR_INPUT
    // 으로 되돌려야 한다 — 명시 설정 없이 linkedNodeExec save 만 하면 RUNNING 이
    // 그대로 영속돼 다음 cold rehydration 이 실패한다. (claim 도입 전에는 nodeExec
    // 가 이미 WAITING 이라 이 설정이 불필요했다.)
    if (nodeExec) {
      nodeExec.status = NodeExecutionStatus.WAITING_FOR_INPUT;
    }
    this.driver.stageDurableResumeSnapshot(savedExecution, context);
    const parked = await this.driver.updateExecutionStatus(
      savedExecution,
      ExecutionStatus.WAITING_FOR_INPUT,
      nodeExec ?? undefined,
      opts,
      this.linkedWrite(nodeExec, hooks?.writeInTransaction, node),
    );
    await assertLinkedTransitionApplied(
      { driver: this.driver, logger: this.logger },
      {
        shouldProceed: parked,
        nodeExec,
        node,
        context,
        executionId: savedExecution.id,
        phase: 'AI turn — re-park',
      },
    );
    await this.runAfterCommit(hooks, savedExecution.id, node);
  }

  /**
   * 커밋 뒤 응답 이벤트(`afterCommit`)를 보낸다. 이 시점에는 턴이 이미 커밋됐으므로 발행이 던져도 로그만 남기고
   * 삼킨다. 전파하면 커밋된 턴을 호출부가 턴 실패로 보고 FAILED 마감을 시도하거나(WAITING 행과 충돌),
   * 종료 경로의 `NODE_COMPLETED` · `EXECUTION_RESUMED` 가 빠진다(CLE-NODE-SOP-EXEC 「모든 이벤트는 저장이 커밋된 뒤에 나간다」).
   */
  private async runAfterCommit(
    hooks: AiTurnSaveHooks | undefined,
    executionId: string,
    node: Node,
  ): Promise<void> {
    if (!hooks?.afterCommit) return;
    try {
      await hooks.afterCommit();
    } catch (err) {
      this.logger.error(
        `AI turn afterCommit failed (turn already committed): executionId=${executionId} nodeId=${node.id}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  /**
   * 커밋 뒤 그 턴의 응답 이벤트를 보내고 이어서 추적 묶음(`execution.sop_trace`)을 보낸다. 응답 발행이 던져도 추적은
   * 보내고 그 에러는 그대로 넘긴다(`runAfterCommit` 이 로그로 남긴다). 순서는 턴 에러 마감과 같다(응답 → 추적 → 다음 이벤트,
   * CLE-EXEC-STATE-TURNFAIL 「보내는 이벤트」).
   */
  private async emitReplyThenTrace(
    executionId: string,
    node: Node,
    emitReply: () => Promise<void>,
    record: SopTurnRecord | undefined,
  ): Promise<void> {
    try {
      await emitReply();
    } finally {
      this.emitSopTrace(executionId, node, record);
    }
  }

  /**
   * 그 턴에 새로 생긴 승인 요청을 담당자에게 알린다. 이메일 전송까지 걸리는 일이라 고객의 응답이 늦어지지 않게 기다리지 않는다.
   * 알림은 던지지 않고, 빠진 알림은 정리 작업이 다시 보낸다.
   */
  private notifyNewApprovals(record: SopTurnRecord | undefined): void {
    const createdIds = record?.createdApprovalIdsAfterCommit() ?? [];
    if (createdIds.length > 0) {
      void this.approvalNotifier.notifyCreated(createdIds);
    }
  }

  /**
   * 커밋된 그 턴의 추적 묶음을 내부 WebSocket 으로 보낸다(CLE-SOP-EVAL-TRACE 「실시간 전달」). 저장 전이가 적용된 뒤에만
   * 부른다. 추적 쓰기가 돌지 않았으면(기록 없음, 노드 실행 행 없음) 보낼 것이 없다. 발행이 던져도 턴은 이미 커밋됐으므로
   * 로그만 남긴다. 저장한 이벤트는 그대로이고 탭은 조회 API 의 `afterId` 로 빠진 이벤트를 채운다.
   *
   * 보내기 전에 커밋된 묶음의 1단계 위반을 error 로그로 남긴다(CLE-SOP-EVAL 「제품 지표」, REQ-SOPEVAL-027). 저장이
   * 커밋된 뒤라서 기록되지 않은 이벤트로는 남기지 않는다. 위반 판정은 던지지 않는다.
   */
  private emitSopTrace(
    executionId: string,
    node: Node,
    record: SopTurnRecord | undefined,
  ): void {
    const payload = record?.payloadAfterCommit();
    if (!payload) return;
    logSopTraceViolations(executionId, payload);
    try {
      this.eventEmitter.emitSopTrace(executionId, payload);
    } catch (err) {
      this.logger.error(
        `execution.sop_trace emit failed (trace already committed): executionId=${executionId} nodeId=${node.id}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  /**
   * 노드 실행 저장에 끼울 그 턴의 기록. 노드 실행 행이 없으면 끼울 저장이 없으므로 기록을 버리고 경고를 남긴다
   * (`updateExecutionStatus` 는 `linkedNodeExec` 없이 받은 쓰기를 거절한다).
   */
  private linkedWrite(
    nodeExec: NodeExecution | null,
    write: LinkedTransactionWrite | undefined,
    node: Node,
  ): LinkedTransactionWrite | undefined {
    if (!write || nodeExec) return write;
    this.logger.warn(
      `AI turn record dropped: nodeExec missing for nodeId=${node.id}`,
    );
    return undefined;
  }

  /**
   * PR-H — `waitForAiConversation` 분해. 첫 turn 에서 NodeExecution 을
   * WAITING_FOR_INPUT 으로 atomic 전이 (WARN #4) + 클라이언트에 초기 waiting
   * 이벤트 emit (`EXECUTION_WAITING_FOR_INPUT`) — turn 1 의 AI response 가
   * 동봉된다.
   * @throws {ExecutionCancelledError} 짝 전이 terminal 가드가 첫 turn 진행 중
   *   동시 Stop 을 관측하면(`shouldProceed === false`) — 짝 `NodeExecution` 을
   *   CANCELLED 로 마킹한 뒤 던진다({@link assertLinkedTransitionApplied}).
   *   `EXECUTION_WAITING_FOR_INPUT` emit 이전에 던져 취소된 실행이 "입력
   *   대기" 로 표시되는 것을 막는다.
   */
  private async emitAiWaitingForInput(
    savedExecution: Execution,
    executionId: string,
    node: Node,
    context: ExecutionContext,
    nodeExec: NodeExecution | null,
    nodeOutput: Record<string, unknown>,
    resumeState: Record<string, unknown>,
  ): Promise<void> {
    // Source-of-truth for the waiting payload is `structuredOutputCache` —
    // the canonical NodeHandlerOutput populated when the handler returned.
    const structured = context.structuredOutputCache?.[node.id];
    const structuredOutput = structured?.output as
      Record<string, unknown> | undefined;
    const structuredConfig = structured?.config ?? undefined;
    // spec/4-nodes/3-ai/1-ai-agent.md §6.1.d.ii — handler may set
    // `meta.interactionType: 'ai_form_render'` when render_form blocked the
    // first turn. SOP 에이전트 노드는 확인 카드를 보이면 `sop_confirmation` 을 둔다.
    // Fall back to the regular chat path otherwise.
    const structuredMeta = structured?.meta as
      { interactionType?: string } | undefined;
    const initialInteractionType: WaitingInteractionType =
      aiWaitingInteractionTypeOf(structuredMeta?.interactionType);
    const initialPendingFormToolCall =
      initialInteractionType === 'ai_form_render'
        ? (resumeState.pendingFormToolCall as
            | { toolCallId: string; formConfig: Record<string, unknown> }
            | undefined)
        : undefined;

    if (nodeExec) {
      nodeExec.status = NodeExecutionStatus.WAITING_FOR_INPUT;
      // Persist the canonical structured shape (config/output/meta/status)
      // so REST polling reconciliation surfaces a NodeHandler-Output-compliant
      // document. Falls back to the flat cache for legacy in-flight rows.
      // WARN #6 (Security) — _resumeState 는 engine-internal 한 turn debug,
      // model state, rawConfig (잠재 credential 포함) 등을 담으므로 DB 에
      // 저장하지 않는다. Multi-turn 상태는 in-memory nodeOutputCache 에서만
      // 유지되며 server restart 시 메모리에서 소실된다 — Execution 자체는
      // WAITING_FOR_INPUT 으로 보존되지만 (workflow-resumable-execution
      // Phase 1.1) 후속 turn 입력이 들어와도 §7.5 rehydration 이 구현되기
      // 전까지는 silent skip 된다 (Phase 2 에서 BullMQ continuation-queue +
      // rehydration 으로 본격 해결 예정).
      const persistedOutput = this.toPersistedOutputData(
        node,
        {
          ...(structured ?? nodeOutput),
        },
        resumeState,
      );
      // meta.interactionType 명시 — snapshot reconcile 이 정확한 분기로 hydrate.
      nodeExec.outputData = withInteractionMeta(
        persistedOutput,
        initialInteractionType,
      );
    }
    // park 직전 conversationThread 스냅샷을 Execution 행에 실어, 아래 상태 전이
    // 트랜잭션과 원자적으로 durable commit 한다 (§7.5 rehydration 복원처).
    this.driver.stageDurableResumeSnapshot(savedExecution, context);
    // Atomic: Execution → WAITING_FOR_INPUT + NodeExecution save (WARN #4)
    const parked = await this.driver.updateExecutionStatus(
      savedExecution,
      ExecutionStatus.WAITING_FOR_INPUT,
      nodeExec ?? undefined,
    );
    // re-park 와 동일 — 첫 turn 진행 중 외부 Stop 이 실행을 이미 마감했다면
    // 아래 `EXECUTION_WAITING_FOR_INPUT` emit 을 그대로 내보내지 않는다(취소된
    // 실행이 "입력 대기" 로 보이는 것을 막는다). 짝 `nodeExec` 도 함께 CANCELLED
    // 마킹 후 취소 전파 경로로 넘긴다 ({@link assertLinkedTransitionApplied}).
    await assertLinkedTransitionApplied(
      { driver: this.driver, logger: this.logger },
      {
        shouldProceed: parked,
        nodeExec,
        node,
        context,
        executionId,
        phase: '첫 AI turn park',
      },
    );

    const initialConv = buildConversationConfigFromOutput(
      structuredOutput,
      structuredConfig,
    );

    await this.eventEmitter.emitExecution(
      executionId,
      ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
      {
        status: ExecutionStatus.WAITING_FOR_INPUT,
        waitingNodeId: node.id,
        waitingNodeType: node.type,
        waitingNodeLabel: node.label ?? node.type,
        nodeExecutionId: nodeExec?.id,
        // 프론트엔드 store 가 NODE_STARTED 를 놓친 경우에도 row 의 startedAt
        // 을 채울 수 있도록 동봉 (selectSortedNodeResults 정렬 정합성 보장).
        startedAt: nodeExec?.startedAt?.toISOString?.(),
        // 3 waiting emit (Buttons / Form / AI) 모두 top-level interactionType
        // 명시 — frontend 의 handleWaitingForInput 가 첫 fallback 만으로 정확히
        // 분기하도록 일관화. nodeOutput.interactionType 도 backward compat 으로
        // 유지 (snapshot reconcile 의 nested 읽기 / 기존 e2e assertion 안전 보존).
        interactionType: initialInteractionType,
        // Live thread snapshot for UI (spec/conventions/conversation-thread.md §4
        // + spec/5-system/6-websocket-protocol.md §4.4.5). Secret-masked at this
        // public EIA egress boundary (EIA §R17 / conversation-thread §8.4).
        conversationThread: redactThreadForPublic(context.conversationThread),
        nodeOutput: {
          interactionType: initialInteractionType,
          ...(structuredConfig && Object.keys(structuredConfig).length > 0
            ? { config: structuredConfig }
            : {}),
          // EIA §R17 — conversationConfig 는 message/messages(같은 AI 텍스트)를
          // 실어 공개 표면으로 나가므로 egress 마스킹(ai_message/thread 우회 차단).
          // turnDebug.llmCalls(에디터 전용 원문)는 건드리지 않도록 여기만 마스킹.
          conversationConfig: deepRedactSecrets({
            ...initialConv,
            ...(initialPendingFormToolCall
              ? { pendingFormToolCall: initialPendingFormToolCall }
              : {}),
            ...sopConversationPromptsOf(node.type, resumeState),
          }) as Record<string, unknown>,
          // run-results UI 의 References / LLM Usage 탭이 진행 중에도 동작하도록
          // _resumeState 의 누적치를 meta.* 로 펼쳐 노출. _resumeState 자체는
          // system prompt / llmConfigId 등 internal 필드를 포함하므로 client 에
          // 그대로 보내지 않는다.
          meta: buildConversationMetaFromResumeState(resumeState),
        },
        // 첫 AI 응답의 Turn 1 디버그. `nodeOutput.meta.turnDebug`(배열)와 이름이 겹쳐 `initialTurnDebug` 로
        // 바꿨다(NERV Task CLE-T-3SMSHG). 외부 채널로는 fanout 이 `llmCalls` 를 걷어 `metadata` 만 나간다.
        initialTurnDebug: {
          llmCalls:
            ((resumeState.turnDebugHistory as unknown[]) ?? [])[0] ?? undefined,
          metadata: {
            model: resumeState.model,
            inputTokens: resumeState.totalInputTokens,
            outputTokens: resumeState.totalOutputTokens,
          },
        },
      },
    );
  }

  /**
   * 사용자 발화(q)를 다음 턴 LLM 호출 전에 라이브로 노출하는 USER_MESSAGE
   * 진행 신호를 1회 emit 한다. `tool_call_*` 와 동형의 **비권위 라이브 신호**로
   * 영속 대상이 아니다 — 권위 출처는 turn 종료 `AI_MESSAGE.messages` 스냅샷.
   * `nodeExecutionId` 는 현재 `waiting_for_input` NodeExecution row PK,
   * `receivedAt` 은 엔진 수신 시각이고 같은 턴 재개 스냅샷의
   * `output.interaction.receivedAt` 과 같은 값이다({@link publishAiResumedSnapshot}).
   * 호출 게이팅은 {@link userMessageSignalApplies}.
   * SoT: spec/5-system/6-websocket-protocol.md §4.4 / spec/4-nodes/3-ai/1-ai-agent.md §7.5.
   */
  private async emitUserMessageLiveSignal(
    executionId: string,
    node: Node,
    nodeExec: NodeExecution | null,
    message: string,
    receivedAt: string,
  ): Promise<void> {
    await this.eventEmitter.emitExecution(
      executionId,
      ExecutionEventType.USER_MESSAGE,
      {
        nodeExecutionId: nodeExec?.id,
        nodeId: node.id,
        message,
        receivedAt,
      },
    );
  }

  /**
   * 출력 봉투를 노드 실행 행의 `outputData` 에 저장하는 형태로 바꾼다. 대기 저장
   * (`emitAiWaitingForInput` · `handleAiMessageTurn`)과 재개 스냅샷 저장이 같은 규칙을
   * 쓰도록 한 곳에 모았다.
   *
   * - `_resumeState` 는 뺀다. 엔진 내부 상태이고 자격 증명 후보가 들어 있다.
   * - 체크포인트 대상 노드(`ai_agent` · `information_extractor`)면 자격 증명을 뺀 부분집합
   *   `_resumeCheckpoint` 를 싣는다. 비대상 타입은 재시작 뒤 재개(rehydrate)하지 않으므로
   *   체크포인트가 필요 없다.
   * - AI 에이전트 · 정보 추출기면 대화의 누적치와 턴별 LLM 호출 기록을 `meta` 에 싣는다. 다음 턴이 기록을 읽어
   *   잇는다({@link withStoredTurnDebug}).
   * - SOP 에이전트 노드면 재개 상태의 확인 카드 · 선택지를 `conversationConfig` 에 싣는다. EIA 상태 조회가
   *   읽고 다음 재개 턴이 이어 받는다.
   */
  private toPersistedOutputData(
    node: Node,
    output: Record<string, unknown>,
    resumeState: Record<string, unknown> | undefined,
  ): Record<string, unknown> {
    const { _resumeState: _stripped, ...persisted } = output;
    void _stripped;
    if (this.driver.isCheckpointEligibleNodeType(node.type)) {
      const checkpoint = this.driver.buildResumeCheckpoint(resumeState);
      if (checkpoint) {
        persisted._resumeCheckpoint = checkpoint;
      }
    }
    withConversationMeta(node.type, persisted, resumeState);
    withSopConversationPrompts(node.type, persisted, resumeState);
    return persisted;
  }

  /**
   * 재개 스냅샷(`status: 'resumed'`)을 구조화 캐시와 평면 캐시에 싣고 노드 실행 행의
   * `outputData` 에도 저장한다. 재개 턴의 LLM 호출 전에 한 번 부른다. 정본은 NERV
   * `CLE-NODE-AGENT-OUTPUT` 「멀티턴 재개」 · `CLE-NODE-EXTRACTOR` 「멀티턴 재개」다.
   *
   * 직전 대기 스냅샷은 구조화 캐시에서 먼저 찾고 없으면 대기 행의 `outputData` 를 쓴다.
   * park 가 턴마다 컨텍스트를 풀기 때문에 재개 턴에서는 보통 구조화 캐시가 비어 있다.
   * LLM 응답이 오면 대기 · 종결 · 오류 출력이 캐시와 행을 다시 덮는다.
   *
   * 컨텍스트가 없으면 아무것도 하지 않는다. `setNodeOutputs` 가 그 경우 throw 하는데,
   * 컨텍스트 소실은 LLM 호출 뒤 가드가 graceful 로 처리하는 경로라 여기서 새 throw 를
   * 만들지 않는다.
   */
  private async publishAiResumedSnapshot(
    contextKey: string,
    node: Node,
    nodeExec: NodeExecution | null,
    resumeState: Record<string, unknown>,
    interaction: AiResumeInteraction,
    receivedAt: string,
  ): Promise<void> {
    const context = this.contextService.getContext(contextKey);
    if (!context) return;
    const previous =
      (context.structuredOutputCache?.[node.id] as unknown as
        Record<string, unknown> | undefined) ??
      nodeExec?.outputData ??
      undefined;
    const snapshot = buildAiResumedSnapshot({
      previous,
      fallbackConfig: conversationConfigEchoOf(
        node.type,
        node.config ?? {},
        resumeState.model,
      ),
      interaction,
      receivedAt,
      resumeState,
    });
    // 구조화 캐시에는 스냅샷 원형을, 평면 캐시에는 라우팅용 평면 값을 함께 쓴다.
    this.contextService.setNodeOutputs(
      contextKey,
      node.id,
      snapshot,
      toEngineFlatShape(snapshot),
    );
    if (nodeExec) {
      await this.persistAiResumedSnapshot(
        node,
        nodeExec,
        snapshot,
        resumeState,
      );
    }
  }

  /**
   * 재개 스냅샷을 노드 실행 행의 `outputData` 에 저장한다. 재개 턴의 LLM 호출 동안
   * REST 로 읽은 실행 상세의 출력 탭에 사용자 입력이 보이게 하려는 것이다.
   *
   * - 대기 저장과 같은 규칙을 따른다. `_resumeState` 는 빼고(엔진 내부 상태 · 자격
   *   증명 후보) 체크포인트 대상 노드면 `_resumeCheckpoint` 를 싣는다. LLM 호출 중
   *   서버가 재시작해도 재개 체크포인트가 남는다.
   * - 재개 스냅샷은 직전 대기 봉투의 `config` · `output` · `meta` 만 이어 받는다. 그래서
   *   체크포인트 비대상 노드 타입은 직전 대기 봉투의 `_resumeCheckpoint` 가 재개 행에서
   *   빠진다. 비대상 타입은 rehydrate 하지 않으므로 의도한 동작이다.
   * - 행 상태가 `running`(재개 claim) 이나 `waiting_for_input`(claim 없는 옛 진입) 일
   *   때만 쓴다. 그사이 취소 등으로 종결된 행의 출력은 덮지 않는다. 엔티티 전체를
   *   `save` 하면 낡은 `status` 까지 다시 쓰므로 `outputData` 한 열만 조건부로 고친다.
   * - 이 동안 행 상태는 `running`, 출력 상태는 `resumed` 다. REST 대기 정규화
   *   (`reconcilePreParkWaitingStatus`)와 프런트 `isNodeWaitingForInput` 이
   *   `meta.interactionType: 'ai_conversation'` 인 재개 스냅샷을 대기로 보므로
   *   대화 화면이 비지 않는다.
   * - 저장에 실패해도 턴은 이어 간다. 관찰용 스냅샷이고 LLM 응답 뒤 대기 저장이
   *   같은 열을 다시 쓴다.
   * - 호출 측은 이 저장을 기다린 뒤 LLM 을 부른다. 기다리지 않으면 늦게 끝난 이
   *   저장이 턴 끝의 대기 저장을 덮을 수 있다.
   */
  private async persistAiResumedSnapshot(
    node: Node,
    nodeExec: NodeExecution,
    snapshot: NodeHandlerOutput,
    resumeState: Record<string, unknown>,
  ): Promise<void> {
    const persisted = this.toPersistedOutputData(
      node,
      snapshot as unknown as Record<string, unknown>,
      resumeState,
    );
    try {
      const res = await this.nodeExecutionRepository.update(
        {
          id: nodeExec.id,
          status: In(RESUME_SNAPSHOT_PERSISTABLE_ROW_STATUSES),
        },
        // JSONB 열이라 `QueryDeepPartialEntity` 가 `Record<string, unknown>` 값을 받지 못한다.
        { outputData: persisted } as QueryDeepPartialEntity<NodeExecution>,
      );
      if ((res.affected ?? 0) > 0) {
        nodeExec.outputData = persisted;
      }
    } catch (err) {
      this.logger.error(
        `persistAiResumedSnapshot: failed to persist resumed snapshot for ` +
          `executionId=${nodeExec.executionId} nodeId=${node.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }

  /**
   * PR-H — 사용자 메시지 1회 turn 처리. 핸들러 (`processMultiTurnMessage`)
   * 호출 → 결과 정규화 → 분기:
   *  - waiting → AI_MESSAGE + 후속 EXECUTION_WAITING_FOR_INPUT emit, 다음 turn
   *    을 위한 새 resumeState 반환 (`ended: false`). SOP 노드가 턴을 돌리지 않고
   *    대기를 그대로 뒀거나 알릴 글이 없으면(`sopTurnWithoutReply`) 응답이 없으므로 AI_MESSAGE 없이 같은
   *    대기만 다시 보낸다(CLE-NODE-SOP-CARD 「응답」)
   *  - terminal → 종료 AI_MESSAGE emit + structured/flat cache 갱신, 같은
   *    resumeState 반환 (`ended: true`)
   *
   * 핸들러는 `ResumableNodeHandler` 인터페이스 (`processMultiTurnMessage`
   * 보유) 를 구현해야 한다. 미구현 시 명시적 throw (CRIT #4 — duck-typing 제거).
   * @throws {ExecutionCancelledError} turn 경계 cancel 가드(node-cancellation
   *   §2.3, LLM 호출 **이전**)가 동시 Stop 을 관측하면 — handler 호출 자체를
   *   생략한다(§7.9 try/catch 밖이라 `handleAiTurnError` 가 FAILED 로 오분류하지
   *   않는다). ai-review CRITICAL #1(2026-07-27) 수정 — 짝 `nodeExec` 가 있으면
   *   {@link assertLinkedTransitionApplied} 로 먼저 CANCELLED 마킹한 뒤 던진다
   *   (그 외 소비처들과 동일한 통일 계약, 방치 시 영구 RUNNING 고아 방지 —
   *   개수는 {@link assertLinkedTransitionApplied} JSDoc 참조, 하드코딩 개수는
   *   라운드마다 stale 해진 이력이 있어 여기서는 서술하지 않는다).
   */
  private async handleAiMessageTurn(
    executionId: string,
    // in-memory context Map 키 (원칙 4) — background 본문은 bgKey, 그 외 executionId.
    // 이 메서드는 context 객체를 받지 않으므로 호출자가 contextKeyOf(context) 를 전달.
    contextKey: string,
    node: Node,
    input: ResumeTurnInput,
    resumeState: Record<string, unknown>,
    nodeExec: NodeExecution | null,
  ): Promise<{
    resumeState: Record<string, unknown>;
    ended: boolean;
    /**
     * 2026-05-19 — spec/4-nodes/3-ai/1-ai-agent.md §7.9. turn 처리 중 handler
     * 가 throw 한 경우 (LLM 429 등) 본 필드가 `'FAILED'` 로 set 된다.
     * `waitForAiConversation` 가 이 신호를 `finalizeAiNode(.., finalStatus)` 로
     * 전달해 NodeExecution → FAILED, Execution → FAILED 로 마무리한다.
     * 정상 경로 (waiting → continue, ended success) 는 undefined.
     */
    finalStatus?: 'FAILED';
    /**
     * 정상 경로(대기 · 종료)에서 호출부가 그 턴을 저장할 때 함께 할 일. 응답 이벤트(`afterCommit`)는 이 메서드가
     * 보내지 않는다. 호출부가 re-park · 노드 마감이 커밋된 뒤 부른다.
     */
    hooks?: AiTurnSaveHooks;
  }> {
    const { source, message } = input;
    // ── turn 경계 cancel 가드 (node-cancellation §2.3, 2026-07-26) ──────────
    // AI multi-turn 은 turn 마다 park 로 세그먼트가 끝나므로 엔진 dispatch 루프의
    // **노드 경계** 가드에 닿지 않는다. 그래서 취소 관측 지점이 turn 경계뿐이다.
    //
    // 왜 signal 이 아니라 DB 재조회인가 — 저장소 전체에서 `new AbortController()` 는
    // `parallel-executor.ts`(cancel-others-on-fail) 한 곳뿐이고 사용자 Stop 은
    // signal 을 만들지 않는다. 따라서 resume 경로에 전파할 `abortSignal` 자체가
    // 존재하지 않는다(`ResumableMessageOptions.signal` 은 현재 항상 undefined).
    //
    // **try 블록 밖**에 둔다 — 아래 §7.9 try/catch 는 handler throw 를 `FAILED` 로
    // 마감하므로, 그 안에서 던지면 취소가 실패로 오분류된다(#1021 이 컨테이너
    // errorPolicy 에서 다룬 것과 같은 함정).
    //
    // ai-review CRITICAL #1 (2026-07-27) — 이 가드가 `ExecutionCancelledError` 를
    // 곧장 throw 하면 이 PR 이 기존 소비처(re-park/첫 turn park/RUNNING 유지/
    // RUNNING 재claim)에 확립한 "짝 NodeExecution 을 먼저 terminal 마킹한 뒤
    // throw" 통일 계약을 이 지점만 우회했다 — 예외가 `driveResumeAwaited` catch →
    // `finalizeResumedExecutionOutcome`(top-level Execution 만 갱신)으로 전파돼
    // 짝 NodeExecution 이 RUNNING 으로 영구 고아가 됐다(`recoverStuckExecutions`
    // 는 이미 terminal 인 Execution 을 스캔하지 않아 회수 경로도 없음). 새
    // 소비처로 `assertLinkedTransitionApplied` 를 그대로 재사용해 통일한다
    // (정확한 소비처 목록·개수는 {@link assertLinkedTransitionApplied} JSDoc 참조
    // — ai-review WARNING, 2026-07-27, 6차 라운드, requirement/documentation:
    // 하드코딩 순번은 라운드마다 stale 해진 이력이 있어 여기 정확한 서수를
    // 서술하지 않는다).
    try {
      await this.driver.assertExecutionNotCancelled(executionId);
    } catch (err) {
      if (!(err instanceof ExecutionCancelledError)) throw err;
      const cancelContext = this.contextService.getContext(contextKey);
      if (!cancelContext) {
        // 극히 드문 방어적 분기 — 이 가드는 turn 이 실제로 시작되기 전(같은
        // job 이 아직 살아있는 시점)에 실행되므로 context 가 사라져 있을 일은
        // 사실상 없다(아래 `ExecutionContext absent on LLM-resume` 로그를 내는
        // "LLM await 도중 context 소실" 레이스와 달리 이 지점은 handler 호출
        // **이전**). ai-review WARNING (2026-07-27, 6차 라운드, documentation/
        // maintainability) — 최초 버전은 이 참조를 줄 번호(`§732`)로 남겼는데
        // 도입 시점부터 실제 대상과 어긋나 있었다(같은 파일이 반복 겪은 stale
        // 줄 번호 anti-pattern). `§` 접두는 spec 섹션 전용 관례라 코드 라인에
        // 쓰지 않고, 대신 로그 메시지 문자열로 인용해 향후 삽입/삭제에도 안전하게 한다.
        // 그래도 context 없이는 markNodeCancelled
        // 의 이벤트 페이로드(parentNodeExecutionId)를 채울 수 없으므로, 마킹을
        // 생략하고 원본 취소를 그대로 전파한다 — FAILED 로 오분류되지는 않는다.
        this.logger.warn(
          `handleAiMessageTurn: ExecutionContext absent on turn-boundary ` +
            `cancel guard — execution=${executionId} node=${node.id}. ` +
            `Skipping paired NodeExecution cancel-marking (best-effort).`,
        );
        throw err;
      }
      // 통일 계약 재사용 — 짝 NodeExecution 을 CANCELLED 로 마킹한 뒤 rethrow.
      await assertLinkedTransitionApplied(
        { driver: this.driver, logger: this.logger },
        {
          shouldProceed: false,
          nodeExec,
          node,
          context: cancelContext,
          executionId,
          phase: 'AI turn — turn 경계',
        },
      );
    }

    // Process user message via the node's own handler (so both ai_agent
    // and information_extractor can implement conversational extraction
    // with their own domain logic).
    // CRIT #4 — duck-typing 제거. ResumableNodeHandler 인터페이스로 narrow.
    const handler = this.handlerRegistry.get(node.type);
    if (!isResumableNodeHandler(handler)) {
      throw new Error(
        `Node type "${node.type}" cannot process multi-turn message: ` +
          'handler does not implement ResumableNodeHandler interface',
      );
    }
    // 사용자 발화(q) 조기 노출 — 다음 턴 LLM 호출 전에 1회 emit (§7.5 / WS §4.4).
    // 라이브 신호와 재개 스냅샷은 같은 수신 시각을 쓴다.
    const receivedAt = new Date().toISOString();
    if (userMessageSignalApplies(source) && !isCarriedOverTurn(resumeState)) {
      await this.emitUserMessageLiveSignal(
        executionId,
        node,
        nodeExec,
        message,
        receivedAt,
      );
    }
    // 재개 스냅샷(`status: 'resumed'`) — 실행 내역 관찰용. 연결선 라우팅은 없다.
    // 행 저장까지 기다린 뒤 LLM 을 부른다. 병렬로 돌리면 조건부 update 가 턴 끝 대기 ·
    // 종결 저장보다 늦게 닿아 최종 출력을 `resumed` 로 덮을 수 있다. 순서를 지키려고
    // 첫 토큰까지의 지연에 DB 왕복 한 번을 의도적으로 더한다.
    await this.publishAiResumedSnapshot(
      contextKey,
      node,
      nodeExec,
      resumeState,
      resumeInteractionOf(node, input),
      receivedAt,
    );
    // spec §7.9 — handler throw (LLM 429 / timeout / connection 등) 시 conversation
    // loop 를 자연 종료시키고 `finalizeAiNode(.., 'FAILED')` 로 노드 상태를
    // FAILED 전이한다. catch 없이 propagate 하면 `waitForAiConversation` 의
    // while loop 가 throw 를 들고 종료해 `finalizeAiNode` 호출 자체가 누락
    // (NodeExecution.status = WAITING_FOR_INPUT 영구 잔류) — 본 try/catch 가 그
    // 회귀의 차단막. 운영 보고 2026-05-19 (LLM 429 시 frontend 헤더 "실패" +
    // 노드 "Waiting" 모순 상태).
    let result: unknown;
    try {
      result = await handler.processMultiTurnMessage(message, resumeState, {
        source,
        ...(input.approval ? { approval: input.approval } : {}),
      });
    } catch (err) {
      return this.handleAiTurnError(
        executionId,
        contextKey,
        node,
        resumeState,
        nodeExec,
        err,
        handler,
        // spec/4-nodes/3-ai/1-ai-agent.md §7.9 — the failed user message
        // (this turn's input) is NOT in `resumeState.messages` (that snapshot
        // is the pre-turn history). Carry it into `_retryState` so the retry
        // re-entry can replay this exact last turn (re-call the LLM).
        message,
        source,
      );
    }
    const resultObj = result as Record<string, unknown>;
    // 그 턴의 기록(SOP 추적 저장 행 · 승인 요청). 핸들러 반환의 내부 필드라 출력 정규화가 버리므로 여기서 먼저 꺼낸다.
    const record = sopTurnRecordOf(result, nodeExec);
    const writeInTransaction = record?.write;

    if (resultObj.status === 'waiting_for_input') {
      // 회귀 ③ 방어 (사용자 보고 2026-05-25): LLM 호출 (`processMultiTurnMessage`)
      // await 도중 외부 path 가 ExecutionContext 를 삭제했을 가능성을 사전 검증.
      // 발생 시 throw 대신 graceful exit — 본 turn 처리는 의미 없음 (execution 이
      // 이미 cancelled/failed 됨). throw 하면 runExecution 의 catch 가 다시 FAILED
      // 마킹하면서 destructive 오류 로그가 production 에 쌓임.
      // tracking 로그: ExecutionContextService.setNodeOutputs 의 MISSING 분기가
      // caller stack 을 출력 — `[ctx-trace]` prefix 로 grep.
      if (!this.contextService.getContext(contextKey)) {
        this.logger.warn(
          `handleAiMessageTurn: ExecutionContext absent on LLM-resume — ` +
            `execution=${executionId} node=${node.id}. ` +
            `Treating as graceful no-op (likely cancelled/failed during await). ` +
            `Race source diagnosis: look for [ctx-trace] deleteContext logs prior.`,
        );
        return { resumeState, ended: true, finalStatus: 'FAILED' };
      }

      // Run the canonical adapter once so production-strict validation
      // is enforced and the structured cache stays consistent for the
      // next emit cycle / REST polling reconciliation.
      const adaptedNext = adaptHandlerReturn(result);
      // 두 캐시를 한 번에 쓴다. 시드 전용 `seedNodeOutput` 은 flat 값으로 구조화 출력을
      // 다시 만들어 핸들러 원형이 남지 않는다(NERV Task CLE-T-ZJR3AF · CLE-T-CE5YR3).
      this.contextService.setNodeOutputs(
        contextKey,
        node.id,
        adaptedNext,
        toRoutedFlatOutput(adaptedNext),
      );

      // Persist the accumulated turn snapshot to `NodeExecution.outputData`
      // (DB SoT — spec/5-system/4-execution-engine.md §646). Without this,
      // a second client (e.g. the execution detail page opened in another
      // tab) reading via REST `/executions/:id` sees only the first turn's
      // messages, because the in-memory `structuredOutputCache` is local to
      // the originating tab's WebSocket subscription.
      //
      // Mirrors `emitAiWaitingForInput` (first-turn entry) and
      // `waitForButtonInteraction` (button waiting) — both already do this.
      // The Execution row stays WAITING_FOR_INPUT (self-transition) so we
      // save just the NodeExecution; no `updateExecutionStatus` needed.
      //
      // WARN #6 — strip `_resumeState` via allowlist destructure (any new
      // internal field at the top level is automatically excluded; matches
      // `emitAiWaitingForInput` policy). `_resumeState` carries engine-
      // internal turn debug, model state, and rawConfig (potential
      // credentials). Multi-turn state lives in the in-memory cache only;
      // server restart loses the in-memory cache. Execution stays in
      // WAITING_FOR_INPUT (workflow-resumable-execution Phase 1.1 — no longer
      // auto-FAILED by recoverStuckExecutions), Phase 2 will introduce §7.5
      // rehydration to actually resume from any instance.
      //
      // `nodeExec` should normally exist here — the first turn entered via
      // `emitAiWaitingForInput` already persisted it. A null arrival means
      // the row was lost between turns (e.g. external truncation, cleanup
      // race); the in-memory cache is still authoritative for the live
      // session, but the cross-tab snapshot cannot be hydrated. Warn loudly
      // instead of silently skipping so the gap shows up in logs.
      if (nodeExec) {
        // §7.5 rehydration — `_resumeState` 는 strip 하고 credential-strip 부분집합
        // `_resumeCheckpoint` 만 DB 영속해 재시작 후 재개를 보장한다
        // (`emitAiWaitingForInput` 와 같은 규칙, spec §1.3).
        const safe = this.toPersistedOutputData(
          node,
          adaptedNext as unknown as Record<string, unknown>,
          (adaptedNext as { _resumeState?: Record<string, unknown> })
            ._resumeState,
        );
        // 저장 값은 `aiPersistedInteractionTypeOf` 가 정한다(SOP 확인 카드 대기만 `sop_confirmation`).
        nodeExec.outputData = withInteractionMeta(
          safe,
          aiPersistedInteractionTypeOf(
            (adaptedNext.meta as { interactionType?: string } | undefined)
              ?.interactionType,
          ),
        );
        // 그 턴의 기록(SOP 추적 · 승인 요청)이 있으면 이 출력은 re-park 트랜잭션에서 기록과 함께 저장한다. 여기서 먼저
        // 커밋하면 체크포인트만 남고 기록이 빠질 수 있다(CLE-SOP-EVAL-TRACE 「저장 시점」, CLE-SOP-APPROVAL 「저장과 반영」).
        if (!writeInTransaction) {
          try {
            await this.nodeExecutionRepository.save(nodeExec);
          } catch (err) {
            this.logger.error(
              `handleAiMessageTurn: failed to persist NodeExecution.outputData for ` +
                `executionId=${executionId} nodeId=${node.id}: ${
                  err instanceof Error ? err.message : String(err)
                }`,
            );
          }
        }
      } else {
        this.logger.warn(
          `handleAiMessageTurn: nodeExec missing for executionId=${executionId} ` +
            `nodeId=${node.id} — DB outputData persist skipped, cross-tab snapshot ` +
            `will lag in-memory turn state until next NODE_COMPLETED.`,
        );
      }

      // Update state for next turn
      const nextResumeState = adaptedNext._resumeState as ResumeState;

      const adaptedOutput = adaptedNext.output as
        Record<string, unknown> | undefined;
      const adaptedConfig = (adaptedNext.config ?? undefined) as
        Record<string, unknown> | undefined;
      const nextConv = buildConversationConfigFromOutput(
        adaptedOutput,
        adaptedConfig,
      );

      // Emit AI response event (filter system prompts from client).
      // Shape mirrors the terminal-emit branch below so the frontend
      // debug timeline (Response / Request / LLM Usage tabs) can match
      // assistant messages to their LLM calls during live waiting too.
      // The earlier flat fields (lastTurnRequest / lastTurnResponse /
      // lastTurnDurationMs on resumeState) are intentionally not emitted —
      // turnDebugHistory's last entry already carries the same data and
      // additionally preserves the per-call sequence in tool loops.
      //
      // 모델 · 누적 토큰은 출력 meta 에 있으면 그 값을 쓴다. SOP 에이전트는 체크포인트에 모델 설정을 두지 않고 meta 에만
      // 판단용 모델과 누적 토큰을 싣는다(CLE-NODE-SOP-EXEC 「실시간 이벤트」). ai_agent · IE 의 대기 meta 에는 없어
      // 지금처럼 재개 상태 값이 나간다.
      const turnMeta = (adaptedNext.meta ?? {}) as {
        model?: string;
        inputTokens?: number;
        outputTokens?: number;
      };
      const emitAiMessage = (): Promise<void> =>
        this.eventEmitter.emitExecution(
          executionId,
          ExecutionEventType.AI_MESSAGE,
          {
            // Sub-Workflow 안에서 같은 nodeId 의 AI Agent 가 여러 번 도달
            // 할 수 있으므로 nodeExecutionId 를 명시 — frontend store 가
            // 정확한 row 에 message 를 라우팅한다.
            nodeExecutionId: nodeExec?.id,
            nodeId: node.id,
            // EIA §R17 — `execution.ai_message` 는 SSE·webhook·Chat Channel(외부
            // 발송) 로 나가는 공개 표면이므로 free-text/구조화 필드를 egress 마스킹.
            message: redactSecrets(nextConv.message),
            turnCount: nextConv.turnCount,
            messages: deepRedactSecrets(nextConv.messages) as Array<
              Record<string, unknown>
            >,
            ...(nextConv.presentations
              ? {
                  presentations: deepRedactSecrets(
                    nextConv.presentations,
                  ) as typeof nextConv.presentations,
                }
              : {}),
            metadata: {
              model: turnMeta.model ?? nextResumeState.model,
              inputTokens:
                turnMeta.inputTokens ?? nextResumeState.totalInputTokens,
              outputTokens:
                turnMeta.outputTokens ?? nextResumeState.totalOutputTokens,
            },
            ...buildAiMessageDebugFromResumeState(nextResumeState),
          },
        );

      // spec/4-nodes/3-ai/1-ai-agent.md §6.1.d.ii — handler may emit
      // `'ai_form_render'` when render_form blocked the turn. SOP 에이전트 노드는 확인 카드를 보이면
      // `'sop_confirmation'` 을 둔다. Fall back to `'ai_conversation'` for the normal multi-turn chat path.
      const handlerMeta = adaptedNext.meta as
        { interactionType?: string } | undefined;
      const nextInteractionType: WaitingInteractionType =
        aiWaitingInteractionTypeOf(handlerMeta?.interactionType);
      // When entering ai_form_render, surface the pendingFormToolCall to the
      // client so it can build the `submit_form` payload with matching id.
      const pendingFormToolCall =
        nextInteractionType === 'ai_form_render'
          ? (nextResumeState.pendingFormToolCall as
              | { toolCallId: string; formConfig: Record<string, unknown> }
              | undefined)
          : undefined;

      // Emit waiting_for_input again
      // Live thread snapshot for UI (multi-turn 후속 waiting tick — 새
      // ai_user/ai_assistant turn 이 push 된 직후 UI 가 확인할 수 있도록).
      // handleAiMessageTurn doesn't carry ExecutionContext, so we look it up
      // via contextService — single Map access.
      const liveThread =
        this.contextService.getContext(contextKey)?.conversationThread;
      // Secret-masked at this public EIA egress boundary (multi-turn follow-up
      // waiting emit) — EIA §R17 / conversation-thread §8.4.
      const conversationThreadSnapshot = liveThread
        ? redactThreadForPublic(liveThread)
        : undefined;
      const emitWaiting = (): Promise<void> =>
        this.eventEmitter.emitExecution(
          executionId,
          ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
          {
            status: ExecutionStatus.WAITING_FOR_INPUT,
            waitingNodeId: node.id,
            waitingNodeType: node.type,
            waitingNodeLabel: node.label ?? node.type,
            nodeExecutionId: nodeExec?.id,
            // selectSortedNodeResults 정합성 — store 가 prior NODE_STARTED 를
            // 놓친 시나리오 대비 항상 동봉.
            startedAt: nodeExec?.startedAt?.toISOString?.(),
            // top-level interactionType — emitAiWaitingForInput 와 동일 shape
            // 유지 (multi-turn 후속 waiting emit). nested 도 backward compat 유지.
            interactionType: nextInteractionType,
            conversationThread: conversationThreadSnapshot,
            nodeOutput: {
              interactionType: nextInteractionType,
              // Pass through handler's echoed node config so the Config
              // tab can render during the waiting state. Conversation
              // handlers (AI Agent / Info Extractor multi-turn) add this.
              ...(adaptedConfig && Object.keys(adaptedConfig).length > 0
                ? { config: adaptedConfig }
                : {}),
              // EIA §R17 — conversationConfig egress 마스킹 (위 initial emit 과 동일).
              conversationConfig: deepRedactSecrets({
                ...nextConv,
                ...(pendingFormToolCall ? { pendingFormToolCall } : {}),
                ...sopConversationPromptsOf(node.type, nextResumeState),
              }) as Record<string, unknown>,
              // 진행 중에도 References / LLM Usage 탭이 동작하도록 누적
              // 상태를 meta.* 로 노출. (turn 단위 ragSources 는 turnDebug[]
              // 안에 들어 있어 References 탭이 메시지(턴)별로 그룹핑.)
              meta: buildConversationMetaFromResumeState(nextResumeState),
            },
          },
        );

      // 턴을 돌리지 않은 재개(SOP 보류 카드가 없는 카드 응답 등)에는 응답이 없다. 직전 응답을 다시 보내지 않고 같은
      // 대기만 새 이벤트로 보낸다(CLE-NODE-SOP-CARD 「응답」). 웹채팅 위젯은 이 대기로 응답한 카드의 버튼을 다시 켠다.
      const emitReply = sopTurnWithoutReply(node.type, result)
        ? () => Promise.resolve()
        : emitAiMessage;
      return {
        resumeState: nextResumeState,
        ended: false,
        hooks: {
          writeInTransaction,
          afterCommit: async () => {
            this.notifyNewApprovals(record);
            await this.emitReplyThenTrace(executionId, node, emitReply, record);
            await emitWaiting();
          },
        },
      };
    }

    // Terminal state — handlers always return canonical
    // `{ config, output, meta, port, status:'ended' }` (built via
    // buildMultiTurnFinalOutput / buildConditionOutput / buildErrorOutput).
    // Route to port and emit the final AI_MESSAGE event.
    // SOP 에이전트가 답하지 않고 넘긴 턴에는 보낼 응답이 없다. 추적은 그대로 보낸다.
    const emitFinalAiMessage = sopTurnEndedWithoutReply(node.type, resultObj)
      ? () => Promise.resolve()
      : this.finalAiMessageEmitter(executionId, node, nodeExec, resultObj);

    const adaptedConv = adaptHandlerReturn(resultObj);
    this.contextService.setNodeOutputs(
      contextKey,
      node.id,
      adaptedConv,
      toRoutedFlatOutput(adaptedConv),
    );
    return {
      resumeState,
      ended: true,
      hooks: {
        writeInTransaction,
        afterCommit: () =>
          this.emitReplyThenTrace(
            executionId,
            node,
            emitFinalAiMessage,
            record,
          ),
      },
    };
  }

  /**
   * PR-H — 사용자가 명시적으로 대화 종료 (`ai_end_conversation`) 했을 때.
   * 핸들러의 `endMultiTurnConversation` 호출 → 결과 정규화 → cache 갱신.
   * 핸들러는 `ResumableNodeHandler` 를 구현해야 한다 (CRIT #4).
   * @returns 노드 마감 트랜잭션에서 함께 쓸 그 턴의 기록(SOP 의 `node_end` 추적 · 남은 승인 요청 닫기). 없으면 `undefined`.
   */
  private handleAiEndConversation(
    executionId: string,
    // in-memory context Map 키 (원칙 4) — 호출자가 contextKeyOf(context) 전달.
    contextKey: string,
    node: Node,
    resumeState: Record<string, unknown>,
    nodeExec: NodeExecution | null,
  ): SopTurnRecord | undefined {
    const endReason = 'user_ended';

    // CRIT #4 — duck-typing 제거. ResumableNodeHandler 인터페이스로 narrow
    // 하여 핸들러가 두 메서드를 구현하지 않으면 명시적 에러 발생.
    const handler = this.handlerRegistry.get(node.type);
    if (!isResumableNodeHandler(handler)) {
      throw new Error(
        `Node type "${node.type}" cannot end multi-turn conversation: ` +
          'handler does not implement ResumableNodeHandler interface ' +
          '(processMultiTurnMessage / endMultiTurnConversation)',
      );
    }

    const finalOutput = handler.endMultiTurnConversation(
      resumeState,
      endReason,
    );

    // Normalize so that both the new NodeHandlerOutput shape (info
    // extractor post Stage 1, which carries its own port/meta) and the
    // legacy bare return (ai_agent) persist uniformly through the
    // structured cache + port selector path.
    const adaptedEnd = adaptHandlerReturn(finalOutput);
    this.contextService.setNodeOutputs(
      contextKey,
      node.id,
      adaptedEnd,
      toRoutedFlatOutput(adaptedEnd),
    );
    return sopTurnRecordOf(finalOutput, nodeExec);
  }

  /**
   * 끝난 턴의 마지막 응답 이벤트(`execution.ai_message`)를 보내는 함수. 노드 마감이 커밋된 뒤 부른다. 출력 포트로
   * 끝난 턴과, 응답을 실은 재개 턴 에러([CLE-EXEC-STATE-TURNFAIL](CLE-EXEC-STATE-TURNFAIL))가 쓴다.
   */
  private finalAiMessageEmitter(
    executionId: string,
    node: Node,
    nodeExec: NodeExecution | null,
    resultObj: Record<string, unknown>,
  ): () => Promise<void> {
    const newOutput =
      (resultObj.output as Record<string, unknown> | undefined) ?? {};
    const newResult =
      (newOutput.result as Record<string, unknown> | undefined) ?? {};
    const sourceMessages = Array.isArray(newResult.messages)
      ? (newResult.messages as Array<Record<string, unknown>>)
      : [];
    const condMessages = withSourceMarker(
      sourceMessages.filter((m) => m.role !== 'system'),
    );
    const responseText = finalReplyText(newResult);
    const turnCount = newResult.turnCount as number | undefined;
    const metaSource =
      (resultObj.meta as Record<string, unknown> | undefined) ?? {};

    // Shared shape with the waiting_for_input emit — the helper
    // reads `turnDebugHistory`; the terminal path stores the same array
    // under `meta.turnDebug`, so we adapt the key in-line.
    const terminalPresentations = Array.isArray(newResult.presentations)
      ? (newResult.presentations as Array<Record<string, unknown>>)
      : undefined;
    return (): Promise<void> =>
      this.eventEmitter.emitExecution(
        executionId,
        ExecutionEventType.AI_MESSAGE,
        {
          // 종료 turn 도 nodeExecutionId 동봉 — Sub-Workflow nesting 에서
          // 같은 nodeId 의 conversation 이 여러 row 일 수 있다.
          nodeExecutionId: nodeExec?.id,
          nodeId: node.id,
          // EIA §R17 — 공개 표면(SSE·webhook·Chat Channel) egress 마스킹. (waiting
          // branch 와 동일 정책; 내부 WS 는 sanitizePayloadForWs 만.)
          message: redactSecrets(responseText),
          turnCount,
          messages: deepRedactSecrets(condMessages) as Array<
            Record<string, unknown>
          >,
          ...(terminalPresentations
            ? {
                presentations: deepRedactSecrets(
                  terminalPresentations,
                ) as typeof terminalPresentations,
              }
            : {}),
          metadata: {
            model: metaSource.model,
            inputTokens: metaSource.inputTokens as number | undefined,
            outputTokens: metaSource.outputTokens as number | undefined,
          },
          ...buildAiMessageDebugFromResumeState({
            turnDebugHistory: metaSource.turnDebug,
          }),
        },
      );
  }

  /**
   * 2026-05-19 — spec/4-nodes/3-ai/1-ai-agent.md §7.9 (Multi Turn 모드 — 오류
   * `error` 포트). turn 처리 중 handler 가 throw 하면 (LLM 429 / timeout /
   * connection 등) 본 helper 가 호출돼:
   *
   *  1. throw 된 예외에서 `{ code, message, details }` 를 추출 (message·details
   *     는 `sanitizeLastErrorMessage` 로 token/secret echo 차단).
   *  2. `handler.endMultiTurnConversation(state, 'error', errorPayload)` 호출 —
   *     spec §7.9 shape (`output.error` + 부분 `output.result.*` 병존, `port=
   *     "error"`, `status="ended"`).
   *  3. structured / flat cache + DB outputData 갱신 (`handleAiEndConversation`
   *     과 동일 단일 진입 패턴).
   *
   * conversation loop 는 `{ ended: true, finalStatus: 'FAILED' }` 를 받고 자연
   * 종료. `waitForAiConversation` 가 `finalizeAiNode(.., 'FAILED')` 를 호출해
   * `NodeExecution.status=FAILED` + `Execution.status=FAILED` 로 마무리하고
   * `NODE_FAILED` + `EXECUTION_FAILED` 이벤트를 단발사한다.
   *
   * ConversationThread 에는 직접 mutate 하지 않는다 (spec/conventions/
   * conversation-thread.md §3.1 의 단일 진입점 원칙 — 이전 turn 에서 push 된
   * `ai_user` turn 은 보존되고 추가 push 없이 finalize). continuation bus 도
   * 경유하지 않음 (오류는 엔진 내부 동기 경로).
   */
  private handleAiTurnError(
    executionId: string,
    // in-memory context Map 키 (원칙 4) — handleAiMessageTurn 의 contextKey 전달.
    contextKey: string,
    node: Node,
    resumeState: Record<string, unknown>,
    nodeExec: NodeExecution | null,
    err: unknown,
    handler: ResumableNodeHandler,
    /**
     * spec/4-nodes/3-ai/1-ai-agent.md §7.9 — the user message that triggered
     * the failed turn + its dispatch source. Forwarded into `_retryState` so
     * `applyRetryLastTurn` can replay the exact last turn. `resumeState.messages`
     * does NOT contain this message (it is the pre-turn history snapshot).
     */
    failedUserMessage?: string,
    failedUserMessageSource?: ResumableMessageSource,
  ): {
    resumeState: Record<string, unknown>;
    ended: true;
    finalStatus: 'FAILED';
    hooks: AiTurnSaveHooks;
  } {
    // AI · SOP 에이전트는 재시도할 수 있는 턴 에러에 `_retryState` 를 만든다. 그래서 만료 시한 이상의 대기 시간은 싣지
    // 않는다. `_retryState` 가 없는 정보 추출기는 이 값을 쓰지 않고 에러 출력을 직접 만든다.
    const errorPayload = extractAiTurnErrorPayload(err, {
      savesRetryState: true,
    });
    this.logger.error(
      `AI Agent turn failed (executionId=${executionId} nodeId=${node.id}, ` +
        `code=${errorPayload.code}): ${errorPayload.message}`,
    );

    // 턴 에러 계약(CLE-EXEC-STATE-TURNFAIL) — 핸들러가 에러 출력을 미리 만들어 에러에 실었으면 그 출력으로
    // 마감한다. 없으면 지금처럼 `endMultiTurnConversation` 이 만든다(AI 에이전트 노드).
    const prepared = turnErrorOutputOf(err);
    const errorResult =
      prepared?.output ??
      handler.endMultiTurnConversation(
        resumeState,
        'error',
        errorPayload,
        failedUserMessage,
        failedUserMessageSource,
      );
    // 그 턴의 기록(SOP 추적 저장 행 · 승인 요청)은 출력 정규화가 버리는 내부 필드라 정규화 전에 꺼낸다.
    const record = sopTurnRecordOf(errorResult, nodeExec);
    // 노드 마감이 커밋된 뒤 응답 → 추적 순으로 보낸다(CLE-EXEC-STATE-TURNFAIL 「보내는 이벤트」). 응답은 그것을 실은
    // 턴 에러만 보내고, 추적은 저장했을 때만 보낸다. 둘 다 없으면(AI 에이전트 · 정보 추출기) 보낼 것이 없다.
    const emitReply = prepared?.hasReply
      ? this.finalAiMessageEmitter(
          executionId,
          node,
          nodeExec,
          errorResult as Record<string, unknown>,
        )
      : undefined;
    const afterCommit =
      emitReply || record
        ? () =>
            this.emitReplyThenTrace(
              executionId,
              node,
              emitReply ?? (() => Promise.resolve()),
              record,
            )
        : undefined;
    // context 가 없으면 아래 `setNodeOutputs` 가 던진다.
    const context = this.contextService.getContext(contextKey);
    const adapted = adaptHandlerReturn(
      context ? withCallDepth(errorResult, context) : errorResult,
    );
    this.contextService.setNodeOutputs(
      contextKey,
      node.id,
      adapted,
      toRoutedFlatOutput(adapted),
    );

    if (nodeExec) {
      // WARN #6 — `_resumeState` 는 DB 영속 페이로드에서 strip. 정상 finalize
      // (`finalizeAiNode`) 가 같은 strip 을 수행하지만, 이 시점에 cache 가
      // 새 error shape 으로 갱신됐으므로 일관성 위해 outputData 도 동기 갱신.
      //
      // 보존 예외 — `_retryState` (spec/5-system/4-execution-engine.md §1.3,
      // spec/conventions/node-output.md §4.2.1): retryable error 종결 시
      // buildMultiTurnFinalOutput 이 운반한 top-level `_retryState` 는
      // **strip 하지 않고** outputData 에 보존해 DB 영속한다. 이후 WS
      // `execution.retry_last_turn` 이 nodeExecutionId 로 lookup → 소비한다.
      const { _resumeState: _stripped, ...safe } = adapted as unknown as {
        _resumeState?: unknown;
        _retryState?: unknown;
      } & Record<string, unknown>;
      void _stripped;
      nodeExec.outputData = safe;
      // status / finishedAt / durationMs 는 finalizeAiNode 의 FAILED 분기에서
      // 일괄 처리한다 (단일 commit 지점 유지).
    } else {
      // req W_null — nodeExec 가 null 이면 DB 저장은 건너뛰지만 warn 을 기록해
      // 운영 로그에서 탐지 가능하도록 한다 (finalizeAiNode FAILED 분기와 대칭).
      this.logger.warn(
        `handleAiTurnError: nodeExec is null for executionId=${executionId} ` +
          `nodeId=${node.id} — DB save skipped, FAILED signal still propagated`,
      );
    }

    return {
      resumeState,
      ended: true,
      finalStatus: 'FAILED',
      hooks: { writeInTransaction: record?.write, afterCommit },
    };
  }

  /**
   * AI 노드 종료 때 `NodeExecution.outputData` 에 저장할 노드 출력을 고른다. 구조화
   * 캐시 항목이 정본이다. 항목이 없으면 평면 캐시 값을
   * {@link storedOutputAsStructured} 로 다섯 필드 형태(`NodeHandlerOutput`)로 바꾼다.
   * 평면 값은 엔진이 펼친 view 라 `outputData` 의 계약(노드 출력)이 아니다(NERV Task
   * CLE-T-JJD7ZX).
   *
   * 지금 이 폴백에 닿는 경로는 없다. 종료로 오는 세 경로(`end_conversation` · 턴
   * 에러 · 대화 종료)가 모두 먼저 `setNodeOutputs` 로 두 캐시를 함께 쓰고, 재개
   * 진입은 `seedNodeOutput` 으로 두 캐시를 함께 채운다. 캐시를 서비스 밖에서 복사하는
   * Background 작업과 Parallel 분기 되돌려 쓰기도 AI 노드 자신의 실행이 그 컨텍스트에
   * 두 캐시를 쓴 뒤에 종료가 오므로 구조화 항목이 빠지지 않는다. 그래서 폴백에 닿으면
   * 불변식이 깨진 것으로 보고 경고 로그를 남긴다.
   *
   * 감싼 값의 `output` 에 `_resumeState` 가 남지 않게 뗀다. 최상위 `_resumeState` 는
   * 호출처가 지운다.
   */
  private finalStructuredOutput(
    context: ExecutionContext,
    node: Node,
  ): NodeHandlerOutput {
    const structured = context.structuredOutputCache[node.id];
    if (structured) return structured;
    this.logger.warn(
      `finalizeAiNode: structured output cache entry is missing for ` +
        `executionId=${context.executionId} nodeId=${node.id} — ` +
        `storing the flat cache value converted to the node output shape`,
    );
    const converted = storedOutputAsStructured(
      context.nodeOutputCache[node.id],
    );
    const inner = converted.output;
    if (
      inner &&
      typeof inner === 'object' &&
      !Array.isArray(inner) &&
      '_resumeState' in inner
    ) {
      const { _resumeState: _dropped, ...rest } = inner as Record<
        string,
        unknown
      >;
      void _dropped;
      return { ...converted, output: rest };
    }
    return converted;
  }

  /**
   * PR-H — conversation 종료 후 NodeExecution 을 COMPLETED 로 finalize
   * + Execution 을 RUNNING 으로 atomic 전이 (WARN #4) + 클라이언트 emit
   * (`NODE_COMPLETED` + `EXECUTION_RESUMED`).
   *
   * `_resumeState` 는 DB 저장 시 strip (WARN #6 — credential / 내부 state 노출 차단).
   *
   * 2026-05-19 — `finalStatus` 추가 (spec §7.9). `'FAILED'` 시 NodeExecution.
   * status=FAILED + Execution.status=FAILED + NODE_FAILED + EXECUTION_FAILED
   * 분기로 진입. 기본값 `'COMPLETED'` 는 기존 흐름 유지.
   *
   * 재진입 opt-in(`opts.allowRetryReentry`)은 지금 호출 그래프에서 RUNNING 유지
   * 분기에 오지 않는다(CLE-T-5QG099 #24). 재진입은 실행이 `failed` 일 때만 시작하고
   * (`RetryTurnService.applyRetryLastTurn` 의 실행 상태 확인), `processAiResumeTurn`
   * 안에는 이 메서드를 부르기 전에 `savedExecution.status` 를 바꾸는 코드가 없다.
   * 그래서 opt-in 호출은 isFailed 분기나 else 짝 전이(RUNNING 재claim)로 간다.
   * RUNNING 유지 분기도 opts 를 그대로 넘기고 그 전달만 테스트로 고정해 둔다. 이
   * 분기로 오는 통로가 생기면 DB 가드가 `failed` 행을 잡는지 다시 확인한다.
   * @throws {ExecutionCancelledError} 세 분기 모두 동시 Stop 을 관측하면
   *   짝 `nodeExec` 를 CANCELLED 로 마킹한 뒤 던져 terminal emit 을 막는다
   *   ({@link assertLinkedTransitionApplied}): (1) retry-last-turn 재진입
   *   (RUNNING 재claim, `savedExecution.status !== RUNNING` 분기) —
   *   `updateExecutionStatus` 짝 전이 terminal 가드가 `shouldProceed === false`
   *   를 반환(ai-review WARNING #2) — `NODE_COMPLETED`/`EXECUTION_RESUMED` emit
   *   을 막는다. (2) RUNNING 유지 분기(`savedExecution.status === RUNNING`) —
   *   `tryLockActiveExecutionAndSaveNodeExec` 가 같은 트랜잭션의 행 잠금(FOR
   *   UPDATE) 안에서 관측+save 를 원자화해 `shouldProceed === false` 를 반환
   *   (ai-review WARNING #1, 3차 라운드) — 동일하게 `NODE_COMPLETED`/
   *   `EXECUTION_RESUMED` emit 을 막는다. (3) `isFailed` 분기(ai-review
   *   CRITICAL #2, 2026-07-27) — 동일한 `tryLockActiveExecutionAndSaveNodeExec`
   *   가드를 재사용해 `shouldProceed === false` 를 반환하면 `NODE_FAILED` save/
   *   emit 및 sentinel throw 를 생략하고 대신 이 예외로 취소 종결 경로에 합류한다
   *   (Execution 이 동시 Stop 으로 이미 CANCELLED 인데 FAILED 로 덮어쓰는
   *   lost-update 방지).
   */
  private async finalizeAiNode(
    savedExecution: Execution,
    executionId: string,
    node: Node,
    context: ExecutionContext,
    nodeExec: NodeExecution | null,
    finalStatus: 'COMPLETED' | 'FAILED' = 'COMPLETED',
    // 재진입(`applyRetryLastTurn`)에서만 `{ allowRetryReentry: true }` 가 온다. 세
    // 분기(isFailed 잠금 · RUNNING 유지 잠금 · else 짝 전이)에 그대로 넘긴다. 일반
    // multi-turn 완료(`waitForAiConversation`)는 넘기지 않는다.
    opts?: TransitionOptions,
    // 그 턴의 기록을 노드 마감과 같은 트랜잭션에 쓰고 커밋 뒤 응답 이벤트를 보낸다. 정상 마감(COMPLETED)과 재개 턴
    // 에러의 실패 마감(FAILED, CLE-EXEC-STATE-TURNFAIL)이 넘긴다.
    hooks?: AiTurnSaveHooks,
  ): Promise<void> {
    const isFailed = finalStatus === 'FAILED';
    // 턴의 기록 없이 끝나는 길(LLM 을 기다리는 동안 맥락이 사라진 턴 등)에서도 SOP 노드의 남은 승인 요청은 닫는다.
    const writeInTransaction =
      hooks?.writeInTransaction ??
      (nodeExec ? sopNodeEndWriteOf(node.type, nodeExec) : undefined);
    if (nodeExec) {
      nodeExec.status = isFailed
        ? NodeExecutionStatus.FAILED
        : NodeExecutionStatus.COMPLETED;
      // Persist the canonical structured cache. Terminal handler returns
      // (buildMultiTurnFinalOutput / buildConditionOutput / buildErrorOutput)
      // do not carry _resumeState, but defensively strip it in case a future
      // handler bug leaks it.
      //
      // `_retryState` (spec §1.3 / node-output §4.2.1) is the documented
      // preservation exception — only `_resumeState` is deleted here so a
      // retryable error termination keeps `_retryState` in outputData for the
      // later `execution.retry_last_turn` consume path.
      const finalOutput = {
        ...(this.finalStructuredOutput(context, node) as unknown as Record<
          string,
          unknown
        >),
      };
      delete finalOutput._resumeState;
      nodeExec.outputData = finalOutput;
      nodeExec.finishedAt = new Date();
      nodeExec.durationMs =
        nodeExec.finishedAt.getTime() - nodeExec.startedAt.getTime();
      if (isFailed) {
        // spec/1-data-model.md §2.14 — NodeExecution.error 가 set 되면 상위
        // updateExecutionStatus(FAILED) 가 Execution.error 로 자동 복사한다.
        const errOutput = (finalOutput.output as Record<string, unknown>)
          ?.error as Record<string, unknown> | undefined;
        const errMessage =
          (typeof errOutput?.message === 'string'
            ? errOutput.message
            : undefined) ?? 'AI Agent turn failed';
        nodeExec.error = { message: errMessage };
      }
    }

    if (isFailed) {
      // 2026-05-19 — FAILED 분기에서 Execution.status 전이 + EXECUTION_FAILED
      // 발사는 `runExecution` top-level catch 에 위임한다. 이유:
      //  (1) main dispatch loop 가 conversation 종료 후 다음 노드 진입을 시도
      //      하다 state 전이 충돌 (failed→completed) 을 일으키는 회귀를 차단.
      //  (2) Execution.error 복사 (spec/1-data-model.md §2.14) 와 EXECUTION_
      //      FAILED 페이로드를 단일 진입점으로 모음.
      // 본 분기는 NodeExecution.status=FAILED 만 직접 save 하고 NODE_FAILED
      // 만 발사한 뒤 sentinel error 를 throw — caller (`waitForAiConversation`)
      // 도 그대로 propagate 해 `runExecution` catch 로 흐른다.
      //
      // ai-review CRITICAL #2 (2026-07-27) — 이 분기는 형제(COMPLETED) 분기가
      // 쓰는 `tryLockActiveExecutionAndSaveNodeExec`/`assertLinkedTransitionApplied`
      // 원자 가드를 전혀 거치지 않았다. 재현: LLM 호출 도중 Stop → DB 를
      // CANCELLED 로 커밋 → 이후 그 LLM 호출이 429/timeout 등으로 자연 실패하면
      // 무가드 save 가 CANCELLED 를 FAILED 로 덮어쓰고 NODE_FAILED/(하류)
      // EXECUTION_FAILED 를 사후 재emit — COMPLETED 분기에서 이미 닫은 것과
      // 동형의 lost-update 가 FAILED 분기에서 재발한 것이다. 형제 분기와 동일한
      // 가드를 재사용해 통일한다 — Execution.status 자체는 여전히 이 분기에서
      // 전이하지 않는다(위 comment 대로 FAILED 전이는 `finalizeFailedExecution`
      // 에 위임된 채 유지). 가드가 거부되면(`shouldProceed === false`) 아래
      // save/emit/throw(sentinel Error) 는 전혀 실행되지 않고, 짝 nodeExec 가
      // CANCELLED 로 재마킹된 뒤 `ExecutionCancelledError` 가 대신 던져진다 —
      // 그 예외는 FAILED 로 오분류되지 않고 기존 취소 종결 경로로 합류한다.
      if (nodeExec) {
        // 턴 에러 계약(CLE-EXEC-STATE-TURNFAIL) — 그 턴의 기록(SOP 추적의 `error` · `node_end`)을 실패 마감과 같은
        // 트랜잭션에 쓴다. 기록이 없으면(AI 에이전트 노드) 넘기지 않는다.
        const write = this.linkedWrite(nodeExec, writeInTransaction, node);
        const applied = await this.driver.tryLockActiveExecutionAndSaveNodeExec(
          executionId,
          nodeExec,
          opts,
          ...(write ? [write] : []),
        );
        await assertLinkedTransitionApplied(
          { driver: this.driver, logger: this.logger },
          {
            shouldProceed: applied,
            nodeExec,
            node,
            context,
            executionId,
            phase: 'AI turn 종료 처리(FAILED)',
          },
        );
        // 응답을 실은 턴 에러의 응답 이벤트는 마감이 커밋된 뒤, 노드 실패 이벤트보다 먼저 보낸다. 동시 중지로
        // 마감이 막혔으면 위에서 던져 보내지 않는다.
        await this.runAfterCommit(hooks, executionId, node);
        const errOutput = nodeExec.outputData?.output as
          Record<string, unknown> | undefined;
        const errFromOutput = errOutput?.error as
          Record<string, unknown> | undefined;
        const fromOutputMessage =
          typeof errFromOutput?.message === 'string'
            ? errFromOutput.message
            : undefined;
        const fromExecError =
          typeof nodeExec.error?.message === 'string'
            ? nodeExec.error.message
            : undefined;
        const errorMessage: string =
          fromOutputMessage ?? fromExecError ?? 'AI Agent turn failed';
        // spec/5-system/6-websocket-protocol.md §3 — `execution.node.failed`
        // 단일 발사. 응답 이벤트는 응답을 실은 턴 에러만 위 `afterCommit` 으로 보낸다.
        await this.eventEmitter.emitNode(
          executionId,
          node.id,
          NodeEventType.NODE_FAILED,
          {
            nodeExecutionId: nodeExec.id,
            parentNodeExecutionId: context.parentNodeExecutionId,
            status: NodeExecutionStatus.FAILED,
            error: errorMessage,
            duration: nodeExec.durationMs,
            nodeType: node.type,
            nodeLabel: node.label ?? node.type,
            output: nodeExec.outputData,
            input: nodeExec.inputData,
            interactionData: nodeExec.interactionData,
            startedAt: nodeExec.startedAt?.toISOString?.(),
            finishedAt: nodeExec.finishedAt?.toISOString?.(),
          },
        );
        throw new Error(errorMessage);
      }
      // req W_null — nodeExec 가 null 이면 NODE_FAILED 이벤트는 발사하지 못하지만
      // EXECUTION_FAILED 는 sentinel throw → runExecution catch 에서 발사된다.
      // 운영 로그로 탐지 가능하도록 warn 기록.
      this.logger.warn(
        `finalizeAiNode FAILED: nodeExec is null for executionId=${executionId} ` +
          `nodeId=${node.id} — NODE_FAILED event skipped, sentinel throw propagates`,
      );
      throw new Error('AI Agent turn failed');
    }

    // Atomic: NodeExecution COMPLETED + Execution RUNNING (WARN #4)
    // W5 — retry 재진입 경로일 때만 FAILED → RUNNING opt-in 을 전달.
    // Phase B (PR-B2, exec-park D4) — turn-park 재개 경로(`driveResumeAwaited` →
    // `processAiResumeTurn`)는 진입 시 이미 Execution 을 RUNNING 으로 전이했으므로,
    // 대화 종료 turn 에서 finalize 시 RUNNING→RUNNING(assertTransition 금지)을 피한다:
    // 이미 RUNNING 이면 상태 전이를 건너뛰고 NodeExecution 만 COMPLETED 영속한다
    // (활성 시간 누적은 driveResumeAwaited 의 RUNNING 진입 시 이미 시작됐고, 다음
    // 그래프 종결/park 에서 닫힌다). 옛 loop 경로(Execution=WAITING_FOR_INPUT 으로
    // finalize 도달)는 정상 WAITING→RUNNING 전이를 그대로 탄다.
    //
    // ai-review CRITICAL #1 (2026-07-26, concurrency/requirement) — 이 분기는
    // `updateExecutionStatus`(짝 전이 choke point) 를 호출하지 않으므로 else
    // 분기의 `assertLinkedTransitionApplied` 가드를 아예 거치지 않는다. 그런데
    // turn-park 재개 경로는 진입 시 이미 RUNNING 이라 **이 분기가 정상 multi-turn
    // 대화 종료의 주 경로**다 — 턴 진행(LLM 호출) 중 Stop 이 Execution 을 이미
    // CANCELLED 로 마감했더라도 무가드면 NodeExecution 이 COMPLETED 로 저장되고
    // NODE_COMPLETED/EXECUTION_RESUMED 가 무조건 emit 된다("사후 오시그널").
    //
    // ai-review WARNING #1 (2026-07-26, 3차 라운드 — concurrency/architecture/
    // requirement 3개 reviewer 공통 지적) — 최초 fix 는 `assertExecutionNotCancelled`
    // (단순 SELECT) 로 재관측한 뒤 별도로 `nodeExec` 를 save 했는데, 그 확인
    // 직후~save 사이에 좁은 검사-후-사용 창이 남아 이 클래스를 완전히 닫지
    // 못했다. `tryLockActiveExecutionAndSaveNodeExec` 로 형제 분기(`updateExecutionStatus`
    // 의 `linkedNodeExec` 분기)와 동일하게 관측+save 를 **같은 트랜잭션의 행
    // 잠금(FOR UPDATE)** 안에서 원자화해 그 창을 닫는다. 반환된 `applied`
    // boolean 은 else 분기와 동일하게 `assertLinkedTransitionApplied` 의
    // "관측→마킹→throw" 절차에 위임한다 — 짝 NodeExecution 이 먼저 terminal
    // 마킹된 뒤에 에러가 전파되므로, 방치 시 영구 RUNNING(non-terminal) 으로
    // 잔류하는 사고를 막는다.
    if (savedExecution.status === ExecutionStatus.RUNNING) {
      const applied = await this.driver.tryLockActiveExecutionAndSaveNodeExec(
        executionId,
        nodeExec,
        opts,
        this.linkedWrite(nodeExec, writeInTransaction, node),
      );
      await assertLinkedTransitionApplied(
        { driver: this.driver, logger: this.logger },
        {
          shouldProceed: applied,
          nodeExec,
          node,
          context,
          executionId,
          phase: 'AI turn 종료 처리(RUNNING 유지)',
        },
      );
    } else {
      // 짝 전이 소비처 가운데 retry-last-turn 재진입의 RUNNING 재claim 이다.
      // 반환값을 확인하지 않으면 동시 Stop 이 이미
      // CANCELLED 로 마감한 실행에도 아래 COMPLETED 이벤트(`NODE_COMPLETED`/
      // `EXECUTION_RESUMED`)가 그대로 발행되는 "사후 오시그널" 이 발생한다.
      const applied = await this.driver.updateExecutionStatus(
        savedExecution,
        ExecutionStatus.RUNNING,
        nodeExec ?? undefined,
        opts,
        this.linkedWrite(nodeExec, writeInTransaction, node),
      );
      await assertLinkedTransitionApplied(
        { driver: this.driver, logger: this.logger },
        {
          shouldProceed: applied,
          nodeExec,
          node,
          context,
          executionId,
          phase: 'AI turn 종료 처리(RUNNING 재claim)',
        },
      );
    }

    // 마지막 답(`execution.ai_message`)은 마감이 커밋된 뒤, 노드 완료 이벤트보다 먼저 보낸다.
    await this.runAfterCommit(hooks, executionId, node);

    if (nodeExec) {
      await this.eventEmitter.emitNode(
        executionId,
        node.id,
        NodeEventType.NODE_COMPLETED,
        {
          nodeExecutionId: nodeExec.id,
          parentNodeExecutionId: context.parentNodeExecutionId,
          status: NodeExecutionStatus.COMPLETED,
          duration: nodeExec.durationMs,
          nodeType: node.type,
          nodeLabel: node.label ?? node.type,
          output: nodeExec.outputData,
          input: nodeExec.inputData,
          interactionData: nodeExec.interactionData,
          startedAt: nodeExec.startedAt?.toISOString?.(),
          finishedAt: nodeExec.finishedAt?.toISOString?.(),
        },
      );
    }
    await this.eventEmitter.emitExecution(
      executionId,
      ExecutionEventType.EXECUTION_RESUMED,
      { status: ExecutionStatus.RUNNING },
    );
  }
}

/** 재개 스냅샷에 싣는 입력. 크래시 재구동이 이 값으로 같은 턴을 다시 만든다. */
function resumeInteractionOf(
  node: Node,
  input: ResumeTurnInput,
): AiResumeInteraction {
  switch (input.source) {
    case 'form_submitted':
      return {
        type: 'form_submitted',
        data: sopResumedFormData(node.type, input.formData ?? {}),
      };
    case 'sop_approval':
      return { type: 'approval_decided', approvalRequestId: input.message };
    case 'ai_message':
      return { type: 'message_received', content: input.message };
  }
}

/**
 * continuation `form_submitted` 의 `formData` 를 재개 스냅샷용 객체로 맞춘다.
 * 객체가 아니면(누락 · 배열 · 원시값) 빈 객체다. `message` 쪽
 * `JSON.stringify(formData ?? {})` 와 같은 기준이다.
 */
function toFormDataRecord(formData: unknown): Record<string, unknown> {
  return formData !== null &&
    typeof formData === 'object' &&
    !Array.isArray(formData)
    ? (formData as Record<string, unknown>)
    : {};
}

/**
 * 종료 턴의 마지막 답 본문. ai_agent 는 `result.response` 에, `result.response` 를 두지 않는 SOP 에이전트는
 * `result.message` 에 싣는다(CLE-NODE-SOP-OUTPUT). `response` 키가 있으면 값이 비어 있어도 그 값을 써서 ai_agent 의
 * 동작을 바꾸지 않는다.
 */
export function finalReplyText(result: Record<string, unknown>): string {
  const text = 'response' in result ? result.response : result.message;
  return (text as string | undefined) ?? '';
}
