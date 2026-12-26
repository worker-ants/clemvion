// 근거: [워크플로우 호출 노드 「고객 식별」](CLE-NODE-SUBWF#고객-식별) REQ-SUBWF-005 · 006 · 007 · 009 · 032,
// [웹채팅 고객 식별](CLE-WEBCHAT-IDENTITY#트리거-출력-identity) REQ-WCIDENT-025

import { isPlainRecord } from '../../../common/utils/plain-record';
import type {
  ExecutionContext,
  TriggerExpressionData,
} from '../../../nodes/core/node-handler.interface';
import type { TriggerIdentity } from '../../../nodes/core/trigger-identity';
import { extractTriggerData } from '../expression/trigger-data.util';

/*
 * 서브 워크플로우 실행에는 최상위 `identity` 가 없다. `identity` 는 웹훅 어댑터가 웹채팅 시작 검증 결과로만 채우는 칸이고
 * (REQ-WCIDENT-025), 서브 워크플로우가 바깥 실행의 `identity` 를 이어받을지는 아직 정하지 않았다(CLE-NODE-SUBWF
 * 「미결 사항」). 정하기 전까지는 별도 자식 실행과 부모 실행 안의 동기 호출 모두 서브 워크플로우 안의 노드에
 * `identity` 를 보이지 않는다(동기 호출 포함은 CLE-T-T632E3 질문의 답이다). 이 파일의 함수들이 그 규칙을 맡는다.
 *
 * 읽는 규칙의 설명은 {@link triggerDataOf}(context 에서 읽기)와 {@link visibleTriggerIdentityOf}(실행 입력에서 읽기)
 * 두 JSDoc 에만 둔다. 다른 파일의 주석은 이 둘을 가리킨다. `ExecutionContext.triggerData` 를 {@link triggerDataOf}
 * 밖에서 직접 읽으면 저장소 가드 `repo-guards/__tests__/trigger-data-readers.spec.ts` 가 실패한다(CLE-T-8Y9B9S).
 */

/**
 * 서브 워크플로우에 넘길 입력을 만든다. 별도 자식 실행(`executeAsync` · `executeSync`)은 이 값을 실행 입력으로 저장하고,
 * 워크플로우 노드의 동기 호출(`executeInline`)은 안쪽 트리거 노드의 출력으로 쓴다.
 *
 * 입력 매핑 키나 매핑 없이 넘어온 앞 노드 출력에 `identity` 가 있어도 옮기지 않는다. `extractTriggerData` 는 `body` 나
 * `__triggerSource: 'webhook'` 가 있는 입력의 최상위 `identity` 를 모양만 보고 `$trigger.identity` 로 옮기므로, 여기서
 * 빼지 않으면 자식 실행의 SOP 에이전트 노드가 서명 검증을 거치지 않은 principal 을 받는다.
 *
 * 객체면 자기 열거 키만 새 객체로 옮긴다. 입력 매핑 키 `__proto__` 는 핸들러가 만든 입력의 프로토타입을 바꾸는데,
 * 프로토타입에 있는 `identity` · `body` 는 `extractTriggerData` 의 `in` 검사와 속성 읽기에 걸린다. 새 객체로 옮기면 그
 * 값이 따라오지 않는다. `identity` 밖의 키(`body` · `__triggerSource` 포함)는 값 그대로 둔다. 객체가 아니면 받은 값을
 * 그대로 돌려주고, 받은 값은 바꾸지 않는다.
 */
export function subWorkflowChildInput(input: unknown): unknown {
  if (!isPlainRecord(input)) return input;
  return Object.fromEntries(
    Object.entries(input).filter(([key]) => key !== 'identity'),
  );
}

/**
 * 지금 도는 노드가 보는 트리거 데이터(`$trigger` 와 SOP 에이전트 노드의 고객 식별이 읽는 값). 엔진 쪽 코드만 부른다.
 * 노드 핸들러는 `triggerData` 를 읽지 않으므로 고객 식별이 필요하면 {@link visibleTriggerIdentityOf} 를 쓴다.
 *
 * 서브 워크플로우 깊이(`recursionDepth` 1 이상)에서는 `identity` 를 뺀 사본을 돌려준다. 동기 호출은 부모 실행의
 * context 를 같이 쓰므로 `triggerData` 에 부모의 검증 결과가 남아 있다. 최상위 실행(깊이 0)은 받은 값 그대로다. 받은
 * 값은 바꾸지 않는다.
 *
 * 서브 워크플로우 안의 노드가 이 함수를 부르기 전에 엔진이 깊이를 올려 두는 곳:
 * - 동기 호출: `executeInline`
 * - 대기 뒤 재개: `driveCalledFrames`
 * - 마지막 턴 재시도: `RetryTurnService` 가 재개 상태를 짜기 전에
 * - 별도 자식 실행(`executeAsync` · `executeSync`): 자식 실행의 `Execution.recursionDepth`
 */
export function triggerDataOf(
  context: Pick<ExecutionContext, 'triggerData' | 'recursionDepth'>,
): TriggerExpressionData | undefined {
  const data = context.triggerData;
  if (!data || !('identity' in data) || !(context.recursionDepth > 0)) {
    return data;
  }
  const { identity: _identity, ...rest } = data;
  void _identity;
  return rest;
}

/**
 * 실행 입력 하나에서 지금 깊이의 노드가 볼 고객 식별(`identity`). 없으면 `undefined` 다.
 *
 * `$trigger.identity` 를 만드는 두 단계를 그대로 거친다. 실행 입력에서 웹훅 경로와 모양을 보는 `extractTriggerData` 와
 * 서브 워크플로우 깊이를 보는 {@link triggerDataOf} 다. 수동 트리거 노드의 `output.identity`(REQ-MANUAL-026)가 이
 * 함수로 고르므로 `$trigger.identity` · SOP 고객 식별과 기준이 갈라지지 않는다. 고른 값은 입력의 `identity` 객체
 * 그대로이고 받은 값은 바꾸지 않는다.
 *
 * 수동 · 스케줄 실행은 마커가 `webhook` 이 아니라서 값이 없다. 재실행도 값이 없다. 입력을 고쳐 재실행하면
 * (`inputOverride`) 마커가 `manual` 이고, 원본 입력 그대로 재실행하면 원본의 마커는 남지만 새 실행을 만들 때 최상위
 * `identity` 를 지운다(REQ-RERUN-056).
 */
export function visibleTriggerIdentityOf(
  input: unknown,
  recursionDepth: number,
): TriggerIdentity | undefined {
  return triggerDataOf({
    triggerData: extractTriggerData(input),
    recursionDepth,
  })?.identity;
}
