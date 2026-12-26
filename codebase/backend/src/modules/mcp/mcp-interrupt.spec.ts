import { TimeoutError } from '../../common/utils/with-timeout';
import { stageInterrupt, untilAborted } from './mcp-interrupt';

/** 신호에 남은 `abort` 청취자 수를 센다. */
function countListeners(signal: AbortSignal): () => number {
  let count = 0;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  jest.spyOn(signal, 'addEventListener').mockImplementation((...args) => {
    count++;
    add(...(args as Parameters<typeof add>));
  });
  jest.spyOn(signal, 'removeEventListener').mockImplementation((...args) => {
    count--;
    remove(...(args as Parameters<typeof remove>));
  });
  return () => count;
}

describe('stageInterrupt', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('한도가 지나면 TimeoutError 로 끊는다', () => {
    const { signal } = stageInterrupt('connect', 100, undefined);
    jest.advanceTimersByTime(99);
    expect(signal.aborted).toBe(false);
    jest.advanceTimersByTime(1);
    expect(signal.reason).toBeInstanceOf(TimeoutError);
  });

  it.each(['앞서', '도중에'])(
    '호출자가 %s 끊으면 호출자의 이유로 끊는다',
    (when) => {
      const caller = new AbortController();
      const reason = new DOMException('stop', 'AbortError');
      if (when === '앞서') caller.abort(reason);
      const { signal } = stageInterrupt('connect', 100, caller.signal);
      if (when === '도중에') caller.abort(reason);
      expect(signal.reason).toBe(reason);
    },
  );

  it('치우면 타이머와 호출자 신호의 청취를 남기지 않는다', () => {
    const caller = new AbortController();
    const listeners = countListeners(caller.signal);
    const stage = stageInterrupt('connect', 100, caller.signal);
    expect([jest.getTimerCount(), listeners()]).toEqual([1, 1]);
    stage.dispose();
    expect([jest.getTimerCount(), listeners()]).toEqual([0, 0]);
  });
});

describe('untilAborted', () => {
  const reason = new DOMException('stop', 'AbortError');

  it('이미 끊긴 신호면 시작하지 않는다', async () => {
    const run = jest.fn();
    await expect(untilAborted(run, AbortSignal.abort(reason))).rejects.toBe(
      reason,
    );
    expect(run).not.toHaveBeenCalled();
  });

  it('끊긴 뒤에 온 결과는 onLate 로 넘긴다', async () => {
    const controller = new AbortController();
    const onLate = jest.fn();
    let finish: (value: string) => void = () => undefined;
    const pending = untilAborted(
      () => new Promise<string>((resolve) => (finish = resolve)),
      controller.signal,
      onLate,
    );
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(onLate).not.toHaveBeenCalled();
    finish('session');
    await new Promise((resolve) => setImmediate(resolve));
    expect(onLate.mock.calls).toEqual([['session']]);
  });

  it.each([
    ['결과', () => Promise.resolve('session')],
    ['실패', () => Promise.reject(new Error('refused'))],
  ])('%s 는 그대로 돌려주고 청취를 치운다', async (_name, run) => {
    const { signal } = new AbortController();
    const listeners = countListeners(signal);
    const onLate = jest.fn();
    const settle = (promise: Promise<string>) =>
      promise.catch((err: Error) => err.message);
    expect(await settle(untilAborted(run, signal, onLate))).toBe(
      await settle(run()),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(listeners()).toBe(0);
    expect(onLate).not.toHaveBeenCalled();
  });
});
