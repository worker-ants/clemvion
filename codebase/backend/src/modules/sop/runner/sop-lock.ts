/**
 * 요청 건의 대상을 정하는 식별자와 잠금 키. 근거: NERV `CLE-SOP-TURN-CASE` 「잠금」, `CLE-SOP-APPROVAL` 「같은 개념의 새 메시지」.
 */
import type { CompiledProcedure, ProcedureBookNeed } from '../book';
import type { SopCase, SopLockKey } from './sop-runner.types';
import type { SopTurnRuntime } from './sop-turn-runtime';
import { hasValue, rawValue } from './sop-values';

export function isWrite(procedure: CompiledProcedure): boolean {
  return procedure.action !== undefined && procedure.action.type !== 'read';
}

/** 요청 건의 대상. 식별자는 클래스 `identifier` 와 이름이 같은 엄격한 필요 값이다. */
export interface SopCaseTarget {
  /** 식별자인 필요 값의 이름 */
  name: string;
  need: ProcedureBookNeed;
  key: SopLockKey;
}

export function caseTarget(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
): SopCaseTarget | null {
  for (const [name, need] of Object.entries(procedure.needs)) {
    if (need.grounding !== 'strict') continue;
    const owner = rt.book.ontology.classes.find(
      (candidate) => candidate.identifier === name,
    );
    const value = item.values[name];
    if (owner && hasValue(value)) {
      return {
        name,
        need,
        key: { classId: owner.id, value: String(rawValue(value)) },
      };
    }
  }
  return null;
}

/** 생성 · 수정 · 삭제 절차의 식별자 값으로 만든 잠금 키 */
export function lockKeyFor(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
): SopLockKey | null {
  return isWrite(procedure)
    ? (caseTarget(rt, item, procedure)?.key ?? null)
    : null;
}
