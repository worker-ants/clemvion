/**
 * 0단계 승인 버전 이행. 세션의 마지막 버전과 최신 승인 버전이 다르면 끝나지 않은 요청 건마다 규칙을 적용한다.
 * 근거: NERV `CLE-SOP-TURN-CASE` 「승인 버전 이행 (0단계)」.
 */
import type { CompiledProcedure } from '../book';
import { isNeedFilled } from './sop-acquire';
import type { SopBookVersion } from './sop-runner.ports';
import type { SopCase } from './sop-runner.types';
import { isLive, setStatus } from './sop-select';
import type { SopTurnRuntime } from './sop-turn-runtime';
import { checkNeedSchema } from './sop-values';

export type SopMigrationRule =
  'revalidate' | 'reselect' | 'recompute_card' | 'rebuild_choice';

/**
 * 요청 건마다 이행 규칙을 적용하고 추적에 남긴다. 이행한 요청 건 가운데 이 턴에 다시 진행해야 하는 것의 ID 를
 * 돌려준다(카드 · 선택지를 다시 만들 요청 건).
 */
export function migrateCases(
  rt: SopTurnRuntime,
  previous: SopBookVersion | null,
): Set<string> {
  const from = rt.state.lastVersion;
  const rerun = new Set<string>();
  const traced: { caseId: string; rules: SopMigrationRule[] }[] = [];
  for (const item of rt.state.cases) {
    if (!isLive(item)) continue;
    const rules = migrateCase(rt, item, previous);
    if (rules.length === 0) continue;
    traced.push({ caseId: item.id, rules });
    if (
      rules.includes('recompute_card') ||
      rules.includes('rebuild_choice') ||
      (rules.includes('reselect') &&
        item.status !== 'idle' &&
        item.status !== 'pending')
    ) {
      rerun.add(item.id);
    }
  }
  rt.trace.emit('version', null, {
    from,
    to: rt.version.version,
    cases: traced,
  });
  return rerun;
}

function migrateCase(
  rt: SopTurnRuntime,
  item: SopCase,
  previous: SopBookVersion | null,
): SopMigrationRule[] {
  const rules: SopMigrationRule[] = [];
  const current = rt.procedure(item.procedureId);
  const old = previous?.book.procedures.find(
    (procedure) => procedure.id === item.procedureId,
  );
  if (item.procedureId !== null && (!current || !canStay(rt, item, current))) {
    rules.push('reselect');
    rt.caseTurn(item.id).reselect = true;
    item.procedureId = null;
    item.completedProcedureId = null;
    item.asking = null;
  } else if (current && sameShapeChanged(old, current)) {
    rules.push('revalidate');
    revalidate(item, current);
    item.counters.reasks = {};
  }
  if (item.pendingAction) {
    rules.push('recompute_card');
    item.pendingAction = null;
    rt.releaseLocks(item.id);
  }
  if (item.pendingChoice) {
    rules.push('rebuild_choice');
    item.pendingChoice = null;
  }
  if (
    (rules.includes('recompute_card') || rules.includes('rebuild_choice')) &&
    item.status !== 'pending'
  ) {
    setStatus(rt, item, 'active');
  }
  if (
    rules.includes('reselect') &&
    item.status !== 'idle' &&
    item.status !== 'pending'
  ) {
    setStatus(rt, item, 'active');
  }
  return rules;
}

/** 지금 절차가 새 버전에서도 진입할 수 있는가: 진입 절차이거나 바로 앞 절차의 다음 절차다. */
function canStay(
  rt: SopTurnRuntime,
  item: SopCase,
  current: CompiledProcedure,
): boolean {
  if (current.entry) return true;
  const before = item.path[item.path.length - 2];
  const previous = rt.procedure(before?.procedureId ?? null);
  return previous?.next.includes(current.id) ?? false;
}

/** 필요 값 규격이 바뀌었는가. 옛 버전을 읽지 못하면 바뀐 것으로 본다. */
function sameShapeChanged(
  old: CompiledProcedure | undefined,
  current: CompiledProcedure,
): boolean {
  if (!old) return true;
  return JSON.stringify(old.needs) !== JSON.stringify(current.needs);
}

/** 수집한 값을 새 규격으로 다시 검증한다. 맞지 않는 값만 버려 다시 묻게 한다. */
function revalidate(item: SopCase, procedure: CompiledProcedure): void {
  for (const [name, need] of Object.entries(procedure.needs)) {
    const value = item.values[name];
    if (!value) continue;
    const checked = checkNeedSchema(need, value.value);
    if (!checked.ok || !isNeedFilled(item, name, need)) {
      delete item.values[name];
    }
  }
}
