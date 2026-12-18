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
import { DataSource } from 'typeorm';

import { ROOT_ENTITIES } from '../src/database/root-entities';
import { Integration } from '../src/modules/integrations/entities/integration.entity';
import { IntegrationUsageLog } from '../src/modules/integrations/entities/integration-usage-log.entity';
import { IntegrationsService } from '../src/modules/integrations/integrations.service';
import { Node } from '../src/modules/nodes/entities/node.entity';
import { compileProcedureBook } from '../src/modules/sop/book';
import { ProcedureBookVersion } from '../src/modules/sop/procedure-books/entities/procedure-book-version.entity';
import { findProcedureBookTemplate } from '../src/modules/sop/templates/procedure-book-templates';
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
 * 「Cafe24 쇼핑몰 CS 표준 절차집」 템플릿(`cafe24-cs-standard`)의 계약을 실제 Postgres · 실제 실행 층 · 실제 Cafe24
 * 클라이언트로 부른다(NERV Task CLE-T-BGPMK7, `CLE-SOP-BOOK-UI` 「계약과 operation」).
 *
 * 템플릿 단위 스펙은 승인 검증 오류가 없는지와 표의 대응만 본다. 여기서는 템플릿 정의를 그대로 컴파일한 승인 버전으로
 * 실행기를 불러 다음을 본다.
 *
 * - 바인딩의 입력이 operation 검증을 지나 Cafe24 요청이 되는지. 클레임 요청 셋은 `items` 원소 하나(품목 코드 · 수량)를 보낸다.
 * - 출력 경로가 Cafe24 응답 모양에서 읽히고 출력 종류(금액은 문자열)와 맞는지.
 * - 소유자 확인: 주문 목록은 행 `member_id`, 주문 조회는 `order.member_id`, 나머지는 주문 조회로 먼저 대조한다.
 *   남의 주문은 주 요청 없이 `not_found` 다.
 * - 이미 접수된 품목에 다시 요청하면 주 요청 없이 `SOP_TOOL_ALREADY_APPLIED` 다(「클레임 상태 확인」).
 * - 회원 ID 출처가 없거나 연결의 쇼핑몰과 다르면 아무 요청도 보내지 않는다. principal 이 없을 때도 같다.
 *   조회 계약과 클레임 요청 셋을 함께 본다(SOP 1단계 완료 기준, Task CLE-T-240DAP).
 *
 * Cafe24 서버 대신 클라이언트의 `fetch` 를 바꿔 낀다. 실제 Cafe24 와 자격 증명은 쓰지 않는다. 토큰은 만료가 먼 값이라
 * 갱신 요청이 나가지 않는다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const MALL_ID = 'soptplmall';
const MEMBER = 'member-1';

/** 가짜 Cafe24 의 주문. T-1 은 MEMBER 의 배송 전 주문, T-2 는 남의 주문이다. 금액은 Cafe24 처럼 문자열이다. */
const ORDERS: Record<string, Record<string, unknown>> = {
  'T-1': {
    order_id: 'T-1',
    member_id: MEMBER,
    order_date: '2026-12-10T10:00:00+09:00',
    payment_amount: '98000.00',
    shipping_status: 'F',
  },
  'T-2': {
    order_id: 'T-2',
    member_id: 'member-2',
    order_date: '2026-12-09T10:00:00+09:00',
    payment_amount: '12000.00',
    shipping_status: 'M',
  },
};

/** 클레임 요청 응답의 목록 키. operation 의 경로와 같다. */
const CLAIM_PATHS = new Set([
  'cancellationrequests',
  'returnrequests',
  'exchangerequests',
]);

interface FetchHit {
  url: string;
  method: string;
  body: unknown;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('SOP tool executor — cafe24-cs-standard template contracts (e2e)', () => {
  let db: Client;
  let ds: DataSource;
  let executor: SopToolExecutor;
  let workspaceId: string;
  let bookVersionId: string;
  let workflowId: string;
  let executionId: string;
  let nodeId: string;
  let integrationId: string;
  const hits: FetchHit[] = [];
  /** 이미 클레임이 접수된 품목 코드. 품목 목록이 `claim_code` · `order_status` 로 알린다. */
  const claimedItems = new Set<string>();

  /**
   * 가짜 Cafe24. 주문 목록은 `member_id` 질의를 무시하고 모든 주문을 돌려준다. 주문마다 품목은 `-01` · `-02` 둘이다.
   */
  const fakeFetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const body =
      typeof init?.body === 'string'
        ? (JSON.parse(init.body) as unknown)
        : null;
    hits.push({ url, method: init?.method ?? 'GET', body });
    const path = new URL(url).pathname.replace('/api/v2/admin/', '');
    if (path === 'orders') return json({ orders: Object.values(ORDERS) });
    if (CLAIM_PATHS.has(path)) {
      const sent = (body as { request?: { order_id?: string } } | null)
        ?.request;
      return json({ [path]: [{ order_id: sent?.order_id ?? null }] }, 201);
    }
    const product = /^products\/(\d+)$/.exec(path);
    if (product) {
      return json({
        product: {
          product_no: Number(product[1]),
          product_name: '기본 반팔 티셔츠',
          selling: 'T',
          sold_out: 'F',
        },
      });
    }
    const [, orderId, sub] = /^orders\/([^/]+)(?:\/(\w+))?$/.exec(path) ?? [];
    const order = orderId !== undefined ? ORDERS[orderId] : undefined;
    if (!order) return json({ error: { code: 404 } }, 404);
    if (sub === undefined) return json({ order });
    if (sub === 'items') {
      const items = [`${orderId}-01`, `${orderId}-02`].map((code, index) => ({
        order_item_code: code,
        product_name: index === 0 ? '기본 반팔 티셔츠' : '면 양말 3켤레',
        option_value: index === 0 ? '색상=흰색, 사이즈=L' : '',
        quantity: 1,
        status_text: claimedItems.has(code) ? '반품접수' : '배송준비중',
        claim_code: claimedItems.has(code) ? 'R-1' : null,
        order_status: claimedItems.has(code) ? 'R10' : 'N20',
      }));
      return json({ items });
    }
    if (sub === 'shipments') {
      return json({
        shipments: [
          { tracking_no: '612345678901', shipping_company_code: '0001' },
        ],
      });
    }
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

  async function call(
    contractId: string,
    values: Record<string, unknown>,
    overrides: Partial<SopToolCall> = {},
  ) {
    const nodeExecutionId = await newNodeExecution();
    return executor.call({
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
    });
  }

  const actionKey = (caseId: string) => ({
    actionKey: {
      executionId,
      nodeId: 'sop-node',
      caseId,
      pendingActionId: 'p-1',
    },
  });

  function sent(): Array<[string, string]> {
    return hits.map((hit) => [hit.method, new URL(hit.url).pathname]);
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
      uniqueEmail('sop-cafe24-tpl'),
      db,
    );
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOPTPL'),
    );
    const wf = await request(BASE_URL)
      .post('/api/workflows')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: uniqueName('sop-tpl-wf') });
    expect(wf.status).toBe(201);
    workflowId = wf.body.data.id as string;
    executionId = randomUUID();
    await db.query(
      `INSERT INTO execution (id, workflow_id, status, started_at) VALUES ($1, $2, 'running', NOW())`,
      [executionId, workflowId],
    );
    const node = await db.query<{ id: string }>(
      `INSERT INTO node (id, workflow_id, type, category, label, config, position_x, position_y, created_at, updated_at)
       VALUES ($1, $2, 'manual_trigger', 'trigger', 'sop', '{}'::jsonb, 0, 0, NOW(), NOW()) RETURNING id`,
      [randomUUID(), workflowId],
    );
    nodeId = node.rows[0].id;

    // 템플릿 정의를 그대로 컴파일해 승인 버전으로 둔다. 실행기는 승인 버전의 compiled.tools 를 읽는다.
    const template = findProcedureBookTemplate('cafe24-cs-standard');
    if (!template) throw new Error('template missing');
    const book = await db.query<{ id: string }>(
      `INSERT INTO procedure_book (workspace_id, name, draft, template_key, created_by, updated_by)
       VALUES ($1, $2, $3::jsonb, 'cafe24-cs-standard', $4, $4) RETURNING id`,
      [
        workspaceId,
        uniqueName('sop-tpl-book').slice(0, 90),
        JSON.stringify(template.definition),
        owner.userId,
      ],
    );
    const version = await db.query<{ id: string }>(
      `INSERT INTO procedure_book_version
         (procedure_book_id, version, definition, compiled, services, embedding_config_id, embedding_model,
          concept_embeddings, procedure_embeddings, guide_embeddings, source_revision, approved_by)
       VALUES ($1, 1, $2::jsonb, $3::jsonb, '{cafe24}', $4, 'e2e-embedding', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, 1, $5)
       RETURNING id`,
      [
        book.rows[0].id,
        JSON.stringify(template.definition),
        JSON.stringify(compileProcedureBook(template.definition)),
        randomUUID(),
        owner.userId,
      ],
    );
    bookVersionId = version.rows[0].id;

    const integrationRepo = ds.getRepository(Integration);
    const farFuture = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const saved = await integrationRepo.save(
      integrationRepo.create({
        workspaceId,
        serviceType: 'cafe24',
        name: uniqueName('sop-tpl-cafe24'),
        authType: 'oauth2',
        credentials: {
          mall_id: MALL_ID,
          access_token: 'cafe24-access-token',
          refresh_token: 'cafe24-refresh-token',
          expires_at: farFuture.toISOString(),
          scopes: ['mall.read_order', 'mall.write_order', 'mall.read_product'],
        },
        mallId: MALL_ID,
        tokenExpiresAt: farFuture,
        scope: 'organization',
        status: 'connected',
        createdBy: owner.userId,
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

  it("lists the caller's orders for the asked period and drops other members' rows", async () => {
    const result = await call('orders.listByCustomer', {
      시작일: '2026-12-01',
      종료일: '2026-12-12',
    });
    expect(result).toMatchObject({
      ok: true,
      output: {
        rows: [
          {
            주문번호: 'T-1',
            주문일: '2026-12-10T10:00:00+09:00',
            결제금액: '98000.00',
            배송상태: 'F',
          },
        ],
      },
      owner: { method: 'path' },
    });
    const query = new URL(hits[0].url).searchParams;
    expect(query.get('member_id')).toBe(MEMBER);
    expect(query.get('start_date')).toBe('2026-12-01');
    expect(query.get('end_date')).toBe('2026-12-12');
    expect(query.get('shop_no')).toBe('1');
  });

  it("reads the caller's order and answers another member's order as not found", async () => {
    const own = await call('orders.get', { 주문번호: 'T-1' });
    expect(own).toMatchObject({
      ok: true,
      output: {
        주문번호: 'T-1',
        결제금액: '98000.00',
        배송상태: 'F',
      },
      owner: { method: 'path', result: 'matched' },
    });

    hits.length = 0;
    const foreign = await call('orders.get', { 주문번호: 'T-2' });
    expect(foreign).toMatchObject({
      ok: false,
      code: 'SOP_TOOL_NOT_FOUND',
      owner: { result: 'mismatched' },
    });
    expect(JSON.stringify(foreign)).not.toContain('member-2');
  });

  it('lists order items with the internal item code after the owner check', async () => {
    const result = await call('orders.listItems', { 주문번호: 'T-1' });
    expect(result).toMatchObject({
      ok: true,
      output: {
        rows: [
          {
            품목코드: 'T-1-01',
            상품명: '기본 반팔 티셔츠',
            옵션: '색상=흰색, 사이즈=L',
            수량: 1,
          },
          { 품목코드: 'T-1-02', 상품명: '면 양말 3켤레', 수량: 1 },
        ],
      },
      owner: { method: 'check', result: 'matched' },
    });
    expect(sent()).toEqual([
      ['GET', '/api/v2/admin/orders/T-1'],
      ['GET', '/api/v2/admin/orders/T-1/items'],
    ]);
  });

  it('reads the tracking number of the first shipment', async () => {
    const result = await call('orders.track', { 주문번호: 'T-1' });
    expect(result).toMatchObject({
      ok: true,
      output: { 운송장번호: '612345678901', 택배사코드: '0001' },
    });
    expect(sent()).toEqual([
      ['GET', '/api/v2/admin/orders/T-1'],
      ['GET', '/api/v2/admin/orders/T-1/shipments'],
    ]);
  });

  it('reads a product without the owner check', async () => {
    const result = await call('products.get', { 상품번호: 1023 });
    expect(result).toMatchObject({
      ok: true,
      output: { 상품명: '기본 반팔 티셔츠', 판매여부: 'T', 품절여부: 'F' },
    });
    expect(sent()).toEqual([['GET', '/api/v2/admin/products/1023']]);
  });

  it.each([
    [
      'orders.cancel',
      '/api/v2/admin/cancellationrequests',
      { 사유구분: 'A', 사유: '단순 변심' },
      { reason_type: 'A', reason: '단순 변심' },
    ],
    [
      'orders.createReturn',
      '/api/v2/admin/returnrequests',
      { 사유구분: 'K', 사유: '봉제선이 터졌어요', 수거신청: 'T' },
      { reason_type: 'K', reason: '봉제선이 터졌어요', request_pickup: 'T' },
    ],
    [
      'orders.createExchange',
      '/api/v2/admin/exchangerequests',
      { 사유구분: 'E', 사유: '사이즈가 작아요', 수거신청: 'F' },
      { reason_type: 'E', reason: '사이즈가 작아요', request_pickup: 'F' },
    ],
  ])(
    '%s checks the owner and the item state, then sends one item and its quantity',
    async (contractId, path, values, expectedRequest) => {
      const caseId = randomUUID();
      const result = await call(
        contractId,
        { 주문번호: 'T-1', 품목코드: 'T-1-02', 수량: 1, ...values },
        actionKey(caseId),
      );
      expect(result).toMatchObject({
        ok: true,
        output: { 주문번호: 'T-1' },
        owner: { method: 'check', result: 'matched' },
      });
      expect(sent()).toEqual([
        ['GET', '/api/v2/admin/orders/T-1'],
        ['GET', '/api/v2/admin/orders/T-1/items'],
        ['POST', path],
      ]);
      expect(hits[2].body).toMatchObject({
        request: {
          order_id: 'T-1',
          ...expectedRequest,
          items: [{ order_item_code: 'T-1-02', quantity: 1 }],
        },
      });
      expect(await ledgerRows(caseId)).toEqual([{ state: 'succeeded' }]);
    },
  );

  it.each(['orders.cancel', 'orders.createReturn', 'orders.createExchange'])(
    "%s does not send a request for another member's order",
    async (contractId) => {
      const caseId = randomUUID();
      const result = await call(
        contractId,
        {
          주문번호: 'T-2',
          품목코드: 'T-2-01',
          수량: 1,
          사유구분: 'A',
          사유: '단순 변심',
          수거신청: 'F',
        },
        actionKey(caseId),
      );
      expect(result).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { method: 'check', result: 'mismatched' },
      });
      expect(sent()).toEqual([['GET', '/api/v2/admin/orders/T-2']]);
    },
  );

  it('does not send a second return request for an item already in a claim', async () => {
    claimedItems.add('T-1-01');
    const caseId = randomUUID();
    const result = await call(
      'orders.createReturn',
      {
        주문번호: 'T-1',
        품목코드: 'T-1-01',
        수량: 1,
        사유구분: 'A',
        사유: '단순 변심',
        수거신청: 'F',
      },
      actionKey(caseId),
    );
    expect(result).toMatchObject({
      ok: false,
      code: 'SOP_TOOL_ALREADY_APPLIED',
    });
    expect(sent()).toEqual([
      ['GET', '/api/v2/admin/orders/T-1'],
      ['GET', '/api/v2/admin/orders/T-1/items'],
    ]);
    expect(await ledgerRows(caseId)).toEqual([{ state: 'not_executed' }]);
  });

  it('sends nothing when the member ID comes from another mall', async () => {
    const otherMall: Partial<SopToolCall> = {
      principal: {
        userId: MEMBER,
        source: { service: 'cafe24', mallId: 'othermall' },
      },
    };
    for (const [contractId, values] of [
      ['orders.listByCustomer', { 시작일: '2026-12-01', 종료일: '2026-12-12' }],
      ['orders.get', { 주문번호: 'T-1' }],
      ['orders.listItems', { 주문번호: 'T-1' }],
    ] as const) {
      const result = await call(contractId, values, otherMall);
      expect(result).toMatchObject({
        ok: false,
        errorClass: 'auth',
        code: 'SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH',
      });
    }
    expect(hits).toHaveLength(0);
  });

  /** 클레임 요청 셋과 MEMBER 의 배송 전 주문 T-1 에 맞는 입력. 남의 주문이 아니어도 막히는지 본다. */
  const CLAIM_CONTRACTS = [
    'orders.cancel',
    'orders.createReturn',
    'orders.createExchange',
  ] as const;
  const OWN_CLAIM_VALUES = {
    주문번호: 'T-1',
    품목코드: 'T-1-01',
    수량: 1,
    사유구분: 'A',
    사유: '단순 변심',
    수거신청: 'F',
  };

  // SOP 1단계 완료 기준 「소유자 확인 없이 부른 소유자 도구 0건」의 반대 사례(Task CLE-T-240DAP).
  it.each<[string, Partial<SopToolCall>]>([
    [
      'the principal has no member ID source',
      { principal: { userId: MEMBER, source: null } },
    ],
    [
      'the member ID comes from another mall',
      {
        principal: {
          userId: MEMBER,
          source: { service: 'cafe24', mallId: 'othermall' },
        },
      },
    ],
  ])(
    'sends no claim request and starts no ledger row when %s',
    async (_label, overrides) => {
      for (const contractId of CLAIM_CONTRACTS) {
        const caseId = randomUUID();
        const result = await call(contractId, OWN_CLAIM_VALUES, {
          ...actionKey(caseId),
          ...overrides,
        });
        expect(result).toMatchObject({
          ok: false,
          errorClass: 'auth',
          code: 'SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH',
          owner: { required: true, result: null },
          calls: [],
        });
        expect(await ledgerRows(caseId)).toEqual([]);
      }
      expect(hits).toHaveLength(0);
    },
  );

  it('sends no claim request without a principal', async () => {
    for (const contractId of CLAIM_CONTRACTS) {
      const caseId = randomUUID();
      const result = await call(contractId, OWN_CLAIM_VALUES, {
        ...actionKey(caseId),
        principal: null,
      });
      expect(result).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { required: true, result: 'no_principal' },
        calls: [],
      });
      expect(await ledgerRows(caseId)).toEqual([]);
    }
    expect(hits).toHaveLength(0);
  });
});
