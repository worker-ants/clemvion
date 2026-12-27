import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useExecutionStore } from "@/lib/stores/execution-store";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";
import { useLocaleStore } from "@/lib/stores/locale-store";

// 중지 응답이 화면에 반영되는지 본다. 실행 스토어와 스냅샷 반영은 실제 코드를 쓴다.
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
  isSaving: false,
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

function clickStop() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <EditorToolbar />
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
    stopMock.mockResolvedValue({ id: "e1", status: "cancelled", nodeExecutions: [] });
    clickStop();
    await stoppedToast();

    const state = useExecutionStore.getState();
    expect(state.status).toBe("failed");
    expect(state.nodeStatuses.get("__execution__")?.error).toBe("Execution cancelled");
    expect(screen.queryByRole("button", { name: /stop/i })).not.toBeInTheDocument();
  });

  it("ends the wait for a last-turn retry", async () => {
    useExecutionStore.getState().failExecution("boom");
    useExecutionStore.getState().markLastTurnRetryPending("ne-1");
    stopMock.mockResolvedValue({ id: "e1", status: "cancelled", nodeExecutions: [] });
    clickStop();
    await stoppedToast();

    const state = useExecutionStore.getState();
    expect(state.pendingLastTurnRetry).toBeNull();
    expect(state.nodeStatuses.get("__execution__")?.error).toBe("Execution cancelled");
    expect(screen.queryByRole("button", { name: /stop/i })).not.toBeInTheDocument();
  });

  // 입력 대기 중의 중지는 큐를 거쳐 처리돼 응답에 옛 상태가 올 수 있다. 취소 이벤트가 응답보다 먼저 오면
  // 옛 응답이 닫힌 화면을 되돌리면 안 된다.
  it("does not apply a response that is not cancelled yet", async () => {
    useExecutionStore.getState().pauseForForm("n1", null);
    let respond: (value: unknown) => void = () => {};
    stopMock.mockReturnValue(new Promise((resolve) => (respond = resolve)));
    clickStop();
    act(() => useExecutionStore.getState().failExecution("Execution cancelled"));
    const closed = useExecutionStore.getState();
    await act(async () =>
      respond({
        id: "e1",
        status: "waiting_for_input",
        nodeExecutions: [
          {
            id: "ne-1",
            nodeId: "n1",
            status: "waiting_for_input",
            startedAt: "2026-12-28T00:00:00.000Z",
            node: { type: "form", label: "Form" },
          },
        ],
      }),
    );
    await stoppedToast();

    expect(useExecutionStore.getState()).toBe(closed);
  });

  it("ignores the response when another execution was opened meanwhile", async () => {
    let respond: (value: unknown) => void = () => {};
    stopMock.mockReturnValue(new Promise((resolve) => (respond = resolve)));
    clickStop();
    act(() => useExecutionStore.getState().startExecution("e2"));
    await act(async () => respond({ id: "e1", status: "cancelled", nodeExecutions: [] }));
    await stoppedToast();

    expect(useExecutionStore.getState()).toMatchObject({ executionId: "e2", status: "running" });
  });
});
