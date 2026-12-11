import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from '@jest/globals';
import { randomUUID } from 'crypto';
import { createServer, type IncomingMessage, type Server } from 'http';
import type { AddressInfo } from 'net';
import { Client } from 'pg';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { ROOT_ENTITIES } from '../src/database/root-entities';
import { Integration } from '../src/modules/integrations/entities/integration.entity';
import { IntegrationUsageLog } from '../src/modules/integrations/entities/integration-usage-log.entity';
import { IntegrationsService } from '../src/modules/integrations/integrations.service';
import { Node } from '../src/modules/nodes/entities/node.entity';
import { ProcedureBookVersion } from '../src/modules/sop/procedure-books/entities/procedure-book-version.entity';
import { SopToolLedgerEntry } from '../src/modules/sop/tool/sop-tool-call.entity';
import { SopToolContracts } from '../src/modules/sop/tool/sop-tool-contracts';
import { SopToolExecutor } from '../src/modules/sop/tool/sop-tool-executor';
import { idempotencyKeyOf } from '../src/modules/sop/tool/sop-tool-keys';
import { SopToolLedger } from '../src/modules/sop/tool/sop-tool-ledger';
import { SOP_TOOL_TARGET_LOCK_MS_DEFAULT } from '../src/modules/sop/tool/sop-tool.config';
import type {
  SopToolCall,
  SopToolResult,
} from '../src/modules/sop/tool/sop-tool.types';
import { IntegrationOps } from '../src/nodes/integration/_ops/integration-ops';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * SOP 도구 실행기 0 · 1단계를 실제 Postgres · 실제 실행 층 · 가짜 HTTP 쇼핑몰 서버로 확인한다(NERV Task CLE-T-M8YBBM ·
 * CLE-T-TZSGP3 · CLE-T-VXAXDN, 스펙 CLE-SOP-TOOL · CLE-SOP-TOOL-STEPS · CLE-SOP-TOOL-CALL · CLE-SOP-TOOL-OWNER).
 *
 * 단위 스펙은 저장소 · 실행 층을 mock 으로 바꾼다. 그래서 다음은 여기서만 본다.
 *
 * - 승인 버전 읽기가 워크스페이스를 실제 조인으로 가르는지.
 * - 호출 기록의 유일 제약이 같은 실행 키의 동시 호출에서 요청을 한 번만 보내게 하는지.
 * - 대상 잠금이 실제 트랜잭션 · advisory lock · DB 시계로 다른 실행 키의 겹친 쓰기를 막는지.
 * - dry-run 에서 실행 층이 HTTP 메서드로 실제로 보낼 호출을 고르는지.
 * - 실행 층이 실제 `fetch` 로 `base_url` 에 상대 경로를 잇고 자격 증명을 붙이며 활동 로그를 남기는지.
 *
 * 가짜 쇼핑몰 서버는 이 러너 프로세스의 loopback 에 띄운다. 사설 주소라 SSRF 가드를 이 프로세스에서만 끈다.
 * 통합 행도 이 프로세스가 넣고 읽는다(자격 증명 암호화 키가 서버와 달라도 같은 프로세스 안에서는 맞는다).
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

interface Hit {
  method: string;
  url: string;
  authorization: string | undefined;
  idempotencyKey: string | undefined;
  body: string;
}

/**
 * 가짜 쇼핑몰. 주문 조회에 `member` 쿼리가 있으면 회원으로 걸러 남의 주문을 없는 주문과 같은 404 로 답한다.
 * 쿼리가 없으면 서버 자격 증명만 보는 API 처럼 누구의 주문이든 돌려준다. 그때 소유자는 실행기가 확인한다.
 */
function startShop(): Promise<{ server: Server; hits: Hit[]; origin: string }> {
  const hits: Hit[] = [];
  // `ONCE-409` 는 처음 한 번만 409 로 거절하고 그 뒤로는 늦게 받는다.
  let once409Seen = false;
  const orders: Record<string, { member: string; status: string }> = {
    'A-1': { member: 'member-1', status: 'paid' },
    'A/100': { member: 'member-1', status: 'shipped' },
    'B-1': { member: 'member-2', status: 'paid' },
  };
  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve) => {
      let data = '';
      req.on('data', (chunk: Buffer) => (data += chunk.toString()));
      req.on('end', () => resolve(data));
    });
  const server = createServer((req, res) => {
    void (async () => {
      const body = await readBody(req);
      hits.push({
        method: req.method ?? '',
        url: req.url ?? '',
        authorization: req.headers.authorization,
        idempotencyKey: req.headers['idempotency-key'] as string | undefined,
        body,
      });
      const url = new URL(req.url ?? '/', 'http://shop.local');
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      if (req.method === 'GET' && url.pathname === '/orders') {
        send(200, {
          orders: Object.entries(orders).map(([id, o]) => ({
            id,
            member: o.member,
            status: o.status,
          })),
        });
        return;
      }
      const lookup = /^\/orders\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'GET' && lookup) {
        const id = decodeURIComponent(lookup[1]);
        const order = orders[id];
        const member = url.searchParams.get('member');
        if (!order || (member !== null && order.member !== member)) {
          send(404, { error: 'order not found' });
          return;
        }
        send(200, {
          order: {
            id,
            status: order.status,
            member: order.member,
            card: '4111-xxxx',
          },
        });
        return;
      }
      const returns = /^\/orders\/([^/]+)\/returns$/.exec(url.pathname);
      if (req.method === 'POST' && returns) {
        const id = decodeURIComponent(returns[1]);
        if (id === 'FAIL-5XX') {
          send(502, { error: 'upstream' });
          return;
        }
        if (id === 'FAIL-409') {
          send(409, { error: 'conflict' });
          return;
        }
        if (id === 'ONCE-409' && !once409Seen) {
          once409Seen = true;
          send(409, { error: 'conflict' });
          return;
        }
        if (id === 'SLOW' || id === 'ONCE-409') {
          await new Promise((r) => setTimeout(r, 300));
        }
        send(201, { id: `R-${id}`, internal: 'not copied' });
        return;
      }
      send(404, { error: 'no route' });
    })();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, hits, origin: `http://127.0.0.1:${port}` });
    });
  });
}

const TOOLS = [
  {
    id: 'order_lookup',
    type: 'read',
    access: 'public',
    requiredRoles: ['customer'],
    input: { orderId: { kind: 'string' } },
    output: { status: { kind: 'enum', values: ['paid', 'shipped'] } },
    returns: 'data',
    binding: {
      service: 'http',
      method: 'GET',
      path: '/orders/{id}',
      params: {
        path: { id: '$input.orderId' },
        query: { member: '$principal.userId' },
      },
      output: { status: 'order.status' },
    },
  },
  // 읽기 계약을 쓰기 메서드에 묶은 계약. 승인 검증(`binding-side-effect`)이 막는 묶음이지만 dry-run 판정은 실행 층이
  // 메서드로 한다는 것을 보려고 둔다.
  {
    id: 'order_search',
    type: 'read',
    access: 'public',
    requiredRoles: [],
    input: { orderId: { kind: 'string' } },
    output: { status: { kind: 'string' } },
    returns: 'data',
    binding: {
      service: 'http',
      method: 'POST',
      path: '/orders/search',
      params: { body: { id: '$input.orderId' } },
      output: { status: 'status' },
    },
  },
  {
    id: 'return_request',
    type: 'create',
    access: 'public',
    requiredRoles: [],
    input: { orderId: { kind: 'string' }, reason: { kind: 'string' } },
    output: { returnId: { kind: 'string' } },
    returns: 'data',
    binding: {
      service: 'http',
      method: 'POST',
      path: '/orders/{id}/returns',
      params: {
        path: { id: '$input.orderId' },
        body: { reason: '$input.reason', channel: 'sop' },
      },
      output: { returnId: 'id' },
    },
  },
  // 아래 셋은 회원으로 거르지 않는 API 다. 스펙 CLE-SOP-TOOL 「0단계 완료 확인」의 orders.get · orders.createReturn 과
  // 같은 모양이고 목록 계약을 하나 더한다.
  {
    id: 'orders.get',
    type: 'read',
    access: 'owner',
    owner: { class: 'order', via: 'orderId' },
    requiredRoles: [],
    input: { orderId: { kind: 'string' } },
    output: { status: { kind: 'string' } },
    returns: 'data',
    binding: {
      service: 'http',
      method: 'GET',
      path: '/orders/{id}',
      params: { path: { id: '$input.orderId' } },
      output: { status: 'order.status' },
      owner: { path: 'order.member' },
    },
  },
  {
    id: 'orders.createReturn',
    type: 'create',
    access: 'owner',
    owner: { class: 'order', via: 'orderId' },
    requiredRoles: [],
    input: { orderId: { kind: 'string' }, reason: { kind: 'string' } },
    output: { returnId: { kind: 'string' } },
    returns: 'data',
    binding: {
      service: 'http',
      method: 'POST',
      path: '/orders/{id}/returns',
      params: {
        path: { id: '$input.orderId' },
        body: { reason: '$input.reason' },
      },
      output: { returnId: 'id' },
      owner: { check: 'orders.get', params: { orderId: '$input.orderId' } },
    },
  },
  {
    id: 'orders.list',
    type: 'read',
    access: 'owner',
    requiredRoles: [],
    input: {},
    output: {},
    rows: { orderId: { kind: 'string' }, status: { kind: 'string' } },
    returns: 'data',
    binding: {
      service: 'http',
      method: 'GET',
      path: '/orders',
      output: {},
      rows: { path: 'orders', fields: { orderId: 'id', status: 'status' } },
      owner: { path: 'member' },
    },
  },
];

describe('SOP tool executor — stage 0 (e2e)', () => {
  let db: Client;
  let ds: DataSource;
  let shop: { server: Server; hits: Hit[]; origin: string };
  let executor: SopToolExecutor;
  let workspaceId: string;
  let otherWorkspaceVersionId: string;
  let bookVersionId: string;
  let integrationId: string;
  let workflowId: string;
  let executionId: string;
  let nodeId: string;
  let sharedNodeExecutionId: string;
  const previousAllow = process.env.ALLOW_PRIVATE_HOST_TARGETS;

  async function insertBookVersion(
    wsId: string,
    userId: string,
  ): Promise<string> {
    const book = await db.query<{ id: string }>(
      `INSERT INTO procedure_book (workspace_id, name, draft, created_by, updated_by)
       VALUES ($1, $2, '{}'::jsonb, $3, $3) RETURNING id`,
      [wsId, uniqueName('sop-book').slice(0, 90), userId],
    );
    const version = await db.query<{ id: string }>(
      `INSERT INTO procedure_book_version
         (procedure_book_id, version, definition, compiled, embedding_config_id, embedding_model,
          concept_embeddings, procedure_embeddings, guide_embeddings, source_revision, approved_by)
       VALUES ($1, 1, '{}'::jsonb, $2::jsonb, $3, 'e2e-embedding', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 1, $4)
       RETURNING id`,
      [
        book.rows[0].id,
        JSON.stringify({
          tools: TOOLS,
          ontology: { classes: [{ id: 'order', identifier: 'orderId' }] },
        }),
        randomUUID(),
        userId,
      ],
    );
    return version.rows[0].id;
  }

  beforeAll(async () => {
    process.env.ALLOW_PRIVATE_HOST_TARGETS = 'true';
    shop = await startShop();
    db = createDbClient();
    await db.connect();
    ds = new DataSource({
      type: 'postgres',
      host: process.env.DB_HOST ?? 'postgres',
      port: Number(process.env.DB_PORT ?? '5432'),
      username: process.env.DB_USERNAME ?? 'clemvion',
      password: process.env.DB_PASSWORD ?? 'clemvion-e2e',
      database: process.env.DB_DATABASE ?? 'clemvion_e2e',
      entities: [...ROOT_ENTITIES],
      synchronize: false,
    });
    await ds.initialize();

    const owner = await registerAndLogin(BASE_URL, uniqueEmail('sop-tool'), db);
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOPTOOL'),
    );
    const otherWorkspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOPTOOL-OTHER'),
    );
    const wf = await request(BASE_URL)
      .post('/api/workflows')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: uniqueName('sop-tool-wf') });
    expect(wf.status).toBe(201);
    workflowId = wf.body.data.id as string;
    executionId = randomUUID();
    await db.query(
      `INSERT INTO execution (id, workflow_id, status, started_at) VALUES ($1, $2, 'running', NOW())`,
      [executionId, workflowId],
    );
    // 활동 로그의 node_execution_id 는 FK 다. 실제 SOP 노드처럼 노드와 노드 실행 행을 둔다.
    const node = await db.query<{ id: string }>(
      `INSERT INTO node (id, workflow_id, type, category, label, config, position_x, position_y, created_at, updated_at)
       VALUES ($1, $2, 'manual_trigger', 'trigger', 'sop', '{}'::jsonb, 0, 0, NOW(), NOW()) RETURNING id`,
      [randomUUID(), workflowId],
    );
    nodeId = node.rows[0].id;
    sharedNodeExecutionId = await newNodeExecution();

    bookVersionId = await insertBookVersion(workspaceId, owner.userId);
    otherWorkspaceVersionId = await insertBookVersion(
      otherWorkspaceId,
      owner.userId,
    );

    const integrationRepo = ds.getRepository(Integration);
    const saved = await integrationRepo.save(
      integrationRepo.create({
        workspaceId,
        serviceType: 'http',
        name: uniqueName('sop-shop'),
        authType: 'bearer_token',
        credentials: { base_url: shop.origin, token: 'shop-token' },
        scope: 'organization',
        status: 'connected',
        createdBy: owner.userId,
      }),
    );
    integrationId = saved.id;

    const stub = {} as never;
    const integrationsService = new IntegrationsService(
      integrationRepo,
      ds.getRepository(IntegrationUsageLog),
      ds.getRepository(Node),
      stub,
      stub,
      stub,
      stub,
      stub,
      ds,
      stub,
    );
    executor = new SopToolExecutor(
      new SopToolContracts(ds.getRepository(ProcedureBookVersion)),
      new IntegrationOps({ integrationsService }),
      integrationsService,
      new SopToolLedger(
        ds.getRepository(SopToolLedgerEntry),
        SOP_TOOL_TARGET_LOCK_MS_DEFAULT,
      ),
      // 이 스펙은 안내 문서 검색을 부르지 않는다. 검색은 sop-guide-search.e2e-spec.ts 가 본다.
      {} as never,
    );
  }, 60_000);

  afterAll(async () => {
    if (previousAllow === undefined) {
      delete process.env.ALLOW_PRIVATE_HOST_TARGETS;
    } else {
      process.env.ALLOW_PRIVATE_HOST_TARGETS = previousAllow;
    }
    await new Promise((r) => shop.server.close(r));
    await ds.destroy();
    await db.end();
  });

  beforeEach(() => {
    shop.hits.length = 0;
  });

  async function newNodeExecution(): Promise<string> {
    const row = await db.query<{ id: string }>(
      `INSERT INTO node_execution (id, execution_id, node_id, status, started_at)
       VALUES ($1, $2, $3, 'running', NOW()) RETURNING id`,
      [randomUUID(), executionId, nodeId],
    );
    return row.rows[0].id;
  }

  function call(overrides: Partial<SopToolCall> = {}): SopToolCall {
    return {
      workspaceId,
      bookVersionId,
      contractId: 'order_lookup',
      args: { orderId: { value: 'A-1', source: 'user' } },
      principal: { userId: 'member-1', source: null },
      connections: { http: { integrationId, fromExpression: false } },
      dryRun: false,
      signal: new AbortController().signal,
      nodeExecutionId: sharedNodeExecutionId,
      workflowId,
      nodeId: 'sop-node',
      ...overrides,
    };
  }

  function returnCall(
    orderId: string,
    pendingActionId: string,
    overrides: Partial<SopToolCall> = {},
  ): SopToolCall {
    return call({
      contractId: 'return_request',
      args: {
        orderId: { value: orderId, source: 'user' },
        reason: { value: 'broken', source: 'user-classified' },
      },
      actionKey: {
        executionId,
        nodeId: 'sop-node',
        caseId: 'case-1',
        pendingActionId,
      },
      ...overrides,
    });
  }

  async function ledgerRows(pendingActionId: string) {
    const rows = await db.query<{ state: string; output: unknown }>(
      `SELECT state, output FROM sop_tool_call WHERE workspace_id = $1 AND action_key = $2`,
      [
        workspaceId,
        JSON.stringify([executionId, 'sop-node', 'case-1', pendingActionId]),
      ],
    );
    return rows.rows;
  }

  function failure(result: SopToolResult) {
    if (result.ok)
      throw new Error(`expected failure, got ${JSON.stringify(result)}`);
    return result;
  }

  it('reads an order once through the exec layer, keeps only contract fields and logs one usage row', async () => {
    const c = call({ nodeExecutionId: await newNodeExecution() });
    const result = await executor.call(c);
    expect(result).toMatchObject({
      ok: true,
      output: { status: 'paid' },
      replayed: false,
      effect: 'read',
      calls: [
        {
          purpose: 'main',
          operation: 'GET /orders/{id}',
          outcome: 'response',
          status: 200,
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('4111');
    expect(shop.hits).toHaveLength(1);
    expect(shop.hits[0]).toMatchObject({
      method: 'GET',
      url: '/orders/A-1?member=member-1',
      authorization: 'Bearer shop-token',
      idempotencyKey: undefined,
    });
    const logs = await db.query<{ status: string; api_method: string }>(
      `SELECT status, api_method FROM integration_usage_log WHERE node_execution_id = $1`,
      [c.nodeExecutionId],
    );
    expect(logs.rows).toEqual([{ status: 'success', api_method: 'GET' }]);
  });

  it("answers another member's order like a missing one", async () => {
    const other = failure(
      await executor.call(
        call({ args: { orderId: { value: 'B-1', source: 'user' } } }),
      ),
    );
    const missing = failure(
      await executor.call(
        call({ args: { orderId: { value: 'Z-9', source: 'user' } } }),
      ),
    );
    for (const r of [other, missing]) {
      expect(r).toMatchObject({
        errorClass: 'not_found',
        code: 'SOP_TOOL_NOT_FOUND',
      });
      expect(r).not.toHaveProperty('sourceCode');
    }
    expect(other.message).toBe(missing.message);
  });

  it('encodes a slash in a path value as one segment', async () => {
    const result = await executor.call(
      call({ args: { orderId: { value: 'A/100', source: 'user' } } }),
    );
    expect(result).toMatchObject({ ok: true, output: { status: 'shipped' } });
    expect(shop.hits[0].url).toBe('/orders/A%2F100?member=member-1');
  });

  it('refuses a .. path value without sending', async () => {
    const result = failure(
      await executor.call(
        call({ args: { orderId: { value: '..', source: 'user' } } }),
      ),
    );
    expect(result.code).toBe('SOP_TOOL_INVALID_INPUT');
    expect(shop.hits).toHaveLength(0);
  });

  it('answers not_found without principal and sends nothing', async () => {
    const result = failure(await executor.call(call({ principal: null })));
    expect(result).toMatchObject({
      code: 'SOP_TOOL_NOT_FOUND',
      owner: { result: 'no_principal' },
      calls: [],
    });
    expect(shop.hits).toHaveLength(0);
  });

  it('refuses input from a non-reference source without sending', async () => {
    const result = failure(
      await executor.call(
        call({ args: { orderId: { value: 'A-1', source: 'llm-composed' } } }),
      ),
    );
    expect(result.errorClass).toBe('invalid_input');
    expect(shop.hits).toHaveLength(0);
  });

  it('does not read a version of another workspace', async () => {
    const result = failure(
      await executor.call(call({ bookVersionId: otherWorkspaceVersionId })),
    );
    expect(result.code).toBe('SOP_TOOL_CONTRACT_NOT_FOUND');
    expect(shop.hits).toHaveLength(0);
  });

  describe('ownership (REQ-SOPTOOL-029 ~ 032 · 034)', () => {
    it("reads the caller's own order once and checks the owner in the response", async () => {
      const c = call({
        contractId: 'orders.get',
        nodeExecutionId: await newNodeExecution(),
      });
      const result = await executor.call(c);
      expect(result).toMatchObject({
        ok: true,
        output: { status: 'paid' },
        owner: { required: true, method: 'path', result: 'matched' },
        calls: [{ purpose: 'main', outcome: 'response', status: 200 }],
      });
      expect(JSON.stringify(result)).not.toContain('member-1');
      expect(shop.hits.map((h) => `${h.method} ${h.url}`)).toEqual([
        'GET /orders/A-1',
      ]);
      const logs = await db.query<{ status: string }>(
        `SELECT status FROM integration_usage_log WHERE node_execution_id = $1`,
        [c.nodeExecutionId],
      );
      expect(logs.rows).toEqual([{ status: 'success' }]);
    });

    it("answers another member's order exactly like a missing one", async () => {
      const other = failure(
        await executor.call(
          call({
            contractId: 'orders.get',
            args: { orderId: { value: 'B-1', source: 'user' } },
          }),
        ),
      );
      const missing = failure(
        await executor.call(
          call({
            contractId: 'orders.get',
            args: { orderId: { value: 'Z-9', source: 'user' } },
          }),
        ),
      );
      expect(other).toMatchObject({
        errorClass: 'not_found',
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { result: 'mismatched' },
      });
      expect(other).not.toHaveProperty('output');
      for (const r of [other, missing]) {
        expect(r).not.toHaveProperty('sourceCode');
        expect(r).not.toHaveProperty('retryAfterMs');
      }
      expect([missing.errorClass, missing.code, missing.message]).toEqual([
        other.errorClass,
        other.code,
        other.message,
      ]);
      // 남의 주문 응답(카드 번호 포함)은 버려서 결과 어디에도 없다.
      expect(JSON.stringify(other)).not.toContain('4111');
    });

    it("drops other members' rows from a list and counts them", async () => {
      const result = await executor.call(
        call({ contractId: 'orders.list', args: {} }),
      );
      expect(result).toMatchObject({
        ok: true,
        output: {
          rows: [
            { orderId: 'A-1', status: 'paid' },
            { orderId: 'A/100', status: 'shipped' },
          ],
        },
        droppedRows: 1,
        owner: { required: true, method: 'path', result: 'mismatched' },
      });
      expect(JSON.stringify(result)).not.toContain('B-1');
    });

    it("checks the owner before a write and sends nothing for another member's order", async () => {
      const result = failure(
        await executor.call(
          call({
            contractId: 'orders.createReturn',
            args: {
              orderId: { value: 'B-1', source: 'user' },
              reason: { value: 'broken', source: 'user-classified' },
            },
            actionKey: {
              executionId,
              nodeId: 'sop-node',
              caseId: 'case-1',
              pendingActionId: 'p-owner-other',
            },
          }),
        ),
      );
      expect(result).toMatchObject({
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { required: true, method: 'check', result: 'mismatched' },
        calls: [{ purpose: 'owner_check', outcome: 'response', status: 200 }],
      });
      expect(shop.hits.map((h) => `${h.method} ${h.url}`)).toEqual([
        'GET /orders/B-1',
      ]);
      expect(await ledgerRows('p-owner-other')).toEqual([]);
    });

    it("sends the caller's own return once per action key after checking the owner each time", async () => {
      const ownReturn = () =>
        executor.call(
          call({
            contractId: 'orders.createReturn',
            args: {
              orderId: { value: 'A-1', source: 'user' },
              reason: { value: 'broken', source: 'user-classified' },
            },
            actionKey: {
              executionId,
              nodeId: 'sop-node',
              caseId: 'case-1',
              pendingActionId: 'p-owner-own',
            },
          }),
        );
      const first = await ownReturn();
      const second = await ownReturn();
      expect(first).toMatchObject({
        ok: true,
        output: { returnId: 'R-A-1' },
        replayed: false,
        owner: { method: 'check', result: 'matched' },
        calls: [
          { purpose: 'owner_check', operation: 'GET /orders/{id}' },
          { purpose: 'main', operation: 'POST /orders/{id}/returns' },
        ],
      });
      expect(second).toMatchObject({
        ok: true,
        output: { returnId: 'R-A-1' },
        replayed: true,
        calls: [{ purpose: 'owner_check' }],
      });
      expect(shop.hits.map((h) => `${h.method} ${h.url}`)).toEqual([
        'GET /orders/A-1',
        'POST /orders/A-1/returns',
        'GET /orders/A-1',
      ]);
      // 사전 조회는 읽기라서 Idempotency-Key 를 붙이지 않는다.
      expect(shop.hits[0].idempotencyKey).toBeUndefined();
      expect(await ledgerRows('p-owner-own')).toMatchObject([
        { state: 'succeeded' },
      ]);
    });

    it('answers not_found without principal before any request', async () => {
      const result = failure(
        await executor.call(
          call({
            contractId: 'orders.createReturn',
            principal: null,
            args: {
              orderId: { value: 'A-1', source: 'user' },
              reason: { value: 'broken', source: 'user-classified' },
            },
            actionKey: {
              executionId,
              nodeId: 'sop-node',
              caseId: 'case-1',
              pendingActionId: 'p-owner-anon',
            },
          }),
        ),
      );
      expect(result).toMatchObject({
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { result: 'no_principal' },
        calls: [],
      });
      expect(shop.hits).toHaveLength(0);
      expect(await ledgerRows('p-owner-anon')).toEqual([]);
    });
  });

  it('sends a write once per action key and replays the recorded output', async () => {
    const first = await executor.call(returnCall('A-1', 'p-replay'));
    const second = await executor.call(returnCall('A-1', 'p-replay'));
    expect(first).toMatchObject({
      ok: true,
      output: { returnId: 'R-A-1' },
      replayed: false,
    });
    expect(second).toMatchObject({
      ok: true,
      output: { returnId: 'R-A-1' },
      replayed: true,
      calls: [],
    });
    expect(shop.hits).toHaveLength(1);
    expect(shop.hits[0].idempotencyKey).toBe(
      idempotencyKeyOf({
        executionId,
        nodeId: 'sop-node',
        caseId: 'case-1',
        pendingActionId: 'p-replay',
      }),
    );
    expect(JSON.parse(shop.hits[0].body)).toEqual({
      reason: 'broken',
      channel: 'sop',
    });
    expect(await ledgerRows('p-replay')).toEqual([
      { state: 'succeeded', output: { returnId: 'R-A-1' } },
    ]);
  });

  it('lets only one of two concurrent calls with the same action key send', async () => {
    const results = await Promise.all([
      executor.call(returnCall('SLOW', 'p-race')),
      executor.call(returnCall('SLOW', 'p-race')),
    ]);
    expect(shop.hits).toHaveLength(1);
    const codes = results.map((r) => (r.ok ? 'ok' : r.code)).sort();
    expect(codes).toEqual(['SOP_TOOL_ALREADY_STARTED', 'ok']);
  });

  it('refuses an action key whose record is still started', async () => {
    await db.query(
      `INSERT INTO sop_tool_call
         (workspace_id, execution_id, action_key, contract_id, service, operation, integration_id, state)
       VALUES ($1, $2, $3, 'return_request', 'http', 'POST /orders/{id}/returns', $4, 'started')`,
      [
        workspaceId,
        executionId,
        JSON.stringify([executionId, 'sop-node', 'case-1', 'p-stuck']),
        integrationId,
      ],
    );
    const result = failure(await executor.call(returnCall('A-1', 'p-stuck')));
    expect(result).toMatchObject({
      errorClass: 'unknown_outcome',
      code: 'SOP_TOOL_ALREADY_STARTED',
    });
    expect(shop.hits).toHaveLength(0);
  });

  it('keeps a 5xx write as unknown and refuses to resend it', async () => {
    const first = failure(await executor.call(returnCall('FAIL-5XX', 'p-5xx')));
    expect(first.code).toBe('SOP_TOOL_UNKNOWN_OUTCOME');
    expect(await ledgerRows('p-5xx')).toEqual([
      { state: 'unknown', output: null },
    ]);
    const again = failure(await executor.call(returnCall('FAIL-5XX', 'p-5xx')));
    expect(again.code).toBe('SOP_TOOL_ALREADY_STARTED');
    expect(shop.hits).toHaveLength(1);
  });

  it('marks a rejected write not_executed and sends it again on the next call', async () => {
    const first = failure(await executor.call(returnCall('FAIL-409', 'p-409')));
    expect(first).toMatchObject({
      errorClass: 'rejected',
      sourceCode: 'HTTP_4XX',
    });
    expect(await ledgerRows('p-409')).toEqual([
      { state: 'not_executed', output: null },
    ]);
    await executor.call(returnCall('FAIL-409', 'p-409'));
    expect(shop.hits).toHaveLength(2);
  });

  it('lets only one of two concurrent calls restart a not_executed record', async () => {
    const first = failure(
      await executor.call(returnCall('ONCE-409', 'p-restart')),
    );
    expect(first.errorClass).toBe('rejected');
    const results = await Promise.all([
      executor.call(returnCall('ONCE-409', 'p-restart')),
      executor.call(returnCall('ONCE-409', 'p-restart')),
    ]);
    expect(shop.hits).toHaveLength(2);
    const codes = results.map((r) => (r.ok ? 'ok' : r.code)).sort();
    expect(codes).toEqual(['SOP_TOOL_ALREADY_STARTED', 'ok']);
    expect(await ledgerRows('p-restart')).toEqual([
      { state: 'succeeded', output: { returnId: 'R-ONCE-409' } },
    ]);
  });

  it('answers a dry-run write with the mock output without sending or recording', async () => {
    const result = await executor.call(
      returnCall('A-1', 'p-dry', { dryRun: true }),
    );
    expect(result).toMatchObject({
      ok: true,
      dryRun: true,
      output: { returnId: 'dry-run' },
      calls: [{ outcome: 'mocked' }],
    });
    expect(shop.hits).toHaveLength(0);
    expect(await ledgerRows('p-dry')).toEqual([]);
  });

  describe('dry-run judgment (CLE-SOP-TOOL-STEPS 4단계)', () => {
    it('sends a read contract bound to GET and marks it not mocked', async () => {
      const result = await executor.call(call({ dryRun: true }));
      expect(result).toMatchObject({
        ok: true,
        dryRun: false,
        output: { status: 'paid' },
        calls: [{ outcome: 'response', status: 200 }],
      });
      expect(shop.hits).toHaveLength(1);
      expect(shop.hits[0].method).toBe('GET');
    });

    it('answers a read contract bound to POST with the mock output', async () => {
      const result = await executor.call(
        call({ contractId: 'order_search', dryRun: true }),
      );
      expect(result).toMatchObject({
        ok: true,
        dryRun: true,
        output: { status: 'dry-run' },
        calls: [{ outcome: 'mocked' }],
      });
      expect(shop.hits).toHaveLength(0);
    });
  });

  describe('target lock (CLE-SOP-TOOL-CALL 대상 잠금)', () => {
    const operation = 'POST /orders/{id}/returns';

    function lockKey(target: string): string {
      return JSON.stringify([integrationId, operation, target]);
    }

    function lockedReturn(
      orderId: string,
      pendingActionId: string,
      target: string,
      overrides: Partial<SopToolCall> = {},
    ): SopToolCall {
      return returnCall(orderId, pendingActionId, {
        targetKey: [target],
        ...overrides,
      });
    }

    async function insertStarted(
      pendingActionId: string,
      target: string,
    ): Promise<void> {
      await db.query(
        `INSERT INTO sop_tool_call
           (workspace_id, execution_id, action_key, target_key, contract_id, service, operation, integration_id, state)
         VALUES ($1, $2, $3, $4, 'return_request', 'http', $5, $6, 'started')`,
        [
          workspaceId,
          executionId,
          JSON.stringify([executionId, 'sop-node', 'case-1', pendingActionId]),
          lockKey(target),
          operation,
          integrationId,
        ],
      );
    }

    /** 이 DB 에서 잠금을 기다리는 연결이 `count` 개가 될 때까지 기다린다(e2e 는 한 워커로 돈다). */
    async function waitForLockWaiters(count: number): Promise<void> {
      for (let i = 0; i < 200; i++) {
        const res = await db.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (res.rows[0].n >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`lock waiters did not reach ${count}`);
    }

    /** 잠금 키 기록의 시작 시각을 잠금 시간보다 1초 더 앞으로 돌린다. */
    async function expire(target: string): Promise<void> {
      await db.query(
        `UPDATE sop_tool_call
            SET started_at = now() - ($3::bigint * interval '1 millisecond') - interval '1 second'
          WHERE workspace_id = $1 AND target_key = $2`,
        [workspaceId, lockKey(target), SOP_TOOL_TARGET_LOCK_MS_DEFAULT],
      );
    }

    it('records the lock key on the started record', async () => {
      const result = await executor.call(
        lockedReturn('A-1', 'p-lock-key', 'lock-key'),
      );
      expect(result.ok).toBe(true);
      const rows = await db.query<{ target_key: string; state: string }>(
        `SELECT target_key, state FROM sop_tool_call WHERE workspace_id = $1 AND action_key = $2`,
        [
          workspaceId,
          JSON.stringify([executionId, 'sop-node', 'case-1', 'p-lock-key']),
        ],
      );
      expect(rows.rows).toEqual([
        { target_key: lockKey('lock-key'), state: 'succeeded' },
      ]);
    });

    it('refuses another action key while a started record holds the target', async () => {
      await insertStarted('p-lock-holder', 'lock-started');
      const result = failure(
        await executor.call(
          lockedReturn('A-1', 'p-lock-waiter', 'lock-started'),
        ),
      );
      expect(result).toMatchObject({
        errorClass: 'unavailable',
        code: 'SOP_TOOL_TARGET_BUSY',
      });
      expect(shop.hits).toHaveLength(0);
      expect(await ledgerRows('p-lock-waiter')).toEqual([]);
    });

    it('keeps an unknown outcome locking the target within the lock time', async () => {
      const first = failure(
        await executor.call(
          lockedReturn('FAIL-5XX', 'p-lock-unknown', 'lock-unknown'),
        ),
      );
      expect(first.code).toBe('SOP_TOOL_UNKNOWN_OUTCOME');
      const second = failure(
        await executor.call(
          lockedReturn('A-1', 'p-lock-after-unknown', 'lock-unknown'),
        ),
      );
      expect(second.code).toBe('SOP_TOOL_TARGET_BUSY');
      expect(shop.hits).toHaveLength(1);
    });

    it('lets a write through once the lock time has passed and ages the stale started record', async () => {
      await insertStarted('p-lock-stale', 'lock-expired');
      await expire('lock-expired');
      const result = await executor.call(
        lockedReturn('A-1', 'p-lock-fresh', 'lock-expired'),
      );
      expect(result.ok).toBe(true);
      expect(shop.hits).toHaveLength(1);
      expect(await ledgerRows('p-lock-stale')).toEqual([
        { state: 'unknown', output: null },
      ]);
      expect(await ledgerRows('p-lock-fresh')).toEqual([
        { state: 'succeeded', output: { returnId: 'R-A-1' } },
      ]);
    });

    it('does not lock on finished records', async () => {
      const rejected = failure(
        await executor.call(
          lockedReturn('FAIL-409', 'p-lock-409', 'lock-finished'),
        ),
      );
      expect(rejected.errorClass).toBe('rejected');
      const succeeded = await executor.call(
        lockedReturn('A-1', 'p-lock-ok-1', 'lock-finished'),
      );
      const again = await executor.call(
        lockedReturn('A-1', 'p-lock-ok-2', 'lock-finished'),
      );
      expect([succeeded.ok, again.ok]).toEqual([true, true]);
      expect(shop.hits).toHaveLength(3);
    });

    it('resends a not_executed action key on the same target', async () => {
      await executor.call(
        lockedReturn('FAIL-409', 'p-lock-retry', 'lock-retry'),
      );
      await executor.call(
        lockedReturn('FAIL-409', 'p-lock-retry', 'lock-retry'),
      );
      expect(shop.hits).toHaveLength(2);
    });

    /**
     * 두 호출이 잠금 확인 단계에서 반드시 겹치게 한다. 다른 연결이 호출 기록 표에 배타 잠금을 걸어 두면 두 호출 모두 같은
     * 실행 키 기록을 찾는 첫 조회에서 기다린다. 둘 다 잠금 대기에 들어간 것을 `pg_stat_activity` 로 확인한 뒤 풀면 두
     * 호출이 함께 잠금 확인으로 들어간다. 이렇게 세우지 않으면 두 호출이 차례로 지나가서 advisory lock 을 뺀 구현도
     * 통과했다.
     */
    it('lets only one of two action keys that reach the same target together send', async () => {
      const gate = createDbClient();
      await gate.connect();
      try {
        await gate.query('BEGIN');
        await gate.query('LOCK TABLE sop_tool_call IN ACCESS EXCLUSIVE MODE');
        const pending = Promise.all([
          executor.call(lockedReturn('SLOW', 'p-lock-race-a', 'lock-race')),
          executor.call(lockedReturn('SLOW', 'p-lock-race-b', 'lock-race')),
        ]);
        await waitForLockWaiters(2);
        await gate.query('COMMIT');
        const results = await pending;
        expect(shop.hits).toHaveLength(1);
        const codes = results.map((r) => (r.ok ? 'ok' : r.code)).sort();
        expect(codes).toEqual(['SOP_TOOL_TARGET_BUSY', 'ok']);
      } finally {
        await gate.query('ROLLBACK').catch(() => undefined);
        await gate.end();
      }
    });

    it('answers busy without recording when the lock wait passes its limit, then sends once the lock is free', async () => {
      const gate = createDbClient();
      await gate.connect();
      try {
        await gate.query('BEGIN');
        await gate.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          [`sop_tool_target:${workspaceId}:${lockKey('lock-wait')}`],
        );
        const startedAt = Date.now();
        const result = failure(
          await executor.call(lockedReturn('A-1', 'p-lock-wait', 'lock-wait')),
        );
        expect(result).toMatchObject({
          errorClass: 'unavailable',
          code: 'SOP_TOOL_TARGET_BUSY',
        });
        // 바로 포기하지 않고 대기 상한(5초)까지 기다렸다.
        expect(Date.now() - startedAt).toBeGreaterThanOrEqual(4_500);
        expect(shop.hits).toHaveLength(0);
        expect(await ledgerRows('p-lock-wait')).toEqual([]);
      } finally {
        await gate.query('ROLLBACK').catch(() => undefined);
        await gate.end();
      }
      const after = await executor.call(
        lockedReturn('A-1', 'p-lock-wait', 'lock-wait'),
      );
      expect(after.ok).toBe(true);
      expect(shop.hits).toHaveLength(1);
    });

    it('does not lock a target whose key differs', async () => {
      await insertStarted('p-lock-other-holder', 'lock-other-a');
      const result = await executor.call(
        lockedReturn('A-1', 'p-lock-other', 'lock-other-b'),
      );
      expect(result.ok).toBe(true);
    });

    it('answers a dry-run write with the mock output while the target is locked', async () => {
      await insertStarted('p-lock-dry-holder', 'lock-dry');
      const result = await executor.call(
        lockedReturn('A-1', 'p-lock-dry', 'lock-dry', { dryRun: true }),
      );
      expect(result).toMatchObject({ ok: true, dryRun: true });
      expect(shop.hits).toHaveLength(0);
      expect(await ledgerRows('p-lock-dry')).toEqual([]);
    });
  });

  it('refuses a write without action key before recording', async () => {
    const result = failure(
      await executor.call(
        returnCall('A-1', 'p-none', { actionKey: undefined }),
      ),
    );
    expect(result.code).toBe('SOP_TOOL_CALL_INVALID');
    expect(shop.hits).toHaveLength(0);
  });
});
