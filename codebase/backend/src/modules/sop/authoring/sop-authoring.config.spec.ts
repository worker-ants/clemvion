import {
  SOP_AUTHORING_DEFAULT_LIMITS,
  sopAuthoringLimits,
} from './sop-authoring.config';

describe('sopAuthoringLimits', () => {
  it('환경 변수가 없으면 기본값을 쓴다', () => {
    expect(sopAuthoringLimits({})).toEqual({
      sourceChars: 30_000,
      items: 40,
      llmCalls: 60,
      timeoutMs: 600_000,
    });
  });

  it('1 이상의 정수면 그 값을 쓴다', () => {
    expect(
      sopAuthoringLimits({
        SOP_AUTHORING_MAX_SOURCE_CHARS: '50000',
        SOP_AUTHORING_MAX_ITEMS: ' 1 ',
        SOP_AUTHORING_MAX_LLM_CALLS: '120',
        SOP_AUTHORING_TIMEOUT_MS: '60000',
      }),
    ).toEqual({
      sourceChars: 50_000,
      items: 1,
      llmCalls: 120,
      timeoutMs: 60_000,
    });
  });

  it.each(['', '  ', '0', '-1', '1.5', '많이', 'Infinity', '1e400'])(
    '받지 않는 값 %j 이면 기본값을 쓴다',
    (raw) => {
      expect(
        sopAuthoringLimits({
          SOP_AUTHORING_MAX_SOURCE_CHARS: raw,
          SOP_AUTHORING_MAX_ITEMS: raw,
          SOP_AUTHORING_MAX_LLM_CALLS: raw,
          SOP_AUTHORING_TIMEOUT_MS: raw,
        }),
      ).toEqual(SOP_AUTHORING_DEFAULT_LIMITS);
    },
  );
});
