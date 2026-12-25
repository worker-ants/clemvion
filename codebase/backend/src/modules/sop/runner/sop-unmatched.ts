/**
 * 받지 못한 발화. 턴이 끝날 때 고객 메시지를 받은 개념 · 절차가 없으면 `unmatched` 이벤트를 남긴다.
 * 개념이 「해당 없음」이어도 되묻던 요청 건의 답일 수 있어서 누가 메시지를 받았는지는 턴이 끝나야 안다.
 * 같은 판정으로 범위 밖 문의도 가린다.
 * 근거: NERV `CLE-SOP-EVAL` 「받지 못한 발화」, `CLE-SOP-EVAL-TRACE` 「이벤트 종류와 필드」의 `unmatched`,
 * `CLE-SOP-TURN-CASE` 「범위 밖 문의」.
 */
import { NONE_CONCEPT_ID } from '../book';
import { isInProgress } from './sop-case-state';
import type { SopTraceEvent } from './sop-runner.ports';
import type { SopMessageRoute, SopTurnRuntime } from './sop-turn-runtime';

/**
 * 메시지 턴의 처리가 끝난 뒤 부른다. 남기는 경우는 둘이다.
 * - `concept`: 개념 분류가 「해당 없음」이고 메시지를 받은 요청 건이 없다.
 * - `procedure`: 메시지를 받은 요청 건이 개념은 정했지만 맞는 절차가 없어 무엇을 원하는지 되물었고, 다른 요청 건도
 *   메시지를 받지 않았다. 진입 절차를 임베딩으로 추리지 못해 되물은 경우는 분류가 에러로 끝난 것이라 세지 않는다.
 */
export function recordUnmatched(rt: SopTurnRuntime): void {
  const route = rt.messageRoute;
  if (!route) return;
  const events = rt.trace.events;
  if (conceptUnmatched(rt, route)) {
    rt.trace.emit('unmatched', null, { kind: 'concept' });
  }
  for (const item of rt.state.cases) {
    const turn = rt.caseTurn(item.id);
    if (!turn.heardMessage || !turn.askedWhat) continue;
    if (item.concept === NONE_CONCEPT_ID) continue;
    if (narrowFailedFor(events, item.id)) continue;
    if (messageTaken(rt, route, item.id)) continue;
    rt.trace.emit('unmatched', item.id, { kind: 'procedure' });
  }
}

/**
 * 이 턴의 고객 메시지가 범위 밖 문의인가. `unmatched`(`concept`)를 남길 메시지이고 진행 중인 요청 건이 없을 때다. 끝난
 * 요청 건과 `idle` 요청 건은 있어도 된다. 한도로 처리가 끊긴 턴에는 부르지 않는다.
 */
export function isOutOfScopeInquiry(rt: SopTurnRuntime): boolean {
  const route = rt.messageRoute;
  return (
    route !== null &&
    conceptUnmatched(rt, route) &&
    !rt.state.cases.some(isInProgress)
  );
}

/** 개념 분류가 「해당 없음」이고 메시지를 받은 요청 건이 없다. */
function conceptUnmatched(rt: SopTurnRuntime, route: SopMessageRoute): boolean {
  return route.conceptNone && !messageTaken(rt, route, null);
}

/** `except` 밖의 요청 건 가운데 메시지를 받은 것이 있는가. */
function messageTaken(
  rt: SopTurnRuntime,
  route: SopMessageRoute,
  except: string | null,
): boolean {
  return rt.state.cases.some(
    (item) =>
      item.id !== except && tookMessage(rt, route, rt.trace.events, item.id),
  );
}

/**
 * 요청 건이 이 턴 메시지를 받았는가. 개념 라우팅으로 받았고 되묻지 않았거나, 메시지를 처리하면서 절차를 옮기거나
 * 거절하거나 선택지 답을 받거나 고객 값을 하나라도 받았으면 받은 것이다.
 */
function tookMessage(
  rt: SopTurnRuntime,
  route: SopMessageRoute,
  events: readonly SopTraceEvent[],
  caseId: string,
): boolean {
  const turn = rt.caseTurn(caseId);
  if (route.routed.has(caseId) && !turn.askedWhat) return true;
  if (!turn.heardMessage) return false;
  return events.some((event) => event.caseId === caseId && answeredBy(event));
}

function answeredBy(event: SopTraceEvent): boolean {
  const data = event.data;
  switch (event.type) {
    case 'transition':
    case 'declined':
      return true;
    case 'choice':
      // 조건으로 뺀 후보를 말로 골랐어도 선택지의 답이다.
      return (
        data.state === 'chosen' ||
        (data.state === 'unmatched' &&
          data.via === 'message' &&
          typeof data.procedureId === 'string')
      );
    case 'acquire':
      return (
        data.ok === true &&
        (data.source === 'user' || data.source === 'user-classified')
      );
    default:
      return false;
  }
}

function narrowFailedFor(
  events: readonly SopTraceEvent[],
  caseId: string,
): boolean {
  return events.some(
    (event) =>
      event.type === 'candidates' &&
      event.caseId === caseId &&
      event.data.narrowFailed !== undefined,
  );
}
