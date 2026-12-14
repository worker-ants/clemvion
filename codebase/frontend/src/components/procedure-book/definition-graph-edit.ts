import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import {
  addItem,
  collectionItems,
  countReferences,
  newItem,
  removeItem,
  setIn,
  updateItem,
  type Collection,
} from "./definition-edit";
import { isRecord } from "./definition-model";
import {
  nodeKey,
  type DefinitionGraph,
  type GraphEdge,
  type GraphItemKind,
  type GraphNode,
} from "./definition-graph-model";

/**
 * 그래프에서 정의를 고치는 순수 함수 모음(CLE-SOP-BOOK-UI-GRAPH 「그래프에서 고치기」).
 *
 * 모두 폼과 같은 편집 상태(정의 JSON)를 받아 새 정의를 돌려준다. 순환이나 없는 ID 는 막지 않고 승인 검증에
 * 맡긴다. 항목을 지울 때 가리키던 값을 함께 지우지 않는 것도 폼과 같다.
 */

type Definition = ProcedureBookDefinition;
type Loose = Record<string, unknown>;

const COLLECTION: Record<GraphItemKind, Collection> = {
  class: "classes",
  instance: "instances",
  procedure: "procedures",
};

export type SingleValueKind = "extends" | "onBusiness" | "parent";

export type ConnectOption =
  | { kind: "next"; exists: boolean; replacesInherited: boolean }
  | { kind: SingleValueKind; exists: boolean; current?: string };

export interface ConnectMenu {
  source: GraphNode;
  target: GraphNode;
  /** 관계 간선을 뺀 간선 종류. 두 노드의 종류에 맞는 것만 있다. */
  options: ConnectOption[];
  /** 고를 수 있는 관계. 비어 있으면 관계를 먼저 더하라고 안내한다. */
  relations: { name: string; exists: boolean }[];
}

export type ConnectChoice = { kind: "next" | SingleValueKind } | { kind: "relation"; relation: string };

const SINGLE_VALUE_PATH: Record<SingleValueKind, string[]> = {
  extends: ["extends"],
  onBusiness: ["failure", "onBusiness"],
  parent: ["parent"],
};

function itemOf(definition: Definition, node: GraphNode): Loose {
  if (node.kind === "missing") return {};
  const item = collectionItems(definition, COLLECTION[node.kind])[node.index];
  return isRecord(item) ? item : {};
}

function valueAt(item: Loose, path: string[]): string | undefined {
  let current: unknown = item;
  for (const key of path) current = isRecord(current) ? current[key] : undefined;
  return typeof current === "string" ? current : undefined;
}

function ownNext(item: Loose): string[] {
  return Array.isArray(item.next) ? item.next.filter((id): id is string => typeof id === "string") : [];
}

/**
 * 연결점에서 끌어 놓았을 때 여는 연결 메뉴. 같은 노드이거나 한쪽이 없는 항목 노드면 `null` 이다.
 */
export function connectMenu(
  definition: Definition,
  graph: DefinitionGraph,
  sourceKey: string,
  targetKey: string,
): ConnectMenu | null {
  if (sourceKey === targetKey) return null;
  const source = graph.byKey.get(sourceKey);
  const target = graph.byKey.get(targetKey);
  if (!source || !target || source.kind === "missing" || target.kind === "missing") return null;
  const item = itemOf(definition, source);
  const single = (kind: SingleValueKind): ConnectOption => {
    const current = valueAt(item, SINGLE_VALUE_PATH[kind]);
    return { kind, exists: current === target.id, current };
  };
  const options: ConnectOption[] = [];
  if (source.kind === "procedure" && target.kind === "procedure") {
    const own = ownNext(item);
    const inherits = own.length === 0 && graph.edges.some((edge) => edge.inherited && edge.source === source.key);
    options.push({ kind: "next", exists: own.includes(target.id), replacesInherited: inherits });
    options.push(single("extends"), single("onBusiness"));
  } else if (source.kind === "class" && target.kind === "class") {
    options.push(single("parent"));
  }
  const edges = collectionItems(definition, "edges").filter(isRecord);
  const relations = collectionItems(definition, "relations")
    .filter(isRecord)
    .map((relation) => relation.name)
    .filter((name): name is string => typeof name === "string")
    .map((name) => ({
      name,
      exists: edges.some((edge) => edge.from === source.id && edge.name === name && edge.to === target.id),
    }));
  return { source, target, options, relations };
}

/** 연결 메뉴에서 고른 간선을 정의에 넣는다. */
export function applyConnect(
  definition: Definition,
  source: GraphNode,
  target: GraphNode,
  choice: ConnectChoice,
): Definition {
  if (source.kind === "missing" || target.kind === "missing") return definition;
  if (choice.kind === "relation") {
    return addItem(definition, "edges", { from: source.id, name: choice.relation, to: target.id });
  }
  const collection = COLLECTION[source.kind];
  if (choice.kind === "next") {
    return updateItem(definition, collection, source.index, (item) => ({
      ...item,
      next: [...ownNext(item), target.id],
    }));
  }
  return updateItem(definition, collection, source.index, (item) =>
    setIn(item, SINGLE_VALUE_PATH[choice.kind as SingleValueKind], target.id),
  );
}

/** 간선의 값 하나를 지운다. 물려받은 다음 절차 간선은 지우지 못해 `null` 이다. */
export function deleteEdge(definition: Definition, edge: GraphEdge): Definition | null {
  if (edge.inherited) return null;
  const { owner } = edge;
  switch (edge.kind) {
    case "relation":
      return removeItem(definition, "edges", owner.index);
    case "next":
      return updateItem(definition, "procedures", owner.index, (item) => {
        const rest = ownNext(item).filter((_, position) => position !== owner.position);
        return setIn(item, ["next"], rest.length > 0 ? rest : undefined);
      });
    default:
      return updateItem(definition, owner.collection, owner.index, (item) =>
        setIn(item, SINGLE_VALUE_PATH[edge.kind as SingleValueKind], undefined),
      );
  }
}

/** 폼의 「추가」와 같은 기본값으로 노드를 더한다. 클래스가 없으면 인스턴스를 더하지 못해 `null` 이다. */
export function addNode(
  definition: Definition,
  kind: GraphItemKind,
): { definition: Definition; key: string } | null {
  const collection = COLLECTION[kind];
  const item = newItem(definition, collection);
  if (!item) return null;
  const index = collectionItems(definition, collection).length;
  return { definition: addItem(definition, collection, item), key: nodeKey(kind, index) };
}

/** 노드의 항목만 지운다. 없는 항목 노드는 지우지 못해 정의를 그대로 돌려준다. */
export function deleteNode(definition: Definition, node: GraphNode): Definition {
  if (node.kind === "missing") return definition;
  return removeItem(definition, COLLECTION[node.kind], node.index);
}

/** 노드 ID 를 가리키는 필드 수. 지우기 확인 대화상자에 보인다. */
export function nodeReferenceCount(definition: Definition, node: GraphNode): number {
  if (node.kind === "missing") return 0;
  return countReferences(definition, node.kind, node.id);
}
