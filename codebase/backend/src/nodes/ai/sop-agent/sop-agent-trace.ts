/**
 * SOP 에이전트 노드의 턴 추적 저장 행. 정본은 NERV `CLE-SOP-EVAL-TRACE` 「저장 시점」과 「이벤트 종류와 필드」의
 * `node_end`, `CLE-NODE-SOP-EXEC` 「턴 처리」 7단계다.
 *
 * 노드는 턴 동안 runner 이벤트를 수집기에 모은다. 턴이 끝나면 저장 행으로 바꿔 핸들러 반환의 내부 필드
 * ({@link SOP_TRACE_ROWS_FIELD})에 싣는다. 엔진은 그 행을 꺼내 재개 체크포인트나 마지막 노드 출력을 저장하는
 * 트랜잭션에서 넣는다(`modules/execution-engine/utils/sop-agent-engine.ts`).
 */
import type { Logger } from '@nestjs/common';
import type { SopCase } from '../../../modules/sop/runner';
import {
  SopTraceCollector,
  type SopTraceErrorData,
  type SopTraceEventInsert,
} from '../../../modules/sop/trace';
import { caseStatusOutput } from './sop-agent-output';
import { stringOf } from './sop-agent-state';

/**
 * 핸들러 반환의 최상위 내부 필드. 그 턴의 추적 저장 행 배열이다. 엔진의 출력 정규화(`adaptHandlerReturn`)는
 * 모르는 최상위 필드를 버리므로 노드 출력 · 캐시 · DB 에 남지 않는다.
 */
export const SOP_TRACE_ROWS_FIELD = '_sopTraceRows';

/** 저장 행과 `node_end` 에 다는 값. 재개 상태에서 읽는다. */
export interface SopTraceScope {
  executionId: string;
  nodeId: string;
  nodeExecutionId: string;
  workspaceId: string;
  workflowId: string;
  /** 대화 ID(체크포인트의 `sessionId`) */
  sessionId: string;
  /** 노드 설정의 절차집 */
  bookId: string | null;
}

/** 재개 상태에서 추적 범위를 만든다. 실행 식별 필드는 턴 맥락과 같은 값이다. */
export function traceScopeOf(
  state: Record<string, unknown>,
  sessionId: string,
  bookId: string | null,
): SopTraceScope {
  return {
    executionId: stringOf(state.executionId) ?? '',
    nodeId: stringOf(state.nodeId) ?? '',
    nodeExecutionId: stringOf(state.nodeExecutionId) ?? '',
    workspaceId: stringOf(state.workspaceId) ?? '',
    workflowId: stringOf(state.workflowId) ?? '',
    sessionId,
    bookId,
  };
}

/**
 * 노드가 포트로 나갈 때 `node_end` 를 남긴다. 요청 건 상태는 노드 출력과 같은 규칙으로 옮긴다(`idle` 은 `done`).
 *
 * 승인 버전이 없으면(턴을 한 번도 돌리지 않고 대화를 끝냄) 남기지 않고 `false` 를 돌려준다. 저장 행은 절차집과
 * 승인 버전이 있어야 한다.
 */
export function recordNodeEnd(
  collector: SopTraceCollector,
  scope: SopTraceScope,
  args: {
    turnIndex: number;
    bookVersion: number | null;
    port: string;
    handoffReason?: string;
    cases: readonly SopCase[];
    turns: number;
  },
): boolean {
  if (!scope.bookId || args.bookVersion === null) return false;
  collector.nodeEnd({
    executionId: scope.executionId,
    nodeId: scope.nodeId,
    nodeExecutionId: scope.nodeExecutionId,
    turnIndex: args.turnIndex,
    bookId: scope.bookId,
    bookVersion: args.bookVersion,
    at: new Date(),
    data: {
      port: args.port,
      handoffReason: args.handoffReason,
      cases: args.cases.map((item) => ({
        caseId: item.id,
        status: caseStatusOutput(item, true),
      })),
      turns: args.turns,
    },
  });
  return true;
}

/**
 * 재개 턴 에러를 `error` 이벤트로 남긴다([SOP 추적 이벤트 「저장 시점」](CLE-SOP-EVAL-TRACE#저장-시점): 재개 턴 에러로 끝난
 * 턴은 `error` 이벤트를 남긴다). runner 가 LLM 에러에서 남기는 이벤트와 같은 모양이다. 승인 버전이 없으면 남기지 않는다.
 */
export function recordTurnError(
  collector: SopTraceCollector,
  scope: SopTraceScope,
  args: {
    turnIndex: number;
    bookVersion: number | null;
    data: SopTraceErrorData;
  },
): boolean {
  if (!scope.bookId || args.bookVersion === null) return false;
  collector.emit({
    type: 'error',
    executionId: scope.executionId,
    nodeId: scope.nodeId,
    nodeExecutionId: scope.nodeExecutionId,
    turnIndex: args.turnIndex,
    caseId: null,
    bookId: scope.bookId,
    bookVersion: args.bookVersion,
    at: new Date().toISOString(),
    data: { ...args.data },
  });
  return true;
}

/**
 * 이 턴의 runner 이벤트가 쓴 승인 버전. 마지막으로 버전이 있는 이벤트의 값이고 없으면 null 이다. 에러로 끝난 턴은 상태가
 * 턴 전 그대로라 첫 턴이면 상태에 승인 버전이 없다. 그때 `node_end` 는 runner 가 이 턴에 정한 버전을 쓴다.
 */
export function turnBookVersion(collector: SopTraceCollector): number | null {
  for (let i = collector.events.length - 1; i >= 0; i -= 1) {
    const version = collector.events[i].bookVersion;
    if (version !== null) return version;
  }
  return null;
}

/**
 * 수집기의 이벤트를 저장 행으로 바꿔 핸들러 반환에 싣는다. 행이 없으면 반환을 그대로 둔다.
 *
 * 행으로 바꾸지 못하면(승인 버전이 없는 이벤트) 그 턴의 추적은 버리고 서버 로그에 남긴다. 추적은 진단 기록이라
 * 고객의 턴을 실패로 돌리지 않는다.
 */
export function attachTraceRows<T extends object>(
  output: T,
  collector: SopTraceCollector,
  scope: SopTraceScope,
  logger: Pick<Logger, 'error'>,
): T {
  let rows: SopTraceEventInsert[];
  try {
    rows = collector.takeRows({
      workspaceId: scope.workspaceId,
      workflowId: scope.workflowId,
      sessionId: scope.sessionId,
    });
  } catch (err) {
    collector.discard();
    logger.error(
      `SOP trace dropped (execution ${scope.executionId || '-'}): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return output;
  }
  return rows.length > 0 ? { ...output, [SOP_TRACE_ROWS_FIELD]: rows } : output;
}
