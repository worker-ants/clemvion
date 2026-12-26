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
import {
  CanvasSaveResultDto,
  RestoreVersionResultDto,
} from '../src/modules/workflows/dto/responses/workflow-response.dto';

/**
 * e2e: SOP 에이전트 노드의 백엔드 전용 그래프 경고(CLE-NODE-SOP-CONFIG 「그래프 경고」, NERV Task `CLE-T-5HQCNT` ·
 * `CLE-T-DJKTQ3`).
 *
 * 규칙별 경우는 unit(`sop-agent-graph-warnings.spec.ts` · `workflows.service.spec.ts`)이 덮는다. 여기서는 unit 이 mock 으로
 * 건너뛰는 것을 실제 Postgres 로 본다.
 *
 * - 최신 승인 버전을 고르는 SQL(`DISTINCT ON` · 워크스페이스 조인)과 `compiled -> 'tools'` 읽기
 * - 평문 JSONB 자격 증명의 `scopes` 를 엔티티로 읽기
 * - 같은 워크플로우의 웹채팅 트리거와 회원 ID 출처
 * - 고른 지식 저장소가 이 워크스페이스에 있는지
 * - 저장 · 복원 응답의 `graphWarnings` 와 그래프 경고 조회
 *
 * 액터는 Owner 한 명이다. 테스트는 순서대로 돈다(`maxWorkers: 1`).
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const WEBCHAT_ON = { enabled: true, tokenStrategy: 'per_execution' };

type CanvasNode = Record<string, unknown>;
interface GraphWarning {
  ruleId: string;
  severity: string;
  nodeId: string;
  message: string;
  params?: Record<string, string>;
}

describe('SOP 에이전트 노드 그래프 경고 (e2e)', () => {
  let db: Client;
  let token: string;
  let ownerId: string;
  let ws: string;
  let workflowId: string;
  let book: string;
  /** 읽기 주문 권한만 받은 Cafe24 연결 */
  let cafe24: string;
  /** 다른 Cafe24 연결. 웹채팅 출처를 어긋나게 할 때 쓴다 */
  let otherCafe24: string;
  const triggerId = randomUUID();
  const sopId = randomUUID();

  const api = {
    get: (url: string) =>
      request(BASE_URL)
        .get(url)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', ws),
    post: (url: string, body: object = {}) =>
      request(BASE_URL)
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', ws)
        .send(body),
    patch: (url: string, body: object) =>
      request(BASE_URL)
        .patch(url)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', ws)
        .send(body),
  };

  const canvas = (config: Record<string, unknown>) => ({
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
        id: sopId,
        type: 'sop_agent',
        category: 'ai',
        label: 'Support',
        positionX: 200,
        positionY: 0,
        config,
      },
    ] satisfies CanvasNode[],
    edges: [
      {
        sourceNodeId: triggerId,
        sourcePort: 'out',
        targetNodeId: sopId,
        targetPort: 'in',
      },
    ],
  });

  const save = async (config: Record<string, unknown>) => {
    const res = await api.post(
      `/api/workflows/${workflowId}/save`,
      canvas(config),
    );
    expect(res.status).toBe(200);
    return res.body.data as { graphWarnings: GraphWarning[] };
  };

  const ruleIds = (warnings: GraphWarning[]) =>
    warnings.map((w) => w.ruleId).sort();

  /** 승인 버전 행을 넣는다. 승인 API 는 임베딩 호출이 필요해 `procedure-book-approve.e2e-spec.ts` 가 따로 본다. */
  async function insertVersion(
    bookId: string,
    version: number,
    services: string[],
    bindings: Array<Record<string, unknown>>,
    tools: Array<Record<string, unknown>> = [],
  ): Promise<void> {
    const compiled = {
      tools: [
        ...bindings.map((binding, i) => ({ id: `t${i}`, binding })),
        ...tools,
      ],
    };
    await db.query(
      `INSERT INTO procedure_book_version
         (id, procedure_book_id, version, definition, compiled, services, warnings,
          embedding_config_id, embedding_model, concept_embeddings, procedure_embeddings, guide_embeddings,
          source_revision, approved_by)
       VALUES ($1, $2, $3, '{"formatVersion":1}', $4, $5, '[]',
               $6, 'text-embedding-3-small', '{}', '{}', '{}', $3, $7)`,
      [
        randomUUID(),
        bookId,
        version,
        JSON.stringify(compiled),
        services,
        randomUUID(),
        ownerId,
      ],
    );
  }

  /** 평문 JSONB 자격 증명의 Cafe24 통합. 복호화 변환기는 객체를 그대로 돌려준다. */
  async function insertCafe24(scopes: string[]): Promise<string> {
    const r = await db.query<{ id: string }>(
      `INSERT INTO integration
         (workspace_id, service_type, auth_type, name, scope, status, mall_id, credentials, created_by)
       VALUES ($1, 'cafe24', 'oauth2', $2, 'organization', 'connected', $3, $4::jsonb, $5)
       RETURNING id`,
      [
        ws,
        uniqueName('sop-gw-c24'),
        `mall${randomUUID().slice(0, 8)}`,
        JSON.stringify({ scopes }),
        ownerId,
      ],
    );
    return r.rows[0].id;
  }

  /** 웹채팅 인스턴스를 만들고 고객 식별 모드 · 회원 ID 출처를 저장한다. */
  async function createWebChat(
    mode: 'off' | 'optional' | 'required',
    memberSourceIntegrationId?: string,
  ): Promise<string> {
    const created = await api.post('/api/triggers', {
      workflowId,
      type: 'webhook',
      name: uniqueName('sop-gw-wc'),
      endpointPath: randomUUID(),
      isActive: true,
      interaction: WEBCHAT_ON,
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    if (mode !== 'off') {
      const rotated = await api.post(
        `/api/triggers/${id}/identity/rotate-secret`,
      );
      expect(rotated.status).toBe(200);
    }
    const patched = await api.patch(`/api/triggers/${id}`, {
      interaction: {
        ...WEBCHAT_ON,
        identity: {
          mode,
          ...(memberSourceIntegrationId
            ? {
                memberSource: {
                  service: 'cafe24',
                  integrationId: memberSourceIntegrationId,
                },
              }
            : {}),
        },
      },
    });
    expect(patched.status).toBe(200);
    return id;
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(BASE_URL, uniqueEmail('sop-gw'), db);
    token = owner.accessToken;
    ownerId = owner.userId;
    ws = await createTeamWorkspace(BASE_URL, token, uniqueName('SOPGW'));
    const wf = await api.post('/api/workflows', {
      name: uniqueName('sop-gw-wf'),
    });
    expect(wf.status).toBe(201);
    workflowId = wf.body.data.id as string;
    const created = await api.post('/api/procedure-books', {
      name: uniqueName('sop-gw-book').slice(0, 100),
    });
    expect(created.status).toBe(201);
    book = created.body.data.id as string;
    cafe24 = await insertCafe24(['mall.read_order']);
    otherCafe24 = await insertCafe24(['mall.read_order']);
  }, 60_000);

  afterAll(async () => {
    if (db) await db.end();
  });

  it('승인 버전이 없는 절차집은 저장을 막지 않고 book-not-approved 를 응답과 조회에 싣는다', async () => {
    const data = await save({ procedureBookId: book });

    assertMatchesContract(data, await contractForDto(CanvasSaveResultDto));
    expect(data.graphWarnings).toEqual([
      {
        ruleId: 'sop_agent:book-not-approved',
        severity: 'warning',
        nodeId: sopId,
        message: expect.any(String),
        params: { procedureBookId: book },
      },
    ]);

    const listed = await api.get(`/api/workflows/${workflowId}/graph-warnings`);
    expect(listed.status).toBe(200);
    expect(listed.body.data.hasError).toBe(false);
    expect(listed.body.data.results).toContainEqual(data.graphWarnings[0]);
  }, 30_000);

  it('가장 큰 번호의 승인 버전만 본다', async () => {
    await insertVersion(
      book,
      1,
      ['makeshop'],
      [{ service: 'makeshop', operation: 'product_get' }],
    );
    await insertVersion(
      book,
      2,
      ['cafe24'],
      [
        {
          service: 'cafe24',
          operation: 'order_get',
          owner: { path: 'member_id' },
        },
        { service: 'cafe24', operation: 'order_memos_create' },
        { service: 'cafe24', operation: 'product_get' },
        { service: 'cafe24', operation: 'order_memos_create' },
      ],
    );

    // Cafe24 연결이 없다. 대상 웹채팅 트리거가 아직 없어 출처 경고는 없다.
    const data = await save({ procedureBookId: book });
    expect(data.graphWarnings).toEqual([
      expect.objectContaining({
        ruleId: 'sop_agent:connection-missing',
        params: { service: 'cafe24' },
      }),
    ]);
  }, 30_000);

  it('Cafe24 연결의 scopes 에 없는 operation 을 이어 connection-permission 으로 낸다', async () => {
    const data = await save({
      procedureBookId: book,
      connections: { cafe24 },
    });
    expect(data.graphWarnings).toEqual([
      {
        ruleId: 'sop_agent:connection-permission',
        severity: 'warning',
        nodeId: sopId,
        message: expect.stringContaining('order_memos_create, product_get'),
        params: {
          service: 'cafe24',
          operations: 'order_memos_create, product_get',
        },
      },
    ]);
  }, 30_000);

  it('고객 식별 모드가 off 가 아닌 웹채팅 트리거의 출처가 다르면 member-source-mismatch 를 낸다', async () => {
    // 모드가 off 인 트리거는 출처가 없어도 보지 않는다.
    await createWebChat('off');
    const optional = await createWebChat('optional', otherCafe24);

    const mismatched = await save({
      procedureBookId: book,
      connections: { cafe24 },
    });
    expect(ruleIds(mismatched.graphWarnings)).toEqual([
      'sop_agent:connection-permission',
      'sop_agent:member-source-mismatch',
    ]);
    expect(
      mismatched.graphWarnings.find(
        (w) => w.ruleId === 'sop_agent:member-source-mismatch',
      ),
    ).not.toHaveProperty('params');

    const patched = await api.patch(`/api/triggers/${optional}`, {
      interaction: {
        ...WEBCHAT_ON,
        identity: {
          mode: 'optional',
          memberSource: { service: 'cafe24', integrationId: cafe24 },
        },
      },
    });
    expect(patched.status).toBe(200);

    const matched = await save({
      procedureBookId: book,
      connections: { cafe24 },
    });
    expect(ruleIds(matched.graphWarnings)).toEqual([
      'sop_agent:connection-permission',
    ]);
  }, 30_000);

  it('지운 통합을 가리키는 연결은 connection-missing 이고 버전 복원 응답에도 경고가 실린다', async () => {
    const saved = await save({
      procedureBookId: book,
      connections: { cafe24 },
    });
    expect(ruleIds(saved.graphWarnings)).toEqual([
      'sop_agent:connection-permission',
    ]);
    const versions = await api.get(`/api/workflows/${workflowId}/versions`);
    expect(versions.status).toBe(200);
    const latest = (
      versions.body.data as Array<{ id: string; version: number }>
    ).reduce((a, b) => (a.version > b.version ? a : b));

    await db.query('DELETE FROM integration WHERE id = $1', [cafe24]);

    const restored = await api.post(
      `/api/workflows/${workflowId}/versions/${latest.id}/restore`,
    );
    expect(restored.status).toBe(200);
    assertMatchesContract(
      restored.body.data,
      await contractForDto(RestoreVersionResultDto),
    );
    // 복원은 지금 노드와 같은 참조를 비우지 않는다. 연결은 지운 통합을 그대로 가리키고 트리거 출처와도 같다.
    expect(restored.body.data.clearedIntegrationRefs).toEqual([]);
    expect(restored.body.data.graphWarnings).toEqual([
      {
        ruleId: 'sop_agent:connection-missing',
        severity: 'warning',
        nodeId: sopId,
        message: expect.any(String),
        params: { service: 'cafe24' },
      },
    ]);
  }, 30_000);

  it('지식 저장소에서 찾는 계약이 있으면 고르지 않은 것 · 지운 것 · 다른 워크스페이스의 것이 모두 같은 경고다', async () => {
    const created = await api.post('/api/procedure-books', {
      name: uniqueName('sop-gw-kb-book').slice(0, 100),
    });
    expect(created.status).toBe(201);
    const kbBook = created.body.data.id as string;
    const search = { id: 'faq.search', returns: 'guides' };
    await insertVersion(
      kbBook,
      1,
      [],
      [],
      [{ ...search, source: 'knowledge_base' }],
    );

    const insertKnowledgeBase = async (workspaceId: string) => {
      const r = await db.query<{ id: string }>(
        `INSERT INTO knowledge_base (workspace_id, name) VALUES ($1, $2) RETURNING id`,
        [workspaceId, uniqueName('sop-gw-kb')],
      );
      return r.rows[0].id;
    };
    const own = await insertKnowledgeBase(ws);
    const otherWs = await createTeamWorkspace(
      BASE_URL,
      token,
      uniqueName('SOPGW2'),
    );
    const foreign = await insertKnowledgeBase(otherWs);

    expect(
      (await save({ procedureBookId: kbBook, knowledgeBaseId: own }))
        .graphWarnings,
    ).toEqual([]);

    const missing = {
      ruleId: 'sop_agent:knowledge-base-missing',
      severity: 'warning',
      nodeId: sopId,
      message: expect.any(String),
    };
    const unset = await save({ procedureBookId: kbBook });
    expect(unset.graphWarnings).toEqual([missing]);
    const other = await save({
      procedureBookId: kbBook,
      knowledgeBaseId: foreign,
    });
    await db.query('DELETE FROM knowledge_base WHERE id = $1', [own]);
    const gone = await save({ procedureBookId: kbBook, knowledgeBaseId: own });
    // 문구까지 같아야 다른 워크스페이스에 있는지가 드러나지 않는다.
    expect(other.graphWarnings).toEqual(unset.graphWarnings);
    expect(gone.graphWarnings).toEqual(unset.graphWarnings);

    // 새 버전이 절차집 안에서만 찾으면 고른 저장소를 보지 않는다.
    await insertVersion(kbBook, 2, [], [], [search]);
    expect(
      (await save({ procedureBookId: kbBook, knowledgeBaseId: foreign }))
        .graphWarnings,
    ).toEqual([]);
  }, 30_000);
});
