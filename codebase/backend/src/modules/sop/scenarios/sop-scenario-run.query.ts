/**
 * 시나리오 실행과 결과를 읽는다. 근거: NERV `CLE-SOP-SCENARIO` 「API」.
 *
 * 사용자 요청으로 읽는 조회에는 모두 절차집과 워크스페이스 조건을 건다.
 */
import type { SopScenarioDefinition } from './sop-scenario-definition';
import type { SopScenarioStoredTurn } from './sop-scenario-play';
import type {
  SopScenarioDb,
  SopScenarioResultRow,
  SopScenarioScope,
  SopScenarioTargetRow,
} from './sop-scenario.query';
import type {
  SopScenarioResultStatus,
  SopScenarioRunFailureReason,
  SopScenarioRunStatus,
  SopScenarioStopReason,
} from './sop-scenario.types';

export interface SopScenarioRunRow extends SopScenarioTargetRow {
  id: string;
  status: SopScenarioRunStatus;
  failureReason: SopScenarioRunFailureReason | null;
  modelConfigId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cancelRequested: boolean;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}

/** 시나리오 실행 안의 시나리오 하나의 진행 */
export interface SopScenarioRunItemRow {
  resultId: string;
  scenarioId: string;
  scenarioName: string;
  status: SopScenarioResultStatus;
  stopReason: SopScenarioStopReason | null;
  turnCount: number;
  finishedTurns: number;
}

export interface SopScenarioResultDetailRow extends SopScenarioResultRow {
  scenarioName: string;
  definition: SopScenarioDefinition;
  turns: SopScenarioStoredTurn[];
}

const RUN_SQL = `
SELECT id, draft_revision AS "draftRevision", version, status, failure_reason AS "failureReason",
       model_config_id AS "modelConfigId", model,
       input_tokens AS "inputTokens", output_tokens AS "outputTokens",
       cancel_requested_at IS NOT NULL AS "cancelRequested",
       created_at AS "createdAt", started_at AS "startedAt", finished_at AS "finishedAt"
  FROM sop_scenario_run
 WHERE id = $1 AND procedure_book_id = $2 AND workspace_id = $3`;

export async function findScenarioRunRow(
  db: SopScenarioDb,
  { bookId, workspaceId }: SopScenarioScope,
  runId: string,
): Promise<SopScenarioRunRow | null> {
  const rows: SopScenarioRunRow[] = await db.query(RUN_SQL, [
    runId,
    bookId,
    workspaceId,
  ]);
  return rows[0] ?? null;
}

const RUN_ITEMS_SQL = `
SELECT r.id AS "resultId", r.scenario_id AS "scenarioId", s.name AS "scenarioName",
       r.status, r.stop_reason AS "stopReason",
       jsonb_array_length(r.definition->'turns') AS "turnCount",
       jsonb_array_length(r.turns) AS "finishedTurns"
  FROM sop_scenario_result r
  JOIN sop_scenario s ON s.id = r.scenario_id
 WHERE r.run_id = $1
 ORDER BY r.position`;

/** 부르는 쪽이 시나리오 실행의 소속을 먼저 확인한다. */
export async function listScenarioRunItemRows(
  db: SopScenarioDb,
  runId: string,
): Promise<SopScenarioRunItemRow[]> {
  return db.query(RUN_ITEMS_SQL, [runId]);
}

const RESULT_SQL = `
SELECT r.id, r.run_id AS "runId", r.scenario_id AS "scenarioId", s.name AS "scenarioName",
       r.scenario_revision AS "scenarioRevision", r.status, r.stop_reason AS "stopReason",
       r.definition, r.turns,
       run.draft_revision AS "draftRevision", run.version, run.model, run.created_at AS "requestedAt"
  FROM sop_scenario_result r
  JOIN sop_scenario s ON s.id = r.scenario_id
  JOIN sop_scenario_run run ON run.id = r.run_id
 WHERE r.id = $1 AND run.procedure_book_id = $2 AND run.workspace_id = $3`;

export async function findScenarioResultRow(
  db: SopScenarioDb,
  { bookId, workspaceId }: SopScenarioScope,
  resultId: string,
): Promise<SopScenarioResultDetailRow | null> {
  const rows: SopScenarioResultDetailRow[] = await db.query(RESULT_SQL, [
    resultId,
    bookId,
    workspaceId,
  ]);
  return rows[0] ?? null;
}

const ACTIVE_RUN_SQL = `
SELECT id AS "runId", procedure_book_id AS "procedureBookId"
  FROM sop_scenario_run
 WHERE workspace_id = $1 AND status IN ('queued', 'running')`;

/** 워크스페이스의 끝나지 않은 시나리오 실행. 부분 유니크 인덱스가 하나로 묶는다. */
export async function findActiveScenarioRun(
  db: SopScenarioDb,
  workspaceId: string,
): Promise<{ runId: string; procedureBookId: string } | null> {
  const rows: { runId: string; procedureBookId: string }[] = await db.query(
    ACTIVE_RUN_SQL,
    [workspaceId],
  );
  return rows[0] ?? null;
}
