import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';
import request from 'supertest';

import { SERVICE_REGISTRY } from '../src/modules/integrations/services/service-registry';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * e2e: Database · HTTP · 웹훅 통합의 연결 테스트가 실제 연결 경로를 탄다 —
 * spec/2-navigation/4-integration.md §5.3 · §5.4 · §9.2 `preview-test` 행.
 *
 * 종전에는 두 서비스에 transport tester 가 없어 필드 구조만 맞으면 «Connection successful» 이었다.
 * e2e 환경은 `ALLOW_PRIVATE_HOST_TARGETS` 를 켜지 않으므로(docker-compose.e2e.yml), 사설 host 를 가리키는
 * 통합은 SSRF 가드에 막혀야 한다 — 그 결과가 세 경로(preview-test · `:id/test` · rotate)에 모두 나타나는지가
 * 이 파일의 대상이다. 실제 접속 · 인증 분기는 테스터 unit spec 이 본다.
 *
 * rotate 실패는 400 `INTEGRATION_TEST_FAILED` 에러 봉투이고 테스트 결과 코드는 `error.details.testCode` 에 싣는다
 * (NERV CLE-INT-MANAGE 「에러 코드」, 2026-11-12 결정 · Task CLE-T-XCMNP6). 결과 코드가 없는 실패에 `details` 를 싣지 않는
 * 갈래는 HTTP 로 만들 수 없어(실제 테스터는 실패마다 코드를 싣는다) `integrations.service.spec.ts` 가 본다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

describe('Integration connection test — Database · HTTP · MCP · Webhook (e2e)', () => {
  let db: Client;
  let token: string;
  let workspaceId: string;

  // compose 의 postgres 서비스 — 사설 대역 IP 로 해석된다.
  const privateDb = {
    driver: 'postgres',
    host: 'postgres',
    port: 5432,
    database: 'clemvion_e2e',
    username: 'clemvion',
    password: 'clemvion-e2e',
    ssl: 'disable',
  };
  const loopbackHttp = {
    base_url: 'http://127.0.0.1:3011/api/health',
    token: 'e2e-token-old',
  };

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(BASE_URL, uniqueEmail('conntest'), db);
    token = owner.accessToken;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      token,
      uniqueName('CONNTEST'),
    );
  }, 60_000);

  afterAll(async () => {
    await db.end();
  });

  function post(path: string) {
    return request(BASE_URL)
      .post(path)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
  }

  async function createIntegration(body: {
    serviceType: string;
    authType: string;
    credentials: Record<string, unknown>;
  }): Promise<string> {
    const res = await post('/api/integrations').send({
      ...body,
      name: uniqueName(`conn-${body.serviceType}`),
      scope: 'personal',
    });
    expect(res.status).toBe(201);
    return (res.body.data as { id: string }).id;
  }

  it('A. preview-test — 사설 host 의 Database 는 DB_HOST_BLOCKED, host 는 응답에 싣지 않는다', async () => {
    const res = await post('/api/integrations/preview-test').send({
      serviceType: 'database',
      authType: 'connection_string',
      credentials: privateDb,
    });

    expect(res.status).toBe(200);
    const data = res.body.data as {
      success: boolean;
      code?: string;
      message: string;
    };
    expect(data.success).toBe(false);
    expect(data.code).toBe('DB_HOST_BLOCKED');
    expect(data.message).not.toContain('postgres');
  });

  it('B. preview-test — loopback base_url 의 HTTP 는 HTTP_BLOCKED', async () => {
    const res = await post('/api/integrations/preview-test').send({
      serviceType: 'http',
      authType: 'bearer_token',
      credentials: loopbackHttp,
    });

    expect(res.status).toBe(200);
    const data = res.body.data as {
      success: boolean;
      code?: string;
      message: string;
    };
    expect(data.success).toBe(false);
    expect(data.code).toBe('HTTP_BLOCKED');
    expect(data.message).not.toContain('127.0.0.1');
  });

  /**
   * MCP 는 주소 차단과 https 위반을 다른 코드로 돌려준다(NERV Task `CLE-T-DDN3MS`). e2e 환경은 `MCP_ALLOW_INSECURE_URL` 을
   * 켜지 않는다. 메시지에는 사용자가 적은 호스트 이름만 싣는다.
   */
  it.each([
    ['https://127.0.0.1/mcp', 'MCP_HOST_BLOCKED'],
    ['https://[::ffff:100.64.0.1]/mcp', 'MCP_HOST_BLOCKED'],
    ['http://mcp.example.com/mcp', 'MCP_HTTPS_REQUIRED'],
  ])('F. preview-test — MCP url %s 는 %s', async (url, code) => {
    const res = await post('/api/integrations/preview-test').send({
      serviceType: 'mcp',
      authType: 'none',
      credentials: { url },
    });

    expect(res.status).toBe(200);
    const data = res.body.data as {
      success: boolean;
      code?: string;
      message: string;
    };
    expect(data.success).toBe(false);
    expect(data.code).toBe(code);
  });

  /**
   * **표기만 바꾼 대상도 같은 가드에 걸린다** — HTTP · DB · Email 은 한 가드(`common/utils/ssrf/outbound-guard.ts`)를 쓴다(spec 4-integration §5.5).
   * 종전 HTTP · DB 가드는 IPv4-mapped IPv6 를 통과시켜, 아래 HTTP 입력은 백엔드 자신의 health 에 실제로 닿았다(127.0.0.1 에만
   * 바인드한 서버에 `[::ffff:127.0.0.1]` 이 200 — 실측). SMTP 가드는 CGNAT 를 통과시켰다.
   */
  it.each([
    [
      'http',
      'bearer_token',
      {
        base_url: 'http://[::ffff:127.0.0.1]:3011/api/health',
        token: 'e2e-token',
      },
      'HTTP_BLOCKED',
    ],
    [
      'database',
      'connection_string',
      { ...privateDb, host: '::ffff:127.0.0.1' },
      'DB_HOST_BLOCKED',
    ],
    [
      'email',
      'smtp',
      {
        host: '100.64.0.1',
        port: 587,
        secure: 'starttls',
        username: 'e2e@example.com',
        password: 'e2e-password',
        default_from: 'e2e@example.com',
      },
      'EMAIL_HOST_BLOCKED',
    ],
  ] as const)(
    'B2. preview-test — %s 가 IPv4-mapped 루프백 · CGNAT 를 가리키면 막힌다',
    async (serviceType, authType, credentials, code) => {
      const res = await post('/api/integrations/preview-test').send({
        serviceType,
        authType,
        credentials,
      });

      expect(res.status).toBe(200);
      const data = res.body.data as {
        success: boolean;
        code?: string;
        message: string;
      };
      expect(data.success).toBe(false);
      expect(data.code).toBe(code);
      // 차단 문구에 대상 주소를 싣지 않는다(정찰 면 축소)
      expect(data.message).not.toMatch(/ffff|100\.64|127\.0\.0\.1/);
    },
  );

  /**
   * Email host 를 사설 대역으로 풀리는 이름으로 준 경우(CLE-T-PTCRM4). compose 의 서비스 이름은 사설 IP 로 풀린다. Database 는
   * A 가 같은 경우(`postgres`)를 본다. 연결 테스트는 연결 전 판정에 더해 연결할 때 푼 주소도 판정하지만, 두 판정이 다른 답을
   * 받는 DNS rebinding 은 e2e 에서 만들 수 없다. 그 갈래는 실제 드라이버로 재현하는 unit spec(`database-connection.spec.ts` ·
   * `smtp-host-guard.connect-guard.spec.ts`)이 본다.
   */
  it('B3. preview-test — Email host 가 사설 대역으로 풀리는 이름이면 EMAIL_HOST_BLOCKED, 이름 · 주소를 싣지 않는다', async () => {
    const res = await post('/api/integrations/preview-test').send({
      serviceType: 'email',
      authType: 'smtp',
      credentials: {
        host: 'redis',
        port: 587,
        secure: 'starttls',
        username: 'e2e@example.com',
        password: 'e2e-password',
        default_from: 'e2e@example.com',
      },
    });

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      success: false,
      code: 'EMAIL_HOST_BLOCKED',
      message:
        'SMTP host points to a private/loopback address blocked by policy.',
    });
  });

  it('M. preview-test — base_url 이 없는 HTTP 는 성공이지만 자격 증명을 확인하지 못했다고 알린다', async () => {
    const res = await post('/api/integrations/preview-test').send({
      serviceType: 'http',
      authType: 'bearer_token',
      credentials: { token: 'e2e-token' },
    });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      success: true,
      verified: false,
      unverifiedReason: 'HTTP_BASE_URL_MISSING',
    });
  });

  it('C. 저장된 Database 통합의 :id/test 도 같은 테스터를 탄다', async () => {
    const id = await createIntegration({
      serviceType: 'database',
      authType: 'connection_string',
      credentials: privateDb,
    });

    const res = await post(`/api/integrations/${id}/test`).send();

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      success: false,
      code: 'DB_HOST_BLOCKED',
    });
  });

  /**
   * 도구 목록 조회(`GET /:id/mcp-tools`, NERV Task `CLE-T-BR5WZN`)도 저장된 주소에 실제로 접속하는 길이라 같은 가드를 탄다.
   * 목록을 받는 갈래는 가짜 서버를 쓰는 단위 스펙(`mcp-tool-list.service.spec.ts`)이 본다.
   */
  it.each([
    ['mcp', 'none', { url: 'https://127.0.0.1/mcp' }, 'MCP_HOST_BLOCKED'],
    [
      'mcp',
      'none',
      { url: 'http://mcp.example.com/mcp' },
      'MCP_HTTPS_REQUIRED',
    ],
    ['http', 'bearer_token', { token: 'x' }, 'INTEGRATION_TYPE_MISMATCH'],
  ])(
    'G. :id/mcp-tools — %s 통합(%s, %j)은 400 %s 이고 통합 상태와 활동 로그를 바꾸지 않는다',
    async (serviceType, authType, credentials, code) => {
      const id = await createIntegration({
        serviceType,
        authType,
        credentials,
      });
      const res = await request(BASE_URL)
        .get(`/api/integrations/${id}/mcp-tools`)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', workspaceId);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe(code);
      expect(JSON.stringify(res.body)).not.toMatch(/\/mcp|token/);
      const row = await db.query<{ status: string }>(
        'SELECT status FROM integration WHERE id = $1',
        [id],
      );
      expect(row.rows[0].status).toBe('connected');
      const usage = await db.query(
        'SELECT 1 FROM integration_usage_log WHERE integration_id = $1',
        [id],
      );
      expect(usage.rowCount).toBe(0);
    },
  );

  /**
   * 서비스 목록은 인증 없는 MCP 서버를 받는데 `integration.auth_type` 의 CHECK 에 `none` 이 없어 저장이 500 으로 실패했다(V167).
   * 연결에 성공하는 갈래는 가짜 서버를 쓰는 `sop-tool-mcp.e2e-spec.ts` 가 본다. 교체 API 는 인증 방식을 받지 않으므로 다른
   * 방식의 통합이 `none` 으로 바뀌는 길은 없다.
   */
  it('H. 인증 없는 MCP 통합도 저장되고 연결 테스트와 rotate 가 같은 테스터를 탄다', async () => {
    const id = await createIntegration({
      serviceType: 'mcp',
      authType: 'none',
      credentials: { url: 'https://127.0.0.1/mcp' },
    });
    const readRow = () =>
      db.query<{ auth_type: string; credentials: string }>(
        'SELECT auth_type, credentials::text AS credentials FROM integration WHERE id = $1',
        [id],
      );
    const before = (await readRow()).rows[0];
    expect(before.auth_type).toBe('none');

    const tested = await post(`/api/integrations/${id}/test`).send();
    expect(tested.status).toBe(200);
    expect(tested.body.data).toMatchObject({
      success: false,
      code: 'MCP_HOST_BLOCKED',
    });

    const rotated = await post(`/api/integrations/${id}/rotate`).send({
      credentials: { url: 'http://mcp.example.com/mcp' },
    });
    expect(rotated.status).toBe(400);
    expect(rotated.body.error).toMatchObject({
      code: 'INTEGRATION_TEST_FAILED',
      details: { testCode: 'MCP_HTTPS_REQUIRED' },
    });
    expect((await readRow()).rows[0]).toEqual(before);
  });

  /** 등록 화면이 받는 `none` 과 기본 헤더(NERV Task `CLE-T-81KHAF`). 인증 방식 미지원으로 끝나지 않고 접속까지 간다. */
  it('L. 인증 없는 HTTP 통합은 기본 헤더와 함께 저장되고 세 연결 테스트 경로가 접속을 시도한다', async () => {
    const credentials = {
      base_url: 'http://127.0.0.1:3011/api/health',
      default_headers: { 'X-Tenant': 'acme' },
    };
    const preview = await post('/api/integrations/preview-test').send({
      serviceType: 'http',
      authType: 'none',
      credentials,
    });
    expect(preview.status).toBe(200);
    expect(preview.body.data).toMatchObject({
      success: false,
      code: 'HTTP_BLOCKED',
    });

    const id = await createIntegration({
      serviceType: 'http',
      authType: 'none',
      credentials,
    });
    const detail = await request(BASE_URL)
      .get(`/api/integrations/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({ authType: 'none', credentials });

    const tested = await post(`/api/integrations/${id}/test`).send();
    expect(tested.status).toBe(200);
    expect(tested.body.data).toMatchObject({
      success: false,
      code: 'HTTP_BLOCKED',
    });

    const rotated = await post(`/api/integrations/${id}/rotate`).send({
      credentials: { default_headers: { 'X-Tenant': 'other' } },
    });
    expect(rotated.status).toBe(400);
    expect(rotated.body.error).toMatchObject({
      code: 'INTEGRATION_TEST_FAILED',
      details: { testCode: 'HTTP_BLOCKED' },
    });
  });

  /**
   * 웹훅도 실제로 접속한다(NERV Task `CLE-T-6ZE6TF`). 저장된 웹훅 통합의 실제 접속 갈래는 가짜 서버를 쓰는
   * `sop-tool-message.e2e-spec.ts` 가 본다.
   */
  it('J. 웹훅 — 사설 주소는 preview-test · :id/test · rotate 모두 HTTP_BLOCKED 이고 url 을 싣지 않는다', async () => {
    const blockedHook = {
      url: 'http://127.0.0.1:3011/services/e2e-hook-token?key=e2e-query',
      method: 'POST',
    };
    const leaked = /127\.0\.0\.1|e2e-hook-token|e2e-query/;

    const previewed = await post('/api/integrations/preview-test').send({
      serviceType: 'webhook',
      authType: 'webhook_outbound',
      credentials: blockedHook,
    });
    expect(previewed.status).toBe(200);
    expect(previewed.body.data).toEqual({
      success: false,
      code: 'HTTP_BLOCKED',
      message: 'Request blocked by SSRF policy.',
    });

    const id = await createIntegration({
      serviceType: 'webhook',
      authType: 'webhook_outbound',
      credentials: blockedHook,
    });
    const tested = await post(`/api/integrations/${id}/test`).send();
    expect(tested.status).toBe(200);
    expect(tested.body.data).toMatchObject({
      success: false,
      code: 'HTTP_BLOCKED',
    });

    const readCredentials = async () =>
      (
        await db.query<{ credentials: string }>(
          'SELECT credentials::text AS credentials FROM integration WHERE id = $1',
          [id],
        )
      ).rows[0].credentials;
    const before = await readCredentials();
    const rotated = await post(`/api/integrations/${id}/rotate`).send({
      credentials: { ...blockedHook, signing_secret: 'e2e-new-secret' },
    });
    expect(rotated.status).toBe(400);
    expect(rotated.body.error).toMatchObject({
      code: 'INTEGRATION_TEST_FAILED',
      details: { testCode: 'HTTP_BLOCKED' },
    });
    expect(await readCredentials()).toBe(before);
    expect(JSON.stringify([tested.body, rotated.body])).not.toMatch(leaked);
  });

  it('K. 웹훅 — 발송이 보내기 전에 거르는 값은 접속하지 않고 INTEGRATION_INCOMPLETE 다', async () => {
    const res = await post('/api/integrations/preview-test').send({
      serviceType: 'webhook',
      authType: 'webhook_outbound',
      credentials: {
        url: 'https://user:e2e-password@hooks.example.com/hook',
        method: 'POST',
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      success: false,
      code: 'INTEGRATION_INCOMPLETE',
    });
    expect(JSON.stringify(res.body)).not.toContain('e2e-password');
  });

  it('I. auth_type CHECK 는 검증된 하나이고 서비스 목록의 인증 방식을 모두 받는다', async () => {
    const { rows } = await db.query<{
      conname: string;
      validated: boolean;
      def: string;
    }>(
      `SELECT c.conname, c.convalidated AS validated, pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c
        WHERE c.conrelid = 'integration'::regclass AND c.contype = 'c'
          AND pg_get_constraintdef(c.oid) LIKE '%auth_type%'`,
    );
    expect(rows.map((r) => [r.conname, r.validated])).toEqual([
      ['integration_auth_type_check', true],
    ]);
    const offered = SERVICE_REGISTRY.flatMap(({ authVariants }) =>
      authVariants.map(({ authType }) => authType),
    );
    expect(offered).toContain('none');
    for (const authType of offered) {
      expect(rows[0].def).toContain(`'${authType}'`);
    }
  });

  it('D. rotate — 새 자격증명이 테스트를 통과하지 못하면 교체하지 않는다', async () => {
    // base_url 이 없는 HTTP 통합으로 만든다(테스터가 호출하지 않는다) — 회전 입력만 loopback 을 가리킨다.
    const id = await createIntegration({
      serviceType: 'http',
      authType: 'bearer_token',
      credentials: { token: 'e2e-token-old' },
    });

    // 생성도 `last_rotated_at` 을 채우므로 «null» 이 아니라 «회전 전과 같다» 로 본다. 자격증명은 저장할 때마다 새 IV 로
    // 암호화되므로 암호문이 그대로면 저장이 일어나지 않은 것이다.
    const readRow = () =>
      db.query<{ last_rotated_at: Date | null; credentials: string }>(
        'SELECT last_rotated_at, credentials::text AS credentials FROM integration WHERE id = $1',
        [id],
      );
    const before = (await readRow()).rows[0];

    const res = await post(`/api/integrations/${id}/rotate`).send({
      credentials: loopbackHttp,
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: 'INTEGRATION_TEST_FAILED',
      details: { testCode: 'HTTP_BLOCKED' },
    });
    // 테스트 결과의 차단 문구를 그대로 싣고, 차단된 host 는 싣지 않는다(B 와 같은 규칙).
    expect(typeof res.body.error.message).toBe('string');
    expect(res.body.error.message).not.toMatch(/127\.0\.0\.1/);
    const after = (await readRow()).rows[0];
    expect(after).toEqual(before);
  });

  it('E. rotate 성공 — 바꾸는 컬럼만 저장해도 자격증명은 암호화돼 저장되고 회전 시각이 바뀐다', async () => {
    // rotate 는 엔티티 전체가 아니라 바꾸는 컬럼만 `save` 한다(동시 logUsage 의 lastUsedAt 을 되돌리지 않으려고).
    // 부분 객체 저장에서도 컬럼 transformer(암호화)가 걸리는지는 실제 DB 로만 확인된다.
    const id = await createIntegration({
      serviceType: 'http',
      authType: 'bearer_token',
      credentials: { token: 'e2e-rotate-old' },
    });
    const readRow = () =>
      db.query<{
        last_rotated_at: Date;
        updated_at: Date;
        credentials: string;
      }>(
        'SELECT last_rotated_at, updated_at, credentials::text AS credentials FROM integration WHERE id = $1',
        [id],
      );
    const before = (await readRow()).rows[0];
    const secret = `e2e-rotate-new-${Date.now()}`;

    const res = await post(`/api/integrations/${id}/rotate`).send({
      credentials: { token: secret },
    });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ id, status: 'connected' });
    const after = (await readRow()).rows[0];
    expect(after.credentials).not.toBe(before.credentials);
    expect(after.credentials).not.toContain(secret);
    expect(new Date(after.last_rotated_at).getTime()).toBeGreaterThan(
      new Date(before.last_rotated_at).getTime(),
    );
    // 응답의 updatedAt 이 회전 전 값이 아니라 DB 에 저장된 값과 같다(부분 save 의 반환값을 쓰지 않으므로 명시해 둔 것).
    expect(new Date(res.body.data.updatedAt as string).getTime()).toBe(
      new Date(after.updated_at).getTime(),
    );
    expect(new Date(after.updated_at).getTime()).toBeGreaterThan(
      new Date(before.updated_at).getTime(),
    );
  });
});
