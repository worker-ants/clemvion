import { In, type Repository } from 'typeorm';
import type { RestoredCall } from '../../../shared/execution-resume/restored-call.types';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../../node-executions/entities/node-execution.entity';
import type { Node } from '../../nodes/entities/node.entity';
import {
  groupRowsByCall,
  isSkippedByPolicy,
  type RowsByCall,
} from './node-execution-rows';
import { firstInputOf, restoreRow, type StoredOutput } from './restored-step';

/** 출력을 고를 때 보는 끝난 행의 상태. 취소된 행은 보지 않는다. 어떤 행에 출력이 있는지는 {@link restoreRow} 가 정한다. */
export const FINISHED_ROW_STATUSES = [
  NodeExecutionStatus.COMPLETED,
  NodeExecutionStatus.FAILED,
  NodeExecutionStatus.SKIPPED,
];

/** 이어서 돌릴 실행에서 되살린 노드. */
export interface FinishedNodes {
  /** 맨 바깥 그래프부터 이어서 실행할 노드가 있는 호출까지의 끝난 노드. */
  calls: RestoredCall[];
  /** 노드마다 출력 캐시에 넣을 출력. */
  outputs: Map<string, StoredOutput>;
}

interface Repositories {
  nodeExecutions: Pick<Repository<NodeExecution>, 'find' | 'findOneBy'>;
  nodes: Pick<Repository<Node>, 'find'>;
}

/**
 * 끝난 노드 실행 행을 읽어 호출별로 끝난 노드와 노드마다 최신 출력을 돌려준다. 어떤 행을 끝난 노드로 보는지는
 * {@link restoreRow}, 호출을 나누는 규칙은 {@link groupRowsByCall} 에 있다.
 *
 * @param anchor 이어서 실행할 노드의 행. 크래시 재구동에는 없다.
 */
export async function loadFinishedNodes(
  executionId: string,
  anchor: NodeExecution | null,
  repositories: Repositories,
): Promise<FinishedNodes> {
  const finished = await repositories.nodeExecutions.find({
    where: {
      executionId,
      status: In(FINISHED_ROW_STATUSES),
    },
    order: { startedAt: 'DESC' },
  });
  const grouped = await groupRowsByCall(finished, anchor, repositories);

  const known = anchor ? [...finished, anchor] : finished;
  const calls: RestoredCall[] = [];
  for (const [depth, entries] of grouped.calls.entries()) {
    const steps = entries.flatMap((entry) => restoreRow(entry)?.step ?? []);
    // 맨 바깥 그래프의 트리거는 행을 남기므로 입력을 되살릴 필요가 없다.
    const firstRowId = depth > 0 ? grouped.firstRows[depth]?.id : undefined;
    // 첫 노드가 아직 실행 중인 호출 노드면 끝난 행 목록에 없다.
    const firstRow =
      firstRowId &&
      (known.find(({ id }) => id === firstRowId) ??
        (await repositories.nodeExecutions.findOneBy({ id: firstRowId })));
    calls.push(
      firstRow ? { steps, firstInput: firstInputOf(firstRow) } : { steps },
    );
  }
  return { calls, outputs: latestOutputs(grouped, anchor) };
}

/**
 * 노드마다 가장 늦게 시작한 행의 출력. `$node["X"]` 가 실행 전체에서 읽으므로 호출을 가리지 않고 모은다. 크래시 재구동은 맨
 * 바깥 그래프부터 다시 실행하므로 그 그래프의 출력을 먼저 쓴다.
 */
function latestOutputs(
  grouped: RowsByCall<NodeExecution>,
  anchor: NodeExecution | null,
): Map<string, StoredOutput> {
  const topLevelRows = anchor
    ? []
    : grouped.calls[0].map(({ row }) => row).toReversed();
  return pickOutputs([...topLevelRows, ...grouped.rows]);
}

/**
 * 노드마다 `rows` 에서 가장 앞에 있는 출력을 고른다. 출력 없이 끝난 행은 넘기고 다음 행을 본다. 출력보다 먼저 에러 처리
 * 정책으로 건너뛴 행이 나오면 그 노드는 결과에서 뺀다. 먼저 쓸 행이 앞에 오도록 정렬해서 넘긴다.
 */
export function pickOutputs(rows: NodeExecution[]): Map<string, StoredOutput> {
  const outputs = new Map<string, StoredOutput>();
  const settled = new Set<string>();
  for (const row of rows) {
    if (settled.has(row.nodeId)) continue;
    const stored = restoreRow({ row })?.stored;
    if (stored) outputs.set(row.nodeId, stored);
    // 에러 처리 정책으로 건너뛴 노드에는 출력이 없다. 더 먼저 완료한 행의 출력을 대신 쓰지 않는다.
    // 비활성 노드의 행은 넘긴다. 실행 중에도 정책으로 건너뛸 때만 앞선 출력을 지운다.
    if (stored || isSkippedByPolicy(row)) settled.add(row.nodeId);
  }
  return outputs;
}
