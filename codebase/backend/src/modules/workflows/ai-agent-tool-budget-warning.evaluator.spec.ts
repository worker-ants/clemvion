import { Logger } from '@nestjs/common';
import type { EntityManager, Repository } from 'typeorm';
import { Integration } from '../integrations/entities/integration.entity';
import type { Node } from '../nodes/entities/node.entity';
import { AiAgentToolBudgetWarningEvaluator } from './ai-agent-tool-budget-warning.evaluator';
import type { BackendGraphWarningContext } from './backend-graph-warning-evaluator';

const INTEGRATION = '7a000000-0000-4000-8000-000000000001';
const BUDGET_ENV = [
  'AI_AGENT_TOOL_PAYLOAD_SOFT_BYTES',
  'AI_AGENT_TOOL_PAYLOAD_HARD_BYTES',
  'AI_AGENT_TOOL_BUDGET_STRICT_SAVE',
] as const;

const repositoryWith = () => ({
  find: jest.fn().mockResolvedValue([
    {
      id: INTEGRATION,
      workspaceId: 'ws-uuid-1',
      serviceType: 'makeshop',
      name: 'Shop',
      status: 'connected',
      credentials: { access_token: 't' },
    },
  ]),
  query: jest.fn().mockResolvedValue([]),
});

describe('AiAgentToolBudgetWarningEvaluator', () => {
  const savedEnv: Record<string, string | undefined> = {};
  let ownRepository: ReturnType<typeof repositoryWith>;
  let txRepository: ReturnType<typeof repositoryWith>;
  let getRepository: jest.Mock;
  let evaluator: AiAgentToolBudgetWarningEvaluator;

  const context: BackendGraphWarningContext = {
    workflowId: 'wf-uuid-1',
    workspaceId: 'ws-uuid-1',
    workflow: { createdBy: 'user-uuid-1' },
    nodes: [
      {
        id: 'ai-1',
        type: 'ai_agent',
        label: 'Agent',
        config: { mcpServers: [{ integrationId: INTEGRATION }] },
      } as unknown as Node,
    ],
  };

  beforeEach(() => {
    for (const key of BUDGET_ENV) savedEnv[key] = process.env[key];
    ownRepository = repositoryWith();
    txRepository = repositoryWith();
    getRepository = jest.fn().mockReturnValue(txRepository);
    evaluator = new AiAgentToolBudgetWarningEvaluator(
      ownRepository as unknown as Repository<Integration>,
    );
  });

  afterEach(() => {
    for (const key of BUDGET_ENV) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  const evaluateInTransaction = () =>
    evaluator.evaluateInSaveTransaction(
      { getRepository } as unknown as EntityManager,
      context,
    );

  it('저장 · 복원 응답에도 싣는 평가기다', () => {
    expect(evaluator.inSaveResponse).toBe(true);
  });

  it('트랜잭션 안의 판정은 트랜잭션 매니저의 저장소로만 조회한다', async () => {
    process.env.AI_AGENT_TOOL_PAYLOAD_HARD_BYTES = '10';
    process.env.AI_AGENT_TOOL_BUDGET_STRICT_SAVE = 'true';

    await expect(evaluateInTransaction()).resolves.toEqual([
      expect.objectContaining({
        ruleId: 'ai_agent:tool-payload-budget',
        severity: 'error',
        nodeId: 'ai-1',
      }),
    ]);
    expect(getRepository).toHaveBeenCalledWith(Integration);
    expect(txRepository.find).toHaveBeenCalledTimes(1);
    expect(ownRepository.find).not.toHaveBeenCalled();
  });

  it('엄격 저장을 켜지 않으면 트랜잭션 안에서 조회하지 않는다', async () => {
    process.env.AI_AGENT_TOOL_PAYLOAD_HARD_BYTES = '10';
    delete process.env.AI_AGENT_TOOL_BUDGET_STRICT_SAVE;

    await expect(evaluateInTransaction()).resolves.toEqual([]);
    expect(getRepository).not.toHaveBeenCalled();
    expect(ownRepository.find).not.toHaveBeenCalled();
  });

  it('트랜잭션 밖의 판정은 자기 저장소로 조회한다', async () => {
    process.env.AI_AGENT_TOOL_PAYLOAD_SOFT_BYTES = '10';

    await expect(evaluator.evaluate(context)).resolves.toEqual([
      expect.objectContaining({ ruleId: 'ai_agent:tool-payload-budget' }),
    ]);
    expect(ownRepository.find).toHaveBeenCalledTimes(1);
  });

  it('통합 조회가 실패하면 로그를 남기고 표시 도구만으로 판정한다', async () => {
    process.env.AI_AGENT_TOOL_PAYLOAD_SOFT_BYTES = '10';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    ownRepository.find.mockRejectedValue(new Error('db down'));

    try {
      await expect(
        evaluator.evaluate({
          ...context,
          nodes: [
            {
              ...context.nodes[0],
              config: {
                mcpServers: [{ integrationId: INTEGRATION }],
                presentationTools: [{ type: 'table' }],
              },
            } as unknown as Node,
          ],
        }),
      ).resolves.toEqual([
        expect.objectContaining({ ruleId: 'ai_agent:tool-payload-budget' }),
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/workflow wf-uuid-1: db down$/),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('AI 에이전트 노드가 없으면 통합을 조회하지 않는다', async () => {
    process.env.AI_AGENT_TOOL_PAYLOAD_SOFT_BYTES = '10';

    await expect(
      evaluator.evaluate({
        ...context,
        nodes: [{ ...context.nodes[0], type: 'information_extractor' } as Node],
      }),
    ).resolves.toEqual([]);
    expect(ownRepository.find).not.toHaveBeenCalled();
  });
});
