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
  DuplicateWorkflowResultDto,
  ImportWorkflowResultDto,
} from '../src/modules/workflows/dto/responses/workflow-response.dto';

/**
 * e2e: SOP 에이전트 노드의 저장 검증(CLE-NODE-SOP-CONFIG 「저장 검증」, CLE-PLAT-DATA-INTREF, NERV Task `CLE-T-A5NM0S`).
 *
 * 규칙별 경우는 unit(`sop-agent-config-check.spec.ts` · `node-integration-ref-check.spec.ts` · `workflows.service.spec.ts`)
 * 이 덮는다. 여기서는 unit 이 mock 으로 건너뛰는 것을 실제 Postgres 로 본다.
 *
 * - 절차집 참조를 판정하는 원시 SQL(`procedure_book` 을 워크스페이스로 거른다)
 * - 연결의 서비스 유형 · 기준 URL 을 보려고 읽는 통합 행(자격 증명은 엔티티로 읽어야 복호화된다)
 * - 가져오기 · 복제가 다른 워크스페이스의 절차집 · 통합을 비우고 응답으로 알리는가
 *
 * 액터는 Owner 한 명이다. 두 팀 워크스페이스(`wsA` · `wsB`)의 소유자다. 테스트는 순서대로 돈다(`maxWorkers: 1`).
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

/** 어느 절차집도 아닌 UUID(v4 형식). 다른 워크스페이스의 절차집과 응답이 같은지 대조하는 기준이다. */
const ABSENT_ID = '7c1d2e3f-4a5b-4c6d-8e7f-90a1b2c3d4e5';

type Actor = { accessToken: string };
type CanvasNode = Record<string, unknown>;
interface ClearedRef {
  nodeId: string;
  nodeLabel: string;
  field: string;
}

describe('SOP 에이전트 노드 저장 검증 (e2e)', () => {
  let db: Client;
  let owner: Actor;
  let wsA: string;
  let wsB: string;
  /** wsA 의 절차집. */
  let bookA: string;
  /** wsB 의 절차집. wsA 의 노드에서는 «없는 절차집» 이다. */
  let bookB: string;
  /** wsA 의 HTTP 통합. 기준 URL 이 있다. */
  let httpWithUrl: string;
  /** wsA 의 HTTP 통합. 기준 URL 이 없다(노드가 URL 전체를 적는 통합). */
  let httpNoUrl: string;

  /** wsA 의 워크플로우: Start → SOP(bookA, connections.http=httpWithUrl). 첫 테스트가 저장한다. */
  let sopWf: string;
  const trigger = randomUUID();
  const sopNodeId = randomUUID();

  const as = (actor: Actor, ws: string) => ({
    get: (url: string) =>
      request(BASE_URL)
        .get(url)
        .set('Authorization', `Bearer ${actor.accessToken}`)
        .set('X-Workspace-Id', ws),
    post: (url: string, body: object = {}) =>
      request(BASE_URL)
        .post(url)
        .set('Authorization', `Bearer ${actor.accessToken}`)
        .set('X-Workspace-Id', ws)
        .send(body),
  });

  /** 응답에서 «없는 절차집과 같은가» 를 대조할 부분. 요청마다 달라지는 값은 뺀다. */
  const answerOf = (res: request.Response) => ({
    status: res.status,
    code: res.body?.error?.code,
    message: res.body?.error?.message,
    details: res.body?.error?.details,
  });

  const triggerNode = (id: string): CanvasNode => ({
    id,
    type: 'manual_trigger',
    category: 'trigger',
    label: 'Start',
    positionX: 0,
    positionY: 0,
    config: {},
  });

  const sopNode = (
    id: string,
    config: Record<string, unknown>,
  ): CanvasNode => ({
    id,
    type: 'sop_agent',
    category: 'ai',
    label: 'Support',
    positionX: 200,
    positionY: 0,
    config,
  });

  const canvas = (config: Record<string, unknown>) => ({
    nodes: [triggerNode(trigger), sopNode(sopNodeId, config)],
    edges: [
      {
        sourceNodeId: trigger,
        sourcePort: 'out',
        targetNodeId: sopNodeId,
        targetPort: 'in',
      },
    ],
  });

  const createBook = async (ws: string): Promise<string> => {
    const res = await as(owner, ws).post('/api/procedure-books', {
      name: uniqueName('sop-book').slice(0, 100),
    });
    expect(res.status).toBe(201);
    return (res.body.data as { id: string }).id;
  };

  const createHttpIntegration = async (
    ws: string,
    credentials: Record<string, string>,
  ): Promise<string> => {
    const res = await as(owner, ws).post('/api/integrations', {
      serviceType: 'http',
      name: uniqueName('sop-http'),
      authType: 'bearer_token',
      credentials,
      scope: 'organization',
    });
    expect(res.status).toBe(201);
    return (res.body.data as { id: string }).id;
  };

  const createWorkflow = async (ws: string): Promise<string> => {
    const res = await as(owner, ws).post('/api/workflows', {
      name: uniqueName('sop-wf'),
    });
    expect(res.status).toBe(201);
    return (res.body.data as { id: string }).id;
  };

  const readConfig = async (
    nodeId: string,
  ): Promise<Record<string, unknown>> => {
    const r = await db.query<{ config: Record<string, unknown> }>(
      `SELECT config FROM node WHERE id = $1`,
      [nodeId],
    );
    expect(r.rows).toHaveLength(1);
    return r.rows[0].config;
  };

  const sopNodeOf = async (workflowId: string): Promise<string> => {
    const r = await db.query<{ id: string }>(
      `SELECT id FROM node WHERE workflow_id = $1 AND type = 'sop_agent'`,
      [workflowId],
    );
    expect(r.rows).toHaveLength(1);
    return r.rows[0].id;
  };

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();

    owner = await registerAndLogin(BASE_URL, uniqueEmail('sop-own'), db);
    wsA = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOP-A'),
    );
    wsB = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOP-B'),
    );
    bookA = await createBook(wsA);
    bookB = await createBook(wsB);
    httpWithUrl = await createHttpIntegration(wsA, {
      token: 'e2e-sop-with-url',
      base_url: 'https://api.example.com',
    });
    httpNoUrl = await createHttpIntegration(wsA, { token: 'e2e-sop-no-url' });
    sopWf = await createWorkflow(wsA);
  }, 120_000);

  afterAll(async () => {
    await db.end();
  });

  it('캔버스 저장 — 같은 워크스페이스의 절차집과 기준 URL 이 있는 HTTP 통합은 받는다', async () => {
    const config = {
      procedureBookId: bookA,
      procedureBookName: 'Returns',
      connections: { http: httpWithUrl },
      maxTurns: 10,
    };
    const res = await as(owner, wsA).post(
      `/api/workflows/${sopWf}/save`,
      canvas(config),
    );
    expect(res.status).toBe(200);
    expect(await readConfig(sopNodeId)).toMatchObject(config);
  });

  it('캔버스 저장 — 다른 워크스페이스의 절차집은 없는 절차집과 같은 400 이다', async () => {
    // 전제: sopWf 의 노드가 bookA 를 가리킨다. bookB 로 바꿔 저장한다.
    const absent = await as(owner, wsA).post(
      `/api/workflows/${sopWf}/save`,
      canvas({ procedureBookId: ABSENT_ID }),
    );
    expect(answerOf(absent)).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      details: [
        {
          field: 'nodes[1].config.procedureBookId',
          message: 'Procedure book not found',
          code: 'INVALID_FIELD',
        },
      ],
    });
    const otherWorkspace = await as(owner, wsA).post(
      `/api/workflows/${sopWf}/save`,
      canvas({ procedureBookId: bookB }),
    );
    expect(answerOf(otherWorkspace)).toEqual(answerOf(absent));
    expect((await readConfig(sopNodeId)).procedureBookId).toBe(bookA);
  });

  it('캔버스 저장 — 연결 키와 다른 서비스 유형 · 기준 URL 이 없는 HTTP 통합 · 범위 밖 값은 거절한다', async () => {
    // 전제: sopWf 의 노드가 bookA · httpWithUrl 을 가리킨다.
    const res = await as(owner, wsA).post(
      `/api/workflows/${sopWf}/save`,
      canvas({
        procedureBookId: bookA,
        connections: { http: httpNoUrl, cafe24: httpWithUrl },
        maxTurns: 999,
      }),
    );
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const details = (
      res.body.error.details as Array<{ field: string; message: string }>
    ).map(({ field, message }) => ({ field, message }));
    expect(details).toEqual(
      expect.arrayContaining([
        {
          field: 'nodes[1].config.connections.http',
          message: 'Select an HTTP integration that has a base URL.',
        },
        {
          field: 'nodes[1].config.connections.cafe24',
          message: 'Select a Cafe24 integration for this connection.',
        },
      ]),
    );
    expect(details.map((d) => d.field)).toContain('nodes[1].config.maxTurns');
    expect(await readConfig(sopNodeId)).toMatchObject({
      connections: { http: httpWithUrl },
      maxTurns: 10,
    });
  });

  it('노드 생성 — 없는 절차집과 기준 URL 이 없는 HTTP 통합을 노드 경로로 거절한다', async () => {
    const scratch = await createWorkflow(wsA);
    const createWith = (config: Record<string, unknown>) =>
      as(owner, wsA).post(`/api/workflows/${scratch}/nodes`, {
        type: 'sop_agent',
        category: 'ai',
        label: uniqueName('Support'),
        positionX: 0,
        positionY: 0,
        config,
      });

    const absent = await createWith({ procedureBookId: ABSENT_ID });
    expect(absent.status).toBe(400);
    expect(absent.body.error.details).toEqual([
      expect.objectContaining({
        field: 'config.procedureBookId',
        message: 'Procedure book not found',
      }),
    ]);
    const noUrl = await createWith({
      procedureBookId: bookA,
      connections: { http: httpNoUrl },
    });
    expect(noUrl.status).toBe(400);
    expect(noUrl.body.error.details).toEqual([
      expect.objectContaining({
        field: 'config.connections.http',
        message: 'Select an HTTP integration that has a base URL.',
      }),
    ]);
    // 필수 필드가 비어 있어도 저장은 받는다. 실행 전 검증이 노드 경고로 막는다.
    expect((await createWith({})).status).toBe(201);
  });

  it('복제 · 가져오기 — 다른 워크스페이스로 가져오면 절차집 · 연결을 비우고 응답으로 알린다', async () => {
    // 전제: sopWf 의 노드가 bookA(이름 'Returns') · connections.http=httpWithUrl 을 가리킨다.
    const importContract = await contractForDto(ImportWorkflowResultDto);
    const duplicateContract = await contractForDto(DuplicateWorkflowResultDto);

    const duplicated = await as(owner, wsA).post(
      `/api/workflows/${sopWf}/duplicate`,
    );
    expect(duplicated.status).toBe(201);
    expect(duplicated.body.data.clearedIntegrationRefs).toEqual([]);
    assertMatchesContract(duplicated.body.data, duplicateContract);
    expect(
      await readConfig(await sopNodeOf(duplicated.body.data.id as string)),
    ).toMatchObject({
      procedureBookId: bookA,
      procedureBookName: 'Returns',
      connections: { http: httpWithUrl },
    });

    const exported = await as(owner, wsA).get(`/api/workflows/${sopWf}/export`);
    expect(exported.status).toBe(200);

    const sameWorkspace = await as(owner, wsA).post(
      '/api/workflows/import',
      exported.body.data,
    );
    expect(sameWorkspace.status).toBe(201);
    expect(sameWorkspace.body.data.clearedIntegrationRefs).toEqual([]);

    const otherWorkspace = await as(owner, wsB).post(
      '/api/workflows/import',
      exported.body.data,
    );
    expect(otherWorkspace.status).toBe(201);
    const data = otherWorkspace.body.data as {
      id: string;
      clearedIntegrationRefs: ClearedRef[];
    };
    assertMatchesContract(data, importContract);
    const nodeId = await sopNodeOf(data.id);
    expect(
      [...data.clearedIntegrationRefs].sort((a, b) =>
        a.field.localeCompare(b.field),
      ),
    ).toEqual([
      { nodeId, nodeLabel: 'Support', field: 'config.connections.http' },
      { nodeId, nodeLabel: 'Support', field: 'config.procedureBookId' },
    ]);
    const config = await readConfig(nodeId);
    expect(config).not.toHaveProperty('procedureBookId');
    expect(config).not.toHaveProperty('procedureBookName');
    expect(config.connections).toEqual({});
    expect(config.maxTurns).toBe(10);
  });
});
