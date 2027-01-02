import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RunResultsDrawer } from "../run-results-drawer";
import { useExecutionStore } from "@/lib/stores/execution-store";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  resetWorkspaceViewer,
  seedWorkspaceViewer,
} from "@/test/seed-workspace-viewer";

const { wsEmitMock, wsOnceMock, getByIdMock } = vi.hoisted(() => ({
  wsEmitMock: vi.fn(),
  wsOnceMock: vi.fn(),
  getByIdMock: vi.fn(),
}));
vi.mock("@/lib/api/executions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/executions")>();
  return {
    ...actual,
    executionsApi: { ...actual.executionsApi, getById: getByIdMock },
  };
});
vi.mock("@/lib/websocket/ws-client", () => ({
  getWsClient: () => ({
    emit: wsEmitMock,
    once: wsOnceMock,
    isConnected: () => true,
  }),
}));
vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "acme", id: "wf-1" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/lib/node-definitions", async () => {
  const { NODE_CAPABILITIES } = await import("@/test/node-capabilities");
  return {
    getNodeDefinition: (type: string) =>
      type === "template"
        ? { category: "presentation" }
        : NODE_CAPABILITIES[type],
    getCategoryColor: () => "#6B7280",
  };
});
vi.mock("@/lib/api/sop-trace", () => ({
  sopTraceApi: { listAll: vi.fn().mockResolvedValue([]) },
}));

const NODE_ID = "sop-node";
const ASSISTANT_TEXT = "아래 내용으로 취소할까요?";

/**
 * SOP 에이전트 노드가 입력을 기다리는 store. 대화는 store 에만 두고 노드 출력의 메시지는 비운다. 그래서
 * 실행 트리에 대화가 보이면 저장된 출력이 아니라 실시간 대화로 판정했다는 뜻이다.
 */
function seedWaitingNode() {
  const store = useExecutionStore.getState();
  store.reset();
  useExecutionStore.setState({ executionId: "exec-1" });
  store.addNodeResult({
    nodeId: NODE_ID,
    nodeLabel: "SOP 상담",
    nodeType: "sop_agent",
    nodeCategory: "ai",
    status: "waiting_for_input",
    outputData: {
      config: { maxTurns: 20 },
      output: { result: { messages: [], turnCount: 1 } },
      meta: { interactionType: "sop_confirmation" },
      status: "waiting_for_input",
    },
  });
  store.setConversationMessages([
    {
      type: "assistant",
      content: ASSISTANT_TEXT,
      turnIndex: 1,
      timestamp: "2026-12-19T03:00:00.000Z",
    },
  ], null);
}

/** 실시간 수신 · REST 스냅샷 경로처럼 `pauseForConversation` 뒤에 대기 유형을 덮어쓴다. */
function pauseForSopConfirmation() {
  useExecutionStore.getState().pauseForConversation(NODE_ID, {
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
          { name: "reason", label: "취소 사유", value: "단순 변심", editable: true },
        ],
      },
    ],
  });
  useExecutionStore.setState({ waitingInteractionType: "sop_confirmation" });
}

function renderDrawer() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RunResultsDrawer />
    </QueryClientProvider>,
  );
}

/** 왼쪽 실행 트리. 대화 항목은 노드 줄의 형제로 펼쳐진다. */
function runTree() {
  const row = screen.getByRole("button", { name: /SOP 상담/ });
  return within(row.parentElement as HTMLElement);
}

// 실행을 이어 가는 입력은 편집자 이상에게만 열린다(REQ-WSPACE-075). 뷰어 화면은 `result-detail-read-only.test.tsx` 가 본다.
beforeEach(() => {
  seedWorkspaceViewer("editor");
});
afterEach(() => {
  resetWorkspaceViewer();
});

// CLE-EXEC-RUN-DRAWER 「SOP 확인 카드 응답」 · CLE-IX-TYPES 처리 분기 매트릭스 `sop_confirmation`.
describe("RunResultsDrawer — SOP 확인 카드 대기", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn() as never;
    wsEmitMock.mockReset();
    wsOnceMock.mockReset();
    useLocaleStore.setState({ locale: "ko" });
    seedWaitingNode();
  });

  it("실시간 대화로 보고 실행 트리에 대화를 펼치고 결과 상세에 카드를 그린다", () => {
    pauseForSopConfirmation();
    renderDrawer();

    expect(runTree().getByText(ASSISTANT_TEXT)).toBeInTheDocument();
    const card = within(screen.getByTestId("sop-confirmation-card"));
    expect(card.getByText("주문 취소")).toBeInTheDocument();
    expect(card.getByRole("button", { name: "확정" })).toBeEnabled();
  });

  it("버튼 대기는 실시간 대화가 아니라서 실행 트리에 대화를 펼치지 않고 카드도 없다", () => {
    useExecutionStore.getState().pauseForButtons(NODE_ID, { buttons: [] });
    renderDrawer();

    expect(runTree().queryByText(ASSISTANT_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByTestId("sop-confirmation-card")).not.toBeInTheDocument();
  });

  it("다른 노드를 고르면 카드는 내려가고 실행 트리의 대화는 남는다", () => {
    useExecutionStore.getState().addNodeResult({
      nodeId: "http-node",
      nodeLabel: "주문 조회",
      nodeType: "http_request",
      nodeCategory: "integration",
      status: "completed",
      outputData: { statusCode: 200 },
    });
    pauseForSopConfirmation();
    renderDrawer();
    expect(screen.getByTestId("sop-confirmation-card")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /주문 조회/ }));

    expect(screen.queryByTestId("sop-confirmation-card")).not.toBeInTheDocument();
    expect(runTree().getByText(ASSISTANT_TEXT)).toBeInTheDocument();
  });

  // CLE-EXEC-RUN-DRAWER: 반복의 회차는 저마다 실행 트리의 항목이다.
  it("같은 노드의 끝난 앞 회차를 고르면 그 회차의 저장된 대화를 그리고 카드는 없다", () => {
    const waiting = useExecutionStore.getState().nodeResults[0];
    useExecutionStore.setState({
      nodeResults: [
        {
          ...waiting,
          nodeExecutionId: "row-1",
          nodeLabel: "앞 회차",
          startedAt: "2026-12-19T02:00:00.000Z",
          status: "completed",
          outputData: {
            config: { maxTurns: 20 },
            output: {
              result: {
                messages: [
                  { role: "user", content: "앞 회차 질문" },
                  { role: "assistant", content: "앞 회차 답" },
                ],
                turnCount: 1,
                endReason: "out_of_scope",
              },
            },
            status: "ended",
          },
        },
        {
          ...waiting,
          nodeExecutionId: "row-2",
          startedAt: "2026-12-19T03:00:00.000Z",
        },
      ],
    });
    pauseForSopConfirmation();
    renderDrawer();
    expect(screen.getByTestId("sop-confirmation-card")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /앞 회차/ }));

    expect(screen.queryByTestId("sop-confirmation-card")).toBeNull();
    expect(screen.getAllByText("앞 회차 답").length).toBeGreaterThan(0);
  });

  it("확정을 누르면 submit_form 을 보내고 카드만 내린 채 대화 대기를 이어 간다", () => {
    pauseForSopConfirmation();
    renderDrawer();

    fireEvent.click(screen.getByRole("button", { name: "확정" }));

    expect(wsEmitMock).toHaveBeenCalledTimes(1);
    expect(wsEmitMock).toHaveBeenCalledWith("execution.submit_form", {
      executionId: "exec-1",
      formData: {
        decision: "confirm",
        caseId: "case-1",
        actionId: "act-1",
        version: 2,
      },
    });
    expect(screen.queryByTestId("sop-confirmation-card")).not.toBeInTheDocument();
    expect(runTree().getByText("확정")).toBeInTheDocument();
    // `resumeFromSopConfirmation` 은 카드만 비운다. 대화 종료 · 폼 재개처럼 대기 맥락을 지우면 안 된다.
    expect(useExecutionStore.getState()).toMatchObject({
      status: "waiting_for_input",
      waitingNodeId: NODE_ID,
      waitingInteractionType: "sop_confirmation",
      isWaitingAiResponse: true,
      waitingConversationConfig: {
        turnCount: 1,
        maxTurns: 20,
        pendingConfirmations: null,
      },
    });
  });

  // CLE-EXEC-PREVIEW-STORE 「보낸 카드 응답과 폼이 실패했을 때」
  describe("응답을 보낸 뒤 서버가 거절했을 때", () => {
    const reasonInput = () => screen.getByRole("textbox", { name: "취소 사유" });

    function sendModify(reason: string) {
      fireEvent.change(reasonInput(), { target: { value: reason } });
      fireEvent.click(screen.getByRole("button", { name: "변경 내용 보내기" }));
    }

    /** 마지막으로 보낸 `submit_form` 의 ack 를 돌려준다. */
    function ack(payload: Record<string, unknown>) {
      const [event, listener] = wsOnceMock.mock.lastCall!;
      expect(event).toBe("execution.form_submitted");
      act(() => listener(payload));
    }

    it("고치던 글과 함께 카드를 다시 띄우고, 다시 보내 또 실패해도 마지막 글로 되살린다", () => {
      pauseForSopConfirmation();
      renderDrawer();
      fireEvent.click(screen.getByRole("button", { name: "수정" }));
      sendModify("배송 지연");
      expect(screen.queryByTestId("sop-confirmation-card")).not.toBeInTheDocument();
      expect(runTree().getByText("수정")).toBeInTheDocument();

      ack({ success: false, errorCode: "EXECUTION_INTERNAL_ERROR" });

      expect(reasonInput()).toHaveValue("배송 지연");
      expect(screen.getByRole("button", { name: "변경 내용 보내기" })).toBeEnabled();
      // 보낼 때 넣은 사용자 메시지는 뺀다.
      expect(runTree().queryByText("수정")).not.toBeInTheDocument();

      sendModify("주소 오류");
      ack({ success: false, errorCode: "EXECUTION_INTERNAL_ERROR" });
      expect(reasonInput()).toHaveValue("주소 오류");
    });

    it("새 입력 대기로 온 카드는 키가 같아도 처음 모습으로 그린다", () => {
      pauseForSopConfirmation();
      renderDrawer();
      fireEvent.click(screen.getByRole("button", { name: "수정" }));
      sendModify("배송 지연");

      act(() => pauseForSopConfirmation());

      expect(screen.getByRole("button", { name: "확정" })).toBeEnabled();
      expect(screen.queryByRole("textbox", { name: "취소 사유" })).not.toBeInTheDocument();
    });

    it("실행이 더는 입력 대기가 아니라고 하면 카드를 다시 띄우지 않고 보낸 메시지를 남긴다", () => {
      pauseForSopConfirmation();
      renderDrawer();
      fireEvent.click(screen.getByRole("button", { name: "확정" }));

      ack({ success: false, errorCode: "INVALID_EXECUTION_STATE" });

      expect(screen.queryByTestId("sop-confirmation-card")).not.toBeInTheDocument();
      expect(runTree().getByText("확정")).toBeInTheDocument();
      expect(useExecutionStore.getState().isWaitingAiResponse).toBe(false);
    });
  });
});

// CLE-T-FQS5KV — 실시간 연결이 이어진 에디터는 폴링하지 않으므로 실패를 알면 실행을 한 번 조회한다.
describe("RunResultsDrawer — 버튼 응답 실패", () => {
  const buttonConfig = {
    buttons: [{ id: "yes", label: "예", type: "port" }],
  };

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn() as never;
    wsEmitMock.mockReset();
    wsOnceMock.mockReset();
    getByIdMock.mockReset();
    useLocaleStore.setState({ locale: "ko" });
    const store = useExecutionStore.getState();
    store.reset();
    store.startExecution("exec-1");
    store.addNodeResult({
      nodeExecutionId: "ne-1",
      nodeId: "buttons",
      nodeLabel: "선택",
      nodeType: "template",
      nodeCategory: "presentation",
      status: "waiting_for_input",
      outputData: waitingOutput(),
    });
    store.pauseForButtons("buttons", buttonConfig);
  });

  function waitingOutput() {
    return {
      config: { outputFormat: "text", buttonConfig },
      output: { rendered: "진행할까요?" },
      meta: { interactionType: "buttons" },
      status: "waiting_for_input",
    };
  }

  function clickAndAck(payload: unknown) {
    fireEvent.click(screen.getByRole("button", { name: "예" }));
    expect(wsEmitMock).toHaveBeenCalledWith("execution.click_button", {
      executionId: "exec-1",
      buttonId: "yes",
    });
    expect(useExecutionStore.getState().waitingNodeId).toBeNull();
    const [, listener] = wsOnceMock.mock.lastCall!;
    act(() => listener(payload));
  }

  it("실패하면 실행을 조회해 버튼을 다시 띄운다", async () => {
    getByIdMock.mockResolvedValue({
      id: "exec-1",
      status: "waiting_for_input",
      startedAt: "2027-01-02T00:00:00.000Z",
      nodeExecutions: [
        {
          id: "ne-1",
          nodeId: "buttons",
          status: "waiting_for_input",
          startedAt: "2027-01-02T00:00:01.000Z",
          outputData: waitingOutput(),
          node: { type: "template", label: "선택" },
        },
      ],
    });
    renderDrawer();

    clickAndAck({ success: false, errorCode: "EXECUTION_INTERNAL_ERROR" });

    await waitFor(() =>
      expect(useExecutionStore.getState().waitingNodeId).toBe("buttons"),
    );
    expect(screen.getByRole("button", { name: "예" })).toBeEnabled();
  });

  it("성공하면 조회하지 않는다", () => {
    renderDrawer();

    clickAndAck({ success: true });

    expect(getByIdMock).not.toHaveBeenCalled();
    expect(useExecutionStore.getState().waitingNodeId).toBeNull();
  });
});

// CLE-EXEC-PREVIEW-STORE 「보낸 카드 응답과 폼이 실패했을 때」: `render_form` 폼.
// 요약 화면(SummaryView)과 대화 항목을 고른 화면(SelectedItemDetail) 모두 `promptRender` 로 값을 채운다.
describe("RunResultsDrawer — render_form 폼 제출 실패", () => {
  const FORM_PRESENTATION = {
    type: "form",
    toolCallId: "call_form_1",
    payload: {
      title: "연락처",
      submitLabel: "보내기",
      fields: [{ name: "contact", type: "text", label: "연락처 입력" }],
    },
  };

  function pauseForRenderForm() {
    useExecutionStore.getState().pauseForConversation(NODE_ID, {
      messages: [],
      turnCount: 1,
      maxTurns: 20,
      pendingFormToolCall: { toolCallId: "call_form_1", formConfig: FORM_PRESENTATION.payload },
    });
    useExecutionStore.setState({ waitingInteractionType: "ai_form_render" });
  }

  const field = () => screen.getByLabelText(/연락처 입력/);

  /** 폼에 값을 넣어 보내고 서버가 거절한 것으로 ack 한다. */
  function sendAndFail(value: string) {
    fireEvent.change(field(), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "보내기" }));
    expect(screen.queryByLabelText(/연락처 입력/)).not.toBeInTheDocument();
    const [event, listener] = wsOnceMock.mock.lastCall!;
    expect(event).toBe("execution.form_submitted");
    act(() => listener({ success: false, errorCode: "EXECUTION_INTERNAL_ERROR" }));
  }

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn() as never;
    wsEmitMock.mockReset();
    wsOnceMock.mockReset();
    useLocaleStore.setState({ locale: "ko" });
    seedWaitingNode();
    useExecutionStore.getState().setConversationMessages([
      {
        type: "assistant",
        content: ASSISTANT_TEXT,
        turnIndex: 1,
        timestamp: "2026-12-19T03:00:00.000Z",
        presentations: [FORM_PRESENTATION],
      } as never,
    ], null);
  });

  it("요약 화면: 제출 실패 뒤 폼이 제출한 값으로 다시 나온다", () => {
    pauseForRenderForm();
    renderDrawer();

    sendAndFail("010-1234-5678");

    expect(field()).toHaveValue("010-1234-5678");
  });

  it("대화 항목을 고른 화면: 제출 실패 뒤 폼이 제출한 값으로 다시 나온다", () => {
    pauseForRenderForm();
    renderDrawer();
    fireEvent.click(runTree().getByText(ASSISTANT_TEXT));
    expect(useExecutionStore.getState().selectedConversationItemIndex).toBe(0);

    sendAndFail("010-1234-5678");

    expect(field()).toHaveValue("010-1234-5678");
  });
});
