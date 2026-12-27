import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';

import { createTeamWorkspace, registerAndLogin } from './helpers/auth';
import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import {
  pollUntil,
  sopTraceIdsOf,
  waitForInput,
  waitForTerminal,
} from './helpers/execution-polling';
import { interactionToken } from './helpers/interaction-token';
import {
  createBook,
  createStubLlm,
  manualTriggerNode,
  saveChain,
  startManually,
  type ChainNode,
} from './helpers/sop-workflow';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';
import { connectWs, waitForEvent } from './helpers/ws';

/**
 * e2e: 고객 요청 승인이 대화로 돌아오는 흐름(NERV Task CLE-T-9DF775, 스펙 CLE-SOP-APPROVAL 「승인 대기」 · 「결정 턴」 ·
 * 「대화가 끝날 때」).
 *
 * 턴의 경우는 unit(`sop-approval.spec.ts`), 저장과 재개의 경우는 unit(`ai-turn-orchestrator.sop-approval.spec.ts` ·
 * `execution-engine.service.continuation.spec.ts`)이 덮는다. 여기서는 노드 · 결정 API · 재개 큐 · 실제 Postgres 를 이어
 * 고객의 확정부터 결정이 대화에 반영될 때까지 본다. 결정 API 의 권한과 409, 요청 행의 상태 전이는
 * `sop-approval-request*.e2e-spec.ts` 가 본다.
 *
 * e2e 의 LLM 스텁은 받은 글의 앞 200자를 되돌려준다. 개념의 이름을 답 모양의 JSON 으로 지으면 첫 메시지에서 그 개념을 고른
 * 답이 된다(`sop-inbox.e2e-spec.ts` 와 같은 방법). 그 뒤의 카드 응답과 결정에는 판단 호출이 없다. 실행할 도구는 쇼핑몰
 * 대신 워크플로우에 묶어서 자식 실행이 생겼는지로 실행 여부를 본다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const SCENARIO_TIMEOUT_MS = 90_000;
/** 유휴 회수는 매분 돈다. 다음 차례와 처리 시간을 더해 기다린다. */
const REAP_TIMEOUT_MS = 110_000;

const CUSTOMER_MESSAGE = '주문을 취소하고 싶어요';
const TOOL_WORKFLOW_LABEL = '주문 취소 접수';
const RECEIPT_NO = 'C-1';

const DEFINITION = {
  formatVersion: 1,
  ontology: {
    classes: [{ id: 'Topic', label: '주제', anchorable: true }],
    instances: [
      { id: 'cancel', classId: 'Topic', label: '{"primary":"cancel"}' },
    ],
    relations: [{ name: 'handledBy', traversable: true }],
    edges: [{ from: 'cancel', to: 'cancel_order', name: 'handledBy' }],
  },
  procedures: [
    {
      id: 'cancel_order',
      label: '주문 취소',
      entry: true,
      terminal: true,
      automation: 'approve',
      action: {
        toolId: 'order.cancel',
        type: 'create',
        params: {},
        idempotencyKey: [],
      },
      outputs: { 접수번호: '접수번호' },
    },
  ],
  tools: [
    {
      id: 'order.cancel',
      type: 'create',
      access: 'public',
      requiredRoles: [],
      input: {},
      output: { 접수번호: { kind: 'string' } },
      binding: {
        service: 'workflow',
        operation: TOOL_WORKFLOW_LABEL,
        params: {},
        output: { 접수번호: 'rendered' },
        responseExample: { rendered: RECEIPT_NO },
      },
    },
  ],
};

type Fields = Record<string, unknown>;

interface Card extends Fields {
  caseId: string;
  actionId: string;
  version: number;
  allowedDecisions?: string[];
}

interface ApprovalRow {
  id: string;
  node_execution_id: string;
  status: string;
  close_reason: string | null;
  result: string | null;
  applied_at: Date | null;
}

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** 담당자의 결정을 기다리는 대화 */
interface WaitingApproval {
  executionId: string;
  sopId: string;
  requestId: string;
}

describe('고객 요청 승인이 대화로 돌아온다 (e2e)', () => {
  let db: Client;
  let api: WorkspaceApi;
  /** WS 는 토큰의 활성 워크스페이스로 소유권을 본다 */
  let wsToken: string;
  let workspaceId: string;
  let bookId: string;
  /** manual_trigger → sop_agent */
  let workflowId: string;
  let sopId: string;

  const external = (executionId: string) => ({
    async interact(body: Fields): Promise<void> {
      const sent = await request(BASE_URL)
        .post(`/api/external/executions/${executionId}/interact`)
        .set('Authorization', `Bearer ${interactionToken(executionId)}`)
        .send({ nodeId: sopId, ...body });
      expect(sent.status).toBe(202);
    },
    async status(): Promise<Fields> {
      const res = await request(BASE_URL)
        .get(`/api/external/executions/${executionId}`)
        .set('Authorization', `Bearer ${interactionToken(executionId)}`);
      expect(res.status).toBe(200);
      return res.body.data as Fields;
    },
  });

  /** 고객이 받은 확인 카드. 카드가 하나가 아니면 실패한다. */
  async function cardOf(executionId: string): Promise<Card> {
    const { context } = (await external(executionId).status()) as {
      context: {
        nodeOutput: { conversationConfig: { pendingConfirmations: Card[] } };
      };
    };
    const cards = context.nodeOutput.conversationConfig.pendingConfirmations;
    expect(cards).toHaveLength(1);
    return cards[0];
  }

  async function approvalOf(executionId: string): Promise<ApprovalRow> {
    const r = await db.query<ApprovalRow>(
      `SELECT id, node_execution_id, status, close_reason, result, applied_at
         FROM sop_approval_request WHERE execution_id = $1`,
      [executionId],
    );
    expect(r.rows).toHaveLength(1);
    return r.rows[0];
  }

  /** 도구가 묶인 워크플로우의 실행. 비어 있으면 action 을 실행하지 않았다. */
  async function toolRuns(executionId: string): Promise<string[]> {
    const r = await db.query<{ status: string }>(
      'SELECT status FROM execution WHERE parent_execution_id = $1',
      [executionId],
    );
    return r.rows.map((row) => row.status);
  }

  async function finishedNode(
    executionId: string,
  ): Promise<{ port: string; cases: Fields[]; messages: ChatMessage[] }> {
    const r = await db.query<{
      output_data: {
        port: string;
        output: { result: { cases: Fields[]; messages: ChatMessage[] } };
      };
    }>(
      `SELECT output_data FROM node_execution
        WHERE execution_id = $1 AND node_id = $2 AND status = 'completed'`,
      [executionId, sopId],
    );
    expect(r.rows).toHaveLength(1);
    const { port, output } = r.rows[0].output_data;
    return {
      port,
      cases: output.result.cases,
      messages: output.result.messages,
    };
  }

  /** 입력을 기다리는 SOP 노드 실행과 그때까지의 대화 */
  async function waitingNode(executionId: string): Promise<{
    id: string;
    config: Fields;
    checkpoint: Fields & { messages: ChatMessage[] };
    thread: unknown;
  }> {
    const r = await db.query<{
      id: string;
      config: Fields;
      checkpoint: Fields & { messages: ChatMessage[] };
      thread: unknown;
    }>(
      `SELECT ne.id, ne.output_data->'config' AS config,
              ne.output_data->'_resumeCheckpoint' AS checkpoint,
              e.conversation_thread AS thread
         FROM node_execution ne JOIN execution e ON e.id = ne.execution_id
        WHERE ne.execution_id = $1 AND ne.node_id = $2
          AND ne.status = 'waiting_for_input'`,
      [executionId, sopId],
    );
    expect(r.rows).toHaveLength(1);
    return r.rows[0];
  }

  const decide = (requestId: string, body: Fields) =>
    api.post(
      `/api/procedure-books/${bookId}/approval-requests/${requestId}/decide`,
      body,
    );

  /** 고객이 주문 취소를 요청하고 카드에서 확정해 담당자의 결정을 기다린다. */
  async function waitForApproval(): Promise<WaitingApproval> {
    const executionId = await startManually(api, workflowId);
    await waitForInput(api, executionId);
    const customer = external(executionId);
    // 다시 기다리는 상태는 턴이 돌기 전에도 보이므로 턴이 끝난 추적을 기다린다
    await customer.interact({
      command: 'submit_message',
      message: CUSTOMER_MESSAGE,
    });
    await sopTraceIdsOf(db, executionId, 'turn_end', 1);
    await waitForInput(api, executionId);

    const card = await cardOf(executionId);
    expect(card.allowedDecisions).toBeUndefined();
    const { caseId, actionId, version } = card;
    await customer.interact({
      command: 'submit_form',
      data: { decision: 'confirm', caseId, actionId, version },
    });
    await sopTraceIdsOf(db, executionId, 'turn_end', 2);
    await waitForInput(api, executionId);
    const { id: requestId } = await approvalOf(executionId);
    return { executionId, sopId, requestId };
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('sop-approval'),
      db,
    );
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOPAPPROVALRETURN'),
    );
    api = createWorkspaceApi(BASE_URL, owner.accessToken, workspaceId);
    const switched = await request(BASE_URL)
      .post(`/api/auth/workspaces/${workspaceId}/switch`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send();
    expect(switched.status).toBe(200);
    wsToken = (switched.body.data as { accessToken: string }).accessToken;

    // 승인은 워크스페이스 기본 임베딩 설정을 쓴다. e2e 백엔드는 LLM 스텁 모드라 키는 쓰이지 않는다.
    const embedding = await api.post('/api/model-configs', {
      kind: 'embedding',
      provider: 'openai',
      name: uniqueName('approval-embed'),
      apiKey: 'stub-not-used',
      defaultModel: 'text-embedding-3-small',
      dimension: 3,
      isDefault: true,
    });
    expect(embedding.status).toBe(201);

    bookId = await createBook(api, 'approval-return-book');
    const bookUrl = `/api/procedure-books/${bookId}`;
    const book = await api.get(bookUrl);
    expect(book.status).toBe(200);
    const saved = await api.patch(bookUrl, {
      definition: DEFINITION,
      expectedRevision: (book.body.data as { draft: { revision: number } })
        .draft.revision,
    });
    expect(saved.status).toBe(200);
    const approved = await api.post(`${bookUrl}/approve`, {
      expectedRevision: (saved.body.data as { draft: { revision: number } })
        .draft.revision,
    });
    expect(approved.body.error ?? null).toBeNull();
    expect(approved.status).toBe(201);

    const receipt: ChainNode = {
      id: randomUUID(),
      type: 'template',
      category: 'presentation',
      label: 'Receipt',
      config: { template: RECEIPT_NO, outputFormat: 'text' },
    };
    const toolWorkflowId = await saveChain(api, 'approval-return-tool', [
      manualTriggerNode(),
      receipt,
    ]);
    const sop: ChainNode = {
      id: randomUUID(),
      type: 'sop_agent',
      category: 'ai',
      label: 'Support',
      config: {
        procedureBookId: bookId,
        llmConfigId: await createStubLlm(api, 'approval-return-llm'),
        workflows: { [TOOL_WORKFLOW_LABEL]: toolWorkflowId },
        approvalAction: 'wait',
        approvalTimeoutHours: 1,
      },
    };
    sopId = sop.id;
    workflowId = await saveChain(api, 'approval-return-wf', [
      manualTriggerNode(),
      sop,
    ]);
  }, 60_000);

  afterAll(async () => {
    if (db) await db.end();
  });

  it(
    '고객이 확정하면 담당자를 기다리고 승인하면 action 을 한 번 실행해 대화에서 알린다',
    async () => {
      const { executionId, requestId } = await waitForApproval();

      const waiting = await approvalOf(executionId);
      expect(waiting).toMatchObject({
        status: 'pending',
        result: null,
        applied_at: null,
      });
      expect((await cardOf(executionId)).allowedDecisions).toEqual(['cancel']);
      expect(await toolRuns(executionId)).toEqual([]);
      const listed = await api.get(
        `/api/procedure-books/${bookId}/approval-requests?approvalRequestId=${requestId}`,
      );
      expect(listed.status).toBe(200);
      expect(listed.body.data).toEqual([
        expect.objectContaining({ id: requestId, status: 'pending' }),
      ]);

      const { checkpoint } = await waitingNode(executionId);
      const decided = await decide(requestId, { decision: 'approve' });
      expect(decided.status).toBe(200);
      expect(await waitForTerminal(api, executionId)).toBe('completed');

      expect(await toolRuns(executionId)).toEqual(['completed']);
      expect(await approvalOf(executionId)).toMatchObject({
        id: requestId,
        status: 'approved',
        result: 'executed',
        applied_at: expect.any(Date),
      });
      const { port, cases, messages } = await finishedNode(executionId);
      expect(port).toBe('completed');
      expect(cases).toEqual([
        expect.objectContaining({
          status: 'done',
          approval: {
            approvalRequestId: requestId,
            status: 'approved',
            decidedAt: expect.any(String),
            result: 'executed',
          },
        }),
      ]);
      // 결정은 고객의 말이 아니라서 응답만 대화에 쌓인다.
      expect(messages).toEqual([
        ...checkpoint.messages,
        { role: 'assistant', content: expect.stringMatching(/./) },
      ]);
      // 고객이 읽는 상태에는 승인 기록이 없다.
      const publicStatus = await external(executionId).status();
      expect(publicStatus.status).toBe('completed');
      expect(JSON.stringify(publicStatus)).not.toContain(requestId);
    },
    SCENARIO_TIMEOUT_MS,
  );

  it(
    '거절하면 action 을 실행하지 않고 담당자가 적은 안내를 고객에게 보낸다',
    async () => {
      const { executionId, requestId } = await waitForApproval();
      const customerMessage = '이미 배송이 시작된 주문은 취소할 수 없어요.';

      const decided = await decide(requestId, {
        decision: 'reject',
        customerMessage,
      });
      expect(decided.status).toBe(200);
      expect(await waitForTerminal(api, executionId)).toBe('completed');

      expect(await toolRuns(executionId)).toEqual([]);
      expect(await approvalOf(executionId)).toMatchObject({
        status: 'rejected',
        result: null,
        applied_at: expect.any(Date),
      });
      const { cases, messages } = await finishedNode(executionId);
      expect(messages.at(-1)).toEqual({
        role: 'assistant',
        content: expect.stringContaining(customerMessage),
      });
      expect(cases).toEqual([
        expect.objectContaining({
          status: 'cancelled',
          approval: {
            approvalRequestId: requestId,
            status: 'rejected',
            decidedAt: expect.any(String),
          },
        }),
      ]);
    },
    SCENARIO_TIMEOUT_MS,
  );

  it(
    '기다리는 동안 대화가 끝나면 남은 요청을 닫고 그 뒤의 결정은 받지 않는다',
    async () => {
      const { executionId, requestId } = await waitForApproval();

      await external(executionId).interact({ command: 'end_conversation' });
      expect(await waitForTerminal(api, executionId)).toBe('completed');

      expect(await approvalOf(executionId)).toMatchObject({
        status: 'closed',
        close_reason: 'session_ended',
      });
      const { port, cases } = await finishedNode(executionId);
      expect(port).toBe('user_ended');
      expect(cases).toEqual([
        expect.objectContaining({
          status: 'awaiting_approval',
          approval: expect.objectContaining({
            approvalRequestId: requestId,
            status: 'closed',
          }),
        }),
      ]);

      const late = await decide(requestId, { decision: 'approve' });
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('SOP_APPROVAL_NOT_PENDING');
      expect(await toolRuns(executionId)).toEqual([]);
    },
    SCENARIO_TIMEOUT_MS,
  );

  it(
    '실행한 뒤 응답 작성이 실패한 결정 턴을 재시도하면 action 을 다시 실행하지 않고 결과를 알린다',
    async () => {
      const { executionId, requestId } = await waitForApproval();
      const waiting = await waitingNode(executionId);
      expect((await decide(requestId, { decision: 'approve' })).status).toBe(
        200,
      );
      expect(await waitForTerminal(api, executionId)).toBe('completed');
      const applied = await approvalOf(executionId);
      expect(applied).toMatchObject({ status: 'approved', result: 'executed' });

      // LLM 스텁은 실패하지 못한다. 결정은 반영된 채로 두고 노드와 실행만 응답 작성이 실패한 때의 상태로 되돌린다.
      const { messages } = waiting.checkpoint;
      await db.query(
        `UPDATE node_execution SET status = 'failed', output_data = $2::jsonb WHERE id = $1`,
        [
          waiting.id,
          JSON.stringify({
            config: waiting.config,
            output: {
              error: {
                code: 'LLM_CALL_FAILED',
                message: 'Service Unavailable',
                details: { retryable: true },
              },
              result: { messages, endReason: 'error' },
            },
            _retryState: {
              ...waiting.checkpoint,
              approval: { approvalRequestId: requestId },
              expiresAt: new Date(Date.now() + 600_000).toISOString(),
            },
            port: 'error',
            status: 'ended',
          }),
        ],
      );
      await db.query(
        `UPDATE execution SET status = 'failed', conversation_thread = $2::jsonb WHERE id = $1`,
        [executionId, JSON.stringify(waiting.thread)],
      );
      // 재시도하기 전에 한 번 읽는다. 아래 조회에는 재시도한 뒤의 상태가 나와야 한다.
      expect(await executionStatus(executionId)).toBe('failed');

      const socket = await connectWs(BASE_URL, wsToken);
      try {
        const ack = waitForEvent<Fields>(
          socket,
          'execution.retry_last_turn.ack',
        );
        socket.emit('execution.retry_last_turn', {
          executionId,
          nodeExecutionId: waiting.id,
        });
        expect(await ack).toMatchObject({ success: true });
      } finally {
        socket.close();
      }
      await pollUntil(
        async () =>
          (await executionStatus(executionId)) === 'completed'
            ? true
            : undefined,
        SCENARIO_TIMEOUT_MS / 2,
        () => `재시도한 실행이 끝나지 않았다 (${executionId})`,
      );

      expect(await toolRuns(executionId)).toEqual(['completed']);
      const settled = await approvalOf(executionId);
      expect(settled).toMatchObject({ status: 'approved', result: 'executed' });
      const finished = await finishedNode(executionId);
      expect(finished.port).toBe('completed');
      expect(finished.cases).toEqual([
        expect.objectContaining({
          status: 'done',
          approval: expect.objectContaining({
            approvalRequestId: requestId,
            result: 'executed',
          }),
        }),
      ]);
      expect(finished.messages).toEqual([
        ...messages,
        { role: 'assistant', content: expect.stringMatching(/./) },
      ]);
    },
    SCENARIO_TIMEOUT_MS,
  );

  it(
    '웹채팅 토큰이 만료돼도 담당자를 기다리는 대화는 회수되지 않고 나중에 온 결정을 반영한다',
    async () => {
      const { executionId, requestId } = await waitForApproval();
      // 승인 요청이 없는 대기를 함께 만료시킨다. 이쪽이 회수되어야 같은 차례에 앞의 대화를 남겨 두었다고 볼 수 있다.
      const idleId = await startManually(api, workflowId);
      await waitForInput(api, idleId);
      await expireWebchat(executionId);
      await expireWebchat(idleId);

      await pollUntil(
        async () =>
          (await executionStatus(idleId)) === 'cancelled' ? true : undefined,
        REAP_TIMEOUT_MS,
        () => `유휴 회수가 돌지 않았다 (${idleId})`,
      );
      expect(await executionStatus(executionId)).toBe('waiting_for_input');
      expect((await approvalOf(executionId)).status).toBe('pending');

      expect((await decide(requestId, { decision: 'approve' })).status).toBe(
        200,
      );
      expect(await waitForTerminal(api, executionId)).toBe('completed');
      expect(await toolRuns(executionId)).toEqual(['completed']);
    },
    REAP_TIMEOUT_MS + SCENARIO_TIMEOUT_MS,
  );

  async function executionStatus(executionId: string): Promise<string> {
    const res = await api.get(`/api/executions/${executionId}`);
    expect(res.status).toBe(200);
    return (res.body as { data: { status: string } }).data.status;
  }

  /** 수동으로 시작한 실행을 익명 웹채팅에서 시작한 것으로 바꾸고 두 시간 전에 만료된 토큰을 붙인다. */
  async function expireWebchat(executionId: string): Promise<void> {
    const triggerId = randomUUID();
    await db.query(
      `INSERT INTO trigger (id, workspace_id, workflow_id, type, name, auth_config_id, config, is_active)
       VALUES ($1, $2, $3, 'webhook', $4, NULL, '{}'::jsonb, true)`,
      [triggerId, workspaceId, workflowId, uniqueName('approval-widget')],
    );
    await db.query('UPDATE execution SET trigger_id = $2 WHERE id = $1', [
      executionId,
      triggerId,
    ]);
    await db.query(
      `INSERT INTO execution_token (jti, execution_id, issued_at, exp_at)
       VALUES ($1, $2, NOW() - INTERVAL '3 hours', NOW() - INTERVAL '2 hours')`,
      [randomUUID(), executionId],
    );
  }
});
