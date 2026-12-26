import { TimeoutError } from '../../common/utils/with-timeout';

/**
 * MCP 요청을 끊는 두 가지(단계 한도 · 호출자 신호)를 신호 하나로 합친다. SDK 는 신호로 끊긴 요청과 서버가 돌려준
 * JSON-RPC 에러를 같은 클래스 · 같은 코드(`McpError -32001`)로 던진다. 그래서 호출자는 예외 모양 대신 이 신호의 상태를 본다.
 */
export interface StageInterrupt {
  /** 한도가 지나면 이유가 `TimeoutError`, 호출자가 끊으면 이유가 호출자 신호의 이유다. */
  readonly signal: AbortSignal;
  /** 타이머와 호출자 신호의 청취를 치운다. 단계가 끝나면 늘 부른다. */
  dispose(): void;
}

export function stageInterrupt(
  label: string,
  ms: number,
  caller: AbortSignal | undefined,
): StageInterrupt {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new TimeoutError(label, ms)),
    ms,
  );
  const onCallerAbort = () => controller.abort(caller?.reason);
  if (caller?.aborted) onCallerAbort();
  else caller?.addEventListener('abort', onCallerAbort, { once: true });
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      caller?.removeEventListener('abort', onCallerAbort);
    },
  };
}

/**
 * `run` 의 결과를 기다리다가 신호가 끊기면 신호의 이유로 거부한다. 이미 끊긴 신호면 `run` 을 부르지 않는다. `run` 이 하던
 * 일은 멈추지 않으므로 자원 정리는 호출자가 한다. 늦게 온 결과가 있으면 `onLate` 로 넘긴다.
 */
export function untilAborted<T>(
  run: () => Promise<T>,
  signal: AbortSignal | undefined,
  onLate?: (value: T) => void,
): Promise<T> {
  if (!signal) return run();
  return new Promise<T>((resolve, reject) => {
    // 취소 이유는 호출자가 정한 값이라 바꾸지 않고 그대로 던진다.
    const stop = () => reject(signal.reason as Error);
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener('abort', stop, { once: true });
    run()
      .then((value) => {
        if (signal.aborted) onLate?.(value);
        resolve(value);
      }, reject)
      .finally(() => signal.removeEventListener('abort', stop));
  });
}
