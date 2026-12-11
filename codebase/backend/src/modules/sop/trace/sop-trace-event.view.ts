/**
 * 저장한 추적 이벤트를 밖으로 내보내는 모양으로 바꾼다. 정본은 NERV `CLE-SOP-EVAL-TRACE` 「공통 필드」 「실시간 전달」
 * 「조회 API」다.
 *
 * 자격 증명 마스킹은 여기서 하지 않는다. 발행은 `WebsocketService.emitSopTraceEvent` 가, 조회 응답은 조회 서비스가
 * 각 출구의 관문을 건다(CLE-API-EGRESS-SURFACE §3.12).
 */
import type {
  SopTracePayload,
  SopTraceWireEvent,
} from '../../websocket/websocket-events.types';
import type { SopTraceEventEntry } from './sop-trace-event.entity';
import type { SopTraceEventInsert } from './sop-trace-event.types';

/** 조회 API 의 이벤트 한 건. 「공통 필드」 전부를 싣는다. */
export interface SopTraceEventView extends SopTraceWireEvent {
  executionId: string;
  nodeId: string;
  nodeExecutionId: string;
  sessionId: string;
}

/**
 * `sop_trace_event.id`(BIGSERIAL, 드라이버가 문자열로 준다)를 스펙의 정수로 바꾼다. 시퀀스 값은 1 부터 오르므로
 * `Number.MAX_SAFE_INTEGER` 를 넘을 일이 없다.
 */
export function sopTraceIdToNumber(id: string): number {
  return Number(id);
}

/**
 * 한 턴에 넣은 행과 넣을 때 매긴 id 로 `execution.sop_trace` 페이로드를 만든다. 행이 없으면 null 이다.
 *
 * 한 턴의 행은 같은 노드 실행 · 대화에서 나오므로 묶음 필드는 첫 행에서 읽는다. `ids` 는 `insertSopTraceEvents` 가 넣은
 * 순서대로 돌려준 값이라 `rows` 와 순서가 같다.
 */
export function toSopTracePayload(
  rows: readonly SopTraceEventInsert[],
  ids: readonly string[],
): SopTracePayload | null {
  if (rows.length === 0 || rows.length !== ids.length) return null;
  const first = rows[0];
  return {
    nodeId: first.nodeId,
    nodeExecutionId: first.nodeExecutionId,
    sessionId: first.sessionId,
    events: rows.map((row, index) => ({
      id: sopTraceIdToNumber(ids[index]),
      type: row.type,
      turnIndex: row.turnIndex,
      caseId: row.caseId,
      bookId: row.bookId,
      bookVersion: row.bookVersion,
      at: row.at.toISOString(),
      data: row.data,
    })),
  };
}

/** 저장 행 하나를 조회 API 의 이벤트로 바꾼다. `data` 는 그대로 옮긴다(마스킹은 호출부가 건다). */
export function toSopTraceEventView(
  entry: SopTraceEventEntry,
): SopTraceEventView {
  return {
    id: sopTraceIdToNumber(entry.id),
    type: entry.type,
    executionId: entry.executionId,
    nodeId: entry.nodeId,
    nodeExecutionId: entry.nodeExecutionId,
    sessionId: entry.sessionId,
    turnIndex: entry.turnIndex,
    caseId: entry.caseId,
    bookId: entry.bookId,
    bookVersion: entry.bookVersion,
    at: entry.at.toISOString(),
    data: entry.data,
  };
}
