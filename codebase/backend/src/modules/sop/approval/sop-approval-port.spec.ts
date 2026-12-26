import type { DataSource } from 'typeorm';
import { SopApprovalPortFactory } from './sop-approval-port';

const EXECUTION = '11111111-1111-4111-8111-111111111111';
const REQUEST = '66666666-6666-4666-8666-666666666666';

const row = (overrides: Record<string, unknown> = {}) => ({
  approvalRequestId: REQUEST,
  status: 'pending',
  closeReason: null,
  result: null,
  decidedAt: null,
  actionStarted: false,
  ...overrides,
});

function portWith(...replies: unknown[]) {
  const query = jest.fn();
  for (const reply of replies) query.mockResolvedValueOnce(reply);
  const factory = new SopApprovalPortFactory({
    manager: { query },
  } as unknown as DataSource);
  return { port: factory.forExecution(EXECUTION), query };
}

describe('SopApprovalPortFactory', () => {
  it('이 실행의 요청만 읽고 시각을 문자열로 돌려준다', async () => {
    const { port, query } = portWith([
      row({
        status: 'approved',
        decidedAt: new Date('2026-12-27T01:02:03.000Z'),
      }),
    ]);

    await expect(port.read(REQUEST)).resolves.toEqual({
      approvalRequestId: REQUEST,
      status: 'approved',
      closeReason: null,
      result: null,
      decidedAt: '2026-12-27T01:02:03.000Z',
      actionStarted: false,
    });
    expect(query.mock.calls[0][1]).toEqual([REQUEST, EXECUTION]);
  });

  it('실행을 시작했다고 저장한 요청인지 돌려준다', async () => {
    const { port, query } = portWith([
      row({ status: 'approved', actionStarted: true }),
    ]);

    await expect(port.read(REQUEST)).resolves.toMatchObject({
      result: null,
      actionStarted: true,
    });
    expect(query.mock.calls[0][0]).toContain(
      'action_started_at IS NOT NULL AS "actionStarted"',
    );
  });

  it('없는 요청은 null 이다', async () => {
    const { port } = portWith([]);
    await expect(port.read(REQUEST)).resolves.toBeNull();
  });

  it('pending 을 닫고 닫은 행을 돌려준다', async () => {
    const { port, query } = portWith([
      [row({ status: 'closed', closeReason: 'customer_cancelled' })],
      1,
    ]);

    await expect(
      port.close(REQUEST, 'customer_cancelled'),
    ).resolves.toMatchObject({
      status: 'closed',
      closeReason: 'customer_cancelled',
    });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1]).toEqual([
      REQUEST,
      EXECUTION,
      'customer_cancelled',
    ]);
  });

  it('먼저 결정된 요청은 닫지 않고 저장된 행을 돌려준다', async () => {
    const { port, query } = portWith([[], 0], [row({ status: 'approved' })]);

    await expect(port.close(REQUEST, 'version_changed')).resolves.toMatchObject(
      { status: 'approved', closeReason: null },
    );
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('닫으려는 요청이 없으면 null 이다', async () => {
    const { port } = portWith([[], 0], []);
    await expect(port.close(REQUEST, 'version_changed')).resolves.toBeNull();
  });

  it('실행 시작을 저장했으면 참, 이미 닫혔으면 거짓이다', async () => {
    const { port } = portWith([[{ id: REQUEST }], 1], [[], 0]);

    await expect(port.markActionStarted(REQUEST)).resolves.toBe(true);
    await expect(port.markActionStarted(REQUEST)).resolves.toBe(false);
  });
});
