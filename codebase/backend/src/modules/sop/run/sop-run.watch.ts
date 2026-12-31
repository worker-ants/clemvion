/** 실행을 도중에 멈춘 이유. `gone` 은 이미 끝났거나 지워져 남길 것이 없다는 뜻이다. */
export type SopRunStopReason = 'cancelled' | 'timeout' | 'interrupted' | 'gone';

export const SOP_RUN_BEAT_INTERVAL_MS = 5_000;
export const SOP_RUN_SHUTDOWN_CHECK_MS = 1_000;

/** 진행 신호를 남기면서 읽은 값 */
export interface SopRunBeat {
  cancelRequested: boolean;
  timedOut: boolean;
}

export interface SopRunWatchHooks {
  /** 진행 신호를 남기고 취소 요청과 시한을 읽는다. 실행이 `running` 이 아니면 null 이다. */
  beat(): Promise<SopRunBeat | null>;
  isShuttingDown(): boolean;
  /** 진행 신호를 남기지 못했을 때. 멈추지 않고 다음 신호를 기다린다. */
  onBeatError(err: unknown): void;
}

/**
 * 큐 워커에서 도는 시나리오 실행과 작성 실행을 지켜본다. 근거: NERV `CLE-SOP-SCENARIO` 「시나리오 실행」, `CLE-SOP-AUTHOR` 「작성 실행」.
 *
 * 5초마다 진행 신호를 남기고 1초마다 서버가 종료 중인지 본다. 멈출 이유가 생기면 `signal` 을 끊는다. 처음 생긴 이유만 남긴다.
 */
export class SopRunWatch {
  private readonly controller = new AbortController();
  private readonly timers: NodeJS.Timeout[];
  private beating = false;
  private stopReason: SopRunStopReason | null = null;

  constructor(private readonly hooks: SopRunWatchHooks) {
    this.timers = [
      setInterval(() => void this.beat(), SOP_RUN_BEAT_INTERVAL_MS),
      setInterval(() => this.checkShutdown(), SOP_RUN_SHUTDOWN_CHECK_MS),
    ];
    this.checkShutdown();
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** 멈춘 이유. 멈추지 않았으면 null */
  get stopped(): SopRunStopReason | null {
    return this.stopReason;
  }

  close(): void {
    this.timers.forEach((timer) => clearInterval(timer));
  }

  private async beat(): Promise<void> {
    // DB 가 느려 앞선 신호가 끝나지 않았으면 겹쳐 보내지 않는다.
    if (this.beating) return;
    this.beating = true;
    try {
      const beat = await this.hooks.beat();
      if (beat === null) this.stop('gone');
      else if (beat.cancelRequested) this.stop('cancelled');
      else if (beat.timedOut) this.stop('timeout');
    } catch (err) {
      this.hooks.onBeatError(err);
    } finally {
      this.beating = false;
    }
  }

  private checkShutdown(): void {
    if (this.hooks.isShuttingDown()) this.stop('interrupted');
  }

  private stop(reason: SopRunStopReason): void {
    if (this.stopReason !== null) return;
    this.stopReason = reason;
    this.controller.abort();
  }
}
