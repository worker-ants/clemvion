import { describe, expect, it } from "vitest";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import {
  collectionItems,
  countReferences,
  renameReferences,
  type Collection,
  type ReferenceKind,
} from "../definition-edit";
import { CANDIDATE_RULES } from "../id-candidates";
import { EACH, REFERENCE_FIELDS, WILDCARD, type ReferenceField } from "../reference-fields";

/**
 * 참조 선언 테이블(`REFERENCE_FIELDS`)과 ID 드롭다운 후보 규칙(`CANDIDATE_RULES`)의 대조 테스트.
 * 테이블에 필드를 더하면서 후보 규칙을 잘못 고르거나 경로를 틀리게 적으면 여기서 실패한다.
 */

const KINDS: readonly ReferenceKind[] = ["class", "instance", "procedure", "tool", "guide", "relation"];

/** 종류마다 ID 가 겹치지 않는 정의. 계약은 후보 규칙마다 걸러지는 종류(read · create · guides)를 모두 둔다. */
const fixture = {
  formatVersion: 1,
  ontology: {
    classes: [{ id: "c-order", label: "주문", properties: ["orderNo"] }, { id: "c-member" }],
    instances: [{ id: "i-vip", classId: "c-order", label: "VIP" }],
    relations: [{ name: "r-has" }],
    edges: [],
  },
  procedures: [
    { id: "p-base", label: "기본" },
    { id: "p-refund", label: "환불" },
  ],
  tools: [
    { id: "t-read", type: "read" },
    { id: "t-create", type: "create" },
    { id: "t-guides", type: "read", returns: "guides" },
  ],
  guides: [{ id: "g-policy", title: "정책", body: "" }],
} as ProcedureBookDefinition;

const KIND_COLLECTION: Record<ReferenceKind, Collection> = {
  class: "classes",
  instance: "instances",
  procedure: "procedures",
  tool: "tools",
  guide: "guides",
  relation: "relations",
};

function kindOf(id: string): ReferenceKind {
  const found = KINDS.filter((kind) =>
    collectionItems(fixture, KIND_COLLECTION[kind]).some((item) => (item.id ?? item.name) === id),
  );
  expect(found, `ID ${id} 는 한 종류에만 있어야 한다`).toHaveLength(1);
  return found[0];
}

/** 테이블 경로대로 값을 넣은 항목. `WILDCARD` 는 객체의 값 하나, `EACH` 는 원소 하나로 만든다. */
function build(path: readonly string[], value: string): unknown {
  const [segment, ...rest] = path;
  if (segment === undefined) return value;
  if (segment === WILDCARD) return { key: build(rest, value) };
  if (segment === EACH) return [build(rest, value)];
  return { [segment]: build(rest, value) };
}

function definitionWith(field: ReferenceField, value: string): ProcedureBookDefinition {
  const item = build(field.path, value) as Record<string, unknown>;
  const ontology = ["classes", "instances", "relations", "edges"].includes(field.collection);
  return (
    ontology
      ? { formatVersion: 1, ontology: { [field.collection]: [item] } }
      : { formatVersion: 1, [field.collection]: [item] }
  ) as ProcedureBookDefinition;
}

function read(value: unknown, path: readonly string[]): unknown {
  const [segment, ...rest] = path;
  if (segment === undefined) return value;
  if (segment === WILDCARD) return read(Object.values(value as object)[0], rest);
  if (segment === EACH) return read((value as unknown[])[0], rest);
  return read((value as Record<string, unknown>)[segment], rest);
}

const label = (field: ReferenceField) => `${field.collection}.${field.path.join(".")}`;

describe("참조 선언 테이블과 ID 드롭다운 후보의 대조", () => {
  it.each(REFERENCE_FIELDS.map((field) => [label(field), field] as const))(
    "%s 의 후보 규칙은 테이블이 적은 대상 종류의 항목만 내놓아요",
    (_, field) => {
      const options = CANDIDATE_RULES[field.candidates](fixture, "p-base");
      expect(options.length).toBeGreaterThan(0);
      const kinds = new Set(options.map((option) => kindOf(option.value)));
      expect([...kinds].sort()).toEqual([...field.targets].sort());
    },
  );

  it.each(REFERENCE_FIELDS.map((field) => [label(field), field] as const))(
    "%s 에 적힌 ID 는 대상 종류로만 세고 함께 바꿔요",
    (_, field) => {
      const definition = definitionWith(field, "old-id");
      for (const kind of KINDS) {
        const expected = field.targets.includes(kind) ? 1 : 0;
        expect(countReferences(definition, kind, "old-id"), kind).toBe(expected);
      }
      const kind = field.targets[0];
      const renamed = renameReferences(definition, kind, "old-id", "new-id");
      const item = collectionItems(renamed, field.collection)[0];
      expect(read(item, field.path)).toBe("new-id");
    },
  );

  it("모든 대상 종류에 그 종류를 가리키는 필드가 하나 이상 있어요", () => {
    const covered = new Set(REFERENCE_FIELDS.flatMap((field) => field.targets));
    expect([...covered].sort()).toEqual([...KINDS].sort());
  });
});
