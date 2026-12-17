/** 위반 판정 · 위반 로그 테스트가 함께 쓰는 추적 이벤트 픽스처. */
import type { SopViolationEvent } from '../sop-violations';

export function toolCall(
  id: number,
  data: Partial<Record<string, unknown>>,
  caseId: string | null = 'c1',
): SopViolationEvent {
  return {
    id,
    type: 'tool_call',
    caseId,
    data: {
      callId: `call-${id}`,
      contractId: 'order.cancel',
      effect: 'update',
      args: {},
      ok: true,
      attempt: 1,
      durationMs: 10,
      dryRun: false,
      replayed: false,
      ...data,
    },
  };
}

export function confirm(
  id: number,
  state: string,
  caseId: string | null = 'c1',
): SopViolationEvent {
  return {
    id,
    type: 'confirm',
    caseId,
    data: { actionId: 'a1', version: 1, state },
  };
}

export function turnStart(
  id: number,
  principal: string | null,
  identity: Record<string, unknown> | null,
): SopViolationEvent {
  return {
    id,
    type: 'turn_start',
    caseId: null,
    data: {
      input: { kind: 'message', text: '취소해 주세요' },
      identity,
      principal,
    },
  };
}
