import { NodeExecution } from '../node-executions/entities/node-execution.entity';
import { Node } from '../nodes/entities/node.entity';
import {
  callPathFrames,
  resolveCallPath,
  type NodeRow,
} from './retry-call-path';

const TOP = 'wf-top';
const SUB = 'wf-sub';

const parent = (
  id: string,
  workflowId: string,
  over: Partial<Node> = {},
): NodeRow => ({
  row: { id: `ne-${id}` } as NodeExecution,
  node: {
    id,
    workflowId,
    type: 'workflow',
    containerId: null,
    ...over,
  } as Node,
});
const target = (workflowId: string, containerId: string | null = null) =>
  ({ workflowId, containerId }) as Node;
const execution = { workflowId: TOP };

describe('resolveCallPath', () => {
  const call = parent('call', TOP);

  it('컨테이너 밖의 Workflow 노드로만 이어진 사슬이면 그대로 돌려준다', () => {
    const chain = { parents: [call, parent('mid', 'wf-mid')], complete: true };
    expect(resolveCallPath(execution, target(SUB), chain)).toEqual(
      chain.parents,
    );
  });

  it.each([
    ['부모가 없으면', []],
    ['부모가 Parallel 노드뿐이면', [parent('par', TOP, { type: 'parallel' })]],
  ])(
    '실행의 워크플로우에 있는 노드이고 %s 맨 바깥 그래프로 본다',
    (_when, parents) => {
      expect(
        resolveCallPath(execution, target(TOP), { parents, complete: true }),
      ).toEqual([]);
    },
  );

  it('사슬이 끊겼어도 호출 노드가 없고 노드가 실행의 워크플로우에 있으면 맨 바깥 그래프로 본다', () => {
    expect(
      resolveCallPath(execution, target(TOP), { parents: [], complete: false }),
    ).toEqual([]);
  });

  it.each<[string, NodeRow[], boolean, Node]>([
    ['부모가 없는데 노드가 다른 워크플로우에 있으면', [], true, target(SUB)],
    ['사슬이 도중에 끊겼으면', [call], false, target(SUB)],
    [
      '맨 바깥 호출 노드가 실행의 워크플로우에 없으면',
      [parent('call', 'wf-other')],
      true,
      target(SUB),
    ],
    [
      '호출 노드가 컨테이너 본문에 있으면',
      [parent('call', TOP, { containerId: 'loop' })],
      true,
      target(SUB),
    ],
    [
      '사슬에 Workflow 가 아닌 노드가 끼어 있으면',
      [parent('par', TOP, { type: 'parallel' }), call],
      true,
      target(SUB),
    ],
    ['노드가 컨테이너 본문에 있으면', [call], true, target(SUB, 'loop')],
  ])('%s 이어 갈 수 없다', (_when, parents, complete, node) => {
    expect(resolveCallPath(execution, node, { parents, complete })).toBeNull();
  });
});

describe('callPathFrames', () => {
  it('호출 노드마다 그 노드가 부른 워크플로우와 재귀 깊이를 적는다', () => {
    expect(
      callPathFrames({ recursionDepth: 2 }, target(SUB), [
        parent('top-call', TOP),
        parent('mid-call', 'wf-mid'),
      ]),
    ).toEqual([
      { workflowId: 'wf-mid', invokerNodeId: 'top-call', recursionDepth: 3 },
      { workflowId: SUB, invokerNodeId: 'mid-call', recursionDepth: 4 },
    ]);
  });
});
