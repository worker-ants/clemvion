/**
 * 절차집이 코드값에 붙인 이름(`labels`)을 찾는다. 상태 · 조건식 · 도구 입력에는 값을 두고 LLM 입력과 고객 화면을
 * 만들 때만 이름으로 바꾼다. 이름이 없는 값은 값을 그대로 돌려준다.
 * 근거: NERV `CLE-SOP-TURN-VALID-ACCESS` 「값 이름」, `CLE-SOP-BOOK-SCHEMA` 「값 이름」, `CLE-SOP-TURN-HITL-CARD` 「카드 응답」.
 */
import type { ProcedureBookNeed, ProcedureBookTool } from '../book';
import type { SopCase, SopPendingActionParam } from './sop-runner.types';
import type { SopTurnRuntime } from './sop-turn-runtime';
import { llmCaseValue } from './sop-values';

/** 이름을 붙일 수 있는 값 규격. 필요 값의 `type` 과 계약 출력 필드가 이 모양이다. */
export interface SopNamedValueType {
  kind: string;
  values?: string[];
  labels?: Record<string, string>;
}

/**
 * 이름을 쓰는 값 종류. 다른 종류에 적은 이름은 쓰지 않는다.
 * `string` 이름은 값으로 되돌리지 않으므로 승인 검증(`enumValueOf`)은 보지 않는다.
 */
const NAMED_KINDS: ReadonlySet<string> = new Set(['enum', 'string']);

/** 값의 이름. 이름이 없으면 값 그대로다. */
export function nameOfValue(
  type: SopNamedValueType | undefined,
  value: unknown,
): unknown {
  if (typeof value !== 'string' || !type?.labels) return value;
  if (!NAMED_KINDS.has(type.kind)) return value;
  return Object.hasOwn(type.labels, value) ? type.labels[value] : value;
}

/**
 * 선택형(`enum`) 값이나 그 이름을 값으로 바꾼다. 어느 쪽도 아니면 undefined 다. 값과 이름이 겹치면 값으로 읽는다.
 */
export function enumValueOf(
  type: SopNamedValueType,
  given: unknown,
): string | undefined {
  if (typeof given !== 'string') return undefined;
  const values = type.values ?? [];
  if (values.includes(given)) return given;
  return values.find((value) => nameOfValue(type, value) === given);
}

/** 되물을 때 함께 보여 줄 선택지 이름. 이름이 하나도 없는 값이면 undefined 다. */
export function choiceNames(type: SopNamedValueType): unknown[] | undefined {
  const values = type.values ?? [];
  if (type.kind !== 'enum') return undefined;
  if (values.every((value) => nameOfValue(type, value) === value)) {
    return undefined;
  }
  return values.map((value) => nameOfValue(type, value));
}

/**
 * 도구 응답의 `path` 자리 값을 계약 출력 필드의 이름으로 바꾼다. 응답 전체나 목록이면 그 안의 필드마다 바꾼다.
 */
export function namedToolValue(
  tool: ProcedureBookTool | undefined,
  path: string,
  value: unknown,
): unknown {
  if (tool === undefined) return value;
  const head = /^[^.[]+/.exec(path)?.[0];
  if (head === undefined) {
    return mapFields(value, (key, field) => namedToolValue(tool, key, field));
  }
  if (head !== 'rows' || tool.rows === undefined) {
    return nameOfValue(tool.output[head], value);
  }
  const rowField = /^rows\[\d+\]\.([^.[\]]+)$/.exec(path)?.[1];
  if (rowField !== undefined) return nameOfValue(tool.rows[rowField], value);
  return Array.isArray(value)
    ? value.map((row: unknown) => namedRow(tool, row))
    : namedRow(tool, value);
}

/** 목록 한 행의 필드를 이름으로 바꾼다. */
export function namedRow(
  tool: ProcedureBookTool | undefined,
  row: unknown,
): unknown {
  const fields = tool?.rows;
  if (fields === undefined) return row;
  return mapFields(row, (key, value) =>
    nameOfValue(ownField(fields, key), value),
  );
}

/** 절차집이 적은 필요 값. 지금 절차에 없으면 절차집 순서로 그 값이 있는 첫 절차에서 찾는다. */
export function findNeed(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
): ProcedureBookNeed | undefined {
  const current = rt.procedure(item.procedureId);
  for (const procedure of current
    ? [current, ...rt.book.procedures]
    : rt.book.procedures) {
    const need = ownField(procedure.needs, name);
    if (need) return need;
  }
  return undefined;
}

/**
 * 요청 건 값 `name` 의 이름. 필요 값의 이름을 쓰고, 필요 값이 아니면 그 값을 저장한 출력 매핑의 계약 출력 필드에서
 * 찾는다. `value` 는 요청 건에서 이미 지운 값(확인하지 못한 값 등)일 수 있어 따로 받는다.
 */
export function namedValue(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  value: unknown,
): unknown {
  const need = findNeed(rt, item, name);
  if (need) return nameOfValue(need.type, value);
  const mapping = outputMappingOf(rt, item, name);
  return mapping ? namedToolValue(mapping.tool, mapping.path, value) : value;
}

/** 요청 건의 값 `name` 을 LLM 입력에 싣는 꼴로 바꾼다. 싣지 않는 값이면 undefined 다({@link llmCaseValue}). */
export function namedCaseValue(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
): unknown {
  const value = item.values[name];
  const shown = llmCaseValue(value);
  // 고른 행은 고를 때 이미 이름으로 바꿨다.
  if (shown === undefined || value.internal === true) return shown;
  return namedValue(rt, item, name, shown);
}

/** 보류 action 값을 이름으로 바꾼다. 카드 · 카드 요약 · 의도 판정에 싣는 값을 만들 때 쓰고 실행에는 쓰지 않는다. */
export function namedActionParams(
  rt: SopTurnRuntime,
  item: SopCase,
  procedureId: string,
  params: Record<string, SopPendingActionParam>,
): Record<string, SopPendingActionParam> {
  const refs = rt.procedure(procedureId)?.action?.params ?? {};
  return Object.fromEntries(
    Object.entries(params).map(([field, param]) => {
      const ref = ownField(refs, field);
      return ref === undefined || param.internal === true
        ? [field, param]
        : [field, { ...param, value: namedValue(rt, item, ref, param.value) }];
    }),
  );
}

/** 그 값을 가장 나중에 저장한 action 의 출력 매핑. 결과 확인으로 성공한 action 이면 그 조회의 매핑이다. */
function outputMappingOf(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
): { tool: ProcedureBookTool | undefined; path: string } | undefined {
  const record = item.actions.findLast((entry) =>
    entry.outputNames.includes(name),
  );
  const procedure = rt.procedure(record?.procedureId ?? null);
  if (!record || !procedure?.action) return undefined;
  const check = record.confirmedByOutcomeCheck
    ? procedure.action.outcomeCheck
    : undefined;
  const path = ownField(check ? check.outputs : procedure.outputs, name);
  if (path === undefined) return undefined;
  return { tool: rt.tool((check ?? procedure.action).toolId), path };
}

function mapFields(
  value: unknown,
  change: (key: string, field: unknown) => unknown,
): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [key, change(key, field)]),
  );
}

function ownField<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}
