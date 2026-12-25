/** 다시 분류에 쓸 노드의 모델 설정. 근거: NERV `CLE-SOP-INBOX` 「분류에 쓰는 값」의 모델. */
import { isUuidShaped } from '../../../common/utils/uuid';
import { readSettings } from '../../../nodes/ai/sop-agent/sop-agent-state';
import { EXPRESSION_PATTERN } from '../../../nodes/core/condition-evaluator.util';
import type { SopLlmModelChoice } from '../llm/sop-llm.adapter';
import { SOP_AGENT_NODE_TYPE } from '../procedure-books/procedure-book-usage.query';
import type { SopInboxDb } from './sop-inbox-item.query';

const NODE_CONFIG_SQL = `
SELECT n.id, n.config
FROM node n
JOIN workflow w ON w.id = n.workflow_id
WHERE n.id = ANY($1::uuid[])
  AND w.workspace_id = $2
  AND n.type = $3`;

/** 워크스페이스 기본 채팅 모델 */
export const SOP_INBOX_DEFAULT_MODEL: SopLlmModelChoice = {
  llmConfigId: null,
  model: null,
};

/** 노드 ID 에서 지금 저장된 판단용 모델 설정으로 가는 표. 지워진 노드는 표에 없다. */
export async function readInboxNodeModels(
  db: SopInboxDb,
  workspaceId: string,
  nodeIds: readonly string[],
): Promise<Map<string, SopLlmModelChoice>> {
  if (nodeIds.length === 0) return new Map();
  const rows = await db.query<
    { id: string; config: Record<string, unknown> | null }[]
  >(NODE_CONFIG_SQL, [[...nodeIds], workspaceId, SOP_AGENT_NODE_TYPE]);
  return new Map(rows.map((row) => [row.id, toChoice(row.config ?? {})]));
}

/** 표현식은 실행 밖에서 값을 알 수 없다. 설정을 모르면 노드의 모델 이름도 그 설정의 것이라 함께 버린다. */
function toChoice(config: Record<string, unknown>): SopLlmModelChoice {
  const { llmConfigId, model } = readSettings(config);
  if (llmConfigId !== null && !isUuidShaped(llmConfigId)) {
    return SOP_INBOX_DEFAULT_MODEL;
  }
  return {
    llmConfigId,
    model: model !== null && EXPRESSION_PATTERN.test(model) ? null : model,
  };
}
