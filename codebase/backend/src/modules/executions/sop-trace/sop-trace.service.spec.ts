import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  decodeIdCursor,
  encodeIdCursor,
} from '../../../common/utils/keyset-cursor';
import type { SopTraceEventEntry } from '../../sop/trace';
import { SopTraceService } from './sop-trace.service';

const EXECUTION_ID = '3f1c2b4a-8d7e-4f60-9a1b-2c3d4e5f6a7b';
const WORKSPACE_ID = '7a1c2b4a-8d7e-4f60-9a1b-2c3d4e5f6a7b';
const SESSION_ID = '5b1c2b4a-8d7e-4f60-9a1b-2c3d4e5f6a7b';
const NODE_EXECUTION_ID = '6c1c2b4a-8d7e-4f60-9a1b-2c3d4e5f6a7b';

function entry(
  id: number,
  data: Record<string, unknown> = {},
): SopTraceEventEntry {
  return {
    id: String(id),
    workspaceId: WORKSPACE_ID,
    workflowId: 'wf-1',
    executionId: EXECUTION_ID,
    nodeExecutionId: NODE_EXECUTION_ID,
    nodeId: 'node-1',
    sessionId: SESSION_ID,
    turnIndex: 2,
    caseId: null,
    bookId: 'book-1',
    bookVersion: 3,
    type: 'tool_call',
    data,
    at: new Date('2026-12-11T00:00:00.000Z'),
  } as SopTraceEventEntry;
}

describe('SopTraceService (CLE-SOP-EVAL-TRACE 「조회 API」)', () => {
  let qb: Record<string, jest.Mock>;
  let rows: SopTraceEventEntry[];
  let executionsService: { verifyOwnership: jest.Mock };
  let service: SopTraceService;

  beforeEach(() => {
    rows = [];
    qb = {
      where: jest.fn(),
      andWhere: jest.fn(),
      orderBy: jest.fn(),
      take: jest.fn(),
      getMany: jest.fn(() => Promise.resolve(rows)),
    };
    for (const key of ['where', 'andWhere', 'orderBy', 'take']) {
      qb[key].mockReturnValue(qb);
    }
    const repository = { createQueryBuilder: jest.fn(() => qb) };
    executionsService = {
      verifyOwnership: jest.fn().mockResolvedValue(undefined),
    };
    service = new SopTraceService(
      repository as never,
      executionsService as never,
    );
  });

  const conditions = () =>
    [...qb.where.mock.calls, ...qb.andWhere.mock.calls].map((c) => c[0]);

  it('실행으로 좁혀 id 오름차순으로 읽고 한 건 더 읽어 다음 페이지를 판단한다', async () => {
    rows = [entry(1), entry(2)];

    const page = await service.list(EXECUTION_ID, { limit: 5 }, WORKSPACE_ID);

    expect(executionsService.verifyOwnership).toHaveBeenCalledWith(
      EXECUTION_ID,
      WORKSPACE_ID,
    );
    expect(qb.where).toHaveBeenCalledWith('t.executionId = :executionId', {
      executionId: EXECUTION_ID,
    });
    expect(qb.orderBy).toHaveBeenCalledWith('t.id', 'ASC');
    expect(qb.take).toHaveBeenCalledWith(6);
    expect(page).toEqual({
      items: [
        expect.objectContaining({ id: 1, executionId: EXECUTION_ID }),
        expect.objectContaining({ id: 2 }),
      ],
      nextCursor: null,
      hasMore: false,
    });
  });

  it('limit 이 없으면 500 건을 읽는다', async () => {
    await service.list(EXECUTION_ID, {}, WORKSPACE_ID);

    expect(qb.take).toHaveBeenCalledWith(501);
  });

  it('더 읽을 이벤트가 있으면 페이지 마지막 id 를 nextCursor 로 준다', async () => {
    rows = [entry(10), entry(11), entry(12)];

    const page = await service.list(EXECUTION_ID, { limit: 2 }, WORKSPACE_ID);

    expect(page.items.map((e) => e.id)).toEqual([10, 11]);
    expect(page.hasMore).toBe(true);
    expect(decodeIdCursor(page.nextCursor!)).toBe('11');
  });

  it('sessionId · nodeExecutionId 로 좁힌다', async () => {
    await service.list(
      EXECUTION_ID,
      { sessionId: SESSION_ID, nodeExecutionId: NODE_EXECUTION_ID },
      WORKSPACE_ID,
    );

    expect(qb.andWhere).toHaveBeenCalledWith('t.sessionId = :sessionId', {
      sessionId: SESSION_ID,
    });
    expect(qb.andWhere).toHaveBeenCalledWith(
      't.nodeExecutionId = :nodeExecutionId',
      { nodeExecutionId: NODE_EXECUTION_ID },
    );
  });

  it('필터가 없으면 실행 조건만 건다', async () => {
    await service.list(EXECUTION_ID, {}, WORKSPACE_ID);

    expect(conditions()).toEqual(['t.executionId = :executionId']);
  });

  it('afterId 보다 큰 id 만 읽는다', async () => {
    await service.list(EXECUTION_ID, { afterId: '41' }, WORKSPACE_ID);

    expect(qb.andWhere).toHaveBeenCalledWith('t.id > :afterId', {
      afterId: '41',
    });
  });

  it('cursor 와 afterId 가 함께 오면 cursor 를 따른다', async () => {
    await service.list(
      EXECUTION_ID,
      { afterId: '41', cursor: encodeIdCursor('99') },
      WORKSPACE_ID,
    );

    expect(qb.andWhere).toHaveBeenCalledWith('t.id > :afterId', {
      afterId: '99',
    });
    expect(qb.andWhere).toHaveBeenCalledTimes(1);
  });

  it('해석할 수 없는 cursor 는 소유권 검사 전에 400 INVALID_CURSOR 다', async () => {
    const result = service.list(
      EXECUTION_ID,
      { cursor: 'not-a-cursor' },
      WORKSPACE_ID,
    );

    await expect(result).rejects.toBeInstanceOf(BadRequestException);
    await expect(result).rejects.toMatchObject({
      response: { code: 'INVALID_CURSOR' },
    });
    expect(executionsService.verifyOwnership).not.toHaveBeenCalled();
    expect(qb.getMany).not.toHaveBeenCalled();
  });

  it('소유권 검사가 404 면 이벤트를 읽지 않는다', async () => {
    executionsService.verifyOwnership.mockRejectedValue(
      new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Execution not found',
      }),
    );

    await expect(
      service.list(EXECUTION_ID, {}, WORKSPACE_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(qb.getMany).not.toHaveBeenCalled();
  });

  it('공통 필드를 싣고 id 는 정수 · at 은 ISO 문자열로 준다', async () => {
    rows = [entry(1042, { field: 'orderNo' })];

    const page = await service.list(EXECUTION_ID, {}, WORKSPACE_ID);

    expect(page.items[0]).toEqual({
      id: 1042,
      type: 'tool_call',
      executionId: EXECUTION_ID,
      nodeId: 'node-1',
      nodeExecutionId: NODE_EXECUTION_ID,
      sessionId: SESSION_ID,
      turnIndex: 2,
      caseId: null,
      bookId: 'book-1',
      bookVersion: 3,
      at: '2026-12-11T00:00:00.000Z',
      data: { field: 'orderNo' },
    });
  });

  it('data 값 안의 자격 증명을 가려서 준다', async () => {
    rows = [
      entry(1, {
        args: {
          memo: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.LEAKED',
          url: 'postgres://user:pw@db.internal:5432/prod',
        },
      }),
    ];

    const page = await service.list(EXECUTION_ID, {}, WORKSPACE_ID);

    const body = JSON.stringify(page.items[0].data);
    expect(body).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(body).not.toContain('user:pw');
    expect(body).toContain('***');
    // 저장 행은 바꾸지 않는다.
    expect(JSON.stringify(rows[0].data)).toContain('eyJhbGciOiJIUzI1NiJ9');
  });

  it('이름으로 가리지 않고 저장한 옛 행도 응답에서 가린다', async () => {
    rows = [
      Object.assign(entry(1, { field: '회원 비밀번호', value: 'hunter2' }), {
        type: 'acquire',
      }),
      Object.assign(
        entry(2, { args: { 비밀번호: { value: 'hunter2', source: 'user' } } }),
        { type: 'tool_call' },
      ),
    ];

    const page = await service.list(EXECUTION_ID, {}, WORKSPACE_ID);

    expect(page.items.map((item) => item.data)).toEqual([
      { field: '회원 비밀번호', value: '***' },
      { args: { 비밀번호: { value: '***', source: 'user' } } },
    ]);
    expect(rows[0].data.value).toBe('hunter2');
  });
});
