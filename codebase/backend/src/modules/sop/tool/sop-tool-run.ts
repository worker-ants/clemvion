import { isDeadlineSignal } from '../../../nodes/integration/_ops/op-deadline';
import type {
  SopToolCall,
  SopToolCallRecord,
  SopToolEffect,
  SopToolFailure,
  SopToolOwner,
  SopToolResult,
  SopToolSuccess,
} from './sop-tool.types';
import type { SopWorkflowRunner } from './sop-workflow-runner.port';

/** 실행기 자기 단계에서 시한이 지났다. `SopToolExecutor.call` 이 `SOP_TOOL_TIMEOUT` 결과로 바꾼다. */
export class DeadlineReached extends Error {}

/** 실행기 호출 하나의 결과 재료. 단계가 채우고 `fail` · `succeed` 가 결과에 붙인다. */
export class ToolRun {
  readonly startedAt = Date.now();
  effect: SopToolEffect = 'read';
  readonly owner: SopToolOwner = {
    required: false,
    method: null,
    result: null,
  };
  readonly calls: SopToolCallRecord[] = [];

  /** @param workflowRunner 자식 실행을 부르는 함수. 사전 조회의 결과 재료에도 같은 것을 넘긴다. */
  constructor(
    private readonly call: SopToolCall,
    readonly workflowRunner?: SopWorkflowRunner,
  ) {}

  /** 주 호출이 성공 응답을 받았는가. 그 뒤의 실패는 상대가 처리했을 수 있다. */
  mainAnswered(): boolean {
    return this.calls.some(
      (record) => record.purpose === 'main' && record.outcome === 'response',
    );
  }

  /** 신호가 끊겼으면 시한은 `DeadlineReached`, 그 밖의 중단은 중단 이유를 던진다. */
  checkSignal(): void {
    const { signal } = this.call;
    if (!signal.aborted) return;
    if (isDeadlineSignal(signal)) throw new DeadlineReached();
    throw signal.reason;
  }

  fail(failure: SopToolFailure): SopToolResult {
    return { ...failure, ...this.common() };
  }

  succeed(
    output: Record<string, unknown>,
    replayed: boolean,
    droppedRows = 0,
  ): SopToolResult {
    const success: SopToolSuccess = {
      ok: true,
      output,
      replayed,
      droppedRows,
    };
    return { ...success, ...this.common() };
  }

  /**
   * 결과의 `dryRun` 은 주 호출을 모의 응답으로 대신했는지다(`CLE-SOP-TOOL-IFACE` 「결과」). dry-run 실행이어도 실제로 보낸
   * 읽기 호출과 보내기 전에 끝난 호출은 false 다.
   */
  private common() {
    return {
      effect: this.effect,
      owner: { ...this.owner },
      dryRun: this.calls.some(
        (record) => record.purpose === 'main' && record.outcome === 'mocked',
      ),
      durationMs: Date.now() - this.startedAt,
      calls: [...this.calls],
    };
  }
}

/** 실패 결과에서 실패 부분만 떼어 낸다. 공통 필드(`owner` · `calls` 등)는 받는 쪽이 자기 것을 붙인다. */
export function failureOf(result: SopToolFailure): SopToolFailure {
  return {
    ok: false,
    errorClass: result.errorClass,
    code: result.code,
    message: result.message,
    ...(result.sourceCode !== undefined
      ? { sourceCode: result.sourceCode }
      : {}),
    ...(result.retryAfterMs !== undefined
      ? { retryAfterMs: result.retryAfterMs }
      : {}),
  };
}
