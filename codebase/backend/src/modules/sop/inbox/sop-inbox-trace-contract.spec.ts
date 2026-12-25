import {
  SOP_TRACE_STRING_LIMIT,
  SopTraceCollector,
  type SopTraceDataMap,
} from '../trace';
import {
  buildInboxHistory,
  type SopInboxHistoryEvent,
} from './sop-inbox-history';
import { readInboxPrincipal, readInboxText } from './sop-inbox-item.query';

/**
 * 보강함은 추적이 저장한 `data` 를 다시 읽는다. runner 가 내는 타입으로 이벤트를 만들고 수집기가 만든 저장 행을 그대로 읽어
 * 두 쪽의 형식이 어긋나지 않는지 본다. SQL 이 읽는 필드 이름은 `sop-inbox-trace-fields.ts` 의 타입이 지킨다.
 */
function store<K extends 'turn_start' | 'reply' | 'turn_end'>(
  events: { type: K; data: SopTraceDataMap[K] }[],
): SopInboxHistoryEvent[] {
  const collector = new SopTraceCollector();
  for (const { type, data } of events) {
    collector.emit({
      type,
      data: data as unknown as Record<string, unknown>,
      executionId: 'exec-1',
      nodeId: 'node-1',
      nodeExecutionId: 'node-exec-1',
      turnIndex: 1,
      caseId: null,
      bookId: 'book-1',
      bookVersion: 1,
      at: '2026-12-01T00:00:00.000Z',
    });
  }
  return collector
    .takeRows({ workspaceId: 'ws-1', workflowId: 'wf-1', sessionId: 's-1' })
    .map(({ turnIndex, data }, index) => ({
      turnIndex,
      type: events[index].type,
      data,
    }));
}

const turnStart = (
  text: string,
  over: Partial<SopTraceDataMap['turn_start']> = {},
) =>
  store([
    {
      type: 'turn_start',
      data: {
        input: { kind: 'message', text },
        identity: null,
        principal: null,
        ...over,
      },
    },
  ])[0].data;

describe('추적 저장 형식', () => {
  it('저장한 턴에서 원문과 고객을 읽는다', () => {
    const data = turnStart('환불하고 싶어요', { principal: 'member-1' });
    expect(readInboxText(data)).toEqual({
      text: '환불하고 싶어요',
      textState: 'full',
    });
    expect(readInboxPrincipal(data)).toEqual({
      principalUserId: 'member-1',
      principalDropped: false,
    });
  });

  it('저장 상한에서 잘린 원문은 cut 으로 읽는다', () => {
    const { text, textState } = readInboxText(
      turnStart('가'.repeat(SOP_TRACE_STRING_LIMIT + 1)),
    );
    expect(textState).toBe('cut');
    expect(text).toContain('가'.repeat(100));
  });

  it('행 크기 상한으로 고객 식별 값이 지워져도 고객은 읽는다', () => {
    // 글자 수 상한보다 짧은 값 여러 개로 행 크기 상한을 넘긴다
    const identity = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`k${i}`, '가'.repeat(1_500)]),
    );
    const kept = turnStart('글', { identity, principal: 'member-1' });
    expect(kept).not.toHaveProperty('identity');
    expect(readInboxPrincipal(kept)).toEqual({
      principalUserId: 'member-1',
      principalDropped: false,
    });
  });

  it('저장한 앞 대화에서 고객 글과 응답을 읽고 에러로 끝난 턴을 뺀다', () => {
    const turnEnd = (reason: string) => ({
      type: 'turn_end' as const,
      data: {
        reason,
        timings: {
          totalMs: 1,
          stages: {},
          llmMs: 0,
          llmCalls: 0,
          toolMs: 0,
          toolCalls: 0,
        },
      },
    });
    const start = (input: SopTraceDataMap['turn_start']['input']) => ({
      type: 'turn_start' as const,
      data: { input, identity: null, principal: null },
    });
    const events = store<'turn_start' | 'reply' | 'turn_end'>([
      start({ kind: 'message', text: '환불하려고요' }),
      { type: 'reply', data: { text: '주문번호를 알려 주세요' } },
      turnEnd('answered'),
      start({ kind: 'message', text: '실패한 턴' }),
      turnEnd('error'),
      start({ kind: 'choice', caseId: 'c1', procedureId: 'refund.request' }),
      turnEnd('answered'),
    ]);
    const history = buildInboxHistory(events, () => '환불 접수', 20);
    expect(history).toHaveLength(3);
    expect(history.slice(0, 2)).toEqual([
      { role: 'customer', text: '환불하려고요' },
      { role: 'agent', text: '주문번호를 알려 주세요' },
    ]);
    expect(history[2].text).toContain('환불 접수');
  });
});
