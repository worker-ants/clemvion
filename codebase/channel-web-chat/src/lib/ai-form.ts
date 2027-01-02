// AI 에이전트가 `render_form` 으로 띄운 폼. 화면 규칙: CLE-WEBCHAT-WIDGET-SCREEN 「AI 폼」.
//
// 폼은 `ai_conversation` 대기의 `conversationConfig.pendingFormToolCall` 에 실린다. 엔진 안의 표면 이름은
// `ai_form_render` 이고 서버가 외부로 보낼 때 `ai_conversation` 으로 합친다. 위젯은 interactionType 이 아니라
// 이 필드가 있는지로 폼을 그린다(SOP 확인 카드와 같은 방식, `sop-prompts.ts`).

import { isTextInputSurface, type PendingInteraction } from "./widget-state";

export interface PendingAiForm {
  /** 폼을 띄운 도구 호출의 ID. 보낸 폼을 기록하고 다음 폼과 구분하는 데 쓴다. 서버가 ID 를 주지 않으면 빈 문자열이다. */
  key: string;
  /** 폼 정의(`formConfig`). Form 노드의 정의와 모양이 같다. */
  config: Record<string, unknown>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 지금 대기에 AI 가 띄운 폼. 없거나 모양이 맞지 않으면 `null`. */
export function pendingAiFormOf(pending: PendingInteraction | null): PendingAiForm | null {
  if (!pending || !isTextInputSurface(pending)) return null;
  const call = pending.config?.pendingFormToolCall;
  if (!isRecord(call) || !isRecord(call.formConfig)) return null;
  return { key: typeof call.toolCallId === "string" ? call.toolCallId : "", config: call.formConfig };
}
