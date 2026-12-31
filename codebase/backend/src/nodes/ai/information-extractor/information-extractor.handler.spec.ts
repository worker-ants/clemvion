import { InformationExtractorHandler } from './information-extractor.handler';
import { ExecutionContext } from '../../core/node-handler.interface';
import { adaptHandlerReturn } from '../../../modules/execution-engine/handler-output.adapter';
import { createEmptyConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';

/**
 * Handler returns the unified NodeHandlerOutput shape
 * `{ config, output, meta, port?, status?, _resumeState? }` for both
 * terminal and waiting states. Waiting carries
 * `output: { messages, message, turnCount, maxTurns, partial? }` per
 * CONVENTIONS §4.3 and `meta.interactionType: 'ai_conversation'` so the
 * persisted outputData is recognisable as a conversation snapshot.
 */
function asNodeHandlerOutput(raw: unknown): {
  config: Record<string, unknown>;
  output: Record<string, unknown>;
  meta: Record<string, unknown>;
  port: string | undefined;
  status: string | undefined;
} {
  const obj = raw as Record<string, unknown>;
  return {
    config: (obj.config as Record<string, unknown>) ?? {},
    output: (obj.output as Record<string, unknown>) ?? {},
    meta: (obj.meta as Record<string, unknown>) ?? {},
    port: obj.port as string | undefined,
    status: obj.status as string | undefined,
  };
}

function getResult(output: Record<string, unknown>): Record<string, unknown> {
  return (output.result as Record<string, unknown>) ?? {};
}

function getError(output: Record<string, unknown>): Record<string, unknown> {
  return (output.error as Record<string, unknown>) ?? {};
}

/**
 * Build a ChatResult-shaped object where the LLM calls `finalize_extraction`
 * with the given arguments. Used in multi-turn tests now that the handler
 * uses function calling instead of JSON content parsing.
 */
function finalizeCall(
  args: Record<string, unknown>,
  opts: {
    callId?: string;
    usage?: {
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
    };
    model?: string;
  } = {},
): unknown {
  return {
    content: '',
    toolCalls: [
      {
        id: opts.callId ?? 'call-1',
        name: 'finalize_extraction',
        arguments: JSON.stringify(args),
      },
    ],
    usage: opts.usage ?? { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
    model: opts.model ?? 'gpt-4o',
    finishReason: 'tool_calls',
  };
}

/** Content-only response (LLM asks a followup, no tool call). */
function contentOnly(
  content: string,
  opts: {
    usage?: {
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
    };
    model?: string;
  } = {},
): unknown {
  return {
    content,
    usage: opts.usage ?? { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
    model: opts.model ?? 'gpt-4o',
    finishReason: 'stop',
  };
}

describe('InformationExtractorHandler', () => {
  let handler: InformationExtractorHandler;
  let mockLlmService: Record<string, jest.Mock>;

  beforeEach(() => {
    mockLlmService = {
      resolveConfig: jest.fn().mockResolvedValue({
        id: 'config-1',
        defaultModel: 'gpt-4o',
      }),
      chat: jest.fn().mockResolvedValue({
        content: '{"senderName": "John", "orderNumber": "ORD-123"}',
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
        model: 'gpt-4o',
        finishReason: 'stop',
      }),
    };

    handler = new InformationExtractorHandler(mockLlmService as never);
  });

  const context: ExecutionContext = {
    executionId: 'exec-1',
    workflowId: 'wf-1',
    variables: { __workspaceId: 'ws-1' },
    nodeOutputCache: {},
    structuredOutputCache: {},
    engineResolvedConfigCache: {},
    conversationThread: createEmptyConversationThread(),
    recursionDepth: 0,
  };

  describe('validate', () => {
    it('should fail without outputSchema', () => {
      const result = handler.validate({ inputField: 'text' });
      expect(result.valid).toBe(false);
    });

    it('should fail without inputField', () => {
      const result = handler.validate({
        outputSchema: [{ name: 'field1', type: 'string', description: 'desc' }],
      });
      expect(result.valid).toBe(false);
    });

    it('should pass with valid config', () => {
      const result = handler.validate({
        model: 'gpt-4',
        inputField: '{{ $input.text }}',
        outputSchema: [
          { name: 'senderName', type: 'string', description: 'Name' },
        ],
      });
      expect(result.valid).toBe(true);
    });

    it('should fail when multi_turn maxTurns is negative', () => {
      const result = handler.validate({
        model: 'gpt-4',
        mode: 'multi_turn',
        inputField: '{{ $input.text }}',
        maxTurns: -1,
        outputSchema: [
          {
            name: 'senderName',
            type: 'string',
            description: 'Name',
            required: true,
          },
        ],
      });
      expect(result.valid).toBe(false);
    });

    it('should pass with valid multi_turn config', () => {
      const result = handler.validate({
        model: 'gpt-4',
        mode: 'multi_turn',
        inputField: '{{ $input.text }}',
        maxTurns: 5,
        outputSchema: [
          {
            name: 'senderName',
            type: 'string',
            description: 'Name',
            required: true,
          },
        ],
      });
      expect(result.valid).toBe(true);
    });

    it('should allow multi_turn without inputField', () => {
      const result = handler.validate({
        model: 'gpt-4',
        mode: 'multi_turn',
        outputSchema: [
          {
            name: 'senderName',
            type: 'string',
            description: 'Name',
            required: true,
          },
        ],
      });
      expect(result.valid).toBe(true);
    });
  });

  describe('System Context Prefix (spec §11)', () => {
    it('prepends "## System Context" with current time + timezone to single-turn systemPrompt by default', async () => {
      const tzCtx: ExecutionContext = {
        ...context,
        variables: {
          __workspaceId: 'ws-1',
          __workspaceTimezone: 'Asia/Seoul',
        },
      };
      await handler.execute(
        { text: 'X' },
        {
          mode: 'single_turn',
          inputField: 'X',
          outputSchema: [{ name: 'name', type: 'string', description: '이름' }],
        },
        tzCtx,
      );
      const systemMsg = mockLlmService.chat.mock.calls[0][1].messages.find(
        (m: { role: string }) => m.role === 'system',
      );
      expect(systemMsg.content).toMatch(/^## System Context\n/);
      expect(systemMsg.content).toContain('Timezone: Asia/Seoul (UTC+9)');
    });

    it('skips the prefix when includeSystemContext: false', async () => {
      await handler.execute(
        { text: 'X' },
        {
          mode: 'single_turn',
          inputField: 'X',
          outputSchema: [{ name: 'name', type: 'string', description: '이름' }],
          includeSystemContext: false,
        },
        context,
      );
      const systemMsg = mockLlmService.chat.mock.calls[0][1].messages.find(
        (m: { role: string }) => m.role === 'system',
      );
      expect(systemMsg.content).not.toContain('## System Context');
    });

    // ai-review I15 — multi-turn 첫 진입 (executeMultiTurn) 의 systemPrompt 빌드
    // 단계에도 prefix 가 prepend 되는지 검증. resume turn 은 `_resumeState.messages`
    // 영속으로 자연 frozen 이므로 첫 진입만 가드해도 회귀 안전망 성립.
    it('prepends the prefix to multi-turn systemPrompt on first execute() entry', async () => {
      const tzCtx: ExecutionContext = {
        ...context,
        variables: {
          __workspaceId: 'ws-1',
          __workspaceTimezone: 'Asia/Seoul',
        },
      };
      mockLlmService.chat.mockResolvedValue(
        finalizeCall({ senderName: 'John', orderNumber: 'ORD-123' }),
      );

      await handler.execute(
        {},
        {
          mode: 'multi_turn',
          inputField: 'John 주문 ORD-123',
          outputSchema: [
            {
              name: 'senderName',
              type: 'string',
              description: 'Sender name',
              required: true,
            },
            {
              name: 'orderNumber',
              type: 'string',
              description: 'Order number',
              required: true,
            },
          ],
        },
        tzCtx,
      );

      const systemMsg = mockLlmService.chat.mock.calls[0][1].messages.find(
        (m: { role: string }) => m.role === 'system',
      );
      expect(systemMsg.content).toMatch(/^## System Context\n/);
      expect(systemMsg.content).toContain('Timezone: Asia/Seoul (UTC+9)');
    });

    it('skips the prefix in multi-turn first entry when includeSystemContext: false', async () => {
      mockLlmService.chat.mockResolvedValue(
        finalizeCall({ senderName: 'John', orderNumber: 'ORD-123' }),
      );
      await handler.execute(
        {},
        {
          mode: 'multi_turn',
          inputField: 'John 주문 ORD-123',
          outputSchema: [
            {
              name: 'senderName',
              type: 'string',
              description: 'Sender name',
              required: true,
            },
            {
              name: 'orderNumber',
              type: 'string',
              description: 'Order number',
              required: true,
            },
          ],
          includeSystemContext: false,
        },
        context,
      );
      const systemMsg = mockLlmService.chat.mock.calls[0][1].messages.find(
        (m: { role: string }) => m.role === 'system',
      );
      expect(systemMsg.content).not.toContain('## System Context');
    });
  });

  describe('execute (single_turn)', () => {
    // node-cancellation §5 / §5.5: single-turn 경로(handler.ts:511)가 context.abortSignal
    // 을 traceChat → llmService.chat 의 4번째 인자 signal 로 전파하는지 검증. multi-turn
    // 은 W4(:691)에서 이미 검증됐으나 single-turn 은 미검증이던 갭 — PR #649 재검증에서 발견.
    it('single-turn path forwards context.abortSignal to llmService.chat', async () => {
      const controller = new AbortController();
      const contextWithSignal = {
        ...context,
        abortSignal: controller.signal,
      };

      await handler.execute(
        {},
        {
          inputField: 'Email from John about order ORD-123',
          outputSchema: [
            {
              name: 'senderName',
              type: 'string',
              description: 'Sender name',
              required: true,
            },
          ],
        },
        contextWithSignal,
      );

      expect(mockLlmService.chat).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ executionId: context.executionId }),
        expect.objectContaining({ signal: controller.signal }),
      );
    });

    it('extracts structured data and returns output.result.extracted', async () => {
      const rawResult = await handler.execute(
        {},
        {
          inputField: 'Email from John about order ORD-123',
          outputSchema: [
            {
              name: 'senderName',
              type: 'string',
              description: 'Sender name',
              required: true,
            },
            {
              name: 'orderNumber',
              type: 'string',
              description: 'Order number',
              required: true,
            },
          ],
        },
        context,
      );

      const { config, output, meta, port, status } =
        asNodeHandlerOutput(rawResult);
      expect(port).toBe('out');
      expect(status).toBe('ended');
      expect(config.mode).toBe('single_turn');

      const result = getResult(output);
      const extracted = result.extracted as Record<string, unknown>;
      expect(extracted.senderName).toBe('John');
      expect(extracted.orderNumber).toBe('ORD-123');
      expect(result.endReason).toBe('out');
      expect(result.turnCount).toBe(1);
      expect(result.originalInput).toBe('Email from John about order ORD-123');

      // Tokens / debug trace live on meta, not output.
      expect(meta.model).toBe('gpt-4o');
      expect(meta.totalTokens).toBe(120);
      expect(Array.isArray(meta.turnDebug)).toBe(true);
      expect(meta.interactionType).toBeUndefined();
      expect(typeof meta.durationMs).toBe('number');

      // Ensure the legacy nested paths are gone.
      expect(output.extracted).toBeUndefined();
      expect(output._llmCalls).toBeUndefined();
    });

    it('retries JSON parse failure and succeeds on subsequent attempt', async () => {
      mockLlmService.chat
        .mockResolvedValueOnce({
          content: 'not valid json',
          usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
          model: 'gpt-4o',
          finishReason: 'stop',
        })
        .mockResolvedValueOnce({
          content: '{"senderName": "Alice"}',
          usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
          model: 'gpt-4o',
          finishReason: 'stop',
        });

      const rawResult = await handler.execute(
        {},
        {
          inputField: 'Email from Alice',
          outputSchema: [
            {
              name: 'senderName',
              type: 'string',
              description: 'Sender name',
              required: true,
            },
          ],
        },
        context,
      );

      expect(mockLlmService.chat).toHaveBeenCalledTimes(2);
      const { output } = asNodeHandlerOutput(rawResult);
      const extracted = getResult(output).extracted as Record<string, unknown>;
      expect(extracted.senderName).toBe('Alice');
    });

    it('routes to error port with output.error after retries exhausted', async () => {
      mockLlmService.chat.mockResolvedValue({
        content: 'always invalid json {{{',
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
        model: 'gpt-4o',
        finishReason: 'stop',
      });

      const rawResult = await handler.execute(
        {},
        {
          inputField: 'test input',
          outputSchema: [
            {
              name: 'field1',
              type: 'string',
              description: 'desc',
              required: true,
            },
          ],
        },
        context,
      );

      const { output, port, status } = asNodeHandlerOutput(rawResult);
      expect(port).toBe('error');
      expect(status).toBe('ended');

      const err = getError(output);
      expect(err.code).toBe('LLM_RESPONSE_INVALID');
      expect(typeof err.message).toBe('string');
      const details = err.details as Record<string, unknown>;
      expect(details.attempts).toBe(3);
      expect(details.originalInput).toBe('test input');
      // spec §5.3 — LLM_RESPONSE_INVALID is deterministic → not retryable.
      expect(details.retryable).toBe(false);
      expect(details.retryAfterSec).toBeUndefined();
      expect(output.result).toBeUndefined();

      // 1 initial + 2 retries = 3 calls total
      expect(mockLlmService.chat).toHaveBeenCalledTimes(3);
    });

    it('routes to error port with LLM_CALL_FAILED when provider throws', async () => {
      mockLlmService.chat.mockRejectedValue(new Error('network down'));

      const rawResult = await handler.execute(
        {},
        {
          inputField: 'x',
          outputSchema: [
            {
              name: 'field1',
              type: 'string',
              description: 'desc',
              required: true,
            },
          ],
        },
        context,
      );

      const { output, port } = asNodeHandlerOutput(rawResult);
      expect(port).toBe('error');
      const err = getError(output);
      expect(err.code).toBe('LLM_CALL_FAILED');
      expect(err.message).toBe('network down');
      // spec §5.3 — LLM_CALL_FAILED is transient → retryable. No Retry-After
      // header on a bare Error → retryAfterSec omitted.
      const details = err.details as Record<string, unknown>;
      expect(details.retryable).toBe(true);
      expect(details.retryAfterSec).toBeUndefined();
    });

    // [노드 취소](CLE-EXEC-CANCEL#노드-핸들러-의무) 규칙 3 — 노드 취소 신호가 켜진 뒤의 LLM 실패는
    // error 포트로 보내지 않고 AbortError 로 던져 엔진이 `cancelled` 로 기록하게 한다.
    // Anthropic · OpenAI SDK 는 abort 때 name 이 'Error' 인 APIUserAbortError 를 던진다.
    it('rethrows as AbortError when the LLM call fails after the node signal aborted', async () => {
      const controller = new AbortController();
      const sdkAbort = new Error('Request was aborted.');
      mockLlmService.chat.mockImplementation(() => {
        controller.abort();
        return Promise.reject(sdkAbort);
      });

      await expect(
        handler.execute(
          {},
          {
            inputField: 'x',
            outputSchema: [
              {
                name: 'field1',
                type: 'string',
                description: 'desc',
                required: true,
              },
            ],
          },
          { ...context, abortSignal: controller.signal },
        ),
      ).rejects.toMatchObject({ name: 'AbortError', cause: sdkAbort });
      expect(mockLlmService.chat).toHaveBeenCalledTimes(1);
    });

    it('keeps routing an AbortError to the error port while the node signal is open', async () => {
      // 노드 취소 신호에서 오지 않은 AbortError(호출 자신의 타임아웃 등)는 노드 자신의 실패다.
      mockLlmService.chat.mockRejectedValue(
        Object.assign(new Error('This operation was aborted'), {
          name: 'AbortError',
        }),
      );

      const rawResult = await handler.execute(
        {},
        {
          inputField: 'x',
          outputSchema: [
            {
              name: 'field1',
              type: 'string',
              description: 'desc',
              required: true,
            },
          ],
        },
        { ...context, abortSignal: new AbortController().signal },
      );

      const { output, port } = asNodeHandlerOutput(rawResult);
      expect(port).toBe('error');
      const err = getError(output);
      expect(err.code).toBe('LLM_CALL_FAILED');
      expect((err.details as Record<string, unknown>).retryable).toBe(true);
    });

    it('sets retryAfterSec from the provider Retry-After header on LLM_CALL_FAILED', async () => {
      const rateLimitErr = Object.assign(new Error('429 rate limited'), {
        headers: { 'retry-after': '30' },
      });
      mockLlmService.chat.mockRejectedValue(rateLimitErr);

      const rawResult = await handler.execute(
        {},
        {
          inputField: 'x',
          outputSchema: [
            {
              name: 'field1',
              type: 'string',
              description: 'desc',
              required: true,
            },
          ],
        },
        context,
      );

      const { output } = asNodeHandlerOutput(rawResult);
      const err = getError(output);
      expect(err.code).toBe('LLM_CALL_FAILED');
      const details = err.details as Record<string, unknown>;
      expect(details.retryable).toBe(true);
      // 30s delta-seconds → 30 (ms→sec, ceil).
      expect(details.retryAfterSec).toBe(30);
    });

    // CLE-NODE-AGENT-ERROR 「대기 시간 상한은 다시 시도할 수 있는 경로에만 둔다」: 0 은 빼고 상한은 두지 않는다.
    it.each([
      ['0', undefined],
      ['3600', 3600],
      ['86400', 86_400],
    ])('Retry-After %s → retryAfterSec %s', async (header, expected) => {
      mockLlmService.chat.mockRejectedValue(
        Object.assign(new Error('429 rate limited'), {
          headers: { 'retry-after': header },
        }),
      );

      const rawResult = await handler.execute(
        {},
        {
          inputField: 'x',
          outputSchema: [
            {
              name: 'field1',
              type: 'string',
              description: 'desc',
              required: true,
            },
          ],
        },
        context,
      );

      const details = getError(asNodeHandlerOutput(rawResult).output)
        .details as Record<string, unknown>;
      expect(details.retryable).toBe(true);
      expect(details.retryAfterSec).toBe(expected);
      expect('retryAfterSec' in details).toBe(expected !== undefined);
    });
  });

  describe('execute (multi_turn)', () => {
    const multiTurnSchema = [
      {
        name: 'senderName',
        type: 'string',
        description: 'Sender name',
        required: true,
      },
      {
        name: 'orderNumber',
        type: 'string',
        description: 'Order number',
        required: true,
      },
      {
        name: 'amount',
        type: 'number',
        description: 'Amount',
        required: false,
      },
    ];

    it('completes in first turn with output.result shape', async () => {
      mockLlmService.chat.mockResolvedValue(
        finalizeCall({ senderName: 'John', orderNumber: 'ORD-123' }),
      );

      const rawResult = await handler.execute(
        {},
        {
          mode: 'multi_turn',
          inputField: 'John 주문 ORD-123',
          outputSchema: multiTurnSchema,
        },
        context,
      );

      const { output, port, status, meta } = asNodeHandlerOutput(rawResult);
      expect(port).toBe('completed');
      expect(status).toBe('ended');

      const result = getResult(output);
      const extracted = result.extracted as Record<string, unknown>;
      expect(extracted.senderName).toBe('John');
      expect(extracted.orderNumber).toBe('ORD-123');
      expect(result.endReason).toBe('completed');
      expect(result.turnCount).toBe(1);
      expect(Array.isArray(result.messages)).toBe(true);

      expect(meta.collectionRetryCount).toBe(0);
      expect(Array.isArray(meta.turnDebug)).toBe(true);
      expect(meta.interactionType).toBeUndefined();
    });

    it('enters waiting_for_input when required fields are missing', async () => {
      mockLlmService.chat.mockResolvedValue(
        contentOnly('주문번호를 알려주세요'),
      );

      const result = await handler.execute(
        {},
        {
          mode: 'multi_turn',
          inputField: 'John 입니다',
          outputSchema: multiTurnSchema,
          maxTurns: 5,
        },
        context,
      );

      const output = result as unknown as Record<string, unknown>;
      expect(output.status).toBe('waiting_for_input');
      // Canonical NodeHandlerOutput shape (CONVENTIONS §4.3 + Principle 0).
      expect('type' in output).toBe(false);
      expect('interactionType' in output).toBe(false);
      expect('conversationConfig' in output).toBe(false);
      const meta = output.meta as Record<string, unknown>;
      expect(meta.interactionType).toBe('ai_conversation');

      // D6 (2026-05-17) — waiting `output.result.*` 단일 경로.
      // `partial` 은 result/partial 의미 분리로 별도 슬롯 유지.
      const outBody = output.output as Record<string, unknown>;
      const conv = outBody.result as Record<string, unknown>;
      expect(conv.message).toBe('주문번호를 알려주세요');
      expect(conv.turnCount).toBe(1);
      // maxTurns 는 config 전용 — output.result 에 echo 하지 않는다 (Principle 1.1)
      expect(conv.maxTurns).toBeUndefined();
      const partial = outBody.partial as Record<string, unknown>;
      expect(partial.extracted).toBeDefined();
      const state = output._resumeState as Record<string, unknown>;
      expect(state.turnCount).toBe(1);
      expect(state.partialResult).toEqual({});
    });

    it('waiting output echoes the raw outputSchema / maxCollectionRetries (templates preserved)', async () => {
      // REQ-HANDLER-002 · 004 (CLE-T-3G40VQ · CLE-T-5W95FT) — 입력 대기 출력의
      // `config` 도 종결 출력처럼 원본 설정을 에코한다. 엔진이 평가한 `config`
      // 대신 `context.rawConfig` 의 템플릿이 그대로 나와야 한다.
      mockLlmService.chat.mockResolvedValue(
        contentOnly('주문번호를 알려주세요'),
      );
      const rawSchema = [
        {
          name: 'senderName',
          type: 'string',
          description: '{{ vars.senderDesc }}',
          required: true,
        },
        {
          name: 'orderNumber',
          type: 'string',
          description: 'Order number',
          required: true,
        },
      ];
      const evaluatedSchema = [
        { ...rawSchema[0], description: 'Sender name' },
        rawSchema[1],
      ];

      const result = await handler.execute(
        {},
        {
          mode: 'multi_turn',
          inputField: 'John 입니다',
          outputSchema: evaluatedSchema,
          maxTurns: 5,
          maxCollectionRetries: 2,
        },
        {
          ...context,
          rawConfig: {
            mode: 'multi_turn',
            inputField: '{{ $node["Chat"].output.message }}',
            outputSchema: rawSchema,
            maxTurns: 5,
            maxCollectionRetries: '{{ vars.retries }}',
          },
        },
      );

      const output = result as unknown as Record<string, unknown>;
      expect(output.status).toBe('waiting_for_input');
      expect(output.config).toEqual({
        schema: rawSchema,
        mode: 'multi_turn',
        model: 'gpt-4o',
        inputField: '{{ $node["Chat"].output.message }}',
        maxTurns: 5,
        maxCollectionRetries: '{{ vars.retries }}',
      });
      // 다음 턴의 LLM 호출은 평가된 스키마를 쓴다(원본 에코와 무관).
      const state = output._resumeState as Record<string, unknown>;
      expect(state.outputSchema).toEqual(evaluatedSchema);
      expect(state.maxCollectionRetries).toBe(2);
    });

    it('canonical waiting shape passes adaptHandlerReturn under NODE_ENV=production', async () => {
      // Regression: pre-migration the handler returned a bare object that
      // failed the production-strict validation in adaptHandlerReturn.
      mockLlmService.chat.mockResolvedValue(
        contentOnly('주문번호를 알려주세요'),
      );
      const prevEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        const result = await handler.execute(
          {},
          {
            mode: 'multi_turn',
            inputField: 'John 입니다',
            outputSchema: multiTurnSchema,
            maxTurns: 5,
          },
          context,
        );
        expect(() => adaptHandlerReturn(result)).not.toThrow();
      } finally {
        process.env.NODE_ENV = prevEnv;
      }
    });

    it('skips initial LLM call when inputField is empty', async () => {
      const result = await handler.execute(
        {},
        {
          mode: 'multi_turn',
          inputField: '',
          outputSchema: multiTurnSchema,
          maxTurns: 5,
        },
        context,
      );

      expect(mockLlmService.chat).not.toHaveBeenCalled();
      const output = result as unknown as Record<string, unknown>;
      expect(output.status).toBe('waiting_for_input');
      // D6 — waiting `output.result.*` 단일 경로.
      const conv = (output.output as Record<string, unknown>).result as Record<
        string,
        unknown
      >;
      expect(conv.turnCount).toBe(0);
      const state = output._resumeState as Record<string, unknown>;
      expect(state.turnCount).toBe(0);
      const messages = state.messages as Array<Record<string, unknown>>;
      expect(messages).toHaveLength(1);
      expect(messages[0].role).toBe('system');
    });

    it('accepts optional fields being null and completes', async () => {
      mockLlmService.chat.mockResolvedValue(
        finalizeCall({
          senderName: 'John',
          orderNumber: 'ORD-1',
          amount: null,
        }),
      );

      const rawResult = await handler.execute(
        {},
        {
          mode: 'multi_turn',
          inputField: 'John ORD-1',
          outputSchema: multiTurnSchema,
        },
        context,
      );

      const { output } = asNodeHandlerOutput(rawResult);
      const result = getResult(output);
      const extracted = result.extracted as Record<string, unknown>;
      expect(extracted.amount).toBeNull();
      expect(result.endReason).toBe('completed');
    });

    // W4 (ai-review): multi-turn 초기 실행 경로(executeMultiTurn → runTurnWithCollectionRetries)
    // 가 context.abortSignal 을 traceChat → llmService.chat 의 4번째 인자 signal 로
    // 전파하는지 검증 (node-cancellation §2.1).
    // W5 (ai-review) 수정으로 3번째 인자에 LlmCallContext 가 전달됨 — undefined 에서 변경.
    it('multi-turn initial path forwards context.abortSignal to llmService.chat (W4)', async () => {
      mockLlmService.chat.mockResolvedValue(
        finalizeCall({ senderName: 'John', orderNumber: 'ORD-1' }),
      );

      const controller = new AbortController();
      const contextWithSignal = {
        ...context,
        abortSignal: controller.signal,
      };

      await handler.execute(
        {},
        {
          mode: 'multi_turn',
          inputField: 'John ORD-1',
          outputSchema: multiTurnSchema,
        },
        contextWithSignal,
      );

      // traceChat 이 llmService.chat 을 signal 포함 4번째 인자로 호출했는지 검증.
      // [WARNING#5 수정] 3번째 인자는 LlmCallContext (workflowId/executionId/nodeExecutionId).
      expect(mockLlmService.chat).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ executionId: context.executionId }),
        expect.objectContaining({ signal: controller.signal }),
      );
    });

    // [노드 취소](CLE-EXEC-CANCEL#노드-핸들러-의무) 규칙 3 — 수집 재시도 루프(runTurnWithCollectionRetries)가
    // 실패를 데이터로 돌려주기 전에 노드 취소를 AbortError 로 던진다.
    it('multi-turn initial path rethrows as AbortError when the LLM call fails after the node signal aborted', async () => {
      const controller = new AbortController();
      const sdkAbort = new Error('Request was aborted.');
      mockLlmService.chat.mockImplementation(() => {
        controller.abort();
        return Promise.reject(sdkAbort);
      });

      await expect(
        handler.execute(
          {},
          {
            mode: 'multi_turn',
            inputField: 'John ORD-1',
            outputSchema: multiTurnSchema,
          },
          { ...context, abortSignal: controller.signal },
        ),
      ).rejects.toMatchObject({ name: 'AbortError', cause: sdkAbort });
      expect(mockLlmService.chat).toHaveBeenCalledTimes(1);
    });

    it('multi-turn initial path keeps routing an AbortError to the error port while the node signal is open', async () => {
      mockLlmService.chat.mockRejectedValue(
        Object.assign(new Error('This operation was aborted'), {
          name: 'AbortError',
        }),
      );

      const rawResult = await handler.execute(
        {},
        {
          mode: 'multi_turn',
          inputField: 'John ORD-1',
          outputSchema: multiTurnSchema,
        },
        { ...context, abortSignal: new AbortController().signal },
      );

      const { output, port } = asNodeHandlerOutput(rawResult);
      expect(port).toBe('error');
      const err = getError(output);
      expect(err.code).toBe('LLM_CALL_FAILED');
      expect((err.details as Record<string, unknown>).retryable).toBe(true);
    });
  });

  describe('processMultiTurnMessage', () => {
    const multiTurnSchema = [
      {
        name: 'senderName',
        type: 'string',
        description: 'Sender name',
        required: true,
      },
      {
        name: 'orderNumber',
        type: 'string',
        description: 'Order number',
        required: true,
      },
    ];

    function buildState(
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        llmConfigId: 'config-1',
        model: 'gpt-4o',
        workspaceId: 'ws-1',
        outputSchema: multiTurnSchema,
        instructions: '',
        examples: [],
        messages: [
          { role: 'system', content: 'extractor prompt' },
          { role: 'user', content: 'John 입니다' },
          {
            role: 'assistant',
            content: '주문번호를 알려주세요',
          },
        ],
        partialResult: { senderName: 'John', orderNumber: null },
        turnCount: 1,
        maxTurns: 5,
        totalInputTokens: 100,
        totalOutputTokens: 30,
        ...overrides,
      };
    }

    it('hydrateState round-trip preserves rawConfig (resumed turn surfaces raw echo)', async () => {
      // Multi-turn resumes go: DB JSONB → engine.handleResume → handler.
      // processMultiTurnMessage(state) → hydrateState(state) → ... → echo
      // through `multiTurnConfigEcho`. The engine merges node.config into
      // resumeState if absent (execution-engine.service.ts:~1838), but the
      // handler must also propagate an explicitly-stored rawConfig field.
      mockLlmService.chat.mockResolvedValue(
        finalizeCall({ senderName: 'John', orderNumber: 'ORD-999' }),
      );

      const stateWithRawConfig = buildState({
        rawConfig: {
          mode: 'multi_turn',
          model: '{{ vars.model }}',
          outputSchema: multiTurnSchema,
          instructions: '{{ vars.instructions }}',
          examples: [],
          inputField: '{{ $node["X"].output.message }}',
          maxTurns: 7,
          maxCollectionRetries: 2,
        },
      });

      const rawResult = await handler.processMultiTurnMessage(
        'ORD-999 입니다',
        stateWithRawConfig,
      );

      const { config } = asNodeHandlerOutput(rawResult);
      expect(config.model).toBe('{{ vars.model }}');
      expect(config.instructions).toBe('{{ vars.instructions }}');
      expect(config.inputField).toBe('{{ $node["X"].output.message }}');
      expect(config.maxTurns).toBe(7);
      expect(config.maxCollectionRetries).toBe(2);
    });

    it('completes when remaining required fields are filled', async () => {
      mockLlmService.chat.mockResolvedValue(
        finalizeCall({ senderName: 'John', orderNumber: 'ORD-999' }),
      );

      const rawResult = await handler.processMultiTurnMessage(
        'ORD-999 입니다',
        buildState(),
      );

      const { output, port } = asNodeHandlerOutput(rawResult);
      expect(port).toBe('completed');
      const result = getResult(output);
      const extracted = result.extracted as Record<string, unknown>;
      expect(extracted.senderName).toBe('John');
      expect(extracted.orderNumber).toBe('ORD-999');
      expect(result.endReason).toBe('completed');
      expect(result.turnCount).toBe(2);
    });

    it('continues waiting when required fields still missing', async () => {
      mockLlmService.chat.mockResolvedValue(
        contentOnly('다시 주문번호를 알려주세요'),
      );

      const result = await handler.processMultiTurnMessage(
        '음 모르겠어요',
        buildState(),
      );

      const output = result as Record<string, unknown>;
      expect(output.status).toBe('waiting_for_input');
      // D6 — resumed waiting `output.result.*` 단일 경로.
      const conv = (output.output as Record<string, unknown>).result as Record<
        string,
        unknown
      >;
      expect(conv.message).toBe('다시 주문번호를 알려주세요');
      expect(conv.turnCount).toBe(2);
      // rawConfig 가 없는 옛 상태 행은 평가된 상태 값으로 에코한다.
      expect(output.config).toEqual({
        schema: multiTurnSchema,
        mode: 'multi_turn',
        model: 'gpt-4o',
        instructions: '',
        examples: [],
        maxTurns: 5,
        maxCollectionRetries: 3,
      });
    });

    it('resumed waiting output echoes the raw config carried in state.rawConfig', async () => {
      // REQ-HANDLER-002 · 004 — 재개 턴의 입력 대기 출력도 엔진이 운반한
      // `state.rawConfig` 의 원본을 에코한다.
      mockLlmService.chat.mockResolvedValue(
        contentOnly('다시 주문번호를 알려주세요'),
      );
      const rawSchema = [
        { ...multiTurnSchema[0], description: '{{ vars.senderDesc }}' },
        multiTurnSchema[1],
      ];

      const result = await handler.processMultiTurnMessage(
        '음 모르겠어요',
        buildState({
          maxCollectionRetries: 2,
          rawConfig: {
            mode: 'multi_turn',
            outputSchema: rawSchema,
            maxCollectionRetries: '{{ vars.retries }}',
          },
        }),
      );

      const output = result as Record<string, unknown>;
      expect(output.status).toBe('waiting_for_input');
      expect(output.config).toEqual({
        schema: rawSchema,
        mode: 'multi_turn',
        model: 'gpt-4o',
        maxTurns: 10,
        maxCollectionRetries: '{{ vars.retries }}',
      });
    });

    it('returns max_turns endReason when turnCount reaches maxTurns', async () => {
      mockLlmService.chat.mockResolvedValue(contentOnly('주문번호?'));

      const rawResult = await handler.processMultiTurnMessage(
        '모르겠어요',
        buildState({ turnCount: 4, maxTurns: 5 }),
      );

      const { output, port } = asNodeHandlerOutput(rawResult);
      expect(port).toBe('max_turns');
      const result = getResult(output);
      expect(result.endReason).toBe('max_turns');
      const extracted = result.extracted as Record<string, unknown>;
      expect(extracted.senderName).toBe('John');
      expect(extracted.orderNumber).toBeNull();
    });

    it('routes mid-conversation provider throw to error port with retryable LLM_CALL_FAILED', async () => {
      const rateLimitErr = Object.assign(new Error('429 rate limit'), {
        headers: { 'retry-after': '12' },
      });
      mockLlmService.chat.mockRejectedValue(rateLimitErr);

      const rawResult = await handler.processMultiTurnMessage(
        'ORD-7',
        buildState(),
      );

      const { output, port } = asNodeHandlerOutput(rawResult);
      expect(port).toBe('error');
      const err = getError(output);
      expect(err.code).toBe('LLM_CALL_FAILED');
      const details = err.details as Record<string, unknown>;
      // spec §5.3 — transient → retryable; Retry-After header propagates.
      expect(details.retryable).toBe(true);
      expect(details.retryAfterSec).toBe(12);
      // Partial extraction is preserved alongside the error envelope.
      expect(getResult(output).endReason).toBe('error');
    });

    it.each([
      ['0', undefined],
      ['3600', 3600],
    ])(
      '멀티턴 재개에서도 Retry-After %s → retryAfterSec %s',
      async (header, expected) => {
        mockLlmService.chat.mockRejectedValue(
          Object.assign(new Error('429 rate limit'), {
            headers: { 'retry-after': header },
          }),
        );

        const rawResult = await handler.processMultiTurnMessage(
          'ORD-7',
          buildState(),
        );

        const details = getError(asNodeHandlerOutput(rawResult).output)
          .details as Record<string, unknown>;
        expect(details.retryable).toBe(true);
        expect(details.retryAfterSec).toBe(expected);
        expect('retryAfterSec' in details).toBe(expected !== undefined);
      },
    );

    // [Spec 7-llm-usage §1.3] resume 턴 attribution 회귀 고정. buildRetryReentryState
    // 가 재구성 state 에 실어주는 workflowId + NodeExecution row PK(nodeExecutionId)를
    // llmContext 로 소비해야 하며, 과거처럼 nodeId(정의 id)를 node_execution_id 로
    // 넣으면 안 된다 (llm_usage_log.node_execution_id 는 NodeExecution row FK).
    it('resume turn passes row PK nodeExecutionId + workflowId to llmService.chat (not the node definition id)', async () => {
      mockLlmService.chat.mockResolvedValue(
        finalizeCall({ senderName: 'John', orderNumber: 'ORD-777' }),
      );

      // nodeId(정의)와 nodeExecutionId(row PK)를 서로 다른 값으로 둬 혼동을 배제.
      await handler.processMultiTurnMessage(
        'ORD-777 입니다',
        buildState({
          executionId: 'exec-attr-1',
          workflowId: 'wf-attr-1',
          nodeId: 'node-def-1',
          nodeExecutionId: 'nodeexec-row-1',
        }),
      );

      // traceChat → llmService.chat 의 3번째 인자가 LlmCallContext.
      const llmContext = mockLlmService.chat.mock.calls[0][2] as Record<
        string,
        unknown
      >;
      expect(llmContext).toEqual(
        expect.objectContaining({
          executionId: 'exec-attr-1',
          workflowId: 'wf-attr-1',
          nodeExecutionId: 'nodeexec-row-1',
        }),
      );
      // 회귀 방지: 정의 id 가 row PK 자리에 유입되면 안 된다.
      expect(llmContext.nodeExecutionId).not.toBe('node-def-1');
    });
  });

  describe('collection retry loop', () => {
    const schema = [
      {
        name: 'senderName',
        type: 'string',
        description: 'Sender name',
        required: true,
      },
      {
        name: 'orderNumber',
        type: 'string',
        description: 'Order number',
        required: true,
      },
    ];

    function retryState(
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        llmConfigId: 'config-1',
        model: 'gpt-4o',
        workspaceId: 'ws-1',
        outputSchema: schema,
        instructions: '',
        examples: [],
        messages: [{ role: 'system', content: 'prompt' }],
        partialResult: { senderName: 'John', orderNumber: null },
        turnCount: 1,
        maxTurns: 10,
        collectionRetryCount: 0,
        maxCollectionRetries: 3,
        totalInputTokens: 50,
        totalOutputTokens: 20,
        totalThinkingTokens: 0,
        turnDebugHistory: [],
        ...overrides,
      };
    }

    // CLE-NODE-AGENT-OUTPUT-DEBUG 「실패한 턴의 기록」
    describe('LLM 호출이 실패한 턴', () => {
      const rateLimited = Object.assign(new Error('429 rate limit'), {
        status: 429,
      });
      const spent = {
        inputTokens: 7,
        outputTokens: 3,
        totalTokens: 10,
        thinkingTokens: 2,
      };
      const incomplete = finalizeCall(
        { senderName: 'Jane', orderNumber: null },
        { callId: 'c1', usage: spent },
      );
      const turnsOf = (meta: unknown) =>
        (
          meta as { turnDebug: { turnIndex: number; llmCalls: unknown[] }[] }
        ).turnDebug.map((t) => [t.turnIndex, t.llmCalls.length]);
      const tokensOf = (
        inputTokens: number,
        outputTokens: number,
        thinkingTokens: number,
      ) => ({
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
        thinkingTokens,
      });
      const earlier = { turnIndex: 1, llmCalls: [], totalDurationMs: 5 };
      const earlierThinkingTokens = 4;
      const resume = async () => {
        const { output, meta, port } = asNodeHandlerOutput(
          await handler.processMultiTurnMessage(
            'ORD-?',
            retryState({
              turnDebugHistory: [earlier],
              totalThinkingTokens: earlierThinkingTokens,
            }),
          ),
        );
        expect(port).toBe('error');
        return { result: getResult(output), meta };
      };
      const firstTurn = async () => {
        const { output, meta, port } = asNodeHandlerOutput(
          await handler.execute(
            {},
            {
              mode: 'multi_turn',
              inputField: 'John ORD-1',
              outputSchema: schema,
            },
            context,
          ),
        );
        expect(port).toBe('error');
        expect(output).not.toHaveProperty('result');
        return meta;
      };

      it('재개한 턴은 끝난 호출의 기록 · 토큰 · 메시지를 싣고 추출값은 앞 턴 값이다', async () => {
        mockLlmService.chat
          .mockResolvedValueOnce(incomplete)
          .mockRejectedValueOnce(rateLimited);
        const { result, meta } = await resume();

        expect(turnsOf(meta)).toEqual([
          [1, 0],
          [2, 1],
        ]);
        expect(meta).toMatchObject(
          tokensOf(
            50 + spent.inputTokens,
            20 + spent.outputTokens,
            earlierThinkingTokens + spent.thinkingTokens,
          ),
        );
        expect(
          (result.messages as { role: string }[]).map((m) => m.role),
        ).toEqual(['system', 'user', 'assistant', 'tool']);
        expect(result).toMatchObject({
          turnCount: 1,
          extracted: { senderName: 'John', orderNumber: null },
        });
      });

      it('재개한 턴의 첫 호출이 실패하면 앞 턴까지의 기록과 토큰만 싣는다', async () => {
        mockLlmService.chat.mockRejectedValueOnce(rateLimited);
        const { result, meta } = await resume();

        expect(turnsOf(meta)).toEqual([[1, 0]]);
        expect(meta).toMatchObject(tokensOf(50, 20, earlierThinkingTokens));
        expect(
          (result.messages as { role: string }[]).map((m) => m.role),
        ).toEqual(['system', 'user']);
      });

      it('첫 턴은 끝난 호출의 기록과 토큰만 싣는다', async () => {
        mockLlmService.chat
          .mockResolvedValueOnce(incomplete)
          .mockRejectedValueOnce(rateLimited);
        const meta = await firstTurn();

        expect(turnsOf(meta)).toEqual([[1, 1]]);
        expect(meta).toMatchObject(
          tokensOf(spent.inputTokens, spent.outputTokens, spent.thinkingTokens),
        );
      });

      it('성공한 호출이 없으면 토큰은 0 이고 기록은 비어 있다', async () => {
        mockLlmService.chat.mockRejectedValueOnce(rateLimited);
        const meta = await firstTurn();

        expect(turnsOf(meta)).toEqual([]);
        expect(meta).toMatchObject(tokensOf(0, 0, 0));
      });
    });

    it('feeds tool_result back and loops when finalize is called with missing required', async () => {
      mockLlmService.chat
        .mockResolvedValueOnce(
          finalizeCall(
            { senderName: 'John', orderNumber: null },
            { callId: 'c1' },
          ),
        )
        .mockResolvedValueOnce(
          finalizeCall(
            { senderName: 'John', orderNumber: 'O-42' },
            { callId: 'c2' },
          ),
        );

      const rawResult = await handler.processMultiTurnMessage(
        'ORD-42',
        retryState(),
      );

      const { output, port } = asNodeHandlerOutput(rawResult);
      expect(port).toBe('completed');
      const extracted = getResult(output).extracted as Record<string, unknown>;
      expect(extracted.orderNumber).toBe('O-42');
      expect(mockLlmService.chat).toHaveBeenCalledTimes(2);
    });

    // [Spec 7-llm-usage §1.3] collection-retry 루프의 2번째(재시도) chat 도 동일 llmContext 로
    // attribution 을 채워야 한다. runTurnWithCollectionRetries 가 for(;;) 각 iteration 의 traceChat
    // 에 params.llmContext 를 전파하는데(WARNING#5), 기존 테스트는 calls[0][2](첫 chat)만 단언하고
    // 재시도 chat 은 미검증이었다. ai_agent tool-loop 2번째 chat 단언(ai-turn-executor.spec)과 대칭
    // 회귀 고정 (ai-review INFO#4).
    it('collection-retry loop passes attribution (llmContext) to the 2nd retry chat too', async () => {
      mockLlmService.chat
        .mockResolvedValueOnce(
          finalizeCall(
            { senderName: 'John', orderNumber: null },
            { callId: 'c1' },
          ),
        )
        .mockResolvedValueOnce(
          finalizeCall(
            { senderName: 'John', orderNumber: 'O-42' },
            { callId: 'c2' },
          ),
        );

      // nodeId(정의)와 nodeExecutionId(row PK)를 서로 다른 값으로 둬 혼동을 배제.
      await handler.processMultiTurnMessage(
        'ORD-42',
        retryState({
          executionId: 'exec-cr-1',
          workflowId: 'wf-cr-1',
          nodeId: 'node-def-cr',
          nodeExecutionId: 'nodeexec-row-cr',
        }),
      );

      expect(mockLlmService.chat).toHaveBeenCalledTimes(2);
      // 재시도(2번째) chat 의 3번째 인자(LlmCallContext)가 row PK·workflowId·executionId 를 담아야 한다.
      const secondCallCtx = mockLlmService.chat.mock.calls[1][2] as Record<
        string,
        unknown
      >;
      expect(secondCallCtx).toEqual(
        expect.objectContaining({
          executionId: 'exec-cr-1',
          workflowId: 'wf-cr-1',
          nodeExecutionId: 'nodeexec-row-cr',
        }),
      );
      // 회귀 방지: 정의 id 가 row PK 자리에 유입되면 안 된다.
      expect(secondCallCtx.nodeExecutionId).not.toBe('node-def-cr');
    });

    it('routes to error port after exceeding maxCollectionRetries', async () => {
      mockLlmService.chat.mockResolvedValue(
        finalizeCall({ senderName: null, orderNumber: null }),
      );

      const rawResult = await handler.processMultiTurnMessage(
        'nope',
        retryState({ maxCollectionRetries: 2 }),
      );

      const { output, port } = asNodeHandlerOutput(rawResult);
      expect(port).toBe('error');

      // Both error and result coexist on max_retries (partial result preserved).
      const err = getError(output);
      expect(err.code).toBe('MAX_COLLECTION_RETRIES_EXCEEDED');
      const errDetails = err.details as Record<string, unknown>;
      expect(errDetails.turnCount).toBe(2);
      expect(errDetails.collectionRetryCount).toBe(3);
      expect(Array.isArray(errDetails.missingFields)).toBe(true);
      // spec §5.3 — MAX_COLLECTION_RETRIES_EXCEEDED is deterministic → not
      // retryable.
      expect(errDetails.retryable).toBe(false);
      expect(errDetails.retryAfterSec).toBeUndefined();

      const result = getResult(output);
      expect(result.endReason).toBe('max_retries');
      const extracted = result.extracted as Record<string, unknown>;
      expect(extracted.orderNumber).toBeNull();

      // initial + 2 retries = 3 chat calls total before giving up
      expect(mockLlmService.chat).toHaveBeenCalledTimes(3);
    });

    it('appends a tool-role feedback message that carries missing fields', async () => {
      mockLlmService.chat
        .mockResolvedValueOnce(
          finalizeCall(
            { senderName: null, orderNumber: null },
            { callId: 'c1' },
          ),
        )
        .mockResolvedValueOnce(
          finalizeCall(
            { senderName: 'John', orderNumber: 'O-99' },
            { callId: 'c2' },
          ),
        );

      const rawResult = await handler.processMultiTurnMessage(
        'sure',
        retryState(),
      );

      const { output } = asNodeHandlerOutput(rawResult);
      const messages = getResult(output).messages as Array<{
        role: string;
        content: string;
        toolCallId?: string;
      }>;
      const feedback = messages.find(
        (m) =>
          m.role === 'tool' &&
          typeof m.content === 'string' &&
          m.content.includes('incomplete_extraction'),
      );
      expect(feedback).toBeDefined();
      expect(feedback?.toolCallId).toBe('c1');
    });

    it('treats content-only responses as waiting and leaves retry count untouched', async () => {
      mockLlmService.chat.mockResolvedValue(
        contentOnly('상품번호를 알려주세요'),
      );

      const result = await handler.processMultiTurnMessage(
        '123-ABC',
        retryState(),
      );

      const output = result as Record<string, unknown>;
      expect(output.status).toBe('waiting_for_input');
      const conv = output.output as Record<string, unknown>;
      const partial = conv.partial as Record<string, unknown>;
      expect(partial.collectionRetryCount).toBe(0);
    });
  });

  describe('buildMultiTurnFinalOutput', () => {
    it('builds output with user_ended reason', () => {
      const state = {
        model: 'gpt-4o',
        outputSchema: [
          {
            name: 'senderName',
            type: 'string',
            description: 'Name',
            required: true,
          },
        ],
        partialResult: { senderName: 'John' },
        messages: [{ role: 'user', content: 'John' }],
        turnCount: 2,
        maxTurns: 10,
        maxCollectionRetries: 3,
        collectionRetryCount: 0,
        totalInputTokens: 100,
        totalOutputTokens: 30,
        totalThinkingTokens: 0,
        turnDebugHistory: [],
      };

      const rawResult = handler.buildMultiTurnFinalOutput(
        state as never,
        'user_ended',
      );

      const { output, port, status, meta } = asNodeHandlerOutput(rawResult);
      expect(port).toBe('user_ended');
      expect(status).toBe('ended');
      const result = getResult(output);
      expect(result.endReason).toBe('user_ended');
      const extracted = result.extracted as Record<string, unknown>;
      expect(extracted.senderName).toBe('John');
      expect(meta.interactionType).toBeUndefined();
      expect(typeof meta.durationMs).toBe('number');
    });

    it('echoes rawConfig (model / instructions / inputField templates) when state carries it', () => {
      const state = {
        model: 'gpt-4o',
        outputSchema: [
          {
            name: 'senderName',
            type: 'string',
            description: 'Name',
            required: true,
          },
        ],
        partialResult: { senderName: 'John' },
        messages: [{ role: 'user', content: 'John' }],
        turnCount: 2,
        maxTurns: 10,
        maxCollectionRetries: 3,
        collectionRetryCount: 0,
        totalInputTokens: 100,
        totalOutputTokens: 30,
        totalThinkingTokens: 0,
        turnDebugHistory: [],
        instructions: 'extract',
        examples: [],
        rawConfig: {
          mode: 'multi_turn' as const,
          model: '{{ vars.model }}',
          outputSchema: [
            {
              name: 'senderName',
              type: 'string',
              description: 'Name',
              required: true,
            },
          ],
          instructions: '{{ vars.instructions }}',
          examples: [{ input: 'a', output: { senderName: 'a' } }],
          inputField: '{{ $node["X"].output.message }}',
          maxTurns: 7,
          maxCollectionRetries: 2,
        },
      };

      const rawResult = handler.buildMultiTurnFinalOutput(
        state as never,
        'completed',
      );

      const { config } = asNodeHandlerOutput(rawResult);
      expect(config.model).toBe('{{ vars.model }}');
      expect(config.instructions).toBe('{{ vars.instructions }}');
      expect(config.inputField).toBe('{{ $node["X"].output.message }}');
      expect(config.maxTurns).toBe(7);
      expect(config.maxCollectionRetries).toBe(2);
      expect(config.examples).toEqual([
        { input: 'a', output: { senderName: 'a' } },
      ]);
    });

    it('falls back to evaluated state values when rawConfig is omitted', () => {
      const state = {
        model: 'gpt-4o',
        outputSchema: [
          {
            name: 'senderName',
            type: 'string',
            description: 'Name',
            required: true,
          },
        ],
        partialResult: {},
        messages: [],
        turnCount: 0,
        maxTurns: 9,
        maxCollectionRetries: 4,
        collectionRetryCount: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalThinkingTokens: 0,
        turnDebugHistory: [],
        instructions: 'fallback-instructions',
        examples: [],
      };

      const rawResult = handler.buildMultiTurnFinalOutput(
        state as never,
        'user_ended',
      );

      const { config } = asNodeHandlerOutput(rawResult);
      expect(config.mode).toBe('multi_turn');
      expect(config.model).toBe('gpt-4o');
      expect(config.instructions).toBe('fallback-instructions');
      expect(config.maxTurns).toBe(9);
      expect(config.maxCollectionRetries).toBe(4);
      expect(config.inputField).toBeUndefined();
    });
  });

  describe('endMultiTurnConversation — engine errorPayload contract (deliberate self-fill)', () => {
    // spec/4-nodes/3-ai/3-information-extractor.md §5.3 — IE 의 retryable 은
    // code 기반 invariant (LLM_CALL_FAILED → true) 다. 엔진의 handleAiTurnError 가
    // 넘기는 (errorPayload, failedUserMessage, failedUserMessageSource) 뒤 세 인자를
    // IE 는 의도적으로 무시하고 self-fill 한다 (handler 의 endMultiTurnConversation
    // docblock 이 SoT). 미래의 잘못된 "fix"(errorPayload verbatim relay → §5.3 위반)를
    // 막는 회귀 핀.
    function errorState(): Record<string, unknown> {
      return {
        model: 'gpt-4o',
        outputSchema: [
          {
            name: 'senderName',
            type: 'string',
            description: 'Name',
            required: true,
          },
          {
            name: 'orderNumber',
            type: 'string',
            description: 'Order',
            required: true,
          },
        ],
        partialResult: { senderName: 'John', orderNumber: null },
        messages: [
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: 'order?' },
        ],
        turnCount: 3,
        collectionRetryCount: 1,
        maxTurns: 10,
        maxCollectionRetries: 3,
        totalInputTokens: 40,
        totalOutputTokens: 12,
        totalThinkingTokens: 0,
        turnDebugHistory: [],
      };
    }

    it('ignores the engine errorPayload and self-fills the §5.3 error envelope', () => {
      // 엔진이 status 기반으로 분류해 넘길 법한, IE self-fill 과 "정면으로 다른"
      // payload — code=LLM_RATE_LIMIT, retryable=false, 커스텀 message/retryAfterSec.
      const enginePayload = {
        code: 'LLM_RATE_LIMIT',
        message: 'Anthropic API returned 429 (Too Many Requests)',
        details: { retryable: false, retryAfterSec: 30, provider: 'anthropic' },
      };

      const rawResult = handler.endMultiTurnConversation(
        errorState(),
        'error',
        enginePayload,
        'the user message that triggered the failed turn',
        'ai_message',
      );

      const { output, port, status } = asNodeHandlerOutput(rawResult);
      expect(port).toBe('error');
      expect(status).toBe('ended');

      const err = getError(output);
      // errorPayload.code(LLM_RATE_LIMIT) 가 아니라 IE self-synthesized code.
      expect(err.code).toBe('LLM_CALL_FAILED');
      // errorPayload.message 가 아니라 IE 의 generic message.
      expect(err.message).toBe(
        'Conversation terminated due to LLM call failure',
      );
      const details = err.details as Record<string, unknown>;
      // §5.3 code-기반 invariant — errorPayload.details.retryable(false) 무시하고 true.
      expect(details.retryable).toBe(true);
      // errorPayload.details 의 부가 필드(retryAfterSec/provider)는 유입되지 않음.
      expect(details.retryAfterSec).toBeUndefined();
      expect(details.provider).toBeUndefined();
      // IE 자체 context 는 보존.
      expect(details.turnCount).toBe(3);
      expect(details.collectionRetryCount).toBe(1);

      // §5.3 — 부분 수집 결과가 output.result 로 병존.
      const result = getResult(output);
      expect(result.endReason).toBe('error');
      const extracted = result.extracted as Record<string, unknown>;
      expect(extracted.senderName).toBe('John');
      expect(extracted.orderNumber).toBeNull();

      // IE 는 retry_last_turn 미지원 → failedUserMessage 를 넘겨도 _retryState 미emit.
      expect(
        (rawResult as Record<string, unknown>)._retryState,
      ).toBeUndefined();
    });

    it('produces the same self-filled envelope when errorPayload is omitted (direct callers)', () => {
      const rawResult = handler.endMultiTurnConversation(errorState(), 'error');
      const { output, port } = asNodeHandlerOutput(rawResult);
      expect(port).toBe('error');
      const err = getError(output);
      expect(err.code).toBe('LLM_CALL_FAILED');
      expect((err.details as Record<string, unknown>).retryable).toBe(true);
    });
  });
});
