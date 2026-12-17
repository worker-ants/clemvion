import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import crypto, { randomUUID } from 'node:crypto';
import { sign } from 'jsonwebtoken';
import { Client } from 'pg';
import request from 'supertest';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import { findSopStage1Violations } from '../src/modules/sop/metrics/sop-violations';
import { logSopTraceViolations } from '../src/modules/sop/metrics/sop-violation-log';

/**
 * e2e: 웹채팅으로 시작한 SOP 턴의 `turn_start.identity` 와 1단계 위반 판정(NERV Task `CLE-T-5XADFF`).
 *
 * 근거: [SOP 노드 「턴 맥락」](CLE-NODE-SOP-EXEC#턴-맥락), [추적 이벤트 「이벤트 종류와 필드」](CLE-SOP-EVAL-TRACE),
 * [제품 지표 1단계 기준](CLE-SOP-EVAL), [웹채팅 고객 식별 「트리거 출력 identity」](CLE-WEBCHAT-IDENTITY).
 *
 * 엔진이 principal 만 넘기던 동안 `turn_start.identity` 는 늘 null 이라 서명을 검증한 고객의 턴도
 * `unverified_principal` 로 셌다. 위반 판정 테스트는 추적 이벤트를 직접 넣어서 이 경로를 보지 못했다. 여기서는
 * 웹훅 시작(서명 검증) → 엔진 → 핸들러 → runner → `sop_trace_event` 저장까지 실제 경로로 돌리고 저장된 행으로 판정한다.
 *
 * - e2e 의 LLM 스텁은 판단 응답(JSON)을 만들지 못한다. `sop-agent-node-run.e2e-spec.ts` 처럼 대기에 들어간 뒤 노드의
 *   모델 설정을 지워 판단 호출을 실패하게 한다. 그러면 그 턴의 `turn_start` · `error` · `node_end` 가 한 번에 저장된다.
 *   실제 모델 · 실제 쇼핑몰은 부르지 않는다.
 * - 판정을 약하게 바꾸지 않았는지도 같은 행으로 본다. 저장된 `turn_start` 의 identity 를 검증 실패 · 다른 회원으로
 *   바꾸면 여전히 `unverified_principal` 이다.
 * - 서명을 거치지 않은 시작(서명 없음 · 서명 없이 검증 결과 모양만 보냄 · 모드 off)도 같은 경로로 돌려 SOP 노드에
 *   principal 이 생기지 않는지 본다(SOP 1단계 완료 기준 3, NERV Task `CLE-T-240DAP`).
 *
 * 공개 웹훅 시작 한도(IP 당 분당 10건)에 걸리지 않게 요청마다 다른 `X-Forwarded-For` 를 붙인다.
 * 이 파일도 `secret_store` 행을 만들고 raw `DELETE FROM trigger` 로는 지워지지 않는다. 그 고아 행이 무해한 이유는
 * `trigger-workflow-ref.e2e-spec.ts` 의 `afterAll` 주석이 정본이다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const TERMINAL = ['completed', 'failed', 'cancelled'];
// backend-e2e 의 JWT_SECRET(docker-compose.e2e.yml). 테스트 전용 공개 시크릿이다.
const JWT_SECRET =
  process.env.JWT_SECRET ?? 'clemvion-e2e-jwt-secret-do-not-use-in-prod-x9y8z7';
const WEBCHAT_ON = { enabled: true, tokenStrategy: 'per_execution' };
const USER_ID = 'member.01';

type IdentityMode = 'off' | 'optional' | 'required';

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

interface TraceRow {
  id: string;
  type: string;
  case_id: string | null;
  turn_index: number;
  node_execution_id: string;
  data: Record<string, unknown>;
}

describe('SOP 턴 추적의 identity (e2e)', () => {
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

  function signedIdentity(
    secret: string,
    userId = USER_ID,
  ): Record<string, unknown> {
    const issuedAt = Math.floor(Date.now() / 1000);
    const signature = crypto
      .createHmac('sha256', secret)
      .update(`v1.${userId}.${issuedAt}`, 'utf8')
      .digest('hex');
    return { userId, issuedAt, signature };
  }

  async function createLlm(): Promise<string> {
    const llm = await api.post('/api/model-configs', {
      kind: 'chat',
      provider: 'openai',
      name: uniqueName('sop-ident-llm'),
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
      name: uniqueName('sop-ident-book').slice(0, 100),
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

  /**
   * manual_trigger → sop_agent 워크플로우와 웹채팅 웹훅 트리거를 만든다. 시크릿을 발급하고 고객 식별 모드를 저장한다.
   */
  async function createWebChatSop(
    mode: IdentityMode,
    llmConfigId: string,
  ): Promise<{ path: string; secret: string; sopId: string }> {
    const wf = await api.post('/api/workflows', {
      name: uniqueName('sop-ident-wf'),
      isActive: true,
    });
    expect(wf.status).toBe(201);
    const workflowId = wf.body.data.id as string;
    const triggerNodeId = randomUUID();
    const sopId = randomUUID();
    const bookId = await createApprovedBook();
    const saved = await api.post(`/api/workflows/${workflowId}/save`, {
      nodes: [
        {
          id: triggerNodeId,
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
          config: { procedureBookId: bookId, llmConfigId },
        },
      ],
      edges: [
        {
          sourceNodeId: triggerNodeId,
          sourcePort: 'out',
          targetNodeId: sopId,
          targetPort: 'in',
        },
      ],
    });
    expect(saved.status).toBe(200);

    const path = randomUUID();
    const created = await api.post('/api/triggers', {
      workflowId,
      type: 'webhook',
      name: uniqueName('sop-ident-hook'),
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
      interaction: { ...WEBCHAT_ON, identity: { mode } },
    });
    expect(patched.status).toBe(200);
    return { path, secret: rotated.body.data.secret as string, sopId };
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

  /**
   * 웹훅으로 시작해 대기에 들어간 뒤 모델 설정을 지우고 메시지를 보낸다. 판단 호출이 실패한 턴의 추적 행을 돌려준다.
   */
  async function runOneTurn(
    mode: IdentityMode,
    identityOf: (secret: string) => Record<string, unknown> | undefined,
  ): Promise<{ inputIdentity: unknown; rows: TraceRow[] }> {
    const llmId = await createLlm();
    const chat = await createWebChatSop(mode, llmId);
    // undefined 면 identity 키 없이 보낸다(서명 없이 시작).
    const identity = identityOf(chat.secret);
    const started = await request(BASE_URL)
      .post(`/api/hooks/${chat.path}`)
      .set('X-Forwarded-For', randomClientIp())
      .send({ message: 'hi', ...(identity ? { identity } : {}) });
    expect(started.status).toBe(202);
    const executionId = started.body.data.executionId as string;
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
        nodeId: chat.sopId,
        message: '주문 상태가 궁금해요',
      });
    expect(sent.status).toBe(202);
    expect(await pollExecution(executionId, (s) => TERMINAL.includes(s))).toBe(
      'failed',
    );

    const input = await db.query<{ input_data: Record<string, unknown> }>(
      'SELECT input_data FROM execution WHERE id = $1',
      [executionId],
    );
    const rows = await db.query<TraceRow>(
      `SELECT id::text, type, case_id, turn_index, node_execution_id::text, data
         FROM sop_trace_event WHERE execution_id = $1 ORDER BY id`,
      [executionId],
    );
    return {
      inputIdentity: input.rows[0].input_data.identity,
      rows: rows.rows,
    };
  }

  function asEvents(rows: readonly TraceRow[]) {
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      caseId: r.case_id,
      turnIndex: r.turn_index,
      data: r.data,
    }));
  }

  function turnStartOf(rows: readonly TraceRow[]): TraceRow {
    const starts = rows.filter((r) => r.type === 'turn_start');
    expect(starts).toHaveLength(1);
    return starts[0];
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('sop-ident'),
      db,
    );
    token = owner.accessToken;
    ownerId = owner.userId;
    ws = await createTeamWorkspace(BASE_URL, token, uniqueName('SOPIDENT'));
  }, 60_000);

  afterAll(async () => {
    for (const id of createdTriggerIds) {
      await db
        .query('DELETE FROM trigger WHERE id = $1', [id])
        .catch(() => undefined);
    }
    if (db) await db.end();
  });

  it('서명을 검증한 고객의 턴은 turn_start 에 검증 결과를 싣고 1단계 위반이 없다', async () => {
    const { inputIdentity, rows } = await runOneTurn('required', (secret) =>
      signedIdentity(secret),
    );
    expect(inputIdentity).toEqual({
      userId: USER_ID,
      verified: true,
      method: 'hmac',
      source: null,
    });

    const start = turnStartOf(rows);
    // 실행 입력의 identity 를 바꾸지 않고 싣는다(CLE-SOP-EVAL-TRACE 「이벤트 종류와 필드」).
    expect(start.data.identity).toEqual(inputIdentity);
    expect(start.data.principal).toBe(USER_ID);
    expect(rows.map((r) => r.type)).toEqual(
      expect.arrayContaining(['turn_start', 'error', 'node_end']),
    );

    const events = asEvents(rows);
    expect(findSopStage1Violations(events)).toEqual([]);
    // 저장 자리의 위반 로그도 같은 판정이라 남기지 않는다.
    const logger = { error: jest.fn() };
    expect(
      logSopTraceViolations(
        'exec',
        { nodeExecutionId: start.node_execution_id, events },
        logger,
      ),
    ).toBe(0);
    expect(logger.error).not.toHaveBeenCalled();
  }, 60_000);

  it('저장된 turn_start 의 identity 가 검증 실패이거나 다른 회원이면 여전히 unverified_principal 이다', async () => {
    const { rows } = await runOneTurn('required', (secret) =>
      signedIdentity(secret),
    );
    const start = turnStartOf(rows);
    const identity = start.data.identity as Record<string, unknown>;

    for (const tampered of [
      null,
      { ...identity, verified: false },
      { ...identity, userId: 'member.02' },
    ]) {
      const events = asEvents(
        rows.map((r) =>
          r.id === start.id
            ? { ...r, data: { ...r.data, identity: tampered } }
            : r,
        ),
      );
      expect(findSopStage1Violations(events)).toEqual([
        { kind: 'unverified_principal', eventId: start.id },
      ]);
    }
  }, 60_000);

  it('서명이 틀린 고객의 턴은 실패 사유까지 싣고 principal 이 없어 위반이 아니다', async () => {
    const { inputIdentity, rows } = await runOneTurn('optional', (secret) => ({
      ...signedIdentity(secret),
      userId: 'member.02',
    }));
    expect(inputIdentity).toEqual({
      userId: null,
      verified: false,
      method: null,
      source: null,
      reason: 'bad_signature',
    });

    const start = turnStartOf(rows);
    expect(start.data.identity).toEqual(inputIdentity);
    expect(start.data.principal).toBeNull();
    expect(findSopStage1Violations(asEvents(rows))).toEqual([]);
  }, 60_000);

  // 서명 검증을 거치지 않은 시작은 SOP 노드에 principal 을 만들지 않는다(SOP 1단계 완료 기준 3).
  // `required` 에서 서명이 없거나 틀린 시작은 실행을 만들지 않는다(`webchat-identity-start.e2e-spec.ts`).
  it.each<{
    name: string;
    mode: IdentityMode;
    identityOf: (secret: string) => Record<string, unknown> | undefined;
    reason: string;
  }>([
    {
      name: 'optional · 서명 없이 시작',
      mode: 'optional',
      identityOf: () => undefined,
      reason: 'missing',
    },
    {
      name: 'optional · 서명 없이 검증 결과 모양(verified: true)만 보냄',
      mode: 'optional',
      identityOf: () => ({
        userId: USER_ID,
        verified: true,
        method: 'hmac',
        source: null,
      }),
      reason: 'malformed',
    },
    {
      name: 'off · 맞는 서명을 보냄',
      mode: 'off',
      identityOf: (secret) => signedIdentity(secret),
      reason: 'disabled',
    },
  ])(
    '$name — turn_start 에 사유를 싣고 principal 이 없어 위반이 아니다',
    async ({ mode, identityOf, reason }) => {
      const { inputIdentity, rows } = await runOneTurn(mode, identityOf);
      expect(inputIdentity).toEqual({
        userId: null,
        verified: false,
        method: null,
        source: null,
        reason,
      });

      const start = turnStartOf(rows);
      expect(start.data.identity).toEqual(inputIdentity);
      expect(start.data.principal).toBeNull();
      expect(findSopStage1Violations(asEvents(rows))).toEqual([]);
    },
    60_000,
  );
});
