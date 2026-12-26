import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { I18nProvider } from "@/lib/i18n";
import { sopCardKey } from "@/lib/sop-prompts";
import { SopPrompts } from "./sop-card";

// SOP 확인 카드 · 선택지 렌더와 응답(CLE-WEBCHAT-ARCH 「SOP 확인 카드와 선택지」, NERV Task CLE-T-A5ENNW).

const CARD = {
  caseId: "case-1",
  actionId: "act-1",
  version: 3,
  procedureName: "주소 변경",
  actionKind: "update",
  level: "confirm",
  summary: "배송지를 바꿉니다.",
  values: [
    { name: "address", label: "주소", value: "서울시 중구", source: "user", aiGenerated: false, needsCheck: false, editable: true },
    { name: "memo", label: "메모", value: "문 앞", source: "llm-composed", aiGenerated: true, needsCheck: true, editable: true },
    { name: "qty", label: "수량", value: 2, source: "default", aiGenerated: false, needsCheck: false, editable: true },
    { name: "orderId", label: "주문 번호", value: 1001, source: "api", aiGenerated: false, needsCheck: false, editable: false },
  ],
};
const READONLY_CARD = {
  ...CARD,
  caseId: "case-2",
  actionId: "act-2",
  procedureName: "환불",
  summary: null,
  values: [{ name: "orderId", label: "주문 번호", value: 1001, source: "api", aiGenerated: false, needsCheck: false, editable: false }],
};
const CARD_KEY = sopCardKey(CARD);

function renderPrompts(
  config: Record<string, unknown> | undefined,
  opts: { sentCards?: string[]; locale?: "ko" | "en" } = {},
) {
  const onRespond = vi.fn();
  const onChoose = vi.fn();
  const ui = <SopPrompts config={config} sentCards={opts.sentCards} onRespond={onRespond} onChoose={onChoose} />;
  const view = render(opts.locale ? <I18nProvider locale={opts.locale}>{ui}</I18nProvider> : ui);
  return { onRespond, onChoose, ...view };
}

describe("SopPrompts — 확인 카드 렌더", () => {
  it("절차 이름 · 요약 · 값 표를 그리고 AI 작성 · 확인 필요 표시를 그 값에 붙인다", () => {
    renderPrompts({ pendingConfirmations: [CARD] });
    const card = screen.getByRole("group", { name: "확인 요청: 주소 변경" });
    expect(within(card).getByText("주소 변경")).toBeInTheDocument();
    expect(within(card).getByText("배송지를 바꿉니다.")).toBeInTheDocument();

    const addressRow = within(card).getByRole("row", { name: /주소/ });
    expect(addressRow).toHaveTextContent("서울시 중구");
    expect(addressRow).not.toHaveTextContent("AI 작성");
    expect(addressRow).not.toHaveTextContent("확인 필요");

    const memoRow = within(card).getByRole("row", { name: /메모/ });
    expect(memoRow).toHaveTextContent("문 앞");
    expect(memoRow).toHaveTextContent("AI 작성");
    expect(memoRow).toHaveTextContent("확인 필요");

    expect(within(card).getByRole("row", { name: /주문 번호/ })).toHaveTextContent("1001");
  });

  it("summary 가 null 이면 「요약 없음」", () => {
    renderPrompts({ pendingConfirmations: [READONLY_CARD] });
    expect(screen.getByRole("group", { name: "확인 요청: 환불" })).toHaveTextContent("요약 없음");
  });

  it("카드가 여럿이면 받은 순서대로 그린다", () => {
    renderPrompts({ pendingConfirmations: [READONLY_CARD, CARD] });
    const names = screen.getAllByRole("group", { name: /^확인 요청/ }).map((g) => g.getAttribute("aria-label"));
    expect(names).toEqual(["확인 요청: 환불", "확인 요청: 주소 변경"]);
  });

  it("카드 · 선택지가 없으면 아무것도 그리지 않는다", () => {
    const { container } = renderPrompts({ conversationId: "x" });
    expect(container).toBeEmptyDOMElement();
  });
});

describe("SopPrompts — 카드 응답", () => {
  it("「확정」 → confirm · 「취소」 → cancel 로 그 카드를 넘긴다", () => {
    const { onRespond } = renderPrompts({ pendingConfirmations: [CARD] });
    fireEvent.click(screen.getByRole("button", { name: "확정" }));
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(onRespond).toHaveBeenNthCalledWith(1, expect.objectContaining({ caseId: "case-1", actionId: "act-1", version: 3 }), "confirm");
    expect(onRespond).toHaveBeenNthCalledWith(2, expect.objectContaining({ caseId: "case-1" }), "cancel");
  });

  it("카드가 여럿이면 누른 카드의 키를 넘긴다", () => {
    const { onRespond } = renderPrompts({ pendingConfirmations: [CARD, READONLY_CARD] });
    const refund = screen.getByRole("group", { name: "확인 요청: 환불" });
    fireEvent.click(within(refund).getByRole("button", { name: "확정" }));
    expect(onRespond).toHaveBeenCalledWith(expect.objectContaining({ caseId: "case-2", actionId: "act-2" }), "confirm");
  });

  it("「수정」은 editable 값만 입력칸으로 바꾸고 바꾼 값만 changes 로 보낸다", () => {
    const { onRespond } = renderPrompts({ pendingConfirmations: [CARD] });
    fireEvent.click(screen.getByRole("button", { name: "수정" }));

    // editable 값만 입력칸이다. api 출처(주문 번호)는 고칠 수 없다.
    expect(screen.getByRole("textbox", { name: "주소" })).toHaveValue("서울시 중구");
    expect(screen.getByRole("textbox", { name: "메모" })).toHaveValue("문 앞");
    expect(screen.getByRole("textbox", { name: "수량" })).toHaveValue("2");
    expect(screen.queryByRole("textbox", { name: "주문 번호" })).toBeNull();
    // 수정 중에는 확정 · 취소 대신 보내기 · 돌아가기를 보인다.
    expect(screen.queryByRole("button", { name: "확정" })).toBeNull();

    const send = screen.getByRole("button", { name: "변경 내용 보내기" });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "주소" }), { target: { value: "부산시 해운대구" } });
    fireEvent.change(screen.getByRole("textbox", { name: "수량" }), { target: { value: "5" } });
    expect(send).toBeEnabled();
    fireEvent.click(send);

    expect(onRespond).toHaveBeenCalledTimes(1);
    expect(onRespond).toHaveBeenCalledWith(expect.objectContaining({ caseId: "case-1" }), "modify", {
      address: "부산시 해운대구",
      qty: 5,
    });
  });

  it("값을 원래대로 되돌리면 보낼 변경이 없다", () => {
    renderPrompts({ pendingConfirmations: [CARD] });
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    const address = screen.getByRole("textbox", { name: "주소" });
    fireEvent.change(address, { target: { value: "부산시" } });
    fireEvent.change(address, { target: { value: "서울시 중구" } });
    expect(screen.getByRole("button", { name: "변경 내용 보내기" })).toBeDisabled();
  });

  it("「돌아가기」는 보내지 않고 카드 보기로 돌아간다", () => {
    const { onRespond } = renderPrompts({ pendingConfirmations: [CARD] });
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "주소" }), { target: { value: "부산시" } });
    fireEvent.click(screen.getByRole("button", { name: "돌아가기" }));
    expect(onRespond).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("row", { name: /주소/ })).toHaveTextContent("서울시 중구");
  });

  it("고칠 수 있는 값이 없으면 「수정」 버튼이 없다", () => {
    renderPrompts({ pendingConfirmations: [READONLY_CARD] });
    expect(screen.getByRole("button", { name: "확정" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "수정" })).toBeNull();
  });

  it("취소만 받는 카드는 「취소」만 보이고 고칠 수 있는 값이 있어도 「수정」이 없다", () => {
    const { onRespond } = renderPrompts({ pendingConfirmations: [{ ...CARD, allowedDecisions: ["cancel"] }] });
    const card = screen.getByRole("group", { name: "확인 요청: 주소 변경" });
    expect(within(card).getAllByRole("button").map((b) => b.textContent)).toEqual(["취소"]);
    expect(within(card).getByRole("row", { name: /주소/ })).toHaveTextContent("서울시 중구");

    fireEvent.click(within(card).getByRole("button", { name: "취소" }));
    expect(onRespond).toHaveBeenCalledWith(expect.objectContaining({ caseId: "case-1" }), "cancel");
  });

  it("수정하던 카드가 같은 세대에서 취소만 받게 되면 입력칸을 닫는다", () => {
    const { rerender } = renderPrompts({ pendingConfirmations: [CARD] });
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    expect(screen.getByRole("textbox", { name: "주소" })).toBeInTheDocument();

    rerender(
      <SopPrompts
        config={{ pendingConfirmations: [{ ...CARD, allowedDecisions: ["cancel"] }] }}
        onRespond={vi.fn()}
        onChoose={vi.fn()}
      />,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["취소"]);
  });

  it("응답을 보낸 카드는 버튼을 끈다 · 다른 카드는 그대로", () => {
    renderPrompts({ pendingConfirmations: [CARD, READONLY_CARD] }, { sentCards: [CARD_KEY] });
    const sent = screen.getByRole("group", { name: "확인 요청: 주소 변경" });
    for (const name of ["확정", "취소", "수정"]) {
      expect(within(sent).getByRole("button", { name })).toBeDisabled();
    }
    const other = screen.getByRole("group", { name: "확인 요청: 환불" });
    expect(within(other).getByRole("button", { name: "확정" })).toBeEnabled();
  });

  it("수정 중 보낸 카드는 입력칸과 버튼을 모두 끈다", () => {
    const { rerender, onRespond, onChoose } = renderPrompts({ pendingConfirmations: [CARD] });
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "주소" }), { target: { value: "부산시" } });
    rerender(
      <SopPrompts
        config={{ pendingConfirmations: [CARD] }}
        sentCards={[CARD_KEY]}
        onRespond={onRespond}
        onChoose={onChoose}
      />,
    );
    expect(screen.getByRole("textbox", { name: "주소" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "변경 내용 보내기" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "돌아가기" })).toBeDisabled();
  });
});

describe("SopPrompts — 같은 카드를 다시 그릴 때", () => {
  function setup(generation: number, sent: boolean) {
    return (
      <SopPrompts
        config={{ pendingConfirmations: [CARD] }}
        sentCards={sent ? [CARD_KEY] : []}
        generation={generation}
        onRespond={vi.fn()}
        onChoose={vi.fn()}
      />
    );
  }

  it("응답 실패로 버튼만 다시 켜지면(같은 세대) 수정 모드와 입력 값이 남는다", () => {
    const { rerender } = render(setup(1, false));
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "주소" }), { target: { value: "부산시" } });
    rerender(setup(1, true));
    rerender(setup(1, false));
    expect(screen.getByRole("textbox", { name: "주소" })).toHaveValue("부산시");
    expect(screen.getByRole("textbox", { name: "주소" })).not.toBeDisabled();
  });

  it("새 대기 표면으로 같은 키의 카드가 다시 오면(세대가 바뀜) 처음 상태로 그린다", () => {
    const { rerender } = render(setup(1, false));
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "주소" }), { target: { value: "부산시" } });
    rerender(setup(2, false));
    expect(screen.queryByRole("textbox", { name: "주소" })).toBeNull();
    expect(screen.getByRole("button", { name: "수정" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    expect(screen.getByRole("textbox", { name: "주소" })).toHaveValue("서울시 중구");
  });
});

describe("SopPrompts — 서버가 정한 이름이 겹치거나 특별할 때", () => {
  it("값 이름이 __proto__ 여도 고친 값을 changes 에 싣는다", () => {
    const card = {
      ...CARD,
      values: [{ name: "__proto__", label: "특수", value: "a", source: "user", aiGenerated: false, needsCheck: false, editable: true }],
    };
    const { onRespond } = renderPrompts({ pendingConfirmations: [card] });
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "특수" }), { target: { value: "b" } });
    const send = screen.getByRole("button", { name: "변경 내용 보내기" });
    expect(send).toBeEnabled();
    fireEvent.click(send);

    const changes = onRespond.mock.calls[0][2] as Record<string, unknown>;
    expect(Object.keys(changes)).toEqual(["__proto__"]);
    expect(Object.getOwnPropertyDescriptor(changes, "__proto__")?.value).toBe("b");
    expect(JSON.stringify(changes)).toBe('{"__proto__":"b"}');
  });

  it("카드 키 · 요청 건 · 절차 ID · 값 이름이 겹쳐도 React key 경고 없이 모두 그린다", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const value = CARD.values[0];
    renderPrompts({
      pendingConfirmations: [
        { ...CARD, values: [value, { ...value, label: "주소 2" }] },
        CARD,
      ],
      pendingChoices: [
        { caseId: "c1", options: [{ procedureId: "p1", label: "가" }, { procedureId: "p1", label: "나" }] },
        { caseId: "c1", options: [{ procedureId: "p2", label: "다" }] },
      ],
    });
    expect(screen.getAllByRole("group", { name: "확인 요청: 주소 변경" })).toHaveLength(2);
    expect(screen.getAllByRole("row", { name: /주소/ })).toHaveLength(3);
    expect(screen.getAllByRole("group", { name: "선택지" })).toHaveLength(2);
    for (const label of ["가", "나", "다"]) expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    const keyWarnings = error.mock.calls.filter((args) => String(args[0]).includes("same key"));
    expect(keyWarnings).toEqual([]);
    error.mockRestore();
  });
});

describe("SopPrompts — 선택지", () => {
  const CHOICES = {
    pendingChoices: [
      { caseId: "c1", options: [{ procedureId: "p1", label: "주소 변경" }, { procedureId: "p2", label: "환불" }] },
    ],
  };

  it("선택지를 문구 버튼으로 그리고 누르면 그 문구를 넘긴다", () => {
    const { onChoose } = renderPrompts(CHOICES);
    const group = screen.getByRole("group", { name: "선택지" });
    fireEvent.click(within(group).getByRole("button", { name: "환불" }));
    expect(onChoose).toHaveBeenCalledWith("환불");
  });

  it("카드와 선택지가 함께 오면 둘 다 그린다 · 카드가 먼저", () => {
    renderPrompts({ ...CHOICES, pendingConfirmations: [READONLY_CARD] });
    const groups = screen.getAllByRole("group").map((g) => g.getAttribute("aria-label"));
    expect(groups).toEqual(["확인 요청: 환불", "선택지"]);
  });
});

describe("SopPrompts — locale", () => {
  it("en → 버튼 · 표시 · 안내 문구는 locale 을 따르고 카드 문구는 노드가 만든 그대로", () => {
    renderPrompts({ pendingConfirmations: [CARD, READONLY_CARD] }, { locale: "en" });
    const card = screen.getByRole("group", { name: "Confirmation request: 주소 변경" });
    expect(within(card).getByRole("button", { name: "Confirm" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(within(card).getByText("배송지를 바꿉니다.")).toBeInTheDocument();
    expect(within(card).getByRole("row", { name: /메모/ })).toHaveTextContent("AI-generated");
    expect(within(card).getByRole("row", { name: /메모/ })).toHaveTextContent("Needs review");
    expect(screen.getByRole("group", { name: "Confirmation request: 환불" })).toHaveTextContent("No summary");

    fireEvent.click(within(card).getByRole("button", { name: "Edit" }));
    expect(within(card).getByRole("button", { name: "Send changes" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Back" })).toBeInTheDocument();
  });
});
