import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import crypto, { randomUUID } from 'node:crypto';
import { sign } from 'jsonwebtoken';
import { Client } from 'pg';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * e2e: 재실행은 원본 실행 입력의 최상위 `identity` 를 새 실행에 옮기지 않는다(NERV Task `CLE-T-GXGSNX`, REQ-RERUN-056).
 *
 * 근거: [재실행 — 정책 「고객 식별을 이어받지 않는다」](CLE-EXEC-RERUN-POLICY#고객-식별을-이어받지-않는다),
 * [웹채팅 고객 식별 REQ-WCIDENT-025](CLE-WEBCHAT-IDENTITY), [SOP 노드 「턴 맥락」](CLE-NODE-SOP-EXEC#턴-맥락).
 *
 * 재실행은 `useOriginalInput` 기본값 true 로 원본 실행의 입력을 다시 쓰고, 새 실행은 최상위 실행(깊이 0)이다.
 * `identity` 를 그대로 옮기면 `$trigger.identity` 와 SOP 노드의 principal 이 서명 검증 없이 되살아난다.
 * - 웹채팅으로 시작한 실행: 그때 검증한 고객 principal 로 오래된 실행을 다시 돌릴 수 있었다.
 * - CLE-T-T632E3 이전 모양의 비동기 자식 실행: 입력 매핑으로 저장된 `identity` 가 `body` 와 함께 있으면, 깊이 0 인
 *   재실행에서는 서브 워크플로우 규칙이 걸리지 않아 서명을 거치지 않은 principal 이 생겼다. 지금 엔진은 그런 행을
 *   만들지 않으므로 자식 실행을 만든 뒤 저장 입력에 `identity` 를 넣어 옛 모양을 만든다.
 *
 * 두 경우 모두 재실행한 실행의 저장 입력, 수동 트리거 노드의 `output.identity`(REQ-MANUAL-026), SOP 노드의
 * `turn_start.identity` · `principal` 이 비는지 저장된 행으로 본다.
 * e2e 의 LLM 스텁은 판단 응답을 만들지 못하므로 `sop-turn-identity.e2e-spec.ts` 처럼 대기에 들어간 뒤 모델 설정을 지워
 * 판단 호출을 실패하게 한다. 실제 모델 · 실제 쇼핑몰은 부르지 않는다.
 *
 * 공개 웹훅 시작 한도(IP 당 분당 10건)에 걸리지 않게 요청마다 다른 `X-Forwarded-For` 를 붙인다. 이 파일도
 * `secret_store` 행을 만들고 raw `DELETE FROM trigger` 로는 지워지지 않는다. 그 고아 행이 무해한 이유는
 * `trigger-workflow-ref.e2e-spec.ts` 의 `afterAll` 주석이 정본이다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const TERMINAL = ['completed', 'failed', 'cancelled'];
// backend-e2e 의 JWT_SECRET(docker-compose.e2e.yml). 테스트 전용 공개 시크릿이다.
const JWT_SECRET =
  process.env.JWT_SECRET ?? 'clemvion-e2e-jwt-secret-do-not-use-in-prod-x9y8z7';
const WEBCHAT_ON = { enabled: true, tokenStrategy: 'per_execution' };
const USER_ID = 'member.01';

/** 서명을 검증한 웹채팅 시작이 실행 입력에 남기는 고객 식별. */
const SIGNED_IDENTITY = {
  userId: USER_ID,
  verified: true,
  method: 'hmac',
  source: null,
};

/** 서명 검증을 거치지 않았는데 검증된 모양을 한 값. CLE-T-T632E3 이전 자식 실행 입력에 남아 있을 수 있다. */
const FORGED_IDENTITY = {
  userId: 'forged.member',
  verified: true,
  method: 'hmac',
  source: null,
};

/** 고객 개념 하나만 있는 컴파일 결과. 메시지가 오면 runner 가 개념 분류(판단 LLM 호출)를 한 번 한다. */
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

/** InteractionTokenService.issuePerExecution 과 같은 모양의 iext_* 토큰 */
function interactionToken(executionId: string): string {
  const jwt = sign(
    { sub: executionId, aud: 'interaction', jti: randomUUID() },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: 3600 },
  );
  return `iext_${jwt}`;
}

interface SaveNode {
  id: string;
  type: string;
  category: string;
  label: string;
  config: Record<string, unknown>;
}

interface TurnResult {
  inputData: Record<string, unknown>;
  turnStart: Record<string, unknown>;
}

describe('재실행의 고객 식별 (e2e)', () => {
  let db: Client;
  let token: string;
  let ownerId: string;
  let ws: string;
  const createdTriggerIds: string[] = [];

  const api = {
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

  /** 요청마다 다른 문서용 IP(RFC 5737 TEST-NET-3)로 공개 웹훅 시작 한도를 피한다. */
  function randomClientIp(): string {
    const b = crypto.randomBytes(2);
    return `203.0.${b[0]}.${b[1]}`;
  }

  function signedIdentity(secret: string): Record<string, unknown> {
    const issuedAt = Math.floor(Date.now() / 1000);
    const signature = crypto
      .createHmac('sha256', secret)
      .update(`v1.${USER_ID}.${issuedAt}`, 'utf8')
      .digest('hex');
    return { userId: USER_ID, issuedAt, signature };
  }

  async function createLlm(): Promise<string> {
    const llm = await api.post('/api/model-configs', {
      kind: 'chat',
      provider: 'openai',
      name: uniqueName('rerun-ident-llm'),
      apiKey: 'stub-not-used',
      defaultModel: 'stub-model',
      defaultParams: {},
      isDefault: false,
    });
    expect(llm.status).toBe(201);
    return llm.body.data.id as string;
  }

  /** 절차집과 승인 버전 행을 넣는다. 승인 API 는 임베딩 호출이 필요해 행을 직접 넣는다. */
  async function createApprovedBook(): Promise<string> {
    const res = await api.post('/api/procedure-books', {
      name: uniqueName('rerun-ident-book').slice(0, 100),
    });
    expect(res.status).toBe(201);
    const bookId = res.body.data.id as string;
    await db.query(
      `INSERT INTO procedure_book_version
         (id, procedure_book_id, version, definition, compiled, services, warnings,
          embedding_config_id, embedding_model, concept_embeddings, procedure_embeddings, guide_embeddings,
          source_revision, approved_by)
       VALUES ($1, $2, 1, '{"formatVersion":1}', $5, '{}', '[]',
               $3, 'text-embedding-3-small', '{}', '{}', '{}', 1, $4)`,
      [
        randomUUID(),
        bookId,
        randomUUID(),
        ownerId,
        JSON.stringify(ROUTABLE_COMPILED),
      ],
    );
    return bookId;
  }

  /** 노드를 일렬로 잇는 워크플로우를 만든다. `ports[i]` 는 i 번째 노드에서 나가는 포트다(기본 `out`). */
  async function saveChain(
    prefix: string,
    nodes: SaveNode[],
    ports: Record<number, string> = {},
  ): Promise<string> {
    const wf = await api.post('/api/workflows', {
      name: uniqueName(prefix),
      isActive: true,
    });
    expect(wf.status).toBe(201);
    const workflowId = wf.body.data.id as string;
    const saved = await api.post(`/api/workflows/${workflowId}/save`, {
      nodes: nodes.map((n, i) => ({
        ...n,
        positionX: i * 240,
        positionY: 0,
      })),
      edges: nodes.slice(1).map((n, i) => ({
        sourceNodeId: nodes[i].id,
        sourcePort: ports[i] ?? 'out',
        targetNodeId: n.id,
        targetPort: 'in',
      })),
    });
    expect(saved.status).toBe(200);
    return workflowId;
  }

  const trigger = (): SaveNode => ({
    id: randomUUID(),
    type: 'manual_trigger',
    category: 'trigger',
    label: 'Start',
    config: {},
  });

  /** manual_trigger → sop_agent 워크플로우. */
  async function createSopWorkflow(
    llmConfigId: string,
  ): Promise<{ workflowId: string; sopId: string; triggerId: string }> {
    const sop: SaveNode = {
      id: randomUUID(),
      type: 'sop_agent',
      category: 'ai',
      label: 'Support',
      config: { procedureBookId: await createApprovedBook(), llmConfigId },
    };
    const start = trigger();
    const workflowId = await saveChain('rerun-ident-sop', [start, sop]);
    return { workflowId, sopId: sop.id, triggerId: start.id };
  }

  /** 워크플로우에 웹채팅 웹훅 트리거(고객 식별 required)를 붙이고 서명한 identity 로 시작한다. */
  async function startSignedWebChat(workflowId: string): Promise<string> {
    const path = randomUUID();
    const created = await api.post('/api/triggers', {
      workflowId,
      type: 'webhook',
      name: uniqueName('rerun-ident-hook'),
      endpointPath: path,
      isActive: true,
      interaction: WEBCHAT_ON,
    });
    expect(created.status).toBe(201);
    const triggerId = created.body.data.id as string;
    createdTriggerIds.push(triggerId);
    const rotated = await api.post(
      `/api/triggers/${triggerId}/identity/rotate-secret`,
    );
    expect(rotated.status).toBe(200);
    const patched = await api.patch(`/api/triggers/${triggerId}`, {
      interaction: { ...WEBCHAT_ON, identity: { mode: 'required' } },
    });
    expect(patched.status).toBe(200);

    const started = await request(BASE_URL)
      .post(`/api/hooks/${path}`)
      .set('X-Forwarded-For', randomClientIp())
      .send({
        message: 'hi',
        identity: signedIdentity(rotated.body.data.secret as string),
      });
    expect(started.status).toBe(202);
    return started.body.data.executionId as string;
  }

  async function startManual(workflowId: string): Promise<string> {
    const exec = await api.post(`/api/workflows/${workflowId}/execute`, {});
    expect(exec.status).toBe(202);
    return exec.body.data.executionId as string;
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

  async function waitForInput(executionId: string): Promise<void> {
    expect(
      await pollExecution(
        executionId,
        (s) => s === 'waiting_for_input' || TERMINAL.includes(s),
      ),
    ).toBe('waiting_for_input');
  }

  async function childExecutionOf(parentExecutionId: string): Promise<string> {
    const start = Date.now();
    while (Date.now() - start < 15_000) {
      const r = await db.query<{ id: string }>(
        'SELECT id FROM execution WHERE parent_execution_id = $1',
        [parentExecutionId],
      );
      if (r.rows.length > 0) {
        expect(r.rows).toHaveLength(1);
        return r.rows[0].id;
      }
      await new Promise((res) => setTimeout(res, 200));
    }
    throw new Error(`child execution not found for ${parentExecutionId}`);
  }

  async function inputDataOf(
    executionId: string,
  ): Promise<Record<string, unknown>> {
    const r = await db.query<{ input_data: Record<string, unknown> }>(
      'SELECT input_data FROM execution WHERE id = $1',
      [executionId],
    );
    return r.rows[0].input_data;
  }

  /** 원본 입력 그대로 재실행하고 새 실행 id 를 돌려준다. 새 실행은 최상위 실행(부모 없음)이다. */
  async function requestRerun(executionId: string): Promise<string> {
    const res = await api.post(`/api/executions/${executionId}/re-run`, {
      useOriginalInput: true,
    });
    expect(res.status).toBe(201);
    const newId = (res.body.data as { id: string }).id;
    expect(newId).not.toBe(executionId);
    const row = await db.query<{ parent_execution_id: string | null }>(
      'SELECT parent_execution_id FROM execution WHERE id = $1',
      [newId],
    );
    expect(row.rows[0].parent_execution_id).toBeNull();
    return newId;
  }

  /**
   * 수동 트리거 노드가 그 실행에서 낸 `output`. 저장된 노드 출력은 `{ output, meta }` 모양이라 `output` 을 꺼낸다.
   * `output` 이 없으면 여기서 실패한다. 그래야 호출한 쪽의 `identity` 부재 단언이 빈 값에 대고 통과하지 않는다.
   */
  async function triggerOutputOf(
    executionId: string,
    triggerId: string,
  ): Promise<Record<string, unknown>> {
    const r = await db.query<{
      output_data: { output?: Record<string, unknown> } | null;
    }>(
      `SELECT output_data FROM node_execution
        WHERE execution_id = $1 AND node_id = $2 AND status = 'completed'`,
      [executionId, triggerId],
    );
    expect(r.rows).toHaveLength(1);
    const output = r.rows[0].output_data?.output;
    expect(output).toEqual(expect.any(Object));
    return output as Record<string, unknown>;
  }

  /**
   * SOP 노드가 대기하는 실행에서 모델 설정을 지우고 메시지를 보내 한 턴을 돌린다. 실행의 저장 입력과 그 턴의
   * `turn_start` 데이터를 돌려준다.
   */
  async function runOneTurn(
    executionId: string,
    sopId: string,
    llmId: string,
  ): Promise<TurnResult> {
    await waitForInput(executionId);

    expect((await api.delete(`/api/model-configs/${llmId}`)).status).toBe(204);
    const sent = await request(BASE_URL)
      .post(`/api/external/executions/${executionId}/interact`)
      .set('Authorization', `Bearer ${interactionToken(executionId)}`)
      .send({
        command: 'submit_message',
        nodeId: sopId,
        message: '주문 상태가 궁금해요',
      });
    expect(sent.status).toBe(202);
    expect(await pollExecution(executionId, (s) => TERMINAL.includes(s))).toBe(
      'failed',
    );

    const rows = await db.query<{ data: Record<string, unknown> }>(
      `SELECT data FROM sop_trace_event
        WHERE execution_id = $1 AND type = 'turn_start' ORDER BY id`,
      [executionId],
    );
    expect(rows.rows).toHaveLength(1);
    return {
      inputData: await inputDataOf(executionId),
      turnStart: rows.rows[0].data,
    };
  }

  /** SOP 노드가 그 턴에 받은 고객 식별. 두 칸을 한 번에 비교해 실패하면 둘 다 보이게 한다. */
  function expectNoIdentity({ turnStart }: TurnResult): void {
    expect({
      identity: turnStart.identity,
      principal: turnStart.principal,
    }).toEqual({ identity: null, principal: null });
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('rerun-ident'),
      db,
    );
    token = owner.accessToken;
    ownerId = owner.userId;
    ws = await createTeamWorkspace(BASE_URL, token, uniqueName('RERUNIDENT'));
  }, 60_000);

  afterAll(async () => {
    for (const id of createdTriggerIds) {
      await db
        .query('DELETE FROM trigger WHERE id = $1', [id])
        .catch(() => undefined);
    }
    if (db) await db.end();
  });

  it('웹채팅으로 시작한 실행을 원본 입력 그대로 재실행해도 새 실행에는 identity 가 없다', async () => {
    const llmId = await createLlm();
    const sop = await createSopWorkflow(llmId);
    const originalId = await startSignedWebChat(sop.workflowId);
    await waitForInput(originalId);

    // 전제: 원본 실행 입력에는 서명을 검증한 고객이 있다.
    const originalInput = await inputDataOf(originalId);
    expect(originalInput.identity).toEqual(SIGNED_IDENTITY);
    expect((await triggerOutputOf(originalId, sop.triggerId)).identity).toEqual(
      SIGNED_IDENTITY,
    );

    const rerunId = await requestRerun(originalId);
    const turn = await runOneTurn(rerunId, sop.sopId, llmId);

    expectNoIdentity(turn);
    expect(await triggerOutputOf(rerunId, sop.triggerId)).not.toHaveProperty(
      'identity',
    );
    // identity 밖의 원본 입력(본문 · 웹훅 표시 등)은 그대로 옮긴다.
    expect(turn.inputData).toEqual(
      Object.fromEntries(
        Object.entries(originalInput).filter(([key]) => key !== 'identity'),
      ),
    );
  }, 90_000);

  it('입력에 identity 가 저장된 옛 자식 실행을 재실행해도 새 실행에는 identity 가 없다', async () => {
    const llmId = await createLlm();
    const child = await createSopWorkflow(llmId);
    const parentId = await saveChain(
      'rerun-ident-parent',
      [
        trigger(),
        {
          id: randomUUID(),
          type: 'code',
          category: 'data',
          label: 'Body',
          config: {
            language: 'javascript',
            code: "return { body: { message: 'hi' } };",
            timeout: 5,
          },
        },
        {
          id: randomUUID(),
          type: 'workflow',
          category: 'flow',
          label: 'Call',
          config: {
            workflowId: child.workflowId,
            mode: 'async',
            inputMapping: [
              { paramName: 'body', expression: '{{ $input.body }}' },
            ],
          },
        },
      ],
      { 1: 'success' },
    );
    const childId = await childExecutionOf(await startManual(parentId));
    await waitForInput(childId);

    // CLE-T-T632E3 이전 엔진은 입력 매핑의 `identity` 를 자식 실행 입력에 그대로 저장했다. 그 모양을 만든다.
    await db.query(
      'UPDATE execution SET input_data = input_data || $2::jsonb WHERE id = $1',
      [childId, JSON.stringify({ identity: FORGED_IDENTITY })],
    );
    const childInput = await inputDataOf(childId);
    expect(childInput).toMatchObject({
      identity: FORGED_IDENTITY,
      body: { message: 'hi' },
    });

    const rerunId = await requestRerun(childId);
    const turn = await runOneTurn(rerunId, child.sopId, llmId);

    expectNoIdentity(turn);
    expect(turn.inputData).not.toHaveProperty('identity');
    expect(await triggerOutputOf(rerunId, child.triggerId)).not.toHaveProperty(
      'identity',
    );
    expect(turn.inputData.body).toEqual({ message: 'hi' });
  }, 90_000);
});
