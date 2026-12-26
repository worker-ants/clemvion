import { FindOneOptions, In, IsNull, Repository } from 'typeorm';
import type { ExecutionContext } from '../../../nodes/core/node-handler.interface';
import { NODE_TYPES } from '../../../nodes/core/node-types.constants';
import { NodeExecution } from '../../node-executions/entities/node-execution.entity';
import { Node } from '../../nodes/entities/node.entity';

/**
 * 지금 실행하는 자리에서 그 노드가 가장 늦게 만든 행을 찾는 조건.
 *
 * 메인과 Background 본문은 `executionId` 가 같고 같은 서브 워크플로우를 동시에 부를 수 있다. 노드 ID 만으로 가장 늦은
 * 행을 고르면 상대가 만든 행을 고칠 수 있다. `executeNode` 는 행을 만들 때 `context.parentNodeExecutionId` 를 부모로
 * 적으므로 같은 값으로 좁히면 자기 호출이 만든 행만 남는다.
 */
export function latestRowInCall(
  executionId: string,
  nodeId: string,
  context: Pick<ExecutionContext, 'parentNodeExecutionId'>,
): FindOneOptions<NodeExecution> {
  return {
    where: {
      executionId,
      nodeId,
      parentNodeExecutionId: context.parentNodeExecutionId ?? IsNull(),
    },
    order: { startedAt: 'DESC' },
  };
}

type RowLink = Pick<NodeExecution, 'id' | 'nodeId' | 'parentNodeExecutionId'>;

/**
 * Background 본문이 남긴 행을 뺀다. 본문의 노드와 본문이 부른 서브 워크플로우의 노드가 만든 행이고, 부모 행을 따라
 * 올라가면 Background 노드의 행이 나온다.
 *
 * 메인 실행을 되살릴 때 쓴다. 본문의 결과는 메인에 돌려주지 않는다
 * ([Background 노드 「격리 계약」](CLE-NODE-BACKGROUND#격리-계약)). 섞이면 메인은 본문이 지나간 노드를 자기가 지나간
 * 것으로 알고 뒤 노드를 다시 실행한다.
 *
 * 부모가 없는 행만 있으면 조회하지 않는다. 있으면 모르는 부모 행을 한 단계씩 묶어서 읽는다.
 */
export async function excludeBackgroundBodyRows<T extends RowLink>(
  rows: T[],
  repositories: {
    nodeExecutions: Pick<Repository<NodeExecution>, 'find'>;
    nodes: Pick<Repository<Node>, 'find'>;
  },
): Promise<T[]> {
  const known = new Map<string, RowLink>(rows.map((row) => [row.id, row]));
  const parents = new Map<string, RowLink>();
  const asked = new Set<string>();
  let frontier: RowLink[] = rows;
  while (frontier.length > 0) {
    const parentIds = new Set<string>();
    for (const { parentNodeExecutionId } of frontier) {
      if (parentNodeExecutionId && !asked.has(parentNodeExecutionId)) {
        asked.add(parentNodeExecutionId);
        parentIds.add(parentNodeExecutionId);
      }
    }
    const missing = [...parentIds].filter((id) => !known.has(id));
    if (missing.length > 0) {
      const loaded = await repositories.nodeExecutions.find({
        where: { id: In(missing) },
        select: { id: true, nodeId: true, parentNodeExecutionId: true },
      });
      for (const row of loaded) known.set(row.id, row);
    }
    frontier = [...parentIds]
      .map((id) => known.get(id))
      .filter((row): row is RowLink => row !== undefined);
    for (const row of frontier) parents.set(row.id, row);
  }
  if (parents.size === 0) return rows;

  const backgroundNodes = await repositories.nodes.find({
    where: {
      id: In([...new Set([...parents.values()].map((row) => row.nodeId))]),
      type: NODE_TYPES.BACKGROUND,
    },
    select: { id: true },
  });
  if (backgroundNodes.length === 0) return rows;
  const backgroundNodeIds = new Set(backgroundNodes.map((node) => node.id));

  return rows.filter((row) => {
    const visited = new Set<string>();
    let parentId = row.parentNodeExecutionId;
    while (parentId && !visited.has(parentId)) {
      visited.add(parentId);
      const parent = parents.get(parentId);
      if (!parent) return true;
      if (backgroundNodeIds.has(parent.nodeId)) return false;
      parentId = parent.parentNodeExecutionId;
    }
    return true;
  });
}
