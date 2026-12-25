/**
 * 이어받은 고객 메시지로 도는 첫 턴. 실제 runner 를 가짜 LLM 과 가짜 도구로 돌린다.
 * 근거: NERV `CLE-NODE-SOP-CARRY` 「첫 턴」 · 「다시 들어온 노드」, `CLE-NODE-SOP-EXEC` 「재개 체크포인트」 · 「재시도」.
 *
 * 엔진이 하는 일은 `firstTurn` 이 대신한다. 첫 턴의 입력을 재개 상태에서 꺼내고 그 턴에만 쓰는 값을 더한 뒤 재개 턴을 부른다.
 */
import { ConversationThreadService } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import type { SopNodeTurnRequest } from '../../../modules/sop/node/sop-node-runtime';
import type { SopTurnResult } from '../../../modules/sop/runner';
import {
  createEmptyConversationThread,
  type ConversationThread,
} from '../../../shared/conversation-thread/conversation-thread.types';
import {
  FIRST_TURN_INPUT_FIELD,
  takeFirstTurnInput,
} from '../../core/first-turn-input';
import type { NodeHandlerOutput } from '../../core/node-handler.interface';
import { turnErrorOutputOf } from '../../core/turn-error-output';
import {
  CONFIG,
  confirmCard,
  enter,
  say,
  stored,
  world,
  type Output,
  type World,
} from './__tests__/sop-visit';
import { pickSopCheckpointFields } from './sop-agent-checkpoint';

const CARRY = { ...CONFIG, carryOverMessage: true };
const CANCEL = 'A100 주문 취소해 주세요';
const COUPON = '쿠폰은 언제 와요';

/** 앞 노드가 남긴 대화 스레드와 노드 출력 */
interface Before {
  conversationThread: ConversationThread;
  structuredOutputCache: Record<string, NodeHandlerOutput>;
}

const threads = new ConversationThreadService();

/** AI 에이전트가 조건 포트로 나가면서 `text` 를 넘긴 실행 */
function agentLeft(text: string): Before {
  const before: Before = {
    conversationThread: createEmptyConversationThread(),
    structuredOutputCache: {},
  };
  agentSpoke(before, text);
  return before;
}

function agentSpoke(before: Before, text: string): void {
  threads.appendAiUserMessage(before, {
    node: { id: 'ai-1', label: 'ai-1', type: 'ai_agent' },
    content: text,
  });
  before.structuredOutputCache['ai-1'] = {
    config: { mode: 'multi_turn' },
    output: {
      result: {
        messages: [{ role: 'user', content: text }],
        turnCount: 1,
        endReason: 'condition',
      },
    },
    meta: { interactionType: 'ai_conversation' },
    port: 'cond-1',
    status: 'ended',
  };
}

const visit = (
  env: World,
  before: Before,
  config: Record<string, unknown> = CARRY,
  nodeId = 'node-1',
): Promise<Output> =>
  enter(env, undefined, { ...before, nodeId } as never, config);

/** 엔진이 첫 턴을 돌리는 것처럼 재개 상태를 만들어 재개 턴을 부른다 */
async function firstTurn(env: World, waiting: Output): Promise<Output> {
  const state = waiting._resumeState as Record<string, unknown>;
  const first = takeFirstTurnInput(state);
  expect(first).not.toBeNull();
  Object.assign(state, first!.resumeFields);
  return say(env, waiting, first!.message);
}

/** 노드가 끝난 출력을 실행 맥락에 남긴다 */
function leave(before: Before, output: Output, nodeId = 'node-1'): void {
  before.structuredOutputCache[nodeId] = stored(
    output,
  ) as unknown as NodeHandlerOutput;
}

const stateOf = (output: Output) =>
  output._resumeState as Record<string, unknown>;
const resultOf = (output: unknown) =>
  (output as { output: { result: Record<string, unknown> } }).output.result;
const threadOf = (before: Before) =>
  before.conversationThread.turns.map((turn) => [turn.source, turn.text]);

/** runner 가 다시 시도할 수 있는 LLM 에러로 끝난 턴 */
function llmFailure(request: SopNodeTurnRequest): Promise<SopTurnResult> {
  return Promise.resolve({
    outcome: 'error',
    state: request.state,
    reply: { text: '잠시 뒤 다시 시도해 주세요', cards: [], choices: [] },
    trace: [],
    timings: { totalMs: 1 },
    error: { kind: 'unavailable' },
  } as unknown as SopTurnResult);
}

const failureOf = (turn: Promise<unknown>): Promise<unknown> =>
  turn.then(
    () => null,
    (err: unknown) => err,
  );

describe('SopAgentHandler 첫 진입에서 이어받기', () => {
  it('넘긴 메시지가 있으면 대기 출력에 첫 턴의 입력을 함께 돌려준다', async () => {
    const env = world(threads);
    const waiting = await visit(env, agentLeft(CANCEL));

    expect(waiting.status).toBe('waiting_for_input');
    expect(resultOf(waiting)).toMatchObject({ message: '', turnCount: 0 });
    expect(stateOf(waiting)[FIRST_TURN_INPUT_FIELD]).toEqual({
      message: CANCEL,
      resumeFields: {
        carriedOver: true,
        carriedMessage: { seq: 0, text: CANCEL },
      },
    });
    // 첫 턴을 돌리지 않고 기다리게 되는 자리(Background 본문)에 이어받았다는 표지가 남지 않는다.
    expect(pickSopCheckpointFields(stateOf(waiting))).not.toHaveProperty(
      'carriedOver',
    );
    expect(pickSopCheckpointFields(stateOf(waiting))).not.toHaveProperty(
      'carriedMessage',
    );
    expect(env.runtime.runTurn).not.toHaveBeenCalled();
  });

  it.each([
    ['설정을 적지 않았으면', undefined],
    ['설정을 껐으면', false],
  ])('%s 넘긴 메시지가 있어도 기다린다', async (_label, carryOverMessage) => {
    const waiting = await visit(world(threads), agentLeft(CANCEL), {
      ...CONFIG,
      ...(carryOverMessage === undefined ? {} : { carryOverMessage }),
    });
    expect(waiting.status).toBe('waiting_for_input');
    expect(stateOf(waiting)).not.toHaveProperty(FIRST_TURN_INPUT_FIELD);
  });

  it('넘긴 메시지가 없으면 기다린다', async () => {
    const waiting = await visit(world(threads), {
      conversationThread: createEmptyConversationThread(),
      structuredOutputCache: {},
    });
    expect(waiting.status).toBe('waiting_for_input');
    expect(stateOf(waiting)).not.toHaveProperty(FIRST_TURN_INPUT_FIELD);
  });

  it('첫 진입 확인에 실패하면 이어받지 않고 error 포트로 나간다', async () => {
    const env = world(threads);
    jest.mocked(env.runtime.check).mockResolvedValueOnce({
      ok: false,
      failure: { code: 'SOP_BOOK_NOT_APPROVED' },
    });
    const failed = await visit(env, agentLeft(CANCEL));
    expect(failed.port).toBe('error');
    expect(failed).not.toHaveProperty('_resumeState');
    // 이어받지 않았으므로 다음 방문이 그 메시지를 이어받을 수 있다.
    expect(resultOf(failed)).not.toHaveProperty('carriedMessage');
  });
});

describe('SopAgentHandler 이어받은 첫 턴', () => {
  it('고객 메시지로 시작하고 대화 스레드에는 응답만 쌓는다', async () => {
    const env = world(threads);
    const before = agentLeft(CANCEL);
    const card = await firstTurn(env, await visit(env, before));

    expect(env.runtime.runTurn).toHaveBeenCalledWith(
      expect.objectContaining({ input: { kind: 'message', text: CANCEL } }),
    );
    const result = resultOf(card);
    expect(result).toMatchObject({
      turnCount: 1,
      messages: [
        { role: 'user', content: CANCEL },
        { role: 'assistant', content: result.message },
      ],
    });
    expect(threadOf(before)).toEqual([
      ['ai_user', CANCEL],
      ['ai_assistant', result.message],
    ]);
  });

  it('턴이 끝나면 체크포인트에 이어받은 메시지만 남는다. 대기 출력에는 싣지 않는다', async () => {
    const env = world(threads);
    const card = await firstTurn(env, await visit(env, agentLeft(CANCEL)));

    const checkpoint = pickSopCheckpointFields(stateOf(card));
    expect(checkpoint).not.toHaveProperty('carriedOver');
    expect(checkpoint.carriedMessage).toEqual({ seq: 0, text: CANCEL });
    expect(stateOf(card)).not.toHaveProperty(FIRST_TURN_INPUT_FIELD);
    expect(resultOf(card)).not.toHaveProperty('carriedMessage');
  });

  it('두 번째 턴부터는 고객 메시지도 쌓는다', async () => {
    const env = world(threads);
    const before = agentLeft(CANCEL);
    const card = await firstTurn(env, await visit(env, before));
    const ended = await confirmCard(env, card);

    expect(ended.port).toBe('completed');
    expect(threadOf(before).slice(2)[0]).toEqual(['ai_user', '확정']);
    expect(resultOf(ended).carriedMessage).toEqual({ seq: 0, text: CANCEL });
  });

  it('합친 글을 이어받으면 턴은 합친 글로 돌고 출력에는 마지막 항목을 남긴다', async () => {
    const env = world(threads);
    const before: Before = {
      conversationThread: createEmptyConversationThread(),
      structuredOutputCache: {},
    };
    const sender = { ...CONFIG, outOfScopePort: true };
    const waiting = await enter(
      env,
      undefined,
      { ...before, nodeId: 'sop-0', outOfScopePortConnected: true } as never,
      sender,
    );
    const asked = await say(env, waiting, COUPON);
    const left = await say(env, asked, '네, 그거요');
    expect(left.port).toBe('out_of_scope');
    leave(before, left, 'sop-0');

    const next = await visit(env, before);
    const merged = resultOf(left).customerMessage as string;
    const replied = await firstTurn(env, next);
    expect(merged.startsWith(`${COUPON}\n`)).toBe(true);
    expect(env.runtime.runTurn).toHaveBeenLastCalledWith(
      expect.objectContaining({ input: { kind: 'message', text: merged } }),
    );

    const ended = env.handler.endMultiTurnConversation(
      stateOf(replied),
      'user_ended',
    ) as Output;
    const last = merged.slice(COUPON.length + 1);
    expect(resultOf(ended).carriedMessage).toEqual({ seq: 2, text: last });

    // 답은 이미 했다. 다시 들어와도 같은 메시지를 이어받지 않는다.
    leave(before, ended);
    expect(stateOf(await visit(env, before))).not.toHaveProperty(
      FIRST_TURN_INPUT_FIELD,
    );
  });

  it('이어받은 메시지 하나로는 out_of_scope 로 나가지 않는다', async () => {
    const env = world(threads);
    const before = agentLeft(COUPON);
    const waiting = await enter(
      env,
      undefined,
      { ...before, outOfScopePortConnected: true } as never,
      { ...CARRY, outOfScopePort: true },
    );
    const replied = await firstTurn(env, waiting);
    expect(replied.status).toBe('waiting_for_input');
    expect(resultOf(replied).message).not.toBe('');

    const left = await say(env, replied, '포인트는요');
    expect(left.port).toBe('out_of_scope');
    expect(resultOf(left)).toMatchObject({
      customerMessage: `${COUPON}\n포인트는요`,
      carriedMessage: { seq: 0, text: COUPON },
    });
    // 두 번째 메시지는 이 노드가 받았으므로 쌓는다.
    expect(threadOf(before).at(-1)).toEqual(['ai_user', '포인트는요']);
  });
});

describe('SopAgentHandler 이어받은 첫 턴의 실패와 재시도', () => {
  it('다시 시도할 수 있는 에러면 이어받는 중이라는 표지까지 재시도 상태에 남긴다', async () => {
    const env = world(threads);
    const before = agentLeft(CANCEL);
    const waiting = await visit(env, before);
    jest.mocked(env.runtime.runTurn).mockImplementationOnce(llmFailure);

    const failed = turnErrorOutputOf(await failureOf(firstTurn(env, waiting)))
      ?.output as Output;

    expect(failed.port).toBe('error');
    expect(resultOf(failed).carriedMessage).toEqual({ seq: 0, text: CANCEL });
    expect(failed._retryState).toMatchObject({
      carriedOver: true,
      carriedMessage: { seq: 0, text: CANCEL },
      lastUserMessage: CANCEL,
      turnCount: 0,
    });
    // 실패한 턴도 고객 메시지를 다시 쌓지 않는다. 고정 안내만 남긴다.
    expect(threadOf(before)).toEqual([
      ['ai_user', CANCEL],
      ['ai_assistant', '잠시 뒤 다시 시도해 주세요'],
    ]);

    // 엔진은 재시도 상태의 필드를 재개 상태로 옮긴다.
    const retry = {
      _resumeState: {
        ...stateOf(waiting),
        ...(JSON.parse(JSON.stringify(failed._retryState)) as object),
      },
    };
    const card = await say(env, retry, CANCEL);
    expect(card.status).toBe('waiting_for_input');
    expect(threadOf(before).filter(([source]) => source === 'ai_user')).toEqual(
      [['ai_user', CANCEL]],
    );
    const checkpoint = pickSopCheckpointFields(stateOf(card));
    expect(checkpoint).not.toHaveProperty('carriedOver');
    expect(checkpoint.carriedMessage).toEqual({ seq: 0, text: CANCEL });
  });

  it('이어받지 않은 턴의 재시도 상태에는 두 값이 없다', async () => {
    const env = world(threads);
    const waiting = await enter(env);
    jest.mocked(env.runtime.runTurn).mockImplementationOnce(llmFailure);
    const failed = turnErrorOutputOf(await failureOf(say(env, waiting, CANCEL)))
      ?.output as Output;
    expect(failed._retryState).not.toHaveProperty('carriedOver');
    expect(failed._retryState).not.toHaveProperty('carriedMessage');
  });

  it('runner 예외로 끝나도 고객 메시지를 다시 쌓지 않고 이어받은 메시지를 남긴다', async () => {
    const env = world(threads);
    const before = agentLeft(CANCEL);
    const waiting = await visit(env, before);
    jest.mocked(env.runtime.runTurn).mockRejectedValueOnce(new Error('boom'));

    const failed = turnErrorOutputOf(await failureOf(firstTurn(env, waiting)))
      ?.output as Output;

    expect(threadOf(before)).toEqual([['ai_user', CANCEL]]);
    expect(resultOf(failed).carriedMessage).toEqual({ seq: 0, text: CANCEL });
  });

  it('첫 턴을 끝내고 저장하기 전에 죽어 다시 돌려도 쓰기는 한 번만 나간다', async () => {
    const env = world(threads);
    const before = agentLeft(CANCEL);
    const waiting = await visit(env, before);
    // 저장된 대화에는 첫 턴이 쌓은 응답이 없다.
    const saved = structuredClone(before.conversationThread);

    await firstTurn(env, structuredClone(waiting));
    expect(env.sent).toHaveLength(0);

    before.conversationThread = saved;
    const card = await firstTurn(env, await visit(env, before));
    await confirmCard(env, card);

    expect(env.sent).toEqual([expect.objectContaining({ orderNo: 'A100' })]);
  });

  it('첫 턴 확인에 실패하거나 체크포인트를 읽지 못해도 이어받은 메시지를 남긴다', async () => {
    const env = world(threads);
    const waiting = await visit(env, agentLeft(CANCEL));
    jest.mocked(env.runtime.check).mockResolvedValueOnce({
      ok: false,
      failure: { code: 'SOP_BOOK_NOT_FOUND' },
    });
    const error = await failureOf(firstTurn(env, waiting));
    expect(turnErrorOutputOf(error)).toBeFalsy();

    const state = stateOf(waiting);
    for (const broken of [state, { ...state, state: 'broken' }]) {
      const ended = env.handler.endMultiTurnConversation(broken, 'error', {
        code: 'SOP_BOOK_NOT_FOUND',
        message: 'x',
      });
      expect(resultOf(ended).carriedMessage).toEqual({ seq: 0, text: CANCEL });
    }
  });
});

describe('SopAgentHandler 다시 들어온 노드의 이어받은 메시지', () => {
  /** 한 번 이어받고 끝난 방문을 남긴다 */
  async function carriedVisit(env: World, before: Before): Promise<void> {
    const card = await firstTurn(env, await visit(env, before));
    leave(before, await confirmCard(env, card));
  }

  it('같은 메시지를 다시 이어받지 않는다', async () => {
    const env = world(threads);
    const before = agentLeft(CANCEL);
    await carriedVisit(env, before);

    expect(stateOf(await visit(env, before))).not.toHaveProperty(
      FIRST_TURN_INPUT_FIELD,
    );
    // 다른 SOP 노드도 이어받지 않는다.
    expect(
      stateOf(await visit(env, before, CARRY, 'node-2')),
    ).not.toHaveProperty(FIRST_TURN_INPUT_FIELD);
  });

  it('이번에 이어받지 않은 방문도 읽은 값을 그대로 넘긴다', async () => {
    const env = world(threads);
    const before = agentLeft(CANCEL);
    await carriedVisit(env, before);

    const waiting = await visit(env, before);
    expect(pickSopCheckpointFields(stateOf(waiting)).carriedMessage).toEqual({
      seq: 0,
      text: CANCEL,
    });
    const ended = env.handler.endMultiTurnConversation(
      stateOf(waiting),
      'user_ended',
    );
    expect(resultOf(ended).carriedMessage).toEqual({ seq: 0, text: CANCEL });
  });

  it('첫 진입 확인에 실패한 방문도 읽은 값을 그대로 넘긴다', async () => {
    const env = world(threads);
    const before = agentLeft(CANCEL);
    await carriedVisit(env, before);
    jest.mocked(env.runtime.check).mockResolvedValueOnce({
      ok: false,
      failure: { code: 'SOP_BOOK_NOT_APPROVED' },
    });
    const failed = await visit(env, before);
    expect(resultOf(failed).carriedMessage).toEqual({ seq: 0, text: CANCEL });
  });

  it('앞 노드가 새 메시지를 넘기면 그 메시지로 바꾼다', async () => {
    const env = world(threads);
    const before = agentLeft(CANCEL);
    await carriedVisit(env, before);
    agentSpoke(before, 'A200 주문 취소해 주세요');

    const card = await firstTurn(env, await visit(env, before));
    const carried = pickSopCheckpointFields(stateOf(card)).carriedMessage;
    expect(carried).toMatchObject({ text: 'A200 주문 취소해 주세요' });
    await confirmCard(env, card);
    expect(env.sent.map((item) => item.orderNo)).toEqual(['A100', 'A200']);
  });

  it('설정을 켜지 않은 노드의 출력에는 이어받은 메시지가 없다', async () => {
    const env = world(threads);
    const waiting = await visit(env, agentLeft(CANCEL), CONFIG);
    const ended = env.handler.endMultiTurnConversation(
      stateOf(waiting),
      'user_ended',
    );
    expect(resultOf(ended)).not.toHaveProperty('carriedMessage');
  });
});

describe('takeFirstTurnInput', () => {
  it('한 번 꺼내면 재개 상태에서 지운다', () => {
    const input = { message: '문의', resumeFields: { a: 1 } };
    const state: Record<string, unknown> = {
      [FIRST_TURN_INPUT_FIELD]: input,
      other: 1,
    };
    expect(takeFirstTurnInput(state)).toEqual(input);
    expect(state).toEqual({ other: 1 });
    expect(takeFirstTurnInput(state)).toBeNull();
  });
});
