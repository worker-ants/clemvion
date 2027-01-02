import { describe, it, expect } from "vitest";
import { pendingAiFormOf } from "./ai-form";
import { parseWaitingForInput } from "./eia-events";

const FORM_CONFIG = { title: "주문 확인", fields: [{ name: "email", label: "이메일" }] };
const TOOL_CALL = { toolCallId: "t1", formConfig: FORM_CONFIG };

describe("pendingAiFormOf", () => {
  // 대기 표면 값이 아니라 필드로 가린다. 서버가 어느 값으로 보내도 같은 폼을 그린다.
  it.each(["ai_conversation", "ai_form_render"])("%s 대기의 conversationConfig 에서 폼을 읽는다", (interactionType) => {
    const interaction = parseWaitingForInput({
      interactionType,
      waitingNodeId: "n1",
      nodeOutput: { conversationConfig: { message: "적어 주세요", pendingFormToolCall: TOOL_CALL } },
    } as Parameters<typeof parseWaitingForInput>[0]);
    expect(pendingAiFormOf(interaction)).toEqual({ key: "t1", config: FORM_CONFIG });
  });

  it("도구 호출 ID 가 없어도 폼을 그린다. 키는 빈 문자열이다", () => {
    const pending = { type: "ai_conversation" as const, config: { pendingFormToolCall: { formConfig: FORM_CONFIG } } };
    expect(pendingAiFormOf(pending)).toEqual({ key: "", config: FORM_CONFIG });
  });

  it.each([
    ["대기가 없다", null],
    ["config 가 없다", { type: "ai_conversation" as const }],
    ["폼이 없다", { type: "ai_conversation" as const, config: { message: "네" } }],
    ["폼 정의가 객체가 아니다", { type: "ai_conversation" as const, config: { pendingFormToolCall: { toolCallId: "t1", formConfig: "x" } } }],
    ["폼 노드의 대기다", { type: "form" as const, config: { pendingFormToolCall: TOOL_CALL } }],
  ])("%s → null", (_label, pending) => {
    expect(pendingAiFormOf(pending)).toBeNull();
  });
});
