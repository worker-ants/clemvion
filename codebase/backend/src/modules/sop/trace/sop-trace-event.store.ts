/**
 * `sop_trace_event` 저장. 정본은 NERV `CLE-SOP-EVAL-TRACE` 「저장 시점」 「저장 테이블」이다.
 *
 * 스스로 트랜잭션을 열지 않는다. 호출자(노드 · 엔진)가 체크포인트 · 마지막 노드 출력 · 실패한 노드 실행을 저장하는
 * 트랜잭션의 `EntityManager` 를 넘긴다. 그래서 그 턴의 추적은 그 저장과 함께 커밋되거나 함께 사라진다.
 */
import type { EntityManager } from 'typeorm';
import type { SopTraceEventInsert } from './sop-trace-event.types';

/** 한 INSERT 문에 넣는 행 수. 행마다 바인드 값이 `COLUMNS` 의 컬럼 수만큼(14개) 들어가므로 PostgreSQL 한도(65,535)보다 한참 작게 둔다. */
const INSERT_CHUNK = 500;

const COLUMNS = [
  'id',
  'workspace_id',
  'workflow_id',
  'execution_id',
  'node_execution_id',
  'node_id',
  'session_id',
  'turn_index',
  'case_id',
  'book_id',
  'book_version',
  'type',
  'data',
  'at',
] as const;

/**
 * 한 턴의 이벤트를 넣고 매긴 `id` 를 넣은 순서대로 돌려준다.
 *
 * `id` 는 넣기 전에 시퀀스에서 행 수만큼 받아 작은 값부터 버퍼 순서대로 붙인다. 그래서 같은 턴 안에서는 `id` 순서가
 * 버퍼 순서와 같다. 여러 행 INSERT 의 기본값 순서나 RETURNING 순서에 기대지 않는다.
 *
 * 활성 트랜잭션이 아닌 `EntityManager` 를 받으면 넣지 않고 던진다. 추적만 따로 커밋되면 재처리가 같은 이벤트를
 * 다시 남긴다(스펙 Rationale 「추적은 턴 끝에 체크포인트와 같은 트랜잭션으로 저장한다」).
 */
export async function insertSopTraceEvents(
  manager: EntityManager,
  rows: readonly SopTraceEventInsert[],
): Promise<string[]> {
  if (!manager.queryRunner?.isTransactionActive) {
    throw new Error('SOP 추적 이벤트는 호출자의 트랜잭션 안에서만 저장한다');
  }
  if (rows.length === 0) return [];
  const ids = await reserveIds(manager, rows.length);
  for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
    const chunk = rows.slice(start, start + INSERT_CHUNK);
    const params: unknown[] = [];
    const tuples = chunk.map((row, offset) => {
      const values = [
        ids[start + offset],
        row.workspaceId,
        row.workflowId,
        row.executionId,
        row.nodeExecutionId,
        row.nodeId,
        row.sessionId,
        row.turnIndex,
        row.caseId,
        row.bookId,
        row.bookVersion,
        row.type,
        JSON.stringify(row.data),
        row.at,
      ];
      const placeholders = values.map((value, index) => {
        params.push(value);
        const ref = `$${params.length}`;
        return COLUMNS[index] === 'data' ? `${ref}::jsonb` : ref;
      });
      return `(${placeholders.join(', ')})`;
    });
    await manager.query(
      `INSERT INTO sop_trace_event (${COLUMNS.join(', ')}) VALUES ${tuples.join(', ')}`,
      params,
    );
  }
  return ids;
}

/** 시퀀스에서 `count` 개의 id 를 받아 작은 값부터 돌려준다. */
async function reserveIds(
  manager: EntityManager,
  count: number,
): Promise<string[]> {
  const result: { id: string }[] = await manager.query(
    `SELECT nextval(pg_get_serial_sequence('sop_trace_event', 'id'))::text AS id
       FROM generate_series(1, $1)`,
    [count],
  );
  return result
    .map((row) => BigInt(row.id))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((id) => id.toString());
}
