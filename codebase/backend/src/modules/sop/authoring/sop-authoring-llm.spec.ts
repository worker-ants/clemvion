import type { ModelConfig } from '../../model-config/entities/model-config.entity';
import {
  chatResult,
  FakeLlmService,
  providerError,
} from '../llm/__tests__/fake-llm-service';
import type { SopAuthoringQuestion } from './proposal/sop-authoring-prompts';
import { SopAuthoringLlm, SopAuthoringModelError } from './sop-authoring-llm';

const QUESTION: SopAuthoringQuestion<string> = {
  system: '규칙',
  user: '<document>\n환불은 7일 안에 신청한다.\n</document>',
  jsonSchema: { type: 'object' },
  read: (content) => (content.startsWith('답') ? content : null),
};

function setup({
  maxCalls = 60,
  onSleep,
}: { maxCalls?: number; onSleep?: () => Promise<void> } = {}) {
  const service = new FakeLlmService();
  const config: ModelConfig = service.addConfig('cfg');
  const sleeps: number[] = [];
  const llm = new SopAuthoringLlm(service, {
    config,
    model: 'model-x',
    maxCalls,
    timeoutMs: 1_234,
    clock: {
      sleep: (ms) => {
        sleeps.push(ms);
        return onSleep?.() ?? Promise.resolve();
      },
    },
  });
  const ask = (signal = new AbortController().signal) =>
    llm.ask(QUESTION, signal);
  const limits = () => service.calls.map(({ params }) => params.maxTokens);
  return { service, llm, ask, sleeps, limits };
}

const timedOut = () => new Error('Request timed out after 60000ms');
const rateLimited = (headers: Record<string, string> = {}) =>
  providerError(429, 'rate limit', { headers });

describe('SopAuthoringLlm', () => {
  it('고른 모델에 출력 한도와 시한만 붙여 묻는다', async () => {
    const { service, ask, llm } = setup();
    service.replies = [chatResult('답')];

    await expect(ask()).resolves.toEqual({ ok: true, value: '답' });

    expect(service.calls).toEqual([
      expect.objectContaining({
        params: {
          model: 'model-x',
          messages: [
            { role: 'system', content: QUESTION.system },
            { role: 'user', content: QUESTION.user },
          ],
          responseFormat: 'json',
          jsonSchema: { type: 'object' },
          maxTokens: 8_192,
        },
        context: {
          workflowId: null,
          executionId: null,
          nodeExecutionId: null,
        },
        opts: {
          timeoutMs: 1_234,
          disableInnerRetry: true,
          signal: expect.any(AbortSignal),
        },
      }),
    ]);
    expect(llm.usage).toEqual({ input: 10, output: 5 });
  });

  it('형식에 맞지 않으면 한 번만 다시 묻는다', async () => {
    const { service, ask, llm } = setup();
    service.replies = [chatResult('틀림'), chatResult('답')];
    await expect(ask()).resolves.toEqual({ ok: true, value: '답' });

    service.replies = [chatResult('틀림'), chatResult('또 틀림')];
    await expect(ask()).resolves.toEqual({ ok: false, reason: 'format' });

    expect(llm.callCount).toBe(4);
    expect(llm.usage).toEqual({ input: 40, output: 20 });
  });

  it('길이 한도에 걸린 답은 읽을 수 있어 보여도 쓰지 않고 다시 묻지 않는다', async () => {
    const { service, ask } = setup();
    service.replies = [chatResult('답', { finishReason: 'length' })];

    await expect(ask()).resolves.toEqual({ ok: false, reason: 'length' });
    expect(service.calls).toHaveLength(1);
  });

  it('빈 답은 한 번 다시 부른다', async () => {
    const { service, ask } = setup();
    service.replies = [chatResult(null), chatResult('  ')];

    await expect(ask()).resolves.toEqual({ ok: false, reason: 'provider' });
    expect(service.calls).toHaveLength(2);
  });

  it('제공자의 일시 에러는 기다렸다가 다시 부르고 그래도 안 되면 그 물음만 실패한다', async () => {
    const { service, ask, sleeps } = setup();
    service.replies = [
      providerError(503),
      providerError(503),
      chatResult('답'),
    ];
    await expect(ask()).resolves.toEqual({ ok: true, value: '답' });
    expect(sleeps).toEqual([1_000, 2_000]);

    service.replies = [1, 2, 3].map(() => providerError(503));
    await expect(ask()).resolves.toEqual({ ok: false, reason: 'provider' });
    expect(service.calls).toHaveLength(6);
  });

  it('호출 빈도 제한은 알린 대기 시간이 10초 이하면 그만큼 기다려 두 번까지 다시 부른다', async () => {
    const { service, ask, sleeps } = setup();
    service.replies = [rateLimited({ 'retry-after': '2' }), chatResult('답')];
    await expect(ask()).resolves.toEqual({ ok: true, value: '답' });

    service.replies = [1, 2, 3].map(() => rateLimited({ 'retry-after': '3' }));
    await expect(ask()).resolves.toEqual({ ok: false, reason: 'provider' });

    expect(sleeps).toEqual([2_000, 3_000, 3_000]);
    expect(service.calls).toHaveLength(5);
  });

  it('호출 빈도 제한에 대기 시간을 알리지 않으면 지수 대기로 두 번 다시 부른다', async () => {
    const { service, ask, sleeps } = setup();
    service.replies = [rateLimited(), rateLimited(), chatResult('답')];

    await expect(ask()).resolves.toEqual({ ok: true, value: '답' });
    expect(sleeps).toEqual([1_000, 2_000]);
  });

  it('호출 빈도 제한에 10초를 넘는 대기를 알리면 다시 부르지 않는다', async () => {
    const { service, ask, sleeps } = setup();
    service.replies = [rateLimited({ 'retry-after': '11' }), chatResult('답')];

    await expect(ask()).resolves.toEqual({ ok: false, reason: 'provider' });
    expect(service.calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('시한을 넘기면 쉬지 않고 한 번 다시 부른다', async () => {
    const { service, ask, sleeps } = setup();
    service.replies = [timedOut(), timedOut(), chatResult('답')];

    await expect(ask()).resolves.toEqual({ ok: false, reason: 'provider' });
    expect(service.calls).toHaveLength(2);
    expect(sleeps).toEqual([]);
  });

  it('실패의 종류가 섞여도 한 물음에 세 번까지만 부른다', async () => {
    const { service, ask, sleeps } = setup();
    service.replies = [
      timedOut(),
      providerError(503),
      chatResult(null),
      chatResult('답'),
    ];

    await expect(ask()).resolves.toEqual({ ok: false, reason: 'provider' });
    expect(service.calls).toHaveLength(3);
    expect(sleeps).toEqual([1_000]);
  });

  describe('출력 한도', () => {
    it.each([400, 422])(
      '%i 로 거절하면 한도 없이 바로 다시 부르고 남은 호출에도 보내지 않는다',
      async (status) => {
        const { service, ask, limits, sleeps } = setup();
        service.replies = [
          providerError(status, 'max_tokens is too large'),
          chatResult('답'),
          chatResult('답'),
        ];

        await expect(ask()).resolves.toEqual({ ok: true, value: '답' });
        await ask();

        expect(limits()).toEqual([8_192, undefined, undefined]);
        expect(sleeps).toEqual([]);
      },
    );

    it('한도를 빼도 거절하면 작성 실행을 끝내는 에러를 던진다', async () => {
      const { service, ask, limits } = setup();
      service.replies = [providerError(400), providerError(400)];

      await expect(ask()).rejects.toMatchObject({
        name: 'SopAuthoringModelError',
        kind: 'invalid_request',
        status: 400,
      });
      expect(limits()).toEqual([8_192, undefined]);
    });

    it('한도를 뺀 호출이 다른 까닭으로 실패하면 다음 물음에는 다시 한도를 보낸다', async () => {
      const { service, ask, limits } = setup();
      service.replies = [
        providerError(400),
        ...[1, 2, 3].map(() => providerError(503)),
        chatResult('답'),
      ];

      await expect(ask()).resolves.toEqual({ ok: false, reason: 'provider' });
      await ask();

      expect(limits()).toEqual([8_192, undefined, undefined, undefined, 8_192]);
    });

    it('한도 때문에 다시 부른 것은 재시도로 세지 않고 앞서 한 재시도는 이어서 센다', async () => {
      const { service, ask, limits, sleeps } = setup();
      service.replies = [
        providerError(503),
        providerError(400),
        providerError(503),
        providerError(503),
        chatResult('답'),
      ];

      await expect(ask()).resolves.toEqual({ ok: false, reason: 'provider' });

      expect(limits()).toEqual([8_192, 8_192, undefined, undefined]);
      expect(sleeps).toEqual([1_000, 2_000]);
    });
  });

  it.each([
    [401, 'auth', {}],
    [429, 'quota', { code: 'insufficient_quota' }],
    [404, 'invalid_request', {}],
  ])(
    '%i 거절은 다시 부르지 않고 제공자의 글 없이 던진다',
    async (status, kind, extra) => {
      const { service, ask } = setup();
      service.replies = [
        providerError(status, '받은 요청: 환불은 7일 안에 신청한다.', extra),
      ];

      const error = await ask().catch((err: unknown) => err);

      expect(error).toBeInstanceOf(SopAuthoringModelError);
      expect(error).toMatchObject({ kind, status });
      expect(error).not.toHaveProperty('cause');
      expect((error as Error).message + (error as Error).stack).not.toContain(
        '환불',
      );
      expect(service.calls).toHaveLength(1);
    },
  );

  describe('모델 호출 상한', () => {
    it('재질문 · 재시도 · 한도 없이 다시 부르기를 모두 세고 상한에서 멈춘다', async () => {
      const { service, ask, llm } = setup({ maxCalls: 5 });
      service.replies = [
        providerError(400),
        chatResult('틀림'),
        providerError(503),
        chatResult('답'),
        providerError(503),
        chatResult('부르면 안 되는 답'),
      ];

      await expect(ask()).resolves.toEqual({ ok: true, value: '답' });
      await expect(ask()).resolves.toEqual({ ok: false, reason: 'call_limit' });
      await expect(ask()).resolves.toEqual({ ok: false, reason: 'call_limit' });

      expect(service.calls).toHaveLength(5);
      expect(llm.callCount).toBe(5);
    });

    it('상한에 닿으면 형식이 틀린 답도 다시 묻지 않는다', async () => {
      const { service, ask } = setup({ maxCalls: 1 });
      service.replies = [chatResult('틀림'), chatResult('답')];

      await expect(ask()).resolves.toEqual({ ok: false, reason: 'call_limit' });
      expect(service.calls).toHaveLength(1);
    });
  });

  it('상한에 닿은 뒤의 재시도는 쉰 다음에 멈춘다', async () => {
    const { service, ask, sleeps } = setup({ maxCalls: 1 });
    service.replies = [providerError(503), chatResult('답')];

    await expect(ask()).resolves.toEqual({ ok: false, reason: 'call_limit' });
    expect(sleeps).toEqual([1_000]);
    expect(service.calls).toHaveLength(1);
  });

  it('상한에 닿으면 한도를 빼고 다시 부르지도 않는다', async () => {
    const { service, ask } = setup({ maxCalls: 1 });
    service.replies = [providerError(400), chatResult('답')];

    await expect(ask()).resolves.toEqual({ ok: false, reason: 'call_limit' });
    expect(service.calls).toHaveLength(1);
  });

  describe('중단', () => {
    it.each([
      [
        '쉬는 동안',
        (stop: () => void) => {
          stop();
          return Promise.reject(new Error('aborted'));
        },
      ],
      [
        '다 쉰 뒤에',
        (stop: () => void) => {
          stop();
          return Promise.resolve();
        },
      ],
    ])('재시도 전에 %s 끊기면 이유를 던진다', async (_label, wake) => {
      const stop = new AbortController();
      const reason = new Error('취소');
      const { service, ask } = setup({
        onSleep: () => wake(() => stop.abort(reason)),
      });
      service.replies = [providerError(503), chatResult('답')];

      await expect(ask(stop.signal)).rejects.toBe(reason);
      expect(service.calls).toHaveLength(1);
    });

    it('취소보다 모델 호출 상한을 먼저 본다', async () => {
      const { service, ask } = setup({ maxCalls: 1 });
      const stop = new AbortController();
      service.onChat = () => stop.abort(new Error('취소'));
      service.replies = [chatResult(null)];

      await expect(ask(stop.signal)).resolves.toEqual({
        ok: false,
        reason: 'call_limit',
      });
    });

    it('끊기지 않았는데 쉬지 못하면 그 에러를 던진다', async () => {
      const broken = new Error('시계 고장');
      const { service, ask } = setup({
        onSleep: () => Promise.reject(broken),
      });
      service.replies = [providerError(503)];

      await expect(ask()).rejects.toBe(broken);
    });

    it('끊긴 뒤에는 부르지 않고 끊은 이유를 던진다', async () => {
      const { service, ask } = setup();
      const stop = new AbortController();
      const reason = new Error('취소');
      stop.abort(reason);

      await expect(ask(stop.signal)).rejects.toBe(reason);
      expect(service.calls).toHaveLength(0);
    });

    it('부르는 동안 끊기면 제공자 에러로 보지 않는다', async () => {
      const { service, ask } = setup();
      const stop = new AbortController();
      const reason = new Error('취소');
      service.onChat = () => stop.abort(reason);
      service.replies = [providerError(401)];

      await expect(ask(stop.signal)).rejects.toBe(reason);
    });
  });
});
