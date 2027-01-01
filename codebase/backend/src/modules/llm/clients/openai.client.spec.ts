import { Logger } from '@nestjs/common';
import OpenAI from 'openai';
import {
  HARMONY_OUTPUT_MALFORMED_MESSAGE,
  OpenAIClient,
} from './openai.client';
import { AzureOpenAIClient } from './azure-openai.client';
import { LocalClient } from './local.client';
import type {
  ChatParams,
  ChatStreamEvent,
} from '../interfaces/llm-client.interface';
import { LLM_SDK_MAX_RETRIES } from './sdk-options';
import {
  llmEndpointDispatcher,
  resetLlmEndpointDispatcherForTest,
} from '../llm-endpoint-fetch';

// Helper: build an async iterable from an array of SDK chunks so the
// production code can iterate it with `for await` exactly as it would the
// real OpenAI SDK response.
function asyncIter<T>(items: T[]): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      let i = 0;
      return {
        next: async () =>
          i < items.length
            ? { value: items[i++], done: false }
            : { value: undefined, done: true },
      };
    },
  };
}

function makeClientWithStream(chunks: unknown[]): OpenAIClient {
  const client = new OpenAIClient('sk-test', 'gpt-4o');
  // @ts-expect-error — overwrite the internal SDK client to return our fake
  // async iterable. Production code awaits `create()` then iterates the
  // result, which matches this shape.
  client.client = {
    chat: {
      completions: {
        create: jest.fn().mockResolvedValue(asyncIter(chunks)),
      },
    },
  };
  return client;
}

async function collect(
  stream: AsyncIterable<ChatStreamEvent>,
): Promise<ChatStreamEvent[]> {
  const out: ChatStreamEvent[] = [];
  for await (const ev of stream) out.push(ev);
  return out;
}

describe('OpenAIClient.stream', () => {
  it('emits text_delta for content chunks and a terminal done event', async () => {
    const client = makeClientWithStream([
      {
        model: 'gpt-4o',
        choices: [{ delta: { content: 'Hello' }, finish_reason: null }],
      },
      {
        model: 'gpt-4o',
        choices: [{ delta: { content: ' world' }, finish_reason: null }],
      },
      {
        model: 'gpt-4o',
        choices: [{ delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      },
    ]);

    const events = await collect(
      client.stream({
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    );

    expect(events).toEqual([
      { type: 'text_delta', delta: 'Hello' },
      { type: 'text_delta', delta: ' world' },
      {
        type: 'done',
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        model: 'gpt-4o',
        finishReason: 'stop',
      },
    ]);
  });

  it('accumulates tool_call deltas across chunks and flushes tool_call_end', async () => {
    const client = makeClientWithStream([
      {
        model: 'gpt-4o',
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  function: { name: 'add_node', arguments: '{"type":' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      {
        model: 'gpt-4o',
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, function: { arguments: '"http_request"}' } },
              ],
            },
            finish_reason: null,
          },
        ],
      },
      {
        model: 'gpt-4o',
        choices: [{ delta: {}, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
      },
    ]);

    const events = await collect(
      client.stream({
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'add http' }],
      }),
    );

    // Expect deltas interleaved, then the consolidated tool_call_end, then done.
    expect(events.map((e) => e.type)).toEqual([
      'tool_call_delta',
      'tool_call_delta',
      'tool_call_end',
      'done',
    ]);
    const end = events.find((e) => e.type === 'tool_call_end');
    expect(end).toMatchObject({
      type: 'tool_call_end',
      id: 'call_1',
      name: 'add_node',
      arguments: '{"type":"http_request"}',
    });
    const done = events.find((e) => e.type === 'done');
    expect(done).toMatchObject({ finishReason: 'tool_calls' });
  });

  it.each([
    ['tool_calls', 'tool_calls', ['call_1']],
    ['length', 'length', ['call_1']],
    ['content_filter', 'content_filter', ['call_1']],
    ['stop', 'stop', []],
  ])(
    'finish_reason %s 로 끝나면 모은 도구 호출을 정해진 대로 낸다',
    async (reason, finishReason, ids) => {
      const client = makeClientWithStream([
        {
          model: 'gpt-4o',
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_1',
                    function: { name: 'add_node', arguments: '{"type":' },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        },
        { model: 'gpt-4o', choices: [{ delta: {}, finish_reason: reason }] },
      ]);

      const events = await collect(
        client.stream({
          model: 'gpt-4o',
          messages: [{ role: 'user', content: 'add http' }],
        }),
      );

      expect(
        events.flatMap((e) => (e.type === 'tool_call_end' ? [e.id] : [])),
      ).toEqual(ids);
      expect(events[events.length - 1]).toMatchObject({
        type: 'done',
        finishReason,
      });
    },
  );

  it('emits an error event with LLM_RATE_LIMIT on 429 during iteration', async () => {
    const client = new OpenAIClient('sk-test', 'gpt-4o');
    // @ts-expect-error — stub
    client.client = {
      chat: {
        completions: {
          create: jest.fn().mockResolvedValue({
            [Symbol.asyncIterator]() {
              return {
                next: async () => {
                  throw new Error('429 rate limit exceeded');
                },
              };
            },
          }),
        },
      },
    };

    const events = await collect(
      client.stream({
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'x' }],
      }),
    );
    const err = events.find((e) => e.type === 'error');
    expect(err).toMatchObject({
      type: 'error',
      code: 'LLM_RATE_LIMIT',
    });
  });

  it('yields done with finishReason="aborted" when AbortSignal triggers', async () => {
    const abort = new AbortController();
    const client = new OpenAIClient('sk-test', 'gpt-4o');
    // @ts-expect-error — stub
    client.client = {
      chat: {
        completions: {
          create: jest.fn().mockResolvedValue({
            [Symbol.asyncIterator]() {
              return {
                next: async () => {
                  abort.abort();
                  throw new Error('aborted');
                },
              };
            },
          }),
        },
      },
    };

    const events = await collect(
      client.stream(
        { model: 'gpt-4o', messages: [{ role: 'user', content: 'x' }] },
        abort.signal,
      ),
    );
    const done = events.find((e) => e.type === 'done');
    expect(done).toMatchObject({ type: 'done', finishReason: 'aborted' });
  });

  // gpt-oss 계열 오픈소스 서빙이 harmony 제어 토큰을 응답에 노출할 때 우리
  // 스트림 파이프라인이 어떻게 방어하는지 고정한다. 목적:
  //  1) 텍스트/도구 인자 조각에서 토큰이 **그대로 통과하지 않도록** stripping.
  //  2) SDK 파싱 단계에서 실패(throw) 하면 `LLM_OUTPUT_MALFORMED` 로 분류하고
  //     고정 영문 `message` 를 싣는다. SDK 원본 메세지는 클라이언트가 warn
  //     로그로만 남긴다.
  describe('harmony control token defenses', () => {
    it('strips `<|channel|>final<|message|>` style tokens from text_delta content', async () => {
      const client = makeClientWithStream([
        {
          model: 'gpt-oss-120b',
          choices: [
            {
              delta: { content: '<|channel|>final<|message|>Hello ' },
              finish_reason: null,
            },
          ],
        },
        {
          model: 'gpt-oss-120b',
          choices: [
            { delta: { content: 'world<|end|>' }, finish_reason: null },
          ],
        },
        {
          model: 'gpt-oss-120b',
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
        },
      ]);
      const events = await collect(
        client.stream({
          model: 'gpt-oss-120b',
          messages: [{ role: 'user', content: 'hi' }],
        }),
      );
      const deltas = events
        .filter(
          (e): e is { type: 'text_delta'; delta: string } =>
            e.type === 'text_delta',
        )
        .map((e) => e.delta);
      expect(deltas.join('')).toBe('Hello world');
      // 어떤 delta 도 harmony 토큰 문자열을 포함하지 않아야 한다
      for (const d of deltas) {
        expect(d).not.toMatch(/<\|(channel|message|end|start|return)\|>/);
      }
    });

    it('strips harmony tokens out of tool_call argument fragments', async () => {
      const client = makeClientWithStream([
        {
          model: 'gpt-oss-120b',
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_1',
                    function: {
                      name: 'add_node',
                      arguments:
                        '<|channel|>commentary<|message|>{"type":"form",',
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        },
        {
          model: 'gpt-oss-120b',
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    function: {
                      arguments: '"label":"F"}<|end|>',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 10, total_tokens: 15 },
        },
      ]);
      const events = await collect(
        client.stream({
          model: 'gpt-oss-120b',
          messages: [{ role: 'user', content: 'hi' }],
        }),
      );
      const end = events.find(
        (
          e,
        ): e is {
          type: 'tool_call_end';
          id: string;
          name: string;
          arguments: string;
        } => e.type === 'tool_call_end',
      );
      expect(end).toBeDefined();
      expect(end!.arguments).toBe('{"type":"form","label":"F"}');
      expect(end!.arguments).not.toMatch(/<\|/);
    });

    describe('when the SDK throws mid-stream', () => {
      let warn: jest.SpyInstance;
      beforeEach(() => {
        warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
      });
      afterEach(() => warn.mockRestore());

      /**
       * 반복 도중 `error` 를 던지는 SDK 스트림을 넣은 클라이언트를 만든다.
       * SDK 클라이언트 타입 전체를 흉내 내지 않고 `chat.completions.create` 만
       * 바꾸므로 private 필드 대입을 `unknown` 으로 넓혀서 한다.
       */
      const clientThrowingMidStream = (model: string, error: Error) => {
        const client = new OpenAIClient('sk-test', model);
        (client as unknown as { client: unknown }).client = {
          chat: {
            completions: {
              create: jest.fn().mockResolvedValue({
                [Symbol.asyncIterator]() {
                  return { next: () => Promise.reject(error) };
                },
              }),
            },
          },
        };
        return client;
      };

      it('classifies an SDK parse failure with harmony tokens as LLM_OUTPUT_MALFORMED with a fixed English message', async () => {
        const rawSdkMessage =
          'Failed to parse input at pos 0: <|channel|>final<|message|>설문 폼에 **오류 처리 템플릿** 추가';
        // OpenAI SDK 가 로컬 서버의 깨진 SSE 응답을 파싱하다 harmony 토큰이 섞인
        // 오류를 던지는 경우를 흉내 낸다.
        const client = clientThrowingMidStream(
          'gpt-oss-120b',
          new Error(rawSdkMessage),
        );

        const events = await collect(
          client.stream({
            model: 'gpt-oss-120b',
            messages: [{ role: 'user', content: 'x' }],
          }),
        );
        const err = events.find(
          (e): e is Extract<ChatStreamEvent, { type: 'error' }> =>
            e.type === 'error',
        );
        expect(err).toBeDefined();
        expect(err!.code).toBe('LLM_OUTPUT_MALFORMED');
        // `message` 는 코드별 고정 영문이다. SDK 원문(제어 토큰 · 모델 출력)도
        // 한국어 문장도 싣지 않는다 (CLE-UI-I18N 규칙 3).
        expect(err!.message).toBe(HARMONY_OUTPUT_MALFORMED_MESSAGE);
        expect(HARMONY_OUTPUT_MALFORMED_MESSAGE).not.toMatch(/[가-힣]/);
        expect(HARMONY_OUTPUT_MALFORMED_MESSAGE).not.toMatch(/<\|/);
        // SDK 원문은 서버 로그에만 남는다.
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain(rawSdkMessage);
      });

      it('keeps the SDK message on LLM_CONNECTION_ERROR without a harmony warn log', async () => {
        const client = clientThrowingMidStream(
          'gpt-4o',
          new Error('socket hang up'),
        );

        const events = await collect(
          client.stream({
            model: 'gpt-4o',
            messages: [{ role: 'user', content: 'x' }],
          }),
        );
        const err = events.find(
          (e): e is Extract<ChatStreamEvent, { type: 'error' }> =>
            e.type === 'error',
        );
        expect(err).toMatchObject({
          code: 'LLM_CONNECTION_ERROR',
          message: 'socket hang up',
        });
        expect(warn).not.toHaveBeenCalled();
      });
    });
  });
});

// [LLM 클라이언트](CLE-AI-LLM) 「스트리밍 에러 매핑」: 스트림을 열 때의 실패(429, SDK 요청
// 타임아웃, 그 밖의 실패)도 스트림 도중 실패처럼 `error` 이벤트 하나로 끝낸다. 열기 중에
// 취소되면 `done(aborted)` 다. 세 프로바이더 클라이언트가 같은 계약을 지킨다(CLE-T-0R5SYN,
// Anthropic · Google 은 각 spec). 앱은 다시 열지 않는다(SDK 재전송만 있다).
// Azure · Local 은 `stream()` 을 OpenAIClient 에서 물려받으므로 세 클래스를 함께 돌린다.
const OPENAI_FAMILY = [
  ['OpenAIClient', () => new OpenAIClient('sk-test', 'gpt-4o')],
  [
    'AzureOpenAIClient',
    () =>
      new AzureOpenAIClient(
        'azure-key',
        'gpt-4o',
        'https://example.openai.azure.com/',
      ),
  ],
  ['LocalClient', () => new LocalClient('llama3', 'http://localhost:1234/v1')],
] as const;

describe.each(OPENAI_FAMILY)(
  '%s.stream — 스트림을 열 때 실패하면',
  (_name, makeClient) => {
    function stubCreate(client: OpenAIClient, create: jest.Mock): void {
      // @ts-expect-error — 내부 SDK client 를 stub 으로 바꾼다.
      client.client = { chat: { completions: { create } } };
    }

    async function collectStream(
      client: OpenAIClient,
      signal?: AbortSignal,
    ): Promise<ChatStreamEvent[]> {
      const seen: ChatStreamEvent[] = [];
      for await (const ev of client.stream(
        { model: 'gpt-4o', messages: [{ role: 'user', content: 'x' }] },
        signal,
      )) {
        seen.push(ev);
      }
      return seen;
    }

    it.each([
      [
        '429',
        () =>
          new OpenAI.RateLimitError(
            429,
            { message: 'Rate limit reached' },
            undefined,
            new Headers(),
          ),
        'LLM_RATE_LIMIT',
      ],
      [
        'SDK 요청 타임아웃',
        () => new OpenAI.APIConnectionTimeoutError(),
        'LLM_CONNECTION_ERROR',
      ],
      [
        '그 밖의 실패',
        () => new Error('socket hang up'),
        'LLM_CONNECTION_ERROR',
      ],
    ] as const)(
      '%s: 예외를 던지지 않고 error 이벤트 하나로 끝내며 다시 열지 않는다',
      async (_label, makeError, code) => {
        const failure = makeError();
        const create = jest.fn().mockRejectedValue(failure);
        const client = makeClient();
        stubCreate(client, create);

        const events = await collectStream(client);

        expect(events).toEqual([
          { type: 'error', code, message: failure.message },
        ]);
        expect(create).toHaveBeenCalledTimes(1);
      },
    );

    // 열기 단계도 도중 실패와 같은 분류(`streamErrorEvent`)를 쓴다. harmony 토큰 오염이면
    // 고정 영문 `message` 로 바꾸고 SDK 원문은 warn 로그에만 남긴다.
    it('harmony 토큰 오염이면 LLM_OUTPUT_MALFORMED 와 고정 영문 message 로 끝내고 원문은 warn 로그에 남긴다', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const rawSdkMessage =
          'Failed to parse input at pos 0: <|channel|>final<|message|>hi';
        const create = jest.fn().mockRejectedValue(new Error(rawSdkMessage));
        const client = makeClient();
        stubCreate(client, create);

        const events = await collectStream(client);

        expect(events).toEqual([
          {
            type: 'error',
            code: 'LLM_OUTPUT_MALFORMED',
            message: HARMONY_OUTPUT_MALFORMED_MESSAGE,
          },
        ]);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain(rawSdkMessage);
      } finally {
        warn.mockRestore();
      }
    });

    // 열기 실패를 `done(aborted)` 로 바꾸는 조건은 신호가 있는지가 아니라 취소됐는지다.
    it('신호를 넘겼어도 취소되지 않았으면 error 이벤트로 끝낸다', async () => {
      const controller = new AbortController();
      const create = jest.fn().mockRejectedValue(new Error('socket hang up'));
      const client = makeClient();
      stubCreate(client, create);

      const events = await collectStream(client, controller.signal);

      expect(events).toEqual([
        {
          type: 'error',
          code: 'LLM_CONNECTION_ERROR',
          message: 'socket hang up',
        },
      ]);
    });

    it('열기 중에 취소되면 error 대신 done(aborted) 하나로 끝낸다', async () => {
      const controller = new AbortController();
      const create = jest.fn().mockImplementation(() => {
        controller.abort();
        return Promise.reject(new OpenAI.APIUserAbortError());
      });
      const client = makeClient();
      stubCreate(client, create);

      const events = await collectStream(client, controller.signal);

      expect(events).toEqual([
        {
          type: 'done',
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          model: 'gpt-4o',
          finishReason: 'aborted',
        },
      ]);
    });
  },
);

// SDK 는 429 · 5xx · 연결 실패 · 요청 타임아웃을 `maxRetries` 만큼 다시 보낸다. 기본값과 같은 2 를
// 생성자에 적어 SDK 기본값이 바뀌어도 그대로 가게 한다(CLE-T-0R5SYN). SDK 가 받은 옵션을 그대로
// 두는 `_options` 를 본다. `maxRetries` 필드는 적지 않아도 기본값 2 라 적었는지 가리지 못한다.
describe.each(OPENAI_FAMILY)('%s — SDK 재전송 횟수', (_name, makeClient) => {
  it('SDK 클라이언트 생성자에 maxRetries 를 적는다', () => {
    const sdk = (
      makeClient() as unknown as {
        client: { _options: { maxRetries?: number } };
      }
    ).client;
    expect(sdk._options.maxRetries).toBe(LLM_SDK_MAX_RETRIES);
    expect(LLM_SDK_MAX_RETRIES).toBe(2);
  });
});

// 사용자 baseUrl 을 쓰는 비-local 경로는 소켓을 열기 전에 푼 주소를 다시 판정한다(CLE-T-PT5YB5).
// `local` 은 사설망 엔드포인트용 프로바이더라 판정하지 않는다. SDK 가 실제로 부르는 fetch 의
// 두 번째 인자에 dispatcher 가 실렸는지 본다.
describe.each([
  ['OpenAIClient', () => new OpenAIClient('sk-test', 'gpt-4o'), true],
  [
    'OpenAIClient(baseUrl)',
    () => new OpenAIClient('sk-test', 'gpt-4o', 'https://llm.example.com/v1'),
    true,
  ],
  [
    'AzureOpenAIClient',
    () =>
      new AzureOpenAIClient(
        'azure-key',
        'gpt-4o',
        'https://example.openai.azure.com/',
      ),
    true,
  ],
  [
    'LocalClient',
    () => new LocalClient('llama3', 'http://localhost:1234/v1'),
    false,
  ],
] as const)('%s — 연결 시점 주소 판정', (_name, makeClient, guarded) => {
  afterEach(async () => {
    jest.restoreAllMocks();
    await resetLlmEndpointDispatcherForTest();
  });

  it(
    guarded
      ? '요청에 판정 dispatcher 를 싣는다'
      : '판정 dispatcher 를 싣지 않는다',
    async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(
        async () =>
          new Response(JSON.stringify({ object: 'list', data: [] }), {
            headers: { 'content-type': 'application/json' },
          }),
      );
      await makeClient().listModels();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [, init] = fetchSpy.mock.calls[0];
      const dispatcher = (init as { dispatcher?: unknown } | undefined)
        ?.dispatcher;
      if (guarded) {
        expect(dispatcher).toBe(llmEndpointDispatcher());
      } else {
        expect(dispatcher).toBeUndefined();
      }
    },
  );
});

describe('OpenAIClient.listModels', () => {
  it('passes AbortSignal to the SDK models.list call', async () => {
    const client = new OpenAIClient('sk-test', 'gpt-4o');
    const list = jest.fn().mockResolvedValue(asyncIter([]));
    // @ts-expect-error — stub
    client.client = { models: { list } };
    const controller = new AbortController();
    await client.listModels(controller.signal);
    expect(list).toHaveBeenCalledWith({ signal: controller.signal });
  });

  it('omits options when no signal is provided', async () => {
    const client = new OpenAIClient('sk-test', 'gpt-4o');
    const list = jest.fn().mockResolvedValue(asyncIter([]));
    // @ts-expect-error — stub
    client.client = { models: { list } };
    await client.listModels();
    expect(list).toHaveBeenCalledWith(undefined);
  });

  it('caps the number of models returned at 100 to bound UI dropdown size', async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({
      id: `gpt-test-${String(i).padStart(3, '0')}`,
    }));
    const client = new OpenAIClient('sk-test', 'gpt-4o');
    // @ts-expect-error — stub
    client.client = {
      models: { list: jest.fn().mockResolvedValue(asyncIter(many)) },
    };
    const models = await client.listModels();
    expect(models).toHaveLength(100);
  });

  // SUMMARY#15 — chat() 에 signal 전달 경로 테스트
  describe('OpenAIClient.chat — signal propagation', () => {
    function makeNonStreamingClient(): {
      client: OpenAIClient;
      createMock: jest.Mock;
    } {
      const client = new OpenAIClient('sk-test', 'gpt-4o');
      const createMock = jest.fn().mockResolvedValue({
        choices: [
          {
            message: { content: 'ok', role: 'assistant' },
            finish_reason: 'stop',
          },
        ],
        model: 'gpt-4o',
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
      });
      // @ts-expect-error — stub
      client.client = { chat: { completions: { create: createMock } } };
      return { client, createMock };
    }

    it('passes { signal } to SDK create when signal is provided', async () => {
      const { client, createMock } = makeNonStreamingClient();
      const controller = new AbortController();
      await client.chat(
        { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] },
        controller.signal,
      );
      expect(createMock).toHaveBeenCalledWith(expect.anything(), {
        signal: controller.signal,
      });
    });

    it('passes undefined options to SDK create when no signal is provided', async () => {
      const { client, createMock } = makeNonStreamingClient();
      await client.chat({
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'hi' }],
      });
      expect(createMock).toHaveBeenCalledWith(expect.anything(), undefined);
    });

    it('호출 쪽이 재시도를 맡으면 SDK 재전송을 끄고 신호도 함께 넘긴다', async () => {
      const { client, createMock } = makeNonStreamingClient();
      const params: ChatParams = {
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'hi' }],
      };
      const { signal } = new AbortController();
      await client.chat(params, signal, { disableSdkRetry: true });
      await client.chat(params, undefined, { disableSdkRetry: true });
      expect(createMock.mock.calls.map((call: unknown[]) => call[1])).toEqual([
        { signal, maxRetries: 0 },
        { maxRetries: 0 },
      ]);
    });
  });
});

describe('OpenAIClient — toolChoice', () => {
  const TOOLS = [
    {
      name: 'any_tool',
      description: 'd',
      parameters: { type: 'object', properties: {} },
    },
  ];

  it.each(['chat', 'stream'] as const)(
    '%s 는 도구를 남긴 채 고르지 못하게 할 수 있다',
    async (method) => {
      const client = new OpenAIClient('sk-test', 'gpt-4o');
      const create = jest.fn().mockResolvedValue(
        method === 'stream'
          ? asyncIter([])
          : {
              choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
              model: 'gpt-4o',
            },
      );
      // @ts-expect-error — stub
      client.client = { chat: { completions: { create } } };
      const params: ChatParams = {
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'x' }],
        tools: TOOLS,
        toolChoice: 'none',
      };

      if (method === 'chat') await client.chat(params);
      else for await (const _ of client.stream(params));

      const [request] = create.mock.calls[0] as [Record<string, unknown>];
      expect(request.tool_choice).toBe('none');
      expect(request.tools).toHaveLength(1);
    },
  );
});

describe('OpenAIClient.embed (input_type prefix)', () => {
  function makeEmbedClient(): {
    client: OpenAIClient;
    createMock: jest.Mock;
  } {
    const createMock = jest
      .fn()
      .mockResolvedValue({ data: [{ embedding: [0.1, 0.2] }] });
    const client = new OpenAIClient('sk-test', 'text-embedding-3-small');
    // @ts-expect-error — overwrite the internal SDK client with an embeddings stub.
    client.client = { embeddings: { create: createMock } };
    return { client, createMock };
  }

  it('OpenAI native 모델은 prefix 없이 원문 그대로 전달(대칭)', async () => {
    const { client, createMock } = makeEmbedClient();
    await client.embed(['hello'], 'text-embedding-3-small', 'query');
    expect(createMock).toHaveBeenCalledWith({
      model: 'text-embedding-3-small',
      input: ['hello'],
    });
  });

  it('e5 계열 + query → "query: " prefix 적용', async () => {
    const { client, createMock } = makeEmbedClient();
    await client.embed(['고객 환불'], 'multilingual-e5-large', 'query');
    expect(createMock).toHaveBeenCalledWith({
      model: 'multilingual-e5-large',
      input: ['query: 고객 환불'],
    });
  });

  it('e5 계열 + document → "passage: " prefix 적용', async () => {
    const { client, createMock } = makeEmbedClient();
    await client.embed(
      ['환불은 7일 이내'],
      'multilingual-e5-large',
      'document',
    );
    expect(createMock).toHaveBeenCalledWith({
      model: 'multilingual-e5-large',
      input: ['passage: 환불은 7일 이내'],
    });
  });

  it('inputType 생략 시 document 기본값(passage)', async () => {
    const { client, createMock } = makeEmbedClient();
    await client.embed(['doc'], 'e5-base');
    expect(createMock).toHaveBeenCalledWith({
      model: 'e5-base',
      input: ['passage: doc'],
    });
  });

  it('호출 쪽이 재시도를 맡으면 SDK 재전송을 끈다', async () => {
    const { client, createMock } = makeEmbedClient();
    await client.embed(['doc'], 'e5-base', 'document', {
      disableSdkRetry: true,
    });
    expect(createMock).toHaveBeenCalledWith(expect.anything(), {
      maxRetries: 0,
    });
  });
});

describe('OpenAIClient — 빈 assistant 메시지', () => {
  it.each(['chat', 'stream'] as const)(
    '%s 는 내용 없이 끝난 턴을 빈 문자열로 보낸다',
    async (method) => {
      const client = new OpenAIClient('sk-test', 'gpt-4o');
      const create = jest.fn().mockResolvedValue(
        method === 'stream'
          ? asyncIter([])
          : {
              choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
              model: 'gpt-4o',
            },
      );
      // @ts-expect-error — stub
      client.client = { chat: { completions: { create } } };
      const messages: ChatParams['messages'] = [
        { role: 'user', content: '첫 질문' },
        { role: 'assistant', content: '' },
        { role: 'user', content: '다음 질문' },
      ];

      if (method === 'chat') await client.chat({ model: 'gpt-4o', messages });
      else for await (const _ of client.stream({ model: 'gpt-4o', messages }));

      const [request] = create.mock.calls[0] as [{ messages: unknown }];
      expect(request.messages).toEqual(messages);
    },
  );
});

describe('OpenAIClient — 응답 종료 사유', () => {
  it.each(['stop', 'length', 'content_filter'])(
    '%s 는 chat 과 stream 에서 같은 값으로 나온다',
    async (reason) => {
      const params: ChatParams = {
        model: 'gpt-4o',
        messages: [{ role: 'user', content: '질문' }],
      };
      const chatClient = new OpenAIClient('sk-test', 'gpt-4o');
      const create = jest.fn().mockResolvedValue({
        choices: [{ message: { content: null }, finish_reason: reason }],
        model: 'gpt-4o',
      });
      // @ts-expect-error — 내부 SDK client 를 stub 으로 바꾼다.
      chatClient.client = { chat: { completions: { create } } };
      const streamClient = makeClientWithStream([
        { model: 'gpt-4o', choices: [{ delta: {}, finish_reason: reason }] },
      ]);

      const reply = await chatClient.chat(params);
      const events = await collect(streamClient.stream(params));

      expect(reply.finishReason).toBe(reason);
      expect(events.at(-1)).toMatchObject({
        type: 'done',
        finishReason: reason,
      });
    },
  );
});
