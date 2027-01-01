"use client";

import { useState, useMemo, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils/cn";
import { formatDate } from "@/lib/utils/date";
import { toast } from "sonner";
import {
  Plus,
  Loader2,
  Inbox,
  Trash2,
  X,
  Play,
  List,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Pencil,
  MoreVertical,
} from "lucide-react";
import Link from "next/link";
import cronstrue from "cronstrue";
import { CronExpressionParser } from "cron-parser";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import { schedulesApi, type RawSchedule } from "@/lib/api/schedules";
import { useSearchParams } from "next/navigation";
import { useClampPageToRange, usePageParam } from "@/lib/hooks/use-page-param";
import { useT, type TFunction, type TranslationKey } from "@/lib/i18n";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { buildEditorHref, buildWorkspaceHref } from "@/lib/workspace/href";
import { RoleGate, useHasRole } from "@/components/auth/role-gate";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TriggerHistoryDialog } from "@/components/triggers/trigger-history-dialog";
import {
  parseCronToVisualOrNull,
  buildCronFromVisual,
  DEFAULT_VISUAL_STATE,
  type Frequency,
  type VisualState,
} from "@/lib/utils/cron-to-visual";

const PAGE_SIZE = 20;

interface Schedule {
  id: string;
  name: string;
  cronExpression: string;
  cronDescription?: string;
  timezone: string;
  isActive: boolean;
  nextRunAt?: string;
  triggerId: string;
  workflowId: string;
  workflowName: string;
  parameterValues?: Record<string, unknown>;
}

interface Workflow {
  id: string;
  name: string;
}

type CronEditorTab = "expression" | "visual";
type ViewMode = "list" | "calendar";

const DAYS_OF_WEEK: { labelKey: TranslationKey; value: number }[] = [
  { labelKey: "schedules.dayShortSun", value: 0 },
  { labelKey: "schedules.dayShortMon", value: 1 },
  { labelKey: "schedules.dayShortTue", value: 2 },
  { labelKey: "schedules.dayShortWed", value: 3 },
  { labelKey: "schedules.dayShortThu", value: 4 },
  { labelKey: "schedules.dayShortFri", value: 5 },
  { labelKey: "schedules.dayShortSat", value: 6 },
];

function getCronDescription(expression: string): string | null {
  try {
    return cronstrue.toString(expression);
  } catch {
    return null;
  }
}

function getNextRuns(
  expression: string,
  timezone: string,
  count: number,
): Date[] {
  try {
    const interval = CronExpressionParser.parse(expression, { tz: timezone });
    const runs: Date[] = [];
    for (let i = 0; i < count; i++) {
      runs.push(interval.next().toDate());
    }
    return runs;
  } catch {
    return [];
  }
}

function getRunDaysInMonth(
  expression: string,
  timezone: string,
  year: number,
  month: number,
): Set<number> {
  const days = new Set<number>();
  try {
    const startOfMonth = new Date(year, month, 1);
    const endOfMonth = new Date(year, month + 1, 0, 23, 59, 59);
    const interval = CronExpressionParser.parse(expression, {
      tz: timezone,
      currentDate: startOfMonth,
    });
    let next = interval.next().toDate();
    while (next <= endOfMonth) {
      days.add(next.getDate());
      try {
        next = interval.next().toDate();
      } catch {
        break;
      }
    }
  } catch {
    // invalid cron
  }
  return days;
}

function NextRunsPreview({
  expression,
  timezone,
  t,
}: {
  expression: string;
  timezone: string;
  t: TFunction;
}) {
  const runs = useMemo(
    () => getNextRuns(expression, timezone, 5),
    [expression, timezone],
  );

  if (!expression.trim() || runs.length === 0) return null;

  return (
    <div className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--muted))] p-3">
      <p className="mb-2 text-xs font-medium text-[hsl(var(--muted-foreground))]">
        {t("schedules.nextFiveRuns")}
      </p>
      <ul className="space-y-1">
        {runs.map((run, i) => (
          <li
            key={i}
            className="text-xs text-[hsl(var(--foreground))]"
          >
            {formatDate(run, "datetime")}
          </li>
        ))}
      </ul>
    </div>
  );
}

function VisualCronEditor({
  state,
  onChange,
  cronCannotRepresent,
  cronExpression,
  t,
}: {
  state: VisualState;
  onChange: (next: VisualState) => void;
  cronCannotRepresent: boolean;
  cronExpression: string;
  t: TFunction;
}) {
  const { frequency, minute, hour, selectedDays, dayOfMonth } = state;
  const update = (patch: Partial<VisualState>) => onChange({ ...state, ...patch });

  const handleDayToggle = (day: number) => {
    const next = selectedDays.includes(day)
      ? selectedDays.filter((d) => d !== day)
      : [...selectedDays, day].sort((a, b) => a - b);
    update({ selectedDays: next });
  };

  return (
    <div className="space-y-4">
      {cronCannotRepresent && (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900"
        >
          {t("schedules.expressionNotRepresentable")}
        </div>
      )}
      <div>
        <Label htmlFor="visual-frequency">{t("schedules.frequency")}</Label>
        <select
          id="visual-frequency"
          className="flex h-10 w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm"
          value={frequency}
          onChange={(e) => update({ frequency: e.target.value as Frequency })}
        >
          <option value="every-minute">{t("schedules.frequencyEveryMinute")}</option>
          <option value="hourly">{t("schedules.frequencyHourly")}</option>
          <option value="daily">{t("schedules.frequencyDaily")}</option>
          <option value="weekly">{t("schedules.frequencyWeekly")}</option>
          <option value="monthly">{t("schedules.frequencyMonthly")}</option>
        </select>
      </div>

      {frequency === "hourly" && (
        <div>
          <Label htmlFor="visual-at-minute">{t("schedules.atMinute")}</Label>
          <select
            id="visual-at-minute"
            className="flex h-10 w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm"
            value={minute}
            onChange={(e) => update({ minute: Number(e.target.value) })}
          >
            {Array.from({ length: 60 }, (_, i) => (
              <option key={i} value={i}>
                :{String(i).padStart(2, "0")}
              </option>
            ))}
          </select>
        </div>
      )}

      {(frequency === "daily" ||
        frequency === "weekly" ||
        frequency === "monthly") && (
        <div className="flex gap-3">
          <div className="flex-1">
            <Label htmlFor="visual-hour">{t("schedules.hour")}</Label>
            <select
              id="visual-hour"
              className="flex h-10 w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm"
              value={hour}
              onChange={(e) => update({ hour: Number(e.target.value) })}
            >
              {Array.from({ length: 24 }, (_, i) => (
                <option key={i} value={i}>
                  {String(i).padStart(2, "0")}
                </option>
              ))}
            </select>
          </div>
          <div className="flex-1">
            <Label htmlFor="visual-minute">{t("schedules.minute")}</Label>
            <select
              id="visual-minute"
              className="flex h-10 w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm"
              value={minute}
              onChange={(e) => update({ minute: Number(e.target.value) })}
            >
              {Array.from({ length: 60 }, (_, i) => (
                <option key={i} value={i}>
                  {String(i).padStart(2, "0")}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {frequency === "weekly" && (
        <div>
          <Label>{t("schedules.daysOfWeek")}</Label>
          <div className="mt-1 flex flex-wrap gap-2">
            {DAYS_OF_WEEK.map((day) => (
              <button
                key={day.value}
                type="button"
                className={cn(
                  "rounded-md border px-3 py-1.5 text-xs font-medium transition-colors",
                  selectedDays.includes(day.value)
                    ? "border-[hsl(var(--primary))] bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                    : "border-[hsl(var(--border))] bg-transparent text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]",
                )}
                onClick={() => handleDayToggle(day.value)}
              >
                {t(day.labelKey)}
              </button>
            ))}
          </div>
        </div>
      )}

      {frequency === "monthly" && (
        <div>
          <Label htmlFor="visual-day-of-month">{t("schedules.dayOfMonth")}</Label>
          <select
            id="visual-day-of-month"
            className="flex h-10 w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm"
            value={dayOfMonth}
            onChange={(e) => update({ dayOfMonth: Number(e.target.value) })}
          >
            {Array.from({ length: 31 }, (_, i) => (
              <option key={i + 1} value={i + 1}>
                {i + 1}
              </option>
            ))}
          </select>
        </div>
      )}

      {cronExpression && (() => {
        const description = getCronDescription(cronExpression);
        return (
          <div className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--muted))] p-3">
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              {t("schedules.generatedExpression")}
            </p>
            <code className="text-sm font-mono text-[hsl(var(--foreground))]">
              {cronExpression}
            </code>
            {description && (
              <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                {description}
              </p>
            )}
          </div>
        );
      })()}
    </div>
  );
}

function CalendarView({
  schedules,
  t,
}: {
  schedules: Schedule[];
  t: TFunction;
}) {
  const [viewDate, setViewDate] = useState(() => new Date());
  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();

  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const today = new Date();
  const isCurrentMonth =
    today.getFullYear() === year && today.getMonth() === month;

  const scheduleDays = useMemo(() => {
    const map = new Map<number, string[]>();
    for (const schedule of schedules) {
      if (!schedule.isActive) continue;
      const days = getRunDaysInMonth(
        schedule.cronExpression,
        schedule.timezone,
        year,
        month,
      );
      for (const day of days) {
        const existing = map.get(day) ?? [];
        existing.push(schedule.name);
        map.set(day, existing);
      }
    }
    return map;
  }, [schedules, year, month]);

  const prevMonth = () => setViewDate(new Date(year, month - 1, 1));
  const nextMonth = () => setViewDate(new Date(year, month + 1, 1));

  const monthName = formatDate(viewDate, "month-year");

  const cells: (number | null)[] = [];
  for (let i = 0; i < firstDay; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);

  return (
    <div className="rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-4">
      <div className="mb-4 flex items-center justify-between">
        <Button
          variant="ghost"
          size="icon"
          onClick={prevMonth}
          aria-label={t("common.aria.previousMonth")}
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </Button>
        <span className="text-sm font-semibold">{monthName}</span>
        <Button
          variant="ghost"
          size="icon"
          onClick={nextMonth}
          aria-label={t("common.aria.nextMonth")}
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      <div className="grid grid-cols-7 gap-px text-center text-xs">
        {(["schedules.dayShortSun", "schedules.dayShortMon", "schedules.dayShortTue", "schedules.dayShortWed", "schedules.dayShortThu", "schedules.dayShortFri", "schedules.dayShortSat"] satisfies TranslationKey[]).map((key) => (
          <div
            key={key}
            className="py-2 font-medium text-[hsl(var(--muted-foreground))]"
          >
            {t(key)}
          </div>
        ))}
        {cells.map((day, idx) => {
          const names = day ? scheduleDays.get(day) : undefined;
          const isToday = isCurrentMonth && day === today.getDate();

          return (
            <div
              key={idx}
              className={cn(
                "relative flex min-h-[3rem] flex-col items-center justify-start rounded-md py-1",
                day
                  ? "text-[hsl(var(--foreground))]"
                  : "text-transparent",
                isToday && "bg-[hsl(var(--accent))]",
              )}
              title={names ? names.join(", ") : undefined}
            >
              <span
                className={cn(
                  "text-xs",
                  isToday && "font-bold",
                )}
              >
                {day ?? ""}
              </span>
              {names && names.length > 0 && (
                <div className="mt-1 flex flex-wrap justify-center gap-0.5">
                  {names.slice(0, 3).map((_, dotIdx) => (
                    <span
                      key={dotIdx}
                      className="h-1.5 w-1.5 rounded-full bg-[hsl(var(--primary))]"
                    />
                  ))}
                  {names.length > 3 && (
                    <span className="text-[8px] leading-none text-[hsl(var(--muted-foreground))]">
                      +{names.length - 3}
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 행의 지금 실행 버튼. 서버가 편집자 이상에게만 허용하므로 뷰어에게는 비활성으로 보이고 이유를 툴팁으로 안내한다
 * (NERV Task CLE-T-4FAN40).
 */
function RunNowButton({
  pending,
  onRun,
}: {
  pending: boolean;
  onRun: () => void;
}) {
  const t = useT();
  const canRun = useHasRole("editor");
  const button = (
    <Button
      variant="outline"
      size="sm"
      disabled={!canRun || pending}
      onClick={onRun}
    >
      <Play className="mr-1 h-3 w-3" />
      {t("schedules.runNow")}
    </Button>
  );
  if (canRun) return button;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          {/* 비활성 버튼은 마우스 · 포커스 이벤트를 내지 않아 감싼 요소가 툴팁을 연다. */}
          <span className="inline-flex" tabIndex={0}>
            {button}
          </span>
        </TooltipTrigger>
        <TooltipContent>{t("schedules.runNowEditorOnly")}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export default function SchedulesPage() {
  const t = useT();
  const slug = useWorkspaceSlug();
  const queryClient = useQueryClient();
  const [showDialog, setShowDialog] = useState(false);
  const [editTarget, setEditTarget] = useState<Schedule | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [historyTarget, setHistoryTarget] = useState<{
    triggerId: string;
    triggerName: string;
    workflowId: string;
  } | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [cronTab, setCronTab] = useState<CronEditorTab>("expression");

  const [formName, setFormName] = useState("");
  const [formWorkflowId, setFormWorkflowId] = useState("");
  const [formCron, setFormCron] = useState("");
  // visual state 를 부모로 lift — expression ↔ visual 왕복에서 손실되지
  // 않게. 단일 진실 원천은 formCron, visual state 는 컨트롤 노출용 mirror.
  const [formVisualState, setFormVisualState] =
    useState<VisualState>(DEFAULT_VISUAL_STATE);
  const [formTimezone, setFormTimezone] = useState(
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const [formParameterValuesJson, setFormParameterValuesJson] = useState("{}");
  const [parameterValuesError, setParameterValuesError] = useState<string | null>(
    null,
  );

  const { page, setPage } = usePageParam();
  // [Spec §2.1] 트리거 목록의 "스케줄 관리에서 편집"(→ `/schedules?triggerId=…`)
  // 딥링크로 진입하면 목록을 서버측에서 그 트리거의 스케줄로 필터(cross-page)하고,
  // 해당 행을 강조·1회 스크롤한다. `전체 스케줄 보기` 로 필터를 해제한다.
  const searchParams = useSearchParams();
  const focusTriggerId = searchParams.get("triggerId");
  const scrolledFocusRef = useRef(false);
  // Raw row shape from /schedules lives in lib/api/schedules (RawSchedule).
  function mapSchedule(s: RawSchedule): Schedule {
    return {
      id: s.id,
      name: s.trigger?.name ?? s.name ?? "",
      cronExpression: s.cronExpression,
      timezone: s.timezone,
      isActive: s.isActive,
      nextRunAt: s.nextRunAt,
      triggerId: s.trigger?.id ?? "",
      workflowId: s.trigger?.workflowId ?? "",
      workflowName: s.trigger?.workflow?.name ?? "",
      parameterValues: s.parameterValues ?? {},
    };
  }

  // List view: paginated. 딥링크 진입 시 triggerId 로 서버 필터(빈 값이면 미전송).
  const schedulesQuery = useQuery<{ items: Schedule[]; totalPages: number }>({
    queryKey: ["schedules", "list", page, focusTriggerId],
    queryFn: async () => {
      const { items: raw, totalPages } = await schedulesApi.list({
        page,
        limit: PAGE_SIZE,
        ...(focusTriggerId ? { triggerId: focusTriggerId } : {}),
      });
      return { items: raw.map(mapSchedule), totalPages };
    },
    enabled: viewMode === "list",
    placeholderData: (prev) => prev,
  });

  // Calendar view: needs every schedule to render run-day dots, so fetch with
  // a large limit on the same endpoint. A dedicated unpaginated endpoint
  // would be cleaner, but limit=200 covers realistic workspace sizes today.
  const calendarSchedulesQuery = useQuery<Schedule[]>({
    queryKey: ["schedules", "calendar"],
    queryFn: async () => {
      const { items } = await schedulesApi.list({ page: 1, limit: 200 });
      return items.map(mapSchedule);
    },
    enabled: viewMode === "calendar",
  });

  const schedules: Schedule[] =
    viewMode === "calendar"
      ? (calendarSchedulesQuery.data ?? [])
      : (schedulesQuery.data?.items ?? []);
  const totalPages: number = schedulesQuery.data?.totalPages ?? 1;
  useClampPageToRange({ page, setPage }, schedulesQuery, totalPages);
  const isLoading =
    viewMode === "calendar"
      ? calendarSchedulesQuery.isLoading
      : schedulesQuery.isLoading;
  const isError =
    viewMode === "calendar"
      ? calendarSchedulesQuery.isError
      : schedulesQuery.isError;

  const { data: workflows = [] } = useQuery<Workflow[]>({
    queryKey: ["workflows-list"],
    queryFn: async () => {
      // /workflows: cross-domain — workflows 트랙에서 이전 예정
      const res = await apiClient.get("/workflows");
      return res.data.data ?? res.data;
    },
  });

  const createMutation = useMutation({
    mutationFn: async (parameterValues: Record<string, unknown>) => {
      await schedulesApi.create({
        name: formName,
        workflowId: formWorkflowId,
        cronExpression: formCron,
        timezone: formTimezone,
        parameterValues,
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules"] });
      toast.success(t("schedules.created"));
      resetForm();
    },
    onError: () => {
      toast.error(t("schedules.createFailed"));
    },
  });

  const updateMutation = useMutation({
    mutationFn: async ({
      id,
      data,
    }: {
      id: string;
      data: {
        name: string;
        cronExpression: string;
        timezone: string;
        parameterValues: Record<string, unknown>;
      };
    }) => {
      await schedulesApi.update(id, data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules"] });
      toast.success(t("schedules.updated"));
      resetForm();
    },
    onError: () => {
      toast.error(t("schedules.updateFailed"));
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) => {
      await schedulesApi.update(id, { isActive });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules"] });
      toast.success(t("schedules.updated"));
    },
    onError: () => {
      toast.error(t("schedules.updateFailed"));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await schedulesApi.delete(id);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["schedules"] });
      toast.success(t("schedules.deleted"));
      setDeleteTarget(null);
      if (
        viewMode === "list" &&
        schedules.length === 1 &&
        page > 1
      ) {
        setPage(page - 1);
      }
    },
    onError: () => {
      toast.error(t("schedules.deleteFailed"));
    },
  });

  const runNowMutation = useMutation({
    mutationFn: async (id: string) => {
      await schedulesApi.runNow(id);
    },
    onSuccess: () => {
      toast.success(t("schedules.executed"));
    },
    onError: () => {
      toast.error(t("schedules.executeFailed"));
    },
  });

  function resetForm() {
    setFormName("");
    setFormWorkflowId("");
    setFormCron("");
    setFormVisualState(DEFAULT_VISUAL_STATE);
    setFormTimezone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    setFormParameterValuesJson("{}");
    setParameterValuesError(null);
    setCronTab("expression");
    setEditTarget(null);
    setShowDialog(false);
  }

  function openEdit(schedule: Schedule) {
    setFormName(schedule.name);
    setFormWorkflowId(schedule.workflowId);
    setFormCron(schedule.cronExpression);
    setFormVisualState(
      parseCronToVisualOrNull(schedule.cronExpression) ?? DEFAULT_VISUAL_STATE,
    );
    setFormTimezone(schedule.timezone);
    setFormParameterValuesJson(
      JSON.stringify(schedule.parameterValues ?? {}, null, 2),
    );
    setParameterValuesError(null);
    setCronTab("expression");
    setEditTarget(schedule);
    setShowDialog(true);
  }

  function handleCronInputChange(cron: string) {
    setFormCron(cron);
    const parsed = parseCronToVisualOrNull(cron);
    if (parsed) setFormVisualState(parsed);
  }

  function handleVisualStateChange(next: VisualState) {
    setFormVisualState(next);
    setFormCron(buildCronFromVisual(next));
  }

  function handleSetCronTab(tab: CronEditorTab) {
    setCronTab(tab);
    if (tab === "visual") {
      // 빈 cron 으로 시각 탭 진입 시 디폴트 state cron 을 즉시 채워서
      // 사용자가 추가 컨트롤 입력 없이도 저장 가능하게 한다.
      setFormCron((prev) =>
        prev.trim() ? prev : buildCronFromVisual(formVisualState),
      );
    }
  }

  function handleSubmit() {
    if (!formName.trim() || !formWorkflowId || !formCron.trim()) {
      toast.error(t("schedules.fillRequired"));
      return;
    }
    let parameterValues: Record<string, unknown>;
    try {
      const trimmed = formParameterValuesJson.trim();
      const parsed: unknown = trimmed.length === 0 ? {} : JSON.parse(trimmed);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error(t("schedules.paramsMustBeObject"));
      }
      parameterValues = parsed as Record<string, unknown>;
      setParameterValuesError(null);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : t("schedules.invalidJson");
      setParameterValuesError(message);
      toast.error(message);
      return;
    }
    if (editTarget) {
      updateMutation.mutate({
        id: editTarget.id,
        data: {
          name: formName,
          cronExpression: formCron,
          timezone: formTimezone,
          parameterValues,
        },
      });
    } else {
      createMutation.mutate(parameterValues);
    }
  }

  const formCronDescription = useMemo(
    () => getCronDescription(formCron),
    [formCron],
  );
  // 표현 불가 cron 일 때만 시각 탭에 안내 메시지를 노출. parseCronToVisualOrNull
  // 결과를 렌더당 1회로 제한해 불필요한 재계산을 막는다.
  const cronCannotRepresent = useMemo(() => {
    if (!formCron.trim()) return false;
    return parseCronToVisualOrNull(formCron) === null;
  }, [formCron]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-bold">{t("schedules.title")}</h1>
        <div className="flex items-center gap-2">
          {/* List / Calendar toggle */}
          <div className="flex rounded-md border border-[hsl(var(--border))]">
            <Button
              variant={viewMode === "list" ? "default" : "ghost"}
              size="sm"
              className="rounded-r-none"
              onClick={() => setViewMode("list")}
            >
              <List className="mr-1 h-4 w-4" />
              {t("schedules.listView")}
            </Button>
            <Button
              variant={viewMode === "calendar" ? "default" : "ghost"}
              size="sm"
              className="rounded-l-none"
              onClick={() => setViewMode("calendar")}
            >
              <Calendar className="mr-1 h-4 w-4" />
              {t("schedules.calendarView")}
            </Button>
          </div>
          <RoleGate minRole="editor">
            <Button onClick={() => setShowDialog(true)}>
              <Plus className="mr-2 h-4 w-4" />
              {t("schedules.addSchedule")}
            </Button>
          </RoleGate>
        </div>
      </div>

      {/* Create Dialog */}
      {showDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="w-full max-w-md rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 shadow-lg max-h-[90vh] overflow-y-auto">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-semibold">{editTarget ? t("schedules.editSchedule") : t("schedules.addSchedule")}</h2>
              <Button variant="ghost" size="icon" onClick={resetForm}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="space-y-4">
              <div>
                <Label htmlFor="schedule-name">{t("schedules.name")}</Label>
                <Input
                  id="schedule-name"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder={t("schedules.schedulePlaceholder")}
                />
              </div>
              <div>
                <Label htmlFor="schedule-workflow">{t("schedules.workflow")}</Label>
                <select
                  id="schedule-workflow"
                  className="flex h-10 w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm disabled:opacity-50"
                  value={formWorkflowId}
                  onChange={(e) => setFormWorkflowId(e.target.value)}
                  disabled={!!editTarget}
                >
                  <option value="">{t("schedules.selectWorkflow")}</option>
                  {workflows.map((wf) => (
                    <option key={wf.id} value={wf.id}>
                      {wf.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Cron Expression Tabs */}
              <div>
                <div className="mb-2 flex rounded-md border border-[hsl(var(--border))]">
                  <button
                    type="button"
                    className={cn(
                      "flex-1 rounded-l-md px-3 py-1.5 text-sm font-medium transition-colors",
                      cronTab === "expression"
                        ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                        : "bg-transparent text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]",
                    )}
                    onClick={() => handleSetCronTab("expression")}
                  >
                    {t("schedules.expressionTab")}
                  </button>
                  <button
                    type="button"
                    className={cn(
                      "flex-1 rounded-r-md px-3 py-1.5 text-sm font-medium transition-colors",
                      cronTab === "visual"
                        ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]"
                        : "bg-transparent text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]",
                    )}
                    onClick={() => handleSetCronTab("visual")}
                  >
                    {t("schedules.visualTab")}
                  </button>
                </div>

                {cronTab === "expression" ? (
                  <div className="space-y-2">
                    <Label htmlFor="schedule-cron">{t("schedules.cronExpression")}</Label>
                    <Input
                      id="schedule-cron"
                      value={formCron}
                      onChange={(e) => handleCronInputChange(e.target.value)}
                      placeholder="0 * * * *"
                    />
                    {formCronDescription && (
                      <p className="text-xs text-[hsl(var(--muted-foreground))]">
                        {formCronDescription}
                      </p>
                    )}
                  </div>
                ) : (
                  <VisualCronEditor
                    state={formVisualState}
                    onChange={handleVisualStateChange}
                    cronCannotRepresent={cronCannotRepresent}
                    cronExpression={formCron}
                    t={t}
                  />
                )}
              </div>

              {/* Next 5 runs preview */}
              {formCron.trim() && (
                <NextRunsPreview
                  expression={formCron}
                  timezone={formTimezone}
                  t={t}
                />
              )}

              <div>
                <Label htmlFor="schedule-tz">{t("schedules.timezone")}</Label>
                <Input
                  id="schedule-tz"
                  value={formTimezone}
                  onChange={(e) => setFormTimezone(e.target.value)}
                  placeholder={t("schedules.timezonePlaceholder")}
                />
              </div>
              <div>
                <Label htmlFor="schedule-params">
                  {t("schedules.paramsLabel")}
                </Label>
                <textarea
                  id="schedule-params"
                  value={formParameterValuesJson}
                  onChange={(e) => {
                    setFormParameterValuesJson(e.target.value);
                    setParameterValuesError(null);
                  }}
                  rows={5}
                  className="w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                  placeholder={`{\n  "region": "kr",\n  "runAt": "{{ $now }}"\n}`}
                />
                <p className="mt-1 text-[11px] text-[hsl(var(--muted-foreground))]">
                  {t("schedules.paramsHelp")}
                </p>
                {parameterValuesError && (
                  <p className="mt-1 text-[11px] text-red-500">
                    {parameterValuesError}
                  </p>
                )}
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={resetForm}>
                  {t("common.cancel")}
                </Button>
                <Button
                  onClick={handleSubmit}
                  disabled={createMutation.isPending || updateMutation.isPending}
                >
                  {(createMutation.isPending || updateMutation.isPending) ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : null}
                  {editTarget ? t("common.save") : t("common.create")}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="w-full max-w-sm rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 shadow-lg">
            <h2 className="mb-2 text-lg font-semibold">{t("schedules.deleteTitle")}</h2>
            <p className="mb-4 text-sm text-[hsl(var(--muted-foreground))]">
              {t("schedules.deleteMessage")}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setDeleteTarget(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="destructive"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(deleteTarget)}
              >
                {deleteMutation.isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : null}
                {t("common.delete")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {focusTriggerId && viewMode === "list" && (
        <div className="flex items-center justify-between gap-3 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--muted))] px-4 py-2 text-sm">
          <span className="text-[hsl(var(--muted-foreground))]">
            {t("schedules.deepLink.filteredNotice")}
          </span>
          <Link
            href={buildWorkspaceHref(slug, "/schedules")}
            className="shrink-0 font-medium text-[hsl(var(--primary))] hover:underline"
            data-testid="schedules-clear-trigger-filter"
          >
            {t("schedules.deepLink.showAll")}
          </Link>
        </div>
      )}

      {isLoading && (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-[hsl(var(--muted-foreground))]" />
        </div>
      )}

      {isError && (
        <p className="text-sm text-[hsl(var(--destructive))]">
          {t("schedules.loadFailed")}
        </p>
      )}

      {!isLoading && !isError && schedules.length === 0 && (
        <EmptyState
          icon={Inbox}
          title={t("schedules.noneFound")}
          action={
            <RoleGate minRole="editor">
              <Button onClick={() => setShowDialog(true)}>
                <Plus className="mr-2 h-4 w-4" />
                {t("schedules.addSchedule")}
              </Button>
            </RoleGate>
          }
        />
      )}

      {!isLoading && !isError && schedules.length > 0 && viewMode === "list" && (
        <>
          <div className="overflow-x-auto rounded-lg border border-[hsl(var(--border))]">
            <table className="w-full text-sm">
            <thead className="bg-[hsl(var(--muted))]">
              <tr>
                <th className="px-4 py-3 text-left font-medium">{t("schedules.columnStatus")}</th>
                <th className="px-4 py-3 text-left font-medium">{t("schedules.columnName")}</th>
                <th className="px-4 py-3 text-left font-medium">{t("schedules.columnCron")}</th>
                <th className="px-4 py-3 text-left font-medium">{t("schedules.columnNextRun")}</th>
                <th className="px-4 py-3 text-left font-medium">{t("schedules.columnWorkflow")}</th>
                <th className="px-4 py-3 text-left font-medium">{t("schedules.columnActions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[hsl(var(--border))]">
              {schedules.map((schedule) => {
                const description = getCronDescription(
                  schedule.cronExpression,
                );
                const isFocused =
                  !!focusTriggerId && schedule.triggerId === focusTriggerId;
                return (
                  <tr
                    key={schedule.id}
                    data-testid={
                      isFocused ? "schedule-focused-row" : undefined
                    }
                    ref={
                      isFocused
                        ? (el) => {
                            if (el && !scrolledFocusRef.current) {
                              scrolledFocusRef.current = true;
                              el.scrollIntoView?.({ block: "center" });
                            }
                          }
                        : undefined
                    }
                    className={cn(
                      isFocused && "bg-[hsl(var(--accent))]",
                    )}
                  >
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          "inline-block h-2.5 w-2.5 rounded-full",
                          schedule.isActive ? "bg-green-500" : "bg-gray-400",
                        )}
                      />
                    </td>
                    <td className="px-4 py-3 font-medium">{schedule.name}</td>
                    <td className="px-4 py-3">
                      <div>
                        <code className="rounded bg-[hsl(var(--muted))] px-1.5 py-0.5 text-xs">
                          {schedule.cronExpression}
                        </code>
                        {description && (
                          <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
                            {description}
                          </p>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-[hsl(var(--muted-foreground))]">
                      {schedule.nextRunAt
                        ? formatDate(schedule.nextRunAt, "datetime")
                        : "-"}
                    </td>
                    <td className="px-4 py-3">
                      {schedule.workflowId ? (
                        <Link
                          href={buildEditorHref(slug, schedule.workflowId)}
                          className="text-[hsl(var(--primary))] hover:underline"
                        >
                          {schedule.workflowName}
                        </Link>
                      ) : (
                        schedule.workflowName
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <RunNowButton
                          pending={runNowMutation.isPending}
                          onRun={() => runNowMutation.mutate(schedule.id)}
                        />
                        <RoleGate minRole="editor">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={toggleMutation.isPending}
                            onClick={() =>
                              toggleMutation.mutate({
                                id: schedule.id,
                                isActive: !schedule.isActive,
                              })
                            }
                          >
                            {schedule.isActive ? t("schedules.toggleDeactivate") : t("schedules.toggleActivate")}
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            onClick={() => openEdit(schedule)}
                            aria-label={t("schedules.editTooltip")}
                          >
                            <Pencil className="h-4 w-4" aria-hidden="true" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-[hsl(var(--destructive))]"
                            onClick={() => setDeleteTarget(schedule.id)}
                            aria-label={t("schedules.deleteTooltip")}
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        </RoleGate>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              aria-label={t("schedules.menuLabel")}
                            >
                              <MoreVertical
                                className="h-4 w-4"
                                aria-hidden="true"
                              />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              disabled={!schedule.triggerId}
                              onSelect={() =>
                                setHistoryTarget({
                                  triggerId: schedule.triggerId,
                                  triggerName: schedule.name,
                                  workflowId: schedule.workflowId,
                                })
                              }
                            >
                              {t("schedules.viewHistory")}
                            </DropdownMenuItem>
                            {schedule.triggerId ? (
                              <DropdownMenuItem asChild>
                                <Link
                                  href={buildWorkspaceHref(
                                    slug,
                                    `/triggers?triggerId=${schedule.triggerId}`,
                                  )}
                                >
                                  {t("schedules.viewInTrigger")}
                                </Link>
                              </DropdownMenuItem>
                            ) : (
                              <DropdownMenuItem disabled>
                                {t("schedules.viewInTrigger")}
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
          <Pagination
            page={page}
            totalPages={totalPages}
            onPageChange={setPage}
          />
        </>
      )}

      {!isLoading &&
        !isError &&
        schedules.length > 0 &&
        viewMode === "calendar" && (
          <CalendarView schedules={schedules} t={t} />
        )}

      <TriggerHistoryDialog
        triggerId={historyTarget?.triggerId ?? null}
        triggerName={historyTarget?.triggerName}
        workflowId={historyTarget?.workflowId}
        open={historyTarget !== null}
        onClose={() => setHistoryTarget(null)}
      />
    </div>
  );
}
