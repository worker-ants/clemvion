/**
 * 작성 실행 하나의 모델 호출. 근거: NERV `CLE-SOP-AUTHOR` 「모델과 사용량」, `CLE-SOP-AUTHOR-PROPOSAL` 「모델에 주는 말」 ·
 * 「답의 길이」.
 *
 * - 시한과 재시도는 SOP LLM 연산과 같은 규칙을 쓴다. 온도와 모델 설정의 기본 파라미터는 보내지 않는다.
 * - `chat` 을 부를 때마다 하나로 센다. 다시 묻기, 나눠 묻기, 재시도, 출력 한도를 빼고 다시 부르기도 센다.
 * - 제공자의 에러 글에는 보낸 요청의 일부가 들어 있을 수 있어 던지는 에러에 옮기지 않는다.
 */
import type { ChatResult } from '../../llm/interfaces/llm-client.interface';
import type { LlmService } from '../../llm/llm.service';
import type { ModelConfig } from '../../model-config/entities/model-config.entity';
import { REAL_CLOCK, type SopLlmAdapterClock } from '../llm/sop-llm.adapter';
import { sopLlmCallTimeoutMs } from '../llm/sop-llm.config';
import { classifySopLlmError } from '../llm/sop-llm.errors';
import {
  SOP_LLM_MAX_ATTEMPTS,
  sopLlmRetryDelayMs,
  type SopLlmFailure,
} from '../llm/sop-llm.retry';
import type { SopLlmErrorKind } from '../runner/sop-runner.types';
import type { SopAuthoringQuestion } from './proposal/sop-authoring-prompts';
import { SOP_AUTHORING_MAX_OUTPUT_TOKENS } from './sop-authoring.config';
import type { SopAuthoringUsage } from './sop-authoring.types';

/** 쓸 답을 받지 못한 이유 */
export type SopAuthoringNoAnswer =
  /** 답이 길이 한도에서 끊겼다 */
  | 'length'
  /** 다시 물어도 형식에 맞지 않았다 */
  | 'format'
  /** 모델 호출 상한에 닿았다 */
  | 'call_limit'
  /** 재시도까지 했지만 제공자가 답하지 못했다 */
  | 'provider';

export type SopAuthoringAnswer<T> =
  { ok: true; value: T } | { ok: false; reason: SopAuthoringNoAnswer };

/** 모델에 묻는 함수. 제안 만들기는 이것만 알고 테스트는 가짜를 넣는다. */
export type SopAuthoringAsk = <T>(
  question: SopAuthoringQuestion<T>,
  signal: AbortSignal,
) => Promise<SopAuthoringAnswer<T>>;

/** 제공자가 인증 · 사용 한도 · 잘못된 요청으로 거절했다. 나머지 호출도 같은 이유로 실패하므로 작성 실행을 끝낸다. */
export class SopAuthoringModelError extends Error {
  constructor(
    readonly kind: SopLlmErrorKind | 'no_outline',
    readonly status?: number,
  ) {
    super(`The model could not be used (${kind})`);
    this.name = 'SopAuthoringModelError';
  }
}

export interface SopAuthoringLlmOptions {
  config: ModelConfig;
  model: string;
  /** 모델 호출 수의 상한 */
  maxCalls: number;
  timeoutMs?: number;
  clock?: Pick<SopLlmAdapterClock, 'sleep'>;
}

const RUN_WITHOUT_EXECUTION = {
  workflowId: null,
  executionId: null,
  nodeExecutionId: null,
};

type Attempt =
  | { ok: true; result: ChatResult }
  /** 출력 한도 때문일 수 있는 거절. 한도를 빼고 바로 다시 부른다. */
  | { ok: false; rejectedLimit: true }
  | { ok: false; rejectedLimit: false; failure: SopLlmFailure };

export class SopAuthoringLlm {
  /** 답을 받은 호출의 토큰 합계 */
  readonly usage: SopAuthoringUsage = { input: 0, output: 0 };
  private calls = 0;
  /** 출력 한도를 보내는가. 한도를 뺀 호출이 성공하면 남은 호출에도 보내지 않는다. */
  private sendsLimit = true;

  constructor(
    private readonly llm: Pick<LlmService, 'chat'>,
    private readonly options: SopAuthoringLlmOptions,
  ) {}

  /** 지금까지 부른 수 */
  get callCount(): number {
    return this.calls;
  }

  /**
   * 한 가지를 묻는다. 형식에 맞지 않는 답이면 같은 내용으로 한 번만 다시 묻는다.
   *
   * @throws {SopAuthoringModelError} 다시 불러도 소용없는 거절
   * @throws `signal` 이 끊기면 끊은 이유를 던진다
   */
  readonly ask: SopAuthoringAsk = async (question, signal) => {
    for (let turn = 0; turn < 2; turn += 1) {
      const reply = await this.reply(question, signal);
      if (!reply.ok) return reply;
      const value = question.read(reply.value);
      if (value !== null) return { ok: true, value };
    }
    return { ok: false, reason: 'format' };
  };

  /** 끊기지 않은 글 하나를 받는다. 재시도는 여기서만 한다. */
  private async reply(
    question: SopAuthoringQuestion<unknown>,
    signal: AbortSignal,
  ): Promise<SopAuthoringAnswer<string>> {
    const retries = new Map<SopLlmErrorKind, number>();
    let withLimit = this.sendsLimit;
    let attempts = 0;
    while (this.calls < this.options.maxCalls) {
      const attempt = await this.call(question, withLimit, signal);
      if (!attempt.ok && attempt.rejectedLimit) {
        withLimit = false;
        continue;
      }
      attempts += 1;
      if (attempt.ok) {
        if (!withLimit) this.sendsLimit = false;
        const { content, finishReason } = attempt.result;
        if (finishReason === 'length') return { ok: false, reason: 'length' };
        if (content?.trim()) return { ok: true, value: content };
      }
      const failure: SopLlmFailure = attempt.ok
        ? {
            kind: 'empty_reply',
            retryAfterMs: null,
            finishReason: attempt.result.finishReason,
          }
        : attempt.failure;
      const retried = retries.get(failure.kind) ?? 0;
      const delay = sopLlmRetryDelayMs(failure, retried);
      if (delay === null || attempts >= SOP_LLM_MAX_ATTEMPTS) {
        return { ok: false, reason: 'provider' };
      }
      retries.set(failure.kind, retried + 1);
      if (delay > 0) await this.sleep(delay, signal);
    }
    return { ok: false, reason: 'call_limit' };
  }

  private async call(
    question: SopAuthoringQuestion<unknown>,
    withLimit: boolean,
    signal: AbortSignal,
  ): Promise<Attempt> {
    signal.throwIfAborted();
    this.calls += 1;
    try {
      const result = await this.llm.chat(
        this.options.config,
        {
          model: this.options.model,
          messages: [
            { role: 'system', content: question.system },
            { role: 'user', content: question.user },
          ],
          responseFormat: 'json',
          jsonSchema: question.jsonSchema,
          ...(withLimit ? { maxTokens: SOP_AUTHORING_MAX_OUTPUT_TOKENS } : {}),
        },
        RUN_WITHOUT_EXECUTION,
        {
          timeoutMs: this.options.timeoutMs ?? sopLlmCallTimeoutMs(),
          disableInnerRetry: true,
          signal,
        },
      );
      this.usage.input += result.usage.inputTokens;
      this.usage.output += result.usage.outputTokens;
      return { ok: true, result };
    } catch (error) {
      signal.throwIfAborted();
      const { kind, status, retryAfterMs } = classifySopLlmError(error);
      if (withLimit && (status === 400 || status === 422)) {
        return { ok: false, rejectedLimit: true };
      }
      if (kind === 'auth' || kind === 'quota' || kind === 'invalid_request') {
        throw new SopAuthoringModelError(kind, status);
      }
      return {
        ok: false,
        rejectedLimit: false,
        failure: { kind, retryAfterMs },
      };
    }
  }

  private async sleep(ms: number, signal: AbortSignal): Promise<void> {
    try {
      await (this.options.clock ?? REAL_CLOCK).sleep(ms, signal);
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    }
  }
}
