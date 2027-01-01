import type { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  type NodeRefInput,
  assertNodeIntegrationRefsUsable,
} from '../integrations/node-integration-ref-check';
import {
  assertSopAgentConfigShapes,
  assertSopAgentConfigsSavable,
} from '../integrations/sop-agent-config-check';
import { assertWorkflowNodeConfigsSavable } from './workflow-node-save-check';

/*
 * 노드 설정의 저장 검증 진입점. 노드 생성 · 수정 · 캔버스 저장은 `assertNodesSavable` 을, 가져오기는
 * `assertImportedNodesSavable` 을 부른다. 부르는 서비스는 어떤 노드 유형에 검증이 있는지 모른다. 유형별 검증을 더할 때는
 * `NODE_TYPE_SAVE_CHECKS` 에 올린다.
 *
 * 검사는 순서대로 하고 처음 걸린 검사의 거절 응답만 나간다. 버전 복원과 복제는 이 진입점을 부르지 않는다. 참조를 비울 뿐 거절하지
 * 않는다(CLE-PLAT-DATA-INTREF).
 */

/** 검사할 노드 하나. `type` 은 저장될 노드의 유형이다(캔버스 저장은 저장된 노드의 유형을 바꾸지 않는다). */
export interface ImportedNodeSaveCheckInput {
  type: string;
  config: unknown;
  /** 응답 `field` 앞에 붙인다. 캔버스 저장 · 가져오기는 `nodes[i].`, 노드 생성 · 수정은 빈 문자열이다. */
  fieldPrefix: string;
}

export type NodeSaveCheckInput = NodeRefInput & ImportedNodeSaveCheckInput;

/** 노드 유형 하나의 검증. 다른 유형의 노드는 검증기가 걸러 낸다. */
interface NodeTypeSaveCheck {
  onSave(
    manager: EntityManager,
    args: { workspaceId: string; nodes: readonly NodeSaveCheckInput[] },
  ): Promise<void> | void;
  /** 가져온 노드는 연결을 비우므로 DB 를 조회하지 않고 설정의 모양만 본다. */
  onImport(nodes: readonly ImportedNodeSaveCheckInput[]): void;
}

const NODE_TYPE_SAVE_CHECKS: readonly NodeTypeSaveCheck[] = [
  // SOP 에이전트(CLE-NODE-SOP-CONFIG 「저장 검증」)
  {
    onSave: assertSopAgentConfigsSavable,
    onImport: assertSopAgentConfigShapes,
  },
  // 워크플로우 호출의 `identity` 입력 매핑(REQ-SUBWF-033). 이미 저장된 매핑도 다음 저장에서 거부한다.
  {
    onSave: (_manager, { nodes }) => assertWorkflowNodeConfigsSavable(nodes),
    onImport: assertWorkflowNodeConfigsSavable,
  },
];

/**
 * 노드 생성 · 수정 · 캔버스 저장의 검증. 통합 참조를 먼저 본다. 유형별 검증은 통합의 서비스 유형과 기준 URL 을 응답에 드러내므로
 * 저장자가 쓸 수 있는 통합만 넘겨받아야 한다.
 */
export async function assertNodesSavable(
  manager: EntityManager,
  logger: Pick<Logger, 'warn'>,
  args: {
    workspaceId: string;
    workflowAuthorId: string | null;
    saverId: string;
    nodes: readonly NodeSaveCheckInput[];
  },
): Promise<void> {
  await assertNodeIntegrationRefsUsable(manager, logger, args);
  const { workspaceId, nodes } = args;
  for (const check of NODE_TYPE_SAVE_CHECKS) {
    await check.onSave(manager, { workspaceId, nodes });
  }
}

/** 가져오기의 검증. 통합 참조는 거절하지 않고 가져오기가 비운다(REQ-WFLIST-054). */
export function assertImportedNodesSavable(
  nodes: readonly ImportedNodeSaveCheckInput[],
): void {
  for (const check of NODE_TYPE_SAVE_CHECKS) check.onImport(nodes);
}
