import {
  retrySopLlmCall,
  SOP_LLM_MAX_ATTEMPTS,
  type SopLlmAttempt,
  type SopLlmCallAgain,
  sopLlmRetryDelayMs,
  type SopLlmFailure,
} from './sop-llm.retry';

const failure = (
  kind: SopLlmFailure['kind'],
  extra: Partial<SopLlmFailure> = {},
): SopLlmFailure => ({ kind, retryAfterMs: null, ...extra });

describe('sopLlmRetryDelayMs', () => {
  it.each(['quota', 'auth', 'invalid_request'] as const)(
    '%s 는 다시 하지 않는다',
    (kind) => {
      expect(sopLlmRetryDelayMs(failure(kind), 0)).toBeNull();
    },
  );

  it('rate_limit 은 알린 대기 시간이 10초 이하일 때 그만큼 기다려 두 번까지 다시 한다', () => {
    expect(
      sopLlmRetryDelayMs(failure('rate_limit', { retryAfterMs: 10_000 }), 0),
    ).toBe(10_000);
    expect(
      sopLlmRetryDelayMs(failure('rate_limit', { retryAfterMs: 0 }), 0),
    ).toBe(0);
    expect(
      sopLlmRetryDelayMs(failure('rate_limit', { retryAfterMs: 10_001 }), 0),
    ).toBeNull();
    expect(
      sopLlmRetryDelayMs(failure('rate_limit', { retryAfterMs: 10_000 }), 1),
    ).toBe(10_000);
    expect(
      sopLlmRetryDelayMs(failure('rate_limit', { retryAfterMs: 1 }), 2),
    ).toBeNull();
  });

  it('rate_limit 에 알린 대기 시간이 없으면 1초 · 2초로 두 번 다시 한다', () => {
    expect(sopLlmRetryDelayMs(failure('rate_limit'), 0)).toBe(1_000);
    expect(sopLlmRetryDelayMs(failure('rate_limit'), 1)).toBe(2_000);
    expect(sopLlmRetryDelayMs(failure('rate_limit'), 2)).toBeNull();
  });

  it('unavailable 은 1초 · 2초로 두 번 다시 한다', () => {
    expect(sopLlmRetryDelayMs(failure('unavailable'), 0)).toBe(1_000);
    expect(sopLlmRetryDelayMs(failure('unavailable'), 1)).toBe(2_000);
    expect(sopLlmRetryDelayMs(failure('unavailable'), 2)).toBeNull();
  });

  it('timeout 은 곧바로 한 번 다시 한다', () => {
    expect(sopLlmRetryDelayMs(failure('timeout'), 0)).toBe(0);
    expect(sopLlmRetryDelayMs(failure('timeout'), 1)).toBeNull();
  });

  it('empty_reply 는 finishReason 이 length 가 아닐 때 한 번 다시 한다', () => {
    expect(
      sopLlmRetryDelayMs(failure('empty_reply', { finishReason: 'stop' }), 0),
    ).toBe(0);
    expect(
      sopLlmRetryDelayMs(failure('empty_reply', { finishReason: 'stop' }), 1),
    ).toBeNull();
    expect(
      sopLlmRetryDelayMs(failure('empty_reply', { finishReason: 'length' }), 0),
    ).toBeNull();
  });

  it('질문 하나의 시도 상한은 처음 한 번과 unavailable 재시도 두 번이다', () => {
    expect(SOP_LLM_MAX_ATTEMPTS).toBe(3);
  });
});

describe('retrySopLlmCall', () => {
  /** 한 일을 차례로 적는다. `stop` 은 준 횟수만큼 부르고 나면 멈춘다. */
  function run(
    outcomes: (SopLlmAttempt<string> | SopLlmCallAgain)[],
    maxCalls = Infinity,
  ) {
    const log: string[] = [];
    let calls = 0;
    const done = retrySopLlmCall<string>({
      attempt: () => {
        log.push('attempt');
        return Promise.resolve(outcomes[calls++]);
      },
      throwIfAborted: () => void log.push('signal'),
      sleep: (ms) => {
        log.push(`sleep ${ms}`);
        return Promise.resolve();
      },
      stop: () => {
        log.push('stop');
        return calls < maxCalls ? null : 'stopped';
      },
    });
    return { done, log };
  }

  it('시도마다 멈출지, 취소됐는지 차례로 본 다음 부른다', async () => {
    const { done, log } = run([
      { failure: failure('unavailable') },
      { result: '답' },
    ]);

    await expect(done).resolves.toEqual({ result: '답' });
    const once = ['stop', 'signal', 'attempt'];
    expect(log).toEqual([...once, 'sleep 1000', ...once]);
  });

  it('다시 하지 않을 실패는 던지지 않고 그대로 돌려준다', async () => {
    const last = { failure: failure('auth') };
    const { done, log } = run([{ failure: failure('timeout') }, last]);

    await expect(done).resolves.toBe(last);
    expect(log.filter((step) => step === 'attempt')).toHaveLength(2);
  });

  it('알린 대기와 지수 대기가 섞여도 세 번까지만 부른다', async () => {
    const last = { failure: failure('unavailable') };
    const { done, log } = run([
      { failure: failure('rate_limit', { retryAfterMs: 4_000 }) },
      { failure: failure('rate_limit') },
      last,
    ]);

    await expect(done).resolves.toBe(last);
    expect(log.filter((step) => step.startsWith('sleep'))).toEqual([
      'sleep 4000',
      'sleep 2000',
    ]);
    expect(log.filter((step) => step === 'attempt')).toHaveLength(3);
  });

  it('되부르기는 횟수에 넣지 않고 멈출지, 취소됐는지 다시 본 다음 부른다', async () => {
    const unavailable = { failure: failure('unavailable') };
    const { done, log } = run([
      { again: true },
      unavailable,
      unavailable,
      { result: '답' },
    ]);

    await expect(done).resolves.toEqual({ result: '답' });
    const once = ['stop', 'signal', 'attempt'];
    expect(log).toEqual([
      ...once,
      ...once,
      'sleep 1000',
      ...once,
      'sleep 2000',
      ...once,
    ]);
  });

  it('되부르기 전에 상한에 닿았으면 부르지 않고 끝낸다', async () => {
    const { done, log } = run([{ again: true }], 1);

    await expect(done).resolves.toEqual({ result: 'stopped' });
    expect(log).toEqual(['stop', 'signal', 'attempt', 'stop']);
  });

  it('더 부를 수 없으면 취소를 보지 않고 받은 결과로 끝낸다', async () => {
    const { done, log } = run([{ failure: failure('timeout') }], 1);

    await expect(done).resolves.toEqual({ result: 'stopped' });
    expect(log).toEqual(['stop', 'signal', 'attempt', 'stop']);
  });
});
