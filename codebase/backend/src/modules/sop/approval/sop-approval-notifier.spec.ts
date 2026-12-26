import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { NotificationsService } from '../../notifications/notifications.service';
import type { WorkspacesService } from '../../workspaces/workspaces.service';
import { SopApprovalNotifier } from './sop-approval-notifier';

const REQUEST = '66666666-6666-4666-8666-666666666666';
const OTHER = '77777777-7777-4777-8777-777777777777';

const row = (overrides: Record<string, unknown> = {}) => ({
  id: REQUEST,
  workspaceId: 'ws-1',
  procedureBookId: 'book-1',
  approverRole: 'admin',
  procedureLabel: '주문 취소',
  workflowName: '고객 상담',
  ...overrides,
});

function setup(rows: unknown[]) {
  const steps: string[] = [];
  const query = jest.fn((sql: string, _params: unknown[]) => {
    if (/^\s*SELECT/.test(sql)) return Promise.resolve(rows);
    steps.push('mark');
    return Promise.resolve([[], 1]);
  });
  const createMany = jest.fn((_entries: unknown[]) => {
    steps.push('send');
    return Promise.resolve();
  });
  const resolveNotificationChannels = jest.fn(() =>
    Promise.resolve(
      new Map([
        ['u-1', 'in_app'],
        ['u-2', 'both'],
      ]),
    ),
  );
  const findUserIdsWithRoleAtLeast = jest.fn(() =>
    Promise.resolve(['u-1', 'u-2']),
  );
  const notifier = new SopApprovalNotifier(
    { manager: { query } } as unknown as DataSource,
    {
      createMany,
      resolveNotificationChannels,
    } as unknown as NotificationsService,
    { findUserIdsWithRoleAtLeast } as unknown as WorkspacesService,
  );
  return { notifier, steps, query, createMany, findUserIdsWithRoleAtLeast };
}

describe('SopApprovalNotifier', () => {
  let logged: jest.SpyInstance;

  beforeEach(() => {
    logged = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    logged.mockRestore();
  });

  it('결정할 수 있는 멤버에게 절차 이름과 워크플로우 이름만 보낸 뒤 보낸 시각을 적는다', async () => {
    const t = setup([row()]);

    await t.notifier.notifyCreated([REQUEST]);

    expect(t.findUserIdsWithRoleAtLeast).toHaveBeenCalledWith('ws-1', 'admin');
    const base = {
      workspaceId: 'ws-1',
      type: 'sop_approval_requested',
      title: '고객 요청 승인 대기',
      message:
        '워크플로우 "고객 상담"에서 "주문 취소" 요청이 승인을 기다리고 있어요.',
      resourceType: 'procedure_book',
      resourceId: 'book-1',
      approvalRequestId: REQUEST,
    };
    expect(t.createMany).toHaveBeenCalledWith([
      { ...base, userId: 'u-1', channel: 'in_app' },
      { ...base, userId: 'u-2', channel: 'both' },
    ]);
    expect(t.steps).toEqual(['send', 'mark']);
  });

  it('보낼 요청이 없으면 DB 를 읽지 않는다', async () => {
    const t = setup([]);
    await t.notifier.notifyCreated([]);
    expect(t.query).not.toHaveBeenCalled();
  });

  it('하나를 보내지 못해도 던지지 않고 나머지를 보낸다. 보내지 못한 요청에는 시각을 적지 않는다', async () => {
    const t = setup([row(), row({ id: OTHER })]);
    t.createMany.mockRejectedValueOnce(new Error('db down'));

    await expect(
      t.notifier.notifyCreated([REQUEST, OTHER]),
    ).resolves.toBeUndefined();

    const marks = t.query.mock.calls.filter(([sql]) => /^\s*UPDATE/.test(sql));
    expect(marks.map(([, params]) => params)).toEqual([[OTHER]]);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it('요청을 읽지 못해도 던지지 않는다', async () => {
    const t = setup([]);
    t.query.mockRejectedValueOnce(new Error('db down'));

    await expect(t.notifier.notifyCreated([REQUEST])).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it('받을 멤버가 없으면 알림 없이 시각만 적어 다음 정리 때 다시 고르지 않는다', async () => {
    const t = setup([row()]);
    t.findUserIdsWithRoleAtLeast.mockResolvedValueOnce([]);

    await t.notifier.notifyCreated([REQUEST]);

    expect(t.createMany).not.toHaveBeenCalled();
    expect(t.steps).toEqual(['mark']);
  });
});
