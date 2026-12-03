import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { toChartPreviewPoints } from "../chart-preview-data";

/**
 * 설정 화면 Preview 는 마지막 실행 입력을 백엔드 ChartHandler 와 같은 규칙으로 `output.data` 로 바꾼다.
 * 기대값은 백엔드 테스트도 읽는 공유 픽스처 두 개에서 온다.
 * `codebase/shared-fixtures/chart/aggregation.json` 은 데이터 고르기와 집계 다섯 종류 · groupBy 사례이고
 * `codebase/shared-fixtures/chart/series.json` 은 다중 시리즈 사례의 `sum` 이다.
 */
// 이 파일(codebase/frontend/src/components/editor/settings-panel/node-configs/__tests__/)에서 일곱 단계 위가 codebase/ 다.
const SERIES_FIXTURE = path.resolve(
  __dirname,
  "../../../../../../../shared-fixtures/chart/series.json",
);
const AGGREGATION_FIXTURE = path.resolve(
  __dirname,
  "../../../../../../../shared-fixtures/chart/aggregation.json",
);

interface SeriesCase {
  name: string;
  points: Array<Record<string, unknown>>;
  render: { series: string[] };
  sum: unknown[];
}

const seriesCases = (
  JSON.parse(readFileSync(SERIES_FIXTURE, "utf8")) as { cases: SeriesCase[] }
).cases;

interface AggregationCase {
  name: string;
  input: unknown;
  config: Record<string, unknown>;
  data: unknown[];
}

const aggregationCases = (
  JSON.parse(readFileSync(AGGREGATION_FIXTURE, "utf8")) as { cases: AggregationCase[] }
).cases;

describe("toChartPreviewPoints 공유 집계 사례 (codebase/shared-fixtures/chart/aggregation.json)", () => {
  it("사례를 읽었다 (vacuous 방지)", () => {
    expect(aggregationCases.length).toBeGreaterThanOrEqual(20);
  });

  // `data` 는 백엔드 ChartHandler 가 같은 input · config 로 낸 output.data 다.
  it.each(aggregationCases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(toChartPreviewPoints(c.input, c.config)).toEqual(c.data);
  });
});

describe("toChartPreviewPoints 공유 시리즈 사례 (codebase/shared-fixtures/chart/series.json)", () => {
  it("사례를 읽었다 (vacuous 방지)", () => {
    expect(seriesCases.length).toBeGreaterThanOrEqual(8);
  });

  // 백엔드 chart.handler.spec.ts 와 같은 방식으로 행을 만들어 sum 으로 집계한다.
  it.each(seriesCases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const rows = c.points.map((p) => ({
      month: p.x,
      revenue: p.y,
      ...("series" in p ? { region: p.series } : {}),
    }));
    expect(
      toChartPreviewPoints(rows, {
        chartType: "bar",
        xAxis: { field: "month" },
        yAxis: { field: "revenue", aggregation: "sum" },
        ...(c.render.series.length > 0 ? { groupBy: "region" } : {}),
      }),
    ).toEqual(c.sum);
  });
});

describe("toChartPreviewPoints 데이터 고르기와 집계 (CLE-NODE-CHART 실행 로직)", () => {
  const rows = [
    { m: "Jan", v: 1, r: "A" },
    { m: "Jan", v: 3, r: "B" },
    { m: "Feb", v: "x", r: "A" },
  ];
  const axes = { xAxis: { field: "m" }, yAxis: { field: "v" } };

  it("집계가 없으면 행마다 원래 Y 값을 쓴다", () => {
    expect(toChartPreviewPoints(rows, { chartType: "line", ...axes })).toEqual([
      { x: "Jan", y: 1 },
      { x: "Jan", y: 3 },
      { x: "Feb", y: "x" },
    ]);
  });

  it.each([
    ["sum", [{ x: "Jan", y: 4 }, { x: "Feb", y: 0 }]],
    ["count", [{ x: "Jan", y: 2 }, { x: "Feb", y: 1 }]],
    ["avg", [{ x: "Jan", y: 2 }, { x: "Feb", y: 0 }]],
    ["min", [{ x: "Jan", y: 1 }, { x: "Feb", y: 0 }]],
    ["max", [{ x: "Jan", y: 3 }, { x: "Feb", y: 0 }]],
    ["unknown", [{ x: "Jan", y: 4 }, { x: "Feb", y: 0 }]],
  ])("aggregation %s 로 X 값이 같은 행을 묶는다", (aggregation, expected) => {
    expect(
      toChartPreviewPoints(rows, {
        chartType: "bar",
        xAxis: { field: "m" },
        yAxis: { field: "v", aggregation },
      }),
    ).toEqual(expected);
  });

  it("groupBy 가 있으면 bar 는 포인트마다 series 를 싣는다", () => {
    expect(toChartPreviewPoints(rows, { chartType: "bar", ...axes, groupBy: "r" })).toEqual([
      { x: "Jan", y: 1, series: "A" },
      { x: "Jan", y: 3, series: "B" },
      { x: "Feb", y: "x", series: "A" },
    ]);
  });

  it.each(["pie", "donut"])("%s 는 groupBy 가 있어도 series 를 싣지 않는다", (chartType) => {
    expect(toChartPreviewPoints(rows, { chartType, ...axes, groupBy: "r" })).toEqual([
      { x: "Jan", y: 1 },
      { x: "Jan", y: 3 },
      { x: "Feb", y: "x" },
    ]);
  });

  it("dataField 가 있으면 입력 객체의 그 키를 데이터 배열로 쓴다", () => {
    expect(
      toChartPreviewPoints({ items: rows.slice(0, 1) }, { chartType: "bar", dataField: "items", ...axes }),
    ).toEqual([{ x: "Jan", y: 1 }]);
  });

  it("dataField 의 값이 배열이 아니면 빈 배열이다", () => {
    expect(
      toChartPreviewPoints({ items: "nope" }, { chartType: "bar", dataField: "items", ...axes }),
    ).toEqual([]);
  });

  it("dataField 가 있는데 입력이 객체가 아니면 입력을 한 항목짜리 배열로 쓴다", () => {
    expect(toChartPreviewPoints(5, { chartType: "bar", dataField: "items", ...axes })).toEqual([
      { x: undefined, y: undefined },
    ]);
  });

  it("dataField 가 비어 있으면 입력 배열을 그대로 쓴다", () => {
    expect(toChartPreviewPoints(rows.slice(0, 1), { chartType: "bar", dataField: "", ...axes })).toEqual([
      { x: "Jan", y: 1 },
    ]);
  });

  it("yAxis 가 없으면 y 를 싣지 않는다", () => {
    expect(toChartPreviewPoints([{ m: "Jan" }], { chartType: "bar", xAxis: { field: "m" } })).toEqual([
      { x: "Jan" },
    ]);
  });

  it("dataField 가 비어 있고 저장된 dataSource 가 있으면 미리 그릴 수 없어 null 이다", () => {
    expect(
      toChartPreviewPoints(rows, { chartType: "bar", dataSource: "{{$var.items}}", ...axes }),
    ).toBeNull();
  });

  it("dataField 가 있으면 저장된 dataSource 는 보지 않는다", () => {
    expect(
      toChartPreviewPoints(
        { items: rows.slice(0, 1) },
        { chartType: "bar", dataField: "items", dataSource: "{{$var.items}}", ...axes },
      ),
    ).toEqual([{ x: "Jan", y: 1 }]);
  });

  it.each(["", null])("dataSource 가 %j 이면 값이 없는 것으로 본다", (dataSource) => {
    expect(
      toChartPreviewPoints(rows.slice(0, 1), { chartType: "bar", dataSource, ...axes }),
    ).toEqual([{ x: "Jan", y: 1 }]);
  });
});
