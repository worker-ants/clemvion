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

/**
 * 약속(Promise) 하나에 상한을 거는 일반 유틸이다. 신호(AbortSignal)를 받지 않는 호출에 쓴다. 원래 작업은
 * 취소하지 않으므로 상한이 지나도 호출은 뒤에서 계속 돌 수 있고, 자원 정리는 둘러싼 코드(예:
 * `session.close()`)가 맡는다.
 *
 * 상한이 지나면 {@link TimeoutError} 로 거부하고 타이머를 정리한다. 상한 뒤에 원래 약속이 늦게 거부되면
 * 그 거부는 이미 정해진 결과를 바꾸지 못하고 처리된 것으로 끝난다(처리되지 않은 거부로 새지 않는다).
 *
 * 취소 신호로 실제 요청을 끊어야 하면 `modules/llm/utils/with-timeout.util.ts` 의 `withAbortTimeout` 을
 * 쓴다.
 */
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
