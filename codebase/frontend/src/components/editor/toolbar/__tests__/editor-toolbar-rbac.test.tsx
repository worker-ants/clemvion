import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, render, screen, cleanup, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useWorkspaceStore, type WorkspaceRole } from "@/lib/stores/workspace-store";
import { useLocaleStore } from "@/lib/stores/locale-store";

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
  isDirty: true,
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

const executionState = {
  status: "idle" as const,
  startExecution: vi.fn(),
  pendingLastTurnRetry: null,
};
vi.mock("@/lib/stores/execution-store", async (importOriginal) => ({
  selectAwaitingLastTurnRetry: (
    await importOriginal<typeof import("@/lib/stores/execution-store")>()
  ).selectAwaitingLastTurnRetry,
  useExecutionStore: <T,>(selector: (s: typeof executionState) => T) => selector(executionState),
}));

const assistantState = { isOpen: false, toggle: vi.fn() };
vi.mock("@/lib/stores/assistant-store", () => ({
  useAssistantStore: <T,>(selector: (s: typeof assistantState) => T) => selector(assistantState),
}));

vi.mock("@/lib/api/workflows", () => ({
  workflowsApi: {
    execute: vi.fn(),
    exportWorkflow: vi.fn(),
    delete: vi.fn(),
  },
}));

import { EditorToolbar } from "../editor-toolbar";

function setRole(role: WorkspaceRole) {
  useWorkspaceStore.setState({
    workspaces: [
      { id: "ws-1", name: "Test", type: "team", slug: "team-1", role },
    ],
    currentWorkspaceId: "ws-1",
    loaded: true,
  });
}

function renderToolbar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <EditorToolbar receivingRealtime={false} />
    </QueryClientProvider>,
  );
}

describe("EditorToolbar — RBAC", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    useLocaleStore.setState({ locale: "en" });
    useWorkspaceStore.getState().reset();
  });

  it("Editor: Save 버튼·이름 입력·More 메뉴 모두 노출", () => {
    setRole("editor");
    renderToolbar();
    expect(screen.getByRole("button", { name: /save/i })).toBeInTheDocument();
    expect(screen.getByDisplayValue("My WF")).toBeInTheDocument();
  });

  it("Editor: 실행 버튼과 옵션 메뉴의 세 항목을 보인다", () => {
    setRole("editor");
    renderToolbar();
    expect(screen.getByRole("button", { name: /^run$/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /run options/i }));
    expect(screen.getAllByRole("button", { name: /^run$/i })).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: /run with input/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /run from selected/i }),
    ).toBeInTheDocument();
  });

  it("Viewer: 저장 · 이름 입력 · 실행 버튼 · 실행 옵션 버튼을 감춘다", () => {
    setRole("viewer");
    renderToolbar();
    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
    expect(screen.queryByDisplayValue("My WF")).toBeNull();
    // 서버도 실행 요청에 editor 역할을 요구한다. 이름이 run 으로 시작하는 버튼이 하나도 없어야 한다.
    expect(screen.queryByRole("button", { name: /^run/i })).toBeNull();
    // 뷰어가 쓸 수 있는 메뉴는 그대로 남는다.
    expect(screen.getByTestId("editor-toolbar-more-menu")).toBeInTheDocument();
  });

  it("입력과 함께 실행 대화상자를 연 채 뷰어로 바뀌면 대화상자도 감춘다", () => {
    setRole("editor");
    renderToolbar();
    fireEvent.click(screen.getByRole("button", { name: /run options/i }));
    fireEvent.click(screen.getByRole("button", { name: /run with input/i }));
    expect(
      screen.getByRole("heading", { name: /run with input/i }),
    ).toBeInTheDocument();

    act(() => setRole("viewer"));

    expect(
      screen.queryByRole("heading", { name: /run with input/i }),
    ).toBeNull();
  });

  it("Viewer: 워크플로우 이름은 비편집 텍스트로 노출", () => {
    setRole("viewer");
    renderToolbar();
    expect(screen.getByText("My WF")).toBeInTheDocument();
  });

  it("Editor: More 메뉴 안에 Delete 항목 노출", async () => {
    setRole("editor");
    renderToolbar();
    expect(screen.queryByText(/delete/i)).toBeNull();
    screen.getByTestId("editor-toolbar-more-menu").click();
    expect(await screen.findByText(/delete/i)).toBeInTheDocument();
  });

  it("Viewer: More 메뉴를 펼쳐도 Delete 항목 비표시", async () => {
    setRole("viewer");
    renderToolbar();
    screen.getByTestId("editor-toolbar-more-menu").click();
    // Export(read-only) 는 보이고, Delete 는 안 보여야 함
    expect(await screen.findByText(/export/i)).toBeInTheDocument();
    expect(screen.queryByText(/delete/i)).toBeNull();
  });

  // SUMMARY#18 — hasError: true 시 Save 버튼 disabled 및 title 검증
  it("Editor: Save 버튼이 graphWarnings.hasError=true 일 때 disabled", () => {
    // hasError=true 상태로 editorState 재설정
    Object.assign(editorState, {
      graphWarnings: {
        results: [{ ruleId: "r1", severity: "error", nodeId: "n1", message: "Graph error occurred" }],
        hasError: true,
        hasWarning: false,
      },
    });
    setRole("editor");
    renderToolbar();
    const saveBtn = screen.getByRole("button", { name: /save/i });
    expect(saveBtn).toBeDisabled();
    expect(saveBtn).toHaveAttribute("title", "Graph error occurred");
    // 테스트 후 초기화
    Object.assign(editorState, {
      graphWarnings: { results: [], hasError: false, hasWarning: false },
    });
  });

  // SUMMARY#4 — ko 로케일 + params 보간 경로: translateGraphWarning 결과가 title 에 반영
  it("Editor: ko 로케일 + params error 결과 → Save 버튼 title 이 한국어 보간 문자열", () => {
    useLocaleStore.setState({ locale: "ko" });
    Object.assign(editorState, {
      graphWarnings: {
        results: [
          {
            ruleId: "parallel:nested-depth-exceeded",
            severity: "error",
            nodeId: "n1",
            message: 'Parallel "Outer" has nested "Middle" which has "Inner".',
            params: { node: "Outer", child: "Middle", grand: "Inner" },
          },
        ],
        hasError: true,
        hasWarning: false,
      },
    });
    setRole("editor");
    renderToolbar();
    // ko 로케일에서 save 버튼 텍스트는 "저장"
    const saveBtn = screen.getByRole("button", { name: /저장/i });
    expect(saveBtn).toBeDisabled();
    // ko 로케일에서 translateGraphWarning 이 한국어 보간 결과를 반환해야 함
    // 보간된 노드 이름("Outer", "Middle", "Inner")이 title 에 포함돼야 함
    const title = saveBtn.getAttribute("title") ?? "";
    expect(title).toContain("Outer");
    expect(title).toContain("Middle");
    expect(title).toContain("Inner");
    // 테스트 후 초기화
    Object.assign(editorState, {
      graphWarnings: { results: [], hasError: false, hasWarning: false },
    });
    useLocaleStore.setState({ locale: "en" });
  });
});
