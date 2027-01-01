import type { ResumeCallStackFrame } from '../../shared/execution-resume/resume-call-stack.types';
import type { ExecutionContext } from '../../nodes/core/node-handler.interface';
import { NODE_TYPES } from '../../nodes/core/node-types.constants';
import { syncTimeoutMs } from '../../nodes/flow/workflow/workflow.handler';
import type { Execution } from '../executions/entities/execution.entity';
import type { NodeExecution } from '../node-executions/entities/node-execution.entity';
import type { Node } from '../nodes/entities/node.entity';
import {
  RETRY_CALL_DEPTH_KEY,
  RETRY_STATE_KEY,
} from './utils/resume-state.schema';

/** 노드 실행 행과 그 노드 정의 */
export interface NodeRow {
  row: NodeExecution;
  node: Node;
}

/** 재시도할 노드의 행에서 부모 행을 따라 올라가며 모은 것 */
export interface ParentChain {
  /** 바깥부터 */
  parents: NodeRow[];
  /**
   * 부모가 없는 행까지 올라갔는지. 행이나 노드 정의가 없거나 사슬이 고리를 이루면 거기서 멈추고 `false` 다. 호출 노드를
   * 지우면 호출 행이 함께 지워지고 자식 행의 부모가 NULL 이 된다(V012 의 `ON DELETE SET NULL`). 이때는 원래 부모가 없던
   * 행과 똑같아 보여 `true` 다.
   */
  complete: boolean;
}

const isWorkflowCall = ({ node }: NodeRow) => node.type === NODE_TYPES.WORKFLOW;

/**
 * 재시도할 노드가 든 서브 워크플로우를 부른 호출 노드들을 바깥부터 돌려준다. 맨 바깥 그래프의 노드면 빈 배열이고,
 * 이어 갈 수 없으면 null 이다.
 *
 * 맨 바깥 그래프로 보는 것은 부모 사슬에 Workflow 노드가 없고 노드가 실행의 워크플로우에 있을 때다. 부모가 Parallel ·
 * Background 노드인 행도 여기 든다. 재귀 호출이면 서브 워크플로우 안의 노드도 실행의 워크플로우에 있으므로 노드의
 * 워크플로우만으로 판정하지 않는다. 같은 이유로 사슬이 끊긴 것을 알 수 있으면(`complete` 가 `false`) 거절한다. 끊긴 위에
 * 호출 노드가 있었을 수 있고, 맨 바깥 노드로 보면 바깥 실행의 고객 식별이 보인다(REQ-SUBWF-032).
 *
 * 호출 노드가 지워져 부모가 NULL 이 된 행은 `complete` 로 끊긴 것을 알 수 없다. 남은 사슬이 실행의 워크플로우에서 시작하지
 * 않으면 거절되지만 워크플로우가 자기 자신을 부르면 온전한 경로와 똑같아 보인다. 그래서 턴이 끝날 때 적어 둔 호출
 * 깊이(`callDepth`, {@link withCallDepth})와 사슬의 길이가 다르면 거절한다. 이 값을 적기 전에 실패한 행은 값이 없어 사슬만으로
 * 판정한다.
 *
 * 그 밖에는 사슬이 모두 컨테이너 밖의 Workflow 노드여야 이어 갈 수 있다. 컨테이너 회차나 병렬 분기 한가운데로는 다시
 * 들어갈 수 없다. 그 자리의 노드는 입력을 기다리지 못해 `_retryState` 가 남지 않으므로
 * (`ExecutionContext._inputWaitForbiddenBy`) 이 규칙이 생기기 전에 시작한 실행만 여기서 거절된다.
 */
export function resolveCallPath(
  execution: Pick<Execution, 'workflowId' | 'recursionDepth'>,
  node: Pick<Node, 'workflowId' | 'containerId'>,
  { parents, complete }: ParentChain,
  callDepth?: number,
): NodeRow[] | null {
  const callPath = parents.filter(isWorkflowCall);
  if (
    callDepth !== undefined &&
    callDepth !== execution.recursionDepth + callPath.length
  ) {
    return null;
  }
  if (callPath.length === 0) {
    return complete && node.workflowId === execution.workflowId ? [] : null;
  }
  const startsInTopGraph = callPath[0].node.workflowId === execution.workflowId;
  const onlyPlainCalls =
    complete &&
    !node.containerId &&
    parents.every((p) => isWorkflowCall(p) && !p.node.containerId);
  return startsInTopGraph && onlyPlainCalls ? callPath : null;
}

/**
 * 에러로 끝난 노드의 출력에 다시 시도할 상태(`_retryState`)가 있으면 그 노드가 돈 호출 깊이를 적는다. 없으면 받은 값을 그대로
 * 돌려준다. {@link resolveCallPath} 가 재시도 때 이 값과 호출 경로의 길이를 맞춰 본다.
 */
export function withCallDepth<T>(
  output: T,
  { recursionDepth }: Pick<ExecutionContext, 'recursionDepth'>,
): T {
  const state = (output as Record<string, unknown> | null | undefined)?.[
    RETRY_STATE_KEY
  ];
  if (!state) return output;
  return {
    ...output,
    [RETRY_STATE_KEY]: { ...state, [RETRY_CALL_DEPTH_KEY]: recursionDepth },
  };
}

/**
 * 호출 경로를 엔진이 재개할 때 쓰는 호출 스택으로 바꾼다. `executeInline` 이 서브 워크플로우에 들어갈 때마다 쌓는
 * 값(`context._callStack`)과 같아야 한다. 어긋나면 재시도한 턴이 다시 대기한 뒤의 재개가 다른 자리로 들어간다.
 * `execution-engine.service.retry-sub-workflow.spec.ts` 가 두 값을 대조한다.
 *
 * 재시도는 호출마다 새 시도라 시간 한도는 지금 노드 설정으로 정하고 누적 실행 시간은 0 에서 시작한다
 * (CLE-NODE-SUBWF-TIMEOUT 「마지막 턴 재시도」).
 */
export function callPathFrames(
  execution: Pick<Execution, 'recursionDepth'>,
  node: Pick<Node, 'workflowId'>,
  callPath: ReadonlyArray<NodeRow>,
): ResumeCallStackFrame[] {
  return callPath.map(({ node: caller }, i) => {
    const timeoutMs = syncTimeoutMs(caller.config?.timeout);
    return {
      // 호출 노드의 다음 칸이 부른 워크플로우다. 맨 안쪽 호출은 재시도할 노드가 든 워크플로우를 불렀다.
      workflowId: (callPath[i + 1]?.node ?? node).workflowId,
      invokerNodeId: caller.id,
      recursionDepth: execution.recursionDepth + i + 1,
      ...(timeoutMs > 0 ? { timeoutMs, activeRunningMs: 0 } : {}),
    };
  });
}
