/**
 * Chart 설정 화면 Preview 가 마지막 실행 입력으로 `output.data` 를 만든다.
 * 규칙은 백엔드 `chart.handler.ts` 의 데이터 고르기 · 집계(CLE-NODE-CHART 실행 로직)와 같다.
 * 두 구현이 같은 결과를 내는지는 백엔드 테스트도 읽는 공유 픽스처로 확인한다.
 * `codebase/shared-fixtures/chart/aggregation.json` 은 `dataField` 로 배열 고르기, 집계 다섯 종류,
 * groupBy 있음 · 없음, pie · donut 의 groupBy 무시, 숫자가 아닌 y 사례를 대조한다.
 * `codebase/shared-fixtures/chart/series.json` 은 다중 시리즈 사례를 `sum` 으로 대조한다.
 * 저장된 호환 키 `dataSource` 경로는 두 픽스처에 없다. 그때는 미리 그리지 않는다(`toChartPreviewPoints` 참고).
 *
 * 설정 값의 `{{ }}` 표현식은 평가하지 않고 적힌 문자열 그대로 키로 쓴다.
 */

/**
 * `groupBy` 로 시리즈를 나누는 차트 유형. 백엔드 `SERIES_CHART_TYPES` 와 같다.
 * 설정 화면(`presentation-configs.tsx` 의 `ChartConfig`)도 이 값으로 Group By 입력을 보일지 정한다.
 */
export const SERIES_CHART_TYPES: ReadonlySet<string> = new Set(["bar", "line", "area"]);

export interface ChartPreviewPoint {
  x: unknown;
  y?: unknown;
  series?: string;
}

function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

function fieldOf(item: unknown, field: unknown): unknown {
  return typeof item === "object" && item !== null && typeof field === "string"
    ? (item as Record<string, unknown>)[field]
    : undefined;
}

function axisOf(axis: unknown): { field?: unknown; aggregation?: unknown } | undefined {
  return typeof axis === "object" && axis !== null
    ? (axis as { field?: unknown; aggregation?: unknown })
    : undefined;
}

/** (series, X) 묶음마다 Y 를 집계한다. 결과 순서는 묶음이 처음 나온 순서다. */
function aggregate(points: ChartPreviewPoint[], aggregation: string): ChartPreviewPoint[] {
  const groups: Array<{ x: unknown; series?: string; values: number[] }> = [];
  const bySeries = new Map<string | undefined, Map<unknown, number[]>>();
  for (const point of points) {
    let byX = bySeries.get(point.series);
    if (!byX) {
      byX = new Map();
      bySeries.set(point.series, byX);
    }
    let values = byX.get(point.x);
    if (!values) {
      values = [];
      byX.set(point.x, values);
      groups.push({ x: point.x, series: point.series, values });
    }
    const value = Number(point.y);
    values.push(isNaN(value) ? 0 : value);
  }
  return groups.map(({ x, series, values }) => {
    const sum = () => values.reduce((a, b) => a + b, 0);
    let y: number;
    switch (aggregation) {
      case "avg":
        y = sum() / values.length;
        break;
      case "count":
        y = values.length;
        break;
      case "min":
        y = Math.min(...values);
        break;
      case "max":
        y = Math.max(...values);
        break;
      default:
        // `sum` 과 알 수 없는 값은 합계다(REQ-CHART-012).
        y = sum();
    }
    return series === undefined ? { x, y } : { x, y, series };
  });
}

/**
 * 입력과 설정으로 Chart `output.data` 를 만든다.
 * `dataField` 가 비어 있고 저장된 호환 키 `dataSource` 가 있으면 `null` 을 돌려준다.
 * 그 값은 실행할 때 엔진이 평가하는 표현식이라 설정 화면에서는 같은 데이터를 만들 수 없다.
 */
export function toChartPreviewPoints(
  input: unknown,
  config: Record<string, unknown>,
): ChartPreviewPoint[] | null {
  const dataField = config.dataField;
  let rows: unknown[];
  if (typeof dataField === "string" && dataField !== "") {
    if (typeof input === "object" && input !== null) {
      const value = (input as Record<string, unknown>)[dataField];
      rows = Array.isArray(value) ? value : [];
    } else {
      rows = Array.isArray(input) ? input : [input];
    }
  } else if (isPresent(config.dataSource)) {
    return null;
  } else {
    rows = Array.isArray(input) ? input : [input];
  }

  const xAxis = axisOf(config.xAxis);
  const yAxis = axisOf(config.yAxis);
  const groupBy =
    typeof config.groupBy === "string" &&
    config.groupBy !== "" &&
    SERIES_CHART_TYPES.has(config.chartType as string)
      ? config.groupBy
      : undefined;

  const points = rows.map((item) => {
    const point: ChartPreviewPoint = { x: fieldOf(item, xAxis?.field) };
    if (yAxis) point.y = fieldOf(item, yAxis.field);
    if (groupBy !== undefined) {
      // 백엔드와 같이 String(item[groupBy] ?? '') 로 시리즈 이름을 만든다.
      point.series = String(fieldOf(item, groupBy) ?? "");
    }
    return point;
  });

  // 백엔드처럼 값이 있기만 하면 집계한다. 문자열이 아닌 값은 합계로 떨어진다.
  return yAxis?.aggregation ? aggregate(points, yAxis.aggregation as string) : points;
}
