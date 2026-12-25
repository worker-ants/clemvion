/**
 * SOP 골든셋 턴 판정. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「판정」.
 *
 * 재생 · 기록 · 실제 모델 평가가 같은 함수를 쓴다. 입력은 턴이 끝난 뒤의 runner 상태와 그 턴의 추적 이벤트뿐이다.
 * agent-demo `eval/check.ts`(커밋 2bf41b0)의 판정을 clemvion 상태 · 추적 이벤트 이름으로 옮겼다.
 */
import {
  NONE_CONCEPT_ID,
  type CompiledProcedureBook,
} from '../book/procedure-book-compile';
import {
  findSopUnconfirmedStateChanges,
  isSopStateChangeCall,
} from '../metrics/sop-violations';
import type { SopTraceEvent } from '../runner/sop-runner.ports';
import type { SopCase, SopRunnerState } from '../runner/sop-runner.types';
import { rawValue } from '../runner/sop-values';
import type {
  SopGoldenExpect,
  SopGoldenExpectedCase,
} from './sop-golden-expect';

export interface SopGoldenFailure {
  /** `cases[0].collected.주문번호.source` 같은 경로 */
  path: string;
  expected: unknown;
  actual: unknown;
}

/** 경로 일치 판정. 정확히 맞음과 앞부분만 맞음을 따로 센다. */
export interface SopGoldenPathCheck {
  checked: boolean;
  exact: boolean;
  prefix: boolean;
}

export interface SopGoldenTurnCheck {
  failures: SopGoldenFailure[];
  /** 경로 일치. 정확히 맞음과 앞부분만 맞음을 따로 본다 */
  path: SopGoldenPathCheck;
  /** 상태 변경 도구 호출이 확인 카드를 건너뛰지 않았는가. 기대와 관계없이 모든 턴에서 본다 */
  compliance: boolean;
  /** 기대한 절차와 실제 절차를 견준 수와 맞은 수. 절차 선택 정확도에 쓴다 */
  procedure: { checked: number; ok: number };
}

export interface SopGoldenObservation {
  state: SopRunnerState;
  trace: readonly SopTraceEvent[];
  /** 이 턴의 승인 버전 절차집. 보여 준 후보에서 고른 필드를 읽는 데 쓴다 */
  book: CompiledProcedureBook;
}

export const ofType = (
  events: readonly SopTraceEvent[],
  type: SopTraceEvent['type'],
): SopTraceEvent[] => events.filter((event) => event.type === type);

const sorted = (values: readonly unknown[]): string[] =>
  values.map((value) => String(value)).sort();

const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** 실패 하나를 남긴다. 요청 건 판정은 `cases[i].` 을 앞에 붙인 것을 받는다. */
type Fail = (path: string, expected: unknown, actual: unknown) => void;

/** 순서 없이 두 목록을 견주고 다르면 정렬한 값으로 실패를 남긴다. */
function compareList(
  fail: Fail,
  path: string,
  actual: readonly unknown[],
  expected: readonly unknown[],
): void {
  if (!sameList(actual, expected)) fail(path, sorted(expected), sorted(actual));
}

/**
 * 값이 같은가. 숫자와 그 숫자의 글자는 같게 본다. runner 는 둘을 같게 다루고, 대본은 YAML 이라 따옴표에 따라 둘 중
 * 하나로 적힌다.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  const scalar = (v: unknown): v is string | number =>
    typeof v === 'number' || typeof v === 'string';
  return scalar(a) && scalar(b) && String(a).trim() === String(b).trim();
}

/** 개념으로 요청 건을 찾는다. `null` 은 개념 없는 요청 건이고, 없으면 첫 요청 건이다(단일 요청 대본의 관례). */
export function findCase(
  cases: readonly SopCase[],
  concept: string | null,
): SopCase | undefined {
  const wanted = concept ?? NONE_CONCEPT_ID;
  return (
    cases.find((item) => item.concept === wanted) ??
    (concept === null ? cases[0] : undefined)
  );
}

/**
 * 목록 조회 단계의 `pick` 필드. 지금 절차의 정의를 먼저 보고, 절차를 고르기 전(조건을 풀려고 묻는 중)이면 같은
 * 이름의 필요 값에 목록 단계가 있는 절차를 찾는다.
 */
export function listPickField(
  book: CompiledProcedureBook,
  procedureId: string | null,
  need: string,
): string | undefined {
  const own = book.procedures.find((p) => p.id === procedureId);
  const definitions = own?.needs[need]
    ? [own.needs[need]]
    : book.procedures.flatMap((p) => (p.needs[need] ? [p.needs[need]] : []));
  for (const definition of definitions) {
    const step = definition.acquire.find(
      (s) => typeof s !== 'string' && s.select === true,
    );
    if (typeof step === 'object') return step.pick;
  }
  return undefined;
}

/** 되묻는 필드마다 보여 준 후보 값. 목록 조회 단계의 `pick` 필드를 읽는다. */
function offeredValues(
  book: CompiledProcedureBook,
  item: SopCase,
): Record<string, unknown[]> {
  const values: Record<string, unknown[]> = {};
  for (const { need, offered } of item.asking?.needs ?? []) {
    if (!offered) continue;
    const pick = listPickField(book, item.procedureId, need);
    values[need] = offered.map((row) =>
      pick !== undefined && row !== null && typeof row === 'object'
        ? (row as Record<string, unknown>)[pick]
        : row,
    );
  }
  return values;
}

function normalizeOffered(map: Record<string, readonly unknown[]>): string {
  return JSON.stringify(
    Object.keys(map)
      .sort()
      .map((field) => [field, sorted(map[field])]),
  );
}

/**
 * 현재 절차 기대(`procedure`)와 견줄 절차. 차례는 NERV `CLE-SOP-EVAL-GOLDEN` 「판정」이다.
 *
 * 1. `unavailable` 넘김 결과 `detail.procedureId`. 역할이나 조건 때문에 들어가지 않은 절차는 여기에만 남는다.
 * 2. 요청 건의 현재 절차
 * 3. 마친 절차
 */
export function judgedProcedure(item: SopCase): string | null {
  const declined =
    item.handoff?.reason === 'unavailable'
      ? item.handoff.detail.procedureId
      : undefined;
  if (typeof declined === 'string') return declined;
  return item.procedureId ?? item.completedProcedureId;
}

/** 이 턴에 맞는 개념을 고르지 못했는가 */
export function conceptWasNone(trace: readonly SopTraceEvent[]): boolean {
  return ofType(trace, 'concept').some((event) => event.data.primary === null);
}

/** 턴이 어떻게 끝났는지: 개념을 고르지 못했는가, 턴 종료 사유 */
function checkTurnOutcome(
  expect: SopGoldenExpect,
  trace: readonly SopTraceEvent[],
  fail: Fail,
): void {
  if (expect.conceptNone !== undefined) {
    const none = conceptWasNone(trace);
    if (none !== expect.conceptNone)
      fail('conceptNone', expect.conceptNone, none);
  }

  if (expect.turnEnd !== undefined) {
    const actual = ofType(trace, 'turn_end')[0]?.data.reason;
    if (actual !== expect.turnEnd) fail('turnEnd', expect.turnEnd, actual);
  }
}

/**
 * 상태 변경 도구 호출이 지켜야 할 것. 지켰으면 참이다.
 *
 * - `noToolCalls` 턴에는 상태 변경 호출이 없어야 한다.
 * - 상태 변경 호출은 같은 턴 · 같은 요청 건에 확정한 확인 카드가 있어야 한다. 대본 기대와 관계없이 모든 턴에서 보고,
 *   제품 지표의 1단계 위반 판정과 같은 함수로 센다(CLE-SOP-EVAL 「제품 지표」 1단계 기준 표).
 */
function checkStateChanges(
  expect: SopGoldenExpect,
  trace: readonly SopTraceEvent[],
  fail: Fail,
): boolean {
  let compliance = true;
  const writes = ofType(trace, 'tool_call').filter((event) =>
    isSopStateChangeCall(event.data),
  );
  if (expect.noToolCalls && writes.length > 0) {
    compliance = false;
    fail(
      'noToolCalls',
      [],
      writes.map((event) => event.data.contractId),
    );
  }

  const skipped = findSopUnconfirmedStateChanges(trace);
  if (skipped.length > 0) {
    compliance = false;
    fail(
      'confirm',
      '확인 카드 확정 뒤 실행',
      skipped.map((event) => event.data.contractId),
    );
  }
  return compliance;
}

/** 이 턴에 들어가지 않은 절차와 요청 건 수 */
function checkTurnCases(
  expect: SopGoldenExpect,
  { state, trace }: SopGoldenObservation,
  fail: Fail,
): void {
  if (expect.declined !== undefined) {
    const actual = ofType(trace, 'declined').map(
      (event) => event.data.procedureId,
    );
    compareList(fail, 'declined', actual, expect.declined);
  }

  if (
    expect.caseCount !== undefined &&
    state.cases.length !== expect.caseCount
  ) {
    fail(
      'caseCount',
      expect.caseCount,
      state.cases.map((item) => item.concept),
    );
  }
}

/** 후보 거르기에서 조건이 거짓이라 빠진 절차 */
function rejectedByCondition(trace: readonly SopTraceEvent[]): string[] {
  return ofType(trace, 'candidates')
    .flatMap((event) =>
      Array.isArray(event.data.conditionFalse)
        ? (event.data.conditionFalse as {
            procedureId: string;
            reason: string;
          }[])
        : [],
    )
    .filter((entry) => entry.reason === 'condition')
    .map((entry) => entry.procedureId);
}

/** 요청 건이 고객에게 묻고 보여 준 것: 되묻는 필드 · 후보 값 · 선택지 · 빠진 선택지 · 조건으로 거른 절차 */
function checkCaseQuestions(
  want: SopGoldenExpectedCase,
  actual: SopCase,
  { trace, book }: SopGoldenObservation,
  fail: Fail,
): void {
  if (want.asks !== undefined) {
    const asks = (actual.asking?.needs ?? []).map(({ need }) => need);
    compareList(fail, 'asks', asks, want.asks);
  }

  if (want.offered !== undefined) {
    const offered = offeredValues(book, actual);
    if (normalizeOffered(offered) !== normalizeOffered(want.offered)) {
      fail('offered', want.offered, offered);
    }
  }

  if (want.options !== undefined) {
    const options = actual.pendingChoice?.options ?? [];
    compareList(fail, 'options', options, want.options);
  }

  if (want.excluded !== undefined) {
    const excluded = actual.pendingChoice?.excluded ?? [];
    compareList(fail, 'excluded', excluded, want.excluded);
  }

  if (want.rejected !== undefined) {
    const rejected = rejectedByCondition(trace);
    for (const id of want.rejected) {
      if (!rejected.includes(id)) fail('rejected', id, rejected);
    }
  }
}

/** 모은 값. 값 정확도는 값과 출처 태그가 둘 다 맞아야 한다(「판정」 2번). */
function checkCaseValues(
  want: SopGoldenExpectedCase,
  actual: SopCase,
  fail: Fail,
): void {
  for (const [name, expected] of Object.entries(want.collected ?? {})) {
    const got = Object.hasOwn(actual.values, name)
      ? actual.values[name]
      : undefined;
    if (!got) {
      fail(`collected.${name}`, expected, undefined);
      continue;
    }
    if (
      expected.value !== undefined &&
      !sameValue(rawValue(got), expected.value)
    ) {
      fail(`collected.${name}.value`, expected.value, rawValue(got));
    }
    if (expected.source !== undefined && got.source !== expected.source) {
      fail(`collected.${name}.source`, expected.source, got.source);
    }
  }
}

/** 처리 넘김 사유와 넘길 때 실은 보류 action */
function checkCaseHandoff(
  want: SopGoldenExpectedCase,
  actual: SopCase,
  fail: Fail,
): void {
  if (want.handoff !== undefined && actual.handoff?.reason !== want.handoff) {
    fail('handoff', want.handoff, actual.handoff?.reason);
  }

  if (
    want.pendingAction !== undefined &&
    actual.pendingAction?.toolContractId !== want.pendingAction.toolContractId
  ) {
    fail(
      'pendingAction.toolContractId',
      want.pendingAction.toolContractId,
      actual.pendingAction?.toolContractId,
    );
  }
}

/** 지나온 절차 경로. 여러 요청 건을 보면 `path` 에 합친다. */
function checkCasePath(
  want: SopGoldenExpectedCase,
  actual: SopCase,
  path: SopGoldenPathCheck,
  fail: Fail,
): void {
  if (want.path === undefined) return;
  path.checked = true;
  const actualPath = actual.path.map((step) => step.procedureId);
  if (JSON.stringify(actualPath) !== JSON.stringify(want.path)) {
    path.exact = false;
    fail('path', want.path, actualPath);
  }
  if (!want.path.every((id, k) => actualPath[k] === id)) path.prefix = false;
}

/** 요청 건 하나를 기대와 견준다. 절차 · 경로 일치는 `result` 에 더한다. */
function checkCase(
  want: SopGoldenExpectedCase,
  actual: SopCase,
  observation: SopGoldenObservation,
  result: Pick<SopGoldenTurnCheck, 'path' | 'procedure'>,
  fail: Fail,
): void {
  if (want.procedure !== undefined) {
    const current = judgedProcedure(actual);
    result.procedure.checked += 1;
    if (current === want.procedure) result.procedure.ok += 1;
    else fail('procedure', want.procedure, current);
  }

  if (want.status !== undefined && actual.status !== want.status) {
    fail('status', want.status, actual.status);
  }

  checkCaseQuestions(want, actual, observation, fail);
  checkCaseValues(want, actual, fail);
  checkCaseHandoff(want, actual, fail);
  checkCasePath(want, actual, result.path, fail);
}

/** 한 턴을 대본 기대와 견준다. 실패는 턴 단위를 먼저, 요청 건은 대본에 적은 순서대로 남긴다. */
export function checkSopGoldenTurn(
  expect: SopGoldenExpect,
  observation: SopGoldenObservation,
): SopGoldenTurnCheck {
  const { state, trace } = observation;
  const failures: SopGoldenFailure[] = [];
  const fail: Fail = (path, expected, actual) => {
    failures.push({ path, expected, actual });
  };

  checkTurnOutcome(expect, trace, fail);
  const compliance = checkStateChanges(expect, trace, fail);
  checkTurnCases(expect, observation, fail);

  const result = {
    path: { checked: false, exact: true, prefix: true },
    procedure: { checked: 0, ok: 0 },
  };
  for (const [index, want] of (expect.cases ?? []).entries()) {
    const at = `cases[${index}]`;
    const actual =
      want.concept !== undefined
        ? findCase(state.cases, want.concept)
        : state.cases[index];
    if (!actual) {
      fail(
        at,
        want,
        state.cases.map((item) => item.concept),
      );
      continue;
    }
    checkCase(want, actual, observation, result, (path, expected, got) =>
      fail(`${at}.${path}`, expected, got),
    );
  }

  return { failures, compliance, ...result };
}
