import { Logger } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import {
  LLMClient,
  ChatMessage,
  ChatParams,
  ChatResult,
  ChatStreamEvent,
  LlmRequestOptions,
  ModelInfo,
  ToolCall,
} from '../interfaces/llm-client.interface';
import { LLM_SDK_MAX_RETRIES, sdkRequestOptions } from './sdk-options';
import { abortedBeforeOpen } from './stream-open';

/** SDK 가 종료 사유를 더하면 여기서 컴파일이 깨진다. 그때 뜻을 보고 옮길 값을 정한다 */
const ANTHROPIC_STOP_REASONS: Record<
  Anthropic.StopReason,
  ChatResult['finishReason']
> = {
  end_turn: 'stop',
  stop_sequence: 'stop',
  tool_use: 'tool_calls',
  max_tokens: 'length',
  model_context_window_exceeded: 'length',
  refusal: 'content_filter',
  pause_turn: 'other',
  schema_enforcement_failed: 'other',
};

/** 보낼 글이 있는지. 공백만 있으면 없는 것으로 본다. */
function hasText(content: string): boolean {
  return content.trim() !== '';
}

/**
 * 공용 메시지를 Messages API 의 형식으로 바꾼다. `system` 은 따로 보내므로 뺀다.
 *
 * 글과 도구 호출이 모두 없는 assistant 메시지는 뺀다. 도구 결과 뒤에 내용 없이 끝난 턴이 대화에
 * 그런 메시지로 남는데 되돌려 보내면 안 된다. 근거는 CLE-AI-LLM-IFACE 의
 * 「Anthropic 에는 빈 assistant 메시지를 보내지 않는다」다.
 */
function toMessageParams(messages: ChatMessage[]): Anthropic.MessageParam[] {
  const params: Anthropic.MessageParam[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      params.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: m.toolCallId || '',
            content: m.content,
          },
        ],
      });
      continue;
    }
    if (m.role === 'user') {
      params.push({ role: 'user', content: m.content });
      continue;
    }
    if (!m.toolCalls?.length) {
      if (hasText(m.content)) {
        params.push({ role: 'assistant', content: m.content });
      }
      continue;
    }
    const content: Anthropic.ContentBlockParam[] = [];
    if (hasText(m.content)) content.push({ type: 'text', text: m.content });
    for (const tc of m.toolCalls) {
      content.push({
        type: 'tool_use',
        id: tc.id,
        name: tc.name,
        input: JSON.parse(tc.arguments),
      });
    }
    params.push({ role: 'assistant', content });
  }
  return params;
}

/**
 * Anthropic Messages API 클라이언트.
 *
 * 샘플링 파라미터(`temperature` · `top_p` · `top_k`)는 요청에 넣지 않는다.
 * `ChatParams.temperature` · `topP` 를 받아도 버린다. API 버전 `2026-10-21`
 * (`@anthropic-ai/sdk` 1.0 부터 기본값)은 이 세 필드가 있으면 값이 기본값이어도
 * 모든 모델에서 400 을 내고, SDK 1.x 타입에서도 빠졌다. 그래서 요청은 API 기본값
 * (temperature 1.0)으로 샘플링한다. Claude 4.7 이후 모델은 원래 기본값만 받아서
 * 달라지는 것이 없다. Sonnet 4.6 · Haiku 4.5 같은 이전 모델에서는 temperature 를
 * 낮춰 얻던 일관성이 사라진다. 대체 설정은 없다.
 * 근거: https://platform.claude.com/docs/en/api/migration-2026-10-21
 */
export class AnthropicClient implements LLMClient {
  private readonly logger = new Logger(AnthropicClient.name);
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    private readonly defaultModel: string,
  ) {
    this.client = new Anthropic({
      apiKey,
      timeout: 120_000,
      maxRetries: LLM_SDK_MAX_RETRIES,
    });
  }

  /**
   * 응답의 종료 사유를 옮긴다. 사유가 없으면 `stop` 이고 SDK 타입에 없는 값은 `other` 다. `other` 로 옮기면
   * 원래 사유를 알 수 없어서 이름을 로그에 남긴다.
   */
  private readStopReason(reason: string | null): ChatResult['finishReason'] {
    if (!reason) return 'stop';
    const mapped = Object.hasOwn(ANTHROPIC_STOP_REASONS, reason)
      ? ANTHROPIC_STOP_REASONS[reason as Anthropic.StopReason]
      : 'other';
    if (mapped === 'other') {
      this.logger.warn(`Anthropic reply ended with stop_reason=${reason}`);
    }
    return mapped;
  }

  /**
   * Build `tool_choice` for Anthropic's Messages API from our neutral
   * `ChatParams.toolChoice` input.
   *
   * Parallel tool use is the default on Claude 4.x, but we set
   * `disable_parallel_tool_use: false` explicitly so a future accidental
   * override (SDK default flip, upstream change) can't silently force the
   * workflow assistant back into one-call-per-round. The assistant's system
   * prompt instructs the LLM to batch independent edits into a single
   * message; that guidance is meaningless if the API suppresses parallel
   * tool blocks. `type: 'none'` carries no parallelism semantics and
   * therefore omits the flag.
   */
  private buildToolChoice(
    toolChoice: ChatParams['toolChoice'],
  ): Anthropic.ToolChoice {
    if (toolChoice === 'none') {
      return { type: 'none' };
    }
    if (toolChoice === 'required') {
      return { type: 'any', disable_parallel_tool_use: false };
    }
    return { type: 'auto', disable_parallel_tool_use: false };
  }

  async chat(
    params: ChatParams,
    signal?: AbortSignal,
    options?: LlmRequestOptions,
  ): Promise<ChatResult> {
    const systemMessages = params.messages.filter((m) => m.role === 'system');
    const system =
      systemMessages.map((m) => m.content).join('\n\n') || undefined;

    const messages = toMessageParams(params.messages);

    // `params.temperature` · `params.topP` 는 보내지 않는다. 이유는 클래스 주석.
    const requestParams: Anthropic.MessageCreateParamsNonStreaming = {
      model: params.model || this.defaultModel,
      messages,
      max_tokens: params.maxTokens || 4096,
      ...(system ? { system } : {}),
    };

    if (params.tools?.length) {
      requestParams.tools = params.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters as Anthropic.Tool.InputSchema,
      }));
      requestParams.tool_choice = this.buildToolChoice(params.toolChoice);
    }

    const response = await this.client.messages.create(
      requestParams,
      sdkRequestOptions(signal, options),
    );

    let textContent = '';
    const toolCalls: ToolCall[] = [];

    for (const block of response.content ?? []) {
      if (block.type === 'text') {
        textContent += block.text;
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          name: block.name,
          arguments: JSON.stringify(block.input),
        });
      }
    }

    // Anthropic does not expose a standalone thinking/reasoning token count:
    // extended-thinking output is lumped into `output_tokens`, and the
    // thinking text itself is delivered as `thinking` content blocks rather
    // than a separate measurable field. `thinkingTokens` stays undefined.
    return {
      content: textContent || null,
      toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        totalTokens: response.usage.input_tokens + response.usage.output_tokens,
      },
      model: response.model,
      finishReason: this.readStopReason(response.stop_reason),
    };
  }

  embed(
    _texts?: string[],
    _model?: string,
    _inputType?: import('../embedding-input-type').EmbedInputType,
  ): Promise<number[][]> {
    return Promise.reject(
      new Error(
        'Anthropic does not support embedding. Use OpenAI or another provider for embeddings.',
      ),
    );
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    // Anthropic 는 임베딩 모델을 제공하지 않으므로 전체를 'chat' 으로 매핑.
    // UI 드롭다운 용도의 상한 100개 — Google 과 동일 정책.
    const MAX_MODELS = 100;
    const models: ModelInfo[] = [];
    for await (const m of this.client.models.list(
      undefined,
      signal ? { signal } : undefined,
    )) {
      if (models.length >= MAX_MODELS) break;
      models.push({ id: m.id, name: m.display_name || m.id, type: 'chat' });
    }
    return models;
  }

  async testConnection(): Promise<boolean> {
    await this.client.messages.create({
      model: this.defaultModel || 'claude-haiku-4-5-20251001',
      max_tokens: 1,
      messages: [{ role: 'user', content: 'test' }],
    });
    return true;
  }

  async *stream(
    params: ChatParams,
    signal?: AbortSignal,
  ): AsyncIterable<ChatStreamEvent> {
    const systemMessages = params.messages.filter((m) => m.role === 'system');
    const system =
      systemMessages.map((m) => m.content).join('\n\n') || undefined;

    const messages = toMessageParams(params.messages);

    // `params.temperature` · `params.topP` 는 보내지 않는다. 이유는 클래스 주석.
    const requestParams: Anthropic.MessageCreateParamsStreaming = {
      model: params.model || this.defaultModel,
      messages,
      max_tokens: params.maxTokens || 4096,
      stream: true,
      ...(system ? { system } : {}),
    };

    if (params.tools?.length) {
      requestParams.tools = params.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters as Anthropic.Tool.InputSchema,
      }));
      requestParams.tool_choice = this.buildToolChoice(params.toolChoice);
    }

    // content_block_start/delta/stop 이벤트는 블록 index 단위로 그룹핑된다.
    // tool_use 블록은 input_json_delta로 partial JSON이 들어오므로 조각을
    // 배열에 모았다가 `content_block_stop`에서 한 번만 `join('')`으로 결합한다
    // (긴 JSON에서 `+=` 누적이 O(n²)이 되는 것을 피하기 위함).
    const blocks = new Map<
      number,
      | { kind: 'text' }
      | { kind: 'tool_use'; id: string; name: string; argsParts: string[] }
    >();
    let finishReason: ChatResult['finishReason'] | 'aborted' = 'stop';
    let model = params.model || this.defaultModel;
    let inputTokens = 0;
    let outputTokens = 0;

    let stream: Awaited<ReturnType<typeof this.client.messages.create>>;
    try {
      stream = await this.client.messages.create(requestParams, { signal });
    } catch (err) {
      // 열기 실패는 `error` 이벤트, 열기 중 취소는 `done(aborted)` 다. OpenAI · Google 과 같다.
      if (signal?.aborted) {
        yield abortedBeforeOpen(model);
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Unknown stream error';
      yield {
        type: 'error',
        code: message.includes('429')
          ? 'LLM_RATE_LIMIT'
          : 'LLM_CONNECTION_ERROR',
        message,
      };
      return;
    }

    try {
      for await (const event of stream as unknown as AsyncIterable<Anthropic.MessageStreamEvent>) {
        if (event.type === 'message_start') {
          if (event.message?.model) model = event.message.model;
          if (event.message?.usage?.input_tokens != null) {
            inputTokens = event.message.usage.input_tokens;
          }
        } else if (event.type === 'content_block_start') {
          const block = event.content_block;
          if (block.type === 'text') {
            blocks.set(event.index, { kind: 'text' });
          } else if (block.type === 'tool_use') {
            blocks.set(event.index, {
              kind: 'tool_use',
              id: block.id,
              name: block.name,
              argsParts: [],
            });
          }
        } else if (event.type === 'content_block_delta') {
          const block = blocks.get(event.index);
          if (!block) continue;
          const delta = event.delta;
          if (block.kind === 'text' && delta.type === 'text_delta') {
            yield { type: 'text_delta', delta: delta.text };
          } else if (
            block.kind === 'tool_use' &&
            delta.type === 'input_json_delta'
          ) {
            block.argsParts.push(delta.partial_json);
            yield {
              type: 'tool_call_delta',
              id: block.id,
              name: block.name,
              argumentsDelta: delta.partial_json,
            };
          }
        } else if (event.type === 'content_block_stop') {
          const block = blocks.get(event.index);
          if (block?.kind === 'tool_use') {
            yield {
              type: 'tool_call_end',
              id: block.id,
              name: block.name,
              arguments: block.argsParts.join('') || '{}',
            };
          }
        } else if (event.type === 'message_delta') {
          if (event.delta.stop_reason) {
            finishReason = this.readStopReason(event.delta.stop_reason);
          }
          if (event.usage?.output_tokens != null) {
            outputTokens = event.usage.output_tokens;
          }
        }
      }
    } catch (err) {
      if (signal?.aborted) {
        finishReason = 'aborted';
      } else {
        const message =
          err instanceof Error ? err.message : 'Unknown stream error';
        yield {
          type: 'error',
          code: message.includes('429')
            ? 'LLM_RATE_LIMIT'
            : 'LLM_CONNECTION_ERROR',
          message,
        };
        return;
      }
    }

    yield {
      type: 'done',
      usage: {
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
      },
      model,
      finishReason,
    };
  }
}
