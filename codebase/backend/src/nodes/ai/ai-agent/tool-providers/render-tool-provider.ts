import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  ToolCall,
  ToolDef,
} from '../../../../modules/llm/interfaces/llm-client.interface';
import {
  tableNodeConfigSchema,
  chartConfigSchema,
  CHART_DATA_SHAPE,
  carouselNodeConfigSchema,
  templateNodeConfigSchema,
  TEMPLATE_MAX_LENGTH,
  TEMPLATE_TOO_LONG_MESSAGE,
  formNodeConfigSchema,
} from '../../../presentation/_shared/schemas';
import type {
  PresentationPayload,
  PresentationType,
} from '../../../../shared/conversation-thread/conversation-thread.types';
import {
  AgentToolProvider,
  AgentToolResult,
  ProviderBuildCtx,
  ProviderExecCtx,
} from './agent-tool-provider.interface';

/**
 * Presentation Tool Family (`render_*`) — AI Agent 가 LLM 응답 surface 를
 * 텍스트에서 5종 (table·chart·carousel·template·form) 가상 도구로 확장.
 *
 * SoT: spec/4-nodes/3-ai/1-ai-agent.md §4.1
 *      spec/4-nodes/6-presentation/0-common.md §10
 *
 * - Display-only 4종 (`render_table`/`chart`/`carousel`/`template`): payload 를
 *   해당 presentation node 의 zod schema 로 validate → defaults overlay →
 *   1MB cap → ConversationTurn top-level `presentations[]` 에 push → tool_result
 *   `{ok:true}` 스텁 회신. round-trip 불필요.
 *
 * - `render_form` (interactive): 위와 동일하게 schema validate + defaults overlay
 *   까지 수행한 뒤, blockingFormRender 신호를 handler 에 넘긴다. handler 가
 *   `status: 'waiting_for_input'` + `interactionType: 'ai_form_render'` 흐름으로
 *   진입.
 *
 * - Schema 위반·1MB cap 초과: tool_result 에 error 회신. handler 가 재시도 1회
 *   카운트 관리 (`presentationCall.status === 'schema_violation'`), 초과 시
 *   silent drop (`status: 'dropped'`).
 */

/** Per-tool zod schema map — single source of truth for tool parameter shape. */
const SCHEMA_BY_TYPE: Record<PresentationType, z.ZodTypeAny> = {
  table: tableNodeConfigSchema,
  chart: chartConfigSchema,
  carousel: carouselNodeConfigSchema,
  template: templateNodeConfigSchema,
  form: formNodeConfigSchema,
};

/** Default LLM-facing descriptions per spec §10.2 (override via `description` config).
 *
 * 각 항목은 호출에 필요한 **필수 필드** 를 명시한다 — 사용자 보고 회귀: LLM 이
 * render_carousel 을 items 없이 호출해 frontend 가 "No items" 만 표시했다.
 * 도구 description 은 LLM 에게 직접 노출되는 schema 보조 가이드이므로 여기서
 * 명시적으로 알려야 한다 (system prompt 와 별도로 도구별 inline 안내).
 */
const DEFAULT_DESCRIPTIONS: Record<PresentationType, string> = {
  table:
    '표 형태로 정형 데이터를 표시. **rows (Array<Object>) 와 columns (Array<{field,label}>) 가 필수** — 모두 채워서 호출. 비교·집계 결과 공유에 적합.',
  chart: `차트 (bar/line/area/pie/donut) 로 데이터를 시각화. **chartType + data 가 필수**. data 는 \`${CHART_DATA_SHAPE}\` 배열 — 포인트마다 x(카테고리)·y(값)를 넣고, 여러 시리즈는 포인트마다 series(시리즈 이름 문자열)로 구분한다(pie/donut 은 series 없이). 시계열·분포·비율 표현에 적합.`,
  carousel:
    '카드 슬라이드 모음. **mode="static" + items (Array<{title, description?, image?, buttons?}>) 가 필수** — 한 카드라도 비우지 말 것. mode=dynamic 은 데이터 바인딩 워크플로 전용이라 LLM 직접 호출에는 사용 금지. 추천 항목·상품 카드 카탈로그에 적합.',
  template:
    '사용자 정의 HTML/Markdown/Text 템플릿 렌더링. **content (HTML/Markdown 본문 문자열) 가 필수**. 정형화된 안내문·요약 카드 작성에 적합.',
  form: '사용자에게 입력 폼을 표시하고 제출을 대기. **fields (Array<{name, type, label, ...}>) 가 필수**. 추가 정보 수집·승인 요청 등 사용자 응답이 필요한 경우.',
};

/** 1MB cap — mirrors PRESENTATION_MAX_BYTES used by presentation handlers. */
const PRESENTATION_MAX_BYTES = 1024 * 1024;

/**
 * Single source for the `render_` prefix string. Used by `renderToolName`,
 * `typeFromToolName`, and `matches` to keep the three call sites in sync.
 */
const RENDER_TOOL_PREFIX = 'render_';

/** 표시 도구(`render_*`)의 이름인가 */
export function isRenderToolName(name: string): boolean {
  return name.startsWith(RENDER_TOOL_PREFIX);
}

interface PresentationToolDef {
  type: PresentationType;
  description?: string;
  defaults?: Record<string, unknown>;
}

/** `render_<type>` (e.g. `render_table`). type 단어 그대로 — sanitize 불필요. */
export function renderToolName(type: PresentationType): string {
  return `${RENDER_TOOL_PREFIX}${type}`;
}

/** Extract presentation type from a `render_<type>` tool name. */
function typeFromToolName(name: string): PresentationType | null {
  if (!isRenderToolName(name)) return null;
  const suffix = name.slice(RENDER_TOOL_PREFIX.length) as PresentationType;
  return SCHEMA_BY_TYPE[suffix] ? suffix : null;
}

/** Compute the JSON Schema for a presentation type. Pure — no caching here.
 *  Caching is per-instance on RenderToolProvider (see `jsonSchemaCache` field). */
function buildJsonSchemaFor(type: PresentationType): Record<string, unknown> {
  return z.toJSONSchema(SCHEMA_BY_TYPE[type]);
}

/**
 * Deep-merge with **defaults precedence** (defaults override LLM payload):
 *  - Object → recursive merge, defaults value wins on key collision.
 *  - Array → defaults replaces LLM array entirely (no concat, no element merge).
 *  - Primitive → defaults wins if set.
 *
 * spec/4-nodes/6-presentation/0-common.md §10.3.
 */
export function overlayDefaults(
  llmPayload: unknown,
  defaults: unknown,
): unknown {
  if (defaults === undefined || defaults === null) return llmPayload;
  if (Array.isArray(defaults)) return defaults; // replace
  if (
    defaults !== null &&
    typeof defaults === 'object' &&
    llmPayload !== null &&
    typeof llmPayload === 'object' &&
    !Array.isArray(llmPayload)
  ) {
    const out: Record<string, unknown> = {
      ...(llmPayload as Record<string, unknown>),
    };
    for (const [key, value] of Object.entries(
      defaults as Record<string, unknown>,
    )) {
      out[key] = overlayDefaults(out[key], value);
    }
    return out;
  }
  // Primitive defaults always win when set.
  return defaults;
}

function safeJsonParse(
  raw: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  if (!raw) return { ok: false, error: 'empty arguments' };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Semantic-level gate for render_* payloads after zod validation passes.
 *
 * zod schema 의 `default([])` 는 워크플로 노드 (사용자가 GUI 에서 단계적으로
 * 채우는) 의 빈 초기 상태를 허용하지만, AI Agent 도구 호출은 한 turn 에 완성
 * 페이로드를 보내야 한다. carousel mode=static + items=[] 같은 빈 호출이 통과
 * 되면 frontend 가 "No items" 만 표시 → 사용자 경험 깨짐.
 *
 * 본 함수는 schema 통과 후 추가 도구별 의미 검증을 수행. 실패 시 schema
 * violation 으로 LLM 에 재시도 신호 → LLM 이 완성 payload 로 재호출.
 *
 * SoT: spec/4-nodes/3-ai/1-ai-agent.md §4.1 "도구 호출 시 필수 필드".
 */
function checkRenderToolSemanticIssues(
  type: PresentationType,
  payload: Record<string, unknown>,
): string[] {
  const issues: string[] = [];
  switch (type) {
    case 'carousel': {
      const mode = payload.mode as string | undefined;
      const items = payload.items as unknown[] | undefined;
      if (mode === 'dynamic') {
        issues.push(
          `carousel mode='dynamic' is reserved for workflow data binding; ` +
            `LLM must call with mode='static' and a populated items[] array`,
        );
      }
      if (!Array.isArray(items) || items.length === 0) {
        issues.push(
          `carousel.items must be a non-empty array of card objects ` +
            `({title, description?, image?, buttons?})`,
        );
      }
      break;
    }
    case 'table': {
      const rows = payload.rows as unknown[] | undefined;
      const columns = payload.columns as unknown[] | undefined;
      if (!Array.isArray(rows) || rows.length === 0) {
        issues.push('table.rows must be a non-empty array of row objects');
      }
      if (!Array.isArray(columns) || columns.length === 0) {
        issues.push(
          'table.columns must be a non-empty array of {field,label} objects',
        );
      }
      break;
    }
    case 'template': {
      const content = payload.content as string | undefined;
      if (!content || typeof content !== 'string' || content.trim() === '') {
        issues.push('template.content must be a non-empty string');
      } else if (content.length > TEMPLATE_MAX_LENGTH) {
        // The tool's body key is `content`, so the schema's `template` limit
        // does not cover it (REQ-TEMPLATE-020).
        issues.push(`template.content: ${TEMPLATE_TOO_LONG_MESSAGE}`);
      }
      break;
    }
    case 'form': {
      const fields = payload.fields as unknown[] | undefined;
      if (!Array.isArray(fields) || fields.length === 0) {
        issues.push('form.fields must be a non-empty array of field defs');
      }
      break;
    }
    case 'chart': {
      // `data` 는 `chartConfigSchema` 밖이라 zod 검증을 받지 않는다. 모양
      // CHART_DATA_SHAPE 는 DEFAULT_DESCRIPTIONS.chart 문구가 LLM 에 주는
      // 계약이고, 여기서는 최소 모양만 본다(CLE-NODE-CHART 「표시 도구 페이로드」
      // REQ-CHART-021): 배열이 아니거나, 항목이 있는데 객체 항목이 하나도 없으면
      // 위반이다. 빈 배열은 받는다. 일부 항목만 객체가 아니면 받고 렌더러가 그
      // 항목을 건너뛴다.
      const data = payload.data;
      if (!Array.isArray(data)) {
        issues.push(
          `chart.data must be an array of point objects shaped ${CHART_DATA_SHAPE}`,
        );
      } else if (data.length > 0 && !data.some(isChartPointObject)) {
        issues.push(
          `chart.data must contain at least one point object shaped ` +
            `${CHART_DATA_SHAPE}; every item was a primitive, null or array`,
        );
      }
      break;
    }
  }
  return issues;
}

/** `render_chart` 의 `data` 항목이 포인트 객체인지 — 배열 · `null` 은 객체로 치지 않는다. */
function isChartPointObject(item: unknown): boolean {
  return typeof item === 'object' && item !== null && !Array.isArray(item);
}

/**
 * Build a uniform `AgentToolResult` for schema-violation / hallucination /
 * single-turn render_form drop branches — these 5 paths share the same shape
 * (tool_result error content + presentationCall + presentationSchemaViolation).
 * Centralised here so the `execute` method stays narrow.
 */
function makeSchemaViolationResult(
  call: ToolCall,
  issues: string[],
): AgentToolResult {
  return {
    toolCallId: call.id,
    content: JSON.stringify({ error: 'INVALID_PAYLOAD', issues }),
    status: 'error',
    presentationCall: {
      toolName: call.name,
      toolCallId: call.id,
      status: 'schema_violation',
    },
    presentationSchemaViolation: {
      toolName: call.name,
      toolCallId: call.id,
      issues,
      attempts: 1,
    },
  };
}

function approxByteSize(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value ?? null));
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

/**
 * 가장 큰 length k ≤ totalCount 중 `payloadWithLength(k)` 의 byte 가 cap
 * 이하가 되는 값을 이진 탐색으로 찾는다. tail-pop 의 O(n) JSON.stringify 호출을
 * O(log n) 로 줄인다 (ai-review SUMMARY #7 — performance).
 *
 * Invariant: `payloadWithLength(0)` 은 항상 cap 이하라고 가정 (배열만 비우면
 * 본문 metadata 만 남음). 그래서 lo=0 으로 시작해도 안전.
 */
function binarySearchFittingLength(
  totalCount: number,
  payloadWithLength: (k: number) => Record<string, unknown>,
  cap: number,
): number {
  let lo = 0;
  let hi = totalCount;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const bytes = approxByteSize(payloadWithLength(mid));
    if (bytes <= cap) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

/**
 * Apply 1MB tail-truncate for `carousel.items` / `table.rows`. Returns updated
 * payload + truncation metadata (only set when truncation happened).
 *
 * 이진 탐색으로 fitting length 를 찾으므로, 2,000행짜리 payload 라도
 * `JSON.stringify` 호출은 O(log n) = ~11회로 끝난다 (ai-review SUMMARY #7).
 */
function applyOneMbCap(
  type: PresentationType,
  payload: Record<string, unknown>,
): {
  payload: Record<string, unknown>;
  truncation?: PresentationPayload['truncation'];
} {
  const bytes = approxByteSize(payload);
  if (bytes <= PRESENTATION_MAX_BYTES) return { payload };

  const arrayKey: 'items' | 'rows' | null =
    type === 'carousel' ? 'items' : type === 'table' ? 'rows' : null;

  if (!arrayKey) {
    // chart / template / form — no array element to truncate. Caller treats
    // this as a schema violation (oversized single payload).
    return { payload };
  }

  const rawArray = payload[arrayKey];
  if (!Array.isArray(rawArray)) return { payload };

  const totalCount = rawArray.length;
  const fittingLength = binarySearchFittingLength(
    totalCount,
    (k) => ({ ...payload, [arrayKey]: rawArray.slice(0, k) }),
    PRESENTATION_MAX_BYTES,
  );
  const truncated = rawArray.slice(0, fittingLength);
  const wasTruncated = truncated.length < totalCount;

  if (arrayKey === 'items') {
    return {
      payload: { ...payload, items: truncated },
      truncation: {
        itemsTruncated: wasTruncated,
        itemsTotalCount: totalCount,
      },
    };
  }
  return {
    payload: { ...payload, rows: truncated },
    truncation: {
      rowsTruncated: wasTruncated,
      rowsTotalCount: totalCount,
    },
  };
}

/**
 * spec/4-nodes/6-presentation/0-common.md §10.5 step 3 — `button.id` UUID v4
 * backfill. Apply after validate → defaults overlay → 1MB cap so the
 * canonical "id: UUID v4 자동 생성, 불변" rule from §1 holds in LLM tool
 * mode too (`buttonDefSchema.id` is optional, so LLM payloads almost always
 * land here with `id: undefined`).
 *
 * Distinct from `normalizeNodeButtonIds()` in `nodes/core/button-slug.util.ts`
 * (label → slug for graph node bodies); the explicit name keeps reviewers
 * and future implementers from reaching for the wrong helper.
 *
 * Side-effect-free — returns a new payload reference only when at least one
 * button array was rewritten. Existing user-supplied ids are preserved.
 *
 * @param type - Presentation type; `'form'` returns early (no button concept).
 * @param payload - Validated, overlaid, cap-applied payload object.
 * @returns New payload reference with all missing `button.id` fields filled
 *          with UUID v4. Returns the original reference unchanged for `form`.
 */
export function backfillButtonUuids(
  type: PresentationType,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (type === 'form') return payload;

  const fillButtons = (arr: unknown): unknown => {
    if (!Array.isArray(arr)) return arr;
    // `Array.isArray` 는 `unknown` 을 `unknown[]` 이 아니라 `any[]` 로 좁힌다(TS 특성).
    // 원소를 `unknown` 으로 받아 그 `any` 가 아래 return 으로 새지 않게 한다.
    return arr.map((b: unknown) => {
      if (
        b !== null &&
        typeof b === 'object' &&
        (b as Record<string, unknown>).id == null
      ) {
        return { ...(b as Record<string, unknown>), id: randomUUID() };
      }
      return b;
    });
  };

  let out: Record<string, unknown> = payload;
  if (Array.isArray((out as { buttons?: unknown }).buttons)) {
    out = { ...out, buttons: fillButtons(out.buttons) };
  }

  if (type === 'carousel') {
    if (Array.isArray((out as { items?: unknown }).items)) {
      out = {
        ...out,
        items: (out as { items: unknown[] }).items.map((item) => {
          if (
            item !== null &&
            typeof item === 'object' &&
            Array.isArray((item as Record<string, unknown>).buttons)
          ) {
            return {
              ...(item as Record<string, unknown>),
              buttons: fillButtons((item as Record<string, unknown>).buttons),
            };
          }
          return item;
        }),
      };
    }
    if (Array.isArray((out as { itemButtons?: unknown }).itemButtons)) {
      out = { ...out, itemButtons: fillButtons(out.itemButtons) };
    }
  }

  return out;
}

/**
 * spec/4-nodes/6-presentation/0-common.md §10.5 step 4 — `render_form` 도구의
 * `fields[].options[].value` 가 빈 문자열·null·undefined 일 때 결정적 fallback
 * (`opt-{fieldIdx}-{optIdx}`) 으로 채운다. 다음 문제를 차단:
 *
 * 1. **placeholder collision** — frontend `<option value="">Select...</option>`
 *    placeholder 와 LLM 이 emit 한 빈-value 옵션이 DOM 상 동일 → 클릭해도
 *    시각적으로 placeholder 가 유지됨 (사용자 보고: "select 선택 후 초기값으로
 *    돌아감", 2026-05-23).
 * 2. **option 간 충돌** — 모든 옵션의 value 가 동일 (`""`) 이면 어느 옵션을
 *    골랐는지 frontend·LLM 모두 식별 불가.
 *
 * UUID 가 아닌 결정적 값 (`opt-{fieldIdx}-{optIdx}`) 인 이유는 LLM 이 다음 turn
 * 에서 submitted value 를 보고 원래 option 정의 배열의 어느 인덱스인지 의미
 * 기반으로 매핑할 수 있어야 하기 때문 (§Rationale "form option value backfill").
 * `backfillButtonUuids` (UUID v4) 와 평행하지만 형식이 다른 결정의 근거.
 *
 * Side-effect-free — 적어도 하나의 옵션이 갱신될 때만 새 payload 참조를 반환.
 * LLM 이 제공한 non-empty value (string / number / boolean / object) 는 그대로
 * 보존 — type drift 정합화는 frontend 가 `String(value) === String(opt.value)`
 * coerce 로 처리 (4-layer SSOT alignment, §Rationale).
 *
 * @param type - Presentation type; `'form'` 외에는 early-return.
 * @param payload - Validated, overlaid, cap-applied payload object.
 * @returns 새 payload 참조 — 적어도 하나의 옵션이 갱신되면. 아니면 원본 그대로.
 */
export function backfillFormOptionValues(
  type: PresentationType,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (type !== 'form') return payload;

  const fields = (payload as { fields?: unknown }).fields;
  if (!Array.isArray(fields)) return payload;

  let anyChanged = false;
  // 원소 타입 `unknown` 명시 — `Array.isArray` 가 좁혀 준 `any[]` 의 `any` 차단.
  const newFields = fields.map((field: unknown, fieldIdx) => {
    if (field === null || typeof field !== 'object') return field;
    const f = field as Record<string, unknown>;
    const options = f.options;
    if (!Array.isArray(options)) return field;

    let optsChanged = false;
    const newOptions = options.map((opt: unknown, optIdx) => {
      if (opt === null || typeof opt !== 'object') return opt;
      const o = opt as Record<string, unknown>;
      const v = o.value;
      // Empty string / null / undefined → backfill needed.
      // Non-empty string / number / boolean / object → keep as-is.
      const needsBackfill =
        v === undefined ||
        v === null ||
        (typeof v === 'string' && v.length === 0);
      if (!needsBackfill) return opt;
      optsChanged = true;
      return { ...o, value: `opt-${fieldIdx}-${optIdx}` };
    });

    if (!optsChanged) return field;
    anyChanged = true;
    return { ...f, options: newOptions };
  });

  return anyChanged ? { ...payload, fields: newFields } : payload;
}

export class RenderToolProvider implements AgentToolProvider {
  readonly key = 'render';
  private static readonly logger = new Logger('RenderToolProvider');

  /**
   * Per-instance JSON Schema cache. Module-level cache previously caused test
   * isolation concerns and was visible mutable state outside the class.
   */
  private readonly jsonSchemaCache: Partial<
    Record<PresentationType, Record<string, unknown>>
  > = {};

  private getJsonSchemaFor(type: PresentationType): Record<string, unknown> {
    const cached = this.jsonSchemaCache[type];
    if (cached) return cached;
    const built = buildJsonSchemaFor(type);
    this.jsonSchemaCache[type] = built;
    return built;
  }

  /**
   * Per-executionId render call ledger. Tracks how many times each
   * `render_*` type has been successfully rendered in the current execution
   * scope, so we can stop the LLM from looping ("ok:true 받고도 사용자에게
   * 보였는지 확신 못 해 같은 도구 재호출" 패턴 — 사용자 보고: 동일 turn
   * 안 render_carousel 6회 호출 회귀). Cleared in {@link cleanup}.
   *
   * Limit is generous (4) — legitimate use cases like "render a table then
   * a chart of the same dataset" are not blocked; the cap targets visible
   * runaway loops only.
   */
  private readonly callsByExec: Map<
    string,
    Partial<Record<PresentationType, number>>
  > = new Map();

  private static readonly RENDER_CALL_SOFT_CAP = 4;

  private bumpCallCounter(
    executionId: string | undefined,
    type: PresentationType,
  ): number {
    const key = executionId ?? '__no_exec__';
    let bucket = this.callsByExec.get(key);
    if (!bucket) {
      bucket = {};
      this.callsByExec.set(key, bucket);
    }
    const next = (bucket[type] ?? 0) + 1;
    bucket[type] = next;
    return next;
  }

  matches(toolName: string): boolean {
    return isRenderToolName(toolName);
  }

  // AgentToolProvider interface forces an async return shape; this provider
  // is intentionally synchronous (no I/O), so disable the eslint require-await
  // rule rather than fabricate an await.
  // eslint-disable-next-line @typescript-eslint/require-await
  async buildTools(ctx: ProviderBuildCtx): Promise<ToolDef[]> {
    const tools = (ctx.config.presentationTools as PresentationToolDef[]) || [];
    if (tools.length === 0) return [];

    // Defend against partial config that didn't go through zod parse —
    // e.g. user opened the AI Agent settings panel, added a presentation
    // tool row via the field-array widget, and the engine fetched config
    // before they picked a `type` from the dropdown. Without this guard,
    // SCHEMA_BY_TYPE[undefined] is undefined and `z.toJSONSchema(undefined)`
    // throws `Cannot use 'in' operator to search for '_idmap' in undefined`,
    // which surfaces as `Provider "render" buildTools failed` and prevents
    // the whole AI Agent turn from running.
    const out: ToolDef[] = [];
    for (const def of tools) {
      const type = def?.type as PresentationType | undefined;
      if (!type || !(type in SCHEMA_BY_TYPE)) {
        RenderToolProvider.logger.warn(
          `Skipping presentation tool with invalid/missing type: ${JSON.stringify(def?.type)}`,
        );
        continue;
      }
      const description = def.description?.trim() || DEFAULT_DESCRIPTIONS[type];
      out.push({
        name: renderToolName(type),
        description,
        parameters: this.getJsonSchemaFor(type),
      });
    }
    return out;
  }

  // Same rationale as buildTools — synchronous validation/overlay/cap path.
  // eslint-disable-next-line @typescript-eslint/require-await
  async execute(
    call: ToolCall,
    ctx: ProviderExecCtx,
  ): Promise<AgentToolResult> {
    const type = typeFromToolName(call.name);
    if (!type) {
      return {
        toolCallId: call.id,
        content: JSON.stringify({ error: 'UNKNOWN_TOOL' }),
        status: 'error',
        error: `Unknown render_* tool: ${call.name}`,
      };
    }

    const tools = (ctx.config.presentationTools as PresentationToolDef[]) || [];
    const toolDef = tools.find((t) => t.type === type);
    if (!toolDef) {
      // LLM hallucinated a tool that wasn't registered — treat as schema violation
      // so handler escalates to silent drop after retry budget.
      return makeSchemaViolationResult(call, [
        `Tool '${call.name}' is not registered in presentationTools`,
      ]);
    }

    // Single-turn mode rejects render_form per spec §6.1.d.ii (silent drop).
    const isSingleTurn =
      (ctx.config.mode as string | undefined) === 'single_turn';
    if (type === 'form' && isSingleTurn) {
      return makeSchemaViolationResult(call, [
        'render_form is not allowed in single_turn mode',
      ]);
    }

    const parsed = safeJsonParse(call.arguments);
    if (!parsed.ok) {
      return makeSchemaViolationResult(call, [
        `Invalid JSON arguments: ${parsed.error}`,
      ]);
    }

    // Defaults overlay first — LLM payload ∪ defaults with defaults winning.
    // Validate the merged payload (defaults may complete required fields).
    const merged = overlayDefaults(parsed.value, toolDef.defaults) as Record<
      string,
      unknown
    >;

    const validateResult = SCHEMA_BY_TYPE[type].safeParse(merged);
    if (!validateResult.success) {
      const issues = validateResult.error.issues.map(
        (i) => `${i.path.join('.') || '(root)'}: ${i.message}`,
      );
      return makeSchemaViolationResult(call, issues);
    }

    const validatedPayload = validateResult.data as Record<string, unknown>;

    // Render-tool semantic gate (spec §4.1) — schema 의 `default([])` 는 워크플로
    // 노드의 빈 초기 상태를 위한 것이지만, AI Agent 도구 호출에서는 빈 페이로드
    // (items / rows / content / fields 가 empty) 가 사용자에게 "No items" 같은
    // 빈 카드만 보이게 한다. LLM 에 schema violation 으로 재시도 신호를 보내
    // payload 완성 후 재호출하도록 유도. carousel 은 mode=dynamic 까지 reject.
    const semanticIssues = checkRenderToolSemanticIssues(
      type,
      validatedPayload,
    );
    if (semanticIssues.length > 0) {
      return makeSchemaViolationResult(call, semanticIssues);
    }
    const capped = applyOneMbCap(type, validatedPayload);
    const cappedBytes = approxByteSize(capped.payload);

    // For chart/template/form, oversize is unrecoverable — return as schema violation.
    if (
      cappedBytes > PRESENTATION_MAX_BYTES &&
      (type === 'chart' || type === 'template' || type === 'form')
    ) {
      return makeSchemaViolationResult(call, [
        `Payload exceeds 1MB cap (${cappedBytes} bytes) — no truncatable array`,
      ]);
    }

    // spec/4-nodes/6-presentation/0-common.md §10.5 step 3 + step 4 — after
    // cap, backfill the LLM-emitted payload's silent-collision fields:
    //   step 3: button.id (UUID v4) — display-only types, no-op for form
    //   step 4: form fields[].options[].value (deterministic opt-{f}-{o}) —
    //           form only, no-op for others
    // Both helpers are type-guarded early-return for the opposite kind, so
    // composing them is order-insensitive and idempotent.
    const normalisedPayload = backfillFormOptionValues(
      type,
      backfillButtonUuids(type, capped.payload),
    );

    if (type === 'form') {
      // Interactive: signal handler to enter waiting_for_input.
      // spec/4-nodes/3-ai/1-ai-agent.md §6.1.d.ii + §12.5 — form payload 도
      // ai_assistant ConversationTurn 의 top-level `presentations[]` 에 push
      // 한다. frontend 의 `AssistantPresentationsBlock` 이 timeline 인라인으로
      // 활성 form 을 렌더하려면 (active vs submitted predicate 가 toolCallId
      // 매칭으로 분기) payload 본문이 thread snapshot 에 들어와야 한다.
      // `blockingFormRender` 는 별도 신호 — waiting_for_input 진입 + UI 가
      // 어떤 toolCallId 가 pending 인지 식별하는 root identifier (frontend 의
      // `selectPendingFormToolCallId` selector).
      const payload: PresentationPayload = {
        type,
        toolCallId: call.id,
        renderedAt: new Date().toISOString(),
        payload: normalisedPayload,
        ...(capped.truncation ? { truncation: capped.truncation } : {}),
      };
      return {
        toolCallId: call.id,
        // Stub content — handler replaces this when user submits the form.
        content: JSON.stringify({ ok: true, pending: 'form_submission' }),
        status: 'success',
        blockingFormRender: {
          toolCallId: call.id,
          formConfig: normalisedPayload,
        },
        presentationPayload: payload,
        presentationCall: {
          toolName: call.name,
          toolCallId: call.id,
          status: 'form_pending',
          bytes: cappedBytes,
        },
      };
    }

    // Per-exec dedup gate — see callsByExec field doc.
    const renderedCount = this.bumpCallCounter(ctx.executionId, type);
    if (renderedCount > RenderToolProvider.RENDER_CALL_SOFT_CAP) {
      return makeSchemaViolationResult(call, [
        `render_${type} has been called ${renderedCount} times this execution; ` +
          `the user already sees the previously rendered ${type}(s). ` +
          `Stop calling render_${type} and respond with a closing message instead.`,
      ]);
    }

    // Display-only — push to assistant turn's presentations[].
    const payload: PresentationPayload = {
      type,
      toolCallId: call.id,
      renderedAt: new Date().toISOString(),
      payload: normalisedPayload,
      ...(capped.truncation ? { truncation: capped.truncation } : {}),
    };

    // Rich tool_result content — LLM 이 받는 메시지에 "사용자 화면에 무엇이
    // 표시됐는지" 를 명시. minimal `{ok:true}` 만 받으면 LLM 이 "표시 여부
    // 불확실 → 다시 호출" 패턴으로 무한 retry (사용자 보고 회귀). 명시적
    // 안내로 retry 차단 + 다음 행동 (텍스트 마무리) 유도.
    const successContent = {
      ok: true,
      rendered: true,
      type,
      message:
        `A ${type} card has been displayed to the user inline with this turn. ` +
        `Do NOT call render_${type} again for the same content. ` +
        `Continue with a closing text reply (e.g. asking which option the user wants) ` +
        `or wait for the user's next message.`,
      ...(capped.truncation
        ? {
            truncation: capped.truncation,
            note: 'Payload was truncated to fit the 1MB cap. Consider sending fewer items if completeness matters.',
          }
        : {}),
    };

    return {
      toolCallId: call.id,
      content: JSON.stringify(successContent),
      status: 'success',
      presentationPayload: payload,
      presentationCall: {
        toolName: call.name,
        toolCallId: call.id,
        status: 'rendered',
        bytes: cappedBytes,
      },
    };
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async cleanup(ctx: { executionId?: string }): Promise<void> {
    if (ctx.executionId) {
      this.callsByExec.delete(ctx.executionId);
      return;
    }
    this.callsByExec.clear();
  }
}
