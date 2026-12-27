import type { Logger } from '@nestjs/common';
import type { LlmService } from '../../llm/llm.service';
import type { ModelConfig } from '../../model-config/entities/model-config.entity';
import {
  assembleEmbeddingMaps,
  isUsableEmbeddingBatch,
  type ProcedureBookEmbeddingMaps,
  type ProcedureBookEmbeddingTarget,
} from '../book';
import { embeddingFailed } from './procedure-book-exceptions';

/** 임베딩 배치 하나의 시한. 지식 저장소 적재와 같은 값이다(`EmbeddingService`). */
const EMBED_TIMEOUT_MS = 60_000;

/**
 * 대상 하나에 벡터 하나씩 문서 쪽 입력 유형으로 임베딩한다. 호출이 실패하거나 돌아온 벡터를 그대로 쓸 수 없으면
 * 502 `PROCEDURE_BOOK_EMBEDDING_FAILED` 를 던진다. 글을 자르거나 나누지 않는다. 안내 문서 글의 3,000자 한도는 승인
 * 검증이 이미 막았다. 임베딩 호출은 사용량을 기록하지 않는다(`CLE-AI-USAGE`).
 *
 * 승인(`CLE-SOP-BOOK` 「임베딩 저장」)과 초안 시나리오 실행(`CLE-SOP-SCENARIO` 「모델과 임베딩」)이 함께 쓴다.
 *
 * @param retrySignal 끊기면 남은 배치와 재시도를 보내지 않고 그 중단 이유를 던진다. 이미 보낸 요청은 끊지 않는다.
 */
export async function embedProcedureBookTargets(
  llm: Pick<LlmService, 'embed'>,
  logger: Pick<Logger, 'warn'>,
  config: ModelConfig,
  model: string,
  targets: readonly ProcedureBookEmbeddingTarget[],
  retrySignal?: AbortSignal,
): Promise<ProcedureBookEmbeddingMaps> {
  if (targets.length === 0) return assembleEmbeddingMaps([], []);
  let vectors: unknown[];
  try {
    vectors = await llm.embed(
      config,
      targets.map((target) => target.text),
      model,
      { timeoutMs: EMBED_TIMEOUT_MS, retrySignal },
      'document',
    );
  } catch (err) {
    if (retrySignal?.aborted) throw err;
    logger.warn(
      `Procedure book embedding call failed (config ${config.id}, model ${model}, ${targets.length} targets): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    throw embeddingFailed();
  }
  if (!isUsableEmbeddingBatch(vectors, targets.length)) {
    logger.warn(
      `Procedure book embedding returned unusable vectors (config ${config.id}, model ${model}, expected ${targets.length}, got ${vectors.length})`,
    );
    throw embeddingFailed();
  }
  return assembleEmbeddingMaps(targets, vectors);
}
