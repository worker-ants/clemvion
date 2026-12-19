/**
 * SOP LLM 어댑터. runner 의 `SopLlmPort` 를 `LlmService.chat` 으로 구현한다.
 * 근거: NERV `CLE-SOP-TURN-LLM`(연산 · 구조화 출력 · 모델 · 제공자 에러 · 사용량 기록), `CLE-NODE-AI-COMMON` 「LLM 호출 경로별 타임아웃」.
 *
 * - 분류 · 추출 · 판정은 판단용 모델 설정, 작성은 응답 작성용 모델 설정으로 부른다. 응답 작성용이 비면 판단용 설정과 모델을 쓴다.
 * - `chat` 에 `disableInnerRetry` 와 시도마다의 시한(`SOP_LLM_CALL_TIMEOUT_MS`)을 준다. 턴 맥락에 취소 신호가 있으면 그것도 넘긴다.
 *   재시도는 분류별로 여기서만 한다(`sop-llm.retry.ts`). `applyModelDefaults` 는 켜지 않고 생성 파라미터도 보내지 않는다.
 * - 판단 연산의 출력은 제공자와 상관없이 다시 검증한다. 어긋나면 같은 입력으로 한 번 다시 묻고, 또 어긋나면 해당 없음 · 판정 불가로 돌려준다.
 * - 턴당 LLM 호출 수는 runner 가 포트 호출 하나를 한 번으로 센다. 여기서 하는 재시도 · 재질문은 그 수에 들어가지 않는다.
 * - `chat` 은 시도마다 `llm_usage_log` 줄을 남긴다. 실행 귀속은 포트의 `SopLlmScope` 로 한다.
 */
import type {
  ChatMessage,
  ChatParams,
  ChatResult,
} from '../../llm/interfaces/llm-client.interface';
import type {
  LlmCallContext,
  LlmCallOptions,
  LlmService,
} from '../../llm/llm.service';
import type { ModelConfig } from '../../model-config/entities/model-config.entity';
import type { LlmCallRecord } from '../../../shared/llm-tracing/llm-call-record';
import {
  SopLlmProviderError,
  type SopClassifyRequest,
  type SopClassifyResult,
  type SopComposeRequest,
  type SopComposeResult,
  type SopExtractRequest,
  type SopExtractResult,
  type SopJudgeRequest,
  type SopJudgeResult,
  type SopLlmCallMeta,
  type SopLlmPort,
  type SopLlmResponse,
  type SopLlmScope,
} from '../runner/sop-runner.ports';
import { SopTurnAbortedError } from '../runner/sop-turn-runtime';
import type { SopLlmErrorKind } from '../runner/sop-runner.types';
import { sopLlmCallTimeoutMs } from './sop-llm.config';
import { classifySopLlmError } from './sop-llm.errors';
import {
  classifyJsonSchema,
  extractJsonSchema,
  readClassify,
  readExtract,
  readJudge,
  SOP_CLASSIFY_NONE,
  SOP_EXTRACT_NONE,
  SOP_JUDGE_SCHEMA,
  SOP_JUDGE_UNDECIDABLE,
  type SopLlmParsed,
} from './sop-llm.output';
import {
  sopClassifyInput,
  sopClassifyPrompt,
  sopComposeInput,
  sopComposePrompt,
  sopExtractInput,
  sopExtractPrompt,
  sopJudgeInput,
  sopJudgePrompt,
  type SopPrompt,
} from './sop-llm.prompts';
import {
  SOP_LLM_MAX_ATTEMPTS,
  sopLlmRetryDelayMs,
  type SopLlmFailure,
} from './sop-llm.retry';

/** 어댑터가 `LlmService` 에서 쓰는 것. 테스트는 가짜를 넣는다. */
export type SopLlmChatService = Pick<LlmService, 'chat' | 'resolveConfig'>;

/** 노드 설정의 모델 설정 ID 와 모델 ID 한 쌍(`CLE-NODE-SOP-CONFIG`). 설정 ID 가 비면 워크스페이스 기본 설정이다. */
export interface SopLlmModelChoice {
  llmConfigId: string | null;
  /** 비면 모델 설정의 기본 모델 */
  model?: string | null;
}

/** chat 시도 하나의 기록. 노드가 그 턴 `turnDebug` 항목의 `llmCalls[callIndex]` 에 싣는다. */
export interface SopLlmCallRecordEvent {
  turnIndex: number;
  /** 같은 턴 안의 chat 시도 순번(0부터). 추적 `llm` 이벤트의 `callIndex` 와 같은 값이다. */
  callIndex: number;
  record: LlmCallRecord;
}

export interface SopLlmAdapterOptions {
  /** 판단용(분류 · 추출 · 판정). 노드 설정 `llmConfigId` · `model` */
  judgment: SopLlmModelChoice;
  /** 응답 작성용. 노드 설정 `replyLlmConfigId` · `replyModel`. 설정 ID 가 비면 판단용을 쓴다. */
  reply?: SopLlmModelChoice | null;
  /** 시도마다의 시한(ms). 주지 않으면 `SOP_LLM_CALL_TIMEOUT_MS` 를 읽는다. */
  timeoutMs?: number;
  /** chat 시도마다 요청 · 응답 본문을 받는다. 저장은 노드가 한다. */
  onCallRecord?: (event: SopLlmCallRecordEvent) => void;
}

/** 시간 · 대기. 테스트가 바꾼다. */
export interface SopLlmAdapterClock {
  /** 경과 시간을 재는 단조 시각(ms) */
  now(): number;
  /** 재시도 전 대기. 신호가 끊기면 reject 한다. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** 운영 시계. 테스트가 직접 쓰도록 export 하지만 `index.ts` 공개 export 에는 넣지 않는다. */
export const REAL_CLOCK: SopLlmAdapterClock = {
  now: () => performance.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('aborted'));
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new Error('aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    }),
};

/** chat 시도 하나의 기록에 필요한 값 */
interface AttemptTrace {
  scope: SopLlmScope;
  callIndex: number;
  params: ChatParams;
  startedAt: Date;
  started: number;
}

type Role = 'judgment' | 'compose';

interface ResolvedModel {
  config: ModelConfig;
  model: string;
}

/** 포트 호출 하나에서 쌓는 호출 기록 */
class CallMeta {
  private readonly startedAt: number;
  private input = 0;
  private output = 0;
  private thinking: number | undefined;
  private counted = false;
  model: string | undefined;
  finish: SopLlmCallMeta['finish'];
  callIndex: number | undefined;

  constructor(
    private readonly prompt: SopPrompt,
    private readonly provider: string | undefined,
    private readonly clock: SopLlmAdapterClock,
  ) {
    this.startedAt = clock.now();
  }

  addResult(result: ChatResult): void {
    this.counted = true;
    this.input += result.usage.inputTokens;
    this.output += result.usage.outputTokens;
    if (result.usage.thinkingTokens !== undefined) {
      this.thinking = (this.thinking ?? 0) + result.usage.thinkingTokens;
    }
    this.model = result.model;
    this.finish = finishOf(result.finishReason);
  }

  build(extra: Partial<SopLlmCallMeta> = {}): SopLlmCallMeta {
    return {
      promptVersion: this.prompt.version,
      promptHash: this.prompt.hash,
      ...(this.provider !== undefined ? { provider: this.provider } : {}),
      ...(this.model !== undefined ? { model: this.model } : {}),
      ...(this.counted
        ? {
            usage: {
              input: this.input,
              output: this.output,
              ...(this.thinking !== undefined
                ? { thinking: this.thinking }
                : {}),
            },
          }
        : {}),
      durationMs: elapsedMs(this.clock, this.startedAt),
      ...(this.finish !== undefined ? { finish: this.finish } : {}),
      ...(this.callIndex !== undefined ? { callIndex: this.callIndex } : {}),
      ...extra,
    };
  }
}

export class SopLlmAdapter implements SopLlmPort {
  /** 턴마다 읽은 모델 설정. 턴이 바뀌면 다시 읽는다. */
  private models: {
    turnIndex: number;
    byRole: Map<Role, ResolvedModel>;
  } | null = null;
  /** 지금 턴의 다음 chat 시도 순번 */
  private calls: { turnIndex: number; next: number } | null = null;

  constructor(
    private readonly llm: SopLlmChatService,
    private readonly options: SopLlmAdapterOptions,
    private readonly clock: SopLlmAdapterClock = REAL_CLOCK,
  ) {}

  classify(
    request: SopClassifyRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopClassifyResult>> {
    return this.askStructured(
      sopClassifyPrompt(request),
      sopClassifyInput(request),
      classifyJsonSchema(request),
      (content) => readClassify(content, request),
      SOP_CLASSIFY_NONE,
      scope,
    );
  }

  extract(
    request: SopExtractRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopExtractResult>> {
    return this.askStructured(
      sopExtractPrompt(),
      sopExtractInput(request),
      extractJsonSchema(request),
      (content) => readExtract(content, request),
      SOP_EXTRACT_NONE,
      scope,
    );
  }

  judge(
    request: SopJudgeRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopJudgeResult>> {
    return this.askStructured(
      sopJudgePrompt(request),
      sopJudgeInput(request),
      SOP_JUDGE_SCHEMA,
      readJudge,
      SOP_JUDGE_UNDECIDABLE,
      scope,
    );
  }

  async compose(
    request: SopComposeRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopComposeResult>> {
    const prompt = sopComposePrompt(request);
    const resolved = await this.resolve('compose', scope);
    const meta = new CallMeta(prompt, resolved.config.provider, this.clock);
    const params: ChatParams = {
      model: resolved.model,
      messages: messages(prompt, sopComposeInput(request)),
    };
    const result = await this.chat(resolved.config, params, scope, meta);
    return {
      result: { text: (result.content ?? '').trim() },
      meta: meta.build(),
    };
  }

  /** 판단 연산: JSON 모드로 묻고 검증한다. 어긋나면 같은 입력으로 한 번 다시 묻는다. */
  private async askStructured<T>(
    prompt: SopPrompt,
    input: string,
    jsonSchema: Record<string, unknown>,
    read: (content: string) => SopLlmParsed<T>,
    fallback: T,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<T>> {
    const resolved = await this.resolve('judgment', scope);
    const meta = new CallMeta(prompt, resolved.config.provider, this.clock);
    const params: ChatParams = {
      model: resolved.model,
      messages: messages(prompt, input),
      responseFormat: 'json',
      jsonSchema,
    };
    for (let ask = 0; ask < 2; ask += 1) {
      const result = await this.chat(resolved.config, params, scope, meta);
      const parsed = read(result.content ?? '');
      if (parsed.ok) return { result: parsed.value, meta: meta.build() };
    }
    return {
      result: structuredClone(fallback),
      meta: meta.build({ schemaViolation: true }),
    };
  }

  /**
   * chat 한 번을 분류별 재시도와 함께 부른다. 빈 응답도 `empty_reply` 로 보고 같은 규칙을 따른다.
   * 재시도 뒤에도 남은 에러는 `SopLlmProviderError` 로 던진다. 메시지에 제공자 원문은 넣지 않는다.
   */
  private async chat(
    config: ModelConfig,
    params: ChatParams,
    scope: SopLlmScope,
    meta: CallMeta,
  ): Promise<ChatResult> {
    const context: LlmCallContext = {
      workflowId: scope.workflowId,
      executionId: scope.executionId,
      nodeExecutionId: scope.nodeExecutionId,
    };
    const opts: LlmCallOptions = {
      disableInnerRetry: true,
      timeoutMs: this.options.timeoutMs ?? sopLlmCallTimeoutMs(),
      ...(scope.signal ? { signal: scope.signal } : {}),
    };
    const retries = new Map<SopLlmErrorKind, number>();
    for (let attempt = 1; ; attempt += 1) {
      throwIfAborted(scope.signal);
      const callIndex = this.nextCallIndex(scope.turnIndex);
      meta.callIndex = callIndex;
      const trace: AttemptTrace = {
        scope,
        callIndex,
        params,
        startedAt: new Date(),
        started: this.clock.now(),
      };
      const outcome = await this.attemptOnce(
        config,
        context,
        opts,
        meta,
        trace,
      );
      if ('result' in outcome) return outcome.result;
      const { failure } = outcome;
      const used = retries.get(failure.kind) ?? 0;
      const wait =
        attempt < SOP_LLM_MAX_ATTEMPTS
          ? sopLlmRetryDelayMs(failure, used)
          : null;
      if (wait === null) {
        throw new SopLlmProviderError(
          failure.kind,
          providerErrorMessage(failure),
          meta.build(),
          failure.kind === 'rate_limit' ? failure.retryAfterMs : null,
        );
      }
      retries.set(failure.kind, used + 1);
      if (wait > 0) {
        try {
          await this.clock.sleep(wait, scope.signal);
        } catch (err) {
          if (scope.signal?.aborted) throw new SopTurnAbortedError();
          throw err;
        }
      }
    }
  }

  /**
   * chat 시도 하나를 하고 호출 기록을 남긴다. 성공이면 결과를, 재시도 판정 대상 실패면 실패를 돌려준다.
   * 취소 신호가 끊겼으면 기록한 뒤 `SopTurnAbortedError` 를 던진다.
   */
  private async attemptOnce(
    config: ModelConfig,
    context: LlmCallContext,
    opts: LlmCallOptions,
    meta: CallMeta,
    trace: AttemptTrace,
  ): Promise<
    { result: ChatResult } | { failure: SopLlmFailure & { status?: number } }
  > {
    let failure: SopLlmFailure & { status?: number };
    let responsePayload: unknown;
    try {
      const result = await this.llm.chat(config, trace.params, context, opts);
      meta.addResult(result);
      responsePayload = result;
      if (result.content !== null && result.content.trim() !== '') {
        this.record(trace, result);
        return { result };
      }
      failure = {
        kind: 'empty_reply',
        retryAfterMs: null,
        finishReason: result.finishReason,
      };
    } catch (err) {
      if (trace.scope.signal?.aborted) {
        this.record(trace, abortedPayload());
        throw new SopTurnAbortedError();
      }
      failure = classifySopLlmError(err);
      responsePayload = {
        error: {
          kind: failure.kind,
          ...(failure.status !== undefined ? { status: failure.status } : {}),
        },
      };
    }
    this.record(trace, responsePayload);
    return { failure };
  }

  /** 역할의 모델 설정과 모델 ID. 턴 안에서는 한 번만 읽는다. 설정을 읽지 못하면 `auth`(상담 설정 문제)로 던진다. */
  private async resolve(
    role: Role,
    scope: SopLlmScope,
  ): Promise<ResolvedModel> {
    throwIfAborted(scope.signal);
    if (this.models?.turnIndex !== scope.turnIndex) {
      this.models = { turnIndex: scope.turnIndex, byRole: new Map() };
    }
    const cached = this.models.byRole.get(role);
    if (cached) return cached;
    const reply = this.options.reply;
    const choice =
      role === 'compose' && reply?.llmConfigId?.trim()
        ? reply
        : this.options.judgment;
    let config: ModelConfig;
    try {
      config = await this.llm.resolveConfig(
        choice.llmConfigId?.trim() || undefined,
        scope.workspaceId,
      );
    } catch (err) {
      if (isConfigMissingError(err)) {
        throw new SopLlmProviderError(
          'auth',
          'SOP LLM 모델 설정을 읽지 못했습니다',
          null,
        );
      }
      throw err;
    }
    const resolved: ResolvedModel = {
      config,
      model: choice.model?.trim() || config.defaultModel,
    };
    this.models.byRole.set(role, resolved);
    return resolved;
  }

  private nextCallIndex(turnIndex: number): number {
    if (this.calls?.turnIndex !== turnIndex) {
      this.calls = { turnIndex, next: 0 };
    }
    const index = this.calls.next;
    this.calls.next += 1;
    return index;
  }

  private record(trace: AttemptTrace, responsePayload: unknown): void {
    if (!this.options.onCallRecord) return;
    const durationMs = elapsedMs(this.clock, trace.started);
    this.options.onCallRecord({
      turnIndex: trace.scope.turnIndex,
      callIndex: trace.callIndex,
      record: {
        requestPayload: trace.params,
        responsePayload,
        durationMs,
        startedAt: trace.startedAt.toISOString(),
        // 종료 시각은 벽시계가 아니라 단조 시계로 잰 경과 시간을 시작 시각에 더해 만든다.
        finishedAt: new Date(
          trace.startedAt.getTime() + durationMs,
        ).toISOString(),
      },
    });
  }
}

function elapsedMs(clock: SopLlmAdapterClock, start: number): number {
  return Math.max(0, Math.round(clock.now() - start));
}

function messages(prompt: SopPrompt, input: string): ChatMessage[] {
  return [
    { role: 'system', content: prompt.system },
    { role: 'user', content: input },
  ];
}

function finishOf(
  reason: ChatResult['finishReason'],
): SopLlmCallMeta['finish'] {
  if (reason === 'stop' || reason === 'length') return reason;
  return 'other';
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new SopTurnAbortedError();
}

function abortedPayload(): unknown {
  return { error: { kind: 'aborted' } };
}

function providerErrorMessage(
  failure: SopLlmFailure & { status?: number },
): string {
  const status = failure.status !== undefined ? `, HTTP ${failure.status}` : '';
  return `SOP LLM 호출 실패(${failure.kind}${status})`;
}

/** 모델 설정이 없거나(404) 기본 설정이 없다(400). DB 장애 같은 다른 에러는 그대로 던진다. */
function isConfigMissingError(err: unknown): boolean {
  const status = classifySopLlmError(err).status;
  return status === 400 || status === 404;
}
