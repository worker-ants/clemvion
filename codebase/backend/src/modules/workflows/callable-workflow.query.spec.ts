import { In, type Repository } from 'typeorm';
import type { Node } from '../nodes/entities/node.entity';
import { CallableWorkflowQuery } from './callable-workflow.query';
import type { Workflow } from './entities/workflow.entity';

const WORKSPACE = 'ws-1';
const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';

function setup() {
  const workflows = { find: jest.fn().mockResolvedValue([{ id: A }]) };
  const nodes = {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn().mockResolvedValue(null),
  };
  return {
    workflows,
    nodes,
    query: new CallableWorkflowQuery(
      workflows as unknown as Repository<Workflow>,
      nodes as unknown as Repository<Node>,
    ),
  };
}

describe('CallableWorkflowQuery', () => {
  it('이 워크스페이스에 있는 워크플로우만 돌려준다', async () => {
    const { query, workflows } = setup();
    await expect(query.findExistingIds([A, B], WORKSPACE)).resolves.toEqual(
      new Set([A]),
    );
    expect(workflows.find).toHaveBeenCalledWith({
      where: { id: In([A, B]), workspaceId: WORKSPACE },
      select: { id: true },
    });
  });

  it('UUID 모양이 아닌 값은 조회하지 않는다', async () => {
    const { query, workflows } = setup();
    await expect(
      query.findExistingIds(['주문 조회', ''], WORKSPACE),
    ).resolves.toEqual(new Set());
    expect(workflows.find).not.toHaveBeenCalled();
  });

  it('입력을 기다리는 노드가 있는지 노드에서 본다', async () => {
    const { query, nodes } = setup();
    nodes.find.mockResolvedValueOnce([{ type: 'form', config: {} }]);
    await expect(query.waitsForUserInput(A, WORKSPACE)).resolves.toBe(true);
  });

  it('수동 트리거의 파라미터 정의를 돌려주고 정의가 없으면 빈 목록이다', async () => {
    const { query, nodes } = setup();
    const parameters = [{ name: 'orderId', type: 'string', required: true }];
    nodes.findOne.mockResolvedValueOnce({ config: { parameters } });
    await expect(query.loadParameters(A, WORKSPACE)).resolves.toEqual(
      parameters,
    );
    await expect(query.loadParameters(A, WORKSPACE)).resolves.toEqual([]);
    expect(nodes.findOne).toHaveBeenCalledWith({
      where: {
        workflowId: A,
        type: 'manual_trigger',
        workflow: { workspaceId: WORKSPACE },
      },
    });
  });
});
