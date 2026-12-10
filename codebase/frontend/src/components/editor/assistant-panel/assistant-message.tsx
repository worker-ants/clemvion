"use client";

import { useMemo } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Info,
  RotateCw,
} from "lucide-react";
import type { AssistantDisplayMessage } from "@/lib/stores/assistant-store";
import type {
  AssistantToolCallRecord,
  PendingUserConfigField,
  UserActionWidget,
} from "@/lib/api/assistant";
import { useT, type TranslationKey } from "@/lib/i18n";
import { useEditorStore } from "@/lib/stores/editor-store";
import { ToolCallBadge, groupToolCalls } from "./tool-call-badge";
import {
  CandidatePicker,
  type CandidatePickerSubmission,
} from "./candidate-picker";
import {
  MCP_SERVER_REF_DEFAULTS,
  type McpServerRef,
} from "@/components/integrations/mcp-server-selector";
import { PlanCard } from "./plan-card";
import { MarkdownRenderer } from "./markdown-renderer";
import { sanitizeAssistantText } from "./harmony-filter";

/**
 * widget 별로 "후보가 0 일 때 사용자에게 안내할 Settings 경로" 매핑.
 * Assistant 메시지 안의 picker 에서 사용자가 "등록하러 가기" 를 눌렀을 때
 * 쓰인다 (spec ED-AI-39 §3.2 picker 동작).
 */
const SETTINGS_HREF: Record<UserActionWidget, string> = {
  "integration-selector": "/integrations",
  "llm-config-selector": "/models?tab=chat",
  "kb-selector": "/knowledge-bases",
  "workflow-selector": "/workflows",
  // MCP 서버는 워크스페이스 service_type='mcp' Integration 으로 등록되므로
  // 기존 Integrations 화면을 그대로 재사용한다 (별도 라우트 없음).
  "mcp-server-selector": "/integrations",
};

/**
 * picker Confirm payload 를 노드 config 필드에 주입할 값으로 변환한다.
 *  - scalar widget (integration / llm-config / workflow) → 단일 string id.
 *  - kb-selector → string[].
 *  - mcp-server-selector → `McpServerRef[]`. `MCP_SERVER_REF_DEFAULTS` 를
 *    공유해 settings panel `McpServerSelector.add()` 와 동일한 ref shape
 *    을 만든다 (둘이 어긋나면 동일 노드의 config 가 입력 경로에 따라
 *    달라지는 사일런트 회귀가 생긴다).
 *
 * **새 multi widget 추가 시 주의**: backend `MULTI_SELECT_WIDGETS`
 * (`detect-pending-user-config.ts`) 와 본 함수의 분기를 **반드시 동시에**
 * 갱신해야 한다. backend 에 추가했는데 여기를 잊으면 picker 가 multi 로
 * 동작하지만 confirm payload 는 fallback 으로 추락한다.
 */
export function buildPickerSubmissionValue(
  widget: UserActionWidget,
  selection: CandidatePickerSubmission,
): string | string[] | McpServerRef[] {
  if (selection.mode === "single") return selection.id;
  if (widget === "kb-selector") return selection.ids;
  if (widget === "mcp-server-selector") {
    return selection.ids.map(
      (integrationId): McpServerRef => ({
        integrationId,
        ...MCP_SERVER_REF_DEFAULTS,
      }),
    );
  }
  // multi 모드인데 widget 이 scalar 라면 비정상 — 첫 번째 id 만 사용해 fallback.
  // (실제로는 detector 가 widget→mode 매핑을 강제하므로 여기 도달하지 않는다.
  // 새 multi widget 추가 시 본 함수에 분기를 추가하지 않으면 여기로 빠진다.)
  return selection.ids[0] ?? "";
}

/**
 * 에러 버블 본문. 사전 문구가 있는 코드는 그 문구, 없으면 서버의 영문 `message`,
 * 그것도 비면 사전 문구 `assistant.errorUnknown`.
 */
function errorText(
  error: { code: string; message: string },
  t: ReturnType<typeof useT>,
): string {
  const key = ERROR_MESSAGE_KEYS.get(error.code);
  if (key) return t(key);
  return error.message || t("assistant.errorUnknown");
}

interface AssistantMessageViewProps {
  message: AssistantDisplayMessage;
  onApprovePlan: () => void;
  /**
   * `ASSISTANT_TOO_MANY_TOOL_CALLS` 복구 버튼 핸들러. Parent 가 workflow
   * snapshot 을 쥐고 있으므로 bubble 에 직접 주입 대신 콜백을 넘겨받는다.
   */
  onContinueAfterBudget: () => void;
}

/**
 * 에러 코드 중 "다음 turn 한 번으로 resume 가능" 한 것들. 이 집합에 속하면
 * 에러 버블 아래에 "이어서 진행" 버튼을 노출해 사용자 타이핑을 줄인다.
 *  - `ASSISTANT_TOO_MANY_TOOL_CALLS`: 턴당 tool-call / round 상한 초과. 남은
 *    step 은 사용자의 "이어서 진행해줘" follow-up 메시지로 이어간다.
 * 다른 코드 (NO_LLM_CONFIG / STREAM_FAILED) 는 resume 로 복구 불가이므로 제외.
 */
const RESUMABLE_ERROR_CODES = new Set(['ASSISTANT_TOO_MANY_TOOL_CALLS']);

/**
 * 에러 코드별 안내 문구 사전 키 (REQ-ASSIST-048). 서버 `message` 는 코드별
 * 고정 영문이고 프로바이더 원문을 싣지 않는다. 여기 없는 코드만 그 영문을
 * 그대로 보인다.
 *
 * 짝이 되는 백엔드 표와 함수:
 * `codebase/backend/src/modules/workflow-assistant/workflow-assistant-stream-errors.ts`
 * 의 `ASSISTANT_STREAM_ERROR_MESSAGES` · `assistantStreamError.tooManyToolCalls`.
 * 새 코드를 더하면 양쪽을 함께 고친다. 두 패키지가 코드를 공유하는 상수는 만들지
 * 않았다. 대신 백엔드 테스트(`workflow-assistant-stream-errors.spec.ts`)가 이 Map 의
 * 코드를 소스에서 읽어 백엔드 표와 맞춰 본다. `backend-checks.yml` 의 pathspecs 에
 * 이 파일이 있어서 이 파일만 바꾼 PR 에서도 그 대조가 돈다. 그 테스트는
 * `export const ERROR_MESSAGE_KEYS` 선언 줄에서 시작하는
 * `new Map([["CODE", "assistant.key"], ...])` 리터럴을 읽는다. 이 형태를 바꾸면 그
 * 테스트의 추출식도 함께 고친다.
 */
export const ERROR_MESSAGE_KEYS: ReadonlyMap<string, TranslationKey> = new Map([
  ["ASSISTANT_NO_LLM_CONFIG", "assistant.errorNoLlmConfig"],
  ["ASSISTANT_STREAM_FAILED", "assistant.errorStreamFailed"],
  ["ASSISTANT_TOO_MANY_TOOL_CALLS", "assistant.errorTooManyToolCalls"],
  ["LLM_RATE_LIMIT", "assistant.errorRateLimit"],
  ["LLM_CONNECTION_ERROR", "assistant.errorConnection"],
  ["LLM_OUTPUT_MALFORMED", "assistant.errorOutputMalformed"],
  ["LLM_STREAMING_UNSUPPORTED", "assistant.errorStreamingUnsupported"],
]);

export function AssistantMessageView({
  message,
  onApprovePlan,
  onContinueAfterBudget,
}: AssistantMessageViewProps) {
  const t = useT();
  // hooks must run unconditionally — so sanitize/memo before any early
  // return below. user 메시지 경로에서는 displayText 를 사용하지 않지만,
  // React Hooks 규칙을 지키려면 호출 순서가 매 렌더마다 동일해야 한다.
  //
  // harmony 제어 토큰만 leak 된 assistant 메시지(예: commentary/json 블록)는
  // sanitize 후 빈 문자열이 되므로 bubble 자체를 렌더하지 않는다. 스트리밍
  // 중이면 커서 애니메이션을 위해 bubble 을 유지한다. useMemo 로 content
  // 변경 시에만 regex 가 돌도록 캐시한다.
  const displayText = useMemo(
    () => (message.content ? sanitizeAssistantText(message.content) : ""),
    [message.content],
  );

  if (message.role === "user") {
    // User text stays as plain preformatted content — we don't re-interpret
    // the user's own input as markdown (surprising, and their raw words are
    // what they typed).
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-md bg-[hsl(var(--primary))] px-2.5 py-1.5 text-xs text-[hsl(var(--primary-foreground))]">
          {message.content}
        </div>
      </div>
    );
  }

  // assistant — render markdown so LLM-authored **bold**, lists, fenced code
  // blocks, tables, and links display properly. The blinking cursor is a
  // sibling of the markdown block so it's never caught inside a code fence
  // or other inline element during streaming.
  const showBubble = displayText.length > 0 || message.streaming;
  return (
    <div className="flex flex-col gap-1.5">
      {message.autoResume && (() => {
        // Stall 자동 복구(§10) 로 버블이 분리된 경계. 위 버블과 이 버블 사이에
        // 얇은 divider 로 "🔄 자동으로 이어서 진행했어요" 를 렌더한다.
        // 동일 confirmation 문구가 한 버블에 쌓이는 gpt-oss-120b quirk 의 UX
        // 완화. divider 자체는 conversation 의 signal 이지 message 가 아니므로
        // muted 톤으로 유지해 assistant text 가독성을 침범하지 않는다.
        //
        // `max` 는 실시간 SSE 경로에서만 존재 (rehydrate 시에는 서버 상수 변경
        // 대비 생략 — review W-10). 두 경로가 같은 문구를 공유하지 않고 각자
        // 의미에 맞는 i18n 키를 고른다:
        //   - max 있음 → "(1/2)" 식 진행도 표시 (`autoResumedHint`)
        //   - max 없음 → "(1번째)" 식 순번만 표시 (`autoResumedHintShort`)
        const hint =
          message.autoResume.max !== undefined
            ? t("assistant.autoResumedHint", {
                attempt: message.autoResume.attempt,
                max: message.autoResume.max,
              })
            : t("assistant.autoResumedHintShort", {
                attempt: message.autoResume.attempt,
              });
        return (
          <div
            role="separator"
            aria-label={hint}
            className="flex items-center gap-1.5 pt-1 text-[10px] font-medium text-[hsl(var(--muted-foreground))]"
          >
            <RotateCw size={11} className="shrink-0" aria-hidden="true" />
            <span>{hint}</span>
            <span
              className="h-px flex-1 bg-[hsl(var(--border))]"
              aria-hidden="true"
            />
          </div>
        );
      })()}
      {showBubble && (
        <div className="rounded-md bg-[hsl(var(--muted)/0.4)] px-2.5 py-1.5 text-xs text-[hsl(var(--foreground))]">
          {displayText && <MarkdownRenderer content={displayText} />}
          {message.streaming && (
            <span
              aria-hidden="true"
              className="ml-0.5 inline-block h-3 w-1 animate-pulse bg-current align-[-2px]"
            />
          )}
        </div>
      )}
      {message.toolCalls.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {groupToolCalls(message.toolCalls).map((group) => (
            <ToolCallBadge
              key={group.representative.id}
              call={group.representative}
              count={group.count}
              retried={group.retried}
              retriedFromError={group.retriedFromError}
            />
          ))}
        </div>
      )}
      <CandidatePickers toolCalls={message.toolCalls} />
      {/*
        spec ED-AI-39 (§3.2 "Candidate picker") — edit tool_call 결과의
        pendingUserConfig 가 있을 때 해당 버블 내부에 드롭다운 picker 를
        렌더해 사용자의 명시적 확인을 받는다. plan 카드·error bubble 보다
        위에 배치해 "먼저 처리해야 할 액션" 으로 시선을 모은다.
      */}
      {message.plan && (
        <PlanCard plan={message.plan} onApprove={onApprovePlan} canApprove />
      )}
      {message.error && (
        <div
          role="alert"
          // 채도가 낮은 shade (red-800/200) 를 쓰면 배경에 묻혀 "beige-on-beige"
          // 로 읽히고, 사용자는 에러 메세지를 스캔해야 할 순간에 판독 비용이
          // 커진다. systemHint 와 같은 "가장 짙은 950 (light) / 가장 옅은 50
          // (dark)" + `font-medium` 조합으로 작은 11px 글꼴에서도 또렷이
          // 읽히게 한다. 에러 코드 pill 도 red-200/800 대비로 명확히.
          className="flex flex-col gap-1.5 rounded-md border border-red-400/70 bg-red-50 px-2.5 py-1.5 text-[11px] font-medium text-red-950 dark:border-red-500/60 dark:bg-red-950/70 dark:text-red-50"
        >
          <div className="flex items-start gap-1.5">
            <AlertCircle size={14} className="mt-[2px] shrink-0" />
            <div className="min-w-0 flex-1">
              <div>{t("assistant.errorBubbleTitle")}</div>
              <div className="mt-0.5 break-words text-[11px] font-normal leading-[1.45]">
                <span className="mr-1 inline-block rounded border border-red-300/80 bg-red-200 px-1 font-mono text-[10px] font-medium text-red-950 dark:border-red-600/70 dark:bg-red-800 dark:text-red-50">
                  {message.error.code}
                </span>
                <span>{errorText(message.error, t)}</span>
              </div>
              {message.error.code === "ASSISTANT_NO_LLM_CONFIG" && (
                <Link
                  href={SETTINGS_HREF["llm-config-selector"]}
                  className="mt-1 inline-flex items-center gap-0.5 text-[11px] font-semibold underline hover:opacity-80"
                >
                  {t("assistant.errorNoLlmConfigLink")}
                  <ChevronRight size={12} aria-hidden="true" />
                </Link>
              )}
            </div>
          </div>
          {RESUMABLE_ERROR_CODES.has(message.error.code) && (
            // 버블 내부 버튼 — plan card 의 "계획대로 진행" 과 동일 패턴. 단
            // 클릭으로 parent 가 "이어서 진행해줘" user turn 을 전송하고 서버
            // active-plan-context 가 남은 step 을 이어간다. 에러 라벨 대비로
            // 는 "text-red" 계열 배경을 쓰지 않고, plan approve 버튼과 동일한
            // "고대비 primary" 스타일을 유지해 액션성이 드러나도록 한다.
            <button
              type="button"
              onClick={onContinueAfterBudget}
              className="ml-5 self-start rounded-md bg-[hsl(var(--primary))] px-2.5 py-1 text-[11px] font-semibold text-[hsl(var(--primary-foreground))] hover:opacity-90"
            >
              {t("assistant.continueAfterBudgetButton")}
            </button>
          )}
        </div>
      )}
      {message.systemHint && (
        <div
          // 배경·테두리·텍스트 색 대비를 확실히 확보한다. 11px 컴팩트 버블에서
          // amber/emerald 계열은 채도가 낮은 shade 를 쓰면 "beige-on-beige"
          // 로 읽혀 가독성이 급격히 떨어진다. 본문은 가장 짙은 950 (light) /
          // 가장 옅은 50 (dark) 로 고정하고 font-medium 으로 stroke 를 실어
          // 소형 글꼴에서도 또렷하게 한다. dark mode 배경은 `/70` 으로 parent
          // bleed-through 를 줄인다.
          //
          // inline `<code>` 는 MarkdownRenderer 의 전역 `--muted` 회색 pill 이
          // 기본값이지만, amber/emerald 바탕 위에서는 회색이 맥락을 깨뜨려
          // pill 경계·글자 모두 흐려진다. 컨테이너 scope 에서만 `[&_code]`
          // override 로 계열색을 입혀 대비 + 문맥 적합성을 동시에 얻는다.
          className={
            message.systemHint.kind === "success"
              ? "flex items-start gap-1.5 rounded-md border border-emerald-400/70 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-medium text-emerald-950 dark:border-emerald-500/60 dark:bg-emerald-950/70 dark:text-emerald-50 [&_code]:border [&_code]:border-emerald-300/80 [&_code]:bg-emerald-200 [&_code]:text-emerald-950 dark:[&_code]:border-emerald-600/70 dark:[&_code]:bg-emerald-800 dark:[&_code]:text-emerald-50"
              : "flex items-start gap-1.5 rounded-md border border-amber-400/70 bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-950 dark:border-amber-500/60 dark:bg-amber-950/70 dark:text-amber-50 [&_code]:border [&_code]:border-amber-300/80 [&_code]:bg-amber-200 [&_code]:text-amber-950 dark:[&_code]:border-amber-600/70 dark:[&_code]:bg-amber-800 dark:[&_code]:text-amber-50"
          }
        >
          {message.systemHint.kind === "success" ? (
            <CheckCircle2 size={14} className="mt-[2px] shrink-0" />
          ) : (
            <Info size={14} className="mt-[2px] shrink-0" />
          )}
          <MarkdownRenderer content={message.systemHint.text} />
        </div>
      )}
    </div>
  );
}

/**
 * `message.toolCalls` 를 훑어 pendingUserConfig 가 실린 `add_node` /
 * `update_node` call 별로 CandidatePicker 를 배치한다. 각 picker 는 해당
 * 노드의 현재 canvas config 값을 읽어 rehydrate 상태(이미 설정됨)와
 * interactive 상태(아직 비어있음) 를 구분한다. 사용자 Confirm 시
 * editor-store.updateNodeConfigField 로 해당 필드에 선택 id 를 주입 —
 * Undo 스택에 push 되어 Ctrl+Z 로 되돌릴 수 있다.
 */
function CandidatePickers({
  toolCalls,
}: {
  toolCalls: AssistantToolCallRecord[];
}) {
  const entries = useMemo(() => collectPickerEntries(toolCalls), [toolCalls]);
  // review I-3: 전체 nodes 배열을 읽되, Map 변환을 useMemo 로 고정해
  // picker 내부 `find` O(N) 스캔을 O(1) 로 줄인다. selector 비교는 nodes
  // reference 기준이므로 리렌더 빈도는 기존과 동일하지만 연산은 압축된다.
  const nodes = useEditorStore((s) => s.nodes);
  const nodesById = useMemo(() => {
    const out = new Map<string, (typeof nodes)[number]>();
    for (const n of nodes) out.set(n.id, n);
    return out;
  }, [nodes]);
  const updateNodeConfigField = useEditorStore(
    (s) => s.updateNodeConfigField,
  );
  if (entries.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {entries.map(({ nodeId, field, key }) => {
        const node = nodesById.get(nodeId);
        const nodeData = (node?.data ?? {}) as {
          config?: Record<string, unknown>;
        };
        const currentValue = nodeData.config?.[field.field];
        return (
          <CandidatePicker
            key={key}
            field={field}
            currentValue={currentValue}
            onConfirm={(selection) => {
              const value = buildPickerSubmissionValue(field.widget, selection);
              updateNodeConfigField(nodeId, field.field, value);
            }}
            settingsHref={SETTINGS_HREF[field.widget]}
          />
        );
      })}
    </div>
  );
}

export interface PickerEntry {
  /** 대상 노드 id (add_node 면 result.id, update_node 면 args.id). */
  nodeId: string;
  field: PendingUserConfigField;
  /** React key — `${nodeId}:${field.field}` (dedup 키와 동일). */
  key: string;
}

/**
 * toolCalls 배열에서 `add_node` / `update_node` 의 결과에 담긴
 * `pendingUserConfig` 를 추출해 picker 렌더 목록으로 변환한다. 실패한
 * (`ok:false`) call 은 건너뛴다.
 *
 * **Dedup 정책 (last-wins)**: 같은 `(nodeId, field)` 조합이 여러 tool_call 에
 * 걸쳐 등장하면 **가장 마지막** entry 한 개만 유지한다. 서버는 노드 하나에
 * 대한 add_node 1 회 + 후속 update_node N 회마다 매번 pendingUserConfig 를
 * 실어 보내므로 (ED-AI-39 계약 — 매 편집 결과가 self-contained), 프런트가
 * 그대로 누적 렌더하면 같은 Integration 선택 드롭다운이 N 개 노출된다.
 * 마지막 entry 를 택하는 이유는 그것이 가장 최근 candidates snapshot 이고,
 * 사용자는 "현재 상태" 만 보면 되기 때문.
 */
export function collectPickerEntries(
  toolCalls: AssistantToolCallRecord[],
): PickerEntry[] {
  const byNodeField = new Map<string, PickerEntry>();
  for (const call of toolCalls) {
    if (call.name !== "add_node" && call.name !== "update_node") continue;
    const result = (call.result ?? {}) as {
      ok?: boolean;
      id?: string;
      pendingUserConfig?: PendingUserConfigField[];
    };
    if (!result.ok) continue;
    // add_node 는 result.id, update_node 는 args.id 가 대상 노드.
    // 일부 클라이언트가 `nodeId` camelCase 로 보내는 방어를 위해 두 키를
    // 모두 수용 (review W-11).
    const rawNodeId =
      call.name === "add_node"
        ? result.id
        : call.arguments?.id ?? call.arguments?.nodeId;
    const nodeId = typeof rawNodeId === "string" ? rawNodeId : "";
    if (!nodeId) continue;
    const pending = Array.isArray(result.pendingUserConfig)
      ? result.pendingUserConfig
      : [];
    for (const field of pending) {
      // dedup key 는 nodeId+field.field (field.widget 은 field 당 일정).
      // React key 로는 dedup key 를 그대로 사용 — 같은 노드·필드에 대한
      // picker 는 1 개만 렌더되므로 안정적.
      const dedupKey = `${nodeId}:${field.field}`;
      byNodeField.set(dedupKey, { nodeId, field, key: dedupKey });
    }
  }
  return Array.from(byNodeField.values());
}
