import { SOP_RELATION_MAX_HOPS_DEFAULT } from '../book';
import {
  resolveSopRunnerLimits,
  SOP_RUNNER_DEFAULT_LIMITS,
} from './sop-runner-limits';

describe('resolveSopRunnerLimits', () => {
  it('턴 맥락에 한도가 없으면 스펙 기본값을 쓴다', () => {
    expect(resolveSopRunnerLimits(undefined)).toEqual({
      maxTransitionsPerTurn: 10,
      maxLlmCallsPerTurn: 30,
      maxReentries: 5,
      maxReasks: 2,
      maxActiveCases: 3,
      maxTurns: 30,
      maxLlmCallsPerSession: null,
      toolTimeoutSec: 30,
      candidateClassifyLimit: 20,
      relationMaxHops: 2,
      historyMessages: 20,
    });
  });

  it('개념 관계 깊이 기본값은 승인 검사와 같은 상수다', () => {
    expect(SOP_RUNNER_DEFAULT_LIMITS.relationMaxHops).toBe(
      SOP_RELATION_MAX_HOPS_DEFAULT,
    );
  });

  it('넘긴 항목만 바꾸고 undefined 는 기본값으로 둔다', () => {
    const limits = resolveSopRunnerLimits({
      maxTurns: 0,
      maxLlmCallsPerSession: 100,
      maxReasks: undefined,
    });
    expect(limits.maxTurns).toBe(0);
    expect(limits.maxLlmCallsPerSession).toBe(100);
    expect(limits.maxReasks).toBe(2);
  });

  it('기본값 객체를 바꾸지 않는다', () => {
    resolveSopRunnerLimits({ maxTurns: 3 });
    expect(SOP_RUNNER_DEFAULT_LIMITS.maxTurns).toBe(30);
  });
});
