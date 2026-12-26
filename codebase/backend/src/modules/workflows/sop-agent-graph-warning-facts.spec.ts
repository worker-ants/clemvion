import {
  createSopAgentGraphWarningDeps,
  type SopAgentGraphWarningPorts,
} from './sop-agent-graph-warning-facts';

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
    const workflows = {
      findExistingIds: jest.fn(),
      waitsForUserInput: jest.fn(),
      loadParameters: jest.fn(),
    };

    const deps = createSopAgentGraphWarningDeps(
      {
        approvedBooks: { findLatest },
        grantedScopes: { findByIds },
        identityTriggers: { findByWorkflow },
        knowledgeBases: { findExistingIds },
        workflows,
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

  it('워크플로우는 이 워크스페이스에 있는 것만 입력 대기와 파라미터를 읽는다', async () => {
    const parameters = [{ name: 'orderId', type: 'string', required: true }];
    const workflows = {
      findExistingIds: jest.fn().mockResolvedValue(new Set(['w-2', 'w-1'])),
      waitsForUserInput: jest.fn((id: string) => Promise.resolve(id === 'w-2')),
      loadParameters: jest.fn((id: string) =>
        Promise.resolve(id === 'w-1' ? parameters : []),
      ),
    };
    const deps = createSopAgentGraphWarningDeps(
      { workflows } as unknown as SopAgentGraphWarningPorts,
      { workspaceId: WORKSPACE, workflowId: WORKFLOW },
    );

    await expect(deps.loadWorkflows(['w-1', 'gone', 'w-2'])).resolves.toEqual(
      new Map([
        ['w-1', { waitsForInput: false, parameters }],
        ['w-2', { waitsForInput: true, parameters: [] }],
      ]),
    );
    expect(workflows.findExistingIds.mock.calls).toEqual([
      [['w-1', 'gone', 'w-2'], WORKSPACE],
    ]);
    for (const read of [
      workflows.waitsForUserInput,
      workflows.loadParameters,
    ]) {
      expect([...read.mock.calls].sort()).toEqual([
        ['w-1', WORKSPACE],
        ['w-2', WORKSPACE],
      ]);
    }
  });
});
