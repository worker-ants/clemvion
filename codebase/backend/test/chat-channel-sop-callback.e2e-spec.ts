import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import Redis from 'ioredis';
import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import request from 'supertest';

import { createDbClient } from './helpers/db';
import { nextE2eClientIp } from './helpers/e2e-client-ip';
import { setupChatChannelTrigger } from './helpers/e2e-chat-channel-fixture';

/**
 * e2e: 채팅 채널의 SOP 확인 카드 · 선택지 버튼 클릭이 대기 중인 실행에 명령으로 들어간다
 * ([채팅 채널 어댑터 규약 「SOP 확인 카드와 선택지」](CLE-CHAT-ADAPTER), NERV Task `CLE-T-E1J87C`).
 *
 * 대화 상태(Redis)가 SOP 에이전트 노드의 확인 카드 대기(`sop_confirmation`)에 있는 실행을 가리키게 두고 Discord DM 의
 * 버튼 클릭(type 3)을 보낸다. Discord 는 HTTP 응답이 곧 수신 확인이라 외부 API 를 부르지 않는다.
 *
 * - `sp:` 선택지 버튼은 실제 Postgres 의 대기 노드 출력(`output_data.conversationConfig.pendingChoices`)에서 문구를
 *   찾아 `submit_message` 로 보낸다. 단위 테스트는 이 JSONB 읽기를 mock 으로 건너뛴다.
 * - `sc:` 확인 카드 버튼은 `submit_form` 으로 보낸다. 엔진의 대기 표면 검사(`sop_confirmation` → `ai_conversation`)를
 *   실제 쿼리로 통과하는지 본다.
 * - 지금 대기에 없는 선택지와 풀 수 없는 콜백은 명령을 보내지 않는다.
 *
 * 명령이 들어갔는지는 실행 상태로 본다. 시드한 실행에는 재개 체크포인트가 없어서 재개 작업이 돌면 실행이
 * `waiting_for_input` 을 벗어난다. 명령을 보내지 않은 실행은 그대로 기다린다. "보내지 않았다"는 같은 큐로 나중에
 * 보낸 다른 실행의 명령이 처리된 뒤에도 그대로인지로 본다. 버튼 렌더 · 콜백 형식 · Slack 카드 고쳐 쓰기는 단위
 * 테스트(`sop-card.spec.ts` · 렌더러 spec · `hooks.service.spec.ts` 「SOP 확인 카드 · 선택지 버튼」)가 고정한다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const WAIT_TIMEOUT_MS = 20_000;

/** `channel-conversation.service.ts` 의 키 형식과 같아야 한다. */
const conversationKeyOf = (triggerId: string, channelId: string) =>
  `chat-channel:${triggerId}:${channelId}`;

const CASE_ID = 'case_1';

/** SOP 에이전트 노드가 확인 카드와 선택지를 함께 걸고 기다릴 때 남기는 대기 출력. */
const WAITING_OUTPUT = {
  interactionType: 'sop_confirmation',
  conversationConfig: {
    pendingConfirmations: [
      {
        caseId: CASE_ID,
        actionId: 'act_1',
        version: 1,
        procedureName: '환불 처리',
        level: 'confirm',
        summary: '주문 1001 을 환불합니다.',
        values: [{ name: 'orderId', label: '주문 번호', value: '1001' }],
      },
    ],
    pendingChoices: [
      {
        caseId: CASE_ID,
        options: [
          { procedureId: 'proc_refund', label: '환불 신청' },
          { procedureId: 'proc_exchange', label: '교환 신청' },
        ],
      },
    ],
  },
};

describe('채팅 채널 SOP 확인 카드 · 선택지 버튼 (e2e)', () => {
  let db: Client;
  let redis: Redis;
  let setup: Awaited<ReturnType<typeof setupChatChannelTrigger>>;
  let sopNodeId: string;
  const redisKeys: string[] = [];

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    redis = new Redis({
      host: process.env.REDIS_HOST ?? 'redis',
      port: Number(process.env.REDIS_PORT ?? '6379'),
      ...(process.env.REDIS_PASSWORD
        ? { password: process.env.REDIS_PASSWORD }
        : {}),
    });
    setup = await setupChatChannelTrigger({ db, provider: 'discord' });
    sopNodeId = randomUUID();
    await db.query(
      `INSERT INTO node (id, workflow_id, type, category, label, config, position_x, position_y, created_at, updated_at)
       VALUES ($1, $2, 'sop_agent', 'ai', 'Support', $3, 0, 0, NOW(), NOW())`,
      [sopNodeId, setup.workflowId, JSON.stringify({})],
    );
  }, 30_000);

  afterAll(async () => {
    if (redisKeys.length > 0) await redis.del(...redisKeys).catch(() => 0);
    await redis.quit();
    if (db) {
      await db
        .query('DELETE FROM trigger WHERE id = $1', [setup.triggerId])
        .catch(() => undefined);
      await db.end().catch(() => undefined);
    }
  });

  /** 확인 카드 대기 실행 하나와 그 실행을 가리키는 DM 대화를 만든다. */
  async function seedWaitingConversation(
    tag: string,
    output: unknown = WAITING_OUTPUT,
  ): Promise<{
    executionId: string;
    channelId: string;
    userId: string;
  }> {
    const executionId = randomUUID();
    const channelId = `C-sop-${tag}-${Date.now()}`;
    const userId = `U-sop-${tag}`;
    await db.query(
      `INSERT INTO execution (id, workflow_id, status, started_at)
       VALUES ($1, $2, 'waiting_for_input', NOW())`,
      [executionId, setup.workflowId],
    );
    await db.query(
      `INSERT INTO node_execution (id, execution_id, node_id, status, started_at, output_data)
       VALUES ($1, $2, $3, 'waiting_for_input', NOW(), $4::jsonb)`,
      [randomUUID(), executionId, sopNodeId, JSON.stringify(output)],
    );
    const key = conversationKeyOf(setup.triggerId, channelId);
    redisKeys.push(key);
    const now = new Date().toISOString();
    await redis.set(
      key,
      JSON.stringify({
        executionId,
        threadId: 'default',
        channelUserKey: userId,
        startedAt: now,
        lastUpdateAt: now,
      }),
      'EX',
      600,
    );
    return { executionId, channelId, userId };
  }

  /** DM 의 버튼 클릭(type 3, component_type 2). interaction id 는 클릭마다 다르게 둔다(재도착 무시). */
  const click = (
    conversation: { channelId: string; userId: string },
    customId: string,
  ) => {
    const id = `I-sop-${randomUUID()}`;
    return request(BASE_URL)
      .post(`/api/hooks/${setup.endpointPath}`)
      .set('x-forwarded-for', nextE2eClientIp())
      .set('content-type', 'application/json')
      .send(
        JSON.stringify({
          id,
          application_id: 'A',
          type: 3,
          token: 'tok',
          version: 1,
          channel_id: conversation.channelId,
          channel: { id: conversation.channelId, type: 1 },
          user: { id: conversation.userId, username: 'u' },
          data: { component_type: 2, custom_id: customId },
        }),
      );
  };

  const statusOf = async (executionId: string): Promise<string> => {
    const r = await db.query<{ status: string }>(
      'SELECT status FROM execution WHERE id = $1',
      [executionId],
    );
    return r.rows[0]?.status ?? '(missing)';
  };

  /** 실행이 `waiting_for_input` 을 벗어날 때까지 기다리고 마지막 상태를 돌려준다. */
  const waitUntilResumed = async (executionId: string): Promise<string> => {
    const deadline = Date.now() + WAIT_TIMEOUT_MS;
    let status = await statusOf(executionId);
    while (status === 'waiting_for_input' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
      status = await statusOf(executionId);
    }
    return status;
  };

  it('sp: 선택지 버튼 → 대기 출력에서 문구를 찾아 명령을 보내고 실행이 대기를 벗어난다', async () => {
    const conversation = await seedWaitingConversation('choice');

    const res = await click(conversation, `sp:${CASE_ID}:proc_refund`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ type: 6 });
    expect(await waitUntilResumed(conversation.executionId)).not.toBe(
      'waiting_for_input',
    );
  }, 30_000);

  it('sc: 확인 카드 버튼 → submit_form 이 대기 표면 검사를 통과해 실행이 대기를 벗어난다', async () => {
    const conversation = await seedWaitingConversation('card');

    const res = await click(conversation, `sc:c:1:${CASE_ID}:act_1`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ type: 6 });
    expect(await waitUntilResumed(conversation.executionId)).not.toBe(
      'waiting_for_input',
    );
  }, 30_000);

  it('지금 대기에 없는 선택지와 풀 수 없는 콜백은 명령을 보내지 않는다', async () => {
    const dropped = await seedWaitingConversation('drop');
    const barrier = await seedWaitingConversation('barrier');

    const unknownChoice = await click(dropped, `sp:${CASE_ID}:proc_gone`);
    const otherCase = await click(dropped, 'sp:case_other:proc_refund');
    const malformed = await click(dropped, `sc:y:1:${CASE_ID}:act_1`);
    // 확인 카드를 기다리지 않는 노드의 대기(output_data 에 pendingConfirmations 가 없다)에는 sc: 를 보내지 않는다.
    const noCard = await seedWaitingConversation('nocard', {
      interactionType: 'ai_conversation',
      conversationConfig: {},
    });
    const noCardList = await click(noCard, `sc:c:1:${CASE_ID}:act_1`);
    for (const res of [unknownChoice, otherCase, malformed, noCardList]) {
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ type: 6 });
    }

    // 버린 클릭이 명령을 보냈다면 그 재개 작업은 아래 barrier 의 작업보다 먼저 큐에 들어갔다.
    const barrierRes = await click(barrier, `sp:${CASE_ID}:proc_exchange`);
    expect(barrierRes.status).toBe(200);
    expect(await waitUntilResumed(barrier.executionId)).not.toBe(
      'waiting_for_input',
    );
    expect(await statusOf(dropped.executionId)).toBe('waiting_for_input');
    expect(await statusOf(noCard.executionId)).toBe('waiting_for_input');
  }, 40_000);
});
