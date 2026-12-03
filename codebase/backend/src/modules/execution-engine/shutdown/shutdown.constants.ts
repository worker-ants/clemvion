/**
 * W-18 fix (SUMMARY#W-18): DEFAULT_GRACE_MS 상수를 module + service
 * 양쪽에서 중복 선언하던 것을 단일 파일로 통일.
 *
 * 스펙: CLE-EXEC-RECOVERY-SHUTDOWN 「안전 종료」.
 *
 * 이 파일은 import 가 없어야 한다. `workflow-errors.ts` 가 이 상수를 가져다 쓰므로 여기에 import 를 더하면
 * 에러 모듈과 순환할 수 있다.
 */
export const DEFAULT_GRACE_MS = 30_000;

/** DiscoveryService 가 배선되지 않았을 때 종료 처리가 남기는 경고. 서비스와 테스트가 같은 문구를 쓴다. */
export const DISCOVERY_NOT_WIRED_WARNING =
  'Graceful shutdown: DiscoveryService is not wired; BullMQ workers will not be paused or force-closed';

/**
 * 안전 종료가 끊은 실행 행의 `error.message`. 유예 시간 만료의 일괄 UPDATE 와 엔진의 abort 경로
 * (`ServerShutdownInterruptedError`)가 같은 문구를 쓴다.
 */
export const SHUTDOWN_INTERRUPTED_EXECUTION_MESSAGE =
  'Execution interrupted by server shutdown (SIGTERM grace period elapsed)';
