import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import {
  childExecutionOf,
  executionInputOf,
  waitForInput,
} from './helpers/execution-polling';
import {
  expectNoIdentity,
  runFailedTurn,
  turnIdentityOf,
} from './helpers/sop-failed-turn';
import {
  createApprovedBook,
  createSopWorkflow,
  createStubLlm,
  manualTriggerNode,
  saveChain,
  startManually,
} from './helpers/sop-workflow';
import {
  deleteTriggers,
  IDENTITY_USER_ID,
  startSignedWebChat,
} from './helpers/webchat-identity';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';

/**
 * e2e: 재실행은 원본 실행 입력의 최상위 `identity` 를 새 실행에 옮기지 않는다(NERV Task `CLE-T-GXGSNX`, REQ-RERUN-056).
 *
 * 근거: [재실행 — 정책 「고객 식별을 이어받지 않는다」](CLE-EXEC-RERUN-POLICY#고객-식별을-이어받지-않는다),
 * [웹채팅 고객 식별 REQ-WCIDENT-025](CLE-WEBCHAT-IDENTITY), [SOP 노드 「턴 맥락」](CLE-NODE-SOP-EXEC#턴-맥락).
 *
 * 재실행은 `useOriginalInput` 기본값 true 로 원본 실행의 입력을 다시 쓰고, 새 실행은 최상위 실행(깊이 0)이다.
 * `identity` 를 그대로 옮기면 `$trigger.identity` 와 SOP 노드의 principal 이 서명 검증 없이 되살아난다.
 * - 웹채팅으로 시작한 실행: 그때 검증한 고객 principal 로 오래된 실행을 다시 돌릴 수 있었다.
 * - CLE-T-T632E3 이전 모양의 비동기 자식 실행: 입력 매핑으로 저장된 `identity` 가 `body` 와 함께 있으면, 깊이 0 인
 *   재실행에서는 서브 워크플로우 규칙이 걸리지 않아 서명을 거치지 않은 principal 이 생겼다. 지금 엔진은 그런 행을
 *   만들지 않으므로 자식 실행을 만든 뒤 저장 입력에 `identity` 를 넣어 옛 모양을 만든다.
 *
 * 두 경우 모두 재실행한 실행의 저장 입력, 수동 트리거 노드의 `output.identity`(REQ-MANUAL-026), SOP 노드의
 * `turn_start.identity` · `principal` 이 비는지 저장된 행으로 본다.
 * e2e 의 LLM 스텁은 판단 응답을 만들지 못하므로 `sop-turn-identity.e2e-spec.ts` 처럼 대기에 들어간 뒤 모델 설정을 지워
 * 판단 호출을 실패하게 한다. 실제 모델 · 실제 쇼핑몰은 부르지 않는다.
 *
 * 공개 웹훅 시작 한도(IP 당 분당 10건)에 걸리지 않게 요청마다 다른 `X-Forwarded-For` 를 붙인다. 이 파일도
 * `secret_store` 행을 만들고 raw `DELETE FROM trigger` 로는 지워지지 않는다. 그 고아 행이 무해한 이유는
 * `trigger-workflow-ref.e2e-spec.ts` 의 `afterAll` 주석이 정본이다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

/** 서명을 검증한 웹채팅 시작이 실행 입력에 남기는 고객 식별. */
const SIGNED_IDENTITY = {
  userId: IDENTITY_USER_ID,
  verified: true,
  method: 'hmac',
  source: null,
};

/** 서명 검증을 거치지 않았는데 검증된 모양을 한 값. CLE-T-T632E3 이전 자식 실행 입력에 남아 있을 수 있다. */
const FORGED_IDENTITY = {
  userId: 'forged.member',
  verified: true,
  method: 'hmac',
  source: null,
};

describe('재실행의 고객 식별 (e2e)', () => {
  let db: Client;
  let api: WorkspaceApi;
  let ownerId: string;
  const createdTriggerIds: string[] = [];

  const createLlm = () => createStubLlm(api, 'rerun-ident-llm');

  /** manual_trigger → sop_agent 워크플로우. */
  async function createSop(llmConfigId: string) {
    return createSopWorkflow(api, {
      namePrefix: 'rerun-ident-sop',
      procedureBookId: await createApprovedBook(api, db, {
        namePrefix: 'rerun-ident-book',
        approvedBy: ownerId,
      }),
      llmConfigId,
    });
  }

  /** 원본 입력 그대로 재실행하고 새 실행 id 를 돌려준다. 새 실행은 최상위 실행(부모 없음)이다. */
  async function requestRerun(executionId: string): Promise<string> {
    const res = await api.post(`/api/executions/${executionId}/re-run`, {
      useOriginalInput: true,
    });
    expect(res.status).toBe(201);
    const newId = (res.body.data as { id: string }).id;
    expect(newId).not.toBe(executionId);
    const row = await db.query<{ parent_execution_id: string | null }>(
      'SELECT parent_execution_id FROM execution WHERE id = $1',
      [newId],
    );
    expect(row.rows[0].parent_execution_id).toBeNull();
    return newId;
  }

  /**
   * 수동 트리거 노드가 그 실행에서 낸 `output`. 저장된 노드 출력은 `{ output, meta }` 모양이라 `output` 을 꺼낸다.
   * `output` 이 없으면 여기서 실패한다. 그래야 호출한 쪽의 `identity` 부재 단언이 빈 값에 대고 통과하지 않는다.
   */
  async function triggerOutputOf(
    executionId: string,
    triggerId: string,
  ): Promise<Record<string, unknown>> {
    const r = await db.query<{
      output_data: { output?: Record<string, unknown> } | null;
    }>(
      `SELECT output_data FROM node_execution
        WHERE execution_id = $1 AND node_id = $2 AND status = 'completed'`,
      [executionId, triggerId],
    );
    expect(r.rows).toHaveLength(1);
    const output = r.rows[0].output_data?.output;
    expect(output).toEqual(expect.any(Object));
    return output as Record<string, unknown>;
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('rerun-ident'),
      db,
    );
    ownerId = owner.userId;
    const ws = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('RERUNIDENT'),
    );
    api = createWorkspaceApi(BASE_URL, owner.accessToken, ws);
  }, 60_000);

  afterAll(async () => {
    await deleteTriggers(db, createdTriggerIds);
    if (db) await db.end();
  });

  it('웹채팅으로 시작한 실행을 원본 입력 그대로 재실행해도 새 실행에는 identity 가 없다', async () => {
    const llmId = await createLlm();
    const sop = await createSop(llmId);
    const originalId = await startSignedWebChat(BASE_URL, api, {
      workflowId: sop.workflowId,
      namePrefix: 'rerun-ident-hook',
      createdTriggerIds,
    });
    await waitForInput(api, originalId);

    // 전제: 원본 실행 입력에는 서명을 검증한 고객이 있다.
    const originalInput = await executionInputOf(db, originalId);
    expect(originalInput.identity).toEqual(SIGNED_IDENTITY);
    expect(
      (await triggerOutputOf(originalId, sop.triggerNodeId)).identity,
    ).toEqual(SIGNED_IDENTITY);

    const rerunId = await requestRerun(originalId);
    await runFailedTurn(BASE_URL, api, {
      executionId: rerunId,
      sopId: sop.sopId,
      llmId,
    });
    const turn = await turnIdentityOf(db, rerunId);

    expectNoIdentity(turn);
    expect(
      await triggerOutputOf(rerunId, sop.triggerNodeId),
    ).not.toHaveProperty('identity');
    // identity 밖의 원본 입력(본문 · 웹훅 표시 등)은 그대로 옮긴다.
    expect(turn.inputData).toEqual(
      Object.fromEntries(
        Object.entries(originalInput).filter(([key]) => key !== 'identity'),
      ),
    );
  }, 90_000);

  it('입력에 identity 가 저장된 옛 자식 실행을 재실행해도 새 실행에는 identity 가 없다', async () => {
    const llmId = await createLlm();
    const child = await createSop(llmId);
    const parentId = await saveChain(
      api,
      'rerun-ident-parent',
      [
        manualTriggerNode(),
        {
          id: randomUUID(),
          type: 'code',
          category: 'data',
          label: 'Body',
          config: {
            language: 'javascript',
            code: "return { body: { message: 'hi' } };",
            timeout: 5,
          },
        },
        {
          id: randomUUID(),
          type: 'workflow',
          category: 'flow',
          label: 'Call',
          config: {
            workflowId: child.workflowId,
            mode: 'async',
            inputMapping: [
              { paramName: 'body', expression: '{{ $input.body }}' },
            ],
          },
        },
      ],
      { ports: { 1: 'success' } },
    );
    const childId = await childExecutionOf(
      db,
      await startManually(api, parentId),
    );
    await waitForInput(api, childId);

    // CLE-T-T632E3 이전 엔진은 입력 매핑의 `identity` 를 자식 실행 입력에 그대로 저장했다. 그 모양을 만든다.
    await db.query(
      'UPDATE execution SET input_data = input_data || $2::jsonb WHERE id = $1',
      [childId, JSON.stringify({ identity: FORGED_IDENTITY })],
    );
    const childInput = await executionInputOf(db, childId);
    expect(childInput).toMatchObject({
      identity: FORGED_IDENTITY,
      body: { message: 'hi' },
    });

    const rerunId = await requestRerun(childId);
    await runFailedTurn(BASE_URL, api, {
      executionId: rerunId,
      sopId: child.sopId,
      llmId,
    });
    const turn = await turnIdentityOf(db, rerunId);

    expectNoIdentity(turn);
    expect(turn.inputData).not.toHaveProperty('identity');
    expect(
      await triggerOutputOf(rerunId, child.triggerNodeId),
    ).not.toHaveProperty('identity');
    expect(turn.inputData.body).toEqual({ message: 'hi' });
  }, 90_000);
});
