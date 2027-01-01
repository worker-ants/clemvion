/**
 * 뷰어가 입력 대기 중인 실행이나 재시도할 수 있는 대화를 열었을 때(REQ-WSPACE-075, NERV Task `CLE-T-65D8GX`).
 *
 * 무엇을 묻고 있는지는 그대로 보이고, 실행을 이어 가는 입력만 꺼지고, 이유가 결과 상세 위쪽에 보인다.
 * 서버의 거부(REQ-WSPACE-074)는 백엔드 `viewer-resume-guard.e2e-spec.ts` 가 본다.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { ResultDetail } from "../result-detail";
import type { NodeResult } from "@/lib/stores/execution-store";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  resetWorkspaceViewer,
  seedWorkspaceViewer,
} from "@/test/seed-workspace-viewer";
import { ctS15RetryableFailedConversation } from "./fixtures/conversation-scenarios";

const { wsEmitMock, continueExecutionMock } = vi.hoisted(() => ({
  wsEmitMock: vi.fn(),
  continueExecutionMock: vi.fn(),
}));
vi.mock("@/lib/websocket/ws-client", () => ({
  getWsClient: () => ({
    emit: wsEmitMock,
    once: vi.fn(),
    isConnected: () => true,
  }),
}));
vi.mock("@/lib/api/executions", () => ({
  executionsApi: { continueExecution: continueExecutionMock },
}));
vi.mock("@/lib/api/sop-trace", () => ({
  sopTraceApi: { listAll: vi.fn(() => Promise.resolve([])) },
}));
vi.mock("@/lib/node-definitions", async () => {
  const { NODE_CAPABILITIES } = await import("@/test/node-capabilities");
  return {
    getNodeDefinition: (type: string) => {
      const defs: Record<string, { label: string; category: string }> = {
        ai_agent: { label: "AI Agent", category: "ai" },
        sop_agent: { label: "SOP Agent", category: "ai" },
        carousel: { label: "Carousel", category: "presentation" },
        form: { label: "Form", category: "presentation" },
        template: { label: "Template", category: "presentation" },
      };
      return defs[type] && { ...defs[type], ...NODE_CAPABILITIES[type] };
    },
    getCategoryColor: () => "#10B981",
  };
});

const NOTICE =
  "편집자 이상만 응답하거나 다시 시도할 수 있어요. 지금 역할로는 내용만 볼 수 있어요.";

type DetailProps = React.ComponentProps<typeof ResultDetail>;

const callbacks = {
  onFormSubmit: vi.fn(),
  onButtonClick: vi.fn(),
  onConversationEnd: vi.fn(),
  onSopConfirmationRespond: vi.fn(),
  onAiRenderFormSubmit: vi.fn(),
};

function renderDetail(
  result: Partial<NodeResult>,
  props: Partial<DetailProps> = {},
) {
  return render(
    <ResultDetail
      result={{
        nodeId: "n1",
        nodeLabel: "My Node",
        nodeType: "form",
        nodeCategory: "presentation",
        status: "waiting_for_input",
        duration: undefined,
        outputData: null,
        ...result,
      }}
      isWaitingForm={false}
      formConfig={null}
      isWaitingButtons={false}
      buttonConfig={null}
      isWaitingConversation={false}
      conversationConfig={null}
      conversationMessages={[]}
      selectedConversationItemIndex={null}
      isWaitingAiResponse={false}
      executionId="exec-1"
      {...callbacks}
      {...props}
    />,
  );
}

/** 명령도 REST 재개도 나가지 않고, 입력 대기를 푸는 콜백도 불리지 않는다. */
function expectNothingSent() {
  expect(wsEmitMock).not.toHaveBeenCalled();
  expect(continueExecutionMock).not.toHaveBeenCalled();
  for (const callback of Object.values(callbacks)) {
    expect(callback).not.toHaveBeenCalled();
  }
}

const AI_NODE = {
  nodeId: "ai-node",
  nodeType: "ai_agent",
  nodeCategory: "ai",
} as const;

const PORT_BUTTON = { id: "approve", label: "승인", type: "port" };
const LINK_BUTTON = {
  id: "docs",
  label: "문서",
  type: "link",
  url: "https://example.com",
};

const renderForm = () =>
  renderDetail(
    {},
    {
      isWaitingForm: true,
      formConfig: {
        title: "환불 승인",
        fields: [
          { name: "reason", type: "text", label: "사유" },
          {
            name: "kind",
            type: "select",
            label: "종류",
            options: [{ label: "전액", value: "full" }],
          },
        ],
      },
    },
  );

const renderButtons = (buttons: unknown[]) =>
  renderDetail(
    { nodeType: "http_request", nodeCategory: "integration" },
    { isWaitingButtons: true, buttonConfig: { buttons } },
  );

const renderCarousel = () =>
  renderDetail(
    {
      nodeType: "carousel",
      outputData: {
        config: {
          mode: "static",
          layout: "card",
          items: [
            {
              title: "슬라이드",
              description: "설명",
              buttons: [PORT_BUTTON, LINK_BUTTON],
            },
          ],
        },
        output: {},
      },
    },
    { isWaitingButtons: true, buttonConfig: { buttons: [] } },
  );

/** 노드 전체에 붙은 버튼(`buttonConfig`). 항목 버튼과 다른 블록이 그린다. */
const renderTemplate = () =>
  renderDetail(
    {
      nodeType: "template",
      outputData: {
        config: {
          outputFormat: "text",
          buttonConfig: { buttons: [PORT_BUTTON, LINK_BUTTON] },
        },
        output: { rendered: "환불을 승인할까요?" },
      },
    },
    {
      isWaitingButtons: true,
      buttonConfig: { buttons: [PORT_BUTTON, LINK_BUTTON] },
    },
  );

const renderConversation = (props: Partial<DetailProps> = {}) =>
  renderDetail(AI_NODE, {
    isWaitingConversation: true,
    conversationConfig: { messages: [], turnCount: 1, maxTurns: 5 },
    conversationMessages: [
      { type: "assistant", content: "무엇을 도와드릴까요?", turnIndex: 1 },
    ],
    ...props,
  });

const renderSopCard = () =>
  renderConversation({
    conversationConfig: {
      messages: [],
      turnCount: 1,
      maxTurns: 20,
      pendingConfirmations: [
        {
          caseId: "case-1",
          actionId: "act-1",
          version: 2,
          procedureName: "주문 취소",
          values: [
            { name: "orderId", label: "주문 번호", value: "O-1" },
            {
              name: "reason",
              label: "취소 사유",
              value: "단순 변심",
              editable: true,
            },
          ],
        },
      ],
    },
  });

const renderRenderForm = () =>
  renderConversation({
    conversationMessages: [
      {
        type: "assistant",
        content: "연락처를 알려 주세요.",
        turnIndex: 1,
        presentations: [
          {
            type: "form",
            toolCallId: "call-1",
            renderedAt: "2026-12-20T03:00:00.000Z",
            payload: {
              fields: [{ name: "contact", type: "text", label: "연락처" }],
            },
          },
        ],
      },
    ],
    pendingFormToolCallId: "call-1",
  });

/** AI 가 메시지 안에 띄운 캐러셀을 그리는 두 화면. 상세 보기는 메시지를 고르면 열린다. */
const AI_CAROUSEL_VIEWS = [
  ["요약 보기", null],
  ["항목 상세 보기", 0],
] as const;

const renderAiCarousel = (selectedConversationItemIndex: number | null) => {
  renderConversation({
    conversationMessages: [
      {
        type: "assistant",
        content: "상품을 골라 주세요.",
        turnIndex: 1,
        presentations: [
          {
            type: "carousel",
            toolCallId: "call-1",
            renderedAt: "2026-12-20T03:00:00.000Z",
            payload: {
              layout: "card",
              items: [
                { title: "슬라이드", buttons: [PORT_BUTTON, LINK_BUTTON] },
              ],
            },
          },
        ],
      },
    ],
    selectedConversationItemIndex,
  });
  // 의도한 화면을 보고 있는지 확인한다. 이 제목은 상세 보기에만 있다.
  const detailTitle = screen.queryByText("AI Response — Turn 1");
  if (selectedConversationItemIndex === null) {
    expect(detailTitle).toBeNull();
  } else {
    expect(detailTitle).toBeInTheDocument();
  }
};

/** 오류로 끝난 실시간 대화(CT-S15). `retryable` 이면 [다시 시도] 가 보인다. */
const renderFailedConversation = (retryable: boolean) =>
  renderDetail(
    {
      nodeType: "ai_agent",
      nodeCategory: "ai",
      status: "failed",
      outputData: ctS15RetryableFailedConversation.outputData,
    },
    {
      conversationMessages: ctS15RetryableFailedConversation.storeMessages.map(
        (item) =>
          item.type === "system_error"
            ? { ...item, systemError: { ...item.systemError, retryable } }
            : { ...item },
      ),
    },
  );

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn() as never;
  useLocaleStore.setState({ locale: "ko" });
});
afterEach(() => {
  resetWorkspaceViewer();
  vi.restoreAllMocks();
});

describe("ResultDetail — 뷰어 화면", () => {
  beforeEach(() => {
    seedWorkspaceViewer("viewer");
  });

  it("폼은 제목과 필드가 보이고 필드와 제출 버튼이 꺼진다", () => {
    const { container } = renderForm();

    expect(screen.getByRole("note")).toHaveTextContent(NOTICE);
    expect(screen.getByText("환불 승인")).toBeInTheDocument();
    expect(screen.getByLabelText(/사유/)).toBeDisabled();
    expect(screen.getByRole("combobox")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Submit" })).toBeDisabled();

    // 버튼을 거치지 않은 제출도 막는다.
    fireEvent.submit(container.querySelector("form")!);
    expectNothingSent();
  });

  it("포트 버튼은 꺼지고 외부 주소만 여는 링크 버튼은 남는다", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    renderButtons([PORT_BUTTON, LINK_BUTTON]);

    expect(screen.getByRole("note")).toHaveTextContent(NOTICE);
    const port = screen.getByRole("button", { name: "승인" });
    expect(port).toBeDisabled();
    fireEvent.click(port);

    const link = screen.getByRole("button", { name: /문서/ });
    expect(link).toBeEnabled();
    fireEvent.click(link);

    expect(open).toHaveBeenCalledTimes(1);
    expectNothingSent();
  });

  it("링크 버튼만 있을 때의 Continue 는 꺼진다", () => {
    renderButtons([LINK_BUTTON]);

    const button = screen.getByRole("button", { name: /Continue/ });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expectNothingSent();
  });

  it("캐러셀 항목의 포트 버튼은 꺼지고 링크 버튼은 남는다", () => {
    renderCarousel();

    expect(screen.getByText("슬라이드")).toBeInTheDocument();
    const port = screen.getByRole("button", { name: "승인" });
    expect(port).toBeDisabled();
    expect(screen.getByRole("button", { name: /문서/ })).toBeEnabled();
    fireEvent.click(port);
    expectNothingSent();
  });

  it("템플릿의 노드 버튼도 포트 버튼만 꺼지고 링크 버튼은 남는다", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    renderTemplate();

    expect(screen.getByText("환불을 승인할까요?")).toBeInTheDocument();
    const port = screen.getByRole("button", { name: "승인" });
    expect(port).toBeDisabled();
    fireEvent.click(port);

    const link = screen.getByRole("button", { name: /문서/ });
    expect(link).toBeEnabled();
    fireEvent.click(link);

    expect(open).toHaveBeenCalledTimes(1);
    expectNothingSent();
  });

  it.each(AI_CAROUSEL_VIEWS)(
    "AI 메시지 안 캐러셀의 포트 버튼은 %s 에서 꺼지고 링크 버튼은 남는다",
    (_view, selectedIndex) => {
      renderAiCarousel(selectedIndex);

      const port = screen.getByRole("button", { name: "승인" });
      expect(port).toBeDisabled();
      expect(screen.getByRole("button", { name: "문서" })).toBeEnabled();
      fireEvent.click(port);
      expectNothingSent();
    },
  );

  it("대화는 내용이 보이고 메시지 입력 · 전송 · 대화 종료가 꺼진다", () => {
    renderConversation();

    expect(screen.getByRole("note")).toHaveTextContent(NOTICE);
    expect(screen.getByText("무엇을 도와드릴까요?")).toBeInTheDocument();
    const textbox = screen.getByRole("textbox");
    expect(textbox).toBeDisabled();
    expect(textbox).toHaveAttribute(
      "placeholder",
      "편집자 이상만 메시지를 보낼 수 있어요",
    );
    const end = screen.getByTitle("대화 종료");
    expect(end).toBeDisabled();

    fireEvent.change(textbox, { target: { value: "환불해 주세요" } });
    fireEvent.keyDown(textbox, { key: "Enter" });
    fireEvent.click(end);
    expectNothingSent();
  });

  it("SOP 확인 카드는 값이 보이고 확정 · 취소 · 수정이 꺼진다", () => {
    renderSopCard();

    const card = within(screen.getByTestId("sop-confirmation-card"));
    expect(card.getByText("주문 취소")).toBeInTheDocument();
    for (const name of ["확정", "취소", "수정"]) {
      const button = card.getByRole("button", { name });
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expectNothingSent();
  });

  it("SOP 선택지는 보이지만 꺼진다", () => {
    renderConversation({
      conversationConfig: {
        messages: [],
        turnCount: 1,
        maxTurns: 20,
        pendingChoices: [
          {
            caseId: "case-2",
            options: [{ procedureId: "refund-card", label: "카드로 환불" }],
          },
        ],
      },
    });

    const option = screen.getByRole("button", { name: "카드로 환불" });
    expect(option).toBeDisabled();
    fireEvent.click(option);
    expectNothingSent();
  });

  it("AI 가 띄운 render_form 폼은 사라지지 않고 필드와 제출 버튼이 꺼진다", () => {
    renderRenderForm();

    expect(screen.getByLabelText(/연락처/)).toBeDisabled();
    expect(screen.getByRole("button", { name: "Submit" })).toBeDisabled();
    expectNothingSent();
  });

  it("재시도할 수 있는 오류의 [다시 시도] 는 보이지만 꺼지고 이유가 보인다", () => {
    renderFailedConversation(true);

    expect(screen.getByRole("note")).toHaveTextContent(NOTICE);
    // 에러 줄 자체도 누를 수 있는 항목이라 이름이 «다시 시도» 로 시작하는 버튼을 고른다.
    const retry = screen.getByRole("button", { name: /^다시 시도/ });
    expect(retry).toBeDisabled();
    fireEvent.click(retry);
    expectNothingSent();
  });

  it("재시도할 수 없는 오류로 끝난 대화에는 안내가 없다", () => {
    renderFailedConversation(false);

    expect(screen.queryByRole("button", { name: /다시 시도/ })).toBeNull();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("입력을 기다리지 않는 노드에는 안내가 없다", () => {
    renderDetail({
      status: "completed",
      nodeType: "http_request",
      outputData: { statusCode: 200 },
    });

    expect(screen.queryByRole("note")).toBeNull();
  });
});

describe("ResultDetail — 역할별", () => {
  it.each(["editor", "admin", "owner"] as const)(
    "%s 는 입력이 켜져 있고 안내가 없다",
    (role) => {
      seedWorkspaceViewer(role);
      renderForm();

      expect(screen.queryByRole("note")).toBeNull();
      expect(screen.getByLabelText(/사유/)).toBeEnabled();
      fireEvent.click(screen.getByRole("button", { name: "Submit" }));

      expect(wsEmitMock).toHaveBeenCalledTimes(1);
      expect(callbacks.onFormSubmit).toHaveBeenCalledTimes(1);
    },
  );

  it("편집자는 템플릿의 포트 버튼을 누를 수 있다", () => {
    seedWorkspaceViewer("editor");
    renderTemplate();

    fireEvent.click(screen.getByRole("button", { name: "승인" }));

    expect(wsEmitMock).toHaveBeenCalledWith("execution.click_button", {
      executionId: "exec-1",
      buttonId: "approve",
    });
    expect(callbacks.onButtonClick).toHaveBeenCalledTimes(1);
  });

  it.each(AI_CAROUSEL_VIEWS)(
    "편집자는 %s 에서 AI 메시지 안 캐러셀의 포트 버튼을 누를 수 있다",
    (_view, selectedIndex) => {
      seedWorkspaceViewer("editor");
      renderAiCarousel(selectedIndex);

      fireEvent.click(screen.getByRole("button", { name: "승인" }));

      expect(wsEmitMock).toHaveBeenCalledWith("execution.submit_message", {
        executionId: "exec-1",
        nodeId: "ai-node",
        message: "슬라이드 → 승인",
      });
    },
  );

  it("역할을 모르면 뷰어처럼 끈다", () => {
    resetWorkspaceViewer();
    renderForm();

    expect(screen.getByRole("button", { name: "Submit" })).toBeDisabled();
    expect(screen.getByRole("note")).toBeInTheDocument();
  });
});
