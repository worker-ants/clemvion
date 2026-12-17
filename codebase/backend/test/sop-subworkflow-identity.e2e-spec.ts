import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import crypto, { randomUUID } from 'node:crypto';
import { sign } from 'jsonwebtoken';
import { Client } from 'pg';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * e2e: 서브 워크플로우 안의 SOP 노드에는 고객 식별(identity)이 없다(NERV Task `CLE-T-T632E3`).
 *
 * 근거: [웹채팅 고객 식별 「미결 사항」 · REQ-WCIDENT-025](CLE-WEBCHAT-IDENTITY#미결-사항),
 * [SOP 노드 「턴 맥락」](CLE-NODE-SOP-EXEC#턴-맥락), [워크플로우 호출 노드](CLE-NODE-SUBWF).
 *
 * 입력 매핑 키와 매핑 없이 넘어온 앞 노드 출력은 아무 키나 될 수 있다. 엔진이 비동기 자식 실행 입력을 거르지 않으면
 * `body` 나 `__triggerSource: 'webhook'` 가 함께 있을 때 최상위 `identity` 가 `$trigger.identity` 로 옮겨져, 자식
 * 실행의 SOP 노드가 서명 검증을 거치지 않은 principal 을 받는다. 동기 호출은 부모 실행 안에서 돌므로 부모의 검증
 * 결과가 안쪽 SOP 노드로 가지 않는지 본다(동기 호출 포함은 그 Task 질문의 답이다).
 *
 * 각 경우마다 자식 실행(동기면 부모 실행)의 저장 입력, SOP 노드의 `turn_start.identity` · `principal` 이 모두 비는지
 * 저장된 행으로 판정한다. e2e 의 LLM 스텁은 판단 응답을 만들지 못하므로 `sop-turn-identity.e2e-spec.ts` 처럼 대기에
 * 들어간 뒤 모델 설정을 지워 판단 호출을 실패하게 한다. 실제 모델 · 실제 쇼핑몰은 부르지 않는다.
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

/** 서명 검증을 거치지 않았는데 검증된 모양을 한 값. */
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

interface InputMapping {
  paramName: string;
  expression: string;
}

interface TurnResult {
  inputData: Record<string, unknown>;
  turnStart: Record<string, unknown>;
}

describe('서브 워크플로우 안의 SOP 노드 identity (e2e)', () => {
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
      name: uniqueName('sop-subwf-llm'),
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
      name: uniqueName('sop-subwf-book').slice(0, 100),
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

  const isIdentityMapping = (m: InputMapping) => m.paramName === 'identity';
  const identityMappingsOf = (n: SaveNode): InputMapping[] | null => {
    if (n.type !== 'workflow') return null;
    const mapping = n.config.inputMapping as InputMapping[] | undefined;
    return mapping?.some(isIdentityMapping) ? mapping : null;
  };

  /**
   * 노드를 일렬로 잇는 워크플로우를 만든다. `ports[i]` 는 i 번째 노드에서 나가는 포트다(기본 `out`).
   *
   * 저장은 워크플로우 호출 노드의 `identity` 입력 매핑을 거부한다(REQ-SUBWF-033). 이 파일은 그 거부가 생기기 전에
   * 저장된 매핑에서도 실행이 identity 를 넘기지 않는지 본다. 그래서 그 항목을 뺀 설정으로 저장한 뒤 원래 설정을
   * `node` 행에 직접 쓴다.
   */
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
    const legacy = nodes.filter((n) => identityMappingsOf(n) !== null);
    const saved = await api.post(`/api/workflows/${workflowId}/save`, {
      nodes: nodes.map((n, i) => {
        const mapping = identityMappingsOf(n);
        return {
          ...n,
          config: mapping
            ? {
                ...n.config,
                inputMapping: mapping.filter((m) => !isIdentityMapping(m)),
              }
            : n.config,
          positionX: i * 240,
          positionY: 0,
        };
      }),
      edges: nodes.slice(1).map((n, i) => ({
        sourceNodeId: nodes[i].id,
        sourcePort: ports[i] ?? 'out',
        targetNodeId: n.id,
        targetPort: 'in',
      })),
    });
    expect(saved.status).toBe(200);
    for (const n of legacy) {
      const r = await db.query(
        'UPDATE node SET config = $2::jsonb WHERE id = $1',
        [n.id, JSON.stringify(n.config)],
      );
      expect(r.rowCount).toBe(1);
    }
    return workflowId;
  }

  const trigger = (): SaveNode => ({
    id: randomUUID(),
    type: 'manual_trigger',
    category: 'trigger',
    label: 'Start',
    config: {},
  });

  const code = (body: string): SaveNode => ({
    id: randomUUID(),
    type: 'code',
    category: 'data',
    label: 'Forge',
    config: { language: 'javascript', code: body, timeout: 5 },
  });

  const callWorkflow = (
    workflowId: string,
    mode: 'sync' | 'async',
    inputMapping: InputMapping[],
  ): SaveNode => ({
    id: randomUUID(),
    type: 'workflow',
    category: 'flow',
    label: 'Call',
    config: { workflowId, mode, inputMapping },
  });

  /** manual_trigger → sop_agent 자식 워크플로우. */
  async function createChildSop(
    llmConfigId: string,
  ): Promise<{ workflowId: string; sopId: string }> {
    const sop: SaveNode = {
      id: randomUUID(),
      type: 'sop_agent',
      category: 'ai',
      label: 'Support',
      config: { procedureBookId: await createApprovedBook(), llmConfigId },
    };
    const workflowId = await saveChain('sop-subwf-child', [trigger(), sop]);
    return { workflowId, sopId: sop.id };
  }

  /** 부모 워크플로우에 웹채팅 웹훅 트리거(고객 식별 required)를 붙이고 서명한 identity 로 시작한다. */
  async function startSignedWebChat(workflowId: string): Promise<string> {
    const path = randomUUID();
    const created = await api.post('/api/triggers', {
      workflowId,
      type: 'webhook',
      name: uniqueName('sop-subwf-hook'),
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

  /**
   * SOP 노드가 대기하는 실행에서 모델 설정을 지우고 메시지를 보내 한 턴을 돌린다. 실행의 저장 입력과 그 턴의
   * `turn_start` 데이터를 돌려준다.
   */
  async function runOneTurn(
    executionId: string,
    sopId: string,
    llmId: string,
  ): Promise<TurnResult> {
    expect(
      await pollExecution(
        executionId,
        (s) => s === 'waiting_for_input' || TERMINAL.includes(s),
      ),
    ).toBe('waiting_for_input');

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
      uniqueEmail('sop-subwf'),
      db,
    );
    token = owner.accessToken;
    ownerId = owner.userId;
    ws = await createTeamWorkspace(BASE_URL, token, uniqueName('SOPSUBWF'));
  }, 60_000);

  afterAll(async () => {
    for (const id of createdTriggerIds) {
      await db
        .query('DELETE FROM trigger WHERE id = $1', [id])
        .catch(() => undefined);
    }
    if (db) await db.end();
  });

  it('비동기 호출 — 입력 매핑이 identity 와 body 를 넘겨도 자식 실행에는 identity 가 없다', async () => {
    const llmId = await createLlm();
    const child = await createChildSop(llmId);
    const parentId = await saveChain(
      'sop-subwf-parent',
      [
        trigger(),
        code(
          `return { forged: ${JSON.stringify(FORGED_IDENTITY)}, body: { message: 'hi' } };`,
        ),
        callWorkflow(child.workflowId, 'async', [
          { paramName: 'identity', expression: '{{ $input.forged }}' },
          { paramName: 'body', expression: '{{ $input.body }}' },
        ]),
      ],
      { 1: 'success' },
    );

    const childId = await childExecutionOf(await startManual(parentId));
    const turn = await runOneTurn(childId, child.sopId, llmId);

    expectNoIdentity(turn);
    expect(turn.inputData).not.toHaveProperty('identity');
    // identity 밖의 매핑 값은 그대로 들어간다.
    expect(turn.inputData.body).toEqual({ message: 'hi' });
  }, 60_000);

  it('비동기 호출 — 매핑 없이 넘어온 앞 노드 출력이 identity 모양이어도 자식 실행에는 identity 가 없다', async () => {
    const llmId = await createLlm();
    const child = await createChildSop(llmId);
    const parentId = await saveChain(
      'sop-subwf-parent',
      [
        trigger(),
        code(
          `return { identity: ${JSON.stringify(FORGED_IDENTITY)}, body: { message: 'hi' }, method: 'POST' };`,
        ),
        callWorkflow(child.workflowId, 'async', []),
      ],
      { 1: 'success' },
    );

    const childId = await childExecutionOf(await startManual(parentId));
    const turn = await runOneTurn(childId, child.sopId, llmId);

    expectNoIdentity(turn);
    expect(turn.inputData).not.toHaveProperty('identity');
    expect(turn.inputData.body).toEqual({ message: 'hi' });
  }, 60_000);

  it("비동기 호출 — 검증된 부모 identity 와 __triggerSource: 'webhook' 를 매핑해도 자식 실행에는 identity 가 없다", async () => {
    const llmId = await createLlm();
    const child = await createChildSop(llmId);
    const parentId = await saveChain('sop-subwf-parent', [
      trigger(),
      callWorkflow(child.workflowId, 'async', [
        { paramName: 'identity', expression: '{{ $trigger.identity }}' },
        { paramName: '__triggerSource', expression: 'webhook' },
      ]),
    ]);

    const parentExecutionId = await startSignedWebChat(parentId);
    const childId = await childExecutionOf(parentExecutionId);
    const turn = await runOneTurn(childId, child.sopId, llmId);

    // 대조군: 부모 실행에는 서명을 검증한 결과가 그대로 있다.
    expect((await inputDataOf(parentExecutionId)).identity).toEqual({
      userId: USER_ID,
      verified: true,
      method: 'hmac',
      source: null,
    });
    expectNoIdentity(turn);
    expect(turn.inputData).not.toHaveProperty('identity');
    expect(turn.inputData.__triggerSource).toBe('webhook');
  }, 60_000);

  it('동기 호출 — 검증된 부모 실행 안에서 돌아도 서브 워크플로우의 SOP 노드는 identity 를 받지 않는다', async () => {
    const llmId = await createLlm();
    const child = await createChildSop(llmId);
    const parentId = await saveChain('sop-subwf-parent', [
      trigger(),
      callWorkflow(child.workflowId, 'sync', [
        { paramName: 'identity', expression: '{{ $trigger.identity }}' },
        { paramName: 'body', expression: '{{ $trigger.body }}' },
      ]),
    ]);

    const parentExecutionId = await startSignedWebChat(parentId);
    // 동기 호출은 별도 실행을 만들지 않고 부모 실행 안에서 돈다.
    const turn = await runOneTurn(parentExecutionId, child.sopId, llmId);

    // 대조군: 부모 실행 입력에는 서명을 검증한 결과가 그대로 있다.
    expect(turn.inputData.identity).toEqual({
      userId: USER_ID,
      verified: true,
      method: 'hmac',
      source: null,
    });
    const children = await db.query(
      'SELECT id FROM execution WHERE parent_execution_id = $1',
      [parentExecutionId],
    );
    expect(children.rows).toHaveLength(0);
    expectNoIdentity(turn);
  }, 60_000);
});
