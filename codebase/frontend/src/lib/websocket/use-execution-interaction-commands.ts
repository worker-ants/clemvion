"use client";

import { useCallback } from "react";
import axios from "axios";
import { toast } from "sonner";
import { getWsClient } from "./ws-client";
import type { WsClient } from "./ws-client";
import {
  captureSentGraphForm,
  captureSentPromptReply,
  useExecutionStore,
  type ConversationItem,
  type NodeResult,
  type PromptInputs,
  type SentGraphForm,
  type SentPromptReply,
} from "../stores/execution-store";
import { executionsApi } from "../api/executions";
import {
  extractApiCode,
  extractApiDetails,
  type ApiErrorBody,
} from "../api/errors";
import { useT, type TFunction } from "@/lib/i18n";
import {
  getExecutionInteractionErrorI18nKey,
  getRetryLastTurnErrorI18nKey,
} from "./execution-error-codes";

/**
 * Sentinel buttonId recognised by the engine's button-interaction handler as
 * "proceed without picking a concrete button" — used for link-only buttons
 * where the user explicitly presses the Continue affordance.
 */
export const CONTINUE_BUTTON_ID = "__continue__";

/**
 * 보낸 직후 넣는 항목의 turnIndex. `countedTypes` 에 든 항목 수 + 1 이다.
 *
 * 세는 대상은 항목 종류마다 다르고 의도한 차이다.
 * - 사용자 메시지(`buildOptimisticUserItem`): 대화의 사용자 메시지 순번이라 `user` 만 센다.
 * - 폼 제출(`buildOptimisticFormItem`): `presentation` 턴을 더하므로 `user` 와 `presentation` 을 함께 센다.
 *
 * 호출 시점의 store 스냅샷으로 세므로 연속으로 보내면 어긋날 수 있다. WS 응답은
 * `setConversationMessages` 로 서버 스냅샷을 덮어쓰고 저장된 대화를 붙일 때는
 * `appendStoredMessages` 가 번호를 다시 매기므로 그대로 둔다.
 */
function nextTurnIndex(
  messages: readonly ConversationItem[],
  countedTypes: readonly ConversationItem["type"][],
): number {
  return messages.filter((m) => countedTypes.includes(m.type)).length + 1;
}

/**
 * 보낸 직후 넣는 사용자 메시지 항목. `sendMessage` 와 SOP 확인 카드 응답(`submitForm` 의
 * `optimisticUserText`)이 쓴다.
 *
 * 이 로컬 항목은 backend 의 `execution.user_message` echo(서버 receivedAt)와 dedup 키가 다르다.
 * `optimisticPending` 으로 표시해 echo 핸들러(`appendOptimisticUserMessage`)가 또 넣지 않고 이
 * 항목을 맞추게 한다(`ConversationItem.optimisticPending` 주석).
 */
function buildOptimisticUserItem(
  content: string,
  messages: readonly ConversationItem[],
): ConversationItem {
  return {
    type: "user",
    content,
    turnIndex: nextTurnIndex(messages, ["user"]),
    timestamp: new Date().toISOString(),
    optimisticPending: true,
  };
}

/** 보낸 직후 넣는 폼 제출 항목(presentation_user 턴). 노드 이름과 종류는 기다리던 노드의 것이다. */
function buildOptimisticFormItem(
  formData: Record<string, unknown>,
  messages: readonly ConversationItem[],
  waitingNode: NodeResult | undefined,
): ConversationItem {
  return {
    type: "presentation",
    content: "",
    presentation: {
      nodeLabel: waitingNode?.nodeLabel ?? "Form",
      nodeType: waitingNode?.nodeType ?? "form",
      interactionType: "form_submitted",
      data: formData,
    },
    turnIndex: nextTurnIndex(messages, ["user", "presentation"]),
    timestamp: new Date().toISOString(),
  };
}

/**
 * 재개 명령 넷(`submit_form` · `click_button` · `submit_message` · `end_conversation`)의
 * ack (`CLE-API-WS-EVENTS` 「재개 명령의 에러」). 실패하면 평면 `error` 문자열과 `errorCode` 를 싣는다.
 */
export interface ContinuationAck {
  success: boolean;
  error?: string;
  /**
   * 평면 client-safe 에러 코드 (4종 continuation 명령, `CLE-API-WS-EVENTS` 「재개 명령의 에러」). frontend 가
   * `execution-error-codes` 맵으로 localize 한다. retry 의 nested `error:{code}` 와 별개.
   */
  errorCode?: string;
}

/**
 * 마지막 턴 재시도(`retry_last_turn`)의 ack (`CLE-API-WS-EVENTS` 「마지막 턴 재시도」). 실패하면 재개
 * 명령 넷과 달리 중첩 `error: { code, message }` 를 싣는다.
 *
 * 두 ack 를 한 타입(`error?: string`)으로 두었을 때 이 객체가 `toast.error` 에 그대로
 * 넘어가 React 렌더 오류가 났고 타입 검사는 잡지 못했다(CLE-T-4BJ3KR). 나눠 두면 같은
 * 실수가 타입 오류로 드러난다. `executionId` · `nodeExecutionId` · `resumed` 도 오지만
 * 클라이언트가 읽지 않아 선언하지 않는다.
 */
export interface RetryLastTurnAck {
  success: boolean;
  error?: { code: string; message: string };
}

/**
 * ack 이벤트 이름 → ack payload 타입. `emitAndAwaitAckEvent` 가 이 표로 `onFailure` · `onSuccess`
 * 인자 타입을 정하므로 호출부가 ack 형태를 잘못 고를 수 없다.
 */
interface AckByEvent {
  "execution.form_submitted": ContinuationAck;
  "execution.click_button.ack": ContinuationAck;
  "execution.submit_message.ack": ContinuationAck;
  "execution.end_conversation.ack": ContinuationAck;
  "execution.retry_last_turn.ack": RetryLastTurnAck;
}

/**
 * continuation ack 의 (error, errorCode) 를 localized 메시지로 변환한다 (`CLE-API-WS-EVENTS` 「재개 명령의 에러」).
 * 매핑된 code 면 localized i18n 메시지, 아니면 backend 의 영문 `error` 문자열로 fallback.
 * backend 는 typed error → 고정 client-safe message, plain error → generic fallback 만
 * 보내므로 `error` 문자열 자체에 내부 정보 누출은 없다.
 */
function localizeContinuationAckError(
  t: TFunction,
  ack: ContinuationAck,
): string {
  const key = getExecutionInteractionErrorI18nKey(ack.errorCode);
  return key ? t(key) : (ack.error ?? "Unknown error");
}

/**
 * `retry_last_turn` 실패 ack 의 중첩 `error` 를 토스트 문구로 바꾼다 (`CLE-API-WS-EVENTS` 「마지막 턴 재시도」).
 * 매핑된 `code` 면 지역화 문구, 아니면 백엔드의 영문 `message`, 그것도 없으면 일반
 * 실패 문구다. ack 는 소켓에서 온 값이라 선언 타입과 다를 수 있어 `message` 는
 * 문자열일 때만 쓴다. 어느 경로든 문자열을 돌려줘 토스트에 객체가 넘어가지 않는다.
 */
function localizeRetryAckError(t: TFunction, ack: RetryLastTurnAck): string {
  const key = getRetryLastTurnErrorI18nKey(ack.error?.code);
  if (key) return t(key);
  const message: unknown = ack.error?.message;
  if (typeof message === "string" && message.trim() !== "") return message;
  return t("editor.conversation.systemErrorRetryFailed");
}

/** REST 재개 실패의 에러 코드. 응답 본문이 없으면(네트워크 오류) `undefined` 다. */
function continueRestErrorCode(err: unknown): string | undefined {
  return axios.isAxiosError<ApiErrorBody>(err) ? extractApiCode(err) : undefined;
}

/**
 * 서버가 「지금 입력 대기가 아니다」 라고 거절한 코드. 그 사이 대기가 풀렸다는 뜻이라 되살릴 카드 · 폼이 없다.
 * 같은 거절을 WS 는 `INVALID_EXECUTION_STATE`, REST 는 422 `INVALID_STATE` 로 낸다.
 */
const WS_NOT_WAITING_CODE = "INVALID_EXECUTION_STATE";
const REST_NOT_WAITING_CODE = "INVALID_STATE";

/** 제출이 실패했을 때 카드 · 폼을 되살릴지. 입력 대기가 아니라는 거절이면 되살리지 않는다. */
function isRestorableFailure(
  transport: "ws" | "rest",
  code: string | null | undefined,
): boolean {
  return (
    code !== (transport === "ws" ? WS_NOT_WAITING_CODE : REST_NOT_WAITING_CODE)
  );
}

/**
 * 보낸 제출. 실패했을 때 무엇을 되돌릴지 정한다. 카드 · 폼을 내리기 전에 담는다.
 * - `prompt`: SOP 확인 카드 · `render_form` 폼
 * - `graphForm`: 그래프 Form 노드의 폼
 * - `none`: 떠 있는 카드 · 폼 없이 보낸 제출. 되살릴 것이 없어 응답 대기 표시만 끈다
 */
type SentSubmission =
  | { kind: "prompt"; reply: SentPromptReply }
  | { kind: "graphForm"; form: SentGraphForm }
  | { kind: "none"; executionId: string | null; waitingNodeId: string | null };

function captureSubmission(
  state: ReturnType<typeof useExecutionStore.getState>,
  optimisticItem: ConversationItem,
  formData: Record<string, unknown>,
  options: SubmitFormOptions | undefined,
): SentSubmission {
  const form = captureSentGraphForm(state, optimisticItem, formData);
  if (form) return { kind: "graphForm", form };
  const reply = captureSentPromptReply(
    state,
    optimisticItem,
    options?.sopCardDrafts
      ? { sopCardDrafts: options.sopCardDrafts }
      : { formValues: formData },
  );
  if (reply) return { kind: "prompt", reply };
  const { executionId, waitingNodeId } = state;
  return { kind: "none", executionId, waitingNodeId };
}

/**
 * 제출이 실패했을 때 store 를 되돌린다. 카드 · 폼을 다시 띄웠으면 `true` 다. 토스트는 호출자가 띄운다.
 * 그 사이 다른 실행이나 다음 입력 대기로 넘어갔으면 지금 화면은 이 제출의 것이 아니므로 바꾸지 않는다.
 */
function settleFailedSubmission(
  sent: SentSubmission,
  restorable: boolean,
  fieldErrors: Record<string, string> | undefined,
): boolean {
  const store = useExecutionStore.getState();
  switch (sent.kind) {
    case "prompt":
      return store.settleFailedPromptReply(sent.reply, restorable);
    case "graphForm":
      return store.settleFailedGraphForm(sent.form, restorable, fieldErrors);
    case "none":
      if (
        store.executionId === sent.executionId &&
        store.waitingNodeId === sent.waitingNodeId
      ) {
        store.setWaitingAiResponse(false);
      }
      return false;
  }
}

/**
 * REST 400 `VALIDATION_ERROR` 의 `details`(`[{ field, message }]`)에서 제출한 그래프 Form 폼에 있는 필드의
 * 문구만 고른다. 필드 이름 → 서버가 준 문구다. 보일 문구가 없으면 `undefined` 다.
 */
function formFieldErrorsOf(
  sent: SentSubmission,
  err: unknown,
): Record<string, string> | undefined {
  if (
    sent.kind !== "graphForm" ||
    !axios.isAxiosError<ApiErrorBody>(err) ||
    extractApiCode(err) !== "VALIDATION_ERROR"
  ) {
    return undefined;
  }
  const details = extractApiDetails(err);
  const { fields } = (sent.form.formConfig ?? {}) as { fields?: unknown };
  if (!Array.isArray(details) || !Array.isArray(fields)) return undefined;
  const names = new Set(
    fields.map((f) => (f as { name?: unknown } | null)?.name),
  );
  const entries = details.flatMap((detail): [string, string][] => {
    const { field, message } = (detail ?? {}) as {
      field?: unknown;
      message?: unknown;
    };
    return typeof field === "string" &&
      names.has(field) &&
      typeof message === "string" &&
      message.trim() !== ""
      ? [[field, message]]
      : [];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/**
 * REST `POST /executions/:id/continue` 실패를 토스트 문구로 바꾼다(CLE-T-5P1ADY · CLE-T-RVMRYB).
 * 422 `INVALID_STATE` 는 WS `INVALID_EXECUTION_STATE` 와 같은 뜻이라 같은 지역화 문구를 쓴다. 역할 거부
 * (403 `EDITOR_REQUIRED` · `NOT_A_MEMBER`)도 WS ack 와 같은 문구다. 그 밖(400 · 네트워크 · 5xx · 401 · 404)은
 * 일반 실패 문구다. 400 의 필드별 문구는 토스트로 띄우지 않고 폼에 보인다(`formFieldErrorsOf`).
 */
function localizeContinueRestError(t: TFunction, err: unknown): string {
  const code = continueRestErrorCode(err);
  if (code === REST_NOT_WAITING_CODE) {
    return t("executions.interactionError.invalidState");
  }
  const key = getExecutionInteractionErrorI18nKey(code);
  return t(key ?? "executions.interactionError.internalError");
}

/** 입력 대기 명령을 보낼 실행과 소켓. 소켓이 끊겨 있으면 `ws` 가 `null` 이다. */
interface CommandTarget {
  executionId: string;
  ws: WsClient | null;
}

/**
 * 입력 대기 명령의 전송 가드. 연결 여부는 여기서만 본다. 실행 ID 가 없으면 `null` 이다.
 * 폼은 `ws` 가 `null` 이면 REST 로 보내고, 그 밖의 명령은 `requireRealtime` 으로 막는다.
 */
function resolveCommandTarget(
  executionId: string | null | undefined,
): CommandTarget | null {
  if (!executionId) return null;
  const ws = getWsClient();
  return { executionId, ws: ws.isConnected() ? ws : null };
}

/**
 * 버튼 · 대화 · 재시도 명령의 공통 가드. 실행 ID 가 있고 소켓이 이어져 있을 때만 보낼 대상을
 * 돌려준다. 실행 ID 가 없으면 조용히 `null`, 소켓이 끊겼으면 안내 토스트와 `null` 이다
 * (CLE-T-5P1ADY). 이 명령들에는 REST 경로가 없다. 끊긴 채 보내면 Socket.IO 가 재연결까지
 * 버퍼에 쌓아 두므로 사용자는 보냈는지 알 수 없다.
 */
function requireRealtime(
  executionId: string | null | undefined,
  t: TFunction,
): { executionId: string; ws: WsClient } | null {
  const target = resolveCommandTarget(executionId);
  if (!target) return null;
  if (!target.ws) {
    toast.error(t("executions.realtimeRequiredForInput"));
    return null;
  }
  return { executionId: target.executionId, ws: target.ws };
}

/**
 * Emit a command and listen for its ack event exactly once. The gateway
 * replies with `{ event, data: { success, ... } }` — NestJS surfaces this
 * to the client as `socket.on(event, data)`, not as a Socket.IO ack callback,
 * so we attach a one-shot listener. The ack payload type follows the ack
 * event name (`AckByEvent`).
 *
 * Each interaction command is gated by the user (one in-flight at a time —
 * the UI disables further input until the AI response arrives), so a single
 * one-shot ack listener is enough to match the latest emit.
 *
 * `onSuccess` 는 `success: true` ack 에서만 부른다. 지금은 마지막 턴 재시도만 쓴다.
 *
 * Socket.IO 내장 `Socket#emitWithAck` 와 다르다. 내장은 ack callback 을 기다리지만 이 헬퍼는
 * ack 이벤트를 기다린다. 이름이 같아 헷갈려서 옛 이름 `emitWithAck` 에서 바꿨다(NERV Task CLE-T-7MBBA7).
 */
function emitAndAwaitAckEvent<E extends keyof AckByEvent>(
  ws: WsClient,
  event: string,
  data: unknown,
  ackEvent: E,
  onFailure: (ack: AckByEvent[E]) => void,
  onSuccess?: (ack: AckByEvent[E]) => void,
): void {
  ws.once(ackEvent, (...args: unknown[]) => {
    const response = args[0] as AckByEvent[E] | undefined;
    if (response && response.success === false) {
      onFailure(response);
    } else if (response?.success === true) {
      onSuccess?.(response);
    }
  });
  ws.emit(event, data);
}

export interface SubmitFormOptions {
  /** 폼 제출 항목 대신 넣을 사용자 메시지 문구 */
  optimisticUserText?: string;
  /** SOP 확인 카드 응답이면 그때 열려 있던 수정 칸의 글. 실패해 카드를 다시 띄울 때 채운다 */
  sopCardDrafts?: PromptInputs["sopCardDrafts"];
}

export interface ExecutionInteractionCommands {
  /**
   * Submit a form waiting node's filled values and resume the execution.
   *
   * Side effects (optimistic UI):
   * 1. `addConversationMessage` — presentation_user turn (interactionType:
   *    'form_submitted') 을 chat thread 에 즉시 추가. WS 응답의 authoritative
   *    snapshot 이 도착하면 setConversationMessages 가 덮어씀 (dedup 자연 처리).
   * 2. `setWaitingAiResponse(true)` — AI 응답 인디케이터 활성.
   * 3. WS emit `execution.submit_form` → ack event `execution.form_submitted`.
   *    ack 실패 시 `localizeContinuationAckError` 로 지역화한 문구를 `toast.error` 로 표시.
   *
   * 소켓이 끊겨 있으면 3 대신 REST `POST /executions/:id/continue` 로 보낸다(CLE-T-5P1ADY). 1 · 2 는 같다.
   *
   * 실패하면 1 의 항목을 빼고 카드 · 폼을 고치던 값과 함께 다시 띄운다(CLE-EXEC-PREVIEW-STORE 「보낸 카드 응답과
   * 폼이 실패했을 때」). SOP 확인 카드 · `render_form` 폼은 `settleFailedPromptReply`, 그래프 Form 노드의 폼은
   * `settleFailedGraphForm` 이 한다. 실행이 더는 입력 대기가 아니라는 실패(WS `INVALID_EXECUTION_STATE` · REST
   * `INVALID_STATE`)면 다시 띄우지 않고 2 만 끈다. 그래프 Form 을 REST 로 냈다가 받은 400 `VALIDATION_ERROR` 에
   * 폼의 필드별 문구가 있으면 토스트 대신 그 필드에 보인다.
   *
   * 보냈으면 `true`, 실행 ID 가 없어 보내지 않았으면 `false` 다.
   *
   * 호출 순서: 호출자는 `true` 를 받은 뒤 카드 · 폼을 내린다. 되살릴 값은 이 함수가 내리기 전에 담는다.
   * 이미 내린 뒤에 부르면 되살릴 것이 없어 실패해도 응답 대기 표시만 끈다.
   *
   * `options.optimisticUserText` 를 주면 1 의 폼 제출 항목 대신 그 문구의 사용자 메시지를 넣는다.
   * SOP 확인 카드 응답이 쓴다. 서버는 카드 응답을 버튼 문구(확정 · 취소 · 수정)의 사용자 턴으로 남기고
   * `execution.user_message` 를 보내지 않으므로 이 항목은 다음 대화 이벤트가 덮거나 저장된 대화의 같은
   * 턴과 짝지을 때까지 낙관적 항목(`optimisticPending`)으로 둔다(CLE-NODE-SOP-CARD 「응답」). 화면 언어의
   * 문구라 저장된 글과 다를 수 있어서 카드 응답이라고 표시한다(`viaCard`).
   */
  submitForm: (
    formData: Record<string, unknown>,
    options?: SubmitFormOptions,
  ) => boolean;
  /**
   * Click a specific port-type button in a waiting buttons node.
   * 아래 넷과 같이 소켓이 끊겨 있으면 보내지 않고 안내 토스트를 띄운다(`requireRealtime`).
   * 보냈으면 `true` 다. 호출자는 `false` 면 입력 대기 표시를 풀지 않는다.
   */
  clickButton: (buttonId: string) => boolean;
  /** Bypass a buttons-waiting node using the `__continue__` sentinel. */
  clickContinue: () => boolean;
  /**
   * Append a user message and emit it to a live AI conversation node.
   * 보내지 않았으면(`false`) 메시지 항목도 응답 대기 표시도 남기지 않는다. 입력창은 글을 지우지 않는다.
   */
  sendMessage: (nodeId: string, message: string) => boolean;
  /** Gracefully terminate a live AI conversation node. */
  endConversation: (nodeId: string) => boolean;
  /**
   * Re-enter a multi-turn AI Agent node that ended with retryable error by
   * spawning a new NodeExecution row from the persisted `_retryState`.
   *
   * SoT: `CLE-API-WS-EVENTS` 「마지막 턴 재시도」 + CLE-EXEC-PREVIEW CT-S11.
   *
   * Distinct from workflow Re-run (§13 replay-rerun) — this stays inside
   * the same Execution and only re-attempts the last failed LLM turn.
   *
   * On failure the ack carries a nested `error: { code, message }`. The codes
   * in the `CLE-API-WS-EVENTS` retry table map to localized toasts, an unmapped
   * code falls back to the backend `message`, then to a generic "retry failed"
   * string.
   *
   * 성공 ack 면 store 에 재시도 대기를 남긴다(`markLastTurnRetryPending`). 실행은 재시도
   * 턴이 끝날 때까지 `failed` 라서 REST 폴링 대체 경로가 이 표시를 보고 폴링을 다시 켠다
   * (CLE-T-GKVH1B). ack 전에 store 가 다른 실행으로 바뀌었으면 남기지 않는다.
   */
  retryLastTurn: (nodeExecutionId: string) => boolean;
}

/**
 * Wraps WebSocket commands used to resume a `waiting_for_input` execution.
 * Also updates the conversation store for AI chat so the user's own message
 * appears immediately, mirroring how the editor's run-results drawer behaves.
 *
 * `onCommandFailed` 는 보낸 명령이 실패해 답할 곳이 화면에서 내려간 채로 남았을 때 부른다(WS 실패 ack, REST 제출
 * 실패). 제출한 카드 · 폼을 바로 다시 띄웠으면 부르지 않는다. 보내지 않은 명령에서도 부르지 않는다.
 */
export function useExecutionInteractionCommands(
  executionId: string | null,
  onCommandFailed?: () => void,
): ExecutionInteractionCommands {
  const addConversationMessage = useExecutionStore(
    (s) => s.addConversationMessage,
  );
  const setWaitingAiResponse = useExecutionStore((s) => s.setWaitingAiResponse);
  const t = useT();

  const submitForm = useCallback(
    (formData: Record<string, unknown>, options?: SubmitFormOptions) => {
      const target = resolveCommandTarget(executionId);
      if (!target) return false;
      // 사용자 보고 (2026-05-23): "form submit 후 정상 동작 안 함" — root cause
      // 한 갈래는 `sendMessage` 와 달리 submitForm 이 optimistic UI 를 갱신하지
      // 않아 form 만 사라지고 0 frame visual feedback 이 없는 점. spec/4-nodes/
      // 6-presentation/0-common.md §Rationale (form submission wire format
      // wrap) — frontend 도 `sendMessage` 와 평행 패턴으로 (1) presentation_user
      // 임시 turn 을 chat 에 추가 (2) AI 응답 대기 인디케이터 활성화.
      // 백엔드의 authoritative presentation_user push 가 WS 로 도착하면
      // setConversationMessages 가 thread snapshot 으로 덮어쓴다 (dedup
      // 자연 발생, use-execution-events.ts §threadTurns).
      // W9 (SUMMARY): sendMessage 는 `const { conversationMessages }` 만 구조
      // 분해하지만, submitForm 은 waitingNodeId + nodeResults 도 필요 (form 노드
      // 메타를 presentation turn 에 채우기 위해). 의도적 패턴 차이 — 불일치 아님.
      const sentState = useExecutionStore.getState();
      const { conversationMessages, waitingNodeId, nodeResults } = sentState;
      const waitingNode = waitingNodeId
        ? nodeResults.find((n) => n.nodeId === waitingNodeId)
        : undefined;
      const optimisticUserText = options?.optimisticUserText;
      const optimisticItem =
        optimisticUserText !== undefined
          ? {
              ...buildOptimisticUserItem(optimisticUserText, conversationMessages),
              viaCard: true,
            }
          : buildOptimisticFormItem(formData, conversationMessages, waitingNode);
      // 호출자는 이 함수가 `true` 를 돌려준 뒤 카드 · 폼을 내린다. 내리기 전 값을 여기서 담는다.
      const sent = captureSubmission(
        sentState,
        optimisticItem,
        formData,
        options,
      );
      const handleFailure = (
        restorable: boolean,
        message: string,
        fieldErrors?: Record<string, string>,
      ) => {
        const restored = settleFailedSubmission(sent, restorable, fieldErrors);
        if (!restored) onCommandFailed?.();
        // 필드별 문구가 폼에 보이면 같은 내용을 토스트로 또 띄우지 않는다.
        if (!restored || !fieldErrors) toast.error(message);
      };
      addConversationMessage(optimisticItem);
      setWaitingAiResponse(true);
      if (!target.ws) {
        // 실시간 연결이 끊긴 동안은 REST 로 보낸다(CLE-T-5P1ADY). 성공 응답은 접수만 뜻하므로 store 는 건드리지
        // 않는다. 이어 진행된 상태는 폴링 응답이 `applyExecutionSnapshot` 으로 넣는다.
        executionsApi
          .continueExecution(target.executionId, formData)
          .catch((err: unknown) =>
            handleFailure(
              isRestorableFailure("rest", continueRestErrorCode(err)),
              localizeContinueRestError(t, err),
              formFieldErrorsOf(sent, err),
            ),
          );
        return true;
      }
      emitAndAwaitAckEvent(
        target.ws,
        "execution.submit_form",
        { executionId: target.executionId, formData },
        "execution.form_submitted",
        (ack) =>
          handleFailure(
            isRestorableFailure("ws", ack.errorCode),
            localizeContinuationAckError(t, ack),
          ),
      );
      return true;
    },
    [
      executionId,
      addConversationMessage,
      setWaitingAiResponse,
      onCommandFailed,
      t,
    ],
  );

  const clickButton = useCallback(
    (buttonId: string) => {
      const target = requireRealtime(executionId, t);
      if (!target) return false;
      emitAndAwaitAckEvent(
        target.ws,
        "execution.click_button",
        { executionId: target.executionId, buttonId },
        "execution.click_button.ack",
        (ack) => {
          onCommandFailed?.();
          toast.error(localizeContinuationAckError(t, ack));
        },
      );
      return true;
    },
    [executionId, onCommandFailed, t],
  );

  const clickContinue = useCallback(() => {
    const target = requireRealtime(executionId, t);
    if (!target) return false;
    emitAndAwaitAckEvent(
      target.ws,
      "execution.click_button",
      { executionId: target.executionId, buttonId: CONTINUE_BUTTON_ID },
      "execution.click_button.ack",
      (ack) => {
        onCommandFailed?.();
        toast.error(localizeContinuationAckError(t, ack));
      },
    );
    return true;
  }, [executionId, onCommandFailed, t]);

  const sendMessage = useCallback(
    (nodeId: string, message: string) => {
      const target = requireRealtime(executionId, t);
      if (!target) return false;
      const { conversationMessages } = useExecutionStore.getState();
      addConversationMessage(
        buildOptimisticUserItem(message, conversationMessages),
      );
      setWaitingAiResponse(true);
      emitAndAwaitAckEvent(
        target.ws,
        "execution.submit_message",
        { executionId: target.executionId, nodeId, message },
        "execution.submit_message.ack",
        (ack) => {
          // Server rejected the message (oversize / no pending continuation /
          // not authorised). Release the "AI is responding" indicator so the
          // user can retry instead of staring at a frozen spinner.
          setWaitingAiResponse(false);
          onCommandFailed?.();
          toast.error(localizeContinuationAckError(t, ack));
        },
      );
      return true;
    },
    [
      executionId,
      addConversationMessage,
      setWaitingAiResponse,
      onCommandFailed,
      t,
    ],
  );

  const endConversation = useCallback(
    (nodeId: string) => {
      const target = requireRealtime(executionId, t);
      if (!target) return false;
      emitAndAwaitAckEvent(
        target.ws,
        "execution.end_conversation",
        { executionId: target.executionId, nodeId },
        "execution.end_conversation.ack",
        (ack) => {
          onCommandFailed?.();
          toast.error(localizeContinuationAckError(t, ack));
        },
      );
      return true;
    },
    [executionId, onCommandFailed, t],
  );

  const retryLastTurn = useCallback(
    (nodeExecutionId: string) => {
      const target = requireRealtime(executionId, t);
      if (!target) return false;
      // optimistic — user 가 [다시 시도] 를 누르는 순간 spinner 노출.
      // ack 실패 시 release.
      setWaitingAiResponse(true);
      emitAndAwaitAckEvent(
        target.ws,
        "execution.retry_last_turn",
        { executionId: target.executionId, nodeExecutionId },
        "execution.retry_last_turn.ack",
        (ack) => {
          setWaitingAiResponse(false);
          onCommandFailed?.();
          toast.error(localizeRetryAckError(t, ack));
        },
        () => {
          const store = useExecutionStore.getState();
          if (store.executionId !== target.executionId) return;
          store.markLastTurnRetryPending(nodeExecutionId);
        },
      );
      return true;
    },
    [executionId, setWaitingAiResponse, onCommandFailed, t],
  );

  return {
    submitForm,
    clickButton,
    clickContinue,
    sendMessage,
    endConversation,
    retryLastTurn,
  };
}
