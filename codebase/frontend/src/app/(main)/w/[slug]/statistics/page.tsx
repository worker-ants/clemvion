"use client";

import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import {
  statisticsApi,
  type StatsSummary,
  type ExecutionDataPoint,
  type ErrorEntry,
  type TopWorkflow,
  type NodeStat,
  type LlmUsageSummaryResponse,
  type SopMetricsReport,
} from "@/lib/api/statistics";
import {
  procedureBooksApi,
  procedureBooksListQueryKey,
  PROCEDURE_BOOK_OPTIONS_PARAMS,
} from "@/lib/api/procedure-books";
import { SopMetricsPanel } from "@/components/statistics/sop-metrics-panel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
} from "@/components/ui/card";
import { cn } from "@/lib/utils/cn";
import {
  Loader2,
  Activity,
  CheckCircle,
  XCircle,
  Clock,
  Download,
  ChevronDown,
  TrendingUp,
  TrendingDown,
} from "lucide-react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
} from "recharts";
import { useT, type TranslationKey } from "@/lib/i18n";

/* ---------- types ---------- */

interface Workflow {
  id: string;
  name: string;
}

/* ---------- constants ---------- */

const PERIODS = ["1d", "7d", "30d", "90d"] as const;
type Preset = (typeof PERIODS)[number];
type Period = Preset | "custom";

const PERIOD_LABEL_KEYS: Record<Preset, TranslationKey> = {
  "1d": "statistics.periodToday",
  "7d": "statistics.period7d",
  "30d": "statistics.period30d",
  "90d": "statistics.period90d",
};

const PIE_COLORS = [
  "#ef4444",
  "#f97316",
  "#eab308",
  "#22c55e",
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#14b8a6",
];

type StatisticsTab = "runs" | "sop";

const parseTab = (raw: string | null): StatisticsTab =>
  raw === "sop" ? "sop" : "runs";

/** SOP 통계가 받는 사용자 지정 범위의 상한. 백엔드 `SopStatisticsService` 도 같은 값으로 거른다. */
const SOP_MAX_RANGE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/* ---------- helpers ---------- */

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60_000).toFixed(1)}m`;
}

function extractData<T>(res: { data: { data?: T } | T }): T {
  const d = res.data as { data?: T };
  return (d.data ?? d) as T;
}

/* ---------- Dropdown component ---------- */

function Dropdown({
  trigger,
  children,
  align = "right",
}: {
  trigger: React.ReactNode;
  children: React.ReactNode;
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  return (
    <div ref={ref} className="relative inline-block">
      <div onClick={() => setOpen((prev) => !prev)}>{trigger}</div>
      {open && (
        <div
          className={cn(
            "absolute z-50 mt-1 min-w-[160px] rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] py-1 shadow-lg",
            align === "right" ? "right-0" : "left-0",
          )}
          onClick={() => setOpen(false)}
        >
          {children}
        </div>
      )}
    </div>
  );
}

function DropdownItem({
  children,
  onClick,
}: {
  children: React.ReactNode;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      className="flex w-full items-center px-3 py-2 text-sm hover:bg-[hsl(var(--accent))] text-left"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** 「전체」와 항목 하나를 고르는 필터. 워크플로우 필터와 절차집 필터가 함께 쓴다. */
function FilterDropdown({
  label,
  allLabel,
  options,
  onSelect,
}: {
  label: string;
  allLabel: string;
  options: { id: string; name: string }[] | undefined;
  onSelect: (id: string) => void;
}) {
  return (
    <Dropdown
      trigger={
        <Button variant="outline" size="sm" className="min-w-[180px] justify-between">
          <span className="truncate">{label}</span>
          <ChevronDown className="ml-2 h-3 w-3 shrink-0" />
        </Button>
      }
      align="left"
    >
      <DropdownItem onClick={() => onSelect("")}>{allLabel}</DropdownItem>
      {options?.map((option) => (
        <DropdownItem key={option.id} onClick={() => onSelect(option.id)}>
          {option.name}
        </DropdownItem>
      ))}
    </Dropdown>
  );
}

/* ---------- custom tooltip ---------- */

function ChartTooltipContent({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ name: string; value: number; color: string }>;
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-3 shadow-md text-sm">
      <p className="mb-1 font-medium text-[hsl(var(--foreground))]">{label}</p>
      {payload.map((entry) => (
        <div key={entry.name} className="flex items-center gap-2">
          <span
            className="inline-block h-2.5 w-2.5 rounded-full"
            style={{ backgroundColor: entry.color }}
          />
          <span className="text-[hsl(var(--muted-foreground))]">
            {entry.name}:
          </span>
          <span className="font-medium text-[hsl(var(--foreground))]">
            {entry.value}
          </span>
        </div>
      ))}
    </div>
  );
}

/* ---------- main page ---------- */

export default function StatisticsPage() {
  const t = useT();
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const tab = parseTab(searchParams.get("tab"));
  const isSop = tab === "sop";
  const [period, setPeriod] = useState<Period>("7d");
  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string>("");
  const [selectedBookId, setSelectedBookId] = useState<string>("");
  // 적용된 custom 범위 (period === "custom" 일 때만 쿼리에 반영).
  const [customStart, setCustomStart] = useState<string>("");
  const [customEnd, setCustomEnd] = useState<string>("");
  // 드래프트 입력값 (Apply 전까지는 쿼리에 반영하지 않는다).
  const [draftStart, setDraftStart] = useState<string>("");
  const [draftEnd, setDraftEnd] = useState<string>("");

  const workflowParam = selectedWorkflowId || undefined;

  // period=custom 일 때 모든 /statistics/* 쿼리에 startDate/endDate 를 함께 전달한다.
  const rangeParams = useMemo(
    () =>
      period === "custom" && customStart && customEnd
        ? { startDate: customStart, endDate: customEnd }
        : {},
    [period, customStart, customEnd],
  );

  // custom 모드인데 아직 범위 미적용이면 쿼리를 보류한다.
  const rangeReady = period !== "custom" || (!!customStart && !!customEnd);
  // 고른 탭의 집계만 부른다.
  const runsReady = rangeReady && !isSop;
  const sopRangeTooLong =
    period === "custom" &&
    Date.parse(customEnd) - Date.parse(customStart) >
      SOP_MAX_RANGE_DAYS * DAY_MS;

  const onTabChange = useCallback(
    (next: string) => {
      const params = new URLSearchParams(searchParams.toString());
      if (parseTab(next) === "sop") params.set("tab", "sop");
      else params.delete("tab");
      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname);
    },
    [pathname, router, searchParams],
  );

  const applyCustomRange = useCallback(() => {
    if (!draftStart || !draftEnd) return;
    setCustomStart(draftStart);
    setCustomEnd(draftEnd);
    setPeriod("custom");
  }, [draftStart, draftEnd]);

  /* --- queries --- */

  const { data: workflows } = useQuery<Workflow[]>({
    queryKey: ["workflows-list"],
    queryFn: async () => {
      // /workflows: cross-domain — workflows 트랙에서 이전 예정
      const res = await apiClient.get("/workflows", {
        params: { limit: 200 },
      });
      const d = extractData<{ items?: Workflow[] } | Workflow[]>(res);
      return Array.isArray(d) ? d : (d as { items?: Workflow[] }).items ?? [];
    },
    staleTime: 60_000,
    enabled: !isSop,
  });

  const { data: books } = useQuery({
    queryKey: procedureBooksListQueryKey(PROCEDURE_BOOK_OPTIONS_PARAMS),
    queryFn: () => procedureBooksApi.list(PROCEDURE_BOOK_OPTIONS_PARAMS),
    staleTime: 60_000,
    enabled: isSop,
  });

  const {
    data: sopReport,
    isLoading: sopLoading,
    isError: sopError,
  } = useQuery<SopMetricsReport>({
    queryKey: ["statistics-sop", period, selectedBookId, rangeParams],
    queryFn: () =>
      statisticsApi.getSopMetrics({
        period,
        ...(selectedBookId ? { procedureBookId: selectedBookId } : {}),
        ...rangeParams,
      }),
    enabled: isSop && rangeReady && !sopRangeTooLong,
  });

  const {
    data: summary,
    isLoading: summaryLoading,
    isError: summaryError,
  } = useQuery<StatsSummary>({
    queryKey: ["statistics-summary", period, selectedWorkflowId, rangeParams],
    queryFn: () =>
      statisticsApi.getSummary({
        period,
        workflowId: workflowParam,
        ...rangeParams,
      }),
    enabled: runsReady,
  });

  const { data: executions, isLoading: executionsLoading } = useQuery<
    ExecutionDataPoint[]
  >({
    queryKey: ["statistics-executions", period, selectedWorkflowId, rangeParams],
    queryFn: () =>
      statisticsApi.getExecutions({
        period,
        workflowId: workflowParam,
        ...rangeParams,
      }),
    enabled: runsReady,
  });

  const { data: errors, isLoading: errorsLoading } = useQuery<ErrorEntry[]>({
    queryKey: ["statistics-errors", period, selectedWorkflowId, rangeParams],
    queryFn: () =>
      statisticsApi.getErrors({
        period,
        workflowId: workflowParam,
        ...rangeParams,
      }),
    enabled: runsReady,
  });

  const { data: topWorkflows, isLoading: topLoading } = useQuery<
    TopWorkflow[]
  >({
    queryKey: ["statistics-top-workflows", period, rangeParams],
    queryFn: () => statisticsApi.getTopWorkflows({ period, ...rangeParams }),
    enabled: !selectedWorkflowId && runsReady,
  });

  const { data: nodeStats, isLoading: nodeStatsLoading } = useQuery<
    NodeStat[]
  >({
    queryKey: ["statistics-node-stats", period, selectedWorkflowId, rangeParams],
    queryFn: () =>
      statisticsApi.getNodeStats({
        period,
        workflowId: selectedWorkflowId,
        ...rangeParams,
      }),
    enabled: !!selectedWorkflowId && runsReady,
  });

  const { data: llmUsage, isLoading: llmUsageLoading } =
    useQuery<LlmUsageSummaryResponse>({
      queryKey: ["statistics-llm-usage", period, selectedWorkflowId, rangeParams],
      queryFn: () =>
        statisticsApi.getLlmUsageSummary({
          period,
          workflowId: workflowParam,
          ...rangeParams,
        }),
      enabled: runsReady,
    });

  /* --- derived --- */

  const failureRate = useMemo(() => {
    if (!summary || summary.totalExecutions === 0) return 0;
    return (
      ((summary.failedCount + summary.cancelledCount) /
        summary.totalExecutions) *
      100
    );
  }, [summary]);

  const cards = useMemo(
    () => [
      {
        title: t("statistics.totalRuns"),
        value: summary?.totalExecutions ?? 0,
        format: (v: number) => v.toLocaleString(),
        change: summary?.totalExecutionsChangeRate ?? null,
        icon: (
          <Activity className="h-5 w-5 text-[hsl(var(--muted-foreground))]" />
        ),
      },
      {
        title: t("statistics.successRate"),
        value: summary?.successRate ?? 0,
        format: (v: number) => `${v.toFixed(1)}%`,
        change: null,
        icon: <CheckCircle className="h-5 w-5 text-green-500" />,
      },
      {
        title: t("statistics.failureRate"),
        value: failureRate,
        format: (v: number) => `${v.toFixed(1)}%`,
        change: null,
        icon: <XCircle className="h-5 w-5 text-red-500" />,
      },
      {
        title: t("statistics.avgDuration"),
        value: summary?.avgDurationMs ?? 0,
        format: (v: number) => formatDuration(v),
        change: null,
        icon: (
          <Clock className="h-5 w-5 text-[hsl(var(--muted-foreground))]" />
        ),
      },
    ],
    [summary, failureRate, t],
  );

  /* --- export handler --- */

  const handleExport = useCallback(
    async (format: "csv" | "json") => {
      try {
        const blob = await statisticsApi.exportStats({
          period,
          format,
          ...rangeParams,
        });
        downloadBlob(blob, `statistics-${period}.${format}`);
      } catch {
        // silently fail — could add toast in the future
      }
    },
    [period, rangeParams],
  );

  // 화면이 받은 리포트를 그대로 저장한다. 실행 통계의 내보내기 API 는 부르지 않는다.
  const handleSopExport = useCallback(() => {
    if (!sopReport) return;
    downloadBlob(
      new Blob([JSON.stringify(sopReport, null, 2)], {
        type: "application/json",
      }),
      `sop-metrics-${period}.json`,
    );
  }, [sopReport, period]);

  /* --- bottleneck detection for node stats --- */

  const bottleneckNodeId = useMemo(() => {
    if (!nodeStats?.length) return null;
    let maxDuration = -1;
    let id = "";
    for (const ns of nodeStats) {
      if (ns.avgDurationMs > maxDuration) {
        maxDuration = ns.avgDurationMs;
        id = ns.nodeId;
      }
    }
    return id;
  }, [nodeStats]);

  /* --- top workflows data for horizontal bar --- */

  const topWorkflowsChartData = useMemo(() => {
    if (!topWorkflows?.length) return [];
    return [...topWorkflows]
      .sort((a, b) => a.executionCount - b.executionCount)
      .slice(0, 10);
  }, [topWorkflows]);

  /* --- loading state --- */

  const isInitialLoading = summaryLoading;

  /* --- selected workflow name --- */

  const selectedWorkflowName = useMemo(() => {
    if (!selectedWorkflowId) return t("statistics.allWorkflows");
    return (
      workflows?.find((w) => w.id === selectedWorkflowId)?.name ??
      t("statistics.unknownWorkflow")
    );
  }, [selectedWorkflowId, workflows, t]);

  const selectedBookName = selectedBookId
    ? (books?.items.find((b) => b.id === selectedBookId)?.name ??
      t("statistics.unknownProcedureBook"))
    : t("statistics.allProcedureBooks");

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <h1 className="text-3xl font-bold">{t("statistics.title")}</h1>
        {isSop ? (
          <Button
            variant="outline"
            size="sm"
            disabled={!sopReport}
            onClick={handleSopExport}
          >
            <Download className="mr-2 h-4 w-4" />
            {t("statistics.exportJson")}
          </Button>
        ) : (
          <Dropdown
            trigger={
              <Button variant="outline" size="sm">
                <Download className="mr-2 h-4 w-4" />
                {t("statistics.export")}
                <ChevronDown className="ml-2 h-3 w-3" />
              </Button>
            }
          >
            <DropdownItem onClick={() => handleExport("csv")}>
              {t("statistics.exportCsv")}
            </DropdownItem>
            <DropdownItem onClick={() => handleExport("json")}>
              {t("statistics.exportJson")}
            </DropdownItem>
          </Dropdown>
        )}
      </div>

      <Tabs value={tab} onValueChange={onTabChange} className="space-y-6">
        <TabsList>
          <TabsTrigger value="runs">{t("statistics.tabRuns")}</TabsTrigger>
          <TabsTrigger value="sop">{t("statistics.tabSop")}</TabsTrigger>
        </TabsList>

        {/* Filters */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
          {/* Period Selector */}
          <div className="flex flex-wrap gap-2">
            {PERIODS.map((p) => (
              <Button
                key={p}
                variant={period === p ? "default" : "outline"}
                size="sm"
                onClick={() => setPeriod(p)}
              >
                {t(PERIOD_LABEL_KEYS[p])}
              </Button>
            ))}
            <Button
              variant={period === "custom" ? "default" : "outline"}
              size="sm"
              onClick={() => setPeriod("custom")}
            >
              {t("statistics.periodCustom")}
            </Button>
          </div>

          {/* Custom Date Range Picker */}
          {period === "custom" && (
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="date"
                aria-label={t("statistics.customRangeStart")}
                className="h-9 w-auto text-sm"
                value={draftStart}
                max={draftEnd || undefined}
                onChange={(e) => setDraftStart(e.target.value)}
              />
              <span className="text-sm text-[hsl(var(--muted-foreground))]">
                –
              </span>
              <Input
                type="date"
                aria-label={t("statistics.customRangeEnd")}
                className="h-9 w-auto text-sm"
                value={draftEnd}
                min={draftStart || undefined}
                onChange={(e) => setDraftEnd(e.target.value)}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!draftStart || !draftEnd}
                onClick={applyCustomRange}
              >
                {t("statistics.customRangeApply")}
              </Button>
            </div>
          )}

          {/* Workflow Filter — SOP 탭에서는 같은 자리에 절차집 필터를 둔다 */}
          <div className="relative">
            {isSop ? (
              <FilterDropdown
                label={selectedBookName}
                allLabel={t("statistics.allProcedureBooks")}
                options={books?.items}
                onSelect={setSelectedBookId}
              />
            ) : (
              <FilterDropdown
                label={selectedWorkflowName}
                allLabel={t("statistics.allWorkflows")}
                options={workflows}
                onSelect={setSelectedWorkflowId}
              />
            )}
          </div>
        </div>

        <TabsContent value="sop" className="mt-0">
          {sopRangeTooLong ? (
            <p className="text-sm text-[hsl(var(--muted-foreground))]">
              {t("statistics.sop.rangeTooLong")}
            </p>
          ) : sopLoading ? (
            <div
              role="status"
              className="flex items-center justify-center gap-2 py-12 text-sm text-[hsl(var(--muted-foreground))]"
            >
              <Loader2 className="h-6 w-6 animate-spin" />
              {t("statistics.sop.loading")}
            </div>
          ) : sopError ? (
            <p className="text-sm text-[hsl(var(--destructive))]">
              {t("statistics.sop.loadFailed")}
            </p>
          ) : (
            sopReport && <SopMetricsPanel report={sopReport} />
          )}
        </TabsContent>

        <TabsContent value="runs" className="mt-0 space-y-6">
          {/* Loading */}
          {isInitialLoading && (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-6 w-6 animate-spin text-[hsl(var(--muted-foreground))]" />
            </div>
          )}

          {/* Error */}
          {summaryError && (
            <p className="text-sm text-[hsl(var(--destructive))]">
              {t("statistics.loadFailed")}
            </p>
          )}

          {!isInitialLoading && !summaryError && (
            <>
              {/* Summary Cards */}
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {cards.map((card) => (
                  <Card key={card.title}>
                    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                      <CardTitle className="text-sm font-medium">
                        {card.title}
                      </CardTitle>
                      {card.icon}
                    </CardHeader>
                    <CardContent>
                      <div className="text-2xl font-bold">
                        {card.format(card.value)}
                      </div>
                      {card.change !== null && (
                        <p
                          className={cn(
                            "mt-1 flex items-center text-xs",
                            card.change >= 0 ? "text-green-600" : "text-red-600",
                          )}
                        >
                          {card.change >= 0 ? (
                            <TrendingUp className="mr-1 h-3 w-3" />
                          ) : (
                            <TrendingDown className="mr-1 h-3 w-3" />
                          )}
                          {card.change >= 0 ? "+" : ""}
                          {card.change}% {t("statistics.changeVsPrev")}
                        </p>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>

              {/* Charts Row 1 */}
              <div className="grid gap-4 lg:grid-cols-2">
                {/* Executions Over Time */}
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base font-semibold">
                      {t("statistics.executionsOverTime")}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {executionsLoading ? (
                      <div className="flex h-64 items-center justify-center">
                        <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" />
                      </div>
                    ) : !executions?.length ? (
                      <div className="flex h-64 items-center justify-center text-sm text-[hsl(var(--muted-foreground))]">
                        {t("statistics.noExecutionData")}
                      </div>
                    ) : (
                      <div className="h-64">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart
                            data={executions}
                            margin={{ top: 4, right: 4, left: -20, bottom: 0 }}
                          >
                            <CartesianGrid
                              strokeDasharray="3 3"
                              stroke="hsl(var(--border))"
                            />
                            <XAxis
                              dataKey="date"
                              tick={{ fontSize: 12, fill: "hsl(var(--muted-foreground))" }}
                              tickLine={false}
                              axisLine={{ stroke: "hsl(var(--border))" }}
                            />
                            <YAxis
                              allowDecimals={false}
                              tick={{ fontSize: 12, fill: "hsl(var(--muted-foreground))" }}
                              tickLine={false}
                              axisLine={{ stroke: "hsl(var(--border))" }}
                            />
                            <Tooltip
                              content={<ChartTooltipContent />}
                              cursor={{ fill: "hsl(var(--accent))", opacity: 0.5 }}
                            />
                            <Legend
                              wrapperStyle={{ fontSize: 12 }}
                              iconType="circle"
                              iconSize={8}
                            />
                            <Bar
                              dataKey="completed"
                              stackId="a"
                              fill="#22c55e"
                              name={t("statistics.legendCompleted")}
                              radius={[0, 0, 0, 0]}
                            />
                            <Bar
                              dataKey="failed"
                              stackId="a"
                              fill="#ef4444"
                              name={t("statistics.legendFailed")}
                              radius={[0, 0, 0, 0]}
                            />
                            <Bar
                              dataKey="cancelled"
                              stackId="a"
                              fill="#94a3b8"
                              name={t("statistics.legendCancelled")}
                              radius={[2, 2, 0, 0]}
                            />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </CardContent>
                </Card>

                {/* Error Distribution */}
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base font-semibold">
                      {t("statistics.errorDistribution")}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {errorsLoading ? (
                      <div className="flex h-64 items-center justify-center">
                        <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" />
                      </div>
                    ) : !errors?.length ? (
                      <div className="flex h-64 items-center justify-center text-sm text-[hsl(var(--muted-foreground))]">
                        No errors recorded
                      </div>
                    ) : (
                      <div className="h-64">
                        <ResponsiveContainer width="100%" height="100%">
                          <PieChart>
                            <Pie
                              data={errors}
                              dataKey="errorCount"
                              nameKey="workflowName"
                              cx="50%"
                              cy="50%"
                              outerRadius={90}
                              innerRadius={50}
                              paddingAngle={2}
                              label={(props) => {
                                const name = String(
                                  (props as unknown as Record<string, unknown>).workflowName ?? "",
                                );
                                const pct = Number(props.percent ?? 0);
                                return `${name} (${(pct * 100).toFixed(0)}%)`;
                              }}
                              labelLine={{ stroke: "hsl(var(--muted-foreground))" }}
                            >
                              {errors.map((_, idx) => (
                                <Cell
                                  key={idx}
                                  fill={PIE_COLORS[idx % PIE_COLORS.length]}
                                />
                              ))}
                            </Pie>
                            <Tooltip
                              formatter={(value) => [
                                `${value} errors`,
                              ]}
                              contentStyle={{
                                backgroundColor: "hsl(var(--card))",
                                border: "1px solid hsl(var(--border))",
                                borderRadius: 6,
                                fontSize: 13,
                              }}
                            />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>

              {/* Top Workflows */}
              {!selectedWorkflowId && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base font-semibold">
                      {t("statistics.topWorkflowsTitle")}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {topLoading ? (
                      <div className="flex h-72 items-center justify-center">
                        <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" />
                      </div>
                    ) : !topWorkflowsChartData.length ? (
                      <div className="flex h-72 items-center justify-center text-sm text-[hsl(var(--muted-foreground))]">
                        {t("statistics.noData")}
                      </div>
                    ) : (
                      <div
                        style={{
                          height: Math.max(
                            200,
                            topWorkflowsChartData.length * 40 + 40,
                          ),
                        }}
                      >
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart
                            data={topWorkflowsChartData}
                            layout="vertical"
                            margin={{ top: 4, right: 40, left: 0, bottom: 0 }}
                          >
                            <CartesianGrid
                              strokeDasharray="3 3"
                              stroke="hsl(var(--border))"
                              horizontal={false}
                            />
                            <XAxis
                              type="number"
                              allowDecimals={false}
                              tick={{ fontSize: 12, fill: "hsl(var(--muted-foreground))" }}
                              tickLine={false}
                              axisLine={{ stroke: "hsl(var(--border))" }}
                            />
                            <YAxis
                              type="category"
                              dataKey="workflowName"
                              width={160}
                              tick={{ fontSize: 12, fill: "hsl(var(--muted-foreground))" }}
                              tickLine={false}
                              axisLine={{ stroke: "hsl(var(--border))" }}
                            />
                            <Tooltip
                              formatter={(value) => [
                                Number(value).toLocaleString(),
                                t("statistics.totalRuns"),
                              ]}
                              contentStyle={{
                                backgroundColor: "hsl(var(--card))",
                                border: "1px solid hsl(var(--border))",
                                borderRadius: 6,
                                fontSize: 13,
                              }}
                              cursor={{ fill: "hsl(var(--accent))", opacity: 0.5 }}
                            />
                            <Bar
                              dataKey="executionCount"
                              fill="#3b82f6"
                              name={t("statistics.totalRuns")}
                              radius={[0, 4, 4, 0]}
                              barSize={24}
                            />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    )}
                  </CardContent>
                </Card>
              )}

              {/* LLM Token Usage */}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base font-semibold">
                    {t("statistics.llmCost")}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {llmUsageLoading ? (
                    <div className="flex h-32 items-center justify-center">
                      <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" />
                    </div>
                  ) : !llmUsage || llmUsage.totalTokens === 0 ? (
                    <div className="flex h-32 items-center justify-center text-sm text-[hsl(var(--muted-foreground))]">
                      {t("statistics.noData")}
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div className="grid gap-4 sm:grid-cols-3">
                        <div className="rounded-md border border-[hsl(var(--border))] p-3">
                          <div className="text-xs text-[hsl(var(--muted-foreground))]">{t("statistics.totalTokens")}</div>
                          <div className="mt-1 text-xl font-semibold tabular-nums">
                            {llmUsage.totalTokens.toLocaleString()}
                          </div>
                          <div className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                            prompt {llmUsage.totalPromptTokens.toLocaleString()} ·
                            completion {llmUsage.totalCompletionTokens.toLocaleString()}
                          </div>
                        </div>
                        <div className="rounded-md border border-[hsl(var(--border))] p-3">
                          <div className="text-xs text-[hsl(var(--muted-foreground))]">{t("statistics.estimatedCost")}</div>
                          <div className="mt-1 text-xl font-semibold tabular-nums">
                            {llmUsage.totalCostUsd === null
                              ? "—"
                              : `$${llmUsage.totalCostUsd.toFixed(4)}`}
                          </div>
                          <div className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                            {t("statistics.costHint")}
                          </div>
                        </div>
                        <div className="rounded-md border border-[hsl(var(--border))] p-3">
                          <div className="text-xs text-[hsl(var(--muted-foreground))]">{t("statistics.topProvider")}</div>
                          <div className="mt-1 text-xl font-semibold">
                            {llmUsage.topProvider ?? "—"}
                          </div>
                        </div>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="border-b border-[hsl(var(--border))]">
                              <th className="py-2.5 pr-4 text-left font-medium text-[hsl(var(--muted-foreground))]">{t("statistics.providerCol")}</th>
                              <th className="py-2.5 pr-4 text-left font-medium text-[hsl(var(--muted-foreground))]">{t("statistics.modelCol")}</th>
                              <th className="py-2.5 pr-4 text-right font-medium text-[hsl(var(--muted-foreground))]">{t("statistics.promptCol")}</th>
                              <th className="py-2.5 pr-4 text-right font-medium text-[hsl(var(--muted-foreground))]">{t("statistics.completionCol")}</th>
                              <th className="py-2.5 pr-4 text-right font-medium text-[hsl(var(--muted-foreground))]">{t("statistics.totalCol")}</th>
                              <th className="py-2.5 text-right font-medium text-[hsl(var(--muted-foreground))]">{t("statistics.costCol")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {llmUsage.byModel.map((row) => (
                              <tr
                                key={`${row.provider}:${row.model}`}
                                className="border-b border-[hsl(var(--border))] last:border-b-0"
                              >
                                <td className="py-2.5 pr-4">
                                  <Badge variant="outline">{row.provider}</Badge>
                                </td>
                                <td className="py-2.5 pr-4 font-mono text-xs">{row.model}</td>
                                <td className="py-2.5 pr-4 text-right tabular-nums">{row.promptTokens.toLocaleString()}</td>
                                <td className="py-2.5 pr-4 text-right tabular-nums">{row.completionTokens.toLocaleString()}</td>
                                <td className="py-2.5 pr-4 text-right tabular-nums font-medium">{row.totalTokens.toLocaleString()}</td>
                                <td className="py-2.5 text-right tabular-nums">
                                  {row.costUsd === null ? "—" : `$${row.costUsd.toFixed(4)}`}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Node Stats Table (only when a specific workflow is selected) */}
              {selectedWorkflowId && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base font-semibold">
                      {t("statistics.nodePerformance")}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {nodeStatsLoading ? (
                      <div className="flex h-32 items-center justify-center">
                        <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" />
                      </div>
                    ) : !nodeStats?.length ? (
                      <div className="flex h-32 items-center justify-center text-sm text-[hsl(var(--muted-foreground))]">
                        {t("statistics.noNodeStats")}
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="border-b border-[hsl(var(--border))]">
                              <th className="py-2.5 pr-4 text-left font-medium text-[hsl(var(--muted-foreground))]">
                                {t("statistics.colNode")}
                              </th>
                              <th className="py-2.5 pr-4 text-left font-medium text-[hsl(var(--muted-foreground))]">
                                {t("statistics.colType")}
                              </th>
                              <th className="py-2.5 pr-4 text-right font-medium text-[hsl(var(--muted-foreground))]">
                                {t("statistics.colExecutions")}
                              </th>
                              <th className="py-2.5 pr-4 text-right font-medium text-[hsl(var(--muted-foreground))]">
                                {t("statistics.colAvgDuration")}
                              </th>
                              <th className="py-2.5 text-right font-medium text-[hsl(var(--muted-foreground))]">
                                {t("statistics.colErrorRate")}
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {nodeStats.map((node) => {
                              const isBottleneck =
                                node.nodeId === bottleneckNodeId;
                              return (
                                <tr
                                  key={node.nodeId}
                                  className={cn(
                                    "border-b border-[hsl(var(--border))] last:border-b-0",
                                    isBottleneck &&
                                      "bg-amber-50 dark:bg-amber-950/30",
                                  )}
                                >
                                  <td className="py-2.5 pr-4 font-medium">
                                    <span className="flex items-center gap-2">
                                      {node.nodeLabel}
                                      {isBottleneck && (
                                        <Badge variant="warning">{t("statistics.bottleneckBadge")}</Badge>
                                      )}
                                    </span>
                                  </td>
                                  <td className="py-2.5 pr-4">
                                    <Badge variant="outline">{node.nodeType}</Badge>
                                  </td>
                                  <td className="py-2.5 pr-4 text-right tabular-nums">
                                    {node.executionCount.toLocaleString()}
                                  </td>
                                  <td
                                    className={cn(
                                      "py-2.5 pr-4 text-right tabular-nums",
                                      isBottleneck &&
                                        "font-semibold text-amber-600 dark:text-amber-400",
                                    )}
                                  >
                                    {formatDuration(node.avgDurationMs)}
                                  </td>
                                  <td
                                    className={cn(
                                      "py-2.5 text-right tabular-nums",
                                      node.errorRate > 10 &&
                                        "font-semibold text-red-600 dark:text-red-400",
                                    )}
                                  >
                                    {node.errorRate.toFixed(1)}%
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </CardContent>
                </Card>
              )}
            </>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
