import { Injectable } from '@nestjs/common';
import { evaluateSopAgentGraphWarnings } from '../../nodes/ai/sop-agent/sop-agent-graph-warnings';
import type { GraphWarningRuleResult } from '../../nodes/core/graph-warning-rule';
import { IntegrationGrantedScopesQuery } from '../integrations/integration-granted-scopes.query';
import { KnowledgeBaseExistenceQuery } from '../knowledge-base/knowledge-base-existence.query';
import { ProcedureBookApprovedFactsQuery } from '../sop/procedure-books/procedure-book-approved-facts.query';
import { WebChatIdentityTriggersQuery } from '../triggers/webchat-identity-triggers.query';
import type {
  BackendGraphWarningContext,
  BackendGraphWarningEvaluator,
} from './backend-graph-warning-evaluator';
import { CallableWorkflowQuery } from './callable-workflow.query';
import { createSopAgentGraphWarningDeps } from './sop-agent-graph-warning-facts';

/**
 * SOP 에이전트 노드의 백엔드 전용 그래프 경고(`sop_agent:*`). 심각도는 모두 `warning` 이라 저장을 막지 않는다. 실행할 때 노드와
 * 도구 실행기가 같은 조건을 다시 확인한다.
 *
 * 근거: [SOP 에이전트 노드 — 설정과 포트](CLE-NODE-SOP-CONFIG) 「그래프 경고」, [그래프 경고 규칙](CLE-WF-WARN).
 */
@Injectable()
export class SopAgentGraphWarningEvaluator implements BackendGraphWarningEvaluator {
  readonly label = 'SOP agent';
  readonly inSaveResponse = true;

  constructor(
    private readonly approvedBooks: ProcedureBookApprovedFactsQuery,
    private readonly grantedScopes: IntegrationGrantedScopesQuery,
    private readonly identityTriggers: WebChatIdentityTriggersQuery,
    private readonly knowledgeBases: KnowledgeBaseExistenceQuery,
    private readonly workflows: CallableWorkflowQuery,
  ) {}

  async evaluate({
    workflow,
    workflowId,
    workspaceId,
    nodes,
  }: BackendGraphWarningContext): Promise<GraphWarningRuleResult[]> {
    // 워크플로우가 이 워크스페이스에 없으면 노드도 보지 않는다.
    if (!workflow) return [];
    return evaluateSopAgentGraphWarnings(
      nodes,
      createSopAgentGraphWarningDeps(
        {
          approvedBooks: this.approvedBooks,
          grantedScopes: this.grantedScopes,
          identityTriggers: this.identityTriggers,
          knowledgeBases: this.knowledgeBases,
          workflows: this.workflows,
        },
        { workspaceId, workflowId },
      ),
    );
  }
}
