import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { throwInvalidReferences } from '../../../common/utils/reference-in-scope';
import {
  exceedsMaxRange,
  StatisticsDateRangeResolver,
} from '../../statistics/statistics-date-range';
import type { QuerySopInboxDto } from './dto/query-sop-inbox.dto';
import type {
  SopInboxChangeResultDto,
  SopInboxChangeSkipDto,
  SopInboxDto,
  SopInboxSimilarityDto,
} from './dto/responses/sop-inbox-response.dto';
import type { UpdateSopInboxDto } from './dto/update-sop-inbox.dto';
import { SopInboxBooks } from './sop-inbox-books';
import {
  groupInboxItems,
  planInboxSimilarity,
  sortInboxGroups,
  type SopInboxGroup,
} from './sop-inbox-grouping';
import {
  findInboxItemRefs,
  hasEmbeddableText,
  listInboxEntries,
  type SopInboxEmbeddingSetting,
  type SopInboxEntry,
} from './sop-inbox-item.query';
import { presentInboxGroup, SopInboxLabels } from './sop-inbox-presenter';
import { changeInboxStatus } from './sop-inbox-record.store';
import { findSimilarInboxPairs } from './sop-inbox-similarity.query';
import {
  SOP_INBOX_LIST_LIMIT,
  SOP_INBOX_OPEN_STATUSES,
  SOP_INBOX_SIMILARITY_THRESHOLD,
  SOP_INBOX_STATUSES,
  type SopInboxStatus,
  type SopInboxStatusFilter,
} from './sop-inbox.types';

const STATUSES_OF: Readonly<
  Record<SopInboxStatusFilter, readonly SopInboxStatus[]>
> = {
  open: SOP_INBOX_OPEN_STATUSES,
  resolved: ['resolved'],
  dismissed: ['dismissed'],
  all: SOP_INBOX_STATUSES,
};

/** 보강함 목록과 상태 변경. 근거: NERV `CLE-SOP-INBOX` 「항목」 · 「묶음」 · 「상태 전이」 · 「API」. 모델을 부르지 않는다. */
@Injectable()
export class SopInboxService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly books: SopInboxBooks,
    private readonly dateRangeResolver: StatisticsDateRangeResolver,
  ) {}

  async list(
    workspaceId: string,
    bookId: string,
    query: QuerySopInboxDto,
  ): Promise<SopInboxDto> {
    const range = await this.resolveRange(workspaceId, query);
    await this.books.assertExists(workspaceId, bookId);
    const version = await this.books.latest(workspaceId, bookId);
    const usable = await this.books.usableEmbedding(workspaceId, version);
    const setting = usable?.setting ?? null;
    // 한 건 더 읽어 상한을 넘었는지 본다
    const read = await listInboxEntries(
      this.dataSource.manager,
      { workspaceId, bookId },
      setting,
      {
        ...range,
        statuses: STATUSES_OF[query.status ?? 'open'],
        limit: SOP_INBOX_LIST_LIMIT + 1,
      },
    );
    const entries = read.slice(0, SOP_INBOX_LIST_LIMIT);
    const labels = new SopInboxLabels(version);
    const groups = sortInboxGroups(await this.group(entries, setting));
    return {
      latestVersion: version?.version ?? null,
      limited: read.length > SOP_INBOX_LIST_LIMIT,
      similarity: similarityOf(entries, setting),
      groups: groups.map((group) => presentInboxGroup(group, labels)),
    };
  }

  /** 저장된 상태가 화면에 보인 상태(`from`)와 같은 항목만 바꾼다. */
  async changeStatus(
    workspaceId: string,
    bookId: string,
    userId: string,
    dto: UpdateSopInboxDto,
  ): Promise<SopInboxChangeResultDto> {
    await this.books.assertExists(workspaceId, bookId);
    const scope = { workspaceId, bookId };
    const refs = await findInboxItemRefs(
      this.dataSource.manager,
      scope,
      dto.items.map((item) => item.id),
    );
    const executionOf = new Map(
      refs.map(({ id, executionId }) => [id, executionId]),
    );
    const changed = await changeInboxStatus(this.dataSource, scope, {
      items: dto.items.flatMap(({ id, from }) => {
        const executionId = executionOf.get(id);
        return executionId === undefined ? [] : [{ id, executionId, from }];
      }),
      status: dto.status,
      dismissReason:
        dto.status === 'dismissed' ? (dto.dismissReason ?? null) : null,
      userId,
    });
    const done = new Set(changed);
    const skipped = dto.items
      .filter(({ id }) => !done.has(id))
      .map(({ id }): SopInboxChangeSkipDto => ({
        id,
        reason: executionOf.has(id) ? 'status_changed' : 'not_found',
      }));
    return { changed, skipped };
  }

  /** 기간. 통계의 SOP 탭과 같은 규칙이고 끝 시각은 넣지 않는다. 날짜만 오면 다음 날 0시라 종료일 당일이 모두 들어간다. */
  private async resolveRange(
    workspaceId: string,
    query: QuerySopInboxDto,
  ): Promise<{ from: Date; to: Date }> {
    const range = await this.dateRangeResolver.resolve(workspaceId, query);
    if (query.period === 'custom' && exceedsMaxRange(range)) {
      throwInvalidReferences([
        {
          field: 'startDate',
          message: 'SOP inbox range must be at most 90 days',
        },
      ]);
    }
    return { from: range.startDate, to: range.endDate };
  }

  private async group(
    entries: readonly SopInboxEntry[],
    setting: SopInboxEmbeddingSetting | null,
  ): Promise<SopInboxGroup<SopInboxEntry>[]> {
    // 임베딩을 쓸 수 없으면 글이 같은 항목끼리만 묶는다
    if (!setting) return groupInboxItems(entries, () => null);
    const plan = planInboxSimilarity(
      entries,
      new Set(entries.filter((entry) => entry.embedded).map(({ id }) => id)),
    );
    const pairs = await findSimilarInboxPairs(
      this.dataSource.manager,
      setting,
      plan,
      SOP_INBOX_SIMILARITY_THRESHOLD,
    );
    return groupInboxItems(entries, plan.lookup(pairs));
  }
}

function similarityOf(
  entries: readonly SopInboxEntry[],
  setting: SopInboxEmbeddingSetting | null,
): SopInboxSimilarityDto {
  if (!setting) return { state: 'unavailable', missing: null };
  const missing = entries.filter(
    (entry) => !entry.embedded && hasEmbeddableText(entry),
  ).length;
  return { state: missing > 0 ? 'pending' : 'ready', missing };
}
