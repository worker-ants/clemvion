import {
  buildSopMetricsReport,
  SOP_METRICS_EVENT_TYPES,
  SOP_METRICS_SESSION_CHUNK,
  type SopMetricsDb,
} from './sop-metrics-report';
import { dropFields } from './__test-utils__/sop-violation-events';
import type { SopMetricsEventRow } from './sop-product-metrics';

const WS = '11111111-2222-4333-8444-555555555555';
const ARGS = {
  workspaceId: WS,
  from: new Date('2026-12-01T00:00:00Z'),
  to: new Date('2026-12-02T00:00:00Z'),
  bookId: null,
};
const NOW = () => new Date('2026-12-17T00:00:00Z');

function row(
  sessionId: string,
  id: number,
  type: string,
  data: Record<string, unknown>,
): SopMetricsEventRow {
  return {
    id: String(id),
    executionId: `exec-${sessionId}`,
    nodeExecutionId: `ne-${sessionId}`,
    sessionId,
    turnIndex: 1,
    caseId: 'c1',
    bookId: 'book-1',
    type,
    at: new Date('2026-12-01T10:00:00Z'),
    data,
  };
}

/** SQL 을 보고 고른 결과를 돌려주는 가짜 DB. 받은 호출을 남긴다. */
function fakeDb(
  sessions: string[],
  events: SopMetricsEventRow[],
  usage: Record<
    string,
    { calls: number; nullCostRows: number; costUsd: string }
  >,
) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const db: SopMetricsDb = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('SELECT DISTINCT e.session_id')) {
        return sessions.map((sessionId) => ({ sessionId }));
      }
      if (
        sql.includes('FROM sop_trace_event e') &&
        sql.includes('ANY($2::uuid[])')
      ) {
        const chunk = params[1] as string[];
        return events
          .filter((e) => chunk.includes(e.sessionId))
          .sort(
            (a, b) =>
              a.sessionId.localeCompare(b.sessionId) ||
              Number(a.id) - Number(b.id),
          );
      }
      if (sql.includes('FROM llm_usage_log')) {
        const ids = params[1] as string[];
        return ids
          .filter((id) => usage[id])
          .map((nodeExecutionId) => ({
            nodeExecutionId,
            ...usage[nodeExecutionId],
          }));
      }
      throw new Error(`예상하지 않은 SQL: ${sql}`);
    }) as unknown as SopMetricsDb['query'],
  };
  return { db, calls };
}

describe('buildSopMetricsReport', () => {
  it('범위 · 지표 버전 · 뺀 실행을 싣고 대화를 묶어 지표를 낸다', async () => {
    const { db, calls } = fakeDb(
      ['s1', 's2'],
      [
        row('s1', 1, 'turn_start', {
          input: { kind: 'message', text: '취소' },
          identity: null,
          principal: null,
        }),
        row('s1', 2, 'tool_call', {
          contractId: 'order.cancel',
          effect: 'update',
          args: {},
          ok: true,
          durationMs: 50,
          dryRun: false,
          replayed: false,
        }),
        row('s1', 3, 'node_end', { port: 'completed', cases: [], turns: 1 }),
        row('s2', 4, 'turn_start', {
          input: { kind: 'message', text: '조회' },
          identity: null,
          principal: null,
        }),
        row('s2', 5, 'node_end', {
          port: 'handoff',
          handoffReason: 'customer_request',
          cases: [],
          turns: 1,
        }),
      ],
      {
        'ne-s1': { calls: 2, nullCostRows: 0, costUsd: '0.004000' },
        'ne-s2': { calls: 1, nullCostRows: 1, costUsd: '0' },
      },
    );

    const report = await buildSopMetricsReport(db, ARGS, NOW);

    expect(report.scope).toEqual({
      workspaceId: WS,
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-02T00:00:00.000Z',
      bookId: null,
    });
    expect(report.excludes).toEqual(['dry_run']);
    expect(report.generatedAt).toBe('2026-12-17T00:00:00.000Z');
    expect(report.metricsVersion).toBe(3);
    // 승인을 읽지 않으면 결정 턴의 실행이 모두 확인 없는 상태 변경이 된다.
    expect(SOP_METRICS_EVENT_TYPES).toContain('approval');
    expect(report.counts.conversations).toBe(2);
    expect(report.metrics.autoCompletion).toEqual({
      completed: 1,
      ended: 2,
      rate: 0.5,
    });
    expect(report.metrics.costPerConversation).toEqual({
      conversations: 2,
      totalUsd: 0.004,
      averageUsd: 0.002,
      llmCalls: 3,
      nullCostRows: 1,
    });
    expect(report.violations.counts.unconfirmed_state_change).toBe(1);
    expect(report.undecidedViolations.items).toEqual([]);
    expect(report.droppedFieldExclusions.procedureCompliance).toBe(0);

    // 대화 선택: 워크스페이스 · 기간 · 절차집을 넘기고 dry-run 을 조인해 뺀다
    expect(calls[0].params).toEqual([WS, ARGS.from, ARGS.to, null]);
    expect(calls[0].sql).toContain('x.dry_run = false');
    // 이벤트 읽기: 지표가 쓰는 종류만 읽고 dry-run 을 다시 거른다
    expect(calls[1].params).toEqual([
      WS,
      ['s1', 's2'],
      [...SOP_METRICS_EVENT_TYPES],
    ]);
    expect(calls[1].sql).toContain('x.dry_run = false');
    // 사용량: 기간에 든 대화의 노드 실행 id 로 묶는다
    expect(calls[2].params).toEqual([WS, ['ne-s1', 'ne-s2']]);
  });

  it('절차집 범위를 대화 선택에 넘긴다', async () => {
    const { db, calls } = fakeDb([], [], {});
    const bookId = '66666666-7777-4888-9999-000000000000';

    const report = await buildSopMetricsReport(db, { ...ARGS, bookId }, NOW);

    expect(calls[0].params[3]).toBe(bookId);
    expect(report.scope.bookId).toBe(bookId);
    // 고른 대화가 없으면 이벤트 · 사용량을 읽지 않는다
    expect(calls).toHaveLength(1);
  });

  it('대화를 묶음 크기로 나눠 읽고 묶음 경계에서 대화를 가르지 않는다', async () => {
    const sessions = Array.from(
      { length: SOP_METRICS_SESSION_CHUNK + 1 },
      (_, i) => `s${String(i).padStart(4, '0')}`,
    );
    const events = sessions.flatMap((s, i) => [
      row(s, i * 2 + 1, 'turn_start', {
        input: { kind: 'message', text: 'x' },
        identity: null,
        principal: null,
      }),
      row(s, i * 2 + 2, 'node_end', { port: 'completed', cases: [], turns: 1 }),
    ]);
    const { db, calls } = fakeDb(sessions, events, {});

    const report = await buildSopMetricsReport(db, ARGS, NOW);

    const eventCalls = calls.filter((c) => c.sql.includes('ANY($3::text[])'));
    expect(eventCalls.map((c) => (c.params[1] as string[]).length)).toEqual([
      SOP_METRICS_SESSION_CHUNK,
      1,
    ]);
    expect(report.counts.conversations).toBe(SOP_METRICS_SESSION_CHUNK + 1);
    expect(report.counts.endedConversations).toBe(
      SOP_METRICS_SESSION_CHUNK + 1,
    );
  });

  it('지운 필드가 있는 행을 뺀 수와 미판정으로 싣는다', async () => {
    const { db } = fakeDb(
      ['s1'],
      [
        row('s1', 1, 'turn_start', {
          input: { kind: 'message', text: 'x' },
          identity: null,
          principal: null,
        }),
        dropFields(
          row('s1', 2, 'tool_call', {
            contractId: 'order.cancel',
            effect: 'update',
            ok: true,
          }),
          'effect',
        ),
        row('s1', 3, 'node_end', { port: 'completed', cases: [], turns: 1 }),
      ],
      {},
    );

    const report = await buildSopMetricsReport(db, ARGS, NOW);

    expect(report.droppedFieldExclusions.procedureCompliance).toBe(1);
    expect(report.undecidedViolations.counts.unconfirmed_state_change).toBe(1);
    expect(report.undecidedViolations.items).toEqual([
      {
        kind: 'unconfirmed_state_change',
        executionId: 'exec-s1',
        nodeExecutionId: 'ne-s1',
        eventId: 2,
      },
    ]);
    expect(report.violations.counts.unconfirmed_state_change).toBe(0);
  });

  it('묶음이 둘로 나뉘어도 지운 필드로 뺀 수와 미판정을 합친다', async () => {
    const sessions = Array.from(
      { length: SOP_METRICS_SESSION_CHUNK + 1 },
      (_, i) => `s${String(i).padStart(4, '0')}`,
    );
    const events = sessions.flatMap((s, i) => [
      row(s, i * 2 + 1, 'turn_start', {
        input: { kind: 'message', text: 'x' },
        identity: null,
        principal: null,
      }),
      dropFields(
        row(s, i * 2 + 2, 'tool_call', {
          contractId: 'order.cancel',
          effect: 'update',
          ok: true,
        }),
        'effect',
      ),
    ]);
    const { db, calls } = fakeDb(sessions, events, {});

    const report = await buildSopMetricsReport(db, ARGS, NOW);

    expect(calls.filter((c) => c.sql.includes('ANY($3::text[])'))).toHaveLength(
      2,
    );
    expect(report.droppedFieldExclusions.procedureCompliance).toBe(
      SOP_METRICS_SESSION_CHUNK + 1,
    );
    expect(report.undecidedViolations.counts.unconfirmed_state_change).toBe(
      SOP_METRICS_SESSION_CHUNK + 1,
    );
  });
});
