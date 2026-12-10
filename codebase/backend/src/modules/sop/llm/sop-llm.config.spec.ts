import {
  SOP_LLM_CALL_TIMEOUT_MS_DEFAULT,
  sopLlmCallTimeoutMs,
} from './sop-llm.config';

describe('sopLlmCallTimeoutMs', () => {
  it('값이 없으면 기본 60초다', () => {
    expect(SOP_LLM_CALL_TIMEOUT_MS_DEFAULT).toBe(60_000);
    expect(sopLlmCallTimeoutMs({})).toBe(60_000);
    expect(sopLlmCallTimeoutMs({ SOP_LLM_CALL_TIMEOUT_MS: '  ' })).toBe(60_000);
  });

  it('양의 정수면 그 값을 쓴다', () => {
    expect(sopLlmCallTimeoutMs({ SOP_LLM_CALL_TIMEOUT_MS: '15000' })).toBe(
      15_000,
    );
  });

  it.each(['0', '-1', 'abc', '1.5', 'Infinity'])(
    '%s 처럼 양의 정수가 아니면 기본값을 쓴다',
    (raw) => {
      expect(sopLlmCallTimeoutMs({ SOP_LLM_CALL_TIMEOUT_MS: raw })).toBe(
        60_000,
      );
    },
  );
});
