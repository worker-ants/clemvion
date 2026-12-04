import {
  type CompiledProcedure,
  compileProcedureFromChain,
  procedureIndex,
  resolveInheritanceChain,
} from './procedure-book-compile';
import type {
  CheckTarget,
  DefinitionIssueCollector,
} from './procedure-book-check-issues';
import type {
  ProcedureBookDefinition,
  ProcedureBookGuide,
  ProcedureBookOntology,
  ProcedureBookProcedure,
  ProcedureBookTool,
} from './procedure-book-definition.schema';

/**
 * 정의 검사가 함께 쓰는 색인과 상수. 근거: NERV `CLE-SOP-BOOK-CHECK` 「입력과 범위」.
 */

/**
 * 개념에서 관계를 따라가는 깊이의 기본값. 턴 처리의 `SOP_RELATION_MAX_HOPS`(`CLE-SOP-TURN-RESIL` 「한도」)와
 * 같은 값이어야 승인 검증이 본 개념과 runner 가 찾는 절차가 같다. runner 를 만드는 Task 가 이 상수를 쓴다.
 */
export const SOP_RELATION_MAX_HOPS_DEFAULT = 2;

/** 조회 단계 · action · 결과 확인 조회의 `params` 값으로 쓰는 서버 검증 고객 ID (`CLE-SOP-BOOK-SCHEMA` 「필요한 값」) */
export const PRINCIPAL_USER_ID_PARAM = '$principal.userId';

/** 도구 실행기가 principal 에 붙이는 역할 이름. 정본은 NERV `CLE-SOP-TOOL-OWNER` 「역할」 표다. */
export const SOP_PRINCIPAL_ROLES: readonly string[] = ['customer', 'agent'];

type OntologyClass = ProcedureBookOntology['classes'][number];
type OntologyInstance = ProcedureBookOntology['instances'][number];
type OntologyRelation = ProcedureBookOntology['relations'][number];

/** 상속을 푼 절차와 그 원본 */
export interface CompiledEntry {
  compiled: CompiledProcedure;
  source: ProcedureBookProcedure;
  /** 원본이 `procedures` 에 놓인 순번 */
  index: number;
}

export interface DefinitionCheckContext {
  definition: ProcedureBookDefinition;
  issues: DefinitionIssueCollector;
  relationMaxHops: number;
  /** ID → 항목. 같은 ID 가 여럿이면 뒤의 것이다(`duplicate-id` 가 따로 막는다). */
  classById: ReadonlyMap<string, OntologyClass>;
  instanceById: ReadonlyMap<string, OntologyInstance>;
  relationByName: ReadonlyMap<string, OntologyRelation>;
  procedureById: ReadonlyMap<string, ProcedureBookProcedure>;
  toolById: ReadonlyMap<string, ProcedureBookTool>;
  guideById: ReadonlyMap<string, ProcedureBookGuide>;
  /** 절차 ID → 처음 놓인 순번. 순환처럼 여러 절차에 걸친 발견의 자리를 정한다. */
  procedureOrder: ReadonlyMap<string, number>;
  /** 상속을 푼 절차. 상속 순환에 걸린 절차는 빠진다(「입력과 범위」). */
  compiled: readonly CompiledEntry[];
  compiledById: ReadonlyMap<string, CompiledProcedure>;
  /** 다른 절차가 `extends` 로 가리키는 상속용 절차 ID */
  extendedIds: ReadonlySet<string>;
}

function byKey<T>(
  items: readonly T[],
  key: (item: T) => string,
): Map<string, T> {
  return new Map(items.map((item) => [key(item), item]));
}

/** ID → 처음 놓인 순번 */
export function firstOrder(ids: readonly string[]): Map<string, number> {
  const order = new Map<string, number>();
  ids.forEach((id, index) => {
    if (!order.has(id)) order.set(id, index);
  });
  return order;
}

export function buildDefinitionCheckContext(
  definition: ProcedureBookDefinition,
  issues: DefinitionIssueCollector,
  relationMaxHops: number,
): DefinitionCheckContext {
  const { ontology, procedures } = definition;
  const procedureById = procedureIndex(procedures);
  const compiled: CompiledEntry[] = [];
  procedures.forEach((source, index) => {
    const { chain, problem } = resolveInheritanceChain(source, procedureById);
    if (problem?.kind === 'cycle') return;
    compiled.push({
      compiled: compileProcedureFromChain(source, chain),
      source,
      index,
    });
  });
  return {
    definition,
    issues,
    relationMaxHops,
    classById: byKey(ontology.classes, (item) => item.id),
    instanceById: byKey(ontology.instances, (item) => item.id),
    relationByName: byKey(ontology.relations, (item) => item.name),
    procedureById,
    toolById: byKey(definition.tools, (item) => item.id),
    guideById: byKey(definition.guides, (item) => item.id),
    procedureOrder: firstOrder(procedures.map((item) => item.id)),
    compiled,
    compiledById: new Map(
      compiled.map((entry) => [entry.compiled.id, entry.compiled]),
    ),
    extendedIds: new Set(
      procedures
        .map((item) => item.extends)
        .filter((id): id is string => id !== undefined),
    ),
  };
}

export const classTarget = (index: number, id: string): CheckTarget => ({
  kind: 'class',
  target: id,
  index,
});
export const instanceTarget = (index: number, id: string): CheckTarget => ({
  kind: 'instance',
  target: id,
  index,
});
export const relationTarget = (index: number, name: string): CheckTarget => ({
  kind: 'relation',
  target: name,
  index,
});
export const procedureTarget = (index: number, id: string): CheckTarget => ({
  kind: 'procedure',
  target: id,
  index,
});
export const toolTarget = (index: number, id: string): CheckTarget => ({
  kind: 'tool',
  target: id,
  index,
});
export const guideTarget = (index: number, id: string): CheckTarget => ({
  kind: 'guide',
  target: id,
  index,
});

/** 간선 대상. ID 는 `<from>-<name>-><to>` 다. */
export function edgeTarget(
  index: number,
  edge: { from: string; name: string; to: string },
): CheckTarget {
  return {
    kind: 'edge',
    target: `${edge.from}-${edge.name}->${edge.to}`,
    index,
  };
}

/**
 * 하나씩만 가리키는 관계(클래스 `parent` · 절차 `extends`)의 순환을 찾는다. 순환마다 한 번씩 돌려주고 처음
 * 놓인 순번이 가장 앞인 항목부터 적는다. 순환으로 이어질 뿐 순환 안에 있지 않은 항목은 넣지 않는다.
 */
export function findPointerCycles(
  ids: readonly string[],
  pointerOf: (id: string) => string | undefined,
  order: ReadonlyMap<string, number>,
): string[][] {
  const done = new Set<string>();
  const cycles: string[][] = [];
  for (const start of ids) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let current: string | undefined = start;
    while (
      current !== undefined &&
      !done.has(current) &&
      !onPath.has(current)
    ) {
      path.push(current);
      onPath.add(current);
      current = pointerOf(current);
    }
    if (current !== undefined && onPath.has(current)) {
      cycles.push(rotateToFirst(path.slice(path.indexOf(current)), order));
    }
    for (const id of path) done.add(id);
  }
  return cycles;
}

/** 순환을 처음 놓인 순번이 가장 앞인 항목부터 시작하게 돌린다. */
export function rotateToFirst(
  cycle: readonly string[],
  order: ReadonlyMap<string, number>,
): string[] {
  let start = 0;
  cycle.forEach((id, position) => {
    const rank = order.get(id) ?? Number.MAX_SAFE_INTEGER;
    const best = order.get(cycle[start]) ?? Number.MAX_SAFE_INTEGER;
    if (rank < best) start = position;
  });
  return [...cycle.slice(start), ...cycle.slice(0, start)];
}

/** 순환 대상 ID. `a → b → a` 처럼 처음 항목으로 닫는다. */
export function cycleLabel(cycle: readonly string[]): string {
  return [...cycle, cycle[0]].join(' → ');
}
