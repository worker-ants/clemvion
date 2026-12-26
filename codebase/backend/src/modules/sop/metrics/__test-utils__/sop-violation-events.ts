/** 위반 판정 · 위반 로그 · 지표 계산 테스트가 함께 쓰는 추적 이벤트 픽스처. */
import type { SopViolationEvent } from '../sop-violations';

/** 행 크기 상한이 최상위 필드를 지운 이벤트를 만든다. 키를 빼고 이름을 `truncated[]` 에 적는다. */
export function dropFields<T extends { data: Record<string, unknown> }>(
  event: T,
  ...fields: string[]
): T {
  const kept = Object.fromEntries(
    Object.entries(event.data).filter(([key]) => !fields.includes(key)),
  );
  return { ...event, data: { ...kept, truncated: fields } };
}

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

/** 담당자의 결정을 요청 건에 반영한 턴의 이벤트 */
export function approval(
  id: number,
  status: string,
  caseId: string | null = 'c1',
): SopViolationEvent {
  return {
    id,
    type: 'approval',
    caseId,
    data: {
      approvalRequestId: '603768a7-f7d0-5041-a999-94b4ff505806',
      status,
      ...(status === 'approved' ? { result: 'executed' } : {}),
    },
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
