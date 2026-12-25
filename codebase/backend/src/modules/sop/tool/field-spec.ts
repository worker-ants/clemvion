import type { ProcedureBookBinding, ProcedureBookTool } from '../book';
import { readResponsePath } from './response-path';
import type { SopToolArg, SopValueSource } from './sop-tool.types';

/**
 * 계약 입력 · 출력 규격 검사와 출력 매핑 · 모의 응답. 정본은 NERV `CLE-SOP-TOOL-STEPS` 「입력 규격 검사」 ·
 * 「참조 필드의 출처」 · 「출력 매핑」 · 「행 매핑」 · 「출력 규격 검사」 · 「모의 응답」이다.
 *
 * 실행기는 값을 바꾸지 않는다. 공백 제거 · 대소문자 · 숫자 변환은 runner 가 한다.
 */

type FieldSpec = ProcedureBookTool['input'][string];
type OutputFieldSpec = ProcedureBookTool['output'][string];

/** 규격에 맞는 단일 값인가. 객체 · 배열은 어떤 종류에도 맞지 않는다. */
export function matchesKind(spec: FieldSpec, value: unknown): boolean {
  switch (spec.kind) {
    case 'string':
    case 'text':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'enum':
      return typeof value === 'string' && (spec.values ?? []).includes(value);
    default:
      return false;
  }
}

/** 입력 값이 없는가. 인자가 없거나 `null` 이거나 빈 문자열이다. */
function isAbsentInput(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

export type InputCheck =
  | { ok: true; input: Record<string, unknown> }
  | { ok: false; field: string; reason: 'missing' | 'kind' | 'source' };

/** 참조 필드 인자가 받는 출처. 정본은 `CLE-SOP-TURN-VALID` 「값 출처 태그」다. */
const REFERENCE_SOURCES: ReadonlySet<SopValueSource> = new Set([
  'user',
  'api',
  'previous-output',
]);

/**
 * 3단계의 1 ~ 3. 계약 입력에 없는 인자를 버리고 규격과 참조 필드 출처를 검사한다.
 * 통과하면 값이 있는 필드만 담은 입력을 돌려준다.
 *
 * @param referenceFields 절차집 개념 체계의 클래스 `identifier` 이름들
 */
export function checkToolInput(
  tool: ProcedureBookTool,
  args: Readonly<Record<string, SopToolArg>>,
  referenceFields: ReadonlySet<string>,
): InputCheck {
  const input: Record<string, unknown> = {};
  for (const [field, spec] of Object.entries(tool.input)) {
    const arg = Object.prototype.hasOwnProperty.call(args, field)
      ? args[field]
      : undefined;
    const value = arg?.value;
    if (isAbsentInput(value)) {
      if (spec.optional) continue;
      return { ok: false, field, reason: 'missing' };
    }
    if (!matchesKind(spec, value)) {
      return { ok: false, field, reason: 'kind' };
    }
    input[field] = value;
  }
  for (const field of Object.keys(input)) {
    if (!referenceFields.has(field)) continue;
    const source = args[field]?.source;
    if (source === undefined || !REFERENCE_SOURCES.has(source)) {
      return { ok: false, field, reason: 'source' };
    }
  }
  return { ok: true, input };
}

/** 개념 체계의 클래스 `identifier` 이름 모음. 이름이 같은 계약 입력이 참조 필드다. */
export function referenceFieldNames(
  ontology: { classes: ReadonlyArray<{ identifier?: string }> } | undefined,
): Set<string> {
  const names = new Set<string>();
  for (const cls of ontology?.classes ?? []) {
    if (cls.identifier) names.add(cls.identifier);
  }
  return names;
}

export type OutputMapping =
  | { ok: true; output: Record<string, unknown> }
  | { ok: false; field: string; reason: OutputMismatchReason };

export type OutputMismatchReason = 'missing' | 'kind' | 'rows_not_array';

/** 계약 출력 매핑 결과. `droppedRows` 는 `keepRow` 가 뺀 목록 행 수다. */
export type ToolOutputMapping =
  | { ok: true; output: Record<string, unknown>; droppedRows: number }
  | Extract<OutputMapping, { ok: false }>;

/** 출력 규격 필드마다 경로를 읽어 검사한 값을 담는다. 규격에 없는 매핑은 옮기지 않는다. */
function mapFields(
  specs: Readonly<Record<string, OutputFieldSpec>>,
  paths: Readonly<Record<string, string>> | undefined,
  root: unknown,
  fieldPrefix: string,
): OutputMapping {
  const out: Record<string, unknown> = {};
  for (const [field, spec] of Object.entries(specs)) {
    const path =
      paths && Object.prototype.hasOwnProperty.call(paths, field)
        ? paths[field]
        : undefined;
    const read =
      path === undefined
        ? ({ found: false } as const)
        : readResponsePath(root, path);
    if (!read.found) {
      if (spec.optional) continue;
      return { ok: false, field: fieldPrefix + field, reason: 'missing' };
    }
    if (!matchesKind(spec, read.value)) {
      return { ok: false, field: fieldPrefix + field, reason: 'kind' };
    }
    out[field] = read.value;
  }
  return { ok: true, output: out };
}

/**
 * 6단계의 3 ~ 5. 바인딩 `output` 과 `rows` 로 계약 출력을 만들고 규격으로 검사한다. 한 페이지만 본다.
 * 남긴 행 하나라도 맞지 않으면 호출 전체가 불일치다.
 *
 * @param keepRow 목록 행을 남길지 정한다. `owner.path` 대조(6단계 2)가 쓰고 빼는 행은 매핑하지 않는다.
 */
export function mapToolOutput(
  tool: ProcedureBookTool,
  binding: ProcedureBookBinding,
  body: unknown,
  keepRow?: (item: unknown) => boolean,
): ToolOutputMapping {
  const mapped = mapFields(tool.output, binding.output, body, '');
  if (!mapped.ok) return mapped;
  if (binding.rows === undefined) return { ...mapped, droppedRows: 0 };

  const rowsRead = readResponsePath(body, binding.rows.path);
  if (!rowsRead.found || !Array.isArray(rowsRead.value)) {
    return { ok: false, field: 'rows', reason: 'rows_not_array' };
  }
  const rowSpecs = tool.rows ?? {};
  const rows: Record<string, unknown>[] = [];
  let droppedRows = 0;
  for (const item of rowsRead.value as unknown[]) {
    // 행 빼기는 행 매핑보다 먼저다. 뺀 행은 규격을 보지 않는다(`CLE-SOP-TOOL-OWNER` 「목록의 소유권」).
    if (keepRow && !keepRow(item)) {
      droppedRows += 1;
      continue;
    }
    const row = mapFields(rowSpecs, binding.rows.fields, item, 'rows.');
    if (!row.ok) return row;
    rows.push(row.output);
  }
  return { ok: true, output: { ...mapped.output, rows }, droppedRows };
}

function mockValue(spec: OutputFieldSpec): unknown {
  switch (spec.kind) {
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'enum':
      return spec.values?.[0] ?? 'dry-run';
    default:
      return 'dry-run';
  }
}

/** 목록 계약인가. 계약에 행 규격이 있거나 바인딩에 행 매핑이 있다. */
export function isListContract(tool: ProcedureBookTool): boolean {
  return tool.rows !== undefined || tool.binding?.rows !== undefined;
}

/**
 * 모의 응답. 실행 층이 돌려준 미리보기를 쓰지 않고 계약 출력 규격으로 만든다. 선택 필드는 넣지 않고
 * `internal` 필드도 같은 규칙으로 만든다. 목록 계약의 `rows` 는 빈 배열이다.
 */
export function mockToolOutput(
  tool: ProcedureBookTool,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, spec] of Object.entries(tool.output)) {
    if (spec.optional) continue;
    out[field] = mockValue(spec);
  }
  if (isListContract(tool)) out.rows = [];
  return out;
}
