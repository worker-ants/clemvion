import type { Edge } from '../../edges/entities/edge.entity';
import type { Node } from '../../nodes/entities/node.entity';
import type { ExecutionContext } from '../../../nodes/core/node-handler.interface';
import type { NodeTypeMetadata } from '../../../nodes/core/node-type-metadata';
import type { GraphEdge } from './graph-builder';
import {
  ParallelPrecheck,
  parallelDepthOf,
  type ParallelCheckGraph,
} from './parallel-precheck';

type Kind = NodeTypeMetadata['kind'];

const node = (
  id: string,
  type: string,
  extra: Partial<Pick<Node, 'label' | 'containerId' | 'isDisabled'>> = {},
): Node => ({ id, type, label: id.toUpperCase(), ...extra }) as Node;

const edge = (
  sourceNodeId: string,
  sourcePort: string,
  targetNodeId: string,
): GraphEdge & Edge =>
  ({
    id: `${sourceNodeId}-${sourcePort}-${targetNodeId}`,
    sourceNodeId,
    sourcePort,
    targetNodeId,
    targetPort: 'in',
  }) as GraphEdge & Edge;

/** 타입 이름을 그대로 종류로 쓴다. 표에 없는 타입은 `standard` 다. */
const kindOf = (type: string): Kind =>
  (
    ({
      parallel: 'parallel',
      container: 'container',
      background: 'background',
      form: 'blocking',
    }) as Record<string, Kind>
  )[type] ?? 'standard';

describe('ParallelPrecheck (CLE-T-8PAPKV)', () => {
  let precheck: ParallelPrecheck;
  let kindSpy: jest.Mock<Kind, [string]>;

  beforeEach(() => {
    kindSpy = jest.fn(kindOf);
    precheck = new ParallelPrecheck(kindSpy);
  });

  const graphOf = (nodes: Node[], edges: Edge[] = []): ParallelCheckGraph =>
    precheck.buildParallelCheckGraph(nodes, edges);

  describe('buildParallelCheckGraph', () => {
    // CLE-T-0DGHGF — 컨테이너 회차마다 `runParallel` 이 불려도 사전 검사 그래프는 노드 ·
    // 연결선 배열 참조 기준으로 1회만 만든다. 연결선 배열이 다르면 낡은 연결선을 쓰지 않도록 다시 만든다.
    it('같은 배열이면 그래프를 다시 쓰고 연결선 배열이 다르면 다시 만든다', () => {
      const nodes = [node('n1', 't')];
      const edges: Edge[] = [];
      const first = precheck.buildParallelCheckGraph(nodes, edges);
      expect(precheck.buildParallelCheckGraph(nodes, edges)).toBe(first);

      const otherEdges = [edge('n1', 'out', 'n1')];
      const rebuilt = precheck.buildParallelCheckGraph(nodes, otherEdges);
      expect(rebuilt).not.toBe(first);
      expect(rebuilt.allEdges).toBe(otherEdges);
      // 다른 노드 배열은 캐시와 무관하게 새 그래프다.
      expect(precheck.buildParallelCheckGraph([...nodes], edges)).not.toBe(
        first,
      );
    });

    it('캐시는 인스턴스마다 따로 둔다', () => {
      const nodes = [node('n1', 't')];
      const edges: Edge[] = [];
      const first = precheck.buildParallelCheckGraph(nodes, edges);
      expect(
        new ParallelPrecheck(kindOf).buildParallelCheckGraph(nodes, edges),
      ).not.toBe(first);
    });

    it('컨테이너 본문 노드를 containerId 로 묶는다', () => {
      const graph = graphOf([
        node('c', 'container'),
        node('a', 't', { containerId: 'c' }),
        node('b', 't', { containerId: 'c' }),
        node('x', 't'),
      ]);
      expect(graph.childrenByContainer.get('c')?.map((n) => n.id)).toEqual([
        'a',
        'b',
      ]);
      expect(graph.nodeMap.get('x')?.id).toBe('x');
    });
  });

  describe('planParallelBody', () => {
    // parallel-p2 §2-4 런타임 가드: 깊이 2 병렬 분기 본문 안의 Parallel 을
    // PARALLEL_NESTED_DEPTH_EXCEEDED 로 던진다. 저장 규칙(parallel:nested-depth-exceeded)은
    // parallel.schema.spec.ts 가 따로 본다.
    it('깊이 2 병렬 분기 본문에 Parallel 이 또 있으면 PARALLEL_NESTED_DEPTH_EXCEEDED 를 던진다', () => {
      const inner = node('p2', 'parallel', { label: 'Inner' });
      const innermost = node('p3', 'parallel', { label: 'Innermost' });
      const forwardEdges = [edge('p2', 'branch_0', 'p3')];
      // 이 테스트의 연결선은 실행 그래프의 순방향 연결선이다. 컨테이너가 없으므로 검사
      // 그래프에는 노드만 넣는다.
      const plan = (
        parallelNode: Node,
        allNodes: Node[],
        edges: GraphEdge[],
        depth: number,
      ) =>
        precheck.planParallelBody(
          parallelNode,
          graphOf(allNodes),
          edges,
          [],
          1,
          depth,
        );

      expect(() => plan(inner, [inner, innermost], forwardEdges, 2)).toThrow(
        /PARALLEL_NESTED_DEPTH_EXCEEDED/,
      );

      // 깊이 1(맨 바깥)은 한 단계 중첩을 허용한다. 본문에 안쪽 Parallel(p3)이 들어 있어
      // 위 throw 가 연결선 모양의 우연이 아니라 「본문 안 Parallel + 깊이 초과」 조건임을 확정한다.
      const planDepth1 = plan(inner, [inner, innermost], forwardEdges, 1);
      expect(planDepth1.allBodyNodeIds.has('p3')).toBe(true);

      // CLE-T-GGZSC2 — 깊이 1 계획이 안쪽 Parallel 본문도 미리 검사한다. 세 단계
      // (p1 → p2 → p3)면 바깥 Parallel 을 계획하는 시점에 던진다.
      const outer = node('p1', 'parallel', { label: 'Outer' });
      expect(() =>
        plan(
          outer,
          [outer, inner, innermost],
          [edge('p1', 'branch_0', 'p2'), ...forwardEdges],
          1,
        ),
      ).toThrow(/^PARALLEL_NESTED_DEPTH_EXCEEDED: /);
    });

    it('병렬 분기 본문의 블로킹 노드는 PARALLEL_INVALID_CHILD 로 막는다', () => {
      const par = node('p', 'parallel');
      const form = node('f', 'form');
      expect(() =>
        precheck.planParallelBody(
          par,
          graphOf([par, form]),
          [edge('p', 'branch_0', 'f')],
          [],
          2,
          1,
        ),
      ).toThrow(
        'PARALLEL_INVALID_CHILD: Blocking node "F" inside Parallel node "P" is not supported.',
      );
    });

    it('병렬 분기 본문에 걸친 되돌아가는 연결선은 PARALLEL_BACK_EDGE 로 막는다', () => {
      const par = node('p', 'parallel');
      const a = node('a', 't');
      expect(() =>
        precheck.planParallelBody(
          par,
          graphOf([par, a]),
          [edge('p', 'branch_0', 'a')],
          [edge('a', 'out', 'p')],
          2,
          1,
        ),
      ).toThrow(/^PARALLEL_BACK_EDGE: /);
    });

    // CLE-T-B7A8B2 — 병렬 분기 안 Background 의 `background` 연결선 뒤에서만 닿는 노드는
    // 워커가 새 컨텍스트에서 실행한다. 병렬 분기 본문으로 검사하지 않고 그 안 Parallel 은
    // 깊이 1부터 센다(REQ-PARALLEL-036). 블로킹 노드는 막지 않는다(REQ-BGRUN-010).
    describe('병렬 분기 안 Background 본문 (CLE-T-B7A8B2)', () => {
      const outer = node('p1', 'parallel', { label: 'Outer' });
      const inner = node('p2', 'parallel', { label: 'Inner' });
      const bg = node('bg', 'background');
      const bodyP = node('p3', 'parallel', { label: 'BodyP' });
      const plan = (nodes: Node[], edges: GraphEdge[]) =>
        precheck.planParallelBody(outer, graphOf(nodes), edges, [], 2, 1);

      it('Parallel → Parallel → Background → Parallel 은 깊이를 넘지 않는다', () => {
        expect(() =>
          plan(
            [outer, inner, bg, bodyP],
            [
              edge('p1', 'branch_0', 'p2'),
              edge('p2', 'branch_0', 'bg'),
              edge('bg', 'background', 'p3'),
            ],
          ),
        ).not.toThrow();
      });

      it('Background 본문 안에서 Parallel 이 세 겹이면 던진다', () => {
        const p4 = node('p4', 'parallel', { label: 'P4' });
        const p5 = node('p5', 'parallel', { label: 'P5' });
        expect(() =>
          plan(
            [outer, bg, bodyP, p4, p5],
            [
              edge('p1', 'branch_0', 'bg'),
              edge('bg', 'background', 'p3'),
              edge('p3', 'branch_0', 'p4'),
              edge('p4', 'branch_0', 'p5'),
            ],
          ),
        ).toThrow(/^PARALLEL_NESTED_DEPTH_EXCEEDED: Nested Parallel node "P4"/);
      });

      it('Background 본문의 블로킹 노드는 막지 않는다', () => {
        const form = node('f', 'form');
        expect(() =>
          plan(
            [outer, bg, form],
            [edge('p1', 'branch_0', 'bg'), edge('bg', 'background', 'f')],
          ),
        ).not.toThrow();
      });

      it('Background 본문 안 컨테이너의 Parallel 도 깊이 1 이다', () => {
        const container = node('c', 'container', { label: 'Loop' });
        const cp = node('cp', 'parallel', { containerId: 'c' });
        const cp2 = node('cp2', 'parallel', { containerId: 'c' });
        const graph = precheck.buildParallelCheckGraph(
          [outer, inner, bg, container, cp, cp2],
          [edge('c', 'body', 'cp'), edge('cp', 'branch_0', 'cp2')] as Edge[],
        );
        expect(() =>
          precheck.planParallelBody(
            outer,
            graph,
            [
              edge('p1', 'branch_0', 'p2'),
              edge('p2', 'branch_0', 'bg'),
              edge('bg', 'background', 'c'),
            ],
            [],
            2,
            1,
          ),
        ).not.toThrow();
      });

      it('Background 의 다른 포트 뒤나 다른 경로로도 닿는 노드는 병렬 분기 본문으로 검사한다', () => {
        const form = node('f', 'form');
        expect(() =>
          plan(
            [outer, bg, form],
            [edge('p1', 'branch_0', 'bg'), edge('bg', 'out', 'f')],
          ),
        ).toThrow(/^PARALLEL_INVALID_CHILD: /);
        // 같은 병렬 분기 안에서 Background 를 거치지 않고도 p3 에 닿는다(bg.out → x → p3).
        const x = node('x', 't');
        expect(() =>
          plan(
            [outer, inner, bg, x, bodyP],
            [
              edge('p1', 'branch_0', 'p2'),
              edge('p2', 'branch_0', 'bg'),
              edge('bg', 'background', 'p3'),
              edge('bg', 'out', 'x'),
              edge('x', 'out', 'p3'),
            ],
          ),
        ).toThrow(/^PARALLEL_NESTED_DEPTH_EXCEEDED: /);
      });
    });

    it('병렬 분기마다 본문 · 위상 순서 · 입구 · 출구를 계획한다', () => {
      // p.branch_0 → a → b → m, p.branch_1 → c → m (m 은 합류 노드)
      const nodes = ['a', 'b', 'c', 'm'].map((id) => node(id, 't'));
      const par = node('p', 'parallel');
      const plan = precheck.planParallelBody(
        par,
        graphOf([par, ...nodes]),
        [
          edge('p', 'branch_0', 'a'),
          edge('a', 'out', 'b'),
          edge('b', 'out', 'm'),
          edge('p', 'branch_1', 'c'),
          edge('c', 'out', 'm'),
        ],
        [],
        2,
        1,
      );
      expect(plan.joinNodeIds).toEqual(new Set(['m']));
      expect(plan.branches.map((b) => b.branchPort)).toEqual([
        'branch_0',
        'branch_1',
      ]);
      expect(plan.branches[0].sortedNodeIds).toEqual(['a', 'b']);
      expect(plan.branches[0].entryNodeIds).toEqual(new Set(['a']));
      expect(plan.exitNodeIds).toEqual(new Set(['b', 'c']));
      expect(plan.branches[0].outgoingEdgeMap.get('a')).toHaveLength(1);
      expect(plan.branches[1].bodyNodeIds).toEqual(new Set(['c']));
    });
  });

  // CLE-T-0DGHGF — 본문이 빈 병렬 분기(연결선이 없는 `branch_N`)는 본문 검사를 건너뛴다.
  it('안쪽 Parallel 본문 검사는 본문이 있는 병렬 분기만 본다', () => {
    const internals = precheck as unknown as {
      assertNestedParallelBodyAllowed: (
        parallelNode: Node,
        forwardEdges: GraphEdge[],
        graph: ParallelCheckGraph,
        depth: number,
      ) => void;
      assertParallelBranchChildrenAllowed: (...args: unknown[]) => void;
    };
    const spy = jest
      .spyOn(internals, 'assertParallelBranchChildrenAllowed')
      .mockImplementation(() => undefined);
    internals.assertNestedParallelBodyAllowed(
      node('p2', 'parallel', { label: 'Inner' }),
      [edge('p2', 'branch_0', 'a')],
      graphOf([]),
      1,
    );
    // 병렬 분기는 최대 16개지만 본문이 있는 `branch_0` 하나만 검사한다.
    expect(spy).toHaveBeenCalledTimes(1);
  });

  describe('assertContainerBodyParallelsAllowed', () => {
    it('컨테이너 본문의 Parallel 이 한도를 넘는 깊이에서 돌면 던진다', () => {
      const container = node('c', 'container', { label: 'Loop' });
      const par = node('p', 'parallel', { containerId: 'c' });
      const graph = graphOf([container, par], [
        edge('c', 'body', 'p'),
      ] as Edge[]);
      expect(() =>
        precheck.assertContainerBodyParallelsAllowed(container, graph, 2),
      ).not.toThrow();
      expect(() =>
        precheck.assertContainerBodyParallelsAllowed(container, graph, 3),
      ).toThrow(
        'PARALLEL_NESTED_DEPTH_EXCEEDED: Parallel node "P" in the body of container "Loop" would run at nesting depth 3. Parallel nesting depth > 2 is not supported.',
      );
    });

    it('Background 본문으로만 닿는 Parallel 은 깊이 1 부터 센다 (CLE-T-BTR4ZA)', () => {
      // c.body → bg, bg.background → p (p 는 Background 본문 쪽에만 있다)
      const container = node('c', 'container');
      const bg = node('bg', 'background', { containerId: 'c' });
      const par = node('p', 'parallel', { containerId: 'c' });
      const graph = graphOf([container, bg, par], [
        edge('c', 'body', 'bg'),
        edge('bg', 'background', 'p'),
      ] as Edge[]);
      // 컨테이너 깊이 3 이어도 Background 본문 Parallel 은 깊이 1 이라 통과한다.
      expect(() =>
        precheck.assertContainerBodyParallelsAllowed(container, graph, 3),
      ).not.toThrow();
    });

    it('containerId 가 돌고 도는 그래프에서도 끝난다', () => {
      const a = node('a', 'container', { containerId: 'b' });
      const b = node('b', 'container', { containerId: 'a' });
      expect(() =>
        precheck.assertContainerBodyParallelsAllowed(a, graphOf([a, b]), 1),
      ).not.toThrow();
    });

    it('노드 종류는 생성자로 받은 조회 함수에 묻는다', () => {
      const container = node('c', 'container');
      const child = node('x', 'custom', { containerId: 'c' });
      precheck.assertContainerBodyParallelsAllowed(
        container,
        graphOf([container, child]),
        1,
      );
      expect(kindSpy).toHaveBeenCalledWith('custom');
    });
  });

  // CLE-T-2YDAQQ — 늘 입력을 기다리는 노드는 회차 안이 아니라 첫 회차 전에 막는다.
  describe('assertContainerBodyInputWaitAllowed (CLE-T-2YDAQQ)', () => {
    const inBody = (id: string, type: string, extra: Partial<Node> = {}) =>
      node(id, type, { containerId: 'c', ...extra });
    const check = (children: Node[], edges: Edge[]) => () => {
      const container = node('c', 'container');
      precheck.assertContainerBodyInputWaitAllowed(
        container,
        graphOf([container, ...children], edges),
      );
    };
    const FORM_ERROR =
      'CONTAINER_INVALID_CHILD: Blocking node "F" inside container "C" is not supported.';

    it('본문에서 닿는 블로킹 노드는 실행 중 가드와 같은 문구로 막는다', () => {
      expect(
        check(
          [inBody('a', 't'), inBody('f', 'form')],
          [edge('c', 'body', 'a'), edge('a', 'out', 'f')],
        ),
      ).toThrow(FORM_ERROR);
    });

    it('어느 포트 뒤에 있든 닿을 수 있으면 막는다', () => {
      expect(
        check(
          [inBody('if', 't'), inBody('b', 't'), inBody('f', 'form')],
          [
            edge('c', 'body', 'if'),
            edge('if', 'true', 'b'),
            edge('if', 'false', 'f'),
          ],
        ),
      ).toThrow(FORM_ERROR);
    });

    it('body 연결선이 없으면 들어오는 연결선이 없는 본문 노드에서 시작한다', () => {
      expect(
        check([inBody('a', 't'), inBody('f', 'form')], [edge('a', 'out', 'f')]),
      ).toThrow(FORM_ERROR);
    });

    it.each<[string, Node[], Edge[]]>([
      [
        '비활성 블로킹 노드',
        [inBody('a', 't'), inBody('f', 'form', { isDisabled: true })],
        [edge('c', 'body', 'a'), edge('a', 'out', 'f')],
      ],
      [
        '비활성 노드를 거쳐야만 닿는 블로킹 노드',
        [inBody('a', 't', { isDisabled: true }), inBody('f', 'form')],
        [edge('c', 'body', 'a'), edge('a', 'out', 'f')],
      ],
      [
        '본문 진입 노드에서 닿지 않는 블로킹 노드',
        [inBody('a', 't'), inBody('f', 'form')],
        [edge('c', 'body', 'a')],
      ],
      [
        'Background 본문의 블로킹 노드',
        [inBody('bg', 'background'), inBody('f', 'form')],
        [edge('c', 'body', 'bg'), edge('bg', 'background', 'f')],
      ],
      [
        '비활성 안쪽 컨테이너 본문의 블로킹 노드',
        [
          inBody('in', 'container', { isDisabled: true }),
          node('f', 'form', { containerId: 'in' }),
        ],
        [edge('c', 'body', 'in'), edge('in', 'body', 'f')],
      ],
    ])('%s는 막지 않는다', (_name, children, edges) => {
      expect(check(children, edges)).not.toThrow();
    });

    it('안쪽 컨테이너 본문까지 내려가고 가장 가까운 컨테이너를 적는다', () => {
      expect(
        check(
          [inBody('in', 'container'), node('f', 'form', { containerId: 'in' })],
          [edge('c', 'body', 'in'), edge('in', 'body', 'f')],
        ),
      ).toThrow('Blocking node "F" inside container "IN" is not supported.');
    });

    it('본문의 비활성 Parallel 에 있는 블로킹 노드는 깊이 검사에서도 막지 않는다', () => {
      const body = (isDisabled: boolean) => {
        const container = node('c', 'container');
        const graph = graphOf(
          [
            container,
            inBody('q', 'parallel', { isDisabled }),
            inBody('f', 'form'),
          ],
          [edge('c', 'body', 'q'), edge('q', 'branch_0', 'f')],
        );
        return () =>
          precheck.assertContainerBodyParallelsAllowed(container, graph, 1);
      };
      expect(body(true)).not.toThrow();
      expect(body(false)).toThrow('PARALLEL_INVALID_CHILD');
    });

    it('containerId 가 돌고 도는 그래프에서도 끝난다', () => {
      const c = node('c', 'container', { containerId: 'd' });
      const d = node('d', 'container', { containerId: 'c' });
      const graph = graphOf(
        [c, d],
        [edge('c', 'body', 'd'), edge('d', 'body', 'c')],
      );
      expect(() =>
        precheck.assertContainerBodyInputWaitAllowed(c, graph),
      ).not.toThrow();
    });
  });

  describe('병렬 분기 계획의 입력 대기 검사 (CLE-T-2YDAQQ)', () => {
    const plan =
      (nodes: Node[], forward: GraphEdge[], all: Edge[] = []) =>
      () =>
        precheck.planParallelBody(
          nodes[0],
          graphOf(nodes, [...(forward as Edge[]), ...all]),
          forward,
          [],
          2,
          1,
        );

    it('병렬 분기 안 컨테이너 본문의 블로킹 노드를 계획할 때 막는다', () => {
      const nodes = [
        node('p', 'parallel'),
        node('c', 'container'),
        node('f', 'form', { containerId: 'c' }),
      ];
      expect(
        plan(nodes, [edge('p', 'branch_0', 'c')], [edge('c', 'body', 'f')]),
      ).toThrow(
        'CONTAINER_INVALID_CHILD: Blocking node "F" inside container "C" is not supported.',
      );
    });

    it('비활성 컨테이너 본문과 비활성 블로킹 노드는 막지 않는다', () => {
      const nodes = [
        node('p', 'parallel'),
        node('c', 'container', { isDisabled: true }),
        node('f', 'form', { containerId: 'c' }),
        node('g', 'form', { isDisabled: true }),
      ];
      expect(
        plan(
          nodes,
          [edge('p', 'branch_0', 'c'), edge('p', 'branch_1', 'g')],
          [edge('c', 'body', 'f')],
        ),
      ).not.toThrow();
    });

    // 일관성 검토 W2 — 병렬 분기 루프도 비활성 노드 뒤로는 나아가지 않는다.
    it('비활성 노드를 거쳐야만 닿는 블로킹 노드는 막지 않는다', () => {
      const nodes = [
        node('p', 'parallel'),
        node('a', 't', { isDisabled: true }),
        node('f', 'form'),
      ];
      const forward = [edge('p', 'branch_0', 'a'), edge('a', 'out', 'f')];
      expect(plan(nodes, forward)).not.toThrow();
      // 다른 길로도 닿으면 막는다.
      expect(
        plan(
          [...nodes, node('b', 't')],
          [...forward, edge('p', 'branch_0', 'b'), edge('b', 'out', 'f')],
        ),
      ).toThrow('PARALLEL_INVALID_CHILD: Blocking node "F"');
    });

    it('비활성 안쪽 Parallel 의 병렬 분기에 있는 블로킹 노드는 막지 않는다', () => {
      const nodes = [
        node('p', 'parallel'),
        node('q', 'parallel', { isDisabled: true }),
        node('f', 'form'),
      ];
      expect(
        plan(nodes, [edge('p', 'branch_0', 'q'), edge('q', 'branch_0', 'f')]),
      ).not.toThrow();
    });

    it('비활성 컨테이너 본문의 Parallel 에 있는 블로킹 노드는 막지 않는다', () => {
      const nodes = [
        node('p', 'parallel'),
        node('c', 'container', { isDisabled: true }),
        node('q', 'parallel', { containerId: 'c' }),
        node('f', 'form', { containerId: 'c' }),
      ];
      expect(
        plan(
          nodes,
          [edge('p', 'branch_0', 'c')],
          [edge('c', 'body', 'q'), edge('q', 'branch_0', 'f')],
        ),
      ).not.toThrow();
    });
  });

  describe('parallelDepthOf', () => {
    it('병렬 분기 컨텍스트면 2, 아니면 1 이다', () => {
      expect(parallelDepthOf({} as ExecutionContext)).toBe(1);
      expect(
        parallelDepthOf({
          parentParallelConcurrency: 4,
        } as unknown as ExecutionContext),
      ).toBe(2);
    });
  });
});
