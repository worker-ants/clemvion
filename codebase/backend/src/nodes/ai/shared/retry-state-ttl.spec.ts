import {
  resolveRetryStateTtlMinutes,
  retryStateExpiresAt,
} from './retry-state-ttl';

describe('retry-state-ttl', () => {
  const ENV = 'AI_RETRY_STATE_TTL_MINUTES';
  const original = process.env[ENV];

  afterEach(() => {
    if (original === undefined) delete process.env[ENV];
    else process.env[ENV] = original;
  });

  describe('resolveRetryStateTtlMinutes', () => {
    it.each([
      ['미설정', undefined, 60],
      ['빈 문자열', '', 60],
      ['숫자가 아닌 값', 'abc', 60],
      ['0', '0', 60],
      ['음수', '-5', 60],
      ['Infinity', 'Infinity', 60],
      ['NaN', 'NaN', 60],
      ['양수', '15', 15],
      ['소수', '0.5', 0.5],
    ])('%s 이면 %s 분 대신 %p 분을 쓴다', (_label, raw, expected) => {
      if (raw === undefined) delete process.env[ENV];
      else process.env[ENV] = raw;
      expect(resolveRetryStateTtlMinutes()).toBe(expected);
    });
  });

  describe('retryStateExpiresAt', () => {
    it('기준 시각에서 TTL 분 뒤의 ISO 시각을 낸다', () => {
      process.env[ENV] = '30';
      const now = Date.UTC(2026, 11, 11, 0, 0, 0);
      expect(retryStateExpiresAt(now)).toBe('2026-12-11T00:30:00.000Z');
    });

    it('기본값은 60분이다', () => {
      delete process.env[ENV];
      const now = Date.UTC(2026, 11, 11, 0, 0, 0);
      expect(retryStateExpiresAt(now)).toBe('2026-12-11T01:00:00.000Z');
    });
  });
});
