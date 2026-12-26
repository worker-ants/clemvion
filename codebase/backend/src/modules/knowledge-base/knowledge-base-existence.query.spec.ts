import type { Repository } from 'typeorm';
import type { KnowledgeBase } from './entities/knowledge-base.entity';
import { KnowledgeBaseExistenceQuery } from './knowledge-base-existence.query';

const WORKSPACE = 'ws-uuid-1';
const KNOWLEDGE_BASE = '7b000000-0000-4000-8000-0000000000d4';

describe('KnowledgeBaseExistenceQuery', () => {
  let find: jest.Mock;
  let query: KnowledgeBaseExistenceQuery;

  beforeEach(() => {
    find = jest.fn().mockResolvedValue([]);
    query = new KnowledgeBaseExistenceQuery({
      find,
    } as unknown as Repository<KnowledgeBase>);
  });

  it('워크스페이스로 한정해 한 번 조회하고 있는 ID 만 돌려준다', async () => {
    find.mockResolvedValue([{ id: KNOWLEDGE_BASE }]);

    const result = await query.findExistingIds(
      [KNOWLEDGE_BASE, 'x'],
      WORKSPACE,
    );

    expect(find).toHaveBeenCalledTimes(1);
    const options = find.mock.calls[0][0] as {
      where: { id: { value: unknown }; workspaceId: string };
      select: unknown;
    };
    expect(options.where.workspaceId).toBe(WORKSPACE);
    expect(options.where.id.value).toEqual([KNOWLEDGE_BASE]);
    expect(options.select).toEqual({ id: true });
    expect(result).toEqual(new Set([KNOWLEDGE_BASE]));
  });

  it('UUID 모양이 아닌 ID 만 있으면 조회하지 않는다', async () => {
    await expect(query.findExistingIds(['x'], WORKSPACE)).resolves.toEqual(
      new Set(),
    );
    expect(find).not.toHaveBeenCalled();
  });
});
