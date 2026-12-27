import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import { waitForInput, waitForTerminal } from './helpers/execution-polling';
import { manualTriggerNode, startManually } from './helpers/sop-workflow';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';
import {
  contractForDto,
  pickMatchingContract,
} from '../src/shared/testing/response-contract';
import { NotificationDto } from '../src/modules/notifications/dto/responses/notification-response.dto';
import { encodeKeysetCursor } from '../src/common/utils/keyset-cursor';

/**
 * e2e: Background 본문 모니터링 API + WebSocket 채널 + 알림 attribution
 * (근거: [Background 노드 — 본문 실행 모니터링](CLE-NODE-BACKGROUND-RUNS)).
 *
 * 검증 영역:
 *   1) V047 / V048 인덱스의 `pg_index.indisvalid = true` 운영 안전성
 *   2) Cross-workspace `GET /api/executions/:id/background-runs/:bgid` → 404
 *   3) WS `background:run:<id>` 비-UUID / cross-workspace 구독 거부
 *      ⇒ 아직 e2e 로 옮기지 않았다. socket.io-client 는 devDependency 로 들어왔고 소켓 e2e 의
 *         기준 예제는 `ws-execution-subscribe.e2e-spec.ts` 다. 동일 시나리오는
 *         `websocket.gateway.spec.ts` 의 unit test 4건이 회귀 잠금
 *         (cross-workspace / non-UUID / DB error / success). 이관은 후속으로 남긴다.
 *   4) Background 본문 실패 시 Notification 의 딥링크(resource_type/resource_id=workflow,
 *      `_layout.md §3.1`)와 per-run attribution(`background_run_id` 컬럼, V107)이 분리 생성
 *   5) 본문이 입력 대기 노드를 만나면 그 자리에서 끝나고 부모 실행의 상태는 그대로다. 본문에서 동기로 부른 서브
 *      워크플로우와, 그 서브 워크플로우 안의 Background 도 함께 본다
 *      (근거: [컨테이너 안 Background](CLE-EXEC-CONTAINER-BG#본문의-입력-대기))
 *
 * 실 BullMQ 워커가 떠 있는 e2e 인프라에서만 의미가 있다 (workflow-execution.e2e
 * 와 동일 전제).
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const TERMINAL_STATUSES = ['completed', 'failed', 'cancelled'] as const;

interface NodeExecutionRow {
  nodeId: string;
  outputData: Record<string, unknown> | null;
  status: string;
}

async function pollExecution(
  executionId: string,
  authHeader: { Authorization: string },
  workspaceId: string,
  timeoutMs = 15_000,
  intervalMs = 200,
): Promise<{ status: string; nodeExecutions: NodeExecutionRow[] }> {
  const start = Date.now();
  let last: { status: string; nodeExecutions: NodeExecutionRow[] } | null =
    null;
  while (Date.now() - start < timeoutMs) {
    const res = await request(BASE_URL)
      .get(`/api/executions/${executionId}`)
      .set(authHeader)
      .set('X-Workspace-Id', workspaceId);
    if (res.status === 200) {
      const data = res.body.data as {
        status: string;
        nodeExecutions: NodeExecutionRow[];
      };
      last = { status: data.status, nodeExecutions: data.nodeExecutions };
      if (
        TERMINAL_STATUSES.includes(
          data.status as (typeof TERMINAL_STATUSES)[number],
        )
      ) {
        return last;
      }
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `pollExecution timed out at status=${last?.status}. last=${JSON.stringify(last)}`,
  );
}

describe('Background body monitoring (e2e)', () => {
  let db: Client;
  let owner: { accessToken: string };
  let workspaceId: string;
  let intruder: { accessToken: string };
  let intruderWorkspaceId: string;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();

    owner = await registerAndLogin(BASE_URL, uniqueEmail('bgmon-own'), db);
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('BGMON'),
    );

    intruder = await registerAndLogin(BASE_URL, uniqueEmail('bgmon-x'), db);
    intruderWorkspaceId = await createTeamWorkspace(
      BASE_URL,
      intruder.accessToken,
      uniqueName('BGMON-X'),
    );
  }, 60_000);

  afterAll(async () => {
    await db.end();
  });

  // -------------------------------------------------------------------------
  // 1) Migration validity — V047 / V048 인덱스 운영 안전성
  // -------------------------------------------------------------------------

  it('V047 / V048 인덱스가 모두 `pg_index.indisvalid = true` 로 적용된다', async () => {
    const result = await db.query<{
      indexrelname: string;
      indisvalid: boolean;
    }>(
      `SELECT i.indexrelid::regclass::text AS indexrelname, i.indisvalid
         FROM pg_index i
        WHERE i.indexrelid::regclass::text IN (
          'idx_node_execution_background_run_id',
          'idx_node_execution_parent_started_id'
        )`,
    );
    expect(result.rows).toHaveLength(2);
    for (const row of result.rows) {
      // CONCURRENTLY 가 실패하면 invalid 상태로 잔류한다 (orchestrator I-8).
      // 운영 안전 invariant — 색인 leak 방지.
      expect(row.indisvalid).toBe(true);
    }
  });

  // -------------------------------------------------------------------------
  // 헬퍼 — Background + Code 본문이 실패하는 워크플로우 setup
  // -------------------------------------------------------------------------

  async function createBackgroundFailingWorkflow(): Promise<string> {
    // 1) workflow 생성 — workflowsService.create 가 Manual Trigger 1개를
    //    자동으로 함께 만든다 ("정확히 하나" invariant).
    const createRes = await request(BASE_URL)
      .post('/api/workflows')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: uniqueName('bg-fail-wf') });
    expect(createRes.status).toBe(201);
    const workflowId = createRes.body.data.id as string;

    // 자동 생성된 Manual Trigger 의 ID/라벨을 그대로 reuse — 다른 UUID 로
    // 새 trigger 를 submit 하면 syncNodes 가 DELETE→INSERT 순으로 처리하다가
    // UNIQUE(workflow_id, label) 위반 (Postgres 즉시 검증) 으로 409 가 발생할 수
    // 있다. 기존 row 를 UPDATE 경로로 흡수시켜 회피.
    const triggerRows = await db.query<{ id: string; label: string }>(
      `SELECT id, label FROM node WHERE workflow_id = $1 AND type = 'manual_trigger'`,
      [workflowId],
    );
    expect(triggerRows.rows).toHaveLength(1);
    const trigger = triggerRows.rows[0];

    // 2) saveCanvas — 기존 trigger 재사용 + Background → Code (throw).
    // Edge UNIQUE 제약이 (source, sourcePort, target, targetPort) 전역
    // 스코프라 노드 UUID 가 테스트 간 충돌하면 RESOURCE_CONFLICT 가 발생.
    // 매 호출마다 fresh UUID 발급으로 격리.
    const bgId = randomUUID();
    const codeId = randomUUID();
    const save = await request(BASE_URL)
      .post(`/api/workflows/${workflowId}/save`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({
        nodes: [
          {
            id: trigger.id,
            type: 'manual_trigger',
            category: 'trigger',
            label: trigger.label,
            positionX: 0,
            positionY: 0,
            config: {},
          },
          {
            id: bgId,
            type: 'background',
            category: 'logic',
            label: 'Background',
            positionX: 200,
            positionY: 0,
            config: {
              notes: 'e2e: notify on failure',
              notifyOnFailure: true,
              maxDurationMs: 30_000,
            },
          },
          {
            id: codeId,
            type: 'code',
            category: 'data',
            label: 'Failing Body',
            positionX: 400,
            positionY: 100,
            config: {
              language: 'javascript',
              // 의도적 syntax error — Code 노드의 runtime throw 는 handler
              // 가 자체 catch 후 `error` port 로 라우팅(graceful)하므로
              // executeBackgroundSubgraph 가 reject 하지 않는다. validate()
              // 단계의 syntax error 는 executeNode 가 `INVALID_NODE_CONFIG`
              // 로 throw 해 호출 체인으로 전파 → dispatchFailureNotification
              // 까지 도달.
              code: 'this is { not valid javascript',
              timeout: 5,
            },
          },
        ],
        edges: [
          {
            sourceNodeId: trigger.id,
            sourcePort: 'out',
            targetNodeId: bgId,
            targetPort: 'in',
          },
          {
            sourceNodeId: bgId,
            sourcePort: 'background',
            targetNodeId: codeId,
            targetPort: 'in',
          },
        ],
      });
    if (save.status !== 200) {
      throw new Error(
        `saveCanvas failed: ${save.status} ${JSON.stringify(save.body)}`,
      );
    }
    return workflowId;
  }

  async function executeAndGetBackgroundRunId(workflowId: string): Promise<{
    executionId: string;
    backgroundRunId: string;
  }> {
    const exec = await request(BASE_URL)
      .post(`/api/workflows/${workflowId}/execute`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({});
    expect(exec.status).toBe(202);
    const executionId = (exec.body.data as { executionId: string }).executionId;

    // 메인 흐름은 Background pass-through 라 빠르게 terminal 도달.
    const detail = await pollExecution(
      executionId,
      { Authorization: `Bearer ${owner.accessToken}` },
      workspaceId,
    );

    const bgNode = detail.nodeExecutions.find(
      (ne) =>
        ne.outputData != null &&
        typeof ne.outputData === 'object' &&
        ne.outputData['meta'] != null &&
        typeof (ne.outputData['meta'] as Record<string, unknown>)[
          'backgroundRunId'
        ] === 'string',
    );
    expect(bgNode).toBeDefined();
    const meta = bgNode!.outputData!['meta'] as { backgroundRunId: string };
    return { executionId, backgroundRunId: meta.backgroundRunId };
  }

  // -------------------------------------------------------------------------
  // 2) Cross-workspace IDOR 차단
  // -------------------------------------------------------------------------

  /**
   * **mock 이 원리적으로 말해 주지 못하는 것을 여기서만 확인한다.**
   *
   * `background-runs.service.spec.ts` 는 `createQueryBuilder` 를 mock 해 *"검증이 값을
   * 거부하는가"* 만 본다. 그 값을 **통과시켰을 때 Postgres 가 정말 SQLSTATE 22P02 를 내는지**,
   * 그래서 응답이 정말 500 이 됐는지는 실 DB 를 태워야 알 수 있다 — 이 결함의 전제가 통째로 그
   * 사슬에 걸려 있었다. 같은 판단의 선례: `webhook-trigger.e2e-spec.ts` B4.
   *
   * 계약: 잘못된 커서는 400 `INVALID_CURSOR` 다(base64 · JSON · 날짜 오류와 같은 처분). 로그인 이력
   * `GET /api/users/me/login-history` 도 같은 디코더(`decodeKeysetCursor`)를 쓴다.
   */
  it('커서 i 가 비-UUID 면 500 이 아니라 400 INVALID_CURSOR (22P02 마스킹 회귀)', async () => {
    const workflowId = await createBackgroundFailingWorkflow();
    const { executionId, backgroundRunId } =
      await executeAndGetBackgroundRunId(workflowId);

    // base64·JSON·날짜는 **전부 멀쩡하고** `i` 만 파싱 불가 — 이 조합이 종전에 `ne.id`
    // (uuid 컬럼)까지 흘러 22P02 → 500 이 됐다.
    const cursor = encodeKeysetCursor('2026-05-01T00:00:00.000Z', 'not-a-uuid');

    const res = await request(BASE_URL)
      .get(`/api/executions/${executionId}/background-runs/${backgroundRunId}`)
      .query({ cursor })
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId);

    expect(res.status).toBe(400);
    // **클래스만 보지 않는다** — `limit` 검증도 400 을 내므로 무엇이 거부했는지까지 본다.
    expect(res.body.error.code).toBe('INVALID_CURSOR');

    // **대조군** — 유효한 UUID 커서는 이 관문을 통과한다(무조건 400 이 아니다).
    const validCursor = encodeKeysetCursor(
      '2026-05-01T00:00:00.000Z',
      '00000000-0000-0000-0000-000000000000',
    );

    const ok = await request(BASE_URL)
      .get(`/api/executions/${executionId}/background-runs/${backgroundRunId}`)
      .query({ cursor: validCursor })
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId);

    expect(ok.status).toBe(200);
  });

  /**
   * 계약: `limit` 이 1~200 밖이거나 정수가 아니면 요청 DTO(`QueryBackgroundRunDto` 의
   * `@IsInt() @Min(1) @Max(200)`)가 서비스보다 먼저 거부해 **400 `VALIDATION_ERROR`** 로 답한다
   * (REQ-BGRUN-022). 서비스에는 `limit` 범위 검사가 없다. 그래서 이 응답은 전역 검증 파이프와
   * DTO 를 실제로 태워야만 확인된다.
   */
  it('limit 이 1~200 밖이거나 정수가 아니면 400 VALIDATION_ERROR', async () => {
    const workflowId = await createBackgroundFailingWorkflow();
    const { executionId, backgroundRunId } =
      await executeAndGetBackgroundRunId(workflowId);
    const get = (limit: string) =>
      request(BASE_URL)
        .get(
          `/api/executions/${executionId}/background-runs/${backgroundRunId}`,
        )
        .query({ limit })
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .set('X-Workspace-Id', workspaceId);

    for (const limit of ['0', '201', 'abc']) {
      const res = await get(limit);
      expect({ limit, status: res.status, code: res.body.error?.code }).toEqual(
        { limit, status: 400, code: 'VALIDATION_ERROR' },
      );
    }

    // **대조군** — 경계값 1 · 200 은 통과한다(무조건 400 이 아니다).
    for (const limit of ['1', '200']) {
      const ok = await get(limit);
      expect({ limit, status: ok.status }).toEqual({ limit, status: 200 });
    }
  }, 30_000);

  it('cross-workspace GET → 404 (워크스페이스 mismatch 시 ID enumeration 차단)', async () => {
    const workflowId = await createBackgroundFailingWorkflow();
    const { executionId, backgroundRunId } =
      await executeAndGetBackgroundRunId(workflowId);

    // 같은 워크스페이스 owner: 200 응답으로 baseline 확보.
    const ownOk = await request(BASE_URL)
      .get(`/api/executions/${executionId}/background-runs/${backgroundRunId}`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId);
    if (ownOk.status !== 200) {
      // 진단용 로그 — CI 실패 분석 가속.

      console.error('ownOk failed', {
        status: ownOk.status,
        body: ownOk.body,
        executionId,
        backgroundRunId,
        workspaceId,
      });
    }
    expect(ownOk.status).toBe(200);
    expect(ownOk.body.data.backgroundRunId).toBe(backgroundRunId);

    // 다른 워크스페이스 사용자: workspace mismatch → 404 (Forbidden 으로 leak 금지).
    const intruderRes = await request(BASE_URL)
      .get(`/api/executions/${executionId}/background-runs/${backgroundRunId}`)
      .set('Authorization', `Bearer ${intruder.accessToken}`)
      .set('X-Workspace-Id', intruderWorkspaceId);
    expect(intruderRes.status).toBe(404);
  }, 30_000);

  // -------------------------------------------------------------------------
  // 4) 본문 실패 시 알림 attribution
  // -------------------------------------------------------------------------

  it('본문 실패 → Notification 딥링크는 workflow, attribution 은 background_run_id 로 분리 생성된다', async () => {
    const workflowId = await createBackgroundFailingWorkflow();
    const { executionId, backgroundRunId } =
      await executeAndGetBackgroundRunId(workflowId);

    // BullMQ worker 가 본문을 처리하고 dispatchFailureNotification 까지 도달
    // 하는 데 메인 실행 종료 후 추가 시간이 필요. 최대 15초 폴링.
    // attribution 은 background_run_id 컬럼으로 조회 (딥링크용 resource_id=workflowId 와 분리, V107).
    const deadline = Date.now() + 15_000;
    let rows: Array<{
      type: string;
      resource_type: string | null;
      resource_id: string | null;
      background_run_id: string | null;
    }> = [];
    while (Date.now() < deadline) {
      const res = await db.query<{
        type: string;
        resource_type: string | null;
        resource_id: string | null;
        background_run_id: string | null;
      }>(
        `SELECT type, resource_type, resource_id, background_run_id
           FROM notification
          WHERE background_run_id = $1`,
        [backgroundRunId],
      );
      if (res.rows.length > 0) {
        rows = res.rows;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.type).toBe('background_failed');
      // 딥링크: resource_type/resource_id 는 workflow (href.ts /workflows/<id>, _layout.md §3.1).
      // 옛 resource_id=backgroundRunId (딥링크 404) 회귀 방지.
      expect(row.resource_type).toBe('workflow');
      expect(row.resource_id).toBe(workflowId);
      // attribution: 별도 background_run_id 컬럼.
      expect(row.background_run_id).toBe(backgroundRunId);
    }

    // 본문 모니터링 API 의 `notifications` 필드에도 동일 row 가 노출되어야 한다.
    const apiRes = await request(BASE_URL)
      .get(`/api/executions/${executionId}/background-runs/${backgroundRunId}`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId);
    expect(apiRes.status).toBe(200);
    const notifications = apiRes.body.data.notifications as Array<{
      type: string;
    }>;
    expect(notifications.length).toBeGreaterThan(0);
    expect(notifications[0].type).toBe('background_failed');

    // background_run_id 는 DB 엔티티 `select: false` 라 일반 알림 목록 REST 응답에
    // 노출되지 않아야 한다 (내부 attribution 전용, V107). owner 는 워크스페이스 admin
    // 이라 background_failed 알림을 수신 → GET /notifications 로 확인 가능.
    const listRes = await request(BASE_URL)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId);
    expect(listRes.status).toBe(200);
    const listed = listRes.body.data as Array<Record<string, unknown>>;
    const bgFailed = pickMatchingContract(
      listed,
      (n) => n.type === 'background_failed',
      await contractForDto(NotificationDto),
    );
    // resource_id 는 딥링크용 workflow id 로 노출되나, backgroundRunId 는 미노출.
    expect(bgFailed).not.toHaveProperty('backgroundRunId');
    expect(bgFailed.resourceId).toBe(workflowId);
  }, 45_000);

  // 상태 집계의 조건은 SQL 이라 실 DB 에서만 확인된다. 서버를 죽이지 않고 본문이 다시 배달된 뒤의 행을 직접 만든다.
  it('서버가 멈춰 끊긴 행은 본문이 다시 돈 뒤 집계에서 빠지고 다른 실패는 그대로 센다', async () => {
    const { executionId, backgroundRunId } = await executeAndGetBackgroundRunId(
      await createBackgroundFailingWorkflow(),
    );
    const getRun = async () => {
      const res = await request(BASE_URL)
        .get(
          `/api/executions/${executionId}/background-runs/${backgroundRunId}`,
        )
        .set('Authorization', `Bearer ${owner.accessToken}`)
        .set('X-Workspace-Id', workspaceId);
      expect(res.status).toBe(200);
      return res.body.data as {
        status: string;
        nodeExecutions: { data: Array<{ id: string }> };
      };
    };
    const deadline = Date.now() + 15_000;
    let run = await getRun();
    while (run.status !== 'failed' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 250));
      run = await getRun();
    }
    expect(run.status).toBe('failed');
    expect(run.nodeExecutions.data).toHaveLength(1);
    const failedRowId = run.nodeExecutions.data[0].id;

    // 끊긴 행만 있으면 본문이 다시 돌지 않은 것이므로 실패다.
    // 시작 시각은 DB 시계, 끝난 시각은 서버 시계다. 서버 시계가 앞서면 끊긴 행이 다음 행의 시작보다 늦게 끝난 것으로 남는다.
    await db.query(
      `UPDATE node_execution
          SET error = '{"code":"SERVER_INTERRUPTED","message":"x"}',
              finished_at = started_at + interval '1 minute'
        WHERE id = $1`,
      [failedRowId],
    );
    expect((await getRun()).status).toBe('failed');

    await db.query(
      `INSERT INTO node_execution
         (execution_id, node_id, parent_node_execution_id, status, started_at, finished_at)
       SELECT execution_id, node_id, parent_node_execution_id, 'completed',
              started_at + interval '1 second', started_at + interval '2 seconds'
         FROM node_execution WHERE id = $1`,
      [failedRowId],
    );
    run = await getRun();
    expect(run.status).toBe('completed');
    expect(run.nodeExecutions.data).toHaveLength(2);

    // 코드가 다르거나 없는 실패는 뒤에 새 행이 있어도 실패로 센다.
    for (const error of ['{"code":"INVALID_NODE_CONFIG"}', '{"message":"x"}']) {
      await db.query(`UPDATE node_execution SET error = $2 WHERE id = $1`, [
        failedRowId,
        error,
      ]);
      expect((await getRun()).status).toBe('failed');
    }
  }, 45_000);

  // -------------------------------------------------------------------------
  // 5) 본문의 입력 대기와 서브 워크플로우 호출
  // -------------------------------------------------------------------------

  describe('본문의 입력 대기와 서브 워크플로우 호출', () => {
    let api: WorkspaceApi;

    interface GraphNode {
      id: string;
      type: string;
      category: string;
      label: string;
      config: Record<string, unknown>;
    }
    type GraphEdge = [from: GraphNode, port: string, to: GraphNode];
    interface NodeRow {
      id: string;
      status: string;
      error: { code?: string; message?: string } | null;
      started_at: Date;
      finished_at: Date | null;
      parent_node_execution_id: string | null;
      background_run_id: string | null;
    }

    const node = (
      type: string,
      category: string,
      label: string,
      config: Record<string, unknown> = {},
    ): GraphNode => ({ id: randomUUID(), type, category, label, config });
    const background = () =>
      node('background', 'logic', 'Background', { maxDurationMs: 30_000 });
    const form = (label: string) =>
      node('form', 'presentation', label, {
        title: label,
        fields: [{ name: 'note', type: 'text', label: 'Note' }],
      });
    const buttons = (label: string) =>
      node('template', 'presentation', label, {
        template: '승인하시겠습니까?',
        buttons: [{ id: 'approve', label: '승인', type: 'port' }],
      });
    /** `ms` 동안 도는 코드 노드. 코드는 따로 만든 스레드에서 돌아 서버의 다른 작업을 막지 않는다. */
    const code = (label: string, ms = 0) =>
      node('code', 'data', label, {
        language: 'javascript',
        code: `const end = Date.now() + ${ms}; while (Date.now() < end) {} return { ran: true };`,
        timeout: 10,
      });
    const callSync = (label: string, workflowId: string) =>
      node('workflow', 'flow', label, { workflowId, mode: 'sync' });

    const saveGraph = async (
      nodes: GraphNode[],
      edges: GraphEdge[],
    ): Promise<string> => {
      const created = await api.post('/api/workflows', {
        name: uniqueName('bg-wait-wf'),
      });
      expect(created.status).toBe(201);
      const workflowId = created.body.data.id as string;
      const saved = await api.post(`/api/workflows/${workflowId}/save`, {
        nodes: nodes.map((n, i) => ({
          ...n,
          positionX: i * 240,
          positionY: 0,
        })),
        edges: edges.map(([from, sourcePort, to]) => ({
          sourceNodeId: from.id,
          sourcePort,
          targetNodeId: to.id,
          targetPort: 'in',
        })),
      });
      expect({ status: saved.status, error: saved.body.error }).toEqual({
        status: 200,
        error: undefined,
      });
      return workflowId;
    };

    const rowsOf = async (
      executionId: string,
      target: GraphNode,
    ): Promise<NodeRow[]> =>
      (
        await db.query<NodeRow>(
          `SELECT id, status, error, started_at, finished_at,
                  parent_node_execution_id,
                  output_data -> 'meta' ->> 'backgroundRunId' AS background_run_id
             FROM node_execution
            WHERE execution_id = $1 AND node_id = $2
            ORDER BY started_at`,
          [executionId, target.id],
        )
      ).rows;

    /** `target` 의 노드 실행 한 건이 끝날 때까지 기다린다. */
    const finishedRow = async (
      executionId: string,
      target: GraphNode,
    ): Promise<NodeRow> => {
      const deadline = Date.now() + 20_000;
      let last: NodeRow[] = [];
      while (Date.now() < deadline) {
        last = await rowsOf(executionId, target);
        if (last[0]?.finished_at) {
          expect(last).toHaveLength(1);
          return last[0];
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(
        `"${target.label}" 이 끝나지 않았다: ${JSON.stringify(last)}`,
      );
    };

    const executionRow = async (
      executionId: string,
    ): Promise<{ status: string; finished_at: Date | null }> =>
      (
        await db.query<{ status: string; finished_at: Date | null }>(
          'SELECT status, finished_at FROM execution WHERE id = $1',
          [executionId],
        )
      ).rows[0];

    const bodyResult = async (executionId: string, bg: GraphNode) => {
      const [row] = await rowsOf(executionId, bg);
      const res = await api.get(
        `/api/executions/${executionId}/background-runs/${row.background_run_id}`,
      );
      expect(res.status).toBe(200);
      return res.body.data as {
        status: string;
        nodeExecutions: {
          data: { nodeId: string; status: string; error: unknown }[];
        };
      };
    };

    const closedAt = (label: string) => ({
      status: 'skipped',
      error: {
        code: 'BACKGROUND_BODY_INPUT_WAIT',
        message: expect.stringContaining(`"${label}"`),
      },
      finished_at: expect.any(Date),
    });

    const answerForm = async (executionId: string): Promise<void> => {
      const answered = await api.post(
        `/api/executions/${executionId}/continue`,
        { formData: { note: 'parent-answer' } },
      );
      expect([200, 202]).toContain(answered.status);
    };

    beforeAll(() => {
      api = createWorkspaceApi(BASE_URL, owner.accessToken, workspaceId);
    });

    it('부모가 도는 동안 본문이 폼을 만나면 본문만 끝나고 부모는 running 으로 이어진다', async () => {
      const trigger = manualTriggerNode();
      const bg = background();
      const mainSlow = code('Main slow', 4_000);
      const bodyForm = form('Body form');
      const bodyAfter = code('Body after');
      const workflowId = await saveGraph(
        [trigger, bg, mainSlow, bodyForm, bodyAfter],
        [
          [trigger, 'out', bg],
          [bg, 'main', mainSlow],
          [bg, 'background', bodyForm],
          [bodyForm, 'out', bodyAfter],
        ],
      );

      const executionId = await startManually(api, workflowId);
      const closed = await finishedRow(executionId, bodyForm);
      expect(closed).toMatchObject(closedAt('Body form'));
      // 본문이 닫힌 뒤에 읽은 부모 상태다. 그 사이 부모가 끝났을 수는 있어도 대기로 바뀌면 안 된다.
      expect(['running', 'completed']).toContain(
        (await executionRow(executionId)).status,
      );

      expect(await waitForTerminal(api, executionId)).toBe('completed');
      const slow = await finishedRow(executionId, mainSlow);
      expect(slow.status).toBe('completed');
      // 본문은 부모가 코드 노드를 도는 동안 닫혔다.
      expect(closed.finished_at!.getTime()).toBeLessThan(
        slow.finished_at!.getTime(),
      );
      expect(await rowsOf(executionId, bodyAfter)).toHaveLength(0);

      const body = await bodyResult(executionId, bg);
      expect(body.status).toBe('completed');
      expect(body.nodeExecutions.data).toEqual([
        expect.objectContaining({
          nodeId: bodyForm.id,
          status: 'skipped',
          error: closedAt('Body form').error,
        }),
      ]);
    }, 60_000);

    it('부모가 폼을 기다리는 동안 본문이 버튼을 만나 끝나도 부모는 그대로 기다리고 답을 받아 이어진다', async () => {
      const trigger = manualTriggerNode();
      const bg = background();
      const mainForm = form('Main form');
      const mainAfter = code('Main after');
      const bodySlow = code('Body slow', 3_000);
      const bodySteps = ['Body step 1', 'Body step 2'].map((l) => code(l));
      const bodyButtons = buttons('Body buttons');
      const workflowId = await saveGraph(
        [trigger, bg, mainForm, mainAfter, bodySlow, ...bodySteps, bodyButtons],
        [
          [trigger, 'out', bg],
          [bg, 'main', mainForm],
          [mainForm, 'out', mainAfter],
          [bg, 'background', bodySlow],
          [bodySlow, 'success', bodySteps[0]],
          [bodySteps[0], 'success', bodySteps[1]],
          [bodySteps[1], 'success', bodyButtons],
        ],
      );

      const executionId = await startManually(api, workflowId);
      await waitForInput(api, executionId);
      const closed = await finishedRow(executionId, bodyButtons);
      expect(closed).toMatchObject(closedAt('Body buttons'));
      const [waiting] = await rowsOf(executionId, mainForm);
      expect(waiting.status).toBe('waiting_for_input');
      // 부모가 먼저 폼에 닿았고 본문은 그 뒤에 버튼을 만났다.
      expect(waiting.started_at.getTime()).toBeLessThan(
        closed.started_at.getTime(),
      );
      expect((await executionRow(executionId)).status).toBe(
        'waiting_for_input',
      );

      await answerForm(executionId);
      expect(await waitForTerminal(api, executionId)).toBe('completed');
      for (const target of [mainForm, mainAfter, bodySlow, ...bodySteps]) {
        // 본문이 지나간 노드를 부모가 재개하며 다시 돌리면 행이 둘이 된다.
        expect(await finishedRow(executionId, target)).toMatchObject({
          status: 'completed',
        });
      }
      expect((await finishedRow(executionId, bodyButtons)).status).toBe(
        'skipped',
      );
    }, 60_000);

    it('부모와 본문이 같은 서브 워크플로우의 폼에 닿으면 본문의 행만 닫히고 부모는 자기 행으로 이어진다', async () => {
      const subTrigger = manualTriggerNode();
      const subForm = form('Sub form');
      const subAfter = code('Sub after');
      const subWorkflowId = await saveGraph(
        [subTrigger, subForm, subAfter],
        [
          [subTrigger, 'out', subForm],
          [subForm, 'out', subAfter],
        ],
      );
      const trigger = manualTriggerNode();
      const bg = background();
      const mainCall = callSync('Main call', subWorkflowId);
      const bodySlow = code('Body slow', 3_000);
      const bodyCall = callSync('Body call', subWorkflowId);
      const workflowId = await saveGraph(
        [trigger, bg, mainCall, bodySlow, bodyCall],
        [
          [trigger, 'out', bg],
          [bg, 'main', mainCall],
          [bg, 'background', bodySlow],
          [bodySlow, 'success', bodyCall],
        ],
      );

      const executionId = await startManually(api, workflowId);
      await waitForInput(api, executionId);
      const bodyCallRow = await finishedRow(executionId, bodyCall);
      expect(bodyCallRow).toMatchObject(closedAt('Sub form'));
      const [mainCallRow] = await rowsOf(executionId, mainCall);
      const formRows = () => rowsOf(executionId, subForm);
      const inMain = { parent_node_execution_id: mainCallRow.id };
      const inBody = {
        ...closedAt('Sub form'),
        parent_node_execution_id: bodyCallRow.id,
      };
      // 본문의 행이 더 늦게 생겼다.
      expect(await formRows()).toMatchObject([
        { ...inMain, status: 'waiting_for_input' },
        inBody,
      ]);

      await answerForm(executionId);
      expect(await waitForTerminal(api, executionId)).toBe('completed');
      expect(await formRows()).toMatchObject([
        { ...inMain, status: 'completed' },
        inBody,
      ]);
      expect(await finishedRow(executionId, subAfter)).toMatchObject({
        ...inMain,
        status: 'completed',
      });
      expect(await finishedRow(executionId, mainCall)).toMatchObject({
        status: 'completed',
      });
    }, 60_000);

    it('부모가 끝난 뒤 본문이 부른 서브 워크플로우가 폼을 만나면 두 노드 행을 닫고 부모는 끝난 채로 남는다', async () => {
      const subTrigger = manualTriggerNode();
      const subForm = form('Sub form');
      const subAfter = code('Sub after');
      const subWorkflowId = await saveGraph(
        [subTrigger, subForm, subAfter],
        [
          [subTrigger, 'out', subForm],
          [subForm, 'out', subAfter],
        ],
      );
      const trigger = manualTriggerNode();
      const bg = background();
      const bodySlow = code('Body slow', 3_000);
      const call = callSync('Body call', subWorkflowId);
      const bodyAfter = code('Body after');
      const workflowId = await saveGraph(
        [trigger, bg, bodySlow, call, bodyAfter],
        [
          [trigger, 'out', bg],
          [bg, 'background', bodySlow],
          [bodySlow, 'success', call],
          [call, 'out', bodyAfter],
        ],
      );

      const executionId = await startManually(api, workflowId);
      expect(await waitForTerminal(api, executionId)).toBe('completed');
      const parent = await executionRow(executionId);

      const callRow = await finishedRow(executionId, call);
      expect(callRow).toMatchObject(closedAt('Sub form'));
      // 본문은 부모가 끝난 뒤에 서브 워크플로우를 불렀다.
      expect(parent.finished_at!.getTime()).toBeLessThan(
        callRow.started_at.getTime(),
      );
      expect(await finishedRow(executionId, subForm)).toMatchObject({
        ...closedAt('Sub form'),
        parent_node_execution_id: callRow.id,
      });
      expect(await rowsOf(executionId, subAfter)).toHaveLength(0);
      expect(await rowsOf(executionId, bodyAfter)).toHaveLength(0);
      expect(await executionRow(executionId)).toEqual(parent);
      expect((await bodyResult(executionId, bg)).status).toBe('completed');
    }, 60_000);

    it('본문에서 동기로 부른 서브 워크플로우가 끝까지 돌고 본문이 이어진다', async () => {
      const subTrigger = manualTriggerNode();
      const subWork = code('Sub work');
      const subWorkflowId = await saveGraph(
        [subTrigger, subWork],
        [[subTrigger, 'out', subWork]],
      );
      const trigger = manualTriggerNode();
      const bg = background();
      const call = callSync('Body call', subWorkflowId);
      const bodyAfter = code('Body after');
      const workflowId = await saveGraph(
        [trigger, bg, call, bodyAfter],
        [
          [trigger, 'out', bg],
          [bg, 'background', call],
          [call, 'out', bodyAfter],
        ],
      );

      const executionId = await startManually(api, workflowId);
      expect(await finishedRow(executionId, bodyAfter)).toMatchObject({
        status: 'completed',
      });
      expect((await rowsOf(executionId, call))[0]).toMatchObject({
        status: 'completed',
        error: null,
      });
      expect((await rowsOf(executionId, subWork))[0].status).toBe('completed');
      expect(await waitForTerminal(api, executionId)).toBe('completed');
    }, 60_000);

    it('동기로 부른 서브 워크플로우 안 Background 의 본문이 돈다', async () => {
      const subTrigger = manualTriggerNode();
      const subBg = background();
      const subBody = code('Sub body');
      const subWorkflowId = await saveGraph(
        [subTrigger, subBg, subBody],
        [
          [subTrigger, 'out', subBg],
          [subBg, 'background', subBody],
        ],
      );
      const trigger = manualTriggerNode();
      const call = callSync('Call', subWorkflowId);
      const workflowId = await saveGraph(
        [trigger, call],
        [[trigger, 'out', call]],
      );

      const executionId = await startManually(api, workflowId);
      expect(await finishedRow(executionId, subBody)).toMatchObject({
        status: 'completed',
        parent_node_execution_id: (await rowsOf(executionId, subBg))[0].id,
      });
      expect(await waitForTerminal(api, executionId)).toBe('completed');
      expect(await bodyResult(executionId, subBg)).toMatchObject({
        status: 'completed',
        nodeExecutions: {
          data: [{ nodeId: subBody.id, status: 'completed' }],
        },
      });
    }, 60_000);
  });
});
