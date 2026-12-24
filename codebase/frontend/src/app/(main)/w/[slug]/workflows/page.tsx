"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import {
  Plus,
  Search,
  MoreHorizontal,
  Pencil,
  Copy,
  ToggleLeft,
  Trash2,
  Workflow,
  Download,
  Upload,
  History,
  Users,
  Tag,
} from "lucide-react";
import { toast } from "sonner";
import {
  workflowsApi,
  type ClearedIntegrationRef,
  type WorkflowData,
} from "@/lib/api/workflows";
import { foldersApi } from "@/lib/api/folders";
import { normalizePagedResponse } from "@/lib/api/paginated";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Pagination } from "@/components/ui/pagination";
import { RoleGate } from "@/components/auth/role-gate";
import { usePageParam } from "@/lib/hooks/use-page-param";
import { timeAgo } from "@/lib/utils/date";
import { cn } from "@/lib/utils/cn";
import { useT, type TranslationKey } from "@/lib/i18n";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { buildEditorHref, buildExecutionHref } from "@/lib/workspace/href";
import { clearedIntegrationRefLabels } from "@/lib/integrations/cleared-integration-refs";

type FilterStatus = "all" | "active" | "inactive";
type Ownership = "all" | "mine" | "shared";

// spec §2.4 — 정렬 옵션 → backend sort/order 매핑. "created" 는 서버 기본값과 동일.
type SortKey = "created" | "updated" | "name" | "lastRun";
const SORT_OPTIONS: {
  key: SortKey;
  sort: string;
  order: "asc" | "desc";
  labelKey: TranslationKey;
}[] = [
  {
    key: "created",
    sort: "created_at",
    order: "desc",
    labelKey: "workflows.sort.createdDesc",
  },
  {
    key: "updated",
    sort: "updated_at",
    order: "desc",
    labelKey: "workflows.sort.updatedDesc",
  },
  {
    key: "name",
    sort: "name",
    order: "asc",
    labelKey: "workflows.sort.nameAsc",
  },
  {
    key: "lastRun",
    sort: "last_run",
    order: "desc",
    labelKey: "workflows.sort.lastRunDesc",
  },
];

const PAGE_SIZE = 10;

export default function WorkflowsPage() {
  const t = useT();
  const router = useRouter();
  const slug = useWorkspaceSlug();
  const queryClient = useQueryClient();

  // REQ-WFLIST-054 · 055 — 복제 · 가져오기가 비운 통합 참조가 있으면 성공 토스트에 경고를 하나 더한다.
  const warnClearedRefs = (refs: ClearedIntegrationRef[] | undefined) => {
    const labels = clearedIntegrationRefLabels(refs);
    if (labels.length > 0) {
      toast.warning(
        t("workflows.integrationRefsCleared", { labels: labels.join(", ") }),
      );
    }
  };

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [filter, setFilter] = useState<FilterStatus>("all");
  // spec §2.4 — 정렬 옵션. backend 가 sort/order(created_at·updated_at·name·last_run) 를 지원한다.
  const [sortKey, setSortKey] = useState<SortKey>("created");
  // spec/2-navigation/1-workflow-list.md §2.3 — 팀 워크스페이스에서만 의미가 있는
  // 소유 필터. `mine` / `shared` / `all` 3 옵션을 그대로 `?ownership=` 으로 매핑.
  const [ownership, setOwnership] = useState<Ownership>("all");
  // spec/2-navigation/1-workflow-list.md §2.3 — 폴더 필터. 빈 문자열 = 전체(미송신).
  const [folderId, setFolderId] = useState<string>("");
  // spec/2-navigation/1-workflow-list.md §2.3 + Rationale §4 — 단일 태그 필터.
  // 서버 `?tag=` 단일 계약(`= ANY(tags)`)에 맞춘 free-text. 검색과 동일하게
  // debounce 하며 빈 문자열 = 전체(미송신).
  const [tagFilter, setTagFilter] = useState("");
  const [debouncedTag, setDebouncedTag] = useState("");
  const { page, setPage } = usePageParam();
  // spec/2-navigation/1-workflow-list.md §2.1 + Rationale §1 — 팀 워크스페이스에 속한
  // 모든 워크플로우는 "Shared" 로 본다. 개인 워크스페이스에서는 배지를 표시하지 않는다.
  const currentWorkspace = useWorkspaceStore((s) =>
    s.workspaces.find((w) => w.id === s.currentWorkspaceId),
  );
  const currentWorkspaceId = useWorkspaceStore((s) => s.currentWorkspaceId);
  const isTeamWorkspace = currentWorkspace?.type === "team";

  // 워크스페이스를 전환하면 ownership 을 'all' 로, folderId 를 '전체'(빈 값)로
  // 리셋한다. 폴더는 워크스페이스 스코프 자원이라 이전 워크스페이스의 folderId 를
  // 그대로 두면 새 워크스페이스에서 매칭 0건인 스테일 필터가 걸린다. effect 내
  // setState 룰(react-hooks/set-state-in-effect) 을 피하려고 store subscribe
  // 콜백으로 처리 — 변경 알림은 React render 가 아닌 외부 store 의 이벤트라 정당하다.
  useEffect(() => {
    return useWorkspaceStore.subscribe((next, prev) => {
      if (next.currentWorkspaceId !== prev.currentWorkspaceId) {
        setOwnership("all");
        setFolderId("");
      }
    });
  }, []);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Debounce search. `setPage` from usePageParam changes identity whenever
  // searchParams changes, so we keep it out of this effect's deps and route
  // through a ref — otherwise setPage(1) → URL change → setPage identity flip
  // → effect re-fires → cascading 300 ms debounces.
  const setPageRef = useRef(setPage);
  useEffect(() => {
    setPageRef.current = setPage;
  }, [setPage]);
  // 확정된 값과 다를 때만 타이머를 건다. 입력이 없는데 목록을 연 지 300ms 뒤 setPage(1) 이 돌면
  // 그 `router.replace` 가 진행 중인 화면 이동을 취소하고 `?page=` 로 연 주소도 1페이지로 돌린다.
  useEffect(() => {
    if (search === debouncedSearch) return;
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPageRef.current(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search, debouncedSearch]);

  // §2.3 태그 필터도 검색과 동일하게 debounce 하고, 확정 시 page 를 리셋한다.
  useEffect(() => {
    if (tagFilter === debouncedTag) return;
    const timer = setTimeout(() => {
      setDebouncedTag(tagFilter);
      setPageRef.current(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [tagFilter, debouncedTag]);

  // Close menu on outside click
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenuId(null);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // 폴더 필터 옵션 소스 — 현재 워크스페이스 폴더 목록. 폴더가 없으면 필터 UI 비노출.
  // 폴더는 워크스페이스 스코프라 key 에 currentWorkspaceId 를 포함해 전환 시
  // 새 워크스페이스의 폴더로 refetch 되게 한다(switchWorkspace 는 캐시를 비우지 않음).
  const foldersQuery = useQuery({
    queryKey: ["folders", currentWorkspaceId],
    queryFn: () => foldersApi.list(),
  });
  const folders = foldersQuery.data ?? [];

  const workflowsQuery = useQuery<{
    items: WorkflowData[];
    total: number;
  }>({
    queryKey: [
      "workflows",
      debouncedSearch,
      filter,
      ownership,
      sortKey,
      folderId,
      debouncedTag,
      page,
    ],
    queryFn: async () => {
      const params: Record<string, string> = {
        page: String(page),
        limit: String(PAGE_SIZE),
      };
      if (debouncedSearch) params.search = debouncedSearch;
      if (filter === "active") params.status = "active";
      if (filter === "inactive") params.status = "inactive";
      // §2.4 정렬 — 기본(created) 외에는 sort/order 송신. last_run 은 backend 가
      // execution 최근 실행 시각 subquery 로 정렬한다.
      if (sortKey !== "created") {
        const opt = SORT_OPTIONS.find((o) => o.key === sortKey);
        if (opt) {
          params.sort = opt.sort;
          params.order = opt.order;
        }
      }
      // 개인 워크스페이스에서는 ownership 자체가 UI 비노출이라 `all` 로 묶인다.
      // 명시적으로 `all` 인 경우 파라미터를 보내지 않아 backend 가 기본값(전체)로 처리.
      if (isTeamWorkspace && ownership !== "all") {
        params.ownership = ownership;
      }
      // §2.3 폴더 필터 — 선택 시 `?folderId=`. 빈 값(전체)은 미송신.
      if (folderId) params.folderId = folderId;
      // §2.3 태그 필터 — 입력 시 `?tag=` 단일값. 빈 값(전체)은 미송신.
      // 검색 필터와 동일하게 trim 하지 않는다 — 공백-only 입력은 서버 `= ANY(tags)`
      // 에서 안전하게 0건으로 수렴하며, 두 텍스트 필터의 동작을 일관되게 유지한다.
      if (debouncedTag) params.tag = debouncedTag;

      const { data } = await workflowsApi.list(params);
      const { items, totalItems } = normalizePagedResponse<WorkflowData>(
        data,
        page,
      );
      return { items, total: totalItems };
    },
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      const { data } = await workflowsApi.create({
        name: t("dashboard.newWorkflowDefault"),
      });
      return data.data ?? data;
    },
    onSuccess: (workflow) => {
      // Default staleTime is 60s (providers.tsx) — without this invalidate,
      // returning to the list within that window shows stale cache.
      queryClient.invalidateQueries({ queryKey: ["workflows"] });
      router.push(buildEditorHref(slug, workflow.id));
    },
    onError: () => {
      toast.error(t("workflows.createFailed"));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => workflowsApi.delete(id),
    onSuccess: () => {
      toast.success(t("workflows.deleted"));
      queryClient.invalidateQueries({ queryKey: ["workflows"] });
      setDeleteTarget(null);
      // If we just removed the last item on a non-first page, the user would
      // otherwise see an empty page. Step back so the next refetch lands on
      // a page that still has rows.
      if (workflows.length === 1 && page > 1) {
        setPage(page - 1);
      }
    },
    onError: () => {
      toast.error(t("workflows.deleteFailed"));
    },
  });

  const duplicateMutation = useMutation({
    mutationFn: (id: string) => workflowsApi.duplicate(id),
    onSuccess: (res) => {
      toast.success(t("workflows.duplicated"));
      warnClearedRefs(res.data.data.clearedIntegrationRefs);
      queryClient.invalidateQueries({ queryKey: ["workflows"] });
    },
    onError: () => {
      toast.error(t("workflows.duplicateFailed"));
    },
  });

  const toggleActiveMutation = useMutation({
    mutationFn: ({
      id,
      isActive,
    }: {
      id: string;
      isActive: boolean;
    }) => workflowsApi.update(id, { isActive: !isActive }),
    onSuccess: () => {
      toast.success(t("workflows.activated"));
      queryClient.invalidateQueries({ queryKey: ["workflows"] });
    },
    onError: () => {
      toast.error(t("workflows.activateFailed"));
    },
  });

  const importMutation = useMutation({
    mutationFn: async (file: File) => {
      const text = await file.text();
      const json = JSON.parse(text);
      return workflowsApi.importWorkflow(json);
    },
    onSuccess: (res) => {
      toast.success(t("workflows.imported"));
      warnClearedRefs(res.data.data.clearedIntegrationRefs);
      queryClient.invalidateQueries({ queryKey: ["workflows"] });
    },
    onError: () => {
      toast.error(t("workflows.importFailed"));
    },
  });

  const handleExport = useCallback(async (workflow: WorkflowData) => {
    try {
      const { data } = await workflowsApi.exportWorkflow(workflow.id);
      const exportData = data.data ?? data;
      const blob = new Blob([JSON.stringify(exportData, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${workflow.name.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success(t("workflows.exported"));
    } catch {
      toast.error(t("workflows.exportFailed"));
    }
  }, [t]);

  const handleImportFile = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) {
        importMutation.mutate(file);
      }
      e.target.value = "";
    },
    [importMutation],
  );

  const handleMenuAction = useCallback(
    (action: string, workflow: WorkflowData) => {
      setOpenMenuId(null);
      switch (action) {
        case "edit":
          router.push(buildEditorHref(slug, workflow.id));
          break;
        case "executions":
          router.push(buildExecutionHref(slug, workflow.id));
          break;
        case "duplicate":
          duplicateMutation.mutate(workflow.id);
          break;
        case "toggle":
          toggleActiveMutation.mutate({
            id: workflow.id,
            isActive: workflow.isActive,
          });
          break;
        case "export":
          handleExport(workflow);
          break;
        case "delete":
          setDeleteTarget(workflow.id);
          break;
      }
    },
    [router, slug, duplicateMutation, toggleActiveMutation, handleExport],
  );

  const workflows = workflowsQuery.data?.items ?? [];
  const total = workflowsQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // 항목이 줄어든 뒤의 북마크 · 공유 링크처럼 `?page=` 가 범위를 넘으면 마지막 페이지로 옮긴다.
  // 그대로 두면 빈 상태만 보이고 페이지 이동 버튼이 없다. 캐시의 옛 전체 건수로 옮기지 않도록
  // 지금 페이지의 조회가 성공으로 끝난 뒤에만 본다.
  const pageOutOfRange =
    workflowsQuery.isSuccess &&
    !workflowsQuery.isFetching &&
    total > 0 &&
    page > totalPages;
  useEffect(() => {
    if (pageOutOfRange) setPageRef.current(totalPages);
  }, [pageOutOfRange, totalPages]);

  const filterButtons: { labelKey: TranslationKey; value: FilterStatus }[] = [
    { labelKey: "workflows.filter.all", value: "all" },
    { labelKey: "workflows.filter.active", value: "active" },
    { labelKey: "workflows.filter.inactive", value: "inactive" },
  ];

  const ownershipButtons: { labelKey: TranslationKey; value: Ownership }[] = [
    { labelKey: "workflows.ownership.all", value: "all" },
    { labelKey: "workflows.ownership.mine", value: "mine" },
    { labelKey: "workflows.ownership.shared", value: "shared" },
  ];

  // 비기본 정렬도 "활성 필터"로 취급한다. 그래야 정렬만 바꿔 결과가 0건일 때
  // EmptyState 가 "Create Workflow" 가 아니라 "Reset Filters" CTA 를 노출하고,
  // handleResetFilters() 의 setSortKey("created") 복귀 경로와 일관된다.
  const hasActiveFilters =
    !!debouncedSearch ||
    filter !== "all" ||
    sortKey !== "created" ||
    folderId !== "" ||
    !!debouncedTag ||
    (isTeamWorkspace && ownership !== "all");

  function handleResetFilters() {
    setSearch("");
    setFilter("all");
    setOwnership("all");
    setSortKey("created");
    setFolderId("");
    setTagFilter("");
    setDebouncedTag("");
    setPage(1);
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-bold">{t("workflows.title")}</h1>
        <div className="flex gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            className="hidden"
            onChange={handleImportFile}
          />
          <RoleGate minRole="editor">
            <Button
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              disabled={importMutation.isPending}
            >
              <Upload className="mr-2 h-4 w-4" />
              {t("workflows.importWorkflow")}
            </Button>
            <Button
              onClick={() => createMutation.mutate()}
              disabled={createMutation.isPending}
            >
              <Plus className="mr-2 h-4 w-4" />
              {t("workflows.new")}
            </Button>
          </RoleGate>
        </div>
      </div>

      {/* Search & Filter */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[hsl(var(--muted-foreground))]" />
          <Input
            placeholder={t("workflows.searchPlaceholder")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>
        <div className="flex gap-1">
          {filterButtons.map((fb) => (
            <Button
              key={fb.value}
              variant={filter === fb.value ? "default" : "outline"}
              size="sm"
              onClick={() => {
                setFilter(fb.value);
                setPage(1);
              }}
            >
              {t(fb.labelKey)}
            </Button>
          ))}
        </div>
        <div className="w-44">
          <NativeSelect
            aria-label={t("workflows.sort.aria")}
            value={sortKey}
            onChange={(e) => {
              setSortKey(e.target.value as SortKey);
              setPage(1);
            }}
            data-testid="workflow-sort"
          >
            {SORT_OPTIONS.map((o) => (
              <option key={o.key} value={o.key}>
                {t(o.labelKey)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="relative w-44">
          <Tag
            className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[hsl(var(--muted-foreground))]"
            aria-hidden
          />
          <Input
            aria-label={t("workflows.tagFilter.aria")}
            placeholder={t("workflows.tagFilter.placeholder")}
            value={tagFilter}
            onChange={(e) => setTagFilter(e.target.value)}
            className="pl-9"
            data-testid="workflow-tag-filter"
          />
        </div>
        {folders.length > 0 && (
          <div className="w-44">
            <NativeSelect
              aria-label={t("workflows.folderFilter.aria")}
              value={folderId}
              onChange={(e) => {
                setFolderId(e.target.value);
                setPage(1);
              }}
              data-testid="workflow-folder-filter"
            >
              <option value="">{t("workflows.folderFilter.all")}</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
        {isTeamWorkspace && (
          <div
            className="flex gap-1"
            role="group"
            aria-label={t("workflows.ownership.aria")}
          >
            {ownershipButtons.map((ob) => (
              <Button
                key={ob.value}
                variant={ownership === ob.value ? "default" : "outline"}
                size="sm"
                onClick={() => {
                  setOwnership(ob.value);
                  setPage(1);
                }}
              >
                {t(ob.labelKey)}
              </Button>
            ))}
          </div>
        )}
      </div>

      {/* Workflow List */}
      {workflowsQuery.isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div
              key={i}
              className="h-14 animate-pulse rounded bg-[hsl(var(--muted))]"
            />
          ))}
        </div>
      ) : !workflows.length ? (
        <EmptyState
          icon={Workflow}
          title={t("workflows.noneFound")}
          description={
            hasActiveFilters
              ? t("workflows.adjustFiltersHint")
              : t("workflows.firstWorkflowHint")
          }
          action={
            hasActiveFilters ? (
              <Button variant="outline" onClick={handleResetFilters}>
                {t("workflows.resetFilters")}
              </Button>
            ) : (
              <Button
                onClick={() => createMutation.mutate()}
                disabled={createMutation.isPending}
              >
                <Plus className="mr-2 h-4 w-4" />
                {t("workflows.createWorkflow")}
              </Button>
            )
          }
        />
      ) : (
        <>
          <div className="rounded-md border border-[hsl(var(--border))]">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[hsl(var(--border))] bg-[hsl(var(--muted))]">
                  <th className="px-4 py-3 text-left font-medium">{t("common.status")}</th>
                  <th className="px-4 py-3 text-left font-medium">{t("common.name")}</th>
                  <th className="px-4 py-3 text-left font-medium">{t("workflows.tags")}</th>
                  <th className="px-4 py-3 text-left font-medium">
                    {t("workflows.lastUpdated")}
                  </th>
                  <th className="px-4 py-3 text-right font-medium">{t("common.actions")}</th>
                </tr>
              </thead>
              <tbody>
                {workflows.map((workflow) => (
                  <tr
                    key={workflow.id}
                    className="border-b border-[hsl(var(--border))] last:border-b-0 hover:bg-[hsl(var(--muted))/0.5]"
                  >
                    <td className="px-4 py-3">
                      <button
                        className={cn(
                          "relative inline-flex h-5 w-9 items-center rounded-full transition-colors",
                          workflow.isActive ? "bg-emerald-500" : "bg-gray-300",
                        )}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleActiveMutation.mutate({ id: workflow.id, isActive: workflow.isActive });
                        }}
                        title={workflow.isActive ? t("workflows.actions.deactivate") : t("workflows.actions.activate")}
                      >
                        <span
                          className={cn(
                            "inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform",
                            workflow.isActive ? "translate-x-[18px]" : "translate-x-[3px]",
                          )}
                        />
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <button
                          className="font-medium hover:underline text-left"
                          onClick={() =>
                            router.push(buildEditorHref(slug, workflow.id))
                          }
                        >
                          {workflow.name}
                        </button>
                        {isTeamWorkspace && (
                          <Badge
                            variant="outline"
                            className="gap-1"
                            aria-label={t("workflows.teamBadgeAria")}
                          >
                            <Users className="h-3 w-3" aria-hidden />
                            {t("workflows.teamBadge")}
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {workflow.tags?.map((tag) => (
                          <Badge key={tag} variant="outline">
                            {tag}
                          </Badge>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-[hsl(var(--muted-foreground))]">
                      {timeAgo(
                        (workflow as WorkflowData & { updatedAt?: string })
                          .updatedAt ?? new Date().toISOString(),
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="relative inline-block" ref={openMenuId === workflow.id ? menuRef : undefined}>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() =>
                            setOpenMenuId(
                              openMenuId === workflow.id
                                ? null
                                : workflow.id,
                            )
                          }
                          aria-label={t("common.aria.moreOptions")}
                          aria-haspopup="menu"
                          aria-expanded={openMenuId === workflow.id}
                        >
                          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                        </Button>
                        {openMenuId === workflow.id && (
                          <div className="absolute right-0 top-full z-50 mt-1 w-48 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--popover))] py-1 shadow-lg">
                            <button
                              className="flex w-full items-center gap-2 px-3 py-2 text-sm hover:bg-[hsl(var(--accent))]"
                              onClick={() =>
                                handleMenuAction("edit", workflow)
                              }
                            >
                              <Pencil className="h-4 w-4" /> {t("common.edit")}
                            </button>
                            <button
                              className="flex w-full items-center gap-2 px-3 py-2 text-sm hover:bg-[hsl(var(--accent))]"
                              onClick={() =>
                                handleMenuAction("executions", workflow)
                              }
                            >
                              <History className="h-4 w-4" /> {t("workflows.executionHistory")}
                            </button>
                            <button
                              className="flex w-full items-center gap-2 px-3 py-2 text-sm hover:bg-[hsl(var(--accent))]"
                              onClick={() =>
                                handleMenuAction("duplicate", workflow)
                              }
                            >
                              <Copy className="h-4 w-4" /> {t("workflows.actions.duplicate")}
                            </button>
                            <button
                              className="flex w-full items-center gap-2 px-3 py-2 text-sm hover:bg-[hsl(var(--accent))]"
                              onClick={() =>
                                handleMenuAction("export", workflow)
                              }
                            >
                              <Download className="h-4 w-4" /> {t("workflows.actions.export")}
                            </button>
                            <button
                              className="flex w-full items-center gap-2 px-3 py-2 text-sm hover:bg-[hsl(var(--accent))]"
                              onClick={() =>
                                handleMenuAction("toggle", workflow)
                              }
                            >
                              <ToggleLeft className="h-4 w-4" />
                              {workflow.isActive ? t("workflows.actions.deactivate") : t("workflows.actions.activate")}
                            </button>
                            <button
                              className="flex w-full items-center gap-2 px-3 py-2 text-sm text-[hsl(var(--destructive))] hover:bg-[hsl(var(--accent))]"
                              onClick={() =>
                                handleMenuAction("delete", workflow)
                              }
                            >
                              <Trash2 className="h-4 w-4" /> {t("common.delete")}
                            </button>
                          </div>
                        )}
                      </div>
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

      {/* Delete Confirmation Dialog */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="w-full max-w-sm rounded-lg bg-[hsl(var(--background))] p-6 shadow-lg border border-[hsl(var(--border))]">
            <h3 className="text-lg font-semibold mb-2">{t("workflows.deleteDialog.title")}</h3>
            <p className="text-sm text-[hsl(var(--muted-foreground))] mb-6">
              {t("workflows.deleteDialog.message")}
            </p>
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setDeleteTarget(null)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                variant="destructive"
                onClick={() => deleteMutation.mutate(deleteTarget)}
                disabled={deleteMutation.isPending}
              >
                {deleteMutation.isPending ? t("workflows.deleting") : t("common.delete")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
