import type { ExecutionContext } from '../../core/node-handler.interface';
import {
  nonNegativeIntOf,
  previousOutputOf,
  recordOf,
  resultOf,
} from '../shared/node-output-fields';

/**
 * 같은 실행에서 SOP 에이전트 노드에 다시 들어올 때 앞 방문의 출력에서 이어받는 값
 * ([다시 들어온 노드](CLE-NODE-SOP-CARRY#다시-들어온-노드)).
 *
 * 앞 방문의 출력은 실행 맥락의 노드 출력에 있다. 되돌아가는 연결선으로 다시 온 때와 같은 서브 워크플로우를 두 번 부른
 * 때가 여기에 든다. 서버가 멈춰 같은 방문을 다시 돌 때는 그 방문의 출력이 아직 없어 앞 방문의 출력을 다시 읽는다.
 */

/** 노드가 끝난 출력의 `meta` 에 싣는 키. 이 실행에서 노드가 마지막으로 쓴 요청 건 번호다. */
export const OPENED_CASE_COUNT_FIELD = 'openedCaseCount';

/** runner 가 매기는 요청 건 ID(`c<번호>`) */
const CASE_ID = /^c(\d+)$/;

/**
 * 이 노드가 이 실행에서 마지막으로 쓴 요청 건 번호. 처음 들어왔으면 0 이다.
 *
 * 쓰기 호출의 실행 키에 요청 건 번호가 들어가므로 새 방문은 이 번호 다음부터 매긴다. 번호를 남기기 전 버전이 저장한
 * 출력에는 값이 없어 그 출력의 요청 건 목록에서 가장 큰 번호를 쓴다.
 */
export function openedCaseCountBefore(context: ExecutionContext): number {
  const previous = previousOutputOf(context);
  if (!previous) return 0;
  return (
    nonNegativeIntOf(recordOf(previous.meta)?.[OPENED_CASE_COUNT_FIELD]) ??
    largestCaseNumber(resultOf(previous)?.cases)
  );
}

/**
 * 읽을 수 없는 체크포인트의 runner 상태에서 요청 건 번호만 꺼낸다. 번호까지 읽을 수 없으면 0 이다. 노드를 끝낼 때
 * 이 번호를 넘기지 않으면 다음 방문의 쓰기가 앞 방문의 실행 키와 겹친다.
 */
export function openedCaseCountOfState(state: unknown): number {
  return nonNegativeIntOf(recordOf(recordOf(state)?.counters)?.caseSeq) ?? 0;
}

function largestCaseNumber(cases: unknown): number {
  if (!Array.isArray(cases)) return 0;
  let largest = 0;
  for (const item of cases as unknown[]) {
    const id = recordOf(item)?.caseId;
    const match = typeof id === 'string' ? CASE_ID.exec(id) : null;
    const number = match ? Number(match[1]) : 0;
    if (Number.isSafeInteger(number)) largest = Math.max(largest, number);
  }
  return largest;
}
