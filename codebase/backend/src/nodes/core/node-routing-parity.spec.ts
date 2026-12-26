import { NODE_ROUTING } from '@workflow/graph-warning-rules';
import { resolveEffectiveOutputPorts } from '../../modules/workflow-assistant/tools/resolve-dynamic-ports';
import { ALL_NODE_COMPONENTS, ALL_NODE_TYPES } from '../index';
import type { DynamicPortsSpec } from './node-component.interface';
import type { NodeDefinitionView } from './node-component.registry';

/**
 * 순환 경고 규칙의 노드 유형별 분류(`NODE_ROUTING`)를 등록된 노드 스키마와 대조한다
 * (CLE-WF-EDGE 「순환은 경고만 하고 막지 않는다」). 규칙 패키지는 프런트 캔버스도 쓰므로 백엔드 스키마를
 * 읽지 못한다. 새 노드 유형이나 고정 포트를 한쪽에만 더하면 여기서 실패한다. 설정에 따라 생기는 포트는
 * `CONFIGS` 에 적은 설정에서만 비교한다.
 */

type Config = Record<string, unknown>;

const PORT = { type: 'port' };
const LINK = { type: 'link', id: 'site' };

/**
 * 정상 결과 포트가 둘 이상이고 연결선이 함께 열리는 유형. 노드 스키마에는 포트가 어떻게 열리는지가 없어서
 * 직접 적는다. 핸들러가 포트를 고르는 방식을 바꿔도 이 시험은 실패하지 않는다.
 */
const OPENS_TOGETHER: ReadonlySet<string> = new Set([
  'filter',
  'foreach',
  'loop',
  'map',
  'parallel',
  'background',
]);

/** 동적 포트 종류마다 포트 목록이 달라지는 설정들. 빈 설정은 모든 노드에 공통으로 넣는다. */
const CONFIGS: Record<DynamicPortsSpec['kind'], Config[]> = {
  'switch-cases': [
    { cases: [{ id: 'vip' }, {}, { id: ' trimmed ' }, { id: '한글' }] },
    // 64자까지는 ID 를 그대로 쓴다. 더 길거나 공백뿐이거나 문자열이 아니면 순번으로 만든 ID 를 쓴다.
    {
      cases: [
        { id: 'a'.repeat(64) },
        { id: 'a'.repeat(65) },
        { id: '  ' },
        { id: 7 },
      ],
    },
  ],
  'classifier-categories': [{ categories: [{ id: 'refund' }, {}] }],
  'ai-agent-conditional': [
    { conditions: [{ id: 'urgent' }, {}] },
    { mode: 'multi_turn' },
    { mode: 'multi_turn', conditions: [{ id: 'urgent' }] },
  ],
  'info-extractor-mode': [{ mode: 'multi_turn' }],
  'presentation-buttons': [
    { buttons: [{ ...PORT, id: 'yes' }, PORT, LINK] },
    { buttons: [LINK, { ...PORT, id: '' }, { ...PORT, id: '한글 버튼' }] },
    { buttons: [LINK] },
    {
      mode: 'static',
      items: [{ buttons: [{ ...PORT, id: 'buy' }, PORT, LINK] }, {}],
      buttons: [PORT],
    },
    { mode: 'dynamic', items: [{ buttons: [PORT] }], itemButtons: [PORT] },
  ],
  'parallel-branches': [{ branchCount: 3 }],
  'config-gated': [{ outOfScopePort: true }],
};

describe('NODE_ROUTING — 등록된 노드 스키마와 대조', () => {
  it('등록된 노드 유형을 빠짐없이 분류하고 없는 유형은 넣지 않는다', () => {
    expect([...NODE_ROUTING.keys()].sort()).toEqual([...ALL_NODE_TYPES].sort());
  });

  const cases = ALL_NODE_COMPONENTS.flatMap((component) => {
    const kind = component.metadata.dynamicPorts?.kind;
    return [{}, ...(kind ? CONFIGS[kind] : [])].map(
      (config): [string, string, Config, NodeDefinitionView] => [
        component.metadata.type,
        JSON.stringify(config),
        config,
        {
          metadata: component.metadata,
          ports: component.ports,
        } as NodeDefinitionView,
      ],
    );
  });

  it.each(cases)('%s %s — 포트가 스키마와 같다', (type, _json, config, def) => {
    const routing = NODE_ROUTING.get(type);
    const ports = resolveEffectiveOutputPorts(config, def);
    const normal = ports.filter((p) => p.id !== 'error').map((p) => p.id);

    expect(routing?.hasErrorPort === true).toBe(normal.length < ports.length);

    const known = routing?.selectablePorts?.(config);
    // `null` 은 포트를 알 수 없다는 뜻이고 경고가 사라진다. 여기 설정은 모두 올바른 모양이다.
    expect(known).not.toBeNull();
    const selectable = known ?? [];
    if (OPENS_TOGETHER.has(type)) {
      expect(selectable).toEqual([]);
      expect(normal.length).toBeGreaterThan(1);
    } else if (selectable.length > 0) {
      expect(selectable).toEqual(normal);
    } else {
      // 고를 포트가 없다고 분류했으면 정상 결과 포트가 하나뿐이다.
      expect(normal).toHaveLength(1);
    }
  });
});
