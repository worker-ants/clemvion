import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { Client, escapeLiteral } from 'pg';
import type { Socket } from 'socket.io-client';
import request from 'supertest';

import { createTeamWorkspace, registerAndLogin } from './helpers/auth';
import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import {
  sopTraceIdsOf,
  waitForInput,
  waitForTerminal,
} from './helpers/execution-polling';
import { interactionToken } from './helpers/interaction-token';
import {
  createApprovedBook,
  createBook,
  createStubLlm,
  insertApprovedVersion,
  manualTriggerNode,
  ROUTABLE_COMPILED,
  saveChain,
  startManually,
  type ChainNode,
} from './helpers/sop-workflow';
import { createWorkspaceApi, type WorkspaceApi } from './helpers/workspace-api';
import { connectWs, waitForEvent, type SubscribedAck } from './helpers/ws';

/**
 * e2e: SOP 에이전트의 범위 밖 문의 넘기기와 고객 메시지 이어받기(NERV Task `CLE-T-HBTKJ5` · `CLE-T-T9HFR3`, 스펙
 * CLE-NODE-SOP-CARRY · CLE-NODE-AGENT-CARRY · CLE-SOP-TURN-CASE 「범위 밖 문의」).
 *
 * 이어받는 조건과 턴 결과의 경우는 unit(`customer-message-carry.spec.ts` · `ai-agent.carry.spec.ts` ·
 * `sop-out-of-scope.spec.ts` · `execution-engine.service.first-turn.spec.ts`)이 덮는다. 여기서는 실제 Postgres · 큐 ·
 * 재수화를 거친 여러 노드의 흐름을 본다.
 *
 * - 유저 가이드가 권하는 순환(범위 밖 포트 → 단일 턴 AI 에이전트 → 템플릿 → 같은 SOP 에이전트)이 되풀이해서 돌고 이미 답한
 *   메시지를 다시 처리하지 않는다. 다시 기다리는 이벤트의 대화 기록에 AI 에이전트의 답이 있다(웹채팅 위젯이 이것으로 그린다).
 * - SOP 에이전트가 넘긴 메시지로 다음 SOP 에이전트가 기다리지 않고 첫 턴을 돈다. 서로 이은 두 노드는 고객 메시지 없이 돌지 않는다.
 * - 두 설정이 꺼져 있으면 넘기지도 이어받지도 않는다.
 * - 이어받은 첫 턴의 실패와 크래시 재구동
 * - 멀티턴 AI 에이전트도 SOP 에이전트가 넘긴 메시지로 첫 턴을 돈다. 설정을 껐거나 다른 노드가 이미 답했으면 기다린다. 첫 턴의
 *   취소 · 재시도 · 크래시 재구동도 본다.
 *
 * e2e 의 LLM 스텁은 받은 글의 앞 200자를 되돌려준다. 보통 이름의 개념만 있으면 개념 분류의 답이 형식 위반이라 턴이 「해당
 * 없음」으로 끝난다. 그래서 어떤 메시지든 범위 밖 문의가 된다. 개념 이름을 답 모양의 JSON 으로 지으면 앞 대화가 없는 첫
 * 메시지에서만 그 개념을 고른 답이 된다(`sop-inbox.e2e-spec.ts` 와 같은 방법).
 *
 * 스텁으로 확인하지 못하는 것: AI 에이전트 멀티턴의 조건 포트(스텁은 도구 호출을 만들지 않는다)와 다시 시도할 수 있는 LLM
 * 에러. 둘은 `execution-engine.service.first-turn.spec.ts` 가 본다. 재시도는 에러로 끝난 턴이 저장하는 값을 직접 넣고 그 뒤를
 * 본다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const SCENARIO_TIMEOUT_MS = 90_000;

/** runner 의 auth 분류 고정 안내(CLE-NODE-SOP-EXEC 「에러 코드」) */
const AUTH_GUIDANCE =
  '상담 설정에 문제가 있어 답하지 못했습니다. 담당자에게 알려 주세요.';

/** 스텁이 후보 목록을 되돌려주면 자기 자신을 고른 답이 되는 개념 하나. 이 개념에 이어진 절차는 없다. */
const ANSWERING_COMPILED = {
  ...ROUTABLE_COMPILED,
  concepts: [
    {
      id: 'refund',
      label: '{"primary":"refund"}',
      guides: [],
      system: false,
    },
  ],
};

type Fields = Record<string, unknown>;

interface NodeRow {
  id: string;
  status: string;
  output_data: Fields & {
    port?: string;
    output?: { result?: Fields; error?: Fields; rendered?: string };
  };
  error: { message?: string } | null;
}

interface ThreadTurn {
  source: string;
  nodeType?: string;
  text: string;
}

describe('SOP 에이전트 대화 넘기기 (e2e)', () => {
  let db: Client;
  let api: WorkspaceApi;
  let ownerId: string;
  let workspaceId: string;
  let wsToken: string;
  let llmConfigId: string;
  /** 어떤 메시지든 범위 밖 문의가 되는 절차집 */
  let bookId: string;

  const sopNode = (label: string, config: Fields = {}): ChainNode => ({
    id: randomUUID(),
    type: 'sop_agent',
    category: 'ai',
    label,
    config: { procedureBookId: bookId, llmConfigId, ...config },
  });
  const templateNode = (label: string, template: string): ChainNode => ({
    id: randomUUID(),
    type: 'template',
    category: 'presentation',
    label,
    config: { template, outputFormat: 'text' },
  });

  async function start(
    nodes: ChainNode[],
    options: Parameters<typeof saveChain>[3],
  ): Promise<string> {
    const workflowId = await saveChain(
      api,
      'sop-handover-wf',
      [manualTriggerNode(), ...nodes],
      { isActive: false, ...options },
    );
    const executionId = await startManually(api, workflowId);
    await waitForInput(api, executionId);
    return executionId;
  }

  async function interact(executionId: string, body: Fields): Promise<void> {
    const sent = await request(BASE_URL)
      .post(`/api/external/executions/${executionId}/interact`)
      .set('Authorization', `Bearer ${interactionToken(executionId)}`)
      .send(body);
    expect(sent.status).toBe(202);
  }

  const send = (executionId: string, node: ChainNode, message: string) =>
    interact(executionId, {
      command: 'submit_message',
      nodeId: node.id,
      message,
    });

  /** 메시지를 보내고 실행 전체에서 끝난 턴이 `turns` 개가 되어 다시 기다릴 때까지 기다린다. */
  async function say(
    executionId: string,
    node: ChainNode,
    message: string,
    turns: number,
  ): Promise<void> {
    await send(executionId, node, message);
    // 다시 기다리는 상태는 턴이 돌기 전에도 보이므로 턴이 끝난 추적을 기다린다
    await sopTraceIdsOf(db, executionId, 'turn_end', turns);
    await waitForInput(api, executionId);
  }

  async function rowsOf(
    executionId: string,
    node: ChainNode,
  ): Promise<NodeRow[]> {
    const r = await db.query<NodeRow>(
      `SELECT id, status, output_data, error FROM node_execution
        WHERE execution_id = $1 AND node_id = $2 ORDER BY started_at, id`,
      [executionId, node.id],
    );
    return r.rows;
  }
  const statusesOf = async (executionId: string, node: ChainNode) =>
    (await rowsOf(executionId, node)).map((row) => row.status);
  const resultOf = (row: NodeRow | undefined): Fields =>
    row?.output_data.output?.result ?? {};

  async function threadOf(executionId: string): Promise<ThreadTurn[]> {
    const r = await db.query<{
      conversation_thread: { turns?: ThreadTurn[] } | null;
    }>('SELECT conversation_thread FROM execution WHERE id = $1', [
      executionId,
    ]);
    return r.rows[0]?.conversation_thread?.turns ?? [];
  }
  const customerTexts = (turns: ThreadTurn[]) =>
    turns.filter((turn) => turn.source === 'ai_user').map((turn) => turn.text);

  /** 노드가 시작한 턴 수. 턴이 끝날 때 한 번에 저장된다. */
  async function startedTurns(
    executionId: string,
    node: ChainNode,
  ): Promise<number> {
    const r = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM sop_trace_event
        WHERE execution_id = $1 AND node_id = $2 AND type = 'turn_start'`,
      [executionId, node.id],
    );
    return r.rows[0].n;
  }

  /** 실행 채널을 구독하고 `run` 이 끝날 때까지 받은 이벤트를 모은다. */
  async function withEvents<T>(
    executionId: string,
    run: (socket: Socket) => Promise<T>,
  ): Promise<{ value: T; events: { name: string; payload: Fields }[] }> {
    const socket = await connectWs(BASE_URL, wsToken);
    try {
      const channel = `execution:${executionId}`;
      const subscribed = waitForEvent<SubscribedAck>(socket, 'subscribed');
      socket.emit('subscribe', { channel });
      expect(await subscribed).toEqual({ success: true, channel });
      const events: { name: string; payload: Fields }[] = [];
      socket.onAny((name: string, payload: Fields) =>
        events.push({ name, payload }),
      );
      return { value: await run(socket), events };
    } finally {
      socket.close();
    }
  }

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    const owner = await registerAndLogin(
      BASE_URL,
      uniqueEmail('sop-handover'),
      db,
    );
    ownerId = owner.userId;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOPHANDOVER'),
    );
    api = createWorkspaceApi(BASE_URL, owner.accessToken, workspaceId);
    // WS 는 토큰의 활성 워크스페이스로 소유권을 본다. 팀 워크스페이스로 전환한 토큰으로 붙는다.
    const switched = await request(BASE_URL)
      .post(`/api/auth/workspaces/${workspaceId}/switch`)
      .set('Authorization', `Bearer ${owner.accessToken}`)
      .send();
    expect(switched.status).toBe(200);
    wsToken = (switched.body.data as { accessToken: string }).accessToken;
    llmConfigId = await createStubLlm(api, 'sop-handover-llm');
    bookId = await createApprovedBook(api, db, {
      namePrefix: 'sop-handover-book',
      approvedBy: ownerId,
    });
  }, 60_000);

  afterAll(async () => {
    if (db) await db.end();
  });

  it(
    '범위 밖 문의를 단일 턴 AI 에이전트가 답하고 돌아오면 답한 메시지를 다시 처리하지 않고 기다린다. 되풀이해도 같다',
    async () => {
      const sop = sopNode('Support', {
        outOfScopePort: true,
        carryOverMessage: true,
      });
      const answer: ChainNode = {
        id: randomUUID(),
        type: 'ai_agent',
        category: 'ai',
        label: 'Answer',
        config: {
          mode: 'single_turn',
          llmConfigId,
          systemPrompt: 'Answer the customer.',
          userPrompt: '{{ $node["Support"].output.result.customerMessage }}',
        },
      };
      const show = templateNode(
        'Show',
        '{{ $node["Answer"].output.result.response }}',
      );
      const executionId = await start([sop, answer, show], {
        ports: { 1: 'out_of_scope' },
        extraEdges: [{ from: 3, to: 1 }],
      });

      // 처음 받은 범위 밖 문의에는 되묻는다.
      await say(executionId, sop, '오늘 날씨 어때요', 1);
      expect(await statusesOf(executionId, sop)).toEqual(['waiting_for_input']);
      expect(await rowsOf(executionId, answer)).toEqual([]);

      // 이어서 또 오면 답하지 않고 나간다. 다른 노드가 답한 뒤 다시 기다린다.
      const { value: waiting } = await withEvents(
        executionId,
        async (socket) => {
          const waitingAgain = waitForEvent<Fields>(
            socket,
            'execution.waiting_for_input',
          );
          await send(executionId, sop, '우산이 필요할까요');
          return waitingAgain;
        },
      );
      await waitForInput(api, executionId);

      const [first, second] = await rowsOf(executionId, sop);
      expect(first.status).toBe('completed');
      expect(first.output_data.port).toBe('out_of_scope');
      const customerMessage = '오늘 날씨 어때요\n우산이 필요할까요';
      expect(resultOf(first)).toMatchObject({
        endReason: 'out_of_scope',
        message: '',
        customerMessage,
        turnCount: 2,
        cases: [],
      });
      const response = `[stub] received: ${customerMessage}`;
      const [answered] = await rowsOf(executionId, answer);
      expect(resultOf(answered).response).toBe(response);
      const [shown] = await rowsOf(executionId, show);
      expect(shown.output_data.output?.rendered).toBe(response);

      // 이미 답한 메시지로 턴을 돌리지 않는다.
      expect(second.status).toBe('waiting_for_input');
      expect(resultOf(second)).toMatchObject({ turnCount: 0, messages: [] });
      expect(await startedTurns(executionId, sop)).toBe(2);

      // 웹채팅은 이 이벤트의 대화 기록으로 화면을 그린다. AI 에이전트의 답이 들어 있어야 고객이 볼 수 있다.
      expect(waiting).toMatchObject({ waitingNodeId: sop.id });
      const shownTurns =
        (waiting.conversationThread as { turns?: ThreadTurn[] }).turns ?? [];
      expect(
        shownTurns
          .filter((turn) => turn.nodeType === 'ai_agent')
          .map((turn) => [turn.source, turn.text]),
      ).toEqual([
        ['ai_user', customerMessage],
        ['ai_assistant', response],
      ]);

      // 다시 두 번 이어지면 그 두 메시지만 넘긴다.
      await say(executionId, sop, '점심 메뉴 추천해 주세요', 3);
      expect(await rowsOf(executionId, answer)).toHaveLength(1);
      await say(executionId, sop, '매운 음식이 좋아요', 4);
      await sopTraceIdsOf(db, executionId, 'node_end', 2);
      await waitForInput(api, executionId);
      const sopRows = await rowsOf(executionId, sop);
      expect(sopRows.map((row) => row.status)).toEqual([
        'completed',
        'completed',
        'waiting_for_input',
      ]);
      expect(resultOf(sopRows[1]).customerMessage).toBe(
        '점심 메뉴 추천해 주세요\n매운 음식이 좋아요',
      );
      expect(await statusesOf(executionId, answer)).toEqual([
        'completed',
        'completed',
      ]);
      expect(await startedTurns(executionId, sop)).toBe(4);
    },
    SCENARIO_TIMEOUT_MS,
  );

  it(
    'SOP 에이전트가 넘긴 메시지로 다음 SOP 에이전트가 기다리지 않고 첫 턴을 돈다',
    async () => {
      const answeringBookId = await createBook(api, 'sop-handover-refund');
      await insertApprovedVersion(db, {
        bookId: answeringBookId,
        approvedBy: ownerId,
        compiled: ANSWERING_COMPILED,
      });
      const first = sopNode('First', { outOfScopePort: true });
      const second = sopNode('Second', {
        carryOverMessage: true,
        procedureBookId: answeringBookId,
      });
      const executionId = await start([first, second], {
        ports: { 1: 'out_of_scope' },
      });
      await say(executionId, first, '신발을 샀어요', 1);

      const { events } = await withEvents(executionId, async (socket) => {
        const waiting = waitForEvent(socket, 'execution.waiting_for_input');
        await send(executionId, first, '돈을 돌려받고 싶어요');
        return waiting;
      });
      await waitForInput(api, executionId);

      // 다음 노드의 첫 턴은 합친 글로 돌았고 자기 절차집의 개념을 찾았다.
      const carriedText = '신발을 샀어요\n돈을 돌려받고 싶어요';
      const [row] = await rowsOf(executionId, second);
      expect(row.status).toBe('waiting_for_input');
      expect(resultOf(row)).toMatchObject({ turnCount: 1 });
      expect(resultOf(row).messages).toEqual([
        { role: 'user', content: carriedText },
        { role: 'assistant', content: resultOf(row).message },
      ]);
      expect(resultOf(row).message).not.toBe('');
      const traced = await db.query<{ type: string; data: Fields }>(
        `SELECT type, data FROM sop_trace_event
          WHERE execution_id = $1 AND node_id = $2 AND type IN ('case', 'unmatched')
          ORDER BY id`,
        [executionId, second.id],
      );
      const dataOf = (type: string) =>
        traced.rows.filter((row) => row.type === type).map((row) => row.data);
      expect(dataOf('case')).toContainEqual(
        expect.objectContaining({ concept: 'refund' }),
      );
      expect(dataOf('unmatched')).toEqual([{ kind: 'procedure' }]);

      // 고객 메시지는 대화 기록과 이벤트에 한 번씩만 있다. 나가는 턴에는
      // 응답 이벤트가 없고 입력 대기는 다음 노드의 응답 뒤에 한 번 온다.
      expect(customerTexts(await threadOf(executionId))).toEqual([
        '신발을 샀어요',
        '돈을 돌려받고 싶어요',
      ]);
      const conversationEvents = events
        .filter(({ name }) =>
          [
            'execution.user_message',
            'execution.ai_message',
            'execution.waiting_for_input',
          ].includes(name),
        )
        .map(({ name, payload }) => [
          name,
          payload.nodeId ?? payload.waitingNodeId,
        ]);
      expect(conversationEvents).toEqual([
        ['execution.user_message', first.id],
        ['execution.ai_message', second.id],
        ['execution.waiting_for_input', second.id],
      ]);

      // 이어받은 메시지는 노드가 끝날 때 출력에 남는다.
      expect(resultOf(row)).not.toHaveProperty('carriedMessage');
      await interact(executionId, {
        command: 'end_conversation',
        nodeId: second.id,
      });
      expect(await waitForTerminal(api, executionId)).toBe('completed');
      const [ended] = await rowsOf(executionId, second);
      expect(resultOf(ended).carriedMessage).toMatchObject({
        text: '돈을 돌려받고 싶어요',
      });
    },
    SCENARIO_TIMEOUT_MS,
  );

  it(
    '서로 넘기는 두 SOP 에이전트는 고객이 새로 적을 때마다 한 번만 넘어간다',
    async () => {
      const both = { outOfScopePort: true, carryOverMessage: true };
      const first = sopNode('First', both);
      const second = sopNode('Second', both);
      const executionId = await start([first, second], {
        ports: { 1: 'out_of_scope' },
        extraEdges: [{ from: 2, port: 'out_of_scope', to: 1 }],
      });

      await say(executionId, first, '첫째', 1);
      // 넘긴 턴과 이어받은 첫 턴까지 셋이다. 이어받은 노드는 되묻고 기다린다.
      await say(executionId, first, '둘째', 3);
      expect(await statusesOf(executionId, first)).toEqual(['completed']);
      expect(await statusesOf(executionId, second)).toEqual([
        'waiting_for_input',
      ]);

      await say(executionId, second, '셋째', 5);
      expect(await statusesOf(executionId, second)).toEqual(['completed']);
      const firstRows = await rowsOf(executionId, first);
      expect(firstRows.map((row) => row.status)).toEqual([
        'completed',
        'waiting_for_input',
      ]);
      expect(resultOf(firstRows[1])).toMatchObject({
        turnCount: 1,
        messages: [
          { role: 'user', content: '첫째\n둘째\n셋째' },
          expect.objectContaining({ role: 'assistant' }),
        ],
      });
      expect(await startedTurns(executionId, first)).toBe(3);
      expect(await startedTurns(executionId, second)).toBe(2);
      expect(customerTexts(await threadOf(executionId))).toEqual([
        '첫째',
        '둘째',
        '셋째',
      ]);
    },
    SCENARIO_TIMEOUT_MS,
  );

  it(
    '범위 밖 포트를 켜지 않으면 연결선이 있어도 계속 되묻는다',
    async () => {
      const sop = sopNode('Support');
      const show = templateNode('Show', 'never');
      const executionId = await start([sop, show], {
        ports: { 1: 'out_of_scope' },
      });
      for (const [i, message] of ['하나', '둘', '셋'].entries()) {
        await say(executionId, sop, message, i + 1);
      }
      const rows = await rowsOf(executionId, sop);
      expect(rows.map((row) => row.status)).toEqual(['waiting_for_input']);
      expect(resultOf(rows[0])).toMatchObject({ turnCount: 3 });
      expect(resultOf(rows[0])).not.toHaveProperty('customerMessage');
      expect(await rowsOf(executionId, show)).toEqual([]);
    },
    SCENARIO_TIMEOUT_MS,
  );

  it(
    '이어받기를 켜지 않으면 앞 노드가 넘긴 메시지가 있어도 고객이 다시 적기를 기다린다',
    async () => {
      const first = sopNode('First', { outOfScopePort: true });
      const second = sopNode('Second');
      const executionId = await start([first, second], {
        ports: { 1: 'out_of_scope' },
      });
      await say(executionId, first, '첫째', 1);
      await say(executionId, first, '둘째', 2);
      await sopTraceIdsOf(db, executionId, 'node_end', 1);
      await waitForInput(api, executionId);

      const [waiting] = await rowsOf(executionId, second);
      expect(waiting.status).toBe('waiting_for_input');
      expect(resultOf(waiting)).toMatchObject({ turnCount: 0, messages: [] });
      expect(await startedTurns(executionId, second)).toBe(0);

      await say(executionId, second, '셋째', 3);
      const [answered] = await rowsOf(executionId, second);
      expect(resultOf(answered)).toMatchObject({
        turnCount: 1,
        messages: [
          { role: 'user', content: '셋째' },
          expect.objectContaining({ role: 'assistant' }),
        ],
      });
    },
    SCENARIO_TIMEOUT_MS,
  );

  it(
    '이어받은 첫 턴의 LLM 호출이 실패하면 error 포트에 연결선이 있어도 실행을 failed 로 끝낸다',
    async () => {
      // 둘째 노드만 쓰는 모델 설정이다. 첫 노드가 기다리는 동안 지워 이어받은 턴의 설정 조회를 실패하게 한다.
      const goneLlmId = await createStubLlm(api, 'sop-handover-gone');
      const first = sopNode('First', { outOfScopePort: true });
      const second = sopNode('Second', {
        carryOverMessage: true,
        llmConfigId: goneLlmId,
      });
      const onError = templateNode('OnError', 'never');
      const executionId = await start([first, second, onError], {
        ports: { 1: 'out_of_scope', 2: 'error' },
      });
      await say(executionId, first, '첫째', 1);
      expect((await api.delete(`/api/model-configs/${goneLlmId}`)).status).toBe(
        204,
      );
      await send(executionId, first, '둘째');
      expect(await waitForTerminal(api, executionId)).toBe('failed');

      const [failed] = await rowsOf(executionId, second);
      expect(failed.status).toBe('failed');
      expect(failed.output_data.port).toBe('error');
      expect(failed.output_data.output?.error).toMatchObject({
        code: 'LLM_CALL_FAILED',
        details: { llmErrorClass: 'auth', retryable: false },
      });
      expect(resultOf(failed)).toMatchObject({
        endReason: 'error',
        message: AUTH_GUIDANCE,
        messages: [
          { role: 'user', content: '첫째\n둘째' },
          { role: 'assistant', content: AUTH_GUIDANCE },
        ],
      });
      expect(await rowsOf(executionId, onError)).toEqual([]);
      expect(customerTexts(await threadOf(executionId))).toEqual([
        '첫째',
        '둘째',
      ]);
    },
    SCENARIO_TIMEOUT_MS,
  );

  it(
    '이어받은 첫 턴 도중 서버가 죽으면 부팅 복구가 같은 메시지로 한 번 더 돌린다',
    async () => {
      const first = sopNode('First', { outOfScopePort: true });
      const second = sopNode('Second', { carryOverMessage: true });
      const executionId = await start([first, second], {
        ports: { 1: 'out_of_scope' },
      });
      await say(executionId, first, '첫째', 1);

      // 둘째 노드의 추적 저장을 붙잡아 첫 턴을 끝나지 않게 한 뒤 그때 저장된 상태를 읽는다.
      const crashed = await holdTraceWritesOf(second, async () => {
        await send(executionId, first, '둘째');
        return readRunningTurn(executionId, second);
      });
      // 붙잡지 않은 뒤에는 턴이 끝난다. 워커가 일을 마친 다음 죽은 때의 상태로 되돌린다.
      await sopTraceIdsOf(db, executionId, 'turn_end', 3);
      await waitForInput(api, executionId);
      await db.query(
        'DELETE FROM sop_trace_event WHERE execution_id = $1 AND node_id = $2',
        [executionId, second.id],
      );
      await recoverFrom(executionId, crashed);
      await sopTraceIdsOf(db, executionId, 'turn_end', 3);
      await waitForInput(api, executionId);

      // 죽은 행은 실패로 닫고 새 행이 같은 메시지로 그 턴을 다시 돌았다. 앞 노드는 다시 돌지 않는다.
      const rows = await rowsOf(executionId, second);
      expect(rows.map((row) => [row.id === crashed.id, row.status])).toEqual([
        [true, 'failed'],
        [false, 'waiting_for_input'],
      ]);
      expect(rows[0].error?.message).toContain('crash re-drive');
      expect(resultOf(rows[1])).toMatchObject({
        turnCount: 1,
        messages: [
          { role: 'user', content: '첫째\n둘째' },
          expect.objectContaining({ role: 'assistant' }),
        ],
      });
      expect(await statusesOf(executionId, first)).toEqual(['completed']);
      expect(await startedTurns(executionId, second)).toBe(1);
      expect(customerTexts(await threadOf(executionId))).toEqual([
        '첫째',
        '둘째',
      ]);

      // 다시 들어간 대기는 새 메시지를 받는다.
      await say(executionId, second, '셋째', 4);
      const [, next] = await rowsOf(executionId, second);
      expect(resultOf(next)).toMatchObject({ turnCount: 2 });
    },
    SCENARIO_TIMEOUT_MS,
  );

  describe('멀티턴 AI 에이전트가 SOP 에이전트의 메시지를 이어받는다', () => {
    const ASKED = '신발을 샀어요';
    const SENT = '돈을 돌려받고 싶어요';
    const CARRIED = `${ASKED}\n${SENT}`;
    const ANSWER = `[stub] received: ${CARRIED}`;
    /** 스텁이 이 표시로 시작하는 글에는 늦게 답한다. 답에는 표시를 싣지 않는다. */
    const DELAY = '__e2e_delay_ms:3000 ';

    const agentNode = (config: Fields = {}): ChainNode => ({
      id: randomUUID(),
      type: 'ai_agent',
      category: 'ai',
      label: 'Agent',
      config: {
        mode: 'multi_turn',
        llmConfigId,
        systemPrompt: 'Answer the customer.',
        carryOverMessage: true,
        ...config,
      },
    });

    /** 노드의 행이 `accepts` 를 만족할 때까지 기다린다. */
    async function rowsWhen(
      executionId: string,
      node: ChainNode,
      accepts: (rows: NodeRow[]) => boolean,
    ): Promise<NodeRow[]> {
      const deadline = Date.now() + 20_000;
      for (;;) {
        const rows = await rowsOf(executionId, node);
        if (accepts(rows)) return rows;
        if (Date.now() > deadline)
          throw new Error(
            `${node.label} 이 기다린 상태가 되지 않았다: ${rows.map((row) => row.status).join()}`,
          );
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    /** 노드 행이 `turns` 번째 턴까지 답하고 다시 기다리는 상태가 될 때까지 기다린다. */
    async function answeredRow(
      executionId: string,
      node: ChainNode,
      turns: number,
    ): Promise<NodeRow> {
      const rows = await rowsWhen(executionId, node, (found) => {
        const last = found.at(-1);
        return (
          last?.status === 'waiting_for_input' &&
          resultOf(last).turnCount === turns
        );
      });
      return rows.at(-1)!;
    }

    /** 노드가 `turns` 번째 턴까지 답하고 실행도 다시 기다릴 때까지 기다린다. */
    async function answered(
      executionId: string,
      node: ChainNode,
      turns: number,
    ): Promise<NodeRow> {
      const row = await answeredRow(executionId, node, turns);
      await waitForInput(api, executionId);
      return row;
    }

    /** SOP 에이전트가 두 메시지를 받고 `nodes` 의 첫 노드로 넘긴다. 넘긴 뒤는 기다리지 않는다. */
    async function handOver(
      nodes: ChainNode[],
      options: Parameters<typeof saveChain>[3] = {},
      asked = ASKED,
    ): Promise<{ executionId: string; first: ChainNode }> {
      const first = sopNode('First', { outOfScopePort: true });
      const executionId = await start([first, ...nodes], {
        ...options,
        ports: { 1: 'out_of_scope', ...options.ports },
      });
      await say(executionId, first, asked, 1);
      await send(executionId, first, SENT);
      return { executionId, first };
    }

    /** 답을 늦춰 첫 턴이 도는 동안의 상태를 읽는다. */
    async function handOverSlowly(agent: ChainNode) {
      const { executionId, first } = await handOver(
        [agent],
        {},
        `${DELAY}${ASKED}`,
      );
      return {
        executionId,
        first,
        running: await readRunningTurn(executionId, agent),
      };
    }

    it(
      '고객이 다시 적지 않아도 답하고 다음 메시지를 기다린다',
      async () => {
        const agent = agentNode({ contextScope: 'thread' });
        const first = sopNode('First', { outOfScopePort: true });
        const executionId = await start([first, agent], {
          ports: { 1: 'out_of_scope' },
        });
        await say(executionId, first, ASKED, 1);

        const { events } = await withEvents(executionId, async (socket) => {
          const waiting = waitForEvent(socket, 'execution.waiting_for_input');
          await send(executionId, first, SENT);
          return waiting;
        });
        const row = await answered(executionId, agent, 1);

        expect(resultOf(row).message).toBe(ANSWER);
        expect(resultOf(row)).not.toHaveProperty('carriedMessage');
        const messages = resultOf(row).messages as {
          role: string;
          content: string;
          source?: string;
        }[];
        // 대화 맥락으로 주입한 앞 대화에는 SOP 에이전트의 되묻는 말만 있다. 고객의 글은 이어받은 첫 메시지에 한 번 들어간다.
        const injected = messages.filter(({ source }) => source === 'injected');
        expect(injected.map(({ role }) => role)).toEqual(['assistant']);
        expect(
          messages
            .filter(({ role, source }) => role !== 'system' && !source)
            .map(({ role, content }) => [role, content]),
        ).toEqual([
          ['user', CARRIED],
          ['assistant', ANSWER],
        ]);

        // 고객 메시지는 대화 기록과 이벤트에 한 번씩만 있다.
        expect(customerTexts(await threadOf(executionId))).toEqual([
          ASKED,
          SENT,
        ]);
        expect(
          events
            .filter(({ name }) =>
              [
                'execution.user_message',
                'execution.ai_message',
                'execution.waiting_for_input',
              ].includes(name),
            )
            .map(({ name, payload }) => [
              name,
              payload.nodeId ?? payload.waitingNodeId,
            ]),
        ).toEqual([
          ['execution.user_message', first.id],
          ['execution.ai_message', agent.id],
          ['execution.waiting_for_input', agent.id],
        ]);

        await send(executionId, agent, '언제 받나요');
        await answered(executionId, agent, 2);
        expect(customerTexts(await threadOf(executionId))).toEqual([
          ASKED,
          SENT,
          '언제 받나요',
        ]);

        await interact(executionId, {
          command: 'end_conversation',
          nodeId: agent.id,
        });
        expect(await waitForTerminal(api, executionId)).toBe('completed');
        const [ended] = await rowsOf(executionId, agent);
        expect(resultOf(ended).carriedMessage).toMatchObject({ text: SENT });
      },
      SCENARIO_TIMEOUT_MS,
    );

    it.each([
      ['설정을 껐으면', { carryOverMessage: false }],
      ['설정이 없으면', { carryOverMessage: undefined }],
    ])(
      '%s 고객이 다시 적기를 기다린다',
      async (_label, config) => {
        const agent = agentNode(config);
        const { executionId } = await handOver([agent]);

        const waiting = await answered(executionId, agent, 0);
        expect(resultOf(waiting).message).toBe('');

        await send(executionId, agent, '셋째');
        const row = await answered(executionId, agent, 1);
        expect(resultOf(row).message).toBe('[stub] received: 셋째');
        await interact(executionId, {
          command: 'end_conversation',
          nodeId: agent.id,
        });
        expect(await waitForTerminal(api, executionId)).toBe('completed');
        const [ended] = await rowsOf(executionId, agent);
        expect(resultOf(ended)).not.toHaveProperty('carriedMessage');
        // 설정 에코는 저장한 원본 값이다. 설정하지 않은 노드는 값이 없어 저장된 출력에 키가 남지 않는다.
        expect(ended.output_data.config).toMatchObject({
          mode: 'multi_turn',
        });
        expect((ended.output_data.config as Fields).carryOverMessage).toBe(
          config.carryOverMessage,
        );
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      '다른 노드가 이미 답한 메시지는 이어받지 않는다',
      async () => {
        const answer: ChainNode = {
          id: randomUUID(),
          type: 'ai_agent',
          category: 'ai',
          label: 'Answer',
          config: {
            mode: 'single_turn',
            llmConfigId,
            systemPrompt: 'Answer the customer.',
            userPrompt: '{{ $node["First"].output.result.customerMessage }}',
          },
        };
        const agent = agentNode();
        const { executionId } = await handOver([answer, agent]);

        await answered(executionId, agent, 0);
        const [done] = await rowsOf(executionId, answer);
        expect(resultOf(done).response).toBe(ANSWER);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      '첫 턴이 도는 동안 실행을 멈추면 취소로 끝나고 다음 노드가 돌지 않는다',
      async () => {
        // 첫 턴이 최대 턴 수라 멈추지 않았으면 다음 노드로 나간다.
        const agent = agentNode({ maxTurns: 1 });
        const next = templateNode('Next', 'never');
        const { executionId } = await handOver(
          [agent, next],
          { ports: { 2: 'max_turns' } },
          `${DELAY}${ASKED}`,
        );
        await readRunningTurn(executionId, agent);

        const stopped = await api.post(
          `/api/executions/${executionId}/stop`,
          {},
        );
        expect(stopped.status).toBe(200);
        await rowsWhen(
          executionId,
          agent,
          ([row]) => row.status === 'cancelled',
        );
        expect(await waitForTerminal(api, executionId)).toBe('cancelled');
        expect(await rowsOf(executionId, next)).toEqual([]);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      '첫 턴 도중 서버가 죽으면 부팅 복구가 같은 메시지로 한 번 더 돌린다',
      async () => {
        const agent = agentNode();
        const { executionId, first, running } = await handOverSlowly(agent);
        // 돌던 턴이 끝난 뒤 죽은 때의 상태로 되돌린다.
        await answered(executionId, agent, 1);
        await recoverFrom(executionId, running);

        const rows = await rowsWhen(
          executionId,
          agent,
          (found) => found.at(-1)?.status === 'waiting_for_input',
        );
        expect(rows.map((row) => [row.id === running.id, row.status])).toEqual([
          [true, 'failed'],
          [false, 'waiting_for_input'],
        ]);
        expect(resultOf(rows[1])).toMatchObject({
          turnCount: 1,
          message: ANSWER,
        });
        expect(await statusesOf(executionId, first)).toEqual(['completed']);
        expect(customerTexts(await threadOf(executionId))).toEqual([
          `${DELAY}${ASKED}`,
          SENT,
        ]);

        await waitForInput(api, executionId);
        await send(executionId, agent, '언제 받나요');
        await answered(executionId, agent, 2);
      },
      SCENARIO_TIMEOUT_MS,
    );

    it(
      '실패한 첫 턴을 재시도하면 같은 메시지로 답하고 고객 메시지를 다시 쌓지 않는다',
      async () => {
        const agent = agentNode();
        const { executionId, running } = await handOverSlowly(agent);
        await answered(executionId, agent, 1);

        const checkpoint = running.output._resumeCheckpoint as Fields;
        expect(checkpoint).toMatchObject({
          carriedOver: true,
          carriedMessage: { text: SENT },
        });
        const { messages, turnCount, carriedOver, carriedMessage } = checkpoint;
        await db.query(
          `UPDATE node_execution
              SET status = 'failed', output_data = $2::jsonb, finished_at = NOW()
            WHERE id = $1`,
          [
            running.id,
            JSON.stringify({
              config: running.output.config,
              output: {
                error: {
                  code: 'LLM_CALL_FAILED',
                  message: 'Service Unavailable',
                  details: { retryable: true },
                },
                result: { messages, turnCount, endReason: 'error' },
              },
              _retryState: {
                messages,
                turnCount,
                carriedOver,
                carriedMessage,
                lastUserMessage: `${DELAY}${CARRIED}`,
                lastUserMessageSource: 'ai_message',
                expiresAt: new Date(Date.now() + 600_000).toISOString(),
              },
              port: 'error',
              status: 'ended',
            }),
          ],
        );
        await db.query(
          `UPDATE execution
              SET status = 'failed', finished_at = NOW(), conversation_thread = $2::jsonb
            WHERE id = $1`,
          [executionId, JSON.stringify(running.thread)],
        );

        // 재시도하기 전에 `failed` 를 한 번 읽는다. 재시도한 뒤의 조회가 이 값을 다시 돌려주면 안 된다.
        const before = await api.get(`/api/executions/${executionId}`);
        expect(before.body.data.status).toBe('failed');

        const { value: ack, events } = await withEvents(
          executionId,
          async (socket) => {
            // 재시도 턴이 끝날 때까지 실행 상태는 `failed` 다. 대기 이벤트가 온 뒤에 상태를 본다.
            const settled = Promise.all([
              waitForEvent<Fields>(socket, 'execution.retry_last_turn.ack'),
              waitForEvent(socket, 'execution.waiting_for_input'),
            ]);
            socket.emit('execution.retry_last_turn', {
              executionId,
              nodeExecutionId: running.id,
            });
            const [value] = await settled;
            return value;
          },
        );
        expect(ack).toMatchObject({ success: true });
        const row = await answeredRow(executionId, agent, 1);
        const detail = await api.get(`/api/executions/${executionId}`);
        expect(detail.status).toBe(200);
        expect(detail.body.data.status).toBe('waiting_for_input');
        expect(resultOf(row).message).toBe(ANSWER);
        expect(customerTexts(await threadOf(executionId))).toEqual([
          `${DELAY}${ASKED}`,
          SENT,
        ]);
        expect(
          events.filter(({ name }) => name === 'execution.user_message'),
        ).toEqual([]);
      },
      SCENARIO_TIMEOUT_MS,
    );
  });

  interface RunningTurn {
    id: string;
    output: Fields;
    thread: unknown;
  }

  /** 턴을 처리하다 서버가 죽은 때의 상태로 되돌리고 부팅 복구를 돌린다. */
  async function recoverFrom(
    executionId: string,
    crashed: RunningTurn,
  ): Promise<void> {
    await db.query(
      `UPDATE node_execution
          SET status = 'running', output_data = $2::jsonb, finished_at = NULL, error = NULL
        WHERE id = $1`,
      [crashed.id, JSON.stringify(crashed.output)],
    );
    await db.query(
      `UPDATE execution
          SET status = 'running', finished_at = NULL, output_data = NULL,
              conversation_thread = $2::jsonb,
              started_at = NOW() - INTERVAL '31 minutes'
        WHERE id = $1`,
      [executionId, JSON.stringify(crashed.thread)],
    );
    const recovered = await api.post(
      '/api/executions/_test/recover-stuck-executions',
      {},
    );
    expect(recovered.status).toBe(202);
  }

  /** 노드가 턴을 처리하는 중에 저장한 행과 대화 기록. 이 상태가 될 때까지 기다린다. */
  async function readRunningTurn(
    executionId: string,
    node: ChainNode,
  ): Promise<RunningTurn> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const r = await db.query<RunningTurn>(
        `SELECT ne.id, ne.output_data AS output, e.conversation_thread AS thread
           FROM node_execution ne JOIN execution e ON e.id = ne.execution_id
          WHERE ne.execution_id = $1 AND ne.node_id = $2
            AND ne.status = 'running' AND ne.output_data->>'status' = 'resumed'`,
        [executionId, node.id],
      );
      if (r.rows[0]) return r.rows[0];
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`${node.label} 이 턴을 처리하는 상태를 보지 못했다`);
  }

  /**
   * `run` 이 끝날 때까지 `node` 의 추적 저장이 기다리게 한다. 턴의 추적은 턴 결과와 한 트랜잭션으로 저장되므로 그동안 턴이
   * 끝나지 않는다. 서버 코드에 시험용 지연을 넣지 않으려고 DB 트리거와 advisory 락을 쓴다. 둘 다 끝나면 지운다.
   */
  async function holdTraceWritesOf<T>(
    node: ChainNode,
    run: () => Promise<T>,
  ): Promise<T> {
    const name = `e2e_hold_trace_${randomUUID().replaceAll('-', '')}`;
    const lockKey = `hashtext(${escapeLiteral(name)})`;
    const holder = createDbClient();
    await holder.connect();
    try {
      await holder.query(`SELECT pg_advisory_lock(${lockKey})`);
      await holder.query(
        `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN
           PERFORM pg_advisory_xact_lock_shared(${lockKey});
           RETURN NEW;
         END $$`,
      );
      await holder.query(
        `CREATE TRIGGER ${name} BEFORE INSERT ON sop_trace_event
           FOR EACH ROW WHEN (NEW.node_id = ${escapeLiteral(node.id)})
           EXECUTE FUNCTION ${name}()`,
      );
      return await run();
    } finally {
      // 락을 먼저 푼다. 기다리던 저장이 테이블을 잡고 있어 순서를 바꾸면 트리거를 지우지 못하고 멈춘다.
      await holder.query(`SELECT pg_advisory_unlock(${lockKey})`);
      await holder.query(`DROP TRIGGER IF EXISTS ${name} ON sop_trace_event`);
      await holder.query(`DROP FUNCTION IF EXISTS ${name}()`);
      await holder.end();
    }
  }
});
