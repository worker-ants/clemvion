import { NodeExecution } from '../node-executions/entities/node-execution.entity';
import { Node } from '../nodes/entities/node.entity';
import {
  callPathFrames,
  resolveCallPath,
  withCallDepth,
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
const execution = { workflowId: TOP, recursionDepth: 0 };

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

  it.each<[string, NodeRow[], boolean, Node]>([
    ['부모가 없는데 노드가 다른 워크플로우에 있으면', [], true, target(SUB)],
    ['사슬이 도중에 끊겼으면', [call], false, target(SUB)],
    [
      '사슬이 끊겨 호출 노드가 있었는지 모르면 노드가 실행의 워크플로우에 있어도',
      [],
      false,
      target(TOP),
    ],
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

  describe('턴이 끝날 때 적은 호출 깊이가 있으면', () => {
    // 워크플로우가 자기 자신을 부르면 안쪽 노드도 실행의 워크플로우에 있다. 호출 노드를 지우면 부모가 NULL 이 된다.
    const inner = target(TOP);
    const noParent = { parents: [], complete: true };

    it('호출 노드가 지워져 사슬이 깊이보다 짧으면 이어 갈 수 없다', () => {
      expect(resolveCallPath(execution, inner, noParent, 1)).toBeNull();
      expect(
        resolveCallPath(
          execution,
          inner,
          { parents: [call], complete: true },
          2,
        ),
      ).toBeNull();
    });

    it('사슬의 길이와 같으면 그대로 이어 간다', () => {
      expect(resolveCallPath(execution, inner, noParent, 0)).toEqual([]);
      expect(
        resolveCallPath(
          execution,
          inner,
          { parents: [call], complete: true },
          1,
        ),
      ).toEqual([call]);
    });

    it('비동기로 불린 실행은 그 실행의 깊이부터 센다', () => {
      const child = { workflowId: TOP, recursionDepth: 2 };
      expect(resolveCallPath(child, inner, noParent, 2)).toEqual([]);
      expect(resolveCallPath(child, inner, noParent, 3)).toBeNull();
    });
  });
});

describe('withCallDepth', () => {
  it('다시 시도할 상태에 노드가 돈 호출 깊이를 적고 받은 값은 바꾸지 않는다', () => {
    const output = {
      port: 'error',
      _retryState: { lastUserMessage: 'hi' },
    };

    expect(withCallDepth(output, { recursionDepth: 2 })).toEqual({
      port: 'error',
      _retryState: { lastUserMessage: 'hi', callDepth: 2 },
    });
    expect(output._retryState).toEqual({ lastUserMessage: 'hi' });
  });

  it.each([
    ['다시 시도할 상태가 없는 출력', { port: 'error' }],
    ['객체가 아닌 출력', null],
  ])('%s은 그대로 돌려준다', (_name, output) => {
    expect(withCallDepth(output, { recursionDepth: 1 })).toBe(output);
  });
});

describe('callPathFrames', () => {
  it('호출 노드마다 그 노드가 부른 워크플로우와 재귀 깊이를 적는다', () => {
    expect(
      callPathFrames({ recursionDepth: 2 }, target(SUB), [
        parent('top-call', TOP, { config: { timeout: 0 } }),
        parent('mid-call', 'wf-mid', { config: { timeout: 0 } }),
      ]),
    ).toEqual([
      { workflowId: 'wf-mid', invokerNodeId: 'top-call', recursionDepth: 3 },
      { workflowId: SUB, invokerNodeId: 'mid-call', recursionDepth: 4 },
    ]);
  });

  it('호출마다 지금 노드 설정의 시간 한도를 적고 누적 실행 시간은 0 에서 시작한다 (REQ-SUBWF-012)', () => {
    const frames = callPathFrames({ recursionDepth: 0 }, target(SUB), [
      parent('top-call', TOP, { config: { timeout: 20 } }),
      // 설정이 없으면 핸들러와 같은 기본값(300초)을 쓴다.
      parent('mid-call', 'wf-mid', { config: {} }),
      parent('unlimited', 'wf-in', { config: { timeout: 0 } }),
    ]);

    expect(frames).toEqual([
      expect.objectContaining({ timeoutMs: 20_000, activeRunningMs: 0 }),
      expect.objectContaining({ timeoutMs: 300_000, activeRunningMs: 0 }),
      expect.not.objectContaining({
        timeoutMs: expect.anything() as unknown,
      }),
    ]);
    expect(frames[2]).not.toHaveProperty('activeRunningMs');
  });
});
