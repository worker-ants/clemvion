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
import { sopErrorRetryable, sopLlmTurnError } from './sop-agent-errors';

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

  it('분류와 코드가 어긋나면 재시도할 수 없다', () => {
    expect(
      sopErrorRetryable('SOP_TURN_FAILED', { llmErrorClass: 'rate_limit' }),
    ).toBe(false);
  });
});
