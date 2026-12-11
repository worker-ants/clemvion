import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import { DataSource, type Repository } from 'typeorm';

import { ROOT_ENTITIES } from '../src/database/root-entities';
import { Integration } from '../src/modules/integrations/entities/integration.entity';
import { IntegrationUsageLog } from '../src/modules/integrations/entities/integration-usage-log.entity';
import { IntegrationsService } from '../src/modules/integrations/integrations.service';
import { Node } from '../src/modules/nodes/entities/node.entity';
import { ProcedureBookVersion } from '../src/modules/sop/procedure-books/entities/procedure-book-version.entity';
import { SopToolLedgerEntry } from '../src/modules/sop/tool/sop-tool-call.entity';
import { SopToolContracts } from '../src/modules/sop/tool/sop-tool-contracts';
import { SopToolExecutor } from '../src/modules/sop/tool/sop-tool-executor';
import { SopToolLedger } from '../src/modules/sop/tool/sop-tool-ledger';
import { SOP_TOOL_TARGET_LOCK_MS_DEFAULT } from '../src/modules/sop/tool/sop-tool.config';
import type { SopToolCall } from '../src/modules/sop/tool/sop-tool.types';
import { IntegrationOps } from '../src/nodes/integration/_ops/integration-ops';
import { Cafe24ApiClient } from '../src/nodes/integration/cafe24/cafe24-api.client';
import { MakeshopApiClient } from '../src/nodes/integration/makeshop/makeshop-api.client';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * SOP 도구 실행기의 Cafe24 바인딩 실행을 실제 Postgres · 실제 실행 층 · 실제 Cafe24 클라이언트로 확인한다
 * (NERV Task CLE-T-FKZKNT · CLE-T-99BJD3, 스펙 CLE-SOP-TOOL-SERVICE 「Cafe24 · MakeShop」 · 「권한 범위 확인」 ·
 * 「Cafe24 쓰기 계약」, CLE-SOP-TOOL-CALL 「Cafe24 쓰기의 429」).
 *
 * 단위 스펙은 실행 층 `run` 을 가짜로 바꾼다. 그래서 다음은 여기서만 본다. 범위는 Cafe24 읽기와 권한 범위 부족,
 * Cafe24 쓰기의 429, MakeShop 읽기 한 건이다(MakeShop 은 권한 범위를 확인하지 않는다).
 *
 * - 실행기가 만든 operation 호출이 실제 Cafe24 클라이언트에서 `https://{mall}.cafe24api.com/api/v2/admin/…` 요청 하나가
 *   되고, 응답 경로의 뿌리가 그 응답 본문인지.
 * - 권한 범위가 모자란 연결이면 요청도 활동 로그도 없이 `auth`(`SOP_TOOL_SCOPE_MISSING`)로 끝나는지.
 * - Cafe24 쓰기가 429 를 받으면 클라이언트가 기다리거나 다시 보내지 않고(요청 1건) `unavailable` 과 `retryAfterMs` 로
 *   끝나며 호출 기록이 `not_executed` 인지. 같은 실행 키로 다시 부르면 다시 보내는지.
 *
 * Cafe24 · MakeShop 서버 대신 클라이언트의 `fetch` 를 바꿔 낀다. 토큰은 만료가 먼 값이라 갱신 요청이 나가지 않는다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const MALL_ID = 'sopmall';
// 한 워크스페이스에는 쇼핑몰마다 Cafe24 연결이 하나뿐이다(유일 인덱스). 두 번째 연결은 다른 쇼핑몰로 만든다.
const OTHER_MALL_ID = 'sopmall2';
const WRITE_MALL_ID = 'sopmall3';
const SHOP_UID = 'sopshop';

const TOOLS = [
  {
    id: 'product_lookup',
    type: 'read',
    access: 'public',
    requiredRoles: [],
    input: { productNo: { kind: 'number' } },
    output: { name: { kind: 'string' }, price: { kind: 'string' } },
    returns: 'data',
    binding: {
      service: 'cafe24',
      operation: 'product_get',
      params: { product_no: '$input.productNo' },
      output: { name: 'product.product_name', price: 'product.price' },
    },
  },
  {
    // 소유자 확인이 없고 클레임 생성 operation 이 아닌 Cafe24 쓰기 계약.
    id: 'order_memo_add',
    type: 'create',
    access: 'public',
    requiredRoles: [],
    input: { orderId: { kind: 'string' }, content: { kind: 'string' } },
    output: { memoNo: { kind: 'number' } },
    returns: 'data',
    binding: {
      service: 'cafe24',
      operation: 'order_memos_create',
      params: { order_id: '$input.orderId', content: '$input.content' },
      output: { memoNo: 'memo.memo_no' },
    },
  },
  {
    id: 'makeshop_product_lookup',
    type: 'read',
    access: 'public',
    requiredRoles: [],
    input: { productId: { kind: 'string' } },
    output: { count: { kind: 'string' } },
    returns: 'data',
    binding: {
      service: 'makeshop',
      operation: 'get-product',
      // `uid` 는 배열 종류 입력이다. 원소의 값 식을 잎마다 푼다.
      params: { uid: ['$input.productId'] },
      output: { count: 'count' },
    },
  },
];

interface FetchHit {
  url: string;
  method: string;
  authorization: string | undefined;
}

describe('SOP tool executor — Cafe24 binding (e2e)', () => {
  let db: Client;
  let ds: DataSource;
  let executor: SopToolExecutor;
  let workspaceId: string;
  let ownerUserId: string;
  let bookVersionId: string;
  let workflowId: string;
  let executionId: string;
  let nodeId: string;
  let integrationRepo: Repository<Integration>;
  const createdIntegrationIds: string[] = [];
  const hits: FetchHit[] = [];
  /** 주문 메모 쓰기에 차례로 돌려줄 응답. 비면 메모를 만든다. */
  const memoReplies: Array<() => Response> = [];

  /** 가짜 Cafe24. 상품 7 만 있다. 다른 주소는 404 다. */
  const fakeFetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    hits.push({
      url,
      method: init?.method ?? 'GET',
      authorization: headers.get('authorization') ?? undefined,
    });
    const parsed = new URL(url);
    if (parsed.pathname === '/api/v2/admin/products/7') {
      return new Response(
        JSON.stringify({
          product: {
            product_no: 7,
            product_name: 'Ceramic Mug',
            price: '12000.00',
            supply_price: '5000.00',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (parsed.pathname === '/api/v2/admin/orders/O-1/memos') {
      const reply = memoReplies.shift();
      if (reply) return reply();
      return new Response(JSON.stringify({ memo: { memo_no: 11 } }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (parsed.pathname === `/api/v1/${SHOP_UID}/product`) {
      return new Response(
        JSON.stringify({ count: '1', list: [{ uid: 'P-1', name: 'Mug' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({ error: { code: 404 } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  async function insertCafe24Integration(
    scopes: string[],
    mallId: string = MALL_ID,
  ): Promise<string> {
    const farFuture = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const saved = await integrationRepo.save(
      integrationRepo.create({
        workspaceId,
        serviceType: 'cafe24',
        name: uniqueName('sop-cafe24'),
        authType: 'oauth2',
        credentials: {
          mall_id: mallId,
          access_token: 'cafe24-access-token',
          refresh_token: 'cafe24-refresh-token',
          expires_at: farFuture.toISOString(),
          scopes,
        },
        mallId,
        tokenExpiresAt: farFuture,
        scope: 'organization',
        status: 'connected',
        createdBy: ownerUserId,
      }),
    );
    createdIntegrationIds.push(saved.id);
    return saved.id;
  }

  async function insertMakeshopIntegration(): Promise<string> {
    const farFuture = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const saved = await integrationRepo.save(
      integrationRepo.create({
        workspaceId,
        serviceType: 'makeshop',
        name: uniqueName('sop-makeshop'),
        authType: 'oauth2',
        credentials: {
          shop_uid: SHOP_UID,
          client_id: 'makeshop-client-id',
          client_secret: 'makeshop-client-secret',
          access_token: 'makeshop-access-token',
          refresh_token: 'makeshop-refresh-token',
          expires_at: farFuture.toISOString(),
          scopes: [],
        },
        tokenExpiresAt: farFuture,
        scope: 'organization',
        status: 'connected',
        createdBy: ownerUserId,
      }),
    );
    createdIntegrationIds.push(saved.id);
    return saved.id;
  }

  async function newNodeExecution(): Promise<string> {
    const row = await db.query<{ id: string }>(
      `INSERT INTO node_execution (id, execution_id, node_id, status, started_at)
       VALUES ($1, $2, $3, 'running', NOW()) RETURNING id`,
      [randomUUID(), executionId, nodeId],
    );
    return row.rows[0].id;
  }

  async function usageRows(nodeExecutionId: string) {
    const rows = await db.query<{ status: string }>(
      `SELECT status FROM integration_usage_log WHERE node_execution_id = $1`,
      [nodeExecutionId],
    );
    return rows.rows;
  }

  function call(
    integrationId: string,
    nodeExecutionId: string,
    overrides: Partial<SopToolCall> = {},
  ): SopToolCall {
    return {
      workspaceId,
      bookVersionId,
      contractId: 'product_lookup',
      args: { productNo: { value: 7, source: 'user' } },
      principal: null,
      connections: {
        cafe24: { integrationId, fromExpression: false, mallId: MALL_ID },
      },
      dryRun: false,
      signal: new AbortController().signal,
      nodeExecutionId,
      workflowId,
      nodeId: 'sop-node',
      ...overrides,
    };
  }

  beforeAll(async () => {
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

    const owner = await registerAndLogin(BASE_URL, uniqueEmail('sop-shop'), db);
    ownerUserId = owner.userId;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOPSHOP'),
    );
    const wf = await request(BASE_URL)
      .post('/api/workflows')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: uniqueName('sop-shop-wf') });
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

    const book = await db.query<{ id: string }>(
      `INSERT INTO procedure_book (workspace_id, name, draft, created_by, updated_by)
       VALUES ($1, $2, '{}'::jsonb, $3, $3) RETURNING id`,
      [workspaceId, uniqueName('sop-shop-book').slice(0, 90), owner.userId],
    );
    const version = await db.query<{ id: string }>(
      `INSERT INTO procedure_book_version
         (procedure_book_id, version, definition, compiled, embedding_config_id, embedding_model,
          concept_embeddings, procedure_embeddings, guide_embeddings, source_revision, approved_by)
       VALUES ($1, 1, '{}'::jsonb, $2::jsonb, $3, 'e2e-embedding', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 1, $4)
       RETURNING id`,
      [
        book.rows[0].id,
        JSON.stringify({ tools: TOOLS, ontology: { classes: [] } }),
        randomUUID(),
        owner.userId,
      ],
    );
    bookVersionId = version.rows[0].id;

    integrationRepo = ds.getRepository(Integration);
    const stub = {} as never;
    const integrationsService = new IntegrationsService(
      ds.getRepository(Integration),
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
    const cafe24Client = new Cafe24ApiClient(
      ds.getRepository(Integration),
      ds,
      fakeFetch,
      async () => undefined,
    );
    const makeshopClient = new MakeshopApiClient(
      ds.getRepository(Integration),
      ds,
      fakeFetch,
      async () => undefined,
    );
    executor = new SopToolExecutor(
      new SopToolContracts(ds.getRepository(ProcedureBookVersion)),
      new IntegrationOps({ integrationsService, cafe24Client, makeshopClient }),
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
    for (const id of createdIntegrationIds) {
      await db
        .query('DELETE FROM integration WHERE id = $1', [id])
        .catch(() => undefined);
    }
    await ds.destroy();
    await db.end();
  });

  beforeEach(() => {
    hits.length = 0;
    memoReplies.length = 0;
  });

  it('looks up a product with one Cafe24 request rooted at the response body and logs one usage row', async () => {
    const integrationId = await insertCafe24Integration(['mall.read_product']);
    const nodeExecutionId = await newNodeExecution();
    const result = await executor.call(call(integrationId, nodeExecutionId));

    expect(result).toMatchObject({
      ok: true,
      output: { name: 'Ceramic Mug', price: '12000.00' },
      effect: 'read',
      calls: [
        {
          purpose: 'main',
          service: 'cafe24',
          operation: 'product_get',
          outcome: 'response',
          status: 200,
        },
      ],
    });
    // 계약에 없는 응답 필드는 옮기지 않는다.
    expect(JSON.stringify(result)).not.toContain('5000.00');
    expect(hits).toHaveLength(1);
    const sent = new URL(hits[0].url);
    expect(sent.origin).toBe(`https://${MALL_ID}.cafe24api.com`);
    expect(sent.pathname).toBe('/api/v2/admin/products/7');
    // 바인딩이 페이지 인자를 적지 않았으므로 limit · offset 을 붙이지 않는다.
    expect(sent.searchParams.has('limit')).toBe(false);
    expect(sent.searchParams.has('offset')).toBe(false);
    expect(hits[0]).toMatchObject({
      method: 'GET',
      authorization: 'Bearer cafe24-access-token',
    });
    expect(await usageRows(nodeExecutionId)).toEqual([{ status: 'success' }]);
  });

  it('stops without a request or usage row when the connection lacks the scope', async () => {
    const integrationId = await insertCafe24Integration(
      ['mall.read_order'],
      OTHER_MALL_ID,
    );
    const nodeExecutionId = await newNodeExecution();
    const result = await executor.call(
      call(integrationId, nodeExecutionId, {
        connections: {
          cafe24: {
            integrationId,
            fromExpression: false,
            mallId: OTHER_MALL_ID,
          },
        },
      }),
    );

    expect(result).toMatchObject({
      ok: false,
      errorClass: 'auth',
      code: 'SOP_TOOL_SCOPE_MISSING',
    });
    expect(result).not.toHaveProperty('sourceCode');
    expect(hits).toHaveLength(0);
    expect(await usageRows(nodeExecutionId)).toEqual([]);
    // 범위 부족은 연결을 끊지 않는다. 통합 상태가 그대로다.
    const row = await db.query<{ status: string }>(
      `SELECT status FROM integration WHERE id = $1`,
      [integrationId],
    );
    expect(row.rows[0].status).toBe('connected');
  });

  it('returns a Cafe24 write 429 after one request as unavailable, leaves it not_executed and sends again on the same key', async () => {
    const integrationId = await insertCafe24Integration(
      ['mall.read_order', 'mall.write_order'],
      WRITE_MALL_ID,
    );
    const actionKey = {
      executionId,
      nodeId: 'sop-node',
      caseId: randomUUID(),
      pendingActionId: 'p-1',
    };
    const memoCall = (nodeExecutionId: string) =>
      call(integrationId, nodeExecutionId, {
        contractId: 'order_memo_add',
        args: {
          orderId: { value: 'O-1', source: 'user' },
          content: { value: 'gift wrap', source: 'user' },
        },
        connections: {
          cafe24: {
            integrationId,
            fromExpression: false,
            mallId: WRITE_MALL_ID,
          },
        },
        actionKey,
      });
    async function ledgerRows() {
      const rows = await db.query<{ state: string; error_code: string | null }>(
        `SELECT state, error_code FROM sop_tool_call WHERE workspace_id = $1 AND contract_id = 'order_memo_add'`,
        [workspaceId],
      );
      return rows.rows;
    }

    memoReplies.push(
      () =>
        new Response(JSON.stringify({ error: { code: 429 } }), {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            'Retry-After': '2',
            'X-Cafe24-Call-Remain': '0',
          },
        }),
    );
    const first = await newNodeExecution();
    const limited = await executor.call(memoCall(first));

    expect(limited).toMatchObject({
      ok: false,
      errorClass: 'unavailable',
      code: 'SOP_TOOL_UNAVAILABLE',
      sourceCode: 'CAFE24_RATE_LIMITED',
      retryAfterMs: 2000,
      calls: [
        {
          purpose: 'main',
          service: 'cafe24',
          operation: 'order_memos_create',
          outcome: 'failed',
          status: 429,
        },
      ],
    });
    // 클라이언트가 기다렸다가 다시 보내지 않는다.
    expect(hits).toHaveLength(1);
    const sent = new URL(hits[0].url);
    expect(sent.origin).toBe(`https://${WRITE_MALL_ID}.cafe24api.com`);
    expect(sent.pathname).toBe('/api/v2/admin/orders/O-1/memos');
    expect(hits[0].method).toBe('POST');
    expect(await ledgerRows()).toEqual([
      { state: 'not_executed', error_code: 'SOP_TOOL_UNAVAILABLE' },
    ]);
    expect(await usageRows(first)).toEqual([{ status: 'failed' }]);

    // 같은 실행 키로 다시 부르면 다시 보낸다.
    hits.length = 0;
    const second = await newNodeExecution();
    const sentAgain = await executor.call(memoCall(second));

    expect(sentAgain).toMatchObject({
      ok: true,
      output: { memoNo: 11 },
      replayed: false,
      effect: 'create',
    });
    expect(hits).toHaveLength(1);
    expect(await ledgerRows()).toEqual([
      { state: 'succeeded', error_code: null },
    ]);
  });

  it('looks up a MakeShop product with one request to the shop path and logs one usage row', async () => {
    const integrationId = await insertMakeshopIntegration();
    const nodeExecutionId = await newNodeExecution();
    const result = await executor.call(
      call(integrationId, nodeExecutionId, {
        contractId: 'makeshop_product_lookup',
        args: { productId: { value: 'P-1', source: 'user' } },
        connections: {
          makeshop: { integrationId, fromExpression: false },
        },
      }),
    );

    expect(result).toMatchObject({
      ok: true,
      output: { count: '1' },
      effect: 'read',
      calls: [
        {
          purpose: 'main',
          service: 'makeshop',
          operation: 'get-product',
          outcome: 'response',
          status: 200,
        },
      ],
    });
    expect(hits).toHaveLength(1);
    const sent = new URL(hits[0].url);
    expect(sent.origin).toBe('https://connect.makeshop.co.kr');
    expect(sent.pathname).toBe(`/api/v1/${SHOP_UID}/product`);
    // MakeShop 클라이언트는 배열 질의 값을 JSON 문자열 하나로 보낸다.
    expect(sent.searchParams.get('uid')).toBe('["P-1"]');
    expect(hits[0].method).toBe('GET');
    expect(await usageRows(nodeExecutionId)).toEqual([{ status: 'success' }]);
  });
});
