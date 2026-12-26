import type { Repository } from 'typeorm';
import { ProcedureBook } from './entities/procedure-book.entity';
import type { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import { ProcedureBookApprovedFactsQuery } from './procedure-book-approved-facts.query';

const WORKSPACE = 'ws-uuid-1';
const BOOK = '7b000000-0000-4000-8000-0000000000b2';

describe('ProcedureBookApprovedFactsQuery', () => {
  let queryBuilder: Record<string, jest.Mock>;
  let createQueryBuilder: jest.Mock;
  let query: ProcedureBookApprovedFactsQuery;

  beforeEach(() => {
    queryBuilder = {};
    for (const method of [
      'innerJoin',
      'select',
      'addSelect',
      'distinctOn',
      'where',
      'andWhere',
      'orderBy',
      'addOrderBy',
    ]) {
      queryBuilder[method] = jest.fn().mockReturnValue(queryBuilder);
    }
    queryBuilder.getRawMany = jest.fn().mockResolvedValue([]);
    createQueryBuilder = jest.fn().mockReturnValue(queryBuilder);
    query = new ProcedureBookApprovedFactsQuery({
      createQueryBuilder,
    } as unknown as Repository<ProcedureBookVersion>);
  });

  it('요청한 워크스페이스의 절차집으로 한정한다', async () => {
    await query.findLatest([BOOK], WORKSPACE);

    expect(createQueryBuilder).toHaveBeenCalledWith('v');
    expect(queryBuilder.innerJoin).toHaveBeenCalledWith(
      ProcedureBook,
      'pb',
      'pb.id = v.procedure_book_id',
    );
    expect(queryBuilder.where).toHaveBeenCalledWith(
      'v.procedure_book_id IN (:...ids)',
      { ids: [BOOK] },
    );
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      'pb.workspace_id = :workspaceId',
      { workspaceId: WORKSPACE },
    );
  });

  it('서비스와 도구 바인딩 열만 읽고 임베딩은 읽지 않는다', async () => {
    await query.findLatest([BOOK], WORKSPACE);

    expect(queryBuilder.select.mock.calls).toEqual([
      ['v.procedure_book_id', 'bookId'],
    ]);
    expect(queryBuilder.addSelect.mock.calls).toEqual([
      ['v.services', 'services'],
      [`v.compiled -> 'tools'`, 'tools'],
    ]);
  });

  // `DISTINCT ON` 은 정렬의 첫 행만 남긴다. 정렬이 빠지거나 방향이 바뀌면 옛 승인 버전으로 판정한다.
  it('절차집마다 버전 번호가 가장 큰 승인 버전 하나만 읽는다', async () => {
    await query.findLatest([BOOK], WORKSPACE);

    expect(queryBuilder.distinctOn.mock.calls).toEqual([
      [['v.procedure_book_id']],
    ]);
    expect(queryBuilder.orderBy.mock.calls).toEqual([['v.procedure_book_id']]);
    expect(queryBuilder.addOrderBy.mock.calls).toEqual([['v.version', 'DESC']]);
  });

  it('서비스와 바인딩을 돌려주고 바인딩이 없는 도구는 뺀다', async () => {
    queryBuilder.getRawMany.mockResolvedValue([
      {
        bookId: BOOK,
        services: ['cafe24'],
        tools: [
          { binding: { service: 'cafe24', operation: 'list_orders' } },
          { name: 'no-binding' },
        ],
      },
    ]);

    const result = await query.findLatest([BOOK], WORKSPACE);

    expect(result.get(BOOK)).toEqual({
      services: ['cafe24'],
      bindings: [{ service: 'cafe24', operation: 'list_orders' }],
      usesKnowledgeBase: false,
    });
  });

  it.each([
    [
      '지식 저장소에서 찾는 계약',
      { returns: 'guides', source: 'knowledge_base' },
      true,
    ],
    ['절차집 안을 찾는 계약', { returns: 'guides' }, false],
  ])('usesKnowledgeBase: %s', async (_label, tool, expected) => {
    queryBuilder.getRawMany.mockResolvedValue([
      { bookId: BOOK, services: [], tools: [{ returns: 'data' }, tool] },
    ]);

    const result = await query.findLatest([BOOK], WORKSPACE);

    expect(result.get(BOOK)?.usesKnowledgeBase).toBe(expected);
  });

  it('services · tools 가 null 이면 빈 목록으로 읽는다', async () => {
    queryBuilder.getRawMany.mockResolvedValue([
      { bookId: BOOK, services: null, tools: null },
    ]);

    const result = await query.findLatest([BOOK], WORKSPACE);

    expect(result.get(BOOK)).toEqual({
      services: [],
      bindings: [],
      usesKnowledgeBase: false,
    });
  });

  // 컴파일 결과의 모양은 승인할 때 보장된다. 깨진 값은 바인딩 없음으로 넘기지 않고 던진다. 부르는 쪽이 로그를 남긴다.
  it.each([
    ['배열이 아니면', { 0: {} }],
    ['원소가 null 이면', [null]],
  ])('tools 가 %s 절차집 ID 를 담아 던진다', async (_label, tools) => {
    queryBuilder.getRawMany.mockResolvedValue([
      { bookId: BOOK, services: ['cafe24'], tools },
    ]);

    await expect(query.findLatest([BOOK], WORKSPACE)).rejects.toThrow(
      `절차집 ${BOOK} 의 컴파일 결과 tools 가 도구 배열이 아니다`,
    );
  });

  it('UUID 모양이 아닌 ID 는 조회하지 않는다', async () => {
    const result = await query.findLatest(['not-a-uuid'], WORKSPACE);

    expect(result.size).toBe(0);
    expect(createQueryBuilder).not.toHaveBeenCalled();
  });
});
