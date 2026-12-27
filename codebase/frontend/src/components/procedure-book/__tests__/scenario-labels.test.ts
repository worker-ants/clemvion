import { describe, expect, it } from "vitest";
import {
  SOP_SCENARIO_CASE_STATUSES,
  SOP_SCENARIO_HANDOFF_REASONS,
  SOP_SCENARIO_TURN_ENDS,
  SOP_SCENARIO_VALUE_SOURCES,
} from "@/lib/api/sop-scenarios";
import {
  caseStatusLabel,
  handoffReasonLabel,
  valueSourceLabel,
} from "@/components/editor/run-results/sop-trace/sop-trace-labels";
import { translate, type TFunction } from "@/lib/i18n";
import { failureText, turnEndLabel, turnInputText } from "../scenario-labels";

const t: TFunction = (key, params) => translate("ko", key, params);

describe("고를 수 있는 값의 이름", () => {
  it.each([
    ["턴이 끝난 모양", SOP_SCENARIO_TURN_ENDS, turnEndLabel],
    ["요청 건 상태", SOP_SCENARIO_CASE_STATUSES, caseStatusLabel],
    ["넘긴 이유", SOP_SCENARIO_HANDOFF_REASONS, handoffReasonLabel],
    ["값의 출처", SOP_SCENARIO_VALUE_SOURCES, valueSourceLabel],
  ] as const)("%s 는 모두 화면 말이 있다", (_name, values, label) => {
    for (const value of values) expect(label(t, value)).not.toBe(value);
  });
});

describe("turnInputText", () => {
  it("메시지는 그대로, 응답은 무엇에 답했는지 함께 보인다", () => {
    expect(turnInputText(t, { kind: "message", text: "취소해 주세요" })).toBe("취소해 주세요");
    expect(turnInputText(t, { kind: "choose", procedureId: "cancel" })).toContain("cancel");
    expect(turnInputText(t, { kind: "confirm", concept: "order-cancel" })).toContain("order-cancel");
  });
});

describe("failureText", () => {
  it.each([
    [
      { path: "turnEnd", expected: "awaiting_confirm", actual: "asking" },
      { label: "턴 결과", values: { expected: "확인 카드 응답 대기", actual: "되묻는 중" } },
    ],
    [
      { path: "cases[1].asks", expected: ["주문번호"], actual: [] },
      { label: "요청 건 2 · 되묻는 값", values: { expected: "주문번호", actual: "없음" } },
    ],
    [
      { path: "cases[0].procedure", expected: null, actual: "cancel" },
      { label: "요청 건 1 · 절차", values: { expected: "없음", actual: "cancel" } },
    ],
    [
      { path: "cases[0].pendingAction.toolContractId", expected: "cancel-order", actual: undefined },
      { label: "요청 건 1 · 확인 카드의 도구", values: { expected: "cancel-order", actual: "없음" } },
    ],
    [
      { path: "cases[0].collected.동의.value", expected: false, actual: true },
      { label: "요청 건 1 · 받은 값 · 동의", values: { expected: "아니요", actual: "예" } },
    ],
    [
      { path: "cases[0].collected.주문번호", expected: {}, actual: undefined },
      { label: "요청 건 1 · 받은 값 · 주문번호", values: { expected: "아무 값", actual: "없음" } },
    ],
    [
      { path: "cases[0].collected.주문번호", expected: { value: "A-1", source: "user" }, actual: undefined },
      { label: "요청 건 1 · 받은 값 · 주문번호", values: { expected: "A-1 · 고객 입력", actual: "없음" } },
    ],
    [
      { path: "conceptNone", expected: true, actual: false },
      { label: "맞는 개념", values: { expected: "없음", actual: "있음" } },
    ],
    [
      { path: "decision.option", expected: "cancel", actual: ["return", "exchange"] },
      { label: "선택지에서 고를 절차", values: { expected: "cancel", actual: "return, exchange" } },
    ],
    [
      { path: "decision.option", expected: "cancel", actual: [] },
      { label: "선택지에서 고를 절차", values: { expected: "cancel", actual: "없음" } },
    ],
    [
      { path: "decision.case", expected: "order-cancel", actual: ["order-return", "NONE"] },
      { label: "응답할 요청 건", values: { expected: "order-cancel", actual: "order-return, (맞는 개념 없음)" } },
    ],
    [
      { path: "decision.case", expected: null, actual: [] },
      { label: "응답할 요청 건", values: { expected: "(첫 요청 건)", actual: "없음" } },
    ],
    [
      { path: "decision.pendingAction", expected: "확인 카드", actual: "asking" },
      { label: "응답할 확인 카드", values: { expected: "확인 카드", actual: "되묻는 중" } },
    ],
    [
      { path: "newItem.part", expected: "a", actual: "b" },
      { label: "newItem.part", values: { expected: "a", actual: "b" } },
    ],
  ])("%j 를 화면 말로 바꾼다", (failure, text) => {
    expect(failureText(t, failure)).toEqual(text);
  });

  // 서버가 준 문장은 언어가 하나뿐이라 화면 문구로 바꾼다.
  it("확인 카드 없이 부른 도구와 못 찾은 요청 건은 문장으로만 알린다", () => {
    expect(failureText(t, { path: "confirm", expected: "서버의 문장", actual: ["cancel-order"] })).toEqual({
      label: "확인 카드를 거치지 않고 상태를 바꾸는 도구를 불렀어요",
      values: null,
    });
    expect(failureText(t, { path: "cases[1]", expected: "order-cancel", actual: [] }).values).toBeNull();
  });

  it("영어 화면에는 서버가 한국어로 준 확인 카드 기대를 그대로 보이지 않는다", () => {
    const en: TFunction = (key, params) => translate("en", key, params);
    const { label, values } = failureText(en, {
      path: "decision.pendingAction",
      expected: "확인 카드",
      actual: "asking",
    });
    expect([label, values!.expected, values!.actual].join(" ")).not.toMatch(/[가-힣]|decision/);
  });
});
