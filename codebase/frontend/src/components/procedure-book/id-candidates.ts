import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { collectionItems } from "./definition-edit";
import { extendsChain, isRecord } from "./definition-model";
import type { CandidateRule } from "./reference-fields";

/**
 * 다른 항목의 ID 를 고르는 필드의 드롭다운 후보(CLE-SOP-BOOK-UI 「ID 필드 드롭다운」).
 *
 * 후보는 지금 편집 중인 정의에서 뽑는다. 저장하지 않은 새 항목도 바로 고를 수 있다.
 * 계약의 `returns` 를 적지 않았으면 기본값 `data` 로 본다(CLE-SOP-BOOK-SCHEMA 「도구 계약」).
 */

type Definition = ProcedureBookDefinition;

export interface IdOption {
  value: string;
  /** 드롭다운에 보일 글. 표시 이름이 있으면 `ID · 이름` 이다. */
  label: string;
}

/** 조회 단계 · action · 결과 확인의 `params` 값으로 쓸 수 있는 고객 ID 값 식. */
export const PRINCIPAL_USER_ID = "$principal.userId";

function option(id: string, name?: unknown): IdOption {
  return { value: id, label: typeof name === "string" && name ? `${id} · ${name}` : id };
}

function options(
  definition: Definition,
  collection: Parameters<typeof collectionItems>[1],
  nameKey?: string,
  keep: (item: Record<string, unknown>) => boolean = () => true,
): IdOption[] {
  const idKey = collection === "relations" ? "name" : "id";
  return collectionItems(definition, collection)
    .filter((item) => typeof item[idKey] === "string" && keep(item))
    .map((item) => option(item[idKey] as string, nameKey ? item[nameKey] : undefined));
}

const returnsOf = (tool: Record<string, unknown>) => tool.returns ?? "data";

export function classOptions(definition: Definition): IdOption[] {
  return options(definition, "classes", "label");
}

/** 클래스 `identifier` · `owner` 와 계약 `owner.via` 후보. 그 클래스의 `properties` 다. */
export function classPropertyOptions(definition: Definition, classId: string | undefined): IdOption[] {
  if (!classId) return [];
  const found = collectionItems(definition, "classes").find((item) => item.id === classId);
  const properties = found && Array.isArray(found.properties) ? found.properties : [];
  return properties.filter((name): name is string => typeof name === "string").map((name) => option(name));
}

/** 클래스 `verifyTool` · 조회 단계 `api` · `outcomeCheck.toolId` 후보. `returns: data` 인 `read` 계약이다. */
export function readDataToolOptions(definition: Definition): IdOption[] {
  return options(definition, "tools", undefined, (tool) => tool.type === "read" && returnsOf(tool) === "data");
}

/** `action.toolId` 후보. `returns: data` 인 계약이다. */
export function actionToolOptions(definition: Definition): IdOption[] {
  return options(definition, "tools", undefined, (tool) => returnsOf(tool) === "data");
}

/** 절차 `guides.search.toolId` 후보. `returns: guides` 인 계약이다. */
export function guideToolOptions(definition: Definition): IdOption[] {
  return options(definition, "tools", undefined, (tool) => returnsOf(tool) === "guides");
}

/**
 * 소유자 확인(`binding-owner.tsx` 의 `OwnerCheck`)과 그 후보가 계약에서 읽는 키. 편집 폼은 계약을 이 키만 남겨
 * 넘기므로(`editor-candidates.ts` 의 `useToolCandidates`) 두 쪽이 다른 키를 읽게 되면 여기에 더한다.
 */
export const OWNER_CHECK_KEYS = ["id", "type", "returns", "input"] as const;

/**
 * 바인딩 `owner.check` 후보. `returns: data` 인 `read` 계약 가운데 자기 자신을 뺀 것이다. 그 계약의 바인딩
 * 조건(`owner.path` 가 있고 다시 사전 조회하지 않는다)은 승인 검증이 본다.
 */
export function ownerCheckToolOptions(definition: Definition, selfId: string): IdOption[] {
  return readDataToolOptions(definition).filter((option) => option.value !== selfId);
}

/** 개념(인스턴스) 전체. 시나리오의 기대와 카드 응답이 고른다. */
export function instanceOptions(definition: Definition): IdOption[] {
  return options(definition, "instances", "label");
}

export function guideOptions(definition: Definition): IdOption[] {
  return options(definition, "guides", "title");
}

export function relationOptions(definition: Definition): IdOption[] {
  return options(definition, "relations");
}

/** 간선 `from` · `to` 후보. 클래스 · 인스턴스 · 절차이고 같은 ID 는 처음 것만 둔다. */
export function edgeNodeOptions(definition: Definition): IdOption[] {
  const seen = new Set<string>();
  return [
    ...options(definition, "classes", "label"),
    ...options(definition, "instances", "label"),
    ...options(definition, "procedures", "label"),
  ].filter((item) => {
    if (seen.has(item.value)) return false;
    seen.add(item.value);
    return true;
  });
}

/** 모든 절차. 편집 폼은 카드마다 자기 자신을 빼서 쓴다(`otherProcedureOptions`). */
export function procedureOptions(definition: Definition): IdOption[] {
  return options(definition, "procedures", "label");
}

/** 절차 `extends` · `next` · `failure.onBusiness` 후보. 자신을 뺀 절차다. */
export function otherProcedureOptions(definition: Definition, selfId: string): IdOption[] {
  return procedureOptions(definition).filter((option) => option.value !== selfId);
}

/**
 * 참조 선언 테이블(`reference-fields.ts`)의 후보 규칙 이름별 구현. `selfId` 는 그 필드를 가진 항목의 ID 이고
 * 자기 자신을 빼는 규칙만 쓴다.
 */
export const CANDIDATE_RULES: Record<CandidateRule, (definition: Definition, selfId: string) => IdOption[]> = {
  classes: classOptions,
  relations: relationOptions,
  edgeNodes: edgeNodeOptions,
  otherProcedures: otherProcedureOptions,
  readDataTools: readDataToolOptions,
  actionTools: actionToolOptions,
  guideTools: guideToolOptions,
  ownerCheckTools: ownerCheckToolOptions,
  guides: guideOptions,
};

/** `params` 키 후보. 그 계약의 입력 필드다. */
export function toolInputOptions(definition: Definition, toolId: string | undefined): IdOption[] {
  if (!toolId) return [];
  const tool = collectionItems(definition, "tools").find((item) => item.id === toolId);
  return tool && isRecord(tool.input) ? Object.keys(tool.input).map((name) => option(name)) : [];
}

/**
 * 그 절차의 필요한 값 이름. `extends` 로 물려받은 것까지 포함한다(승인 때 컴파일이 상속을 푼다).
 * `idempotencyKey` 후보이고 `params` 값 후보의 앞부분이다.
 */
export function needNameOptions(definition: Definition, procedureId: string): IdOption[] {
  const procedures = collectionItems(definition, "procedures").filter(
    (item): item is Record<string, unknown> & { id: string; extends?: string } => typeof item.id === "string",
  );
  const byId = new Map(procedures.map((item) => [item.id, item]));
  const names: string[] = [];
  for (const id of extendsChain(
    procedures.map((item) => ({
      id: item.id,
      extends: typeof item.extends === "string" ? item.extends : undefined,
    })),
    procedureId,
  )) {
    const needs = byId.get(id)?.needs;
    if (!isRecord(needs)) continue;
    for (const name of Object.keys(needs)) if (!names.includes(name)) names.push(name);
  }
  return names.map((name) => option(name));
}

/** `params` 값 후보. 그 절차의 필요한 값 이름(`needNameOptions`) 뒤에 `$principal.userId` 를 붙인다. */
export function withPrincipalUserId(needNames: readonly IdOption[]): IdOption[] {
  return [...needNames, option(PRINCIPAL_USER_ID)];
}
