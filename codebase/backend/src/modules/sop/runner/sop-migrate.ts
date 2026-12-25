/**
 * 0단계 승인 버전 이행. 세션의 마지막 버전과 최신 승인 버전이 다르면 끝나지 않은 요청 건마다 규칙을 적용한다.
 * 근거: NERV `CLE-SOP-TURN-CASE` 「승인 버전 이행 (0단계)」.
 */
import { isDeepStrictEqual } from 'node:util';

import type { CompiledProcedure } from '../book';
import { isNeedFilled } from './sop-acquire';
import type { SopBookVersion } from './sop-runner.ports';
import type { SopCase } from './sop-runner.types';
import { isLive, setStatus } from './sop-case-state';
import type { SopTurnRuntime } from './sop-turn-runtime';
import { checkNeedSchema, rawValue } from './sop-values';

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
    if (needsRerun(rules, item)) rerun.add(item.id);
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
  } else if (current && needsShapeChanged(old, current)) {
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
  // 카드 · 선택지를 다시 만들면 기다리는 건이 아닌 한 진행으로 돌린다. 다시 고르는 건은 진행 중일 때만 돌린다.
  if (
    item.status !== 'pending' &&
    (rebuildsOutput(rules) || (rules.includes('reselect') && isRunning(item)))
  ) {
    setStatus(rt, item, 'active');
  }
  return rules;
}

/** 순서를 기다리거나(`pending`) 아직 시작하지 않은(`idle`) 건이 아니다 */
function isRunning(item: SopCase): boolean {
  return item.status !== 'idle' && item.status !== 'pending';
}

function rebuildsOutput(rules: SopMigrationRule[]): boolean {
  return rules.includes('recompute_card') || rules.includes('rebuild_choice');
}

/** 이 턴에 다시 진행해야 하는가: 카드 · 선택지를 다시 만들거나, 진행 중인 건이 절차를 다시 골라야 한다. */
export function needsRerun(rules: SopMigrationRule[], item: SopCase): boolean {
  return (
    rebuildsOutput(rules) || (rules.includes('reselect') && isRunning(item))
  );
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

/**
 * 필요 값 규격이 바뀌었는가. 옛 버전을 읽지 못하면 바뀐 것으로 본다. 객체 키 순서가 달라도 값이 같으면 같은
 * 규격으로 본다(`JSON.stringify` 비교는 키 순서에 따라 거짓 양성이 난다).
 */
export function needsShapeChanged(
  old: CompiledProcedure | undefined,
  current: CompiledProcedure,
): boolean {
  if (!old) return true;
  return !isDeepStrictEqual(old.needs, current.needs);
}

/**
 * 수집한 값을 새 규격으로 다시 검증한다. 맞지 않는 값만 버려 다시 얻게 한다. 고객이나 실행기가 거절한 값이 아니라서
 * `origin.discarded` 에 이름을 남기지 않는다. 선택지에 답한 턴에 요청 건을 연 메시지를 새 규격으로 다시 읽으면 묻지 않고
 * 맞는 값을 얻을 수 있다.
 */
function revalidate(item: SopCase, procedure: CompiledProcedure): void {
  for (const [name, need] of Object.entries(procedure.needs)) {
    const value = item.values[name];
    if (!value) continue;
    const checked = checkNeedSchema(need, rawValue(value));
    if (!checked.ok || !isNeedFilled(item, name, need)) {
      delete item.values[name];
    }
  }
}
