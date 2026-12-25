import {
  SOP_RUNNER_STATE_VERSION,
  createInitialSopRunnerState,
} from '../../../modules/sop/runner';
import {
  SOP_CHECKPOINT_KEYS,
  SOP_TURN_DEBUG_HISTORY_LIMIT,
  pickSopCheckpointFields,
  readSopCheckpoint,
} from './sop-agent-checkpoint';
import {
  sopErrorBlock,
  sopErrorRetryable,
  sopLlmTurnError,
} from './sop-agent-errors';

// 근거: [SOP 노드 「재개 체크포인트」 · 「에러 코드」](CLE-NODE-SOP-EXEC)
describe('SOP 체크포인트 필드', () => {
  const resume = (): Record<string, unknown> => ({
    sopStateVersion: SOP_RUNNER_STATE_VERSION,
    state: createInitialSopRunnerState(),
    sessionId: 'sess-1',
    tokens: { input: 3, output: 2, total: 5, thinking: 1 },
    turnDebugHistory: [{ turnIndex: 1, totalDurationMs: 10 }],
  });

  it('체크포인트로 옮길 SOP 필드만 고르고 메모리 전용 필드는 뺀다', () => {
    const picked = pickSopCheckpointFields({
      ...resume(),
      principal: { userId: 'm' },
      sopNodeConfig: { procedureBookId: 'b' },
      messages: [],
    });
    expect(Object.keys(picked).sort()).toEqual([...SOP_CHECKPOINT_KEYS].sort());
  });

  it('없는 키는 싣지 않는다', () => {
    expect(pickSopCheckpointFields({ sessionId: 's' })).toEqual({
      sessionId: 's',
    });
  });

  it('이어받은 메시지의 두 필드는 있을 때만 싣고 읽는다', () => {
    const carried = {
      carriedOver: true,
      carriedMessage: { seq: 3, text: '문의' },
    };
    expect(pickSopCheckpointFields({ ...resume(), ...carried })).toEqual({
      ...resume(),
      ...carried,
    });
    expect(readSopCheckpoint({ ...resume(), ...carried })).toMatchObject(
      carried,
    );
  });

  it.each([
    { carriedOver: 'true', carriedMessage: { seq: 'x', text: '문의' } },
    { carriedOver: false, carriedMessage: null },
  ])('이어받은 메시지의 모양이 맞지 않으면 없는 것으로 읽는다: %j', (bad) => {
    const read = readSopCheckpoint({ ...resume(), ...bad });
    expect(read).not.toBeNull();
    expect(read).not.toHaveProperty('carriedOver');
    expect(read).not.toHaveProperty('carriedMessage');
  });

  it('형식이 맞으면 읽는다', () => {
    expect(readSopCheckpoint(resume())).toEqual({
      state: createInitialSopRunnerState(),
      sessionId: 'sess-1',
      tokens: { input: 3, output: 2, total: 5, thinking: 1 },
      turnDebugHistory: [{ turnIndex: 1, totalDurationMs: 10 }],
    });
  });

  it.each([
    ['형식 버전이 다름', { sopStateVersion: SOP_RUNNER_STATE_VERSION + 1 }],
    ['형식 버전이 없음', { sopStateVersion: undefined }],
    ['상태를 읽을 수 없음', { state: { cases: 'x' } }],
    ['대화 ID 가 빔', { sessionId: '' }],
  ])('읽을 수 없으면 null 이다: %s', (_name, patch) => {
    expect(readSopCheckpoint({ ...resume(), ...patch })).toBeNull();
  });

  it('토큰이 깨졌으면 0 으로 읽고 턴 디버그는 마지막 50개만 남긴다', () => {
    const history = Array.from(
      { length: SOP_TURN_DEBUG_HISTORY_LIMIT + 5 },
      (_, i) => ({ turnIndex: i + 1 }),
    );
    const read = readSopCheckpoint({
      ...resume(),
      tokens: { input: -1, output: 'x', total: Number.NaN },
      turnDebugHistory: history,
    });
    expect(read?.tokens).toEqual({
      input: 0,
      output: 0,
      total: 0,
      thinking: 0,
    });
    expect(read?.turnDebugHistory).toHaveLength(SOP_TURN_DEBUG_HISTORY_LIMIT);
    expect(read?.turnDebugHistory[0]).toEqual({ turnIndex: 6 });
  });
});

describe('SOP 에러 재시도 가능 여부', () => {
  it.each([
    ['rate_limit', 'LLM_RATE_LIMIT', true],
    ['unavailable', 'LLM_CALL_FAILED', true],
    ['timeout', 'LLM_CALL_FAILED', true],
    ['empty_reply', 'LLM_RESPONSE_INVALID', false],
    ['quota', 'LLM_CALL_FAILED', false],
    ['auth', 'LLM_CALL_FAILED', false],
    ['invalid_request', 'LLM_CALL_FAILED', false],
  ] as const)('LLM 분류 %s → %s (retryable %s)', (kind, code, retryable) => {
    const err = sopLlmTurnError(kind);
    expect(err.code).toBe(code);
    expect(err.details).toEqual({ llmErrorClass: kind });
    expect(sopErrorRetryable(err.code, err.details)).toBe(retryable);
  });

  it.each([
    'SOP_BOOK_NOT_FOUND',
    'SOP_BOOK_NOT_APPROVED',
    'SOP_CONNECTION_MISSING',
    'SOP_TURN_FAILED',
  ])('%s 는 재시도할 수 없다', (code) => {
    expect(sopErrorRetryable(code, {})).toBe(false);
  });

  describe('sopErrorBlock 의 retryAfterSec', () => {
    it('재시도할 수 없는 코드면 details 의 retryAfterSec 을 뺀다', () => {
      const block = sopErrorBlock('SOP_TURN_FAILED', 'm', {
        llmErrorClass: 'rate_limit',
        retryAfterSec: 30,
      });
      expect(block.details).toEqual({
        llmErrorClass: 'rate_limit',
        retryable: false,
      });
    });

    it('재시도할 수 있으면 retryAfterSec 을 유지한다', () => {
      const block = sopErrorBlock('LLM_RATE_LIMIT', 'm', {
        llmErrorClass: 'rate_limit',
        retryAfterSec: 30,
      });
      expect(block.details).toEqual({
        llmErrorClass: 'rate_limit',
        retryAfterSec: 30,
        retryable: true,
      });
    });
  });

  describe('retryAfterSec', () => {
    const TTL = 'AI_RETRY_STATE_TTL_MINUTES';
    const before = process.env[TTL];

    beforeEach(() => {
      delete process.env[TTL];
    });

    afterEach(() => {
      if (before === undefined) delete process.env[TTL];
      else process.env[TTL] = before;
    });

    const retryAfterSecOf = (ms: number | undefined) =>
      sopLlmTurnError('rate_limit', ms).details.retryAfterSec;

    it.each([
      [1, 1],
      [1_000, 1],
      [1_001, 2],
      [45_000, 45],
      [3_599_000, 3_599],
    ])('대기 %s ms 는 초로 올려 %s 로 싣는다', (ms, sec) => {
      expect(retryAfterSecOf(ms)).toBe(sec);
    });

    it.each([
      ['알린 값 없음', undefined],
      ['0', 0],
      ['음수', -1],
      ['무한대', Number.POSITIVE_INFINITY],
      ['NaN', Number.NaN],
      ['올림하면 만료 시한', 3_599_001],
      ['만료 시한과 같음', 3_600_000],
      ['만료 시한보다 김', 86_400_000],
    ])('%s 이면 싣지 않는다', (_label, ms) => {
      expect(sopLlmTurnError('rate_limit', ms).details).toEqual({
        llmErrorClass: 'rate_limit',
      });
    });

    it('만료 시한은 AI_RETRY_STATE_TTL_MINUTES 를 따른다', () => {
      process.env[TTL] = '2';
      expect(retryAfterSecOf(119_000)).toBe(119);
      expect(retryAfterSecOf(120_000)).toBeUndefined();
    });
  });

  it('분류와 코드가 어긋나면 재시도할 수 없다', () => {
    expect(
      sopErrorRetryable('SOP_TURN_FAILED', { llmErrorClass: 'rate_limit' }),
    ).toBe(false);
  });
});
