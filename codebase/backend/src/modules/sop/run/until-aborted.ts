/**
 * `work` 와 신호 중단 가운데 먼저 끝나는 쪽. 신호가 먼저면 `'aborted'` 다. 버려도 상태가 바뀌지 않는
 * 일(모델 호출, 읽기)에 쓴다. 버려진 `work` 의 거절은 `Promise.race` 가 받아 처리되지 않은 거절로 남지 않는다.
 *
 * `modules/mcp/mcp-interrupt.ts` 의 같은 이름 함수와는 뜻이 달라 합치지 않았다. 그쪽은 일을 시작하는 함수를 받아 이미
 * 끊긴 신호면 시작하지 않는다. 신호가 끊기면 그 이유를 던지고 늦게 온 결과는 따로 넘긴다(연결을 닫는 데 쓴다).
 */
export async function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T | 'aborted'> {
  if (!signal) return work;
  let onAbort = (): void => undefined;
  const aborted = new Promise<'aborted'>((resolve) => {
    onAbort = () => resolve('aborted');
  });
  signal.addEventListener('abort', onAbort, { once: true });
  // `work` 를 만드는 동안 끊긴 신호는 이벤트를 다시 내지 않는다.
  if (signal.aborted) onAbort();
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
