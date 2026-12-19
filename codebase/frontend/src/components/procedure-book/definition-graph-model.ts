import type { ProcedureBookCheckIssue, ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { collectionItems, type Collection } from "./definition-edit";
import { edgeTargetId, isRecord } from "./definition-model";

/**
 * 절차집 정의를 절차 그래프의 노드와 간선으로 읽는 순수 함수 모음(CLE-SOP-BOOK-UI-GRAPH).
 *
 * 그래프는 편집 상태의 정의를 그대로 읽는다. 그래프만의 상태나 저장 형식은 없다. 노드 키는 컬렉션 안
 * 위치(`procedure:3`)라서 같은 ID 가 여럿이어도 모두 그리고, 고칠 항목을 위치로 찾는 폼과 같은 방법으로
 * 고친다. 정의에 없는 ID 는 `missing:<ID>` 노드 하나로 모은다.
 *
 * 백엔드 승인 검증의 연결 검사(`procedure-book-check-graph.ts`)와는 다른 모듈이다. 그쪽은 정의를 검사하고
 * 여기는 화면에 그린다. 다음 절차 상속은 백엔드 `compileProcedureFromChain` 과 같게 자신부터 조상 쪽으로
 * 처음 비어 있지 않은 `next` 를 쓴다.
 */

type Definition = ProcedureBookDefinition;
type Loose = Record<string, unknown>;

export type GraphItemKind = "class" | "instance" | "procedure";
export type GraphNodeKind = GraphItemKind | "missing";
export type GraphEdgeKind = "next" | "extends" | "onBusiness" | "parent" | "relation";

export interface GraphNode {
  key: string;
  kind: GraphNodeKind;
  id: string;
  /** 컬렉션 안 위치. 없는 항목은 -1 이다. */
  index: number;
  label?: string;
  /** 클래스: `anchorable: true` */
  anchorable?: boolean;
  /** 인스턴스: 속한 클래스 ID 와 그 클래스가 없는지 */
  classId?: string;
  classMissing?: boolean;
  /** 절차 */
  automation?: string;
  entry?: boolean;
  toolId?: string;
  issues: ProcedureBookCheckIssue[];
}

/** 간선을 만든 정의 값의 자리. 간선 지우기와 「어느 항목의 어느 필드 값인지」가 읽는다. */
export interface GraphEdgeOwner {
  collection: "procedures" | "classes" | "edges";
  index: number;
  /** 항목 ID. 관계 간선은 `<from>-<name>-><to>` 다. */
  id: string;
  field: "next" | "extends" | "failure.onBusiness" | "parent" | "edge";
  /** `next` 목록 안 위치 */
  position?: number;
}

export interface GraphEdge {
  key: string;
  kind: GraphEdgeKind;
  source: string;
  target: string;
  owner: GraphEdgeOwner;
  /** 조상에게 물려받은 다음 절차. `owner` 는 그 목록을 적은 조상 절차다. */
  inherited: boolean;
  /** 관계 간선: 관계 이름과 양쪽 방향인지 */
  relation?: string;
  both?: boolean;
  issues: ProcedureBookCheckIssue[];
}

export interface DefinitionGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  byKey: Map<string, GraphNode>;
  edgeByKey: Map<string, GraphEdge>;
}

export type GraphSelection = { type: "node"; key: string } | { type: "edge"; key: string };

const ITEM_COLLECTION = {
  class: "classes",
  instance: "instances",
  procedure: "procedures",
} as const satisfies Record<GraphItemKind, Collection>;

/** 노드 종류의 항목이 들어 있는 컬렉션 */
export function collectionOf<Kind extends GraphItemKind>(kind: Kind): (typeof ITEM_COLLECTION)[Kind] {
  return ITEM_COLLECTION[kind];
}

/** 노드가 나타내는 정의 항목. 없는 항목 노드이거나 그 자리에 항목이 없으면 빈 객체다. */
export function itemOf(definition: Definition, node: GraphNode): Loose {
  if (node.kind === "missing") return {};
  const item = collectionItems(definition, collectionOf(node.kind))[node.index];
  return isRecord(item) ? item : {};
}

export function graphNodeKey(kind: GraphItemKind, index: number): string {
  return `${kind}:${index}`;
}

export function missingKey(id: string): string {
  return `missing:${id}`;
}

/** 노드 키를 종류와 위치로 나눈다. 없는 항목은 위치 대신 ID 다. */
export function parseNodeKey(key: string): { kind: GraphNodeKind; index: number; id?: string } | null {
  const cut = key.indexOf(":");
  if (cut < 0) return null;
  const kind = key.slice(0, cut);
  const rest = key.slice(cut + 1);
  if (kind === "missing") return { kind, index: -1, id: rest };
  if (kind !== "class" && kind !== "instance" && kind !== "procedure") return null;
  const index = Number(rest);
  return Number.isInteger(index) ? { kind, index } : null;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

interface RawItem {
  index: number;
  item: Loose;
  id: string;
}

function rawItems(definition: Definition, collection: "classes" | "instances" | "procedures"): RawItem[] {
  return collectionItems(definition, collection).flatMap((item, index) =>
    isRecord(item) && typeof item.id === "string" ? [{ index, item, id: item.id }] : [],
  );
}

/** ID → 위치. 같은 ID 가 여럿이면 뒤의 것이다(백엔드 `procedureIndex` 와 같다). */
function indexById(items: RawItem[]): Map<string, RawItem> {
  return new Map(items.map((entry) => [entry.id, entry]));
}

/** 자기부터 `key` 를 따라 올라간 항목 목록. 순환이나 없는 항목을 만나면 멈춘다. */
function pointerChain(start: RawItem, byId: Map<string, RawItem>, key: string): RawItem[] {
  const chain: RawItem[] = [];
  const seen = new Set<number>();
  let current: RawItem | undefined = start;
  while (current && !seen.has(current.index)) {
    chain.push(current);
    seen.add(current.index);
    const parent = str(current.item[key]);
    current = parent === undefined ? undefined : byId.get(parent);
  }
  return chain;
}

/** 실제로 쓰는 다음 절차 목록과 그 목록을 적은 절차. 어디에도 없으면 `null` 이다. */
function effectiveNext(procedure: RawItem, byId: Map<string, RawItem>): { ids: string[]; from: RawItem } | null {
  for (const link of pointerChain(procedure, byId, "extends")) {
    const ids = strings(link.item.next);
    if (ids.length > 0) return { ids, from: link };
  }
  return null;
}

function chainNodes(target: string): string[] {
  return target.includes(" → ") ? target.split(" → ") : [target];
}

export function buildDefinitionGraph(
  definition: Definition,
  issues: ProcedureBookCheckIssue[] = [],
): DefinitionGraph {
  const classes = rawItems(definition, "classes");
  const instances = rawItems(definition, "instances");
  const procedures = rawItems(definition, "procedures");
  const classById = indexById(classes);
  const instanceById = indexById(instances);
  const procedureById = indexById(procedures);
  const relationItems = collectionItems(definition, "relations").filter(isRecord);
  const bothRelations = new Set(
    relationItems.filter((item) => item.direction === "both").map((item) => str(item.name)),
  );

  const nodes: GraphNode[] = [];
  for (const { index, item, id } of classes) {
    nodes.push({
      key: graphNodeKey("class", index),
      kind: "class",
      id,
      index,
      label: str(item.label),
      anchorable: item.anchorable === true,
      issues: [],
    });
  }
  for (const { index, item, id } of instances) {
    const classId = str(item.classId);
    nodes.push({
      key: graphNodeKey("instance", index),
      kind: "instance",
      id,
      index,
      label: str(item.label),
      classId,
      classMissing: classId === undefined || !classById.has(classId),
      issues: [],
    });
  }
  for (const { index, item, id } of procedures) {
    const action = isRecord(item.action) ? item.action : undefined;
    nodes.push({
      key: graphNodeKey("procedure", index),
      kind: "procedure",
      id,
      index,
      label: str(item.label),
      automation: str(item.automation),
      entry: item.entry === true,
      toolId: action ? str(action.toolId) : undefined,
      issues: [],
    });
  }

  const missing = new Map<string, GraphNode>();
  const resolve = (id: string, lookup: (id: string) => string | undefined): string => {
    const found = lookup(id);
    if (found) return found;
    if (!missing.has(id)) {
      missing.set(id, { key: missingKey(id), kind: "missing", id, index: -1, issues: [] });
    }
    return missingKey(id);
  };
  const procedureNode = (id: string) => {
    const found = procedureById.get(id);
    return found ? graphNodeKey("procedure", found.index) : undefined;
  };
  const classNode = (id: string) => {
    const found = classById.get(id);
    return found ? graphNodeKey("class", found.index) : undefined;
  };
  const anyNode = (id: string) => {
    const asClass = classNode(id);
    if (asClass) return asClass;
    const instance = instanceById.get(id);
    return instance ? graphNodeKey("instance", instance.index) : procedureNode(id);
  };

  const edges: GraphEdge[] = [];
  const base = { inherited: false, issues: [] as ProcedureBookCheckIssue[] };
  for (const { index, item, id } of classes) {
    const parent = str(item.parent);
    if (parent === undefined) continue;
    edges.push({
      ...base,
      key: `parent:${index}`,
      kind: "parent",
      source: graphNodeKey("class", index),
      target: resolve(parent, classNode),
      owner: { collection: "classes", index, id, field: "parent" },
      issues: [],
    });
  }
  for (const procedure of procedures) {
    const { index, item, id } = procedure;
    const source = graphNodeKey("procedure", index);
    const own = strings(item.next);
    own.forEach((target, position) => {
      edges.push({
        ...base,
        key: `next:${index}:${position}`,
        kind: "next",
        source,
        target: resolve(target, procedureNode),
        owner: { collection: "procedures", index, id, field: "next", position },
        issues: [],
      });
    });
    if (own.length === 0) {
      const used = effectiveNext(procedure, procedureById);
      used?.ids.forEach((target, position) => {
        edges.push({
          key: `inherited:${index}:${position}`,
          kind: "next",
          source,
          target: resolve(target, procedureNode),
          owner: { collection: "procedures", index: used.from.index, id: used.from.id, field: "next", position },
          inherited: true,
          issues: [],
        });
      });
    }
    const parent = str(item.extends);
    if (parent !== undefined) {
      edges.push({
        ...base,
        key: `extends:${index}`,
        kind: "extends",
        source,
        target: resolve(parent, procedureNode),
        owner: { collection: "procedures", index, id, field: "extends" },
        issues: [],
      });
    }
    const onBusiness = isRecord(item.failure) ? str(item.failure.onBusiness) : undefined;
    if (onBusiness !== undefined) {
      edges.push({
        ...base,
        key: `onBusiness:${index}`,
        kind: "onBusiness",
        source,
        target: resolve(onBusiness, procedureNode),
        owner: { collection: "procedures", index, id, field: "failure.onBusiness" },
        issues: [],
      });
    }
  }
  collectionItems(definition, "edges").forEach((item, index) => {
    if (!isRecord(item)) return;
    const from = str(item.from);
    const name = str(item.name);
    const to = str(item.to);
    if (from === undefined || name === undefined || to === undefined) return;
    edges.push({
      ...base,
      key: `relation:${index}`,
      kind: "relation",
      source: resolve(from, anyNode),
      target: resolve(to, anyNode),
      owner: { collection: "edges", index, id: edgeTargetId({ from, name, to }), field: "edge" },
      relation: name,
      both: bothRelations.has(name),
      issues: [],
    });
  });

  nodes.push(...missing.values());
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  const edgeByKey = new Map(edges.map((edge) => [edge.key, edge]));

  for (const issue of issues) {
    if (issue.kind === "edge") {
      for (const edge of edges) {
        if (edge.kind === "relation" && edge.owner.id === issue.target) edge.issues.push(issue);
      }
      continue;
    }
    if (issue.kind !== "class" && issue.kind !== "instance" && issue.kind !== "procedure") continue;
    const ids = new Set(chainNodes(issue.target));
    for (const node of nodes) {
      if (node.kind === issue.kind && ids.has(node.id)) node.issues.push(issue);
    }
  }

  return { nodes, edges, byKey, edgeByKey };
}

// ── 옆 패널 요약 ──

export interface ProcedureSummary {
  /** 자기부터 상속 사슬 */
  chain: string[];
  /** 실제로 쓰는 다음 절차 */
  next: string[];
  /** 그 목록을 적은 절차. 목록이 없으면 `null` */
  nextFrom: string | null;
  onBusiness?: string;
  toolId?: string;
}

export function procedureSummary(definition: Definition, index: number): ProcedureSummary | null {
  const procedures = rawItems(definition, "procedures");
  const self = procedures.find((entry) => entry.index === index);
  if (!self) return null;
  const byId = indexById(procedures);
  const used = effectiveNext(self, byId);
  const action = isRecord(self.item.action) ? self.item.action : undefined;
  return {
    chain: pointerChain(self, byId, "extends").map((link) => link.id),
    next: used?.ids ?? [],
    nextFrom: used?.from.id ?? null,
    onBusiness: isRecord(self.item.failure) ? str(self.item.failure.onBusiness) : undefined,
    toolId: action ? str(action.toolId) : undefined,
  };
}

export function classSummary(
  definition: Definition,
  index: number,
): { parentChain: string[]; instanceCount: number } | null {
  const classes = rawItems(definition, "classes");
  const self = classes.find((entry) => entry.index === index);
  if (!self) return null;
  return {
    parentChain: pointerChain(self, indexById(classes), "parent")
      .slice(1)
      .map((link) => link.id),
    instanceCount: rawItems(definition, "instances").filter((entry) => entry.item.classId === self.id).length,
  };
}

/** 없는 항목 노드를 가리키는 필드 목록. 물려받은 간선은 조상의 필드 하나로 센다. */
export function referringFields(graph: DefinitionGraph, key: string): GraphEdgeOwner[] {
  const seen = new Set<string>();
  const out: GraphEdgeOwner[] = [];
  for (const edge of graph.edges) {
    if (edge.target !== key && edge.source !== key) continue;
    const { owner } = edge;
    const id = `${owner.collection}:${owner.index}:${owner.field}:${owner.position ?? ""}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(owner);
  }
  return out;
}

// ── 고르기 · 중심 · 단계 보기 · 검색 ──

export interface GraphFocus {
  nodes: Set<string>;
  edges: Set<string>;
}

/** 고른 노드와 바로 이어진 노드 · 그 사이 간선. 간선을 고르면 그 간선과 양 끝이다. */
export function neighborhood(graph: DefinitionGraph, selection: GraphSelection): GraphFocus {
  if (selection.type === "edge") {
    const edge = graph.edgeByKey.get(selection.key);
    return edge
      ? { nodes: new Set([edge.source, edge.target]), edges: new Set([edge.key]) }
      : { nodes: new Set(), edges: new Set() };
  }
  const nodes = new Set([selection.key]);
  const edges = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.source !== selection.key && edge.target !== selection.key) continue;
    edges.add(edge.key);
    nodes.add(edge.source);
    nodes.add(edge.target);
  }
  return { nodes, edges };
}

/** 중심에서 방향과 상관없이 `depth` 이하의 간선으로 닿는 노드와 그 노드들 사이 간선. */
export function centerView(graph: DefinitionGraph, center: string, depth: number): GraphFocus {
  const adjacent = new Map<string, string[]>();
  for (const edge of graph.edges) {
    adjacent.set(edge.source, [...(adjacent.get(edge.source) ?? []), edge.target]);
    adjacent.set(edge.target, [...(adjacent.get(edge.target) ?? []), edge.source]);
  }
  const nodes = new Set([center]);
  let frontier = [center];
  for (let step = 0; step < depth; step += 1) {
    const next: string[] = [];
    for (const key of frontier) {
      for (const other of adjacent.get(key) ?? []) {
        if (nodes.has(other)) continue;
        nodes.add(other);
        next.push(other);
      }
    }
    frontier = next;
  }
  const edges = new Set(
    graph.edges.filter((edge) => nodes.has(edge.source) && nodes.has(edge.target)).map((edge) => edge.key),
  );
  return { nodes, edges };
}

/** ID 나 `label` 에 검색어가 든 노드. 대소문자를 가리지 않는다. */
export function searchGraphNodes(graph: DefinitionGraph, query: string, limit = 20): GraphNode[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return graph.nodes
    .filter((node) => node.id.toLowerCase().includes(needle) || node.label?.toLowerCase().includes(needle))
    .slice(0, limit);
}

// ── 편집 뒤 노드 키 다시 맞추기 ──

export type GraphItemIds = Record<"classes" | "instances" | "procedures", string[]>;

/** 컬렉션마다 위치별 ID. ID 가 없는 항목은 빈 문자열로 자리를 지킨다. */
export function graphItemIds(definition: Definition): GraphItemIds {
  const ids = (collection: "classes" | "instances" | "procedures") =>
    collectionItems(definition, collection).map((item) => (isRecord(item) ? (str(item.id) ?? "") : ""));
  return { classes: ids("classes"), instances: ids("instances"), procedures: ids("procedures") };
}

/**
 * 편집 전 위치 → 편집 뒤 위치. 길이가 같으면 그대로다(ID 바꾸기 · 칸 고치기). 길이가 다르면 앞에서부터
 * 같은 ID 끼리 맞추고, 짝이 없는 옛 항목은 `null` 이다(지운 항목).
 */
export function remapIndexes(prev: string[], next: string[]): (index: number) => number | null {
  if (prev.length === next.length) return (index) => (index < next.length ? index : null);
  const map = new Map<number, number>();
  let i = 0;
  let j = 0;
  while (i < prev.length && j < next.length) {
    if (prev[i] === next[j]) {
      map.set(i, j);
      i += 1;
      j += 1;
    } else if (next.length < prev.length) i += 1;
    else j += 1;
  }
  return (index) => map.get(index) ?? null;
}

/** 노드 키를 편집 뒤 위치로 옮긴다. 지운 노드면 `null`, 없는 항목은 그대로다. */
export function remapNodeKey(key: string, prev: GraphItemIds, next: GraphItemIds): string | null {
  const parsed = parseNodeKey(key);
  if (!parsed) return null;
  if (parsed.kind === "missing") return key;
  const collection = collectionOf(parsed.kind);
  const index = remapIndexes(prev[collection], next[collection])(parsed.index);
  return index === null ? null : graphNodeKey(parsed.kind, index);
}

// ── 탭의 화면 상태 ──

/** 고른 노드에서 간선 `depth` 개 안에 닿는 노드만 그리는 중심 보기 */
export interface GraphCenterView {
  mode: "center";
  /** 중심 노드 키 */
  center: string;
  depth: 1 | 2 | 3;
}

export type GraphViewMode = { mode: "all" } | GraphCenterView;

/**
 * 그래프 탭의 화면 상태. 끌어 옮긴 위치 · 고른 항목 · 보기는 탭을 보는 동안만 두고 정의에 저장하지 않는다.
 */
export interface GraphViewState {
  /** 끌어 옮긴 노드 위치. 노드 키별이다. */
  dragged: Map<string, { x: number; y: number }>;
  selection: GraphSelection | null;
  view: GraphViewMode;
  /** 「노드 더하기」로 더하는 중인 노드의 종류. 정의에 그 노드가 생기면 고른다. */
  pendingAdd: GraphItemKind | null;
}

/** 컬렉션이 늘었으면 맨 뒤에 더한 노드의 키. 늘지 않았으면 `null` 이다. */
function addedNodeKey(kind: GraphItemKind, before: GraphItemIds, after: GraphItemIds): string | null {
  const collection = collectionOf(kind);
  const count = after[collection].length;
  return count > before[collection].length ? graphNodeKey(kind, count - 1) : null;
}

/**
 * 항목을 지우거나 더해 노드 키(`<종류>:<위치>`)가 밀렸을 때 화면 상태를 새 키로 옮긴다. 받은 상태는 바꾸지 않는다.
 *
 * - 끌어 옮긴 위치는 새 키로 옮기고 지운 노드의 위치는 버린다.
 * - 「노드 더하기」로 그 종류의 노드가 생겼으면 그 노드를 고른다. 아니면 고른 노드를 새 키로 옮긴다.
 *   고른 노드를 지웠으면 고르지 않는다. 고른 간선은 키가 노드 키로 되어 있어 풀어 둔다.
 *   어느 쪽이든 기다림은 지운다.
 * - 중심 보기는 중심 노드를 새 키로 옮긴다. 중심 노드를 지웠으면 전체 보기로 돌린다.
 */
export function remapGraphState(state: GraphViewState, before: GraphItemIds, after: GraphItemIds): GraphViewState {
  const remap = (key: string) => remapNodeKey(key, before, after);

  const dragged = new Map<string, { x: number; y: number }>();
  for (const [key, point] of state.dragged) {
    const moved = remap(key);
    if (moved) dragged.set(moved, point);
  }

  let selection: GraphSelection | null = null;
  const added = state.pendingAdd ? addedNodeKey(state.pendingAdd, before, after) : null;
  if (added) {
    selection = { type: "node", key: added };
  } else if (state.selection?.type === "node") {
    const moved = remap(state.selection.key);
    selection = moved ? { type: "node", key: moved } : null;
  }

  let view = state.view;
  if (view.mode === "center") {
    const moved = remap(view.center);
    view = moved ? { ...view, center: moved } : { mode: "all" };
  }

  return { dragged, selection, view, pendingAdd: null };
}
