import type { SopAgentGraphWarningDeps } from '../../nodes/ai/sop-agent/sop-agent-graph-warnings';
import type { IntegrationGrantedScopesQuery } from '../integrations/integration-granted-scopes.query';
import type { KnowledgeBaseExistenceQuery } from '../knowledge-base/knowledge-base-existence.query';
import type { ProcedureBookApprovedFactsQuery } from '../sop/procedure-books/procedure-book-approved-facts.query';
import type { WebChatIdentityTriggersQuery } from '../triggers/webchat-identity-triggers.query';

/** 도메인 모듈이 내놓는 읽기 포트. 절차집 · 통합 · 트리거 · 지식 저장소 모듈이 자기 엔티티를 직접 읽는다. */
export interface SopAgentGraphWarningPorts {
  approvedBooks: Pick<ProcedureBookApprovedFactsQuery, 'findLatest'>;
  grantedScopes: Pick<IntegrationGrantedScopesQuery, 'findByIds'>;
  identityTriggers: Pick<WebChatIdentityTriggersQuery, 'findByWorkflow'>;
  knowledgeBases: Pick<KnowledgeBaseExistenceQuery, 'findExistingIds'>;
}

/**
 * SOP 에이전트 노드 그래프 경고가 보는 사실을 도메인 모듈의 읽기 포트에서 받는다. 이 모듈은 남의 엔티티를 조회하지 않고
 * 판정할 워크스페이스와 워크플로우만 포트에 넘긴다. 워크스페이스 한정은 포트의 필수 인자라서 빠뜨릴 수 없다.
 */
export function createSopAgentGraphWarningDeps(
  ports: SopAgentGraphWarningPorts,
  scope: { workspaceId: string; workflowId: string },
): SopAgentGraphWarningDeps {
  return {
    loadApprovedBooks: (bookIds) =>
      ports.approvedBooks.findLatest(bookIds, scope.workspaceId),
    loadConnections: (integrationIds) =>
      ports.grantedScopes.findByIds(integrationIds, scope.workspaceId),
    loadKnowledgeBases: (knowledgeBaseIds) =>
      ports.knowledgeBases.findExistingIds(knowledgeBaseIds, scope.workspaceId),
    loadIdentityTriggers: () =>
      ports.identityTriggers.findByWorkflow(
        scope.workflowId,
        scope.workspaceId,
      ),
  };
}
