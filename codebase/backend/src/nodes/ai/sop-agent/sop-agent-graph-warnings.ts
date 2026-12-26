/**
 * SOP 에이전트 노드의 그래프 경고 규칙(백엔드 전용). 절차집의 승인 상태와 도구 계약, 연결의 권한 범위, 지식 저장소가
 * 있는지, 이름표에 고른 워크플로우를 부를 수 있는지, 웹채팅 트리거의 회원 ID 출처는 저장 요청 밖의 데이터라 공유 패키지 규칙으로 표현할 수 없다. 저장 서비스가 조회한
 * 사실을 받아 판정만 한다.
 * 심각도는 모두 `warning` 이고 저장 · 실행을 막지 않는다.
 *
 * 근거: NERV `CLE-NODE-SOP-CONFIG` 「그래프 경고」, `CLE-NODE-SOP-KB` 「그래프 경고」, `CLE-NODE-SOP-WF` 「그래프 경고」,
 * `CLE-WF-WARN` 「백엔드 전용 비동기 규칙」.
 */

import type { GraphWarningRuleResult } from '../../core/graph-warning-rule';
import type { TriggerParameterDefinition } from '../../../modules/execution-engine/types/trigger-parameter.types';
import { procedureBookWorkflowLabels } from '../../../modules/sop/book/procedure-book-approval-inputs';
import type { ProcedureBookBinding } from '../../../modules/sop/book/procedure-book-definition.schema';
import { mismatchedParameterNames } from '../../../modules/sop/tool/workflow-binding';
import { bindingUsesPrincipal } from '../../../modules/sop/tool/value-expression';
import { scopeStatusIn } from '../../integration/_ops/scope-status';
import { IntegrationOps } from '../../integration/_ops/integration-ops';
import { isPlainRecord } from '../../../common/utils/plain-record';
import { isUuidShaped } from '../../../common/utils/uuid';

export const SOP_AGENT_BOOK_NOT_APPROVED_RULE_ID =
  'sop_agent:book-not-approved';
export const SOP_AGENT_CONNECTION_MISSING_RULE_ID =
  'sop_agent:connection-missing';
export const SOP_AGENT_CONNECTION_PERMISSION_RULE_ID =
  'sop_agent:connection-permission';
export const SOP_AGENT_MEMBER_SOURCE_MISMATCH_RULE_ID =
  'sop_agent:member-source-mismatch';
export const SOP_AGENT_KNOWLEDGE_BASE_MISSING_RULE_ID =
  'sop_agent:knowledge-base-missing';
export const SOP_AGENT_WORKFLOW_MISSING_RULE_ID = 'sop_agent:workflow-missing';
export const SOP_AGENT_WORKFLOW_WAITS_INPUT_RULE_ID =
  'sop_agent:workflow-waits-input';
export const SOP_AGENT_WORKFLOW_PARAMS_RULE_ID = 'sop_agent:workflow-params';

const SOP_AGENT_NODE_TYPE = 'sop_agent';

/** 평가 대상 노드의 최소 모양. TypeORM `Node` 가 그대로 맞는다. */
export interface SopAgentGraphNode {
  id: string;
  type?: string | null;
  config?: Record<string, unknown> | null;
}

/** 절차집의 최신 승인 버전에서 경고가 보는 값 */
export interface SopApprovedBookFacts {
  /** 그 버전의 바인딩이 쓰는 서비스 유형 */
  services: readonly string[];
  /** 그 버전의 도구 바인딩. 도구 정의 순서다 */
  bindings: readonly ProcedureBookBinding[];
  /** 노드가 고른 지식 저장소에서 찾는 계약이 있는가 */
  usesKnowledgeBase: boolean;
}

/** 연결로 고른 통합에서 경고가 보는 값 */
export interface SopConnectionFacts {
  /** 자격 증명 `scopes` 목록. 목록이 없으면 `null` 이고 권한 범위를 판정하지 않는다 */
  grantedScopes: ReadonlySet<string> | null;
}

/** 이름표에 고른 워크플로우에서 경고가 보는 값 */
export interface SopCallableWorkflowFacts {
  /** 사용자 입력을 기다리는 노드가 있는가 */
  waitsForInput: boolean;
  /** 수동 트리거의 파라미터 정의 */
  parameters: readonly TriggerParameterDefinition[];
}

/** 같은 워크플로우에서 고객 식별 모드가 `off` 가 아닌 웹채팅 트리거 */
export interface SopIdentityTriggerFacts {
  /** `memberSource.integrationId`. 출처를 정하지 않았으면 `null` */
  memberSourceIntegrationId: string | null;
}

export interface SopAgentGraphWarningDeps {
  /** 절차집 ID → 최신 승인 버전. 지워졌거나 승인 버전이 없는 절차집은 Map 에 없다. 워크스페이스 경계는 로더가 잡는다 */
  loadApprovedBooks: (
    bookIds: readonly string[],
  ) => Promise<ReadonlyMap<string, SopApprovedBookFacts>>;
  /** 통합 ID → 연결 사실. 지워진 통합은 Map 에 없다 */
  loadConnections: (
    integrationIds: readonly string[],
  ) => Promise<ReadonlyMap<string, SopConnectionFacts>>;
  /** 이 워크스페이스에 있는 지식 저장소 ID. 다른 워크스페이스의 저장소와 지워진 저장소는 똑같이 빠진다 */
  loadKnowledgeBases: (
    knowledgeBaseIds: readonly string[],
  ) => Promise<ReadonlySet<string>>;
  /** 워크플로우 ID → 부를 때 보는 값. 다른 워크스페이스의 워크플로우와 지워진 워크플로우는 똑같이 Map 에 없다 */
  loadWorkflows: (
    workflowIds: readonly string[],
  ) => Promise<ReadonlyMap<string, SopCallableWorkflowFacts>>;
  /** 회원 ID 출처를 볼 노드가 있을 때만 부른다 */
  loadIdentityTriggers: () => Promise<readonly SopIdentityTriggerFacts[]>;
  /** Cafe24 operation 의 권한 범위. 모르는 operation 이면 `null`. 기본은 실행 층의 `describe` 다 */
  cafe24RequiredScope?: (operation: string) => string | null;
}

const MEMBER_SOURCE_MISMATCH_MESSAGE =
  "Set the web chat trigger's member ID source to this node's Cafe24 connection. If the source isn't this store, tools that need identity verification can't be used.";

const KNOWLEDGE_BASE_MISSING_MESSAGE =
  'Choose a knowledge base for this node to search. If none is chosen or the chosen one was deleted, the agent replies without search results.';

const describer = new IntegrationOps();

function defaultCafe24RequiredScope(operation: string): string | null {
  return describer.describe('cafe24', operation)?.requiredScope ?? null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function connectionOf(
  config: Record<string, unknown>,
  service: string,
): string | null {
  const connections = config.connections;
  if (!isPlainRecord(connections)) return null;
  return nonEmptyString(connections[service]);
}

/** 이름표에 고른 워크플로우 ID. UUID 모양이 아니면 고르지 않은 것으로 본다 */
function workflowOf(
  config: Record<string, unknown>,
  label: string,
): string | null {
  const workflows = config.workflows;
  if (!isPlainRecord(workflows) || !Object.hasOwn(workflows, label)) {
    return null;
  }
  const id = nonEmptyString(workflows[label]);
  return id && isUuidShaped(id) ? id : null;
}

/** 소유자 확인이나 `$principal.userId` 를 쓰는 Cafe24 바인딩이 있는가 */
function needsCafe24MemberSource(
  bindings: readonly ProcedureBookBinding[],
): boolean {
  return bindings.some(
    (binding) =>
      binding.service === 'cafe24' &&
      (binding.owner !== undefined || bindingUsesPrincipal(binding)),
  );
}

/** 권한 범위가 목록에 없는 Cafe24 operation. 처음 나온 순서로 한 번씩 */
function missingCafe24Operations(
  bindings: readonly ProcedureBookBinding[],
  granted: ReadonlySet<string>,
  requiredScopeOf: (operation: string) => string | null,
): string[] {
  const missing = new Set<string>();
  for (const binding of bindings) {
    if (binding.service !== 'cafe24') continue;
    const status = scopeStatusIn(granted, requiredScopeOf(binding.operation));
    if (status === 'missing') missing.add(binding.operation);
  }
  return [...missing];
}

function warning(
  ruleId: string,
  nodeId: string,
  message: string,
  params?: Record<string, string>,
): GraphWarningRuleResult {
  return {
    ruleId,
    severity: 'warning',
    nodeId,
    message,
    ...(params ? { params } : {}),
  };
}

interface SopAgentTarget {
  node: SopAgentGraphNode;
  config: Record<string, unknown>;
  bookId: string;
}

/** 절차집을 고른 SOP 에이전트 노드만 모은다 */
function collectTargets(nodes: readonly SopAgentGraphNode[]): SopAgentTarget[] {
  return nodes.flatMap((node) => {
    if (node.type !== SOP_AGENT_NODE_TYPE) return [];
    const config = node.config ?? {};
    const bookId = nonEmptyString(config.procedureBookId);
    return bookId ? [{ node, config, bookId }] : [];
  });
}

/** 승인된 절차집이 쓰는 서비스마다 노드가 고른 통합 ID 를 모은다 */
function collectIntegrationIds(
  targets: readonly SopAgentTarget[],
  books: ReadonlyMap<string, SopApprovedBookFacts>,
): Set<string> {
  const integrationIds = new Set<string>();
  for (const { config, bookId } of targets) {
    for (const service of books.get(bookId)?.services ?? []) {
      const id = connectionOf(config, service);
      if (id) integrationIds.add(id);
    }
  }
  return integrationIds;
}

/** 지식 저장소에서 찾는 절차집을 고른 노드의 저장소 ID 를 모은다. 이런 계약이 없는 노드의 값은 보지 않는다 */
function collectKnowledgeBaseIds(
  targets: readonly SopAgentTarget[],
  books: ReadonlyMap<string, SopApprovedBookFacts>,
): Set<string> {
  const ids = new Set<string>();
  for (const { config, bookId } of targets) {
    if (!books.get(bookId)?.usesKnowledgeBase) continue;
    const id = nonEmptyString(config.knowledgeBaseId);
    if (id) ids.add(id);
  }
  return ids;
}

/** 승인된 절차집에 나오는 이름표마다 노드가 고른 워크플로우 ID 를 모은다 */
function collectWorkflowIds(
  targets: readonly SopAgentTarget[],
  books: ReadonlyMap<string, SopApprovedBookFacts>,
): Set<string> {
  const ids = new Set<string>();
  for (const { config, bookId } of targets) {
    for (const label of procedureBookWorkflowLabels(
      books.get(bookId)?.bindings ?? [],
    )) {
      const id = workflowOf(config, label);
      if (id) ids.add(id);
    }
  }
  return ids;
}

function bookNotApprovedWarning(
  nodeId: string,
  bookId: string,
): GraphWarningRuleResult {
  return warning(
    SOP_AGENT_BOOK_NOT_APPROVED_RULE_ID,
    nodeId,
    'The selected procedure book was deleted or has no approved version. Approve the procedure book or choose another one.',
    { procedureBookId: bookId },
  );
}

/** 절차집이 쓰는 서비스마다 연결 누락과 Cafe24 권한 범위 부족을 판정한다 */
function connectionWarnings(
  { node, config }: SopAgentTarget,
  book: SopApprovedBookFacts,
  connections: ReadonlyMap<string, SopConnectionFacts>,
  requiredScopeOf: (operation: string) => string | null,
): GraphWarningRuleResult[] {
  const results: GraphWarningRuleResult[] = [];
  for (const service of book.services) {
    const id = connectionOf(config, service);
    const connection = id ? connections.get(id) : undefined;
    if (!connection) {
      results.push(
        warning(
          SOP_AGENT_CONNECTION_MISSING_RULE_ID,
          node.id,
          `The procedure book uses ${service}, but no ${service} connection is selected or the selected integration was deleted. Choose a ${service} integration in the connections section.`,
          { service },
        ),
      );
      continue;
    }
    if (service !== 'cafe24' || connection.grantedScopes === null) continue;
    const operations = missingCafe24Operations(
      book.bindings,
      connection.grantedScopes,
      requiredScopeOf,
    );
    if (operations.length > 0) {
      const joined = operations.join(', ');
      results.push(
        warning(
          SOP_AGENT_CONNECTION_PERMISSION_RULE_ID,
          node.id,
          `The ${service} connection lacks the permission scopes for operations the procedure book uses: ${joined}. These operations aren't called at run time. Add the scopes to the integration and reconnect it.`,
          { service, operations: joined },
        ),
      );
    }
  }
  return results;
}

/** 이 이름표를 쓰는 바인딩 전체에서 어긋난 파라미터 이름. 처음 나온 순서로 한 번씩 */
function mismatchedNames(
  bindings: readonly ProcedureBookBinding[],
  label: string,
  parameters: readonly TriggerParameterDefinition[],
): string[] {
  const unknown = new Set<string>();
  const missing = new Set<string>();
  for (const binding of bindings) {
    if (binding.service !== 'workflow' || binding.operation !== label) continue;
    const found = mismatchedParameterNames(
      parameters,
      Object.keys(binding.params ?? {}),
    );
    found.unknown.forEach((name) => unknown.add(name));
    found.missing.forEach((name) => missing.add(name));
  }
  return [...unknown, ...missing];
}

/** 절차집에 나오는 이름표마다 고른 워크플로우가 있는지, 부를 수 있는지, 파라미터가 맞는지 판정한다 */
function workflowWarnings(
  { node, config }: SopAgentTarget,
  book: SopApprovedBookFacts,
  workflows: ReadonlyMap<string, SopCallableWorkflowFacts>,
): GraphWarningRuleResult[] {
  const results: GraphWarningRuleResult[] = [];
  for (const label of procedureBookWorkflowLabels(book.bindings)) {
    const id = workflowOf(config, label);
    const workflow = id ? workflows.get(id) : undefined;
    if (!workflow) {
      results.push(
        warning(
          SOP_AGENT_WORKFLOW_MISSING_RULE_ID,
          node.id,
          `Choose a workflow for "${label}". If none is chosen or the chosen one was deleted, this node cannot start a conversation.`,
          { workflow: label },
        ),
      );
      continue;
    }
    if (workflow.waitsForInput) {
      results.push(
        warning(
          SOP_AGENT_WORKFLOW_WAITS_INPUT_RULE_ID,
          node.id,
          `The workflow chosen for "${label}" waits for user input, so the agent cannot call it. Remove the nodes that wait for input.`,
          { workflow: label },
        ),
      );
    }
    const names = mismatchedNames(book.bindings, label, workflow.parameters);
    if (names.length > 0) {
      const params = names.join(', ');
      results.push(
        warning(
          SOP_AGENT_WORKFLOW_PARAMS_RULE_ID,
          node.id,
          `The parameters of the workflow chosen for "${label}" do not match the procedure book: ${params}.`,
          { workflow: label, params },
        ),
      );
    }
  }
  return results;
}

/** 웹채팅 트리거의 회원 ID 출처가 노드의 Cafe24 연결과 다른가 */
function isMemberSourceMismatched(
  identityTriggers: readonly SopIdentityTriggerFacts[],
  cafe24IntegrationId: string | null,
): boolean {
  return identityTriggers.some(
    (trigger) =>
      trigger.memberSourceIntegrationId === null ||
      trigger.memberSourceIntegrationId !== cafe24IntegrationId,
  );
}

/**
 * 그래프의 SOP 에이전트 노드마다 그래프 경고를 판정한다. 절차집 · 통합 · 지식 저장소 · 워크플로우는 노드 전체에서 모아 한 번씩 조회하고
 * 트리거는 회원 ID 출처를 볼 노드가 있을 때만 조회한다. 절차집을 고르지 않은 노드는 노드 경고 `sop_agent:no-procedure-book` 이
 * 맡으므로 여기서 보지 않는다. 로더가 던진 오류는 그대로 올린다(호출자가 경고 없이 넘어간다).
 */
export async function evaluateSopAgentGraphWarnings(
  nodes: readonly SopAgentGraphNode[],
  deps: SopAgentGraphWarningDeps,
): Promise<GraphWarningRuleResult[]> {
  const targets = collectTargets(nodes);
  if (targets.length === 0) return [];

  const books = await deps.loadApprovedBooks([
    ...new Set(targets.map((t) => t.bookId)),
  ]);
  const integrationIds = collectIntegrationIds(targets, books);
  const connections =
    integrationIds.size > 0
      ? await deps.loadConnections([...integrationIds])
      : new Map<string, SopConnectionFacts>();
  const knowledgeBaseIds = collectKnowledgeBaseIds(targets, books);
  const knowledgeBases =
    knowledgeBaseIds.size > 0
      ? await deps.loadKnowledgeBases([...knowledgeBaseIds])
      : new Set<string>();
  const workflowIds = collectWorkflowIds(targets, books);
  const workflows =
    workflowIds.size > 0
      ? await deps.loadWorkflows([...workflowIds])
      : new Map<string, SopCallableWorkflowFacts>();
  const requiredScopeOf =
    deps.cafe24RequiredScope ?? defaultCafe24RequiredScope;
  let identityTriggers: readonly SopIdentityTriggerFacts[] | undefined;

  const results: GraphWarningRuleResult[] = [];
  for (const target of targets) {
    const book = books.get(target.bookId);
    if (!book) {
      results.push(bookNotApprovedWarning(target.node.id, target.bookId));
      continue;
    }
    results.push(
      ...connectionWarnings(target, book, connections, requiredScopeOf),
      ...workflowWarnings(target, book, workflows),
    );
    if (book.usesKnowledgeBase) {
      const id = nonEmptyString(target.config.knowledgeBaseId);
      if (!id || !knowledgeBases.has(id)) {
        results.push(
          warning(
            SOP_AGENT_KNOWLEDGE_BASE_MISSING_RULE_ID,
            target.node.id,
            KNOWLEDGE_BASE_MISSING_MESSAGE,
          ),
        );
      }
    }
    if (!needsCafe24MemberSource(book.bindings)) continue;
    identityTriggers ??= await deps.loadIdentityTriggers();
    if (
      isMemberSourceMismatched(
        identityTriggers,
        connectionOf(target.config, 'cafe24'),
      )
    ) {
      results.push(
        warning(
          SOP_AGENT_MEMBER_SOURCE_MISMATCH_RULE_ID,
          target.node.id,
          MEMBER_SOURCE_MISMATCH_MESSAGE,
        ),
      );
    }
  }
  return results;
}
