import type { EntityManager } from 'typeorm';
import { Integration } from '../integrations/entities/integration.entity';
import { Trigger } from '../triggers/entities/trigger.entity';
import { createSopAgentGraphWarningDeps } from './sop-agent-graph-warning-facts';

const WORKSPACE = 'ws-uuid-1';
const WORKFLOW = 'wf-uuid-1';
const BOOK = '7b000000-0000-4000-8000-0000000000b2';
const INTEGRATION = '7b000000-0000-4000-8000-0000000000c3';

/** typeorm `In(...)` 의 FindOperator 에서 값 목록을 꺼낸다 */
function inValues(operator: unknown): unknown {
  return (operator as { value: unknown }).value;
}

describe('createSopAgentGraphWarningDeps', () => {
  let queryBuilder: Record<string, jest.Mock>;
  let integrationFind: jest.Mock;
  let triggerFind: jest.Mock;
  let manager: EntityManager;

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
    integrationFind = jest.fn().mockResolvedValue([]);
    triggerFind = jest.fn().mockResolvedValue([]);
    manager = {
      createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
      getRepository: jest.fn((entity: unknown) => {
        if (entity === Integration) return { find: integrationFind };
        if (entity === Trigger) return { find: triggerFind };
        throw new Error('unexpected entity');
      }),
    } as unknown as EntityManager;
  });

  const deps = () =>
    createSopAgentGraphWarningDeps(manager, {
      workspaceId: WORKSPACE,
      workflowId: WORKFLOW,
    });

  describe('loadApprovedBooks', () => {
    it('워크스페이스 경계를 조건에 걸고 절차집마다 승인 버전의 서비스와 바인딩을 돌려준다', async () => {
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

      const result = await deps().loadApprovedBooks([BOOK]);

      expect(queryBuilder.where).toHaveBeenCalledWith(
        'v.procedure_book_id IN (:...ids)',
        { ids: [BOOK] },
      );
      expect(queryBuilder.andWhere).toHaveBeenCalledWith(
        'pb.workspace_id = :workspaceId',
        { workspaceId: WORKSPACE },
      );
      expect(result.get(BOOK)).toEqual({
        services: ['cafe24'],
        bindings: [{ service: 'cafe24', operation: 'list_orders' }],
      });
    });

    it('services · tools 가 null 이면 빈 목록으로 읽는다', async () => {
      queryBuilder.getRawMany.mockResolvedValue([
        { bookId: BOOK, services: null, tools: null },
      ]);

      const result = await deps().loadApprovedBooks([BOOK]);

      expect(result.get(BOOK)).toEqual({ services: [], bindings: [] });
    });

    it('UUID 모양이 아닌 ID 는 조회하지 않는다', async () => {
      const result = await deps().loadApprovedBooks(['not-a-uuid']);

      expect(result.size).toBe(0);
      expect(manager.createQueryBuilder).not.toHaveBeenCalled();
    });
  });

  describe('loadConnections', () => {
    it('워크스페이스 한정 조건으로 통합을 조회하고 권한 범위 목록을 돌려준다', async () => {
      integrationFind.mockResolvedValue([
        { id: INTEGRATION, credentials: { scopes: ['mall.read_order'] } },
      ]);

      const result = await deps().loadConnections([INTEGRATION]);

      expect(integrationFind).toHaveBeenCalledTimes(1);
      const options = integrationFind.mock.calls[0][0] as {
        where: { id: unknown; workspaceId: string };
      };
      expect(options.where.workspaceId).toBe(WORKSPACE);
      expect(inValues(options.where.id)).toEqual([INTEGRATION]);
      expect(result.get(INTEGRATION)?.grantedScopes).toEqual(
        new Set(['mall.read_order']),
      );
    });

    it('scopes 목록이 없는 통합은 grantedScopes 를 null 로 남긴다', async () => {
      integrationFind.mockResolvedValue([{ id: INTEGRATION, credentials: {} }]);

      const result = await deps().loadConnections([INTEGRATION]);

      expect(result.get(INTEGRATION)).toEqual({ grantedScopes: null });
    });

    it('UUID 모양이 아닌 ID 는 조회하지 않는다', async () => {
      const result = await deps().loadConnections(['x']);

      expect(result.size).toBe(0);
      expect(integrationFind).not.toHaveBeenCalled();
    });
  });

  describe('loadIdentityTriggers', () => {
    const webchat = (identity: unknown) => ({
      id: 't-1',
      type: 'webhook',
      config: { interaction: { enabled: true, identity } },
    });

    it('같은 워크플로우 · 워크스페이스의 웹훅 트리거만 조회한다', async () => {
      await deps().loadIdentityTriggers();

      expect(triggerFind).toHaveBeenCalledTimes(1);
      expect(triggerFind.mock.calls[0][0]).toMatchObject({
        where: {
          workflowId: WORKFLOW,
          workspaceId: WORKSPACE,
          type: 'webhook',
        },
      });
    });

    it('고객 식별 모드가 off 가 아닌 웹채팅 트리거의 회원 ID 출처만 돌려준다', async () => {
      triggerFind.mockResolvedValue([
        webchat({
          mode: 'required',
          memberSource: { integrationId: INTEGRATION },
        }),
        webchat({ mode: 'optional' }),
        webchat({ mode: 'off', memberSource: { integrationId: 'ignored' } }),
        { id: 't-4', type: 'webhook', config: {} },
      ]);

      const result = await deps().loadIdentityTriggers();

      expect(result).toEqual([
        { memberSourceIntegrationId: INTEGRATION },
        { memberSourceIntegrationId: null },
      ]);
    });
  });
});
