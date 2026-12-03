import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { createHash, randomUUID } from 'crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import request from 'supertest';
import { verifyRegistrationResponse } from '@simplewebauthn/server';

import { createDbClient, uniqueEmail } from './helpers/db';
import {
  TEST_PASSWORD,
  registerAndLogin,
  extractRefreshCookie,
} from './helpers/auth';
import {
  RP_ID,
  RP_ORIGIN,
  SoftWebAuthnDevice,
  type SoftKeyAlgorithm,
  registerDevice,
  loginForWebauthnChallenge,
  fetchAuthOptions,
  fetchRegistrationOptions,
} from './helpers/webauthn';
import { raceUnderHeldLock, waitForLockWaiters } from './helpers/concurrency';

/**
 * e2e: WebAuthn(Passkey · 보안 키) 2FA 의 HTTP → service → DB 전 구간을 실 인프라에서
 * 검증한다. `webauthn.service.spec.ts` 는 `@simplewebauthn/server` 와 챌린지 기록을 mock
 * 하므로 실제 attestation/assertion 검증·DB persist·트랜잭션 경계(counter 역행 시 credential
 * 삭제 + 세션 revoke 의 원자성)·서명 검증과 counter 판정 순서(케이스 O · P)·Redis 에 둔
 * Passkey 인증 챌린지 1회 사용(케이스 Q · R · S)은 cover 하지 못한다 — 본 suite 가 그 갭을
 * 메운다.
 *
 * 동시 요청 케이스: T(첫 등록 두 건) · U(같은 인증기 두 건) · V(다른 사용자의 같은 credential ID) ·
 * X(마지막 삭제 × 첫 등록) · Y(복구 코드와 역행 삭제가 거치는 사용자 행 잠금). W 는 삭제의 비밀번호 재확인이다.
 *
 * spec: CLE-ACCT-SIGNIN 「Passkey 등록·인증 흐름」 · 「sign counter 역행과 동시성」.
 * 활성 전제: docker-compose.e2e.yml backend-e2e 가 WEBAUTHN_RP_ID / WEBAUTHN_ORIGIN 을
 *   설정해 기능을 켜둔다(미설정 시 503). helper 의 RP_ID/RP_ORIGIN 과 반드시 일치.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

const V152_SQL = readFileSync(
  join(
    __dirname,
    '..',
    'migrations',
    'V152__webauthn_device_name_empty_to_null.sql',
  ),
  'utf8',
);

interface CredentialRow {
  id: string;
  counter: string;
  last_used_at: string | null;
}

describe('WebAuthn 2FA (e2e)', () => {
  let db: Client;
  /** 동시 요청 케이스(T · U · V · X · Y)에서 락을 쥐는 쪽. 요청이 도는 동안 열려 있어야 해서 따로 둔다. */
  let locker: Client;
  /** `locker` 의 백엔드 pid. Y 가 `waitForLockWaiters` 로 대기 줄을 볼 때 쓴다. */
  let lockerPid: number;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    locker = createDbClient();
    await locker.connect();
    const pid = await locker.query<{ pid: number }>(
      'SELECT pg_backend_pid() AS pid',
    );
    lockerPid = pid.rows[0].pid;
  }, 30_000);

  afterAll(async () => {
    await locker.end();
    await db.end();
  });

  async function credentialRows(userId: string): Promise<CredentialRow[]> {
    const res = await db.query<CredentialRow>(
      'SELECT id, counter, last_used_at FROM webauthn_credential WHERE user_id = $1',
      [userId],
    );
    return res.rows;
  }

  async function latestWebauthnFailure(
    userId: string,
  ): Promise<string | null | undefined> {
    const res = await db.query<{ failure_reason: string | null }>(
      `SELECT failure_reason FROM login_history
         WHERE user_id = $1 AND event = 'webauthn_failed'
         ORDER BY created_at DESC LIMIT 1`,
      [userId],
    );
    return res.rows[0]?.failure_reason;
  }

  /** 로그인 1단계를 통과하고 Passkey 인증 옵션까지 받는다. */
  async function startPasskeyLogin(email: string): Promise<{
    challengeToken: string;
    challenge: string;
    optionsToken: string;
  }> {
    const challengeToken = await loginForWebauthnChallenge(
      BASE_URL,
      email,
      TEST_PASSWORD,
    );
    const { challenge, optionsToken } = await fetchAuthOptions(
      BASE_URL,
      challengeToken,
    );
    return { challengeToken, challenge, optionsToken };
  }

  function postPasskeyVerify(body: {
    challengeToken: string;
    optionsToken: string;
    response: unknown;
  }) {
    return request(BASE_URL)
      .post('/api/auth/2fa/webauthn/authenticate/verify')
      .send(body);
  }

  /** Passkey 삭제. 비밀번호를 본문으로 받는 POST 다(CLE-ACCT-SIGNIN-PASSKEY 「Passkey 삭제」). */
  function deleteCredential(
    accessToken: string,
    credentialUuid: string,
    body: Record<string, unknown>,
  ) {
    return request(BASE_URL)
      .post(`/api/auth/2fa/webauthn/credentials/${credentialUuid}/delete`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send(body);
  }

  /** 등록 옵션을 받아 두고 나중에 보낼 등록 검증 요청을 만든다. 동시 등록 케이스가 쓴다. */
  async function prepareRegisterVerify(
    accessToken: string,
    device: SoftWebAuthnDevice,
  ): Promise<() => Promise<{ status: number; body: any }>> {
    const { challenge, optionsToken } = await fetchRegistrationOptions(
      BASE_URL,
      accessToken,
    );
    const response = device.registrationResponse(challenge);
    return () =>
      request(BASE_URL)
        .post('/api/auth/2fa/webauthn/register/verify')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ optionsToken, response, deviceName: 'e2e-race' })
        .then(
          (res) => ({ status: res.status, body: res.body }),
          () => ({ status: -1, body: undefined }),
        );
  }

  async function recoveryCodes(userId: string): Promise<string[] | null> {
    const res = await db.query<{ webauthn_recovery_codes: string[] | null }>(
      'SELECT webauthn_recovery_codes FROM "user" WHERE id = $1',
      [userId],
    );
    return res.rows[0]?.webauthn_recovery_codes ?? null;
  }

  it('A. 등록 → 인증 → counter 갱신 (HTTP + DB persist)', async () => {
    const { userId, accessToken } = await registerAndLogin(
      BASE_URL,
      uniqueEmail('webauthn-a'),
      db,
    );

    const device = new SoftWebAuthnDevice();
    const reg = await registerDevice(BASE_URL, accessToken, device);
    expect(reg.webauthnRecoveryCodes).toHaveLength(10);

    // DB: credential 1건, counter 0 으로 persist.
    let rows = await credentialRows(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0].counter).toBe('0');

    // 로그인 2FA: 비밀번호만으로는 토큰 미발급 → webauthn 분기.
    const challengeToken = await loginForWebauthnChallenge(
      BASE_URL,
      // registerAndLogin 의 email 을 되돌려받지 않으므로 DB 로 조회.
      (
        await db.query<{ email: string }>(
          'SELECT email FROM "user" WHERE id = $1',
          [userId],
        )
      ).rows[0].email,
      TEST_PASSWORD,
    );
    const { challenge, optionsToken } = await fetchAuthOptions(
      BASE_URL,
      challengeToken,
    );

    const verifyRes = await request(BASE_URL)
      .post('/api/auth/2fa/webauthn/authenticate/verify')
      .send({
        challengeToken,
        optionsToken,
        response: device.authenticationResponse(challenge),
      });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.accessToken).toBeTruthy();
    // 정식 refresh 쿠키 발급.
    expect(
      extractRefreshCookie(
        verifyRes.headers['set-cookie'] as unknown as string[],
      ),
    ).toBeTruthy();

    // DB: counter 0 → 1 갱신 + last_used_at 기록.
    rows = await credentialRows(userId);
    expect(rows[0].counter).toBe('1');
    expect(rows[0].last_used_at).not.toBeNull();
  });

  it('B. counter 역행 → 401 + credential 삭제 + 활성 세션 전체 revoke (트랜잭션 원자성)', async () => {
    const email = uniqueEmail('webauthn-b');
    const { userId, accessToken } = await registerAndLogin(BASE_URL, email, db);
    const device = new SoftWebAuthnDevice();
    await registerDevice(BASE_URL, accessToken, device);

    // 1차 정상 인증 → counter=1, 정식 세션(refresh cookie) 확보.
    const ct1 = await loginForWebauthnChallenge(BASE_URL, email, TEST_PASSWORD);
    const opt1 = await fetchAuthOptions(BASE_URL, ct1);
    const ok = await request(BASE_URL)
      .post('/api/auth/2fa/webauthn/authenticate/verify')
      .send({
        challengeToken: ct1,
        optionsToken: opt1.optionsToken,
        response: device.authenticationResponse(opt1.challenge),
      });
    expect(ok.status).toBe(200);
    const sessionCookie = extractRefreshCookie(
      ok.headers['set-cookie'] as unknown as string[],
    )!;
    expect(sessionCookie).toBeTruthy();
    expect((await credentialRows(userId))[0].counter).toBe('1');

    // 2차: counter 를 올리지 않은 리플레이(복제 인증기) → DB counter(1) 와 동률 → 역행.
    const ct2 = await loginForWebauthnChallenge(BASE_URL, email, TEST_PASSWORD);
    const opt2 = await fetchAuthOptions(BASE_URL, ct2);
    const regress = await request(BASE_URL)
      .post('/api/auth/2fa/webauthn/authenticate/verify')
      .send({
        challengeToken: ct2,
        optionsToken: opt2.optionsToken,
        response: device.authenticationResponse(opt2.challenge, {
          bumpCounter: false,
        }),
      });
    expect(regress.status).toBe(401);
    expect(regress.body.error.code).toBe('WEBAUTHN_COUNTER_REGRESSION');

    // credential row 즉시 삭제 (Rationale 1.4.E — suspend 아님).
    expect(await credentialRows(userId)).toHaveLength(0);
    // 역행 삭제는 사용자가 마지막 credential 을 지울 때(케이스 D)와 달리 복구 코드를 비우지 않는다.
    expect(await recoveryCodes(userId)).toHaveLength(10);

    // 활성 세션 전체 revoke → 1차에서 받은 refresh 쿠키 무효.
    const refresh = await request(BASE_URL)
      .post('/api/auth/refresh')
      .set('Cookie', sessionCookie);
    expect(refresh.status).toBe(401);

    // LoginHistory 에 webauthn_failed(COUNTER_REGRESSION) 기록.
    const hist = await db.query<{ failure_reason: string | null }>(
      `SELECT failure_reason FROM login_history
         WHERE user_id = $1 AND event = 'webauthn_failed'
         ORDER BY created_at DESC LIMIT 1`,
      [userId],
    );
    expect(hist.rows[0]?.failure_reason).toBe('WEBAUTHN_COUNTER_REGRESSION');
  });

  it('C. 복구 코드 fallback → 2FA 통과, 동일 코드 재사용 차단', async () => {
    const email = uniqueEmail('webauthn-c');
    const { accessToken } = await registerAndLogin(BASE_URL, email, db);
    const device = new SoftWebAuthnDevice();
    const reg = await registerDevice(BASE_URL, accessToken, device);
    const code = reg.webauthnRecoveryCodes[0];

    // 인증기 대신 복구 코드로 2FA 통과.
    const ct1 = await loginForWebauthnChallenge(BASE_URL, email, TEST_PASSWORD);
    const recover = await request(BASE_URL)
      .post('/api/auth/2fa/webauthn/recovery')
      .send({ challengeToken: ct1, code });
    expect(recover.status).toBe(200);
    expect(recover.body.data.accessToken).toBeTruthy();

    // 같은 코드 재사용 → 소비됐으므로 401.
    const ct2 = await loginForWebauthnChallenge(BASE_URL, email, TEST_PASSWORD);
    const reuse = await request(BASE_URL)
      .post('/api/auth/2fa/webauthn/recovery')
      .send({ challengeToken: ct2, code });
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe('RECOVERY_CODE_INVALID');
  });

  it('D. 마지막 credential 삭제 → webauthn_recovery_codes NULL 화', async () => {
    const email = uniqueEmail('webauthn-d');
    const { userId, accessToken } = await registerAndLogin(BASE_URL, email, db);
    const device = new SoftWebAuthnDevice();
    const reg = await registerDevice(BASE_URL, accessToken, device);

    // 첫 등록으로 복구 코드 set.
    expect(await recoveryCodes(userId)).not.toBeNull();
    const credentialUuid = reg.credentialUuid;

    const del = await deleteCredential(accessToken, credentialUuid, {
      password: TEST_PASSWORD,
    });
    expect(del.status).toBe(204);

    // 마지막 credential 이므로 복구 코드도 NULL (애플리케이션 레이어 책임).
    expect(await credentialRows(userId)).toHaveLength(0);
    expect(await recoveryCodes(userId)).toBeNull();
  });

  it('E. requireUserVerification — UV 미설정 assertion → 401, credential 보존', async () => {
    const email = uniqueEmail('webauthn-e');
    const { userId, accessToken } = await registerAndLogin(BASE_URL, email, db);
    const device = new SoftWebAuthnDevice();
    await registerDevice(BASE_URL, accessToken, device);

    const ct = await loginForWebauthnChallenge(BASE_URL, email, TEST_PASSWORD);
    const opt = await fetchAuthOptions(BASE_URL, ct);
    const res = await request(BASE_URL)
      .post('/api/auth/2fa/webauthn/authenticate/verify')
      .send({
        challengeToken: ct,
        optionsToken: opt.optionsToken,
        response: device.authenticationResponse(opt.challenge, { uv: false }),
      });
    expect(res.status).toBe(401);
    // UV 실패는 검증 실패(WEBAUTHN_INVALID)이지 counter 역행이 아니므로 credential 보존.
    expect(res.body.error.code).toBe('WEBAUTHN_INVALID');
    const rows = await credentialRows(userId);
    expect(rows).toHaveLength(1);
    // 검증 실패는 counter 를 갱신하지 않는다 (성공 verify 만 newCounter 반영).
    expect(rows[0].counter).toBe('0');
  });

  // 단위 테스트는 라이브러리를 mock 해서 인자만 본다. 실제 라이브러리가 그 인자로
  // 응답의 pubKeyCredParams 를 만드는지는 여기서 본다. v14 는 PQC 를 지원하는 런타임에서
  // 인자가 없으면 ML-DSA-44(-48)를 맨 앞에 넣는다.
  it('F. 등록 옵션의 pubKeyCredParams 가 EdDSA · ES256 · RS256 순서로 고정된다', async () => {
    const { accessToken } = await registerAndLogin(
      BASE_URL,
      uniqueEmail('webauthn-f'),
      db,
    );
    const res = await request(BASE_URL)
      .post('/api/auth/2fa/webauthn/register/options')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ password: TEST_PASSWORD });
    expect(res.status).toBe(200);
    const params = (
      res.body.data as {
        publicKey: { pubKeyCredParams: { alg: number; type: string }[] };
      }
    ).publicKey.pubKeyCredParams;
    expect(params.map((p) => p.alg)).toEqual([-8, -7, -257]);
  });

  /** `deviceName` 이 `undefined` 면 본문에 싣지 않는다. */
  async function postRegisterVerify(
    accessToken: string,
    optionsToken: string,
    response: unknown,
    deviceName?: string,
  ) {
    return request(BASE_URL)
      .post('/api/auth/2fa/webauthn/register/verify')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ optionsToken, response, deviceName });
  }

  async function storedTransports(userId: string): Promise<string[][]> {
    const res = await db.query<{ transports: string[] }>(
      'SELECT transports FROM webauthn_credential WHERE user_id = $1',
      [userId],
    );
    return res.rows.map((r) => r.transports);
  }

  async function storedDeviceNames(userId: string): Promise<(string | null)[]> {
    const res = await db.query<{ device_name: string | null }>(
      'SELECT device_name FROM webauthn_credential WHERE user_id = $1',
      [userId],
    );
    return res.rows.map((r) => r.device_name);
  }

  // 케이스 F 와 짝이다. F 는 등록 옵션이 브라우저에 안내하는 목록을 본다. G 는 등록 검증이
  // 실제로 받는 목록을 본다. 옵션을 따르지 않는 클라이언트가 목록 밖 알고리즘의 키를 보내도
  // 등록 검증이 거부해야 한다. 대조군은 같은 응답을 실제 라이브러리로 검증해 응답이 올바르다는
  // 것을 보인다. 그래서 서버의 거부 이유는 알고리즘 목록뿐이다.
  it.each<{ algorithm: SoftKeyAlgorithm; controlAlgorithmIDs?: number[] }>([
    // ES384(-35)는 라이브러리 기본 목록에도 없어서 대조군에 직접 허용한다.
    { algorithm: 'ES384', controlAlgorithmIDs: [-35] },
    // ML-DSA-44(-48)는 v14 가 PQC 를 지원하는 런타임에서 기본 목록에 넣는다. 대조군은 기본
    // 목록을 그대로 쓰므로 서버가 등록 검증의 목록을 고정하지 않으면 이 케이스가 실패한다.
    { algorithm: 'ML-DSA-44' },
  ])(
    'G. 등록 검증이 목록 밖 알고리즘($algorithm)의 credential 을 400 으로 거부하고 저장하지 않는다',
    async ({ algorithm, controlAlgorithmIDs }) => {
      const { userId, accessToken } = await registerAndLogin(
        BASE_URL,
        uniqueEmail('webauthn-g'),
        db,
      );
      const { challenge, optionsToken } = await fetchRegistrationOptions(
        BASE_URL,
        accessToken,
      );
      const device = new SoftWebAuthnDevice({ algorithm });
      const response = device.registrationResponse(challenge);

      const control = await verifyRegistrationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: RP_ORIGIN,
        expectedRPID: RP_ID,
        requireUserVerification: true,
        supportedAlgorithmIDs: controlAlgorithmIDs,
      });
      expect(control.verified).toBe(true);
      expect(control.registrationInfo?.credential.id).toBe(
        device.credentialIdB64Url,
      );

      const res = await postRegisterVerify(accessToken, optionsToken, response);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('WEBAUTHN_VERIFY_FAILED');
      expect(await credentialRows(userId)).toHaveLength(0);
    },
  );

  // 라이브러리는 transports 를 검증하지 않고 그대로 돌려준다. 고치기 전에는 문자열이면 text[]
  // 컬럼 저장에서 500 이 났다. 숫자가 섞인 배열은 숫자가 문자열로 바뀌어 저장됐다. NUL 문자가
  // 든 문자열은 PostgreSQL text 가 저장하지 못해서 검증이 막지 않으면 같은 500 이 난다.
  it.each([
    ['문자열', 'usb'],
    ['숫자가 섞인 배열', ['usb', 1]],
    ['NUL 문자가 든 배열', ['usb', 'a\u0000b']],
  ])(
    'H. transports 가 %s이면 등록 검증이 400 으로 거부하고 저장하지 않는다',
    async (_label, transports) => {
      const { userId, accessToken } = await registerAndLogin(
        BASE_URL,
        uniqueEmail('webauthn-h'),
        db,
      );
      const { challenge, optionsToken } = await fetchRegistrationOptions(
        BASE_URL,
        accessToken,
      );
      const device = new SoftWebAuthnDevice();

      const res = await postRegisterVerify(
        accessToken,
        optionsToken,
        device.registrationResponse(challenge, { transports }),
      );
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('WEBAUTHN_VERIFY_FAILED');
      expect(await credentialRows(userId)).toHaveLength(0);

      // 대조군: 같은 인증기 · 같은 옵션에서 transports 만 바로잡으면 등록된다.
      const ok = await postRegisterVerify(
        accessToken,
        optionsToken,
        device.registrationResponse(challenge),
      );
      expect(ok.status).toBe(200);
      expect(await credentialRows(userId)).toHaveLength(1);
    },
  );

  it('I. 표준 목록에 없는 transport 도 바꾸지 않고 저장한다', async () => {
    const { userId, accessToken } = await registerAndLogin(
      BASE_URL,
      uniqueEmail('webauthn-i'),
      db,
    );
    const { challenge, optionsToken } = await fetchRegistrationOptions(
      BASE_URL,
      accessToken,
    );
    const device = new SoftWebAuthnDevice();

    const res = await postRegisterVerify(
      accessToken,
      optionsToken,
      device.registrationResponse(challenge, {
        transports: ['internal', 'future-transport'],
      }),
    );
    expect(res.status).toBe(200);
    expect(await storedTransports(userId)).toEqual([
      ['internal', 'future-transport'],
    ]);
  });

  it.each([
    ['필드가 없으면', undefined],
    ['값이 빈 배열이면', []],
  ])('J. transports %s 빈 목록으로 저장한다', async (_label, transports) => {
    const { userId, accessToken } = await registerAndLogin(
      BASE_URL,
      uniqueEmail('webauthn-j'),
      db,
    );
    const { challenge, optionsToken } = await fetchRegistrationOptions(
      BASE_URL,
      accessToken,
    );
    const device = new SoftWebAuthnDevice();

    const res = await postRegisterVerify(
      accessToken,
      optionsToken,
      device.registrationResponse(challenge, { transports }),
    );
    expect(res.status).toBe(200);
    expect(await storedTransports(userId)).toEqual([[]]);
  });

  // 표시 이름은 varchar(100) 컬럼에 들어간다. PostgreSQL 은 NUL 문자를 저장하지 못하고 길이를
  // 코드 포인트로 센다. class-validator 의 MaxLength 는 변형 선택자(U+FE0F)를 앞 글자와 묶어 한
  // 글자로 세서 코드 포인트 101개짜리 이름도 통과시킨다. 고치기 전에는 두 이름 모두 저장에서
  // 500 이 났다.
  // 변형 선택자 16(U+FE0F). 화면에 보이지 않아 리터럴로 적으면 핵심 입력이 사라진 것처럼 보인다.
  const VS16 = '\uFE0F';
  const INVALID_DEVICE_NAMES: [string, string][] = [
    ['NUL 문자가 든 이름', 'a\u0000b'],
    // 글자 100개 + 변형 선택자 = 코드 포인트 101개. MaxLength 는 100으로 센다.
    ['코드 포인트가 100개를 넘는 이름', `${'a'.repeat(100)}${VS16}`],
  ];
  // 대조군에 쓰는 경계값이다. 글자 99개 + 변형 선택자 = 코드 포인트 100개는 받는다.
  const LONGEST_DEVICE_NAME = `${'a'.repeat(99)}${VS16}`;
  // 공백 문자는 `String.prototype.trim()` 이 지우는 문자다. 탭 · 줄 바꿈 · 전각 공백을 섞었다.
  const BLANK_DEVICE_NAME = ' \t\n\u3000';
  // 등록 검증은 표시 이름을 빼도 되므로 빈 이름 · 공백 문자로만 된 이름 거부는 이름 변경에만 있다.
  const INVALID_RENAME_DEVICE_NAMES: [string, string][] = [
    ...INVALID_DEVICE_NAMES,
    ['빈 이름', ''],
    ['공백 문자로만 된 이름', BLANK_DEVICE_NAME],
  ];

  /**
   * 표시 이름 형식 에러의 `details[]` 계약(CLE-API-ERROR §2.3 · §2.5). 틀린 필드는 표시 이름
   * 하나라서 모든 항목이 `deviceName` 의 `INVALID_FIELD` 다.
   */
  function expectDeviceNameDetails(details: unknown): void {
    expect(Array.isArray(details)).toBe(true);
    const items = details as { field: string; code: string }[];
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item).toEqual(
        expect.objectContaining({ field: 'deviceName', code: 'INVALID_FIELD' }),
      );
    }
  }

  it.each(INVALID_DEVICE_NAMES)(
    'K. 등록 검증이 %s을 400 으로 거부하고 저장하지 않는다',
    async (_label, deviceName) => {
      const { userId, accessToken } = await registerAndLogin(
        BASE_URL,
        uniqueEmail('webauthn-k'),
        db,
      );
      const { challenge, optionsToken } = await fetchRegistrationOptions(
        BASE_URL,
        accessToken,
      );
      const device = new SoftWebAuthnDevice();

      const res = await postRegisterVerify(
        accessToken,
        optionsToken,
        device.registrationResponse(challenge),
        deviceName,
      );
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expectDeviceNameDetails(res.body.error.details);
      expect(await credentialRows(userId)).toHaveLength(0);

      // 대조군: 같은 인증기 · 같은 옵션에서 이름만 바로잡으면 등록된다.
      const ok = await postRegisterVerify(
        accessToken,
        optionsToken,
        device.registrationResponse(challenge),
        LONGEST_DEVICE_NAME,
      );
      expect(ok.status).toBe(200);
      expect(await storedDeviceNames(userId)).toEqual([LONGEST_DEVICE_NAME]);
    },
  );

  // 요청 DTO 검증이 서비스의 옵션 토큰 검증보다 먼저 돈다(CLE-T-RYKT1J). 표시 이름과 옵션
  // 토큰이 함께 틀리면 표시 이름 쪽 400 `VALIDATION_ERROR` 를 받는다.
  it.each(INVALID_DEVICE_NAMES)(
    'K2. 깨진 옵션 토큰과 %s을 함께 보내면 400 VALIDATION_ERROR 다',
    async (_label, deviceName) => {
      const { userId, accessToken } = await registerAndLogin(
        BASE_URL,
        uniqueEmail('webauthn-k2'),
        db,
      );
      const { challenge } = await fetchRegistrationOptions(
        BASE_URL,
        accessToken,
      );
      const response = new SoftWebAuthnDevice().registrationResponse(challenge);

      const res = await postRegisterVerify(
        accessToken,
        'not-a-jwt',
        response,
        deviceName,
      );
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expectDeviceNameDetails(res.body.error.details);

      // 대조군: 이름만 바로잡으면 옵션 토큰 검증까지 가서 400 INVALID_OPTIONS_TOKEN 이다.
      const control = await postRegisterVerify(
        accessToken,
        'not-a-jwt',
        response,
        LONGEST_DEVICE_NAME,
      );
      expect(control.status).toBe(400);
      expect(control.body.error.code).toBe('INVALID_OPTIONS_TOKEN');
      expect(await credentialRows(userId)).toHaveLength(0);
    },
  );

  it.each(INVALID_RENAME_DEVICE_NAMES)(
    'L. 이름 변경이 %s을 400 으로 거부하고 이름을 바꾸지 않는다',
    async (_label, deviceName) => {
      const { userId, accessToken } = await registerAndLogin(
        BASE_URL,
        uniqueEmail('webauthn-l'),
        db,
      );
      const { credentialUuid } = await registerDevice(
        BASE_URL,
        accessToken,
        new SoftWebAuthnDevice(),
        'before-rename',
      );
      const rename = (name: string) =>
        request(BASE_URL)
          .patch(`/api/auth/2fa/webauthn/credentials/${credentialUuid}`)
          .set('Authorization', `Bearer ${accessToken}`)
          .send({ deviceName: name });

      const res = await rename(deviceName);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expectDeviceNameDetails(res.body.error.details);
      expect(await storedDeviceNames(userId)).toEqual(['before-rename']);

      // 대조군: 같은 credential 에 경계값 이름을 주면 바뀐다.
      const ok = await rename(LONGEST_DEVICE_NAME);
      expect(ok.status).toBe(200);
      expect(ok.body.data.deviceName).toBe(LONGEST_DEVICE_NAME);
      expect(await storedDeviceNames(userId)).toEqual([LONGEST_DEVICE_NAME]);
    },
  );

  // 표시 이름이 선택 필드라서 등록 검증은 이 이름을 이름을 주지 않은 요청과 같게 본다. 케이스 L 의
  // 이름 변경은 같은 이름을 거부한다. 어느 경로로도 device_name 에 빈 문자열이 들어가지 않는다.
  it.each([
    ['빈 이름', ''],
    ['공백 문자로만 된 이름', BLANK_DEVICE_NAME],
  ])(
    'M. 등록 검증이 %s을 이름 없음(NULL)으로 저장한다',
    async (_label, deviceName) => {
      const { userId, accessToken } = await registerAndLogin(
        BASE_URL,
        uniqueEmail('webauthn-m'),
        db,
      );
      const { challenge, optionsToken } = await fetchRegistrationOptions(
        BASE_URL,
        accessToken,
      );

      const res = await postRegisterVerify(
        accessToken,
        optionsToken,
        new SoftWebAuthnDevice().registrationResponse(challenge),
        deviceName,
      );
      expect(res.status).toBe(200);
      expect(await storedDeviceNames(userId)).toEqual([null]);
    },
  );

  // V152 는 이름 변경이 남긴 빈 문자열만 NULL 로 바꾼다. Flyway 는 빈 테이블에 적용하므로 대상 행이
  // 없다. 그래서 한 트랜잭션 안에 임시 스키마의 webauthn_credential 사본을 만들고 파일 그대로 실행한 뒤
  // ROLLBACK 한다(선례: merge-default-config.e2e-spec.ts 의 V148).
  it('N. V152 가 빈 문자열 device_name 만 NULL 로 바꾸고 다시 돌려도 바꾸는 행이 없다', async () => {
    const id = (n: number) => `a1520000-0000-4000-8000-00000000000${n}`;
    // [id, device_name]
    const rows: Array<[string, string | null]> = [
      [id(1), ''],
      [id(2), null],
      [id(3), 'YubiKey 5C'],
    ];

    await db.query('BEGIN');
    try {
      await db.query('CREATE SCHEMA v152_probe');
      await db.query(
        'CREATE TABLE v152_probe.webauthn_credential (LIKE public.webauthn_credential INCLUDING DEFAULTS INCLUDING CONSTRAINTS)',
      );
      await db.query('SET LOCAL search_path TO v152_probe, public');
      for (const [rowId, deviceName] of rows) {
        await db.query(
          `INSERT INTO webauthn_credential (id, user_id, credential_id, public_key, device_name)
             VALUES ($1, $2, $3, $4, $5)`,
          [
            rowId,
            randomUUID(),
            `cred-${rowId}`,
            Buffer.from('key'),
            deviceName,
          ],
        );
      }

      const first = await db.query(V152_SQL);
      expect(first.rowCount).toBe(1);

      const after = await db.query<{ id: string; device_name: string | null }>(
        'SELECT id, device_name FROM webauthn_credential ORDER BY id',
      );
      expect(after.rows).toEqual([
        { id: id(1), device_name: null },
        { id: id(2), device_name: null },
        { id: id(3), device_name: 'YubiKey 5C' },
      ]);

      const second = await db.query(V152_SQL);
      expect(second.rowCount).toBe(0);
    } finally {
      await db.query('ROLLBACK');
    }
  });

  // 라이브러리는 counter 비교를 서명 검증보다 먼저 한다. 서버가 저장 counter 를 그대로 넘기면
  // 비밀번호만 아는 사람이 서명을 위조하고 counter 를 낮춘 응답으로 credential 을 지우고 세션을
  // 끝낼 수 있었다. TOTP 가 없으면 다음 로그인에 2단계 인증이 빠진다(REQ-SIGNIN-070).
  it.each([
    ['0 으로 낮춘', 0],
    ['저장값과 같은', 1],
    ['저장값보다 큰', 5],
  ])(
    'O. 서명을 위조한 응답은 counter 를 %s 값이어도 401 WEBAUTHN_INVALID 이고 credential · 세션 · 2단계 인증이 남는다',
    async (_label, forgedCount) => {
      const email = uniqueEmail('webauthn-o');
      const { userId, accessToken } = await registerAndLogin(
        BASE_URL,
        email,
        db,
      );
      const device = new SoftWebAuthnDevice();
      await registerDevice(BASE_URL, accessToken, device);

      // 정상 인증으로 저장 counter 를 1 로 올리고 로그인 세션을 받는다.
      const ct1 = await loginForWebauthnChallenge(
        BASE_URL,
        email,
        TEST_PASSWORD,
      );
      const opt1 = await fetchAuthOptions(BASE_URL, ct1);
      const ok = await request(BASE_URL)
        .post('/api/auth/2fa/webauthn/authenticate/verify')
        .send({
          challengeToken: ct1,
          optionsToken: opt1.optionsToken,
          response: device.authenticationResponse(opt1.challenge),
        });
      expect(ok.status).toBe(200);
      const sessionCookie = extractRefreshCookie(
        ok.headers['set-cookie'] as unknown as string[],
      )!;
      expect((await credentialRows(userId))[0].counter).toBe('1');

      // 비밀번호로 받은 챌린지와 옵션의 challenge 로 서명만 위조한다.
      const ct2 = await loginForWebauthnChallenge(
        BASE_URL,
        email,
        TEST_PASSWORD,
      );
      const opt2 = await fetchAuthOptions(BASE_URL, ct2);
      const forged = await request(BASE_URL)
        .post('/api/auth/2fa/webauthn/authenticate/verify')
        .send({
          challengeToken: ct2,
          optionsToken: opt2.optionsToken,
          response: device.authenticationResponse(opt2.challenge, {
            signCount: forgedCount,
            forgeSignature: true,
          }),
        });
      expect(forged.status).toBe(401);
      expect(forged.body.error.code).toBe('WEBAUTHN_INVALID');

      // credential 은 남고 counter 도 그대로다.
      const rows = await credentialRows(userId);
      expect(rows).toHaveLength(1);
      expect(rows[0].counter).toBe('1');

      // 앞서 받은 로그인 세션이 그대로 쓰인다.
      const refresh = await request(BASE_URL)
        .post('/api/auth/refresh')
        .set('Cookie', sessionCookie);
      expect(refresh.status).toBe(200);

      const hist = await db.query<{ failure_reason: string | null }>(
        `SELECT failure_reason FROM login_history
           WHERE user_id = $1 AND event = 'webauthn_failed'
           ORDER BY created_at DESC LIMIT 1`,
        [userId],
      );
      expect(hist.rows[0]?.failure_reason).toBe('WEBAUTHN_INVALID');

      // 다음 로그인도 Passkey 2단계를 요구하고 진짜 인증기로 통과한다.
      const ct3 = await loginForWebauthnChallenge(
        BASE_URL,
        email,
        TEST_PASSWORD,
      );
      const opt3 = await fetchAuthOptions(BASE_URL, ct3);
      const again = await request(BASE_URL)
        .post('/api/auth/2fa/webauthn/authenticate/verify')
        .send({
          challengeToken: ct3,
          optionsToken: opt3.optionsToken,
          response: device.authenticationResponse(opt3.challenge),
        });
      expect(again.status).toBe(200);
      expect((await credentialRows(userId))[0].counter).toBe('2');
    },
  );

  // counter 를 쓰지 않는 인증기는 늘 0 을 보낸다. 저장값과 응답 값이 모두 0 이면 역행이 아니다.
  it('P. counter 가 늘 0 인 인증기는 로그인할 때마다 통과하고 credential 이 남는다', async () => {
    const email = uniqueEmail('webauthn-p');
    const { userId, accessToken } = await registerAndLogin(BASE_URL, email, db);
    const device = new SoftWebAuthnDevice();
    await registerDevice(BASE_URL, accessToken, device);

    for (let i = 0; i < 2; i += 1) {
      const ct = await loginForWebauthnChallenge(
        BASE_URL,
        email,
        TEST_PASSWORD,
      );
      const opt = await fetchAuthOptions(BASE_URL, ct);
      const res = await request(BASE_URL)
        .post('/api/auth/2fa/webauthn/authenticate/verify')
        .send({
          challengeToken: ct,
          optionsToken: opt.optionsToken,
          response: device.authenticationResponse(opt.challenge, {
            bumpCounter: false,
          }),
        });
      expect(res.status).toBe(200);
      const rows = await credentialRows(userId);
      expect(rows).toHaveLength(1);
      expect(rows[0].counter).toBe('0');
    }
  });
  // 라이브러리는 counter 비교를 서명 검증보다 먼저 한다는 케이스 O 의 대조군이다. 서명이 맞으면
  // 같은 counter 0 응답이 역행으로 처분된다. 헬퍼의 `signCount` 옵션이 서명을 깨지 않는다는
  // 자기 검증이기도 하다.
  it('O-대조. 서명은 맞고 counter 만 0 으로 낮춘 응답은 401 WEBAUTHN_COUNTER_REGRESSION 이고 credential 이 지워진다', async () => {
    const email = uniqueEmail('webauthn-oc');
    const { userId, accessToken } = await registerAndLogin(BASE_URL, email, db);
    const device = new SoftWebAuthnDevice();
    await registerDevice(BASE_URL, accessToken, device);

    const first = await startPasskeyLogin(email);
    const ok = await postPasskeyVerify({
      challengeToken: first.challengeToken,
      optionsToken: first.optionsToken,
      response: device.authenticationResponse(first.challenge),
    });
    expect(ok.status).toBe(200);
    expect((await credentialRows(userId))[0].counter).toBe('1');

    const second = await startPasskeyLogin(email);
    const lowered = await postPasskeyVerify({
      challengeToken: second.challengeToken,
      optionsToken: second.optionsToken,
      response: device.authenticationResponse(second.challenge, {
        signCount: 0,
      }),
    });
    expect(lowered.status).toBe(401);
    expect(lowered.body.error.code).toBe('WEBAUTHN_COUNTER_REGRESSION');
    expect(await credentialRows(userId)).toHaveLength(0);
  });

  // 버튼을 두 번 누르거나 네트워크 계층이 요청을 다시 보내면 같은 assertion 이 다시 온다.
  // 챌린지 기록이 없을 때는 counter 를 올리는 인증기의 두 번째 요청이 역행으로 처분됐다.
  it('Q. 같은 챌린지 · 옵션 토큰 · assertion 을 다시 보내면 401 WEBAUTHN_INVALID 이고 credential 과 첫 세션이 남는다', async () => {
    const email = uniqueEmail('webauthn-q');
    const { userId, accessToken } = await registerAndLogin(BASE_URL, email, db);
    const device = new SoftWebAuthnDevice();
    await registerDevice(BASE_URL, accessToken, device);

    const login = await startPasskeyLogin(email);
    const body = {
      challengeToken: login.challengeToken,
      optionsToken: login.optionsToken,
      response: device.authenticationResponse(login.challenge),
    };
    const ok = await postPasskeyVerify(body);
    expect(ok.status).toBe(200);
    const sessionCookie = extractRefreshCookie(
      ok.headers['set-cookie'] as unknown as string[],
    )!;
    expect(sessionCookie).toBeTruthy();

    const replay = await postPasskeyVerify(body);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('WEBAUTHN_INVALID');
    expect(replay.headers['set-cookie']).toBeUndefined();

    const rows = await credentialRows(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0].counter).toBe('1');
    const refresh = await request(BASE_URL)
      .post('/api/auth/refresh')
      .set('Cookie', sessionCookie);
    expect(refresh.status).toBe(200);

    // 거부는 로그인 이력에 남고 비밀번호 실패 카운터는 건드리지 않는다.
    expect(await latestWebauthnFailure(userId)).toBe('WEBAUTHN_INVALID');
    const attempts = await db.query<{ login_attempts: number }>(
      'SELECT login_attempts FROM "user" WHERE id = $1',
      [userId],
    );
    expect(attempts.rows[0].login_attempts).toBe(0);

    // 같은 챌린지 토큰으로 옵션을 다시 받으면 새 챌린지로 통과한다(REQ-SIGNIN-071).
    const retry = await fetchAuthOptions(BASE_URL, login.challengeToken);
    const again = await postPasskeyVerify({
      challengeToken: login.challengeToken,
      optionsToken: retry.optionsToken,
      response: device.authenticationResponse(retry.challenge),
    });
    expect(again.status).toBe(200);
    expect((await credentialRows(userId))[0].counter).toBe('2');
  });

  // 기록이 원자적이지 않으면 두 요청이 모두 판정으로 가서 한쪽이 역행으로 처분된다.
  it('R. 같은 assertion 을 동시에 보내면 하나만 200 이고 나머지는 401 WEBAUTHN_INVALID 이며 credential 이 남는다', async () => {
    const email = uniqueEmail('webauthn-r');
    const { userId, accessToken } = await registerAndLogin(BASE_URL, email, db);
    const device = new SoftWebAuthnDevice();
    await registerDevice(BASE_URL, accessToken, device);

    const login = await startPasskeyLogin(email);
    const body = {
      challengeToken: login.challengeToken,
      optionsToken: login.optionsToken,
      response: device.authenticationResponse(login.challenge),
    };
    const responses = await Promise.all(
      Array.from({ length: 3 }, () => postPasskeyVerify(body)),
    );

    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 401, 401]);
    for (const r of responses.filter((res) => res.status === 401)) {
      expect(r.body.error.code).toBe('WEBAUTHN_INVALID');
    }
    const winner = responses.find((r) => r.status === 200)!;
    const sessionCookie = extractRefreshCookie(
      winner.headers['set-cookie'] as unknown as string[],
    )!;

    const rows = await credentialRows(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0].counter).toBe('1');
    const refresh = await request(BASE_URL)
      .post('/api/auth/refresh')
      .set('Cookie', sessionCookie);
    expect(refresh.status).toBe(200);
  });

  // counter 가 늘 0 인 인증기는 counter 로 재전송을 가를 수 없다. 챌린지 기록이 없을 때는
  // 같은 assertion 이 다시 통과해 토큰이 한 번 더 나왔다.
  it('S. counter 가 늘 0 인 인증기의 assertion 을 다시 보내면 401 WEBAUTHN_INVALID 이고 토큰을 다시 주지 않는다', async () => {
    const email = uniqueEmail('webauthn-s');
    const { userId, accessToken } = await registerAndLogin(BASE_URL, email, db);
    const device = new SoftWebAuthnDevice();
    await registerDevice(BASE_URL, accessToken, device);

    const login = await startPasskeyLogin(email);
    const body = {
      challengeToken: login.challengeToken,
      optionsToken: login.optionsToken,
      response: device.authenticationResponse(login.challenge, {
        bumpCounter: false,
      }),
    };
    const ok = await postPasskeyVerify(body);
    expect(ok.status).toBe(200);

    const replay = await postPasskeyVerify(body);
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('WEBAUTHN_INVALID');
    expect(replay.body.data?.accessToken).toBeUndefined();
    expect(replay.headers['set-cookie']).toBeUndefined();

    const rows = await credentialRows(userId);
    expect(rows).toHaveLength(1);
    expect(rows[0].counter).toBe('0');
  });

  // 등록 저장은 사용자 행을 잠근 한 트랜잭션이다(CLE-ACCT-SIGNIN-PASSKEY 「Passkey 등록 흐름」,
  // CLE-T-9KCQ7Y). 테스트가 사용자 행을 쥐면 두 요청이 모두 그 잠금(고치기 전 코드는 credential
  // INSERT 의 외래 키 확인)에서 기다린다. 고치기 전 코드는 둘 다 0개를 읽은 뒤라 둘 다 복구 코드를 받았다.
  it('T. 같은 사용자의 첫 등록 두 건이 겹쳐도 복구 코드 묶음은 하나다', async () => {
    const { userId, accessToken } = await registerAndLogin(
      BASE_URL,
      uniqueEmail('webauthn-t'),
      db,
    );
    const fireA = await prepareRegisterVerify(
      accessToken,
      new SoftWebAuthnDevice(),
    );
    const fireB = await prepareRegisterVerify(
      accessToken,
      new SoftWebAuthnDevice(),
    );

    const results = await raceUnderHeldLock(
      locker,
      {
        sql: 'SELECT id FROM "user" WHERE id = $1 FOR UPDATE',
        params: [userId],
      },
      [fireA, fireB],
    );

    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const issued = results
      .map((r) => r.body.data.webauthnRecoveryCodes as string[])
      .sort((a, b) => b.length - a.length);
    // 먼저 잠근 요청만 첫 등록이다. 나중 요청은 복구 코드 없이 저장한다.
    expect(issued.map((codes) => codes.length)).toEqual([10, 0]);
    expect(await credentialRows(userId)).toHaveLength(2);
    // 저장된 해시가 응답으로 나간 평문과 맞아야 한다. 덮어쓰였다면 다른 묶음의 해시다.
    expect(await recoveryCodes(userId)).toEqual(
      issued[0].map((code) => createHash('sha256').update(code).digest('hex')),
    );
  });

  // 같은 인증기의 등록 두 건이 겹치면 하나만 저장하고 나머지는 순차 중복과 같은 409 다.
  // 고치기 전 코드는 둘 다 중복 확인을 통과해 UNIQUE 위반이 전역 409 `RESOURCE_CONFLICT` 로 나갔다.
  it('U. 같은 인증기의 등록 두 건이 겹치면 하나만 저장하고 나머지는 409 WEBAUTHN_CREDENTIAL_EXISTS 다', async () => {
    const { userId, accessToken } = await registerAndLogin(
      BASE_URL,
      uniqueEmail('webauthn-u'),
      db,
    );
    const device = new SoftWebAuthnDevice();
    const fireA = await prepareRegisterVerify(accessToken, device);
    const fireB = await prepareRegisterVerify(accessToken, device);

    const results = (
      await raceUnderHeldLock(
        locker,
        {
          sql: 'SELECT id FROM "user" WHERE id = $1 FOR UPDATE',
          params: [userId],
        },
        [fireA, fireB],
      )
    ).sort((a, b) => a.status - b.status);

    expect(results.map((r) => r.status)).toEqual([200, 409]);
    expect(results[1].body.error.code).toBe('WEBAUTHN_CREDENTIAL_EXISTS');
    expect(results[0].body.data.webauthnRecoveryCodes).toHaveLength(10);
    expect(await credentialRows(userId)).toHaveLength(1);
  });

  // 사용자 행 잠금은 같은 사용자끼리만 줄을 세운다. 다른 사용자가 같은 credential ID 를 아직
  // 커밋하지 않은 채 쥐고 있으면 중복 확인을 통과한 INSERT 가 UNIQUE 제약에서 기다리다 23505 로
  // 끝난다. 그것도 409 `WEBAUTHN_CREDENTIAL_EXISTS` 이고 credential · 복구 코드가 남지 않는다.
  it('V. 다른 사용자가 같은 credential ID 를 동시에 저장하면 409 WEBAUTHN_CREDENTIAL_EXISTS 이고 아무것도 남지 않는다', async () => {
    const { userId, accessToken } = await registerAndLogin(
      BASE_URL,
      uniqueEmail('webauthn-v'),
      db,
    );
    const other = await registerAndLogin(
      BASE_URL,
      uniqueEmail('webauthn-v2'),
      db,
    );
    const device = new SoftWebAuthnDevice();
    const fireA = await prepareRegisterVerify(accessToken, device);
    const fireB = await prepareRegisterVerify(accessToken, device);

    const results = await raceUnderHeldLock(
      locker,
      {
        sql: `INSERT INTO webauthn_credential (user_id, credential_id, public_key)
                   VALUES ($1, $2, '\\x00'::bytea)`,
        params: [other.userId, device.credentialIdB64Url],
      },
      [fireA, fireB],
    );

    // 먼저 잠근 요청은 INSERT 의 23505 로, 나중 요청은 커밋된 행을 보는 중복 확인으로 거부된다.
    expect(results.map((r) => r.status)).toEqual([409, 409]);
    expect(results.map((r) => r.body.error.code)).toEqual([
      'WEBAUTHN_CREDENTIAL_EXISTS',
      'WEBAUTHN_CREDENTIAL_EXISTS',
    ]);
    expect(await credentialRows(userId)).toHaveLength(0);
    expect(await recoveryCodes(userId)).toBeNull();
  });

  // 마지막 credential 삭제와 첫 등록이 겹쳐도 credential 이 남았는데 복구 코드가 NULL 인 상태가
  // 생기지 않는다. 사용자 행을 쥔 채 둘을 함께 보내 어느 순서로 끝나도 불변식만 단언한다
  // (삭제가 먼저면 등록이 첫 등록이 되고, 등록이 먼저면 삭제 뒤에도 credential 이 남는다).
  // 잠금이 없던 코드는 삭제가 남은 수 0 을 센 뒤 등록이 저장하면 복구 코드만 NULL 이 됐다.
  it('X. 마지막 credential 삭제와 첫 등록이 겹쳐도 credential 이 있으면 복구 코드가 남는다', async () => {
    const { userId, accessToken } = await registerAndLogin(
      BASE_URL,
      uniqueEmail('webauthn-x'),
      db,
    );
    const first = await registerDevice(
      BASE_URL,
      accessToken,
      new SoftWebAuthnDevice(),
    );
    const fireRegister = await prepareRegisterVerify(
      accessToken,
      new SoftWebAuthnDevice(),
    );
    const fireDelete = () =>
      deleteCredential(accessToken, first.credentialUuid, {
        password: TEST_PASSWORD,
      }).then(
        (res) => ({ status: res.status, body: res.body }),
        () => ({ status: -1, body: undefined }),
      );

    const results = await raceUnderHeldLock(
      locker,
      {
        sql: 'SELECT id FROM "user" WHERE id = $1 FOR UPDATE',
        params: [userId],
      },
      [fireDelete, fireRegister],
    );

    expect(results.map((r) => r.status)).toEqual([204, 200]);
    const credentials = await credentialRows(userId);
    const codes = await recoveryCodes(userId);
    // 삭제가 먼저면 등록이 첫 등록이라 1개, 등록이 먼저면 삭제 뒤 1개가 남는다.
    expect(credentials).toHaveLength(1);
    expect(codes).not.toBeNull();
  });

  // 복구 코드를 읽고 쓰는 경로(재발급 · 사용)와 counter 역행 삭제도 등록 저장 · 삭제와 같은 사용자 행 잠금을
  // 거친다(CLE-ACCT-SIGNIN-PASSKEY 「사용자 행 잠금」, CLE-T-HQQNEA). 잠금이 없던 코드는 아래 각 케이스의
  // 주석대로 «credential 0개 + 복구 코드 있음» · «credential 있음 + 복구 코드 NULL» 을 남기거나 같은 코드를 두 번 받았다.
  describe('Y. 복구 코드와 역행 삭제가 거치는 사용자 행 잠금', () => {
    type Answer = { status: number; body: any };

    function answer(req: PromiseLike<request.Response>): Promise<Answer> {
      return Promise.resolve(req).then(
        (res) => ({ status: res.status, body: res.body }),
        () => ({ status: -1, body: undefined }),
      );
    }

    const fireDelete = (accessToken: string, credentialUuid: string) => () =>
      answer(
        deleteCredential(accessToken, credentialUuid, {
          password: TEST_PASSWORD,
        }),
      );

    const fireRegenerate = (accessToken: string) => () =>
      answer(
        request(BASE_URL)
          .post('/api/auth/2fa/webauthn/recovery-codes/regenerate')
          .set('Authorization', `Bearer ${accessToken}`)
          .send({ password: TEST_PASSWORD }),
      );

    const fireRecovery = (challengeToken: string, code: string) => () =>
      answer(
        request(BASE_URL)
          .post('/api/auth/2fa/webauthn/recovery')
          .send({ challengeToken, code }),
      );

    const lockUser = (userId: string) => ({
      sql: 'SELECT id FROM "user" WHERE id = $1 FOR UPDATE',
      params: [userId],
    });

    /**
     * locker 가 `lock` 을 쥔 채 `first` 를 보내 그 대기를 보고, `second` 를 보낸 뒤 ROLLBACK 으로 푼다. 응답은 보낸 순서다.
     *
     * 고친 코드에서 `second` 는 `first` 뒤에서 사용자 행을 기다린다. 잠금을 거치지 않는 코드에서는 기다리지 않고 끝날 수
     * 있어서 그 대기와 응답 중 먼저 오는 쪽을 보고 푼다. 먼저 끝났을 때 생긴 상태는 호출부의 단언이 잡는다.
     * locker 는 `USER_ROW_LOCK_TIMEOUT_MS`(5초) 안에 풀어야 한다. 넘기면 기다리던 요청이 55P03 으로 503 이 된다.
     */
    async function interleave(
      lock: { sql: string; params: unknown[] },
      first: () => Promise<Answer>,
      second: () => Promise<Answer>,
    ): Promise<[Answer, Answer]> {
      let firstRes: Promise<Answer> | undefined;
      let secondRes: Promise<Answer> | undefined;
      let secondQueued: Promise<void> | undefined;
      await locker.query('BEGIN');
      try {
        await locker.query(lock.sql, lock.params);
        firstRes = first();
        await waitForLockWaiters(db, lockerPid, 1, 'first request');
        secondRes = second();
        secondQueued = waitForLockWaiters(db, lockerPid, 2, 'second request');
        await Promise.race([secondRes, secondQueued]);
        await locker.query('ROLLBACK');
        return [await firstRes, await secondRes];
      } finally {
        // 정상 경로에서는 이미 ROLLBACK 했으므로 no-op 이다. 관측이 먼저 실패한 경우에만 실제로 잠금을 푼다.
        await locker.query('ROLLBACK').catch(() => undefined);
        await firstRes?.catch(() => undefined);
        await secondRes?.catch(() => undefined);
        // `second` 가 먼저 끝났으면 대기 관측은 시간 초과로 끝난다. 그 거부를 흡수한다.
        await secondQueued?.catch(() => undefined);
      }
    }

    // 잠금이 없던 재발급은 삭제가 커밋하기 전에 credential 1개를 세고, 삭제가 복구 코드를 비운 뒤 새 코드를 써서
    // «credential 0개 + 복구 코드 있음» 을 남겼다.
    it('마지막 credential 삭제 뒤에 줄을 선 재발급은 403 이고 복구 코드가 남지 않는다', async () => {
      const { userId, accessToken } = await registerAndLogin(
        BASE_URL,
        uniqueEmail('webauthn-y1'),
        db,
      );
      const reg = await registerDevice(
        BASE_URL,
        accessToken,
        new SoftWebAuthnDevice(),
      );

      const [del, regen] = await interleave(
        lockUser(userId),
        fireDelete(accessToken, reg.credentialUuid),
        fireRegenerate(accessToken),
      );

      expect(del.status).toBe(204);
      expect(regen.status).toBe(403);
      expect(regen.body.error.code).toBe('WEBAUTHN_NOT_REGISTERED');
      expect(await credentialRows(userId)).toHaveLength(0);
      expect(await recoveryCodes(userId)).toBeNull();
    });

    // 잠금이 없던 사용은 삭제가 커밋하기 전에 코드를 읽어 통과하고, 삭제가 복구 코드를 비운 뒤 남은 9개를 다시 써서
    // «credential 0개 + 복구 코드 있음» 을 남겼다.
    it('마지막 credential 삭제 뒤에 줄을 선 복구 코드 사용은 401 이고 복구 코드가 남지 않는다', async () => {
      const email = uniqueEmail('webauthn-y2');
      const { userId, accessToken } = await registerAndLogin(
        BASE_URL,
        email,
        db,
      );
      const reg = await registerDevice(
        BASE_URL,
        accessToken,
        new SoftWebAuthnDevice(),
      );
      const challengeToken = await loginForWebauthnChallenge(
        BASE_URL,
        email,
        TEST_PASSWORD,
      );

      const [del, recover] = await interleave(
        lockUser(userId),
        fireDelete(accessToken, reg.credentialUuid),
        fireRecovery(challengeToken, reg.webauthnRecoveryCodes[0]),
      );

      expect(del.status).toBe(204);
      expect(recover.status).toBe(401);
      expect(recover.body.error.code).toBe('RECOVERY_CODE_INVALID');
      expect(await credentialRows(userId)).toHaveLength(0);
      expect(await recoveryCodes(userId)).toBeNull();
    });

    // 잠금이 없던 사용은 두 요청이 모두 소비 전 코드를 읽어 같은 일회용 코드로 둘 다 2FA 를 통과했다.
    it('같은 복구 코드를 동시에 두 번 보내면 한 번만 통과한다', async () => {
      const email = uniqueEmail('webauthn-y3');
      const { userId, accessToken } = await registerAndLogin(
        BASE_URL,
        email,
        db,
      );
      const reg = await registerDevice(
        BASE_URL,
        accessToken,
        new SoftWebAuthnDevice(),
      );
      const code = reg.webauthnRecoveryCodes[0];
      const ct1 = await loginForWebauthnChallenge(
        BASE_URL,
        email,
        TEST_PASSWORD,
      );
      const ct2 = await loginForWebauthnChallenge(
        BASE_URL,
        email,
        TEST_PASSWORD,
      );

      const results = (
        await raceUnderHeldLock(locker, lockUser(userId), [
          fireRecovery(ct1, code),
          fireRecovery(ct2, code),
        ])
      ).sort((a, b) => a.status - b.status);

      expect(results.map((r) => r.status)).toEqual([200, 401]);
      expect(results[1].body.error.code).toBe('RECOVERY_CODE_INVALID');
      expect(await recoveryCodes(userId)).toHaveLength(9);
    });

    // 등록이 사용자 행을 잠그고 credential 수를 센 뒤 저장 중일 때 삭제가 오는 경우다. locker 가 다른 사용자 이름으로
    // 같은 credential ID 를 커밋하지 않고 쥐면 등록의 INSERT 가 UNIQUE 검사에서 멈춘다. 그 뒤 ROLLBACK 하면 등록이
    // 저장된다. 삭제가 사용자 행을 잠그지 않으면 아직 보이지 않는 새 credential 을 빼고 남은 수 0 을 세어
    // «credential 있음 + 복구 코드 NULL» 을 남긴다.
    it('저장 중인 등록 뒤에 줄을 선 마지막 credential 삭제는 새 credential 을 세어 복구 코드를 남긴다', async () => {
      const { userId, accessToken } = await registerAndLogin(
        BASE_URL,
        uniqueEmail('webauthn-y4'),
        db,
      );
      const other = await registerAndLogin(
        BASE_URL,
        uniqueEmail('webauthn-y4b'),
        db,
      );
      const first = await registerDevice(
        BASE_URL,
        accessToken,
        new SoftWebAuthnDevice(),
      );
      const device = new SoftWebAuthnDevice();
      const fireRegister = await prepareRegisterVerify(accessToken, device);

      const [reg, del] = await interleave(
        {
          sql: `INSERT INTO webauthn_credential (user_id, credential_id, public_key)
                     VALUES ($1, $2, '\\x00'::bytea)`,
          params: [other.userId, device.credentialIdB64Url],
        },
        fireRegister,
        fireDelete(accessToken, first.credentialUuid),
      );

      expect(reg.status).toBe(200);
      expect(reg.body.data.webauthnRecoveryCodes).toHaveLength(0);
      expect(del.status).toBe(204);
      expect(await credentialRows(userId)).toHaveLength(1);
      expect(await recoveryCodes(userId)).toHaveLength(10);
    });

    // 역행 삭제가 사용자 행을 잠그지 않으면 그 삭제가 커밋되기 전에 다른 credential 의 삭제가 지워질 A 를 남은 1개로 세어
    // 복구 코드를 남긴다. 둘 다 지워져 «credential 0개 + 복구 코드 있음» 이 된다.
    it('counter 역행 삭제 뒤에 줄을 선 마지막 credential 삭제는 복구 코드를 비운다', async () => {
      const email = uniqueEmail('webauthn-y5');
      const { userId, accessToken } = await registerAndLogin(
        BASE_URL,
        email,
        db,
      );
      const deviceA = new SoftWebAuthnDevice();
      const a = await registerDevice(BASE_URL, accessToken, deviceA);
      const b = await registerDevice(
        BASE_URL,
        accessToken,
        new SoftWebAuthnDevice(),
      );
      // 저장된 counter 를 올려 두면 인증기가 보내는 다음 counter(1)가 역행이다.
      await db.query(
        'UPDATE webauthn_credential SET counter = 100 WHERE id = $1',
        [a.credentialUuid],
      );
      const login = await startPasskeyLogin(email);

      // locker 가 credential A 를 쥔다. 인증은 사용자 행을 먼저 잡은 채 A 에서 기다린다.
      const [regress, del] = await interleave(
        {
          sql: 'SELECT id FROM webauthn_credential WHERE id = $1 FOR UPDATE',
          params: [a.credentialUuid],
        },
        () =>
          answer(
            postPasskeyVerify({
              challengeToken: login.challengeToken,
              optionsToken: login.optionsToken,
              response: deviceA.authenticationResponse(login.challenge),
            }),
          ),
        fireDelete(accessToken, b.credentialUuid),
      );

      expect(regress.status).toBe(401);
      expect(regress.body.error.code).toBe('WEBAUTHN_COUNTER_REGRESSION');
      expect(del.status).toBe(204);
      expect(await credentialRows(userId)).toHaveLength(0);
      expect(await recoveryCodes(userId)).toBeNull();
    });
  });

  // 로그인 세션만으로는 Passkey 를 지우지 못한다(CLE-ACCT-SIGNIN-PASSKEY 「Passkey 삭제」, CLE-T-Q6E11N).
  describe('W. Passkey 삭제의 비밀번호 재확인', () => {
    async function setup(prefix: string) {
      const { userId, accessToken } = await registerAndLogin(
        BASE_URL,
        uniqueEmail(prefix),
        db,
      );
      const reg = await registerDevice(
        BASE_URL,
        accessToken,
        new SoftWebAuthnDevice(),
      );
      return { userId, accessToken, credentialUuid: reg.credentialUuid };
    }

    async function disabledAudits(userId: string): Promise<number> {
      const res = await db.query<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM audit_log
          WHERE resource_type = 'user' AND resource_id = $1
            AND action = 'user.2fa_disabled'`,
        [userId],
      );
      return res.rows[0].n;
    }

    it.each([
      ['비밀번호가 없으면', {}],
      ['비밀번호가 8자 미만이면', { password: 'short' }],
    ])('%s 400 VALIDATION_ERROR 이고 지우지 않는다', async (_label, body) => {
      const { userId, accessToken, credentialUuid } =
        await setup('webauthn-w1');
      const res = await deleteCredential(accessToken, credentialUuid, body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(await credentialRows(userId)).toHaveLength(1);
    });

    it('비밀번호가 틀리면 401 PASSWORD_INVALID 이고 credential · 복구 코드 · 감사가 그대로다', async () => {
      const { userId, accessToken, credentialUuid } =
        await setup('webauthn-w2');
      const before = await recoveryCodes(userId);
      const res = await deleteCredential(accessToken, credentialUuid, {
        password: 'Wrong-Passw0rd!',
      });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('PASSWORD_INVALID');
      expect(await credentialRows(userId)).toHaveLength(1);
      expect(await recoveryCodes(userId)).toEqual(before);
      expect(await disabledAudits(userId)).toBe(0);
    });

    // 2026-11-02 전에 Passkey 를 등록한 OAuth 전용 계정이다. 화면은 비밀번호 재설정을 안내한다.
    it('비밀번호가 없는 계정은 401 PASSWORD_REQUIRED 이고 지우지 않는다', async () => {
      const { userId, accessToken, credentialUuid } =
        await setup('webauthn-w3');
      await db.query('UPDATE "user" SET password_hash = NULL WHERE id = $1', [
        userId,
      ]);
      const res = await deleteCredential(accessToken, credentialUuid, {
        password: TEST_PASSWORD,
      });
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('PASSWORD_REQUIRED');
      expect(await credentialRows(userId)).toHaveLength(1);
    });

    it('토큰만으로 지우던 DELETE 라우트는 없고 credential 이 남는다', async () => {
      const { userId, accessToken, credentialUuid } =
        await setup('webauthn-w4');
      const res = await request(BASE_URL)
        .delete(`/api/auth/2fa/webauthn/credentials/${credentialUuid}`)
        .set('Authorization', `Bearer ${accessToken}`);
      expect(res.status).toBe(404);
      expect(await credentialRows(userId)).toHaveLength(1);
    });

    it('맞는 비밀번호면 204 이고 user.2fa_disabled 감사를 하나 남긴다', async () => {
      const { userId, accessToken, credentialUuid } =
        await setup('webauthn-w5');
      const res = await deleteCredential(accessToken, credentialUuid, {
        password: TEST_PASSWORD,
      });
      expect(res.status).toBe(204);
      expect(await credentialRows(userId)).toHaveLength(0);
      expect(await disabledAudits(userId)).toBe(1);
    });

    it('남의 credential 은 비밀번호가 맞아도 404 WEBAUTHN_CREDENTIAL_NOT_FOUND 이고 지우지 않는다', async () => {
      const owner = await setup('webauthn-w6');
      const intruder = await registerAndLogin(
        BASE_URL,
        uniqueEmail('webauthn-w6b'),
        db,
      );
      const res = await deleteCredential(
        intruder.accessToken,
        owner.credentialUuid,
        { password: TEST_PASSWORD },
      );
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('WEBAUTHN_CREDENTIAL_NOT_FOUND');
      expect(await credentialRows(owner.userId)).toHaveLength(1);
    });
  });
});
