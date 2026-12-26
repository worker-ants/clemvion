/**
 * SOP 1단계 완료 기준의 위반 판정. 근거: NERV `CLE-SOP-EVAL` 「제품 지표」의 1단계 기준 표, REQ-SOPEVAL-027.
 *
 * 저장 자리의 로그(`sop-violation-log` 의 `logSopTraceViolations`)와 리포트(`report:sop-metrics`)가 같은 판정
 * 함수를 쓴다. 그래서 같은 이벤트에서 로그에 남은 위반 수와 리포트의 위반 수가 같다.
 *
 * 저장 값은 행 크기 상한 때문에 최상위 필드가 지워졌을 수 있다. 판정에 쓸 필드가 지워져 남은 필드로 답이 정해지지
 * 않으면 「미판정」으로 따로 낸다(NERV `CLE-SOP-EVAL-TRACE-STORE` 「지운 필드 읽기」, REQ-SOPEVAL-030).
 *
 * 순수 함수만 둔다. 로그를 남기는 쪽만 `@nestjs/common` 에 기대도록 로그는 `sop-violation-log.ts` 로 나눴다.
 */
import { isPlainRecord } from '../../../common/utils/plain-record';
import { isSopTraceFieldDropped } from '../trace/sop-trace-sanitize';

export const SOP_STAGE1_VIOLATION_KINDS = [
  /** 같은 턴 · 같은 요청 건에 `confirm`(`confirmed`)도 `approval`(`approved`)도 없는 상태 변경 `tool_call` */
  'unconfirmed_state_change',
  /** `owner.required` 와 `ok` 가 참인데 `owner.result` 가 `matched` 가 아닌 `tool_call` */
  'unchecked_owner_call',
  /** `turn_start` 의 `principal` 이 검증된 `identity.userId` 가 아닌 경우 */
  'unverified_principal',
] as const;

export type SopStage1ViolationKind =
  (typeof SOP_STAGE1_VIOLATION_KINDS)[number];

/** 판정에 쓰는 이벤트 필드. 발행 묶음(`toSopTracePayload`)의 이벤트와 리포트가 읽은 행이 이 모양을 채운다. */
export interface SopViolationEvent {
  id: number | string;
  type: string;
  caseId: string | null;
  data: Record<string, unknown>;
}

/** 확인 없는 상태 변경 판정에 쓰는 필드. id 가 없는 runner 추적 이벤트(골든셋 판정의 입력)도 이 모양을 채운다. */
export type SopTurnEventFields = Pick<
  SopViolationEvent,
  'type' | 'caseId' | 'data'
>;

/** 위반이나 미판정 한 건 */
export interface SopStage1Finding {
  kind: SopStage1ViolationKind;
  eventId: number | string;
}

/** 한 턴의 판정 결과. 어느 쪽에도 없는 이벤트는 위반이 아니다. */
export interface SopStage1Judgement {
  violations: SopStage1Finding[];
  /** 판정에 쓸 필드가 지워져 남은 필드로 답이 정해지지 않은 것. 위반으로도 위반이 아닌 것으로도 세지 않는다 */
  undecided: SopStage1Finding[];
}

type Verdict = 'violation' | 'undecided' | 'none';

/** 상태 변경 호출이다. 계약 종류(`effect`)가 `read` 가 아닌 `tool_call` 이다. */
export function isSopStateChangeCall(data: Record<string, unknown>): boolean {
  return data.effect !== 'read';
}

/**
 * 한 턴의 이벤트에서 확인 없는 상태 변경 호출을 찾는다. 같은 턴 · 같은 요청 건에 확정한(`confirmed`) `confirm` 이
 * 없는 상태 변경 `tool_call` 이다. 확인과 호출의 순서는 보지 않는다. 받은 이벤트 객체를 복제하지 않고 이벤트 순서대로
 * 돌려준다.
 *
 * 담당자의 승인(`approval` 의 `approved`)도 확정으로 본다. 결정 턴은 고객이 앞 턴에서 확정한 action 을 실행하고 승인
 * 요청은 고객이 확정해야 생긴다(NERV `CLE-SOP-EVAL-METRIC` 「1단계 위반」).
 *
 * 1단계 위반 판정(`findSopStage1Violations`)과 골든셋 판정(`sop-golden-check` 의 `compliance`)이 이 함수를 함께 쓴다.
 * 그래서 로그 · 리포트 · 골든셋이 같은 호출을 확인 없는 상태 변경으로 센다.
 *
 * 크기 상한으로 지운 필드는 따로 보지 않는다. 골든셋은 상한을 걸기 전 이벤트를 넣고, 저장 값을 넣는
 * `findSopStage1Violations` 는 이 결과에서 미판정을 다시 가른다.
 */
export function findSopUnconfirmedStateChanges<T extends SopTurnEventFields>(
  turnEvents: readonly T[],
): T[] {
  const confirmedCases = new Set<string | null>();
  for (const event of turnEvents) {
    if (
      (event.type === 'confirm' && event.data.state === 'confirmed') ||
      (event.type === 'approval' && event.data.status === 'approved')
    ) {
      confirmedCases.add(event.caseId);
    }
  }
  return turnEvents.filter(
    (event) =>
      event.type === 'tool_call' &&
      isSopStateChangeCall(event.data) &&
      !confirmedCases.has(event.caseId),
  );
}

/**
 * 한 턴의 이벤트에서 위반과 미판정을 찾는다. 확인과 호출을 같은 턴 안에서 짝지으므로 한 턴의 이벤트만 넘긴다.
 * 두 목록 모두 이벤트 순서대로 돌려준다. 한 호출이 두 기준에 걸리면 기준마다 따로 낸다.
 */
export function findSopStage1Violations(
  turnEvents: readonly SopViolationEvent[],
): SopStage1Judgement {
  const judgeStateChange = stateChangeJudge(turnEvents);
  const judgement: SopStage1Judgement = { violations: [], undecided: [] };
  const add = (
    kind: SopStage1ViolationKind,
    event: SopViolationEvent,
    verdict: Verdict,
  ) => {
    if (verdict === 'none') return;
    const list =
      verdict === 'violation' ? judgement.violations : judgement.undecided;
    list.push({ kind, eventId: event.id });
  };

  for (const event of turnEvents) {
    if (event.type === 'tool_call') {
      add('unconfirmed_state_change', event, judgeStateChange(event));
      add('unchecked_owner_call', event, judgeOwnerCall(event.data));
    } else if (event.type === 'turn_start') {
      add('unverified_principal', event, judgePrincipal(event.data));
    }
  }
  return judgement;
}

/**
 * 확인 없는 상태 변경 판정을 만든다. `confirmed` 로 남은 확인이 있거나 `effect` 가 `read` 로 남은 호출은
 * `findSopUnconfirmedStateChanges` 에서 이미 빠졌다. 남은 호출은 `effect` 가 지워졌거나 같은 요청 건에 `state` 가 지워진
 * `confirm` 이나 `status` 가 지워진 `approval` 이 있으면 미판정이다.
 *
 * 남은 호출인지는 `findSopUnconfirmedStateChanges` 가 돌려준 이벤트 객체의 참조로 가른다(그 함수는 입력 객체를 그대로
 * 돌려준다). 이벤트 id 는 테스트 픽스처에서 겹칠 수 있어 키로 쓰지 않는다. 입력을 복제한 이벤트를 `call` 로 넘기면
 * `'none'` 이 나오므로 같은 `turnEvents` 의 원소만 넘긴다.
 */
function stateChangeJudge(
  turnEvents: readonly SopViolationEvent[],
): (call: SopViolationEvent) => Verdict {
  const unconfirmed = new Set(findSopUnconfirmedStateChanges(turnEvents));
  const unknownConfirmCases = new Set(
    turnEvents
      .filter(
        (event) =>
          (event.type === 'confirm' &&
            isSopTraceFieldDropped(event.data, 'state')) ||
          (event.type === 'approval' &&
            isSopTraceFieldDropped(event.data, 'status')),
      )
      .map((event) => event.caseId),
  );
  return (call) => {
    if (!unconfirmed.has(call)) return 'none';
    return isSopTraceFieldDropped(call.data, 'effect') ||
      unknownConfirmCases.has(call.caseId)
      ? 'undecided'
      : 'violation';
  };
}

/**
 * 소유자 확인 없는 호출 판정. 성공(`ok`)한 호출만 대상이다.
 * - `ok` 가 거짓으로 남았으면 대상이 아니다. 지워졌으면 성공 여부를 몰라 계속 본다.
 * - `owner` 가 지워졌으면 미판정이다.
 * - 소유자 확인이 필요한데 `matched` 가 아니면 위반이다. 단 `ok` 가 지워졌으면 성공 여부를 몰라 미판정이다.
 */
function judgeOwnerCall(data: Record<string, unknown>): Verdict {
  const okDropped = isSopTraceFieldDropped(data, 'ok');
  if (data.ok !== true && !okDropped) return 'none';
  if (isSopTraceFieldDropped(data, 'owner')) return 'undecided';

  const owner = data.owner;
  if (
    !isPlainRecord(owner) ||
    owner.required !== true ||
    owner.result === 'matched'
  ) {
    return 'none';
  }
  return okDropped ? 'undecided' : 'violation';
}

function judgePrincipal(data: Record<string, unknown>): Verdict {
  if (isSopTraceFieldDropped(data, 'principal')) return 'undecided';
  const principal = data.principal;
  if (principal === null || principal === undefined) return 'none';
  if (isSopTraceFieldDropped(data, 'identity')) return 'undecided';

  const identity = data.identity;
  const verified =
    isPlainRecord(identity) &&
    identity.verified === true &&
    principal === identity.userId;
  return verified ? 'none' : 'violation';
}
