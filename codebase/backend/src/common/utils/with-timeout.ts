/**
 * Wrap a Promise with a soft deadline. The underlying operation is NOT
 * cancelled — for transports that don't accept an AbortSignal we accept that
 * the call may continue running in the background until the surrounding code
 * (e.g. `session.close()`) tears down the resource.
 *
 * 약속(Promise) 하나에 상한을 거는 일반 유틸이다. MCP 클라이언트 · 도구, SSE 전송, Redis throttler,
 * 채팅 채널 listener bus 처럼 신호(AbortSignal)를 받지 않는 호출에 쓴다. 상한이 지나면 {@link TimeoutError}
 * 로 거부하고 타이머를 정리한다. 상한 뒤에 원래 약속이 늦게 거부되면 그 거부는 이미 정해진 결과를 바꾸지
 * 못하고 처리된 것으로 끝난다(처리되지 않은 거부로 새지 않는다).
 *
 * 취소 신호로 실제 요청을 끊어야 하면 `modules/llm/utils/with-timeout.util.ts` 의 `withAbortTimeout` 을
 * 쓴다.
 */
/**
 * Thrown when a {@link withTimeout} deadline elapses. A distinct class lets
 * callers classify timeout-vs-other-failure robustly (e.g. mapping to
 * `MCP_TIMEOUT` vs `MCP_CONNECT_FAILED`) without matching on the message string.
 * Still an `Error` subclass, so existing `instanceof Error` / message-based
 * handling is unaffected.
 */
export class TimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} timed out after ${ms}ms`);
    this.name = 'TimeoutError';
  }
}

export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(label, ms)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}
