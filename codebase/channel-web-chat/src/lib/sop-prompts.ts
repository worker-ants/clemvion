// SOP 에이전트 노드의 확인 카드 · 선택지 wire 파싱과 카드 응답 형식.
// 화면 규칙: CLE-WEBCHAT-ARCH 「SOP 확인 카드와 선택지」. 필드 · 응답 형식: CLE-NODE-SOP-EXEC 「확인 카드」 · 「선택지」.
//
// SOP 노드는 `ai_conversation` 대기로 오고(엔진 내부 표면 `sop_confirmation` 은 외부에서 `ai_conversation` 으로
// 합쳐진다) 카드와 선택지는 `conversationConfig.pendingConfirmations` · `pendingChoices` 에 실린다. 위젯은
// interactionType 이 아니라 이 두 필드가 있는지로 카드와 선택지를 그린다. wire 는 `unknown` 이라 모양이 맞는
// 항목만 받는다. 응답 키(caseId · actionId · version)가 맞지 않는 카드는 응답할 수 없어서 그리지 않는다.

/** 카드 응답의 결정. 「확정」 · 「취소」 · 「수정」 버튼과 하나씩 맞는다. */
export type SopCardDecision = "confirm" | "cancel" | "modify";

/** 카드 값 표의 한 줄. */
export interface SopCardValue {
  name: string;
  label: string;
  value: unknown;
  source: string;
  /** AI 가 만든 값(llm-composed · user-classified). 「AI 작성」 표시를 붙인다. */
  aiGenerated: boolean;
  /** 의미 검증에서 떨어진 값. 「확인 필요」 표시를 붙인다. */
  needsCheck: boolean;
  /** 「수정」에서 고칠 수 있는 값. */
  editable: boolean;
}

/**
 * 확인 카드 하나. 위젯이 쓰는 필드만 둔다. 필드 이름은 백엔드 `SopPendingConfirmation` 과 같다
 * (CLE-NODE-SOP-EXEC 「대기 출력」). `actionKind` · `level` · `raisedBy` 는 위젯 화면에 쓰지 않아 받지 않는다.
 */
export interface SopPendingConfirmation {
  caseId: string;
  actionId: string;
  version: number;
  procedureName: string;
  /** null 이면 「요약 없음」을 보인다. */
  summary: string | null;
  values: SopCardValue[];
}

/** 선택지 하나(요청 건 하나의 후보 절차들). */
export interface SopPendingChoice {
  caseId: string;
  options: Array<{ procedureId: string; label: string }>;
}

/** 카드를 가리키는 키 셋. 응답과 「보냄」 표시가 이 셋으로 카드를 구분한다. */
export type SopCardKeyFields = Pick<SopPendingConfirmation, "caseId" | "actionId" | "version">;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseValue(raw: unknown): SopCardValue | null {
  if (!isRecord(raw) || typeof raw.name !== "string") return null;
  return {
    name: raw.name,
    label: typeof raw.label === "string" ? raw.label : raw.name,
    value: raw.value,
    source: typeof raw.source === "string" ? raw.source : "",
    aiGenerated: raw.aiGenerated === true,
    needsCheck: raw.needsCheck === true,
    editable: raw.editable === true,
  };
}

function parseCard(raw: unknown): SopPendingConfirmation | null {
  if (!isRecord(raw)) return null;
  const { caseId, actionId, version } = raw;
  if (typeof caseId !== "string" || typeof actionId !== "string") return null;
  if (typeof version !== "number" || !Number.isFinite(version)) return null;
  const values = Array.isArray(raw.values)
    ? raw.values.map(parseValue).filter((v): v is SopCardValue => v !== null)
    : [];
  return {
    caseId,
    actionId,
    version,
    procedureName: typeof raw.procedureName === "string" ? raw.procedureName : "",
    summary: typeof raw.summary === "string" ? raw.summary : null,
    values,
  };
}

function parseChoice(raw: unknown): SopPendingChoice | null {
  if (!isRecord(raw) || typeof raw.caseId !== "string" || !Array.isArray(raw.options)) return null;
  const options = raw.options.flatMap((o) =>
    isRecord(o) && typeof o.procedureId === "string" && typeof o.label === "string" && o.label.trim() !== ""
      ? [{ procedureId: o.procedureId, label: o.label }]
      : [],
  );
  return options.length > 0 ? { caseId: raw.caseId, options } : null;
}

/** `conversationConfig.pendingConfirmations` 의 카드를 받은 순서대로 돌려준다. */
export function sopConfirmationsOf(config: Record<string, unknown> | undefined): SopPendingConfirmation[] {
  const raw = config?.pendingConfirmations;
  if (!Array.isArray(raw)) return [];
  return raw.map(parseCard).filter((c): c is SopPendingConfirmation => c !== null);
}

/** `conversationConfig.pendingChoices` 의 선택지를 받은 순서대로 돌려준다. 문구가 빈 선택지는 버린다. */
export function sopChoicesOf(config: Record<string, unknown> | undefined): SopPendingChoice[] {
  const raw = config?.pendingChoices;
  if (!Array.isArray(raw)) return [];
  return raw.map(parseChoice).filter((c): c is SopPendingChoice => c !== null);
}

/** 카드 키. 값 안에 구분자가 있어도 다른 카드와 겹치지 않게 JSON 배열로 만든다. */
export function sopCardKey(card: SopCardKeyFields): string {
  return JSON.stringify([card.caseId, card.actionId, card.version]);
}

/** 카드 응답 `data` 에서 카드 키를 다시 만든다. 카드 응답이 아닌 Form 제출이면 undefined. */
export function sopCardKeyOfFormData(data: Record<string, unknown>): string | undefined {
  const { decision, caseId, actionId, version } = data;
  if (typeof decision !== "string" || typeof caseId !== "string" || typeof actionId !== "string") return undefined;
  if (typeof version !== "number") return undefined;
  return sopCardKey({ caseId, actionId, version });
}

/**
 * 카드 응답 `submit_form` 의 `data`(WS 의 `formData`). `caseId` · `actionId` · `version` 은 누른 카드의 값을
 * 그대로 싣고 `toolCallId` 는 보내지 않는다. `changes` 는 `modify` 일 때만 싣는다(CLE-NODE-SOP-EXEC 「응답」).
 */
export function buildSopCardFormData(
  card: SopCardKeyFields,
  decision: SopCardDecision,
  changes?: Record<string, unknown>,
): Record<string, unknown> {
  const data: Record<string, unknown> = {
    decision,
    caseId: card.caseId,
    actionId: card.actionId,
    version: card.version,
  };
  if (decision === "modify" && changes) data.changes = changes;
  return data;
}

/** 값 표에 보일 글. 문자열은 그대로, 없는 값은 빈 칸, 객체 · 배열은 JSON 으로 보인다. */
export function formatSopValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

/**
 * 「수정」 입력칸의 글을 원래 값의 타입에 맞춰 바꾼다. 바꿀 수 없으면 글을 그대로 보낸다.
 * 값이 맞는지는 서버(runner)가 다시 검증한다.
 */
export function parseEditedSopValue(original: unknown, text: string): unknown {
  if (typeof original === "number") {
    const trimmed = text.trim();
    const n = Number(trimmed);
    return trimmed !== "" && Number.isFinite(n) ? n : text;
  }
  if (typeof original === "boolean") {
    if (text.trim() === "true") return true;
    if (text.trim() === "false") return false;
    return text;
  }
  if (typeof original === "object" && original !== null) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}
