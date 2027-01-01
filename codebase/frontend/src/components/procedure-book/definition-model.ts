import {
  PROCEDURE_BOOK_CHECK_KINDS,
  type ProcedureBookCheckIssue,
  type ProcedureBookCheckKind,
  type ProcedureBookDefinition,
} from "@/lib/api/procedure-books";

/**
 * 절차집 정의를 화면에 읽기 전용으로 펼치는 데 쓰는 순수 함수 모음.
 *
 * 정의의 정본 스키마는 NERV `CLE-SOP-BOOK-SCHEMA` 와 백엔드
 * `modules/sop/book/procedure-book-definition.schema.ts` 다. 화면은 서버가 검증한 정의를 받지만
 * 옛 버전이나 덜 채운 초안도 그리므로 모양이 틀린 값은 버리고 빈 목록으로 읽는다.
 */

export type DefinitionTab = "procedures" | "ontology" | "tools" | "guides";

/** 승인 검증 항목의 대상 종류가 놓이는 탭. CLE-SOP-BOOK-UI 「상세」의 탭 구성을 따른다. */
export function tabForKind(kind: ProcedureBookCheckKind): DefinitionTab {
  switch (kind) {
    case "procedure":
      return "procedures";
    case "tool":
      return "tools";
    case "guide":
      return "guides";
    default:
      return "ontology";
  }
}

/** 정의 항목 하나의 DOM id. 대상 ID 에 공백 · 기호가 있어도 되도록 인코딩한다. */
export function definitionAnchorId(kind: ProcedureBookCheckKind, target: string): string {
  return `procedure-book-${kind}-${encodeURIComponent(target)}`;
}

export type IssueIndex = Map<string, ProcedureBookCheckIssue[]>;

/** 순환 대상(`a → b → a`)에서 ID 를 잇는 글자. 서버 승인 검증의 `cycleLabel` 과 같다. */
const CYCLE_SEPARATOR = " → ";

/**
 * 검증 항목의 `target` 에 든 ID 들. 순환 대상은 여럿이고 나머지는 하나다. 서버가 뒤를 잘랐으면(`targetTruncated`)
 * 온전하지 않은 마지막 ID 를 뺀다. 잘린 ID 가 다른 항목의 ID 와 같을 수 있다.
 */
export function issueTargetIds(
  issue: Pick<ProcedureBookCheckIssue, "target" | "targetTruncated">,
): string[] {
  const ids = issue.target.split(CYCLE_SEPARATOR);
  return issue.targetTruncated ? ids.slice(0, -1) : ids;
}

/** 대상별 검증 항목 색인. 키는 `definitionAnchorId` 다. 잘린 대상은 온전한 ID 가 아니라서 넣지 않는다. */
export function indexIssues(issues: ProcedureBookCheckIssue[] | undefined): IssueIndex {
  const index: IssueIndex = new Map();
  for (const issue of issues ?? []) {
    if (issue.targetTruncated) continue;
    const key = definitionAnchorId(issue.kind, issue.target);
    index.set(key, [...(index.get(key) ?? []), issue]);
  }
  return index;
}

/** 간선 대상 ID. 서버 승인 검증의 `edgeTarget` 과 같은 `<from>-<name>-><to>` 다. */
export function edgeTargetId(edge: { from: string; name: string; to: string }): string {
  return `${edge.from}-${edge.name}->${edge.to}`;
}

/**
 * 대상 안 필드 경로(`action.outcomeCheck.toolId`)의 후보. 화면이 그 깊이까지 그리지 않을 수 있어
 * 뒤에서 한 조각씩 줄인 경로를 긴 것부터 낸다.
 */
export function fieldPathCandidates(path: string | undefined): string[] {
  if (!path) return [];
  const out: string[] = [];
  let current = path;
  while (current) {
    out.push(current);
    const cut = Math.max(current.lastIndexOf("."), current.lastIndexOf("["));
    if (cut <= 0) break;
    current = current.slice(0, cut);
  }
  return out;
}

/** 승인 검증 항목에서 편집 위치를 찾는 데 쓰는 값 */
export type IssueLocation = Pick<
  ProcedureBookCheckIssue,
  "kind" | "target" | "targetTruncated" | "path" | "pathTruncated"
>;

/**
 * 승인 검증 항목이 가리키는 화면 요소. 대상(`kind` · `target`)을 찾고 `path` 가 있으면 그 안에서
 * 가장 길게 맞는 `data-field-path` 요소를 고른다. 순환 대상(`a → b → a`)은 첫 절차로 찾는다.
 * 서버가 자른 `target` 의 마지막 ID 와 자른 `path` 로는 찾지 않는다.
 */
export function locateIssue(
  issue: IssueLocation,
  root: Document = document,
): HTMLElement | null {
  const targets = issue.targetTruncated ? [] : [issue.target];
  targets.push(...issueTargetIds(issue).slice(0, 1));
  let item: HTMLElement | null = null;
  for (const target of targets) {
    item = root.getElementById(definitionAnchorId(issue.kind, target));
    if (item) break;
  }
  if (!item) return null;
  const fields = Array.from(item.querySelectorAll<HTMLElement>("[data-field-path]"));
  for (const candidate of issue.pathTruncated ? [] : fieldPathCandidates(issue.path)) {
    const found = fields.find((el) => el.dataset.fieldPath === candidate);
    if (found) return found;
  }
  return item;
}

export interface IssueGroup {
  kind: ProcedureBookCheckKind;
  issues: ProcedureBookCheckIssue[];
}

function byKind(issues: ProcedureBookCheckIssue[]): IssueGroup[] {
  return PROCEDURE_BOOK_CHECK_KINDS.map((kind) => ({
    kind,
    issues: issues.filter((item) => item.kind === kind),
  })).filter((group) => group.issues.length > 0);
}

/** 「오류」와 「경고」로 나누고 그 안에서 대상 종류로 묶는다(CLE-SOP-BOOK-UI 「승인 검증 탭」). */
export function groupIssues(issues: ProcedureBookCheckIssue[]): {
  errors: IssueGroup[];
  warnings: IssueGroup[];
} {
  return {
    errors: byKind(issues.filter((item) => item.severity === "error")),
    warnings: byKind(issues.filter((item) => item.severity === "warning")),
  };
}

/** 안내 문서 하나가 임베딩할 글의 상한. 서버 승인 검증 `guide-embedding-too-long` 과 같다. */
export const GUIDE_EMBEDDING_MAX_CHARS = 3000;

/** 임베딩할 글(제목 · 빈 줄 · 본문)의 글자 수. 서버처럼 코드 포인트로 센다. */
export function guideEmbeddingLength(title: string, body: string): number {
  return [...`${title}\n\n${body}`].length;
}

/** 자기에서 시작해 `extends` 를 따라 올라간 절차 ID 목록. 순환이나 없는 부모를 만나면 멈춘다. */
export function extendsChain(
  procedures: { id: string; extends?: string }[],
  id: string,
): string[] {
  const byId = new Map(procedures.map((item) => [item.id, item]));
  const chain: string[] = [];
  let current = byId.get(id);
  while (current && !chain.includes(current.id)) {
    chain.push(current.id);
    current = current.extends ? byId.get(current.extends) : undefined;
  }
  return chain;
}

// ── 정의 읽기 ──

type Loose = Record<string, unknown>;

export interface DefClass extends Loose {
  id: string;
}
export interface DefInstance extends Loose {
  id: string;
}
export interface DefRelation extends Loose {
  name: string;
}
export interface DefEdge extends Loose {
  from: string;
  to: string;
  name: string;
}
export interface DefProcedure extends Loose {
  id: string;
  extends?: string;
}
export interface DefTool extends Loose {
  id: string;
}
export interface DefGuide extends Loose {
  id: string;
}

export interface ReadDefinition {
  classes: DefClass[];
  instances: DefInstance[];
  relations: DefRelation[];
  edges: DefEdge[];
  procedures: DefProcedure[];
  tools: DefTool[];
  guides: DefGuide[];
}

export function isRecord(value: unknown): value is Loose {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function itemsWith<T extends Loose>(value: unknown, keys: string[]): T[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is T =>
      isRecord(item) && keys.every((key) => typeof item[key] === "string"),
  );
}

export function readDefinition(definition: ProcedureBookDefinition): ReadDefinition {
  const ontology = isRecord(definition.ontology) ? definition.ontology : {};
  const procedures = itemsWith<DefProcedure>(definition.procedures, ["id"]).map((item) =>
    typeof item.extends === "string" ? item : { ...item, extends: undefined },
  );
  return {
    classes: itemsWith<DefClass>(ontology.classes, ["id"]),
    instances: itemsWith<DefInstance>(ontology.instances, ["id"]),
    relations: itemsWith<DefRelation>(ontology.relations, ["name"]),
    edges: itemsWith<DefEdge>(ontology.edges, ["from", "to", "name"]),
    procedures,
    tools: itemsWith<DefTool>(definition.tools, ["id"]),
    guides: itemsWith<DefGuide>(definition.guides, ["id"]),
  };
}
