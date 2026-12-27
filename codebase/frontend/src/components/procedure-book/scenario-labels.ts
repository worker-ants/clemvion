import {
  caseStatusLabel,
  handoffReasonLabel,
  valueSourceLabel,
} from "@/components/editor/run-results/sop-trace/sop-trace-labels";
import type { TFunction } from "@/lib/i18n";
import {
  SOP_SCENARIO_TURN_ENDS,
  type SopScenarioResultStatus,
  type SopScenarioTarget,
  type SopScenarioTurnInput,
} from "@/lib/api/sop-scenarios";
import { isRecord } from "./definition-model";
import { readFailurePath } from "./scenario-model";

/** 턴 결과의 화면 문구. 서버가 새 값을 더했으면 원래 값을 그대로 보인다. */
export function turnEndLabel(t: TFunction, value: string): string {
  const known = SOP_SCENARIO_TURN_ENDS.find((item) => item === value);
  return known ? t(`procedureBooks.scenarios.turnEnd.${known}`) : value;
}

export function targetLabel(t: TFunction, target: SopScenarioTarget): string {
  return target.kind === "draft"
    ? t("procedureBooks.scenarios.target.draft", { revision: target.draftRevision })
    : t("procedureBooks.scenarios.target.version", { version: target.version });
}

/** 고객이 한 일을 한 줄로 쓴 것. 메시지면 메시지 그대로다. */
export function turnInputText(t: TFunction, input: SopScenarioTurnInput): string {
  if (input.kind === "message") return input.text;
  const target = input.kind === "choose" ? input.procedureId : input.concept;
  const label = t(`procedureBooks.scenarios.turns.kinds.${input.kind}`);
  return target ? `${label} · ${target}` : label;
}

export const RESULT_STATUS_VARIANT = {
  pending: "outline",
  running: "warning",
  passed: "success",
  failed: "destructive",
  unjudged: "outline",
  skipped: "outline",
} as const satisfies Record<SopScenarioResultStatus, string>;

/** 기대와 다른 항목 하나의 화면 문구 */
export interface FailureText {
  label: string;
  /** 견준 값. 항목 자체가 문장이면 없다. */
  values: { expected: string; actual: string } | null;
}

/** 항목 이름이 기대 칸의 이름과 같은 것 */
const EXPECT_FIELDS = [
  "turnEnd",
  "conceptNone",
  "noToolCalls",
  "procedure",
  "status",
  "asks",
  "options",
  "handoff",
  "collected",
] as const;

/** 맞는 개념이 없는 요청 건의 개념 ID. 서버의 `NONE_CONCEPT_ID` 와 같다. */
const NONE_CONCEPT = "NONE";

/**
 * 카드나 선택지에 응답하지 못한 턴의 문구. 경로는 서버의 `sopDecisionInput` 과 시나리오 테스트의 `turnInput` 이 낸다.
 * 이 턴은 돌지 않아서 기대에 적은 항목과 견준 것이 아니다.
 */
function decisionFailureText(
  t: TFunction,
  { path, expected, actual }: { path: string; expected?: unknown; actual?: unknown },
): FailureText | null {
  const show = (value: unknown) => valueText(t, path, null, value);
  if (path === "decision.option") {
    return {
      label: t("procedureBooks.scenarios.result.decision.option"),
      values: { expected: show(expected), actual: show(actual) },
    };
  }
  if (path === "decision.case") {
    const concept = (value: unknown) =>
      value === null || value === NONE_CONCEPT ? t("procedureBooks.scenarios.expect.noConcept") : value;
    return {
      label: t("procedureBooks.scenarios.result.decision.case"),
      values: {
        // 개념을 고르지 않은 응답은 첫 요청 건에 답한다.
        expected: expected === null ? t("procedureBooks.scenarios.turns.firstCase") : show(expected),
        actual: show(Array.isArray(actual) ? actual.map(concept) : actual),
      },
    };
  }
  if (path === "decision.pendingAction") {
    return {
      label: t("procedureBooks.scenarios.result.decision.pendingAction"),
      values: {
        // 서버는 기대를 한국어 문장 하나로 보낸다. 화면 언어에 맞춰 바꾼다.
        expected: t("procedureBooks.scenarios.result.decision.card"),
        actual: typeof actual === "string" ? caseStatusLabel(t, actual) : show(actual),
      },
    };
  }
  return null;
}

/**
 * 판정이 돌려준 `cases[0].asks` 같은 경로를 화면 문구로 바꾼다. 모르는 항목은 경로를 그대로 보인다.
 * 확인 카드 없이 상태를 바꾼 것(`confirm`)은 기대에 적는 항목이 아니라 문장으로만 알린다.
 */
export function failureText(
  t: TFunction,
  failure: { path: string; expected?: unknown; actual?: unknown },
): FailureText {
  const decision = decisionFailureText(t, failure);
  if (decision) return decision;
  const { caseIndex, field, name, part } = readFailurePath(failure.path);
  if (field === "confirm") return { label: t("procedureBooks.scenarios.result.confirmSkipped"), values: null };
  if (field === "case") {
    return { label: t("procedureBooks.scenarios.result.caseMissing", { n: (caseIndex ?? 0) + 1 }), values: null };
  }
  const item = field === "pendingAction.toolContractId" ? "pendingAction" : EXPECT_FIELDS.find((key) => key === field);
  const parts = [
    caseIndex === null ? null : t("procedureBooks.scenarios.result.case", { n: caseIndex + 1 }),
    item ? t(`procedureBooks.scenarios.expect.${item}`) : field,
    name,
  ];
  const show = (value: unknown) => valueText(t, field, part, value);
  return {
    label: parts.filter((text) => text !== null).join(" · "),
    values: { expected: show(failure.expected), actual: show(failure.actual) },
  };
}

function valueText(t: TFunction, field: string, part: string | null, value: unknown): string {
  if (value === undefined || value === null || value === "") return t("procedureBooks.scenarios.result.nothing");
  if (Array.isArray(value)) {
    return value.length > 0 ? value.map(String).join(", ") : t("procedureBooks.scenarios.result.nothing");
  }
  if (field === "conceptNone") {
    return value === true
      ? t("procedureBooks.scenarios.expect.conceptNoneYes")
      : t("procedureBooks.scenarios.expect.conceptNoneNo");
  }
  if (field === "collected" && isRecord(value)) {
    // 값을 받지 못했다. 기대에 적은 값과 출처를 함께 보인다.
    const texts = [
      value.value === undefined ? null : valueText(t, field, "value", value.value),
      typeof value.source === "string" ? valueSourceLabel(t, value.source) : null,
    ].filter((text) => text !== null);
    return texts.length > 0 ? texts.join(" · ") : t("procedureBooks.scenarios.result.anyValue");
  }
  if (typeof value === "boolean") return value ? t("procedureBooks.definition.yes") : t("procedureBooks.definition.no");
  const text = isRecord(value) ? JSON.stringify(value) : String(value);
  if (field === "turnEnd") return turnEndLabel(t, text);
  if (field === "status") return caseStatusLabel(t, text);
  if (field === "handoff") return handoffReasonLabel(t, text);
  return field === "collected" && part === "source" ? valueSourceLabel(t, text) : text;
}
