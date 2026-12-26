import {
  pickSopCheckpointFields,
  readSopCheckpoint,
} from '../../../nodes/ai/sop-agent/sop-agent-checkpoint';
import { checkSopCardResponse } from '../../../nodes/ai/sop-agent/sop-agent-card-response';
import {
  SOP_CONFIRMATION_INTERACTION_TYPE,
  SOP_PENDING_CHOICES_KEY,
  SOP_PENDING_CONFIRMATIONS_KEY,
  SOP_TURN_SKIPPED_FIELD,
  readPendingPrompts,
  type SopPendingChoice,
  type SopPendingConfirmation,
} from '../../../nodes/ai/sop-agent/sop-agent-prompts';
import { SOP_TRACE_ROWS_FIELD } from '../../../nodes/ai/sop-agent/sop-agent-trace';
import { sopAgentNodeMetadata } from '../../../nodes/ai/sop-agent/sop-agent.schema';
import type { SopAgentEndReason } from '@workflow/ai-end-reason';
import { triggerDataOf } from './sub-workflow-identity';
import type {
  ExecutionContext,
  SopAgentExecutionContext,
} from '../../../nodes/core/node-handler.interface';
import {
  triggerIdentityOf,
  verifiedPrincipalOf,
} from '../../../nodes/core/trigger-identity';
import {
  insertSopTraceEvents,
  type SopTraceEventInsert,
  toSopTracePayload,
} from '../../sop/trace';
import type { SopTracePayload } from '../../websocket/websocket-events.types';
import type { LinkedTransactionWrite } from '../engine-driver.interface';
import type { GraphEdge } from '../graph/graph-builder';

/**
 * 엔진이 SOP 에이전트 노드를 위해 하는 일을 한 곳에 모은다. 엔진 본문은 이 파일의 함수를 한 줄씩 부른다.
 * 노드 타입을 아는 곳도 여기뿐이다.
 */

/** SOP 에이전트 노드 타입. 노드 메타데이터가 정본이다. */
export const SOP_AGENT_NODE_TYPE = sopAgentNodeMetadata.type;

/** 엔진이 SOP 에이전트 노드 핸들러에 넘기는 고객 식별 두 필드. */
type SopIdentityFields = Pick<
  SopAgentExecutionContext,
  'principal' | 'identity'
>;

/**
 * 실행 입력의 최상위 `identity` 로 SOP 노드 핸들러에 넘길 두 필드를 만든다. `principal` 은 검증된 고객이고, `identity` 는
 * 검증 결과를 바꾸지 않은 사본이다(runner 가 `turn_start` 추적에만 싣는다). 실행 입력은 엔진이 읽고 핸들러는 triggerData 를
 * 직접 읽지 않는다(CLE-EXEC-CONTEXT 규칙 3, CLE-NODE-SOP-EXEC 「턴 맥락」). 서브 워크플로우 안의 노드는 두 필드가 모두
 * `null` 이다({@link triggerDataOf}).
 */
function sopIdentityFieldsOf(context: ExecutionContext): SopIdentityFields {
  const identity: unknown = triggerDataOf(context)?.identity;
  return {
    principal: verifiedPrincipalOf(identity),
    identity: triggerIdentityOf(identity),
  };
}

/**
 * 노드 첫 진입 때 핸들러 맥락에 더할 필드. SOP 에이전트 노드에만 고객 식별 두 필드를 넘기고 다른 노드는 빈 객체다.
 */
export function sopEntryContextFields(
  nodeType: string,
  context: ExecutionContext,
): Partial<SopIdentityFields> {
  return nodeType === SOP_AGENT_NODE_TYPE ? sopIdentityFieldsOf(context) : {};
}

/** 범위 밖 문의를 넘기는 출력 포트이자 종료 사유 */
const OUT_OF_SCOPE_PORT = 'out_of_scope' satisfies SopAgentEndReason;

/** `out_of_scope` 포트의 연결 여부. SOP 에이전트 노드가 아니면 빈 객체다. */
export interface OutOfScopePortFields {
  readonly outOfScopePortConnected?: boolean;
}

/**
 * SOP 에이전트 노드의 `out_of_scope` 포트에 연결선이 있는지 본다(CLE-NODE-SOP-EXEC 「턴 맥락」). `outgoingEdgeMap` 은 그 턴이 끝난 뒤
 * 엔진이 따라갈 그래프의 노드별 나가는 연결선이다. 첫 진입 · 재개 · 마지막 턴 재시도가 저마다 자기 그래프의 것을
 * 넘긴다. 저장해 두면 대기하는 동안 바뀐 연결선을 놓치므로 턴마다 다시 본다.
 */
export function outOfScopePortFields(
  node: { id: string; type: string },
  outgoingEdgeMap: ReadonlyMap<string, readonly GraphEdge[]>,
): OutOfScopePortFields {
  if (node.type !== SOP_AGENT_NODE_TYPE) return {};
  return {
    outOfScopePortConnected: (outgoingEdgeMap.get(node.id) ?? []).some(
      (edge) => edge.sourcePort === OUT_OF_SCOPE_PORT,
    ),
  };
}

/**
 * 재개 상태를 SOP 에이전트 노드에 맞게 다듬는다(SOP 노드가 아니면 아무것도 하지 않는다).
 *
 * runner 상태 형식이 다르거나 상태를 읽을 수 없으면 던진다. 던지면 재개 관문이 `RESUME_INCOMPATIBLE_STATE` 로
 * 정리한다(CLE-NODE-SOP-EXEC 「턴 처리」 1단계). principal · identity · 재귀 깊이와 평가한 노드 설정은 체크포인트에
 * 없으므로 재개할 때마다 실행 입력 · 실행 행 · 노드 설정에서 다시 만든다. `out_of_scope` 포트의 연결 여부도 넘겨받은 값으로 늘 덮어쓴다.
 * 넘기지 않으면 이어지지 않은 것으로 본다.
 */
export function prepareSopResumeState(
  nodeType: string,
  resumeState: Record<string, unknown>,
  resolvedConfig: Record<string, unknown>,
  context: ExecutionContext,
  outOfScopePortConnected?: boolean,
): void {
  if (nodeType !== SOP_AGENT_NODE_TYPE) return;
  if (!readSopCheckpoint(resumeState)) {
    throw new Error(
      `SOP resume state is unreadable (sopStateVersion=${String(
        resumeState.sopStateVersion,
      )})`,
    );
  }
  Object.assign(resumeState, sopIdentityFieldsOf(context));
  resumeState.recursionDepth = context.recursionDepth;
  resumeState.outOfScopePortConnected = outOfScopePortConnected === true;
  resumeState.sopNodeConfig = { ...resolvedConfig };
}

/** 확인 카드 대기 표면. 엔진 안에서는 `ai_conversation` 의 하위 상태다(CLE-IX-TYPES). */
export { SOP_CONFIRMATION_INTERACTION_TYPE };

/** 대기 이벤트와 대기 저장 출력의 `conversationConfig` 에 더하는 SOP 카드 · 선택지. 빈 목록은 싣지 않는다. */
export interface SopConversationPrompts {
  pendingConfirmations?: SopPendingConfirmation[];
  pendingChoices?: SopPendingChoice[];
}

/**
 * 재개 상태의 카드 · 선택지를 `conversationConfig` 에 더할 필드로 꺼낸다(CLE-NODE-SOP-CARD 「확인 카드」 · 「선택지」).
 * SOP 노드가 아니거나 둘 다 비었으면 빈 객체다. 카드는 확인 카드 대기에만 있고 선택지는 두 대기 표면 모두에 있을 수 있다.
 */
export function sopConversationPromptsOf(
  nodeType: string,
  resumeState: Record<string, unknown> | undefined,
): SopConversationPrompts {
  if (nodeType !== SOP_AGENT_NODE_TYPE || !resumeState) return {};
  const { pendingConfirmations, pendingChoices } =
    readPendingPrompts(resumeState);
  return {
    ...(pendingConfirmations.length > 0 ? { pendingConfirmations } : {}),
    ...(pendingChoices.length > 0 ? { pendingChoices } : {}),
  };
}

/**
 * 대기 저장 출력(`NodeExecution.outputData`)에 카드 · 선택지를 싣는다. EIA 상태 조회가 `context.nodeOutput.conversationConfig`
 * 로 읽고, 다음 재개 턴에 {@link restoreSopPendingPrompts} 가 되돌려 넣는다. 재개 체크포인트는 스펙이 정한 필드만 싣기
 * 때문에 카드 · 선택지는 여기에 둔다. 실을 것이 없으면 키를 만들지 않는다.
 */
export function withSopConversationPrompts(
  nodeType: string,
  persisted: Record<string, unknown>,
  resumeState: Record<string, unknown> | undefined,
): void {
  const prompts = sopConversationPromptsOf(nodeType, resumeState);
  if (Object.keys(prompts).length === 0) return;
  const existing = persisted.conversationConfig;
  persisted.conversationConfig = {
    ...(existing !== null &&
    typeof existing === 'object' &&
    !Array.isArray(existing)
      ? existing
      : {}),
    ...prompts,
  };
}

/**
 * 재개 턴에서 직전 대기 저장 출력의 카드 · 선택지를 재개 상태에 되돌려 넣는다. 재개 상태는 체크포인트로 다시 만들기
 * 때문에 직전 대기에 보인 프롬프트는 이렇게 이어 받는다. 핸들러가 선택지 문구를 고르기 응답으로 바꾸고, 턴을 돌리지 않는
 * 응답에 같은 대기를 다시 보이는 데 쓴다.
 */
export function restoreSopPendingPrompts(
  nodeType: string,
  resumeState: Record<string, unknown>,
  cachedOutput: Record<string, unknown> | undefined,
): void {
  if (nodeType !== SOP_AGENT_NODE_TYPE) return;
  const conv = cachedOutput?.conversationConfig;
  const { pendingConfirmations, pendingChoices } = readPendingPrompts(
    conv !== null && typeof conv === 'object' && !Array.isArray(conv)
      ? (conv as Record<string, unknown>)
      : {},
  );
  resumeState[SOP_PENDING_CONFIRMATIONS_KEY] = pendingConfirmations;
  resumeState[SOP_PENDING_CHOICES_KEY] = pendingChoices;
}

/**
 * 재개 스냅샷 `output.interaction.data` 에 카드 응답임을 표시한다(CLE-NODE-SOP-OUTPUT 「재개 직후」). SOP 노드의 폼 제출은
 * 카드 응답뿐이라 `via: 'sop_confirmation'` 을 더한다. 다른 노드는 그대로 돌려준다.
 *
 * 형식이 맞는 응답은 카드 응답 키(`decision` · `caseId` · `actionId` · `version` · `modify` 일 때의 `changes`)만 남긴다
 * (CLE-NODE-OUTPUT-FLOW 「재개 입력」). 명령 경계가 형식을 이미 검사하므로 틀린 응답은 오지 않는다. 그래도 오면 받은 값에
 * 표시만 더한다.
 */
export function sopResumedFormData(
  nodeType: string,
  data: Record<string, unknown>,
): Record<string, unknown> {
  if (nodeType !== SOP_AGENT_NODE_TYPE) return data;
  const checked = checkSopCardResponse(data);
  return {
    ...(checked.ok ? checked.value : data),
    via: SOP_CONFIRMATION_INTERACTION_TYPE,
  };
}

/**
 * SOP 노드에 온 `submit_form` 의 카드 응답 형식을 명령 경계에서 검사한다(CLE-NODE-SOP-CARD 「응답」). 틀리면 걸린 키와
 * 이유를 돌려준다. SOP 노드가 아니면 null 이다. 키가 지금 보류 중인 카드와 다른 응답은 여기서 거부하지 않는다.
 */
export function sopCardResponseViolationOf(
  nodeType: string,
  formData: unknown,
): { field: string; message: string } | null {
  if (nodeType !== SOP_AGENT_NODE_TYPE) return null;
  const checked = checkSopCardResponse(formData);
  return checked.ok ? null : { field: checked.field, message: checked.message };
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
 * SOP 에이전트 노드가 재개 입력으로 턴을 돌리지 않고 지금 대기를 그대로 뒀는지 본다. 핸들러가 반환에 싣는 내부 필드
 * `SOP_TURN_SKIPPED_FIELD` 가 `true` 일 때만 참이다. 그런 재개(보류 카드가 없는 카드 응답 등)에는 응답이 없으므로 엔진은
 * `execution.ai_message` 를 보내지 않고 같은 대기만 새 `execution.waiting_for_input` 으로 다시 보낸다(CLE-NODE-SOP-CARD
 * 「응답」). SOP 노드가 아니면 늘 거짓이라 다른 대화 노드의 재개 경로는 바뀌지 않는다.
 */
export function sopTurnSkipped(
  nodeType: string,
  handlerResult: unknown,
): boolean {
  if (nodeType !== SOP_AGENT_NODE_TYPE) return false;
  if (!handlerResult || typeof handlerResult !== 'object') return false;
  return (
    (handlerResult as Record<string, unknown>)[SOP_TURN_SKIPPED_FIELD] === true
  );
}

/**
 * SOP 에이전트 노드가 답하지 않고 `out_of_scope` 포트로 끝낸 턴인지 본다. 이 턴에는 응답이 없으므로 엔진은
 * `execution.ai_message` 를 보내지 않는다(CLE-NODE-SOP-EXEC 「실시간 이벤트」). 추적은 그대로 보낸다.
 */
export function sopTurnEndedWithoutReply(
  nodeType: string,
  handlerResult: unknown,
): boolean {
  if (nodeType !== SOP_AGENT_NODE_TYPE) return false;
  if (!handlerResult || typeof handlerResult !== 'object') return false;
  return (handlerResult as Record<string, unknown>).port === OUT_OF_SCOPE_PORT;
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
