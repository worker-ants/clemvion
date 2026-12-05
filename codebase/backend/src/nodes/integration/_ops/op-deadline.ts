import { isAbortErrorLike } from '../../core/abort-error.util.js';

/**
 * 호출자 시한 판정([CLE-NODE-INT-COMMON-OPS] 「결과와 에러」). 중단 이유의 이름이 `TimeoutError` 면 호출자가 건
 * 시한이고 그 밖이면 취소다. 실행 층의 operation 경로와 HTTP 전송 경로가 같이 쓴다.
 */

/** 이름이 `TimeoutError` 인 이유로 끊긴 신호인지. 호출자가 건 시한이다. */
export function isDeadlineSignal(signal: AbortSignal | undefined): boolean {
  if (!signal?.aborted) return false;
  const reason: unknown = signal.reason;
  return (
    typeof reason === 'object' &&
    reason !== null &&
    (reason as { name?: unknown }).name === 'TimeoutError'
  );
}

/** `err` 가 호출자 시한으로 끊긴 데서 나온 예외인지. 클라이언트는 중단을 `AbortError` 로 던진다. */
export function isDeadlineInterruption(
  err: unknown,
  signal: AbortSignal | undefined,
): boolean {
  return (
    isDeadlineSignal(signal) &&
    (isAbortErrorLike(err) || err === signal?.reason)
  );
}

/** 호출자 시한으로 끊긴 실패의 문구. 서비스 어댑터 경로와 HTTP 전송 경로가 함께 쓴다. */
export function deadlineMessage(label: string): string {
  return `${label} call stopped by the caller deadline`;
}
