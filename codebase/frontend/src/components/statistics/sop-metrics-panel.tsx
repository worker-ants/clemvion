"use client";

import { useId, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle, HelpCircle, Inbox } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import {
  errorClassLabel,
  handoffReasonLabel,
} from "@/components/editor/run-results/sop-trace/sop-trace-labels";
import { executionsApi } from "@/lib/api/executions";
import type {
  SopMetricsReport,
  SopToolCallFailure,
  SopViolationKind,
  SopViolationSummary,
} from "@/lib/api/statistics";
import { useT, type TFunction, type TranslationKey } from "@/lib/i18n";
import { cn } from "@/lib/utils/cn";
import { formatDate } from "@/lib/utils/date";
import { formatDuration } from "@/lib/utils/execution-status";
import { buildExecutionHref } from "@/lib/workspace/href";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";

/**
 * 통계 화면 SOP 탭의 본문. 근거: NERV `CLE-OBS-STATS` 「SOP 탭」, REQ-STATS-022 ~ 027.
 *
 * API 가 준 비율과 평균을 다시 계산하지 않고 표시만 한다. 값이 `null` 이면 0 이 아니라 「값 없음」으로 보인다.
 */

const VIOLATION_KIND_KEYS: Record<SopViolationKind, TranslationKey> = {
  unconfirmed_state_change:
    "statistics.sop.violations.kind.unconfirmed_state_change",
  unchecked_owner_call: "statistics.sop.violations.kind.unchecked_owner_call",
  unverified_principal: "statistics.sop.violations.kind.unverified_principal",
};
const VIOLATION_KINDS = Object.keys(VIOLATION_KIND_KEYS) as SopViolationKind[];

/** 지운 필드로 뺀 수의 이름과 단위. 단위는 지표마다 다르다. */
const DROPPED_LABELS: Record<
  keyof SopMetricsReport["droppedFieldExclusions"],
  { name: TranslationKey; unit: TranslationKey }
> = {
  procedureCompliance: {
    name: "statistics.sop.cards.unconfirmed",
    unit: "statistics.sop.basis.unitCalls",
  },
  autoCompletion: {
    name: "statistics.sop.cards.autoCompletion",
    unit: "statistics.sop.basis.unitConversations",
  },
  handoffByReason: {
    name: "statistics.sop.handoff.title",
    unit: "statistics.sop.basis.unitConversations",
  },
  outOfScope: {
    name: "statistics.sop.cards.outOfScope",
    unit: "statistics.sop.basis.unitTurns",
  },
  toolCallFailure: {
    name: "statistics.sop.basis.toolFailureRate",
    unit: "statistics.sop.basis.unitCalls",
  },
  toolCallLatency: {
    name: "statistics.sop.basis.toolLatency",
    unit: "statistics.sop.basis.unitCalls",
  },
  aiComposedArgs: {
    name: "statistics.sop.cards.aiComposed",
    unit: "statistics.sop.basis.unitCalls",
  },
};

const MUTED = "text-[hsl(var(--muted-foreground))]";
const TH = cn("py-2.5 pr-4 font-medium", MUTED);

const formatRate = (t: TFunction, rate: number | null) =>
  rate === null ? t("statistics.sop.noValue") : `${(rate * 100).toFixed(1)}%`;

const formatUsd = (t: TFunction, usd: number | null) =>
  usd === null ? t("statistics.sop.noValue") : `$${usd.toFixed(4)}`;

const total = (summary: SopViolationSummary) =>
  VIOLATION_KINDS.reduce((sum, kind) => sum + summary.counts[kind], 0);

export function SopMetricsPanel({ report }: { report: SopMetricsReport }) {
  const t = useT();
  if (report.counts.conversations === 0) {
    return (
      <div className="space-y-4">
        <EmptyState
          icon={Inbox}
          title={t("statistics.sop.empty")}
          description={t("statistics.sop.emptyDescription")}
        />
        <Basis report={report} />
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <Violations report={report} />
      <SummaryCards report={report} />
      <HandoffReasons report={report} />
      <ToolCalls report={report} />
      {report.violations.items.length > 0 && (
        <ViolationList violations={report.violations} />
      )}
      <Basis report={report} />
    </div>
  );
}

function Section({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Card role="region" aria-labelledby={id} className={className}>
      <CardHeader>
        <CardTitle id={id} className="text-base font-semibold">
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">{children}</CardContent>
    </Card>
  );
}

function Violations({ report }: { report: SopMetricsReport }) {
  const t = useT();
  const violated = total(report.violations);
  const undecided = total(report.undecidedViolations);
  return (
    <Section
      title={t("statistics.sop.violations.title")}
      className={cn(
        violated > 0 && "border-[hsl(var(--destructive))]",
        violated === 0 && undecided > 0 && "border-amber-500",
      )}
    >
      <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
        <div>
          <div className={cn("text-xs", MUTED)}>
            {t("statistics.sop.violations.totalLabel")}
          </div>
          <div
            data-testid="sop-violation-total"
            className={cn(
              "text-3xl font-bold tabular-nums",
              violated > 0 && "text-[hsl(var(--destructive))]",
            )}
          >
            {violated.toLocaleString()}
          </div>
        </div>
        {undecided > 0 && (
          <div>
            <div className={cn("text-xs", MUTED)}>
              {t("statistics.sop.violations.undecidedLabel")}
            </div>
            <div
              data-testid="sop-undecided-total"
              className="text-3xl font-bold tabular-nums text-amber-600 dark:text-amber-500"
            >
              {undecided.toLocaleString()}
            </div>
          </div>
        )}
        {violated === 0 && undecided === 0 && (
          <p className="flex items-center gap-1.5 pb-1 text-sm">
            <CheckCircle
              className="h-4 w-4 text-green-500"
              aria-hidden="true"
            />
            {t("statistics.sop.violations.none")}
          </p>
        )}
      </div>
      {violated > 0 && (
        <p
          role="alert"
          className="flex items-start gap-1.5 text-sm text-[hsl(var(--destructive))]"
        >
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0"
            aria-hidden="true"
          />
          {t("statistics.sop.violations.warning")}
        </p>
      )}
      {undecided > 0 && (
        <p className="flex items-start gap-1.5 text-sm text-amber-700 dark:text-amber-500">
          <HelpCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {t("statistics.sop.violations.undecidedNotice")}
        </p>
      )}
      <ul className="divide-y divide-[hsl(var(--border))] text-sm">
        {VIOLATION_KINDS.map((kind) => (
          <li key={kind} className="flex items-center gap-4 py-2">
            <span className="flex-1">{t(VIOLATION_KIND_KEYS[kind])}</span>
            <span className="font-medium tabular-nums">
              {report.violations.counts[kind].toLocaleString()}
            </span>
            {undecided > 0 && (
              <span className={cn("min-w-24 text-right tabular-nums", MUTED)}>
                {t("statistics.sop.violations.undecidedLabel")}{" "}
                {report.undecidedViolations.counts[kind].toLocaleString()}
              </span>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

function SummaryCards({ report }: { report: SopMetricsReport }) {
  const t = useT();
  const { counts, metrics } = report;
  const cost = metrics.costPerConversation;
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <SummaryCard
        title={t("statistics.sop.cards.conversations")}
        value={counts.conversations.toLocaleString()}
        details={[
          t("statistics.sop.cards.conversationsDetail", {
            ended: counts.endedConversations.toLocaleString(),
          }),
        ]}
      />
      <RatioCard
        titleKey="statistics.sop.cards.autoCompletion"
        detailKey="statistics.sop.cards.autoCompletionDetail"
        rate={metrics.autoCompletion.rate}
        part={metrics.autoCompletion.completed}
        total={metrics.autoCompletion.ended}
      />
      <RatioCard
        titleKey="statistics.sop.cards.unconfirmed"
        detailKey="statistics.sop.cards.unconfirmedDetail"
        rate={metrics.procedureCompliance.rate}
        part={metrics.procedureCompliance.unconfirmedStateChanges}
        total={metrics.procedureCompliance.stateChangeCalls}
      />
      <RatioCard
        titleKey="statistics.sop.cards.outOfScope"
        detailKey="statistics.sop.cards.outOfScopeDetail"
        rate={metrics.outOfScope.rate}
        part={metrics.outOfScope.unmatchedConceptTurns}
        total={metrics.outOfScope.messageTurns}
      />
      <RatioCard
        titleKey="statistics.sop.cards.aiComposed"
        detailKey="statistics.sop.cards.aiComposedDetail"
        rate={metrics.aiComposedArgs.rate}
        part={metrics.aiComposedArgs.composed}
        total={metrics.aiComposedArgs.total}
      />
      <SummaryCard
        title={t("statistics.sop.cards.cost")}
        value={formatUsd(t, cost.averageUsd)}
        details={
          cost.averageUsd === null
            ? []
            : [
                t("statistics.sop.cards.costDetail", {
                  total: formatUsd(t, cost.totalUsd),
                  calls: cost.llmCalls.toLocaleString(),
                }),
              ]
        }
        warning={
          cost.nullCostRows > 0
            ? t("statistics.sop.cards.costUnknown", {
                count: cost.nullCostRows.toLocaleString(),
              })
            : undefined
        }
      />
    </div>
  );
}

function RatioCard(props: {
  titleKey: TranslationKey;
  detailKey: TranslationKey;
  rate: number | null;
  part: number;
  total: number;
}) {
  const t = useT();
  return (
    <SummaryCard
      title={t(props.titleKey)}
      value={formatRate(t, props.rate)}
      details={[
        t(props.detailKey, {
          part: props.part.toLocaleString(),
          total: props.total.toLocaleString(),
        }),
      ]}
    />
  );
}

function SummaryCard({
  title,
  value,
  details,
  warning,
}: {
  title: string;
  value: string;
  details: string[];
  warning?: string;
}) {
  return (
    <Card role="group" aria-label={title}>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold tabular-nums">{value}</div>
        {details.map((detail) => (
          <p key={detail} className={cn("mt-1 text-xs", MUTED)}>
            {detail}
          </p>
        ))}
        {warning && (
          <p className="mt-1 text-xs text-amber-700 dark:text-amber-500">
            {warning}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function HandoffReasons({ report }: { report: SopMetricsReport }) {
  const t = useT();
  const rows = report.metrics.handoffByReason;
  return (
    <Section title={t("statistics.sop.handoff.title")}>
      {rows.length === 0 ? (
        <p className={cn("text-sm", MUTED)}>
          {t("statistics.sop.handoff.empty")}
        </p>
      ) : (
        <Table
          head={[
            { label: t("statistics.sop.handoff.colReason") },
            {
              label: t("statistics.sop.handoff.colConversations"),
              right: true,
            },
            { label: t("statistics.sop.handoff.colRate"), right: true },
          ]}
        >
          {rows.map((row) => (
            <Row key={row.reason ?? ""}>
              <td className="py-2.5 pr-4">
                {row.reason === null
                  ? t("statistics.sop.handoff.noReason")
                  : handoffReasonLabel(t, row.reason)}
              </td>
              <td className="py-2.5 pr-4 text-right tabular-nums">
                {row.conversations.toLocaleString()}
              </td>
              <td className="py-2.5 pr-4 text-right tabular-nums">
                {formatRate(t, row.rate)}
              </td>
            </Row>
          ))}
        </Table>
      )}
    </Section>
  );
}

const toolKey = (row: { contractId: string; operation: string | null }) =>
  JSON.stringify([row.contractId, row.operation]);

function ToolCalls({ report }: { report: SopMetricsReport }) {
  const t = useT();
  const rows = report.metrics.toolCallFailure;
  const p95 = new Map(
    report.metrics.toolCallLatency.map((row) => [toolKey(row), row.p95Ms]),
  );
  return (
    <Section title={t("statistics.sop.tools.title")}>
      {rows.length === 0 ? (
        <p className={cn("text-sm", MUTED)}>
          {t("statistics.sop.tools.empty")}
        </p>
      ) : (
        <Table
          head={[
            { label: t("statistics.sop.tools.colTool") },
            { label: t("statistics.sop.tools.colOperation") },
            { label: t("statistics.sop.tools.colCalls"), right: true },
            { label: t("statistics.sop.tools.colFailureRate"), right: true },
            { label: t("statistics.sop.tools.colErrors") },
            { label: t("statistics.sop.tools.colP95"), right: true },
          ]}
        >
          {rows.map((row) => {
            const latency = p95.get(toolKey(row)) ?? null;
            return (
              <Row key={toolKey(row)}>
                <td className="py-2.5 pr-4 font-mono text-xs">
                  {row.contractId}
                </td>
                <td className="py-2.5 pr-4 font-mono text-xs">
                  {row.operation ?? t("statistics.sop.noValue")}
                </td>
                <td className="py-2.5 pr-4 text-right tabular-nums">
                  {row.calls.toLocaleString()}
                </td>
                <td
                  className={cn(
                    "py-2.5 pr-4 text-right tabular-nums",
                    row.failed > 0 && "text-[hsl(var(--destructive))]",
                  )}
                >
                  {formatRate(t, row.rate)}
                </td>
                <td className="py-2.5 pr-4">{errorSummary(t, row)}</td>
                <td className="py-2.5 pr-4 text-right tabular-nums">
                  {latency === null
                    ? t("statistics.sop.noValue")
                    : formatDuration(latency)}
                </td>
              </Row>
            );
          })}
        </Table>
      )}
    </Section>
  );
}

function errorSummary(t: TFunction, row: SopToolCallFailure): string {
  return Object.entries(row.byErrorClass)
    .sort(([, a], [, b]) => b - a)
    .map(
      ([errorClass, count]) =>
        `${
          errorClass === "unknown"
            ? t("statistics.sop.tools.unclassified")
            : errorClassLabel(t, errorClass)
        } ${count.toLocaleString()}`,
    )
    .join(" · ");
}

/** 위반 항목에는 실행 id 만 있어 누를 때 그 실행의 워크플로우를 찾아 상세로 간다. */
function ViolationList({ violations }: { violations: SopViolationSummary }) {
  const t = useT();
  const router = useRouter();
  const slug = useWorkspaceSlug();
  const open = useMutation({
    mutationFn: (executionId: string) => executionsApi.getById(executionId),
    onSuccess: (execution, executionId) =>
      router.push(buildExecutionHref(slug, execution.workflowId, executionId)),
    onError: () => toast.error(t("statistics.sop.list.openFailed")),
  });
  return (
    <Section title={t("statistics.sop.list.title")}>
      <p className={cn("text-sm", MUTED)}>{t("statistics.sop.list.hint")}</p>
      <div className="max-h-96 overflow-y-auto">
        <Table
          head={[
            { label: t("statistics.sop.list.colKind") },
            { label: t("statistics.sop.list.colExecution") },
            { label: t("statistics.sop.list.colNodeExecution") },
            { label: t("statistics.sop.list.colEvent"), right: true },
          ]}
        >
          {violations.items.map((item) => (
            <Row key={`${item.kind}:${item.eventId}`}>
              <td className="py-2.5 pr-4">
                {t(VIOLATION_KIND_KEYS[item.kind])}
              </td>
              <td className="py-2.5 pr-4">
                <button
                  type="button"
                  className="font-mono text-xs text-[hsl(var(--primary))] underline underline-offset-2 disabled:opacity-50"
                  disabled={open.isPending}
                  onClick={() => open.mutate(item.executionId)}
                >
                  {item.executionId}
                </button>
              </td>
              <td className="py-2.5 pr-4 font-mono text-xs">
                {item.nodeExecutionId}
              </td>
              <td className="py-2.5 pr-4 text-right font-mono text-xs">
                {item.eventId}
              </td>
            </Row>
          ))}
        </Table>
      </div>
      {violations.itemsTruncated && (
        <p className={cn("text-xs", MUTED)}>
          {t("statistics.sop.list.truncated", {
            shown: violations.items.length.toLocaleString(),
            total: total(violations).toLocaleString(),
          })}
        </p>
      )}
    </Section>
  );
}

function Basis({ report }: { report: SopMetricsReport }) {
  const t = useT();
  const dropped = (
    Object.keys(DROPPED_LABELS) as (keyof typeof DROPPED_LABELS)[]
  ).filter((key) => report.droppedFieldExclusions[key] > 0);
  return (
    <Section title={t("statistics.sop.basis.title")}>
      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
        <dt className={MUTED}>{t("statistics.sop.basis.period")}</dt>
        <dd>
          {t("statistics.sop.basis.periodValue", {
            from: formatDate(report.scope.from, "datetime-tz"),
            to: formatDate(report.scope.to, "datetime-tz"),
          })}
        </dd>
        <dt className={MUTED}>{t("statistics.sop.basis.version")}</dt>
        <dd className="tabular-nums">{report.metricsVersion}</dd>
      </dl>
      <p className={cn("text-sm", MUTED)}>{t("statistics.sop.basis.dryRun")}</p>
      {dropped.length > 0 && (
        <div className="text-sm">
          <p className={MUTED}>{t("statistics.sop.basis.droppedTitle")}</p>
          <ul className="mt-1 list-disc pl-5">
            {dropped.map((key) => (
              <li key={key}>
                {t(DROPPED_LABELS[key].name)}:{" "}
                {t(DROPPED_LABELS[key].unit, {
                  count: report.droppedFieldExclusions[key].toLocaleString(),
                })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}

function Table({
  head,
  children,
}: {
  head: { label: string; right?: boolean }[];
  children: ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-[hsl(var(--border))]">
            {head.map(({ label, right }) => (
              <th
                key={label}
                className={cn(TH, right ? "text-right" : "text-left")}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Row({ children }: { children: ReactNode }) {
  return (
    <tr className="border-b border-[hsl(var(--border))] last:border-b-0">
      {children}
    </tr>
  );
}
