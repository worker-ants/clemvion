import {
  pickSopCheckpointFields,
  readSopCheckpoint,
} from '../../../nodes/ai/sop-agent/sop-agent-checkpoint';
import { SOP_TRACE_ROWS_FIELD } from '../../../nodes/ai/sop-agent/sop-agent-trace';
import { sopAgentNodeMetadata } from '../../../nodes/ai/sop-agent/sop-agent.schema';
import type { ExecutionContext } from '../../../nodes/core/node-handler.interface';
import { verifiedPrincipalOf } from '../../../nodes/core/trigger-identity';
import {
  insertSopTraceEvents,
  type SopTraceEventInsert,
  toSopTracePayload,
} from '../../sop/trace';
import type { SopTracePayload } from '../../websocket/websocket-events.types';
import type { LinkedTransactionWrite } from '../engine-driver.interface';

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

/**
 * 한 턴의 SOP 추적 기록. 저장 트랜잭션에 넘길 쓰기와, 그 쓰기가 넣은 이벤트로 만든 발행 페이로드다.
 */
export interface SopTraceTurnRecord {
  /** 재대기(체크포인트)나 노드 마감(마지막 노드 출력)의 노드 실행 저장과 같은 트랜잭션에서 그 턴의 행을 넣는다. */
  readonly write: LinkedTransactionWrite;
  /**
   * 발행할 `execution.sop_trace` 페이로드. 이 호출은 커밋을 확인하지 않는다. 쓰기가 끝까지 돌았을 때만 값이 있고
   * 그 전이면 null 이다. 그래서 호출부는 `afterCommit` 안에서만 읽어야 하고, 저장 전이가 커밋된 뒤(상태 전이가 적용됐다고 확인한 뒤)에만 읽는다(CLE-SOP-EVAL-TRACE 「실시간 전달」).
   */
  payloadAfterCommit(): SopTracePayload | null;
}

/**
 * 핸들러 반환에 실린 그 턴의 SOP 추적 저장 행을 기록으로 바꾼다. 행이 없으면 `undefined` 다.
 *
 * 엔진은 쓰기를 재대기나 노드 마감의 노드 실행 저장과 같은 트랜잭션에 넘긴다(CLE-SOP-EVAL-TRACE 「저장 시점」). 종결 가드가
 * 저장을 막으면 쓰기가 돌지 않아 추적도 남지 않고 발행할 페이로드도 없다. 쓰기는 시작할 때 앞서 받은 id 를 지운다. 그래서
 * 트랜잭션을 다시 돌려도 마지막으로 넣은 id 로만 발행한다. 노드 타입을 보지 않고 반환의 내부 필드만 본다. 그 필드는 SOP
 * 핸들러만 싣는다.
 */
export function sopTraceRecordOf(
  handlerResult: unknown,
): SopTraceTurnRecord | undefined {
  if (!handlerResult || typeof handlerResult !== 'object') return undefined;
  const rows = (handlerResult as Record<string, unknown>)[SOP_TRACE_ROWS_FIELD];
  if (!Array.isArray(rows) || rows.length === 0) return undefined;
  const inserts = rows as SopTraceEventInsert[];
  let insertedIds: string[] | null = null;
  return {
    write: async (manager) => {
      insertedIds = null;
      insertedIds = await insertSopTraceEvents(manager, inserts);
    },
    payloadAfterCommit: () =>
      insertedIds ? toSopTracePayload(inserts, insertedIds) : null,
  };
}
