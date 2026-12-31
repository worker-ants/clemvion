/**
 * SOP 에이전트 노드가 대기할 때 보이는 확인 카드와 선택지를 읽는다.
 *
 * 카드는 `conversationConfig.pendingConfirmations`, 선택지는 `conversationConfig.pendingChoices` 에 실린다.
 * 대기 이벤트(`execution.waiting_for_input` 의 `nodeOutput.conversationConfig`)와 대기 저장 출력(노드 실행
 * `outputData.conversationConfig`)이 같은 키를 쓴다. 모양의 기준은 CLE-NODE-SOP-CARD 「확인 카드」 · 「선택지」다.
 *
 * 서버가 만든 값이지만 저장된 행과 WebSocket 페이로드를 읽는 값이라 모양을 다시 본다. 모양이 맞지 않는 항목은
 * 버린다(백엔드 `readPendingPrompts` 와 같은 판정).
 */

import { hasMaskedMarkerLeaf } from "@/lib/utils/masked-markers";

export interface SopPendingConfirmationValue {
  name: string;
  label: string;
  value: unknown;
  source: string;
  /** `llm-composed` · `user-classified` 출처의 값 */
  aiGenerated: boolean;
  /** 의미 검증에서 떨어진 글 */
  needsCheck: boolean;
  /** 카드에서 고칠 수 있는 값(`user` · `user-classified` · `llm-composed` · `default` 출처) */
  editable: boolean;
}

export interface SopPendingConfirmation {
  caseId: string;
  /** 보류 action ID. 응답 `formData` 의 `actionId` */
  actionId: string;
  /** 카드를 만든 승인 버전 */
  version: number;
  procedureName: string;
  actionKind: "create" | "update" | "delete";
  level: "confirm" | "approve";
  /** 수준을 올린 이유. 올리지 않았으면 없다 */
  raisedBy?: string;
  /** null 이면 요약 없음 표시 */
  summary: string | null;
  values: SopPendingConfirmationValue[];
  /** 이 카드가 받는 응답. 승인을 기다리는 카드는 `cancel` 하나다. 대기 출력에 이 필드가 없으면 세 응답을 모두 받는다 */
  allowedDecisions: SopCardDecision[];
}

export interface SopPendingChoice {
  caseId: string;
  options: Array<{ procedureId: string; label: string }>;
}

export interface SopPendingPrompts {
  confirmations: SopPendingConfirmation[];
  choices: SopPendingChoice[];
}

/** 카드 응답의 `decision`. 버튼 셋(확정 · 취소 · 수정)에 하나씩 대응한다. */
export type SopCardDecision = "confirm" | "cancel" | "modify";

/** 수정 칸을 열어 둔 카드의 글. 카드 키({@link sopCardKey}) → 값 이름 → 입력 칸의 글 */
export type SopCardDrafts = Record<string, Record<string, string>>;

/**
 * 카드 하나를 가리키는 키. 같은 요청 건이 새 카드를 내면 `version` 이 올라 다른 키가 된다.
 * 웹채팅 위젯의 `sopCardKey` 와 같은 필드(`caseId` · `actionId` · `version`)를 쓰고 문자열로 만드는 방식만 다르다.
 */
export function sopCardKey(
  card: Pick<SopPendingConfirmation, "caseId" | "actionId" | "version">,
): string {
  return `${card.caseId}:${card.actionId}:${card.version}`;
}

const ACTION_KINDS: ReadonlySet<string> = new Set(["create", "update", "delete"]);
const LEVELS: ReadonlySet<string> = new Set(["confirm", "approve"]);
const CARD_DECISIONS: readonly SopCardDecision[] = ["confirm", "modify", "cancel"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readValue(raw: unknown): SopPendingConfirmationValue | null {
  if (!isRecord(raw) || typeof raw.name !== "string") return null;
  return {
    name: raw.name,
    label: typeof raw.label === "string" && raw.label !== "" ? raw.label : raw.name,
    value: raw.value,
    source: typeof raw.source === "string" ? raw.source : "",
    aiGenerated: raw.aiGenerated === true,
    needsCheck: raw.needsCheck === true,
    editable: raw.editable === true,
  };
}

/**
 * 카드가 받는 응답을 읽는다. 모르는 값은 버린다. 아는 값이 하나도 남지 않으면 필드가 없는 카드로 본다.
 * 버튼이 하나도 없는 카드에는 아무도 답할 수 없기 때문이다. 받지 않는 응답은 서버가 다시 거른다.
 */
function readAllowedDecisions(raw: unknown): SopCardDecision[] {
  const known = Array.isArray(raw) ? CARD_DECISIONS.filter((d) => raw.includes(d)) : [];
  return known.length > 0 ? known : [...CARD_DECISIONS];
}

function readConfirmation(raw: unknown): SopPendingConfirmation | null {
  if (
    !isRecord(raw) ||
    typeof raw.caseId !== "string" ||
    typeof raw.actionId !== "string" ||
    typeof raw.version !== "number" ||
    !Array.isArray(raw.values)
  ) {
    return null;
  }
  return {
    caseId: raw.caseId,
    actionId: raw.actionId,
    version: raw.version,
    procedureName: typeof raw.procedureName === "string" ? raw.procedureName : "",
    actionKind:
      typeof raw.actionKind === "string" && ACTION_KINDS.has(raw.actionKind)
        ? (raw.actionKind as SopPendingConfirmation["actionKind"])
        : "update",
    level:
      typeof raw.level === "string" && LEVELS.has(raw.level)
        ? (raw.level as SopPendingConfirmation["level"])
        : "confirm",
    ...(typeof raw.raisedBy === "string" ? { raisedBy: raw.raisedBy } : {}),
    summary: typeof raw.summary === "string" ? raw.summary : null,
    values: raw.values
      .map(readValue)
      .filter((v): v is SopPendingConfirmationValue => v !== null),
    allowedDecisions: readAllowedDecisions(raw.allowedDecisions),
  };
}

function readChoice(raw: unknown): SopPendingChoice | null {
  if (!isRecord(raw) || typeof raw.caseId !== "string" || !Array.isArray(raw.options)) {
    return null;
  }
  const options = raw.options.filter(
    (o): o is { procedureId: string; label: string } =>
      isRecord(o) && typeof o.procedureId === "string" && typeof o.label === "string",
  );
  if (options.length === 0) return null;
  return {
    caseId: raw.caseId,
    options: options.map((o) => ({ procedureId: o.procedureId, label: o.label })),
  };
}

/** `conversationConfig` 에서 카드와 선택지를 읽는다. 없거나 모양이 틀리면 빈 목록이다. */
export function readSopPendingPrompts(conversationConfig: unknown): SopPendingPrompts {
  if (!isRecord(conversationConfig)) return { confirmations: [], choices: [] };
  const rawConfirmations = conversationConfig.pendingConfirmations;
  const rawChoices = conversationConfig.pendingChoices;
  return {
    confirmations: Array.isArray(rawConfirmations)
      ? rawConfirmations
          .map(readConfirmation)
          .filter((c): c is SopPendingConfirmation => c !== null)
      : [],
    choices: Array.isArray(rawChoices)
      ? rawChoices.map(readChoice).filter((c): c is SopPendingChoice => c !== null)
      : [],
  };
}

/**
 * 카드 응답 `execution.submit_form` 의 `formData` 를 만든다(CLE-NODE-SOP-CARD 「응답」).
 * `caseId` · `actionId` · `version` 은 응답하는 카드의 값을 그대로 싣고 `changes` 는 `modify` 일 때만 싣는다.
 */
export function buildSopCardFormData(
  card: Pick<SopPendingConfirmation, "caseId" | "actionId" | "version">,
  decision: SopCardDecision,
  changes?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    decision,
    caseId: card.caseId,
    actionId: card.actionId,
    version: card.version,
    ...(decision === "modify" ? { changes: changes ?? {} } : {}),
  };
}

/** 카드 값 칸에 보일 글. 문자열은 그대로, 객체 · 배열은 JSON 으로 보인다. 값이 없으면 빈 글이다. */
export function formatSopValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** 수정할 때 쓰는 입력 칸 종류. 원래 값의 타입을 따른다. 값이 없으면 글로 받는다. */
export type SopValueEditKind = "text" | "number" | "boolean" | "json";

export function sopValueEditKind(value: unknown): SopValueEditKind {
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (value !== null && typeof value === "object") return "json";
  return "text";
}

/** 부호 · 십진 숫자(쉼표는 천 단위 자리만) · 소수부. 서버 `sop-values.ts` 의 `parseNumberText` 와 같은 규칙이다. */
const NUMBER_TEXT = /^[+-]?(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/;

/**
 * 입력 칸의 글을 값으로 바꾼다. 숫자 · JSON 칸의 글이 형식에 맞지 않으면 `ok: false` 다.
 *
 * 숫자는 십진 표기만 읽는다. 「1,000」 은 1000 이고 「1,5」 · 「0x10」 · 「1e3」 은 형식에 맞지 않는다. 받는 표기의 표는
 * `codebase/shared-fixtures/sop/number-text.json` 이다(NERV `CLE-SOP-TURN-VALID-CHECK` 「수 표기」).
 */
export function parseSopEditedValue(
  kind: SopValueEditKind,
  raw: string,
): { ok: true; value: unknown } | { ok: false } {
  switch (kind) {
    case "text":
      return { ok: true, value: raw };
    case "number": {
      const trimmed = raw.trim();
      if (!NUMBER_TEXT.test(trimmed)) return { ok: false };
      const n = Number(trimmed.replace(/,/g, ""));
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false };
    }
    case "boolean":
      return { ok: true, value: raw === "true" };
    case "json":
      try {
        return { ok: true, value: JSON.parse(raw) as unknown };
      } catch {
        return { ok: false };
      }
  }
}

/**
 * 카드 값이 응답 마스킹으로 가려졌는지 본다. 값 자체나 그 안의 값 하나라도 마스킹 마커면 참이다.
 * 가려진 값은 수정 칸을 비워 두고 마커가 다시 입력으로 돌아가지 않게 한다(CLE-API-EGRESS 규칙 9).
 */
export function isSopValueMasked(value: unknown): boolean {
  return hasMaskedMarkerLeaf(value);
}

/**
 * 수정 중인 글(`drafts`, 값 이름 → 입력 칸 글)에서 `changes` 를 만든다. 고칠 수 있는 값 가운데 원래 값과
 * 달라진 것만 싣는다. 형식이 틀린 칸은 `invalid` 에, 마스킹 마커가 든 칸은 `masked` 에 이름을 모은다.
 * 가려진 값의 칸을 비워 두면 바꾸지 않은 것으로 본다.
 */
export function collectSopChanges(
  values: readonly SopPendingConfirmationValue[],
  drafts: Readonly<Record<string, string>>,
): { changes: Record<string, unknown>; invalid: string[]; masked: string[] } {
  const changes: Record<string, unknown> = {};
  const invalid: string[] = [];
  const masked: string[] = [];
  for (const v of values) {
    if (!v.editable || !(v.name in drafts)) continue;
    if (isSopValueMasked(v.value) && drafts[v.name] === "") continue;
    // 수정 칸은 원래 값을 글로 채워 두므로 그 글 그대로면 바꾼 것이 아니다. 값이 없던 항목(null)은
    // 빈 칸으로 시작하는데, 이 비교가 없으면 손대지 않아도 빈 문자열로 덮어쓴다.
    if (!isSopValueMasked(v.value) && drafts[v.name] === formatSopValue(v.value)) continue;
    const parsed = parseSopEditedValue(sopValueEditKind(v.value), drafts[v.name]);
    if (!parsed.ok) {
      invalid.push(v.name);
      continue;
    }
    if (isSopValueMasked(parsed.value)) {
      masked.push(v.name);
      continue;
    }
    if (JSON.stringify(parsed.value) !== JSON.stringify(v.value ?? null)) {
      changes[v.name] = parsed.value;
    }
  }
  return { changes, invalid, masked };
}
