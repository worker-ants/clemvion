/**
 * 다시 분류할 항목의 앞 대화를 추적 이벤트에서 되살린다. 근거: NERV `CLE-SOP-INBOX` 「분류에 쓰는 값」의 앞 대화.
 *
 * 저장할 때 잘린 글은 잘린 대로 쓴다. 턴이 에러로 끝난 시도는 runner 도 대화에 남기지 않으므로 뺀다.
 */
import {
  customerHistoryEntry,
  isConfirmationDecision,
  type SopHistoryEntry,
  type SopHistoryInput,
} from '../runner';
import { sopTraceIdToNumber } from '../trace';
import type { SopInboxDb, SopInboxEntry } from './sop-inbox-item.query';
import {
  traceField,
  type SopInboxStoredData,
  type SopInboxStoredInput,
} from './sop-inbox-trace-fields';

type HistoryEventType = 'turn_start' | 'reply' | 'turn_end';

export interface SopInboxHistoryEvent {
  turnIndex: number;
  type: HistoryEventType;
  data: SopInboxStoredData<HistoryEventType>;
}

const REASON = traceField('turn_end', 'reason');

/** 항목마다 앞선 턴의 이벤트를 한 번에 읽는다. 턴 번호는 이어지므로 최근 `turns` 개의 턴만 읽는다. */
const HISTORY_SQL = `
SELECT r.id::text AS "itemId",
       s.turn_index AS "turnIndex",
       s.type,
       CASE s.type
         WHEN 'turn_end' THEN jsonb_build_object(${REASON}, s.data->${REASON})
         ELSE s.data - ${traceField('turn_start', 'identity')} - ${traceField('turn_start', 'principal')}
       END AS data
FROM unnest($2::bigint[], $3::uuid[], $4::int[]) AS r(id, session_id, turn_index)
JOIN sop_trace_event s
  ON s.session_id = r.session_id
 AND s.turn_index < r.turn_index
 AND s.turn_index >= r.turn_index - $5
WHERE s.workspace_id = $1
  AND s.type IN ('turn_start', 'reply', 'turn_end')
ORDER BY r.id, s.id`;

/** 항목 ID 에서 앞 대화의 이벤트로 가는 표. 앞선 턴이 없는 항목은 표에 없다. */
export async function readInboxHistoryEvents(
  db: SopInboxDb,
  workspaceId: string,
  entries: readonly Pick<SopInboxEntry, 'id' | 'sessionId' | 'turnIndex'>[],
  turns: number,
): Promise<Map<number, SopInboxHistoryEvent[]>> {
  const events = new Map<number, SopInboxHistoryEvent[]>();
  if (entries.length === 0) return events;
  const rows = await db.query<(SopInboxHistoryEvent & { itemId: string })[]>(
    HISTORY_SQL,
    [
      workspaceId,
      entries.map((entry) => entry.id),
      entries.map((entry) => entry.sessionId),
      entries.map((entry) => entry.turnIndex),
      turns,
    ],
  );
  for (const { itemId, ...event } of rows) {
    const id = sopTraceIdToNumber(itemId);
    const list = events.get(id) ?? [];
    list.push(event);
    events.set(id, list);
  }
  return events;
}

/**
 * @param events 이벤트를 저장한 순서. 시도 하나는 `turn_start` 로 시작한다.
 * @param labelOf 최신 승인 버전의 절차 이름. 없으면 null
 */
export function buildInboxHistory(
  events: readonly SopInboxHistoryEvent[],
  labelOf: (procedureId: string) => string | null,
  limit: number,
): SopHistoryEntry[] {
  const attempts: SopHistoryEntry[][] = [];
  for (const event of events) {
    if (event.type === 'turn_start') {
      const input = readHistoryInput(event.data.input);
      attempts.push(input ? [customerHistoryEntry(input, labelOf)] : []);
      continue;
    }
    if (event.type === 'reply') {
      const { text } = event.data;
      if (typeof text !== 'string') continue;
      attempts.at(-1)?.push({ role: 'agent', text });
      continue;
    }
    if (event.data.reason === 'error') attempts.pop();
  }
  return limit > 0 ? attempts.flat().slice(-limit) : [];
}

function readHistoryInput(input: unknown): SopHistoryInput | null {
  if (input === null || typeof input !== 'object') return null;
  const { kind, text, decision, procedureId } = input as SopInboxStoredInput;
  if (kind === 'message' && typeof text === 'string') return { kind, text };
  if (kind === 'confirmation' && isConfirmationDecision(decision)) {
    return { kind, decision };
  }
  if (kind === 'choice' && typeof procedureId === 'string') {
    return { kind, procedureId };
  }
  return null;
}
