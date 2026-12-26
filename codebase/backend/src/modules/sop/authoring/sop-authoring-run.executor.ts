import { HttpException, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { ShutdownStateService } from '../../execution-engine/shutdown/shutdown-state.service';
import { LlmService } from '../../llm/llm.service';
import type { ModelConfig } from '../../model-config/entities/model-config.entity';
import { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import {
  SopScenarioRunWatch,
  type SopScenarioRunStopReason,
} from '../scenarios/sop-scenario-run.watch';
import { untilAborted } from '../tool/sop-query-embedder';
import { proposeSopAuthoring } from './proposal/sop-authoring-proposer';
import { authoringErrorKind } from './sop-authoring-error-kind';
import { SopAuthoringLlm, SopAuthoringModelError } from './sop-authoring-llm';
import {
  beatAuthoringRun,
  claimAuthoringRun,
  finishAuthoringRun,
  type SopAuthoringClaimedRun,
  type SopAuthoringRunEnd,
  type SopAuthoringRunState,
} from './sop-authoring-run.store';
import { sopAuthoringLimits } from './sop-authoring.config';
import { SopAuthoringSourceStore } from './source/sop-authoring-source-store';

/**
 * 큐에서 받은 작성 실행을 끝까지 돌린다. 근거: NERV `CLE-SOP-AUTHOR` 「작성 실행」.
 *
 * 제공자의 에러 글과 JSON · DB 에러의 글에는 원문의 조각이 섞일 수 있다. 로그에는 에러의 종류만 남기고, 그런 에러를 큐로
 * 던지지 않는다(큐는 실패한 작업의 에러 글을 저장한다).
 */
@Injectable()
export class SopAuthoringRunExecutor {
  private readonly logger = new Logger(SopAuthoringRunExecutor.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @InjectRepository(ProcedureBook)
    private readonly bookRepository: Repository<ProcedureBook>,
    private readonly llm: LlmService,
    private readonly sources: SopAuthoringSourceStore,
    private readonly shutdown: ShutdownStateService,
  ) {}

  /** 이미 시작했거나 끝났거나 지워진 작성 실행이면 남은 원문만 지운다. */
  async execute(runId: string): Promise<void> {
    const run = await claimAuthoringRun(this.dataSource.manager, runId);
    if (!run) {
      // 원문을 넣는 사이에 취소했으면 취소할 때 지우지 못한 원문이 남아 있다.
      await this.sources.drop(runId);
      return;
    }
    const { timeoutMs } = sopAuthoringLimits();
    const state: SopAuthoringRunState = {
      draftRevision: null,
      progress: { phase: null, done: 0, total: 0 },
      usage: { input: 0, output: 0 },
    };
    const watch = new SopScenarioRunWatch({
      beat: () =>
        beatAuthoringRun(this.dataSource.manager, runId, state, timeoutMs),
      isShuttingDown: () => this.shutdown.isShuttingDown,
      onBeatError: (err) =>
        this.logger.warn(
          `authoring run ${runId} heartbeat failed: ${authoringErrorKind(err)}`,
        ),
    });
    let end: SopAuthoringRunEnd | null;
    try {
      const made = await untilAborted(
        this.propose(run, watch.signal, state),
        watch.signal,
      );
      end = made === 'aborted' ? endOf(watch.stopped!) : made;
    } catch (err) {
      // 신호를 끊은 뒤에 올라온 에러는 멈춘 결과다.
      if (watch.stopped === null) this.logFailure(run, state, err);
      end = watch.stopped === null ? failureOf(err) : endOf(watch.stopped);
    } finally {
      watch.close();
    }
    if (end !== null) await this.finish(run, end, state);
  }

  private async propose(
    run: SopAuthoringClaimedRun,
    signal: AbortSignal,
    state: SopAuthoringRunState,
  ): Promise<SopAuthoringRunEnd | null> {
    const source = await this.sources.take(run.id);
    if (!source) return { status: 'failed', reason: 'source_expired' };
    const book = await this.bookRepository.findOne({
      where: { id: run.bookId, workspaceId: run.workspaceId },
      select: { id: true, draft: true, draftRevision: true },
    });
    // 절차집을 지우면 작성 실행도 함께 지워져 남길 것이 없다.
    if (!book) return null;
    state.draftRevision = book.draftRevision;
    const { items, llmCalls } = sopAuthoringLimits();
    const llm = new SopAuthoringLlm(this.llm, {
      config: await this.modelConfig(run),
      model: run.model,
      maxCalls: llmCalls,
    });
    state.usage = llm.usage;
    const proposal = await proposeSopAuthoring({
      source,
      draft: book.draft,
      maxItems: items,
      ask: llm.ask,
      signal,
      onProgress: (progress) => {
        state.progress = progress;
      },
    });
    return { status: 'completed', proposal };
  }

  /** 요청한 뒤에 설정을 지웠으면 모델을 쓸 수 없는 것이다. */
  private async modelConfig(run: SopAuthoringClaimedRun): Promise<ModelConfig> {
    try {
      return await this.llm.resolveConfig(run.modelConfigId, run.workspaceId);
    } catch (err) {
      if (err instanceof HttpException) {
        throw new SopAuthoringModelError('invalid_request', err.getStatus());
      }
      throw err;
    }
  }

  private async finish(
    run: SopAuthoringClaimedRun,
    end: SopAuthoringRunEnd,
    state: SopAuthoringRunState,
  ): Promise<void> {
    const db = this.dataSource.manager;
    if (end.status !== 'completed') {
      await finishAuthoringRun(db, run.id, end, state);
      return;
    }
    try {
      if (await finishAuthoringRun(db, run.id, end, state)) return;
    } catch (err) {
      // DB 에러에는 저장하려던 제안이 실린다. 제안 없이 실패로 끝낸다.
      this.logFailure(run, state, err);
      await finishAuthoringRun(
        db,
        run.id,
        { status: 'failed', reason: 'internal_error' },
        state,
      );
      return;
    }
    // 마지막 진행 신호 뒤에 취소를 요청받았다. 이미 끝났거나 지워졌으면 아무것도 바꾸지 않는다.
    await finishAuthoringRun(db, run.id, { status: 'cancelled' }, state);
  }

  private logFailure(
    run: SopAuthoringClaimedRun,
    { progress }: SopAuthoringRunState,
    err: unknown,
  ): void {
    this.logger.error(
      `authoring run ${run.id} failed: ${authoringErrorKind(err)} phase=${progress.phase ?? 'none'} chars=${run.sourceChars}`,
    );
  }
}

function failureOf(err: unknown): SopAuthoringRunEnd {
  return {
    status: 'failed',
    reason:
      err instanceof SopAuthoringModelError ? 'model_error' : 'internal_error',
  };
}

/** 멈춘 이유를 끝난 상태로 바꾼다. 이미 끝났거나 지워졌으면 null 이다. */
function endOf(reason: SopScenarioRunStopReason): SopAuthoringRunEnd | null {
  if (reason === 'gone') return null;
  if (reason === 'cancelled') return { status: 'cancelled' };
  return { status: 'failed', reason };
}
