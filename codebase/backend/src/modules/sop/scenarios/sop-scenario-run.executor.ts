import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { errorMessage } from '../../../common/utils/error-message';
import { ShutdownStateService } from '../../execution-engine/shutdown/shutdown-state.service';
import { SopLlmAdapterFactory } from '../llm/sop-llm.adapter.factory';
import type { SopBookVersion } from '../runner/sop-runner.ports';
import { sopServerLimits } from '../sop-limits.config';
import { SopQueryEmbedder, untilAborted } from '../tool/sop-query-embedder';
import {
  playSopScenario,
  type SopScenarioUsage,
  toStoredSopScenarioTurn,
} from './sop-scenario-play';
import {
  appendScenarioTurn,
  beatScenarioRun,
  claimScenarioRun,
  finishScenarioResult,
  finishScenarioRun,
  listScenarioRunWork,
  type SopScenarioClaimedRun,
  type SopScenarioRunEnd,
  type SopScenarioRunWork,
  startScenarioResult,
} from './sop-scenario-run.store';
import {
  SopScenarioRunWatch,
  type SopScenarioRunStopReason,
} from './sop-scenario-run.watch';
import { SopScenarioTargets } from './sop-scenario-targets';

/** 결과 행이 없어져 그 시나리오를 그만 돌린다. 다음 시나리오는 이어서 돌린다. */
class ScenarioResultGoneError extends Error {}

/**
 * 큐에서 받은 시나리오 실행을 끝까지 돌린다. 근거: NERV `CLE-SOP-SCENARIO` 「시나리오 실행」 · 「모델과 임베딩」.
 *
 * 도구 실행기와 통합은 주입받지 않는다. 도구 자리는 시나리오의 도구 값이 채운다(REQ-SOPSCENARIO-004).
 */
@Injectable()
export class SopScenarioRunExecutor {
  private readonly logger = new Logger(SopScenarioRunExecutor.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly targets: SopScenarioTargets,
    private readonly llm: SopLlmAdapterFactory,
    private readonly embedder: SopQueryEmbedder,
    private readonly shutdown: ShutdownStateService,
  ) {}

  /** 이미 시작했거나 끝났거나 지워진 시나리오 실행이면 아무것도 하지 않는다. */
  async execute(runId: string): Promise<void> {
    const run = await claimScenarioRun(this.dataSource.manager, runId);
    if (!run) return;
    const usage: SopScenarioUsage = { input: 0, output: 0 };
    const watch = new SopScenarioRunWatch({
      beat: () => beatScenarioRun(this.dataSource.manager, runId, usage),
      isShuttingDown: () => this.shutdown.isShuttingDown,
      onBeatError: (err) =>
        this.logger.warn(
          `scenario run ${runId} heartbeat failed: ${errorMessage(err)}`,
        ),
    });
    let end: SopScenarioRunEnd | null;
    try {
      end = await this.run(run, watch, usage);
    } catch (err) {
      // 신호를 끊은 뒤에 올라온 에러는 멈춘 결과다.
      if (watch.stopped === null) this.logFailure(`scenario run ${runId}`, err);
      end =
        watch.stopped === null
          ? { status: 'failed', reason: 'internal_error' }
          : endOf(watch.stopped);
    } finally {
      watch.close();
    }
    if (end !== null) await this.finish(runId, end, usage);
  }

  private async finish(
    runId: string,
    end: SopScenarioRunEnd,
    usage: SopScenarioUsage,
  ): Promise<void> {
    const finishAs = (as: SopScenarioRunEnd) =>
      finishScenarioRun(this.dataSource, runId, 'running', as, usage);
    if ((await finishAs(end)) || end.status !== 'completed') return;
    // 마지막 진행 신호 뒤에 취소를 요청받았다. 이미 끝났거나 지워졌으면 아무것도 바꾸지 않는다.
    await finishAs({ status: 'cancelled' });
  }

  private async run(
    run: SopScenarioClaimedRun,
    watch: SopScenarioRunWatch,
    usage: SopScenarioUsage,
  ): Promise<SopScenarioRunEnd | null> {
    const target = await untilAborted(
      this.targets.load(run, run, watch.signal),
      watch.signal,
    );
    if (target === 'aborted') return endOf(watch.stopped!);
    if (!target.ok) return { status: 'failed', reason: target.reason };
    const works = await listScenarioRunWork(this.dataSource.manager, run.id);
    for (const work of works) {
      if (watch.stopped !== null) break;
      await this.play(run, work, target.version, watch.signal, usage);
    }
    return watch.stopped === null
      ? { status: 'completed' }
      : endOf(watch.stopped);
  }

  /**
   * 시나리오 하나를 돌리고 결과를 남긴다. 시나리오의 실패는 던지지 않아 다음 시나리오가 이어서 돈다. DB 에 쓰지 못했거나
   * 신호가 끊겼으면 던져 시나리오 실행을 끝낸다.
   */
  private async play(
    run: SopScenarioClaimedRun,
    { resultId, definition }: SopScenarioRunWork,
    version: SopBookVersion,
    signal: AbortSignal,
    usage: SopScenarioUsage,
  ): Promise<void> {
    const db = this.dataSource.manager;
    if (!(await startScenarioResult(db, resultId))) return;
    try {
      const result = await playSopScenario(
        {
          definition,
          version,
          workspaceId: run.workspaceId,
          limits: sopServerLimits(),
          signal,
        },
        {
          llm: this.llm.create({
            judgment: { llmConfigId: run.modelConfigId, model: run.model },
          }),
          embedding: this.embedder,
        },
        {
          onTurn: async (turn) => {
            const stored = toStoredSopScenarioTurn(turn);
            if (!(await appendScenarioTurn(db, resultId, stored))) {
              throw new ScenarioResultGoneError();
            }
          },
          onUsage: (used) => {
            usage.input += used.input;
            usage.output += used.output;
          },
        },
      );
      if (result.error !== undefined) {
        this.logFailure(`scenario result ${resultId}`, result.error);
      }
      await finishScenarioResult(db, resultId, result);
    } catch (err) {
      if (err instanceof ScenarioResultGoneError) return;
      throw err;
    }
  }

  private logFailure(what: string, err: unknown): void {
    this.logger.error(
      `${what} failed: ${errorMessage(err)}`,
      err instanceof Error ? err.stack : undefined,
    );
  }
}

/** 멈춘 이유를 끝난 상태로 바꾼다. 이미 끝났거나 지워졌으면 null 이다. */
function endOf(reason: SopScenarioRunStopReason): SopScenarioRunEnd | null {
  if (reason === 'gone') return null;
  if (reason === 'cancelled') return { status: 'cancelled' };
  return { status: 'failed', reason };
}
