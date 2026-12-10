import type { NodeRef } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import { SOP_NODE_CONNECTION_KEYS } from '../../../modules/sop/node/sop-node-connection-keys';
import type { SopNodeConnectionKey } from '../../../modules/sop/node/sop-node-connection-keys';
import type { ExecutionContext } from '../../core/node-handler.interface';
import type { VerifiedPrincipal } from '../../core/trigger-identity';

/** 노드 설정의 한도 기본값([출력 「설정 에코」](CLE-NODE-SOP-OUTPUT#설정-에코)) */
export const DEFAULT_MAX_TRANSITIONS_PER_TURN = 10;
export const DEFAULT_MAX_TURNS = 30;
export const DEFAULT_TOOL_TIMEOUT_SEC = 30;

/** 평가를 마친 노드 설정에서 노드가 쓰는 값 */
export interface SopNodeSettings {
  procedureBookId: string | null;
  connections: Partial<Record<SopNodeConnectionKey, string>>;
  llmConfigId: string | null;
  model: string | null;
  replyLlmConfigId: string | null;
  replyModel: string | null;
  maxTransitionsPerTurn: number;
  maxTurns: number;
  toolTimeoutSec: number;
}

/** AI 에이전트 멀티턴과 같은 대화 기록 항목 */
export interface SopChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export function readSettings(config: Record<string, unknown>): SopNodeSettings {
  const connections: Partial<Record<SopNodeConnectionKey, string>> = {};
  const rawConnections = config.connections;
  if (rawConnections && typeof rawConnections === 'object') {
    for (const key of SOP_NODE_CONNECTION_KEYS) {
      const id = stringOf((rawConnections as Record<string, unknown>)[key]);
      if (id) connections[key] = id;
    }
  }
  return {
    procedureBookId: stringOf(config.procedureBookId),
    connections,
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
  };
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

export function finite(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
