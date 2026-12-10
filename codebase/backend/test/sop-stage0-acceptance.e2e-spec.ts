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
  SopActionKey,
  SopToolCall,
  SopToolResult,
} from '../src/modules/sop/tool/sop-tool.types';
import { IntegrationOps } from '../src/nodes/integration/_ops/integration-ops';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * SOP 0단계 완료 확인(NERV Task CLE-T-S6CN57, 스펙 `CLE-SOP-TOOL` 「0단계 완료 확인」, REQ-SOPTOOL-004 · 005).
 *
 * 스펙 절이 정한 시험을 그대로 옮긴다.
 *
 * - 시험용 절차집의 계약 둘(`orders.get` · `orders.createReturn`)은 스펙 절의 YAML 을 글자 그대로 쓴다. 절차집 API 로
 *   YAML 파일을 올려 만들고 승인 API 로 승인한다. 그래서 스펙의 계약이 승인 검증을 통과하는지도 여기서 본다. 개념 체계와
 *   진입 절차는 스펙 절에 없고 승인에 필요해서 이 시험이 가장 작게 채운다.
 * - 가짜 HTTP 쇼핑몰은 `A-100` 을 고객 `c-1` 의 주문으로, `B-200` 을 고객 `c-2` 의 주문으로 돌려주고 `X-404` 에는 404 를 준다.
 *   이 러너 프로세스의 loopback 에 띄우고 받은 요청을 모두 적는다. 외부 네트워크와 실제 쇼핑몰은 쓰지 않는다.
 * - 실행기는 실제 Postgres · 실제 실행 층(`IntegrationOps`) · 실제 호출 원장으로 조립한다. 가짜 쇼핑몰이 로컬 주소라서
 *   사설망 차단 허용 설정(`ALLOW_PRIVATE_HOST_TARGETS`)을 이 프로세스에서만 켠다.
 *
 * 실행기의 세부 동작(경로 인코딩 · 동시 호출 · 5xx 쓰기 등)은 `sop-tool-executor.e2e-spec.ts` 가 본다. 이 파일은 0단계를
 * 끝내는 조건만 본다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

/** 스펙 절의 계약 둘. `tools:` 아래는 스펙 본문과 같다. */
const STAGE0_BOOK_YAML = `formatVersion: 1
ontology:
  classes:
    - id: 주문
      anchorable: true
      identifier: 주문번호
      owner: customerId
      properties: [주문번호, customerId]
procedures:
  - id: order_status
    label: 주문 조회
    entry: true
    semanticCondition: 고객이 주문 상태를 묻는다
    terminal: true
tools:
  - id: orders.get
    type: read
    access: owner
    owner: { class: 주문, via: customerId }
    requiredRoles: [customer]
    input: { 주문번호: { kind: string } }
    output: { 주문번호: { kind: string }, 상태: { kind: string }, 금액: { kind: number } }
    binding:
      service: http
      method: GET
      path: /orders/{orderNo}
      params: { path: { orderNo: $input.주문번호 } }
      responseExample: { orderNo: A-100, customerId: c-1, status: delivered, amount: 32000 }
      output: { 주문번호: orderNo, 상태: status, 금액: amount }
      owner: { path: customerId }
  - id: orders.createReturn
    type: create
    access: owner
    owner: { class: 주문, via: customerId }
    requiredRoles: [customer]
    input: { 주문번호: { kind: string } }
    output: { 접수번호: { kind: string } }
    binding:
      service: http
      method: POST
      path: /orders/{orderNo}/returns
      params: { path: { orderNo: $input.주문번호 }, body: { reason: customer_request } }
      responseExample: { returnId: R-1 }
      output: { 접수번호: returnId }
      owner: { check: orders.get, params: { 주문번호: $input.주문번호 } }
`;

interface Hit {
  method: string;
  url: string;
  authorization: string | undefined;
  idempotencyKey: string | undefined;
  body: string;
}

interface FakeShop {
  server: Server;
  hits: Hit[];
  origin: string;
}

/**
 * 가짜 HTTP 쇼핑몰. 서버 자격 증명만 보는 API 처럼 누구의 주문이든 돌려준다. 소유자는 실행기가 응답의 `customerId` 로
 * 확인한다. 반품 접수는 받을 때마다 새 접수번호(`R-1`, `R-2` …)를 준다. 그래서 같은 접수번호가 다시 오면 다시 보낸 것이
 * 아니라 기록을 재생한 것이다.
 */
function startFakeShop(): Promise<FakeShop> {
  const hits: Hit[] = [];
  const orders: Record<
    string,
    { customerId: string; status: string; amount: number }
  > = {
    'A-100': { customerId: 'c-1', status: 'delivered', amount: 32000 },
    'B-200': { customerId: 'c-2', status: 'shipped', amount: 15000 },
  };
  let returnSeq = 0;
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
      const { pathname } = new URL(req.url ?? '/', 'http://shop.local');
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      const lookup = /^\/orders\/([^/]+)$/.exec(pathname);
      if (req.method === 'GET' && lookup) {
        const orderNo = decodeURIComponent(lookup[1]);
        const order = orders[orderNo];
        if (!order) {
          send(404, { error: 'order not found' });
          return;
        }
        send(200, { orderNo, ...order });
        return;
      }
      const returns = /^\/orders\/([^/]+)\/returns$/.exec(pathname);
      if (req.method === 'POST' && returns) {
        const orderNo = decodeURIComponent(returns[1]);
        if (!orders[orderNo]) {
          send(404, { error: 'order not found' });
          return;
        }
        returnSeq += 1;
        send(201, { returnId: `R-${returnSeq}` });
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

/** 결과에서 runner 가 고객 응답을 고를 때 보는 실패 필드만 남긴다. 「없는 주문과 같은 결과」를 견줄 때 쓴다. */
function visibleFailure(result: SopToolResult) {
  if (result.ok) {
    throw new Error(`expected failure, got ${JSON.stringify(result)}`);
  }
  return {
    ok: result.ok,
    errorClass: result.errorClass,
    code: result.code,
    message: result.message,
    sourceCode: result.sourceCode,
    retryAfterMs: result.retryAfterMs,
  };
}

describe('SOP 0단계 완료 확인 — 가짜 HTTP 쇼핑몰 (e2e)', () => {
  let db: Client;
  let ds: DataSource;
  let shop: FakeShop;
  let executor: SopToolExecutor;
  let workspaceId: string;
  let bookVersionId: string;
  let integrationId: string;
  let workflowId: string;
  let executionId: string;
  let nodeId: string;
  const previousAllow = process.env.ALLOW_PRIVATE_HOST_TARGETS;

  /** 스펙 절의 YAML 로 절차집을 만들고 승인 API 로 승인한다. 승인 버전 ID 를 돌려준다. */
  async function approveStage0Book(token: string): Promise<string> {
    const as = (req: request.Test) =>
      req
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', workspaceId);
    // 승인은 워크스페이스 기본 임베딩 설정을 쓴다. e2e 백엔드는 LLM 스텁 모드라 키는 쓰이지 않는다.
    const config = await as(request(BASE_URL).post('/api/model-configs')).send({
      kind: 'embedding',
      provider: 'openai',
      name: uniqueName('stage0-embed'),
      apiKey: 'sk-stage0-embed-key',
      defaultModel: 'text-embedding-3-small',
      dimension: 3,
      isDefault: true,
    });
    expect(config.status).toBe(201);

    const created = await as(
      request(BASE_URL).post('/api/procedure-books'),
    ).send({
      name: uniqueName('stage0-book').slice(0, 100),
      files: [{ name: 'stage0.yaml', content: STAGE0_BOOK_YAML }],
    });
    expect(created.status).toBe(201);
    const book = created.body.data as {
      id: string;
      draft: { revision: number };
    };

    const approved = await as(
      request(BASE_URL).post(`/api/procedure-books/${book.id}/approve`),
    ).send({ expectedRevision: book.draft.revision });
    expect(approved.status).toBe(201);
    const version = approved.body.data as {
      versionId: string;
      warnings: unknown[];
      services: string[];
    };
    // 스펙의 계약이 승인 검증을 경고 없이 통과한다.
    expect(version.warnings).toEqual([]);
    expect(version.services).toEqual(['http']);
    return version.versionId;
  }

  beforeAll(async () => {
    process.env.ALLOW_PRIVATE_HOST_TARGETS = 'true';
    shop = await startFakeShop();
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
      uniqueEmail('sop-stage0'),
      db,
    );
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOPSTAGE0'),
    );
    bookVersionId = await approveStage0Book(owner.accessToken);

    const wf = await request(BASE_URL)
      .post('/api/workflows')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: uniqueName('sop-stage0-wf') });
    expect(wf.status).toBe(201);
    workflowId = wf.body.data.id as string;
    executionId = randomUUID();
    await db.query(
      `INSERT INTO execution (id, workflow_id, status, started_at) VALUES ($1, $2, 'running', NOW())`,
      [executionId, workflowId],
    );
    // 활동 로그의 node_execution_id 는 FK 다. 실제 SOP 노드처럼 노드 행을 두고 호출마다 노드 실행 행을 만든다.
    const node = await db.query<{ id: string }>(
      `INSERT INTO node (id, workflow_id, type, category, label, config, position_x, position_y, created_at, updated_at)
       VALUES ($1, $2, 'manual_trigger', 'trigger', 'sop', '{}'::jsonb, 0, 0, NOW(), NOW()) RETURNING id`,
      [randomUUID(), workflowId],
    );
    nodeId = node.rows[0].id;

    // 통합 행은 이 프로세스가 넣고 이 프로세스의 실행 층이 읽는다. 자격 증명 암호화 키가 서버와 달라도 맞는다.
    const integrationRepo = ds.getRepository(Integration);
    const saved = await integrationRepo.save(
      integrationRepo.create({
        workspaceId,
        serviceType: 'http',
        name: uniqueName('stage0-shop'),
        authType: 'bearer_token',
        credentials: { base_url: shop.origin, token: 'shop-token' },
        scope: 'organization',
        status: 'connected',
        createdBy: owner.userId,
      }),
    );
    integrationId = saved.id;

    // 이 시험이 쓰는 경로(통합 조회 · 자격 증명 복호화)는 저장소 셋과 DataSource 만 쓴다.
    // 나머지 의존성은 호출되지 않으므로 이름을 붙인 빈 객체로 둔다. 생성자 인자 순서:
    // integrationRepository, usageLogRepository, nodeRepository, workspacesService, oauthService,
    // auditLogsService, mcpTestConnection, integrationCacheBus, dataSource, actionRequiredNotifier
    const unusedWorkspacesService = {} as never;
    const unusedOauthService = {} as never;
    const unusedAuditLogsService = {} as never;
    const unusedMcpTestConnection = {} as never;
    const unusedIntegrationCacheBus = {} as never;
    const unusedActionRequiredNotifier = {} as never;
    const integrationsService = new IntegrationsService(
      integrationRepo,
      ds.getRepository(IntegrationUsageLog),
      ds.getRepository(Node),
      unusedWorkspacesService,
      unusedOauthService,
      unusedAuditLogsService,
      unusedMcpTestConnection,
      unusedIntegrationCacheBus,
      ds,
      unusedActionRequiredNotifier,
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
  }, 120_000);

  afterAll(async () => {
    if (previousAllow === undefined) {
      delete process.env.ALLOW_PRIVATE_HOST_TARGETS;
    } else {
      process.env.ALLOW_PRIVATE_HOST_TARGETS = previousAllow;
    }
    if (shop?.server) await new Promise((r) => shop.server.close(r));
    if (ds?.isInitialized) await ds.destroy();
    if (db) await db.end();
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

  function actionKey(pendingActionId: string): SopActionKey {
    return {
      executionId,
      nodeId: 'sop-node',
      caseId: 'case-1',
      pendingActionId,
    };
  }

  /** principal `c-1`(또는 준 값)이 주문번호 하나로 계약을 부르는 호출. */
  async function call(
    contractId: 'orders.get' | 'orders.createReturn',
    orderNo: string,
    overrides: Partial<SopToolCall> = {},
  ): Promise<SopToolCall> {
    return {
      workspaceId,
      bookVersionId,
      contractId,
      args: { 주문번호: { value: orderNo, source: 'user' } },
      principal: { userId: 'c-1', source: null },
      connections: { http: { integrationId, fromExpression: false } },
      dryRun: false,
      signal: new AbortController().signal,
      nodeExecutionId: await newNodeExecution(),
      workflowId,
      nodeId: 'sop-node',
      ...overrides,
    };
  }

  async function usageLogs(nodeExecutionId: string) {
    const rows = await db.query<{ status: string; api_method: string }>(
      `SELECT status, api_method FROM integration_usage_log WHERE node_execution_id = $1`,
      [nodeExecutionId],
    );
    return rows.rows;
  }

  async function ledgerRows(key: SopActionKey) {
    const rows = await db.query<{ state: string; output: unknown }>(
      `SELECT state, output FROM sop_tool_call WHERE workspace_id = $1 AND action_key = $2`,
      [
        workspaceId,
        JSON.stringify([
          key.executionId,
          key.nodeId,
          key.caseId,
          key.pendingActionId,
        ]),
      ],
    );
    return rows.rows;
  }

  const sent = () => shop.hits.map((h) => `${h.method} ${h.url}`);

  it('본인 주문 조회: GET 한 번, 계약 출력 필드 셋만, 소유자 일치, 활동 로그 한 줄 (REQ-SOPTOOL-004)', async () => {
    const c = await call('orders.get', 'A-100');
    const result = await executor.call(c);

    expect(result).toMatchObject({
      ok: true,
      replayed: false,
      effect: 'read',
      dryRun: false,
      owner: { required: true, method: 'path', result: 'matched' },
      calls: [
        {
          purpose: 'main',
          contractId: 'orders.get',
          service: 'http',
          operation: 'GET /orders/{orderNo}',
          outcome: 'response',
          status: 200,
        },
      ],
    });
    if (!result.ok) throw new Error('unreachable');
    // 응답의 customerId 는 계약 출력이 아니어서 옮기지 않는다.
    expect(result.output).toEqual({
      주문번호: 'A-100',
      상태: 'delivered',
      금액: 32000,
    });
    expect(Object.keys(result.output)).toHaveLength(3);

    // 실행 층이 연결의 base_url 에 경로를 잇고 자격 증명을 붙여 한 번 보냈다.
    expect(shop.hits).toHaveLength(1);
    expect(shop.hits[0]).toMatchObject({
      method: 'GET',
      url: '/orders/A-100',
      authorization: 'Bearer shop-token',
      idempotencyKey: undefined,
    });
    expect(await usageLogs(c.nodeExecutionId)).toEqual([
      { status: 'success', api_method: 'GET' },
    ]);
  });

  it('다른 회원의 주문 조회: 출력 없이 없는 주문(X-404)과 같은 not_found (REQ-SOPTOOL-005)', async () => {
    const other = await executor.call(await call('orders.get', 'B-200'));
    const missing = await executor.call(await call('orders.get', 'X-404'));

    expect(other).toMatchObject({
      ok: false,
      errorClass: 'not_found',
      owner: { required: true, method: 'path', result: 'mismatched' },
    });
    for (const r of [other, missing]) {
      expect(r).not.toHaveProperty('output');
    }
    expect(visibleFailure(other)).toEqual(visibleFailure(missing));
    expect(sent()).toEqual(['GET /orders/B-200', 'GET /orders/X-404']);
  });

  it('다른 회원의 주문 반품 접수: 사전 조회 GET 만 가고 POST · 호출 기록 없이 not_found (REQ-SOPTOOL-005)', async () => {
    const otherKey = actionKey('p-return-other');
    const missingKey = actionKey('p-return-missing');
    const other = await executor.call(
      await call('orders.createReturn', 'B-200', { actionKey: otherKey }),
    );

    expect(other).toMatchObject({
      ok: false,
      errorClass: 'not_found',
      effect: 'create',
      owner: { required: true, method: 'check', result: 'mismatched' },
      calls: [
        {
          purpose: 'owner_check',
          contractId: 'orders.get',
          operation: 'GET /orders/{orderNo}',
          outcome: 'response',
          status: 200,
        },
      ],
    });
    expect(sent()).toEqual(['GET /orders/B-200']);
    expect(await ledgerRows(otherKey)).toEqual([]);

    // 없는 주문의 반품 접수와도 고객이 보는 결과가 같다.
    const missing = await executor.call(
      await call('orders.createReturn', 'X-404', { actionKey: missingKey }),
    );
    expect(visibleFailure(other)).toEqual(visibleFailure(missing));
    expect(sent()).toEqual(['GET /orders/B-200', 'GET /orders/X-404']);
    expect(await ledgerRows(missingKey)).toEqual([]);
  });

  it('principal 없는 주문 조회: 요청 없이 not_found', async () => {
    const result = await executor.call(
      await call('orders.get', 'A-100', { principal: null }),
    );

    expect(result).toMatchObject({
      ok: false,
      errorClass: 'not_found',
      owner: { result: 'no_principal' },
      calls: [],
    });
    expect(result).not.toHaveProperty('output');
    expect(shop.hits).toHaveLength(0);
  });

  it('본인 주문 반품 접수를 같은 실행 키로 두 번: POST 는 한 번, 두 번째는 replayed', async () => {
    const key = actionKey('p-return-own');
    const first = await executor.call(
      await call('orders.createReturn', 'A-100', { actionKey: key }),
    );
    const second = await executor.call(
      await call('orders.createReturn', 'A-100', { actionKey: key }),
    );

    // 접수번호는 가짜 쇼핑몰의 호출 순서에 따라 정해지므로 값을 박지 않고 첫 응답과 같은지 본다.
    const receipt = (first as { output?: Record<string, unknown> }).output;
    expect(receipt).toEqual({ 접수번호: expect.any(String) });

    expect(first).toMatchObject({
      ok: true,
      replayed: false,
      effect: 'create',
      output: receipt,
      owner: { method: 'check', result: 'matched' },
    });
    expect(second).toMatchObject({
      ok: true,
      replayed: true,
      output: receipt,
    });

    const posts = shop.hits.filter((h) => h.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      url: '/orders/A-100/returns',
      authorization: 'Bearer shop-token',
      idempotencyKey: idempotencyKeyOf(key),
    });
    expect(JSON.parse(posts[0].body)).toEqual({ reason: 'customer_request' });
    expect(await ledgerRows(key)).toMatchObject([
      { state: 'succeeded', output: receipt },
    ]);
  });
});
