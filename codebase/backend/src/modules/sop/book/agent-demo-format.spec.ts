import { convertAgentDemoBundle } from './agent-demo-format';
import { checkDefinitionStructure } from './procedure-book-definition';

/** agent-demo 형식 변환기. 형식이 틀린 입력도 던지지 않고 구조 검사가 에러로 받아야 한다. */
describe('convertAgentDemoBundle', () => {
  it('최상위 키 이름을 바꾸고 formatVersion 을 붙인다', () => {
    const { definition } = convertAgentDemoBundle({
      models: [],
      knowledge: [],
    });
    expect(definition.formatVersion).toBe(1);
    expect(definition).toHaveProperty('procedures');
    expect(definition).toHaveProperty('guides');
    expect(definition).not.toHaveProperty('models');
    expect(definition).not.toHaveProperty('knowledge');
  });

  it('값이 null 이거나 배열이 와야 할 자리에 객체가 와도 던지지 않는다', () => {
    const bundles: Record<string, unknown>[] = [
      { models: null, knowledge: null, ontology: null, tools: null },
      { models: {}, knowledge: {}, ontology: [], tools: 'x' },
      { models: [null, 1, 'a', []], ontology: { instances: {} } },
      { models: [{ guides: null, knowledge: null, action: null }] },
      { ontology: { instances: [null, 1, { knowledge: null }] } },
    ];
    for (const bundle of bundles) {
      const { definition } = convertAgentDemoBundle(bundle);
      expect(() => checkDefinitionStructure(definition)).not.toThrow();
      expect(checkDefinitionStructure(definition).ok).toBe(false);
    }
  });

  describe('toSourcePath', () => {
    it('formatVersion 처럼 원본에 대응 자리가 없는 경로는 undefined 를 돌려준다', () => {
      const { toSourcePath } = convertAgentDemoBundle({ models: [] });
      expect(toSourcePath(['formatVersion'])).toBeUndefined();
    });

    it('이름이 바뀐 최상위 경로를 원본 이름으로 되돌린다', () => {
      const { toSourcePath } = convertAgentDemoBundle({ models: [{}] });
      expect(toSourcePath(['guides', 0, 'x'])).toEqual(['knowledge', 0, 'x']);
      expect(toSourcePath(['procedures', 0, 'id'])).toEqual([
        'models',
        0,
        'id',
      ]);
      expect(toSourcePath(['procedures'])).toEqual(['models']);
    });

    it('이름을 바꾸지 않은 경로는 그대로 돌려준다', () => {
      const { toSourcePath } = convertAgentDemoBundle({ models: [{}] });
      expect(toSourcePath(['tools', 0])).toEqual(['tools', 0]);
      expect(toSourcePath(['ontology', 'instances', 0, 'guides'])).toEqual([
        'ontology',
        'instances',
        0,
        'guides',
      ]);
    });

    it('절차의 knowledge 를 guides 로 바꾼 자리는 knowledge 로 되돌린다', () => {
      const { toSourcePath } = convertAgentDemoBundle({
        models: [{ knowledge: {} }, { guides: {} }],
      });
      expect(toSourcePath(['procedures', 0, 'guides', 'x'])).toEqual([
        'models',
        0,
        'knowledge',
        'x',
      ]);
      expect(toSourcePath(['procedures', 1, 'guides', 'x'])).toEqual([
        'models',
        1,
        'guides',
        'x',
      ]);
    });

    it('인스턴스의 knowledge 를 guides 로 바꾼 자리는 knowledge 로 되돌린다', () => {
      const { toSourcePath } = convertAgentDemoBundle({
        ontology: { instances: [{ knowledge: {} }, {}] },
      });
      expect(toSourcePath(['ontology', 'instances', 0, 'guides', 'x'])).toEqual(
        ['ontology', 'instances', 0, 'knowledge', 'x'],
      );
      expect(toSourcePath(['ontology', 'instances', 1, 'guides', 'x'])).toEqual(
        ['ontology', 'instances', 1, 'guides', 'x'],
      );
    });

    it('action 에서 옮긴 검색 도구 경로는 action.toolId 로 되돌린다', () => {
      const { definition, toSourcePath } = convertAgentDemoBundle({
        tools: [{ id: 't', returns: 'knowledge' }],
        models: [{ action: { toolId: 't' } }],
      });
      const procedures = definition.procedures as Record<string, unknown>[];
      expect(procedures[0]).not.toHaveProperty('action');
      expect(
        toSourcePath(['procedures', 0, 'guides', 'search', 'toolId']),
      ).toEqual(['models', 0, 'action', 'toolId']);
    });
  });
});
