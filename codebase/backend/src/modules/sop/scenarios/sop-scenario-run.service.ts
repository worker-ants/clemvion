import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource, EntityManager, Repository } from 'typeorm';
import {
  isPostgresUniqueViolation,
  pgErrorConstraint,
} from '../../../common/db/pg-error';
import { errorMessage } from '../../../common/utils/error-message';
import { withTimeout } from '../../../common/utils/with-timeout';
import type { ModelConfig } from '../../model-config/entities/model-config.entity';
import { ModelConfigService } from '../../model-config/model-config.service';
import { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { procedureBookNotFound } from '../procedure-books/procedure-book-exceptions';
import { assertProcedureBookExists } from '../procedure-books/procedure-book-lookup';
import {
  SopScenarioResultDto,
  SopScenarioRunDto,
} from './dto/responses/sop-scenario-run-response.dto';
import { StartSopScenarioRunDto } from './dto/start-sop-scenario-run.dto';
import { sopScenarioDefinitionSchema } from './sop-scenario-definition';
import {
  scenarioDefinitionInvalid,
  scenarioNotFound,
  scenarioResultNotFound,
  scenarioRunInProgress,
  scenarioRunNotFound,
  scenarioRunQueueUnavailable,
  tooManyScenarioTurns,
} from './sop-scenario-exceptions';
import {
  presentScenarioResult,
  presentScenarioRun,
} from './sop-scenario-presenter';
import {
  findActiveScenarioRun,
  findScenarioResultRow,
  findScenarioRunRow,
  listScenarioRunItemRows,
} from './sop-scenario-run.query';
import {
  SOP_SCENARIO_RUN_QUEUE,
  type SopScenarioRunJob,
} from './sop-scenario-run.queue';
import {
  dropQueuedScenarioRun,
  finishScenarioRun,
  insertScenarioRun,
  interruptStaleScenarioRuns,
  lockScenariosForRun,
  requestScenarioRunCancel,
} from './sop-scenario-run.store';
import { SopScenarioTargets } from './sop-scenario-targets';
import type {
  SopScenarioScope,
  SopScenarioTargetRow,
} from './sop-scenario.query';
import { SOP_SCENARIO_RUN_LIMITS } from './sop-scenario.types';

/** 큐에 넣기를 기다리는 시간. Redis 에 닿지 않으면 `add` 가 끝나지 않는다. */
const ENQUEUE_TIMEOUT_MS = 5_000;
/** 막고 있던 시나리오 실행이 바로 끝났을 때 다시 만들어 보는 횟수 */
const CREATE_ATTEMPTS = 3;
const ACTIVE_INDEX = 'uq_sop_scenario_run_workspace_active';

/**
 * 시나리오 실행의 요청 · 조회 · 취소. 근거: NERV `CLE-SOP-SCENARIO` 「시나리오 실행」 · 「API」.
 *
 * 돌리는 일은 큐 워커(`SopScenarioRunProcessor`)가 한다. 여기서는 모델을 부르지 않는다.
 */
@Injectable()
export class SopScenarioRunService {
  private readonly logger = new Logger(SopScenarioRunService.name);

  constructor(
    @InjectRepository(ProcedureBook)
    private readonly bookRepository: Repository<ProcedureBook>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @InjectQueue(SOP_SCENARIO_RUN_QUEUE)
    private readonly queue: Queue<SopScenarioRunJob>,
    private readonly targets: SopScenarioTargets,
    private readonly modelConfigs: ModelConfigService,
  ) {}

  async start(
    scope: SopScenarioScope,
    userId: string,
    dto: StartSopScenarioRunDto,
  ): Promise<SopScenarioRunDto> {
    const target = await this.targets.assertRunnable(scope, dto.target);
    const config = await this.modelConfigs.resolveConfig(
      dto.modelConfigId,
      scope.workspaceId,
      'chat',
    );
    await interruptStaleScenarioRuns(this.dataSource, scope.workspaceId);
    const created = await this.create(scope, userId, dto, target, config);
    await this.enqueue(created.id);
    return created;
  }

  async get(
    scope: SopScenarioScope,
    runId: string,
  ): Promise<SopScenarioRunDto> {
    const run = await this.requireRun(scope, runId);
    if (run.status !== 'queued' && run.status !== 'running') return run;
    await interruptStaleScenarioRuns(this.dataSource, scope.workspaceId);
    return this.requireRun(scope, runId);
  }

  /**
   * 취소를 요청한다. 아직 시작하지 않았으면 바로 끝내고 도는 중이면 워커가 다음 진행 신호 때 멈춘다. 이미 끝났으면 그대로
   * 돌려준다.
   */
  async cancel(
    scope: SopScenarioScope,
    runId: string,
  ): Promise<SopScenarioRunDto> {
    const run = await this.get(scope, runId);
    if (run.status === 'queued') {
      await finishScenarioRun(this.dataSource, runId, 'queued', {
        status: 'cancelled',
      });
    }
    // 읽은 뒤에 워커가 시작했을 수 있어 `queued` 였을 때도 요청한다.
    await requestScenarioRunCancel(this.dataSource.manager, runId);
    return this.requireRun(scope, runId);
  }

  async getResult(
    scope: SopScenarioScope,
    resultId: string,
  ): Promise<SopScenarioResultDto> {
    await this.assertBook(scope);
    const row = await findScenarioResultRow(
      this.dataSource.manager,
      scope,
      resultId,
    );
    if (!row) throw scenarioResultNotFound();
    return presentScenarioResult(row);
  }

  /** 행을 만든다. 워크스페이스에 끝나지 않은 시나리오 실행이 있으면 부분 유니크 인덱스가 막고 409 로 답한다. */
  private async create(
    scope: SopScenarioScope,
    userId: string,
    dto: StartSopScenarioRunDto,
    target: SopScenarioTargetRow,
    config: ModelConfig,
  ): Promise<SopScenarioRunDto> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.dataSource.transaction(async (manager) => {
          const scenarioIds = await this.lockScenarios(
            manager,
            scope,
            dto.scenarioIds,
          );
          const runId = await insertScenarioRun(manager, {
            scope,
            target,
            modelConfigId: config.id,
            model: config.defaultModel,
            requestedBy: userId,
            scenarioIds,
          });
          return this.requireRun(scope, runId, manager);
        });
      } catch (err) {
        if (
          !isPostgresUniqueViolation(err) ||
          pgErrorConstraint(err) !== ACTIVE_INDEX
        ) {
          throw err;
        }
        const active = await findActiveScenarioRun(
          this.dataSource.manager,
          scope.workspaceId,
        );
        if (active) throw scenarioRunInProgress(active);
        if (attempt >= CREATE_ATTEMPTS) throw err;
      }
    }
  }

  /** 시나리오를 잠그고 지금 정의가 돌릴 수 있는 값인지 본다. 하나라도 없으면 404 다. */
  private async lockScenarios(
    manager: EntityManager,
    scope: SopScenarioScope,
    requested: readonly string[],
  ): Promise<string[]> {
    const locked = await lockScenariosForRun(manager, scope, requested);
    if (!locked) throw procedureBookNotFound();
    let turns = 0;
    for (const [index, id] of requested.entries()) {
      const definition = locked.get(id.toLowerCase());
      if (definition === undefined) throw scenarioNotFound();
      const parsed = sopScenarioDefinitionSchema.safeParse(definition);
      if (!parsed.success) {
        throw scenarioDefinitionInvalid(parsed.error, `scenarioIds[${index}]`);
      }
      turns += parsed.data.turns.length;
    }
    if (turns > SOP_SCENARIO_RUN_LIMITS.turns) {
      throw tooManyScenarioTurns(turns, SOP_SCENARIO_RUN_LIMITS.turns);
    }
    return [...requested];
  }

  /**
   * 큐에 넣는다. 넣지 못하면 만든 행을 지우고 503 으로 답한다. 시한이 지난 뒤에 들어간 작업은 행이 없어 아무것도 하지 않는다.
   */
  private async enqueue(runId: string): Promise<void> {
    try {
      await withTimeout(
        this.queue.add(
          'run',
          { runId },
          {
            jobId: runId,
            attempts: 1,
            removeOnComplete: true,
            // 워커는 실패를 행에 남기고 작업은 늘 성공으로 끝낸다. DB 오류로 작업이 실패했을 때만 남는다.
            removeOnFail: 100,
          },
        ),
        ENQUEUE_TIMEOUT_MS,
        'scenario run enqueue',
      );
    } catch (err) {
      this.logger.error(
        `scenario run ${runId} could not be queued: ${errorMessage(err)}`,
      );
      // 응답은 늦었지만 작업은 들어가 워커가 이미 시작했을 수 있다. 그때는 지우지 않고 그대로 받는다.
      if (await dropQueuedScenarioRun(this.dataSource.manager, runId)) {
        throw scenarioRunQueueUnavailable();
      }
    }
  }

  private async requireRun(
    scope: SopScenarioScope,
    runId: string,
    manager: EntityManager = this.dataSource.manager,
  ): Promise<SopScenarioRunDto> {
    const row = await findScenarioRunRow(manager, scope, runId);
    if (!row) {
      await this.assertBook(scope);
      throw scenarioRunNotFound();
    }
    return presentScenarioRun(
      row,
      await listScenarioRunItemRows(manager, runId),
    );
  }

  private assertBook({ workspaceId, bookId }: SopScenarioScope): Promise<void> {
    return assertProcedureBookExists(this.bookRepository, bookId, workspaceId);
  }
}
