import {
  Injectable,
  Logger,
  BadRequestException,
  Optional,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModelConfigService } from '../model-config/model-config.service';
import { ModelConfig } from '../model-config/entities/model-config.entity';
import { LLMClientFactory } from './llm-client.factory';
import {
  LLMClient,
  ChatParams,
  ChatResult,
  ChatStreamEvent,
  ModelInfo,
  LLM_STREAMING_UNSUPPORTED,
} from './interfaces/llm-client.interface';
import type { EmbedInputType } from './embedding-input-type';
import { abortableDelay } from '../../shared/utils/abortable-delay';
import { extractRetryAfterMs } from '../../shared/utils/retry-after';
import { LlmUsageLogService } from './llm-usage-log.service';
import { StubLlmClient } from './clients/stub.client';
import { sanitizeLlmErrorMessage } from './utils/sanitize-error.util';
import { withAbortTimeout } from './utils/with-timeout.util';
import { capModelList } from './list-models-cap';
import { applyModelDefaultParams } from './model-default-params';
import type { ModelTypeFilter } from '../model-config/dto/model-type';

const LIST_MODELS_TIMEOUT_MS = 30_000;
const LIST_MODELS_CACHE_TTL_MS = 5 * 60 * 1_000;

interface ListModelsCacheEntry {
  models: ModelInfo[];
  fetchedAt: number;
}

/**
 * LLM 호출 시점의 실행 컨텍스트(선택).
 * `workspaceId`는 `LlmConfig.workspaceId`로 자동 채워지므로 호출부에서 지정 불필요.
 * 워크플로우/실행/노드 단위 귀속이 필요하면 호출부에서 명시한다.
 */
export interface LlmCallContext {
  workflowId?: string | null;
  executionId?: string | null;
  nodeExecutionId?: string | null;
}

/**
 * `LlmService.chat` 이 `timeoutMs` 를 받지 못했을 때 쓰는 앱 타임아웃(ms)이다. 기본 10분.
 *
 * `timeoutMs` 를 넘기지 않는 chat 호출(텍스트 분류기 · 정보 추출기 · KB · 메모리 내부 호출 등)이
 * 끝없이 매달리지 않게 하는 마지막 안전망이다. 정상 응답이 10분을 넘는 일은 드물다.
 * OpenAI · Anthropic 은 SDK 요청 타임아웃(120초, 재전송 포함 약 6분)이 먼저 걸리므로 실제로는
 * Google 호출과 SDK 가 멈춘 경우에 걸린다. `chatStream` · `embed` 에는 걸지 않는다(CLE-T-0R5SYN).
 */
export const LLM_CHAT_DEFAULT_TIMEOUT_MS = 600_000;

/**
 * SUMMARY#10 — `LlmService.chat` / `embed` 호출 옵션 통합 타입.
 * 인라인 리터럴 타입으로 산재하던 opts 를 단일 named type 으로 관리해
 * 호출부의 `undefined` 자리채우기 패턴(context, opts 순서 혼란) 을 방지.
 *
 * SoT: [LLM 서비스](CLE-AI-LLM-SERVICE), `signal` 은 [노드 취소](CLE-EXEC-CANCEL).
 */
export interface LlmCallOptions {
  /**
   * 밀리초 단위 타임아웃. `0`(또는 음수)이면 타임아웃 없음.
   * `chat` 은 미지정이면 {@link LLM_CHAT_DEFAULT_TIMEOUT_MS} 를 쓰고, `embed` 는 미지정이면 걸지 않는다.
   */
  timeoutMs?: number;
  /**
   * 호출 쪽에 자체 재시도가 있을 때 켠다. 이 서비스의 429 재시도와 SDK 재전송을 함께 꺼서 요청 수가 곱해지지 않게
   * 한다. 켜는 쪽은 429 · 408 · 409 · 5xx · 연결 실패를 다시 시도해야 한다.
   */
  disableInnerRetry?: boolean;
  /**
   * 노드 실행의 취소 신호(`ExecutionContext.abortSignal`). 끊기면 보내 둔 프로바이더 요청을 끊고 429 재시도도 하지
   * 않는다. 보내 둔 요청이 끊기면 그 요청의 에러를, 재시도를 기다리는 중이면 바로 신호의 중단 이유를 던진다.
   * 규칙은 [노드 취소](CLE-EXEC-CANCEL)에 있다.
   */
  signal?: AbortSignal;
  /**
   * 모델 설정 기본 파라미터(`defaultParams`)를 호출 값이 빈 자리에 채운다(CLE-T-GG3WPZ).
   * 사람이 모델 설정을 고르는 호출(AI 노드 · 워크플로우 어시스턴트)만 켠다. KB · 메모리
   * 내부 호출은 값을 직접 정하고 켜지 않는다. 병합 규칙은 `applyModelDefaultParams`.
   */
  applyModelDefaults?: boolean;
}

/** `LlmService.embed` 호출 옵션. */
export type LlmEmbedOptions = Pick<
  LlmCallOptions,
  'timeoutMs' | 'disableInnerRetry'
> & {
  /**
   * 끊기면 429 재시도와 남은 배치를 더 요청하지 않는다. 재시도를 기다리는 중이면 바로 끝낸다.
   * 이미 보낸 요청은 끊지 않는다. 그래서 요청까지 끊는 `chat` 의 `signal` 과 이름을 달리했다.
   */
  retrySignal?: AbortSignal;
};

@Injectable()
export class LlmService implements OnModuleInit {
  private readonly logger = new Logger(LlmService.name);
  private readonly clientCache = new Map<string, LLMClient>();
  // 저장 설정 기반 listModels 결과 5분 캐시. key: `${workspaceId}|${configId}`.
  // preview 는 자격증명이 매번 달라 캐시하지 않는다 (spec §5.5).
  private readonly listModelsCache = new Map<string, ListModelsCacheEntry>();

  /**
   * ModelConfig invalidation 구독 리스너. 안정 참조를 위해 필드로 1회 바인딩한다 —
   * onModuleInit 이 (테스트 등에서) 여러 번 호출돼도 Set 의 참조-동일성 dedup 이
   * 작동해 중복 등록되지 않는다.
   */
  private readonly onConfigInvalidatedListener = (configId: string): void => {
    this.clearClientCache(configId);
  };

  constructor(
    private readonly modelConfigService: ModelConfigService,
    private readonly clientFactory: LLMClientFactory,
    private readonly usageLogService: LlmUsageLogService,
    // refactor M-6 (review W1): `@Optional()` — IntegrationOAuthService·McpClientService 와
    // 동일 규약. 프로덕션 NestJS DI 경로는 항상 ConfigService 를 주입하고, `@Optional()` 은
    // 수동 생성 레거시 테스트 호환 목적이다. 미주입 시 `llm.stubMode` 는 undefined→OFF(프로덕션 동작).
    @Optional() private readonly configService?: ConfigService,
  ) {}

  /**
   * ModelConfig 변경(update/remove) 시 해당 config 의 client·listModels 캐시를
   * 무효화하도록 ModelConfigService 의 invalidation 통지를 구독한다.
   *
   * 이전에는 `ModelConfigController` 가 `clearClientCache` 를 직접 호출했으나, 그
   * 역의존이 model-config ↔ llm forwardRef 순환을 만들었다. 옵저버 등록으로 역전해
   * 의존을 llm → model-config 단방향으로만 유지한다.
   */
  onModuleInit(): void {
    this.modelConfigService.onConfigInvalidated(
      this.onConfigInvalidatedListener,
    );
  }

  createClient(config: ModelConfig): LLMClient {
    // 테스트 전용(`OAUTH_STUB_MODE` 선례) — dockerized e2e 가 실제 LLM 키/호출 없이
    // 멀티턴 AI park→재개(§4.x turn-park, §7.5 rehydration)를 결정적으로 검증하도록,
    // ConfigService(`llm.stubMode`, env `LLM_STUB_MODE` 유래)가 ON 이면 결정적 stub
    // 클라이언트를 반환한다. 프로덕션(env 미설정 + main.ts 부팅 가드)에는 절대 활성화되지
    // 않는다. **캐시 체크보다 앞**에 둬 stub 이 항상 우선하도록 한다(실 클라이언트가 먼저
    // 캐시된 상태에서의 오염 방지 — review W5/I7). SoT: spec/5-system/7-llm-client.md §7.1.
    if (this.configService?.get<boolean>('llm.stubMode')) {
      const cachedStub = this.clientCache.get(config.id);
      if (cachedStub instanceof StubLlmClient) {
        return cachedStub;
      }
      const stub = new StubLlmClient();
      this.clientCache.set(config.id, stub);
      return stub;
    }

    const cached = this.clientCache.get(config.id);
    if (cached) {
      return cached;
    }

    // chat config 는 항상 키가 있으므로 평문 문자열. local provider 만 null → '' 폴백.
    const apiKey = this.modelConfigService.getDecryptedApiKey(config) ?? '';
    const client = this.clientFactory.create({
      provider: config.provider,
      apiKey,
      defaultModel: config.defaultModel,
      // ModelConfig.baseUrl 는 nullable(string|null) — 팩토리는 string|undefined 기대.
      baseUrl: config.baseUrl ?? undefined,
    });

    this.clientCache.set(config.id, client);
    return client;
  }

  clearClientCache(configId: string): void {
    this.clientCache.delete(configId);
    // config 수정/삭제 시 캐시된 모델 목록도 무효화 — 동일 config 의 추후
    // listModels 가 새 자격증명/엔드포인트로 다시 조회하도록 한다.
    for (const key of this.listModelsCache.keys()) {
      if (key.endsWith(`|${configId}`)) this.listModelsCache.delete(key);
    }
  }

  /** `applyModelDefaults` 가 켜졌을 때만 모델 설정 기본 파라미터를 채운다. */
  private resolveParams(
    config: ModelConfig,
    params: ChatParams,
    opts?: Pick<LlmCallOptions, 'applyModelDefaults'>,
  ): ChatParams {
    return opts?.applyModelDefaults
      ? applyModelDefaultParams(config, params)
      : params;
  }

  async chat(
    config: ModelConfig,
    params: ChatParams,
    context?: LlmCallContext,
    opts?: LlmCallOptions,
  ): Promise<ChatResult> {
    const client = this.createClient(config);
    const effective = this.resolveParams(config, params, opts);
    // Strip `source` (WebSocket emit metadata per
    // spec/5-system/6-websocket-protocol.md §4.4.6) before forwarding to the
    // provider client — LLM APIs only see the canonical
    // {role, content, toolCalls?, toolCallId?} shape. The handler keeps the
    // marker on its in-memory `messages` array so emit paths preserve it.
    const sanitized: ChatParams = {
      ...effective,
      messages: effective.messages.map(({ source: _source, ...rest }) => rest),
    };
    // disableInnerRetry: 호출자가 외부에서 retryWithBackoff 같은 자체 재시도 layer 를 가진 경우
    // 내부 rate-limit 재시도 (withRetry) 와 겹쳐 호출 횟수가 비선형 증폭되는 것을 막는다.
    // timeoutMs 를 넘기지 않은 호출에도 기본 10분을 건다. `0` 은 끈다.
    const timeoutMs = opts?.timeoutMs ?? LLM_CHAT_DEFAULT_TIMEOUT_MS;
    const chat = (signal?: AbortSignal) =>
      opts?.disableInnerRetry
        ? client.chat(sanitized, signal, { disableSdkRetry: true })
        : client.chat(sanitized, signal);
    const run = () =>
      timeoutMs > 0
        ? // timeoutMs 와 abortSignal 모두 클라이언트 호출에 전달. `withAbortTimeout` 이
          // 콜백에 넘기는 내부 timeout signal 을 호출자 `opts.signal`(execution
          // abort) 과 **병합**해 SDK 로 전달해야, 타임아웃 발화 시 `controller.abort()`
          // 가 실제 provider HTTP 요청을 취소한다 — 병합을 빠뜨리면(0-arity 콜백)
          // timeout signal 이 버려져 요청이 백그라운드에 leak 된다(listModels 는
          // 콜백 인자를 올바르게 forward). abort 가 먼저면 SDK 즉시 throw, timeout
          // 이 먼저면 withAbortTimeout race 가 throw.
          withAbortTimeout(
            (timeoutSignal) =>
              chat(
                opts?.signal
                  ? AbortSignal.any([opts.signal, timeoutSignal])
                  : timeoutSignal,
              ),
            timeoutMs,
          )
        : chat(opts?.signal);
    const result = await (opts?.disableInnerRetry
      ? run()
      : this.withRetry(run, {
          signal: opts?.signal,
          signalReachesRequest: true,
        }));
    // 사용량 기록은 fire-and-forget — 실패해도 호출 결과에 영향 없음.
    // workspaceId는 LlmConfig에서 자동 채워지므로 컨텍스트 누락에 무관하게 집계됨.
    void this.usageLogService.record({
      workspaceId: config.workspaceId,
      workflowId: context?.workflowId,
      executionId: context?.executionId,
      nodeExecutionId: context?.nodeExecutionId,
      llmConfigId: config.id,
      provider: config.provider,
      model: result.model,
      usage: result.usage,
    });
    return result;
  }

  async *chatStream(
    config: ModelConfig,
    params: ChatParams,
    context?: LlmCallContext,
    signal?: AbortSignal,
    opts?: Pick<LlmCallOptions, 'applyModelDefaults'>,
  ): AsyncIterable<ChatStreamEvent> {
    const client = this.createClient(config);
    if (!client.stream) {
      throw new BadRequestException({
        code: LLM_STREAMING_UNSUPPORTED,
        message: `Provider '${config.provider}' does not support streaming in this release.`,
      });
    }
    let lastUsage: {
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
      thinkingTokens?: number;
    } | null = null;
    let lastModel: string = config.defaultModel;
    const effective = this.resolveParams(config, params, opts);
    try {
      for await (const event of client.stream(effective, signal)) {
        if (event.type === 'done') {
          lastUsage = event.usage;
          lastModel = event.model;
        }
        yield event;
      }
    } finally {
      // done 이벤트에 usage가 실려왔을 때만 기록. abort/error 시에는 제공자 응답이
      // 불완전할 수 있어 0건으로 기록되는 것을 피한다. fire-and-forget이지만
      // 실패를 silent drop하지 않고 경고 로그를 남긴다.
      if (lastUsage && lastUsage.totalTokens > 0) {
        this.usageLogService
          .record({
            workspaceId: config.workspaceId,
            workflowId: context?.workflowId,
            executionId: context?.executionId,
            nodeExecutionId: context?.nodeExecutionId,
            llmConfigId: config.id,
            provider: config.provider,
            model: lastModel,
            usage: lastUsage,
          })
          ?.catch?.((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            this.logger.warn(`Usage log record failed: ${msg}`);
          });
      }
    }
  }

  /**
   * 배치 임베딩. 20개 단위로 chunking 해 client 에 위임한다.
   * @param config - LlmConfig 엔티티 (provider·credential 포함).
   * @param texts - 임베딩할 텍스트 배열.
   * @param model - 임베딩 모델 ID. 생략 시 provider 기본값.
   * @param opts - 타임아웃·내부 재시도·중단 신호. `undefined` = 기본(재시도 ON, 타임아웃과 중단 신호 없음).
   * @param inputType - 비대칭 모델 힌트. 기본값 `'document'`(적재 경로). 검색 query 경로만 `'query'`.
   * @throws `opts.retrySignal` 이 끊기면 그 중단 이유.
   */
  async embed(
    config: ModelConfig,
    texts: string[],
    model?: string,
    opts?: LlmEmbedOptions,
    inputType: EmbedInputType = 'document',
  ): Promise<number[][]> {
    const client = this.createClient(config);
    // Batch embed in chunks of 20
    const batchSize = 20;
    const allEmbeddings: number[][] = [];
    for (let i = 0; i < texts.length; i += batchSize) {
      opts?.retrySignal?.throwIfAborted();
      const batch = texts.slice(i, i + batchSize);
      // batch 단위로 timeout 적용 — 한 batch 가 hang 되면 race 로 즉시 reject.
      const embed = () =>
        opts?.disableInnerRetry
          ? client.embed(batch, model, inputType, { disableSdkRetry: true })
          : client.embed(batch, model, inputType);
      const run = () =>
        opts?.timeoutMs && opts.timeoutMs > 0
          ? withAbortTimeout(embed, opts.timeoutMs)
          : embed();
      const embeddings = await (opts?.disableInnerRetry
        ? run()
        : this.withRetry(run, { signal: opts?.retrySignal }));
      allEmbeddings.push(...embeddings);
    }
    return allEmbeddings;
  }

  /**
   * 모델 설정 연결을 테스트한다.
   *
   * - kind=chat / kind=rerank: `client.testConnection()` 직접 호출.
   *   rerank UI 는 테스트 버튼을 표시하지 않지만(showTest=kind!=='rerank'),
   *   POST :id/test 직접 호출 시에도 chat 과 동일 경로(testConnection)를 사용한다.
   *   rerank provider 는 LLM clientFactory 에 등록되지 않으므로 graceful 실패한다.
   * - kind=embedding: `client.embed(['connection test'], model)` probe 로 검증.
   *   probe 반환 벡터 길이를 감지 차원(`dimension`)으로 응답에 포함한다.
   *   차원 0 또는 빈 배열이면 `dimension` 필드를 생략한다.
   *
   * ## 실패 필드는 `message` 다
   *
   * 형제 `/api/integrations/:id/test` 가 이미 `{success, code, message}` 이고
   * (`2-navigation/4-integration.md §9.1`), 이 응답은 HTTP 200 의 **결과 객체**라 에러 봉투
   * (`{ error: { code, message } }`)와 이름이 겹치면 안 된다.
   *
   * 종전엔 `error` 였다. 선언 DTO 와 프런트엔드는 둘 다 `message` 를 보고 있어서 **실패
   * 사유가 화면에 한 글자도 도달하지 않았다**(토스트가 `"연결 실패: "` 로 비어 나갔다).
   *
   * @returns 성공 시 `{ success: true }`, kind=embedding 이고 probe 가 차원을 감지하면
   *   `{ success: true, dimension }`. 실패 시 `{ success: false, message }` — `message` 는
   *   `sanitizeLlmErrorMessage` 의 8갈래 고정 문장 중 하나이며 provider 원문이 아니다.
   * @throws {NotFoundException} MODEL_CONFIG_NOT_FOUND — 설정이 없거나 다른 워크스페이스의
   *   설정일 때. 결과 객체로 삼키지 않는다.
   */
  async testConnection(
    configId: string,
    workspaceId: string,
  ): Promise<{ success: boolean; message?: string; dimension?: number }> {
    // kind 무관 조회 — /models 통합 관리 UI 는 chat/embedding/rerank 어떤
    // 설정이든 테스트한다. kind='chat' 고정 조회는 embedding 설정을
    // MODEL_CONFIG_NOT_FOUND 로 거부했다(회귀).
    // 조회는 try 밖이다. 없는 설정 · 다른 워크스페이스 설정은 probe 실패가 아니라
    // 404 MODEL_CONFIG_NOT_FOUND 로 거절한다(`listModels` 와 같다).
    const config = await this.modelConfigService.findEntity(
      configId,
      workspaceId,
    );
    try {
      const client = this.createClient(config);
      if (config.kind === 'embedding') {
        // 임베딩은 probe embed 로 연결을 검증하고, 반환 벡터 길이로 차원을 감지한다.
        const vectors = await client.embed(
          ['connection test'],
          config.defaultModel,
        );
        const dimension = vectors[0]?.length;
        return dimension ? { success: true, dimension } : { success: true };
      }
      // chat · rerank 공통 경로: client.testConnection() 직접 호출.
      // UI 가드(showTest=kind!=='rerank')로 rerank 는 버튼이 숨겨지지만,
      // API 직접 호출 시에도 이 경로를 통한다. rerank provider 는
      // clientFactory 에 없어 graceful 실패(catch → { success: false }).
      await client.testConnection();
      return { success: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      this.logger.warn(`LLM connection test failed: ${message}`);
      return { success: false, message: sanitizeLlmErrorMessage(message) };
    }
  }

  async listModels(
    configId: string,
    workspaceId: string,
    opts?: { type?: ModelTypeFilter },
  ): Promise<ModelInfo[]> {
    const cacheKey = `${workspaceId}|${configId}`;
    const cached = this.listModelsCache.get(cacheKey);
    let models: ModelInfo[];
    if (cached && Date.now() - cached.fetchedAt < LIST_MODELS_CACHE_TTL_MS) {
      models = cached.models;
    } else {
      // kind 무관 조회 — embedding/rerank 설정의 모델 목록도 동일 경로로 조회한다
      // (chat 고정 조회는 embedding 편집 시 모델 목록 로드를 깨뜨렸다).
      const config = await this.modelConfigService.findEntity(
        configId,
        workspaceId,
      );
      const client = this.createClient(config);
      try {
        models = await withAbortTimeout(
          (signal) => client.listModels(signal),
          LIST_MODELS_TIMEOUT_MS,
        );
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        const sanitized = sanitizeLlmErrorMessage(raw);
        this.logger.warn(`LLM list models failed: ${sanitized}`);
        throw new BadRequestException({
          code: 'LLM_MODEL_LIST_FAILED',
          message: sanitized,
        });
      }
      // 병적 대량 응답 방어 — 캐시에는 상한 적용된 목록을 저장한다.
      models = capModelList(models, this.logger);
      this.listModelsCache.set(cacheKey, { models, fetchedAt: Date.now() });
    }

    if (opts?.type === 'chat' || opts?.type === 'embedding') {
      return models.filter((m) => m.type === opts.type);
    }
    return models;
  }

  async resolveConfig(
    llmConfigId: string | undefined,
    workspaceId: string,
  ): Promise<ModelConfig> {
    if (llmConfigId && llmConfigId.trim()) {
      return this.modelConfigService.findEntity(
        llmConfigId,
        workspaceId,
        'chat',
      );
    }
    const defaultConfig = await this.modelConfigService.findDefault(
      workspaceId,
      'chat',
    );
    if (!defaultConfig) {
      throw new BadRequestException({
        code: 'MODEL_CONFIG_DEFAULT_MISSING',
        // workspace 어긋남 / 기본값 미설정 / context 누락 을 사용자가 직접
        // 식별할 수 있도록 workspaceId 를 메시지·payload 에 포함한다.
        // 백엔드는 영문 고정 문구만 보낸다(CLE-UI-I18N). 화면 이름은 지금 메뉴
        // 이름인 Model settings 로 적는다.
        message: workspaceId
          ? `No default chat model config is set for workspace (${workspaceId}). Set a default Chat model in Model settings, or select a model config on the node.`
          : 'The execution context has no workspace, so the default chat model config cannot be resolved. Select a model config on the node.',
        workspaceId,
      });
    }
    return defaultConfig;
  }

  /**
   * 등록 embedding ModelConfig(kind=embedding) 해석 — config + 모델명을 반환한다.
   * agent_memory / KB 가 `embeddingModelConfigId` 로 임베딩 출처를 단일 해석하는
   * 경로(ModelConfigService.resolveEmbedding)를 LlmService 표면으로 노출한다
   * (resolveConfig 가 kind=chat 고정이라 임베딩엔 부적합 — 호출부 DI 단순화 목적).
   * 미지정 시 워크스페이스 기본 kind=embedding ModelConfig 로 폴백한다.
   */
  async resolveEmbedding(
    embeddingModelConfigId: string | undefined | null,
    workspaceId: string,
  ): Promise<{ config: ModelConfig; model: string }> {
    return this.modelConfigService.resolveEmbedding({
      embeddingModelConfigId: embeddingModelConfigId ?? undefined,
      workspaceId,
    });
  }

  /**
   * 워크스페이스에 isDefault=true 인 LlmConfig 가 존재하는지만 확인.
   *
   * execution-engine 의 AI 노드 검증 후처리에서, no-llm-provider 규칙을
   * 통과시킬지 여부를 결정하는 데 사용한다. resolveConfig 와 달리 throw 하지
   * 않는다 (presence 체크 전용).
   */
  async hasDefaultLlmConfig(workspaceId: string): Promise<boolean> {
    if (!workspaceId) return false;
    const config = await this.modelConfigService.findDefault(
      workspaceId,
      'chat',
    );
    return config !== null;
  }

  /**
   * 429 를 다시 부른다. 재시도를 기다리는 중에 `signal` 이 끊기면 더 부르지 않고 그 중단 이유를 던진다.
   *
   * `fn` 을 부르는 중에 끊긴 경우는 `signalReachesRequest` 로 갈린다. 신호가 요청까지 끊는 호출(`chat`)은 그 요청이 낸
   * 에러를 그대로 던지고, 끊지 않는 호출(`embed`)은 요청이 실패로 끝나면 중단 이유를 던진다.
   */
  private async withRetry<T>(
    fn: () => Promise<T>,
    {
      maxRetries = 3,
      signal,
      signalReachesRequest = false,
    }: {
      maxRetries?: number;
      signal?: AbortSignal;
      signalReachesRequest?: boolean;
    } = {},
  ): Promise<T> {
    let lastError: Error | undefined;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (signalReachesRequest && signal?.aborted) throw lastError;
        signal?.throwIfAborted();
        // AbortError 는 retry 대상이 아님 — abort 이후 LLM retry 낭비 방지
        if (lastError.name === 'AbortError') {
          throw lastError;
        }
        const isRateLimit = isLlmRateLimit(lastError.message);
        if (!isRateLimit || attempt === maxRetries) {
          throw lastError;
        }
        // RFC 7231 Retry-After 는 provider 가 알린 최소 대기 시간이다. 그보다 짧게
        // 다시 부르면 같은 429 가 반복되어 재시도 횟수만 준다. 0 이거나 지난 날짜여도
        // 쉬지 않고 다시 부르지 않도록 지수 백오프와 견줘 큰 값을 기다린다
        // ([LLM 서비스 「재시도 대기를 지수 백오프보다 짧게 잡지 않는다」](CLE-AI-LLM-SERVICE)).
        // 상한 60초는 한 턴이 재시도 대기로 오래 멈추지 않게 한다.
        const MAX_BACKOFF_MS = 60_000;
        const retryAfterMs = extractRetryAfterMs(err);
        const exponentialMs = Math.pow(2, attempt) * 1000;
        const headerWins =
          retryAfterMs !== null && retryAfterMs > exponentialMs;
        const delay = Math.min(
          headerWins ? retryAfterMs : exponentialMs,
          MAX_BACKOFF_MS,
        );
        const source = headerWins ? 'Retry-After' : 'exponential';
        this.logger.warn(
          `Rate limited, retrying in ${delay}ms (${source}, attempt ${attempt + 1}/${maxRetries})`,
        );
        await abortableDelay(delay, signal);
        signal?.throwIfAborted();
      }
    }
    throw lastError || new Error('Max retries exceeded');
  }
}

/**
 * LLM provider 의 rate-limit 에러 여부 판별 — HTTP 429 또는 "rate limit" 문자열.
 *
 * text-classifier / information-extractor / `LlmService` 의 재시도 세 곳에서
 * 동일한 판별식이 중복 구현되던 것을 단일 함수로 통합한다 (SUMMARY#W5).
 *
 * `message` 는 `Error.message` (string) 또는 임의 에러 값에서 추출한 문자열.
 */
export function isLlmRateLimit(message: string): boolean {
  return (
    message.includes('429') || message.toLowerCase().includes('rate limit')
  );
}

// refactor M-9: `extractRetryAfterMs` 는 `shared/utils/retry-after.ts` 로 이동
// (재발 차단 위해 re-export 두지 않음). 위 retry 루프는 import 한 함수를 사용.
