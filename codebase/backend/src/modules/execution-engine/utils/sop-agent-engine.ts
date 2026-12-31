import {
  pickSopCheckpointFields,
  readSopCheckpoint,
} from '../../../nodes/ai/sop-agent/sop-agent-checkpoint';
import { SOP_APPROVAL_TURN_FIELD } from '../../../nodes/ai/sop-agent/sop-agent-approval';
import { checkSopCardResponse } from '../../../nodes/ai/sop-agent/sop-agent-card-response';
import type { SopCaseApprovalOutput } from '../../../nodes/ai/sop-agent/sop-agent-output';
import {
  SOP_CONFIRMATION_INTERACTION_TYPE,
  SOP_NO_REPLY_FIELD,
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
  SopApprovalTurnInput,
} from '../../../nodes/core/node-handler.interface';
import {
  triggerIdentityOf,
  verifiedPrincipalOf,
} from '../../../nodes/core/trigger-identity';
import { NodeExecution } from '../../node-executions/entities/node-execution.entity';
import type { Node } from '../../nodes/entities/node.entity';
import {
  closeSopApprovalsForExecutionEnd,
  closeSopApprovalsForNodeEnd,
  readSopApprovalSignal,
  reopenSopApprovalsForRetry,
  saveSopApprovalTurn,
  type SopApprovalDb,
  type SopApprovalSignalRow,
  type SopApprovalTurnWrite,
} from '../../sop/approval';
import {
  insertSopTraceEvents,
  type SopTraceEventInsert,
  toSopTracePayload,
} from '../../sop/trace';
import type { SopTracePayload } from '../../websocket/websocket-events.types';
import {
  In,
  type DataSource,
  type EntityManager,
  type Repository,
} from 'typeorm';
import type { LinkedTransactionWrite } from '../engine-driver.interface';
import type { GraphEdge } from '../graph/graph-builder';
import type { ContinuationPayload } from '../queues/continuation-execution.queue';
import type { ResumeTurnInput } from '../resume-turn-dispatch';

/**
 * 엔진이 SOP 에이전트 노드를 위해 하는 일을 한 곳에 모은다. 엔진 본문은 이 파일의 함수를 한 줄씩 부른다.
 * 노드 타입을 비교하는 곳도 여기뿐이다. 신호 · 대기 유형 · 체크포인트 허용 목록을 보는 분기는 엔진에 있다.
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

/** 연결선을 아직 읽지 않은 곳에서 쓰는 {@link outOfScopePortFields}. SOP 에이전트 노드가 아니면 읽지 않고 빈 객체다. */
export async function loadOutOfScopePortFields(
  node: { id: string; type: string },
  loadEdges: () => Promise<ReadonlyMap<string, readonly GraphEdge[]>>,
): Promise<OutOfScopePortFields> {
  if (node.type !== SOP_AGENT_NODE_TYPE) return {};
  return outOfScopePortFields(node, await loadEdges());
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
 * SOP 에이전트 노드가 대기로 끝낸 턴에 보낼 응답이 없는지 본다. 그러면 엔진은 `execution.ai_message` 를 보내지 않고
 * 대기만 새 `execution.waiting_for_input` 으로 보낸다. 경우는 둘이고 핸들러가 반환의 내부 필드로 알린다.
 *
 * - 재개 입력으로 턴을 돌리지 않고 지금 대기를 그대로 뒀다(보류 카드가 없는 카드 응답 등, CLE-NODE-SOP-CARD 「응답」).
 * - 담당자의 결정을 받았지만 고객에게 알릴 글이 없다(이미 반영한 결정 등).
 *
 * SOP 노드가 아니면 늘 거짓이라 다른 대화 노드의 재개 경로는 바뀌지 않는다.
 */
export function sopTurnWithoutReply(
  nodeType: string,
  handlerResult: unknown,
): boolean {
  if (nodeType !== SOP_AGENT_NODE_TYPE) return false;
  if (!handlerResult || typeof handlerResult !== 'object') return false;
  const result = handlerResult as Record<string, unknown>;
  return (
    result[SOP_TURN_SKIPPED_FIELD] === true ||
    result[SOP_NO_REPLY_FIELD] === true
  );
}

/**
 * SOP 에이전트 노드가 응답 없이 끝낸 턴인지 본다. 답하지 않고 `out_of_scope` 포트로 넘긴 턴과 고객에게 알릴 글이 없는 결정
 * 턴이다. 엔진은 `execution.ai_message` 를 보내지 않는다(CLE-NODE-SOP-EXEC 「실시간 이벤트」). 추적은 그대로 보낸다.
 */
export function sopTurnEndedWithoutReply(
  nodeType: string,
  handlerResult: unknown,
): boolean {
  if (sopTurnWithoutReply(nodeType, handlerResult)) return true;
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

/** 한 턴에 노드 실행과 함께 저장할 SOP 기록. 추적 행과 고객 요청 승인을 한 쓰기로 묶는다. */
export interface SopTurnRecord extends SopTraceTurnRecord {
  /** 알림을 보낼 새 승인 요청. {@link payloadAfterCommit} 과 같이 커밋된 뒤에만 읽는다. */
  createdApprovalIdsAfterCommit(): string[];
}

/**
 * 핸들러 반환에서 그 턴에 함께 저장할 기록을 꺼낸다. 추적 행도 승인 요청의 저장 값도 없으면 `undefined` 다.
 *
 * 승인 요청은 추적 행이 없는 턴에도 저장한다. `nodeExec` 는 이 턴을 저장하는 노드 실행 행이다. 노드가 끝나는 턴이면 남은
 * 요청을 닫고, 핸들러가 닫기 전에 만든 출력을 닫은 뒤의 값으로 고쳐 다시 저장한다.
 *
 * 새 승인 요청이 있는데 노드 실행 행이 없으면 던진다. 저장하지 못한 요청은 담당자가 볼 수 없으므로 고객에게 기다리라고 답하면
 * 안 된다.
 */
export function sopTurnRecordOf(
  handlerResult: unknown,
  nodeExec: NodeExecution | null,
): SopTurnRecord | undefined {
  const trace = sopTraceRecordOf(handlerResult);
  const approvals = approvalTurnOf(handlerResult);
  if (!approvals) {
    return trace && { ...trace, createdApprovalIdsAfterCommit: () => [] };
  }
  if (!nodeExec && approvals.requested.length > 0) {
    throw new Error(
      `SOP approval request cannot be saved: node execution row is missing (executionId=${approvals.executionId} nodeId=${approvals.nodeId})`,
    );
  }
  let createdIds: string[] = [];
  return {
    write: async (manager) => {
      createdIds = [];
      await trace?.write(manager);
      if (!nodeExec) return;
      ({ createdIds } = await saveSopApprovalTurn(manager, {
        ...approvals,
        nodeExecutionId: nodeExec.id,
      }));
      if (approvals.nodeEnded) await syncClosedApprovals(manager, nodeExec);
    },
    payloadAfterCommit: () => trace?.payloadAfterCommit() ?? null,
    createdApprovalIdsAfterCommit: () => createdIds,
  };
}

function approvalTurnOf(
  handlerResult: unknown,
): SopApprovalTurnWrite | undefined {
  if (!handlerResult || typeof handlerResult !== 'object') return undefined;
  return (handlerResult as Record<string, unknown>)[SOP_APPROVAL_TURN_FIELD] as
    SopApprovalTurnWrite | undefined;
}

/**
 * 턴의 기록 없이 SOP 에이전트 노드를 끝내는 저장에 끼울 닫기. SOP 노드가 아니면 `undefined` 라서 다른 노드의 저장에는
 * 조회가 늘지 않는다.
 */
export function sopNodeEndWriteOf(
  nodeType: string,
  nodeExec: Pick<NodeExecution, 'id' | 'executionId' | 'outputData'>,
): LinkedTransactionWrite | undefined {
  if (nodeType !== SOP_AGENT_NODE_TYPE) return undefined;
  return async (manager) => {
    await closeSopApprovalsForNodeEnd(manager, {
      executionId: nodeExec.executionId,
      nodeExecutionId: nodeExec.id,
    });
    await syncClosedApprovals(manager, nodeExec);
  };
}

/**
 * 처음부터 다시 돌릴 SOP 에이전트 노드의 남은 승인 요청을 닫는다. 새 노드 실행은 대화를 처음부터 시작해 앞선 요청의
 * 결정을 반영할 대기가 없다(CLE-SOP-APPROVAL 「저장과 반영」). 처리 중이던 턴을 다시 돌리는 재생은 그 대기를 되살리므로
 * 닫지 않는다. `nodeIds` 가운데 SOP 노드가 없으면 트랜잭션을 열지 않는다.
 */
export async function closeRestartedSopApprovals(
  db: {
    nodes: Pick<Repository<Node>, 'findBy'>;
    dataSource: Pick<DataSource, 'transaction'>;
  },
  executionId: string,
  nodeIds: readonly string[],
): Promise<void> {
  if (nodeIds.length === 0) return;
  const sopNodes = await db.nodes.findBy({
    id: In([...new Set(nodeIds)]),
    type: SOP_AGENT_NODE_TYPE,
  });
  if (sopNodes.length === 0) return;
  await db.dataSource.transaction(async (manager) => {
    for (const { id } of sopNodes) {
      await closeSopApprovalsForExecutionEnd(manager, executionId, id);
    }
  });
}

/**
 * 재시도가 실행을 얻는 트랜잭션에 끼울 다시 열기. 실패한 행이 끝나면서 닫은 승인 요청을 새 행으로 다시 연다
 * (CLE-SOP-APPROVAL 「저장과 반영」). 실행을 얻지 못한 재시도는 부르지 않는다. 열어 두면 이어 갈 대화가 없는 요청에
 * 담당자가 결정하게 된다.
 *
 * SOP 노드가 아니거나 실패한 행의 ID 가 없는 옛 재시도면 `undefined` 다.
 */
export function sopRetryClaimWriteOf(
  nodeType: string,
  rows: { fromNodeExecutionId: string | undefined; toNodeExecutionId: string },
): LinkedTransactionWrite | undefined {
  const { fromNodeExecutionId, toNodeExecutionId } = rows;
  if (nodeType !== SOP_AGENT_NODE_TYPE || !fromNodeExecutionId) {
    return undefined;
  }
  return async (manager) => {
    await reopenSopApprovalsForRetry(manager, {
      fromNodeExecutionId,
      toNodeExecutionId,
    });
  };
}

/**
 * 마지막 출력의 `cases[].approval` 가운데 아직 기다리는 것으로 적힌 값을 지금 행의 값으로 바꿔 저장한다. 출력은 핸들러가 닫기
 * 전에 만들었다. 노드 실행의 출력과 노드 출력 캐시가 같은 객체를 가리키므로 제자리에서 고쳐 이벤트와 다음 노드도 같은 값을
 * 본다.
 */
async function syncClosedApprovals(
  manager: Pick<EntityManager, 'query' | 'update'>,
  nodeExec: Pick<NodeExecution, 'id' | 'outputData'>,
): Promise<void> {
  let changed = false;
  for (const approval of pendingApprovalsOf(nodeExec.outputData)) {
    const row = await readSopApprovalSignal(
      manager,
      approval.approvalRequestId,
    );
    if (!row) continue;
    approval.status = row.status;
    approval.decidedAt = row.decidedAt?.toISOString() ?? null;
    if (row.result) approval.result = row.result;
    changed = true;
  }
  if (!changed) return;
  await manager.update(
    NodeExecution,
    { id: nodeExec.id },
    { outputData: nodeExec.outputData as object },
  );
}

function pendingApprovalsOf(outputData: unknown): SopCaseApprovalOutput[] {
  const { output } = (outputData ?? {}) as {
    output?: { result?: { cases?: unknown } };
  };
  const cases = output?.result?.cases;
  if (!Array.isArray(cases)) return [];
  return (cases as { approval?: SopCaseApprovalOutput }[])
    .map((item) => item.approval)
    .filter(
      (approval): approval is SopCaseApprovalOutput =>
        approval?.status === 'pending',
    );
}

/** 결정 신호가 가리키는 대기. 저장된 요청이 이 대기의 것일 때만 재개한다. */
interface SopApprovalTarget {
  executionId: string;
  nodeExecutionId: string;
}

/**
 * 재개 신호를 받은 대기에 반영할 결정이 저장돼 있는지 본다. 재개 claim 과 같은 트랜잭션에서 부르고, 거짓이면 claim 을 되돌려
 * 실행 상태를 바꾸지 않는다. 같은 신호가 두 번 왔거나, 닫혔거나, 정리 작업이 옮긴 노드 실행과 다른 옛 신호가 여기서
 * 걸러진다(CLE-SOP-APPROVAL 「저장과 반영」).
 */
export async function sopApprovalReadyToApply(
  manager: SopApprovalDb,
  approvalRequestId: string,
  target: SopApprovalTarget,
): Promise<boolean> {
  const row = await readSopApprovalSignal(manager, approvalRequestId);
  return (
    row !== null &&
    row.nodeExecutionId === target.nodeExecutionId &&
    sopApprovalTurnInputOf(row, {
      executionId: target.executionId,
      nodeId: row.nodeId,
      isRetry: false,
    }) !== null
  );
}

/**
 * 저장된 결정으로 결정 턴의 입력을 만든다. 반영할 수 없으면 null 이고 턴을 돌리지 않는다.
 *
 * 노드 실행 ID 는 견주지 않는다. 멈춘 턴을 새 노드 실행으로 다시 돌릴 때 요청 행은 아직 옛 노드 실행을 가리킨다.
 *
 * 재시도(`isRetry`)는 이미 반영한 결정도 받는다. 실행한 뒤 응답 작성이 실패한 턴은 결정을 반영한 채로 끝나고, runner 가
 * 저장된 결과와 같은 실행 키로 이어 간다. 반영하지 않고 닫힌 결정(`applied_at` 이 비고 `result` 가 있다)은 재시도도 받지
 * 않는다. 담당자에게 이미 실행하지 않았다고 보였다.
 */
export function sopApprovalTurnInputOf(
  row: SopApprovalSignalRow | null,
  target: { executionId: string; nodeId: string; isRetry: boolean },
): SopApprovalTurnInput | null {
  if (
    !row ||
    row.executionId !== target.executionId ||
    row.nodeId !== target.nodeId ||
    row.status === 'pending' ||
    row.status === 'closed'
  ) {
    return null;
  }
  const applied = row.appliedAt !== null;
  if (applied ? !target.isRetry : row.result !== null) return null;
  return {
    approvalRequestId: row.approvalRequestId,
    decision: row.status,
    ...(row.customerMessage ? { customerMessage: row.customerMessage } : {}),
  };
}

/**
 * 결정 신호로 돌릴 턴의 입력. SOP 에이전트 노드에 온 결정 신호가 아니면 null 이다.
 *
 * 신호에는 ID 만 있다. 결정은 저장된 행이 정본이다. 반영할 수 없으면 `approval` 이 없고 핸들러가 턴을 돌리지 않는다.
 */
export async function sopResumeInputOf(
  manager: SopApprovalDb,
  node: { id: string; type: string },
  action: ContinuationPayload,
  target: { executionId: string; isRetry: boolean },
): Promise<ResumeTurnInput | null> {
  if (action.type !== 'sop_approval' || node.type !== SOP_AGENT_NODE_TYPE) {
    return null;
  }
  const { approvalRequestId } = action;
  const approval = sopApprovalTurnInputOf(
    await readSopApprovalSignal(manager, approvalRequestId),
    { ...target, nodeId: node.id },
  );
  return {
    source: 'sop_approval',
    message: approvalRequestId,
    ...(approval ? { approval } : {}),
  };
}
