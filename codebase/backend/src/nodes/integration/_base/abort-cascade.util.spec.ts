import {
  isUpstreamAbort,
  linkUpstreamAbort,
  waitUnlessAborted,
} from './abort-cascade.util.js';

// [노드 취소 「fetch 자체 타임아웃과의 연쇄」](CLE-EXEC-CANCEL-NODES#fetch-자체-타임아웃과의-연쇄) — the helper HTTP Request ·
// Cafe24 · MakeShop share to wire the execution's `context.abortSignal` into the
// controller each call already owns for its own timeout.
describe('linkUpstreamAbort', () => {
  it('returns a no-op and leaves the controller alone when there is no upstream', () => {
    const controller = new AbortController();
    const unlink = linkUpstreamAbort(controller, undefined);
    expect(controller.signal.aborted).toBe(false);
    expect(() => unlink()).not.toThrow();
  });

  it('aborts the controller immediately when upstream is ALREADY aborted', () => {
    // A listener added to an aborted signal never fires, so this branch is the
    // only thing that stops the request when cancellation landed first.
    const upstream = new AbortController();
    upstream.abort();
    const controller = new AbortController();
    linkUpstreamAbort(controller, upstream.signal);
    expect(controller.signal.aborted).toBe(true);
  });

  it('aborts the controller when upstream fires later', () => {
    const upstream = new AbortController();
    const controller = new AbortController();
    linkUpstreamAbort(controller, upstream.signal);
    expect(controller.signal.aborted).toBe(false);
    upstream.abort();
    expect(controller.signal.aborted).toBe(true);
  });

  it('unlink removes the listener — a later upstream abort no longer reaches the controller', () => {
    // The leak this helper exists to close: a request that SUCCEEDS never
    // aborts its own controller, so cleanup hung off that controller's abort
    // event never ran and every call left a listener on the execution-wide
    // signal.
    const upstream = new AbortController();
    const controller = new AbortController();
    const unlink = linkUpstreamAbort(controller, upstream.signal);
    unlink();
    upstream.abort();
    expect(controller.signal.aborted).toBe(false);
  });

  it('does not accumulate listeners across repeated link/unlink cycles', () => {
    // Observed through the listener calls, not timing: the commerce clients
    // recurse on 429/401, so each attempt links again.
    const upstream = new AbortController();
    const add = jest.spyOn(upstream.signal, 'addEventListener');
    const remove = jest.spyOn(upstream.signal, 'removeEventListener');
    const attempts = [0, 1, 2];
    attempts.forEach(() => {
      const unlink = linkUpstreamAbort(new AbortController(), upstream.signal);
      unlink();
    });
    expect(add).toHaveBeenCalledTimes(3);
    expect(remove).toHaveBeenCalledTimes(3);
    // Each removal names the exact function that was added.
    attempts.forEach((i) => {
      expect(remove.mock.calls[i][1]).toBe(add.mock.calls[i][1]);
    });
  });

  it('does not touch an upstream that was already aborted', () => {
    const upstream = new AbortController();
    upstream.abort();
    const add = jest.spyOn(upstream.signal, 'addEventListener');
    const unlink = linkUpstreamAbort(new AbortController(), upstream.signal);
    unlink();
    expect(add).not.toHaveBeenCalled();
  });
});

describe('isUpstreamAbort', () => {
  const abortError = () =>
    Object.assign(new Error('aborted'), { name: 'AbortError' });

  it('is true for an AbortError while upstream is aborted', () => {
    const upstream = new AbortController();
    upstream.abort();
    expect(isUpstreamAbort(abortError(), upstream.signal)).toBe(true);
  });

  it('is false for an AbortError while upstream is still open — the LOCAL timeout aborted it', () => {
    const upstream = new AbortController();
    expect(isUpstreamAbort(abortError(), upstream.signal)).toBe(false);
  });

  it('is false for an AbortError when there is no upstream at all', () => {
    expect(isUpstreamAbort(abortError(), undefined)).toBe(false);
  });

  it('is false for a non-abort error even when upstream is aborted', () => {
    // Only a real AbortError counts — an unrelated failure that happens to
    // land after cancellation keeps its own mapping.
    const upstream = new AbortController();
    upstream.abort();
    expect(
      isUpstreamAbort(new TypeError('fetch failed'), upstream.signal),
    ).toBe(false);
    expect(isUpstreamAbort('AbortError', upstream.signal)).toBe(false);
    expect(isUpstreamAbort(null, upstream.signal)).toBe(false);
  });

  it('recognises an AbortError from another realm by name', () => {
    // A real `fetch` rejects with a DOMException; under jest's VM sandbox it may
    // not satisfy `instanceof Error`. The engine's `isAbortError` duck-types on
    // `name` for the same reason, so the two must agree.
    const upstream = new AbortController();
    upstream.abort();
    const foreign = { name: 'AbortError', message: 'aborted' };
    expect(foreign instanceof Error).toBe(false);
    expect(isUpstreamAbort(foreign, upstream.signal)).toBe(true);
  });

  it('is true for the error a real aborted signal produces', () => {
    const upstream = new AbortController();
    upstream.abort();
    let thrown: unknown;
    try {
      upstream.signal.throwIfAborted();
    } catch (err) {
      thrown = err;
    }
    expect(isUpstreamAbort(thrown, upstream.signal)).toBe(true);
  });
});

// NERV Task CLE-T-PBBFHJ — the two waits between fetches (the 429 back-off sleep
// and the token refresh wait) used to ignore the signal, so a cancellation that
// landed during them only took effect after the wait ran out.
describe('waitUnlessAborted', () => {
  it('passes the work through unchanged when there is no upstream', async () => {
    await expect(
      waitUnlessAborted(Promise.resolve(7), undefined),
    ).resolves.toBe(7);
    await expect(
      waitUnlessAborted(Promise.reject(new Error('boom')), undefined),
    ).rejects.toThrow('boom');
  });

  it('resolves with the work when upstream stays open, and removes its listener', async () => {
    const upstream = new AbortController();
    const remove = jest.spyOn(upstream.signal, 'removeEventListener');
    await expect(
      waitUnlessAborted(Promise.resolve('done'), upstream.signal),
    ).resolves.toBe('done');
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    // A later abort must not reach a wait that already finished.
    upstream.abort();
  });

  it('passes the work rejection through when upstream stays open', async () => {
    const upstream = new AbortController();
    await expect(
      waitUnlessAborted(
        Promise.reject(new Error('refresh failed')),
        upstream.signal,
      ),
    ).rejects.toThrow('refresh failed');
  });

  it('rejects with an upstream AbortError as soon as upstream aborts, without waiting for the work', async () => {
    const upstream = new AbortController();
    let settleWork!: () => void;
    const work = new Promise<void>((resolve) => {
      settleWork = resolve;
    });
    const waiting = waitUnlessAborted(work, upstream.signal);
    upstream.abort();
    const err = await waiting.then(
      () => null,
      (err_: unknown) => err_,
    );
    expect(isUpstreamAbort(err, upstream.signal)).toBe(true);
    settleWork();
  });

  it('rejects at once when upstream is ALREADY aborted', async () => {
    const upstream = new AbortController();
    upstream.abort();
    const err = await waitUnlessAborted(
      new Promise(() => {}),
      upstream.signal,
    ).then(
      () => null,
      (err_: unknown) => err_,
    );
    expect(isUpstreamAbort(err, upstream.signal)).toBe(true);
  });

  it('does not leave an unhandled rejection when the abandoned work fails later', async () => {
    const upstream = new AbortController();
    let failWork!: (e: Error) => void;
    const work = new Promise<void>((_, reject) => {
      failWork = reject;
    });
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const waiting = waitUnlessAborted(work, upstream.signal);
      upstream.abort();
      await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
      failWork(new Error('late failure'));
      await new Promise((r) => setImmediate(r));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
