import type { DefinitionPath } from './procedure-book-errors';
import { PROCEDURE_BOOK_FORMAT_VERSION } from './procedure-book-definition.schema';

/**
 * agent-demo 형식(`AGE-DEFINITION` 정의 묶음)을 clemvion 형식으로 바꾼다. 근거: NERV `CLE-SOP-BOOK-SCHEMA`
 * 「가져오기와 내보내기」의 이름 대응표.
 *
 * | agent-demo | clemvion |
 * | --- | --- |
 * | 최상위 `models` | `procedures` |
 * | 최상위 · 절차 · 인스턴스 `knowledge` | `guides` |
 * | 계약 `returns: knowledge` | `returns: guides` |
 * | 절차 `version` | 버린다 |
 * | 없음 | `formatVersion` |
 * | 검색 계약을 부르는 절차 `action` | 절차 `guides.search.toolId`. action 은 뺀다 |
 *
 * 모양이 예상과 다른 값은 바꾸지 않고 그대로 넘긴다. 구조 검사가 그 자리를 에러로 알린다.
 */

/** agent-demo 형식에만 있는 최상위 키 */
export const AGENT_DEMO_ONLY_TOP_KEYS: readonly string[] = [
  'models',
  'knowledge',
];
/** clemvion 형식에만 있는 최상위 키 */
export const CLEMVION_ONLY_TOP_KEYS: readonly string[] = [
  'formatVersion',
  'procedures',
  'guides',
];

const AGENT_DEMO_SEARCH_RETURNS = 'knowledge';

export interface AgentDemoConversion {
  /** clemvion 형식으로 바꾼 정의. 아직 구조 검사 전이다. */
  definition: Record<string, unknown>;
  /**
   * 바꾼 정의 안의 경로를 원래 파일의 경로로 되돌린다. 원래 파일에 없는 값(`formatVersion`)이면 `undefined` 다.
   */
  toSourcePath(path: DefinitionPath): DefinitionPath | undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 키 하나의 이름만 바꾼다. 순서는 그대로다. 새 이름이 이미 있으면 바꾸지 않는다. */
function renameKey(
  source: Record<string, unknown>,
  from: string,
  to: string,
): { value: Record<string, unknown>; renamed: boolean } {
  if (!Object.hasOwn(source, from) || Object.hasOwn(source, to)) {
    return { value: source, renamed: false };
  }
  return {
    value: Object.fromEntries(
      Object.entries(source).map(([key, child]) => [
        key === from ? to : key,
        child,
      ]),
    ),
    renamed: true,
  };
}

/** `returns: knowledge` 인 계약 ID */
function collectSearchToolIds(tools: unknown): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(tools)) return ids;
  for (const tool of tools) {
    if (
      isPlainObject(tool) &&
      tool.returns === AGENT_DEMO_SEARCH_RETURNS &&
      typeof tool.id === 'string'
    ) {
      ids.add(tool.id);
    }
  }
  return ids;
}

function convertTools(tools: unknown): unknown {
  if (!Array.isArray(tools)) return tools;
  return (tools as unknown[]).map((tool) =>
    isPlainObject(tool) && tool.returns === AGENT_DEMO_SEARCH_RETURNS
      ? { ...tool, returns: 'guides' }
      : tool,
  );
}

interface ProcedureConversion {
  value: unknown;
  guidesRenamed: boolean;
  searchMoved: boolean;
}

/**
 * 절차 하나를 바꾼다. 검색 계약을 부르는 action 은 빼고 그 계약 ID 를 `guides.search.toolId` 로 옮긴다.
 * 옮길 자리(`guides` · `guides.search`)의 모양이 틀리면 action 을 그대로 둔다.
 */
function convertModel(
  model: unknown,
  searchToolIds: Set<string>,
): ProcedureConversion {
  if (!isPlainObject(model)) {
    return { value: model, guidesRenamed: false, searchMoved: false };
  }
  const withoutVersion = Object.fromEntries(
    Object.entries(model).filter(([key]) => key !== 'version'),
  );
  const { value: procedure, renamed: guidesRenamed } = renameKey(
    withoutVersion,
    'knowledge',
    'guides',
  );

  const action = procedure.action;
  const searchToolId =
    isPlainObject(action) &&
    typeof action.toolId === 'string' &&
    searchToolIds.has(action.toolId)
      ? action.toolId
      : undefined;
  if (searchToolId === undefined) {
    return { value: procedure, guidesRenamed, searchMoved: false };
  }

  const guides = procedure.guides === undefined ? {} : procedure.guides;
  if (!isPlainObject(guides)) {
    return { value: procedure, guidesRenamed, searchMoved: false };
  }
  const search = guides.search === undefined ? {} : guides.search;
  if (!isPlainObject(search)) {
    return { value: procedure, guidesRenamed, searchMoved: false };
  }

  const moved = Object.fromEntries(
    Object.entries(procedure).filter(([key]) => key !== 'action'),
  );
  return {
    value: {
      ...moved,
      guides: { ...guides, search: { ...search, toolId: searchToolId } },
    },
    guidesRenamed,
    searchMoved: true,
  };
}

function convertOntology(ontology: unknown): {
  value: unknown;
  renamedInstances: Set<number>;
} {
  const renamedInstances = new Set<number>();
  if (!isPlainObject(ontology) || !Array.isArray(ontology.instances)) {
    return { value: ontology, renamedInstances };
  }
  const instances = ontology.instances.map((instance: unknown, index) => {
    if (!isPlainObject(instance)) return instance;
    const { value, renamed } = renameKey(instance, 'knowledge', 'guides');
    if (renamed) renamedInstances.add(index);
    return value;
  });
  return { value: { ...ontology, instances }, renamedInstances };
}

/**
 * agent-demo 형식의 정의 묶음(최상위 키를 합친 결과)을 clemvion 형식으로 바꾼다.
 * 호출자는 형식을 먼저 가려야 한다(`formatVersion` 이 없고 clemvion 전용 최상위 키도 없다).
 */
export function convertAgentDemoBundle(
  bundle: Record<string, unknown>,
): AgentDemoConversion {
  const searchToolIds = collectSearchToolIds(bundle.tools);
  const renamedProcedureGuides = new Set<number>();
  const movedSearch = new Set<number>();
  let renamedInstances = new Set<number>();

  const entries: [string, unknown][] = [
    ['formatVersion', PROCEDURE_BOOK_FORMAT_VERSION],
  ];
  for (const [key, value] of Object.entries(bundle)) {
    switch (key) {
      case 'models': {
        const procedures = Array.isArray(value)
          ? value.map((model: unknown, index) => {
              const converted = convertModel(model, searchToolIds);
              if (converted.guidesRenamed) renamedProcedureGuides.add(index);
              if (converted.searchMoved) movedSearch.add(index);
              return converted.value;
            })
          : value;
        entries.push(['procedures', procedures]);
        break;
      }
      case 'knowledge':
        entries.push(['guides', value]);
        break;
      case 'ontology': {
        const converted = convertOntology(value);
        renamedInstances = converted.renamedInstances;
        entries.push(['ontology', converted.value]);
        break;
      }
      case 'tools':
        entries.push(['tools', convertTools(value)]);
        break;
      default:
        // 표에 없는 최상위 키는 그대로 둔다. 구조 검사가 에러로 알린다.
        entries.push([key, value]);
    }
  }

  const toSourcePath = (path: DefinitionPath): DefinitionPath | undefined => {
    const [top, ...rest] = path;
    if (top === 'formatVersion') return undefined;
    if (top === 'guides') return ['knowledge', ...rest];
    if (top === 'procedures') {
      const [index, field, ...tail] = rest;
      if (typeof index !== 'number' || field !== 'guides') {
        return ['models', ...rest];
      }
      const [guidesKey, guidesField, ...guidesRest] = tail;
      if (
        movedSearch.has(index) &&
        guidesKey === 'search' &&
        guidesField === 'toolId'
      ) {
        return ['models', index, 'action', 'toolId', ...guidesRest];
      }
      return [
        'models',
        index,
        renamedProcedureGuides.has(index) ? 'knowledge' : 'guides',
        ...tail,
      ];
    }
    if (top === 'ontology') {
      const [listKey, instanceIndex, instanceField, ...instanceRest] = rest;
      if (
        listKey === 'instances' &&
        typeof instanceIndex === 'number' &&
        instanceField === 'guides' &&
        renamedInstances.has(instanceIndex)
      ) {
        return [
          'ontology',
          'instances',
          instanceIndex,
          'knowledge',
          ...instanceRest,
        ];
      }
    }
    return path;
  };

  return { definition: Object.fromEntries(entries), toSourcePath };
}
