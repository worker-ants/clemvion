import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { sign } from 'jsonwebtoken';
import { Client } from 'pg';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import { connectWs, waitForEvent, type SubscribedAck } from './helpers/ws';

/**
 * e2e: SOP 에이전트 노드의 첫 진입 · 대기 체크포인트 · 대화 종료(CLE-NODE-SOP-EXEC, CLE-NODE-SOP-OUTPUT,
 * NERV Task `CLE-T-EGV30Q`).
 *
 * 턴 결과 · 출력 매핑 · 에러 코드 경우는 unit(`sop-agent.handler.spec.ts` · `execution-engine.service.sop-agent.spec.ts`)이
 * 덮는다. 여기서는 unit 이 mock 으로 건너뛰는 것을 실제 Postgres · 큐 · 재수화로 본다.
 *
 * - 절차집 · 최신 승인 버전 조회(워크스페이스 범위)
 * - 대기 체크포인트의 JSONB 왕복. 대화 종료는 cold 재개라 체크포인트를 읽지 못하면 `RESUME_INCOMPATIBLE_STATE` 로 끝난다.
 * - 메모리 전용 필드(`principal` · `sopNodeConfig`)가 체크포인트에 남지 않는다
 * - 포트로 나갈 때 `node_end` 추적이 마지막 노드 출력과 같은 트랜잭션으로 `sop_trace_event` 에 들어간다
 *   (CLE-SOP-EVAL-TRACE 「저장 시점」). e2e 의 LLM 스텁은 판단 응답(JSON)을 만들지 못해 메시지 턴은 돌리지 않는다.
 *   턴을 한 번 돈 것처럼 체크포인트의 승인 버전을 DB 에서 채운 뒤 대화를 끝낸다.
 * - 커밋된 그 묶음이 `execution:` 채널에 `execution.sop_trace` 로 seq 없이 나가고 노드 완료 이벤트보다 먼저 오며, 조회 API
 *   가 같은 id 로 돌려준다(CLE-SOP-EVAL-TRACE 「실시간 전달」 「조회 API」, NERV Task `CLE-T-746E1B`).
 * - 메시지 턴의 LLM 호출이 실패하면 고정 안내 · `error` 추적 · 실패한 노드 출력이 한 번에 남는다
 *   (CLE-EXEC-STATE-TURNFAIL, NERV Task `CLE-T-2S9SVW`). 대기에 들어간 뒤 노드의 모델 설정을 지워
 *   판단 호출의 설정 조회를 실패하게 한다. 스텁은 응답을 늘 돌려주므로 LLM 에러를 이렇게만 만들 수 있다.
 * - 확인 카드 대기의 외부 표면(NERV Task `CLE-T-1P8H31`): EIA 상태 조회가 `sop_confirmation` 을 `ai_conversation`
 *   으로 합치고 카드 · 선택지를 `context.nodeOutput.conversationConfig` 에 싣는다. `submit_form` 카드 응답은 형식이
 *   틀리면 400 `VALIDATION_ERROR` 이고, 형식이 맞으면 202 로 받는다. 보류 카드가 없으면 턴을 돌리지 않고 같은 카드로
 *   다시 기다린다(REQ-SOPNODE-029 · 030 · 031). 그때 응답 이벤트(`execution.ai_message`)는 나가지 않고 같은 대기만
 *   `execution.waiting_for_input` 으로 한 번 다시 나간다(NERV Task `CLE-T-TK1TMJ`). 스텁으로는 카드 턴을 돌릴 수 없어
 *   카드 턴이 남기는 저장 출력을 DB 에 넣는다.
 *
 * 액터는 Owner 한 명이다. 테스트는 순서대로 돈다(`maxWorkers: 1`).
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const TERMINAL = ['completed', 'failed', 'cancelled'];
// backend-e2e 의 JWT_SECRET(docker-compose.e2e.yml). 테스트 전용 공개 시크릿이다.
const JWT_SECRET =
  process.env.JWT_SECRET ?? 'clemvion-e2e-jwt-secret-do-not-use-in-prod-x9y8z7';

/**
 * 고객 개념 하나만 있는 컴파일 결과. 메시지가 오면 runner 가 개념 분류(판단 LLM 호출)를 한 번 한다.
 * 절차 · 도구 · 안내 문서는 없다.
 */
const ROUTABLE_COMPILED = {
  formatVersion: 1,
  ontology: { classes: [], instances: [], relations: [], edges: [] },
  concepts: [{ id: 'order', label: '주문 조회', guides: [], system: false }],
  procedures: [],
  tools: [],
  guides: [],
  adjacency: {},
  entryProcedureIds: [],
};

/** runner 의 auth 분류 고정 안내(CLE-NODE-SOP-EXEC 「에러」) */
const AUTH_GUIDANCE =
  '상담 설정에 문제가 있어 답하지 못했습니다. 담당자에게 알려 주세요.';

/** InteractionTokenService.issuePerExecution 과 같은 모양의 iext_* 토큰 */
function interactionToken(executionId: string): string {
  const jwt = sign(
    { sub: executionId, aud: 'interaction', jti: randomUUID() },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: 3600 },
  );
  return `iext_${jwt}`;
}

interface NodeRow {
  status: string;
  output_data: Record<string, unknown> | null;
  error: Record<string, unknown> | null;
}

describe('SOP 에이전트 노드 실행 (e2e)', () => {
  let db: Client;
  let token: string;
  let ownerId: string;
  let ws: string;
  let llmConfigId: string;

  const api = {
    post: (url: string, body: object = {}) =>
      request(BASE_URL)
        .post(url)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', ws)
        .send(body),
    get: (url: string) =>
      request(BASE_URL)
        .get(url)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', ws),
    delete: (url: string) =>
      request(BASE_URL)
        .delete(url)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Workspace-Id', ws),
  };

  async function createBook(): Promise<string> {
    const res = await api.post('/api/procedure-books', {
      name: uniqueName('sop-run-book').slice(0, 100),
    });
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  }

  /** 승인 버전 행을 넣는다. 승인 API 는 임베딩 호출이 필요해 `procedure-book-approve.e2e-spec.ts` 가 따로 본다. */
  async function insertVersion(
    bookId: string,
    version: number,
    compiled: object = { tools: [] },
  ): Promise<void> {
    await db.query(
      `INSERT INTO procedure_book_version
         (id, procedure_book_id, version, definition, compiled, services, warnings,
          embedding_config_id, embedding_model, concept_embeddings, procedure_embeddings, guide_embeddings,
          source_revision, approved_by)
       VALUES ($1, $2, $3, '{"formatVersion":1}', $6, '{}', '[]',
               $4, 'text-embedding-3-small', '{}', '{}', '{}', $3, $5)`,
      [
        randomUUID(),
        bookId,
        version,
        randomUUID(),
        ownerId,
        JSON.stringify(compiled),
      ],
    );
  }

  /** manual_trigger → sop_agent 워크플로우를 만들고 실행해 executionId 를 돌려준다. */
  async function run(
    bookId: string,
    llm: string = llmConfigId,
  ): Promise<{
    executionId: string;
    sopId: string;
  }> {
    const wf = await api.post('/api/workflows', {
      name: uniqueName('sop-run-wf'),
    });
    expect(wf.status).toBe(201);
    const workflowId = wf.body.data.id as string;
    const triggerId = randomUUID();
    const sopId = randomUUID();
    const saved = await api.post(`/api/workflows/${workflowId}/save`, {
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
          positionX: 240,
          positionY: 0,
          config: { procedureBookId: bookId, llmConfigId: llm },
        },
      ],
      edges: [
        {
          sourceNodeId: triggerId,
          sourcePort: 'out',
          targetNodeId: sopId,
          targetPort: 'in',
        },
      ],
    });
    expect(saved.status).toBe(200);
    const exec = await api.post(`/api/workflows/${workflowId}/execute`, {});
    expect(exec.status).toBe(202);
    return { executionId: exec.body.data.executionId as string, sopId };
  }

  async function pollExecution(
    executionId: string,
    done: (status: string) => boolean,
    timeoutMs = 20_000,
  ): Promise<string> {
    const start = Date.now();
    let last = '';
    while (Date.now() - start < timeoutMs) {
      const res = await api.get(`/api/executions/${executionId}`);
      if (res.status === 200) {
        last = (res.body.data as { status: string }).status;
        if (done(last)) return last;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`poll timed out at status=${last} (${executionId})`);
  }

  async function nodeRow(
    executionId: string,
    nodeId: string,
  ): Promise<NodeRow> {
    const r = await db.query<NodeRow>(
      `SELECT status, output_data, error FROM node_execution
         WHERE execution_id = $1 AND node_id = $2
         ORDER BY started_at DESC LIMIT 1`,
      [executionId, nodeId],
    );
    return r.rows[0];
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(BASE_URL, uniqueEmail('sop-run'), db);
    token = owner.accessToken;
    ownerId = owner.userId;
    ws = await createTeamWorkspace(BASE_URL, token, uniqueName('SOPRUN'));
    const llm = await api.post('/api/model-configs', {
      kind: 'chat',
      provider: 'openai',
      name: uniqueName('sop-run-llm'),
      apiKey: 'stub-not-used',
      defaultModel: 'stub-model',
      defaultParams: {},
      isDefault: false,
    });
    expect(llm.status).toBe(201);
    llmConfigId = llm.body.data.id as string;
  }, 60_000);

  afterAll(async () => {
    if (db) await db.end();
  });

  it('승인 버전이 있으면 LLM 없이 대화 대기에 들어가고 대화 종료로 user_ended 포트를 나간다', async () => {
    const book = await createBook();
    await insertVersion(book, 1);
    const { executionId, sopId } = await run(book);

    const parked = await pollExecution(
      executionId,
      (s) => s === 'waiting_for_input' || TERMINAL.includes(s),
    );
    expect(parked).toBe('waiting_for_input');

    const waiting = await nodeRow(executionId, sopId);
    expect(waiting.status).toBe('waiting_for_input');
    const out = waiting.output_data as Record<string, unknown>;
    expect(out.meta).toMatchObject({ interactionType: 'ai_conversation' });
    expect(
      (out.output as { result: Record<string, unknown> }).result,
    ).toMatchObject({
      endReason: null,
      turnCount: 0,
      message: '',
      cases: [],
      principal: null,
    });
    // 대기 체크포인트는 SOP 필드를 싣고 메모리 전용 필드는 남기지 않는다.
    const checkpoint = out._resumeCheckpoint as Record<string, unknown>;
    expect(checkpoint).toMatchObject({
      sopStateVersion: 1,
      sessionId: expect.any(String),
      tokens: { input: 0, output: 0, total: 0, thinking: 0 },
      turnDebugHistory: [],
      state: expect.objectContaining({ cases: [], lastVersion: null }),
    });
    expect(checkpoint).not.toHaveProperty('principal');
    expect(checkpoint).not.toHaveProperty('sopNodeConfig');
    expect(out).not.toHaveProperty('_resumeState');

    const ended = await request(BASE_URL)
      .post(`/api/external/executions/${executionId}/interact`)
      .set('Authorization', `Bearer ${interactionToken(executionId)}`)
      .send({ command: 'end_conversation', nodeId: sopId });
    expect(ended.status).toBe(202);

    const final = await pollExecution(executionId, (s) => TERMINAL.includes(s));
    expect(final).toBe('completed');
    const done = await nodeRow(executionId, sopId);
    expect(done.status).toBe('completed');
    const doneOut = done.output_data as Record<string, unknown>;
    expect(doneOut.port).toBe('user_ended');
    expect(
      (doneOut.output as { result: Record<string, unknown> }).result,
    ).toMatchObject({
      endReason: 'user_ended',
      sessionId: checkpoint.sessionId,
      turnCount: 0,
    });
  }, 60_000);

  it('대화를 끝내면 node_end 추적을 마지막 노드 출력과 함께 sop_trace_event 에 남긴다', async () => {
    const book = await createBook();
    await insertVersion(book, 1);
    const { executionId, sopId } = await run(book);
    expect(
      await pollExecution(
        executionId,
        (s) => s === 'waiting_for_input' || TERMINAL.includes(s),
      ),
    ).toBe('waiting_for_input');

    // 턴을 한 번 돈 체크포인트로 만든다. 승인 버전이 없으면 node_end 를 남기지 않는다.
    const marked = await db.query<{ id: string; session_id: string }>(
      `UPDATE node_execution
          SET output_data = jsonb_set(output_data, '{_resumeCheckpoint,state,lastVersion}', '1')
        WHERE execution_id = $1 AND node_id = $2 AND status = 'waiting_for_input'
        RETURNING id, output_data->'_resumeCheckpoint'->>'sessionId' AS session_id`,
      [executionId, sopId],
    );
    expect(marked.rowCount).toBe(1);
    const { id: nodeExecutionId, session_id: sessionId } = marked.rows[0];
    const before = await db.query(
      'SELECT 1 FROM sop_trace_event WHERE execution_id = $1',
      [executionId],
    );
    expect(before.rowCount).toBe(0);

    // 대화를 끝내기 전에 실행 채널을 구독해 커밋 뒤 발행되는 추적 묶음과 이벤트 순서를 받는다.
    // WS 는 X-Workspace-Id 헤더 없이 토큰의 활성 워크스페이스로 소유권을 본다. 팀 워크스페이스로 전환한 토큰으로 붙는다.
    const switched = await request(BASE_URL)
      .post(`/api/auth/workspaces/${ws}/switch`)
      .set('Authorization', `Bearer ${token}`)
      .send();
    expect(switched.status).toBe(200);
    const wsToken = (switched.body.data as { accessToken: string }).accessToken;
    const socket = await connectWs(BASE_URL, wsToken);
    const received: string[] = [];
    socket.onAny((event: string) => received.push(event));
    let tracePayload: Record<string, unknown>;
    try {
      const channel = `execution:${executionId}`;
      const subscribed = waitForEvent<SubscribedAck>(socket, 'subscribed');
      socket.emit('subscribe', { channel });
      expect(await subscribed).toEqual({ success: true, channel });

      const trace = waitForEvent<Record<string, unknown>>(
        socket,
        'execution.sop_trace',
      );
      const completed = waitForEvent(socket, 'execution.node.completed');
      const ended = await request(BASE_URL)
        .post(`/api/external/executions/${executionId}/interact`)
        .set('Authorization', `Bearer ${interactionToken(executionId)}`)
        .send({ command: 'end_conversation', nodeId: sopId });
      expect(ended.status).toBe(202);
      [tracePayload] = await Promise.all([trace, completed]);
    } finally {
      socket.close();
    }
    expect(await pollExecution(executionId, (s) => TERMINAL.includes(s))).toBe(
      'completed',
    );

    const done = await nodeRow(executionId, sopId);
    expect(done.status).toBe('completed');
    expect((done.output_data as Record<string, unknown>).port).toBe(
      'user_ended',
    );
    const rows = await db.query<Record<string, unknown>>(
      `SELECT workspace_id, node_execution_id, node_id, session_id, turn_index, case_id,
              book_id, book_version, type, data
         FROM sop_trace_event WHERE execution_id = $1 ORDER BY id`,
      [executionId],
    );
    expect(rows.rows).toEqual([
      {
        workspace_id: ws,
        node_execution_id: nodeExecutionId,
        node_id: sopId,
        session_id: sessionId,
        turn_index: 1,
        case_id: null,
        book_id: book,
        book_version: 1,
        type: 'node_end',
        data: { port: 'user_ended', cases: [], turns: 0 },
      },
    ]);

    // 실시간 전달: 저장한 id 를 싣고 seq 는 없으며 노드 완료보다 먼저 온다.
    const stored = await db.query<{ id: string }>(
      'SELECT id::text FROM sop_trace_event WHERE execution_id = $1',
      [executionId],
    );
    const storedId = Number(stored.rows[0].id);
    expect(tracePayload).toEqual({
      executionId,
      nodeId: sopId,
      nodeExecutionId,
      sessionId,
      events: [
        {
          id: storedId,
          type: 'node_end',
          turnIndex: 1,
          caseId: null,
          bookId: book,
          bookVersion: 1,
          at: expect.any(String),
          data: { port: 'user_ended', cases: [], turns: 0 },
        },
      ],
      timestamp: expect.any(String),
    });
    expect(received.indexOf('execution.sop_trace')).toBeLessThan(
      received.indexOf('execution.node.completed'),
    );

    // 조회 API 는 같은 id 로 돌려준다. 실시간으로 받은 마지막 id 뒤는 비어 있다.
    const listed = await api.get(`/api/executions/${executionId}/sop-trace`);
    expect(listed.status).toBe(200);
    expect(
      (listed.body.data.items as Array<{ id: number }>).map((e) => e.id),
    ).toEqual([storedId]);
    const after = await api.get(
      `/api/executions/${executionId}/sop-trace?afterId=${storedId}`,
    );
    expect(after.body.data.items).toEqual([]);
  }, 60_000);

  it('확인 카드 대기는 상태 조회에서 ai_conversation 으로 합쳐 카드 · 선택지를 싣고 카드 응답은 형식을 검사한 뒤 받는다', async () => {
    const book = await createBook();
    await insertVersion(book, 1);
    const { executionId, sopId } = await run(book);
    expect(
      await pollExecution(
        executionId,
        (s) => s === 'waiting_for_input' || TERMINAL.includes(s),
      ),
    ).toBe('waiting_for_input');

    // 카드 턴이 남기는 저장 출력: 대기 표면 sop_confirmation 과 conversationConfig 의 카드 · 선택지.
    const card = {
      caseId: 'case-1',
      actionId: 'act-1',
      version: 3,
      procedureName: '주문 취소',
      actionKind: 'update',
      level: 'confirm',
      summary: '주문 O-1 을 취소합니다.',
      values: [
        {
          name: 'orderId',
          label: '주문 번호',
          value: 'O-1',
          source: 'api',
          aiGenerated: false,
          editable: false,
          needsCheck: false,
        },
      ],
    };
    const choice = {
      caseId: 'case-2',
      options: [
        { procedureId: 'refund', label: '환불' },
        { procedureId: 'exchange', label: '교환' },
      ],
    };
    const prompts = { pendingConfirmations: [card], pendingChoices: [choice] };
    const updated = await db.query(
      `UPDATE node_execution
          SET output_data = output_data
            || jsonb_build_object('conversationConfig', $3::jsonb)
            || jsonb_build_object('meta', COALESCE(output_data->'meta', '{}'::jsonb)
                 || '{"interactionType":"sop_confirmation"}'::jsonb)
        WHERE execution_id = $1 AND node_id = $2 AND status = 'waiting_for_input'`,
      [executionId, sopId, JSON.stringify(prompts)],
    );
    expect(updated.rowCount).toBe(1);

    const iext = interactionToken(executionId);
    const status = await request(BASE_URL)
      .get(`/api/external/executions/${executionId}`)
      .set('Authorization', `Bearer ${iext}`);
    expect(status.status).toBe(200);
    const data = status.body.data as {
      currentNode: Record<string, unknown>;
      context: {
        interactionType: string;
        nodeOutput: Record<string, unknown>;
      };
    };
    expect(data.currentNode).toEqual({
      id: sopId,
      type: 'sop_agent',
      interactionType: 'ai_conversation',
    });
    expect(data.context.interactionType).toBe('ai_conversation');
    expect(data.context.nodeOutput.conversationConfig).toEqual(prompts);
    expect(data.context.nodeOutput.meta).toMatchObject({
      interactionType: 'ai_conversation',
    });
    // 엔진 내부 체크포인트는 외부 허용 목록 밖이다.
    expect(data.context.nodeOutput).not.toHaveProperty('_resumeCheckpoint');

    // 형식이 틀린 카드 응답은 발행 전에 400 으로 거부하고 대기를 그대로 둔다.
    const invalid = await request(BASE_URL)
      .post(`/api/external/executions/${executionId}/interact`)
      .set('Authorization', `Bearer ${iext}`)
      .send({
        command: 'submit_form',
        nodeId: sopId,
        data: {
          decision: 'confirm',
          caseId: 'case-1',
          actionId: 'act-1',
          version: '3',
        },
      });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
    expect(invalid.body.error.details).toEqual([
      expect.objectContaining({ field: 'version', code: 'INVALID_FIELD' }),
    ]);
    expect((await nodeRow(executionId, sopId)).status).toBe(
      'waiting_for_input',
    );

    // 형식이 맞으면 받는다. 이 대기의 runner 상태에는 보류 카드가 없으므로 턴을 돌리지 않고 같은 카드로 다시
    // 기다린다. 재개 뒤의 대기 이벤트를 실행 채널에서 받아 확인한다(내부 WebSocket 은 엔진 값을 그대로 받는다).
    const switched = await request(BASE_URL)
      .post(`/api/auth/workspaces/${ws}/switch`)
      .set('Authorization', `Bearer ${token}`)
      .send();
    expect(switched.status).toBe(200);
    const wsToken = (switched.body.data as { accessToken: string }).accessToken;
    const socket = await connectWs(BASE_URL, wsToken);
    const received: string[] = [];
    socket.onAny((event: string) => received.push(event));
    let rewaited: Record<string, unknown>;
    try {
      const channel = `execution:${executionId}`;
      const subscribed = waitForEvent<SubscribedAck>(socket, 'subscribed');
      socket.emit('subscribe', { channel });
      expect(await subscribed).toEqual({ success: true, channel });
      const waitingAgain = waitForEvent<Record<string, unknown>>(
        socket,
        'execution.waiting_for_input',
      );
      const accepted = await request(BASE_URL)
        .post(`/api/external/executions/${executionId}/interact`)
        .set('Authorization', `Bearer ${iext}`)
        .send({
          command: 'submit_form',
          nodeId: sopId,
          data: {
            decision: 'confirm',
            caseId: 'case-1',
            actionId: 'act-1',
            version: 3,
          },
        });
      expect(accepted.status).toBe(202);
      rewaited = await waitingAgain;
    } finally {
      socket.close();
    }
    expect(rewaited.interactionType).toBe('sop_confirmation');
    expect(
      (rewaited.nodeOutput as Record<string, unknown>).conversationConfig,
    ).toMatchObject(prompts);
    // 턴을 돌리지 않았으니 응답이 없다. 직전 응답을 `execution.ai_message` 로 다시 보내지 않고 같은 대기만 한 번 보낸다
    // (CLE-NODE-SOP-EXEC 「응답」, NERV Task CLE-T-TK1TMJ). 응답 이벤트는 대기 이벤트보다 먼저 나가므로 대기를 받은 지금
    // 없으면 나가지 않은 것이다.
    expect(received).not.toContain('execution.ai_message');
    expect(
      received.filter((e) => e === 'execution.waiting_for_input'),
    ).toHaveLength(1);

    const again = await nodeRow(executionId, sopId);
    expect(again.status).toBe('waiting_for_input');
    const againOut = again.output_data as Record<string, unknown>;
    expect(againOut.meta).toMatchObject({
      interactionType: 'sop_confirmation',
    });
    expect(againOut.conversationConfig).toEqual(prompts);
    // 턴을 돌리지 않았으니 대화 기록과 턴 수는 그대로다.
    expect(
      (againOut.output as { result: Record<string, unknown> }).result,
    ).toMatchObject({ turnCount: 0, messages: [] });
  }, 60_000);

  it('승인 버전이 없으면 대기 없이 SOP_BOOK_NOT_APPROVED 로 error 포트를 나간다', async () => {
    const book = await createBook();
    const { executionId, sopId } = await run(book);

    await pollExecution(executionId, (s) => TERMINAL.includes(s));
    const row = await nodeRow(executionId, sopId);
    expect(row.status).toBe('failed');
    const out = row.output_data as Record<string, unknown>;
    expect(out).not.toHaveProperty('_resumeCheckpoint');
    expect((out.output as Record<string, unknown>).error).toEqual({
      code: 'SOP_BOOK_NOT_APPROVED',
      message: expect.any(String),
      details: { retryable: false },
    });
    expect((out.output as Record<string, unknown>).result).toEqual({
      cases: [],
      turnCount: 0,
    });
  }, 60_000);

  it('메시지 턴의 LLM 호출이 실패하면 고정 안내 · error 추적과 함께 error 포트로 실패한다', async () => {
    // 이 테스트만 쓰는 모델 설정이다. 대기에 들어간 뒤 지워 판단 호출의 설정 조회를 실패하게 한다.
    const llm = await api.post('/api/model-configs', {
      kind: 'chat',
      provider: 'openai',
      name: uniqueName('sop-run-gone'),
      apiKey: 'stub-not-used',
      defaultModel: 'stub-model',
      defaultParams: {},
      isDefault: false,
    });
    expect(llm.status).toBe(201);
    const goneLlmId = llm.body.data.id as string;
    const book = await createBook();
    await insertVersion(book, 1, ROUTABLE_COMPILED);
    const { executionId, sopId } = await run(book, goneLlmId);
    expect(
      await pollExecution(
        executionId,
        (s) => s === 'waiting_for_input' || TERMINAL.includes(s),
      ),
    ).toBe('waiting_for_input');
    const parked = await db.query<{ id: string }>(
      `SELECT id FROM node_execution
         WHERE execution_id = $1 AND node_id = $2 AND status = 'waiting_for_input'`,
      [executionId, sopId],
    );
    expect(parked.rowCount).toBe(1);
    const nodeExecutionId = parked.rows[0].id;

    expect((await api.delete(`/api/model-configs/${goneLlmId}`)).status).toBe(
      204,
    );

    // 실패 마감이 커밋된 뒤 응답 → 추적 → 노드 실패 순서로 나가는지 실행 채널을 구독해 본다
    // (CLE-EXEC-STATE-TURNFAIL 「보내는 이벤트」). WS 는 토큰의 활성 워크스페이스로 소유권을 본다.
    const switched = await request(BASE_URL)
      .post(`/api/auth/workspaces/${ws}/switch`)
      .set('Authorization', `Bearer ${token}`)
      .send();
    expect(switched.status).toBe(200);
    const wsToken = (switched.body.data as { accessToken: string }).accessToken;
    const socket = await connectWs(BASE_URL, wsToken);
    const received: string[] = [];
    socket.onAny((event: string) => received.push(event));
    let tracePayload: Record<string, unknown>;
    try {
      const channel = `execution:${executionId}`;
      const subscribed = waitForEvent<SubscribedAck>(socket, 'subscribed');
      socket.emit('subscribe', { channel });
      expect(await subscribed).toEqual({ success: true, channel });

      const trace = waitForEvent<Record<string, unknown>>(
        socket,
        'execution.sop_trace',
      );
      const nodeFailed = waitForEvent(socket, 'execution.node.failed');
      const sent = await request(BASE_URL)
        .post(`/api/external/executions/${executionId}/interact`)
        .set('Authorization', `Bearer ${interactionToken(executionId)}`)
        .send({
          command: 'submit_message',
          nodeId: sopId,
          message: '주문 상태가 궁금해요',
        });
      expect(sent.status).toBe(202);
      [tracePayload] = await Promise.all([trace, nodeFailed]);
    } finally {
      socket.close();
    }
    expect(await pollExecution(executionId, (s) => TERMINAL.includes(s))).toBe(
      'failed',
    );

    const row = await nodeRow(executionId, sopId);
    expect(row.status).toBe('failed');
    const out = row.output_data as Record<string, unknown>;
    expect(out.port).toBe('error');
    // auth 는 다시 시도할 수 없어 재시도 상태를 남기지 않는다. 재개 상태와 저장용 추적 행도 출력에 없다.
    expect(out).not.toHaveProperty('_retryState');
    expect(out).not.toHaveProperty('_resumeState');
    expect(out).not.toHaveProperty('_sopTraceRows');
    const output = out.output as Record<string, unknown>;
    expect(output.error).toEqual({
      code: 'LLM_CALL_FAILED',
      message: expect.any(String),
      details: { llmErrorClass: 'auth', retryable: false },
    });
    // 턴 전 상태로 끝나고 고정 안내가 마지막 assistant 메시지다.
    expect(output.result).toMatchObject({
      endReason: 'error',
      message: AUTH_GUIDANCE,
      turnCount: 0,
      cases: [],
    });
    expect(
      (output.result as { messages: unknown[] }).messages.slice(-2),
    ).toEqual([
      { role: 'user', content: '주문 상태가 궁금해요' },
      { role: 'assistant', content: AUTH_GUIDANCE },
    ]);

    // 실패한 노드 출력과 같은 트랜잭션으로 그 턴의 추적과 node_end(error) 가 들어간다.
    const rows = await db.query<{
      node_execution_id: string;
      turn_index: number;
      book_version: number;
      type: string;
      data: Record<string, unknown>;
    }>(
      `SELECT node_execution_id, turn_index, book_version, type, data
         FROM sop_trace_event WHERE execution_id = $1 ORDER BY id`,
      [executionId],
    );
    const types = rows.rows.map((r) => r.type);
    expect(types).toContain('error');
    expect(types.at(-1)).toBe('node_end');
    expect(types.indexOf('error')).toBeLessThan(types.length - 1);
    for (const r of rows.rows) {
      expect(r).toMatchObject({
        node_execution_id: nodeExecutionId,
        turn_index: 1,
        book_version: 1,
      });
    }
    expect(rows.rows[types.indexOf('error')].data).toMatchObject({
      scope: 'llm',
      kind: 'auth',
    });
    expect(rows.rows.at(-1)!.data).toEqual({
      port: 'error',
      cases: [],
      turns: 0,
    });

    // 커밋한 그 묶음을 저장한 id 그대로 보낸다. 고정 안내 응답 뒤, 노드 실패 앞이다.
    const stored = await db.query<{ id: string; type: string }>(
      `SELECT id::text, type FROM sop_trace_event
         WHERE execution_id = $1 ORDER BY sop_trace_event.id`,
      [executionId],
    );
    expect(tracePayload).toMatchObject({
      executionId,
      nodeId: sopId,
      nodeExecutionId,
    });
    expect(
      (tracePayload.events as Array<{ id: number; type: string }>).map((e) => [
        e.id,
        e.type,
      ]),
    ).toEqual(stored.rows.map((r) => [Number(r.id), r.type]));
    const aiMessageAt = received.indexOf('execution.ai_message');
    expect(aiMessageAt).toBeGreaterThanOrEqual(0);
    expect(aiMessageAt).toBeLessThan(received.indexOf('execution.sop_trace'));
    expect(received.indexOf('execution.sop_trace')).toBeLessThan(
      received.indexOf('execution.node.failed'),
    );
  }, 60_000);
});
