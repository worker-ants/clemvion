import type { EiaEvent } from '../../types';

/** SOP 렌더러 spec 이 함께 쓰는 대기 이벤트 픽스처(NERV Task CLE-T-E1J87C). */
export function sopEvent(
  interactionType: 'sop_confirmation' | 'ai_conversation' | 'ai_form_render',
  conversationConfig: Record<string, unknown>,
): EiaEvent {
  return {
    type: 'execution.waiting_for_input',
    executionId: 'e',
    triggerId: 't',
    workflowId: 'w',
    seq: 1,
    timestamp: '2026-12-13T00:00:00Z',
    node: { id: 'n', type: 'sop_agent', interactionType },
    interaction: {},
    context: { conversationConfig },
  };
}

/** SOP 확인 카드 하나. `overrides` 로 필드를 바꾼다. */
export function sopCard(overrides: Record<string, unknown> = {}) {
  return {
    caseId: 'case_1',
    actionId: 'act_1',
    version: 7,
    procedureName: 'A&B <취소>',
    level: 'confirm',
    summary: '주문 1001 을 취소합니다.',
    values: [
      {
        name: 'orderId',
        label: '주문 번호',
        value: '1001',
        aiGenerated: false,
        needsCheck: true,
      },
    ],
    ...overrides,
  };
}
