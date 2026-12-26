import { Logger } from '@nestjs/common';
import { errorMessage } from '../../../common/utils/error-message';
import {
  SubWorkflowRecursionLimitError,
  WorkflowForbiddenWorkspaceError,
  WorkflowNotFoundError,
} from '../../../modules/execution-engine/workflow-errors';
import { ExecutionStatus } from '../../../modules/executions/entities/execution.entity';
import type {
  SopWorkflowRun,
  SopWorkflowRunner,
  SopWorkflowRunResult,
} from '../../../modules/sop/tool/sop-workflow-runner.port';
import type { WorkflowExecutor } from '../../core/workflow-executor.interface';

/**
 * 노드가 받은 엔진의 실행 함수로 도구 실행기의 자식 실행 포트를 만든다. 정본은 NERV `CLE-SOP-TOOL-SERVICE-WF` 와 `CLE-EXEC-AWAIT` 다.
 *
 * `executeSync` 는 자식을 만들지 못했을 때만 던진다. 그래서 예외는 모두 `not_started` 다. 지워진 워크플로우와 다른 워크스페이스의
 * 워크플로우는 다른 예외로 오지만 같은 결과로 돌려준다.
 */
export class WorkflowExecutorSopRunner implements SopWorkflowRunner {
  private readonly logger = new Logger(WorkflowExecutorSopRunner.name);

  constructor(private readonly executor: WorkflowExecutor) {}

  async run(request: SopWorkflowRun): Promise<SopWorkflowRunResult> {
    try {
      const child = await this.executor.executeSync(
        request.workflowId,
        request.input,
        {
          parentExecutionId: request.parentExecutionId,
          parentWorkspaceId: request.workspaceId,
          callerNodeExecutionId: request.callerNodeExecutionId,
          recursionDepth: request.recursionDepth,
          signal: request.signal,
        },
      );
      return {
        kind: 'ended',
        executionId: child.executionId,
        completed: child.status === ExecutionStatus.COMPLETED,
        output: child.output,
        ...(child.errorCode === undefined
          ? {}
          : { errorCode: child.errorCode }),
        callerStopped: child.callerStopped,
      };
    } catch (err) {
      if (
        err instanceof WorkflowNotFoundError ||
        err instanceof WorkflowForbiddenWorkspaceError
      ) {
        return { kind: 'not_started', reason: 'not_found' };
      }
      if (err instanceof SubWorkflowRecursionLimitError) {
        return { kind: 'not_started', reason: 'too_deep' };
      }
      this.logger.error(
        `sop tool child execution not started: execution=${request.parentExecutionId} ${errorMessage(err)}`,
      );
      return { kind: 'not_started', reason: 'unavailable' };
    }
  }
}
