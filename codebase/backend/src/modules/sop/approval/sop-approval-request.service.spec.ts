import { Logger } from '@nestjs/common';
import type { DataSource, Repository } from 'typeorm';
import type { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import type { SopApprovalSignalPort } from './sop-approval-signal.port';
import { SopApprovalRequestService } from './sop-approval-request.service';

const WORKSPACE = '22222222-2222-4222-8222-222222222222';
const BOOK = '33333333-3333-4333-8333-333333333333';
const REQUEST = '66666666-6666-4666-8666-666666666666';
const USER = '88888888-8888-4888-8888-888888888888';

const itemRow = (overrides: Record<string, unknown> = {}) => ({
  id: REQUEST,
  status: 'pending',
  decidedById: null,
  decidedByName: null,
  action: { procedureId: 'cancel', params: [], checks: [] },
  ...overrides,
});

type Reply = unknown;

function setup(options: { book?: boolean; replies?: Reply[] } = {}) {
  const query = jest.fn((_sql: string, _params: unknown[]) =>
    Promise.resolve<unknown>([]),
  );
  for (const reply of options.replies ?? []) {
    query.mockResolvedValueOnce(reply);
  }
  const findOne = jest.fn(() =>
    Promise.resolve(options.book === false ? null : { id: BOOK }),
  );
  const send = jest.fn((_signal: unknown) => Promise.resolve(true));
  const service = new SopApprovalRequestService(
    { manager: { query } } as unknown as DataSource,
    { findOne } as unknown as Repository<ProcedureBook>,
    { send } as unknown as SopApprovalSignalPort,
  );
  return { service, query, send };
}

const target = { workspaceId: WORKSPACE, bookId: BOOK };
const decide = (
  t: ReturnType<typeof setup>,
  dto: Parameters<SopApprovalRequestService['decide']>[2],
  role: string | null = 'editor',
) =>
  t.service.decide(
    { ...target, approvalRequestId: REQUEST },
    { userId: USER, role },
    dto,
  );

describe('SopApprovalRequestService.list', () => {
  it('기본은 pending 이고 시한이 가까운 순서다', async () => {
    const t = setup({ replies: [[{ count: 21 }], [itemRow()]] });

    const page = await t.service.list(target, {});

    expect(page.pagination).toEqual({
      page: 1,
      limit: 20,
      totalItems: 21,
      totalPages: 2,
    });
    const [sql, params] = t.query.mock.calls[1];
    expect(params).toEqual([BOOK, WORKSPACE, 'pending', 20, 0]);
    expect(sql).toMatch(/ORDER BY ar\.expires_at, ar\.id/);
  });

  it('all 은 상태로 거르지 않고 최신 순서다', async () => {
    const t = setup({ replies: [[{ count: 0 }], []] });

    await t.service.list(target, { status: 'all', page: 3, limit: 10 });

    const [sql, params] = t.query.mock.calls[1];
    expect(params).toEqual([BOOK, WORKSPACE, 10, 20]);
    expect(sql).toMatch(/ORDER BY ar\.created_at DESC, ar\.id DESC/);
  });

  it('approvalRequestId 를 주면 상태를 보지 않는다', async () => {
    const t = setup({ replies: [[{ count: 1 }], [itemRow()]] });

    await t.service.list(target, {
      status: 'closed',
      approvalRequestId: REQUEST,
    });

    expect(t.query.mock.calls[0][1]).toEqual([BOOK, WORKSPACE, REQUEST]);
  });

  it('결정한 사람은 ID 와 이름만 싣고 없으면 null 이다', async () => {
    const t = setup({
      replies: [
        [{ count: 2 }],
        [itemRow(), itemRow({ decidedById: USER, decidedByName: '김담당' })],
      ],
    });

    const { data } = await t.service.list(target, { status: 'all' });

    expect(data[0].decidedBy).toBeNull();
    expect(data[1].decidedBy).toEqual({ id: USER, name: '김담당' });
    expect(data[1]).not.toHaveProperty('decidedById');
  });

  it('가리지 않고 저장한 옛 사본도 응답에서 가린다', async () => {
    const param = { name: 'pw', label: '비밀번호', source: 'user' };
    const action = {
      procedureId: 'cancel',
      params: [
        { ...param, value: 'hunter2' },
        { ...param, name: 'reason', label: '취소 사유', value: '단순 변심' },
      ],
      checks: [],
    };
    const t = setup({ replies: [[{ count: 1 }], [itemRow({ action })]] });

    const { data } = await t.service.list(target, {});

    expect(data[0].action.params.map(({ value }) => value)).toEqual([
      '***',
      '단순 변심',
    ]);
  });

  it('워크스페이스에 없는 절차집은 404 다', async () => {
    const t = setup({ book: false });
    await expect(t.service.list(target, {})).rejects.toMatchObject({
      response: { code: 'RESOURCE_NOT_FOUND' },
    });
    expect(t.query).not.toHaveBeenCalled();
  });
});

describe('SopApprovalRequestService.decide', () => {
  const stored = (overrides: Record<string, unknown> = {}) => [
    { approverRole: 'editor', status: 'pending', ...overrides },
  ];
  const updated = [
    [{ executionId: 'exec-1', nodeExecutionId: 'node-exec-1' }],
    1,
  ];

  it('승인을 저장하고 저장한 항목을 돌려준 뒤 재개 신호를 보낸다', async () => {
    const t = setup({
      replies: [stored(), updated, [itemRow({ status: 'approved' })]],
    });

    const item = await decide(t, { decision: 'approve', memo: '확인함' });

    expect(item.status).toBe('approved');
    expect(t.query.mock.calls[1][1]).toEqual([
      REQUEST,
      BOOK,
      WORKSPACE,
      'editor',
      'approved',
      USER,
      '확인함',
      null,
    ]);
    expect(t.send).toHaveBeenCalledWith({
      approvalRequestId: REQUEST,
      executionId: 'exec-1',
      nodeExecutionId: 'node-exec-1',
    });
  });

  it('고객 안내는 적은 그대로 저장하고 공백뿐인 글은 비운다', async () => {
    const t = setup({ replies: [stored(), updated, [itemRow()]] });

    await decide(t, {
      decision: 'reject',
      memo: '  \n',
      customerMessage: '  이미 배송 중이에요.\n',
    });

    expect(t.query.mock.calls[1][1].slice(4)).toEqual([
      'rejected',
      USER,
      null,
      '  이미 배송 중이에요.\n',
    ]);
  });

  it('승인에 고객 안내를 붙이면 400 이고 아무것도 읽지 않는다', async () => {
    const t = setup();
    await expect(
      decide(t, { decision: 'approve', customerMessage: '안내' }),
    ).rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });
    expect(t.query).not.toHaveBeenCalled();
  });

  it('없는 요청은 404 다', async () => {
    const t = setup({ replies: [[]] });
    await expect(decide(t, { decision: 'approve' })).rejects.toMatchObject({
      response: { code: 'RESOURCE_NOT_FOUND' },
    });
    expect(t.query.mock.calls[0][1]).toEqual([REQUEST, BOOK, WORKSPACE]);
  });

  it.each(['pending', 'approved'])(
    '관리자만 결정하는 요청을 편집자가 결정하면 %s 여도 403 이다',
    async (status) => {
      const t = setup({
        replies: [stored({ approverRole: 'admin', status })],
      });
      await expect(decide(t, { decision: 'approve' })).rejects.toMatchObject({
        response: { code: 'ADMIN_REQUIRED' },
      });
      expect(t.query).toHaveBeenCalledTimes(1);
      expect(t.send).not.toHaveBeenCalled();
    },
  );

  it.each(['admin', 'owner'])(
    '%s 는 관리자만 결정하는 요청을 결정한다',
    async (role) => {
      const t = setup({
        replies: [
          stored({ approverRole: 'admin' }),
          updated,
          [itemRow({ status: 'rejected' })],
        ],
      });
      await expect(
        decide(t, { decision: 'reject' }, role),
      ).resolves.toMatchObject({ status: 'rejected' });
    },
  );

  it('저장하지 못하면 409 에 지금 저장된 상태를 싣고 신호를 보내지 않는다', async () => {
    const t = setup({
      replies: [stored(), [[], 0], stored({ status: 'rejected' })],
    });
    await expect(decide(t, { decision: 'approve' })).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'SOP_APPROVAL_NOT_PENDING',
        details: { status: 'rejected' },
      },
    });
    expect(t.send).not.toHaveBeenCalled();
  });

  it('재개 신호를 넣지 못해도 저장한 결정을 돌려준다', async () => {
    const logged = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const t = setup({
      replies: [stored(), updated, [itemRow({ status: 'approved' })]],
    });
    t.send.mockRejectedValueOnce(new Error('redis down'));

    await expect(decide(t, { decision: 'approve' })).resolves.toMatchObject({
      status: 'approved',
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  it('큐가 답하지 않아도 응답은 기다리지 않는다', async () => {
    const t = setup({
      replies: [stored(), updated, [itemRow({ status: 'approved' })]],
    });
    t.send.mockReturnValueOnce(new Promise<boolean>(() => undefined));

    await expect(decide(t, { decision: 'approve' })).resolves.toMatchObject({
      status: 'approved',
    });
  });
});
