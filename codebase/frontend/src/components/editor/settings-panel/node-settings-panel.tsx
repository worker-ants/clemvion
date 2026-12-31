"use client";

import { useState, useCallback, useMemo } from "react";
import { useEditorStore } from "@/lib/stores/editor-store";
import { useExecutionStore } from "@/lib/stores/execution-store";
import { getNodeDefinition } from "@/lib/node-definitions";
import { findOrphanErrorEdges } from "@/lib/node-definitions/resolve-dynamic-ports";
import { NodeConfigRenderer } from "./node-configs";
import { NumberField } from "./node-configs/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils/cn";
import { NodeIcon } from "../canvas/node-icon";
import { X } from "lucide-react";
import { toast } from "sonner";
import { useLocale, useT, type TranslationKey } from "@/lib/i18n";
import { translateNodeError } from "@/lib/i18n/backend-labels";

type Tab = "settings" | "code" | "info";

const TAB_LABEL_KEYS: Record<Tab, TranslationKey> = {
  settings: "editor.tabSettings",
  code: "editor.tabCode",
  info: "editor.tabInfo",
};

/**
 * Migrate the legacy flat `config.errorPolicy` short values to the engine's
 * canonical `errorHandling.policy` enum (execution-engine error-policy.handler).
 */
const LEGACY_POLICY_MAP: Record<string, string> = {
  stop: "stop_workflow",
  skip: "skip_node",
  default_output: "use_default_output",
  retry: "retry",
  error_port: "route_to_error_port",
};

/**
 * `config.errorPolicy` 를 현행 항목 에러 정책으로 쓰는 노드(CLE-NODE-LOGIC-COMMON 항목 에러 정책).
 * 이 노드들의 `errorPolicy` 는 레거시 키가 아니므로 노드 에러 처리 정책으로 옮기지도, 저장할 때
 * 지우지도 않는다. 값 편집은 각 노드 설정 폼(`logic-configs.tsx`)이 맡는다.
 */
const ITEM_ERROR_POLICY_NODE_TYPES = new Set(["foreach", "map", "parallel"]);

/** 「재시도」 정책을 고르면 두 칸이 처음 보이는 값이자 칸을 비웠을 때 저장하는 값. */
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_INTERVAL_MS = 1000;

export function NodeSettingsPanel() {
  const t = useT();
  const selectedNodeId = useEditorStore((s) => s.selectedNodeId);
  const nodes = useEditorStore((s) => s.nodes);
  const selectNode = useEditorStore((s) => s.selectNode);

  const node = nodes.find((n) => n.id === selectedNodeId);
  const [activeTab, setActiveTab] = useState<Tab>("settings");

  if (!node || !selectedNodeId) return null;

  const definition = getNodeDefinition(node.data.type as string);
  const nodeData = node.data as {
    type: string;
    label: string;
    config: Record<string, unknown>;
    category: string;
    isDisabled?: boolean;
  };

  return (
    <div className="flex h-full w-[300px] shrink-0 flex-col border-l border-[hsl(var(--border))] bg-[hsl(var(--card))]">
      {/* Header */}
      <div className="flex items-center gap-2 border-b border-[hsl(var(--border))] px-4 py-3">
        <NodeIcon
          name={definition?.icon ?? "HelpCircle"}
          size={16}
          style={{ color: definition?.color }}
        />
        <span className="flex-1 truncate text-sm font-medium text-[hsl(var(--foreground))]">
          {nodeData.label}
        </span>
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6"
          onClick={() => selectNode(null)}
          aria-label={t("common.close")}
        >
          <X size={14} />
        </Button>
      </div>

      {/* Tabs */}
      <div className="flex border-b border-[hsl(var(--border))]">
        {(["settings", "code", "info"] as const).map((tab) => (
          <TabButton
            key={tab}
            tab={tab}
            active={activeTab === tab}
            onClick={() => setActiveTab(tab)}
          />
        ))}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {activeTab === "settings" ? (
          <SettingsTab
            key={selectedNodeId}
            nodeId={selectedNodeId}
            nodeData={nodeData}
          />
        ) : activeTab === "code" ? (
          <CodeTab
            key={`code-${selectedNodeId}`}
            nodeId={selectedNodeId}
            nodeData={nodeData}
          />
        ) : (
          <InfoTab nodeType={nodeData.type} nodeId={selectedNodeId} />
        )}
      </div>
    </div>
  );
}

function TabButton({
  tab,
  active,
  onClick,
}: {
  tab: Tab;
  active: boolean;
  onClick: () => void;
}) {
  const t = useT();
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex-1 px-4 py-2 text-xs font-medium transition-colors",
        active
          ? "border-b-2 border-[hsl(var(--primary))] text-[hsl(var(--foreground))]"
          : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
      )}
    >
      {t(TAB_LABEL_KEYS[tab])}
    </button>
  );
}

function SettingsTab({
  nodeId,
  nodeData,
}: {
  nodeId: string;
  nodeData: {
    type: string;
    label: string;
    config: Record<string, unknown>;
    isDisabled?: boolean;
  };
}) {
  const t = useT();
  const nodes = useEditorStore((s) => s.nodes);
  const [label, setLabel] = useState(nodeData.label);
  const [isDisabled, setIsDisabled] = useState(nodeData.isDisabled ?? false);
  const [nodeConfig, setNodeConfig] = useState<Record<string, unknown>>(
    nodeData.config ?? {},
  );
  const [notes, setNotes] = useState(
    (nodeData.config?.notes as string) ?? "",
  );
  // Error handling — persisted as the engine's nested `errorHandling`
  // contract `{ policy, retryConfig?, defaultOutput? }`. Legacy flat
  // `config.errorPolicy` (short values) is migrated on load, except on
  // nodes whose `errorPolicy` is the current item error policy.
  const usesItemErrorPolicy = ITEM_ERROR_POLICY_NODE_TYPES.has(nodeData.type);
  const initialErrorHandling = nodeData.config?.errorHandling as
    | {
        policy?: string;
        retryConfig?: { maxRetries?: number; retryInterval?: number };
        defaultOutput?: unknown;
      }
    | undefined;
  const legacyPolicy = usesItemErrorPolicy
    ? undefined
    : LEGACY_POLICY_MAP[(nodeData.config?.errorPolicy as string) ?? ""];
  const [policy, setPolicy] = useState<string>(
    initialErrorHandling?.policy ?? legacyPolicy ?? "stop_workflow",
  );
  const [maxRetries, setMaxRetries] = useState<number>(
    initialErrorHandling?.retryConfig?.maxRetries ?? DEFAULT_MAX_RETRIES,
  );
  const [retryInterval, setRetryInterval] = useState<number>(
    initialErrorHandling?.retryConfig?.retryInterval ?? DEFAULT_RETRY_INTERVAL_MS,
  );
  const [defaultOutputText, setDefaultOutputText] = useState<string>(
    initialErrorHandling?.defaultOutput !== undefined
      ? JSON.stringify(initialErrorHandling.defaultOutput, null, 2)
      : "{}",
  );
  const [defaultOutputError, setDefaultOutputError] = useState<string | null>(
    null,
  );

  const handleConfigChange = useCallback(
    (newConfig: Record<string, unknown>) => {
      setNodeConfig(newConfig);
    },
    [],
  );

  const isDuplicateLabel = useMemo(() => {
    return nodes.some(
      (n) =>
        n.id !== nodeId &&
        (n.data as Record<string, unknown>).label === label,
    );
  }, [nodes, nodeId, label]);

  const handleSave = useCallback(() => {
    if (isDuplicateLabel) {
      toast.error(t("editor.duplicateLabelError"));
      return;
    }

    // Build the engine's nested `errorHandling` contract.
    const errorHandling: Record<string, unknown> = { policy };
    if (policy === "retry") {
      errorHandling.retryConfig = {
        maxRetries,
        retryInterval,
        backoffMultiplier: 2,
      };
    }
    if (policy === "use_default_output") {
      try {
        errorHandling.defaultOutput = defaultOutputText.trim()
          ? JSON.parse(defaultOutputText)
          : null;
      } catch {
        setDefaultOutputError(t("editor.errorDefaultOutputInvalid"));
        toast.error(t("editor.errorDefaultOutputInvalid"));
        return;
      }
    }
    setDefaultOutputError(null);

    // Drop the legacy flat `errorPolicy` key in favour of `errorHandling`,
    // but keep it on nodes that use it as the item error policy.
    const restConfig: Record<string, unknown> = { ...nodeConfig };
    if (!usesItemErrorPolicy) delete restConfig.errorPolicy;
    const nextConfig = { ...restConfig, notes, errorHandling };

    // 고정 `error` 포트가 없는 노드는 정책이 「에러 포트로 라우팅」일 때만 동적 에러 포트가
    // 있다. 저장한 설정에 `error` 포트가 없으면 그 포트의 연결선을 같은 undo 체크포인트에서
    // 지운다([노드 포트와 설정 패널 「에러 처리 정책 설정」](CLE-WF-NODEPANEL#에러-처리-정책-설정)).
    // 노드 정의를 아직 받지 못했으면 포트를 알 수 없으므로 지우지 않는다(`dropStaleEdges` 와 같다).
    const orphanErrorEdges = new Set(
      findOrphanErrorEdges(
        nodeId,
        nodeData.type,
        nextConfig,
        getNodeDefinition(nodeData.type),
        useEditorStore.getState().edges,
      ),
    );
    const removedEdgeCount = orphanErrorEdges.size;

    useEditorStore.getState().pushUndo();

    useEditorStore.setState((state) => ({
      nodes: state.nodes.map((n) =>
        n.id === nodeId
          ? { ...n, data: { ...n.data, label, isDisabled, config: nextConfig } }
          : n,
      ),
      edges:
        removedEdgeCount > 0
          ? state.edges.filter((e) => !orphanErrorEdges.has(e))
          : state.edges,
      isDirty: true,
    }));

    toast.success(t("editor.settingsSavedToast"));
    if (removedEdgeCount > 0) {
      toast.warning(
        t("editor.errorPortEdgesRemovedToast", { count: removedEdgeCount }),
      );
    }
  }, [
    nodeId,
    nodeData.type,
    label,
    isDuplicateLabel,
    isDisabled,
    nodeConfig,
    notes,
    policy,
    maxRetries,
    retryInterval,
    defaultOutputText,
    usesItemErrorPolicy,
    t,
  ]);

  const isTrigger = nodeData.type === "manual_trigger";

  return (
    <div className="flex flex-col gap-4">
      {/* Label */}
      <div className="flex flex-col gap-1.5">
        <Label className="text-xs">{t("editor.labelField")}</Label>
        <Input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          className={cn(
            "h-8 text-xs",
            isDuplicateLabel && "border-red-500 focus-visible:ring-red-500",
          )}
        />
        {isDuplicateLabel && (
          <span className="text-[10px] text-red-500">
            {t("editor.duplicateLabelError")}
          </span>
        )}
      </div>

      {/* Node-specific config */}
      <NodeConfigRenderer
        nodeType={nodeData.type}
        config={nodeConfig}
        onChange={handleConfigChange}
      />

      {/* Common fields below node-specific config */}
      {!isTrigger && (
        <>
          {/* Error handling policy */}
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs">{t("editor.errorHandling")}</Label>
            <select
              value={policy}
              onChange={(e) => setPolicy(e.target.value)}
              className="h-8 rounded-md border border-[hsl(var(--input))] bg-transparent px-2 text-xs text-[hsl(var(--foreground))]"
            >
              <option value="stop_workflow">{t("editor.errorStop")}</option>
              <option value="skip_node">{t("editor.errorSkip")}</option>
              <option value="use_default_output">
                {t("editor.errorDefaultOutput")}
              </option>
              <option value="retry">{t("editor.errorRetry")}</option>
              <option value="route_to_error_port">
                {t("editor.errorRoutePort")}
              </option>
            </select>
          </div>

          {/* Retry config — shown only for the `retry` policy */}
          {policy === "retry" && (
            <div className="flex gap-2">
              <div className="flex-1">
                <NumberField
                  label={t("editor.errorMaxRetries")}
                  min={0}
                  value={maxRetries}
                  defaultValue={DEFAULT_MAX_RETRIES}
                  onChange={setMaxRetries}
                />
              </div>
              <div className="flex-1">
                <NumberField
                  label={t("editor.errorRetryInterval")}
                  min={0}
                  value={retryInterval}
                  defaultValue={DEFAULT_RETRY_INTERVAL_MS}
                  onChange={setRetryInterval}
                />
              </div>
            </div>
          )}

          {/* Default-output JSON editor — shown only for `use_default_output` */}
          {policy === "use_default_output" && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <Label className="text-xs">
                  {t("editor.errorDefaultOutputJson")}
                </Label>
                <button
                  type="button"
                  onClick={() => {
                    setDefaultOutputText("{}");
                    setDefaultOutputError(null);
                  }}
                  className="text-[10px] text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                >
                  {t("editor.errorDefaultOutputReset")}
                </button>
              </div>
              <textarea
                value={defaultOutputText}
                onChange={(e) => {
                  setDefaultOutputText(e.target.value);
                  setDefaultOutputError(null);
                }}
                rows={5}
                spellCheck={false}
                className={cn(
                  "rounded-md border bg-transparent px-2 py-1.5 font-mono text-xs text-[hsl(var(--foreground))]",
                  defaultOutputError
                    ? "border-red-500 focus-visible:ring-red-500"
                    : "border-[hsl(var(--input))]",
                )}
              />
              {defaultOutputError && (
                <span className="text-[10px] text-red-500">
                  {defaultOutputError}
                </span>
              )}
            </div>
          )}

          {/* Disabled */}
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="node-disabled"
              checked={isDisabled}
              onChange={(e) => setIsDisabled(e.target.checked)}
              className="h-4 w-4 rounded border-[hsl(var(--input))]"
            />
            <Label htmlFor="node-disabled" className="text-xs">
              {t("editor.disableNode")}
            </Label>
          </div>
        </>
      )}

      {/* Notes */}
      <div className="flex flex-col gap-1.5">
        <Label className="text-xs">{t("editor.notesLabel")}</Label>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          className="rounded-md border border-[hsl(var(--input))] bg-transparent px-3 py-2 text-xs text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
          placeholder={t("editor.notesPlaceholder")}
        />
      </div>

      {/* Save button */}
      <Button size="sm" onClick={handleSave} className="text-xs">
        {t("editor.saveChanges")}
      </Button>
    </div>
  );
}

function CodeTab({
  nodeId,
  nodeData,
}: {
  nodeId: string;
  nodeData: {
    type: string;
    config: Record<string, unknown>;
  };
}) {
  const t = useT();
  const [configJson, setConfigJson] = useState(
    JSON.stringify(nodeData.config ?? {}, null, 2),
  );
  const [jsonError, setJsonError] = useState<string | null>(null);

  const handleSave = useCallback(() => {
    try {
      const parsed = JSON.parse(configJson);
      setJsonError(null);

      useEditorStore.getState().pushUndo();
      useEditorStore.setState((state) => ({
        nodes: state.nodes.map((n) =>
          n.id === nodeId
            ? { ...n, data: { ...n.data, config: parsed } }
            : n,
        ),
        isDirty: true,
      }));

      toast.success(t("editor.configApplied"));
    } catch {
      setJsonError(t("editor.invalidJson"));
    }
  }, [nodeId, configJson, t]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label className="text-xs">{t("editor.configJson")}</Label>
        <textarea
          value={configJson}
          onChange={(e) => {
            setConfigJson(e.target.value);
            setJsonError(null);
          }}
          rows={16}
          className={cn(
            "rounded-md border bg-transparent px-3 py-2 font-mono text-xs text-[hsl(var(--foreground))] placeholder:text-[hsl(var(--muted-foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]",
            jsonError
              ? "border-red-500"
              : "border-[hsl(var(--input))]",
          )}
          placeholder="{}"
        />
        {jsonError && (
          <span className="text-[10px] text-red-500">{jsonError}</span>
        )}
      </div>
      <Button size="sm" onClick={handleSave} className="text-xs">
        {t("editor.applyJsonBtn")}
      </Button>
    </div>
  );
}

// nodeId 는 §1.3 단일 노드 실행 결과(및 일반 실행 시 해당 노드 결과)를 Info 탭에
// 표시하기 위해 추가됐다 — execution-store 의 nodeResults 에서 이 노드의 최신 결과를 찾는다.
function InfoTab({
  nodeType,
  nodeId,
}: {
  nodeType: string;
  nodeId: string;
}) {
  const t = useT();
  const locale = useLocale();
  const definition = getNodeDefinition(nodeType);

  // 단일 노드 실행(§1.3) 등 최근 실행 결과를 Info 탭에 표시한다. nodeResults 는
  // 도착 순서 배열이라 같은 nodeId 의 마지막 항목이 최신 결과(루프 반복 포함).
  const nodeResults = useExecutionStore((s) => s.nodeResults);
  const latestResult = useMemo(() => {
    for (let i = nodeResults.length - 1; i >= 0; i--) {
      if (nodeResults[i].nodeId === nodeId) return nodeResults[i];
    }
    return undefined;
  }, [nodeResults, nodeId]);

  return (
    <div className="flex flex-col gap-4">
      {definition ? (
        <>
          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium text-[hsl(var(--foreground))]">
              {definition.label}
            </span>
            <span className="text-xs text-[hsl(var(--muted-foreground))]">
              {definition.description}
            </span>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[10px] font-medium uppercase text-[hsl(var(--muted-foreground))]">
              {t("editor.categoryLabel")}
            </span>
            <span className="text-xs capitalize" style={{ color: definition.color }}>
              {definition.category}
            </span>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[10px] font-medium uppercase text-[hsl(var(--muted-foreground))]">
              {t("editor.inputsLabel")}
            </span>
            {definition.inputs.length > 0 ? (
              definition.inputs.map((p) => (
                <span key={p.id} className="text-xs text-[hsl(var(--foreground))]">
                  {p.label} ({p.id})
                </span>
              ))
            ) : (
              <span className="text-xs text-[hsl(var(--muted-foreground))]">
                {t("editor.noInputsStartNode")}
              </span>
            )}
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[10px] font-medium uppercase text-[hsl(var(--muted-foreground))]">
              {t("editor.outputsLabel")}
            </span>
            {definition.outputs.map((p) => (
              <span key={p.id} className="text-xs text-[hsl(var(--foreground))]">
                {p.label} ({p.id})
              </span>
            ))}
          </div>
        </>
      ) : (
        <span className="text-xs text-[hsl(var(--muted-foreground))]">
          {t("editor.unknownNodeType")}
        </span>
      )}
      <div className="border-t border-[hsl(var(--border))] pt-3">
        {latestResult ? (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-[hsl(var(--foreground))]">
                {t("editor.nodeResultTitle")}
              </span>
              <span className="text-[10px] font-medium uppercase text-[hsl(var(--muted-foreground))]">
                {latestResult.status}
                {typeof latestResult.duration === "number"
                  ? ` · ${latestResult.duration}ms`
                  : ""}
              </span>
            </div>
            {latestResult.error ? (
              <div className="flex flex-col gap-1">
                <span className="text-[10px] font-medium uppercase text-[hsl(var(--muted-foreground))]">
                  {t("editor.nodeResultError")}
                </span>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-[hsl(var(--muted))] p-2 text-xs text-[hsl(var(--destructive))]">
                  {translateNodeError(
                    latestResult.errorCode,
                    latestResult.error,
                    locale,
                  )}
                </pre>
              </div>
            ) : null}
            <div className="flex flex-col gap-1">
              <span className="text-[10px] font-medium uppercase text-[hsl(var(--muted-foreground))]">
                {t("editor.nodeResultOutput")}
              </span>
              <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all rounded bg-[hsl(var(--muted))] p-2 text-xs text-[hsl(var(--foreground))]">
                {JSON.stringify(latestResult.outputData, null, 2)}
              </pre>
            </div>
          </div>
        ) : (
          <>
            <span className="text-sm text-[hsl(var(--muted-foreground))]">
              {t("editor.noExecutionData")}
            </span>
            <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
              {t("editor.runToSeeResults")}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
