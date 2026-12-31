import type { TurnDebugEntry } from './llm-call-record';
import {
  appendTurnDebug,
  PAST_TURN_DEBUG_MAX_CHARS,
  readTurnDebugHistory,
  TURN_DEBUG_HISTORY_LIMIT,
} from './turn-debug-history';

/** 요청과 응답의 크기를 정한 한 턴. 호출마다 `requestPayload` 를 둔다. */
const turn = (
  turnIndex: number,
  { calls = 1, request = 10, response = 10 } = {},
): TurnDebugEntry => ({
  turnIndex,
  llmCalls: Array.from({ length: calls }, () => ({
    requestPayload: { text: 'q'.repeat(request) },
    responsePayload: { text: 'a'.repeat(response) },
    durationMs: 1,
  })),
  totalDurationMs: 1,
});
const turns = (count: number, size = {}) =>
  Array.from({ length: count }, (_, i) => turn(i + 1, size));
const indexes = (history: TurnDebugEntry[]) => history.map((e) => e.turnIndex);
const requestCount = (entry: TurnDebugEntry) =>
  (entry.llmCalls ?? []).filter((call) => call.requestPayload !== undefined)
    .length;

describe('appendTurnDebug', () => {
  it('한도 안이면 앞 턴의 기록을 그대로 두고 방금 끝난 턴을 더한다', () => {
    const history = turns(3);
    expect(appendTurnDebug(history, turn(4))).toEqual([...history, turn(4)]);
  });

  it('최근 50 턴만 남긴다', () => {
    const kept = appendTurnDebug(
      turns(TURN_DEBUG_HISTORY_LIMIT),
      turn(TURN_DEBUG_HISTORY_LIMIT + 1),
    );
    expect(kept).toHaveLength(50);
    expect(kept[0].turnIndex).toBe(2);
    expect(kept.at(-1)!.turnIndex).toBe(51);
  });

  it('앞 턴의 기록이 크기 한도를 넘으면 오래된 호출의 요청 본문부터 뺀다', () => {
    // 앞 세 턴의 합이 약 30만 자다. 첫 호출의 요청 5만 자를 빼면 한도 안에 든다.
    const history = turns(3, { calls: 2, request: 50_000 });
    const kept = appendTurnDebug(history, turn(4));

    expect(indexes(kept)).toEqual([1, 2, 3, 4]);
    expect(kept.map(requestCount)).toEqual([1, 2, 2, 1]);
    expect(kept[0].llmCalls![0].responsePayload).toEqual(
      history[0].llmCalls![0].responsePayload,
    );
    expect(JSON.stringify(kept.slice(0, -1)).length).toBeLessThanOrEqual(
      PAST_TURN_DEBUG_MAX_CHARS,
    );
  });

  it.each([
    ['같으면 그대로 둔다', 0, 1],
    ['한 글자라도 넘으면 요청 본문을 뺀다', 1, 0],
  ])('앞 턴의 기록이 크기 한도와 %s', (_label, over, requests) => {
    const base = JSON.stringify([turn(1, { request: 0 })]).length;
    const past = turn(1, {
      request: PAST_TURN_DEBUG_MAX_CHARS - base + over,
    });
    expect(JSON.stringify([past])).toHaveLength(
      PAST_TURN_DEBUG_MAX_CHARS + over,
    );
    const kept = appendTurnDebug([past], turn(2));
    expect(indexes(kept)).toEqual([1, 2]);
    expect(requestCount(kept[0])).toBe(requests);
  });

  it('요청 본문을 모두 빼도 넘으면 오래된 턴부터 지운다', () => {
    const history = turns(4, { request: 10, response: 100_000 });
    const kept = appendTurnDebug(history, turn(5));
    expect(indexes(kept)).toEqual([3, 4, 5]);
    expect(kept.map(requestCount)).toEqual([0, 0, 1]);
  });

  it('방금 끝난 턴은 한도보다 커도 그대로 둔다', () => {
    const current = turn(2, { request: PAST_TURN_DEBUG_MAX_CHARS * 2 });
    const kept = appendTurnDebug(turns(1), current);
    expect(kept).toEqual([turn(1), current]);
  });

  it('LLM 호출이 없는 기록이 섞여 있어도 줄인다', () => {
    const history = [
      { turnIndex: 1, note: 'x'.repeat(300_000) } as TurnDebugEntry,
      turn(2),
    ];
    expect(indexes(appendTurnDebug(history, turn(3)))).toEqual([2, 3]);
  });

  it('받은 기록을 바꾸지 않는다', () => {
    const history = turns(3, { calls: 2, request: 100_000 });
    const before = JSON.stringify(history);
    appendTurnDebug(history, turn(4));
    expect(JSON.stringify(history)).toBe(before);
  });
});

describe('readTurnDebugHistory', () => {
  it('저장된 출력에서 완료한 턴까지의 기록을 읽는다', () => {
    const outputData = { meta: { turnDebug: turns(3) } };
    expect(indexes(readTurnDebugHistory(outputData, 2))).toEqual([1, 2]);
  });

  it('모양이 다른 항목은 버린다', () => {
    const badCalls = { turnIndex: 1, llmCalls: 'x' };
    const outputData = {
      meta: {
        turnDebug: [null, 'x', { turnIndex: '1' }, {}, badCalls, turn(1)],
      },
    };
    expect(readTurnDebugHistory(outputData, 5)).toEqual([turn(1)]);
  });

  it.each([
    ['출력이 없다', undefined],
    ['출력이 null 이다', null],
    ['meta 가 없다', {}],
    ['meta 가 null 이다', { meta: null }],
    ['turnDebug 가 배열이 아니다', { meta: { turnDebug: {} } }],
  ])('%s: 빈 기록으로 시작한다', (_name, outputData) => {
    expect(readTurnDebugHistory(outputData, 5)).toEqual([]);
  });
});
