import { BadRequestException, NotFoundException } from '@nestjs/common';
import { LLM_CHAT_DEFAULT_TIMEOUT_MS, LlmService } from './llm.service';
import { StubLlmClient } from './clients/stub.client';
import { MAX_MODEL_LIST_SIZE } from './list-models-cap';
import {
  assertMatchesContract,
  contractForDto,
} from '../../shared/testing/response-contract';
import { ModelTestConnectionResultDto } from '../model-config/dto/responses/model-config-response.dto';
import {
  isLlmStreamingUnsupported,
  type ChatStreamEvent,
} from './interfaces/llm-client.interface';
import { APPLY_MODEL_DEFAULTS } from './model-default-params';

// ─── Shared test fixtures ────────────────────────────────────────────────────

/** OpenAI text-embedding-3-small: 1536 dimensions */
const OPENAI_SMALL_DIM = 1536; // text-embedding-3-small

const EMBEDDING_CONFIG_FIXTURE = {
  id: 'emb-1',
  kind: 'embedding',
  provider: 'openai',
  defaultModel: 'text-embedding-3-small',
  apiKey: 'encrypted',
} as const;

describe('LlmService', () => {
  let service: LlmService;
  let mockModelConfigService: Record<string, jest.Mock>;
  let mockClientFactory: Record<string, jest.Mock>;
  let mockClient: Record<string, jest.Mock>;
  let mockConfigService: Record<string, jest.Mock>;
  let llmStubMode: boolean | undefined;

  beforeEach(() => {
    mockClient = {
      chat: jest.fn().mockResolvedValue({
        content: 'response',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        model: 'gpt-4o',
        finishReason: 'stop',
      }),
      embed: jest.fn().mockResolvedValue([[0.1, 0.2]]),
      testConnection: jest.fn().mockResolvedValue(true),
      listModels: jest.fn().mockResolvedValue([]),
    };

    // testConnection/listModels 는 kind 무관 조회를 위해 findEntity 를 쓴다.
    // 기본 mock 은 chat 설정(kind 포함)으로, embedding 테스트가 개별 override 한다.
    mockModelConfigService = {
      getDecryptedApiKey: jest.fn().mockReturnValue('sk-decrypted-key'),
      findEntity: jest.fn().mockResolvedValue({
        id: 'config-1',
        kind: 'chat',
        provider: 'openai',
        defaultModel: 'gpt-4o',
        apiKey: 'encrypted',
      }),
      findDefault: jest.fn().mockResolvedValue(null),
      resolveEmbedding: jest.fn().mockResolvedValue({
        config: {
          id: 'emb-1',
          kind: 'embedding',
          defaultModel: 'text-embedding-3-small',
        },
        model: 'text-embedding-3-small',
      }),
      // C-2 cluster 4: LlmService.onModuleInit 가 캐시 무효화 리스너를 여기 등록한다.
      onConfigInvalidated: jest.fn(),
    };

    mockClientFactory = {
      create: jest.fn().mockReturnValue(mockClient),
    };

    const mockUsageLogService = {
      record: jest.fn().mockResolvedValue(undefined),
    };
    // refactor M-6: LLM_STUB_MODE 는 ConfigService(`llm.stubMode`)로 이전 — 기본 OFF.
    // review W1: key-specific mock — `llm.stubMode` 외 키는 undefined (미래 키 추가 시 오탐 방지).
    llmStubMode = undefined;
    mockConfigService = {
      get: jest.fn((key: string) =>
        key === 'llm.stubMode' ? llmStubMode : undefined,
      ),
    };
    service = new LlmService(
      mockModelConfigService as never,
      mockClientFactory as never,
      mockUsageLogService as never,
      mockConfigService as never,
    );
  });

  describe('chat', () => {
    it('should resolve config and call client.chat', async () => {
      const config = {
        id: 'config-1',
        provider: 'openai',
        defaultModel: 'gpt-4o',
        apiKey: 'encrypted',
      } as any;
      const params = {
        model: 'gpt-4o',
        messages: [{ role: 'user' as const, content: 'Hello' }],
      };

      const result = await service.chat(config, params);

      expect(mockModelConfigService.getDecryptedApiKey).toHaveBeenCalledWith(
        config,
      );
      expect(mockClientFactory.create).toHaveBeenCalledWith({
        provider: 'openai',
        apiKey: 'sk-decrypted-key',
        defaultModel: 'gpt-4o',
        baseUrl: undefined,
      });
      // 호출 쪽 신호가 없어도 기본 타임아웃의 신호가 넘어간다(CLE-T-0R5SYN).
      expect(mockClient.chat).toHaveBeenCalledWith(
        params,
        expect.any(AbortSignal),
      );
      expect(result.content).toBe('response');
    });

    // CLE-T-GG3WPZ: 기본 파라미터는 호출 쪽이 옵션으로 고를 때만 채운다.
    describe('applyModelDefaults option', () => {
      const chatConfig = {
        id: 'config-1',
        kind: 'chat',
        provider: 'openai',
        defaultModel: 'gpt-4o',
        apiKey: 'encrypted',
        defaultParams: { temperature: 0.2, max_tokens: 1024 },
      } as never;
      const bare = {
        model: 'gpt-4o',
        messages: [{ role: 'user' as const, content: 'Hello' }],
      };

      it('fills empty temperature · maxTokens from defaultParams when opted in', async () => {
        await service.chat(chatConfig, bare, undefined, {
          applyModelDefaults: true,
        });
        expect(mockClient.chat).toHaveBeenCalledWith(
          { ...bare, temperature: 0.2, maxTokens: 1024 },
          expect.any(AbortSignal),
        );
      });

      it('keeps the caller values when opted in', async () => {
        await service.chat(
          chatConfig,
          { ...bare, temperature: 0.9, maxTokens: 10 },
          undefined,
          { applyModelDefaults: true },
        );
        expect(mockClient.chat).toHaveBeenCalledWith(
          { ...bare, temperature: 0.9, maxTokens: 10 },
          expect.any(AbortSignal),
        );
      });

      it('does not read defaultParams without the option', async () => {
        await service.chat(chatConfig, bare);
        expect(mockClient.chat).toHaveBeenCalledWith(
          bare,
          expect.any(AbortSignal),
        );
      });

      // CLE-T-AM7JS0: 호출 쪽이 넘기는 상수가 옵션 이름 · 값과 어긋나면 기본값이 조용히 빠진다.
      it('APPLY_MODEL_DEFAULTS is the opt-in option itself', async () => {
        expect(APPLY_MODEL_DEFAULTS).toEqual({ applyModelDefaults: true });

        await service.chat(chatConfig, bare, undefined, APPLY_MODEL_DEFAULTS);

        expect(mockClient.chat).toHaveBeenCalledWith(
          { ...bare, temperature: 0.2, maxTokens: 1024 },
          expect.any(AbortSignal),
        );
      });
    });

    it('forwards opts.signal to client.chat as-is when timeoutMs is 0 (node-cancellation 컨벤션, parallel-p2 followups §1)', async () => {
      const config = {
        id: 'config-1',
        provider: 'openai',
        defaultModel: 'gpt-4o',
        apiKey: 'encrypted',
      } as never;
      mockClient.chat.mockResolvedValue({ content: 'ok' } as never);
      const controller = new AbortController();
      const params = { model: 'gpt-4o', messages: [] as never[] };
      await service.chat(config, params as never, undefined, {
        signal: controller.signal,
        timeoutMs: 0,
      });
      expect(mockClient.chat).toHaveBeenCalledWith(params, controller.signal);
    });

    // CLE-T-0R5SYN: timeoutMs 를 넘기지 않은 호출도 10분이 지나면 끊는다. `0` 은 끈다.
    describe('기본 타임아웃', () => {
      const config = {
        id: 'config-1',
        provider: 'openai',
        defaultModel: 'gpt-4o',
        apiKey: 'encrypted',
      } as never;
      const params = { model: 'gpt-4o', messages: [] as never[] };

      it('기본값은 10분이다', () => {
        expect(LLM_CHAT_DEFAULT_TIMEOUT_MS).toBe(600_000);
      });

      it('timeoutMs 를 넘기지 않으면 10분 뒤 요청을 끊고 타임아웃 오류를 던진다', async () => {
        jest.useFakeTimers();
        try {
          let captured: AbortSignal | undefined;
          mockClient.chat.mockImplementation(
            (_p: unknown, signal?: AbortSignal) => {
              captured = signal;
              return new Promise<never>(() => {});
            },
          );
          const pending = service
            .chat(config, params as never, undefined, {
              disableInnerRetry: true,
            })
            .catch((err_: unknown) => err_);

          await jest.advanceTimersByTimeAsync(LLM_CHAT_DEFAULT_TIMEOUT_MS - 1);
          expect(captured?.aborted).toBe(false);

          await jest.advanceTimersByTimeAsync(1);
          const err = await pending;
          expect(err).toBeInstanceOf(Error);
          expect((err as Error).message).toBe(
            `Request timed out after ${LLM_CHAT_DEFAULT_TIMEOUT_MS}ms`,
          );
          expect(captured?.aborted).toBe(true);
        } finally {
          jest.useRealTimers();
        }
      });

      it('기본값에서도 호출 쪽 신호를 합쳐 넘겨 실행 취소가 요청까지 닿는다', async () => {
        let captured: AbortSignal | undefined;
        mockClient.chat.mockImplementation(
          (_p: unknown, signal?: AbortSignal) =>
            new Promise<never>((_, reject) => {
              captured = signal;
              signal?.addEventListener('abort', () =>
                reject(
                  Object.assign(new Error('aborted'), { name: 'AbortError' }),
                ),
              );
            }),
        );
        const controller = new AbortController();
        const call = service.chat(config, params as never, undefined, {
          signal: controller.signal,
          disableInnerRetry: true,
        });
        await new Promise((r) => setImmediate(r));
        expect(captured).not.toBe(controller.signal);
        expect(captured?.aborted).toBe(false);

        controller.abort();

        await expect(call).rejects.toThrow('aborted');
        expect(captured?.aborted).toBe(true);
      });

      it('timeoutMs 가 0 이면 타임아웃 없이 신호 없는 호출 그대로 보낸다', async () => {
        mockClient.chat.mockResolvedValue({ content: 'ok' } as never);
        await service.chat(config, params as never, undefined, {
          timeoutMs: 0,
        });
        expect(mockClient.chat).toHaveBeenCalledWith(params, undefined);
      });
    });

    // SDK 재전송이 남으면 호출 쪽 재시도와 곱해진다(CLE-T-RA2J6H).
    describe('disableInnerRetry 는 SDK 재전송까지 끈다', () => {
      const config = { provider: 'openai', defaultModel: 'gpt-4o' } as never;
      const params = { model: 'gpt-4o', messages: [] as never[] };
      const noSdkRetry = { disableSdkRetry: true };

      it.each([0, 5_000])(
        'chat 은 시한이 %d 여도 클라이언트에 알린다',
        async (timeoutMs) => {
          mockClient.chat.mockResolvedValue({ content: 'ok' } as never);
          await service.chat(config, params as never, undefined, {
            timeoutMs,
            disableInnerRetry: true,
          });
          expect((mockClient.chat.mock.calls[0] as unknown[])[2]).toEqual(
            noSdkRetry,
          );
        },
      );

      it.each([undefined, 5_000])(
        'embed 는 시한이 %s 여도 묶음마다 알린다',
        async (timeoutMs) => {
          mockClient.embed.mockImplementation((texts: string[]) =>
            Promise.resolve(texts.map(() => [0.1])),
          );
          await service.embed(
            config,
            Array.from({ length: 21 }, (_, i) => `글 ${i}`),
            'e5',
            { timeoutMs, disableInnerRetry: true },
          );
          expect(
            mockClient.embed.mock.calls.map((call: unknown[]) => call[3]),
          ).toEqual([noSdkRetry, noSdkRetry]);
        },
      );

      it('옵션을 주지 않은 호출은 SDK 재전송을 그대로 둔다', async () => {
        mockClient.chat.mockResolvedValue({ content: 'ok' } as never);
        mockClient.embed.mockResolvedValue([[0.1]]);
        await service.chat(config, params as never);
        await service.embed(config, ['글'], 'e5');
        expect(mockClient.chat.mock.calls[0]).toHaveLength(2);
        expect(mockClient.embed.mock.calls[0]).toHaveLength(3);
      });
    });

    // 실행을 중지해도 429 재시도 대기가 끝날 때까지 노드가 멈추지 않으면 안 된다.
    describe('429 재시도와 signal', () => {
      const config = { provider: 'openai', defaultModel: 'gpt-4o' } as never;
      const params = { model: 'gpt-4o', messages: [] as never[] };
      const rateLimited = () => new Error('429 Too Many Requests');
      const chat = (signal?: AbortSignal) =>
        service.chat(config, params as never, undefined, { signal });

      beforeEach(() => {
        jest.useFakeTimers();
      });
      afterEach(() => {
        jest.useRealTimers();
      });

      it('재시도를 기다리는 동안 끊기면 다시 부르지 않고 바로 중단 이유로 끝낸다', async () => {
        mockClient.chat.mockRejectedValue(rateLimited());
        const controller = new AbortController();
        const settled = jest.fn();
        void chat(controller.signal).catch(settled);
        await jest.advanceTimersByTimeAsync(500);
        expect(mockClient.chat).toHaveBeenCalledTimes(1);
        expect(settled).not.toHaveBeenCalled();

        const reason = new DOMException('stopped', 'AbortError');
        controller.abort(reason);
        await jest.advanceTimersByTimeAsync(0);
        expect(settled).toHaveBeenCalledTimes(1);
        expect((settled.mock.calls as unknown[][])[0][0]).toBe(reason);
        expect(jest.getTimerCount()).toBe(0);

        await jest.advanceTimersByTimeAsync(60_000);
        expect(mockClient.chat).toHaveBeenCalledTimes(1);
      });

      // AI 노드는 이 에러를 고정 메시지의 취소 에러로 감싼다(CLE-EXEC-CANCEL 규칙 3).
      it.each([
        ['SDK 의 중단 에러', new Error('Request was aborted.')],
        ['중지와 겹친 429', rateLimited()],
      ])(
        '요청이 나가 있는 동안 끊기면 다시 부르지 않고 그 요청의 에러를 던진다: %s',
        async (_name, sdkError) => {
          let fail = (_err: Error): void => undefined;
          mockClient.chat.mockImplementation(
            () =>
              new Promise<never>((_resolve, reject) => {
                fail = reject;
              }),
          );
          const controller = new AbortController();
          const outcome = chat(controller.signal).catch((err: unknown) => err);
          await jest.advanceTimersByTimeAsync(0);

          controller.abort(new DOMException('stopped', 'AbortError'));
          fail(sdkError);
          expect(await outcome).toBe(sdkError);
          expect(jest.getTimerCount()).toBe(0);
          await jest.advanceTimersByTimeAsync(60_000);
          expect(mockClient.chat).toHaveBeenCalledTimes(1);
        },
      );

      it.each([
        ['신호를 넘기지 않으면', undefined],
        ['신호가 끊기지 않으면', new AbortController().signal],
      ])(
        '%s 1초 · 2초 · 4초를 기다려 세 번 더 부른다',
        async (_name, signal) => {
          mockClient.chat.mockRejectedValue(rateLimited());
          const failed = expect(chat(signal)).rejects.toThrow('429');
          const calls: number[] = [];
          for (const ms of [999, 1, 1_999, 1, 3_999, 1, 60_000]) {
            await jest.advanceTimersByTimeAsync(ms);
            calls.push(mockClient.chat.mock.calls.length);
          }
          await failed;
          expect(calls).toEqual([1, 2, 2, 3, 3, 4, 4]);
        },
      );
    });

    // 회귀: withAbortTimeout 콜백이 넘기는 timeout signal 이 실제로 client.chat 에
    // 전달돼, 타임아웃 발화 시 그 signal 이 abort 상태가 되는지 고정. (과거 0-arity
    // 콜백은 이 signal 을 버려 타임아웃이 provider 요청을 취소하지 못하고 leak.)
    it('aborts the signal passed to client.chat when the app-level timeoutMs fires', async () => {
      const config = {
        id: 'config-1',
        provider: 'openai',
        defaultModel: 'gpt-4o',
        apiKey: 'encrypted',
      } as never;
      let captured: AbortSignal | undefined;
      // client.chat 이 hang(never resolve) — timeout 타이머가 race 를 이긴다.
      mockClient.chat.mockImplementation(
        (_p: unknown, signal?: AbortSignal) => {
          captured = signal;
          return new Promise<never>(() => {});
        },
      );
      const params = { model: 'gpt-4o', messages: [] as never[] };
      await expect(
        service.chat(config, params as never, undefined, {
          timeoutMs: 10,
          disableInnerRetry: true,
        }),
      ).rejects.toThrow(/timed out/i);
      expect(captured).toBeDefined();
      expect(captured!.aborted).toBe(true);
    });

    // 회귀: opts.signal(execution abort) 과 timeout signal 이 병합돼, 둘 중
    // execution abort 만으로도 client.chat signal 이 abort 되는지 고정.
    it('merges opts.signal with the timeout signal (execution abort propagates too)', async () => {
      const config = {
        id: 'config-1',
        provider: 'openai',
        defaultModel: 'gpt-4o',
        apiKey: 'encrypted',
      } as never;
      let captured: AbortSignal | undefined;
      // 실 provider client 처럼 abort 에 반응해 reject → withAbortTimeout race 가 settle
      // 되어 내부 setTimeout 이 clearTimeout 된다 (open handle 누수 방지 — 프로젝트
      // "zero open handle" 불변식, jest.config.ts).
      mockClient.chat.mockImplementation(
        (_p: unknown, signal?: AbortSignal) =>
          new Promise<never>((_, reject) => {
            captured = signal;
            signal?.addEventListener('abort', () =>
              reject(
                Object.assign(new Error('aborted'), { name: 'AbortError' }),
              ),
            );
          }),
      );
      const controller = new AbortController();
      const params = { model: 'gpt-4o', messages: [] as never[] };
      const call = service.chat(config, params as never, undefined, {
        timeoutMs: 60000,
        signal: controller.signal,
        disableInnerRetry: true,
      });
      // client.chat 이 호출돼 captured 가 set 될 때까지 한 tick 양보.
      await new Promise((r) => setImmediate(r));
      // 아직 timeout(60s) 전 — execution abort 를 발화시키면 병합 signal 도 abort.
      controller.abort();
      await expect(call).rejects.toThrow();
      expect(captured).toBeDefined();
      expect(captured!.aborted).toBe(true);
    });

    // spec/5-system/6-websocket-protocol.md §4.4.6 — `source` is a
    // transport-only marker for WebSocket emit. LlmService must strip it
    // before forwarding to provider clients so LLM APIs only see the
    // canonical {role, content, toolCalls?, toolCallId?} shape.
    describe('source field stripping (spec §4.4.6)', () => {
      const config = {
        id: 'config-1',
        provider: 'openai',
        defaultModel: 'gpt-4o',
        apiKey: 'encrypted',
      } as never;

      it("strips source: 'live' before calling provider client", async () => {
        await service.chat(config, {
          model: 'gpt-4o',
          messages: [
            { role: 'user', content: 'hi', source: 'live' },
            { role: 'assistant', content: 'hello', source: 'live' },
          ],
        });
        const forwarded = mockClient.chat.mock.calls[0][0] as {
          messages: Array<Record<string, unknown>>;
        };
        expect(forwarded.messages).toEqual([
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: 'hello' },
        ]);
        for (const m of forwarded.messages) {
          expect(m).not.toHaveProperty('source');
        }
      });

      it("strips source: 'injected' before calling provider client", async () => {
        await service.chat(config, {
          model: 'gpt-4o',
          messages: [
            {
              role: 'user',
              content: '[from Template] start',
              source: 'injected',
            },
            { role: 'user', content: 'live', source: 'live' },
          ],
        });
        const forwarded = mockClient.chat.mock.calls[0][0] as {
          messages: Array<Record<string, unknown>>;
        };
        expect(forwarded.messages[0]).not.toHaveProperty('source');
        expect(forwarded.messages[1]).not.toHaveProperty('source');
        expect(forwarded.messages[0].content).toBe('[from Template] start');
      });

      it('passes through unrelated fields (toolCalls, toolCallId) intact', async () => {
        await service.chat(config, {
          model: 'gpt-4o',
          messages: [
            {
              role: 'assistant',
              content: '',
              toolCalls: [
                { id: 'call_1', name: 'get_weather', arguments: '{}' },
              ],
              source: 'live',
            },
            {
              role: 'tool',
              content: '{"temp":12}',
              toolCallId: 'call_1',
              source: 'live',
            },
          ],
        });
        const forwarded = mockClient.chat.mock.calls[0][0] as {
          messages: Array<Record<string, unknown>>;
        };
        expect(forwarded.messages[0]).toEqual({
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'call_1', name: 'get_weather', arguments: '{}' }],
        });
        expect(forwarded.messages[1]).toEqual({
          role: 'tool',
          content: '{"temp":12}',
          toolCallId: 'call_1',
        });
      });

      it('preserves other ChatParams fields (model, temperature, tools)', async () => {
        await service.chat(config, {
          model: 'gpt-4o',
          messages: [{ role: 'user', content: 'hi', source: 'live' }],
          temperature: 0.5,
          maxTokens: 100,
          tools: [{ name: 't', description: 'd', parameters: {} }],
        });
        const forwarded = mockClient.chat.mock.calls[0][0] as Record<
          string,
          unknown
        >;
        expect(forwarded.model).toBe('gpt-4o');
        expect(forwarded.temperature).toBe(0.5);
        expect(forwarded.maxTokens).toBe(100);
        expect(forwarded.tools).toEqual([
          { name: 't', description: 'd', parameters: {} },
        ]);
      });

      it('handles messages with no source field (older callers)', async () => {
        await service.chat(config, {
          model: 'gpt-4o',
          messages: [{ role: 'user', content: 'hi' }],
        });
        const forwarded = mockClient.chat.mock.calls[0][0] as {
          messages: Array<Record<string, unknown>>;
        };
        expect(forwarded.messages).toEqual([{ role: 'user', content: 'hi' }]);
      });
    });
  });

  // [LLM 클라이언트](CLE-AI-LLM) 「호출 신뢰성 계약」: `chatStream` 은 `withRetry` 를 거치지
  // 않아 스트림을 열 때도 도중에도 다시 열지 않는다. 열기 실패는 클라이언트가 `error` 이벤트로
  // 바꾸고 SDK 재전송(`LLM_SDK_MAX_RETRIES`)만 있다(CLE-T-0R5SYN). 앱 타임아웃도 걸지 않는다.
  // 사용량은 `done` 이벤트에서만 기록한다.
  describe('chatStream', () => {
    const config = {
      id: 'config-1',
      workspaceId: 'ws-1',
      provider: 'openai',
      defaultModel: 'gpt-4o',
      apiKey: 'encrypted',
    } as never;
    const params = {
      model: 'gpt-4o',
      messages: [{ role: 'user' as const, content: 'hi' }],
    };
    const usage = { inputTokens: 3, outputTokens: 2, totalTokens: 5 };

    function streamOf(events: ChatStreamEvent[]): jest.Mock {
      return jest.fn(async function* () {
        for (const ev of events) yield ev;
      });
    }

    const recordMock = (): jest.Mock =>
      (service as unknown as { usageLogService: { record: jest.Mock } })
        .usageLogService.record;

    async function drain(
      stream: AsyncIterable<ChatStreamEvent>,
      seen: ChatStreamEvent[] = [],
    ): Promise<ChatStreamEvent[]> {
      for await (const ev of stream) seen.push(ev);
      return seen;
    }

    // CLE-T-GG3WPZ: 어시스턴트처럼 옵션을 고른 호출만 기본 파라미터를 받는다.
    it('fills empty params from defaultParams only when opted in', async () => {
      const chatConfig = {
        ...(config as object),
        kind: 'chat',
        defaultParams: { temperature: 0.4, max_tokens: 2048 },
      } as never;
      mockClient.stream = streamOf([]);

      await drain(
        service.chatStream(chatConfig, params, undefined, undefined, {
          applyModelDefaults: true,
        }),
      );
      await drain(service.chatStream(chatConfig, params));

      expect((mockClient.stream as jest.Mock).mock.calls[0][0]).toEqual({
        ...params,
        temperature: 0.4,
        maxTokens: 2048,
      });
      expect((mockClient.stream as jest.Mock).mock.calls[1][0]).toEqual(params);
    });

    it('429 error 이벤트를 받으면 다시 열지 않고 그 이벤트를 넘긴다', async () => {
      const rateLimited: ChatStreamEvent = {
        type: 'error',
        code: 'LLM_RATE_LIMIT',
        message: '429 rate limit exceeded',
      };
      mockClient.stream = streamOf([rateLimited]);

      const events = await drain(service.chatStream(config, params));

      expect(events).toEqual([rateLimited]);
      expect(mockClient.stream).toHaveBeenCalledTimes(1);
    });

    it('스트림을 열 때 429 예외가 나면 다시 열지 않고 그 예외를 던진다', async () => {
      const failure = new Error('429 rate limit exceeded');
      mockClient.stream = jest.fn(() => ({
        [Symbol.asyncIterator]: () => ({
          next: () => Promise.reject(failure),
        }),
      }));

      await expect(drain(service.chatStream(config, params))).rejects.toBe(
        failure,
      );
      expect(mockClient.stream).toHaveBeenCalledTimes(1);
    });

    it('done 으로 끝나면 사용량을 한 번 기록한다', async () => {
      mockClient.stream = streamOf([
        { type: 'text_delta', delta: 'ok' },
        { type: 'done', usage, model: 'gpt-4o-2024', finishReason: 'stop' },
      ]);

      await drain(service.chatStream(config, params));

      expect(recordMock()).toHaveBeenCalledTimes(1);
      expect(recordMock()).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 'ws-1',
          llmConfigId: 'config-1',
          provider: 'openai',
          model: 'gpt-4o-2024',
          usage,
        }),
      );
    });

    it('error 이벤트로 끝나면 사용량을 기록하지 않는다', async () => {
      mockClient.stream = streamOf([
        { type: 'text_delta', delta: 'partial' },
        { type: 'error', code: 'LLM_CONNECTION_ERROR', message: 'reset' },
      ]);

      await drain(service.chatStream(config, params));

      expect(recordMock()).not.toHaveBeenCalled();
    });

    it('스트림을 열 때 예외가 나면 사용량을 기록하지 않는다', async () => {
      mockClient.stream = jest.fn(() => ({
        [Symbol.asyncIterator]: () => ({
          next: () => Promise.reject(new Error('socket hang up')),
        }),
      }));

      await expect(drain(service.chatStream(config, params))).rejects.toThrow(
        'socket hang up',
      );
      expect(recordMock()).not.toHaveBeenCalled();
    });

    it('읽는 쪽이 done 전에 멈추면 사용량을 기록하지 않는다', async () => {
      mockClient.stream = streamOf([
        { type: 'text_delta', delta: 'partial' },
        { type: 'done', usage, model: 'gpt-4o', finishReason: 'stop' },
      ]);

      for await (const ev of service.chatStream(config, params)) {
        if (ev.type === 'text_delta') break;
      }

      expect(recordMock()).not.toHaveBeenCalled();
    });

    // CLE-T-AM7JS0: 어시스턴트는 이 판정으로 스트리밍 미지원 코드를 그대로 넘긴다
    // (REQ-ASSIST-012). 판정 기준을 `chatStream` 이 실제로 던지는 예외로 고정한다.
    describe('isLlmStreamingUnsupported', () => {
      async function thrownBy(
        stream: AsyncIterable<ChatStreamEvent>,
      ): Promise<unknown> {
        try {
          await drain(stream);
        } catch (err) {
          return err;
        }
        throw new Error('chatStream did not throw');
      }

      it('stream() 이 없는 클라이언트에 chatStream 이 던진 예외는 true', async () => {
        const err = await thrownBy(service.chatStream(config, params));

        expect(err).toBeInstanceOf(BadRequestException);
        expect(isLlmStreamingUnsupported(err)).toBe(true);
        // e2e(`workflow-assistant.e2e-spec.ts`)는 이 원문의 조각이 어시스턴트 이벤트에
        // 실리지 않는지 본다. 원문을 바꾸면 그쪽 조각도 고친다.
        expect((err as BadRequestException).getResponse()).toEqual({
          code: 'LLM_STREAMING_UNSUPPORTED',
          message:
            "Provider 'openai' does not support streaming in this release.",
        });
      });

      it('스트림을 열다 난 chatStream 예외는 false', async () => {
        mockClient.stream = jest.fn(() => ({
          [Symbol.asyncIterator]: () => ({
            next: () => Promise.reject(new Error('socket hang up')),
          }),
        }));

        const err = await thrownBy(service.chatStream(config, params));

        expect(isLlmStreamingUnsupported(err)).toBe(false);
      });

      it.each([
        [
          '다른 code 의 BadRequestException',
          new BadRequestException({ code: 'VALIDATION_FAILED' }),
        ],
        [
          '본문이 문자열인 BadRequestException',
          new BadRequestException('LLM_STREAMING_UNSUPPORTED'),
        ],
        [
          'HttpException 이 아닌 객체',
          { response: { code: 'LLM_STREAMING_UNSUPPORTED' } },
        ],
        ['undefined', undefined],
      ])('%s 는 false', (_label, err) => {
        expect(isLlmStreamingUnsupported(err)).toBe(false);
      });
    });

    it('취소로 온 done(aborted) 의 사용량이 0 이면 기록하지 않는다', async () => {
      mockClient.stream = streamOf([
        {
          type: 'done',
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          model: 'gpt-4o',
          finishReason: 'aborted',
        },
      ]);

      await drain(service.chatStream(config, params));

      expect(recordMock()).not.toHaveBeenCalled();
    });
  });

  describe('embed', () => {
    it('should batch texts into groups of 20', async () => {
      const config = {
        provider: 'openai',
        defaultModel: 'gpt-4o',
        apiKey: 'encrypted',
      } as any;

      // Generate 45 texts to verify batching
      const texts = Array.from({ length: 45 }, (_, i) => `text-${i}`);
      mockClient.embed
        .mockResolvedValueOnce(Array.from({ length: 20 }, () => [0.1]))
        .mockResolvedValueOnce(Array.from({ length: 20 }, () => [0.2]))
        .mockResolvedValueOnce(Array.from({ length: 5 }, () => [0.3]));

      const result = await service.embed(config, texts);

      expect(mockClient.embed).toHaveBeenCalledTimes(3);
      // inputType 생략 → document 기본값 전달.
      expect(mockClient.embed).toHaveBeenNthCalledWith(
        1,
        texts.slice(0, 20),
        undefined,
        'document',
      );
      expect(mockClient.embed).toHaveBeenNthCalledWith(
        2,
        texts.slice(20, 40),
        undefined,
        'document',
      );
      expect(mockClient.embed).toHaveBeenNthCalledWith(
        3,
        texts.slice(40, 45),
        undefined,
        'document',
      );
      expect(result).toHaveLength(45);
    });

    it('inputType "query" 를 각 배치에 그대로 전달한다(검색 경로)', async () => {
      // 최소 픽스처 — embed 경로는 provider/model 만 의미 있고 나머지 LlmConfig
      // 컬럼은 createClient mock 이 무시하므로 `as any` 로 타입만 충족(파일 내 embed
      // describe 의 기존 픽스처 패턴과 동일).
      const config = {
        provider: 'openai',
        defaultModel: 'gpt-4o',
        apiKey: 'encrypted',
      } as any;

      // 25개 → 20 + 5 두 배치. 두 배치 모두 inputType='query' 가 붙어야 한다.
      const texts = Array.from({ length: 25 }, (_, i) => `q-${i}`);
      mockClient.embed
        .mockResolvedValueOnce(Array.from({ length: 20 }, () => [0.1]))
        .mockResolvedValueOnce(Array.from({ length: 5 }, () => [0.2]));

      await service.embed(
        config,
        texts,
        'multilingual-e5-large',
        undefined /* opts */,
        'query',
      );

      expect(mockClient.embed).toHaveBeenCalledTimes(2);
      expect(mockClient.embed).toHaveBeenNthCalledWith(
        1,
        texts.slice(0, 20),
        'multilingual-e5-large',
        'query',
      );
      expect(mockClient.embed).toHaveBeenNthCalledWith(
        2,
        texts.slice(20, 25),
        'multilingual-e5-large',
        'query',
      );
    });

    it('timeout 설정 시에도 inputType 이 client.embed 로 전달된다(withAbortTimeout 경유)', async () => {
      // 최소 픽스처 (위 케이스와 동일 이유) — `as any` 로 타입만 충족.
      const config = {
        provider: 'openai',
        defaultModel: 'gpt-4o',
        apiKey: 'encrypted',
      } as any;

      mockClient.embed.mockResolvedValue([[0.1, 0.2]]);

      // timeoutMs 가 양수면 withAbortTimeout(() => client.embed(...)) 경로를 탄다.
      // 그래도 위치 인자 (batch, model, inputType) 는 보존되어야 한다.
      await service.embed(
        config,
        ['검색어'],
        'multilingual-e5-large',
        { timeoutMs: 5_000 },
        'query',
      );

      expect(mockClient.embed).toHaveBeenCalledWith(
        ['검색어'],
        'multilingual-e5-large',
        'query',
      );
    });

    // 부른 쪽이 답을 더 기다리지 않는데 429 재시도가 이어지면 쓰지 않을 요청이 나간다.
    describe('retrySignal', () => {
      const config = { provider: 'openai', defaultModel: 'e5' } as any;
      const rateLimited = () => new Error('429 Too Many Requests');
      const embedQuery = (retrySignal?: AbortSignal) =>
        service.embed(config, ['검색어'], 'e5', { retrySignal }, 'query');

      beforeEach(() => {
        jest.useFakeTimers();
      });
      afterEach(() => {
        jest.useRealTimers();
      });

      it('재시도를 기다리는 동안 끊기면 다시 요청하지 않고 바로 끝낸다', async () => {
        mockClient.embed.mockRejectedValue(rateLimited());
        const controller = new AbortController();
        const settled = jest.fn();
        void embedQuery(controller.signal).catch(settled);
        await jest.advanceTimersByTimeAsync(500);
        expect(mockClient.embed).toHaveBeenCalledTimes(1);

        controller.abort(new DOMException('deadline', 'TimeoutError'));
        await jest.advanceTimersByTimeAsync(0);
        expect(settled).toHaveBeenCalledWith(controller.signal.reason);
        expect(jest.getTimerCount()).toBe(0);

        await jest.advanceTimersByTimeAsync(60_000);
        expect(mockClient.embed).toHaveBeenCalledTimes(1);
      });

      it('요청이 나가 있는 동안 끊기면 그 요청이 429 로 끝나도 다시 요청하지 않는다', async () => {
        const controller = new AbortController();
        mockClient.embed.mockImplementation(() => {
          controller.abort();
          return Promise.reject(rateLimited());
        });
        const result = expect(embedQuery(controller.signal)).rejects.toBe(
          controller.signal.reason,
        );
        await jest.advanceTimersByTimeAsync(60_000);
        await result;
        expect(mockClient.embed).toHaveBeenCalledTimes(1);
      });

      it('끊긴 뒤에는 남은 배치도 요청하지 않는다', async () => {
        const controller = new AbortController();
        mockClient.embed.mockImplementation((batch: string[]) => {
          controller.abort();
          return Promise.resolve(batch.map(() => [0.1]));
        });
        const texts = Array.from({ length: 25 }, (_, i) => `text-${i}`);
        await expect(
          service.embed(config, texts, 'e5', {
            retrySignal: controller.signal,
          }),
        ).rejects.toBe(controller.signal.reason);
        expect(mockClient.embed).toHaveBeenCalledTimes(1);
      });

      it.each([
        ['신호를 넘기지 않으면', undefined],
        ['신호가 끊기지 않으면', new AbortController().signal],
      ])(
        '%s 1초 · 2초 · 4초를 기다려 세 번 더 요청한다',
        async (_name, signal) => {
          mockClient.embed.mockRejectedValue(rateLimited());
          const failed = expect(embedQuery(signal)).rejects.toThrow('429');
          const calls: number[] = [];
          for (const ms of [999, 1, 1_999, 1, 3_999, 1, 60_000]) {
            await jest.advanceTimersByTimeAsync(ms);
            calls.push(mockClient.embed.mock.calls.length);
          }
          await failed;
          expect(calls).toEqual([1, 2, 2, 3, 3, 4, 4]);
        },
      );
    });
  });

  describe('testConnection', () => {
    // 없는 설정 · 다른 워크스페이스 설정은 프로바이더 probe 실패가 아니다. 200 결과
    // 객체로 삼키지 않고 404 MODEL_CONFIG_NOT_FOUND 로 거절한다(`:id/models` 와 같다).
    it('rejects a missing or other-workspace config with MODEL_CONFIG_NOT_FOUND', async () => {
      const notFound = new NotFoundException({
        code: 'MODEL_CONFIG_NOT_FOUND',
        message: 'Model config not found',
      });
      mockModelConfigService.findEntity.mockRejectedValueOnce(notFound);

      await expect(
        service.testConnection('config-missing', 'ws-1'),
      ).rejects.toBe(notFound);
      expect(mockClient.testConnection).not.toHaveBeenCalled();
    });

    it('should return success on successful connection', async () => {
      const result = await service.testConnection('config-1', 'ws-1');
      expect(result).toEqual({ success: true });
      // toEqual 은 `message: undefined` 를 놓치므로 키 생략을 따로 확인한다.
      expect(result).not.toHaveProperty('message');
      expect(mockClient.testConnection).toHaveBeenCalled();
    });

    it('does not include dimension in response for chat kind', async () => {
      // INFO #14: chat 경로에서 dimension 필드가 반환되지 않음을 명시적으로 검증.
      const result = await service.testConnection('config-1', 'ws-1');
      expect(result).toEqual({ success: true }); // dimension 키 없어야 함
      expect('dimension' in result).toBe(false);
    });

    it('should return failure with sanitized error on connection refused', async () => {
      mockClient.testConnection.mockRejectedValue(
        new Error('Connection refused'),
      );

      const result = await service.testConnection('config-1', 'ws-1');
      expect(result).toEqual({
        success: false,
        message: 'Connection refused. Please check your endpoint URL.',
      });
    });

    it('실패 응답이 선언 DTO 와 일치한다 (값 vs 선언)', async () => {
      // **이 자리가 비어 있어서 3중 불일치가 살아 있었다.**
      // 서비스는 `error` 를 내는데 `ModelTestConnectionResultDto` 는 `message`·`latencyMs` 를
      // 선언하고, 프런트엔드는 `message` 를 읽는다 → 실패 토스트가 `"연결 실패: "` 로 비어
      // 나갔다. `assertMatchesContract` 는 **선언되지 않은 키**를 잡으므로 이 결함의 정본
      // 검사기인데 이 엔드포인트에 배선돼 있지 않았다(정적 `swagger-dto-contract` 는 선언 vs
      // 선언이라 원리적으로 못 본다).
      mockClient.testConnection.mockRejectedValue(
        new Error('Connection refused'),
      );

      const result = await service.testConnection('config-1', 'ws-1');

      assertMatchesContract(
        result,
        await contractForDto(ModelTestConnectionResultDto),
      );
    });

    it('should sanitize 401 authentication errors', async () => {
      mockClient.testConnection.mockRejectedValue(
        new Error('401 Unauthorized'),
      );

      const result = await service.testConnection('config-1', 'ws-1');
      expect(result).toEqual({
        success: false,
        message: 'Authentication failed. Please check your API key.',
      });
    });

    it('should sanitize timeout errors', async () => {
      mockClient.testConnection.mockRejectedValue(
        new Error('Request timed out'),
      );

      const result = await service.testConnection('config-1', 'ws-1');
      expect(result).toEqual({
        success: false,
        message:
          'Connection timed out. Please check your network or endpoint URL.',
      });
    });

    it('should return generic message for unknown errors', async () => {
      mockClient.testConnection.mockRejectedValue(
        new Error('some internal detail'),
      );

      const result = await service.testConnection('config-1', 'ws-1');
      expect(result).toEqual({
        success: false,
        message: 'Connection test failed. Please check your configuration.',
      });
    });

    it('resolves config kind-agnostically via ModelConfigService (embedding regression)', async () => {
      // 회귀 방지: embedding 설정도 조회돼야 한다. 구 경로는 kind=chat 고정이라
      // MODEL_CONFIG_NOT_FOUND 로 거부됐다.
      mockModelConfigService.findEntity.mockResolvedValue(
        EMBEDDING_CONFIG_FIXTURE,
      );
      mockClient.embed.mockResolvedValue([new Array(OPENAI_SMALL_DIM).fill(0)]);

      const result = await service.testConnection('emb-1', 'ws-1');

      expect(mockModelConfigService.findEntity).toHaveBeenCalledWith(
        'emb-1',
        'ws-1',
      );
      // embedding 은 testConnection() 대신 probe embed 로 검증한다.
      expect(mockClient.testConnection).not.toHaveBeenCalled();
      expect(mockClient.embed).toHaveBeenCalledWith(
        ['connection test'],
        'text-embedding-3-small',
      );
      expect(result).toEqual({ success: true, dimension: OPENAI_SMALL_DIM });
    });

    it('returns success without dimension when probe embed yields empty vector', async () => {
      mockModelConfigService.findEntity.mockResolvedValue(
        EMBEDDING_CONFIG_FIXTURE,
      );
      mockClient.embed.mockResolvedValue([]);

      const result = await service.testConnection('emb-1', 'ws-1');
      expect(result).toEqual({ success: true });
    });

    it('returns sanitized failure when embedding probe embed throws', async () => {
      mockModelConfigService.findEntity.mockResolvedValue(
        EMBEDDING_CONFIG_FIXTURE,
      );
      mockClient.embed.mockRejectedValue(new Error('401 Unauthorized'));

      const result = await service.testConnection('emb-1', 'ws-1');
      expect(result).toEqual({
        success: false,
        message: 'Authentication failed. Please check your API key.',
      });
    });

    // SUMMARY#3 — kind='rerank' must NOT enter the embedding probe branch;
    // it must call client.testConnection() directly.
    it('calls client.testConnection() for kind=rerank (not embed probe)', async () => {
      mockModelConfigService.findEntity.mockResolvedValue({
        id: 'rerank-1',
        kind: 'rerank',
        provider: 'cohere',
        defaultModel: 'rerank-english-v3.0',
        apiKey: 'encrypted',
      });

      const result = await service.testConnection('rerank-1', 'ws-1');

      expect(mockClient.testConnection).toHaveBeenCalled();
      // embed probe must NOT be called for rerank
      expect(mockClient.embed).not.toHaveBeenCalled();
      expect(result).toEqual({ success: true });
    });
  });

  describe('resolveConfig', () => {
    it('should use provided configId', async () => {
      const result = await service.resolveConfig('config-1', 'ws-1');
      expect(mockModelConfigService.findEntity).toHaveBeenCalledWith(
        'config-1',
        'ws-1',
        'chat',
      );
      expect(result.id).toBe('config-1');
    });

    it('should fall back to default config when no configId', async () => {
      const defaultConfig = {
        id: 'default-1',
        provider: 'openai',
        isDefault: true,
      };
      mockModelConfigService.findDefault.mockResolvedValue(defaultConfig);

      const result = await service.resolveConfig(undefined, 'ws-1');
      expect(mockModelConfigService.findDefault).toHaveBeenCalledWith(
        'ws-1',
        'chat',
      );
      expect(result.id).toBe('default-1');
    });

    it('should throw when no config available', async () => {
      mockModelConfigService.findDefault.mockResolvedValue(null);

      await expect(service.resolveConfig(undefined, 'ws-1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should include workspaceId in error message and payload', async () => {
      mockModelConfigService.findDefault.mockResolvedValue(null);

      await expect(
        service.resolveConfig(undefined, 'ws-42'),
      ).rejects.toMatchObject({
        response: {
          code: 'MODEL_CONFIG_DEFAULT_MISSING',
          workspaceId: 'ws-42',
          message: expect.stringContaining('ws-42'),
        },
      });
    });

    it('should distinguish missing workspaceId case in error message', async () => {
      mockModelConfigService.findDefault.mockResolvedValue(null);

      await expect(service.resolveConfig(undefined, '')).rejects.toMatchObject({
        response: {
          code: 'MODEL_CONFIG_DEFAULT_MISSING',
          workspaceId: '',
          message: expect.stringContaining('no workspace'),
        },
      });
    });

    // 백엔드는 영문 고정 문구만 보낸다(CLE-UI-I18N). 화면 이름은 지금 쓰는
    // 「Model settings」로 적는다(옛 「LLM 설정 페이지」 금지).
    it.each([
      ['ws-42', 'workspace id present'],
      ['', 'workspace id missing'],
    ])(
      'should send an English message without Hangul (%s, %s)',
      async (workspaceId) => {
        mockModelConfigService.findDefault.mockResolvedValue(null);

        const err = await service
          .resolveConfig(undefined, workspaceId)
          .catch((err_: unknown) => err_);
        const response = (err as BadRequestException).getResponse() as {
          message: string;
        };
        expect(response.message).not.toMatch(/[\uAC00-\uD7A3]/);
        expect(response.message).not.toMatch(/LLM settings/i);
      },
    );
  });

  describe('resolveEmbedding', () => {
    it('passes embeddingModelConfigId + workspaceId through to ModelConfigService.resolveEmbedding', async () => {
      const result = await service.resolveEmbedding('emb-1', 'ws-1');
      expect(mockModelConfigService.resolveEmbedding).toHaveBeenCalledWith({
        embeddingModelConfigId: 'emb-1',
        workspaceId: 'ws-1',
      });
      expect(result).toEqual({
        config: {
          id: 'emb-1',
          kind: 'embedding',
          defaultModel: 'text-embedding-3-small',
        },
        model: 'text-embedding-3-small',
      });
    });

    it('coerces null id to undefined (워크스페이스 기본 embedding 폴백 경로)', async () => {
      await service.resolveEmbedding(null, 'ws-1');
      expect(mockModelConfigService.resolveEmbedding).toHaveBeenCalledWith({
        embeddingModelConfigId: undefined,
        workspaceId: 'ws-1',
      });
    });

    it('propagates NotFoundException when no embedding config resolves', async () => {
      mockModelConfigService.resolveEmbedding.mockRejectedValueOnce(
        new NotFoundException('no embedding config'),
      );
      await expect(service.resolveEmbedding('gone', 'ws-1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('hasDefaultLlmConfig', () => {
    it('returns true when workspace has default config', async () => {
      mockModelConfigService.findDefault.mockResolvedValue({
        id: 'default-1',
        isDefault: true,
      });

      await expect(service.hasDefaultLlmConfig('ws-1')).resolves.toBe(true);
      expect(mockModelConfigService.findDefault).toHaveBeenCalledWith(
        'ws-1',
        'chat',
      );
    });

    it('returns false when workspace has no default', async () => {
      mockModelConfigService.findDefault.mockResolvedValue(null);

      await expect(service.hasDefaultLlmConfig('ws-1')).resolves.toBe(false);
    });

    it('returns false without querying when workspaceId is empty', async () => {
      await expect(service.hasDefaultLlmConfig('')).resolves.toBe(false);
      expect(mockModelConfigService.findDefault).not.toHaveBeenCalled();
    });
  });

  describe('listModels (saved config)', () => {
    it('sanitizes provider errors as LLM_MODEL_LIST_FAILED', async () => {
      mockClient.listModels.mockRejectedValue(new Error('401 Unauthorized'));
      await expect(
        service.listModels('config-1', 'ws-1'),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'LLM_MODEL_LIST_FAILED',
          message: 'Authentication failed. Please check your API key.',
        }),
      });
    });

    it('times out long-running calls on the saved-config path', async () => {
      jest.useFakeTimers();
      try {
        mockClient.listModels.mockImplementation(() => new Promise(() => {}));
        const pending = service
          .listModels('config-1', 'ws-1')
          .catch((err_: unknown) => err_);
        await jest.advanceTimersByTimeAsync(30_000);
        const err = await pending;
        expect(err).toMatchObject({
          response: expect.objectContaining({
            message:
              'Connection timed out. Please check your network or endpoint URL.',
          }),
        });
      } finally {
        jest.useRealTimers();
      }
    });

    it('caches successful results and serves the second call without hitting the provider', async () => {
      mockClient.listModels.mockResolvedValue([
        { id: 'gpt-4o', name: 'gpt-4o', type: 'chat' },
      ]);
      await service.listModels('config-1', 'ws-1');
      await service.listModels('config-1', 'ws-1');
      expect(mockClient.listModels).toHaveBeenCalledTimes(1);
    });

    it('serves a fresh call after TTL expiry (5 minutes)', async () => {
      mockClient.listModels.mockResolvedValue([]);
      const nowSpy = jest.spyOn(Date, 'now');
      nowSpy.mockReturnValue(1_000_000);
      await service.listModels('config-1', 'ws-1');
      // 5분 + 1초 경과
      nowSpy.mockReturnValue(1_000_000 + 5 * 60 * 1000 + 1000);
      await service.listModels('config-1', 'ws-1');
      expect(mockClient.listModels).toHaveBeenCalledTimes(2);
      nowSpy.mockRestore();
    });

    it('invalidates the cache when clearClientCache is called for that config', async () => {
      mockClient.listModels.mockResolvedValue([]);
      await service.listModels('config-1', 'ws-1');
      service.clearClientCache('config-1');
      await service.listModels('config-1', 'ws-1');
      expect(mockClient.listModels).toHaveBeenCalledTimes(2);
    });

    it('does not cross cache between different workspaces', async () => {
      mockClient.listModels.mockResolvedValue([]);
      await service.listModels('config-1', 'ws-1');
      await service.listModels('config-1', 'ws-2');
      expect(mockClient.listModels).toHaveBeenCalledTimes(2);
    });

    it('caps a pathologically large provider response at MAX_MODEL_LIST_SIZE', async () => {
      const huge = Array.from({ length: MAX_MODEL_LIST_SIZE + 25 }, (_, i) => ({
        id: `m-${i}`,
        name: `model ${i}`,
        type: 'chat' as const,
      }));
      mockClient.listModels.mockResolvedValue(huge);
      const result = await service.listModels('config-1', 'ws-1');
      expect(result).toHaveLength(MAX_MODEL_LIST_SIZE);
      // provider 순서 보존 — 앞에서부터 절단
      expect(result[0].id).toBe('m-0');
    });

    it('resolves config kind-agnostically — findEntity called without kind argument (INFO #11)', async () => {
      // kind-agnostic 변경 검증: listModels 는 findEntity 를 kind 인수 없이 호출해야 한다.
      // 구 경로(kind='chat' 고정)는 embedding 편집 시 모델 목록 로드를 깨뜨렸다.
      mockClient.listModels.mockResolvedValue([]);
      await service.listModels('config-1', 'ws-1');
      expect(mockModelConfigService.findEntity).toHaveBeenCalledWith(
        'config-1',
        'ws-1',
      );
    });
  });

  // ── onModuleInit — config-invalidation wiring (C-2 cluster 4) ──────────────
  // ModelConfigController no longer calls clearClientCache directly (that edge
  // created the model-config ↔ llm forwardRef cycle). LlmService subscribes to
  // ModelConfigService's invalidation notifications on init instead.
  describe('onModuleInit (cache invalidation wiring)', () => {
    it('registers a listener on ModelConfigService.onConfigInvalidated', () => {
      service.onModuleInit();
      expect(mockModelConfigService.onConfigInvalidated).toHaveBeenCalledTimes(
        1,
      );
      expect(mockModelConfigService.onConfigInvalidated).toHaveBeenCalledWith(
        expect.any(Function),
      );
    });

    it('the registered listener invalidates the cache for the given config id', async () => {
      service.onModuleInit();
      const listener = mockModelConfigService.onConfigInvalidated.mock
        .calls[0][0] as (configId: string) => void;

      mockClient.listModels.mockResolvedValue([]);
      await service.listModels('config-1', 'ws-1');
      // Simulate ModelConfigService notifying on update/remove of config-1.
      listener('config-1');
      await service.listModels('config-1', 'ws-1');
      // Cache was cleared → provider hit again.
      expect(mockClient.listModels).toHaveBeenCalledTimes(2);
    });
  });

  describe('withRetry', () => {
    // 이 블록은 재시도 백오프만 본다. 기본 앱 타임아웃(CLE-T-0R5SYN)의 타이머가 setTimeout
    // 호출 순서에 끼지 않게 끈다. 기본 타임아웃은 위 「기본 타임아웃」 블록이 본다.
    const NO_APP_TIMEOUT = { timeoutMs: 0 } as const;

    it('should retry on 429 errors', async () => {
      let callCount = 0;
      mockClient.chat.mockImplementation(() => {
        callCount++;
        if (callCount <= 2) {
          throw new Error('429 Too Many Requests');
        }
        return {
          content: 'success',
          usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          model: 'gpt-4o',
          finishReason: 'stop',
        };
      });

      const config = {
        provider: 'openai',
        defaultModel: 'gpt-4o',
        apiKey: 'encrypted',
      } as any;

      const result = await service.chat(
        config,
        {
          model: 'gpt-4o',
          messages: [{ role: 'user', content: 'test' }],
        },
        undefined,
        NO_APP_TIMEOUT,
      );

      expect(callCount).toBe(3);
      expect(result.content).toBe('success');
    }, 30000);

    // plan/llm-retry-after.md §2 + llm-retry-after-test-coverage §1 — withRetry
    // 통합 시나리오. setTimeout 인자값을 검증해 실제 backoff 결정 분기
    // (Retry-After / exponential / cap / 종단 / non-rate-limit) 가 의도대로
    // 동작함을 확인. fake timer 로 실제 대기 없이 즉시 진행.
    describe('Retry-After header behavior', () => {
      // 공통 fixture — 매 테스트에서 동일한 객체를 참조하지만 mutation 하지 않으므로
      // describe 스코프 상수로 안전. RateLimit / success 응답 객체는 매 테스트마다
      // 새로 생성해 오염 위험을 차단.
      const retryConfig = {
        provider: 'openai',
        defaultModel: 'gpt-4o',
        apiKey: 'encrypted',
      } as any;
      const retryParams = {
        model: 'gpt-4o',
        messages: [{ role: 'user' as const, content: 'test' }],
      };

      const makeSuccessResponse = () => ({
        content: 'ok',
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        model: 'gpt-4o',
        finishReason: 'stop',
      });

      const makeRateLimitError = (
        headers?: Record<string, unknown>,
        message = '429 Too Many Requests',
      ) => {
        const err = new Error(message) as Error & {
          headers?: Record<string, unknown>;
        };
        if (headers) err.headers = headers;
        return err;
      };

      beforeEach(() => {
        jest.useFakeTimers();
      });
      afterEach(() => {
        jest.useRealTimers();
        // setTimeout spy 등 module-level spy 누출 방지.
        jest.restoreAllMocks();
      });

      it('honors Retry-After=2 (delta-seconds) → 2000ms backoff', async () => {
        const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
        let callCount = 0;
        mockClient.chat.mockImplementation(() => {
          callCount++;
          if (callCount === 1) {
            throw makeRateLimitError({ 'retry-after': '2' });
          }
          return makeSuccessResponse();
        });

        const promise = service.chat(
          retryConfig,
          retryParams,
          undefined,
          NO_APP_TIMEOUT,
        );
        await jest.advanceTimersByTimeAsync(2_000);
        const result = await promise;

        expect(callCount).toBe(2);
        expect(result.content).toBe('ok');
        // exponential fallback 이었다면 2^0 * 1000 = 1000ms 였을 것.
        // NthCalledWith(1, ...) 으로 첫 번째 호출임을 명시해 향후 내부 추가
        // setTimeout 이 생겨도 오탐(false pass)이 발생하지 않도록 강건화.
        expect(setTimeoutSpy).toHaveBeenNthCalledWith(
          1,
          expect.any(Function),
          2_000,
        );
      });

      it('honors Retry-After from a Fetch Headers object (real SDK shape) → 2000ms backoff', async () => {
        const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
        let callCount = 0;
        mockClient.chat.mockImplementation(() => {
          callCount++;
          if (callCount === 1) {
            throw makeRateLimitError(
              new Headers({ 'retry-after': '2' }) as unknown as Record<
                string,
                unknown
              >,
            );
          }
          return makeSuccessResponse();
        });

        const promise = service.chat(
          retryConfig,
          retryParams,
          undefined,
          NO_APP_TIMEOUT,
        );
        await jest.advanceTimersByTimeAsync(2_000);
        const result = await promise;

        expect(callCount).toBe(2);
        expect(result.content).toBe('ok');
        expect(setTimeoutSpy).toHaveBeenNthCalledWith(
          1,
          expect.any(Function),
          2_000,
        );
      });

      it('falls back to exponential (1000ms on first retry) when Retry-After absent', async () => {
        const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
        let callCount = 0;
        mockClient.chat.mockImplementation(() => {
          callCount++;
          if (callCount === 1) {
            throw makeRateLimitError(); // no headers
          }
          return makeSuccessResponse();
        });

        const promise = service.chat(
          retryConfig,
          retryParams,
          undefined,
          NO_APP_TIMEOUT,
        );
        await jest.advanceTimersByTimeAsync(1_000);
        const result = await promise;

        expect(callCount).toBe(2);
        expect(result.content).toBe('ok');
        expect(setTimeoutSpy).toHaveBeenNthCalledWith(
          1,
          expect.any(Function),
          1_000,
        );
      });

      it('caps Retry-After at 60_000ms when provider asks for ≥60s', async () => {
        const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
        let callCount = 0;
        mockClient.chat.mockImplementation(() => {
          callCount++;
          if (callCount === 1) {
            // 100 seconds — 상한 60s 적용되어 60_000ms 로 capped 되어야 함.
            throw makeRateLimitError({ 'retry-after': '100' });
          }
          return makeSuccessResponse();
        });

        const promise = service.chat(
          retryConfig,
          retryParams,
          undefined,
          NO_APP_TIMEOUT,
        );
        await jest.advanceTimersByTimeAsync(60_000);
        const result = await promise;

        expect(callCount).toBe(2);
        expect(result.content).toBe('ok');
        expect(setTimeoutSpy).toHaveBeenNthCalledWith(
          1,
          expect.any(Function),
          60_000,
        );
      });

      // ── W2: cap 경계값 ──────────────────────────────────────────────────
      // cap 은 strict less-than 이 아닌 Math.min — 정확히 60s 도 60_000ms 로 통과,
      // 60s 미만은 그대로 통과. 회귀 시 cap 분기 오류를 즉시 검출.
      it('does not cap when Retry-After is below the limit (59s → 59_000ms)', async () => {
        const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
        let callCount = 0;
        mockClient.chat.mockImplementation(() => {
          callCount++;
          if (callCount === 1) {
            throw makeRateLimitError({ 'retry-after': '59' });
          }
          return makeSuccessResponse();
        });

        const promise = service.chat(
          retryConfig,
          retryParams,
          undefined,
          NO_APP_TIMEOUT,
        );
        await jest.advanceTimersByTimeAsync(59_000);
        const result = await promise;

        expect(callCount).toBe(2);
        expect(result.content).toBe('ok');
        expect(setTimeoutSpy).toHaveBeenNthCalledWith(
          1,
          expect.any(Function),
          59_000,
        );
      });

      it('uses exactly 60_000ms when Retry-After equals the cap (60s)', async () => {
        const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
        let callCount = 0;
        mockClient.chat.mockImplementation(() => {
          callCount++;
          if (callCount === 1) {
            throw makeRateLimitError({ 'retry-after': '60' });
          }
          return makeSuccessResponse();
        });

        const promise = service.chat(
          retryConfig,
          retryParams,
          undefined,
          NO_APP_TIMEOUT,
        );
        await jest.advanceTimersByTimeAsync(60_000);
        const result = await promise;

        expect(callCount).toBe(2);
        expect(result.content).toBe('ok');
        expect(setTimeoutSpy).toHaveBeenNthCalledWith(
          1,
          expect.any(Function),
          60_000,
        );
      });

      // ── W3: rate-limit 판정 분기 — 메시지 substring ────────────────────
      // withRetry 는 `.includes('429') || .toLowerCase().includes('rate limit')`.
      // 429 코드 없이 메시지에 "rate limit" 만 있어도 retry 가 동작해야 함.
      it('retries on rate-limit message even without 429 status code', async () => {
        const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
        let callCount = 0;
        mockClient.chat.mockImplementation(() => {
          callCount++;
          if (callCount === 1) {
            throw makeRateLimitError(undefined, 'Rate Limit Exceeded');
          }
          return makeSuccessResponse();
        });

        const promise = service.chat(
          retryConfig,
          retryParams,
          undefined,
          NO_APP_TIMEOUT,
        );
        await jest.advanceTimersByTimeAsync(1_000);
        const result = await promise;

        expect(callCount).toBe(2);
        expect(result.content).toBe('ok');
        // 429 코드 없으므로 헤더도 없는 케이스 — exponential fallback (1_000ms).
        expect(setTimeoutSpy).toHaveBeenNthCalledWith(
          1,
          expect.any(Function),
          1_000,
        );
      });

      // CLE-AI-LLM-SERVICE 「재시도 대기를 지수 백오프보다 짧게 잡지 않는다」
      it.each([
        ['0', '0'],
        ['지난 HTTP 날짜', 'Mon, 01 Jan 2024 00:00:00 GMT'],
        ['지수 백오프보다 짧은 값', '1'],
      ])(
        'Retry-After 가 %s 이면 지수 백오프(1초 · 2초 · 4초)만큼 기다린다',
        async (_label, header) => {
          const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
          mockClient.chat.mockImplementation(() => {
            throw makeRateLimitError({ 'retry-after': header });
          });

          const promise = service
            .chat(retryConfig, retryParams, undefined, NO_APP_TIMEOUT)
            .catch((err_) => err_);
          await jest.runAllTimersAsync();
          await promise;

          expect(setTimeoutSpy.mock.calls.map(([, ms]) => ms)).toEqual([
            1_000, 2_000, 4_000,
          ]);
        },
      );

      it('Retry-After 가 지수 백오프보다 긴 시도에서만 헤더 값을 기다린다', async () => {
        const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
        mockClient.chat.mockImplementation(() => {
          throw makeRateLimitError({ 'retry-after': '3' });
        });

        const promise = service
          .chat(retryConfig, retryParams, undefined, NO_APP_TIMEOUT)
          .catch((err_) => err_);
        await jest.runAllTimersAsync();
        await promise;

        expect(setTimeoutSpy.mock.calls.map(([, ms]) => ms)).toEqual([
          3_000, 3_000, 4_000,
        ]);
      });

      // ── W4: 종단 경로 — 소진 / non-rate-limit ──────────────────────────
      // maxRetries=3 (default) → 1차 + 3회 retry = 총 4회 호출 후 throw.
      it('throws after exhausting maxRetries (3 retries → 4 total calls)', async () => {
        let callCount = 0;
        mockClient.chat.mockImplementation(() => {
          callCount++;
          throw makeRateLimitError({ 'retry-after': '0' });
        });

        const promise = service
          .chat(retryConfig, retryParams, undefined, NO_APP_TIMEOUT)
          .catch((err_) => err_);
        // Retry-After=0 이어도 지수 백오프만큼 기다린다. runAllTimersAsync 가 대기 타이머를
        // 모두 소진할 때까지 반복 실행.
        await jest.runAllTimersAsync();
        const err = await promise;

        expect(callCount).toBe(4);
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toContain('429');
      });

      it('throws non-rate-limit errors immediately without retry', async () => {
        const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
        let callCount = 0;
        mockClient.chat.mockImplementation(() => {
          callCount++;
          throw new Error('500 Internal Server Error');
        });

        await expect(
          service.chat(retryConfig, retryParams, undefined, NO_APP_TIMEOUT),
        ).rejects.toThrow(/500/);

        expect(callCount).toBe(1);
        // backoff setTimeout 이 호출되지 않아야 함 (즉시 throw).
        expect(setTimeoutSpy).not.toHaveBeenCalled();
      });
    });
  });

  describe('llm.stubMode (createClient) — review W3 / refactor M-6', () => {
    const config = {
      id: 'config-1',
      provider: 'openai',
      defaultModel: 'gpt-4o',
      baseUrl: undefined,
    } as never;

    it('llm.stubMode=true 면 StubLlmClient 를 반환하고 실 provider/복호화 경로를 타지 않는다', () => {
      llmStubMode = true;
      const client = service.createClient(config);
      expect(client).toBeInstanceOf(StubLlmClient);
      expect(mockClientFactory.create).not.toHaveBeenCalled();
      expect(mockModelConfigService.getDecryptedApiKey).not.toHaveBeenCalled();
    });

    it('llm.stubMode 미설정이면 정상 provider 클라이언트를 반환한다', () => {
      llmStubMode = undefined;
      const client = service.createClient(config);
      expect(client).not.toBeInstanceOf(StubLlmClient);
      expect(mockClientFactory.create).toHaveBeenCalledTimes(1);
    });

    it('llm.stubMode=true 면 같은 config.id 에 대해 동일 stub 인스턴스를 캐시한다', () => {
      llmStubMode = true;
      const a = service.createClient(config);
      const b = service.createClient(config);
      expect(a).toBe(b);
      expect(a).toBeInstanceOf(StubLlmClient);
    });
  });
});
