import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import type request from 'supertest';

import { NotificationDto } from '../src/modules/notifications/dto/responses/notification-response.dto';
import { SopApprovalRequestDto } from '../src/modules/sop/approval/dto/responses/sop-approval-request-response.dto';
import type { SopApprovalStatus } from '../src/modules/sop/runner/sop-runner.types';
import {
  assertMatchesContract,
  contractForDto,
} from '../src/shared/testing/response-contract';
import {
  createTeamWorkspace,
  inviteAndAccept,
  registerAndLogin,
} from './helpers/auth';
import { raceUnderHeldLock } from './helpers/concurrency';
import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import {
  hoursFromNow,
  insertSopApprovalRequest,
  SOP_APPROVAL_ACTION,
  type SopApprovalScope,
} from './helpers/sop-approval-rows';
import { createBook } from './helpers/sop-workflow';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';

/**
 * e2e: 고객 요청 승인 API(NERV Task CLE-T-9DF775, 스펙 CLE-SOP-APPROVAL-DATA 「API」 · 「알림」).
 *
 * 목록의 순서와 거르기, 결정의 역할 · 동시 요청 · 409, 절차집 삭제, 정리 작업이 보내는 알림을 본다. 상태 전이의 SQL 은
 * `sop-approval-request-store.e2e-spec.ts` 가 본다.
 *
 * 승인 요청은 SQL 로 넣는다. 체크포인트가 없는 실행이라 결정이 대화에 반영되는지는 보지 않는다. 서버의 정리 작업이 매분
 * 같은 행을 고치므로 결정 뒤의 `result` 도 단언하지 않는다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
/** 정리 작업은 매분 돈다. 다음 차례와 처리 시간을 더해 기다린다. */
const RECONCILE_TIMEOUT_MS = 110_000;
const POLL_INTERVAL_MS = 2_000;

interface Item {
  id: string;
  status: SopApprovalStatus;
  [key: string]: unknown;
}

interface Seeded extends SopApprovalScope {
  workflowName: string;
}

describe('고객 요청 승인 API (e2e)', () => {
  let db: Client;
  /** 요청이 도는 동안 행을 잠그는 연결 */
  let locker: Client;
  let workspaceId: string;
  let admin: WorkspaceApi;
  let editor: WorkspaceApi;
  let otherEditor: WorkspaceApi;
  let viewer: WorkspaceApi;
  let outsider: WorkspaceApi;
  /** 다른 워크스페이스 사용자가 이 워크스페이스를 헤더에 적어 부른다 */
  let trespasser: WorkspaceApi;
  let adminId: string;
  let editorId: string;

  const urlOf = (bookId: string, rest = '') =>
    `/api/procedure-books/${bookId}/approval-requests${rest}`;
  const answerOf = (res: request.Response): string =>
    `${res.status} ${res.body?.error?.code ?? ''}`.trim();
  const decide = (
    scope: { bookId: string },
    id: string,
    body: object = { decision: 'approve' },
    api = editor,
  ) => api.post(urlOf(scope.bookId, `/${id}/decide`), body);

  /**
   * 절차집 하나와 끝나지 않은 실행 하나. 입력을 기다리는 실행으로 두면 정리 작업이 재개 신호를 다시 넣고 체크포인트가 없는
   * 실행이 실패로 끝날 수 있어 `running` 으로 둔다.
   */
  async function seed(): Promise<Seeded> {
    const workflowName = uniqueName('approval-wf');
    const scope: Seeded = {
      workspaceId,
      workflowName,
      bookId: await createBook(editor, 'approval-book'),
      executionId: randomUUID(),
      nodeExecutionId: randomUUID(),
      nodeId: randomUUID(),
    };
    const workflowId = randomUUID();
    await db.query(
      `INSERT INTO workflow (id, workspace_id, name, created_by) VALUES ($1, $2, $3, $4)`,
      [workflowId, workspaceId, workflowName, editorId],
    );
    await db.query(
      `INSERT INTO node (id, workflow_id, type, category, label) VALUES ($1, $2, 'sop_agent', 'ai', 'SOP')`,
      [scope.nodeId, workflowId],
    );
    await db.query(
      `INSERT INTO execution (id, workflow_id, status, started_at)
       VALUES ($1, $2, 'running', now())`,
      [scope.executionId, workflowId],
    );
    await db.query(
      `INSERT INTO node_execution (id, execution_id, node_id, status, started_at)
       VALUES ($1, $2, $3, 'running', now())`,
      [scope.nodeExecutionId, scope.executionId, scope.nodeId],
    );
    return scope;
  }

  const insert = (
    scope: SopApprovalScope,
    status: SopApprovalStatus = 'pending',
    columns: Record<string, unknown> = {},
  ) =>
    insertSopApprovalRequest(db, scope, {
      status,
      decidedBy: editorId,
      columns,
    });

  const storedRow = async (id: string): Promise<Record<string, unknown>> =>
    (
      await db.query<Record<string, unknown>>(
        'SELECT * FROM sop_approval_request WHERE id = $1',
        [id],
      )
    ).rows[0];

  async function list(
    scope: SopApprovalScope,
    query = '',
    api = viewer,
  ): Promise<{ ids: string[]; items: Item[]; totalItems: number }> {
    const res = await api.get(urlOf(scope.bookId, query));
    expect(answerOf(res)).toBe('200');
    const items = res.body.data as Item[];
    return {
      items,
      ids: items.map(({ id }) => id),
      totalItems: res.body.pagination.totalItems as number,
    };
  }

  beforeAll(async () => {
    db = createDbClient();
    locker = createDbClient();
    await Promise.all([db.connect(), locker.connect()]);
    const o = await registerAndLogin(BASE_URL, uniqueEmail('appr-owner'), db);
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      o.accessToken,
      uniqueName('APPROVAL'),
    );
    const member = (role: 'admin' | 'editor' | 'viewer') =>
      inviteAndAccept(
        BASE_URL,
        o.accessToken,
        workspaceId,
        uniqueEmail(`appr-${role}`),
        role,
        db,
        `E2E ${role}`,
      );
    const apiOf = (user: { accessToken: string }, workspace = workspaceId) =>
      createWorkspaceApi(BASE_URL, user.accessToken, workspace);
    const a = await member('admin');
    const e = await member('editor');
    adminId = a.userId;
    editorId = e.userId;
    admin = apiOf(a);
    editor = apiOf(e);
    otherEditor = apiOf(await member('editor'));
    viewer = apiOf(await member('viewer'));
    const x = await registerAndLogin(BASE_URL, uniqueEmail('appr-other'), db);
    outsider = apiOf(
      x,
      await createTeamWorkspace(
        BASE_URL,
        x.accessToken,
        uniqueName('APPROVALOTHER'),
      ),
    );
    trespasser = apiOf(x);
  }, 120_000);

  afterAll(async () => {
    await Promise.all([db?.end(), locker?.end()]);
  });

  describe('목록', () => {
    it('기다리는 요청은 시한이 가까운 순서로, 나머지는 최신 순서로 돌려준다', async () => {
      const scope = await seed();
      const at = (minutes: number) => new Date(Date.now() - minutes * 60_000);
      const applied = { applied_at: new Date() };
      const late = await insert(scope, 'pending', {
        expires_at: hoursFromNow(3),
        created_at: at(1),
      });
      const soon = await insert(scope, 'pending', {
        expires_at: hoursFromNow(1),
        created_at: at(2),
      });
      const middle = await insert(scope, 'pending', {
        expires_at: hoursFromNow(2),
        created_at: at(3),
      });
      const older = await insert(scope, 'approved', {
        ...applied,
        result: 'executed',
        created_at: at(30),
      });
      const newer = await insert(scope, 'approved', {
        ...applied,
        result: 'failed',
        created_at: at(20),
      });
      const closed = await insert(scope, 'closed', {
        close_reason: 'customer_cancelled',
        created_at: at(25),
      });

      const waiting = await list(scope);
      expect(waiting.ids).toEqual([soon, middle, late]);
      expect(waiting.totalItems).toBe(3);
      const contract = await contractForDto(SopApprovalRequestDto);
      waiting.items.forEach((item) => assertMatchesContract(item, contract));

      expect((await list(scope, '?status=approved')).ids).toEqual([
        newer,
        older,
      ]);
      const all = await list(scope, '?status=all');
      expect(all.ids).toEqual([late, soon, middle, newer, closed, older]);
      all.items.forEach((item) => assertMatchesContract(item, contract));

      const second = await list(scope, '?status=all&page=2&limit=4');
      expect(second.ids).toEqual([closed, older]);
      expect(second.totalItems).toBe(6);

      // 알림 링크로 들어온 화면은 상태를 모른 채 요청 하나를 연다
      expect((await list(scope, `?approvalRequestId=${closed}`)).items).toEqual(
        [
          expect.objectContaining({
            id: closed,
            status: 'closed',
            closeReason: 'customer_cancelled',
            action: SOP_APPROVAL_ACTION,
            executionId: scope.executionId,
          }),
        ],
      );
      // 같은 워크스페이스라도 다른 절차집의 요청은 나오지 않는다
      const other = await seed();
      expect((await list(other, `?approvalRequestId=${closed}`)).items).toEqual(
        [],
      );
    });

    it('다른 워크스페이스의 절차집은 404, 틀린 조건은 400 이다', async () => {
      const scope = await seed();
      const get = async (api: WorkspaceApi, query = '') =>
        answerOf(await api.get(urlOf(scope.bookId, query)));
      expect(await get(outsider)).toBe('404 RESOURCE_NOT_FOUND');
      expect(await get(trespasser)).toBe('403 NOT_A_MEMBER');
      expect(await get(viewer, '?status=waiting')).toBe('400 VALIDATION_ERROR');
      expect(await get(viewer, '?approvalRequestId=x')).toBe(
        '400 VALIDATION_ERROR',
      );
    });
  });

  describe('결정', () => {
    it('승인하면 결정한 사람과 메모를 저장하고 그 항목을 돌려준다', async () => {
      const scope = await seed();
      const id = await insert(scope);
      const res = await decide(scope, id, {
        decision: 'approve',
        memo: '입고를 확인함',
      });
      expect(answerOf(res)).toBe('200');
      const item = res.body.data as Item;
      assertMatchesContract(item, await contractForDto(SopApprovalRequestDto));
      expect(item).toMatchObject({
        id,
        status: 'approved',
        decidedBy: { id: editorId, name: 'E2E editor' },
        decidedAt: expect.any(String),
        memo: '입고를 확인함',
        customerMessage: null,
        action: SOP_APPROVAL_ACTION,
      });
      expect(await storedRow(id)).toMatchObject({
        status: 'approved',
        decided_by: editorId,
        memo: '입고를 확인함',
      });

      const again = await decide(scope, id, { decision: 'reject' }, admin);
      expect(answerOf(again)).toBe('409 SOP_APPROVAL_NOT_PENDING');
      expect(again.body.error.details).toEqual({ status: 'approved' });
      expect((await storedRow(id)).decided_by).toBe(editorId);
    });

    it('거절에 붙인 고객 안내는 적은 그대로 저장한다', async () => {
      const scope = await seed();
      const id = await insert(scope);
      const customerMessage =
        '  이미 배송이 시작됐어요.\n<b>1:1 문의</b>로 알려 주세요. ';
      const res = await decide(scope, id, {
        decision: 'reject',
        customerMessage,
      });
      expect(answerOf(res)).toBe('200');
      expect(res.body.data).toMatchObject({
        status: 'rejected',
        customerMessage,
        memo: null,
      });
      expect((await storedRow(id)).customer_message).toBe(customerMessage);
    });

    it('틀린 요청 값은 400 이고 요청은 그대로 기다린다', async () => {
      const scope = await seed();
      const id = await insert(scope);
      const bodies = [
        {},
        { decision: 'cancel' },
        { decision: 'approve', customerMessage: '승인했어요.' },
        { decision: 'reject', customerMessage: '가'.repeat(501) },
        { decision: 'approve', memo: '가'.repeat(501) },
      ];
      for (const body of bodies) {
        expect(answerOf(await decide(scope, id, body))).toBe(
          '400 VALIDATION_ERROR',
        );
      }
      expect((await storedRow(id)).status).toBe('pending');
    });

    it('요청에 저장된 역할로 권한을 본다. 다른 워크스페이스와 절차집의 요청은 404 다', async () => {
      const scope = await seed();
      const otherBook = await seed();
      const forEditor = await insert(scope);
      const forAdmin = await insert(scope, 'pending', {
        approver_role: 'admin',
      });
      const approve = { decision: 'approve' };
      const answer = async (id: string, api: WorkspaceApi, target = scope) =>
        answerOf(await decide(target, id, approve, api));

      expect(await answer(forEditor, viewer)).toBe('403 EDITOR_REQUIRED');
      expect(await answer(forAdmin, viewer)).toBe('403 EDITOR_REQUIRED');
      expect(await answer(forAdmin, editor)).toBe('403 ADMIN_REQUIRED');
      expect(await answer(forEditor, trespasser)).toBe('403 NOT_A_MEMBER');
      expect(await answer(forEditor, outsider)).toBe('404 RESOURCE_NOT_FOUND');
      expect(await answer(forEditor, editor, otherBook)).toBe(
        '404 RESOURCE_NOT_FOUND',
      );
      expect(await answer(randomUUID(), editor)).toBe('404 RESOURCE_NOT_FOUND');
      for (const id of [forEditor, forAdmin]) {
        expect((await storedRow(id)).status).toBe('pending');
      }
      expect(await answer(forAdmin, admin)).toBe('200');
      expect((await storedRow(forAdmin)).decided_by).toBe(adminId);
    });

    it('시한이 지났거나 실행이 끝났거나 닫힌 요청은 409 다', async () => {
      const scope = await seed();
      const ended = await seed();
      const overdue = await insert(scope, 'pending', {
        expires_at: hoursFromNow(-0.01),
      });
      const orphan = await insert(ended);
      await db.query(
        `UPDATE execution SET status = 'cancelled', finished_at = now() WHERE id = $1`,
        [ended.executionId],
      );
      const closed = await insert(scope, 'closed', {
        close_reason: 'customer_cancelled',
      });
      // 그 사이 정리 작업이 돌았으면 저장된 상태가 바뀌어 있다
      const cases: [SopApprovalScope, string, SopApprovalStatus[]][] = [
        [scope, overdue, ['pending', 'expired']],
        [ended, orphan, ['pending', 'closed']],
        [scope, closed, ['closed']],
      ];
      for (const [target, id, statuses] of cases) {
        const res = await decide(target, id);
        expect(answerOf(res)).toBe('409 SOP_APPROVAL_NOT_PENDING');
        expect(statuses).toContain(res.body.error.details.status);
        expect((await storedRow(id)).decided_by).toBeNull();
      }
    });

    it('두 사람이 함께 결정하면 먼저 저장된 결정만 남는다', async () => {
      const scope = await seed();
      const id = await insert(scope);
      const results = await raceUnderHeldLock(
        locker,
        {
          sql: 'SELECT id FROM sop_approval_request WHERE id = $1 FOR UPDATE',
          params: [id],
        },
        [
          async () => decide(scope, id, { decision: 'approve' }, editor),
          async () => decide(scope, id, { decision: 'reject' }, otherEditor),
        ],
      );
      expect(results.map(answerOf).sort()).toEqual([
        '200',
        '409 SOP_APPROVAL_NOT_PENDING',
      ]);
      const saved = results.find((res) => res.status === 200)!.body
        .data as Item & { decidedBy: { id: string } };
      const refused = results.find((res) => res.status === 409)!;
      expect(refused.body.error.details).toEqual({ status: saved.status });
      expect(await storedRow(id)).toMatchObject({
        status: saved.status,
        decided_by: saved.decidedBy.id,
      });
    });
  });

  it('남은 요청이 있는 절차집은 지우지 못하고 모두 끝나면 요청과 함께 지워진다', async () => {
    const scope = await seed();
    const waiting = await insert(scope);
    // 결정했지만 아직 대화에 반영하지 않았다
    const undelivered = await insert(scope, 'rejected');
    const remove = () => editor.delete(`/api/procedure-books/${scope.bookId}`);
    const useBook = (config: object) =>
      db.query('UPDATE node SET config = $2::jsonb WHERE id = $1', [
        scope.nodeId,
        JSON.stringify(config),
      ]);

    // 사용처를 먼저 본다. 사용처를 뺀 뒤에야 남은 요청 때문에 막힌다
    await useBook({ procedureBookId: scope.bookId });
    expect(answerOf(await remove())).toBe('409 PROCEDURE_BOOK_IN_USE');
    await useBook({});
    const blocked = await remove();
    expect(answerOf(blocked)).toBe('409 PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN');
    expect(blocked.body.error.details).toEqual({ openApprovalRequests: 2 });

    await db.query(
      `UPDATE sop_approval_request SET applied_at = now() WHERE id = $1`,
      [undelivered],
    );
    await db.query(
      `UPDATE sop_approval_request SET status = 'closed', close_reason = 'customer_cancelled' WHERE id = $1`,
      [waiting],
    );
    expect(answerOf(await remove())).toBe('204');
    const { rows } = await db.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM sop_approval_request WHERE execution_id = $1',
      [scope.executionId],
    );
    expect(rows[0].n).toBe(0);
  });

  it('턴이 보내지 못한 알림을 정리 작업이 결정할 수 있는 멤버에게만 보낸다', async () => {
    const scope = await seed();
    const old = { created_at: new Date(Date.now() - 5 * 60_000) };
    const forEditor = await insert(scope, 'pending', old);
    const forAdmin = await insert(scope, 'pending', {
      ...old,
      approver_role: 'admin',
    });
    const until = Date.now() + RECONCILE_TIMEOUT_MS;
    for (;;) {
      const rows = await Promise.all([forEditor, forAdmin].map(storedRow));
      if (rows.every((row) => row.notified_at !== null)) break;
      if (Date.now() > until) throw new Error('정리 작업이 알리지 않았다');
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }

    const received = async (api: WorkspaceApi) => {
      const res = await api.get('/api/notifications?limit=50');
      expect(answerOf(res)).toBe('200');
      return (res.body.data as Record<string, unknown>[]).filter(
        (n) => n.resourceId === scope.bookId,
      );
    };
    const idsOf = (rows: Record<string, unknown>[]) =>
      rows.map((n) => n.approvalRequestId).sort();
    expect(idsOf(await received(admin))).toEqual([forEditor, forAdmin].sort());
    expect(await received(viewer)).toEqual([]);

    const own = await received(editor);
    expect(idsOf(own)).toEqual([forEditor]);
    assertMatchesContract(own[0], await contractForDto(NotificationDto));
    expect(own[0]).toMatchObject({
      type: 'sop_approval_requested',
      resourceType: 'procedure_book',
      channel: 'in_app',
      message: expect.stringContaining(SOP_APPROVAL_ACTION.procedureLabel),
    });
    expect(own[0].message).toContain(scope.workflowName);
    // 고객이 확정한 값은 알림에 싣지 않는다
    expect(JSON.stringify(own[0])).not.toContain(
      SOP_APPROVAL_ACTION.params[0].value,
    );
  }, 120_000);
});
