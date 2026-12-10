import {
  SOP_LLM_MAX_ATTEMPTS,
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

  it('rate_limit 은 알린 대기 시간이 10초 이하일 때 한 번만 그만큼 기다린다', () => {
    expect(
      sopLlmRetryDelayMs(failure('rate_limit', { retryAfterMs: 10_000 }), 0),
    ).toBe(10_000);
    expect(
      sopLlmRetryDelayMs(failure('rate_limit', { retryAfterMs: 0 }), 0),
    ).toBe(0);
    expect(
      sopLlmRetryDelayMs(failure('rate_limit', { retryAfterMs: 10_001 }), 0),
    ).toBeNull();
    expect(sopLlmRetryDelayMs(failure('rate_limit'), 0)).toBeNull();
    expect(
      sopLlmRetryDelayMs(failure('rate_limit', { retryAfterMs: 1 }), 1),
    ).toBeNull();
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
