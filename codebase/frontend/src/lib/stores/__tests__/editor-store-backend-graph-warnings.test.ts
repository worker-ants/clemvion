import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Node } from "@xyflow/react";

vi.mock("../../api/workflows", () => ({
  workflowsApi: {
    saveCanvas: vi.fn(),
    graphWarnings: vi.fn(),
  },
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));

import { useEditorStore } from "../editor-store";
import { backendGraphWarningsForConfig } from "../backend-graph-warnings";
import { workflowsApi } from "../../api/workflows";

/**
 * 편집기의 백엔드 전용 그래프 경고 목록(CLE-WF-WARN 「편집기의 백엔드 전용 경고 표시」 · CLE-WF-EDITOR 「저장」).
 * 저장 응답과 편집기를 열 때의 그래프 경고 조회에서 받고, 로컬 평가와 다른 목록에 둔다.
 */

const saveCanvasMock = vi.mocked(workflowsApi.saveCanvas);
const graphWarningsMock = vi.mocked(workflowsApi.graphWarnings);

const SOP_CONFIG = {
  procedureBookId: "book-1",
  connections: { cafe24: "int-1" },
};

const sopNode = (
  id: string,
  config: Record<string, unknown> = SOP_CONFIG,
): Node => ({
  id,
  position: { x: 0, y: 0 },
  data: {
    type: "sop_agent",
    category: "ai",
    label: `SOP ${id}`,
    config,
    isDisabled: false,
  },
});

const permission = (nodeId: string) => ({
  ruleId: "sop_agent:connection-permission",
  severity: "warning" as const,
  nodeId,
  message: "cafe24 connection lacks permission",
  params: { service: "cafe24", operations: "order_get" },
});

const budget = (nodeId: string, severity: "warning" | "error" = "warning") => ({
  ruleId: "ai_agent:tool-payload-budget",
  severity,
  nodeId,
  message: "tool definitions exceed the budget",
  params: {
    node: "Agent",
    bytes: 498265,
    budget: 262144,
    toolCount: 485,
    toolCountMax: 128,
  },
});

const saveResponse = (graphWarnings: unknown) =>
  ({
    data: { data: { workflow: {}, nodes: [], edges: [], graphWarnings } },
  }) as never;

const getResponse = (results: unknown[]) =>
  ({
    data: {
      data: { results, hasError: false, hasWarning: results.length > 0 },
    },
  }) as never;

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

/** 지금 그 노드에 보일 백엔드 경고(캔버스 노드가 쓰는 판정과 같다). */
const visibleFor = (nodeId: string) => {
  const state = useEditorStore.getState();
  const node = state.nodes.find((n) => n.id === nodeId);
  return backendGraphWarningsForConfig(
    state.backendGraphWarnings,
    nodeId,
    (node?.data as { config?: unknown } | undefined)?.config,
  );
};

const setConfig = (id: string, config: Record<string, unknown>) =>
  useEditorStore.getState().updateNodeConfig(id, config);

describe("editor-store 백엔드 전용 그래프 경고", () => {
  beforeEach(() => {
    saveCanvasMock.mockReset();
    graphWarningsMock.mockReset();
    useEditorStore.setState({
      workflowId: "wf-1",
      workflowName: "WF",
      nodes: [sopNode("n1"), sopNode("n2")],
      edges: [],
      isDirty: true,
      savingWorkflowIds: [],
      saveCount: 0,
      undoStack: [],
      redoStack: [],
      graphWarnings: { results: [], hasError: false, hasWarning: false },
      backendGraphWarnings: [],
    });
  });

  describe("saveWorkflow", () => {
    it("저장에 성공하면 응답 graphWarnings 로 목록을 바꾼다", async () => {
      saveCanvasMock.mockResolvedValue(saveResponse([permission("n1")]));

      await useEditorStore.getState().saveWorkflow();

      expect(useEditorStore.getState().backendGraphWarnings).toEqual([
        expect.objectContaining({
          ruleId: "sop_agent:connection-permission",
          nodeId: "n1",
        }),
      ]);
      expect(visibleFor("n1")).toHaveLength(1);
      expect(visibleFor("n2")).toHaveLength(0);
    });

    it("도구 예산 경고는 저장한 뒤에도 남고, 줄여서 저장하면 사라진다", async () => {
      graphWarningsMock.mockResolvedValue(getResponse([budget("n1")]));
      await useEditorStore.getState().loadBackendGraphWarnings();
      expect(visibleFor("n1")).toHaveLength(1);

      saveCanvasMock.mockResolvedValueOnce(saveResponse([budget("n1")]));
      await useEditorStore.getState().saveWorkflow();
      expect(visibleFor("n1")).toHaveLength(1);

      saveCanvasMock.mockResolvedValueOnce(saveResponse([]));
      await useEditorStore.getState().saveWorkflow();
      expect(visibleFor("n1")).toHaveLength(0);
    });

    it("다음 저장 응답이 경고 없이 오면 목록을 비운다", async () => {
      saveCanvasMock.mockResolvedValueOnce(saveResponse([permission("n1")]));
      await useEditorStore.getState().saveWorkflow();
      saveCanvasMock.mockResolvedValueOnce(saveResponse([]));
      await useEditorStore.getState().saveWorkflow();

      expect(useEditorStore.getState().backendGraphWarnings).toEqual([]);
    });

    it("저장에 실패하면 이전 목록을 그대로 둔다", async () => {
      saveCanvasMock.mockResolvedValueOnce(saveResponse([permission("n1")]));
      await useEditorStore.getState().saveWorkflow();
      const before = useEditorStore.getState().backendGraphWarnings;

      saveCanvasMock.mockRejectedValueOnce(new Error("network down"));
      await useEditorStore.getState().saveWorkflow();

      expect(useEditorStore.getState().backendGraphWarnings).toBe(before);
    });

    it("응답에 graphWarnings 가 배열로 없으면 빈 목록으로 본다", async () => {
      saveCanvasMock.mockResolvedValueOnce(saveResponse([permission("n1")]));
      await useEditorStore.getState().saveWorkflow();
      saveCanvasMock.mockResolvedValueOnce(undefined as never);
      await useEditorStore.getState().saveWorkflow();

      expect(useEditorStore.getState().backendGraphWarnings).toEqual([]);
    });

    it("판정 config 는 보낸 payload 다 — 저장 중에 고친 노드의 경고는 응답 뒤 보이지 않는다", async () => {
      const pending = deferred<unknown>();
      saveCanvasMock.mockReturnValue(pending.promise as never);

      const saving = useEditorStore.getState().saveWorkflow();
      setConfig("n1", { ...SOP_CONFIG, connections: { cafe24: "int-2" } });
      pending.resolve(saveResponse([permission("n1"), permission("n2")]));
      await saving;

      expect(visibleFor("n1")).toHaveLength(0);
      expect(visibleFor("n2")).toHaveLength(1);
      // 저장할 때의 config 로 되돌리면 다시 보인다.
      setConfig("n1", SOP_CONFIG);
      expect(visibleFor("n1")).toHaveLength(1);
    });

    it("저장 중에 다른 워크플로를 열었으면 응답의 경고를 넣지 않는다", async () => {
      const pending = deferred<unknown>();
      saveCanvasMock.mockReturnValue(pending.promise as never);

      const saving = useEditorStore.getState().saveWorkflow();
      useEditorStore
        .getState()
        .setWorkflow("wf-2", "Other", [sopNode("n1")], []);
      pending.resolve(saveResponse([permission("n1")]));
      await saving;

      expect(useEditorStore.getState().backendGraphWarnings).toEqual([]);
    });

    it("백엔드 경고는 저장 버튼 판정(graphWarnings.hasError)에 들어가지 않는다", async () => {
      saveCanvasMock.mockResolvedValue(
        saveResponse([budget("n1", "error")]),
      );
      await useEditorStore.getState().saveWorkflow();

      expect(visibleFor("n1")).toEqual([
        expect.objectContaining({ severity: "error" }),
      ]);
      expect(useEditorStore.getState().graphWarnings).toEqual({
        results: [],
        hasError: false,
        hasWarning: false,
      });
    });
  });

  it("로컬 평가는 백엔드 목록을 지우지 않는다", async () => {
    saveCanvasMock.mockResolvedValue(saveResponse([permission("n1")]));
    await useEditorStore.getState().saveWorkflow();
    const before = useEditorStore.getState().backendGraphWarnings;

    useEditorStore.getState().evaluateGraphWarningsLocal();

    expect(useEditorStore.getState().backendGraphWarnings).toBe(before);
  });

  it("노드를 지우면 그 노드의 경고는 보이지 않는다", async () => {
    saveCanvasMock.mockResolvedValue(saveResponse([permission("n1")]));
    await useEditorStore.getState().saveWorkflow();

    useEditorStore.getState().removeNode("n1");

    expect(visibleFor("n1")).toHaveLength(0);
  });

  it("setWorkflow 는 목록을 비운다", async () => {
    saveCanvasMock.mockResolvedValue(saveResponse([permission("n1")]));
    await useEditorStore.getState().saveWorkflow();

    useEditorStore.getState().setWorkflow("wf-1", "WF", [sopNode("n1")], []);

    expect(useEditorStore.getState().backendGraphWarnings).toEqual([]);
  });

  describe("loadBackendGraphWarnings", () => {
    it("그래프 경고 조회 결과에서 백엔드 전용 규칙만 넣는다", async () => {
      graphWarningsMock.mockResolvedValue(
        getResponse([
          permission("n1"),
          budget("n2"),
          {
            ruleId: "graph:unescapable-cycle",
            severity: "warning",
            nodeId: "n2",
            message: "cycle",
          },
        ]),
      );

      await useEditorStore.getState().loadBackendGraphWarnings();

      expect(graphWarningsMock).toHaveBeenCalledWith("wf-1", {
        signal: undefined,
      });
      expect(
        useEditorStore.getState().backendGraphWarnings.map((w) => w.ruleId),
      ).toEqual([
        "sop_agent:connection-permission",
        "ai_agent:tool-payload-budget",
      ]);
      expect(visibleFor("n1")).toHaveLength(1);
      expect(visibleFor("n2")).toHaveLength(1);
    });

    it("판정 config 는 요청한 때의 store config 다", async () => {
      const pending = deferred<unknown>();
      graphWarningsMock.mockReturnValue(pending.promise as never);

      const loading = useEditorStore.getState().loadBackendGraphWarnings();
      setConfig("n1", { ...SOP_CONFIG, connections: { cafe24: "int-2" } });
      pending.resolve(getResponse([permission("n1")]));
      await loading;

      expect(visibleFor("n1")).toHaveLength(0);
    });

    it("조회에 실패하면 빈 목록으로 두고 console.warn 만 남긴다", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      graphWarningsMock.mockRejectedValue(new Error("500"));

      await expect(
        useEditorStore.getState().loadBackendGraphWarnings(),
      ).resolves.toBeUndefined();

      expect(useEditorStore.getState().backendGraphWarnings).toEqual([]);
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });

    it("조회가 끝나기 전에 저장 응답이 오면 조회 결과를 버린다", async () => {
      const pending = deferred<unknown>();
      graphWarningsMock.mockReturnValue(pending.promise as never);
      saveCanvasMock.mockResolvedValue(saveResponse([]));

      const loading = useEditorStore.getState().loadBackendGraphWarnings();
      await useEditorStore.getState().saveWorkflow();
      pending.resolve(getResponse([permission("n1")]));
      await loading;

      expect(useEditorStore.getState().backendGraphWarnings).toEqual([]);
    });

    it("조회가 끝나기 전에 다른 워크플로를 열었으면 조회 결과를 버린다", async () => {
      const pending = deferred<unknown>();
      graphWarningsMock.mockReturnValue(pending.promise as never);

      const loading = useEditorStore.getState().loadBackendGraphWarnings();
      useEditorStore
        .getState()
        .setWorkflow("wf-2", "Other", [sopNode("n1")], []);
      pending.resolve(getResponse([permission("n1")]));
      await loading;

      expect(useEditorStore.getState().backendGraphWarnings).toEqual([]);
    });

    it("앞 워크플로의 저장이 그 사이에 끝나도 새 워크플로의 조회 결과를 넣는다", async () => {
      const save = deferred<never>();
      saveCanvasMock.mockReturnValue(save.promise);
      const saving = useEditorStore.getState().saveWorkflow();

      useEditorStore.getState().setWorkflow("wf-2", "WF2", [sopNode("n1")], []);
      const load = deferred<never>();
      graphWarningsMock.mockReturnValue(load.promise);
      const loading = useEditorStore.getState().loadBackendGraphWarnings();

      save.resolve(saveResponse([]));
      await saving;
      load.resolve(getResponse([budget("n1")]));
      await loading;

      expect(visibleFor("n1")).toHaveLength(1);
    });

    it("취소한 조회의 실패는 경고를 남기지 않는다", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const controller = new AbortController();
      graphWarningsMock.mockImplementation(async () => {
        controller.abort();
        throw new DOMException("aborted", "AbortError");
      });

      await useEditorStore
        .getState()
        .loadBackendGraphWarnings({ signal: controller.signal });

      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it("워크플로가 없으면 부르지 않는다", async () => {
      useEditorStore.setState({ workflowId: null });

      await useEditorStore.getState().loadBackendGraphWarnings();

      expect(graphWarningsMock).not.toHaveBeenCalled();
    });
  });
});
