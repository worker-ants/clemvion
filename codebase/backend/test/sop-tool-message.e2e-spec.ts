import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
} from '@jest/globals';
import type { ServerResponse } from 'node:http';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';

import { verifySignatureHeader } from '../src/modules/external-interaction/notification-signature.util';
import { Integration } from '../src/modules/integrations/entities/integration.entity';
import { testWebhookConnection } from '../src/modules/integrations/webhook-connection-tester';
import type { SopToolExecutor } from '../src/modules/sop/tool/sop-tool-executor';
import { idempotencyKeyOf } from '../src/modules/sop/tool/sop-tool-keys';
import type {
  SopToolArg,
  SopToolCall,
  SopToolResult,
} from '../src/modules/sop/tool/sop-tool.types';
import {
  type FakeSmtpScript,
  type FakeSmtpServer,
  fakeSmtpCredentials,
  startFakeSmtpServer,
} from '../src/nodes/integration/_ops/__test-utils__/fake-smtp-server';
import {
  type FakeWebhookServer,
  startFakeWebhookServer,
} from '../src/nodes/integration/_ops/__test-utils__/fake-webhook-server';
import type { IntegrationOps } from '../src/nodes/integration/_ops/integration-ops';
import { snapshotEnv, withEnv } from '../src/shared/testing/env';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import {
  insertNodeExecution,
  insertRunningExecution,
} from './helpers/e2e-workflow-rows';
import {
  SOP_NODE_ID,
  buildSopToolExecutor,
  openSopToolDataSource,
  sopActionKey,
} from './helpers/sop-tool-executor';
import { createBook, insertApprovedVersion } from './helpers/sop-workflow';
import { createWorkspaceApi } from './helpers/workspace-api';

/**
 * 이메일 · 웹훅 바인딩을 실제 Postgres · 실제 실행 층 · 가짜 SMTP · HTTP 서버로 확인한다(NERV Task CLE-T-C1GEEQ, 스펙
 * CLE-SOP-TOOL-SERVICE-MSG). 밖으로는 아무것도 보내지 않는다.
 *
 * 단위 스펙(`sop-tool-executor-message.spec.ts`)은 승인 버전 · 연결 조회 · 호출 기록을 가짜로 둔다. 그래서 다음은
 * 여기서만 본다.
 *
 * - 저장할 때 암호화한 자격 증명으로 로그인하고 서명하는지.
 * - 같은 실행 키로 다시 부르거나 동시에 불러도 호출 기록 덕분에 한 번만 보내는지.
 * - 결과를 알 수 없는 발송을 같은 실행 키로 다시 보내지 않는지.
 * - 저장한 웹훅 통합의 연결 테스트가 서버에 닿고 그 뒤의 발송도 되는지.
 * - 활동 로그가 한 줄 남고 메일 본문 · 받는 주소 · 서명 키는 없는지.
 *
 * 가짜 서버는 이 러너 프로세스의 loopback 에 띄운다. 사설 주소라 SSRF 가드를 이 프로세스에서만 끈다. 통합 행도 이
 * 프로세스가 넣고 읽는다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const PRIVATE_HOST_FLAG = 'ALLOW_PRIVATE_HOST_TARGETS';
const SIGNING_SECRET = 'whsec-e2e-only';
const BODY_TEXT = 'Please confirm the refund account';
const CUSTOMER = 'kim@example.com';

const TOOLS = [
  {
    id: 'notify.customer',
    type: 'create',
    access: 'public',
    requiredRoles: [],
    input: { email: { kind: 'string' }, text: { kind: 'string' } },
    output: { mailId: { kind: 'string' } },
    returns: 'data',
    binding: {
      service: 'email',
      params: { to: ['$input.email'], subject: 'Refund', text: '$input.text' },
      output: { mailId: 'messageId' },
    },
  },
  {
    id: 'tickets.notify',
    type: 'create',
    access: 'public',
    requiredRoles: [],
    input: { ticketId: { kind: 'string' } },
    output: {},
    returns: 'data',
    binding: {
      service: 'webhook',
      params: { body: { ticket: '$input.ticketId', channel: 'sop' } },
    },
  },
];

describe('SOP tool executor — email and webhook bindings (e2e)', () => {
  let db: Client;
  let ds: DataSource;
  let executor: SopToolExecutor;
  let ops: IntegrationOps;
  let restoreEnv: () => void;
  let workspaceId: string;
  let userId: string;
  let bookVersionId: string;
  let workflowId: string;
  let executionId: string;
  let nodeId: string;
  const closers: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    restoreEnv = snapshotEnv([PRIVATE_HOST_FLAG]);
    process.env[PRIVATE_HOST_FLAG] = 'true';
    db = createDbClient();
    await db.connect();
    ds = await openSopToolDataSource();

    const owner = await registerAndLogin(BASE_URL, uniqueEmail('sop-msg'), db);
    userId = owner.userId;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOPMSG'),
    );
    const api = createWorkspaceApi(BASE_URL, owner.accessToken, workspaceId);
    const wf = await api.post('/api/workflows', {
      name: uniqueName('sop-msg-wf'),
    });
    expect(wf.status).toBe(201);
    workflowId = wf.body.data.id as string;
    ({ executionId, nodeId } = await insertRunningExecution(db, workflowId));

    const bookId = await createBook(api, 'sop-msg');
    await insertApprovedVersion(db, {
      bookId,
      approvedBy: userId,
      compiled: { tools: TOOLS, ontology: { classes: [] } },
    });
    const version = await db.query<{ id: string }>(
      `SELECT id FROM procedure_book_version WHERE procedure_book_id = $1`,
      [bookId],
    );
    bookVersionId = version.rows[0].id;

    ({ executor, ops } = buildSopToolExecutor(ds));
  }, 60_000);

  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
  });

  afterAll(async () => {
    ops?.close();
    restoreEnv();
    await ds.destroy();
    await db.end();
  });

  async function saveIntegration(
    serviceType: string,
    authType: string,
    credentials: Record<string, unknown>,
  ): Promise<string> {
    const repo = ds.getRepository(Integration);
    const saved = await repo.save(
      repo.create({
        workspaceId,
        serviceType,
        name: uniqueName(`sop-${serviceType}`),
        authType,
        credentials,
        scope: 'organization',
        status: 'connected',
        createdBy: userId,
      }),
    );
    return saved.id;
  }

  /** 가짜 SMTP 서버를 띄우고 그 서버로 보내는 이메일 통합을 저장한다. */
  async function mailServer(
    script?: FakeSmtpScript,
  ): Promise<{ smtp: FakeSmtpServer; integrationId: string }> {
    const smtp = await startFakeSmtpServer(script);
    closers.push(() => smtp.close());
    const integrationId = await saveIntegration(
      'email',
      'smtp',
      fakeSmtpCredentials(smtp),
    );
    return { smtp, integrationId };
  }

  /** 가짜 HTTP 서버를 띄우고 그 서버로 보내는 웹훅 통합을 저장한다. */
  async function hookServer(
    respond?: Parameters<typeof startFakeWebhookServer>[0],
  ): Promise<{ hook: FakeWebhookServer; integrationId: string }> {
    const hook = await startFakeWebhookServer(respond);
    closers.push(() => hook.close());
    const integrationId = await saveIntegration('webhook', 'webhook_outbound', {
      url: `${hook.origin}/hook`,
      method: 'POST',
      signing_secret: SIGNING_SECRET,
      signature_header: 'X-Shop-Signature',
    });
    return { hook, integrationId };
  }

  async function baseCall(
    pendingActionId: string,
    overrides: Partial<SopToolCall>,
  ): Promise<SopToolCall> {
    return {
      workspaceId,
      bookVersionId,
      contractId: 'notify.customer',
      args: {},
      principal: null,
      connections: {},
      workflows: {},
      knowledgeBase: null,
      dryRun: false,
      signal: new AbortController().signal,
      nodeExecutionId: await insertNodeExecution(db, executionId, nodeId),
      executionId,
      recursionDepth: 0,
      workflowId,
      nodeId: SOP_NODE_ID,
      actionKey: sopActionKey(executionId, pendingActionId),
      ...overrides,
    };
  }

  const mailCall = (
    integrationId: string,
    pendingActionId: string,
    {
      origin = { source: 'api', readFromResponse: true },
      ...overrides
    }: Partial<SopToolCall> & { origin?: Omit<SopToolArg, 'value'> } = {},
  ) =>
    baseCall(pendingActionId, {
      args: {
        email: { value: CUSTOMER, ...origin },
        text: { value: BODY_TEXT, source: 'llm-composed' },
      },
      connections: { email: { integrationId, fromExpression: false } },
      ...overrides,
    });

  const hookCall = (
    integrationId: string,
    pendingActionId: string,
    overrides: Partial<SopToolCall> = {},
  ) =>
    baseCall(pendingActionId, {
      contractId: 'tickets.notify',
      args: { ticketId: { value: 'T-1', source: 'api' } },
      connections: { webhook: { integrationId, fromExpression: false } },
      ...overrides,
    });

  /** 이 통합으로 부른 호출의 기록. 시험마다 통합을 새로 만들어서 다른 시험의 기록이 섞이지 않는다. */
  async function ledgerRows(integrationId: string) {
    const rows = await db.query<{ state: string; output: unknown }>(
      `SELECT state, output FROM sop_tool_call WHERE integration_id = $1`,
      [integrationId],
    );
    return rows.rows;
  }

  async function usageRows(integrationId: string) {
    const rows = await db.query<{ status: string; api_method: string }>(
      `SELECT * FROM integration_usage_log WHERE integration_id = $1`,
      [integrationId],
    );
    return rows.rows;
  }

  /** 연속 전송 실패 횟수를 0 이 아닌 값으로 둔다. 전송이 이 값을 올리는지와 되돌리는지를 함께 본다. */
  async function seedFailureCount(integrationId: string): Promise<void> {
    await ds
      .getRepository(Integration)
      .update({ id: integrationId }, { consecutiveNetworkFailures: 2 });
  }

  /** 전송 실패가 통합 행에 남긴 것. `lastError` 는 암호화한 칸이라 엔티티로 읽는다. */
  async function integrationHealth(integrationId: string) {
    const row = await ds
      .getRepository(Integration)
      .findOneByOrFail({ id: integrationId });
    return {
      status: row.status,
      statusReason: row.statusReason,
      consecutiveNetworkFailures: row.consecutiveNetworkFailures,
      lastErrorCode: row.lastError?.code,
    };
  }

  function codeOf(result: SopToolResult): string {
    return result.ok ? 'ok' : result.code;
  }

  describe('email', () => {
    it('sends one mail per action key and replays the recorded output', async () => {
      const { smtp, integrationId } = await mailServer();
      const messageId = `<${idempotencyKeyOf(sopActionKey(executionId, 'm-replay'))}@sop.clemvion>`;

      const first = await executor.call(
        await mailCall(integrationId, 'm-replay'),
      );
      const second = await executor.call(
        await mailCall(integrationId, 'm-replay'),
      );

      expect(first).toMatchObject({
        ok: true,
        output: { mailId: messageId },
        replayed: false,
      });
      expect(second).toMatchObject({
        ok: true,
        output: { mailId: messageId },
        replayed: true,
        calls: [],
      });
      expect(smtp.messages()).toHaveLength(1);
      expect(smtp.messages()[0]).toContain(BODY_TEXT);
      expect(smtp.commands()).toContain(`RCPT TO:<${CUSTOMER}>`);
      // 저장할 때 암호화한 비밀번호를 풀어 로그인했다.
      const credentials = fakeSmtpCredentials(smtp);
      const login = `\0${String(credentials.username)}\0${String(credentials.password)}`;
      expect(smtp.commands()).toContain(
        `AUTH PLAIN ${Buffer.from(login).toString('base64')}`,
      );
      expect(await ledgerRows(integrationId)).toEqual([
        { state: 'succeeded', output: { mailId: messageId } },
      ]);
    });

    it('lets only one of two concurrent calls with the same action key send', async () => {
      const { smtp, integrationId } = await mailServer();
      const results = await Promise.all(
        [1, 2].map(async () =>
          executor.call(await mailCall(integrationId, 'm-race')),
        ),
      );
      expect(smtp.messages()).toHaveLength(1);
      expect(
        results.filter((result) => result.ok && !result.replayed),
      ).toHaveLength(1);
    });

    it('keeps a timed-out mail as unknown and does not send it again', async () => {
      const controller = new AbortController();
      const { smtp, integrationId } = await mailServer({
        onMessage: () => {
          setImmediate(() =>
            controller.abort(new DOMException('deadline', 'TimeoutError')),
          );
          return 'silent';
        },
      });

      const first = await executor.call(
        await mailCall(integrationId, 'm-timeout', {
          signal: controller.signal,
        }),
      );
      const again = await executor.call(
        await mailCall(integrationId, 'm-timeout'),
      );

      expect(codeOf(first)).toBe('SOP_TOOL_UNKNOWN_OUTCOME');
      expect(codeOf(again)).toBe('SOP_TOOL_ALREADY_STARTED');
      expect(smtp.messages()).toHaveLength(1);
      expect(smtp.connections()).toBe(1);
      expect(await ledgerRows(integrationId)).toEqual([
        { state: 'unknown', output: null },
      ]);
    });

    it.each<[string, Omit<SopToolArg, 'value'>]>([
      ['the customer typed', { source: 'user' }],
      ['the customer typed and a lookup confirmed', { source: 'api' }],
    ])('refuses an address %s without connecting', async (_label, origin) => {
      const { smtp, integrationId } = await mailServer();
      const result = await executor.call(
        await mailCall(integrationId, 'm-typed', { origin }),
      );
      expect(codeOf(result)).toBe('SOP_TOOL_INVALID_INPUT');
      expect(smtp.connections()).toBe(0);
      expect(await ledgerRows(integrationId)).toEqual([]);
    });

    it('sends nothing on a dry run', async () => {
      const { smtp, integrationId } = await mailServer();
      const result = await executor.call(
        await mailCall(integrationId, 'm-dry', { dryRun: true }),
      );
      expect(result).toMatchObject({
        ok: true,
        dryRun: true,
        calls: [{ operation: 'send', outcome: 'mocked' }],
      });
      expect(smtp.connections()).toBe(0);
      expect(await ledgerRows(integrationId)).toEqual([]);
    });

    it('does not connect to a private mail host while the guard is on', async () => {
      const { smtp, integrationId } = await mailServer();
      const call = await mailCall(integrationId, 'm-private');
      const result = await withEnv({ [PRIVATE_HOST_FLAG]: undefined }, () =>
        executor.call(call),
      );
      expect(codeOf(result)).toBe('SOP_TOOL_AUTH_FAILED');
      expect(smtp.connections()).toBe(0);
    });

    it('keeps the integration status and failure count when the login is refused', async () => {
      const { smtp, integrationId } = await mailServer({
        onCommand: (line) =>
          line.startsWith('AUTH') ? { say: '535 bad credentials' } : undefined,
      });
      await seedFailureCount(integrationId);
      const result = await executor.call(
        await mailCall(integrationId, 'm-refused'),
      );
      expect(result.ok).toBe(false);
      expect(smtp.messages()).toEqual([]);
      expect(await integrationHealth(integrationId)).toEqual({
        status: 'connected',
        statusReason: null,
        consecutiveNetworkFailures: 2,
        lastErrorCode: 'EMAIL_SEND_FAILED',
      });
    });

    it('logs one usage row without the recipient or the body', async () => {
      const { integrationId } = await mailServer();
      await executor.call(await mailCall(integrationId, 'm-usage'));
      const rows = await usageRows(integrationId);
      expect(rows).toMatchObject([{ status: 'success', api_method: 'SEND' }]);
      expect(JSON.stringify(rows)).not.toContain(BODY_TEXT);
      expect(JSON.stringify(rows)).not.toContain(CUSTOMER);
    });
  });

  describe('webhook', () => {
    it('tests a stored webhook with one HEAD request before anything is sent', async () => {
      const { hook, integrationId } = await hookServer((res, request) => {
        res.writeHead(request.method === 'HEAD' ? 405 : 200).end();
      });
      const saved = await ds
        .getRepository(Integration)
        .findOneByOrFail({ id: integrationId });

      const tested = await testWebhookConnection(
        saved.authType,
        saved.credentials,
      );
      const sent = await executor.call(await hookCall(integrationId, 'c-test'));

      expect(tested).toMatchObject({ success: true, statusCode: 405 });
      expect(sent).toMatchObject({ ok: true });
      const [head, post] = hook.requests();
      expect(hook.requests()).toHaveLength(2);
      expect(head).toMatchObject({ method: 'HEAD', url: '/hook', rawBody: '' });
      expect(head.headers).not.toHaveProperty('x-shop-signature');
      expect(post).toMatchObject({ method: 'POST', url: '/hook' });
    });

    it('sends one signed request per action key', async () => {
      const { hook, integrationId } = await hookServer();

      const first = await executor.call(
        await hookCall(integrationId, 'h-replay'),
      );
      const second = await executor.call(
        await hookCall(integrationId, 'h-replay'),
      );

      expect(first).toMatchObject({ ok: true, output: {}, replayed: false });
      expect(second).toMatchObject({ ok: true, output: {}, replayed: true });
      expect(hook.requests()).toHaveLength(1);
      const [request] = hook.requests();
      expect(request).toMatchObject({ method: 'POST', url: '/hook' });
      expect(JSON.parse(request.rawBody)).toEqual({
        ticket: 'T-1',
        channel: 'sop',
      });
      expect(request.headers['idempotency-key']).toBe(
        idempotencyKeyOf(sopActionKey(executionId, 'h-replay')),
      );
      expect(
        verifySignatureHeader(
          request.headers['x-shop-signature'] as string,
          request.rawBody,
          SIGNING_SECRET,
        ).valid,
      ).toBe(true);
      const usage = await usageRows(integrationId);
      expect(usage).toMatchObject([{ status: 'success', api_method: 'POST' }]);
      expect(JSON.stringify(usage)).not.toContain(SIGNING_SECRET);
    });

    it('keeps a timed-out request as unknown and does not send it again', async () => {
      const controller = new AbortController();
      const { hook, integrationId } = await hookServer(() =>
        controller.abort(new DOMException('deadline', 'TimeoutError')),
      );

      const first = await executor.call(
        await hookCall(integrationId, 'h-timeout', {
          signal: controller.signal,
        }),
      );
      const again = await executor.call(
        await hookCall(integrationId, 'h-timeout'),
      );

      expect(codeOf(first)).toBe('SOP_TOOL_UNKNOWN_OUTCOME');
      expect(codeOf(again)).toBe('SOP_TOOL_ALREADY_STARTED');
      expect(hook.requests()).toHaveLength(1);
      expect(await ledgerRows(integrationId)).toEqual([
        { state: 'unknown', output: null },
      ]);
    });

    it('does not follow a redirect', async () => {
      const { hook, integrationId } = await hookServer((res, request) => {
        res.writeHead(302, {
          location: `http://${request.headers.host}/moved`,
        });
        res.end();
      });
      const result = await executor.call(
        await hookCall(integrationId, 'h-redirect'),
      );
      expect(codeOf(result)).toBe('SOP_TOOL_UNKNOWN_OUTCOME');
      expect(hook.requests().map((request) => request.url)).toEqual(['/hook']);
    });

    it.each([
      [
        'is refused with 401',
        'HTTP_401',
        (res: ServerResponse) => {
          res.writeHead(401);
          res.end();
        },
      ],
      [
        'breaks off without a response',
        'HTTP_TRANSPORT_FAILED',
        (res: ServerResponse) => {
          res.destroy();
        },
      ],
    ])(
      'keeps the integration status and failure count when the request %s',
      async (_label, lastErrorCode, respond) => {
        const { hook, integrationId } = await hookServer(respond);
        await seedFailureCount(integrationId);
        const result = await executor.call(
          await hookCall(integrationId, `h-${lastErrorCode}`),
        );
        expect(result.ok).toBe(false);
        expect(hook.requests()).toHaveLength(1);
        expect(await integrationHealth(integrationId)).toEqual({
          status: 'connected',
          statusReason: null,
          consecutiveNetworkFailures: 2,
          lastErrorCode,
        });
      },
    );

    it('does not call a private host while the guard is on', async () => {
      const { hook, integrationId } = await hookServer();
      const call = await hookCall(integrationId, 'h-private');
      const result = await withEnv({ [PRIVATE_HOST_FLAG]: undefined }, () =>
        executor.call(call),
      );
      expect(codeOf(result)).toBe('SOP_TOOL_AUTH_FAILED');
      expect(hook.requests()).toEqual([]);
    });
  });
});
