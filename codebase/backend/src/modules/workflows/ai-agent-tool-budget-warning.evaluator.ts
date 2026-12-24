import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, In, type Repository } from 'typeorm';
import { evaluateAiAgentToolPayloadWarnings } from '../../nodes/ai/ai-agent/tool-payload-save-warning';
import { toolBudgetStrictSave } from '../../nodes/ai/ai-agent/tool-payload-budget';
import type { GraphWarningRuleResult } from '../../nodes/core/graph-warning-rule';
import { Integration } from '../integrations/entities/integration.entity';
import { filterExecutionUsableIntegrations } from '../integrations/personal-integration-use-facts';
import { isUnreadableCredentials } from '../integrations/services/credentials-transformer';
import type {
  BackendGraphWarningContext,
  BackendGraphWarningEvaluator,
} from './backend-graph-warning-evaluator';

/**
 * AI 에이전트 노드의 도구 payload 예산 경고(`ai_agent:tool-payload-budget`). 각 노드의 `presentationTools` · `mcpServers` 로
 * 도구 정의 payload 를 다시 만들어 예산 초과를 판정한다. 그래프 경고 조회와 저장 · 복원 응답에 모두 싣는다.
 *
 * 근거: [AI 에이전트 노드 — 도구와 조건](CLE-NODE-AGENT-TOOLS) 「도구 정의 크기 예산」, [그래프 경고 규칙](CLE-WF-WARN).
 */
@Injectable()
export class AiAgentToolBudgetWarningEvaluator implements BackendGraphWarningEvaluator {
  private readonly logger = new Logger(AiAgentToolBudgetWarningEvaluator.name);
  readonly label = 'AI agent tool budget';
  readonly inSaveResponse = true;

  constructor(
    @InjectRepository(Integration)
    private readonly integrationRepository: Repository<Integration>,
  ) {}

  evaluate(
    context: BackendGraphWarningContext,
  ): Promise<GraphWarningRuleResult[]> {
    return this.evaluateWith(this.integrationRepository, context);
  }

  /**
   * 심각도 `error` 는 `AI_AGENT_TOOL_BUDGET_STRICT_SAVE` 를 켰을 때만 나온다. 꺼져 있으면(기본) 저장을 막을 결과가 있을 수
   * 없으므로 통합을 조회하지 않는다.
   */
  async evaluateInSaveTransaction(
    manager: EntityManager,
    context: BackendGraphWarningContext,
  ): Promise<GraphWarningRuleResult[]> {
    if (!toolBudgetStrictSave()) return [];
    return this.evaluateWith(manager.getRepository(Integration), context);
  }

  /** 통합 조회가 실패하면 계산 함수는 통합 없이 판정한다. 경고가 빠진 까닭을 알 수 있게 여기서 로그를 남긴다. */
  private evaluateWith(
    repo: Repository<Integration>,
    context: BackendGraphWarningContext,
  ): Promise<GraphWarningRuleResult[]> {
    return evaluateAiAgentToolPayloadWarnings(context.nodes, {
      loadIntegrations: async (ids) => {
        try {
          return await this.loadIntegrations(repo, ids, context);
        } catch (err) {
          this.logger.warn(
            `Integration lookup failed for tool budget warnings of workflow ${context.workflowId}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
          throw err;
        }
      },
    });
  }

  /**
   * 예산 계산에 쓸 통합을 `In(ids)` 한 번으로 읽어 id 별 Map 으로 돌려준다. 실행 시점의 `getForExecution` 처럼 자격 증명이
   * 복호화된 행이다. 없는 통합과 자격 증명을 읽을 수 없는 통합은 Map 에서 뺀다. 저장과 조회를 깨지 않고 그 서버만 건너뛴다.
   *
   * 개인 통합은 실행 시점과 같은 판정(CLE-INT-MANAGE 「개인 통합 사용 판정」)을 통과한 것만 넣는다. 실행이 건너뛸 MCP 서버를
   * 예산에 넣지 않기 위해서다. 참조는 리터럴만 모으므로 표현식 조건은 늘 통과한다. 경고 계산이라 거절 로그는 남기지 않는다.
   */
  private async loadIntegrations(
    repo: Repository<Integration>,
    ids: readonly string[],
    { workspaceId, workflow }: BackendGraphWarningContext,
  ): Promise<Map<string, Integration>> {
    const map = new Map<string, Integration>();
    if (ids.length === 0) return map;
    const rows = (
      await repo.find({
        where: { id: In([...ids]), workspaceId },
      })
    ).filter((row) => !isUnreadableCredentials(row.credentials));
    for (const row of await filterExecutionUsableIntegrations(
      repo,
      { workspaceId, workflowAuthorId: workflow?.createdBy ?? null },
      rows,
    )) {
      map.set(row.id, row);
    }
    return map;
  }
}
