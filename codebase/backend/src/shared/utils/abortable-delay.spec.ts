import { getEventListeners } from 'node:events';
import { abortableDelay } from './abortable-delay';

describe('abortableDelay', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('waits for the given time and leaves no listener on the signal', async () => {
    const { signal } = new AbortController();
    const done = jest.fn();
    void abortableDelay(1_000, signal).then(done);
    await jest.advanceTimersByTimeAsync(999);
    expect(done).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledTimes(1);
    expect(getEventListeners(signal, 'abort')).toHaveLength(0);
  });

  it('ends at once and clears the timer when the signal aborts', async () => {
    const controller = new AbortController();
    const done = jest.fn();
    void abortableDelay(60_000, controller.signal).then(done);
    controller.abort();
    await jest.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('starts no timer when the signal is already aborted', async () => {
    await abortableDelay(60_000, AbortSignal.abort());
    expect(jest.getTimerCount()).toBe(0);
  });
});
