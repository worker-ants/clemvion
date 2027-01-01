import { ExecutionEngineService } from './execution-engine.service';
import { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import {
  ExecutionEventType,
  NodeEventType,
} from '../websocket/websocket-events.types';
import { ForEachHandler } from '../../nodes/logic/foreach/foreach.handler';
import { ParallelHandler } from '../../nodes/logic/parallel/parallel.handler';
import { mockOutput } from './__test__/mock-output';
import {
  armGraphs,
  nodeEventsOf,
  registerHandler,
} from './__test-utils__/engine-spec-helpers';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import {
  type EngineServiceHarness,
  createEngineServiceHarness,
  flushPromises,
  workflowId,
} from './__test-utils__/engine-service-harness';

/**
 * 컨테이너 본문에 늘 입력을 기다리는 노드(`blocking`)가 있으면 첫 회차 전에 실패한다(NERV Task CLE-T-2YDAQQ).
 * 정본은 `CLE-EXEC-CONTAINER` 「본문 제약」이다. 판정 규칙의 갈래는 `graph/parallel-precheck.spec.ts` 가 본다.
 */
describe('컨테이너 본문의 입력 대기 노드 사전 검사', () => {
  const FORM_ERROR =
    'CONTAINER_INVALID_CHILD: Blocking node "문의 받기" inside container "바깥" is not supported.';

  let h: EngineServiceHarness;
  let service: ExecutionEngineService;
  let handlerRegistry: NodeHandlerRegistry;
  let before: jest.Mock;
  let form: jest.Mock;
  let sink: jest.Mock;

  const body = (id: string, type: string, over: Partial<Node> = {}) =>
    graphNode(id, type, {}, { containerId: 'box', ...over });

  const run = async (
    errorPolicy: string,
    formOver: Partial<Node> = {},
  ): Promise<void> => {
    armGraphs(h, {
      [workflowId]: {
        nodes: [
          graphNode('src', 'src', {}, { category: NodeCategory.TRIGGER }),
          graphNode(
            'box',
            'foreach',
            { arrayField: 'items', errorPolicy },
            { label: '바깥' },
          ),
          body('before', 'before'),
          body('f', 'form_like', { label: '문의 받기', ...formOver }),
          graphNode('sink', 'sink'),
        ],
        edges: [
          graphEdge('src', 'out', 'box'),
          graphEdge('box', 'body', 'before'),
          graphEdge('before', 'out', 'f'),
          graphEdge('before', 'out', 'box', { targetPort: 'emit' }),
          graphEdge('box', 'done', 'sink'),
        ],
      },
    });
    await service.execute(workflowId, {}, { workspaceId: 'ws-1' });
    for (let i = 0; i < 20; i++) await flushPromises();
  };

  const executionEvents = (): unknown[] =>
    h.mockWebsocketService.emitExecutionEvent.mock.calls.map(
      (c: unknown[]) => c[1],
    );

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    ({ service, handlerRegistry } = h);
    handlerRegistry.register('foreach', new ForEachHandler(), {
      kind: 'container',
    });
    handlerRegistry.register('parallel', new ParallelHandler(), {
      kind: 'parallel',
    });
    const register = registerHandler.bind(null, handlerRegistry);
    register('src', () => Promise.resolve(mockOutput({ items: [1, 2] })));
    before = register('before', (input) => Promise.resolve(mockOutput(input)));
    form = register(
      'form_like',
      () => Promise.resolve(mockOutput({}, { status: 'waiting_for_input' })),
      { kind: 'blocking', interaction: 'form' },
    );
    sink = register('sink', (input) => Promise.resolve(mockOutput(input)));
  });

  it.each(['stop', 'skip', 'continue'])(
    'errorPolicy=%s 여도 본문 노드를 하나도 돌리지 않고 실행이 실패한다',
    async (errorPolicy) => {
      await run(errorPolicy);

      expect(before).not.toHaveBeenCalled();
      expect(form).not.toHaveBeenCalled();
      expect(sink).not.toHaveBeenCalled();
      const failed = nodeEventsOf(h, NodeEventType.NODE_FAILED, 'box');
      expect(failed).toHaveLength(1);
      expect(failed[0].error).toContain(FORM_ERROR);
      expect(executionEvents()).toContain(ExecutionEventType.EXECUTION_FAILED);
    },
  );

  it('PARALLEL_ENGINE=off 여도 같은 검사를 한다', async () => {
    (
      service as unknown as { parallelEngineFlagOnce: string }
    ).parallelEngineFlagOnce = 'off';

    await run('continue');

    expect(before).not.toHaveBeenCalled();
    expect(executionEvents()).toContain(ExecutionEventType.EXECUTION_FAILED);
  });

  it('비활성 입력 대기 노드는 막지 않고 회차를 모두 돈다', async () => {
    await run('stop', { isDisabled: true });

    expect(before).toHaveBeenCalledTimes(2);
    expect(form).not.toHaveBeenCalled();
    expect(sink).toHaveBeenCalledTimes(1);
    expect(executionEvents()).toContain(ExecutionEventType.EXECUTION_COMPLETED);
  });
});
