import { createHash } from 'node:crypto';
import type {
  SopClassifyRequest,
  SopComposeRequest,
  SopExtractRequest,
  SopJudgeRequest,
  SopLlmScope,
} from '../runner/sop-runner.ports';
import { SopLlmProviderError } from '../runner/sop-runner.ports';
import { SopTurnAbortedError } from '../runner/sop-turn-runtime';
import {
  REAL_CLOCK,
  SopLlmAdapter,
  type SopLlmAdapterOptions,
  type SopLlmCallRecordEvent,
} from './sop-llm.adapter';
import {
  chatResult,
  FakeLlmService,
  providerError,
} from './__tests__/fake-llm-service';

const FOCUS = { conceptLabel: '주문 취소', procedureLabel: '결제 전 취소' };

function scope(overrides: Partial<SopLlmScope> = {}): SopLlmScope {
  return {
    workspaceId: 'ws-1',
    workflowId: 'wf-1',
    executionId: 'ex-1',
    nodeId: 'node-1',
    nodeExecutionId: 'nx-1',
    turnIndex: 1,
    ...overrides,
  };
}

const classifyRequest: SopClassifyRequest = {
  purpose: 'concept',
  utterance: '주문 취소해 주세요',
  history: [
    { role: 'customer', text: '안녕하세요' },
    { role: 'agent', text: '무엇을 도와드릴까요?' },
    { role: 'customer', text: '결제 전 취소', input: 'choice' },
  ],
  candidates: [
    { id: 'inq.cancel', label: '주문 취소', description: '주문을 취소한다' },
    { id: 'inq.address', label: '배송지 변경' },
    { id: 'HUMAN', label: '사람 상담원 연결', primaryOnly: true },
  ],
  multi: true,
};

const extractRequest: SopExtractRequest = {
  utterance: '주문번호 A100 취소요',
  history: [],
  fields: [{ name: '주문번호', type: { kind: 'string' } }],
  focus: FOCUS,
};

/** 값 이름이 있는 선택형 필드 하나. `I` 에는 이름이 없다. */
const reasonExtractRequest = (utterance: string): SopExtractRequest => ({
  utterance,
  history: [],
  fields: [
    {
      name: '사유',
      type: { kind: 'enum', values: ['A', 'I'], labels: { A: '고객 변심' } },
    },
  ],
  focus: FOCUS,
});

const judgeRequest: SopJudgeRequest = {
  purpose: 'semantic_value',
  question: '국내 주소인가?',
  value: '서울시 강남구',
  utterance: '주소는 서울시 강남구예요',
  history: [],
  focus: FOCUS,
};

const composeRequest: SopComposeRequest = {
  purpose: 'reply',
  materials: { cases: [{ status: 'done', procedure: '결제 전 취소' }] },
  history: [],
  lastCustomerMessage: 'Please cancel my order',
};

interface Env {
  llm: FakeLlmService;
  adapter: SopLlmAdapter;
  sleeps: number[];
  records: SopLlmCallRecordEvent[];
}

function setup(options: Partial<SopLlmAdapterOptions> = {}): Env {
  const llm = new FakeLlmService();
  llm.addConfig('judge-cfg', { provider: 'google' });
  llm.addConfig('reply-cfg', { provider: 'anthropic' });
  const sleeps: number[] = [];
  const records: SopLlmCallRecordEvent[] = [];
  let clock = 0;
  const adapter = new SopLlmAdapter(
    llm,
    {
      judgment: { llmConfigId: 'judge-cfg', model: 'gemma-4' },
      reply: { llmConfigId: 'reply-cfg', model: 'claude-x' },
      timeoutMs: 60_000,
      onCallRecord: (event) => records.push(event),
      ...options,
    },
    {
      now: () => (clock += 7),
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    },
  );
  return { llm, adapter, sleeps, records };
}

const NONE_JSON = '{"primary":"NONE","others":[]}';

describe('SopLlmAdapter — 모델과 chat 옵션', () => {
  it('판단 연산은 판단용 설정 · 모델로 JSON 모드를 켜고 부른다', async () => {
    const env = setup();
    env.llm.replies = [chatResult('{"primary":"inq.cancel","others":[]}')];
    const signal = new AbortController().signal;

    const response = await env.adapter.classify(
      classifyRequest,
      scope({ signal }),
    );

    expect(response.result).toEqual({ primary: 'inq.cancel', others: [] });
    const [call] = env.llm.calls;
    expect(call.config.id).toBe('judge-cfg');
    expect(call.params.model).toBe('gemma-4');
    expect(call.params.responseFormat).toBe('json');
    expect(call.params.jsonSchema).toBeDefined();
    expect(call.params).not.toHaveProperty('tools');
    expect(call.params).not.toHaveProperty('temperature');
    expect(call.params).not.toHaveProperty('maxTokens');
    expect(call.opts).toEqual({
      disableInnerRetry: true,
      timeoutMs: 60_000,
      signal,
    });
    expect(call.context).toEqual({
      workflowId: 'wf-1',
      executionId: 'ex-1',
      nodeExecutionId: 'nx-1',
    });
    expect(env.llm.resolved).toEqual([
      { id: 'judge-cfg', workspaceId: 'ws-1' },
    ]);
  });

  it('취소 신호가 없으면 signal 을 넘기지 않는다', async () => {
    const env = setup();
    env.llm.replies = [chatResult(NONE_JSON)];
    await env.adapter.classify(classifyRequest, scope());
    expect(env.llm.calls[0].opts).toEqual({
      disableInnerRetry: true,
      timeoutMs: 60_000,
    });
  });

  it('시한을 주지 않으면 SOP_LLM_CALL_TIMEOUT_MS 를 읽는다', async () => {
    const previous = process.env.SOP_LLM_CALL_TIMEOUT_MS;
    process.env.SOP_LLM_CALL_TIMEOUT_MS = '1234';
    try {
      const env = setup({ timeoutMs: undefined });
      env.llm.replies = [chatResult(NONE_JSON)];
      await env.adapter.classify(classifyRequest, scope());
      expect(env.llm.calls[0].opts?.timeoutMs).toBe(1234);
    } finally {
      if (previous === undefined) delete process.env.SOP_LLM_CALL_TIMEOUT_MS;
      else process.env.SOP_LLM_CALL_TIMEOUT_MS = previous;
    }
  });

  it('작성은 응답 작성용 설정 · 모델로 JSON 모드 없이 부른다', async () => {
    const env = setup();
    env.llm.replies = [chatResult('  주문을 취소했습니다.  ')];

    const response = await env.adapter.compose(composeRequest, scope());

    expect(response.result).toEqual({ text: '주문을 취소했습니다.' });
    const [call] = env.llm.calls;
    expect(call.config.id).toBe('reply-cfg');
    expect(call.params.model).toBe('claude-x');
    expect(call.params).not.toHaveProperty('responseFormat');
    expect(call.params).not.toHaveProperty('jsonSchema');
    expect(response.meta.provider).toBe('anthropic');
  });

  it('응답 작성용 설정이 비면 판단용 설정과 모델을 쓴다', async () => {
    const env = setup({ reply: { llmConfigId: null, model: 'ignored' } });
    env.llm.replies = [chatResult('답')];
    await env.adapter.compose(composeRequest, scope());
    expect(env.llm.calls[0].config.id).toBe('judge-cfg');
    expect(env.llm.calls[0].params.model).toBe('gemma-4');
  });

  it('모델을 비우면 설정의 기본 모델을 쓴다', async () => {
    const env = setup({ judgment: { llmConfigId: 'judge-cfg', model: ' ' } });
    env.llm.replies = [chatResult(NONE_JSON)];
    await env.adapter.classify(classifyRequest, scope());
    expect(env.llm.calls[0].params.model).toBe('judge-cfg-default');
  });

  it('판단용 설정 ID 가 비면 워크스페이스 기본 설정을 고른다', async () => {
    const env = setup({ judgment: { llmConfigId: null } });
    env.llm.defaultConfigId = 'judge-cfg';
    env.llm.replies = [chatResult(NONE_JSON)];
    await env.adapter.classify(classifyRequest, scope());
    expect(env.llm.resolved[0].id).toBeUndefined();
    expect(env.llm.calls[0].config.id).toBe('judge-cfg');
  });

  it('모델 설정은 턴마다 한 번 읽는다', async () => {
    const env = setup();
    env.llm.replies = [
      chatResult(NONE_JSON),
      chatResult(NONE_JSON),
      chatResult(NONE_JSON),
    ];
    await env.adapter.classify(classifyRequest, scope());
    await env.adapter.classify(classifyRequest, scope());
    await env.adapter.classify(classifyRequest, scope({ turnIndex: 2 }));
    expect(env.llm.resolved).toHaveLength(2);
  });

  it('모델 설정을 찾지 못하면 chat 없이 auth 로 던진다', async () => {
    const env = setup({ judgment: { llmConfigId: 'missing' } });
    const err = await env.adapter
      .classify(classifyRequest, scope())
      .catch((err_: unknown) => err_);
    expect(err).toBeInstanceOf(SopLlmProviderError);
    expect(err).toMatchObject({ kind: 'auth', meta: null });
    expect(env.llm.calls).toHaveLength(0);
  });
});

describe('SopLlmAdapter — 출력 형식', () => {
  it('형식이 어긋나면 같은 입력으로 한 번 다시 묻는다', async () => {
    const env = setup();
    env.llm.replies = [
      chatResult('I think it is inq.cancel'),
      chatResult('{"primary":"inq.cancel","others":[]}'),
    ];
    const response = await env.adapter.classify(classifyRequest, scope());
    expect(response.result.primary).toBe('inq.cancel');
    expect(response.meta.schemaViolation).toBeUndefined();
    expect(env.llm.calls).toHaveLength(2);
    expect(env.llm.calls[1].params).toEqual(env.llm.calls[0].params);
  });

  it('두 번 어긋나면 분류는 해당 없음이고 schemaViolation 을 남긴다', async () => {
    const env = setup();
    env.llm.replies = [chatResult('nope'), chatResult('{"x":1}')];
    const response = await env.adapter.classify(classifyRequest, scope());
    expect(response.result).toEqual({ primary: null, others: [] });
    expect(response.meta.schemaViolation).toBe(true);
    expect(env.llm.calls).toHaveLength(2);
  });

  it('두 번 어긋나면 추출은 빈 값이다', async () => {
    const env = setup();
    env.llm.replies = [chatResult('nope'), chatResult('nope')];
    const response = await env.adapter.extract(extractRequest, scope());
    expect(response.result).toEqual({ values: {} });
    expect(response.meta.schemaViolation).toBe(true);
  });

  it('두 번 어긋나면 판정은 판정 불가이고 이유는 한국어다', async () => {
    const env = setup();
    env.llm.replies = [
      chatResult('{"verdict":"maybe"}'),
      chatResult('{"verdict":"perhaps"}'),
    ];
    const response = await env.adapter.judge(judgeRequest, scope());
    expect(response.result.verdict).toBe('undecidable');
    expect(response.result.reason).toMatch(/[가-힣]/);
    expect(response.meta.schemaViolation).toBe(true);
  });

  it('추출 근거 구간은 모델이 준 인용으로 코드가 계산한다', async () => {
    const env = setup();
    env.llm.replies = [
      chatResult('{"values":{"주문번호":{"value":"A100","quote":"A100"}}}'),
    ];
    const response = await env.adapter.extract(extractRequest, scope());
    expect(response.result.values['주문번호']).toEqual({
      value: 'A100',
      evidence: [5, 9],
    });
  });

  it.each([
    ['값', 'A', 'A'],
    ['이름', '고객 변심', 'A'],
    ['이름 없는 값', 'I', 'I'],
  ])('선택형 추출은 %s으로 답해도 값으로 받는다', async (_, given, value) => {
    const env = setup();
    env.llm.replies = [
      chatResult(
        JSON.stringify({ values: { 사유: { value: given, quote: '변심' } } }),
      ),
    ];
    const response = await env.adapter.extract(
      reasonExtractRequest('변심이에요'),
      scope(),
    );
    expect(response.result.values['사유']).toEqual({
      value,
      evidence: [0, 2],
    });
  });

  it('선택지의 값도 이름도 아닌 답은 버린다', async () => {
    const env = setup();
    env.llm.replies = [
      chatResult('{"values":{"사유":{"value":"단순 변심","quote":"변심"}}}'),
    ];
    const response = await env.adapter.extract(
      reasonExtractRequest('변심이에요'),
      scope(),
    );
    expect(response.result.values).toEqual({});
  });

  it('판정 결과를 읽는다', async () => {
    const env = setup();
    env.llm.replies = [
      chatResult('{"verdict":"true","reason":"국내 주소입니다."}'),
    ];
    const response = await env.adapter.judge(judgeRequest, scope());
    expect(response.result).toEqual({
      verdict: 'true',
      reason: '국내 주소입니다.',
    });
  });
});

describe('SopLlmAdapter — 제공자 에러와 재시도', () => {
  async function failure(env: Env) {
    return env.adapter
      .classify(classifyRequest, scope())
      .catch((err: unknown) => err);
  }

  it.each([
    ['quota', providerError(429, 'x', { code: 'insufficient_quota' })],
    ['auth', providerError(401)],
    ['invalid_request', providerError(400)],
  ])('%s 는 다시 하지 않는다', async (kind, err) => {
    const env = setup();
    env.llm.replies = [err, chatResult(NONE_JSON)];
    const thrown = await failure(env);
    expect(thrown).toBeInstanceOf(SopLlmProviderError);
    expect(thrown).toMatchObject({ kind });
    expect(env.llm.calls).toHaveLength(1);
  });

  it('rate_limit 은 알린 대기 시간이 10초 이하면 그만큼 기다려 두 번까지 다시 한다', async () => {
    const env = setup();
    const limited = providerError(429, 'rate limit', {
      headers: { 'retry-after': '2' },
    });
    env.llm.replies = [limited, limited, chatResult(NONE_JSON)];
    await env.adapter.classify(classifyRequest, scope());
    expect(env.sleeps).toEqual([2000, 2000]);
    expect(env.llm.calls).toHaveLength(3);

    const again = setup();
    again.llm.replies = [limited, limited, limited, chatResult(NONE_JSON)];
    expect(await failure(again)).toMatchObject({ kind: 'rate_limit' });
    expect(again.llm.calls).toHaveLength(3);
  });

  it('rate_limit 에 알린 대기 시간이 없으면 지수 대기로 두 번 다시 한다', async () => {
    const env = setup();
    const limited = providerError(429, 'rate limit');
    env.llm.replies = [limited, limited, chatResult(NONE_JSON)];
    await env.adapter.classify(classifyRequest, scope());
    expect(env.sleeps).toEqual([1000, 2000]);

    const again = setup();
    again.llm.replies = [limited, limited, limited, chatResult(NONE_JSON)];
    expect(await failure(again)).toMatchObject({ kind: 'rate_limit' });
    expect(again.llm.calls).toHaveLength(3);
  });

  it('rate_limit 에 10초를 넘는 대기를 알리면 다시 하지 않는다', async () => {
    const env = setup();
    env.llm.replies = [
      providerError(429, 'rate limit', { headers: { 'retry-after': '11' } }),
      chatResult(NONE_JSON),
    ];
    expect(await failure(env)).toMatchObject({ kind: 'rate_limit' });
    expect(env.llm.calls).toHaveLength(1);
    expect(env.sleeps).toEqual([]);
  });

  it('rate_limit 으로 던지면 마지막 응답이 알린 대기 시간을 싣는다', async () => {
    const limited = (seconds: string) =>
      providerError(429, 'rate limit', {
        headers: new Headers({ 'retry-after': seconds }),
      });
    const once = setup();
    once.llm.replies = [limited('45')];
    expect(await failure(once)).toMatchObject({
      kind: 'rate_limit',
      retryAfterMs: 45_000,
    });

    const twice = setup();
    twice.llm.replies = [limited('2'), limited('30')];
    expect(await failure(twice)).toMatchObject({ retryAfterMs: 30_000 });
    expect(twice.sleeps).toEqual([2000]);
  });

  it('앞 응답에만 retry-after 가 있고 마지막 429 에 없으면 retryAfterMs 는 null 이다', async () => {
    const env = setup();
    env.llm.replies = [
      providerError(429, 'rate limit', {
        headers: new Headers({ 'retry-after': '2' }),
      }),
      providerError(429, 'rate limit'),
      providerError(429, 'rate limit'),
    ];
    expect(await failure(env)).toMatchObject({
      kind: 'rate_limit',
      retryAfterMs: null,
    });
    expect(env.sleeps).toEqual([2000, 2000]);
  });

  it.each([
    ['알린 대기가 없는 rate_limit', providerError(429, 'rate limit')],
    [
      '대기 시간을 알린 다른 분류',
      providerError(401, 'x', { headers: { 'retry-after': '3' } }),
    ],
  ])('%s 는 retryAfterMs 가 null 이다', async (_label, err) => {
    const env = setup();
    env.llm.replies = [err, err, err];
    expect(await failure(env)).toMatchObject({ retryAfterMs: null });
  });

  it('unavailable 은 지수 대기로 두 번 다시 한다', async () => {
    const env = setup();
    env.llm.replies = [
      providerError(503),
      providerError(503),
      providerError(503),
      chatResult(NONE_JSON),
    ];
    expect(await failure(env)).toMatchObject({ kind: 'unavailable' });
    expect(env.llm.calls).toHaveLength(3);
    expect(env.sleeps).toEqual([1000, 2000]);
  });

  it('timeout 은 한 번 다시 한다', async () => {
    const env = setup();
    const timedOut = new Error('Request timed out after 60000ms');
    env.llm.replies = [timedOut, chatResult(NONE_JSON)];
    await env.adapter.classify(classifyRequest, scope());
    expect(env.llm.calls).toHaveLength(2);

    const again = setup();
    again.llm.replies = [timedOut, timedOut, chatResult(NONE_JSON)];
    expect(await failure(again)).toMatchObject({ kind: 'timeout' });
    expect(again.llm.calls).toHaveLength(2);
  });

  it('빈 응답은 한 번 다시 하고 finishReason 이 length 면 다시 하지 않는다', async () => {
    const env = setup();
    env.llm.replies = [chatResult('  '), chatResult(NONE_JSON)];
    await env.adapter.classify(classifyRequest, scope());
    expect(env.llm.calls).toHaveLength(2);

    const cut = setup();
    cut.llm.replies = [
      chatResult(null, { finishReason: 'length' }),
      chatResult(NONE_JSON),
    ];
    const thrown = await failure(cut);
    expect(thrown).toMatchObject({ kind: 'empty_reply' });
    expect((thrown as SopLlmProviderError).meta?.finish).toBe('length');
    expect(cut.llm.calls).toHaveLength(1);
  });

  it('작성의 빈 응답도 같은 규칙이다', async () => {
    const env = setup();
    env.llm.replies = [chatResult(''), chatResult('')];
    const thrown = await env.adapter
      .compose(composeRequest, scope())
      .catch((err: unknown) => err);
    expect(thrown).toMatchObject({ kind: 'empty_reply' });
    expect(env.llm.calls).toHaveLength(2);
  });

  it('형식 재질문은 그 안에서 따로 재시도한다', async () => {
    const env = setup();
    env.llm.replies = [
      providerError(503),
      chatResult('bad'),
      providerError(503),
      chatResult(NONE_JSON),
    ];
    const response = await env.adapter.classify(classifyRequest, scope());
    expect(response.result.primary).toBeNull();
    expect(env.llm.calls).toHaveLength(4);
  });

  it('분류가 섞여도 chat 은 SOP_LLM_MAX_ATTEMPTS(3) 회까지만 부른다', async () => {
    const mixed = setup();
    mixed.llm.replies = [
      new Error('Request timed out after 60000ms'),
      providerError(503),
      providerError(503),
      chatResult(NONE_JSON),
    ];
    expect(await failure(mixed)).toMatchObject({ kind: 'unavailable' });
    expect(mixed.llm.calls).toHaveLength(3);
    expect(mixed.sleeps).toEqual([1000]);

    const limited = setup();
    limited.llm.replies = [
      providerError(429, 'rate limit', { headers: { 'retry-after': '1' } }),
      new Error('Request timed out after 60000ms'),
      new Error('Request timed out after 60000ms'),
      chatResult(NONE_JSON),
    ];
    expect(await failure(limited)).toMatchObject({ kind: 'timeout' });
    expect(limited.llm.calls).toHaveLength(3);
  });

  it('던지는 에러 메시지에 제공자 원문을 넣지 않는다', async () => {
    const env = setup();
    env.llm.replies = [providerError(401, 'invalid key sk-secret-123')];
    const thrown = (await failure(env)) as SopLlmProviderError;
    expect(thrown.message).not.toContain('sk-secret-123');
    expect(thrown.message).toContain('auth');
  });

  it('턴 맥락의 취소 신호가 끊기면 다시 하지 않고 SopTurnAbortedError 를 던진다', async () => {
    const env = setup();
    const controller = new AbortController();
    env.llm.onChat = () => controller.abort();
    env.llm.replies = [providerError(503), chatResult(NONE_JSON)];
    const thrown = await env.adapter
      .classify(classifyRequest, scope({ signal: controller.signal }))
      .catch((err: unknown) => err);
    expect(thrown).toBeInstanceOf(SopTurnAbortedError);
    expect(env.llm.calls).toHaveLength(1);
    expect(env.sleeps).toEqual([]);
  });

  it('취소로 끊긴 호출의 SDK 에러를 제공자 에러로 나누지 않는다', async () => {
    const env = setup();
    const controller = new AbortController();
    env.llm.onChat = () => controller.abort();
    env.llm.replies = [
      Object.assign(new Error('Request was aborted.'), {
        name: 'APIUserAbortError',
        status: 400,
      }),
    ];
    const thrown = await env.adapter
      .classify(classifyRequest, scope({ signal: controller.signal }))
      .catch((err: unknown) => err);
    expect(thrown).toBeInstanceOf(SopTurnAbortedError);
    expect(env.records.at(-1)?.record.responsePayload).toEqual({
      error: { kind: 'aborted' },
    });
  });

  it('이미 끊긴 신호면 chat 을 부르지 않는다', async () => {
    const env = setup();
    const controller = new AbortController();
    controller.abort();
    const thrown = await env.adapter
      .classify(classifyRequest, scope({ signal: controller.signal }))
      .catch((err: unknown) => err);
    expect(thrown).toBeInstanceOf(SopTurnAbortedError);
    expect(env.llm.calls).toHaveLength(0);
  });

  // 노드 시한 · 동기 호출 시한 · 사용자 취소는 모두 같은 신호로 온다.
  it('알린 대기 시간을 기다리는 동안 신호가 끊기면 남은 대기를 버리고 더 부르지 않는다', async () => {
    jest.useFakeTimers();
    try {
      const llm = new FakeLlmService();
      llm.addConfig('judge-cfg');
      const controller = new AbortController();
      const adapter = new SopLlmAdapter(
        llm,
        { judgment: { llmConfigId: 'judge-cfg' }, timeoutMs: 1000 },
        REAL_CLOCK,
      );
      const limited = providerError(429, 'rate limit', {
        headers: { 'retry-after': '10' },
      });
      llm.replies = [limited, limited, chatResult(NONE_JSON)];
      let thrown: unknown;
      const pending = adapter
        .classify(classifyRequest, scope({ signal: controller.signal }))
        .catch((err: unknown) => void (thrown = err));

      await jest.advanceTimersByTimeAsync(10_000);
      expect(llm.calls).toHaveLength(2);
      await jest.advanceTimersByTimeAsync(3_000);
      controller.abort();
      await jest.advanceTimersByTimeAsync(0);
      await pending;

      expect(thrown).toBeInstanceOf(SopTurnAbortedError);
      expect(llm.calls).toHaveLength(2);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('재시도 대기 중 신호가 끊기면 SopTurnAbortedError 를 던진다', async () => {
    const llm = new FakeLlmService();
    llm.addConfig('judge-cfg');
    const controller = new AbortController();
    const adapter = new SopLlmAdapter(
      llm,
      { judgment: { llmConfigId: 'judge-cfg' }, timeoutMs: 1000 },
      {
        now: () => 0,
        sleep: () => {
          controller.abort();
          return Promise.reject(new Error('aborted while waiting'));
        },
      },
    );
    llm.replies = [providerError(503), chatResult(NONE_JSON)];
    const thrown = await adapter
      .classify(classifyRequest, scope({ signal: controller.signal }))
      .catch((err: unknown) => err);
    expect(thrown).toBeInstanceOf(SopTurnAbortedError);
    expect(llm.calls).toHaveLength(1);
  });

  it.each([
    [
      '다 쉰 뒤에 신호가 끊겼으면 SopTurnAbortedError',
      (controller: AbortController) => {
        controller.abort();
        return Promise.resolve();
      },
      SopTurnAbortedError,
    ],
    [
      '신호가 끊기지 않았는데 쉬지 못했으면 그 에러',
      () => Promise.reject(new RangeError('시계 고장')),
      RangeError,
    ],
  ])('%s 를 던지고 다시 부르지 않는다', async (_label, sleep, expected) => {
    const llm = new FakeLlmService();
    llm.addConfig('judge-cfg');
    const controller = new AbortController();
    const adapter = new SopLlmAdapter(
      llm,
      { judgment: { llmConfigId: 'judge-cfg' }, timeoutMs: 1000 },
      { now: () => 0, sleep: () => sleep(controller) },
    );
    llm.replies = [providerError(503), chatResult(NONE_JSON)];
    const thrown = await adapter
      .classify(classifyRequest, scope({ signal: controller.signal }))
      .catch((err: unknown) => err);
    expect(thrown).toBeInstanceOf(expected);
    expect(llm.calls).toHaveLength(1);
  });
});

describe('SopLlmAdapter — 호출 기록', () => {
  it('meta 에 프롬프트 · 제공자 · 모델 · 사용량 · 시간 · 끝난 이유를 채운다', async () => {
    const env = setup();
    env.llm.replies = [
      providerError(503),
      chatResult('{"primary":"inq.cancel","others":[]}', {
        model: 'gemma-4-it',
        usage: {
          inputTokens: 100,
          outputTokens: 20,
          totalTokens: 120,
          thinkingTokens: 7,
        },
      }),
    ];
    const response = await env.adapter.classify(classifyRequest, scope());
    expect(response.meta).toEqual({
      promptVersion: 'sop.classify.concept@2',
      promptHash: expect.stringMatching(/^[0-9a-f]{12}$/),
      provider: 'google',
      model: 'gemma-4-it',
      usage: { input: 100, output: 20, thinking: 7 },
      durationMs: expect.any(Number),
      finish: 'stop',
      callIndex: 1,
    });
  });

  it('프롬프트 해시는 지시문 본문의 SHA-256 앞 12자이고 입력과 무관하다', async () => {
    const env = setup();
    env.llm.replies = [chatResult(NONE_JSON), chatResult(NONE_JSON)];
    const first = await env.adapter.classify(classifyRequest, scope());
    const second = await env.adapter.classify(
      { ...classifyRequest, utterance: '다른 말' },
      scope(),
    );
    expect(second.meta.promptHash).toBe(first.meta.promptHash);
    const system = env.llm.calls[0].params.messages[0].content;
    expect(first.meta.promptHash).toBe(
      createHash('sha256').update(system).digest('hex').slice(0, 12),
    );
  });

  it('여러 번 시도한 사용량은 더한다', async () => {
    const env = setup();
    env.llm.replies = [chatResult('bad'), chatResult(NONE_JSON)];
    const response = await env.adapter.classify(classifyRequest, scope());
    expect(response.meta.usage).toEqual({ input: 20, output: 10 });
  });

  it('chat 시도마다 기록을 넘기고 callIndex 는 턴 안의 시도 순번이다', async () => {
    const env = setup();
    env.llm.replies = [
      providerError(503),
      chatResult(NONE_JSON),
      chatResult('답'),
      chatResult(NONE_JSON),
    ];
    const first = await env.adapter.classify(classifyRequest, scope());
    const second = await env.adapter.compose(composeRequest, scope());
    const next = await env.adapter.classify(
      classifyRequest,
      scope({ turnIndex: 2 }),
    );

    expect(first.meta.callIndex).toBe(1);
    expect(second.meta.callIndex).toBe(2);
    expect(next.meta.callIndex).toBe(0);
    expect(
      env.records.map((event) => [event.turnIndex, event.callIndex]),
    ).toEqual([
      [1, 0],
      [1, 1],
      [1, 2],
      [2, 0],
    ]);
    const [failed, ok] = env.records;
    expect(failed.record.requestPayload).toMatchObject({
      model: 'gemma-4',
      responseFormat: 'json',
    });
    expect(failed.record.responsePayload).toEqual({
      error: { kind: 'unavailable', status: 503 },
    });
    expect(ok.record.responsePayload).toMatchObject({ content: NONE_JSON });
    expect(ok.record.durationMs).toEqual(expect.any(Number));
    expect(ok.record.startedAt).toEqual(expect.any(String));
  });

  it('재시도 뒤에도 실패하면 에러의 meta 가 마지막 시도를 가리킨다', async () => {
    const env = setup();
    env.llm.replies = [
      providerError(503),
      providerError(503),
      providerError(503),
    ];
    const thrown = (await env.adapter
      .classify(classifyRequest, scope())
      .catch((err: unknown) => err)) as SopLlmProviderError;
    expect(thrown.meta).toMatchObject({
      promptVersion: 'sop.classify.concept@2',
      provider: 'google',
      callIndex: 2,
    });
  });
});

describe('SopLlmAdapter — 프롬프트', () => {
  async function classifyPromptOf(
    purpose: SopClassifyRequest['purpose'],
    multi: boolean,
  ) {
    const env = setup();
    env.llm.replies = [chatResult(NONE_JSON)];
    const { meta } = await env.adapter.classify(
      { ...classifyRequest, purpose, multi },
      scope(),
    );
    return { system: env.llm.calls[0].params.messages[0].content, meta };
  }

  it('지시문은 영어이고 입력은 원문 그대로 사용자 메시지에 넣는다', async () => {
    const env = setup();
    env.llm.replies = [chatResult(NONE_JSON)];
    await env.adapter.classify(classifyRequest, scope());
    const [system, user] = env.llm.calls[0].params.messages;
    expect(system.role).toBe('system');
    expect(system.content).not.toMatch(/[가-힣]/);
    expect(user.role).toBe('user');
    expect(user.content).toContain('주문 취소해 주세요');
    expect(user.content).toContain('customer: 안녕하세요');
    expect(user.content).toContain('agent: 무엇을 도와드릴까요?');
    expect(user.content).toContain('customer (choice): 결제 전 취소');
    expect(user.content).toContain('- inq.cancel: 주문 취소 — 주문을 취소한다');
    expect(user.content).toContain('- HUMAN: 사람 상담원 연결 (primary only)');
    const lines = user.content.split('\n');
    const noneIndex = lines.findIndex((line) => line.startsWith('- NONE:'));
    expect(lines[noneIndex - 1]).toContain('HUMAN');
  });

  it('실행 귀속 값 같은 스펙 밖 입력은 프롬프트에 넣지 않는다', async () => {
    const env = setup();
    env.llm.replies = [
      chatResult(NONE_JSON),
      chatResult('{"values":{}}'),
      chatResult('{"verdict":"true","reason":"네"}'),
      chatResult('답'),
    ];
    const s = scope();
    await env.adapter.classify(classifyRequest, s);
    await env.adapter.extract(extractRequest, s);
    await env.adapter.judge(judgeRequest, s);
    await env.adapter.compose(composeRequest, s);
    for (const call of env.llm.calls) {
      const text = call.params.messages.map((m) => m.content).join('\n');
      for (const value of ['ws-1', 'wf-1', 'ex-1', 'node-1', 'nx-1']) {
        expect(text).not.toContain(value);
      }
    }
  });

  it('작성은 고객의 마지막 메시지 언어로, 판정할 수 없으면 한국어로 쓰게 한다', async () => {
    const env = setup();
    env.llm.replies = [chatResult('답'), chatResult('답')];
    await env.adapter.compose(composeRequest, scope());
    await env.adapter.compose(
      { ...composeRequest, lastCustomerMessage: null },
      scope(),
    );
    const [withMessage, without] = env.llm.calls.map(
      (call) => call.params.messages,
    );
    expect(withMessage[0].content).toMatch(
      /language of the customer's last message/,
    );
    expect(withMessage[0].content).toMatch(/Korean/);
    expect(withMessage[1].content).toContain('Please cancel my order');
    expect(without[1].content).toContain('(none)');
  });

  it('응답 작성 지시문은 되물을 값을 한 응답에서 모두 묻고 요청 건을 재료 순서로 쓰게 한다', async () => {
    const env = setup();
    env.llm.replies = [chatResult('답'), chatResult('답')];
    const reply = await env.adapter.compose(composeRequest, scope());
    await env.adapter.compose(
      { ...composeRequest, purpose: 'card_summary' },
      scope(),
    );
    const [replySystem, cardSystem] = env.llm.calls.map(
      (call) => call.params.messages[0].content,
    );
    expect(replySystem).toMatch(/several values to ask.*all of them/s);
    expect(replySystem).toMatch(/order the materials list them/);
    expect(cardSystem).not.toMatch(/several values to ask/);
    expect(reply.meta.promptVersion).toBe('sop.compose.reply@6');
  });

  it('응답 작성 지시문은 확인 카드를 기다리는 요청을 아직 접수되지 않은 요청으로 안내하게 한다', async () => {
    const env = setup();
    env.llm.replies = [chatResult('답')];
    await env.adapter.compose(composeRequest, scope());
    const { content } = env.llm.calls[0].params.messages[0];
    expect(content).toMatch(/"awaitingConfirm": true has not been submitted/);
    expect(content).toMatch(/store is checking it/);
  });

  it('응답 작성 지시문은 담당자의 승인을 기다리는 요청을 끝난 일로 쓰지 않고 요청한 시각만 말하게 한다', async () => {
    const env = setup();
    env.llm.replies = [chatResult('답'), chatResult('요약')];
    await env.adapter.compose(composeRequest, scope());
    await env.adapter.compose(
      { ...composeRequest, purpose: 'card_summary' },
      scope(),
    );
    const [reply, card] = env.llm.calls.map(
      (call) => call.params.messages[0].content,
    );
    expect(reply).toMatch(/"awaitingApproval".*staff member.*"requestedAt"/);
    expect(reply).toMatch(/do not say that it was approved.*when the check/);
    expect(card).not.toMatch(/awaitingApproval/);
  });

  it.each([
    ['concept', true, 'sop.classify.concept@2'],
    ['concept', false, 'sop.classify.concept.single@2'],
    ['procedure', false, 'sop.classify.procedure.single@1'],
    ['choice_answer', false, 'sop.classify.choice_answer.single@1'],
    ['need', false, 'sop.classify.need.single@1'],
    ['list_pick', false, 'sop.classify.list_pick.single@2'],
  ] as const)(
    '%s 분류 지시문은 영어이고 목적마다 버전이 있다',
    async (purpose, multi, version) => {
      const { system, meta } = await classifyPromptOf(purpose, multi);
      expect(system).not.toMatch(/[가-힣]/);
      expect(meta.promptVersion).toBe(version);
    },
  );

  it('목록에서 고르기 지시문은 고객이 가리킨 행만 고르게 하고 목록을 보여 줬다고 단정하지 않는다', async () => {
    const { system } = await classifyPromptOf('list_pick', false);
    // 조회한 그 턴에도, 목록을 보여 준 다음 턴에도 같은 지시문을 쓴다.
    expect(system).not.toMatch(/was shown a list/);
    expect(system).toMatch(/may not have seen the list/);
    expect(system).toMatch(/reason for it.*do not point to a row.*NONE/s);
  });

  it('개념 분류 지시문은 문제와 원하는 처리를 요청 하나로 보고 따로 원하는 일만 나누게 한다', async () => {
    const { system } = await classifyPromptOf('concept', true);
    expect(system).toMatch(
      /problem and what the customer wants done about it are one request/,
    );
    expect(system).toMatch(/Different things.*separate requests/s);
    expect(system).toMatch(/only answers a question/);
    const { system: single } = await classifyPromptOf('procedure', false);
    expect(single).not.toMatch(/separate requests|started with/);
  });

  it('개념 분류 지시문의 단일 요청 변형은 되묻는 질문의 답 규칙만 두고 요청 나누기는 두지 않는다', async () => {
    const { system, meta } = await classifyPromptOf('concept', false);
    expect(meta.promptVersion).toBe('sop.classify.concept.single@2');
    expect(system).toMatch(/only answers a question/);
    expect(system).not.toMatch(/separate requests/);
  });

  it('추출 입력은 선택지를 값과 이름으로 적는다', async () => {
    const env = setup();
    env.llm.replies = [chatResult('{"values":{}}')];
    await env.adapter.extract(reasonExtractRequest('변심이에요'), scope());
    expect(env.llm.calls[0].params.messages[1].content).toContain(
      '- 사유: enum (one of: A = 고객 변심, I)',
    );
  });

  it.each([
    ['reply', 'sop.compose.reply@6'],
    ['card_summary', 'sop.compose.card_summary@3'],
    ['need_text', 'sop.compose.need_text@3'],
  ] as const)(
    '%s 작성 지시문은 내부 코드를 쓰지 않게 한다',
    async (purpose, version) => {
      const env = setup();
      env.llm.replies = [chatResult('답')];
      const response = await env.adapter.compose(
        { ...composeRequest, purpose },
        scope(),
      );
      expect(env.llm.calls[0].params.messages[0].content).toMatch(
        /Do not write internal codes/,
      );
      expect(response.meta.promptVersion).toBe(version);
    },
  );

  it('작성 다시 쓰기 이유와 길이 한도를 넣는다', async () => {
    const env = setup();
    env.llm.replies = [chatResult('답')];
    await env.adapter.compose(
      {
        purpose: 'need_text',
        materials: { need: '사유', from: {} },
        history: [],
        lastCustomerMessage: '환불 사유는 단순 변심',
        maxLength: 50,
        rewriteReason: '고객이 말하지 않은 사실을 넣었다',
      },
      scope(),
    );
    const user = env.llm.calls[0].params.messages[1].content;
    expect(user).toContain('50');
    expect(user).toContain('고객이 말하지 않은 사실을 넣었다');
  });

  it('판정 지시문은 이유를 한국어로 쓰게 한다', async () => {
    const env = setup();
    env.llm.replies = [chatResult('{"verdict":"true","reason":"네"}')];
    await env.adapter.judge(judgeRequest, scope());
    const [system, user] = env.llm.calls[0].params.messages;
    expect(system.content).toMatch(/reason.*Korean/s);
    expect(user.content).toContain('국내 주소인가?');
    expect(user.content).toContain('서울시 강남구');
  });
});

describe('SopLlmAdapter — 모델 설정 조회 실패', () => {
  async function failureOf(error: Error) {
    const env = setup();
    env.llm.resolveError = error;
    const thrown = await env.adapter
      .classify(classifyRequest, scope())
      .catch((err: unknown) => err);
    return { env, thrown };
  }

  it('400 · 404 는 auth(상담 설정 문제)로 바꿔 던진다', async () => {
    for (const status of [400, 404]) {
      const { env, thrown } = await failureOf(providerError(status, 'cfg'));
      expect(thrown).toBeInstanceOf(SopLlmProviderError);
      expect(thrown).toMatchObject({ kind: 'auth' });
      expect(env.llm.calls).toHaveLength(0);
    }
  });

  it('400 · 404 가 아닌 4xx, 500, 상태 없는 에러는 원본 그대로 던진다', async () => {
    for (const status of [401, 403, 429, 500]) {
      const error = providerError(status, 'cfg');
      const { env, thrown } = await failureOf(error);
      expect(thrown).toBe(error);
      expect(env.llm.calls).toHaveLength(0);
    }
    const plain = new Error('connection reset');
    expect((await failureOf(plain)).thrown).toBe(plain);
  });
});

describe('REAL_CLOCK', () => {
  afterEach(() => jest.useRealTimers());

  it('now 는 단조 시각을 돌려준다', () => {
    const first = REAL_CLOCK.now();
    expect(REAL_CLOCK.now()).toBeGreaterThanOrEqual(first);
  });

  it('sleep 은 시간이 지나면 해소하고 신호 리스너를 떼어 둔다', async () => {
    jest.useFakeTimers();
    const controller = new AbortController();
    const remove = jest.spyOn(controller.signal, 'removeEventListener');
    let done = false;
    const pending = REAL_CLOCK.sleep(1000, controller.signal).then(() => {
      done = true;
    });
    await jest.advanceTimersByTimeAsync(999);
    expect(done).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await pending;
    expect(done).toBe(true);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('대기 중 신호가 끊기면 reject 하고 타이머를 정리한다', async () => {
    jest.useFakeTimers();
    const controller = new AbortController();
    const pending = REAL_CLOCK.sleep(1000, controller.signal);
    const assertion = expect(pending).rejects.toThrow('aborted');
    controller.abort();
    await assertion;
    expect(jest.getTimerCount()).toBe(0);
  });

  it('이미 끊긴 신호면 타이머 없이 바로 reject 한다', async () => {
    jest.useFakeTimers();
    const controller = new AbortController();
    controller.abort();
    await expect(REAL_CLOCK.sleep(1000, controller.signal)).rejects.toThrow(
      'aborted',
    );
    expect(jest.getTimerCount()).toBe(0);
  });
});
