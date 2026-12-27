import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import {
  SOP_SCENARIO_DEFINITION_BYTES,
  SOP_SCENARIO_MESSAGE_MAX,
  SOP_SCENARIO_NAME_MAX,
  SOP_SCENARIO_RUN_SCENARIO_LIMIT,
  SOP_SCENARIO_RUN_TURN_LIMIT,
  SOP_SCENARIO_USER_ID_MAX,
  type SopScenarioDefinition,
  type SopScenarioExpect,
  type SopScenarioExpectedCase,
  type SopScenarioFields,
  type SopScenarioListItem,
  type SopScenarioResultSummary,
  type SopScenarioRun,
  type SopScenarioScalar,
  type SopScenarioToolValue,
  type SopScenarioTurn,
  type SopScenarioTurnInput,
  type SopScenarioTurnResult,
} from "@/lib/api/sop-scenarios";
import { MASKED_MARKERS } from "@/lib/utils/masked-markers";
import { collectionItems } from "./definition-edit";
import { isRecord } from "./definition-model";
import { needNameOptions, procedureOptions, type IdOption } from "./id-candidates";

/** 시나리오 탭의 순수 함수(CLE-SOP-SCENARIO 「시나리오 정의」 · 「화면」). */

// ── 기준 시각 ──

const pad = (value: number) => String(value).padStart(2, "0");

/** 브라우저 시간대의 `datetime-local` 값(`2026-12-25T10:00`). 읽을 수 없는 시각이면 빈 문자열이다. */
export function toLocalInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 브라우저 시간대를 붙인 ISO 8601(`2026-12-25T10:00:00+09:00`). 서버는 시간대가 없는 시각을 거절한다. */
export function toZonedIso(date: Date): string {
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const minutes = Math.abs(offset);
  return `${toLocalInput(date.toISOString())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** `datetime-local` 칸의 값을 저장할 시각으로 바꾼다. 비었거나 읽을 수 없으면 null 이다. */
export function fromLocalInput(value: string): string | null {
  const date = new Date(value);
  return value === "" || Number.isNaN(date.getTime()) ? null : toZonedIso(date);
}

export function newScenarioDefinition(now: Date): SopScenarioDefinition {
  return {
    now: toZonedIso(now),
    customer: { verified: false },
    tools: {},
    turns: [newTurn("message")],
  };
}

export function newTurn(kind: SopScenarioTurnInput["kind"]): SopScenarioTurn {
  return { input: newTurnInput(kind) };
}

export function newTurnInput(kind: SopScenarioTurnInput["kind"]): SopScenarioTurnInput {
  if (kind === "message") return { kind, text: "" };
  if (kind === "choose") return { kind, procedureId: "" };
  return { kind };
}

// ── 도구 규격과 빈 틀 ──

export interface ScenarioFieldSpec {
  name: string;
  kind: string;
  values: string[];
  optional: boolean;
}

/** 시나리오에 적을 도구 값의 모양. `kind` 는 성공 값의 종류다. */
export interface ScenarioToolSpec {
  id: string;
  kind: "output" | "rows" | "guides" | "documents";
  output: ScenarioFieldSpec[];
  rows: ScenarioFieldSpec[];
}

function fieldSpecs(fields: unknown): ScenarioFieldSpec[] {
  if (!isRecord(fields)) return [];
  return Object.entries(fields).map(([name, spec]) => {
    const field = isRecord(spec) ? spec : {};
    return {
      name,
      kind: typeof field.kind === "string" ? field.kind : "string",
      values: Array.isArray(field.values)
        ? field.values.filter((value): value is string => typeof value === "string")
        : [],
      optional: field.optional === true,
    };
  });
}

/** 안내 문서 검색 계약에 적을 값. 지식 저장소에서 찾는 계약에는 문서를 직접 적는다. */
const searchKind = (source: unknown) => (source === "knowledge_base" ? "documents" : "guides");

/** 절차집의 도구 계약마다 적을 값의 규격. 목록 계약은 행 규격이 있거나 바인딩에 행 매핑이 있는 계약이다. */
export function scenarioToolSpecs(definition: ProcedureBookDefinition): ScenarioToolSpec[] {
  return collectionItems(definition, "tools").flatMap((tool) => {
    if (typeof tool.id !== "string") return [];
    const listed = tool.rows !== undefined || (isRecord(tool.binding) && tool.binding.rows !== undefined);
    return [
      {
        id: tool.id,
        kind: tool.returns === "guides" ? searchKind(tool.source) : listed ? "rows" : "output",
        output: fieldSpecs(tool.output),
        rows: fieldSpecs(tool.rows),
      },
    ];
  });
}

/** 필드 하나의 처음 값. 선택 필드는 값이 없는 것으로 둔다. */
function emptyFieldValue(spec: ScenarioFieldSpec): SopScenarioScalar {
  if (spec.optional) return null;
  if (spec.kind === "number") return 0;
  if (spec.kind === "boolean") return false;
  if (spec.kind === "enum") return spec.values[0] ?? "";
  return "";
}

export function emptyFields(specs: readonly ScenarioFieldSpec[]): SopScenarioFields {
  return Object.fromEntries(specs.map((spec) => [spec.name, emptyFieldValue(spec)]));
}

/** 계약의 출력 규격으로 만든 빈 틀. 목록 계약은 행 하나를, 지식 저장소에서 찾는 계약은 문서 하나를 넣는다. */
export function emptyToolValue(spec: ScenarioToolSpec): SopScenarioToolValue {
  if (spec.kind === "guides") return { kind: "guides", guideIds: [] };
  if (spec.kind === "documents") return { kind: "documents", documents: [{ title: "", body: "" }] };
  if (spec.kind === "output") return { kind: "output", output: emptyFields(spec.output) };
  return {
    kind: "rows",
    rows: [emptyFields(spec.rows)],
    ...(spec.output.length > 0 ? { output: emptyFields(spec.output) } : {}),
  };
}

// ── 필요한 값 후보 ──

/** 기대의 되묻는 값 · 받은 값 후보. 절차를 고르지 않았으면 모든 절차의 값이다. */
export function needOptions(definition: ProcedureBookDefinition, procedureId: string | null | undefined): IdOption[] {
  if (procedureId) return needNameOptions(definition, procedureId);
  const byName = new Map(
    procedureOptions(definition).flatMap(({ value }) =>
      needNameOptions(definition, value).map((item) => [item.value, item] as const),
    ),
  );
  return [...byName.values()];
}

/** 필요한 값의 종류가 예 · 아니요인가. 같은 이름을 쓰는 절차 가운데 처음 것을 본다. */
export function isBooleanNeed(definition: ProcedureBookDefinition, name: string): boolean {
  for (const { needs } of collectionItems(definition, "procedures")) {
    const need = isRecord(needs) ? needs[name] : undefined;
    if (isRecord(need) && isRecord(need.type)) return need.type.kind === "boolean";
  }
  return false;
}

// ── 저장 전 검사 ──

export type ScenarioProblemCode =
  | "nameRequired"
  | "nameTooLong"
  | "nowInvalid"
  | "userIdRequired"
  | "userIdTooLong"
  | "messageRequired"
  | "messageTooLong"
  | "procedureRequired"
  | "documentTitleRequired"
  | "documentBodyRequired"
  | "definitionTooLarge";

export interface ScenarioProblem {
  /** 고칠 칸. `turns[0].input.text` 처럼 적는다. */
  path: string;
  code: ScenarioProblemCode;
}

const codePointLength = (text: string) => [...text].length;

/** 저장하면 서버가 거절할 자리. 도구 값이 계약과 맞는지는 돌릴 때 본다. */
export function scenarioProblems(name: string, definition: SopScenarioDefinition): ScenarioProblem[] {
  const problems: ScenarioProblem[] = [];
  const add = (path: string, code: ScenarioProblemCode) => problems.push({ path, code });
  if (name.trim() === "") add("name", "nameRequired");
  else if (name.length > SOP_SCENARIO_NAME_MAX) add("name", "nameTooLong");
  if (toLocalInput(definition.now) === "") add("now", "nowInvalid");
  const { verified, userId } = definition.customer;
  if (verified && (userId ?? "").trim() === "") add("customer.userId", "userIdRequired");
  else if ((userId ?? "").length > SOP_SCENARIO_USER_ID_MAX) add("customer.userId", "userIdTooLong");
  definition.turns.forEach(({ input }, index) => {
    if (input.kind === "message") {
      const path = `turns[${index}].input.text`;
      if (input.text.trim() === "") add(path, "messageRequired");
      else if (codePointLength(input.text) > SOP_SCENARIO_MESSAGE_MAX) add(path, "messageTooLong");
    }
    if (input.kind === "choose" && input.procedureId === "") {
      add(`turns[${index}].input.procedureId`, "procedureRequired");
    }
  });
  for (const [id, values] of Object.entries(definition.tools)) {
    values.forEach((value, index) => {
      if (value.kind !== "documents") return;
      value.documents.forEach(({ title, body }, n) => {
        const path = `tools.${id}[${index}].documents[${n}]`;
        if (title.trim() === "") add(`${path}.title`, "documentTitleRequired");
        if (body.trim() === "") add(`${path}.body`, "documentBodyRequired");
      });
    });
  }
  const bytes = new TextEncoder().encode(JSON.stringify(cleanDefinition(definition))).length;
  if (bytes > SOP_SCENARIO_DEFINITION_BYTES) add("", "definitionTooLarge");
  return problems;
}

/** 저장할 모양. 비워 둔 칸은 빼서 「적지 않음」으로 보낸다. */
export function cleanDefinition(definition: SopScenarioDefinition): SopScenarioDefinition {
  const { verified, userId } = definition.customer;
  return {
    now: definition.now,
    customer: { verified, ...(userId ? { userId } : {}) },
    tools: Object.fromEntries(Object.entries(definition.tools).filter(([, values]) => values.length > 0)),
    turns: definition.turns.map(({ input, expect }) => {
      const cleaned = cleanExpect(expect);
      return { input: cleanInput(input), ...(cleaned ? { expect: cleaned } : {}) };
    }),
  };
}

function cleanInput(input: SopScenarioTurnInput): SopScenarioTurnInput {
  if (input.kind === "message" || input.concept) return input;
  const { concept: _empty, ...rest } = input;
  void _empty;
  return rest;
}

/**
 * 저장할 기대. 요청 건을 빼는 규칙은 서버의 `comparableSopScenarioExpect` 와 같다. 끝의 빈 요청 건만 뺀다. 중간의 빈 요청
 * 건은 견주지 않지만 뒤에 적은 요청 건의 차례를 맞추므로 남긴다.
 */
function cleanExpect(expect: SopScenarioExpect | undefined): SopScenarioExpect | undefined {
  if (!expect) return undefined;
  const cases = expect.cases ?? [];
  const last = cases.findLastIndex((item) => !isBlankCase(item));
  const cleaned = { ...expect, cases: last < 0 ? undefined : cases.slice(0, last + 1) };
  const kept = Object.entries(cleaned).filter(([, value]) => value !== undefined);
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

/**
 * 적은 항목이 없는 요청 건인가. 서버의 `isBlankCase`(`sop-scenario-definition.ts`)와 같다. `asks: []` 같은 빈 목록은
 * 없다는 기대라서 적은 항목으로 본다.
 */
const isBlankCase = ({ collected, ...rest }: SopScenarioExpectedCase) =>
  Object.keys(collected ?? {}).length === 0 && Object.values(rest).every((value) => value === undefined);

// ── 이 결과를 기대로 ──

/** 저장할 때 가린 흔적이 든 글인가. 글 일부만 가려도 원래 값이 아니므로 부분 일치로 본다. */
const looksMasked = (value: unknown) =>
  typeof value === "string" && MASKED_MARKERS.some((marker) => value.includes(marker));

export interface FilledExpectation {
  expect: SopScenarioExpect;
  /** 가렸거나 잘려서 채우지 않은 항목. `cases[0].asks` 처럼 적는다. */
  skipped: string[];
}

/**
 * 턴의 실제 결과로 기대를 채운다(REQ-SOPSCENARIO-007). 저장하지 않는다.
 *
 * 요청 건마다 개념 · 절차 · 상태와 있는 되묻기 · 선택지 · 처리 넘김 · 확인 카드를 옮긴다. 받은 값은 모델이 지은
 * 값(`llm-composed`)을 뺀다. 돌릴 때마다 글이 달라지기 때문이다. 실제 결과가 없는 턴이면 null 이다.
 */
export function fillExpectation(
  turn: SopScenarioTurnResult,
  current: SopScenarioExpect | undefined,
): FilledExpectation | null {
  const { actual } = turn;
  if (!actual) return null;
  const cut = turn.truncated;
  const skipped: string[] = [];
  /** 옮겨도 되는 값인가. 아니면 건너뛴 항목에 적는다. */
  const usable = (path: string, value: unknown): boolean => {
    const values = Array.isArray(value) ? value : [value];
    if (!values.some(looksMasked) && !cut.some((at) => overlaps(at, `actual.${path}`))) return true;
    skipped.push(path);
    return false;
  };

  const expect: SopScenarioExpect = { ...current };
  if (usable("turnEnd", actual.turnEnd)) expect.turnEnd = actual.turnEnd;
  if (cut.includes("actual.cases")) {
    skipped.push("cases");
    return { expect, skipped };
  }
  const seen = new Set<string | null>();
  expect.cases = actual.cases.map((item, index) => {
    const at = `cases[${index}]`;
    const want: SopScenarioExpectedCase = {};
    // 같은 개념의 요청 건이 또 있으면 개념으로는 앞의 것만 찾는다. 뒤의 것은 개념을 비워 차례로 찾게 한다.
    if (!seen.has(item.concept) && usable(`${at}.concept`, item.concept)) want.concept = item.concept;
    seen.add(item.concept);
    if (usable(`${at}.procedure`, item.procedure)) want.procedure = item.procedure;
    want.status = item.status;
    if (item.asks.length > 0 && usable(`${at}.asks`, item.asks)) want.asks = item.asks;
    if (item.options.length > 0 && usable(`${at}.options`, item.options)) want.options = item.options;
    if (item.handoff !== null) want.handoff = item.handoff;
    if (item.pendingAction && usable(`${at}.pendingAction`, item.pendingAction.toolContractId)) {
      want.pendingAction = item.pendingAction;
    }
    const collected = Object.entries(item.collected).flatMap(([name, { value, source }]) => {
      if (source === "llm-composed" || !isExpectable(value) || !usable(`${at}.collected.${name}`, value)) return [];
      // 출처가 null 인 값은 가린 값이라 앞에서 걸러진다.
      return source === null ? [] : [[name, { value, source }] as const];
    });
    if (collected.length > 0) want.collected = Object.fromEntries(collected);
    return want;
  });
  return { expect, skipped };
}

/** 기대에 적을 수 있는 값. 형식이 글 · 수 · 참거짓만 받는다. */
const isExpectable = (value: unknown) => ["string", "number", "boolean"].includes(typeof value);

/** 줄인 자리 `cut` 이 `path` 이거나 그 안인가. 저장 규칙은 자리를 `actual.cases[0].asks[1]` 처럼 적는다. */
function overlaps(cut: string, path: string): boolean {
  return cut === path || cut.startsWith(`${path}.`) || cut.startsWith(`${path}[`);
}

/** 결과의 턴과 편집 중인 턴의 입력이 같은가. 다르면 그 결과로 기대를 채우지 않는다. */
export function sameTurnInput(a: SopScenarioTurnInput | undefined, b: SopScenarioTurnInput | undefined): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "message") return a.text === (b as typeof a).text;
  if ((a.concept ?? "") !== ((b as typeof a).concept ?? "")) return false;
  return a.kind !== "choose" || a.procedureId === (b as typeof a).procedureId;
}

// ── 실행과 결과 ──

/** 턴의 판정. 다른 항목이 너무 커서 빠진 턴(`failures` 가 null)도 기대와 다른 것이다. */
export function turnStatus({ stop, failures, judged }: SopScenarioTurnResult): "passed" | "failed" | "unjudged" {
  if (stop || failures === null || failures.length > 0) return "failed";
  return judged ? "passed" : "unjudged";
}

export interface ScenarioSelection {
  scenarios: number;
  turns: number;
  tooManyScenarios: boolean;
  tooManyTurns: boolean;
}

export function countSelection(items: readonly { turnCount: number }[]): ScenarioSelection {
  const turns = items.reduce((sum, item) => sum + item.turnCount, 0);
  return {
    scenarios: items.length,
    turns,
    tooManyScenarios: items.length > SOP_SCENARIO_RUN_SCENARIO_LIMIT,
    tooManyTurns: turns > SOP_SCENARIO_RUN_TURN_LIMIT,
  };
}

export const isRunActive = (run: Pick<SopScenarioRun, "status">) =>
  run.status === "queued" || run.status === "running";

/** 끝난 시나리오 수. 실행이 먼저 끝나 돌리지 못한 시나리오는 세지 않는다. */
export function finishedCount(run: SopScenarioRun): number {
  return run.results.filter(({ status }) => !["pending", "running", "skipped"].includes(status)).length;
}

/** 두 결과 가운데 나중에 요청한 것 */
export function latestResult(item: SopScenarioListItem): SopScenarioResultSummary | null {
  const { lastDraftResult: draft, lastVersionResult: version } = item;
  if (!draft || !version) return draft ?? version;
  return Date.parse(version.requestedAt) > Date.parse(draft.requestedAt) ? version : draft;
}

export interface ScenarioStaleness {
  /** 결과 뒤에 초안이 바뀌었다. 승인 버전으로 돌린 결과는 늘 거짓이다. */
  draft: boolean;
  scenario: boolean;
}

export function resultStaleness(
  result: Pick<SopScenarioResultSummary, "target" | "scenarioRevision">,
  now: { draftRevision: number; scenarioRevision: number },
): ScenarioStaleness {
  return {
    draft: result.target.kind === "draft" && result.target.draftRevision !== now.draftRevision,
    scenario: result.scenarioRevision !== now.scenarioRevision,
  };
}

export interface DraftResultSummary {
  /** 지금 초안 revision 으로 돌린 시나리오 수 */
  ran: number;
  passed: number;
  failed: number;
  total: number;
}

/** 승인 대화상자에 보일 수. 지금 초안 revision 으로 돌린 마지막 결과만 센다. */
export function summarizeDraftResults(
  items: readonly SopScenarioListItem[],
  draftRevision: number,
): DraftResultSummary {
  const statuses = items.flatMap(({ lastDraftResult: result }) =>
    result?.target.kind === "draft" && result.target.draftRevision === draftRevision ? [result.status] : [],
  );
  return {
    ran: statuses.length,
    passed: statuses.filter((status) => status === "passed").length,
    failed: statuses.filter((status) => status === "failed").length,
    total: items.length,
  };
}

/** 기대와 다른 항목의 경로(`cases[0].collected.주문번호.value`)를 읽은 것 */
export interface FailurePath {
  /** 기대에 적은 차례(0부터). 턴 전체의 항목이면 null 이다. */
  caseIndex: number | null;
  /** 항목 이름. 요청 건 자체를 찾지 못했으면 `case` 다. */
  field: string;
  /** 받은 값의 이름 */
  name: string | null;
  /** 받은 값에서 다른 것. `value` · `source` 이거나 값이 아예 없으면 null 이다. */
  part: string | null;
}

export function readFailurePath(path: string): FailurePath {
  const matched = /^cases\[(\d+)\](?:\.(.+))?$/.exec(path);
  if (!matched) return { caseIndex: null, field: path, name: null, part: null };
  const caseIndex = Number(matched[1]);
  const rest = matched[2];
  if (rest === undefined) return { caseIndex, field: "case", name: null, part: null };
  if (!rest.startsWith("collected.")) return { caseIndex, field: rest, name: null, part: null };
  const value = /^collected\.(.+?)(?:\.(value|source))?$/.exec(rest);
  return { caseIndex, field: "collected", name: value?.[1] ?? null, part: value?.[2] ?? null };
}
