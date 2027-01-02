import {
  MakeshopApiClient,
  MakeshopAuthFailedError,
  MakeshopIncompleteCredentialsError,
  MakeshopRateLimitedError,
  MakeshopTransportFailedError,
  __resetMakeshopLocksForTesting,
} from './makeshop-api.client';
import type { Integration } from '../../../modules/integrations/entities/integration.entity';

type Mock = jest.Mock;

function makeIntegration(overrides: Partial<Integration> = {}): Integration {
  return {
    id: 'int-makeshop-1',
    workspaceId: 'ws-1',
    serviceType: 'makeshop',
    name: 'My MakeShop',
    authType: 'oauth2',
    credentials: {
      shop_uid: 'myshop',
      client_id: 'cid',
      client_secret: 'csecret',
      access_token: 'access-token-1',
      refresh_token: 'refresh-token-1',
      scopes: ['product.read'],
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    },
    scope: 'personal',
    status: 'connected',
    statusReason: null,
    tokenExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    ...overrides,
  } as Integration;
}

function makeJsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: {
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
}

/**
 * A response whose body never arrives until `signal` aborts, then rejects the
 * read with AbortError — what undici does when the request's controller fires
 * mid-body. `onRead` runs once the client has started reading.
 */
function makeBodyPendingResponse(
  signal: AbortSignal,
  onRead?: () => void,
  status = 200,
): Response {
  const res = new Response(null, { status });
  Object.defineProperty(res, 'text', {
    value: () =>
      new Promise<string>((_resolve, reject) => {
        const fail = () =>
          reject(
            Object.assign(new Error('body aborted'), { name: 'AbortError' }),
          );
        if (signal.aborted) return fail();
        signal.addEventListener('abort', fail, { once: true });
        onRead?.();
      }),
  });
  return res;
}

describe('MakeshopApiClient', () => {
  let client: MakeshopApiClient;
  let fetchMock: Mock;
  let sleepMock: Mock;
  let repo: { update: Mock; findOne: Mock };
  let dataSource: { transaction: Mock };
  let txFindOne: Mock;
  let txSave: Mock;

  beforeEach(() => {
    __resetMakeshopLocksForTesting();
    fetchMock = jest.fn();
    sleepMock = jest.fn().mockResolvedValue(undefined);
    repo = {
      update: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn(),
    };
    txFindOne = jest.fn();
    txSave = jest.fn().mockResolvedValue(undefined);
    dataSource = {
      transaction: jest
        .fn()
        .mockImplementation(
          async (cb: (manager: { getRepository: Mock }) => Promise<void>) => {
            const txRepo = { findOne: txFindOne, save: txSave };
            await cb({ getRepository: jest.fn().mockReturnValue(txRepo) });
          },
        ),
    };

    client = new MakeshopApiClient(
      repo as never,
      dataSource as never,
      fetchMock as unknown as typeof fetch,
      sleepMock as unknown as (ms: number) => Promise<void>,
    );
  });

  // spec/conventions/node-cancellation.md §4 — the cascade pattern, including
  // its already-aborted branch. (NOT §2.2: that section is about CPU-bound /
  // immediate nodes, which is not what an HTTP client is.)
  // The client already owns an AbortController for its per-call timeout; the
  // upstream `context.abortSignal` has to reach that controller so a cancelled
  // execution stops the in-flight HTTP call instead of waiting out the timeout.
  describe('abortSignal cascade (node-cancellation §4)', () => {
    it('does not accumulate upstream listeners across a 429 RETRY', async () => {
      // The actual cause of the leak this fix addresses: the retry path
      // RECURSES, so every completed attempt used to leave its listener behind
      // on the execution-wide signal. A single-call test cannot see that — and
      // the planned "extract a shared cascade helper" refactor could reintroduce
      // it by hoisting setup out of the recursion.
      //
      // Observed through both attempts' signals: after the call resolves,
      // aborting upstream must touch neither.
      const upstream = new AbortController();
      const seen: AbortSignal[] = [];
      const capture = (_url: string, init: RequestInit) => {
        seen.push(init.signal as AbortSignal);
      };
      fetchMock
        .mockImplementationOnce((u: string, i: RequestInit) => {
          capture(u, i);
          return Promise.resolve(
            makeJsonResponse(
              {},
              { status: 429, headers: { 'retry-after': '1' } },
            ),
          );
        })
        .mockImplementationOnce((u: string, i: RequestInit) => {
          capture(u, i);
          return Promise.resolve(makeJsonResponse({ list: [] }));
        });

      const integration = makeIntegration();
      await client.call(integration, {
        method: 'GET',
        path: 'product',
        signal: upstream.signal,
      });

      expect(seen).toHaveLength(2); // the retry really happened
      upstream.abort();
      expect(seen.map((s) => s.aborted)).toEqual([false, false]);
    });

    it('rethrows AbortError and does NOT count a network failure when the execution was cancelled', async () => {
      // Two contracts in one place, both broken by the naive cascade:
      //  · [노드 취소](CLE-EXEC-CANCEL#취소-에러-분류) rules 19 and 23 — the engine decides the node status
      //    (`cancelled`, or `failed` for a server-side abort) only if AbortError
      //    reaches it. Wrapping it in a transport error routes to `port:'error'`
      //    with `*_TRANSPORT_FAILED` instead.
      //  · a cancellation is NOT a network fault. Counting it lets three
      //    cancelled sibling branches (ParallelExecutor cancel-others-on-fail)
      //    demote a healthy integration to `error(network)`.
      const upstream = new AbortController();
      const abortErr = Object.assign(new Error('aborted'), {
        name: 'AbortError',
      });
      fetchMock.mockImplementationOnce(() => {
        upstream.abort();
        return Promise.reject(abortErr);
      });

      const integration = makeIntegration();
      await expect(
        client.call(integration, {
          method: 'GET',
          path: 'product',
          signal: upstream.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });

      // `update` is how recordNetworkFailure persists the counter.
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('still counts a network failure when the LOCAL timeout aborted the call', async () => {
      // The boundary: distinguishing the two abort sources is the whole point.
      // A timeout is a genuine transport fault and must keep its counter.
      const upstream = new AbortController(); // never fires
      const abortErr = Object.assign(new Error('timeout'), {
        name: 'AbortError',
      });
      fetchMock.mockRejectedValueOnce(abortErr);

      const integration = makeIntegration();
      await expect(
        client.call(integration, {
          method: 'GET',
          path: 'product',
          signal: upstream.signal,
        }),
      ).rejects.toBeInstanceOf(MakeshopTransportFailedError);
      expect(repo.update).toHaveBeenCalled();
    });

    it('removes the upstream listener when the call SUCCEEDS', async () => {
      // The cleanup used to hang off `controller.signal`'s abort event, which
      // never fires on success — so every completed call left a listener on the
      // execution-wide signal, and `executeWithRetry`'s 429/401 recursion
      // multiplied them.
      //
      // Observed through the signal the fetch actually received: if the listener
      // survived, aborting upstream AFTER the call would still abort that
      // (already finished) request's controller.
      const upstream = new AbortController();
      let seen: AbortSignal | undefined;
      fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
        seen = init.signal as AbortSignal;
        return Promise.resolve(makeJsonResponse({ ok: true }));
      });

      const integration = makeIntegration();
      await client.call(integration, {
        method: 'GET',
        path: 'product',
        signal: upstream.signal,
      });
      expect(seen!.aborted).toBe(false);

      upstream.abort();
      expect(seen!.aborted).toBe(false);
    });

    it('aborts the in-flight fetch when the upstream signal fires', async () => {
      const upstream = new AbortController();
      let seen: AbortSignal | undefined;
      fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
        seen = init.signal as AbortSignal;
        // Fire upstream WHILE the request is in flight — the cascade must
        // forward it to the controller the fetch is actually watching.
        upstream.abort();
        return Promise.resolve(makeJsonResponse({ ok: true }));
      });

      const integration = makeIntegration();
      await client.call(integration, {
        method: 'GET',
        path: 'product',
        signal: upstream.signal,
      });

      expect(seen).toBeDefined();
      expect(seen!.aborted).toBe(true);
    });

    it('does not abort the fetch when the upstream signal stays open', () => {
      // The mirror: a cascade that aborts unconditionally would pass the test
      // above while breaking every ordinary call.
      const upstream = new AbortController();
      let seen: AbortSignal | undefined;
      fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
        seen = init.signal as AbortSignal;
        return Promise.resolve(makeJsonResponse({ ok: true }));
      });

      const integration = makeIntegration();
      return client
        .call(integration, {
          method: 'GET',
          path: 'product',
          signal: upstream.signal,
        })
        .then(() => {
          expect(seen!.aborted).toBe(false);
        });
    });

    it('aborts before issuing the request when the signal is ALREADY aborted', async () => {
      // §4's already-aborted branch: the request goes out carrying a signal
      // that is already aborted, so the transport tears it down immediately
      // rather than waiting out `timeoutMs`. (The client has no early return —
      // hence "carries an aborted signal", not "skips the call".)
      const upstream = new AbortController();
      upstream.abort();
      let seen: AbortSignal | undefined;
      fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => {
        seen = init.signal as AbortSignal;
        return Promise.resolve(makeJsonResponse({ ok: true }));
      });

      const integration = makeIntegration();
      await client.call(integration, {
        method: 'GET',
        path: 'product',
        signal: upstream.signal,
      });

      expect(seen!.aborted).toBe(true);
    });

    it('leaves the timeout path untouched when no upstream signal is given', async () => {
      fetchMock.mockResolvedValueOnce(makeJsonResponse({ ok: true }));
      const integration = makeIntegration();
      await client.call(integration, { method: 'GET', path: 'product' });

      const [, init] = fetchMock.mock.calls[0];
      expect((init.signal as AbortSignal).aborted).toBe(false);
    });

    // CLE-T-WMH3EK — the timer and the listener used to come off as soon as the
    // headers arrived, and `safeReadJson` swallowed every body-read error, so a
    // cancellation or a stalled body during the read went unnoticed.
    describe('while the response body is being read', () => {
      it('rethrows AbortError and does NOT count a network failure when the execution is cancelled mid-body', async () => {
        const upstream = new AbortController();
        fetchMock.mockImplementationOnce((_url: string, init: RequestInit) =>
          Promise.resolve(
            makeBodyPendingResponse(init.signal as AbortSignal, () =>
              upstream.abort(),
            ),
          ),
        );

        await expect(
          client.call(makeIntegration(), {
            method: 'GET',
            path: 'product',
            signal: upstream.signal,
          }),
        ).rejects.toMatchObject({ name: 'AbortError' });
        expect(repo.update).not.toHaveBeenCalled();
      });

      it('rethrows a mid-body cancellation on the 401/403 error-body read too', async () => {
        const upstream = new AbortController();
        fetchMock.mockImplementationOnce((_url: string, init: RequestInit) =>
          Promise.resolve(
            makeBodyPendingResponse(
              init.signal as AbortSignal,
              () => upstream.abort(),
              403,
            ),
          ),
        );

        await expect(
          client.call(makeIntegration(), {
            method: 'GET',
            path: 'product',
            signal: upstream.signal,
          }),
        ).rejects.toMatchObject({ name: 'AbortError' });
        // No auth demotion either: the cancelled call never judged the 403.
        expect(repo.update).not.toHaveBeenCalled();
      });

      it('counts a network failure when the LOCAL timeout fires mid-body', async () => {
        const upstream = new AbortController(); // never fires
        fetchMock.mockImplementationOnce((_url: string, init: RequestInit) =>
          Promise.resolve(makeBodyPendingResponse(init.signal as AbortSignal)),
        );

        await expect(
          client.call(makeIntegration(), {
            method: 'GET',
            path: 'product',
            signal: upstream.signal,
            timeoutMs: 5,
          }),
        ).rejects.toBeInstanceOf(MakeshopTransportFailedError);
        expect(repo.update).toHaveBeenCalledWith(
          'int-makeshop-1',
          expect.objectContaining({ consecutiveNetworkFailures: 1 }),
        );
      });

      it('keeps the best-effort null body for a read failure that is not an abort', async () => {
        // The boundary of the change: only aborts surface. A body that fails
        // for any other reason resolves as before.
        const upstream = new AbortController();
        const res = new Response(null, { status: 200 });
        Object.defineProperty(res, 'text', {
          value: () => Promise.reject(new TypeError('terminated')),
        });
        fetchMock.mockResolvedValueOnce(res);

        const result = await client.call(makeIntegration(), {
          method: 'GET',
          path: 'product',
          signal: upstream.signal,
        });
        expect(result.body).toBeNull();
      });

      it('counts three consecutive mid-body local timeouts and demotes to error(network)', async () => {
        // The counter must not be reset before the body is read. Resetting right
        // after the headers made every stalled body start from 0 again, so the
        // count never reached 3.
        const integration = makeIntegration({ consecutiveNetworkFailures: 0 });
        for (let i = 0; i < 3; i += 1) {
          fetchMock.mockImplementationOnce((_url: string, init: RequestInit) =>
            Promise.resolve(
              makeBodyPendingResponse(init.signal as AbortSignal),
            ),
          );
          await expect(
            client.call(integration, {
              method: 'GET',
              path: 'product',
              timeoutMs: 5,
            }),
          ).rejects.toBeInstanceOf(MakeshopTransportFailedError);
        }
        expect(integration.status).toBe('error');
        expect(integration.statusReason).toBe('network');
        expect(repo.update).toHaveBeenCalledWith(
          'int-makeshop-1',
          expect.objectContaining({
            status: 'error',
            statusReason: 'network',
          }),
        );
      });

      it('does not reset the counter when the body read times out', async () => {
        const integration = makeIntegration({ consecutiveNetworkFailures: 1 });
        fetchMock.mockImplementationOnce((_url: string, init: RequestInit) =>
          Promise.resolve(makeBodyPendingResponse(init.signal as AbortSignal)),
        );
        await expect(
          client.call(integration, {
            method: 'GET',
            path: 'product',
            timeoutMs: 5,
          }),
        ).rejects.toBeInstanceOf(MakeshopTransportFailedError);
        expect(repo.update).not.toHaveBeenCalledWith(
          'int-makeshop-1',
          expect.objectContaining({ consecutiveNetworkFailures: 0 }),
        );
        expect(integration.consecutiveNetworkFailures).toBe(2);
      });
    });

    describe('counter reset per response branch', () => {
      // `resetNetworkFailures` 는 응답 분기마다 따로 불린다. 한 줄이 빠져도 다른
      // 분기 테스트는 통과하므로 분기마다 고정한다.
      it('resets the counter on a 429 that exhausts the retries', async () => {
        fetchMock.mockResolvedValue(makeJsonResponse({}, { status: 429 }));
        const integration = makeIntegration({ consecutiveNetworkFailures: 2 });
        await expect(
          client.call(integration, { method: 'GET', path: 'product' }),
        ).rejects.toBeInstanceOf(MakeshopRateLimitedError);
        expect(repo.update).toHaveBeenCalledWith('int-makeshop-1', {
          consecutiveNetworkFailures: 0,
        });
        expect(integration.consecutiveNetworkFailures).toBe(0);
      });

      it('resets the counter after the 401/403 error body is read', async () => {
        fetchMock.mockResolvedValueOnce(
          makeJsonResponse({ error: 'forbidden' }, { status: 403 }),
        );
        const integration = makeIntegration({ consecutiveNetworkFailures: 2 });
        await expect(
          client.call(integration, { method: 'GET', path: 'product' }),
        ).rejects.toBeInstanceOf(MakeshopAuthFailedError);
        expect(repo.update).toHaveBeenCalledWith('int-makeshop-1', {
          consecutiveNetworkFailures: 0,
        });
        expect(integration.consecutiveNetworkFailures).toBe(0);
      });

      it('counts, not resets, when the 403 error body read times out locally', async () => {
        const integration = makeIntegration({ consecutiveNetworkFailures: 1 });
        fetchMock.mockImplementationOnce((_url: string, init: RequestInit) =>
          Promise.resolve(
            makeBodyPendingResponse(init.signal as AbortSignal, undefined, 403),
          ),
        );
        await expect(
          client.call(integration, {
            method: 'GET',
            path: 'product',
            timeoutMs: 5,
          }),
        ).rejects.toBeInstanceOf(MakeshopTransportFailedError);
        expect(repo.update).not.toHaveBeenCalledWith(
          'int-makeshop-1',
          expect.objectContaining({ consecutiveNetworkFailures: 0 }),
        );
        expect(integration.consecutiveNetworkFailures).toBe(2);
      });

      it('resets the counter on a successful response', async () => {
        fetchMock.mockResolvedValueOnce(makeJsonResponse({ list: [] }));
        const integration = makeIntegration({ consecutiveNetworkFailures: 2 });
        await client.call(integration, { method: 'GET', path: 'product' });
        expect(repo.update).toHaveBeenCalledWith('int-makeshop-1', {
          consecutiveNetworkFailures: 0,
        });
        expect(integration.consecutiveNetworkFailures).toBe(0);
      });
    });

    describe('timer release before a retry', () => {
      // `release()` runs before the 429 sleep and before the 401 refresh. If it
      // did not, the first request's local timer would fire during the wait and
      // abort a request that is already finished.
      const waitMs = (ms: number) =>
        new Promise<void>((r) => setTimeout(r, ms));

      it('clears the first request timer before the 429 sleep', async () => {
        const seen: AbortSignal[] = [];
        fetchMock
          .mockImplementationOnce((_url: string, init: RequestInit) => {
            seen.push(init.signal as AbortSignal);
            return Promise.resolve(
              makeJsonResponse(
                {},
                { status: 429, headers: { 'retry-after': '1' } },
              ),
            );
          })
          .mockImplementationOnce((_url: string, init: RequestInit) => {
            seen.push(init.signal as AbortSignal);
            return Promise.resolve(makeJsonResponse({ ok: true }));
          });
        sleepMock.mockImplementationOnce(() => waitMs(40));

        await client.call(makeIntegration(), {
          method: 'GET',
          path: 'product',
          timeoutMs: 10,
        });

        expect(seen).toHaveLength(2);
        expect(seen[0].aborted).toBe(false);
      });

      it('clears the first request timer before the 401 refresh', async () => {
        const integration = makeIntegration();
        txFindOne.mockResolvedValue({ ...integration });
        const seen: AbortSignal[] = [];
        fetchMock
          .mockImplementationOnce((_url: string, init: RequestInit) => {
            seen.push(init.signal as AbortSignal);
            return Promise.resolve(
              makeJsonResponse({ error: 'expired' }, { status: 401 }),
            );
          })
          // refresh endpoint — slow enough for a leaked 10ms timer to fire.
          .mockImplementationOnce(async () => {
            await waitMs(40);
            return makeJsonResponse({
              access_token: 'fresh-access',
              refresh_token: 'fresh-refresh',
              expires_in: 3600,
            });
          })
          .mockImplementationOnce((_url: string, init: RequestInit) => {
            seen.push(init.signal as AbortSignal);
            return Promise.resolve(makeJsonResponse({ ok: true }));
          });

        await client.call(integration, {
          method: 'GET',
          path: 'product',
          timeoutMs: 10,
        });

        expect(seen).toHaveLength(2);
        expect(seen[0].aborted).toBe(false);
      });
    });
  });
  describe('credentials validation', () => {
    it('throws when shop_uid missing', async () => {
      const integration = makeIntegration({
        credentials: {
          client_id: 'c',
          client_secret: 's',
          access_token: 't',
          refresh_token: 'r',
        },
      });
      await expect(
        client.call(integration, { method: 'GET', path: 'product' }),
      ).rejects.toBeInstanceOf(MakeshopIncompleteCredentialsError);
    });

    it('throws when client_id/secret missing (confidential client)', async () => {
      const integration = makeIntegration({
        credentials: {
          shop_uid: 'myshop',
          access_token: 't',
          refresh_token: 'r',
        },
      });
      await expect(
        client.call(integration, { method: 'GET', path: 'product' }),
      ).rejects.toBeInstanceOf(MakeshopIncompleteCredentialsError);
    });
  });

  describe('happy path / URL + flat body', () => {
    it('GET — builds single-host + shop_uid path-segment URL, attaches Bearer', async () => {
      fetchMock.mockResolvedValueOnce(
        makeJsonResponse({ list: [{ product_id: 1 }] }),
      );

      const integration = makeIntegration();
      const res = await client.call(integration, {
        method: 'GET',
        path: 'product',
        query: { limit: '50' },
      });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ list: [{ product_id: 1 }] });

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(
        'https://connect.makeshop.co.kr/api/v1/myshop/product?limit=50',
      );
      expect(init.method).toBe('GET');
      expect((init.headers as Record<string, string>).Authorization).toBe(
        'Bearer access-token-1',
      );
    });

    it('POST — sends FLAT JSON body (NO { request } envelope)', async () => {
      fetchMock.mockResolvedValueOnce(makeJsonResponse({ ok: true }));

      const integration = makeIntegration();
      await client.call(integration, {
        method: 'POST',
        path: 'brand/create',
        body: { type: 'BRAND', name: 'Acme' },
      });

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(
        'https://connect.makeshop.co.kr/api/v1/myshop/brand/create',
      );
      expect(init.method).toBe('POST');
      const parsed = JSON.parse(init.body as string);
      // Flat — exactly the body fields, no `request` wrapper.
      expect(parsed).toEqual({ type: 'BRAND', name: 'Acme' });
      expect(parsed).not.toHaveProperty('request');
    });
  });

  describe('token refresh (in-process, no queue) + rotation', () => {
    it('refreshes proactively when token within window, persists rotated refresh_token', async () => {
      // Token already expired → ensureFreshToken triggers refresh.
      const integration = makeIntegration({
        tokenExpiresAt: new Date(Date.now() - 1000),
        credentials: {
          shop_uid: 'myshop',
          client_id: 'cid',
          client_secret: 'csecret',
          access_token: 'old-access',
          refresh_token: 'old-refresh',
          expires_at: new Date(Date.now() - 1000).toISOString(),
        },
      });
      txFindOne.mockResolvedValue({ ...integration });

      // 1st fetch = token endpoint, 2nd = the actual API call.
      fetchMock
        .mockResolvedValueOnce(
          makeJsonResponse({
            access_token: 'new-access',
            refresh_token: 'new-refresh',
            expires_in: 3600,
          }),
        )
        .mockResolvedValueOnce(makeJsonResponse({ list: [] }));

      await client.call(integration, { method: 'GET', path: 'product' });

      // Token endpoint hit with Basic auth + refresh_token grant.
      const [tokenUrl, tokenInit] = fetchMock.mock.calls[0];
      expect(tokenUrl).toBe('https://auth.makeshop.com/oauth/token');
      expect((tokenInit.headers as Record<string, string>).Authorization).toBe(
        `Basic ${Buffer.from('cid:csecret').toString('base64')}`,
      );
      expect(tokenInit.body).toContain('grant_type=refresh_token');
      expect(tokenInit.body).toContain('refresh_token=old-refresh');

      // Rotation persisted — saved row carries the NEW refresh_token.
      expect(txSave).toHaveBeenCalledTimes(1);
      const saved = txSave.mock.calls[0][0] as {
        credentials: { access_token: string; refresh_token: string };
      };
      expect(saved.credentials.access_token).toBe('new-access');
      expect(saved.credentials.refresh_token).toBe('new-refresh');

      // Live entity also mutated so the API call uses the fresh bearer.
      const apiInit = fetchMock.mock.calls[1][1];
      expect((apiInit.headers as Record<string, string>).Authorization).toBe(
        'Bearer new-access',
      );
    });

    it('refresh 401 — markAuthFailed + throws MakeshopAuthFailedError', async () => {
      const integration = makeIntegration({
        tokenExpiresAt: new Date(Date.now() - 1000),
        credentials: {
          shop_uid: 'myshop',
          client_id: 'cid',
          client_secret: 'csecret',
          access_token: 'old',
          refresh_token: 'bad-refresh',
          expires_at: new Date(Date.now() - 1000).toISOString(),
        },
      });
      fetchMock.mockResolvedValueOnce(
        makeJsonResponse({ error: 'invalid_grant' }, { status: 401 }),
      );

      await expect(
        client.call(integration, { method: 'GET', path: 'product' }),
      ).rejects.toBeInstanceOf(MakeshopAuthFailedError);
      expect(repo.update).toHaveBeenCalledWith(
        integration.id,
        expect.objectContaining({
          status: 'error',
          statusReason: 'auth_failed',
        }),
      );
    });
  });

  describe('401 reactive self-recovery', () => {
    it('401 on API call → refresh + 1 retry with fresh token', async () => {
      const integration = makeIntegration();
      txFindOne.mockResolvedValue({ ...integration });

      fetchMock
        // 1st API call → 401
        .mockResolvedValueOnce(
          makeJsonResponse({ error: 'expired' }, { status: 401 }),
        )
        // refresh token endpoint
        .mockResolvedValueOnce(
          makeJsonResponse({
            access_token: 'fresh-access',
            refresh_token: 'fresh-refresh',
            expires_in: 3600,
          }),
        )
        // retry API call → 200
        .mockResolvedValueOnce(makeJsonResponse({ list: [] }));

      const res = await client.call(integration, {
        method: 'GET',
        path: 'product',
      });
      expect(res.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      // Retry used the refreshed bearer.
      const retryInit = fetchMock.mock.calls[2][1];
      expect((retryInit.headers as Record<string, string>).Authorization).toBe(
        'Bearer fresh-access',
      );
    });

    it('403 — immediate degrade, no refresh', async () => {
      const integration = makeIntegration();
      fetchMock.mockResolvedValueOnce(
        makeJsonResponse({ error: 'forbidden' }, { status: 403 }),
      );
      await expect(
        client.call(integration, { method: 'GET', path: 'product' }),
      ).rejects.toBeInstanceOf(MakeshopAuthFailedError);
      // Only the single API call — no token-endpoint refresh attempt.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(repo.update).toHaveBeenCalledWith(
        integration.id,
        expect.objectContaining({
          status: 'error',
          statusReason: 'auth_failed',
        }),
      );
    });
  });

  describe('429 rate limiting', () => {
    it('honours Retry-After header (seconds), retries, then succeeds', async () => {
      const integration = makeIntegration();
      fetchMock
        .mockResolvedValueOnce(
          makeJsonResponse(
            {},
            { status: 429, headers: { 'retry-after': '3' } },
          ),
        )
        .mockResolvedValueOnce(makeJsonResponse({ list: [] }));

      const res = await client.call(integration, {
        method: 'GET',
        path: 'product',
      });
      expect(res.status).toBe(200);
      expect(sleepMock).toHaveBeenCalledTimes(1);
      // Retry-After=3s → at least 3000ms backoff (plus jitter).
      expect(sleepMock.mock.calls[0][0]).toBeGreaterThanOrEqual(3000);
    });

    it('falls back to fixed backoff when no Retry-After header', async () => {
      const integration = makeIntegration();
      fetchMock
        .mockResolvedValueOnce(makeJsonResponse({}, { status: 429 }))
        .mockResolvedValueOnce(makeJsonResponse({ list: [] }));

      const res = await client.call(integration, {
        method: 'GET',
        path: 'product',
      });
      expect(res.status).toBe(200);
      expect(sleepMock).toHaveBeenCalledTimes(1);
      expect(sleepMock.mock.calls[0][0]).toBeGreaterThanOrEqual(2000);
    });

    it('exhausts retries → MakeshopRateLimitedError', async () => {
      const integration = makeIntegration();
      fetchMock.mockResolvedValue(makeJsonResponse({}, { status: 429 }));

      await expect(
        client.call(integration, { method: 'GET', path: 'product' }),
      ).rejects.toBeInstanceOf(MakeshopRateLimitedError);
      // initial + 2 retries = 3 calls.
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(sleepMock).toHaveBeenCalledTimes(2);
    });

    // CLE-NODE-INT-COMMON-OPS 「회귀 위험과 확인」 — MakeShop 에는 429 재전송 끄기 옵션이 없다. 쓰기도 지금처럼 2번 다시 보낸다.
    it('retries a write twice on 429 as before', async () => {
      const integration = makeIntegration();
      fetchMock.mockResolvedValue(
        makeJsonResponse({}, { status: 429, headers: { 'retry-after': '1' } }),
      );

      await expect(
        client.call(integration, {
          method: 'POST',
          path: 'product',
          body: { name: 'x' },
        }),
      ).rejects.toBeInstanceOf(MakeshopRateLimitedError);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(sleepMock).toHaveBeenCalledTimes(2);
    });

    // CLE-T-PBBFHJ — `Retry-After` 대기 중에 노드가 취소되면 대기를 다 채우지 않고 바로 `AbortError` 로 끝난다.
    // 엔진은 `AbortError` 를 받아야 노드 실행을 취소로 보고 상태를 정한다([노드 취소](CLE-EXEC-CANCEL#취소-에러-분류) 규칙 19 · 23).
    it('ends the Retry-After wait with an AbortError when the node is cancelled mid-wait', async () => {
      const upstream = new AbortController();
      let sleepStarted!: () => void;
      const started = new Promise<void>((r) => (sleepStarted = r));
      sleepMock.mockImplementation(() => {
        sleepStarted();
        return new Promise<void>(() => {}); // a Retry-After that never elapses
      });
      fetchMock.mockResolvedValueOnce(
        makeJsonResponse({}, { status: 429, headers: { 'retry-after': '60' } }),
      );

      const pending = client.call(makeIntegration(), {
        method: 'GET',
        path: 'product',
        signal: upstream.signal,
      });
      await started;
      upstream.abort();

      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(fetchMock).toHaveBeenCalledTimes(1); // no retry after the cancel
    });
  });

  describe('transport failure', () => {
    it('fetch reject → MakeshopTransportFailedError', async () => {
      const integration = makeIntegration();
      fetchMock.mockRejectedValueOnce(new Error('ECONNRESET'));
      await expect(
        client.call(integration, { method: 'GET', path: 'product' }),
      ).rejects.toBeInstanceOf(MakeshopTransportFailedError);
    });
  });

  describe('refresh via queue (production path)', () => {
    it('delegates refresh to the BullMQ queue when bound and re-reads the row', async () => {
      const queue = { add: jest.fn() } as { add: Mock };
      const queueEvents = {} as never;
      const waitUntilFinished = jest.fn().mockResolvedValue(undefined);
      queue.add.mockResolvedValue({ waitUntilFinished });

      const queuedClient = new MakeshopApiClient(
        repo as never,
        dataSource as never,
        fetchMock as unknown as typeof fetch,
        sleepMock as unknown as (ms: number) => Promise<void>,
        queue as never,
        queueEvents,
      );

      const integration = makeIntegration({
        tokenExpiresAt: new Date(Date.now() - 1000),
        credentials: {
          shop_uid: 'myshop',
          client_id: 'cid',
          client_secret: 'csecret',
          access_token: 'old',
          refresh_token: 'old-r',
          expires_at: new Date(Date.now() - 1000).toISOString(),
        },
      });
      // After the worker runs, the row is re-read with a fresh token.
      repo.findOne.mockResolvedValue({
        ...integration,
        status: 'connected',
        tokenExpiresAt: new Date(Date.now() + 3600_000),
        credentials: {
          ...integration.credentials,
          access_token: 'queued-fresh',
        },
      });
      // The API call after the queue refresh.
      fetchMock.mockResolvedValueOnce(makeJsonResponse({ list: [] }));

      const res = await queuedClient.call(integration, {
        method: 'GET',
        path: 'product',
      });
      expect(res.status).toBe(200);
      expect(queue.add).toHaveBeenCalledTimes(1);
      // proactive uses jobId = integrationId.
      const addOpts = queue.add.mock.calls[0][2] as { jobId: string };
      expect(addOpts.jobId).toBe(integration.id);
      // Refreshed bearer used.
      expect(
        (fetchMock.mock.calls[0][1].headers as Record<string, string>)
          .Authorization,
      ).toBe('Bearer queued-fresh');
    });

    // CLE-T-PBBFHJ — 큐 갱신 작업을 기다리는 동안 노드가 취소되면 기다림을 그만두고 `AbortError` 로 끝난다.
    // 갱신 작업은 그대로 둔다(같은 jobId 를 기다리는 다른 호출이 있다). 갱신 실패가 아니므로 DB 를 다시 읽지 않는다.
    it('stops waiting for the refresh job with an AbortError when the node is cancelled, leaving the job alone', async () => {
      const upstream = new AbortController();
      let waitStarted!: () => void;
      const started = new Promise<void>((r) => (waitStarted = r));
      const job = {
        waitUntilFinished: jest.fn(() => {
          waitStarted();
          return new Promise<void>(() => {}); // the worker is still running
        }),
        remove: jest.fn(),
      };
      const queue = { add: jest.fn().mockResolvedValue(job) };
      const queuedClient = new MakeshopApiClient(
        repo as never,
        dataSource as never,
        fetchMock as unknown as typeof fetch,
        sleepMock as unknown as (ms: number) => Promise<void>,
        queue as never,
        {} as never,
      );
      const integration = makeIntegration({
        tokenExpiresAt: new Date(Date.now() - 1000),
        credentials: {
          shop_uid: 'myshop',
          client_id: 'cid',
          client_secret: 'csecret',
          access_token: 'old',
          refresh_token: 'old-r',
          expires_at: new Date(Date.now() - 1000).toISOString(),
        },
      });

      const pending = queuedClient.call(integration, {
        method: 'GET',
        path: 'product',
        signal: upstream.signal,
      });
      await started;
      upstream.abort();

      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(job.remove).not.toHaveBeenCalled();
      expect(repo.findOne).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('stops the reactive 401 refresh wait with an AbortError when the node is cancelled', async () => {
      const upstream = new AbortController();
      let waitStarted!: () => void;
      const started = new Promise<void>((r) => (waitStarted = r));
      const job = {
        waitUntilFinished: jest.fn(() => {
          waitStarted();
          return new Promise<void>(() => {});
        }),
        remove: jest.fn(),
      };
      const queue = { add: jest.fn().mockResolvedValue(job) };
      const queuedClient = new MakeshopApiClient(
        repo as never,
        dataSource as never,
        fetchMock as unknown as typeof fetch,
        sleepMock as unknown as (ms: number) => Promise<void>,
        queue as never,
        {} as never,
      );
      fetchMock.mockResolvedValueOnce(makeJsonResponse({}, { status: 401 }));

      const pending = queuedClient.call(makeIntegration(), {
        method: 'GET',
        path: 'product',
        signal: upstream.signal,
      });
      await started;
      upstream.abort();

      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(queue.add.mock.calls[0][1]).toMatchObject({
        source: 'reactive_401',
      });
      expect(job.remove).not.toHaveBeenCalled();
      expect(repo.findOne).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('keeps the timeout fallback (DB re-read) when the wait fails without a cancellation', async () => {
      const upstream = new AbortController(); // never fires
      const job = {
        waitUntilFinished: jest
          .fn()
          .mockRejectedValue(new Error('timed out before finishing')),
      };
      const queue = { add: jest.fn().mockResolvedValue(job) };
      const queuedClient = new MakeshopApiClient(
        repo as never,
        dataSource as never,
        fetchMock as unknown as typeof fetch,
        sleepMock as unknown as (ms: number) => Promise<void>,
        queue as never,
        {} as never,
      );
      const integration = makeIntegration({
        tokenExpiresAt: new Date(Date.now() - 1000),
        credentials: {
          shop_uid: 'myshop',
          client_id: 'cid',
          client_secret: 'csecret',
          access_token: 'old',
          refresh_token: 'old-r',
          expires_at: new Date(Date.now() - 1000).toISOString(),
        },
      });
      repo.findOne.mockResolvedValue({
        ...integration,
        status: 'connected',
        tokenExpiresAt: new Date(Date.now() + 3600_000),
        credentials: { ...integration.credentials, access_token: 'fresh' },
      });
      fetchMock.mockResolvedValueOnce(makeJsonResponse({ list: [] }));

      const res = await queuedClient.call(integration, {
        method: 'GET',
        path: 'product',
        signal: upstream.signal,
      });
      expect(res.status).toBe(200);
      expect(repo.findOne).toHaveBeenCalled();
    });
  });

  /**
   * 연결 테스트(`POST /integrations/:id/test`)의 MakeShop 분기 — 반환하는 `code` 가 그대로 `IntegrationTestResult.code` 로 나간다
   * (`modules/integrations/connection-test-codes.ts` 의 union 이 `MakeshopPingCode` 를 모은다). Cafe24 형제(`cafe24-api.client.spec.ts`
   * «pingConnection») 와 같이 세 실패 코드를 리터럴로 고정한다 — 기대값을 상수로 적으면 상수의 오타가 테스트에도 들어간다.
   */
  describe('pingConnection (test-connection probe)', () => {
    it('200 — GET information 으로 확인하고 성공, 상태는 건드리지 않는다', async () => {
      fetchMock.mockResolvedValueOnce(makeJsonResponse({ shop_uid: 'myshop' }));
      const integration = makeIntegration();

      const result = await client.pingConnection(integration);

      expect(result).toEqual({ success: true });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toContain('information');
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('자격증명이 빠지면 INTEGRATION_INCOMPLETE — 호출하지 않는다', async () => {
      const integration = makeIntegration({
        credentials: {
          shop_uid: 'myshop',
          refresh_token: 'r',
          client_id: 'c',
          client_secret: 's',
        },
      });

      const result = await client.pingConnection(integration);

      expect(result).toMatchObject({
        success: false,
        code: 'INTEGRATION_INCOMPLETE',
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('403 — MAKESHOP_AUTH_FAILED, 갱신 없이 · 상태 격하 없이', async () => {
      fetchMock.mockResolvedValueOnce(
        makeJsonResponse({ message: 'forbidden' }, { status: 403 }),
      );
      const integration = makeIntegration();

      const result = await client.pingConnection(integration);

      expect(result).toMatchObject({
        success: false,
        code: 'MAKESHOP_AUTH_FAILED',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(repo.update).not.toHaveBeenCalled();
    });

    // CLE-T-H9FQHR — 토큰 문제는 401 뿐이다. 5xx · 429 같은 상태는 갱신하지 않고
    // 통합 상태도 바꾸지 않은 채 MAKESHOP_API_ERROR 로 돌려준다.
    it.each([500, 429, 400])(
      '1차 %i — MAKESHOP_API_ERROR, 갱신 없이 · 상태 격하 없이',
      async (status) => {
        fetchMock.mockResolvedValueOnce(
          makeJsonResponse({ message: 'upstream trouble' }, { status }),
        );
        const integration = makeIntegration();

        const result = await client.pingConnection(integration);

        expect(result.success).toBe(false);
        expect(result.code).toBe('MAKESHOP_API_ERROR');
        expect(result.message).toContain(`returned ${status}`);
        expect(result.message).toContain('myshop');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(dataSource.transaction).not.toHaveBeenCalled();
        expect(repo.update).not.toHaveBeenCalled();
      },
    );

    function mock401ThenRefresh(integration: Integration): void {
      txFindOne.mockResolvedValue({ ...integration });
      fetchMock
        .mockResolvedValueOnce(
          makeJsonResponse({ error: 'expired' }, { status: 401 }),
        )
        .mockResolvedValueOnce(
          makeJsonResponse({
            access_token: 'fresh-access',
            refresh_token: 'fresh-refresh',
            expires_in: 3600,
          }),
        );
    }

    it('401 → 갱신 → 200 — 성공, 상태는 건드리지 않는다', async () => {
      const integration = makeIntegration();
      mock401ThenRefresh(integration);
      fetchMock.mockResolvedValueOnce(makeJsonResponse({ shop_uid: 'myshop' }));

      const result = await client.pingConnection(integration);

      expect(result).toEqual({ success: true });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(
        (fetchMock.mock.calls[2][1] as RequestInit).headers as Record<
          string,
          string
        >,
      ).toMatchObject({ Authorization: 'Bearer fresh-access' });
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('401 → 갱신 → 다시 401 — MAKESHOP_AUTH_FAILED 와 상태 격하', async () => {
      const integration = makeIntegration();
      mock401ThenRefresh(integration);
      fetchMock.mockResolvedValueOnce(
        makeJsonResponse({ error: 'still bad' }, { status: 401 }),
      );

      const result = await client.pingConnection(integration);

      expect(result.success).toBe(false);
      expect(result.code).toBe('MAKESHOP_AUTH_FAILED');
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(repo.update).toHaveBeenCalledWith(
        integration.id,
        expect.objectContaining({
          status: 'error',
          statusReason: 'auth_failed',
        }),
      );
    });

    it('401 → 갱신 → 재시도 403 — MAKESHOP_AUTH_FAILED, 상태 격하 없이 (1차 403 과 같다)', async () => {
      const integration = makeIntegration();
      mock401ThenRefresh(integration);
      fetchMock.mockResolvedValueOnce(
        makeJsonResponse({ message: 'forbidden' }, { status: 403 }),
      );

      const result = await client.pingConnection(integration);

      expect(result.success).toBe(false);
      expect(result.code).toBe('MAKESHOP_AUTH_FAILED');
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(repo.update).not.toHaveBeenCalled();
    });

    it.each([500, 429])(
      '401 → 갱신 → 재시도 %i — MAKESHOP_API_ERROR, 상태 격하 없이',
      async (retryStatus) => {
        const integration = makeIntegration();
        mock401ThenRefresh(integration);
        fetchMock.mockResolvedValueOnce(
          makeJsonResponse(
            { message: 'upstream trouble' },
            { status: retryStatus },
          ),
        );

        const result = await client.pingConnection(integration);

        expect(result.success).toBe(false);
        expect(result.code).toBe('MAKESHOP_API_ERROR');
        expect(result.message).toContain(`returned ${retryStatus}`);
        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(repo.update).not.toHaveBeenCalledWith(
          integration.id,
          expect.objectContaining({ status: 'error' }),
        );
        expect(integration.status).toBe('connected');
      },
    );

    // CLE-T-DJGSBR — 갱신 요청이 응답을 받고 인증 실패 밖 상태로 실패하면 전송 실패가 아니다.
    // 400 이라도 본문 error 가 invalid_grant 가 아니거나 본문 형식이 다르면 여기에 든다(CLE-T-S0BJBV).
    // MakeShop 토큰 오류 본문 형식은 공식 문서로 확인하지 못해 Cafe24 와 같은 RFC 6749 형식으로 본다.
    it.each([
      [500, { error: 'server_error' }],
      [429, { error: 'too_many_requests' }],
      [400, { error: 'invalid_request' }],
      [400, { message: 'invalid_grant' }],
      [400, 'invalid_grant'],
    ])(
      '401 → 갱신 %i 실패 — MAKESHOP_API_ERROR, 상태 격하 없이',
      async (refreshStatus, refreshBody) => {
        const integration = makeIntegration();
        fetchMock
          .mockResolvedValueOnce(
            makeJsonResponse({ message: 'unauthorized' }, { status: 401 }),
          )
          .mockResolvedValueOnce(
            makeJsonResponse(refreshBody, { status: refreshStatus }),
          );

        const result = await client.pingConnection(integration);

        expect(result.success).toBe(false);
        expect(result.code).toBe('MAKESHOP_API_ERROR');
        expect(result.message).toContain(
          `token refresh failed (${refreshStatus})`,
        );
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(repo.update).not.toHaveBeenCalledWith(
          integration.id,
          expect.objectContaining({ status: 'error' }),
        );
        expect(integration.status).toBe('connected');
      },
    );

    // CLE-T-S0BJBV — REQ-INTSTAT-007: refresh token 이 무효(400 invalid_grant)면 401 · 403 과 같이 격하한다.
    it('401 → 갱신 400 invalid_grant — MAKESHOP_AUTH_FAILED 와 상태 격하', async () => {
      const integration = makeIntegration();
      fetchMock
        .mockResolvedValueOnce(
          makeJsonResponse({ message: 'unauthorized' }, { status: 401 }),
        )
        .mockResolvedValueOnce(
          makeJsonResponse({ error: 'invalid_grant' }, { status: 400 }),
        );

      const result = await client.pingConnection(integration);

      expect(result.success).toBe(false);
      expect(result.code).toBe('MAKESHOP_AUTH_FAILED');
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(repo.update).toHaveBeenCalledWith(
        integration.id,
        expect.objectContaining({
          status: 'error',
          statusReason: 'auth_failed',
        }),
      );
    });

    it('네트워크 실패 — MAKESHOP_TRANSPORT_FAILED, 던지지 않는다', async () => {
      fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
      const integration = makeIntegration();

      const result = await client.pingConnection(integration);

      expect(result).toMatchObject({
        success: false,
        code: 'MAKESHOP_TRANSPORT_FAILED',
      });
    });
  });
});

describe('MakeshopAuthFailedError 의 응답 요약', () => {
  const summaryOf = (body: unknown) =>
    new MakeshopAuthFailedError(401, 'fake-shop', body).message.split(' — ')[1];

  it.each<[unknown, string]>([
    ['plain text body', 'plain text body'],
    [
      { error: 'invalid_token', error_description: 'Access token has expired' },
      'invalid_token - Access token has expired',
    ],
    [{ detail: 'x' }, '{"detail":"x"}'],
  ])('응답에서 원인을 골라 싣는다 (%#)', (body, expected) => {
    expect(summaryOf(body)).toBe(expected);
  });

  // 먼저 자르면 닫는 `@` 가 없어져 값을 알아보지 못하는 길이다.
  const text = `${'가'.repeat(170)} https://fake:${'f'.repeat(40)}@example.com`;
  it.each<[unknown]>([
    [text],
    [{ error_code: 'E1', error_message: text }],
    [{ error: text }],
    [{ message: text }],
    [{ detail: text }],
  ])('자격 증명을 가린 뒤 200자로 자른다 (%#)', (body) => {
    const summary = summaryOf(body);
    expect(summary.length).toBeLessThanOrEqual(200);
    expect(summary).toContain('가');
    expect(summary).not.toMatch(/fake|fff/);
  });
});
