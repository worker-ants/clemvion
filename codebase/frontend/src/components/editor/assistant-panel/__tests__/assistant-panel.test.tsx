import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { AssistantPanel } from "../assistant-panel";
import { useAssistantStore } from "@/lib/stores/assistant-store";
import { useEditorStore } from "@/lib/stores/editor-store";
import { useLocaleStore } from "@/lib/stores/locale-store";

vi.mock("@/components/llm-config/llm-config-selector", () => ({
  LlmConfigSelector: () => null,
}));

// [어시스턴트 에러 처리](CLE-WF-ASSIST-ERROR) — 스토어의 `draftToRestore` 가
// 입력창에 들어가고 그 뒤 스토어 값이 비워지는 배선을 본다.
describe("AssistantPanel — 보내지 못한 글 되돌리기 배선", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: "ko" });
    useEditorStore.setState({ workflowId: null, selectedNodeId: null });
    useAssistantStore.setState({
      isOpen: true,
      messages: [],
      isStreaming: false,
      draftToRestore: null,
    });
  });
  afterEach(() => {
    cleanup();
  });

  it("draftToRestore 가 입력창에 들어가고 스토어 값은 null 로 비워진다", () => {
    render(<AssistantPanel />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("");

    act(() => {
      useAssistantStore.setState({ draftToRestore: "보낸 글" });
    });

    expect(textarea.value).toBe("보낸 글");
    expect(useAssistantStore.getState().draftToRestore).toBeNull();
  });
});
