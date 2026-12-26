import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { errorMessage } from '../../../common/utils/error-message';
import { LlmService } from '../../llm/llm.service';
import { sanitizeLlmErrorMessage } from '../../llm/utils/sanitize-error.util';
import type { ModelConfig } from '../../model-config/entities/model-config.entity';
import { ModelConfigService } from '../../model-config/model-config.service';
import { isUsableEmbeddingBatch } from '../book/procedure-book-approval-inputs';
import type {
  SopEmbeddingPort,
  SopEmbedRequest,
} from '../runner/sop-runner.ports';

/** 검색어 임베딩 호출 한 번의 시한. 넘기면 `failed` 다. */
export const SOP_QUERY_EMBED_TIMEOUT_MS = 10_000;

type EmbedResult = Awaited<ReturnType<SopEmbeddingPort['embed']>>;

const MISMATCH: EmbedResult = { ok: false, reason: 'mismatch' };
const FAILED: EmbedResult = { ok: false, reason: 'failed' };

/**
 * 검색어 임베딩. 근거: NERV `CLE-SOP-TOOL-SERVICE` 「안내 문서 임베딩」.
 *
 * - 승인 버전에 기록한 임베딩 설정 · 모델로만 만든다. 지금 워크스페이스 기본 설정과 견주지 않는다.
 * - 설정이 지워졌거나 임베딩 설정이 아니거나 설정의 모델이 기록한 모델과 다르면 `mismatch` 다.
 * - 설정을 읽지 못했거나 모델 호출이 실패 · 시한 초과했거나 쓸 수 없는 벡터를 받았으면 `failed` 다.
 * - 입력 유형은 질의 쪽(`query`)이다. 검색어는 저장하지 않는다.
 * - 신호가 끊기면 모델 호출을 기다리지 않고 `failed` 를 돌려준다. 429 재시도도 더 하지 않는다. 시한인지는 부르는 쪽이
 *   신호로 가린다.
 *
 * runner 의 `SopEmbeddingPort` 와 같은 모양이다. 안내 문서 검색 · 보강함 · 시나리오가 쓰고 노드 실행은
 * `SopEmbeddingAdapter` 로 물려받아 쓴다.
 */
@Injectable()
export class SopQueryEmbedder implements SopEmbeddingPort {
  private readonly logger = new Logger(this.constructor.name);

  constructor(
    private readonly configs: ModelConfigService,
    private readonly llm: LlmService,
  ) {}

  async embed(request: SopEmbedRequest): Promise<EmbedResult> {
    const { signal } = request;
    if (signal?.aborted) return FAILED;
    let config: ModelConfig;
    try {
      config = await this.configs.findEntity(
        request.configId,
        request.workspaceId,
        'embedding',
      );
    } catch (err) {
      if (err instanceof NotFoundException) return MISMATCH;
      // DB 조회 오류라 제공자 응답이나 키가 실리지 않는다. 그래서 아래 모델 호출 실패와 달리 정리하지 않는다.
      this.logger.warn(
        `embedding config read failed (config ${request.configId}): ${errorMessage(err)}`,
      );
      return FAILED;
    }
    if (config.defaultModel !== request.model) return MISMATCH;
    if (signal?.aborted) return FAILED;
    let vectors: unknown[] | 'aborted';
    try {
      vectors = await untilAborted(
        this.llm.embed(
          config,
          [request.text],
          request.model,
          { timeoutMs: SOP_QUERY_EMBED_TIMEOUT_MS, retrySignal: signal },
          'query',
        ),
        signal,
      );
    } catch (err) {
      // 제공자 오류 문장은 그대로 남기지 않는다. 지식 저장소 임베딩과 같은 정리 규칙을 쓴다(`CLE-OBS-LOGGING` 「로그 마스킹」).
      this.logger.warn(
        `query embedding failed (config ${request.configId}, model ${request.model}): ${sanitizeLlmErrorMessage(errorMessage(err))}`,
      );
      return FAILED;
    }
    if (vectors === 'aborted') return FAILED;
    if (!isUsableEmbeddingBatch(vectors, 1)) {
      this.logger.warn(
        `query embedding returned an unusable vector (config ${request.configId}, model ${request.model})`,
      );
      return FAILED;
    }
    return { ok: true, vector: vectors[0] };
  }
}

/**
 * `work` 와 신호 중단 가운데 먼저 끝나는 쪽. 신호가 먼저면 `'aborted'` 다. 모델 호출은 상태를 바꾸지 않아 끝까지
 * 기다리지 않는다. 버려진 `work` 의 거절은 `Promise.race` 가 받아 처리되지 않은 거절로 남지 않는다.
 */
export async function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T | 'aborted'> {
  if (!signal) return work;
  let onAbort = (): void => undefined;
  const aborted = new Promise<'aborted'>((resolve) => {
    onAbort = () => resolve('aborted');
  });
  signal.addEventListener('abort', onAbort, { once: true });
  // `work` 를 만드는 동안 끊긴 신호는 이벤트를 다시 내지 않는다.
  if (signal.aborted) onAbort();
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
