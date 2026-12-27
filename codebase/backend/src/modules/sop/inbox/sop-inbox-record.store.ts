/**
 * 보강함 처리 기록(`sop_inbox_item`)의 쓰기. 근거: NERV `CLE-SOP-INBOX` 「상태 전이」 · 「동시 요청과 실패」 · 「임베딩」.
 *
 * 처리 기록은 처음 쓸 때 만든다. 행이 없는 항목은 `new` 다. 호출하는 쪽이 항목 ID 를 이 절차집의 항목으로 거른 뒤 부른다.
 *
 * 여러 행을 고치는 문장은 `id` 순서로 잠근 뒤 고친다. 두 요청이 같은 항목들을 다른 순서로 보내도 교착이 나지 않는다.
 */
import type { DataSource } from 'typeorm';
import { updateReturningRows } from '../../../common/utils/update-returning-rows';
import type {
  SopInboxDb,
  SopInboxEmbeddingSetting,
  SopInboxScope,
} from './sop-inbox-item.query';
import {
  isOpenInboxStatus,
  SOP_INBOX_OPEN_STATUSES,
  SOP_INBOX_RESOLVING_RESULTS,
  type SopInboxEditableStatus,
  type SopInboxFailureReason,
  type SopInboxResult,
  type SopInboxStatus,
} from './sop-inbox.types';

/** 여러 문장을 한 트랜잭션으로 묶는 쓰기에 쓴다. */
export type SopInboxTransactor = Pick<DataSource, 'transaction'>;

/** 처리 기록을 만들 때 필요한 값. 실행 ID 는 이벤트에서 읽은 값이다. */
export interface SopInboxItemRef {
  id: number;
  executionId: string;
}

/** 저장할 다시 분류 결과. 실패하면 이유만 저장한다. */
export type SopInboxClassification =
  | {
      outcome: SopInboxResult;
      reason: null;
      conceptId: string | null;
      procedureId: string | null;
    }
  | {
      outcome: 'failed';
      reason: SopInboxFailureReason;
      conceptId: null;
      procedureId: null;
    };

export type SopInboxLeaseState =
  | 'leased'
  | 'in_progress'
  | 'not_open'
  /** 그 사이 실행이나 절차집이 지워졌다 */
  | 'gone';

/** 점유 결과. `status` 는 점유하려던 때의 상태이고 항목이 지워졌으면 null 이다. */
export interface SopInboxLease {
  id: number;
  state: SopInboxLeaseState;
  status: SopInboxStatus | null;
}

/** 점유 시간. 요청 시간 한도(45초)보다 길어서 진행 중인 요청의 점유가 먼저 풀리지 않는다. */
const LEASE_SECONDS = 120;

/**
 * 처리 기록이 없는 항목의 행을 만든다. 실행과 절차집에 FK 검사와 같은 잠금을 먼저 건다. 그 사이 지워진 실행의 항목은
 * FK 에러 없이 빠진다.
 */
const ENSURE_SQL = `
INSERT INTO sop_inbox_item (trace_event_id, execution_id, procedure_book_id, workspace_id)
SELECT r.id, x.id, b.id, b.workspace_id
FROM unnest($1::bigint[], $2::uuid[]) AS r(id, execution_id)
JOIN execution x ON x.id = r.execution_id
JOIN procedure_book b ON b.id = $3 AND b.workspace_id = $4
ORDER BY r.id
FOR KEY SHARE OF x, b
ON CONFLICT (trace_event_id) DO NOTHING`;

async function ensureRecords(
  db: SopInboxDb,
  scope: SopInboxScope,
  items: readonly SopInboxItemRef[],
): Promise<void> {
  if (items.length === 0) return;
  await db.query(ENSURE_SQL, [
    items.map((item) => item.id),
    items.map((item) => item.executionId),
    scope.bookId,
    scope.workspaceId,
  ]);
}

const CHANGE_STATUS_SQL = `
WITH target AS (
  SELECT i.trace_event_id
  FROM sop_inbox_item i
  JOIN unnest($1::bigint[], $2::text[]) AS r(id, expected) ON r.id = i.trace_event_id
  WHERE i.procedure_book_id = $3
    AND i.workspace_id = $4
    AND i.status = r.expected
  ORDER BY i.trace_event_id
  FOR UPDATE OF i
)
UPDATE sop_inbox_item i
SET status = $5,
    dismiss_reason = $6,
    status_changed_by = $7,
    status_changed_at = now(),
    updated_at = now()
FROM target t
WHERE i.trace_event_id = t.trace_event_id
RETURNING i.trace_event_id::text AS id`;

/**
 * 저장된 상태가 `from` 과 같은 항목만 바꾸고 바꾼 항목의 ID 를 작은 것부터 돌려준다.
 *
 * @param change.dismissReason `dismissed` 로 바꿀 때만 있다
 */
export async function changeInboxStatus(
  db: SopInboxTransactor,
  scope: SopInboxScope,
  change: {
    items: readonly (SopInboxItemRef & { from: SopInboxStatus })[];
    status: SopInboxEditableStatus;
    dismissReason: string | null;
    userId: string;
  },
): Promise<number[]> {
  if (change.items.length === 0) return [];
  return db.transaction(async (manager) => {
    // 처리 기록이 없는 항목은 `new` 다. 다른 상태를 기대한 항목의 행은 만들지 않는다.
    await ensureRecords(
      manager,
      scope,
      change.items.filter((item) => item.from === 'new'),
    );
    const rows = updateReturningRows<{ id: string }>(
      await manager.query(CHANGE_STATUS_SQL, [
        change.items.map((item) => item.id),
        change.items.map((item) => item.from),
        scope.bookId,
        scope.workspaceId,
        change.status,
        change.dismissReason,
        change.userId,
      ]),
      'changeInboxStatus',
    );
    return toSortedIds(rows);
  });
}

const SAVE_EMBEDDINGS_SQL = `
WITH target AS (
  SELECT i.trace_event_id, r.embedding
  FROM sop_inbox_item i
  JOIN unnest($1::bigint[], $2::text[]) AS r(id, embedding) ON r.id = i.trace_event_id
  WHERE i.procedure_book_id = $3
    AND i.workspace_id = $4
  ORDER BY i.trace_event_id
  FOR UPDATE OF i
)
UPDATE sop_inbox_item i
SET embedding = t.embedding::vector,
    embedding_config_id = $5,
    embedding_model = $6,
    updated_at = now()
FROM target t
WHERE i.trace_event_id = t.trace_event_id
RETURNING i.trace_event_id::text AS id`;

/** 임베딩을 저장하고 저장한 항목 수를 돌려준다. 다른 설정으로 만든 임베딩은 덮어쓴다. */
export async function saveInboxEmbeddings(
  db: SopInboxTransactor,
  scope: SopInboxScope,
  setting: SopInboxEmbeddingSetting,
  items: readonly (SopInboxItemRef & { vector: readonly number[] })[],
): Promise<number> {
  if (items.length === 0) return 0;
  return db.transaction(async (manager) => {
    await ensureRecords(manager, scope, items);
    const rows = updateReturningRows<{ id: string }>(
      await manager.query(SAVE_EMBEDDINGS_SQL, [
        items.map((item) => item.id),
        items.map((item) => `[${item.vector.join(',')}]`),
        scope.bookId,
        scope.workspaceId,
        setting.configId,
        setting.model,
      ]),
      'saveInboxEmbeddings',
    );
    return rows.length;
  });
}

const LEASE_SQL = `
WITH target AS (
  SELECT trace_event_id
  FROM sop_inbox_item
  WHERE trace_event_id = ANY($1::bigint[])
    AND procedure_book_id = $2
    AND workspace_id = $3
    AND status = ANY($4::text[])
    AND (lease_until IS NULL OR lease_until <= now())
  ORDER BY trace_event_id
  FOR UPDATE
)
UPDATE sop_inbox_item i
SET lease_token = $5,
    lease_until = now() + make_interval(secs => $6),
    updated_at = now()
FROM target t
WHERE i.trace_event_id = t.trace_event_id
RETURNING i.trace_event_id::text AS id`;

const STATUS_SQL = `
SELECT trace_event_id::text AS id, status
FROM sop_inbox_item
WHERE trace_event_id = ANY($1::bigint[])
  AND procedure_book_id = $2
  AND workspace_id = $3`;

/** 열린 항목을 한 번에 점유한다. 점유하지 못한 항목은 이유를 돌려준다. 결과는 `items` 와 순서가 같다. */
export async function leaseInboxItems(
  db: SopInboxTransactor,
  scope: SopInboxScope,
  items: readonly SopInboxItemRef[],
  token: string,
): Promise<SopInboxLease[]> {
  if (items.length === 0) return [];
  return db.transaction(async (manager) => {
    await ensureRecords(manager, scope, items);
    const params = [
      items.map((item) => item.id),
      scope.bookId,
      scope.workspaceId,
    ];
    const leased = new Set(
      toSortedIds(
        updateReturningRows<{ id: string }>(
          await manager.query(LEASE_SQL, [
            ...params,
            [...SOP_INBOX_OPEN_STATUSES],
            token,
            LEASE_SECONDS,
          ]),
          'leaseInboxItems',
        ),
      ),
    );
    const rows = await manager.query<{ id: string; status: SopInboxStatus }[]>(
      STATUS_SQL,
      params,
    );
    const statuses = new Map(rows.map((row) => [Number(row.id), row.status]));
    return items.map(({ id }): SopInboxLease => {
      const status = statuses.get(id) ?? null;
      if (status === null) return { id, state: 'gone', status };
      if (leased.has(id)) return { id, state: 'leased', status };
      const state = isOpenInboxStatus(status) ? 'in_progress' : 'not_open';
      return { id, state, status };
    });
  });
}

/**
 * 판정한 결과를 적고 앞선 실패 이유를 비운 뒤 점유를 푼다. `resolved` 는 절차집이 메시지를 받은 결과이고 상태가 아직 열려
 * 있고 쓴 버전이 아직 최신일 때만 적는다. 행을 먼저 잠그고 잠근 뒤의 상태로 판정한다. 잠그지 않고 조인한 행으로 판정하면
 * 기다리는 동안 저장된 제외를 보지 못한다.
 */
const SAVE_RESULT_SQL = `
WITH target AS (
  SELECT trace_event_id, procedure_book_id, status
  FROM sop_inbox_item
  WHERE trace_event_id = $1
    AND procedure_book_id = $2
    AND workspace_id = $3
    AND lease_token = $4
  FOR UPDATE
), judged AS (
  SELECT t.trace_event_id,
         ($10::boolean
          AND t.status = ANY($11::text[])
          AND $6::int = (SELECT max(v.version) FROM procedure_book_version v
                         WHERE v.procedure_book_id = t.procedure_book_id)) AS resolves
  FROM target t
)
UPDATE sop_inbox_item i
SET result = $5,
    result_reason = NULL,
    result_version = $6,
    result_concept_id = $7,
    result_procedure_id = $8,
    result_at = now(),
    status = CASE WHEN j.resolves THEN 'resolved' ELSE i.status END,
    status_changed_by = CASE WHEN j.resolves THEN $9::uuid ELSE i.status_changed_by END,
    status_changed_at = CASE WHEN j.resolves THEN now() ELSE i.status_changed_at END,
    lease_token = NULL,
    lease_until = NULL,
    updated_at = now()
FROM judged j
WHERE i.trace_event_id = j.trace_event_id
RETURNING i.status`;

/** 실패한 이유를 적고 점유를 푼다. 앞서 판정한 결과와 상태는 그대로 둔다. */
const SAVE_FAILURE_SQL = `
UPDATE sop_inbox_item
SET result_reason = $5,
    lease_token = NULL,
    lease_until = NULL,
    updated_at = now()
WHERE trace_event_id = $1
  AND procedure_book_id = $2
  AND workspace_id = $3
  AND lease_token = $4
RETURNING status`;

/**
 * 다시 분류 결과를 저장하고 저장한 뒤의 상태를 돌려준다. 실패했으면 이유만 적는다. 점유를 잃었거나 항목이 지워졌으면
 * 저장하지 않고 null 이다.
 */
export async function saveInboxResult(
  db: SopInboxDb,
  scope: SopInboxScope,
  input: {
    id: number;
    leaseToken: string;
    /** 판정에 쓴 승인 버전 */
    version: number;
    /** 다시 분류를 누른 사람 */
    userId: string;
    classification: SopInboxClassification;
  },
): Promise<SopInboxStatus | null> {
  const { classification } = input;
  const target = [input.id, scope.bookId, scope.workspaceId, input.leaseToken];
  const saved: unknown =
    classification.outcome === 'failed'
      ? await db.query(SAVE_FAILURE_SQL, [...target, classification.reason])
      : await db.query(SAVE_RESULT_SQL, [
          ...target,
          classification.outcome,
          input.version,
          classification.conceptId,
          classification.procedureId,
          input.userId,
          SOP_INBOX_RESOLVING_RESULTS.includes(classification.outcome),
          [...SOP_INBOX_OPEN_STATUSES],
        ]);
  const rows = updateReturningRows<{ status: SopInboxStatus }>(
    saved,
    'saveInboxResult',
  );
  return rows[0]?.status ?? null;
}

const RELEASE_SQL = `
WITH target AS (
  SELECT trace_event_id
  FROM sop_inbox_item
  WHERE trace_event_id = ANY($1::bigint[])
    AND procedure_book_id = $2
    AND workspace_id = $3
    AND lease_token = $4
  ORDER BY trace_event_id
  FOR UPDATE
)
UPDATE sop_inbox_item i
SET lease_token = NULL, lease_until = NULL, updated_at = now()
FROM target t
WHERE i.trace_event_id = t.trace_event_id`;

/** 저장하지 못한 항목의 점유를 푼다. 다른 요청이 가져간 점유는 건드리지 않는다. */
export async function releaseInboxLeases(
  db: SopInboxDb,
  scope: SopInboxScope,
  ids: readonly number[],
  token: string,
): Promise<void> {
  if (ids.length === 0) return;
  await db.query(RELEASE_SQL, [
    [...ids],
    scope.bookId,
    scope.workspaceId,
    token,
  ]);
}

function toSortedIds(rows: readonly { id: string }[]): number[] {
  return rows.map((row) => Number(row.id)).sort((a, b) => a - b);
}
