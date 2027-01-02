"use client";

import { useState, use, useMemo } from "react";
import Link from "next/link";
import {
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowLeft,
  Loader2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils/cn";
import { formatDate } from "@/lib/utils/date";
import {
  integrationsApi,
  type IntegrationDto,
} from "@/lib/api/integrations";
import {
  connectionTestFailureMessage,
  unverifiedSuccessMessage,
} from "@/lib/api/integration-error-codes";
import { serverErrorMessage } from "@/lib/api/server-error-messages";
import { ServiceIcon, prettyAuthType } from "../_shared/service-icons";
import {
  hasDangerZoneAction,
  useIntegrationPermissions,
} from "../_shared/integration-permissions";
import { StatusBadge, humanizeUntil } from "../_shared/status-badge";
import { webhookReachedMessage } from "../_shared/webhook-reached-message";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  useT,
  useLocale,
  type TFunction,
  type TranslationKey,
  type Locale,
} from "@/lib/i18n";
import { resolveActivityApiLabel } from "./activity-label";
import { ActivityDisconnectedBanner } from "./activity-disconnected-banner";
import { ScopeTab } from "./scope-tab";
import { SecurityTab } from "./security-tab";
import { Cafe24AppUrlCard } from "./cafe24-app-url-card";
import { ReinstallRequestedNotice } from "./reinstall-requested-notice";
import { UsageNodeList } from "./usage-node-list";
import { DangerTab } from "./danger-tab";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { buildWorkspaceHref } from "@/lib/workspace/href";

/** catalog staleTime: 1h (operation 메타데이터는 정적·변경 빈도 매우 낮음) */
const ONE_HOUR_MS = 60 * 60 * 1000;

const TABS = [
  "overview",
  "security",
  "scope",
  "usage",
  "activity",
  "danger",
] as const;
type Tab = (typeof TABS)[number];

const TAB_LABEL_KEYS: Record<Tab, TranslationKey> = {
  overview: "integrations.tabOverview",
  security: "integrations.tabSecurity",
  scope: "integrations.tabScope",
  usage: "integrations.tabUsage",
  activity: "integrations.tabActivity",
  danger: "integrations.tabDanger",
};

export default function IntegrationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const t = useT();
  const slug = useWorkspaceSlug();
  const { id } = use(params);
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("overview");

  const { data: integration, isLoading, isError } = useQuery({
    queryKey: ["integrations", id],
    queryFn: () => integrationsApi.get(id),
  });

  const { data: services = [] } = useQuery({
    queryKey: ["integrations", "services"],
    queryFn: () => integrationsApi.services(),
    staleTime: 5 * 60 * 1000,
  });

  // 위험 영역 탭은 공개 범위 전환이나 삭제 중 하나라도 할 수 있을 때만 둔다(CLE-INT-MANAGE 「권한」).
  const showDangerTab = hasDangerZoneAction(useIntegrationPermissions(integration));
  const visibleTabs: readonly Tab[] = showDangerTab
    ? TABS
    : TABS.filter((key) => key !== "danger");
  // 공개 범위를 바꿔 위험 영역 탭이 사라지면 개요로 돌아간다.
  const activeTab: Tab = visibleTabs.includes(tab) ? tab : "overview";

  const service = services.find((s) => s.type === integration?.serviceType);
  const variant = service?.authVariants.find(
    (v) => v.authType === integration?.authType,
  );

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["integrations", id] });
    void queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-[hsl(var(--muted-foreground))]" />
      </div>
    );
  }

  if (isError || !integration) {
    return (
      <div className="space-y-4">
        <Link
          href={buildWorkspaceHref(slug, "/integrations")}
          className="inline-flex items-center gap-1 text-sm text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
        >
          <ArrowLeft className="h-4 w-4" /> {t("integrations.backToList")}
        </Link>
        <p className="text-sm">{t("integrations.notFound")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Link
        href={buildWorkspaceHref(slug, "/integrations")}
        className="inline-flex items-center gap-1 text-sm text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
      >
        <ArrowLeft className="h-4 w-4" /> {t("integrations.backToList")}
      </Link>

      <header className="flex items-start gap-4 border-b border-[hsl(var(--border))] pb-6">
        <div className="rounded-lg border border-[hsl(var(--border))] p-3">
          <ServiceIcon type={integration.serviceType} className="h-7 w-7" />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-bold">{integration.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-3 text-sm text-[hsl(var(--muted-foreground))]">
            <span>{prettyAuthType(integration.authType)}</span>
            <span>·</span>
            <span className="capitalize">{integration.scope}</span>
            <span>·</span>
            <StatusBadge integration={integration} />
            {integration.lastUsedAt && (
              <>
                <span>·</span>
                <span>
                  {t("integrations.lastUsedRel", {
                    relative: formatRel(integration.lastUsedAt, t),
                  })}
                </span>
              </>
            )}
          </div>
        </div>
      </header>

      <ReinstallRequestedNotice
        reinstallRequestedAt={integration.reinstallRequestedAt}
        t={t}
      />

      <nav className="flex flex-wrap gap-1 border-b border-[hsl(var(--border))]">
        {visibleTabs.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={cn(
              "border-b-2 px-4 py-2 text-sm font-medium transition-colors",
              activeTab === key
                ? "border-[hsl(var(--primary))] text-[hsl(var(--foreground))]"
                : "border-transparent text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
            )}
          >
            {t(TAB_LABEL_KEYS[key])}
          </button>
        ))}
      </nav>

      {activeTab === "overview" && (
        <OverviewTab integration={integration} onChanged={invalidate} t={t} />
      )}
      {activeTab === "security" && (
        <SecurityTab
          integration={integration}
          variant={variant}
          onChanged={invalidate}
          t={t}
        />
      )}
      {activeTab === "scope" && (
        <ScopeTab
          integration={integration}
          service={service}
          onChanged={invalidate}
          t={t}
        />
      )}
      {activeTab === "usage" && <UsageTab integrationId={id} t={t} />}
      {activeTab === "activity" && (
        <ActivityTab
          integrationId={id}
          serviceType={integration.serviceType}
          status={integration.status}
          onNavigate={setTab}
          t={t}
        />
      )}
      {activeTab === "danger" && (
        <DangerTab
          integration={integration}
          onScopeChanged={invalidate}
          t={t}
        />
      )}
    </div>
  );
}

function formatRel(at: string, t: TFunction): string {
  const diff = Date.now() - new Date(at).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return t("integrations.timeJustNow");
  if (minutes < 60) return t("integrations.timeMinutesAgo", { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("integrations.timeHoursAgo", { hours });
  const days = Math.floor(hours / 24);
  return t("integrations.timeDaysAgo", { days });
}

// ---------------- Overview ----------------

function OverviewTab({
  integration,
  onChanged,
  t,
}: {
  integration: IntegrationDto;
  onChanged: () => void;
  t: TFunction;
}) {
  // 이름 바꾸기는 할 수 있는 사람에게만 보인다(CLE-INT-MANAGE 「권한」). 연결 테스트는 조회라 누구나 쓴다.
  const permissions = useIntegrationPermissions(integration);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(integration.name);

  const saveName = useMutation({
    mutationFn: () => integrationsApi.update(integration.id, { name }),
    onSuccess: () => {
      toast.success(t("integrations.nameUpdated"));
      setEditing(false);
      onChanged();
    },
    onError: () => toast.error(t("integrations.nameUpdateFailed")),
  });

  const testMutation = useMutation({
    mutationFn: () => integrationsApi.test(integration.id),
    onSuccess: (res) => {
      if (!res.success) {
        toast.error(
          t("integrations.connectionFailedMsg", {
            error: connectionTestFailureMessage(res, t),
          }),
        );
        return;
      }
      const unverified = unverifiedSuccessMessage(res, t);
      if (unverified) {
        toast.warning(unverified);
        return;
      }
      toast.success(
        webhookReachedMessage(integration.serviceType, res.statusCode, t) ??
          t("integrations.connectionPassed"),
      );
    },
    // 요청 한도나 동시 테스트 상한에 걸린 429 처럼 결과가 아니라 에러 봉투가 온 경우다.
    onError: (err: unknown) =>
      toast.error(serverErrorMessage(err, t, t("integrations.testFailedToast"))),
  });

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <InfoRow label={t("integrations.serviceLabel")} value={integration.serviceType} />
      <InfoRow
        label={t("integrations.authTypeLabel")}
        value={prettyAuthType(integration.authType)}
      />
      <div>
        <div className="text-xs text-[hsl(var(--muted-foreground))]">{t("integrations.nameLabel")}</div>
        {editing ? (
          <div className="mt-1 flex items-center gap-2">
            <Input value={name} onChange={(e) => setName(e.target.value)} />
            <Button
              size="sm"
              onClick={() => saveName.mutate()}
              disabled={saveName.isPending}
            >
              {t("integrations.saveBtn")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setEditing(false);
                setName(integration.name);
              }}
            >
              {t("integrations.cancelBtn")}
            </Button>
          </div>
        ) : (
          <div className="mt-1 flex items-center gap-2">
            <span className="text-sm">{integration.name}</span>
            {permissions.rename && (
              <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
                {t("integrations.editBtn")}
              </Button>
            )}
          </div>
        )}
      </div>
      <InfoRow
        label={t("integrations.createdAtLabel")}
        value={formatDate(integration.createdAt, "datetime")}
      />
      <InfoRow
        label={t("integrations.lastUsedLabel")}
        value={
          integration.lastUsedAt
            ? formatDate(integration.lastUsedAt, "datetime")
            : "—"
        }
      />
      <InfoRow
        label={t("integrations.lastRotatedLabel")}
        value={
          integration.lastRotatedAt
            ? formatDate(integration.lastRotatedAt, "datetime")
            : "—"
        }
      />
      <InfoRow
        label={t("integrations.tokenExpiresLabel")}
        value={
          integration.tokenExpiresAt
            ? integration.autoRefresh
              ? t("integrations.tokenExpiresAuto", {
                  duration: humanizeUntil(integration.tokenExpiresAt),
                })
              : formatDate(integration.tokenExpiresAt, "datetime")
            : "—"
        }
        tooltip={
          integration.autoRefresh && integration.tokenExpiresAt
            ? formatDate(integration.tokenExpiresAt, "datetime")
            : undefined
        }
      />

      <div className="sm:col-span-2">
        <Button
          variant="outline"
          onClick={() => testMutation.mutate()}
          disabled={testMutation.isPending}
        >
          {testMutation.isPending ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : null}
          {t("integrations.testConnectionBtn")}
        </Button>
      </div>

      {integration.appUrl && (
        <div className="sm:col-span-2">
          <Cafe24AppUrlCard
            appUrl={integration.appUrl}
            serviceType={integration.serviceType}
            t={t}
          />
        </div>
      )}
    </div>
  );
}

function InfoRow({
  label,
  value,
  tooltip,
}: {
  label: string;
  value: string;
  /**
   * Optional supplementary detail surfaced on hover. Used by the "Token
   * Expires" row to demote the absolute timestamp behind the friendlier
   * `Auto-renews · in <duration>` caption (spec/2-navigation/4-integration.md
   * §4.2). When omitted the row renders without any hover affordance.
   */
  tooltip?: string;
}) {
  const valueNode = (
    <div
      className={cn(
        "mt-1 break-all text-sm",
        tooltip && "cursor-help underline decoration-dotted underline-offset-4",
      )}
    >
      {value}
    </div>
  );
  return (
    <div>
      <div className="text-xs text-[hsl(var(--muted-foreground))]">{label}</div>
      {tooltip ? (
        <TooltipProvider delayDuration={150}>
          <Tooltip>
            <TooltipTrigger asChild>{valueNode}</TooltipTrigger>
            <TooltipContent>{tooltip}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      ) : (
        valueNode
      )}
    </div>
  );
}

// ---------------- Usage ----------------

function UsageTab({ integrationId, t }: { integrationId: string; t: TFunction }) {
  const { data: usages = [], isLoading } = useQuery({
    queryKey: ["integrations", integrationId, "usages"],
    queryFn: () => integrationsApi.usages(integrationId),
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" />
      </div>
    );
  }

  if (usages.length === 0) {
    return (
      <div className="rounded-lg border border-[hsl(var(--border))] p-6 text-sm text-[hsl(var(--muted-foreground))]">
        {t("integrations.usageEmpty")}
      </div>
    );
  }

  const totalNodes = usages.reduce((acc, w) => acc + w.nodes.length, 0);

  return (
    <div className="space-y-4">
      <p className="text-sm text-[hsl(var(--muted-foreground))]">
        {t("integrations.usageSummary", {
          nodes: totalNodes,
          workflows: usages.length,
        })}
      </p>
      <UsageNodeList usages={usages} t={t} variant="tab" />
    </div>
  );
}

// ---------------- Activity ----------------

function ActivityTab({
  integrationId,
  serviceType,
  status,
  onNavigate,
  t,
}: {
  integrationId: string;
  serviceType: string;
  status: IntegrationDto["status"];
  onNavigate: (tab: Tab) => void;
  t: TFunction;
}) {
  const locale = useLocale();
  const { data, isLoading } = useQuery({
    queryKey: ["integrations", integrationId, "activity"],
    queryFn: () =>
      integrationsApi.activity(integrationId, { limit: 20, days: 7 }),
  });

  // Catalog 는 service-type 별로 한 번만 fetch (TanStack staleTime 1h). 통합별
  // operation 메타데이터는 거의 안 바뀌고, 여러 통합 상세 페이지를 오갈 때
  // 같은 service-type 끼리 캐시 공유한다. cafe24·makeshop 외 service 는 빈
  // 배열을 받기 때문에 lookup miss → endpoint subtext fallback 으로 자연 처리.
  const { data: catalog } = useQuery({
    queryKey: ["integrations", "catalog", serviceType],
    queryFn: () => integrationsApi.catalog(serviceType),
    staleTime: ONE_HOUR_MS,
  });

  // useMemo must be called unconditionally (Rules of Hooks) — before any early return.
  const catalogByKey = useMemo(
    () => new Map((catalog?.operations ?? []).map((op) => [op.key, op])),
    [catalog],
  );

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" />
      </div>
    );
  }

  // §4.6 — 통합이 connected 가 아니면 새 활동이 기록되지 않으므로, 빈 상태/목록 위에
  // "연결 안 됨" 배너를 노출해 "활동 없음" 과 구분한다 (connected 면 null).
  const disconnectedBanner = (
    <ActivityDisconnectedBanner
      status={status}
      onGoToOverview={() => onNavigate("overview")}
      t={t}
    />
  );

  if (!data || data.items.length === 0) {
    return (
      <div className="space-y-4">
        {disconnectedBanner}
        <div className="rounded-lg border border-[hsl(var(--border))] p-6 text-sm text-[hsl(var(--muted-foreground))]">
          {t("integrations.activityEmpty")}
        </div>
      </div>
    );
  }

  const rate = Math.round(data.summary.successRate * 100);

  return (
    <div className="space-y-4">
      {disconnectedBanner}
      <div className="rounded-lg border border-[hsl(var(--border))] p-4 text-sm">
        {t("integrations.activitySummary", { total: data.summary.totalCalls, rate })}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-left text-xs uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
            <tr>
              <th className="px-2 py-2">{t("integrations.activityWhen")}</th>
              <th className="px-2 py-2">{t("integrations.activityApi")}</th>
              <th className="px-2 py-2">{t("integrations.activityStatus")}</th>
              <th className="px-2 py-2">{t("integrations.activityDuration")}</th>
              <th className="px-2 py-2">{t("integrations.activityError")}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {data.items.map((row) => {
              const apiCell = renderApiCell({
                apiLabel: row.apiLabel ?? null,
                apiMethod: row.apiMethod ?? null,
                apiPath: row.apiPath ?? null,
                catalog: catalogByKey,
                locale,
                t,
              });
              return (
                <tr key={row.id}>
                  <td className="px-2 py-2">
                    {formatDate(row.at, "datetime")}
                  </td>
                  <td className="px-2 py-2">{apiCell}</td>
                  <td className="px-2 py-2">
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-xs",
                        row.status === "success"
                          ? "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200"
                          : "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200",
                      )}
                    >
                      {row.status}
                    </span>
                  </td>
                  <td className="px-2 py-2">{row.durationMs}ms</td>
                  <td className="px-2 py-2 text-xs text-[hsl(var(--muted-foreground))]">
                    {row.error
                      ? String(
                          (row.error as { message?: string }).message ??
                            JSON.stringify(row.error),
                        )
                      : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * `§4.6` 활동 탭의 `API` 컬럼 렌더링.
 *  - 라벨 dict lookup 성공 또는 카탈로그 키가 아닌 라벨: 굵게 라벨 + 작게 endpoint subtext (2줄)
 *  - 라벨 없음 + endpoint 있음: endpoint 한 줄
 *  - 둘 다 NULL: `—` (i18n key `activityApiUnknown`)
 * SoT: spec/2-navigation/4-integration.md §4.6.
 */
function renderApiCell(args: {
  apiLabel: string | null;
  apiMethod: string | null;
  apiPath: string | null;
  catalog: Map<string, { labelKey: string; descriptionKey?: string }>;
  locale: Locale;
  t: TFunction;
}) {
  const { apiLabel, apiMethod, apiPath, catalog, locale, t } = args;
  const endpoint =
    apiMethod && apiPath
      ? `${apiMethod} ${apiPath}`
      : apiMethod
      ? apiMethod
      : apiPath ?? "";

  // catalog endpoint 가 응답한 labelKey 가 dict 안에 있으면 사람 친화 라벨 사용.
  // cafe24(485 op)·makeshop(161 op) dict 모두 채워져 있어 라벨이 렌더되고,
  // dict miss 면 endpoint subtext fallback 으로 흐른다. 카탈로그 키가 아닌 라벨
  // (외부 MCP 도구 이름)은 그대로 보인다.
  const catalogEntry = apiLabel ? catalog.get(apiLabel) : undefined;
  const labelKey = catalogEntry?.labelKey ?? apiLabel ?? null;
  const humanLabel = labelKey ? resolveActivityApiLabel(labelKey, locale) : null;

  if (humanLabel) {
    return (
      <div className="flex flex-col gap-0.5">
        <span className="font-medium">{humanLabel}</span>
        {endpoint && (
          <span className="text-xs text-[hsl(var(--muted-foreground))]">
            {endpoint}
          </span>
        )}
      </div>
    );
  }
  if (endpoint) {
    return (
      <span className="text-xs font-mono text-[hsl(var(--muted-foreground))]">
        {endpoint}
      </span>
    );
  }
  return (
    <span className="text-[hsl(var(--muted-foreground))]">
      {t("integrations.activityApiUnknown")}
    </span>
  );
}
