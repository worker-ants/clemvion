import { Logger } from '@nestjs/common';

/**
 * 채팅 채널 프로바이더 클라이언트 spec 이 함께 쓰는 fetch 교체 헬퍼(NERV Task `CLE-T-7SV4PQ`).
 *
 * 클라이언트는 세 번 시도하고 그 사이 1초 · 2초를 기다린다. 이 시간을 모두 넘기는 가짜 시간이다.
 */
export const CLIENT_RETRY_BACKOFF_MS = 10_000;

/** {@link withMockedFetch} 의 결과. */
export interface MockedFetchRun<T> {
  result: T;
  /** `Logger.warn` 에 넘어간 인자. 스파이를 되돌리기 전에 복사했다. */
  warnCalls: unknown[][];
}

/**
 * `global.fetch` 를 `fetchMock` 으로 바꾸고 가짜 타이머와 `Logger.warn` 스파이를 켠 채 `run` 을
 * 부른다. 재시도 백오프({@link CLIENT_RETRY_BACKOFF_MS})를 흘려 결과를 기다린다. 끝나면(실패해도)
 * fetch · 타이머 · 스파이를 되돌린다.
 *
 * `mockRestore` 는 기록된 호출도 지우므로 warn 인자는 되돌리기 전에 복사해 돌려준다.
 */
export async function withMockedFetch<T>(
  fetchMock: jest.Mock,
  run: () => Promise<T>,
): Promise<MockedFetchRun<T>> {
  const original = global.fetch;
  global.fetch = fetchMock;
  jest.useFakeTimers();
  const warn = jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
  try {
    const pending = run();
    await jest.advanceTimersByTimeAsync(CLIENT_RETRY_BACKOFF_MS);
    const result = await pending;
    return {
      result,
      warnCalls: warn.mock.calls.map((call: unknown[]) => [...call]),
    };
  } finally {
    warn.mockRestore();
    jest.useRealTimers();
    global.fetch = original;
  }
}

/** 모든 fetch 호출이 `rejection` 으로 거부되는 {@link withMockedFetch}. */
export function withRejectingFetch<T>(
  rejection: unknown,
  run: () => Promise<T>,
): Promise<MockedFetchRun<T>> {
  return withMockedFetch(jest.fn().mockRejectedValue(rejection), run);
}

/**
 * 기록된 호출 인자 어디에도 비밀 조각(`parts`)이 없다. 호출이 하나도 없으면 실패한다. 아무것도 보지
 * 않고 통과하는 단언이 되지 않게 하려는 것이다.
 */
export function expectNoSecretInCalls(
  calls: ReadonlyArray<readonly unknown[]>,
  parts: readonly string[],
): void {
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    const line = call.map(String).join(' ');
    for (const part of parts) expect(line).not.toContain(part);
  }
}
