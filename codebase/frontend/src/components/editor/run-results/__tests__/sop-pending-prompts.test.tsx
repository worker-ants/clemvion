import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { SopPendingPrompts } from "../sop-pending-prompts";
import { parseSopEditedValue } from "@/lib/conversation/sop-prompts";
import { editor as enEditor } from "@/lib/i18n/dict/en/editor";
import { editor as koEditor } from "@/lib/i18n/dict/ko/editor";
import { useLocaleStore } from "@/lib/stores/locale-store";

/** 숫자 칸의 글이 형식에 맞지 않을 때의 안내. 받는 표기의 예시가 함께 나온다. */
const INVALID_NUMBER = "숫자로 입력해 주세요 (예: 1500 · 1,500 · 1.5).";

/** CLE-NODE-SOP-CARD 「확인 카드」 대기 출력의 카드 하나. */
const CARD = {
  caseId: "case-1",
  actionId: "act-1",
  version: 2,
  procedureName: "주문 취소",
  actionKind: "delete",
  level: "confirm",
  summary: "주문 #1001 을 취소합니다.",
  values: [
    {
      name: "orderId",
      label: "주문 번호",
      value: "1001",
      source: "api",
      aiGenerated: false,
      needsCheck: false,
      editable: false,
    },
    {
      name: "reason",
      label: "취소 사유",
      value: "단순 변심",
      source: "llm-composed",
      aiGenerated: true,
      needsCheck: true,
      editable: true,
    },
    {
      name: "qty",
      label: "수량",
      value: 1,
      source: "user",
      aiGenerated: false,
      needsCheck: false,
      editable: true,
    },
  ],
};

const CHOICE = {
  caseId: "case-2",
  options: [
    { procedureId: "p-refund", label: "환불" },
    { procedureId: "p-exchange", label: "교환" },
  ],
};

function renderPrompts(
  overrides: Partial<React.ComponentProps<typeof SopPendingPrompts>> = {},
) {
  // 부모처럼 보냈으면 `true` 를 돌려준다.
  const onRespond = vi.fn(() => true);
  const onChoose = vi.fn(() => true);
  const utils = render(
    <SopPendingPrompts
      conversationConfig={{ pendingConfirmations: [CARD], pendingChoices: [CHOICE] }}
      isDisabled={false}
      onRespond={onRespond}
      onChoose={onChoose}
      {...overrides}
    />,
  );
  return { ...utils, onRespond, onChoose };
}

describe("SopPendingPrompts — SOP 확인 카드 · 선택지", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: "ko" });
  });

  it("카드 · 선택지가 없으면 아무것도 그리지 않는다", () => {
    const { container } = renderPrompts({ conversationConfig: { message: "hi" } });
    expect(container).toBeEmptyDOMElement();
  });

  it("절차 이름 · 요약 · 값 표와 AI 작성 · 확인 필요 표시를 보인다", () => {
    renderPrompts();
    const card = screen.getByTestId("sop-confirmation-card");
    expect(within(card).getByText("주문 취소")).toBeInTheDocument();
    expect(within(card).getByText("삭제")).toBeInTheDocument();
    expect(within(card).getByText("고객 확인")).toBeInTheDocument();
    expect(within(card).getByText("주문 #1001 을 취소합니다.")).toBeInTheDocument();

    const reasonRow = within(card).getByRole("row", { name: /취소 사유/ });
    expect(within(reasonRow).getByText("단순 변심")).toBeInTheDocument();
    expect(within(reasonRow).getByText("AI 작성")).toBeInTheDocument();
    expect(within(reasonRow).getByText("확인 필요")).toBeInTheDocument();

    const orderRow = within(card).getByRole("row", { name: /주문 번호/ });
    expect(within(orderRow).queryByText("AI 작성")).not.toBeInTheDocument();
    expect(within(orderRow).queryByText("확인 필요")).not.toBeInTheDocument();
  });

  it("요약이 null 이면 요약 없음 문구를 보인다", () => {
    renderPrompts({
      conversationConfig: { pendingConfirmations: [{ ...CARD, summary: null }] },
    });
    expect(screen.getByText("요약이 없어요.")).toBeInTheDocument();
  });

  it("수준을 올린 이유가 있으면 보인다", () => {
    renderPrompts({
      conversationConfig: {
        pendingConfirmations: [
          { ...CARD, level: "approve", raisedBy: "금액이 커서 승인이 필요합니다." },
        ],
      },
    });
    expect(screen.getByText("승인 필요")).toBeInTheDocument();
    expect(screen.getByText("금액이 커서 승인이 필요합니다.")).toBeInTheDocument();
  });

  it("확정 · 취소는 카드 키 셋과 decision 을 싣고 서버가 남기는 버튼 문구를 함께 넘긴다", () => {
    const { onRespond } = renderPrompts();
    fireEvent.click(screen.getByRole("button", { name: "확정" }));
    expect(onRespond).toHaveBeenLastCalledWith(
      { decision: "confirm", caseId: "case-1", actionId: "act-1", version: 2 },
      "확정",
      {},
    );
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(onRespond).toHaveBeenLastCalledWith(
      { decision: "cancel", caseId: "case-1", actionId: "act-1", version: 2 },
      "취소",
      {},
    );
  });

  it("수정은 고칠 수 있는 값만 입력 칸으로 바꾸고 달라진 값만 changes 에 싣는다", () => {
    const { onRespond } = renderPrompts();
    fireEvent.click(screen.getByRole("button", { name: "수정" }));

    // api 출처 값은 고칠 수 없다.
    expect(screen.queryByRole("textbox", { name: "주문 번호" })).not.toBeInTheDocument();
    const reason = screen.getByRole("textbox", { name: "취소 사유" });
    expect(reason).toHaveValue("단순 변심");

    // 아직 바꾼 값이 없으면 보내지 않는다.
    const submit = screen.getByRole("button", { name: "변경 내용 보내기" });
    expect(submit).toBeDisabled();

    fireEvent.change(reason, { target: { value: "배송 지연" } });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    expect(onRespond).toHaveBeenCalledWith(
      {
        decision: "modify",
        caseId: "case-1",
        actionId: "act-1",
        version: 2,
        changes: { reason: "배송 지연" },
      },
      "수정",
      { "case-1:act-1:2": { qty: "1", reason: "배송 지연" } },
    );
    // 보낸 뒤에는 수정 칸을 닫는다.
    expect(screen.queryByRole("textbox", { name: "취소 사유" })).not.toBeInTheDocument();
  });

  it("보내지 못하면(false) 수정 칸과 고치던 글을 남기고, 다시 눌러 보낼 수 있다", () => {
    const onRespond = vi.fn(() => false);
    renderPrompts({ onRespond });
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "취소 사유" }), {
      target: { value: "배송 지연" },
    });
    fireEvent.click(screen.getByRole("button", { name: "변경 내용 보내기" }));

    expect(onRespond).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "취소 사유" })).toHaveValue("배송 지연");

    onRespond.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "변경 내용 보내기" }));
    expect(onRespond).toHaveBeenCalledTimes(2);
    expect(onRespond).toHaveBeenLastCalledWith(
      {
        decision: "modify",
        caseId: "case-1",
        actionId: "act-1",
        version: 2,
        changes: { reason: "배송 지연" },
      },
      "수정",
      { "case-1:act-1:2": { qty: "1", reason: "배송 지연" } },
    );
    expect(screen.queryByRole("textbox", { name: "취소 사유" })).not.toBeInTheDocument();
  });

  it("값이 없던 항목은 빈 칸으로 시작하고, 손대지 않으면 보내기를 잠근다", () => {
    const card = {
      ...CARD,
      values: [
        {
          name: "memo",
          label: "배송 메모",
          value: null,
          source: "default",
          aiGenerated: false,
          needsCheck: false,
          editable: true,
        },
      ],
    };
    const { onRespond } = renderPrompts({
      conversationConfig: { pendingConfirmations: [card] },
    });
    fireEvent.click(screen.getByRole("button", { name: "수정" }));

    const memo = screen.getByRole("textbox", { name: "배송 메모" });
    expect(memo).toHaveValue("");
    const submit = screen.getByRole("button", { name: "변경 내용 보내기" });
    expect(submit).toBeDisabled();

    fireEvent.change(memo, { target: { value: "문 앞" } });
    fireEvent.click(submit);
    expect(onRespond).toHaveBeenCalledWith(
      {
        decision: "modify",
        caseId: "case-1",
        actionId: "act-1",
        version: 2,
        changes: { memo: "문 앞" },
      },
      "수정",
      { "case-1:act-1:2": { memo: "문 앞" } },
    );
  });

  it("숫자 값에 숫자가 아닌 글을 넣으면 보내기를 잠그고 안내한다", () => {
    const { onRespond } = renderPrompts();
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    const qty = screen.getByRole("textbox", { name: "수량" });
    for (const text of ["", "세 개", "1,5", "0x10", "1e3"]) {
      fireEvent.change(qty, { target: { value: text } });
      expect(screen.getByText(INVALID_NUMBER)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "변경 내용 보내기" })).toBeDisabled();
    }
    expect(onRespond).not.toHaveBeenCalled();
  });

  it("숫자 칸은 값 이름으로 읽히고, 글이 틀린 동안만 안내가 그 칸의 설명으로 읽힌다", () => {
    renderPrompts();
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    const qty = screen.getByRole("textbox", { name: "수량" });
    expect(qty).not.toHaveAttribute("aria-invalid");
    expect(qty).not.toHaveAccessibleDescription();
    // 부호 키가 없는 자판이 뜨지 않게 자판 종류를 정하지 않는다.
    expect(qty).not.toHaveAttribute("inputmode");

    fireEvent.change(qty, { target: { value: "1,5" } });
    expect(qty).toBeInvalid();
    expect(qty).toHaveAccessibleDescription(INVALID_NUMBER);
    // 틀리지 않은 칸에는 안내가 붙지 않는다.
    expect(
      screen.getByRole("textbox", { name: "취소 사유" }),
    ).not.toHaveAccessibleDescription();

    fireEvent.change(qty, { target: { value: "-1,500" } });
    expect(qty).toBeValid();
    expect(qty).not.toHaveAccessibleDescription();
  });

  it("카드 둘에 이름이 같은 값이 있어도 오류 안내는 자기 카드의 것이 읽힌다", () => {
    const cardWith = (caseId: string, value: unknown) => ({
      ...CARD,
      caseId,
      values: [{ ...CARD.values[2], value }],
    });
    renderPrompts({
      conversationConfig: {
        // 안내 문구가 서로 달라야 다른 카드의 안내를 읽는 것이 드러난다.
        pendingConfirmations: [cardWith("case-1", 1), cardWith("case-2", { count: 1 })],
      },
    });
    const cards = screen.getAllByTestId("sop-confirmation-card");
    const [numberField, jsonField] = cards.map((card) => {
      fireEvent.click(within(card).getByRole("button", { name: "수정" }));
      const field = within(card).getByRole("textbox", { name: "수량" });
      fireEvent.change(field, { target: { value: "1,5" } });
      return field;
    });

    expect(numberField).toHaveAccessibleDescription(INVALID_NUMBER);
    expect(jsonField).toHaveAccessibleDescription("JSON 형식이 맞지 않아요.");
    expect(numberField.getAttribute("aria-describedby")).not.toBe(
      jsonField.getAttribute("aria-describedby"),
    );
  });

  it.each([
    ["한국어", koEditor.sopCard.invalidNumber],
    ["영어", enEditor.sopCard.invalidNumber],
  ])("숫자 칸의 %s 안내에 적은 예시는 모두 받는 표기다", (_locale, message) => {
    const examples = /\((?:예:|e\.g\.) (.+)\)/.exec(message)?.[1].split(" · ") ?? [];
    expect(examples).toHaveLength(3);
    expect(
      examples.filter((example) => !parseSopEditedValue("number", example).ok),
    ).toEqual([]);
  });

  it("숫자 값에 천 단위 쉼표를 찍은 글을 넣으면 수로 바꿔 보낸다", () => {
    const { onRespond } = renderPrompts();
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "수량" }), {
      target: { value: "1,000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "변경 내용 보내기" }));
    expect(onRespond).toHaveBeenCalledWith(
      expect.objectContaining({ decision: "modify", changes: { qty: 1000 } }),
      "수정",
      expect.anything(),
    );
  });

  it("값이 있던 글 칸을 비우고 보내면 빈 글을 바꾼 값으로 싣는다", () => {
    const { onRespond } = renderPrompts();
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "취소 사유" }), {
      target: { value: "" },
    });
    const submit = screen.getByRole("button", { name: "변경 내용 보내기" });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(onRespond).toHaveBeenCalledWith(
      expect.objectContaining({ decision: "modify", changes: { reason: "" } }),
      "수정",
      { "case-1:act-1:2": { qty: "1", reason: "" } },
    );
  });

  it("가려진 값은 수정 칸을 비워 두고, 비워 둔 채 보내면 그 값을 바꾸지 않는다", () => {
    const maskedCard = {
      ...CARD,
      values: [
        ...CARD.values,
        {
          name: "token",
          label: "인증 토큰",
          value: "***",
          source: "api",
          aiGenerated: false,
          needsCheck: false,
          editable: true,
        },
      ],
    };
    const { onRespond } = renderPrompts({
      conversationConfig: { pendingConfirmations: [maskedCard] },
    });
    fireEvent.click(screen.getByRole("button", { name: "수정" }));

    const token = screen.getByRole("textbox", { name: "인증 토큰" });
    expect(token).toHaveValue("");
    expect(
      screen.getByText("가려진 값이라 비워 뒀어요. 비워 두면 원래 값을 바꾸지 않아요."),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "취소 사유" }), {
      target: { value: "배송 지연" },
    });
    fireEvent.click(screen.getByRole("button", { name: "변경 내용 보내기" }));
    expect(onRespond).toHaveBeenCalledWith(
      expect.objectContaining({ decision: "modify", changes: { reason: "배송 지연" } }),
      "수정",
      { "case-1:act-1:2": { qty: "1", reason: "배송 지연", token: "" } },
    );
  });

  it("마스킹 마커를 그대로 넣으면 보내기를 잠그고 안내한다", () => {
    const { onRespond } = renderPrompts();
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "취소 사유" }), {
      target: { value: "***" },
    });
    expect(
      screen.getByText("가려진 값 표시는 그대로 보낼 수 없어요. 새 값을 넣어 주세요."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "변경 내용 보내기" })).toBeDisabled();
    expect(onRespond).not.toHaveBeenCalled();
  });

  it("돌아가기를 누르면 입력 칸을 닫고 버튼 셋으로 돌아간다", () => {
    renderPrompts();
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.click(screen.getByRole("button", { name: "돌아가기" }));
    expect(screen.getByRole("button", { name: "확정" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "취소 사유" })).not.toBeInTheDocument();
  });

  it("고칠 수 있는 값이 없으면 수정 버튼을 잠근다", () => {
    renderPrompts({
      conversationConfig: {
        pendingConfirmations: [{ ...CARD, values: [CARD.values[0]] }],
      },
    });
    expect(screen.getByRole("button", { name: "수정" })).toBeDisabled();
  });

  it("취소만 받는 카드는 취소 버튼만 보이고 값은 고칠 수 없는 글로 보인다", () => {
    const { onRespond } = renderPrompts({
      conversationConfig: {
        pendingConfirmations: [{ ...CARD, level: "approve", allowedDecisions: ["cancel"] }],
      },
      // 확정하기 전에 고치던 글이 남아 있어도 수정 칸을 열지 않는다.
      initialDrafts: { "case-1:act-1:2": { reason: "고치던 글", qty: "3" } },
    });
    const card = screen.getByTestId("sop-confirmation-card");
    expect(within(card).getAllByRole("button").map((b) => b.textContent)).toEqual(["취소"]);
    expect(within(card).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(card).getByText("단순 변심")).toBeInTheDocument();

    fireEvent.click(within(card).getByRole("button", { name: "취소" }));
    expect(onRespond).toHaveBeenLastCalledWith(
      { decision: "cancel", caseId: "case-1", actionId: "act-1", version: 2 },
      "취소",
      expect.anything(),
    );
  });

  it("받지 않는 응답의 버튼만 빠진다", () => {
    renderPrompts({
      conversationConfig: {
        pendingConfirmations: [{ ...CARD, allowedDecisions: ["cancel", "confirm"] }],
      },
    });
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["확정", "취소"]);
  });

  it("선택지 버튼을 누르면 그 문구를 넘긴다", () => {
    const { onChoose } = renderPrompts();
    const group = screen.getByTestId("sop-choice");
    fireEvent.click(within(group).getByRole("button", { name: "교환" }));
    expect(onChoose).toHaveBeenCalledWith("교환");
  });

  it("AI 응답을 기다리는 동안은 카드 · 선택지 버튼을 잠근다", () => {
    const { onRespond, onChoose } = renderPrompts({ isDisabled: true });
    for (const name of ["확정", "취소", "수정", "환불", "교환"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
    fireEvent.click(screen.getByRole("button", { name: "확정" }));
    expect(onRespond).not.toHaveBeenCalled();
    expect(onChoose).not.toHaveBeenCalled();
  });

  it("응답 콜백이 없으면 카드 버튼만 잠그고 선택지는 그대로 둔다", () => {
    renderPrompts({ onRespond: undefined });
    expect(screen.getByRole("button", { name: "확정" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "환불" })).toBeEnabled();
  });

  it("영어 화면에서는 누른 버튼의 영어 이름을 사용자 메시지 문구로 넘긴다", () => {
    useLocaleStore.setState({ locale: "en" });
    const { onRespond } = renderPrompts();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onRespond).toHaveBeenCalledWith(
      { decision: "cancel", caseId: "case-1", actionId: "act-1", version: 2 },
      "Cancel",
      {},
    );
  });

  it("참거짓 값은 선택 상자로 고치고 바꾼 값만 보낸다", () => {
    const card = {
      ...CARD,
      values: [
        {
          name: "notify",
          label: "알림 여부",
          value: true,
          source: "user",
          aiGenerated: false,
          needsCheck: false,
          editable: true,
        },
      ],
    };
    const { onRespond } = renderPrompts({
      conversationConfig: { pendingConfirmations: [card] },
    });
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    const select = screen.getByRole("combobox", { name: "알림 여부" });
    expect(select).toHaveValue("true");
    fireEvent.change(select, { target: { value: "false" } });
    fireEvent.click(screen.getByRole("button", { name: "변경 내용 보내기" }));
    expect(onRespond).toHaveBeenCalledWith(
      expect.objectContaining({ decision: "modify", changes: { notify: false } }),
      "수정",
      { "case-1:act-1:2": { notify: "false" } },
    );
  });

  it("JSON 값은 글 상자로 고치고 형식이 틀리면 안내하며 보내기를 잠근다", () => {
    const card = {
      ...CARD,
      values: [
        {
          name: "address",
          label: "주소",
          value: { city: "서울" },
          source: "user",
          aiGenerated: false,
          needsCheck: false,
          editable: true,
        },
      ],
    };
    const { onRespond } = renderPrompts({
      conversationConfig: { pendingConfirmations: [card] },
    });
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    const box = screen.getByRole("textbox", { name: "주소" });
    fireEvent.change(box, { target: { value: "{ city:" } });
    expect(screen.getByText("JSON 형식이 맞지 않아요.")).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "변경 내용 보내기" });
    expect(submit).toBeDisabled();

    fireEvent.change(box, { target: { value: '{"city":"부산"}' } });
    expect(screen.queryByText("JSON 형식이 맞지 않아요.")).not.toBeInTheDocument();
    fireEvent.click(submit);
    expect(onRespond).toHaveBeenCalledWith(
      expect.objectContaining({ changes: { address: { city: "부산" } } }),
      "수정",
      { "case-1:act-1:2": { address: '{"city":"부산"}' } },
    );
  });

  it("같은 요청 건이 새 버전 카드를 내면 수정 중이던 글을 버린다", () => {
    const { rerender } = renderPrompts();
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "취소 사유" }), {
      target: { value: "고치는 중" },
    });
    rerender(
      <SopPendingPrompts
        conversationConfig={{ pendingConfirmations: [{ ...CARD, version: 3 }] }}
        isDisabled={false}
        onRespond={vi.fn(() => true)}
        onChoose={vi.fn(() => true)}
      />,
    );
    expect(screen.queryByRole("textbox", { name: "취소 사유" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "확정" })).toBeInTheDocument();
  });

  // CLE-EXEC-PREVIEW-STORE 「보낸 카드 응답과 폼이 실패했을 때」 — 카드가 여럿이면 응답 하나에 모두 내려가므로
  // 답하지 않은 카드의 열린 수정 칸도 함께 넘겨야 되살릴 수 있다.
  it("응답할 때 수정 칸을 열어 둔 모든 카드의 글을 함께 넘긴다", () => {
    const other = { ...CARD, caseId: "case-9", actionId: "act-9", version: 1 };
    const { onRespond } = renderPrompts({
      conversationConfig: { pendingConfirmations: [CARD, other] },
    });
    const [first, second] = screen.getAllByTestId("sop-confirmation-card");
    fireEvent.click(within(second).getByRole("button", { name: "수정" }));
    fireEvent.change(within(second).getByRole("textbox", { name: "취소 사유" }), {
      target: { value: "고치는 중" },
    });

    fireEvent.click(within(first).getByRole("button", { name: "확정" }));

    expect(onRespond).toHaveBeenCalledWith(
      { decision: "confirm", caseId: "case-1", actionId: "act-1", version: 2 },
      "확정",
      { "case-9:act-9:1": { reason: "고치는 중", qty: "1" } },
    );
  });

  it("initialDrafts 에 글이 있는 카드는 수정 칸을 연 채로 그 글을 채우고, 바로 다시 보낼 수 있다", () => {
    const other = { ...CARD, caseId: "case-9", actionId: "act-9", version: 1 };
    const { onRespond } = renderPrompts({
      conversationConfig: { pendingConfirmations: [CARD, other] },
      initialDrafts: { "case-1:act-1:2": { reason: "배송 지연", qty: "1" } },
    });
    const [first, second] = screen.getAllByTestId("sop-confirmation-card");
    expect(within(first).getByRole("textbox", { name: "취소 사유" })).toHaveValue("배송 지연");
    // 수정 칸을 열지 않았던 카드는 처음 모습이다.
    expect(within(second).getByRole("button", { name: "확정" })).toBeInTheDocument();

    fireEvent.click(within(first).getByRole("button", { name: "변경 내용 보내기" }));
    expect(onRespond).toHaveBeenCalledWith(
      {
        decision: "modify",
        caseId: "case-1",
        actionId: "act-1",
        version: 2,
        changes: { reason: "배송 지연" },
      },
      "수정",
      { "case-1:act-1:2": { reason: "배송 지연", qty: "1" } },
    );
  });

  it("수정 중에 AI 응답을 기다리게 되면 변경 내용 보내기를 잠근다", () => {
    const onRespond = vi.fn(() => true);
    const props = {
      conversationConfig: { pendingConfirmations: [CARD] },
      onRespond,
      onChoose: vi.fn(() => true),
    };
    const { rerender } = render(<SopPendingPrompts {...props} isDisabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "수정" }));
    fireEvent.change(screen.getByRole("textbox", { name: "취소 사유" }), {
      target: { value: "배송 지연" },
    });
    const submit = screen.getByRole("button", { name: "변경 내용 보내기" });
    expect(submit).toBeEnabled();
    rerender(<SopPendingPrompts {...props} isDisabled={true} />);
    expect(screen.getByRole("button", { name: "변경 내용 보내기" })).toBeDisabled();
    expect(onRespond).not.toHaveBeenCalled();
  });
});
