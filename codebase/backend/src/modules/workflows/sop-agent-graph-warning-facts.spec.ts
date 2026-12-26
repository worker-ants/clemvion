import { createSopAgentGraphWarningDeps } from './sop-agent-graph-warning-facts';

const WORKSPACE = 'ws-uuid-1';
const WORKFLOW = 'wf-uuid-1';

describe('createSopAgentGraphWarningDeps', () => {
  it('읽기 포트마다 판정할 워크스페이스로 한정해 부르고 결과를 그대로 돌려준다', async () => {
    const books = new Map([
      ['b-1', { services: ['cafe24'], bindings: [], usesKnowledgeBase: true }],
    ]);
    const connections = new Map([['i-1', { grantedScopes: null }]]);
    const triggers = [{ memberSourceIntegrationId: 'i-1' }];
    const knowledgeBases = new Set(['kb-1']);
    const findLatest = jest.fn().mockResolvedValue(books);
    const findByIds = jest.fn().mockResolvedValue(connections);
    const findByWorkflow = jest.fn().mockResolvedValue(triggers);
    const findExistingIds = jest.fn().mockResolvedValue(knowledgeBases);

    const deps = createSopAgentGraphWarningDeps(
      {
        approvedBooks: { findLatest },
        grantedScopes: { findByIds },
        identityTriggers: { findByWorkflow },
        knowledgeBases: { findExistingIds },
      },
      { workspaceId: WORKSPACE, workflowId: WORKFLOW },
    );

    await expect(deps.loadApprovedBooks(['b-1'])).resolves.toBe(books);
    await expect(deps.loadConnections(['i-1'])).resolves.toBe(connections);
    await expect(deps.loadIdentityTriggers()).resolves.toBe(triggers);
    await expect(deps.loadKnowledgeBases(['kb-1'])).resolves.toBe(
      knowledgeBases,
    );
    expect(findLatest.mock.calls).toEqual([[['b-1'], WORKSPACE]]);
    expect(findByIds.mock.calls).toEqual([[['i-1'], WORKSPACE]]);
    expect(findByWorkflow.mock.calls).toEqual([[WORKFLOW, WORKSPACE]]);
    expect(findExistingIds.mock.calls).toEqual([[['kb-1'], WORKSPACE]]);
  });
});
