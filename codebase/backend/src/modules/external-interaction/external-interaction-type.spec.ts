import {
  toExternalNodeOutput,
  toExternalWaitingEvent,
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

  it.each([
    'ai_conversation',
    'form',
    'buttons',
    // ai_form_render 의 외부 표시는 미결이라 바꾸지 않는다(CLE-IX-TYPES 「미결 사항」).
    'ai_form_render',
  ])('합칠 값이 없으면(%s) 같은 객체를 돌려준다', (interactionType) => {
    const source = { interactionType, meta: { interactionType } };
    expect(toExternalNodeOutput(source)).toBe(source);
  });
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
