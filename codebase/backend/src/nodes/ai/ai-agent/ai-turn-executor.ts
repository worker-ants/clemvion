import { Logger } from '@nestjs/common';
import {
  NodeHandlerOutput,
  ExecutionContext,
  ResumableNodeHandlerOutput,
  ResumableMessageSource,
  ResumableMessageOptions,
} from '../../core/node-handler.interface';
import { buildSystemContextPrefixFromContext } from '../shared/system-context-prefix';
import { buildAiAgentConfigEcho, echoSourceOf } from './ai-agent-config-echo';
import { LlmService, LlmCallContext } from '../../../modules/llm/llm.service';
import { APPLY_MODEL_DEFAULTS } from '../../../modules/llm/model-default-params';
import {
  ChatMessage,
  ChatResult,
  ToolCall,
  ToolDef,
} from '../../../modules/llm/interfaces/llm-client.interface';
import {
  AgentToolProvider,
  AgentToolResult,
  KbSearchDiagnostic,
  PresentationCallTrace,
  PresentationSchemaViolation,
} from './tool-providers/agent-tool-provider.interface';
import type {
  McpDiagnostics,
  McpDiagnosticsAccumulator,
} from './tool-providers/mcp-diagnostics';
import {
  classifyMcpCall,
  createMcpDiagnosticsAccumulator,
  finalizeMcpDiagnostics,
} from './tool-providers/mcp-diagnostics';
import type {
  ResumeState,
  RetryState,
} from '../../../modules/execution-engine/utils/resume-state.schema';
import {
  AiConditionEvaluator,
  type ConditionDef,
  type MatchedCondition,
} from './ai-condition-evaluator';
import { appendPresentations } from './presentation-history';
import { isRenderToolName } from './tool-providers/render-tool-provider';
import { ToolLoopFollowUp } from './tool-loop-follow-up';
import { toolCallsForHistory } from '../../../modules/llm/incomplete-reply';
import { contentFilteredEmptyReplyError } from './content-filtered-reply';
import { AiMemoryManager } from './ai-memory-manager';
import { type MemoryStrategy } from './ai-agent.schema';
import {
  enforceToolPayloadBudget,
  ToolDefinitionPayloadExceededError,
} from './tool-payload-budget';
import { aiAgentLlmCallTimeoutMs } from './llm-call-timeout';
import { injectConversationContext } from '../shared/conversation-context-injection';
import { rethrowIfNodeCancelled } from '../shared/llm-cancellation';
import {
  carriedMessageBefore,
  carriedMessageField,
  carriedTurnSeqs,
  carryOverOf,
  carryStateFields,
  firstTurnInputOf,
  readCarriedMessage,
  type CarriedMessage,
} from '../shared/customer-message-carry';
import {
  CARRIED_OVER_FIELD,
  FIRST_TURN_INPUT_FIELD,
  isCarriedOverTurn,
} from '../../core/first-turn-input';
import { isAbortErrorLike } from '../../core/abort-error.util';
import {
  attachTurnErrorOutput,
  turnErrorOutputOf,
} from '../../core/turn-error-output';
import { extractAiTurnErrorPayload } from '../shared/llm-error-payload';
import {
  compactMessagesToTail,
  readExtractionWatermark,
  stripMemoryBlocks,
} from '../shared/agent-memory-injection';
import {
  ExecutionEventType,
  type ToolCallCompletedPayload,
  type ToolCallStartedPayload,
} from '../../../modules/websocket/websocket-events.types';
import type {
  ConversationThread,
  ConversationTurnToolCall,
  PresentationPayload,
} from '../../../shared/conversation-thread/conversation-thread.types';
import type {
  NodeRef,
  ThreadHolder,
} from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import type {
  LlmCallRecord,
  TurnDebugEntry,
} from '../../../shared/llm-tracing/llm-call-record';
import { appendTurnDebug } from '../../../shared/llm-tracing/turn-debug-history';
import { isDryRun } from '../../core/dry-run.util';
import {
  agentMaxTurnsOf,
  agentMemorySettingsOf,
  maxToolCallsOf,
  memoryCheckpointFields,
} from '../shared/multi-turn-settings';
import { retryStateExpiresAt } from '../shared/retry-state-ttl';
import { markMcpServerRefOrigins } from './mcp-server-ref-use';
import { ExecutionLookupScope } from '../../../modules/integrations/execution-lookup-scope';
import { CHART_DATA_SHAPE } from '../../presentation/_shared/schemas';

import type { AiAgentEndReason } from '@workflow/ai-end-reason';
/**
 * Per-tool execution metadata recorded into `meta.turnDebug[].toolCalls`. The
 * UI uses this (rather than parsing tool message content) to render
 * success / error badges and durations on each tool item in the timeline.
 * Source-of-truth for the ConversationItem.toolStatus field on the client.
 */
export interface ToolCallTrace {
  toolCallId: string;
  name: string;
  providerKey?: string;
  status: 'success' | 'error';
  durationMs: number;
  /** ISO8601 — tool 실행 시작 절대 시각. spec/5-system/6-websocket-protocol.md §4.4 */
  startedAt?: string;
  /** ISO8601 — tool 실행 종료 절대 시각. */
  finishedAt?: string;
  error?: string;
}

/** epoch ms → ISO8601 문자열. LLM·tool 호출의 startedAt/finishedAt 스탬프를
 *  생성하는 단일 변환 지점 (spec/5-system/6-websocket-protocol.md §4.4). */
function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

/**
 * Cap for tool_result preview emitted via ExecutionEventEmitter (`tool_call_completed`).
 * The full content is still recorded in `messages` (sent only via the
 * `ai_message` snapshot at turn end) and persisted in `outputData`. The live
 * event is informational — it just needs enough to identify the result.
 * Limits exposure of KB chunks / MCP responses to passive WS subscribers.
 */
const TOOL_RESULT_PREVIEW_CHARS = 200;

function previewContent(content: string): string {
  if (content.length <= TOOL_RESULT_PREVIEW_CHARS) return content;
  return content.slice(0, TOOL_RESULT_PREVIEW_CHARS) + '...';
}

/**
 * Sanitize an exception message before exposing it via WS / UI / outputData.
 * Internal exceptions can carry DB connection strings, internal hostnames,
 * stack details, etc. We surface only a short user-facing summary; the full
 * original message is kept in server logs (see Logger.warn paths in
 * provider implementations).
 */
function sanitizeToolError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Strip long base64 / token-shaped substrings and truncate. The leading
  // sentence is usually safe; very long messages are almost always
  // serialized internals.
  const firstLine = raw.split('\n')[0]?.trim() ?? raw;
  if (firstLine.length > 200) return firstLine.slice(0, 200) + '...';
  return firstLine || 'Tool execution failed';
}

/**
 * 한 번의 노드 실행에서 누적된 RAG 진단 정보. KB tool 호출이 일어날 때마다
 * {@link RagAccumulator} 가 채우며, 노드 결과의 `meta.ragDiagnostics` 로 노출된다.
 */
interface RagDiagnostics {
  /** 노드 실행 중 KB tool 이 1번 이상 호출됐는지. */
  attempted: boolean;
  /** 호출된 distinct KB 수. */
  searchedKbCount: number;
  /** LLM 이 보낸 쿼리들의 합집합 (호출 순서 유지). */
  queriesUsed: string[];
  /** 모든 KB tool 호출에서 회수된 chunk 수의 합. */
  resultCount: number;
  /**
   * 사유 — KB 미설정 / 검색 불가 / 빈 결과 등 사용자 디버깅용
   * (CLE-KB-SEARCH-TOOL 「검색 진단」). `resultCount === 0` 일 때만 세팅되며,
   * 우선순위 `empty_kb_list` → `kb_unsearchable` → `search_failed` → `no_results`.
   * `kb_unsearchable`: 호출된 KB 를 하나도 검색하지 못함(재임베딩 전이거나 벡터 길이가 맞지 않음).
   * `search_failed`: 임베딩이나 조회가 실패한 호출이 있음.
   */
  skipReason?:
    'empty_kb_list' | 'kb_unsearchable' | 'search_failed' | 'no_results';
  /**
   * 리랭킹 후처리 진단 — `rerank_mode ≠ off` KB 호출 시에만 포함
   * (CLE-KB-SEARCH-TOOL 「검색 진단」). KB tool 이 여러 번 호출되면 가장 최근
   * rerank 진단을 보존한다 (단일 객체 스키마 — turn 단위 분리가 필요하면
   * `meta.turnDebug[].ragDiagnostics` 에서 확인).
   */
  rerank?: import('../../../modules/knowledge-base/search/rerank.service').RerankDiagnostics;
}

/** 턴별 LLM 호출 기록에 이 노드가 더하는 진단. 공용 기록의 모양은 CLE-NODE-AI-COMMON-OUTPUT 이 정한다. */
interface AgentTurnDebugEntry extends TurnDebugEntry {
  /** 이 턴의 도구 호출 기록. 도구를 부른 턴에만 있다. */
  toolCalls?: ToolCallTrace[];
  /** 이 턴에서 더한 참조와 그 진단 */
  ragSources: ReturnType<RagAccumulator['getSources']>;
  ragDiagnostics: ReturnType<RagAccumulator['getDiagnostics']>;
}

/**
 * multi-turn `_resumeState.ragSources` 의 최대 보존 개수. 노드 출력 메타용
 * `meta.ragSources` 와 별개로 resume state 에는 직전 N 건만 유지해, 장기 대화
 * 에서 outputData JSONB 가 무제한으로 비대해지는 것을 막는다. 같은 의도로
 * `TURN_DEBUG_HISTORY_LIMIT` 가 turnDebug 누적에 적용되어 있다.
 *
 * resume 직후 RagAccumulator.fromState 가 이 배열을 hydrate 해 chunkId dedup
 * 셋을 재구성하므로, 잘려 나간 더 오래된 청크는 향후 turn 의 dedup 에서 제외된다
 * (이는 의도된 trade-off — 장기 대화의 메모리 안정성 우선).
 */
const MAX_RESUME_RAG_SOURCES = 200;

const KB_TOOL_GUIDANCE =
  '\n\n[Knowledge Base] 사용자 질문이 지식 조회를 필요로 하면 등록된 `kb_*` 도구를 호출하세요. ' +
  '사용자 입력을 그대로 query 로 쓰지 말고, 답변에 필요한 **지식 단위** 로 분해해 능동적으로 검색하세요. ' +
  '하나의 query 에는 하나의 주제만 담고, 별개의 정보가 필요하다고 판단되면 같은 turn 에 `kb_*` 를 여러 번 호출하세요 (같은 KB 라도 별개 호출). ' +
  '예) "교환과 반품 정책 알려줘" → `query="교환정책"` + `query="반품정책"` 두 번. ' +
  '각 호출의 결과는 분리된 채로 전달되며, 에이전트가 결과를 그대로 인용·종합해 답변하세요 (점수 기준 병합 없음). ' +
  '결과가 부족하면 다른 어휘 / 더 구체적인 query 로 재호출하세요. ' +
  'KB 가 필요 없는 small-talk 등에는 호출하지 마세요.';

/**
 * `presentationTools` 가 설정됐을 때 systemPrompt 끝에 자동 prepend 되는
 * 안내문. LLM 이 표·차트·캐러셀·템플릿·폼 페이로드를 **응답 본문에 JSON
 * 문자열로 작성** 하는 회귀를 차단한다 (실 사용자 보고 케이스: 마지막 메시지
 * 본문에 `{"mode":"static","items":[...]}` 가 그대로 표시됨). 도구를 직접
 * 호출하라는 명시적 지시로 모델이 tool_use 블록을 emit 하도록 유도한다.
 */
const PRESENTATION_TOOLS_GUIDANCE =
  '\n\n[Presentation Tools] 사용자에게 표·차트·캐러셀·템플릿·폼을 보여줘야 하면 ' +
  '**반드시** 등록된 `render_*` 도구 호출(tool_use)을 emit 하세요. ' +
  '응답 본문에 JSON 형식 페이로드를 직접 작성하지 마세요 — 사용자 화면에 raw JSON 텍스트가 그대로 노출됩니다. ' +
  '도구 호출은 응답 텍스트와 함께 한 turn 안에 보낼 수 있습니다.\n\n' +
  '**한 turn 안에서 페이로드를 완성** 해서 호출하세요. 빈 배열·빈 문자열·default 값에 의존한 partial 호출은 ' +
  '"No items" 같은 빈 카드만 사용자에게 보입니다. 도구별 필수 필드:\n' +
  '- `render_table`: rows (Array<Object>) + columns (Array<{field,label}>) 둘 다 채워서.\n' +
  `- \`render_chart\`: chartType + data (\`${CHART_DATA_SHAPE}\` — 여러 시리즈는 포인트마다 series 이름) 필수.\n` +
  '- `render_carousel`: **mode="static"** + items (Array<{title, description?, image?, buttons?}>) 최소 1개. mode="dynamic" 호출은 reject 됩니다 (워크플로 데이터 바인딩 전용).\n' +
  '- `render_template`: content (HTML/Markdown 본문 문자열) 필수.\n' +
  '- `render_form`: fields (Array<{name, type, label, ...}>) 필수.\n' +
  '검증 실패 시 schema violation 으로 즉시 반환되며 같은 turn 안에 재호출할 기회가 1회 주어집니다.\n\n' +
  '**호출 결과 해석**:\n' +
  '- `{ok: true, rendered: true, ...}` — 도구가 사용자 화면에 카드를 정상 표시했습니다. **같은 컨텐츠로 재호출하지 마세요.** ' +
  '바로 짧은 마무리 텍스트 응답으로 turn 을 종결하거나, 사용자의 다음 메시지를 기다리세요.\n' +
  '- `{error: "INVALID_PAYLOAD", ...}` — 페이로드에 누락/오류가 있어 사용자에게 표시되지 않았습니다. 오류 사유를 보고 ' +
  '같은 turn 안에서 1회 재시도 (수정된 payload 로). 두 번째 실패 후에는 텍스트로 대체 응답하세요.\n' +
  '도구 호출 4회 초과 시 자동 차단됩니다 — 사용자에게는 이미 카드가 표시된 상태이므로 추가 호출은 무의미합니다.\n' +
  '- `{ok: true, type: "form_submitted", data: {…}, message: "..."}` — 사용자가 `render_form` 을 통해 제출한 form 응답이 도착했습니다. **같은 form 을 다시 호출하지 마세요.** ' +
  '`data` 의 입력값을 reasoning 에 반영해 후속 답변(텍스트) / 다른 도구 호출 / turn 종결 중 하나로 진행하세요. 동일 form 재호출은 사용자 화면에 같은 form 이 다시 떠 회귀로 인식됩니다.';

/**
 * `render_form` submit 시 tool_result content 에 함께 직렬화되는 LLM 재호출
 * 가드 안내문. SoT: spec/4-nodes/3-ai/1-ai-agent.md §12.6.
 *
 * `{ok:true, type:'form_submitted', data, message}` shape 의 `message` 필드와
 * `PRESENTATION_TOOLS_GUIDANCE` 의 `form_submitted` 안내 라인이 같은 의미를
 * 공유하도록 단일 상수로 추출 — 두 위치의 표현이 어긋나면 LLM 이 충돌 신호로
 * 해석할 수 있다.
 *
 * **보안 경계**: `message` 필드는 하드코딩 상수만 허용 (프롬프트 인젝션 회피).
 * 사용자 입력 (formData / userMessage) 은 `data` 필드 안에 그대로 전달되며
 * `message` 에는 절대 합성하지 않는다. 향후 동적 콘텐츠를 이 채널에 삽입해야
 * 하는 경우 별도 sanitization 레이어를 반드시 추가하라.
 */
export const FORM_SUBMITTED_GUIDANCE_MESSAGE =
  '사용자가 form 을 제출했습니다. 같은 form 을 다시 호출하지 말고, data 의 입력값을 받아 후속 답변 / 다른 도구 호출 / turn 종결 중 하나로 진행하세요.';

/**
 * `render_form` submit tool_result content 의 `data` 필드에 적용되는 byte cap.
 * SoT: spec/4-nodes/3-ai/1-ai-agent.md §12.7.
 *
 * 사용자가 form 의 textarea 에 대량 텍스트를 입력하면 그대로 LLM 컨텍스트에
 * 직렬화되어 token 비용 폭주 + context window 초과 위험이 있다. 10KB 로 cap
 * 적용하고 초과 시 string 필드만 균등 truncate, `formDataTruncation` 메타로
 * LLM 에 truncate 사실 명시.
 *
 * 본 cap 은 LLM-facing tool_result content layer 한정 — Presentation 공통
 * §10.9 4-layer SSOT 중 (4) layer 만 영향. `output.interaction.data` /
 * `presentation_user` thread turn / WS wire / internal bus sentinel 의 formData
 * 는 raw 전체 (변경 없음).
 */
export const FORM_SUBMITTED_MAX_BYTES = 10 * 1024;

const FORM_DATA_TRUNCATED_MARKER = '...<truncated>';

/**
 * formData byte 크기가 cap 을 초과하면 각 string 필드의 값을 균등하게
 * truncate 한다. 모든 필드명/구조는 보존하고 비-string 필드 (number/boolean/
 * array/object) 는 건드리지 않는다 (보통 작고, JSON stringify 결과에서 차지
 * 비중이 적다).
 *
 * SoT: spec/4-nodes/3-ai/1-ai-agent.md §12.7 — 선택지 (A) per-field string
 * 균등 truncate + `formDataTruncation` 메타.
 *
 * cap 미만이면 `formDataTruncation` 은 undefined 로 반환 (호출자가 옵셔널
 * 필드로만 부착하도록).
 */
export function capFormDataBytes(
  formData: Record<string, unknown>,
  capBytes: number,
): {
  capped: Record<string, unknown>;
  formDataTruncation?: {
    originalBytes: number;
    bytesAfterCap: number;
    truncatedFields: string[];
  };
} {
  const originalBytes = Buffer.byteLength(JSON.stringify(formData), 'utf8');
  if (originalBytes <= capBytes) {
    return { capped: formData };
  }
  const stringFields = Object.entries(formData).filter(
    ([, v]) => typeof v === 'string',
  ) as Array<[string, string]>;
  if (stringFields.length === 0) {
    // 모든 필드가 비-string. truncate 대상 없음 — 보강 메타만 부착해 LLM 에
    // "cap 초과지만 truncate 불가" 신호. (실무에서는 거의 발생 안 함.)
    return {
      capped: formData,
      formDataTruncation: {
        originalBytes,
        bytesAfterCap: originalBytes,
        truncatedFields: [],
      },
    };
  }
  // 비-string 필드의 직렬화 비용을 먼저 cap 에서 제외 (그대로 보존되므로).
  const nonStringEntries = Object.entries(formData).filter(
    ([, v]) => typeof v !== 'string',
  );
  const nonStringObject = Object.fromEntries(nonStringEntries);
  const nonStringBytes = Buffer.byteLength(
    JSON.stringify(nonStringObject),
    'utf8',
  );
  // string 필드들에 할당 가능한 총 byte 예산. 음수가 되면 0 으로 clamp 후
  // marker 만 박는다.
  const stringBudget = Math.max(0, capBytes - nonStringBytes - 256); // 256B = JSON 구조 overhead 여유
  const perFieldBudget = Math.max(
    FORM_DATA_TRUNCATED_MARKER.length,
    Math.floor(stringBudget / stringFields.length),
  );
  const capped: Record<string, unknown> = { ...formData };
  const truncatedFields: string[] = [];
  for (const [key, value] of stringFields) {
    const valueBytes = Buffer.byteLength(value, 'utf8');
    if (valueBytes <= perFieldBudget) continue;
    const keepBytes = Math.max(
      0,
      perFieldBudget - FORM_DATA_TRUNCATED_MARKER.length,
    );
    // utf8 byte 단위 truncate — char 단위가 아닌 byte 안전성 보장.
    const buf = Buffer.from(value, 'utf8').subarray(0, keepBytes);
    capped[key] = buf.toString('utf8') + FORM_DATA_TRUNCATED_MARKER;
    truncatedFields.push(key);
  }
  const bytesAfterCap = Buffer.byteLength(JSON.stringify(capped), 'utf8');
  return {
    capped,
    formDataTruncation: {
      originalBytes,
      bytesAfterCap,
      truncatedFields,
    },
  };
}

/**
 * Provider 가 반환한 diagnostic delta 를 노드 단위로 누적.
 * `meta.ragDiagnostics` / `meta.ragSources` 의 값을 한곳에서 만들기 위한 헬퍼.
 *
 * `skipReason` 판정 (`getDiagnostics`, `CLE-KB-SEARCH-TOOL` 「검색 진단」): `resultCount === 0` 일 때만
 * 세팅하며 우선순위는 `empty_kb_list` → `kb_unsearchable` → `search_failed` →
 * `no_results`. 그중 `kb_unsearchable` 은 **모든 KB 호출이 검색 불가**일 때 — 즉
 * `unsearchableKbCallCount === kbCallCount (> 0)` — 로 판정하고 `search_failed` 는
 * 실패한 호출이 **하나라도** 있으면 고른다. 0건이 자료 때문인지 알 수 없기 때문이다.
 */
class RagAccumulator {
  private readonly searchedKbIds = new Set<string>();
  private readonly queries: string[] = [];
  private resultCount = 0;
  private attempted = false;
  // KB tool 호출 총 횟수와 그중 검색 불가(unsearchable) 판정된 호출 수.
  private kbCallCount = 0;
  private unsearchableKbCallCount = 0;
  private failedKbCallCount = 0;
  // 마지막으로 관측된 rerank 진단 (rerank_mode ≠ off KB 호출에서만 set). 여러 KB
  // tool 호출 시 가장 최근 것을 보존 — 단일 객체 스키마(`CLE-KB-SEARCH-TOOL` 「검색 진단」).
  private rerank?: import('../../../modules/knowledge-base/search/rerank.service').RerankDiagnostics;
  private readonly sources: unknown[] = [];
  // Dedupe by chunkId — multi-turn conversations and parallel KB tool calls
  // can return the same chunk multiple times. Keeping the first occurrence
  // (highest score from its first match) keeps the References tab tidy and
  // prevents React key collisions on `<li key={s.chunkId}>` in the UI.
  private readonly seenChunkIds = new Set<string>();

  constructor(private readonly initialKbCount: number) {}

  pushSources(items: unknown[] | undefined): void {
    if (!items || items.length === 0) return;
    for (const item of items) {
      const chunkId =
        item && typeof item === 'object'
          ? ((item as { chunkId?: unknown }).chunkId as string | undefined)
          : undefined;
      if (typeof chunkId === 'string') {
        if (this.seenChunkIds.has(chunkId)) continue;
        this.seenChunkIds.add(chunkId);
      }
      this.sources.push(item);
    }
  }

  pushDiagnostic(d: KbSearchDiagnostic | undefined): void {
    if (!d) return;
    this.attempted = true;
    this.searchedKbIds.add(d.kbId);
    this.queries.push(d.query);
    this.resultCount += d.resultCount;
    this.kbCallCount += 1;
    if (d.unsearchable) this.unsearchableKbCallCount += 1;
    if (d.failed) this.failedKbCallCount += 1;
    // rerank 진단은 rerank_mode ≠ off KB 호출 시에만 delta 에 실린다. 있으면
    // 가장 최근 것으로 갱신 (단일 객체 스키마).
    if (d.rerank) this.rerank = d.rerank;
  }

  getSources(): unknown[] {
    return this.sources;
  }

  getDiagnostics(): RagDiagnostics {
    if (this.initialKbCount === 0) {
      return {
        attempted: false,
        searchedKbCount: 0,
        queriesUsed: [],
        resultCount: 0,
        skipReason: 'empty_kb_list',
      };
    }
    if (!this.attempted) {
      return {
        attempted: false,
        searchedKbCount: 0,
        queriesUsed: [],
        resultCount: 0,
      };
    }
    const base: RagDiagnostics = {
      attempted: true,
      searchedKbCount: this.searchedKbIds.size,
      queriesUsed: [...this.queries],
      resultCount: this.resultCount,
    };
    if (this.resultCount === 0) {
      // 우선순위: 호출된 KB 가 전부 검색 불가(재임베딩 전이거나 벡터 차원이 맞지
      // 않음)면 kb_unsearchable, 실패한 호출이 있으면 search_failed, 그 외(검색은
      // 됐으나 임계 미달 등)면 no_results (CLE-KB-SEARCH-TOOL 「검색 진단」).
      if (
        this.kbCallCount > 0 &&
        this.unsearchableKbCallCount === this.kbCallCount
      ) {
        base.skipReason = 'kb_unsearchable';
      } else {
        base.skipReason =
          this.failedKbCallCount > 0 ? 'search_failed' : 'no_results';
      }
    }
    // rerank_mode ≠ off KB 가 호출됐다면 가장 최근 rerank 진단을 노출한다.
    if (this.rerank) {
      base.rerank = this.rerank;
    }
    return base;
  }

  /** Multi-turn resume 를 위해 기존 ragSources 배열을 hydrate. */
  static fromState(
    initialKbCount: number,
    existingSources: unknown[],
  ): RagAccumulator {
    const acc = new RagAccumulator(initialKbCount);
    // Hydrate the dedupe set so subsequent pushSources() calls don't
    // re-add chunks that were already collected on prior turns.
    for (const item of existingSources) {
      const chunkId =
        item && typeof item === 'object'
          ? ((item as { chunkId?: unknown }).chunkId as string | undefined)
          : undefined;
      if (typeof chunkId === 'string') acc.seenChunkIds.add(chunkId);
    }
    acc.sources.push(...existingSources);
    return acc;
  }
}

/**
 * 노드 누적과 turn delta 두 accumulator 를 동시에 갱신하는 thin wrapper.
 * "delta 의 합 = 노드 전체 누적" 불변식을 호출자 규율 대신 타입 시스템 수준에서
 * 강제한다. provider 결과를 한 번 push 하면 두 곳이 항상 동기 상태.
 */
class RagAccumulatorGroup {
  constructor(
    readonly node: RagAccumulator,
    readonly turn: RagAccumulator,
  ) {}

  pushSources(items: unknown[] | undefined): void {
    this.node.pushSources(items);
    this.turn.pushSources(items);
  }

  pushDiagnostic(d: KbSearchDiagnostic | undefined): void {
    this.node.pushDiagnostic(d);
    this.turn.pushDiagnostic(d);
  }
}

/**
 * AI Agent 노드의 turn 실행 엔진 — 핸들러에서 분리한 무상태 collaborator
 * (behavior-preserving). single-turn /
 * multi-turn 첫 진입(park) / multi-turn 재개 루프 전체와, 그 루프가 구동하는
 * tool 실행(`executeProviderToolBatch` / `runProviderTool`)·turn 종결 출력 조립
 * (`buildMultiTurnFinalOutput` / `buildConditionOutput` / `endMultiTurnConversation`
 * / `_retryState`)·ConversationThread push 헬퍼를 담당한다.
 *
 * 핸들러(`AiAgentHandler`)는 NodeHandler 인터페이스 표면(`execute` / `validate`)
 * 과 엔진/IE 공유 계약(`processMultiTurnMessage` polymorphic 시그니처
 * — spec/5-system/4-execution-engine.md §1.3·information_extractor 공유) 및
 * 엔진 호출 진입점(`endMultiTurnConversation` / `buildMultiTurnFinalOutput`)만
 * 잔류시키고 본 executor 로 **단방향 위임**한다 (executor → handler 역참조 없음).
 *
 * 외부 의존(`llmService` chat·`toolProviders` 도구 실행·`eventEmitter` 텔레메트리·
 * `conversationThreadService` thread push)과 선행 collaborator(`conditionEvaluator`
 * #665·`memoryManager` #668)는 전부 생성자로 주입받아 클래스 자체는 실행별 가변
 * 상태를 보유하지 않는다 (#665·#668 무상태 collaborator 선례와 동형). 미주입
 * fixture 는 thread/telemetry 없는 동작으로 graceful degrade 한다.
 *
 * 동작 보존 체크리스트: spec/4-nodes/3-ai/1-ai-agent.md §6.2(멀티턴 blocking
 * 흐름)·§7.4~7.9(출력 포트 shape·`_resumeState`/`_resumeCheckpoint`/`_retryState`
 * 생명주기)·§12.6~12.8(form 재호출 가드·formData cap·retry_last_turn).
 */
/**
 * Multi-turn turn 메모리 재주입 (spec §6.2 d.5/d.6) 메타. processMultiTurnMessage
 * 와 추출 helper {@link AiTurnExecutor.applyMultiTurnTurnMemory} 가 공유한다.
 */
type MultiTurnMemoryMeta = {
  strategy: MemoryStrategy;
  summarized: boolean;
  recalledCount: number;
  tokenBudgetUsed: number;
  /**
   * 이 turn 의 요약 압축이 누적 `messages` 에서 물리 제거한 메시지 수
   * (요약이 커버한 오래된 exchange). 0 이면 물리 압축 미발생.
   */
  compactedMessages?: number;
};

/**
 * Turn 출력 accumulator 묶음 (condition-route helper 의 ISP
 * 경계 완화). turn 단위로 누적되는 진단/추적 버퍼를 한 객체로 전달한다.
 */
interface TurnOutputAccumulators {
  ragAcc: RagAccumulator;
  turnRagAcc: RagAccumulator;
  mcpDiagnosticsAcc: McpDiagnosticsAccumulator;
  presentationPayloads: PresentationPayload[];
  presentationCalls: PresentationCallTrace[];
  presentationSchemaViolations: PresentationSchemaViolation[];
  llmCalls: LlmCallRecord[];
  toolCallTraces: ToolCallTrace[];
}

/** 멀티턴의 턴 하나를 `meta.turnDebug[]` 에 남길 기록으로 만든다. */
function agentTurnDebugEntryOf(
  turnIndex: number,
  totalDurationMs: number,
  {
    llmCalls,
    toolCallTraces,
    turnRagAcc,
  }: Pick<TurnOutputAccumulators, 'llmCalls' | 'toolCallTraces' | 'turnRagAcc'>,
): AgentTurnDebugEntry {
  return {
    turnIndex,
    llmCalls,
    totalDurationMs,
    ...(toolCallTraces.length > 0 ? { toolCalls: [...toolCallTraces] } : {}),
    ragSources: turnRagAcc.getSources(),
    ragDiagnostics: turnRagAcc.getDiagnostics(),
  };
}

/** 시스템 메시지를 뺀 마지막 메시지의 글. 그런 메시지가 없으면 빈 문자열이다. */
function lastMessageContentOf(messages: ChatMessage[] | undefined): string {
  return messages?.findLast(({ role }) => role !== 'system')?.content ?? '';
}

/**
 * 단일 턴의 thread 주입 결과. {@link AiTurnExecutor.applySingleTurnMemoryInjection}
 * 이 반환하고 {@link AiTurnExecutor.buildSingleTurnMeta} ·
 * {@link AiTurnExecutor.buildSingleTurnErrorOutput} 이 `meta.contextInjection` 에 쓴다.
 */
type SingleTurnInjection = ReturnType<AiTurnExecutor['injectThreadContext']>;

/**
 * {@link AiTurnExecutor.applySingleTurnMemoryInjection} 의 결과. 자동 메모리 주입(롤링 요약
 * `chat` · 요약 모델 설정 해석 등)이 실패하면 `memoryError` 쪽이다. 호출부가 그 오류로
 * `error` 포트 출력을 만든다(REQ-AGENT-024, NERV Task CLE-T-Q38K9F).
 */
type SingleTurnMemoryInjectionResult =
  | {
      messages: ChatMessage[];
      finalSystemPrompt: string;
      memoryMeta: SingleTurnMemoryMeta | undefined;
      singleTurnInjection: SingleTurnInjection;
    }
  | { memoryError: unknown; singleTurnInjection: SingleTurnInjection };

/**
 * 단일 턴 `error` 포트 출력을 만든 실패 단계. 로그 문구와 `meta.durationMs` 의 시작 시각이
 * 이 값에 따라 갈린다({@link AiTurnExecutor.buildSingleTurnErrorOutput}).
 */
type SingleTurnFailedStep = 'LLM config' | 'LLM call' | 'memory injection';

/**
 * 단일 턴 자동 메모리 전략 메타(spec §7 `meta.memory`). manual 전략이면 없다.
 * {@link MultiTurnMemoryMeta} 와 달리 압축 메시지 수(`compactedMessages`)는 싣지 않는다.
 */
type SingleTurnMemoryMeta = {
  strategy: MemoryStrategy;
  summarized: boolean;
  recalledCount: number;
  tokenBudgetUsed: number;
};

/** 단일 턴 `meta` 의 토큰 4종. */
interface TokenTotals {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  thinkingTokens: number;
}

/** `chat` 결과 하나의 usage 를 `meta` 토큰 4종으로 옮긴다. usage 가 없으면 0. */
function toTokenTotals(usage: ChatResult['usage'] | undefined): TokenTotals {
  return {
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    totalTokens: usage?.totalTokens ?? 0,
    thinkingTokens: usage?.thinkingTokens ?? 0,
  };
}

/** `llmCalls` 에 기록된(성공한) 호출 전부의 usage 합. 호출이 없으면 전부 0. */
function sumLlmCallUsage(llmCalls: readonly LlmCallRecord[]): TokenTotals {
  const sum = toTokenTotals(undefined);
  for (const call of llmCalls) {
    const usage = toTokenTotals(
      (call.responsePayload as ChatResult | undefined)?.usage,
    );
    sum.inputTokens += usage.inputTokens;
    sum.outputTokens += usage.outputTokens;
    sum.totalTokens += usage.totalTokens;
    sum.thinkingTokens += usage.thinkingTokens;
  }
  return sum;
}

/**
 * 비-provider 도구 결과 stub 문자열 (single/multi-turn 도구 루프 공유)
 * condition deferral 은 "최종 판단 유도" 신호다. 실행하지 않은 도구 호출에 돌려주는 값은
 * `ToolLoopFollowUp` 이 정한다.
 */
const CONDITION_DEFERRAL_RESULT_MSG =
  '확인되었습니다. 도구 실행 결과를 참고하여 최종 판단해주세요.';

/**
 * AI Agent 노드의 single-turn / multi-turn 실행을 담당.
 *
 * ### `ToolDefinitionPayloadExceededError` 전파 계약 (spec §4.2/§7.3, 03 리뷰 W2)
 *
 * `buildTools`(공유 pre-flight) 가 도구 정의 payload 예산 초과로 throw 할 때,
 * 두 진입점의 처리 방식은 **의도적으로 비대칭**이며 공식 계약이다 (통일은 후속
 * plan 범위 — 여기서 임의로 변경하지 말 것):
 *
 *  - `executeSingleTurn` — try/catch 로 잡아 §7.3 error 포트 output 을 그대로
 *    **return** 한다 (throw 전파 아님). 이 메서드는 엔진의 node-handler 진입점
 *    이라 스스로 최종 output shape 을 만들어야 하기 때문이다.
 *  - multi-turn(`processMultiTurnMessage`/`handleAiMessageTurn` 경로) — 잡지
 *    않고 그대로 **throw** 전파한다. 상위 orchestrator 의 catch 가
 *    `extractAiTurnErrorPayload` 로 `code`/`details` 를 passthrough 해 동일한
 *    §7.3 error 포트 shape 을 조립하므로, 이 계층에서 다시 감쌀 필요가 없다.
 *
 * 두 경로 모두 최종적으로 사용자에게는 동일한 `TOOL_DEFINITION_PAYLOAD_EXCEEDED`
 * error 포트 output 이 도달한다 — 차이는 "어느 계층이 조립하는가" 뿐이다.
 *
 * ### LLM 호출 실패 (REQ-AGENT-024)
 *
 * `llmService.chat` 실패도 같은 방향으로 갈린다. `executeSingleTurn` 은 잡아서
 * `error` 포트 output 을 return 하고(`buildSingleTurnErrorOutput`), 멀티턴 재개는
 * throw 해 orchestrator 가 조립한다. 두 경로의 `code` · `details.retryable` 은 같은
 * `extractAiTurnErrorPayload`(`nodes/ai/shared/llm-error-payload.ts`)가 정한다. 단일 턴
 * catch 는 맨 앞에서 `rethrowIfNodeCancelled` 로 노드 취소를 AbortError 로 던진다.
 * 단일 턴은 첫 호출 · 도구 반복의 `chat` 과 자동 메모리 주입(롤링 요약 `chat` · 요약 모델
 * 설정 해석, `applySingleTurnMemoryInjection`) 실패를 이렇게 처리한다(CLE-T-Q38K9F).
 *
 * 노드 LLM 설정(`llmConfigId`) 조회 실패는 단일 턴과 멀티턴 첫 진입이 모두 `error` 포트 output 을
 * return 한다(`resolveNodeLlmConfig`). 멀티턴 재개 턴의 조회 실패는 다른 재개 실패처럼 throw 한다.
 *
 * 프로바이더 정책으로 막힌 빈 답({@link contentFilteredEmptyReplyError})도 두 경로에서 같은 방향으로
 * 갈린다. 응답이 온 호출이라 그 호출의 기록과 토큰은 에러 출력에 남는다.
 */
export class AiTurnExecutor {
  constructor(
    private readonly llmService: LlmService,
    /** 조건 평가 collaborator (refactor §M-1 1단계, #665) — 핸들러가 소유·주입. */
    private readonly conditionEvaluator: AiConditionEvaluator,
    /** 자동 메모리 전략 collaborator (refactor §M-1 2단계, #668) — 핸들러가 소유·주입. */
    private readonly memoryManager: AiMemoryManager,
    private readonly toolProviders: AgentToolProvider[] = [],
    /**
     * Optional. 각 provider 도구 실행마다 `tool_call_started` / `tool_call_completed`
     * 이벤트를 엔진 `ExecutionEventEmitter` facade 로 emit (단일 emit sink, EIA §R10).
     * 인라인 `import()` 타입으로 `nodes/` → `modules/execution-engine/` top-level import
     * 그래프·잠재 순환을 만들지 않는다 (핸들러 동일 패턴). 미주입 시 텔레메트리 무음.
     */
    private readonly eventEmitter?: import('../../../modules/execution-engine/events/execution-event-emitter.service').ExecutionEventEmitter,
    /**
     * Optional. workflow-scoped ConversationThread 에 user/assistant/tool turn 을
     * push 하고 thread 를 LLM chat 에 주입한다 (단일 mutation 진입점, spec/conventions/
     * conversation-thread.md §2.2). 미주입 시 thread 없는 원래 동작으로 degrade.
     */
    private readonly conversationThreadService?: import('../../../modules/execution-engine/conversation-thread/conversation-thread.service').ConversationThreadService,
  ) {}

  /* ─── ConversationThread push helpers (spec §2.2) ─────────────────────── */

  /**
   * NodeRef from the engine-injected ExecutionContext (executeSingleTurn /
   * executeMultiTurn first-turn path). Engine doesn't yet propagate
   * label/type; fall back to nodeId for label and hard-code 'ai_agent' for
   * type — sufficient for thread display until engine ships richer node
   * metadata to handlers (v2).
   */
  private buildAiNodeRefFromContext(
    context: ExecutionContext,
    config: Record<string, unknown>,
  ): NodeRef {
    const id = context.nodeId ?? '';
    return {
      id,
      label: id,
      type: 'ai_agent',
      config: context.rawConfig ?? config,
    };
  }

  /**
   * in-memory `_resumeState`(Record) 를 `ResumeState` 로 좁히는 단일 진입점 (M-7).
   * `state` 는 재할당되지 않으므로 컴파일 타임 캐스트만 — 런타임 no-op.
   * 여러 메서드에 흩어져 있던 `state as ResumeState` 를 대체해 일관화한다.
   */
  private narrowResumeState(state: Record<string, unknown>): ResumeState {
    return state;
  }

  /**
   * NodeRef from `state` carried across multi-turn resumes. `state.rawConfig`
   * is the frozen snapshot taken at the first turn (engine `state.rawConfig`
   * policy — `spec/5-system/4-execution-engine.md §6.1`).
   */
  private buildAiNodeRefFromState(state: ResumeState): NodeRef {
    const id = state.nodeId ?? '';
    return {
      id,
      label: id,
      type: 'ai_agent',
      // rawConfig 는 스키마상 unknown(진짜 dynamic node config) — domain 캐스트 유지.
      config: (state.rawConfig as Record<string, unknown> | undefined) ?? {},
    };
  }

  /** Thread reference carried in `state` from the first multi-turn turn. */
  private threadHolderFromState(state: ResumeState): ThreadHolder | undefined {
    // conversationThreadRef 는 스키마상 unknown 유지 — domain 캐스트 유지.
    const ref = state.conversationThreadRef as ConversationThread | undefined;
    return ref ? { conversationThread: ref } : undefined;
  }

  /**
   * Push a single user/assistant turn onto the thread. No-op when the
   * service or thread reference is missing (test fixtures, legacy paths).
   */
  private pushAiThreadTurn(
    target: ThreadHolder | undefined,
    nodeRef: NodeRef,
    source: 'ai_user' | 'ai_assistant',
    content: string,
    toolCalls?: ConversationTurnToolCall[],
    presentations?: PresentationPayload[],
  ): void {
    if (!this.conversationThreadService || !target) return;
    if (source === 'ai_user') {
      this.conversationThreadService.appendAiUserMessage(target, {
        node: nodeRef,
        content,
      });
    } else {
      this.conversationThreadService.appendAiAssistantMessage(target, {
        node: nodeRef,
        content,
        ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
        ...(presentations && presentations.length > 0 ? { presentations } : {}),
      });
    }
  }

  /**
   * Inject the ConversationThread (excluding the current node's own turns)
   * into the LLM chat. spec/conventions/conversation-thread.md §5.
   *
   * Returns the mutated messages + system prompt so the caller can hand
   * them to llmService.chat, plus a debug snapshot for `meta.contextInjection`.
   *
   * Single-turn: invoke once immediately before the first chat.
   * Multi-turn: invoke once during executeMultiTurn (the injected turns are
   *   then carried in `_resumeState.messages` for every subsequent chat).
   */
  private injectThreadContext(args: {
    target: ThreadHolder | undefined;
    selfNodeId: string;
    config: Record<string, unknown>;
    messages: ChatMessage[];
    finalSystemPrompt: string;
    /** 이어받은 메시지의 항목 번호. 첫 턴의 사용자 메시지로 들어가므로 주입에서 뺀다. */
    excludeSeqs?: readonly number[];
  }): {
    messages: ChatMessage[];
    finalSystemPrompt: string;
    injection: {
      appliedScope: 'none' | 'thread' | 'lastN';
      appliedMode: 'messages' | 'system_text';
      injectedTurns: number;
      droppedTurns: number;
      totalInjectedChars: number;
    };
  } {
    // 노드무관 thread 주입 로직은 공유 유틸로 추출됨 (3 AI 노드 공통,
    // spec/conventions/conversation-thread.md §5). AI Agent 의 manual
    // `contextScope` 동작은 100% 불변 — `memoryStrategy ∈ {summary_buffer,
    // persistent}` 자동 메모리 경로는 호출부(execute)가 strategy 로 분기한다.
    return injectConversationContext<ThreadHolder>({
      reader: this.conversationThreadService,
      target: args.target,
      selfNodeId: args.selfNodeId,
      config: args.config,
      messages: args.messages,
      finalSystemPrompt: args.finalSystemPrompt,
      excludeSeqs: args.excludeSeqs,
    });
  }

  /**
   * Tool turn opt-in gate. `includeToolTurns: true` lets KB / MCP / condition
   * tool-loop turns flow into the thread; default false keeps the thread
   * lean (only final assistant per spec §2.2 / §2.4).
   */
  private isToolTurnsEnabled(
    source: Record<string, unknown> | undefined,
  ): boolean {
    return source?.includeToolTurns === true;
  }

  /** Tool result push (opt-in via `state.includeToolTurns === true`). */
  private pushAiToolResultTurn(
    target: ThreadHolder | undefined,
    nodeRef: NodeRef,
    toolCallId: string,
    content: string,
  ): void {
    if (!this.conversationThreadService || !target) return;
    this.conversationThreadService.appendAiToolResult(target, {
      node: nodeRef,
      toolCallId,
      content,
    });
  }

  /**
   * Run a provider tool with telemetry: emit started/completed events via
   * the ExecutionEventEmitter facade,
   * catch exceptions so the LLM can still recover in the next turn, and
   * record a {@link ToolCallTrace} for `meta.turnDebug[].toolCalls`.
   */
  private async runProviderTool(args: {
    provider: AgentToolProvider;
    call: ToolCall;
    executionId: string;
    nodeId: string;
    nodeExecutionId?: string;
    workflowId?: string;
    workspaceId: string;
    config: Record<string, unknown>;
    turnIndex: number;
    /**
     * dry-run 재실행 여부 — {@link ProviderExecCtx.dryRun} 로 그대로 넘긴다.
     * 필수다. 빠뜨리면 컴파일이 막아서, 새 호출부가 값을 안 넘긴 채 MCP 도구를 실제로
     * 부르게 되는 일이 없다(`undefined` 는 "실제 실행"으로 읽힌다).
     */
    dryRun: boolean;
    /**
     * 노드 취소 신호 — {@link ProviderExecCtx.signal} 로 넘긴다. 신호가 없는 경로도 `undefined` 를
     * 적어 넘기게 해서 새 호출부가 신호를 빠뜨리지 않게 한다.
     */
    signal: AbortSignal | undefined;
  }): Promise<{ result: AgentToolResult; trace: ToolCallTrace }> {
    const { provider, call, executionId, nodeId, turnIndex } = args;
    const startedAt = Date.now();
    const startedAtIso = toIso(startedAt);

    const startedPayload: ToolCallStartedPayload = {
      nodeId,
      turnIndex,
      toolCallId: call.id,
      name: call.name,
      arguments: call.arguments,
      startedAt: startedAtIso,
    };
    await this.eventEmitter?.emitExecution(
      executionId,
      ExecutionEventType.TOOL_CALL_STARTED,
      startedPayload,
    );

    let result: AgentToolResult;
    let status: 'success' | 'error';
    let error: string | undefined;

    try {
      result = await provider.execute(call, {
        config: args.config,
        workspaceId: args.workspaceId,
        executionId,
        nodeExecutionId: args.nodeExecutionId,
        workflowId: args.workflowId,
        dryRun: args.dryRun,
        ...(args.signal !== undefined ? { signal: args.signal } : {}),
      });
      status = result.status ?? 'success';
      error = result.error;
    } catch (err: unknown) {
      // 노드 취소로 끊긴 도구 호출은 도구 결과로 바꾸지 않고 엔진까지 던진다(노드 취소 규칙 3).
      // 신호가 열려 있을 때의 `AbortError`(provider 자신의 시간 한도 등)는 아래처럼 도구 실패다.
      if (args.signal?.aborted === true && isAbortErrorLike(err)) throw err;
      // Log the full original exception server-side for debugging and
      // surface only a sanitized summary to client / LLM context.
      const sanitized = sanitizeToolError(err);
      AiTurnExecutor.logger.warn(
        `Provider "${provider.key}" tool ${call.name} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      result = {
        toolCallId: call.id,
        content: JSON.stringify({ error: sanitized }),
        status: 'error',
        error: sanitized,
      };
      status = 'error';
      error = sanitized;
    }

    const finishedAtMs = Date.now();
    const durationMs = finishedAtMs - startedAt;
    const finishedAtIso = toIso(finishedAtMs);
    const trace: ToolCallTrace = {
      toolCallId: call.id,
      name: call.name,
      providerKey: provider.key,
      status,
      durationMs,
      startedAt: startedAtIso,
      finishedAt: finishedAtIso,
      ...(error !== undefined ? { error } : {}),
    };

    if (status === 'error') {
      AiTurnExecutor.logger.warn(
        `Tool call ${call.name} (${call.id}) finished with status=error in ${durationMs}ms: ${error}`,
      );
    }

    const completedPayload: ToolCallCompletedPayload = {
      nodeId,
      turnIndex,
      toolCallId: call.id,
      // Preview only — full result lives in the messages snapshot sent via
      // `ai_message` and in persisted outputData.
      content: previewContent(result.content),
      status,
      ...(error !== undefined ? { error } : {}),
      durationMs,
      startedAt: startedAtIso,
      finishedAt: finishedAtIso,
    };
    await this.eventEmitter?.emitExecution(
      executionId,
      ExecutionEventType.TOOL_CALL_COMPLETED,
      completedPayload,
    );

    return { result, trace };
  }

  /**
   * 한 turn 의 provider tool 호출 묶음을 Promise.all 로 병렬 실행하고 결과를
   * 입력 순서대로 messages·trace·ragGroup 에 결정적으로 누적한다. 잔여 한도를
   * 초과하는 호출은 실행하지 않고 `skippedResult` 를 tool_result 로 회신해 모든
   * tool_use ↔ tool_result 매칭 요건(Anthropic) 을 만족시킨다. 불완전한 답의 호출은
   * 잔여 한도가 0 으로 와서 하나도 실행하지 않는다.
   *
   * single-turn / multi-turn resume 양쪽에서 동일 정책을 보장하기 위한 단일
   * 진입점 — 이 메서드를 거치지 않고 provider 를 직접 실행하는 신규 경로는
   * 추가하지 않는다.
   */
  private async executeProviderToolBatch(args: {
    calls: Array<{ provider: AgentToolProvider; call: ToolCall }>;
    remainingBudget: number;
    /** 실행하지 않은 호출에 돌려줄 도구 결과 */
    skippedResult: string;
    executionId: string;
    nodeId: string;
    nodeExecutionId?: string;
    workflowId?: string;
    workspaceId: string;
    config: Record<string, unknown>;
    turnIndex: number;
    /** dry-run 재실행 여부 — 각 provider 호출의 ctx.dryRun. 필수(위 runProviderTool 참조). */
    dryRun: boolean;
    /** 노드 취소 신호 — 각 provider 호출의 ctx.signal. 필수(위 runProviderTool 참조). */
    signal: AbortSignal | undefined;
    ragGroup: RagAccumulatorGroup;
    /**
     * MCP 진단 누적기 — 본 batch 가 실행한 `mcp_*` 호출을 종류별(tool/resource_read/
     * prompt_get)로 분류해 카운터를 증가시킨다. spec/5-system/11-mcp-client.md §6.2.
     */
    mcpDiagnosticsAcc?: McpDiagnosticsAccumulator;
    toolCallTraces: ToolCallTrace[];
    messages: ChatMessage[];
    /**
     * 도구 결과를 대화 기록에 남긴다. 실행하지 않은 호출의 결과도 넘기고 표시 도구(`render_*`)의 결과는 넘기지
     * 않는다. 표시 내용은 `presentations[]` 로 따로 남는다. 도구 기록(`includeToolTurns`)을 끈 노드는 주지 않는다.
     */
    recordToolResult?: (toolCallId: string, content: string) => void;
    /**
     * `render_*` display-only payloads — appended to the next `ai_assistant`
     * turn's top-level `presentations[]` by the caller. spec §7.10.
     */
    presentationPayloads?: PresentationPayload[];
    /** `meta.presentationCalls[]` metric accumulator (spec §7.10). */
    presentationCalls?: PresentationCallTrace[];
    /** `meta.presentationSchemaViolations[]` (spec §4.1 silent drop trace). */
    presentationSchemaViolations?: PresentationSchemaViolation[];
    /**
     * Per-`toolName` schema violation counter spanning the AI Agent execution
     * (single-turn loop / multi-turn all turns). spec §4.1: 1회 재시도 후에도
     * schema 위반이면 silent drop. counter 가 2 이상이 되면 본 batch 가
     * `presentationCalls[].status = 'dropped'` 로 강등하고 tool_result 를
     * `{ok:true, dropped:true}` 로 회신해 LLM 의 다음 turn 에서 재시도를
     *유도하지 않는다.
     */
    presentationViolationCounters?: Map<string, number>;
  }): Promise<{
    executedCount: number;
    /**
     * `render_form` blocking signal — handler enters waiting_for_input flow
     * (spec §6.1.d.ii). At most one per batch (the first tool_use wins; later
     * render_form calls in the same batch are silent-dropped as schema
     * violations by the caller).
     */
    blockingFormRender?: {
      toolCallId: string;
      formConfig: Record<string, unknown>;
    };
  }> {
    const safeBudget = Math.max(0, args.remainingBudget);
    const toRun = args.calls.slice(0, safeBudget);
    const truncated = args.calls.slice(safeBudget);

    const batchResults = await Promise.all(
      toRun.map(({ provider, call }) =>
        this.runProviderTool({
          provider,
          call,
          executionId: args.executionId,
          nodeId: args.nodeId,
          nodeExecutionId: args.nodeExecutionId,
          workflowId: args.workflowId,
          workspaceId: args.workspaceId,
          config: args.config,
          turnIndex: args.turnIndex,
          dryRun: args.dryRun,
          signal: args.signal,
        }),
      ),
    );

    let blockingFormRender:
      { toolCallId: string; formConfig: Record<string, unknown> } | undefined;

    const pushToolResult = (
      name: string,
      toolCallId: string,
      content: string,
    ): void => {
      args.messages.push({ role: 'tool', content, toolCallId });
      if (!isRenderToolName(name)) args.recordToolResult?.(toolCallId, content);
    };

    for (const { result: execResult, trace } of batchResults) {
      args.toolCallTraces.push(trace);
      args.ragGroup.pushSources(execResult.ragSourcesDelta);
      args.ragGroup.pushDiagnostic(execResult.ragDiagnosticsDelta);

      // spec §6.2 — MCP 호출 카운터. 실제 실행된(예산 미초과) 호출만 집계하며,
      // 성공/실패 무관하게 시도 1회로 센다. list_* discovery 메타도구는 미집계.
      if (args.mcpDiagnosticsAcc) {
        const kind = classifyMcpCall(trace.name);
        if (kind === 'tool') args.mcpDiagnosticsAcc.toolCalls++;
        else if (kind === 'resource_read')
          args.mcpDiagnosticsAcc.resourceReads++;
        else if (kind === 'prompt_get') args.mcpDiagnosticsAcc.promptGets++;
        // spec §8.1 — call-phase 서버측 실패는 provider 가 mcpErrorDelta 로 보고
        // (build-phase errors[] 와 대칭). client-side 실패는 delta 미set.
        if (execResult.mcpErrorDelta) {
          args.mcpDiagnosticsAcc.errors.push(execResult.mcpErrorDelta);
        }
      }

      // render_* schema-violation retry gate (spec §4.1 — 1회 재시도 후 drop).
      // The counter spans the whole AI Agent execution (caller maintains the
      // Map across turns). On the 2nd+ violation for the same `toolName` we
      // (a) demote the trace status to `'dropped'`, (b) skip the LLM-visible
      // error content so the model isn't tempted to keep retrying.
      let toolResultContent = execResult.content;
      const violation = execResult.presentationSchemaViolation;
      if (violation && args.presentationViolationCounters) {
        const prev =
          args.presentationViolationCounters.get(violation.toolName) ?? 0;
        const next = prev + 1;
        args.presentationViolationCounters.set(violation.toolName, next);
        if (next > 1) {
          // Silent drop — keep tool_result well-formed so Anthropic's
          // tool_use ↔ tool_result pairing requirement holds, but signal
          // dropped status so the LLM stops retrying.
          toolResultContent = JSON.stringify({ ok: true, dropped: true });
          if (execResult.presentationCall) {
            execResult.presentationCall.status = 'dropped';
          }
          // Mark attempts on the recorded violation so downstream can see
          // how many retries the model burned.
          violation.attempts = next;
        }
      }

      // render_* (display-only) — push payload to ai_assistant turn buffer.
      if (execResult.presentationPayload && args.presentationPayloads) {
        args.presentationPayloads.push(execResult.presentationPayload);
      }
      if (execResult.presentationCall && args.presentationCalls) {
        args.presentationCalls.push(execResult.presentationCall);
      }
      if (
        execResult.presentationSchemaViolation &&
        args.presentationSchemaViolations
      ) {
        args.presentationSchemaViolations.push(
          execResult.presentationSchemaViolation,
        );
      }
      // render_form (interactive) — capture first blocking signal.
      if (execResult.blockingFormRender && !blockingFormRender) {
        blockingFormRender = execResult.blockingFormRender;
      }
      pushToolResult(trace.name, execResult.toolCallId, toolResultContent);
    }

    for (const { call } of truncated) {
      pushToolResult(call.name, call.id, args.skippedResult);
    }

    return {
      executedCount: batchResults.length,
      ...(blockingFormRender ? { blockingFormRender } : {}),
    };
  }

  /**
   * §6.1 단계 0.5 · [1]~[4] — single-turn 시스템 프롬프트를 §11.4 ordering 으로 조립.
   * [1] System Context Prefix → [2] 사용자 systemPrompt → [3] KB_TOOL_GUIDANCE →
   * [4] Condition suffix → (presentation guidance). [5] Thread/Memory 주입은 호출측의
   * `buildSingleTurnMessages` / `applySingleTurnMemoryInjection` 가 이 결과 **뒤에**
   * 수행한다 (ordering 의존: [3][4] suffix 포함 후 [5] 주입).
   * KB 검색은 prefill 하지 않고 LLM 이 능동 호출한다 (spec/4-nodes/3-ai/0-common.md §11.4).
   */
  private buildAgentSingleTurnSystemPrompt(
    context: ExecutionContext,
    config: Record<string, unknown>,
    systemPrompt: string,
    knowledgeBases: string[],
    conditions: ConditionDef[],
  ): string {
    const systemContextPrefix = buildSystemContextPrefixFromContext({
      context,
      config,
      now: new Date(),
    });
    let finalSystemPrompt = systemContextPrefix + systemPrompt;
    if (knowledgeBases.length > 0) {
      finalSystemPrompt += KB_TOOL_GUIDANCE;
    }
    if (conditions.length > 0) {
      finalSystemPrompt +=
        this.conditionEvaluator.buildConditionSystemPromptSuffix(conditions);
    }
    if (
      Array.isArray(config.presentationTools) &&
      config.presentationTools.length > 0
    ) {
      finalSystemPrompt += PRESENTATION_TOOLS_GUIDANCE;
    }
    return finalSystemPrompt;
  }

  /**
   * §6.1 단계 1.7 — single-turn 초기 messages(system/user) 조립 + ConversationThread
   * `ai_user` push (spec §2.2). `ai_user` push 는 LLM 호출 **전**(단계 1.7) `userPrompt`
   * resolved 직후 1회만 발생한다 — 추출 시에도 이 ordering 을 보존한다 (대응 `ai_assistant`
   * push 는 응답 직후). 메모리 회수/주입(단계 1.3/1.5)은 `applySingleTurnMemoryInjection`
   * 가 별도로 수행한다.
   */
  private buildSingleTurnMessages(
    context: ExecutionContext,
    config: Record<string, unknown>,
    finalSystemPrompt: string,
    userPrompt: string,
  ): ChatMessage[] {
    const messages: ChatMessage[] = [];
    if (finalSystemPrompt) {
      messages.push({ role: 'system', content: finalSystemPrompt });
    }
    if (userPrompt) {
      messages.push({ role: 'user', content: userPrompt });
      // ConversationThread push (spec §2.2 — single-turn ai_user, 단계 1.7, LLM 호출 전).
      this.pushAiThreadTurn(
        context,
        this.buildAiNodeRefFromContext(context, config),
        'ai_user',
        userPrompt,
      );
    }
    return messages;
  }

  /**
   * §6.1 단계 1.3·1.5 — ConversationThread / Memory 주입 (LLM 호출 전, spec §5·§6.1·§11.4 [5]).
   * single-turn 은 첫 chat 전 1회 수행하며 memoryStrategy 로 분기한다:
   *  - manual (기본): 기존 contextScope 경로 완전 무변경 (하위호환 불변식, 단계 1.5).
   *  - summary_buffer / persistent: 단계 1.5 토큰예산 롤링 요약 + (persistent) 단계 1.3 회수,
   *    안정 프리픽스 + 휘발성 꼬리 주입. 자동 전략은 contextInjection meta 미echo.
   * `memoryStrategy` 는 caller(executeSingleTurn) scope 에서 1회 resolve 해 전달한다 —
   * caller 가 이후 turn 경계 scheduleMemoryExtraction(2.7)에서도 동일 값을 쓰기 때문.
   * 호출측이 반환값으로 `messages`/`finalSystemPrompt`/`memoryMeta`/`singleTurnInjection`
   * 을 **반드시** 갱신해야 한다 (공유 accumulator 는 호출측 scope 유지 — 본 메서드에 흡수 안 함).
   *
   * 자동 전략의 `injectMemoryContext` 가 던지면(롤링 요약 `chat` · `summaryModelConfigId`
   * 해석 실패 등) 노드 취소만 `rethrowIfNodeCancelled` 로 AbortError 를 던지고, 나머지는
   * `memoryError` 로 돌려준다. 호출부가 LLM 호출 실패와 같은 `error` 포트 출력을 만든다
   * (REQ-AGENT-024, NERV Task CLE-T-Q38K9F).
   */
  private async applySingleTurnMemoryInjection(args: {
    context: ExecutionContext;
    config: Record<string, unknown>;
    messages: ChatMessage[];
    finalSystemPrompt: string;
    memoryStrategy: MemoryStrategy;
    llmConfig: Awaited<ReturnType<LlmService['resolveConfig']>>;
    model: string | undefined;
    workspaceId: string;
    userPrompt: string;
  }): Promise<SingleTurnMemoryInjectionResult> {
    const {
      context,
      config,
      memoryStrategy,
      llmConfig,
      model,
      workspaceId,
      userPrompt,
    } = args;
    let { messages, finalSystemPrompt } = args;
    let singleTurnInjection = this.injectThreadContext({
      target: context,
      selfNodeId: context.nodeId ?? '',
      config,
      messages,
      finalSystemPrompt,
    });
    let memoryMeta: SingleTurnMemoryMeta | undefined;
    if (memoryStrategy === 'manual') {
      messages = singleTurnInjection.messages;
      finalSystemPrompt = singleTurnInjection.finalSystemPrompt;
    } else {
      // 자동 전략은 contextScope 계열 무효 — contextInjection meta 미echo (spec §5·§1).
      singleTurnInjection = {
        ...singleTurnInjection,
        injection: { ...singleTurnInjection.injection, appliedScope: 'none' },
      };
      let mem: Awaited<ReturnType<AiMemoryManager['injectMemoryContext']>>;
      try {
        mem = await this.memoryManager.injectMemoryContext({
          strategy: memoryStrategy,
          target: context,
          selfNodeId: context.nodeId ?? '',
          config,
          messages,
          finalSystemPrompt,
          llmConfig,
          model: model || llmConfig.defaultModel,
          // 요약 전용 모델 (미설정이면 injectMemoryContext 가 model 로 폴백).
          summaryModelConfigId: config.summaryModelConfigId as
            string | undefined,
          workspaceId,
          executionId: context.executionId,
          // [Spec 7-llm-usage §1.3] 요약 압축 attribution — single-turn 은 context 가용.
          llmContext: {
            workflowId: context.workflowId,
            executionId: context.executionId,
            nodeExecutionId: context.nodeExecutionId,
          },
          // 노드가 취소되면 롤링 요약 요청도 끊는다(CLE-T-0R5SYN).
          signal: context.abortSignal,
          queryText: userPrompt,
          tailMode: 'prepend',
        });
      } catch (err) {
        // 노드 취소는 error 포트로 보내지 않고 AbortError 로 엔진에 넘긴다(노드 취소 규칙 3).
        rethrowIfNodeCancelled(err, context.abortSignal);
        return { memoryError: err, singleTurnInjection };
      }
      messages = mem.messages;
      finalSystemPrompt = mem.finalSystemPrompt;
      memoryMeta = mem.memory;
    }
    return { messages, finalSystemPrompt, memoryMeta, singleTurnInjection };
  }

  /**
   * spec §6.1 도구 루프 — provider 도구(executeProviderToolBatch)가 아닌 condition
   * deferral / normal 도구 호출의 tool_result 를 messages 에 기록하고 (opt-in 시)
   * thread 에 push 한다. `executeSingleTurn` 에서 추출. messages 를 in-place
   * 변이하고 갱신된 toolCallCount 를 반환한다.
   * - condition: deferral content. condition 도구는 toolCallCount 미합산 (spec §7.1
   *   `meta.toolCalls` 는 조건 도구 제외; multi-turn 동명 helper 와 동일 정책 — §6.1.f-g).
   * - normal: `callLimit` 을 넘으면 `skippedResult` (count 미증가), 아니면 normal
   *   content + toolCallCount++.
   */
  private recordSingleTurnNonProviderToolResults(args: {
    conditionToolCalls: ToolCall[];
    normalToolCalls: ToolCall[];
    messages: ChatMessage[];
    config: Record<string, unknown>;
    context: ExecutionContext;
    toolCallCount: number;
    /** 이 턴의 도구 호출 수가 이 값에 닿으면 나머지 호출은 실행하지 않는다 */
    callLimit: number;
    /** 실행하지 않은 호출에 돌려줄 도구 결과 */
    skippedResult: string;
  }): number {
    const {
      conditionToolCalls,
      normalToolCalls,
      messages,
      config,
      context,
      callLimit,
      skippedResult,
    } = args;
    let toolCallCount = args.toolCallCount;
    for (const tc of conditionToolCalls) {
      // Condition tool: send deferral message (does not count toward toolCallCount).
      const condDeferralContent = JSON.stringify({
        result: CONDITION_DEFERRAL_RESULT_MSG,
      });
      messages.push({
        role: 'tool',
        content: condDeferralContent,
        toolCallId: tc.id,
      });
      if (this.isToolTurnsEnabled(config)) {
        this.pushAiToolResultTurn(
          context,
          this.buildAiNodeRefFromContext(context, config),
          tc.id,
          condDeferralContent,
        );
      }
    }

    // 일반 도구도 maxToolCalls 합산 대상이므로 잔여 한도를 초과한 항목은(불완전한 답이면
    // 모두) `skippedResult` 로 회신해 LLM 의 다음 turn 에서 모든 tool_use 가
    // tool_result 와 매칭되도록 한다. 현재 일반 도구는 stub 결과만 만들므로
    // 실제 외부 호출 비용은 없으나, maxToolCalls 합산 시맨틱은
    // spec/4-nodes/3-ai/1-ai-agent.md §6.1.f-g 와 일치시킨다.
    for (const tc of normalToolCalls) {
      if (toolCallCount >= callLimit) {
        messages.push({
          role: 'tool',
          content: skippedResult,
          toolCallId: tc.id,
        });
        if (this.isToolTurnsEnabled(config)) {
          this.pushAiToolResultTurn(
            context,
            this.buildAiNodeRefFromContext(context, config),
            tc.id,
            skippedResult,
          );
        }
        continue;
      }
      toolCallCount++;
      const normalContent = JSON.stringify({
        result: `Tool ${tc.name} executed`,
        arguments: tc.arguments,
      });
      messages.push({
        role: 'tool',
        content: normalContent,
        toolCallId: tc.id,
      });
      if (this.isToolTurnsEnabled(config)) {
        this.pushAiToolResultTurn(
          context,
          this.buildAiNodeRefFromContext(context, config),
          tc.id,
          normalContent,
        );
      }
    }
    return toolCallCount;
  }

  /**
   * 단일 턴 도구 루프에서 LLM 이 고른 조건으로 노드를 끝내고 그 분기 출력을 조립한다. LLM 이
   * 조건 도구만 골랐을 때 부른다. {@link ToolLoopFollowUp.routesMixedCondition} 이 참이면 다른 도구가
   * 섞여 있어도 부른다(`CLE-NODE-AGENT-EXEC` 「단일 턴」 9단계). 답변을 대화 기록에 남기고 메모리
   * 추출을 예약한 뒤 {@link buildConditionOutput} 의 결과를 돌려준다.
   */
  private async handleSingleTurnConditionRoute(args: {
    result: Awaited<ReturnType<LlmService['chat']>>;
    matchedCondition: Parameters<AiTurnExecutor['buildConditionOutput']>[0];
    messages: ChatMessage[];
    config: Record<string, unknown>;
    context: ExecutionContext;
    memoryStrategy: MemoryStrategy;
    workspaceId: string;
    model: string | undefined;
    llmConfig: Awaited<ReturnType<LlmService['resolveConfig']>>;
    toolCallCount: number;
    accumulators: TurnOutputAccumulators;
    singleTurnStartedAt: number;
    rawConfig: Record<string, unknown>;
  }): Promise<NodeHandlerOutput> {
    const {
      result,
      matchedCondition,
      messages,
      config,
      context,
      memoryStrategy,
      workspaceId,
      model,
      llmConfig,
      toolCallCount,
      accumulators,
      singleTurnStartedAt,
      rawConfig,
    } = args;
    const {
      ragAcc,
      turnRagAcc,
      mcpDiagnosticsAcc,
      presentationPayloads,
      presentationCalls,
      presentationSchemaViolations,
      llmCalls,
      toolCallTraces,
    } = accumulators;
    const reason = this.conditionEvaluator.extractConditionReason(
      result.toolCalls ?? [],
      matchedCondition.id,
    );
    messages.push({ role: 'assistant', content: result.content || '' });
    // ConversationThread push (spec §2.2 — single-turn ai_assistant on condition
    // route). render_* display-only payloads accumulated from earlier batch
    // iterations attach here (spec §7.10).
    this.pushAiThreadTurn(
      context,
      this.buildAiNodeRefFromContext(context, config),
      'ai_assistant',
      result.content || '',
      undefined,
      presentationPayloads.length > 0 ? presentationPayloads : undefined,
    );
    // 턴 경계 비동기 추출 (condition-route 도 single-turn 응답 종결점).
    await this.memoryManager.scheduleMemoryExtraction({
      strategy: memoryStrategy,
      target: context,
      selfNodeId: context.nodeId ?? '',
      config,
      workspaceId,
      executionId: context.executionId,
      dryRun: isDryRun(context),
    });
    // condition-route turn duration 단일 캡처 — trace
    // durationMs 와 turnDebug 가 동일 시각을 참조하도록.
    const condRouteDurationMs = Date.now() - singleTurnStartedAt;
    // 정상 완료 · LLM 실패와 같은 기준: 이 조건 호출까지 성공한 `chat` 호출 usage 의 합.
    const tokens = sumLlmCallUsage(llmCalls);
    return this.buildConditionOutput(
      matchedCondition,
      reason,
      messages,
      1,
      {
        model: result.model ?? (model || llmConfig.defaultModel),
        totalInputTokens: tokens.inputTokens,
        totalOutputTokens: tokens.outputTokens,
        totalThinkingTokens: tokens.thinkingTokens,
        toolCalls: toolCallCount,
        ragSources: ragAcc.getSources(),
        ragDiagnostics: ragAcc.getDiagnostics(),
        mcpDiagnostics: mcpDiagnosticsAcc,
        presentationCalls:
          presentationCalls.length > 0 ? presentationCalls : undefined,
        presentationSchemaViolations:
          presentationSchemaViolations.length > 0
            ? presentationSchemaViolations
            : undefined,
        allPresentations:
          presentationPayloads.length > 0 ? presentationPayloads : undefined,
      },
      {
        llmCalls,
        totalDurationMs: condRouteDurationMs,
      },
      [
        {
          turnIndex: 1,
          llmCalls,
          totalDurationMs: condRouteDurationMs,
          ...(toolCallTraces.length > 0
            ? { toolCalls: [...toolCallTraces] }
            : {}),
          ragSources: turnRagAcc.getSources(),
          ragDiagnostics: turnRagAcc.getDiagnostics(),
        },
      ],
      rawConfig,
      'single_turn',
    );
  }

  /**
   * spec §4.2 / §7.3 — `buildTools` 를 pre-flight 실행하고, payload 예산 초과
   * (`ToolDefinitionPayloadExceededError`)를 여기서 흡수해 §7.3 error 포트
   * output 을 조립해 반환한다 (throw 전파 아님 — single-turn 계약, 클래스 JSDoc
   * §전파 계약 / W2 참고). 다른 에러는 rethrow. `executeSingleTurn` 에서 추출
   * (03 W1).
   */
  private async buildSingleTurnToolsOrError(args: {
    config: Record<string, unknown>;
    workspaceId: string;
    context: ExecutionContext;
    mcpDiagnosticsAcc: McpDiagnosticsAccumulator;
    singleTurnConfigEcho: Record<string, unknown>;
    model: string | undefined;
    llmConfig: Awaited<ReturnType<LlmService['resolveConfig']>>;
    preflightStartedAt: number;
  }): Promise<{ tools: ToolDef[] } | { errorOutput: NodeHandlerOutput }> {
    const {
      config,
      workspaceId,
      context,
      mcpDiagnosticsAcc,
      singleTurnConfigEcho,
      model,
      llmConfig,
      preflightStartedAt,
    } = args;
    try {
      // 서버마다 표현식 여부를 정해 평행 배열로 넘긴다. 원본은 `context.rawConfig` 에서만 읽는다(평가가 끝난 config 로
      // 폴백하지 않는다). 평가한 목록이 배열이 아니면 빈 목록이 된다. 도구 프로바이더도 배열이 아닌 `mcpServers` 를 서버
      // 없음으로 읽는다.
      const origins = markMcpServerRefOrigins(
        context.rawConfig?.mcpServers,
        config.mcpServers,
      );
      const toolConfig = { ...config, mcpServers: origins.mcpServers };
      const tools = await this.buildTools(
        toolConfig,
        workspaceId,
        context.executionId,
        mcpDiagnosticsAcc,
        context.nodeId ?? null,
        origins.mcpServerFromExpression,
      );
      return { tools };
    } catch (err) {
      if (err instanceof ToolDefinitionPayloadExceededError) {
        return {
          errorOutput: {
            config: singleTurnConfigEcho,
            output: {
              error: {
                code: err.code,
                message: err.message,
                details: err.details,
              },
            },
            meta: {
              model: model || llmConfig?.defaultModel,
              durationMs: Date.now() - preflightStartedAt,
            },
            port: 'error',
            status: 'ended',
          },
        };
      }
      throw err;
    }
  }

  /**
   * 단일 턴 출력 `meta` 조립. 정상 완료(`out`)와 LLM 실패(`error` 포트)가 같은 키
   * 집합을 쓰도록 한 곳에서 만든다. 키를 더하거나 고칠 때 두 경로가 함께 바뀐다.
   * 조건 라우팅 종결은 {@link AiTurnExecutor.buildConditionOutput} 이 따로 조립한다.
   *
   * 토큰 4종은 `accumulators.llmCalls` 에 기록된(성공한) `chat` 호출 usage 의 합이다
   * ({@link sumLlmCallUsage}). 정상 완료는 마지막 호출까지, LLM 실패는 실패 전까지의
   * 성공 호출이 대상이다. 조건 라우팅 종결(`handleSingleTurnConditionRoute`)도 같은 합을
   * 넘긴다. 롤링 요약 `chat` 은 `llmCalls` 에 기록되지 않아 합에 들지 않는다.
   * 정본: CLE-NODE-AI-COMMON 「토큰 회계」.
   */
  private static buildSingleTurnMeta(args: {
    durationMs: number;
    model: string | undefined;
    toolCallCount: number;
    accumulators: TurnOutputAccumulators;
    /** 주입하기 전에 끝난 실행은 `undefined` 다. */
    singleTurnInjection: SingleTurnInjection | undefined;
    memoryMeta: SingleTurnMemoryMeta | undefined;
  }): Record<string, unknown> {
    const {
      durationMs,
      model,
      toolCallCount,
      accumulators,
      singleTurnInjection,
      memoryMeta,
    } = args;
    const {
      ragAcc,
      turnRagAcc,
      mcpDiagnosticsAcc,
      presentationCalls,
      presentationSchemaViolations,
      llmCalls,
      toolCallTraces,
    } = accumulators;
    return {
      durationMs,
      model,
      ...sumLlmCallUsage(llmCalls),
      toolCalls: toolCallCount,
      ragSources: ragAcc.getSources(),
      ragDiagnostics: ragAcc.getDiagnostics(),
      ...(AiTurnExecutor.buildMcpDiagnosticsMeta(mcpDiagnosticsAcc) ?? {}),
      // Render tool (`render_*`) trace + schema violations (spec §7.10, §4.1).
      ...(presentationCalls.length > 0 ? { presentationCalls } : {}),
      ...(presentationSchemaViolations.length > 0
        ? { presentationSchemaViolations }
        : {}),
      // ConversationThread injection debug echo (spec §5.3). Echo only
      // when injection actually happened so noop runs keep the meta lean.
      ...(singleTurnInjection &&
      singleTurnInjection.injection.appliedScope !== 'none'
        ? { contextInjection: singleTurnInjection.injection }
        : {}),
      // Auto-memory echo (spec §7 meta.memory). Echo only for non-manual
      // strategies (manual 경로는 meta.memory 미출현 — 하위호환 불변식).
      ...(memoryMeta ? { memory: memoryMeta } : {}),
      turnDebug: [
        {
          turnIndex: 1,
          llmCalls,
          totalDurationMs: durationMs,
          ...(toolCallTraces.length > 0
            ? { toolCalls: [...toolCallTraces] }
            : {}),
          ragSources: turnRagAcc.getSources(),
          ragDiagnostics: turnRagAcc.getDiagnostics(),
        },
      ],
    };
  }

  /**
   * 노드 LLM 설정(`llmConfigId`)을 조회한다. 실패하면 `error` 포트 출력을 대신 돌려준다. 단일 턴과 멀티턴 첫
   * 진입이 함께 쓴다. 대화가 시작되기 전이라 thread 에 아무것도 남기지 않고 `_resumeState` · `_retryState` 도
   * 싣지 않는다. 설정을 모르므로 `model` 은 노드에 적은 값이고 없으면 빈 문자열이다.
   *
   * @throws AbortError 노드가 취소된 뒤의 실패. 엔진이 노드를 `cancelled` 로 끝낸다.
   */
  private async resolveNodeLlmConfig(args: {
    mode: 'single_turn' | 'multi_turn';
    config: Record<string, unknown>;
    context: ExecutionContext;
    workspaceId: string;
    startedAt: number;
  }): Promise<
    | { llmConfig: Awaited<ReturnType<LlmService['resolveConfig']>> }
    | { errorOutput: NodeHandlerOutput }
  > {
    const { mode, config, context, workspaceId, startedAt } = args;
    try {
      const llmConfig = await this.llmService.resolveConfig(
        config.llmConfigId as string | undefined,
        workspaceId,
      );
      return { llmConfig };
    } catch (err) {
      rethrowIfNodeCancelled(err, context.abortSignal);
      const model = (config.model as string | undefined) || '';
      const knowledgeBaseCount =
        (config.knowledgeBases as string[] | undefined)?.length ?? 0;
      return {
        errorOutput: AiTurnExecutor.buildSingleTurnErrorOutput({
          failedStep: 'LLM config',
          err,
          singleTurnConfigEcho: buildAiAgentConfigEcho(
            context.rawConfig ?? config,
            { mode, model },
          ),
          model,
          toolCallCount: 0,
          accumulators: {
            ragAcc: new RagAccumulator(knowledgeBaseCount),
            turnRagAcc: new RagAccumulator(knowledgeBaseCount),
            mcpDiagnosticsAcc: createMcpDiagnosticsAccumulator(),
            presentationPayloads: [],
            presentationCalls: [],
            presentationSchemaViolations: [],
            llmCalls: [],
            toolCallTraces: [],
          },
          startedAt,
          singleTurnInjection: undefined,
          memoryMeta: undefined,
        }),
      };
    }
  }

  /**
   * 단일 턴 실패의 `error` 포트 출력(REQ-AGENT-024). 첫 호출 · 도구 반복의
   * `chat` 과 자동 메모리 주입(롤링 요약 `chat` · 요약 모델 설정 해석) 실패, 프로바이더 정책으로
   * 막힌 빈 답({@link contentFilteredEmptyReplyError})이 여기로 온다.
   * `code` · `details.retryable` 은 멀티턴 재개와 같은 {@link extractAiTurnErrorPayload}
   * 로 정한다. `meta` 는 {@link AiTurnExecutor.buildSingleTurnMeta} 로 정상 완료와 같은
   * 키에 실패 전까지 쌓인 값만 싣는다(토큰은 응답이 온 호출의 합).
   * 최종 `ai_assistant` thread push 와 메모리 추출은 하지 않는다. 노드 취소는 여기
   * 오지 않는다. 호출부 catch 가 먼저 `rethrowIfNodeCancelled` 로 던진다.
   */
  private static buildSingleTurnErrorOutput(args: {
    /** 로그에 남길 실패 단계. */
    failedStep: SingleTurnFailedStep;
    err: unknown;
    singleTurnConfigEcho: Record<string, unknown>;
    model: string;
    toolCallCount: number;
    accumulators: TurnOutputAccumulators;
    /** `meta.durationMs` 의 시작 시각. LLM 호출 실패는 첫 호출 직전, 메모리 주입 실패는 노드 진입. */
    startedAt: number;
    /** 주입하기 전에 끝난 실행은 `undefined` 다. */
    singleTurnInjection: SingleTurnInjection | undefined;
    memoryMeta: SingleTurnMemoryMeta | undefined;
  }): NodeHandlerOutput {
    const {
      failedStep,
      err,
      singleTurnConfigEcho,
      model,
      toolCallCount,
      accumulators,
      startedAt,
      singleTurnInjection,
      memoryMeta,
    } = args;
    const error = extractAiTurnErrorPayload(err);
    AiTurnExecutor.logger.warn(
      `AI Agent ${failedStep} failed (code=${error.code}): ${error.message}`,
    );
    return {
      config: singleTurnConfigEcho,
      output: { error },
      meta: AiTurnExecutor.buildSingleTurnMeta({
        durationMs: Date.now() - startedAt,
        model,
        toolCallCount,
        accumulators,
        singleTurnInjection,
        memoryMeta,
      }),
      port: 'error',
      status: 'ended',
    };
  }

  async executeSingleTurn(
    _input: unknown,
    config: Record<string, unknown>,
    context: ExecutionContext,
  ): Promise<NodeHandlerOutput> {
    // pre-flight(`buildTools`) 시작 시각 — §4.2 payload 예산 초과 실패의 error
    // 포트 output 에서 `meta.durationMs` 산정에 쓴다. LLM turn 타이밍용
    // `singleTurnStartedAt`(아래, LLM 첫 호출 직전)와 별개로 method 진입 시점을
    // 잡는다 (구 `singleTurnEnteredAt` — 03 W4 개명, 두 이름 혼동 방지).
    const preflightStartedAt = Date.now();
    const model = config.model as string | undefined;
    const systemPrompt = (config.systemPrompt as string) || '';
    const userPrompt = (config.userPrompt as string) || '';
    const temperature = config.temperature as number | undefined;
    const maxTokens = config.maxTokens as number | undefined;
    const responseFormat = (config.responseFormat as 'text' | 'json') || 'text';
    const jsonSchema = config.jsonSchema as Record<string, unknown> | undefined;
    const knowledgeBases = (config.knowledgeBases as string[]) || [];
    const maxToolCalls = maxToolCallsOf(config);
    const conditions = (config.conditions as ConditionDef[]) || [];

    // CONVENTIONS Principle 7 — config echoes raw user input
    // (systemPrompt / userPrompt / per-condition prompt may be `{{ ... }}`
    // templates). Engine resolves expressions before dispatch so the local
    // variables hold evaluated values for runtime LLM calls. Tool-connection
    // fields (`toolNodeIds` / `toolOverrides`) are out of scope per the
    // tool-connection-rewrite plan; the rest of the config schema is
    // covered.
    const rawConfig = context.rawConfig ?? config;

    const workspaceId = (context.variables?.__workspaceId as string) || '';
    const resolved = await this.resolveNodeLlmConfig({
      mode: 'single_turn',
      config,
      context,
      workspaceId,
      startedAt: preflightStartedAt,
    });
    if ('errorOutput' in resolved) return resolved.errorOutput;
    const { llmConfig } = resolved;

    const ragAcc = new RagAccumulator(knowledgeBases.length);
    // Single-turn 은 한 턴이라 turn delta = 노드 누적이지만, turnDebug[0]
    // 도 동일 키로 노출해 멀티턴 출력과 스키마 일관성을 유지한다.
    const turnRagAcc = new RagAccumulator(knowledgeBases.length);
    const ragGroup = new RagAccumulatorGroup(ragAcc, turnRagAcc);
    // MCP 진단 누적 (serverSummaries / errors / 호출 카운터). spec §6.2 구조화
    // 객체. buildTools 로 serverSummaries·errors 가, tool 실행 choke point 에서
    // 카운터가 채워진다. attempted 아니면 meta emit 시 자동 omit.
    const mcpDiagnosticsAcc = createMcpDiagnosticsAccumulator();
    // Render tool (`render_*`) accumulators. spec §4.1·§7.10. Single-turn
    // 은 render_form 이 silent-drop 되므로 display-only payloads 만 의미가 있다.
    const presentationPayloads: PresentationPayload[] = [];
    const presentationCalls: PresentationCallTrace[] = [];
    const presentationSchemaViolations: PresentationSchemaViolation[] = [];
    // Per-toolName retry counter for spec §4.1 schema-violation gate.
    // Spans the single-turn tool loop; multi-turn has its own counter.
    const presentationViolationCounters = new Map<string, number>();

    // §6.1 단계 0.5 — System prompt 를 §11.4 ordering [1]~[4] 으로 조립.
    // §11.4 [5] Thread/Memory 주입(단계 1.3/1.5)은 아래 applySingleTurnMemoryInjection
    // 가 이 결과 뒤에 수행한다 (ordering 의존: [3][4] suffix 포함 후 [5] 주입).
    const finalSystemPrompt = this.buildAgentSingleTurnSystemPrompt(
      context,
      config,
      systemPrompt,
      knowledgeBases,
      conditions,
    );

    // §6.1 단계 1.7 — 초기 messages(system/user) 조립 + ConversationThread `ai_user`
    // push (spec §2.2, LLM 호출 전).
    let messages = this.buildSingleTurnMessages(
      context,
      config,
      finalSystemPrompt,
      userPrompt,
    );

    // §6.1 단계 1.3·1.5 — ConversationThread / Memory 주입 (spec §5·§6.1, LLM 호출 전).
    // 실행 순서가 spec 단계 번호와 역전(1.7 → 1.3/1.5)인 것은 의도적이며 원본 동작 보존:
    // `ai_user` push(1.7)가 먼저 thread 에 들어가도, 주입의 `getThreadExcludingNode` 가
    // self 노드 turn 을 제외하므로 주입 결과는 동일하다 (회귀 없음).
    // memoryStrategy 는 caller scope 에 둔다 — 이후 turn 경계 scheduleMemoryExtraction(2.7,
    // condition-route·tool-loop·final completion)에서도 동일 값을 참조한다.
    const memoryStrategy = this.memoryManager.resolveMemoryStrategy(config);

    // spec §7.1 config echo (CONVENTIONS Principle 7 — raw user input, `{{ }}`
    // 보존). 메모리 주입 전에 조립해 정상 `out` 종결, §4.2 payload-budget error
    // 종결, 메모리 주입 · LLM 호출 실패의 error 종결이 **동일 shape** 를 공유하도록 한다.
    // (03 W1 — private 헬퍼 추출)
    const singleTurnConfigEcho = buildAiAgentConfigEcho(rawConfig, {
      mode: 'single_turn',
      model: model ?? llmConfig.defaultModel,
    });

    // Per-call trace so the frontend LlmInformationTab can inspect each
    // request/response/usage even for single-turn runs (tool loop commonly
    // spans several calls).
    // Canonical shared trace type (C-1 follow-up ③ / dev 1b). The shared type is
    // an all-optional superset; the push sites below always supply every field.
    const llmCalls: LlmCallRecord[] = [];
    const toolCallTraces: ToolCallTrace[] = [];
    // 정상 완료 · 조건 라우팅 종결 · 메모리 주입 실패 · LLM 실패 종결이 같은 누적기 묶음을 쓴다.
    const accumulators: TurnOutputAccumulators = {
      ragAcc,
      turnRagAcc,
      mcpDiagnosticsAcc,
      presentationPayloads,
      presentationCalls,
      presentationSchemaViolations,
      llmCalls,
      toolCallTraces,
    };

    const memInjection = await this.applySingleTurnMemoryInjection({
      context,
      config,
      messages,
      finalSystemPrompt,
      memoryStrategy,
      llmConfig,
      model,
      workspaceId,
      userPrompt,
    });
    // 롤링 요약 `chat` · 요약 모델 설정 해석 실패도 LLM 호출 실패와 같은 error 포트로
    // 끝낸다(REQ-AGENT-024, NERV Task CLE-T-Q38K9F). 주입이 끝나지 않았으므로 `meta.memory` 는 없다.
    if ('memoryError' in memInjection) {
      return AiTurnExecutor.buildSingleTurnErrorOutput({
        failedStep: 'memory injection',
        err: memInjection.memoryError,
        singleTurnConfigEcho,
        model: model || llmConfig.defaultModel,
        toolCallCount: 0,
        accumulators,
        startedAt: preflightStartedAt,
        singleTurnInjection: memInjection.singleTurnInjection,
        memoryMeta: undefined,
      });
    }
    messages = memInjection.messages;
    // 주입된 system prompt 는 `memInjection.messages` 안에 이미 들어 있다 — 아래 경로는
    // `messages` 만 소비하므로 지역 `finalSystemPrompt` 를 갱신하지 않는다.
    const memoryMeta = memInjection.memoryMeta;
    const singleTurnInjection = memInjection.singleTurnInjection;

    // spec §4.2 / §7.3 — pre-flight buildTools + payload 예산 error 포트 라우팅.
    // 전파 계약(single=return / multi=throw)은 클래스 JSDoc 참고 (03 W2).
    // (03 W1 — private 헬퍼 추출)
    const toolsResult = await this.buildSingleTurnToolsOrError({
      config,
      workspaceId,
      context,
      mcpDiagnosticsAcc,
      singleTurnConfigEcho,
      model,
      llmConfig,
      preflightStartedAt,
    });
    if ('errorOutput' in toolsResult) return toolsResult.errorOutput;
    const tools = toolsResult.tools;

    const singleTurnStartedAt = Date.now();
    // LLM 호출(첫 호출 · 도구 반복) 실패와 막힌 빈 답의 error 포트 출력. 호출부가 모두 같은 누적기를 넘긴다.
    const llmErrorOutput = (
      err: unknown,
      toolCallsSoFar: number,
    ): NodeHandlerOutput =>
      AiTurnExecutor.buildSingleTurnErrorOutput({
        failedStep: 'LLM call',
        err,
        singleTurnConfigEcho,
        model: model || llmConfig.defaultModel,
        toolCallCount: toolCallsSoFar,
        accumulators,
        startedAt: singleTurnStartedAt,
        singleTurnInjection,
        memoryMeta,
      });
    const firstRequest = {
      model: model || llmConfig.defaultModel,
      messages: [...messages],
      temperature,
      maxTokens,
      responseFormat,
      jsonSchema,
      tools: tools.length > 0 ? tools : undefined,
    };
    let callStartedAt = Date.now();
    let result: ChatResult;
    try {
      result = await this.llmService.chat(
        llmConfig,
        {
          model: model || llmConfig.defaultModel,
          messages,
          temperature,
          maxTokens,
          responseFormat,
          jsonSchema,
          tools: tools.length > 0 ? tools : undefined,
        },
        // [Spec 7-llm-usage §1.3] LlmCallContext — workflowId/executionId/nodeExecutionId 전달로
        // llm_usage_log 의 해당 컬럼이 NULL 이 되는 attribution 갭 해소 (WARNING#5).
        {
          workflowId: context.workflowId,
          executionId: context.executionId,
          nodeExecutionId: context.nodeExecutionId,
        },
        // §12.16 defense-in-depth — chat 호출당 app-level 타임아웃(무기한 hang 백스톱).
        {
          signal: context.abortSignal,
          timeoutMs: aiAgentLlmCallTimeoutMs(),
          ...APPLY_MODEL_DEFAULTS,
        },
      );
    } catch (err) {
      // 노드 취소는 error 포트로 보내지 않고 AbortError 로 엔진에 넘긴다(노드 취소 규칙 3).
      rethrowIfNodeCancelled(err, context.abortSignal);
      return llmErrorOutput(err, 0);
    }
    llmCalls.push({
      requestPayload: firstRequest,
      responsePayload: result,
      durationMs: Date.now() - callStartedAt,
      startedAt: toIso(callStartedAt),
      finishedAt: toIso(Date.now()),
    });

    let toolCallCount = 0;
    const followUp = new ToolLoopFollowUp(maxToolCalls);
    while (result.toolCalls?.length) {
      const classification = this.conditionEvaluator.classifyToolCalls(
        result.toolCalls,
        conditions,
        this.toolProviders,
      );

      // Case 1: 조건 도구만 골랐거나, 섞인 조건 도구를 더 보류하지 않을 때다. 그 조건으로 바로
      // 보낸다(CLE-NODE-AGENT-EXEC 「단일 턴」 9단계 b · h · i).
      // early return 은 caller 에 유지하고 출력 조립 + 턴 경계 추출(2.7)만 helper 로 분리.
      if (
        classification.matchedCondition &&
        (followUp.routesMixedCondition(result.finishReason) ||
          (classification.providerToolCalls.length === 0 &&
            classification.normalToolCalls.length === 0))
      ) {
        return this.handleSingleTurnConditionRoute({
          result,
          matchedCondition: classification.matchedCondition,
          messages,
          config,
          context,
          memoryStrategy,
          workspaceId,
          model,
          llmConfig,
          toolCallCount,
          accumulators,
          singleTurnStartedAt,
          rawConfig,
        });
      }

      if (followUp.exhausted) break;
      const step = followUp.next(toolCallCount, result.finishReason);
      const historyToolCalls = toolCallsForHistory(result);

      // Case 2/3: provider / normal / mixed-with-condition — execute and continue.
      // 한도를 다 썼거나 답이 불완전하면 실행하지 않고 그 사실만 도구 결과로 남긴다.
      messages.push({
        role: 'assistant',
        content: result.content || '',
        toolCalls: historyToolCalls,
      });
      // Tool-loop assistant push (opt-in via `includeToolTurns`).
      if (this.isToolTurnsEnabled(config)) {
        this.pushAiThreadTurn(
          context,
          this.buildAiNodeRefFromContext(context, config),
          'ai_assistant',
          result.content || '',
          historyToolCalls,
        );
      }

      // Provider tool 호출은 같은 turn 내 Promise.all 로 병렬 실행 + budget
      // 부분 truncate 까지 일괄 처리하는 단일 진입점을 사용 (single-turn /
      // multi-turn resume 두 경로의 정책 일관성 보장). 상세 동작은
      // {@link executeProviderToolBatch} 주석 참조.
      const { executedCount: providerExecuted } =
        await this.executeProviderToolBatch({
          calls: classification.providerToolCalls,
          remainingBudget: step.callLimit - toolCallCount,
          skippedResult: step.skippedResult,
          executionId: context.executionId,
          nodeId: context.nodeId ?? '',
          nodeExecutionId: context.nodeExecutionId,
          workflowId: context.workflowId,
          workspaceId,
          config,
          turnIndex: 1,
          dryRun: isDryRun(context),
          signal: context.abortSignal,
          ragGroup,
          mcpDiagnosticsAcc,
          toolCallTraces,
          messages,
          recordToolResult: this.isToolTurnsEnabled(config)
            ? (toolCallId, content) =>
                this.pushAiToolResultTurn(
                  context,
                  this.buildAiNodeRefFromContext(context, config),
                  toolCallId,
                  content,
                )
            : undefined,
          presentationPayloads,
          presentationCalls,
          presentationSchemaViolations,
          presentationViolationCounters,
        });
      toolCallCount += providerExecuted;

      // condition/normal 비-provider 도구 결과 기록 (deferral / budget / normal +
      // opt-in thread push). spec §6.1 도구 루프. condition 은 toolCallCount 미합산
      // (spec §7.1 조건 도구 제외; multi-turn 과 동일 정책).
      toolCallCount = this.recordSingleTurnNonProviderToolResults({
        conditionToolCalls: classification.conditionToolCalls,
        normalToolCalls: classification.normalToolCalls,
        messages,
        config,
        context,
        toolCallCount,
        callLimit: step.callLimit,
        skippedResult: step.skippedResult,
      });

      const loopRequest = {
        model: model || llmConfig.defaultModel,
        messages: [...messages],
        temperature,
        maxTokens,
        responseFormat,
        jsonSchema,
        tools,
        ...step.nextChoice,
      };
      callStartedAt = Date.now();
      try {
        result = await this.llmService.chat(
          llmConfig,
          {
            model: model || llmConfig.defaultModel,
            messages,
            temperature,
            maxTokens,
            responseFormat,
            jsonSchema,
            tools,
            ...step.nextChoice,
          },
          undefined,
          // §12.16 defense-in-depth — chat 호출당 app-level 타임아웃.
          {
            signal: context.abortSignal,
            timeoutMs: aiAgentLlmCallTimeoutMs(),
            ...APPLY_MODEL_DEFAULTS,
          },
        );
      } catch (err) {
        // 노드 취소는 error 포트로 보내지 않고 AbortError 로 엔진에 넘긴다(노드 취소 규칙 3).
        rethrowIfNodeCancelled(err, context.abortSignal);
        return llmErrorOutput(err, toolCallCount);
      }
      llmCalls.push({
        requestPayload: loopRequest,
        responsePayload: result,
        durationMs: Date.now() - callStartedAt,
        startedAt: toIso(callStartedAt),
        finishedAt: toIso(Date.now()),
      });
    }

    const blockedReplyError = contentFilteredEmptyReplyError(result);
    if (blockedReplyError) {
      rethrowIfNodeCancelled(blockedReplyError, context.abortSignal);
      return llmErrorOutput(blockedReplyError, toolCallCount);
    }

    // Parse JSON response if needed
    let response: unknown = result.content;
    if (responseFormat === 'json' && result.content) {
      try {
        response = JSON.parse(result.content);
      } catch {
        response = result.content;
      }
    }

    // CONVENTIONS §8 — LLM-category nodes surface their domain result under
    // `output.result.*`. Single-turn AI Agent returns a final text/JSON
    // response plus per-turn debug trace; tokens and tool-call counts move
    // to `meta.*` (Principle 2).
    const singleTurnDurationMs = Date.now() - singleTurnStartedAt;
    // ConversationThread push (spec §2.2 — single-turn final ai_assistant,
    // 1회). Stringify JSON-mode responses so the thread always carries a
    // displayable text payload. render_* display-only payloads (spec §7.10)
    // attach to this turn's top-level `presentations[]` field.
    {
      const finalText =
        typeof response === 'string'
          ? response
          : response === undefined || response === null
            ? ''
            : JSON.stringify(response);
      this.pushAiThreadTurn(
        context,
        this.buildAiNodeRefFromContext(context, config),
        'ai_assistant',
        finalText,
        undefined,
        presentationPayloads.length > 0 ? presentationPayloads : undefined,
      );
    }
    // 턴 경계 비동기 추출 enqueue (spec §6.1 단계 2.7 — single-turn 최종 응답
    // 후). persistent 전략에서만 발화하며 enqueue 만 await (hot path 비차단).
    await this.memoryManager.scheduleMemoryExtraction({
      strategy: memoryStrategy,
      target: context,
      selfNodeId: context.nodeId ?? '',
      config,
      workspaceId,
      executionId: context.executionId,
      dryRun: isDryRun(context),
    });
    return {
      // spec §7.1 — payload-budget error 종결과 공유하는 config echo (위에서
      // buildTools 전에 조립).
      config: singleTurnConfigEcho,
      output: {
        result: {
          response,
          endReason: 'out' as const,
          turnCount: 1,
          // spec §7.10 — ConversationTurn 의 top-level `presentations[]` 가
          // 단일 진실이나, 실행 내역 (execution history) 페이지가 NodeExecution.
          // outputData 만 fetch 하므로 영속화된 thread snapshot 이 없다. 그래서
          // output.result.presentations[] 로 동일 payload 를 echo — frontend
          // parseHistoryMessages 가 마지막 assistant ConversationItem 에 부여해
          // chat preview 와 동일하게 inline 렌더한다.
          ...(presentationPayloads.length > 0
            ? { presentations: presentationPayloads }
            : {}),
        },
      },
      // 토큰은 도구 반복을 포함해 성공한 `chat` 호출 전부의 합이다(`buildSingleTurnMeta`).
      meta: AiTurnExecutor.buildSingleTurnMeta({
        durationMs: singleTurnDurationMs,
        model: result.model,
        toolCallCount,
        accumulators,
        singleTurnInjection,
        memoryMeta,
      }),
      port: 'out',
      status: 'ended',
    };
  }

  async executeMultiTurn(
    _input: unknown,
    config: Record<string, unknown>,
    context: ExecutionContext,
  ): Promise<NodeHandlerOutput> {
    const startedAt = Date.now();
    const llmConfigId = config.llmConfigId as string | undefined;
    const model = config.model as string | undefined;
    const systemPrompt = (config.systemPrompt as string) || '';
    const temperature = config.temperature as number | undefined;
    const maxTokens = config.maxTokens as number | undefined;
    const knowledgeBases = (config.knowledgeBases as string[]) || [];
    // ragTopK 는 optional — 미지정 시 undefined 를 그대로 보존해 multi-turn resume
    // 의 turnConfig 에도 undefined 가 흘러가게 한다 (KbToolProvider 가 동적 컷 ceiling
    // 을 적용하도록; ||5 로 굳히면 resume 가 5로 고정돼 동적 컷이 무력화됨). §3.4.
    const ragTopK = config.ragTopK as number | undefined;
    const ragThreshold = (config.ragThreshold as number) || 0.7;
    const maxToolCalls = maxToolCallsOf(config);
    const maxTurns = agentMaxTurnsOf(config);
    const conditions = (config.conditions as ConditionDef[]) || [];

    // CONVENTIONS Principle 7 — config echoes raw user input on the
    // initial waiting tick (multi-turn resume snapshots `state.rawConfig`
    // separately, see Phase 1).
    const rawConfig = context.rawConfig ?? config;

    const workspaceId = (context.variables?.__workspaceId as string) || '';
    const resolved = await this.resolveNodeLlmConfig({
      mode: 'multi_turn',
      config,
      context,
      workspaceId,
      startedAt,
    });
    if ('errorOutput' in resolved) return resolved.errorOutput;
    const { llmConfig } = resolved;

    // 이어받기를 켠 노드는 앞 노드가 넘긴 고객 메시지로 첫 턴을 돌린다(CLE-NODE-AGENT-CARRY 「첫 진입」). 여기서는
    // 입력만 싣고 턴은 엔진이 재개 턴 경로로 돌린다. 켜지 않은 노드의 상태에는 이어받기 필드를 두지 않는다.
    const carriesOver = config.carryOverMessage === true;
    const carryOver = carriesOver ? carryOverOf(context) : null;
    const firstTurnInput = firstTurnInputOf(carryOver);

    // multi_turn 의 첫 메시지는 사용자가 채팅 UI 에서 입력하거나 앞 노드에서 이어받는다 — config
    // 의 userPrompt 는 single_turn 전용이며, mode 전환 시 leak 된 값일 수
    // 있어 무시한다 (frontend clearFields 는 이후 mode 변경에만 동작하므로
    // 여기서 server-side safety net 을 제공).
    const ragAcc = new RagAccumulator(knowledgeBases.length);

    // System Context Prefix — spec §11.4 ordering [1]. multi-turn 의 executeMultiTurn
    // 은 첫 진입 시점에만 호출되며, 결과 messages 배열이 `_resumeState.messages` 의
    // 일부로 영속된다 (system role 메시지 포함). 후속 turn (processMultiTurnMessage)
    // 은 systemPrompt 를 새로 빌드하지 않고 영속된 messages 를 그대로 재사용하므로,
    // prefix 는 자연히 turn 간 frozen.
    const systemContextPrefix = buildSystemContextPrefixFromContext({
      context,
      config,
      now: new Date(),
    });
    let finalSystemPrompt = systemContextPrefix + systemPrompt;
    if (knowledgeBases.length > 0) {
      finalSystemPrompt += KB_TOOL_GUIDANCE;
    }
    if (conditions.length > 0) {
      finalSystemPrompt +=
        this.conditionEvaluator.buildConditionSystemPromptSuffix(conditions);
    }
    if (
      Array.isArray(config.presentationTools) &&
      config.presentationTools.length > 0
    ) {
      finalSystemPrompt += PRESENTATION_TOOLS_GUIDANCE;
    }

    let messages: ChatMessage[] = [];
    if (finalSystemPrompt) {
      messages.push({ role: 'system', content: finalSystemPrompt });
    }

    // ConversationThread inject (spec §5) — multi-turn injects once during
    // executeMultiTurn so the resulting `messages` carry the prepended
    // turns into `_resumeState.messages` for every subsequent chat. Each
    // future `processMultiTurnMessage` then just appends the new user/
    // assistant pair without re-injecting.
    //
    // memoryStrategy != manual 이면 여기서 thread 를 baking 하지 않는다 — 자동
    // 전략은 매 turn (processMultiTurnMessage) 안정 프리픽스 + 회수를 LLM 호출
    // 전 동기로 재적용하기 때문 (spec §6.2 d.5). 첫 turn 은 LLM 호출도 없고
    // 사용자 쿼리도 없어 회수 대상이 없으므로 noop 으로 둔다.
    const multiTurnStrategy = this.memoryManager.resolveMemoryStrategy(config);
    const multiTurnInjection =
      multiTurnStrategy === 'manual'
        ? this.injectThreadContext({
            target: context,
            selfNodeId: context.nodeId ?? '',
            config,
            messages,
            finalSystemPrompt,
            excludeSeqs: carryOver
              ? carriedTurnSeqs(context, carryOver)
              : undefined,
          })
        : {
            messages,
            finalSystemPrompt,
            injection: {
              appliedScope: 'none' as const,
              appliedMode: 'messages' as const,
              injectedTurns: 0,
              droppedTurns: 0,
              totalInjectedChars: 0,
            },
          };
    messages = multiTurnInjection.messages;
    // 위 single-turn 경로와 동일 — 주입된 system prompt 는 `multiTurnInjection.messages` 가
    // 이미 담고 있고 아래는 `messages` 만 소비한다.

    const resolvedModel = model || llmConfig.defaultModel;
    const multiTurnStateBase = {
      llmConfigId,
      model: resolvedModel,
      temperature,
      maxTokens,
      knowledgeBases,
      ragTopK,
      ragThreshold,
      maxToolCalls,
      maxTurns,
      // Persist mcpServers across multi-turn resumes so each post-resume turn
      // re-materializes MCP sessions deterministically from the saved config.
      // 서버 목록과 함께 첫 턴의 표현식 여부 배열(`mcpServerFromExpression`)을 저장한다. 재개 · 재시도 턴은 이 배열을
      // 쓰고 원본과 다시 맞추지 않는다(CLE-EXEC-STATE 「보존 예외 `_resumeCheckpoint`」).
      ...markMcpServerRefOrigins(
        context.rawConfig?.mcpServers,
        config.mcpServers,
      ),
      conditions,
      // Persist presentationTools so each resume turn rebuilds the same
      // `render_*` ToolDefs (spec §4.1 — RenderToolProvider reads
      // ctx.config.presentationTools).
      presentationTools: (config.presentationTools as unknown[]) || [],
      // 매 턴 같은 전략 · 예산 · 회수 설정을 다시 적용한다(spec §6.2 d.5). 다음 턴에는 엔진이 같은 함수로 다시 만든다.
      ...agentMemorySettingsOf(config),
      workspaceId,
      executionId: context.executionId,
      nodeId: context.nodeId,
      nodeExecutionId: context.nodeExecutionId,
      workflowId: context.workflowId,
      // dry-run 재실행 여부. resume 턴 provider-tool 실행이 ctx.dryRun 으로 쓴다.
      // context-binding 값이라 checkpoint 에 영속하지 않고 engine 이 재유도한다.
      dryRun: isDryRun(context),
      // ConversationThread mutation 단일 진입점이 service.append* 인데,
      // multi-turn 후속 turn 은 ExecutionContext 가 직접 주입되지 않으므로
      // 첫 turn 시점의 thread reference 를 state 에 보관해 다음 turn 에서도
      // 같은 thread 객체를 mutate 하도록 한다 (in-memory ExecutionContext
      // 정책에 의존 — spec/conventions/conversation-thread.md §2.2 / §4).
      conversationThreadRef: context.conversationThread,
    };

    const waitingResult: ResumableNodeHandlerOutput = {
      config: buildAiAgentConfigEcho(rawConfig, {
        mode: 'multi_turn',
        model: model ?? llmConfig.defaultModel,
      }),
      // CONVENTIONS §4.3 — waiting `output.result.*` carries the live
      // conversation snapshot. D6 (2026-05-17) — `messages` / `message` /
      // `turnCount` 가 종결 시점 (`output.result.*`) 과 단일 경로로 통일되어
      // 다운스트림 expression `$node["X"].output.result.*` 가 waiting/ended
      // 양쪽에서 동일하게 동작. `maxTurns` 는 static config 값이라 output 에
      // echo 하지 않는다 (Principle 1.1 — UI 진행률 분모는 config.maxTurns).
      output: {
        result: {
          messages,
          message: '',
          turnCount: 0,
        },
      },
      meta: {
        interactionType: 'ai_conversation',
        // Echo the multi-turn first-turn injection so the run-results UI can
        // show what the agent saw at the conversation's start. Subsequent
        // turns do not re-inject (spec §5: prepended turns are carried in
        // `_resumeState.messages`).
        ...(multiTurnInjection.injection.appliedScope !== 'none'
          ? { contextInjection: multiTurnInjection.injection }
          : {}),
      },
      status: 'waiting_for_input',
      _resumeState: {
        ...multiTurnStateBase,
        messages,
        turnCount: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        totalThinkingTokens: 0,
        toolCalls: 0,
        ragSources: ragAcc.getSources().slice(-MAX_RESUME_RAG_SOURCES),
        ragLastDiagnostics: ragAcc.getDiagnostics(),
        // 이번에 이어받으면 엔진이 첫 턴을 돌릴 때 새 값으로 바꾼다.
        ...(carriesOver
          ? carriedMessageField(carriedMessageBefore(context))
          : {}),
        ...(firstTurnInput ? { [FIRST_TURN_INPUT_FIELD]: firstTurnInput } : {}),
      },
    };
    return waitingResult;
  }

  /**
   * spec §6.2 도구 루프 — provider 도구(executeProviderToolBatch)가 아닌 condition
   * deferral / normal 도구 호출의 tool_result 를 messages 에 기록하고 (opt-in 시)
   * thread 에 push 한다. `processMultiTurnMessage` 에서 추출. messages 를
   * in-place 변이하고 갱신된 toolCallCount 를 반환한다.
   * - condition: deferral content (최종 판단 유도). toolCallCount 미합산
   *   (spec §7.1 `meta.toolCalls` 는 조건 도구 제외).
   * - normal: `callLimit` 을 넘으면 `skippedResult` (count 미증가), 아니면 normal
   *   content + toolCallCount++.
   *
   * single-turn {@link recordSingleTurnNonProviderToolResults} 와 **동일 정책** —
   * condition 도구는 meta.toolCalls·maxToolCalls budget 어디에도 합산하지 않는다
   * (spec §7.1 / §6.1.f-g; W7 SPEC-DRIFT 해소로 single/multi 통일).
   */
  private recordMultiTurnNonProviderToolResults(args: {
    conditionToolCalls: ToolCall[];
    normalToolCalls: ToolCall[];
    messages: ChatMessage[];
    state: Record<string, unknown>;
    toolCallCount: number;
    /** 이 턴의 도구 호출 수가 이 값에 닿으면 나머지 호출은 실행하지 않는다 */
    callLimit: number;
    /** 실행하지 않은 호출에 돌려줄 도구 결과 */
    skippedResult: string;
  }): number {
    const {
      conditionToolCalls,
      normalToolCalls,
      messages,
      state,
      callLimit,
      skippedResult,
    } = args;
    let toolCallCount = args.toolCallCount;
    for (const tc of conditionToolCalls) {
      // Condition tool: send deferral message (does not count toward
      // toolCallCount). spec §7.1 `meta.toolCalls` 는 조건 도구 제외 —
      // single-turn recordSingleTurnNonProviderToolResults 와 동일 (W7 SPEC-DRIFT
      // 해소: 이전 multi-turn 은 합산했으나 spec/single-turn 에 맞춰 미합산으로 통일).
      const condDeferralContent = JSON.stringify({
        result: CONDITION_DEFERRAL_RESULT_MSG,
      });
      messages.push({
        role: 'tool',
        content: condDeferralContent,
        toolCallId: tc.id,
      });
      if (
        this.isToolTurnsEnabled(
          state.rawConfig as Record<string, unknown> | undefined,
        )
      ) {
        this.pushAiToolResultTurn(
          this.threadHolderFromState(state),
          this.buildAiNodeRefFromState(state),
          tc.id,
          condDeferralContent,
        );
      }
    }

    for (const tc of normalToolCalls) {
      if (toolCallCount >= callLimit) {
        messages.push({
          role: 'tool',
          content: skippedResult,
          toolCallId: tc.id,
        });
        if (
          this.isToolTurnsEnabled(
            state.rawConfig as Record<string, unknown> | undefined,
          )
        ) {
          this.pushAiToolResultTurn(
            this.threadHolderFromState(state),
            this.buildAiNodeRefFromState(state),
            tc.id,
            skippedResult,
          );
        }
        continue;
      }
      toolCallCount++;
      const normalContent = JSON.stringify({
        result: `Tool ${tc.name} executed`,
        arguments: tc.arguments,
      });
      messages.push({
        role: 'tool',
        content: normalContent,
        toolCallId: tc.id,
      });
      if (
        this.isToolTurnsEnabled(
          state.rawConfig as Record<string, unknown> | undefined,
        )
      ) {
        this.pushAiToolResultTurn(
          this.threadHolderFromState(state),
          this.buildAiNodeRefFromState(state),
          tc.id,
          normalContent,
        );
      }
    }
    return toolCallCount;
  }

  /**
   * 멀티턴 도구 루프에서 LLM 이 고른 조건으로 대화를 끝내고 그 분기 출력을 조립한다. 부르는
   * 조건은 {@link handleSingleTurnConditionRoute} 와 같다(`CLE-NODE-AGENT-EXEC` 「단일 턴」
   * 9단계). 대화 전체의 토큰 합계 · 턴별 기록 · 표시물에 이 턴을 더하고 답변을 대화 기록에 남긴 뒤
   * {@link buildConditionOutput} 의 결과를 돌려준다.
   */
  private handleMultiTurnConditionRoute(args: {
    result: Awaited<ReturnType<LlmService['chat']>>;
    matchedCondition: Parameters<AiTurnExecutor['buildConditionOutput']>[0];
    messages: ChatMessage[];
    state: Record<string, unknown>;
    turnCount: number;
    model: string;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalThinkingTokens: number;
    toolCallCount: number;
    accumulators: TurnOutputAccumulators;
    turnStartedAt: number;
    memoryMeta: MultiTurnMemoryMeta | undefined;
  }): ReturnType<AiTurnExecutor['buildConditionOutput']> {
    const {
      result,
      matchedCondition,
      messages,
      state,
      turnCount,
      model,
      totalInputTokens,
      totalOutputTokens,
      totalThinkingTokens,
      toolCallCount,
      accumulators,
      turnStartedAt,
      memoryMeta,
    } = args;
    // M-7 — in-memory `_resumeState` 로 좁혀 enrich 된 필드(turnDebugHistory·
    // allPresentations) 의 domain 캐스트 제거 (state 는 재할당되지 않음).
    const resumeState = this.narrowResumeState(state);
    const {
      ragAcc,
      mcpDiagnosticsAcc,
      presentationPayloads,
      presentationCalls,
      presentationSchemaViolations,
      llmCalls,
    } = accumulators;
    const reason = this.conditionEvaluator.extractConditionReason(
      // caller 의 while 가드가 toolCalls?.length 를 보장하므로 `?? []` 는 실제
      // 분기되지 않음 (루프 narrowing 이 메서드 추출로 사라진 데 따른 타입 보정).
      result.toolCalls ?? [],
      matchedCondition.id,
    );
    messages.push({ role: 'assistant', content: result.content || '' });
    // ConversationThread push (spec §2.2 — multi-turn ai_assistant on condition
    // route). render_* display-only payloads accumulated from earlier batch
    // iterations attach here (spec §7.10).
    this.pushAiThreadTurn(
      this.threadHolderFromState(state),
      this.buildAiNodeRefFromState(state),
      'ai_assistant',
      result.content || '',
      undefined,
      presentationPayloads.length > 0 ? presentationPayloads : undefined,
    );

    const turnUsage = sumLlmCallUsage(llmCalls);
    const finalInputTokens = totalInputTokens + turnUsage.inputTokens;
    const finalOutputTokens = totalOutputTokens + turnUsage.outputTokens;
    const finalThinkingTokens = totalThinkingTokens + turnUsage.thinkingTokens;

    // condition-route turn duration 단일 캡처 — trace
    // durationMs 와 turnDebug 가 동일 시각을 참조하도록.
    const condRouteDurationMs = Date.now() - turnStartedAt;
    const condTurnDebugHistory = appendTurnDebug(
      resumeState.turnDebugHistory ?? [],
      agentTurnDebugEntryOf(turnCount, condRouteDurationMs, accumulators),
    );

    return this.buildConditionOutput(
      matchedCondition,
      reason,
      messages,
      turnCount,
      {
        model,
        totalInputTokens: finalInputTokens,
        totalOutputTokens: finalOutputTokens,
        totalThinkingTokens: finalThinkingTokens,
        toolCalls: toolCallCount,
        ragSources: ragAcc.getSources(),
        ragDiagnostics: ragAcc.getDiagnostics(),
        mcpDiagnostics: mcpDiagnosticsAcc,
        presentationCalls:
          presentationCalls.length > 0 ? presentationCalls : undefined,
        presentationSchemaViolations:
          presentationSchemaViolations.length > 0
            ? presentationSchemaViolations
            : undefined,
        allPresentations: appendPresentations(
          resumeState.allPresentations,
          presentationPayloads,
        ),
        ...(memoryMeta ? { memory: memoryMeta } : {}),
        carriedMessage: readCarriedMessage(state.carriedMessage),
      },
      { llmCalls, totalDurationMs: condRouteDurationMs },
      condTurnDebugHistory,
      echoSourceOf(state),
    );
  }

  /**
   * spec §6.2 step d.5 (auto-memory 재주입) + d.6 (누적 messages 물리 압축) —
   * `processMultiTurnMessage` 에서 추출. `multiTurnMemoryStrategy !==
   * 'manual'` 일 때만 caller 가 호출한다 (manual 은 무변경, 회귀 0).
   *
   * summary_buffer/persistent 는 LLM 호출 **전** 동기로 회수 (persistent) +
   * 롤링 요약 (임계치 도달 시) 을 system 메시지 안정 프리픽스에 재적용하고,
   * 요약이 오래된 turn 을 새로 커버했으면 (d.6) 누적 `messages` 를 물리 압축한다.
   * `messages` 를 in-place 변이하고 갱신된 memoryMeta 를 반환한다.
   *
   * SoT: spec/4-nodes/3-ai/1-ai-agent.md §6.2 step d.5 / d.6.
   */
  private async applyMultiTurnTurnMemory(args: {
    // caller 가드(`!== 'manual'`)로 narrowing 된 전략만 전달된다 — injectMemoryContext
    // 의 strategy 파라미터(non-manual)와 정합.
    multiTurnMemoryStrategy: Exclude<MemoryStrategy, 'manual'>;
    state: Record<string, unknown>;
    messages: ChatMessage[];
    llmConfig: Awaited<ReturnType<LlmService['resolveConfig']>>;
    model: string;
    userMessage: string;
    workspaceId: string;
    executionId: string | undefined;
    /** resume 턴의 취소 신호(`options.signal`). 롤링 요약 chat 에 넘긴다(CLE-T-0R5SYN). */
    signal: AbortSignal | undefined;
  }): Promise<MultiTurnMemoryMeta> {
    const {
      multiTurnMemoryStrategy,
      state,
      messages,
      llmConfig,
      model,
      userMessage,
      workspaceId,
      executionId,
      signal,
    } = args;
    // [B4] attribution·nodeId 는 ResumeState 로 좁혀 타입 접근 (raw cast 제거 — 필드명
    // 오탈자 컴파일 타임 차단, B1 소비측 타입 주석의 소스측 대칭).
    const resumeState = this.narrowResumeState(state);
    const mem = await this.memoryManager.injectMemoryContext({
      strategy: multiTurnMemoryStrategy,
      target: this.threadHolderFromState(state),
      selfNodeId: resumeState.nodeId ?? '',
      config: state,
      messages,
      // system 메시지 안정 프리픽스의 base 는 첫 turn 의 system 본문 (이미
      // messages[0] 에 있음). 직전 turn 의 프리픽스 누적을 막기 위해 base 에서
      // 이전 메모리 블록을 제거한 본문을 쓴다 (재요약 금지 불변식 — 안정
      // 프리픽스는 임계치 도달 시에만 갱신, 회수 블록은 매 turn 갱신).
      finalSystemPrompt: stripMemoryBlocks(
        (messages.find((m) => m.role === 'system')?.content as string) ?? '',
      ),
      llmConfig,
      model,
      // 요약 전용 모델 (resume state 의 평가값; 미설정이면 model 로 폴백).
      summaryModelConfigId: state.summaryModelConfigId as string | undefined,
      workspaceId,
      executionId: executionId ?? '',
      // [Spec 7-llm-usage §1.3] 요약 압축 attribution — multi-turn resume 은 재구성
      // state 경유(엔진 buildRetryReentryState 주입분). context 미운반 경로라 state.*.
      llmContext: {
        workflowId: resumeState.workflowId,
        executionId: executionId ?? undefined,
        nodeExecutionId: resumeState.nodeExecutionId,
      },
      signal,
      queryText: userMessage,
      tailMode: 'system-only',
      carriedMessage: readCarriedMessage(state.carriedMessage),
    });
    // injectMemoryContext 가 반환한 messages 는 system 메시지만 갱신된 사본.
    messages.length = 0;
    messages.push(...mem.messages);
    let memoryMeta: MultiTurnMemoryMeta = mem.memory;

    // ── 멀티턴 누적 messages 물리 압축 (spec §6.2 d.6 — followup-v2) ──
    // 요약이 이번 turn 에 오래된 turn 을 새로 커버했을 때만(summarized=true),
    // 다음 turn 으로 영속되는 누적 messages 에서 요약이 커버한 오래된 exchange 를
    // 물리 제거한다. user 경계에서만 잘라 tool_use↔tool_result 페어링을 절대 보존.
    if (mem.memory.summarized && mem.keepUserExchanges > 0) {
      const before = messages.length;
      const compacted = compactMessagesToTail(messages, mem.keepUserExchanges);
      if (compacted.length < before) {
        messages.length = 0;
        messages.push(...compacted);
        memoryMeta = {
          ...mem.memory,
          compactedMessages: before - compacted.length,
        };
      }
    } else if (mem.memory.summarized) {
      // 요약은 발생했으나 keepUserExchanges=0 → 물리 압축 skip (fallback 진단).
      // thread service 미주입(또는 getThread 미가용) 으로 보존할 user 경계를
      // 도출하지 못한 경우 — 누적 messages 는 무변경으로 둔다 (회귀 안전).
      AiTurnExecutor.logger.debug(
        'memory compaction skipped: keepUserExchanges=0 (missing thread service or no retained user exchange)',
      );
    }
    return memoryMeta;
  }

  /**
   * spec §6.2 step 2.c / step 2.c.bypass — multi-turn 사용자 메시지 entry 처리.
   * `processMultiTurnMessage` 에서 추출. render_form blocking resume 의
   * 세 경로를 분기한다:
   * - `source: 'form_submitted'` + pendingFormToolCall set → form 제출 처리
   *   (JSON parse → tool_result splice → presentation_user thread push).
   * - `source: 'ai_message'` + pendingFormToolCall set → **form bypass** —
   *   사용자가 form 활성 중 일반 텍스트를 보냄. cancelled tool_result
   *   ({type:'cancelled', reason:'user_sent_message_instead'}) 로 채워 LLM 의
   *   tool_use ↔ tool_result 매칭 요건을 충족 + pendingFormToolCall 클리어 +
   *   정상 ai_user turn 진행.
   * - pendingFormToolCall 없음 → fallback (JSON 형태 userMessage 라면 warn log)
   *   + 정상 ai_user turn.
   *
   * 순서 불변식: ai_user thread push 는 본 메서드 안에서 수행되며 caller 의 LLM
   * 호출보다 **앞서** 일어난다 (spec §6.2.c, conversation-thread §1.4).
   * 이어받은 메시지로 도는 첫 턴에는 앞 노드가 이미 쌓은 항목이 있어 push 하지 않는다.
   * `messages`(배열) 와 `state`(pendingFormToolCall delete) 를 in-place 변이한다. 둘 다 이 턴에서 만든
   * 얕은 복사본이고 엔진이 넘긴 상태 객체는 그대로다.
   *
   * SoT: spec/4-nodes/3-ai/1-ai-agent.md §6.2 step 2.c / step 2.c.bypass.
   */
  private handleMultiTurnUserMessageEntry(
    userMessage: string,
    state: Record<string, unknown>,
    messages: ChatMessage[],
    options: ResumableMessageOptions | undefined,
  ): void {
    const messageSource: ResumableMessageSource =
      options?.source ?? 'ai_message';
    const pendingFormToolCall = state.pendingFormToolCall as
      { toolCallId: string; formConfig: Record<string, unknown> } | undefined;
    if (pendingFormToolCall && messageSource === 'form_submitted') {
      let formData: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(userMessage) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object') formData = parsed;
      } catch {
        // userMessage was plain text — keep it as a single `__raw__` field
        // so the LLM still receives the input rather than an empty object.
        formData = { __raw__: userMessage };
      }
      const stubIndex = messages.findIndex(
        (m) =>
          m.role === 'tool' && m.toolCallId === pendingFormToolCall.toolCallId,
      );
      // spec §12.7 — formData 크기 cap. cap 초과 시 string 필드 균등 truncate
      // + formDataTruncation 메타 부착. 비-string 필드 (number/boolean/array/
      // object) 는 보존.
      const { capped: cappedFormData, formDataTruncation } = capFormDataBytes(
        formData,
        FORM_SUBMITTED_MAX_BYTES,
      );
      const newToolResult: ChatMessage = {
        role: 'tool',
        toolCallId: pendingFormToolCall.toolCallId,
        // spec/4-nodes/3-ai/1-ai-agent.md §12.6 — 가드 필드 `ok:true` +
        // `message` 보강. 기존 `{type, data}` SoT 는 유지하여 4-layer SSOT 의
        // 다른 layer (NodeOutput interaction.type / internal bus sentinel /
        // WS wire) 영향 0. system prompt 의 재호출 금지 가드 패턴 (`ok:true`)
        // 과 매칭되도록 신호 복원 + `message` 로 명시적 후속 행동 유도.
        content: JSON.stringify({
          ok: true,
          type: 'form_submitted',
          data: cappedFormData,
          message: FORM_SUBMITTED_GUIDANCE_MESSAGE,
          ...(formDataTruncation ? { formDataTruncation } : {}),
        }),
      };
      if (stubIndex >= 0) {
        messages[stubIndex] = newToolResult;
      } else {
        messages.push(newToolResult);
      }
      // ConversationThread push — presentation_user with ai_render sentinel.
      const formHolder = this.threadHolderFromState(state);
      if (this.conversationThreadService && formHolder) {
        this.conversationThreadService.appendPresentationInteraction(
          formHolder,
          {
            node: this.buildAiNodeRefFromState(state),
            interaction: {
              type: 'form_submitted',
              data: { ...formData, via: 'ai_render' },
              receivedAt: new Date().toISOString(),
            },
          },
        );
      }
      // Clear pendingFormToolCall so subsequent turns return to normal chat
      // flow unless the LLM re-emits render_form.
      delete state.pendingFormToolCall;
    } else if (pendingFormToolCall && messageSource === 'ai_message') {
      // spec/4-nodes/3-ai/1-ai-agent.md §6.2 step 2.c.bypass — 사용자가 form
      // 활성 중 일반 채팅을 보낸 경우. render_form tool_use 의 tool_result 를
      // cancelled 신호로 채워 Anthropic/OpenAI 의 tool_use ↔ tool_result 매칭
      // 요건을 충족시키고, 본 user 메시지는 정상 ai_user turn 으로 진행.
      // LLM 은 form 호출이 취소됐다는 신호를 받고 다음 reasoning 에서
      // form 재호출 / 텍스트 응답 / 다른 도구 호출을 자율 결정.
      const stubIndex = messages.findIndex(
        (m) =>
          m.role === 'tool' && m.toolCallId === pendingFormToolCall.toolCallId,
      );
      const cancelledToolResult: ChatMessage = {
        role: 'tool',
        toolCallId: pendingFormToolCall.toolCallId,
        content: JSON.stringify({
          type: 'cancelled',
          reason: 'user_sent_message_instead',
        }),
      };
      if (stubIndex >= 0) {
        messages[stubIndex] = cancelledToolResult;
      } else {
        messages.push(cancelledToolResult);
      }
      delete state.pendingFormToolCall;
      // Add user message (normal chat path) — same as the no-pending branch.
      messages.push({ role: 'user', content: userMessage });
      this.pushUserThreadTurn(userMessage, state);
    } else {
      // pendingFormToolCall 없음. source 와 무관하게 정상 ai_user turn 진행.
      // form_submitted source 인데 pendingFormToolCall 가 누락된 케이스 (race /
      // 사용자가 render_form 없는 turn 에 직접 execution.submit_form 전송 등)
      // 는 spec/4-nodes/6-presentation/0-common.md §10.9 §Rationale 마지막
      // 단락의 fallback — warn log + plain ai_user.
      if (
        messageSource === 'form_submitted' &&
        ((userMessage ?? '').startsWith('{') ||
          (userMessage ?? '').startsWith('['))
      ) {
        AiTurnExecutor.logger.warn(
          `processMultiTurnMessage — pendingFormToolCall 없음, JSON 형태 userMessage 를 plain ai_user 메시지로 fallback. spec §10.9 §Rationale (pendingFormToolCall 누락 fallback).`,
        );
      }
      messages.push({ role: 'user', content: userMessage });
      this.pushUserThreadTurn(userMessage, state);
    }
  }

  /** 고객 메시지를 대화 스레드에 쌓는다. 이어받은 메시지는 앞 노드가 이미 쌓았으므로 다시 쌓지 않는다. */
  private pushUserThreadTurn(
    userMessage: string,
    state: Record<string, unknown>,
  ): void {
    if (isCarriedOverTurn(state)) return;
    this.pushAiThreadTurn(
      this.threadHolderFromState(state),
      this.buildAiNodeRefFromState(state),
      'ai_user',
      userMessage,
    );
  }

  async processMultiTurnMessage(
    userMessage: string,
    engineState: Record<string, unknown>,
    options?: ResumableMessageOptions,
  ): Promise<unknown> {
    // 엔진이 넘긴 상태 객체는 바꾸지 않는다. 턴이 실패하면 엔진이 그 객체로 `_retryState` 를 만든다. 폼 제출을
    // 처리하며 지우는 `pendingFormToolCall` 이 그 객체에서도 지워지면 다시 시도한 턴이 폼 제출로 처리되지 않는다.
    const state = { ...engineState };
    const messages = [...(state.messages as ChatMessage[])];
    const turnCount = (state.turnCount as number) + 1;
    const maxTurns = state.maxTurns as number;
    const maxToolCalls = state.maxToolCalls as number;
    const knowledgeBases = (state.knowledgeBases as string[]) || [];
    const workspaceId = (state.workspaceId as string) || '';
    const conditions = (state.conditions as ConditionDef[]) || [];
    let totalInputTokens = state.totalInputTokens as number;
    let totalOutputTokens = state.totalOutputTokens as number;
    let totalThinkingTokens = (state.totalThinkingTokens as number) ?? 0;
    let toolCallCount = state.toolCalls as number;

    // M-7 — in-memory `_resumeState` 로 좁혀 enrich 된 필드(ragSources·
    // turnDebugHistory·allPresentations) 의 array 단언 제거 (state 는 재할당되지
    // 않음). 상단 number 필드 읽기는 "존재 전제"(as number) 라 그대로 둔다.
    const resumeState = this.narrowResumeState(state);

    // ragSources 는 turn 누적 — 새 turn 의 KB tool 호출 결과를 push 한다.
    const ragAcc = RagAccumulator.fromState(
      knowledgeBases.length,
      resumeState.ragSources ?? [],
    );
    // 이번 턴에서만 호출된 KB delta — meta.turnDebug[].ragSources 로 노출되어
    // run-results UI 가 "어느 응답이 어느 청크를 사용했는지" 를 매핑한다.
    const turnRagAcc = new RagAccumulator(knowledgeBases.length);
    const ragGroup = new RagAccumulatorGroup(ragAcc, turnRagAcc);
    // MCP 진단 — multi-turn 은 매 turn 마다 buildTools 재호출이므로 본
    // accumulator 도 turn 단위. 직전 turn 의 summary 는 resumeState 에 보존
    // 하지 않고 매 turn 새로 결정 — buildTools 가 결정론적이므로 안전.
    const mcpDiagnosticsAcc = createMcpDiagnosticsAccumulator();
    // Render tool (`render_*`) accumulators — turn-scoped. ai_assistant turn
    // push 시 본 buffer 가 부착된다 (spec §7.10).
    const presentationPayloads: PresentationPayload[] = [];
    const presentationCalls: PresentationCallTrace[] = [];
    const presentationSchemaViolations: PresentationSchemaViolation[] = [];
    // Per-toolName retry counter for spec §4.1 schema-violation gate, within
    // this LLM turn's tool-call loop.
    const presentationViolationCounters = new Map<string, number>();

    // spec §6.2 step 2.c / 2.c.bypass — render_form blocking resume 및 사용자
    // 메시지 entry 처리 (form 제출 / form bypass / fallback). messages·state 변이.
    this.handleMultiTurnUserMessageEntry(userMessage, state, messages, options);

    // Capture render_form blocking signal across the tool loop. Set when a
    // batch processes a `render_form` tool_use; checked after each batch to
    // break the loop and enter waiting_for_input (spec §6.1.d.ii / §6.2).
    let pendingFormBlock:
      { toolCallId: string; formConfig: Record<string, unknown> } | undefined;

    const llmConfigId = state.llmConfigId as string | undefined;
    const llmConfig = await this.llmService.resolveConfig(
      llmConfigId,
      workspaceId,
    );
    const model = state.model as string;
    const temperature = state.temperature as number | undefined;
    const maxTokens = state.maxTokens as number | undefined;
    // multi-turn resume 시 buildTools 에 전달할 config 은 turn-1 에서 수집한 state 를 사용.
    // 도구 연결(`toolNodeIds` / `toolOverrides`)은 스키마 제거 — 재작성 시 신규 필드로 복원.
    const turnConfig: Record<string, unknown> = {
      mode: 'multi_turn',
      knowledgeBases,
      ragTopK: state.ragTopK,
      ragThreshold: state.ragThreshold,
      mcpServers: state.mcpServers,
      conditions,
      // Presentation tools (`render_*`) — spec §4.1. multi-turn state snapshot
      // preserves the original rawConfig array so resume turns can still build
      // the same render_* ToolDefs (RenderToolProvider reads ctx.config).
      presentationTools: state.presentationTools ?? [],
    };
    // [B4] attribution 필드는 위 narrowResumeState(resumeState) 로 타입 접근 (raw cast 제거).
    const executionId = resumeState.executionId;
    const tools = await this.buildTools(
      turnConfig,
      workspaceId,
      executionId,
      mcpDiagnosticsAcc,
      resumeState.nodeId ?? null,
      resumeState.mcpServerFromExpression,
    );

    // ── Auto-memory 재주입 (매 turn, spec §6.2 d.5/d.6) ──
    // memoryStrategy 로 분기: manual 은 무변경 (누적 messages 그대로 — 첫 turn
    // 의 thread injection 이 이미 반영됨), summary_buffer/persistent 는 LLM 호출
    // 전 회수/롤링 요약을 system 안정 프리픽스에 재적용 + 누적 압축. 상세·불변식은
    // applyMultiTurnTurnMemory JSDoc 참조. multiTurnMemoryStrategy 는 완료부의
    // scheduleMemoryExtraction (§6.2 d, 비동기 추출) 에서 재사용하므로 caller
    // scope 에 유지한다.
    const multiTurnMemoryStrategy =
      this.memoryManager.resolveMemoryStrategy(state);
    let memoryMeta: MultiTurnMemoryMeta | undefined;
    if (multiTurnMemoryStrategy !== 'manual') {
      memoryMeta = await this.applyMultiTurnTurnMemory({
        multiTurnMemoryStrategy,
        state,
        messages,
        llmConfig,
        model,
        userMessage,
        workspaceId,
        executionId,
        signal: options?.signal,
      });
    }

    const turnStartedAt = Date.now();
    const toolsDef = tools.length > 0 ? tools : undefined;
    const chatParams = {
      model,
      messages: [...messages],
      temperature,
      maxTokens,
      tools: toolsDef,
    };
    // Canonical shared trace type (C-1 follow-up ③ / dev 1b). The shared type is
    // an all-optional superset; the push sites below always supply every field.
    const llmCalls: LlmCallRecord[] = [];
    const toolCallTraces: ToolCallTrace[] = [];
    // [Spec 7-llm-usage §1.3] resume 턴 attribution — resume state 는 ExecutionContext 를
    // 운반하지 않으므로, engine 의 buildRetryReentryState 가 재구성 state 에 실어준
    // workflowId / nodeExecutionId(현재 turn 의 NodeExecution row PK) / executionId 를
    // llmContext 로 전달한다. single-turn(executeSingleTurn)이 context.* 를 쓰는 것과
    // 대칭 — 미전달 시 llm_usage_log 의 해당 컬럼이 NULL 로 적재되는 갭이 남는다.
    // 명시 타입 주석(destination) + resumeState 타입 접근(source, B4) — 필드 오탈자를
    // 양방향으로 컴파일 타임에 차단 (attribution 필드 오사입 회귀 방지, ai-review INFO#1).
    const llmContext: LlmCallContext = {
      workflowId: resumeState.workflowId,
      executionId,
      nodeExecutionId: resumeState.nodeExecutionId,
    };
    let callStart = Date.now();
    let result = await this.llmService.chat(
      llmConfig,
      {
        model,
        messages,
        temperature,
        maxTokens,
        tools: toolsDef,
      },
      llmContext,
      // §12.16 defense-in-depth — resume 턴 chat 에도 app-level 타임아웃. signal 은
      // 현재 resume 경로에 abort 소스가 없어(node-cancellation.md, follow-up)
      // 대개 undefined 지만, 소스가 생기면 options 로 전파되도록 배선해 둔다.
      // 이 호출과 아래 도구 반복 호출에는 `rethrowIfNodeCancelled` catch 가 없고, 막힌 빈 답을
      // 던지는 자리도 취소를 가려내지 않는다. 신호 소스를 만들 때 이 세 곳과 orchestrator
      // `handleAiMessageTurn` 의 AbortError 처리를 함께 건다(노드 취소 규칙 3).
      {
        signal: options?.signal,
        timeoutMs: aiAgentLlmCallTimeoutMs(),
        ...APPLY_MODEL_DEFAULTS,
      },
    );
    llmCalls.push({
      requestPayload: chatParams,
      responsePayload: result,
      durationMs: Date.now() - callStart,
      startedAt: toIso(callStart),
      finishedAt: toIso(Date.now()),
    });

    // 응답이 온 호출의 기록과 토큰을 담은 에러 출력을 에러에 붙여 엔진에 넘긴다. 위 첫 호출의 예외는 더할 기록이
    // 없어 여기를 거치지 않는다. 막힌 빈 답은 첫 호출에서 와도 붙인다. 신호가 꺼진 뒤의 실패는 취소라 에러 출력을
    // 만들지 않는다.
    const attachTurnFailure = (err: unknown): void => {
      if (options?.signal?.aborted) return;
      this.attachFailedTurnOutput(err, {
        state: engineState,
        messages,
        turnCount,
        toolCallCount,
        turnDurationMs: Date.now() - turnStartedAt,
        ragAcc,
        llmCalls,
        toolCallTraces,
        turnRagAcc,
        userMessage,
        source: options?.source,
      });
    };

    const followUp = new ToolLoopFollowUp(maxToolCalls);
    while (result.toolCalls?.length && !pendingFormBlock) {
      const classification = this.conditionEvaluator.classifyToolCalls(
        result.toolCalls,
        conditions,
        this.toolProviders,
      );

      // 조건 도구만 골랐거나, 섞인 조건 도구를 더 보류하지 않을 때다. 단일 턴의 Case 1 과 같다.
      // early return 은 caller 에 유지하고 출력 조립만 helper 로 분리.
      if (
        classification.matchedCondition &&
        (followUp.routesMixedCondition(result.finishReason) ||
          (classification.providerToolCalls.length === 0 &&
            classification.normalToolCalls.length === 0))
      ) {
        return this.handleMultiTurnConditionRoute({
          result,
          matchedCondition: classification.matchedCondition,
          messages,
          state,
          turnCount,
          model,
          totalInputTokens,
          totalOutputTokens,
          totalThinkingTokens,
          toolCallCount,
          accumulators: {
            ragAcc,
            turnRagAcc,
            mcpDiagnosticsAcc,
            presentationPayloads,
            presentationCalls,
            presentationSchemaViolations,
            llmCalls,
            toolCallTraces,
          },
          turnStartedAt,
          memoryMeta,
        });
      }

      if (followUp.exhausted) break;
      const step = followUp.next(toolCallCount, result.finishReason);
      const historyToolCalls = toolCallsForHistory(result);

      messages.push({
        role: 'assistant',
        content: result.content || '',
        toolCalls: historyToolCalls,
      });
      // Tool-loop assistant push (multi-turn opt-in via state.rawConfig
      // .includeToolTurns).
      if (
        this.isToolTurnsEnabled(
          state.rawConfig as Record<string, unknown> | undefined,
        )
      ) {
        this.pushAiThreadTurn(
          this.threadHolderFromState(state),
          this.buildAiNodeRefFromState(state),
          'ai_assistant',
          result.content || '',
          historyToolCalls,
        );
      }

      // single-turn 과 동일하게 단일 진입점을 사용. resume state 의 nodeId 는 정의 id
      // 라 ?? '' fallback 만 다르다. workflowId / nodeExecutionId 는 engine 의
      // buildRetryReentryState 가 재구성 state 에 실어주므로(§7-llm-usage §1.3) 현재
      // turn 의 NodeExecution row PK 로 attribution 이 채워진다 (usage logs / WS 이벤트는
      // 그 waiting NodeExecution row 에 귀속; 전달 부재 시 undefined → NULL).
      const { executedCount: providerExecuted, blockingFormRender } =
        await this.executeProviderToolBatch({
          calls: classification.providerToolCalls,
          remainingBudget: step.callLimit - toolCallCount,
          skippedResult: step.skippedResult,
          executionId: executionId ?? '',
          nodeId: resumeState.nodeId ?? '',
          nodeExecutionId: resumeState.nodeExecutionId,
          workflowId: resumeState.workflowId,
          workspaceId,
          config: turnConfig,
          turnIndex: turnCount,
          // engine 이 재구성 state 에 context.variables.__dryRun 을 재유도해 싣는다.
          dryRun: resumeState.dryRun === true,
          // 재개 턴에는 지금 신호를 만드는 곳이 없어 대개 undefined 다(LLM 호출과 같은 자리).
          signal: options?.signal,
          ragGroup,
          mcpDiagnosticsAcc,
          toolCallTraces,
          messages,
          recordToolResult: this.isToolTurnsEnabled(
            state.rawConfig as Record<string, unknown> | undefined,
          )
            ? (toolCallId, content) =>
                this.pushAiToolResultTurn(
                  this.threadHolderFromState(state),
                  this.buildAiNodeRefFromState(state),
                  toolCallId,
                  content,
                )
            : undefined,
          presentationPayloads,
          presentationCalls,
          presentationSchemaViolations,
          presentationViolationCounters,
        });
      toolCallCount += providerExecuted;
      // render_form interactive: enter waiting_for_input flow (spec §6.1.d.ii).
      // Capture the first signal and break the tool loop — the assistant's
      // tool_use message + the provider's stub tool_result are already in
      // `messages`, so the LLM context is well-formed for the resume turn.
      if (blockingFormRender && !pendingFormBlock) {
        pendingFormBlock = blockingFormRender;
      }

      // condition/normal 비-provider 도구 결과 기록 (deferral / budget / normal +
      // opt-in thread push). spec §6.2 도구 루프.
      toolCallCount = this.recordMultiTurnNonProviderToolResults({
        conditionToolCalls: classification.conditionToolCalls,
        normalToolCalls: classification.normalToolCalls,
        messages,
        state,
        toolCallCount,
        callLimit: step.callLimit,
        skippedResult: step.skippedResult,
      });

      // Skip the next LLM call when render_form blocking was triggered —
      // the user must submit the form before LLM gets the next turn.
      if (pendingFormBlock) break;

      const loopReq = {
        model,
        messages: [...messages],
        temperature,
        maxTokens,
        tools: toolsDef,
        ...step.nextChoice,
      };
      callStart = Date.now();
      try {
        result = await this.llmService.chat(
          llmConfig,
          {
            model,
            messages,
            temperature,
            maxTokens,
            tools,
            ...step.nextChoice,
          },
          // [Spec 7-llm-usage §1.3] tool-call 루프 내 후속 chat 도 동일 attribution 전달.
          llmContext,
          // §12.16 defense-in-depth — 후속 chat 도 app-level 타임아웃 대칭 적용.
          {
            signal: options?.signal,
            timeoutMs: aiAgentLlmCallTimeoutMs(),
            ...APPLY_MODEL_DEFAULTS,
          },
        );
      } catch (err) {
        attachTurnFailure(err);
        throw err;
      }
      llmCalls.push({
        requestPayload: loopReq,
        responsePayload: result,
        durationMs: Date.now() - callStart,
        startedAt: toIso(callStart),
        finishedAt: toIso(Date.now()),
      });
    }

    const blockedReplyError = contentFilteredEmptyReplyError(result);
    if (blockedReplyError) {
      attachTurnFailure(blockedReplyError);
      throw blockedReplyError;
    }

    const turnDurationMs = Date.now() - turnStartedAt;
    // 도구를 꺼도 도구를 고른 응답이면 그 호출은 남기지 않는다. 결과가 없는 호출이 대화에 있으면
    // 다음 요청이 거절된다.
    messages.push({ role: 'assistant', content: result.content || '' });
    // ConversationThread push (spec §2.2 — multi-turn final assistant per
    // turn). The thread accumulates one assistant turn per LLM round-trip;
    // downstream AI Agent nodes with `contextScope` see the running history.
    // render_* display-only payloads emitted during this turn attach to the
    // turn's top-level `presentations[]` (spec §7.10).
    this.pushAiThreadTurn(
      this.threadHolderFromState(state),
      this.buildAiNodeRefFromState(state),
      'ai_assistant',
      result.content || '',
      undefined,
      presentationPayloads.length > 0 ? presentationPayloads : undefined,
    );
    // 턴 경계 비동기 추출 enqueue (spec §6.1 단계 2.7 — multi-turn 매 turn
    // 종료 후). persistent 전략에서만 발화. config 는 state (turn-1 snapshot),
    // target 은 state 가 들고 있는 thread ref.
    //
    // 증분 추출 (AGM-08): state 의 watermark 를 넘겨 이후 turn 만 추출하고, 반환된
    // 새 watermark 를 _resumeState 의 memoryState sub-namespace 로 영속한다 (I12).
    // readExtractionWatermark 는 신 namespace 우선 + 구 평면 키 폴백(하위호환).
    const prevExtractionSeq = readExtractionWatermark(state);
    const nextExtractionSeq = await this.memoryManager.scheduleMemoryExtraction(
      {
        strategy: multiTurnMemoryStrategy,
        target: this.threadHolderFromState(state),
        selfNodeId: resumeState.nodeId ?? '',
        config: state,
        workspaceId,
        executionId: executionId ?? '',
        dryRun: resumeState.dryRun === true,
        lastExtractionTurnSeq: prevExtractionSeq,
      },
    );

    const turnUsage = sumLlmCallUsage(llmCalls);
    totalInputTokens += turnUsage.inputTokens;
    totalOutputTokens += turnUsage.outputTokens;
    totalThinkingTokens += turnUsage.thinkingTokens;

    const turnDebugHistory = appendTurnDebug(
      resumeState.turnDebugHistory ?? [],
      agentTurnDebugEntryOf(turnCount, turnDurationMs, {
        llmCalls,
        toolCallTraces,
        turnRagAcc,
      }),
    );
    const allPresentations = appendPresentations(
      resumeState.allPresentations,
      presentationPayloads,
    );

    const isLastTurn = maxTurns > 0 && turnCount >= maxTurns;

    if (isLastTurn) {
      return this.buildMultiTurnFinalOutput(
        messages,
        result.content || '',
        turnCount,
        'max_turns',
        {
          model,
          totalInputTokens,
          totalOutputTokens,
          totalThinkingTokens,
          toolCalls: toolCallCount,
          ragSources: ragAcc.getSources(),
          ragDiagnostics: ragAcc.getDiagnostics(),
          mcpDiagnostics: mcpDiagnosticsAcc,
          allPresentations,
          ...(memoryMeta ? { memory: memoryMeta } : {}),
          carriedMessage: readCarriedMessage(state.carriedMessage),
        },
        { llmCalls, totalDurationMs: turnDurationMs },
        turnDebugHistory,
        echoSourceOf(state),
      );
    }

    const waitingResult: ResumableNodeHandlerOutput = {
      config: buildAiAgentConfigEcho(echoSourceOf(state), {
        mode: 'multi_turn',
        model,
      }),
      // D6 (2026-05-17) — resumed waiting tick 도 단일 경로로 통일.
      // `maxTurns` 는 config 전용 — output.result 에 echo 안 함 (Principle 1.1).
      output: {
        result: {
          messages,
          message: result.content || '',
          turnCount,
          // spec §4.1·§7.10 — execution engine 이 AI_MESSAGE WS 이벤트에
          // presentations 를 포함시키기 위해 output 에 동봉.
          ...(presentationPayloads.length > 0
            ? { presentations: presentationPayloads }
            : {}),
        },
      },
      meta: {
        // render_form blocking is the same WAITING_FOR_INPUT state machine
        // wise — only the interactionType discriminates so the frontend
        // dispatches `execution.submit_form` instead of `submit_message`.
        // spec/5-system/6-websocket-protocol.md §4.4.
        interactionType: pendingFormBlock
          ? 'ai_form_render'
          : 'ai_conversation',
        // Auto-memory echo (spec §7). Echo only for non-manual strategies.
        ...(memoryMeta ? { memory: memoryMeta } : {}),
      },
      status: 'waiting_for_input',
      _resumeState: {
        ...state,
        messages,
        turnCount,
        totalInputTokens,
        totalOutputTokens,
        totalThinkingTokens,
        toolCalls: toolCallCount,
        ragSources: ragAcc.getSources().slice(-MAX_RESUME_RAG_SOURCES),
        ragLastDiagnostics: ragAcc.getDiagnostics(),
        lastTurnRequest: chatParams,
        lastTurnResponse: result,
        lastTurnDurationMs: turnDurationMs,
        turnDebugHistory,
        // 증분 추출 watermark 영속 (AGM-08) — memoryState sub-namespace (I12).
        // 다음 resume turn 이 이 seq 초과 turn 만 추출하도록. undefined 면 키를
        // 두지 않아 다음 turn 이 전체 추출. 기존 memoryState 의 타 키는 병합 보존.
        // (구 평면 `lastExtractionTurnSeq` 는 readExtractionWatermark 가 폴백
        // 처리하므로 in-flight 파킹 실행도 무손실.)
        ...(nextExtractionSeq !== undefined
          ? {
              memoryState: {
                ...(typeof state.memoryState === 'object' && state.memoryState
                  ? state.memoryState
                  : {}),
                lastExtractionTurnSeq: nextExtractionSeq,
              },
            }
          : {}),
        // spec §7.4 — pendingFormToolCall set when render_form triggered
        // blocking. Resumed turn re-attaches submission to this toolCallId.
        ...(pendingFormBlock ? { pendingFormToolCall: pendingFormBlock } : {}),
        // 앞 턴까지 모은 표시물. 대화가 끝난 출력에 모두 싣는다.
        allPresentations,
      },
    };
    // 이어받은 첫 턴이 끝났다. 다음 턴의 고객 메시지는 대화 스레드에 쌓는다.
    delete waitingResult._resumeState?.[CARRIED_OVER_FIELD];
    // Attach form preview into the resumed output.interaction shape so the
    // frontend can render the form fields immediately (without waiting for
    // the next ai_message). Mirrors presentation Form node's blocking flow.
    if (pendingFormBlock) {
      const interactionWrapper = waitingResult.output as
        Record<string, unknown> | undefined;
      if (interactionWrapper) {
        interactionWrapper.interaction = {
          type: 'ai_form_render',
          data: {
            toolCallId: pendingFormBlock.toolCallId,
            formConfig: pendingFormBlock.formConfig,
          },
          receivedAt: new Date().toISOString(),
        };
      }
    }
    return waitingResult;
  }

  /**
   * 실패한 턴의 에러 출력을 만들어 에러에 붙인다. 도구를 쓴 뒤의 LLM 호출이 실패했을 때와 막힌 빈 답
   * ({@link contentFilteredEmptyReplyError})이 왔을 때 쓴다. 막힌 빈 답은 첫 호출에서 와도 붙인다. 엔진은 이
   * 출력으로 노드 실행을 마감한다({@link attachTurnErrorOutput}).
   *
   * 출력의 메시지 · 턴별 기록 · 토큰 · 도구 호출 수에는 실패한 턴에서 응답이 온 호출까지 싣는다. `turnCount` ·
   * `response` · `presentations` 와 `_retryState` 는 실패하기 전 값이다. 규칙은 CLE-NODE-AGENT-OUTPUT-DEBUG
   * 「실패한 턴의 기록」이 정한다.
   *
   * 에러 객체는 그대로 두고 출력만 붙인다. 붙일 수 없는 값이면 아무것도 하지 않는다. 그때는 엔진이
   * {@link endMultiTurnConversation} 으로 앞 턴까지의 출력을 만든다.
   */
  private attachFailedTurnOutput(
    err: unknown,
    turn: {
      /** 턴을 시작할 때의 상태. `_retryState` 도 이 값으로 만든다. */
      state: Record<string, unknown>;
      /** 실패한 턴의 메시지까지 든 목록. */
      messages: ChatMessage[];
      /** 실패한 턴의 번호. */
      turnCount: number;
      /** 실패한 턴까지의 도구 호출 누계. */
      toolCallCount: number;
      turnDurationMs: number;
      ragAcc: RagAccumulator;
      userMessage: string;
      source: ResumableMessageSource | undefined;
    } & Pick<
      TurnOutputAccumulators,
      'llmCalls' | 'toolCallTraces' | 'turnRagAcc'
    >,
  ): void {
    if (
      !(err instanceof Error) ||
      !Object.isExtensible(err) ||
      turnErrorOutputOf(err)
    ) {
      return;
    }
    const before = this.narrowResumeState(turn.state);
    const stored = this.finalMetadataOf(before);
    const usage = sumLlmCallUsage(turn.llmCalls);
    const output = this.buildMultiTurnFinalOutput(
      turn.messages,
      lastMessageContentOf(before.messages),
      before.turnCount ?? 0,
      'error',
      {
        ...stored,
        totalInputTokens: stored.totalInputTokens + usage.inputTokens,
        totalOutputTokens: stored.totalOutputTokens + usage.outputTokens,
        totalThinkingTokens: stored.totalThinkingTokens + usage.thinkingTokens,
        toolCalls: turn.toolCallCount,
        ragSources: turn.ragAcc.getSources(),
        ragDiagnostics: turn.ragAcc.getDiagnostics(),
      },
      { totalDurationMs: turn.turnDurationMs },
      appendTurnDebug(
        before.turnDebugHistory ?? [],
        agentTurnDebugEntryOf(turn.turnCount, turn.turnDurationMs, turn),
      ),
      echoSourceOf(turn.state),
      extractAiTurnErrorPayload(err, { savesRetryState: true }),
      before,
      turn.userMessage,
      turn.source,
    );
    attachTurnErrorOutput(err, {
      output: output as unknown as Record<string, unknown>,
      hasReply: false,
    });
  }

  /**
   * Engine-facing entry point used when the user ends a conversation or the
   * per-turn timer fires. Unpacks the accumulated multi-turn state and
   * delegates to the executor-local {@link buildMultiTurnFinalOutput}.
   *
   * `errorPayload` (2026-05-19): spec/4-nodes/3-ai/1-ai-agent.md §7.9 의
   * multi-turn 오류 종결 경로에서 엔진의 `handleAiTurnError` 가 LLM throw 의
   * sanitized 결과 (`code` / `message` / `details`) 를 본 entry 로 전달한다.
   * 그 외 정상 종결 (`user_ended` / `max_turns` / `condition`) 에서는 undefined.
   */
  endMultiTurnConversation(
    state: Record<string, unknown>,
    endReason: AiAgentEndReason,
    errorPayload?: { code: string; message: string; details?: unknown },
    failedUserMessage?: string,
    failedUserMessageSource?: ResumableMessageSource,
  ): unknown {
    // 공개 핸들러 인터페이스(information_extractor 와 공유)라 param 은
    // Record 를 유지하고, 여기서 in-memory `_resumeState`(ResumeState)로 좁혀
    // allow-list 필드 읽기의 단언을 제거한다 (M-7). `messages`/`allPresentations`/
    // `turnDebugHistory` 는 스키마 enrich(`z.custom<T>()`)로 concrete 타입이 되어
    // domain 캐스트 불요. `model`·`ragLastDiagnostics`·`rawConfig` 는 스키마상
    // `unknown` 유지라 domain 캐스트 잔존(근거: 진짜 dynamic/local 타입).
    const resumeState = this.narrowResumeState(state);
    const messages = resumeState.messages ?? [];
    return this.buildMultiTurnFinalOutput(
      messages,
      lastMessageContentOf(messages),
      resumeState.turnCount ?? 0,
      endReason,
      this.finalMetadataOf(resumeState),
      undefined,
      resumeState.turnDebugHistory ?? [],
      echoSourceOf(resumeState),
      errorPayload,
      // spec §7.9 — retryable error 종결 시 본 state 의 부분집합이 top-level
      // `_retryState` 로 운반된다. buildMultiTurnFinalOutput 가 retryable
      // 여부를 errorPayload.details 에서 판정하므로, source 는 항상 넘긴다.
      resumeState,
      // spec §7.9 — 실패한 turn 의 사용자 메시지 (+ source). retry 재진입이
      // 마지막 turn 을 replay 하기 위해 `_retryState` 에 운반한다.
      failedUserMessage,
      failedUserMessageSource,
    );
  }

  /** 상태에 쌓인 누계로 {@link buildMultiTurnFinalOutput} 의 `metadata` 를 만든다. */
  private finalMetadataOf(state: ResumeState) {
    return {
      model: state.model as string,
      totalInputTokens: state.totalInputTokens ?? 0,
      totalOutputTokens: state.totalOutputTokens ?? 0,
      totalThinkingTokens: state.totalThinkingTokens ?? 0,
      toolCalls: state.toolCalls ?? 0,
      ragSources: state.ragSources ?? [],
      ragDiagnostics: state.ragLastDiagnostics as RagDiagnostics | undefined,
      allPresentations: state.allPresentations ?? [],
      carriedMessage: readCarriedMessage(state.carriedMessage),
    };
  }

  buildMultiTurnFinalOutput(
    messages: ChatMessage[],
    lastResponse: string,
    turnCount: number,
    endReason: AiAgentEndReason,
    metadata: {
      model: string;
      totalInputTokens: number;
      totalOutputTokens: number;
      totalThinkingTokens?: number;
      toolCalls: number;
      ragSources: unknown[];
      ragDiagnostics?: RagDiagnostics;
      mcpDiagnostics?: McpDiagnosticsAccumulator;
      /**
       * spec §7.10 echo — accumulated render_* payloads across all turns of
       * this multi-turn execution. Used by the execution history page that
       * only fetches NodeExecution.outputData (no live thread snapshot).
       */
      allPresentations?: PresentationPayload[];
      /**
       * spec §7 meta.memory echo — `memoryStrategy ≠ 'manual'` 인 경우 마지막
       * turn 의 auto-memory 적용 결과. manual 전략이면 undefined (미echo).
       */
      memory?: {
        strategy: MemoryStrategy;
        summarized: boolean;
        recalledCount: number;
        tokenBudgetUsed: number;
      };
      /** 이 노드가 마지막으로 이어받은 고객 메시지(CLE-NODE-AGENT-CARRY 「출력과 상태」). */
      carriedMessage?: CarriedMessage | null;
    },
    turnDebug:
      | {
          llmCalls?: unknown[];
          totalDurationMs?: number;
        }
      | undefined,
    turnDebugHistory: unknown[] | undefined,
    // `config` 에 에코할 설정. 재개한 턴은 `echoSourceOf` 로 얻는다.
    echoSource: Record<string, unknown>,
    errorPayload?: { code: string; message: string; details?: unknown },
    /**
     * spec/4-nodes/3-ai/1-ai-agent.md §7.9 + spec/5-system/4-execution-engine.md
     * §1.3 — retryable error (`errorPayload.details.retryable === true`) 종결
     * 시 본 multi-turn state 의 부분집합을 top-level `_retryState` 로 운반해
     * DB 영속한다. 정상 종결 / 비-retryable error 에서는 undefined 이면 되고,
     * 그 경우 `_retryState` 키 자체가 생성되지 않는다 (회귀 가드).
     */
    retryStateSource?: ResumeState,
    /**
     * spec/4-nodes/3-ai/1-ai-agent.md §7.9 — 실패한 turn 을 일으킨 사용자
     * 메시지 (+ dispatch source). `messages` snapshot 에 포함되지 않으므로
     * `_retryState.lastUserMessage` 로 운반해 retry 재진입이 replay 한다.
     */
    failedUserMessage?: string,
    failedUserMessageSource?: ResumableMessageSource,
  ): NodeHandlerOutput {
    // CONVENTIONS §8 — wrap conversation result under `output.result.*`.
    // Tokens + tool-call counts go to `meta.*` (Principle 2). The legacy
    // `interactionType: 'ai_conversation'` marker moves to `meta.interactionType`
    // so the run-results UI's conversation Preview tab keeps rendering.
    //
    // Port routing per spec §3.2 (Multi Turn 출력 포트):
    //  - `user_ended` → `user_ended`
    //  - `max_turns` → `max_turns`
    //  - `error` → `error`
    //  - `condition` → caller must use `buildConditionOutput` so that the
    //     dynamic `{condition.id}` port is set; if it ever leaks here we
    //     fall back to `error` (defensive — there is no generic `out` port
    //     in multi-turn mode).
    const port = AiTurnExecutor.multiTurnPortForEndReason(endReason);
    // spec §7.9 (2026-05-19) — multi-turn 오류 종결 시 `output.error.{code,
    // message, details}` 와 부분 `output.result.*` 가 병존한다. caller (엔진
    // `handleAiTurnError`) 가 sanitized errorPayload 를 전달하면 함께 set.
    // 정상 종결 (user_ended / max_turns / condition) 에서는 errorPayload 가
    // undefined 이라 `output.error` 키 자체가 생기지 않는다 (회귀 가드).
    const output: Record<string, unknown> = {
      result: {
        response: lastResponse,
        messages,
        turnCount,
        endReason,
        // spec §7.10 echo — execution history page (NodeExecution.outputData)
        // 가 thread snapshot 을 별도로 fetch 하지 않으므로 여기 echo 한다.
        ...(metadata.allPresentations && metadata.allPresentations.length > 0
          ? { presentations: metadata.allPresentations }
          : {}),
        ...carriedMessageField(metadata.carriedMessage),
      },
    };
    if (errorPayload) {
      output.error = errorPayload;
    }
    // spec §7.9 / execution-engine §1.3 — retryable error 종결 시에만 top-level
    // `_retryState` 를 운반한다. `_resumeState` 의 부분집합 + `expiresAt` (TTL).
    // credential (llmConfigId 가 가리키는 provider secret) 은 포함하지 않으며
    // credential 은 **allow-list 로 애초에 배제**한다 — 아래 `_resumeState` 와 같은 정책.
    // (~~`maskSensitiveFields` boundary 와 동일 정책~~ → 그 boundary 는 2026-08-24 에
    //  제거됐다. 이 배제는 그것과 **무관**하게 allow-list 로 성립한다.)
    // retryable !== true 면 미동봉.
    // `details` 는 `unknown` 이라 `retryable` 접근을 위해 narrowing 캐스트가
    // 필요하다. eslint `no-unnecessary-type-assertion` 은 tsc 와 타입 분석이
    // 엇갈려 이를 "불필요" 로 오판정하는데, 제거하면 tsc 가 TS2339("Property
    // 'retryable' does not exist on type '{}'")로 빌드 실패한다 — `--fix` 가 다시
    // 지우지 못하도록 disable 로 고정. (origin/main 은 warning 을 방치했으나 본
    // 편집에서 `eslint --fix` 가 실제로 제거해 빌드를 깬 landmine 을 확인해 명시.)
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
    const retryDetails = (errorPayload?.details ?? undefined) as
      { retryable?: unknown } | undefined;
    const isRetryable = retryDetails?.retryable === true;
    const retryState =
      isRetryable && retryStateSource
        ? AiTurnExecutor.buildRetryState(
            retryStateSource,
            failedUserMessage,
            failedUserMessageSource,
          )
        : undefined;
    return {
      config: buildAiAgentConfigEcho(echoSource, {
        mode: 'multi_turn',
        model: metadata.model,
      }),
      output,
      ...(retryState ? { _retryState: retryState } : {}),
      meta: {
        durationMs: turnDebug?.totalDurationMs ?? 0,
        model: metadata.model,
        interactionType: 'ai_conversation',
        inputTokens: metadata.totalInputTokens,
        outputTokens: metadata.totalOutputTokens,
        totalTokens: metadata.totalInputTokens + metadata.totalOutputTokens,
        thinkingTokens: metadata.totalThinkingTokens ?? 0,
        toolCalls: metadata.toolCalls,
        ragSources: metadata.ragSources,
        ragDiagnostics: metadata.ragDiagnostics,
        // Auto-memory echo (spec §7) — manual 전략이면 metadata.memory 가
        // undefined 이라 키 자체가 생기지 않는다 (하위호환 불변식).
        ...(metadata.memory ? { memory: metadata.memory } : {}),
        ...(AiTurnExecutor.buildMcpDiagnosticsMeta(metadata.mcpDiagnostics) ??
          {}),
        turnDebug: turnDebugHistory ?? [],
      },
      port,
      status: 'ended',
    };
  }

  /**
   * Map a multi-turn `endReason` to the corresponding output port id per
   * spec §3.2. Centralised so {@link buildMultiTurnFinalOutput} and any
   * future error-routing helper share a single source of truth.
   *
   * `condition` should never reach this function — `buildConditionOutput`
   * routes to the dynamic `{condition.id}` port instead. We map it to
   * `error` defensively so a programming mistake surfaces as an error
   * rather than a silent mis-route.
   */
  /**
   * spec/4-nodes/3-ai/1-ai-agent.md §7.9 + spec/conventions/node-output.md
   * §4.2.1 — build the top-level `_retryState` for a retryable multi-turn
   * error termination. Shape = subset of `_resumeState` (the fields needed to
   * re-run the failed last turn) + `expiresAt` (ISO 8601 TTL).
   *
   * Credentials (the `llmConfigId` that points at a provider secret) are NOT
   * included — same policy as `_resumeState`: the carried keys are
   * **allow-listed**, so credentials never enter in the first place.
   * (Formerly cited the `maskSensitiveFields` boundary strip; that boundary
   *  was removed on 2026-08-24 — this exclusion never depended on it.)
   * We deliberately allow-list the carried keys rather than
   * spread the whole state so no secret / oversized bookkeeping leaks in.
   *
   * `source` 는 실패하기 전 상태다. 메시지와 누계도 여기서만 읽는다. 출력에 실은 값에는 실패한 턴이 들어 있어
   * 그 값으로 만들면 다시 시도한 턴에서 두 번 더해진다.
   */
  private static buildRetryState(
    source: ResumeState,
    failedUserMessage?: string,
    failedUserMessageSource?: ResumableMessageSource,
  ): RetryState {
    const expiresAt = retryStateExpiresAt();
    // `source` 는 in-memory `_resumeState` (ResumeState) — allow-list 필드는
    // 스키마 타입으로 좁혀져 별도 단언 불필요. `model` 만 credentialStripSubset
    // 에서 `unknown` 이라 domain 타입으로 좁힌다 (M-7).
    const pendingFormToolCall = source.pendingFormToolCall;
    return {
      messages: source.messages ?? [],
      turnCount: source.turnCount ?? 0,
      totalInputTokens: source.totalInputTokens ?? 0,
      totalOutputTokens: source.totalOutputTokens ?? 0,
      totalThinkingTokens: source.totalThinkingTokens ?? 0,
      toolCalls: source.toolCalls ?? 0,
      model: source.model,
      temperature: source.temperature,
      maxTokens: source.maxTokens,
      knowledgeBases: source.knowledgeBases ?? [],
      ragTopK: source.ragTopK,
      ragThreshold: source.ragThreshold,
      ragSources: source.ragSources ?? [],
      mcpServers: source.mcpServers ?? [],
      // 서버 목록과 짝인 표현식 여부. 없으면 빈 배열이라 길이가 어긋나 모든 서버가 표현식으로 판정된다.
      mcpServerFromExpression: source.mcpServerFromExpression ?? [],
      // 앞 턴까지 모은 표시물. 턴별 기록은 같은 출력의 `meta.turnDebug` 에 있어 싣지 않는다.
      allPresentations: source.allPresentations ?? [],
      // NOTE — credential / context-binding 필드 (`llmConfigId`, `workspaceId`,
      // `executionId`, `presentationTools`, `conditions`, `maxTurns` 등) 는
      // **의도적으로 미동봉**. `_retryState` 는 DB 영속이므로 credential 참조를
      // 담지 않는다 (spec §7.9 — `_resumeState` 와 동일 masking 정책; 회귀 테스트
      // "_retryState … NO credentials" 가 강제). retry 재진입(`applyRetryLastTurn`)
      // 이 이 필드들을 node.config / context 에서 재유도한다.
      ...(pendingFormToolCall ? { pendingFormToolCall } : {}),
      // 이어받은 첫 턴을 다시 돌릴 때도 고객 메시지를 대화 스레드에 다시 쌓지 않는다.
      ...carryStateFields(source),
      // 다시 시도할 때도 첫 턴에 정한 메모리 범위 키와 추출 기준점을 쓴다.
      ...memoryCheckpointFields(source),
      // spec §7.9 — 실패한 turn 의 사용자 메시지. retry 재진입(`applyRetryLastTurn`)
      // 이 이 메시지를 `ai_message` action 으로 replay 해 마지막 LLM 호출을
      // 재실행한다. messages snapshot 에는 포함되지 않는다 (pre-turn history).
      // 그대로 다시 보내므로 자르지 않는다(CLE-NODE-OUTPUT-FLOW 4.2.1 규칙 1). 폼 제출의 `FORM_SUBMITTED_MAX_BYTES` 는
      // LLM 에 넣을 때만 적용하고 여기 저장하는 값에는 적용하지 않는다.
      ...(typeof failedUserMessage === 'string'
        ? {
            lastUserMessage: failedUserMessage,
            lastUserMessageSource:
              failedUserMessageSource === 'form_submitted'
                ? 'form_submitted'
                : 'ai_message',
          }
        : {}),
      expiresAt,
    };
  }

  private static multiTurnPortForEndReason(
    endReason: AiAgentEndReason,
  ): string {
    switch (endReason) {
      case 'user_ended':
        return 'user_ended';
      case 'max_turns':
        return 'max_turns';
      case 'error':
        return 'error';
      case 'condition':
      default:
        return 'error';
    }
  }

  /**
   * Build condition-triggered output with port routing.
   */
  private buildConditionOutput(
    condition: MatchedCondition,
    reason: string,
    messages: ChatMessage[],
    turnCount: number,
    metadata: {
      model: string;
      totalInputTokens: number;
      totalOutputTokens: number;
      totalThinkingTokens?: number;
      toolCalls: number;
      ragSources: unknown[];
      ragDiagnostics?: RagDiagnostics;
      mcpDiagnostics?: McpDiagnosticsAccumulator;
      /** spec §7.10 — render_* metric trace. */
      presentationCalls?: PresentationCallTrace[];
      /** spec §4.1 silent-drop trace. */
      presentationSchemaViolations?: PresentationSchemaViolation[];
      /** spec §7.10 echo — accumulated render_* payloads for execution-history view. */
      allPresentations?: PresentationPayload[];
      /** spec §7 meta.memory echo — non-manual 전략의 auto-memory 적용 결과. */
      memory?: {
        strategy: MemoryStrategy;
        summarized: boolean;
        recalledCount: number;
        tokenBudgetUsed: number;
      };
      /** 이 노드가 마지막으로 이어받은 고객 메시지(CLE-NODE-AGENT-CARRY 「출력과 상태」). */
      carriedMessage?: CarriedMessage | null;
    },
    turnDebug:
      | {
          llmCalls?: unknown[];
          totalDurationMs?: number;
        }
      | undefined,
    turnDebugHistory: unknown[] | undefined,
    // `config` 에 에코할 설정. 재개한 턴은 `echoSourceOf` 로 얻는다.
    echoSource: Record<string, unknown>,
    // 설정에 `mode` 를 적지 않았을 때 에코에 실을 값. 단일 턴도 이 함수로 끝난다(CLE-T-AMTCYH).
    defaultMode: 'single_turn' | 'multi_turn' = 'multi_turn',
  ): NodeHandlerOutput {
    const lastMsg = messages[messages.length - 1];
    const lastResponse = lastMsg?.content ?? '';

    return {
      config: buildAiAgentConfigEcho(echoSource, {
        mode: defaultMode,
        model: metadata.model,
      }),
      output: {
        result: {
          response: lastResponse,
          messages,
          turnCount,
          endReason: 'condition' as const,
          condition: {
            id: condition.id,
            label: condition.label,
            reason,
          },
          ...(metadata.allPresentations && metadata.allPresentations.length > 0
            ? { presentations: metadata.allPresentations }
            : {}),
          ...carriedMessageField(metadata.carriedMessage),
        },
      },
      meta: {
        durationMs: turnDebug?.totalDurationMs ?? 0,
        model: metadata.model,
        interactionType: 'ai_conversation',
        inputTokens: metadata.totalInputTokens,
        outputTokens: metadata.totalOutputTokens,
        totalTokens: metadata.totalInputTokens + metadata.totalOutputTokens,
        thinkingTokens: metadata.totalThinkingTokens ?? 0,
        toolCalls: metadata.toolCalls,
        ragSources: metadata.ragSources,
        ragDiagnostics: metadata.ragDiagnostics,
        // Auto-memory echo (spec §7) — manual 전략이면 metadata.memory 가
        // undefined 이라 키 자체가 생기지 않는다 (하위호환 불변식).
        ...(metadata.memory ? { memory: metadata.memory } : {}),
        ...(AiTurnExecutor.buildMcpDiagnosticsMeta(metadata.mcpDiagnostics) ??
          {}),
        ...(metadata.presentationCalls
          ? { presentationCalls: metadata.presentationCalls }
          : {}),
        ...(metadata.presentationSchemaViolations
          ? {
              presentationSchemaViolations:
                metadata.presentationSchemaViolations,
            }
          : {}),
        turnDebug: turnDebugHistory ?? [],
      },
      port: condition.portId,
      status: 'ended',
    };
  }

  /**
   * MCP 진단 누적기를 `meta.mcpDiagnostics` 객체로 바꾼다(CLE-INT-MCP-TOOLS 「진단 누적 (`mcpDiagnostics`)」).
   * 누적기에 모인 것이 없으면 `undefined` 라 키를 싣지 않는다. 멀티턴은 턴마다 누적기를 새로 만들어서 대화 전체의 합이
   * 아니고 마지막 턴의 값이다.
   */
  private static buildMcpDiagnosticsMeta(
    acc: McpDiagnosticsAccumulator | undefined,
  ): { mcpDiagnostics: McpDiagnostics } | undefined {
    const diagnostics = finalizeMcpDiagnostics(acc);
    if (!diagnostics) return undefined;
    return { mcpDiagnostics: diagnostics };
  }

  /**
   * Provider(KB/MCP 등) + condition 도구를 조립하고 spec §4.2 payload 예산을
   * 강제한다 (single-turn·multi-turn 공통 경로). Provider 개별 실패는 흡수해
   * warn 로깅만 하지만, 조립된 전체 도구셋의 payload 예산 초과는 흡수하지 않는다
   * — 호출자가 §7.3 error 포트로 라우팅할 신호이기 때문이다. 두 호출자가 이
   * throw 를 다루는 방식은 비대칭이다: `executeSingleTurn` 은 잡아서 error 포트
   * output 을 **return** 하고, multi-turn 경로는 잡지 않고 그대로 전파해 상위
   * orchestrator(`handleAiMessageTurn`)의 catch 가 처리한다 (공식 계약: 클래스
   * JSDoc 및 W2 참고).
   *
   * @throws {ToolDefinitionPayloadExceededError} 조립된 도구셋이 hard byte 예산
   *   또는 개수 상한을 초과할 때 (`enforceToolPayloadBudget`). soft 예산 초과는
   *   throw 하지 않고 warn 로깅만 한다.
   */
  private async buildTools(
    config: Record<string, unknown>,
    workspaceId: string,
    executionId: string | undefined,
    mcpDiagnostics: McpDiagnosticsAccumulator | undefined,
    nodeId: string | null,
    mcpServerFromExpression: readonly boolean[] | undefined,
  ): Promise<ToolDef[]> {
    // 일반 도구(`tool_*`) 입력 경로는 스키마에서 제거됨 — 재작성 시 새 디자인으로 복원.
    // 스키마 .passthrough() 로 DB 의 legacy toolNodeIds/toolOverrides 는 silently
    // 통과하지만 여기서 읽지 않으므로 LLM 에 등록되지 않는다.
    const normalTools: ToolDef[] = [];
    const conditions = (config.conditions as ConditionDef[]) || [];

    // Provider tools (KB / MCP 등) — 핸들러 내부 실행. 우선순위 가장 높음.
    const providerTools: ToolDef[] = [];
    // 프로바이더들이 같은 서버 항목을 각자 조회한다. 이번 도구 목록 만들기 동안만 조회를 묶고 다음 턴에는 새로 만든다
    // (CLE-T-92RQWB).
    const integrationLookupScope = new ExecutionLookupScope();
    for (const provider of this.toolProviders) {
      try {
        const built = await provider.buildTools({
          config,
          workspaceId,
          executionId,
          nodeId,
          mcpServerFromExpression,
          integrationLookupScope,
          // provider 는 serverSummaries / errors 두 sub-array 로만 push 한다
          // (카운터는 executor 소유, execute choke point 에서 증가).
          mcpDiagnostics: mcpDiagnostics?.serverSummaries,
          mcpDiagnosticErrors: mcpDiagnostics?.errors,
        });
        providerTools.push(...built);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        AiTurnExecutor.logger.warn(
          `Provider "${provider.key}" buildTools failed: ${msg}`,
        );
      }
    }

    const conditionTools =
      this.conditionEvaluator.buildConditionTools(conditions);

    const tools = [...providerTools, ...normalTools, ...conditionTools];
    // spec §4.2 — 도구 정의 payload 예산 fail-fast. hard/count 초과 시 LLM 호출
    // 전에 `TOOL_DEFINITION_PAYLOAD_EXCEEDED` throw (single-turn·multi-turn 공통),
    // soft 초과 시 warn 로깅만. Cafe24 383도구 전량 로드 회귀의 pre-flight 가드.
    enforceToolPayloadBudget(tools, AiTurnExecutor.logger);
    return tools;
  }

  private static readonly logger = new Logger('AiTurnExecutor');
}
