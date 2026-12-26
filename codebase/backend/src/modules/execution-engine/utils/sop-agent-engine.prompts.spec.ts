import {
  restoreSopPendingPrompts,
  sopCardResponseViolationOf,
  sopConversationPromptsOf,
  sopResumedFormData,
  sopTurnWithoutReply,
  withSopConversationPrompts,
} from './sop-agent-engine';
import { SOP_TURN_SKIPPED_FIELD } from '../../../nodes/ai/sop-agent/sop-agent-prompts';

const CARD = {
  caseId: 'case-1',
  actionId: 'act-1',
  version: 3,
  procedureName: '주문 취소',
  actionKind: 'update',
  level: 'confirm',
  summary: null,
  values: [],
};
const CHOICE = {
  caseId: 'case-2',
  options: [{ procedureId: 'refund', label: '환불' }],
};

describe('SOP 카드 · 선택지 엔진 helper (CLE-NODE-SOP-CARD 「확인 카드」 · 「선택지」)', () => {
  describe('sopConversationPromptsOf', () => {
    it('SOP 노드면 비지 않은 목록만 꺼낸다', () => {
      expect(
        sopConversationPromptsOf('sop_agent', {
          pendingConfirmations: [CARD],
          pendingChoices: [],
        }),
      ).toEqual({ pendingConfirmations: [CARD] });
      expect(
        sopConversationPromptsOf('sop_agent', {
          pendingConfirmations: [CARD],
          pendingChoices: [CHOICE],
        }),
      ).toEqual({ pendingConfirmations: [CARD], pendingChoices: [CHOICE] });
    });

    it('다른 노드 타입이나 재개 상태가 없으면 빈 객체다', () => {
      expect(
        sopConversationPromptsOf('ai_agent', { pendingConfirmations: [CARD] }),
      ).toEqual({});
      expect(sopConversationPromptsOf('sop_agent', undefined)).toEqual({});
    });
  });

  describe('withSopConversationPrompts', () => {
    it('프롬프트가 있으면 conversationConfig 에 더하고 기존 키를 지킨다', () => {
      const persisted: Record<string, unknown> = {
        conversationConfig: { placeholder: 'x' },
      };
      withSopConversationPrompts('sop_agent', persisted, {
        pendingChoices: [CHOICE],
      });
      expect(persisted.conversationConfig).toEqual({
        placeholder: 'x',
        pendingChoices: [CHOICE],
      });
    });

    it('실을 것이 없으면 키를 만들지 않는다', () => {
      const persisted: Record<string, unknown> = {};
      withSopConversationPrompts('sop_agent', persisted, {
        pendingConfirmations: [],
        pendingChoices: [],
      });
      withSopConversationPrompts('ai_agent', persisted, {
        pendingConfirmations: [CARD],
      });
      expect(persisted).not.toHaveProperty('conversationConfig');
    });
  });

  describe('restoreSopPendingPrompts', () => {
    it('직전 대기 저장 출력의 카드 · 선택지를 재개 상태에 되돌려 넣는다', () => {
      const resumeState: Record<string, unknown> = {};
      restoreSopPendingPrompts('sop_agent', resumeState, {
        conversationConfig: {
          pendingConfirmations: [CARD],
          pendingChoices: [CHOICE],
        },
      });
      expect(resumeState).toEqual({
        pendingConfirmations: [CARD],
        pendingChoices: [CHOICE],
      });
    });

    it('저장 출력에 없으면 빈 목록을 둔다', () => {
      const resumeState: Record<string, unknown> = {};
      restoreSopPendingPrompts('sop_agent', resumeState, undefined);
      expect(resumeState).toEqual({
        pendingConfirmations: [],
        pendingChoices: [],
      });
    });

    it('다른 노드 타입은 건드리지 않는다', () => {
      const resumeState: Record<string, unknown> = {};
      restoreSopPendingPrompts('ai_agent', resumeState, {
        conversationConfig: { pendingChoices: [CHOICE] },
      });
      expect(resumeState).toEqual({});
    });
  });

  describe('sopCardResponseViolationOf', () => {
    it('SOP 노드의 틀린 카드 응답은 걸린 키를 돌려준다', () => {
      expect(
        sopCardResponseViolationOf('sop_agent', { decision: 'ok' }),
      ).toMatchObject({ field: 'decision' });
    });

    it('맞는 응답이나 다른 노드 타입은 null 이다', () => {
      expect(
        sopCardResponseViolationOf('sop_agent', {
          decision: 'confirm',
          caseId: 'c',
          actionId: 'a',
          version: 1,
        }),
      ).toBeNull();
      expect(sopCardResponseViolationOf('form', { decision: 'ok' })).toBeNull();
    });
  });

  describe('sopResumedFormData', () => {
    const RESPONSE = {
      decision: 'confirm',
      caseId: 'case-1',
      actionId: 'act-1',
      version: 3,
    };

    it('SOP 노드의 카드 응답은 카드 응답 키만 남기고 via 를 더한다', () => {
      expect(
        sopResumedFormData('sop_agent', {
          ...RESPONSE,
          changes: { qty: 2 },
          extra: 'x',
        }),
      ).toEqual({ ...RESPONSE, via: 'sop_confirmation' });
      expect(
        sopResumedFormData('sop_agent', {
          ...RESPONSE,
          decision: 'modify',
          changes: { qty: 2 },
        }),
      ).toEqual({
        ...RESPONSE,
        decision: 'modify',
        changes: { qty: 2 },
        via: 'sop_confirmation',
      });
    });

    it('형식이 틀린 응답은 받은 값에 via 만 더한다', () => {
      expect(sopResumedFormData('sop_agent', { decision: 'ok' })).toEqual({
        decision: 'ok',
        via: 'sop_confirmation',
      });
    });

    it('다른 노드 타입은 그대로 돌려준다', () => {
      const data = { a: 1 };
      expect(sopResumedFormData('ai_agent', data)).toBe(data);
    });
  });

  describe('sopTurnWithoutReply (CLE-NODE-SOP-CARD 「응답」)', () => {
    it('SOP 노드가 턴을 돌리지 않았다는 표지를 실었으면 true 다', () => {
      expect(
        sopTurnWithoutReply('sop_agent', {
          status: 'waiting_for_input',
          [SOP_TURN_SKIPPED_FIELD]: true,
        }),
      ).toBe(true);
    });

    it.each([
      ['표지가 없음', { status: 'waiting_for_input' }],
      ['표지가 true 가 아님', { [SOP_TURN_SKIPPED_FIELD]: 'true' }],
      ['반환이 객체가 아님', 'waiting'],
      ['반환이 없음', undefined],
    ])('%s 이면 false 다', (_label, result) => {
      expect(sopTurnWithoutReply('sop_agent', result)).toBe(false);
    });

    it('SOP 노드가 아니면 표지가 있어도 false 다(다른 대화 노드의 응답 이벤트는 그대로 나간다)', () => {
      expect(
        sopTurnWithoutReply('ai_agent', { [SOP_TURN_SKIPPED_FIELD]: true }),
      ).toBe(false);
    });
  });
});
