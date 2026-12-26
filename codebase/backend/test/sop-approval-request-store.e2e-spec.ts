import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import type { Queue } from 'bullmq';
import { randomUUID } from 'crypto';
import type { DataSource } from 'typeorm';

import type { SopApprovalNotifier } from '../src/modules/sop/approval/sop-approval-notifier';
import { SopApprovalPortFactory } from '../src/modules/sop/approval/sop-approval-port';
import { SopApprovalReconcileService } from '../src/modules/sop/approval/sop-approval-reconcile.service';
import {
  closeSopApprovalsForExecutionEnd,
  closeSopApprovalsForNodeEnd,
  countOpenSopApprovalRequests,
  readSopApprovalSignal,
  reopenSopApprovalsForRetry,
  saveSopApprovalTurn,
  sopApprovalHoldsExecution,
  sopApprovalTookWait,
  type SopApprovalTurnWrite,
} from '../src/modules/sop/approval/sop-approval-request.store';
import type { SopApprovalSignal } from '../src/modules/sop/approval/sop-approval-signal.port';
import { mayHaveBeenDone } from '../src/modules/sop/runner/sop-approval-decision';
import type {
  SopApprovalRequested,
  SopApprovalStatus,
} from '../src/modules/sop/runner/sop-runner.types';
import { actionKeyString } from '../src/modules/sop/tool/sop-tool-keys';
import { uniqueEmail, uniqueName } from './helpers/db';
import {
  hoursFromNow,
  insertSopApprovalRequest,
  SOP_APPROVAL_ACTION,
  type SopApprovalScope,
} from './helpers/sop-approval-rows';
import { openSopToolDataSource } from './helpers/sop-tool-executor';

/**
 * 고객 요청 승인의 SQL 을 실제 Postgres 로 확인한다(NERV Task CLE-T-9DF775, 스펙 CLE-SOP-APPROVAL-DATA).
 *
 * HTTP 와 권한은 `sop-approval-request.e2e-spec.ts` 가 본다. 여기서는 노드 · 엔진 · 정리 작업이 쓰는 함수를 바로 불러 제약과
 * 상태 전이를 본다. 서버의 정리 작업도 같은 DB 를 매분 고치므로 바꾼 수를 세지 않고 끝난 뒤의 행을 본다.
 */

type Row = Record<string, unknown> & {
  id: string;
  status: SopApprovalStatus;
  result: string | null;
  close_reason: string | null;
  node_execution_id: string;
  applied_at: Date | null;
  action_started_at: Date | null;
};

const HOUR_MS = 60 * 60 * 1000;

describe('고객 요청 승인 SQL (e2e)', () => {
  let ds: DataSource;
  let userId: string;

  async function insertWorkspaceBook(): Promise<{
    workspaceId: string;
    bookId: string;
  }> {
    const workspaceId = randomUUID();
    const bookId = randomUUID();
    await ds.query(
      `INSERT INTO workspace (id, name, slug, type, owner_id) VALUES ($1, $2, $3, 'team', $4)`,
      [
        workspaceId,
        uniqueName('APPROVAL'),
        uniqueName('approval').toLowerCase(),
        userId,
      ],
    );
    await ds.query(
      `INSERT INTO procedure_book (id, workspace_id, name, draft, created_by, updated_by)
       VALUES ($1, $2, $3, '{}'::jsonb, $4, $4)`,
      [bookId, workspaceId, uniqueName('approval-book'), userId],
    );
    return { workspaceId, bookId };
  }

  /**
   * 끝나지 않은 실행 하나와 그 실행에서 승인 요청을 넣고 읽는 도구. 서버의 정리 작업은 입력을 기다리는 실행에 재개 신호를
   * 보내므로 신호를 보는 시험만 `waiting_for_input` 으로 바꾼다.
   */
  async function setUp() {
    const { workspaceId, bookId } = await insertWorkspaceBook();
    const workflowId = randomUUID();
    const executionId = randomUUID();
    await ds.query(
      `INSERT INTO workflow (id, workspace_id, name, created_by) VALUES ($1, $2, $3, $4)`,
      [workflowId, workspaceId, uniqueName('approval-wf'), userId],
    );
    await ds.query(
      `INSERT INTO execution (id, workflow_id, status, started_at)
       VALUES ($1, $2, 'running', now())`,
      [executionId, workflowId],
    );
    const addNode = async (): Promise<string> => {
      const nodeId = randomUUID();
      await ds.query(
        `INSERT INTO node (id, workflow_id, type, category, label) VALUES ($1, $2, 'sop_agent', 'ai', 'SOP')`,
        [nodeId, workflowId],
      );
      return nodeId;
    };
    const addNodeExecution = async (nodeId: string): Promise<string> => {
      const nodeExecutionId = randomUUID();
      await ds.query(
        `INSERT INTO node_execution (id, execution_id, node_id, status, started_at)
         VALUES ($1, $2, $3, 'running', now())`,
        [nodeExecutionId, executionId, nodeId],
      );
      return nodeExecutionId;
    };
    const nodeId = await addNode();
    const scope: SopApprovalScope = {
      workspaceId,
      bookId,
      executionId,
      nodeId,
      nodeExecutionId: await addNodeExecution(nodeId),
    };
    const insert = (
      status: SopApprovalStatus = 'pending',
      columns: Record<string, unknown> = {},
    ) =>
      insertSopApprovalRequest(ds, scope, {
        status,
        decidedBy: userId,
        columns,
      });
    const read = async (id: string): Promise<Row> => {
      const rows: Row[] = await ds.query(
        'SELECT * FROM sop_approval_request WHERE id = $1',
        [id],
      );
      return rows[0];
    };
    /** 승인한 action 의 호출 기록 */
    const recordCall = async (id: string, state: string): Promise<void> => {
      const row = await read(id);
      await ds.query(
        `INSERT INTO sop_tool_call
           (workspace_id, execution_id, action_key, contract_id, service, operation, integration_id, state)
         VALUES ($1, $2, $3, 'order.cancel', 'http', 'POST /orders/cancel', $4, $5)`,
        [
          workspaceId,
          executionId,
          actionKeyString({
            executionId,
            nodeId: row.node_id as string,
            caseId: row.case_id as string,
            pendingActionId: row.action_id as string,
          }),
          randomUUID(),
          state,
        ],
      );
    };
    const setExecution = (status: string, finished: boolean) =>
      ds.query(
        `UPDATE execution SET status = $2, finished_at = CASE WHEN $3::boolean THEN now() END WHERE id = $1`,
        [executionId, status, finished],
      );
    return {
      scope,
      insert,
      read,
      recordCall,
      setExecution,
      addNode,
      addNodeExecution,
    };
  }

  const requestOf = (
    bookId: string,
    over: Partial<SopApprovalRequested> = {},
  ): SopApprovalRequested => ({
    approvalRequestId: randomUUID(),
    caseId: 'case-1',
    actionId: randomUUID(),
    bookId,
    bookVersion: 3,
    action: SOP_APPROVAL_ACTION,
    approverRole: 'editor',
    timeoutHours: 24,
    ...over,
  });

  const saveTurn = (
    scope: SopApprovalScope,
    turn: Partial<SopApprovalTurnWrite>,
  ) =>
    ds.transaction((manager) =>
      saveSopApprovalTurn(manager, {
        executionId: scope.executionId,
        nodeExecutionId: scope.nodeExecutionId,
        nodeId: scope.nodeId,
        workspaceId: scope.workspaceId,
        dryRun: false,
        requested: [],
        settled: [],
        nodeEnded: false,
        ...turn,
      }),
    );

  beforeAll(async () => {
    ds = await openSopToolDataSource();
    const rows: { id: string }[] = await ds.query(
      `INSERT INTO "user" (email, name) VALUES ($1, '담당자') RETURNING id`,
      [uniqueEmail('approval-store')],
    );
    userId = rows[0].id;
  }, 60_000);

  afterAll(async () => {
    if (ds?.isInitialized) await ds.destroy();
  });

  describe('제약', () => {
    it.each<[string, SopApprovalStatus, Record<string, unknown>]>([
      ['sop_approval_request_status_check', 'pending', { status: 'waiting' }],
      ['sop_approval_request_result_check', 'approved', { result: 'done' }],
      [
        'sop_approval_request_close_reason_check',
        'closed',
        { close_reason: 'timeout' },
      ],
      [
        'sop_approval_request_approver_role_check',
        'pending',
        { approver_role: 'viewer' },
      ],
      ['sop_approval_request_decided_check', 'approved', { decided_by: null }],
      ['sop_approval_request_decided_check', 'rejected', { decided_at: null }],
      [
        'sop_approval_request_closed_check',
        'pending',
        { close_reason: 'session_ended' },
      ],
      [
        'sop_approval_request_customer_message_check',
        'approved',
        { customer_message: '취소할 수 없어요.' },
      ],
      [
        'sop_approval_request_unexecuted_result_check',
        'rejected',
        { result: 'executed' },
      ],
      [
        'sop_approval_request_unexecuted_result_check',
        'expired',
        { result: 'failed' },
      ],
      [
        'sop_approval_request_action_started_check',
        'pending',
        { action_started_at: new Date() },
      ],
    ])('%s 는 %s 행의 %j 를 막는다', async (constraint, status, columns) => {
      const t = await setUp();
      await expect(t.insert(status, columns)).rejects.toMatchObject({
        code: '23514',
        constraint,
      });
      // 덮어쓴 값만 빼면 들어간다. 다른 컬럼 때문에 막힌 것이 아니다.
      await expect(t.insert(status)).resolves.toEqual(expect.any(String));
    });

    it('같은 보류 action 의 요청은 하나이고 다른 워크스페이스의 절차집을 가리킬 수 없다', async () => {
      const t = await setUp();
      const other = await insertWorkspaceBook();
      await t.insert('pending', { action_id: 'same' });
      await expect(
        t.insert('pending', { action_id: 'same' }),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'uq_sop_approval_request_action_key',
      });
      await expect(
        t.insert('pending', { procedure_book_id: other.bookId }),
      ).rejects.toMatchObject({
        code: '23503',
        constraint: 'fk_sop_approval_request_procedure_book_id',
      });
    });
  });

  describe('턴 저장', () => {
    it('새 요청을 저장하고 알림을 보낼 ID 를 돌려준다. 이미 있는 요청은 그대로 둔다', async () => {
      const t = await setUp();
      const request = requestOf(t.scope.bookId, { timeoutHours: 5 });
      const { approvalRequestId: id } = request;
      expect(await saveTurn(t.scope, { requested: [request] })).toEqual({
        createdIds: [id],
      });
      const saved = await t.read(id);
      expect(saved).toMatchObject({
        status: 'pending',
        execution_id: t.scope.executionId,
        node_execution_id: t.scope.nodeExecutionId,
        node_id: t.scope.nodeId,
        procedure_book_id: t.scope.bookId,
        workspace_id: t.scope.workspaceId,
        book_version: 3,
        action: SOP_APPROVAL_ACTION,
        approver_role: 'editor',
        dry_run: false,
      });
      const { created_at: createdAt, expires_at: expiresAt } = saved as {
        created_at?: Date;
        expires_at?: Date;
      };
      expect(expiresAt!.getTime() - createdAt!.getTime()).toBe(5 * HOUR_MS);

      expect(
        await saveTurn(t.scope, {
          requested: [{ ...request, approverRole: 'admin', timeoutHours: 1 }],
        }),
      ).toEqual({ createdIds: [] });
      expect(await t.read(id)).toEqual(saved);
    });

    it('시험 실행의 요청은 저장하고 알림 ID 는 돌려주지 않는다', async () => {
      const t = await setUp();
      const request = requestOf(t.scope.bookId);
      expect(
        await saveTurn(t.scope, { dryRun: true, requested: [request] }),
      ).toEqual({ createdIds: [] });
      expect(await t.read(request.approvalRequestId)).toMatchObject({
        status: 'pending',
        dry_run: true,
      });
    });

    it('닫힌 행을 다시 쓰면 같은 턴에 새로 만든 행과 ID 말고는 모두 같다', async () => {
      const t = await setUp();
      const old = hoursFromNow(-72);
      const actionId = 'reused';
      const id = await t.insert('closed', {
        action_id: actionId,
        close_reason: 'execution_ended',
        approver_role: 'admin',
        dry_run: true,
        result: 'not_applied',
        notified_at: old,
        decided_by: userId,
        decided_at: old,
        memo: '앞선 메모',
        applied_at: old,
        expires_at: old,
        created_at: old,
        updated_at: old,
      });
      const rewritten = requestOf(t.scope.bookId, {
        approvalRequestId: id,
        actionId,
      });
      const fresh = requestOf(t.scope.bookId);
      expect(
        await saveTurn(t.scope, { requested: [rewritten, fresh] }),
      ).toEqual({ createdIds: [id, fresh.approvalRequestId] });

      const own = { id: null, action_id: null };
      expect({ ...(await t.read(id)), ...own }).toEqual({
        ...(await t.read(fresh.approvalRequestId)),
        ...own,
      });
    });

    it.each<SopApprovalStatus>(['approved', 'rejected', 'expired'])(
      '%s 행은 다시 쓰지 않는다',
      async (status) => {
        const t = await setUp();
        const id = await t.insert(status, { action_id: 'decided' });
        const before = await t.read(id);
        const again = requestOf(t.scope.bookId, {
          approvalRequestId: id,
          actionId: 'decided',
        });
        expect(await saveTurn(t.scope, { requested: [again] })).toEqual({
          createdIds: [],
        });
        expect(await t.read(id)).toEqual(before);
      },
    );

    it('반영한 결정에 시각과 결과를 한 번만 적는다', async () => {
      const t = await setUp();
      const approved = await t.insert('approved');
      const rejected = await t.insert('rejected');
      const expired = await t.insert('expired');
      // 닫으면서 실행하지 않았다고 이미 보인 결정
      const dropped = await t.insert('approved', { result: 'not_applied' });
      const ids = [approved, rejected, expired, dropped];
      const settle = (result: 'executed' | 'failed') =>
        saveTurn(t.scope, {
          settled: ids.map((approvalRequestId) => ({
            approvalRequestId,
            result: approvalRequestId === approved ? result : null,
          })),
        });
      await settle('executed');
      const after = await Promise.all(ids.map(t.read));
      expect(after.map((row) => [row.result, row.applied_at !== null])).toEqual(
        [
          ['executed', true],
          [null, true],
          [null, true],
          ['not_applied', false],
        ],
      );
      await settle('failed');
      expect(await Promise.all(ids.map(t.read))).toEqual(after);
    });

    it('재시도가 새로 얻은 결과로 실패했거나 결과를 모르던 요청만 고친다', async () => {
      const t = await setUp();
      const saved = ['failed', 'unknown', 'executed', 'not_run'] as const;
      const ids = await Promise.all(saved.map(() => t.insert('approved')));
      const settle = (resultAt: (index: number) => string) =>
        saveTurn(t.scope, {
          settled: ids.map((approvalRequestId, index) => ({
            approvalRequestId,
            result: resultAt(index) as (typeof saved)[number],
          })),
        });
      const results = async () =>
        (await Promise.all(ids.map(t.read))).map((row) => row.result);
      await settle((index) => saved[index]);
      expect(await results()).toEqual([...saved]);

      await settle((index) => (index < 2 ? 'executed' : 'failed'));
      expect(await results()).toEqual([
        'executed',
        'executed',
        'executed',
        'not_run',
      ]);
    });

    it('다른 실행의 요청은 반영하지 않는다', async () => {
      const [mine, other] = [await setUp(), await setUp()];
      const id = await other.insert('approved');
      await saveTurn(mine.scope, {
        settled: [{ approvalRequestId: id, result: 'executed' }],
      });
      expect(await other.read(id)).toMatchObject({
        result: null,
        applied_at: null,
      });
    });

    it('노드가 끝나는 턴은 반영한 결정을 남기고 나머지를 닫는다', async () => {
      const t = await setUp();
      const settled = await t.insert('approved');
      const waiting = await t.insert('pending');
      const request = requestOf(t.scope.bookId);
      expect(
        await saveTurn(t.scope, {
          requested: [request],
          settled: [{ approvalRequestId: settled, result: 'executed' }],
          nodeEnded: true,
        }),
      ).toEqual({ createdIds: [] });
      expect(await t.read(settled)).toMatchObject({
        status: 'approved',
        result: 'executed',
      });
      for (const id of [waiting, request.approvalRequestId]) {
        expect(await t.read(id)).toMatchObject({
          status: 'closed',
          close_reason: 'session_ended',
        });
      }
    });

    it('새 노드 실행으로 이어진 턴은 남은 요청만 그 노드 실행으로 옮긴다', async () => {
      const t = await setUp();
      const open = await t.insert('pending');
      const decided = await t.insert('approved');
      const applied = await t.insert('approved', {
        applied_at: new Date(),
        result: 'executed',
      });
      const elsewhere = await t.insert('pending', {
        node_id: await t.addNode(),
      });
      const nodeExecutionId = await t.addNodeExecution(t.scope.nodeId);
      await saveTurn({ ...t.scope, nodeExecutionId }, {});
      const owners = await Promise.all(
        [open, decided, applied, elsewhere].map(
          async (id) => (await t.read(id)).node_execution_id,
        ),
      );
      expect(owners).toEqual([
        nodeExecutionId,
        nodeExecutionId,
        t.scope.nodeExecutionId,
        t.scope.nodeExecutionId,
      ]);
    });
  });

  describe('닫기', () => {
    /** 닫는 규칙의 표를 한 실행에 모두 넣는다. */
    async function seedEveryKind(t: Awaited<ReturnType<typeof setUp>>) {
      const started = { action_started_at: new Date() };
      const calls = ['succeeded', 'not_executed', 'started', 'unknown'];
      const ids: Record<string, string> = {
        pending: await t.insert('pending'),
        approved: await t.insert('approved'),
        rejected: await t.insert('rejected'),
        expired: await t.insert('expired'),
        noCall: await t.insert('approved', started),
        dryRun: await t.insert('approved', { ...started, dry_run: true }),
        applied: await t.insert('approved', {
          ...started,
          applied_at: new Date(),
          result: 'executed',
        }),
        cancelled: await t.insert('closed', {
          close_reason: 'customer_cancelled',
        }),
      };
      for (const state of calls) {
        ids[state] = await t.insert('approved', started);
        await t.recordCall(ids[state], state);
      }
      return ids;
    }

    const EXPECTED_RESULTS = {
      approved: ['approved', 'not_applied'],
      rejected: ['rejected', 'not_applied'],
      expired: ['expired', 'not_applied'],
      noCall: ['approved', 'unknown'],
      dryRun: ['approved', 'not_applied'],
      applied: ['approved', 'executed'],
      cancelled: ['closed', null],
      succeeded: ['approved', 'executed'],
      not_executed: ['approved', 'failed'],
      started: ['approved', 'unknown'],
      unknown: ['approved', 'unknown'],
      pending: ['closed', null],
    };

    async function resultsOf(
      t: Awaited<ReturnType<typeof setUp>>,
      ids: Record<string, string>,
    ) {
      const entries = await Promise.all(
        Object.entries(ids).map(async ([name, id]) => {
          const row = await t.read(id);
          return [name, [row.status, row.result]] as const;
        }),
      );
      return Object.fromEntries(entries);
    }

    it('노드가 끝나면 호출 기록으로 결과를 정하고 까닭은 session_ended 로 적는다', async () => {
      const t = await setUp();
      const ids = await seedEveryKind(t);
      const closed = await ds.transaction((manager) =>
        closeSopApprovalsForNodeEnd(manager, t.scope),
      );
      // 이미 반영한 것과 고객이 취소한 것만 빼고 닫는다
      expect(closed).toBe(Object.keys(ids).length - 2);
      expect(await resultsOf(t, ids)).toEqual(EXPECTED_RESULTS);
      expect((await t.read(ids.pending)).close_reason).toBe('session_ended');
      expect((await t.read(ids.cancelled)).close_reason).toBe(
        'customer_cancelled',
      );
      // 대화에 반영하지 않았으므로 시각은 비워 둔다
      expect((await t.read(ids.succeeded)).applied_at).toBeNull();

      const before = await resultsOf(t, ids);
      expect(await closeSopApprovalsForNodeEnd(ds.manager, t.scope)).toBe(0);
      expect(await resultsOf(t, ids)).toEqual(before);
    });

    it('실행이 끝나면 같은 규칙으로 닫고 까닭은 execution_ended 로 적는다', async () => {
      const t = await setUp();
      const ids = await seedEveryKind(t);
      await ds.transaction((manager) =>
        closeSopApprovalsForExecutionEnd(manager, t.scope.executionId),
      );
      expect(await resultsOf(t, ids)).toEqual(EXPECTED_RESULTS);
      expect((await t.read(ids.pending)).close_reason).toBe('execution_ended');
    });

    it('노드를 주면 그 노드의 요청만 닫는다', async () => {
      const t = await setUp();
      const mine = await t.insert('pending');
      const other = await t.insert('pending', { node_id: await t.addNode() });
      await closeSopApprovalsForExecutionEnd(
        ds.manager,
        t.scope.executionId,
        t.scope.nodeId,
      );
      expect((await t.read(mine)).status).toBe('closed');
      expect((await t.read(other)).status).toBe('pending');
    });

    it('다른 워크스페이스에 같은 실행 키의 호출 기록이 있어도 쓰지 않는다', async () => {
      const t = await setUp();
      const other = await insertWorkspaceBook();
      const id = await t.insert('approved', { action_started_at: new Date() });
      await t.recordCall(id, 'succeeded');
      await ds.query(
        'UPDATE sop_tool_call SET workspace_id = $2 WHERE execution_id = $1',
        [t.scope.executionId, other.workspaceId],
      );
      await closeSopApprovalsForNodeEnd(ds.manager, t.scope);
      expect((await t.read(id)).result).toBe('unknown');
    });
  });

  describe('재시도', () => {
    it('끝나면서 닫은 요청만 다시 열고 남은 요청은 새 노드 실행으로 옮긴다', async () => {
      const t = await setUp();
      const old = hoursFromNow(-10);
      const ids = {
        sessionEnded: await t.insert('closed', {
          close_reason: 'session_ended',
          updated_at: old,
        }),
        executionEnded: await t.insert('closed', {
          close_reason: 'execution_ended',
        }),
        cancelled: await t.insert('closed', {
          close_reason: 'customer_cancelled',
        }),
        dropped: await t.insert('approved', { result: 'not_applied' }),
        applied: await t.insert('approved', {
          result: 'executed',
          applied_at: new Date(),
        }),
        open: await t.insert('pending', { updated_at: old }),
      };
      const to = await t.addNodeExecution(t.scope.nodeId);
      const reopened = await ds.transaction((manager) =>
        reopenSopApprovalsForRetry(manager, {
          fromNodeExecutionId: t.scope.nodeExecutionId,
          toNodeExecutionId: to,
        }),
      );
      expect(reopened).toBe(3);

      const from = t.scope.nodeExecutionId;
      const pick = async (id: string) => {
        const row = await t.read(id);
        return [
          row.status,
          row.close_reason,
          row.result,
          row.node_execution_id,
        ];
      };
      expect(await pick(ids.sessionEnded)).toEqual(['pending', null, null, to]);
      expect(await pick(ids.executionEnded)).toEqual([
        'pending',
        null,
        null,
        to,
      ]);
      expect(await pick(ids.dropped)).toEqual(['approved', null, null, to]);
      expect(await pick(ids.open)).toEqual(['pending', null, null, to]);
      expect(await pick(ids.cancelled)).toEqual([
        'closed',
        'customer_cancelled',
        null,
        from,
      ]);
      expect(await pick(ids.applied)).toEqual([
        'approved',
        null,
        'executed',
        from,
      ]);
      // 오래 바뀌지 않은 요청을 닫는 정리 작업이 재시도 턴 도중에 닫지 않게 시각을 새로 적는다
      for (const id of [ids.sessionEnded, ids.open]) {
        const { updated_at: updatedAt } = (await t.read(id)) as {
          updated_at?: Date;
        };
        expect(updatedAt!.getTime()).toBeGreaterThan(old.getTime());
      }
    });

    it('실행하지 않은 것이 분명한 요청만 다시 열린 뒤 다시 판정한다', async () => {
      const t = await setUp();
      const started = { action_started_at: new Date() };
      const ids = {
        failed: await t.insert('approved', started),
        done: await t.insert('approved', started),
        unknown: await t.insert('approved', started),
        dryRun: await t.insert('approved', { ...started, dry_run: true }),
      };
      await t.recordCall(ids.failed, 'not_executed');
      await t.recordCall(ids.done, 'succeeded');
      await ds.transaction((manager) =>
        closeSopApprovalsForExecutionEnd(manager, t.scope.executionId),
      );
      expect((await t.read(ids.failed)).result).toBe('failed');

      const to = await t.addNodeExecution(t.scope.nodeId);
      await ds.transaction((manager) =>
        reopenSopApprovalsForRetry(manager, {
          fromNodeExecutionId: t.scope.nodeExecutionId,
          toNodeExecutionId: to,
        }),
      );

      const port = new SopApprovalPortFactory(ds).forExecution(
        t.scope.executionId,
      );
      const judgedAgain = async (id: string) =>
        !mayHaveBeenDone(await port.read(id));
      expect(await judgedAgain(ids.failed)).toBe(true);
      expect(await judgedAgain(ids.dryRun)).toBe(true);
      expect(await judgedAgain(ids.done)).toBe(false);
      expect(await judgedAgain(ids.unknown)).toBe(false);
    });
  });

  describe('runner 포트', () => {
    const portOf = (scope: SopApprovalScope) =>
      new SopApprovalPortFactory(ds).forExecution(scope.executionId);

    it('기다리는 요청만 닫고 먼저 결정된 요청은 저장된 값을 돌려준다', async () => {
      const t = await setUp();
      const port = portOf(t.scope);
      const waiting = await t.insert('pending');
      const decided = await t.insert('approved');
      expect(await port.close(waiting, 'customer_cancelled')).toEqual({
        approvalRequestId: waiting,
        status: 'closed',
        closeReason: 'customer_cancelled',
        result: null,
        decidedAt: null,
        actionStarted: false,
      });
      expect(await port.close(decided, 'version_changed')).toMatchObject({
        status: 'approved',
        closeReason: null,
        decidedAt: expect.stringMatching(/^\d{4}-.+Z$/),
      });
      expect(await port.close(randomUUID(), 'version_changed')).toBeNull();
    });

    it('실행 시작 표시는 승인되고 결과가 없거나 실패한 요청에만 남고 처음 시각을 지킨다', async () => {
      const t = await setUp();
      const port = portOf(t.scope);
      const approved = await t.insert('approved');
      expect(await port.markActionStarted(approved)).toBe(true);
      const { action_started_at: first } = await t.read(approved);
      expect(first).toBeInstanceOf(Date);
      expect(await port.markActionStarted(approved)).toBe(true);
      expect((await t.read(approved)).action_started_at).toEqual(first);
      expect(await port.read(approved)).toMatchObject({
        result: null,
        actionStarted: true,
      });

      // 실패한 쓰기를 다시 부르는 동안에는 결과를 모르는 것으로 둔다.
      const failed = await t.insert('approved', {
        result: 'failed',
        applied_at: new Date(),
      });
      expect(await port.markActionStarted(failed)).toBe(true);
      expect(await port.read(failed)).toMatchObject({
        result: 'unknown',
        actionStarted: true,
      });

      for (const id of [
        await t.insert('approved', { result: 'executed' }),
        await t.insert('approved', { result: 'unknown' }),
        await t.insert('pending'),
        await t.insert('rejected'),
        await t.insert('approved', { result: 'not_applied' }),
        // 반영하기 전에 실행이 끝나 닫힌 요청이다. 담당자에게 이미 실패로 보였다.
        await t.insert('approved', { result: 'failed' }),
      ]) {
        expect(await port.markActionStarted(id)).toBe(false);
        expect((await t.read(id)).action_started_at).toBeNull();
      }
    });

    it('다른 실행의 요청은 없는 것으로 다룬다', async () => {
      const [mine, other] = [await setUp(), await setUp()];
      const port = portOf(mine.scope);
      const waiting = await other.insert('pending');
      const approved = await other.insert('approved');
      expect(await port.read(waiting)).toBeNull();
      expect(await port.close(waiting, 'customer_cancelled')).toBeNull();
      expect(await port.markActionStarted(approved)).toBe(false);
      expect((await other.read(waiting)).status).toBe('pending');
    });

    it('실행 시작과 닫기가 겹쳐도 실행하지 않았다고 적은 요청의 도구는 부르지 않는다', async () => {
      const t = await setUp();
      const port = portOf(t.scope);
      const ids = await Promise.all(
        Array.from({ length: 20 }, () => t.insert('approved')),
      );
      const started = new Map<string, boolean>();
      const mark = async (id: string) => {
        started.set(id, await port.markActionStarted(id));
      };
      await Promise.all([
        ...ids.slice(0, 10).map(mark),
        ds.transaction((manager) =>
          closeSopApprovalsForExecutionEnd(manager, t.scope.executionId),
        ),
        ...ids.slice(10).map(mark),
      ]);
      for (const id of ids) {
        const { result } = await t.read(id);
        expect([id, started.get(id), result]).toEqual([
          id,
          result !== 'not_applied',
          started.get(id) ? 'unknown' : 'not_applied',
        ]);
      }
    });
  });

  describe('조회', () => {
    const holds = (scope: SopApprovalScope) =>
      sopApprovalHoldsExecution(ds.manager, scope.executionId, HOUR_MS);

    it.each<[boolean, SopApprovalStatus, Record<string, unknown>]>([
      [true, 'pending', {}],
      [true, 'pending', { expires_at: hoursFromNow(-1) }],
      [true, 'approved', {}],
      [true, 'expired', {}],
      [true, 'rejected', { applied_at: hoursFromNow(-0.5) }],
      [false, 'rejected', { applied_at: hoursFromNow(-2) }],
      [false, 'approved', { result: 'not_applied' }],
      [false, 'closed', { close_reason: 'customer_cancelled' }],
    ])('실행 유지는 %s 다(%s %j)', async (held, status, columns) => {
      const t = await setUp();
      expect(await holds(t.scope)).toBe(false);
      await t.insert(status, columns);
      expect(await holds(t.scope)).toBe(held);
    });

    it('가장 늦은 반영부터 유예를 잰다', async () => {
      const t = await setUp();
      await t.insert('rejected', { applied_at: hoursFromNow(-2) });
      await t.insert('rejected', { applied_at: hoursFromNow(-0.5) });
      expect(await holds(t.scope)).toBe(true);
    });

    it.each<[boolean, SopApprovalStatus, Record<string, unknown>]>([
      [true, 'approved', {}],
      [true, 'expired', {}],
      [true, 'rejected', { applied_at: hoursFromNow(-0.5) }],
      [false, 'rejected', { applied_at: hoursFromNow(-2) }],
      [false, 'approved', { result: 'not_applied' }],
      [false, 'pending', {}],
      [false, 'closed', { close_reason: 'customer_cancelled' }],
    ])(
      '한 시간 전에 온 입력의 대기를 결정 턴이 썼는지는 %s 다(%s %j)',
      async (took, status, columns) => {
        const t = await setUp();
        const { nodeExecutionId } = t.scope;
        const took1h = () =>
          sopApprovalTookWait(ds.manager, nodeExecutionId, hoursFromNow(-1));
        await t.insert(status, columns);
        expect(await took1h()).toBe(took);

        // 결정 턴이 끝나 다시 기다리는 동안에는 그대로이고 노드 실행이 끝나면 미루지 않는다.
        for (const [node, expected] of [
          ['waiting_for_input', took],
          ['completed', false],
        ] as const) {
          await ds.query(
            'UPDATE node_execution SET status = $2 WHERE id = $1',
            [nodeExecutionId, node],
          );
          expect(await took1h()).toBe(expected);
        }
      },
    );

    it('절차집에 남은 요청만 센다', async () => {
      const [t, other] = [await setUp(), await setUp()];
      await t.insert('pending');
      await t.insert('expired');
      await t.insert('approved', { applied_at: new Date(), result: 'failed' });
      await t.insert('closed', { close_reason: 'version_changed' });
      await other.insert('pending');
      expect(await countOpenSopApprovalRequests(ds.manager, t.scope)).toBe(2);
      expect(
        await countOpenSopApprovalRequests(ds.manager, {
          bookId: t.scope.bookId,
          workspaceId: other.scope.workspaceId,
        }),
      ).toBe(0);
    });

    it('재개 신호가 쓸 결정을 읽고 없는 요청은 null 이다', async () => {
      const t = await setUp();
      const id = await t.insert('rejected', {
        customer_message: '이미 배송이 시작됐어요.',
      });
      expect(await readSopApprovalSignal(ds.manager, id)).toEqual({
        approvalRequestId: id,
        executionId: t.scope.executionId,
        nodeExecutionId: t.scope.nodeExecutionId,
        nodeId: t.scope.nodeId,
        workspaceId: t.scope.workspaceId,
        status: 'rejected',
        customerMessage: '이미 배송이 시작됐어요.',
        decidedAt: expect.any(Date),
        appliedAt: null,
        result: null,
      });
      expect(await readSopApprovalSignal(ds.manager, randomUUID())).toBeNull();
    });
  });

  describe('정리 작업', () => {
    /** 신호와 알림만 기록하고 나머지는 실제 DB 로 도는 정리 작업 */
    async function reconcile() {
      const signals: SopApprovalSignal[] = [];
      const notified: string[] = [];
      const service = new SopApprovalReconcileService(
        ds,
        {
          notifyCreated: (ids: string[]) => {
            notified.push(...ids);
            return Promise.resolve();
          },
        } as unknown as SopApprovalNotifier,
        {
          send: (signal) => {
            signals.push(signal);
            return Promise.resolve(true);
          },
        },
        {} as Queue,
      );
      await service.reconcile();
      return { signals, notified };
    }

    it('시한이 지난 요청을 만료로 바꾸고 재개 신호를 보낸다', async () => {
      const t = await setUp();
      await t.setExecution('waiting_for_input', false);
      const due = await t.insert('pending', { expires_at: hoursFromNow(-1) });
      const later = await t.insert('pending');
      const { signals } = await reconcile();
      expect((await t.read(due)).status).toBe('expired');
      expect((await t.read(later)).status).toBe('pending');
      expect(signals).toContainEqual({
        approvalRequestId: due,
        executionId: t.scope.executionId,
        nodeExecutionId: t.scope.nodeExecutionId,
      });
      expect(signals.map((s) => s.approvalRequestId)).not.toContain(later);
    });

    it.each(['completed', 'failed', 'cancelled'])(
      '%s 로 끝난 실행의 남은 요청을 닫고 신호를 보내지 않는다',
      async (status) => {
        const t = await setUp();
        const waiting = await t.insert('pending');
        const decided = await t.insert('approved');
        await t.setExecution(status, true);
        const { signals } = await reconcile();
        expect(await t.read(waiting)).toMatchObject({
          status: 'closed',
          close_reason: 'execution_ended',
        });
        expect((await t.read(decided)).result).toBe('not_applied');
        expect(signals.map((s) => s.executionId)).not.toContain(
          t.scope.executionId,
        );
      },
    );

    it('재시도 턴이 도는 실행은 오래 바뀌지 않은 요청만 닫는다', async () => {
      const t = await setUp();
      await t.setExecution('failed', false);
      const recent = await t.insert('pending');
      const stale = await t.insert('pending', {
        updated_at: hoursFromNow(-24 * 30),
      });
      await reconcile();
      expect((await t.read(recent)).status).toBe('pending');
      expect(await t.read(stale)).toMatchObject({
        status: 'closed',
        close_reason: 'execution_ended',
      });
    });

    it('턴이 도는 실행에는 신호를 보내지 않고 기다리는 실행에만 보낸다', async () => {
      const t = await setUp();
      const id = await t.insert('approved');
      const sentIds = async () =>
        (await reconcile()).signals.map((s) => s.approvalRequestId);
      expect(await sentIds()).not.toContain(id);
      await t.setExecution('waiting_for_input', false);
      expect(await sentIds()).toContain(id);
    });

    it('만든 지 2분이 지나도 알리지 않은 요청만 다시 알린다', async () => {
      const t = await setUp();
      const old = { created_at: hoursFromNow(-1) };
      const missed = await t.insert('pending', old);
      const skipped = [
        await t.insert('pending'),
        await t.insert('pending', { ...old, dry_run: true }),
        await t.insert('pending', { ...old, notified_at: new Date() }),
        await t.insert('rejected', old),
      ];
      const { notified } = await reconcile();
      expect(notified).toContain(missed);
      expect(notified.filter((id) => skipped.includes(id))).toEqual([]);
    });
  });
});
