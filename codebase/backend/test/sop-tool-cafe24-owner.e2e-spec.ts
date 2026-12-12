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
import type {
  SopPrincipal,
  SopToolCall,
} from '../src/modules/sop/tool/sop-tool.types';
import { IntegrationOps } from '../src/nodes/integration/_ops/integration-ops';
import { Cafe24ApiClient } from '../src/nodes/integration/cafe24/cafe24-api.client';
import { MakeshopApiClient } from '../src/nodes/integration/makeshop/makeshop-api.client';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * SOP 도구 실행기의 Cafe24 소유자 도구와 회원 ID 출처 확인을 실제 Postgres · 실제 실행 층 · 실제 Cafe24 클라이언트로
 * 확인한다(NERV Task CLE-T-YY1VMH, REQ-SOPTOOL-045, 스펙 CLE-SOP-TOOL-SERVICE 「Cafe24 소유자 도구」 ·
 * CLE-SOP-TOOL-OWNER 「회원 ID 출처 확인」).
 *
 * 단위 스펙은 실행 층 `run` 을 가짜로 바꾼다. 그래서 다음은 여기서만 본다.
 *
 * - `order_get` 의 `owner.path: order.member_id` 가 실제 클라이언트가 돌려준 응답 본문에서 읽히는지. 남의 주문 · 비회원
 *   주문은 요청 하나 뒤 `not_found` 인지.
 * - `order_list` 의 `member_id: $principal.userId` 가 질의 문자열로 나가고, 서버가 남의 행을 섞어 돌려줘도 그 행을 빼는지.
 * - `order_items_list` · 주문 메모 쓰기의 `owner.check` 가 `order_get` 요청을 먼저 보내고, 남의 주문이면 주 요청도 호출
 *   기록도 없는지.
 * - 출처가 연결의 쇼핑몰과 어긋나면 dry-run 이어도 Cafe24 요청 · 활동 로그 · 호출 기록이 하나도 없는지.
 * - 반품 요청(`returnrequests_create`)이 주 요청 전에 품목 목록을 읽고, 대상 품목이 이미 접수됐으면 주 요청 없이
 *   `SOP_TOOL_ALREADY_APPLIED` 로 끝나며 호출 기록이 `not_executed` 인지(NERV Task CLE-T-R9X1TJ, REQ-SOPTOOL-047,
 *   CLE-SOP-TOOL-SERVICE 「클레임 상태 확인」).
 *
 * Cafe24 서버 대신 클라이언트의 `fetch` 를 바꿔 낀다. 토큰은 만료가 먼 값이라 갱신 요청이 나가지 않는다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const MALL_ID = 'sopownermall';
const MEMBER = 'member-1';

/** 가짜 Cafe24 의 주문. O-1 은 MEMBER 것, O-2 는 남의 것, O-3 은 비회원 주문이다. */
const ORDERS: Record<string, Record<string, unknown>> = {
  'O-1': { order_id: 'O-1', member_id: MEMBER, order_status: 'N10' },
  'O-2': { order_id: 'O-2', member_id: 'member-2', order_status: 'N20' },
  'O-3': {
    order_id: 'O-3',
    member_type: '3',
    member_id: '',
    order_status: 'N10',
  },
};

const ORDER_INPUT = { orderId: { kind: 'string' } };
const ORDER_CHECK = {
  check: 'order_get',
  params: { orderId: '$input.orderId' },
};

const TOOLS = [
  {
    id: 'order_get',
    type: 'read',
    access: 'owner',
    requiredRoles: [],
    input: ORDER_INPUT,
    output: { status: { kind: 'string' } },
    returns: 'data',
    binding: {
      service: 'cafe24',
      operation: 'order_get',
      params: { order_id: '$input.orderId' },
      output: { status: 'order.order_status' },
      owner: { path: 'order.member_id' },
    },
  },
  {
    id: 'order_list',
    type: 'read',
    access: 'owner',
    requiredRoles: [],
    input: { startDate: { kind: 'string' }, endDate: { kind: 'string' } },
    output: {},
    rows: { orderId: { kind: 'string' } },
    returns: 'data',
    binding: {
      service: 'cafe24',
      operation: 'order_list',
      params: {
        shop_no: 1,
        start_date: '$input.startDate',
        end_date: '$input.endDate',
        member_id: '$principal.userId',
      },
      output: {},
      rows: { path: 'orders', fields: { orderId: 'order_id' } },
      owner: { path: 'member_id' },
    },
  },
  {
    id: 'order_items',
    type: 'read',
    access: 'owner',
    requiredRoles: [],
    input: ORDER_INPUT,
    output: {},
    rows: { itemCode: { kind: 'string' } },
    returns: 'data',
    binding: {
      service: 'cafe24',
      operation: 'order_items_list',
      params: { order_id: '$input.orderId' },
      output: {},
      rows: { path: 'items', fields: { itemCode: 'order_item_code' } },
      owner: ORDER_CHECK,
    },
  },
  {
    id: 'order_memo_add',
    type: 'create',
    access: 'owner',
    requiredRoles: [],
    input: { ...ORDER_INPUT, content: { kind: 'string' } },
    output: { memoNo: { kind: 'number' } },
    returns: 'data',
    binding: {
      service: 'cafe24',
      operation: 'order_memos_create',
      params: { order_id: '$input.orderId', content: '$input.content' },
      output: { memoNo: 'memo.memo_no' },
      owner: ORDER_CHECK,
    },
  },
  {
    id: 'return_request',
    type: 'create',
    access: 'owner',
    requiredRoles: [],
    input: { ...ORDER_INPUT, itemCode: { kind: 'string' } },
    output: {},
    returns: 'data',
    binding: {
      service: 'cafe24',
      operation: 'returnrequests_create',
      params: {
        order_id: '$input.orderId',
        reason_type: 'A',
        reason: 'changed my mind',
        request_pickup: 'F',
        items: [{ order_item_code: '$input.itemCode', quantity: 1 }],
      },
      output: {},
      owner: ORDER_CHECK,
    },
  },
];

interface FetchHit {
  url: string;
  method: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('SOP tool executor — Cafe24 owner tools (e2e)', () => {
  let db: Client;
  let ds: DataSource;
  let executor: SopToolExecutor;
  let workspaceId: string;
  let ownerUserId: string;
  let bookVersionId: string;
  let workflowId: string;
  let executionId: string;
  let nodeId: string;
  let integrationId: string;
  let integrationRepo: Repository<Integration>;
  const hits: FetchHit[] = [];
  /** 이미 반품이 접수된 품목 코드. 품목 목록이 `claim_code` · `order_status` 로 알린다. */
  const claimedItems = new Set<string>();

  /**
   * 가짜 Cafe24. 주문 단건 · 품목 · 메모 쓰기 · 반품 요청과 주문 목록이 있다. 목록은 `member_id` 질의를 무시하고
   * 모든 주문을 돌려준다. 서버가 거르지 않아도 실행기가 남의 행을 빼는지 보려는 것이다. 주문마다 품목은 `-1` · `-2`
   * 둘이고 `claimedItems` 에 든 품목은 반품 접수 상태로 돌려준다.
   */
  const fakeFetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    hits.push({ url, method: init?.method ?? 'GET' });
    const path = new URL(url).pathname.replace('/api/v2/admin/', '');
    if (path === 'orders') return json({ orders: Object.values(ORDERS) });
    if (path === 'returnrequests') {
      return json({ returnrequests: [{ claim_code: 'R-NEW' }] }, 201);
    }
    const [, orderId, sub] = /^orders\/([^/]+)(?:\/(\w+))?$/.exec(path) ?? [];
    const order = orderId !== undefined ? ORDERS[orderId] : undefined;
    if (!order) return json({ error: { code: 404 } }, 404);
    if (sub === undefined) return json({ order });
    if (sub === 'items') {
      const items = [`${orderId}-1`, `${orderId}-2`].map((code) =>
        claimedItems.has(code)
          ? { order_item_code: code, claim_code: 'R-1', order_status: 'R10' }
          : { order_item_code: code, claim_code: null, order_status: 'N40' },
      );
      return json({ items });
    }
    if (sub === 'memos') return json({ memo: { memo_no: 11 } }, 201);
    return json({ error: { code: 404 } }, 404);
  }) as typeof fetch;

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

  async function ledgerRows(caseId: string) {
    const rows = await db.query<{ state: string }>(
      `SELECT state FROM sop_tool_call WHERE workspace_id = $1 AND action_key LIKE $2`,
      [workspaceId, `%${caseId}%`],
    );
    return rows.rows;
  }

  const member: SopPrincipal = {
    userId: MEMBER,
    source: { service: 'cafe24', mallId: MALL_ID },
  };

  function call(
    nodeExecutionId: string,
    contractId: string,
    values: Record<string, unknown>,
    overrides: Partial<SopToolCall> = {},
  ): SopToolCall {
    return {
      workspaceId,
      bookVersionId,
      contractId,
      args: Object.fromEntries(
        Object.entries(values).map(([k, value]) => [
          k,
          { value, source: 'user' as const },
        ]),
      ),
      principal: member,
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

  function sentPaths(): string[] {
    return hits.map((hit) => new URL(hit.url).pathname);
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

    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('sop-cafe24-owner'),
      db,
    );
    ownerUserId = owner.userId;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOPOWNER'),
    );
    const wf = await request(BASE_URL)
      .post('/api/workflows')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: uniqueName('sop-owner-wf') });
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
      [workspaceId, uniqueName('sop-owner-book').slice(0, 90), owner.userId],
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
    const farFuture = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const saved = await integrationRepo.save(
      integrationRepo.create({
        workspaceId,
        serviceType: 'cafe24',
        name: uniqueName('sop-owner-cafe24'),
        authType: 'oauth2',
        credentials: {
          mall_id: MALL_ID,
          access_token: 'cafe24-access-token',
          refresh_token: 'cafe24-refresh-token',
          expires_at: farFuture.toISOString(),
          scopes: ['mall.read_order', 'mall.write_order'],
        },
        mallId: MALL_ID,
        tokenExpiresAt: farFuture,
        scope: 'organization',
        status: 'connected',
        createdBy: ownerUserId,
      }),
    );
    integrationId = saved.id;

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
      // 이 스펙은 안내 문서 검색을 부르지 않는다.
      {} as never,
    );
  }, 60_000);

  afterAll(async () => {
    if (integrationId) {
      await db
        .query('DELETE FROM integration WHERE id = $1', [integrationId])
        .catch(() => undefined);
    }
    await ds.destroy();
    await db.end();
  });

  beforeEach(() => {
    hits.length = 0;
    claimedItems.clear();
  });

  it("returns the caller's own order from one Cafe24 request", async () => {
    const nodeExecutionId = await newNodeExecution();
    const result = await executor.call(
      call(nodeExecutionId, 'order_get', { orderId: 'O-1' }),
    );
    expect(result).toMatchObject({
      ok: true,
      output: { status: 'N10' },
      owner: { required: true, method: 'path', result: 'matched' },
    });
    expect(hits).toHaveLength(1);
    expect(new URL(hits[0].url).origin).toBe(
      `https://${MALL_ID}.cafe24api.com`,
    );
    expect(sentPaths()).toEqual(['/api/v2/admin/orders/O-1']);
    expect(await usageRows(nodeExecutionId)).toEqual([{ status: 'success' }]);
  });

  it.each([
    ["another member's order", 'O-2'],
    ['a non-member order', 'O-3'],
  ])('answers %s as not found after one request', async (_label, orderId) => {
    const nodeExecutionId = await newNodeExecution();
    const result = await executor.call(
      call(nodeExecutionId, 'order_get', { orderId }),
    );
    expect(result).toMatchObject({
      ok: false,
      errorClass: 'not_found',
      code: 'SOP_TOOL_NOT_FOUND',
      owner: { result: 'mismatched' },
    });
    expect(result).not.toHaveProperty('sourceCode');
    expect(JSON.stringify(result)).not.toContain('member-2');
    expect(hits).toHaveLength(1);
  });

  it("sends the caller's member ID as the list filter and drops rows the server still mixed in", async () => {
    const nodeExecutionId = await newNodeExecution();
    const result = await executor.call(
      call(nodeExecutionId, 'order_list', {
        startDate: '2026-12-01',
        endDate: '2026-12-12',
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      output: { rows: [{ orderId: 'O-1' }] },
      owner: { required: true, method: 'path', result: 'mismatched' },
    });
    expect(hits).toHaveLength(1);
    const sent = new URL(hits[0].url);
    expect(sent.pathname).toBe('/api/v2/admin/orders');
    expect(sent.searchParams.get('member_id')).toBe(MEMBER);
    expect(sent.searchParams.get('start_date')).toBe('2026-12-01');
    expect(sent.searchParams.get('end_date')).toBe('2026-12-12');
  });

  it("reads the order first and lists items only for the caller's order", async () => {
    const own = await executor.call(
      call(await newNodeExecution(), 'order_items', { orderId: 'O-1' }),
    );
    expect(own).toMatchObject({
      ok: true,
      output: { rows: [{ itemCode: 'O-1-1' }, { itemCode: 'O-1-2' }] },
      owner: { method: 'check', result: 'matched' },
    });
    expect(sentPaths()).toEqual([
      '/api/v2/admin/orders/O-1',
      '/api/v2/admin/orders/O-1/items',
    ]);

    hits.length = 0;
    const foreign = await executor.call(
      call(await newNodeExecution(), 'order_items', { orderId: 'O-2' }),
    );
    expect(foreign).toMatchObject({
      code: 'SOP_TOOL_NOT_FOUND',
      owner: { method: 'check', result: 'mismatched' },
    });
    expect(sentPaths()).toEqual(['/api/v2/admin/orders/O-2']);
  });

  it("writes an order memo only for the caller's order and records only that call", async () => {
    const memoCall = (
      orderId: string,
      caseId: string,
      nodeExecutionId: string,
    ) =>
      call(
        nodeExecutionId,
        'order_memo_add',
        { orderId, content: 'gift wrap' },
        {
          actionKey: {
            executionId,
            nodeId: 'sop-node',
            caseId,
            pendingActionId: 'p-1',
          },
        },
      );

    const ownCase = randomUUID();
    const own = await executor.call(
      memoCall('O-1', ownCase, await newNodeExecution()),
    );
    expect(own).toMatchObject({
      ok: true,
      output: { memoNo: 11 },
      owner: { method: 'check', result: 'matched' },
    });
    expect(hits.map((hit) => [hit.method, new URL(hit.url).pathname])).toEqual([
      ['GET', '/api/v2/admin/orders/O-1'],
      ['POST', '/api/v2/admin/orders/O-1/memos'],
    ]);
    expect(await ledgerRows(ownCase)).toEqual([{ state: 'succeeded' }]);

    hits.length = 0;
    const foreignCase = randomUUID();
    const foreign = await executor.call(
      memoCall('O-2', foreignCase, await newNodeExecution()),
    );
    expect(foreign).toMatchObject({ code: 'SOP_TOOL_NOT_FOUND' });
    expect(sentPaths()).toEqual(['/api/v2/admin/orders/O-2']);
    expect(await ledgerRows(foreignCase)).toEqual([]);
  });

  describe('claim state check', () => {
    const returnCall = (
      itemCode: string,
      caseId: string,
      nodeExecutionId: string,
    ) =>
      call(
        nodeExecutionId,
        'return_request',
        { orderId: 'O-1', itemCode },
        {
          actionKey: {
            executionId,
            nodeId: 'sop-node',
            caseId,
            pendingActionId: 'p-1',
          },
        },
      );

    it('reads the order items before the return request and sends it when the target item is free', async () => {
      // 대상이 아닌 품목 2 는 이미 반품 접수 상태다. 대상 품목 1 만 본다.
      claimedItems.add('O-1-2');
      const caseId = randomUUID();
      const nodeExecutionId = await newNodeExecution();

      const result = await executor.call(
        returnCall('O-1-1', caseId, nodeExecutionId),
      );

      expect(result).toMatchObject({
        ok: true,
        owner: { method: 'check', result: 'matched' },
        calls: [
          { purpose: 'owner_check', operation: 'order_get' },
          {
            purpose: 'state_check',
            operation: 'order_items_list',
            status: 200,
          },
          { purpose: 'main', operation: 'returnrequests_create', status: 201 },
        ],
      });
      expect(
        hits.map((hit) => [hit.method, new URL(hit.url).pathname]),
      ).toEqual([
        ['GET', '/api/v2/admin/orders/O-1'],
        ['GET', '/api/v2/admin/orders/O-1/items'],
        ['POST', '/api/v2/admin/returnrequests'],
      ]);
      expect(await ledgerRows(caseId)).toEqual([{ state: 'succeeded' }]);
      expect(await usageRows(nodeExecutionId)).toHaveLength(3);
    });

    it('refuses with ALREADY_APPLIED without the return request when the target item is already claimed', async () => {
      claimedItems.add('O-1-1');
      const caseId = randomUUID();
      const nodeExecutionId = await newNodeExecution();

      const result = await executor.call(
        returnCall('O-1-1', caseId, nodeExecutionId),
      );

      expect(result).toMatchObject({
        ok: false,
        errorClass: 'rejected',
        code: 'SOP_TOOL_ALREADY_APPLIED',
        calls: [{ purpose: 'owner_check' }, { purpose: 'state_check' }],
      });
      expect(
        hits.map((hit) => [hit.method, new URL(hit.url).pathname]),
      ).toEqual([
        ['GET', '/api/v2/admin/orders/O-1'],
        ['GET', '/api/v2/admin/orders/O-1/items'],
      ]);
      // 주 요청을 보내지 않았으므로 같은 실행 키로 다시 불러도 다시 확인한다.
      expect(await ledgerRows(caseId)).toEqual([{ state: 'not_executed' }]);
      expect(await usageRows(nodeExecutionId)).toHaveLength(2);
    });
  });

  it.each<[string, Partial<SopToolCall>]>([
    [
      'the principal has no source',
      { principal: { userId: MEMBER, source: null } },
    ],
    [
      'the source is another mall',
      {
        principal: {
          userId: MEMBER,
          source: { service: 'cafe24', mallId: 'othermall' },
        },
      },
    ],
    [
      'the source is another mall in a dry run',
      {
        dryRun: true,
        principal: {
          userId: MEMBER,
          source: { service: 'cafe24', mallId: 'othermall' },
        },
      },
    ],
  ])('sends nothing and logs nothing when %s', async (_label, overrides) => {
    const nodeExecutionId = await newNodeExecution();
    const caseId = randomUUID();
    for (const [contractId, values] of [
      ['order_get', { orderId: 'O-1' }],
      ['order_list', { startDate: '2026-12-01', endDate: '2026-12-12' }],
      ['order_memo_add', { orderId: 'O-1', content: 'gift wrap' }],
    ] as const) {
      const result = await executor.call(
        call(nodeExecutionId, contractId, values, {
          actionKey: {
            executionId,
            nodeId: 'sop-node',
            caseId,
            pendingActionId: `p-${contractId}`,
          },
          ...overrides,
        }),
      );
      expect(result).toMatchObject({
        ok: false,
        errorClass: 'auth',
        code: 'SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH',
        owner: { result: null },
        calls: [],
      });
    }
    expect(hits).toHaveLength(0);
    expect(await usageRows(nodeExecutionId)).toEqual([]);
    expect(await ledgerRows(caseId)).toEqual([]);
  });
});
