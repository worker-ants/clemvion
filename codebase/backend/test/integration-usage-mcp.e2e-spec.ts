import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * e2e: 통합(Integration) 사용처 추적이 직접 참조(node.config.integrationId) ∪
 * MCP 참조(AI Agent node.config.mcpServers[].integrationId) ∪ SOP 에이전트 연결 참조
 * (sop_agent node.config.connections.<서비스 유형>) 합집합을 실 PostgreSQL
 * 의 jsonb `@>` containment + CASE 분기로 정확히 산출하는지 검증한다.
 * (CLE-INT-MANAGE-RUN 「사용처 추적과 삭제 차단」 — usageKind 'direct'|'mcp'|'connection',
 * REQ-INTMGMT-017 · 018).
 *
 * 단위테스트(integrations.service.spec.ts)는 QueryBuilder mock 이라 `@>` containment
 * 와 CASE 식 자체를 실행하지 못한다. 이 핵심 SQL 동작은 실 PG 에서만 검증 가능하므로
 * 본 e2e 가 그 책임을 진다:
 *   - 직접 참조 노드 A → usageKind='direct'
 *   - MCP 참조 노드 B (AI Agent) → usageKind='mcp'
 *   - 무관한 통합 id 만 가진 노드 C → false-positive 미포함
 *   - DELETE 가 MCP-only 참조만 있어도 409 INTEGRATION_IN_USE 로 차단
 *
 * MCP 도구 호출의 인증 실패 기록(CLE-T-184JJD)도 여기서 본다. e2e 에는 LLM 과 MCP 모의 서버가 없어서 실행 엔진의 MCP 도구
 * 프로바이더가 넘기는 값과 같은 기록을 test-hook(`POST /integrations/:id/_test/mcp-auth-failure`, NODE_ENV=test ·
 * E2E_TEST_HOOKS=1 일 때만 열린다)으로 남긴다. 단위 테스트는 저장소 mock 이라 조건부 UPDATE(이미 `error(auth_failed)` 인
 * 행 제외)의 영향 행 수와 알림 행 저장을 실제로 돌리지 못한다:
 *   - 연결됨 통합이 바뀌면 `error(auth_failed)` 가 되고 조치 필요 알림이 한 건 생긴다
 *   - 다른 사유로 `error` 인 통합도 `auth_failed` 로 바뀌고 알림이 한 건 생긴다(REQ-INTSTAT-011)
 *   - 이미 `error(auth_failed)` 인 통합은 알림을 만들지 않는다. 마지막 오류만 고친다
 *   - 같은 통합에 기록이 동시에 여러 건 들어와도 알림은 한 건이다
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

interface UsageNode {
  id: string;
  label: string;
  type: string;
  usageKind: 'direct' | 'mcp' | 'connection';
}
interface UsageWorkflow {
  workflowId: string;
  workflowName: string;
  isActive: boolean;
  nodes: UsageNode[];
}

describe('Integration usage tracking — direct ∪ MCP ∪ SOP connection (e2e)', () => {
  let db: Client;
  let token: string;
  let workspaceId: string;
  let userId: string;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(BASE_URL, uniqueEmail('usagemcp'), db);
    token = owner.accessToken;
    userId = owner.userId;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      token,
      uniqueName('USAGEMCP'),
    );
  }, 60_000);

  afterAll(async () => {
    if (db) await db.end();
  });

  /** http api_key 통합 1건 생성 (REST 경로). 생성된 integration id 반환. */
  async function createIntegration(name: string): Promise<string> {
    const res = await request(BASE_URL)
      .post('/api/integrations')
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId)
      .send({
        serviceType: 'http',
        name,
        authType: 'api_key',
        credentials: {
          base_url: 'https://api.example.com',
          location: 'header',
          key_name: 'X-Api-Key',
          value: 'secret',
        },
        scope: 'personal',
      });
    expect(res.status).toBe(201);
    return (res.body.data as { id: string }).id;
  }

  /** workflow 1건 INSERT. 생성된 workflow id 반환. */
  async function insertWorkflow(name: string): Promise<string> {
    const row = await db.query<{ id: string }>(
      `INSERT INTO workflow (workspace_id, name, is_active, created_by)
         VALUES ($1, $2, true, $3)
         RETURNING id`,
      [workspaceId, name, userId],
    );
    return row.rows[0].id;
  }

  /** node 1건 INSERT (config 는 jsonb). 생성된 node id 반환. */
  async function insertNode(
    workflowId: string,
    type: string,
    category: string,
    label: string,
    config: Record<string, unknown>,
  ): Promise<string> {
    const row = await db.query<{ id: string }>(
      `INSERT INTO node (workflow_id, type, category, label, config)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         RETURNING id`,
      [workflowId, type, category, label, JSON.stringify(config)],
    );
    return row.rows[0].id;
  }

  async function getUsages(integrationId: string): Promise<UsageWorkflow[]> {
    const res = await request(BASE_URL)
      .get(`/api/integrations/${integrationId}/usages`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(res.status).toBe(200);
    return (res.body.data as UsageWorkflow[]) ?? [];
  }

  it('A. tracks both direct (config.integrationId) and MCP (mcpServers[].integrationId) references, excluding unrelated nodes', async () => {
    const intId = await createIntegration(uniqueName('usage-tracked'));
    const otherIntId = await createIntegration(uniqueName('usage-unrelated'));
    const workflowId = await insertWorkflow(uniqueName('WF-usage'));

    // 노드 A: 직접 참조
    const nodeA = await insertNode(
      workflowId,
      'http-request',
      'integration',
      'Direct HTTP',
      { integrationId: intId },
    );
    // 노드 B: AI Agent MCP 참조
    const nodeB = await insertNode(workflowId, 'ai-agent', 'ai', 'AI Agent', {
      mcpServers: [{ integrationId: intId, enabledTools: [] }],
    });
    // 노드 C: 무관한 통합 id 만 MCP 참조 → false-positive 미포함 검증
    const nodeC = await insertNode(
      workflowId,
      'ai-agent',
      'ai',
      'AI Agent (other)',
      { mcpServers: [{ integrationId: otherIntId, enabledTools: [] }] },
    );

    const usages = await getUsages(intId);
    const allNodes = usages.flatMap((w) => w.nodes);
    const byId = new Map(allNodes.map((n) => [n.id, n]));

    // @> containment + CASE 의 실 PG 동작 검증.
    expect(byId.get(nodeA)?.usageKind).toBe('direct');
    expect(byId.get(nodeB)?.usageKind).toBe('mcp');
    expect(byId.has(nodeC)).toBe(false);
    expect(allNodes).toHaveLength(2);
  }, 30_000);

  it('B. blocks DELETE with 409 INTEGRATION_IN_USE even when only an MCP reference exists', async () => {
    const intId = await createIntegration(uniqueName('usage-mcponly'));
    const workflowId = await insertWorkflow(uniqueName('WF-mcponly'));
    // MCP-only 참조 (직접 참조 노드 없음)
    await insertNode(workflowId, 'ai-agent', 'ai', 'AI Agent only', {
      mcpServers: [{ integrationId: intId, enabledTools: [] }],
    });

    // 사전 확인: 사용처가 MCP 1건으로 잡혀야 한다.
    const usages = await getUsages(intId);
    const mcpNodes = usages.flatMap((w) => w.nodes);
    expect(mcpNodes).toHaveLength(1);
    expect(mcpNodes[0].usageKind).toBe('mcp');

    const del = await request(BASE_URL)
      .delete(`/api/integrations/${intId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(del.status).toBe(409);
    // GlobalExceptionFilter 가 nested `{ error: { code, message } }` 로 직렬화한다.
    expect(del.body.error?.code).toBe('INTEGRATION_IN_USE');
  }, 30_000);

  it('C. direct precedence (spec §7.1) and multi-entry mcpServers matched by real-PG @>/CASE', async () => {
    const intId = await createIntegration(uniqueName('usage-prec'));
    const otherIntId = await createIntegration(uniqueName('usage-prec-other'));
    const workflowId = await insertWorkflow(uniqueName('WF-prec'));

    // 노드 BOTH: 직접 참조와 MCP 참조에 동시 해당.
    // spec §7.1 — direct 우선. 실 PG 의 CASE(WHEN ->>'integrationId'=id THEN 'direct'
    // ELSE 'mcp') 가 단일 row 를 'direct' 로 반환해야 하며, OR 두 조건 모두 매칭해도
    // 노드가 중복(2건)으로 나오지 않아야 한다 (innerJoin + 단일 node row).
    const nodeBoth = await insertNode(
      workflowId,
      'ai-agent',
      'ai',
      'AI Agent (direct + mcp)',
      {
        integrationId: intId,
        mcpServers: [{ integrationId: intId, enabledTools: [] }],
      },
    );

    // 노드 MULTI: mcpServers 배열의 2번째 항목이 대상. `@>` containment 가
    // 인덱스 0 뿐 아니라 임의 위치 항목을 매칭하는지 실 PG 로 검증.
    const nodeMulti = await insertNode(
      workflowId,
      'ai-agent',
      'ai',
      'AI Agent (multi mcp)',
      {
        mcpServers: [
          { integrationId: otherIntId, enabledTools: [] },
          { integrationId: intId, enabledTools: ['x'] },
        ],
      },
    );

    const usages = await getUsages(intId);
    const allNodes = usages.flatMap((w) => w.nodes);
    const byId = new Map(allNodes.map((n) => [n.id, n]));

    // direct 우선: 양쪽 매칭 노드는 단일 'direct' 항목으로만 나타난다 (중복 없음).
    const bothOccurrences = allNodes.filter((n) => n.id === nodeBoth);
    expect(bothOccurrences).toHaveLength(1);
    expect(byId.get(nodeBoth)?.usageKind).toBe('direct');

    // 배열 비-0 인덱스 매칭 → 'mcp'.
    expect(byId.get(nodeMulti)?.usageKind).toBe('mcp');

    expect(allNodes).toHaveLength(2);
  }, 30_000);

  it('G. tracks SOP agent config.connections references as connection, per service-type key, on sop_agent nodes only (REQ-INTMGMT-017 · 018)', async () => {
    const intId = await createIntegration(uniqueName('usage-sop'));
    const otherIntId = await createIntegration(uniqueName('usage-sop-other'));
    const workflowId = await insertWorkflow(uniqueName('WF-sop'));

    // 노드 S1: http 키로 대상 통합을 고른 SOP 에이전트 → 'connection'
    const nodeHttp = await insertNode(
      workflowId,
      'sop_agent',
      'ai',
      'SOP (http)',
      {
        connections: { http: intId },
      },
    );
    // 노드 S2: 첫 키가 아닌 makeshop 키가 대상이다. 키마다 containment 로 찾는지 본다 → 'connection'
    const nodeMakeshop = await insertNode(
      workflowId,
      'sop_agent',
      'ai',
      'SOP (makeshop)',
      { connections: { cafe24: otherIntId, makeshop: intId } },
    );
    // 노드 S3: MCP 참조와 연결 참조에 함께 걸리면 'mcp' 가 앞선다(REQ-INTMGMT-018)
    const nodeMcpFirst = await insertNode(
      workflowId,
      'sop_agent',
      'ai',
      'SOP (mcp + connection)',
      {
        mcpServers: [{ integrationId: intId, enabledTools: [] }],
        connections: { http: intId },
      },
    );
    // 노드 X: sop_agent 가 아닌 노드의 connections 는 보지 않는다
    const nodeOtherType = await insertNode(
      workflowId,
      'http_request',
      'integration',
      'HTTP with stray connections',
      { connections: { http: intId } },
    );
    // 노드 S4: 다른 통합만 고른 SOP 에이전트는 잡히지 않는다
    const nodeUnrelated = await insertNode(
      workflowId,
      'sop_agent',
      'ai',
      'SOP (other)',
      { connections: { http: otherIntId } },
    );

    // 노드 S5: 서로 다른 키가 같은 통합을 가리켜도 노드는 한 행으로만 나온다
    const nodeMultiKey = await insertNode(
      workflowId,
      'sop_agent',
      'ai',
      'SOP (multi key)',
      { connections: { http: intId, makeshop: intId } },
    );
    // 참고: sop_agent 스키마에는 `config.integrationId` 가 없어서 direct + connection 조합은 만들지 않는다.

    const usages = await getUsages(intId);
    const allNodes = usages.flatMap((w) => w.nodes);
    const byId = new Map(allNodes.map((n) => [n.id, n]));

    expect(byId.get(nodeMultiKey)?.usageKind).toBe('connection');
    expect(allNodes.filter((n) => n.id === nodeMultiKey)).toHaveLength(1);
    expect(byId.get(nodeHttp)?.usageKind).toBe('connection');
    expect(byId.get(nodeMakeshop)?.usageKind).toBe('connection');
    expect(byId.get(nodeMcpFirst)?.usageKind).toBe('mcp');
    expect(byId.has(nodeOtherType)).toBe(false);
    expect(byId.has(nodeUnrelated)).toBe(false);
    expect(allNodes).toHaveLength(4);
  }, 30_000);

  it('H. blocks DELETE with 409 INTEGRATION_IN_USE when only an SOP agent connection reference exists (REQ-INTMGMT-017)', async () => {
    const intId = await createIntegration(uniqueName('usage-sop-only'));
    const workflowId = await insertWorkflow(uniqueName('WF-sop-only'));
    await insertNode(workflowId, 'sop_agent', 'ai', 'SOP only', {
      connections: { cafe24: intId },
    });

    const usages = await getUsages(intId);
    const nodes = usages.flatMap((w) => w.nodes);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].usageKind).toBe('connection');

    const del = await request(BASE_URL)
      .delete(`/api/integrations/${intId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(del.status).toBe(409);
    expect(del.body.error?.code).toBe('INTEGRATION_IN_USE');
  }, 30_000);

  describe('MCP 인증 실패 기록과 조치 필요 알림 (CLE-T-184JJD)', () => {
    /** 사용 기록 행의 외래 키(workflow · node_execution)를 채우는 실행 한 건. */
    async function insertNodeExecution(): Promise<{
      workflowId: string;
      nodeExecutionId: string;
    }> {
      const workflowId = await insertWorkflow(uniqueName('WF-mcpauth'));
      const nodeId = await insertNode(
        workflowId,
        'ai-agent',
        'ai',
        'Agent',
        {},
      );
      const executionId = randomUUID();
      await db.query(
        `INSERT INTO execution (id, workflow_id, status, started_at)
           VALUES ($1, $2, 'completed', NOW())`,
        [executionId, workflowId],
      );
      const nodeExecutionId = randomUUID();
      await db.query(
        `INSERT INTO node_execution (id, execution_id, node_id, status, started_at)
           VALUES ($1, $2, $3, 'completed', NOW())`,
        [nodeExecutionId, executionId, nodeId],
      );
      return { workflowId, nodeExecutionId };
    }

    function reportMcpAuthFailure(
      integrationId: string,
      ids: { workflowId: string; nodeExecutionId: string },
    ) {
      return request(BASE_URL)
        .post(`/api/integrations/${integrationId}/_test/mcp-auth-failure`)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', workspaceId)
        .send(ids);
    }

    async function stateOf(integrationId: string): Promise<{
      status: string;
      statusReason: string | null;
      lastError: { code?: string } | null;
    }> {
      const res = await request(BASE_URL)
        .get(`/api/integrations/${integrationId}`)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', workspaceId);
      expect(res.status).toBe(200);
      return res.body.data as {
        status: string;
        statusReason: string | null;
        lastError: { code?: string } | null;
      };
    }

    async function actionRequiredCount(integrationId: string): Promise<number> {
      const row = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM notification
          WHERE resource_id = $1 AND type = 'integration_action_required'`,
        [integrationId],
      );
      return row.rows[0].n;
    }

    it('D. 연결됨 통합은 error(auth_failed) 로 바뀌고 소유자에게 조치 필요 알림이 한 건 간다', async () => {
      const intId = await createIntegration(uniqueName('mcpauth-flip'));
      const ids = await insertNodeExecution();

      const res = await reportMcpAuthFailure(intId, ids);
      expect(res.status).toBe(202);

      const state = await stateOf(intId);
      expect(state.status).toBe('error');
      expect(state.statusReason).toBe('auth_failed');
      expect(state.lastError?.code).toBe('MCP_AUTH_FAILED');

      const rows = await db.query<{ user_id: string; title: string }>(
        `SELECT user_id, title FROM notification
          WHERE resource_id = $1 AND type = 'integration_action_required'`,
        [intId],
      );
      expect(rows.rows).toEqual([
        { user_id: userId, title: 'Integration disconnected' },
      ]);
    }, 30_000);

    it('E. 다른 사유로 error 인 통합도 auth_failed 로 바뀌고 알림이 한 건 간다 (REQ-INTSTAT-011)', async () => {
      const intId = await createIntegration(uniqueName('mcpauth-reason'));
      // 네트워크 실패로 먼저 error 가 된 통합. 그 전이 알림은 제목이 달라 24시간 중복 방지와 섞이지 않는다.
      await db.query(
        `UPDATE integration SET status = 'error', status_reason = 'network' WHERE id = $1`,
        [intId],
      );
      const ids = await insertNodeExecution();

      const res = await reportMcpAuthFailure(intId, ids);
      expect(res.status).toBe(202);

      const state = await stateOf(intId);
      expect(state.status).toBe('error');
      expect(state.statusReason).toBe('auth_failed');
      expect(state.lastError?.code).toBe('MCP_AUTH_FAILED');
      expect(await actionRequiredCount(intId)).toBe(1);
    }, 30_000);

    it('E2. 이미 error(auth_failed) 인 통합은 알림을 만들지 않고 마지막 오류만 고친다', async () => {
      const intId = await createIntegration(uniqueName('mcpauth-already'));
      await db.query(
        `UPDATE integration SET status = 'error', status_reason = 'auth_failed' WHERE id = $1`,
        [intId],
      );
      const ids = await insertNodeExecution();

      const res = await reportMcpAuthFailure(intId, ids);
      expect(res.status).toBe(202);

      const state = await stateOf(intId);
      expect(state.status).toBe('error');
      expect(state.statusReason).toBe('auth_failed');
      expect(state.lastError?.code).toBe('MCP_AUTH_FAILED');
      expect(await actionRequiredCount(intId)).toBe(0);
    }, 30_000);

    it('F. 같은 통합에 기록이 동시에 여러 건 들어와도 알림은 한 건이다', async () => {
      // 24시간 중복 방지(`hasRecentByResource`)는 조회 뒤 삽입이라 그 자체로는 경합을 못 막는다. 요청이 많을수록 조건부 UPDATE
      // (`affected` 판정)를 일반 update 로 되돌렸을 때 알림이 둘 이상 생겨 이 케이스가 실패한다.
      // 12건은 백엔드 DB 풀(기본 10)보다 많아 요청이 실제로 겹치게 하는 값이다. 제한 시간은 12건 직렬 처리 여유를 둔 값이다.
      const CONCURRENT = 12;
      const idList = await Promise.all(
        Array.from({ length: CONCURRENT }, () => insertNodeExecution()),
      );
      const intId = await createIntegration(uniqueName('mcpauth-race'));

      const results = await Promise.all(
        idList.map((ids) => reportMcpAuthFailure(intId, ids)),
      );
      expect(results.map((r) => r.status)).toEqual(Array(CONCURRENT).fill(202));

      expect((await stateOf(intId)).statusReason).toBe('auth_failed');
      expect(await actionRequiredCount(intId)).toBe(1);
    }, 60_000);
  });
});
