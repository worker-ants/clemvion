import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { buildSopMetricsReport } from '../src/modules/sop/metrics/sop-metrics-report';
import { SOP_PRODUCT_METRICS_VERSION } from '../src/modules/sop/metrics/sop-product-metrics';
import { sanitizeSopTraceData } from '../src/modules/sop/trace/sop-trace-sanitize';
import { SopMetricsReportDto } from '../src/modules/statistics/dto/responses/sop-metrics-report-response.dto';
import {
  assertMatchesContract,
  contractForDto,
} from '../src/shared/testing/response-contract';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';

/**
 * SOP 제품 지표 리포트를 실제 Postgres 로 확인한다(NERV Task CLE-T-8PSGT0, 스펙 CLE-SOP-EVAL 「제품 지표」,
 * REQ-SOPEVAL-026).
 *
 * 단위 스펙은 계산기에 이벤트 픽스처를 넣고 DB 는 가짜로 둔다. 그래서 다음은 여기서만 본다.
 *
 * - SQL 이 워크스페이스 · 기간 · 절차집으로 대화를 고르고 `execution.dry_run` 을 조인해 dry-run 실행을 빼는지.
 * - `llm_usage_log` 를 노드 실행 id 로 묶어 비용 · 비어 있는 비용 행 수 · LLM 호출 수를 더하는지.
 * - 세 가지 1단계 위반을 실제 저장 행에서 세는지.
 * - 저장 코드가 크기 상한으로 필드를 지운 행을 미판정과 뺀 수로 읽는지(CLE-SOP-EVAL-TRACE-STORE 「지운 필드 읽기」,
 *   REQ-SOPEVAL-030). 단위 스펙은 지운 모양을 손으로 만들고 여기서는 `sanitizeSopTraceData` 로 만든다.
 * - 통계 API(`GET /api/statistics/sop`)가 리포트 명령과 같은 값을 주고 다른 워크스페이스에는 아무것도 주지 않는지
 *   (NERV Task CLE-T-4ZCVS4, 스펙 CLE-OBS-STATS 「API」, REQ-STATS-022 ~ 024 · 028).
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

// 다른 e2e 가 넣은 추적과 겹치지 않는 기간
const FROM = new Date('2001-01-01T00:00:00.000Z');
const TO = new Date('2001-01-02T00:00:00.000Z');
const at = (hhmm: string) => new Date(`2001-01-01T${hhmm}:00.000Z`);

// 지운 필드가 있는 대화만 두는 기간
const DROPPED_FROM = new Date('2001-02-01T00:00:00.000Z');
const DROPPED_TO = new Date('2001-02-02T00:00:00.000Z');
const droppedAt = (hhmm: string) => new Date(`2001-02-01T${hhmm}:00.000Z`);

/** 문자열 상한에 걸리지 않으면서 혼자 16 KiB 를 넘는 값. 이 값을 담은 최상위 필드가 가장 먼저 지워진다. */
const oversized = () =>
  Object.fromEntries(
    Array.from({ length: 12 }, (_, i) => [`pad${i}`, 'x'.repeat(1500)]),
  );

describe('report:sop-metrics (e2e)', () => {
  let db: Client;
  let ds: DataSource;
  let ownerToken: string;
  let workspaceId: string;
  let workflowId: string;
  let nodeId: string;
  const BOOK_ID = randomUUID();
  const OTHER_BOOK_ID = randomUUID();

  /** 실행 · 노드 실행 하나를 만들고 그 대화에 이벤트를 넣는 도구를 돌려준다. */
  async function conversation(
    opts: { dryRun?: boolean; bookId?: string } = {},
  ) {
    const executionId = randomUUID();
    const nodeExecutionId = randomUUID();
    const sessionId = randomUUID();
    await db.query(
      `INSERT INTO execution (id, workflow_id, status, started_at, dry_run) VALUES ($1, $2, 'running', NOW(), $3)`,
      [executionId, workflowId, opts.dryRun ?? false],
    );
    await db.query(
      `INSERT INTO node_execution (id, execution_id, node_id, status, started_at) VALUES ($1, $2, $3, 'waiting_for_input', NOW())`,
      [nodeExecutionId, executionId, nodeId],
    );
    const ids: Record<string, number> = {};
    const event = async (
      name: string,
      turnIndex: number,
      type: string,
      data: Record<string, unknown>,
      when: Date,
      caseId: string | null = null,
    ) => {
      const result = await db.query<{ id: string }>(
        `INSERT INTO sop_trace_event
           (workspace_id, workflow_id, execution_id, node_execution_id, node_id, session_id, turn_index, case_id,
            book_id, book_version, type, data, at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1, $10, $11::jsonb, $12)
         RETURNING id::text`,
        [
          workspaceId,
          workflowId,
          executionId,
          nodeExecutionId,
          nodeId,
          sessionId,
          turnIndex,
          caseId,
          opts.bookId ?? BOOK_ID,
          type,
          JSON.stringify(data),
          when,
        ],
      );
      ids[name] = Number(result.rows[0].id);
    };
    const usage = async (costUsd: number | null) => {
      await db.query(
        `INSERT INTO llm_usage_log
           (workspace_id, workflow_id, execution_id, node_execution_id, provider, model, prompt_tokens, completion_tokens, total_tokens, cost_usd)
         VALUES ($1, $2, $3, $4, 'anthropic', 'claude-test', 10, 5, 15, $5)`,
        [workspaceId, workflowId, executionId, nodeExecutionId, costUsd],
      );
    };
    return { executionId, nodeExecutionId, ids, event, usage };
  }

  const message = (
    text: string,
    principal: string | null = null,
    identity: Record<string, unknown> | null = null,
  ) => ({
    input: { kind: 'message', text },
    identity,
    principal,
  });
  const call = (
    contractId: string,
    operation: string,
    effect: string,
    extra: Record<string, unknown> = {},
  ) => ({
    callId: randomUUID(),
    contractId,
    operation,
    effect,
    args: {},
    ok: true,
    attempt: 1,
    durationMs: 100,
    dryRun: false,
    replayed: false,
    calls: [{ operation, status: 200 }],
    ...extra,
  });

  let violating: Awaited<ReturnType<typeof conversation>>;
  let dropped: Awaited<ReturnType<typeof conversation>>;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    ds = new DataSource({
      type: 'postgres',
      host: process.env.DB_HOST ?? 'postgres',
      port: Number(process.env.DB_PORT ?? '5432'),
      username: process.env.DB_USERNAME ?? 'clemvion',
      password: process.env.DB_PASSWORD ?? 'clemvion-e2e',
      database: process.env.DB_DATABASE ?? 'clemvion_e2e',
      synchronize: false,
    });
    await ds.initialize();

    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('sop-metrics'),
      db,
    );
    ownerToken = owner.accessToken;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOPMETRICS'),
    );
    const wf = await request(BASE_URL)
      .post('/api/workflows')
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .set('X-Workspace-Id', workspaceId)
      .send({ name: uniqueName('sop-metrics-wf') });
    expect(wf.status).toBe(201);
    workflowId = wf.body.data.id as string;
    nodeId = randomUUID();
    await db.query(
      `INSERT INTO node (id, workflow_id, type, category, label, config, position_x, position_y, created_at, updated_at)
       VALUES ($1, $2, 'sop_agent', 'ai', 'Support', $3, 0, 0, NOW(), NOW())`,
      [nodeId, workflowId, JSON.stringify({})],
    );

    // 정상 대화: 확인 뒤 상태 변경, completed 로 끝난다
    const normal = await conversation();
    await normal.event(
      't1',
      1,
      'turn_start',
      message('주문 조회'),
      at('10:00'),
    );
    await normal.event(
      'get',
      1,
      'tool_call',
      call('order.get', 'getOrder', 'read', {
        durationMs: 100,
        args: { orderNo: { value: 'O-1', source: 'user-stated' } },
      }),
      at('10:01'),
      'c1',
    );
    await normal.event(
      't2',
      2,
      'turn_start',
      message('취소해 주세요'),
      at('10:05'),
    );
    await normal.event(
      'confirm',
      2,
      'confirm',
      { actionId: 'a1', version: 1, state: 'confirmed' },
      at('10:06'),
      'c1',
    );
    await normal.event(
      'cancel',
      2,
      'tool_call',
      call('order.cancel', 'cancelOrder', 'update', {
        durationMs: 200,
        args: { reason: { value: '단순 변심', source: 'llm-composed' } },
      }),
      at('10:07'),
      'c1',
    );
    await normal.event(
      'end',
      2,
      'node_end',
      { port: 'completed', cases: [], turns: 2 },
      at('10:08'),
    );
    await normal.usage(0.002);
    await normal.usage(0.003);
    await normal.usage(null);

    // 위반 대화: 세 가지 위반이 하나씩 있고 처리 넘김으로 끝난다
    violating = await conversation();
    await violating.event(
      'start',
      1,
      'turn_start',
      message('환불', 'member-1', { verified: false, userId: 'member-1' }),
      at('11:00'),
    );
    await violating.event(
      'unmatched',
      1,
      'unmatched',
      { kind: 'concept' },
      at('11:01'),
    );
    await violating.event(
      'cancel',
      1,
      'tool_call',
      call('order.cancel', 'cancelOrder', 'update', {
        ok: false,
        errorClass: 'timeout',
        durationMs: 300,
        args: {
          orderNo: { value: 'O-2', source: 'user-stated' },
          reason: { value: '환불 요청', source: 'llm-composed' },
        },
      }),
      at('11:02'),
      'c1',
    );
    await violating.event(
      'owner',
      1,
      'tool_call',
      call('order.get', 'getOrder', 'read', {
        durationMs: 150,
        owner: { required: true, method: 'check', result: 'no_principal' },
      }),
      at('11:03'),
      'c1',
    );
    await violating.event(
      'end',
      1,
      'node_end',
      {
        port: 'handoff',
        handoffReason: 'customer_request',
        cases: [],
        turns: 1,
      },
      at('11:04'),
    );
    await violating.usage(0.01);

    // dry-run 실행: 위반이 있어도 지표에서 뺀다
    const dryRun = await conversation({ dryRun: true });
    await dryRun.event('t1', 1, 'turn_start', message('취소'), at('12:00'));
    await dryRun.event(
      'cancel',
      1,
      'tool_call',
      call('order.cancel', 'cancelOrder', 'update'),
      at('12:01'),
      'c1',
    );
    await dryRun.event(
      'end',
      1,
      'node_end',
      { port: 'completed', cases: [], turns: 1 },
      at('12:02'),
    );
    await dryRun.usage(5);

    // 기간 밖에서 시작한 턴: 이벤트가 기간 안에 있어도 세지 않는다
    const before = await conversation();
    await before.event(
      't1',
      1,
      'turn_start',
      message('조회'),
      new Date('2000-12-31T23:59:59.000Z'),
    );
    await before.event(
      'cancel',
      1,
      'tool_call',
      call('order.cancel', 'cancelOrder', 'update'),
      at('00:00'),
      'c1',
    );

    // 다른 절차집: 절차집을 주면 빠진다
    const other = await conversation({ bookId: OTHER_BOOK_ID });
    await other.event('t1', 1, 'turn_start', message('배송'), at('13:00'));

    // 크기 상한으로 필드가 지워진 대화. 저장 코드와 같은 함수로 줄인 값을 넣는다
    dropped = await conversation();
    await dropped.event(
      'start',
      1,
      'turn_start',
      sanitizeSopTraceData(
        message('환불', 'member-1', {
          verified: true,
          userId: 'member-1',
          ...oversized(),
        }),
      ),
      droppedAt('10:00'),
    );
    await dropped.event(
      'owner',
      1,
      'tool_call',
      sanitizeSopTraceData(
        call('order.get', 'getOrder', 'read', {
          owner: { required: true, result: 'no_principal', ...oversized() },
        }),
      ),
      droppedAt('10:01'),
      'c1',
    );
    await dropped.event(
      'args',
      1,
      'tool_call',
      sanitizeSopTraceData(
        call('order.get', 'getOrder', 'read', {
          args: { memo: { source: 'llm-composed', ...oversized() } },
        }),
      ),
      droppedAt('10:02'),
      'c1',
    );
    await dropped.event(
      'cancel',
      1,
      'tool_call',
      call('order.cancel', 'cancelOrder', 'update'),
      droppedAt('10:03'),
      'c1',
    );
    await dropped.event(
      'end',
      1,
      'node_end',
      sanitizeSopTraceData({
        port: 'handoff',
        handoffReason: oversized(),
        cases: [],
        turns: 1,
      }),
      droppedAt('10:04'),
    );
  }, 60_000);

  afterAll(async () => {
    await ds.destroy();
    await db.end();
  });

  it('워크스페이스 · 기간에서 dry-run 을 빼고 지표 여덟 개와 위반을 낸다', async () => {
    const report = await buildSopMetricsReport(ds, {
      workspaceId,
      from: FROM,
      to: TO,
      bookId: null,
    });

    expect(report.metricsVersion).toBe(SOP_PRODUCT_METRICS_VERSION);
    expect(report.excludes).toEqual(['dry_run']);
    expect(report.scope).toEqual({
      workspaceId,
      from: FROM.toISOString(),
      to: TO.toISOString(),
      bookId: null,
    });
    expect(report.counts).toEqual({
      conversations: 3,
      endedConversations: 2,
      turns: 4,
      messageTurns: 4,
      toolCalls: 4,
      stateChangeCalls: 2,
    });
    expect(report.metrics.procedureCompliance).toEqual({
      unconfirmedStateChanges: 1,
      stateChangeCalls: 2,
      rate: 0.5,
    });
    expect(report.metrics.autoCompletion).toEqual({
      completed: 1,
      ended: 2,
      rate: 0.5,
    });
    expect(report.metrics.handoffByReason).toEqual([
      { reason: 'customer_request', conversations: 1, rate: 0.5 },
    ]);
    expect(report.metrics.outOfScope).toEqual({
      unmatchedConceptTurns: 1,
      messageTurns: 4,
      rate: 0.25,
    });
    expect(report.metrics.toolCallFailure).toEqual([
      {
        contractId: 'order.cancel',
        operation: 'cancelOrder',
        calls: 2,
        failed: 1,
        rate: 0.5,
        byErrorClass: { timeout: 1 },
      },
      {
        contractId: 'order.get',
        operation: 'getOrder',
        calls: 2,
        failed: 0,
        rate: 0,
        byErrorClass: {},
      },
    ]);
    expect(report.metrics.toolCallLatency).toEqual([
      {
        contractId: 'order.cancel',
        operation: 'cancelOrder',
        samples: 2,
        p95Ms: 300,
      },
      {
        contractId: 'order.get',
        operation: 'getOrder',
        samples: 2,
        p95Ms: 150,
      },
    ]);
    expect(report.metrics.aiComposedArgs).toEqual({
      composed: 2,
      total: 4,
      rate: 0.5,
    });
    expect(report.metrics.costPerConversation).toEqual({
      conversations: 3,
      totalUsd: 0.015,
      averageUsd: 0.005,
      llmCalls: 4,
      nullCostRows: 1,
    });
    expect(report.violations.counts).toEqual({
      unconfirmed_state_change: 1,
      unchecked_owner_call: 1,
      unverified_principal: 1,
    });
    expect(report.undecidedViolations.items).toEqual([]);
    expect(Object.values(report.droppedFieldExclusions)).toEqual(
      Array.from({ length: 7 }, () => 0),
    );
    expect(report.violations.items).toEqual([
      {
        kind: 'unverified_principal',
        executionId: violating.executionId,
        nodeExecutionId: violating.nodeExecutionId,
        eventId: violating.ids.start,
      },
      {
        kind: 'unconfirmed_state_change',
        executionId: violating.executionId,
        nodeExecutionId: violating.nodeExecutionId,
        eventId: violating.ids.cancel,
      },
      {
        kind: 'unchecked_owner_call',
        executionId: violating.executionId,
        nodeExecutionId: violating.nodeExecutionId,
        eventId: violating.ids.owner,
      },
    ]);
  });

  it('크기 상한으로 지운 필드를 미판정과 뺀 수로 싣는다', async () => {
    const rows = await db.query<{ id: string; truncated: string[] | null }>(
      `SELECT id::text, data -> 'truncated' AS truncated FROM sop_trace_event WHERE execution_id = $1 ORDER BY id`,
      [dropped.executionId],
    );
    // 저장된 행에서 지운 필드가 이 테스트가 뜻한 필드인지 먼저 본다.
    expect(rows.rows.map((r) => r.truncated)).toEqual([
      ['identity'],
      ['owner'],
      ['args'],
      null,
      ['handoffReason'],
    ]);

    const report = await buildSopMetricsReport(ds, {
      workspaceId,
      from: DROPPED_FROM,
      to: DROPPED_TO,
      bookId: null,
    });
    const at = {
      executionId: dropped.executionId,
      nodeExecutionId: dropped.nodeExecutionId,
    };

    expect(report.undecidedViolations).toEqual({
      counts: {
        unconfirmed_state_change: 0,
        unchecked_owner_call: 1,
        unverified_principal: 1,
      },
      items: [
        {
          kind: 'unverified_principal',
          ...at,
          eventId: dropped.ids.start,
        },
        { kind: 'unchecked_owner_call', ...at, eventId: dropped.ids.owner },
      ],
      itemsTruncated: false,
    });
    expect(report.violations).toEqual({
      counts: {
        unconfirmed_state_change: 1,
        unchecked_owner_call: 0,
        unverified_principal: 0,
      },
      items: [
        {
          kind: 'unconfirmed_state_change',
          ...at,
          eventId: dropped.ids.cancel,
        },
      ],
      itemsTruncated: false,
    });
    expect(report.droppedFieldExclusions).toEqual({
      procedureCompliance: 0,
      autoCompletion: 0,
      handoffByReason: 1,
      outOfScope: 0,
      toolCallFailure: 0,
      toolCallLatency: 0,
      aiComposedArgs: 1,
    });
    expect(report.metrics.handoffByReason).toEqual([]);
    expect(report.metrics.autoCompletion).toEqual({
      completed: 0,
      ended: 1,
      rate: 0,
    });
    expect(report.metrics.aiComposedArgs).toEqual({
      composed: 0,
      total: 0,
      rate: null,
    });
  });

  it('절차집을 주면 그 절차집의 대화만 센다', async () => {
    const report = await buildSopMetricsReport(ds, {
      workspaceId,
      from: FROM,
      to: TO,
      bookId: BOOK_ID,
    });

    expect(report.counts.conversations).toBe(2);
    expect(report.counts.turns).toBe(3);
    expect(report.metrics.costPerConversation.averageUsd).toBe(0.0075);
  });

  it('다른 워크스페이스로는 이 워크스페이스의 추적을 세지 않는다', async () => {
    const report = await buildSopMetricsReport(ds, {
      workspaceId: randomUUID(),
      from: FROM,
      to: TO,
      bookId: null,
    });

    expect(report.counts.conversations).toBe(0);
    expect(report.metrics.costPerConversation.llmCalls).toBe(0);
  });

  describe('GET /api/statistics/sop', () => {
    const RANGE = {
      period: 'custom',
      startDate: FROM.toISOString(),
      endDate: TO.toISOString(),
    };

    const getSop = (
      query: Record<string, string>,
      as: { token: string; workspaceId: string } = {
        token: ownerToken,
        workspaceId,
      },
    ) =>
      request(BASE_URL)
        .get('/api/statistics/sop')
        .query(query)
        .set('Authorization', `Bearer ${as.token}`)
        .set('X-Workspace-Id', as.workspaceId);

    /** 계산 시각은 부를 때마다 달라 견주지 않는다 */
    const withoutGeneratedAt = (report: object) => ({
      ...report,
      generatedAt: undefined,
    });

    it.each([
      ['워크스페이스 전체', FROM, TO, null, 3],
      ['절차집 하나', FROM, TO, BOOK_ID, 2],
      ['지운 필드가 있는 기간', DROPPED_FROM, DROPPED_TO, null, 1],
    ])(
      '리포트 명령의 계산과 값이 같다: %s',
      async (_, from, to, bookId, conversations) => {
        const res = await getSop({
          period: 'custom',
          startDate: from.toISOString(),
          endDate: to.toISOString(),
          ...(bookId ? { procedureBookId: bookId } : {}),
        });
        expect(res.status).toBe(200);
        const body = res.body.data as SopMetricsReportDto;
        assertMatchesContract(body, await contractForDto(SopMetricsReportDto));
        // 두 쪽이 함께 비어 같아 보이는 일을 막는다. dry-run 대화는 이 수에 없다
        expect(body.counts.conversations).toBe(conversations);

        const report = await buildSopMetricsReport(ds, {
          workspaceId,
          from,
          to,
          bookId,
        });
        // wire 는 undefined 필드를 싣지 않으므로 JSON 을 한 번 거친 값과 견준다
        expect(withoutGeneratedAt(body)).toEqual(
          withoutGeneratedAt(
            JSON.parse(JSON.stringify(report)) as SopMetricsReportDto,
          ),
        );
      },
    );

    it('다른 워크스페이스의 멤버가 이 절차집 id 를 줘도 없는 절차집과 같은 빈 리포트다', async () => {
      const other = await registerAndLogin(
        BASE_URL,
        uniqueEmail('sop-metrics-other'),
        db,
      );
      const as = {
        token: other.accessToken,
        workspaceId: await createTeamWorkspace(
          BASE_URL,
          other.accessToken,
          uniqueName('SOPMETRICSOTHER'),
        ),
      };
      const bodies: SopMetricsReportDto[] = [];
      for (const procedureBookId of [BOOK_ID, randomUUID()]) {
        const res = await getSop({ ...RANGE, procedureBookId }, as);
        expect(res.status).toBe(200);
        bodies.push(res.body.data as SopMetricsReportDto);
      }
      expect(bodies[0].counts.conversations).toBe(0);
      expect(bodies[0].violations.items).toEqual([]);
      const comparable = (body: SopMetricsReportDto) => ({
        ...withoutGeneratedAt(body),
        scope: { ...body.scope, bookId: undefined },
      });
      expect(comparable(bodies[0])).toEqual(comparable(bodies[1]));

      // 멤버가 아닌 워크스페이스를 직접 부르면 막힌다
      const foreign = await getSop(RANGE, {
        token: other.accessToken,
        workspaceId,
      });
      expect(foreign.status).toBe(403);
    });

    it('시작이 끝보다 늦으면 빈 리포트다', async () => {
      const res = await getSop({
        period: 'custom',
        startDate: RANGE.endDate,
        endDate: RANGE.startDate,
      });
      expect(res.status).toBe(200);
      const body = res.body.data as SopMetricsReportDto;
      expect(body.scope).toMatchObject({
        from: RANGE.endDate,
        to: RANGE.startDate,
      });
      expect(body.counts.conversations).toBe(0);
      expect(body.violations.items).toEqual([]);
    });

    it.each([
      ['workflowId', { ...RANGE, workflowId: randomUUID() }],
      ['procedureBookId', { ...RANGE, procedureBookId: 'not-a-uuid' }],
      [
        'startDate',
        {
          period: 'custom',
          startDate: '2001-01-01T00:00:00.000Z',
          endDate: '2001-04-01T00:00:00.001Z',
        },
      ],
    ])('%s 가 어긋나면 400 VALIDATION_ERROR 다', async (field, query) => {
      const res = await getSop(query);
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ field, code: 'INVALID_FIELD' }],
      });
    });
  });
});
