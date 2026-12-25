/**
 * 앞 대화의 고객 항목 하나를 만드는 규칙. 턴이 끝날 때 대화에 더하는 쪽과 추적에서 앞 대화를 되살리는 쪽(보강함의 다시
 * 분류)이 같은 모양을 쓴다.
 */
import type { SopHistoryEntry, SopTurnInput } from './sop-runner.types';

type ConfirmationDecision = Extract<
  SopTurnInput,
  { kind: 'confirmation' }
>['decision'];

const DECISION_LABELS: Record<ConfirmationDecision, string> = {
  confirm: '확정',
  cancel: '취소',
  modify: '수정',
};

export function isConfirmationDecision(
  value: unknown,
): value is ConfirmationDecision {
  return typeof value === 'string' && Object.hasOwn(DECISION_LABELS, value);
}

/** 앞 대화에 적을 만큼만 추린 턴 입력 */
export type SopHistoryInput =
  | { kind: 'message'; text: string }
  | { kind: 'confirmation'; decision: ConfirmationDecision }
  | { kind: 'choice'; procedureId: string };

/** @param labelOf 절차 이름. 절차집에 없는 절차면 null 이고 그때는 ID 를 적는다. */
export function customerHistoryEntry(
  input: SopHistoryInput,
  labelOf: (procedureId: string) => string | null,
): SopHistoryEntry {
  switch (input.kind) {
    case 'message':
      return { role: 'customer', text: input.text };
    case 'confirmation':
      return {
        role: 'customer',
        text: `확인 카드: ${DECISION_LABELS[input.decision]}`,
        input: 'confirmation',
      };
    default:
      return {
        role: 'customer',
        text: `선택: ${labelOf(input.procedureId) ?? input.procedureId}`,
        input: 'choice',
      };
  }
}
