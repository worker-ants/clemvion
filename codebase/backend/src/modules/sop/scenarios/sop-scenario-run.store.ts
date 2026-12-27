/**
 * 시나리오 실행의 상태를 바꾼다. 근거: NERV `CLE-SOP-SCENARIO` 「시나리오 실행」.
 *
 * 상태는 모두 지금 상태를 조건으로 건 UPDATE 로 바꾼다. 워커 · 취소 · 멈춘 실행 정리가 겹쳐도 하나만 이긴다. 시한과 진행
 * 신호는 DB 시각으로 견준다.
 *
 * 끝낼 때는 절차집 → 시나리오 → 시나리오 실행 → 결과 순서로 잠근다. 절차집 · 시나리오를 지우는 요청과 순서가 같아 교착이 없다.
 */
import type { DataSource, EntityManager } from 'typeorm';
import { updateReturningRows } from '../../../common/utils/update-returning-rows';
import type { SopScenarioDefinition } from './sop-scenario-definition';
import type {
  SopScenarioStoredTurn,
  SopScenarioUsage,
} from './sop-scenario-play';
import type {
  SopScenarioDb,
  SopScenarioScope,
  SopScenarioTargetRow,
} from './sop-scenario.query';
import {
  SOP_SCENARIO_RUN_LIMITS,
  type SopScenarioResultStatus,
  type SopScenarioRunFailureReason,
  type SopScenarioStopReason,
} from './sop-scenario.types';

export type SopScenarioTransactor = Pick<DataSource, 'transaction'>;

/** 진행 신호가 이만큼 멈춘 `running` 은 서버가 도중에 내려간 것으로 본다. */
export const SOP_SCENARIO_RUN_STALE_SECONDS = 60;
/** 이만큼 시작하지 못한 `queued` 도 끊긴 것으로 본다. */
export const SOP_SCENARIO_RUN_QUEUE_SECONDS = 30 * 60;
/** 시나리오마다 남기는 최근 결과의 수. `skipped` 는 세지 않는다. */
export const SOP_SCENARIO_KEPT_RESULTS = 5;

/* ─────────── 만들기 ─────────── */

const LOCK_REQUESTED_BOOK_SQL = `
SELECT id FROM procedure_book WHERE id = $1 AND workspace_id = $2 FOR KEY SHARE`;

const LOCK_REQUESTED_SCENARIOS_SQL = `
SELECT id, definition
  FROM sop_scenario
 WHERE id = ANY($1::uuid[]) AND procedure_book_id = $2 AND workspace_id = $3
 ORDER BY id
   FOR SHARE`;

/**
 * 절차집과 시나리오를 잠그고 시나리오 정의를 읽는다. 절차집이 없으면 null 이다. 없는 시나리오는 결과에도 없다.
 *
 * 시나리오는 트랜잭션이 끝날 때까지 고칠 수 없게 잠근다. 검사한 정의와 결과 행에 고정하는 정의가 같아진다.
 */
export async function lockScenariosForRun(
  db: SopScenarioDb,
  { workspaceId, bookId }: SopScenarioScope,
  scenarioIds: readonly string[],
): Promise<Map<string, unknown> | null> {
  const books: unknown[] = await db.query(LOCK_REQUESTED_BOOK_SQL, [
    bookId,
    workspaceId,
  ]);
  if (books.length === 0) return null;
  const rows: { id: string; definition: unknown }[] = await db.query(
    LOCK_REQUESTED_SCENARIOS_SQL,
    [scenarioIds, bookId, workspaceId],
  );
  return new Map(rows.map((row) => [row.id, row.definition]));
}

const INSERT_RUN_SQL = `
INSERT INTO sop_scenario_run
  (workspace_id, procedure_book_id, draft_revision, version, model_config_id, model, requested_by)
VALUES ($1, $2, $3, $4, $5, $6, $7)
RETURNING id`;

const INSERT_RESULTS_SQL = `
INSERT INTO sop_scenario_result (run_id, scenario_id, position, scenario_revision, definition)
SELECT $1, s.id, picked.position - 1, s.revision, s.definition
  FROM unnest($2::uuid[]) WITH ORDINALITY AS picked(id, position)
  JOIN sop_scenario s ON s.id = picked.id`;

/** 시나리오 실행과 결과 행을 만든다. `scenarioIds` 는 같은 트랜잭션에서 잠근 것이고 적은 순서대로 돈다. */
export async function insertScenarioRun(
  db: SopScenarioDb,
  run: {
    scope: SopScenarioScope;
    target: SopScenarioTargetRow;
    modelConfigId: string;
    model: string;
    requestedBy: string;
    scenarioIds: readonly string[];
  },
): Promise<string> {
  const [{ id }]: { id: string }[] = await db.query(INSERT_RUN_SQL, [
    run.scope.workspaceId,
    run.scope.bookId,
    run.target.draftRevision,
    run.target.version,
    run.modelConfigId,
    run.model,
    run.requestedBy,
  ]);
  await db.query(INSERT_RESULTS_SQL, [id, run.scenarioIds]);
  return id;
}

/* ─────────── 돌리기 ─────────── */

/** 워커가 돌리는 데 쓰는 시나리오 실행의 값 */
export interface SopScenarioClaimedRun extends SopScenarioTargetRow {
  id: string;
  workspaceId: string;
  bookId: string;
  modelConfigId: string;
  model: string;
}

const CLAIM_SQL = `
UPDATE sop_scenario_run
   SET status = 'running', started_at = now(), heartbeat_at = now()
 WHERE id = $1 AND status = 'queued'
RETURNING id, workspace_id AS "workspaceId", procedure_book_id AS "bookId",
          draft_revision AS "draftRevision", version, model_config_id AS "modelConfigId", model`;

/** `queued` 인 시나리오 실행을 시작한다. 이미 시작했거나 끝났거나 지워졌으면 null 이다. */
export async function claimScenarioRun(
  db: SopScenarioDb,
  runId: string,
): Promise<SopScenarioClaimedRun | null> {
  const rows = updateReturningRows<SopScenarioClaimedRun>(
    await db.query(CLAIM_SQL, [runId]),
    `claimScenarioRun ${runId}`,
  );
  return rows[0] ?? null;
}

export interface SopScenarioBeat {
  cancelRequested: boolean;
  timedOut: boolean;
}

const BEAT_SQL = `
UPDATE sop_scenario_run
   SET heartbeat_at = now(), input_tokens = $2, output_tokens = $3
 WHERE id = $1 AND status = 'running'
RETURNING cancel_requested_at IS NOT NULL AS "cancelRequested",
          started_at <= now() - make_interval(secs => $4) AS "timedOut"`;

/** 진행 신호와 지금까지의 토큰을 남긴다. 시나리오 실행이 이미 끝났거나 지워졌으면 null 이다. */
export async function beatScenarioRun(
  db: SopScenarioDb,
  runId: string,
  usage: SopScenarioUsage,
): Promise<SopScenarioBeat | null> {
  const rows = updateReturningRows<SopScenarioBeat>(
    await db.query(BEAT_SQL, [
      runId,
      usage.input,
      usage.output,
      SOP_SCENARIO_RUN_LIMITS.durationMs / 1000,
    ]),
    `beatScenarioRun ${runId}`,
  );
  return rows[0] ?? null;
}

const REQUEST_CANCEL_SQL = `
UPDATE sop_scenario_run
   SET cancel_requested_at = COALESCE(cancel_requested_at, now())
 WHERE id = $1 AND status = 'running'`;

/** 도는 중인 시나리오 실행에 취소를 요청한다. 워커가 다음 진행 신호 때 읽는다. */
export async function requestScenarioRunCancel(
  db: SopScenarioDb,
  runId: string,
): Promise<void> {
  await db.query(REQUEST_CANCEL_SQL, [runId]);
}

const DROP_QUEUED_SQL = `
DELETE FROM sop_scenario_run WHERE id = $1 AND status = 'queued' RETURNING id`;

/** 큐에 넣지 못한 시나리오 실행을 결과와 함께 지운다. 그 사이 시작했으면 지우지 않고 false 다. */
export async function dropQueuedScenarioRun(
  db: SopScenarioDb,
  runId: string,
): Promise<boolean> {
  const rows = updateReturningRows<{ id: string }>(
    await db.query(DROP_QUEUED_SQL, [runId]),
    `dropQueuedScenarioRun ${runId}`,
  );
  return rows.length > 0;
}

/* ─────────── 결과 ─────────── */

export interface SopScenarioRunWork {
  resultId: string;
  definition: SopScenarioDefinition;
}

const WORK_SQL = `
SELECT id AS "resultId", definition
  FROM sop_scenario_result
 WHERE run_id = $1
 ORDER BY position`;

export async function listScenarioRunWork(
  db: SopScenarioDb,
  runId: string,
): Promise<SopScenarioRunWork[]> {
  return db.query(WORK_SQL, [runId]);
}

/** 시나리오 실행이 끝나면 마치지 못한 결과가 `skipped` 로 바뀌므로 그 뒤에 온 값은 이 조건에 걸리지 않는다. */
const updateResultSql = (set: string, from: SopScenarioResultStatus) => `
UPDATE sop_scenario_result r
   SET ${set}
 WHERE r.id = $1 AND r.status = '${from}'
RETURNING r.id`;

const START_RESULT_SQL = updateResultSql(`status = 'running'`, 'pending');
const APPEND_TURN_SQL = updateResultSql(
  `turns = r.turns || jsonb_build_array($2::jsonb)`,
  'running',
);
const FINISH_RESULT_SQL = updateResultSql(
  `status = $2, stop_reason = $3`,
  'running',
);

async function updateResult(
  db: SopScenarioDb,
  sql: string,
  params: [resultId: string, ...rest: unknown[]],
): Promise<boolean> {
  const rows = updateReturningRows<{ id: string }>(
    await db.query(sql, params),
    `updateScenarioResult ${params[0]}`,
  );
  return rows.length > 0;
}

/** 시나리오 하나를 시작한다. 시나리오가 지워졌거나 시나리오 실행이 끝났으면 false 다. */
export const startScenarioResult = (
  db: SopScenarioDb,
  resultId: string,
): Promise<boolean> => updateResult(db, START_RESULT_SQL, [resultId]);

/** 끝난 턴 하나를 덧붙인다. `turn` 은 가리고 줄인 값이다. */
export const appendScenarioTurn = (
  db: SopScenarioDb,
  resultId: string,
  turn: SopScenarioStoredTurn,
): Promise<boolean> =>
  updateResult(db, APPEND_TURN_SQL, [resultId, JSON.stringify(turn)]);

export const finishScenarioResult = (
  db: SopScenarioDb,
  resultId: string,
  end: {
    status: 'passed' | 'failed' | 'unjudged';
    stopReason: SopScenarioStopReason | null;
  },
): Promise<boolean> =>
  updateResult(db, FINISH_RESULT_SQL, [resultId, end.status, end.stopReason]);

/* ─────────── 끝내기 ─────────── */

export type SopScenarioRunEnd =
  | { status: 'completed' | 'cancelled' }
  | { status: 'failed'; reason: SopScenarioRunFailureReason };

const LOCK_BOOK_SQL = `
SELECT b.id
  FROM procedure_book b
 WHERE b.id = (SELECT procedure_book_id FROM sop_scenario_run WHERE id = $1)
   FOR KEY SHARE`;

const LOCK_SCENARIOS_SQL = `
SELECT id
  FROM sop_scenario
 WHERE id IN (SELECT scenario_id FROM sop_scenario_result WHERE run_id = $1)
 ORDER BY id
   FOR KEY SHARE`;

const FINISH_SQL = `
UPDATE sop_scenario_run
   SET status = $3, failure_reason = $4, finished_at = now(),
       input_tokens = COALESCE($5, input_tokens), output_tokens = COALESCE($6, output_tokens)
 WHERE id = $1 AND status = $2
   AND ($3 <> 'completed' OR cancel_requested_at IS NULL)
RETURNING id`;

/**
 * 시나리오 실행을 끝내고 남은 결과를 정리한다. `from` 상태가 아니면 아무것도 바꾸지 않고 false 를 돌려준다. 취소를 요청받은
 * 시나리오 실행은 `completed` 로 끝내지 않고 false 를 돌려준다.
 *
 * @param usage 주지 않으면 마지막 진행 신호의 토큰을 그대로 둔다.
 */
export async function finishScenarioRun(
  db: SopScenarioTransactor,
  runId: string,
  from: 'queued' | 'running',
  end: SopScenarioRunEnd,
  usage: SopScenarioUsage | null = null,
): Promise<boolean> {
  return db.transaction(async (manager) => {
    await lockParents(manager, runId);
    const rows = updateReturningRows<{ id: string }>(
      await manager.query(FINISH_SQL, [
        runId,
        from,
        end.status,
        end.status === 'failed' ? end.reason : null,
        usage?.input ?? null,
        usage?.output ?? null,
      ]),
      `finishScenarioRun ${runId}`,
    );
    if (rows.length === 0) return false;
    await settleResults(manager, runId);
    return true;
  });
}

/** 멈춘 시나리오 실행의 조건. 찾을 때와 바꿀 때 같은 조건을 쓴다. */
const STALE = `(
    (status = 'running' AND heartbeat_at < now() - make_interval(secs => ${SOP_SCENARIO_RUN_STALE_SECONDS}))
    OR (status = 'queued' AND created_at < now() - make_interval(secs => ${SOP_SCENARIO_RUN_QUEUE_SECONDS}))
  )`;

const FIND_STALE_SQL = `
SELECT id FROM sop_scenario_run
 WHERE workspace_id = $1 AND status IN ('queued', 'running') AND ${STALE}`;

const INTERRUPT_SQL = `
UPDATE sop_scenario_run
   SET status = 'failed', failure_reason = 'interrupted', finished_at = now()
 WHERE id = $1 AND ${STALE}
RETURNING id`;

/** 워크스페이스에서 진행 신호가 끊긴 시나리오 실행을 `interrupted` 실패로 바꾼다. 다시 돌리지 않는다. */
export async function interruptStaleScenarioRuns(
  db: SopScenarioDb & SopScenarioTransactor,
  workspaceId: string,
): Promise<void> {
  const stale: { id: string }[] = await db.query(FIND_STALE_SQL, [workspaceId]);
  for (const { id } of stale) {
    await db.transaction(async (manager) => {
      await lockParents(manager, id);
      const rows = updateReturningRows<{ id: string }>(
        await manager.query(INTERRUPT_SQL, [id]),
        `interruptStaleScenarioRuns ${id}`,
      );
      if (rows.length > 0) await settleResults(manager, id);
    });
  }
}

async function lockParents(
  manager: EntityManager,
  runId: string,
): Promise<void> {
  await manager.query(LOCK_BOOK_SQL, [runId]);
  await manager.query(LOCK_SCENARIOS_SQL, [runId]);
}

const SKIP_REST_SQL = `
UPDATE sop_scenario_result SET status = 'skipped'
 WHERE run_id = $1 AND status IN ('pending', 'running')`;

const DROP_OLD_SKIPPED_SQL = `
DELETE FROM sop_scenario_result old
 USING sop_scenario_result cur
 WHERE cur.run_id = $1 AND old.scenario_id = cur.scenario_id
   AND old.run_id <> cur.run_id AND old.status = 'skipped'`;

const KEEP_RECENT_SQL = `
DELETE FROM sop_scenario_result
 WHERE id IN (
   SELECT id
     FROM (SELECT r.id,
                  row_number() OVER (PARTITION BY r.scenario_id
                                     ORDER BY run.created_at DESC, run.id DESC) AS rank
             FROM sop_scenario_result r
             JOIN sop_scenario_run run ON run.id = r.run_id
            WHERE r.scenario_id IN (SELECT scenario_id FROM sop_scenario_result WHERE run_id = $1)
              AND r.status <> 'skipped') ranked
    WHERE rank > $2)`;

const DROP_EMPTY_RUNS_SQL = `
DELETE FROM sop_scenario_run run
 USING sop_scenario_run cur
 WHERE cur.id = $1
   AND run.procedure_book_id = cur.procedure_book_id AND run.workspace_id = cur.workspace_id
   AND NOT EXISTS (SELECT 1 FROM sop_scenario_result r WHERE r.run_id = run.id)`;

/**
 * 마치지 못한 결과를 `skipped` 로 바꾸고 남길 수를 넘은 결과를 지운다. 이 실행에 든 시나리오의 앞선 `skipped` 도 지운다.
 * 결과가 남지 않은 시나리오 실행은 방금 끝난 것까지 지운다. 끝나지 않은 실행은 워크스페이스에 하나뿐이고 그것이 방금 끝났으니
 * 도는 실행을 지울 일은 없다.
 */
async function settleResults(
  manager: EntityManager,
  runId: string,
): Promise<void> {
  await manager.query(SKIP_REST_SQL, [runId]);
  await manager.query(DROP_OLD_SKIPPED_SQL, [runId]);
  await manager.query(KEEP_RECENT_SQL, [runId, SOP_SCENARIO_KEPT_RESULTS]);
  await manager.query(DROP_EMPTY_RUNS_SQL, [runId]);
}
