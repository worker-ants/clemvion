import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { errorMessage } from '../../../common/utils/error-message';
import { LlmService } from '../../llm/llm.service';
import { extractRetryAfterMs } from '../../../shared/utils/retry-after';
import { retryWithBackoff } from '../../knowledge-base/utils/retry-with-backoff.util';
import { sanitizeLlmErrorMessage } from '../../llm/utils/sanitize-error.util';
import { withAbortTimeout } from '../../llm/utils/with-timeout.util';
import { isUsableEmbeddingBatch } from '../book/procedure-book-approval-inputs';
import type { SopInboxEmbedResultDto } from './dto/responses/sop-inbox-response.dto';
import { SopInboxBooks, type SopInboxUsableEmbedding } from './sop-inbox-books';
import { normalizeInboxText } from './sop-inbox-grouping';
import {
  findInboxEntries,
  hasEmbeddableText,
  type SopInboxScope,
} from './sop-inbox-item.query';
import {
  saveInboxEmbeddings,
  type SopInboxItemRef,
} from './sop-inbox-record.store';

/** 모델 호출 한 번에 싣는 글 수. `LlmService.embed` 가 나누는 크기와 같아서 호출마다 저장한다. */
const TEXTS_PER_CALL = 20;
/** 재시도를 합쳐 묶음 하나에 쓰는 시한. 100건을 다섯 번에 나눠 불러도 앞단 프록시가 흔히 쓰는 60초를 넘지 않는다. */
const CALL_TIMEOUT_MS = 10_000;
const CALL_MAX_RETRIES = 2;
const CALL_RETRY_BASE_DELAY_MS = 1_000;

/** 항목 원문의 임베딩 계산. 근거: NERV `CLE-SOP-INBOX` 「임베딩」. */
@Injectable()
export class SopInboxEmbedService {
  private readonly logger = new Logger(SopInboxEmbedService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly books: SopInboxBooks,
    private readonly llm: LlmService,
  ) {}

  async embed(
    workspaceId: string,
    bookId: string,
    ids: readonly number[],
  ): Promise<SopInboxEmbedResultDto> {
    await this.books.assertExists(workspaceId, bookId);
    const version = await this.books.latest(workspaceId, bookId);
    const usable = await this.books.usableEmbedding(workspaceId, version);
    if (!usable) return { state: 'unavailable', embedded: 0 };

    const scope = { workspaceId, bookId };
    const texts = [...(await this.readTexts(scope, usable, ids))];
    let embedded = 0;
    for (let start = 0; start < texts.length; start += TEXTS_PER_CALL) {
      const batch = texts.slice(start, start + TEXTS_PER_CALL);
      const vectors = await this.callModel(
        usable,
        batch.map(([text]) => text),
      );
      if (!vectors) return { state: 'failed', embedded };
      embedded += await saveInboxEmbeddings(
        this.dataSource,
        scope,
        usable.setting,
        batch.flatMap(([, items], index) =>
          items.map((item) => ({ ...item, vector: vectors[index] })),
        ),
      );
    }
    return { state: 'done', embedded };
  }

  /** 임베딩이 없는 항목을 정리한 글로 모은다. 글이 같은 항목은 한 번만 계산한다. */
  private async readTexts(
    scope: SopInboxScope,
    { setting }: SopInboxUsableEmbedding,
    ids: readonly number[],
  ): Promise<Map<string, SopInboxItemRef[]>> {
    const entries = await findInboxEntries(
      this.dataSource.manager,
      scope,
      setting,
      ids,
    );
    const texts = new Map<string, SopInboxItemRef[]>();
    for (const entry of [...entries].sort((a, b) => a.id - b.id)) {
      if (entry.embedded || !hasEmbeddableText(entry)) continue;
      const text = normalizeInboxText(entry.text);
      const items = texts.get(text) ?? [];
      items.push({ id: entry.id, executionId: entry.executionId });
      texts.set(text, items);
    }
    return texts;
  }

  /** 쓸 수 없는 벡터를 받았거나 호출이 실패했으면 null */
  private async callModel(
    { setting, config }: SopInboxUsableEmbedding,
    texts: string[],
  ): Promise<number[][] | null> {
    try {
      // 실행 중의 고객 발화와 같은 입력 유형으로 만든다
      const call = (): Promise<unknown[]> =>
        this.llm.embed(
          config,
          texts,
          setting.model,
          { timeoutMs: CALL_TIMEOUT_MS, disableInnerRetry: true },
          'query',
        );
      const vectors = await withAbortTimeout(
        (signal) =>
          retryWithBackoff(call, {
            signal,
            maxRetries: CALL_MAX_RETRIES,
            baseDelayMs: CALL_RETRY_BASE_DELAY_MS,
            minDelayMs: (err) => extractRetryAfterMs(err) ?? 0,
          }),
        CALL_TIMEOUT_MS,
      );
      if (isUsableEmbeddingBatch(vectors, texts.length)) return vectors;
      this.logger.warn('SOP inbox embedding returned unusable vectors');
    } catch (err) {
      this.logger.warn(
        `SOP inbox embedding failed: ${sanitizeLlmErrorMessage(errorMessage(err))}`,
      );
    }
    return null;
  }
}
