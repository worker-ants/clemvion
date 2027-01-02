import { describe, it, expect } from "vitest";
import {
  widgetReducer,
  initialState,
  isActiveConversationPhase,
  isTextInputSurface,
  type WidgetAction,
  type WidgetPhase,
  type WidgetState,
} from "./widget-state";
import type { DisplayMessage } from "./conversation";

// 3곳(use-widget submitMessage·flush effect, panel Composer disabled)이 공유하는 핵심 판정 — 직접 단위 검증.
describe("isTextInputSurface — 자유 텍스트 표면 판정(§R6)", () => {
  it("ai_conversation → 텍스트 표면(true)", () => {
    expect(isTextInputSurface({ type: "ai_conversation" })).toBe(true);
  });
  it("null(ai_conversation 도달 전 과도 상태) → 텍스트 표면(true)", () => {
    expect(isTextInputSurface(null)).toBe(true);
  });
  it("buttons → 비텍스트 표면(false)", () => {
    expect(isTextInputSurface({ type: "buttons" })).toBe(false);
  });
  it("form → 비텍스트 표면(false)", () => {
    expect(isTextInputSurface({ type: "form" })).toBe(false);
  });
});

// 헤더 세션 컨트롤(새 대화/종료) 노출 게이트 — 대화 확립(streaming/awaiting) 에서만 true.
// booting 제외가 핵심(중복 webhook·미발사 cancel 차단, §2/§3.1) — WidgetPhase 7값 전수 진리표로 고정.
describe("isActiveConversationPhase — 세션 컨트롤 노출 게이트", () => {
  it.each<[WidgetPhase, boolean]>([
    ["collapsed", false],
    ["panel", false],
    ["booting", false], // webhook in-flight·세션 미확립 — 컨트롤 미노출(중복 webhook·미발사 cancel 방지)
    ["streaming", true],
    ["awaiting_user_message", true],
    ["ended", false],
    ["blocked", false],
  ])("phase=%s → %s", (phase, expected) => {
    expect(isActiveConversationPhase(phase)).toBe(expected);
  });
});

function reduce(actions: Parameters<typeof widgetReducer>[1][], from = initialState): WidgetState {
  return actions.reduce((s, a) => widgetReducer(s, a), from);
}

describe("widgetReducer", () => {
  it("OPEN: collapsed → panel, open, unread 리셋", () => {
    const s = reduce([{ type: "OPEN" }], { ...initialState, unread: 3 });
    expect(s.phase).toBe("panel");
    expect(s.open).toBe(true);
    expect(s.unread).toBe(0);
  });

  it("CLOSE: panel → collapsed(대화 phase 외엔), open=false", () => {
    const s = reduce([{ type: "OPEN" }, { type: "CLOSE" }]);
    expect(s.open).toBe(false);
    expect(s.phase).toBe("collapsed");
  });

  it("START: eager 시작(open 시) → booting, 사용자 메시지 없음(§R6)", () => {
    const s = reduce([{ type: "OPEN" }, { type: "START" }]);
    expect(s.phase).toBe("booting");
    expect(s.open).toBe(true);
    // eager 시작은 firstMessage 가 없으므로 메시지를 추가하지 않는다.
    expect(s.messages).toHaveLength(0);
  });

  it("BOOTED → streaming + executionId", () => {
    const s = reduce([
      { type: "START" },
      { type: "BOOTED", executionId: "e1" },
    ]);
    expect(s.phase).toBe("streaming");
    expect(s.executionId).toBe("e1");
  });

  it("WAITING → awaiting_user_message + pending", () => {
    const s = reduce([
      { type: "BOOTED", executionId: "e1" },
      { type: "WAITING", interaction: { type: "ai_conversation" } },
    ]);
    expect(s.phase).toBe("awaiting_user_message");
    expect(s.pending?.type).toBe("ai_conversation");
  });

  it("AI_MESSAGE: 패널 열림 → unread 증가 안 함", () => {
    const s = reduce([{ type: "OPEN" }, { type: "AI_MESSAGE", text: "응답" }]);
    expect(s.unread).toBe(0);
    expect(s.messages.at(-1)).toMatchObject({ role: "assistant", text: "응답" });
  });

  it("AI_MESSAGE: 패널 닫힘(in-flight) → unread 증가(N4)", () => {
    const s = reduce(
      [{ type: "AI_MESSAGE", text: "a" }, { type: "AI_MESSAGE", text: "b" }],
      { ...initialState, open: false },
    );
    expect(s.unread).toBe(2);
  });

  it("USER_MESSAGE: streaming + pending 해제 + 사용자 메시지", () => {
    const s = reduce([
      { type: "WAITING", interaction: { type: "ai_conversation" } },
      { type: "USER_MESSAGE", text: "질문" },
    ]);
    expect(s.phase).toBe("streaming");
    expect(s.pending).toBeNull();
    expect(s.messages.at(-1)).toMatchObject({ role: "user", text: "질문" });
  });

  // 종료 후 도착한 WAITING 은 무시한다(최후 방어선). 이 무조건 전이가 "종료된 위젯이
  // stale 응답으로 부활" 버그의 직접 원인이었다. 호출부 세대 가드가 근본 fix 지만, 리듀서는 모든
  // 경로가 통과하는 단일 지점이라 여기서도 막는다. (ai-review 2026-07-17 08_29_33 W4)
  it("ENDED 이후 WAITING → 무시(종료된 대화가 입력 표면으로 부활하지 않는다)", () => {
    const s = reduce([
      { type: "WAITING", interaction: { type: "buttons" } },
      { type: "ENDED" },
      {
        type: "WAITING",
        interaction: { type: "ai_conversation" },
        threadMessages: [{ role: "assistant", text: "유령", source: "live" }],
      },
    ]);
    expect(s.phase).toBe("ended");
    expect(s.pending).toBeNull();
    // 유령 메시지도 스레드에 섞이지 않는다.
    expect(s.messages.some((m) => m.text === "유령")).toBe(false);
  });

  // 가드가 **정당한 재개**를 막지 않는지 — `ended` 를 벗어나는 두 경로 모두 확인한다.
  // (`START` = eager 시작, `NEW_CHAT` = 대화 종료 후 새 대화라는 가장 흔한 흐름.)
  it.each<[string, Parameters<typeof widgetReducer>[1]]>([
    ["START", { type: "START" }],
    ["NEW_CHAT", { type: "NEW_CHAT" }],
  ])("%s 로 ended 를 벗어난 뒤의 WAITING 은 정상 동작(가드가 재개를 막지 않는다)", (_label, resume) => {
    const s = reduce([
      { type: "ENDED" },
      resume,
      { type: "WAITING", interaction: { type: "ai_conversation" } },
    ]);
    expect(s.phase).toBe("awaiting_user_message");
  });

  // `RESTORED`/`BOOTED` 에는 `ended` 가드를 **두지 않는다**(reducer 주석 참조). 한때 뒀다가
  // 되돌렸다 — 그 가드가 발화 가능한 유일한 상황이 spec `3-auth-session.md` §3.1-2 가 복원하라고
  // 명시한 상황(저장 세션 생존 = 비-410 실패)이었기 때문이다. 방향을 뒤집어 고정한다: 종료로
  // 보였던 대화라도 복원 정보가 도달하면 그대로 전이해야 한다(서버 상태가 결정한다).
  // (ai-review 2026-07-17 18_39_11 requirement CRITICAL)
  it.each<[string, Parameters<typeof widgetReducer>[1]]>([
    ["RESTORED", { type: "RESTORED", executionId: "e9" }],
    ["BOOTED", { type: "BOOTED", executionId: "e9" }],
  ])("%s: ended 여도 전이한다(살아있는 세션의 복원을 막지 않는다)", (_label, action) => {
    const s = reduce([{ type: "ENDED" }, action]);
    expect(s.phase).toBe("streaming");
    expect(s.executionId).toBe("e9");
  });

  it("ENDED → ended + pending 해제", () => {
    const s = reduce([
      { type: "WAITING", interaction: { type: "buttons" } },
      { type: "ENDED" },
    ]);
    expect(s.phase).toBe("ended");
    expect(s.pending).toBeNull();
  });

  it("ERROR → ended + error 메시지", () => {
    const s = widgetReducer(initialState, { type: "ERROR", message: "410" });
    expect(s.phase).toBe("ended");
    expect(s.error).toBe("410");
  });

  it("ERROR 의 unavailable 은 상태에 남고, 표시하지 않은 ERROR 는 이전 값을 지운다", () => {
    const off = widgetReducer(initialState, { type: "ERROR", message: "x", unavailable: true });
    expect(off.phase).toBe("ended");
    expect(off.unavailable).toBe(true);
    expect(widgetReducer(off, { type: "ERROR", message: "x" }).unavailable).toBeUndefined();
  });

  it.each([
    ["START", { type: "START" } as const],
    ["RESTORED", { type: "RESTORED", executionId: "e1" } as const],
    ["NEW_CHAT", { type: "NEW_CHAT" } as const],
  ])("%s 는 앞 시작의 에러 안내를 지운다", (_name, action) => {
    const off = widgetReducer(initialState, { type: "ERROR", message: "x", unavailable: true });
    const s = widgetReducer(off, action);
    expect(s.error).toBeUndefined();
    expect(s.unavailable).toBeUndefined();
  });

  it("ERROR(대기 중 pending 상태) → ended + pending 해제 + error", () => {
    // awaiting_user_message + pending 표면에서 에러가 나도 ended 로 전이하며 pending 을 비운다.
    const s = reduce([
      { type: "WAITING", interaction: { type: "buttons" } },
      { type: "ERROR", message: "network" },
    ]);
    expect(s.phase).toBe("ended");
    expect(s.pending).toBeNull();
    expect(s.error).toBe("network");
  });

  it("ended 재open: OPEN(ended 상태) → open=true, phase=ended 유지(종료 화면 재노출)", () => {
    // OPEN 은 collapsed 일 때만 panel 로 전이 — ended 는 그대로 유지해 '새 대화 시작' 화면을 다시 보여준다.
    const ended = reduce([
      { type: "WAITING", interaction: { type: "ai_conversation" } },
      { type: "ENDED" },
    ]);
    const s = widgetReducer({ ...ended, open: false }, { type: "OPEN" });
    expect(s.open).toBe(true);
    expect(s.phase).toBe("ended");
    expect(s.unread).toBe(0);
  });

  it("NEW_CHAT → 초기화 + panel open", () => {
    const prev = reduce([
      { type: "START" },
      { type: "AI_MESSAGE", text: "y" },
      { type: "ENDED" },
    ]);
    const s = widgetReducer(prev, { type: "NEW_CHAT" });
    expect(s.messages).toHaveLength(0);
    expect(s.phase).toBe("panel");
    expect(s.open).toBe(true);
  });

  it("RESTORED → streaming + executionId(새로고침 복원 N1)", () => {
    const s = widgetReducer(initialState, { type: "RESTORED", executionId: "e9" });
    expect(s.phase).toBe("streaming");
    expect(s.executionId).toBe("e9");
  });

  it("BLOCKED → phase blocked + open false(임베드 차단, 4-security §3-①)", () => {
    const opened = widgetReducer(initialState, { type: "OPEN" });
    const s = widgetReducer(opened, { type: "BLOCKED", reason: "origin_not_allowed" });
    expect(s.phase).toBe("blocked");
    expect(s.open).toBe(false);
    expect(s.error).toBe("origin_not_allowed");
  });

  it.each(["identity_required", "identity_invalid"] as const)(
    "BLOCKED(%s) → 고객 식별 차단도 같은 blocked 상태(REQ-WCIDENT-033 · 034)",
    (reason) => {
      const s = reduce([{ type: "OPEN" }, { type: "BLOCKED", reason }]);
      expect(s.phase).toBe("blocked");
      expect(s.open).toBe(false);
      expect(s.error).toBe(reason);
    },
  );

  // 회원 변경(REQ-WCIDENT-030) — 이전 회원의 대화를 화면에서 지운다. 패널이 열려 있으면 열린 채 둔다(곧 새로 시작).
  it("IDENTITY_CHANGED: 패널이 열려 있으면 대화를 비우고 panel 로 둔다", () => {
    const talking = reduce([
      { type: "OPEN" },
      { type: "START" },
      { type: "BOOTED", executionId: "e1" },
      { type: "AI_MESSAGE", text: "이전 회원의 주문 내역" },
      { type: "WAITING", interaction: { type: "ai_conversation" } },
    ]);
    const s = widgetReducer(talking, { type: "IDENTITY_CHANGED" });
    expect(s.phase).toBe("panel");
    expect(s.open).toBe(true);
    expect(s.messages).toEqual([]);
    expect(s.pending).toBeNull();
    expect(s.executionId).toBeUndefined();
  });

  it("IDENTITY_CHANGED: 패널이 접혀 있으면 collapsed 로 두고 읽지 않은 수도 지운다", () => {
    const collapsed = reduce([
      { type: "OPEN" },
      { type: "BOOTED", executionId: "e1" },
      { type: "CLOSE" },
      { type: "AI_MESSAGE", text: "이전 회원의 답변" },
    ]);
    expect(collapsed.unread).toBeGreaterThan(0);
    const s = widgetReducer(collapsed, { type: "IDENTITY_CHANGED" });
    expect(s.phase).toBe("collapsed");
    expect(s.open).toBe(false);
    expect(s.messages).toEqual([]);
    expect(s.unread).toBe(0);
  });

  it("IDENTITY_CHANGED: 호스트 hide 상태는 유지한다", () => {
    const hidden = reduce([{ type: "OPEN" }, { type: "HIDE" }]);
    expect(widgetReducer(hidden, { type: "IDENTITY_CHANGED" }).hidden).toBe(true);
  });

  it("IDENTITY_CHANGED: blocked 는 풀지 않는다", () => {
    const blocked = reduce([{ type: "BLOCKED", reason: "identity_invalid" }]);
    expect(widgetReducer(blocked, { type: "IDENTITY_CHANGED" })).toBe(blocked);
  });

  it("AI_MESSAGE with presentations → 메시지에 presentations 전파 (I14)", () => {
    const pres = [{ config: { chartType: "bar" }, output: { data: [{ x: "a", y: 1 }] } }];
    const s = reduce([{ type: "AI_MESSAGE", text: "차트입니다", presentations: pres }]);
    const last = s.messages.at(-1);
    expect(last?.role).toBe("assistant");
    expect(last?.presentations).toHaveLength(1);
  });

  it("AI_MESSAGE with presentations: [] (빈) → presentations 미첨부 (I14)", () => {
    const s = reduce([{ type: "AI_MESSAGE", text: "응답", presentations: [] }]);
    const last = s.messages.at(-1);
    expect(last?.presentations).toBeUndefined();
  });

  // 위젯 가시성 축(show/hide) — open/close 와 직교 (1-widget-app §3.2)
  it("initial hidden=false", () => {
    expect(initialState.hidden).toBe(false);
  });

  it("HIDE: hidden=true, 패널 open·phase 유지(대화 유지, 화면만 숨김)", () => {
    const opened = reduce([{ type: "OPEN" }]);
    const s = widgetReducer(opened, { type: "HIDE" });
    expect(s.hidden).toBe(true);
    expect(s.open).toBe(true);
    expect(s.phase).toBe("panel");
  });

  it("SHOW: hidden=false 복귀, 직전 open 보존", () => {
    const hidden = reduce([{ type: "OPEN" }, { type: "HIDE" }]);
    const s = widgetReducer(hidden, { type: "SHOW" });
    expect(s.hidden).toBe(false);
    expect(s.open).toBe(true);
  });
});

// WAITING 의 threadMessages 병합(mergeMessages) — 새로고침 복원 시 getStatus/SSE 가 실어오는 durable
// conversationThread snapshot 과 로컬 라이브 메시지를 합치는 분기. 여기서는 WAITING 액션을 거쳐 두 분기
// (snapshot 채택 / local 보존)를 전수 고정한다. 표시물이 섞인 경우는 `message-order.test.ts` 가 직접 본다.
// SoT: message-order.ts mergeMessages, CLE-WEBCHAT-WIDGET-STATE 「대화를 합치는 규칙」.
describe("widgetReducer — WAITING threadMessages 병합(mergeMessages, 복원 시드)", () => {
  const user = (text: string): DisplayMessage => ({ role: "user", text, source: "ai_user" });
  const bot = (text: string): DisplayMessage => ({ role: "assistant", text, source: "ai_assistant" });
  const waiting = (threadMessages?: DisplayMessage[]) =>
    ({ type: "WAITING", interaction: { type: "ai_conversation" }, threadMessages }) as const;

  it("빈 로컬 + snapshot → snapshot 으로 시드(role/text/순서 보존)", () => {
    const snapshot = [user("반품하고 싶어요"), bot("어떤 상품인가요?"), user("신발입니다")];
    const s = widgetReducer({ ...initialState, messages: [] }, waiting(snapshot));
    expect(s.messages).toEqual(snapshot);
    expect(s.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(s.phase).toBe("awaiting_user_message");
    expect(s.pending?.type).toBe("ai_conversation");
  });

  it("snapshot 이 로컬보다 김 → snapshot 채택(durable thread 가 부분 로컬을 대체)", () => {
    const local = [user("반품하고 싶어요")];
    const snapshot = [user("반품하고 싶어요"), bot("어떤 상품인가요?"), user("신발입니다")];
    const s = widgetReducer({ ...initialState, messages: local }, waiting(snapshot));
    expect(s.messages).toEqual(snapshot);
    expect(s.messages).toHaveLength(3);
  });

  it("snapshot == 로컬 길이(경계) → snapshot 우선(>= — durable 이 권위)", () => {
    // 같은 길이면 durable snapshot 을 신뢰한다(로컬 optimistic 대비 백엔드 정본 우선). `>` 가 아닌 `>=` 고정.
    const local = [user("옛 로컬 a"), bot("옛 로컬 b")];
    const snapshot = [user("정본 a"), bot("정본 b")];
    const s = widgetReducer({ ...initialState, messages: local }, waiting(snapshot));
    expect(s.messages).toEqual(snapshot);
    expect(s.messages.map((m) => m.text)).toEqual(["정본 a", "정본 b"]);
  });

  it("snapshot 이 로컬보다 짧음 → 로컬 보존(라이브 메시지를 stale 스냅샷이 덮지 않음)", () => {
    // getStatus/SSE replay 가 아직 반영 못한 최신 라이브 메시지가 있을 때, 더 짧은 스냅샷으로 되돌아가지 않는다.
    const local = [user("q1"), bot("a1"), user("q2"), bot("a2")];
    const snapshot = [user("q1"), bot("a1")];
    const s = widgetReducer({ ...initialState, messages: local }, waiting(snapshot));
    expect(s.messages).toEqual(local);
    expect(s.messages).toHaveLength(4);
  });

  it("빈 배열 스냅샷(threadMessages=[]) → local 비면 빈 유지, 비어있지 않으면 로컬 보존", () => {
    // 프로덕션 흔한 경로: conversationThread 가 빈(신규 대화 초입·첫 waiting) → threadToMessages([]) === [].
    // mergeMessages([], []) = [] (0>=0), mergeMessages(local, []) 는 local 유지 — 빈 스냅샷이 라이브 메시지를
    // 지우지 않는다(짧은 스냅샷 보존 규칙의 length-0 경계).
    const empty = widgetReducer({ ...initialState, messages: [] }, waiting([]));
    expect(empty.messages).toEqual([]);
    const local = [user("q1"), bot("a1")];
    const kept = widgetReducer({ ...initialState, messages: local }, waiting([]));
    expect(kept.messages).toEqual(local);
    expect(kept.messages).toHaveLength(2);
  });

  it("threadMessages 부재(undefined) WAITING → 기존 messages 불변(타입 레벨 방어 분기)", () => {
    // WAITING.threadMessages 는 optional 이지만 두 프로덕션 dispatch 호출부(use-event-stream.ts handleEiaEvent·
    // seedWaitingFromStatus)는 항상 threadToMessages(...) 배열을 전달한다(undefined 미도달). 따라서 이 분기는
    // 리듀서 타입 계약상의 방어 코드로, 도달 시 표면(pending)만 갱신하고 messages 참조를 재할당하지 않음을 고정한다.
    const local = [user("q1"), bot("a1")];
    const s = widgetReducer({ ...initialState, messages: local }, waiting(undefined));
    expect(s.messages).toBe(local); // 참조까지 동일(불필요한 재할당 없음)
    expect(s.pending?.type).toBe("ai_conversation");
  });
});
// 명령 실패(CLE-WEBCHAT-WIDGET 「명령 실패」, REQ-WCWIDGET-041 · 053~056). `ERROR` 와 달리 `[ended]` 로 가지 않는다.
describe("widgetReducer — 명령 실패(COMMAND_FAILED · COMMAND_SENT)", () => {
  const textSurface = { type: "ai_conversation" as const, nodeId: "n1" };
  const sentMessage = (): WidgetState =>
    reduce([
      { type: "BOOTED", executionId: "e1" },
      { type: "WAITING", interaction: textSurface },
      { type: "USER_MESSAGE", text: "질문" },
    ]);

  it("메시지 전송 실패 → 말풍선을 거두고 글을 입력창에 되돌려 awaiting_user_message 로 돌아간다(REQ-WCWIDGET-054)", () => {
    const s = widgetReducer(sentMessage(), { type: "COMMAND_FAILED", command: "submit_message" });
    expect(s.phase).toBe("awaiting_user_message");
    expect(s.pending).toEqual(textSurface);
    expect(s.messages).toEqual([]);
    expect(s.composerDraft).toEqual({ text: "질문" });
    expect(s.commandFailed).toBe(true);
    expect(s.unconfirmedSend).toBeUndefined();
    expect(s.error).toBeUndefined();
  });

  it("실패 전에 SSE 응답이 왔으면 되돌리지 않고 안내도 보이지 않는다(서버가 처리했다)", () => {
    const answered = reduce(
      [
        { type: "USER_MESSAGE", text: "질문", localId: "m1" },
        { type: "AI_MESSAGE", text: "답" },
      ],
      reduce([
        { type: "BOOTED", executionId: "e1" },
        { type: "WAITING", interaction: textSurface },
      ]),
    );
    const s = widgetReducer(answered, { type: "COMMAND_FAILED", command: "submit_message", origin: { localId: "m1" } });
    expect(s).toBe(answered);
    expect(s.phase).toBe("streaming");
    expect(s.messages.map((m) => m.text)).toEqual(["질문", "답"]);
  });

  it("실패 전에 새 대기 표면이 왔으면 되돌리지 않는다", () => {
    const next = { type: "buttons" as const, nodeId: "n2" };
    const s = reduce(
      [
        { type: "WAITING", interaction: next },
        { type: "COMMAND_FAILED", command: "submit_message" },
      ],
      sentMessage(),
    );
    expect(s.phase).toBe("awaiting_user_message");
    expect(s.pending).toEqual(next);
    expect(s.messages.map((m) => m.text)).toEqual(["질문"]);
    expect(s.composerDraft).toBeUndefined();
    // 대기 표면은 상태 조회로도 와서 이 메시지를 받았다는 뜻이 아니다. 안내는 보인다.
    expect(s.commandFailed).toBe(true);
  });

  it("메시지가 아닌 명령의 실패는 낙관적 말풍선을 건드리지 않는다", () => {
    const s = widgetReducer(sentMessage(), { type: "COMMAND_FAILED", command: "end_conversation" });
    expect(s.phase).toBe("streaming");
    expect(s.messages.map((m) => m.text)).toEqual(["질문"]);
    expect(s.commandFailed).toBe(true);
  });

  it("버튼 표면의 실패 → 표면을 그대로 두고 안내를 보인다(REQ-WCWIDGET-053)", () => {
    const buttons = { type: "buttons" as const, nodeId: "n2" };
    const s = reduce([
      { type: "WAITING", interaction: buttons },
      { type: "COMMAND_SENT" },
      { type: "COMMAND_FAILED", command: "click_button" },
    ]);
    expect(s.phase).toBe("awaiting_user_message");
    expect(s.pending).toEqual(buttons);
    expect(s.commandFailed).toBe(true);
  });

  it("Form 검증 실패 → 필드 문구만 두고 일반 안내는 보이지 않는다(REQ-WCWIDGET-041)", () => {
    const form = { type: "form" as const, nodeId: "n3" };
    const s = reduce([
      { type: "WAITING", interaction: form },
      { type: "COMMAND_FAILED", command: "submit_form", fieldErrors: { email: "형식이 맞지 않아요" } },
    ]);
    expect(s.phase).toBe("awaiting_user_message");
    expect(s.pending).toEqual(form);
    expect(s.fieldErrors).toEqual({ email: "형식이 맞지 않아요" });
    expect(s.commandFailed).toBeUndefined();
  });

  it("다음 명령을 보내면 안내와 필드 문구를 지운다(REQ-WCWIDGET-056)", () => {
    const failed = reduce([
      { type: "WAITING", interaction: { type: "form" } },
      { type: "COMMAND_FAILED", command: "submit_form", fieldErrors: { a: "x" } },
      { type: "COMMAND_FAILED", command: "submit_form" },
    ]);
    expect(failed.commandFailed).toBe(true);
    const s = widgetReducer(failed, { type: "COMMAND_SENT" });
    expect(s.commandFailed).toBeUndefined();
    expect(s.fieldErrors).toBeUndefined();
  });

  it("겹친 전송에서 앞 명령의 늦은 실패는 뒤 전송의 말풍선을 거두지 않는다", () => {
    const s0 = reduce([
      { type: "BOOTED", executionId: "e1" },
      { type: "WAITING", interaction: textSurface },
      { type: "USER_MESSAGE", text: "첫째", localId: "a" },
      { type: "USER_MESSAGE", text: "둘째", localId: "b" },
    ]);
    const stale = widgetReducer(s0, { type: "COMMAND_FAILED", command: "submit_message", origin: { localId: "a" } });
    expect(stale.commandFailed).toBe(true);
    expect(stale.messages.map((m) => m.text)).toEqual(["첫째", "둘째"]);
    expect(stale.unconfirmedSend?.localId).toBe("b");
    const own = widgetReducer(s0, { type: "COMMAND_FAILED", command: "submit_message", origin: { localId: "b" } });
    expect(own.messages.map((m) => m.text)).toEqual(["첫째"]);
    expect(own.composerDraft).toEqual({ text: "둘째" });
  });

  it("keepCommandFeedback 인 WAITING(409 재동기화)은 방금 띄운 안내를 지우지 않는다", () => {
    const failed = widgetReducer(sentMessage(), { type: "COMMAND_FAILED", command: "submit_message" });
    const s = widgetReducer(failed, { type: "WAITING", interaction: textSurface, keepCommandFeedback: true });
    expect(s.commandFailed).toBe(true);
    expect(s.unconfirmedSend).toBeUndefined();
  });

  it("다시 보낸 메시지(USER_MESSAGE)는 안내와 되돌린 글을 지운다", () => {
    const failed = widgetReducer(sentMessage(), { type: "COMMAND_FAILED", command: "submit_message" });
    const s = widgetReducer(failed, { type: "USER_MESSAGE", text: "질문" });
    expect(s.commandFailed).toBeUndefined();
    expect(s.composerDraft).toBeUndefined();
    expect(s.unconfirmedSend).toEqual({ text: "질문", pending: textSurface, overlaps: true });
  });

  it("새 대기 표면을 받으면 안내를 지운다(REQ-WCWIDGET-056)", () => {
    const failed = widgetReducer(sentMessage(), { type: "COMMAND_FAILED", command: "submit_message" });
    const s = widgetReducer(failed, { type: "WAITING", interaction: textSurface });
    expect(s.commandFailed).toBeUndefined();
    // 되돌린 글은 사용자 입력이라 남긴다 — 409 재동기화가 같은 표면을 다시 그려도 입력창이 비지 않는다.
    expect(s.composerDraft).toEqual({ text: "질문" });
  });

  it("이미 끝난 화면은 바꾸지 않는다(종료 뒤 늦게 온 실패)", () => {
    const ended = reduce([{ type: "ENDED" }], sentMessage());
    expect(widgetReducer(ended, { type: "COMMAND_FAILED", command: "submit_message" })).toBe(ended);
    const blocked = reduce([{ type: "BLOCKED" }]);
    expect(widgetReducer(blocked, { type: "COMMAND_FAILED", command: "click_button" })).toBe(blocked);
  });

  it("종료 · ERROR 는 명령 실패 표시를 지운다", () => {
    const failed = reduce([
      { type: "WAITING", interaction: { type: "form" } },
      { type: "COMMAND_FAILED", command: "submit_form" },
    ]);
    for (const end of [{ type: "ENDED" } as const, { type: "ERROR", message: "x" } as const]) {
      const s = widgetReducer(failed, end);
      expect(s.phase).toBe("ended");
      expect(s.commandFailed).toBeUndefined();
      expect(s.fieldErrors).toBeUndefined();
    }
  });
});

// SOP 확인 카드 응답 뒤 버튼 끄기(CLE-WEBCHAT-ARCH 「SOP 확인 카드와 선택지」, NERV Task CLE-T-A5ENNW).
// 보낸 카드 키를 다음 대기 표면이 올 때까지 들고 있다가 지운다. 실패하면 그 카드만 다시 켠다.
describe("widgetReducer — SOP 카드 응답(SOP_CARD_SENT)", () => {
  const SOP_PENDING = { type: "ai_conversation" as const, nodeId: "sop-1", config: { pendingConfirmations: [] } };
  const awaiting: WidgetState = { ...initialState, open: true, phase: "awaiting_user_message", pending: SOP_PENDING };

  it("보낸 카드 키를 더하고 phase · pending 은 그대로 둔다(입력창은 열려 있다)", () => {
    const s = widgetReducer(awaiting, { type: "SOP_CARD_SENT", cardKey: "k1" });
    expect(s.sopCardsSent).toEqual(["k1"]);
    expect(s.phase).toBe("awaiting_user_message");
    expect(s.pending).toBe(SOP_PENDING);
  });

  it("다른 카드를 이어 보내면 둘 다 들고 · 같은 카드는 한 번만", () => {
    let s = widgetReducer(awaiting, { type: "SOP_CARD_SENT", cardKey: "k1" });
    s = widgetReducer(s, { type: "SOP_CARD_SENT", cardKey: "k2" });
    s = widgetReducer(s, { type: "SOP_CARD_SENT", cardKey: "k1" });
    expect(s.sopCardsSent).toEqual(["k1", "k2"]);
  });

  it.each([false, true])("다음 WAITING(keepCommandFeedback=%s)이 오면 지운다 — 같은 카드를 다시 보이면 다시 누를 수 있다", (keep) => {
    const sent = widgetReducer(awaiting, { type: "SOP_CARD_SENT", cardKey: "k1" });
    const s = widgetReducer(sent, { type: "WAITING", interaction: SOP_PENDING, keepCommandFeedback: keep });
    expect(s.sopCardsSent).toBeUndefined();
  });

  it("그 카드의 submit_form 이 실패하면 그 카드만 다시 켠다", () => {
    let s = widgetReducer(awaiting, { type: "SOP_CARD_SENT", cardKey: "k1" });
    s = widgetReducer(s, { type: "SOP_CARD_SENT", cardKey: "k2" });
    s = widgetReducer(s, { type: "COMMAND_FAILED", command: "submit_form", origin: { cardKey: "k1" } });
    expect(s.sopCardsSent).toEqual(["k2"]);
    expect(s.commandFailed).toBe(true);
  });

  it("WAITING 마다 대기 세대가 오르고 COMMAND_FAILED 는 세대를 바꾸지 않는다", () => {
    let s = widgetReducer(awaiting, { type: "WAITING", interaction: SOP_PENDING });
    const gen = s.sopWaitGen;
    expect(gen).toBe(1);
    s = widgetReducer(s, { type: "SOP_CARD_SENT", cardKey: "k1" });
    s = widgetReducer(s, { type: "COMMAND_FAILED", command: "submit_form", origin: { cardKey: "k1" } });
    expect(s.sopWaitGen).toBe(gen);
    s = widgetReducer(s, { type: "WAITING", interaction: SOP_PENDING });
    expect(s.sopWaitGen).toBe(2);
  });

  it("카드 키가 없는 실패는 보낸 카드를 그대로 둔다", () => {
    const sent = widgetReducer(awaiting, { type: "SOP_CARD_SENT", cardKey: "k1" });
    const s = widgetReducer(sent, { type: "COMMAND_FAILED", command: "submit_message" });
    expect(s.sopCardsSent).toEqual(["k1"]);
  });

  it.each<WidgetState["phase"]>(["ended", "blocked"])("%s 에서는 SOP_CARD_SENT 를 받지 않는다", (phase) => {
    const s0: WidgetState = { ...initialState, phase };
    expect(widgetReducer(s0, { type: "SOP_CARD_SENT", cardKey: "k1" })).toBe(s0);
  });

  it.each<[string, WidgetAction]>([
    ["ENDED", { type: "ENDED" }],
    ["ERROR", { type: "ERROR", message: "x" }],
    ["NEW_CHAT", { type: "NEW_CHAT" }],
    ["IDENTITY_CHANGED", { type: "IDENTITY_CHANGED" }],
  ])("%s 는 보낸 카드 기록을 지운다", (_, action) => {
    const sent = widgetReducer(awaiting, { type: "SOP_CARD_SENT", cardKey: "k1" });
    expect(widgetReducer(sent, action).sopCardsSent).toBeUndefined();
  });

  // 종료 화면에는 카드가 없어 세대를 올리지 않는다. 새 대화 · 회원 변경은 initialState 로 돌아가 세대도 지운다.
  it.each<[string, WidgetAction]>([
    ["ENDED", { type: "ENDED" }],
    ["ERROR", { type: "ERROR", message: "x" }],
  ])("%s 는 대기 세대를 그대로 둔다", (_, action) => {
    const waited = widgetReducer(awaiting, { type: "WAITING", interaction: SOP_PENDING });
    expect(waited.sopWaitGen).toBe(1);
    expect(widgetReducer(waited, action).sopWaitGen).toBe(1);
  });

  it.each<[string, WidgetAction]>([
    ["NEW_CHAT", { type: "NEW_CHAT" }],
    ["IDENTITY_CHANGED", { type: "IDENTITY_CHANGED" }],
  ])("%s 는 대기 세대를 지운다", (_, action) => {
    const waited = widgetReducer(awaiting, { type: "WAITING", interaction: SOP_PENDING });
    expect(widgetReducer(waited, action).sopWaitGen).toBeUndefined();
  });

  it("보류 카드가 없는 응답 뒤 같은 대기 표면이 다시 와도 버튼을 다시 켜고 세대를 올린다", () => {
    let s = widgetReducer(awaiting, { type: "WAITING", interaction: SOP_PENDING });
    s = widgetReducer(s, { type: "SOP_CARD_SENT", cardKey: "k1" });
    s = widgetReducer(s, { type: "WAITING", interaction: SOP_PENDING });
    expect(s.sopCardsSent).toBeUndefined();
    expect(s.sopWaitGen).toBe(2);
    expect(s.pending).toBe(SOP_PENDING);
  });
});

// 재전송된 지난 이벤트가 지금 대기와 말풍선을 건드리지 않는지(CLE-T-HX2X03 · CLE-T-JQQC4T). 이벤트 순서대로 흘리는
// 시험은 `widget/use-widget-message-order.test.ts` 에 있다.
describe("widgetReducer — 지난 이벤트", () => {
  const user = (text: string, at: number): DisplayMessage => ({ role: "user", text, source: "ai_user", nodeId: "a", at });
  const bot = (text: string, at: number): DisplayMessage => ({ role: "assistant", text, source: "ai_assistant", nodeId: "a", at });
  const waiting = (nodeId: string, threadMessages: DisplayMessage[], at?: number, threadPosition = threadMessages.length - 1) =>
    ({ type: "WAITING", interaction: { type: "ai_conversation", nodeId }, threadMessages, threadPosition, at }) as const;
  const current = widgetReducer(initialState, waiting("now", [user("q1", 10), bot("a1", 20)]));
  const presentations = [{ output: { rendered: "표" } }];

  it("스레드가 짧고 시각도 앞선 대기는 지금 대기를 바꾸지 않는다", () => {
    expect(widgetReducer(current, waiting("past", [], 5))).toBe(current);
  });
  it("시각만 앞섰으면 새 대기로 받는다(서버 사이의 시계 차이)", () => {
    const s = widgetReducer(current, waiting("next", [user("q1", 10), bot("a1", 20), user("q2", 15)], 16));
    expect(s.pending?.nodeId).toBe("next");
  });
  it("스레드 위치가 같으면 시각이 앞서도 새 대기로 받는다(스레드가 늘지 않은 다음 노드)", () => {
    const s = widgetReducer(current, waiting("next", [user("q1", 10), bot("a1", 20)], 16));
    expect(s.pending?.nodeId).toBe("next");
  });
  it("스레드만 짧으면 새 대기로 받는다(순번을 새로 매긴 스레드)", () => {
    expect(widgetReducer(current, waiting("next", [], 30)).pending?.nodeId).toBe("next");
  });
  it("상태 조회로 받은 대기는 시각이 없어도 받는다", () => {
    expect(widgetReducer(current, waiting("next", [])).pending?.nodeId).toBe("next");
  });
  it("스레드가 없는 대기(버튼 · 폼)를 거쳐도 앞에서 받은 스레드 위치를 기억한다", () => {
    const buttons = widgetReducer(current, { type: "WAITING", interaction: { type: "buttons", nodeId: "buttons" }, at: 30 });
    expect(widgetReducer(buttons, waiting("past", [], 5)).pending?.nodeId).toBe("buttons");
  });
  it("다시 복원하면 앞에서 받은 스레드 위치를 잊는다", () => {
    const restored = widgetReducer(current, { type: "RESTORED", executionId: "e2" });
    expect(widgetReducer(restored, waiting("next", [], 5)).pending?.nodeId).toBe("next");
  });

  it("새로 시작한 실행은 앞에서 받은 스레드 위치를 잊는다", () => {
    const booted = widgetReducer(current, { type: "BOOTED", executionId: "e2" });
    expect(widgetReducer(booted, waiting("next", [], 5)).pending?.nodeId).toBe("next");
  });

  it("INPUT_TAKEN 은 기다리는 중에만, 지난 이벤트가 아닐 때만 입력을 닫는다", () => {
    const taken = widgetReducer(current, { type: "INPUT_TAKEN", at: 25 });
    expect(taken).toMatchObject({ phase: "streaming", pending: null });
    expect(widgetReducer(current, { type: "INPUT_TAKEN", at: 11 })).toBe(current);
    const ended = widgetReducer(current, { type: "ENDED" });
    expect(widgetReducer(ended, { type: "INPUT_TAKEN", at: 25 })).toBe(ended);
  });

  const waitingAgain = { type: "WAITING", interaction: { type: "ai_conversation", nodeId: "now" } } as const;

  // 서버가 메시지를 받고도 응답이 오는 길에 연결이 끊기면 명령은 네트워크 오류로 끝난다(CLE-T-7ZZ7KD).
  describe("보낸 메시지가 접수된 뒤의 실패", () => {
    const send = (state: WidgetState, text: string, localId: string) =>
      widgetReducer(state, { type: "USER_MESSAGE", text, localId });
    const fail = (state: WidgetState, localId: string) =>
      widgetReducer(state, { type: "COMMAND_FAILED", command: "submit_message", origin: { localId } });

    it("보낸 글이 실린 접수 이벤트가 왔으면 화면을 바꾸지 않고 안내도 보이지 않는다", () => {
      const taken = widgetReducer(send(current, "q2", "m1"), { type: "INPUT_TAKEN", text: "q2", at: 25 });
      expect(fail(taken, "m1")).toBe(taken);
      expect(taken).toMatchObject({ phase: "streaming", pending: null });
      expect(taken.messages.map((m) => m.text)).toEqual(["q1", "a1", "q2"]);
    });
    it.each<[string, WidgetAction]>([
      ["새 대기 표면", waitingAgain],
      ["409 재동기화의 대기 표면", { ...waitingAgain, keepCommandFeedback: true }],
    ])("%s이 먼저 온 뒤 그 메시지의 접수 이벤트가 와도 안내를 보이지 않는다", (_, surface) => {
      const taken = reduce([surface, { type: "INPUT_TAKEN", text: "q2", at: 25 }], send(current, "q2", "m1"));
      expect(fail(taken, "m1")).toBe(taken);
    });
    it.each<[string, WidgetAction]>([
      ["접수된", { type: "INPUT_TAKEN", text: "q2", at: 25 }],
      ["실패로 되돌린", { type: "COMMAND_FAILED", command: "submit_message", origin: { localId: "m1" } }],
    ])("%s 글을 똑같이 다시 보내 접수되면 다시 보낸 메시지에는 안내를 보이지 않는다", (_, first) => {
      const again = send(widgetReducer(send(current, "q2", "m1"), first), "q2", "m2");
      const taken = widgetReducer(again, { type: "INPUT_TAKEN", text: "q2", at: 26 });
      expect(fail(taken, "m2")).toBe(taken);
    });
    it("접수된 메시지 뒤에 보낸 다른 메시지의 실패는 전처럼 되돌린다", () => {
      const taken = widgetReducer(send(current, "q2", "m1"), { type: "INPUT_TAKEN", text: "q2", at: 25 });
      const failed = fail(send(taken, "q3", "m2"), "m2");
      expect(failed).toMatchObject({ commandFailed: true, composerDraft: { text: "q3" } });
      expect(failed.messages.map((m) => m.text)).toEqual(["q1", "a1", "q2"]);
    });
    it("접수된 메시지 뒤에 보낸 다른 명령의 실패는 안내를 보인다", () => {
      const taken = widgetReducer(send(current, "q2", "m1"), { type: "INPUT_TAKEN", text: "q2", at: 25 });
      expect(widgetReducer(taken, { type: "COMMAND_FAILED", command: "end_conversation" }).commandFailed).toBe(true);
    });
    it("접수 이벤트가 오지 않았으면 전처럼 되돌린다", () => {
      const failed = fail(send(current, "q2", "m1"), "m1");
      expect(failed).toMatchObject({ phase: "awaiting_user_message", composerDraft: { text: "q2" } });
      expect(failed.messages.map((m) => m.text)).toEqual(["q1", "a1"]);
    });
    it("같은 글이 실렸어도 지난 접수 이벤트면 되돌린다", () => {
      const replayed = widgetReducer(send(current, "q1", "m1"), { type: "INPUT_TAKEN", text: "q1", at: 11 });
      expect(fail(replayed, "m1").composerDraft).toEqual({ text: "q1" });
    });
    it("겹친 전송에서 앞 메시지의 접수 이벤트는 뒤 메시지를 접수된 것으로 만들지 않는다", () => {
      const both = send(send(current, "첫째", "m1"), "둘째", "m2");
      const taken = widgetReducer(both, { type: "INPUT_TAKEN", text: "첫째", at: 25 });
      const failed = fail(taken, "m2");
      expect(failed.messages.map((m) => m.text)).toEqual(["q1", "a1", "첫째"]);
      expect(failed.composerDraft).toEqual({ text: "둘째" });
    });
    // 어느 쪽을 받았는지 알 수 없다. 안내를 숨기면 받지 않은 메시지의 실패를 알리지 못한다.
    it.each<[string, WidgetAction]>([
      ["접수 이벤트", { type: "INPUT_TAKEN", text: "같은 글", at: 25 }],
      ["AI 응답", { type: "AI_MESSAGE", text: "답", nodeId: "a", at: 25 }],
    ])("같은 글을 겹쳐 보냈으면 %s가 와도 말풍선을 두고 안내를 보인다", (_, accepted) => {
      const both = send(send(current, "같은 글", "m1"), "같은 글", "m2");
      const failed = fail(widgetReducer(both, accepted), "m2");
      expect(failed.commandFailed).toBe(true);
      expect(failed.composerDraft).toBeUndefined();
      expect(failed.messages.filter((m) => m.role === "user").map((m) => m.text)).toEqual(["q1", "같은 글", "같은 글"]);
      expect(fail(widgetReducer(both, accepted), "m1").commandFailed).toBe(true);
    });
    const answered = { type: "AI_MESSAGE", text: "답", nodeId: "a", at: 25 } as const;
    const shown = { type: "DISPLAY_MESSAGE", presentations, nodeId: "show", at: 25 } as const;
    const firstTaken = { type: "INPUT_TAKEN", text: "첫째", at: 25 } as const;
    const firstFailed = { type: "COMMAND_FAILED", command: "submit_message", origin: { localId: "m1" } } as const;

    // 앞 전송을 받았는지 모르거나 그 응답이 아직 오지 않았다. 온 응답이 뒤 전송의 것이라고 볼 수 없다.
    it.each<[string, WidgetAction[]]>([
      ["대기 표면이 온 뒤 AI 응답이", [waitingAgain, answered]],
      ["대기 표면이 온 뒤 표시물이", [waitingAgain, shown]],
      ["앞 전송이 실패한 뒤 AI 응답이", [firstFailed, answered]],
      ["앞 전송이 접수되고 대기 표면이 온 뒤 AI 응답이", [firstTaken, waitingAgain, answered]],
    ])("앞 전송 뒤 %s 와도 뒤 전송의 실패는 안내를 보인다", (_, actions) => {
      const before = reduce(actions.slice(0, -1), send(current, "첫째", "m1"));
      const failed = fail(reduce(actions.slice(-1), send(before, "둘째", "m2")), "m2");
      expect(failed.commandFailed).toBe(true);
      expect(failed.messages.map((m) => m.text)).toContain("둘째");
    });
    it.each<[string, WidgetAction[]]>([
      ["대기 표면이 온 뒤에도", [waitingAgain]],
      ["앞 전송이 실패한 뒤에도", [firstFailed]],
    ])("앞 전송 뒤 %s 뒤 전송의 접수 이벤트가 오면 안내를 보이지 않는다", (_, actions) => {
      const both = send(reduce(actions, send(current, "첫째", "m1")), "둘째", "m2");
      const taken = widgetReducer(both, { type: "INPUT_TAKEN", text: "둘째", at: 25 });
      expect(fail(taken, "m2")).toBe(taken);
    });
    it.each<[string, WidgetAction[]]>([
      ["접수 이벤트와 응답을 받은", [firstTaken, answered, waitingAgain]],
      ["접수 이벤트 없이 응답만 받은", [answered, waitingAgain]],
    ])("앞 전송에서 %s 뒤 보낸 메시지는 응답만 와도 안내를 보이지 않는다", (_, actions) => {
      const first = reduce(actions, send(current, "첫째", "m1"));
      const second = widgetReducer(send(first, "둘째", "m2"), { ...answered, text: "둘째 답", at: 35 });
      expect(fail(second, "m2")).toBe(second);
    });
    // 알려진 한계다. 이벤트를 세지 않으므로 둘 다 접수돼도 안내를 보인다.
    it("같은 글을 겹쳐 보냈으면 접수 이벤트가 두 번 와도 안내를 보인다", () => {
      const both = send(send(current, "같은 글", "m1"), "같은 글", "m2");
      const taken = { type: "INPUT_TAKEN", text: "같은 글" } as const;
      expect(fail(reduce([{ ...taken, at: 25 }, { ...taken, at: 26 }], both), "m2").commandFailed).toBe(true);
    });
    it("뒤 메시지까지 접수된 뒤에 앞 메시지가 실패로 끝나도 안내를 보이지 않는다", () => {
      const first = reduce([firstTaken, answered, waitingAgain], send(current, "첫째", "m1"));
      const second = widgetReducer(send(first, "둘째", "m2"), { type: "INPUT_TAKEN", text: "둘째", at: 35 });
      expect(fail(second, "m1")).toBe(second);
      expect(fail(second, "m2")).toBe(second);
    });
    it("겹쳐 보낸 두 메시지가 차례로 접수되면 어느 쪽이 실패로 끝나도 안내를 보이지 않는다", () => {
      const both = send(send(current, "첫째", "m1"), "둘째", "m2");
      const taken = reduce([firstTaken, { type: "INPUT_TAKEN", text: "둘째", at: 26 }], both);
      expect(fail(taken, "m1")).toBe(taken);
      expect(fail(taken, "m2")).toBe(taken);
    });
    it("겹친 전송에 응답이 하나만 왔으면 그 뒤에 보낸 메시지도 응답만으로 접수된 것으로 보지 않는다", () => {
      const both = send(send(current, "첫째", "m1"), "둘째", "m2");
      const third = send(reduce([answered, waitingAgain], both), "셋째", "m3");
      expect(fail(widgetReducer(third, { ...answered, text: "둘째 답", at: 35 }), "m3").commandFailed).toBe(true);
    });
    it("뒤 메시지가 접수되면 앞 메시지의 신호는 더 기다리지 않는다", () => {
      const both = send(send(current, "첫째", "m1"), "둘째", "m2");
      const settled = reduce([{ type: "INPUT_TAKEN", text: "둘째", at: 25 }, { ...answered, at: 26 }, waitingAgain], both);
      const third = widgetReducer(send(settled, "셋째", "m3"), { ...answered, text: "셋째 답", at: 35 });
      expect(fail(third, "m3")).toBe(third);
    });
    it("뒤 메시지의 접수 이벤트가 먼저 오면 앞 메시지의 실패는 안내를 보인다", () => {
      const both = send(send(current, "첫째", "m1"), "둘째", "m2");
      const taken = widgetReducer(both, { type: "INPUT_TAKEN", text: "둘째", at: 25 });
      expect(fail(taken, "m2")).toBe(taken);
      expect(fail(taken, "m1").commandFailed).toBe(true);
    });
    it.each<[string, WidgetAction]>([
      ["SOP 카드 응답", { type: "COMMAND_FAILED", command: "submit_form", origin: { cardKey: "k1" } }],
      ["폼 제출", { type: "COMMAND_FAILED", command: "submit_form" }],
      ["버튼 선택", { type: "COMMAND_FAILED", command: "click_button" }],
    ])("메시지가 접수된 뒤에도 %s의 실패는 안내를 보인다", (_, failure) => {
      const taken = widgetReducer(send(current, "q2", "m1"), { type: "INPUT_TAKEN", text: "q2", at: 25 });
      expect(widgetReducer(taken, failure).commandFailed).toBe(true);
    });
    it.each<[string, WidgetAction]>([
      ["ENDED", { type: "ENDED" }],
      ["ERROR", { type: "ERROR", message: "x" }],
      ["NEW_CHAT", { type: "NEW_CHAT" }],
      ["IDENTITY_CHANGED", { type: "IDENTITY_CHANGED" }],
    ])("%s 뒤에 보낸 메시지는 끝난 대화의 전송과 겹친 것으로 보지 않는다", (_, end) => {
      const next = send(widgetReducer(send(current, "q2", "m1"), end), "새 질문", "m2");
      expect(next.unconfirmedSend?.overlaps).toBeUndefined();
    });
    it("글이 없는 접수 이벤트(`resumed`)는 어느 메시지인지 알 수 없어 되돌린다", () => {
      const resumed = widgetReducer(send(current, "q2", "m1"), { type: "INPUT_TAKEN", at: 25 });
      expect(fail(resumed, "m1").composerDraft).toEqual({ text: "q2" });
    });
  });

  // 명령이 먼저 실패로 끝나고 접수 이벤트가 나중에 오는 순서다(CLE-T-S31RCQ).
  describe("보낸 메시지를 되돌린 뒤에 온 접수 이벤트", () => {
    const restored = reduce(
      [
        { type: "USER_MESSAGE", text: "q2", localId: "m1" },
        { type: "COMMAND_FAILED", command: "submit_message", origin: { localId: "m1" } },
      ],
      current,
    );
    const taken = (text: string | undefined, at = 25) => widgetReducer(restored, { type: "INPUT_TAKEN", text, at });

    it("되돌린 글이 실렸으면 말풍선을 다시 붙이고 안내와 입력창의 글을 지운다", () => {
      const s = taken("q2");
      expect(s).toMatchObject({ phase: "streaming", pending: null, composerDraft: { text: "", replaces: "q2" } });
      expect(s.commandFailed).toBeUndefined();
      expect(s.messages.map((m) => m.text)).toEqual(["q1", "a1", "q2"]);
      expect(s.messages.at(-1)?.role).toBe("user");
    });
    it.each([
      ["다른 글이 실렸으면", "다른 글"],
      ["글이 없으면", undefined],
    ])("%s 입력만 닫고 안내와 되돌린 글을 둔다", (_, text) => {
      const s = taken(text);
      expect(s).toMatchObject({ phase: "streaming", commandFailed: true, composerDraft: { text: "q2" } });
      expect(s.messages.map((m) => m.text)).toEqual(["q1", "a1"]);
    });
    it("지난 접수 이벤트면 아무것도 바꾸지 않는다", () => {
      expect(taken("q2", 11)).toBe(restored);
    });
    it.each<[string, WidgetAction[]]>([
      ["곧바로", []],
      ["대기 표면이 온 뒤", [waitingAgain]],
    ])("같은 이벤트가 %s 다시 와도 말풍선을 두 번 붙이지 않는다", (_, between) => {
      const again = widgetReducer(reduce(between, taken("q2")), { type: "INPUT_TAKEN", text: "q2", at: 25 });
      expect(again.messages.map((m) => m.text)).toEqual(["q1", "a1", "q2"]);
    });
    it("되돌리기를 취소한 뒤 응답 전에 보낸 메시지는 응답만으로 접수된 것으로 보지 않는다", () => {
      const s = reduce(
        [
          waitingAgain,
          { type: "USER_MESSAGE", text: "q3", localId: "m2" },
          { type: "AI_MESSAGE", text: "답", nodeId: "a", at: 30 },
          { type: "COMMAND_FAILED", command: "submit_message", origin: { localId: "m2" } },
        ],
        taken("q2"),
      );
      expect(s.commandFailed).toBe(true);
    });
    it("되돌린 뒤 다른 메시지를 보냈으면 화면을 바꾸지 않는다", () => {
      const next = widgetReducer(restored, { type: "USER_MESSAGE", text: "q3", localId: "m2" });
      expect(widgetReducer(next, { type: "INPUT_TAKEN", text: "q2", at: 25 })).toBe(next);
    });
    it("409 재동기화의 대기 표면은 안내를 남기므로 그 뒤에 온 접수 이벤트로 되돌리기를 취소한다", () => {
      const synced = widgetReducer(restored, {
        type: "WAITING",
        interaction: { type: "ai_conversation", nodeId: "now" },
        keepCommandFeedback: true,
      });
      const s = widgetReducer(synced, { type: "INPUT_TAKEN", text: "q2", at: 25 });
      expect(s.commandFailed).toBeUndefined();
      expect(s.messages.map((m) => m.text)).toEqual(["q1", "a1", "q2"]);
    });
    // 떠 있는 안내가 되돌린 메시지의 것이 아니다. 지우면 다른 명령의 실패를 알리지 못한다.
    it("되돌린 뒤 다른 명령이 실패했으면 그 안내와 되돌린 글을 둔다", () => {
      const other = reduce(
        [{ type: "COMMAND_SENT" }, { type: "COMMAND_FAILED", command: "click_button" }],
        restored,
      );
      const s = widgetReducer(other, { type: "INPUT_TAKEN", text: "q2", at: 25 });
      expect(s).toMatchObject({ commandFailed: true, composerDraft: { text: "q2" } });
      expect(s.messages.map((m) => m.text)).toEqual(["q1", "a1"]);
    });
    it("되돌린 뒤 겹쳐 보냈던 앞 메시지까지 실패했으면 그 안내를 둔다", () => {
      const both = reduce(
        [
          { type: "USER_MESSAGE", text: "첫째", localId: "m1" },
          { type: "USER_MESSAGE", text: "둘째", localId: "m2" },
          { type: "COMMAND_FAILED", command: "submit_message", origin: { localId: "m2" } },
          { type: "COMMAND_FAILED", command: "submit_message", origin: { localId: "m1" } },
        ],
        current,
      );
      expect(widgetReducer(both, { type: "INPUT_TAKEN", text: "둘째", at: 25 }).commandFailed).toBe(true);
    });
    it.each<[string, WidgetAction]>([
      ["새 대기 표면이 와서", waitingAgain],
      ["다른 명령을 보내", { type: "COMMAND_SENT" }],
    ])("실패 뒤 %s 안내가 지워졌으면 되돌린 글을 건드리지 않는다", (_, cleared) => {
      const s = widgetReducer(widgetReducer(restored, cleared), { type: "INPUT_TAKEN", text: "q2", at: 25 });
      expect(s.composerDraft).toEqual({ text: "q2" });
      expect(s.messages.map((m) => m.text)).toEqual(["q1", "a1"]);
    });
  });

  it("표시물이 말풍선 뒤에 오면 서버가 처리한 것이라 나중에 실패로 끝나도 말풍선을 거두지 않는다", () => {
    const sent = widgetReducer(current, { type: "USER_MESSAGE", text: "q2", localId: "m1" });
    const shown = widgetReducer(sent, { type: "DISPLAY_MESSAGE", presentations, nodeId: "show", at: 30 });
    const failed = widgetReducer(shown, { type: "COMMAND_FAILED", command: "submit_message", origin: { localId: "m1" } });
    expect(failed).toBe(shown);
    expect(failed.messages.map((m) => m.text)).toEqual(["q1", "a1", "q2", ""]);
  });
  it("지난 표시물이 앞에 끼어도 실패한 말풍선만 거둔다", () => {
    const sent = widgetReducer(current, { type: "USER_MESSAGE", text: "q2", localId: "m1" });
    const shown = widgetReducer(sent, { type: "DISPLAY_MESSAGE", presentations, nodeId: "show", at: 15 });
    const failed = widgetReducer(shown, { type: "COMMAND_FAILED", command: "submit_message", origin: { localId: "m1" } });
    expect(failed.messages.map((m) => m.text)).toEqual(["q1", "", "a1"]);
    expect(failed.composerDraft).toEqual({ text: "q2" });
  });
  it("접힌 패널의 읽지 않음 수는 새로 온 표시물만 센다", () => {
    const fresh = widgetReducer(current, { type: "DISPLAY_MESSAGE", presentations, nodeId: "show", at: 30 });
    expect(fresh.unread).toBe(1);
    const old = widgetReducer(current, { type: "DISPLAY_MESSAGE", presentations, nodeId: "show", at: 15 });
    expect(old.unread).toBe(0);
    expect(widgetReducer({ ...current, open: true }, { type: "DISPLAY_MESSAGE", presentations, nodeId: "show", at: 30 }).unread).toBe(0);
  });
});

describe("widgetReducer — AI 가 띄운 폼 제출(AI_FORM_SENT)", () => {
  const waiting = (toolCallId: string): WidgetAction => ({
    type: "WAITING",
    interaction: {
      type: "ai_conversation",
      nodeId: "n1",
      config: { pendingFormToolCall: { toolCallId, formConfig: { fields: [] } } },
    },
  });
  const run = (...actions: WidgetAction[]) => actions.reduce(widgetReducer, initialState);
  const failed = (formKey: string): WidgetAction => ({
    type: "COMMAND_FAILED",
    command: "submit_form",
    origin: { formKey },
  });

  it("보내면 응답을 기다리는 상태가 되고 폼은 남는다", () => {
    const s = run(waiting("t1"), { type: "AI_FORM_SENT", formKey: "t1" });
    expect(s.phase).toBe("streaming");
    expect(s.aiFormSent).toBe("t1");
    expect(s.pending?.nodeId).toBe("n1");
  });

  it("입력을 기다리지 않을 때 온 것은 무시한다", () => {
    const streaming = { ...initialState, phase: "streaming" as const };
    expect(widgetReducer(streaming, { type: "AI_FORM_SENT", formKey: "t1" })).toBe(streaming);
  });

  it("실패하면 같은 폼으로 돌아가고 필드 문구를 둔다", () => {
    const s = run(waiting("t1"), { type: "AI_FORM_SENT", formKey: "t1" }, {
      ...failed("t1"),
      fieldErrors: { email: "x" },
    } as WidgetAction);
    expect(s.phase).toBe("awaiting_user_message");
    expect(s.aiFormSent).toBeUndefined();
    expect(s.fieldErrors).toEqual({ email: "x" });
    expect(s.pending?.nodeId).toBe("n1");
  });

  it("다음 폼을 보낸 뒤 앞 폼의 실패가 늦게 와도 아무것도 바꾸지 않는다", () => {
    const before = run(
      waiting("t1"),
      { type: "AI_FORM_SENT", formKey: "t1" },
      waiting("t2"),
      { type: "AI_FORM_SENT", formKey: "t2" },
    );
    expect(widgetReducer(before, failed("t1"))).toBe(before);
  });

  it.each<[string, WidgetAction]>([
    ["응답이 온 뒤", { type: "AI_MESSAGE", text: "확인했어요" }],
    ["다음 대기가 온 뒤", waiting("t2")],
  ])("%s 그 폼의 실패가 늦게 와도 아무것도 바꾸지 않는다", (_label, action) => {
    const before = run(waiting("t1"), { type: "AI_FORM_SENT", formKey: "t1" }, action);
    expect(widgetReducer(before, failed("t1"))).toBe(before);
  });

  it.each<[string, WidgetAction]>([
    ["AI 답", { type: "AI_MESSAGE", text: "확인했어요" }],
    ["표시물", { type: "DISPLAY_MESSAGE", presentations: [{ type: "chart" }], nodeId: "show", at: 30 }],
    ["노드 종료(resumed)", { type: "INPUT_TAKEN" }],
  ])("%s 이 오면 보낸 폼을 지운다", (_label, action) => {
    const s = run(waiting("t1"), { type: "AI_FORM_SENT", formKey: "t1" }, action);
    expect(s.pending).toBeNull();
    expect(s.aiFormSent).toBeUndefined();
    expect(s.phase).toBe("streaming");
  });

  it.each<[string, WidgetAction]>([
    ["새 대기", waiting("t2")],
    ["종료", { type: "ENDED" }],
    ["에러", { type: "ERROR", message: "x" }],
    ["차단", { type: "BLOCKED", reason: "identity_invalid" }],
    ["새 대화", { type: "NEW_CHAT" }],
  ])("%s 는 보낸 기록을 지운다", (_label, action) => {
    expect(run(waiting("t1"), { type: "AI_FORM_SENT", formKey: "t1" }, action).aiFormSent).toBeUndefined();
  });
});
