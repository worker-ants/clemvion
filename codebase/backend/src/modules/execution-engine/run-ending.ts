import { rethrowAwaitedChildAbort } from './awaited-child';
import { rethrowSubWorkflowTimeout } from './sub-workflow-timeout';

/**
 * 실행 신호가 부른 쪽의 중단으로 끊겼으면 그 이유를 던진다. 아니면 아무것도 하지 않는다. 부른 쪽의 중단은 동기 서브
 * 워크플로우의 시간 한도(REQ-SUBWF-012)와 결과를 기다리던 쪽의 그만 기다림(CLE-EXEC-AWAIT)이다.
 *
 * 컨테이너 executor 는 항목 에러 정책을 적용하기 전에 부른다. 새 컨테이너 executor 를 더해도 같다. 흡수하면 끊긴 뒤에도
 * 남은 아이템 · 분기를 계속 돈다.
 *
 * 에러의 종류로 가르는 판정은 `endsRunBeforeErrorPolicy`(`workflow-errors.ts`)에 있다.
 */
export function rethrowCallerAbort(signal: AbortSignal | undefined): void {
  rethrowSubWorkflowTimeout(signal);
  rethrowAwaitedChildAbort(signal);
}
