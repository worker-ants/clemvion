// 위젯 상태기계 reducer. SoT: spec/7-channel-web-chat/1-widget-app §3·§3.1.
// phase: collapsed → (open) panel(transient) → booting(eager 시작) → streaming ↔ awaiting_user_message → ended.
// 워크플로우는 패널 open 시 시작한다(eager, §R6) — 첫 사용자 입력을 기다리지 않으며 firstMessage 미사용.

import type { DisplayMessage } from "./conversation";
import type { ExternalInteractionType, InteractCommand } from "./eia-types";
import { addDisplayMessage, isAnswerShown, isBeforeThread, mergeMessages, type EventOrigin } from "./message-order";

export type WidgetPhase =
  | "collapsed"
  | "panel"
  | "booting"
  | "streaming"
  | "awaiting_user_message"
  | "ended"
  // 렌더/시작 거부 — 임베드 allowlist soft 검증 실패(4-security §3-①)와 고객 식별 차단. 이유는 `BlockedReason`.
  | "blocked";

export interface PendingInteraction {
  type: ExternalInteractionType;
  config?: Record<string, unknown>;
  nodeId?: string;
}

/**
 * 자유 텍스트 입력 표면인지 판정 — `buttons`/`form` 은 선택/제출 표면이라 텍스트 입력 비대상(§R6).
 * `null`(ai_conversation 진입 전 등)도 텍스트 표면으로 본다(현행 동작 보존). allowlist 의미:
 * "텍스트 표면 = buttons/form 이 아님". use-widget(전송/큐 flush 게이팅)과 panel(Composer 활성)이
 * 같은 판정을 공유하도록 단일화한다(텍스트표면 판정 3중 중복 제거).
 */
export function isTextInputSurface(pending: PendingInteraction | null): boolean {
  return pending?.type !== "buttons" && pending?.type !== "form";
}

/**
 * 대화가 **확립된** phase 판정 — 헤더 세션 컨트롤(새 대화/대화 종료) 노출 조건(§3.1).
 * `streaming`/`awaiting_user_message` 에서만 true. `booting`(webhook POST in-flight, 세션 미persist)은
 * **제외** — 이 구간에 컨트롤을 노출하면 (a) 대화 종료가 서버 취소 명령을 못 보낸다(sessionRef null).
 * ((b) 새 대화 재클릭이 in-flight `start()` 와 겹쳐 중복 webhook 을 쏘는 문제는 이제 UI 게이팅과 무관하게
 * `newChat` single-flight coalesce 가 원천 차단한다(§R9-A, `use-conversation.ts` — booting 중 흡수). booting 제외는
 * host `resetSession` 도 UI 게이트 밖이라 UI 게이팅만으론 불충분한 걸 coalesce 로 완결한 것.) 세션이 확립된
 * 뒤(streaming = webhook 202 수신·persist 완료)에만 노출해 (a)를 차단한다(직전 start 정착 보장).
 * 대화 시작 전(`collapsed`/`panel`)·종료(`ended`)·차단(`blocked`)에서도 미노출. phase 파생 로직은 본 모듈에
 * 단일화(`isTextInputSurface` 선례) — 프레젠테이션 컴포넌트가 결과만 소비한다.
 */
export function isActiveConversationPhase(phase: WidgetPhase): boolean {
  return phase === "streaming" || phase === "awaiting_user_message";
}

export interface WidgetState {
  phase: WidgetPhase;
  /** 패널 가시성. close 해도 대화(phase)는 유지(§3.1). */
  open: boolean;
  /**
   * 위젯(런처) 가시성 — host `hide`/`show` 로 토글하는 **open/close 와 직교한 축**(§3.2).
   * `hidden` 이면 런처+패널 모두 미렌더(대화·SSE 는 유지). `blocked`(정책 거부)와 달리 host 가 복구 가능.
   */
  hidden: boolean;
  messages: DisplayMessage[];
  pending: PendingInteraction | null;
  unread: number;
  executionId?: string;
  error?: string;
  /**
   * 시작이 「지금은 받지 않는다」로 거부됐는가(REQ-WCWIDGET-057). 켜지면 패널이 catalog `error.generic` 대신
   * `error.unavailable` 을 보인다. `error` 와 함께 `ERROR` 가 세우고 다음 시작 · 복원에서 함께 지운다.
   */
  unavailable?: boolean;
  /**
   * 명령 실패 안내(catalog `error.commandFailed`)를 보일지. 명령이 실패했지만 종료가 확정되지 않았을 때
   * 켠다(REQ-WCWIDGET-053). 다음 명령을 보내거나 새 대기 표면을 받으면 끈다(REQ-WCWIDGET-056).
   */
  commandFailed?: boolean;
  /** Form 검증 실패(`400 VALIDATION_ERROR`)의 필드별 문구. 키는 `details[].field` 다(REQ-WCWIDGET-041). */
  fieldErrors?: Record<string, string>;
  /**
   * 입력창에 되돌릴 글(REQ-WCWIDGET-054). Composer 는 이 **객체가 바뀔 때** 한 번 반영한다.
   * 같은 글을 두 번 되돌려도 다시 반영되도록 문자열이 아니라 객체로 둔다.
   * `replaces` 가 있으면 입력창의 글이 그 글 그대로일 때만 바꾼다. 되돌린 글이 뒤늦게 접수되어 입력창을 비울 때
   * 쓴다. 사용자가 고쳐 쓴 글은 남긴다.
   */
  composerDraft?: { text: string; replaces?: string };
  /**
   * 응답을 확인하지 못한 채 낙관적으로 그린 사용자 메시지와 그 직전 표면. 메시지 전송이 실패하면 이 값으로
   * 되돌린다. 서버가 받았다는 신호(이 글이 실린 `execution.user_message` · 새 응답 · 새 대기 표면)나 종료가 오면
   * 지운다. 그래서 이 값이 남아 있으면 마지막 메시지가 아직 그 말풍선이다.
   * `overlaps` 는 보낼 때 앞 전송(`openSends`)이 남아 있었다는 표시다. 이때 온 응답은 앞 전송의 것일 수 있다.
   */
  unconfirmedSend?: { text: string; pending: PendingInteraction | null; localId?: string; overlaps?: true };
  /**
   * 접수 이벤트나 응답이 아직 더 올 수 있는 전송. 보낸 차례로 둔다. 새 대기 표면이 오거나 전송이 실패로 끝나도
   * 남긴다. 지우면 늦게 온 신호를 뒤에 보낸 전송의 것으로 읽는다.
   */
  openSends?: readonly OpenSend[];
  /**
   * 서버가 받은 것을 확인한 전송의 `localId`. 그 전송이 뒤늦게 실패로 끝나도 안내를 보이지 않는다
   * (REQ-WCWIDGET-053). 새 대기 표면만으로는 적지 않는다. 상태 조회로도 와서 이 전송을 받았다는 뜻이 아니다.
   */
  acceptedSends?: readonly string[];
  /** 실패해서 입력창에 되돌린 글. 실패 안내와 함께 지운다. 남아 있는 동안 그 글의 접수 이벤트가 오면 되돌리기를 취소한다. */
  restoredSend?: string;
  /**
   * 응답을 보낸 SOP 확인 카드의 키(`sopCardKey`). 그 카드의 버튼을 다음 대기 표면이 올 때까지 끈다
   * (CLE-WEBCHAT-ARCH 「SOP 확인 카드와 선택지」). 같은 카드를 서버가 다시 보이면 새 대기 표면이 지운다.
   * 카드 컴포넌트가 아니라 여기 두는 이유: 컴포넌트 상태로 두면 같은 카드를 다시 보일 때 꺼진 채 남는다.
   */
  sopCardsSent?: string[];
  /**
   * 새 대기 표면(`WAITING`)이 올 때마다 1 씩 늘어나는 세대 값. 카드 컴포넌트의 React key 에 넣는다.
   * 같은 키의 카드가 새 대기 표면으로 다시 오면 수정 모드와 입력 값을 지우고 처음 상태로 그린다.
   * 응답 실패로 버튼만 다시 켜질 때는 세대가 그대로라 수정 모드와 입력 값이 남는다.
   */
  sopWaitGen?: number;
  /**
   * 응답을 기다리는 AI 폼의 키(`pendingAiFormOf`). 폼은 응답이 올 때까지 끈 채로 남긴다. 서버는 폼 제출에 접수
   * 이벤트를 내지 않는다. 제출이 실패하면 같은 폼을 다시 켜서 입력한 값을 잃지 않게 한다.
   *
   * 메시지 전송은 응답을 기다리는 동안(`streaming`) `pending` 을 비우지만 이 값이 있으면 폼을 계속 그리려고 `pending` 을
   * 남긴다. 그래서 둘은 함께 지운다. 지우는 때는 응답(`answerArrived`), 입력 대기 종료(`INPUT_TAKEN`), 새 대기
   * (`WAITING`), 대화 종료 · 차단이다. 제출이 실패하면 이 값만 지우고 폼은 남긴다.
   */
  aiFormSent?: string;
  /**
   * 지금까지 받은 대화 스레드의 마지막 위치(`threadPosition`). 새로고침 뒤 재전송된 지난 입력 대기를 가려낸다
   * (`isPastWaiting`).
   */
  threadPosition?: number;
}

/**
 * 신호가 더 올 수 있는 전송. `status` 가 없으면 서버가 받았는지 모른다. `withdrawn` 은 실패해서 말풍선을 거둔 것이고
 * `taken` 은 접수를 확인했지만 응답이 아직 오지 않은 것이다.
 */
interface OpenSend {
  text: string;
  localId?: string;
  status?: "withdrawn" | "taken";
}

export const initialState: WidgetState = {
  phase: "collapsed",
  open: false,
  hidden: false,
  messages: [],
  pending: null,
  unread: 0,
};

/**
 * `blocked` 가 된 이유. 셋 다 위젯 안에서는 풀리지 않는다(호스트 `show` 로도 안 풀린다).
 *
 * - `origin_not_allowed`: 임베드 허용 origin 이 아니다(CLE-WEBCHAT-SECURITY-ORIGIN).
 * - `identity_required`: 임베드 설정이 `identityRequired` 인데 부팅 설정에 `identity` 가 없다(REQ-WCIDENT-033).
 * - `identity_invalid`: 시작 요청이 `401 WEBCHAT_IDENTITY_INVALID` 를 받았다(REQ-WCIDENT-034).
 *
 * 고객 식별 때문에 막혔으면 호스트가 `shutdown` 뒤 올바른 `identity` 로 다시 `boot` 한다.
 */
export type BlockedReason = "origin_not_allowed" | "identity_required" | "identity_invalid";

/**
 * 명령을 보낸 화면 요소. 명령이 실패하면 리듀서가 이 요소만 되돌린다(`COMMAND_FAILED`).
 * 보내는 쪽(`use-session-commands.ts` `sendCommand`)부터 리듀서까지 같은 객체로 넘긴다.
 */
export interface CommandOrigin {
  /** 낙관적으로 그린 말풍선의 `USER_MESSAGE.localId`. 다른 전송의 말풍선을 되돌리지 않으려고 일치할 때만 되돌린다. */
  localId?: string;
  /** 응답한 SOP 확인 카드의 키(`sopCardKey`). 그 카드의 버튼만 다시 켠다. */
  cardKey?: string;
  /** 제출한 AI 폼의 키(`pendingAiFormOf`). 응답을 기다리던 그 폼만 다시 켠다. */
  formKey?: string;
}

export type WidgetAction =
  | { type: "OPEN" }
  | { type: "CLOSE" }
  /** I11: eager 시작(§R6) — open 시 발행. userText 없음. phase → booting. */
  | { type: "START" }
  | { type: "RESTORED"; executionId: string }
  | { type: "BOOTED"; executionId: string }
  | {
      type: "WAITING";
      interaction: PendingInteraction;
      threadMessages?: DisplayMessage[];
      /** 이 대기가 실어 온 스레드의 마지막 위치(`threadPosition`). */
      threadPosition?: number;
      /** 서버가 이벤트를 낸 시각. 상태 조회로 받은 대기에는 없다. */
      at?: number;
      /** 명령 `409` 뒤 재동기화면 true. 방금 띄운 실패 안내와 필드 문구를 지우지 않는다. */
      keepCommandFeedback?: boolean;
    }
  | ({ type: "AI_MESSAGE"; text: string; presentations?: Array<Record<string, unknown>> } & EventOrigin)
  /** 표시 노드(버튼 없는 템플릿 · 캐러셀 · 표 · 차트)의 결과(`execution.message`). */
  | ({ type: "DISPLAY_MESSAGE"; presentations: Array<Record<string, unknown>> } & EventOrigin)
  /**
   * 앞의 입력 대기가 끝났다(`execution.user_message` · `execution.resumed`). 다음 대기가 올 때까지 입력을 닫는다.
   * `text` 는 서버가 받은 고객 메시지다. 시크릿처럼 보이는 부분은 가려져 보낸 글과 다를 수 있다. `resumed` 에는 없다.
   */
  | { type: "INPUT_TAKEN"; text?: string; at?: number }
  | { type: "USER_MESSAGE"; text: string; localId?: string }
  /** 명령을 보내기 직전. 지난 명령 실패 안내와 필드 문구를 지운다(REQ-WCWIDGET-056). */
  | { type: "COMMAND_SENT" }
  /** SOP 확인 카드 응답을 보내기 직전. 그 카드의 버튼을 끈다. `cardKey` 는 `sopCardKey` 값이다. */
  | { type: "SOP_CARD_SENT"; cardKey: string }
  /**
   * 종료로 확정되지 않은 명령 실패(REQ-WCWIDGET-053). `fieldErrors` 가 있으면 Form 검증 실패라 일반 안내 대신
   * 필드 문구만 보인다(REQ-WCWIDGET-041).
   */
  | {
      type: "COMMAND_FAILED";
      command: InteractCommand["command"];
      fieldErrors?: Record<string, string>;
      /** 실패한 명령을 보낸 화면 요소. 없으면 되돌릴 요소 없이 안내만 보인다. */
      origin?: CommandOrigin;
    }
  /** AI 가 띄운 폼을 제출했다. */
  | { type: "AI_FORM_SENT"; formKey: string }
  | { type: "ENDED"; reason?: string }
  | { type: "ERROR"; message: string; unavailable?: boolean }
  | { type: "BLOCKED"; reason?: BlockedReason }
  | { type: "SHOW" }
  | { type: "HIDE" }
  | { type: "NEW_CHAT" }
  /** 부팅 설정의 회원이 바뀌어 이전 회원의 대화를 버렸다(REQ-WCIDENT-030). */
  | { type: "IDENTITY_CHANGED" };

function assistantMsg(
  text: string,
  presentations: Array<Record<string, unknown>> | undefined,
  { nodeId, at }: EventOrigin,
): DisplayMessage {
  return {
    role: "assistant",
    text,
    source: "live",
    presentations: presentations?.length ? presentations : undefined,
    nodeId,
    at,
  };
}
function userMsg(text: string): DisplayMessage {
  return { role: "user", text, source: "live" };
}

export function widgetReducer(state: WidgetState, action: WidgetAction): WidgetState {
  switch (action.type) {
    case "OPEN":
      return {
        ...state,
        open: true,
        unread: 0,
        phase: state.phase === "collapsed" ? "panel" : state.phase,
      };
    case "CLOSE":
      return { ...state, open: false, phase: state.phase === "panel" ? "collapsed" : state.phase };
    case "START":
      // eager 시작(패널 open 시) — 사용자 입력/메시지 없이 execution 만 시작(§R6).
      return {
        ...state,
        phase: "booting",
        open: true,
        pending: null,
        ...CLEARED_START_ERROR,
      };
    case "RESTORED":
      // **`ended` 가드를 두지 않는다 — 복원은 서버 상태가 결정한다.**
      //
      // 한때 여기(와 `BOOTED`)에 `if (state.phase === "ended") return state;` 를 뒀다. "실패해
      // 끝난 대화가 `wc:boot` 재전송으로 되살아난다" 를 막으려던 것이다. 그 전제가 틀렸다 —
      // 이 가드가 실제로 발화할 수 있는 유일한 상황이 **spec 이 복원하라고 명시한 상황**이었다:
      //
      //   `3-auth-session.md` §3.1-3 이 storage 를 지우는 종료 경로(SSE terminal·410·404·
      //   200+terminal)는 **전부 저장 세션을 함께 지운다** → 재부팅 시 `loadSession` 이 `null` →
      //   `RESTORED` 자체가 오지 않는다. 즉 `ended` 인 채로 `RESTORED` 가 도달하려면 storage 가
      //   살아남아야 하고, 그건 비-410 명령 실패(일시적 500·네트워크 순단)뿐이다. 그리고 그
      //   경우 §3.1-2 는 "200 + running → 복원" 을 **명시적으로 요구한다**.
      //
      // 그래서 이 가드는 "부활 방지" 가 아니라 **살아있는 대화의 복원 차단**이었다.
      // (ai-review 2026-07-17 18_39_11 requirement CRITICAL — 실측 귀속)
      //
      // `WAITING` 의 `ended` 가드는 유지된다 — 그건 다른 것을 막는다(world 가 바뀐 뒤 도착한
      // **옛 세계의** stale seed. 각 case 주석 참조).
      return { ...state, ...CLEARED_START_ERROR, executionId: action.executionId, phase: "streaming", threadPosition: undefined };
    case "BOOTED":
      // `START`(→`booting`) 직후에만 오므로 `ended` 에서 도달 불가 — `RESTORED` 와 대칭으로 무가드.
      return { ...state, executionId: action.executionId, phase: "streaming", threadPosition: undefined };
    case "WAITING":
      // **종료된 대화는 입력 표면을 다시 열지 않는다** — 최후 방어선.
      //
      // 이 무조건 전이가 "종료된 위젯이 stale seed 응답으로 부활" 버그의 **직접 원인**이었다.
      // 근본 원인(호출부의 staleness 가드 누락)은 `worldGenRef` 로 고쳤지만, 그 가드는 호출부
      // 4곳이 각자 지켜야 하는 규율이라 새 호출부가 추가되면 다시 뚫릴 수 있다. 리듀서는 모든
      // 경로가 반드시 통과하는 단일 지점이므로 여기서 한 번 더 막는다(defense-in-depth).
      //
      // 대화 재개는 `ended` 를 먼저 벗어난 **뒤** WAITING 을 받는다 — `START`(→`booting`) 또는
      // `NEW_CHAT`(→`panel`). 따라서 `ended` 인 채로 도착한 WAITING 은 정의상 옛 세계의 것이다.
      //
      // **가드 범위**: `WAITING` **에만** 있다. 한때 `RESTORED`/`BOOTED` 로 확대했다가 되돌렸다 —
      // 거기선 이 가드가 spec 이 요구하는 복원을 막았다(`RESTORED` case 주석 참조). 두 축이 다르다:
      // 여기서 막는 건 "**world 가 바뀐 뒤** 도착한 옛 세계의 seed" 이고, `RESTORED` 가 나르는 건
      // "world 가 그대로인 **살아있는** 세션" 이다. `USER_MESSAGE` 도 무가드 — 실패 사례가 없어
      // 넓히지 않았다(C1 이 보여줬듯 "명백히 안전해 보이는" 가드가 영구 정지를 만들 수 있고,
      // `RESTORED` 가 바로 그 재발이었다).
      // (ai-review 2026-07-17 08_29_33 W4 / 17_36_57 documentation / 18_39_11 requirement)
      if (state.phase === "ended") return state;
      if (isPastWaiting(state, action)) return state;
      return {
        ...state,
        ...(action.keepCommandFeedback ? { unconfirmedSend: undefined } : CLEARED_COMMAND_FEEDBACK),
        ...sopCardsOnNewWaiting(state),
        aiFormSent: undefined,
        phase: "awaiting_user_message",
        pending: action.interaction,
        messages: action.threadMessages
          ? mergeMessages(state.messages, action.threadMessages)
          : state.messages,
        threadPosition: action.threadPosition ?? state.threadPosition,
      };
    case "INPUT_TAKEN":
      // 이미 받은 스레드보다 앞선 시각이면 지난 대기가 끝난 것이다. 지금 대기는 그대로 둔다.
      if (isBeforeThread(state.messages, action.at)) return state;
      if (state.phase === "awaiting_user_message" || state.aiFormSent !== undefined) {
        return { ...sendTaken(state, action.text), aiFormSent: undefined, phase: "streaming", pending: null };
      }
      return sendTaken(state, action.text);
    case "DISPLAY_MESSAGE":
      return applyDisplayMessage(state, action);
    case "AI_MESSAGE":
      if (isAnswerShown(state.messages, action)) return state;
      return answerArrived(state, [...state.messages, assistantMsg(action.text, action.presentations, action)]);
    case "USER_MESSAGE":
      return {
        ...state,
        commandFailed: undefined,
        fieldErrors: undefined,
        composerDraft: undefined,
        restoredSend: undefined,
        unconfirmedSend: {
          text: action.text,
          pending: state.pending,
          localId: action.localId,
          ...(state.openSends?.length ? { overlaps: true as const } : {}),
        },
        openSends: [...(state.openSends ?? []), { text: action.text, localId: action.localId }],
        phase: "streaming",
        pending: null,
        messages: [...state.messages, userMsg(action.text)],
      };
    case "COMMAND_SENT":
      // 지울 것이 없으면 같은 객체를 돌려줘 다시 그리지 않는다(명령마다 발행된다).
      if (!state.commandFailed && !state.fieldErrors) return state;
      return { ...state, commandFailed: undefined, fieldErrors: undefined, restoredSend: undefined };
    case "SOP_CARD_SENT":
      if (state.phase === "ended" || state.phase === "blocked") return state;
      if (state.sopCardsSent?.includes(action.cardKey)) return state;
      return { ...state, sopCardsSent: [...(state.sopCardsSent ?? []), action.cardKey] };
    case "AI_FORM_SENT":
      if (state.phase !== "awaiting_user_message") return state;
      return { ...state, phase: "streaming", aiFormSent: action.formKey };
    case "COMMAND_FAILED":
      return applyCommandFailure(state, action);
    case "ENDED":
      return { ...state, ...CLEARED_ON_CONVERSATION_END, phase: "ended", pending: null };
    case "ERROR":
      return {
        ...state,
        ...CLEARED_ON_CONVERSATION_END,
        phase: "ended",
        pending: null,
        error: action.message,
        unavailable: action.unavailable || undefined,
      };
    case "BLOCKED":
      // 임베드 허용 안 된 호스트 · 고객 식별 차단 — 위젯을 띄우지 않는다(렌더 거부 + 시작 차단).
      return {
        ...state,
        phase: "blocked",
        open: false,
        pending: null,
        aiFormSent: undefined,
        error: action.reason,
      };
    case "HIDE":
      // 위젯(런처) 자체를 페이지에서 숨김 — 대화 phase·open 은 그대로 유지(§3.2).
      return { ...state, hidden: true };
    case "SHOW":
      return { ...state, hidden: false };
    case "NEW_CHAT":
      return {
        ...initialState,
        open: true,
        phase: "panel",
      };
    case "IDENTITY_CHANGED":
      // 이전 회원의 대화를 화면에서 지운다. 패널이 열려 있으면 열린 채 두고(곧 새로 시작한다) 접혀 있으면 런처로 둔다.
      // 호스트 hide 는 호스트가 정한 것이라 유지한다. blocked 는 위젯 안에서 풀리지 않으므로 그대로 둔다.
      if (state.phase === "blocked") return state;
      return {
        ...initialState,
        hidden: state.hidden,
        open: state.open,
        phase: state.open ? "panel" : "collapsed",
      };
    default:
      return state;
  }
}

/** 다음 시작 · 복원에서 지우는 에러 안내. 남기면 되살아난 대화 위에 앞 시작의 실패 문구가 보인다. */
const CLEARED_START_ERROR = {
  error: undefined,
  unavailable: undefined,
} as const satisfies Partial<WidgetState>;

/** 종료 · 새 대기 표면에서 함께 지우는 명령 실패 표시. `composerDraft` 는 사용자 입력이라 남긴다. */
const CLEARED_COMMAND_FEEDBACK = {
  commandFailed: undefined,
  fieldErrors: undefined,
  restoredSend: undefined,
  unconfirmedSend: undefined,
} as const satisfies Partial<WidgetState>;

/*
 * SOP 확인 카드의 응답 기록(`sopCardsSent`)과 대기 세대(`sopWaitGen`)는 응답할 때(`SOP_CARD_SENT`) 말고는
 * 아래 셋으로만 바꾼다. 새 대화 · 회원 변경(`NEW_CHAT` · `IDENTITY_CHANGED`)은 `initialState` 로 돌아가 둘 다 지운다.
 * 시간이 지났다고 응답 기록을 지우지 않는다(CLE-WEBCHAT-ARCH 「SOP 확인 카드와 선택지」의 응답 뒤 버튼).
 *
 * | 때                                | sopCardsSent      | sopWaitGen |
 * | --------------------------------- | ----------------- | ---------- |
 * | 새 대기 표면(`WAITING`)           | 지운다            | 1 올린다   |
 * | 카드 응답 실패(`COMMAND_FAILED`)  | 그 카드 키만 뺀다 | 그대로     |
 * | 종료 · 에러(`ENDED` · `ERROR`)    | 지운다            | 그대로     |
 */

/**
 * 종료 · 에러에서 지우는 것. 명령 실패 표시, 확인하지 못한 전송, 응답한 카드 기록이다. 끝난 실행의 전송은 다음 실행의
 * 신호와 섞이지 않게 지운다. 종료 화면에는 카드가 없어 세대는 그대로 둔다.
 */
const CLEARED_ON_CONVERSATION_END = {
  ...CLEARED_COMMAND_FEEDBACK,
  openSends: undefined,
  sopCardsSent: undefined,
  aiFormSent: undefined,
} as const satisfies Partial<WidgetState>;

/**
 * 새 응답(AI 메시지 · 대화 끝에 붙은 표시물)을 받았다. `messages` 는 그 응답까지 넣은 목록이다.
 *
 * - 서버가 앞선 메시지를 처리한 것이라 나중에 그 명령이 실패로 끝나도 되돌리지 않는다(`sendAnswered`).
 * - 제출한 AI 폼이 있으면 그 폼의 응답이므로 폼을 지운다. 기다리는 폼이 없으면 대기 표면을 바꾸지 않는다.
 * - 패널이 닫혀 있으면 읽지 않음 수를 올린다(N4).
 */
function answerArrived(state: WidgetState, messages: DisplayMessage[]): WidgetState {
  return {
    ...state,
    ...sendAnswered(state),
    ...(state.aiFormSent === undefined ? {} : { pending: null, aiFormSent: undefined }),
    messages,
    unread: state.open ? state.unread : state.unread + 1,
  };
}

/**
 * 새 대기 표면에 맞춘 카드 상태. 서버가 같은 카드를 다시 보였으면 다시 누를 수 있게 응답 기록을 지운다.
 * 세대를 올려 카드를 처음 상태(수정 모드 · 입력 값 없음)로 다시 그린다.
 */
function sopCardsOnNewWaiting(state: WidgetState): Pick<WidgetState, "sopCardsSent" | "sopWaitGen"> {
  return { sopCardsSent: undefined, sopWaitGen: (state.sopWaitGen ?? 0) + 1 };
}

/** 응답이 실패한 카드를 응답 기록에서 뺀다. 그 카드의 버튼만 다시 켜고 세대는 그대로 둬 수정 중인 값을 남긴다. */
function sopCardsWithout(state: WidgetState, cardKey: string | undefined): Partial<Pick<WidgetState, "sopCardsSent">> {
  if (!cardKey || !state.sopCardsSent) return {};
  return { sopCardsSent: state.sopCardsSent.filter((k) => k !== cardKey) };
}

/**
 * 새 응답(AI 메시지 · 표시물)이 왔을 때 마지막 전송을 서버가 받은 것으로 바꾼다. 앞 전송이 남은 채 보냈으면 어느
 * 전송의 응답인지 알 수 없어 `acceptedSends` 에 적지 않는다. 적으면 받지 않은 메시지의 실패를 알리지 못한다.
 *
 * 접수 이벤트를 먼저 받은 전송(`taken`)은 응답까지 왔으므로 더 확인할 것이 없어 `openSends` 에서 뺀다.
 */
function sendAnswered({ unconfirmedSend: sent, openSends, acceptedSends }: WidgetState): Partial<WidgetState> {
  if (sent && !sent.overlaps) {
    return { unconfirmedSend: undefined, openSends: undefined, acceptedSends: withSend(acceptedSends, sent) };
  }
  return { unconfirmedSend: undefined, openSends: openSends?.filter((s) => s.status !== "taken") };
}

/**
 * 접수 이벤트에 실린 글로 어느 전송을 받았는지 찾는다. 서버는 입력을 받은 차례대로 알리므로 찾은 전송보다 앞서 보낸
 * 것은 목록에서 뺀다.
 *
 * 글이 다르면 바꾸지 않는다. 다른 탭의 메시지와 서버가 시크릿처럼 보이는 부분을 가린 메시지가 그렇다. 화면에 같은 글의
 * 전송이 둘 이상이면 어느 쪽인지 알 수 없어 말풍선만 확정한다. 다른 탭에서 보낸 똑같은 글은 구분하지 못한다.
 *
 * 이미 접수됐거나(`taken`) 실패해서 말풍선을 거둔(`withdrawn`) 전송은 후보가 아니다. 후보가 없으면 되돌린 글의 접수
 * 이벤트인지 본다. 후보가 하나면 응답이 아직 오지 않았으므로 그 전송을 `taken` 으로 남긴다.
 */
function sendTaken(state: WidgetState, text: string | undefined): WidgetState {
  if (text === undefined) return state;
  const { openSends = [], unconfirmedSend, acceptedSends } = state;
  const [sent, ...others] = openSends.filter((s) => s.text === text && s.status === undefined);
  if (!sent) return restoredSendTaken(state, text);
  const confirmed = { ...state, unconfirmedSend: unconfirmedSend?.text === text ? undefined : unconfirmedSend };
  if (others.length > 0) return confirmed;
  return {
    ...confirmed,
    openSends: [{ ...sent, status: "taken" }, ...openSends.slice(openSends.indexOf(sent) + 1)],
    acceptedSends: withSend(acceptedSends, sent),
  };
}

/**
 * 전송이 실패해 글을 입력창에 되돌린 뒤 그 글의 접수 이벤트가 왔으면 되돌리기를 취소한다. 말풍선을 다시 붙이고
 * 안내를 지운다. 입력창은 되돌린 글이 그대로일 때만 비운다. 안내가 이미 지워졌거나(다음 명령을 보냈거나 새 대기
 * 표면을 받았다) 다른 명령의 실패로 바뀌었으면 그대로 둔다.
 *
 * 되돌린 전송은 마지막 전송이고 서버는 받은 차례대로 알리므로 앞선 전송의 접수 이벤트는 더 오지 않는다. 그래서 응답을
 * 기다릴 전송으로 이것 하나만 남긴다. 그 명령은 이미 실패로 끝나 다시 실패하지 않으므로 `localId` 는 적지 않는다.
 */
function restoredSendTaken(state: WidgetState, text: string): WidgetState {
  if (state.restoredSend !== text) return state;
  return {
    ...state,
    commandFailed: undefined,
    restoredSend: undefined,
    openSends: [{ text, status: "taken" }],
    composerDraft: { text: "", replaces: text },
    messages: [...state.messages, userMsg(text)],
  };
}

function withSend(accepted: readonly string[] = [], { localId }: Pick<OpenSend, "localId">): readonly string[] {
  return localId === undefined ? accepted : [...accepted, localId];
}

/**
 * 종료로 확정되지 않은 명령 실패를 화면에 반영한다(CLE-WEBCHAT-WIDGET 「명령 실패」).
 *
 * `[ended]` 로 가지 않는다. 메시지 전송이 실패했을 때는 셋으로 나뉜다.
 *
 * - 서버가 받은 것을 확인한 전송이면(`acceptedSends`) 아무것도 바꾸지 않는다. 다시 보내면 같은 글이 두 번 들어간다.
 * - 그 전송이 `unconfirmedSend` 에 남아 있으면 낙관적으로 그린 말풍선을 거두고 보낸 글을 입력창에 되돌린다
 *   (REQ-WCWIDGET-054). 접수 이벤트 · 응답 · 대기 표면이 오지 않았고 뒤에 보낸 메시지도 없는 경우다.
 * - 남아 있지 않으면 말풍선을 두고 안내만 보인다.
 *
 * SOP 카드 응답이 실패했으면 그 카드의 버튼을 다시 켠다. AI 폼 제출이 실패했으면 그 폼을 다시 켠다. 폼의 응답이나
 * 다음 대기 표면을 이미 받았으면 늦게 온 실패라 아무것도 바꾸지 않는다. 이미 끝났거나 차단된 화면은 바꾸지 않는다.
 */
function applyCommandFailure(
  state: WidgetState,
  { command, fieldErrors, origin }: Extract<WidgetAction, { type: "COMMAND_FAILED" }>,
): WidgetState {
  if (state.phase === "ended" || state.phase === "blocked") return state;
  const localId = origin?.localId;
  if (localId !== undefined && state.acceptedSends?.includes(localId)) return state;
  const formKey = origin?.formKey;
  if (formKey !== undefined && state.aiFormSent !== formKey) return state;
  const next: WidgetState = {
    ...state,
    ...(formKey === undefined ? {} : { phase: "awaiting_user_message" as const, aiFormSent: undefined }),
    commandFailed: fieldErrors ? undefined : true,
    fieldErrors,
    restoredSend: undefined,
    ...sopCardsWithout(state, origin?.cardKey),
  };
  const sent = state.unconfirmedSend;
  // 슬롯은 마지막 전송 하나만 담는다. 실패한 전송이 그 전송이 아니면(겹친 전송) 말풍선을 거두지 않는다.
  if (command !== "submit_message" || !sent || sent.localId !== localId) return next;
  return {
    ...next,
    phase: "awaiting_user_message",
    pending: sent.pending,
    messages: state.messages.slice(0, -1),
    composerDraft: { text: sent.text },
    restoredSend: sent.text,
    unconfirmedSend: undefined,
    openSends: state.openSends?.map((s) => (s.localId === localId ? { ...s, status: "withdrawn" } : s)),
  };
}

/**
 * 재전송된 지난 입력 대기인지(CLE-T-JQQC4T). 이미 받은 대화보다 스레드가 짧고 시각도 앞섰을 때만 그렇다고 본다.
 *
 * 둘 중 하나로 정하지 않는 이유: 지금 대기를 지난 것으로 잘못 보면 입력창이 다시 열리지 않는다. 시각만 보면
 * 서버 사이의 시계 차이에, 위치만 보면 순번을 새로 매기는 스레드에 걸린다. 상태 조회로 받은 대기는 시각이 없어
 * 여기에 걸리지 않는다.
 */
function isPastWaiting(
  state: WidgetState,
  { threadPosition, at }: Extract<WidgetAction, { type: "WAITING" }>,
): boolean {
  if (threadPosition === undefined || state.threadPosition === undefined) return false;
  return threadPosition < state.threadPosition && isBeforeThread(state.messages, at);
}

/**
 * 표시 노드 결과를 대화에 넣는다. 자리는 `addDisplayMessage` 가 정한다.
 *
 * 맨 끝에 붙었으면 새로 온 메시지라 AI 답과 같이 다룬다. 앞선 자리에 끼웠으면 지난 메시지라 읽지 않음 수를
 * 올리지 않고 `unconfirmedSend` 도 남긴다(마지막 메시지가 여전히 그 말풍선이다).
 */
function applyDisplayMessage(
  state: WidgetState,
  action: Extract<WidgetAction, { type: "DISPLAY_MESSAGE" }>,
): WidgetState {
  const display: DisplayMessage = { ...assistantMsg("", action.presentations, action), displayOnly: true };
  const messages = addDisplayMessage(state.messages, display);
  if (messages === state.messages) return state;
  if (messages.at(-1) !== display) return { ...state, messages };
  return answerArrived(state, messages);
}
