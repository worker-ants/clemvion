import { ExecutionEngineService } from './execution-engine.service';
import { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import { NodeCategory } from '../nodes/entities/node.entity';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
import {
  ExecutionEventType,
  NodeEventType,
} from '../websocket/websocket-events.types';
import { PARK_RELEASED } from '../../shared/execution-resume/process-turn-result';
import { mockOutput } from './__test__/mock-output';
import {
  type Graph,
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
 * 에러 처리 정책 「기본 출력 사용」(`use_default_output`)으로 끝난 노드.
 * 정본은 `CLE-NODE-ERROR` 「1. 에러 처리 정책 다섯 가지」 의 3번이다.
 */
describe('기본 출력으로 끝난 노드', () => {
  let h: EngineServiceHarness;
  let service: ExecutionEngineService;
  let handlerRegistry: NodeHandlerRegistry;
  let park: jest.SpyInstance;
  let next: jest.Mock;
  let other: jest.Mock;
  let onError: jest.Mock;

  /** `boom` 이 실패하고 `out` · `other` · `error` 세 포트에 다음 노드가 하나씩 이어진다. */
  const graphWith = (defaultOutput: unknown): Graph => ({
    nodes: [
      graphNode('src', 'src', {}, { category: NodeCategory.TRIGGER }),
      graphNode('boom', 'boom', {
        errorHandling: { policy: 'use_default_output', defaultOutput },
      }),
      graphNode('next', 'next'),
      graphNode('other', 'other'),
      graphNode('onError', 'on_error'),
    ],
    edges: [
      graphEdge('src', 'out', 'boom'),
      graphEdge('boom', 'out', 'next'),
      graphEdge('boom', 'other', 'other'),
      graphEdge('boom', 'error', 'onError'),
    ],
  });

  const run = async (graph: Graph): Promise<void> => {
    armGraphs(h, { [workflowId]: graph });
    await service.execute(workflowId, {}, { workspaceId: 'ws-1' });
    for (let i = 0; i < 20; i++) await flushPromises();
  };

  const executionEvents = (): unknown[] =>
    h.mockWebsocketService.emitExecutionEvent.mock.calls.map(
      (c: unknown[]) => c[1],
    );

  const lastRowOf = (nodeId: string): Partial<NodeExecution> | undefined =>
    (h.mockNodeExecutionRepo.save.mock.calls as [Partial<NodeExecution>][])
      .filter(([row]) => row.nodeId === nodeId)
      .at(-1)?.[0];

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    ({ service, handlerRegistry } = h);
    registerHandler(handlerRegistry, 'src', () =>
      Promise.resolve(mockOutput({})),
    );
    registerHandler(handlerRegistry, 'boom', () =>
      Promise.reject(new Error('외부 서버가 답하지 않는다')),
    );
    const echo = (type: string): jest.Mock =>
      registerHandler(handlerRegistry, type, (input) =>
        Promise.resolve(mockOutput(input)),
      );
    next = echo('next');
    other = echo('other');
    onError = echo('on_error');
    park = jest
      .spyOn(
        service as unknown as { dispatchParkEntry: () => Promise<unknown> },
        'dispatchParkEntry',
      )
      .mockResolvedValue(PARK_RELEASED);
  });

  it.each([
    ['평범한 객체', { answer: 1 }],
    ['입력 대기 모양', { status: 'waiting_for_input', answer: 1 }],
    ['고른 포트가 든 모양', { _selectedPort: 'other', answer: 1 }],
    ['에러 포트를 고른 모양', { _selectedPort: 'error', answer: 1 }],
    ['port 가 든 모양', { port: 'other', answer: 1 }],
    ['핸들러 출력 모양', { config: {}, output: { answer: 1 }, port: 'other' }],
    [
      '핸들러 출력 모양의 대기',
      { config: {}, output: { answer: 1 }, status: 'waiting_for_input' },
    ],
    ['배열', [1, 2]],
    ['문자열', '없음'],
    ['null', null],
  ])(
    '기본 출력이 %s 이어도 대기하지 않고 error 를 뺀 연결선을 모두 연다',
    async (_name, defaultOutput) => {
      await run(graphWith(defaultOutput));

      expect(park).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledTimes(1);
      expect(other).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();
      expect(executionEvents()).toContain(
        ExecutionEventType.EXECUTION_COMPLETED,
      );
      expect(lastRowOf('boom')?.status).toBe(NodeExecutionStatus.COMPLETED);
    },
  );

  it('완료 이벤트에 원래 에러를 실어 보내고 노드 행에도 남긴다', async () => {
    await run(graphWith({ answer: 1 }));

    const events = nodeEventsOf(h, NodeEventType.NODE_COMPLETED, 'boom');
    expect(events).toHaveLength(1);
    expect(lastRowOf('boom')).toMatchObject({
      status: NodeExecutionStatus.COMPLETED,
      outputData: { answer: 1 },
      error: { message: '외부 서버가 답하지 않는다' },
    });
    expect(events[0]).toMatchObject({
      output: { answer: 1 },
      error: '외부 서버가 답하지 않는다',
    });
  });

  it('성공한 노드의 완료 이벤트에는 에러가 없다', async () => {
    await run(graphWith({ answer: 1 }));

    const [done] = nodeEventsOf(h, NodeEventType.NODE_COMPLETED, 'next');
    expect(done).not.toHaveProperty('error');
  });

  it('다음 노드는 엔진 제어 필드와 같은 이름의 키까지 그대로 받는다', async () => {
    const defaultOutput = { status: 'waiting_for_input', answer: 1 };
    await run(graphWith(defaultOutput));

    expect(next.mock.calls[0][0]).toEqual(defaultOutput);
  });
});

/** 끝난 노드의 출력에는 사용자 데이터가 담기므로 엔진 제어 필드와 이름이 같은 키가 들어 있을 수 있다. */
describe('핸들러가 선언하지 않은 제어 필드', () => {
  it.each([
    ['status', { status: 'waiting_for_input', a: 1 }],
    ['_selectedPort', { _selectedPort: 'other', a: 1 }],
  ])(
    '출력 데이터의 %s 로 대기하거나 포트를 고르지 않는다',
    async (_n, output) => {
      const h = await createEngineServiceHarness();
      const echo = (type: string): jest.Mock =>
        registerHandler(h.handlerRegistry, type, (input) =>
          Promise.resolve(mockOutput(input)),
        );
      registerHandler(h.handlerRegistry, 'src', () =>
        Promise.resolve(mockOutput({})),
      );
      registerHandler(h.handlerRegistry, 'ok', () =>
        Promise.resolve(mockOutput(output)),
      );
      const [next, other] = [echo('next'), echo('other')];
      const park = jest
        .spyOn(
          h.service as unknown as { dispatchParkEntry: () => Promise<unknown> },
          'dispatchParkEntry',
        )
        .mockResolvedValue(PARK_RELEASED);
      armGraphs(h, {
        [workflowId]: {
          nodes: [
            graphNode('src', 'src', {}, { category: NodeCategory.TRIGGER }),
            graphNode('ok', 'ok'),
            graphNode('next', 'next'),
            graphNode('other', 'other'),
          ],
          edges: [
            graphEdge('src', 'out', 'ok'),
            graphEdge('ok', 'out', 'next'),
            graphEdge('ok', 'other', 'other'),
          ],
        },
      });
      await h.service.execute(workflowId, {}, { workspaceId: 'ws-1' });
      for (let i = 0; i < 20; i++) await flushPromises();

      expect(park).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledTimes(1);
      expect(next.mock.calls[0][0]).toEqual(output);
      expect(other).toHaveBeenCalledTimes(1);
    },
  );
});
