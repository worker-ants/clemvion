import {
  INPUT_WAIT_NODE_TYPES,
  nodeWaitsForInput,
} from '@workflow/graph-warning-rules';
import { In, type Repository } from 'typeorm';
import { isUuidShaped } from '../../common/utils/uuid';
import {
  NODE_TYPES,
  SUB_WORKFLOW_MAX_RECURSION_DEPTH,
} from '../../nodes/core/node-types.constants';
import type { Node } from '../nodes/entities/node.entity';

/** 동기 워크플로우 호출이 부르는 워크플로우. 비동기 호출은 부모를 멈추지 않아서 따라가지 않는다 */
function syncCallTarget({ type, config }: Node): string[] {
  if (type !== NODE_TYPES.WORKFLOW || config?.mode === 'async') return [];
  const target = config?.workflowId;
  return typeof target === 'string' && isUuidShaped(target) ? [target] : [];
}

/**
 * 워크플로우를 실행하면 사용자 입력을 기다릴 수 있는지. 실제로 지나갈 분기인지는 따지지 않고 켜 둔 노드를 모두 본다.
 * 동기 호출은 재귀 깊이 한도까지 안쪽 워크플로우도 본다. 이미 본 워크플로우는 다시 보지 않는다. 다른 워크스페이스의
 * 워크플로우에는 노드가 없는 것으로 본다(실행도 거부한다).
 *
 * 저장할 때의 그래프 경고와 부르기 전의 확인이 함께 쓴다(CLE-EXEC-AWAIT 「입력을 기다리는 노드」).
 */
export async function workflowWaitsForUserInput(
  nodeRepository: Pick<Repository<Node>, 'find'>,
  workflowId: string,
  workspaceId: string,
): Promise<boolean> {
  const seen = new Set<string>();
  let level = [workflowId];
  for (
    let depth = 0;
    level.length > 0 && depth <= SUB_WORKFLOW_MAX_RECURSION_DEPTH;
    depth += 1
  ) {
    level.forEach((id) => seen.add(id));
    const nodes = await nodeRepository.find({
      where: {
        workflowId: In(level),
        type: In([...INPUT_WAIT_NODE_TYPES, NODE_TYPES.WORKFLOW]),
        isDisabled: false,
        workflow: { workspaceId },
      },
      select: { id: true, type: true, config: true },
    });
    if (nodes.some(nodeWaitsForInput)) return true;
    level = [...new Set(nodes.flatMap(syncCallTarget))].filter(
      (id) => !seen.has(id),
    );
  }
  return false;
}
