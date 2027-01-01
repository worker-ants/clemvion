import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * e2e: integration credentials 라이프사이클 — spec/4-nodes/4-integration.
 *
 * 보호 대상:
 *   - credentials 는 응답에서 항상 마스킹 (secret 필드가 raw 노출되지 않는다)
 *   - DB 에는 암호화되어 저장
 *   - cross-workspace 격리
 *   - rotate 가 secret 값을 교체
 *   - 생성 · 교체가 `__` 로 시작하는 credentials 키를 400 으로 거부
 *   - delete 시 본인 워크스페이스의 자원만 제거
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

describe('Integration credentials (e2e)', () => {
  let db: Client;
  let token: string;
  let workspaceId: string;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(BASE_URL, uniqueEmail('integ'), db);
    token = owner.accessToken;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      token,
      uniqueName('INTEG'),
    );
  }, 60_000);

  afterAll(async () => {
    await db.end();
  });

  async function createHttpApiKey(
    name: string,
    apiKey: string,
  ): Promise<string> {
    const res = await request(BASE_URL)
      .post('/api/integrations')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .send({
        serviceType: 'http',
        name,
        authType: 'api_key',
        credentials: {
          base_url: 'https://api.example.com',
          location: 'header',
          key_name: 'X-Api-Key',
          value: apiKey,
        },
        scope: 'personal',
      });
    expect(res.status).toBe(201);
    return (res.body.data as { id: string }).id;
  }

  it('A. create 응답에서 credentials.value 는 raw 가 아닌 마스킹된 값', async () => {
    const id = await createHttpApiKey(
      uniqueName('inkey-a'),
      'sk-very-secret-1234',
    );

    const get = await request(BASE_URL)
      .get(`/api/integrations/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(get.status).toBe(200);
    const creds = get.body.data.credentials as Record<string, unknown>;
    const value = typeof creds.value === 'string' ? creds.value : '';
    expect(value).not.toBe('sk-very-secret-1234');
    expect(value.length).toBeGreaterThan(0); // 마스킹된 형태이지만 비어있지 않아야 함
  });

  it('B. DB 에는 평문이 아닌 암호화/해시된 값으로 저장 (raw 검색 0건)', async () => {
    const secret = `sk-${Date.now()}-RAW-SECRET-${Math.random()}`;
    await createHttpApiKey(uniqueName('inkey-b'), secret);

    const rows = await db.query<{ id: string }>(
      'SELECT id FROM integration WHERE workspace_id = $1 AND credentials::text LIKE $2',
      [workspaceId, `%${secret}%`],
    );
    // credentials JSONB 안에 plaintext 그대로 보이면 안 됨.
    expect(rows.rows.length).toBe(0);
  });

  it('C. cross-workspace 격리 — 다른 워크스페이스 owner 가 GET 시 404/403', async () => {
    const id = await createHttpApiKey(uniqueName('inkey-c'), 'sk-c');

    const intruder = await registerAndLogin(
      BASE_URL,
      uniqueEmail('integ-x'),
      db,
    );
    const otherWs = await createTeamWorkspace(
      BASE_URL,
      intruder.accessToken,
      uniqueName('X'),
    );

    const cross = await request(BASE_URL)
      .get(`/api/integrations/${id}`)
      .set('Authorization', `Bearer ${intruder.accessToken}`)
      .set('X-Workspace-Id', otherWs);
    expect([403, 404]).toContain(cross.status);
  });

  it('D. delete → 204 후속 GET 404', async () => {
    const id = await createHttpApiKey(uniqueName('inkey-d'), 'sk-d');

    const del = await request(BASE_URL)
      .delete(`/api/integrations/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect([200, 204]).toContain(del.status);

    const get = await request(BASE_URL)
      .get(`/api/integrations/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(get.status).toBe(404);
  });

  it('E. PATCH 이름 → 200, credentials 는 응답에서 여전히 마스킹', async () => {
    const id = await createHttpApiKey(uniqueName('inkey-e'), 'sk-e');
    const newName = uniqueName('inkey-e-renamed');

    const patch = await request(BASE_URL)
      .patch(`/api/integrations/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: newName });
    expect(patch.status).toBe(200);
    expect(patch.body.data.name).toBe(newName);

    const creds = patch.body.data.credentials as Record<string, unknown>;
    if (creds && typeof creds.value === 'string') {
      expect(creds.value).not.toBe('sk-e');
    }
  });

  it('F. list 에서 자기 워크스페이스 통합만 보임', async () => {
    const myId = await createHttpApiKey(uniqueName('inkey-f-mine'), 'sk-mine');

    const intruder = await registerAndLogin(
      BASE_URL,
      uniqueEmail('integ-f'),
      db,
    );
    const otherWs = await createTeamWorkspace(
      BASE_URL,
      intruder.accessToken,
      uniqueName('OTHER'),
    );
    await request(BASE_URL)
      .post('/api/integrations')
      .set('Authorization', `Bearer ${intruder.accessToken}`)
      .set('X-Workspace-Id', otherWs)
      .send({
        serviceType: 'http',
        name: 'other-side',
        authType: 'api_key',
        credentials: {
          base_url: 'https://x.example.com',
          location: 'header',
          key_name: 'X-Api-Key',
          value: 'sk-other',
        },
        scope: 'personal',
      })
      .expect(201);

    const myList = await request(BASE_URL)
      .get('/api/integrations')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(myList.status).toBe(200);
    const items =
      (myList.body.data as { items?: Array<{ id: string; name: string }> })
        .items ?? (myList.body.data as Array<{ id: string; name: string }>);
    const names = items.map((i) => i.name);
    expect(items.some((i) => i.id === myId)).toBe(true);
    expect(names).not.toContain('other-side');
  });

  /**
   * `__` 로 시작하는 이름은 복호화하지 못한 자격 증명의 표식이 쓴다. 표식을 그대로 저장하면 `__original_ciphertext` 에
   * 적힌 값이 암호화되지 않은 채 남았다(NERV Task `CLE-T-WANRPY`).
   */
  describe('`__` 로 시작하는 credentials 키', () => {
    function rejectedFields(res: request.Response): string[] {
      const details: unknown = res.body?.error?.details;
      expect({
        status: res.status,
        code: res.body?.error?.code,
        isArray: Array.isArray(details),
      }).toStrictEqual({
        status: 400,
        code: 'VALIDATION_ERROR',
        isArray: true,
      });
      const items = details as Array<{ field: string; code: string }>;
      for (const d of items) expect(d.code).toBe('INVALID_FIELD');
      return items.map((d) => d.field);
    }

    it('G. 생성 — 표식 키를 보내면 400 이고 저장하지 않는다', async () => {
      const name = uniqueName('inkey-g');
      const res = await request(BASE_URL)
        .post('/api/integrations')
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', workspaceId)
        .send({
          serviceType: 'http',
          name,
          authType: 'bearer_token',
          credentials: {
            token: 'sk-g',
            __unreadable: true,
            __original_ciphertext: 'not-encrypted',
          },
          scope: 'personal',
        });
      expect(rejectedFields(res)).toEqual([
        'credentials.__unreadable',
        'credentials.__original_ciphertext',
      ]);
      const rows = await db.query(
        'SELECT id FROM integration WHERE workspace_id = $1 AND name = $2',
        [workspaceId, name],
      );
      expect(rows.rows).toHaveLength(0);
    });

    it('H. 교체 — `__` 키를 보내면 400 이고 저장된 행을 바꾸지 않는다', async () => {
      const id = await createHttpApiKey(uniqueName('inkey-h'), 'sk-h');
      const readRow = async () =>
        (
          await db.query<{ credentials: string; last_rotated_at: Date }>(
            'SELECT credentials::text AS credentials, last_rotated_at FROM integration WHERE id = $1',
            [id],
          )
        ).rows[0];
      const before = await readRow();

      const res = await request(BASE_URL)
        .post(`/api/integrations/${id}/rotate`)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', workspaceId)
        .send({
          credentials: {
            __unreadable: true,
            __original_ciphertext: 'not-encrypted',
          },
        });
      expect(rejectedFields(res)).toEqual([
        'credentials.__unreadable',
        'credentials.__original_ciphertext',
      ]);
      expect(await readRow()).toEqual(before);
    });
  });

  it('I. 생성 — 헤더로 보낼 수 없는 HTTP 기본 헤더는 400 이고 저장하지 않는다', async () => {
    const name = uniqueName('inhdr-i');
    const res = await request(BASE_URL)
      .post('/api/integrations')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .send({
        serviceType: 'http',
        name,
        authType: 'none',
        credentials: { default_headers: { 'X-Version': 2 } },
        scope: 'personal',
      });
    expect({ status: res.status, code: res.body?.error?.code }).toEqual({
      status: 400,
      code: 'INTEGRATION_INVALID_CREDENTIALS',
    });
    const rows = await db.query(
      'SELECT id FROM integration WHERE workspace_id = $1 AND name = $2',
      [workspaceId, name],
    );
    expect(rows.rows).toHaveLength(0);
  });
});
