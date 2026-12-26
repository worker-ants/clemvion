/**
 * SOP 절차 추적 이벤트의 화면 쪽 모양과 합치기 규칙.
 *
 * 근거: NERV `CLE-SOP-EVAL-TRACE` 「공통 필드」 「조회 API」 「실시간 전달」,
 * `CLE-NODE-SOP-OUTPUT` 「절차 추적 탭」 「데이터」. 조회 API 응답 항목과 WebSocket
 * `execution.sop_trace` 묶음의 항목을 같은 모양(`SopTraceEvent`)으로 맞춘다.
 * 이벤트 ID 는 같은 실행 안에서 저장 순서대로 오르므로 id 오름차순이 이벤트 순서다.
 */

/** 이벤트 종류 24개. 서버 `SOP_TRACE_KINDS` 와 같은 목록이다. */
export const SOP_TRACE_EVENT_TYPES = [
  "turn_start",
  "version",
  "concept",
  "candidates",
  "declined",
  "choice",
  "transition",
  "knowledge",
  "acquire",
  "validation",
  "automation",
  "confirm",
  "approval",
  "lock",
  "tool_call",
  "llm",
  "case",
  "handoff",
  "limit",
  "error",
  "reply",
  "unmatched",
  "turn_end",
  "node_end",
] as const;

export type SopTraceEventType = (typeof SOP_TRACE_EVENT_TYPES)[number];

/** 조회 API 항목과 같은 모양의 추적 이벤트 한 건. `data` 는 종류마다 다르다. */
export interface SopTraceEvent {
  id: number;
  /** 서버가 새 종류를 더해도 버리지 않도록 문자열로 받는다. */
  type: string;
  executionId: string;
  nodeId: string;
  nodeExecutionId: string;
  sessionId: string;
  turnIndex: number;
  caseId: string | null;
  bookId: string | null;
  bookVersion: number | null;
  at: string;
  data: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isIntegerId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/**
 * 받은 이벤트를 기존 목록에 합친다. 이미 있는 ID 는 버리고(조회 응답과 WebSocket 이
 * 겹쳐도 한 번만 보인다) id 오름차순을 지킨다. 새로 더한 것이 없으면 기존 배열 참조를
 * 그대로 돌려줘 store 구독자가 다시 그리지 않게 한다.
 */
export function mergeSopTraceEvents(
  existing: readonly SopTraceEvent[],
  incoming: readonly SopTraceEvent[],
): SopTraceEvent[] {
  if (incoming.length === 0) return existing as SopTraceEvent[];
  const seen = new Set<number>(existing.map((e) => e.id));
  const added: SopTraceEvent[] = [];
  for (const event of incoming) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    added.push(event);
  }
  if (added.length === 0) return existing as SopTraceEvent[];
  added.sort((a, b) => a.id - b.id);
  const last = existing.length > 0 ? existing[existing.length - 1].id : null;
  if (last === null || added[0].id > last) {
    return [...existing, ...added];
  }
  return [...existing, ...added].sort((a, b) => a.id - b.id);
}

/** 목록에서 가장 큰 이벤트 ID. 비었으면 null. 조회 API 의 `afterId` 로 넘긴다. */
export function maxSopTraceEventId(
  events: readonly SopTraceEvent[],
): number | null {
  let max: number | null = null;
  for (const e of events) {
    if (max === null || e.id > max) max = e.id;
  }
  return max;
}

/**
 * 조회 API 응답 항목 하나를 `SopTraceEvent` 로 읽는다. 필수 필드가 맞지 않으면 null.
 * 봉투 값(`envelope`)이 있으면 항목에 없는 공통 필드를 채운다(WebSocket 묶음).
 */
export function toSopTraceEvent(
  raw: unknown,
  envelope?: {
    executionId: string;
    nodeId: string;
    nodeExecutionId: string;
    sessionId: string;
  },
): SopTraceEvent | null {
  const item = asRecord(raw);
  if (!item) return null;
  if (!isIntegerId(item.id)) return null;
  if (typeof item.type !== "string") return null;
  if (!isIntegerId(item.turnIndex)) return null;
  const executionId = envelope?.executionId ?? item.executionId;
  const nodeId = envelope?.nodeId ?? item.nodeId;
  const nodeExecutionId = envelope?.nodeExecutionId ?? item.nodeExecutionId;
  const sessionId = envelope?.sessionId ?? item.sessionId;
  if (typeof executionId !== "string" || typeof sessionId !== "string") {
    return null;
  }
  return {
    id: item.id,
    type: item.type,
    executionId,
    nodeId: typeof nodeId === "string" ? nodeId : "",
    nodeExecutionId: typeof nodeExecutionId === "string" ? nodeExecutionId : "",
    sessionId,
    turnIndex: item.turnIndex,
    caseId: typeof item.caseId === "string" ? item.caseId : null,
    bookId: typeof item.bookId === "string" ? item.bookId : null,
    bookVersion: isIntegerId(item.bookVersion) ? item.bookVersion : null,
    at: typeof item.at === "string" ? item.at : "",
    data: asRecord(item.data) ?? {},
  };
}

/**
 * WebSocket `execution.sop_trace` 페이로드를 이벤트 목록으로 바꾼다. 페이로드는 턴 하나의
 * 묶음이고 항목에는 실행 · 노드 · 대화 ID 가 없어 봉투 값으로 채운다. 봉투가 맞지 않으면
 * 빈 배열이다.
 */
export function sopTraceEventsFromPayload(payload: unknown): SopTraceEvent[] {
  const envelope = asRecord(payload);
  if (!envelope) return [];
  const { executionId, nodeId, nodeExecutionId, sessionId, events } = envelope;
  if (typeof executionId !== "string" || typeof sessionId !== "string") {
    return [];
  }
  if (!Array.isArray(events)) return [];
  const base = {
    executionId,
    nodeId: typeof nodeId === "string" ? nodeId : "",
    nodeExecutionId: typeof nodeExecutionId === "string" ? nodeExecutionId : "",
    sessionId,
  };
  const out: SopTraceEvent[] = [];
  for (const raw of events) {
    const event = toSopTraceEvent(raw, base);
    if (event) out.push(event);
  }
  return out;
}
