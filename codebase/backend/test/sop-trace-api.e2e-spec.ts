import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';

import { encodeIdCursor } from '../src/common/utils/keyset-cursor';
import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * e2e: SOP 절차 추적 조회 `GET /api/executions/:executionId/sop-trace`(NERV Task CLE-T-746E1B, 스펙 CLE-SOP-EVAL-TRACE
 * 「조회 API」).
 *
 * 저장은 `sop-trace-event.e2e-spec.ts` 와 `sop-agent-node-run.e2e-spec.ts` 가 본다. 여기서는 행을 SQL 로 넣고 다음을
 * 실제 HTTP · Postgres 로 본다.
 *
 * - 권한은 실행 상세 조회와 같다. 다른 워크스페이스의 실행과 없는 실행은 404 `RESOURCE_NOT_FOUND` 다.
 * - id 순 페이지 · `nextCursor` · `afterId` · 대화 · 노드 실행 필터. `cursor` 가 `afterId` 보다 앞선다.
 * - 쿼리 형식 오류는 400 `VALIDATION_ERROR`, 해석할 수 없는 cursor 는 400 `INVALID_CURSOR` 다.
 * - 저장 원문에 남은 자격 증명은 응답에서 가린다.
 *
 * 액터는 Owner 와 다른 워크스페이스의 사용자 한 명이다. 테스트는 순서대로 돈다(`maxWorkers: 1`).
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

interface TraceItem {
  id: number;
  type: string;
  executionId: string;
  nodeExecutionId: string;
  sessionId: string;
  data: Record<string, unknown>;
  at: string;
}

describe('SOP 추적 조회 API (e2e)', () => {
  let db: Client;
  let ownerToken: string;
  let workspaceId: string;
  let workflowId: string;
  let otherToken: string;
  let otherWorkspaceId: string;

  let executionId: string;
  const nodeId = randomUUID();
  const bookId = randomUUID();
  const sessionA = randomUUID();
  const sessionB = randomUUID();
  const nodeExecA = randomUUID();
  const nodeExecB = randomUUID();
  /** 넣은 순서대로의 id */
  let ids: number[] = [];

  const get = (path: string, token = ownerToken, workspace = workspaceId) =>
    request(BASE_URL)
      .get(path)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Workspace-Id', workspace);

  const traceUrl = (query = '') =>
    `/api/executions/${executionId}/sop-trace${query ? `?${query}` : ''}`;

  async function insertEvent(
    sessionId: string,
    nodeExecutionId: string,
    type: string,
    data: Record<string, unknown>,
  ): Promise<number> {
    const res = await db.query<{ id: string }>(
      `INSERT INTO sop_trace_event
         (workspace_id, workflow_id, execution_id, node_execution_id, node_id, session_id,
          turn_index, case_id, book_id, book_version, type, data, at)
       VALUES ($1, $2, $3, $4, $5, $6, 1, NULL, $7, 1, $8, $9, NOW())
       RETURNING id::text`,
      [
        workspaceId,
        workflowId,
        executionId,
        nodeExecutionId,
        nodeId,
        sessionId,
        bookId,
        type,
        JSON.stringify(data),
      ],
    );
    return Number(res.rows[0].id);
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();

    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('sop-trace-api'),
      db,
    );
    ownerToken = owner.accessToken;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      ownerToken,
      uniqueName('SOPTRACEAPI'),
    );
    const wf = await request(BASE_URL)
      .post('/api/workflows')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: uniqueName('sop-trace-api-wf') });
    expect(wf.status).toBe(201);
    workflowId = wf.body.data.id as string;

    executionId = randomUUID();
    await db.query(
      `INSERT INTO execution (id, workflow_id, status, started_at) VALUES ($1, $2, 'completed', NOW())`,
      [executionId, workflowId],
    );
    ids = [
      await insertEvent(sessionA, nodeExecA, 'node_start', { step: 1 }),
      await insertEvent(sessionA, nodeExecA, 'tool_call', {
        args: {
          memo: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.E2ELEAK',
          url: 'postgres://user:e2epw@db.internal:5432/prod',
        },
      }),
      await insertEvent(sessionA, nodeExecA, 'reply', { text: '조회했습니다' }),
      await insertEvent(sessionB, nodeExecB, 'node_start', { step: 1 }),
      await insertEvent(sessionB, nodeExecB, 'node_end', { port: 'completed' }),
    ];

    const other = await registerAndLogin(
      BASE_URL,
      uniqueEmail('sop-trace-api-other'),
      db,
    );
    otherToken = other.accessToken;
    otherWorkspaceId = await createTeamWorkspace(
      BASE_URL,
      otherToken,
      uniqueName('SOPTRACEOTHER'),
    );
  }, 60_000);

  afterAll(async () => {
    await db.end();
  });

  it('실행의 이벤트를 id 순서로 공통 필드와 함께 준다', async () => {
    const res = await get(traceUrl());

    expect(res.status).toBe(200);
    expect(res.body.data.hasMore).toBe(false);
    expect(res.body.data.nextCursor).toBeNull();
    const items = res.body.data.items as TraceItem[];
    expect(items.map((e) => e.id)).toEqual(ids);
    expect(items[0]).toEqual({
      id: ids[0],
      type: 'node_start',
      executionId,
      nodeId,
      nodeExecutionId: nodeExecA,
      sessionId: sessionA,
      turnIndex: 1,
      caseId: null,
      bookId,
      bookVersion: 1,
      at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
      data: { step: 1 },
    });
  });

  it('저장 원문에 남은 자격 증명을 응답에서 가린다', async () => {
    const res = await get(traceUrl());

    const body = JSON.stringify(res.body);
    expect(body).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(body).not.toContain('e2epw');
    // 대조: DB 원문에는 남아 있다. 마스킹이 저장 쪽에서 일어난 것이 아니다.
    const raw = await db.query<{ data: unknown }>(
      'SELECT data FROM sop_trace_event WHERE id = $1',
      [ids[1]],
    );
    expect(JSON.stringify(raw.rows[0].data)).toContain('eyJhbGciOiJIUzI1NiJ9');
  });

  it('limit 으로 나눈 페이지를 nextCursor 로 이어 읽는다', async () => {
    const first = await get(traceUrl('limit=2'));
    expect(first.status).toBe(200);
    expect(first.body.data.hasMore).toBe(true);
    expect((first.body.data.items as TraceItem[]).map((e) => e.id)).toEqual(
      ids.slice(0, 2),
    );

    const seen: number[] = (first.body.data.items as TraceItem[]).map(
      (e) => e.id,
    );
    let cursor = first.body.data.nextCursor as string | null;
    while (cursor) {
      const next = await get(
        traceUrl(`limit=2&cursor=${encodeURIComponent(cursor)}`),
      );
      expect(next.status).toBe(200);
      seen.push(...(next.body.data.items as TraceItem[]).map((e) => e.id));
      cursor = next.body.data.nextCursor as string | null;
    }
    expect(seen).toEqual(ids);
  });

  it('afterId 보다 큰 이벤트만 읽고 cursor 가 함께 오면 cursor 를 따른다', async () => {
    const after = await get(traceUrl(`afterId=${ids[2]}`));
    expect((after.body.data.items as TraceItem[]).map((e) => e.id)).toEqual(
      ids.slice(3),
    );

    const both = await get(
      traceUrl(
        `afterId=${ids[0]}&cursor=${encodeURIComponent(encodeIdCursor(String(ids[3])))}`,
      ),
    );
    expect((both.body.data.items as TraceItem[]).map((e) => e.id)).toEqual(
      ids.slice(4),
    );
  });

  it('대화 · 노드 실행으로 좁힌다', async () => {
    const bySession = await get(traceUrl(`sessionId=${sessionB}`));
    expect((bySession.body.data.items as TraceItem[]).map((e) => e.id)).toEqual(
      ids.slice(3),
    );

    const byNodeExec = await get(traceUrl(`nodeExecutionId=${nodeExecA}`));
    expect(
      (byNodeExec.body.data.items as TraceItem[]).map((e) => e.id),
    ).toEqual(ids.slice(0, 3));
  });

  it('추적이 없는 실행은 빈 목록이다', async () => {
    const empty = randomUUID();
    await db.query(
      `INSERT INTO execution (id, workflow_id, status, started_at) VALUES ($1, $2, 'completed', NOW())`,
      [empty, workflowId],
    );

    const res = await get(`/api/executions/${empty}/sop-trace`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      items: [],
      nextCursor: null,
      hasMore: false,
    });
  });

  it('다른 워크스페이스의 실행과 없는 실행은 실행 상세 조회와 같은 404 다', async () => {
    const foreign = await get(traceUrl(), otherToken, otherWorkspaceId);
    const detail = await get(
      `/api/executions/${executionId}`,
      otherToken,
      otherWorkspaceId,
    );
    const missing = await get(`/api/executions/${randomUUID()}/sop-trace`);

    for (const res of [foreign, detail, missing]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('RESOURCE_NOT_FOUND');
    }
  });

  it.each([
    ['limit=2001'],
    ['limit=0'],
    ['afterId=-1'],
    ['sessionId=not-a-uuid'],
    ['nodeExecutionId=1'],
  ])('%s 는 400 VALIDATION_ERROR 다', async (query) => {
    const res = await get(traceUrl(query));

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('해석할 수 없는 cursor 는 400 INVALID_CURSOR 이고 다른 워크스페이스에서도 실행 존재가 드러나지 않는다', async () => {
    const mine = await get(traceUrl('cursor=not-a-cursor'));
    const foreign = await get(
      traceUrl('cursor=not-a-cursor'),
      otherToken,
      otherWorkspaceId,
    );

    for (const res of [mine, foreign]) {
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_CURSOR');
    }
  });
});
