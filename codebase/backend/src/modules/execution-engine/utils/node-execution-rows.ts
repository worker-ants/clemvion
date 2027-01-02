import { FindOneOptions, In, IsNull, Repository } from 'typeorm';
import type { ExecutionContext } from '../../../nodes/core/node-handler.interface';
import { NODE_TYPES } from '../../../nodes/core/node-types.constants';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../../node-executions/entities/node-execution.entity';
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

interface RowRepositories {
  nodeExecutions: Pick<Repository<NodeExecution>, 'find'>;
  nodes: Pick<Repository<Node>, 'find'>;
}

/** 호출 하나에 속한 행. */
export interface CallRow<T> {
  row: T;
  /** 이 행을 본문에서 만든 Parallel · 컨테이너의 행 ID. 겹쳐 있으면 가장 바깥 것이고 그래프가 직접 실행했으면 없다. */
  withinRowId?: string;
}

/**
 * Background 본문과 본문이 부른 서브 워크플로우의 행을 뺀다. 본문은 메인과 `executionId` 가 같지만 다른 작업으로
 * 돌아서, 메인을 돌리던 서버가 죽거나 메인이 끝나도 계속 돌 수 있다.
 */
export async function withoutBackgroundBodyRows<T extends RowLink>(
  rows: T[],
  repositories: RowRepositories,
): Promise<T[]> {
  const links = await loadRowLinks(rows, repositories.nodeExecutions);
  const callNodeTypes = await loadCallNodeTypes(links, repositories.nodes);
  return rows.filter((row) => placeOf(row, links, callNodeTypes) !== null);
}

/** {@link groupRowsByCall} 의 결과. */
export interface RowsByCall<T> {
  /**
   * 맨 바깥 그래프부터 `anchor` 가 있는 호출까지의 행. 호출 안에서는 시작한 순서다. 이어서 실행할 호출의 행과, 재시도가
   * 새 행으로 바꾼 실패 행은 들어가지 않는다.
   */
  calls: CallRow<T>[][];
  /**
   * 호출마다 처음 실행한 노드의 행. 비활성 노드의 행에는 입력이 없어서 지나친다. 비활성 노드는 다음 노드를 열지 않으므로 그
   * 다음에 시작한 노드도 트리거의 출력을 받는다. 아무 노드도 시작하지 않았으면 `null` 이다.
   */
  firstRows: (RowLink | null)[];
  /** Background 본문이 남긴 행과 `calls` 에서 뺀 행을 제외한 모든 행. 받은 순서(시작이 늦은 순서)를 지킨다. */
  rows: T[];
}

/**
 * 메인 실행을 되살릴 행을 호출별로 나눈다. `anchor` 는 이어서 실행할 노드의 행이고 크래시 재구동에는 없다. 없으면 맨 바깥
 * 그래프만 돌려준다.
 *
 * 한 실행의 행은 `executionId` 가 모두 같다. 같은 서브 워크플로우를 두 번 부르거나 자기 자신을 부르면 `nodeId` 도 같다.
 * 그래서 부모 행을 따라 올라가 처음 만나는 Workflow 노드의 행을 그 행이 속한 호출로 본다.
 *
 * - **Background 본문**: 본문과 본문이 부른 서브 워크플로우의 행은 뺀다. 본문의 결과는 메인에 돌려주지 않는다
 *   ([Background 노드 「격리 계약」](CLE-NODE-BACKGROUND#격리-계약)).
 * - **마지막 턴 재시도**: 실패한 노드와 호출 노드마다 새 행을 만들고, 앞서 끝난 노드의 행은 실패한 옛 호출 행 아래에 둔다.
 *   옛 호출의 행을 새 호출에 이어 붙이고 새 행으로 바뀐 실패 행은 뺀다.
 *
 * @param rows 끝난 행. 시작이 늦은 순서다.
 */
export async function groupRowsByCall<
  T extends RowLink & Pick<NodeExecution, 'status' | 'error'>,
>(
  rows: T[],
  anchor: RowLink | null,
  repositories: RowRepositories,
): Promise<RowsByCall<T>> {
  const links = await loadRowLinks(
    anchor ? [...rows, anchor] : rows,
    repositories.nodeExecutions,
  );
  const callNodeTypes = await loadCallNodeTypes(links, repositories.nodes);

  const entriesOf = new Map<string | null, CallRow<T>[]>();
  const mainRows: T[] = [];
  for (const row of rows.toReversed()) {
    const place = placeOf(row, links, callNodeTypes);
    if (!place || row.id === anchor?.id) continue;
    mainRows.push(row);
    const entry: CallRow<T> = place.withinRowId
      ? { row, withinRowId: place.withinRowId }
      : { row };
    const entries = entriesOf.get(place.callRowId);
    if (entries) entries.push(entry);
    else entriesOf.set(place.callRowId, [entry]);
  }

  const path: RowLink[] = [];
  let callRow = anchor && callRowOf(anchor, links, callNodeTypes);
  while (callRow && !path.includes(callRow)) {
    path.unshift(callRow);
    callRow = callRowOf(callRow, links, callNodeTypes);
  }

  const dropped = new Set(path.map((row) => row.id));
  const calls: CallRow<T>[][] = [];
  const firstRows: (RowLink | null)[] = [];
  let outer: CallRow<T>[] = [];
  for (let depth = 0; depth <= path.length; depth++) {
    const current = depth === 0 ? null : path[depth - 1];
    /** 이 호출에서 이어서 실행할 행. 가장 늦게 시작했다. */
    const last = path[depth] ?? anchor;
    let entries = entriesOf.get(current?.id ?? null) ?? [];
    if (current) {
      entries = withEarlierAttempts(current, entries, last, outer, entriesOf);
    }
    const settled = entries.filter((entry, index) => {
      const next = entries[index + 1]?.row ?? last;
      const retried =
        entry.row.status === NodeExecutionStatus.FAILED &&
        next?.nodeId === entry.row.nodeId;
      if (retried) dropped.add(entry.row.id);
      return !dropped.has(entry.row.id);
    });
    calls.push(settled);
    firstRows.push(entries.find(({ row }) => !isDisabled(row))?.row ?? last);
    outer = entries;
  }
  return {
    calls,
    firstRows,
    rows: mainRows.filter((row) => !dropped.has(row.id)).toReversed(),
  };
}

/**
 * 재시도로 이어 온 호출이면 실패한 옛 호출의 행을 앞에 붙인다. 재시도를 거듭했으면 거슬러 올라가며 모두 붙인다.
 *
 * 재시도는 실패한 호출 행 바로 다음에 같은 호출 노드의 행을 만들고, 새 호출은 옛 호출에서 실패한 노드부터 시작한다. 두
 * 가지가 모두 맞지 않으면 새로 부른 호출이다.
 */
function withEarlierAttempts<T extends RowLink & Pick<NodeExecution, 'status'>>(
  current: RowLink,
  own: CallRow<T>[],
  last: RowLink | null,
  outer: CallRow<T>[],
  entriesOf: ReadonlyMap<string | null, CallRow<T>[]>,
): CallRow<T>[] {
  let entries = own;
  const index = outer.findIndex((entry) => entry.row.id === current.id);
  for (let i = (index < 0 ? outer.length : index) - 1; i >= 0; i--) {
    const { row } = outer[i];
    if (
      row.nodeId !== current.nodeId ||
      row.status !== NodeExecutionStatus.FAILED
    ) {
      break;
    }
    const earlier = entriesOf.get(row.id) ?? [];
    const failed = earlier.findLast(
      (entry) => entry.row.status === NodeExecutionStatus.FAILED,
    );
    const first = entries[0]?.row ?? last;
    if (!failed || failed.row.nodeId !== first?.nodeId) break;
    entries = [...earlier, ...entries];
  }
  return entries;
}

/** 비활성 노드의 행인가. 에러 처리 정책으로 건너뛴 노드의 행에는 `error` 가 있다. */
export function isDisabled(
  row: Pick<NodeExecution, 'status' | 'error'>,
): boolean {
  return row.status === NodeExecutionStatus.SKIPPED && !row.error;
}

/**
 * 에러 처리 정책으로 건너뛴 노드의 행인가. 이런 노드에는 출력이 없고 앞서 남긴 출력도 쓰지 않는다
 * (CLE-NODE-ERROR §1). 비활성 노드의 행은 앞선 출력을 지우지 않는다.
 */
export function isSkippedByPolicy(
  row: Pick<NodeExecution, 'status' | 'error'>,
): boolean {
  return row.status === NodeExecutionStatus.SKIPPED && !isDisabled(row);
}

/** 행이 속한 호출과 그 호출 안에서의 자리. Background 본문의 행이면 `null` 이다. */
function placeOf(
  row: RowLink,
  links: ReadonlyMap<string, RowLink>,
  callNodeTypes: ReadonlyMap<string, string>,
): { callRowId: string | null; withinRowId?: string } | null {
  const visited = new Set<string>();
  let place: { callRowId: string | null; withinRowId?: string } | undefined;
  let below = row;
  let parent = links.get(row.parentNodeExecutionId ?? '');
  while (parent && !visited.has(parent.id)) {
    visited.add(parent.id);
    const type = callNodeTypes.get(parent.nodeId);
    if (type === NODE_TYPES.BACKGROUND) return null;
    if (type === NODE_TYPES.WORKFLOW) {
      place ??= placeIn(parent.id, row, below);
    }
    below = parent;
    parent = links.get(parent.parentNodeExecutionId ?? '');
  }
  return place ?? placeIn(null, row, below);
}

function placeIn(
  callRowId: string | null,
  row: RowLink,
  below: RowLink,
): { callRowId: string | null; withinRowId?: string } {
  return below === row ? { callRowId } : { callRowId, withinRowId: below.id };
}

/** 행이 속한 호출의 Workflow 노드 행. 맨 바깥 그래프면 `null` 이다. */
function callRowOf(
  row: RowLink,
  links: ReadonlyMap<string, RowLink>,
  callNodeTypes: ReadonlyMap<string, string>,
): RowLink | null {
  const callRowId = placeOf(row, links, callNodeTypes)?.callRowId;
  return (callRowId && links.get(callRowId)) || null;
}

/** 받은 행과 그 조상 행을 ID 로 찾을 수 있게 모은다. 모르는 부모 행은 한 단계씩 묶어서 읽는다. */
async function loadRowLinks(
  rows: RowLink[],
  repository: RowRepositories['nodeExecutions'],
): Promise<Map<string, RowLink>> {
  const links = new Map<string, RowLink>(rows.map((row) => [row.id, row]));
  const asked = new Set<string>(links.keys());
  let frontier: RowLink[] = rows;
  while (frontier.length > 0) {
    const missing = new Set<string>();
    for (const { parentNodeExecutionId } of frontier) {
      if (parentNodeExecutionId && !asked.has(parentNodeExecutionId)) {
        asked.add(parentNodeExecutionId);
        missing.add(parentNodeExecutionId);
      }
    }
    if (missing.size === 0) break;
    frontier = await repository.find({
      where: { id: In([...missing]) },
      select: { id: true, nodeId: true, parentNodeExecutionId: true },
    });
    for (const row of frontier) links.set(row.id, row);
  }
  return links;
}

/** 부모 행을 남긴 노드 가운데 호출의 경계가 되는 노드의 종류. 부모가 있는 행이 없으면 조회하지 않는다. */
async function loadCallNodeTypes(
  links: ReadonlyMap<string, RowLink>,
  repository: RowRepositories['nodes'],
): Promise<Map<string, string>> {
  const parentNodeIds = new Set<string>();
  for (const { parentNodeExecutionId } of links.values()) {
    const parent = links.get(parentNodeExecutionId ?? '');
    if (parent) parentNodeIds.add(parent.nodeId);
  }
  if (parentNodeIds.size === 0) return new Map();
  const nodes = await repository.find({
    where: {
      id: In([...parentNodeIds]),
      type: In([NODE_TYPES.WORKFLOW, NODE_TYPES.BACKGROUND]),
    },
    select: { id: true, type: true },
  });
  return new Map(nodes.map((node) => [node.id, node.type]));
}
