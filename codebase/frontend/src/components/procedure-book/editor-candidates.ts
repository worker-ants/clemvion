"use client";

import { useDeferredValue, useMemo } from "react";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { collectionItems } from "./definition-edit";
import {
  actionToolOptions,
  classOptions,
  classPropertyOptions,
  edgeNodeOptions,
  guideOptions,
  guideToolOptions,
  needNameOptions,
  OWNER_CHECK_KEYS,
  procedureOptions,
  readDataToolOptions,
  relationOptions,
  toolInputOptions,
  type IdOption,
} from "./id-candidates";

/**
 * 편집 폼 카드에 넘길 드롭다운 후보 묶음(CLE-SOP-BOOK-UI 「ID 필드 드롭다운」).
 *
 * 후보는 지금 정의에서 뽑으므로 입력할 때마다 다시 계산한다. 내용이 같으면 이전과 같은 객체를 돌려준다.
 * 그래서 `React.memo` 로 감싼 카드는 후보가 실제로 바뀔 때만 다시 그린다. 안내 문서 본문을 고쳐도 절차
 * 카드는 그대로이고, 절차 표시 이름을 고치면 그 이름이 후보로 보이는 칸만 다시 그린다. 이름이 보이는 후보는
 * 입력보다 한발 늦게 바꾼다(`useNamedOptions`).
 *
 * 그래프 탭의 옆 패널처럼 같은 폼을 다른 화면에 둘 때도 이 훅으로 후보를 만든다.
 */

type Definition = ProcedureBookDefinition;

/**
 * 내용(JSON 으로 본 구조)이 같으면 이전 값을 그대로 돌려준다.
 *
 * 후보는 서버가 JSON 으로 준 정의에서 뽑은 값(문자열 · 배열 · 일반 객체, 도구 후보의 `input` 스키마 포함)이라
 * JSON 으로 비교해도 빠지는 값이 없다. 함수 · `undefined` · `Date` 를 담은 값은 넘기지 않는다.
 */
function useSameIfEqual<T>(value: T): T {
  const key = JSON.stringify(value);
  return useMemo(() => JSON.parse(key) as T, [key]);
}

/** ID 와 순서가 같은지 본다. 같으면 두 목록은 보이는 글(`label`)만 다를 수 있다. */
function sameOptionIds(a: IdOption[], b: IdOption[]): boolean {
  return a.length === b.length && a.every((option, index) => option.value === b[index].value);
}

/**
 * 표시 이름이 함께 보이는 후보(절차 · 클래스 · 인스턴스 · 안내 문서). 이름만 바뀌었으면 입력을 먼저 화면에
 * 반영하고 후보는 뒤이은 렌더에서 바꾼다.
 *
 * 이름 한 글자가 바뀌면 그 이름을 후보로 보여 주는 카드를 모두 다시 그려야 한다. 입력과 같은 렌더에서 그리면
 * 노드가 200개일 때 글자가 보이기까지 45ms 쯤 걸린다. ID 나 순서가 바뀌면 미루지 않는다. 바꾼 ID 가 후보에 아직
 * 없으면 그 ID 를 고른 칸에 「목록에 없음」 오류가 잠깐 보인다.
 */
function useNamedOptions(options: IdOption[]): IdOption[] {
  const current = useSameIfEqual(options);
  const deferred = useDeferredValue(current);
  return sameOptionIds(deferred, current) ? deferred : current;
}

/** 아무 후보도 없을 때 넘길 빈 목록. 렌더마다 새 배열을 만들지 않으려고 하나를 같이 쓴다. */
export const NO_OPTIONS: IdOption[] = [];

/** ID 로 찾는 후보 표에서 `key` 의 값. ID 가 `constructor` 같은 이름이어도 객체 원형의 값을 읽지 않는다. */
export function candidatesOf<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** 컬렉션 항목 ID 마다 값을 하나 둔다. 같은 ID 가 둘이면 처음 것을 쓴다(`find` 와 같다). */
function byItemId<T>(
  definition: Definition,
  collection: "classes" | "procedures" | "tools",
  read: (item: Record<string, unknown>, id: string) => T,
): Record<string, T> {
  const result: Record<string, T> = {};
  for (const item of collectionItems(definition, collection)) {
    if (typeof item.id === "string" && !Object.hasOwn(result, item.id)) result[item.id] = read(item, item.id);
  }
  return result;
}

/** action · 결과 확인 · 조회 단계가 계약을 고를 때 쓰는 후보. */
export interface ToolCallCandidates {
  actionTools: IdOption[];
  readDataTools: IdOption[];
  /** 계약 ID → `type`(문자열이 아니면 `null`). `action.toolId` 를 고르면 `action.type` 을 이 값으로 채운다. */
  toolTypes: Record<string, string | null>;
  /** 계약 ID → 입력 필드(`params` 키 후보). */
  toolInputs: Record<string, IdOption[]>;
}

export interface ProcedureCandidates {
  /** 모든 절차. 카드마다 자기 자신을 빼고 `extends` · `next` · `failure.onBusiness` 후보로 쓴다. */
  procedures: IdOption[];
  guides: IdOption[];
  guideTools: IdOption[];
  toolCalls: ToolCallCandidates;
  /** 절차 ID → 그 절차의 필요한 값 이름(`extends` 로 물려받은 것 포함). */
  needNames: Record<string, IdOption[]>;
}

export function useProcedureCandidates(definition: Definition): ProcedureCandidates {
  const procedures = useNamedOptions(procedureOptions(definition));
  const guides = useNamedOptions(guideOptions(definition));
  const guideTools = useSameIfEqual(guideToolOptions(definition));
  const toolCalls = useSameIfEqual<ToolCallCandidates>({
    actionTools: actionToolOptions(definition),
    readDataTools: readDataToolOptions(definition),
    toolTypes: byItemId(definition, "tools", (tool) => (typeof tool.type === "string" ? tool.type : null)),
    toolInputs: byItemId(definition, "tools", (_, id) => toolInputOptions(definition, id)),
  });
  const needNames = useSameIfEqual(byItemId(definition, "procedures", (_, id) => needNameOptions(definition, id)));
  return useMemo(
    () => ({ procedures, guides, guideTools, toolCalls, needNames }),
    [procedures, guides, guideTools, toolCalls, needNames],
  );
}

export interface ClassCandidates {
  classes: IdOption[];
  /** 클래스 ID → 그 클래스의 `properties`(`identifier` · `owner` 후보). */
  classProperties: Record<string, IdOption[]>;
  readDataTools: IdOption[];
}

export interface InstanceCandidates {
  classes: IdOption[];
  guides: IdOption[];
}

export interface EdgeCandidates {
  edgeNodes: IdOption[];
  relations: IdOption[];
}

function classPropertiesOf(definition: Definition): Record<string, IdOption[]> {
  return byItemId(definition, "classes", (_, id) => classPropertyOptions(definition, id));
}

/** 개념 체계 탭의 섹션별 후보. 섹션마다 따로 두어 한 섹션의 후보가 바뀌어도 다른 섹션 카드는 그대로다. */
export function useOntologyCandidates(definition: Definition) {
  const classes = useNamedOptions(classOptions(definition));
  const classProperties = useSameIfEqual(classPropertiesOf(definition));
  const readDataTools = useSameIfEqual(readDataToolOptions(definition));
  const guides = useNamedOptions(guideOptions(definition));
  const edgeNodes = useNamedOptions(edgeNodeOptions(definition));
  const relations = useSameIfEqual(relationOptions(definition));
  const classCandidates = useMemo<ClassCandidates>(
    () => ({ classes, classProperties, readDataTools }),
    [classes, classProperties, readDataTools],
  );
  const instanceCandidates = useMemo<InstanceCandidates>(() => ({ classes, guides }), [classes, guides]);
  const edgeCandidates = useMemo<EdgeCandidates>(() => ({ edgeNodes, relations }), [edgeNodes, relations]);
  return { classes: classCandidates, instances: instanceCandidates, edges: edgeCandidates };
}

export interface ToolCandidates {
  classes: IdOption[];
  classProperties: Record<string, IdOption[]>;
  /**
   * 바인딩 편집기의 소유자 확인이 읽는 계약 목록. 사전 조회 계약 후보와 그 입력만 보므로 `id` · `type` ·
   * `returns` · `input` 만 남긴다. 다른 계약의 설명을 고쳐도 계약 카드를 다시 그리지 않는다.
   */
  tools: Record<string, unknown>[];
}

export function useToolCandidates(definition: Definition): ToolCandidates {
  const classes = useNamedOptions(classOptions(definition));
  const classProperties = useSameIfEqual(classPropertiesOf(definition));
  const tools = useSameIfEqual(
    collectionItems(definition, "tools").map((tool) =>
      Object.fromEntries(OWNER_CHECK_KEYS.filter((key) => key in tool).map((key) => [key, tool[key]])),
    ),
  );
  return useMemo(() => ({ classes, classProperties, tools }), [classes, classProperties, tools]);
}
