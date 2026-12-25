import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';

import {
  SopScenarioDto,
  SopScenarioListDto,
} from '../src/modules/sop/scenarios/dto/responses/sop-scenario-response.dto';
import {
  SopScenarioResultDto,
  SopScenarioRunDto,
} from '../src/modules/sop/scenarios/dto/responses/sop-scenario-run-response.dto';
import {
  assertMatchesContract,
  contractForDto,
} from '../src/shared/testing/response-contract';
import {
  createTeamWorkspace,
  inviteAndAccept,
  registerAndLogin,
} from './helpers/auth';
import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { createStubLlm } from './helpers/sop-workflow';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';

/**
 * e2e: 시나리오 테스트 API(NERV Task CLE-T-SQXE4V, 스펙 CLE-SOP-SCENARIO).
 *
 * 실제 큐 · 워커 · Postgres 로 시나리오를 만들고 돌려 결과를 읽는 흐름, 권한, 워크스페이스 경계를 본다. 시한 · 정리 · 동시
 * 요청의 SQL 은 `sop-scenario-store.e2e-spec.ts` 가 본다.
 *
 * e2e 의 LLM 스텁은 받은 글의 앞 200자를 되돌려준다. 그래서 개념의 이름을 답 모양의 JSON 으로 지으면 후보 목록이 되돌아와
 * 그 개념을 고른 답이 된다(`sop-inbox.e2e-spec.ts` 와 같은 방법이다). 개념 분류 말고는 LLM 이 판단할 것이 없는 절차를 쓴다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const RUN_TIMEOUT_MS = 30_000;

/** 회원의 쿠폰을 조회해 확인 카드를 보이고 확인하면 쓰는 절차 하나. 바인딩은 닿지 않는 HTTP 도구다. */
const BOOK = {
  formatVersion: 1,
  ontology: {
    classes: [
      { id: 'Topic', label: '주제', anchorable: true },
      {
        id: 'Coupon',
        label: '쿠폰',
        identifier: 'couponNo',
        owner: 'member',
        properties: ['couponNo', 'member'],
        verifyTool: 'coupons.get',
      },
    ],
    instances: [
      { id: 'coupon', classId: 'Topic', label: '{"primary":"coupon"}' },
    ],
    relations: [{ name: 'handledBy', traversable: true }],
    edges: [{ from: 'coupon', to: 'coupon_use', name: 'handledBy' }],
  },
  procedures: [
    {
      id: 'coupon_use',
      label: '쿠폰 쓰기',
      entry: true,
      terminal: true,
      needs: {
        쿠폰번호: {
          type: { kind: 'string' },
          acquire: [
            {
              api: 'coupons.get',
              params: { member: '$principal.userId' },
              path: 'couponNo',
            },
          ],
        },
      },
      automation: 'confirm',
      action: {
        toolId: 'coupons.use',
        type: 'update',
        params: { couponNo: '쿠폰번호' },
        idempotencyKey: ['쿠폰번호'],
      },
      outputs: { 접수번호: 'receiptNo' },
    },
  ],
  tools: [
    {
      id: 'coupons.get',
      type: 'read',
      access: 'owner',
      owner: { class: 'Coupon', via: 'member' },
      requiredRoles: ['customer'],
      input: { member: { kind: 'string' } },
      output: { couponNo: { kind: 'string' } },
      binding: {
        service: 'http',
        method: 'GET',
        path: '/coupons',
        params: { query: { member: '$input.member' } },
        responseExample: { couponNo: 'C-1', member: 'm-1' },
        output: { couponNo: 'couponNo' },
        owner: { path: 'member' },
      },
    },
    {
      id: 'coupons.use',
      type: 'update',
      access: 'owner',
      owner: { class: 'Coupon', via: 'member' },
      requiredRoles: ['customer'],
      input: { couponNo: { kind: 'string' } },
      output: { receiptNo: { kind: 'string' } },
      binding: {
        service: 'http',
        method: 'POST',
        path: '/coupons/{couponNo}/use',
        params: { path: { couponNo: '$input.couponNo' } },
        responseExample: { receiptNo: 'R-1' },
        output: { receiptNo: 'receiptNo' },
        owner: {
          check: 'coupons.get',
          params: { member: '$principal.userId' },
        },
      },
    },
  ],
};
/** 간선이 없는 절차를 가리켜 승인 검증에 걸리는 초안 */
const BROKEN_BOOK = {
  ...BOOK,
  ontology: {
    ...BOOK.ontology,
    edges: [{ from: 'coupon', to: 'gone', name: 'handledBy' }],
  },
};

const SECRET = 'hunter2-e2e-secret';
const TOOL_VALUES = {
  'coupons.get': [{ kind: 'output', output: { couponNo: 'C-1' } }],
  'coupons.use': [{ kind: 'output', output: { receiptNo: 'R-7' } }],
};
type Turn = { input: Record<string, unknown>; expect?: unknown };
const definitionOf = (turns: Turn[], tools: object = TOOL_VALUES) => ({
  now: '2026-12-10T09:00:00+09:00',
  customer: { verified: true, userId: 'm-1' },
  tools,
  turns,
});
const ASK: Turn = {
  input: { kind: 'message', text: `쿠폰 쓸래요 password: ${SECRET}` },
};
const CONFIRM: Turn = { input: { kind: 'confirm' } };
const expecting = (turn: Turn, expectation: object): Turn => ({
  ...turn,
  expect: expectation,
});
const PASSING = definitionOf([
  expecting(ASK, {
    turnEnd: 'awaiting_confirm',
    cases: [
      {
        concept: 'coupon',
        collected: { 쿠폰번호: { value: 'C-1', source: 'api' } },
        pendingAction: { toolContractId: 'coupons.use' },
      },
    ],
  }),
  expecting(CONFIRM, { turnEnd: 'completed' }),
]);

interface Run {
  id: string;
  status: string;
  failureReason: string | null;
  inputTokens: number;
  outputTokens: number;
  cancelRequested: boolean;
  finishedAt: string | null;
  results: {
    resultId: string;
    scenarioId: string;
    status: string;
    stopReason: string | null;
    finishedTurns: number;
  }[];
  [key: string]: unknown;
}

describe('시나리오 테스트 API (e2e)', () => {
  let db: Client;
  let owner: WorkspaceApi;
  let editor: WorkspaceApi;
  let viewer: WorkspaceApi;
  let outsider: WorkspaceApi;
  /** 다른 워크스페이스 사용자가 이 워크스페이스를 헤더에 적어 부른다 */
  let trespasser: WorkspaceApi;
  let editorId: string;
  let workspaceId: string;
  let modelConfigId: string;
  let bookId: string;
  let revision: number;
  let passingId: string;

  const urlOf = (path: string, book = bookId) =>
    `/api/procedure-books/${book}/${path}`;
  const answerOf = (res: request.Response): string =>
    `${res.status} ${res.body?.error?.code ?? ''}`.trim();
  const dataOf = <T>(res: request.Response, status: number): T => {
    expect(answerOf(res)).toBe(String(status));
    return res.body.data as T;
  };

  async function createBook(api: WorkspaceApi): Promise<string> {
    const res = await api.post('/api/procedure-books', {
      name: uniqueName('scenario-book').slice(0, 100),
    });
    return dataOf<{ id: string }>(res, 201).id;
  }
  async function saveDraft(book: string, definition: object): Promise<number> {
    const read = dataOf<{ draft: { revision: number } }>(
      await editor.get(`/api/procedure-books/${book}`),
      200,
    );
    const saved = await editor.patch(`/api/procedure-books/${book}`, {
      definition,
      expectedRevision: read.draft.revision,
    });
    return dataOf<{ draft: { revision: number } }>(saved, 200).draft.revision;
  }
  async function createScenario(
    name: string,
    definition: object,
    book = bookId,
  ): Promise<string> {
    const res = await editor.post(urlOf('scenarios', book), {
      name,
      definition,
    });
    return dataOf<{ id: string }>(res, 201).id;
  }

  const runBody = (scenarioIds: string[], target?: object) => ({
    target: target ?? { kind: 'draft', expectedRevision: revision },
    scenarioIds,
    modelConfigId,
  });
  async function readRun(runId: string, book = bookId): Promise<Run> {
    return dataOf<Run>(
      await editor.get(urlOf(`scenario-runs/${runId}`, book)),
      200,
    );
  }
  /** 돌리고 끝날 때까지 기다린다. */
  async function run(scenarioIds: string[], target?: object): Promise<Run> {
    const started = dataOf<Run>(
      await editor.post(urlOf('scenario-runs'), runBody(scenarioIds, target)),
      202,
    );
    return waitForEnd(started.id);
  }
  async function waitForEnd(runId: string): Promise<Run> {
    const until = Date.now() + RUN_TIMEOUT_MS;
    for (;;) {
      const now = await readRun(runId);
      if (now.finishedAt !== null) return now;
      if (Date.now() > until) {
        throw new Error(`run ${runId} did not finish: ${JSON.stringify(now)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  const readResult = async (resultId: string) =>
    dataOf<{
      definition: { turns: Turn[] };
      turns: Record<string, unknown>[];
      [key: string]: unknown;
    }>(await editor.get(urlOf(`scenario-results/${resultId}`)), 200);

  const countRuns = async (workspace = workspaceId) =>
    (
      await db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM sop_scenario_run WHERE workspace_id = $1',
        [workspace],
      )
    ).rows[0].n;

  /** 워커 없이 상태만 둔 시나리오 실행. `ageSeconds` 만큼 전에 만들었고 그때 마지막 진행 신호를 남겼다. */
  async function insertRun(
    status: 'queued' | 'running',
    ageSeconds: number,
    book = bookId,
  ): Promise<string> {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO sop_scenario_run
         (workspace_id, procedure_book_id, draft_revision, status, model_config_id, model, requested_by,
          created_at, started_at, heartbeat_at)
       SELECT $1, $2, 1, $3::text, $4, 'stub-model', $5, at,
              CASE WHEN $3::text = 'running' THEN at END, CASE WHEN $3::text = 'running' THEN at END
         FROM (SELECT now() - make_interval(secs => $6) AS at) t
       RETURNING id`,
      [workspaceId, book, status, modelConfigId, editorId, ageSeconds],
    );
    await db.query(
      `INSERT INTO sop_scenario_result (run_id, scenario_id, position, scenario_revision, definition)
       SELECT $1, id, 0, revision, definition FROM sop_scenario WHERE procedure_book_id = $2
        ORDER BY created_at LIMIT 1`,
      [rows[0].id, book],
    );
    return rows[0].id;
  }
  const deleteRun = (runId: string) =>
    db.query('DELETE FROM sop_scenario_run WHERE id = $1', [runId]);

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const o = await registerAndLogin(BASE_URL, uniqueEmail('scn-owner'), db);
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      o.accessToken,
      uniqueName('SCENARIO'),
    );
    owner = createWorkspaceApi(BASE_URL, o.accessToken, workspaceId);
    const member = async (role: 'editor' | 'viewer') =>
      inviteAndAccept(
        BASE_URL,
        o.accessToken,
        workspaceId,
        uniqueEmail(`scn-${role}`),
        role,
        db,
      );
    const e = await member('editor');
    editorId = e.userId;
    editor = createWorkspaceApi(BASE_URL, e.accessToken, workspaceId);
    const v = await member('viewer');
    viewer = createWorkspaceApi(BASE_URL, v.accessToken, workspaceId);
    const x = await registerAndLogin(BASE_URL, uniqueEmail('scn-other'), db);
    const otherWorkspaceId = await createTeamWorkspace(
      BASE_URL,
      x.accessToken,
      uniqueName('SCENARIOOTHER'),
    );
    outsider = createWorkspaceApi(BASE_URL, x.accessToken, otherWorkspaceId);
    trespasser = createWorkspaceApi(BASE_URL, x.accessToken, workspaceId);

    modelConfigId = await createStubLlm(owner, 'scenario-llm');
    bookId = await createBook(editor);
    revision = await saveDraft(bookId, BOOK);
    passingId = await createScenario('통과', PASSING);
  }, 120_000);

  afterAll(async () => {
    if (db) await db.end();
  });

  it('만들고 고치면 revision 이 오르고 낡은 revision 으로 고치면 409 다', async () => {
    const created = await editor.post(urlOf('scenarios'), {
      name: '처음',
      definition: definitionOf([ASK]),
    });
    const scenario = dataOf<{ id: string; revision: number }>(created, 201);
    assertMatchesContract(scenario, await contractForDto(SopScenarioDto));
    expect(scenario).toMatchObject({
      name: '처음',
      revision: 1,
      definition: definitionOf([ASK]),
      createdBy: { id: editorId },
      results: [],
    });

    const patch = (body: object) =>
      editor.patch(urlOf(`scenarios/${scenario.id}`), body);
    expect(
      dataOf(await patch({ name: '고침', expectedRevision: 1 }), 200),
    ).toMatchObject({ name: '고침', revision: 2 });
    const stale = await patch({ name: '늦음', expectedRevision: 1 });
    expect(answerOf(stale)).toBe('409 SOP_SCENARIO_REVISION_CONFLICT');
    expect(stale.body.error.details).toEqual({ currentRevision: 2 });

    const invalid = await patch({
      definition: { ...definitionOf([ASK]), customer: { verified: true } },
      expectedRevision: 2,
    });
    expect(answerOf(invalid)).toBe('400 VALIDATION_ERROR');

    expect(
      answerOf(await editor.delete(urlOf(`scenarios/${scenario.id}`))),
    ).toBe('204');
    expect(answerOf(await editor.get(urlOf(`scenarios/${scenario.id}`)))).toBe(
      '404 RESOURCE_NOT_FOUND',
    );
  });

  it('저장한 초안으로 돌려 기대와 다른 턴을 보인다. 실제 도구를 부르지 않고 실행 · 추적 · 보강함에 남지 않는다', async () => {
    const failingId = await createScenario(
      '실패',
      definitionOf([
        expecting(ASK, { turnEnd: 'awaiting_confirm' }),
        expecting(CONFIRM, { turnEnd: 'handoff' }),
      ]),
    );
    const unjudgedId = await createScenario('기대 없음', definitionOf([ASK]));
    const missingId = await createScenario(
      '값 없음',
      definitionOf([ASK, CONFIRM], {}),
    );
    const ids = [passingId, failingId, missingId, unjudgedId];
    const rowsElsewhere = async () =>
      (
        await db.query<Record<string, number>>(
          `SELECT (SELECT count(*)::int FROM execution e JOIN workflow w ON w.id = e.workflow_id
                    WHERE w.workspace_id = $1) AS execution,
                  (SELECT count(*)::int FROM node_execution n JOIN execution e ON e.id = n.execution_id
                     JOIN workflow w ON w.id = e.workflow_id WHERE w.workspace_id = $1) AS node_execution,
                  (SELECT count(*)::int FROM sop_trace_event WHERE workspace_id = $1) AS sop_trace_event,
                  (SELECT count(*)::int FROM sop_tool_call WHERE workspace_id = $1) AS sop_tool_call,
                  (SELECT count(*)::int FROM sop_inbox_item WHERE workspace_id = $1) AS sop_inbox_item`,
          [workspaceId],
        )
      ).rows[0];
    const before = await rowsElsewhere();

    const requested = dataOf<Run>(
      await editor.post(urlOf('scenario-runs'), runBody(ids)),
      202,
    );
    assertMatchesContract(requested, await contractForDto(SopScenarioRunDto));
    expect(requested.target).toEqual({
      kind: 'draft',
      draftRevision: revision,
    });
    // 요청 뒤에 고쳐도 이 결과에는 들어가지 않는다
    const renamed = await editor.patch(urlOf(`scenarios/${unjudgedId}`), {
      definition: definitionOf([expecting(ASK, { turnEnd: 'handoff' })]),
      expectedRevision: 1,
    });
    expect(answerOf(renamed)).toBe('200');

    const finished = await waitForEnd(requested.id);
    assertMatchesContract(finished, await contractForDto(SopScenarioRunDto));
    expect(finished).toMatchObject({
      status: 'completed',
      failureReason: null,
    });
    expect(finished.inputTokens).toBeGreaterThan(0);
    expect(
      finished.results.map((r) => [
        r.scenarioId,
        r.status,
        r.stopReason,
        r.finishedTurns,
      ]),
    ).toEqual([
      [passingId, 'passed', null, 2],
      [failingId, 'failed', null, 2],
      [missingId, 'failed', 'tool_value_missing', 1],
      [unjudgedId, 'unjudged', null, 1],
    ]);

    const results = await Promise.all(
      finished.results.map(({ resultId }) => readResult(resultId)),
    );
    const contract = await contractForDto(SopScenarioResultDto);
    for (const result of results) assertMatchesContract(result, contract);
    const [, failing, missing, unjudged] = results;
    expect(failing.turns.map((turn) => turn.failures)).toEqual([
      [],
      [{ path: 'turnEnd', expected: 'handoff', actual: 'completed' }],
    ]);
    expect(failing.turns[1].toolCalls).toEqual([
      expect.objectContaining({
        contractId: 'coupons.use',
        args: { couponNo: 'C-1' },
        output: { receiptNo: 'R-7' },
      }),
    ]);
    expect(missing.turns).toHaveLength(1);
    expect(missing.turns[0].stop).toEqual({
      reason: 'tool_value_missing',
      contractId: 'coupons.get',
    });
    expect(unjudged).toMatchObject({ scenarioRevision: 1 });
    expect(unjudged.definition.turns[0]).not.toHaveProperty('expect');

    // 저장하기 전에 가렸다. 요청할 때 고정한 정의는 편집자가 적은 그대로 남는다
    const stored = await db.query<{ turns: string }>(
      'SELECT turns::text AS turns FROM sop_scenario_result WHERE run_id = $1',
      [requested.id],
    );
    expect(stored.rows).toHaveLength(4);
    for (const { turns } of stored.rows) {
      expect(turns).toContain('쿠폰 쓸래요');
      expect(turns).not.toContain(SECRET);
    }

    expect(await rowsElsewhere()).toEqual(before);
    const usage = await db.query<Record<string, unknown>>(
      `SELECT DISTINCT workflow_id, execution_id, node_execution_id FROM llm_usage_log WHERE workspace_id = $1`,
      [workspaceId],
    );
    expect(usage.rows).toEqual([
      { workflow_id: null, execution_id: null, node_execution_id: null },
    ]);

    const list = dataOf<{
      items: { id: string; lastDraftResult: { status: string } | null }[];
    }>(await viewer.get(urlOf('scenarios')), 200);
    assertMatchesContract(list, await contractForDto(SopScenarioListDto));
    const last = new Map(
      list.items.map((item) => [item.id, item.lastDraftResult?.status]),
    );
    expect(ids.map((id) => last.get(id))).toEqual([
      'passed',
      'failed',
      'failed',
      'unjudged',
    ]);
  }, 60_000);

  it('낡은 초안 revision 은 409, 승인 검증 오류가 있는 초안은 422 이고 행이 남지 않는다', async () => {
    const before = await countRuns();
    const stale = await editor.post(
      urlOf('scenario-runs'),
      runBody([passingId], { kind: 'draft', expectedRevision: revision - 1 }),
    );
    expect(answerOf(stale)).toBe('409 PROCEDURE_BOOK_REVISION_CONFLICT');

    revision = await saveDraft(bookId, BROKEN_BOOK);
    const broken = await editor.post(
      urlOf('scenario-runs'),
      runBody([passingId]),
    );
    expect(answerOf(broken)).toBe('422 PROCEDURE_BOOK_CHECK_FAILED');
    expect(broken.body.error.details.check).toMatchObject({ ok: false });
    revision = await saveDraft(bookId, BOOK);

    expect(await countRuns()).toBe(before);
  });

  it('워크스페이스에 끝나지 않은 시나리오 실행이 있으면 다른 절차집에서도 409 다. 다른 워크스페이스는 돌린다', async () => {
    const other = await createBook(editor);
    const otherRevision = await saveDraft(other, BOOK);
    const otherScenario = await createScenario('다른 절차집', PASSING, other);
    const active = await insertRun('running', 0);
    try {
      const blocked = await editor.post(urlOf('scenario-runs', other), {
        ...runBody([otherScenario]),
        target: { kind: 'draft', expectedRevision: otherRevision },
      });
      expect(answerOf(blocked)).toBe('409 SOP_SCENARIO_RUN_IN_PROGRESS');
      expect(blocked.body.error.details).toEqual({
        runId: active,
        procedureBookId: bookId,
      });

      const own = await createBook(outsider);
      const read = dataOf<{ draft: { revision: number } }>(
        await outsider.get(`/api/procedure-books/${own}`),
        200,
      );
      const saved = await outsider.patch(`/api/procedure-books/${own}`, {
        definition: BOOK,
        expectedRevision: read.draft.revision,
      });
      const scenario = await outsider.post(urlOf('scenarios', own), {
        name: '남의 것',
        definition: PASSING,
      });
      const started = await outsider.post(urlOf('scenario-runs', own), {
        target: {
          kind: 'draft',
          expectedRevision: dataOf<{ draft: { revision: number } }>(saved, 200)
            .draft.revision,
        },
        scenarioIds: [dataOf<{ id: string }>(scenario, 201).id],
        modelConfigId: await createStubLlm(outsider, 'scenario-other-llm'),
      });
      expect(answerOf(started)).toBe('202');
    } finally {
      await deleteRun(active);
    }
  });

  it('진행 신호가 끊긴 실행은 조회하거나 새로 돌릴 때 interrupted 로 끝난다', async () => {
    const alive = await insertRun('running', 40);
    expect((await readRun(alive)).status).toBe('running');
    await db.query(
      `UPDATE sop_scenario_run SET heartbeat_at = now() - interval '61 seconds' WHERE id = $1`,
      [alive],
    );
    expect(await readRun(alive)).toMatchObject({
      status: 'failed',
      failureReason: 'interrupted',
      results: [{ status: 'skipped' }],
    });

    const queued = await insertRun('queued', 31 * 60);
    expect((await run([passingId])).status).toBe('completed');
    // 새 실행이 같은 시나리오를 돌려 끝났으므로 앞선 skipped 결과와 빈 실행이 지워졌다
    for (const gone of [alive, queued]) {
      expect(answerOf(await editor.get(urlOf(`scenario-runs/${gone}`)))).toBe(
        '404 RESOURCE_NOT_FOUND',
      );
    }
  }, 60_000);

  it('취소하면 시작 전 실행은 바로 끝나고 도는 실행은 요청만 남는다. 끝난 실행의 취소는 그대로다', async () => {
    const cancel = async (runId: string) => {
      const res = await editor.post(urlOf(`scenario-runs/${runId}/cancel`));
      const body = dataOf<Run>(res, 200);
      assertMatchesContract(body, await contractForDto(SopScenarioRunDto));
      return body;
    };
    const queued = await insertRun('queued', 0);
    const cancelled = await cancel(queued);
    expect(cancelled).toMatchObject({
      status: 'cancelled',
      results: [{ status: 'skipped' }],
    });
    expect(await cancel(queued)).toEqual(cancelled);

    const running = await insertRun('running', 0);
    expect(await cancel(running)).toMatchObject({
      status: 'running',
      cancelRequested: true,
    });
    await deleteRun(running);
  });

  it('실패한 결과가 있어도 승인된다. 저장과 승인은 시나리오를 돌리지 않고 승인 버전도 돌릴 수 있다', async () => {
    // 승인은 절차집을 임베딩한다
    const embedding = await owner.post('/api/model-configs', {
      kind: 'embedding',
      provider: 'openai',
      name: uniqueName('scenario-embed'),
      apiKey: 'stub-not-used',
      defaultModel: 'text-embedding-3-small',
      dimension: 3,
      isDefault: true,
    });
    expect(answerOf(embedding)).toBe('201');

    const before = await countRuns();
    const approved = await editor.post(
      `/api/procedure-books/${bookId}/approve`,
      { expectedRevision: revision },
    );
    expect(approved.body.error ?? null).toBeNull();
    expect(await countRuns()).toBe(before);

    const unknown = await editor.post(
      urlOf('scenario-runs'),
      runBody([passingId], { kind: 'version', version: 9 }),
    );
    expect(answerOf(unknown)).toBe('404 RESOURCE_NOT_FOUND');

    const finished = await run([passingId], { kind: 'version', version: 1 });
    expect(finished).toMatchObject({
      status: 'completed',
      target: { kind: 'version', version: 1 },
      results: [{ status: 'passed' }],
    });
    const list = dataOf<{ items: Record<string, unknown>[] }>(
      await editor.get(urlOf('scenarios')),
      200,
    );
    expect(list.items.find((item) => item.id === passingId)).toMatchObject({
      activeRunId: null,
      lastVersionResult: { runId: finished.id, status: 'passed' },
      lastDraftResult: { target: { kind: 'draft' } },
    });
  }, 60_000);

  it('뷰어는 읽기만 하고 다른 워크스페이스에서는 찾지 못한다', async () => {
    const done = await run([passingId]);
    const [{ resultId }] = done.results;
    const reads = (api: WorkspaceApi, book = bookId) => [
      api.get(urlOf('scenarios', book)),
      api.get(urlOf(`scenarios/${passingId}`, book)),
      api.get(urlOf(`scenario-runs/${done.id}`, book)),
      api.get(urlOf(`scenario-results/${resultId}`, book)),
    ];
    const writes = (api: WorkspaceApi, book = bookId) => [
      api.post(urlOf('scenarios', book), { name: 'x', definition: PASSING }),
      api.patch(urlOf(`scenarios/${passingId}`, book), {
        name: 'x',
        expectedRevision: 1,
      }),
      api.delete(urlOf(`scenarios/${passingId}`, book)),
      api.post(urlOf('scenario-runs', book), runBody([passingId])),
      api.post(urlOf(`scenario-runs/${done.id}/cancel`, book)),
    ];
    const answers = async (requests: request.Test[]) =>
      (await Promise.all(requests)).map(answerOf);
    const before = await countRuns();

    expect(await answers(reads(viewer))).toEqual(Array(4).fill('200'));
    expect(await answers(writes(viewer))).toEqual(
      Array(5).fill('403 EDITOR_REQUIRED'),
    );
    expect(
      await answers([...reads(trespasser), ...writes(trespasser)]),
    ).toEqual(Array(9).fill('403 NOT_A_MEMBER'));
    expect(await answers([...reads(outsider), ...writes(outsider)])).toEqual(
      Array(9).fill('404 RESOURCE_NOT_FOUND'),
    );

    // 같은 워크스페이스의 다른 절차집에서도 이 절차집의 시나리오 · 실행 · 결과를 찾지 못한다
    const other = await createBook(editor);
    const otherRevision = await saveDraft(other, BOOK);
    const mine = await createScenario('다른 절차집', PASSING, other);
    const [, ...othersReads] = reads(editor, other);
    const [, patch, remove, , cancel] = writes(editor, other);
    expect(await answers([...othersReads, patch, remove, cancel])).toEqual(
      Array(6).fill('404 RESOURCE_NOT_FOUND'),
    );
    const mixed = await editor.post(urlOf('scenario-runs', other), {
      ...runBody([mine, passingId]),
      target: { kind: 'draft', expectedRevision: otherRevision },
    });
    expect(answerOf(mixed)).toBe('404 RESOURCE_NOT_FOUND');
    expect(await countRuns()).toBe(before);
    expect(
      dataOf(await editor.get(urlOf(`scenarios/${passingId}`)), 200),
    ).toMatchObject({ name: '통과', revision: 1 });
  }, 60_000);

  it('절차집 하나에 50개까지 만든다. 동시에 만들어도 넘지 않는다. 절차집을 지우면 모두 지워진다', async () => {
    const book = await createBook(editor);
    await db.query(
      `INSERT INTO sop_scenario (workspace_id, procedure_book_id, name, definition, created_by, updated_by)
       SELECT $1, $2, 'n' || n, $3::jsonb, $4, $4 FROM generate_series(1, 48) n`,
      [workspaceId, book, JSON.stringify(PASSING), editorId],
    );
    const create = () =>
      editor.post(urlOf('scenarios', book), { name: 'x', definition: PASSING });
    const answers = await Promise.all([create(), create(), create()]);
    expect(answers.map(answerOf).sort()).toEqual([
      '201',
      '201',
      '422 SOP_SCENARIO_LIMIT_EXCEEDED',
    ]);
    expect(
      answers.find((res) => res.status === 422)?.body.error.details,
    ).toEqual({ limit: 50 });

    const active = await insertRun('running', 0, book);
    expect(
      answerOf(await editor.delete(`/api/procedure-books/${book}`)),
    ).toMatch(/^20[04]$/);
    const left = await db.query<{ n: number }>(
      `SELECT ((SELECT count(*) FROM sop_scenario WHERE procedure_book_id = $1)
             + (SELECT count(*) FROM sop_scenario_run WHERE procedure_book_id = $1)
             + (SELECT count(*) FROM sop_scenario_result WHERE run_id = $2))::int AS n`,
      [book, active],
    );
    expect(left.rows[0].n).toBe(0);
  });

  it('모르는 ID 는 404 다', async () => {
    const id = randomUUID();
    const answers = await Promise.all([
      editor.get(urlOf('scenarios', id)),
      editor.get(urlOf(`scenarios/${id}`)),
      editor.get(urlOf(`scenario-runs/${id}`)),
      editor.post(urlOf(`scenario-runs/${id}/cancel`)),
      editor.get(urlOf(`scenario-results/${id}`)),
      editor.post(urlOf('scenario-runs'), runBody([id])),
    ]);
    expect(answers.map(answerOf)).toEqual(
      Array(6).fill('404 RESOURCE_NOT_FOUND'),
    );
  });
});
