import type { Node } from '../../nodes/entities/node.entity';

type NodeName = Pick<Node, 'label' | 'type'>;

const nameOf = (node: NodeName): string => node.label ?? node.type;

/*
 * 본문에 둘 수 없는 입력 대기 노드의 에러 문구(CLE-EXEC-CONTAINER §본문 제약, REQ-PARALLEL-022). 실행 전 검사와 실행 중
 * 가드가 같은 문구를 내도록 함께 쓴다.
 */

/** 컨테이너 본문의 입력 대기 노드. */
export function blockingInContainerMessage(
  child: NodeName,
  container: NodeName,
): string {
  return `CONTAINER_INVALID_CHILD: Blocking node "${nameOf(child)}" inside container "${nameOf(container)}" is not supported.`;
}

/** 병렬 분기의 입력 대기 노드. */
export function blockingInParallelMessage(
  child: NodeName,
  parallel: NodeName,
): string {
  return `PARALLEL_INVALID_CHILD: Blocking node "${nameOf(child)}" inside Parallel node "${nameOf(parallel)}" is not supported.`;
}
