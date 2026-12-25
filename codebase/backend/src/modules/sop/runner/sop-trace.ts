/**
 * 턴 동안 추적 이벤트를 쌓고 턴 소요 시간을 잰다. 저장은 노드가 한다.
 * 근거: NERV `CLE-SOP-EVAL-TRACE` 「공통 필드」, `CLE-SOP-EVAL-TRACE-FIELDS` 「턴 소요 시간」,
 * `CLE-SOP-TURN-RESIL` 「저장 시점」.
 */
import type { SopTraceDataMap } from '../trace/sop-trace-event.types';
import type {
  SopClock,
  SopTraceEvent,
  SopTraceEventType,
  SopTracePort,
} from './sop-runner.ports';
import type { SopTurnContext } from './sop-runner.types';

/** runner 단계 코드. 정본은 `CLE-SOP-TURN` 「턴 처리 루프」 표다. 응답 작성은 `reply` 로 잰다. */
export type SopTurnStage =
  | 'version'
  | 'concept'
  | 'candidates'
  | 'select'
  | 'acquire'
  | 'automation'
  | 'execute'
  | 'verify'
  | 'terminal'
  | 'reply';

export interface SopTurnTimings {
  totalMs: number;
  stages: Partial<Record<SopTurnStage, number>>;
  llmMs: number;
  llmCalls: number;
  toolMs: number;
  toolCalls: number;
}

export class SopTraceRecorder {
  readonly events: SopTraceEvent[] = [];
  private bookId: string | null = null;
  private bookVersion: number | null = null;
  private readonly stages: Partial<Record<SopTurnStage, number>> = {};
  private readonly openStages: SopTurnStage[] = [];
  private stageStartedAt = 0;
  private llmMs = 0;
  private llmCalls = 0;
  private toolMs = 0;
  private toolCalls = 0;

  constructor(
    private readonly ctx: SopTurnContext,
    private readonly turnIndex: number,
    private readonly clock: SopClock,
    private readonly sink?: SopTracePort,
  ) {}

  /** 이 턴이 쓰는 승인 버전. 이후 이벤트의 `bookId` · `bookVersion` 이 된다. */
  setBook(bookId: string, version: number): void {
    this.bookId = bookId;
    this.bookVersion = version;
  }

  /**
   * 이벤트 하나를 쌓는다. 값이 없는 필드(undefined)는 싣지 않는다. `data` 는 종류별 모양(`SopTraceDataMap`)으로
   * 컴파일 때 맞춘다. 포트로 내보내는 이벤트의 `data` 는 그대로 `Record<string, unknown>` 이다.
   */
  emit<K extends SopTraceEventType>(
    type: K,
    caseId: string | null,
    data: SopTraceDataMap[K],
  ): SopTraceEvent {
    const event: SopTraceEvent = {
      type,
      executionId: this.ctx.executionId,
      nodeId: this.ctx.nodeId,
      nodeExecutionId: this.ctx.nodeExecutionId,
      turnIndex: this.turnIndex,
      caseId,
      bookId: this.bookId,
      bookVersion: this.bookVersion,
      at: this.clock.now().toISOString(),
      data: omitUndefined(data) as Record<string, unknown>,
    };
    this.events.push(event);
    this.sink?.emit(event);
    return event;
  }

  /**
   * 단계 하나의 시간을 잰다. 단계 안에서 다른 단계를 부르면 바깥 단계의 시간에서 안쪽 시간을 뺀다.
   * 그래서 단계 시간의 합은 겹치지 않는다.
   */
  async stage<T>(name: SopTurnStage, run: () => Promise<T>): Promise<T> {
    this.pauseCurrentStage();
    this.openStages.push(name);
    this.stageStartedAt = this.clock.monotonicMs();
    try {
      return await run();
    } finally {
      this.pauseCurrentStage();
      this.openStages.pop();
      this.stageStartedAt = this.clock.monotonicMs();
    }
  }

  recordLlm(durationMs: number): void {
    this.llmCalls += 1;
    this.llmMs += durationMs;
  }

  recordTool(durationMs: number): void {
    this.toolCalls += 1;
    this.toolMs += durationMs;
  }

  timings(totalMs: number): SopTurnTimings {
    return {
      totalMs,
      stages: { ...this.stages },
      llmMs: this.llmMs,
      llmCalls: this.llmCalls,
      toolMs: this.toolMs,
      toolCalls: this.toolCalls,
    };
  }

  private pauseCurrentStage(): void {
    const current = this.openStages[this.openStages.length - 1];
    if (current === undefined) return;
    const elapsed = Math.max(0, this.clock.monotonicMs() - this.stageStartedAt);
    this.stages[current] = (this.stages[current] ?? 0) + elapsed;
  }
}

/** 일반 객체와 배열 안의 undefined 필드를 뺀다. 다른 객체(Date 등)는 그대로 둔다. */
export function omitUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => omitUndefined(item));
  if (
    value === null ||
    typeof value !== 'object' ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    return value;
  }
  const entries: [string, unknown][] = [];
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) entries.push([key, omitUndefined(item)]);
  }
  return Object.fromEntries(entries);
}
