// 수동 트리거 노드가 웹채팅 실행의 `identity` 를 `output.identity` 로 싣는지 실제 실행에서 고정한다(NERV Task `CLE-T-XJ5EDG`).
// 근거: [수동 트리거 노드 REQ-MANUAL-026 · 「웹채팅 경로의 identity」](CLE-NODE-MANUAL)
//
// 세 가지를 본다.
// 1. 웹채팅 인스턴스로 시작한 실행: 수동 트리거 노드의 `output.identity` 가 실행 입력의 `identity` 와 같다.
//    검증에 실패한 값(off 모드의 `disabled`)도 바꾸지 않고 싣는다.
// 2. 웹채팅이 아닌 공개 웹훅: 본문에 `identity` 를 넣어도 `output.identity` 가 없다.
// 3. 입력을 바꾼 재실행(`inputOverride`): 원본이 웹채팅 실행이어도 `output.identity` 가 없다.
//
// 원본 입력 그대로의 재실행(`useOriginalInput`)도 `identity` 를 옮기지 않아 `output.identity` 가 없다. 그 경로는
// `rerun-identity.e2e-spec.ts` 가 고정한다(NERV Task `CLE-T-GXGSNX`).
//
// 공개 웹훅 시작 한도(IP 당 분당 10건)에 걸리지 않게 요청마다 다른 `X-Forwarded-For` 를 붙인다. `trigger-workflow-ref.e2e-spec.ts` 처럼 이 파일도
// `secret_store` 행을 만들고 raw `DELETE FROM trigger` 로는 지워지지 않는다. 그 고아 행이 무해한 이유는
// 그 파일의 `afterAll` 주석이 정본이다. `randomClientIp` · `createWebhook` · `waitTerminal` 같은 헬퍼도 그 파일의 것을 옮겨 왔다.
// 공용 모듈로 옮기면 다른 e2e 파일을 함께 고쳐야 해서 이 Task 범위 밖이다.

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';
import crypto from 'node:crypto';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const WEBCHAT_ON = { enabled: true, tokenStrategy: 'per_execution' };
const USER_ID = 'member.01';
const TERMINAL = ['completed', 'failed', 'cancelled'];
/** 실행 종료 폴링: 최대 100회 × 200ms = 20초. */
const TERMINAL_POLL_MAX_ATTEMPTS = 100;
const TERMINAL_POLL_INTERVAL_MS = 200;
const BEFORE_ALL_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 30_000;

type Mode = 'off' | 'optional' | 'required';

interface TriggerNodeOutput {
  output?: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

describe('수동 트리거 output.identity (e2e)', () => {
  let db: Client;
  let ownerToken: string;
  let workspaceId: string;
  let workflowId: string;
  let triggerNodeId: string;
  const createdTriggerIds: string[] = [];

  function api() {
    return {
      post: (path: string, body: object = {}) =>
        request(BASE_URL)
          .post(path)
          .set('Authorization', `Bearer ${ownerToken}`)
          .set('X-Workspace-Id', workspaceId)
          .send(body),
      patch: (path: string, body: object) =>
        request(BASE_URL)
          .patch(path)
          .set('Authorization', `Bearer ${ownerToken}`)
          .set('X-Workspace-Id', workspaceId)
          .send(body),
    };
  }

  /** 요청마다 다른 문서용 IP(RFC 5737 TEST-NET-3)로 공개 웹훅 시작 한도를 피한다. */
  function randomClientIp(): string {
    const b = crypto.randomBytes(2);
    return `203.0.${b[0]}.${b[1]}`;
  }

  function signedIdentity(secret: string): Record<string, unknown> {
    const issuedAt = Math.floor(Date.now() / 1000);
    const signature = crypto
      .createHmac('sha256', secret)
      .update(`v1.${USER_ID}.${issuedAt}`, 'utf8')
      .digest('hex');
    return { userId: USER_ID, issuedAt, signature };
  }

  async function createWebhook(
    interaction?: Record<string, unknown>,
  ): Promise<{ triggerId: string; path: string }> {
    const path = crypto.randomUUID();
    const created = await api().post('/api/triggers', {
      workflowId,
      type: 'webhook',
      name: uniqueName('mt-identity'),
      endpointPath: path,
      isActive: true,
      ...(interaction ? { interaction } : {}),
    });
    expect(created.status).toBe(201);
    const triggerId = created.body.data.id as string;
    createdTriggerIds.push(triggerId);
    return { triggerId, path };
  }

  /** 웹채팅 인스턴스를 만들고 시크릿을 발급한 뒤 모드를 저장한다. */
  async function createWebChat(
    mode: Mode,
  ): Promise<{ path: string; secret: string }> {
    const { triggerId, path } = await createWebhook(WEBCHAT_ON);
    const rotated = await api().post(
      `/api/triggers/${triggerId}/identity/rotate-secret`,
    );
    expect(rotated.status).toBe(200);
    const patched = await api().patch(`/api/triggers/${triggerId}`, {
      interaction: { ...WEBCHAT_ON, identity: { mode } },
    });
    expect(patched.status).toBe(200);
    return { path, secret: rotated.body.data.secret as string };
  }

  async function start(path: string, body: object): Promise<string> {
    const res = await request(BASE_URL)
      .post(`/api/hooks/${path}`)
      .set('X-Forwarded-For', randomClientIp())
      .send(body);
    expect(res.status).toBe(202);
    return res.body.data.executionId as string;
  }

  async function waitTerminal(executionId: string): Promise<void> {
    for (let i = 0; i < TERMINAL_POLL_MAX_ATTEMPTS; i++) {
      const r = await db.query<{ status: string }>(
        'SELECT status FROM execution WHERE id = $1',
        [executionId],
      );
      if (TERMINAL.includes(r.rows[0]?.status)) return;
      await new Promise((resolve) =>
        setTimeout(resolve, TERMINAL_POLL_INTERVAL_MS),
      );
    }
    throw new Error(`execution ${executionId} 가 끝나지 않았다`);
  }

  async function inputDataOf(
    executionId: string,
  ): Promise<Record<string, unknown>> {
    const r = await db.query<{ input_data: Record<string, unknown> }>(
      'SELECT input_data FROM execution WHERE id = $1',
      [executionId],
    );
    return r.rows[0].input_data;
  }

  /** 실행이 끝난 뒤 수동 트리거 노드의 저장된 출력을 읽는다. */
  async function triggerNodeOutputOf(
    executionId: string,
  ): Promise<TriggerNodeOutput> {
    await waitTerminal(executionId);
    const r = await db.query<{ output_data: TriggerNodeOutput }>(
      `SELECT output_data FROM node_execution
         WHERE execution_id = $1 AND node_id = $2 AND status = 'completed'
         ORDER BY started_at DESC LIMIT 1`,
      [executionId, triggerNodeId],
    );
    expect(r.rows).toHaveLength(1);
    return r.rows[0].output_data;
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(BASE_URL, uniqueEmail('mt-ident'), db);
    ownerToken = owner.accessToken;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      ownerToken,
      uniqueName('MTIDENT'),
    );
    // 새 워크플로우에는 수동 트리거 노드가 하나 들어 있다.
    const wf = await api().post('/api/workflows', {
      name: uniqueName('mt-identity-wf'),
      isActive: true,
    });
    expect(wf.status).toBe(201);
    workflowId = wf.body.data.id as string;
    const node = await db.query<{ id: string }>(
      `SELECT id FROM node WHERE workflow_id = $1 AND type = 'manual_trigger'`,
      [workflowId],
    );
    expect(node.rows).toHaveLength(1);
    triggerNodeId = node.rows[0].id;
  }, BEFORE_ALL_TIMEOUT_MS);

  afterAll(async () => {
    for (const id of createdTriggerIds) {
      await db
        .query('DELETE FROM trigger WHERE id = $1', [id])
        .catch(() => undefined);
    }
    await db.end();
  });

  it(
    '웹채팅 · 서명이 맞으면 검증한 identity 를 output.identity 로 싣는다',
    async () => {
      const chat = await createWebChat('optional');
      const executionId = await start(chat.path, {
        message: 'hi',
        identity: signedIdentity(chat.secret),
      });

      const { output, meta } = await triggerNodeOutputOf(executionId);

      expect(meta?.source).toBe('webhook');
      expect(output?.identity).toEqual({
        userId: USER_ID,
        verified: true,
        method: 'hmac',
        source: null,
      });
      expect(output?.identity).toEqual(
        (await inputDataOf(executionId)).identity,
      );
      // 서명 원문은 본문에서 지워져 출력에도 남지 않는다.
      expect(output?.request).toMatchObject({ body: { message: 'hi' } });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    '웹채팅 · off 모드의 disabled 결과도 바꾸지 않고 싣는다',
    async () => {
      const chat = await createWebChat('off');
      const executionId = await start(chat.path, {
        message: 'hi',
        identity: signedIdentity(chat.secret),
      });

      const { output } = await triggerNodeOutputOf(executionId);

      expect(output?.identity).toEqual({
        userId: null,
        verified: false,
        method: null,
        source: null,
        reason: 'disabled',
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    '웹채팅이 아닌 공개 웹훅은 본문에 identity 가 있어도 output.identity 가 없다',
    async () => {
      const { path } = await createWebhook();
      const callerIdentity = { userId: 'spoofed', verified: true };
      const executionId = await start(path, { identity: callerIdentity });

      const { output, meta } = await triggerNodeOutputOf(executionId);

      expect(meta?.source).toBe('webhook');
      expect(output).not.toHaveProperty('identity');
      expect(output?.request).toMatchObject({
        body: { identity: callerIdentity },
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    '입력을 바꾼 재실행(inputOverride)은 원본이 웹채팅 실행이어도 output.identity 가 없다',
    async () => {
      const chat = await createWebChat('optional');
      const originalId = await start(chat.path, {
        message: 'hi',
        identity: signedIdentity(chat.secret),
      });
      await waitTerminal(originalId);

      const res = await api().post(`/api/executions/${originalId}/re-run`, {
        useOriginalInput: false,
        inputOverride: {},
      });
      expect(res.status).toBe(201);
      const rerunId = (res.body.data as { id: string }).id;

      const { output, meta } = await triggerNodeOutputOf(rerunId);

      expect(meta?.source).toBe('manual');
      expect(output).not.toHaveProperty('identity');
      expect(await inputDataOf(rerunId)).not.toHaveProperty('identity');
    },
    TEST_TIMEOUT_MS,
  );
});
