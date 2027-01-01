import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEditorStore } from "@/lib/stores/editor-store";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";

vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

import { EditorToolbar } from "../editor-toolbar";

// CLE-WF-EDITOR 「저장」 — 저장 표시와 저장 버튼은 지금 연 워크플로우의 저장만 본다.
describe("EditorToolbar — 저장 상태", () => {
  beforeEach(() => {
    cleanup();
    useLocaleStore.setState({ locale: "ko" });
    useWorkspaceStore.setState({
      workspaces: [
        { id: "ws-1", name: "Test", type: "team", slug: "team-1", role: "editor" },
      ],
      currentWorkspaceId: "ws-1",
      loaded: true,
    });
    useEditorStore.setState({
      workflowId: "wf-2",
      isDirty: true,
      savingWorkflowIds: [],
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EditorToolbar receivingRealtime={false} />
      </QueryClientProvider>,
    );
  });

  const saveButton = () => screen.getByRole("button", { name: "저장" });

  it("다른 워크플로우를 저장하는 중이면 저장 버튼을 쓸 수 있고 「저장 중」으로 보이지 않는다", () => {
    act(() => useEditorStore.setState({ savingWorkflowIds: ["wf-1"] }));
    expect(saveButton()).toBeEnabled();
    expect(screen.queryByText("저장 중...")).not.toBeInTheDocument();
  });

  it("지금 연 워크플로우를 저장하는 중이면 저장 버튼을 막고 「저장 중」으로 보인다", () => {
    act(() => useEditorStore.setState({ savingWorkflowIds: ["wf-1", "wf-2"] }));
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText("저장 중...")).toBeInTheDocument();
  });
});
