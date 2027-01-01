import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { selectShouldPoll, useExecutionStore } from "@/lib/stores/execution-store";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";
import { useLocaleStore } from "@/lib/stores/locale-store";

// 중지 응답이 화면에 반영되는지 본다. 실행 스토어는 실제 코드를 쓴다. 중지 응답은 실행 요약이라 노드 실행 행이 없다.
vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const editorState = {
  workflowId: "wf-1",
  workflowName: "My WF",
  setWorkflowName: vi.fn(),
  isDirty: false,
  savingWorkflowIds: [] as string[],
  undo: vi.fn(),
  redo: vi.fn(),
  saveWorkflow: vi.fn().mockResolvedValue(true),
  undoStack: [],
  redoStack: [],
  selectedNodeId: null,
  setVersionHistoryOpen: vi.fn(),
  graphWarnings: { results: [], hasError: false, hasWarning: false },
};
vi.mock("@/lib/stores/editor-store", () => ({
  useEditorStore: <T,>(selector: (s: typeof editorState) => T) => selector(editorState),
}));

vi.mock("@/lib/api/workflows", () => ({
  workflowsApi: { execute: vi.fn(), exportWorkflow: vi.fn(), delete: vi.fn() },
}));

const stopMock = vi.fn();
vi.mock("@/lib/api/executions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/executions")>()),
  executionsApi: { stop: (...a: unknown[]) => stopMock(...a) },
}));

const toastSuccess = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: (m: string) => toastSuccess(m), error: vi.fn() },
}));

import { EditorToolbar } from "../editor-toolbar";

function clickStop({ receivingRealtime = true } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <EditorToolbar receivingRealtime={receivingRealtime} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /stop/i }));
}

const stoppedToast = () => waitFor(() => expect(toastSuccess).toHaveBeenCalled());

describe("EditorToolbar — stop response", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    useLocaleStore.setState({ locale: "en" });
    useWorkspaceStore.setState({
      workspaces: [{ id: "ws-1", name: "T", type: "team", slug: "t", role: "editor" }],
      currentWorkspaceId: "ws-1",
      loaded: true,
    });
    useExecutionStore.getState().reset();
    useExecutionStore.getState().startExecution("e1");
  });

  // 실행이 중지를 알아채기 전에 스스로 끝나면 서버는 `execution.cancelled` 를 보내지 않는다.
  it("closes the running execution from the response without waiting for the event", async () => {
    useExecutionStore.getState().addConversationMessage({
      type: "tool",
      toolCallId: "t1",
      content: "",
      toolStatus: "pending",
      turnIndex: 0,
    });
    stopMock.mockResolvedValue({ id: "e1", status: "cancelled" });
    clickStop();
    await stoppedToast();

    const state = useExecutionStore.getState();
    expect(state.status).toBe("failed");
    expect(state.nodeStatuses.get("__execution__")?.error).toBe("Execution cancelled");
    expect(state.conversationMessages).toMatchObject([
      { toolCallId: "t1", toolStatus: "error", error: "Execution cancelled" },
    ]);
    expect(screen.queryByRole("button", { name: /stop/i })).not.toBeInTheDocument();
  });

  it("ends the wait for a last-turn retry", async () => {
    useExecutionStore.getState().failExecution("boom");
    useExecutionStore.getState().markLastTurnRetryPending("ne-1");
    stopMock.mockResolvedValue({ id: "e1", status: "cancelled" });
    clickStop();
    await stoppedToast();

    const state = useExecutionStore.getState();
    expect(state.pendingLastTurnRetry).toBeNull();
    expect(state.nodeStatuses.get("__execution__")?.error).toBe("Execution cancelled");
    expect(screen.queryByRole("button", { name: /stop/i })).not.toBeInTheDocument();
  });

  // 응답에는 노드 실행 행이 없다. 실시간 이벤트를 받지 못할 때 여기서 닫으면 폴링이 멈춰 돌던 노드가 「실행 중」으로 남는다.
  it("leaves the execution to polling when no realtime events arrive", async () => {
    useExecutionStore.getState().updateNodeStatus("n1", { status: "running" });
    const before = useExecutionStore.getState();
    stopMock.mockResolvedValue({ id: "e1", status: "cancelled" });
    clickStop({ receivingRealtime: false });
    await stoppedToast();

    expect(useExecutionStore.getState()).toBe(before);
    expect(selectShouldPoll(before)).toBe(true);
  });

  // 입력 대기 중의 중지는 큐를 거쳐 처리돼 응답이 옛 상태일 수 있다. 그 사이 실행이 재개되거나 끝났을 수도 있다.
  it.each(["waiting_for_input", "running", "completed", "failed"])(
    "does not change the screen when the response is %s",
    async (status) => {
      useExecutionStore.getState().pauseForForm("n1", null);
      const before = useExecutionStore.getState();
      stopMock.mockResolvedValue({ id: "e1", status });
      clickStop();
      await stoppedToast();

      expect(useExecutionStore.getState()).toBe(before);
    },
  );

  it("ignores the response when another execution was opened meanwhile", async () => {
    let respond: (value: unknown) => void = () => {};
    stopMock.mockReturnValue(new Promise((resolve) => (respond = resolve)));
    clickStop();
    act(() => useExecutionStore.getState().startExecution("e2"));
    await act(async () => respond({ id: "e1", status: "cancelled" }));
    await stoppedToast();

    expect(useExecutionStore.getState()).toMatchObject({ executionId: "e2", status: "running" });
  });
});
