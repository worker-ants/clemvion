import {
  evaluateGraphCycleWarnings,
  UNESCAPABLE_CYCLE_RULE_ID,
} from '../rules/cycle';
import { GraphRuleEdge, GraphRuleNode } from '../types';

type NodeSpec = string | [type: string, config: Record<string, unknown>];

/** `{ id: type }` 와 `'출발 포트 도착'` 문자열로 그래프를 만든다. */
function graphOf(
  nodes: Record<string, NodeSpec>,
  edges: string[],
): { nodes: GraphRuleNode[]; edges: GraphRuleEdge[] } {
  return {
    nodes: Object.entries(nodes).map(([id, spec]) =>
      typeof spec === 'string'
        ? { id, type: spec }
        : { id, type: spec[0], config: spec[1] },
    ),
    edges: edges.map((text) => {
      const [source, sourceHandle, target] = text.split(' ');
      return { source, sourceHandle, target, targetHandle: 'in' };
    }),
  };
}

function permutations<T>(items: T[]): T[][] {
  if (items.length < 2) return [items];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [
      item,
      ...rest,
    ]),
  );
}

/**
 * 노드와 연결선 순서를 모두 바꿔 가며 평가하고 경고가 붙은 노드 묶음을 겹치지 않게 모은다.
 * 결과가 순서에 기대지 않으면 묶음이 하나뿐이다.
 */
function warnedInAnyOrder(
  nodes: Record<string, NodeSpec>,
  edges: string[],
): string[] {
  const graph = graphOf(nodes, edges);
  const seen = new Set<string>();
  for (const ns of permutations(graph.nodes)) {
    for (const es of permutations(graph.edges)) {
      const ids = evaluateGraphCycleWarnings({ nodes: ns, edges: es }).map(
        (r) => r.nodeId,
      );
      seen.add([...ids].sort().join('+') || '없음');
    }
  }
  return [...seen].sort();
}

it('순환이 없으면 경고가 없다', () => {
  expect(
    warnedInAnyOrder({ a: 'transform', b: 'transform', c: 'transform' }, [
      'a out b',
      'a out c',
      'b out c',
    ]),
  ).toEqual(['없음']);
});

describe('빠져나갈 수 있는 순환', () => {
  it('SOP 에이전트가 범위 밖 문의를 넘기고 돌아오는 구성에는 경고가 없다', () => {
    expect(
      warnedInAnyOrder(
        {
          trigger: 'manual_trigger',
          sop: ['sop_agent', { outOfScopePort: true }],
          ai: 'ai_agent',
          template: 'template',
        },
        [
          'trigger out sop',
          'sop out_of_scope ai',
          'ai out template',
          'template out sop',
        ],
      ),
    ).toEqual(['없음']);
  });

  it('순환 밖으로 나가는 포트가 있는 분기 노드가 순환 가운데 있으면 경고가 없다', () => {
    expect(
      warnedInAnyOrder(
        { a: 'transform', check: 'if_else', b: 'transform', end: 'transform' },
        ['a out check', 'check true end', 'check false b', 'b out a'],
      ),
    ).toEqual(['없음']);
  });

  it('분기 노드에 연결하지 않은 정상 결과 포트가 있으면 경고가 없다', () => {
    expect(
      warnedInAnyOrder({ check: 'if_else', a: 'transform' }, [
        'check true a',
        'a out check',
      ]),
    ).toEqual(['없음']);
  });

  it('멀티턴 정보 추출기가 든 순환에는 경고가 없다', () => {
    expect(
      warnedInAnyOrder(
        {
          extractor: ['information_extractor', { mode: 'multi_turn' }],
          a: 'transform',
        },
        ['extractor completed a', 'a out extractor'],
      ),
    ).toEqual(['없음']);
  });

  it('출구가 있는 노드를 빼고 남은 순환도 다시 본다', () => {
    // s 의 false 포트는 순환에 든 e 로 가지만 e 는 순환 밖으로 나갈 수 있다.
    expect(
      warnedInAnyOrder(
        { a: 'transform', s: 'if_else', e: 'if_else', end: 'transform' },
        ['a out s', 's true a', 's false e', 'e true end', 'e false a'],
      ),
    ).toEqual(['없음']);
  });

  it.each([
    [
      '단일 턴 AI 에이전트의 조건 포트',
      'ai_agent',
      { conditions: [{ id: 'c1' }] },
      'c1',
    ],
    ['멀티턴 AI 에이전트', 'ai_agent', { mode: 'multi_turn' }, 'user_ended'],
    ['스위치의 기본 포트', 'switch', { cases: [{ id: 'k1' }] }, 'k1'],
    [
      '텍스트 분류기의 대체 포트',
      'text_classifier',
      { categories: [{ id: 'k1' }] },
      'k1',
    ],
    [
      '템플릿의 포트 버튼',
      'template',
      {
        buttons: [
          { id: 'b1', type: 'port' },
          { id: 'b2', type: 'port' },
        ],
      },
      'b1',
    ],
    [
      '캐러셀의 전체 버튼과 공통 항목 버튼',
      'carousel',
      {
        mode: 'dynamic',
        buttons: [{ id: 'b1', type: 'port' }],
        itemButtons: [{ id: 'b2', type: 'port' }],
      },
      'b1',
    ],
    [
      '캐러셀 항목의 버튼',
      'carousel',
      {
        mode: 'static',
        items: [
          {
            buttons: [
              { id: 'b1', type: 'port' },
              { id: 'b2', type: 'port' },
            ],
          },
        ],
      },
      'b1',
    ],
  ])(
    '연결하지 않은 포트에서 끝나므로 경고가 없다: %s',
    (_name, type, config, port) => {
      expect(
        warnedInAnyOrder({ a: 'transform', x: [type, config] }, [
          `x ${port} a`,
          'a out x',
        ]),
      ).toEqual(['없음']);
    },
  );

  it('실패했을 때만 되돌아가는 재시도 순환에는 경고가 없다', () => {
    expect(
      warnedInAnyOrder({ call: 'http_request', wait: 'transform' }, [
        'call error wait',
        'wait out call',
      ]),
    ).toEqual(['없음']);
  });

  it.each([
    ['버튼이 없는 템플릿', 'template', {}],
    ['링크 버튼만 있는 템플릿', 'template', { buttons: [{ type: 'link' }] }],
    ['버튼이 없는 캐러셀', 'carousel', {}],
  ])(
    '정상 연결선이 순환 밖으로 나가고 실패했을 때만 되돌아가면 경고가 없다: %s',
    (_name, type, config) => {
      const errorHandling = { policy: 'route_to_error_port' };
      expect(
        warnedInAnyOrder(
          {
            a: 'transform',
            x: [type, { ...config, errorHandling }],
            end: 'transform',
          },
          ['x out end', 'x error a', 'a out x'],
        ),
      ).toEqual(['없음']);
    },
  );

  it('`error` 포트를 순환 밖 노드에 연결하면 경고가 없다', () => {
    expect(
      warnedInAnyOrder(
        { call: 'http_request', a: 'transform', end: 'transform' },
        ['call success a', 'a out call', 'call error end'],
      ),
    ).toEqual(['없음']);
  });

  it('에러 처리 정책이 「에러 포트로 라우팅」이면 통과형 노드의 `error` 포트도 출구다', () => {
    const edges = ['a out b', 'b out a', 'b error end'];
    const routed = { errorHandling: { policy: 'route_to_error_port' } };
    expect(
      warnedInAnyOrder(
        { a: 'transform', b: ['transform', routed], end: 'transform' },
        edges,
      ),
    ).toEqual(['없음']);
    // 정책을 되돌리면 `error` 포트가 없어지므로 남은 연결선은 열리지 않는다.
    expect(
      warnedInAnyOrder(
        { a: 'transform', b: 'transform', end: 'transform' },
        edges,
      ),
    ).toEqual(['b']);
  });

  it.each([
    ['모르는 노드 유형', 'someday_node', undefined],
    ['배열이 아닌 케이스', 'switch', { cases: '{{ $input.cases }}' }],
    ['모양이 다른 케이스', 'switch', { cases: ['k1'] }],
    ['배열이 아닌 조건', 'ai_agent', { conditions: {} }],
    ['배열이 아닌 분류', 'text_classifier', { categories: 'a,b' }],
    ['배열이 아닌 버튼', 'template', { buttons: 'none' }],
    ['배열이 아닌 항목', 'carousel', { mode: 'static', items: 'none' }],
    [
      '배열이 아닌 항목 버튼',
      'carousel',
      { mode: 'static', items: [{ buttons: 'none' }] },
    ],
    ['배열이 아닌 공통 항목 버튼', 'carousel', { itemButtons: 'none' }],
    [
      '정적 캐러셀의 배열이 아닌 전체 버튼',
      'carousel',
      { mode: 'static', buttons: 'none' },
    ],
  ])('포트를 알 수 없으면 경고하지 않는다: %s', (_name, type, config) => {
    const ports = ['default', 'fallback', 'out', 'k1', 'case_0'];
    expect(
      warnedInAnyOrder({ a: 'transform', x: config ? [type, config] : type }, [
        ...ports.map((p) => `x ${p} a`),
        'a out x',
      ]),
    ).toEqual(['없음']);
  });

  it.each([
    ['body', ['loop body child', 'child out loop'], 'in'],
    ['emit', ['loop done child', 'child out loop'], 'emit'],
  ])(
    '컨테이너의 `%s` 연결선은 순환으로 보지 않는다',
    (_port, edges, targetHandle) => {
      const graph = graphOf({ loop: 'loop', child: 'transform' }, edges);
      graph.edges[1].targetHandle = targetHandle;
      expect(evaluateGraphCycleWarnings(graph)).toEqual([]);
    },
  );
});

describe('빠져나갈 수 없는 순환', () => {
  it('통과형 노드만으로 된 순환은 순서와 상관없이 같은 노드에 경고한다', () => {
    expect(
      warnedInAnyOrder({ a: 'transform', b: 'transform', c: 'transform' }, [
        'a out b',
        'b out c',
        'c out a',
      ]),
    ).toEqual(['c']);
  });

  it('자기 자신으로 되돌아가는 통과형 노드에 경고한다', () => {
    const results = evaluateGraphCycleWarnings(
      graphOf({ a: 'transform' }, ['a out a']),
    );
    expect(results).toEqual([
      {
        ruleId: UNESCAPABLE_CYCLE_RULE_ID,
        severity: 'warning',
        nodeId: 'a',
        message: expect.stringContaining('normal path'),
      },
    ]);
  });

  it('바깥 순환의 분기 노드가 안쪽 통과형 순환을 가리지 않는다', () => {
    // 바깥 a → b → check → a 는 check 의 false 포트로 끝난다. 안쪽 b ↔ d 에는 분기 노드가 없다.
    expect(
      warnedInAnyOrder(
        { a: 'transform', b: 'transform', check: 'if_else', d: 'transform' },
        ['a out b', 'b out check', 'check true a', 'b out d', 'd out b'],
      ),
    ).toEqual(['d']);
  });

  it('분기 노드의 정상 결과 포트가 모두 되돌아오면 경고한다', () => {
    expect(
      warnedInAnyOrder({ a: 'transform', b: 'transform', check: 'if_else' }, [
        'a out check',
        'check true a',
        'check false b',
        'b out a',
      ]),
    ).toEqual(['b+check']);
  });

  it('노드가 실패해야만 끝나는 순환에는 경고한다', () => {
    const nodes = {
      trigger: 'manual_trigger',
      ai: 'ai_agent',
      template: 'template',
    };
    expect(
      warnedInAnyOrder(nodes, [
        'trigger out ai',
        'ai out template',
        'template out ai',
      ]),
    ).toEqual(['template']);
    expect(
      warnedInAnyOrder(nodes, [
        'trigger out template',
        'template out ai',
        'ai out template',
      ]),
    ).toEqual(['ai']);
  });

  it.each([undefined, null, ''])(
    '출력 포트가 %p 인 연결선은 `out` 포트로 읽는다',
    (sourceHandle) => {
      const graph = graphOf({ ai: 'ai_agent', t: 'template' }, [
        'ai out t',
        't out ai',
      ]);
      graph.edges[0].sourceHandle = sourceHandle;
      expect(evaluateGraphCycleWarnings(graph).map((r) => r.nodeId)).toEqual([
        't',
      ]);
    },
  );

  it('한 포트의 연결선이 순환 안과 밖으로 함께 나가면 출구가 아니다', () => {
    expect(
      warnedInAnyOrder({ a: 'transform', check: 'if_else', end: 'transform' }, [
        'a out check',
        'check true a',
        'check true end',
        'check false a',
      ]),
    ).toEqual(['check']);
  });

  it('`error` 포트까지 순환 안으로 이으면 경고한다', () => {
    expect(
      warnedInAnyOrder({ call: 'http_request', a: 'transform' }, [
        'call success a',
        'call error a',
        'a out call',
      ]),
    ).toEqual(['call']);
  });

  it.each(['filter', 'parallel'])(
    '포트가 함께 열리는 노드는 한 포트만 되돌아와도 경고한다: %s',
    (type) => {
      const [back, away] =
        type === 'filter' ? ['match', 'unmatched'] : ['branch_0', 'done'];
      expect(
        warnedInAnyOrder({ a: 'transform', x: type, end: 'transform' }, [
          'a out x',
          `x ${back} a`,
          `x ${away} end`,
        ]),
      ).toEqual(['x']);
    },
  );

  it('SOP 에이전트의 `out_of_scope` 는 켜고 연결했을 때만 출구다', () => {
    const rest = ['completed', 'handoff', 'user_ended', 'max_turns'];
    const back = [...rest.map((p) => `sop ${p} a`), 'a out sop'];
    const warned = (outOfScopePort: boolean, extra: string[]) =>
      evaluateGraphCycleWarnings(
        graphOf(
          {
            a: 'transform',
            sop: ['sop_agent', { outOfScopePort }],
            end: 'transform',
          },
          [...back, ...extra],
        ),
      ).map((r) => r.nodeId);
    expect(warned(true, [])).toEqual(['sop']);
    expect(warned(false, ['sop out_of_scope end'])).toEqual(['sop']);
    expect(warned(true, ['sop out_of_scope end'])).toEqual([]);
  });

  describe('설정 때문에 선택되지 않는 포트는 출구가 아니다', () => {
    const cases = [{ id: 'k1' }];
    const multiTurn = { mode: 'multi_turn' };
    const itemButtons = [{ id: 'shared', type: 'port' }];
    const items = [{ buttons: [{ id: 'own', type: 'port' }] }];
    const buttons = [{ id: 'all', type: 'port' }];

    /** `ports` 는 모두 되돌아가고 `rest` 는 비었거나 순환 밖으로 나간다. 두 경우의 결과를 돌려준다. */
    const warned = (x: NodeSpec, ports: string[], rest: string) => {
      const nodes = { a: 'transform', x, end: 'transform' };
      const back = [...ports.map((p) => `x ${p} a`), 'a out x'];
      return [back, [...back, `x ${rest} end`]].map((edges) =>
        evaluateGraphCycleWarnings(graphOf(nodes, edges)).map((r) => r.nodeId),
      );
    };

    it.each<[string, NodeSpec, string[], string]>([
      [
        '스위치의 `hasDefault` 가 false',
        ['switch', { cases, hasDefault: false }],
        ['k1'],
        'default',
      ],
      [
        'AI 에이전트의 `maxTurns` 가 0',
        ['ai_agent', { ...multiTurn, maxTurns: 0 }],
        ['user_ended'],
        'max_turns',
      ],
      [
        '정보 추출기의 `maxTurns` 가 0',
        ['information_extractor', { ...multiTurn, maxTurns: 0 }],
        ['completed', 'user_ended'],
        'max_turns',
      ],
      [
        '정적 모드 캐러셀의 공통 항목 버튼',
        ['carousel', { mode: 'static', items, itemButtons }],
        ['own'],
        'shared',
      ],
    ])('경고한다: %s', (_name, x, ports, rest) => {
      expect(warned(x, ports, rest)).toEqual([['x'], ['x']]);
    });

    it.each<[string, NodeSpec, string[], string]>([
      // 스키마 기본값은 false 지만 핸들러는 값이 없으면 `default` 로 보낸다.
      ['`hasDefault` 없음', ['switch', { cases }], ['k1'], 'default'],
      [
        '`hasDefault` 가 true',
        ['switch', { cases, hasDefault: true }],
        ['k1'],
        'default',
      ],
      // 값이 없으면 AI 에이전트는 20턴, 정보 추출기는 10턴에서 끝난다.
      [
        'AI 에이전트의 `maxTurns` 없음',
        ['ai_agent', multiTurn],
        ['user_ended'],
        'max_turns',
      ],
      [
        'AI 에이전트의 `maxTurns` 가 1',
        ['ai_agent', { ...multiTurn, maxTurns: 1 }],
        ['user_ended'],
        'max_turns',
      ],
      [
        '정보 추출기의 `maxTurns` 없음',
        ['information_extractor', multiTurn],
        ['completed', 'user_ended'],
        'max_turns',
      ],
      [
        '정보 추출기의 `maxTurns` 가 1',
        ['information_extractor', { ...multiTurn, maxTurns: 1 }],
        ['completed', 'user_ended'],
        'max_turns',
      ],
      // 턴 제한이 없어도 세션의 LLM 호출 한도에 닿으면 `max_turns` 로 나간다.
      [
        'SOP 에이전트의 `maxTurns` 가 0',
        ['sop_agent', { maxTurns: 0 }],
        ['completed', 'handoff', 'user_ended'],
        'max_turns',
      ],
      // `mode` 가 없으면 동적 모드다.
      [
        '캐러셀의 `mode` 없음',
        ['carousel', { buttons, itemButtons }],
        ['all'],
        'shared',
      ],
    ])('선택될 수 있으면 경고하지 않는다: %s', (_name, x, ports, rest) => {
      expect(warned(x, ports, rest)).toEqual([[], []]);
    });

    const toErrorPort = { errorHandling: { policy: 'route_to_error_port' } };

    it('고를 포트가 하나도 없는 스위치는 늘 실패하므로 경고한다', () => {
      const config = { cases: [], hasDefault: false };
      expect(
        warnedInAnyOrder({ a: 'transform', x: ['switch', config] }, [
          'x default a',
          'a out x',
        ]),
      ).toEqual(['x']);
      // 실패하면 `error` 포트로 되돌아온다. 순환 밖으로 가는 `default` 는 열리지 않는다.
      expect(
        warnedInAnyOrder(
          {
            a: 'transform',
            x: ['switch', { ...config, ...toErrorPort }],
            end: 'transform',
          },
          ['x default end', 'x error a', 'a out x'],
        ),
      ).toEqual(['x']);
    });

    it('쓰는 버튼이 없는 정적 모드 캐러셀은 정상 연결선이 열리므로 출구가 있다', () => {
      const config = { mode: 'static', itemButtons, ...toErrorPort };
      expect(
        warnedInAnyOrder(
          { a: 'transform', x: ['carousel', config], end: 'transform' },
          ['x out end', 'x error a', 'a out x'],
        ),
      ).toEqual(['없음']);
    });
  });

  it('바깥에서 들어오는 노드로 되돌아가는 연결선의 출발 노드에 붙인다', () => {
    expect(
      warnedInAnyOrder(
        { start: 'manual_trigger', a: 'transform', b: 'transform' },
        ['start out b', 'b out a', 'a out b'],
      ),
    ).toEqual(['a']);
    // 컨테이너 본문의 순환은 `body` 연결선이 들어오는 자식에서 시작한다.
    expect(
      warnedInAnyOrder({ loop: 'loop', a: 'transform', b: 'transform' }, [
        'loop body b',
        'b out a',
        'a out b',
      ]),
    ).toEqual(['a']);
  });

  it('바깥에서 들어오는 노드가 여럿이면 노드 ID 순으로 가장 앞선 노드로 되돌아가는 연결선을 본다', () => {
    // 바깥에서 b 와 c 로 들어온다. b 로 되돌아가는 연결선은 a 에서 나온다.
    expect(
      warnedInAnyOrder(
        {
          t: 'manual_trigger',
          a: 'transform',
          b: 'transform',
          c: 'transform',
        },
        ['t out b', 't out c', 'a out b', 'b out c', 'c out a'],
      ),
    ).toEqual(['a']);
  });

  it('노드가 2만 개인 순환도 판정한다', () => {
    const ids = Array.from({ length: 20_000 }, (_, i) => `n${i}`);
    const results = evaluateGraphCycleWarnings({
      nodes: ids.map((id) => ({ id, type: 'transform' })),
      edges: ids.map((source, i) => ({
        source,
        sourceHandle: 'out',
        target: ids[(i + 1) % ids.length],
      })),
    });
    expect(results.map((r) => r.nodeId)).toEqual(['n19999']);
  });

  it('겹친 순환이 둘 다 빠져나갈 수 없으면 둘 다 경고한다', () => {
    // s ↔ a 와 b ↔ c 가 한 묶음으로 이어져 있다.
    expect(
      warnedInAnyOrder(
        {
          t: 'manual_trigger',
          s: 'transform',
          a: 'transform',
          b: 'transform',
        },
        ['t out s', 's out a', 'a out s', 'a out b', 'b out b'],
      ),
    ).toEqual(['a+b']);
  });
});

/** 무작위 그래프에 쓰는 노드 유형과 그 포트. */
const PORTS: Record<string, readonly string[]> = {
  transform: ['out'],
  if_else: ['true', 'false'],
  http_request: ['success', 'error'],
};

/**
 * 규칙과 다른 방법으로 만든 판정기. 실행이 끝날 수 있는 노드를 아래에서부터 모은다.
 *
 * - 분기 노드는 어떤 포트의 도착 노드가 모두 끝날 수 있으면 끝날 수 있다.
 * - 통과형 노드는 나가는 연결선이 함께 열리므로 도착 노드가 모두 끝나야 한다.
 * - 비어 있는 `error` 포트는 치지 않는다.
 */
function unfinishable(
  nodes: GraphRuleNode[],
  edges: GraphRuleEdge[],
  assumedDone: readonly string[] = [],
): string[] {
  const done = new Set(assumedDone);
  for (let before = -1; before !== done.size;) {
    before = done.size;
    for (const n of nodes) {
      const canEnd = PORTS[n.type].some((port) => {
        const out = edges.filter(
          (e) => e.source === n.id && e.sourceHandle === port,
        );
        if (port === 'error' && out.length === 0) return false;
        return out.every((e) => done.has(e.target));
      });
      if (canEnd) done.add(n.id);
    }
  }
  return nodes.map((n) => n.id).filter((id) => !done.has(id));
}

describe('무작위 그래프', () => {
  // 시드를 고정한 난수(mulberry32). 실패하면 같은 그래프로 다시 볼 수 있다.
  const random = (() => {
    let state = 20261226;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let x = Math.imul(state ^ (state >>> 15), 1 | state);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
  })();
  const pick = <T>(items: readonly T[]): T =>
    items[Math.floor(random() * items.length)];
  const shuffle = <T>(items: readonly T[]): T[] =>
    items
      .map((item) => ({ item, key: random() }))
      .sort((x, y) => x.key - y.key)
      .map(({ item }) => item);

  const TYPES = Object.keys(PORTS);

  it('끝날 수 없는 노드가 있을 때만 경고하고 순서를 바꿔도 결과가 같다', () => {
    let trapped = 0;
    let free = 0;
    for (let i = 0; i < 3000; i++) {
      const ids = ['a', 'b', 'c', 'd', 'e', 'f'].slice(0, 2 + (i % 5));
      const nodes = ids.map((id) => ({ id, type: pick(TYPES) }));
      const edges = nodes.flatMap((n) =>
        PORTS[n.type].flatMap((port) =>
          shuffle(ids)
            .slice(0, pick([0, 1, 1, 1, 1, 2]))
            .map((target) => ({ source: n.id, sourceHandle: port, target })),
        ),
      );
      const warned = evaluateGraphCycleWarnings({ nodes, edges }).map(
        (r) => r.nodeId,
      );
      const stuck = unfinishable(nodes, edges);
      const graph = JSON.stringify({ nodes, edges });

      // 경고한 노드는 모두 끝날 수 없는 노드다.
      const wrong = warned.filter((id) => !stuck.includes(id));
      expect({ graph, wrong }).toEqual({ graph, wrong: [] });
      // 경고한 노드를 고쳤다고 치면 끝날 수 없는 노드가 남지 않는다.
      expect({ graph, missed: unfinishable(nodes, edges, warned) }).toEqual({
        graph,
        missed: [],
      });
      expect({
        graph,
        warned: evaluateGraphCycleWarnings({
          nodes: shuffle(nodes),
          edges: shuffle(edges),
        }).map((r) => r.nodeId),
      }).toEqual({ graph, warned });

      if (stuck.length > 0) trapped++;
      else free++;
    }
    // 두 경우가 충분히 섞여야 위 단언에 뜻이 있다.
    expect(Math.min(trapped, free)).toBeGreaterThan(500);
  });
});
