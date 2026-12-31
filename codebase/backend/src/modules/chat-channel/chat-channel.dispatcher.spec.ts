import {
  toChatChannelEvent,
  isEmptyTextBody,
  ChatChannelDispatcher,
} from './chat-channel.dispatcher';
import { Logger } from '@nestjs/common';
import type { ExecutionChannelEvent } from '../websocket/websocket-events.types';
import type { ChannelMessage } from './types';

/**
 * toChatChannelEvent — WS protocol §4.4 flat emit shape ↔ EIA spec §6.2 nested
 * webhook shape 변환 검증.
 *
 * 회귀 배경 — plan/in-progress/chat-channel-outbound-still-broken.md
 * Follow-up #4: dispatcher 가 emit (flat) 을 받아 renderer 가 기대하는
 * EiaWaitingForInputEvent (nested) 로 변환하지 못해 모든
 * `execution.waiting_for_input` event 가 toChatChannelEvent null 로 silent skip 된
 * 회귀. 본 spec 은 buttons / form / ai_conversation 3 emit 케이스를 모두
 * 검증해 회귀 재발을 차단한다.
 */
describe('toChatChannelEvent — execution.waiting_for_input emit→EIA shape', () => {
  const baseEnvelope = {
    executionId: 'exec-1',
    eventType: 'execution.waiting_for_input',
    seq: 5,
  };
  const baseRouting = {
    triggerId: 'trig-1',
    workflowId: 'wf-1',
    timestamp: '2026-05-25T00:00:00.000Z',
  };

  it('buttons emit (flat) → nested with context.buttonConfig', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        status: 'waiting_for_input',
        waitingNodeId: 'node-buttons',
        waitingNodeType: 'carousel',
        waitingNodeLabel: 'Choose product',
        interactionType: 'buttons',
        conversationThread: { messages: [] },
        buttonConfig: {
          buttons: [{ id: 'a', label: 'A' }],
          nodeOutput: { nodeType: 'carousel', payload: { items: [] } },
        },
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    expect(eia?.type).toBe('execution.waiting_for_input');
    if (eia?.type !== 'execution.waiting_for_input') throw new Error();
    expect(eia.node).toEqual({
      id: 'node-buttons',
      type: 'carousel',
      interactionType: 'buttons',
    });
    expect(eia.context.buttonConfig).toEqual(event.payload.buttonConfig);
    expect(eia.context.conversationThread).toEqual({ messages: [] });
    expect(eia.triggerId).toBe('trig-1');
    expect(eia.workflowId).toBe('wf-1');
  });

  it('form emit (flat) → nested with context.formConfig from nodeOutput.config', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        status: 'waiting_for_input',
        waitingNodeId: 'node-form',
        waitingNodeType: 'form',
        waitingNodeLabel: 'Survey',
        interactionType: 'form',
        conversationThread: { messages: [] },
        nodeOutput: {
          config: { fields: [{ name: 'email', type: 'text' }] },
        },
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.waiting_for_input') throw new Error();
    expect(eia.node.interactionType).toBe('form');
    expect(eia.context.formConfig).toEqual({
      fields: [{ name: 'email', type: 'text' }],
    });
  });

  it('ai_conversation emit (flat) → nested with context.conversationConfig from nodeOutput', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        status: 'waiting_for_input',
        waitingNodeId: 'node-ai',
        waitingNodeType: 'ai_agent',
        waitingNodeLabel: 'Chat',
        interactionType: 'ai_conversation',
        conversationThread: { messages: [] },
        nodeOutput: {
          interactionType: 'ai_conversation',
          conversationConfig: { message: 'Hello, how can I help?' },
        },
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.waiting_for_input') throw new Error();
    expect(eia.node.interactionType).toBe('ai_conversation');
    expect(eia.context.conversationConfig).toEqual({
      message: 'Hello, how can I help?',
    });
  });

  it('back-compat: nested emit (node/interaction/context already present) passes through', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        node: {
          id: 'node-x',
          type: 'form',
          interactionType: 'form',
        },
        interaction: { someStateKey: 1 },
        context: {
          formConfig: { fields: [{ name: 'q1' }] },
        },
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.waiting_for_input') throw new Error();
    expect(eia.node.id).toBe('node-x');
    expect(eia.interaction).toEqual({ someStateKey: 1 });
    expect(eia.context.formConfig).toEqual({ fields: [{ name: 'q1' }] });
  });

  it('missing waitingNodeId → null', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        // waitingNodeId missing
        waitingNodeType: 'form',
        interactionType: 'form',
      },
    };
    expect(toChatChannelEvent(event)).toBeNull();
  });

  it('unknown interactionType → null', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        waitingNodeId: 'node-bad',
        waitingNodeType: 'form',
        interactionType: 'unknown',
      },
    };
    expect(toChatChannelEvent(event)).toBeNull();
  });

  // interaction-type-registry §1: WaitingInteractionType 4종 (ai_form_render 2026-05-23 추가).
  // dispatcher 가 ai_form_render 도 인지해야 함 — null 반환 → outbound skip 버그 fix 회귀 보호.
  it('ai_form_render emit → nested with context.conversationConfig (ai-agent render_form blocking sub-state)', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        status: 'waiting_for_input',
        waitingNodeId: 'node-aiagent',
        waitingNodeType: 'ai_agent',
        interactionType: 'ai_form_render',
        conversationThread: { messages: [] },
        nodeOutput: {
          conversationConfig: {
            message: '폼을 작성해 주세요',
            pendingFormToolCall: { toolCallId: 'tc-1' },
          },
        },
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.waiting_for_input') throw new Error();
    expect(eia.node).toEqual({
      id: 'node-aiagent',
      type: 'ai_agent',
      interactionType: 'ai_form_render',
    });
    expect(eia.context.conversationConfig).toEqual({
      message: '폼을 작성해 주세요',
      pendingFormToolCall: { toolCallId: 'tc-1' },
    });
  });

  // CLE-IX-TYPES 「서버 안 소비자: 채팅 채널」: 채팅 채널은 대기 표면 5값을 합치지 않고 받는다.
  // sop_confirmation 을 버리면 SOP 확인 카드가 채널에 나가지 않는다(NERV Task CLE-T-E1J87C).
  it('sop_confirmation emit → nested 그대로, 카드 · 선택지는 context.conversationConfig 에 남는다', () => {
    const conversationConfig = {
      pendingConfirmations: [{ caseId: 'c1', actionId: 'a1', version: 2 }],
      pendingChoices: [
        { caseId: 'c2', options: [{ procedureId: 'p1', label: '환불' }] },
      ],
    };
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        status: 'waiting_for_input',
        waitingNodeId: 'node-sop',
        waitingNodeType: 'sop_agent',
        interactionType: 'sop_confirmation',
        conversationThread: { messages: [] },
        nodeOutput: { conversationConfig },
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.waiting_for_input') throw new Error();
    expect(eia.node).toEqual({
      id: 'node-sop',
      type: 'sop_agent',
      interactionType: 'sop_confirmation',
    });
    expect(eia.context.conversationConfig).toEqual(conversationConfig);
  });

  it('missing triggerId or workflowId → null (base contract)', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        // triggerId / workflowId missing
        timestamp: '2026-05-25T00:00:00.000Z',
        waitingNodeId: 'node-z',
        waitingNodeType: 'form',
        interactionType: 'form',
      },
    };
    expect(toChatChannelEvent(event)).toBeNull();
  });
});

/**
 * isEmptyTextBody — sendMessage 호출 직전 빈 text guard.
 *
 * 회귀 보호: upstream emit (예: ai_message.message 가 empty string) 으로 renderer 가 빈 text 를
 * 반환했을 때 provider API 가 400 ("message text is empty" — Telegram Bot API documented) 으로
 * reject 하던 버그 fix. dispatcher 가 호출 직전 skip + warn log.
 */
describe('isEmptyTextBody — sendMessage 호출 직전 빈 text guard', () => {
  it('text body — 빈 string → true', () => {
    expect(isEmptyTextBody({ kind: 'text', text: '' })).toBe(true);
  });
  it('text body — whitespace only (공백/탭/개행) → true (trim 적용)', () => {
    expect(isEmptyTextBody({ kind: 'text', text: '   \n\t  ' })).toBe(true);
  });
  it('text body — non-empty → false', () => {
    expect(isEmptyTextBody({ kind: 'text', text: 'hello' })).toBe(false);
  });
  it('buttons body — 빈 text → true (buttons 도 prompt text 필요)', () => {
    expect(
      isEmptyTextBody({
        kind: 'buttons',
        text: '',
        buttons: [{ id: 'a', label: 'A', type: 'callback' }],
      }),
    ).toBe(true);
  });
  it('buttons body — non-empty text → false', () => {
    expect(
      isEmptyTextBody({
        kind: 'buttons',
        text: '선택해주세요',
        buttons: [{ id: 'a', label: 'A', type: 'callback' }],
      }),
    ).toBe(false);
  });
  it('image body → false (다른 자원, 본 guard 비대상)', () => {
    expect(
      isEmptyTextBody({
        kind: 'image',
        bytes: Buffer.from('x'),
        fallbackText: '',
      }),
    ).toBe(false);
  });
  it('form_prompt / typing → false (본 guard 비대상)', () => {
    expect(
      isEmptyTextBody({ kind: 'form_prompt', fieldName: 'q', label: 'Q' }),
    ).toBe(false);
    expect(isEmptyTextBody({ kind: 'typing' })).toBe(false);
  });
});

/**
 * `toChatChannelEvent` — `execution.failed` 의 **레거시 문자열 흡수 경로**.
 *
 * 엔진은 2026-08-14 부터 전 경로에서 §6.4 object 를 emit 한다(`toTerminalErrorPayload`).
 * 이 경로는 **배포 경계에서 재생되는 이벤트** 전용이다 — 제거하면 그 창 동안 dispatcher 가
 * null 을 반환해 outbound 가 skip 되고, 사용자가 CCH-ERR-* 안내를 못 받는다
 * (2026-05-25 에 고친 그 회귀).
 *
 * 종전 JSDoc 은 형제 파일에서 방금 걷어낸 것과 **같은 죽은 참조**(존재한 적 없는 plan
 * 이름·지금은 다른 코드를 가리키는 줄 번호)를 갖고 있었다. 소스만 고치고 스펙 파일을
 * 놓친 것이다 (`23_34_12` requirement W3).
 */
describe('toChatChannelEvent — execution.failed back-compat (string error wrap, 2026-05-25)', () => {
  const baseEnvelope: Pick<
    ExecutionChannelEvent,
    'executionId' | 'eventType' | 'seq'
  > = {
    executionId: 'exec-1',
    eventType: 'execution.failed',
    seq: 9,
  };
  const baseRouting = {
    triggerId: 'trig-1',
    workflowId: 'wf-1',
    timestamp: '2026-05-25T00:00:00.000Z',
  };

  it('payload.error 가 object → 기존 처리 (정상 path)', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        status: 'failed',
        error: {
          code: 'HTTP_4XX',
          message: 'Bad request',
          details: { statusCode: 401 },
        },
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.failed') throw new Error();
    expect(eia.error.code).toBe('HTTP_4XX');
    expect((eia.error.details as { statusCode: number }).statusCode).toBe(401);
  });

  it('payload.error 가 string → wrap (레거시 흡수, code=null)', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        status: 'failed',
        error: 'Error: {"error":{"code":429,"message":"You exceeded quota"}}',
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.failed') throw new Error();
    // §6.4 는 부재를 명시적 `null` 로 표현한다. 존재하지 않는 코드를 지어내면
    // unknown warn 로그가 유령 코드를 보고해 조사자를 헤매게 한다.
    expect(eia.error.code).toBeNull();
    expect(eia.error.message).toContain('quota');
  });

  it('payload.error 가 undefined / 잘못된 타입 → wrap (placeholder, code=null)', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        status: 'failed',
        // error 미존재
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.failed') throw new Error();
    // §6.4 는 부재를 명시적 `null` 로 표현한다. 존재하지 않는 코드를 지어내면
    // unknown warn 로그가 유령 코드를 보고해 조사자를 헤매게 한다.
    expect(eia.error.code).toBeNull();
    expect(eia.error.message).toBe('unknown error');
  });

  it('payload.error 가 number → 스칼라 문자열화 (placeholder 아님)', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        status: 'failed',
        error: 42,
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.failed') throw new Error();
    // §6.4 는 부재를 명시적 `null` 로 표현한다. 존재하지 않는 코드를 지어내면
    // unknown warn 로그가 유령 코드를 보고해 조사자를 헤매게 한다.
    expect(eia.error.code).toBeNull();
    // **placeholder 가 아니다.** 공용 헬퍼로 통일한 뒤 스칼라는 문자열화된다 —
    // 제목·주석이 "placeholder" 라 부르는 동안 실제 동작은 달랐고, `message` 를 단언하지
    // 않아 그 차이가 드러나지 않았다 (`00_02_43` testing W2).
    expect(eia.error.message).toBe('42');
  });
});

// `durationMs` wire 변환 (2026-08-15, PR #1171). 수신자에게 고지한 wire 계약인데
// 이 경계에 회귀 테스트가 없었다 (`10_34_51` testing W4). 세 상태를 각각 고정한다.
describe('toChatChannelEvent — durationMs 전파', () => {
  const mk = (status: 'completed' | 'failed' | 'cancelled', extra: object) =>
    toChatChannelEvent({
      executionId: 'exec-dur',
      eventType: `execution.${status}`,
      seq: 7,
      payload: {
        triggerId: 'trig-1',
        workflowId: 'wf-1',
        timestamp: '2026-08-15T00:00:00.000Z',
        status,
        ...extra,
      },
    } as unknown as ExecutionChannelEvent);

  it.each([
    ['completed', 4242],
    ['failed', 0],
    ['cancelled', 999],
  ] as const)('%s — 숫자를 그대로 싣는다', (status, ms) => {
    const eia = mk(status, {
      durationMs: ms,
      error: { code: null, message: 'x' },
    });
    expect((eia as { durationMs?: number | null } | null)?.durationMs).toBe(ms);
  });

  it('null 을 그대로 싣는다 — 값을 모르는 것과 필드 없음을 구분한다', () => {
    const eia = mk('completed', { durationMs: null });
    expect(
      (eia as { durationMs?: number | null } | null)?.durationMs,
    ).toBeNull();
  });

  it('레거시(키 부재) 이벤트도 깨지지 않는다', () => {
    // 배포 경계에서 재생되는 이벤트에는 이 키가 없다.
    const eia = mk('completed', {});
    expect(eia).not.toBeNull();
    expect(
      (eia as { durationMs?: number | null } | null)?.durationMs,
    ).toBeUndefined();
  });
});

// 종결 이벤트 세 가지는 `status` 를 싣는다(CLE-EIA-NOTIFY-EVENTS 「종결 이벤트 필드 집합」,
// NERV Task CLE-T-EY292C). 값은 이벤트 종류에서 정한다. 페이로드에 `status` 가 없는 옛 이벤트도
// 같은 값을 받는지 확인해서 페이로드를 그대로 옮기는 구현과 구분한다.
describe('toChatChannelEvent — 종결 이벤트의 status', () => {
  const mk = (eventType: string, extra: object) =>
    toChatChannelEvent({
      executionId: 'exec-status',
      eventType,
      seq: 5,
      payload: {
        triggerId: 'trig-1',
        workflowId: 'wf-1',
        timestamp: '2026-12-03T00:00:00.000Z',
        durationMs: 12,
        ...extra,
      },
    } as unknown as ExecutionChannelEvent);

  const base = {
    executionId: 'exec-status',
    triggerId: 'trig-1',
    workflowId: 'wf-1',
    seq: 5,
    timestamp: '2026-12-03T00:00:00.000Z',
    durationMs: 12,
  };

  it('execution.completed — status: completed', () => {
    expect(mk('execution.completed', {})).toEqual({
      ...base,
      type: 'execution.completed',
      status: 'completed',
    });
  });

  it('execution.failed — status: failed', () => {
    expect(
      mk('execution.failed', {
        error: { code: 'X', message: 'boom', nodeId: 'n1' },
      }),
    ).toEqual({
      ...base,
      type: 'execution.failed',
      status: 'failed',
      error: { code: 'X', message: 'boom', nodeId: 'n1' },
    });
  });

  it('execution.cancelled — status: cancelled', () => {
    expect(
      mk('execution.cancelled', { result: { cancelledBy: 'user' } }),
    ).toEqual({
      ...base,
      type: 'execution.cancelled',
      status: 'cancelled',
      result: { cancelledBy: 'user' },
    });
  });
});

// `execution.completed` 는 `result` 를 싣지 않는다(NERV Task CLE-T-34CP7Q).
// 실행 출력(`result.outputs`) 약속을 거둔 뒤로 완료 이벤트의 필드는 `status` · `durationMs`
// 뿐이다([채팅 채널 어댑터 타입](CLE-CHAT-ADAPTER-TYPES#eiaevent)). 옛 이벤트가 `result` 를
// 실어 와도 채널 이벤트로 옮기지 않는다.
describe('toChatChannelEvent — execution.completed 에 result 가 없다', () => {
  const mk = (extra: object) =>
    toChatChannelEvent({
      executionId: 'exec-done',
      eventType: 'execution.completed',
      seq: 3,
      payload: {
        triggerId: 'trig-1',
        workflowId: 'wf-1',
        timestamp: '2026-11-28T00:00:00.000Z',
        status: 'completed',
        durationMs: 10,
        ...extra,
      },
    } as unknown as ExecutionChannelEvent);

  it.each([
    ['result 가 없는 이벤트', {}],
    ['옛 result.outputs 를 실은 이벤트', { result: { outputs: { a: 1 } } }],
  ])('%s — 채널 이벤트에 result 키를 만들지 않는다', (_label, extra) => {
    const eia = mk(extra);
    expect(eia).not.toBeNull();
    expect(eia).not.toHaveProperty('result');
    expect(eia).toMatchObject({ type: 'execution.completed', durationMs: 10 });
  });
});

// §7.5 / 방안 D — execution.cancelled 의 payload.error (RESUME_*) 전파.
// 채널 어댑터가 graceful 세션 만료 안내로 분기하려면 error.code 가 EIA 이벤트로
// 전달돼야 한다. 일반 cancel (사용자 /cancel 등) 에는 error 미포함.
describe('toChatChannelEvent — execution.cancelled error 전파 (방안 D)', () => {
  const baseEnvelope: Pick<
    ExecutionChannelEvent,
    'executionId' | 'eventType' | 'seq'
  > = {
    executionId: 'exec-1',
    eventType: 'execution.cancelled',
    seq: 11,
  };
  const baseRouting = {
    triggerId: 'trig-1',
    workflowId: 'wf-1',
    timestamp: '2026-05-31T00:00:00.000Z',
  };

  it('payload.error.code=RESUME_INCOMPATIBLE_STATE → error 전파', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        status: 'cancelled',
        result: { cancelledBy: 'system' },
        error: { code: 'RESUME_INCOMPATIBLE_STATE', message: 'expired' },
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.cancelled') throw new Error();
    expect(eia.error).toEqual({
      code: 'RESUME_INCOMPATIBLE_STATE',
      message: 'expired',
    });
  });

  // 시스템 취소의 `error` 는 `{ code, message }` 이고 둘 다 문자열이다(CLE-EIA-NOTIFY-EVENTS,
  // NERV Task `CLE-T-M42X2A`). 타입이 `message` 를 필수로 적으므로 모양이 다른 값은 싣지 않는다.
  // 빠지면 렌더러는 일반 취소 안내로 간다.
  describe('error 모양이 계약과 다르면 싣지 않고 경고한다', () => {
    let warn: jest.SpyInstance;

    beforeEach(() => {
      warn = jest.spyOn(Logger, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
      warn.mockRestore();
    });

    it.each([
      ['message 가 없다', { code: 'RESUME_INCOMPATIBLE_STATE' }],
      ['code 가 문자열이 아니다', { code: 42, message: 'expired' }],
      ['message 가 문자열이 아니다', { code: 'RESUME_FAILED', message: null }],
    ])('%s', (_label, error) => {
      const event: ExecutionChannelEvent = {
        ...baseEnvelope,
        payload: {
          ...baseRouting,
          status: 'cancelled',
          result: { cancelledBy: 'system' },
          error,
        },
      };
      const eia = toChatChannelEvent(event);
      expect(eia).not.toBeNull();
      if (eia?.type !== 'execution.cancelled') throw new Error();
      expect(eia.error).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('exec-1');
    });
  });

  it('payload.error 부재 (일반 cancel) → error 미포함', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        status: 'cancelled',
        result: { cancelledBy: 'user' },
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.cancelled') throw new Error();
    expect(eia.error).toBeUndefined();
  });

  it('payload.error 가 non-object (string) → error 미포함', () => {
    const event: ExecutionChannelEvent = {
      ...baseEnvelope,
      payload: {
        ...baseRouting,
        status: 'cancelled',
        result: { cancelledBy: 'system' },
        error: 'some string',
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.cancelled') throw new Error();
    expect(eia.error).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 2026-05-25 — toChatChannelEvent 의 `execution.ai_message` 분기가 payload 의
// `presentations?: PresentationPayload[]` 필드를 추출하는지 회귀 차단.
// 추출 누락 시 chat-channel renderer 가 event.presentations === undefined 로
// 보아 회귀 ② (AI render_* sequential 발송) 가 실패. SoT: spec §6.5 +
// chat-channel-adapter.md §1.2.
// ---------------------------------------------------------------------------
describe('toChatChannelEvent — execution.ai_message presentations[] 추출 (CCH-MP-01 보강)', () => {
  const baseRouting = {
    triggerId: 'trig-1',
    workflowId: 'wf-1',
    timestamp: '2026-05-25T07:00:00.000Z',
  };

  it('payload.presentations[] 가 있으면 EiaAiMessageEvent.presentations 에 그대로 옮긴다', () => {
    const presentations = [
      {
        type: 'carousel',
        toolCallId: 'tc-1',
        renderedAt: '2026-05-25T07:00:00.000Z',
        payload: { items: [{ title: 'A' }] },
      },
    ];
    const event: ExecutionChannelEvent = {
      executionId: 'exec-1',
      eventType: 'execution.ai_message',
      seq: 7,
      payload: {
        ...baseRouting,
        message: 'hi',
        turnCount: 2,
        presentations,
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.ai_message') throw new Error();
    expect(eia.presentations).toEqual(presentations);
  });

  it('payload.presentations 가 없으면 EiaAiMessageEvent.presentations 미정의 (회귀 차단)', () => {
    const event: ExecutionChannelEvent = {
      executionId: 'exec-1',
      eventType: 'execution.ai_message',
      seq: 7,
      payload: {
        ...baseRouting,
        message: 'hi',
        turnCount: 2,
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.ai_message') throw new Error();
    expect(eia.presentations).toBeUndefined();
  });

  it('payload.presentations 가 non-array (잘못된 타입) → 무시 (presentations 미정의)', () => {
    const event: ExecutionChannelEvent = {
      executionId: 'exec-1',
      eventType: 'execution.ai_message',
      seq: 7,
      payload: {
        ...baseRouting,
        message: 'hi',
        turnCount: 2,
        presentations: 'not-an-array',
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.ai_message') throw new Error();
    expect(eia.presentations).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// W-2 회귀 보호: fanout seam 에서 strip 된 llmCalls 가 toChatChannelEvent 를
// 거쳐 EiaAiMessageEvent 에도 나타나지 않음을 검증.
//
// llmCalls 는 WebsocketService.emitExecutionEvent 의 fanout seam 에서 이미
// strip 되므로, dispatcher 가 받는 ExecutionChannelEvent.payload 에는 도달하지
// 않는다. 본 테스트는 strip 이 실패한 경우(방어)에도 dispatcher 의 변환 결과
// (EiaAiMessageEvent) 에 llmCalls 가 없음을 단언한다 (이중 방어).
// SoT: WS spec §4.4 strip-only / EIA §6.5 / chat-channel CCH-MP-01.
// ---------------------------------------------------------------------------
describe('toChatChannelEvent — execution.ai_message llmCalls 미포함 회귀 (W-2)', () => {
  const baseRouting = {
    triggerId: 'trig-1',
    workflowId: 'wf-1',
    timestamp: '2026-06-03T09:00:00.000Z',
  };

  it('payload 에 llmCalls 가 있어도 EiaAiMessageEvent 에 llmCalls 없음 (strip 이 실패한 경우 방어)', () => {
    // 실제 운용에서는 fanout seam strip 이 먼저 제거하지만,
    // 만약 strip 이 실패해 payload 에 llmCalls 가 남아 있더라도
    // dispatcher 의 변환이 llmCalls 를 전달하지 않는지 검증.
    const event: ExecutionChannelEvent = {
      executionId: 'exec-llm',
      eventType: 'execution.ai_message',
      seq: 3,
      payload: {
        ...baseRouting,
        message: 'hello',
        turnCount: 1,
        messages: [{ role: 'assistant', content: 'hello' }],
        metadata: { model: 'claude' },
        llmCalls: [
          {
            requestPayload: { system: 'SECRET SYSTEM PROMPT', messages: [] },
            responsePayload: { content: 'hello' },
            durationMs: 150,
          },
        ],
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.ai_message') throw new Error();
    // EiaAiMessageEvent 에 llmCalls 가 없어야 한다
    expect(eia).not.toHaveProperty('llmCalls');
    // 정상 필드는 보존
    expect(eia.message).toBe('hello');
    expect(eia.turnCount).toBe(1);
  });

  it('정상 경로 (llmCalls 없는 payload) — message/turnCount/metadata 보존', () => {
    const event: ExecutionChannelEvent = {
      executionId: 'exec-normal',
      eventType: 'execution.ai_message',
      seq: 4,
      payload: {
        ...baseRouting,
        message: 'world',
        turnCount: 2,
        metadata: { model: 'claude-3' },
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.ai_message') throw new Error();
    expect(eia).not.toHaveProperty('llmCalls');
    expect(eia.message).toBe('world');
    expect(eia.metadata).toEqual({ model: 'claude-3' });
  });
});

// ---------------------------------------------------------------------------
// 2026-05-25 — chat-channel-internal listener (CCH-AD-07 / CCH-MP-06)
// presentation 노드 (carousel/table/chart/template) 비-blocking 완료 시
// `execution.node.completed` 를 in-process WS Subject 에서 추가 픽업해
// `ChatChannelInternalEvent` 로 변환. blocking 케이스는 sub-filter 가
// 사전 제외 (status === 'waiting_for_input' → null).
// SoT: spec/conventions/chat-channel-adapter.md §1.3 / §3 / §R-CCA-7,
//      spec/5-system/15-chat-channel.md §3.1 CCH-AD-07 / §3.3 CCH-MP-06.
// ---------------------------------------------------------------------------
describe('toChatChannelEvent — execution.node.completed (chat-channel-internal, CCH-AD-07)', () => {
  const baseRouting = {
    triggerId: 'trig-1',
    workflowId: 'wf-1',
    timestamp: '2026-05-25T07:00:00.000Z',
  };

  // template / carousel / table / chart 4종은 각각 동일 패턴으로 정상 픽업
  it('template 비-blocking 완료 → ChatChannelInternalEvent (output.rendered 보존)', () => {
    const event: ExecutionChannelEvent = {
      executionId: 'exec-tmpl',
      eventType: 'execution.node.completed',
      seq: 3,
      payload: {
        ...baseRouting,
        nodeId: 'node-tmpl',
        nodeType: 'template',
        nodeLabel: '템플릿 2',
        output: { rendered: '카페24와 날씨에 대한 문의가 가능해요.' },
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).not.toBeNull();
    if (eia?.type !== 'execution.node.completed') throw new Error();
    expect(eia.node).toEqual({
      id: 'node-tmpl',
      type: 'template',
      label: '템플릿 2',
    });
    expect(eia.output).toEqual({
      rendered: '카페24와 날씨에 대한 문의가 가능해요.',
    });
    expect(eia.triggerId).toBe('trig-1');
    expect(eia.workflowId).toBe('wf-1');
    expect(eia.executionId).toBe('exec-tmpl');
  });

  it.each(['carousel', 'table', 'chart'] as const)(
    '%s 비-blocking 완료 → ChatChannelInternalEvent (output 보존)',
    (nodeType) => {
      const event: ExecutionChannelEvent = {
        executionId: `exec-${nodeType}`,
        eventType: 'execution.node.completed',
        seq: 4,
        payload: {
          ...baseRouting,
          nodeId: `node-${nodeType}`,
          nodeType,
          output: { payload: { items: [{ title: 'a' }] } },
        },
      };
      const eia = toChatChannelEvent(event);
      expect(eia).not.toBeNull();
      if (eia?.type !== 'execution.node.completed') throw new Error();
      expect(eia.node.type).toBe(nodeType);
    },
  );

  it('기본 출력으로 끝난 presentation 노드 → null (표시 내용이 아니다)', () => {
    expect(
      toChatChannelEvent({
        executionId: 'exec-default',
        eventType: 'execution.node.completed',
        seq: 4,
        payload: {
          ...baseRouting,
          nodeId: 'node-tmpl',
          nodeType: 'template',
          output: { rendered: '대신 쓸 값' },
          error: '템플릿을 그리지 못했다',
        },
      }),
    ).toBeNull();
  });

  // sub-filter: presentation 4종 외 nodeType 은 null (다른 노드 발화 안 함)
  it('비-presentation 노드 (ai_agent / code / http) → null (sub-filter 제외)', () => {
    for (const nodeType of ['ai_agent', 'code', 'http_request', 'form']) {
      const event: ExecutionChannelEvent = {
        executionId: 'exec-other',
        eventType: 'execution.node.completed',
        seq: 1,
        payload: {
          ...baseRouting,
          nodeId: 'node-other',
          nodeType,
          output: { result: 'ok' },
        },
      };
      const eia = toChatChannelEvent(event);
      expect(eia).toBeNull();
    }
  });

  // blocking 케이스 사전 제외 — execution.waiting_for_input 이 별도 처리
  it('output.status === "waiting_for_input" (blocking) → null (별도 흐름 처리)', () => {
    const event: ExecutionChannelEvent = {
      executionId: 'exec-block',
      eventType: 'execution.node.completed',
      seq: 2,
      payload: {
        ...baseRouting,
        nodeId: 'node-carousel-block',
        nodeType: 'carousel',
        output: {
          status: 'waiting_for_input',
          payload: { items: [] },
          buttonConfig: { buttons: [{ id: 'a', label: 'A' }] },
        },
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).toBeNull();
  });

  // base contract: triggerId/workflowId 없으면 base 가드로 null
  it('triggerId 누락 → null', () => {
    const event: ExecutionChannelEvent = {
      executionId: 'exec-x',
      eventType: 'execution.node.completed',
      seq: 1,
      payload: {
        workflowId: 'wf-1',
        timestamp: '2026-05-25T00:00:00.000Z',
        nodeId: 'node-tmpl',
        nodeType: 'template',
        output: { rendered: 'x' },
      },
    };
    const eia = toChatChannelEvent(event);
    expect(eia).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// §4.1 native modal 게이팅 — waiting_for_input(form) 도착 시 renderNode 결과를 보고
// form_modal → pendingFormModal persist, form_prompt → formState persist.
// SoT: spec/conventions/chat-channel-adapter.md §4.1.
// ---------------------------------------------------------------------------
/**
 * dispatcher 테스트용 공통 배선. 생성자 인자 5개와 fixture shape 이 한 곳에만 있도록 모은다 —
 * 종전에는 두 describe 가 같은 배선을 각자 복제하고 있었다(`14_01_46` maintainability WARNING 2).
 *
 * 두 축만 옵션으로 연다:
 *  - `renderResult` — adapter.renderNode 가 돌려줄 메시지 (기본 없음)
 *  - `lookupState`  — conversationService.lookup 이 돌려줄 상태 (기본 undefined = 대화 없음)
 *  - `chatChannel`  — 저장된 `config.chatChannel` (기본 `{ provider: 'slack' }`)
 *  - `chatChannelHealth` — 디스패치 시작 때 읽는 채널 건강도 (기본 `'healthy'`)
 */
function buildDispatcherHarness(
  opts: {
    renderResult?: ChannelMessage[];
    lookupState?: Record<string, unknown>;
    chatChannel?: Record<string, unknown>;
    chatChannelHealth?: 'unknown' | 'healthy' | 'degraded';
  } = {},
) {
  const state = opts.lookupState;
  const upsert = jest.fn(async () => undefined);
  const conversationService = {
    lookup: jest.fn(async () => state),
    upsert,
    clearExecutionIdIfMatches: jest.fn(async () => true),
    // 서비스의 compare-and-set 판정(대화가 그 실행을 가리킬 때만 고친다)만 흉내 낸다. 읽은 뒤 끼는
    // 경합은 `channel-conversation.service.spec.ts` 와 e2e 가 본다.
    updateIfExecutionMatches: jest.fn(
      async (
        _triggerId: string,
        _conversationKey: string,
        executionId: string,
        mutate: (s: Record<string, unknown>) => void,
      ) => {
        if (!state || state.executionId !== executionId) return false;
        mutate(state);
        return true;
      },
    ),
  };
  const adapter = {
    provider: 'slack',
    supportsNativeForm: true,
    renderNode: jest.fn(async () => opts.renderResult ?? []),
    sendMessage: jest.fn(async () => ({
      externalMsgId: 'm',
      sentAt: '2026-05-28T00:00:00Z',
    })),
  };
  const triggerRepository = {
    findOne: jest.fn(async () => ({
      id: 'trig-1',
      workspaceId: 'ws',
      workflowId: 'wf-1',
      config: { chatChannel: opts.chatChannel ?? { provider: 'slack' } },
      chatChannelHealth: opts.chatChannelHealth ?? 'healthy',
    })),
    update: jest.fn(async () => undefined),
  };
  const dispatcher = new ChatChannelDispatcher(
    { executionEvents$: { subscribe: jest.fn() } } as never,
    { get: jest.fn(() => adapter) } as never,
    { has: jest.fn(() => true) } as never,
    conversationService as never,
    triggerRepository as never,
  );
  return {
    dispatcher,
    adapter,
    state,
    upsert,
    triggerRepository,
    conversationService,
  };
}

/**
 * `handle` 은 dispatcher 의 private 메서드다. 로그 레벨 분기·form persist 처럼 **호출부의
 * 판단**을 보는 테스트는 이 진입점을 거쳐야만 도달한다. 캐스트가 4곳에 복제돼 있던 것을
 * 한 자리로 모은다 (ai-review `18_38_10` maintainability INFO 9).
 */
function callHandle(
  dispatcher: unknown,
  event: ExecutionChannelEvent,
): Promise<void> {
  return (
    dispatcher as { handle: (e: ExecutionChannelEvent) => Promise<void> }
  ).handle(event);
}

/**
 * `toChatChannelEvent` 가 null 을 돌려줄 때 dispatcher 가 **debug 로 격하할지 warn 으로
 * 남길지** 가르는 분기(`isSubFilterNull`).
 *
 * 이 분기는 standalone `toChatChannelEvent` 테스트로는 도달할 수 없다 — 그 함수는 null 만
 * 돌려주고, "그 null 을 어떤 로그 레벨로 다룰지" 는 호출부의 판단이기 때문이다.
 * 그래서 `handle()` 를 통해 본다.
 *
 * **두 방향을 다 본다.** 한쪽만 고정하면 삼항을 뒤집는 회귀(정상 skip 을 warn 으로 쏟아내거나,
 * 진짜 에러를 debug 로 묻어 버리거나)가 절반은 통과한다. 전자는 운영 로그 노이즈, 후자는
 * 회귀 신호 유실 — 둘 다 이 분기가 막으려던 것이다.
 */
describe('ChatChannelDispatcher.handle — toChatChannelEvent null 의 로그 레벨 분기', () => {
  function buildNullEvent(
    eventType: string,
    extra: Record<string, unknown>,
  ): ExecutionChannelEvent {
    return {
      executionId: 'exec-1',
      eventType,
      seq: 1,
      payload: {
        triggerId: 'trig-1',
        workflowId: 'wf-1',
        timestamp: '2026-05-28T00:00:00Z',
        ...extra,
      },
      routing: { chatChannel: { provider: 'slack', conversationKey: 'D1' } },
    } as ExecutionChannelEvent;
  }

  it('execution.node.completed 의 sub-filter null 은 debug 로 격하 (warn 아님)', async () => {
    const { dispatcher } = buildDispatcherHarness();
    const debugSpy = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    try {
      // 비-presentation 노드 타입 → toChatChannelEvent 가 정상적으로 null.
      await callHandle(
        dispatcher,
        buildNullEvent('execution.node.completed', {
          nodeId: 'n1',
          nodeType: 'http_request',
        }),
      );
      expect(debugSpy).toHaveBeenCalledWith(
        expect.stringContaining('toChatChannelEvent null'),
      );
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('toChatChannelEvent null'),
      );
    } finally {
      debugSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('그 외 eventType 의 null 은 warn 유지 (에러성 신호라 묻지 않는다)', async () => {
    const { dispatcher } = buildDispatcherHarness();
    const debugSpy = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    try {
      // message 가 string 이 아니라 toChatChannelEvent 가 null — 에러성.
      await callHandle(
        dispatcher,
        buildNullEvent('execution.ai_message', { message: { not: 'string' } }),
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('toChatChannelEvent null'),
      );
      expect(debugSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('toChatChannelEvent null'),
      );
    } finally {
      debugSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});

describe('ChatChannelDispatcher.handle — form 게이팅 state persist', () => {
  function buildDispatcher(renderResult: ChannelMessage[]) {
    const lookupState: Record<string, unknown> = {
      executionId: 'exec-1',
      threadId: 'default',
      channelUserKey: 'U1',
      startedAt: '2026-05-28T00:00:00Z',
      lastUpdateAt: '2026-05-28T00:00:00Z',
    };
    const { dispatcher, upsert, conversationService } = buildDispatcherHarness({
      renderResult,
      lookupState,
    });
    return { dispatcher, state: lookupState, upsert, conversationService };
  }

  const formEvent: ExecutionChannelEvent = {
    executionId: 'exec-1',
    eventType: 'execution.waiting_for_input',
    seq: 1,
    payload: {
      triggerId: 'trig-1',
      workflowId: 'wf-1',
      timestamp: '2026-05-28T00:00:00Z',
      waitingNodeId: 'node-form',
      waitingNodeType: 'form',
      interactionType: 'form',
      nodeOutput: {
        config: { fields: [{ name: 'email', label: 'Email', type: 'email' }] },
      },
    },
    routing: { chatChannel: { provider: 'slack', conversationKey: 'D1' } },
  };

  it('renderNode → form_modal → pendingFormModal persist (formState 미설정)', async () => {
    const formModalMsg: ChannelMessage = {
      conversationKey: '',
      body: {
        kind: 'form_modal',
        openLabel: '양식 작성하기',
        formConfig: {
          fields: [{ name: 'email', label: 'Email', type: 'email' }],
        },
      },
    };
    const { dispatcher, state, upsert, conversationService } = buildDispatcher([
      formModalMsg,
    ]);
    await callHandle(dispatcher, formEvent);
    // 읽고 통째로 쓰지 않고 compare-and-set 으로 고친다(NERV Task `CLE-T-CVJXDE`).
    expect(conversationService.updateIfExecutionMatches).toHaveBeenCalledWith(
      'trig-1',
      'D1',
      'exec-1',
      expect.any(Function),
    );
    expect(upsert).not.toHaveBeenCalled();
    expect(conversationService.lookup).not.toHaveBeenCalled();
    expect(state.pendingFormModal).toMatchObject({ nodeId: 'node-form' });
    expect(
      (state.pendingFormModal as { fields: unknown[] }).fields,
    ).toHaveLength(1);
    expect(state.formState).toBeUndefined();
  });

  it('renderNode → form_prompt → formState persist (pendingFormModal 미설정)', async () => {
    const formPromptMsg: ChannelMessage = {
      conversationKey: '',
      body: { kind: 'form_prompt', fieldName: 'email', label: 'Email' },
    };
    const { dispatcher, state } = buildDispatcher([formPromptMsg]);
    await callHandle(dispatcher, formEvent);
    expect(state.formState).toMatchObject({
      nodeId: 'node-form',
      currentFieldIdx: 0,
    });
    expect(state.pendingFormModal).toBeUndefined();
  });

  // 근거: NERV Task `CLE-T-V4WVF2` · `CLE-T-CVJXDE`. `/start` 가 이 실행을 취소하고 대화를 새 실행에
  // 이었거나 `/cancel` 이 매핑을 비운 뒤 이 실행의 폼 이벤트가 늦게 올 수 있다. 대화가 다른 실행을
  // 가리키면 덮어쓰지 않는다. 읽은 뒤 쓰기 전에 끼는 경합은 서비스의 compare-and-set 이 막고
  // `channel-conversation.service.spec.ts` 와 e2e 가 본다.
  describe('대화가 이 이벤트의 실행을 가리키지 않으면', () => {
    const formModalMsg: ChannelMessage = {
      conversationKey: '',
      body: {
        kind: 'form_modal',
        openLabel: '양식 작성하기',
        formConfig: {
          fields: [{ name: 'email', label: 'Email', type: 'email' }],
        },
      },
    };
    const stateOf = (executionId: string | null): Record<string, unknown> => ({
      executionId,
      threadId: 'default',
      channelUserKey: 'U1',
      startedAt: '2026-05-28T00:00:00Z',
      lastUpdateAt: '2026-05-28T00:00:00Z',
    });

    it.each([
      ['다른 실행(exec-new)', 'exec-new'],
      ['비워진 매핑(null)', null],
    ])(
      '%s 을 가리키면 pendingFormModal · formState 를 고치지 않고 저장도 하지 않는다',
      async (_label, executionId) => {
        const lookupState = stateOf(executionId);
        const { dispatcher, upsert, conversationService } =
          buildDispatcherHarness({
            renderResult: [formModalMsg],
            lookupState,
          });

        await callHandle(dispatcher, formEvent);

        expect(
          conversationService.updateIfExecutionMatches,
        ).toHaveBeenCalledWith('trig-1', 'D1', 'exec-1', expect.any(Function));
        expect(lookupState.pendingFormModal).toBeUndefined();
        expect(lookupState.formState).toBeUndefined();
        expect(lookupState.executionId).toBe(executionId);
        expect(upsert).not.toHaveBeenCalled();
      },
    );

    it('폼 안내 메시지는 그대로 보낸다 — 상태만 건드리지 않는다', async () => {
      const { dispatcher, adapter } = buildDispatcherHarness({
        renderResult: [formModalMsg],
        lookupState: stateOf('exec-new'),
      });

      await callHandle(dispatcher, formEvent);

      expect(adapter.sendMessage).toHaveBeenCalledTimes(1);
    });
  });
});

// 근거: [시크릿 저장소 「규칙」](CLE-INT-SECRET#규칙)
// NERV Task `CLE-T-XYR067`. 저장된 행에 다른 트리거의 봇 토큰 참조가 남아 있어도 발송은 그 토큰을 쓰지 않는다.
describe('ChatChannelDispatcher.handle — 저장된 시크릿 참조', () => {
  const aiMessageEvent: ExecutionChannelEvent = {
    executionId: 'exec-1',
    eventType: 'execution.ai_message',
    seq: 1,
    payload: {
      triggerId: 'trig-1',
      workflowId: 'wf-1',
      timestamp: '2026-05-28T00:00:00Z',
      message: 'hi',
    },
    routing: { chatChannel: { provider: 'slack', conversationKey: 'D1' } },
  };
  const textMessage: ChannelMessage = {
    conversationKey: '',
    body: { kind: 'text', text: 'hi' },
  };

  it('다른 트리거의 botTokenRef 가 저장돼 있으면 자기 트리거의 참조로 발송한다', async () => {
    const { dispatcher, adapter } = buildDispatcherHarness({
      renderResult: [textMessage],
      chatChannel: {
        provider: 'slack',
        botTokenRef: 'secret://triggers/trig-victim/bot-token',
        inboundSigningRef: 'secret://triggers/trig-victim/inbound-signing',
      },
    });
    const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    try {
      await callHandle(dispatcher, aiMessageEvent);
    } finally {
      errorSpy.mockRestore();
    }

    expect(adapter.sendMessage).toHaveBeenCalledTimes(1);
    expect(adapter.sendMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        botTokenRef: 'secret://triggers/trig-1/bot-token',
        inboundSigningRef: 'secret://triggers/trig-1/inbound-signing',
      }),
    );
    expect(adapter.renderNode).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        botTokenRef: 'secret://triggers/trig-1/bot-token',
      }),
    );
  });
});

// 근거: NERV Task `CLE-T-V4WVF2`. /start 가 기존 실행을 취소하고 새 실행을 대화에 이은 뒤 옛 실행의
// 종결 이벤트가 늦게 와도 새 실행의 매핑을 지우면 안 된다. 대화가 아직 그 실행을 가리킬 때만 비운다.
describe('ChatChannelDispatcher.handle — 종결 이벤트의 대화 매핑 정리', () => {
  function buildTerminalEvent(
    eventType: string,
    payload: Record<string, unknown> = {},
  ): ExecutionChannelEvent {
    return {
      executionId: 'exec-old',
      eventType,
      seq: 9,
      payload: {
        triggerId: 'trig-1',
        workflowId: 'wf-1',
        timestamp: '2026-10-10T00:00:00Z',
        ...payload,
      },
      routing: { chatChannel: { provider: 'slack', conversationKey: 'D1' } },
    } as ExecutionChannelEvent;
  }

  it.each([
    ['execution.completed', { status: 'completed' }],
    [
      'execution.failed',
      { status: 'failed', error: { code: 'NODE_FAILED', message: 'x' } },
    ],
    [
      'execution.cancelled',
      { status: 'cancelled', result: { cancelledBy: 'user' } },
    ],
  ])(
    '%s 는 대화가 그 실행을 가리킬 때만 매핑을 비운다',
    async (eventType, payload) => {
      const { dispatcher, conversationService } = buildDispatcherHarness();

      await callHandle(dispatcher, buildTerminalEvent(eventType, payload));

      expect(
        conversationService.clearExecutionIdIfMatches,
      ).toHaveBeenCalledWith('trig-1', 'D1', 'exec-old');
      expect(conversationService.upsert).not.toHaveBeenCalled();
    },
  );

  it('종결이 아닌 이벤트는 매핑을 건드리지 않는다', async () => {
    const { dispatcher, conversationService } = buildDispatcherHarness();

    await callHandle(
      dispatcher,
      buildTerminalEvent('execution.ai_message', {
        message: 'hi',
        nodeId: 'n1',
      }),
    );

    expect(
      conversationService.clearExecutionIdIfMatches,
    ).not.toHaveBeenCalled();
    expect(conversationService.upsert).not.toHaveBeenCalled();
  });
});

// 근거: [응답 자격 증명 마스킹 §6 「라우팅 정보는 payload 밖에 둔다」](CLE-API-EGRESS-PIPELINE). NERV Task `CLE-T-DV6PN7`.
// 발송 대상은 이벤트의 `routing.chatChannel` 에서만 찾는다. payload 에 같은 모양의 값이 있어도 쓰지 않는다.
describe('ChatChannelDispatcher.handle — 라우팅 정보는 event.routing 에서 읽는다', () => {
  const textMessage: ChannelMessage = {
    conversationKey: '',
    body: { kind: 'text', text: 'hi' },
  };
  function aiMessage(
    extra: Partial<ExecutionChannelEvent>,
  ): ExecutionChannelEvent {
    return {
      executionId: 'exec-1',
      eventType: 'execution.ai_message',
      seq: 1,
      payload: {
        triggerId: 'trig-1',
        workflowId: 'wf-1',
        timestamp: '2026-11-20T00:00:00Z',
        message: 'hi',
      },
      ...extra,
    };
  }

  it('routing.chatChannel.conversationKey 로 발송한다', async () => {
    const { dispatcher, adapter } = buildDispatcherHarness({
      renderResult: [textMessage],
    });
    await callHandle(
      dispatcher,
      aiMessage({
        routing: { chatChannel: { provider: 'slack', conversationKey: 'D1' } },
      }),
    );

    expect(adapter.sendMessage).toHaveBeenCalledTimes(1);
    expect(adapter.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ conversationKey: 'D1' }),
      expect.anything(),
    );
  });

  it('routing 이 없으면 payload 의 chatChannel 이 있어도 발송하지 않고 경고를 남긴다', async () => {
    const { dispatcher, adapter } = buildDispatcherHarness({
      renderResult: [textMessage],
    });
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    try {
      await callHandle(
        dispatcher,
        aiMessage({
          payload: {
            triggerId: 'trig-1',
            workflowId: 'wf-1',
            timestamp: '2026-11-20T00:00:00Z',
            message: 'hi',
            chatChannel: { provider: 'slack', conversationKey: 'D1' },
          },
        }),
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('routing.chatChannel.conversationKey 없음'),
      );
    } finally {
      warnSpy.mockRestore();
    }
    expect(adapter.sendMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['chatChannel 이 비어 있다', { chatChannel: {} }],
    [
      'conversationKey 가 빈 문자열이다',
      { chatChannel: { conversationKey: '' } },
    ],
    ['conversationKey 가 숫자다', { chatChannel: { conversationKey: 123 } }],
  ])(
    'routing 이 비정상이면(%s) 발송하지 않고 경고를 남긴다',
    async (_name, routing) => {
      const { dispatcher, adapter } = buildDispatcherHarness({
        renderResult: [textMessage],
      });
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      try {
        await callHandle(
          dispatcher,
          aiMessage({
            routing: routing as unknown as ExecutionChannelEvent['routing'],
          }),
        );
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('routing.chatChannel.conversationKey 없음'),
        );
      } finally {
        warnSpy.mockRestore();
      }
      expect(adapter.sendMessage).not.toHaveBeenCalled();
    },
  );
});

/**
 * 아웃바운드 발송 뒤의 healthy 승격(NERV Task `CLE-T-GNQWEF`).
 *
 * 승격 조건은 «이 디스패치에서 보낸 메시지가 하나 이상이고 실패가 없다» 이다. 시작 때 읽은 건강도
 * 스냅샷만 보면 같은 디스패치의 `markDegraded` 를 마지막에 `healthy` 로 덮는다. 결정은 사용자가
 * 2026-11-26 조율 세션에서 정했다(실패가 하나라도 있으면 올리지 않는다, 0건 발송도 올리지 않는다).
 */
describe('ChatChannelDispatcher.handle — 발송 뒤 healthy 승격', () => {
  const textMessage = (text: string): ChannelMessage => ({
    conversationKey: '',
    body: { kind: 'text', text },
  });
  const aiMessageEvent: ExecutionChannelEvent = {
    executionId: 'exec-1',
    eventType: 'execution.ai_message',
    seq: 1,
    payload: {
      triggerId: 'trig-1',
      workflowId: 'wf-1',
      timestamp: '2026-11-26T00:00:00Z',
      message: 'hi',
    },
    routing: { chatChannel: { provider: 'slack', conversationKey: 'D1' } },
  };

  /** `triggerRepository.update` 로 쓴 건강도 값을 호출 순서대로 모은다. */
  function healthWrites(update: jest.Mock): unknown[] {
    return update.mock.calls.map(
      (call: unknown[]) =>
        (call[1] as { chatChannelHealth?: unknown }).chatChannelHealth,
    );
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(['degraded', 'unknown'] as const)(
    '%s 에서 보낸 메시지가 모두 성공하면 healthy 로 올리고 last_error 를 지운다',
    async (health) => {
      const { dispatcher, triggerRepository } = buildDispatcherHarness({
        renderResult: [textMessage('a'), textMessage('b')],
        chatChannelHealth: health,
      });
      await callHandle(dispatcher, aiMessageEvent);

      expect(triggerRepository.update).toHaveBeenCalledTimes(1);
      expect(triggerRepository.update).toHaveBeenCalledWith(
        { id: 'trig-1' },
        { chatChannelHealth: 'healthy', chatChannelLastError: null },
      );
    },
  );

  it('이미 healthy 면 다시 쓰지 않는다', async () => {
    const { dispatcher, triggerRepository } = buildDispatcherHarness({
      renderResult: [textMessage('a')],
      chatChannelHealth: 'healthy',
    });
    await callHandle(dispatcher, aiMessageEvent);

    expect(triggerRepository.update).not.toHaveBeenCalled();
  });

  it('보낸 메시지가 모두 실패하면 degraded 를 healthy 로 덮지 않는다', async () => {
    const { dispatcher, adapter, triggerRepository } = buildDispatcherHarness({
      renderResult: [textMessage('a'), textMessage('b')],
      chatChannelHealth: 'degraded',
    });
    adapter.sendMessage.mockRejectedValue(new Error('provider 503'));
    await callHandle(dispatcher, aiMessageEvent);

    expect(healthWrites(triggerRepository.update)).toEqual([
      'degraded',
      'degraded',
    ]);
  });

  it('앞 메시지가 실패하고 뒤 메시지가 성공해도 healthy 로 올리지 않는다', async () => {
    const { dispatcher, adapter, triggerRepository } = buildDispatcherHarness({
      renderResult: [textMessage('a'), textMessage('b')],
      chatChannelHealth: 'unknown',
    });
    adapter.sendMessage
      .mockRejectedValueOnce(new Error('provider 503'))
      .mockResolvedValueOnce({
        externalMsgId: 'm',
        sentAt: '2026-11-26T00:00:00Z',
      });
    await callHandle(dispatcher, aiMessageEvent);

    expect(adapter.sendMessage).toHaveBeenCalledTimes(2);
    expect(healthWrites(triggerRepository.update)).toEqual(['degraded']);
    expect(triggerRepository.update).toHaveBeenCalledWith(
      { id: 'trig-1' },
      { chatChannelHealth: 'degraded', chatChannelLastError: 'provider 503' },
    );
  });

  it('renderNode 가 메시지를 내지 않으면 건강도를 쓰지 않는다', async () => {
    const { dispatcher, adapter, triggerRepository } = buildDispatcherHarness({
      renderResult: [],
      chatChannelHealth: 'degraded',
    });
    await callHandle(dispatcher, aiMessageEvent);

    expect(adapter.sendMessage).not.toHaveBeenCalled();
    expect(triggerRepository.update).not.toHaveBeenCalled();
  });

  it('빈 본문이라 모두 건너뛰어 보낸 메시지가 없으면 건강도를 쓰지 않는다', async () => {
    const { dispatcher, adapter, triggerRepository } = buildDispatcherHarness({
      renderResult: [textMessage('  ')],
      chatChannelHealth: 'unknown',
    });
    await callHandle(dispatcher, aiMessageEvent);

    expect(adapter.sendMessage).not.toHaveBeenCalled();
    expect(triggerRepository.update).not.toHaveBeenCalled();
  });
});

/**
 * listener 레지스트리에 없는 트리거의 이벤트(NERV Task `CLE-T-0VHD0T`).
 *
 * `WebsocketService.registerExecutionRouting` 은 채팅 채널이 아닌 트리거(일반 웹훅 · 스케줄)로 시작한
 * 실행에도 `payload.triggerId` 를 붙인다. `routing.chatChannel` 은 채팅 채널로 시작한 실행에만 붙는다.
 * 레지스트리에 없는 트리거의 이벤트 중 채팅 채널 실행만 경고한다. 그 경고는 CLE-CHAT-CORE R-CC-30
 * 재검토 조건(전파 메시지 유실)을 관찰하는 수단이라 다른 실행의 소음이 섞이면 안 된다.
 */
describe('ChatChannelDispatcher.handle — listener 레지스트리에 없는 트리거', () => {
  function buildMissDispatcher() {
    const triggerRepository = { findOne: jest.fn() };
    const dispatcher = new ChatChannelDispatcher(
      { executionEvents$: { subscribe: jest.fn() } } as never,
      { get: jest.fn() } as never,
      { has: jest.fn(() => false) } as never,
      {} as never,
      triggerRepository as never,
    );
    return { dispatcher, triggerRepository };
  }

  function completedEvent(
    routing?: ExecutionChannelEvent['routing'],
  ): ExecutionChannelEvent {
    return {
      executionId: 'exec-1',
      eventType: 'execution.completed',
      seq: 1,
      payload: { triggerId: 'trig-webhook', workflowId: 'wf-1' },
      ...(routing ? { routing } : {}),
    } as ExecutionChannelEvent;
  }

  afterEach(() => jest.restoreAllMocks());

  it('채팅 채널 실행이 아니면(routing.chatChannel 없음) 경고 없이 debug 로 건너뛴다', async () => {
    const { dispatcher, triggerRepository } = buildMissDispatcher();
    const debug = jest
      .spyOn(Logger.prototype, 'debug')
      .mockImplementation(() => undefined);
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await callHandle(dispatcher, completedEvent());

    expect(warn).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledWith(
      expect.stringContaining('채팅 채널 실행이 아니다'),
    );
    expect(triggerRepository.findOne).not.toHaveBeenCalled();
  });

  it('채팅 채널 실행이면 지금처럼 registry miss 를 warn 으로 남긴다', async () => {
    const { dispatcher, triggerRepository } = buildMissDispatcher();
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await callHandle(
      dispatcher,
      completedEvent({
        chatChannel: { provider: 'slack', conversationKey: 'D1' },
      } as ExecutionChannelEvent['routing']),
    );

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('listenerRegistry miss'),
    );
    expect(triggerRepository.findOne).not.toHaveBeenCalled();
  });
});
