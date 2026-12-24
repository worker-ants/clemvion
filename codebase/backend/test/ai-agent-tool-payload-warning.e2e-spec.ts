import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import {
  assertMatchesContract,
  contractForDto,
} from '../src/shared/testing/response-contract';
import { IntegrationDto } from '../src/modules/integrations/dto/responses/integration-response.dto';
import {
  CanvasSaveResultDto,
  RestoreVersionResultDto,
} from '../src/modules/workflows/dto/responses/workflow-response.dto';

/**
 * e2e: AI 에이전트 노드의 도구 정의 payload 예산 경고(`ai_agent:tool-payload-budget`)가 실 인프라(HTTP → WorkflowsService
 * → PG 통합 조회 → 자격 증명 복호화 → 정적 도구 카탈로그 재현 → 예산 판정)를 거쳐 그래프 경고 조회와 캔버스 저장 · 버전
 * 복원 응답에 실리는지 본다. 단위 테스트는 통합 repository 를 mock 하므로 실제 DB 조회와 평가기 등록을 확인하지 못한다.
 *
 * 근거: [AI 에이전트 노드 — 도구와 조건](CLE-NODE-AGENT-TOOLS) 「도구 정의 크기 예산」, [그래프 경고 규칙](CLE-WF-WARN).
 *
 * MakeShop 정적 카탈로그는 기본 개수 상한(128)을 넘으므로 연결된 MakeShop 통합을 쓰는 노드에는 기본 예산으로도 늘 경고가
 * 뜬다. strict 저장은 기본이 꺼짐이라 심각도는 `warning` 이고 저장을 막지 않는다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const RULE_ID = 'ai_agent:tool-payload-budget';

interface GraphWarning {
  ruleId: string;
  severity: 'error' | 'warning';
  nodeId: string;
  message: string;
  params?: Record<string, string | number>;
}
interface GraphWarningsResponse {
  results: GraphWarning[];
  hasError: boolean;
  hasWarning: boolean;
}

describe('AI Agent tool-payload budget — config-time graph warning (e2e)', () => {
  let db: Client;
  let token: string;
  let workspaceId: string;
  let userId: string;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('toolbudget'),
      db,
    );
    token = owner.accessToken;
    userId = owner.userId;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      token,
      uniqueName('TOOLBUDGET'),
    );
  }, 60_000);

  afterAll(async () => {
    if (db) await db.end();
  });

  /**
   * connected makeshop 통합 1건을 만든다. REST(http api_key) 로 생성해
   * credentials 를 앱 transformer 로 정상 암호화·복호화 가능하게 심은 뒤,
   * service_type/status 만 SQL 로 makeshop·connected 로 전환한다 (OAuth 흐름을
   * e2e 에서 재현하지 않고 카탈로그 재현 전제만 충족). makeshop 은 granted-scope
   * pre-filter 가 없어 credentials 내용과 무관하게 전체 카탈로그를 재현한다.
   */
  async function createConnectedMakeshop(name: string): Promise<string> {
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
    const id = (res.body.data as { id: string }).id;
    assertMatchesContract(res.body.data, await contractForDto(IntegrationDto));
    await db.query(
      `UPDATE integration SET service_type = 'makeshop', status = 'connected' WHERE id = $1`,
      [id],
    );
    return id;
  }

  async function insertWorkflow(name: string): Promise<string> {
    const row = await db.query<{ id: string }>(
      `INSERT INTO workflow (workspace_id, name, is_active, created_by)
         VALUES ($1, $2, true, $3) RETURNING id`,
      [workspaceId, name, userId],
    );
    return row.rows[0].id;
  }

  async function insertNode(
    workflowId: string,
    type: string,
    category: string,
    label: string,
    config: Record<string, unknown>,
  ): Promise<string> {
    const row = await db.query<{ id: string }>(
      `INSERT INTO node (workflow_id, type, category, label, config)
         VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
      [workflowId, type, category, label, JSON.stringify(config)],
    );
    return row.rows[0].id;
  }

  async function getGraphWarnings(
    workflowId: string,
  ): Promise<GraphWarningsResponse> {
    const res = await request(BASE_URL)
      .get(`/api/workflows/${workflowId}/graph-warnings`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(res.status).toBe(200);
    return res.body.data as GraphWarningsResponse;
  }

  it('surfaces the tool-payload budget warning for an ai_agent node bound to a connected makeshop integration', async () => {
    const intId = await createConnectedMakeshop(uniqueName('toolbudget-ms'));
    const workflowId = await insertWorkflow(uniqueName('wf-toolbudget'));
    const nodeId = await insertNode(workflowId, 'ai_agent', 'ai', 'Agent', {
      mcpServers: [{ integrationId: intId }],
    });

    const { results, hasWarning, hasError } =
      await getGraphWarnings(workflowId);

    const budget = results.find((r) => r.ruleId === RULE_ID);
    expect(budget).toBeDefined();
    expect(budget!.severity).toBe('warning');
    expect(budget!.nodeId).toBe(nodeId);
    // params 로 노드 라벨·수치가 분리 노출 (i18n Principle 3-C).
    expect(budget!.params?.node).toBe('Agent');
    expect(typeof budget!.params?.bytes).toBe('number');
    // 기본(strict-save off) 이므로 warning 이며 저장 차단(error)이 아니다.
    expect(hasWarning).toBe(true);
    expect(hasError).toBe(false);
  });

  // CLE-WF-WARN 「도구 예산 경고도 저장 · 복원 응답에 싣는다」
  it('캔버스 저장과 버전 복원 응답의 graphWarnings 에 실리고 도구를 줄여 저장하면 빠진다', async () => {
    const intId = await createConnectedMakeshop(uniqueName('toolbudget-save'));
    const workflowId = await insertWorkflow(uniqueName('wf-toolbudget-save'));
    const triggerId = randomUUID();
    const agentId = randomUUID();
    const post = (path: string, body?: object) =>
      request(BASE_URL)
        .post(`/api/workflows/${workflowId}${path}`)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', workspaceId)
        .send(body);
    const save = async (config: Record<string, unknown>) => {
      const res = await post('/save', {
        nodes: [
          {
            id: triggerId,
            type: 'manual_trigger',
            category: 'trigger',
            label: 'Start',
            positionX: 0,
            positionY: 0,
            config: {},
          },
          {
            id: agentId,
            type: 'ai_agent',
            category: 'ai',
            label: 'Agent',
            positionX: 300,
            positionY: 0,
            config,
          },
        ],
        edges: [
          {
            sourceNodeId: triggerId,
            sourcePort: 'out',
            targetNodeId: agentId,
            targetPort: 'in',
          },
        ],
      });
      expect(res.status).toBe(200);
      assertMatchesContract(
        res.body.data,
        await contractForDto(CanvasSaveResultDto),
      );
      return (res.body.data as { graphWarnings: GraphWarning[] }).graphWarnings;
    };
    const budgetWarning = {
      ruleId: RULE_ID,
      severity: 'warning',
      nodeId: agentId,
      message: expect.stringContaining('or 128 tools'),
      params: expect.objectContaining({ node: 'Agent', toolCountMax: 128 }),
    };

    expect(await save({ mcpServers: [{ integrationId: intId }] })).toEqual([
      budgetWarning,
    ]);

    const versions = await request(BASE_URL)
      .get(`/api/workflows/${workflowId}/versions`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspaceId);
    expect(versions.status).toBe(200);
    const withBudgetWarning = (
      versions.body.data as Array<{ id: string; version: number }>
    ).reduce((a, b) => (a.version > b.version ? a : b));

    expect(await save({})).toEqual([]);

    const restored = await post(`/versions/${withBudgetWarning.id}/restore`);
    expect(restored.status).toBe(200);
    assertMatchesContract(
      restored.body.data,
      await contractForDto(RestoreVersionResultDto),
    );
    expect(restored.body.data.clearedIntegrationRefs).toEqual([]);
    expect(restored.body.data.graphWarnings).toEqual([budgetWarning]);
  }, 30_000);

  it('does not warn for an ai_agent node without mcpServers (control)', async () => {
    const workflowId = await insertWorkflow(uniqueName('wf-nowarn'));
    await insertNode(workflowId, 'ai_agent', 'ai', 'Agent', {});

    const { results } = await getGraphWarnings(workflowId);
    expect(results.some((r) => r.ruleId === RULE_ID)).toBe(false);
  });
});
