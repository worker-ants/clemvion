/**
 * 작성 실행을 읽는다. 근거: NERV `CLE-SOP-AUTHOR` 「API」 · 「권한과 워크스페이스 경계」.
 *
 * 모든 조회에 절차집과 워크스페이스 조건을 건다.
 */
import { SOP_AUTHORING_KEEP_COMPLETED } from './sop-authoring.config';
import type {
  SopAuthoringFailureReason,
  SopAuthoringPhase,
  SopAuthoringProposal,
  SopAuthoringRunStatus,
  SopAuthoringSourceKind,
} from './sop-authoring.types';
import type {
  SopAuthoringDb,
  SopAuthoringScope,
} from './sop-authoring-run.store';

export interface SopAuthoringRunListRow {
  id: string;
  status: SopAuthoringRunStatus;
  failureReason: SopAuthoringFailureReason | null;
  sourceKind: SopAuthoringSourceKind;
  sourceName: string | null;
  sourceChars: number;
  /** 제안이 없으면 null */
  itemCount: number | null;
  createdAt: Date;
  finishedAt: Date | null;
}

export interface SopAuthoringRunRow extends SopAuthoringRunListRow {
  cancelRequested: boolean;
  draftRevision: number | null;
  phase: SopAuthoringPhase | null;
  phaseDone: number;
  phaseTotal: number;
  modelConfigId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  startedAt: Date | null;
  proposal: SopAuthoringProposal | null;
}

const LIST_COLUMNS = `id, status, failure_reason AS "failureReason",
       source_kind AS "sourceKind", source_name AS "sourceName", source_chars AS "sourceChars",
       jsonb_array_length(proposal->'items') AS "itemCount",
       created_at AS "createdAt", finished_at AS "finishedAt"`;

const LIST_SQL = `
SELECT ${LIST_COLUMNS}
  FROM sop_authoring_run
 WHERE procedure_book_id = $1 AND workspace_id = $2
 ORDER BY created_at DESC, id DESC`;

/**
 * 작성 실행을 새것부터 읽는다. 제안은 읽지 않는다.
 *
 * 끝나지 않은 것은 모두 돌려준다. 완료한 것은 최근 몇 개만, 실패하거나 취소한 것은 마지막 하나만 돌려준다. 새로 만들 때 지우는 규칙
 * (`sop-authoring-run.store.ts` 의 `DROP_OLD_SQL`)과 같다. 마지막 것이 끝난 뒤에는 하나 더 남아 있어 여기서도 뺀다.
 */
export async function listAuthoringRunRows(
  db: SopAuthoringDb,
  { bookId, workspaceId }: SopAuthoringScope,
): Promise<SopAuthoringRunListRow[]> {
  const rows: SopAuthoringRunListRow[] = await db.query(LIST_SQL, [
    bookId,
    workspaceId,
  ]);
  let completed = 0;
  let stopped = 0;
  return rows.filter(({ status }) => {
    if (status === 'queued' || status === 'running') return true;
    if (status !== 'completed') return ++stopped <= 1;
    return ++completed <= SOP_AUTHORING_KEEP_COMPLETED;
  });
}

const RUN_SQL = `
SELECT ${LIST_COLUMNS},
       cancel_requested_at IS NOT NULL AS "cancelRequested",
       draft_revision AS "draftRevision",
       phase, phase_done AS "phaseDone", phase_total AS "phaseTotal",
       model_config_id AS "modelConfigId", model,
       input_tokens AS "inputTokens", output_tokens AS "outputTokens",
       started_at AS "startedAt", proposal
  FROM sop_authoring_run
 WHERE id = $1 AND procedure_book_id = $2 AND workspace_id = $3`;

export async function findAuthoringRunRow(
  db: SopAuthoringDb,
  { bookId, workspaceId }: SopAuthoringScope,
  runId: string,
): Promise<SopAuthoringRunRow | null> {
  const rows: SopAuthoringRunRow[] = await db.query(RUN_SQL, [
    runId,
    bookId,
    workspaceId,
  ]);
  return rows[0] ?? null;
}

const ACTIVE_SQL = `
SELECT id FROM sop_authoring_run
 WHERE procedure_book_id = $1 AND workspace_id = $2 AND status IN ('queued', 'running')`;

/** 절차집의 끝나지 않은 작성 실행. 부분 유니크 인덱스가 하나로 묶는다. */
export async function findActiveAuthoringRunId(
  db: SopAuthoringDb,
  { bookId, workspaceId }: SopAuthoringScope,
): Promise<string | null> {
  const rows: { id: string }[] = await db.query(ACTIVE_SQL, [
    bookId,
    workspaceId,
  ]);
  return rows[0]?.id ?? null;
}
