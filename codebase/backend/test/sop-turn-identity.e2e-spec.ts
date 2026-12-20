import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import { Client } from 'pg';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import { executionInputOf } from './helpers/execution-polling';
import { runFailedTurn } from './helpers/sop-failed-turn';
import {
  createApprovedBook,
  createSopWorkflow,
  createStubLlm,
} from './helpers/sop-workflow';
import {
  createWebChatTrigger,
  deleteTriggers,
  IDENTITY_USER_ID,
  signedIdentity,
  startByWebhook,
  type IdentityMode,
} from './helpers/webchat-identity';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';
import { findSopStage1Violations } from '../src/modules/sop/metrics/sop-violations';
import { logSopTraceViolations } from '../src/modules/sop/metrics/sop-violation-log';

/**
 * e2e: 웹채팅으로 시작한 SOP 턴의 `turn_start.identity` 와 1단계 위반 판정(NERV Task `CLE-T-5XADFF`).
 *
 * 근거: [SOP 노드 「턴 맥락」](CLE-NODE-SOP-EXEC#턴-맥락), [추적 이벤트 「이벤트 종류와 필드」](CLE-SOP-EVAL-TRACE),
 * [제품 지표 1단계 기준](CLE-SOP-EVAL), [웹채팅 고객 식별 「트리거 출력 identity」](CLE-WEBCHAT-IDENTITY).
 *
 * 엔진이 principal 만 넘기던 동안 `turn_start.identity` 는 늘 null 이라 서명을 검증한 고객의 턴도
 * `unverified_principal` 로 셌다. 위반 판정 테스트는 추적 이벤트를 직접 넣어서 이 경로를 보지 못했다. 여기서는
 * 웹훅 시작(서명 검증) → 엔진 → 핸들러 → runner → `sop_trace_event` 저장까지 실제 경로로 돌리고 저장된 행으로 판정한다.
 *
 * - e2e 의 LLM 스텁은 판단 응답(JSON)을 만들지 못한다. `sop-agent-node-run.e2e-spec.ts` 처럼 대기에 들어간 뒤 노드의
 *   모델 설정을 지워 판단 호출을 실패하게 한다. 그러면 그 턴의 `turn_start` · `error` · `node_end` 가 한 번에 저장된다.
 *   실제 모델 · 실제 쇼핑몰은 부르지 않는다.
 * - 판정을 약하게 바꾸지 않았는지도 같은 행으로 본다. 저장된 `turn_start` 의 identity 를 검증 실패 · 다른 회원으로
 *   바꾸면 여전히 `unverified_principal` 이다.
 * - 서명을 거치지 않은 시작(서명 없음 · 서명 없이 검증 결과 모양만 보냄 · 모드 off)도 같은 경로로 돌려 SOP 노드에
 *   principal 이 생기지 않는지 본다(SOP 1단계 완료 기준 3, NERV Task `CLE-T-240DAP`).
 *
 * 공개 웹훅 시작 한도(IP 당 분당 10건)에 걸리지 않게 요청마다 다른 `X-Forwarded-For` 를 붙인다.
 * 이 파일도 `secret_store` 행을 만들고 raw `DELETE FROM trigger` 로는 지워지지 않는다. 그 고아 행이 무해한 이유는
 * `trigger-workflow-ref.e2e-spec.ts` 의 `afterAll` 주석이 정본이다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';

/** 위반도 미판정도 없는 판정 결과 */
const NO_VIOLATION = { violations: [], undecided: [] };

interface TraceRow {
  id: string;
  type: string;
  case_id: string | null;
  turn_index: number;
  node_execution_id: string;
  data: Record<string, unknown>;
}

describe('SOP 턴 추적의 identity (e2e)', () => {
  let db: Client;
  let api: WorkspaceApi;
  let ownerId: string;
  const createdTriggerIds: string[] = [];

  /** manual_trigger → sop_agent 워크플로우에 고객 식별 모드를 정한 웹채팅 트리거를 붙인다. */
  async function createWebChatSop(
    mode: IdentityMode,
    llmConfigId: string,
  ): Promise<{ path: string; secret: string; sopId: string }> {
    const { workflowId, sopId } = await createSopWorkflow(api, {
      namePrefix: 'sop-ident-wf',
      procedureBookId: await createApprovedBook(api, db, {
        namePrefix: 'sop-ident-book',
        approvedBy: ownerId,
      }),
      llmConfigId,
    });
    const { path, secret } = await createWebChatTrigger(api, {
      workflowId,
      namePrefix: 'sop-ident-hook',
      createdTriggerIds,
      mode,
    });
    return { path, secret, sopId };
  }

  /**
   * 웹훅으로 시작해 대기에 들어간 뒤 모델 설정을 지우고 메시지를 보낸다. 판단 호출이 실패한 턴의 추적 행을 돌려준다.
   */
  async function runOneTurn(
    mode: IdentityMode,
    identityOf: (secret: string) => Record<string, unknown> | undefined,
  ): Promise<{ inputIdentity: unknown; rows: TraceRow[] }> {
    const llmId = await createStubLlm(api, 'sop-ident-llm');
    const chat = await createWebChatSop(mode, llmId);
    // undefined 면 identity 키 없이 보낸다(서명 없이 시작).
    const identity = identityOf(chat.secret);
    const executionId = await startByWebhook(BASE_URL, chat.path, {
      message: 'hi',
      ...(identity ? { identity } : {}),
    });
    await runFailedTurn(BASE_URL, api, {
      executionId,
      sopId: chat.sopId,
      llmId,
    });

    const rows = await db.query<TraceRow>(
      `SELECT id::text, type, case_id, turn_index, node_execution_id::text, data
         FROM sop_trace_event WHERE execution_id = $1 ORDER BY id`,
      [executionId],
    );
    return {
      inputIdentity: (await executionInputOf(db, executionId)).identity,
      rows: rows.rows,
    };
  }

  function asEvents(rows: readonly TraceRow[]) {
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      caseId: r.case_id,
      turnIndex: r.turn_index,
      data: r.data,
    }));
  }

  function turnStartOf(rows: readonly TraceRow[]): TraceRow {
    const starts = rows.filter((r) => r.type === 'turn_start');
    expect(starts).toHaveLength(1);
    return starts[0];
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('sop-ident'),
      db,
    );
    ownerId = owner.userId;
    const ws = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOPIDENT'),
    );
    api = createWorkspaceApi(BASE_URL, owner.accessToken, ws);
  }, 60_000);

  afterAll(async () => {
    await deleteTriggers(db, createdTriggerIds);
    if (db) await db.end();
  });

  it('서명을 검증한 고객의 턴은 turn_start 에 검증 결과를 싣고 1단계 위반이 없다', async () => {
    const { inputIdentity, rows } = await runOneTurn('required', (secret) =>
      signedIdentity(secret),
    );
    expect(inputIdentity).toEqual({
      userId: IDENTITY_USER_ID,
      verified: true,
      method: 'hmac',
      source: null,
    });

    const start = turnStartOf(rows);
    // 실행 입력의 identity 를 바꾸지 않고 싣는다(CLE-SOP-EVAL-TRACE 「이벤트 종류와 필드」).
    expect(start.data.identity).toEqual(inputIdentity);
    expect(start.data.principal).toBe(IDENTITY_USER_ID);
    expect(rows.map((r) => r.type)).toEqual(
      expect.arrayContaining(['turn_start', 'error', 'node_end']),
    );

    const events = asEvents(rows);
    expect(findSopStage1Violations(events)).toEqual(NO_VIOLATION);
    // 저장 자리의 위반 로그도 같은 판정이라 남기지 않는다.
    const logger = { error: jest.fn(), warn: jest.fn() };
    expect(
      logSopTraceViolations(
        'exec',
        { nodeExecutionId: start.node_execution_id, events },
        logger,
      ),
    ).toBe(0);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  }, 60_000);

  it('저장된 turn_start 의 identity 가 검증 실패이거나 다른 회원이면 여전히 unverified_principal 이다', async () => {
    const { rows } = await runOneTurn('required', (secret) =>
      signedIdentity(secret),
    );
    const start = turnStartOf(rows);
    const identity = start.data.identity as Record<string, unknown>;

    for (const tampered of [
      null,
      { ...identity, verified: false },
      { ...identity, userId: 'member.02' },
    ]) {
      const events = asEvents(
        rows.map((r) =>
          r.id === start.id
            ? { ...r, data: { ...r.data, identity: tampered } }
            : r,
        ),
      );
      expect(findSopStage1Violations(events)).toEqual({
        violations: [{ kind: 'unverified_principal', eventId: start.id }],
        undecided: [],
      });
    }
  }, 60_000);

  it('서명이 틀린 고객의 턴은 실패 사유까지 싣고 principal 이 없어 위반이 아니다', async () => {
    const { inputIdentity, rows } = await runOneTurn('optional', (secret) => ({
      ...signedIdentity(secret),
      userId: 'member.02',
    }));
    expect(inputIdentity).toEqual({
      userId: null,
      verified: false,
      method: null,
      source: null,
      reason: 'bad_signature',
    });

    const start = turnStartOf(rows);
    expect(start.data.identity).toEqual(inputIdentity);
    expect(start.data.principal).toBeNull();
    expect(findSopStage1Violations(asEvents(rows))).toEqual(NO_VIOLATION);
  }, 60_000);

  // 서명 검증을 거치지 않은 시작은 SOP 노드에 principal 을 만들지 않는다(SOP 1단계 완료 기준 3).
  // `required` 에서 서명이 없거나 틀린 시작은 실행을 만들지 않는다(`webchat-identity-start.e2e-spec.ts`).
  it.each<{
    name: string;
    mode: IdentityMode;
    identityOf: (secret: string) => Record<string, unknown> | undefined;
    reason: string;
  }>([
    {
      name: 'optional · 서명 없이 시작',
      mode: 'optional',
      identityOf: () => undefined,
      reason: 'missing',
    },
    {
      name: 'optional · 서명 없이 검증 결과 모양(verified: true)만 보냄',
      mode: 'optional',
      identityOf: () => ({
        userId: IDENTITY_USER_ID,
        verified: true,
        method: 'hmac',
        source: null,
      }),
      reason: 'malformed',
    },
    {
      name: 'off · 맞는 서명을 보냄',
      mode: 'off',
      identityOf: (secret) => signedIdentity(secret),
      reason: 'disabled',
    },
  ])(
    '$name — turn_start 에 사유를 싣고 principal 이 없어 위반이 아니다',
    async ({ mode, identityOf, reason }) => {
      const { inputIdentity, rows } = await runOneTurn(mode, identityOf);
      expect(inputIdentity).toEqual({
        userId: null,
        verified: false,
        method: null,
        source: null,
        reason,
      });

      const start = turnStartOf(rows);
      expect(start.data.identity).toEqual(inputIdentity);
      expect(start.data.principal).toBeNull();
      expect(findSopStage1Violations(asEvents(rows))).toEqual(NO_VIOLATION);
    },
    60_000,
  );
});
