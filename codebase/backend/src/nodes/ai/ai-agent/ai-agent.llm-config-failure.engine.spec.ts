/**
 * LLM 설정을 조회하지 못한 AI 에이전트를 실제 엔진으로 돌린다. `error` 포트로 돌려준 실패에는 노드의 에러 처리 정책이
 * 걸리지 않는다. 근거: NERV `CLE-NODE-ERROR` 「`error` 포트로 돌려준 실패에 정책을 걸지 않는다」.
 */
import {
  armGraphs,
  registerHandler,
} from '../../../modules/execution-engine/__test-utils__/engine-spec-helpers';
import {
  createEngineServiceHarness,
  type EngineServiceHarness,
  flushPromises,
  workflowId,
} from '../../../modules/execution-engine/__test-utils__/engine-service-harness';
import {
  graphEdge,
  graphNode,
} from '../../../modules/execution-engine/__test-utils__/graph-fixtures';
import { mockOutput } from '../../../modules/execution-engine/__test__/mock-output';
import { ConversationThreadService } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import { NodeCategory } from '../../../modules/nodes/entities/node.entity';
import { ExecutionEventType } from '../../../modules/websocket/websocket-events.types';
import { AiAgentHandler } from './ai-agent.handler';

describe('LLM 설정을 조회하지 못한 AI 에이전트와 에러 처리 정책', () => {
  let h: EngineServiceHarness;
  let resolveConfig: jest.Mock;
  let next: jest.Mock;
  let onError: jest.Mock;

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    resolveConfig = jest.fn().mockRejectedValue(new Error('Model not found'));
    registerHandler(h.handlerRegistry, 'src', () =>
      Promise.resolve(mockOutput({})),
    );
    h.handlerRegistry.register(
      'ai_agent',
      new AiAgentHandler(
        { chat: jest.fn(), resolveConfig } as never,
        [],
        { emitExecution: jest.fn() } as never,
        new ConversationThreadService(),
      ),
    );
    const echo = (type: string): jest.Mock =>
      registerHandler(h.handlerRegistry, type, (input) =>
        Promise.resolve(mockOutput(input)),
      );
    next = echo('next');
    onError = echo('on_error');
  });

  const run = async (
    errorHandling: Record<string, unknown> | undefined,
    withErrorEdge: boolean,
  ) => {
    armGraphs(h, {
      [workflowId]: {
        nodes: [
          graphNode('src', 'src', {}, { category: NodeCategory.TRIGGER }),
          graphNode('agent', 'ai_agent', {
            mode: 'single_turn',
            llmConfigId: 'cfg-1',
            userPrompt: '배송은요?',
            ...(errorHandling ? { errorHandling } : {}),
          }),
          graphNode('next', 'next'),
          graphNode('onError', 'on_error'),
        ],
        edges: [
          graphEdge('src', 'out', 'agent'),
          graphEdge('agent', 'out', 'next'),
          ...(withErrorEdge ? [graphEdge('agent', 'error', 'onError')] : []),
        ],
      },
    });
    await h.service.execute(workflowId, {}, { workspaceId: 'ws-1' });
    for (let i = 0; i < 20; i++) await flushPromises();
    return h.mockWebsocketService.emitExecutionEvent.mock.calls as [
      string,
      ExecutionEventType,
      Record<string, unknown>,
    ][];
  };

  const POLICIES: [string, Record<string, unknown> | undefined][] = [
    ['정책 없음', undefined],
    [
      'retry',
      { policy: 'retry', retryConfig: { maxRetries: 2, retryInterval: 1 } },
    ],
    ['skip_node', { policy: 'skip_node' }],
    [
      'use_default_output',
      { policy: 'use_default_output', defaultOutput: { answer: '기본' } },
    ],
  ];

  it.each(POLICIES)(
    '%s: error 연결선이 있으면 그쪽으로 한 번만 간다',
    async (_policy, errorHandling) => {
      const events = await run(errorHandling, true);

      expect(resolveConfig).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(next).not.toHaveBeenCalled();
      expect(events.map(([, type]) => type)).toContain(
        ExecutionEventType.EXECUTION_COMPLETED,
      );
    },
  );

  it.each(POLICIES)(
    '%s: error 연결선이 없으면 다음 노드로 가지 않고 워크플로우가 멈춘다',
    async (_policy, errorHandling) => {
      const events = await run(errorHandling, false);

      expect(resolveConfig).toHaveBeenCalledTimes(1);
      expect(next).not.toHaveBeenCalled();
      const failed = events.find(
        ([, type]) => type === ExecutionEventType.EXECUTION_FAILED,
      );
      expect(JSON.stringify(failed?.[2])).toContain('ERROR_PORT_FALLBACK');
    },
  );
});
