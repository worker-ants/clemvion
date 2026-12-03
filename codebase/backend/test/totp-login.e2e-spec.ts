import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';
import request from 'supertest';
import { generateSync } from 'otplib';

import { createDbClient, uniqueEmail } from './helpers/db';
import { registerAndLogin, TEST_PASSWORD } from './helpers/auth';
import { enableTotp } from './helpers/totp';

/**
 * e2e: TOTP 로그인 2단계(`POST /api/auth/login/totp`) (CLE-T-4C2EKG).
 *
 * `AuthService.loginWithTotp` 가 검증 콜백 대신 주입한 `TotpService` 로 코드를 확인하도록
 * 바꾼 뒤에도 응답과 기록이 그대로인지 실 DB 로 본다. 틀린 코드는 401 `TOTP_INVALID` 이고
 * 로그인 이력에 `totp_failed` 가 남으며 비밀번호 실패 횟수(`login_attempts`)는 늘지 않는다.
 * 맞는 코드는 토큰을 발급하고 `login_success` 를 남긴다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

describe('TOTP 로그인 2단계 (e2e)', () => {
  let db: Client;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  /** 지금 유효한 코드와 앞뒤 시간 창 코드를 모두 피한 6자리 코드. */
  function wrongCode(secret: string): string {
    const valid = Number(generateSync({ secret }));
    return String((valid + 500_000) % 1_000_000).padStart(6, '0');
  }

  /** 비밀번호 단계를 통과해 challengeToken 을 받는다. */
  async function passwordStep(email: string): Promise<string> {
    const res = await request(BASE_URL)
      .post('/api/auth/login')
      .send({ email, password: TEST_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.data.requires2fa).toBe(true);
    expect(res.body.data.methods).toEqual(['totp']);
    return res.body.data.challengeToken as string;
  }

  function totpStep(challengeToken: string, code: string) {
    return request(BASE_URL)
      .post('/api/auth/login/totp')
      .send({ challengeToken, code });
  }

  async function countEvents(
    userId: string,
    event: string,
    failureReason: string | null,
  ): Promise<number> {
    const res = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM login_history
        WHERE user_id = $1 AND event = $2
          AND failure_reason IS NOT DISTINCT FROM $3`,
      [userId, event, failureReason],
    );
    return Number(res.rows[0].n);
  }

  async function loginAttempts(userId: string): Promise<number> {
    const res = await db.query<{ login_attempts: number }>(
      `SELECT login_attempts FROM "user" WHERE id = $1`,
      [userId],
    );
    return res.rows[0].login_attempts;
  }

  it('틀린 코드면 401 TOTP_INVALID 이고 totp_failed 가 남으며 login_attempts 는 그대로다', async () => {
    const user = await registerAndLogin(
      BASE_URL,
      uniqueEmail('totp-login-wrong'),
      db,
    );
    const { secret } = await enableTotp(BASE_URL, user.accessToken);
    const challengeToken = await passwordStep(user.email);
    // 가입 직후 로그인이 이미 login_success 를 남겼으므로 TOTP 단계 전후의 차이를 본다.
    const attemptsBefore = await loginAttempts(user.userId);
    const successBefore = await countEvents(user.userId, 'login_success', null);

    const res = await totpStep(challengeToken, wrongCode(secret));

    expect(res.status).toBe(401);
    // 에러 본문에는 요청마다 다른 requestId 가 함께 실린다.
    expect(res.body.error).toMatchObject({
      code: 'TOTP_INVALID',
      message: 'The verification code is incorrect.',
    });
    expect(res.body.data?.accessToken).toBeUndefined();
    expect(await countEvents(user.userId, 'totp_failed', 'TOTP_INVALID')).toBe(
      1,
    );
    expect(await countEvents(user.userId, 'login_success', null)).toBe(
      successBefore,
    );
    expect(await loginAttempts(user.userId)).toBe(attemptsBefore);
  }, 60_000);

  it('맞는 코드면 200 으로 토큰을 받고 login_success 가 남는다', async () => {
    const user = await registerAndLogin(
      BASE_URL,
      uniqueEmail('totp-login-ok'),
      db,
    );
    const { secret } = await enableTotp(BASE_URL, user.accessToken);
    const challengeToken = await passwordStep(user.email);
    const successBefore = await countEvents(user.userId, 'login_success', null);

    const res = await totpStep(challengeToken, generateSync({ secret }));

    expect(res.status).toBe(200);
    expect(typeof res.body.data.accessToken).toBe('string');
    expect(await countEvents(user.userId, 'login_success', null)).toBe(
      successBefore + 1,
    );
    expect(await countEvents(user.userId, 'totp_failed', 'TOTP_INVALID')).toBe(
      0,
    );
  }, 60_000);
});
