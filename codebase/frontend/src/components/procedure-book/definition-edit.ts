import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { isRecord } from "./definition-model";

/**
 * 절차집 초안을 폼으로 고칠 때 쓰는 순수 함수 모음(CLE-SOP-BOOK-UI 「상세」 폼 편집).
 *
 * 편집 상태는 저장할 정의 JSON 그 자체다. 화면에서 저장 형식을 새로 정하지 않고 CLE-SOP-BOOK-SCHEMA 의
 * 키를 그대로 고친다. 선택 키에 빈 값을 넣으면 키를 지운다. 서버의 ID 스키마가 빈 문자열을 받지 않기
 * 때문이다. 기본값이 있는 키를 비우면 서버가 저장할 때 기본값을 채운다.
 */

type Loose = Record<string, unknown>;
type Definition = ProcedureBookDefinition;

export type Collection =
  | "classes"
  | "instances"
  | "relations"
  | "edges"
  | "procedures"
  | "tools"
  | "guides";

const ONTOLOGY_COLLECTIONS: ReadonlySet<Collection> = new Set([
  "classes",
  "instances",
  "relations",
  "edges",
]);

/** ID · 이름 상한. 서버 `isValidIdOrName` 과 같다. */
export const ID_MAX_LENGTH = 100;
/** 절차 ID 상한. 서버 승인 검증 `bad-procedure-id` 와 같다. */
export const PROCEDURE_ID_MAX_LENGTH = 32;
const PROCEDURE_ID_PATTERN = /^[\x20-\x7E]+$/;

/** 앞뒤 공백이 없는 1~100자. 글자 수는 서버처럼 코드 포인트로 센다(CLE-SOP-BOOK-SCHEMA 「공통 규칙」). */
export function isValidIdOrName(value: string): boolean {
  const length = [...value].length;
  return length >= 1 && length <= ID_MAX_LENGTH && value.trim() === value;
}

/** 절차 ID 는 32자 이하의 ASCII 인쇄 가능 문자(U+0020~U+007E)다. */
export function isValidProcedureId(value: string): boolean {
  return value.length <= PROCEDURE_ID_MAX_LENGTH && PROCEDURE_ID_PATTERN.test(value);
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === "";
}

/**
 * `path` 에 값을 넣은 새 객체. 빈 문자열 · `undefined` 면 그 키를 지운다. 필수 문자열 칸(`label` ·
 * `title` · `body`)은 `keepEmpty` 로 빈 문자열을 남긴다. 없는 중간 객체는 만든다.
 */
export function setIn(
  target: Loose,
  path: string[],
  value: unknown,
  options: { keepEmpty?: boolean } = {},
): Loose {
  const [key, ...rest] = path;
  if (rest.length === 0) {
    const next = { ...target };
    if (value === undefined || (!options.keepEmpty && isBlank(value))) delete next[key];
    else next[key] = value;
    return next;
  }
  const child = isRecord(target[key]) ? target[key] : {};
  return { ...target, [key]: setIn(child, rest, value, options) };
}

/** 컬렉션 배열. 개념 체계 컬렉션은 `ontology` 아래에 있다. 없으면 빈 배열이다. */
export function collectionItems(definition: Definition, collection: Collection): Loose[] {
  const owner = ONTOLOGY_COLLECTIONS.has(collection)
    ? isRecord(definition.ontology)
      ? definition.ontology
      : {}
    : definition;
  const items = owner[collection];
  return Array.isArray(items) ? (items as Loose[]) : [];
}

function withCollection(definition: Definition, collection: Collection, items: Loose[]): Definition {
  if (!ONTOLOGY_COLLECTIONS.has(collection)) return { ...definition, [collection]: items };
  const ontology = isRecord(definition.ontology) ? definition.ontology : {};
  return { ...definition, ontology: { ...ontology, [collection]: items } };
}

export function updateItem(
  definition: Definition,
  collection: Collection,
  index: number,
  update: (item: Loose) => Loose,
): Definition {
  const items = collectionItems(definition, collection);
  return withCollection(
    definition,
    collection,
    items.map((item, i) => (i === index ? update(isRecord(item) ? item : {}) : item)),
  );
}

export function addItem(definition: Definition, collection: Collection, item: Loose): Definition {
  return withCollection(definition, collection, [...collectionItems(definition, collection), item]);
}

export function removeItem(definition: Definition, collection: Collection, index: number): Definition {
  return withCollection(
    definition,
    collection,
    collectionItems(definition, collection).filter((_, i) => i !== index),
  );
}

/** `base` 가 쓰이고 있으면 `base-2` · `base-3` … 가운데 처음 비는 것. */
export function uniqueId(taken: Iterable<string>, base: string): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

function idsOf(definition: Definition, collection: Collection, key = "id"): string[] {
  return collectionItems(definition, collection)
    .map((item) => item[key])
    .filter((id): id is string => typeof id === "string");
}

/**
 * 「추가」 버튼이 넣을 새 항목. CLE-SOP-BOOK-SCHEMA 의 필수 키만 채운다. 인스턴스는 클래스가,
 * 간선은 관계와 잇는 대상이 있어야 만들 수 있어 없으면 `null` 이다.
 */
export function newItem(definition: Definition, collection: Collection): Loose | null {
  const classes = idsOf(definition, "classes");
  switch (collection) {
    case "classes":
      return { id: uniqueId(classes, "new-class") };
    case "instances":
      if (classes.length === 0) return null;
      return {
        id: uniqueId(idsOf(definition, "instances"), "new-instance"),
        classId: classes[0],
        label: "",
      };
    case "relations":
      return { name: uniqueId(idsOf(definition, "relations", "name"), "new-relation") };
    case "edges": {
      const relations = idsOf(definition, "relations", "name");
      const nodes = [...classes, ...idsOf(definition, "instances"), ...idsOf(definition, "procedures")];
      if (relations.length === 0 || nodes.length === 0) return null;
      return { from: nodes[0], name: relations[0], to: nodes[0] };
    }
    case "procedures":
      return { id: uniqueId(idsOf(definition, "procedures"), "new-procedure"), label: "" };
    case "tools":
      return { id: uniqueId(idsOf(definition, "tools"), "new-tool"), type: "read" };
    case "guides":
      return { id: uniqueId(idsOf(definition, "guides"), "new-guide"), title: "", body: "" };
  }
}

// ── 참조 ──

/** 다른 항목이 ID 로 가리키는 대상 종류. 간선은 ID 가 없어 가리켜지지 않는다. */
export type ReferenceKind = "class" | "instance" | "procedure" | "tool" | "guide" | "relation";

type Rename = (value: unknown) => unknown;

function renameAt(item: Loose, path: string[], rename: Rename): Loose {
  const [key, ...rest] = path;
  if (!(key in item)) return item;
  if (rest.length === 0) {
    const next = rename(item[key]);
    return next === item[key] ? item : { ...item, [key]: next };
  }
  const child = item[key];
  if (!isRecord(child)) return item;
  const next = renameAt(child, rest, rename);
  return next === child ? item : { ...item, [key]: next };
}

function renameList(rename: Rename): Rename {
  return (value) => {
    if (!Array.isArray(value)) return value;
    let changed = false;
    const next = value.map((entry) => {
      const renamed = rename(entry);
      if (renamed !== entry) changed = true;
      return renamed;
    });
    return changed ? next : value;
  };
}

function mapItems(
  definition: Definition,
  collection: Collection,
  update: (item: Loose) => Loose,
): Definition {
  const items = collectionItems(definition, collection);
  let changed = false;
  const next = items.map((item) => {
    if (!isRecord(item)) return item;
    const updated = update(item);
    if (updated !== item) changed = true;
    return updated;
  });
  return changed ? withCollection(definition, collection, next) : definition;
}

function renameNeedsApi(rename: Rename): Rename {
  const renameStep: Rename = (step) => (isRecord(step) ? renameAt(step, ["api"], rename) : step);
  return (needs) => {
    if (!isRecord(needs)) return needs;
    let changed = false;
    const next: Loose = {};
    for (const [name, need] of Object.entries(needs)) {
      const updated = isRecord(need) ? renameAt(need, ["acquire"], renameList(renameStep)) : need;
      if (updated !== need) changed = true;
      next[name] = updated;
    }
    return changed ? next : needs;
  };
}

/** 대상 종류마다 그 ID 를 가리키는 필드를 고친다(CLE-SOP-BOOK-UI 「ID 필드 드롭다운」 표와 같은 필드). */
function rewrite(definition: Definition, kind: ReferenceKind, rename: Rename): Definition {
  const list = renameList(rename);
  const edgeEnds = (item: Loose) => renameAt(renameAt(item, ["from"], rename), ["to"], rename);
  let next = definition;
  switch (kind) {
    case "class":
      next = mapItems(next, "classes", (item) => renameAt(item, ["parent"], rename));
      next = mapItems(next, "instances", (item) => renameAt(item, ["classId"], rename));
      next = mapItems(next, "tools", (item) => renameAt(item, ["owner", "class"], rename));
      return mapItems(next, "edges", edgeEnds);
    case "instance":
      return mapItems(next, "edges", edgeEnds);
    case "procedure":
      next = mapItems(next, "procedures", (item) =>
        renameAt(
          renameAt(renameAt(item, ["extends"], rename), ["next"], list),
          ["failure", "onBusiness"],
          rename,
        ),
      );
      return mapItems(next, "edges", edgeEnds);
    case "tool":
      next = mapItems(next, "classes", (item) => renameAt(item, ["verifyTool"], rename));
      next = mapItems(next, "procedures", (item) => {
        let updated = renameAt(item, ["action", "toolId"], rename);
        updated = renameAt(updated, ["action", "outcomeCheck", "toolId"], rename);
        updated = renameAt(updated, ["guides", "search", "toolId"], rename);
        return renameAt(updated, ["needs"], renameNeedsApi(rename));
      });
      return mapItems(next, "tools", (item) => renameAt(item, ["binding", "owner", "check"], rename));
    case "guide":
      next = mapItems(next, "instances", (item) => renameAt(item, ["guides"], list));
      return mapItems(next, "procedures", (item) => renameAt(item, ["guides", "inject"], list));
    case "relation":
      return mapItems(next, "edges", (item) => renameAt(item, ["name"], rename));
  }
}

/** `id` 를 가리키는 필드 수. 항목 자신의 ID 칸은 세지 않는다. */
export function countReferences(definition: Definition, kind: ReferenceKind, id: string): number {
  let count = 0;
  rewrite(definition, kind, (value) => {
    if (value === id) count += 1;
    return value;
  });
  return count;
}

/** `from` 을 가리키는 필드를 모두 `to` 로 바꾼 정의. 항목 자신의 ID 는 호출부가 바꾼다. */
export function renameReferences(
  definition: Definition,
  kind: ReferenceKind,
  from: string,
  to: string,
): Definition {
  return rewrite(definition, kind, (value) => (value === from ? to : value));
}
