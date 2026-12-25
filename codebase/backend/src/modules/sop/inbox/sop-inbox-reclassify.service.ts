import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import pLimit from 'p-limit';
import { DataSource } from 'typeorm';
import { LlmService } from '../../llm/llm.service';
import type { SopLlmModelChoice } from '../llm/sop-llm.adapter';
import { SopLlmAdapterFactory } from '../llm/sop-llm.adapter.factory';
import {
  classifySopMessage,
  SopTurnAbortedError,
  type SopBookVersion,
  type SopClock,
} from '../runner';
import { sopServerLimits, type SopServerLimits } from '../sop-limits.config';
import { SopQueryEmbedder } from '../tool/sop-query-embedder';
import { SopToolExecutor } from '../tool/sop-tool-executor';
import type {
  SopInboxReclassifiedItemDto,
  SopInboxReclassifyResultDto,
} from './dto/responses/sop-inbox-response.dto';
import { SopInboxBooks } from './sop-inbox-books';
import {
  buildInboxHistory,
  readInboxHistoryEvents,
  type SopInboxHistoryEvent,
} from './sop-inbox-history';
import {
  findInboxEntries,
  type SopInboxEntry,
  type SopInboxScope,
} from './sop-inbox-item.query';
import {
  readInboxNodeModels,
  SOP_INBOX_DEFAULT_MODEL,
} from './sop-inbox-model.query';
import { SopInboxLabels } from './sop-inbox-presenter';
import {
  leaseInboxItems,
  releaseInboxLeases,
  saveInboxResult,
  type SopInboxClassification,
  type SopInboxLeaseState,
} from './sop-inbox-record.store';
import {
  isOpenInboxStatus,
  type SopInboxFailureReason,
  type SopInboxSkipReason,
  type SopInboxStatus,
} from './sop-inbox.types';

/** 함께 분류하는 항목 수 */
const CONCURRENCY = 4;
/** 요청 전체의 시한. 앞단 프록시가 흔히 쓰는 60초보다 짧다. */
const TIME_LIMIT_MS = 45_000;

const SYSTEM_CLOCK: SopClock = {
  now: () => new Date(),
  monotonicMs: () => performance.now(),
};

const SKIP_REASON_OF: Readonly<
  Record<Exclude<SopInboxLeaseState, 'leased'>, SopInboxSkipReason>
> = {
  in_progress: 'in_progress',
  not_open: 'not_open',
  gone: 'not_found',
};

/** 원문이 있고 고객 정보가 지워지지 않아 분류할 수 있는 항목 */
type ClassifiableEntry = SopInboxEntry & { text: string };

/** 요청 하나에서 모든 항목이 함께 쓰는 값 */
interface RunContext {
  scope: SopInboxScope;
  userId: string;
  version: SopBookVersion;
  labels: SopInboxLabels;
  limits: SopServerLimits;
  leaseToken: string;
  signal: AbortSignal;
  models: ReadonlyMap<string, SopLlmModelChoice>;
  history: ReadonlyMap<number, SopInboxHistoryEvent[]>;
}

/**
 * 항목을 최신 승인 버전으로 다시 분류한다. 근거: NERV `CLE-SOP-INBOX` 「다시 분류」.
 *
 * 분류는 runner 의 `classifySopMessage` 가 한다. 여기서는 대상을 점유하고 앞 대화와 모델 설정을 모아 넘긴 뒤 결과를 저장한다.
 */
@Injectable()
export class SopInboxReclassifyService {
  private readonly logger = new Logger(SopInboxReclassifyService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly books: SopInboxBooks,
    private readonly llmAdapters: SopLlmAdapterFactory,
    private readonly llm: LlmService,
    private readonly embedding: SopQueryEmbedder,
    private readonly tools: SopToolExecutor,
  ) {}

  async reclassify(
    workspaceId: string,
    bookId: string,
    userId: string,
    ids: readonly number[],
  ): Promise<SopInboxReclassifyResultDto> {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), TIME_LIMIT_MS);
    try {
      await this.books.assertExists(workspaceId, bookId);
      const version = await this.books.latest(workspaceId, bookId);
      // 항목은 승인 버전으로 돈 실행에서만 나온다. 승인 버전이 없으면 항목도 없다.
      if (!version) {
        return {
          version: null,
          items: ids.map((id) => skipped(id, 'not_found', null)),
        };
      }
      const results = await this.run(
        { workspaceId, bookId },
        userId,
        version,
        ids,
        deadline.signal,
      );
      return {
        version: version.version,
        items: ids.map(
          (id) => results.get(id) ?? skipped(id, 'not_found', null),
        ),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /** 점유한 항목만 분류하고 끝나면 남은 점유를 푼다. 이 절차집에 없는 항목은 결과에 없다. */
  private async run(
    scope: SopInboxScope,
    userId: string,
    version: SopBookVersion,
    ids: readonly number[],
    signal: AbortSignal,
  ): Promise<Map<number, SopInboxReclassifiedItemDto>> {
    const leaseToken = randomUUID();
    const found = await this.findClassifiable(scope, ids);
    const leased = await this.lease(scope, found.entries, leaseToken);
    const { targets } = leased;
    const results = [...found.skipped, ...leased.skipped];
    if (targets.length > 0) {
      try {
        const context = await this.contextOf(
          { scope, userId, version, leaseToken, signal },
          targets,
        );
        results.push(...(await this.processAll(context, targets)));
      } finally {
        await this.release(scope, targets, leaseToken);
      }
    }
    return new Map(results.map((item) => [item.id, item]));
  }

  /** 분류할 수 있는 항목을 고른다. 나머지는 건너뛴 이유를 붙인다. */
  private async findClassifiable(
    scope: SopInboxScope,
    ids: readonly number[],
  ): Promise<{
    entries: ClassifiableEntry[];
    skipped: SopInboxReclassifiedItemDto[];
  }> {
    const { manager } = this.dataSource;
    const entries: ClassifiableEntry[] = [];
    const others: SopInboxReclassifiedItemDto[] = [];
    for (const entry of await findInboxEntries(manager, scope, null, ids)) {
      if (isClassifiable(entry)) {
        entries.push(entry);
        continue;
      }
      const reason = isOpenInboxStatus(entry.status) ? 'no_input' : 'not_open';
      others.push(skipped(entry.id, reason, entry.status));
    }
    return { entries, skipped: others };
  }

  private async lease(
    scope: SopInboxScope,
    entries: readonly ClassifiableEntry[],
    token: string,
  ): Promise<{
    targets: ClassifiableEntry[];
    skipped: SopInboxReclassifiedItemDto[];
  }> {
    // 결과는 넘긴 항목과 순서가 같다
    const leases = await leaseInboxItems(
      this.dataSource,
      scope,
      entries.map(({ id, executionId }) => ({ id, executionId })),
      token,
    );
    const targets: ClassifiableEntry[] = [];
    const others: SopInboxReclassifiedItemDto[] = [];
    leases.forEach(({ id, state, status }, index) => {
      if (state === 'leased') targets.push(entries[index]);
      else others.push(skipped(id, SKIP_REASON_OF[state], status));
    });
    return { targets, skipped: others };
  }

  /** 점유한 항목의 모델 설정과 앞 대화를 한 번에 읽는다. */
  private async contextOf(
    base: Pick<
      RunContext,
      'scope' | 'userId' | 'version' | 'leaseToken' | 'signal'
    >,
    targets: readonly ClassifiableEntry[],
  ): Promise<RunContext> {
    const { manager } = this.dataSource;
    const { workspaceId } = base.scope;
    const limits = sopServerLimits();
    return {
      ...base,
      labels: new SopInboxLabels(base.version),
      limits,
      models: await readInboxNodeModels(manager, workspaceId, [
        ...new Set(targets.map((entry) => entry.nodeId)),
      ]),
      // 턴 하나는 대화에 한 개 이상을 남기므로 한도만큼의 턴이면 충분하다
      history: await readInboxHistoryEvents(
        manager,
        workspaceId,
        targets,
        limits.historyMessages,
      ),
    };
  }

  /** 한 항목이 에러로 끝나도 나머지는 끝까지 처리해 저장한 뒤 그 에러를 던진다. */
  private async processAll(
    context: RunContext,
    targets: readonly ClassifiableEntry[],
  ): Promise<SopInboxReclassifiedItemDto[]> {
    const limit = pLimit(CONCURRENCY);
    const settled = await Promise.allSettled(
      targets.map((entry) => limit(() => this.process(context, entry))),
    );
    return settled.map((outcome) => {
      if (outcome.status === 'rejected') throw outcome.reason;
      return outcome.value;
    });
  }

  /**
   * 저장하지 못한 항목의 점유를 푼다. 실패해도 저장한 결과나 앞선 에러를 가리지 않도록 로그만 남긴다.
   * 풀지 못한 점유는 점유 시간이 지나면 풀린다.
   */
  private async release(
    scope: SopInboxScope,
    targets: readonly ClassifiableEntry[],
    token: string,
  ): Promise<void> {
    const ids = targets.map(({ id }) => id);
    try {
      await releaseInboxLeases(this.dataSource.manager, scope, ids, token);
    } catch (err) {
      this.logger.warn(
        `보강함 점유를 풀지 못했다 (절차집 ${scope.bookId}, 항목 ${ids.length}건): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async process(
    context: RunContext,
    entry: ClassifiableEntry,
  ): Promise<SopInboxReclassifiedItemDto> {
    const classification = await this.classify(context, entry);
    const status = await saveInboxResult(
      this.dataSource.manager,
      context.scope,
      {
        id: entry.id,
        leaseToken: context.leaseToken,
        version: context.version.version,
        userId: context.userId,
        classification,
      },
    );
    // 분류하는 동안 실행이 지워졌다
    if (status === null) return skipped(entry.id, 'not_found', null);
    return {
      id: entry.id,
      outcome: classification.outcome,
      reason: classification.reason,
      status,
      concept: context.labels.concept(classification.conceptId),
      procedure: context.labels.procedure(classification.procedureId),
    };
  }

  private async classify(
    context: RunContext,
    entry: ClassifiableEntry,
  ): Promise<SopInboxClassification> {
    const { scope, version, labels, limits, signal } = context;
    if (signal.aborted) return failed('time_limit');
    const judgment =
      context.models.get(entry.nodeId) ?? SOP_INBOX_DEFAULT_MODEL;
    if (!(await this.hasModel(judgment, scope.workspaceId))) {
      return failed('model_unavailable');
    }
    try {
      const result = await classifySopMessage(
        {
          version,
          workspaceId: scope.workspaceId,
          principal:
            entry.principalUserId === null
              ? null
              : { userId: entry.principalUserId, source: null },
          history: buildInboxHistory(
            context.history.get(entry.id) ?? [],
            (id) => labels.procedureLabel(id),
            limits.historyMessages,
          ),
          text: entry.text,
          baseConceptId: entry.conceptId,
          limits,
          signal,
        },
        {
          // 어댑터는 턴 번호로 모델 설정과 호출 순번을 기억하므로 함께 도는 항목끼리 나눠 쓰지 않는다
          llm: this.llmAdapters.create({ judgment }),
          tools: this.tools,
          embedding: this.embedding,
          clock: SYSTEM_CLOCK,
        },
      );
      // 시한에 끊긴 임베딩은 후보를 추리지 못한 것으로 돌아온다
      if (result.outcome === 'failed' && signal.aborted) {
        return failed('time_limit');
      }
      return result;
    } catch (err) {
      if (err instanceof SopTurnAbortedError) return failed('time_limit');
      throw err;
    }
  }

  /** 쓸 모델 설정이 있는가. 노드가 고른 설정이 지워졌거나 워크스페이스 기본 설정이 없으면 없다. */
  private async hasModel(
    choice: SopLlmModelChoice,
    workspaceId: string,
  ): Promise<boolean> {
    try {
      await this.llm.resolveConfig(
        choice.llmConfigId ?? undefined,
        workspaceId,
      );
      return true;
    } catch (err) {
      if (
        err instanceof NotFoundException ||
        err instanceof BadRequestException
      ) {
        return false;
      }
      throw err;
    }
  }
}

function isClassifiable(entry: SopInboxEntry): entry is ClassifiableEntry {
  return entry.text !== null && !entry.principalDropped;
}

function failed(reason: SopInboxFailureReason): SopInboxClassification {
  return { outcome: 'failed', reason, conceptId: null, procedureId: null };
}

function skipped(
  id: number,
  reason: SopInboxSkipReason,
  status: SopInboxStatus | null,
): SopInboxReclassifiedItemDto {
  return {
    id,
    outcome: 'skipped',
    reason,
    status,
    concept: null,
    procedure: null,
  };
}
