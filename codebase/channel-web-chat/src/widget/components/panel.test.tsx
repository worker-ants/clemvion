import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { Panel } from "./panel";
import { I18nProvider } from "@/lib/i18n";
import { sopCardKey } from "@/lib/sop-prompts";
import type { WidgetState } from "@/lib/widget-state";

// W6: panel.tsx Composer disabled 게이팅 + AI 처리 중 로딩 표시(§R6) 테스트.
// phase/pending 조합별 Composer enabled/disabled 검증 (eager 시작 핵심 UX).

beforeEach(() => {
  // 공유 BASE_ACTIONS vi.fn() 누적 호출 격리(향후 호출 검증 추가 대비).
  vi.clearAllMocks();
});

const BASE_CONFIG = {
  apiBase: "https://api.test",
  triggerEndpointPath: "t1",
};

const BASE_ACTIONS = {
  close: vi.fn(),
  submitMessage: vi.fn(),
  clickButton: vi.fn(),
  submitForm: vi.fn(),
  respondToSopCard: vi.fn(),
  newChat: vi.fn(),
  endConversation: vi.fn(),
};

function makeState(overrides: Partial<WidgetState>): WidgetState {
  return {
    phase: "awaiting_user_message",
    open: true,
    hidden: false,
    messages: [],
    pending: null,
    unread: 0,
    ...overrides,
  };
}

describe("Panel — EN 확인 다이얼로그 중첩 보간 (confirm.yesAria, §4)", () => {
  it("EN Provider → '새 대화' 확인 확정 버튼 aria-label 이 'Confirm Start new chat'", () => {
    render(
      <I18nProvider locale="en">
        <Panel
          state={makeState({ phase: "awaiting_user_message" })}
          config={BASE_CONFIG}
          actions={BASE_ACTIONS}
        />
      </I18nProvider>,
    );
    // 헤더 세션 컨트롤(active phase 노출) → "New chat" 클릭 → 확인 다이얼로그.
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    // 확정 버튼 aria-label = t("confirm.yesAria", { label: t("confirm.newYes") }) = "Confirm Start new chat".
    expect(screen.getByRole("button", { name: "Confirm Start new chat" })).toBeInTheDocument();
  });
});

describe("Panel — 에러 렌더 (i18n error.generic, §4)", () => {
  it("state.error 설정 시 role=alert 로 지역화 generic 문구 노출 — 원값 미노출", () => {
    render(
      <Panel
        state={makeState({ phase: "ended", error: "raw-internal-signal" })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    const alert = screen.getByRole("alert");
    // 표시=catalog error.generic(Provider 없음 → ko 기본), state.error 원값이 아님.
    expect(alert).toHaveTextContent("잠시 후 새 대화로 다시 시도");
    expect(alert).not.toHaveTextContent("raw-internal-signal");
  });

  it("state.unavailable 이면 generic 대신 이용 불가 안내를 보이고 「새 대화 시작」은 남긴다(REQ-WCWIDGET-057)", () => {
    render(
      <Panel
        state={makeState({ phase: "ended", error: "raw-internal-signal", unavailable: true })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("지금은 채팅을 이용할 수 없어요.");
    expect(alert).not.toHaveTextContent("일시적인 오류");
    expect(alert).not.toHaveTextContent("raw-internal-signal");
    expect(screen.getByRole("button", { name: "새 대화 시작" })).toBeInTheDocument();
  });
});

describe("Panel — Composer disabled 게이팅 (W6, §R6)", () => {
  it("phase=booting → Composer disabled", () => {
    render(
      <Panel
        state={makeState({ phase: "booting" })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.getByLabelText("메시지 입력")).toBeDisabled();
  });

  it("phase=streaming → Composer disabled", () => {
    render(
      <Panel
        state={makeState({ phase: "streaming" })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.getByLabelText("메시지 입력")).toBeDisabled();
  });

  it("phase=awaiting_user_message + pending=buttons → Composer disabled", () => {
    render(
      <Panel
        state={makeState({
          phase: "awaiting_user_message",
          pending: { type: "buttons", config: { buttons: [{ buttonId: "b1", label: "예" }] } },
        })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.getByLabelText("메시지 입력")).toBeDisabled();
  });

  it("phase=awaiting_user_message + pending=form → Composer disabled", () => {
    render(
      <Panel
        state={makeState({
          phase: "awaiting_user_message",
          pending: { type: "form", config: { fields: [] } },
        })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.getByLabelText("메시지 입력")).toBeDisabled();
  });

  it("phase=awaiting_user_message + pending.type=ai_conversation → Composer enabled", () => {
    render(
      <Panel
        state={makeState({
          phase: "awaiting_user_message",
          pending: { type: "ai_conversation", nodeId: "n1" },
        })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.getByLabelText("메시지 입력")).not.toBeDisabled();
  });

  it("phase=awaiting_user_message + pending=null → Composer enabled (ai_conversation 이전 상태)", () => {
    render(
      <Panel
        state={makeState({ phase: "awaiting_user_message", pending: null })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.getByLabelText("메시지 입력")).not.toBeDisabled();
  });

  it("phase=ended → Composer 자체 미렌더(입력창 없음), '새 대화 시작' 버튼 노출", () => {
    // 종료 화면에서는 Composer 를 disabled 가 아니라 아예 렌더하지 않는다(panel.tsx `!isEnded` 게이팅).
    render(
      <Panel
        state={makeState({ phase: "ended" })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.queryByLabelText("메시지 입력")).toBeNull();
    expect(screen.getByText("새 대화 시작")).not.toBeNull();
  });
});

describe("Panel — AI 처리 중 전송 버튼 로딩 표시 (§R6)", () => {
  it("phase=streaming → 전송 버튼이 로딩(aria-busy)·스피너, 입력은 여전히 비활성", () => {
    render(
      <Panel
        state={makeState({ phase: "streaming" })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    const btn = screen.getByLabelText("AI 응답 중");
    expect(btn).toHaveAttribute("aria-busy", "true");
    expect(btn).toBeDisabled();
    expect(btn.querySelector(".wc-composer-spinner")).not.toBeNull();
    // R6: AI 처리 중 자유 텍스트 입력은 계속 차단.
    expect(screen.getByLabelText("메시지 입력")).toBeDisabled();
  });

  it("phase=booting → 전송 버튼 로딩 표시(streaming 과 동등)", () => {
    render(
      <Panel
        state={makeState({ phase: "booting" })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    const btn = screen.getByLabelText("AI 응답 중");
    expect(btn).toHaveAttribute("aria-busy", "true");
    expect(btn).toBeDisabled();
    expect(btn.querySelector(".wc-composer-spinner")).not.toBeNull();
    expect(screen.getByLabelText("메시지 입력")).toBeDisabled();
  });

  it("phase=awaiting_user_message → 로딩 아님(전송 라벨, aria-busy 없음)", () => {
    render(
      <Panel
        state={makeState({ phase: "awaiting_user_message", pending: null })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.queryByLabelText("AI 응답 중")).toBeNull();
    expect(screen.getByLabelText("전송")).not.toHaveAttribute("aria-busy");
  });
});

describe("Panel — 헤더 세션 컨트롤(새 대화/종료) + 가벼운 확인 (§3.1)", () => {
  it.each(["streaming", "awaiting_user_message"] as const)(
    "대화 확립(%s) 이면 '새 대화'·'대화 종료' 컨트롤 노출",
    (phase) => {
      render(<Panel state={makeState({ phase })} config={BASE_CONFIG} actions={BASE_ACTIONS} />);
      // 헤더 컨트롤(라벨 '새 대화' / '대화 종료'). ended CTA '새 대화 시작' 과 라벨로 구분.
      expect(screen.getByRole("button", { name: "새 대화" })).not.toBeNull();
      expect(screen.getByRole("button", { name: "대화 종료" })).not.toBeNull();
    },
  );

  it("booting(세션 미확립·webhook in-flight) 이면 컨트롤 미노출 — 중복 webhook·미발사 cancel 차단", () => {
    render(<Panel state={makeState({ phase: "booting" })} config={BASE_CONFIG} actions={BASE_ACTIONS} />);
    expect(screen.queryByRole("button", { name: "새 대화" })).toBeNull();
    expect(screen.queryByRole("button", { name: "대화 종료" })).toBeNull();
  });

  it("ended 면 헤더 세션 컨트롤 미노출(대화 종료 CTA 로 충분)", () => {
    render(
      <Panel
        state={makeState({ phase: "ended", messages: [{ role: "assistant", text: "끝", source: "live" }] })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.queryByRole("button", { name: "새 대화" })).toBeNull();
    expect(screen.queryByRole("button", { name: "대화 종료" })).toBeNull();
  });

  it("collapsed/panel(대화 시작 전) 이면 헤더 세션 컨트롤 미노출", () => {
    render(
      <Panel
        state={makeState({ phase: "panel" })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.queryByRole("button", { name: "새 대화" })).toBeNull();
    expect(screen.queryByRole("button", { name: "대화 종료" })).toBeNull();
  });

  it("'대화 종료' 클릭 → 확인 바 노출, 즉시 endConversation 호출 안 함", () => {
    render(
      <Panel
        state={makeState({ phase: "awaiting_user_message" })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "대화 종료" }));
    expect(screen.getByRole("alertdialog")).not.toBeNull();
    expect(BASE_ACTIONS.endConversation).not.toHaveBeenCalled();
  });

  it("확인 바에서 '대화 종료 확정' → endConversation 호출", () => {
    render(
      <Panel
        state={makeState({ phase: "awaiting_user_message" })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "대화 종료" }));
    // 확정 버튼은 별도 접근성 이름("대화 종료 확정") — CSS 클래스 결합 없이 role 로 구분.
    fireEvent.click(screen.getByRole("button", { name: "대화 종료 확정" }));
    expect(BASE_ACTIONS.endConversation).toHaveBeenCalledTimes(1);
    expect(BASE_ACTIONS.newChat).not.toHaveBeenCalled();
  });

  it("'대화 종료' 확인바에서 '취소' → endConversation 미호출, 확인바 닫힘", () => {
    render(
      <Panel
        state={makeState({ phase: "awaiting_user_message" })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "대화 종료" }));
    fireEvent.click(screen.getByRole("button", { name: "확인 취소" }));
    expect(BASE_ACTIONS.endConversation).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("'새 대화' 확인 → newChat 호출, '취소' → 아무 액션 없음", () => {
    render(
      <Panel
        state={makeState({ phase: "awaiting_user_message" })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    // 취소 경로.
    fireEvent.click(screen.getByRole("button", { name: "새 대화" }));
    fireEvent.click(screen.getByRole("button", { name: "확인 취소" }));
    expect(BASE_ACTIONS.newChat).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // 확정 경로.
    fireEvent.click(screen.getByRole("button", { name: "새 대화" }));
    fireEvent.click(screen.getByRole("button", { name: "새 대화 시작 확정" }));
    expect(BASE_ACTIONS.newChat).toHaveBeenCalledTimes(1);
  });
});

describe("Panel — 명령 실패 안내 (error.commandFailed, REQ-WCWIDGET-053)", () => {
  it("commandFailed → role=alert 로 다시 보내라는 안내, 대화는 그대로(입력 가능 · 종료 화면 없음)", () => {
    render(
      <Panel
        state={makeState({ phase: "awaiting_user_message", commandFailed: true })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("요청을 처리하지 못했어요");
    expect(screen.queryByText("새 대화 시작")).toBeNull();
    expect(screen.getByLabelText("메시지 입력")).toBeEnabled();
  });

  it("EN Provider → 영어 안내", () => {
    render(
      <I18nProvider locale="en">
        <Panel
          state={makeState({ phase: "awaiting_user_message", commandFailed: true })}
          config={BASE_CONFIG}
          actions={BASE_ACTIONS}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("We couldn't process that");
  });

  it("안내가 새로 뜰 때만 보이는 자리로 스크롤한다(긴 폼 아래에 가려지지 않게)", () => {
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      const panel = (o: Partial<WidgetState>) => (
        <Panel state={makeState(o)} config={BASE_CONFIG} actions={BASE_ACTIONS} />
      );
      const { rerender } = render(panel({}));
      expect(scroll).not.toHaveBeenCalled();
      rerender(panel({ commandFailed: true }));
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll.mock.contexts[0]).toBe(screen.getByRole("alert"));
      rerender(panel({ commandFailed: true, unread: 1 }));
      expect(scroll).toHaveBeenCalledTimes(1);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("phase=ended 면 commandFailed 가 남아 있어도 안내를 그리지 않는다", () => {
    render(
      <Panel
        state={makeState({ phase: "ended", commandFailed: true })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.queryByText(/요청을 처리하지 못했어요/)).toBeNull();
  });

  it("commandFailed 없음 → 안내 없음", () => {
    render(<Panel state={makeState({})} config={BASE_CONFIG} actions={BASE_ACTIONS} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("fieldErrors 는 Form 표면으로, composerDraft 는 입력창으로 전달된다", () => {
    const { unmount } = render(
      <Panel
        state={makeState({
          phase: "awaiting_user_message",
          pending: { type: "form", config: { fields: [{ name: "email", label: "이메일" }] } },
          fieldErrors: { email: "이메일 형식이 아닙니다" },
        })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.getByLabelText("이메일")).toHaveAccessibleDescription("이메일 형식이 아닙니다");
    // Form 검증 실패는 필드 문구만 — 일반 명령 실패 안내는 그리지 않는다.
    expect(screen.queryByText(/요청을 처리하지 못했어요/)).toBeNull();
    unmount();

    render(
      <Panel
        state={makeState({ phase: "awaiting_user_message", composerDraft: { text: "되돌린 글" } })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.getByLabelText("메시지 입력")).toHaveValue("되돌린 글");
  });
});

describe("Panel — SOP 확인 카드 · 선택지 (CLE-WEBCHAT-ARCH 「SOP 확인 카드와 선택지」)", () => {
  const CARD = {
    caseId: "case-1",
    actionId: "act-1",
    version: 2,
    procedureName: "주소 변경",
    actionKind: "update",
    level: "confirm",
    summary: "배송지를 바꿉니다.",
    values: [
      { name: "address", label: "주소", value: "서울시", source: "user", aiGenerated: false, needsCheck: false, editable: true },
    ],
  };
  const SOP_PENDING = {
    type: "ai_conversation" as const,
    nodeId: "sop-1",
    config: {
      pendingConfirmations: [CARD],
      pendingChoices: [{ caseId: "case-2", options: [{ procedureId: "p1", label: "환불" }] }],
    },
  };

  it("카드와 선택지를 마지막 응답 아래에 그리고 입력창은 열어 둔다", () => {
    render(
      <Panel
        state={makeState({
          messages: [{ role: "assistant", text: "이렇게 바꿀까요?", source: "live" }],
          pending: SOP_PENDING,
        })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    const lastReply = screen.getByText("이렇게 바꿀까요?");
    const card = screen.getByRole("group", { name: "확인 요청: 주소 변경" });
    const choices = screen.getByRole("group", { name: "선택지" });
    // 마지막 응답 → 카드 → 선택지 순서(문서 순서).
    expect(lastReply.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.compareDocumentPosition(choices) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByLabelText("메시지 입력")).not.toBeDisabled();
  });

  it("카드 버튼 → respondToSopCard(카드, decision) · 선택지 → submitMessage(문구)", () => {
    render(<Panel state={makeState({ pending: SOP_PENDING })} config={BASE_CONFIG} actions={BASE_ACTIONS} />);
    fireEvent.click(screen.getByRole("button", { name: "확정" }));
    expect(BASE_ACTIONS.respondToSopCard).toHaveBeenCalledWith(
      expect.objectContaining({ caseId: "case-1", actionId: "act-1", version: 2 }),
      "confirm",
    );
    fireEvent.click(within(screen.getByRole("group", { name: "선택지" })).getByRole("button", { name: "환불" }));
    expect(BASE_ACTIONS.submitMessage).toHaveBeenCalledWith("환불");
  });

  it("state.sopCardsSent 에 든 카드는 버튼을 끈다", () => {
    render(
      <Panel
        state={makeState({ pending: SOP_PENDING, sopCardsSent: [sopCardKey(CARD)] })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.getByRole("button", { name: "확정" })).toBeDisabled();
    // 선택지는 카드 응답과 별개다 — 먼저 온 입력으로 턴이 돈다.
    expect(screen.getByRole("button", { name: "환불" })).toBeEnabled();
  });

  it("state.sopWaitGen 이 바뀌어야 카드를 처음 상태로 다시 그린다(같은 세대면 수정 중인 값이 남는다)", () => {
    const renderAt = (sopWaitGen: number) => (
      <Panel state={makeState({ pending: SOP_PENDING, sopWaitGen })} config={BASE_CONFIG} actions={BASE_ACTIONS} />
    );
    const { rerender } = render(renderAt(1));
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "주소" }), { target: { value: "부산시" } });

    rerender(renderAt(1));
    expect(screen.getByRole("textbox", { name: "주소" })).toHaveValue("부산시");

    rerender(renderAt(2));
    expect(screen.queryByRole("textbox", { name: "주소" })).toBeNull();
    expect(screen.getByRole("button", { name: "수정" })).toBeInTheDocument();
  });

  it("buttons · form 표면에는 카드를 그리지 않는다", () => {
    render(
      <Panel
        state={makeState({ pending: { type: "buttons", config: { buttons: [], pendingConfirmations: [CARD] } } })}
        config={BASE_CONFIG}
        actions={BASE_ACTIONS}
      />,
    );
    expect(screen.queryByRole("group", { name: /확인 요청/ })).toBeNull();
  });

  it("대기 표면이 없으면(응답 처리 중) 카드를 그리지 않는다", () => {
    render(<Panel state={makeState({ phase: "streaming", pending: null })} config={BASE_CONFIG} actions={BASE_ACTIONS} />);
    expect(screen.queryByRole("group", { name: /확인 요청/ })).toBeNull();
  });
});

describe("Panel — AI 가 띄운 폼(pendingFormToolCall)", () => {
  const aiForm = (toolCallId = "t1", type: "ai_conversation" | "ai_form_render" = "ai_conversation") => ({
    type: type as "ai_conversation",
    nodeId: "n1",
    config: { pendingFormToolCall: { toolCallId, formConfig: { fields: [{ name: "email", label: "이메일" }] } } },
  });
  const panel = (state: Partial<WidgetState>, actions = BASE_ACTIONS) => (
    <Panel
      state={makeState({ phase: "awaiting_user_message", sopWaitGen: 1, ...state })}
      config={BASE_CONFIG}
      actions={actions}
    />
  );

  it.each(["ai_conversation", "ai_form_render"] as const)("%s 대기에서 폼을 그리고 글 입력도 켜 둔다", (type) => {
    const submitForm = vi.fn();
    render(panel({ pending: aiForm("t1", type) }, { ...BASE_ACTIONS, submitForm }));
    expect(screen.getByLabelText("메시지 입력")).not.toBeDisabled();
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "a@b.c" } });
    fireEvent.click(screen.getByRole("button", { name: "제출" }));
    expect(submitForm).toHaveBeenCalledWith({ email: "a@b.c" });
  });

  it("필드 오류를 그 칸에 보인다", () => {
    render(panel({ pending: aiForm(), fieldErrors: { email: "형식이 맞지 않아요" } }));
    expect(screen.getByLabelText("이메일")).toHaveAccessibleDescription("형식이 맞지 않아요");
  });

  it("보낸 폼은 끄고 입력한 값을 남긴다. 실패하면 그대로 다시 켠다", () => {
    const { rerender } = render(panel({ pending: aiForm() }));
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "a@b.c" } });
    rerender(panel({ pending: aiForm(), phase: "streaming", aiFormSent: "t1" }));
    expect(screen.getByLabelText("이메일")).toBeDisabled();
    expect(screen.getByLabelText("메시지 입력")).toBeDisabled();
    rerender(panel({ pending: aiForm(), commandFailed: true }));
    expect(screen.getByLabelText("이메일")).not.toBeDisabled();
    expect(screen.getByLabelText("이메일")).toHaveValue("a@b.c");
  });

  it("다음 대기의 폼에는 앞 폼에 쓴 값이 남지 않는다", () => {
    const { rerender } = render(panel({ pending: aiForm("t1") }));
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "a@b.c" } });
    rerender(panel({ pending: aiForm("t2"), sopWaitGen: 2 }));
    expect(screen.getByLabelText("이메일")).toHaveValue("");
  });

  it("폼이 없는 다음 대기에서는 폼이 사라진다", () => {
    const { rerender } = render(panel({ pending: aiForm() }));
    rerender(panel({ pending: { type: "ai_conversation", nodeId: "n1", config: {} }, sopWaitGen: 2 }));
    expect(screen.queryByLabelText("이메일")).toBeNull();
  });

  it("글 없이 폼만 띄운 턴에는 빈 말풍선을 그리지 않는다", () => {
    const form = { type: "form", toolCallId: "t1", payload: { fields: [{ name: "email" }] } };
    const messages = [
      { role: "assistant" as const, text: "", source: "ai_assistant" as const, presentations: [form] },
      { role: "assistant" as const, text: "적어 주세요", source: "ai_assistant" as const, presentations: [form] },
    ];
    render(panel({ pending: aiForm(), messages }));
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["적어 주세요"]);
  });

  it("글이 없어도 그릴 표시물이 있으면 말풍선을 그린다", () => {
    const carousel = { type: "carousel", toolCallId: "t2", payload: { items: [{ title: "첫 상품" }] } };
    const messages = [{ role: "assistant" as const, text: "", source: "ai_assistant" as const, presentations: [carousel] }];
    render(panel({ pending: aiForm(), messages }));
    expect(screen.getByRole("listitem")).toHaveTextContent("첫 상품");
  });

  it("Form 노드가 이어지면 앞 노드의 폼에 쓴 값이 남지 않고 체크 기본값이 새로 들어간다", () => {
    const form = (nodeId: string, field: Record<string, unknown>) => ({
      type: "form" as const,
      nodeId,
      config: { fields: [field] },
    });
    const submitForm = vi.fn();
    const actions = { ...BASE_ACTIONS, submitForm };
    const { rerender } = render(panel({ pending: form("f1", { name: "email", label: "이메일" }) }, actions));
    fireEvent.change(screen.getByLabelText("이메일"), { target: { value: "a@b.c" } });
    rerender(panel({ pending: form("f2", { name: "agree", label: "동의", type: "checkbox" }) }, actions));
    fireEvent.click(screen.getByRole("button", { name: "제출" }));
    expect(submitForm).toHaveBeenCalledWith({ agree: false });
  });
});
