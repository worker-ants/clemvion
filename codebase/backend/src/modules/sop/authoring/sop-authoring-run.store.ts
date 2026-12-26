/**
 * 작성 실행의 상태를 바꾼다. 근거: NERV `CLE-SOP-AUTHOR` 「작성 실행」.
 *
 * 상태는 모두 지금 상태를 조건으로 건 UPDATE 로 바꾼다. 워커 · 취소 · 멈춘 작성 실행 정리가 겹쳐도 하나만 이긴다. 시한과
 * 진행 신호는 DB 시각으로 견준다. 원문은 어떤 쿼리에도 싣지 않는다.
 */
import type { EntityManager } from 'typeorm';
import { updateReturningRows } from '../../../common/utils/update-returning-rows';
import type { SopScenarioBeat } from '../scenarios/sop-scenario-run.store';
import {
  SOP_AUTHORING_KEEP_COMPLETED,
  SOP_AUTHORING_QUEUED_SECONDS,
  SOP_AUTHORING_STALE_SECONDS,
} from './sop-authoring.config';
import type {
  SopAuthoringFailureReason,
  SopAuthoringProgress,
  SopAuthoringProposal,
  SopAuthoringSource,
  SopAuthoringUsage,
} from './sop-authoring.types';

export type SopAuthoringDb = Pick<EntityManager, 'query'>;

export interface SopAuthoringScope {
  workspaceId: string;
  bookId: string;
}

/* ─────────── 만들기 ─────────── */

const LOCK_BOOK_SQL = `
SELECT id FROM procedure_book WHERE id = $1 AND workspace_id = $2 FOR KEY SHARE`;

const INSERT_SQL = `
INSERT INTO sop_authoring_run
  (workspace_id, procedure_book_id, source_kind, source_name, source_chars,
   model_config_id, model, requested_by)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
RETURNING id`;

/**
 * `completed` 는 최근 몇 개, `failed` · `cancelled` 는 둘을 합쳐 마지막 하나만 남긴다. 목록(`listAuthoringRunRows`)도
 * 같은 수만 보인다.
 */
const DROP_OLD_SQL = `
DELETE FROM sop_authoring_run
 WHERE id IN (
   SELECT id
     FROM (SELECT id, status,
                  row_number() OVER (PARTITION BY status = 'completed'
                                     ORDER BY created_at DESC, id DESC) AS rank
             FROM sop_authoring_run
            WHERE procedure_book_id = $1 AND workspace_id = $2
              AND status IN ('completed', 'failed', 'cancelled')) ended
    WHERE rank > CASE WHEN status = 'completed' THEN $3::int ELSE 1 END)`;

/**
 * 작성 실행을 만들고 남길 수를 넘은 것을 지운다. 절차집이 없으면 null 이다. 트랜잭션 안에서 부른다.
 *
 * 절차집에 끝나지 않은 작성 실행이 있으면 부분 유니크 인덱스가 막아 던진다.
 */
export async function insertAuthoringRun(
  db: SopAuthoringDb,
  run: {
    scope: SopAuthoringScope;
    source: Pick<SopAuthoringSource, 'kind' | 'name' | 'chars'>;
    modelConfigId: string;
    model: string;
    requestedBy: string;
  },
): Promise<string | null> {
  const { workspaceId, bookId } = run.scope;
  const books: unknown[] = await db.query(LOCK_BOOK_SQL, [bookId, workspaceId]);
  if (books.length === 0) return null;
  const [{ id }]: { id: string }[] = await db.query(INSERT_SQL, [
    workspaceId,
    bookId,
    run.source.kind,
    run.source.name,
    run.source.chars,
    run.modelConfigId,
    run.model,
    run.requestedBy,
  ]);
  await db.query(DROP_OLD_SQL, [
    bookId,
    workspaceId,
    SOP_AUTHORING_KEEP_COMPLETED,
  ]);
  return id;
}

/* ─────────── 돌리기 ─────────── */

/** 워커가 쓰는 작성 실행의 값 */
export interface SopAuthoringClaimedRun extends SopAuthoringScope {
  id: string;
  sourceChars: number;
  modelConfigId: string;
  model: string;
}

/** 도는 동안 바뀌고 진행 신호와 함께 저장하는 값 */
export interface SopAuthoringRunState {
  /** 읽은 초안의 revision. 읽기 전이면 null */
  draftRevision: number | null;
  progress: SopAuthoringProgress;
  usage: SopAuthoringUsage;
}

const CLAIM_SQL = `
UPDATE sop_authoring_run
   SET status = 'running', started_at = now(), heartbeat_at = now()
 WHERE id = $1 AND status = 'queued'
RETURNING id, workspace_id AS "workspaceId", procedure_book_id AS "bookId",
          source_chars AS "sourceChars", model_config_id AS "modelConfigId", model`;

/** `queued` 인 작성 실행을 시작한다. 이미 시작했거나 끝났거나 지워졌으면 null 이다. */
export async function claimAuthoringRun(
  db: SopAuthoringDb,
  runId: string,
): Promise<SopAuthoringClaimedRun | null> {
  const rows = updateReturningRows<SopAuthoringClaimedRun>(
    await db.query(CLAIM_SQL, [runId]),
    `claimAuthoringRun ${runId}`,
  );
  return rows[0] ?? null;
}

const SET_STATE = `draft_revision = $2, phase = $3, phase_done = $4, phase_total = $5,
       input_tokens = $6, output_tokens = $7`;

const stateParams = ({
  draftRevision,
  progress,
  usage,
}: SopAuthoringRunState) =>
  [
    draftRevision,
    progress.phase,
    progress.done,
    progress.total,
    usage.input,
    usage.output,
  ] as const;

const BEAT_SQL = `
UPDATE sop_authoring_run
   SET heartbeat_at = now(), ${SET_STATE}
 WHERE id = $1 AND status = 'running'
RETURNING cancel_requested_at IS NOT NULL AS "cancelRequested",
          started_at <= now() - make_interval(secs => $8) AS "timedOut"`;

/** 진행 신호와 지금 상태를 남긴다. 작성 실행이 이미 끝났거나 지워졌으면 null 이다. */
export async function beatAuthoringRun(
  db: SopAuthoringDb,
  runId: string,
  state: SopAuthoringRunState,
  timeoutMs: number,
): Promise<SopScenarioBeat | null> {
  const rows = updateReturningRows<SopScenarioBeat>(
    await db.query(BEAT_SQL, [runId, ...stateParams(state), timeoutMs / 1000]),
    `beatAuthoringRun ${runId}`,
  );
  return rows[0] ?? null;
}

/* ─────────── 끝내기 ─────────── */

export type SopAuthoringRunEnd =
  | { status: 'completed'; proposal: SopAuthoringProposal }
  | { status: 'cancelled' }
  | { status: 'failed'; reason: SopAuthoringFailureReason };

const FINISH_SQL = `
UPDATE sop_authoring_run
   SET status = $8, failure_reason = $9, proposal = $10::jsonb, finished_at = now(),
       ${SET_STATE}
 WHERE id = $1 AND status = 'running'
   AND ($8 <> 'completed' OR cancel_requested_at IS NULL)
RETURNING id`;

/**
 * 도는 작성 실행을 끝낸다. 이미 끝났거나 지워졌으면 아무것도 바꾸지 않고 false 를 돌려준다. 취소를 요청받은 작성 실행은
 * `completed` 로 끝내지 않는다.
 */
export async function finishAuthoringRun(
  db: SopAuthoringDb,
  runId: string,
  end: SopAuthoringRunEnd,
  state: SopAuthoringRunState,
): Promise<boolean> {
  return changed(db, FINISH_SQL, [
    runId,
    ...stateParams(state),
    end.status,
    end.status === 'failed' ? end.reason : null,
    end.status === 'completed' ? JSON.stringify(end.proposal) : null,
  ]);
}

const CANCEL_QUEUED_SQL = `
UPDATE sop_authoring_run
   SET status = 'cancelled', cancel_requested_at = now(), finished_at = now()
 WHERE id = $1 AND status = 'queued'
RETURNING id`;

/** 시작하지 않은 작성 실행을 바로 취소한다. 그 사이 시작했으면 false 다. */
export const cancelQueuedAuthoringRun = (
  db: SopAuthoringDb,
  runId: string,
): Promise<boolean> => changed(db, CANCEL_QUEUED_SQL, [runId]);

const REQUEST_CANCEL_SQL = `
UPDATE sop_authoring_run
   SET cancel_requested_at = COALESCE(cancel_requested_at, now())
 WHERE id = $1 AND status = 'running'
RETURNING id`;

/** 도는 작성 실행에 취소를 요청한다. 워커가 다음 진행 신호 때 읽는다. */
export const requestAuthoringRunCancel = (
  db: SopAuthoringDb,
  runId: string,
): Promise<boolean> => changed(db, REQUEST_CANCEL_SQL, [runId]);

const DROP_QUEUED_SQL = `
DELETE FROM sop_authoring_run WHERE id = $1 AND status = 'queued' RETURNING id`;

/** 큐에 넣지 못한 작성 실행을 지운다. 그 사이 시작했으면 지우지 않고 false 다. */
export const dropQueuedAuthoringRun = (
  db: SopAuthoringDb,
  runId: string,
): Promise<boolean> => changed(db, DROP_QUEUED_SQL, [runId]);

const INTERRUPT_STALE_SQL = `
UPDATE sop_authoring_run
   SET status = 'failed', failure_reason = 'interrupted', finished_at = now()
 WHERE procedure_book_id = $1 AND workspace_id = $2
   AND ((status = 'running' AND heartbeat_at < now() - make_interval(secs => ${SOP_AUTHORING_STALE_SECONDS}))
     OR (status = 'queued' AND created_at < now() - make_interval(secs => ${SOP_AUTHORING_QUEUED_SECONDS})))
RETURNING id`;

/** 절차집에서 진행 신호가 끊겼거나 원문의 시한이 지나도록 시작하지 못한 작성 실행을 `interrupted` 실패로 바꾼다. 다시 돌리지 않는다. */
export const interruptStaleAuthoringRuns = (
  db: SopAuthoringDb,
  { bookId, workspaceId }: SopAuthoringScope,
): Promise<boolean> => changed(db, INTERRUPT_STALE_SQL, [bookId, workspaceId]);

/** `RETURNING id` 가 있는 UPDATE · DELETE 를 돌리고 바뀐 행이 있는지 돌려준다. */
async function changed(
  db: SopAuthoringDb,
  sql: string,
  params: unknown[],
): Promise<boolean> {
  const rows = updateReturningRows<{ id: string }>(
    await db.query(sql, params),
    `sop_authoring_run ${String(params[0])}`,
  );
  return rows.length > 0;
}
