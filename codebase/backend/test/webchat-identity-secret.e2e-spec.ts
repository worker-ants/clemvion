// 웹채팅 고객 식별 시크릿 발급 · 교체 API 와 `interaction.identity` PATCH 병합을 실제 Postgres 위에서 고정한다
// (NERV Task `CLE-T-95Q05C`).
// 근거: [웹채팅 고객 식별 — 고객 식별 시크릿 발급과 설치 「고객 식별 시크릿」 · 「시크릿 교체와 유예」 · 「API」](CLE-WEBCHAT-IDENTITY-SECRET)
// 근거: [웹채팅 고객 식별 「회원 id 출처」](CLE-WEBCHAT-IDENTITY#회원-id-출처)
// 근거: [트리거 관리 「PATCH 본문 계약」](CLE-TRIG-MANAGE#patch-본문-계약)
// 근거: [감사 로그 「감사 액션 카탈로그」](CLE-OBS-AUDIT#감사-액션-카탈로그)
//
// 네 가지를 본다.
// 1. 발급 · 교체 · 즉시 폐기가 `secret_store` 의 두 참조와 `config.interaction.identity` 를 맞게 바꾸고, 평문은 그 응답에만
//    실린다. 조회 응답과 감사 기록에는 평문이 없다. Admin 미만은 403 이다.
// 2. PATCH 는 `identity` 를 저장된 값 위에 합친다(`{ mode }` 만 보내도 출처를 유지한다). `identity: null` 과 시크릿 없는
//    `optional` · `required` 는 400 이다. `interaction: null` 은 두 참조의 값을 지운다.
// 3. 회원 id 출처는 같은 워크스페이스의 조직 Cafe24 연동만 받는다(생성 · 수정, `mode: 'off'` 여도).
// 4. 트리거를 지우면 두 참조의 값도 지워진다.
//
// 잠금 안 재읽기가 없는 행 · 0행 쓰기(동시 삭제)는 실패를 주입해야 해서 `webchat-identity-secret.service.spec.ts` ·
// `triggers.service.spec.ts` 가 본다.
//
// 이 파일도 `secret_store` 행을 만들고 raw `DELETE FROM trigger` 로는 지워지지 않는다. 그 고아 행이 무해한 이유는
// `trigger-workflow-ref.e2e-spec.ts` 의 `afterAll` 주석이 정본이다.

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';
import crypto from 'node:crypto';
import request from 'supertest';

import {
  identityPreviousSigningSecretRef,
  identitySigningSecretRef,
} from '../src/modules/triggers/webchat-identity-secret';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import {
  registerAndLogin,
  createTeamWorkspace,
  inviteAndAccept,
} from './helpers/auth';

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const WEBCHAT_ON = { enabled: true, tokenStrategy: 'per_execution' };
const GRACE_MS = 24 * 60 * 60 * 1000;

describe('웹채팅 고객 식별 시크릿 (e2e)', () => {
  let db: Client;
  let ownerToken: string;
  let ownerId: string;
  let editorToken: string;
  let workspaceId: string;
  let otherWorkspaceId: string;
  let workflowId: string;
  /** 같은 워크스페이스의 조직 Cafe24 연동. 출처로 받는다. */
  let orgCafe24Id: string;
  const createdTriggerIds: string[] = [];
  const createdIntegrationIds: string[] = [];

  function api(token = ownerToken) {
    return {
      post: (path: string, body: object = {}) =>
        request(BASE_URL)
          .post(path)
          .set('Authorization', `Bearer ${token}`)
          .set('X-Workspace-Id', workspaceId)
          .send(body),
      patch: (path: string, body: object) =>
        request(BASE_URL)
          .patch(path)
          .set('Authorization', `Bearer ${token}`)
          .set('X-Workspace-Id', workspaceId)
          .send(body),
      get: (path: string) =>
        request(BASE_URL)
          .get(path)
          .set('Authorization', `Bearer ${token}`)
          .set('X-Workspace-Id', workspaceId),
      delete: (path: string) =>
        request(BASE_URL)
          .delete(path)
          .set('Authorization', `Bearer ${token}`)
          .set('X-Workspace-Id', workspaceId),
    };
  }

  async function createTrigger(extra: object = {}) {
    const res = await api().post('/api/triggers', {
      workflowId,
      type: 'webhook',
      name: uniqueName('wc-identity'),
      endpointPath: crypto.randomUUID(),
      interaction: WEBCHAT_ON,
      ...extra,
    });
    if (res.status === 201) createdTriggerIds.push(res.body.data.id as string);
    return res;
  }

  async function createWebChat(): Promise<string> {
    const res = await createTrigger();
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  }

  function rotate(triggerId: string, body: object = {}, token = ownerToken) {
    return api(token).post(
      `/api/triggers/${triggerId}/identity/rotate-secret`,
      body,
    );
  }

  async function storedIdentity(
    triggerId: string,
  ): Promise<Record<string, unknown> | undefined> {
    const res = await db.query<{
      config: { interaction?: { identity?: Record<string, unknown> } };
    }>('SELECT config FROM trigger WHERE id = $1', [triggerId]);
    return res.rows[0]?.config.interaction?.identity;
  }

  /** `secret_store` 에 남은 두 참조. 값은 암호문이라 행이 있는지만 본다. */
  async function secretRefs(triggerId: string): Promise<string[]> {
    const res = await db.query<{ ref: string }>(
      'SELECT ref FROM secret_store WHERE ref = ANY($1) ORDER BY ref',
      [
        [
          identitySigningSecretRef(triggerId),
          identityPreviousSigningSecretRef(triggerId),
        ],
      ],
    );
    return res.rows.map((r) => r.ref);
  }

  async function encryptedOf(ref: string): Promise<Buffer | undefined> {
    const res = await db.query<{ encrypted: Buffer }>(
      'SELECT encrypted FROM secret_store WHERE ref = $1',
      [ref],
    );
    return res.rows[0]?.encrypted;
  }

  async function rotationAudits(
    triggerId: string,
  ): Promise<Array<Record<string, unknown>>> {
    const res = await db.query<{ details: Record<string, unknown> }>(
      `SELECT details FROM audit_log
        WHERE resource_type = 'trigger' AND resource_id = $1
          AND action = 'trigger.identity_secret_rotated'
        ORDER BY created_at ASC`,
      [triggerId],
    );
    return res.rows.map((r) => r.details);
  }

  async function insertIntegration(opts: {
    workspaceId: string;
    serviceType: 'cafe24' | 'makeshop';
    scope: 'personal' | 'organization';
  }): Promise<string> {
    const mallId = 'mall-' + crypto.randomBytes(4).toString('hex');
    const r = await db.query<{ id: string }>(
      `INSERT INTO integration
        (workspace_id, service_type, auth_type, name, scope, status,
         mall_id, credentials, created_by)
       VALUES ($1, $2, 'oauth2', $3, $4, 'connected', $5, '{}'::jsonb, $6)
       RETURNING id`,
      [
        opts.workspaceId,
        opts.serviceType,
        uniqueName('wc-identity-int'),
        opts.scope,
        mallId,
        ownerId,
      ],
    );
    createdIntegrationIds.push(r.rows[0].id);
    return r.rows[0].id;
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();

    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('wc-identity'),
      db,
    );
    ownerToken = owner.accessToken;
    ownerId = owner.userId;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      ownerToken,
      uniqueName('WCID'),
    );
    otherWorkspaceId = await createTeamWorkspace(
      BASE_URL,
      ownerToken,
      uniqueName('WCID-OTHER'),
    );
    const editor = await inviteAndAccept(
      BASE_URL,
      ownerToken,
      workspaceId,
      uniqueEmail('wc-identity-editor'),
      'editor',
      db,
    );
    editorToken = editor.accessToken;
    const wf = await api().post('/api/workflows', {
      name: uniqueName('wc-identity-wf'),
    });
    workflowId = wf.body.data.id as string;
    orgCafe24Id = await insertIntegration({
      workspaceId,
      serviceType: 'cafe24',
      scope: 'organization',
    });
  }, 60_000);

  afterAll(async () => {
    for (const id of createdTriggerIds) {
      await db
        .query('DELETE FROM trigger WHERE id = $1', [id])
        .catch(() => undefined);
    }
    for (const id of createdIntegrationIds) {
      await db
        .query('DELETE FROM integration WHERE id = $1', [id])
        .catch(() => undefined);
    }
    await db.end();
  });

  describe('POST /api/triggers/:id/identity/rotate-secret', () => {
    it('첫 발급 — 평문은 응답에만 있고 조회 · 감사에는 없다', async () => {
      const triggerId = await createWebChat();
      const res = await rotate(triggerId);
      expect(res.status).toBe(200);
      const data = res.body.data as Record<string, unknown>;
      const secret = data.secret as string;
      expect(secret).toMatch(/^wci_[0-9a-f]{64}$/);
      expect(data).toEqual({
        secret,
        maskedSecret: `***${secret.slice(-4)}`,
        issuedAt: expect.any(String),
        previousExpiresAt: null,
      });

      expect(await storedIdentity(triggerId)).toEqual({
        maskedSecret: data.maskedSecret,
        issuedAt: data.issuedAt,
        previousExpiresAt: null,
      });
      expect(await secretRefs(triggerId)).toEqual([
        identitySigningSecretRef(triggerId),
      ]);

      const detail = await api().get(`/api/triggers/${triggerId}`);
      expect(detail.status).toBe(200);
      expect(JSON.stringify(detail.body)).not.toContain(secret);
      expect(detail.body.data.config.interaction.identity).toEqual({
        maskedSecret: data.maskedSecret,
        issuedAt: data.issuedAt,
        previousExpiresAt: null,
      });
      // 시크릿 참조 문자열도 조회 응답에 싣지 않는다(CLE-INT-SECRET 규칙 5).
      expect(JSON.stringify(detail.body)).not.toContain(
        identitySigningSecretRef(triggerId),
      );

      // 목록 응답에도 식별 설정이 실리되 평문과 참조는 없다. 부재 단언이 공허하지 않도록 먼저 식별 설정이 있음을 본다.
      const list = await api().get('/api/triggers?limit=100');
      expect(list.status).toBe(200);
      const listed = (
        list.body.data as Array<{
          id: string;
          config: { interaction?: { identity?: unknown } };
        }>
      ).find((row) => row.id === triggerId);
      expect(listed?.config.interaction?.identity).toEqual({
        maskedSecret: data.maskedSecret,
        issuedAt: data.issuedAt,
        previousExpiresAt: null,
      });
      const listText = JSON.stringify(list.body);
      expect(listText).not.toContain(secret);
      expect(listText).not.toContain(identitySigningSecretRef(triggerId));

      const audits = await rotationAudits(triggerId);
      expect(audits).toEqual([
        { type: 'webhook', firstIssue: true, revokePrevious: false },
      ]);
    });

    it('교체 — 직전 값을 .v2 로 옮기고 24시간 유예한다. 유예 중 다시 교체하면 유예를 새로 시작한다', async () => {
      const triggerId = await createWebChat();
      const first = await rotate(triggerId);
      expect(first.status).toBe(200);
      const firstEncrypted = await encryptedOf(
        identitySigningSecretRef(triggerId),
      );

      const second = await rotate(triggerId);
      expect(second.status).toBe(200);
      const data = second.body.data as Record<string, string>;
      expect(data.secret).not.toBe(first.body.data.secret);
      expect(
        Date.parse(data.previousExpiresAt) - Date.parse(data.issuedAt),
      ).toBe(GRACE_MS);
      expect(await secretRefs(triggerId)).toEqual([
        identitySigningSecretRef(triggerId),
        identityPreviousSigningSecretRef(triggerId),
      ]);
      // 직전 참조에는 첫 시크릿이 옮겨졌다(같은 평문을 다시 암호화하므로 암호문은 다르다. 행이 새로 쓰였는지만 본다).
      const previousEncrypted = await encryptedOf(
        identityPreviousSigningSecretRef(triggerId),
      );
      expect(previousEncrypted).toBeDefined();
      expect(firstEncrypted).toBeDefined();

      const third = await rotate(triggerId);
      expect(third.status).toBe(200);
      const thirdData = third.body.data as Record<string, string>;
      expect(
        Date.parse(thirdData.previousExpiresAt) -
          Date.parse(thirdData.issuedAt),
      ).toBe(GRACE_MS);
      expect(await storedIdentity(triggerId)).toMatchObject({
        maskedSecret: thirdData.maskedSecret,
        previousExpiresAt: thirdData.previousExpiresAt,
      });

      const audits = await rotationAudits(triggerId);
      expect(audits).toEqual([
        { type: 'webhook', firstIssue: true, revokePrevious: false },
        { type: 'webhook', firstIssue: false, revokePrevious: false },
        { type: 'webhook', firstIssue: false, revokePrevious: false },
      ]);
      const allAudits = JSON.stringify(audits);
      for (const r of [first, second, third]) {
        expect(allAudits).not.toContain(r.body.data.secret as string);
      }
    });

    it('revokePrevious: true — 직전 참조를 바로 지우고 유예가 없다', async () => {
      const triggerId = await createWebChat();
      expect((await rotate(triggerId)).status).toBe(200);
      expect((await rotate(triggerId)).status).toBe(200);
      expect(await secretRefs(triggerId)).toHaveLength(2);

      const res = await rotate(triggerId, { revokePrevious: true });
      expect(res.status).toBe(200);
      expect(res.body.data.previousExpiresAt).toBeNull();
      expect(await secretRefs(triggerId)).toEqual([
        identitySigningSecretRef(triggerId),
      ]);
      const audits = await rotationAudits(triggerId);
      expect(audits[audits.length - 1]).toEqual({
        type: 'webhook',
        firstIssue: false,
        revokePrevious: true,
      });
    });

    it('Editor 는 403 이고 아무것도 쓰지 않는다', async () => {
      const triggerId = await createWebChat();
      const res = await rotate(triggerId, {}, editorToken);
      expect(res.status).toBe(403);
      expect(await secretRefs(triggerId)).toEqual([]);
      expect(await storedIdentity(triggerId)).toBeUndefined();
    });

    it('웹채팅 인스턴스가 아니면 400 VALIDATION_ERROR 다', async () => {
      const res = await createTrigger({ interaction: { enabled: false } });
      expect(res.status).toBe(201);
      const triggerId = res.body.data.id as string;
      const rotated = await rotate(triggerId);
      expect(rotated.status).toBe(400);
      expect(rotated.body.error.code).toBe('VALIDATION_ERROR');
      expect(await secretRefs(triggerId)).toEqual([]);
    });

    it('없는 트리거면 404 이고 응답에 시크릿이 없다', async () => {
      const res = await rotate(crypto.randomUUID());
      expect(res.status).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain('wci_');
    });

    it('revokePrevious 가 boolean 이 아니거나 알 수 없는 키가 있으면 400 이다', async () => {
      const triggerId = await createWebChat();
      expect((await rotate(triggerId, { revokePrevious: 'yes' })).status).toBe(
        400,
      );
      expect((await rotate(triggerId, { secret: 'wci_planted' })).status).toBe(
        400,
      );
      expect(await secretRefs(triggerId)).toEqual([]);
    });
  });

  describe('PATCH 의 interaction.identity', () => {
    function patchInteraction(triggerId: string, interaction: unknown) {
      return api().patch(`/api/triggers/${triggerId}`, { interaction });
    }

    it('{ mode } 만 보내면 회원 id 출처와 서버 상태 키를 유지한다', async () => {
      const triggerId = await createWebChat();
      const source = { service: 'cafe24', integrationId: orgCafe24Id };
      expect(
        (
          await patchInteraction(triggerId, {
            ...WEBCHAT_ON,
            identity: { mode: 'off', memberSource: source },
          })
        ).status,
      ).toBe(200);
      const issued = (await rotate(triggerId)).body.data as Record<
        string,
        unknown
      >;

      const res = await patchInteraction(triggerId, {
        ...WEBCHAT_ON,
        identity: { mode: 'required' },
      });
      expect(res.status).toBe(200);
      const expected = {
        mode: 'required',
        memberSource: source,
        maskedSecret: issued.maskedSecret,
        issuedAt: issued.issuedAt,
        previousExpiresAt: null,
      };
      expect(await storedIdentity(triggerId)).toEqual(expected);
      expect(res.body.data.config.interaction.identity).toEqual(expected);
      // PATCH 응답에도 발급 평문과 참조가 없다.
      const patchText = JSON.stringify(res.body);
      expect(patchText).not.toContain(issued.secret as string);
      expect(patchText).not.toContain(identitySigningSecretRef(triggerId));

      // identity 를 생략하면 그대로 둔다.
      expect((await patchInteraction(triggerId, WEBCHAT_ON)).status).toBe(200);
      expect(await storedIdentity(triggerId)).toEqual(expected);

      // memberSource: null 은 출처만 지운다.
      expect(
        (
          await patchInteraction(triggerId, {
            ...WEBCHAT_ON,
            identity: { memberSource: null },
          })
        ).status,
      ).toBe(200);
      const { memberSource: _dropped, ...withoutSource } = expected;
      expect(await storedIdentity(triggerId)).toEqual(withoutSource);
    });

    it('identity: null 은 400 이고 field 가 interaction.identity 다', async () => {
      const triggerId = await createWebChat();
      const res = await patchInteraction(triggerId, {
        ...WEBCHAT_ON,
        identity: null,
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'interaction.identity' }),
        ]),
      );
    });

    it('서버 상태 키를 보내면 400 이다', async () => {
      const triggerId = await createWebChat();
      const res = await patchInteraction(triggerId, {
        ...WEBCHAT_ON,
        identity: { mode: 'off', maskedSecret: '***zzzz' },
      });
      expect(res.status).toBe(400);
    });

    it.each(['optional', 'required'])(
      '시크릿이 없는데 mode %s 를 정하면 400 이고 저장하지 않는다',
      async (mode) => {
        const triggerId = await createWebChat();
        const res = await patchInteraction(triggerId, {
          ...WEBCHAT_ON,
          identity: { mode },
        });
        expect(res.status).toBe(400);
        expect(JSON.stringify(res.body)).toContain('interaction.identity.mode');
        expect(await storedIdentity(triggerId)).toBeUndefined();
      },
    );

    it('interaction: null 은 identity 와 두 참조의 값을 지운다', async () => {
      const triggerId = await createWebChat();
      expect((await rotate(triggerId)).status).toBe(200);
      expect((await rotate(triggerId)).status).toBe(200);
      expect(await secretRefs(triggerId)).toHaveLength(2);

      const res = await api().patch(`/api/triggers/${triggerId}`, {
        interaction: null,
      });
      expect(res.status).toBe(200);
      expect(await storedIdentity(triggerId)).toBeUndefined();
      expect(await secretRefs(triggerId)).toEqual([]);
    });
  });

  describe('회원 id 출처 검사', () => {
    const FIELD = 'interaction.identity.memberSource.integrationId';

    it('생성 — 같은 워크스페이스의 조직 Cafe24 연동이면 mode off 로 저장한다', async () => {
      const source = { service: 'cafe24', integrationId: orgCafe24Id };
      const res = await createTrigger({
        interaction: {
          ...WEBCHAT_ON,
          identity: { mode: 'off', memberSource: source },
        },
      });
      expect(res.status).toBe(201);
      expect(await storedIdentity(res.body.data.id as string)).toEqual({
        mode: 'off',
        memberSource: source,
      });
    });

    it.each([
      ['다른 워크스페이스의 조직 Cafe24 연동', 'other-ws'],
      ['같은 워크스페이스의 개인 Cafe24 연동', 'personal'],
      ['같은 워크스페이스의 조직 MakeShop 연동', 'makeshop'],
      ['없는 연동', 'missing'],
    ])(
      '%s 는 생성 · 수정 모두 400 이다(mode off 여도)',
      async (_label, kind) => {
        let integrationId: string;
        if (kind === 'other-ws') {
          integrationId = await insertIntegration({
            workspaceId: otherWorkspaceId,
            serviceType: 'cafe24',
            scope: 'organization',
          });
        } else if (kind === 'personal') {
          integrationId = await insertIntegration({
            workspaceId,
            serviceType: 'cafe24',
            scope: 'personal',
          });
        } else if (kind === 'makeshop') {
          integrationId = await insertIntegration({
            workspaceId,
            serviceType: 'makeshop',
            scope: 'organization',
          });
        } else {
          integrationId = crypto.randomUUID();
        }
        const identity = {
          mode: 'off',
          memberSource: { service: 'cafe24', integrationId },
        };

        const created = await createTrigger({
          interaction: { ...WEBCHAT_ON, identity },
        });
        expect(created.status).toBe(400);
        expect(JSON.stringify(created.body)).toContain(FIELD);

        const triggerId = await createWebChat();
        const patched = await api().patch(`/api/triggers/${triggerId}`, {
          interaction: { ...WEBCHAT_ON, identity },
        });
        expect(patched.status).toBe(400);
        expect(JSON.stringify(patched.body)).toContain(FIELD);
        expect(await storedIdentity(triggerId)).toBeUndefined();
      },
    );
  });

  it('트리거를 지우면 두 참조의 값도 지운다', async () => {
    const triggerId = await createWebChat();
    expect((await rotate(triggerId)).status).toBe(200);
    expect((await rotate(triggerId)).status).toBe(200);
    expect(await secretRefs(triggerId)).toHaveLength(2);

    const res = await api().delete(`/api/triggers/${triggerId}`);
    expect([200, 204]).toContain(res.status);
    expect(await secretRefs(triggerId)).toEqual([]);
  });
});
