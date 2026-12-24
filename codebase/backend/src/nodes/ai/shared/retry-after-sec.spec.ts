import {
  retryAfterSecOf,
  retryAfterSecWithinRetryState,
} from './retry-after-sec';

const TTL = 'AI_RETRY_STATE_TTL_MINUTES';

const NOT_CARRIED: Array<[string, number | null | undefined]> = [
  ['알린 값 없음(undefined)', undefined],
  ['알린 값 없음(null)', null],
  ['0', 0],
  ['음수', -1],
  ['무한대', Number.POSITIVE_INFINITY],
  ['NaN', Number.NaN],
];

describe('retryAfterSec 규칙', () => {
  const before = process.env[TTL];

  beforeEach(() => {
    delete process.env[TTL];
  });

  afterEach(() => {
    if (before === undefined) delete process.env[TTL];
    else process.env[TTL] = before;
  });

  describe.each([
    ['retryAfterSecOf', retryAfterSecOf],
    ['retryAfterSecWithinRetryState', retryAfterSecWithinRetryState],
  ])('%s', (_name, toSec) => {
    it.each([
      [1, 1],
      [1_000, 1],
      [1_001, 2],
      [45_000, 45],
      [3_599_000, 3_599],
    ])('대기 %s ms 는 초로 올려 %s 로 싣는다', (ms, sec) => {
      expect(toSec(ms)).toBe(sec);
    });

    it.each(NOT_CARRIED)('%s 이면 싣지 않는다', (_label, ms) => {
      expect(toSec(ms)).toBeUndefined();
    });
  });

  describe('만료 시한 경계', () => {
    it.each([
      [3_599_001, 3_600],
      [3_600_000, 3_600],
      [86_400_000, 86_400],
    ])('retryAfterSecOf 는 %s ms 도 %s 로 싣는다', (ms, sec) => {
      expect(retryAfterSecOf(ms)).toBe(sec);
    });

    it.each([3_599_001, 3_600_000, 86_400_000])(
      'retryAfterSecWithinRetryState 는 %s ms 를 싣지 않는다',
      (ms) => {
        expect(retryAfterSecWithinRetryState(ms)).toBeUndefined();
      },
    );

    it('만료 시한은 AI_RETRY_STATE_TTL_MINUTES 를 따른다', () => {
      process.env[TTL] = '2';
      expect(retryAfterSecWithinRetryState(119_000)).toBe(119);
      expect(retryAfterSecWithinRetryState(120_000)).toBeUndefined();
      expect(retryAfterSecOf(120_000)).toBe(120);
    });
  });
});
