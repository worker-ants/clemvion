import {
  pickSopCheckpointFields,
  readSopCheckpoint,
} from '../../../nodes/ai/sop-agent/sop-agent-checkpoint';
import { sopAgentNodeMetadata } from '../../../nodes/ai/sop-agent/sop-agent.schema';
import type { ExecutionContext } from '../../../nodes/core/node-handler.interface';
import { verifiedPrincipalOf } from '../../../nodes/core/trigger-identity';

/**
 * 엔진이 SOP 에이전트 노드를 위해 하는 일을 한 곳에 모은다. 엔진 본문은 이 파일의 함수를 한 줄씩 부른다.
 * 노드 타입을 아는 곳도 여기뿐이다.
 */

/** SOP 에이전트 노드 타입. 노드 메타데이터가 정본이다. */
export const SOP_AGENT_NODE_TYPE = sopAgentNodeMetadata.type;

/**
 * 노드 첫 진입 때 핸들러 맥락에 더할 필드. SOP 에이전트 노드에만 검증된 고객을 넘긴다. 핸들러는 triggerData 를 직접
 * 읽지 않는다(CLE-EXEC-CONTEXT 규칙 3, CLE-NODE-SOP-EXEC 「턴 맥락」).
 */
export function sopEntryContextFields(
  nodeType: string,
  context: ExecutionContext,
): { principal?: ReturnType<typeof verifiedPrincipalOf> } {
  return nodeType === SOP_AGENT_NODE_TYPE
    ? { principal: verifiedPrincipalOf(context.triggerData?.identity) }
    : {};
}

/**
 * 재개 상태를 SOP 에이전트 노드에 맞게 다듬는다(SOP 노드가 아니면 아무것도 하지 않는다).
 *
 * runner 상태 형식이 다르거나 상태를 읽을 수 없으면 던진다. 던지면 재개 관문이 `RESUME_INCOMPATIBLE_STATE` 로
 * 정리한다(CLE-NODE-SOP-EXEC 「턴 처리」 1단계). principal 과 평가한 노드 설정은 체크포인트에 없으므로 재개할 때마다
 * 실행 입력과 노드 설정에서 다시 만든다.
 */
export function prepareSopResumeState(
  nodeType: string,
  resumeState: Record<string, unknown>,
  resolvedConfig: Record<string, unknown>,
  context: ExecutionContext,
): void {
  if (nodeType !== SOP_AGENT_NODE_TYPE) return;
  if (!readSopCheckpoint(resumeState)) {
    throw new Error(
      `SOP resume state is unreadable (sopStateVersion=${String(
        resumeState.sopStateVersion,
      )})`,
    );
  }
  resumeState.principal = verifiedPrincipalOf(context.triggerData?.identity);
  resumeState.sopNodeConfig = { ...resolvedConfig };
}

/**
 * 체크포인트에 싣는 SOP 고유 필드. runner 상태 형식 버전이 있을 때만 싣는다. ai_agent · IE 체크포인트 모양은 그대로다
 * (CLE-NODE-SOP-EXEC 「재개 체크포인트」).
 */
export function sopCheckpointFieldsOf(
  source: Record<string, unknown>,
): Record<string, unknown> {
  return source.sopStateVersion !== undefined
    ? pickSopCheckpointFields(source)
    : {};
}
