import type {
  ChatParams,
  ChatResult,
} from '../../../llm/interfaces/llm-client.interface';
import type { LlmCallContext, LlmCallOptions } from '../../../llm/llm.service';
import type { ModelConfig } from '../../../model-config/entities/model-config.entity';
import type { SopLlmChatService } from '../sop-llm.adapter';

export interface FakeChatCall {
  config: ModelConfig;
  params: ChatParams;
  context: LlmCallContext | undefined;
  opts: LlmCallOptions | undefined;
}

type Reply = ChatResult | Error | ((call: FakeChatCall) => ChatResult);

export function chatResult(
  content: string | null,
  overrides: Partial<ChatResult> = {},
): ChatResult {
  return {
    content,
    usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    model: 'model-x',
    finishReason: 'stop',
    ...overrides,
  };
}

/** 가짜 `LlmService`. 모델 설정은 ID 로 찾고 chat 은 `replies` 를 차례로 돌려준다. */
export class FakeLlmService implements SopLlmChatService {
  readonly configs = new Map<string, ModelConfig>();
  defaultConfigId: string | null = null;
  readonly resolved: { id: string | undefined; workspaceId: string }[] = [];
  readonly calls: FakeChatCall[] = [];
  replies: Reply[] = [];
  /** 주면 모델 설정을 읽을 때 이 에러로 실패한다 */
  resolveError: Error | null = null;
  /** chat 이 불릴 때 함께 할 일(취소 신호 끊기 등) */
  onChat: ((call: FakeChatCall) => void) | null = null;

  addConfig(id: string, overrides: Partial<ModelConfig> = {}): ModelConfig {
    const config = {
      id,
      workspaceId: 'ws-1',
      kind: 'chat',
      provider: 'openai',
      defaultModel: `${id}-default`,
      ...overrides,
    } as ModelConfig;
    this.configs.set(id, config);
    return config;
  }

  resolveConfig(
    llmConfigId: string | undefined,
    workspaceId: string,
  ): Promise<ModelConfig> {
    this.resolved.push({ id: llmConfigId, workspaceId });
    if (this.resolveError) return Promise.reject(this.resolveError);
    const id = llmConfigId?.trim() ? llmConfigId : this.defaultConfigId;
    const config = id ? this.configs.get(id) : undefined;
    if (!config) {
      return Promise.reject(
        Object.assign(new Error('Model config not found'), { status: 404 }),
      );
    }
    return Promise.resolve(config);
  }

  chat(
    config: ModelConfig,
    params: ChatParams,
    context?: LlmCallContext,
    opts?: LlmCallOptions,
  ): Promise<ChatResult> {
    const call: FakeChatCall = { config, params, context, opts };
    this.calls.push(call);
    this.onChat?.(call);
    const reply = this.replies.shift();
    if (reply === undefined) {
      return Promise.reject(new Error('FakeLlmService: no reply left'));
    }
    if (reply instanceof Error) return Promise.reject(reply);
    return Promise.resolve(typeof reply === 'function' ? reply(call) : reply);
  }
}

/** SDK 에러 모양. */
export function providerError(
  status: number,
  message = 'provider detail: secret-token-123',
  extra: Record<string, unknown> = {},
): Error {
  return Object.assign(new Error(message), { status, ...extra });
}
