import { randomUUID } from 'crypto';
import type { Client } from 'pg';

/** 워크플로우에 수동 트리거 노드를 하나 단다. 이 노드가 있어야 DM 의 `start` 가 실행을 만든다. */
export async function addManualTriggerNode(
  db: Client,
  workflowId: string,
): Promise<void> {
  await db.query(
    `INSERT INTO node (id, workflow_id, type, category, label, config, position_x, position_y, created_at, updated_at)
     VALUES ($1, $2, 'manual_trigger', 'trigger', 'trg', $3, 0, 0, NOW(), NOW())`,
    [randomUUID(), workflowId, JSON.stringify({ parameters: [] })],
  );
}

export async function countExecutions(
  db: Client,
  workflowId: string,
): Promise<string> {
  const rows = await db.query<{ n: string }>(
    'SELECT count(*)::text AS n FROM execution WHERE workflow_id = $1',
    [workflowId],
  );
  return rows.rows[0]?.n ?? '';
}

/**
 * 실행기를 직접 부르는 도구 e2e 가 쓸 실행 행과 노드 행을 넣는다. 활동 로그의 `node_execution_id` 가 FK 라서 실제 SOP
 * 노드가 도는 때처럼 행이 있어야 한다.
 */
export async function insertRunningExecution(
  db: Client,
  workflowId: string,
): Promise<{ executionId: string; nodeId: string }> {
  const executionId = randomUUID();
  await db.query(
    `INSERT INTO execution (id, workflow_id, status, started_at) VALUES ($1, $2, 'running', NOW())`,
    [executionId, workflowId],
  );
  const nodeId = randomUUID();
  await db.query(
    `INSERT INTO node (id, workflow_id, type, category, label, config, position_x, position_y, created_at, updated_at)
     VALUES ($1, $2, 'manual_trigger', 'trigger', 'sop', '{}'::jsonb, 0, 0, NOW(), NOW())`,
    [nodeId, workflowId],
  );
  return { executionId, nodeId };
}

/** 노드 실행 행을 하나 넣고 ID 를 돌려준다. 호출마다 따로 넣으면 활동 로그를 호출 단위로 셀 수 있다. */
export async function insertNodeExecution(
  db: Client,
  executionId: string,
  nodeId: string,
): Promise<string> {
  const nodeExecutionId = randomUUID();
  await db.query(
    `INSERT INTO node_execution (id, execution_id, node_id, status, started_at)
     VALUES ($1, $2, $3, 'running', NOW())`,
    [nodeExecutionId, executionId, nodeId],
  );
  return nodeExecutionId;
}
