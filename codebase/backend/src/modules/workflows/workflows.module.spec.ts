import { MODULE_METADATA } from '@nestjs/common/constants';
import { AiAgentToolBudgetWarningEvaluator } from './ai-agent-tool-budget-warning.evaluator';
import {
  BACKEND_GRAPH_WARNING_EVALUATORS,
  type BackendGraphWarningEvaluator,
} from './backend-graph-warning-evaluator';
import { SopAgentGraphWarningEvaluator } from './sop-agent-graph-warning.evaluator';
import { WorkflowsModule } from './workflows.module';

interface RegistryProvider {
  provide: unknown;
  inject: unknown[];
  useFactory: (
    ...evaluators: BackendGraphWarningEvaluator[]
  ) => BackendGraphWarningEvaluator[];
}

describe('WorkflowsModule', () => {
  // 그래프 경고 조회는 등록부의 순서대로 결과를 덧붙인다. SOP 에이전트 규칙은 도구 예산 규칙 뒤다(CLE-WF-WARN).
  it('백엔드 전용 그래프 경고 평가기를 도구 예산, SOP 에이전트 순서로 등록한다', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      WorkflowsModule,
    ) as unknown[];
    const registry = providers.find(
      (p) =>
        (p as Partial<RegistryProvider>).provide ===
        BACKEND_GRAPH_WARNING_EVALUATORS,
    ) as RegistryProvider;

    expect(registry.inject).toEqual([
      AiAgentToolBudgetWarningEvaluator,
      SopAgentGraphWarningEvaluator,
    ]);
    expect(providers).toEqual(expect.arrayContaining(registry.inject));

    const [first, second] = [
      { label: 'first' },
      { label: 'second' },
    ] as BackendGraphWarningEvaluator[];
    expect(registry.useFactory(first, second)).toEqual([first, second]);
  });
});
