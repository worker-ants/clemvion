import { Logger } from '@nestjs/common';
import { In } from 'typeorm';
import { AiTurnOrchestrator } from './ai-turn-orchestrator.service';
import { latestRowInCall } from './utils/node-execution-rows';
import { ExecutionCancelledError } from './workflow-errors';
import type { AiTurnEngineDriver } from './engine-driver.interface';
import { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import { ExecutionContextService } from './context/execution-context.service';
import {
  Execution,
  ExecutionStatus,
} from '../executions/entities/execution.entity';
import { NodeExecutionStatus } from '../node-executions/entities/node-execution.entity';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import { NodeHandler } from '../../nodes/core/node-handler.interface';
import { ExecutionEventType } from '../websocket/websocket-events.types';
import { attachTurnErrorOutput } from '../../nodes/core/turn-error-output';
import {
  FIRST_TURN_INPUT_FIELD,
  type FirstTurnInput,
} from '../../nodes/core/first-turn-input';
import type { TransitionOptions } from './state/state-machine';
import {
  buildAiMessageDebugFromResumeState,
  buildConversationConfigFromOutput,
  buildConversationMetaFromResumeState,
} from './ai-conversation-helpers';
import { PARK_RELEASED } from '../../shared/execution-resume/process-turn-result';
import { SopAgentHandler } from '../../nodes/ai/sop-agent/sop-agent.handler';
import { SOP_TURN_SKIPPED_FIELD } from '../../nodes/ai/sop-agent/sop-agent-prompts';
import type { SopNodeRuntimePort } from '../sop/node/sop-node-runtime';
import { createInitialSopRunnerState, type SopTurnResult } from '../sop/runner';

// ---------------------------------------------------------------------------
// C-1 step2 — AiTurnOrchestrator 단위 테스트.
//
// AI 멀티턴 lifecycle 이 god-class 엔진에서 본 orchestrator 로 추출됐다. 엔진
// 잔류 메서드는 `EngineDriver`(token ENGINE_DRIVER, useExisting 엔진) 경유로
// 호출되며, 본 spec 은 driver 를 mock 으로 주입해 orchestrator 의 분기·driver
// 호출·이벤트 emit·payload shape 을 격리 검증한다.
//
// 엔진 전체 lifecycle(execute → runExecutionFromQueue → §7.5 rehydration →
// 위임)을 통과하는 통합 시나리오(ai_message emit shape, slow-path dispatch
// W10/W11/W12/button_click)는 엔진 spec 에 남는다 — 엔진의 park/resume 기계가
// orchestrator 로 위임하는 경로를 그대로 가드한다(behavior 보존).
// ---------------------------------------------------------------------------

const workflowId = 'wf-orch';
const executionId = 'exec-orch';

function makeMockDriver(): jest.Mocked<AiTurnEngineDriver> {
  return {
    updateExecutionStatus: jest.fn().mockResolvedValue(true),
    // turn 경계 cancel 가드 — 기본은 "취소 아님"(resolve). 취소 시나리오만
    // `mockRejectedValueOnce(new ExecutionCancelledError(...))` 로 재무장한다.
    assertExecutionNotCancelled: jest.fn().mockResolvedValue(undefined),
    stageDurableResumeSnapshot: jest.fn(),
    saveDurableResumeSnapshot: jest.fn().mockResolvedValue(undefined),
    buildRetryReentryState: jest
      .fn()
      .mockReturnValue({ resumeState: {}, initialAction: undefined }),
    buildResumeCheckpoint: jest.fn().mockReturnValue(undefined),
    isCheckpointEligibleNodeType: jest.fn().mockReturnValue(false),
    // 실제 엔진과 동일 의미 — context._contextKey ?? executionId.
    contextKeyOf: jest.fn(
      (ctx: { _contextKey?: string; executionId: string }) =>
        ctx._contextKey ?? ctx.executionId,
    ),
    // ai-review WARNING #1 (2026-07-26) — 짝 전이 가드 no-op 시
    // `assertLinkedTransitionApplied` 가 호출하는 노드 단위 취소 종결.
    markNodeCancelled: jest.fn().mockResolvedValue(undefined),
    // ai-review WARNING #1 (2026-07-26, 3차 라운드) — `finalizeAiNode` 의
    // "이미 RUNNING 유지" 분기 전용 원자 관측+save. 기본은 "비-terminal(true)"
    // 이라 정상 완료 경로가 그대로 통과하고, 선점 시나리오만
    // `mockResolvedValueOnce(false)` 로 재무장한다.
    tryLockActiveExecutionAndSaveNodeExec: jest.fn().mockResolvedValue(true),
  } as unknown as jest.Mocked<AiTurnEngineDriver>;
}

/**
 * private `finalizeAiNode` 를 직접 부르기 위한 형태. 선점 describe 세 곳이 함께 쓴다
 * (한 곳만 고쳐지는 일이 없도록 여기 하나만 둔다).
 */
type FinalizeSubject = {
  finalizeAiNode: (
    savedExecution: unknown,
    executionId: string,
    node: Node,
    context: unknown,
    nodeExec: unknown,
    finalStatus?: 'COMPLETED' | 'FAILED',
    opts?: TransitionOptions,
  ) => Promise<void>;
};

describe('AiTurnOrchestrator', () => {
  let orchestrator: AiTurnOrchestrator;
  let handlerRegistry: NodeHandlerRegistry;
  let contextService: ExecutionContextService;
  let driver: jest.Mocked<AiTurnEngineDriver>;
  let mockEventEmitter: {
    emitExecution: jest.Mock;
    emitNode: jest.Mock;
    emitSopTrace: jest.Mock;
  };
  let mockNodeExecutionRepo: {
    save: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
  };
  let approvalNotifier: { notifyCreated: jest.Mock };

  beforeEach(() => {
    handlerRegistry = new NodeHandlerRegistry();
    contextService = new ExecutionContextService();
    driver = makeMockDriver();
    mockEventEmitter = {
      emitExecution: jest.fn().mockResolvedValue(undefined),
      emitNode: jest.fn().mockResolvedValue(undefined),
      emitSopTrace: jest.fn(),
    };
    mockNodeExecutionRepo = {
      save: jest.fn().mockImplementation((e: unknown) => Promise.resolve(e)),
      findOne: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    approvalNotifier = {
      notifyCreated: jest.fn().mockResolvedValue(undefined),
    };
    orchestrator = new AiTurnOrchestrator(
      handlerRegistry,
      contextService,
      mockEventEmitter as never,
      mockNodeExecutionRepo as never,
      driver,
      approvalNotifier as never,
    );
  });

  // W8 (SUMMARY) — logger / method spy 가 후속 테스트로 누출되지 않도록 방어적
  // 복원. 본 describe 의 일부 테스트는 `orchestrator.logger` / contextService 등에
  // jest.spyOn 을 건다 (W10/W11 블록 + 신규 handleAiMessageTurn/emitAiWaitingForInput
  // 테스트). 각 테스트가 개별 mockRestore 를 호출하더라도, 조기 실패 시 복원 누락을
  // 막기 위해 afterEach 에서 전체 복원한다.
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should be defined', () => {
    expect(orchestrator).toBeDefined();
  });

  // 추출 seam 회귀 가드 — orchestrator 가 상태 전이를 직접 하지 않고 driver 경유.
  describe('reparkAiResumeTurn — EngineDriver seam', () => {
    type ReparkSubject = {
      reparkAiResumeTurn: (
        savedExecution: unknown,
        context: unknown,
        nodeExec: unknown,
        node: Node,
        opts?: TransitionOptions,
        hooks?: {
          writeInTransaction?: (manager: unknown) => Promise<void>;
          afterCommit?: () => Promise<void>;
        },
      ) => Promise<void>;
    };

    const reparkNode: Partial<Node> = {
      id: 'node-repark',
      workflowId,
      type: 'ai_agent',
      category: NodeCategory.AI,
      label: 'Agent',
      config: { mode: 'multi_turn' },
    };

    // 재진입 opts 를 driver 의 짝 전이까지 그대로 넘기는지 잠근다. 상태 머신과 DB 가드는
    // 각자 고립 테스트로 옳아도 둘을 잇는 이 전달 줄이 끊기면 재진입 re-park 가 늘
    // 0행이 된다(2026-07-30 ai-review CRITICAL). 뮤턴트는 호출 shape 을 유지한 채 넘기는
    // 값만 `undefined` 로 바꾼 것이어야 한다. 인자를 지우면 shape 단언만 걸려 동작을
    // 잠갔다고 오판한다.
    it('재진입 opts 를 driver 에 그대로 전달한다 (10R CRITICAL)', async () => {
      const savedExecution = {
        id: executionId,
        // retry 재진입은 Execution 이 FAILED 인 상태에서 re-park 한다.
        status: ExecutionStatus.FAILED,
      };
      const context = contextService.createContext(executionId, workflowId);
      const nodeExec = { id: 'ne-1' };

      await (orchestrator as unknown as ReparkSubject).reparkAiResumeTurn(
        savedExecution,
        context,
        nodeExec,
        reparkNode as Node,
        { allowRetryReentry: true },
      );

      expect(driver.updateExecutionStatus).toHaveBeenCalledWith(
        savedExecution,
        ExecutionStatus.WAITING_FOR_INPUT,
        nodeExec,
        { allowRetryReentry: true },
        undefined,
      );
    });

    it('stageDurableResumeSnapshot + updateExecutionStatus(WAITING_FOR_INPUT) 를 driver 로 위임', async () => {
      const savedExecution = {
        id: executionId,
        status: ExecutionStatus.RUNNING,
      };
      const context = contextService.createContext(executionId, workflowId);
      const nodeExec = { id: 'ne-1' };

      await (orchestrator as unknown as ReparkSubject).reparkAiResumeTurn(
        savedExecution,
        context,
        nodeExec,
        reparkNode as Node,
      );

      expect(driver.stageDurableResumeSnapshot).toHaveBeenCalledTimes(1);
      expect(driver.stageDurableResumeSnapshot).toHaveBeenCalledWith(
        savedExecution,
        context,
      );
      expect(driver.updateExecutionStatus).toHaveBeenCalledWith(
        savedExecution,
        ExecutionStatus.WAITING_FOR_INPUT,
        nodeExec,
        undefined,
        undefined,
      );
    });

    // 재개 진입 원자 claim(CLE-EXEC-RECOVERY-REHYDRATE) 이후 nodeExec 는 RUNNING 으로 로드된다. re-park 는
    // 이를 다시 WAITING_FOR_INPUT 으로 되돌려 linkedNodeExec 로 영속해야 다음 cold
    // rehydration 이 성공한다 (누락 시 RUNNING 잔류 → 재개 실패).
    it('claim 후 RUNNING nodeExec 를 WAITING_FOR_INPUT 으로 재설정해 영속', async () => {
      const savedExecution = {
        id: executionId,
        status: ExecutionStatus.RUNNING,
      };
      const context = contextService.createContext(executionId, workflowId);
      const nodeExec = { id: 'ne-1', status: NodeExecutionStatus.RUNNING };

      await (orchestrator as unknown as ReparkSubject).reparkAiResumeTurn(
        savedExecution,
        context,
        nodeExec,
        reparkNode as Node,
      );

      // RUNNING → WAITING_FOR_INPUT 재설정 후 그 nodeExec 를 linkedNodeExec 로 전달.
      expect(nodeExec.status).toBe(NodeExecutionStatus.WAITING_FOR_INPUT);
      expect(driver.updateExecutionStatus).toHaveBeenCalledWith(
        savedExecution,
        ExecutionStatus.WAITING_FOR_INPUT,
        nodeExec,
        undefined,
        undefined,
      );
    });

    // (C) 2026-07-26 — turn 진행 중 외부 Stop 이 실행을 마감했다면, 짝 전이 terminal
    // 가드가 `false` 를 반환한다. 그걸 무시하고 반환하면 호출부가 정상 park 로 알고
    // 진행해 **사용자가 누른 Stop 이 UI 에서 사라진다**. 취소 전파 경로로 넘겨야 한다.
    it('짝 전이가 선점당하면(false) ExecutionCancelledError 로 취소 전파 + 짝 nodeExec CANCELLED 마킹', async () => {
      driver.updateExecutionStatus.mockResolvedValueOnce(false);
      const savedExecution = {
        id: executionId,
        status: ExecutionStatus.RUNNING,
      };
      const context = contextService.createContext(executionId, workflowId);
      const nodeExec = { id: 'ne-1', status: NodeExecutionStatus.RUNNING };

      const promise = (
        orchestrator as unknown as ReparkSubject
      ).reparkAiResumeTurn(
        savedExecution,
        context,
        nodeExec,
        reparkNode as Node,
      );

      await expect(promise).rejects.toBeInstanceOf(ExecutionCancelledError);
      // ai-review WARNING #8 (2026-07-26, 3차 라운드) — phase 문자열까지
      // 확인해 WARNING #7(고정 접미사 "— skipping park" 제거) 회귀가
      // `.rejects.toBeInstanceOf(...)` 만으로는 안 잡히는 사각지대를 닫는다.
      await expect(promise).rejects.toThrow(
        /cancelled during AI turn — re-park/,
      );

      // ai-review WARNING #1 (concurrency) — 짝 nodeExec 를 방치하지 않고
      // markNodeCancelled 로 terminal 마킹해야 영구 RUNNING 잔류를 막는다.
      expect(driver.markNodeCancelled).toHaveBeenCalledWith(
        nodeExec,
        reparkNode,
        context,
        executionId,
      );
    });

    // C-4 (`ie-resume-turn-boundary-cancel.md` 8R) — 마킹이 **실패해도** 취소는
    // 취소로 종결돼야 한다. 종전에는 `markNodeCancelled` 의 reject 가 그대로
    // 전파돼 `ExecutionCancelledError` 가 아예 던져지지 않았고, 상위가 그것을
    // 일반 예외로 보고 취소를 FAILED 로 오분류했다.
    //
    // 발생 조건이 "취소 마킹 DB 저장 실패" 라 드물지만, 드문 것과 안 나는 것은
    // 다르다 — 그리고 이 경로는 사용자가 누른 Stop 의 최종 분류를 정한다.
    it('markNodeCancelled 가 실패해도 ExecutionCancelledError 로 종결한다 — 취소가 FAILED 로 오분류되지 않는다', async () => {
      driver.updateExecutionStatus.mockResolvedValueOnce(false);
      driver.markNodeCancelled.mockRejectedValueOnce(
        new Error('DB write failed'),
      );
      const errorSpy = jest
        .spyOn(
          (
            orchestrator as unknown as {
              logger: { error: (m: string) => void };
            }
          ).logger,
          'error',
        )
        .mockImplementation(() => undefined);
      const savedExecution = {
        id: executionId,
        status: ExecutionStatus.RUNNING,
      };
      const context = contextService.createContext(executionId, workflowId);
      const nodeExec = { id: 'ne-1', status: NodeExecutionStatus.RUNNING };

      const promise = (
        orchestrator as unknown as ReparkSubject
      ).reparkAiResumeTurn(
        savedExecution,
        context,
        nodeExec,
        reparkNode as Node,
      );

      // 원본 DB 예외가 아니라 취소 예외로 종결한다.
      await expect(promise).rejects.toBeInstanceOf(ExecutionCancelledError);
      await expect(promise).rejects.not.toThrow(/DB write failed/);

      // [전제] 마킹을 실제로 시도했다 — 안 불렀으면 위 단언이 이 경로를 안 태운다.
      expect(driver.markNodeCancelled).toHaveBeenCalled();

      // 흡수했으니 **로그가 유일한 신호**다. 무엇이 잔류하는지(짝 row id)와 왜
      // (원본 에러)를 둘 다 실어야 조사 시작점이 된다 — 둘 중 하나만 있으면
      // "어딘가 실패했다" 까지만 알고 대상을 모른다.
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('ne-1'));
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('DB write failed'),
      );
      // `phase` 도 고정한다 — 어느 소비처에서 난 실패인지가 조사 시작점을 가른다
      // (같은 헬퍼를 6곳이 부른다).
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('AI turn — re-park'),
      );
    });

    it('대조: 짝 전이가 적용되면(true) throw 하지 않고 markNodeCancelled 도 호출하지 않는다', async () => {
      const savedExecution = {
        id: executionId,
        status: ExecutionStatus.RUNNING,
      };
      const context = contextService.createContext(executionId, workflowId);

      await expect(
        (orchestrator as unknown as ReparkSubject).reparkAiResumeTurn(
          savedExecution,
          context,
          { id: 'ne-1', status: NodeExecutionStatus.RUNNING },
          reparkNode as Node,
        ),
      ).resolves.toBeUndefined();
      expect(driver.markNodeCancelled).not.toHaveBeenCalled();
    });

    // 커밋 뒤 응답 이벤트는 re-park 가 짝 전이를 커밋한 다음에 이 메서드 안에서 보낸다
    // (finding 01a2601f-95a5-7396-b21a-61ad088d4452 — 호출부와 finalizeAiNode 로 갈려 있던 책임을 모은다).
    it('짝 전이가 적용되면 그 턴의 기록을 짝 전이에 넘기고 커밋 뒤 afterCommit 을 보낸다', async () => {
      const order: string[] = [];
      driver.updateExecutionStatus.mockImplementationOnce(async () => {
        order.push('commit');
        return true;
      });
      const writeInTransaction = jest.fn(async () => undefined);
      const afterCommit = jest.fn(async () => {
        order.push('afterCommit');
      });
      const savedExecution = {
        id: executionId,
        status: ExecutionStatus.RUNNING,
      };
      const context = contextService.createContext(executionId, workflowId);
      const nodeExec = { id: 'ne-1', status: NodeExecutionStatus.RUNNING };

      await (orchestrator as unknown as ReparkSubject).reparkAiResumeTurn(
        savedExecution,
        context,
        nodeExec,
        reparkNode as Node,
        undefined,
        { writeInTransaction, afterCommit },
      );

      expect(driver.updateExecutionStatus).toHaveBeenCalledWith(
        savedExecution,
        ExecutionStatus.WAITING_FOR_INPUT,
        nodeExec,
        undefined,
        writeInTransaction,
      );
      expect(order).toEqual(['commit', 'afterCommit']);
    });

    it('짝 전이가 선점당하면(false) afterCommit 을 보내지 않고 취소를 전파한다', async () => {
      driver.updateExecutionStatus.mockResolvedValueOnce(false);
      const afterCommit = jest.fn(async () => undefined);
      const savedExecution = {
        id: executionId,
        status: ExecutionStatus.RUNNING,
      };
      const context = contextService.createContext(executionId, workflowId);

      await expect(
        (orchestrator as unknown as ReparkSubject).reparkAiResumeTurn(
          savedExecution,
          context,
          { id: 'ne-1', status: NodeExecutionStatus.RUNNING },
          reparkNode as Node,
          undefined,
          { afterCommit },
        ),
      ).rejects.toBeInstanceOf(ExecutionCancelledError);
      expect(afterCommit).not.toHaveBeenCalled();
    });

    it('afterCommit 이 던져도 커밋된 re-park 는 성공으로 끝나고 로그만 남긴다', async () => {
      const errorSpy = jest
        .spyOn(
          (
            orchestrator as unknown as {
              logger: { error: (m: string, ...rest: unknown[]) => void };
            }
          ).logger,
          'error',
        )
        .mockImplementation(() => undefined);
      const afterCommit = jest.fn(async () => {
        throw new Error('emit failed');
      });
      const savedExecution = {
        id: executionId,
        status: ExecutionStatus.RUNNING,
      };
      const context = contextService.createContext(executionId, workflowId);

      await expect(
        (orchestrator as unknown as ReparkSubject).reparkAiResumeTurn(
          savedExecution,
          context,
          { id: 'ne-1', status: NodeExecutionStatus.RUNNING },
          reparkNode as Node,
          undefined,
          { afterCommit },
        ),
      ).resolves.toBeUndefined();
      expect(afterCommit).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('turn already committed'),
        expect.stringContaining('emit failed'),
      );
    });

    // ai-review WARNING #5 (2026-07-26, testing) — `assertLinkedTransitionApplied`
    // 의 `nodeExec === null` 분기(타입상 `ResumeTurnContext.nodeExec: NodeExecution
    // | null` 로 실제 도달 가능)가 신규 3개 테스트 스위트 어디에서도 실행되지 않아,
    // `if (nodeExec)` 가드를 제거/반전해도 RED 로 떨어지지 않는 mutation 사각지대였다.
    // 소비처 중 하나(re-park)에서 nodeExec=null + shouldProceed=false 조합을 직접 고정한다.
    it('짝 전이가 선점당해도(false) nodeExec 가 null 이면 markNodeCancelled 를 호출하지 않고 그대로 취소 전파한다', async () => {
      driver.updateExecutionStatus.mockResolvedValueOnce(false);
      const savedExecution = {
        id: executionId,
        status: ExecutionStatus.RUNNING,
      };
      const context = contextService.createContext(executionId, workflowId);

      await expect(
        (orchestrator as unknown as ReparkSubject).reparkAiResumeTurn(
          savedExecution,
          context,
          null,
          reparkNode as Node,
        ),
      ).rejects.toBeInstanceOf(ExecutionCancelledError);

      // nodeExec 부재 — 마킹할 짝이 없으므로 markNodeCancelled 는 호출되지 않아야
      // 하지만, 취소 전파 자체는 그대로 유지돼야 한다(이 가드를 반전해도 RED 가 안
      // 나던 사각지대).
      expect(driver.markNodeCancelled).not.toHaveBeenCalled();
    });
  });

  // 첫 turn park 도 re-park 와 같은 결함을 가진다 — 첫 turn 진행 중 Stop 이 실행을
  // 마감했는데 park 이 그걸 덮어쓰면, 취소된 실행이 "입력 대기" 로 표시된다.
  // (mutation 검증에서 이 경로만 무커버리지로 드러나 추가한 케이스.)
  describe('emitAiWaitingForInput — 첫 turn park 선점', () => {
    type ParkSubject = {
      emitAiWaitingForInput: (
        savedExecution: unknown,
        executionId: string,
        node: Node,
        context: unknown,
        nodeExec: unknown,
        nodeOutput: Record<string, unknown>,
        resumeState: Record<string, unknown>,
      ) => Promise<void>;
    };

    const parkNode: Partial<Node> = {
      id: 'node-park',
      workflowId,
      type: 'ai_agent',
      category: NodeCategory.AI,
      label: 'Agent',
      config: { mode: 'multi_turn' },
    };

    const callPark = () =>
      (orchestrator as unknown as ParkSubject).emitAiWaitingForInput(
        { id: executionId, status: ExecutionStatus.RUNNING },
        executionId,
        parkNode as Node,
        contextService.createContext(executionId, workflowId),
        { id: 'ne-park', status: NodeExecutionStatus.RUNNING },
        {},
        { messages: [], turnCount: 1 },
      );

    const waitingEmitted = () =>
      mockEventEmitter.emitExecution.mock.calls.some(
        (c) => c[1] === ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
      );

    it('park 이 선점당하면(false) ExecutionCancelledError + waiting 이벤트 미발행 + 짝 nodeExec CANCELLED 마킹', async () => {
      driver.updateExecutionStatus.mockResolvedValueOnce(false);

      const promise = callPark();
      await expect(promise).rejects.toBeInstanceOf(ExecutionCancelledError);
      // ai-review WARNING #5 (2026-07-26, 4차 라운드, testing) — phase 문자열까지
      // 확인해 재-park/RUNNING 종료 분기와 동일하게 어느 분기에서 취소됐는지
      // 회귀로 고정한다(대조: re-park 는 위 `.rejects.toThrow(/re-park/)`).
      await expect(promise).rejects.toThrow(/cancelled during 첫 AI turn park/);
      expect(waitingEmitted()).toBe(false);
      // ai-review WARNING #1 (concurrency) — 첫 turn park 도 re-park 와 동일하게
      // 짝 nodeExec 를 방치하지 않고 markNodeCancelled 로 terminal 마킹한다.
      expect(driver.markNodeCancelled).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'ne-park' }),
        parkNode,
        expect.anything(),
        executionId,
      );
    });

    it('대조: park 이 적용되면 waiting 이벤트를 발행하고 markNodeCancelled 는 호출하지 않는다', async () => {
      await callPark();
      expect(waitingEmitted()).toBe(true);
      expect(driver.markNodeCancelled).not.toHaveBeenCalled();
    });
  });

  // ai-review WARNING #2 (testing) — 짝 전이의 세 번째 소비처. retry-last-turn
  // 재진입(`applyRetryLastTurn` → `processAiResumeTurn(.., {allowRetryReentry:true})`
  // → `finalizeAiNode`)이 대화를 종료시키면 `savedExecution.status`(FAILED,
  // spawn row) 는 RUNNING 이 아니라 else 분기(RUNNING 재claim)를 탄다. 동시
  // Stop 이 이 시점 실행을 이미 CANCELLED 로 마감했다면(`shouldProceed === false`)
  // NODE_COMPLETED/EXECUTION_RESUMED 를 그대로 emit 하면 "사후 오시그널" 이다.
  describe('finalizeAiNode — retry-last-turn 재진입 RUNNING 재claim 선점', () => {
    const retryNode: Partial<Node> = {
      id: 'node-retry',
      workflowId,
      type: 'ai_agent',
      category: NodeCategory.AI,
      label: 'Agent',
      config: { mode: 'multi_turn' },
    };

    const callFinalize = (nodeExec: unknown) =>
      (orchestrator as unknown as FinalizeSubject).finalizeAiNode(
        // retry-last-turn spawn row 는 FAILED 로 로드된다 — RUNNING 이 아니므로
        // else 분기(RUNNING 재claim)에 진입.
        { id: executionId, status: ExecutionStatus.FAILED },
        executionId,
        retryNode as Node,
        contextService.createContext(executionId, workflowId),
        nodeExec,
        'COMPLETED',
        { allowRetryReentry: true },
      );

    it('RUNNING 재claim 이 선점당하면(false) ExecutionCancelledError + NODE_COMPLETED/EXECUTION_RESUMED 미발행 + 짝 nodeExec CANCELLED 마킹', async () => {
      driver.updateExecutionStatus.mockResolvedValueOnce(false);
      const nodeExec = {
        id: 'ne-retry',
        nodeId: 'node-retry',
        startedAt: new Date(),
      };

      const promise = callFinalize(nodeExec);
      await expect(promise).rejects.toBeInstanceOf(ExecutionCancelledError);
      // ai-review WARNING #5 (2026-07-26, 4차 라운드, testing) — phase 문자열까지
      // 확인해 RUNNING 유지 분기(대조: 위 finalizeAiNode 원자화 describe)와
      // 동일하게 어느 분기에서 취소됐는지 회귀로 고정한다.
      await expect(promise).rejects.toThrow(
        /cancelled during AI turn 종료 처리\(RUNNING 재claim\)/,
      );

      expect(driver.updateExecutionStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: executionId }),
        ExecutionStatus.RUNNING,
        nodeExec,
        { allowRetryReentry: true },
        undefined,
      );
      expect(driver.markNodeCancelled).toHaveBeenCalledWith(
        nodeExec,
        retryNode,
        expect.anything(),
        executionId,
      );
      const nodeCompletedEmitted = mockEventEmitter.emitNode.mock.calls.some(
        (c) => c[2] === 'execution.node.completed',
      );
      expect(nodeCompletedEmitted).toBe(false);
      const resumedEmitted = mockEventEmitter.emitExecution.mock.calls.some(
        (c) => c[1] === ExecutionEventType.EXECUTION_RESUMED,
      );
      expect(resumedEmitted).toBe(false);
    });

    it('대조: RUNNING 재claim 이 적용되면(true) NODE_COMPLETED + EXECUTION_RESUMED 를 발행하고 markNodeCancelled 는 호출하지 않는다', async () => {
      const nodeExec = {
        id: 'ne-retry-2',
        nodeId: 'node-retry',
        startedAt: new Date(),
      };

      await callFinalize(nodeExec);

      const nodeCompletedEmitted = mockEventEmitter.emitNode.mock.calls.some(
        (c) => c[2] === 'execution.node.completed',
      );
      expect(nodeCompletedEmitted).toBe(true);
      const resumedEmitted = mockEventEmitter.emitExecution.mock.calls.some(
        (c) => c[1] === ExecutionEventType.EXECUTION_RESUMED,
      );
      expect(resumedEmitted).toBe(true);
      expect(driver.markNodeCancelled).not.toHaveBeenCalled();
    });

    // ai-review WARNING #10 (2026-07-26, concurrency) — 성공 경로가 짝 전이 결과
    // 확인 전에 nodeExec.outputData 를 먼저 낙관적으로 mutate 한다(위 `finalizeAiNode`
    // 의 COMPLETED 셋업). 짝 전이가 거부되면 취소로 종결된 NodeExecution 이 "성공"
    // 페이로드를 갖게 되는 데이터 위생 문제였다. 예전에는 가드가 마킹 전에 비웠고,
    // CLE-T-J6GRJ9 부터 `markNodeCancelled` 가 직접 비운다(engine spec 의
    // `markNodeCancelled` 블록이 본다). 여기서는 낙관적으로 채운 그 nodeExec 가
    // 마킹 대상으로 넘어가는지만 본다.
    it('짝 전이가 거부되면 낙관적으로 채운 nodeExec 를 markNodeCancelled 에 넘긴다 (WARNING #10)', async () => {
      driver.updateExecutionStatus.mockResolvedValueOnce(false);
      const context = contextService.createContext(executionId, workflowId);
      // finalizeAiNode 가 nodeExec.outputData 를 이 캐시로부터 낙관적으로 채운다.
      context.structuredOutputCache[retryNode.id as string] = {
        config: {},
        output: { message: 'stale success payload' },
        meta: {},
        port: 'ended',
        status: 'ended',
      } as never;
      const nodeExec = {
        id: 'ne-retry-hygiene',
        nodeId: 'node-retry',
        startedAt: new Date(),
      };

      await expect(
        (orchestrator as unknown as FinalizeSubject).finalizeAiNode(
          { id: executionId, status: ExecutionStatus.FAILED },
          executionId,
          retryNode as Node,
          context,
          nodeExec,
          'COMPLETED',
          { allowRetryReentry: true },
        ),
      ).rejects.toBeInstanceOf(ExecutionCancelledError);

      expect(driver.markNodeCancelled).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'ne-retry-hygiene' }),
        retryNode,
        expect.anything(),
        executionId,
      );
    });
  });

  // ai-review CRITICAL #1 (2026-07-26, concurrency/requirement) — `finalizeAiNode`
  // 의 `savedExecution.status === RUNNING` 분기는 `updateExecutionStatus`(짝 전이
  // choke point) 를 아예 호출하지 않아, 위 else 분기(RUNNING 재claim)의
  // `assertLinkedTransitionApplied` 가드가 구조적으로 적용되지 않았다. turn-park
  // 재개 경로는 진입 시 이미 RUNNING 이라 **이 분기가 정상 multi-turn 대화 종료의
  // 주 경로**다 — 동시 Stop 이 턴 진행 중 Execution 을 이미 CANCELLED 로 마감해도
  // 무가드면 NODE_COMPLETED/EXECUTION_RESUMED 가 그대로 emit 됐다("사후 오시그널").
  //
  // ai-review WARNING #1 (2026-07-26, 3차 라운드) — 최초 fix 는
  // `assertExecutionNotCancelled`(단순 SELECT) 로 재관측한 뒤 별도로 `nodeExec`
  // 를 save 해, 그 확인~save 사이에 좁은 검사-후-사용 창이 남았다. 아래 테스트는
  // `tryLockActiveExecutionAndSaveNodeExec`(형제 분기와 동일하게 FOR UPDATE 로
  // 원자화된 관측+save) 로 갱신됐다 — 실제 트랜잭션 원자성 자체의 회귀는
  // `execution-engine.service.execute-intake.spec.ts` 의 동명 describe 가 가드한다.
  describe('finalizeAiNode — RUNNING 유지 분기 선점 (CRITICAL #1 / WARNING #1 3차 라운드 원자화)', () => {
    const endNode: Partial<Node> = {
      id: 'node-end-crit1',
      workflowId,
      type: 'ai_agent',
      category: NodeCategory.AI,
      label: 'Agent',
      config: { mode: 'multi_turn' },
    };

    const callFinalizeRunning = (nodeExec: unknown) =>
      (orchestrator as unknown as FinalizeSubject).finalizeAiNode(
        // turn-park 재개 경로는 진입 시 이미 RUNNING (finalizeAiNode 주석 참조).
        { id: executionId, status: ExecutionStatus.RUNNING },
        executionId,
        endNode as Node,
        contextService.createContext(executionId, workflowId),
        nodeExec,
        'COMPLETED',
      );

    it('턴 진행 중 동시 Stop 이 이미 CANCELLED 로 마감(원자 관측+save 가 false 반환) → ExecutionCancelledError + NODE_COMPLETED/EXECUTION_RESUMED 미발행 + 짝 nodeExec CANCELLED 마킹', async () => {
      driver.tryLockActiveExecutionAndSaveNodeExec.mockResolvedValueOnce(false);
      const nodeExec = {
        id: 'ne-end-crit1',
        nodeId: 'node-end-crit1',
        startedAt: new Date(),
      };

      const promise = callFinalizeRunning(nodeExec);
      await expect(promise).rejects.toBeInstanceOf(ExecutionCancelledError);
      // ai-review WARNING #8 (2026-07-26, 3차 라운드) — phase 문자열까지
      // 확인해 WARNING #7(고정 접미사 제거) 회귀가 `.rejects.toBeInstanceOf(...)`
      // 만으로는 안 잡히는 사각지대를 닫는다.
      await expect(promise).rejects.toThrow(
        /cancelled during AI turn 종료 처리\(RUNNING 유지\)/,
      );

      // updateExecutionStatus 는 이 분기에서 호출되지 않는다(RUNNING→RUNNING
      // assertTransition 회피가 원래 의도) — CRITICAL #1 진단의 핵심 전제를
      // 회귀로 고정한다.
      expect(driver.updateExecutionStatus).not.toHaveBeenCalled();
      // ai-review WARNING #1 (3차 라운드) — 관측+save 가 원자화된 단일 호출로
      // 대체됐는지 고정한다(형제 분기의 updateExecutionStatus FOR UPDATE 와
      // 동일 계약 — 실제 트랜잭션 원자성은 execution-engine.service.execute-intake.spec.ts
      // 의 동명 describe 가 가드).
      expect(driver.tryLockActiveExecutionAndSaveNodeExec).toHaveBeenCalledWith(
        executionId,
        nodeExec,
        undefined,
        undefined,
      );
      expect(driver.markNodeCancelled).toHaveBeenCalledWith(
        nodeExec,
        endNode,
        expect.anything(),
        executionId,
      );
      const nodeCompletedEmitted = mockEventEmitter.emitNode.mock.calls.some(
        (c) => c[2] === 'execution.node.completed',
      );
      expect(nodeCompletedEmitted).toBe(false);
      const resumedEmitted = mockEventEmitter.emitExecution.mock.calls.some(
        (c) => c[1] === ExecutionEventType.EXECUTION_RESUMED,
      );
      expect(resumedEmitted).toBe(false);
      // 취소 관측 전에 이미 COMPLETED 로 save 되지 않아야 한다(취소된 NodeExecution
      // 이 잠깐이라도 COMPLETED 로 영속되지 않도록). save 자체는 이제
      // tryLockActiveExecutionAndSaveNodeExec(mocked driver) 안으로 이관됐으므로
      // orchestrator 자신의 nodeExecutionRepository 는 이 분기에서 호출되지 않는다.
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
    });

    it('대조: 취소가 아니면(tryLockActiveExecutionAndSaveNodeExec 가 true 반환) NODE_COMPLETED + EXECUTION_RESUMED 를 정상 발행하고 markNodeCancelled 는 호출하지 않는다', async () => {
      const nodeExec = {
        id: 'ne-end-crit1-ok',
        nodeId: 'node-end-crit1',
        startedAt: new Date(),
      };

      await callFinalizeRunning(nodeExec);

      expect(driver.tryLockActiveExecutionAndSaveNodeExec).toHaveBeenCalledWith(
        executionId,
        nodeExec,
        undefined,
        undefined,
      );
      // save 는 driver(엔진)의 원자적 트랜잭션 안에서 수행되므로 orchestrator
      // 자신의 nodeExecutionRepository 는 이 분기에서 호출되지 않는다 — 위
      // "false" 케이스와 대칭으로 항상 호출되지 않음을 확인한다.
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
      const nodeCompletedEmitted = mockEventEmitter.emitNode.mock.calls.some(
        (c) => c[2] === 'execution.node.completed',
      );
      expect(nodeCompletedEmitted).toBe(true);
      const resumedEmitted = mockEventEmitter.emitExecution.mock.calls.some(
        (c) => c[1] === ExecutionEventType.EXECUTION_RESUMED,
      );
      expect(resumedEmitted).toBe(true);
      expect(driver.markNodeCancelled).not.toHaveBeenCalled();
    });

    // CLE-T-5QG099 #24 — 이 분기에 재진입 opt-in 이 오면 잠금까지 그대로 넘긴다. 지금
    // 호출 그래프에선 재진입이 실행 failed 일 때만 시작해 이 분기에 opt-in 으로 오지
    // 않는다(근거는 finalizeAiNode 의 RUNNING 유지 분기 주석). 나중에 통로가 열려도
    // 배선이 끊기지 않게 전달만 고정한다.
    it('opt-in 을 받으면 tryLockActiveExecutionAndSaveNodeExec 에 그대로 넘긴다 (#24)', async () => {
      const nodeExec = {
        id: 'ne-end-crit1-retry',
        nodeId: 'node-end-crit1',
        startedAt: new Date(),
      };

      await (orchestrator as unknown as FinalizeSubject).finalizeAiNode(
        { id: executionId, status: ExecutionStatus.RUNNING },
        executionId,
        endNode as Node,
        contextService.createContext(executionId, workflowId),
        nodeExec,
        'COMPLETED',
        { allowRetryReentry: true },
      );

      expect(driver.tryLockActiveExecutionAndSaveNodeExec).toHaveBeenCalledWith(
        executionId,
        nodeExec,
        { allowRetryReentry: true },
        undefined,
      );
      expect(driver.updateExecutionStatus).not.toHaveBeenCalled();
    });
  });

  // NERV Task CLE-T-JJD7ZX — 구조화 캐시 항목이 없을 때 평면 캐시 값을 그대로
  // `outputData` 에 쓰지 않고 노드 출력 형태(`config` · `output`)로 바꿔 쓴다.
  // 지금은 닿지 않는 폴백이라 경고 로그를 남긴다.
  describe('finalizeAiNode — 구조화 캐시가 빈 폴백 (CLE-T-JJD7ZX)', () => {
    const fbNode: Partial<Node> = {
      id: 'node-fallback',
      workflowId,
      type: 'ai_agent',
      category: NodeCategory.AI,
      label: 'Agent',
      config: { mode: 'multi_turn' },
    };

    const flatOnlyContext = (flat: Record<string, unknown>) => {
      const context = contextService.createContext(executionId, workflowId);
      context.nodeOutputCache[fbNode.id as string] = flat;
      expect(
        context.structuredOutputCache[fbNode.id as string],
      ).toBeUndefined();
      return context;
    };

    it('COMPLETED: 평면 값을 노드 출력 형태로 바꿔 저장하고 _resumeState 를 남기지 않으며 경고를 남긴다', async () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const context = flatOnlyContext({
        parameters: {},
        response: 'bye',
        _resumeState: { turn: 3 },
      });
      const nodeExec: Record<string, unknown> = {
        id: 'ne-fallback-ok',
        nodeId: 'node-fallback',
        startedAt: new Date(),
      };

      await (orchestrator as unknown as FinalizeSubject).finalizeAiNode(
        { id: executionId, status: ExecutionStatus.RUNNING },
        executionId,
        fbNode as Node,
        context,
        nodeExec,
        'COMPLETED',
      );

      expect(nodeExec.outputData).toStrictEqual({
        config: {},
        output: { parameters: {}, response: 'bye' },
      });
      expect(
        warnSpy.mock.calls.some((c) =>
          String(c[0]).includes('structured output cache entry is missing'),
        ),
      ).toBe(true);
    });

    it('FAILED: 바꾼 값의 output.error.message 가 NodeExecution.error 와 던지는 메시지로 남는다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const context = flatOnlyContext({
        error: { code: 'LLM_CALL_FAILED', message: 'upstream 429' },
      });
      const nodeExec: Record<string, unknown> = {
        id: 'ne-fallback-failed',
        nodeId: 'node-fallback',
        startedAt: new Date(),
      };

      await expect(
        (orchestrator as unknown as FinalizeSubject).finalizeAiNode(
          { id: executionId, status: ExecutionStatus.RUNNING },
          executionId,
          fbNode as Node,
          context,
          nodeExec,
          'FAILED',
        ),
      ).rejects.toThrow('upstream 429');

      expect(nodeExec.outputData).toStrictEqual({
        config: {},
        output: { error: { code: 'LLM_CALL_FAILED', message: 'upstream 429' } },
      });
      expect(nodeExec.error).toEqual({ message: 'upstream 429' });
    });

    it.each([
      ['undefined', undefined, { config: {}, output: undefined }],
      ['원시값', 'done', { config: {}, output: 'done' }],
      ['배열', [1, 2], { config: {}, output: [1, 2] }],
      [
        'status · port 가 든 평면 값',
        {
          status: 'ended',
          port: 'ended',
          response: 'bye',
          _resumeState: { t: 1 },
        },
        {
          config: {},
          status: 'ended',
          port: 'ended',
          output: { status: 'ended', port: 'ended', response: 'bye' },
        },
      ],
    ])(
      'COMPLETED: 평면 값이 %s 이면 노드 출력 형태로 바꿔 저장하고 _resumeState 를 남기지 않는다',
      async (_name, flat, expected) => {
        jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const context = contextService.createContext(executionId, workflowId);
        context.nodeOutputCache[fbNode.id as string] = flat;
        const nodeExec: Record<string, unknown> = {
          id: 'ne-fallback-shape',
          nodeId: 'node-fallback',
          startedAt: new Date(),
        };

        await (orchestrator as unknown as FinalizeSubject).finalizeAiNode(
          { id: executionId, status: ExecutionStatus.RUNNING },
          executionId,
          fbNode as Node,
          context,
          nodeExec,
          'COMPLETED',
        );

        expect(nodeExec.outputData).toStrictEqual(expected);
        expect(nodeExec.outputData).not.toHaveProperty('_resumeState');
      },
    );

    it('대조: 구조화 항목이 있으면 그 값을 저장하고 경고하지 않는다', async () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const context = flatOnlyContext({ flat: true });
      context.structuredOutputCache[fbNode.id as string] = {
        config: { mode: 'multi_turn' },
        output: { response: 'structured' },
        meta: {},
        port: 'ended',
        status: 'ended',
      } as never;
      const nodeExec: Record<string, unknown> = {
        id: 'ne-fallback-structured',
        nodeId: 'node-fallback',
        startedAt: new Date(),
      };

      await (orchestrator as unknown as FinalizeSubject).finalizeAiNode(
        { id: executionId, status: ExecutionStatus.RUNNING },
        executionId,
        fbNode as Node,
        context,
        nodeExec,
        'COMPLETED',
      );

      expect(nodeExec.outputData).toStrictEqual({
        config: { mode: 'multi_turn' },
        output: { response: 'structured' },
        meta: {},
        port: 'ended',
        status: 'ended',
      });
      expect(
        warnSpy.mock.calls.some((c) =>
          String(c[0]).includes('structured output cache entry is missing'),
        ),
      ).toBe(false);
    });
  });

  // ai-review CRITICAL #2 (2026-07-27) — `finalizeAiNode` 의 `isFailed` 분기가
  // 형제(COMPLETED) 분기의 `tryLockActiveExecutionAndSaveNodeExec`/
  // `assertLinkedTransitionApplied` 원자 가드를 전혀 거치지 않아, 동시 Stop 으로
  // Execution 이 이미 CANCELLED 인데도 무가드 save 가 FAILED 로 덮어쓰고
  // NODE_FAILED 를 사후 재emit 하던 lost-update. 형제 분기와 동일한 가드를
  // 재사용해 닫은 뒤의 핵심 회귀 가드.
  describe('finalizeAiNode — isFailed 분기 선점 (CRITICAL #2)', () => {
    const failNode: Partial<Node> = {
      id: 'node-end-crit2',
      workflowId,
      type: 'ai_agent',
      category: NodeCategory.AI,
      label: 'Agent',
      config: { mode: 'multi_turn' },
    };

    const callFinalizeFailed = (nodeExec: unknown) =>
      (orchestrator as unknown as FinalizeSubject).finalizeAiNode(
        // turn-park 재개 경로는 진입 시 이미 RUNNING (finalizeAiNode 주석 참조) —
        // LLM 호출이 429/timeout 등으로 자연 실패하는 정상 재현 경로.
        { id: executionId, status: ExecutionStatus.RUNNING },
        executionId,
        failNode as Node,
        contextService.createContext(executionId, workflowId),
        nodeExec,
        'FAILED',
      );

    it('턴 진행 중 동시 Stop 이 이미 CANCELLED 로 마감(원자 관측+save 가 false 반환) → ExecutionCancelledError + NODE_FAILED 미발행 + 짝 nodeExec CANCELLED 마킹', async () => {
      driver.tryLockActiveExecutionAndSaveNodeExec.mockResolvedValueOnce(false);
      const nodeExec = {
        id: 'ne-end-crit2',
        nodeId: 'node-end-crit2',
        startedAt: new Date(),
      };

      const promise = callFinalizeFailed(nodeExec);
      await expect(promise).rejects.toBeInstanceOf(ExecutionCancelledError);
      // phase 문자열까지 고정 — RUNNING 유지 분기(대조)와 동일한 관례.
      await expect(promise).rejects.toThrow(
        /cancelled during AI turn 종료 처리\(FAILED\)/,
      );

      expect(driver.tryLockActiveExecutionAndSaveNodeExec).toHaveBeenCalledWith(
        executionId,
        nodeExec,
        undefined,
      );
      expect(driver.markNodeCancelled).toHaveBeenCalledWith(
        nodeExec,
        failNode,
        expect.anything(),
        executionId,
      );
      // WARNING #10 계약과 동형 — isFailed 셋업이 채운 error 메시지는 취소된
      // NodeExecution 에 남으면 안 된다. 비우는 일은 CLE-T-J6GRJ9 부터
      // `markNodeCancelled` 가 하므로(engine spec 의 `markNodeCancelled` 블록)
      // 여기서는 위처럼 그 nodeExec 가 마킹 대상으로 넘어갔는지만 본다.
      const nodeFailedEmitted = mockEventEmitter.emitNode.mock.calls.some(
        (c) => c[2] === 'execution.node.failed',
      );
      expect(nodeFailedEmitted).toBe(false);
      // 취소 관측 전에 이미 FAILED 로 save 되지 않아야 한다 — orchestrator 자신의
      // nodeExecutionRepository 는 이 분기에서 더 이상 직접 호출되지 않는다
      // (save 는 tryLockActiveExecutionAndSaveNodeExec, mocked driver, 안으로 이관).
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
    });

    it('대조: 취소가 아니면(tryLockActiveExecutionAndSaveNodeExec 가 true 반환) NODE_FAILED 를 정상 발행하고 markNodeCancelled 는 호출하지 않는다', async () => {
      const nodeExec = {
        id: 'ne-end-crit2-ok',
        nodeId: 'node-end-crit2',
        startedAt: new Date(),
      };

      await expect(callFinalizeFailed(nodeExec)).rejects.toThrow(
        'AI Agent turn failed',
      );

      expect(driver.tryLockActiveExecutionAndSaveNodeExec).toHaveBeenCalledWith(
        executionId,
        nodeExec,
        undefined,
      );
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
      const nodeFailedEmitted = mockEventEmitter.emitNode.mock.calls.some(
        (c) => c[2] === 'execution.node.failed',
      );
      expect(nodeFailedEmitted).toBe(true);
      expect(driver.markNodeCancelled).not.toHaveBeenCalled();
    });
  });

  // CLE-T-9WG82W — processAiResumeTurn 은 받은 opts 를 re-park · 종료 처리에 그대로
  // 넘긴다(옛 finalizeOpts 번역을 없앤 자리). 분기마다 넘기는 줄이 따로 있어 한
  // 분기만 끊겨도 그 경로의 짝 전이가 FAILED 행을 잡지 못한다.
  describe('processAiResumeTurn — 재진입 opts 전달', () => {
    const aiNode: Partial<Node> = {
      id: 'node-reentry-opts',
      workflowId,
      type: 'ai_agent',
      category: NodeCategory.AI,
      label: 'Agent',
      config: { mode: 'multi_turn' },
    };

    const runTurn = (payload: unknown) =>
      orchestrator.processAiResumeTurn(
        // 재진입 턴은 실행이 failed 인 채로 돈다.
        { id: executionId, status: ExecutionStatus.FAILED } as never,
        executionId,
        aiNode as Node,
        contextService.createContext(executionId, workflowId),
        {
          id: 'ne-reentry-opts',
          nodeId: 'node-reentry-opts',
          startedAt: new Date(),
        } as never,
        { messages: [], turnCount: 1 },
        payload,
        { allowRetryReentry: true },
      );

    it.each([
      ['형식이 깨진 payload', null],
      ['button_click', { type: 'button_click' }],
      ['알 수 없는 action', { type: 'unknown_action' }],
    ])('%s 로 re-park 할 때 opts 를 넘긴다', async (_label, payload) => {
      await runTurn(payload);

      expect(driver.updateExecutionStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: executionId }),
        ExecutionStatus.WAITING_FOR_INPUT,
        expect.objectContaining({ id: 'ne-reentry-opts' }),
        { allowRetryReentry: true },
        undefined,
      );
    });

    it('ai_end_conversation 으로 끝낼 때 opts 를 종료 처리에 넘긴다', async () => {
      handlerRegistry.register(
        'ai_agent',
        {
          validate: () => ({ valid: true, errors: [] }),
          execute: jest.fn(),
          processMultiTurnMessage: jest.fn(),
          endMultiTurnConversation: jest.fn(() => ({
            config: { mode: 'multi_turn' },
            output: {},
            meta: {},
            port: 'ended',
            status: 'ended',
          })),
        } as unknown as NodeHandler,
        // 실제 ai_agent 메타데이터와 같다. 오케스트레이터는 이 값을 읽지 않는다.
        { kind: 'standard' },
      );

      await runTurn({ type: 'ai_end_conversation' });

      // 실행이 failed 라 RUNNING 유지 분기가 아니라 else 짝 전이(RUNNING 재claim)로 간다.
      expect(driver.updateExecutionStatus).toHaveBeenCalledWith(
        expect.objectContaining({ id: executionId }),
        ExecutionStatus.RUNNING,
        expect.objectContaining({ id: 'ne-reentry-opts' }),
        { allowRetryReentry: true },
        undefined,
      );
    });
  });

  // CLE-NODE-SOP-CARRY 「첫 턴」 — 핸들러가 첫 진입의 재개 상태에 첫 턴의 입력을 실으면 대기에 들어가지 않고 재개 턴을 돌린다.
  // 엔진은 노드 유형을 가리지 않으므로 다른 유형의 가짜 핸들러로 확인한다.
  describe('waitForAiConversation — 첫 턴의 입력이 있을 때', () => {
    const node: Partial<Node> = {
      id: 'node-talk',
      workflowId,
      type: 'talk_step',
      category: NodeCategory.AI,
      label: '대화',
      config: {},
    };
    const MESSAGE = '주문을 취소해 주세요';

    /** 부른 순서. 실행 이벤트는 유형, 상태 전이는 새 상태로 적는다 */
    let steps: string[];
    let seen: Record<string, unknown>[];

    beforeEach(() => {
      steps = [];
      seen = [];
      driver.saveDurableResumeSnapshot.mockImplementation(() => {
        steps.push('대화 저장');
        return Promise.resolve();
      });
      driver.assertExecutionNotCancelled.mockImplementation(() => {
        steps.push('취소 확인');
        return Promise.resolve();
      });
      driver.updateExecutionStatus.mockImplementation((_e, status) => {
        steps.push(status);
        return Promise.resolve(true);
      });
      mockEventEmitter.emitExecution.mockImplementation(
        (_id: string, type: ExecutionEventType) => {
          steps.push(type);
          return Promise.resolve();
        },
      );
      mockNodeExecutionRepo.findOne.mockResolvedValue({
        id: 'ne-talk',
        nodeId: 'node-talk',
        status: NodeExecutionStatus.RUNNING,
        startedAt: new Date(),
      });
    });

    const register = (
      turn: () => unknown = () => ({
        config: {},
        output: { result: { message: '주문 번호를 알려 주세요.' } },
        meta: {},
        status: 'waiting_for_input',
        _resumeState: { messages: [], turnCount: 1 },
      }),
    ): void => {
      handlerRegistry.register(
        'talk_step',
        {
          validate: () => ({ valid: true, errors: [] }),
          execute: jest.fn(),
          processMultiTurnMessage: jest.fn(
            (message: string, state: Record<string, unknown>) => {
              steps.push(`턴: ${message}`);
              seen.push({ ...state });
              return Promise.resolve(turn());
            },
          ),
          endMultiTurnConversation: jest.fn(() => ({
            config: {},
            output: { result: { endReason: 'error' } },
            meta: {},
            port: 'error',
            status: 'ended',
          })),
        } as unknown as NodeHandler,
        { kind: 'standard' },
      );
    };

    /** 첫 진입이 돌려준 대기 출력을 캐시에 두고 대기 처리를 부른다 */
    const enter = async (
      first: FirstTurnInput | undefined,
      contextKey?: string,
      place: Record<string, unknown> = {},
    ) => {
      const context = contextService.createContext(
        executionId,
        workflowId,
        contextKey ? { contextKey } : undefined,
      );
      Object.assign(context, place);
      const resumeState: Record<string, unknown> = {
        messages: [],
        turnCount: 0,
        ...(first ? { [FIRST_TURN_INPUT_FIELD]: first } : {}),
      };
      const waiting = {
        config: {},
        output: { result: { message: '' } },
        meta: {},
        status: 'waiting_for_input',
        _resumeState: resumeState,
      };
      context.nodeOutputCache['node-talk'] = waiting;
      context.structuredOutputCache['node-talk'] = waiting as never;
      const result = await orchestrator.waitForAiConversation(
        { id: executionId, status: ExecutionStatus.RUNNING } as never,
        executionId,
        node as Node,
        context,
      );
      return { result, resumeState };
    };

    const CARRIED = {
      message: MESSAGE,
      resumeFields: { carriedOver: true, note: '더할 값' },
    };

    it('서브 워크플로우 안이면 같은 호출이 만든 대기 행만 찾는다', async () => {
      register();

      await enter(undefined, undefined, { parentNodeExecutionId: 'ne-call' });

      expect(mockNodeExecutionRepo.findOne).toHaveBeenCalledWith(
        latestRowInCall(executionId, 'node-talk', {
          parentNodeExecutionId: 'ne-call',
        }),
      );
    });

    it('대화를 먼저 저장하고 대기에 들어가지 않은 채 턴을 한 번 돌린 뒤 대기한다', async () => {
      register();

      const { result } = await enter(CARRIED);

      expect(result).toBe(PARK_RELEASED);
      expect(steps).toEqual([
        '대화 저장',
        '취소 확인',
        `턴: ${MESSAGE}`,
        ExecutionStatus.WAITING_FOR_INPUT,
        ExecutionEventType.AI_MESSAGE,
        ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
      ]);
    });

    it('더할 값은 재개 상태에 얹고 첫 턴의 입력은 지운다', async () => {
      register();

      const { resumeState } = await enter(CARRIED);

      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ carriedOver: true, note: '더할 값' });
      expect(seen[0]).not.toHaveProperty(FIRST_TURN_INPUT_FIELD);
      expect(resumeState).not.toHaveProperty(FIRST_TURN_INPUT_FIELD);
    });

    it('직전 출력 자리에 첫 진입의 대기 출력을 둔 재개 스냅샷을 턴보다 먼저 저장한다', async () => {
      register();

      await enter(CARRIED);

      expect(mockNodeExecutionRepo.update).toHaveBeenCalledTimes(1);
      const [, { outputData }] = mockNodeExecutionRepo.update.mock.calls[0] as [
        unknown,
        { outputData: Record<string, unknown> },
      ];
      expect(outputData).toMatchObject({
        status: 'resumed',
        output: {
          interaction: {
            type: 'message_received',
            data: { content: MESSAGE },
          },
        },
      });
      expect(outputData).not.toHaveProperty('_resumeState');
    });

    it('넘겨받은 메시지가 아니면 고객 메시지 신호를 보통 턴처럼 보낸다', async () => {
      register();

      await enter({ message: MESSAGE });

      expect(steps).toContain(ExecutionEventType.USER_MESSAGE);
    });

    it('턴이 포트로 끝나면 대기하지 않고 그래프를 이어 가게 한다', async () => {
      register(() => ({
        config: {},
        output: { result: { message: '취소했습니다.' } },
        meta: {},
        port: 'completed',
        status: 'ended',
      }));

      const { result } = await enter(CARRIED);

      expect(result).toBeUndefined();
      expect(steps).not.toContain(ExecutionStatus.WAITING_FOR_INPUT);
      expect(steps).not.toContain(
        ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
      );
    });

    it('턴이 실패하면 재개 턴처럼 노드를 실패로 마감하고 던진다', async () => {
      register(() => {
        throw new Error('모델 응답 없음');
      });

      await expect(enter(CARRIED)).rejects.toThrow('AI Agent turn failed');

      expect(steps).not.toContain(ExecutionStatus.WAITING_FOR_INPUT);
      const saved = driver.tryLockActiveExecutionAndSaveNodeExec.mock.calls;
      expect(saved).toHaveLength(1);
      expect(saved[0][1]).toMatchObject({ status: NodeExecutionStatus.FAILED });
    });

    it('턴에 들어가기 전에 취소됐으면 턴을 돌리지 않는다', async () => {
      register();
      driver.assertExecutionNotCancelled.mockRejectedValue(
        new ExecutionCancelledError(executionId),
      );

      await expect(enter(CARRIED)).rejects.toBeInstanceOf(
        ExecutionCancelledError,
      );

      expect(seen).toHaveLength(0);
      expect(driver.markNodeCancelled).toHaveBeenCalledTimes(1);
    });

    it('대화를 저장하지 못하면 턴을 돌리지 않는다', async () => {
      register();
      driver.saveDurableResumeSnapshot.mockRejectedValue(new Error('db down'));

      await expect(enter(CARRIED)).rejects.toThrow('db down');

      expect(seen).toHaveLength(0);
    });

    it('Background 본문에서는 첫 턴을 돌리지 않고 대기로 끝낸다', async () => {
      register();

      const { result, resumeState } = await enter(CARRIED, 'bg:exec-orch:run');

      expect(result).toBe(PARK_RELEASED);
      expect(seen).toHaveLength(0);
      expect(driver.saveDurableResumeSnapshot).not.toHaveBeenCalled();
      expect(resumeState).not.toHaveProperty(FIRST_TURN_INPUT_FIELD);
      expect(resumeState).not.toHaveProperty('carriedOver');
    });

    it.each([
      ['ForEach · Map', { itemContext: { item: 1, index: 0 } }],
      ['Loop', { loopContext: { index: 0, count: 1 } }],
      ['Parallel 분기', { parentParallelConcurrency: 2 }],
    ])(
      '%s 에서 부른 서브 워크플로우 안이면 첫 턴을 돌리지 않는다',
      async (_name, place) => {
        register();

        const { resumeState } = await enter(CARRIED, undefined, place);

        expect(seen).toHaveLength(0);
        expect(driver.saveDurableResumeSnapshot).not.toHaveBeenCalled();
        expect(resumeState).not.toHaveProperty('carriedOver');
      },
    );

    it('첫 턴의 입력이 없으면 지금처럼 대기에 들어간다', async () => {
      register();

      const { result } = await enter(undefined);

      expect(result).toBe(PARK_RELEASED);
      expect(seen).toHaveLength(0);
      expect(steps).toEqual([
        ExecutionStatus.WAITING_FOR_INPUT,
        ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
      ]);
    });
  });

  // CLE-SOP-EVAL-TRACE 「저장 시점」 · CLE-NODE-SOP-EXEC 「실시간 이벤트」 — 그 턴의 기록(SOP 추적)은 re-park ·
  // 노드 마감과 같은 트랜잭션에 쓰고, 응답 이벤트는 그 저장이 커밋된 뒤에 보낸다.
  describe('processAiResumeTurn — 턴 기록 저장 · 커밋 뒤 응답 이벤트', () => {
    const sopNode: Partial<Node> = {
      id: 'node-sop',
      workflowId,
      type: 'sop_agent',
      category: NodeCategory.AI,
      label: 'SOP',
      config: {},
    };
    const TRACE_ROW = { type: 'llm', turnIndex: 1 };

    const register = (handler: Record<string, unknown>): void => {
      handlerRegistry.register(
        'sop_agent',
        {
          validate: () => ({ valid: true, errors: [] }),
          execute: jest.fn(),
          processMultiTurnMessage: jest.fn(),
          endMultiTurnConversation: jest.fn(),
          ...handler,
        } as unknown as NodeHandler,
        // 등록 메타데이터는 sop_agent 컴포넌트와 같다(ai_conversation 은 런타임 출력으로 정한다).
        { kind: 'standard' },
      );
    };

    const waitingResult = (extra: Record<string, unknown> = {}) => ({
      config: {},
      output: { result: { message: '주문 번호를 알려 주세요.' } },
      meta: { model: 'judge-model', inputTokens: 30, outputTokens: 7 },
      status: 'waiting_for_input',
      _resumeState: { messages: [], turnCount: 1 },
      ...extra,
    });

    /** 출력 포트(`completed`)로 나가는 턴 결과 */
    const endedResult = (extra: Record<string, unknown> = {}) => ({
      config: {},
      output: { result: { message: '취소했습니다.' } },
      meta: {},
      port: 'completed',
      status: 'ended',
      ...extra,
    });

    /** 응답 이벤트(`execution.ai_message`) 발행만 던지게 한다. 다른 이벤트는 그대로 나간다. */
    const failAiMessageEmit = (): void => {
      mockEventEmitter.emitExecution.mockImplementation(
        (_id: string, type: ExecutionEventType) => {
          if (type === ExecutionEventType.AI_MESSAGE) {
            return Promise.reject(new Error('emit down'));
          }
          return Promise.resolve();
        },
      );
    };

    const run = (payload: unknown) =>
      orchestrator.processAiResumeTurn(
        { id: executionId, status: ExecutionStatus.RUNNING } as never,
        executionId,
        sopNode as Node,
        contextService.createContext(executionId, workflowId),
        { id: 'ne-sop', nodeId: 'node-sop', startedAt: new Date() } as never,
        { messages: [], turnCount: 0 },
        payload,
      );

    const aiMessageCalls = () =>
      mockEventEmitter.emitExecution.mock.calls.filter(
        (c) => c[1] === ExecutionEventType.AI_MESSAGE,
      );

    it('대기 턴은 기록을 re-park 짝 전이 트랜잭션에 넘기고, 체크포인트를 따로 먼저 저장하지 않는다', async () => {
      register({
        processMultiTurnMessage: jest
          .fn()
          .mockResolvedValue(waitingResult({ _sopTraceRows: [TRACE_ROW] })),
      });

      await run({ type: 'ai_message', message: '주문 취소' });

      const call = driver.updateExecutionStatus.mock.calls.find(
        (c) => c[1] === ExecutionStatus.WAITING_FOR_INPUT,
      )!;
      expect(call[2]).toEqual(expect.objectContaining({ id: 'ne-sop' }));
      expect(call[4]).toEqual(expect.any(Function));
      // 체크포인트는 짝 전이에서 기록과 함께 저장한다.
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
      // 기록은 넘긴 트랜잭션에서만 쓴다. 활성 트랜잭션이 아니면 넣지 않고 던진다.
      await expect(
        (call[4] as (m: unknown) => Promise<void>)({ queryRunner: null }),
      ).rejects.toThrow('트랜잭션 안에서만');
    });

    it('대기 턴의 응답 · 대기 이벤트는 re-park 가 커밋된 뒤에 보낸다', async () => {
      register({
        processMultiTurnMessage: jest
          .fn()
          .mockResolvedValue(waitingResult({ _sopTraceRows: [TRACE_ROW] })),
      });

      await run({ type: 'ai_message', message: '주문 취소' });

      const parkOrder = driver.updateExecutionStatus.mock
        .invocationCallOrder[0] as number;
      const emitted = mockEventEmitter.emitExecution.mock.calls.map((c, i) => [
        c[1],
        mockEventEmitter.emitExecution.mock.invocationCallOrder[i],
      ]) as Array<[string, number]>;
      const after = (type: string) =>
        emitted.filter(([t]) => t === type).map(([, order]) => order);
      expect(after(ExecutionEventType.AI_MESSAGE)).toHaveLength(1);
      expect(after(ExecutionEventType.AI_MESSAGE)[0]).toBeGreaterThan(
        parkOrder,
      );
      expect(
        after(ExecutionEventType.EXECUTION_WAITING_FOR_INPUT)[0],
      ).toBeGreaterThan(after(ExecutionEventType.AI_MESSAGE)[0]);
      // 고객 메시지 신호는 턴 처리 전에 나간다(이 변경과 무관한 기존 순서).
      expect(after(ExecutionEventType.USER_MESSAGE)[0]).toBeLessThan(parkOrder);
    });

    it('re-park 가 동시 Stop 에 막히면 응답 이벤트를 보내지 않는다', async () => {
      register({
        processMultiTurnMessage: jest
          .fn()
          .mockResolvedValue(waitingResult({ _sopTraceRows: [TRACE_ROW] })),
      });
      driver.updateExecutionStatus.mockResolvedValueOnce(false);

      await expect(
        run({ type: 'ai_message', message: '주문 취소' }),
      ).rejects.toBeInstanceOf(ExecutionCancelledError);
      expect(aiMessageCalls()).toHaveLength(0);
      expect(
        mockEventEmitter.emitExecution.mock.calls.some(
          (c) => c[1] === ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
        ),
      ).toBe(false);
    });

    it('대기 응답의 모델 · 누적 토큰은 출력 meta 를 먼저 쓴다', async () => {
      register({
        processMultiTurnMessage: jest.fn().mockResolvedValue(
          waitingResult({
            _resumeState: {
              messages: [],
              turnCount: 1,
              model: 'config-model',
              totalInputTokens: 1,
              totalOutputTokens: 1,
            },
          }),
        ),
      });

      await run({ type: 'ai_message', message: '주문 취소' });

      expect(aiMessageCalls()[0][2]).toMatchObject({
        metadata: { model: 'judge-model', inputTokens: 30, outputTokens: 7 },
      });
    });

    it('기록이 없는 대기 턴은 지금처럼 체크포인트를 먼저 저장하고 짝 전이에 쓰기를 넘기지 않는다', async () => {
      register({
        processMultiTurnMessage: jest
          .fn()
          .mockResolvedValue(waitingResult({ meta: {} })),
      });

      await run({ type: 'ai_message', message: '주문 취소' });

      expect(mockNodeExecutionRepo.save).toHaveBeenCalledTimes(1);
      const call = driver.updateExecutionStatus.mock.calls.find(
        (c) => c[1] === ExecutionStatus.WAITING_FOR_INPUT,
      )!;
      expect(call[4]).toBeUndefined();
    });

    it('포트로 나가는 턴은 기록을 노드 마감 트랜잭션에 넘기고 마지막 답은 커밋 뒤 · 노드 완료 앞에 보낸다', async () => {
      register({
        processMultiTurnMessage: jest.fn().mockResolvedValue(
          endedResult({
            meta: { model: 'judge-model', inputTokens: 30, outputTokens: 7 },
            _sopTraceRows: [TRACE_ROW, { type: 'node_end', turnIndex: 1 }],
          }),
        ),
      });

      await run({ type: 'ai_message', message: '주문 취소' });

      const lockCall =
        driver.tryLockActiveExecutionAndSaveNodeExec.mock.calls[0];
      expect(lockCall[3]).toEqual(expect.any(Function));
      const lockOrder = driver.tryLockActiveExecutionAndSaveNodeExec.mock
        .invocationCallOrder[0] as number;
      const aiOrder = mockEventEmitter.emitExecution.mock.invocationCallOrder[
        mockEventEmitter.emitExecution.mock.calls.findIndex(
          (c) => c[1] === ExecutionEventType.AI_MESSAGE,
        )
      ] as number;
      const completedOrder = mockEventEmitter.emitNode.mock.invocationCallOrder[
        mockEventEmitter.emitNode.mock.calls.findIndex(
          (c) => c[2] === 'execution.node.completed',
        )
      ] as number;
      expect(aiOrder).toBeGreaterThan(lockOrder);
      expect(aiOrder).toBeLessThan(completedOrder);
    });

    it('포트로 나가는 턴의 마감이 동시 Stop 에 막히면 마지막 답을 보내지 않는다', async () => {
      register({
        processMultiTurnMessage: jest
          .fn()
          .mockResolvedValue(endedResult({ _sopTraceRows: [TRACE_ROW] })),
      });
      driver.tryLockActiveExecutionAndSaveNodeExec.mockResolvedValueOnce(false);

      await expect(
        run({ type: 'ai_message', message: '주문 취소' }),
      ).rejects.toBeInstanceOf(ExecutionCancelledError);
      expect(aiMessageCalls()).toHaveLength(0);
    });

    it('re-park 쓰기가 reject 되면 응답 이벤트를 보내지 않는다', async () => {
      register({
        processMultiTurnMessage: jest
          .fn()
          .mockResolvedValue(waitingResult({ _sopTraceRows: [TRACE_ROW] })),
      });
      driver.updateExecutionStatus.mockRejectedValueOnce(new Error('db down'));

      await expect(
        run({ type: 'ai_message', message: '주문 취소' }),
      ).rejects.toThrow('db down');
      expect(aiMessageCalls()).toHaveLength(0);
    });

    it('포트로 나가는 턴의 마감 쓰기가 reject 되면 마지막 답을 보내지 않는다', async () => {
      register({
        processMultiTurnMessage: jest
          .fn()
          .mockResolvedValue(endedResult({ _sopTraceRows: [TRACE_ROW] })),
      });
      driver.tryLockActiveExecutionAndSaveNodeExec.mockRejectedValueOnce(
        new Error('db down'),
      );

      await expect(
        run({ type: 'ai_message', message: '주문 취소' }),
      ).rejects.toThrow('db down');
      expect(aiMessageCalls()).toHaveLength(0);
    });

    it('커밋 뒤 응답 이벤트 발행이 던져도 re-park 된 턴은 호출부 오류가 되지 않는다', async () => {
      register({
        processMultiTurnMessage: jest
          .fn()
          .mockResolvedValue(waitingResult({ _sopTraceRows: [TRACE_ROW] })),
      });
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      failAiMessageEmit();

      await expect(
        run({ type: 'ai_message', message: '주문 취소' }),
      ).resolves.toBeDefined();
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('afterCommit failed'),
        expect.any(String),
      );
    });

    it('커밋 뒤 마지막 답 발행이 던져도 노드 완료 이벤트는 그대로 나간다', async () => {
      register({
        processMultiTurnMessage: jest
          .fn()
          .mockResolvedValue(endedResult({ _sopTraceRows: [TRACE_ROW] })),
      });
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      failAiMessageEmit();

      await run({ type: 'ai_message', message: '주문 취소' });

      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('afterCommit failed'),
        expect.any(String),
      );
      expect(
        mockEventEmitter.emitNode.mock.calls.some(
          (c) => c[2] === 'execution.node.completed',
        ),
      ).toBe(true);
      expect(
        mockEventEmitter.emitExecution.mock.calls.some(
          (c) => c[1] === ExecutionEventType.EXECUTION_RESUMED,
        ),
      ).toBe(true);
    });

    it('노드 실행 행이 없으면 기록을 버리고 경고를 남기며 쓰기를 넘기지 않는다', async () => {
      register({
        processMultiTurnMessage: jest
          .fn()
          .mockResolvedValue(waitingResult({ _sopTraceRows: [TRACE_ROW] })),
      });
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      await orchestrator.processAiResumeTurn(
        { id: executionId, status: ExecutionStatus.RUNNING } as never,
        executionId,
        sopNode as Node,
        contextService.createContext(executionId, workflowId),
        null,
        { messages: [], turnCount: 0 },
        { type: 'ai_message', message: '주문 취소' },
      );

      const call = driver.updateExecutionStatus.mock.calls.find(
        (c) => c[1] === ExecutionStatus.WAITING_FOR_INPUT,
      )!;
      expect(call[4]).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('AI turn record dropped'),
      );
    });

    it('노드 실행 행이 없는 노드 마감도 기록을 버리고 경고를 남긴다', async () => {
      register({
        processMultiTurnMessage: jest
          .fn()
          .mockResolvedValue(endedResult({ _sopTraceRows: [TRACE_ROW] })),
      });
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      await orchestrator.processAiResumeTurn(
        { id: executionId, status: ExecutionStatus.RUNNING } as never,
        executionId,
        sopNode as Node,
        contextService.createContext(executionId, workflowId),
        null,
        { messages: [], turnCount: 0 },
        { type: 'ai_message', message: '주문 취소' },
      );

      expect(
        driver.tryLockActiveExecutionAndSaveNodeExec.mock.calls[0][3],
      ).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('AI turn record dropped'),
      );
    });

    it('준비된 에러 출력 없이 던진 턴 에러는 기록이 없으면 승인 요청 닫기만 넘기고 응답 이벤트는 보내지 않는다', async () => {
      register({
        processMultiTurnMessage: jest
          .fn()
          .mockRejectedValue(new Error('LLM 429')),
        endMultiTurnConversation: jest.fn(() => ({
          config: {},
          output: { result: { message: '오류가 발생했습니다.' } },
          meta: {},
          port: 'error',
          status: 'ended',
        })),
      });

      await expect(
        run({ type: 'ai_message', message: '주문 취소' }),
      ).rejects.toThrow('AI Agent turn failed');

      const failedLocks =
        driver.tryLockActiveExecutionAndSaveNodeExec.mock.calls;
      expect(failedLocks.length).toBeGreaterThan(0);
      // SOP 노드는 기록 없이 끝나도 남은 승인 요청을 닫는다. 닫는 내용은 sop-approval spec 이 본다.
      for (const c of failedLocks) expect(c[3]).toEqual(expect.any(Function));
      expect(aiMessageCalls()).toHaveLength(0);
    });

    describe('재개 턴 에러 (CLE-EXEC-STATE-TURNFAIL)', () => {
      const GUIDANCE =
        '요청이 많아 답하지 못했습니다. 잠시 뒤 다시 보내 주세요.';
      const ERROR_MESSAGE = 'SOP turn failed: LLM call failed (rate_limit).';

      /** 핸들러가 미리 만든 에러 출력. 고정 안내 · 그 턴의 기록 · 재시도 상태를 싣는다. */
      const preparedOutput = (extra: Record<string, unknown> = {}) => ({
        config: {},
        output: {
          result: {
            message: GUIDANCE,
            turnCount: 1,
            messages: [
              { role: 'user', content: '환불도 해 주세요' },
              { role: 'assistant', content: GUIDANCE },
            ],
          },
          error: {
            code: 'LLM_RATE_LIMIT',
            message: ERROR_MESSAGE,
            details: { llmErrorClass: 'rate_limit', retryable: true },
          },
        },
        meta: {
          model: 'judge-model',
          inputTokens: 11,
          outputTokens: 0,
          turnDebug: [],
        },
        port: 'error',
        status: 'ended',
        _sopTraceRows: [
          { type: 'error', turnIndex: 2 },
          { type: 'node_end', turnIndex: 2 },
        ],
        _retryState: {
          lastUserMessage: '환불도 해 주세요',
          lastUserMessageSource: 'ai_message',
        },
        ...extra,
      });

      const turnError = (hasReply: boolean, extra?: Record<string, unknown>) =>
        attachTurnErrorOutput(
          Object.assign(new Error(ERROR_MESSAGE), {
            code: 'LLM_RATE_LIMIT',
            details: { llmErrorClass: 'rate_limit' },
          }),
          { output: preparedOutput(extra), hasReply },
        );

      const runWith = (nodeExec: Record<string, unknown>, payload: unknown) =>
        orchestrator.processAiResumeTurn(
          { id: executionId, status: ExecutionStatus.RUNNING } as never,
          executionId,
          sopNode as Node,
          contextService.createContext(executionId, workflowId, {
            recursionDepth: 2,
          }),
          nodeExec as never,
          { messages: [], turnCount: 1 },
          payload,
        );

      const nodeFailedCalls = () =>
        mockEventEmitter.emitNode.mock.calls.filter(
          (c) => c[2] === 'execution.node.failed',
        );

      it('핸들러가 준비한 에러 출력으로 실패 마감하고 기록을 같은 트랜잭션에 넘긴다', async () => {
        const endConversation = jest.fn();
        register({
          processMultiTurnMessage: jest.fn().mockRejectedValue(turnError(true)),
          endMultiTurnConversation: endConversation,
        });
        const nodeExec = {
          id: 'ne-sop',
          nodeId: 'node-sop',
          startedAt: new Date(),
        } as Record<string, unknown>;

        await expect(
          runWith(nodeExec, {
            type: 'ai_message',
            message: '환불도 해 주세요',
          }),
        ).rejects.toThrow(ERROR_MESSAGE);

        expect(endConversation).not.toHaveBeenCalled();
        const lockCall =
          driver.tryLockActiveExecutionAndSaveNodeExec.mock.calls[0];
        expect(lockCall[3]).toEqual(expect.any(Function));
        // 기록은 넘긴 트랜잭션에서만 쓴다.
        await expect(
          (lockCall[3] as (m: unknown) => Promise<void>)({ queryRunner: null }),
        ).rejects.toThrow('트랜잭션 안에서만');
        expect(nodeExec.status).toBe(NodeExecutionStatus.FAILED);
        expect(nodeExec.error).toEqual({ message: ERROR_MESSAGE });
        const stored = nodeExec.outputData as Record<string, unknown>;
        expect(stored.port).toBe('error');
        expect(stored._resumeState).toBeUndefined();
        // 다시 돌릴 상태는 노드 실행 출력에 남는다(보존 예외). 몇 단계 안쪽에서 돌았는지도 함께 적는다.
        expect(stored._retryState).toEqual({
          lastUserMessage: '환불도 해 주세요',
          lastUserMessageSource: 'ai_message',
          callDepth: 2,
        });
        // 저장 행은 출력에 남기지 않는다.
        expect(stored._sopTraceRows).toBeUndefined();
      });

      it('응답을 실은 턴 에러는 커밋 뒤 · 노드 실패 이벤트 앞에 고정 안내를 응답 이벤트로 보낸다', async () => {
        register({
          processMultiTurnMessage: jest.fn().mockRejectedValue(turnError(true)),
        });

        await expect(
          run({ type: 'ai_message', message: '환불도 해 주세요' }),
        ).rejects.toThrow(ERROR_MESSAGE);

        expect(aiMessageCalls()).toHaveLength(1);
        expect(aiMessageCalls()[0][2]).toMatchObject({
          nodeExecutionId: 'ne-sop',
          nodeId: 'node-sop',
          message: GUIDANCE,
          turnCount: 1,
          metadata: {
            model: 'judge-model',
            inputTokens: 11,
            outputTokens: 0,
          },
        });
        expect(nodeFailedCalls()).toHaveLength(1);
        const lockOrder = driver.tryLockActiveExecutionAndSaveNodeExec.mock
          .invocationCallOrder[0] as number;
        const aiOrder = mockEventEmitter.emitExecution.mock.invocationCallOrder[
          mockEventEmitter.emitExecution.mock.calls.findIndex(
            (c) => c[1] === ExecutionEventType.AI_MESSAGE,
          )
        ] as number;
        const failedOrder = mockEventEmitter.emitNode.mock.invocationCallOrder[
          mockEventEmitter.emitNode.mock.calls.findIndex(
            (c) => c[2] === 'execution.node.failed',
          )
        ] as number;
        expect(aiOrder).toBeGreaterThan(lockOrder);
        expect(aiOrder).toBeLessThan(failedOrder);
      });

      it('응답이 없는 턴 에러(runner 예외)는 기록만 넘기고 응답 이벤트를 보내지 않는다', async () => {
        register({
          processMultiTurnMessage: jest
            .fn()
            .mockRejectedValue(turnError(false)),
        });

        await expect(
          run({ type: 'ai_message', message: '환불도 해 주세요' }),
        ).rejects.toThrow(ERROR_MESSAGE);

        expect(
          driver.tryLockActiveExecutionAndSaveNodeExec.mock.calls[0][3],
        ).toEqual(expect.any(Function));
        expect(aiMessageCalls()).toHaveLength(0);
        expect(nodeFailedCalls()).toHaveLength(1);
      });

      it('실패 마감이 동시 중지에 막히면 응답 이벤트와 노드 실패 이벤트를 보내지 않는다', async () => {
        register({
          processMultiTurnMessage: jest.fn().mockRejectedValue(turnError(true)),
        });
        driver.tryLockActiveExecutionAndSaveNodeExec.mockResolvedValueOnce(
          false,
        );

        await expect(
          run({ type: 'ai_message', message: '환불도 해 주세요' }),
        ).rejects.toBeInstanceOf(ExecutionCancelledError);
        expect(aiMessageCalls()).toHaveLength(0);
        expect(nodeFailedCalls()).toHaveLength(0);
        expect(driver.markNodeCancelled).toHaveBeenCalled();
      });

      it('응답 이벤트 발행이 던져도 노드 실패 이벤트를 보내고 턴 에러로 끝난다', async () => {
        register({
          processMultiTurnMessage: jest.fn().mockRejectedValue(turnError(true)),
        });
        const errorSpy = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        failAiMessageEmit();

        // 던져진 에러는 응답 이벤트 발행 실패('emit down')가 아니라 원래 턴 에러여야 한다.
        const thrown = await run({
          type: 'ai_message',
          message: '환불도 해 주세요',
        }).catch((err: unknown) => err);
        expect(thrown).toBeInstanceOf(Error);
        expect((thrown as Error).message).toBe(ERROR_MESSAGE);
        expect((thrown as Error).message).not.toContain('emit down');
        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringContaining('afterCommit failed'),
          expect.any(String),
        );
        expect(nodeFailedCalls()).toHaveLength(1);
      });

      it('준비된 출력 없이 던지면 엔진이 실패한 입력과 함께 대화 종료로 에러 출력을 만들고 그 기록을 넘긴다', async () => {
        const endConversation = jest.fn(() =>
          preparedOutput({ _retryState: undefined }),
        );
        register({
          processMultiTurnMessage: jest
            .fn()
            .mockRejectedValue(new Error('check failed')),
          endMultiTurnConversation: endConversation,
        });

        await expect(
          run({ type: 'form_submitted', formData: { decision: 'confirm' } }),
        ).rejects.toThrow(ERROR_MESSAGE);

        expect(endConversation).toHaveBeenCalledWith(
          expect.anything(),
          'error',
          expect.objectContaining({ message: 'check failed' }),
          JSON.stringify({ decision: 'confirm' }),
          'form_submitted',
        );
        expect(
          driver.tryLockActiveExecutionAndSaveNodeExec.mock.calls[0][3],
        ).toEqual(expect.any(Function));
        // 준비된 출력이 아니면 응답이 있는지 알 수 없다. 응답 이벤트를 보내지 않는다.
        expect(aiMessageCalls()).toHaveLength(0);
      });

      describe('멀티턴 LLM 429 의 Retry-After', () => {
        const TTL = 'AI_RETRY_STATE_TTL_MINUTES';
        const savedTtl = process.env[TTL];

        beforeEach(() => {
          delete process.env[TTL];
        });

        afterEach(() => {
          if (savedTtl === undefined) delete process.env[TTL];
          else process.env[TTL] = savedTtl;
        });

        // CLE-NODE-AGENT-ERROR 「대기 시간 상한은 다시 시도할 수 있는 경로에만 둔다」: 멀티턴은 `_retryState` 를 만들므로
        // 만료 시한(기본 60분) 이상을 빼고 넘긴다.
        it.each([
          ['0', { retryable: true }],
          ['3599', { retryable: true, retryAfterSec: 3599 }],
          ['3600', { retryable: true }],
        ])('%s → details %j', async (header, details) => {
          const endConversation = jest.fn(() =>
            preparedOutput({ _retryState: undefined }),
          );
          register({
            processMultiTurnMessage: jest.fn().mockRejectedValue(
              Object.assign(new Error('429 Too Many Requests'), {
                headers: { 'retry-after': header },
              }),
            ),
            endMultiTurnConversation: endConversation,
          });

          await expect(
            run({ type: 'ai_message', message: '주문 취소' }),
          ).rejects.toThrow(ERROR_MESSAGE);

          expect(endConversation).toHaveBeenCalledWith(
            expect.anything(),
            'error',
            expect.objectContaining({ code: 'LLM_RATE_LIMIT', details }),
            '주문 취소',
            'ai_message',
          );
        });
      });
    });

    it('대화 종료 명령의 node_end 기록을 노드 마감 트랜잭션에 넘긴다', async () => {
      register({
        endMultiTurnConversation: jest.fn(() => ({
          config: {},
          output: {},
          meta: {},
          port: 'user_ended',
          status: 'ended',
          _sopTraceRows: [{ type: 'node_end', turnIndex: 2 }],
        })),
      });

      await run({ type: 'ai_end_conversation' });

      expect(
        driver.tryLockActiveExecutionAndSaveNodeExec.mock.calls[0][3],
      ).toEqual(expect.any(Function));
    });

    /**
     * 커밋된 턴의 추적 묶음 발행(CLE-SOP-EVAL-TRACE 「실시간 전달」). 드라이버 mock 은 기본으로 넘긴 쓰기를 돌리지 않으므로
     * 여기서는 상태 전이가 쓰기를 활성 트랜잭션으로 돌린 것처럼 흉내 낸다.
     */
    describe('커밋 뒤 execution.sop_trace 발행', () => {
      const FULL_ROW = {
        workspaceId: 'ws-1',
        workflowId,
        executionId,
        nodeExecutionId: 'ne-sop',
        nodeId: 'node-sop',
        sessionId: 'session-1',
        turnIndex: 1,
        caseId: 'c1',
        bookId: 'book-1',
        bookVersion: 2,
        type: 'reply',
        data: { text: '주문 번호를 알려 주세요.' },
        at: new Date('2026-12-11T00:00:00.000Z'),
      };

      /** 넘긴 쓰기를 활성 트랜잭션으로 돌린다. nextval 은 41 부터 매긴다. */
      const runWrite = async (write: unknown): Promise<void> => {
        if (typeof write !== 'function') return;
        let next = 41;
        await (write as (m: unknown) => Promise<void>)({
          queryRunner: { isTransactionActive: true },
          query: jest.fn((sql: string, params?: unknown[]) =>
            Promise.resolve(
              sql.includes('nextval')
                ? Array.from({ length: Number(params?.[0] ?? 0) }, () => ({
                    id: String(next++),
                  }))
                : [],
            ),
          ),
        });
      };

      const commitReparkWrites = (): void => {
        driver.updateExecutionStatus.mockImplementation(
          async (...args: unknown[]) => {
            await runWrite(args[4]);
            return true;
          },
        );
      };
      const commitFinalizeWrites = (): void => {
        driver.tryLockActiveExecutionAndSaveNodeExec.mockImplementation(
          async (...args: unknown[]) => {
            await runWrite(args[3]);
            return true;
          },
        );
      };

      const orderOf = (mock: jest.Mock, pick: (c: unknown[]) => boolean) => {
        const index = mock.mock.calls.findIndex(pick);
        return index < 0
          ? -1
          : (mock.mock.invocationCallOrder[index] as number);
      };
      const traceOrder = () =>
        orderOf(mockEventEmitter.emitSopTrace, () => true);
      const execOrder = (type: string) =>
        orderOf(mockEventEmitter.emitExecution, (c) => c[1] === type);
      const nodeCompletedOrder = () =>
        orderOf(
          mockEventEmitter.emitNode,
          (c) => c[2] === 'execution.node.completed',
        );

      it('대기 턴은 커밋 뒤 응답 → 추적 → 입력 대기 순서로 보내고 넣을 때 매긴 id 를 싣는다', async () => {
        register({
          processMultiTurnMessage: jest.fn().mockResolvedValue(
            waitingResult({
              _sopTraceRows: [
                FULL_ROW,
                { ...FULL_ROW, type: 'acquire', data: { field: 'orderNo' } },
              ],
            }),
          ),
        });
        commitReparkWrites();

        await run({ type: 'ai_message', message: '주문 취소' });

        expect(mockEventEmitter.emitSopTrace).toHaveBeenCalledTimes(1);
        expect(mockEventEmitter.emitSopTrace).toHaveBeenCalledWith(
          executionId,
          {
            nodeId: 'node-sop',
            nodeExecutionId: 'ne-sop',
            sessionId: 'session-1',
            events: [
              expect.objectContaining({ id: 41, type: 'reply', caseId: 'c1' }),
              expect.objectContaining({
                id: 42,
                type: 'acquire',
                at: '2026-12-11T00:00:00.000Z',
                data: { field: 'orderNo' },
              }),
            ],
          },
        );
        const parkOrder = driver.updateExecutionStatus.mock
          .invocationCallOrder[0] as number;
        expect(traceOrder()).toBeGreaterThan(parkOrder);
        expect(traceOrder()).toBeGreaterThan(
          execOrder(ExecutionEventType.AI_MESSAGE),
        );
        expect(traceOrder()).toBeLessThan(
          execOrder(ExecutionEventType.EXECUTION_WAITING_FOR_INPUT),
        );
      });

      it('포트로 나가는 턴은 커밋 뒤 마지막 답 → 추적(node_end 포함) → 노드 완료 순서로 보낸다', async () => {
        register({
          processMultiTurnMessage: jest.fn().mockResolvedValue(
            endedResult({
              _sopTraceRows: [
                FULL_ROW,
                { ...FULL_ROW, type: 'node_end', caseId: null, data: {} },
              ],
            }),
          ),
        });
        commitFinalizeWrites();

        await run({ type: 'ai_message', message: '주문 취소' });

        expect(mockEventEmitter.emitSopTrace).toHaveBeenCalledTimes(1);
        const payload = mockEventEmitter.emitSopTrace.mock.calls[0][1] as {
          events: Array<{ id: number; type: string }>;
        };
        expect(payload.events.map((e) => [e.id, e.type])).toEqual([
          [41, 'reply'],
          [42, 'node_end'],
        ]);
        expect(traceOrder()).toBeGreaterThan(
          execOrder(ExecutionEventType.AI_MESSAGE),
        );
        expect(traceOrder()).toBeLessThan(nodeCompletedOrder());
      });

      it('대화 종료 명령은 커밋 뒤 node_end 묶음을 노드 완료 앞에 보낸다', async () => {
        register({
          endMultiTurnConversation: jest.fn(() => ({
            config: {},
            output: {},
            meta: {},
            port: 'user_ended',
            status: 'ended',
            _sopTraceRows: [
              { ...FULL_ROW, type: 'node_end', caseId: null, data: {} },
            ],
          })),
        });
        commitFinalizeWrites();

        await run({ type: 'ai_end_conversation' });

        expect(mockEventEmitter.emitSopTrace).toHaveBeenCalledTimes(1);
        expect(
          (
            mockEventEmitter.emitSopTrace.mock.calls[0][1] as {
              events: Array<{ type: string }>;
            }
          ).events.map((e) => e.type),
        ).toEqual(['node_end']);
        expect(traceOrder()).toBeLessThan(nodeCompletedOrder());
      });

      describe('재개 턴 에러의 실패 마감 (CLE-EXEC-STATE-TURNFAIL 「보내는 이벤트」)', () => {
        const ERROR_MESSAGE = 'SOP turn failed: LLM call failed (rate_limit).';
        const nodeFailedOrder = () =>
          orderOf(
            mockEventEmitter.emitNode,
            (c) => c[2] === 'execution.node.failed',
          );
        const turnErrorWithTrace = (hasReply: boolean, withTrace = true) =>
          attachTurnErrorOutput(
            Object.assign(new Error(ERROR_MESSAGE), { code: 'LLM_RATE_LIMIT' }),
            {
              output: {
                config: {},
                output: {
                  result: {
                    message: '잠시 뒤 다시 보내 주세요.',
                    turnCount: 1,
                    messages: [],
                  },
                  error: { code: 'LLM_RATE_LIMIT', message: ERROR_MESSAGE },
                },
                meta: {},
                port: 'error',
                status: 'ended',
                ...(withTrace && {
                  _sopTraceRows: [
                    {
                      ...FULL_ROW,
                      type: 'error',
                      data: { code: 'LLM_RATE_LIMIT' },
                    },
                    { ...FULL_ROW, type: 'node_end', caseId: null, data: {} },
                  ],
                }),
              },
              hasReply,
            },
          );

        it('응답을 실은 턴 에러는 커밋 뒤 응답 → 추적(error · node_end) → 노드 실패 순서로 보낸다', async () => {
          register({
            processMultiTurnMessage: jest
              .fn()
              .mockRejectedValue(turnErrorWithTrace(true)),
          });
          commitFinalizeWrites();

          await expect(
            run({ type: 'ai_message', message: '주문 취소' }),
          ).rejects.toThrow(ERROR_MESSAGE);

          expect(mockEventEmitter.emitSopTrace).toHaveBeenCalledTimes(1);
          const payload = mockEventEmitter.emitSopTrace.mock.calls[0][1] as {
            nodeExecutionId: string;
            events: Array<{ id: number; type: string }>;
          };
          expect(payload.nodeExecutionId).toBe('ne-sop');
          // id 41 · 42 는 마감 잠금 트랜잭션 안의 쓰기(runWrite)가 넣고 돌려준 값이다. 같은 트랜잭션에서 저장하지 않았으면
          // 추적을 보내지 않는다.
          expect(payload.events.map((e) => [e.id, e.type])).toEqual([
            [41, 'error'],
            [42, 'node_end'],
          ]);
          const lockOrder = driver.tryLockActiveExecutionAndSaveNodeExec.mock
            .invocationCallOrder[0] as number;
          expect(execOrder(ExecutionEventType.AI_MESSAGE)).toBeGreaterThan(
            lockOrder,
          );
          expect(traceOrder()).toBeGreaterThan(
            execOrder(ExecutionEventType.AI_MESSAGE),
          );
          expect(traceOrder()).toBeLessThan(nodeFailedOrder());
        });

        it('응답이 없는 턴 에러도 저장한 추적은 노드 실패 앞에 보낸다', async () => {
          register({
            processMultiTurnMessage: jest
              .fn()
              .mockRejectedValue(turnErrorWithTrace(false)),
          });
          commitFinalizeWrites();

          await expect(
            run({ type: 'ai_message', message: '주문 취소' }),
          ).rejects.toThrow(ERROR_MESSAGE);

          expect(aiMessageCalls()).toHaveLength(0);
          expect(mockEventEmitter.emitSopTrace).toHaveBeenCalledTimes(1);
          expect(traceOrder()).toBeLessThan(nodeFailedOrder());
        });

        it('실패 마감이 동시 중지에 막히면 추적을 보내지 않는다', async () => {
          register({
            processMultiTurnMessage: jest
              .fn()
              .mockRejectedValue(turnErrorWithTrace(true)),
          });
          driver.tryLockActiveExecutionAndSaveNodeExec.mockResolvedValueOnce(
            false,
          );

          await expect(
            run({ type: 'ai_message', message: '주문 취소' }),
          ).rejects.toBeInstanceOf(ExecutionCancelledError);
          expect(aiMessageCalls()).toHaveLength(0);
          expect(mockEventEmitter.emitSopTrace).not.toHaveBeenCalled();
          expect(nodeFailedOrder()).toBe(-1);
        });

        it('추적 기록이 없는 턴 에러는 응답만 보내고 노드 실패로 마감한다', async () => {
          register({
            processMultiTurnMessage: jest
              .fn()
              .mockRejectedValue(turnErrorWithTrace(true, false)),
          });
          commitFinalizeWrites();

          await expect(
            run({ type: 'ai_message', message: '주문 취소' }),
          ).rejects.toThrow(ERROR_MESSAGE);

          expect(mockEventEmitter.emitSopTrace).not.toHaveBeenCalled();
          expect(aiMessageCalls()).toHaveLength(1);
          expect(execOrder(ExecutionEventType.AI_MESSAGE)).toBeLessThan(
            nodeFailedOrder(),
          );
        });

        it('응답도 추적 기록도 없는 턴 에러는 아무것도 덧붙이지 않고 노드 실패로 마감한다', async () => {
          register({
            processMultiTurnMessage: jest
              .fn()
              .mockRejectedValue(turnErrorWithTrace(false, false)),
          });
          commitFinalizeWrites();

          await expect(
            run({ type: 'ai_message', message: '주문 취소' }),
          ).rejects.toThrow(ERROR_MESSAGE);

          expect(aiMessageCalls()).toHaveLength(0);
          expect(mockEventEmitter.emitSopTrace).not.toHaveBeenCalled();
          expect(nodeFailedOrder()).toBeGreaterThan(0);
        });
      });

      it('쓰기가 돌지 않았으면(기록 없는 턴) 보내지 않는다', async () => {
        register({
          processMultiTurnMessage: jest
            .fn()
            .mockResolvedValue(waitingResult({ meta: {} })),
        });
        commitReparkWrites();

        await run({ type: 'ai_message', message: '주문 취소' });

        expect(mockEventEmitter.emitSopTrace).not.toHaveBeenCalled();
        // 대조: 응답 이벤트는 나갔다. 발행 경로 자체가 막혀서 통과하는 테스트가 아니다.
        expect(aiMessageCalls()).toHaveLength(1);
      });

      it('re-park 가 동시 Stop 에 막히면 보내지 않는다', async () => {
        register({
          processMultiTurnMessage: jest
            .fn()
            .mockResolvedValue(waitingResult({ _sopTraceRows: [FULL_ROW] })),
        });
        driver.updateExecutionStatus.mockResolvedValueOnce(false);

        await expect(
          run({ type: 'ai_message', message: '주문 취소' }),
        ).rejects.toBeInstanceOf(ExecutionCancelledError);
        expect(mockEventEmitter.emitSopTrace).not.toHaveBeenCalled();
      });

      it('노드 마감 쓰기가 reject 되면 보내지 않는다', async () => {
        register({
          processMultiTurnMessage: jest
            .fn()
            .mockResolvedValue(endedResult({ _sopTraceRows: [FULL_ROW] })),
        });
        driver.tryLockActiveExecutionAndSaveNodeExec.mockRejectedValueOnce(
          new Error('db down'),
        );

        await expect(
          run({ type: 'ai_message', message: '주문 취소' }),
        ).rejects.toThrow('db down');
        expect(mockEventEmitter.emitSopTrace).not.toHaveBeenCalled();
      });

      it('응답 발행이 던져도 커밋된 추적은 보내고 입력 대기 이벤트는 그대로다', async () => {
        register({
          processMultiTurnMessage: jest
            .fn()
            .mockResolvedValue(waitingResult({ _sopTraceRows: [FULL_ROW] })),
        });
        commitReparkWrites();
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        failAiMessageEmit();

        await expect(
          run({ type: 'ai_message', message: '주문 취소' }),
        ).resolves.toBeDefined();
        expect(mockEventEmitter.emitSopTrace).toHaveBeenCalledTimes(1);
      });

      it('추적 발행이 던져도 턴은 오류가 되지 않고 다음 이벤트는 그대로 나간다', async () => {
        register({
          processMultiTurnMessage: jest
            .fn()
            .mockResolvedValue(endedResult({ _sopTraceRows: [FULL_ROW] })),
        });
        commitFinalizeWrites();
        const errorSpy = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        mockEventEmitter.emitSopTrace.mockImplementation(() => {
          throw new Error('socket down');
        });

        await run({ type: 'ai_message', message: '주문 취소' });

        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringContaining('execution.sop_trace emit failed'),
          expect.any(String),
        );
        expect(nodeCompletedOrder()).toBeGreaterThan(0);
        expect(execOrder(ExecutionEventType.EXECUTION_RESUMED)).toBeGreaterThan(
          0,
        );
      });

      // CLE-SOP-EVAL 「제품 지표」 1단계 기준, REQ-SOPEVAL-027 — 커밋된 묶음의 위반을 error 로그로 남긴다.
      describe('1단계 위반 로그', () => {
        const violationLogs = (spy: jest.SpyInstance): string[] =>
          spy.mock.calls
            .map((c) => String(c[0]))
            .filter((line) => line.startsWith('SOP stage-1 violation'));
        const unverifiedTurnStart = {
          ...FULL_ROW,
          type: 'turn_start',
          caseId: null,
          data: {
            input: { kind: 'message', text: '주문 취소' },
            identity: { verified: false, userId: 'member-secret-1' },
            principal: 'member-secret-1',
          },
        };
        const unconfirmedCancel = {
          ...FULL_ROW,
          type: 'tool_call',
          data: {
            callId: 'call-1',
            contractId: 'order.cancel',
            effect: 'update',
            args: { orderNo: { value: 'ORD-SECRET-9', source: 'user-stated' } },
            ok: true,
            attempt: 1,
            durationMs: 30,
            dryRun: false,
            replayed: false,
          },
        };

        it('커밋된 묶음의 위반마다 종류 · 실행 · 노드 실행 · 이벤트 id 를 error 로그로 남기고 묶음은 그대로 보낸다', async () => {
          register({
            processMultiTurnMessage: jest.fn().mockResolvedValue(
              waitingResult({
                _sopTraceRows: [unverifiedTurnStart, unconfirmedCancel],
              }),
            ),
          });
          commitReparkWrites();
          const errorSpy = jest
            .spyOn(Logger.prototype, 'error')
            .mockImplementation(() => undefined);

          await run({ type: 'ai_message', message: '주문 취소' });

          expect(violationLogs(errorSpy)).toEqual([
            `SOP stage-1 violation kind=unverified_principal executionId=${executionId} nodeExecutionId=ne-sop eventId=41`,
            `SOP stage-1 violation kind=unconfirmed_state_change executionId=${executionId} nodeExecutionId=ne-sop eventId=42`,
          ]);
          const logged = JSON.stringify(errorSpy.mock.calls);
          expect(logged).not.toContain('member-secret-1');
          expect(logged).not.toContain('ORD-SECRET-9');
          expect(mockEventEmitter.emitSopTrace).toHaveBeenCalledTimes(1);
        });

        it('같은 턴 · 같은 요청 건에 확인이 있으면 위반 로그를 남기지 않는다', async () => {
          register({
            processMultiTurnMessage: jest.fn().mockResolvedValue(
              endedResult({
                _sopTraceRows: [
                  {
                    ...FULL_ROW,
                    type: 'confirm',
                    data: { actionId: 'a1', version: 1, state: 'confirmed' },
                  },
                  unconfirmedCancel,
                ],
              }),
            ),
          });
          commitFinalizeWrites();
          const errorSpy = jest
            .spyOn(Logger.prototype, 'error')
            .mockImplementation(() => undefined);

          await run({ type: 'ai_message', message: '주문 취소' });

          expect(mockEventEmitter.emitSopTrace).toHaveBeenCalledTimes(1);
          expect(violationLogs(errorSpy)).toEqual([]);
        });

        it('저장이 커밋되지 않으면 위반 로그를 남기지 않는다', async () => {
          register({
            processMultiTurnMessage: jest
              .fn()
              .mockResolvedValue(
                waitingResult({ _sopTraceRows: [unconfirmedCancel] }),
              ),
          });
          driver.updateExecutionStatus.mockResolvedValueOnce(false);
          const errorSpy = jest
            .spyOn(Logger.prototype, 'error')
            .mockImplementation(() => undefined);

          await expect(
            run({ type: 'ai_message', message: '주문 취소' }),
          ).rejects.toBeInstanceOf(ExecutionCancelledError);
          expect(violationLogs(errorSpy)).toEqual([]);
        });
      });
    });
  });

  // CLE-NODE-SOP-CARD 「응답」, CLE-NODE-SOP-EXEC 「실시간 이벤트」 — 보류 중인 카드가 없는데 온 카드 응답은 턴을 돌리지 않고 같은 대기로
  // 다시 들어간다. 응답이 없으므로 `execution.ai_message` 는 보내지 않고, re-park 가 커밋된 뒤 그 대기를 새
  // `execution.waiting_for_input` 으로 한 번 보낸다. 웹채팅 위젯은 이 대기로 응답한 카드의 버튼을 다시 켠다
  // (CLE-WEBCHAT-ARCH 「응답 뒤 버튼」). 실제 SOP 핸들러를 등록해 핸들러 표지와 엔진 분기를 함께 본다(NERV Task CLE-T-TK1TMJ).
  describe('processAiResumeTurn — 턴을 돌리지 않은 SOP 카드 응답', () => {
    const sopNode: Partial<Node> = {
      id: 'node-sop',
      workflowId,
      type: 'sop_agent',
      category: NodeCategory.AI,
      label: 'SOP',
      config: {},
    };
    const SOP_CONFIG = {
      procedureBookId: '11111111-1111-4111-8111-111111111111',
      connections: {},
      llmConfigId: 'llm-1',
      model: 'judge-model',
    };
    const LAST_REPLY = '어떤 처리를 원하시나요?';
    const CHOICE = {
      caseId: 'case-1',
      options: [{ procedureId: 'refund', label: '환불' }],
    };

    /** 선택지를 보이고 기다리는 턴 결과. 보류 카드는 없다. */
    const choiceTurn = (): SopTurnResult => {
      const initial = createInitialSopRunnerState();
      return {
        state: {
          ...initial,
          lastVersion: 3,
          counters: { ...initial.counters, turns: 1 },
        },
        reply: { text: LAST_REPLY, cards: [], choices: [CHOICE], asking: [] },
        outcome: 'awaiting_choice',
        trace: [],
        handoff: null,
        error: null,
        timings: {
          totalMs: 1,
          stages: {},
          llmMs: 0,
          llmCalls: 0,
          toolMs: 0,
          toolCalls: 0,
        },
      } as SopTurnResult;
    };

    let runtime: jest.Mocked<SopNodeRuntimePort>;
    /** 선택지를 보인 대기의 재개 상태. 대화 기록에는 직전 응답(`LAST_REPLY`)이 있다. */
    let waitingState: Record<string, unknown>;

    beforeEach(async () => {
      runtime = {
        check: jest.fn().mockResolvedValue({
          ok: true,
          connections: {},
          workflows: {},
          version: 3,
        }),
        runTurn: jest.fn().mockResolvedValue(choiceTurn()),
      };
      const handler = new SopAgentHandler(runtime);
      handlerRegistry.register('sop_agent', handler as unknown as NodeHandler, {
        kind: 'standard',
      });
      const first = (await handler.execute({}, SOP_CONFIG, {
        executionId,
        workflowId,
        nodeId: 'node-sop',
        nodeExecutionId: 'ne-sop',
        variables: { __workspaceId: 'ws-1' },
        nodeOutputs: {},
        rawConfig: SOP_CONFIG,
      } as never)) as { _resumeState: Record<string, unknown> };
      const waiting = (await handler.processMultiTurnMessage(
        '주문 문의',
        first._resumeState,
        { source: 'ai_message' },
      )) as { _resumeState: Record<string, unknown> };
      waitingState = waiting._resumeState;
      runtime.check.mockClear();
      runtime.runTurn.mockClear();
    });

    const run = (payload: unknown) =>
      orchestrator.processAiResumeTurn(
        { id: executionId, status: ExecutionStatus.RUNNING } as never,
        executionId,
        sopNode as Node,
        contextService.createContext(executionId, workflowId),
        {
          id: 'ne-sop',
          nodeId: 'node-sop',
          status: NodeExecutionStatus.RUNNING,
          startedAt: new Date(),
        } as never,
        waitingState,
        payload,
      );

    /** emitExecution 으로 나간 이벤트 종류와 호출 순번 */
    const emitted = () =>
      mockEventEmitter.emitExecution.mock.calls.map((c, i) => ({
        type: c[1] as ExecutionEventType,
        payload: c[2] as Record<string, unknown>,
        order: mockEventEmitter.emitExecution.mock.invocationCallOrder[
          i
        ] as number,
      }));

    it.each([
      [
        '보류 카드가 없는 카드 응답',
        {
          decision: 'confirm',
          caseId: 'case-1',
          actionId: 'act-1',
          version: 3,
        },
      ],
      ['형식이 맞지 않는 카드 응답', { decision: 'maybe' }],
    ])(
      '%s: 응답 이벤트 없이 re-park 커밋 뒤 같은 대기를 한 번 다시 보낸다',
      async (_label, formData) => {
        const result = await run({ type: 'form_submitted', formData });

        expect(result).toBe(PARK_RELEASED);
        expect(runtime.runTurn).not.toHaveBeenCalled();
        expect(runtime.check).not.toHaveBeenCalled();
        // re-park 는 한 번이고 대기 이벤트는 그 커밋 뒤에 한 번 나간다. 응답 · 고객 메시지 · 추적 이벤트는 없다.
        expect(driver.updateExecutionStatus).toHaveBeenCalledTimes(1);
        expect(driver.updateExecutionStatus.mock.calls[0][1]).toBe(
          ExecutionStatus.WAITING_FOR_INPUT,
        );
        const events = emitted();
        expect(events.map((e) => e.type)).toEqual([
          ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
        ]);
        expect(events[0].order).toBeGreaterThan(
          driver.updateExecutionStatus.mock.invocationCallOrder[0] as number,
        );
        expect(mockEventEmitter.emitSopTrace).not.toHaveBeenCalled();
        // 다시 보낸 대기는 직전 대기 그대로다. 선택지와 대화 기록 · 턴 수가 바뀌지 않는다.
        const waiting = events[0].payload;
        expect(waiting).toMatchObject({
          waitingNodeId: 'node-sop',
          nodeExecutionId: 'ne-sop',
          interactionType: 'ai_conversation',
        });
        const conv = (waiting.nodeOutput as Record<string, unknown>)
          .conversationConfig as Record<string, unknown>;
        expect(conv.pendingChoices).toEqual([CHOICE]);
        expect(conv).toMatchObject({ message: LAST_REPLY, turnCount: 1 });
        expect(conv.messages).toEqual([
          { role: 'user', content: '주문 문의', source: 'live' },
          { role: 'assistant', content: LAST_REPLY, source: 'live' },
        ]);
      },
    );

    it('턴을 돈 재개는 지금처럼 고객 메시지 → 응답 → 대기 순서로 한 번씩 보낸다', async () => {
      await run({ type: 'ai_message', message: '환불' });

      expect(runtime.runTurn).toHaveBeenCalledTimes(1);
      const events = emitted();
      expect(events.map((e) => e.type)).toEqual([
        ExecutionEventType.USER_MESSAGE,
        ExecutionEventType.AI_MESSAGE,
        ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
      ]);
      expect(events[1].payload).toMatchObject({ message: LAST_REPLY });
    });

    it('SOP 노드가 아니면 반환에 표지가 있어도 응답 이벤트를 그대로 보낸다', async () => {
      handlerRegistry.register(
        'ai_agent',
        {
          validate: () => ({ valid: true, errors: [] }),
          execute: jest.fn(),
          processMultiTurnMessage: jest.fn().mockResolvedValue({
            config: {},
            output: { result: { message: '무엇을 도와드릴까요?' } },
            meta: {},
            status: 'waiting_for_input',
            _resumeState: { messages: [], turnCount: 1 },
            [SOP_TURN_SKIPPED_FIELD]: true,
          }),
          endMultiTurnConversation: jest.fn(),
        } as unknown as NodeHandler,
        { kind: 'standard' },
      );

      await orchestrator.processAiResumeTurn(
        { id: executionId, status: ExecutionStatus.RUNNING } as never,
        executionId,
        { ...sopNode, id: 'node-ai', type: 'ai_agent' } as Node,
        contextService.createContext(executionId, workflowId),
        { id: 'ne-ai', nodeId: 'node-ai', startedAt: new Date() } as never,
        { messages: [], turnCount: 0 },
        { type: 'form_submitted', formData: { email: 'a@example.com' } },
      );

      expect(emitted().map((e) => e.type)).toEqual([
        ExecutionEventType.AI_MESSAGE,
        ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
      ]);
    });
  });

  // ai_end_conversation 분기 — handler.endMultiTurnConversation 호출 + driver
  // finalize 경유 (RUNNING 진입 상태에서는 NodeExecution save 만, 상태 전이 skip).
  describe('processAiResumeTurn — ai_end_conversation 종료', () => {
    const aiNode: Partial<Node> = {
      id: 'node-end',
      workflowId,
      type: 'ai_agent',
      category: NodeCategory.AI,
      label: 'Agent',
      config: { mode: 'multi_turn' },
    };

    it('handler.endMultiTurnConversation 호출 + NODE_COMPLETED + EXECUTION_RESUMED emit', async () => {
      const handler = {
        validate: () => ({ valid: true, errors: [] }),
        execute: jest.fn(),
        processMultiTurnMessage: jest.fn(),
        endMultiTurnConversation: jest.fn(() => ({
          config: { mode: 'multi_turn' },
          output: {},
          meta: {},
          port: 'ended',
          status: 'ended',
        })),
      } as unknown as NodeHandler;
      handlerRegistry.register('ai_agent', handler, {
        kind: 'blocking',
        interaction: 'ai_conversation',
      });

      const context = contextService.createContext(executionId, workflowId);
      // RUNNING 진입 상태 — driveResumeAwaited 가 이미 전이한 상태 모사.
      const savedExecution = {
        id: executionId,
        status: ExecutionStatus.RUNNING,
      } as unknown as Execution;
      const nodeExec = {
        id: 'ne-end',
        nodeId: 'node-end',
        startedAt: new Date(),
      };

      const result = await orchestrator.processAiResumeTurn(
        savedExecution,
        executionId,
        aiNode as Node,
        context,
        nodeExec as never,
        { messages: [], turnCount: 1 },
        { type: 'ai_end_conversation' },
      );

      // 종료 turn → void 반환 (caller 가 그래프 진행).
      expect(result).toBeUndefined();
      expect(
        (handler as unknown as { endMultiTurnConversation: jest.Mock })
          .endMultiTurnConversation,
      ).toHaveBeenCalledTimes(1);
      // RUNNING 진입이므로 상태 전이 skip + NodeExecution save (finalizeAiNode).
      // ai-review WARNING #1 (2026-07-26, 3차 라운드) — save 는 이제
      // `tryLockActiveExecutionAndSaveNodeExec`(원자 관측+save, mocked driver)
      // 안에서 수행돼 orchestrator 자신의 nodeExecutionRepository 는 호출되지
      // 않는다.
      expect(driver.tryLockActiveExecutionAndSaveNodeExec).toHaveBeenCalledWith(
        executionId,
        nodeExec,
        undefined,
        undefined,
      );
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
      // NODE_COMPLETED + EXECUTION_RESUMED emit.
      const nodeEvents = mockEventEmitter.emitNode.mock.calls.map((c) => c[2]);
      expect(nodeEvents).toContain('execution.node.completed');
      const execEvents = mockEventEmitter.emitExecution.mock.calls.map(
        (c) => c[1],
      );
      expect(execEvents).toContain('execution.resumed');
    });
  });

  // -------------------------------------------------------------------------
  // W5 (SUMMARY, 엔진 spec 에서 relocate) — processAiResumeTurn 의 방어 가드.
  // exec-park D6 full B3 — 옛 `runAiConversationLoop` 가 제거됐다. unknown
  // action.type 의 `slice(0,64)` 가드와 stale button_click 의 graceful re-park 가
  // 단발 turn 처리기 `processAiResumeTurn` 으로 이관됐다. 본 블록은 그 처리기를
  // 직접 구동해 가드를 검증한다. (driver 는 mock — re-park 의 상태 전이는 no-op.)
  // -------------------------------------------------------------------------
  describe('W5 — processAiResumeTurn 방어 가드 (unknown type slice / stale button_click re-park)', () => {
    const aiDispatchNodes: Partial<Node>[] = [
      {
        id: 'node-agent-dispatch',
        workflowId,
        type: 'ai_agent',
        category: NodeCategory.AI,
        label: 'Agent',
        config: { mode: 'multi_turn' },
        isDisabled: false,
        containerId: undefined,
        toolOwnerId: undefined,
      },
    ];

    // processAiResumeTurn 을 직접 구동한다. savedExecution 은 재개 드라이브가
    // 이미 RUNNING 으로 전이한 상태를 모사(status=RUNNING)하므로, re-park 의
    // RUNNING→WAITING_FOR_INPUT 전이가 유효하다. 반환값은 re-park 시 PARK_RELEASED
    // (Symbol) 이다.
    const driveResumeTurn = async (
      payload: unknown,
    ): Promise<{ warnSpy: jest.SpyInstance; result: unknown }> => {
      const handler = {
        validate: () => ({ valid: true, errors: [] }),
        execute: jest.fn(),
        processMultiTurnMessage: jest.fn(async () => ({
          config: { mode: 'multi_turn' },
          output: {},
          meta: {},
          port: 'ended',
          status: 'ended',
        })),
        endMultiTurnConversation: jest.fn(() => ({
          config: { mode: 'multi_turn' },
          output: {},
          meta: {},
          port: 'ended',
          status: 'ended',
        })),
      } as unknown as NodeHandler;
      handlerRegistry.register('ai_agent', handler, {
        kind: 'blocking',
        interaction: 'ai_conversation',
      });

      const logger = (orchestrator as unknown as { logger: Logger }).logger;
      const warnSpy = jest.spyOn(logger, 'warn');

      const context = contextService.createContext(executionId, workflowId);
      const node = aiDispatchNodes[0];
      const savedExecution = {
        id: executionId,
        workflowId,
        status: ExecutionStatus.RUNNING,
        startedAt: new Date(),
      };

      const result = await orchestrator.processAiResumeTurn(
        savedExecution as never,
        executionId,
        node as Node,
        context,
        null,
        { messages: [], turnCount: 0 },
        payload,
      );
      return { warnSpy, result };
    };

    it('unknown action.type 64자 초과 → 64자로 슬라이싱되어 warn log 에 포함 + re-park(PARK_RELEASED)', async () => {
      const longType = 'a'.repeat(100);
      const { warnSpy, result } = await driveResumeTurn({ type: longType });

      // unknown action.type 은 slice(0,64) 로 잘려 warn 메시지에 포함된다.
      const hasSlicedWarn = warnSpy.mock.calls.some((args) => {
        const msg = String(args[0]);
        return (
          msg.includes('unknown continuation action.type') &&
          msg.includes('a'.repeat(64)) &&
          !msg.includes('a'.repeat(65))
        );
      });
      expect(hasSlicedWarn).toBe(true);
      // 대화 alive — re-park 로 PARK_RELEASED 반환.
      expect(typeof result).toBe('symbol');
      warnSpy.mockRestore();
    });

    it('stale button_click → graceful re-park(PARK_RELEASED) + warn (TypeError 없음, buttonId 형태 무관)', async () => {
      // ai_conversation 대기 중 도달한 button_click 은 상태 변경 없이 re-park.
      // buttonId 가 어떤 형태든(긴 문자열/null/숫자) 처리기는 buttonId 를 읽지
      // 않으므로 TypeError 없이 graceful re-park 한다.
      for (const buttonId of ['a'.repeat(100), null, 42]) {
        const { warnSpy, result } = await driveResumeTurn({
          type: 'button_click',
          buttonId,
        });
        const hasButtonWarn = warnSpy.mock.calls.some((args) =>
          String(args[0]).includes(
            'button_click received during ai_conversation',
          ),
        );
        expect(hasButtonWarn).toBe(true);
        expect(typeof result).toBe('symbol');
        warnSpy.mockRestore();
      }
    });

    // 추가: malformed payload(type 부재/비객체) 도 graceful re-park.
    it('malformed payload(type 부재) → warn + re-park(PARK_RELEASED)', async () => {
      const { warnSpy, result } = await driveResumeTurn({ noType: true });
      const hasWarn = warnSpy.mock.calls.some((args) =>
        String(args[0]).includes('malformed continuation payload'),
      );
      expect(hasWarn).toBe(true);
      expect(typeof result).toBe('symbol');
      warnSpy.mockRestore();
    });

    // 가드의 나머지 두 항(`payload === null` · `typeof payload !== 'object'`). 위 케이스는
    // 세 번째 항(`type` 이 문자열이 아님)만 탄다(CLE-T-WKESFB).
    // - null: `typeof null === 'object'` 라 첫 항이 빠지면 둘째 항을 지나 셋째 항의
    //   `null.type` 접근에서 TypeError 가 난다. 항 순서를 바꿔 셋째 항을 앞에 둬도 같다.
    // - 원시값은 둘째 항이 빠져도 셋째 항(`'x'.type` 은 undefined)에 걸린다. 둘째 항만 걸러
    //   내는 입력은 `type` 문자열을 단 함수다(`typeof` 가 'function' 이라 객체가 아니다).
    it.each<[string, unknown]>([
      ['null', null],
      ['문자열', 'ai_end_conversation'],
      ['숫자', 42],
      ['불리언', true],
      [
        'type 문자열을 단 함수',
        Object.assign(() => undefined, { type: 'ai_end_conversation' }),
      ],
    ])(
      'malformed payload(%s) → TypeError 없이 warn + re-park(PARK_RELEASED)',
      async (_label, payload) => {
        const { warnSpy, result } = await driveResumeTurn(payload);
        const hasWarn = warnSpy.mock.calls.some((args) =>
          String(args[0]).includes('malformed continuation payload'),
        );
        expect(hasWarn).toBe(true);
        expect(typeof result).toBe('symbol');
        warnSpy.mockRestore();
      },
    );
  });

  // -------------------------------------------------------------------------
  // W1 (SUMMARY) — handleAiMessageTurn 직접 단위 테스트. private 메서드이므로
  // `as unknown as` 캐스팅으로 직접 호출하고, EngineDriver / contextService /
  // nodeExecutionRepo 를 mock 으로 격리해 4개 미커버 분기를 가드한다. 어서션은
  // 현재 구현 본문(메서드 ~L516-860)의 실제 동작을 그대로 캡처한다.
  // -------------------------------------------------------------------------
  describe('handleAiMessageTurn — 직접 단위 테스트 (W1)', () => {
    type HandleAiMessageTurn = (
      executionId: string,
      contextKey: string,
      node: Node,
      input: { source: string; message: string },
      resumeState: Record<string, unknown>,
      nodeExec: unknown,
    ) => Promise<{
      resumeState: Record<string, unknown>;
      ended: boolean;
      finalStatus?: 'FAILED';
      hooks?: {
        writeInTransaction?: (manager: unknown) => Promise<void>;
        afterCommit?: () => Promise<void>;
      };
    }>;

    const aiNode: Partial<Node> = {
      id: 'node-turn',
      workflowId,
      type: 'ai_agent',
      category: NodeCategory.AI,
      label: 'Agent',
      config: { mode: 'multi_turn' },
    };

    /** waiting_for_input 을 반환하는 resumable handler 를 등록한다. */
    const registerWaitingHandler = (): jest.Mock => {
      const processMultiTurnMessage = jest.fn().mockResolvedValue({
        config: { mode: 'multi_turn' },
        output: { result: { message: 'hi', messages: [], turnCount: 1 } },
        meta: {},
        status: 'waiting_for_input',
        _resumeState: { messages: [], turnCount: 1, model: 'gpt' },
      });
      const handler = {
        validate: () => ({ valid: true, errors: [] }),
        execute: jest.fn(),
        processMultiTurnMessage,
        endMultiTurnConversation: jest.fn(),
      } as unknown as NodeHandler;
      handlerRegistry.register('ai_agent', handler, {
        kind: 'blocking',
        interaction: 'ai_conversation',
      });
      return processMultiTurnMessage;
    };

    const callTurn = (
      contextKey: string,
      nodeExec: unknown,
      source = 'ai_message',
    ): ReturnType<HandleAiMessageTurn> =>
      (
        orchestrator as unknown as { handleAiMessageTurn: HandleAiMessageTurn }
      ).handleAiMessageTurn(
        executionId,
        contextKey,
        aiNode as Node,
        { source, message: 'user message' },
        { messages: [], turnCount: 0 },
        nodeExec,
      );

    // 호출부(re-park · 노드 마감)가 저장을 커밋한 뒤 부르는 응답 이벤트까지 돌린다.
    const invoke = async (
      contextKey: string,
      nodeExec: unknown,
      source?: string,
    ): ReturnType<HandleAiMessageTurn> => {
      const turn = await callTurn(contextKey, nodeExec, source);
      await turn.hooks?.afterCommit?.();
      return turn;
    };

    // NERV Task CLE-T-G4RZ2Y — 재대기는 저장 유형을 `ai_conversation` 으로 낮춘다. 프런트가 폼 대기를
    // 알아볼 값은 `output.interaction` 뿐이다.
    it('render_form 재대기의 저장 출력에 output.interaction 이 남는다', async () => {
      const interaction = {
        type: 'ai_form_render',
        data: { toolCallId: 'tc-2', formConfig: { fields: [] } },
        receivedAt: '2026-12-20T00:00:00.000Z',
      };
      registerWaitingHandler().mockResolvedValue({
        config: { mode: 'multi_turn' },
        output: {
          result: { message: '', messages: [], turnCount: 1 },
          interaction,
        },
        meta: { interactionType: 'ai_form_render' },
        status: 'waiting_for_input',
        _resumeState: {
          messages: [],
          turnCount: 1,
          pendingFormToolCall: interaction.data,
        },
      });
      contextService.createContext(executionId, workflowId);
      const nodeExec: { id: string; outputData?: Record<string, unknown> } = {
        id: 'ne-form-repark',
      };

      await invoke(executionId, nodeExec);

      expect(nodeExec.outputData).toMatchObject({
        output: { interaction },
        meta: { interactionType: 'ai_conversation' },
      });
      expect(nodeExec.outputData).not.toHaveProperty('_resumeState');
    });

    // ── (B) turn 경계 cancel 가드 (node-cancellation §2.3) ──────────────────
    // AI multi-turn 은 turn 마다 park 로 세그먼트가 끝나 엔진 dispatch 루프의 노드
    // 경계 가드에 닿지 않는다. 취소를 관측할 지점이 turn 경계뿐이다.
    describe('turn 경계 cancel 가드', () => {
      it('LLM 호출 전에 취소를 관측한다 — handler 는 호출되지 않는다', async () => {
        const processMultiTurnMessage = registerWaitingHandler();
        contextService.createContext(executionId, workflowId);
        driver.assertExecutionNotCancelled.mockRejectedValueOnce(
          new ExecutionCancelledError('cancelled'),
        );

        await expect(
          invoke(executionId, { id: 'ne-c' }),
        ).rejects.toBeInstanceOf(ExecutionCancelledError);
        // 가드가 LLM 호출 **앞**에 있어야 불필요한 turn 이 실행되지 않는다.
        expect(processMultiTurnMessage).not.toHaveBeenCalled();
      });

      // 회귀 핵심: 가드를 §7.9 try 블록 **안**에 두면 `handleAiTurnError` 가
      // 이 취소를 잡아 `finalStatus: 'FAILED'` 로 마감해 **취소가 실패로 오분류**된다
      // (#1021 이 컨테이너 errorPolicy 에서 다룬 것과 같은 함정).
      it('취소는 FAILED 로 오분류되지 않고 그대로 전파된다', async () => {
        registerWaitingHandler();
        contextService.createContext(executionId, workflowId);
        driver.assertExecutionNotCancelled.mockRejectedValueOnce(
          new ExecutionCancelledError('cancelled'),
        );

        const result = await invoke(executionId, { id: 'ne-d' }).then(
          (r) => ({ threw: false as const, r }),
          (err: unknown) => ({ threw: true as const, err }),
        );

        expect(result.threw).toBe(true);
        // `{ ended: true, finalStatus: 'FAILED' }` 를 반환했다면 오분류다.
        expect(result).not.toHaveProperty('r');
      });

      it('대조: 취소가 아니면 가드를 통과해 turn 이 정상 진행된다', async () => {
        const processMultiTurnMessage = registerWaitingHandler();
        contextService.createContext(executionId, workflowId);

        await invoke(executionId, { id: 'ne-e' });

        expect(driver.assertExecutionNotCancelled).toHaveBeenCalledWith(
          executionId,
        );
        expect(processMultiTurnMessage).toHaveBeenCalled();
      });

      // ai-review CRITICAL #1 (2026-07-27) — 이 가드가 통일 계약
      // (assertLinkedTransitionApplied: 짝 nodeExec 를 먼저 terminal 마킹한 뒤
      // throw)을 우회해, 예외가 driveResumeAwaited catch →
      // finalizeResumedExecutionOutcome(top-level Execution 만 갱신)으로
      // 전파되면 짝 NodeExecution 이 RUNNING 으로 영구 고아가 됐다. 새 소비처로
      // 통일한 뒤의 핵심 회귀 가드(정확한 소비처 개수는 프로덕션 코드의
      // {@link assertLinkedTransitionApplied} JSDoc 참조 — 하드코딩 순번은
      // 라운드마다 stale 해진 이력이 있어 여기서는 서술하지 않는다).
      it('취소 관측 시 짝 NodeExecution 을 CANCELLED 로 마킹한 뒤 rethrow 한다 (CRITICAL #1 회귀)', async () => {
        registerWaitingHandler();
        contextService.createContext(executionId, workflowId);
        driver.assertExecutionNotCancelled.mockRejectedValueOnce(
          new ExecutionCancelledError('cancelled'),
        );
        const nodeExec = {
          id: 'ne-cancel-mark',
          outputData: { stale: 'success payload' },
          error: undefined,
        };

        const promise = invoke(executionId, nodeExec);
        await expect(promise).rejects.toBeInstanceOf(ExecutionCancelledError);
        // phase 문자열까지 고정 — 다른 소비처와 동일하게 어느 지점에서
        // 취소됐는지 회귀로 남긴다.
        await expect(promise).rejects.toThrow(
          /cancelled during AI turn — turn 경계/,
        );

        expect(driver.markNodeCancelled).toHaveBeenCalledWith(
          nodeExec,
          aiNode,
          expect.anything(),
          executionId,
        );
        // WARNING #10 계약과 동형 — 성공 페이로드를 비우는 일은 CLE-T-J6GRJ9 부터
        // `markNodeCancelled` 가 한다(engine spec 의 `markNodeCancelled` 블록).
      });

      it('nodeExec === null 이면 markNodeCancelled 를 호출하지 않고 그대로 rethrow 한다', async () => {
        registerWaitingHandler();
        contextService.createContext(executionId, workflowId);
        driver.assertExecutionNotCancelled.mockRejectedValueOnce(
          new ExecutionCancelledError('cancelled'),
        );

        await expect(invoke(executionId, null)).rejects.toBeInstanceOf(
          ExecutionCancelledError,
        );
        expect(driver.markNodeCancelled).not.toHaveBeenCalled();
      });

      // 방어적 분기 — 이 가드는 turn 이 시작되기 전(handler 호출 이전)에 실행되므로
      // context 소실은 사실상 없지만, 없을 때도 안전하게 원본 취소를 전파해야 한다.
      it('ExecutionContext 부재 시 마킹을 생략하고 원본 취소를 그대로 전파한다', async () => {
        registerWaitingHandler();
        // contextService.createContext 를 호출하지 않아 getContext 가 undefined.
        driver.assertExecutionNotCancelled.mockRejectedValueOnce(
          new ExecutionCancelledError('cancelled'),
        );

        await expect(
          invoke('missing-context-key', { id: 'ne-f' }),
        ).rejects.toBeInstanceOf(ExecutionCancelledError);
        expect(driver.markNodeCancelled).not.toHaveBeenCalled();
      });

      // ai-review WARNING (2026-07-27, 6차 라운드, testing) — mutation 사각지대:
      // `assertExecutionNotCancelled` 는 실제로 DB SELECT 를 수행하므로 취소가
      // 아닌 순수 인프라 오류(DB 커넥션 실패 등)로도 reject 할 수 있다. 위
      // `if (!(err instanceof ExecutionCancelledError)) throw err;` 분기가
      // 제거되거나 반전돼도, 위 테스트들은 전부 `ExecutionCancelledError` 만
      // 주입하므로 RED 가 나지 않았다 — 일반 Error 주입으로 이 분기를 직접 고정한다.
      it('일반 Error(순수 인프라 오류) 는 취소 마킹 경로를 타지 않고 원본 그대로 전파된다', async () => {
        registerWaitingHandler();
        contextService.createContext(executionId, workflowId);
        const infraError = new Error('db down');
        driver.assertExecutionNotCancelled.mockRejectedValueOnce(infraError);

        // (1) 원본 에러가 그대로(래핑되지 않고) 전파된다.
        await expect(invoke(executionId, { id: 'ne-g' })).rejects.toBe(
          infraError,
        );
        // (2) markNodeCancelled/취소 마킹 경로를 타지 않는다 — ExecutionCancelledError
        // 가 아니므로 assertLinkedTransitionApplied 통일 계약으로 라우팅되면 안 된다.
        expect(driver.markNodeCancelled).not.toHaveBeenCalled();
        expect(
          driver.tryLockActiveExecutionAndSaveNodeExec,
        ).not.toHaveBeenCalled();
      });
    });

    // (a) handler 가 waiting 을 반환했는데 await 도중 ExecutionContext 가 사라진
    //     경우 — throw 없이 graceful exit { ended:true, finalStatus:'FAILED' } 반환.
    it('(a) waiting 반환 + ExecutionContext 부재 → warn + { ended:true, finalStatus:"FAILED" } graceful exit', async () => {
      registerWaitingHandler();
      const logger = (orchestrator as unknown as { logger: Logger }).logger;
      const warnSpy = jest.spyOn(logger, 'warn').mockReturnValue(undefined);

      // contextKey 에 해당하는 context 를 생성하지 않음 → getContext === undefined.
      const result = await invoke('missing-key', { id: 'ne-a' });

      expect(result).toEqual({
        resumeState: { messages: [], turnCount: 0 },
        ended: true,
        finalStatus: 'FAILED',
      });
      // graceful no-op 경로 — 상태 전이 / NodeExecution save / AI_MESSAGE emit 없음.
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
      expect(driver.updateExecutionStatus).not.toHaveBeenCalled();
      const aiMessageEmitted = mockEventEmitter.emitExecution.mock.calls.some(
        (c) => c[1] === ExecutionEventType.AI_MESSAGE,
      );
      expect(aiMessageEmitted).toBe(false);
      // 진단 warn 발화.
      expect(
        warnSpy.mock.calls.some((args) =>
          String(args[0]).includes('ExecutionContext absent on LLM-resume'),
        ),
      ).toBe(true);
    });

    // (b) waiting 분기에서 nodeExec === null → DB persist 를 skip 하고 warn 후
    //     계속 진행 ({ ended:false }). context 는 존재해야 (a) 가드를 통과한다.
    it('(b) waiting 반환 + nodeExec=null → DB persist skip + warn, { ended:false } 로 계속 진행', async () => {
      registerWaitingHandler();
      contextService.createContext(executionId, workflowId);
      const logger = (orchestrator as unknown as { logger: Logger }).logger;
      const warnSpy = jest.spyOn(logger, 'warn').mockReturnValue(undefined);

      const result = await invoke(executionId, null);

      expect(result.ended).toBe(false);
      // nodeExec 가 없으므로 repository.save 는 호출되지 않는다.
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
      // 다음 turn 을 위한 AI_MESSAGE + WAITING_FOR_INPUT 는 정상 emit.
      const emittedTypes = mockEventEmitter.emitExecution.mock.calls.map(
        (c) => c[1],
      );
      expect(emittedTypes).toContain(ExecutionEventType.AI_MESSAGE);
      expect(emittedTypes).toContain(
        ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
      );
      expect(
        warnSpy.mock.calls.some((args) =>
          String(args[0]).includes('nodeExec missing'),
        ),
      ).toBe(true);
    });

    // (b2) AI_MESSAGE 공개 표면(SSE·webhook·Chat Channel) egress secret 마스킹 (EIA §R17).
    it('(b2) AI_MESSAGE emit 의 message·messages secret 은 egress 마스킹 (EIA §R17)', async () => {
      const processMultiTurnMessage = jest.fn().mockResolvedValue({
        config: { mode: 'multi_turn' },
        output: {
          result: {
            message: 'reply Authorization: Bearer sk-AIMSG-LEAK-1',
            messages: [
              { role: 'assistant', content: 'note api_key=AKIA-AIMSG-2' },
            ],
            turnCount: 1,
          },
        },
        meta: {},
        status: 'waiting_for_input',
        _resumeState: { messages: [], turnCount: 1, model: 'gpt' },
      });
      handlerRegistry.register(
        'ai_agent',
        {
          validate: () => ({ valid: true, errors: [] }),
          execute: jest.fn(),
          processMultiTurnMessage,
          endMultiTurnConversation: jest.fn(),
        } as unknown as NodeHandler,
        { kind: 'blocking', interaction: 'ai_conversation' },
      );
      contextService.createContext(executionId, workflowId);

      await invoke(executionId, null);

      const call = mockEventEmitter.emitExecution.mock.calls.find(
        (c) => c[1] === ExecutionEventType.AI_MESSAGE,
      );
      const payload = call?.[2] as {
        message: string;
        messages: unknown;
      };
      expect(payload.message).not.toContain('sk-AIMSG-LEAK-1');
      expect(payload.message).toContain('***');
      expect(JSON.stringify(payload.messages)).not.toContain('AKIA-AIMSG-2');
      expect(JSON.stringify(payload.messages)).toContain('***');
    });

    // (b3) terminal branch(정상 turn 종료 emit)의 message/messages/presentations 마스킹.
    it('(b3) 종료 turn AI_MESSAGE emit 의 message·messages·presentations secret 마스킹 (terminal branch)', async () => {
      const processMultiTurnMessage = jest.fn().mockResolvedValue({
        config: { mode: 'multi_turn' },
        output: {
          result: {
            response: 'final Authorization: Bearer sk-TERM-LEAK-1',
            messages: [
              {
                role: 'assistant',
                content: 'done',
                toolCalls: [
                  {
                    id: 'tc',
                    name: 'http',
                    arguments: '{"api_key":"AKIA-TERM-ARG"}',
                  },
                ],
              },
            ],
            presentations: [
              {
                type: 'table',
                payload: { rows: [['h', 'Bearer sk-TERM-PRES-3']] },
              },
            ],
            turnCount: 2,
          },
        },
        meta: { turnDebug: [] },
        status: 'ended',
        port: 'ended',
        _resumeState: { messages: [], turnCount: 2, model: 'gpt' },
      });
      handlerRegistry.register(
        'ai_agent',
        {
          validate: () => ({ valid: true, errors: [] }),
          execute: jest.fn(),
          processMultiTurnMessage,
          endMultiTurnConversation: jest.fn(),
        } as unknown as NodeHandler,
        { kind: 'blocking', interaction: 'ai_conversation' },
      );
      contextService.createContext(executionId, workflowId);

      await invoke(executionId, { id: 'ne-term', startedAt: new Date() });

      const call = mockEventEmitter.emitExecution.mock.calls.find(
        (c) => c[1] === ExecutionEventType.AI_MESSAGE,
      );
      expect(call).toBeDefined();
      const payload = call?.[2] as { message: string };
      const blob = JSON.stringify(call?.[2]);
      expect(payload.message).not.toContain('sk-TERM-LEAK-1');
      expect(blob).not.toContain('AKIA-TERM-ARG');
      expect(blob).not.toContain('sk-TERM-PRES-3');
      expect(blob).toContain('***');
      // messages[].toolCalls[].arguments JSON 은 깨지지 않아야 한다.
      const msgs = (
        call?.[2] as {
          messages: Array<{ toolCalls?: Array<{ arguments: string }> }>;
        }
      ).messages;
      const argStr = msgs[0]?.toolCalls?.[0]?.arguments;
      if (argStr) expect(() => JSON.parse(argStr)).not.toThrow();
    });

    it('(b3-2) 종료 turn AI_MESSAGE 는 출력 meta 의 모델 · 토큰과 마지막 턴의 호출 기록을 싣는다', async () => {
      const lastCall = { model: 'gpt', durationMs: 30 };
      handlerRegistry.register(
        'ai_agent',
        {
          validate: () => ({ valid: true, errors: [] }),
          execute: jest.fn(),
          processMultiTurnMessage: jest.fn().mockResolvedValue({
            config: { mode: 'multi_turn' },
            output: { result: { response: '끝', messages: [], turnCount: 2 } },
            meta: {
              model: 'gpt',
              inputTokens: 11,
              outputTokens: 7,
              turnDebug: [
                { llmCalls: [{ model: 'old' }], totalDurationMs: 5 },
                { llmCalls: [lastCall], totalDurationMs: 40 },
              ],
            },
            status: 'ended',
            port: 'ended',
          }),
          endMultiTurnConversation: jest.fn(),
        } as unknown as NodeHandler,
        { kind: 'blocking', interaction: 'ai_conversation' },
      );
      contextService.createContext(executionId, workflowId);

      await invoke(executionId, { id: 'ne-term', startedAt: new Date() });

      expect(mockEventEmitter.emitExecution).toHaveBeenCalledWith(
        executionId,
        ExecutionEventType.AI_MESSAGE,
        expect.objectContaining({
          nodeExecutionId: 'ne-term',
          turnCount: 2,
          metadata: { model: 'gpt', inputTokens: 11, outputTokens: 7 },
          llmCalls: [lastCall],
          durationMs: 40,
        }),
      );
    });

    // (b4) `result.response` 가 없는 SOP 에이전트의 종료 턴은 `result.message` 를 마지막 답으로 낸다.
    // 채널 렌더러는 이 `message` 만 보내므로 비면 대화를 끝내는 답이 고객에게 가지 않는다.
    it.each([
      [
        'response 가 없으면 message',
        { message: '접수했습니다.' },
        '접수했습니다.',
      ],
      [
        'response 가 있으면 message 보다 response',
        { response: 'agent reply', message: 'live snapshot' },
        'agent reply',
      ],
      [
        'response 키가 있으면 값이 없어도 message 로 넘어가지 않는다',
        { response: undefined, message: 'live snapshot' },
        '',
      ],
    ])(
      '(b4) 종료 turn AI_MESSAGE 의 message — %s',
      async (_label, fields, expected) => {
        const processMultiTurnMessage = jest.fn().mockResolvedValue({
          config: {},
          output: { result: { ...fields, messages: [], turnCount: 1 } },
          meta: { turnDebug: [] },
          status: 'ended',
          port: 'completed',
        });
        handlerRegistry.register('ai_agent', {
          validate: () => ({ valid: true, errors: [] }),
          execute: jest.fn(),
          processMultiTurnMessage,
          endMultiTurnConversation: jest.fn(),
        } as unknown as NodeHandler);
        contextService.createContext(executionId, workflowId);

        await invoke(executionId, { id: 'ne-b4', startedAt: new Date() });

        const call = mockEventEmitter.emitExecution.mock.calls.find(
          (c) => c[1] === ExecutionEventType.AI_MESSAGE,
        );
        expect((call?.[2] as { message: string }).message).toBe(expected);
      },
    );

    // (c) nodeExecutionRepository.save 가 throw → error 로깅 후 recover, turn 은
    //     계속 진행 ({ ended:false }) 하고 후속 emit 도 정상 수행.
    it('(c) waiting 반환 + nodeExecutionRepository.save throw → error 로깅 후 recover, { ended:false }', async () => {
      registerWaitingHandler();
      contextService.createContext(executionId, workflowId);
      mockNodeExecutionRepo.save.mockRejectedValueOnce(new Error('db down'));
      const logger = (orchestrator as unknown as { logger: Logger }).logger;
      const errorSpy = jest.spyOn(logger, 'error').mockReturnValue(undefined);

      const result = await invoke(executionId, { id: 'ne-c', startedAt: null });

      // save 가 throw 해도 메서드는 rethrow 하지 않고 진행한다.
      expect(result.ended).toBe(false);
      expect(mockNodeExecutionRepo.save).toHaveBeenCalledTimes(1);
      expect(
        errorSpy.mock.calls.some((args) =>
          String(args[0]).includes(
            'failed to persist NodeExecution.outputData',
          ),
        ),
      ).toBe(true);
      // recover 후 AI_MESSAGE emit 정상.
      const emittedTypes = mockEventEmitter.emitExecution.mock.calls.map(
        (c) => c[1],
      );
      expect(emittedTypes).toContain(ExecutionEventType.AI_MESSAGE);
    });

    // (d) source === 'form_submitted' → userMessageSignalApplies(false) 이므로
    //     USER_MESSAGE 라이브 신호를 emit 하지 않고, handler 에 source 를 그대로
    //     전달한다 (§6.2 step 2.c.bypass).
    it('(d) source="form_submitted" → USER_MESSAGE 신호 미발화 + handler 에 source 전달', async () => {
      const processMultiTurnMessage = registerWaitingHandler();
      contextService.createContext(executionId, workflowId);

      await invoke(executionId, { id: 'ne-d' }, 'form_submitted');

      // form_submitted 는 라이브 USER_MESSAGE 신호를 발화하지 않는다.
      const userMessageEmitted = mockEventEmitter.emitExecution.mock.calls.some(
        (c) => c[1] === ExecutionEventType.USER_MESSAGE,
      );
      expect(userMessageEmitted).toBe(false);
      // 그러나 handler 에는 source 가 결정적으로 전달된다.
      expect(processMultiTurnMessage).toHaveBeenCalledWith(
        'user message',
        expect.any(Object),
        { source: 'form_submitted' },
      );
    });

    // 대조군 — source='ai_message'(기본) 일 때는 USER_MESSAGE 신호를 발화한다.
    it('대조: source="ai_message" → USER_MESSAGE 신호 발화', async () => {
      registerWaitingHandler();
      contextService.createContext(executionId, workflowId);

      await invoke(executionId, { id: 'ne-e' }, 'ai_message');

      const userMessageEmitted = mockEventEmitter.emitExecution.mock.calls.some(
        (c) => c[1] === ExecutionEventType.USER_MESSAGE,
      );
      expect(userMessageEmitted).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // 재개 스냅샷(`status: 'resumed'`) — NERV CLE-T-TBJ863. 정본은
  // CLE-NODE-AGENT-OUTPUT 「멀티턴 재개」 · CLE-NODE-EXTRACTOR 「멀티턴 재개」.
  // 엔진은 재개 턴의 LLM 호출 전에 스냅샷을 한 번 싣고, 응답이 오면 같은 칸을
  // 대기 · 종결 출력이 덮는다. 그래서 핸들러가 불리는 순간의 캐시를 잡아 단언한다.
  // -------------------------------------------------------------------------
  describe('재개 스냅샷 (status: resumed)', () => {
    const turnResumeState = { messages: [], turnCount: 1, model: 'gpt' };

    const makeNode = (id: string, type: string): Node =>
      ({
        id,
        workflowId,
        type,
        category: NodeCategory.AI,
        label: type,
        config: { mode: 'multi_turn', systemPrompt: '친절하게', apiKey: 'x' },
      }) as unknown as Node;

    type CapturedAtHandler = {
      structured?: Record<string, unknown>;
      flat?: unknown;
      updateCalls?: number;
    };

    /** 행 저장 조건. 재개 claim 뒤(running)나 claim 없는 옛 진입(waiting)만 쓴다. */
    const persistCriteria = (id: string) => ({
      id,
      status: In([
        NodeExecutionStatus.RUNNING,
        NodeExecutionStatus.WAITING_FOR_INPUT,
      ]),
    });

    /** 핸들러가 불릴 때 두 캐시에 있던 값을 잡는 resumable handler 를 등록한다. */
    const registerCapturingHandler = (
      nodeType: string,
      nodeId: string,
    ): {
      seen: CapturedAtHandler;
      processMultiTurnMessage: jest.Mock;
    } => {
      const seen: CapturedAtHandler = {};
      const processMultiTurnMessage = jest.fn().mockImplementation(() => {
        const ctx = contextService.getContext(executionId);
        seen.structured = ctx?.structuredOutputCache[nodeId] as unknown as
          Record<string, unknown> | undefined;
        seen.flat = ctx?.nodeOutputCache[nodeId];
        // 행 저장은 LLM 호출 전에 끝나 있어야 한다.
        seen.updateCalls = mockNodeExecutionRepo.update.mock.calls.length;
        return Promise.resolve({
          config: { mode: 'multi_turn' },
          output: { result: { message: 'next', messages: [], turnCount: 2 } },
          meta: {},
          status: 'waiting_for_input',
          _resumeState: { messages: [], turnCount: 2, model: 'gpt' },
        });
      });
      handlerRegistry.register(
        nodeType,
        {
          validate: () => ({ valid: true, errors: [] }),
          execute: jest.fn(),
          processMultiTurnMessage,
          endMultiTurnConversation: jest.fn(),
        } as unknown as NodeHandler,
        { kind: 'standard' },
      );
      return { seen, processMultiTurnMessage };
    };

    const runTurn = (
      node: Node,
      nodeExec: Record<string, unknown> | null,
      payload: unknown,
    ) =>
      orchestrator.processAiResumeTurn(
        { id: executionId, status: ExecutionStatus.RUNNING } as never,
        executionId,
        node,
        contextService.getContext(executionId) ??
          contextService.createContext(executionId, workflowId),
        nodeExec as never,
        turnResumeState,
        payload,
      );

    const userMessageReceivedAt = (): string | undefined => {
      const call = mockEventEmitter.emitExecution.mock.calls.find(
        (c) => c[1] === ExecutionEventType.USER_MESSAGE,
      );
      return (call?.[2] as { receivedAt?: string } | undefined)?.receivedAt;
    };

    it('AI 에이전트: 대기 행 outputData 를 이어 받아 사용자 메시지를 더한 resumed 스냅샷을 LLM 호출 전에 싣는다', async () => {
      const node = makeNode('node-resumed-agent', 'ai_agent');
      const { seen } = registerCapturingHandler('ai_agent', node.id);
      contextService.createContext(executionId, workflowId);
      driver.isCheckpointEligibleNodeType.mockReturnValue(true);
      driver.buildResumeCheckpoint.mockReturnValue({
        schemaVersion: 1,
        turnCount: 1,
      });
      const waitingOutputData = {
        config: { mode: 'multi_turn', model: 'gpt-4o', maxTurns: 20 },
        output: {
          result: {
            message: '무엇을 도와드릴까요?',
            messages: [{ role: 'assistant', content: '무엇을 도와드릴까요?' }],
            turnCount: 1,
          },
        },
        meta: {
          interactionType: 'ai_conversation',
          durationMs: 1200,
          contextInjection: { injectedCount: 2 },
          turnDebug: [{ turn: 1 }],
        },
        status: 'waiting_for_input',
        _resumeCheckpoint: { schemaVersion: 1 },
      };

      await runTurn(
        node,
        {
          id: 'ne-resumed-agent',
          startedAt: new Date(),
          outputData: waitingOutputData,
        },
        { type: 'ai_message', message: '환불 문의입니다' },
      );

      const receivedAt = userMessageReceivedAt();
      expect(typeof receivedAt).toBe('string');
      expect(seen.structured).toEqual({
        config: { mode: 'multi_turn', model: 'gpt-4o', maxTurns: 20 },
        output: {
          result: {
            message: '무엇을 도와드릴까요?',
            messages: [
              { role: 'assistant', content: '무엇을 도와드릴까요?' },
              { role: 'user', content: '환불 문의입니다' },
            ],
            turnCount: 1,
          },
          interaction: {
            type: 'message_received',
            data: { content: '환불 문의입니다', role: 'user' },
            // 같은 턴의 라이브 신호와 같은 값이다.
            receivedAt,
          },
        },
        // contextInjection 은 빼고 durationMs 는 0 이다.
        meta: {
          interactionType: 'ai_conversation',
          durationMs: 0,
          turnDebug: [{ turn: 1 }],
        },
        status: 'resumed',
        _resumeState: turnResumeState,
      });
      // 평면 캐시도 같은 tick 에 resumed 다.
      expect((seen.flat as { status?: unknown }).status).toBe('resumed');
      // 직전 대기 스냅샷 객체는 바꾸지 않는다.
      expect(waitingOutputData.output.result.messages).toHaveLength(1);
      expect(waitingOutputData.meta.contextInjection).toBeDefined();
      // LLM 응답(대기)이 오면 같은 칸을 덮는다.
      expect(
        contextService.getContext(executionId)?.structuredOutputCache[node.id]
          ?.status,
      ).toBe('waiting_for_input');

      // 행에도 저장한다. `_resumeState` 는 빼고 체크포인트를 싣는다.
      expect(seen.updateCalls).toBe(1);
      expect(driver.buildResumeCheckpoint).toHaveBeenCalledWith(
        turnResumeState,
      );
      const { _resumeState: _omit, ...expectedPersisted } =
        seen.structured as Record<string, unknown>;
      void _omit;
      expect(mockNodeExecutionRepo.update).toHaveBeenCalledTimes(1);
      expect(mockNodeExecutionRepo.update).toHaveBeenCalledWith(
        persistCriteria('ne-resumed-agent'),
        {
          outputData: {
            ...expectedPersisted,
            // 대화의 누적치를 더한다. 직전 대기 출력의 값이 있으면 그 값을 둔다.
            meta: {
              ...buildConversationMetaFromResumeState(turnResumeState),
              ...(expectedPersisted.meta as Record<string, unknown>),
            },
            _resumeCheckpoint: { schemaVersion: 1, turnCount: 1 },
          },
        },
      );
      // 턴 끝의 대기 저장이 재개 스냅샷 저장 뒤에 온다.
      expect(
        mockNodeExecutionRepo.update.mock.invocationCallOrder[0],
      ).toBeLessThan(mockNodeExecutionRepo.save.mock.invocationCallOrder[0]);
    });

    it('정보 추출기: 구조화 캐시의 직전 대기 스냅샷에서 output.partial 을 유지한다', async () => {
      const node = makeNode('node-resumed-extractor', 'information_extractor');
      const { seen } = registerCapturingHandler(
        'information_extractor',
        node.id,
      );
      contextService.createContext(executionId, workflowId);
      const partial = {
        extracted: { orderNumber: null, issueType: 'refund' },
        missingFields: ['orderNumber'],
        collectionRetryCount: 0,
      };
      contextService.setStructuredOutput(executionId, node.id, {
        config: { mode: 'multi_turn', maxCollectionRetries: 3 },
        output: {
          result: {
            messages: [
              { role: 'user', content: '환불 요청합니다.' },
              { role: 'assistant', content: '주문번호를 알려주세요.' },
            ],
          },
          partial,
        },
        meta: { interactionType: 'ai_conversation' },
        status: 'waiting_for_input',
      });

      await runTurn(
        node,
        // 구조화 캐시가 있으면 outputData 보다 먼저 본다.
        { id: 'ne-resumed-extractor', outputData: { config: { stale: true } } },
        { type: 'ai_message', message: 'ORD-12345 입니다' },
      );

      expect(seen.structured).toMatchObject({
        config: { mode: 'multi_turn', maxCollectionRetries: 3 },
        output: {
          result: {
            messages: [
              { role: 'user', content: '환불 요청합니다.' },
              { role: 'assistant', content: '주문번호를 알려주세요.' },
              { role: 'user', content: 'ORD-12345 입니다' },
            ],
          },
          partial,
          interaction: {
            type: 'message_received',
            data: { content: 'ORD-12345 입니다', role: 'user' },
            receivedAt: userMessageReceivedAt(),
          },
        },
        meta: { interactionType: 'ai_conversation', durationMs: 0 },
        status: 'resumed',
      });
    });

    it('AI 폼 제출(form_submitted): interaction 에 제출 값을 싣고 messages 는 그대로 둔다', async () => {
      const node = makeNode('node-resumed-form', 'ai_agent');
      const { seen } = registerCapturingHandler('ai_agent', node.id);
      contextService.createContext(executionId, workflowId);
      const messages = [
        { role: 'assistant', content: '아래 폼을 채워 주세요.' },
      ];

      await runTurn(
        node,
        {
          id: 'ne-resumed-form',
          outputData: {
            config: { mode: 'multi_turn' },
            output: {
              result: { messages },
              interaction: { type: 'form_preview', data: { fields: [] } },
            },
            meta: { interactionType: 'ai_form_render' },
            status: 'waiting_for_input',
          },
        },
        { type: 'form_submitted', formData: { email: 'a@example.com' } },
      );

      // 폼 제출은 라이브 신호를 내지 않는다.
      expect(userMessageReceivedAt()).toBeUndefined();
      const output = seen.structured?.output as Record<string, unknown>;
      expect(output.result).toEqual({ messages });
      expect(output.interaction).toEqual({
        type: 'form_submitted',
        data: { email: 'a@example.com' },
        receivedAt: expect.any(String),
      });
      // 폼을 제출하면 폼 입력을 더 기다리지 않으므로 대화 대기로 둔다.
      expect(seen.structured?.meta).toEqual({
        interactionType: 'ai_conversation',
        durationMs: 0,
      });
      expect(seen.structured?.status).toBe('resumed');
      // 체크포인트 대상이 아니면(기본 mock) 체크포인트 없이 저장한다.
      expect(driver.buildResumeCheckpoint).not.toHaveBeenCalled();
      const persisted = (
        mockNodeExecutionRepo.update.mock.calls[0] as [
          unknown,
          { outputData: Record<string, unknown> },
        ]
      )[1].outputData;
      expect(persisted).not.toHaveProperty('_resumeState');
      expect(persisted).not.toHaveProperty('_resumeCheckpoint');
      expect(persisted.meta).toEqual({
        ...buildConversationMetaFromResumeState(turnResumeState),
        interactionType: 'ai_conversation',
        durationMs: 0,
      });
    });

    it.each([
      ['누락', undefined],
      ['배열', ['x']],
      ['문자열', 'x'],
    ])(
      'AI 폼 제출의 formData 가 객체가 아니면(%s) data 는 빈 객체다',
      async (_label, formData) => {
        const node = makeNode('node-resumed-form-bad', 'ai_agent');
        const { seen } = registerCapturingHandler('ai_agent', node.id);
        contextService.createContext(executionId, workflowId);

        await runTurn(
          node,
          { id: 'ne-form-bad', outputData: null },
          {
            type: 'form_submitted',
            formData,
          },
        );

        expect(
          (seen.structured?.output as { interaction?: { data?: unknown } })
            .interaction?.data,
        ).toEqual({});
      },
    );

    it('직전 대기 스냅샷이 없으면 노드 설정에서 선언된 필드만 에코하고 사용자 메시지 하나로 시작한다', async () => {
      const node = makeNode('node-resumed-empty', 'ai_agent');
      const { seen } = registerCapturingHandler('ai_agent', node.id);
      contextService.createContext(executionId, workflowId);

      await runTurn(node, null, { type: 'ai_message', message: '안녕하세요' });

      // 대기 행이 없으면 저장하지 않는다.
      expect(mockNodeExecutionRepo.update).not.toHaveBeenCalled();

      expect(seen.structured).toEqual({
        config: expect.objectContaining({
          mode: 'multi_turn',
          model: 'gpt',
          systemPrompt: '친절하게',
        }) as unknown,
        output: {
          result: { messages: [{ role: 'user', content: '안녕하세요' }] },
          interaction: {
            type: 'message_received',
            data: { content: '안녕하세요', role: 'user' },
            receivedAt: userMessageReceivedAt(),
          },
        },
        meta: { interactionType: 'ai_conversation', durationMs: 0 },
        status: 'resumed',
        _resumeState: turnResumeState,
      });
      // 스키마에 없는 값은 싣지 않는다.
      expect(seen.structured?.config).not.toHaveProperty('apiKey');
    });

    it('turn 경계에서 취소를 관측하면 재개 스냅샷을 싣지 않는다', async () => {
      const node = makeNode('node-resumed-cancel', 'ai_agent');
      const { processMultiTurnMessage } = registerCapturingHandler(
        'ai_agent',
        node.id,
      );
      contextService.createContext(executionId, workflowId);
      driver.assertExecutionNotCancelled.mockRejectedValueOnce(
        new ExecutionCancelledError(executionId),
      );

      await expect(
        runTurn(
          node,
          { id: 'ne-resumed-cancel' },
          {
            type: 'ai_message',
            message: 'x',
          },
        ),
      ).rejects.toBeInstanceOf(ExecutionCancelledError);

      expect(processMultiTurnMessage).not.toHaveBeenCalled();
      expect(
        contextService.getContext(executionId)?.structuredOutputCache[node.id],
      ).toBeUndefined();
      expect(mockNodeExecutionRepo.update).not.toHaveBeenCalled();
    });

    it('행이 종결돼 저장 조건에 맞지 않으면(affected 0) 메모리의 outputData 를 바꾸지 않는다', async () => {
      const node = makeNode('node-resumed-terminal', 'ai_agent');
      const { processMultiTurnMessage } = registerCapturingHandler(
        'ai_agent',
        node.id,
      );
      contextService.createContext(executionId, workflowId);
      mockNodeExecutionRepo.update.mockResolvedValueOnce({ affected: 0 });
      const waitingOutputData = {
        output: { result: { messages: [] } },
        meta: { interactionType: 'ai_conversation' },
        status: 'waiting_for_input',
      };
      const nodeExec = {
        id: 'ne-resumed-terminal',
        outputData: waitingOutputData,
      };
      let outputDataAtHandler: unknown;
      processMultiTurnMessage.mockImplementationOnce(() => {
        outputDataAtHandler = nodeExec.outputData;
        return Promise.resolve({
          config: {},
          output: { result: { messages: [] } },
          meta: {},
          status: 'waiting_for_input',
          _resumeState: { messages: [] },
        });
      });

      await runTurn(node, nodeExec, { type: 'ai_message', message: 'x' });

      expect(mockNodeExecutionRepo.update).toHaveBeenCalledTimes(1);
      expect(outputDataAtHandler).toBe(waitingOutputData);
    });

    it('행 저장이 끝나기 전에는 LLM 을 부르지 않는다', async () => {
      const node = makeNode('node-resumed-order', 'ai_agent');
      const { processMultiTurnMessage } = registerCapturingHandler(
        'ai_agent',
        node.id,
      );
      contextService.createContext(executionId, workflowId);
      let release!: (v: { affected: number }) => void;
      mockNodeExecutionRepo.update.mockReturnValueOnce(
        new Promise((resolve) => {
          release = resolve;
        }),
      );

      const turn = runTurn(
        node,
        { id: 'ne-resumed-order', outputData: null },
        { type: 'ai_message', message: 'x' },
      );
      for (let i = 0; i < 5; i += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(mockNodeExecutionRepo.update).toHaveBeenCalledTimes(1);
      expect(processMultiTurnMessage).not.toHaveBeenCalled();

      release({ affected: 1 });
      await turn;
      expect(processMultiTurnMessage).toHaveBeenCalledTimes(1);
    });

    it('체크포인트 비대상 노드는 직전 대기 봉투의 _resumeCheckpoint 를 재개 행에 옮기지 않는다', async () => {
      const node = makeNode('node-resumed-ineligible', 'ai_agent');
      registerCapturingHandler('ai_agent', node.id);
      contextService.createContext(executionId, workflowId);
      driver.isCheckpointEligibleNodeType.mockReturnValue(false);

      await runTurn(
        node,
        {
          id: 'ne-resumed-ineligible',
          outputData: {
            config: { mode: 'multi_turn' },
            output: { result: { messages: [] } },
            meta: { interactionType: 'ai_conversation' },
            status: 'waiting_for_input',
            _resumeCheckpoint: { schemaVersion: 1, turnCount: 1 },
          },
        },
        { type: 'ai_message', message: 'x' },
      );

      const persisted = (
        mockNodeExecutionRepo.update.mock.calls[0] as [
          unknown,
          { outputData: Record<string, unknown> },
        ]
      )[1].outputData;
      // 스냅샷은 config · output · meta 만 이어 받는다. 비대상 타입은 rehydrate 하지 않는다.
      expect(persisted).not.toHaveProperty('_resumeCheckpoint');
      expect(driver.buildResumeCheckpoint).not.toHaveBeenCalled();
    });

    it('컨텍스트가 없으면 재개 스냅샷을 싣지 않고 행도 쓰지 않는다(새 throw 를 만들지 않는다)', async () => {
      const node = makeNode('node-resumed-noctx', 'ai_agent');
      registerCapturingHandler('ai_agent', node.id);
      const context = contextService.createContext(executionId, workflowId);
      // 컨텍스트 소실을 흉내 낸다. 가드가 없으면 setNodeOutputs 가 throw 한다.
      contextService.deleteContext(executionId);
      const setNodeOutputsSpy = jest.spyOn(contextService, 'setNodeOutputs');

      // 컨텍스트 소실 뒤의 기존 graceful 경로는 노드를 실패로 종결하며 그 오류를 던진다.
      // 스냅샷 쪽이 다른 오류(TypeError 등)를 새로 만들지 않아야 한다.
      await expect(
        orchestrator.processAiResumeTurn(
          { id: executionId, status: ExecutionStatus.RUNNING } as never,
          executionId,
          node,
          context,
          {
            id: 'ne-resumed-noctx',
            executionId,
            startedAt: new Date(),
            outputData: { status: 'waiting_for_input' },
          } as never,
          turnResumeState,
          { type: 'ai_message', message: 'x' },
        ),
      ).rejects.toThrow('AI Agent turn failed');

      expect(setNodeOutputsSpy).not.toHaveBeenCalled();

      expect(mockNodeExecutionRepo.update).not.toHaveBeenCalled();
    });

    it('행 저장이 실패해도 오류 로그만 남기고 LLM 호출로 이어 간다', async () => {
      const node = makeNode('node-resumed-dberr', 'ai_agent');
      const { processMultiTurnMessage, seen } = registerCapturingHandler(
        'ai_agent',
        node.id,
      );
      contextService.createContext(executionId, workflowId);
      mockNodeExecutionRepo.update.mockRejectedValueOnce(new Error('db down'));
      const errorSpy = jest
        .spyOn((orchestrator as unknown as { logger: Logger }).logger, 'error')
        .mockImplementation(() => undefined);

      await runTurn(
        node,
        { id: 'ne-resumed-dberr', executionId, outputData: null },
        { type: 'ai_message', message: 'x' },
      );

      expect(processMultiTurnMessage).toHaveBeenCalledTimes(1);
      // 메모리 캐시에는 실어 둔다.
      expect(seen.structured?.status).toBe('resumed');
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('failed to persist resumed snapshot'),
      );
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('db down'));
    });
  });

  // -------------------------------------------------------------------------
  // W2 (SUMMARY) — emitAiWaitingForInput 직접 단위 테스트. private 메서드이므로
  // `as unknown as` 캐스팅으로 호출하고, ai_form_render 분기 / checkpoint 조건부
  // 영속 / nodeExec=null graceful pass-through 를 가드한다. 어서션은 현재 구현
  // 본문(메서드 ~L344-476)의 실제 동작을 그대로 캡처한다.
  // -------------------------------------------------------------------------
  describe('emitAiWaitingForInput — 직접 단위 테스트 (W2)', () => {
    type EmitAiWaitingForInput = (
      savedExecution: unknown,
      executionId: string,
      node: Node,
      context: unknown,
      nodeExec: unknown,
      nodeOutput: Record<string, unknown>,
      resumeState: Record<string, unknown>,
    ) => Promise<void>;

    const aiNode: Partial<Node> = {
      id: 'node-wait',
      workflowId,
      type: 'ai_agent',
      category: NodeCategory.AI,
      label: 'Agent',
      config: { mode: 'multi_turn' },
    };

    const invoke = (
      context: { structuredOutputCache: Record<string, unknown> } & Record<
        string,
        unknown
      >,
      nodeExec: unknown,
      resumeState: Record<string, unknown>,
    ): Promise<void> =>
      (
        orchestrator as unknown as {
          emitAiWaitingForInput: EmitAiWaitingForInput;
        }
      ).emitAiWaitingForInput(
        { id: executionId, status: ExecutionStatus.RUNNING },
        executionId,
        aiNode as Node,
        context,
        nodeExec,
        {},
        resumeState,
      );

    // ai_form_render 분기 — structuredOutputCache.meta.interactionType ==
    // 'ai_form_render' 이고 resumeState.pendingFormToolCall 이 있으면, emit 의
    // top-level interactionType 과 conversationConfig.pendingFormToolCall 에
    // 반영된다.
    it('ai_form_render 분기 — pendingFormToolCall 동봉 + interactionType="ai_form_render"', async () => {
      const context = contextService.createContext(executionId, workflowId);
      const pendingFormToolCall = {
        toolCallId: 'tc-1',
        formConfig: { fields: [] },
      };
      context.structuredOutputCache[aiNode.id as string] = {
        config: { mode: 'multi_turn' },
        output: { result: { message: 'fill the form', messages: [] } },
        meta: { interactionType: 'ai_form_render' },
      } as never;

      await invoke(
        context as never,
        { id: 'ne-form' },
        { pendingFormToolCall, messages: [], turnCount: 1 },
      );

      const waitingCall = mockEventEmitter.emitExecution.mock.calls.find(
        (c) => c[1] === ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
      );
      expect(waitingCall).toBeDefined();
      const payload = waitingCall![2] as {
        interactionType: string;
        nodeOutput: {
          interactionType: string;
          conversationConfig: { pendingFormToolCall?: unknown };
        };
      };
      expect(payload.interactionType).toBe('ai_form_render');
      expect(payload.nodeOutput.interactionType).toBe('ai_form_render');
      expect(payload.nodeOutput.conversationConfig.pendingFormToolCall).toEqual(
        pendingFormToolCall,
      );
    });

    // NERV Task CLE-T-G4RZ2Y — 화면을 새로 열면 대기 이벤트를 받지 못하므로 프런트는 저장 출력의
    // `output.interaction` 에서 폼을 복원한다. 저장할 때 이 값이 빠지면 폼 자리에 대화 입력만 보인다.
    it('ai_form_render 첫 대기의 저장 출력에 output.interaction 이 남는다', async () => {
      const context = contextService.createContext(executionId, workflowId);
      const interaction = {
        type: 'ai_form_render',
        data: { toolCallId: 'tc-1', formConfig: { fields: [] } },
        receivedAt: '2026-12-20T00:00:00.000Z',
      };
      context.structuredOutputCache[aiNode.id as string] = {
        config: { mode: 'multi_turn' },
        output: {
          result: { message: 'fill the form', messages: [], turnCount: 1 },
          interaction,
        },
        meta: { interactionType: 'ai_form_render' },
        status: 'waiting_for_input',
      } as never;
      const nodeExec: { id: string; outputData?: Record<string, unknown> } = {
        id: 'ne-form-persist',
      };

      await invoke(context as never, nodeExec, {
        pendingFormToolCall: interaction.data,
        messages: [],
        turnCount: 1,
      });

      expect(nodeExec.outputData).toMatchObject({
        output: { result: { turnCount: 1 }, interaction },
        status: 'waiting_for_input',
      });
      expect(nodeExec.outputData).not.toHaveProperty('_resumeState');
    });

    // NERV Task CLE-T-3SMSHG — 첫 대기의 Turn 1 디버그는 최상위 `initialTurnDebug` 로 싣는다.
    // `nodeOutput.meta.turnDebug`(배열)와 같은 이름을 쓰지 않는다.
    it('첫 대기의 Turn 1 디버그는 initialTurnDebug 로 싣고 최상위 turnDebug 는 없다', async () => {
      const context = contextService.createContext(executionId, workflowId);
      context.structuredOutputCache[aiNode.id as string] = {
        config: {},
        output: { result: { message: 'hi', messages: [] } },
        meta: {},
      } as never;
      const turn1 = { llmCalls: [{ durationMs: 7 }] };

      await invoke(
        context as never,
        { id: 'ne-debug' },
        {
          messages: [],
          turnCount: 1,
          turnDebugHistory: [turn1],
          model: 'model-x',
          totalInputTokens: 3,
          totalOutputTokens: 4,
        },
      );

      const waitingCall = mockEventEmitter.emitExecution.mock.calls.find(
        (c) => c[1] === ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
      );
      const payload = waitingCall![2] as Record<string, unknown>;
      expect(payload.initialTurnDebug).toEqual({
        llmCalls: turn1,
        metadata: { model: 'model-x', inputTokens: 3, outputTokens: 4 },
      });
      expect(payload).not.toHaveProperty('turnDebug');
    });

    // checkpoint 조건부 영속 — checkpoint-ineligible 노드 타입이면
    // buildResumeCheckpoint 를 호출하지 않고 _resumeCheckpoint 도 set 하지 않는다.
    // (driver.isCheckpointEligibleNodeType mock 기본값 false).
    it('checkpoint 미대상 노드 타입 → buildResumeCheckpoint 미호출 + _resumeCheckpoint 미설정 + _resumeState strip', async () => {
      const context = contextService.createContext(executionId, workflowId);
      context.structuredOutputCache[aiNode.id as string] = {
        config: {},
        output: { result: { message: 'hi', messages: [] } },
        meta: {},
        _resumeState: { secret: 'x' },
      } as never;
      const nodeExec: { id: string; outputData?: Record<string, unknown> } = {
        id: 'ne-ckpt',
      };

      // 기본 mock 은 isCheckpointEligibleNodeType=false.
      await invoke(context as never, nodeExec, { messages: [], turnCount: 1 });

      expect(driver.isCheckpointEligibleNodeType).toHaveBeenCalledWith(
        'ai_agent',
      );
      expect(driver.buildResumeCheckpoint).not.toHaveBeenCalled();
      // 영속 outputData 에 _resumeState 는 strip, _resumeCheckpoint 도 없다.
      expect(nodeExec.outputData).toBeDefined();
      expect(nodeExec.outputData!._resumeState).toBeUndefined();
      expect(nodeExec.outputData!._resumeCheckpoint).toBeUndefined();
      // 상태 전이는 driver 경유로 1회.
      expect(driver.updateExecutionStatus).toHaveBeenCalledWith(
        { id: executionId, status: ExecutionStatus.RUNNING },
        ExecutionStatus.WAITING_FOR_INPUT,
        nodeExec,
      );
    });

    // nodeExec === null → graceful pass-through: nodeExec 영속 블록 전체 skip,
    // 단 stageDurableResumeSnapshot + updateExecutionStatus(undefined) + emit 은
    // 그대로 수행되고 nodeExecutionId 는 undefined 로 나간다.
    it('nodeExec=null → 영속 블록 skip + updateExecutionStatus(undefined) + emit 정상 (graceful pass-through)', async () => {
      const context = contextService.createContext(executionId, workflowId);
      context.structuredOutputCache[aiNode.id as string] = {
        config: {},
        output: { result: { message: 'hi', messages: [] } },
        meta: {},
      } as never;

      await invoke(context as never, null, { messages: [], turnCount: 1 });

      // checkpoint / save 경로 미진입.
      expect(driver.isCheckpointEligibleNodeType).not.toHaveBeenCalled();
      expect(mockNodeExecutionRepo.save).not.toHaveBeenCalled();
      // 상태 전이는 nodeExec 없이(undefined) 수행.
      expect(driver.stageDurableResumeSnapshot).toHaveBeenCalledTimes(1);
      expect(driver.updateExecutionStatus).toHaveBeenCalledWith(
        { id: executionId, status: ExecutionStatus.RUNNING },
        ExecutionStatus.WAITING_FOR_INPUT,
        undefined,
      );
      // waiting emit 의 nodeExecutionId 는 undefined.
      const waitingCall = mockEventEmitter.emitExecution.mock.calls.find(
        (c) => c[1] === ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
      );
      expect(waitingCall).toBeDefined();
      expect(
        (waitingCall![2] as { nodeExecutionId?: string }).nodeExecutionId,
      ).toBeUndefined();
    });
  });

  // CLE-T-ZJR3AF — AI 턴의 캐시 쓰기는 `setNodeOutputs(key, id, structured, flat)` 로 두 캐시를
  // 한 번에 쓴다. 라우팅 표지(`_selectedPort`)는 flat 에만 있고 구조화 `output`(= 다음 노드
  // `$input`)에는 섞이지 않아야 한다. 두 인자가 모두 unknown 계열이라 순서가 뒤바뀌어도 컴파일이
  // 통과하므로 경로마다 단언으로 고정한다. 표지는 핸들러가 선언한 `port` 만 따른다. 출력에 같은 이름의 키가
  // 있어도 쓰지 않는다(NERV Task CLE-T-TNNA2J).
  describe('캐시 쓰기 — _selectedPort 는 flat 에만 있고 구조화 output 에는 섞이지 않는다', () => {
    const portNode: Partial<Node> = {
      id: 'node-port',
      workflowId,
      type: 'ai_agent',
      category: NodeCategory.AI,
      label: 'Agent',
      config: { mode: 'multi_turn' },
    };
    /** 핸들러 출력에 들어 있는, 엔진 표지와 이름이 같은 데이터. */
    const LOOKALIKE = { _selectedPort: 'from-output' };

    const registerHandler = (
      overrides: Record<string, unknown>,
    ): NodeHandler => {
      const handler = {
        validate: () => ({ valid: true, errors: [] }),
        execute: jest.fn(),
        processMultiTurnMessage: jest.fn(),
        endMultiTurnConversation: jest.fn(),
        ...overrides,
      } as unknown as NodeHandler;
      // 오케스트레이터는 등록 metadata 를 읽지 않는다. `ai_conversation` 은
      // NodeTypeMetadata 의 blocking interaction 타입이 아니라서 넘기지 않는다.
      handlerRegistry.register('ai_agent', handler);
      return handler;
    };

    /** `port` 는 핸들러가 선언한 포트. 선언하지 않았으면 `undefined`. */
    const expectPortOnlyInFlat = (port: string | undefined) => {
      const ctx = contextService.getContext(executionId);
      const structured = ctx?.structuredOutputCache['node-port'];
      expect(structured?.port).toBe(port);
      expect(structured).not.toHaveProperty('_selectedPort');
      expect(structured?.output).toMatchObject(LOOKALIKE);
      const flat = ctx?.nodeOutputCache['node-port'];
      expect(flat).toHaveProperty('result');
      expect((flat as { _selectedPort?: string })._selectedPort).toBe(port);
    };

    const callHandleAiMessageTurn = () =>
      (
        orchestrator as unknown as {
          handleAiMessageTurn: (
            ...args: unknown[]
          ) => Promise<{ ended: boolean }>;
        }
      ).handleAiMessageTurn(
        executionId,
        executionId,
        portNode as Node,
        { source: 'ai_message', message: 'user message' },
        { messages: [], turnCount: 0 },
        { id: 'ne-port' },
      );

    it('다음 턴(waiting_for_input)에서 두 캐시의 표지 분리가 유지된다', async () => {
      registerHandler({
        processMultiTurnMessage: jest.fn().mockResolvedValue({
          config: { mode: 'multi_turn' },
          output: {
            result: { message: 'hi', messages: [], turnCount: 1 },
            ...LOOKALIKE,
          },
          meta: {},
          status: 'waiting_for_input',
          _resumeState: { messages: [], turnCount: 1, model: 'gpt' },
        }),
      });
      contextService.createContext(executionId, workflowId);

      await callHandleAiMessageTurn();

      expectPortOnlyInFlat(undefined);
    });

    // 포트를 선언하지 않은 출력에서도 이름이 같은 데이터를 포트로 읽지 않는다.
    it.each(['ended', undefined])(
      '핸들러가 대화를 끝낸(status ended) 턴에서 두 캐시의 표지 분리가 유지된다 (port %s)',
      async (port) => {
        registerHandler({
          processMultiTurnMessage: jest.fn().mockResolvedValue({
            config: { mode: 'multi_turn' },
            output: {
              result: { response: 'done', messages: [], turnCount: 2 },
              ...LOOKALIKE,
            },
            meta: {},
            port,
            status: 'ended',
          }),
        });
        contextService.createContext(executionId, workflowId);

        const result = await callHandleAiMessageTurn();

        expect(result.ended).toBe(true);
        expectPortOnlyInFlat(port);
      },
    );

    it.each(['ended', undefined])(
      '대화 종료(ai_end_conversation)에서 두 캐시의 표지 분리가 유지된다 (port %s)',
      async (port) => {
        registerHandler({
          endMultiTurnConversation: jest.fn(() => ({
            config: { mode: 'multi_turn' },
            output: { result: { message: 'bye' }, ...LOOKALIKE },
            meta: {},
            port,
            status: 'ended',
          })),
        });
        const context = contextService.createContext(executionId, workflowId);

        await orchestrator.processAiResumeTurn(
          { id: executionId, status: ExecutionStatus.RUNNING } as never,
          executionId,
          portNode as Node,
          context,
          {
            id: 'ne-port',
            nodeId: 'node-port',
            startedAt: new Date(),
          } as never,
          { messages: [], turnCount: 1 },
          { type: 'ai_end_conversation' },
        );

        expectPortOnlyInFlat(port);
      },
    );

    it.each(['error', undefined])(
      '턴 에러 종결에서 두 캐시의 표지 분리가 유지된다 (port %s)',
      async (port) => {
        registerHandler({
          processMultiTurnMessage: jest
            .fn()
            .mockRejectedValue(new Error('llm down')),
          endMultiTurnConversation: jest.fn(() => ({
            config: { mode: 'multi_turn' },
            output: { result: { message: '' }, ...LOOKALIKE },
            meta: {},
            port,
            status: 'error',
          })),
        });
        contextService.createContext(executionId, workflowId);

        const result = await callHandleAiMessageTurn();

        expect(result.ended).toBe(true);
        expectPortOnlyInFlat(port);
      },
    );
  });
});

// ---------------------------------------------------------------------------
// 순수 변환 헬퍼 — execution-engine.service 에 정의돼 있으나 AI 멀티턴 emit
// 변환 도메인이므로 본 spec 에 모은다 (C-1 step2 relocate). 구현은 엔진 파일에
// 그대로 잔류하며 export 만 된다.
// ---------------------------------------------------------------------------
describe('buildConversationMetaFromResumeState', () => {
  it('exposes turnDebug + ragSources from _resumeState for frontend References / LLM Usage tabs', () => {
    const turnEntry = {
      turnIndex: 1,
      llmCalls: [],
      totalDurationMs: 100,
      ragSources: [
        { chunkId: 'c1', documentId: 'd1', documentName: 'doc.md', score: 0.9 },
      ],
      ragDiagnostics: {
        attempted: true,
        searchedKbCount: 1,
        queriesUsed: ['q'],
        resultCount: 1,
      },
    };
    const meta = buildConversationMetaFromResumeState({
      model: 'gpt-4o',
      totalInputTokens: 100,
      totalOutputTokens: 50,
      totalThinkingTokens: 5,
      toolCalls: 1,
      ragSources: [
        { chunkId: 'c1', documentId: 'd1', documentName: 'doc.md', score: 0.9 },
      ],
      ragLastDiagnostics: {
        attempted: true,
        searchedKbCount: 1,
        queriesUsed: ['q'],
        resultCount: 1,
      },
      turnDebugHistory: [turnEntry],
    });

    expect(meta).toEqual({
      interactionType: 'ai_conversation',
      model: 'gpt-4o',
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      thinkingTokens: 5,
      toolCalls: 1,
      ragSources: [
        { chunkId: 'c1', documentId: 'd1', documentName: 'doc.md', score: 0.9 },
      ],
      ragDiagnostics: {
        attempted: true,
        searchedKbCount: 1,
        queriesUsed: ['q'],
        resultCount: 1,
      },
      turnDebug: [turnEntry],
    });
  });

  it('returns safe defaults when state lacks accumulators (initial waiting before first user message)', () => {
    const meta = buildConversationMetaFromResumeState({ model: 'gpt-4o' });
    expect(meta).toMatchObject({
      interactionType: 'ai_conversation',
      model: 'gpt-4o',
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      thinkingTokens: 0,
      toolCalls: 0,
      ragSources: [],
      turnDebug: [],
    });
    // ragLastDiagnostics 가 없으면 ragDiagnostics 도 undefined — frontend 에서
    // null 가드로 처리.
    expect(meta.ragDiagnostics).toBeUndefined();
  });
});

describe('buildAiMessageDebugFromResumeState', () => {
  // spec/5-system/6-websocket-protocol.md §4.4 — execution.ai_message
  it('extracts llmCalls and durationMs from the last turn entry', () => {
    const lastTurn = {
      turnIndex: 2,
      llmCalls: [
        {
          requestPayload: { messages: [] },
          responsePayload: { content: 'a' },
          durationMs: 100,
        },
        {
          requestPayload: { messages: [] },
          responsePayload: { content: 'b' },
          durationMs: 200,
        },
      ],
      totalDurationMs: 300,
    };
    const debug = buildAiMessageDebugFromResumeState({
      turnDebugHistory: [
        { turnIndex: 1, llmCalls: [], totalDurationMs: 50 },
        lastTurn,
      ],
    });
    expect(debug).toEqual({
      llmCalls: lastTurn.llmCalls,
      durationMs: 300,
    });
  });

  // spec/5-system/6-websocket-protocol.md §4.4 — llmCalls[].startedAt/finishedAt
  // 절대 발생 시각이 payload 로 전파돼야 어시스턴트 turn 발생 시각을 표시할 수 있다.
  it('carries per-call startedAt/finishedAt through to the payload', () => {
    const lastTurn = {
      turnIndex: 1,
      llmCalls: [
        {
          requestPayload: {},
          responsePayload: { content: 'a' },
          durationMs: 100,
          startedAt: '2026-05-10T06:42:01.500Z',
          finishedAt: '2026-05-10T06:42:01.600Z',
        },
      ],
      totalDurationMs: 100,
    };
    const debug = buildAiMessageDebugFromResumeState({
      turnDebugHistory: [lastTurn],
    });
    expect(debug.llmCalls?.[0]).toMatchObject({
      startedAt: '2026-05-10T06:42:01.500Z',
      finishedAt: '2026-05-10T06:42:01.600Z',
    });
  });

  it('preserves multi-call llm sequence for tool-loop turns', () => {
    const llmCalls = [
      {
        requestPayload: { tool: 1 },
        responsePayload: { content: '' },
        durationMs: 80,
      },
      {
        requestPayload: { tool: 2 },
        responsePayload: { content: '' },
        durationMs: 90,
      },
      {
        requestPayload: { tool: 3 },
        responsePayload: { content: 'final' },
        durationMs: 120,
      },
    ];
    const debug = buildAiMessageDebugFromResumeState({
      turnDebugHistory: [{ turnIndex: 1, llmCalls, totalDurationMs: 290 }],
    });
    expect(debug.llmCalls).toEqual(llmCalls);
    expect(debug.llmCalls).toHaveLength(3);
    expect(debug.durationMs).toBe(290);
  });

  it('returns empty object when turnDebugHistory is missing (initial waiting)', () => {
    const debug = buildAiMessageDebugFromResumeState({ model: 'gpt-4o' });
    expect(debug).toEqual({});
  });

  it('returns empty object when turnDebugHistory is an empty array', () => {
    const debug = buildAiMessageDebugFromResumeState({ turnDebugHistory: [] });
    expect(debug).toEqual({});
  });

  it('omits llmCalls field when the last turn entry has none', () => {
    const debug = buildAiMessageDebugFromResumeState({
      turnDebugHistory: [{ turnIndex: 1, totalDurationMs: 50 }],
    });
    expect(debug.llmCalls).toBeUndefined();
    expect(debug.durationMs).toBe(50);
  });

  it('emits an empty array when the last turn has llmCalls: []', () => {
    const debug = buildAiMessageDebugFromResumeState({
      turnDebugHistory: [{ turnIndex: 1, llmCalls: [], totalDurationMs: 0 }],
    });
    // []는 의도된 값(이번 턴에 LLM 호출이 0건)이므로 보존한다 — undefined와
    // 의미가 다르다.
    expect(debug.llmCalls).toEqual([]);
    expect(debug.durationMs).toBe(0);
  });

  it('drops llmCalls when the field is non-array (defensive against legacy null)', () => {
    const debug = buildAiMessageDebugFromResumeState({
      turnDebugHistory: [
        // Array.isArray rejects null / undefined / non-array values
        { turnIndex: 1, llmCalls: null, totalDurationMs: 50 },
      ],
    });
    expect(debug.llmCalls).toBeUndefined();
    expect(debug.durationMs).toBe(50);
  });
});

// WARN #22 — 단위 테스트 신설.
//
// `buildConversationConfigFromOutput` 은 핸들러 출력 (handler 의 raw output)
// 을 WS `execution.waiting_for_input` payload 의 `conversationConfig` 으로
// 변환한다. spec/5-system/4-execution-engine.md §1.3 의 multi-turn 컨트랙트
// 일부로, system 메시지 필터링 / partial 필드 선택적 전파 등 비자명한 변환을
// 포함한다.
//
// D6 (2026-05-17) — 대화 필드는 `output.result.*` 단일 경로. 옛 top-level
// `output.message` / `.messages` / `.turnCount` / `.maxTurns` 는 폐기됐고,
// `partial.*` (info-extractor 부분 수집) 만 top-level 유지.
describe('buildConversationConfigFromOutput', () => {
  it('returns defaults when output is undefined', () => {
    const conv = buildConversationConfigFromOutput(undefined);
    expect(conv).toEqual({
      message: '',
      turnCount: 0,
      messages: [],
    });
  });

  it('returns defaults when output is empty', () => {
    const conv = buildConversationConfigFromOutput({});
    expect(conv).toEqual({
      message: '',
      turnCount: 0,
      messages: [],
    });
  });

  it('echoes message and turnCount from output.result', () => {
    const conv = buildConversationConfigFromOutput({
      result: { message: 'hello', turnCount: 3 },
    });
    expect(conv.message).toBe('hello');
    expect(conv.turnCount).toBe(3);
  });

  it('filters system role messages (CONVENTIONS — system 메시지는 client 미노출)', () => {
    const conv = buildConversationConfigFromOutput({
      result: {
        messages: [
          { role: 'system', content: 'You are helpful' },
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: 'hello' },
          { role: 'system', content: 'reset' },
        ],
      },
    });
    // Each non-system message gets `source: 'live'` backfilled per
    // spec/5-system/6-websocket-protocol.md §4.4.6 (default when handler
    // didn't tag the push site explicitly).
    expect(conv.messages).toEqual([
      { role: 'user', content: 'hi', source: 'live' },
      { role: 'assistant', content: 'hello', source: 'live' },
    ]);
  });

  it("preserves explicit source: 'injected' from ConversationThread injection (§4.4.6)", () => {
    const conv = buildConversationConfigFromOutput({
      result: {
        messages: [
          { role: 'system', content: 'You are helpful' },
          {
            role: 'user',
            content: '[from Template] start',
            source: 'injected',
          },
          { role: 'user', content: 'live message', source: 'live' },
          { role: 'assistant', content: 'response' }, // unmarked → backfilled
        ],
      },
    });
    expect(conv.messages).toEqual([
      {
        role: 'user',
        content: '[from Template] start',
        source: 'injected',
      },
      { role: 'user', content: 'live message', source: 'live' },
      { role: 'assistant', content: 'response', source: 'live' },
    ]);
  });

  it("preserves existing source: 'live' as-is (no double-wrap)", () => {
    const original = { role: 'user', content: 'hi', source: 'live' };
    const conv = buildConversationConfigFromOutput({
      result: { messages: [original] },
    });
    // Backfill must short-circuit on already-marked items so identity is
    // preserved (no needless object allocations on hot paths).
    expect(conv.messages[0]).toBe(original);
  });

  it('returns empty messages array unchanged', () => {
    const conv = buildConversationConfigFromOutput({
      result: { messages: [] },
    });
    expect(conv.messages).toEqual([]);
  });

  it('handles a multi-turn mixed sequence (system stripped, injected preserved, live backfilled)', () => {
    const conv = buildConversationConfigFromOutput({
      result: {
        messages: [
          { role: 'system', content: 'You are helpful' },
          {
            role: 'user',
            content: '[from Form] name=Alice',
            source: 'injected',
          },
          {
            role: 'assistant',
            content: '[from PrevAgent] Welcome',
            source: 'injected',
          },
          { role: 'user', content: '실제 메시지' },
          { role: 'assistant', content: '응답' },
        ],
      },
    });
    expect(conv.messages).toHaveLength(4);
    expect(conv.messages[0].source).toBe('injected');
    expect(conv.messages[1].source).toBe('injected');
    expect(conv.messages[2].source).toBe('live');
    expect(conv.messages[3].source).toBe('live');
  });

  it('includes maxTurns from config echo only when present (decision C-1)', () => {
    // maxTurns 는 output.result 가 아니라 config echo (2번째 인자) 에서 읽는다.
    const withMax = buildConversationConfigFromOutput({}, { maxTurns: 5 });
    expect(withMax.maxTurns).toBe(5);
    // output.result.maxTurns 는 더 이상 읽지 않는다.
    const ignoredFromResult = buildConversationConfigFromOutput({
      result: { maxTurns: 5 },
    });
    expect(ignoredFromResult).not.toHaveProperty('maxTurns');
    const without = buildConversationConfigFromOutput({});
    expect(without).not.toHaveProperty('maxTurns');
  });

  it('propagates partial.extracted / missingFields / collectionRetryCount only when present', () => {
    const conv = buildConversationConfigFromOutput({
      partial: {
        extracted: { name: 'Alice' },
        missingFields: ['email'],
        collectionRetryCount: 2,
      },
    });
    expect(conv.extracted).toEqual({ name: 'Alice' });
    expect(conv.missingFields).toEqual(['email']);
    expect(conv.collectionRetryCount).toBe(2);
  });

  it('omits partial fields when undefined (no key pollution)', () => {
    const conv = buildConversationConfigFromOutput({
      partial: { extracted: { name: 'Bob' } },
    });
    expect(conv.extracted).toEqual({ name: 'Bob' });
    expect(conv).not.toHaveProperty('missingFields');
    expect(conv).not.toHaveProperty('collectionRetryCount');
  });

  it('handles missing partial gracefully', () => {
    const conv = buildConversationConfigFromOutput({
      result: { message: 'hi' },
    });
    expect(conv.message).toBe('hi');
    expect(conv).not.toHaveProperty('extracted');
    expect(conv).not.toHaveProperty('missingFields');
  });

  // D6 회귀 차단 — 옛 top-level shape (`output.message` / `.messages` /
  // `.turnCount` / `.maxTurns`) 은 더 이상 인식되지 않는다. 핸들러가 옛
  // shape 으로 회귀했을 때 빈 conversationConfig 가 emit 되어 사용자에게
  // assistant 응답이 전달되지 않던 회귀를 차단한다 (D6 동기화).
  it('ignores legacy top-level message/messages/turnCount/maxTurns (D6 정합)', () => {
    const conv = buildConversationConfigFromOutput({
      message: 'legacy-msg',
      messages: [{ role: 'assistant', content: 'legacy' }],
      turnCount: 99,
      maxTurns: 42,
    });
    expect(conv.message).toBe('');
    expect(conv.messages).toEqual([]);
    expect(conv.turnCount).toBe(0);
    expect(conv).not.toHaveProperty('maxTurns');
  });
});

describe('buildAiMessageDebugFromResumeState — null/mutation guards', () => {
  it('returns empty object when turnDebugHistory is null', () => {
    const debug = buildAiMessageDebugFromResumeState({
      turnDebugHistory: null,
    });
    expect(debug).toEqual({});
  });

  it('shallow-copies llmCalls so later mutation of resumeState cannot retroactively change a buffered emit', () => {
    const llmCalls: Array<{
      requestPayload: Record<string, unknown>;
      responsePayload: Record<string, unknown>;
      durationMs: number;
    }> = [{ requestPayload: { a: 1 }, responsePayload: {}, durationMs: 10 }];
    const state = {
      turnDebugHistory: [{ turnIndex: 1, llmCalls, totalDurationMs: 10 }],
    };
    const debug = buildAiMessageDebugFromResumeState(state);
    // simulate the next turn pushing a new call into the source array
    llmCalls.push({
      requestPayload: { b: 2 },
      responsePayload: {},
      durationMs: 20,
    });
    expect(debug.llmCalls).toHaveLength(1);
  });
});
