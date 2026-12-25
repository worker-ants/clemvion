/**
 * 2단계 후보 절차 검색의 순수 부분: 개념에서 절차까지 관계를 따라가기, 다음 절차 모으기, 임베딩 유사도로
 * 추리기, principal 에 따른 도구 접근 판정.
 * 근거: NERV `CLE-SOP-TURN-CASE` 「후보 절차 검색 (2단계)」 「절차 선택 (3단계)」, `CLE-SOP-TURN-VALID-ACCESS` 「principal 이 없을 때」.
 */
import type { CompiledProcedure, CompiledProcedureBook } from '../book';
import type { SopPrincipal } from './sop-runner.types';

/** 개념에서 닿은 절차와 따라간 경로(개념부터 절차까지의 ID) */
export interface SopReachedProcedure {
  procedureId: string;
  path: string[];
}

interface WalkIndex {
  traversable: Set<string>;
  procedureIds: Set<string>;
  instanceById: Map<
    string,
    CompiledProcedureBook['ontology']['instances'][number]
  >;
  classById: Map<string, CompiledProcedureBook['ontology']['classes'][number]>;
  adjacency: Map<string, CompiledProcedureBook['adjacency'][string]>;
  order: Map<string, number>;
}

/** 절차집 객체마다 한 번 만든다. 절차집은 승인 버전마다 바뀌지 않는 값이라 객체 기준으로 캐시한다. */
const walkIndexCache = new WeakMap<CompiledProcedureBook, WalkIndex>();

function walkIndex(book: CompiledProcedureBook): WalkIndex {
  const cached = walkIndexCache.get(book);
  if (cached) return cached;
  const { ontology } = book;
  const built: WalkIndex = {
    traversable: new Set(
      ontology.relations
        .filter((relation) => relation.traversable)
        .map((relation) => relation.name),
    ),
    procedureIds: new Set(book.procedures.map((item) => item.id)),
    instanceById: new Map(ontology.instances.map((item) => [item.id, item])),
    classById: new Map(ontology.classes.map((item) => [item.id, item])),
    adjacency: new Map(Object.entries(book.adjacency)),
    order: new Map(book.procedures.map((item, index) => [item.id, index])),
  };
  walkIndexCache.set(book, built);
  return built;
}

/**
 * 개념에서 `traversable` 관계를 따라 닿는 절차. 승인 검사의 걸음(`procedure-book-check-graph` 의
 * `proceduresFromConcept`)과 같게 걷는다. 깊이마다 간선을 한 걸음 가고, 인스턴스면 그 클래스의 부모 클래스로,
 * 클래스면 그 부모로도 한 걸음 간다. 절차에 닿으면 거기서 멈춘다. 결과는 절차 정의 순서다.
 */
export function proceduresReachableFromConcept(
  book: CompiledProcedureBook,
  conceptId: string,
  maxHops: number,
): SopReachedProcedure[] {
  const {
    traversable,
    procedureIds,
    instanceById,
    classById,
    adjacency,
    order,
  } = walkIndex(book);

  const previous = new Map<string, string | null>([[conceptId, null]]);
  const reached: string[] = [];
  let frontier = [conceptId];
  for (let depth = 0; depth < maxHops && frontier.length > 0; depth += 1) {
    const next: string[] = [];
    for (const node of frontier) {
      for (const step of adjacency.get(node) ?? []) {
        if (!traversable.has(step.name) || previous.has(step.to)) continue;
        previous.set(step.to, node);
        if (procedureIds.has(step.to)) reached.push(step.to);
        else next.push(step.to);
      }
      const classId =
        instanceById.get(node)?.classId ??
        (classById.has(node) ? node : undefined);
      const parent =
        classId === undefined ? undefined : classById.get(classId)?.parent;
      if (parent !== undefined && !previous.has(parent)) {
        previous.set(parent, node);
        next.push(parent);
      }
    }
    frontier = next;
  }

  return reached
    .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
    .map((procedureId) => ({
      procedureId,
      path: pathTo(previous, procedureId),
    }));
}

function pathTo(previous: Map<string, string | null>, id: string): string[] {
  const path: string[] = [];
  let current: string | null | undefined = id;
  while (current !== null && current !== undefined) {
    path.unshift(current);
    current = previous.get(current);
  }
  return path;
}

/** 후보 하나. `filtered` 가 있으면 걸러진 후보다. */
export interface SopCandidate {
  procedureId: string;
  origin: 'concept' | 'next';
  path: string[];
  /** 지금 절차의 다음 절차로 이어졌는가. 이런 후보 가운데 진입 절차가 아닌 것은 추리지 않는다. */
  nextLinked: boolean;
  entry: boolean;
  filtered?: 'not_entry';
}

/**
 * 후보는 개념에서 닿는 절차와 지금 절차의 다음 절차 두 곳에서만 온다. 그 가운데 진입 절차이거나 다음 절차로
 * 이어진 것만 남긴다. 결과는 절차 정의 순서이고 걸러진 후보도 `filtered` 로 함께 돌려준다(추적용).
 */
export function collectCandidates(
  book: CompiledProcedureBook,
  conceptId: string | null,
  currentProcedureId: string | null,
  maxHops: number,
): SopCandidate[] {
  const byId = procedureMap(book);
  const current =
    currentProcedureId === null ? undefined : byId.get(currentProcedureId);
  const nextIds = new Set((current?.next ?? []).filter((id) => byId.has(id)));
  const items = new Map<string, SopCandidate>();
  if (conceptId !== null) {
    for (const reached of proceduresReachableFromConcept(
      book,
      conceptId,
      maxHops,
    )) {
      const procedure = byId.get(reached.procedureId)!;
      const nextLinked = nextIds.has(procedure.id);
      items.set(procedure.id, {
        procedureId: procedure.id,
        origin: nextLinked ? 'next' : 'concept',
        path: nextLinked ? [current!.id, procedure.id] : reached.path,
        nextLinked,
        entry: procedure.entry,
        ...(procedure.entry || nextLinked ? {} : { filtered: 'not_entry' }),
      });
    }
  }
  for (const id of nextIds) {
    if (items.has(id)) continue;
    items.set(id, {
      procedureId: id,
      origin: 'next',
      path: [current!.id, id],
      nextLinked: true,
      entry: byId.get(id)!.entry,
    });
  }
  const order = new Map(book.procedures.map((item, index) => [item.id, index]));
  return [...items.values()].sort(
    (a, b) => (order.get(a.procedureId) ?? 0) - (order.get(b.procedureId) ?? 0),
  );
}

/** 절차 ID → 컴파일한 절차. 같은 ID 가 여럿이면 앞의 것이다. */
export function procedureMap(
  book: CompiledProcedureBook,
): Map<string, CompiledProcedure> {
  const map = new Map<string, CompiledProcedure>();
  for (const procedure of book.procedures) {
    if (!map.has(procedure.id)) map.set(procedure.id, procedure);
  }
  return map;
}

/** ID 로 저장된 벡터. 상속 속성(`toString` 등)은 저장된 벡터로 보지 않는다. */
function storedVector(
  vectors: Readonly<Record<string, readonly number[]>>,
  id: string,
): readonly number[] | undefined {
  return Object.prototype.hasOwnProperty.call(vectors, id)
    ? vectors[id]
    : undefined;
}

/**
 * 저장된 벡터를 질의 벡터와 견줄 수 있는가. `ids` 에 저장된 벡터가 하나라도 있고 그 길이가 모두 질의와 같아야 한다.
 * 길이가 다르면 다른 모델이나 다른 출력 설정으로 만든 벡터다. 벡터가 없는 ID 는 건너뛴다(`narrowBySimilarity` 가 뒤로 민다).
 */
export function hasComparableVectors(
  ids: readonly string[],
  vectors: Readonly<Record<string, readonly number[]>>,
  query: readonly number[],
): boolean {
  const stored = ids
    .map((id) => storedVector(vectors, id))
    .filter((vector) => vector !== undefined);
  return (
    stored.length > 0 &&
    stored.every((vector) => vector.length === query.length)
  );
}

/**
 * 임베딩 유사도로 ID 를 `limit` 개 이하로 추린다. 결과는 입력 순서(정의 순서)를 지킨다. 벡터가 없는 ID 는
 * 가장 뒤로 민다. 점수가 같으면 앞의 것을 남긴다. 길이가 같은지는 부르는 쪽이 `hasComparableVectors` 로 먼저 본다.
 */
export function narrowBySimilarity(
  ids: readonly string[],
  vectors: Readonly<Record<string, readonly number[]>>,
  query: readonly number[],
  limit: number,
): string[] {
  if (ids.length <= limit) return [...ids];
  const scored = ids.map((id, index) => {
    const vector = storedVector(vectors, id);
    return {
      id,
      index,
      score: vector === undefined ? -Infinity : cosine(vector, query),
    };
  });
  const kept = new Set(
    [...scored]
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .slice(0, limit)
      .map((item) => item.id),
  );
  return ids.filter((id) => kept.has(id));
}

export function cosine(a: readonly number[], b: readonly number[]): number {
  const length = Math.min(a.length, b.length);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < length; index += 1) {
    dot += a[index] * b[index];
    normA += a[index] * a[index];
    normB += b[index] * b[index];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/** 절차가 부르는 도구 계약: action · 결과 확인 조회 · 조회 단계 */
export function procedureToolIds(procedure: CompiledProcedure): string[] {
  const ids = new Set<string>();
  if (procedure.action) {
    ids.add(procedure.action.toolId);
    if (procedure.action.outcomeCheck) {
      ids.add(procedure.action.outcomeCheck.toolId);
    }
  }
  for (const need of Object.values(procedure.needs)) {
    for (const step of need.acquire) {
      if (typeof step !== 'string') ids.add(step.api);
    }
  }
  return [...ids];
}

/**
 * principal 로 절차의 도구를 쓸 수 있는가. 공개가 아닌 도구를 쓰는 절차는 principal 이 없으면
 * `no_principal`, 역할이 맞지 않으면 `role` 이다. 둘 다 조건이 거짓인 후보로 다룬다.
 * `roles` 는 도구 실행기 포트가 principal 에 붙인 역할이다(`SopToolPort.principalRoles`).
 */
export function procedureAccess(
  book: CompiledProcedureBook,
  procedure: CompiledProcedure,
  principal: SopPrincipal | null,
  roles: readonly string[],
): 'ok' | 'no_principal' | 'role' {
  const tools = new Map(book.tools.map((tool) => [tool.id, tool]));
  for (const toolId of procedureToolIds(procedure)) {
    const tool = tools.get(toolId);
    if (!tool || tool.access === 'public') continue;
    if (principal === null) return 'no_principal';
    if (
      tool.access === 'role' &&
      !tool.requiredRoles.some((role) => roles.includes(role))
    ) {
      return 'role';
    }
  }
  return 'ok';
}
