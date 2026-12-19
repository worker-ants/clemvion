// 웹채팅 시작 요청의 고객 식별 검증을 실제 Postgres · 시크릿 저장소 위에서 고정한다(NERV Task `CLE-T-CXB6KY`).
// 근거: [웹채팅 고객 식별 「검증 순서」 · 「실패 처리」 · 「트리거 출력 identity」 · 「회원 ID 출처」](CLE-WEBCHAT-IDENTITY)
// 근거: [웹채팅 보안 — CORS와 임베드 검증 「임베드 검증」](CLE-WEBCHAT-SECURITY-ORIGIN#임베드-검증)
//
// 네 가지를 본다.
// 1. 모드별 응답: off · optional 은 202 로 실행을 시작하고, required 는 검증에 실패하면 401 `WEBCHAT_IDENTITY_INVALID` 와
//    `details.reason` 으로 답하며 실행을 만들지 않는다.
// 2. 실행 입력 저장값: 최상위 `identity` 는 검증 결과로만 채우고 `body.identity` 는 저장 전에 지운다. 웹채팅이 아닌
//    웹훅은 `body.identity` 를 그대로 두고 `identity` 가 없다. 교체 유예 중인 직전 시크릿 서명도 받는다.
// 3. `identity.source`: 출처가 있으면 그 조직 Cafe24 통합의 `mall_id` 로 채우고, 출처 없음 · 통합 삭제 · 개인 통합이면
//    `null` 이다. 어느 경우든 검증 성공은 그대로다.
// 4. 임베드 설정의 `identityRequired`: 모드 required 인 인스턴스만 true 다. 없는 경로는 false 로 똑같이 답한다.
//
// 공개 웹훅 시작 한도(IP 당 분당 10건)에 걸리지 않게 요청마다 다른 `X-Forwarded-For` 를 붙인다. 한도가 검증보다 먼저인
// 것(REQ-WCIDENT-013)은 컨트롤러 가드 순서라 `hooks-throttle.wire.spec.ts` 가 본다.
//
// 이 파일도 `secret_store` 행을 만들고 raw `DELETE FROM trigger` 로는 지워지지 않는다. 그 고아 행이 무해한 이유는
// `trigger-workflow-ref.e2e-spec.ts` 의 `afterAll` 주석이 정본이다.

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';
import crypto from 'node:crypto';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import { executionInputOf } from './helpers/execution-polling';
import {
  createWebChatTrigger,
  createWebhookTrigger,
  deleteTriggers,
  IDENTITY_USER_ID,
  postWebhook,
  rotateIdentitySecret,
  signedIdentity,
  startByWebhook,
  type IdentityMode,
} from './helpers/webchat-identity';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

describe('웹채팅 시작 요청 고객 식별 (e2e)', () => {
  let db: Client;
  let api: WorkspaceApi;
  let ownerId: string;
  let workspaceId: string;
  let workflowId: string;
  const createdTriggerIds: string[] = [];
  const createdIntegrationIds: string[] = [];

  async function insertIntegration(
    scope: 'personal' | 'organization',
  ): Promise<{ id: string; mallId: string }> {
    const mallId = 'mall-' + crypto.randomBytes(4).toString('hex');
    const r = await db.query<{ id: string }>(
      `INSERT INTO integration
        (workspace_id, service_type, auth_type, name, scope, status,
         mall_id, credentials, created_by)
       VALUES ($1, 'cafe24', 'oauth2', $2, $3, 'connected', $4, '{}'::jsonb, $5)
       RETURNING id`,
      [workspaceId, uniqueName('wc-start-int'), scope, mallId, ownerId],
    );
    createdIntegrationIds.push(r.rows[0].id);
    return { id: r.rows[0].id, mallId };
  }

  const triggerOptions = (namePrefix: string) => ({
    workflowId,
    namePrefix,
    createdTriggerIds,
  });

  const createWebChat = (
    mode: IdentityMode,
    memberSourceIntegrationId?: string,
  ) =>
    createWebChatTrigger(api, {
      ...triggerOptions('wc-start'),
      mode,
      memberSourceIntegrationId,
    });

  async function startedInput(
    path: string,
    body: object,
  ): Promise<Record<string, unknown>> {
    return executionInputOf(db, await startByWebhook(BASE_URL, path, body));
  }

  async function executionCount(triggerId: string): Promise<number> {
    const r = await db.query<{ n: string }>(
      'SELECT count(*) AS n FROM execution WHERE trigger_id = $1',
      [triggerId],
    );
    return Number(r.rows[0].n);
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(BASE_URL, uniqueEmail('wc-start'), db);
    ownerId = owner.userId;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('WCSTART'),
    );
    api = createWorkspaceApi(BASE_URL, owner.accessToken, workspaceId);
    const wf = await api.post('/api/workflows', {
      name: uniqueName('wc-start-wf'),
      isActive: true,
    });
    expect(wf.status).toBe(201);
    workflowId = wf.body.data.id as string;
  }, 60_000);

  afterAll(async () => {
    await deleteTriggers(db, createdTriggerIds);
    for (const id of createdIntegrationIds) {
      await db
        .query('DELETE FROM integration WHERE id = $1', [id])
        .catch(() => undefined);
    }
    await db.end();
  });

  describe('모드별 응답과 실행 입력', () => {
    it('off — 202 이고 identity 는 disabled 다. body.identity 는 저장하지 않는다', async () => {
      const chat = await createWebChat('off');
      const input = await startedInput(chat.path, {
        message: 'hi',
        identity: signedIdentity(chat.secret),
      });

      expect(input.identity).toEqual({
        userId: null,
        verified: false,
        method: null,
        source: null,
        reason: 'disabled',
      });
      expect(input.body).toEqual({ message: 'hi' });
    });

    it('optional · 서명이 틀리면 202 로 시작하고 identity.reason 에 사유를 남긴다', async () => {
      const chat = await createWebChat('optional');
      const forged = { ...signedIdentity(chat.secret), userId: 'member.02' };
      const input = await startedInput(chat.path, {
        message: 'hi',
        identity: forged,
      });

      expect(input.identity).toEqual({
        userId: null,
        verified: false,
        method: null,
        source: null,
        reason: 'bad_signature',
      });
      expect(input.body).toEqual({ message: 'hi' });
    });

    it('required · 서명이 맞으면 202 이고 검증한 identity 를 저장한다(서명 값은 남지 않는다)', async () => {
      const chat = await createWebChat('required');
      const identity = signedIdentity(chat.secret);
      const input = await startedInput(chat.path, { message: 'hi', identity });

      expect(input.identity).toEqual({
        userId: IDENTITY_USER_ID,
        verified: true,
        method: 'hmac',
        source: null,
      });
      expect(input.body).toEqual({ message: 'hi' });
      expect(JSON.stringify(input)).not.toContain(identity.signature as string);
    });

    it.each([
      ['missing', () => undefined],
      [
        'malformed',
        () => ({ userId: IDENTITY_USER_ID, issuedAt: 'now', signature: 'x' }),
      ],
      [
        'expired',
        (secret: string) =>
          signedIdentity(secret, Math.floor(Date.now() / 1000) - 86_401),
      ],
      [
        'future',
        (secret: string) =>
          signedIdentity(secret, Math.floor(Date.now() / 1000) + 3_600),
      ],
    ] as const)(
      'required · %s — 401 WEBCHAT_IDENTITY_INVALID 이고 실행을 만들지 않는다',
      async (reason, makeIdentity) => {
        const chat = await createWebChat('required');
        const identity = makeIdentity(chat.secret);
        const res = await postWebhook(BASE_URL, chat.path, {
          message: 'hi',
          ...(identity ? { identity } : {}),
        });

        expect(res.status).toBe(401);
        expect(res.body.error).toMatchObject({
          code: 'WEBCHAT_IDENTITY_INVALID',
          details: { reason },
        });
        expect(await executionCount(chat.triggerId)).toBe(0);
      },
    );

    it('교체 유예 중에는 직전 시크릿으로 서명한 요청도 검증된다', async () => {
      const chat = await createWebChat('required');
      const current = await rotateIdentitySecret(api, chat.triggerId);

      for (const secret of [chat.secret, current]) {
        const input = await startedInput(chat.path, {
          identity: signedIdentity(secret),
        });
        expect(input.identity).toMatchObject({
          verified: true,
          userId: IDENTITY_USER_ID,
        });
      }
    });

    it('웹채팅이 아닌 공개 웹훅은 body.identity 를 그대로 두고 identity 가 없다', async () => {
      const { path } = await createWebhookTrigger(
        api,
        triggerOptions('wc-start-plain'),
      );
      const callerIdentity = { userId: 'spoofed', verified: true };

      const input = await startedInput(path, { identity: callerIdentity });

      expect(input).not.toHaveProperty('identity');
      expect(input.body).toEqual({ identity: callerIdentity });
    });
  });

  describe('identity.source', () => {
    it('출처가 조직 Cafe24 통합이면 그 mall_id 를 싣는다', async () => {
      const integration = await insertIntegration('organization');
      const chat = await createWebChat('required', integration.id);

      const input = await startedInput(chat.path, {
        identity: signedIdentity(chat.secret),
      });

      expect(input.identity).toEqual({
        userId: IDENTITY_USER_ID,
        verified: true,
        method: 'hmac',
        source: { service: 'cafe24', mallId: integration.mallId },
      });
    });

    it('출처가 없으면 source 는 null 이고 검증 성공은 그대로다', async () => {
      const chat = await createWebChat('required');
      const input = await startedInput(chat.path, {
        identity: signedIdentity(chat.secret),
      });
      expect(input.identity).toMatchObject({ verified: true, source: null });
    });

    it('출처 통합이 지워졌으면 source 는 null 이다', async () => {
      const integration = await insertIntegration('organization');
      const chat = await createWebChat('required', integration.id);
      await db.query('DELETE FROM integration WHERE id = $1', [integration.id]);

      const input = await startedInput(chat.path, {
        identity: signedIdentity(chat.secret),
      });
      expect(input.identity).toMatchObject({ verified: true, source: null });
    });

    it('출처 통합이 개인 통합이 됐으면 source 는 null 이다', async () => {
      // 저장 경로는 조직 통합만 받는다. 저장 뒤 범위가 바뀐 행을 만든다.
      const integration = await insertIntegration('organization');
      const chat = await createWebChat('required', integration.id);
      await db.query(
        `UPDATE integration SET scope = 'personal' WHERE id = $1`,
        [integration.id],
      );

      const input = await startedInput(chat.path, {
        identity: signedIdentity(chat.secret),
      });
      expect(input.identity).toMatchObject({ verified: true, source: null });
    });

    it('검증에 실패하면 출처가 있어도 source 는 null 이다', async () => {
      const integration = await insertIntegration('organization');
      const chat = await createWebChat('optional', integration.id);
      const input = await startedInput(chat.path, {});
      expect(input.identity).toEqual({
        userId: null,
        verified: false,
        method: null,
        source: null,
        reason: 'missing',
      });
    });
  });

  describe('GET /api/hooks/:endpointPath/embed-config', () => {
    it.each([
      ['required', true],
      ['optional', false],
      ['off', false],
    ] as const)('모드 %s → identityRequired=%s', async (mode, expected) => {
      const chat = await createWebChat(mode);
      const res = await request(BASE_URL).get(
        `/api/hooks/${chat.path}/embed-config`,
      );
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ identityRequired: expected });
    });

    it('없는 경로는 균일 응답(identityRequired=false)이다', async () => {
      const res = await request(BASE_URL).get(
        `/api/hooks/${crypto.randomUUID()}/embed-config`,
      );
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({
        allowlist: [],
        enforce: false,
        identityRequired: false,
      });
    });
  });
});
