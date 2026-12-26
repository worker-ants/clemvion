import { NODE_ROUTING } from '@workflow/graph-warning-rules';
import { resolveEffectiveOutputPorts } from '../../modules/workflow-assistant/tools/resolve-dynamic-ports';
import { ALL_NODE_COMPONENTS, ALL_NODE_TYPES } from '../index';
import type { DynamicPortsSpec } from './node-component.interface';
import type { NodeDefinitionView } from './node-component.registry';

/**
 * 순환 경고 규칙의 노드 유형별 분류(`NODE_ROUTING`)를 등록된 노드 스키마와 대조한다
 * (CLE-WF-EDGE 「순환은 경고만 하고 막지 않는다」). 규칙 패키지는 프런트 캔버스도 쓰므로 백엔드 스키마를
 * 읽지 못한다. 새 노드 유형이나 새 포트를 한쪽에만 더하면 여기서 실패한다.
 */

type Config = Record<string, unknown>;

const PORT = { type: 'port' };
const LINK = { type: 'link', id: 'site' };

/** 동적 포트 종류마다 포트 목록이 달라지는 설정들. 빈 설정은 모든 노드에 공통으로 넣는다. */
const CONFIGS: Record<DynamicPortsSpec['kind'], Config[]> = {
  'switch-cases': [
    { cases: [{ id: 'vip' }, {}, { id: ' trimmed ' }, { id: '한글' }] },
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

    const selectable = routing?.selectablePorts?.(config);
    if (selectable?.length) {
      expect(selectable).toEqual(normal);
    } else {
      // 고를 포트가 없다고 분류했으면 정상 결과 포트가 하나이거나 함께 열리는 유형이다.
      const opensTogether = [
        'filter',
        'foreach',
        'loop',
        'map',
        'parallel',
        'background',
      ].includes(type);
      expect(normal.length > 1).toBe(opensTogether);
    }
  });
});
