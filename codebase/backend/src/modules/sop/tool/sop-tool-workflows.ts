import { Injectable, Logger } from '@nestjs/common';
import { errorMessage } from '../../../common/utils/error-message';
import { SUB_WORKFLOW_MAX_RECURSION_DEPTH } from '../../../nodes/core/node-types.constants';
import type { TriggerParameterDefinition } from '../../execution-engine/types/trigger-parameter.types';
import { CallableWorkflowQuery } from '../../workflows/callable-workflow.query';
import { sopToolFailure } from './sop-tool-codes';
import type { SopToolCall, SopToolFailure } from './sop-tool.types';

/** 부를 수 있는 워크플로우. */
export interface CallableWorkflow {
  ok: true;
  workflowId: string;
  /** 수동 트리거의 파라미터 정의. */
  definitions: TriggerParameterDefinition[];
}

/** 부른 실행의 자식이 될 실행의 재귀 깊이. */
export function childDepthOf(
  call: Pick<SopToolCall, 'recursionDepth'>,
): number {
  return call.recursionDepth + 1;
}

/**
 * 이름표에 고른 워크플로우를 부를 수 있는지 자식을 만들기 전에 확인한다. 순서의 정본은 NERV `CLE-SOP-TOOL-SERVICE-WF`
 * 「부르기 전」이다. dry-run 에서도 같다.
 *
 * 고르지 않음 · 지워짐 · 다른 워크스페이스는 같은 결과다. 실패의 까닭은 서버 로그에만 남긴다.
 */
@Injectable()
export class SopToolWorkflows {
  private readonly logger = new Logger(SopToolWorkflows.name);

  constructor(private readonly workflows: CallableWorkflowQuery) {}

  async check(
    call: SopToolCall,
    label: string,
  ): Promise<CallableWorkflow | SopToolFailure> {
    const { workspaceId } = call;
    // 이름표는 절차집 작성자가 정한 글이라 `constructor` 도 온다. 물려받은 속성을 고른 값으로 읽지 않는다.
    const workflowId = Object.hasOwn(call.workflows, label)
      ? call.workflows[label]
      : undefined;
    if (!workflowId) {
      return this.refuse(call, 'SOP_TOOL_NO_WORKFLOW', 'not-set');
    }
    try {
      const found = await this.workflows.findExistingIds(
        [workflowId],
        workspaceId,
      );
      if (!found.has(workflowId)) {
        return this.refuse(call, 'SOP_TOOL_NO_WORKFLOW', 'not-found');
      }
      if (childDepthOf(call) > SUB_WORKFLOW_MAX_RECURSION_DEPTH) {
        return this.refuse(
          call,
          'SOP_TOOL_WORKFLOW_NOT_CALLABLE',
          'recursion-depth',
        );
      }
      if (await this.workflows.waitsForUserInput(workflowId, workspaceId)) {
        return this.refuse(
          call,
          'SOP_TOOL_WORKFLOW_NOT_CALLABLE',
          'input-wait',
        );
      }
      return {
        ok: true,
        workflowId,
        definitions: await this.workflows.loadParameters(
          workflowId,
          workspaceId,
        ),
      };
    } catch (err) {
      this.logger.error(
        `sop tool workflow read failed: contract=${call.contractId} ${errorMessage(err)}`,
      );
      return sopToolFailure('SOP_TOOL_UNAVAILABLE');
    }
  }

  private refuse(
    call: SopToolCall,
    code: 'SOP_TOOL_NO_WORKFLOW' | 'SOP_TOOL_WORKFLOW_NOT_CALLABLE',
    reason: string,
  ): SopToolFailure {
    this.logger.warn(
      `sop tool workflow not callable: contract=${call.contractId} reason=${reason}`,
    );
    return sopToolFailure(code);
  }
}
