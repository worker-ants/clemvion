import { expect } from '@jest/globals';
import type { Client } from 'pg';
import request from 'supertest';

import {
  executionInputOf,
  waitForInput,
  waitForTerminal,
} from './execution-polling';
import { interactionToken } from './interaction-token';
import type { WorkspaceApi } from './workspace-api';

/** SOP 노드가 입력을 기다리는 실행. `llmId` 는 그 노드만 쓰는 모델 설정이다. */
export interface WaitingSopExecution {
  executionId: string;
  sopId: string;
  llmId: string;
}

/**
 * 대기하는 실행에서 모델 설정을 지우고 메시지를 보내 한 턴을 돌린다.
 *
 * e2e 의 LLM 스텁은 판단 응답(JSON)을 만들지 못한다. 설정을 지우면 판단 호출이 실패하고, 그 턴의
 * `turn_start` · `error` · `node_end` 추적이 한 번에 저장된 뒤 실행이 실패로 끝난다.
 */
export async function runFailedTurn(
  baseUrl: string,
  api: WorkspaceApi,
  { executionId, sopId, llmId }: WaitingSopExecution,
): Promise<void> {
  await waitForInput(api, executionId);
  expect((await api.delete(`/api/model-configs/${llmId}`)).status).toBe(204);
  const sent = await request(baseUrl)
    .post(`/api/external/executions/${executionId}/interact`)
    .set('Authorization', `Bearer ${interactionToken(executionId)}`)
    .send({
      command: 'submit_message',
      nodeId: sopId,
      message: '주문 상태가 궁금해요',
    });
  expect(sent.status).toBe(202);
  expect(await waitForTerminal(api, executionId)).toBe('failed');
}

export interface TurnIdentity {
  /** 실행의 저장 입력 */
  inputData: Record<string, unknown>;
  /** 그 턴의 `turn_start` 추적 데이터 */
  turnStart: Record<string, unknown>;
}

/** 한 턴만 돈 실행에서 고객 식별을 볼 자리 둘을 읽는다. */
export async function turnIdentityOf(
  db: Client,
  executionId: string,
): Promise<TurnIdentity> {
  const rows = await db.query<{ data: Record<string, unknown> }>(
    `SELECT data FROM sop_trace_event
      WHERE execution_id = $1 AND type = 'turn_start' ORDER BY id`,
    [executionId],
  );
  expect(rows.rows).toHaveLength(1);
  return {
    inputData: await executionInputOf(db, executionId),
    turnStart: rows.rows[0].data,
  };
}

/** SOP 노드가 그 턴에 고객 식별을 받지 않았다. 두 칸을 한 번에 비교해 실패하면 둘 다 보이게 한다. */
export function expectNoIdentity({ turnStart }: TurnIdentity): void {
  expect({
    identity: turnStart.identity,
    principal: turnStart.principal,
  }).toEqual({ identity: null, principal: null });
}
