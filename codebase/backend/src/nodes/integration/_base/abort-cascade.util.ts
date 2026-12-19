/**
 * Upstream cancellation wiring shared by the integration nodes that own a
 * per-request `AbortController` (HTTP Request · Cafe24 · MakeShop).
 *
 * [노드 취소 「fetch 자체 타임아웃과의 연쇄」](CLE-EXEC-CANCEL-NODES#fetch-자체-타임아웃과의-연쇄): the request keeps its own
 * controller for its timeout and the execution's `context.abortSignal` is
 * linked into it, so either one stops the request. The listener on the
 * execution-wide signal must be removed when the request settles; a request
 * that succeeds never aborts its own controller, so cleanup hung off that
 * controller's abort event leaks one listener per call.
 */
import { isAbortErrorLike } from '../../core/abort-error.util.js';

const noop = (): void => {};

/**
 * Aborts `controller` when `upstream` aborts and returns the function that
 * removes the listener. Call it in a `finally`. An upstream that is already
 * aborted aborts the controller immediately and adds no listener.
 *
 * The caller decides when the listener comes off, and that is also how far a
 * cancellation reaches. All three callers unlink only after the response body
 * has been read, so a cancellation during the body read still aborts the read.
 */
export function linkUpstreamAbort(
  controller: AbortController,
  upstream: AbortSignal | undefined,
): () => void {
  if (!upstream) return noop;
  if (upstream.aborted) {
    controller.abort();
    return noop;
  }
  const onAbort = (): void => controller.abort();
  upstream.addEventListener('abort', onAbort, { once: true });
  return () => upstream.removeEventListener('abort', onAbort);
}

/**
 * True when `err` is an AbortError caused by the execution's signal aborting.
 * The caller rethrows it and the engine decides the node status: `failed` when
 * the server cut the execution off (shutdown or the workflow time limit,
 * tagged on `upstream.reason`), `cancelled` otherwise
 * ([노드 취소](CLE-EXEC-CANCEL#취소-에러-분류) rules 19 and 23). An AbortError while `upstream` is still
 * open came from the request's own timeout and keeps the caller's
 * transport-failure mapping.
 *
 * Unlike the engine's `isAbortError`, which looks at the error alone, this also
 * requires `upstream` to be aborted. Using `isAbortError` here would classify
 * the request's own timeout as a cancellation.
 */
export function isUpstreamAbort(
  err: unknown,
  upstream: AbortSignal | undefined,
): boolean {
  return isAbortErrorLike(err) && upstream?.aborted === true;
}

/**
 * Waits for `work` but gives up as soon as `upstream` aborts, rejecting with an
 * `AbortError` that `isUpstreamAbort` classifies as a cancellation.
 *
 * Cafe24 · MakeShop use it for the two waits that sit between requests and
 * have no `fetch` to cancel: the 429 back-off sleep and the token refresh wait
 * ([노드 취소 「fetch 자체 타임아웃과의 연쇄」](CLE-EXEC-CANCEL-NODES#fetch-자체-타임아웃과의-연쇄), NERV Task `CLE-T-PBBFHJ`).
 * Without it a cancellation that lands during the wait takes effect only when
 * the wait runs out, up to `Retry-After` seconds later.
 *
 * `work` itself is NOT cancelled. It keeps running and its later outcome is
 * dropped (a rejection is swallowed so it cannot become an unhandled
 * rejection). That is the point for the refresh wait: other callers may be
 * waiting on the same refresh job. An injected sleep therefore needs no signal
 * of its own; the race happens here.
 */
export function waitUnlessAborted<T>(
  work: Promise<T>,
  upstream: AbortSignal | undefined,
): Promise<T> {
  if (!upstream) return work;
  if (upstream.aborted) {
    work.catch(noop);
    return Promise.reject(newAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      work.catch(noop);
      reject(newAbortError());
    };
    upstream.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        upstream.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        upstream.removeEventListener('abort', onAbort);
        // Pass the work's own rejection through unchanged, whatever it is.
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        reject(err);
      },
    );
  });
}

/** The same error `fetch` throws when its signal aborts. */
function newAbortError(): Error {
  return new DOMException('This operation was aborted', 'AbortError');
}
