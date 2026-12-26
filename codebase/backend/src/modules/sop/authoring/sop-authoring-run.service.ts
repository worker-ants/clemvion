import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import {
  isPostgresUniqueViolation,
  pgErrorConstraint,
} from '../../../common/db/pg-error';
import { withTimeout } from '../../../common/utils/with-timeout';
import type { ModelConfig } from '../../model-config/entities/model-config.entity';
import { ModelConfigService } from '../../model-config/model-config.service';
import { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { procedureBookNotFound } from '../procedure-books/procedure-book-exceptions';
import { assertProcedureBookExists } from '../procedure-books/procedure-book-lookup';
import {
  SopAuthoringRunDto,
  SopAuthoringRunListDto,
} from './dto/responses/sop-authoring-run-response.dto';
import { authoringErrorKind } from './sop-authoring-error-kind';
import {
  authoringRunInProgress,
  authoringRunNotFound,
  authoringRunQueueUnavailable,
} from './sop-authoring-exceptions';
import {
  presentAuthoringRun,
  presentAuthoringRunSummary,
} from './sop-authoring-presenter';
import {
  findActiveAuthoringRunId,
  findAuthoringRunRow,
  listAuthoringRunRows,
} from './sop-authoring-run.query';
import {
  SOP_AUTHORING_RUN_QUEUE,
  type SopAuthoringRunJob,
} from './sop-authoring-run.queue';
import {
  cancelQueuedAuthoringRun,
  dropQueuedAuthoringRun,
  insertAuthoringRun,
  interruptStaleAuthoringRuns,
  requestAuthoringRunCancel,
  type SopAuthoringScope,
} from './sop-authoring-run.store';
import type {
  SopAuthoringRunStatus,
  SopAuthoringSource,
} from './sop-authoring.types';
import {
  type SopAuthoringSourceInput,
  SopAuthoringSourceReader,
} from './source/sop-authoring-source-reader';
import { SopAuthoringSourceStore } from './source/sop-authoring-source-store';

/** 원문과 작업을 Redis 에 넣기를 기다리는 시간. Redis 에 닿지 않으면 `add` 가 끝나지 않는다. */
const ENQUEUE_TIMEOUT_MS = 5_000;
/** 막고 있던 작성 실행이 바로 끝났을 때 다시 만들어 보는 횟수 */
const CREATE_ATTEMPTS = 3;
const ACTIVE_INDEX = 'uq_sop_authoring_run_procedure_book_active';

export interface StartSopAuthoringRun extends SopAuthoringSourceInput {
  modelConfigId?: string;
}

const isActive = (status: SopAuthoringRunStatus): boolean =>
  status === 'queued' || status === 'running';

/**
 * 작성 실행의 요청 · 조회 · 취소. 근거: NERV `CLE-SOP-AUTHOR` 「작성 실행」 · 「API」.
 *
 * 제안은 큐 워커(`SopAuthoringRunProcessor`)가 만든다. 여기서는 모델을 부르지 않는다.
 */
@Injectable()
export class SopAuthoringRunService {
  private readonly logger = new Logger(SopAuthoringRunService.name);

  constructor(
    @InjectRepository(ProcedureBook)
    private readonly bookRepository: Repository<ProcedureBook>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @InjectQueue(SOP_AUTHORING_RUN_QUEUE)
    private readonly queue: Queue<SopAuthoringRunJob>,
    private readonly modelConfigs: ModelConfigService,
    private readonly reader: SopAuthoringSourceReader,
    private readonly sources: SopAuthoringSourceStore,
  ) {}

  async start(
    scope: SopAuthoringScope,
    userId: string,
    { modelConfigId, ...input }: StartSopAuthoringRun,
  ): Promise<SopAuthoringRunDto> {
    await this.assertBook(scope);
    const config = await this.modelConfigs.resolveConfig(
      modelConfigId,
      scope.workspaceId,
      'chat',
    );
    // 파일을 읽기 전에 거절한다. PDF 를 읽는 자리는 서버 전체가 함께 쓴다. 동시에 온 요청은 `create` 가 가린다.
    const db = this.dataSource.manager;
    await interruptStaleAuthoringRuns(db, scope);
    const active = await findActiveAuthoringRunId(db, scope);
    if (active) throw authoringRunInProgress(active);
    const source = await this.reader.read(input);
    const runId = await this.create(scope, userId, source, config);
    await this.enqueue(runId, source);
    const run = await this.requireRun(scope, runId);
    // 원문을 넣는 사이에 취소했으면 취소할 때는 지울 원문이 없었다.
    if (!isActive(run.status)) await this.forget(runId);
    return run;
  }

  async list(scope: SopAuthoringScope): Promise<SopAuthoringRunListDto> {
    await this.assertBook(scope);
    const db = this.dataSource.manager;
    let rows = await listAuthoringRunRows(db, scope);
    if (
      rows.some(({ status }) => isActive(status)) &&
      (await interruptStaleAuthoringRuns(db, scope))
    ) {
      rows = await listAuthoringRunRows(db, scope);
    }
    return { items: rows.map(presentAuthoringRunSummary) };
  }

  async get(
    scope: SopAuthoringScope,
    runId: string,
  ): Promise<SopAuthoringRunDto> {
    const run = await this.requireRun(scope, runId);
    if (!isActive(run.status)) return run;
    return (await interruptStaleAuthoringRuns(this.dataSource.manager, scope))
      ? this.requireRun(scope, runId)
      : run;
  }

  /**
   * 취소를 요청한다. 아직 시작하지 않았으면 바로 끝내고 도는 중이면 워커가 다음 진행 신호 때 멈춘다. 이미 끝났으면 그대로
   * 돌려준다.
   */
  async cancel(
    scope: SopAuthoringScope,
    runId: string,
  ): Promise<SopAuthoringRunDto> {
    const run = await this.get(scope, runId);
    if (!isActive(run.status)) return run;
    const db = this.dataSource.manager;
    if (await cancelQueuedAuthoringRun(db, runId)) await this.forget(runId);
    else await requestAuthoringRunCancel(db, runId);
    return this.requireRun(scope, runId);
  }

  /** 행을 만든다. 절차집에 끝나지 않은 작성 실행이 있으면 부분 유니크 인덱스가 막고 409 로 답한다. */
  private async create(
    scope: SopAuthoringScope,
    userId: string,
    source: SopAuthoringSource,
    config: ModelConfig,
  ): Promise<string> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const runId = await this.dataSource.transaction((manager) =>
          insertAuthoringRun(manager, {
            scope,
            source,
            modelConfigId: config.id,
            model: config.defaultModel,
            requestedBy: userId,
          }),
        );
        if (runId === null) throw procedureBookNotFound();
        return runId;
      } catch (err) {
        if (
          !isPostgresUniqueViolation(err) ||
          pgErrorConstraint(err) !== ACTIVE_INDEX
        ) {
          throw err;
        }
        const active = await findActiveAuthoringRunId(
          this.dataSource.manager,
          scope,
        );
        if (active) throw authoringRunInProgress(active);
        if (attempt >= CREATE_ATTEMPTS) throw err;
      }
    }
  }

  /**
   * 원문을 Redis 에 두고 작업을 큐에 넣는다. 넣지 못하면 만든 행을 지우고 503 으로 답한다. 시한이 지난 뒤에 들어간 작업은
   * 행이 없어 아무것도 하지 않는다.
   */
  private async enqueue(
    runId: string,
    source: SopAuthoringSource,
  ): Promise<void> {
    const put = async (): Promise<void> => {
      await this.sources.put(runId, source);
      await this.queue.add(
        'run',
        { runId },
        {
          jobId: runId,
          attempts: 1,
          removeOnComplete: true,
          // 워커는 실패를 행에 남기고 작업은 늘 성공으로 끝낸다. DB 에러로 작업이 실패했을 때만 남는다.
          removeOnFail: 100,
        },
      );
    };
    try {
      await withTimeout(put(), ENQUEUE_TIMEOUT_MS, 'authoring run enqueue');
    } catch (err) {
      this.logger.error(
        `authoring run ${runId} could not be queued: ${authoringErrorKind(err)}`,
      );
      // 응답은 늦었지만 작업은 들어가 워커가 이미 시작했을 수 있다. 그때는 지우지 않고 그대로 받는다.
      if (await dropQueuedAuthoringRun(this.dataSource.manager, runId)) {
        // Redis 가 답하지 않는 중일 수 있어 기다리지 않는다.
        void this.forget(runId);
        throw authoringRunQueueUnavailable();
      }
    }
  }

  /** 쓰지 않을 원문을 지운다. 지우지 못해도 시한이 지나면 사라진다. */
  private async forget(runId: string): Promise<void> {
    try {
      await withTimeout(
        this.sources.drop(runId),
        ENQUEUE_TIMEOUT_MS,
        'authoring source drop',
      );
    } catch (err) {
      this.logger.warn(
        `authoring run ${runId} source was not deleted: ${authoringErrorKind(err)}`,
      );
    }
  }

  private async requireRun(
    scope: SopAuthoringScope,
    runId: string,
  ): Promise<SopAuthoringRunDto> {
    const row = await findAuthoringRunRow(
      this.dataSource.manager,
      scope,
      runId,
    );
    if (row) return presentAuthoringRun(row);
    await this.assertBook(scope);
    throw authoringRunNotFound();
  }

  private assertBook({
    workspaceId,
    bookId,
  }: SopAuthoringScope): Promise<void> {
    return assertProcedureBookExists(this.bookRepository, bookId, workspaceId);
  }
}
