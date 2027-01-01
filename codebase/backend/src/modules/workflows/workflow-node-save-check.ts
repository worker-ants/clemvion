import { throwInvalidReferences } from '../../common/utils/reference-in-scope';
import {
  collectWorkflowConfigSaveIssues,
  workflowNodeMetadata,
} from '../../nodes/flow/workflow/workflow.schema';

/*
 * 워크플로우 호출 노드의 저장 검증(CLE-NODE-SUBWF REQ-SUBWF-033 「고객 식별」).
 *
 * `paramName` 이 `identity` 인 입력 매핑을 거부한다. 저장 검증 진입점 `assert-nodes-savable.ts` 가
 * 부른다. 버전 복원과 복제는 부르지 않는다. 이미 저장된 매핑은 옮기지 않고 다음 저장에서 거부하며, 그때까지 엔진이 실행 때 그 항목을 뺀다(REQ-SUBWF-005).
 *
 * 거절 응답은 400 `VALIDATION_ERROR` + `details[].code='INVALID_FIELD'` 다. SOP 에이전트 노드의 저장 검증 · 통합 참조 검사와 같은 모양이다.
 */

/**
 * 검사할 노드 하나. 노드 유형마다 다른 저장 검증이 함께 쓰는 기본 모양이다. `type` 은 저장될 노드의 유형이다(캔버스 저장은
 * 저장된 노드의 유형을 바꾸지 않는다).
 */
export interface NodeSaveCheckInput {
  type: string;
  config: unknown;
  /** 응답 `field` 앞에 붙인다. 캔버스 저장 · 가져오기는 `nodes[i].`, 노드 생성 · 수정은 빈 문자열이다. */
  fieldPrefix: string;
}

/** 워크플로우 호출 노드의 문제를 모아 한 번에 거절한다. 다른 유형의 노드는 보지 않는다. */
export function assertWorkflowNodeConfigsSavable(
  nodes: readonly NodeSaveCheckInput[],
): void {
  const issues = nodes
    .filter((node) => node.type === workflowNodeMetadata.type)
    .flatMap((node) =>
      collectWorkflowConfigSaveIssues(node.config).map((issue) => ({
        field: `${node.fieldPrefix}${issue.field}`,
        message: issue.message,
      })),
    );
  if (issues.length > 0) throwInvalidReferences(issues);
}
