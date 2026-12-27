import type { RestoredStep } from '../../../shared/execution-resume/restored-call.types';
import type { Node } from '../../nodes/entities/node.entity';
import {
  GraphTraversalService,
  type ReplayGraph,
} from './graph-traversal.service';
import type { GraphEdge } from './graph-builder';
import { topologicalSort } from './topological-sort';

describe('GraphTraversalService.isPortFiltered', () => {
  const svc = new GraphTraversalService();

  it('포트를 고르지 않은 출력은 error 를 뺀 모든 연결선을 연다', () => {
    for (const output of [{ a: 1 }, null, undefined, 'text', [1, 2]]) {
      expect(svc.isPortFiltered(output, 'out')).toBe(false);
      expect(svc.isPortFiltered(output, 'case_1')).toBe(false);
      expect(svc.isPortFiltered(output, 'error')).toBe(true);
    }
  });

  it('_selectedPort 키가 있어도 값이 undefined 면 고르지 않은 것과 같다', () => {
    const output = { _selectedPort: undefined };
    expect(svc.isPortFiltered(output, 'out')).toBe(false);
    expect(svc.isPortFiltered(output, 'error')).toBe(true);
  });

  it('_selectedPort 가 null 이면 어떤 포트와도 같지 않아 모든 연결선을 닫는다(기존 동작)', () => {
    const output = { _selectedPort: null };
    expect(svc.isPortFiltered(output, 'out')).toBe(true);
    expect(svc.isPortFiltered(output, 'error')).toBe(true);
  });

  it('빈 배열 선택도 고르지 않은 것과 같다', () => {
    const output = { _selectedPort: [] };
    expect(svc.isPortFiltered(output, 'out')).toBe(false);
    expect(svc.isPortFiltered(output, 'error')).toBe(true);
  });

  it('error 를 고르면 error 연결선만 연다', () => {
    const output = { _selectedPort: 'error' };
    expect(svc.isPortFiltered(output, 'error')).toBe(false);
    expect(svc.isPortFiltered(output, 'out')).toBe(true);
  });

  it('_selectedPort 가 빈 문자열이면 고른 것으로 보아 이름 있는 연결선을 모두 닫는다(기존 동작)', () => {
    const output = { _selectedPort: '' };
    expect(svc.isPortFiltered(output, 'out')).toBe(true);
    expect(svc.isPortFiltered(output, 'error')).toBe(true);
  });

  it('배열 선택은 포함 여부로 판단한다', () => {
    const output = { _selectedPort: ['a', 'error'] };
    expect(svc.isPortFiltered(output, 'a')).toBe(false);
    expect(svc.isPortFiltered(output, 'error')).toBe(false);
    expect(svc.isPortFiltered(output, 'b')).toBe(true);
  });
});

describe('GraphTraversalService.propagateReachability', () => {
  const svc = new GraphTraversalService();
  const edge = (sourcePort: string, targetNodeId: string): GraphEdge =>
    ({ sourceNodeId: 'n', sourcePort, targetNodeId }) as GraphEdge;

  it('성공 출력(포트 없음)은 동적 에러 포트 연결선을 열지 않는다', () => {
    const reachable = new Set<string>();
    svc.propagateReachability(
      'n',
      new Map([['n', [edge('out', 'next'), edge('error', 'handler')]]]),
      { n: { ok: true } },
      reachable,
    );
    expect([...reachable]).toEqual(['next']);
  });

  it('error 를 고른 출력은 error 연결선의 대상만 연다', () => {
    const reachable = new Set<string>();
    svc.propagateReachability(
      'n',
      new Map([['n', [edge('out', 'next'), edge('error', 'handler')]]]),
      { n: { _selectedPort: 'error', error: { message: 'boom' } } },
      reachable,
    );
    expect([...reachable]).toEqual(['handler']);
  });
});

describe('GraphTraversalService.advanceFrom', () => {
  const svc = new GraphTraversalService();
  const edge = (sourcePort: string, targetNodeId: string) =>
    ({ sourceNodeId: 'n', sourcePort, targetNodeId }) as GraphEdge;
  /** 순서는 top · mid · n · next 다. `n` 에서 앞으로 가는 연결선은 `out` 하나고 나머지 포트로는 되돌아간다. */
  const advance = (output: unknown, reachable: Set<string>) =>
    svc.advanceFrom(
      {
        sortedNodeIds: ['top', 'mid', 'n', 'next'],
        outgoingEdgeMap: new Map([['n', [edge('out', 'next')]]]),
        backEdgeMap: new Map([
          [
            'n',
            [
              { edge: edge('error', 'top'), targetIndex: 0 },
              { edge: edge('again', 'mid'), targetIndex: 1 },
            ],
          ],
        ]),
      },
      2,
      { n: output },
      reachable,
    );

  it('되돌아가는 연결선을 고르지 않았으면 다음 노드를 열고 다음 순서로 간다', () => {
    const reachable = new Set<string>();
    expect(advance({ _selectedPort: 'out' }, reachable)).toBe(3);
    expect([...reachable]).toEqual(['next']);
  });

  it('고른 포트의 연결선으로 되돌아가고 그 구간에서 열어 둔 노드를 닫는다', () => {
    const reachable = new Set(['top', 'mid', 'n', 'next']);
    expect(advance({ _selectedPort: 'again' }, reachable)).toBe(1);
    expect([...reachable].sort()).toEqual(['mid', 'next', 'top']);
  });

  it('포트를 고르지 않은 출력은 error 연결선으로 되돌아가지 않는다', () => {
    const reachable = new Set<string>();
    expect(advance({ ok: true }, reachable)).toBe(1);
    expect([...reachable].sort()).toEqual(['mid', 'next']);
  });
});

describe('GraphTraversalService.replaySteps', () => {
  const svc = new GraphTraversalService();
  type EdgeSpec = [source: string, port: string, target: string];

  /** `back` 은 되돌아가는 연결선이다. */
  const graphOf = (
    nodeIds: string[],
    forward: EdgeSpec[],
    back: EdgeSpec[] = [],
    types: Record<string, string> = {},
  ): ReplayGraph => {
    const toEdge = ([sourceNodeId, sourcePort, targetNodeId]: EdgeSpec) =>
      ({
        id: `${sourceNodeId}.${sourcePort}`,
        sourceNodeId,
        sourcePort,
        targetNodeId,
      }) as unknown as GraphEdge;
    const forwardEdges = forward.map(toEdge);
    const backEdges = back.map(toEdge);
    const sortedNodeIds = topologicalSort(
      nodeIds.map((id) => ({ id })) as Parameters<typeof topologicalSort>[0],
      forwardEdges,
    );
    const sortedIndexMap = new Map(sortedNodeIds.map((id, i) => [id, i]));
    return {
      sortedNodeIds,
      sortedIndexMap,
      forwardEdges,
      nodeMap: new Map(
        nodeIds.map((id) => [
          id,
          { id, type: types[id] ?? 'step', category: 'logic' } as Node,
        ]),
      ),
      ...svc.buildEdgeIndexes(
        [...forwardEdges, ...backEdges],
        backEdges,
        sortedIndexMap,
      ),
    };
  };
  const done = (nodeId: string, over: Partial<RestoredStep> = {}) => ({
    rowId: `row-${nodeId}`,
    nodeId,
    routing: {},
    opensNext: true,
    ...over,
  });
  const port = (name: string) => ({ routing: { _selectedPort: name } });
  const replay = (graph: ReplayGraph, steps: RestoredStep[]) => {
    const { reachable, executedNodes } = svc.replaySteps(graph, steps);
    return {
      reachable: [...reachable].sort(),
      executed: [...executedNodes].sort(),
    };
  };

  it('끝난 노드가 없으면 시작 노드만 연다', () => {
    const graph = graphOf(['a', 'b'], [['a', 'out', 'b']]);
    expect(replay(graph, [])).toEqual({ reachable: ['a'], executed: [] });
  });

  it('갈라진 갈래 가운데 끝나지 않은 노드를 연다', () => {
    const graph = graphOf(
      ['a', 'b', 'c', 'd'],
      [
        ['a', 'out', 'b'],
        ['a', 'out', 'c'],
        ['b', 'out', 'd'],
      ],
    );
    expect(replay(graph, [done('a'), done('b')])).toEqual({
      reachable: ['c', 'd'],
      executed: ['a', 'b'],
    });
  });

  it('이어 가지 않는 단계는 끝난 노드로만 치고 다음 노드를 열지 않는다', () => {
    const graph = graphOf(['a', 'b'], [['a', 'out', 'b']]);
    expect(replay(graph, [done('a', { opensNext: false })])).toEqual({
      reachable: [],
      executed: ['a'],
    });
  });

  it('에러 연결선이 없는 노드의 실패는 끝난 것으로 치지 않는다', () => {
    const failed = done('a', { ...port('error'), failed: true });
    expect(replay(graphOf(['a', 'b'], [['a', 'out', 'b']]), [failed])).toEqual({
      reachable: ['a'],
      executed: [],
    });
    expect(
      replay(graphOf(['a', 'b'], [['a', 'error', 'b']]), [failed]),
    ).toEqual({ reachable: ['b'], executed: ['a'] });
  });

  it('되돌아가면 그 구간에서 열어 둔 노드를 닫고 돌아간 노드를 연다', () => {
    const graph = graphOf(
      ['top', 'left', 'last', 'side'],
      [
        ['top', 'left', 'left'],
        ['top', 'left', 'side'],
        ['left', 'out', 'last'],
      ],
      [['last', 'again', 'top']],
    );
    expect(graph.sortedNodeIds).toEqual(['top', 'left', 'side', 'last']);
    const round = [
      done('top', port('left')),
      done('left'),
      done('last', port('again')),
    ];
    expect(replay(graph, round)).toEqual({
      reachable: ['top'],
      executed: ['last', 'left', 'top'],
    });
    // 둘째 바퀴는 이번에 고른 포트만 따른다.
    expect(
      replay(graph, [...round, done('top', port('none'))]).reachable,
    ).toEqual([]);
  });

  it('지금 그래프에 없는 노드의 단계는 건너뛴다', () => {
    const graph = graphOf(['a', 'b'], [['a', 'out', 'b']]);
    expect(replay(graph, [done('gone'), done('a')])).toEqual({
      reachable: ['b'],
      executed: ['a'],
    });
  });

  describe('Parallel', () => {
    const graph = graphOf(
      ['p', 'x', 'y', 'join'],
      [
        ['p', 'branch_0', 'x'],
        ['p', 'branch_1', 'y'],
        ['x', 'out', 'join'],
        ['y', 'out', 'join'],
      ],
      [],
      { p: 'parallel' },
    );
    const body = [
      done('x', { withinRowId: 'row-p' }),
      done('y', { withinRowId: 'row-p' }),
    ];

    it.each([
      ['병렬 분기 수를 아는 출력', 2],
      ['병렬 분기 수가 없는 옛 출력', undefined],
    ])(
      '마친 Parallel 은 본문을 끝난 노드로 치고 본문 뒤의 노드를 연다: %s',
      (_name, branchCount) => {
        const finished = done('p', {
          routing: { _selectedPort: 'done', branchCount },
        });
        expect(replay(graph, [finished, ...body])).toEqual({
          reachable: ['join'],
          executed: ['p', 'x', 'y'],
        });
      },
    );

    it('마친 Parallel 이 쓰지 않은 병렬 분기의 본문은 끝난 노드로 치지 않는다', () => {
      const finished = done('p', {
        routing: { _selectedPort: 'done', branchCount: 1 },
      });
      expect(replay(graph, [finished, body[0]]).executed).not.toContain('y');
    });

    it('도중에 멈춘 Parallel 은 본문이 끝났어도 처음부터 다시 연다', () => {
      expect(replay(graph, body)).toEqual({ reachable: ['p'], executed: [] });
    });
  });
});
