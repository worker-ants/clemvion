/**
 * 시나리오 목록과 결과 요약을 읽는다. 근거: NERV `CLE-SOP-SCENARIO` 「API」 · 「인덱스와 마이그레이션」.
 *
 * 시나리오 정의(최대 64KB)와 턴별 결과는 요약에 필요 없어 읽지 않는다. 모든 조회에 절차집과 워크스페이스 조건을 건다.
 */
import type { EntityManager } from 'typeorm';
import type {
  SopScenarioResultStatus,
  SopScenarioStopReason,
} from './sop-scenario.types';

export type SopScenarioDb = Pick<EntityManager, 'query'>;

export interface SopScenarioScope {
  workspaceId: string;
  bookId: string;
}

export interface SopScenarioListRow {
  id: string;
  name: string;
  revision: number;
  turnCount: number;
  updatedBy: string;
  updatedAt: Date;
  activeRunId: string | null;
}

/** 시나리오 실행의 대상 컬럼. 둘 가운데 하나만 값이 있다. */
export interface SopScenarioTargetRow {
  draftRevision: number | null;
  version: number | null;
}

export interface SopScenarioResultRow extends SopScenarioTargetRow {
  id: string;
  runId: string;
  scenarioId: string;
  scenarioRevision: number;
  status: SopScenarioResultStatus;
  stopReason: SopScenarioStopReason | null;
  model: string;
  requestedAt: Date;
}

const LIST_SQL = `
SELECT s.id, s.name, s.revision,
       jsonb_array_length(s.definition->'turns') AS "turnCount",
       s.updated_by AS "updatedBy", s.updated_at AS "updatedAt",
       (SELECT r.run_id
          FROM sop_scenario_result r
          JOIN sop_scenario_run run ON run.id = r.run_id
         WHERE r.scenario_id = s.id AND run.status IN ('queued', 'running')
         LIMIT 1) AS "activeRunId"
  FROM sop_scenario s
 WHERE s.procedure_book_id = $1 AND s.workspace_id = $2
 ORDER BY s.created_at, s.id`;

export async function listScenarioRows(
  db: SopScenarioDb,
  { bookId, workspaceId }: SopScenarioScope,
): Promise<SopScenarioListRow[]> {
  return db.query(LIST_SQL, [bookId, workspaceId]);
}

/** 끝난 결과. 시나리오마다 다섯 건 안팎이 남는다. 새것부터 돌려준다. */
const RESULTS_SQL = `
SELECT r.id, r.run_id AS "runId", r.scenario_id AS "scenarioId",
       r.scenario_revision AS "scenarioRevision", r.status, r.stop_reason AS "stopReason",
       run.draft_revision AS "draftRevision", run.version, run.model, run.created_at AS "requestedAt"
  FROM sop_scenario s
  JOIN sop_scenario_result r ON r.scenario_id = s.id
  JOIN sop_scenario_run run ON run.id = r.run_id
 WHERE s.procedure_book_id = $1 AND s.workspace_id = $2
   AND ($3::uuid IS NULL OR s.id = $3)
   AND r.status NOT IN ('pending', 'running')
 ORDER BY run.created_at DESC, run.id DESC, r.position`;

export async function listFinishedResultRows(
  db: SopScenarioDb,
  { bookId, workspaceId }: SopScenarioScope,
  scenarioId: string | null = null,
): Promise<SopScenarioResultRow[]> {
  return db.query(RESULTS_SQL, [bookId, workspaceId, scenarioId]);
}
