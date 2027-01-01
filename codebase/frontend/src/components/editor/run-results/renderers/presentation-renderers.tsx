"use client";

import DOMPurify from "dompurify";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useT } from "@/lib/i18n";
import type { NodeResult } from "@/lib/stores/execution-store";
import { cn } from "@/lib/utils/cn";
import { chartColorAt, chartPointsOf, resolveChartColors, toChartSeriesModel } from "./chart-series";

function isHttpUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** Returns true only when selectedId is a non-null string that matches btnId.
 *  Guards against `undefined === undefined → true` which would render every
 *  button as "selected" and silently swallow its click (spec §10.5 step 3). */
function isButtonSelected(
  selectedId: string | undefined,
  btnId: string | undefined,
): boolean {
  return selectedId != null && selectedId === btnId;
}

/** 대기 중인 버튼을 지금 누를 수 있는지. 뷰어에게는 외부 주소만 여는 링크 버튼만 남긴다(REQ-WSPACE-075). */
function isButtonClickable(
  btn: { type?: string; url?: string },
  isReadOnly: boolean,
): boolean {
  return !isReadOnly || (btn.type === "link" && isHttpUrl(btn.url));
}

// W-3: `style` 속성은 DOMPurify 의 ALLOWED_ATTR 에서 제거.
//
// 사유: inline `style` 은 화이트리스트 CSS 속성을 따로 제한하기 어려워
// (DOMPurify 는 CSS 파서를 갖지 않음) clickjacking·CSS 누출·data: URL 등의
// 우회 벡터를 막기 까다롭다. presentation 노드의 스타일링은 미리 정의된
// 클래스만 허용하는 `class` 기반 접근으로 한정 — 신규 스타일이 필요하면
// Tailwind 유틸리티 클래스 또는 globals.css 에 정의된 컴포넌트 클래스를 사용.
//
// SVG presentation 속성 (`fill`, `stroke`, `transform`, ...) 은 element-level
// 속성이지 CSS 속성이 아니므로 그대로 유지 — 이 값들은 SVG attribute parser 가
// 검증해 잘못된 값은 무시된다.
const SANITIZE_CONFIG = {
  ALLOWED_TAGS: [
    "div", "span", "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
    "ul", "ol", "li", "a", "img", "table", "thead", "tbody", "tr", "th", "td",
    "strong", "em", "b", "i", "u", "code", "pre", "blockquote",
    "svg", "path", "g", "rect", "circle", "line", "polyline", "polygon", "text",
  ],
  ALLOWED_ATTR: [
    "class", "href", "src", "alt", "width", "height",
    "target", "rel", "colspan", "rowspan",
    "viewBox", "d", "fill", "stroke", "stroke-width", "transform",
    "x", "y", "cx", "cy", "r", "rx", "ry", "x1", "y1", "x2", "y2",
    "font-size", "text-anchor", "dominant-baseline", "points",
  ],
};

function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, SANITIZE_CONFIG);
}

/** Basic markdown to HTML conversion for template preview */
function markdownToHtml(md: string): string {
  return md
    // Headers
    .replace(/^######\s+(.+)$/gm, "<h6>$1</h6>")
    .replace(/^#####\s+(.+)$/gm, "<h5>$1</h5>")
    .replace(/^####\s+(.+)$/gm, "<h4>$1</h4>")
    .replace(/^###\s+(.+)$/gm, "<h3>$1</h3>")
    .replace(/^##\s+(.+)$/gm, "<h2>$1</h2>")
    .replace(/^#\s+(.+)$/gm, "<h1>$1</h1>")
    // Bold and italic
    .replace(/\*\*\*(.+?)\*\*\*/g, "<strong><em>$1</em></strong>")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    // Code
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    // Horizontal rule
    .replace(/^---$/gm, "<hr>")
    // Line breaks
    .replace(/\n\n/g, "</p><p>")
    .replace(/\n/g, "<br>")
    .replace(/^(.+)/, "<p>$1")
    .replace(/(.+)$/, "$1</p>");
}

export function JsonContent({ data }: { data: unknown }) {
  return (
    <pre className="overflow-auto whitespace-pre-wrap break-words text-xs font-mono bg-[hsl(var(--muted))] rounded p-2 max-h-[400px]">
      {JSON.stringify(data, null, 2)}
    </pre>
  );
}

interface ColumnDef {
  field: string;
  label: string;
}

function normalizeColumns(raw: unknown, firstRow: unknown): ColumnDef[] {
  if (Array.isArray(raw) && raw.length > 0) {
    // columns can be objects { field, label } or plain strings
    return raw.map((col) => {
      if (typeof col === "object" && col !== null && "field" in col) {
        const c = col as Record<string, unknown>;
        return { field: String(c.field ?? ""), label: String(c.label ?? c.field ?? "") };
      }
      return { field: String(col), label: String(col) };
    });
  }
  // Fallback: infer from first row keys
  if (firstRow && typeof firstRow === "object") {
    return Object.keys(firstRow as Record<string, unknown>).map((k) => ({ field: k, label: k }));
  }
  return [];
}

export function TableContent({ data }: { data: Record<string, unknown> }) {
  const rows = data.rows as unknown[] | undefined;
  if (!rows || !Array.isArray(rows)) {
    return <JsonContent data={data} />;
  }
  const columns = normalizeColumns(data.columns, rows[0]);
  if (columns.length === 0) return <JsonContent data={data} />;

  return (
    <div className="overflow-auto rounded border border-[hsl(var(--border))]">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-[hsl(var(--border))] bg-[hsl(var(--muted))]">
            {/* Compound key — LLM-emitted render_table payloads can produce
                duplicate / undefined col.field; idx fallback keeps React
                keys unique. */}
            {columns.map((col, ci) => (
              <th
                key={`${col.field ?? ""}-${ci}`}
                className="px-3 py-1.5 text-left font-medium"
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, 50).map((row, i) => (
            <tr
              key={i}
              className="border-b border-[hsl(var(--border))] last:border-b-0"
            >
              {columns.map((col, ci) => (
                <td key={`${col.field ?? ""}-${ci}`} className="px-3 py-1">
                  {String(
                    (row as Record<string, unknown>)[col.field] ?? "",
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface CarouselContentProps {
  data: Record<string, unknown>;
  config?: Record<string, unknown>;
  /** Button id of the currently selected (clicked) port button.
   *  `undefined` when no button has been selected yet (e.g. AssistantPresentationsBlock surface).
   *  Must not be compared with `===` directly — use isButtonSelected() to avoid
   *  the `undefined === undefined → true` trap (spec §10.5 step 3). */
  selectedButtonId?: string;
  onPortButtonClick?: (buttonId: string) => void;
  onLinkButtonClick?: (url: string) => void;
  /** 뷰어 화면이면 실행을 이어 가는 버튼만 끈다. 링크 버튼은 남긴다({@link isButtonClickable}). */
  isReadOnly?: boolean;
}

export function CarouselContent({ data, config, selectedButtonId, onPortButtonClick, onLinkButtonClick, isReadOnly = false }: CarouselContentProps) {
  // dynamic 모드: backend 가 `output.items` 채움.
  // static 모드: backend 가 `output: {}` 반환 — 슬라이드 정의는 `config.items` (Principle 1.1 직교).
  const items = ((data.items as
    | Array<{ title?: string; description?: string; image?: string; buttons?: Array<{ id: string; label: string; type?: string; url?: string; style?: string }> }>
    | undefined) ??
    (config?.items as
      | Array<{ title?: string; description?: string; image?: string; buttons?: Array<{ id: string; label: string; type?: string; url?: string; style?: string }> }>
      | undefined)) as
    | Array<{ title?: string; description?: string; image?: string; buttons?: Array<{ id: string; label: string; type?: string; url?: string; style?: string }> }>
    | undefined;

  if (!items || items.length === 0) {
    // Diagnostic hint — AI Agent render_carousel may emit an empty payload
    // when the LLM forgets to populate items. Backend already rejects this
    // as a schema violation (render-tool-provider.ts), but legacy persisted
    // payloads or non-AI-agent surfaces (presentation node mode=dynamic
    // running on empty input) still land here; surface enough info to help
    // the user identify which case.
    const mode = (data.mode ?? config?.mode) as string | undefined;
    return (
      <div className="rounded border border-dashed border-[hsl(var(--border))] p-4 text-center text-xs text-[hsl(var(--muted-foreground))]">
        No items
        {mode && (
          <span className="ml-1 text-[10px]">
            (mode: <code>{String(mode)}</code>)
          </span>
        )}
      </div>
    );
  }

  const isInteractive = !!(onPortButtonClick || onLinkButtonClick);
  // config.layout(SoT, Principle 7) → data.layout 폴백 → 'card'. 실행이력 프리뷰는
  // 시각 레이아웃(card/image/minimal)을 재현하지 않고 값을 배지로만 노출한다 — 시각
  // 재구성은 인터랙티브 채널(웹챗 위젯)이 담당 (spec 0-common §6.1 / 1-carousel §4).
  const layout =
    (config?.layout as string) ?? (data.layout as string) ?? "card";

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5 text-[10px] text-[hsl(var(--muted-foreground))]">
        <span className="rounded-full border border-[hsl(var(--border))] px-1.5 py-0.5 font-medium uppercase tracking-wide">
          layout: {layout}
        </span>
        <span>
          {items.length} slide{items.length === 1 ? "" : "s"}
        </span>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {items.map((item, i) => (
        <div
          key={i}
          className="shrink-0 w-[180px] rounded border border-[hsl(var(--border))] bg-[hsl(var(--muted))] p-2 flex flex-col"
        >
          {isHttpUrl(item.image) && (
            // 이미지 매핑 확인용 — lazy 로딩 썸네일 + 원본 URL 링크(새 탭). 다수 이미지의
            // eager 로드를 피하고(spec 0-common §6.1), title 로 URL hover 확인 가능.
            <a
              href={item.image}
              target="_blank"
              rel="noreferrer noopener"
              title={item.image}
              className="block h-16 rounded bg-[hsl(var(--accent))] mb-1.5 overflow-hidden"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={item.image}
                alt={item.title ?? ""}
                loading="lazy"
                className="h-full w-full object-cover"
              />
            </a>
          )}
          <p className="text-xs font-medium truncate">{item.title}</p>
          {item.description && (
            <p className="text-[10px] text-[hsl(var(--muted-foreground))] line-clamp-2 mt-0.5">
              {item.description}
            </p>
          )}
          {item.buttons && item.buttons.length > 0 && (
            <div className="mt-auto pt-1.5 flex flex-col gap-1">
              {/* Compound key — render_carousel emitted by an LLM may
                  produce duplicate / undefined btn.id; idx fallback. */}
              {item.buttons.map((btn, bi) => {
                // spec/4-nodes/6-presentation/0-common.md §10.5 step 3 —
                // defense-in-depth guard. See isButtonSelected() above.
                const isSelected = isButtonSelected(selectedButtonId, btn.id);
                const isClickable =
                  isInteractive && isButtonClickable(btn, isReadOnly);
                return (
                  <button
                    key={`${btn.id ?? ""}-${bi}`}
                    type="button"
                    disabled={!isClickable && !isSelected}
                    className={cn(
                      "w-full rounded px-2 py-0.5 text-[10px] transition-colors truncate",
                      isSelected
                        ? "border border-[hsl(var(--primary))] bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                        : isClickable
                          ? "border border-[hsl(var(--input))] bg-[hsl(var(--secondary))] text-[hsl(var(--secondary-foreground))] hover:bg-[hsl(var(--secondary))]/80 cursor-pointer"
                          : "border border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))]",
                    )}
                    onClick={() => {
                      if (isSelected) return;
                      if (btn.type === "link" && isHttpUrl(btn.url)) {
                        onLinkButtonClick?.(btn.url);
                      } else {
                        onPortButtonClick?.(btn.id);
                      }
                    }}
                  >
                    {btn.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ))}
      </div>
    </div>
  );
}

/** 축 눈금과 축 라벨 글자 크기(px). */
const AXIS_FONT_SIZE = 11;
/** X축 라벨이 있을 때의 X축 높이(px). recharts 기본 30 으로는 눈금 줄 아래에 라벨 한 줄이 들어가지 않는다. */
const X_AXIS_HEIGHT_WITH_LABEL = 40;
/** Y축 라벨을 세로로 세우는 각도. `insideLeft` 에 두어 기본 Y축 너비 안에 들어가게 한다. */
const Y_AXIS_LABEL_ANGLE = -90;

/** 축 정의의 `label` 이 공백이 아닌 문자열일 때만 돌려준다(REQ-CHART-006). */
function axisLabelOf(axis: unknown): string | undefined {
  if (typeof axis !== "object" || axis === null) return undefined;
  const label = (axis as { label?: unknown }).label;
  return typeof label === "string" && label.trim() !== "" ? label : undefined;
}

export function ChartContent({
  data,
  config,
}: {
  data: Record<string, unknown>;
  config?: Record<string, unknown>;
}) {
  const t = useT();
  // 차트 시각화는 client-side recharts 로 렌더링 (Principle 1.1 직교 — chartType/title/colors 는 config 리터럴).
  // backend `output.rendered` (SVG snapshot) 의존은 폐기됨 — `output.data` (런타임 집계) + `config` 로 재구성.
  // 다중 시리즈 · 색 규칙은 CLE-NODE-CHART 「시리즈와 색」(REQ-CHART-020) 이다.
  const chartType = (config?.chartType as string) ?? "bar";
  const title = config?.title as string | undefined;
  const points = chartPointsOf(data.data);

  if (points.length === 0) return <JsonContent data={data} />;

  const colors = resolveChartColors(config?.colors);
  const { rows, series } = toChartSeriesModel(points);
  // 단일 시리즈는 `y` 하나를 colors[0] 으로 칠한다. 다중 시리즈는 i 번째 시리즈에 colors[i % n].
  const marks =
    series.length > 0
      ? series.map((s, i) => ({
          key: s.key,
          name: s.name === "" ? t("editor.runResults.chartEmptySeries") : s.name,
          color: chartColorAt(colors, i),
        }))
      : [{ key: "y", name: undefined, color: colors[0] }];
  const showLegend = series.length > 0;
  // 축 라벨은 bar · line · area 에만 그린다. pie · donut 에는 축이 없다.
  const xLabel = axisLabelOf(config?.xAxis);
  const yLabel = axisLabelOf(config?.yAxis);
  const xAxisProps = {
    dataKey: "x",
    tick: { fontSize: AXIS_FONT_SIZE },
    ...(xLabel !== undefined && {
      height: X_AXIS_HEIGHT_WITH_LABEL,
      label: { value: xLabel, position: "insideBottom" as const, fontSize: AXIS_FONT_SIZE },
    }),
  };
  const yAxisProps = {
    tick: { fontSize: AXIS_FONT_SIZE },
    ...(yLabel !== undefined && {
      label: {
        value: yLabel,
        angle: Y_AXIS_LABEL_ANGLE,
        position: "insideLeft" as const,
        fontSize: AXIS_FONT_SIZE,
      },
    }),
  };

  const renderChart = () => {
    switch (chartType) {
      case "line":
        return (
          <LineChart data={rows}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
            <XAxis {...xAxisProps} />
            <YAxis {...yAxisProps} />
            <Tooltip />
            {showLegend && <Legend />}
            {marks.map((m) => (
              <Line key={m.key} type="monotone" dataKey={m.key} name={m.name} stroke={m.color} strokeWidth={2} dot={{ r: 3 }} />
            ))}
          </LineChart>
        );
      case "area":
        return (
          <AreaChart data={rows}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
            <XAxis {...xAxisProps} />
            <YAxis {...yAxisProps} />
            <Tooltip />
            {showLegend && <Legend />}
            {marks.map((m) => (
              <Area key={m.key} type="monotone" dataKey={m.key} name={m.name} stroke={m.color} fill={m.color} fillOpacity={0.3} />
            ))}
          </AreaChart>
        );
      case "pie":
      case "donut":
        // pie · donut 은 시리즈를 쓰지 않고 조각마다 colors[i % n] 을 쓴다.
        return (
          <PieChart>
            <Tooltip />
            <Pie
              data={points}
              dataKey="y"
              nameKey="x"
              cx="50%"
              cy="50%"
              outerRadius={90}
              innerRadius={chartType === "donut" ? 50 : 0}
              label={(entry: { x: unknown; y: unknown }) => String(entry.x)}
            >
              {points.map((_, i) => (
                <Cell key={i} fill={chartColorAt(colors, i)} />
              ))}
            </Pie>
          </PieChart>
        );
      case "bar":
      default:
        return (
          <BarChart data={rows}>
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
            <XAxis {...xAxisProps} />
            <YAxis {...yAxisProps} />
            <Tooltip />
            {showLegend && <Legend />}
            {marks.map((m) => (
              <Bar key={m.key} dataKey={m.key} name={m.name} fill={m.color} />
            ))}
          </BarChart>
        );
    }
  };

  return (
    <div className="flex flex-col gap-2">
      {title && <div className="text-sm font-medium">{title}</div>}
      <div className="h-64 w-full">
        <ResponsiveContainer width="100%" height="100%">
          {renderChart()}
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/**
 * Renders the bordered preview fragment for a Template node (html / markdown
 * / text). The "Preview (format)" header, Output Data section, and global
 * button bar are owned by `PresentationContent` — keep this component pure so
 * the shared flow stays consistent with Carousel/Table/Chart.
 *
 * Spec refs:
 *  - presentation 0-common.md §1, §6.5 (Template supports ButtonDef and the
 *    button bar renders below the content)
 *  - presentation 5-template.md §1, §5.4 (`buttons` field, waiting payload)
 *
 * Returns `null` when `rendered` is missing so the parent's Output Data
 * section surfaces the raw payload while the button bar still appears.
 */
export function TemplateContent({
  data,
  config,
}: {
  data: Record<string, unknown>;
  config?: Record<string, unknown>;
}) {
  // Principle 1.1 직교: outputFormat 은 config 리터럴, rendered 는 expression resolver 평가 결과.
  // 옛 `data.format` / `data.content` 잔재는 폐기됨 (Principle 1.1.4, presentation 0-common §4).
  const outputFormat = config?.outputFormat as string | undefined;
  const content = data.rendered as string | undefined;

  if (!content) return null;

  if (outputFormat === "html") {
    return (
      <div className="rounded border border-[hsl(var(--border))] p-3">
        <div
          className="prose prose-sm max-w-none overflow-auto text-xs"
          dangerouslySetInnerHTML={{ __html: sanitizeHtml(content) }}
        />
      </div>
    );
  }
  if (outputFormat === "markdown") {
    return (
      <div className="rounded border border-[hsl(var(--border))] p-3">
        <div
          className="prose prose-sm max-w-none overflow-auto text-xs"
          dangerouslySetInnerHTML={{ __html: sanitizeHtml(markdownToHtml(content)) }}
        />
      </div>
    );
  }
  return (
    <div className="rounded border border-[hsl(var(--border))] p-3">
      <pre className="overflow-auto whitespace-pre-wrap break-words text-xs font-mono bg-[hsl(var(--muted))] rounded p-2">
        {content}
      </pre>
    </div>
  );
}

export function FormSubmittedContent({ data }: { data: Record<string, unknown> }) {
  // Form submission payload lives at `output.interaction.data` per
  // CONVENTIONS §4.5 (Stage 3 of the node-specs-improvement rollout,
  // completed). Legacy executions may still carry `submittedData`
  // (pre-migration) or `formData` (earliest drafts); fall through those
  // paths so historical run records render without a migration backfill.
  const interaction = data.interaction as
    | { data?: unknown }
    | undefined;
  const interactionData =
    interaction && typeof interaction === "object"
      ? (interaction.data as Record<string, unknown> | undefined)
      : undefined;
  const legacyData = (data.submittedData ?? data.formData) as
    | Record<string, unknown>
    | undefined;
  const submittedData = interactionData ?? legacyData;
  if (!submittedData) return <JsonContent data={data} />;
  return (
    <div className="space-y-1 text-xs">
      {Object.entries(submittedData).map(([key, value]) => (
        <div key={key} className="flex gap-2">
          <span className="font-medium text-[hsl(var(--muted-foreground))]">
            {key}:
          </span>
          <span>{String(value)}</span>
        </div>
      ))}
    </div>
  );
}

interface PresentationContentProps {
  result: NodeResult;
  /** Called when the user clicks a port-type button. `buttonId` matches the
   *  button.id field backfilled by `backfillButtonUuids` (spec §10.5 step 3). */
  onPortButtonClick?: (buttonId: string) => void;
  onLinkButtonClick?: (url: string) => void;
  /** When true, only render the visual preview without the raw Output Data JSON section */
  previewOnly?: boolean;
  /** 뷰어 화면이면 실행을 이어 가는 버튼만 끈다. 링크 버튼은 남긴다({@link isButtonClickable}). */
  isReadOnly?: boolean;
}

export function PresentationContent({
  result,
  onPortButtonClick,
  onLinkButtonClick,
  previewOnly = false,
  isReadOnly = false,
}: PresentationContentProps) {
  // Accept both the legacy flat output and the new
  // `{ config, output, meta?, port?, status? }` shape — payload lives under
  // `output` in the latter.
  const rawInput = result.outputData as Record<string, unknown>;
  const isStructured =
    rawInput !== null &&
    typeof rawInput === "object" &&
    !Array.isArray(rawInput) &&
    "config" in rawInput &&
    "output" in rawInput;
  const envelopeConfig = isStructured
    ? (rawInput.config as Record<string, unknown> | undefined)
    : undefined;
  const unwrapped = isStructured
    ? (rawInput.output as Record<string, unknown>)
    : rawInput;
  const raw = unwrapped;
  if (!raw || typeof raw !== "object") return <JsonContent data={raw} />;

  // Unwrap interaction wrappers so renderers see the original payload fields.
  // Three cases to handle:
  //   (a) Legacy resume flat shape: `{ type: 'button_click', buttonId, nodeOutput }`
  //   (b) Structured resume shape: `{ ...waitingOutput, interaction: {type, data:
  //       {buttonId, ...}, receivedAt} }`. The payload fields stay at the top level.
  //   (c) Runs stored before 2026-04-19: `{ interaction: {interactionType, buttonId,
  //       ...}, previousOutput }`. The payload exists only in `previousOutput`.
  let data = raw;
  let selectedButtonId: string | undefined;

  if (
    raw.type === "button_click" &&
    raw.nodeOutput &&
    typeof raw.nodeOutput === "object"
  ) {
    data = raw.nodeOutput as Record<string, unknown>;
    selectedButtonId = raw.buttonId as string | undefined;
  } else if (raw.interaction && typeof raw.interaction === "object") {
    const interaction = raw.interaction as Record<string, unknown>;
    const isPreUnified = "interactionType" in interaction;
    if (
      isPreUnified &&
      raw.previousOutput &&
      typeof raw.previousOutput === "object"
    ) {
      data = raw.previousOutput as Record<string, unknown>;
    }
    const source = (isPreUnified ? interaction : interaction.data) as
      | Record<string, unknown>
      | null
      | undefined;
    selectedButtonId =
      typeof source?.buttonId === "string" ? source.buttonId : undefined;
  }

  let preview: React.ReactNode;
  switch (result.nodeType) {
    case "table":
      preview = <TableContent data={data} />;
      break;
    case "carousel":
      preview = (
        <CarouselContent
          data={data}
          config={envelopeConfig}
          selectedButtonId={selectedButtonId}
          onPortButtonClick={onPortButtonClick}
          onLinkButtonClick={onLinkButtonClick}
          isReadOnly={isReadOnly}
        />
      );
      break;
    case "chart":
      preview = <ChartContent data={data} config={envelopeConfig} />;
      break;
    case "form":
      preview = <FormSubmittedContent data={data} />;
      break;
    case "template":
      // Template joins the shared preview + button bar + Output Data flow so
      // that ButtonDef (spec 4-nodes/6-presentation/0-common.md §1, §6.5 and
      // 5-template.md §1, §5.4) renders below the rendered content.
      preview = <TemplateContent data={data} config={envelopeConfig} />;
      break;
    default:
      return <JsonContent data={data} />;
  }

  // Extract global buttons (exclude item-level buttons using buttonItemMap).
  // Prefer the new envelope `config.buttonConfig`; fall back to the legacy
  // flat location `data.buttonConfig` so pre-migration payloads keep working.
  const btnConfig = ((envelopeConfig?.buttonConfig as
    | Record<string, unknown>
    | undefined) ??
    (data.buttonConfig as Record<string, unknown> | undefined)) as
    | Record<string, unknown>
    | undefined;
  const allButtons = (btnConfig?.buttons ?? []) as Array<{
    id: string;
    label: string;
    type?: "link" | "port";
    url?: string;
    style?: string;
  }>;
  const buttonItemMap = btnConfig?.buttonItemMap as Record<string, number> | undefined;
  const buttons = buttonItemMap
    ? allButtons.filter((btn) => !(btn.id in buttonItemMap))
    : allButtons;
  const isInteractive = !!(onPortButtonClick || onLinkButtonClick);

  // Template gets a format suffix in the Preview header so html/markdown/text
  // rendering mode is visible at a glance (parity with the pre-refactor UX).
  // Legacy flat shape pre-dates the envelope migration — fall back to the
  // top-level `outputFormat` so historic Template runs still surface the
  // correct format.
  const templateFormat =
    (envelopeConfig?.outputFormat as string | undefined) ??
    (rawInput?.outputFormat as string | undefined) ??
    "text";
  const previewHeader =
    result.nodeType === "template" ? `Preview (${templateFormat})` : "Preview";

  return (
    <div className="space-y-3">
      {/* Preview */}
      <div>
        {!previewOnly && (
          <p className="text-xs font-medium text-[hsl(var(--muted-foreground))] mb-1">
            {previewHeader}
          </p>
        )}
        {preview}
        {buttons.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {/* Compound key — render_template emitted by an LLM may produce
                duplicate / undefined btn.id; idx fallback. */}
            {buttons.map((btn, bi) => {
              // spec §10.5 step 3 defense-in-depth guard. See isButtonSelected().
              const isSelected = isButtonSelected(selectedButtonId, btn.id);
              const isClickable =
                isInteractive && isButtonClickable(btn, isReadOnly);
              return (
                <button
                  key={`${btn.id ?? ""}-${bi}`}
                  type="button"
                  disabled={!isClickable && !isSelected}
                  className={cn(
                    "inline-flex items-center rounded-md px-3 py-1 text-xs transition-colors",
                    isSelected
                      ? "border border-[hsl(var(--primary))] bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                      : isClickable
                        ? "border border-[hsl(var(--input))] bg-[hsl(var(--secondary))] text-[hsl(var(--secondary-foreground))] hover:bg-[hsl(var(--secondary))]/80 cursor-pointer"
                        : "border border-[hsl(var(--border))] text-[hsl(var(--muted-foreground))]",
                  )}
                  onClick={() => {
                    if (isSelected) return;
                    if (btn.type === "link" && isHttpUrl(btn.url)) {
                      onLinkButtonClick?.(btn.url);
                    } else {
                      onPortButtonClick?.(btn.id);
                    }
                  }}
                >
                  {btn.label}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {/* Debug data */}
      {!previewOnly && (
        <div>
          <p className="text-xs font-medium text-[hsl(var(--muted-foreground))] mb-1">
            Output Data
          </p>
          <JsonContent data={data} />
        </div>
      )}
    </div>
  );
}
