/**
 * 1단계 개념 분류와 요청 건 열기, 2단계 후보 절차 검색, 3단계 절차 선택 · 선택지 답.
 * 근거: NERV `CLE-SOP-TURN-CASE` 「한 메시지의 여러 요청 (1단계)」 「후보 절차 검색 (2단계)」 「절차 선택 (3단계)」
 * 「이동과 재진입」.
 */
import {
  type CompiledProcedure,
  NONE_CONCEPT_ID,
  PRINCIPAL_USER_ID_PARAM,
  type ProcedureBookNeed,
} from '../book';
import type {
  SopTraceCandidatesData,
  SopTraceNarrowFailure,
} from '../trace/sop-trace-event.types';
import {
  acquireNeeds,
  readStatedIdentifier,
  type SopAcquireMessage,
} from './sop-acquire';
import {
  casesAwaitingApproval,
  isInProgress,
  isLive,
  setStatus,
} from './sop-case-state';
import {
  collectCandidates,
  hasComparableVectors,
  narrowBySimilarity,
  proceduresReachableFromConcept,
  procedureAccess,
  type SopCandidate,
} from './sop-candidates';
import { evaluateSopCondition } from './sop-condition';
import { caseTarget } from './sop-lock';
import type { SopClassifyCandidate } from './sop-runner.ports';
import { SopHandoffSignal, type SopTurnRuntime } from './sop-turn-runtime';
import {
  SOP_ACTIVE_CASE_STATUSES,
  type SopCase,
  type SopTransitionKind,
} from './sop-runner.types';
import { visibleReferencedValues } from './sop-values';

export const SOP_HUMAN_OPTION = 'HUMAN';
export const SOP_END_OPTION = 'END';
export const SOP_ASK_OPTION = 'ASK';

/* ─────────── 1단계 ─────────── */

type SopRouted = 'new_case' | 'existing_case' | 'pending' | 'none';

export interface SopRouteResult {
  /** 이 메시지를 받는 요청 건 ID. 만든 순서다. */
  targets: string[];
  /** 대화 끝(`END`)을 골랐다 */
  ended: boolean;
  /**
   * 개념 분류가 「해당 없음」이다. 임베딩으로 추리지 못한 메시지는 분류가 에러로 끝난 것으로 보아 넣지 않는다.
   * 턴 끝의 받지 못한 발화 판정(`recordUnmatched`)이 쓴다.
   */
  conceptNone: boolean;
  /** 개념 라우팅으로 이 메시지를 받은 요청 건 ID. 대기열에 넣은 요청 건도 들어간다. */
  routed: string[];
}

/**
 * 개념 분류로 주 요청과 다른 요청을 받아 요청 건으로 보낸다. 살아 있는 요청 건과 개념이 같으면 그 요청 건으로
 * 보내고 다르면 새 요청 건을 연다. 담당자의 결정을 기다리는 요청 건과 개념이 같으면 대상으로 가른다. 선택을 기다리던
 * 요청 건이 맡은 개념은 열지 않는다.
 */
export async function routeMessage(
  rt: SopTurnRuntime,
  text: string,
): Promise<SopRouteResult> {
  const cases = rt.state.cases;
  const inProgress = cases.some(isInProgress);
  const waiting = cases.filter(
    (item) => item.status === 'awaiting_choice' && item.pendingChoice,
  );
  const suppressed = suppressedConcepts(rt, waiting);
  // 선택을 기다리던 요청 건이 있으면 이 메시지를 그 선택지의 답으로도 판정한다. 글은 확인 카드의 답이 되지 않는다.
  const claimed = waiting.length > 0;
  const concepts = rt.book.concepts.filter((concept) => !concept.system);
  let shortlist = concepts.map((concept) => concept.id);
  let narrowed: { from: number; to: number } | undefined;
  let narrowFailed: SopTraceNarrowFailure | undefined;
  if (shortlist.length > rt.limits.candidateClassifyLimit) {
    const narrowedIds = await narrowIds(
      rt,
      text,
      shortlist,
      rt.version.embeddings?.concepts,
    );
    if (narrowedIds.ok) {
      narrowed = { from: shortlist.length, to: narrowedIds.ids.length };
      shortlist = narrowedIds.ids;
    } else {
      narrowFailed = narrowedIds.code;
    }
  }
  const targets = new Set<string>();
  for (const item of cases) {
    if (item.status === 'asking' || item.status === 'awaiting_choice') {
      targets.add(item.id);
    }
  }
  if (narrowFailed) {
    rt.trace.emit('concept', null, {
      shortlist,
      narrowFailed,
      primary: null,
      others: [],
      routed: 'none',
      suppressed: [],
      claimed,
    });
    routeNoneToIdle(rt, targets);
    return {
      targets: orderTargets(rt, targets),
      ended: false,
      conceptNone: false,
      routed: [],
    };
  }
  const byId = new Map(concepts.map((concept) => [concept.id, concept]));
  const candidates: SopClassifyCandidate[] = shortlist.map((id) => {
    const concept = byId.get(id)!;
    return {
      id,
      label: concept.label,
      ...(concept.description ? { description: concept.description } : {}),
    };
  });
  candidates.push({
    id: SOP_HUMAN_OPTION,
    label: '사람 상담원 연결',
    primaryOnly: true,
  });
  if (!inProgress) {
    candidates.push({
      id: SOP_END_OPTION,
      label: '대화 끝내기',
      primaryOnly: true,
    });
  }
  const choiceContext =
    waiting.length > 0
      ? {
          offered: waiting.flatMap((item) => item.pendingChoice!.options),
          excluded: waiting.flatMap((item) => item.pendingChoice!.excluded),
        }
      : undefined;
  const result = await rt.classify(
    {
      purpose: 'concept',
      utterance: text,
      history: rt.history,
      candidates,
      multi: true,
      ...(choiceContext ? { choiceContext } : {}),
    },
    null,
  );
  const shortlistSet = new Set(shortlist);
  const primary =
    result.primary !== null &&
    (shortlistSet.has(result.primary) ||
      result.primary === SOP_HUMAN_OPTION ||
      (result.primary === SOP_END_OPTION && !inProgress))
      ? result.primary
      : null;
  const others = result.others.filter(
    (other) => shortlistSet.has(other.id) && other.id !== primary,
  );
  const conceptTrace = {
    shortlist,
    narrowed,
    primary,
    others: others.map((other) => ({
      conceptId: other.id,
      dependsOn: other.dependsOn,
    })),
  };
  if (primary === SOP_HUMAN_OPTION) {
    const holder =
      cases.find(isInProgress) ?? openCase(rt, NONE_CONCEPT_ID, text, null);
    rt.trace.emit('concept', holder.id, {
      ...conceptTrace,
      routed: 'existing_case',
      suppressed: [],
      claimed,
    });
    throw new SopHandoffSignal('customer_request', holder.id, {});
  }
  if (primary === SOP_END_OPTION) {
    rt.trace.emit('concept', null, {
      ...conceptTrace,
      routed: 'none',
      suppressed: [],
      claimed,
    });
    return { targets: [], ended: true, conceptNone: false, routed: [] };
  }
  const requests = [
    ...(primary !== null
      ? [{ id: primary, dependsOn: null as string | null }]
      : []),
    ...others,
  ];
  const suppressedHits: string[] = [];
  const caseByConcept = new Map<string, string>();
  let primaryRouted = 'none' as SopRouted;
  let primaryCase: string | null = null;
  for (const request of requests) {
    if (suppressed.has(request.id)) {
      suppressedHits.push(request.id);
      continue;
    }
    const existing = await liveCaseFor(rt, request.id, text);
    let routed: SopRouted;
    let caseId: string;
    if (existing) {
      routed = 'existing_case';
      caseId = existing.id;
    } else {
      const dependsOn =
        request.dependsOn !== null
          ? (caseByConcept.get(request.dependsOn) ??
            cases.find(
              (item) => isLive(item) && item.concept === request.dependsOn,
            )?.id ??
            null)
          : null;
      const opened = openCase(rt, request.id, text, dependsOn);
      routed = opened.status === 'pending' ? 'pending' : 'new_case';
      caseId = opened.id;
    }
    caseByConcept.set(request.id, caseId);
    if (routed !== 'pending') targets.add(caseId);
    if (request.id === primary) {
      primaryRouted = routed;
      primaryCase = caseId;
    }
  }
  rt.trace.emit('concept', primaryCase, {
    ...conceptTrace,
    routed: primaryRouted,
    suppressed: suppressedHits,
    claimed,
  });
  const conceptNone = requests.length === 0;
  if (conceptNone) routeNoneToIdle(rt, targets);
  return {
    targets: orderTargets(rt, targets),
    ended: false,
    conceptNone,
    routed: [...new Set(caseByConcept.values())],
  };
}

/**
 * 개념이 같은 살아 있는 요청 건. 담당자의 결정을 기다리는 건은 이미 확정해 값을 바꿀 수 없으므로 메시지가 말한 대상으로
 * 가른다. 없으면 undefined 이고 새 요청 건을 연다. 근거: NERV `CLE-SOP-APPROVAL` 「같은 개념의 새 메시지」.
 */
async function liveCaseFor(
  rt: SopTurnRuntime,
  concept: string,
  text: string,
): Promise<SopCase | undefined> {
  const same = rt.state.cases.filter(
    (item) => isLive(item) && item.concept === concept,
  );
  const waiting = casesAwaitingApproval(same);
  if (waiting.length === 0) return same[0];
  const stated = new Map<string, string | null>();
  for (const item of waiting) {
    const procedure = rt.procedure(item.procedureId);
    const target = procedure ? caseTarget(rt, item, procedure) : null;
    if (!target) continue;
    if (!stated.has(target.name)) {
      stated.set(
        target.name,
        await readStatedIdentifier(rt, item, target.name, target.need, text),
      );
    }
    if (stated.get(target.name) === target.key.value) return item;
  }
  const running = same.find(
    (item) => isInProgress(item) && item.status !== 'awaiting_approval',
  );
  if (running) return running;
  const saysOther = [...stated.values()].some((value) => value !== null);
  return saysOther ? undefined : waiting[0];
}

/** 「해당 없음」이면 지금 절차가 있는 `idle` 요청 건이 그 메시지를 다음 절차 후보로 본다. */
function routeNoneToIdle(rt: SopTurnRuntime, targets: Set<string>): void {
  for (const item of rt.state.cases) {
    if (item.status === 'idle' && item.procedureId !== null)
      targets.add(item.id);
  }
}

function orderTargets(rt: SopTurnRuntime, targets: Set<string>): string[] {
  return rt.state.cases
    .filter((item) => targets.has(item.id))
    .map((item) => item.id);
}

/** 선택을 기다리던 요청 건이 맡은 개념: 그 개념, 보여 준 선택지 · 조건으로 뺀 후보에 닿는 개념 */
function suppressedConcepts(
  rt: SopTurnRuntime,
  waiting: readonly SopCase[],
): Set<string> {
  const result = new Set<string>();
  if (waiting.length === 0) return result;
  const owned = new Set<string>();
  for (const item of waiting) {
    result.add(item.concept);
    for (const id of item.pendingChoice!.options) owned.add(id);
    for (const id of item.pendingChoice!.excluded) owned.add(id);
  }
  for (const concept of rt.book.concepts) {
    if (concept.system) continue;
    const reached = proceduresReachableFromConcept(
      rt.book,
      concept.id,
      rt.limits.relationMaxHops,
    );
    if (reached.some((item) => owned.has(item.procedureId))) {
      result.add(concept.id);
    }
  }
  return result;
}

function activeCount(rt: SopTurnRuntime): number {
  return rt.state.cases.filter((item) =>
    SOP_ACTIVE_CASE_STATUSES.includes(item.status),
  ).length;
}

/** 새 요청 건을 연다. 활성 한도에 닿았거나 앞 요청 건을 기다리면 `pending` 이다. */
export function openCase(
  rt: SopTurnRuntime,
  concept: string,
  text: string,
  dependsOn: string | null,
): SopCase {
  const queuedReason =
    dependsOn !== null
      ? ('depends_on' as const)
      : activeCount(rt) >= rt.limits.maxActiveCases
        ? ('active_limit' as const)
        : null;
  const item: SopCase = {
    id: rt.nextCaseId(),
    concept,
    dependsOn,
    origin: { turn: rt.turnIndex, text },
    procedureId: null,
    completedProcedureId: null,
    requested: null,
    stated: null,
    values: {},
    path: [],
    status: queuedReason ? 'pending' : 'active',
    counters: { reentries: 0, reasks: {}, retries: 0, actionSeq: 0 },
    asking: null,
    pendingChoice: null,
    pendingAction: null,
    actions: [],
    handoff: null,
    ...(queuedReason
      ? { queued: { turn: rt.turnIndex, reason: queuedReason } }
      : {}),
  };
  rt.state.cases.push(item);
  rt.trace.emit('case', item.id, {
    status: item.status,
    prev: null,
    concept,
  });
  return item;
}

/**
 * 대기열에서 올릴 수 있는 요청 건을 만든 순서대로 올린다. 다음 요청 건을 고르기 직전 한 곳에서만 부른다.
 * 앞 요청 건이 끝나거나 `idle` 이 되어야 하고 활성 한도에 자리가 있어야 한다.
 */
export function promotePending(rt: SopTurnRuntime): SopCase[] {
  const promoted: SopCase[] = [];
  for (const item of rt.state.cases) {
    if (item.status !== 'pending') continue;
    if (activeCount(rt) >= rt.limits.maxActiveCases) break;
    if (item.dependsOn !== null) {
      const ahead = rt.findCase(item.dependsOn);
      if (ahead && isInProgress(ahead)) continue;
    }
    const waited = item.queued
      ? {
          turns: rt.turnIndex - item.queued.turn,
          reason: item.queued.reason,
        }
      : undefined;
    item.queued = null;
    item.status = 'active';
    rt.trace.emit('case', item.id, {
      status: 'active',
      prev: 'pending',
      concept: item.concept,
      waited,
    });
    promoted.push(item);
  }
  return promoted;
}

/**
 * 증상과 처리 방법을 함께 말한 발화의 안전망. 같은 메시지에서 연 다른 요청 건이 고객이 말로 고른 방법(`stated`)에
 * 이 요청 건의 개념이 닿으면 절차 선택 전에 이 요청 건을 지우고 참을 돌려준다. 지운 요청 건은 응답 · 노드 출력에
 * 싣지 않고 추적의 `case.dropped` 에만 남긴다.
 * 근거: NERV `CLE-SOP-TURN-CASE` 「한 메시지의 여러 요청 (1단계)」, `CLE-SOP-EVAL-TRACE` 「이벤트 종류와 필드」의 `case`.
 */
export function dropStatedDuplicate(
  rt: SopTurnRuntime,
  item: SopCase,
): boolean {
  if (
    item.concept === NONE_CONCEPT_ID ||
    item.procedureId !== null ||
    item.path.length > 0 ||
    !isLive(item)
  ) {
    return false;
  }
  const siblings = rt.state.cases.filter(
    (other) =>
      other.id !== item.id &&
      other.origin.turn === item.origin.turn &&
      other.stated !== null,
  );
  if (siblings.length === 0) return false;
  const reach = new Set(
    proceduresReachableFromConcept(
      rt.book,
      item.concept,
      rt.limits.relationMaxHops,
    ).map((reached) => reached.procedureId),
  );
  if (!siblings.some((other) => reach.has(other.stated!))) return false;
  rt.releaseLocks(item.id);
  rt.state.cases.splice(rt.state.cases.indexOf(item), 1);
  rt.trace.emit('case', item.id, {
    prev: item.status,
    concept: item.concept,
    dropped: 'stated',
  });
  return true;
}

/* ─────────── 2 · 3단계 ─────────── */

/** 절차의 접근 조건과 `condition` 을 지금 값으로 판정한 결과 */
interface ProcedureVerdict {
  verdict: 'true' | 'false' | 'undecided';
  reason?: 'condition' | 'no_principal' | 'role';
  missing: string[];
  /** 조건이 참조한 값. 접근 조건에서 걸리면 조건을 읽지 않아 비어 있다. */
  referenced: Record<string, unknown>;
}

interface EvaluatedCandidate extends ProcedureVerdict {
  candidate: SopCandidate;
  procedure: CompiledProcedure;
}

export interface SopSelectOptions {
  /** 절차 선택에 초점을 넘기는가 */
  focus: boolean;
  /** 고객이 이 메시지로 처리 방법을 말했는가. 말로 고른 방법(`stated`)을 남긴다. */
  fromMessage: boolean;
  /** 조건을 풀 때 값 획득이 읽을 고객 메시지 */
  messages: readonly SopAcquireMessage[];
}

export type SopSelectResult = 'entered' | 'blocked' | 'waiting';

/** 후보 검색과 절차 선택의 분류까지 한 결과. 요청 건 · 추적은 아직 바꾸지 않았다. */
export type SopSelectDecision =
  | { kind: 'narrow_failed'; code: SopTraceNarrowFailure }
  /** 메시지 없이 고른다. 남은 후보가 있다. */
  | { kind: 'unspoken' }
  /** 후보가 없거나 분류가 「해당 없음」이다 */
  | { kind: 'none' }
  /** 남은 후보 하나. `single` 이면 분류하지 않았다. */
  | { kind: 'enter'; entry: EvaluatedCandidate; via: 'single' | 'classify' }
  /** 조건으로 뺀 후보를 골랐다 */
  | { kind: 'declined'; entry: EvaluatedCandidate }
  | { kind: 'ask' };

/**
 * 후보를 모으고 분류로 하나를 고르는 데까지만 한다. 절차에 들어가거나 조건을 풀거나 거절하지 않는다. 턴의 절차
 * 선택(`selectProcedure`)과 턴 밖의 분류(`classifySopMessage`)가 같은 규칙으로 판정하도록 함께 쓴다.
 */
export async function decideProcedure(
  rt: SopTurnRuntime,
  item: SopCase,
  utterance: string | null,
  focus: boolean,
): Promise<{ gathered: Gathered; decision: SopSelectDecision }> {
  const gathered = await rt.trace.stage('candidates', () =>
    gatherCandidates(rt, item, utterance),
  );
  const decided = (decision: SopSelectDecision) => ({ gathered, decision });
  if (gathered.narrowFailed) {
    return decided({ kind: 'narrow_failed', code: gathered.narrowFailed });
  }
  const { remaining, conditionFalse } = gathered;
  const all = [...remaining, ...conditionFalse].sort(
    (a, b) => order(rt, a.procedure.id) - order(rt, b.procedure.id),
  );
  if (all.length === 0 || utterance === null) {
    return decided({
      kind: utterance === null && remaining.length > 0 ? 'unspoken' : 'none',
    });
  }
  const hasCurrent = !(item.procedureId === null);
  if (!hasCurrent && remaining.length === 1 && conditionFalse.length === 0) {
    return decided({ kind: 'enter', entry: remaining[0], via: 'single' });
  }
  const result = await rt.classify(
    {
      purpose: 'procedure',
      utterance,
      history: rt.history,
      candidates: [
        ...all.map((entry) => classifyCandidate(entry.procedure)),
        { id: SOP_ASK_OPTION, label: '방법을 정하지 않음' },
      ],
      multi: false,
      ...(focus ? { focus: rt.focus(item, false) } : {}),
    },
    item.id,
  );
  const picked = all.find((entry) => entry.procedure.id === result.primary);
  if (picked) {
    return decided(
      picked.verdict === 'false'
        ? { kind: 'declined', entry: picked }
        : { kind: 'enter', entry: picked, via: 'classify' },
    );
  }
  return decided({ kind: result.primary === SOP_ASK_OPTION ? 'ask' : 'none' });
}

/**
 * 후보를 모아 하나를 고른다. 남은 후보를 고르면 들어가고, 조건으로 뺀 후보를 고르면 거절하고, `ASK` 면 조건을
 * 풀어 보고, `NONE` 이면 지금 절차가 없을 때만 무엇을 원하는지 되묻는다.
 */
export async function selectProcedure(
  rt: SopTurnRuntime,
  item: SopCase,
  utterance: string | null,
  options: SopSelectOptions,
): Promise<SopSelectResult> {
  const { gathered, decision } = await decideProcedure(
    rt,
    item,
    utterance,
    options.focus,
  );
  const { remaining, conditionFalse } = gathered;
  switch (decision.kind) {
    case 'narrow_failed':
      traceCandidates(rt, item, gathered.items, [], null, 'none', {
        narrowFailed: decision.code,
      });
      return noneResult(rt, item);
    case 'unspoken':
      return offerOrEnter(
        rt,
        item,
        remaining,
        conditionFalse,
        gathered.items,
        'resolved',
      );
    case 'enter': {
      const procedureId = decision.entry.procedure.id;
      traceCandidates(
        rt,
        item,
        gathered.items,
        conditionFalse,
        procedureId,
        decision.via,
      );
      enterProcedure(rt, item, procedureId);
      if (options.fromMessage) item.stated = procedureId;
      return 'entered';
    }
    case 'declined':
      traceCandidates(
        rt,
        item,
        gathered.items,
        conditionFalse,
        null,
        'declined',
      );
      return declineAndOffer(rt, item, decision.entry, remaining);
    case 'ask':
      return resolveBeforeAsking(rt, item, options.messages, gathered);
    case 'none':
      traceCandidates(rt, item, gathered.items, conditionFalse, null, 'none');
      return noneResult(rt, item);
  }
}

/** 되묻던 조건 값에 대한 답. 그 값을 채운 뒤 조건을 다시 풀어 고른다. */
export async function answerResolution(
  rt: SopTurnRuntime,
  item: SopCase,
  utterance: string,
): Promise<SopSelectResult> {
  const gathered = await rt.trace.stage('candidates', () =>
    gatherCandidates(rt, item, utterance),
  );
  if (gathered.narrowFailed) {
    traceCandidates(rt, item, gathered.items, [], null, 'none', {
      narrowFailed: gathered.narrowFailed,
    });
    return noneResult(rt, item);
  }
  return resolveBeforeAsking(rt, item, [{ text: utterance }], gathered);
}

interface Gathered {
  items: SopCandidate[];
  remaining: EvaluatedCandidate[];
  conditionFalse: EvaluatedCandidate[];
  /** 진입 절차를 임베딩으로 추리지 못한 이유. 있으면 남은 후보가 없다. 호출자가 `candidates` 에 싣는다. */
  narrowFailed: SopTraceNarrowFailure | null;
}

async function gatherCandidates(
  rt: SopTurnRuntime,
  item: SopCase,
  utterance: string | null,
): Promise<Gathered> {
  const conceptId = item.concept === NONE_CONCEPT_ID ? null : item.concept;
  const items = collectCandidates(
    rt.book,
    conceptId,
    item.procedureId,
    rt.limits.relationMaxHops,
  );
  let usable = items.filter((candidate) => !candidate.filtered);
  const entryIds = usable
    .filter((candidate) => !candidate.nextLinked)
    .map((candidate) => candidate.procedureId);
  if (entryIds.length > rt.limits.candidateClassifyLimit) {
    const narrowed: SopNarrowResult =
      utterance === null
        ? { ok: false, code: 'embedding_failed' }
        : await narrowIds(
            rt,
            utterance,
            entryIds,
            rt.version.embeddings?.entryProcedures,
          );
    if (!narrowed.ok) {
      return {
        items,
        remaining: [],
        conditionFalse: [],
        narrowFailed: narrowed.code,
      };
    }
    const kept = new Set(narrowed.ids);
    usable = usable.filter(
      (candidate) => candidate.nextLinked || kept.has(candidate.procedureId),
    );
  }
  const remaining: EvaluatedCandidate[] = [];
  const conditionFalse: EvaluatedCandidate[] = [];
  for (const candidate of usable) {
    const evaluated = evaluateCandidate(rt, item, candidate);
    if (!evaluated) continue;
    (evaluated.verdict === 'false' ? conditionFalse : remaining).push(
      evaluated,
    );
  }
  return { items, remaining, conditionFalse, narrowFailed: null };
}

function evaluateCandidate(
  rt: SopTurnRuntime,
  item: SopCase,
  candidate: SopCandidate,
): EvaluatedCandidate | null {
  const procedure = rt.procedure(candidate.procedureId);
  if (!procedure) return null;
  return { candidate, procedure, ...judgeProcedure(rt, item, procedure) };
}

function judgeProcedure(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
): ProcedureVerdict {
  const access = procedureAccess(
    rt.book,
    procedure,
    rt.ctx.principal,
    rt.principalRoles,
  );
  if (access !== 'ok') {
    return { verdict: 'false', reason: access, missing: [], referenced: {} };
  }
  if (procedure.condition === undefined) {
    return { verdict: 'true', missing: [], referenced: {} };
  }
  const evaluated = evaluateSopCondition(
    procedure.condition,
    rt.conditionInput(item),
  );
  return {
    verdict: evaluated.verdict,
    ...(evaluated.verdict === 'false' ? { reason: 'condition' as const } : {}),
    missing: evaluated.missing,
    referenced: evaluated.referenced,
  };
}

/**
 * 조건을 풀려고 채울 필요 값을 모은다. 후보 순서대로 미확정 조건이 참조하는 값을 모으고, 모은 값의 조회 단계가
 * 입력(`params`)으로 기다리는 값도 따라가 모은다. `$principal.userId` 와 후보 자신의 정의에 없는 값은 모으지 않는다.
 * 근거: NERV `CLE-SOP-TURN-CASE` 「묻기 전에 조건을 푼다」.
 */
function conditionNeeds(
  remaining: readonly EvaluatedCandidate[],
): Record<string, ProcedureBookNeed> {
  const collected: Record<string, ProcedureBookNeed> = {};
  for (const entry of remaining) {
    if (entry.verdict !== 'undecided') continue;
    const own = entry.procedure.needs;
    const visit = (name: string): void => {
      const need = own[name];
      if (!need || collected[name] !== undefined) return;
      collected[name] = need;
      for (const step of need.acquire) {
        if (typeof step === 'string') continue;
        for (const input of Object.values(step.params ?? {})) {
          if (input !== PRINCIPAL_USER_ID_PARAM) visit(input);
        }
      }
    };
    entry.missing.forEach(visit);
  }
  return collected;
}

/**
 * `ASK`: 미확정 조건이 참조하는 필요 값과 그 값의 조회 입력을 후보 자신의 정의에서 채운다. 같은 턴에 한 번만 푼다.
 * 남은 후보가 하나면 묻지 않고 진행하고 둘 이상이면 선택지를 내고 없으면 거절한다.
 */
async function resolveBeforeAsking(
  rt: SopTurnRuntime,
  item: SopCase,
  messages: readonly SopAcquireMessage[],
  gathered: Gathered,
): Promise<SopSelectResult> {
  const turn = rt.caseTurn(item.id);
  let { remaining, conditionFalse } = gathered;
  if (!turn.resolved) {
    turn.resolved = true;
    const needs = conditionNeeds(remaining);
    if (Object.keys(needs).length > 0) {
      const required = Object.fromEntries(
        Object.entries(needs).map(([name, need]) => [
          name,
          { ...need, required: true },
        ]),
      );
      const acquired = await acquireNeeds(rt, item, required, {
        messages,
        allowAsk: true,
      });
      if (acquired.kind === 'asking') {
        setStatus(rt, item, 'asking');
        traceCandidates(
          rt,
          item,
          gathered.items,
          conditionFalse,
          null,
          'ask_user',
        );
        return 'blocked';
      }
      const again = gathered.remaining
        .map((entry) => evaluateCandidate(rt, item, entry.candidate))
        .filter((entry): entry is EvaluatedCandidate => entry !== null);
      remaining = again.filter((entry) => entry.verdict !== 'false');
      conditionFalse = [
        ...conditionFalse,
        ...again.filter((entry) => entry.verdict === 'false'),
      ];
    }
  }
  return offerOrEnter(
    rt,
    item,
    remaining,
    conditionFalse,
    gathered.items,
    'resolved',
  );
}

function offerOrEnter(
  rt: SopTurnRuntime,
  item: SopCase,
  remaining: EvaluatedCandidate[],
  conditionFalse: EvaluatedCandidate[],
  items: SopCandidate[],
  single: 'resolved',
): SopSelectResult {
  if (remaining.length === 1) {
    traceCandidates(
      rt,
      item,
      items,
      conditionFalse,
      remaining[0].procedure.id,
      single,
    );
    enterProcedure(rt, item, remaining[0].procedure.id);
    return 'entered';
  }
  if (remaining.length === 0) {
    traceCandidates(rt, item, items, conditionFalse, null, 'declined');
    const first = conditionFalse[0];
    if (!first) return noneResult(rt, item);
    return declineAndOffer(rt, item, first, []);
  }
  traceCandidates(rt, item, items, conditionFalse, null, 'ask_user');
  offerChoice(
    rt,
    item,
    remaining.map((entry) => entry.procedure.id),
    conditionFalse.map((entry) => entry.procedure.id),
  );
  return 'blocked';
}

function offerChoice(
  rt: SopTurnRuntime,
  item: SopCase,
  options: string[],
  excluded: string[],
): void {
  const sorted = (ids: string[]) =>
    [...ids].sort((a, b) => order(rt, a) - order(rt, b));
  item.pendingChoice = {
    options: sorted(options),
    excluded: sorted(excluded),
    version: rt.version.version,
  };
  item.asking = null;
  setStatus(rt, item, 'awaiting_choice');
  rt.trace.emit('choice', item.id, {
    state: 'offered',
    options: item.pendingChoice.options,
    excluded: item.pendingChoice.excluded,
  });
}

/**
 * 조건으로 뺀 후보를 거절한다. 절차의 거절 설명과 조건이 참조한 값을 응답 재료로 남긴다. 응답 재료에는 내부용
 * 값을 빼고 싣는다. 대안이 남았으면 선택지로 내고 없으면 `unavailable` 로 처리를 넘긴다. 넘김 결과의 `detail` 에는
 * 판정 값을 내부용 값까지 그대로 싣는다.
 */
export function declineAndOffer(
  rt: SopTurnRuntime,
  item: SopCase,
  declined: {
    procedure: CompiledProcedure;
    candidate: SopCandidate;
    reason?: string;
    referenced: Record<string, unknown>;
  },
  remaining: readonly {
    procedure: CompiledProcedure;
    candidate: SopCandidate;
  }[],
): SopSelectResult {
  const alternatives = remaining
    .filter(
      (entry) =>
        entry.procedure.id !== declined.procedure.id &&
        entry.candidate.origin === declined.candidate.origin &&
        samePrefix(entry.candidate.path, declined.candidate.path),
    )
    .map((entry) => entry.procedure.id);
  const reason = declined.reason ?? 'condition';
  rt.trace.emit('declined', item.id, {
    procedureId: declined.procedure.id,
    reason,
    alternatives,
  });
  pushDeclined(rt, item, declined.procedure, declined.referenced);
  if (alternatives.length === 0) {
    throw new SopHandoffSignal('unavailable', item.id, {
      procedureId: declined.procedure.id,
      reason,
      values: declined.referenced,
    });
  }
  offerChoice(rt, item, alternatives, [declined.procedure.id]);
  return 'blocked';
}

/**
 * 거절 항목을 응답 재료에 남긴다. 절차의 거절 설명이 없으면 조건이 맞지 않는다는 말만 쓴다. 값은 조건이 참조한
 * 값에서 내부용을 뺀 것이다.
 */
function pushDeclined(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
  referenced: Record<string, unknown>,
): void {
  rt.caseTurn(item.id).declined.push({
    procedureId: procedure.id,
    label: procedure.label,
    reason: procedure.unavailable ?? '조건이 맞지 않습니다',
    values: visibleReferencedValues(referenced, item.values),
  });
}

function samePrefix(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length - 1; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/**
 * 조건을 다시 판정해 빠진 절차를 대신한다. 고객이 직접 고른 절차는 대신하지 않고 거절한다. 대안이 하나면 빠진
 * 절차로 들어올 때의 이동 종류를 이어 들어가고, 여럿이면 선택지를 낸다.
 */
export function replaceDeclined(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
  referenced: Record<string, unknown>,
  reason: 'condition' | 'no_principal' | 'role',
): SopSelectResult {
  const previousStep = item.path[item.path.length - 1];
  const kind = previousStep?.kind ?? 'entry';
  const fromId =
    item.path.length >= 2 ? item.path[item.path.length - 2].procedureId : null;
  const items = collectCandidates(
    rt.book,
    item.concept === NONE_CONCEPT_ID ? null : item.concept,
    fromId,
    rt.limits.relationMaxHops,
  ).filter((candidate) => !candidate.filtered);
  const declinedCandidate = items.find(
    (candidate) => candidate.procedureId === procedure.id,
  ) ?? {
    procedureId: procedure.id,
    origin: 'concept' as const,
    path: [procedure.id],
    nextLinked: false,
    entry: procedure.entry,
  };
  const remaining = items
    .map((candidate) => evaluateCandidate(rt, item, candidate))
    .filter(
      (entry): entry is EvaluatedCandidate =>
        entry !== null &&
        entry.verdict !== 'false' &&
        entry.procedure.id !== procedure.id,
    );
  const declined = {
    procedure,
    candidate: declinedCandidate,
    reason,
    referenced,
  };
  if (item.requested === procedure.id) {
    return declineAndOffer(rt, item, declined, remaining);
  }
  const alternatives = remaining.filter(
    (entry) =>
      entry.candidate.origin === declinedCandidate.origin &&
      samePrefix(entry.candidate.path, declinedCandidate.path),
  );
  if (alternatives.length === 1) {
    rt.trace.emit('declined', item.id, {
      procedureId: procedure.id,
      reason,
      alternatives: [alternatives[0].procedure.id],
    });
    rt.enter(item, alternatives[0].procedure.id, kind, {
      countReentry: false,
    });
    setStatus(rt, item, 'active');
    return 'entered';
  }
  return declineAndOffer(rt, item, declined, remaining);
}

/** 3단계 `NONE`: 지금 절차가 없으면 무엇을 원하는지 되묻고, 있으면 묻지 않고 기다린다. */
function noneResult(rt: SopTurnRuntime, item: SopCase): SopSelectResult {
  if (item.procedureId === null) {
    item.asking = { needs: [] };
    rt.caseTurn(item.id).askedWhat = true;
    setStatus(rt, item, 'asking');
    return 'blocked';
  }
  return 'waiting';
}

/**
 * 선택지 답. 구조화된 응답은 보여 준 후보만 받는다. 자유 발화는 보여 준 후보 · 뺀 후보 · `NONE` 으로만 분류한다. 말로 뺀
 * 후보를 고르면 조건을 지금 값으로 다시 판정한다. 참이면 보여 준 후보를 고른 것과 같이 들어가고, 거짓이거나 미확정이면
 * 거절하고 계속 기다린다.
 * 근거: NERV `CLE-SOP-TURN-CASE` 「선택지와 답」.
 */
export async function answerChoice(
  rt: SopTurnRuntime,
  item: SopCase,
  answer: { procedureId: string } | { text: string },
): Promise<SopSelectResult> {
  const choice = item.pendingChoice;
  if (!choice) return 'waiting';
  let picked: string | null;
  // `choice.via`: 구조화된 선택지 입력이면 `choice`, 자유 발화를 분류했으면 `message`
  let via: 'choice' | 'message';
  if ('procedureId' in answer) {
    via = 'choice';
    picked = choice.options.includes(answer.procedureId)
      ? answer.procedureId
      : null;
  } else {
    via = 'message';
    const ids = [...choice.options, ...choice.excluded].sort(
      (a, b) => order(rt, a) - order(rt, b),
    );
    const result = await rt.classify(
      {
        purpose: 'choice_answer',
        utterance: answer.text,
        history: rt.history,
        candidates: ids
          .map((id) => rt.procedure(id))
          .filter((procedure): procedure is CompiledProcedure => !!procedure)
          .map(classifyCandidate),
        multi: false,
        focus: rt.focus(item, false),
        choiceContext: { offered: choice.options, excluded: choice.excluded },
      },
      item.id,
    );
    picked =
      result.primary !== null && ids.includes(result.primary)
        ? result.primary
        : null;
  }
  const emitChoice = (state: 'chosen' | 'unmatched') =>
    rt.trace.emit('choice', item.id, {
      state,
      options: choice.options,
      excluded: choice.excluded,
      ...(picked === null ? {} : { procedureId: picked }),
      via,
    });
  if (picked !== null && choice.excluded.includes(picked)) {
    const procedure = rt.procedure(picked)!;
    const judged = judgeProcedure(rt, item, procedure);
    if (judged.verdict !== 'true') {
      emitChoice('unmatched');
      pushDeclined(rt, item, procedure, judged.referenced);
      return 'blocked';
    }
  }
  if (picked === null) {
    emitChoice('unmatched');
    return 'blocked';
  }
  emitChoice('chosen');
  item.requested = picked;
  enterProcedure(rt, item, picked);
  return 'entered';
}

/** 진입 · 전진 · 재진입을 가린다. 처음 들어가면 진입, 지금 절차의 다음 절차면 전진, 그 밖은 재진입이다. */
export function transitionKind(
  rt: SopTurnRuntime,
  item: SopCase,
  target: string,
): SopTransitionKind {
  if (item.path.length === 0) return 'entry';
  const current = rt.procedure(item.procedureId);
  if (current?.next.includes(target)) return 'forward';
  return 'reentry';
}

export function enterProcedure(
  rt: SopTurnRuntime,
  item: SopCase,
  target: string,
): void {
  const turn = rt.caseTurn(item.id);
  rt.enter(item, target, transitionKind(rt, item, target), {
    countReentry: !turn.reselect,
  });
  turn.reselect = false;
  setStatus(rt, item, 'active');
}

function classifyCandidate(procedure: CompiledProcedure): SopClassifyCandidate {
  return {
    id: procedure.id,
    label: procedure.label,
    ...(procedure.semanticCondition
      ? { description: procedure.semanticCondition }
      : {}),
  };
}

function order(rt: SopTurnRuntime, id: string): number {
  const index = rt.book.procedures.findIndex(
    (procedure) => procedure.id === id,
  );
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

function candidateTrace(
  candidate: SopCandidate,
): SopTraceCandidatesData['items'][number] {
  return {
    procedureId: candidate.procedureId,
    origin: candidate.origin,
    path: candidate.path,
    filtered: candidate.filtered,
  };
}

function traceCandidates(
  rt: SopTurnRuntime,
  item: SopCase,
  items: SopCandidate[],
  conditionFalse: EvaluatedCandidate[],
  selected: string | null,
  method: SopTraceCandidatesData['method'],
  extra: Pick<SopTraceCandidatesData, 'narrowFailed'> = {},
): void {
  rt.trace.emit('candidates', item.id, {
    items: items.map(candidateTrace),
    conditionFalse: conditionFalse.map((entry) => ({
      procedureId: entry.procedure.id,
      // 조건이 거짓인 후보에는 늘 이유가 있다(`evaluateCandidate`).
      reason: entry.reason ?? 'condition',
    })),
    selected,
    method,
    ...extra,
  });
}

/** 임베딩으로 추리지 못했을 때의 결과. 이유는 `concept.narrowFailed` · `candidates.narrowFailed` 에 싣는다. */
type SopNarrowResult =
  { ok: true; ids: string[] } | { ok: false; code: SopTraceNarrowFailure };

/**
 * 메시지 임베딩으로 ID 를 추린다. 설정을 쓸 수 없거나, 호출이 실패했거나, 돌아온 벡터의 길이가 `ids` 의 저장된 벡터와
 * 다르면 추리지 못한다.
 */
async function narrowIds(
  rt: SopTurnRuntime,
  text: string,
  ids: string[],
  vectors: Record<string, number[]> | undefined,
): Promise<SopNarrowResult> {
  const embeddings = rt.version.embeddings;
  if (!embeddings || !vectors) return { ok: false, code: 'embedding_mismatch' };
  rt.assertNotAborted();
  const embedded = await rt.ports.embedding.embed({
    text,
    workspaceId: rt.ctx.workspaceId,
    configId: embeddings.configId,
    model: embeddings.model,
    ...(rt.ctx.signal ? { signal: rt.ctx.signal } : {}),
  });
  if (!embedded.ok) {
    return {
      ok: false,
      code:
        embedded.reason === 'mismatch'
          ? 'embedding_mismatch'
          : 'embedding_failed',
    };
  }
  if (!hasComparableVectors(ids, vectors, embedded.vector)) {
    return { ok: false, code: 'embedding_mismatch' };
  }
  return {
    ok: true,
    ids: narrowBySimilarity(
      ids,
      vectors,
      embedded.vector,
      rt.limits.candidateClassifyLimit,
    ),
  };
}
