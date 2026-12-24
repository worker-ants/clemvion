import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const executeNode = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

// 캔버스 엔진은 jsdom 에서 노드 크기를 재지 못한다. 우클릭 콜백만 버튼으로 부른다.
vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    ReactFlow: ({
      nodes,
      onNodeContextMenu,
    }: {
      nodes: Array<{ id: string }>;
      onNodeContextMenu: (event: React.MouseEvent, node: { id: string }) => void;
    }) => (
      <button
        type="button"
        data-testid="canvas-node"
        onContextMenu={(event) => onNodeContextMenu(event, nodes[0])}
      />
    ),
  };
});

vi.mock("@/lib/api/workflows", () => ({ workflowsApi: { executeNode } }));
vi.mock("@/lib/api/model-configs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/model-configs")>()),
  modelConfigsApi: { list: vi.fn().mockResolvedValue([]) },
}));
vi.mock("../integration-list-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../integration-list-context")>()),
  useCanvasIntegrationList: () => ({ data: undefined, isLoading: false }),
}));

import { useEditorStore } from "@/lib/stores/editor-store";
import { useExecutionStore } from "@/lib/stores/execution-store";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  useWorkspaceStore,
  type WorkspaceRole,
} from "@/lib/stores/workspace-store";
import { WorkflowCanvas } from "../workflow-canvas";

function setRole(role: WorkspaceRole) {
  useWorkspaceStore.setState({
    workspaces: [
      { id: "ws-1", name: "Test", type: "team", slug: "team-1", role },
    ],
    currentWorkspaceId: "ws-1",
    loaded: true,
  });
}

function openNodeMenu() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <WorkflowCanvas />
    </QueryClientProvider>,
  );
  fireEvent.contextMenu(screen.getByTestId("canvas-node"));
}

/** 뷰어가 캔버스에서 노드를 실행하지 못하게 메뉴 항목을 감춘다(CLE-T-E0Y1PT). */
describe("WorkflowCanvas — 노드 메뉴 권한", () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    executeNode.mockResolvedValue({ data: { data: { executionId: "ex-1" } } });
    useLocaleStore.setState({ locale: "en" });
    useWorkspaceStore.getState().reset();
    useExecutionStore.getState().reset();
    useEditorStore.setState({
      workflowId: "wf-1",
      isDirty: false,
      nodes: [
        {
          id: "n1",
          type: "custom",
          position: { x: 0, y: 0 },
          data: { type: "template", label: "Template", config: {} },
        },
      ],
      edges: [],
    });
  });

  it("편집자에게는 이 노드 실행을 보이고 누르면 그 노드를 실행한다", async () => {
    setRole("editor");
    openNodeMenu();

    fireEvent.click(screen.getByRole("button", { name: /run this node/i }));

    await vi.waitFor(() =>
      expect(executeNode).toHaveBeenCalledWith("wf-1", "n1", {
        previousExecutionId: undefined,
      }),
    );
  });

  it("뷰어에게는 이 노드 실행을 감추고 설정 열기는 남긴다", () => {
    setRole("viewer");
    openNodeMenu();

    expect(screen.getByRole("button", { name: /settings/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /run this node/i })).toBeNull();
  });
});
