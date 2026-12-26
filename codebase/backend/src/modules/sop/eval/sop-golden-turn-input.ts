/**
 * 확인 카드 · 선택지에 대한 응답을 runner 입력으로 바꾼다. 골든셋 하네스와 절차집의 시나리오 테스트가 함께 쓴다.
 * 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「변환 규칙」, `CLE-SOP-SCENARIO` 「시나리오 정의」.
 */
import type { SopCase, SopTurnInput } from '../runner/sop-runner.types';
import { findCase, type SopGoldenFailure } from './sop-golden-check';

export interface SopTurnDecision {
  /** 응답할 요청 건의 개념. `null` 이면 첫 요청 건이다. */
  concept: string | null;
  decision: 'confirm' | 'cancel' | 'choose';
  /** `choose` 에서 고른 절차 */
  procedureId?: string;
  /** 카드에서 고친 값. 키는 카드 값의 `name`(action 입력 이름)이다. */
  changes?: Record<string, unknown>;
}

export type SopDecisionInputResult =
  | {
      ok: true;
      input: Extract<SopTurnInput, { kind: 'confirmation' | 'choice' }>;
      /** 응답할 요청 건. 선택지가 있는지는 부르는 쪽이 본다. */
      target: SopCase;
    }
  | { ok: false; failure: SopGoldenFailure };

/** 개념으로 요청 건을 찾아 그 요청 건의 카드 · 선택지에 답하는 입력을 만든다. */
export function sopDecisionInput(
  decision: SopTurnDecision,
  cases: readonly SopCase[],
): SopDecisionInputResult {
  const target = findCase(cases, decision.concept);
  if (!target) {
    return {
      ok: false,
      failure: {
        path: 'decision.case',
        expected: decision.concept,
        actual: cases.map((item) => item.concept),
      },
    };
  }
  if (decision.decision === 'choose') {
    return {
      ok: true,
      target,
      input: {
        kind: 'choice',
        caseId: target.id,
        procedureId: decision.procedureId!,
      },
    };
  }
  const pending = target.pendingAction;
  if (!pending) {
    return {
      ok: false,
      failure: {
        path: 'decision.pendingAction',
        expected: '확인 카드',
        actual: target.status,
      },
    };
  }
  return {
    ok: true,
    target,
    input: {
      kind: 'confirmation',
      caseId: target.id,
      actionId: pending.id,
      version: pending.version,
      decision: decision.decision,
      ...(decision.changes ? { changes: decision.changes } : {}),
    },
  };
}
