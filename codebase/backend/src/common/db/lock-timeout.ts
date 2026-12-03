import type { EntityManager } from 'typeorm';

/** `lock_timeout` 하한 — 0 은 «무제한» 이라 상한을 두려는 의도와 정반대가 된다. */
const MIN_LOCK_TIMEOUT_MS = 1;
/** `lock_timeout` 상한. 이보다 오래 기다릴 바엔 무한 대기와 구분이 없다. */
const MAX_LOCK_TIMEOUT_MS = 60_000;

/**
 * `SET LOCAL lock_timeout` 문자열에 **안전하게 보간할 수 있는 정수**로 좁힌다.
 *
 * `Math.trunc` 만으로는 부족하다 — `Math.trunc(NaN)` 은 `NaN`, `Math.trunc(Infinity)` 는
 * `Infinity` 라 그대로 `'NaNms'` · `'Infinityms'` 가 SQL 에 실린다. 음수도 마찬가지로
 * postgres 가 거부한다.
 *
 * **유한하지 않으면 clamp 하지 않고 던진다.** `NaN` 을 조용히 1ms 로 만들면 삭제 경로가
 * «왜인지 늘 타임아웃» 하는 상태가 되고, 그건 이 상수가 막으려던 «조용한 실패» 그 자체다.
 * 범위를 벗어난 **유한한** 값은 의도가 분명하므로 clamp 한다.
 */
function toLockTimeoutMs(value: number): number {
  if (!Number.isFinite(value)) {
    throw new Error(
      `setLocalLockTimeout: timeoutMs 는 유한한 수여야 한다 (받은 값: ${String(value)})`,
    );
  }
  return Math.min(
    Math.max(Math.trunc(value), MIN_LOCK_TIMEOUT_MS),
    MAX_LOCK_TIMEOUT_MS,
  );
}

/**
 * 이 트랜잭션의 **모든** 락 대기에 상한을 건다(`SET LOCAL lock_timeout`). 트랜잭션이 끝나면 풀린다.
 *
 * 트리거 · 워크플로우 · 워크스페이스 삭제 경로(`runDeleteAfterExternalRelease`), 사용자 행 잠금, 멤버 나가기,
 * 커머스 설치 대기 행 잠금이 쓴다. 넘기면 `55P03` 으로 트랜잭션이 실패하고 전역 예외 필터가 503
 * `SERVICE_UNAVAILABLE` 로 낸다(`pg-error.ts` 의 `isPostgresLockNotAvailable`). 파라미터 바인딩이 안 되는 자리라 값의
 * 형태를 {@link toLockTimeoutMs} 가 보장한다.
 */
export async function setLocalLockTimeout(
  manager: Pick<EntityManager, 'query'>,
  timeoutMs: number,
): Promise<void> {
  await manager.query(
    `SET LOCAL lock_timeout = '${toLockTimeoutMs(timeoutMs)}ms'`,
  );
}
