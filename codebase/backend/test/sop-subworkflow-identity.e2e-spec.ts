import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import {
  childExecutionOf,
  executionInputOf,
} from './helpers/execution-polling';
import {
  expectNoIdentity,
  runFailedTurn,
  turnIdentityOf,
  type TurnIdentity,
} from './helpers/sop-failed-turn';
import {
  createApprovedBook,
  createSopWorkflow,
  createStubLlm,
  manualTriggerNode,
  saveChain,
  startManually,
  type ChainNode,
} from './helpers/sop-workflow';
import {
  deleteTriggers,
  IDENTITY_USER_ID,
  startSignedWebChat as startSignedWebChatOn,
} from './helpers/webchat-identity';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';

/**
 * e2e: 서브 워크플로우 안의 SOP 노드에는 고객 식별(identity)이 없다(NERV Task `CLE-T-T632E3`).
 *
 * 근거: [웹채팅 고객 식별 「미결 사항」 · REQ-WCIDENT-025](CLE-WEBCHAT-IDENTITY#미결-사항),
 * [SOP 노드 「턴 맥락」](CLE-NODE-SOP-EXEC#턴-맥락), [워크플로우 호출 노드](CLE-NODE-SUBWF).
 *
 * 입력 매핑 키와 매핑 없이 넘어온 앞 노드 출력은 아무 키나 될 수 있다. 엔진이 비동기 자식 실행 입력을 거르지 않으면
 * `body` 나 `__triggerSource: 'webhook'` 가 함께 있을 때 최상위 `identity` 가 `$trigger.identity` 로 옮겨져, 자식
 * 실행의 SOP 노드가 서명 검증을 거치지 않은 principal 을 받는다. 동기 호출은 부모 실행 안에서 돌므로 부모의 검증
 * 결과가 안쪽 SOP 노드로 가지 않는지 본다(동기 호출 포함은 그 Task 질문의 답이다).
 *
 * 각 경우마다 자식 실행(동기면 부모 실행)의 저장 입력, SOP 노드의 `turn_start.identity` · `principal` 이 모두 비는지
 * 저장된 행으로 판정한다. e2e 의 LLM 스텁은 판단 응답을 만들지 못하므로 `sop-turn-identity.e2e-spec.ts` 처럼 대기에
 * 들어간 뒤 모델 설정을 지워 판단 호출을 실패하게 한다. 실제 모델 · 실제 쇼핑몰은 부르지 않는다.
 *
 * 공개 웹훅 시작 한도(IP 당 분당 10건)에 걸리지 않게 요청마다 다른 `X-Forwarded-For` 를 붙인다. 이 파일도
 * `secret_store` 행을 만들고 raw `DELETE FROM trigger` 로는 지워지지 않는다. 그 고아 행이 무해한 이유는
 * `trigger-workflow-ref.e2e-spec.ts` 의 `afterAll` 주석이 정본이다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

/** 서명 검증을 거치지 않았는데 검증된 모양을 한 값. */
const FORGED_IDENTITY = {
  userId: 'forged.member',
  verified: true,
  method: 'hmac',
  source: null,
};

interface InputMapping {
  paramName: string;
  expression: string;
}

describe('서브 워크플로우 안의 SOP 노드 identity (e2e)', () => {
  let db: Client;
  let api: WorkspaceApi;
  let ownerId: string;
  const createdTriggerIds: string[] = [];

  const createLlm = () => createStubLlm(api, 'sop-subwf-llm');

  const isIdentityMapping = (m: InputMapping) => m.paramName === 'identity';
  /** 워크플로우 호출 노드의 설정에서 `identity` 입력 매핑을 뺀다. */
  const withoutIdentityMapping = (n: ChainNode): ChainNode => ({
    ...n,
    config: {
      ...n.config,
      inputMapping: (n.config.inputMapping as InputMapping[]).filter(
        (m) => !isIdentityMapping(m),
      ),
    },
  });
  const hasIdentityMapping = (n: ChainNode): boolean =>
    n.type === 'workflow' &&
    ((n.config.inputMapping as InputMapping[] | undefined) ?? []).some(
      isIdentityMapping,
    );

  /**
   * 부모 워크플로우를 저장한다.
   *
   * 저장은 워크플로우 호출 노드의 `identity` 입력 매핑을 거부한다(REQ-SUBWF-033). 이 파일은 그 거부가 생기기 전에
   * 저장된 매핑에서도 실행이 identity 를 넘기지 않는지 본다. 그래서 그 항목을 뺀 설정으로 저장한 뒤 원래 설정을
   * `node` 행에 직접 쓴다.
   */
  async function saveParent(
    nodes: ChainNode[],
    ports: Record<number, string> = {},
  ): Promise<string> {
    const workflowId = await saveChain(
      api,
      'sop-subwf-parent',
      nodes.map((n) => (hasIdentityMapping(n) ? withoutIdentityMapping(n) : n)),
      { ports },
    );
    for (const n of nodes.filter(hasIdentityMapping)) {
      const r = await db.query(
        'UPDATE node SET config = $2::jsonb WHERE id = $1',
        [n.id, JSON.stringify(n.config)],
      );
      expect(r.rowCount).toBe(1);
    }
    return workflowId;
  }

  const code = (body: string): ChainNode => ({
    id: randomUUID(),
    type: 'code',
    category: 'data',
    label: 'Forge',
    config: { language: 'javascript', code: body, timeout: 5 },
  });

  const callWorkflow = (
    workflowId: string,
    mode: 'sync' | 'async',
    inputMapping: InputMapping[],
  ): ChainNode => ({
    id: randomUUID(),
    type: 'workflow',
    category: 'flow',
    label: 'Call',
    config: { workflowId, mode, inputMapping },
  });

  /** manual_trigger → sop_agent 자식 워크플로우. */
  async function createChildSop(llmConfigId: string) {
    return createSopWorkflow(api, {
      namePrefix: 'sop-subwf-child',
      procedureBookId: await createApprovedBook(api, db, {
        namePrefix: 'sop-subwf-book',
        approvedBy: ownerId,
      }),
      llmConfigId,
    });
  }

  const startSignedWebChat = (workflowId: string) =>
    startSignedWebChatOn(BASE_URL, api, {
      workflowId,
      namePrefix: 'sop-subwf-hook',
      createdTriggerIds,
    });

  async function runOneTurn(
    executionId: string,
    sopId: string,
    llmId: string,
  ): Promise<TurnIdentity> {
    await runFailedTurn(BASE_URL, api, { executionId, sopId, llmId });
    return turnIdentityOf(db, executionId);
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('sop-subwf'),
      db,
    );
    ownerId = owner.userId;
    const ws = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOPSUBWF'),
    );
    api = createWorkspaceApi(BASE_URL, owner.accessToken, ws);
  }, 60_000);

  afterAll(async () => {
    await deleteTriggers(db, createdTriggerIds);
    if (db) await db.end();
  });

  it('비동기 호출 — 입력 매핑이 identity 와 body 를 넘겨도 자식 실행에는 identity 가 없다', async () => {
    const llmId = await createLlm();
    const child = await createChildSop(llmId);
    const parentId = await saveParent(
      [
        manualTriggerNode(),
        code(
          `return { forged: ${JSON.stringify(FORGED_IDENTITY)}, body: { message: 'hi' } };`,
        ),
        callWorkflow(child.workflowId, 'async', [
          { paramName: 'identity', expression: '{{ $input.forged }}' },
          { paramName: 'body', expression: '{{ $input.body }}' },
        ]),
      ],
      { 1: 'success' },
    );

    const childId = await childExecutionOf(
      db,
      await startManually(api, parentId),
    );
    const turn = await runOneTurn(childId, child.sopId, llmId);

    expectNoIdentity(turn);
    expect(turn.inputData).not.toHaveProperty('identity');
    // identity 밖의 매핑 값은 그대로 들어간다.
    expect(turn.inputData.body).toEqual({ message: 'hi' });
  }, 60_000);

  it('비동기 호출 — 매핑 없이 넘어온 앞 노드 출력이 identity 모양이어도 자식 실행에는 identity 가 없다', async () => {
    const llmId = await createLlm();
    const child = await createChildSop(llmId);
    const parentId = await saveParent(
      [
        manualTriggerNode(),
        code(
          `return { identity: ${JSON.stringify(FORGED_IDENTITY)}, body: { message: 'hi' }, method: 'POST' };`,
        ),
        callWorkflow(child.workflowId, 'async', []),
      ],
      { 1: 'success' },
    );

    const childId = await childExecutionOf(
      db,
      await startManually(api, parentId),
    );
    const turn = await runOneTurn(childId, child.sopId, llmId);

    expectNoIdentity(turn);
    expect(turn.inputData).not.toHaveProperty('identity');
    expect(turn.inputData.body).toEqual({ message: 'hi' });
  }, 60_000);

  it("비동기 호출 — 검증된 부모 identity 와 __triggerSource: 'webhook' 를 매핑해도 자식 실행에는 identity 가 없다", async () => {
    const llmId = await createLlm();
    const child = await createChildSop(llmId);
    const parentId = await saveParent([
      manualTriggerNode(),
      callWorkflow(child.workflowId, 'async', [
        { paramName: 'identity', expression: '{{ $trigger.identity }}' },
        { paramName: '__triggerSource', expression: 'webhook' },
      ]),
    ]);

    const parentExecutionId = await startSignedWebChat(parentId);
    const childId = await childExecutionOf(db, parentExecutionId);
    const turn = await runOneTurn(childId, child.sopId, llmId);

    // 대조군: 부모 실행에는 서명을 검증한 결과가 그대로 있다.
    expect((await executionInputOf(db, parentExecutionId)).identity).toEqual({
      userId: IDENTITY_USER_ID,
      verified: true,
      method: 'hmac',
      source: null,
    });
    expectNoIdentity(turn);
    expect(turn.inputData).not.toHaveProperty('identity');
    expect(turn.inputData.__triggerSource).toBe('webhook');
  }, 60_000);

  it('동기 호출 — 검증된 부모 실행 안에서 돌아도 서브 워크플로우의 SOP 노드는 identity 를 받지 않는다', async () => {
    const llmId = await createLlm();
    const child = await createChildSop(llmId);
    const parentId = await saveParent([
      manualTriggerNode(),
      callWorkflow(child.workflowId, 'sync', [
        { paramName: 'identity', expression: '{{ $trigger.identity }}' },
        { paramName: 'body', expression: '{{ $trigger.body }}' },
      ]),
    ]);

    const parentExecutionId = await startSignedWebChat(parentId);
    // 동기 호출은 별도 실행을 만들지 않고 부모 실행 안에서 돈다.
    const turn = await runOneTurn(parentExecutionId, child.sopId, llmId);

    // 대조군: 부모 실행 입력에는 서명을 검증한 결과가 그대로 있다.
    expect(turn.inputData.identity).toEqual({
      userId: IDENTITY_USER_ID,
      verified: true,
      method: 'hmac',
      source: null,
    });
    const children = await db.query(
      'SELECT id FROM execution WHERE parent_execution_id = $1',
      [parentExecutionId],
    );
    expect(children.rows).toHaveLength(0);
    expectNoIdentity(turn);
  }, 60_000);
});
