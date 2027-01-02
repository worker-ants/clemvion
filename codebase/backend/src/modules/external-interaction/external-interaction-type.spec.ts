import {
  toExternalNodeOutput,
  toExternalWaitingEvent,
  withPendingFormToolCall,
} from './external-interaction-type';
import type { ExecutionChannelEvent } from '../websocket/websocket-events.types';

/**
 * 외부 경로의 대기 표면 합침. 근거: [인터랙션 타입 레지스트리 「엔진 다섯 값과 외부 세 값」](CLE-IX-TYPES),
 * [WebSocket 대기 이벤트 「SOP 에이전트 노드」](CLE-API-WS-EVENTS-WAITING).
 */

function waitingEvent(payload: Record<string, unknown>): ExecutionChannelEvent {
  return {
    executionId: 'exec-1',
    eventType: 'execution.waiting_for_input',
    seq: 3,
    payload,
  };
}

describe('toExternalNodeOutput', () => {
  it('interactionType · meta.interactionType 을 합치고 나머지 키는 그대로 둔다', () => {
    const conversationConfig = { pendingConfirmations: [{ caseId: 'c' }] };
    const source = {
      interactionType: 'sop_confirmation',
      meta: { interactionType: 'sop_confirmation', turnDebug: [] },
      conversationConfig,
    };
    const result = toExternalNodeOutput(source);
    expect(result).toEqual({
      interactionType: 'ai_conversation',
      meta: { interactionType: 'ai_conversation', turnDebug: [] },
      conversationConfig,
    });
    expect(source.interactionType).toBe('sop_confirmation');
    expect(source.meta.interactionType).toBe('sop_confirmation');
  });

  it('AI 가 띄운 폼의 대기(ai_form_render)도 합치고 폼은 그대로 둔다', () => {
    const conversationConfig = {
      pendingFormToolCall: { toolCallId: 't1', formConfig: { fields: [] } },
    };
    const source = {
      interactionType: 'ai_form_render',
      meta: { interactionType: 'ai_form_render' },
      conversationConfig,
    };
    expect(toExternalNodeOutput(source)).toEqual({
      interactionType: 'ai_conversation',
      meta: { interactionType: 'ai_conversation' },
      conversationConfig,
    });
    expect(source.interactionType).toBe('ai_form_render');
  });

  it.each(['ai_conversation', 'form', 'buttons'])(
    '합칠 값이 없으면(%s) 같은 객체를 돌려준다',
    (interactionType) => {
      const source = { interactionType, meta: { interactionType } };
      expect(toExternalNodeOutput(source)).toBe(source);
    },
  );
});

describe('toExternalWaitingEvent', () => {
  it('최상위 · nodeOutput 의 sop_confirmation 을 합친 사본을 만들고 원본은 그대로 둔다', () => {
    const event = waitingEvent({
      interactionType: 'sop_confirmation',
      waitingNodeId: 'n1',
      nodeOutput: {
        interactionType: 'sop_confirmation',
        conversationConfig: { pendingChoices: [] },
      },
    });
    const result = toExternalWaitingEvent(event);
    expect(result).not.toBe(event);
    expect(result).toEqual({
      ...event,
      payload: {
        interactionType: 'ai_conversation',
        waitingNodeId: 'n1',
        nodeOutput: {
          interactionType: 'ai_conversation',
          conversationConfig: { pendingChoices: [] },
        },
      },
    });
    expect(event.payload.interactionType).toBe('sop_confirmation');
  });

  it('nodeOutput 이 없어도 최상위 값만 합친다', () => {
    const result = toExternalWaitingEvent(
      waitingEvent({ interactionType: 'sop_confirmation' }),
    );
    expect(result.payload).toEqual({ interactionType: 'ai_conversation' });
  });

  it.each([
    ['다른 대기 표면', waitingEvent({ interactionType: 'form' })],
    [
      '대기가 아닌 이벤트',
      {
        executionId: 'exec-1',
        eventType: 'execution.ai_message',
        seq: 1,
        payload: { interactionType: 'sop_confirmation' },
      },
    ],
  ])('%s 는 같은 객체를 돌려준다', (_label, event) => {
    expect(toExternalWaitingEvent(event)).toBe(event);
  });
});

describe('withPendingFormToolCall', () => {
  const formConfig = { title: '주문 확인', fields: [{ name: 'email' }] };
  const waitingForm = {
    output: {
      result: { message: '이메일을 적어 주세요' },
      interaction: {
        type: 'ai_form_render',
        data: { toolCallId: 't1', formConfig, internal: 'x' },
        receivedAt: '2027-01-02T00:00:00.000Z',
      },
    },
  };

  it('저장 출력의 폼을 이벤트와 같은 자리에 두 값만 싣는다', () => {
    const result = withPendingFormToolCall(waitingForm);
    expect(result).toEqual({
      ...waitingForm,
      conversationConfig: {
        pendingFormToolCall: { toolCallId: 't1', formConfig },
      },
    });
    expect(waitingForm).not.toHaveProperty('conversationConfig');
  });

  it('conversationConfig 에 있던 값은 남긴다', () => {
    const result = withPendingFormToolCall({
      ...waitingForm,
      conversationConfig: { message: '안녕하세요' },
    });
    expect(result.conversationConfig).toEqual({
      message: '안녕하세요',
      pendingFormToolCall: { toolCallId: 't1', formConfig },
    });
  });

  it.each([
    ['출력이 없다', {}],
    ['폼 대기가 아니다', { output: { result: { message: '네' } } }],
    [
      '폼을 이미 제출했다',
      {
        output: {
          interaction: { type: 'form_submitted', data: { email: 'a@b.c' } },
        },
      },
    ],
    [
      '폼 정의가 없다',
      {
        output: {
          interaction: { type: 'ai_form_render', data: { toolCallId: 't1' } },
        },
      },
    ],
  ])('%s: 같은 객체를 돌려준다', (_label, source) => {
    expect(withPendingFormToolCall(source)).toBe(source);
  });
});
