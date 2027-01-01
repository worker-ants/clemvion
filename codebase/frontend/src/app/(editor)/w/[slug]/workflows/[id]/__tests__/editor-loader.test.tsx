import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const setWorkflow = vi.fn(() => {
  calls.push("setWorkflow");
});
const closeWorkflow = vi.fn();
const loadBackendGraphWarnings = vi.fn((opts?: { signal?: AbortSignal }) => {
  calls.push("loadBackendGraphWarnings");
  return Promise.resolve(opts);
});

vi.mock("@/lib/stores/editor-store", () => {
  const useEditorStore = Object.assign(
    (selector: (s: unknown) => unknown) => selector({ setWorkflow }),
    { getState: () => ({ loadBackendGraphWarnings, closeWorkflow }) },
  );
  return { useEditorStore };
});

vi.mock("@/lib/api/workflows", () => ({
  workflowsApi: {
    get: vi.fn(async () => ({
      data: { data: { name: "wf", createdBy: "u1" } },
    })),
    getNodes: vi.fn(async () => ({ data: { data: [] } })),
    getEdges: vi.fn(async () => ({ data: { data: [] } })),
  },
}));

vi.mock("@/lib/node-definitions", () => ({
  getNodeDefinition: vi.fn(() => undefined),
  loadNodeDefinitions: vi.fn(async () => undefined),
}));

vi.mock("@/components/editor/workflow-editor", () => ({
  WorkflowEditor: () => <div data-testid="editor" />,
}));

vi.mock("@/lib/integrations/cleared-integration-refs", () => ({
  clearedIntegrationRefLabels: vi.fn(() => []),
  takeRestoreClearedIntegrationRefs: vi.fn(() => []),
}));

const { toastDismissMock } = vi.hoisted(() => ({ toastDismissMock: vi.fn() }));
vi.mock("sonner", () => ({
  toast: { warning: vi.fn(), dismiss: toastDismissMock },
}));

import { SAVE_FAILURE_TOAST_ID } from "@/lib/stores/save-failure";
import { workflowsApi } from "@/lib/api/workflows";
import { translate } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { WorkflowEditorLoader } from "../editor-loader";

describe("WorkflowEditorLoader 백엔드 그래프 경고 조회", () => {
  beforeEach(() => {
    calls.length = 0;
    setWorkflow.mockClear();
    loadBackendGraphWarnings.mockClear();
  });
  afterEach(() => cleanup());

  it("setWorkflow 뒤에 signal 과 함께 조회한다", async () => {
    render(<WorkflowEditorLoader workflowId="wf-1" />);
    await waitFor(() =>
      expect(loadBackendGraphWarnings).toHaveBeenCalledTimes(1),
    );
    expect(calls).toEqual(["setWorkflow", "loadBackendGraphWarnings"]);
    const opts = loadBackendGraphWarnings.mock.calls[0][0] as {
      signal: AbortSignal;
    };
    expect(opts.signal).toBeInstanceOf(AbortSignal);
    expect(opts.signal.aborted).toBe(false);
  });

  it("언마운트하면 조회 signal 을 abort 한다", async () => {
    const { unmount } = render(<WorkflowEditorLoader workflowId="wf-1" />);
    await waitFor(() =>
      expect(loadBackendGraphWarnings).toHaveBeenCalledTimes(1),
    );
    const opts = loadBackendGraphWarnings.mock.calls[0][0] as {
      signal: AbortSignal;
    };
    unmount();
    expect(opts.signal.aborted).toBe(true);
  });
});

describe("WorkflowEditorLoader 저장 실패 알림", () => {
  beforeEach(() => toastDismissMock.mockClear());
  afterEach(cleanup);

  it("에디터를 나가면 저장 실패 토스트를 닫는다", async () => {
    const { unmount } = render(<WorkflowEditorLoader workflowId="wf-1" />);
    await waitFor(() => expect(setWorkflow).toHaveBeenCalled());
    expect(toastDismissMock).not.toHaveBeenCalled();

    unmount();
    expect(toastDismissMock).toHaveBeenCalledExactlyOnceWith(
      SAVE_FAILURE_TOAST_ID,
    );
  });

  // 닫지 않으면 나간 뒤에 온 저장 실패를 아직 열려 있는 워크플로우의 실패로 알린다.
  it("에디터를 나가면 스토어의 워크플로우를 닫는다", async () => {
    closeWorkflow.mockClear();
    const { unmount } = render(<WorkflowEditorLoader workflowId="wf-1" />);
    await waitFor(() => expect(setWorkflow).toHaveBeenCalled());
    expect(closeWorkflow).not.toHaveBeenCalled();

    unmount();
    expect(closeWorkflow).toHaveBeenCalledExactlyOnceWith("wf-1");
  });
});

// axios 의 영문 문구를 그대로 보이던 문제(CLE-T-PRB4D3).
describe("WorkflowEditorLoader 불러오기 실패 문구", () => {
  beforeEach(() => useLocaleStore.setState({ locale: "ko" }));
  afterEach(() => cleanup());

  it.each([
    [
      "에러 봉투의 문구",
      {
        message: "Request failed with status code 404",
        response: {
          status: 404,
          data: { error: { code: "SOME_CODE", message: "workflow is gone" } },
        },
      },
      "workflow is gone",
    ],
    [
      "응답이 없으면 기본 문구",
      new Error("Network Error"),
      translate("ko", "editor.loadFailed"),
    ],
  ])("%s를 보인다", async (_label, error, expected) => {
    vi.mocked(workflowsApi.get).mockRejectedValueOnce(error);
    render(<WorkflowEditorLoader workflowId="wf-1" />);
    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(error.message)).toBeNull();
  });
});
