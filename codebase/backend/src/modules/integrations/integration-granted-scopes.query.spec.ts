import type { Repository } from 'typeorm';
import type { Integration } from './entities/integration.entity';
import { IntegrationGrantedScopesQuery } from './integration-granted-scopes.query';

const WORKSPACE = 'ws-uuid-1';
const INTEGRATION = '7b000000-0000-4000-8000-0000000000c3';

/** typeorm `In(...)` 의 FindOperator 에서 값 목록을 꺼낸다 */
function inValues(operator: unknown): unknown {
  return (operator as { value: unknown }).value;
}

describe('IntegrationGrantedScopesQuery', () => {
  let find: jest.Mock;
  let query: IntegrationGrantedScopesQuery;

  beforeEach(() => {
    find = jest.fn().mockResolvedValue([]);
    query = new IntegrationGrantedScopesQuery({
      find,
    } as unknown as Repository<Integration>);
  });

  it('워크스페이스로 한정해 조회하고 권한 범위 목록만 돌려준다', async () => {
    find.mockResolvedValue([
      {
        id: INTEGRATION,
        credentials: { scopes: ['mall.read_order'], access_token: 'secret' },
      },
    ]);

    const result = await query.findByIds([INTEGRATION, 'x'], WORKSPACE);

    expect(find).toHaveBeenCalledTimes(1);
    const options = find.mock.calls[0][0] as {
      where: { id: unknown; workspaceId: string };
    };
    expect(options.where.workspaceId).toBe(WORKSPACE);
    expect(inValues(options.where.id)).toEqual([INTEGRATION]);
    expect((options as { select: unknown }).select).toEqual({
      id: true,
      credentials: true,
    });
    expect(result.get(INTEGRATION)).toEqual({
      grantedScopes: new Set(['mall.read_order']),
    });
  });

  it('scopes 목록이 없는 통합은 grantedScopes 를 null 로 남긴다', async () => {
    find.mockResolvedValue([{ id: INTEGRATION, credentials: {} }]);

    const result = await query.findByIds([INTEGRATION], WORKSPACE);

    expect(result.get(INTEGRATION)).toEqual({ grantedScopes: null });
  });

  it('UUID 모양이 아닌 ID 는 조회하지 않는다', async () => {
    const result = await query.findByIds(['x'], WORKSPACE);

    expect(result.size).toBe(0);
    expect(find).not.toHaveBeenCalled();
  });
});
