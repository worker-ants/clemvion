/**
 * 통합 노드가 돌려줄 에러 코드를 실어 던지는 예외. 공통 코드는
 * [통합 노드 에러 「공통 에러 코드」](CLE-NODE-INT-COMMON-ERROR#공통-에러-코드)가 정본이다.
 *
 * `integration-handler-base.ts` 가 다시 내보낸다. 이 파일에 따로 둔 것은 통합 operation 실행 층(`_ops/`)이
 * 핸들러 베이스를 import 하지 않고 이 클래스를 쓰게 하려는 것이다. 베이스는 실행 층의 규칙을 부른다.
 */
export class IntegrationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'IntegrationError';
  }
}
