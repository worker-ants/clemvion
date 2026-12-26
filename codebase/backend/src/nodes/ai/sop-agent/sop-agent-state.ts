import type { NodeRef } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import {
  SOP_APPROVER_ROLES,
  type SopApprovalWaitConfig,
} from '../../../modules/sop/runner';
import {
  SOP_CONNECTION_SERVICES,
  type SopConnectionService,
} from '../../../modules/sop/sop-connections';
import type { ExecutionContext } from '../../core/node-handler.interface';
import {
  triggerIdentityOf,
  type TriggerIdentity,
  type VerifiedPrincipal,
} from '../../core/trigger-identity';
import {
  APPROVAL_TIMEOUT_HOURS,
  DEFAULT_APPROVAL_ACTION,
  DEFAULT_APPROVER_ROLE,
  DEFAULT_RAG_THRESHOLD,
  SOP_APPROVAL_ACTIONS,
  type SopApprovalAction,
} from './sop-agent.schema';

/** 노드 설정의 한도 기본값([출력 「설정 에코」](CLE-NODE-SOP-OUTPUT#설정-에코)) */
export const DEFAULT_MAX_TRANSITIONS_PER_TURN = 10;
export const DEFAULT_MAX_TURNS = 30;
export const DEFAULT_TOOL_TIMEOUT_SEC = 30;

/** 평가를 마친 노드 설정에서 노드가 쓰는 값 */
export interface SopNodeSettings {
  procedureBookId: string | null;
  connections: Partial<Record<SopConnectionService, string>>;
  /** 절차집이 정한 이름표마다 고른 워크플로우 ID. 고르지 않은 이름표는 없다. */
  workflows: Record<string, string>;
  /** 안내 문서를 찾을 지식 저장소 */
  knowledgeBaseId: string | null;
  /** 지식 저장소 검색의 점수 하한 */
  ragThreshold: number;
  llmConfigId: string | null;
  model: string | null;
  replyLlmConfigId: string | null;
  replyModel: string | null;
  maxTransitionsPerTurn: number;
  maxTurns: number;
  toolTimeoutSec: number;
  /** 범위 밖 문의 넘기기 */
  outOfScopePort: boolean;
  /** 앞 노드가 넘긴 메시지로 바로 시작하기 */
  carryOverMessage: boolean;
  /** 고객이 확정한 승인 수준 action 을 넘길지 담당자의 결정을 기다릴지 */
  approvalAction: SopApprovalAction;
  /** 승인 시한과 결정할 역할. `approvalAction` 이 `wait` 일 때만 쓴다 */
  approvalWait: SopApprovalWaitConfig;
}

/** AI 에이전트 멀티턴과 같은 대화 기록 항목 */
export interface SopChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export function readSettings(config: Record<string, unknown>): SopNodeSettings {
  const connections: Partial<Record<SopConnectionService, string>> = {};
  const rawConnections = config.connections;
  if (rawConnections && typeof rawConnections === 'object') {
    for (const key of SOP_CONNECTION_SERVICES) {
      const id = stringOf((rawConnections as Record<string, unknown>)[key]);
      if (id) connections[key] = id;
    }
  }
  return {
    procedureBookId: stringOf(config.procedureBookId),
    connections,
    workflows: workflowsOf(config.workflows),
    knowledgeBaseId: stringOf(config.knowledgeBaseId),
    ragThreshold: ratioOf(config.ragThreshold, DEFAULT_RAG_THRESHOLD),
    llmConfigId: stringOf(config.llmConfigId),
    model: stringOf(config.model),
    replyLlmConfigId: stringOf(config.replyLlmConfigId),
    replyModel: stringOf(config.replyModel),
    maxTransitionsPerTurn: countOf(
      config.maxTransitionsPerTurn,
      DEFAULT_MAX_TRANSITIONS_PER_TURN,
    ),
    maxTurns: countOf(config.maxTurns, DEFAULT_MAX_TURNS),
    toolTimeoutSec: countOf(config.toolTimeoutSec, DEFAULT_TOOL_TIMEOUT_SEC),
    outOfScopePort: config.outOfScopePort === true,
    carryOverMessage: config.carryOverMessage === true,
    ...approvalSettingsOf(config),
  };
}

/**
 * 승인 처리 설정. 저장된 워크플로우에 값이 없거나 정한 값이 아니면 기본값으로 읽는다. 정한 값이 아닌 `approvalAction` 은
 * 기다리지 않고 넘기는 쪽이 된다.
 */
export function approvalSettingsOf(
  config: Record<string, unknown>,
): Pick<SopNodeSettings, 'approvalAction' | 'approvalWait'> {
  const hours = config.approvalTimeoutHours;
  return {
    approvalAction: oneOf(
      SOP_APPROVAL_ACTIONS,
      config.approvalAction,
      DEFAULT_APPROVAL_ACTION,
    ),
    approvalWait: {
      timeoutHours:
        typeof hours === 'number' &&
        Number.isInteger(hours) &&
        hours >= APPROVAL_TIMEOUT_HOURS.min &&
        hours <= APPROVAL_TIMEOUT_HOURS.max
          ? hours
          : APPROVAL_TIMEOUT_HOURS.default,
      approverRole: oneOf(
        SOP_APPROVER_ROLES,
        config.approverRole,
        DEFAULT_APPROVER_ROLE,
      ),
    },
  };
}

function oneOf<T extends string>(
  values: readonly T[],
  value: unknown,
  fallback: T,
): T {
  return values.find((item) => item === value) ?? fallback;
}

function workflowsOf(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([label, raw]) => {
      const id = stringOf(raw);
      return id ? [[label, id]] : [];
    }),
  );
}

export function workspaceIdOf(context: ExecutionContext): string {
  return stringOf(context.variables?.__workspaceId) ?? '';
}

export function sopNodeConfigOf(
  state: Record<string, unknown>,
): Record<string, unknown> {
  const config = state.sopNodeConfig;
  return config && typeof config === 'object'
    ? (config as Record<string, unknown>)
    : rawConfigOf(state);
}

export function rawConfigOf(
  state: Record<string, unknown>,
): Record<string, unknown> {
  const raw = state.rawConfig;
  return raw && typeof raw === 'object'
    ? { ...(raw as Record<string, unknown>) }
    : {};
}

export function principalOf(
  state: Record<string, unknown>,
): VerifiedPrincipal | null {
  const principal = state.principal;
  if (!principal || typeof principal !== 'object') return null;
  const value = principal as Partial<VerifiedPrincipal>;
  if (typeof value.userId !== 'string' || value.method !== 'hmac') return null;
  return {
    userId: value.userId,
    method: 'hmac',
    source: value.source ?? null,
  };
}

/**
 * 재개 상태의 `identity`. 엔진이 넘긴 실행 입력의 `identity` 사본이고 모양이 맞지 않거나 없으면 `null` 이다. 체크포인트에는
 * 없고 메모리에만 있다. runner 가 `turn_start` 추적에만 싣는다(CLE-NODE-SOP-EXEC 「턴 맥락」).
 */
export function identityOf(
  state: Record<string, unknown>,
): TriggerIdentity | null {
  return triggerIdentityOf(state.identity);
}

export function messagesOf(state: Record<string, unknown>): SopChatMessage[] {
  if (!Array.isArray(state.messages)) return [];
  return (state.messages as unknown[]).filter(
    (m): m is SopChatMessage =>
      !!m &&
      typeof m === 'object' &&
      ((m as SopChatMessage).role === 'user' ||
        (m as SopChatMessage).role === 'assistant') &&
      typeof (m as SopChatMessage).content === 'string',
  );
}

export function lastAssistantText(messages: SopChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'assistant') return messages[i].content;
  }
  return '';
}

export function nodeRefOf(state: Record<string, unknown>): NodeRef {
  const id = stringOf(state.nodeId) ?? '';
  return { id, label: id, type: 'sop_agent', config: rawConfigOf(state) };
}

export function stringOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

export function countOf(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : fallback;
}

/** 0 이상 1 이하의 수. 0 은 비운 값이 아니라 그대로 쓴다. */
export function ratioOf(value: unknown, fallback: number): number {
  return typeof value === 'number' && value >= 0 && value <= 1
    ? value
    : fallback;
}

export function finite(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
