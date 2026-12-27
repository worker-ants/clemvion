import { Logger } from '@nestjs/common';
import {
  FIRST_TURN_INPUT_FIELD,
  type FirstTurnInput,
} from '../../nodes/core/first-turn-input';
import type { NodeHandler } from '../../nodes/core/node-handler.interface';
import { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import { attachTurnErrorOutput } from '../../nodes/core/turn-error-output';
import {
  attachEndedApprovals,
  attachWaitingApprovals,
} from '../../nodes/ai/sop-agent/sop-agent-approval';
import { SOP_NO_REPLY_FIELD } from '../../nodes/ai/sop-agent/sop-agent-prompts';
import { PARK_RELEASED } from '../../shared/execution-resume/process-turn-result';
import { ExecutionStatus } from '../executions/entities/execution.entity';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import {
  createInitialSopRunnerState,
  type SopTurnApprovals,
} from '../sop/runner';
import type { SopApprovalSignalRow } from '../sop/approval/sop-approval-request.store';
import { ExecutionEventType } from '../websocket/websocket-events.types';
import {
  approvedSignal,
  makeSopApprovalManager,
} from './__test-utils__/sop-approval-manager';
import { AiTurnOrchestrator } from './ai-turn-orchestrator.service';
import { ExecutionContextService } from './context/execution-context.service';
import type { AiTurnEngineDriver } from './engine-driver.interface';
import { ExecutionCancelledError } from './workflow-errors';

const EXECUTION_ID = 'exec-1';
const NODE_EXECUTION_ID = 'ne-1';

const SOP_NODE = {
  id: 'node-sop',
  workflowId: 'wf-1',
  type: 'sop_agent',
  category: NodeCategory.AI,
  label: 'SOP',
  config: {},
} as unknown as Node;

const RESUME_STATE = {
  executionId: EXECUTION_ID,
  nodeExecutionId: NODE_EXECUTION_ID,
  nodeId: SOP_NODE.id,
  workspaceId: 'ws-1',
  messages: [],
  turnCount: 1,
};

const REQUESTED: SopTurnApprovals = {
  requested: [
    {
      approvalRequestId: 'apr-1',
      bookId: 'book-1',
      bookVersion: 3,
      caseId: 'case-1',
      actionId: 'action-1',
      action: {
        procedureId: 'return-request',
        procedureLabel: '반품 신청',
        toolContractId: 'create_return',
        toolLabel: '반품 접수',
        effect: 'create',
        api: null,
        params: [],
        checks: [],
      },
      approverRole: 'editor',
      timeoutHours: 24,
    },
  ],
  settled: [],
};
const SETTLED: SopTurnApprovals = {
  requested: [],
  settled: [{ approvalRequestId: 'apr-1', result: 'executed' }],
};

const waiting = (approvals?: SopTurnApprovals, extra: object = {}) => {
  const state = createInitialSopRunnerState();
  return attachWaitingApprovals(
    {
      config: {},
      output: { result: { message: '담당자가 확인하고 있어요.' } },
      meta: {},
      status: 'waiting_for_input',
      _resumeState: { messages: [], turnCount: 2 },
      ...extra,
    },
    RESUME_STATE,
    { approvals, before: state, after: state },
  );
};

const ended = (approvals?: SopTurnApprovals, result: object = {}) =>
  attachEndedApprovals(
    {
      config: {},
      output: { result: { message: '상담을 마칩니다.', ...result } },
      meta: {},
      port: 'completed',
      status: 'ended',
    },
    RESUME_STATE,
    approvals,
  );

describe('AiTurnOrchestrator — 고객 요청 승인 (CLE-SOP-APPROVAL 「저장과 반영」)', () => {
  let registry: NodeHandlerRegistry;
  let contexts: ExecutionContextService;
  let driver: jest.Mocked<AiTurnEngineDriver>;
  let orchestrator: AiTurnOrchestrator;
  let manager: ReturnType<typeof makeSopApprovalManager>;
  let notifyCreated: jest.Mock;
  let emitExecution: jest.Mock;
  let emitNode: jest.Mock;
  let rowUpdate: jest.Mock;
  let rowSave: jest.Mock;
  let turn: jest.Mock;

  const build = (signal: SopApprovalSignalRow | null = null): void => {
    registry = new NodeHandlerRegistry();
    contexts = new ExecutionContextService();
    manager = makeSopApprovalManager(signal);
    // 엔진은 노드 실행을 저장한 트랜잭션에서 넘겨받은 쓰기를 이어서 돌린다.
    driver = {
      updateExecutionStatus: jest.fn(
        async (_e: unknown, _s: unknown, _n: unknown, _o: unknown, write) => {
          await (write as ((m: unknown) => Promise<void>) | undefined)?.(
            manager,
          );
          return true;
        },
      ),
      tryLockActiveExecutionAndSaveNodeExec: jest.fn(
        async (_id: unknown, _n: unknown, _o: unknown, write) => {
          await (write as ((m: unknown) => Promise<void>) | undefined)?.(
            manager,
          );
          return true;
        },
      ),
      assertExecutionNotCancelled: jest.fn().mockResolvedValue(undefined),
      stageDurableResumeSnapshot: jest.fn(),
      saveDurableResumeSnapshot: jest.fn().mockResolvedValue(undefined),
      buildResumeCheckpoint: jest.fn().mockReturnValue(undefined),
      isCheckpointEligibleNodeType: jest.fn().mockReturnValue(false),
      contextKeyOf: jest.fn(
        (c: { _contextKey?: string; executionId: string }) =>
          c._contextKey ?? c.executionId,
      ),
      applyPortSelection: jest.fn((o: unknown) => o),
      markNodeCancelled: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<AiTurnEngineDriver>;
    notifyCreated = jest.fn().mockResolvedValue(undefined);
    emitExecution = jest.fn().mockResolvedValue(undefined);
    emitNode = jest.fn().mockResolvedValue(undefined);
    rowUpdate = jest.fn().mockResolvedValue({ affected: 1 });
    rowSave = jest.fn((row: unknown) => Promise.resolve(row));
    orchestrator = new AiTurnOrchestrator(
      registry,
      contexts,
      { emitExecution, emitNode, emitSopTrace: jest.fn() } as never,
      {
        save: rowSave,
        update: rowUpdate,
        findOne: jest.fn().mockResolvedValue(nodeExecRow()),
        manager,
      } as never,
      driver,
      { notifyCreated } as never,
    );
  };

  const nodeExecRow = (): Record<string, unknown> => ({
    id: NODE_EXECUTION_ID,
    executionId: EXECUTION_ID,
    nodeId: SOP_NODE.id,
    startedAt: new Date(),
  });

  const register = (type: string, result: unknown): void => {
    turn = jest.fn(() =>
      result instanceof Error
        ? Promise.reject(result)
        : Promise.resolve(result),
    );
    registry.register(
      type,
      {
        validate: () => ({ valid: true, errors: [] }),
        execute: jest.fn(),
        processMultiTurnMessage: turn,
        endMultiTurnConversation: jest.fn(() => ended()),
      } as unknown as NodeHandler,
      { kind: 'standard' },
    );
  };

  const run = (
    payload: unknown,
    options: {
      node?: Node;
      nodeExec?: Record<string, unknown> | null;
      retry?: boolean;
    } = {},
  ) => {
    const { node = SOP_NODE, nodeExec = nodeExecRow(), retry } = options;
    return orchestrator.processAiResumeTurn(
      { id: EXECUTION_ID, status: ExecutionStatus.RUNNING } as never,
      EXECUTION_ID,
      node,
      contexts.createContext(EXECUTION_ID, 'wf-1'),
      nodeExec as never,
      { ...RESUME_STATE },
      payload,
      retry ? { allowRetryReentry: true } : undefined,
    );
  };

  const MESSAGE = { type: 'ai_message', message: '네, 진행해 주세요' };
  const DECISION = { type: 'sop_approval', approvalRequestId: 'apr-1' };
  const emitted = (type: ExecutionEventType) =>
    emitExecution.mock.calls.filter(([, t]) => t === type);

  beforeEach(() => build());
  afterEach(() => jest.restoreAllMocks());

  describe('턴 저장', () => {
    it('추적 행이 없는 턴도 승인 요청을 재대기 저장과 같은 트랜잭션에 넣고 커밋된 뒤 담당자에게 알린다', async () => {
      register('sop_agent', waiting(REQUESTED));

      await expect(run(MESSAGE)).resolves.toBe(PARK_RELEASED);

      // 체크포인트만 먼저 저장하면 요청 없이 기다리는 대기가 남을 수 있다.
      expect(rowSave).not.toHaveBeenCalled();
      expect(manager.requested()).toEqual([
        expect.arrayContaining(['apr-1', EXECUTION_ID, NODE_EXECUTION_ID]),
      ]);
      expect(manager.closed()).toEqual([]);
      expect(notifyCreated).toHaveBeenCalledTimes(1);
      expect(notifyCreated).toHaveBeenCalledWith(['apr-1']);
      expect(notifyCreated.mock.invocationCallOrder[0]).toBeGreaterThan(
        driver.updateExecutionStatus.mock.invocationCallOrder[0],
      );
    });

    it('서브 워크플로우로 이어받은 첫 턴의 승인 요청도 저장한다', async () => {
      register('sop_agent', waiting(REQUESTED));
      const context = contexts.createContext(EXECUTION_ID, 'wf-1');
      const first: FirstTurnInput = { message: MESSAGE.message };
      const output = {
        ...waiting(),
        _resumeState: { ...RESUME_STATE, [FIRST_TURN_INPUT_FIELD]: first },
      };
      context.nodeOutputCache[SOP_NODE.id] = output;
      context.structuredOutputCache[SOP_NODE.id] = output as never;

      await orchestrator.waitForAiConversation(
        { id: EXECUTION_ID, status: ExecutionStatus.RUNNING } as never,
        EXECUTION_ID,
        SOP_NODE,
        context,
      );

      expect(manager.requested()).toHaveLength(1);
      expect(notifyCreated).toHaveBeenCalledWith(['apr-1']);
    });

    it('알림이 끝나기를 기다리지 않고 고객에게 답한다', async () => {
      register('sop_agent', waiting(REQUESTED));
      notifyCreated.mockReturnValue(new Promise(() => undefined));

      await run(MESSAGE);

      expect(emitted(ExecutionEventType.AI_MESSAGE)).toHaveLength(1);
      expect(
        emitted(ExecutionEventType.EXECUTION_WAITING_FOR_INPUT),
      ).toHaveLength(1);
    });

    it('재대기가 동시 취소에 막히면 알리지 않는다', async () => {
      register('sop_agent', waiting(REQUESTED));
      driver.updateExecutionStatus.mockResolvedValueOnce(false);

      await expect(run(MESSAGE)).rejects.toBeInstanceOf(
        ExecutionCancelledError,
      );

      expect(notifyCreated).not.toHaveBeenCalled();
    });

    it('승인 요청과 상관없는 턴은 저장에 조회를 더하지 않는다', async () => {
      register('sop_agent', waiting());

      await run(MESSAGE);

      expect(driver.updateExecutionStatus.mock.calls[0][4]).toBeUndefined();
      expect(manager.query).not.toHaveBeenCalled();
      expect(notifyCreated).not.toHaveBeenCalled();
    });

    it('노드 실행 행이 없는데 새 승인 요청이 있으면 기다리라고 답하지 않고 던진다', async () => {
      register('sop_agent', waiting(REQUESTED));

      await expect(run(MESSAGE, { nodeExec: null })).rejects.toThrow(
        'SOP approval request cannot be saved',
      );

      expect(emitted(ExecutionEventType.AI_MESSAGE)).toEqual([]);
      expect(notifyCreated).not.toHaveBeenCalled();
    });
  });

  describe('노드가 끝나는 턴', () => {
    const closed = approvedSignal({ status: 'closed', decidedAt: null });
    const cases = () => [
      {
        caseId: 'case-1',
        approval: {
          approvalRequestId: 'apr-1',
          status: 'pending',
          decidedAt: null,
          result: null,
        },
      },
    ];

    it('저장한 뒤 남은 요청을 닫고 알리지 않으며 출력에는 닫은 뒤의 값을 남긴다', async () => {
      build(closed);
      register('sop_agent', ended(REQUESTED, { cases: cases() }));
      const nodeExec = nodeExecRow();

      await run(MESSAGE, { nodeExec });

      const order = manager.query.mock.calls.map(([sql]) => sql);
      const at = (part: string) => order.findIndex((s) => s.includes(part));
      expect(at('INSERT INTO sop_approval_request')).toBeGreaterThanOrEqual(0);
      expect(at("SET status = 'closed'")).toBeGreaterThan(
        at('INSERT INTO sop_approval_request'),
      );
      expect(notifyCreated).not.toHaveBeenCalled();

      const approval = expect.objectContaining({ status: 'closed' }) as unknown;
      const withClosed = expect.objectContaining({
        output: expect.objectContaining({
          result: expect.objectContaining({
            cases: [expect.objectContaining({ approval })],
          }) as unknown,
        }) as unknown,
      }) as unknown;
      expect(nodeExec.outputData).toEqual(withClosed);
      expect(manager.update).toHaveBeenCalledWith(
        expect.anything(),
        { id: NODE_EXECUTION_ID },
        { outputData: withClosed },
      );
      // 다음 노드와 완료 이벤트도 같은 값을 본다.
      expect(
        contexts.getContext(EXECUTION_ID)?.structuredOutputCache[SOP_NODE.id],
      ).toEqual(withClosed);
      const completed = emitNode.mock.calls.find(
        ([, , type]) => type === 'execution.node.completed',
      ) as unknown[];
      expect(JSON.stringify(completed)).toContain('"status":"closed"');
      expect(JSON.stringify(completed)).not.toContain('"status":"pending"');
    });

    it('대화 종료 명령으로 끝나도 남은 요청을 닫는다', async () => {
      register('sop_agent', waiting());

      await run({ type: 'ai_end_conversation' });

      expect(manager.closed()).toHaveLength(1);
    });

    it('에러로 끝난 턴은 반영한 결정만 적고 남은 요청을 닫는다', async () => {
      const failure = Object.assign(new Error('SOP turn failed'), {
        code: 'LLM_RATE_LIMIT',
      });
      register(
        'sop_agent',
        attachTurnErrorOutput(failure, {
          output: { ...ended(SETTLED), port: 'error' },
          hasReply: false,
        }),
      );

      await expect(run(DECISION)).rejects.toThrow();

      expect(manager.settled()).toEqual([['apr-1', EXECUTION_ID, 'executed']]);
      expect(manager.requested()).toEqual([]);
      expect(manager.closed()).toHaveLength(1);
    });

    it('준비된 출력 없이 실패한 턴도 남은 요청을 닫는다', async () => {
      register('sop_agent', new Error('boom'));

      await expect(run(MESSAGE)).rejects.toThrow();

      expect(manager.closed()).toHaveLength(1);
    });

    it('모델을 기다리는 동안 실행 맥락이 사라진 턴도 남은 요청을 닫는다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      register('sop_agent', waiting());
      turn.mockImplementation(() => {
        contexts.deleteContext(EXECUTION_ID);
        return Promise.resolve(waiting());
      });

      await expect(run(MESSAGE)).rejects.toThrow();

      expect(manager.closed()).toHaveLength(1);
    });

    it('SOP 노드가 아니면 노드 마감에 닫기를 넘기지 않는다', async () => {
      const node = { ...SOP_NODE, type: 'ai_agent' } as Node;
      register('ai_agent', {
        config: {},
        output: { result: { message: 'bye' } },
        meta: {},
        port: 'ended',
        status: 'ended',
      });

      await run(MESSAGE, { node });

      const calls = driver.tryLockActiveExecutionAndSaveNodeExec.mock.calls;
      expect(calls).toHaveLength(1);
      expect(calls[0][3]).toBeUndefined();
      expect(manager.query).not.toHaveBeenCalled();
    });
  });

  describe('결정 턴', () => {
    it('저장된 결정을 읽어 핸들러에 넘기고 고객이 한 말로 보내지 않는다', async () => {
      build(approvedSignal({ customerMessage: '오늘 안에 처리할게요.' }));
      register('sop_agent', waiting(SETTLED));

      await expect(run(DECISION)).resolves.toBe(PARK_RELEASED);

      expect(turn).toHaveBeenCalledWith('apr-1', expect.anything(), {
        source: 'sop_approval',
        approval: {
          approvalRequestId: 'apr-1',
          decision: 'approved',
          customerMessage: '오늘 안에 처리할게요.',
        },
      });
      expect(emitted(ExecutionEventType.USER_MESSAGE)).toEqual([]);
      expect(emitted(ExecutionEventType.AI_MESSAGE)).toHaveLength(1);
      expect(manager.settled()).toEqual([['apr-1', EXECUTION_ID, 'executed']]);
    });

    it('재개 스냅샷에는 승인 요청 ID 만 남긴다', async () => {
      build(approvedSignal({ customerMessage: '오늘 안에 처리할게요.' }));
      register('sop_agent', waiting(SETTLED));

      await run(DECISION);

      const [, { outputData }] = rowUpdate.mock.calls[0] as [
        unknown,
        { outputData: { output: { interaction: unknown } } },
      ];
      expect(outputData.output.interaction).toEqual({
        type: 'approval_decided',
        data: { approvalRequestId: 'apr-1' },
        receivedAt: expect.any(String) as string,
      });
    });

    it('고객에게 알릴 글이 없으면 응답 이벤트 없이 대기만 다시 보낸다', async () => {
      build(approvedSignal());
      register('sop_agent', waiting(SETTLED, { [SOP_NO_REPLY_FIELD]: true }));

      await run(DECISION);

      expect(emitted(ExecutionEventType.AI_MESSAGE)).toEqual([]);
      expect(
        emitted(ExecutionEventType.EXECUTION_WAITING_FOR_INPUT),
      ).toHaveLength(1);
    });

    it.each([
      ['요청이 없음', null],
      ['아직 결정 전', approvedSignal({ status: 'pending' })],
      ['닫힘', approvedSignal({ status: 'closed' })],
      ['이미 반영함', approvedSignal({ appliedAt: new Date() })],
      ['다른 실행의 요청', approvedSignal({ executionId: 'exec-2' })],
      ['다른 노드의 요청', approvedSignal({ nodeId: 'node-other' })],
    ])('%s 이면 결정을 넘기지 않는다', async (_name, signal) => {
      build(signal);
      register('sop_agent', waiting());

      await run(DECISION);

      expect(turn).toHaveBeenCalledWith('apr-1', expect.anything(), {
        source: 'sop_approval',
      });
    });

    it('재시도 턴은 이미 반영한 결정도 다시 넘긴다', async () => {
      build(approvedSignal({ appliedAt: new Date(), result: 'executed' }));
      register('sop_agent', waiting(SETTLED));

      await run(DECISION, { retry: true });

      expect(turn).toHaveBeenCalledWith('apr-1', expect.anything(), {
        source: 'sop_approval',
        approval: { approvalRequestId: 'apr-1', decision: 'approved' },
      });
    });

    it('SOP 노드가 아니면 턴을 돌리지 않고 대기로 되돌린다', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      build(approvedSignal());
      register('ai_agent', waiting());

      await expect(
        run(DECISION, { node: { ...SOP_NODE, type: 'ai_agent' } as Node }),
      ).resolves.toBe(PARK_RELEASED);

      expect(turn).not.toHaveBeenCalled();
      expect(manager.query).not.toHaveBeenCalled();
    });
  });
});
