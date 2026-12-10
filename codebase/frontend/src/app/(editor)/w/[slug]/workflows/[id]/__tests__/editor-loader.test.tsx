import { render, waitFor, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const setWorkflow = vi.fn(() => {
  calls.push("setWorkflow");
});
const loadBackendGraphWarnings = vi.fn((opts?: { signal?: AbortSignal }) => {
  calls.push("loadBackendGraphWarnings");
  return Promise.resolve(opts);
});

vi.mock("@/lib/stores/editor-store", () => {
  const useEditorStore = Object.assign(
    (selector: (s: unknown) => unknown) => selector({ setWorkflow }),
    { getState: () => ({ loadBackendGraphWarnings }) },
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

vi.mock("sonner", () => ({ toast: { warning: vi.fn() } }));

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
