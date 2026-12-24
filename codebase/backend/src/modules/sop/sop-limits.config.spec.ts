import { withEnv } from '../../shared/testing/env';
import { SOP_RUNNER_DEFAULT_LIMITS } from './runner';
import { sopRelationMaxHops, sopServerLimits } from './sop-limits.config';

/** 환경 변수 이름, 한도 이름, 기본값. 스펙 「한도」 표를 옮겨 적은 것이라 구현의 표를 가져다 쓰지 않는다. */
const SERVER_LIMITS = [
  ['SOP_MAX_LLM_CALLS_PER_TURN', 'maxLlmCallsPerTurn', 30],
  ['SOP_MAX_LLM_CALLS_PER_SESSION', 'maxLlmCallsPerSession', null],
  ['SOP_MAX_REENTRIES', 'maxReentries', 5],
  ['SOP_MAX_REASKS', 'maxReasks', 2],
  ['SOP_MAX_ACTIVE_CASES', 'maxActiveCases', 3],
  ['SOP_CANDIDATE_CLASSIFY_LIMIT', 'candidateClassifyLimit', 20],
  ['SOP_RELATION_MAX_HOPS', 'relationMaxHops', 2],
  ['SOP_HISTORY_MESSAGES', 'historyMessages', 20],
] as const;

const DEFAULTS = Object.fromEntries(
  SERVER_LIMITS.map(([, limit, fallback]) => [limit, fallback]),
);

describe('sopServerLimits', () => {
  it('환경 변수가 없으면 스펙 기본값 여덟 개를 돌려준다', () => {
    expect(sopServerLimits({})).toEqual(DEFAULTS);
  });

  it('기본값은 runner 기본값과 같다', () => {
    expect(SOP_RUNNER_DEFAULT_LIMITS).toMatchObject(sopServerLimits({}));
  });

  it('노드 설정으로 정하는 한도는 돌려주지 않는다', () => {
    const limits = sopServerLimits({});
    expect(limits).not.toHaveProperty('maxTransitionsPerTurn');
    expect(limits).not.toHaveProperty('maxTurns');
    expect(limits).not.toHaveProperty('toolTimeoutSec');
  });

  it.each(SERVER_LIMITS)('%s 는 %s 하나만 바꾼다', (name, limit) => {
    expect(sopServerLimits({ [name]: '7' })).toEqual({
      ...DEFAULTS,
      [limit]: 7,
    });
  });

  it.each(SERVER_LIMITS)('%s 는 앞뒤 공백을 뗀 1 을 받는다', (name, limit) => {
    expect(sopServerLimits({ [name]: ' 1 ' })[limit]).toBe(1);
  });

  it('재진입 수만 0 을 받는다', () => {
    const acceptsZero = SERVER_LIMITS.filter(
      ([name, limit]) => sopServerLimits({ [name]: '0' })[limit] === 0,
    ).map(([name]) => name);
    expect(acceptsZero).toEqual(['SOP_MAX_REENTRIES']);
  });

  it.each(SERVER_LIMITS.filter(([name]) => name !== 'SOP_MAX_REENTRIES'))(
    '%s 가 0 이면 기본값을 쓴다',
    (name) => {
      expect(sopServerLimits({ [name]: '0' })).toEqual(DEFAULTS);
    },
  );

  it.each(
    SERVER_LIMITS.flatMap(([name]) =>
      ['', '  ', '-1', '1.5', 'abc', '5개', 'Infinity', '9007199254740992'].map(
        (raw) => [name, raw] as const,
      ),
    ),
  )('%s 가 「%s」 면 기본값을 쓴다', (name, raw) => {
    expect(sopServerLimits({ [name]: raw })).toEqual(DEFAULTS);
  });

  it('부를 때마다 process.env 를 다시 읽는다', () => {
    withEnv({ SOP_MAX_REASKS: '4' }, () => {
      expect(sopServerLimits().maxReasks).toBe(4);
    });
    withEnv({ SOP_MAX_REASKS: undefined }, () => {
      expect(sopServerLimits().maxReasks).toBe(2);
    });
  });
});

describe('sopRelationMaxHops', () => {
  it.each([undefined, '1', '3', '0', 'abc'])(
    'SOP_RELATION_MAX_HOPS 가 %s 일 때 runner 한도와 같은 값이다',
    (raw) => {
      const env = { SOP_RELATION_MAX_HOPS: raw };
      expect(sopRelationMaxHops(env)).toBe(
        sopServerLimits(env).relationMaxHops,
      );
    },
  );

  it('값이 있으면 그 값을, 없으면 2 를 돌려준다', () => {
    expect(sopRelationMaxHops({ SOP_RELATION_MAX_HOPS: '3' })).toBe(3);
    expect(sopRelationMaxHops({})).toBe(2);
  });
});
