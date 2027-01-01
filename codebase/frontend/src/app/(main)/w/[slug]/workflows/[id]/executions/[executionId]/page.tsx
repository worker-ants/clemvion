"use client";

import { useState, use, useMemo, useEffect, useCallback, useRef } from "react";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  CheckCircle,
  XCircle,
  Loader2,
  PauseCircle,
  Clock,
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
  Ban,
} from "lucide-react";
import {
  executionsApi,
  type ExecutionData,
  type ExecutionChainItem,
  type NodeExecutionData,
} from "@/lib/api/executions";
import { workflowsApi } from "@/lib/api/workflows";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
import { RotateCcw, ChevronDown as ChevronDownIcon } from "lucide-react";
import Link from "next/link";
import { ReRunModal } from "@/components/executions/rerun-modal";
import { StopExecutionButton } from "@/components/executions/stop-execution-button";
import { canReRun } from "@/lib/executions/can-rerun";
import { canStopExecution } from "@/lib/executions/can-stop";
import { useAuthStore } from "@/lib/stores/auth-store";
import { selectCurrentRole, useWorkspaceStore } from "@/lib/stores/workspace-store";
import { formatDate } from "@/lib/utils/date";
import { cn } from "@/lib/utils/cn";
import {
  STATUS_ICON,
  STATUS_BADGE_VARIANT,
  getStatusLabel,
  formatDuration,
} from "@/lib/utils/execution-status";
import { useLocale, useT } from "@/lib/i18n";
import { translateNodeError } from "@/lib/i18n/backend-labels";
import { extractNodeErrorCode } from "@/lib/websocket/execution-event-payload";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { buildExecutionHref } from "@/lib/workspace/href";
import { getNodeDefinition } from "@/lib/node-definitions";
import { useNodeDefinitionsSettled } from "@/lib/node-definitions/use-node-definitions-settled";
// V-05 — 실행 상세 노드 패널은 에디터 run-results 의 ResultDetail 을 그대로 재사용해
// Preview/Input/Output/Config/LLM Usage/Response/Request/References/Error 서브탭과
// live waiting 상호작용(내부 useExecutionInteractionCommands)을 한 컴포넌트로 통일한다
// (spec/2-navigation/14-execution-history.md §3.3/§3.4).
import { ResultDetail } from "@/components/editor/run-results/result-detail";
import { useResultDetailWaiting } from "@/components/editor/run-results/use-result-detail-waiting";
import type { NodeResult } from "@/lib/stores/execution-store";
import {
  isFinishedResult,
  isWaitingRowSelected,
  selectAwaitingLastTurnRetry,
  useExecutionStore,
} from "@/lib/stores/execution-store";
import { useExecutionEvents } from "@/lib/websocket/use-execution-events";
import { applyExecutionSnapshot } from "@/lib/websocket/apply-execution-snapshot";
import {
  EXECUTION_POLL_INTERVAL_MS,
  nextExecutionRefetchInterval,
} from "@/lib/websocket/execution-polling-policy";

function NodeStatusIcon({ status }: { status: string }) {
  switch (status) {
    case "running":
      return <Loader2 className="h-4 w-4 animate-spin text-blue-500" />;
    case "completed":
      return <CheckCircle className="h-4 w-4 text-green-500" />;
    case "failed":
      return <XCircle className="h-4 w-4 text-red-500" />;
    case "waiting_for_input":
      return <PauseCircle className="h-4 w-4 text-amber-500" />;
    case "cancelled":
      return <Ban className="h-4 w-4 text-gray-400" />;
    default:
      return <Clock className="h-4 w-4 text-gray-400" />;
  }
}

export default function ExecutionDetailPage({
  params,
}: {
  params: Promise<{ id: string; executionId: string }>;
}) {
  const t = useT();
  const locale = useLocale();
  const slug = useWorkspaceSlug();
  const { id: workflowId, executionId } = use(params);
  const router = useRouter();

  // Reset store when switching between executions so stale waiting/conversation
  // state from a previously viewed execution doesn't bleed into this one.
  // 이 페이지의 상시 폴링(아래 executionQuery)과 WS 스냅샷이 다시 채운다.
  const resetStore = useExecutionStore((s) => s.reset);
  const viewedExecutionIdRef = useRef<string | null>(null);
  // 다음 응답을 내용이 같아도 다시 넣어야 하는지. 보낸 명령이 실패했거나 노드 정의가 늦게 왔을 때다. 아래 재반영
  // effect 가 쓰고 비운다.
  const reapplyNextResponseRef = useRef(false);
  useEffect(() => {
    resetStore();
    viewedExecutionIdRef.current = executionId;
    reapplyNextResponseRef.current = false;
  }, [executionId, resetStore]);
  const handleCommandFailed = useCallback(() => {
    // 앞서 본 실행의 실패 응답은 다른 실행으로 옮긴 뒤에 올 수 있다. 지금 화면에는 쓰지 않는다.
    if (viewedExecutionIdRef.current === executionId) {
      reapplyNextResponseRef.current = true;
    }
  }, [executionId]);

  // 대화 노드인지는 노드 정의에서 읽으므로 정의를 받은 뒤에 이벤트와 스냅샷을 store 에 넣는다
  // (CLE-EXEC-PREVIEW-STORE). 요약 카드와 노드 목록은 REST 응답을 바로 쓰므로 기다리지 않는다.
  const { settled: definitionsSettled, arrivedLate: definitionsArrivedLate } =
    useNodeDefinitionsSettled();

  // WebSocket 실행 이벤트를 구독한다. 구독 직후 오는 스냅샷이 대기 상태를 store 에 채우므로
  // 대기 이벤트가 나간 뒤에 페이지를 열어도 대기 UI 가 보인다. REST 폴링은 이 훅이 아니라
  // 아래 executionQuery 가 한다(이 페이지는 실시간 경로와 관계없이 늘 폴링한다).
  useExecutionEvents({ executionId: definitionsSettled ? executionId : null });

  const workflowQuery = useQuery({
    queryKey: ["workflow", workflowId],
    queryFn: async () => {
      const { data } = await workflowsApi.get(workflowId);
      return data.data ?? data;
    },
  });

  // 실행 상세 화면의 상시 REST 폴링(CLE-EXEC-RUN). 요약 카드 · 노드 목록이 이 응답을 쓰고,
  // 아래 effect 가 같은 응답을 store 에도 넣는다. 종결 상태가 오면 멈추고 대기 중에는 계속
  // 받는다(정책은 `execution-polling-policy.ts`). 끝난 실행의 마지막 턴을 재시도하면(이 화면 · 다른 화면)
  // store 의 재시도 대기를 보고 다시 켠다. 받아 둔 응답은 재시도 전의 것이라 그것만으로는 켜지지 않는다.
  const queryClient = useQueryClient();
  const awaitingLastTurnRetry = useExecutionStore(selectAwaitingLastTurnRetry);
  const executionQuery = useQuery<ExecutionData>({
    queryKey: ["execution", executionId],
    queryFn: () => executionsApi.getById(executionId),
    refetchInterval: (query) =>
      awaitingLastTurnRetry
        ? EXECUTION_POLL_INTERVAL_MS
        : nextExecutionRefetchInterval(
            query.state.data,
            EXECUTION_POLL_INTERVAL_MS,
          ),
  });

  // REST 응답도 WS 스냅샷과 같은 applyExecutionSnapshot 으로 store 에 넣어 WS 가 끊겨도 대기 UI 가
  // 갱신되게 한다. 에디터 폴링과 달리 늦은 응답을 거르지 않는다. 그 이유는
  // `execution-polling-policy.ts` 모듈 설명에 있다.
  useEffect(() => {
    if (definitionsSettled && executionQuery.data) {
      applyExecutionSnapshot(executionQuery.data);
    }
  }, [definitionsSettled, executionQuery.data]);

  // 명령이 실패하면 서버의 입력 대기는 보내기 전과 같다. React Query 는 내용이 같은 응답에 이전 객체를 그대로 주므로
  // 위 effect 가 돌지 않아 먼저 내린 버튼이 돌아오지 않는다. 그래서 실패한 뒤 처음 받은 응답은 한 번 다시
  // 넣는다(CLE-T-D03HBD). 응답마다 넣으면 성공한 제출 뒤에 늦게 온 같은 응답이 이미 낸 폼을 다시 띄운다. 제출이
  // 실패한 폼 · 카드는 명령 훅이 바로 되살리므로 여기 오지 않는다(CLE-T-RVMRYB).
  useEffect(() => {
    if (!definitionsSettled || !executionQuery.data) return;
    if (!reapplyNextResponseRef.current) return;
    reapplyNextResponseRef.current = false;
    applyExecutionSnapshot(executionQuery.data);
  }, [definitionsSettled, executionQuery.data, executionQuery.dataUpdatedAt]);

  // 기다리는 한도를 넘겨 정의가 오면 그사이 정의 없이 넣은 응답에는 대화 표시가 빠져 있다. 끝난 실행은 폴링도
  // 멈췄으므로 한 번 새로 받아 다시 넣는다. 받아 둔 응답은 그사이 낸 제출보다 오래됐을 수 있어 쓰지 않는다. 새로 받는
  // 동안 제출하면 낸 폼이 잠깐 다시 뜰 수 있다. 그때는 실행이 진행 중이라 다음 폴링 응답이 내린다.
  const refetchExecution = executionQuery.refetch;
  useEffect(() => {
    if (!definitionsArrivedLate) return;
    reapplyNextResponseRef.current = true;
    void refetchExecution();
  }, [definitionsArrivedLate, refetchExecution]);

  // Fetch adjacent executions for prev/next navigation
  const adjacentQuery = useQuery({
    queryKey: ["executions-adjacent", workflowId, executionId],
    queryFn: async () => {
      const responseData = await executionsApi.getByWorkflow(workflowId, {
        limit: 100,
        sort: "started_at",
        order: "desc",
      });
      const items = responseData.data ?? [];
      const currentIndex = items.findIndex(
        (e: { id: string }) => e.id === executionId,
      );
      if (currentIndex === -1) return { prev: null, next: null };
      return {
        prev: currentIndex < items.length - 1 ? items[currentIndex + 1]?.id : null,
        next: currentIndex > 0 ? items[currentIndex - 1]?.id : null,
      };
    },
  });

  const execution = executionQuery.data;

  // 중지한 결과를 다음 폴링까지 기다리지 않고 바로 다시 받는다.
  const handleStopped = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["execution", executionId] });
  }, [queryClient, executionId]);

  // Re-run 진입점 (spec/5-system/13-replay-rerun.md §10.1 / §10.3).
  const [rerunOpen, setRerunOpen] = useState(false);
  const currentUserId = useAuthStore((s) => s.user?.id ?? null);
  const currentRole = useWorkspaceStore(selectCurrentRole);
  const allowReRun = canReRun(
    { id: currentUserId, role: currentRole },
    { executedBy: execution?.executedBy ?? null },
  );

  // Re-run chain (spec §8.2). re-run 이거나 본 실행이 chain root 일 수 있으므로
  // 항상 조회하되, 단일 실행(길이 1)이면 badge/dropdown 둘 다 숨긴다.
  const chainQuery = useQuery<ExecutionChainItem[]>({
    queryKey: ["execution-chain", executionId],
    queryFn: () => executionsApi.getChain(executionId),
  });
  const chain = useMemo(() => chainQuery.data ?? [], [chainQuery.data]);

  // chain "n" — started_at ASC chain 에서 root(reRunOf==null) 를 제외한 재실행
  // 목록 중 본 실행의 1-based 위치. (chain 은 백엔드가 ASC 정렬해 반환하지만
  // 방어적으로 다시 정렬한다.)
  const sortedChain = useMemo(
    () =>
      [...chain].sort(
        (a, b) =>
          new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime(),
      ),
    [chain],
  );
  const chainIndex = useMemo(() => {
    // root(reRunOf==null) 는 "원본" 이므로 n 계산에서 제외하고, 남은 재실행만
    // started_at ASC 로 셈한다. 첫 재실행이 n=1 이 되도록 findIndex(0-based) 에
    // +1 한다. 본 실행이 재실행 목록에 없으면(=root) null → badge 미표시.
    const reRuns = sortedChain.filter((e) => e.reRunOf != null);
    const pos = reRuns.findIndex((e) => e.id === executionId);
    return pos >= 0 ? pos + 1 : null;
  }, [sortedChain, executionId]);

  const nodeExecutions = execution?.nodeExecutions;

  const sortedNodeExecutions = useMemo(() => {
    if (!nodeExecutions) return [];
    return [...nodeExecutions]
      .filter((ne) => ne.status !== "skipped")
      .sort(
        (a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime(),
      );
  }, [nodeExecutions]);

  const completedCount = sortedNodeExecutions.filter(
    (ne) => ne.status === "completed",
  ).length;
  const failedCount = sortedNodeExecutions.filter(
    (ne) => ne.status === "failed",
  ).length;
  const totalCount = sortedNodeExecutions.length;

  if (executionQuery.isLoading) {
    return (
      <div className="space-y-6">
        <div className="h-8 w-48 animate-pulse rounded bg-[hsl(var(--muted))]" />
        <div className="h-32 animate-pulse rounded bg-[hsl(var(--muted))]" />
        <div className="h-64 animate-pulse rounded bg-[hsl(var(--muted))]" />
      </div>
    );
  }

  if (executionQuery.isError) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-[hsl(var(--muted-foreground))]">
        <p>{t("executions.loadDetailFailed")}</p>
        <Button
          variant="outline"
          className="mt-4"
          onClick={() => router.push(buildExecutionHref(slug, workflowId))}
        >
          {t("executions.backToExecutions")}
        </Button>
      </div>
    );
  }

  if (!execution) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-[hsl(var(--muted-foreground))]">
        <p>{t("executions.executionNotFound")}</p>
        <Button
          variant="outline"
          className="mt-4"
          onClick={() => router.push(buildExecutionHref(slug, workflowId))}
        >
          {t("executions.backToExecutions")}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            onClick={() =>
              router.push(buildExecutionHref(slug, workflowId))
            }
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <h1 className="text-2xl font-bold">
            {t("executions.detailHeader", {
              name: workflowQuery.data?.name ?? t("executions.defaultName"),
            })}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!adjacentQuery.data?.prev}
            onClick={() =>
              adjacentQuery.data?.prev &&
              router.push(
                buildExecutionHref(slug, workflowId, adjacentQuery.data.prev),
              )
            }
          >
            <ChevronLeftIcon className="mr-1 h-4 w-4" />
            {t("executions.prev")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!adjacentQuery.data?.next}
            onClick={() =>
              adjacentQuery.data?.next &&
              router.push(
                buildExecutionHref(slug, workflowId, adjacentQuery.data.next),
              )
            }
          >
            {t("executions.nextBtn")}
            <ChevronRightIcon className="ml-1 h-4 w-4" />
          </Button>
          {(canStopExecution(execution) || awaitingLastTurnRetry) && (
            <StopExecutionButton
              executionId={executionId}
              onStopped={handleStopped}
            />
          )}
          {/* Re-run 진입점 (spec §10.1) — 권한 미충족 시 disabled + tooltip. */}
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                {/* span wrapper: disabled button 은 hover 이벤트를 발생시키지
                    않아 tooltip 이 안 뜨므로 감싼다. */}
                <span className="inline-flex">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!allowReRun}
                    onClick={() => setRerunOpen(true)}
                  >
                    <RotateCcw className="mr-1 h-4 w-4" />
                    {t("history.actions.rerun")}
                  </Button>
                </span>
              </TooltipTrigger>
              {!allowReRun && (
                <TooltipContent>
                  {t("history.rerun.permissionDenied")}
                </TooltipContent>
              )}
            </Tooltip>
          </TooltipProvider>
        </div>
      </div>

      {/* Summary Card */}
      <div
        className={cn(
          "rounded-lg border p-4",
          execution.status === "failed"
            ? "border-[hsl(var(--destructive))] bg-[hsl(var(--destructive))/0.05]"
            : "border-[hsl(var(--border))]",
        )}
      >
        <div className="flex items-center gap-3 mb-2">
          <span className="text-xl">{STATUS_ICON[execution.status] ?? "\u2753"}</span>
          <Badge variant={STATUS_BADGE_VARIANT[execution.status] ?? "outline"} className="text-sm">
            {getStatusLabel(execution.status)}
          </Badge>
        </div>
        <div className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3 lg:grid-cols-5">
          <div>
            <span className="text-[hsl(var(--muted-foreground))]">{t("executions.summaryStarted")}</span>
            <p className="font-medium">{formatDate(execution.startedAt, "datetime")}</p>
          </div>
          <div>
            <span className="text-[hsl(var(--muted-foreground))]">{t("executions.summaryFinished")}</span>
            <p className="font-medium">
              {execution.finishedAt
                ? formatDate(execution.finishedAt, "datetime")
                : "\u2014"}
            </p>
          </div>
          <div>
            <span className="text-[hsl(var(--muted-foreground))]">{t("executions.summaryDuration")}</span>
            <p className="font-medium">{formatDuration(execution.activeRunningMs)}</p>
          </div>
          <div>
            <span className="text-[hsl(var(--muted-foreground))]">{t("executions.summaryElapsed")}</span>
            <p className="font-medium">{formatDuration(execution.durationMs)}</p>
          </div>
          <div>
            <span className="text-[hsl(var(--muted-foreground))]">{t("executions.summaryNodes")}</span>
            <p className="font-medium">
              {t("executions.completedSummary", { completed: completedCount, total: totalCount })}
              {failedCount > 0 && (
                <span className="text-[hsl(var(--destructive))]">
                  {t("executions.failedSuffix", { count: failedCount })}
                </span>
              )}
            </p>
          </div>
        </div>
        {execution.status === "failed" && execution.error?.message && (
          <div className="mt-3 rounded-md bg-[hsl(var(--destructive))/0.1] p-3 text-sm text-[hsl(var(--destructive))]">
            <strong>{t("executions.errorHeading")}</strong>{" "}
            {translateNodeError(execution.error.code, execution.error.message, locale)}
          </div>
        )}

        {/* Chain 표시 (spec §10.3) — re-run 이거나 chain 길이 ≥2 일 때. */}
        {(execution.reRunOf != null || chain.length >= 2) && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[hsl(var(--border))] pt-3 text-sm">
            {execution.reRunOf != null && (
              <>
                <Badge variant="outline" className="font-mono">
                  📎 {t("history.rerun.chainBadge", { n: chainIndex ?? 1 })}
                  {execution.dryRun &&
                    ` · ${t("history.rerun.chainBadgeDryRun")}`}
                </Badge>
                <span className="text-[hsl(var(--muted-foreground))]">
                  {t("history.rerun.chainOrigin")}:{" "}
                  <Link
                    href={buildExecutionHref(slug, workflowId, execution.reRunOf)}
                    className="font-mono text-[hsl(var(--primary))] hover:underline"
                  >
                    #{execution.reRunOf}
                  </Link>
                </span>
              </>
            )}
            {chain.length >= 2 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="sm" className="ml-auto">
                    {t("history.rerun.viewChain", { count: chain.length })}
                    <ChevronDownIcon className="ml-1 h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="max-w-[20rem]">
                  {sortedChain.map((item) => (
                    <DropdownMenuItem key={item.id} asChild>
                      <Link
                        href={buildExecutionHref(slug, workflowId, item.id)}
                        className="flex items-center gap-2"
                      >
                        <span className="font-mono text-xs">#{item.id}</span>
                        <span className="text-xs text-[hsl(var(--muted-foreground))]">
                          {formatDate(item.startedAt, "datetime")}
                        </span>
                        <Badge variant="outline" className="ml-auto text-[10px]">
                          {item.status}
                        </Badge>
                        {item.dryRun && (
                          <Badge variant="outline" className="text-[10px]">
                            {t("history.rerun.chainBadgeDryRun")}
                          </Badge>
                        )}
                      </Link>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
      </div>

      {/* Node Results */}
      <NodeResultsTab
        executionId={executionId}
        nodeExecutions={sortedNodeExecutions}
        executionDryRun={execution.dryRun === true}
        onCommandFailed={handleCommandFailed}
      />

      {/* Re-run 모달 (spec §10.2) — 두 진입점이 공유한다. */}
      <ReRunModal
        original={{
          id: execution.id,
          workflowId: execution.workflowId,
          status: execution.status,
          startedAt: execution.startedAt,
          inputData: execution.inputData,
        }}
        open={rerunOpen}
        onClose={() => setRerunOpen(false)}
      />
    </div>
  );
}

function toNodeResult(ne: NodeExecutionData): NodeResult {
  const def = getNodeDefinition(ne.node?.type ?? "");
  return {
    nodeId: ne.nodeId,
    nodeExecutionId: ne.id,
    nodeLabel: ne.node?.label ?? ne.nodeId,
    nodeType: ne.node?.type ?? "",
    nodeCategory: def?.category ?? "unknown",
    status: ne.status,
    duration: ne.durationMs ?? undefined,
    // ResultDetail 의 Input 탭은 result.inputData 를, 헤더 시작 시각은
    // result.startedAt 을 읽는다 — 매핑을 빠뜨리면 Input 탭이 영구 "로드 중"
    // placeholder 로만 뜨고 헤더 시작 시각이 사라진다(§3.3 Input 서브탭 위반).
    startedAt: ne.startedAt,
    error: ne.error?.message,
    errorCode: extractNodeErrorCode(ne.error, ne.outputData),
    inputData: ne.inputData,
    outputData: ne.outputData,
  };
}

function NodeResultsTab({
  executionId,
  nodeExecutions,
  executionDryRun,
  onCommandFailed,
}: {
  executionId: string;
  nodeExecutions: NodeExecutionData[];
  executionDryRun: boolean;
  onCommandFailed: () => void;
}) {
  // 고른 노드 실행 행의 ID. 대기하는 노드를 자동으로 고를 때는 노드 ID 이고 그 노드의 마지막 행을 뜻한다. 반복과 재시도는
  // 한 노드에 행을 여럿 만든다.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Tracks which conversation message (if any) the user drilled into via
  // Preview. `null` = node-level view (whole conversation). ResultDetail 이
  // 이 인덱스를 받아 메시지 레벨(Response/Request/LLM Usage) 탭으로 전환한다.
  const [selectedMsgIndex, setSelectedMsgIndex] = useState<number | null>(null);
  // Tracks which waiting row we've already auto-selected, so a new waiting row
  // (e.g. after resumption into a new waiting node) moves the selection once
  // without fighting manual clicks.
  const [lastAutoSelected, setLastAutoSelected] = useState<{
    nodeId: string;
    rowId: string | undefined;
  } | null>(null);

  // Waiting-state selectors — populated by useExecutionEvents when the
  // execution (live or already persisted) is in `waiting_for_input`.
  const waitingNodeId = useExecutionStore((s) => s.waitingNodeId);
  // ResultDetail 의 store 파생 입력(waiting selector·resume 콜백·pendingFormToolCallId)
  // 을 에디터 Run Results 드로어와 공용 hook 으로 단일화(V-05 후속). 타입별 대기
  // 플래그는 isSelectedWaiting(고른 행이 대기하는 행인지, `isWaitingRowSelected`)에
  // 의존하므로 deriveFlags 로 계산한다.
  const {
    waitingFormConfig,
    waitingButtonConfig,
    waitingConversationConfig,
    conversationMessages,
    isWaitingAiResponse,
    pendingFormToolCallId,
    promptRender,
    resumeFromForm,
    resumeFromAiRenderForm,
    resumeFromButtons,
    resumeFromConversation,
    resumeFromSopConfirmation,
    deriveFlags,
  } = useResultDetailWaiting();

  // Derived-state pattern (not an effect): when a newly-surfaced waiting row
  // differs from the one we previously auto-selected, move the selection once.
  // The user can still click away freely afterwards.
  const waitingNodeLastRow = nodeExecutions.findLast(
    (ne) => ne.nodeId === waitingNodeId,
  );
  // 끝난 행은 대기하는 행이 아니다. 대기 이벤트가 행보다 먼저 오면 같은 노드의 앞 행만 있을 수 있다.
  const waitingRowId = isFinishedResult(waitingNodeLastRow)
    ? undefined
    : waitingNodeLastRow?.id;
  if (
    waitingNodeId &&
    (lastAutoSelected?.nodeId !== waitingNodeId ||
      (waitingRowId && lastAutoSelected.rowId !== waitingRowId))
  ) {
    setLastAutoSelected({ nodeId: waitingNodeId, rowId: waitingRowId });
    // 뒤늦게 온 행은 이미 고른 그 행이다. 그사이 사용자가 고른 것을 바꾸지 않는다.
    const isLateRow =
      lastAutoSelected?.nodeId === waitingNodeId && !lastAutoSelected.rowId;
    if (!isLateRow) {
      setSelectedId(waitingNodeId);
      setSelectedMsgIndex(null);
    }
  }

  const selectedNode = useMemo(
    () =>
      nodeExecutions.find((ne) => ne.id === selectedId) ??
      nodeExecutions.findLast((ne) => ne.nodeId === selectedId) ??
      null,
    [selectedId, nodeExecutions],
  );

  const selectedNodeResult = useMemo(() => {
    if (!selectedNode) return null;
    return toNodeResult(selectedNode);
  }, [selectedNode]);

  const isSelectedWaiting = isWaitingRowSelected(
    selectedId,
    selectedNode,
    waitingNodeId,
  );
  // 타입별 대기 플래그(ai_form_render 뉘앙스 포함)는 공용 hook 의 deriveFlags 단일 정의.
  const { isWaitingForm, isWaitingButtons, isWaitingConversation } =
    deriveFlags(isSelectedWaiting);

  const t = useT();

  if (!nodeExecutions.length) {
    return (
      <p className="py-8 text-center text-[hsl(var(--muted-foreground))]">
        {t("executions.noNodeExecutions")}
      </p>
    );
  }

  return (
    <div className="flex gap-4 min-h-[400px]">
      {/* Left: Node List */}
      <div className="w-[240px] shrink-0 rounded-md border border-[hsl(var(--border))] overflow-y-auto">
        <div className="px-3 py-2 text-xs font-medium text-[hsl(var(--muted-foreground))] border-b border-[hsl(var(--border))]">
          {t("executions.nodesPanelTitle")}
        </div>
        {nodeExecutions.map((ne) => (
          <button
            key={ne.id}
            type="button"
            className={cn(
              "flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors",
              selectedNode?.id === ne.id
                ? "bg-[hsl(var(--accent))]"
                : "hover:bg-[hsl(var(--accent))/0.5]",
            )}
            onClick={() => {
              setSelectedId(ne.id);
              // 노드 전환 시 메시지 레벨 선택만 초기화 — ResultDetail 이 activeTab 은
              // 노드 변경마다 자체 리셋한다(에러면 Error, 아니면 Preview).
              setSelectedMsgIndex(null);
            }}
          >
            <NodeStatusIcon status={ne.status} />
            <span className="flex-1 truncate">
              {ne.node?.label ?? ne.nodeId}
            </span>
            {/* spec/conventions/conversation-thread.md §9.12 — 노드 발생 시각(절대) + 소요시간 */}
            <span className="flex shrink-0 flex-col items-end text-[10px] text-[hsl(var(--muted-foreground))]">
              {ne.startedAt && <span>{formatDate(ne.startedAt, "time-seconds")}</span>}
              <span>{formatDuration(ne.durationMs)}</span>
            </span>
          </button>
        ))}
      </div>

      {/* Right: Node Detail — 에디터 run-results 의 ResultDetail 을 그대로 재사용
          (V-05). 헤더(label/type/status/duration + dry-run 배지)·서브탭
          (Preview/Input/Output/Config/LLM Usage/Response/Request/References/Error)·
          완결 대화 인스펙터·BackgroundRunSection·live waiting 상호작용(내부
          useExecutionInteractionCommands)을 한 컴포넌트가 담당한다. null result 시
          "Select a node to view details" placeholder 를 자체 렌더. */}
      <div className="flex-1 rounded-md border border-[hsl(var(--border))] overflow-hidden">
        <ResultDetail
          result={selectedNodeResult}
          executionDryRun={executionDryRun}
          isWaitingForm={isWaitingForm}
          formConfig={waitingFormConfig}
          isWaitingButtons={isWaitingButtons}
          buttonConfig={waitingButtonConfig}
          isWaitingConversation={isWaitingConversation}
          conversationConfig={waitingConversationConfig}
          conversationMessages={conversationMessages}
          selectedConversationItemIndex={selectedMsgIndex}
          isWaitingAiResponse={isWaitingAiResponse}
          executionId={executionId}
          onFormSubmit={resumeFromForm}
          onAiRenderFormSubmit={resumeFromAiRenderForm}
          onSopConfirmationRespond={resumeFromSopConfirmation}
          pendingFormToolCallId={pendingFormToolCallId}
          promptRender={promptRender}
          onButtonClick={resumeFromButtons}
          onConversationEnd={resumeFromConversation}
          onCommandFailed={onCommandFailed}
          onSelectConversationItem={setSelectedMsgIndex}
        />
      </div>
    </div>
  );
}
