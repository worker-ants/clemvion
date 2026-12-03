import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { ChartPreview } from "../chart-preview";
import { ChartConfig } from "../presentation-configs";
import { useEditorStore } from "@/lib/stores/editor-store";
import { useExecutionStore, type NodeResult } from "@/lib/stores/execution-store";
import { useLocaleStore } from "@/lib/stores/locale-store";

// recharts 는 jsdom 에서 크기를 재지 못해 아무것도 그리지 않는다. 차트 요소를 props 를
// 드러내는 div 로 바꿔 Preview 가 렌더러에 넘기는 행과 색을 확인한다.
vi.mock("recharts", () => {
  const Container = ({ children, data }: { children?: React.ReactNode; data?: unknown }) => (
    <div data-testid="chart" data-rows={JSON.stringify(data ?? null)}>
      {children}
    </div>
  );
  const Mark = ({ fill, stroke }: { fill?: string; stroke?: string }) => (
    <div data-testid="mark" data-color={fill ?? stroke} />
  );
  return {
    ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
    BarChart: Container,
    LineChart: Container,
    AreaChart: Container,
    PieChart: Container,
    Bar: Mark,
    Line: Mark,
    Area: Mark,
    Pie: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
    Cell: () => null,
    Legend: () => null,
    CartesianGrid: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Tooltip: () => null,
  };
});

const NODE_ID = "chart-1";

function result(partial: Partial<NodeResult>): NodeResult {
  return {
    nodeId: NODE_ID,
    nodeLabel: "Chart",
    nodeType: "chart",
    nodeCategory: "presentation",
    status: "completed",
    outputData: null,
    ...partial,
  } as NodeResult;
}

const config = {
  chartType: "bar",
  xAxis: { field: "month" },
  yAxis: { field: "revenue", aggregation: "sum" },
  colors: ["#111111"],
};

const rowsOf = () => JSON.parse(screen.getByTestId("chart").getAttribute("data-rows")!);

describe("ChartPreview (CLE-NODE-CHART 설정 화면 Preview)", () => {
  beforeEach(() => {
    cleanup();
    useLocaleStore.setState({ locale: "en" });
    useEditorStore.setState({ selectedNodeId: NODE_ID });
    useExecutionStore.setState({ nodeResults: [] });
  });

  it("마지막 실행 입력이 없으면 차트 대신 안내 한 줄을 보인다", () => {
    render(<ChartPreview config={config} />);
    expect(screen.getByText(/Run the workflow once/)).toBeDefined();
    expect(screen.queryByTestId("chart")).toBeNull();
  });

  it("다른 노드의 실행 입력은 쓰지 않는다", () => {
    useExecutionStore.setState({
      nodeResults: [result({ nodeId: "other", inputData: [{ month: "Jan", revenue: 1 }] })],
    });
    render(<ChartPreview config={config} />);
    expect(screen.getByText(/Run the workflow once/)).toBeDefined();
    expect(screen.queryByTestId("chart")).toBeNull();
  });

  it("마지막 실행 입력이 있으면 지금 설정으로 집계해 차트를 그린다", () => {
    useExecutionStore.setState({
      nodeResults: [
        result({
          inputData: [
            { month: "Jan", revenue: 1 },
            { month: "Jan", revenue: 2 },
            { month: "Feb", revenue: 5 },
          ],
        }),
      ],
    });
    render(<ChartPreview config={config} />);
    expect(screen.getByText(/input data from the last execution/)).toBeDefined();
    expect(rowsOf()).toEqual([
      { x: "Jan", y: 3 },
      { x: "Feb", y: 5 },
    ]);
    // 색은 지금 설정의 colors 를 렌더러 규칙대로 쓴다.
    expect(screen.getByTestId("mark").getAttribute("data-color")).toBe("#111111");
  });

  it("실행이 여러 번이면 가장 늦게 시작한 실행의 입력을 쓴다", () => {
    useExecutionStore.setState({
      nodeResults: [
        result({
          nodeExecutionId: "b",
          startedAt: "2026-12-01T00:00:02.000Z",
          inputData: [{ month: "New", revenue: 1 }],
        }),
        result({
          nodeExecutionId: "a",
          startedAt: "2026-12-01T00:00:01.000Z",
          inputData: [{ month: "Old", revenue: 1 }],
        }),
      ],
    });
    render(<ChartPreview config={config} />);
    expect(rowsOf()).toEqual([{ x: "New", y: 1 }]);
  });

  it("그릴 포인트가 없으면 차트와 출력 JSON 대신 안내 한 줄을 보인다", () => {
    useExecutionStore.setState({
      nodeResults: [result({ inputData: { items: "not-an-array" } })],
    });
    render(<ChartPreview config={{ ...config, dataField: "items" }} />);
    expect(screen.getByText(/no points to draw/)).toBeDefined();
    expect(screen.queryByTestId("chart")).toBeNull();
    expect(screen.queryByText(/"data"/)).toBeNull();
  });

  it("저장된 dataSource 를 쓰는 설정은 미리 그리지 않고 안내를 보인다", () => {
    useExecutionStore.setState({
      nodeResults: [result({ inputData: [{ month: "Jan", revenue: 1 }] })],
    });
    render(<ChartPreview config={{ ...config, dataSource: "{{$var.items}}" }} />);
    expect(screen.getByText(/Data Source \(legacy\) value cannot be previewed/)).toBeDefined();
    expect(screen.queryByTestId("chart")).toBeNull();
  });

  it("ChartConfig 는 Buttons 섹션 위에 Preview 를 둔다", () => {
    render(<ChartConfig config={config} onChange={vi.fn()} />);
    const preview = screen.getByText("Preview");
    const buttons = screen.getByText("Buttons");
    expect(
      preview.compareDocumentPosition(buttons) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
