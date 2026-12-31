import { WorkflowHandler } from '../../nodes/flow/workflow/workflow.handler';
import { NodeCategory } from '../nodes/entities/node.entity';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
import {
  armGraphs,
  registerHandler,
  type Graph,
} from './__test-utils__/engine-spec-helpers';
import {
  createEngineServiceHarness,
  flushPromises,
  workflowId,
  type EngineServiceHarness,
} from './__test-utils__/engine-service-harness';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import { mockOutput } from './__test__/mock-output';

const MID_WF = 'mid-wf';
const SUB_WF = 'sub-wf';

/** 첫 진입에서 다시 시도할 수 있는 에러로 끝난 노드. 재개한 턴의 에러는 `ai-turn-orchestrator.service.spec.ts` 가 본다. */
describe('다시 시도할 상태에 적는 호출 깊이', () => {
  let h: EngineServiceHarness;

  const trigger = (id: string, type = 'manual_trigger') =>
    graphNode(id, type, {}, { category: NodeCategory.TRIGGER });
  const call = (id: string, target: string) =>
    graphNode(id, 'workflow', { workflowId: target, mode: 'sync' });
  /** `trig → node` 두 노드짜리 그래프 */
  const twoNodes = (
    trig: ReturnType<typeof trigger>,
    node: ReturnType<typeof graphNode>,
  ): Graph => ({
    nodes: [trig, node],
    edges: [graphEdge(trig.id!, 'out', node.id!)],
  });
  const failing = () => graphNode('ai', 'fails');

  /** `ai` 노드의 마지막 저장 값에 남은 재시도 상태 */
  const storedState = async (
    graphs: Record<string, Graph>,
  ): Promise<unknown> => {
    armGraphs(h, graphs);
    await h.service.execute(workflowId, {}, { workspaceId: 'ws-1' });
    for (let i = 0; i < 20; i++) await flushPromises();
    const saved = (
      h.mockNodeExecutionRepo.save.mock.calls as [Partial<NodeExecution>][]
    ).filter(([row]) => row.nodeId === 'ai');
    const row = saved.at(-1)?.[0];
    expect(row?.status).toBe(NodeExecutionStatus.FAILED);
    return row?.outputData?._retryState;
  };

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    const { handlerRegistry, service } = h;
    handlerRegistry.register('workflow', new WorkflowHandler(service));
    registerHandler(handlerRegistry, 'manual_trigger', () =>
      Promise.resolve(mockOutput({})),
    );
    registerHandler(handlerRegistry, 'fails', () =>
      Promise.resolve({
        config: {},
        output: {
          error: {
            code: 'LLM_RATE_LIMIT',
            message: '429',
            details: { retryable: true },
          },
        },
        port: 'error',
        status: 'ended',
        _retryState: { lastUserMessage: 'hi' },
      }),
    );
  });

  it('맨 바깥 노드면 0 이다', async () => {
    expect(
      await storedState({
        [workflowId]: twoNodes(trigger('top-trig'), failing()),
      }),
    ).toEqual({ lastUserMessage: 'hi', callDepth: 0 });
  });

  it('서브 워크플로우를 두 번 거쳐 들어간 노드면 2 다', async () => {
    expect(
      await storedState({
        [workflowId]: twoNodes(trigger('top-trig'), call('to-mid', MID_WF)),
        [MID_WF]: twoNodes(trigger('mid-trig'), call('to-sub', SUB_WF)),
        [SUB_WF]: twoNodes(trigger('sub-trig'), failing()),
      }),
    ).toEqual({ lastUserMessage: 'hi', callDepth: 2 });
  });
});
