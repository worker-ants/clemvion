import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useEditorStore } from "@/lib/stores/editor-store";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useExecutionStore } from "@/lib/stores/execution-store";
import { stableConfigKey } from "@/lib/stores/backend-graph-warnings";

// custom-node-graph-warning.test.tsx 와 같은 이유로 ReactFlow 훅을 가볍게 바꾼다.
vi.mock("@xyflow/react", () => ({
  Handle: () => null,
  Position: { Left: "left", Right: "right" },
  useViewportStore: (selector: (s: { transform: number[] }) => unknown) =>
    selector({ transform: [0, 0, 1] }),
  useNodesStore: (selector: (s: { nodes: unknown[] }) => unknown) =>
    selector({ nodes: [] }),
  useUpdateNodeInternals: () => () => {},
}));

import { CustomNode } from "../custom-node";

/**
 * 캔버스 노드 배지가 백엔드 전용 그래프 경고를 로컬 평가 결과와 함께 보인다
 * (CLE-WF-WARN 「편집기의 백엔드 전용 경고 표시」). 판정한 때의 config 와 지금 config 가 같을 때만 보인다.
 */

const NODE_ID = "sop-1";
const SOP_CONFIG = {
  procedureBookId: "book-1",
  connections: { cafe24: "int-1" },
};

function renderNode(config: Record<string, unknown> = SOP_CONFIG) {
  const props = {
    id: NODE_ID,
    type: "custom" as const,
    data: { type: "sop_agent", label: "SOP", config, category: "ai" },
    selected: false,
    dragging: false,
    isConnectable: true,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
    zIndex: 0,
    deletable: true,
    selectable: true,
    draggable: true,
    width: 180,
    height: 80,
  } as never;
  return render(
    <TooltipProvider delayDuration={0}>
      {/* @ts-expect-error — test passes the minimal NodeProps shape */}
      <CustomNode {...props} />
    </TooltipProvider>,
  );
}

const permission = (
  overrides: Partial<{ nodeId: string; severity: "error" | "warning" }> = {},
) => ({
  ruleId: "sop_agent:connection-permission",
  severity: "warning" as const,
  nodeId: NODE_ID,
  message: "The cafe24 connection lacks permission for: order_get.",
  params: { service: "cafe24", operations: "order_get" },
  configKey: stableConfigKey(SOP_CONFIG),
  ...overrides,
});

describe("CustomNode 백엔드 전용 그래프 경고 배지", () => {
  beforeEach(() => {
    cleanup();
    useLocaleStore.setState({ locale: "ko" });
    useExecutionStore.setState({ nodeStatuses: new Map() } as never);
    useEditorStore.setState({
      graphWarnings: { results: [], hasError: false, hasWarning: false },
      backendGraphWarnings: [],
    } as never);
  });

  it("판정한 config 와 지금 config 가 같으면 노란 배지와 번역한 문구를 보인다", async () => {
    useEditorStore.setState({ backendGraphWarnings: [permission()] } as never);
    renderNode();

    const badge = screen.getByTestId("graph-warning-badge");
    expect(badge).toHaveAttribute("data-severity", "warning");

    await userEvent.hover(badge);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).toHaveTextContent(
      "cafe24 연결에 절차집이 쓰는 operation 의 권한이 없어요: order_get.",
    );
  });

  it.each(["warning", "error"] as const)(
    "도구 예산 경고를 받은 심각도(%s)대로 보이고 크기와 개수 기준을 함께 알린다",
    async (severity) => {
      useEditorStore.setState({
        backendGraphWarnings: [
          {
            ruleId: "ai_agent:tool-payload-budget",
            severity,
            nodeId: NODE_ID,
            message: "exceeding the budget of 262144 bytes or 128 tools",
            params: {
              node: "상담",
              bytes: 148590,
              budget: 262144,
              toolCount: 161,
              toolCountMax: 128,
            },
            configKey: stableConfigKey(SOP_CONFIG),
          },
        ],
      } as never);
      renderNode();

      const badge = screen.getByTestId("graph-warning-badge");
      expect(badge).toHaveAttribute("data-severity", severity);

      await userEvent.hover(badge);
      const tooltip = await screen.findByRole("tooltip");
      expect(tooltip).toHaveTextContent(
        "148590 bytes, 도구 161개로 기준(262144 bytes 또는 도구 128개)을 넘어요",
      );
    },
  );

  it("config 를 바꾼 노드에는 배지를 보이지 않는다", () => {
    useEditorStore.setState({ backendGraphWarnings: [permission()] } as never);
    renderNode({ ...SOP_CONFIG, connections: { cafe24: "int-2" } });

    expect(screen.queryByTestId("graph-warning-badge")).toBeNull();
  });

  it("다른 노드의 경고는 보이지 않는다", () => {
    useEditorStore.setState({
      backendGraphWarnings: [permission({ nodeId: "other" })],
    } as never);
    renderNode();

    expect(screen.queryByTestId("graph-warning-badge")).toBeNull();
  });

  it("로컬 평가의 error 가 있으면 빨간 배지이고 두 문구를 함께 보인다", async () => {
    useEditorStore.setState({
      graphWarnings: {
        results: [
          {
            ruleId: "graph:unknown-local-rule",
            severity: "error",
            nodeId: NODE_ID,
            message: "Local error message.",
          },
        ],
        hasError: true,
        hasWarning: false,
      },
      backendGraphWarnings: [permission()],
    } as never);
    renderNode();

    const badge = screen.getByTestId("graph-warning-badge");
    expect(badge).toHaveAttribute("data-severity", "error");

    await userEvent.hover(badge);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip).toHaveTextContent("Local error message.");
    expect(tooltip).toHaveTextContent("order_get");
  });
});
