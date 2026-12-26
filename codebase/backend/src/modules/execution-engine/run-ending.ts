import { rethrowAwaitedChildAbort } from './awaited-child';
import { rethrowSubWorkflowTimeout } from './sub-workflow-timeout';
import {
  ExecutionCancelledError,
  ExecutionInterruptedError,
  InputWaitEndSignal,
} from './workflow-errors';

/**
 * 컨테이너의 항목 에러 정책과 노드 경계가 함께 쓰는 「실행을 끝내야 하는가」 판정이다. 끝내야 하는 까닭이 늘면 여기에 더한다.
 */

/**
 * 실행 신호가 부른 쪽의 중단으로 끊겼으면 그 이유를 던진다. 아니면 아무것도 하지 않는다. 부른 쪽의 중단은 동기 서브
 * 워크플로우의 시간 한도(REQ-SUBWF-012)와 결과를 기다리던 쪽의 그만 기다림(CLE-EXEC-AWAIT)이다.
 *
 * 컨테이너 executor 는 항목 에러 정책을 적용하기 전에 부른다. 새 컨테이너 executor 를 더해도 같다. 흡수하면 끊긴 뒤에도
 * 남은 아이템 · 분기를 계속 돈다.
 */
export function rethrowCallerAbort(signal: AbortSignal | undefined): void {
  rethrowSubWorkflowTimeout(signal);
  rethrowAwaitedChildAbort(signal);
}

/**
 * 컨테이너의 항목 에러 정책이 흡수하지 않고 다시 던지는 에러인가. 사용자 취소 · 서버 쪽 중단([노드 취소] 규칙 23) ·
 * 입력을 기다릴 수 없는 자식 실행의 입력 대기(CLE-EXEC-AWAIT)다.
 */
export function endsRunBeforeErrorPolicy(err: unknown): boolean {
  return (
    err instanceof ExecutionCancelledError ||
    err instanceof ExecutionInterruptedError ||
    err instanceof InputWaitEndSignal
  );
}
