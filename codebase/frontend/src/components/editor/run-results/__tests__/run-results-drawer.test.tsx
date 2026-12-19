import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RunResultsDrawer } from "../run-results-drawer";
import { useExecutionStore } from "@/lib/stores/execution-store";
import { useLocaleStore } from "@/lib/stores/locale-store";

const { wsEmitMock } = vi.hoisted(() => ({ wsEmitMock: vi.fn() }));
vi.mock("@/lib/websocket/ws-client", () => ({
  getWsClient: () => ({
    emit: wsEmitMock,
    once: vi.fn(),
    isConnected: () => true,
  }),
}));
vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "acme", id: "wf-1" }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));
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
  ]);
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
        values: [{ name: "orderId", label: "주문 번호", value: "O-1" }],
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

// CLE-EXEC-RUN-DRAWER 「SOP 확인 카드 응답」 · CLE-IX-TYPES 처리 분기 매트릭스 `sop_confirmation`.
describe("RunResultsDrawer — SOP 확인 카드 대기", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn() as never;
    wsEmitMock.mockReset();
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
});
