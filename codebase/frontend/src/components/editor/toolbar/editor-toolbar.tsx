"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { buildWorkspaceHref } from "@/lib/workspace/href";
import { useEditorStore } from "@/lib/stores/editor-store";
import {
  selectAwaitingLastTurnRetry,
  useExecutionStore,
} from "@/lib/stores/execution-store";
import { useAssistantStore } from "@/lib/stores/assistant-store";
import { workflowsApi } from "@/lib/api/workflows";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ArrowLeft,
  Bot,
  Undo2,
  Redo2,
  Save,
  Play,
  ChevronRight,
  ChevronDown,
  Loader2,
  MoreVertical,
  FileDown,
  History,
  Trash2,
  PlayCircle,
  Square,
  Database,
  Copy,
  Activity,
} from "lucide-react";
import { toast } from "sonner";
import Link from "next/link";
import { useT, useLocale } from "@/lib/i18n";
import { hasMaskedMarkerLeaf } from "@/lib/utils/masked-markers";
import { translateGraphWarning } from "@/lib/i18n/backend-labels";
import { useHasRole } from "@/components/auth/role-gate";
import { executionsApi } from "@/lib/api/executions";
import {
  workflowTestDatasetsApi,
  type WorkflowTestDatasetData,
} from "@/lib/api/workflow-test-datasets";
import { timeAgo } from "@/lib/utils/date";
import { ExecutionHistoryPanel } from "@/components/editor/run-results/execution-history-panel";

interface EditorToolbarProps {
  /** 이 실행의 WS 스냅샷이나 이벤트를 받고 있는지(`useExecutionEvents`). 중지 응답을 바로 반영할지 가른다. */
  receivingRealtime: boolean;
}

export function EditorToolbar({ receivingRealtime }: EditorToolbarProps) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const queryClient = useQueryClient();
  // 에디터도 슬러그 라우팅 phase 2 부터 `/w/<slug>/workflows/[id]` 라 URL 에서 slug 를 얻는다
  // (useWorkspaceSlug 이 URL 우선, 없으면 store 폴백) — 목록으로 되돌아가는 링크 등에 쓴다.
  const slug = useWorkspaceSlug();

  const workflowId = useEditorStore((s) => s.workflowId);
  const workflowName = useEditorStore((s) => s.workflowName);
  const setWorkflowName = useEditorStore((s) => s.setWorkflowName);
  const isDirty = useEditorStore((s) => s.isDirty);
  const isSaving = useEditorStore((s) => s.isSaving);
  const graphWarnings = useEditorStore((s) => s.graphWarnings);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const saveWorkflow = useEditorStore((s) => s.saveWorkflow);
  const undoStack = useEditorStore((s) => s.undoStack);
  const redoStack = useEditorStore((s) => s.redoStack);
  const selectedNodeId = useEditorStore((s) => s.selectedNodeId);
  const setVersionHistoryOpen = useEditorStore((s) => s.setVersionHistoryOpen);

  const executionStatus = useExecutionStore((s) => s.status);
  const startExecution = useExecutionStore((s) => s.startExecution);
  const executionId = useExecutionStore((s) => s.executionId);

  const toggleAssistant = useAssistantStore((s) => s.toggle);
  const assistantOpen = useAssistantStore((s) => s.isOpen);

  const isRunning = executionStatus === "running";
  const isRetryingLastTurn = useExecutionStore(selectAwaitingLastTurnRetry);
  // 중지할 수 있는 상태(CLE-EXEC-CANCEL). 마지막 턴 재시도는 턴이 끝날 때까지 상태가 failed 다.
  const isCancellable =
    executionStatus === "running" ||
    executionStatus === "waiting_for_input" ||
    isRetryingLastTurn;
  const [cancelling, setCancelling] = useState(false);
  const canEdit = useHasRole("editor");

  // Dropdown states
  const [runDropdownOpen, setRunDropdownOpen] = useState(false);
  const [moreDropdownOpen, setMoreDropdownOpen] = useState(false);
  const [runWithInputOpen, setRunWithInputOpen] = useState(false);
  const [jsonInput, setJsonInput] = useState("{}");
  const [historyPickerOpen, setHistoryPickerOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  // §7 인-에디터 실행 히스토리 패널 (더보기 ⋮ → "실행 히스토리").
  const [historyPanelOpen, setHistoryPanelOpen] = useState(false);
  // §2.2 테스트 데이터셋 저장 — 데이터셋 목록 펼침 / 저장 폼 / 입력값.
  const [datasetPickerOpen, setDatasetPickerOpen] = useState(false);
  const [saveFormOpen, setSaveFormOpen] = useState(false);
  const [datasetName, setDatasetName] = useState("");
  const [shareWorkspace, setShareWorkspace] = useState(false);
  const [savingDataset, setSavingDataset] = useState(false);

  // §2.2 검증 — 제출 시점뿐 아니라 입력 중 실시간으로 JSON 유효성을 평가한다.
  // 유효하면 null, 아니면 파서 에러 메시지. 빈 입력은 "필요" 로 간주(유효치 않음).
  const jsonError = useMemo<string | null>(() => {
    const trimmed = jsonInput.trim();
    if (trimmed === "") return t("editor.runWithInputEmpty");
    // 파싱과 마커 검사를 **한 try 안에** 둔다. 마커 검사도 던질 수 있기 때문이다 —
    // `JSON.parse` 는 반복적 구현이라 재귀 탐색이 감당 못 하는 깊이도 통과시킨다
    // (`hasMaskedMarkerLeaf` 가 깊이 상한으로 막지만, 그 상한이 이 표면의 유일한 방어가
    // 되지 않게 한다). 여기는 `useMemo` = 렌더 경로라, 던지면 이벤트 핸들러 예외와 달리
    // React 트리로 전파돼 에디터 화면이 통째로 깨진다 — "잘못된 JSON" 안내로 떨어뜨린다.
    try {
      const parsed: unknown = JSON.parse(trimmed);
      // 히스토리 로드가 적재한 `Execution.inputData` 에는 egress 마스킹 마커가 실려 올 수
      // 있다(EIA §R17). 그대로 실행하면 마커가 새 실행의 **실제 입력**이 되므로, 남아 있는
      // 동안 Run 을 막는다 — 이 표면은 JSON 텍스트 전체라 필드 단위로 비울 수 없어서,
      // 값을 지우는 대신 보여 주고 막는다(어느 필드였는지가 지워지지 않는다).
      if (hasMaskedMarkerLeaf(parsed)) return t("editor.runWithInputMasked");
      return null;
    } catch (e) {
      // 파싱 실패면 여기서 끝낸다 — 마커 검사는 수행되지 않는다. 파싱 불가 상태에
      // 보수적 차단을 덧붙이면 같은 사유를 두 번 말하게 된다.
      return e instanceof Error ? e.message : t("editor.invalidJsonInput");
    }
  }, [jsonInput, t]);

  // §2.2 히스토리 로드 — 다이얼로그에서 "히스토리에서 불러오기" 를 펼쳤을 때만
  // 워크플로의 최근 실행을 조회한다 (기존 GET /executions/workflow/:id 재사용).
  const historyQuery = useQuery({
    queryKey: ["editor-run-history", workflowId],
    queryFn: () =>
      executionsApi.getByWorkflow(workflowId as string, {
        limit: 10,
        sort: "started_at",
        order: "desc",
      }),
    enabled: !!workflowId && runWithInputOpen && historyPickerOpen,
  });

  // 선택한 과거 실행의 입력 데이터를 textarea 로 적재한다 (상세 조회로 inputData 확보).
  const handleLoadFromHistory = useCallback(
    async (id: string) => {
      try {
        const detail = await executionsApi.getById(id);
        // 입력 없이 트리거된 실행(스케줄/웹훅 등)은 inputData 가 null 일 수 있다 —
        // 이 경우 빈 객체로 적재해 사용자가 그 위에서 편집을 시작하게 한다.
        setJsonInput(JSON.stringify(detail.inputData ?? {}, null, 2));
        setHistoryPickerOpen(false);
      } catch (error) {
        console.error("Load from history failed:", error);
        toast.error(t("editor.historyLoadFailed"));
      }
    },
    [t],
  );

  // §2.2 저장된 테스트 데이터셋 목록 (내 것 + 워크스페이스 공유본) — 펼쳤을 때만 조회.
  const datasetsQuery = useQuery({
    queryKey: ["editor-test-datasets", workflowId],
    queryFn: () => workflowTestDatasetsApi.list(workflowId as string),
    enabled: !!workflowId && runWithInputOpen && datasetPickerOpen,
  });

  const refreshDatasets = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: ["editor-test-datasets", workflowId],
    });
  }, [queryClient, workflowId]);

  // 저장된 데이터셋의 입력 데이터를 textarea 로 적재.
  const handleLoadDataset = useCallback((d: WorkflowTestDatasetData) => {
    setJsonInput(JSON.stringify(d.input ?? {}, null, 2));
    setDatasetPickerOpen(false);
  }, []);

  // 현재 textarea 입력을 이름 붙여 저장 (private 기본, 옵션으로 워크스페이스 공유).
  const handleSaveDataset = useCallback(async () => {
    if (!workflowId || jsonError != null || datasetName.trim() === "") return;
    setSavingDataset(true);
    try {
      const input = JSON.parse(jsonInput) as Record<string, unknown>;
      await workflowTestDatasetsApi.create(workflowId, {
        name: datasetName.trim(),
        input,
        visibility: shareWorkspace ? "workspace" : "private",
      });
      toast.success(t("editor.datasetSaved"));
      setSaveFormOpen(false);
      setDatasetName("");
      setShareWorkspace(false);
      refreshDatasets();
    } catch (error) {
      console.error("Save dataset failed:", error);
      toast.error(t("editor.datasetSaveFailed"));
    } finally {
      setSavingDataset(false);
    }
  }, [
    workflowId,
    jsonError,
    datasetName,
    jsonInput,
    shareWorkspace,
    t,
    refreshDatasets,
  ]);

  // 공유본을 자기 소유 사본으로 복제.
  const handleCloneDataset = useCallback(
    async (id: string) => {
      try {
        await workflowTestDatasetsApi.clone(id);
        toast.success(t("editor.datasetCloned"));
        refreshDatasets();
      } catch (error) {
        console.error("Clone dataset failed:", error);
        toast.error(t("editor.datasetCloneFailed"));
      }
    },
    [t, refreshDatasets],
  );

  // 내 데이터셋 삭제.
  const handleDeleteDataset = useCallback(
    async (id: string) => {
      try {
        await workflowTestDatasetsApi.remove(id);
        toast.success(t("editor.datasetDeleted"));
        refreshDatasets();
      } catch (error) {
        console.error("Delete dataset failed:", error);
        toast.error(t("editor.datasetDeleteFailed"));
      }
    },
    [t, refreshDatasets],
  );

  const runDropdownRef = useRef<HTMLDivElement>(null);
  const moreDropdownRef = useRef<HTMLDivElement>(null);

  // Close dropdowns on outside click
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        runDropdownRef.current &&
        !runDropdownRef.current.contains(event.target as Node)
      ) {
        setRunDropdownOpen(false);
      }
      if (
        moreDropdownRef.current &&
        !moreDropdownRef.current.contains(event.target as Node)
      ) {
        setMoreDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // saveCanvas in the editor store updates the workflow's `name` (line ~630
  // of editor-store.ts), so a save here can rename the workflow. The list
  // page caches results for 60s — invalidate after every successful save so
  // returning to /workflows shows the new name.
  const saveAndInvalidate = useCallback(async (): Promise<boolean> => {
    const saved = await saveWorkflow();
    if (saved) {
      queryClient.invalidateQueries({ queryKey: ["workflows"] });
    }
    return saved;
  }, [saveWorkflow, queryClient]);

  const saveBeforeRun = useCallback(async (): Promise<boolean> => {
    if (!workflowId || isRunning) return false;
    if (isDirty) {
      const saved = await saveAndInvalidate();
      if (!saved) return false;
    }
    return true;
  }, [workflowId, isRunning, isDirty, saveAndInvalidate]);

  const handleRun = useCallback(async () => {
    const ready = await saveBeforeRun();
    if (!ready || !workflowId) return;

    try {
      const response = await workflowsApi.execute(workflowId);
      const { executionId } = (response.data as { data: { executionId: string } }).data;
      startExecution(executionId);
    } catch (error) {
      console.error("Execution failed:", error);
    }
  }, [workflowId, saveBeforeRun, startExecution]);

  const handleRunWithInput = useCallback(async () => {
    const ready = await saveBeforeRun();
    if (!ready || !workflowId) return;

    try {
      const parsedInput = JSON.parse(jsonInput) as Record<string, unknown>;
      const parameterValues =
        (parsedInput.parameterValues as Record<string, unknown> | undefined) ??
        (parsedInput.parameters as Record<string, unknown> | undefined);
      const response = await workflowsApi.execute(workflowId, {
        input: parsedInput,
        parameterValues,
      });
      const { executionId } = (response.data as { data: { executionId: string } }).data;
      startExecution(executionId);
      setRunWithInputOpen(false);
      setHistoryPickerOpen(false);
      setJsonInput("{}");
    } catch (error) {
      // 실시간 검증(jsonError)이 무효 입력 시 Run 을 비활성화하므로 여기 도달하는
      // SyntaxError 는 정상 경로에선 없다. 그래도 방어적으로 남겨 둔다(검증 우회 시).
      if (error instanceof SyntaxError) {
        alert(t("editor.invalidJsonInput"));
        return;
      }
      console.error("Execution failed:", error);
    }
  }, [workflowId, saveBeforeRun, startExecution, jsonInput, t]);

  const handleRunFromSelected = useCallback(async () => {
    if (!selectedNodeId) {
      alert(t("editor.selectNodeFirst"));
      return;
    }
    const ready = await saveBeforeRun();
    if (!ready || !workflowId) return;

    try {
      const response = await workflowsApi.execute(workflowId, {
        input: { fromNodeId: selectedNodeId },
      });
      const { executionId } = (response.data as { data: { executionId: string } }).data;
      startExecution(executionId);
    } catch (error) {
      console.error("Execution failed:", error);
    }
  }, [workflowId, selectedNodeId, saveBeforeRun, startExecution, t]);

  // 실행 중지 — POST /executions/:id/stop. 응답이 이미 `cancelled` 면 `execution.cancelled` 를 받았을 때처럼
  // 바로 닫는다. 실행이 중지를 알아채기 전에 스스로 끝나면 서버는 그 이벤트를 보내지 않는다
  // (CLE-EXEC-CANCEL-DBGUARD). 입력 대기 중의 중지는 응답에 옛 상태가 올 수 있어 이벤트로 닫는다.
  // 응답에는 노드 실행 행이 없어 노드 상태는 이어지는 노드 이벤트로만 바뀐다. 실시간 이벤트를 받지 못하는
  // 동안에는 여기서 닫지 않는다. 닫으면 폴링이 멈추므로 노드 행까지 담은 폴링 · 스냅샷에 맡긴다.
  const handleStop = useCallback(async () => {
    if (!executionId || cancelling) return;
    setCancelling(true);
    try {
      const stopped = await executionsApi.stop(executionId);
      if (receivingRealtime && stopped.status === "cancelled") {
        const store = useExecutionStore.getState();
        // 응답을 기다리는 동안 다른 실행을 열었으면 그 화면을 건드리지 않는다.
        if (store.executionId === executionId) {
          store.flushPendingToolItemsAsError("Execution cancelled");
          store.failExecution("Execution cancelled");
        }
      }
      toast.success(t("executions.stopped"));
    } catch (error) {
      console.error("Stop failed:", error);
      toast.error(t("executions.stopFailed"));
    } finally {
      setCancelling(false);
    }
  }, [executionId, cancelling, receivingRealtime, t]);

  const handleExport = useCallback(async () => {
    if (!workflowId) return;
    try {
      const response = await workflowsApi.exportWorkflow(workflowId);
      const data = response.data.data;
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${workflowName || "workflow"}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error("Export failed:", error);
    }
    setMoreDropdownOpen(false);
  }, [workflowId, workflowName]);

  const handleDelete = useCallback(async () => {
    if (!workflowId) return;
    try {
      await workflowsApi.delete(workflowId);
      // Refresh the list + dashboard caches before navigating, otherwise the
      // 60s default staleTime keeps the deleted row visible on the list.
      queryClient.invalidateQueries({ queryKey: ["workflows"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      router.push(buildWorkspaceHref(slug, "/workflows"));
    } catch (error) {
      console.error("Delete failed:", error);
    }
    setDeleteConfirmOpen(false);
    setMoreDropdownOpen(false);
  }, [workflowId, router, queryClient, slug]);

  return (
    <>
      {/* data-editor-toolbar: globals.css 가 토스트를 이 헤더 아래로 내릴 때 쓴다.
          헤더 높이(h-12 = 48px)를 바꾸면 globals.css 의 오프셋(56px)도 함께 바꾼다. */}
      <div
        data-editor-toolbar
        className="flex h-12 shrink-0 items-center border-b border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3"
      >
        {/* Left section: back + breadcrumb */}
        <div className="flex items-center gap-1.5">
          <Link href={buildWorkspaceHref(slug, "/workflows")}>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label={t("common.back")}
            >
              <ArrowLeft size={16} aria-hidden="true" />
            </Button>
          </Link>
          <span className="text-xs text-[hsl(var(--muted-foreground))]">
            {t("editor.workflowsBreadcrumb")}
          </span>
          <ChevronRight
            size={12}
            className="text-[hsl(var(--muted-foreground))]"
          />
        </div>

        <div className="ml-2 flex flex-1 items-center justify-center">
          {canEdit ? (
            <Input
              value={workflowName}
              onChange={(e) => setWorkflowName(e.target.value)}
              className="h-7 max-w-[240px] border-transparent bg-transparent text-center text-sm font-medium hover:border-[hsl(var(--input))] focus:border-[hsl(var(--input))]"
            />
          ) : (
            <span className="max-w-[240px] truncate text-sm font-medium">
              {workflowName}
            </span>
          )}
        </div>

        {/* Right section: actions */}
        <div className="flex items-center gap-1.5">
          {/* Dirty indicator */}
          <span className="mr-2 text-[10px] text-[hsl(var(--muted-foreground))]">
            {isSaving
              ? t("editor.toolbarSaving")
              : isDirty
                ? t("editor.toolbarUnsaved")
                : t("editor.toolbarSaved")}
          </span>

          {/* Undo/Redo */}
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            onClick={undo}
            disabled={undoStack.length === 0}
            title={t("editor.undoTooltip")}
          >
            <Undo2 size={14} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            onClick={redo}
            disabled={redoStack.length === 0}
            title={t("editor.redoTooltip")}
          >
            <Redo2 size={14} />
          </Button>

          {/* AI Assistant toggle */}
          <Button
            variant={assistantOpen ? "default" : "ghost"}
            size="icon"
            className="h-8 w-8"
            onClick={toggleAssistant}
            title={t("assistant.toggleButton")}
            aria-label={t("assistant.toggleButton")}
            aria-pressed={assistantOpen}
          >
            <Bot size={14} />
          </Button>

          {canEdit && (
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              disabled={!isDirty || isSaving || graphWarnings.hasError}
              onClick={() => void saveAndInvalidate()}
              title={(() => {
                if (!graphWarnings.hasError) return undefined;
                const err = graphWarnings.results.find(
                  (r) => r.severity === "error",
                );
                // i18n Principle 3-C: 동적 rule 메시지를 ko 로 localize (영문 fallback).
                return err ? translateGraphWarning(err, locale) : undefined;
              })()}
            >
              <Save size={14} />
              {t("common.save")}
            </Button>
          )}

          {/* Stop button — 실행 중단 (isCancellable). backend
              `POST /executions/:id/stop` 는 `@Roles('editor')` 를 요구한다
              (2026-08-08 auth-workspace-membership-guard — mutation 15건 §3.2
              대조). canEdit 가드 없이 노출하면 viewer 에게 항상 403 으로
              실패하는 버튼을 보여주게 된다(ai-review WARNING #2). */}
          {canEdit && isCancellable && executionId && (
            <Button
              size="sm"
              variant="destructive"
              className="h-8 gap-1.5 text-xs"
              disabled={cancelling}
              onClick={() => void handleStop()}
              title={t("executions.stop")}
            >
              {cancelling ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Square size={14} />
              )}
              {t("executions.stop")}
            </Button>
          )}

          {/* 실행 버튼과 옵션 메뉴. 서버가 실행에 editor 역할을 요구하므로 저장 · 중지처럼 뷰어에게 감춘다. */}
          {canEdit && (
            <div className="relative" ref={runDropdownRef}>
              <div className="flex">
                <Button
                  size="sm"
                  className="h-8 gap-1.5 rounded-r-none text-xs"
                  disabled={isRunning || !workflowId}
                  onClick={() => void handleRun()}
                >
                  {isRunning ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      {t("editor.running")}
                    </>
                  ) : (
                    <>
                      <Play size={14} />
                      {t("editor.runBtn")}
                    </>
                  )}
                </Button>
                <Button
                  size="sm"
                  className="h-8 w-6 rounded-l-none border-l border-l-[hsl(var(--primary-foreground)/0.2)] px-0"
                  disabled={isRunning || !workflowId}
                  aria-label={t("editor.runOptions")}
                  onClick={() => setRunDropdownOpen((prev) => !prev)}
                >
                  <ChevronDown size={12} />
                </Button>
              </div>

              {runDropdownOpen && (
                <div className="absolute right-0 top-full z-50 mt-1 w-52 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--popover))] py-1 shadow-md">
                  <button
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-[hsl(var(--popover-foreground))] hover:bg-[hsl(var(--accent))]"
                    onClick={() => {
                      setRunDropdownOpen(false);
                      void handleRun();
                    }}
                  >
                    <Play size={14} />
                    {t("editor.runBtn")}
                  </button>
                  <button
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-[hsl(var(--popover-foreground))] hover:bg-[hsl(var(--accent))]"
                    onClick={() => {
                      setRunDropdownOpen(false);
                      setRunWithInputOpen(true);
                    }}
                  >
                    <PlayCircle size={14} />
                    {t("editor.runWithInput")}
                  </button>
                  <button
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-[hsl(var(--popover-foreground))] hover:bg-[hsl(var(--accent))] disabled:opacity-50"
                    disabled={!selectedNodeId}
                    onClick={() => {
                      setRunDropdownOpen(false);
                      void handleRunFromSelected();
                    }}
                  >
                    <ChevronRight size={14} />
                    {t("editor.runFromSelected")}
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="relative" ref={moreDropdownRef}>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              data-testid="editor-toolbar-more-menu"
              aria-label={t("editor.moreMenu")}
              onClick={() => setMoreDropdownOpen((prev) => !prev)}
            >
              <MoreVertical size={16} />
            </Button>

            {moreDropdownOpen && (
              <div className="absolute right-0 top-full z-50 mt-1 w-48 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--popover))] py-1 shadow-md">
                <button
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-[hsl(var(--popover-foreground))] hover:bg-[hsl(var(--accent))]"
                  onClick={() => {
                    setMoreDropdownOpen(false);
                    setVersionHistoryOpen(true);
                  }}
                >
                  <History size={14} />
                  {t("editor.versionHistoryTitle")}
                </button>
                {/* §7 인-에디터 실행 히스토리 진입점. 진행 중(isCancellable)
                    에는 비활성 — 과거 실행 적재가 execution-store 를 리셋해 라이브
                    실행의 드로어/캔버스 상태를 덮어쓰는 것을 막는다 (Run 버튼이
                    실행 중 비활성인 것과 동일 취지). */}
                <button
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-[hsl(var(--popover-foreground))] hover:bg-[hsl(var(--accent))] disabled:opacity-50"
                  data-testid="editor-execution-history-menu"
                  disabled={!workflowId || isCancellable}
                  title={isCancellable ? t("editor.historyDisabledRunning") : undefined}
                  onClick={() => {
                    setMoreDropdownOpen(false);
                    setHistoryPanelOpen(true);
                  }}
                >
                  <Activity size={14} />
                  {t("editor.executionHistory")}
                </button>
                <button
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-[hsl(var(--popover-foreground))] hover:bg-[hsl(var(--accent))]"
                  onClick={() => void handleExport()}
                >
                  <FileDown size={14} />
                  {t("editor.exportMenu")}
                </button>
                {canEdit && (
                  <>
                    <div className="my-1 border-t border-[hsl(var(--border))]" />
                    <button
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-red-500 hover:bg-[hsl(var(--accent))]"
                      onClick={() => {
                        setMoreDropdownOpen(false);
                        setDeleteConfirmOpen(true);
                      }}
                    >
                      <Trash2 size={14} />
                      {t("editor.deleteMenu")}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Run with Input dialog */}
      {canEdit && runWithInputOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="w-full max-w-md rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 shadow-lg">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[hsl(var(--card-foreground))]">
                {t("editor.runWithInputTitle")}
              </h3>
              <div className="flex items-center gap-1">
                {/* §2.2 데이터셋 불러오기 — 저장된 테스트 입력 목록 */}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 text-xs"
                  onClick={() => {
                    setDatasetPickerOpen((prev) => !prev);
                    setHistoryPickerOpen(false);
                  }}
                >
                  <Database size={13} />
                  {t("editor.datasets")}
                </Button>
                {/* §2.2 히스토리 로드 — 이전 실행의 입력 데이터 불러오기 */}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1 text-xs"
                  onClick={() => {
                    setHistoryPickerOpen((prev) => !prev);
                    setDatasetPickerOpen(false);
                  }}
                >
                  <History size={13} />
                  {t("editor.loadFromHistory")}
                </Button>
              </div>
            </div>

            {/* §2.2 저장된 데이터셋 목록 — 클릭 시 입력 적재. 공유본은 복제, 내 것은 삭제. */}
            {datasetPickerOpen && (
              <div className="mb-3 max-h-44 overflow-y-auto rounded-md border border-[hsl(var(--border))]">
                {datasetsQuery.isLoading ? (
                  <div className="flex items-center justify-center gap-2 p-3 text-xs text-[hsl(var(--muted-foreground))]">
                    <Loader2 size={13} className="animate-spin" />
                    {t("common.loading")}
                  </div>
                ) : datasetsQuery.data && datasetsQuery.data.length > 0 ? (
                  datasetsQuery.data.map((ds) => (
                    <div
                      key={ds.id}
                      className="flex items-center justify-between gap-2 border-b border-[hsl(var(--border))] px-3 py-2 text-xs last:border-b-0 hover:bg-[hsl(var(--accent))]"
                    >
                      <button
                        className="flex flex-1 items-center gap-2 text-left"
                        onClick={() => handleLoadDataset(ds)}
                      >
                        <span className="truncate text-[hsl(var(--foreground))]">
                          {ds.name}
                        </span>
                        {!ds.isOwner && (
                          <span className="shrink-0 rounded bg-[hsl(var(--muted))] px-1.5 py-0.5 text-[10px] text-[hsl(var(--muted-foreground))]">
                            {t("editor.datasetShared")}
                          </span>
                        )}
                      </button>
                      {ds.isOwner ? (
                        <button
                          aria-label={t("editor.datasetDelete")}
                          className="shrink-0 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--destructive))]"
                          onClick={() => void handleDeleteDataset(ds.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      ) : (
                        <button
                          aria-label={t("editor.datasetClone")}
                          className="shrink-0 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                          onClick={() => void handleCloneDataset(ds.id)}
                        >
                          <Copy size={13} />
                        </button>
                      )}
                    </div>
                  ))
                ) : (
                  <div className="p-3 text-center text-xs text-[hsl(var(--muted-foreground))]">
                    {t("editor.datasetListEmpty")}
                  </div>
                )}
              </div>
            )}

            {historyPickerOpen && (
              <div className="mb-3 max-h-44 overflow-y-auto rounded-md border border-[hsl(var(--border))]">
                {historyQuery.isLoading ? (
                  <div className="flex items-center justify-center gap-2 p-3 text-xs text-[hsl(var(--muted-foreground))]">
                    <Loader2 size={13} className="animate-spin" />
                    {t("common.loading")}
                  </div>
                ) : historyQuery.data && historyQuery.data.data.length > 0 ? (
                  historyQuery.data.data.map((ex) => (
                    <button
                      key={ex.id}
                      className="flex w-full items-center justify-between gap-2 border-b border-[hsl(var(--border))] px-3 py-2 text-left text-xs last:border-b-0 hover:bg-[hsl(var(--accent))]"
                      onClick={() => void handleLoadFromHistory(ex.id)}
                    >
                      <span className="text-[hsl(var(--foreground))]">
                        {t(`executions.triggerSource.${ex.triggerSource}`)}
                      </span>
                      <span className="text-[hsl(var(--muted-foreground))]">
                        {timeAgo(ex.startedAt, locale)}
                      </span>
                    </button>
                  ))
                ) : (
                  <div className="p-3 text-center text-xs text-[hsl(var(--muted-foreground))]">
                    {t("editor.runHistoryEmpty")}
                  </div>
                )}
              </div>
            )}

            <textarea
              aria-invalid={jsonError != null}
              className={`mb-1 h-40 w-full resize-none rounded-md border bg-[hsl(var(--background))] p-3 font-mono text-sm text-[hsl(var(--foreground))] focus:outline-none focus:ring-2 ${
                jsonError != null
                  ? "border-red-500 focus:ring-red-500"
                  : "border-[hsl(var(--input))] focus:ring-[hsl(var(--ring))]"
              }`}
              placeholder={t("editor.runWithInputPlaceholder")}
              value={jsonInput}
              onChange={(e) => setJsonInput(e.target.value)}
            />
            {/* §2.2 검증 — 실시간 JSON 유효성 피드백 */}
            <p
              role={jsonError != null ? "alert" : undefined}
              className={`mb-4 min-h-[1rem] text-xs ${
                jsonError != null
                  ? "text-red-500"
                  : "text-[hsl(var(--muted-foreground))]"
              }`}
            >
              {jsonError != null ? jsonError : t("editor.jsonValid")}
            </p>
            {/* §2.2 데이터셋 저장 폼 — 현재 입력을 이름 붙여 저장 (옵션: 워크스페이스 공유) */}
            {saveFormOpen && (
              <div className="mb-3 space-y-2 rounded-md border border-[hsl(var(--border))] p-3">
                <Input
                  value={datasetName}
                  onChange={(e) => setDatasetName(e.target.value)}
                  placeholder={t("editor.datasetNamePlaceholder")}
                  className="h-8 text-sm"
                />
                <label className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))]">
                  <input
                    type="checkbox"
                    checked={shareWorkspace}
                    onChange={(e) => setShareWorkspace(e.target.checked)}
                  />
                  {t("editor.datasetShareWorkspace")}
                </label>
                <div className="flex justify-end">
                  <Button
                    size="sm"
                    disabled={
                      savingDataset ||
                      jsonError != null ||
                      datasetName.trim() === ""
                    }
                    onClick={() => void handleSaveDataset()}
                  >
                    {savingDataset ? (
                      <Loader2 size={14} className="mr-1.5 animate-spin" />
                    ) : (
                      <Database size={14} className="mr-1.5" />
                    )}
                    {t("editor.datasetSave")}
                  </Button>
                </div>
              </div>
            )}

            <div className="flex justify-between gap-2">
              <Button
                variant="ghost"
                size="sm"
                className="gap-1 text-xs"
                disabled={jsonError != null}
                onClick={() => setSaveFormOpen((prev) => !prev)}
              >
                <Database size={13} />
                {t("editor.datasetSaveAs")}
              </Button>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setRunWithInputOpen(false);
                    setHistoryPickerOpen(false);
                    setDatasetPickerOpen(false);
                    setSaveFormOpen(false);
                    setDatasetName("");
                    setShareWorkspace(false);
                    setJsonInput("{}");
                  }}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  size="sm"
                  data-testid="run-with-input-submit"
                  disabled={isRunning || jsonError != null}
                  onClick={() => void handleRunWithInput()}
                >
                  <Play size={14} className="mr-1.5" />
                  {t("editor.runBtn")}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete confirmation dialog */}
      {deleteConfirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="w-full max-w-sm rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-6 shadow-lg">
            <h3 className="mb-2 text-sm font-semibold text-[hsl(var(--card-foreground))]">
              {t("editor.deleteWorkflowTitle")}
            </h3>
            <p className="mb-4 text-sm text-[hsl(var(--muted-foreground))]">
              {t("editor.deleteWorkflowMessage", { name: workflowName })}
            </p>
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setDeleteConfirmOpen(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => void handleDelete()}
              >
                <Trash2 size={14} className="mr-1.5" />
                {t("common.delete")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* §7 인-에디터 실행 히스토리 패널 */}
      {workflowId && (
        <ExecutionHistoryPanel
          workflowId={workflowId}
          open={historyPanelOpen}
          onClose={() => setHistoryPanelOpen(false)}
        />
      )}
    </>
  );
}
