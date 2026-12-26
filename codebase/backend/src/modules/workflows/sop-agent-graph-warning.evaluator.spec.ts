import type { IntegrationGrantedScopesQuery } from '../integrations/integration-granted-scopes.query';
import type { KnowledgeBaseExistenceQuery } from '../knowledge-base/knowledge-base-existence.query';
import type { ProcedureBookApprovedFactsQuery } from '../sop/procedure-books/procedure-book-approved-facts.query';
import type { WebChatIdentityTriggersQuery } from '../triggers/webchat-identity-triggers.query';
import type { Node } from '../nodes/entities/node.entity';
import type { BackendGraphWarningContext } from './backend-graph-warning-evaluator';
import type { CallableWorkflowQuery } from './callable-workflow.query';
import { SopAgentGraphWarningEvaluator } from './sop-agent-graph-warning.evaluator';

const WORKSPACE = 'ws-uuid-1';
const WORKFLOW = 'wf-uuid-1';
const BOOK = '7b000000-0000-4000-8000-0000000000b2';
const INTEGRATION = '7b000000-0000-4000-8000-0000000000c3';
const KNOWLEDGE_BASE = '7b000000-0000-4000-8000-0000000000d4';
const CALLED_WORKFLOW = '7b000000-0000-4000-8000-0000000000e5';

// 포트마다 다른 mock 을 넣어 평가기가 다섯 포트를 서로 바꿔 부르면 이 스펙이 잡는다.
describe('SopAgentGraphWarningEvaluator', () => {
  const approvedBooks = { findLatest: jest.fn() };
  const grantedScopes = { findByIds: jest.fn() };
  const identityTriggers = { findByWorkflow: jest.fn() };
  const knowledgeBases = { findExistingIds: jest.fn() };
  const workflows = {
    findExistingIds: jest.fn(),
    waitsForUserInput: jest.fn(),
    loadParameters: jest.fn(),
  };
  let evaluator: SopAgentGraphWarningEvaluator;

  const sopNode = {
    id: 'sop-1',
    type: 'sop_agent',
    config: {
      procedureBookId: BOOK,
      connections: { cafe24: INTEGRATION },
      knowledgeBaseId: KNOWLEDGE_BASE,
      workflows: { '교환 접수': CALLED_WORKFLOW },
    },
  } as unknown as Node;
  const context = (
    overrides: Partial<BackendGraphWarningContext> = {},
  ): BackendGraphWarningContext => ({
    workflowId: WORKFLOW,
    workspaceId: WORKSPACE,
    workflow: { createdBy: 'user-uuid-1' },
    nodes: [sopNode],
    ...overrides,
  });

  beforeEach(() => {
    approvedBooks.findLatest.mockReset().mockResolvedValue(
      new Map([
        [
          BOOK,
          {
            services: ['cafe24'],
            // 소유자 확인이 있어 트리거 포트까지 부른다.
            bindings: [
              { service: 'cafe24', operation: 'list_orders', owner: {} },
              { service: 'workflow', operation: '교환 접수', params: {} },
            ],
            usesKnowledgeBase: true,
          },
        ],
      ]),
    );
    grantedScopes.findByIds
      .mockReset()
      .mockResolvedValue(new Map([[INTEGRATION, { grantedScopes: null }]]));
    identityTriggers.findByWorkflow
      .mockReset()
      .mockResolvedValue([{ memberSourceIntegrationId: INTEGRATION }]);
    knowledgeBases.findExistingIds
      .mockReset()
      .mockResolvedValue(new Set([KNOWLEDGE_BASE]));
    workflows.findExistingIds
      .mockReset()
      .mockResolvedValue(new Set([CALLED_WORKFLOW]));
    workflows.waitsForUserInput.mockReset().mockResolvedValue(false);
    workflows.loadParameters.mockReset().mockResolvedValue([]);
    evaluator = new SopAgentGraphWarningEvaluator(
      approvedBooks as unknown as ProcedureBookApprovedFactsQuery,
      grantedScopes as unknown as IntegrationGrantedScopesQuery,
      identityTriggers as unknown as WebChatIdentityTriggersQuery,
      knowledgeBases as unknown as KnowledgeBaseExistenceQuery,
      workflows as unknown as CallableWorkflowQuery,
    );
  });

  it('로그 이름과 저장 응답 포함 여부를 선언한다', () => {
    expect(evaluator.label).toBe('SOP agent');
    expect(evaluator.inSaveResponse).toBe(true);
  });

  it('각 포트를 워크스페이스 · 워크플로우 인자로 한 번씩 부른다', async () => {
    await expect(evaluator.evaluate(context())).resolves.toEqual([]);

    expect(approvedBooks.findLatest.mock.calls).toEqual([[[BOOK], WORKSPACE]]);
    expect(grantedScopes.findByIds.mock.calls).toEqual([
      [[INTEGRATION], WORKSPACE],
    ]);
    expect(identityTriggers.findByWorkflow.mock.calls).toEqual([
      [WORKFLOW, WORKSPACE],
    ]);
    expect(knowledgeBases.findExistingIds.mock.calls).toEqual([
      [[KNOWLEDGE_BASE], WORKSPACE],
    ]);
    expect(workflows.findExistingIds.mock.calls).toEqual([
      [[CALLED_WORKFLOW], WORKSPACE],
    ]);
    expect(workflows.waitsForUserInput.mock.calls).toEqual([
      [CALLED_WORKFLOW, WORKSPACE],
    ]);
    expect(workflows.loadParameters.mock.calls).toEqual([
      [CALLED_WORKFLOW, WORKSPACE],
    ]);
  });

  it('워크플로우가 이 워크스페이스에 없으면 어떤 포트도 부르지 않고 빈 배열을 돌려준다', async () => {
    await expect(
      evaluator.evaluate(context({ workflow: null })),
    ).resolves.toEqual([]);

    expect(approvedBooks.findLatest).not.toHaveBeenCalled();
    expect(grantedScopes.findByIds).not.toHaveBeenCalled();
    expect(identityTriggers.findByWorkflow).not.toHaveBeenCalled();
    expect(knowledgeBases.findExistingIds).not.toHaveBeenCalled();
    expect(workflows.findExistingIds).not.toHaveBeenCalled();
  });

  it('포트가 던진 오류는 그대로 올린다', async () => {
    approvedBooks.findLatest.mockRejectedValue(new Error('db down'));

    await expect(evaluator.evaluate(context())).rejects.toThrow('db down');
  });
});
