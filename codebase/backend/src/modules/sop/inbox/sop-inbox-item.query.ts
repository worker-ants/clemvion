/**
 * 보강함 항목을 추적 이벤트에서 뽑아 읽는다. 근거: NERV `CLE-SOP-INBOX` 「이벤트에서 읽는 값」 · 「권한과 워크스페이스 경계」.
 *
 * `unmatched` 행에는 종류만 있다. 원문 · 고객은 같은 턴의 첫 `turn_start` 에서, 기준 개념은 같은 요청 건의 앞선 마지막
 * `case` 에서 읽는다. 두 조회는 `(session_id, id)` 인덱스를 쓴다. 모든 조회에 워크스페이스 조건을 건다.
 */
import type { EntityManager } from 'typeorm';
import { isSopTraceFieldDropped, sopTraceIdToNumber } from '../trace';
import { normalizeInboxText } from './sop-inbox-grouping';
import {
  traceField,
  type SopInboxStoredData,
  type SopInboxStoredInput,
} from './sop-inbox-trace-fields';
import type {
  SopInboxFailureReason,
  SopInboxKind,
  SopInboxResult,
  SopInboxResultColumn,
  SopInboxStatus,
  SopInboxTextState,
} from './sop-inbox.types';

export type SopInboxDb = Pick<EntityManager, 'query'>;

/** 임베딩을 만드는 설정과 모델. 최신 승인 버전에 적힌 값이다. */
export interface SopInboxEmbeddingSetting {
  configId: string;
  model: string;
}

export interface SopInboxScope {
  workspaceId: string;
  bookId: string;
}

/** 마지막으로 판정한 다시 분류 결과 */
export interface SopInboxStoredResult {
  outcome: SopInboxResult;
  version: number;
  conceptId: string | null;
  procedureId: string | null;
  at: Date;
}

export interface SopInboxEntry {
  id: number;
  /** 화면과 묶기에 쓰는 종류. 마지막 판정이 `concept_only` 이면 `procedure` 다. */
  kind: SopInboxKind;
  /** 기준 개념. 마지막 판정이 `concept_only` 이면 그때 찾은 개념이다. */
  conceptId: string | null;
  /** 고객이 보낸 글. 가리지 않은 저장 값이라 응답에 싣기 전에 마스킹한다. */
  text: string | null;
  textState: SopInboxTextState;
  /** 턴을 시작할 때의 고객. 크기 상한으로 지워졌으면 `principalDropped` 가 참이다. */
  principalUserId: string | null;
  principalDropped: boolean;
  at: Date;
  bookVersion: number;
  workflowId: string;
  executionId: string;
  nodeId: string;
  sessionId: string;
  turnIndex: number;
  status: SopInboxStatus;
  dismissReason: string | null;
  changedBy: { id: string; name: string } | null;
  changedAt: Date | null;
  /** 요청한 설정과 모델로 만든 임베딩이 있는가 */
  embedded: boolean;
  result: SopInboxStoredResult | null;
  /** 마지막 다시 분류가 실패한 이유. 실패하지 않았으면 null 이다. */
  lastFailureReason: SopInboxFailureReason | null;
}

interface EntryRow {
  id: string;
  kind: string | null;
  at: Date;
  bookVersion: number;
  workflowId: string;
  executionId: string;
  nodeId: string;
  sessionId: string;
  turnIndex: number;
  status: SopInboxStatus | null;
  dismissReason: string | null;
  changedById: string | null;
  changedByName: string | null;
  changedAt: Date | null;
  embedded: boolean | null;
  result: SopInboxResultColumn | null;
  resultReason: SopInboxFailureReason | null;
  resultVersion: number | null;
  resultConceptId: string | null;
  resultProcedureId: string | null;
  resultAt: Date | null;
  turnStart: SopInboxStoredData<'turn_start'> | null;
  conceptId: string | null;
}

/** 절차집의 항목인가. `e` 는 추적 이벤트, `x` 는 그 실행이다. $1 워크스페이스, $2 절차집. */
const ITEM_CONDITION = `e.workspace_id = $1
    AND e.book_id = $2
    AND e.type = 'unmatched'
    AND x.dry_run = false`;

/** $1 워크스페이스, $2 절차집, $3 임베딩 설정, $4 임베딩 모델. 고르는 조건은 $5 부터다. */
const entriesSql = (condition: string, limit: string): string => `
WITH picked AS MATERIALIZED (
  SELECT e.id, e.at, e.workflow_id, e.execution_id, e.node_id, e.session_id,
         e.turn_index, e.case_id, e.book_version, e.data->>${traceField('unmatched', 'kind')} AS kind
  FROM sop_trace_event e
  JOIN execution x ON x.id = e.execution_id
  LEFT JOIN sop_inbox_item i ON i.trace_event_id = e.id
  WHERE ${ITEM_CONDITION}
    AND ${condition}
  ORDER BY e.at DESC, e.id DESC
  ${limit}
)
SELECT p.id::text AS id,
       p.kind,
       p.at,
       p.book_version AS "bookVersion",
       p.workflow_id AS "workflowId",
       p.execution_id AS "executionId",
       p.node_id AS "nodeId",
       p.session_id AS "sessionId",
       p.turn_index AS "turnIndex",
       i.status,
       i.dismiss_reason AS "dismissReason",
       i.status_changed_by AS "changedById",
       u.name AS "changedByName",
       i.status_changed_at AS "changedAt",
       (i.embedding IS NOT NULL AND i.embedding_config_id = $3::uuid
         AND i.embedding_model = $4::text) AS embedded,
       i.result,
       i.result_reason AS "resultReason",
       i.result_version AS "resultVersion",
       i.result_concept_id AS "resultConceptId",
       i.result_procedure_id AS "resultProcedureId",
       i.result_at AS "resultAt",
       t.data AS "turnStart",
       c.concept AS "conceptId"
FROM picked p
LEFT JOIN sop_inbox_item i ON i.trace_event_id = p.id
LEFT JOIN "user" u ON u.id = i.status_changed_by
LEFT JOIN LATERAL (
  SELECT s.data - ${traceField('turn_start', 'identity')} AS data
  FROM sop_trace_event s
  WHERE s.workspace_id = $1
    AND s.session_id = p.session_id
    AND s.turn_index = p.turn_index
    AND s.type = 'turn_start'
  ORDER BY s.id
  LIMIT 1
) t ON true
LEFT JOIN LATERAL (
  SELECT s.data->>${traceField('case', 'concept')} AS concept
  FROM sop_trace_event s
  WHERE s.workspace_id = $1
    AND s.session_id = p.session_id
    AND s.case_id = p.case_id
    AND s.id < p.id
    AND s.type = 'case'
  ORDER BY s.id DESC
  LIMIT 1
) c ON true
ORDER BY p.at DESC, p.id DESC`;

const LIST_SQL = entriesSql(
  `e.at >= $5 AND e.at < $6
    AND COALESCE(i.status, 'new') = ANY($7::text[])`,
  'LIMIT $8',
);

const FIND_SQL = entriesSql('e.id = ANY($5::bigint[])', '');

const FIND_REFS_SQL = `
SELECT e.id::text AS id, e.execution_id AS "executionId"
FROM sop_trace_event e
JOIN execution x ON x.id = e.execution_id
WHERE ${ITEM_CONDITION}
  AND e.id = ANY($3::bigint[])`;

/** 기간과 상태에 맞는 최신 항목. 최신순으로 `limit` 건까지 돌려준다. */
export async function listInboxEntries(
  db: SopInboxDb,
  scope: SopInboxScope,
  setting: SopInboxEmbeddingSetting | null,
  filter: {
    from: Date;
    to: Date;
    statuses: readonly SopInboxStatus[];
    limit: number;
  },
): Promise<SopInboxEntry[]> {
  const rows = await db.query<EntryRow[]>(LIST_SQL, [
    ...scopeParams(scope, setting),
    filter.from,
    filter.to,
    [...filter.statuses],
    filter.limit,
  ]);
  return rows.map(toEntry);
}

/** 요청한 ID 가운데 이 절차집의 항목. 조건에 맞지 않는 ID 는 결과에 없다. */
export async function findInboxEntries(
  db: SopInboxDb,
  scope: SopInboxScope,
  setting: SopInboxEmbeddingSetting | null,
  ids: readonly number[],
): Promise<SopInboxEntry[]> {
  if (ids.length === 0) return [];
  const rows = await db.query<EntryRow[]>(FIND_SQL, [
    ...scopeParams(scope, setting),
    [...ids],
  ]);
  return rows.map(toEntry);
}

/** 요청한 ID 가운데 이 절차집의 항목과 그 실행. 원문이나 처리 기록이 필요 없는 요청이 쓴다. */
export async function findInboxItemRefs(
  db: SopInboxDb,
  scope: SopInboxScope,
  ids: readonly number[],
): Promise<Pick<SopInboxEntry, 'id' | 'executionId'>[]> {
  if (ids.length === 0) return [];
  const rows = await db.query<{ id: string; executionId: string }[]>(
    FIND_REFS_SQL,
    [scope.workspaceId, scope.bookId, [...ids]],
  );
  return rows.map(({ id, executionId }) => ({
    id: sopTraceIdToNumber(id),
    executionId,
  }));
}

function scopeParams(
  scope: SopInboxScope,
  setting: SopInboxEmbeddingSetting | null,
): unknown[] {
  return [
    scope.workspaceId,
    scope.bookId,
    setting?.configId ?? null,
    setting?.model ?? null,
  ];
}

/** 임베딩할 수 있는 글이 있는가. 공백뿐인 글은 임베딩 모델이 받지 않는다. */
export function hasEmbeddableText(
  entry: Pick<SopInboxEntry, 'text'>,
): entry is { text: string } {
  return entry.text !== null && normalizeInboxText(entry.text) !== '';
}

function toEntry(row: EntryRow): SopInboxEntry {
  const eventKind: SopInboxKind =
    row.kind === 'procedure' ? 'procedure' : 'concept';
  const conceptOnly = row.result === 'concept_only';
  // 개념 공백에는 기준 개념이 없다. 같은 요청 건의 `case` 가 있어도 읽지 않은 것으로 본다.
  const eventConceptId = eventKind === 'procedure' ? row.conceptId : null;
  return {
    id: sopTraceIdToNumber(row.id),
    kind: conceptOnly ? 'procedure' : eventKind,
    conceptId: conceptOnly ? row.resultConceptId : eventConceptId,
    ...readInboxText(row.turnStart),
    ...readInboxPrincipal(row.turnStart),
    at: row.at,
    bookVersion: row.bookVersion,
    workflowId: row.workflowId,
    executionId: row.executionId,
    nodeId: row.nodeId,
    sessionId: row.sessionId,
    turnIndex: row.turnIndex,
    status: row.status ?? 'new',
    dismissReason: row.dismissReason,
    changedBy: row.changedById
      ? { id: row.changedById, name: row.changedByName ?? '' }
      : null,
    changedAt: row.changedAt,
    embedded: row.embedded === true,
    result: readResult(row),
    lastFailureReason: row.resultReason,
  };
}

/** 판정한 결과를 읽는다. `failed` 가 적힌 옛 행에는 판정이 남아 있지 않다. */
function readResult(row: EntryRow): SopInboxStoredResult | null {
  const { result, resultVersion, resultAt } = row;
  if (!result || result === 'failed') return null;
  if (resultVersion === null || !resultAt) return null;
  return {
    outcome: result,
    version: resultVersion,
    conceptId: row.resultConceptId,
    procedureId: row.resultProcedureId,
    at: resultAt,
  };
}

/** `turn_start` 에서 원문과 원문 상태를 읽는다. 근거: 「원문 상태」. */
export function readInboxText(
  turnStart: SopInboxStoredData<'turn_start'> | null,
): {
  text: string | null;
  textState: SopInboxTextState;
} {
  const input = turnStart?.input;
  const text =
    input !== null && typeof input === 'object'
      ? (input as SopInboxStoredInput).text
      : undefined;
  if (typeof text !== 'string') return { text: null, textState: 'missing' };
  const truncated = turnStart?.truncated;
  const cut = Array.isArray(truncated) && truncated.includes('input.text');
  return { text, textState: cut ? 'cut' : 'full' };
}

/** `turn_start` 에서 고객을 읽는다. 크기 상한으로 지워진 고객은 비회원과 다르다. */
export function readInboxPrincipal(
  turnStart: SopInboxStoredData<'turn_start'> | null,
): {
  principalUserId: string | null;
  principalDropped: boolean;
} {
  const principal = turnStart?.principal;
  return {
    principalUserId:
      typeof principal === 'string' && principal !== '' ? principal : null,
    principalDropped:
      turnStart !== null && isSopTraceFieldDropped(turnStart, 'principal'),
  };
}
