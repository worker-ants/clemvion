/**
 * SOP 제품 지표의 DB 읽기. 리포트 명령 `report:sop-metrics`, 통계 API(`GET /api/statistics/sop`), 알림 규칙 평가가 함께
 * 쓴다. 근거: NERV `CLE-SOP-EVAL-METRIC` 「제품 지표」, REQ-SOPEVAL-026.
 *
 * 1. 기간 안의 `turn_start` · `node_end` 로 대화(`session_id`)를 고른다. dry-run 실행은 `execution.dry_run` 을
 *    조인해 뺀다. 추적 테이블에는 dry-run 표시가 없다.
 * 2. 고른 대화의 이벤트를 대화 묶음 단위로 읽어 `SopProductMetricsAccumulator` 에 넣는다. 기간에 든 턴은
 *    계산기가 다시 고른다(턴 시각 규칙은 계산기 머리말).
 * 3. 기간에 든 대화의 노드 실행 id 로 `llm_usage_log` 를 묶어 비용을 더한다. LLM 호출 수는 사용량 행 수다.
 */
import type { DataSource } from 'typeorm';
import type { SopMetricsArgs } from './sop-metrics-args';
import {
  SopProductMetricsAccumulator,
  type SopMetricsEventRow,
  type SopNodeExecutionUsage,
  type SopProductMetrics,
} from './sop-product-metrics';

/** 지표가 읽는 이벤트 종류 */
export const SOP_METRICS_EVENT_TYPES = [
  'turn_start',
  'confirm',
  'approval',
  'tool_call',
  'unmatched',
  'node_end',
] as const;

/** 한 번에 이벤트를 읽는 대화 수 */
export const SOP_METRICS_SESSION_CHUNK = 200;
/** 한 번에 사용량을 묶는 노드 실행 수 */
export const SOP_METRICS_USAGE_CHUNK = 500;

export type SopMetricsDb = Pick<DataSource, 'query'>;

export interface SopMetricsReport extends SopProductMetrics {
  scope: {
    workspaceId: string;
    from: string;
    to: string;
    bookId: string | null;
  };
  /** 지표에서 뺀 실행 */
  excludes: ['dry_run'];
  generatedAt: string;
}

const SESSIONS_SQL = `
SELECT DISTINCT e.session_id AS "sessionId"
FROM sop_trace_event e
JOIN execution x ON x.id = e.execution_id
WHERE e.workspace_id = $1
  AND e.type IN ('turn_start', 'node_end')
  AND e.at >= $2
  AND e.at < $3
  AND x.dry_run = false
  AND ($4::uuid IS NULL OR e.book_id = $4::uuid)
ORDER BY 1`;

// 외부 호출 기록(calls) · 출력 필드 이름은 지표에 쓰지 않아 읽지 않는다.
const EVENTS_SQL = `
SELECT e.id::text AS id,
       e.execution_id AS "executionId",
       e.node_execution_id AS "nodeExecutionId",
       e.session_id AS "sessionId",
       e.turn_index AS "turnIndex",
       e.case_id AS "caseId",
       e.book_id AS "bookId",
       e.type,
       e.at,
       CASE WHEN e.type = 'tool_call' THEN e.data - 'calls' - 'outputFields' ELSE e.data END AS data
FROM sop_trace_event e
JOIN execution x ON x.id = e.execution_id
WHERE e.workspace_id = $1
  AND e.session_id = ANY($2::uuid[])
  AND e.type = ANY($3::text[])
  AND x.dry_run = false
ORDER BY e.session_id, e.id`;

const USAGE_SQL = `
SELECT node_execution_id AS "nodeExecutionId",
       COUNT(*)::int AS calls,
       (COUNT(*) FILTER (WHERE cost_usd IS NULL))::int AS "nullCostRows",
       COALESCE(SUM(cost_usd), 0)::text AS "costUsd"
FROM llm_usage_log
WHERE workspace_id = $1
  AND node_execution_id = ANY($2::uuid[])
GROUP BY node_execution_id`;

export async function buildSopMetricsReport(
  db: SopMetricsDb,
  args: SopMetricsArgs,
  now: () => Date = () => new Date(),
): Promise<SopMetricsReport> {
  const accumulator = new SopProductMetricsAccumulator({
    from: args.from,
    to: args.to,
    bookId: args.bookId,
  });

  const sessions = (
    await db.query<{ sessionId: string }[]>(SESSIONS_SQL, [
      args.workspaceId,
      args.from,
      args.to,
      args.bookId,
    ])
  ).map((row) => row.sessionId);

  for (const chunk of chunks(sessions, SOP_METRICS_SESSION_CHUNK)) {
    const rows = await db.query<SopMetricsEventRow[]>(EVENTS_SQL, [
      args.workspaceId,
      chunk,
      [...SOP_METRICS_EVENT_TYPES],
    ]);
    for (const conversation of groupBySession(rows)) {
      accumulator.addConversation(conversation);
    }
  }

  const usage = new Map<string, SopNodeExecutionUsage>();
  for (const chunk of chunks(
    accumulator.nodeExecutionIds(),
    SOP_METRICS_USAGE_CHUNK,
  )) {
    const rows = await db.query<
      {
        nodeExecutionId: string;
        calls: number;
        nullCostRows: number;
        costUsd: string;
      }[]
    >(USAGE_SQL, [args.workspaceId, chunk]);
    for (const row of rows) {
      usage.set(row.nodeExecutionId, {
        calls: row.calls,
        nullCostRows: row.nullCostRows,
        costUsd: Number(row.costUsd),
      });
    }
  }

  return {
    scope: {
      workspaceId: args.workspaceId,
      from: args.from.toISOString(),
      to: args.to.toISOString(),
      bookId: args.bookId,
    },
    excludes: ['dry_run'],
    generatedAt: now().toISOString(),
    ...accumulator.finish(usage),
  };
}

/** `session_id` 순으로 정렬된 행을 대화마다 나눈다. */
function* groupBySession(
  rows: readonly SopMetricsEventRow[],
): Generator<SopMetricsEventRow[]> {
  let current: SopMetricsEventRow[] = [];
  for (const row of rows) {
    if (current.length > 0 && current[0].sessionId !== row.sessionId) {
      yield current;
      current = [];
    }
    current.push(row);
  }
  if (current.length > 0) yield current;
}

function* chunks<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let i = 0; i < items.length; i += size) {
    yield items.slice(i, i + size);
  }
}
