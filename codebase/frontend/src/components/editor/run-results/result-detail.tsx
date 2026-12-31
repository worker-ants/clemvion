import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle,
  XCircle,
  MinusCircle,
  PauseCircle,
  Loader2,
  Ban,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils/cn";
import { getCategoryColor, getNodeDefinition } from "@/lib/node-definitions";
import {
  AI_AGENT_NODE_TYPE,
  INFORMATION_EXTRACTOR_NODE_TYPE,
  SOP_AGENT_NODE_TYPE,
  TEXT_CLASSIFIER_NODE_TYPE,
} from "@/lib/node-definitions/node-types";
import {
  isFinishedResult,
  type NodeResult,
  type ConversationItem,
  type PromptRender,
} from "@/lib/stores/execution-store";
import type { SopCardDrafts } from "@/lib/conversation/sop-prompts";
import { useExecutionInteractionCommands } from "@/lib/websocket/use-execution-interaction-commands";
import { PresentationContent, JsonContent } from "./renderers/presentation-renderers";
import { GenericRenderer } from "./renderers/generic-renderer";
import {
  unwrapNodeOutput,
  isConversationOutput,
  extractAiMetadata,
  extractIeSnapshot,
  type AiMetadata,
  type RagSource,
  type RagDiagnostics,
} from "./output-shape";
import { ExtractedFieldsCard } from "./extracted-fields-card";
import { LlmInformationTab } from "./llm-information-tab";
import { DynamicFormUI } from "./dynamic-form-ui";
import { ButtonBar } from "./button-bar";
import { ConversationInspector, canRetrySystemError } from "./conversation-inspector";
import { BackgroundRunSection } from "./background-run-section";
import { SopTraceTab } from "./sop-trace/sop-trace-tab";
import { parseHistoryMessages } from "./conversation-utils";
import { mergeRagRetrievalItems } from "@/lib/conversation/conversation-utils";
import {
  isLastTurnOpen,
  isOwnAnswer,
  ragDeltasByShownTurn,
} from "@/lib/conversation/node-turns";
import { formatDate } from "@/lib/utils/date";
import { formatDuration } from "./utils";
import { parseButtonConfig, openExternalLink } from "./button-config";
import { useHasRole } from "@/components/auth/role-gate";
import { useLocale, useT, type TFunction } from "@/lib/i18n";
import { translateNodeError } from "@/lib/i18n/backend-labels";
import { usedDefaultOutput } from "@/lib/executions/used-default-output";

/**
 * `outputData.meta.backgroundRunId` 추출 — Background 핸들러가 발급한 UUID v4.
 * 부재 시 (옛 NodeExecution 또는 background 가 아닌 노드) null. 모니터링 API
 * 의 조회 키 (근거: [Background 노드 「출력 구조」](CLE-NODE-BACKGROUND#출력-구조) · [Background 노드 — 본문 실행 모니터링](CLE-NODE-BACKGROUND-RUNS)).
 *
 * **Export 사유**: 단위 테스트(`extract-background-run-id.test.ts`) 가
 * 다양한 부재 케이스(null, 비-object, meta 누락, 비-string)를 잠그도록 외부
 * 노출. 컴포넌트 외부에서 직접 호출하지는 않는다.
 */
export function extractBackgroundRunId(output: unknown): string | null {
  if (output == null || typeof output !== "object") return null;
  const meta = (output as { meta?: unknown }).meta;
  if (meta == null || typeof meta !== "object") return null;
  const value = (meta as { backgroundRunId?: unknown }).backgroundRunId;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * NodeExecution 이 dry-run 으로 실행됐는지 판정 (spec §7.4). 핸들러가 mock
 * 출력에 `_dryRun: true` 마커를 심는다. envelope (`{ output: {...} }`) 와 평면
 * 출력 양쪽을 확인한다.
 */
export function isDryRunOutput(output: unknown): boolean {
  if (output == null || typeof output !== "object") return false;
  const o = output as Record<string, unknown>;
  if (o._dryRun === true) return true;
  const inner = o.output;
  if (inner != null && typeof inner === "object") {
    return (inner as Record<string, unknown>)._dryRun === true;
  }
  return false;
}

function DryRunBadge() {
  return (
    <Badge
      variant="outline"
      className="text-[10px] px-1.5 py-0 text-purple-600 border-purple-300"
    >
      🧪 dry-run
    </Badge>
  );
}

function StatusBadge({ status }: { status: string }) {
  switch (status) {
    case "running":
      return (
        <Badge
          variant="outline"
          className="text-[10px] px-1.5 py-0 text-blue-600 border-blue-300"
        >
          <Loader2
            className="h-2.5 w-2.5 mr-0.5 animate-spin"
            aria-hidden="true"
          />
          Running
        </Badge>
      );
    case "completed":
      return (
        <Badge
          variant="outline"
          className="text-[10px] px-1.5 py-0 text-green-600 border-green-300"
        >
          <CheckCircle className="h-2.5 w-2.5 mr-0.5" aria-hidden="true" />
          Done
        </Badge>
      );
    case "failed":
      return (
        <Badge
          variant="outline"
          className="text-[10px] px-1.5 py-0 text-red-600 border-red-300"
        >
          <XCircle className="h-2.5 w-2.5 mr-0.5" aria-hidden="true" />
          Failed
        </Badge>
      );
    case "skipped":
      return (
        <Badge
          variant="outline"
          className="text-[10px] px-1.5 py-0 text-gray-700 border-gray-300"
        >
          <MinusCircle className="h-2.5 w-2.5 mr-0.5" aria-hidden="true" />
          Skipped
        </Badge>
      );
    case "waiting_for_input":
      return (
        <Badge
          variant="outline"
          className="text-[10px] px-1.5 py-0 text-amber-600 border-amber-300"
        >
          <PauseCircle className="h-2.5 w-2.5 mr-0.5" aria-hidden="true" />
          Waiting
        </Badge>
      );
    case "cancelled":
      return (
        <Badge
          variant="outline"
          className="text-[10px] px-1.5 py-0 text-gray-700 border-gray-300"
        >
          <Ban className="h-2.5 w-2.5 mr-0.5" aria-hidden="true" />
          Cancelled
        </Badge>
      );
    default:
      return null;
  }
}

type DetailTab =
  | "preview"
  | "input"
  | "output"
  | "meta"
  | "port"
  | "status"
  | "llm_usage"
  | "response"
  | "request"
  | "config"
  | "references"
  | "error"
  | "sop_trace";

const AI_NODE_TYPES: ReadonlySet<string> = new Set([
  AI_AGENT_NODE_TYPE,
  INFORMATION_EXTRACTOR_NODE_TYPE,
  TEXT_CLASSIFIER_NODE_TYPE,
]);

/**
 * 에러 줄이 고른 끝난 행의 것이 아닌지. 그러면 화면에 떠 있는 대화도 그 행의 것이 아니라서 저장된 대화를 그린다.
 *
 * - 에러 줄의 행 ID 가 다르면 같은 노드의 다른 행(반복의 앞 회차)이다.
 * - `isFromOtherRow` 가 달렸으면 대화가 다음 행으로 넘어갔다. 다음 행의 턴을 폴링으로 받으면 앞 행의 에러 줄이 남는다.
 *
 * 끝나지 않은 행은 앞 행의 대화를 이어 가므로 여기에 들지 않는다.
 */
function isErrorOfOtherRow(
  { systemError, isFromOtherRow }: ConversationItem,
  row: { status: string; nodeExecutionId?: string },
): boolean {
  if (!isFinishedResult(row) || !row.nodeExecutionId) return false;
  if (isFromOtherRow) return true;
  return !!systemError?.rowId && systemError.rowId !== row.nodeExecutionId;
}

/** 탭을 고른 행과 다른 노드 실행 행인지. 행 ID 를 한쪽이라도 모르면 노드만 견준다. */
function isOtherRow(
  shown: Pick<NodeResult, "nodeId" | "nodeExecutionId"> | null,
  row: NodeResult,
): boolean {
  if (shown?.nodeId !== row.nodeId) return true;
  return (
    !!shown.nodeExecutionId &&
    !!row.nodeExecutionId &&
    shown.nodeExecutionId !== row.nodeExecutionId
  );
}

function isAiNode(nodeType: string): boolean {
  return AI_NODE_TYPES.has(nodeType);
}

interface NodeDetailTabsProps {
  result: NodeResult;
  /** Custom preview content (e.g. interactive buttons/form). When provided, overrides the default PresentationContent preview. */
  previewContent?: React.ReactNode;
  /** Whether to show the preview tab. Defaults to: presentation node with outputData, or previewContent provided. */
  hasPreview?: boolean;
  /**
   * Currently-selected conversation message (from store) — drives the
   * "message-level" view where only a reduced set of tabs applies:
   *   - user / tool / 다른 노드 실행의 답 → Preview only
   *   - assistant → Preview + Response + Request + LLM Usage
   * When `null` we render the node-level view (all tabs, incl. LLM Usage).
   */
  selectedMessage?: ConversationItem | null;
  /**
   * Conversation items to feed `LlmInformationTab` as a fallback for live
   * waiting sessions (where outputData lacks `_turnDebugHistory`).
   */
  conversationMessages?: ConversationItem[];
  /** Lifted active tab — Preview chip 의 References 점프와 동기화하기 위해 controlled. */
  activeTab: DetailTab;
  onActiveTabChange: (tab: DetailTab) => void;
  /** chip 점프 시 References 탭 안에서 자동 스크롤 + 강조할 turn. */
  highlightTurnIndex: number | null;
  /** 같은 turnIndex 로 재점프해도 scrollIntoView 재실행을 위한 카운터. */
  scrollKey: number;
  /** 미리 계산된 AI 메타데이터 — Preview chip 과 References 탭이 동일 객체 공유. */
  aiMetadata: AiMetadata | null;
  /** 「절차 추적」 탭이 조회 API 를 부를 실행 ID. 없으면 탭은 WebSocket 으로 받은 이벤트만 보인다. */
  executionId?: string | null;
}

function NodeDetailTabs({
  result,
  previewContent,
  hasPreview,
  selectedMessage,
  conversationMessages,
  activeTab,
  onActiveTabChange,
  highlightTurnIndex,
  scrollKey,
  aiMetadata,
  executionId = null,
}: NodeDetailTabsProps) {
  const t = useT();
  const isPresentation = result.nodeCategory === "presentation";
  const showPreview = hasPreview ?? (isPresentation && !!result.outputData);
  const aiNode = isAiNode(result.nodeType);
  const messageLevel = selectedMessage != null;
  // 턴 번호는 실행 전체에서 세므로 다른 노드 실행의 답과 같을 수 있다. 그 답의 호출과 검색 기록은 그 노드의 행에 있다.
  const isOwnAnswerSelected =
    selectedMessage != null && isOwnAnswer(selectedMessage);

  const unwrapped = unwrapNodeOutput(result.outputData);

  // Tab visibility:
  //   - Preview is always available when hasPreview (works for both levels).
  //   - Input / Output / Config are node-level concepts — hidden for
  //     message-level selections.
  //   - Response / Request: flattened single-call panes; only when an
  //     assistant message is selected (user / tool messages have no LLM call).
  //     다른 노드 실행의 답이나 주입된 답을 골라도 숨긴다. LLM Usage · References 도 같다.
  //   - LLM Usage: node-level aggregate for AI nodes, plus per-call usage
  //     when an assistant message is selected.
  //   - References: AI 노드에서 KB 가 시도된 경우 노출. node-level (메시지
  //     선택 없음) 과 assistant 메시지 선택 시 노출 — user/tool 메시지는 자체
  //     references 가 없어 숨긴다 (Response/Request/LLM Usage 와 동일 정책).
  //   - Error: only when result.error is set — node-level only.
  const hasMeta = !messageLevel && !!unwrapped.meta && Object.keys(unwrapped.meta).length > 0;
  const hasPort = !messageLevel && unwrapped.port != null;
  const hasStatus = !messageLevel && unwrapped.status != null;
  const selectedTurnRefs = isOwnAnswerSelected
    ? aiMetadata?.turnDebug.find(
        (t) => t.turnIndex === selectedMessage!.turnIndex,
      ) ?? null
    : null;
  const hasReferences =
    aiNode &&
    !!aiMetadata &&
    (messageLevel
      ? !!selectedTurnRefs &&
        (selectedTurnRefs.ragSources.length > 0 ||
          !!selectedTurnRefs.ragDiagnostics?.attempted)
      : aiMetadata.ragSources.length > 0 ||
        !!aiMetadata.ragDiagnostics?.attempted ||
        aiMetadata.turnDebug.some(
          (t) => t.ragSources.length > 0 || !!t.ragDiagnostics?.attempted,
        ));

  const detailTabs: { id: DetailTab; label: string; show: boolean }[] = [
    { id: "preview", label: t("editor.runResults.tabPreview"), show: showPreview },
    { id: "input", label: t("editor.runResults.tabInput"), show: !messageLevel },
    { id: "output", label: t("editor.runResults.tabOutput"), show: !messageLevel },
    { id: "response", label: t("editor.runResults.tabResponse"), show: aiNode && isOwnAnswerSelected },
    { id: "request", label: t("editor.runResults.tabRequest"), show: aiNode && isOwnAnswerSelected },
    {
      id: "llm_usage",
      label: t("editor.runResults.tabLlmUsage"),
      show: aiNode && (!messageLevel || isOwnAnswerSelected),
    },
    { id: "references", label: t("editor.runResults.tabReferences"), show: hasReferences },
    { id: "config", label: t("editor.runResults.tabConfig"), show: !messageLevel },
    { id: "meta", label: t("editor.runResults.tabMeta"), show: hasMeta },
    { id: "port", label: t("editor.runResults.tabPort"), show: hasPort },
    { id: "status", label: t("editor.runResults.tabStatus"), show: hasStatus },
    { id: "error", label: t("editor.runResults.tabError"), show: !messageLevel && !!result.error },
    // CLE-NODE-SOP-OUTPUT 「절차 추적 탭」 — sop_agent 노드 실행의 노드 수준에서만 보인다.
    {
      id: "sop_trace",
      label: t("editor.runResults.tabSopTrace"),
      show: !messageLevel && result.nodeType === SOP_AGENT_NODE_TYPE,
    },
  ];
  const visibleIds = new Set(
    detailTabs.filter((t) => t.show).map((t) => t.id),
  );

  // If the active tab disappears (e.g. user clicks a message and Output
  // hides), fall back through: hasPreview → "preview", else "output" if
  // visible (default for non-presentation nodes that lack a preview), else
  // the first visible tab. Keeps the lifted activeTab="preview" default
  // working for both presentation and data-only nodes.
  const effectiveActiveTab: DetailTab = visibleIds.has(activeTab)
    ? activeTab
    : showPreview
      ? "preview"
      : visibleIds.has("output")
        ? "output"
        : (detailTabs.find((t) => t.show)?.id ?? activeTab);

  // Lifted call-selector state — keeps the chosen call in sync across
  // Response ↔ Request ↔ LLM Usage tab switches (each mounts/unmounts
  // LlmInformationTab, so internal state would otherwise reset). Resets to
  // 0 when the selected assistant message changes via the "adjusting state
  // while rendering" pattern (avoids a setState-in-effect cascade).
  const selectedTurnIndex = isOwnAnswerSelected
    ? selectedMessage!.turnIndex
    : null;
  const [callTurnKey, setCallTurnKey] = useState<number | null>(
    selectedTurnIndex,
  );
  const [selectedCallIndex, setSelectedCallIndex] = useState(0);
  if (selectedTurnIndex !== callTurnKey) {
    setCallTurnKey(selectedTurnIndex);
    setSelectedCallIndex(0);
  }

  return (
    <>
      {/* Tab bar */}
      <div className="shrink-0 flex gap-2 border-b border-[hsl(var(--border))] px-3">
        {detailTabs
          .filter((t) => t.show)
          .map((t) => (
            <button
              key={t.id}
              type="button"
              className={cn(
                "py-1.5 text-xs font-medium transition-colors",
                effectiveActiveTab === t.id
                  ? "border-b-2 border-[hsl(var(--primary))] text-[hsl(var(--foreground))]"
                  : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
              )}
              onClick={() => onActiveTabChange(t.id)}
            >
              {t.label}
            </button>
          ))}
      </div>
      {/* Tab content */}
      <div className="flex-1 overflow-y-auto p-3">
        {effectiveActiveTab === "preview" && (
          previewContent ?? (isPresentation && <PresentationContent result={result} previewOnly />)
        )}
        {effectiveActiveTab === "input" && (
          result.inputData != null
            ? <JsonContent data={result.inputData} />
            : <span className="text-xs text-[hsl(var(--muted-foreground))]">{t("editor.runResults.loadingInput")}</span>
        )}
        {effectiveActiveTab === "output" && (
          <OutputTabContent
            unwrapped={unwrapped}
            aiMetadata={aiMetadata}
            ieSnapshot={extractIeSnapshot(result.outputData)}
          />
        )}
        {effectiveActiveTab === "response" && isOwnAnswerSelected && (
          <LlmInformationTab
            key={`msg-${selectedMessage!.turnIndex}`}
            result={result}
            mode="single-call"
            targetTurnIndex={selectedMessage!.turnIndex}
            conversationMessages={conversationMessages}
            forcedSubTab="response"
            selectedCallIndex={selectedCallIndex}
            onSelectCallIndex={setSelectedCallIndex}
          />
        )}
        {effectiveActiveTab === "request" && isOwnAnswerSelected && (
          <LlmInformationTab
            key={`msg-${selectedMessage!.turnIndex}`}
            result={result}
            mode="single-call"
            targetTurnIndex={selectedMessage!.turnIndex}
            conversationMessages={conversationMessages}
            forcedSubTab="request"
            selectedCallIndex={selectedCallIndex}
            onSelectCallIndex={setSelectedCallIndex}
          />
        )}
        {effectiveActiveTab === "llm_usage" && (
          isOwnAnswerSelected ? (
            <LlmInformationTab
              key={`msg-${selectedMessage!.turnIndex}`}
              result={result}
              mode="single-call"
              targetTurnIndex={selectedMessage!.turnIndex}
              conversationMessages={conversationMessages}
              forcedSubTab="usage"
              selectedCallIndex={selectedCallIndex}
              onSelectCallIndex={setSelectedCallIndex}
            />
          ) : (
            <LlmInformationTab
              key="aggregate"
              result={result}
              mode="aggregate"
              conversationMessages={conversationMessages}
            />
          )
        )}
        {effectiveActiveTab === "references" && aiMetadata && (
          <ReferencesTabContent
            meta={aiMetadata}
            highlightTurnIndex={highlightTurnIndex}
            scrollKey={scrollKey}
            selectedMessage={selectedMessage ?? null}
          />
        )}
        {effectiveActiveTab === "config" && (
          <ConfigTabContent unwrapped={unwrapped} />
        )}
        {effectiveActiveTab === "meta" && (
          <MetaTabContent
            meta={unwrapped.meta}
            aiMetadata={aiMetadata}
          />
        )}
        {effectiveActiveTab === "port" && (
          <SingleValueTab
            label={t("editor.runResults.tabPort")}
            value={unwrapped.port}
            hint={t("editor.runResults.portHint")}
          />
        )}
        {effectiveActiveTab === "status" && (
          <SingleValueTab
            label={t("editor.runResults.tabStatus")}
            value={unwrapped.status}
            hint={t("editor.runResults.statusHint")}
          />
        )}
        {effectiveActiveTab === "error" && (
          <ErrorTabContent error={result.error} errorCode={result.errorCode} />
        )}
        {effectiveActiveTab === "sop_trace" && (
          <SopTraceTab
            executionId={executionId}
            result={result}
            conversationMessages={conversationMessages}
          />
        )}
      </div>
    </>
  );
}

/**
 * Output tab — shows the actual produced value. `meta`, `port`, and `status`
 * are surfaced as dedicated tabs (see `MetaTabContent` / `SingleValueTab`)
 * rather than pills here, so each is inspectable as a first-class variable.
 * For AI nodes, a 2-column metadata grid (Model / Tokens / Turn Count / Tool
 * Calls) still anchors the top of this tab for scanability.
 */
function OutputTabContent({
  unwrapped,
  aiMetadata,
  ieSnapshot,
}: {
  unwrapped: ReturnType<typeof unwrapNodeOutput>;
  aiMetadata: AiMetadata | null;
  ieSnapshot: ReturnType<typeof extractIeSnapshot>;
}) {
  return (
    <div className="space-y-3">
      {aiMetadata && <AiMetadataGrid meta={aiMetadata} />}
      {ieSnapshot && (
        <ExtractedFieldsCard
          fields={ieSnapshot.fields}
          schema={ieSnapshot.schema}
          retryInfo={ieSnapshot.retry}
        />
      )}
      <JsonContent data={unwrapped.output} />
      {!unwrapped.isStructured && (
        <p className="text-[10px] italic text-[hsl(var(--muted-foreground))]">
          Legacy output shape — config/meta not separately recorded.
        </p>
      )}
    </div>
  );
}

/**
 * Meta tab — shows observability metadata (durationMs, statusCode, token
 * counts, etc.). For AI nodes, surfaces the same 2-column grid as the Output
 * tab so users who open Meta first still see canonical fields. The full raw
 * JSON always renders below to expose every field handlers emit.
 */
function MetaTabContent({
  meta,
  aiMetadata,
}: {
  meta: Record<string, unknown> | null;
  aiMetadata: AiMetadata | null;
}) {
  if (!meta) {
    return (
      <span className="text-xs text-[hsl(var(--muted-foreground))]">
        This node didn&apos;t record meta — it may be a handler still on the
        legacy output shape.
      </span>
    );
  }
  return (
    <div className="space-y-3">
      {aiMetadata && <AiMetadataGrid meta={aiMetadata} />}
      <JsonContent data={meta} />
    </div>
  );
}

/** Simple label + value card for single-scalar tabs (Port, Status). */
function SingleValueTab({
  label,
  value,
  hint,
}: {
  label: string;
  value: string | null;
  hint: string;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className="text-[10px] uppercase tracking-wide text-[hsl(var(--muted-foreground))]">
          {label}
        </span>
        <code className="rounded bg-[hsl(var(--muted))] px-2 py-0.5 text-xs text-[hsl(var(--foreground))]">
          {value ?? "—"}
        </code>
      </div>
      <p className="text-[10px] text-[hsl(var(--muted-foreground))]">{hint}</p>
    </div>
  );
}

/**
 * 오류 탭의 본문. 문구를 한국어로 바꿨으면 백엔드의 원문 메시지도 아래에 보인다. 한국어 문구는 코드마다
 * 하나라서 이번 실행의 원인(쿼리의 어느 자리가 틀렸는지, 코드가 던진 메시지)은 원문에만 있다.
 */
function ErrorTabContent({
  error,
  errorCode,
}: {
  error: string | undefined;
  errorCode: string | undefined;
}) {
  const t = useT();
  const locale = useLocale();
  if (!error) return null;
  const text = translateNodeError(errorCode, error, locale);
  return (
    <div className="space-y-3">
      <JsonContent data={text} />
      {text !== error && (
        <div>
          <p className="mb-1 text-xs font-medium text-[hsl(var(--muted-foreground))]">
            {t("editor.runResults.errorOriginalMessage")}
          </p>
          <JsonContent data={error} />
        </div>
      )}
    </div>
  );
}

/**
 * 2-column label-value grid of canonical AI metadata. Hides rows whose value
 * is missing and is only optional for that node type (turnCount / toolCalls),
 * so Text Classifier's grid stays compact.
 */
function AiMetadataGrid({ meta }: { meta: AiMetadata }) {
  const t = useT();
  const rows: Array<{ label: string; value: string }> = [];
  rows.push({ label: t("editor.runResults.metaModel"), value: meta.model ?? "-" });
  rows.push({
    label: t("editor.runResults.metaTotalTokens"),
    value: meta.totalTokens != null ? String(meta.totalTokens) : "-",
  });
  rows.push({
    label: t("editor.runResults.metaRequestTokens"),
    value: meta.requestTokens != null ? String(meta.requestTokens) : "-",
  });
  rows.push({
    label: t("editor.runResults.metaResponseTokens"),
    value: meta.responseTokens != null ? String(meta.responseTokens) : "-",
  });
  rows.push({
    label: t("editor.runResults.metaThinkingTokens"),
    value: meta.thinkingTokens != null ? String(meta.thinkingTokens) : "-",
  });
  if (meta.turnCount != null) {
    rows.push({ label: t("editor.runResults.metaTurnCount"), value: String(meta.turnCount) });
  }
  if (meta.toolCalls != null) {
    rows.push({ label: t("editor.runResults.metaToolCalls"), value: String(meta.toolCalls) });
  }

  return (
    <div className="grid grid-cols-2 gap-2 text-xs">
      {rows.map((r) => (
        <div key={r.label} className="contents">
          <div className="text-[hsl(var(--muted-foreground))]">{r.label}</div>
          <div className="text-[hsl(var(--foreground))]">{r.value}</div>
        </div>
      ))}
    </div>
  );
}

/**
 * RAG references — AI Agent 응답 생성에 활용된 KB 청크 목록과 진단을 한눈에 보여준다.
 * 백엔드는 meta.ragSources / meta.ragDiagnostics 로 항상 채워서 보내므로, 사용자는
 * "왜 KB 가 안 잡혔는지" 또는 "어떤 문서를 참조했는지" 를 즉시 확인할 수 있다.
 */
function RagReferencesSection({
  sources,
  diagnostics,
}: {
  sources: RagSource[];
  diagnostics: RagDiagnostics | null;
}) {
  const t = useT();
  // 한 번도 RAG 가 시도되지 않았고 sources 도 없으면 섹션 숨김 (KB 미사용 노드).
  if (!diagnostics && sources.length === 0) return null;
  if (diagnostics && !diagnostics.attempted && sources.length === 0) {
    return (
      <div className="rounded border border-dashed border-[hsl(var(--border))] p-2 text-xs text-[hsl(var(--muted-foreground))]">
        <div className="font-medium">{t("editor.runResults.references")}</div>
        <div className="mt-1">
          {ragSkipReasonLabel(diagnostics.skipReason, t)}
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-2 rounded border border-[hsl(var(--border))] p-2">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium">{t("editor.runResults.references")}</span>
        <span className="text-[hsl(var(--muted-foreground))]">
          {t("editor.runResults.chunkCount", { count: sources.length })}
          {diagnostics
            ? ` · ${t("editor.runResults.kbCount", { count: diagnostics.searchedKbCount })}`
            : ""}
        </span>
      </div>
      {diagnostics && diagnostics.queriesUsed.length > 0 && (
        <div className="text-[10px] text-[hsl(var(--muted-foreground))]">
          {t("editor.runResults.queriesUsed")}{" "}
          {diagnostics.queriesUsed.map((q, i) => (
            <span
              key={`${q}-${i}`}
              className="ml-1 inline-block rounded bg-[hsl(var(--muted))] px-1 py-0.5 font-mono"
            >
              {q}
            </span>
          ))}
        </div>
      )}
      {sources.length === 0 && diagnostics?.skipReason && (
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          {ragSkipReasonLabel(diagnostics.skipReason, t)}
        </p>
      )}
      {sources.length > 0 && (
        <ul className="space-y-1.5">
          {sources.map((s, i) => (
            // Suffix the position so a duplicate `chunkId` (e.g. legacy run
            // payloads persisted before the RagAccumulator dedupe was added)
            // doesn't trigger a React key-collision warning.
            <li
              key={`${s.chunkId}-${i}`}
              className="rounded bg-[hsl(var(--muted)/0.4)] p-1.5 text-xs"
            >
              <div className="flex items-center gap-1.5">
                <span className="truncate font-medium">{s.documentName}</span>
                <span className="ml-auto shrink-0 font-mono text-[10px] text-[hsl(var(--muted-foreground))]">
                  {s.score.toFixed(2)}
                </span>
                {s.origin && (
                  <span className="shrink-0 rounded bg-[hsl(var(--background))] px-1 py-0.5 font-mono text-[10px] text-[hsl(var(--muted-foreground))]">
                    {s.origin}
                  </span>
                )}
              </div>
              <div className="mt-1 line-clamp-3 whitespace-pre-wrap text-[hsl(var(--muted-foreground))]">
                {s.content}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ragSkipReasonLabel(
  reason: RagDiagnostics["skipReason"] | undefined,
  t: TFunction,
): string {
  switch (reason) {
    case "empty_kb_list":
      return t("editor.runResults.ragNoKbConfigured");
    case "empty_user_prompt":
      return t("editor.runResults.ragEmptyUserPrompt");
    case "kb_unsearchable":
      return t("editor.runResults.ragKbUnsearchable");
    case "search_failed":
      return t("editor.runResults.ragSearchFailed");
    case "no_results":
      return t("editor.runResults.ragNoResults");
    default:
      return t("editor.runResults.ragNotRun");
  }
}

/**
 * References 탭 — AI Agent / Information Extractor 응답 생성에 사용된 KB 청크를
 * "노드 전체 누적 요약 + turn 단위 그룹" 으로 보여준다. Preview 탭 chip 에서
 * 점프해 오는 진입점이며, `highlightTurnIndex` 가 주어지면 그 turn 그룹을
 * 자동 스크롤 + 강조 outline 으로 사용자 시선을 안내한다.
 *
 * `scrollKey` 는 같은 turnIndex 로 재점프했을 때도 effect 를 재실행시키기 위한
 * 카운터 — chip 클릭마다 부모가 +1 한다.
 *
 * assistant 메시지가 선택된 경우(message-level) 에는 그 메시지의 turn 만 단일
 * 그룹으로 보여주고 노드 전체 누적 요약은 생략한다 — 사용자가 "이 응답에서
 * 사용된 references" 만 보고 싶어하는 흐름.
 */
function ReferencesTabContent({
  meta,
  highlightTurnIndex,
  scrollKey,
  selectedMessage,
}: {
  meta: AiMetadata;
  highlightTurnIndex: number | null;
  scrollKey: number;
  selectedMessage: ConversationItem | null;
}) {
  const t = useT();
  const isMessageLevel = selectedMessage?.type === "assistant";
  const turnEntries = isMessageLevel
    ? meta.turnDebug.filter((t) => t.turnIndex === selectedMessage!.turnIndex)
    : meta.turnDebug.filter(
        (t) => t.ragSources.length > 0 || !!t.ragDiagnostics?.attempted,
      );
  const refMap = useRef(new Map<number, HTMLLIElement | null>());

  useEffect(() => {
    if (highlightTurnIndex == null) return;
    const el = refMap.current.get(highlightTurnIndex);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [highlightTurnIndex, scrollKey]);

  // turnDebug 가 비어있는 (legacy / 단일턴) 경우엔 노드 전체 누적만 단일 카드로.
  if (turnEntries.length === 0) {
    return (
      <div className="space-y-3">
        <RagReferencesSection
          sources={meta.ragSources}
          diagnostics={meta.ragDiagnostics}
        />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {!isMessageLevel && (
        <NodeAggregateRagSummary
          sources={meta.ragSources}
          diagnostics={meta.ragDiagnostics}
          turnCount={turnEntries.length}
        />
      )}
      <ul className="space-y-2">
        {turnEntries.map((entry) => (
          <li
            key={entry.turnIndex}
            ref={(el) => {
              if (el) refMap.current.set(entry.turnIndex, el);
              else refMap.current.delete(entry.turnIndex);
            }}
            className={cn(
              "rounded border border-[hsl(var(--border))] p-2 transition-shadow",
              highlightTurnIndex === entry.turnIndex &&
                "border-[hsl(var(--primary))] shadow-[0_0_0_1px_hsl(var(--primary))]",
            )}
          >
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-medium">
                {t("editor.runResults.turnLabel", { index: entry.turnIndex })}
              </span>
              <span className="text-[hsl(var(--muted-foreground))]">
                {t("editor.runResults.chunkCount", { count: entry.ragSources.length })}
                {entry.ragDiagnostics
                  ? ` · ${t("editor.runResults.kbCount", { count: entry.ragDiagnostics.searchedKbCount })}`
                  : ""}
              </span>
            </div>
            <RagReferencesSection
              sources={entry.ragSources}
              diagnostics={entry.ragDiagnostics}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 노드 전체 누적 RAG 요약 — References 탭의 상단 헤더 카드. */
function NodeAggregateRagSummary({
  sources,
  diagnostics,
  turnCount,
}: {
  sources: RagSource[];
  diagnostics: RagDiagnostics | null;
  turnCount: number;
}) {
  const t = useT();
  const totalChunks = sources.length;
  return (
    <div className="rounded border border-[hsl(var(--border))] bg-[hsl(var(--muted)/0.3)] p-2 text-xs">
      <div className="flex items-center justify-between">
        <span className="font-medium">{t("editor.runResults.nodeTotal")}</span>
        <span className="text-[hsl(var(--muted-foreground))]">
          {t("editor.runResults.chunksAcrossTurns", {
            chunks: totalChunks,
            turns: turnCount,
          })}
          {diagnostics
            ? ` · ${t("editor.runResults.kbCount", { count: diagnostics.searchedKbCount })}`
            : ""}
        </span>
      </div>
      {diagnostics && diagnostics.queriesUsed.length > 0 && (
        <div className="mt-1 text-[10px] text-[hsl(var(--muted-foreground))]">
          {t("editor.runResults.queries")}{" "}
          {diagnostics.queriesUsed.map((q, i) => (
            <span
              key={`${q}-${i}`}
              className="ml-1 inline-block rounded bg-[hsl(var(--background))] px-1 py-0.5 font-mono"
            >
              {q}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Config tab — shows the resolved settings the node actually executed with.
 * Uses the handler-echoed `config` when the new shape is in effect; otherwise
 * reports that no config was captured (the node is still on the legacy shape).
 */
function ConfigTabContent({
  unwrapped,
}: {
  unwrapped: ReturnType<typeof unwrapNodeOutput>;
}) {
  const t = useT();
  const echo = unwrapped.config;
  if (!echo || Object.keys(echo).length === 0) {
    return (
      <span className="text-xs text-[hsl(var(--muted-foreground))]">
        {t("editor.runResults.configMissing")}
      </span>
    );
  }
  return <JsonContent data={echo} />;
}

interface ResultDetailProps {
  result: NodeResult | null;
  /**
   * 실행 전체가 dry-run 인지(execution-level). node output 의 `_dryRun` 마커는
   * effect 노드에만 심기므로(spec/5-system/13-replay-rerun §7.2/§7.3), dry-run
   * 실행 중 정상 실행된 비-effect 노드(Logic/Flow/Data/AI 등)에도 dry-run 배지를
   * 표시하려면 이 execution-level 플래그가 필요하다. 미전달 시 false — output
   * 마커에만 의존하는 소비처(에디터 run-results drawer)는 기존 동작 유지.
   */
  executionDryRun?: boolean;
  /**
   * spec §6.1.d.ii + spec/conventions/interaction-type-registry.md §1.2 —
   * 그래프 Form 노드 (`interactionType: 'form'`) 한정. `ai_form_render` 는
   * `isWaitingConversation` 으로 흡수되어 timeline 인라인 렌더.
   */
  isWaitingForm: boolean;
  formConfig: unknown;
  isWaitingButtons: boolean;
  buttonConfig: unknown;
  isWaitingConversation: boolean;
  conversationConfig: unknown;
  conversationMessages: ConversationItem[];
  selectedConversationItemIndex: number | null;
  isWaitingAiResponse: boolean;
  executionId: string | null;
  /** 그래프 Form 노드 standalone form 제출 resume — `resumeFromForm` 매핑. */
  onFormSubmit: () => void;
  /**
   * AI Agent `render_form` 활성 form 제출 resume — `resumeFromAiRenderForm`
   * 매핑. spec §9.7.1 + §9.9 Inv-7 — multi-turn 컨텍스트 보존
   * (`pendingFormToolCall` 만 nested null).
   */
  onAiRenderFormSubmit?: () => void;
  /**
   * SOP 확인 카드 응답 resume — `resumeFromSopConfirmation` 매핑. 카드만 내리고 나머지 대화 대기
   * 맥락은 보존한다(CLE-IX-TYPES 처리 분기 매트릭스 `sop_confirmation` (f)). 응답을 WebSocket 이나 REST 로
   * 보낸 뒤에만 부른다. 보내지 못했으면 부르지 않아 카드가 남는다. 미전달이거나 `executionId` 가 없으면 카드
   * 버튼을 잠근다.
   */
  onSopConfirmationRespond?: () => void;
  /**
   * spec §6.1.d.ii — `ai_form_render` 활성 form 의 toolCallId. assistant turn
   * timeline 안에서 매칭 form payload 만 interactive 로 렌더.
   */
  pendingFormToolCallId?: string | null;
  /**
   * 확인 카드 · `render_form` 폼을 새로 그릴 때와 그때 채울 값. store 의 `promptRender` 다. 보낸 응답이 실패하면
   * store 가 카드 · 폼을 되돌리면서 이 값을 바꾼다(CLE-EXEC-PREVIEW-STORE 「보낸 카드 응답과 폼이 실패했을 때」).
   */
  promptRender?: PromptRender;
  onButtonClick: () => void;
  onConversationEnd: () => void;
  /** 보낸 명령이 실패했을 때 부른다. 실행 상세 화면이 입력 대기를 되살리는 신호로 쓴다. */
  onCommandFailed?: () => void;
  /**
   * Dispatches a change to the shared conversation-item selection. Called
   * when the user clicks a message inside the Preview-tab conversation or
   * hits "← Back to conversation". The drawer wires this to the execution
   * store's `selectConversationItem` so timeline and detail stay in sync.
   */
  onSelectConversationItem?: (index: number | null) => void;
}

export function ResultDetail({
  result,
  executionDryRun = false,
  isWaitingForm,
  formConfig,
  isWaitingButtons,
  buttonConfig,
  isWaitingConversation,
  conversationConfig,
  conversationMessages,
  selectedConversationItemIndex,
  isWaitingAiResponse,
  executionId,
  onFormSubmit,
  onAiRenderFormSubmit,
  onSopConfirmationRespond,
  pendingFormToolCallId,
  promptRender,
  onButtonClick,
  onConversationEnd,
  onCommandFailed,
  onSelectConversationItem,
}: ResultDetailProps) {
  const t = useT();
  const commands = useExecutionInteractionCommands(
    executionId,
    onCommandFailed,
  );
  // 실행을 이어 가는 입력은 편집자 이상만 쓴다(REQ-WSPACE-074 · 075). 서버도 막지만 뷰어가 보내고 거절당하지 않게
  // 여기서 한 번만 판정해 하위 컴포넌트의 입력을 끈다.
  const isReadOnly = !useHasRole("editor");

  const handleSelectMessage = useCallback(
    (index: number) => onSelectConversationItem?.(index),
    [onSelectConversationItem],
  );
  const handleBackToConversation = useCallback(
    () => onSelectConversationItem?.(null),
    [onSelectConversationItem],
  );

  const handleFormSubmit = useCallback(
    (data: Record<string, unknown>) => {
      if (!executionId) return;
      commands.submitForm(data);
      onFormSubmit();
    },
    [executionId, commands, onFormSubmit],
  );

  // spec/4-nodes/3-ai/1-ai-agent.md §6.1.d.ii + spec §12.5 — AI Agent
  // `render_form` 활성 form 제출 콜백. 그래프 form 노드와 달리 multi-turn
  // 컨텍스트 (waitingNodeId / waitingInteractionType: 'ai_form_render' /
  // 그 외 conversationConfig / isWaitingAiResponse: true) 를 보존하고
  // `pendingFormToolCall` 만 nested null patch (`resumeFromAiRenderForm`).
  // ConversationInspector → AssistantPresentationsBlock case "form" active
  // 분기에서 본 콜백이 호출된다. 실행 ID 가 없어 보내지 못하면 폼을 내리지 않는다.
  const handleAiRenderFormSubmit = useCallback(
    (data: Record<string, unknown>) => {
      if (commands.submitForm(data)) onAiRenderFormSubmit?.();
    },
    [commands, onAiRenderFormSubmit],
  );

  // SOP 확인 카드 응답(CLE-NODE-SOP-CARD 「표면별 표시와 응답」). `submit_form` 으로 보내고 화면에는 서버가
  // 대화 기록에 남기는 버튼 문구를 사용자 메시지로 넣는다. 보낸 뒤 카드만 내린다.
  // 실행 ID 가 없으면 보낼 곳이 없으므로 콜백을 넘기지 않아 카드 버튼을 잠근다.
  const handleSopCardRespond = useMemo(
    () =>
      executionId && onSopConfirmationRespond
        ? (
            formData: Record<string, unknown>,
            decisionText: string,
            sopCardDrafts: SopCardDrafts,
          ) => {
            const sent = commands.submitForm(formData, {
              optimisticUserText: decisionText,
              sopCardDrafts,
            });
            if (sent) onSopConfirmationRespond();
            return sent;
          }
        : undefined,
    [executionId, commands, onSopConfirmationRespond],
  );

  // 버튼 · 대화 명령은 소켓이 끊겨 있으면 보내지 않는다(CLE-T-5P1ADY). 보내지 못했으면
  // 입력 대기 표시를 풀지 않아 사용자가 연결이 돌아온 뒤 다시 누를 수 있다.
  const handlePortButtonClick = useCallback(
    (buttonId: string) => {
      if (!executionId) return;
      if (!commands.clickButton(buttonId)) return;
      onButtonClick();
    },
    [executionId, commands, onButtonClick],
  );

  const handleContinueClick = useCallback(() => {
    if (!executionId) return;
    if (!commands.clickContinue()) return;
    onButtonClick();
  }, [executionId, commands, onButtonClick]);

  const handleLinkButtonClick = useCallback((url: string) => {
    openExternalLink(url);
  }, []);

  // 보냈는지를 돌려줘 대화 입력창이 보내지 못한 글을 지우지 않게 한다(CLE-T-5P1ADY).
  const handleSendMessage = useCallback(
    (message: string): boolean => {
      if (!executionId || !result) return false;
      return commands.sendMessage(result.nodeId, message);
    },
    [executionId, result, commands],
  );

  const handleEndConversation = useCallback(() => {
    if (!executionId || !result) return;
    if (!commands.endConversation(result.nodeId)) return;
    onConversationEnd();
  }, [executionId, result, commands, onConversationEnd]);

  // spec/conventions/conversation-thread.md §9.10 CT-S11 — `system_error`
  // 항목의 `[다시 시도]` 버튼이 execution.retry_last_turn 명령을 보낸다.
  // node-execution-id 는 system_error item 의 systemError.nodeId 가 아닌
  // backend 가 보낸 ConversationItem.systemError.nodeId 가 host node 의
  // nodeId (NodeExecution 의 nodeId 가 아님). row 단위 식별은 backend 가
  // payload 의 nodeExecutionId 에서 lookup — 본 UI 는 인자로 받은
  // nodeExecutionId 를 그대로 송신 (SystemErrorRow 의 button click 핸들러
  // 에서 host node 의 NodeExecution row id 를 알아내 전달).
  const handleRetryLastTurn = useCallback(
    (nodeExecutionId: string) => {
      if (!executionId) return;
      commands.retryLastTurn(nodeExecutionId);
    },
    [executionId, commands],
  );

  // Lifted active tab + highlight — Preview chip 의 References 탭 점프와
  // 동기화하기 위해 ResultDetail 이 단일 source-of-truth 역할.
  // `scrollKey` 는 같은 turnIndex 로 재진입할 때도 effect 를 재트리거해
  // References 탭이 스크롤 복원되도록 하는 카운터.
  const [activeTab, setActiveTab] = useState<DetailTab>("preview");
  // 탭을 고른 노드 실행 행. 같은 노드라도 반복의 다른 회차나 재시도한 행이면 다른 행이다.
  const [activeTabRow, setActiveTabRow] = useState<Pick<
    NodeResult,
    "nodeId" | "nodeExecutionId"
  > | null>(null);
  // 행이 바뀔 때마다 올려 `NodeDetailTabs` 를 새로 띄운다. 고른 호출도 함께 처음으로 돌아간다.
  const [tabsResetCount, setTabsResetCount] = useState(0);
  const [highlightTurnIndex, setHighlightTurnIndex] = useState<number | null>(
    null,
  );
  const [scrollKey, setScrollKey] = useState(0);
  // React 권장 "Storing information from previous renders" 패턴 — prop 기반
  // state 리셋은 useEffect 가 아니라 render 중 setState 로 즉시 적용해 한 사이클
  // 깜빡임을 방지한다.
  // https://react.dev/reference/react/useState#storing-information-from-previous-renders
  if (result && isOtherRow(activeTabRow, result)) {
    setActiveTabRow({
      nodeId: result.nodeId,
      nodeExecutionId: result.nodeExecutionId,
    });
    setTabsResetCount((count) => count + 1);
    // spec/3-workflow-editor/3-execution.md §10.6.1 디폴트 탭 우선순위 —
    // "1. Error 최우선" 의 예외: AI 대화형 노드가 오류로 종결되면 Preview 우선.
    // system_error 가 thread 안에 인라인 표시되므로 오류 정보는 미리보기에서
    // 그대로 읽히고, Error 탭으로 강제 점프하면 대화 시간축이 끊긴다.
    // retryable 여부와 무관 (Rationale: conversation-thread.md §8.5).
    const isConversationResult =
      isWaitingConversation || isConversationOutput(result.outputData);
    setActiveTab(result.error && !isConversationResult ? "error" : "preview");
    setHighlightTurnIndex(null);
  } else if (result?.nodeExecutionId && !activeTabRow?.nodeExecutionId) {
    // 행 ID 가 나중에 붙었다. 같은 행이므로 보던 탭을 두고 ID 만 적는다.
    setActiveTabRow({
      nodeId: result.nodeId,
      nodeExecutionId: result.nodeExecutionId,
    });
  }

  const handleActiveTabChange = useCallback((tab: DetailTab) => {
    setActiveTab(tab);
    if (tab !== "references") setHighlightTurnIndex(null);
  }, []);
  const handleJumpToReferences = useCallback((turnIndex: number) => {
    setActiveTab("references");
    setHighlightTurnIndex(turnIndex);
    setScrollKey((k) => k + 1);
  }, []);

  const storedAiMetadata = useMemo(
    () => (result ? extractAiMetadata(result.outputData) : null),
    [result],
  );

  if (!result) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-[hsl(var(--muted-foreground))]">
        Select a node to view details
      </div>
    );
  }

  const definition = getNodeDefinition(result.nodeType);
  const categoryColor = getCategoryColor(result.nodeCategory);
  const isPresentation = result.nodeCategory === "presentation";

  // spec/conventions/conversation-thread.md §9.9 Inv-8 — `status` 를 게이트로
  // 쓰지 않는다. 엔진은 실패 시에도 outputData 를 영속·emit 하므로 (실행 엔진
  // §7.9) status 는 대화 데이터의 존재 여부와 무관한 축이다. 옛 코드는
  // `status === 'completed'` 를 요구해, 대화가 outputData 에 그대로 있는데도
  // 오류 종결 노드의 미리보기 탭이 통째로 사라졌다.
  const isConversationHistory = isConversationOutput(result.outputData);

  const isConversationNode = isWaitingConversation || isConversationHistory;

  // Conversation nodes (AI Agent / Information Extractor) used to take over
  // the entire detail panel — losing access to Output/Config tabs. Now they
  // share NodeDetailTabs and the conversation view lives inside the Preview
  // tab so the user can still inspect the raw output.
  // `cancelled` 는 `failed` 와 같은 탭 배치를 쓴다(CLE-EXEC-RUN-DRAWER 「결과 상세 탭」).
  const showTabs =
    isConversationNode ||
    result.status === "completed" ||
    result.status === "failed" ||
    result.status === "cancelled" ||
    result.status === "waiting_for_input";

  // spec/conventions/conversation-thread.md §9.3 "오류 종결 · live" 행 — 동일
  // 대화의 두 매체 중 store 사본만 `system_error.nodeExecutionId` 를 보유해
  // [다시 시도] 를 활성화할 수 있다 (§1.2.1). 해당 노드의 system_error 를 store
  // 가 들고 있으면 (= live 세션) store 를 우선하고, 없으면 (새로고침·이력 화면)
  // outputData 재구성으로 폴백한다 — 그 경로는 retry 를 자동 suppress 한다.
  const hasLiveSystemError = conversationMessages.some(
    (item) =>
      item.type === "system_error" &&
      item.systemError?.nodeId === result.nodeId &&
      !isErrorOfOtherRow(item, result),
  );
  const historyMessages = isConversationHistory
    ? parseHistoryMessages(result.outputData)
    : [];
  const baseConversationMessages =
    isWaitingConversation || hasLiveSystemError
      ? conversationMessages
      : historyMessages;
  // CLE-EXEC-PREVIEW 의 Inv-9 — 🔎 `rag` 행 · 📚 chip(`turnRefIndex`) · References 탭은
  // **동일 소스**(`aiMetadata.turnDebug`)에서 만들어야 같은 sources[] 를 보인다. 저장된
  // 턴 번호는 노드가 센 것이라 셋에 나눠 주기 전에 화면의 턴 번호로 바꾼다.
  // useMemo 를 쓰지 않는다 — 이 계산부는 `if (!result) return` **이후**라 훅을
  // 호출하면 조건부 훅이 되어 "Rendered more hooks than during the previous
  // render" 로 깨진다. 기존 `effectiveConversationMessages` 도 같은 이유로 순수
  // 계산이었다.
  const aiMetadata = storedAiMetadata && {
    ...storedAiMetadata,
    turnDebug: ragDeltasByShownTurn(
      baseConversationMessages,
      storedAiMetadata.turnDebug,
      isLastTurnOpen(result.outputData),
    ),
  };
  const effectiveConversationMessages = mergeRagRetrievalItems(
    baseConversationMessages,
    aiMetadata?.turnDebug ?? [],
  );
  // turnIndex → 그 턴에서 사용된 KB 청크. ConversationInspector 의 chip 이
  // assistant 메시지마다 자기 turnIndex 로 lookup 한다.
  const turnRefIndex = new Map<number, RagSource[]>(
    aiMetadata?.turnDebug.map((t) => [t.turnIndex, t.ragSources]),
  );

  const conversationPreview = isWaitingConversation ? (
    <ConversationInspector
      result={result}
      // live 분기도 병합 배열을 넘긴다 — raw store prop 을 넘기면 (a) 🔎 행이
      // live Preview 에 아예 안 나오고 (b) `ResultTimeline`(병합 배열) 과
      // 인덱스 공간이 갈려 공유 `selectedConversationItemIndex` 가 서로 다른
      // 항목을 가리킨다. 두 surface 는 항상 동일 배열을 봐야 한다 (§9.6·Inv-5).
      conversationMessages={effectiveConversationMessages}
      selectedItemIndex={selectedConversationItemIndex}
      isLive={true}
      isWaitingAiResponse={isWaitingAiResponse}
      conversationConfig={conversationConfig}
      onSendMessage={handleSendMessage}
      onEndConversation={handleEndConversation}
      onSelectMessage={handleSelectMessage}
      onBackToConversation={handleBackToConversation}
      turnRefIndex={turnRefIndex}
      onJumpToReferences={handleJumpToReferences}
      onRetryLastTurn={handleRetryLastTurn}
      pendingFormToolCallId={pendingFormToolCallId}
      onSubmitForm={handleAiRenderFormSubmit}
      onRespondSopCard={handleSopCardRespond}
      promptRender={promptRender}
      isReadOnly={isReadOnly}
    />
  ) : isConversationHistory ? (
    // 정상 종결(completed)과 오류 종결(failed) 모두 여기로 온다 — Inv-8 에 따라
    // status 로 게이트하지 않는다. live 오류 종결은 store 사본을 써서 인스펙터의
    // [다시 시도] 가 활성화되고, 새로고침 후 이력 화면은 outputData 재구성이라
    // system_error 에 nodeExecutionId 가 없어 SystemErrorRow 가 자동 suppress
    // 한다 (showRetry = retryable && !!onRetry && !!nodeExecutionId).
    <ConversationInspector
      result={result}
      conversationMessages={effectiveConversationMessages}
      selectedItemIndex={selectedConversationItemIndex}
      isLive={false}
      isWaitingAiResponse={false}
      conversationConfig={null}
      onSendMessage={() => false}
      onEndConversation={() => {}}
      onSelectMessage={handleSelectMessage}
      onBackToConversation={handleBackToConversation}
      turnRefIndex={turnRefIndex}
      onJumpToReferences={handleJumpToReferences}
      onRetryLastTurn={handleRetryLastTurn}
      isReadOnly={isReadOnly}
    />
  ) : null;

  const selectedMessage =
    isConversationNode && selectedConversationItemIndex != null
      ? (effectiveConversationMessages[selectedConversationItemIndex] ?? null)
      : null;

  const formPreview =
    isWaitingForm && formConfig ? (
      // spec/4-nodes/6-presentation/0-common.md §Rationale (form option/state
      // 안정화) — `formConfig` 는 WS 이벤트마다 새 참조로 재계산되지만 `key` 가 같으면 mount 유지 → 사용자
      // 입력 보존. `epoch` 는 새 입력 대기가 오거나 제출이 실패해 폼을 되살릴 때만 오른다
      // (CLE-EXEC-PREVIEW-STORE 「그래프 Form 노드의 폼」).
      <DynamicFormUI
        key={`${result.nodeId}:${promptRender?.epoch}`}
        formConfig={formConfig as Record<string, unknown>}
        initialValues={promptRender?.restoredInputs?.formValues}
        initialErrors={promptRender?.restoredInputs?.fieldErrors}
        onSubmit={handleFormSubmit}
        isReadOnly={isReadOnly}
      />
    ) : null;

  const buttonsPreview = isWaitingButtons
    ? isPresentation
      ? (
          <PresentationContent
            result={result}
            onPortButtonClick={handlePortButtonClick}
            onLinkButtonClick={handleLinkButtonClick}
            previewOnly
            isReadOnly={isReadOnly}
          />
        )
      : (() => {
          const parsed = parseButtonConfig(buttonConfig);
          if (!parsed) return null;
          return (
            <ButtonBar
              buttons={parsed.buttons}
              onPortButtonClick={handlePortButtonClick}
              onLinkButtonClick={handleLinkButtonClick}
              onContinueClick={handleContinueClick}
              isReadOnly={isReadOnly}
            />
          );
        })()
    : null;

  // spec/4-nodes/3-ai/1-ai-agent.md §6.1.d.ii + spec §12.5 — `ai_form_render`
  // 활성 form 은 ConversationInspector 안 timeline 아이템 (assistant turn 의
  // `presentations[*].form` payload, AssistantPresentationsBlock case "form"
  // active 분기) 으로 그려진다. 별도 stack 폐기 — 옛 `conversationWithFormPreview`
  // 가 MessageInput 아래에 form 을 떠 있게 만들어 부자연스러운 UX 회귀를 냈다.
  // 그래프 Form 노드 (`interactionType: 'form'`) 의 standalone form 은 그대로
  // `formPreview` 경로로 단독 렌더된다 (isWaitingConversation === false).
  const previewContent =
    conversationPreview ?? formPreview ?? buttonsPreview ?? undefined;

  // Preview tab is shown when there's any custom content to render in it
  // (conversation, form, buttons) or when this is a presentation node.
  const hasPreview =
    !!conversationPreview ||
    !!formPreview ||
    !!buttonsPreview ||
    (isPresentation && !!result.outputData);

  // 뷰어가 끈 입력을 보게 되는 화면에만 이유를 보인다. 끝난 대화는 재시도할 수 있는 오류가 있을 때만이다.
  const showReadOnlyNotice =
    isReadOnly &&
    (isWaitingForm ||
      isWaitingButtons ||
      isWaitingConversation ||
      (isConversationHistory &&
        effectiveConversationMessages.some(
          (m) =>
            !!m.systemError &&
            canRetrySystemError(m.systemError, handleRetryLastTurn),
        )));

  return (
    <div className="h-full overflow-hidden flex flex-col">
      {/* Header */}
      <div className="shrink-0 px-3 pt-3 pb-2 flex items-center gap-2">
        <span
          className="h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ backgroundColor: categoryColor }}
        />
        <span className="text-sm font-medium">{result.nodeLabel}</span>
        <span className="text-xs text-[hsl(var(--muted-foreground))]">
          {definition?.label ?? result.nodeType}
        </span>
        <StatusBadge status={result.status} />
        {(executionDryRun || isDryRunOutput(result.outputData)) && (
          <DryRunBadge />
        )}
        {/* spec/conventions/conversation-thread.md §9.12 — 노드 발생 시각(절대) + 소요시간 */}
        {result.startedAt && (
          <span className="text-xs text-[hsl(var(--muted-foreground))]">
            {formatDate(result.startedAt, "datetime")}
          </span>
        )}
        {result.duration != null && (
          <span className="text-xs text-[hsl(var(--muted-foreground))]">
            {formatDuration(result.duration)}
          </span>
        )}
      </div>

      {showReadOnlyNotice && (
        <p
          role="note"
          className="mx-3 mb-2 shrink-0 rounded border border-[hsl(var(--border))] bg-[hsl(var(--muted))] px-2 py-1.5 text-xs text-[hsl(var(--muted-foreground))]"
        >
          {t("editor.runResults.readOnlyInputNotice")}
        </p>
      )}

      {/* 원래 에러는 오류 탭에 있다. 어느 탭을 봐도 실패로 읽히지 않게 탭 위에 둔다. */}
      {usedDefaultOutput(result) && (
        <p
          role="note"
          className="mx-3 mb-2 flex shrink-0 items-start gap-2 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {t("editor.usedDefaultOutput")}
        </p>
      )}

      {/* Content */}
      <div className="flex-1 overflow-hidden flex flex-col">
        {showTabs ? (
          <NodeDetailTabs
            key={tabsResetCount}
            result={result}
            hasPreview={hasPreview}
            previewContent={previewContent}
            selectedMessage={selectedMessage}
            conversationMessages={effectiveConversationMessages}
            activeTab={activeTab}
            onActiveTabChange={handleActiveTabChange}
            highlightTurnIndex={highlightTurnIndex}
            scrollKey={scrollKey}
            aiMetadata={aiMetadata}
            executionId={executionId}
          />
        ) : (
          <div className="h-full overflow-y-auto p-3">
            {isPresentation && result.outputData ? (
              <PresentationContent result={result} />
            ) : (
              <GenericRenderer result={result} />
            )}
          </div>
        )}
        {result.nodeType === "background" &&
          executionId &&
          extractBackgroundRunId(result.outputData) && (
            <div className="shrink-0 border-t border-gray-200 bg-white px-3 pb-3">
              <BackgroundRunSection
                executionId={executionId}
                backgroundRunId={extractBackgroundRunId(result.outputData)}
              />
            </div>
          )}
      </div>
    </div>
  );
}
