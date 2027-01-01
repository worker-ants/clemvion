import type { Edge } from '../../edges/entities/edge.entity';
import type { Node } from '../../nodes/entities/node.entity';
import { assertContainerBodyInputWaitAllowed } from './container-input-wait';
import { ParallelPrecheck } from './parallel-precheck';
import { edge, kindOf, node } from '../__test-utils__/precheck-fixtures';

const graphOf = (nodes: Node[], edges: Edge[] = []) =>
  new ParallelPrecheck(kindOf).buildParallelCheckGraph(nodes, edges);

// CLE-T-2YDAQQ — 늘 입력을 기다리는 노드는 회차 안이 아니라 첫 회차 전에 막는다.
describe('assertContainerBodyInputWaitAllowed (CLE-T-2YDAQQ)', () => {
  const inBody = (id: string, type: string, extra: Partial<Node> = {}) =>
    node(id, type, { containerId: 'c', ...extra });
  const check = (children: Node[], edges: Edge[]) => () => {
    const container = node('c', 'container');
    assertContainerBodyInputWaitAllowed(
      container,
      graphOf([container, ...children], edges),
      kindOf,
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

  it('비활성 노드를 거치지 않는 다른 길로도 닿으면 막는다', () => {
    expect(
      check(
        [
          inBody('a', 't', { isDisabled: true }),
          inBody('b', 't'),
          inBody('f', 'form'),
        ],
        [
          edge('c', 'body', 'a'),
          edge('c', 'body', 'b'),
          edge('a', 'out', 'f'),
          edge('b', 'out', 'f'),
        ],
      ),
    ).toThrow(FORM_ERROR);
  });

  it('안쪽 컨테이너 본문까지 내려가고 가장 가까운 컨테이너를 적는다', () => {
    expect(
      check(
        [inBody('in', 'container'), node('f', 'form', { containerId: 'in' })],
        [edge('c', 'body', 'in'), edge('in', 'body', 'f')],
      ),
    ).toThrow('Blocking node "F" inside container "IN" is not supported.');
  });

  it('containerId 가 돌고 도는 그래프에서도 끝난다', () => {
    const c = node('c', 'container', { containerId: 'd' });
    const d = node('d', 'container', { containerId: 'c' });
    const graph = graphOf(
      [c, d],
      [edge('c', 'body', 'd'), edge('d', 'body', 'c')],
    );
    expect(() =>
      assertContainerBodyInputWaitAllowed(c, graph, kindOf),
    ).not.toThrow();
  });
});
