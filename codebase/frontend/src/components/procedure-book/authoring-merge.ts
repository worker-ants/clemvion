import type { ProcedureBookCheckIssue, ProcedureBookDefinition } from "@/lib/api/procedure-books";
import type { SopAuthoringItem, SopAuthoringItemKind } from "@/lib/api/sop-authoring";
import {
  addItem,
  collectionItems,
  PROCEDURE_ID_MAX_LENGTH,
  uniqueId,
  type Collection,
} from "./definition-edit";

/**
 * 고른 제안 항목을 편집 중인 정의에 더하는 순수 함수(CLE-SOP-AUTHOR-PROPOSAL 「초안에 더하기」).
 *
 * 있는 항목은 고치지 않고 목록 끝에 새 항목만 더한다. 저장은 하지 않는다.
 */

type Definition = ProcedureBookDefinition;

/** 클래스나 관계가 없어 새로 더할 때 붙이는 글. 화면의 언어로 쓴다. */
export interface AuthoringMergeLabels {
  /** 개념을 분류하는 클래스의 이름 */
  conceptClass: string;
  /** 개념에서 절차로 넘어가는 관계의 설명 */
  answeredBy: string;
}

/** 개념에서 절차로 넘어갈 수 있는 관계가 없을 때 더하는 관계의 이름 */
const ANSWERED_BY = "answered-by";

export const isSelectable = (item: SopAuthoringItem): boolean => item.problems.length === 0;

/** 항목의 이름. 절차와 개념은 라벨, 안내 문서는 제목이다. */
export function itemName({ kind, definition }: SopAuthoringItem): string {
  const name = kind === "guide" ? definition.title : definition.label;
  return typeof name === "string" ? name : "";
}

/** `key` 를 고르거나 뺀 새 선택. 절차를 고르면 그 절차가 가리키는 개념과 안내 문서도 함께 고른다. */
export function toggleSelection(
  items: readonly SopAuthoringItem[],
  selected: ReadonlySet<string>,
  key: string,
  checked: boolean,
): ReadonlySet<string> {
  const next = new Set(selected);
  if (!checked) {
    next.delete(key);
    return next;
  }
  const selectable = new Map(items.filter(isSelectable).map((item) => [item.key, item]));
  const item = selectable.get(key);
  for (const target of item ? [key, ...item.conceptKeys, ...item.guideKeys] : []) {
    if (selectable.has(target)) next.add(target);
  }
  return next;
}

const COLLECTIONS: Readonly<Record<SopAuthoringItemKind, Collection>> = {
  procedure: "procedures",
  concept: "instances",
  guide: "guides",
};

/** 한글을 적은 방식(NFC · NFD), 공백, 대소문자가 달라도 같은 이름으로 본다. */
const normalizeName = (name: unknown) =>
  typeof name === "string" ? name.normalize("NFC").replace(/\s+/g, "").toLowerCase() : "";

/** 정의에 이름이 같은 절차나 안내 문서가 이미 있는 항목의 `key` */
export function sameNameKeys(definition: Definition, items: readonly SopAuthoringItem[]): ReadonlySet<string> {
  const names = {
    procedure: new Set(collectionItems(definition, "procedures").map((item) => normalizeName(item.label))),
    guide: new Set(collectionItems(definition, "guides").map((item) => normalizeName(item.title))),
  };
  return new Set(
    items
      .filter((item) => item.kind !== "concept" && names[item.kind].has(normalizeName(itemName(item))))
      .map(({ key }) => key),
  );
}

/** 겹치지 않는 절차 ID. 번호를 붙여도 상한을 넘지 않게 앞부분을 자른다. */
function uniqueProcedureId(taken: ReadonlySet<string>, base: string): string {
  let id = base.slice(0, PROCEDURE_ID_MAX_LENGTH);
  for (let n = 2; taken.has(id); n += 1) {
    const suffix = `-${n}`;
    id = `${base.slice(0, PROCEDURE_ID_MAX_LENGTH - suffix.length)}${suffix}`;
  }
  return id;
}

const isText = (value: unknown): value is string => typeof value === "string";
const idsIn = (definition: Definition, collection: Collection) =>
  collectionItems(definition, collection)
    .map(({ id }) => id)
    .filter(isText);

/** `selected` 의 항목을 더한 새 정의. 고를 수 없는 항목은 골라도 더하지 않는다. */
export function mergeProposal(
  definition: Definition,
  items: readonly SopAuthoringItem[],
  selected: ReadonlySet<string>,
  labels: AuthoringMergeLabels,
): Definition {
  const picked = items.filter((item) => selected.has(item.key) && isSelectable(item));
  const of = (kind: SopAuthoringItemKind) => picked.filter((item) => item.kind === kind);
  const [guides, concepts, procedures] = [of("guide"), of("concept"), of("procedure")];
  let next = definition;

  // 클래스 · 인스턴스 · 절차는 한 공간에서, 안내 문서는 따로 겹침을 본다.
  const nodeIds = new Set((["classes", "instances", "procedures"] as const).flatMap((name) => idsIn(definition, name)));
  const guideIds = new Set(idsIn(definition, "guides"));
  const savedConcepts = new Set(idsIn(definition, "instances"));
  /** 제안 항목의 `key` 에서 더한 뒤의 ID 로 */
  const newIds = new Map<string, string>();
  const take = (item: SopAuthoringItem): string => {
    const taken = item.kind === "guide" ? guideIds : nodeIds;
    const base = String(item.definition.id);
    const id = item.kind === "procedure" ? uniqueProcedureId(taken, base) : uniqueId(taken, base);
    taken.add(id);
    newIds.set(item.key, id);
    return id;
  };
  const add = (item: SopAuthoringItem, over: Record<string, unknown> = {}) => {
    next = addItem(next, COLLECTIONS[item.kind], { ...item.definition, ...over, id: take(item) });
  };
  const resolve = (keys: readonly string[]) => keys.map((key) => newIds.get(key)).filter(isText);

  for (const item of guides) add(item);

  if (concepts.length > 0) {
    const anchor = collectionItems(next, "classes").find((item) => item.anchorable === true && isText(item.id));
    let classId = anchor?.id;
    if (!isText(classId)) {
      // 클래스의 ID 는 서버가 개념에 적어 준 것을 쓴다.
      const id = uniqueId(nodeIds, String(concepts[0].definition.classId));
      nodeIds.add(id);
      next = addItem(next, "classes", { id, label: labels.conceptClass, anchorable: true });
      classId = id;
    }
    for (const item of concepts) add(item, { classId });
  }

  const edges: { from: string; to: string }[] = [];
  for (const item of procedures) {
    const inject = resolve(item.guideKeys);
    add(item, inject.length > 0 ? { guides: { ...asRecord(item.definition.guides), inject } } : {});
    const to = newIds.get(item.key) as string;
    const existing = item.existingConceptIds.filter((id) => savedConcepts.has(id));
    for (const from of [...existing, ...resolve(item.conceptKeys)]) edges.push({ from, to });
  }
  if (edges.length === 0) return next;

  const relations = collectionItems(next, "relations");
  let name = relations.find((item) => item.traversable === true && isText(item.name))?.name;
  if (!isText(name)) {
    name = uniqueId(
      relations.map((item) => item.name).filter(isText),
      ANSWERED_BY,
    );
    next = addItem(next, "relations", { name, traversable: true, direction: "out", description: labels.answeredBy });
  }
  for (const { from, to } of edges) next = addItem(next, "edges", { from, name, to });
  return next;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** 더한 뒤의 검증 결과에서 처음부터 있던 것을 뺀다. 코드 · 대상 · 위치가 같으면 같은 문제다. */
export function newIssues(
  before: readonly ProcedureBookCheckIssue[],
  after: readonly ProcedureBookCheckIssue[],
): ProcedureBookCheckIssue[] {
  const keyOf = ({ code, kind, target, path }: ProcedureBookCheckIssue) => JSON.stringify([code, kind, target, path]);
  const known = new Set(before.map(keyOf));
  return after.filter((issue) => !known.has(keyOf(issue)));
}
