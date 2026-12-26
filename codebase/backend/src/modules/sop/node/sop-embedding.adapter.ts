import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { errorMessage } from '../../../common/utils/error-message';
import { LlmService } from '../../llm/llm.service';
import { sanitizeLlmErrorMessage } from '../../llm/utils/sanitize-error.util';
import type { ModelConfig } from '../../model-config/entities/model-config.entity';
import { ModelConfigService } from '../../model-config/model-config.service';
import type {
  SopEmbedRequest,
  SopEmbeddingPort,
} from '../runner/sop-runner.ports';
import { untilAborted } from '../tool/sop-query-embedder';

/** 고객 메시지 임베딩 한 번의 시한(ms). 넘으면 `failed` 다. */
export const SOP_QUERY_EMBED_TIMEOUT_MS = 10_000;

type SopEmbedResult = Awaited<ReturnType<SopEmbeddingPort['embed']>>;

/** 비어 있지 않고 값이 모두 유한한 숫자인 벡터인가 */
function isUsableVector(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === 'number' && Number.isFinite(item))
  );
}

/**
 * runner 의 임베딩 포트. 승인 버전에 기록한 임베딩 설정과 모델로만 고객 메시지를 임베딩한다
 * ([요청 건과 절차 진행](CLE-SOP-TURN-CASE)). 설정이 지워졌거나 임베딩 설정이 아니거나 설정의 모델이 기록한 모델과 다르면
 * `mismatch`, 호출이 실패했거나 시한을 넘겼거나 쓸 수 없는 벡터가 오면 `failed` 다. 워크스페이스 기본 임베딩 설정과는
 * 견주지 않는다. 턴이 중단되면 모델 호출을 기다리지 않고 `failed` 를 돌려주며 429 재시도도 더 하지 않는다.
 */
@Injectable()
export class SopEmbeddingAdapter implements SopEmbeddingPort {
  private readonly logger = new Logger(SopEmbeddingAdapter.name);

  constructor(
    private readonly modelConfigs: ModelConfigService,
    private readonly llm: LlmService,
  ) {}

  async embed(request: SopEmbedRequest): Promise<SopEmbedResult> {
    const { signal } = request;
    if (signal?.aborted) return { ok: false, reason: 'failed' };
    let config: ModelConfig;
    try {
      config = await this.modelConfigs.findEntity(
        request.configId,
        request.workspaceId,
        'embedding',
      );
    } catch (err) {
      if (err instanceof NotFoundException) {
        return { ok: false, reason: 'mismatch' };
      }
      this.logger.warn(
        `SOP embedding config lookup failed (config ${request.configId}): ${errorMessage(err)}`,
      );
      return { ok: false, reason: 'failed' };
    }
    if (config.defaultModel !== request.model) {
      return { ok: false, reason: 'mismatch' };
    }
    if (signal?.aborted) return { ok: false, reason: 'failed' };
    try {
      const vectors = await untilAborted(
        this.llm.embed(
          config,
          [request.text],
          request.model,
          { timeoutMs: SOP_QUERY_EMBED_TIMEOUT_MS, retrySignal: signal },
          'query',
        ),
        signal,
      );
      if (vectors === 'aborted') return { ok: false, reason: 'failed' };
      const [vector] = vectors;
      if (!isUsableVector(vector)) return { ok: false, reason: 'failed' };
      return { ok: true, vector };
    } catch (err) {
      // 제공자 오류 문장에는 고객 메시지나 키가 섞일 수 있어 정리한 문장만 남긴다.
      this.logger.warn(
        `SOP embedding call failed (config ${request.configId}, model ${request.model}): ${sanitizeLlmErrorMessage(errorMessage(err))}`,
      );
      return { ok: false, reason: 'failed' };
    }
  }
}
