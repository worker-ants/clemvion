import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from '@jest/globals';
import { Client } from 'pg';
import { decryptJson } from '../src/modules/integrations/services/credentials-transformer';
import request from 'supertest';
import { createHash, createHmac, randomBytes } from 'crypto';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import { expirePendingInstallsNow } from './helpers/pending-install-expiry';

type RegisterResult = Awaited<ReturnType<typeof registerAndLogin>>;

/**
 * e2e: MakeShop ShopStore install endpoint —
 * `GET /api/3rd-party/makeshop/install/:installToken`.
 *
 * cafe24 install e2e (`integration-makeshop-install.e2e-spec.ts` 의 모태)
 * 와 동일 구조를 makeshop contract 에 맞춰 적응:
 *   - 유효 (shop_uid, timestamp, hmac) → 302 to makeshop authorize URL
 *     (status=pending_install) — `auth.makeshop.com/oauth/authorize`, PKCE
 *     S256, space-separated scope.
 *   - timestamp 윈도우 벗어남 → 400 MAKESHOP_INSTALL_REPLAY
 *   - HMAC 불일치 → 403 MAKESHOP_INSTALL_INVALID_HMAC
 *   - shop_uid 형식 위반 → 400 MAKESHOP_INVALID_SHOP_UID
 *   - install_token 미존재 → 404 MAKESHOP_INSTALL_INVALID_TOKEN
 *   - shop_uid 불일치 (이미 다른 shop 에 bound 된 row) → 403
 *   - missing params → 400 MAKESHOP_INSTALL_MISSING_PARAMS
 *   - nonce replay: 동일 (shop_uid, timestamp, hmac) 두 번째 호출
 *     → 400 MAKESHOP_INSTALL_REPLAY (Redis nonce cache)
 *   - 만료된 설치 대기 행은 상점 자리를 놓는다 (CLE-T-PS7JQY, REQ-INTSTAT-040 · REQ-INTOAUTH-068): 만료 스캐너가
 *     설치 기한이 지난 행의 `mall_id` 를 비우면 다른 설치 대기 행이 같은 shop_uid 로 설치를 이어 간다. 토큰 만료로
 *     `expired` 가 된 행은 여전히 409 MAKESHOP_ALREADY_CONNECTED 로 막는다
 *
 * 검증 안 함 (별 e2e 로 분리, cafe24 와 동일 정책):
 *   - OAuth callback 의 외부 token exchange — auth.makeshop.com 토큰
 *     endpoint 를 mock 해야 하며 backend e2e 컨테이너 내부 nock/msw 인프라
 *     필요. 본 e2e 는 controller → service → DB → Redis 까지의 통합만 검증.
 *   - 외부 connect.makeshop.co.kr 데이터 호출은 절대 발생하지 않음 (install
 *     은 authorize redirect 까지만 — 실 네트워크 호출 없음).
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

/** 설치 엔드포인트 실패 응답의 `error.requestId` — 처리 중인 요청의 ID(uuid v4) (CLE-T-909H23). */
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function makeInstallToken(): string {
  // INSTALL_TOKEN_BYTES = 16 → base64url 22자
  return randomBytes(16).toString('base64url');
}

function buildHmacMessage(rawQuery: string): string {
  // backend 의 buildMakeshopHmacMessage 와 동일 알고리즘 — raw URL-encoded
  // 값 보존, alphabetical sort by key, hmac 자체는 제외. (cafe24 와 동일
  // 구성. SoT: integration-oauth.service.ts buildMakeshopHmacMessage.)
  return rawQuery
    .split('&')
    .map((part) => {
      const eqIdx = part.indexOf('=');
      const key = eqIdx === -1 ? part : part.slice(0, eqIdx);
      return { key, raw: part };
    })
    .filter((p) => p.key.length > 0 && p.key !== 'hmac')
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((p) => p.raw)
    .join('&');
}

function computeHmac(message: string, secret: string): string {
  return createHmac('sha256', secret).update(message, 'utf8').digest('base64');
}

function newShopUid(): string {
  return 'shop' + randomBytes(4).toString('hex');
}

describe('MakeShop install endpoint (e2e)', () => {
  let db: Client;
  let owner: RegisterResult;
  let workspaceId: string;
  const clientSecret = 'e2e-makeshop-secret-' + randomBytes(8).toString('hex');

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('makeshop-install'),
      db,
    );
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('MAKESHOP-E2E'),
    );
  }, 60_000);

  afterAll(async () => {
    await db.end();
  });

  /**
   * Insert a pending_install makeshop row directly. The begin flow is OAuth-
   * adjacent and shop_uid is unknown until install, so a minimal DB row with
   * plain credentials (no `enc:` prefix → test-env transformer passthrough)
   * is sufficient for the install controller path. mall_id (=shop_uid
   * projection) stays NULL until the first successful install.
   */
  async function insertPendingInstall(opts: {
    installToken: string;
    mallId?: string | null;
  }): Promise<string> {
    const credentials = {
      client_id: 'e2e-makeshop-client-id',
      client_secret: clientSecret,
      scopes: ['mall.read_product'],
    };
    const r = await db.query<{ id: string }>(
      `INSERT INTO integration
        (workspace_id, service_type, auth_type, name, scope, status,
         mall_id, install_token, install_token_issued_at,
         credentials, created_by)
       VALUES ($1, 'makeshop', 'oauth2', $2, 'personal', 'pending_install',
         $3, $4, NOW(), $5::jsonb, $6)
       RETURNING id`,
      [
        workspaceId,
        uniqueName('makeshop-install'),
        opts.mallId ?? null,
        opts.installToken,
        JSON.stringify(credentials),
        owner.userId,
      ],
    );
    return r.rows[0].id;
  }

  describe('happy path', () => {
    let shopUid: string;
    let installToken: string;

    beforeEach(async () => {
      shopUid = newShopUid();
      installToken = makeInstallToken();
      await insertPendingInstall({ installToken });
    });

    it('valid (shop_uid, timestamp, hmac) → 302 to makeshop authorize URL (PKCE S256)', async () => {
      const ts = Math.floor(Date.now() / 1000).toString();
      const base = `shop_uid=${shopUid}&timestamp=${ts}&action_type=install`;
      const hmac = computeHmac(buildHmacMessage(base), clientSecret);
      const rawQuery = `${base}&hmac=${encodeURIComponent(hmac)}`;

      const res = await request(BASE_URL)
        .get(`/api/3rd-party/makeshop/install/${installToken}`)
        .query(rawQuery);
      expect(res.status).toBe(302);
      // MakeShop authorize host (NOT cafe24's mall-specific host).
      expect(res.headers.location).toContain('auth.makeshop.com');
      expect(res.headers.location).toContain('oauth/authorize');
      // OAuth 2.1 / PKCE required.
      expect(res.headers.location).toContain('code_challenge=');
      expect(res.headers.location).toContain('code_challenge_method=S256');
    });

    it('query 값 안에 인코딩하지 않은 `?` 가 있어도 HMAC 원문을 자르지 않고 302 로 간다 (CLE-T-9J7NP8)', async () => {
      const ts = Math.floor(Date.now() / 1000).toString();
      // `?` 뒤에 timestamp 가 와야 옛 `split('?', 2)` 가 그 뒤를 버려 403 이 났다.
      const base = `shop_uid=${shopUid}&note=a?b&timestamp=${ts}&action_type=install`;
      const hmac = computeHmac(buildHmacMessage(base), clientSecret);
      const rawQuery = `${base}&hmac=${encodeURIComponent(hmac)}`;

      const res = await request(BASE_URL)
        .get(`/api/3rd-party/makeshop/install/${installToken}`)
        .query(rawQuery);
      expect(res.status).toBe(302);
      expect(res.headers.location).toContain('auth.makeshop.com');
    });
  });

  describe('rejection paths', () => {
    it('timestamp outside ±5 minutes → 400 MAKESHOP_INSTALL_REPLAY', async () => {
      const shopUid = newShopUid();
      const installToken = makeInstallToken();
      await insertPendingInstall({ installToken });

      // 10 minutes in the past — outside window
      const ts = (Math.floor(Date.now() / 1000) - 10 * 60).toString();
      const base = `shop_uid=${shopUid}&timestamp=${ts}&action_type=install`;
      const hmac = computeHmac(buildHmacMessage(base), clientSecret);
      const rawQuery = `${base}&hmac=${encodeURIComponent(hmac)}`;

      const res = await request(BASE_URL)
        .get(`/api/3rd-party/makeshop/install/${installToken}`)
        .query(rawQuery);
      expect(res.status).toBe(400);
      expect(res.body?.code ?? res.body?.error?.code).toBe(
        'MAKESHOP_INSTALL_REPLAY',
      );
    });

    it('HMAC mismatch → 403 MAKESHOP_INSTALL_INVALID_HMAC', async () => {
      const shopUid = newShopUid();
      const installToken = makeInstallToken();
      await insertPendingInstall({ installToken });

      const ts = Math.floor(Date.now() / 1000).toString();
      const base = `shop_uid=${shopUid}&timestamp=${ts}&action_type=install`;
      const wrongHmac = computeHmac(
        buildHmacMessage(base),
        'wrong-secret-' + randomBytes(4).toString('hex'),
      );
      const rawQuery = `${base}&hmac=${encodeURIComponent(wrongHmac)}`;

      const res = await request(BASE_URL)
        .get(`/api/3rd-party/makeshop/install/${installToken}`)
        .query(rawQuery);
      expect(res.status).toBe(403);
      expect(res.body?.code ?? res.body?.error?.code).toBe(
        'MAKESHOP_INSTALL_INVALID_HMAC',
      );
    });

    it('invalid shop_uid charset → 400 MAKESHOP_INVALID_SHOP_UID', async () => {
      const installToken = makeInstallToken();
      await insertPendingInstall({ installToken });

      // shop_uid with a slash — path-traversal/SSRF vector, rejected before DB.
      const ts = Math.floor(Date.now() / 1000).toString();
      const badShopUid = 'bad/uid';
      const base = `shop_uid=${badShopUid}&timestamp=${ts}&action_type=install`;
      const hmac = computeHmac(buildHmacMessage(base), clientSecret);
      const rawQuery = `${base}&hmac=${encodeURIComponent(hmac)}`;

      const res = await request(BASE_URL)
        .get(`/api/3rd-party/makeshop/install/${installToken}`)
        .query(rawQuery);
      expect(res.status).toBe(400);
      expect(res.body?.code ?? res.body?.error?.code).toBe(
        'MAKESHOP_INVALID_SHOP_UID',
      );
    });

    /**
     * shop_uid mismatch — a row already bound to one shop_uid must not be
     * re-bound by an install for another shop. The row's mall_id is set to a
     * different shop, so even a correctly-signed install for `intruderShop`
     * is refused as a bad HMAC (no info leak). makeshop §9.7 defensive guard.
     */
    it('shop_uid mismatch with bound install_token row → 403 MAKESHOP_INSTALL_INVALID_HMAC', async () => {
      const boundShop = newShopUid();
      const installToken = makeInstallToken();
      // Row already projected onto a concrete shop_uid (mall_id column).
      await insertPendingInstall({ installToken, mallId: boundShop });

      const intruderShop = newShopUid();
      const ts = Math.floor(Date.now() / 1000).toString();
      const base = `shop_uid=${intruderShop}&timestamp=${ts}&action_type=install`;
      const hmac = computeHmac(buildHmacMessage(base), clientSecret);
      const rawQuery = `${base}&hmac=${encodeURIComponent(hmac)}`;

      const res = await request(BASE_URL)
        .get(`/api/3rd-party/makeshop/install/${installToken}`)
        .query(rawQuery);
      expect(res.status).toBe(403);
      expect(res.body?.code ?? res.body?.error?.code).toBe(
        'MAKESHOP_INSTALL_INVALID_HMAC',
      );
    });

    it('install_token not found → 404 MAKESHOP_INSTALL_INVALID_TOKEN', async () => {
      const nonExistentToken = makeInstallToken();
      const ts = Math.floor(Date.now() / 1000).toString();
      const base = `shop_uid=${newShopUid()}&timestamp=${ts}&action_type=install`;
      const hmac = computeHmac(buildHmacMessage(base), 'any-secret');
      const rawQuery = `${base}&hmac=${encodeURIComponent(hmac)}`;

      const res = await request(BASE_URL)
        .get(`/api/3rd-party/makeshop/install/${nonExistentToken}`)
        .query(rawQuery);
      expect(res.status).toBe(404);
      expect(res.body?.code ?? res.body?.error?.code).toBe(
        'MAKESHOP_INSTALL_INVALID_TOKEN',
      );
      expect(res.body?.error?.requestId).toMatch(UUID_V4);
    });

    it('missing shop_uid/timestamp/hmac → 400 MAKESHOP_INSTALL_MISSING_PARAMS', async () => {
      const installToken = makeInstallToken();
      await insertPendingInstall({ installToken });

      // No shop_uid/timestamp/hmac at all.
      const res = await request(BASE_URL).get(
        `/api/3rd-party/makeshop/install/${installToken}`,
      );
      expect(res.status).toBe(400);
      expect(res.body?.code ?? res.body?.error?.code).toBe(
        'MAKESHOP_INSTALL_MISSING_PARAMS',
      );
      expect(res.body?.error?.requestId).toMatch(UUID_V4);
    });

    it('malformed install_token (not 22-char base64url) → 404 MAKESHOP_INSTALL_INVALID_TOKEN', async () => {
      const ts = Math.floor(Date.now() / 1000).toString();
      const base = `shop_uid=${newShopUid()}&timestamp=${ts}&action_type=install`;
      const hmac = computeHmac(buildHmacMessage(base), clientSecret);
      const rawQuery = `${base}&hmac=${encodeURIComponent(hmac)}`;

      const res = await request(BASE_URL)
        .get('/api/3rd-party/makeshop/install/too-short')
        .query(rawQuery);
      expect(res.status).toBe(404);
      expect(res.body?.code ?? res.body?.error?.code).toBe(
        'MAKESHOP_INSTALL_INVALID_TOKEN',
      );
      expect(res.body?.error?.requestId).toMatch(UUID_V4);
    });
  });

  describe('nonce replay protection', () => {
    it('same (shop_uid, timestamp, hmac) twice → 2nd is 400 MAKESHOP_INSTALL_REPLAY', async () => {
      const shopUid = newShopUid();
      const installToken = makeInstallToken();
      await insertPendingInstall({ installToken });

      const ts = Math.floor(Date.now() / 1000).toString();
      const base = `shop_uid=${shopUid}&timestamp=${ts}&action_type=install`;
      const hmac = computeHmac(buildHmacMessage(base), clientSecret);
      const rawQuery = `${base}&hmac=${encodeURIComponent(hmac)}`;

      // First call — happy path (302 authorize redirect).
      const res1 = await request(BASE_URL)
        .get(`/api/3rd-party/makeshop/install/${installToken}`)
        .query(rawQuery);
      expect(res1.status).toBe(302);

      // Second identical call — nonce cache should reject.
      const res2 = await request(BASE_URL)
        .get(`/api/3rd-party/makeshop/install/${installToken}`)
        .query(rawQuery);
      expect(res2.status).toBe(400);
      expect(res2.body?.code ?? res2.body?.error?.code).toBe(
        'MAKESHOP_INSTALL_REPLAY',
      );
    });

    it('different timestamps within window → both succeed (different nonces)', async () => {
      const shopUid = newShopUid();
      const installToken = makeInstallToken();
      await insertPendingInstall({ installToken });

      const baseTs = Math.floor(Date.now() / 1000);
      const ts1 = String(baseTs);
      const ts2 = String(baseTs - 30); // 30s earlier, still inside ±5min

      const base1 = `shop_uid=${shopUid}&timestamp=${ts1}&action_type=install`;
      const hmac1 = computeHmac(buildHmacMessage(base1), clientSecret);
      const rawQuery1 = `${base1}&hmac=${encodeURIComponent(hmac1)}`;

      const base2 = `shop_uid=${shopUid}&timestamp=${ts2}&action_type=install`;
      const hmac2 = computeHmac(buildHmacMessage(base2), clientSecret);
      const rawQuery2 = `${base2}&hmac=${encodeURIComponent(hmac2)}`;

      const res1 = await request(BASE_URL)
        .get(`/api/3rd-party/makeshop/install/${installToken}`)
        .query(rawQuery1);
      expect(res1.status).toBe(302);

      const res2 = await request(BASE_URL)
        .get(`/api/3rd-party/makeshop/install/${installToken}`)
        .query(rawQuery2);
      expect(res2.status).toBe(302);
    });
  });

  describe('expired pending row releases the store slot (CLE-T-PS7JQY)', () => {
    function signedInstallQuery(shopUid: string): string {
      const ts = Math.floor(Date.now() / 1000).toString();
      const base = `shop_uid=${shopUid}&timestamp=${ts}&action_type=install`;
      const hmac = computeHmac(buildHmacMessage(base), clientSecret);
      return `${base}&hmac=${encodeURIComponent(hmac)}`;
    }

    const precheck = (shopUid: string) =>
      request(BASE_URL)
        .get('/api/integrations/makeshop/precheck')
        .query({ shopUid })
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .set('X-Workspace-Id', workspaceId);

    it('설치 기한이 지나 스캐너가 만료시킨 행의 shop_uid 로 다른 설치 대기 행이 설치를 이어 간다', async () => {
      const shopUid = newShopUid();
      const staleId = await insertPendingInstall({
        installToken: makeInstallToken(),
        mallId: shopUid,
      });

      // 만료 전에는 그 행이 같은 상점을 잡고 있다(대조군).
      const before = await precheck(shopUid);
      expect(before.status).toBe(200);
      expect(before.body.data.conflict).toBe(true);

      await expirePendingInstallsNow(db, [staleId]);
      const stale = await db.query<{
        status: string;
        status_reason: string | null;
        mall_id: string | null;
      }>(
        'SELECT status, status_reason, mall_id FROM integration WHERE id = $1',
        [staleId],
      );
      expect(stale.rows[0]).toEqual({
        status: 'expired',
        status_reason: 'install_timeout',
        mall_id: null,
      });

      const after = await precheck(shopUid);
      expect(after.status).toBe(200);
      expect(after.body.data).toEqual({ conflict: false });

      const installToken = makeInstallToken();
      const freshId = await insertPendingInstall({ installToken });
      const res = await request(BASE_URL)
        .get(`/api/3rd-party/makeshop/install/${installToken}`)
        .query(signedInstallQuery(shopUid));
      expect(res.status).toBe(302);
      const fresh = await db.query<{ mall_id: string | null }>(
        'SELECT mall_id FROM integration WHERE id = $1',
        [freshId],
      );
      expect(fresh.rows[0].mall_id).toBe(shopUid);
    });

    it('토큰 만료로 expired 가 된 행은 여전히 같은 shop_uid 의 설치를 막는다', async () => {
      const shopUid = newShopUid();
      await db.query(
        `INSERT INTO integration
          (workspace_id, service_type, auth_type, name, scope, status, status_reason,
           mall_id, credentials, created_by)
         VALUES ($1, 'makeshop', 'oauth2', $2, 'personal', 'expired', 'token_expired',
           $3, $4::jsonb, $5)`,
        [
          workspaceId,
          uniqueName('makeshop-token-expired'),
          shopUid,
          JSON.stringify({
            client_id: 'e2e-makeshop-client-id',
            client_secret: clientSecret,
            scopes: ['mall.read_product'],
            shop_uid: shopUid,
          }),
          owner.userId,
        ],
      );

      const check = await precheck(shopUid);
      expect(check.status).toBe(200);
      expect(check.body.data.conflict).toBe(true);

      const installToken = makeInstallToken();
      const pendingId = await insertPendingInstall({ installToken });
      const res = await request(BASE_URL)
        .get(`/api/3rd-party/makeshop/install/${installToken}`)
        .query(signedInstallQuery(shopUid));
      expect(res.status).toBe(409);
      expect(res.body?.code ?? res.body?.error?.code).toBe(
        'MAKESHOP_ALREADY_CONNECTED',
      );
      const pending = await db.query<{ mall_id: string | null }>(
        'SELECT mall_id FROM integration WHERE id = $1',
        [pendingId],
      );
      expect(pending.rows[0].mall_id).toBeNull();
    });
  });

  /**
   * NERV Task `CLE-T-TQ9Q0H` — 설치 콜백은 begin 과 같은 `(workspace_id, client_id)` advisory lock 아래에서 행을 다시
   * 읽고 쓴다. 잠금 대기에는 5초 상한이 있고 넘기면 503 `SERVICE_UNAVAILABLE` 이다. begin 대신 다른 연결이 같은 잠금을
   * 쥐고 begin 이 하는 쓰기(자격 증명 덮어쓰기)를 흉내 낸다.
   */
  describe('begin 과 같은 잠금 (CLE-T-TQ9Q0H)', () => {
    const lockKey = () =>
      `makeshop-pending:${workspaceId}:${createHash('sha256')
        .update('e2e-makeshop-client-id', 'utf8')
        .digest('hex')}`;

    function signedInstallQuery(shopUid: string): string {
      const ts = Math.floor(Date.now() / 1000).toString();
      const base = `shop_uid=${shopUid}&timestamp=${ts}&action_type=install`;
      const hmac = computeHmac(buildHmacMessage(base), clientSecret);
      return `${base}&hmac=${encodeURIComponent(hmac)}`;
    }

    /** 다른 연결이 advisory lock 을 기다리기 시작할 때까지 본다. 기다리기 전에 잠금을 풀면 경합을 재현하지 못한다. */
    async function waitForAdvisoryWaiter(): Promise<void> {
      const deadline = Date.now() + 4_000;
      while (Date.now() < deadline) {
        const r = await db.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`,
        );
        if (Number(r.rows[0].n) > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error('설치 콜백이 advisory lock 을 기다리지 않았다');
    }

    it('잠금을 쥔 begin 이 바꾼 scopes 를 설치 콜백이 옛 값으로 되돌리지 않는다', async () => {
      const shopUid = newShopUid();
      const installToken = makeInstallToken();
      const id = await insertPendingInstall({ installToken });

      const locker = createDbClient();
      await locker.connect();
      try {
        await locker.query('BEGIN');
        await locker.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          [lockKey()],
        );
        await locker.query(
          `UPDATE integration SET credentials = $2::jsonb WHERE id = $1`,
          [
            id,
            JSON.stringify({
              client_id: 'e2e-makeshop-client-id',
              client_secret: clientSecret,
              scopes: ['mall.read_product', 'mall.read_order'],
            }),
          ],
        );

        const pending = request(BASE_URL)
          .get(`/api/3rd-party/makeshop/install/${installToken}`)
          .query(signedInstallQuery(shopUid))
          .then((r) => r);
        await waitForAdvisoryWaiter();
        await locker.query('COMMIT');

        const res = await pending;
        expect(res.status).toBe(302);
        // state 에 실린 scope 도 begin 이 바꾼 값이다.
        expect(decodeURIComponent(res.headers.location)).toContain(
          'mall.read_order',
        );
      } finally {
        await locker.query('ROLLBACK').catch(() => undefined);
        await locker.end();
      }

      const row = await db.query<{
        mall_id: string | null;
        credentials: Record<string, unknown>;
      }>(`SELECT mall_id, credentials FROM integration WHERE id = $1`, [id]);
      expect(row.rows[0].mall_id).toBe(shopUid);
      // 서버는 암호화 키가 있으면 credentials 를 `enc:v1:` 봉투로 저장한다. 러너에는 키를 넣지 않으므로 서버와 같은 값을 쓴다.
      process.env.INTEGRATION_ENCRYPTION_KEY ??=
        '0123456789abcdef0123456789abcdef';
      expect(decryptJson(row.rows[0].credentials)).toMatchObject({
        scopes: ['mall.read_product', 'mall.read_order'],
        shop_uid: shopUid,
      });
    }, 30_000);

    it('잠금 대기가 5초를 넘기면 503 SERVICE_UNAVAILABLE 이고 행을 바꾸지 않는다', async () => {
      const shopUid = newShopUid();
      const installToken = makeInstallToken();
      const id = await insertPendingInstall({ installToken });

      const locker = createDbClient();
      await locker.connect();
      try {
        await locker.query('BEGIN');
        await locker.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          [lockKey()],
        );

        const res = await request(BASE_URL)
          .get(`/api/3rd-party/makeshop/install/${installToken}`)
          .query(signedInstallQuery(shopUid));
        expect(res.status).toBe(503);
        expect(res.body.error.code).toBe('SERVICE_UNAVAILABLE');
        expect(res.body.error.message).toBe(
          'The service is temporarily unavailable.',
        );
        expect(res.body.error.requestId).toMatch(UUID_V4);
      } finally {
        await locker.query('ROLLBACK').catch(() => undefined);
        await locker.end();
      }

      const row = await db.query<{ mall_id: string | null; status: string }>(
        `SELECT mall_id, status FROM integration WHERE id = $1`,
        [id],
      );
      expect(row.rows[0]).toEqual({ mall_id: null, status: 'pending_install' });
    }, 30_000);
  });
});
