import { getMetadataArgsStorage } from 'typeorm';
import type { SopApprovalRequested } from '../runner/sop-runner.types';
import { actionKeyString } from '../tool/sop-tool-keys';
import { SopApprovalRequest } from './sop-approval-request.entity';
import {
  closePendingSopApproval,
  closeSopApprovalsForExecutionEnd,
  closeSopApprovalsForNodeEnd,
  closeStaleSopApprovals,
  countOpenSopApprovalRequests,
  decideSopApproval,
  expireDueSopApprovals,
  markSopApprovalActionStarted,
  markSopApprovalNotified,
  readSopApprovalRecord,
  readSopApprovalSignal,
  reopenSopApprovalsForRetry,
  saveSopApprovalTurn,
  SOP_APPROVAL_REWRITTEN_COLUMNS,
  sopApprovalHoldsExecution,
  sopApprovalTookWait,
  type SopApprovalDb,
  type SopApprovalTurnWrite,
} from './sop-approval-request.store';

/*
 * SQL 이 실제 DB 에서 맞게 도는지는 `test/sop-approval-request-store.e2e-spec.ts` 가 본다. 여기서는 부르는 순서, 넘기는
 * 값, 돌려주는 값만 본다.
 */

const EXECUTION = '11111111-1111-4111-8111-111111111111';
const NODE_EXECUTION = '22222222-2222-4222-8222-222222222222';
const NODE = '33333333-3333-4333-8333-333333333333';
const WORKSPACE = '44444444-4444-4444-8444-444444444444';
const BOOK = '55555555-5555-4555-8555-555555555555';
const REQUEST = '66666666-6666-4666-8666-666666666666';
const OTHER_REQUEST = '77777777-7777-4777-8777-777777777777';

/** 문장마다 정한 응답을 돌려주고 부른 순서를 남긴다. UPDATE 의 기본 응답은 드라이버처럼 `[행, 수]` 다. */
function fakeDb(
  replies: { match: RegExp; reply: unknown }[] = [],
): SopApprovalDb & { calls: { sql: string; params: unknown[] }[] } {
  const calls: { sql: string; params: unknown[] }[] = [];
  const query = (sql: string, params: unknown[] = []): Promise<unknown> => {
    calls.push({ sql, params });
    const found = replies.find(({ match }) => match.test(sql));
    if (found) return Promise.resolve(found.reply);
    return Promise.resolve(/^\s*UPDATE/.test(sql) ? [[], 0] : []);
  };
  return { query: query as SopApprovalDb['query'], calls };
}

const kindOf = (sql: string): string => {
  if (/^\s*INSERT/.test(sql)) return 'insert';
  if (/^\s*SELECT/.test(sql)) return 'select';
  if (/SET applied_at/.test(sql)) return 'settle';
  if (/SET status = 'closed'/.test(sql)) return 'close-pending';
  if (/SET result = 'not_applied'/.test(sql)) return 'close-not-applied';
  if (/SET result = CASE/.test(sql)) return 'close-started';
  if (/SET status = 'pending'/.test(sql)) return 'reopen-pending';
  if (/SET result = NULL/.test(sql)) return 'reopen-decided';
  if (/SET node_execution_id/.test(sql)) return 'align';
  return 'other';
};

const requested = (
  overrides: Partial<SopApprovalRequested> = {},
): SopApprovalRequested => ({
  approvalRequestId: REQUEST,
  caseId: 'c1',
  actionId: 'a1',
  bookId: BOOK,
  bookVersion: 3,
  action: {
    procedureId: 'cancel',
    procedureLabel: '주문 취소',
    toolContractId: 'cancelOrder',
    toolLabel: '주문을 취소한다',
    effect: 'update',
    api: null,
    params: [],
    checks: [],
  },
  approverRole: 'editor',
  timeoutHours: 24,
  ...overrides,
});

const write = (
  overrides: Partial<SopApprovalTurnWrite> = {},
): SopApprovalTurnWrite => ({
  executionId: EXECUTION,
  nodeExecutionId: NODE_EXECUTION,
  nodeId: NODE,
  workspaceId: WORKSPACE,
  dryRun: false,
  requested: [],
  settled: [],
  nodeEnded: false,
  ...overrides,
});

describe('saveSopApprovalTurn', () => {
  it('결정 반영, 새 요청, 노드 실행 맞추기 순서로 저장한다', async () => {
    const db = fakeDb([{ match: /^\s*INSERT/, reply: [{ id: REQUEST }] }]);

    const { createdIds } = await saveSopApprovalTurn(
      db,
      write({
        requested: [requested()],
        settled: [{ approvalRequestId: OTHER_REQUEST, result: 'executed' }],
      }),
    );

    expect(db.calls.map(({ sql }) => kindOf(sql))).toEqual([
      'settle',
      'insert',
      'align',
    ]);
    expect(db.calls[0].params).toEqual([OTHER_REQUEST, EXECUTION, 'executed']);
    expect(db.calls[2].params).toEqual([EXECUTION, NODE, NODE_EXECUTION]);
    expect(createdIds).toEqual([REQUEST]);
  });

  it('이름 · 표시 이름 · 값의 모양이 자격 증명인 입력을 가려 저장한다', async () => {
    const db = fakeDb([{ match: /^\s*INSERT/, reply: [{ id: REQUEST }] }]);
    const request = requested();
    const param = (name: string, label: string, value = 'hunter2') => ({
      name,
      label,
      value,
      source: 'user' as const,
      internal: false,
    });
    request.action.params = [
      param('reason', '취소 사유'),
      param('user_password', '확인 값'),
      param('pw', '주문 비밀번호'),
      param('memo', '메모', 'Bearer abcdefghijk'),
    ];

    await saveSopApprovalTurn(db, write({ requested: [request] }));

    const stored = JSON.parse(db.calls[0].params[9] as string) as {
      params: unknown[];
    };
    expect(stored.params).toEqual([
      param('reason', '취소 사유'),
      { ...param('user_password', '확인 값'), value: '***' },
      { ...param('pw', '주문 비밀번호'), value: '***' },
      param('memo', '메모', '***'),
    ]);
    // 이 턴이 들고 있는 값은 바꾸지 않는다.
    expect(request.action.params[2].value).toBe('hunter2');
  });

  it('같은 요청이 이미 있으면 알림을 보낼 ID 에 넣지 않는다', async () => {
    const db = fakeDb([{ match: /^\s*INSERT/, reply: [] }]);

    const { createdIds } = await saveSopApprovalTurn(
      db,
      write({ requested: [requested()] }),
    );

    expect(createdIds).toEqual([]);
  });

  it('시험 실행의 요청은 저장하고 알림을 보낼 ID 에서 뺀다', async () => {
    const db = fakeDb([{ match: /^\s*INSERT/, reply: [{ id: REQUEST }] }]);

    const { createdIds } = await saveSopApprovalTurn(
      db,
      write({ dryRun: true, requested: [requested()] }),
    );

    const insert = db.calls.find(({ sql }) => kindOf(sql) === 'insert');
    expect(insert?.params).toContain(true);
    expect(createdIds).toEqual([]);
  });

  it('노드가 끝나는 턴이면 남은 요청을 session_ended 로 닫고 알림을 보내지 않는다', async () => {
    const db = fakeDb([{ match: /^\s*INSERT/, reply: [{ id: REQUEST }] }]);

    const { createdIds } = await saveSopApprovalTurn(
      db,
      write({ nodeEnded: true, requested: [requested()] }),
    );

    const closing = db.calls.filter(({ sql }) =>
      kindOf(sql).startsWith('close-'),
    );
    expect(closing.map(({ sql }) => kindOf(sql))).toEqual([
      'close-pending',
      'close-not-applied',
    ]);
    expect(closing[0].params).toEqual([EXECUTION, NODE, 'session_ended']);
    expect(createdIds).toEqual([]);
  });

  it('닫힌 행을 다시 쓸 때 id 를 뺀 모든 컬럼을 새로 쓴다', () => {
    const columns = getMetadataArgsStorage()
      .columns.filter(({ target }) => target === SopApprovalRequest)
      .map(({ options, propertyName }) => options.name ?? propertyName)
      .filter((name) => name !== 'id');

    expect([...SOP_APPROVAL_REWRITTEN_COLUMNS].sort()).toEqual(columns.sort());
  });
});

describe('남은 요청 닫기', () => {
  it('pending 을 먼저 닫고 결정된 요청을 나중에 처리한다', async () => {
    const db = fakeDb([
      { match: /SET status = 'closed'/, reply: [[{ id: REQUEST }], 1] },
      {
        match: /SET result = 'not_applied'/,
        reply: [[{ id: OTHER_REQUEST }], 1],
      },
    ]);

    await expect(closeSopApprovalsForExecutionEnd(db, EXECUTION)).resolves.toBe(
      2,
    );

    expect(db.calls.map(({ sql }) => kindOf(sql))).toEqual([
      'close-pending',
      'close-not-applied',
      'select',
    ]);
    expect(db.calls[0].params).toEqual([EXECUTION, 'execution_ended']);
  });

  it('실행을 시작한 요청은 실행 키로 호출 기록을 찾아 결과를 정한다', async () => {
    const db = fakeDb([
      {
        match: /FOR UPDATE/,
        reply: [
          {
            id: REQUEST,
            executionId: EXECUTION,
            nodeId: NODE,
            caseId: 'c1',
            actionId: 'a1',
          },
        ],
      },
    ]);

    await expect(closeSopApprovalsForExecutionEnd(db, EXECUTION)).resolves.toBe(
      1,
    );

    const last = db.calls.at(-1);
    expect(kindOf(last?.sql ?? '')).toBe('close-started');
    expect(last?.params).toEqual([
      [REQUEST],
      [
        actionKeyString({
          executionId: EXECUTION,
          nodeId: NODE,
          caseId: 'c1',
          pendingActionId: 'a1',
        }),
      ],
    ]);
  });

  it('노드를 처음부터 다시 실행할 때는 그 노드의 요청만 닫는다', async () => {
    const db = fakeDb();

    await closeSopApprovalsForExecutionEnd(db, EXECUTION, NODE);

    expect(db.calls[0].params).toEqual([EXECUTION, NODE, 'execution_ended']);
  });

  it('노드가 끝나면 남은 요청을 지금 노드 실행에 맞춘 뒤 닫는다', async () => {
    const db = fakeDb([
      { match: /FROM node_execution/, reply: [{ nodeId: NODE }] },
    ]);

    await closeSopApprovalsForNodeEnd(db, {
      executionId: EXECUTION,
      nodeExecutionId: NODE_EXECUTION,
    });

    expect(db.calls.map(({ sql }) => kindOf(sql))).toEqual([
      'select',
      'align',
      'close-pending',
      'close-not-applied',
      'select',
    ]);
    expect(db.calls[1].params).toEqual([EXECUTION, NODE, NODE_EXECUTION]);
    expect(db.calls[2].params).toEqual([EXECUTION, NODE, 'session_ended']);
  });

  it('노드 실행이 없으면 아무것도 바꾸지 않는다', async () => {
    const db = fakeDb();

    await expect(
      closeSopApprovalsForNodeEnd(db, {
        executionId: EXECUTION,
        nodeExecutionId: NODE_EXECUTION,
      }),
    ).resolves.toBe(0);

    expect(db.calls).toHaveLength(1);
  });

  it('오래 바뀌지 않은 요청만 닫을 때 모든 문장에 같은 조건을 건다', async () => {
    const db = fakeDb();

    await closeStaleSopApprovals(db, {
      executionId: EXECUTION,
      staleSeconds: 3600,
    });

    expect(db.calls).toHaveLength(3);
    for (const { sql, params } of db.calls) {
      expect(sql).toContain('ar.updated_at < now()');
      expect(params.slice(0, 2)).toEqual([EXECUTION, 3600]);
    }
  });
});

describe('reopenSopApprovalsForRetry', () => {
  it('노드가 끝나면서 닫은 요청만 열고 연 수를 돌려준다', async () => {
    const db = fakeDb([
      { match: /SET status = 'pending'/, reply: [[{ id: REQUEST }], 1] },
      { match: /SET result = NULL/, reply: [[{ id: OTHER_REQUEST }], 1] },
    ]);

    await expect(
      reopenSopApprovalsForRetry(db, {
        fromNodeExecutionId: NODE_EXECUTION,
        toNodeExecutionId: NODE,
      }),
    ).resolves.toBe(2);

    expect(db.calls.map(({ sql }) => kindOf(sql))).toEqual([
      'reopen-pending',
      'reopen-decided',
      'align',
    ]);
    expect(db.calls[0].sql).toContain(
      `close_reason IN ('session_ended', 'execution_ended')`,
    );
    for (const { params } of db.calls) {
      expect(params).toEqual([NODE_EXECUTION, NODE]);
    }
  });
});

describe('트랜잭션 밖에서 바꾸기', () => {
  const target = { id: REQUEST, executionId: EXECUTION };
  const updated = (...rows: unknown[]) =>
    fakeDb([{ match: /^\s*UPDATE/, reply: [rows, rows.length] }]);

  it('이 실행의 요청을 읽고 없으면 null 이다', async () => {
    const row = { approvalRequestId: REQUEST, status: 'pending' };
    const db = fakeDb([{ match: /^\s*SELECT/, reply: [row] }]);

    await expect(readSopApprovalRecord(db, target)).resolves.toBe(row);
    expect(db.calls.map(({ params }) => params)).toEqual([
      [REQUEST, EXECUTION],
    ]);
    await expect(readSopApprovalRecord(fakeDb(), target)).resolves.toBeNull();
  });

  it('pending 을 닫으면 바꾼 행을 돌려준다', async () => {
    const row = { approvalRequestId: REQUEST, status: 'closed' };
    const db = updated(row);

    await expect(
      closePendingSopApproval(db, { ...target, reason: 'version_changed' }),
    ).resolves.toBe(row);
    expect(db.calls.map(({ params }) => params)).toEqual([
      [REQUEST, EXECUTION, 'version_changed'],
    ]);
  });

  it('닫지 못했으면 다시 읽지 않고 null 을 돌려준다', async () => {
    const db = updated();

    await expect(
      closePendingSopApproval(db, { ...target, reason: 'customer_cancelled' }),
    ).resolves.toBeNull();
    expect(db.calls).toHaveLength(1);
  });

  it('실행 시작을 저장했는지 돌려준다', async () => {
    const db = updated({ id: REQUEST });

    await expect(markSopApprovalActionStarted(db, target)).resolves.toBe(true);
    expect(db.calls.map(({ params }) => params)).toEqual([
      [REQUEST, EXECUTION],
    ]);
    await expect(markSopApprovalActionStarted(updated(), target)).resolves.toBe(
      false,
    );
  });

  it('한 번에 만료로 바꿀 수를 넘기고 바꾼 수를 돌려준다', async () => {
    const db = updated({ id: REQUEST }, { id: OTHER_REQUEST });

    await expect(expireDueSopApprovals(db, 500)).resolves.toBe(2);
    expect(db.calls.map(({ params }) => params)).toEqual([[500]]);
  });

  it('결정을 저장하고 신호를 보낼 실행과 노드 실행을 돌려준다', async () => {
    const decision = {
      id: REQUEST,
      bookId: BOOK,
      workspaceId: WORKSPACE,
      approverRole: 'editor',
      status: 'rejected',
      decidedBy: '88888888-8888-4888-8888-888888888888',
      memo: '재고 없음',
      customerMessage: '지금은 어려워요.',
    } as const;
    const saved = { executionId: EXECUTION, nodeExecutionId: NODE_EXECUTION };
    const db = updated(saved);

    await expect(decideSopApproval(db, decision)).resolves.toBe(saved);
    expect(db.calls.map(({ params }) => params)).toEqual([
      [
        REQUEST,
        BOOK,
        WORKSPACE,
        'editor',
        'rejected',
        decision.decidedBy,
        '재고 없음',
        '지금은 어려워요.',
      ],
    ]);
    await expect(decideSopApproval(updated(), decision)).resolves.toBeNull();
  });

  it('알림을 보낸 요청에 시각을 적는다', async () => {
    const db = fakeDb();

    await expect(markSopApprovalNotified(db, REQUEST)).resolves.toBeUndefined();
    expect(db.calls.map(({ params }) => params)).toEqual([[REQUEST]]);
  });
});

describe('읽기', () => {
  it('재개 신호의 행이 없으면 null 이다', async () => {
    await expect(readSopApprovalSignal(fakeDb(), REQUEST)).resolves.toBeNull();
  });

  it('유예를 조건에 넘기고 DB 의 판정을 그대로 돌려준다', async () => {
    const db = fakeDb([{ match: /AS held/, reply: [{ held: true }] }]);

    await expect(
      sopApprovalHoldsExecution(db, EXECUTION, 600_000),
    ).resolves.toBe(true);
    expect(db.calls[0].params).toEqual([EXECUTION, 600_000]);

    const free = fakeDb([{ match: /AS held/, reply: [{ held: false }] }]);
    await expect(
      sopApprovalHoldsExecution(free, EXECUTION, 600_000),
    ).resolves.toBe(false);
  });

  it('결정 턴이 대기를 썼는지 노드 실행과 기준 시각으로 묻는다', async () => {
    const since = new Date('2026-12-27T00:00:00.000Z');
    const db = fakeDb([{ match: /AS took/, reply: [{ took: true }] }]);

    await expect(sopApprovalTookWait(db, NODE_EXECUTION, since)).resolves.toBe(
      true,
    );
    expect(db.calls[0].params).toEqual([NODE_EXECUTION, since]);

    const other = fakeDb([{ match: /AS took/, reply: [{ took: false }] }]);
    await expect(
      sopApprovalTookWait(other, NODE_EXECUTION, since),
    ).resolves.toBe(false);
  });

  it('절차집에 남은 요청의 수를 워크스페이스와 함께 센다', async () => {
    const db = fakeDb([{ match: /count/, reply: [{ count: 2 }] }]);

    await expect(
      countOpenSopApprovalRequests(db, {
        bookId: BOOK,
        workspaceId: WORKSPACE,
      }),
    ).resolves.toBe(2);
    expect(db.calls[0].params).toEqual([BOOK, WORKSPACE]);
  });
});
