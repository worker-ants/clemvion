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
// 그 파일의 `afterAll` 주석이 정본이다.

import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Client } from 'pg';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import { executionInputOf, waitForTerminal } from './helpers/execution-polling';
import {
  createWebChatTrigger,
  createWebhookTrigger,
  deleteTriggers,
  IDENTITY_USER_ID,
  signedIdentity,
  startByWebhook,
  type IdentityMode,
} from './helpers/webchat-identity';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const BEFORE_ALL_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 30_000;

interface TriggerNodeOutput {
  output?: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

describe('수동 트리거 output.identity (e2e)', () => {
  let db: Client;
  let api: WorkspaceApi;
  let workflowId: string;
  let triggerNodeId: string;
  const createdTriggerIds: string[] = [];

  const triggerOptions = () => ({
    workflowId,
    namePrefix: 'mt-identity',
    createdTriggerIds,
  });

  const createWebChat = (mode: IdentityMode) =>
    createWebChatTrigger(api, { ...triggerOptions(), mode });

  const start = (path: string, body: object) =>
    startByWebhook(BASE_URL, path, body);

  /** 실행이 끝난 뒤 수동 트리거 노드의 저장된 출력을 읽는다. */
  async function triggerNodeOutputOf(
    executionId: string,
  ): Promise<TriggerNodeOutput> {
    await waitForTerminal(api, executionId);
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
    const workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('MTIDENT'),
    );
    api = createWorkspaceApi(BASE_URL, owner.accessToken, workspaceId);
    // 새 워크플로우에는 수동 트리거 노드가 하나 들어 있다.
    const wf = await api.post('/api/workflows', {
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
    await deleteTriggers(db, createdTriggerIds);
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
        userId: IDENTITY_USER_ID,
        verified: true,
        method: 'hmac',
        source: null,
      });
      expect(output?.identity).toEqual(
        (await executionInputOf(db, executionId)).identity,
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
      const { path } = await createWebhookTrigger(api, triggerOptions());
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
      await waitForTerminal(api, originalId);

      const res = await api.post(`/api/executions/${originalId}/re-run`, {
        useOriginalInput: false,
        inputOverride: {},
      });
      expect(res.status).toBe(201);
      const rerunId = (res.body.data as { id: string }).id;

      const { output, meta } = await triggerNodeOutputOf(rerunId);

      expect(meta?.source).toBe('manual');
      expect(output).not.toHaveProperty('identity');
      expect(await executionInputOf(db, rerunId)).not.toHaveProperty(
        'identity',
      );
    },
    TEST_TIMEOUT_MS,
  );
});
