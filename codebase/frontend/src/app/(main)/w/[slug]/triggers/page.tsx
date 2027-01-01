"use client";

import { useState, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils/cn";
import { formatDate } from "@/lib/utils/date";
import { toast } from "sonner";
import {
  Copy,
  Loader2,
  Inbox,
  Plus,
  X,
  MoreVertical,
  AlertTriangle,
} from "lucide-react";
import Link from "next/link";
import { TriggerDetailDrawer } from "@/components/triggers/trigger-detail-drawer";
import {
  AuthConfigSelect,
  useAuthConfigs,
  AUTH_CONFIG_TYPE_LABEL_KEYS,
  type AuthConfigOption,
} from "@/components/triggers/auth-config-select";
import {
  TriggerDeleteDialog,
  type TriggerDeleteTarget,
} from "@/components/triggers/trigger-delete-dialog";
import { TriggerHistoryDialog } from "@/components/triggers/trigger-history-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  triggersApi,
  type TriggerListParams,
  type CreateTriggerBody,
} from "@/lib/api/triggers";
import { useSearchParams } from "next/navigation";
import { useClampPageToRange, usePageParam } from "@/lib/hooks/use-page-param";
import { getWebhookUrl } from "@/lib/utils/webhook-url";
import { useT, type TranslationKey } from "@/lib/i18n";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { buildEditorHref, buildWorkspaceHref } from "@/lib/workspace/href";
import { RoleGate, useHasRole } from "@/components/auth/role-gate";
import {
  SLACK_SIGNING_SECRET_REGEX,
  DISCORD_PUBLIC_KEY_REGEX,
} from "@workflow/chat-channel-validation";
import type { TriggerType } from "@/lib/types/trigger";

const PAGE_SIZE = 20;

interface Trigger {
  id: string;
  name: string;
  type: TriggerType;
  isActive: boolean;
  workflowId: string;
  workflowName: string;
  endpointPath?: string;
  lastTriggeredAt?: string;
  cronExpression?: string;
  nextRunAt?: string;
  /** Spec 2-trigger-list §2.1 인증 열 — 연결된 AuthConfig (null = 무인증). */
  authConfigId?: string | null;
  /** Spec Chat Channel + 2-trigger-list §2.1 — 행 표시용 chat channel 메타. */
  chatChannelProvider?: string;
  chatChannelHealth?: "unknown" | "healthy" | "degraded";
}

interface Workflow {
  id: string;
  name: string;
}

const FILTER_TABS = ["all", "webhook", "schedule", "manual"] as const;
type FilterTab = (typeof FILTER_TABS)[number];

const STATUS_FILTERS = ["all", "active", "inactive"] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

const TYPE_BADGE_STYLES: Record<string, string> = {
  webhook:
    "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200",
  schedule:
    "bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200",
  manual:
    "bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200",
};

const FILTER_TAB_LABELS: Record<FilterTab, TranslationKey> = {
  all: "triggers.tabAll",
  webhook: "triggers.tabWebhook",
  schedule: "triggers.tabSchedule",
  manual: "triggers.tabManual",
};

const STATUS_FILTER_LABELS: Record<StatusFilter, TranslationKey> = {
  all: "triggers.statusAll",
  active: "triggers.statusActive",
  inactive: "triggers.statusInactive",
};

/**
 * 목록 행의 "인증" 셀 — Spec 2-trigger-list §2.1 + R-15.
 * webhook 만 인증 대상: 연결된 AuthConfig type 뱃지, 무인증이면 보안 경고.
 * webhook 외 타입은 inbound HTTP 인증 N/A 이므로 "-".
 */
function TriggerAuthCell({
  trigger,
  authConfigById,
}: {
  trigger: Trigger;
  authConfigById: Map<string, AuthConfigOption>;
}) {
  const t = useT();

  if (trigger.type !== "webhook") {
    return <span className="text-[hsl(var(--muted-foreground))]">-</span>;
  }

  if (trigger.authConfigId) {
    const cfg = authConfigById.get(trigger.authConfigId);
    return (
      <span className="inline-block rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-800 dark:bg-green-900 dark:text-green-200">
        {cfg
          ? t(AUTH_CONFIG_TYPE_LABEL_KEYS[cfg.type] ?? "authentication.typeApiKey")
          : t("triggers.authConfigured")}
      </span>
    );
  }

  // 외부 노출 webhook + 무인증 → 보안 경고 (R-15)
  return (
    <span
      className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400"
      title={t("triggers.authUnauthenticatedWarning")}
    >
      <AlertTriangle
        role="img"
        aria-label={t("triggers.authUnauthenticatedWarning")}
        className="h-4 w-4 shrink-0"
      />
      {t("triggers.authConfigNone")}
    </span>
  );
}

export default function TriggersPage() {
  const t = useT();
  const slug = useWorkspaceSlug();
  const [activeTab, setActiveTab] = useState<FilterTab>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  // [Spec §2.3] 스케줄 목록의 "트리거에서 보기"(→ `/triggers?triggerId=…`) 딥링크로
  // 진입하면 해당 트리거 상세 drawer 를 바로 연다. 마운트 시 1회 URL 파라미터를
  // 초기 selection 으로 소비한다(이후 사용자 조작은 URL 과 독립).
  const searchParams = useSearchParams();
  const [selectedTriggerId, setSelectedTriggerId] = useState<string | null>(
    () => searchParams.get("triggerId"),
  );
  const [showDialog, setShowDialog] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TriggerDeleteTarget | null>(
    null,
  );
  // [Spec §2.1 + Rationale R-6] 호출 이력 전용 modal — detail drawer 와 분리.
  // workflowId 는 각 호출 항목이 `/workflows/{workflowId}/executions/{id}` 로
  // drill-down 하는 Link 를 그리기 위해 동봉 (행에 이미 알려져 있음).
  const [historyTarget, setHistoryTarget] = useState<{
    id: string;
    name: string;
    workflowId: string;
  } | null>(null);
  const canEdit = useHasRole("editor");
  const queryClient = useQueryClient();

  // Form state
  const [formName, setFormName] = useState("");
  const [formWorkflowId, setFormWorkflowId] = useState("");
  const [formAuthConfigId, setFormAuthConfigId] = useState<string | null>(null);
  // [Spec Chat Channel §4.1 / 2-trigger-list §2.3.1 R-8 / providers/_overview.md §1]
  // 생성 dialog 의 Chat Channel 섹션 — 3 provider (telegram / slack / discord).
  const [formChatChannelEnabled, setFormChatChannelEnabled] = useState(false);
  const [formChatChannelProvider, setFormChatChannelProvider] = useState<
    "telegram" | "slack" | "discord"
  >("telegram");
  const [formChatChannelBotToken, setFormChatChannelBotToken] = useState("");
  // [secret-store.md §5.5] provider-issued inbound-signing plaintext —
  // slack: signing secret hex 32 / discord: ed25519 public key hex 64. telegram 미사용.
  const [
    formChatChannelInboundSigningPlaintext,
    setFormChatChannelInboundSigningPlaintext,
  ] = useState("");

  const { page, setPage } = usePageParam();
  const triggersQuery = useQuery<{ items: Trigger[]; totalPages: number }>({
    queryKey: ["triggers", activeTab, statusFilter, page],
    queryFn: async () => {
      const params: TriggerListParams = {
        page,
        limit: PAGE_SIZE,
      };
      if (activeTab !== "all") params.type = activeTab;
      if (statusFilter === "active") params.status = "active";
      if (statusFilter === "inactive") params.status = "inactive";
      const { items: raw, totalPages } = await triggersApi.list(params);
      const items: Trigger[] = raw.map((t) => ({
        id: t.id,
        name: t.name,
        type: t.type,
        isActive: t.isActive,
        workflowId: t.workflowId ?? t.workflow?.id ?? "",
        workflowName: t.workflow?.name ?? "",
        endpointPath: t.endpointPath,
        lastTriggeredAt: t.lastTriggeredAt,
        cronExpression: t.cronExpression,
        nextRunAt: t.nextRunAt,
        authConfigId: t.authConfigId || null,
        chatChannelProvider: t.config?.chatChannel?.provider,
        chatChannelHealth: t.chatChannelHealth,
      }));
      return { items, totalPages };
    },
    placeholderData: (prev) => prev,
  });
  const triggers: Trigger[] = triggersQuery.data?.items ?? [];
  const totalPages: number = triggersQuery.data?.totalPages ?? 1;
  useClampPageToRange({ page, setPage }, triggersQuery, totalPages);
  const isLoading = triggersQuery.isLoading;
  const isError = triggersQuery.isError;

  // `/workflows` 는 workflows 도메인 호출이라 triggersApi 비대상 — m-2 workflows
  // 트랙에서 `lib/api/workflows.ts` 로 이전 예정. 그때까지 apiClient 직접 잔류.
  const { data: workflows = [] } = useQuery<Workflow[]>({
    queryKey: ["workflows-list"],
    queryFn: async () => {
      const res = await apiClient.get("/workflows");
      return res.data.data ?? res.data;
    },
  });

  // [Spec 2-trigger-list §2.1 인증 열] authConfigId → AuthConfig type 해석용 맵.
  const { data: authConfigs = [] } = useAuthConfigs();
  const authConfigById = useMemo(
    () => new Map(authConfigs.map((c) => [c.id, c])),
    [authConfigs],
  );

  const toggleMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) => {
      await triggersApi.update(id, { isActive });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["triggers"] });
      toast.success(t("triggers.updated"));
    },
    onError: () => {
      toast.error(t("triggers.updateFailed"));
    },
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      // 인증은 authConfigId binding 으로만 (inline 인증 필드 폐지). null = 인증 없음.
      // Chat Channel 토글이 켜져 있으면 top-level `chatChannel` 필드 부착. backend
      // CreateTriggerDto 의 chatChannel 은 top-level (config 안 아님) — setupChannel
      // 자동 호출의 진입 조건. provider-issued (slack/discord) 의 경우
      // inboundSigningPlaintext 도 함께 전송.
      // SoT: spec/conventions/secret-store.md §5.5 / providers/{slack,discord}.md §6 /
      //      codebase/backend/src/modules/triggers/dto/create-trigger.dto.ts.
      const requestBody: CreateTriggerBody = {
        workflowId: formWorkflowId,
        type: "webhook",
        name: formName,
        endpointPath: crypto.randomUUID(),
      };
      if (formAuthConfigId) {
        requestBody.authConfigId = formAuthConfigId;
      }
      if (formChatChannelEnabled && formChatChannelBotToken.trim().length > 0) {
        const chatChannel: Record<string, unknown> = {
          provider: formChatChannelProvider,
          botToken: formChatChannelBotToken.trim(),
          uiMapping: { formMode: "auto", visualNode: "auto", buttonLayout: "auto" },
        };
        if (formChatChannelProvider !== "telegram") {
          chatChannel.inboundSigningPlaintext =
            formChatChannelInboundSigningPlaintext.trim();
        }
        requestBody.chatChannel = chatChannel;
      }
      await triggersApi.create(requestBody);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["triggers"] });
      toast.success(t("triggers.webhookCreated"));
      resetForm();
    },
    onError: () => {
      toast.error(t("triggers.webhookCreateFailed"));
    },
  });

  function resetForm() {
    setFormName("");
    setFormWorkflowId("");
    setFormAuthConfigId(null);
    setFormChatChannelEnabled(false);
    setFormChatChannelProvider("telegram");
    setFormChatChannelBotToken("");
    setFormChatChannelInboundSigningPlaintext("");
    setShowDialog(false);
  }

  function handleCreate() {
    if (!formName.trim() || !formWorkflowId) {
      toast.error(t("triggers.fillRequired"));
      return;
    }
    // Provider-issued inbound-signing plaintext client-side 검증 — UX 친절도
    // (backend 400 회피). SoT: providers/{slack,discord}.md §6.
    if (
      formChatChannelEnabled &&
      formChatChannelProvider !== "telegram"
    ) {
      const plaintext = formChatChannelInboundSigningPlaintext.trim();
      if (plaintext.length === 0) {
        toast.error(
          formChatChannelProvider === "slack"
            ? t("triggers.chatChannel.inboundSigningRequiredErrorSlack")
            : t("triggers.chatChannel.inboundSigningRequiredErrorDiscord"),
        );
        return;
      }
      // [provider 발급 표준] Slack signing secret / Discord public key 는 lowercase hex.
      // 정규식은 `@workflow/chat-channel-validation` 패키지 단일 진실 — backend
      // `assertInboundSigningPlaintextByProvider` 와 같은 export 를 사용.
      const expectedHex =
        formChatChannelProvider === "slack"
          ? SLACK_SIGNING_SECRET_REGEX
          : DISCORD_PUBLIC_KEY_REGEX;
      if (!expectedHex.test(plaintext)) {
        toast.error(
          formChatChannelProvider === "slack"
            ? t("triggers.chatChannel.inboundSigningFormatHelpSlack")
            : t("triggers.chatChannel.inboundSigningFormatHelpDiscord"),
        );
        return;
      }
    }
    createMutation.mutate();
  }

  function copyToClipboard(text: string) {
    navigator.clipboard.writeText(text).then(
      () => toast.success(t("triggers.copied")),
      () => toast.error(t("triggers.copyFailed")),
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-bold">{t("triggers.title")}</h1>
        <RoleGate minRole="editor">
          <Button onClick={() => setShowDialog(true)}>
            <Plus className="mr-2 h-4 w-4" />
            {t("triggers.addWebhook")}
          </Button>
        </RoleGate>
      </div>

      {/* Create Webhook Dialog */}
      {showDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="w-full max-w-md rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 shadow-lg max-h-[90vh] overflow-y-auto">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-semibold">{t("triggers.addWebhookTrigger")}</h2>
              <Button
                variant="ghost"
                size="icon"
                onClick={resetForm}
                aria-label={t("common.close")}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
            <div className="space-y-4">
              <div>
                <Label htmlFor="webhook-name">{t("triggers.nameLabel")}</Label>
                <Input
                  id="webhook-name"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder={t("triggers.namePlaceholder")}
                />
              </div>
              <div>
                <Label htmlFor="webhook-workflow">{t("triggers.workflowLabel")}</Label>
                <select
                  id="webhook-workflow"
                  className="flex h-10 w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm"
                  value={formWorkflowId}
                  onChange={(e) => setFormWorkflowId(e.target.value)}
                >
                  <option value="">{t("triggers.selectWorkflow")}</option>
                  {workflows.map((wf) => (
                    <option key={wf.id} value={wf.id}>
                      {wf.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="webhook-authconfig">
                  {t("triggers.authConfigLabel")}
                </Label>
                <AuthConfigSelect
                  id="webhook-authconfig"
                  value={formAuthConfigId}
                  onChange={setFormAuthConfigId}
                  disabled={createMutation.isPending}
                />
                <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                  {t("triggers.authConfigHelp")}
                </p>
              </div>

              {/* Chat Channel — Spec Chat Channel §4.1 / 2-trigger-list R-8 / providers/_overview.md §1 */}
              <div className="border-t border-[hsl(var(--border))] pt-3">
                <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={formChatChannelEnabled}
                    onChange={(e) => setFormChatChannelEnabled(e.target.checked)}
                  />
                  {t("triggers.chatChannel.addChatChannelToggle")}
                </label>
                <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                  {t("triggers.chatChannel.addChatChannelHelp")}
                </p>
                {formChatChannelEnabled ? (
                  <div className="mt-3 space-y-3">
                    <div>
                      <Label htmlFor="webhook-chat-channel-provider">
                        {t("triggers.chatChannel.provider")}
                      </Label>
                      <select
                        id="webhook-chat-channel-provider"
                        className="flex h-10 w-full rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-sm"
                        value={formChatChannelProvider}
                        onChange={(e) => {
                          setFormChatChannelProvider(
                            e.target.value as "telegram" | "slack" | "discord",
                          );
                          // provider 가 바뀌면 inboundSigning 입력 state 도 초기화 —
                          // 보안 민감 필드의 이전 값 잔류 방지 + slack hex32 ↔ discord
                          // hex64 형식 mismatch 방지.
                          setFormChatChannelInboundSigningPlaintext("");
                        }}
                      >
                        <option value="telegram">
                          {t("triggers.chatChannel.providerTelegram")}
                        </option>
                        <option value="slack">
                          {t("triggers.chatChannel.providerSlack")}
                        </option>
                        <option value="discord">
                          {t("triggers.chatChannel.providerDiscord")}
                        </option>
                      </select>
                    </div>
                    <div>
                      <Label htmlFor="webhook-chat-channel-token">
                        {t("triggers.chatChannel.botTokenInputLabel")}
                      </Label>
                      <Input
                        id="webhook-chat-channel-token"
                        type="password"
                        autoComplete="off"
                        value={formChatChannelBotToken}
                        onChange={(e) =>
                          setFormChatChannelBotToken(e.target.value)
                        }
                        placeholder={t(
                          "triggers.chatChannel.botTokenInputPlaceholder",
                        )}
                        className="font-mono"
                      />
                      {formChatChannelProvider === "telegram" ? (
                        <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                          {t("triggers.chatChannel.botTokenFormatHelp")}
                        </p>
                      ) : null}
                    </div>
                    {/* Provider-issued inbound-signing — slack/discord 한정. provider 별 라벨/
                        placeholder/help 만 다르고 입력 흐름은 동일하므로 단일 블록 + i18n 분기.
                        htmlFor id 는 provider 별로 분리 (a11y 가드). */}
                    {formChatChannelProvider !== "telegram" ? (
                      <div>
                        <Label
                          htmlFor={`webhook-chat-channel-signing-${formChatChannelProvider}`}
                        >
                          {formChatChannelProvider === "slack"
                            ? t("triggers.chatChannel.inboundSigningLabelSlack")
                            : t(
                                "triggers.chatChannel.inboundSigningLabelDiscord",
                              )}
                        </Label>
                        <Input
                          id={`webhook-chat-channel-signing-${formChatChannelProvider}`}
                          type="password"
                          autoComplete="off"
                          value={formChatChannelInboundSigningPlaintext}
                          onChange={(e) =>
                            setFormChatChannelInboundSigningPlaintext(
                              e.target.value,
                            )
                          }
                          placeholder={
                            formChatChannelProvider === "slack"
                              ? t(
                                  "triggers.chatChannel.inboundSigningPlaceholderSlack",
                                )
                              : t(
                                  "triggers.chatChannel.inboundSigningPlaceholderDiscord",
                                )
                          }
                          className="font-mono"
                        />
                        <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                          {formChatChannelProvider === "slack"
                            ? t(
                                "triggers.chatChannel.inboundSigningFormatHelpSlack",
                              )
                            : t(
                                "triggers.chatChannel.inboundSigningFormatHelpDiscord",
                              )}
                        </p>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={resetForm}>
                  {t("common.cancel")}
                </Button>
                <Button
                  onClick={handleCreate}
                  disabled={createMutation.isPending}
                >
                  {createMutation.isPending ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : null}
                  {t("common.create")}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="flex gap-2">
          {FILTER_TABS.map((tab) => (
            <Button
              key={tab}
              variant={activeTab === tab ? "default" : "outline"}
              size="sm"
              onClick={() => {
                setActiveTab(tab);
                setPage(1);
              }}
            >
              {t(FILTER_TAB_LABELS[tab])}
            </Button>
          ))}
        </div>
        <div className="flex gap-2">
          {STATUS_FILTERS.map((status) => (
            <Button
              key={status}
              variant={statusFilter === status ? "default" : "outline"}
              size="sm"
              onClick={() => {
                setStatusFilter(status);
                setPage(1);
              }}
            >
              {t(STATUS_FILTER_LABELS[status])}
            </Button>
          ))}
        </div>
      </div>

      {isLoading && (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-[hsl(var(--muted-foreground))]" />
        </div>
      )}

      {isError && (
        <p className="text-sm text-[hsl(var(--destructive))]">
          {t("triggers.loadFailed")}
        </p>
      )}

      {!isLoading && !isError && triggers.length === 0 && (
        <EmptyState
          icon={Inbox}
          title={t("triggers.noTriggersFound")}
          action={
            <RoleGate minRole="editor">
              <Button onClick={() => setShowDialog(true)}>
                <Plus className="mr-2 h-4 w-4" />
                {t("triggers.addTrigger")}
              </Button>
            </RoleGate>
          }
        />
      )}

      {!isLoading && !isError && triggers.length > 0 && (
        <>
          <div className="overflow-x-auto rounded-lg border border-[hsl(var(--border))]">
            <table className="w-full text-sm">
            <thead className="bg-[hsl(var(--muted))]">
              <tr>
                <th className="px-4 py-3 text-left font-medium">{t("triggers.columnStatus")}</th>
                <th className="px-4 py-3 text-left font-medium">{t("triggers.nameLabel")}</th>
                <th className="px-4 py-3 text-left font-medium">{t("triggers.type")}</th>
                <th className="px-4 py-3 text-left font-medium">{t("triggers.authenticationLabel")}</th>
                <th className="px-4 py-3 text-left font-medium">{t("triggers.workflow")}</th>
                <th className="px-4 py-3 text-left font-medium">{t("triggers.endpoint")}</th>
                <th className="px-4 py-3 text-left font-medium">{t("triggers.lastTriggered")}</th>
                <th className="px-4 py-3 text-left font-medium">{t("triggers.columnActions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[hsl(var(--border))]">
              {triggers.map((trigger) => (
                <tr
                  key={trigger.id}
                  className="cursor-pointer hover:bg-[hsl(var(--muted))/0.5]"
                  onClick={() => setSelectedTriggerId(trigger.id)}
                >
                  <td className="px-4 py-3">
                    <span
                      className={cn(
                        "inline-block h-2.5 w-2.5 rounded-full",
                        trigger.isActive ? "bg-green-500" : "bg-gray-400",
                      )}
                    />
                  </td>
                  <td className="px-4 py-3 font-medium">{trigger.name}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={cn(
                          "inline-block rounded-full px-2.5 py-0.5 text-xs font-medium",
                          TYPE_BADGE_STYLES[trigger.type],
                        )}
                      >
                        {trigger.type === "webhook"
                          ? t("triggers.typeWebhook")
                          : trigger.type === "schedule"
                            ? t("triggers.typeSchedule")
                            : t("triggers.typeManual")}
                      </span>
                      {/* Chat Channel chip + health badge — Spec 2-trigger-list §2.1 + R-8 */}
                      {trigger.type === "webhook" && trigger.chatChannelProvider ? (
                        <>
                          <span
                            className="inline-block rounded-full bg-cyan-100 px-2.5 py-0.5 text-xs font-medium text-cyan-800 dark:bg-cyan-900 dark:text-cyan-200"
                            title={t("triggers.chatChannel.section")}
                          >
                            {t("triggers.chatChannel.rowChip")}·{trigger.chatChannelProvider}
                          </span>
                          <span
                            className={cn(
                              "inline-block rounded-full px-2 py-0.5 text-xs font-medium",
                              trigger.chatChannelHealth === "healthy"
                                ? "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200"
                                : trigger.chatChannelHealth === "degraded"
                                  ? "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200"
                                  : "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300",
                            )}
                            title={t("triggers.chatChannel.health")}
                          >
                            {trigger.chatChannelHealth === "healthy"
                              ? t("triggers.chatChannel.healthHealthy")
                              : trigger.chatChannelHealth === "degraded"
                                ? t("triggers.chatChannel.healthDegraded")
                                : t("triggers.chatChannel.healthUnknown")}
                          </span>
                        </>
                      ) : null}
                    </div>
                  </td>
                  {/* 인증 (AuthConfig) — Spec 2-trigger-list §2.1 + R-15 */}
                  <td className="px-4 py-3">
                    <TriggerAuthCell
                      trigger={trigger}
                      authConfigById={authConfigById}
                    />
                  </td>
                  <td className="px-4 py-3">
                    <Link
                      href={buildEditorHref(slug, trigger.workflowId)}
                      className="text-[hsl(var(--primary))] hover:underline"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {trigger.workflowName || "-"}
                    </Link>
                  </td>
                  <td className="px-4 py-3">
                    {trigger.type === "webhook" && trigger.endpointPath ? (
                      <span className="inline-flex items-center gap-1">
                        <code className="rounded bg-[hsl(var(--muted))] px-1.5 py-0.5 text-xs max-w-[200px] truncate">
                          {getWebhookUrl(trigger.endpointPath)}
                        </code>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={(e) => {
                            e.stopPropagation();
                            copyToClipboard(getWebhookUrl(trigger.endpointPath!));
                          }}
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </Button>
                      </span>
                    ) : (
                      <span className="text-[hsl(var(--muted-foreground))]">-</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-[hsl(var(--muted-foreground))]">
                    {trigger.lastTriggeredAt
                      ? formatDate(trigger.lastTriggeredAt, "datetime")
                      : "-"}
                  </td>
                  <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t("triggers.rowActions.menuLabel")}
                          className="h-8 w-8"
                        >
                          <MoreVertical
                            className="h-4 w-4"
                            aria-hidden="true"
                          />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onSelect={() => setSelectedTriggerId(trigger.id)}
                        >
                          {t("triggers.rowActions.viewDetails")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() =>
                            setHistoryTarget({
                              id: trigger.id,
                              name: trigger.name,
                              workflowId: trigger.workflowId,
                            })
                          }
                        >
                          {t("triggers.rowActions.viewHistory")}
                        </DropdownMenuItem>
                        {canEdit && trigger.type === "schedule" && (
                          <DropdownMenuItem asChild>
                            <Link
                              href={buildWorkspaceHref(
                                slug,
                                `/schedules?triggerId=${trigger.id}`,
                              )}
                              onClick={(e) => e.stopPropagation()}
                            >
                              {t("triggers.rowActions.editInSchedule")}
                            </Link>
                          </DropdownMenuItem>
                        )}
                        {canEdit && (
                          <>
                            <DropdownMenuItem
                              disabled={toggleMutation.isPending}
                              onSelect={() =>
                                toggleMutation.mutate({
                                  id: trigger.id,
                                  isActive: !trigger.isActive,
                                })
                              }
                            >
                              {trigger.isActive
                                ? t("triggers.toggleDeactivate")
                                : t("triggers.toggleActivate")}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              variant="destructive"
                              onSelect={() =>
                                setDeleteTarget({
                                  id: trigger.id,
                                  name: trigger.name,
                                  type: trigger.type,
                                  workflowName: trigger.workflowName,
                                  webhookUrl:
                                    trigger.type === "webhook" &&
                                    trigger.endpointPath
                                      ? getWebhookUrl(trigger.endpointPath)
                                      : undefined,
                                  cronExpression: trigger.cronExpression,
                                  nextRunAt: trigger.nextRunAt,
                                })
                              }
                            >
                              {t("triggers.rowActions.delete")}
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </td>
                </tr>
              ))}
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

      <TriggerDetailDrawer
        triggerId={selectedTriggerId}
        open={selectedTriggerId !== null}
        onClose={() => setSelectedTriggerId(null)}
      />

      <TriggerDeleteDialog
        trigger={deleteTarget}
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
      />

      <TriggerHistoryDialog
        triggerId={historyTarget?.id ?? null}
        triggerName={historyTarget?.name}
        workflowId={historyTarget?.workflowId ?? null}
        open={historyTarget !== null}
        onClose={() => setHistoryTarget(null)}
        onOpenFullDetail={
          historyTarget
            ? () => {
                const id = historyTarget.id;
                setHistoryTarget(null);
                setSelectedTriggerId(id);
              }
            : undefined
        }
      />
    </div>
  );
}
