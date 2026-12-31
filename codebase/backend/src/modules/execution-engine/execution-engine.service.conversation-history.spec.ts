import { AiAgentHandler } from '../../nodes/ai/ai-agent/ai-agent.handler';
import { RenderToolProvider } from '../../nodes/ai/ai-agent/tool-providers/render-tool-provider';
import { InformationExtractorHandler } from '../../nodes/ai/information-extractor/information-extractor.handler';
import type { ExecutionContext } from '../../nodes/core/node-handler.interface';
import { ExecutionStatus } from '../executions/entities/execution.entity';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
import {
  executionId,
  workflowId,
} from './__test-utils__/engine-service-harness';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import {
  type StoredRowsHarness,
  createStoredRowsHarness,
  trigger,
} from './__test-utils__/stored-rows-harness';
import { withConversationMeta } from './ai-conversation-helpers';

/**
 * 멀티턴 대화의 턴별 LLM 호출 기록과 표시물이 이어받은 턴에도 남는지 본다(CLE-T-G26ZXA).
 *
 * 첫 턴부터 실제 핸들러가 돌고 엔진은 턴마다 저장한 행만 읽어 이어 간다. 핸들러가 돌려준 상태를 그대로 다음 턴에
 * 넘기는 시험은 저장할 때 빠지는 필드를 알아채지 못한다.
 */
type Row = Record<string, unknown>;
type Output = {
  meta: { turnDebug: { turnIndex: number; llmCalls: Row[] }[] } & Row;
  output: { result: { presentations?: { toolCallId: string }[] } & Row };
  status?: string;
  _resumeCheckpoint?: Row;
};
type Engine = {
  buildResumeCheckpoint: (state: unknown) => Row;
  contextService: {
    createContext: (
      executionId: string,
      workflowId: string,
      opts: { initialVariables: Row },
    ) => ExecutionContext;
    deleteContext: (executionId: string) => void;
  };
};

/** DB 의 JSONB 를 거친 값. */
const stored = (value: unknown) => JSON.parse(JSON.stringify(value)) as Row;
const usage = (inputTokens: number, outputTokens: number) => ({
  inputTokens,
  outputTokens,
  totalTokens: inputTokens + outputTokens,
});
const answer = (content: string, over: Row = {}) => ({
  content,
  usage: usage(10, 1),
  model: 'gpt-4o',
  finishReason: 'stop',
  ...over,
});
/** 표를 하나 띄우고 이어서 답하는 턴의 LLM 응답 두 개. */
const tableThenAnswer = (toolCallId: string, content: string) => [
  answer('', {
    finishReason: 'tool_calls',
    toolCalls: [
      {
        id: toolCallId,
        name: 'render_table',
        arguments: JSON.stringify({
          mode: 'static',
          columns: [{ field: 'id', label: 'ID' }],
          rows: [{ id: toolCallId }],
        }),
      },
    ],
  }),
  answer(content),
];

describe('ExecutionEngineService — 이어받은 턴의 LLM 호출 기록과 표시물', () => {
  let s: StoredRowsHarness;
  let llm: Record<string, jest.Mock>;
  const ROW = 'row-ai';

  beforeEach(async () => {
    s = await createStoredRowsHarness();
    llm = {
      resolveConfig: jest.fn().mockResolvedValue({
        id: 'cfg-1',
        provider: 'openai',
        defaultModel: 'gpt-4o',
      }),
      chat: jest.fn(),
      embed: jest.fn(),
    };
  });

  const outputOf = (id = ROW) => s.rowOf(id).outputData as unknown as Output;
  const turnsOf = (output: Output) =>
    output.meta.turnDebug.map((entry) => [
      entry.turnIndex,
      entry.llmCalls.length,
    ]);
  const cardsOf = (output: Output) =>
    (output.output.result.presentations ?? []).map((card) => card.toolCallId);

  /** AI 노드의 행을 마지막으로 저장한 값. 다시 돌린 턴은 새 행에 저장한다. */
  const lastSaved = () => {
    const row = (s.h.mockNodeExecutionRepo.save.mock.calls as [NodeExecution][])
      .map(([saved]) => saved)
      .filter((saved) => saved.nodeId === 'ai')
      .at(-1)!;
    return { id: row.id, output: row.outputData as unknown as Output };
  };

  /** 노드의 첫 실행을 돌리고 그 출력을 대기 행으로 저장한다. */
  async function start(type: string, config: Row): Promise<void> {
    const handler =
      type === 'ai_agent'
        ? new AiAgentHandler(llm as never, [new RenderToolProvider()])
        : new InformationExtractorHandler(llm as never);
    s.h.handlerRegistry.register(type, handler);
    const node = graphNode('ai', type, { mode: 'multi_turn', ...config });
    s.armNodes({
      [workflowId]: {
        nodes: [trigger('t', workflowId), node, graphNode('after', 'step')],
        edges: [graphEdge('t', 'out', 'ai'), graphEdge('ai', 'out', 'after')],
      },
    });
    s.row('row-t', 't');

    const engine = s.h.service as unknown as Engine;
    const context = engine.contextService.createContext(
      executionId,
      workflowId,
      { initialVariables: { __workspaceId: 'ws-1' } },
    );
    const { _resumeState, ...first } = (await handler.execute(
      {},
      node.config as Row,
      { ...context, nodeId: 'ai', rawConfig: node.config },
    )) as unknown as Row;
    const outputData = { ...first };
    withConversationMeta(type, outputData, _resumeState as Row);
    // 이어받는 턴은 메모리에 남은 실행 상태를 쓰지 않는다.
    engine.contextService.deleteContext(executionId);
    s.waitingRow(ROW, 'ai', {
      outputData: stored({
        ...outputData,
        _resumeCheckpoint: engine.buildResumeCheckpoint(_resumeState),
      }),
    });
  }

  /** 메시지 하나를 보내고 저장된 출력을 돌려준다. 다음 턴은 이 값만 읽는다. */
  async function say(message: string, replies: unknown[]): Promise<Output> {
    for (const reply of replies) llm.chat.mockResolvedValueOnce(reply);
    await s.send(ROW, { type: 'ai_message', message });
    const row = s.rowOf(ROW);
    row.outputData = stored(row.outputData);
    return outputOf();
  }

  describe('AI 에이전트', () => {
    const config = {
      model: 'gpt-4o',
      systemPrompt: '상담원입니다.',
      presentationTools: [{ type: 'table' }],
    };

    it('턴마다 저장한 출력에 그때까지의 기록을 모두 싣고 표시물은 그 턴의 것만 싣는다', async () => {
      await start('ai_agent', config);

      const first = await say('안녕', [answer('네, 안녕하세요.')]);
      const second = await say('표 보여줘', tableThenAnswer('t-1', '표예요.'));
      const third = await say('하나 더', tableThenAnswer('t-2', '더 있어요.'));

      expect([first, second, third].map(turnsOf)).toEqual([
        [[1, 1]],
        [
          [1, 1],
          [2, 2],
        ],
        [
          [1, 1],
          [2, 2],
          [3, 2],
        ],
      ]);
      expect([first, second, third].map(cardsOf)).toEqual([
        [],
        ['t-1'],
        ['t-2'],
      ]);
      expect(third.status).toBe('waiting_for_input');
      expect(third.meta).toMatchObject({
        interactionType: 'ai_conversation',
        model: 'gpt-4o',
        // LLM 을 다섯 번 불렀다. 도구를 쓴 턴은 두 번을 모두 더한다.
        inputTokens: 50,
        outputTokens: 5,
        totalTokens: 55,
      });
    });

    it('대화를 끝낸 출력에 모든 턴의 기록과 표시물을 싣는다', async () => {
      await start('ai_agent', config);
      await say('표 보여줘', tableThenAnswer('t-1', '표예요.'));
      await say('하나 더', tableThenAnswer('t-2', '더 있어요.'));

      await s.resume(ROW, { type: 'ai_end_conversation' });

      const last = outputOf();
      expect(turnsOf(last)).toEqual([
        [1, 2],
        [2, 2],
      ]);
      expect(cardsOf(last)).toEqual(['t-1', 't-2']);
      expect(last._resumeCheckpoint).toBeUndefined();
    });

    it('조건으로 끝난 출력에도 모든 턴의 기록과 표시물, 토큰 합을 싣는다', async () => {
      await start('ai_agent', {
        ...config,
        conditions: [{ id: 'done', label: '종료', prompt: '끝내 달라고 하면' }],
      });
      await say('표 보여줘', tableThenAnswer('t-1', '표예요.'));
      const [table] = tableThenAnswer('t-2', '');
      await say('더 보여주고 끝내줘', [
        table,
        answer('끝낼게요.', {
          finishReason: 'tool_calls',
          toolCalls: [{ id: 'c-1', name: 'cond_done', arguments: '{}' }],
        }),
      ]);

      const last = outputOf();
      expect(turnsOf(last)).toEqual([
        [1, 2],
        [2, 2],
      ]);
      expect(cardsOf(last)).toEqual(['t-1', 't-2']);
      expect(last.meta).toMatchObject({ inputTokens: 40, outputTokens: 4 });
    });

    it('체크포인트에는 표시물만 싣고 기록은 싣지 않는다', async () => {
      await start('ai_agent', config);
      const waiting = await say('표 보여줘', tableThenAnswer('t-1', '표예요.'));
      const checkpoint = waiting._resumeCheckpoint!;
      expect(checkpoint.allPresentations).toEqual(
        waiting.output.result.presentations,
      );
      expect(checkpoint).not.toHaveProperty('turnDebugHistory');
    });

    it('서버가 멈춘 턴을 다시 돌려도 앞 턴의 기록과 표시물을 잇는다', async () => {
      await start('ai_agent', { ...config, maxTurns: 2 });
      await say('표 보여줘', tableThenAnswer('t-1', '표예요.'));
      // 두 번째 턴이 LLM 을 부른 순간의 행만 남기고 서버가 멈춘다.
      let snapshot: Row = {};
      llm.chat.mockImplementationOnce(() => {
        snapshot = stored(s.rowOf(ROW).outputData);
        return Promise.reject(new Error('stopped'));
      });
      await s.send(ROW, { type: 'ai_message', message: '하나 더' });
      expect(snapshot.status).toBe('resumed');
      Object.assign(s.rowOf(ROW), {
        status: NodeExecutionStatus.RUNNING,
        outputData: snapshot,
      });

      for (const reply of tableThenAnswer('t-2', '더 있어요.')) {
        llm.chat.mockResolvedValueOnce(reply);
      }
      await s.redrive();

      const last = lastSaved();
      expect(last.id).not.toBe(ROW);
      expect(turnsOf(last.output)).toEqual([
        [1, 2],
        [2, 2],
      ]);
      expect(cardsOf(last.output)).toEqual(['t-1', 't-2']);
    });

    it('실패한 턴에서 끝난 호출까지 싣고 다시 시도한 턴에는 넘기지 않는다', async () => {
      await start('ai_agent', { ...config, maxTurns: 2 });
      await say('표 보여줘', tableThenAnswer('t-1', '표예요.'));
      const failAfterTable = (toolCallId: string) => {
        llm.chat
          .mockResolvedValueOnce(tableThenAnswer(toolCallId, '')[0])
          .mockRejectedValueOnce(
            Object.assign(new Error('rate limited'), { status: 429 }),
          );
      };
      /** 실패한 행의 마지막 턴을 새 행에서 다시 돌리고 그 행의 ID 를 돌려준다. */
      const retry = async (rowId: string) => {
        s.armExecution(ExecutionStatus.FAILED);
        const { spawnedNodeExecutionId } =
          await s.h.retryTurnService.retryLastTurn(executionId, rowId);
        const [spawned] = (
          s.h.mockNodeExecutionRepo.save.mock.calls as [NodeExecution][]
        ).at(-1)!;
        expect(spawned.id).toBe(spawnedNodeExecutionId);
        s.rows.push({
          ...spawned,
          inputData: stored(spawned.inputData),
          startedAt: new Date(),
        } as NodeExecution);
        await s.h.retryTurnService
          .applyRetryLastTurn(executionId, spawnedNodeExecutionId)
          .catch(() => undefined);
        return spawnedNodeExecutionId;
      };
      /** 실패한 행을 DB 에 저장된 값으로 바꾸고 이 턴에서 끝난 호출까지 실렸는지 본다. */
      const expectFailed = (rowId: string) => {
        const row = s.rowOf(rowId);
        expect(row.status).toBe(NodeExecutionStatus.FAILED);
        row.outputData = stored(row.outputData);
        const output = outputOf(rowId);
        expect(turnsOf(output)).toEqual([
          [1, 2],
          [2, 1],
        ]);
        expect(output.meta).toMatchObject({ inputTokens: 30, outputTokens: 3 });
        expect(cardsOf(output)).toEqual(['t-1']);
        expect(row.outputData).toMatchObject({
          _retryState: { totalInputTokens: 20, totalOutputTokens: 2 },
        });
      };

      failAfterTable('t-lost');
      await s.send(ROW, { type: 'ai_message', message: '하나 더' });
      expectFailed(ROW);

      failAfterTable('t-lost-again');
      const failedAgain = await retry(ROW);
      expectFailed(failedAgain);

      for (const reply of tableThenAnswer('t-2', '더 있어요.')) {
        llm.chat.mockResolvedValueOnce(reply);
      }
      const succeeded = await retry(failedAgain);

      const last = lastSaved();
      expect(last.id).toBe(succeeded);
      expect(turnsOf(last.output)).toEqual([
        [1, 2],
        [2, 2],
      ]);
      expect(cardsOf(last.output)).toEqual(['t-1', 't-2']);
      expect(last.output.meta).toMatchObject({
        inputTokens: 40,
        outputTokens: 4,
      });
    });

    it('기록이 없는 옛 행을 이어받으면 이 턴부터 쌓는다', async () => {
      await start('ai_agent', config);
      await say('안녕', [answer('네.')]);
      const old = outputOf();
      delete (old.meta as Row).turnDebug;
      delete old._resumeCheckpoint!.allPresentations;

      const next = await say('표 보여줘', tableThenAnswer('t-1', '표예요.'));
      expect(turnsOf(next)).toEqual([[2, 2]]);
      expect(next._resumeCheckpoint!.allPresentations).toHaveLength(1);
    });
  });

  describe('정보 추출기', () => {
    const config = {
      model: 'gpt-4o-mini',
      inputField: 'Alice 입니다.',
      outputSchema: [
        { name: 'name', type: 'string', required: true },
        { name: 'email', type: 'string', required: true },
      ],
    };
    const ask = (content: string) => answer(content, { model: 'gpt-4o-mini' });
    const finalize = answer('', {
      finishReason: 'tool_calls',
      toolCalls: [
        {
          id: 'call-1',
          name: 'finalize_extraction',
          arguments: JSON.stringify({
            name: 'Alice',
            email: 'alice@example.com',
          }),
        },
      ],
    });

    it('첫 턴부터 추출을 마친 턴까지의 기록을 싣는다', async () => {
      llm.chat.mockResolvedValueOnce(ask('이메일이 무엇인가요?'));
      await start('information_extractor', config);

      const waiting = await say('나중에 알려줄게요', [ask('꼭 필요해요.')]);
      expect(turnsOf(waiting)).toEqual([
        [1, 1],
        [2, 1],
      ]);
      expect(waiting.meta).toMatchObject({
        interactionType: 'ai_conversation',
        model: 'gpt-4o-mini',
        inputTokens: 20,
        outputTokens: 2,
        totalTokens: 22,
      });
      expect(waiting._resumeCheckpoint).not.toHaveProperty('turnDebugHistory');
      expect(waiting._resumeCheckpoint).not.toHaveProperty('allPresentations');

      const done = await say('alice@example.com', [finalize]);
      expect(turnsOf(done)).toEqual([
        [1, 1],
        [2, 1],
        [3, 1],
      ]);
      expect(done.status).not.toBe('waiting_for_input');
    });
  });
});
