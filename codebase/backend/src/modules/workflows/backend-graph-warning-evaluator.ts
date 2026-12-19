import type { EntityManager } from 'typeorm';
import type { GraphWarningRuleResult } from '../../nodes/core/graph-warning-rule';
import type { Node } from '../nodes/entities/node.entity';
import type { Workflow } from './entities/workflow.entity';

/**
 * 백엔드 전용 그래프 경고 평가기의 인터페이스와 등록부 토큰. 판정에 비동기 조회가 필요해 공유 패키지
 * `@workflow/graph-warning-rules` 로 표현할 수 없는 규칙 묶음이 평가기 하나가 된다.
 *
 * `WorkflowsService` 는 등록부만 주입받고 평가기를 알지 못한다. 규칙 묶음을 더할 때는 평가기 클래스를 만들고
 * `WorkflowsModule` 의 등록부 `inject` 에 한 줄을 더한다.
 *
 * 근거: [그래프 경고 규칙](CLE-WF-WARN) 「평가 시점과 3중 가드」 의 「백엔드 전용 비동기 규칙」.
 */
export interface BackendGraphWarningContext {
  readonly workflowId: string;
  /** 테넌트 경계. 평가기가 하는 조회는 모두 이 워크스페이스로 한정한다 */
  readonly workspaceId: string;
  /** 판정할 워크플로우. 이 워크스페이스에 없으면 `null` 이다 */
  readonly workflow: Pick<Workflow, 'createdBy'> | null;
  readonly nodes: readonly Node[];
}

export interface BackendGraphWarningEvaluator {
  /** 로그에 적는 이름 */
  readonly label: string;

  /**
   * 두 가지를 함께 정한다. 저장 · 복원 응답의 `graphWarnings` 에도 결과를 실을지와 {@link evaluate} 의 실패를 경고 없음으로
   * 다룰지다. 그래프 경고 조회에는 모든 평가기의 결과를 싣는다.
   *
   * `true` 면 {@link evaluate} 의 실패를 경고 없음으로 다루고 로그만 남긴다. 저장은 이미 커밋됐으므로 실패가 응답을 깨면 안
   * 되고 조회도 같은 결과를 준다. `false` 면 조회에서 실패를 그대로 던진다.
   */
  readonly inSaveResponse: boolean;

  /** 트랜잭션 밖에서 판정한다. */
  evaluate(
    context: BackendGraphWarningContext,
  ): Promise<GraphWarningRuleResult[]>;

  /**
   * 저장 트랜잭션 안에서 판정한다. 결과에 심각도 `error` 가 있으면 저장을 거부하고 되돌린다. 저장을 막는 규칙이 있는 평가기만
   * 구현한다. 커넥션을 더 잡지 않도록 조회는 `manager` 로만 한다.
   */
  evaluateInSaveTransaction?(
    manager: EntityManager,
    context: BackendGraphWarningContext,
  ): Promise<GraphWarningRuleResult[]>;
}

/** 등록부 토큰. 값은 평가기 배열이고 배열 순서가 결과에 덧붙이는 순서다. */
export const BACKEND_GRAPH_WARNING_EVALUATORS = Symbol(
  'BACKEND_GRAPH_WARNING_EVALUATORS',
);
