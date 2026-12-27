import type { Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { resolveTerminalDurationMs } from '../../../shared/utils/terminal-duration';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../../node-executions/entities/node-execution.entity';
import type { Node } from '../../nodes/entities/node.entity';
import { NodeEventType } from '../../websocket/websocket-events.types';
import type { ExecutionEventEmitter } from '../events/execution-event-emitter.service';
import {
  ExecutionCancelledError,
  ExecutionInterruptedError,
} from '../workflow-errors';

export interface RowClosingDeps {
  nodeExecutions: Pick<Repository<NodeExecution>, 'createQueryBuilder'>;
  eventEmitter: Pick<ExecutionEventEmitter, 'emitNode'>;
  logger: Pick<Logger, 'warn' | 'error'>;
}

export interface RowToClose {
  row: NodeExecution;
  /** 노드 조회부터 실패하면 없다. 그때는 이벤트에 노드 종류와 이름을 싣지 못한다. */
  node: Node | null;
  executionId: string;
  error: unknown;
  /** 로그 머리말. 어느 흐름이 닫았는지 적는다. */
  source: string;
}

/**
 * 턴이 예외로 끝났는데 노드 실행 행이 아직 `running` 이면 닫는다. 마지막 턴 재시도와 입력 대기 뒤 재개가 함께 쓴다.
 *
 * 보통은 턴 처리기가 행을 마감한 뒤 던진다. 그 전에 던지는 경로는 행을 `running` 으로 남긴다. 실행은 호출부가
 * 종결하므로 그 행은 재구동 대상이 아니고 부팅 스캔의 「종결된 실행 아래 남은 노드 실행 행」 정리가 30분 뒤에야
 * 닫는다(CLE-EXEC-RECOVERY-LEFTOVER). 그동안 `running` 으로 보이지 않게 여기서 바로 닫는다.
 *
 * 메모리의 `row.status` 로는 판정하지 않는다. 턴이 DB 행을 다른 엔티티로 저장할 수 있어서다. 조건부
 * UPDATE(`status = 'running'`)라 이미 마감된 행은 건드리지 않고, 한 행을 바꿨을 때만 이벤트를 낸다. 취소면 에러를
 * 싣지 않는다. 이 정리가 실패해도 실행 종결은 막지 않고 로그만 남긴다.
 */
export async function closeRowIfRunning(
  { nodeExecutions, eventEmitter, logger }: RowClosingDeps,
  { row, node, executionId, error, source }: RowToClose,
): Promise<void> {
  const isCancelled = error instanceof ExecutionCancelledError;
  const status = isCancelled
    ? NodeExecutionStatus.CANCELLED
    : NodeExecutionStatus.FAILED;
  const message = error instanceof Error ? error.message : String(error);
  // 서버 쪽 중단은 안전 종료의 일괄 UPDATE 와 같은 코드를 남긴다(CLE-EXEC-CANCEL 규칙 23).
  const rowError =
    error instanceof ExecutionInterruptedError
      ? { code: error.code, message }
      : { message };
  const finishedAt = new Date();
  const durationMs = resolveTerminalDurationMs({
    startedAt: row.startedAt,
    finishedAt,
    durationMs: null,
  });
  try {
    const result = await nodeExecutions
      .createQueryBuilder()
      .update(NodeExecution)
      .set({
        status,
        finishedAt,
        durationMs,
        ...(isCancelled ? {} : { error: rowError }),
      })
      .where('id = :id', { id: row.id })
      .andWhere('status = :running', { running: NodeExecutionStatus.RUNNING })
      .execute();
    if ((result.affected ?? 0) !== 1) return;
    row.status = status;
    row.finishedAt = finishedAt;
    row.durationMs = durationMs;
    if (!isCancelled) row.error = rowError;
    logger.warn(`${source}: row ${row.id} closed as ${status}: ${message}`);
    await eventEmitter.emitNode(
      executionId,
      row.nodeId,
      isCancelled ? NodeEventType.NODE_CANCELLED : NodeEventType.NODE_FAILED,
      {
        nodeExecutionId: row.id,
        parentNodeExecutionId: row.parentNodeExecutionId ?? undefined,
        status,
        ...(isCancelled ? {} : { error: message, duration: durationMs }),
        ...(node
          ? { nodeType: node.type, nodeLabel: node.label ?? node.type }
          : {}),
        input: row.inputData,
        startedAt: row.startedAt?.toISOString?.(),
        finishedAt: finishedAt.toISOString(),
      },
    );
  } catch (err: unknown) {
    logger.error(
      `${source}: failed to close row ${row.id}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}
