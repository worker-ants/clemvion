import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';

// 엔진을 다른 src 모듈보다 먼저 불러온다(헬퍼의 import 주석).
import { buildE2eEngine, type E2eEngine } from './helpers/execution-engine';

import { AWAITED_CHILD_STALE_MS } from '../src/modules/execution-engine/awaited-child';
import type { SopToolExecutor } from '../src/modules/sop/tool/sop-tool-executor';
import type {
  SopToolCall,
  SopToolResult,
} from '../src/modules/sop/tool/sop-tool.types';
import { WorkflowExecutorSopRunner } from '../src/nodes/ai/sop-agent/sop-workflow-runner';
import type {
  ExecutionContext,
  NodeHandlerOutput,
} from '../src/nodes/core/node-handler.interface';
import { SUB_WORKFLOW_MAX_RECURSION_DEPTH } from '../src/nodes/core/node-types.constants';
import { ManualTriggerHandler } from '../src/nodes/trigger/manual-trigger/manual-trigger.handler';

import { createTeamWorkspace, registerAndLogin } from './helpers/auth';
import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import {
  insertNodeExecution,
  insertRunningExecution,
} from './helpers/e2e-workflow-rows';
import { pollUntil, waitForTerminal } from './helpers/execution-polling';
import {
  SOP_NODE_ID,
  buildSopToolExecutor,
  openSopToolDataSource,
  sopActionKey,
} from './helpers/sop-tool-executor';
import {
  ROUTABLE_COMPILED,
  createBook,
  createStubLlm,
  insertApprovedVersion,
  manualTriggerNode,
  saveChain,
  startManually,
  type ChainNode,
} from './helpers/sop-workflow';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';

/**
 * 워크플로우 바인딩을 실제 Postgres · 실제 도구 실행기 · 실제 실행 엔진으로 확인한다(NERV Task CLE-T-H04HYM, 스펙
 * CLE-SOP-TOOL-SERVICE-WF · CLE-EXEC-AWAIT). 모델 · 쇼핑몰 · 외부 서버는 부르지 않는다.
 *
 * 단위 스펙은 실행 행과 자식 실행을 가짜로 둔다. 그래서 다음은 여기서만 본다.
 *
 * - 자식이 어떻게 끝나든(성공 · 실패 · 시한 · 부른 실행의 끝 · 입력 대기 · 재귀 한도) 자식과 그 노드 실행의 행이 끝난 상태인지.
 * - 같은 실행 키로 다시 부르거나 동시에 불러도 자식이 한 번만 도는지. 호출 기록의 CHECK(V169 · V170)를 지키는지.
 * - 지워진 워크플로우와 다른 워크스페이스의 워크플로우가 똑같은 결과로 보이는지.
 * - 부른 서버를 잃은 자식을 다시 돌리지 않고 닫는지.
 *
 * 도구 실행기와 엔진은 이 러너 프로세스가 조립한다. 자식 워크플로우는 저장 API 로 만들고 `code` 노드에 시험용 핸들러를 붙여
 * 노드 설정의 `act` 대로 움직인다. SOP 노드의 턴 시작 확인과 버려진 자식 정리는 실제 서버에 맡긴다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

const CHECK_LABEL = '배송지 변경 가능 확인';
const EXCHANGE_LABEL = '교환 접수';
const MEMBER = 'm1';
/** 자식이 끝내지 않는 시험에서 부른 쪽이 기다리는 시간. */
const SHORT_WAIT_MS = 500;
/** 자식이 실패하며 남기는 문구. 도구 결과에는 나오지 않아야 한다. */
const CHILD_SECRET = 'refused kim@example.com';

const orderInput = { orderId: { kind: 'string' } };
const contract = (id: string, over: Record<string, unknown>) => ({
  id,
  type: 'read',
  access: 'public',
  requiredRoles: [],
  input: orderInput,
  output: { 가능: { kind: 'boolean' } },
  returns: 'data',
  ...over,
});
const checkBinding = {
  service: 'workflow',
  operation: CHECK_LABEL,
  params: { orderId: '$input.orderId' },
  output: { 가능: 'ok' },
  responseExample: { ok: true, memberId: MEMBER },
};
const exchangeBinding = {
  service: 'workflow',
  operation: EXCHANGE_LABEL,
  params: { orderId: '$input.orderId', count: '$input.count' },
  output: { 접수번호: 'ticket' },
  responseExample: { ticket: 'T-0' },
};
const exchangeContract = {
  type: 'create',
  input: { ...orderInput, count: { kind: 'string', optional: true } },
  output: { 접수번호: { kind: 'string' } },
};

const TOOLS = [
  contract('address.check', { binding: checkBinding }),
  contract('address.checkOwn', {
    access: 'owner',
    binding: { ...checkBinding, owner: { path: 'memberId' } },
  }),
  contract('exchange.create', {
    ...exchangeContract,
    binding: exchangeBinding,
  }),
  contract('exchange.noCount', {
    ...exchangeContract,
    binding: { ...exchangeBinding, params: { orderId: '$input.orderId' } },
  }),
];

/** 자식 워크플로우의 시험용 노드가 할 일. */
type Act =
  | { act: 'answer'; output: Record<string, unknown> }
  | { act: 'fail' }
  | { act: 'untilAborted' }
  | { act: 'askUser' }
  | { act: 'callAgain' };

interface ExecutionRow {
  id: string;
  workflow_id: string;
  parent_execution_id: string | null;
  caller_node_execution_id: string | null;
  recursion_depth: number;
  status: string;
  input_data: Record<string, unknown> | null;
  output_data: Record<string, unknown> | null;
  error: { code?: string; message?: string } | null;
  finished_at: Date | null;
}

interface LedgerRow {
  state: string;
  service: string;
  operation: string;
  integration_id: string | null;
  called_workflow_id: string | null;
  output: Record<string, unknown> | null;
  error_code: string | null;
}

const ENDED = ['completed', 'failed', 'cancelled'];
const OPEN = ['pending', 'running', 'waiting_for_input'];
/** 끊긴 자식의 노드 실행 행이 닫힐 때까지 기다리는 한도. */
const NODE_CLOSE_TIMEOUT_MS = 5_000;

describe('SOP tool executor — workflow bindings (e2e)', () => {
  let db: Client;
  let ds: DataSource;
  let e2e: E2eEngine;
  let executor: SopToolExecutor;
  let runner: WorkflowExecutorSopRunner;
  let api: WorkspaceApi;
  let otherApi: WorkspaceApi;
  let userId: string;
  let workspaceId: string;
  let bookVersionId: string;
  let callerWorkflowId: string;
  /** 시험마다 새로 만드는 부른 실행. */
  let executionId: string;
  let nodeExecutionId: string;
  /** 자식의 시험용 노드가 실행된 순서대로 쌓인다. */
  let ran: ExecutionContext[];
  let onRun: () => void;

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    ds = await openSopToolDataSource();

    const owner = await registerAndLogin(BASE_URL, uniqueEmail('sop-wf'), db);
    userId = owner.userId;
    const workspace = async (prefix: string) => {
      const id = await createTeamWorkspace(
        BASE_URL,
        owner.accessToken,
        uniqueName(prefix),
      );
      return { id, api: createWorkspaceApi(BASE_URL, owner.accessToken, id) };
    };
    ({ id: workspaceId, api } = await workspace('SOPWF'));
    ({ api: otherApi } = await workspace('SOPWF-other'));
    callerWorkflowId = await saveChain(api, 'sop-wf-caller', [
      manualTriggerNode(),
    ]);
    ({ versionId: bookVersionId } = await approvedBook({
      tools: TOOLS,
      ontology: { classes: [] },
    }));

    ({ executor } = buildSopToolExecutor(ds));
    e2e = await buildE2eEngine(ds);
    runner = new WorkflowExecutorSopRunner(e2e.engine);
    e2e.handlers.register('manual_trigger', new ManualTriggerHandler(), {
      kind: 'trigger',
    });
    e2e.handlers.register(
      'code',
      {
        validate: () => ({ valid: true, errors: [] }),
        execute: (_input, config, ctx) => actOut(config as unknown as Act, ctx),
      },
      { kind: 'standard' },
    );
  }, 60_000);

  beforeEach(async () => {
    ran = [];
    onRun = () => undefined;
    const caller = await insertRunningExecution(db, callerWorkflowId);
    executionId = caller.executionId;
    nodeExecutionId = await insertNodeExecution(db, executionId, caller.nodeId);
  });

  afterEach(async () => {
    // 시험이 직접 넣은 실행은 아무도 닫지 않는다. 남겨 두면 워크스페이스의 동시 실행 한도를 채운다.
    await db.query(
      `UPDATE execution SET status = 'cancelled', finished_at = NOW() WHERE workflow_id = $1 AND status = 'running'`,
      [callerWorkflowId],
    );
  });

  afterAll(async () => {
    await e2e?.close();
    await ds.destroy();
    await db.end();
  });

  async function approvedBook(
    compiled: object,
  ): Promise<{ bookId: string; versionId: string }> {
    const bookId = await createBook(api, 'sop-wf');
    await insertApprovedVersion(db, { bookId, approvedBy: userId, compiled });
    const version = await db.query<{ id: string }>(
      `SELECT id FROM procedure_book_version WHERE procedure_book_id = $1`,
      [bookId],
    );
    return { bookId, versionId: version.rows[0].id };
  }

  async function actOut(
    config: Act,
    ctx: ExecutionContext,
  ): Promise<NodeHandlerOutput> {
    ran.push(ctx);
    onRun();
    switch (config.act) {
      case 'answer':
        return { config: {}, output: config.output };
      case 'fail':
        throw new Error(CHILD_SECRET);
      case 'untilAborted':
        return new Promise((_resolve, reject) => {
          const { abortSignal } = ctx;
          if (!abortSignal) throw new Error('자식 노드에 중단 신호가 없다');
          abortSignal.addEventListener(
            'abort',
            () => reject(abortSignal.reason as Error),
            { once: true },
          );
        });
      case 'askUser':
        return {
          config: { buttonConfig: { buttons: [{ id: 'b1', label: '예' }] } },
          output: {},
          status: 'waiting_for_input',
          meta: { interactionType: 'buttons' },
        };
      case 'callAgain': {
        const result = await check(workflowOf(ctx), {
          executionId: ctx.executionId,
          nodeExecutionId: ctx.nodeExecutionId,
          recursionDepth: ctx.recursionDepth,
        });
        return {
          config: {},
          output: { ok: result.ok, stoppedBy: result.ok ? null : result.code },
        };
      }
    }
  }

  const workflowOf = (ctx: ExecutionContext) => ctx.workflowId;

  const actNode = (act: Act, label = 'Act'): ChainNode => ({
    id: randomUUID(),
    type: 'code',
    category: 'data',
    label,
    config: { ...act },
  });

  /** 수동 트리거 → `rest` 워크플로우. 트리거의 파라미터 정의는 교환 접수 예시와 같다. */
  function callable(
    rest: ChainNode[],
    {
      on = api,
      withCount = false,
    }: { on?: WorkspaceApi; withCount?: boolean } = {},
  ): Promise<string> {
    const trigger = manualTriggerNode();
    trigger.config = {
      parameters: [
        { name: 'orderId', type: 'string', required: true },
        ...(withCount
          ? [{ name: 'count', type: 'number', required: true }]
          : []),
      ],
    };
    return saveChain(on, 'sop-wf-callable', [trigger, ...rest]);
  }

  const answering = (output: Record<string, unknown>) =>
    callable([actNode({ act: 'answer', output })]);
  const exchanging = (act: Act) =>
    callable([actNode(act)], { withCount: true });

  /** 도구를 한 번 부른다. 신호를 주지 않으면 시한이 없다. */
  function call(over: Partial<SopToolCall>): Promise<SopToolResult> {
    const caller = over.executionId ?? executionId;
    return executor.call(
      {
        workspaceId,
        bookVersionId,
        contractId: 'address.check',
        args: { orderId: { value: 'A-1', source: 'user' } },
        principal: { userId: MEMBER, source: null },
        connections: {},
        workflows: {},
        knowledgeBase: null,
        dryRun: false,
        signal: new AbortController().signal,
        nodeExecutionId,
        executionId: caller,
        recursionDepth: 0,
        workflowId: callerWorkflowId,
        nodeId: SOP_NODE_ID,
        ...over,
      },
      runner,
    );
  }

  const check = (workflowId: string, over: Partial<SopToolCall> = {}) =>
    call({ workflows: { [CHECK_LABEL]: workflowId }, ...over });

  const exchange = (
    workflowId: string,
    { count = '2', ...over }: Partial<SopToolCall> & { count?: string } = {},
  ) =>
    call({
      contractId: 'exchange.create',
      workflows: { [EXCHANGE_LABEL]: workflowId },
      args: {
        orderId: { value: 'A-1', source: 'user' },
        count: { value: count, source: 'user' },
      },
      actionKey: sopActionKey(executionId, 'p-1'),
      ...over,
    });

  /** 걸린 시간만 뺀 결과. 실패 둘이 똑같은지 견줄 때 쓴다. */
  const withoutDuration = ({
    durationMs: _durationMs,
    ...rest
  }: SopToolResult) => rest;

  function failureOf(result: SopToolResult) {
    if (result.ok) throw new Error('실패해야 하는 호출이 성공했다');
    const { errorClass, code, sourceCode } = result;
    return { errorClass, code, sourceCode };
  }

  /** 부른 실행 아래의 모든 실행. 얕은 것부터다. */
  async function descendants(): Promise<ExecutionRow[]> {
    const r = await db.query<ExecutionRow>(
      `WITH RECURSIVE tree AS (
         SELECT * FROM execution WHERE parent_execution_id = $1
         UNION ALL
         SELECT e.* FROM execution e JOIN tree t ON e.parent_execution_id = t.id
       ) SELECT * FROM tree ORDER BY recursion_depth, started_at`,
      [executionId],
    );
    return r.rows;
  }

  const nodeStatuses = async (childId: string): Promise<string[]> => {
    const r = await db.query<{ status: string }>(
      `SELECT status FROM node_execution WHERE execution_id = $1 ORDER BY started_at, id`,
      [childId],
    );
    return r.rows.map((row) => row.status);
  };

  const ledger = async (): Promise<LedgerRow[]> => {
    const r = await db.query<LedgerRow>(
      `SELECT state, service, operation, integration_id, called_workflow_id, output, error_code
         FROM sop_tool_call WHERE execution_id = $1`,
      [executionId],
    );
    return r.rows;
  };

  /** 자식이 하나이고 그 아래까지 「실행 중」 · 「입력 대기」로 남은 행이 없다. 그 자식을 돌려준다. */
  async function theEndedChild(): Promise<ExecutionRow> {
    const rows = await descendants();
    expect(rows).toHaveLength(1);
    await expectAllEnded(rows);
    return rows[0];
  }

  /** 실행 행은 부른 쪽이 결과를 받기 전에 닫힌다. 끊긴 노드 실행의 행은 그 직후에 자식의 마감이 닫으므로 잠깐 기다린다. */
  async function expectAllEnded(rows: ExecutionRow[]): Promise<void> {
    for (const row of rows) {
      expect(ENDED).toContain(row.status);
      expect(row.finished_at).not.toBeNull();
      let statuses: string[] = [];
      await pollUntil(
        async () => {
          statuses = await nodeStatuses(row.id);
          return statuses.some((status) => OPEN.includes(status))
            ? undefined
            : true;
        },
        NODE_CLOSE_TIMEOUT_MS,
        () => `자식 ${row.id} 의 노드 실행이 끝나지 않았다: ${statuses.join()}`,
      );
    }
  }

  const eventsOf = (childId: string) =>
    e2e.events.filter((e) => e.executionId === childId).map((e) => e.type);

  describe('성공', () => {
    it('자식 실행을 만들어 최종 출력을 매핑하고, 자식 입력에는 계약이 고른 값만 있다', async () => {
      const workflowId = await answering({ ok: true, memberId: MEMBER });

      const result = await check(workflowId);

      expect(result).toMatchObject({ ok: true, output: { 가능: true } });
      const child = await theEndedChild();
      expect(child).toMatchObject({
        workflow_id: workflowId,
        parent_execution_id: executionId,
        caller_node_execution_id: nodeExecutionId,
        recursion_depth: 1,
        status: 'completed',
        output_data: { ok: true, memberId: MEMBER },
        error: null,
      });
      // 회원 정보(principal)를 넘겼지만 자식 입력에는 없다.
      expect(child.input_data).toEqual({
        __triggerSource: 'manual',
        parameters: { orderId: 'A-1' },
      });
      expect(result.calls).toEqual([
        {
          purpose: 'main',
          contractId: 'address.check',
          service: 'workflow',
          operation: CHECK_LABEL,
          outcome: 'response',
          childExecutionId: child.id,
          durationMs: expect.any(Number),
        },
      ]);
      expect(eventsOf(child.id)).toContain('execution.completed');
      // 읽기 계약은 호출 기록을 남기지 않는다.
      expect(await ledger()).toEqual([]);
    });

    it('쓰기는 부른 워크플로우로 기록하고, 같은 실행 키로 다시 불러도 자식은 한 번만 돈다', async () => {
      const workflowId = await exchanging({
        act: 'answer',
        output: { ticket: 'T-1' },
      });

      const first = await exchange(workflowId);
      const again = await exchange(workflowId);

      expect(first).toMatchObject({
        ok: true,
        replayed: false,
        output: { 접수번호: 'T-1' },
      });
      expect(again).toMatchObject({
        ok: true,
        replayed: true,
        output: { 접수번호: 'T-1' },
        calls: [],
      });
      const child = await theEndedChild();
      expect(child.input_data).toMatchObject({
        parameters: { orderId: 'A-1', count: 2 },
      });
      expect(await ledger()).toEqual([
        {
          state: 'succeeded',
          service: 'workflow',
          operation: EXCHANGE_LABEL,
          integration_id: null,
          called_workflow_id: workflowId,
          output: { 접수번호: 'T-1' },
          error_code: null,
        },
      ]);
    });

    it('같은 실행 키로 동시에 불러도 자식은 하나다', async () => {
      const workflowId = await exchanging({
        act: 'answer',
        output: { ticket: 'T-1' },
      });

      const results = await Promise.all([
        exchange(workflowId),
        exchange(workflowId),
        exchange(workflowId),
      ]);

      expect(results.some((r) => r.ok && !r.replayed)).toBe(true);
      await theEndedChild();
      expect(await ledger()).toHaveLength(1);
    });
  });

  describe('소유자 경로', () => {
    it('최종 출력의 회원이 다르면 not_found 다', async () => {
      const workflowId = await answering({ ok: true, memberId: MEMBER });
      const own = { contractId: 'address.checkOwn' };

      expect(await check(workflowId, own)).toMatchObject({
        ok: true,
        owner: { result: 'matched' },
      });
      const other = await check(workflowId, {
        ...own,
        principal: { userId: 'm2', source: null },
      });

      expect(failureOf(other)).toEqual({
        errorClass: 'not_found',
        code: 'SOP_TOOL_NOT_FOUND',
        sourceCode: undefined,
      });
    });

    it('자식이 실패하면 not_found 이고 추적에 자식 ID 와 실제 코드가 남는다', async () => {
      const workflowId = await callable([actNode({ act: 'fail' })]);

      const result = await check(workflowId, {
        contractId: 'address.checkOwn',
      });

      expect(failureOf(result)).toEqual({
        errorClass: 'not_found',
        code: 'SOP_TOOL_NOT_FOUND',
        sourceCode: undefined,
      });
      const child = await theEndedChild();
      expect(child.status).toBe('failed');
      expect(result.calls).toEqual([
        expect.objectContaining({
          outcome: 'failed',
          childExecutionId: child.id,
          code: child.error?.code ?? 'SUB_WORKFLOW_FAILED',
        }),
      ]);
    });
  });

  describe('자식이 실패로 끝나면', () => {
    it('읽기는 unavailable 이고 자식의 메시지는 결과에 없다', async () => {
      const workflowId = await callable([actNode({ act: 'fail' })]);

      const result = await check(workflowId);

      const child = await theEndedChild();
      expect(child.status).toBe('failed');
      expect(JSON.stringify(child.error)).toContain(CHILD_SECRET);
      expect(failureOf(result)).toEqual({
        errorClass: 'unavailable',
        code: 'SOP_TOOL_UNAVAILABLE',
        sourceCode: child.error?.code ?? 'SUB_WORKFLOW_FAILED',
      });
      expect(JSON.stringify(result)).not.toContain(CHILD_SECRET);
    });

    it('쓰기는 unknown_outcome 이고 같은 실행 키로 다시 부르지 않는다', async () => {
      const workflowId = await exchanging({ act: 'fail' });

      const first = await exchange(workflowId);
      const again = await exchange(workflowId);

      expect(failureOf(first)).toMatchObject({
        errorClass: 'unknown_outcome',
        code: 'SOP_TOOL_UNKNOWN_OUTCOME',
      });
      expect(failureOf(again).errorClass).toBe('unknown_outcome');
      expect((await theEndedChild()).status).toBe('failed');
      expect(await ledger()).toMatchObject([
        { state: 'unknown', called_workflow_id: workflowId, output: null },
      ]);
    });
  });

  describe('시한이 지나면', () => {
    it.each([
      [
        '읽기는 unavailable',
        'read',
        { errorClass: 'unavailable', code: 'SOP_TOOL_TIMEOUT' },
      ],
      [
        '쓰기는 unknown_outcome',
        'write',
        { errorClass: 'unknown_outcome', code: 'SOP_TOOL_UNKNOWN_OUTCOME' },
      ],
    ])(
      '%s 이고 자식은 CALLER_WAIT_TIMEOUT 으로 취소된다',
      async (_title, kind, expected) => {
        const isWrite = kind === 'write';
        const workflowId = await callable([actNode({ act: 'untilAborted' })], {
          withCount: isWrite,
        });

        const result = await (isWrite ? exchange : check)(workflowId, {
          signal: AbortSignal.timeout(SHORT_WAIT_MS),
        });

        expect(failureOf(result)).toEqual({
          ...expected,
          sourceCode: 'CALLER_WAIT_TIMEOUT',
        });
        const child = await theEndedChild();
        expect(child).toMatchObject({
          status: 'cancelled',
          error: { code: 'CALLER_WAIT_TIMEOUT' },
        });
        expect(eventsOf(child.id)).toContain('execution.cancelled');
        expect((await ledger()).map((row) => row.state)).toEqual(
          isWrite ? ['unknown'] : [],
        );
      },
    );
  });

  describe('기다리는 동안 부른 실행이 끝나면', () => {
    it.each([
      ['사용자가 취소', 'cancelled', null, null],
      [
        '서버가 취소',
        'cancelled',
        { code: 'EXECUTION_TIMEOUT', message: 'x' },
        'CALLER_ENDED',
      ],
      ['실패', 'failed', { code: 'X', message: 'x' }, 'CALLER_ENDED'],
      ['완료', 'completed', null, 'CALLER_ENDED'],
    ])('%s: 자식도 취소로 닫는다', async (_title, status, error, childCode) => {
      const workflowId = await callable([actNode({ act: 'untilAborted' })]);
      const started = new Promise<void>((resolve) => {
        onRun = resolve;
      });

      const pending = check(workflowId);
      await started;
      await db.query(
        `UPDATE execution SET status = $2, error = $3::jsonb, finished_at = NOW() WHERE id = $1`,
        [executionId, status, error && JSON.stringify(error)],
      );
      const result = await pending;

      const child = await theEndedChild();
      expect(child.status).toBe('cancelled');
      expect(child.error?.code ?? null).toBe(childCode);
      expect(failureOf(result)).toEqual({
        errorClass: 'unavailable',
        code: 'SOP_TOOL_UNAVAILABLE',
        sourceCode: childCode ?? 'SUB_WORKFLOW_FAILED',
      });
    });
  });

  describe('입력을 기다리는 워크플로우', () => {
    const formNode = (): ChainNode => ({
      id: randomUUID(),
      type: 'form',
      category: 'presentation',
      label: 'Form',
      config: {
        title: 'Form',
        fields: [{ name: 'a', label: 'A', type: 'text' }],
      },
    });

    it('폼이 있으면 자식을 만들지 않는다. 안쪽 워크플로우의 폼도 본다', async () => {
      const direct = await callable([formNode()]);
      const nested = await callable([
        {
          id: randomUUID(),
          type: 'workflow',
          category: 'flow',
          label: 'Call',
          config: { workflowId: direct, mode: 'sync' },
        },
      ]);

      for (const workflowId of [direct, nested]) {
        const result = await check(workflowId);
        expect(failureOf(result)).toEqual({
          errorClass: 'auth',
          code: 'SOP_TOOL_WORKFLOW_NOT_CALLABLE',
          sourceCode: undefined,
        });
        expect(result.calls).toEqual([]);
      }
      expect(await descendants()).toEqual([]);
    });

    it('도는 도중 기다리려 하면 자식은 failed, 그 노드는 skipped 로 끝난다', async () => {
      const workflowId = await callable([
        actNode({ act: 'askUser' }),
        actNode({ act: 'answer', output: { ok: true } }, 'Next'),
      ]);

      const result = await check(workflowId);

      expect(failureOf(result)).toEqual({
        errorClass: 'auth',
        code: 'SOP_TOOL_WORKFLOW_NOT_CALLABLE',
        sourceCode: 'CALLED_EXECUTION_INPUT_WAIT',
      });
      const child = await theEndedChild();
      expect(child).toMatchObject({
        status: 'failed',
        error: { code: 'CALLED_EXECUTION_INPUT_WAIT' },
      });
      // 트리거는 끝났고, 기다리려던 노드는 건너뛰었고, 그다음 노드는 돌지 않았다.
      expect(await nodeStatuses(child.id)).toEqual(['completed', 'skipped']);
      expect(eventsOf(child.id)).not.toContain('execution.waiting_for_input');
    });
  });

  it('자기를 다시 부르는 워크플로우는 재귀 깊이 한도에서 멈춘다', async () => {
    const workflowId = await callable([actNode({ act: 'callAgain' })]);

    const result = await check(workflowId);

    expect(result).toMatchObject({ ok: true });
    const rows = await descendants();
    expect(rows.map((row) => row.recursion_depth)).toEqual(
      Array.from({ length: SUB_WORKFLOW_MAX_RECURSION_DEPTH }, (_, i) => i + 1),
    );
    expect(rows.map((row) => row.parent_execution_id)).toEqual([
      executionId,
      ...rows.slice(0, -1).map((row) => row.id),
    ]);
    await expectAllEnded(rows);
    expect(rows.at(-1)?.output_data).toEqual({
      ok: false,
      stoppedBy: 'SOP_TOOL_WORKFLOW_NOT_CALLABLE',
    });
  });

  describe('자식을 만들지 않는 실패', () => {
    it('고르지 않음 · 지워짐 · 다른 워크스페이스는 결과가 똑같고 호출 기록도 없다', async () => {
      const act = actNode({ act: 'answer', output: { ticket: 'T-1' } });
      const deleted = await callable([act], { withCount: true });
      expect((await api.delete(`/api/workflows/${deleted}`)).status).toBe(204);
      const foreign = await callable([{ ...act, id: randomUUID() }], {
        on: otherApi,
        withCount: true,
      });

      const [notSet, gone, elsewhere] = [
        await exchange('', { workflows: {} }),
        await exchange(deleted),
        await exchange(foreign),
      ];

      expect(failureOf(gone)).toEqual({
        errorClass: 'auth',
        code: 'SOP_TOOL_NO_WORKFLOW',
        sourceCode: undefined,
      });
      expect(gone.calls).toEqual([]);
      expect(withoutDuration(elsewhere)).toEqual(withoutDuration(gone));
      expect(withoutDuration(notSet)).toEqual(withoutDuration(gone));
      expect(ran).toEqual([]);
      expect(await descendants()).toEqual([]);
      expect(await ledger()).toEqual([]);
    });

    it.each([
      [
        '형 변환에 실패한 값',
        'exchange.create',
        { errorClass: 'invalid_input', code: 'SOP_TOOL_INVALID_INPUT' },
      ],
      [
        '바인딩에 없는 필수 파라미터',
        'exchange.noCount',
        { errorClass: 'auth', code: 'SOP_TOOL_BINDING_INVALID' },
      ],
    ])('%s', async (_title, contractId, expected) => {
      const workflowId = await exchanging({
        act: 'answer',
        output: { ticket: 'T-1' },
      });

      const result = await exchange(workflowId, {
        contractId,
        count: '두 개',
      });

      expect(failureOf(result)).toMatchObject(expected);
      expect(JSON.stringify(result)).not.toContain('두 개');
      expect(await descendants()).toEqual([]);
      expect(await ledger()).toEqual([]);
    });

    it('dry-run 은 읽기도 쓰기도 계약 출력 규격으로 만든 모의 응답으로 답한다', async () => {
      const read = await answering({ ok: true });
      const write = await exchanging({ act: 'fail' });

      expect(await check(read, { dryRun: true })).toMatchObject({
        ok: true,
        output: { 가능: false },
        calls: [{ outcome: 'mocked' }],
      });
      expect(await exchange(write, { dryRun: true })).toMatchObject({
        ok: true,
        output: { 접수번호: expect.any(String) },
        calls: [{ outcome: 'mocked' }],
      });
      expect(ran).toEqual([]);
      expect(await descendants()).toEqual([]);
      expect(await ledger()).toEqual([]);
    });
  });

  describe('부른 서버를 잃은 자식', () => {
    const MINUTE_MS = 60_000;

    async function insertChild(
      status: 'running' | 'pending',
      ageMs: number,
      caller: string | null = nodeExecutionId,
    ): Promise<{ id: string; nodeRowId: string }> {
      const id = randomUUID();
      const startedAt = new Date(Date.now() - ageMs);
      const queuedAt = status === 'pending' ? startedAt : null;
      await db.query(
        `INSERT INTO execution
           (id, workflow_id, status, started_at, queued_at, parent_execution_id, recursion_depth, caller_node_execution_id)
         VALUES ($1, $2, $3, $4, $5, $6, 1, $7)`,
        [
          id,
          callerWorkflowId,
          status,
          startedAt,
          queuedAt,
          executionId,
          caller,
        ],
      );
      const node = await db.query<{ node_id: string }>(
        'SELECT node_id FROM node_execution WHERE id = $1',
        [nodeExecutionId],
      );
      const nodeRowId = await insertNodeExecution(db, id, node.rows[0].node_id);
      return { id, nodeRowId };
    }

    it('서버의 복구 스캔이 다시 돌리지 않고 닫는다. 표시가 없거나 오래되지 않은 실행은 닫지 않는다', async () => {
      const running = await insertChild('running', 31 * MINUTE_MS);
      const pending = await insertChild(
        'pending',
        AWAITED_CHILD_STALE_MS + MINUTE_MS,
      );
      const alive = await insertChild(
        'running',
        AWAITED_CHILD_STALE_MS - MINUTE_MS,
      );
      const unmarked = await insertChild('running', 31 * MINUTE_MS, null);

      const scan = await api.post(
        '/api/executions/_test/recover-stuck-executions',
      );
      expect(scan.status).toBe(202);

      const rows = new Map((await descendants()).map((row) => [row.id, row]));
      expect(rows.get(running.id)).toMatchObject({
        status: 'failed',
        error: { code: 'CALLER_LOST' },
      });
      expect(rows.get(pending.id)).toMatchObject({
        status: 'cancelled',
        error: { code: 'CALLER_LOST' },
      });
      // 다시 돌렸다면 옛 행을 닫고 노드 실행을 새로 만든다.
      expect(await nodeStatuses(running.id)).toEqual(['failed']);
      expect(await nodeStatuses(pending.id)).toEqual(['failed']);
      expect(rows.get(alive.id)?.status).toBe('running');
      expect(rows.get(unmarked.id)?.error?.code).not.toBe('CALLER_LOST');

      expect(ENDED).toContain(await waitForTerminal(api, unmarked.id));
    });
  });

  describe('SOP 노드의 턴 시작 확인', () => {
    it('실제 서버가 고르지 않은 워크플로우와 없는 워크플로우를 SOP_WORKFLOW_MISSING 으로 알린다', async () => {
      const { bookId } = await approvedBook({
        ...ROUTABLE_COMPILED,
        tools: TOOLS,
      });
      const llmConfigId = await createStubLlm(api, 'sop-wf-llm');
      const checking = await answering({ ok: true });
      const foreign = await callable([], { on: otherApi });

      const errorWith = async (workflows: Record<string, string>) => {
        const sop: ChainNode = {
          id: randomUUID(),
          type: 'sop_agent',
          category: 'ai',
          label: 'Support',
          config: { procedureBookId: bookId, llmConfigId, workflows },
        };
        const workflowId = await saveChain(api, 'sop-wf-node', [
          manualTriggerNode(),
          sop,
        ]);
        const id = await startManually(api, workflowId);
        await waitForTerminal(api, id);
        const r = await db.query<{
          output_data: { port?: string; output?: { error?: unknown } };
        }>(
          'SELECT output_data FROM node_execution WHERE execution_id = $1 AND node_id = $2',
          [id, sop.id],
        );
        const { port, output } = r.rows[0].output_data;
        return { port, error: output?.error };
      };

      // 절차집에 먼저 나오는 이름표부터 알린다.
      expect(await errorWith({})).toMatchObject({
        port: 'error',
        error: {
          code: 'SOP_WORKFLOW_MISSING',
          details: { workflow: CHECK_LABEL, cause: 'not_set' },
        },
      });
      expect(
        await errorWith({ [CHECK_LABEL]: checking, [EXCHANGE_LABEL]: foreign }),
      ).toMatchObject({
        port: 'error',
        error: {
          code: 'SOP_WORKFLOW_MISSING',
          details: { workflow: EXCHANGE_LABEL, cause: 'not_found' },
        },
      });
    });
  });
});
