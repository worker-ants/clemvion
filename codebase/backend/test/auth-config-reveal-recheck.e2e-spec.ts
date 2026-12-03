import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import {
  registerAndLogin,
  createTeamWorkspace,
  TEST_PASSWORD,
} from './helpers/auth';
import { setupTotp } from './helpers/totp';

/**
 * e2e: 인증 설정 평문 보기(reveal)의 비밀번호 재확인
 * ([외부 호출 인증 설정 — 마스킹과 평문 보기](CLE-TRIG-AUTHCFG-REVEAL), REQ-AUTHCFG-015,
 * NERV Task `CLE-T-GJ974X` · `CLE-T-F7PY0T`).
 *
 * 평문 보기는 다른 재확인 라우트와 같은 `AuthService.verifyPasswordForUser` 로 비밀번호를 대조한다. 그래서 틀린
 * 비밀번호는 401 `PASSWORD_INVALID`, 비밀번호가 없는 계정은 401 `PASSWORD_REQUIRED` 이고, 틀린 횟수는 다른 재확인
 * 라우트와 합쳐 사용자 단위 한도(10회)로 센다. 한도에 닿으면 맞는 비밀번호라도 429 `RATE_LIMITED` 다.
 * 길이 규칙(8~128자)은 공용 DTO 를 상속해 대조하기 전에 400 으로 거부한다. 거부한 요청은 감사 기록을 남기지 않는다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const WRONG_PASSWORD = 'Wrong!Passw0rd';
const FAILURE_LIMIT = 10;

interface Seeded {
  userId: string;
  token: string;
  workspaceId: string;
  configId: string;
}

describe('인증 설정 평문 보기의 비밀번호 재확인 (e2e)', () => {
  let db: Client;

  /** 새 사용자 · 팀 워크스페이스 · Bearer 토큰 인증 설정을 만든다. 실패 카운터가 테스트끼리 섞이지 않게 테스트마다 부른다. */
  async function seed(prefix: string): Promise<Seeded> {
    const user = await registerAndLogin(BASE_URL, uniqueEmail(prefix), db);
    const workspaceId = await createTeamWorkspace(
      BASE_URL,
      user.accessToken,
      uniqueName(prefix.toUpperCase()),
    );
    const res = await request(BASE_URL)
      .post('/api/auth-configs')
      .set('Authorization', `Bearer ${user.accessToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: uniqueName(prefix), type: 'bearer_token', config: {} });
    expect(res.status).toBe(201);
    return {
      userId: user.userId,
      token: user.accessToken,
      workspaceId,
      configId: res.body.data.id as string,
    };
  }

  function reveal(s: Seeded, body: Record<string, unknown>) {
    return request(BASE_URL)
      .post(`/api/auth-configs/${s.configId}/reveal`)
      .set('Authorization', `Bearer ${s.token}`)
      .set('X-Workspace-Id', s.workspaceId)
      .send(body);
  }

  async function revealAuditCount(s: Seeded): Promise<number> {
    const row = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log
        WHERE workspace_id = $1 AND action = 'auth_config.reveal' AND resource_id = $2`,
      [s.workspaceId, s.configId],
    );
    return row.rows[0].n;
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  it('틀린 비밀번호는 401 PASSWORD_INVALID 이고 맞으면 평문과 감사 기록 1건이다', async () => {
    const s = await seed('acrvl-ok');

    const wrong = await reveal(s, { password: WRONG_PASSWORD });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('PASSWORD_INVALID');
    expect(await revealAuditCount(s)).toBe(0);

    const ok = await reveal(s, { password: TEST_PASSWORD });
    expect(ok.status).toBe(200);
    expect(ok.body.data.config).toEqual({
      token: expect.any(String),
    });
    expect(await revealAuditCount(s)).toBe(1);
  }, 60_000);

  it.each<[string, unknown]>([
    ['8자 미만', 'Short!1'],
    ['문자열이 아님', 12345678],
    ['없음', undefined],
  ])(
    'password 가 %s 이면 대조하기 전에 400 VALIDATION_ERROR 다',
    async (_label, password) => {
      const s = await seed('acrvl-dto');
      const res = await reveal(s, password === undefined ? {} : { password });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(await revealAuditCount(s)).toBe(0);
    },
    60_000,
  );

  it('비밀번호가 없는 계정은 401 PASSWORD_REQUIRED 다', async () => {
    const s = await seed('acrvl-nopw');
    await db.query('UPDATE "user" SET password_hash = NULL WHERE id = $1', [
      s.userId,
    ]);

    const res = await reveal(s, { password: TEST_PASSWORD });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('PASSWORD_REQUIRED');
    expect(await revealAuditCount(s)).toBe(0);
  }, 60_000);

  it('다른 재확인 라우트와 틀린 횟수를 합쳐 한도에 닿으면 맞는 비밀번호도 429 다', async () => {
    const s = await seed('acrvl-limit');

    // 각 라우트에는 라우트별 한도(분당 10회)보다 적게 보내서 사용자 단위 카운터만 한도에 닿게 한다.
    for (let i = 0; i < FAILURE_LIMIT / 2; i += 1) {
      const r = await reveal(s, { password: WRONG_PASSWORD });
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('PASSWORD_INVALID');

      const setup = await setupTotp(BASE_URL, s.token, WRONG_PASSWORD);
      expect(setup.status).toBe(401);
      expect(setup.body.error.code).toBe('PASSWORD_INVALID');
    }

    const blocked = await reveal(s, { password: TEST_PASSWORD });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(await revealAuditCount(s)).toBe(0);
  }, 120_000);
});
