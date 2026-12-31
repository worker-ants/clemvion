import { FindOperator } from 'typeorm';
import { Node, NodeCategory } from '../../nodes/entities/node.entity';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../../node-executions/entities/node-execution.entity';
import { ExecutionStatus } from '../../executions/entities/execution.entity';
import { ExecutionEventType } from '../../websocket/websocket-events.types';
import { CALL_STACK_SCHEMA_VERSION } from '../../../shared/execution-resume/resume-call-stack.types';
import { WorkflowHandler } from '../../../nodes/flow/workflow/workflow.handler';
import { mockOutput } from '../__test__/mock-output';
import { type Graph, armGraphs, registerHandler } from './engine-spec-helpers';
import { graphNode } from './graph-fixtures';
import {
  createEngineServiceHarness,
  executionId,
  workflowId,
} from './engine-service-harness';

export const SUB_WF = 'sub-wf';

export const trigger = (id: string, wf: string): Partial<Node> =>
  graphNode(
    id,
    'manual_trigger',
    {},
    { category: NodeCategory.TRIGGER, workflowId: wf },
  );
export const call = (id: string): Partial<Node> =>
  graphNode(id, 'workflow', { workflowId: SUB_WF, mode: 'sync' });
export const inSub = (id: string, type: string): Partial<Node> =>
  graphNode(id, type, {}, { workflowId: SUB_WF });

/** 메인에서 기다리는 자리까지의 호출. 바깥 호출부터 `[서브 워크플로우, 호출한 노드]` 로 적는다. */
export const callStackOf = (...calls: [wf: string, invoker: string][]) => ({
  version: CALL_STACK_SCHEMA_VERSION,
  frames: calls.map(([wf, invokerNodeId], i) => ({
    workflowId: wf,
    invokerNodeId,
    recursionDepth: i + 1,
  })),
});

export type StoredRowsHarness = Awaited<
  ReturnType<typeof createStoredRowsHarness>
>;

/**
 * 끝난 행과 대기 행을 DB 에 둔 채 실행을 이어 가는 하네스. `manual_trigger` · `background` · `route` · `step` 은 불린
 * 순서를 `ran` 에 남기고, `form` · `buttons` 는 불리면 실패한다.
 */
export async function createStoredRowsHarness() {
  const h = await createEngineServiceHarness();
  const rows: NodeExecution[] = [];
  /** 이어 간 뒤 핸들러가 불린 노드. */
  const ran: string[] = [];
  /** 그 노드가 마지막으로 받은 입력. */
  const inputs: Record<string, unknown> = {};

  const row = (
    id: string,
    nodeId: string,
    over: Partial<NodeExecution> & { port?: string } = {},
  ): void => {
    const { port, ...rest } = over;
    rows.push({
      id,
      executionId,
      nodeId,
      parentNodeExecutionId: null,
      status: NodeExecutionStatus.COMPLETED,
      // 뒤에 넣은 행이 더 늦다.
      startedAt: new Date(Date.UTC(2026, 0, 1) + rows.length * 1000),
      outputData: {
        config: {},
        output: { by: id },
        ...(port ? { port } : {}),
      },
      ...rest,
    } as unknown as NodeExecution);
  };
  const waitingRow = (
    id: string,
    nodeId: string,
    over: Partial<NodeExecution> = {},
  ): void =>
    row(id, nodeId, {
      status: NodeExecutionStatus.WAITING_FOR_INPUT,
      outputData: {
        config: {},
        output: {},
        status: 'waiting_for_input',
        meta: { interactionType: 'form' },
      },
      ...over,
    });
  const rowOf = (id: string): NodeExecution =>
    rows.find((r) => r.id === id) as NodeExecution;

  /** 조회 조건을 그대로 적용한다. 값 하나 · `In` · `IsNull` 을 읽는다. */
  const matches = (value: unknown, condition: unknown): boolean => {
    if (!(condition instanceof FindOperator)) return value === condition;
    if (condition.type === 'isNull') return value === null;
    if (condition.type === 'in')
      return (condition.value as unknown[]).includes(value);
    throw new Error(`처리하지 않는 조건: ${condition.type}`);
  };

  const armRows = (): void => {
    const select = (where: Record<string, unknown>): NodeExecution[] =>
      rows
        .filter((r) =>
          Object.entries(where).every(([key, condition]) =>
            matches(r[key as keyof NodeExecution], condition),
          ),
        )
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
    type Query = { where: Record<string, unknown> };
    h.mockNodeExecutionRepo.find.mockImplementation(({ where }: Query) =>
      Promise.resolve(select(where)),
    );
    h.mockNodeExecutionRepo.findOne.mockImplementation(({ where }: Query) =>
      Promise.resolve(select(where)[0] ?? null),
    );
    h.mockNodeExecutionRepo.findOneBy = jest.fn(
      (where: Record<string, unknown>) =>
        Promise.resolve(select(where)[0] ?? null),
    );
    h.mockNodeExecutionRepo.update = jest.fn(
      (where: Record<string, unknown>, patch: Partial<NodeExecution>) => {
        const found = select(where);
        for (const r of found) Object.assign(r, patch);
        return Promise.resolve({ affected: found.length });
      },
    );
  };

  const armNodes = (graphs: Record<string, Graph>): void => {
    armGraphs(h, graphs);
    const nodes = Object.values(graphs).flatMap((g) => g.nodes);
    h.mockNodeRepo.findOneBy.mockImplementation(({ id }: { id: string }) =>
      Promise.resolve(nodes.find((n) => n.id === id) ?? null),
    );
    h.mockNodeRepo.find.mockImplementation(
      ({ where }: { where: { id: unknown; type: unknown } }) =>
        Promise.resolve(
          nodes.filter(
            (n) => matches(n.id, where.id) && matches(n.type, where.type),
          ),
        ),
    );
  };

  const armExecution = (
    status: ExecutionStatus,
    resumeCallStack: unknown = null,
  ): void => {
    armRows();
    h.dbExecutionStatus = status;
    h.mockExecutionRepo.findOneBy.mockImplementation(() =>
      Promise.resolve({
        id: executionId,
        workflowId,
        status: h.dbExecutionStatus,
        startedAt: new Date(),
        // 실패했는데 끝난 시각이 없으면 재시도 턴이 도는 중으로 읽힌다.
        finishedAt:
          h.dbExecutionStatus === ExecutionStatus.FAILED ? new Date() : null,
        recursionDepth: 0,
        inputData: {},
        resumeCallStack,
      }),
    );
  };
  const expectCompleted = (): void =>
    expect(
      h.mockWebsocketService.emitExecutionEvent.mock.calls.map(
        (c: unknown[]) => c[1],
      ),
    ).toContain(ExecutionEventType.EXECUTION_COMPLETED);

  /** `waitingId` 행에서 기다리는 실행에 입력을 보낸다. 다시 입력을 기다리게 되는 대화에 쓴다. */
  const send = async (
    waitingId: string,
    payload: unknown,
    resumeCallStack: unknown = null,
  ): Promise<void> => {
    armExecution(ExecutionStatus.WAITING_FOR_INPUT, resumeCallStack);
    await h.service.applyContinuation(executionId, waitingId, payload);
  };

  /** 메인이 `waitingId` 행에서 기다리는 실행을 재개한다. */
  const resume = async (
    waitingId: string,
    payload: unknown = { type: 'form_submitted', formData: { ok: true } },
    resumeCallStack: unknown = null,
  ): Promise<void> => {
    await send(waitingId, payload, resumeCallStack);
    expectCompleted();
  };

  /** 서버가 멈춘 실행을 다시 돌린다. 실행 중이던 행은 실제 마감처럼 실패로 바꾼다. */
  const redrive = async (): Promise<void> => {
    armExecution(ExecutionStatus.RUNNING);
    const engine = h.service as unknown as {
      failOrphanRunningNodeExecutions: (id: string) => Promise<void>;
      redriveStuckExecution: (id: string) => Promise<void>;
    };
    jest
      .spyOn(engine, 'failOrphanRunningNodeExecutions')
      .mockImplementation(() => {
        for (const r of rows) {
          if (r.status !== NodeExecutionStatus.RUNNING) continue;
          r.status = NodeExecutionStatus.FAILED;
          r.outputData = null;
        }
        return Promise.resolve();
      });
    await engine.redriveStuckExecution(executionId);
    expectCompleted();
  };

  for (const type of ['manual_trigger', 'background', 'route', 'step']) {
    registerHandler(h.handlerRegistry, type, (input, _config, context) => {
      const nodeId = context.nodeId as string;
      ran.push(nodeId);
      inputs[nodeId] = input;
      return Promise.resolve(mockOutput({}));
    });
  }
  h.handlerRegistry.register('workflow', new WorkflowHandler(h.service));
  const rerun = () =>
    Promise.reject(new Error('재개한 대기 노드는 다시 실행하지 않는다'));
  registerHandler(h.handlerRegistry, 'form', rerun, {
    kind: 'blocking',
    interaction: 'form',
  });
  registerHandler(h.handlerRegistry, 'buttons', rerun);

  return {
    h,
    rows,
    ran,
    inputs,
    row,
    waitingRow,
    rowOf,
    armNodes,
    armExecution,
    send,
    resume,
    redrive,
  };
}
