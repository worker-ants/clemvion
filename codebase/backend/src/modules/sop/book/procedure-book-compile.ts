import type {
  ProcedureBookDefinition,
  ProcedureBookGuide,
  ProcedureBookNeed,
  ProcedureBookOntology,
  ProcedureBookProcedure,
  ProcedureBookTool,
} from './procedure-book-definition.schema';

/**
 * 절차집 컴파일. 승인할 정의를 runner 와 도구 실행기가 읽는 실행용 형태로 바꾼다.
 * 근거: NERV `CLE-SOP-BOOK-SCHEMA` 「상속」 · 「인스턴스」, `CLE-SOP-BOOK` 「승인」 4단계 · REQ-SOPBOOK-011.
 * 원형은 agent-demo `packages/core/src/snapshot/builder.ts` 의 `compileModel` · `assemble` 이다.
 *
 * - 상속(`extends`)을 푼다. 상속이 순환하는 절차는 결과에서 빠진다(`CLE-SOP-BOOK-CHECK` 「입력과 범위」).
 * - 개념 목록 끝에 시스템 개념 「해당 없음」(`NONE`)을 넣는다. agent-demo 는 이 후보를 정의 밖 상수로 두고
 *   runner 가 붙였다. clemvion 은 컴파일 결과에 넣는다.
 * - 개념 체계 · 도구 계약 · 안내 문서는 정의 그대로 싣는다. 입력 정의는 바꾸지 않는다.
 *
 * 승인 검증은 하지 않는다. 승인은 검증에 오류가 없을 때만 컴파일한다(`CLE-SOP-BOOK` 「승인」 3 · 4단계).
 */

/** 분류 후보의 「해당 없음」 개념 ID. 작성자가 정의하지 않고 컴파일이 넣는다. */
export const NONE_CONCEPT_ID = 'NONE';
/** 「해당 없음」 개념의 표시 이름 */
export const NONE_CONCEPT_LABEL = '해당 없음';

/**
 * 턴 처리가 분류와 절차 선택의 특별한 후보로 쓰는 예약어. 클래스 · 인스턴스 · 절차 ID 로 쓰지 못한다.
 * 근거: `CLE-SOP-BOOK-SCHEMA` 「공통 규칙」.
 */
export const PROCEDURE_BOOK_RESERVED_IDS: readonly string[] = [
  NONE_CONCEPT_ID,
  'ASK',
  'END',
  'HUMAN',
];

/** 상속을 푼 절차. 실행 정보(`action` · `automation` · `outputs` · `failure` · `terminal` · `guides`)는 자기 것이다. */
export interface CompiledProcedure extends ProcedureBookProcedure {
  /** 조상부터 자신까지의 `condition` 을 `and` 로 묶은 조건. 하나뿐이면 그 조건이고 없으면 키가 없다. */
  condition?: ProcedureBookProcedure['condition'];
  /** 조상부터 자손 순서로 합친 필요 값. 같은 이름은 자손 것이다. */
  needs: Record<string, ProcedureBookNeed>;
  /** 자신부터 조상 쪽으로 보아 처음 비어 있지 않은 목록 */
  next: string[];
  /** 상속 사슬. 가장 먼 조상부터 부모까지의 절차 ID 다. 상속하지 않으면 빈 배열이다. */
  inheritedFrom: string[];
}

/** 분류 후보가 되는 개념. `anchorable: true` 클래스의 인스턴스와 시스템 개념 「해당 없음」이다. */
export interface CompiledConcept {
  id: string;
  label: string;
  description?: string;
  /** 속한 클래스. 시스템 개념에는 없다. */
  classId?: string;
  /** 이 개념으로 분류되면 미리 넣을 안내 문서 ID */
  guides: string[];
  /** 컴파일이 넣은 시스템 개념인가 */
  system: boolean;
}

/** 개념 체계 간선 하나를 따라갈 때의 걸음. `direction: both` 관계는 반대 방향 걸음도 생긴다. */
export interface CompiledRelationStep {
  /** 관계 이름 */
  name: string;
  /** 도착 ID(클래스 · 인스턴스 · 절차) */
  to: string;
}

/** 실행용 컴파일 결과. 승인 버전의 `compiled` 에 저장한다(`CLE-SOP-BOOK` 「`procedure_book_version`」). */
export interface CompiledProcedureBook {
  formatVersion: ProcedureBookDefinition['formatVersion'];
  ontology: ProcedureBookOntology;
  /** 정의 순서의 개념 뒤에 「해당 없음」이 붙는다. */
  concepts: CompiledConcept[];
  /** 정의 순서의 절차. 상속이 순환하는 절차는 빠진다. */
  procedures: CompiledProcedure[];
  tools: ProcedureBookTool[];
  guides: ProcedureBookGuide[];
  /** 출발 ID → 걸음 목록. 관계가 `traversable` 인지는 `ontology.relations` 로 본다. */
  adjacency: Record<string, CompiledRelationStep[]>;
  /** 컴파일한 절차 가운데 `entry: true` 인 것의 ID */
  entryProcedureIds: string[];
}

/** 상속 사슬을 끝까지 따라가지 못한 이유 */
export type InheritanceProblem =
  { kind: 'dangling'; missing: string } | { kind: 'cycle' };

export interface InheritanceChain {
  /** 가장 먼 조상부터 자신까지. 문제가 있으면 문제 직전까지다. */
  chain: ProcedureBookProcedure[];
  problem?: InheritanceProblem;
}

/**
 * 절차의 상속 사슬을 찾는다. 상속할 절차가 없으면 `dangling`, 사슬에 같은 절차가 다시 나오면 `cycle` 이다.
 * 사슬에 순환이 있으면 순환 안의 절차뿐 아니라 순환으로 이어지는 절차도 `cycle` 이다.
 */
export function resolveInheritanceChain(
  procedure: ProcedureBookProcedure,
  byId: ReadonlyMap<string, ProcedureBookProcedure>,
): InheritanceChain {
  const chain = [procedure];
  const seen = new Set([procedure.id]);
  let parentId = procedure.extends;
  while (parentId !== undefined) {
    const parent = byId.get(parentId);
    if (!parent)
      return { chain, problem: { kind: 'dangling', missing: parentId } };
    if (seen.has(parentId)) return { chain, problem: { kind: 'cycle' } };
    seen.add(parentId);
    chain.unshift(parent);
    parentId = parent.extends;
  }
  return { chain };
}

/** ID → 절차. 같은 ID 가 여럿이면 뒤의 것이다(같은 ID 는 승인 검증이 막는다). */
export function procedureIndex(
  procedures: readonly ProcedureBookProcedure[],
): Map<string, ProcedureBookProcedure> {
  return new Map(procedures.map((procedure) => [procedure.id, procedure]));
}

/** 상속 사슬({@link resolveInheritanceChain})로 절차 하나의 상속을 푼다. */
export function compileProcedureFromChain(
  procedure: ProcedureBookProcedure,
  chain: readonly ProcedureBookProcedure[],
): CompiledProcedure {
  const needs: Record<string, ProcedureBookNeed> = {};
  const conditions: NonNullable<ProcedureBookProcedure['condition']>[] = [];
  let next: string[] = [];
  for (const link of chain) {
    Object.assign(needs, link.needs);
    if (link.condition !== undefined && link.condition !== null) {
      conditions.push(link.condition);
    }
    if (link.next.length > 0) next = link.next;
  }
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- 조건은 사슬로 다시 만든다
  const { condition: ownCondition, ...rest } = procedure;
  return {
    ...rest,
    ...(conditions.length === 0
      ? {}
      : {
          condition:
            conditions.length === 1 ? conditions[0] : { and: conditions },
        }),
    needs,
    next: [...next],
    inheritedFrom: chain.slice(0, -1).map((link) => link.id),
  };
}

/** 상속을 푼 절차와 그 원본 */
export interface CompiledProcedureEntry {
  compiled: CompiledProcedure;
  source: ProcedureBookProcedure;
  /** 원본이 `procedures` 에 놓인 순번 */
  index: number;
}

/**
 * 절차마다 상속을 푼다. 정의 순서를 지키고 상속이 순환하는 절차는 뺀다.
 * 승인 컴파일과 정의 검사가 같은 규칙으로 풀도록 한 곳에 둔다.
 */
export function compileProcedureEntries(
  procedures: readonly ProcedureBookProcedure[],
  byId: ReadonlyMap<string, ProcedureBookProcedure> = procedureIndex(
    procedures,
  ),
): CompiledProcedureEntry[] {
  const entries: CompiledProcedureEntry[] = [];
  procedures.forEach((source, index) => {
    const { chain, problem } = resolveInheritanceChain(source, byId);
    if (problem?.kind === 'cycle') return;
    entries.push({
      compiled: compileProcedureFromChain(source, chain),
      source,
      index,
    });
  });
  return entries;
}

/** 절차마다 상속을 푼다. 정의 순서를 지키고 상속이 순환하는 절차는 뺀다. */
export function compileProcedures(
  procedures: readonly ProcedureBookProcedure[],
): CompiledProcedure[] {
  return compileProcedureEntries(procedures).map((entry) => entry.compiled);
}

/** 개념이 되는 인스턴스. `anchorable: true` 클래스의 인스턴스이고 정의 순서다. */
export function conceptInstances(
  ontology: ProcedureBookOntology,
): ProcedureBookOntology['instances'] {
  const anchorable = new Set(
    ontology.classes.filter((item) => item.anchorable).map((item) => item.id),
  );
  return ontology.instances.filter((instance) =>
    anchorable.has(instance.classId),
  );
}

function compileConcepts(ontology: ProcedureBookOntology): CompiledConcept[] {
  const concepts: CompiledConcept[] = conceptInstances(ontology).map(
    (instance) => ({
      id: instance.id,
      label: instance.label,
      ...(instance.description === undefined
        ? {}
        : { description: instance.description }),
      classId: instance.classId,
      guides: [...instance.guides],
      system: false,
    }),
  );
  concepts.push({
    id: NONE_CONCEPT_ID,
    label: NONE_CONCEPT_LABEL,
    guides: [],
    system: true,
  });
  return concepts;
}

/**
 * 출발 ID → 걸음 목록. 간선마다 from → to 걸음을 넣고 관계가 `direction: both` 면 to → from 걸음도 넣는다.
 * 같은 이름의 관계가 여럿이면 처음 것의 방향을 쓴다.
 */
export function relationAdjacency(
  ontology: ProcedureBookOntology,
): Map<string, CompiledRelationStep[]> {
  const directionOf = new Map<string, string>();
  for (const relation of ontology.relations) {
    if (!directionOf.has(relation.name)) {
      directionOf.set(relation.name, relation.direction);
    }
  }
  const adjacency = new Map<string, CompiledRelationStep[]>();
  const add = (from: string, step: CompiledRelationStep): void => {
    const steps = adjacency.get(from);
    if (steps) steps.push(step);
    else adjacency.set(from, [step]);
  };
  for (const edge of ontology.edges) {
    add(edge.from, { name: edge.name, to: edge.to });
    if (directionOf.get(edge.name) === 'both') {
      add(edge.to, { name: edge.name, to: edge.from });
    }
  }
  return adjacency;
}

/**
 * 정규형 정의를 실행용 형태로 컴파일한다. 승인 검증을 통과한 정의를 넣는다. 오류가 있는 정의도 컴파일은
 * 되지만 끊긴 참조는 그대로 남는다.
 */
export function compileProcedureBook(
  definition: ProcedureBookDefinition,
): CompiledProcedureBook {
  const procedures = compileProcedures(definition.procedures);
  return {
    formatVersion: definition.formatVersion,
    ontology: definition.ontology,
    concepts: compileConcepts(definition.ontology),
    procedures,
    tools: definition.tools,
    guides: definition.guides,
    // 객체 키는 Object.fromEntries 로 만들어 '__proto__' 같은 ID 도 자기 속성으로 남긴다.
    adjacency: Object.fromEntries(relationAdjacency(definition.ontology)),
    entryProcedureIds: procedures
      .filter((procedure) => procedure.entry)
      .map((procedure) => procedure.id),
  };
}
