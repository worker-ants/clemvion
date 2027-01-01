import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import type {
  Cafe24NodeExtras,
  Cafe24OperationField,
  MakeshopNodeExtras,
} from "@/lib/node-definitions/types";
import { isRecord } from "./definition-model";

/**
 * 바인딩 편집기의 순수 로직(CLE-SOP-BOOK-UI 「바인딩 편집기」, 형식은 CLE-SOP-BOOK-SCHEMA 「바인딩」).
 *
 * operation 목록은 노드 정의 API 의 Cafe24 · MakeShop 부가 정보(`operationsByResource`)에서 읽는다.
 * 바인딩이 맞는지는 서버 승인 검증(「바인딩 검사」)이 판정하고, 여기서는 편집 칸을 채우는 데 필요한 것만 만든다.
 */

/** 고를 수 있는 서비스 유형. 연결로 부르는 서비스(백엔드 `SOP_CONNECTION_SERVICES`)와 `workflow` 다(백엔드 `sop-connections.spec.ts` 가 대조한다). */
export const BINDING_SERVICES = ["cafe24", "makeshop", "http", "email", "webhook", "mcp", "workflow"] as const;
export type BindingService = (typeof BINDING_SERVICES)[number];

/** 서비스마다 요청을 적는 칸의 종류. 서비스를 더하면 여기에 빠졌다는 타입 오류가 난다. */
export const REQUEST_FORMS: Record<BindingService, "operation" | "http" | "email" | "webhook" | "mcp" | "workflow"> = {
  cafe24: "operation",
  makeshop: "operation",
  http: "http",
  email: "email",
  webhook: "webhook",
  mcp: "mcp",
  workflow: "workflow",
};

/** 부르면 늘 밖으로 보내는 서비스. 상태를 바꾸는 계약에서만 고른다. */
const SENDING_SERVICES: ReadonlySet<BindingService> = new Set(["email", "webhook"]);

/** 서비스 유형 후보. 읽기 계약에는 보내기만 하는 서비스를 두지 않는다. 이미 적힌 서비스는 늘 남긴다. */
export function serviceChoices(toolType: unknown, current: BindingService | undefined): BindingService[] {
  return BINDING_SERVICES.filter((service) => toolType !== "read" || service === current || !SENDING_SERVICES.has(service));
}

export const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;

export const INPUT_PREFIX = "$input.";
export const PRINCIPAL_VALUE = "$principal.userId";

const SERVICE_LIMIT_CODES = new Set(["binding-owner-service", "binding-write-service"]);

export type OperationFieldType = Cafe24OperationField["type"];

export interface BindingOperationField {
  name: string;
  type: OperationFieldType;
  location: "path" | "query" | "body";
  required: boolean;
  description?: string;
  enum?: readonly string[];
}

export interface BindingOperation {
  id: string;
  label: string;
  description: string;
  resource: string;
  effect: "read" | "write";
  fields: readonly BindingOperationField[];
  requiredFields: readonly string[];
  /** 응답 필드 경로(Cafe24 만). 없으면 응답 경로를 확인할 목록이 없다. */
  responseFields?: readonly string[];
  /** 별도 승인이 필요한 권한 범위의 operation 이다(Cafe24 만). */
  restricted: boolean;
}

export interface OperationGroup {
  resource: string;
  operations: BindingOperation[];
}

type OperationExtras = Cafe24NodeExtras | MakeshopNodeExtras;

/** 부가 정보를 리소스 이름순으로 묶는다. 리소스 안의 순서는 부가 정보 그대로다. */
export function operationGroups(
  extras: OperationExtras | null,
  labelOf: (labelKey: string) => string,
): OperationGroup[] {
  if (!extras) return [];
  const byResource = extras.operationsByResource as Record<
    string,
    ReadonlyArray<Cafe24NodeExtras["operationsByResource"][string][number] | MakeshopNodeExtras["operationsByResource"][string][number]>
  >;
  return Object.keys(byResource)
    .sort()
    .map((resource) => ({
      resource,
      operations: (byResource[resource] ?? []).map((op) => ({
        id: op.id,
        label: labelOf(op.labelKey),
        description: op.description,
        resource,
        effect: op.effect,
        fields: op.fields,
        requiredFields: op.requiredFields,
        responseFields: "responseFields" in op ? op.responseFields : undefined,
        restricted: "restrictedApproval" in op && op.restrictedApproval !== undefined,
      })),
    }))
    .filter((group) => group.operations.length > 0);
}

/** 이름 · ID · 설명에 검색어가 든 operation 만 남긴다. 검색어가 비면 그대로 돌려준다. */
export function filterOperationGroups(groups: OperationGroup[], query: string): OperationGroup[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return groups;
  return groups
    .map((group) => ({
      ...group,
      operations: group.operations.filter((op) =>
        [op.label, op.id, op.description].some((text) => text.toLowerCase().includes(needle)),
      ),
    }))
    .filter((group) => group.operations.length > 0);
}

export function findOperation(groups: OperationGroup[], id: unknown): BindingOperation | undefined {
  if (typeof id !== "string" || !id) return undefined;
  for (const group of groups) {
    const found = group.operations.find((op) => op.id === id);
    if (found) return found;
  }
  return undefined;
}

// ── 입력 매핑 ──

export interface MappingRow {
  name: string;
  type?: OperationFieldType;
  description?: string;
  enum?: readonly string[];
  /** 필수 입력이다. 필드의 `required` 이거나 operation 의 `requiredFields` 에 있다. */
  required: boolean;
  /** 경로 입력(`location: path`)이다. 늘 매핑해야 한다. */
  pathInput: boolean;
  /** 배열 · 객체 종류라 JSON 값으로 적는다(「배열 · 객체 입력」). */
  structured: boolean;
  /** operation 입력 필드에 있거나 MCP 도구가 받을 수 있는 이름이다. 워크플로우 파라미터는 늘 참이다. */
  known: boolean;
  mapped: boolean;
  value: unknown;
}

/** 순수 객체면 그대로, 아니면 빈 객체. */
export function plainRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/** `params` 에는 있지만 알려진 이름에는 없는 키의 행. 지우지 않고 모르는 행으로 남긴다. */
export function unknownRow(key: string, value: unknown): MappingRow {
  return { name: key, required: false, pathInput: false, structured: isStructuredValue(value), known: false, mapped: true, value };
}

function isStructuredValue(value: unknown): boolean {
  return typeof value === "object" && value !== null;
}

/**
 * 입력 매핑 표의 행. operation 의 입력 필드마다 한 행이고 필수 · 경로 입력을 앞에 둔다. `params` 에 있지만
 * operation 에 없는 키는 지우지 않고 끝에 모르는 행으로 남긴다.
 */
export function mappingRows(operation: BindingOperation | undefined, params: unknown): MappingRow[] {
  const values = isRecord(params) ? params : {};
  const fields = operation?.fields ?? [];
  const required = new Set(operation?.requiredFields ?? []);
  const rows = fields.map<MappingRow>((field) => ({
    name: field.name,
    type: field.type,
    description: field.description,
    enum: field.enum,
    required: field.required || required.has(field.name),
    pathInput: field.location === "path",
    structured: field.type === "array" || field.type === "object",
    known: true,
    mapped: Object.hasOwn(values, field.name),
    value: values[field.name],
  }));
  const first = rows.filter((row) => row.required || row.pathInput);
  const rest = rows.filter((row) => !row.required && !row.pathInput);
  const names = new Set(fields.map((field) => field.name));
  const unknown = Object.entries(values)
    .filter(([key]) => !names.has(key))
    .map(([key, value]) => unknownRow(key, value));
  return [...first, ...rest, ...unknown];
}

/** 워크플로우 바인딩의 파라미터 행. 부를 워크플로우를 편집기가 모르므로 적은 이름마다 한 행이고 모르는 이름을 따로 표시하지 않는다. */
export function workflowParamRows(params: unknown): MappingRow[] {
  return Object.entries(plainRecord(params)).map(([name, value]) => ({ ...unknownRow(name, value), known: true }));
}

/** 값 식 행. `names` 는 늘 보일 이름이고 `values` 에만 있는 키는 모르는 행으로 뒤에 붙인다. */
export function expressionRows(names: readonly string[], values: unknown, required: (name: string) => boolean, pathInput = false): MappingRow[] {
  const record = plainRecord(values);
  const known = names.map<MappingRow>((name) => ({
    name,
    required: required(name),
    pathInput,
    structured: false,
    known: true,
    mapped: Object.hasOwn(record, name),
    value: record[name],
  }));
  const extra = Object.keys(record)
    .filter((key) => !names.includes(key))
    .map((key) => unknownRow(key, record[key]));
  return [...known, ...extra];
}

// ── 값 식 ──

export type ValueChoice =
  | { mode: "none" }
  | { mode: "input"; field: string }
  | { mode: "principal" }
  | { mode: "literal"; text: string };

/** 저장된 값 식 하나를 고르는 칸의 상태로 읽는다. `$$` 로 시작하면 앞의 `$` 하나를 뗀 리터럴이다. */
export function readValue(value: unknown): ValueChoice {
  if (value === undefined || value === null) return { mode: "none" };
  if (typeof value !== "string") return { mode: "literal", text: String(value) };
  if (value === PRINCIPAL_VALUE) return { mode: "principal" };
  if (value.startsWith(INPUT_PREFIX) && value.length > INPUT_PREFIX.length) {
    return { mode: "input", field: value.slice(INPUT_PREFIX.length) };
  }
  if (value.startsWith("$$")) return { mode: "literal", text: value.slice(1) };
  return { mode: "literal", text: value };
}

const OPTION_INPUT_PREFIX = "input:";
const OPTION_PRINCIPAL = "principal";
const OPTION_LITERAL = "literal";

/** 값 식 칸의 `<select>` 옵션 값. `choiceFromKey` 의 역변환이다. */
export function choiceKey(choice: ValueChoice): string {
  switch (choice.mode) {
    case "none":
      return "";
    case "input":
      return `${OPTION_INPUT_PREFIX}${choice.field}`;
    case "principal":
      return OPTION_PRINCIPAL;
    case "literal":
      return OPTION_LITERAL;
  }
}

/** 옵션 값에서 고른 값 식을 읽는다. 「직접 입력」의 처음 글자는 `literalText` 로 정한다. */
export function choiceFromKey(key: string, literalText: string): ValueChoice {
  if (key === "") return { mode: "none" };
  if (key === OPTION_PRINCIPAL) return { mode: "principal" };
  if (key === OPTION_LITERAL) return { mode: "literal", text: literalText };
  return { mode: "input", field: key.slice(OPTION_INPUT_PREFIX.length) };
}

/**
 * 고른 값을 저장할 값 식으로 바꾼다. 숫자 · 불리언 필드의 리터럴은 그 형으로 저장하고, `$` 로 시작하는
 * 리터럴은 값 식으로 읽히지 않게 `$` 를 하나 더 붙인다(「값 식」).
 */
export function choiceValue(choice: ValueChoice, type: OperationFieldType | undefined): unknown {
  switch (choice.mode) {
    case "none":
      return undefined;
    case "input":
      return `${INPUT_PREFIX}${choice.field}`;
    case "principal":
      return PRINCIPAL_VALUE;
    case "literal": {
      const { text } = choice;
      if (type === "number" && text.trim() !== "" && Number.isFinite(Number(text))) return Number(text);
      if (type === "boolean" && (text === "true" || text === "false")) return text === "true";
      return text.startsWith("$") ? `$${text}` : text;
    }
  }
}

/** `params` 의 키 하나를 바꾼 새 객체. 값이 `undefined` 면 키를 지운다. */
export function setParam(params: unknown, key: string, value: unknown): Record<string, unknown> {
  const next = { ...(isRecord(params) ? params : {}) };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

// ── HTTP · 응답 경로 ──

/** 경로 템플릿의 `{이름}` 자리표시자. 처음 나온 순서로 한 번씩 낸다. */
export function pathPlaceholders(path: unknown): string[] {
  if (typeof path !== "string") return [];
  const names = [...path.matchAll(/\{([^{}]*)\}/g)].map((match) => match[1]).filter(Boolean);
  return [...new Set(names)];
}

function joinKey(base: string, key: string): string {
  return base ? `${base}.${key}` : key;
}

function collectPaths(value: unknown, base: string, out: string[]): void {
  if (Array.isArray(value)) {
    if (value.length === 0) return;
    const first = `${base}[0]`;
    out.push(first);
    collectPaths(value[0], first, out);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, item] of Object.entries(value)) {
    const path = joinKey(base, key);
    out.push(path);
    collectPaths(item, path, out);
  }
}

/** 응답 예시의 모든 경로. 배열은 첫 항목을 `[0]` 으로 내려간다. 고를 후보이고 실제 확인은 승인 검증이 한다. */
export function examplePaths(example: unknown): string[] {
  const out: string[] = [];
  collectPaths(example, "", out);
  return out;
}

const SEGMENT = /^([^[\]]*)((?:\[\d+\])*)$/;

/** 응답 경로로 값을 읽는다. 빈 경로는 본문 전체다. 읽지 못하면 undefined. */
function readPath(root: unknown, path: string): unknown {
  if (path === "") return root;
  let current = root;
  for (const segment of path.split(".")) {
    const match = SEGMENT.exec(segment);
    if (!match) return undefined;
    const [, key, indexes] = match;
    if (key) current = isRecord(current) ? current[key] : undefined;
    for (const index of indexes.matchAll(/\[(\d+)\]/g)) {
      current = Array.isArray(current) ? current[Number(index[1])] : undefined;
    }
    if (current === undefined) return undefined;
  }
  return current;
}

/** 응답 예시에서 값이 배열인 경로. 목록 경로(`rows.path`) 후보다. */
export function exampleListPaths(example: unknown): string[] {
  const roots = Array.isArray(example) ? [""] : [];
  return [...roots, ...examplePaths(example).filter((path) => Array.isArray(readPath(example, path)))];
}

/** 응답 예시에서 목록 경로의 항목마다 그 안의 경로를 모은다. 승인 검증은 항목 하나에라도 있으면 통과다. */
export function rowItemPaths(example: unknown, rowsPath: string): string[] {
  const list = readPath(example, rowsPath);
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  for (const item of list) {
    for (const path of examplePaths(item)) seen.add(path);
  }
  return [...seen];
}

export function stripIndexes(path: string): string {
  return path.replace(/\[\d+\]/g, "");
}

/** Cafe24 응답 필드에서 목록 항목 안의 경로만 목록 경로 뒤로 잘라 낸다. */
export function rowsFieldCandidates(responseFields: readonly string[], rowsPath: string): string[] {
  const base = stripIndexes(rowsPath);
  if (!base) return [...responseFields];
  const prefix = `${base}.`;
  return responseFields.filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length));
}

/** 후보 목록에 있는 경로인지. 응답 필드 목록은 첨자가 없어 양쪽 첨자를 지우고 견준다. */
export function isKnownPath(path: string, candidates: readonly string[]): boolean {
  const target = stripIndexes(path);
  return candidates.some((candidate) => stripIndexes(candidate) === target);
}

// ── 이메일 ──

/** 받는 주소의 최대 개수. 백엔드 바인딩 형식(`procedure-book-definition.schema.ts`)의 한도와 같다. */
export const MAX_EMAIL_RECIPIENTS = 10;

/** 이메일을 보낸 결과의 모양. 응답 경로 후보를 여기서 뽑는다. 주소 목록의 길이는 미리 알 수 없어 한 칸만 둔다. */
const EMAIL_RESULT = { messageId: "", accepted: [""], rejected: [""] };

/** 받는 주소 칸의 값 식. 아직 하나도 없으면 고를 빈 칸 하나를 낸다. */
export function emailRecipients(to: unknown): unknown[] {
  return Array.isArray(to) && to.length > 0 ? to : [undefined];
}

/** 받는 주소 한 칸을 바꾼 새 목록. `undefined` 면 그 칸을 뺀다. */
export function setRecipient(recipients: readonly unknown[], index: number, value: unknown): unknown[] {
  return recipients.map((item, i) => (i === index ? value : item)).filter((item) => item !== undefined);
}

// ── 승인 검증 결과 ──

/** 그 경로(와 `exact` 가 아니면 그 아래 경로)를 가리키는 승인 검증 항목. 서버가 자른 경로는 어느 칸에도 붙이지 않는다. */
export function issuesAt(
  issues: readonly ProcedureBookCheckIssue[] | undefined,
  path: string,
  exact = false,
): ProcedureBookCheckIssue[] {
  return (issues ?? []).filter((issue) => {
    if (!issue.path || issue.pathTruncated) return false;
    if (issue.path === path) return true;
    return !exact && (issue.path.startsWith(`${path}.`) || issue.path.startsWith(`${path}[`));
  });
}

/**
 * 서비스 유형 칸에 보일 승인 검증 항목. 1단계 MakeShop 을 상태를 바꾸는 계약이나 `access: owner` 계약에 고르면
 * 승인 검증이 계약의 `type` · `access` 를 가리켜 알린다(CLE-SOP-BOOK-CHECK `binding-write-service` ·
 * `binding-owner-service`). 그 항목을 서비스 유형 칸에도 보인다.
 */
export function serviceIssues(issues: readonly ProcedureBookCheckIssue[] | undefined): ProcedureBookCheckIssue[] {
  return (issues ?? []).filter(
    (issue) =>
      !issue.pathTruncated &&
      (issue.path === "binding.service" ||
        (SERVICE_LIMIT_CODES.has(issue.code) && (issue.path === "access" || issue.path === "type"))),
  );
}

// ── 바인딩 고치기 ──

export type Binding = Record<string, unknown>;

function isEmptyRecord(value: unknown): boolean {
  return isRecord(value) && Object.keys(value).length === 0;
}

/** 바인딩의 키 하나를 바꾼 새 객체. `undefined` 나 빈 객체면 키를 지운다. 빈 문자열은 남긴다(빈 응답 경로는 본문 전체다). */
export function putKey(binding: Binding, key: string, value: unknown): Binding {
  const next = { ...binding };
  if (value === undefined || isEmptyRecord(value)) delete next[key];
  else next[key] = value;
  return next;
}

/** 서비스마다 다른 칸(operation · 입력 매핑 · 요청)을 비우고 계약 쪽 매핑(출력 · 행 · 소유자)은 남긴다. */
export function switchService(binding: Binding | undefined, service: BindingService | undefined, toolType: unknown): Binding | undefined {
  if (!service) return undefined;
  const kept: Binding = { service };
  for (const key of ["output", "rows", "owner"]) {
    if (binding && binding[key] !== undefined) kept[key] = binding[key];
  }
  if (service === "http") kept.method = toolType === "read" ? "GET" : "POST";
  return kept;
}

/** operation 을 바꾼다. 새 operation 에도 있는 입력의 매핑은 남기고 나머지는 지운다. */
export function switchOperation(binding: Binding, operation: BindingOperation | undefined, id: string | undefined): Binding {
  const params = isRecord(binding.params) ? binding.params : {};
  const names = new Set(operation?.fields.map((field) => field.name) ?? []);
  const kept = Object.fromEntries(Object.entries(params).filter(([key]) => names.has(key)));
  return putKey(putKey(binding, "operation", id), "params", kept);
}

/**
 * 사전 조회 계약을 바꿀 때의 `owner.params`. 그 계약 입력에 있는 키만 남기고, 비어 있는 입력은 이 계약에
 * 같은 이름의 입력이 있으면 `$input.<이름>` 으로 채운다.
 */
export function ownerCheckParams(previous: unknown, checkInputs: readonly string[], contractInputs: readonly string[]): Record<string, unknown> {
  const old = isRecord(previous) ? previous : {};
  const next: Record<string, unknown> = {};
  for (const name of checkInputs) {
    if (Object.hasOwn(old, name)) next[name] = old[name];
    else if (contractInputs.includes(name)) next[name] = `${INPUT_PREFIX}${name}`;
  }
  return next;
}

/** 계약의 필드 이름(`input` · `output` · `rows` 의 키). */
export function contractFieldNames(value: unknown): string[] {
  return isRecord(value) ? Object.keys(value) : [];
}

/** 응답 경로를 뽑을 예시. HTTP · 웹훅 · MCP · 워크플로우는 적힌 응답 예시이고 이메일은 정해진 결과 모양이다. operation 바인딩에는 없다. */
function pathExample(binding: Binding): { example: unknown } | undefined {
  switch (binding.service) {
    case "http":
    case "webhook":
    case "mcp":
    case "workflow":
      return { example: binding.responseExample };
    case "email":
      return { example: EMAIL_RESULT };
    default:
      return undefined;
  }
}

/** 응답 경로 후보. Cafe24 는 응답 필드 목록, 예시가 있는 나머지 서비스는 예시에서 뽑고 MakeShop 은 1단계에 없다. */
export function pathCandidates(binding: Binding, operation: BindingOperation | undefined) {
  const rowsPathValue = plainRecord(binding.rows).path;
  const rowsPath = typeof rowsPathValue === "string" ? rowsPathValue : "";
  const source = pathExample(binding);
  if (source) {
    const { example } = source;
    return { output: examplePaths(example), rowsPath: exampleListPaths(example), rowItem: rowItemPaths(example, rowsPath) };
  }
  const fields = operation?.responseFields ?? [];
  return { output: [...fields], rowsPath: [...fields], rowItem: rowsFieldCandidates(fields, rowsPath) };
}

export type OwnerMethod = "path" | "check";

/** 소유자 확인 방법 후보. MakeShop 은 고를 수 없고 쓰기 계약은 사전 조회뿐이다. 이미 적힌 방법은 늘 남긴다. */
export function ownerMethods(service: BindingService, isRead: boolean, current: OwnerMethod | ""): OwnerMethod[] {
  const methods: OwnerMethod[] = service === "makeshop" ? [] : isRead ? ["path", "check"] : ["check"];
  if (current && !methods.includes(current)) methods.unshift(current);
  return methods;
}

/** 소유자 확인 방법을 바꾼 바인딩. 같은 방법으로 바꾸면 적힌 경로를 지키고 아니면 새로 시작한다. */
export function pickOwnerMethod(binding: Binding, next: string): Binding {
  const owner = isRecord(binding.owner) ? binding.owner : undefined;
  if (next === "path") return putKey(binding, "owner", { path: typeof owner?.path === "string" ? owner.path : "" });
  if (next === "check") return putKey(binding, "owner", { check: "" });
  return putKey(binding, "owner", undefined);
}
