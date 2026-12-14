import type { Collection, ReferenceKind } from "./definition-edit";

/**
 * 다른 항목의 ID 를 가리키는 필드의 선언 테이블(CLE-SOP-BOOK-UI 「ID 필드 드롭다운」 표).
 *
 * 한 줄이 필드 하나다. `targets` 는 그 필드가 가리키는 대상 종류이고 이름 바꾸기 · 참조 세기
 * (`definition-edit.ts`)가 읽는다. `candidates` 는 드롭다운 후보 규칙 이름이고 `id-candidates.ts` 의
 * `CANDIDATE_RULES` 가 구현한다. 두 쪽이 같은 테이블을 보므로 필드를 더할 때 한 줄만 고친다.
 * `reference-fields.test.ts` 가 후보 규칙이 내놓는 항목 종류와 `targets` 를 맞춰 본다.
 *
 * `path` 의 `WILDCARD`(`*`)는 객체의 모든 값, `EACH`(`[]`)는 배열의 모든 원소다.
 */

/** 드롭다운 후보 규칙 이름. 구현은 `id-candidates.ts` 의 `CANDIDATE_RULES` 다. */
export type CandidateRule =
  | "classes"
  | "relations"
  | "edgeNodes"
  | "otherProcedures"
  | "readDataTools"
  | "actionTools"
  | "guideTools"
  | "ownerCheckTools"
  | "guides";

/** 경로 세그먼트: 배열의 각 원소. */
export const EACH = "[]";
/** 경로 세그먼트: 객체의 각 값(키는 무엇이든). */
export const WILDCARD = "*";

export interface ReferenceField {
  collection: Collection;
  path: readonly string[];
  targets: readonly ReferenceKind[];
  candidates: CandidateRule;
}

const EDGE_NODE: readonly ReferenceKind[] = ["class", "instance", "procedure"];

export const REFERENCE_FIELDS: readonly ReferenceField[] = [
  { collection: "classes", path: ["parent"], targets: ["class"], candidates: "classes" },
  { collection: "classes", path: ["verifyTool"], targets: ["tool"], candidates: "readDataTools" },
  { collection: "instances", path: ["classId"], targets: ["class"], candidates: "classes" },
  { collection: "instances", path: ["guides", EACH], targets: ["guide"], candidates: "guides" },
  { collection: "edges", path: ["from"], targets: EDGE_NODE, candidates: "edgeNodes" },
  { collection: "edges", path: ["to"], targets: EDGE_NODE, candidates: "edgeNodes" },
  { collection: "edges", path: ["name"], targets: ["relation"], candidates: "relations" },
  { collection: "procedures", path: ["extends"], targets: ["procedure"], candidates: "otherProcedures" },
  { collection: "procedures", path: ["next", EACH], targets: ["procedure"], candidates: "otherProcedures" },
  {
    collection: "procedures",
    path: ["failure", "onBusiness"],
    targets: ["procedure"],
    candidates: "otherProcedures",
  },
  { collection: "procedures", path: ["action", "toolId"], targets: ["tool"], candidates: "actionTools" },
  {
    collection: "procedures",
    path: ["action", "outcomeCheck", "toolId"],
    targets: ["tool"],
    candidates: "readDataTools",
  },
  {
    collection: "procedures",
    path: ["needs", WILDCARD, "acquire", EACH, "api"],
    targets: ["tool"],
    candidates: "readDataTools",
  },
  {
    collection: "procedures",
    path: ["guides", "search", "toolId"],
    targets: ["tool"],
    candidates: "guideTools",
  },
  { collection: "procedures", path: ["guides", "inject", EACH], targets: ["guide"], candidates: "guides" },
  { collection: "tools", path: ["owner", "class"], targets: ["class"], candidates: "classes" },
  {
    collection: "tools",
    path: ["binding", "owner", "check"],
    targets: ["tool"],
    candidates: "ownerCheckTools",
  },
];
