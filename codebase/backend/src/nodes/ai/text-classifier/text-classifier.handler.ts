import {
  NodeHandler,
  NodeHandlerOutput,
  ExecutionContext,
  ValidationResult,
} from '../../core/node-handler.interface';
import { evaluateMetadataBlockingErrors } from '../../core/metadata-validation';
import { resolveStablePortId } from '../../core/port-id.util';
import { LlmService, isLlmRateLimit } from '../../../modules/llm/llm.service';
import {
  incompleteReplyError,
  isIncompleteReply,
} from '../../../modules/llm/incomplete-reply';
import { APPLY_MODEL_DEFAULTS } from '../../../modules/llm/model-default-params';
import { extractRetryAfterMs } from '../../../shared/utils/retry-after';
import { retryAfterSecOf } from '../shared/retry-after-sec';
import { ChatResult } from '../../../modules/llm/interfaces/llm-client.interface';
import { truncateForErrorDetails } from '../../core/error-codes';
import { textClassifierNodeMetadata } from './text-classifier.schema';
import { buildSystemContextPrefixFromContext } from '../shared/system-context-prefix';
import { injectConversationContext } from '../shared/conversation-context-injection';
import { rethrowIfNodeCancelled } from '../shared/llm-cancellation';
import type { ChatMessage } from '../../../modules/llm/interfaces/llm-client.interface';
import type { ThreadHolder } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';

interface Category {
  id?: string;
  name: string;
  description: string;
  examples?: string[];
}

/**
 * Applies `resolveStablePortId` to each category so handler routing uses the
 * exact same id the workflow-assistant resolver publishes. `class_${i}`
 * fallback covers legacy workflows whose categories had no id and inputs that
 * fail the slug regex (defense-in-depth — schema bypass paths).
 */
function buildCategoryPortIds(categories: Category[]): string[] {
  return categories.map((c, i) => resolveStablePortId(c.id, `class_${i}`));
}

/**
 * 텍스트 분류기의 설정 에코. 모든 출력이 이 함수를 쓴다(CLE-NODE-OUTPUT-ECHO 「명시 나열」 규칙 4). 작성자가 저장한 원본 값을 싣고
 * 설정하지 않은 필드도 키를 둔다. `multiLabel` 은 기본값을 채운다. 스키마에 필드를 더하면 여기에도 더한다.
 *
 * @param raw 저장된 노드 설정
 */
export function buildTextClassifierConfigEcho(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  return {
    llmConfigId: raw.llmConfigId,
    model: raw.model,
    inputField: raw.inputField,
    categories: raw.categories,
    instructions: raw.instructions,
    includeConfidence: raw.includeConfidence,
    includeEvidence: raw.includeEvidence,
    multiLabel: raw.multiLabel ?? false,
    contextScope: raw.contextScope,
    contextScopeN: raw.contextScopeN,
    contextInjectionMode: raw.contextInjectionMode,
    includeToolTurns: raw.includeToolTurns,
    excludeFromConversationThread: raw.excludeFromConversationThread,
    includeSystemContext: raw.includeSystemContext,
    systemContextSections: raw.systemContextSections,
  };
}

export class TextClassifierHandler implements NodeHandler {
  metadata = textClassifierNodeMetadata;

  constructor(
    private readonly llmService: LlmService,
    /**
     * Optional. When provided, the handler pushes the final assistant turn
     * (single-label: category name; multi-label: matched category names
     * comma-joined) into the workflow ConversationThread per
     * spec/conventions/conversation-thread.md §1.4 + §2.3 v2 — so a
     * downstream AI Agent with `contextScope` can read the classifier's
     * decision. Test fixtures may omit this; the helper degrades to no-op.
     */
    private readonly conversationThreadService?: import('../../../modules/execution-engine/conversation-thread/conversation-thread.service').ConversationThreadService,
  ) {}

  /**
   * Push the classifier's final result as an `ai_assistant` turn (spec §1.4
   * — single-label: `category` value, multi-label:
   * `categories.map(c => c.name).join(', ')`). No-op when the service is
   * absent (legacy test path) or when the node opts out via
   * `excludeFromConversationThread`.
   */
  private pushClassifierTurn(
    context: ExecutionContext,
    config: Record<string, unknown>,
    text: string,
  ): void {
    if (!this.conversationThreadService) return;
    const id = context.nodeId ?? '';
    this.conversationThreadService.appendAiAssistantMessage(context, {
      node: {
        id,
        label: id,
        type: 'text_classifier',
        config: context.rawConfig ?? config,
      },
      content: text,
    });
  }

  static readonly NONE_SENTINEL = '__none__';

  validate(config: Record<string, unknown>): ValidationResult {
    // Schema SSOT (warningRules + validateConfig) covers no-llm-provider,
    // no-categories, no-input-field, per-category name + reserved-name
    // collision.
    const errors = evaluateMetadataBlockingErrors(this.metadata, config);
    return { valid: errors.length === 0, errors };
  }

  async execute(
    input: unknown,
    config: Record<string, unknown>,
    context: ExecutionContext,
  ): Promise<NodeHandlerOutput> {
    // CONVENTIONS Principle 2 — meta.durationMs 는 핸들러 책임. execute()
    // 진입 직후 stamp 하여 resolveConfig·프롬프트 빌드까지 포함한 전체 소요
    // 시간을 측정 (성공/에러/fallback 모든 경로 동일 기준).
    const executeStartedAt = Date.now();
    const llmConfigId = config.llmConfigId as string | undefined;
    const model = config.model as string | undefined;
    const inputField = config.inputField as string;
    const categories = config.categories as Category[];
    const instructions = (config.instructions as string) || '';
    const includeConfidence = (config.includeConfidence as boolean) ?? false;
    const includeEvidence = (config.includeEvidence as boolean) ?? false;
    const multiLabel = (config.multiLabel as boolean) ?? false;

    // 앞에서 읽은 값은 평가된 값이라 원본 설정(`{{ … }}` 보존)을 따로 에코한다.
    const configEcho = buildTextClassifierConfigEcho(
      context.rawConfig ?? config,
    );

    const workspaceId = (context.variables?.__workspaceId as string) || '';
    const llmConfig = await this.llmService.resolveConfig(
      llmConfigId,
      workspaceId,
    );

    const categoryList = categories
      .map((c, i) => {
        let desc = `${i + 1}. "${c.name}"`;
        if (c.description) desc += `: ${c.description}`;
        if (c.examples?.length)
          desc += `\n   Examples: ${c.examples.join(', ')}`;
        return desc;
      })
      .join('\n');

    const categoryNames = categories.map((c) => c.name);

    const { systemPrompt, jsonSchema } = multiLabel
      ? this.buildMultiLabelPrompt(
          categoryList,
          categoryNames,
          instructions,
          includeConfidence,
          includeEvidence,
        )
      : this.buildSingleLabelPrompt(
          categoryList,
          categoryNames,
          instructions,
          includeConfidence,
          includeEvidence,
        );

    // System Context Prefix — spec/4-nodes/3-ai/0-common.md §11.4 ordering [1].
    const systemContextPrefix = buildSystemContextPrefixFromContext({
      context,
      config,
      now: new Date(),
    });
    const finalSystemPrompt = systemContextPrefix + systemPrompt;

    // Conversation Context 자동 주입 (spec/4-nodes/3-ai/0-common.md §10) —
    // `contextScope ≠ none` 이면 ConversationThread (자기 노드 turn 제외) 를
    // LLM 호출 직전 messages/systemPrompt 에 주입한다. 공유 유틸 (3 노드 공통).
    // service 미주입(legacy 테스트) / scope=none(default) 면 noop — 기존 동작 불변.
    const baseMessages: ChatMessage[] = [
      { role: 'system', content: finalSystemPrompt },
      { role: 'user', content: inputField },
    ];
    const injected = injectConversationContext<ThreadHolder>({
      reader: this.conversationThreadService,
      target: context,
      selfNodeId: context.nodeId ?? '',
      config,
      messages: baseMessages,
      finalSystemPrompt,
    });

    // system_text 모드에서도 injected.finalSystemPrompt 는 별도로 쓰지 않는다 —
    // injectConversationContext 가 messages[0](system) 의 content 를 이미 동일하게
    // 갱신하므로 injected.messages 만 LLM 으로 넘기면 충분 (두 표면 동기화됨).
    let result: ChatResult;
    const requestPayload = {
      model: model || llmConfig.defaultModel,
      messages: injected.messages,
      responseFormat: 'json' as const,
      jsonSchema,
    };
    const callStartedAt = Date.now();
    try {
      result = await this.llmService.chat(
        llmConfig,
        requestPayload,
        // [Spec 7-llm-usage §1.3] LlmCallContext — workflowId/executionId/nodeExecutionId 전달로
        // llm_usage_log 의 해당 컬럼이 NULL 이 되는 attribution 갭 해소 (WARNING#5).
        {
          workflowId: context.workflowId,
          executionId: context.executionId,
          nodeExecutionId: context.nodeExecutionId,
        },
        {
          signal: context.abortSignal,
          ...APPLY_MODEL_DEFAULTS,
        },
      );
    } catch (err) {
      // 노드 취소는 error 포트로 보내지 않고 AbortError 로 엔진에 넘긴다(노드 취소 규칙 3).
      rethrowIfNodeCancelled(err, context.abortSignal);
      const message = err instanceof Error ? err.message : String(err);
      // CONVENTIONS §7 — truncate originalInput in the error envelope so long
      // user prompts / PII don't land full-length in `output.error.details`.
      // D6 (2026-05-17) — 정상 (`output.result.originalInput`) / 에러
      // (`output.error.details.originalInput`) 모두 단일 경로로 통일.
      // 종전 top-level `output.originalInput` (full) 은 폐기 — error 시
      // truncated 버전 (500 char cap) 만 surface 한다.
      const truncatedInput = truncateForErrorDetails(inputField, 500);
      // CONVENTIONS Principle 2 — meta carries execution metrics in every
      // case (success / fallback / error). Token fields are 0-defaulted on
      // error so `$node[X].meta.{inputTokens,outputTokens,totalTokens}`
      // expressions stay numeric and don't fall through to `undefined` in
      // downstream arithmetic. `meta.durationMs` runs from `executeStartedAt`
      // (node entry, config lookup included); `llmCalls[0].durationMs` runs
      // from `callStartedAt` and covers the call alone.
      const llmCallDurationMs = Date.now() - callStartedAt;
      // spec §5.3/§6 + CONVENTIONS Principle 3.2.1 — classify the throw and
      // expose `details.retryable` (and `retryAfterSec` when the provider
      // signalled a `Retry-After`). Rate-limit detection mirrors
      // the retry in `LlmService` (429 / "rate limit" substring). Both
      // LLM_RATE_LIMIT and LLM_CALL_FAILED are transient → retryable.
      const isRateLimit = isLlmRateLimit(message);
      const code = isRateLimit ? 'LLM_RATE_LIMIT' : 'LLM_CALL_FAILED';
      // This node keeps no `_retryState`, so `retryAfterSec` has no upper bound.
      const retryAfterSec = retryAfterSecOf(extractRetryAfterMs(err));
      const retryDetails: { retryable: boolean; retryAfterSec?: number } =
        retryAfterSec !== undefined
          ? { retryable: true, retryAfterSec }
          : { retryable: true };
      return {
        config: configEcho,
        output: {
          error: {
            code,
            message,
            details: { originalInput: truncatedInput, ...retryDetails },
          },
        },
        meta: {
          durationMs: Date.now() - executeStartedAt,
          model: requestPayload.model,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          llmCalls: [
            {
              requestPayload,
              responsePayload: null,
              durationMs: llmCallDurationMs,
            },
          ],
        },
        port: 'error',
      };
    }

    const llmCalls = [
      {
        requestPayload,
        responsePayload: result,
        durationMs: Date.now() - callStartedAt,
      },
    ];
    // Compute success-path durationMs at the same boundary (just after the
    // LLM call returned, before result post-processing) so its semantics
    // match the error path — both fields equal "time until LLM call
    // resolved" plus the small fixed pre-LLM setup cost.
    const successDurationMs = Date.now() - executeStartedAt;

    // 끝까지 나오지 않은 답은 JSON 으로 읽히더라도 분류로 쓰지 않는다. 다시 부르지 않고 대화에도 남기지 않는다.
    if (isIncompleteReply(result.finishReason)) {
      return {
        config: configEcho,
        output: {
          error: {
            code: 'LLM_RESPONSE_INVALID',
            message: incompleteReplyError(result.finishReason).message,
            details: {
              originalInput: truncateForErrorDetails(inputField, 500),
              retryable: false,
            },
          },
        },
        meta: {
          durationMs: successDurationMs,
          model: result.model,
          inputTokens: result.usage?.inputTokens ?? 0,
          outputTokens: result.usage?.outputTokens ?? 0,
          totalTokens: result.usage?.totalTokens ?? 0,
          thinkingTokens: result.usage?.thinkingTokens,
          llmCalls,
        },
        port: 'error',
      };
    }

    if (multiLabel) {
      const out = this.processMultiLabelResult(
        result,
        categories,
        inputField,
        includeConfidence,
        includeEvidence,
        llmCalls,
        configEcho,
        successDurationMs,
      );
      // ConversationThread push (spec §1.4 v2 — multi-label).
      const labels = (out.output?.result?.categories ?? [])
        .map((c) => c.name)
        .filter((n): n is string => typeof n === 'string')
        .join(', ');
      this.pushClassifierTurn(context, config, labels);
      // ConversationThread injection debug echo (conversation-thread.md §5.3 —
      // 세 노드 공통). Echo only when injection actually happened so noop runs
      // keep the meta lean (ai_agent 와 동일 형태).
      return injected.injection.appliedScope !== 'none'
        ? {
            ...out,
            meta: { ...out.meta, contextInjection: injected.injection },
          }
        : out;
    }
    const out = this.processSingleLabelResult(
      result,
      categories,
      inputField,
      includeConfidence,
      includeEvidence,
      llmCalls,
      configEcho,
      successDurationMs,
    );
    // ConversationThread push (spec §1.4 v2 — single-label).
    const single =
      typeof out.output?.result?.category === 'string'
        ? out.output.result.category
        : '';
    this.pushClassifierTurn(context, config, single);
    // ConversationThread injection debug echo (conversation-thread.md §5.3 —
    // 세 노드 공통). Echo only when injection actually happened so noop runs
    // keep the meta lean (ai_agent 와 동일 형태).
    return injected.injection.appliedScope !== 'none'
      ? { ...out, meta: { ...out.meta, contextInjection: injected.injection } }
      : out;
  }

  private buildSingleLabelPrompt(
    categoryList: string,
    categoryNames: string[],
    instructions: string,
    includeConfidence: boolean,
    includeEvidence: boolean,
  ) {
    const NONE = TextClassifierHandler.NONE_SENTINEL;
    const schemaEnum = [...categoryNames, NONE];

    const responseFields = [
      `- "category": the name of the chosen category (must be exactly one of: ${categoryNames.map((n) => `"${n}"`).join(', ')}) or "${NONE}" if no category fits`,
      includeConfidence
        ? '- "confidence": a number between 0.0 and 1.0 indicating your confidence'
        : '',
      includeEvidence
        ? '- "evidence": an array of short word or phrase excerpts from the input that directly support the chosen category. Use [] when the input does not fit any category.'
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    const systemPrompt = `You are a text classifier. Classify the given text into exactly one of the following categories:

${categoryList}

${instructions ? `Additional instructions: ${instructions}\n` : ''}
If the text does not clearly fit any of the above categories, use "${NONE}" as the category.

Respond with a JSON object containing:
${responseFields}

Respond ONLY with the JSON object, no additional text.`;

    const properties: Record<string, unknown> = {
      category: { type: 'string', enum: schemaEnum },
    };
    const required: string[] = ['category'];
    if (includeConfidence) {
      properties.confidence = { type: 'number' };
      required.push('confidence');
    }
    if (includeEvidence) {
      properties.evidence = { type: 'array', items: { type: 'string' } };
      required.push('evidence');
    }

    const jsonSchema: Record<string, unknown> = {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    };

    return { systemPrompt, jsonSchema };
  }

  private buildMultiLabelPrompt(
    categoryList: string,
    categoryNames: string[],
    instructions: string,
    includeConfidence: boolean,
    includeEvidence: boolean,
  ) {
    const itemFields = [
      `  - "name": the category name (must be one of: ${categoryNames.map((n) => `"${n}"`).join(', ')})`,
      includeConfidence
        ? '  - "confidence": a number between 0.0 and 1.0 indicating your confidence'
        : '',
      includeEvidence
        ? '  - "evidence": an array of short word or phrase excerpts from the input that directly support THIS category'
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    const systemPrompt = `You are a text classifier. Classify the given text into ALL applicable categories from the following list:

${categoryList}

${instructions ? `Additional instructions: ${instructions}\n` : ''}
Select every category that applies to the text. If no category fits, return an empty array.

Respond with a JSON object containing:
- "categories": an array of matching categories. Each element is an object with:
${itemFields}

Respond ONLY with the JSON object, no additional text.`;

    const itemProperties: Record<string, unknown> = {
      name: { type: 'string', enum: categoryNames },
    };
    const itemRequired: string[] = ['name'];
    if (includeConfidence) {
      itemProperties.confidence = { type: 'number' };
      itemRequired.push('confidence');
    }
    if (includeEvidence) {
      itemProperties.evidence = { type: 'array', items: { type: 'string' } };
      itemRequired.push('evidence');
    }

    const jsonSchema: Record<string, unknown> = {
      type: 'object',
      properties: {
        categories: {
          type: 'array',
          items: {
            type: 'object',
            properties: itemProperties,
            required: itemRequired,
            additionalProperties: false,
          },
        },
      },
      required: ['categories'],
      additionalProperties: false,
    };

    return { systemPrompt, jsonSchema };
  }

  private processSingleLabelResult(
    result: ChatResult,
    categories: Category[],
    inputField: string,
    includeConfidence: boolean,
    includeEvidence: boolean,
    llmCalls: Array<{
      requestPayload: unknown;
      responsePayload: unknown;
      durationMs: number;
    }>,
    configEcho: Record<string, unknown>,
    durationMs: number,
  ) {
    const NONE = TextClassifierHandler.NONE_SENTINEL;
    let category = '';
    let confidence = 0;
    let evidence: string[] = [];

    try {
      const parsed = JSON.parse(result.content || '{}') as {
        category?: string;
        confidence?: number;
        evidence?: unknown;
      };
      category = parsed.category || '';
      confidence = parsed.confidence ?? 0;
      if (includeEvidence) {
        evidence = sanitizeEvidence(parsed.evidence);
      }
    } catch {
      // Fallback: try to extract category name from text
      for (const c of categories) {
        if (result.content?.includes(c.name)) {
          category = c.name;
          break;
        }
      }
      evidence = [];
    }

    const isFallback = !category || category === NONE;
    const portIndex = isFallback
      ? -1
      : categories.findIndex((c) => c.name === category);
    const portIds = buildCategoryPortIds(categories);
    const port = portIndex >= 0 ? portIds[portIndex] : 'fallback';

    return {
      config: configEcho,
      output: {
        result: {
          category: isFallback ? null : category,
          ...(includeConfidence ? { confidence } : {}),
          ...(includeEvidence ? { evidence: isFallback ? [] : evidence } : {}),
          originalInput: inputField,
        },
      },
      meta: {
        durationMs,
        model: result.model,
        inputTokens: result.usage?.inputTokens ?? 0,
        outputTokens: result.usage?.outputTokens ?? 0,
        totalTokens: result.usage?.totalTokens ?? 0,
        thinkingTokens: result.usage?.thinkingTokens,
        llmCalls,
      },
      port,
    };
  }

  private processMultiLabelResult(
    result: ChatResult,
    categories: Category[],
    inputField: string,
    includeConfidence: boolean,
    includeEvidence: boolean,
    llmCalls: Array<{
      requestPayload: unknown;
      responsePayload: unknown;
      durationMs: number;
    }>,
    configEcho: Record<string, unknown>,
    durationMs: number,
  ) {
    let matchedCategories: {
      name: string;
      confidence?: number;
      evidence?: string[];
    }[] = [];

    try {
      const parsed = JSON.parse(result.content || '{}') as {
        categories?: {
          name?: string;
          confidence?: number;
          evidence?: unknown;
        }[];
      };
      const rawCategories = Array.isArray(parsed.categories)
        ? parsed.categories
        : [];
      matchedCategories = rawCategories
        .filter((c) => c.name && categories.some((cat) => cat.name === c.name))
        .map((c) => ({
          name: c.name!,
          ...(includeConfidence ? { confidence: c.confidence ?? 0 } : {}),
          ...(includeEvidence
            ? { evidence: sanitizeEvidence(c.evidence) }
            : {}),
        }));
    } catch {
      // Fallback: try to extract category names from text
      for (const c of categories) {
        if (result.content?.includes(c.name)) {
          matchedCategories.push({
            name: c.name,
            ...(includeConfidence ? { confidence: 0 } : {}),
            ...(includeEvidence ? { evidence: [] } : {}),
          });
        }
      }
    }

    const portIds = buildCategoryPortIds(categories);
    const matchedPorts = matchedCategories
      .map((mc) => categories.findIndex((c) => c.name === mc.name))
      .filter((i) => i >= 0)
      .map((i) => portIds[i]);

    const port: string | string[] =
      matchedPorts.length > 0 ? matchedPorts : 'fallback';

    return {
      config: configEcho,
      output: {
        result: {
          categories: matchedCategories,
          originalInput: inputField,
        },
      },
      meta: {
        durationMs,
        model: result.model,
        inputTokens: result.usage?.inputTokens ?? 0,
        outputTokens: result.usage?.outputTokens ?? 0,
        totalTokens: result.usage?.totalTokens ?? 0,
        thinkingTokens: result.usage?.thinkingTokens,
        llmCalls,
      },
      port,
    };
  }
}

// Caps a manipulated/runaway LLM response so a single classifier call cannot
// inflate the response payload, log line, or downstream node input without bound.
const MAX_EVIDENCE_ITEMS = 20;
const MAX_EVIDENCE_ITEM_LENGTH = 200;

function sanitizeEvidence(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const strings = value.filter((v): v is string => typeof v === 'string');
  return strings
    .slice(0, MAX_EVIDENCE_ITEMS)
    .map((s) =>
      s.length > MAX_EVIDENCE_ITEM_LENGTH
        ? s.slice(0, MAX_EVIDENCE_ITEM_LENGTH)
        : s,
    );
}
