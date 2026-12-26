/**
 * 턴 함수. 고객 입력 하나를 받아 0~8단계를 돌고 새 상태 · 응답 · 턴 결과 · 추적을 돌려준다. 상태는 저장하지 않는다.
 * 근거: NERV `CLE-SOP-TURN` 「턴 처리 루프」 「턴 결과」, `CLE-SOP-TURN-RESIL` 「턴 함수」 「턴 맥락」 「체크포인트」,
 * `CLE-SOP-TURN-HITL` 「넘김 결과」, `CLE-SOP-TURN-LLM` 「제공자 에러」 「대화 기록」, `CLE-SOP-APPROVAL` 「결정 턴」.
 */
import { NONE_CONCEPT_ID } from '../book';
import type {
  SopTraceHeldAction,
  SopTraceTurnInput,
} from '../trace/sop-trace-event.types';
import {
  automationStage,
  declineBeforeAsking,
  executeStage,
  respondToCard,
  type SopCardResponseResult,
  terminalStage,
} from './sop-action';
import { acquireNeeds, type SopAcquireMessage } from './sop-acquire';
import {
  approvalHandoffDetail,
  caseAwaiting,
  respondToWaitingCard,
  settleApproval,
  traceApprovals,
  turnApprovals,
} from './sop-approval';
import { applyDecision, type SopApprovalInput } from './sop-approval-decision';
import { customerHistoryEntry } from './sop-history';
import { migrateCases, needsMigration } from './sop-migrate';
import {
  composeReplyText,
  replyPrompts,
  SOP_LIMIT_HANDOFF_TEXT,
  SOP_PROVIDER_ERROR_TEXT,
  SOP_SESSION_LIMIT_TEXT,
  withApprovalNotices,
} from './sop-reply';
import { resolveSopRunnerLimits } from './sop-runner-limits';
import {
  SopLlmProviderError,
  type SopRunnerPorts,
  type SopTraceEvent,
} from './sop-runner.ports';
import {
  SOP_OUTCOME_PRIORITY,
  SOP_TERMINAL_CASE_STATUSES,
  type SopCase,
  type SopHandoffResult,
  type SopHistoryEntry,
  type SopLlmErrorKind,
  type SopReply,
  type SopRunnerState,
  type SopTurnApprovals,
  type SopTurnContext,
  type SopTurnInput,
  type SopTurnOutcome,
} from './sop-runner.types';
import {
  casesAwaitingApproval,
  isInProgress,
  isLive,
  isSelecting,
} from './sop-case-state';
import {
  answerChoice,
  answerResolution,
  dropStatedDuplicate,
  openCase,
  promotePending,
  routeMessage,
  selectProcedure,
  type SopSelectResult,
} from './sop-select';
import { SopTraceRecorder, type SopTurnTimings } from './sop-trace';
import { isOutOfScopeInquiry, recordUnmatched } from './sop-unmatched';
import {
  SopHandoffSignal,
  SopNoApprovedVersionError,
  SopSessionLimitSignal,
  SopTurnRuntime,
} from './sop-turn-runtime';
import { rawValues } from './sop-values';

/** 턴 함수의 결과. 정본은 `CLE-SOP-TURN-RESIL` 「턴 함수」다. */
export interface SopTurnResult {
  /** 다음 체크포인트에 넣을 상태. `error` 턴이면 턴 전 상태 그대로다. */
  state: SopRunnerState;
  reply: SopReply;
  outcome: SopTurnOutcome;
  /** 턴 동안 쌓인 추적 이벤트 */
  trace: SopTraceEvent[];
  /** `handoff` 턴의 넘김 결과. 노드가 `handoff` 포트 출력으로 바꾼다. */
  handoff: SopHandoffResult | null;
  /**
   * `out_of_scope` 턴에만 있다. 이어진 범위 밖 문의를 받은 순서대로 줄바꿈으로 이은 글이고 노드가 다음 노드로 넘긴다.
   */
  customerMessage?: string;
  /**
   * `error` 턴의 제공자 에러 분류와, 제공자가 알렸으면 대기 시간(밀리초, `rate_limit` 만). 노드가 `error` 포트 코드와
   * `retryAfterSec` 으로 바꾼다.
   */
  error: { kind: SopLlmErrorKind; retryAfterMs?: number } | null;
  /** 이 턴에 만든 승인 요청과 반영한 결정. 남길 것이 없으면 없다. `error` 턴에는 `settled` 만 있다. */
  approvals?: SopTurnApprovals;
  timings: SopTurnTimings;
}

/** 요청 건 하나가 이 턴에 받은 일 */
type SopCaseWork =
  | { kind: 'message'; text: string; focus: boolean }
  | { kind: 'origin' }
  | {
      kind: 'confirmation';
      input: Extract<SopTurnInput, { kind: 'confirmation' }>;
    }
  | { kind: 'choice'; procedureId: string }
  | { kind: 'approval'; input: SopApprovalInput }
  | { kind: 'resume' };

/** 한 요청 건을 한 번 진행할 때 4~8단계를 되도는 상한. 이동 한도와 별개인 무한 반복 방어다. */
const SOP_CASE_LOOP_GUARD = 64;

/**
 * 턴 하나를 처리한다. 쓸 수 있는 승인 버전이 없으면 `SopNoApprovedVersionError` 를 던지고 턴을 돌리지 않는다.
 * 턴 맥락의 취소 신호가 중단되면 `SopTurnAbortedError` 를 던진다. 그 밖의 결과는 모두 반환값으로 돌려준다.
 */
export async function runTurn(
  state: SopRunnerState,
  input: SopTurnInput,
  ctx: SopTurnContext,
  ports: SopRunnerPorts,
): Promise<SopTurnResult> {
  const startedAt = ports.clock.monotonicMs();
  const limits = resolveSopRunnerLimits(ctx.limits);
  const turnIndex = state.counters.turns + 1;
  const trace = new SopTraceRecorder(ctx, turnIndex, ports.clock, ports.trace);
  const version = await ports.book.latest();
  if (!version) throw new SopNoApprovedVersionError();
  trace.setBook(version.bookId, version.version);
  const work = structuredClone(state);
  if (input.kind === 'approval') {
    work.counters.approvalTurns = (work.counters.approvalTurns ?? 0) + 1;
  }
  const rt = new SopTurnRuntime(
    work,
    version,
    ctx,
    ports,
    limits,
    trace,
    turnIndex,
  );
  trace.emit('turn_start', null, {
    input: describeInput(input),
    identity: ctx.identity ?? null,
    principal: ctx.principal?.userId ?? null,
  });

  if (
    input.kind === 'approval' &&
    !caseAwaiting(work.cases, input.approvalRequestId)
  ) {
    return finishUnchanged(rt, startedAt);
  }

  const touched = new Set<string>();
  let handoff: SopHandoffResult | null = null;
  let userEnded = false;
  // 한도로 처리가 끊기지 않고 끝났는가. 끊긴 턴은 누가 메시지를 받았는지 알 수 없어 받지 못한 발화를 남기지 않는다.
  let finishedWithinLimits = false;
  // 처리(0~8단계)를 마치고 응답 작성에 들어갔는가. 이 뒤에 닿은 LLM 호출 한도는 응답 작성에서 닿은 것이다.
  let processed = false;
  // 범위 밖 문의로 끝나 응답을 작성하지 않는 턴은 null 이다. 알릴 것이 없는 결정 턴은 빈 글이다.
  let replyText: string | null;
  let outcome: SopTurnOutcome;
  let customerMessage: string | null = null;
  try {
    try {
      userEnded = await processTurn(rt, input, touched);
      finishedWithinLimits = true;
    } catch (err) {
      if (!(err instanceof SopHandoffSignal)) throw err;
      handoff = buildHandoff(rt, err, input);
      finishedWithinLimits = !isLimitHandoff(err);
    }
    processed = true;
    customerMessage = settleOutOfScope(
      rt,
      input,
      finishedWithinLimits && !handoff,
    );
    if (customerMessage !== null) {
      replyText = null;
      outcome = 'out_of_scope';
    } else {
      const composed = await trace.stage('reply', () =>
        composeReplyText(rt, {
          input,
          touched,
          handoff: handoff
            ? { reason: handoff.reason, caseId: handoff.caseId }
            : null,
          userEnded,
        }),
      );
      ({ outcome, handoff, replyText } = closeComposedTurn(
        rt,
        input,
        composed,
        {
          handoff,
          userEnded,
        },
      ));
    }
  } catch (err) {
    if (err instanceof SopLlmProviderError) {
      return finishError(rt, state, err, startedAt);
    }
    if (
      !(err instanceof SopSessionLimitSignal) &&
      !(err instanceof SopHandoffSignal)
    ) {
      throw err;
    }
    const limited = outcomeOnReplyLimit(
      rt,
      err,
      input,
      processed ? { handoff, userEnded } : null,
    );
    outcome = limited.outcome;
    replyText = withApprovalNotices(rt, limited.replyText);
    handoff = limited.handoff;
  }

  return finishTurn(rt, input, startedAt, {
    outcome,
    handoff,
    replyText,
    customerMessage,
    finishedWithinLimits,
  });
}

/** 턴이 어떻게 끝났는지와 고객에게 보낼 글 */
interface SopTurnClosing {
  outcome: SopTurnOutcome;
  handoff: SopHandoffResult | null;
  /** 응답을 작성하지 않은 턴은 null 이다. */
  replyText: string | null;
}

/**
 * 응답을 작성한 턴이 어떻게 끝나는지 정한다. 최대 턴에 닿았는데 담당자를 기다리는 건이 있으면 그 건을 넘기고 넘김 안내를
 * 뒤에 붙인다.
 */
function closeComposedTurn(
  rt: SopTurnRuntime,
  input: SopTurnInput,
  composed: string | null,
  {
    handoff,
    userEnded,
  }: Pick<SopTurnClosing, 'handoff'> & {
    userEnded: boolean;
  },
): SopTurnClosing {
  const outcome = decideOutcome(rt, handoff, userEnded);
  const waiting =
    outcome === 'max_turns' ? handOffWaitingCase(rt, input) : null;
  const replyText = withApprovalNotices(rt, composed);
  if (waiting === null) return { outcome, handoff, replyText };
  return {
    outcome: 'handoff',
    handoff: waiting,
    replyText: [replyText, SOP_LIMIT_HANDOFF_TEXT]
      .filter((part) => part !== '')
      .join('\n\n'),
  };
}

/** 끝난 턴을 상태와 추적에 적고 결과를 만든다. */
function finishTurn(
  rt: SopTurnRuntime,
  input: SopTurnInput,
  startedAt: number,
  closing: SopTurnClosing & {
    customerMessage: string | null;
    finishedWithinLimits: boolean;
  },
): SopTurnResult {
  const { outcome, handoff, replyText, customerMessage, finishedWithinLimits } =
    closing;
  const { state: work, trace, version, ports, turnIndex } = rt;
  const reply: SopReply = {
    text: replyText ?? '',
    ...replyPrompts(rt, outcome),
  };
  if (
    outcome === 'handoff' ||
    outcome === 'max_turns' ||
    outcome === 'out_of_scope' ||
    outcome === 'user_ended'
  ) {
    reply.cards = [];
    reply.choices = [];
    reply.asking = [];
  }
  work.pendingInput = pendingInputFor(outcome);
  work.history = appendHistory(rt, input, replyText);
  work.counters.turns = turnIndex;
  work.lastVersion = version.version;
  if (finishedWithinLimits) recordUnmatched(rt);
  if (reply.text !== '') trace.emit('reply', null, { text: reply.text });
  const approvals = turnApprovals(rt);
  traceApprovals(rt);
  const timings = trace.timings(ports.clock.monotonicMs() - startedAt);
  trace.emit('turn_end', null, { reason: outcome, timings });
  return {
    state: work,
    reply,
    outcome,
    trace: trace.events,
    handoff,
    ...(customerMessage !== null ? { customerMessage } : {}),
    error: null,
    ...(approvals ? { approvals } : {}),
    timings,
  };
}

/**
 * 범위 밖 문의가 이어졌는지 정한다. 이어졌으면 다음 노드에 넘길 글을, 아니면 null 을 돌려준다. 처음 온 문의는 원문을
 * 상태에 적어 두고 되묻는다. 범위 밖 문의가 아니거나 처리가 끊긴 턴은 적어 둔 글을 지운다.
 * 근거: `CLE-SOP-TURN-CASE` 「범위 밖 문의」.
 */
function settleOutOfScope(
  rt: SopTurnRuntime,
  input: SopTurnInput,
  finished: boolean,
): string | null {
  const asked = rt.state.outOfScopeMessage;
  delete rt.state.outOfScopeMessage;
  if (
    rt.ctx.outOfScopeAllowed !== true ||
    !finished ||
    input.kind !== 'message' ||
    !isOutOfScopeInquiry(rt)
  ) {
    return null;
  }
  if (asked !== undefined) return `${asked}\n${input.text}`;
  rt.state.outOfScopeMessage = input.text;
  return null;
}

/** 0단계부터 8단계까지 돈다. 고객이 대화를 끝냈으면 참을 돌려준다. */
async function processTurn(
  rt: SopTurnRuntime,
  input: SopTurnInput,
  touched: Set<string>,
): Promise<boolean> {
  const pending = new Map<string, SopCaseWork>();
  // 이행 전에 메시지를 기다리던 요청 건. 이행으로 상태가 바뀌어도 이번 메시지는 그 요청 건의 답이다.
  const waitingMessage = new Set(
    rt.state.cases
      .filter(
        (item) => item.status === 'asking' || item.status === 'awaiting_choice',
      )
      .map((item) => item.id),
  );
  const rerun = new Set<string>();
  if (needsMigration(rt)) {
    const migrated = await rt.trace.stage('version', () =>
      migrateCases(rt, input),
    );
    for (const caseId of migrated.rerun) {
      rerun.add(caseId);
      pending.set(caseId, { kind: 'resume' });
    }
    for (const caseId of migrated.cancelled) touched.add(caseId);
  }
  if (input.kind === 'message') {
    const routed = await rt.trace.stage('concept', () =>
      routeMessage(rt, input.text),
    );
    if (routed.ended) return true;
    rt.messageRoute = {
      conceptNone: routed.conceptNone,
      routed: new Set(routed.routed),
    };
    const targets = new Set(routed.targets);
    for (const caseId of rerun) {
      if (waitingMessage.has(caseId)) targets.add(caseId);
    }
    const multiple = targets.size > 1;
    for (const caseId of targets) {
      pending.set(caseId, {
        kind: 'message',
        text: input.text,
        focus: multiple,
      });
    }
  } else if (input.kind === 'approval') {
    // 새 버전으로 이행한 요청 건은 실행하지 않고 새 카드를 보인다.
    const item = caseAwaiting(rt.state.cases, input.approvalRequestId);
    if (item) pending.set(item.id, { kind: 'approval', input });
  } else if (pending.has(input.caseId)) {
    // 승인 버전이 바뀌어 카드 · 선택지를 새 버전으로 다시 만든다. 옛 카드 · 선택지에 대한 응답은 쓰지 않는다.
    if (input.kind === 'confirmation') {
      const item = rt.findCase(input.caseId);
      rt.trace.emit('confirm', input.caseId, {
        // 이행이 보류 action 을 지웠으면 요청 건의 지금 절차를 싣는다.
        procedureId:
          item?.pendingAction?.procedureId ?? item?.procedureId ?? undefined,
        actionId: input.actionId,
        version: input.version,
        state: 'stale',
      });
    } else {
      rt.trace.emit('choice', input.caseId, {
        procedureId: input.procedureId,
        via: 'choice',
        state: 'unmatched',
      });
    }
  } else if (input.kind === 'confirmation') {
    pending.set(input.caseId, { kind: 'confirmation', input });
  } else {
    pending.set(input.caseId, {
      kind: 'choice',
      procedureId: input.procedureId,
    });
  }

  for (;;) {
    for (const promoted of promotePending(rt)) {
      pending.set(promoted.id, { kind: 'origin' });
    }
    for (const item of rt.state.cases) {
      if (
        item.status === 'blocked_on_lock' &&
        item.waitingLock &&
        rt.lockHolder(item.waitingLock) === null &&
        !pending.has(item.id)
      ) {
        pending.set(item.id, { kind: 'resume' });
      }
    }
    // `dropStatedDuplicate` 가 순회 중에 요청 건을 지울 수 있어 매 반복마다 `rt.state.cases` 를 다시 읽는다.
    // 지운 요청 건을 가리키는 앞선 이벤트의 caseId 는 추적에만 남는다(CLE-SOP-EVAL-TRACE `case.dropped`).
    // 담당자의 결정을 먼저 반영한다. 만료로 넘기는 턴에 다른 요청 건의 카드를 새로 만들지 않는다.
    const next =
      rt.state.cases.find(
        (item) => pending.get(item.id)?.kind === 'approval',
      ) ?? rt.state.cases.find((item) => pending.has(item.id));
    if (!next) break;
    const job = pending.get(next.id)!;
    pending.delete(next.id);
    if (!isLive(next)) continue;
    if (
      (job.kind === 'message' || job.kind === 'origin') &&
      dropStatedDuplicate(rt, next)
    ) {
      continue;
    }
    rt.currentCaseId = next.id;
    touched.add(next.id);
    await processCase(rt, next, job);
    rt.currentCaseId = null;
  }
  return false;
}

/** 요청 건 하나를 막히거나 끝날 때까지 진행한다. */
async function processCase(
  rt: SopTurnRuntime,
  item: SopCase,
  job: SopCaseWork,
): Promise<void> {
  const utterance =
    job.kind === 'message'
      ? job.text
      : job.kind === 'origin'
        ? item.origin.text
        : null;
  if (
    job.kind === 'message' ||
    (job.kind === 'origin' && item.origin.turn === rt.turnIndex)
  ) {
    rt.caseTurn(item.id).heardMessage = true;
  }
  if (utterance !== null) rt.caseTurn(item.id).utterance = utterance;
  const messages = messagesToRead(rt, item, job);
  const entry = await enterCase(rt, item, job, utterance, messages);
  if (entry === 'stop') return;
  await runProcedure(
    rt,
    item,
    entry === 'execute' ? 'execute' : 'acquire',
    messages,
  );
}

/**
 * 값 획득이 읽을 고객 메시지. 이 턴에 요청 건이 받은 메시지다. 대기열에서 올라온 요청 건은 연 메시지만 읽는다. 선택지에
 * 답하는 턴이면 요청 건을 연 메시지를 뒤에 더한다. 고객은 선택지를 받기 전에 주문번호 같은 값을 이미 말했을 수 있고,
 * 카드로 고르면 이 턴의 글이 없다. 요청 건의 상태를 보므로 선택지 답을 처리하기 전에 부른다.
 * 근거: NERV `CLE-SOP-TURN-VALID` 「값 획득 (4단계)」.
 */
function messagesToRead(
  rt: SopTurnRuntime,
  item: SopCase,
  job: SopCaseWork,
): SopAcquireMessage[] {
  const { turn, text } = item.origin;
  const origin: SopAcquireMessage = {
    text,
    ...(turn === rt.turnIndex ? {} : { from: 'origin' }),
  };
  if (job.kind === 'origin') return [origin];
  const heard = job.kind === 'message' ? [{ text: job.text }] : [];
  const answersChoice =
    job.kind === 'choice' ||
    (job.kind === 'message' && item.status === 'awaiting_choice');
  if (!answersChoice) return heard;
  const shared = rt.state.cases.some(
    (other) => other.id !== item.id && other.origin.turn === turn,
  );
  return [...heard, { ...origin, skipListPick: shared }];
}

type SopCaseEntry = 'acquire' | 'execute' | 'stop';

/** 입력 종류와 요청 건 상태로 어디서부터 진행할지 정한다. */
async function enterCase(
  rt: SopTurnRuntime,
  item: SopCase,
  job: SopCaseWork,
  utterance: string | null,
  messages: readonly SopAcquireMessage[],
): Promise<SopCaseEntry> {
  if (job.kind === 'approval') {
    return fromCard(
      await rt.trace.stage('automation', () =>
        applyDecision(rt, item, job.input),
      ),
    );
  }
  if (job.kind === 'confirmation') {
    if (item.status === 'awaiting_approval') {
      await rt.trace.stage('automation', () =>
        respondToWaitingCard(rt, item, job.input),
      );
      return 'stop';
    }
    if (item.status !== 'awaiting_confirm') {
      rt.trace.emit('confirm', item.id, {
        procedureId: item.pendingAction?.procedureId,
        actionId: job.input.actionId,
        version: job.input.version,
        state: 'stale',
      });
      return 'stop';
    }
    return fromCard(
      await rt.trace.stage('automation', () =>
        respondToCard(rt, item, job.input),
      ),
    );
  }
  if (job.kind === 'choice') {
    if (item.status !== 'awaiting_choice') {
      rt.trace.emit('choice', item.id, {
        state: 'unmatched',
        procedureId: job.procedureId,
        via: 'choice',
      });
      return 'stop';
    }
    return fromSelect(
      await rt.trace.stage('select', () =>
        answerChoice(rt, item, { procedureId: job.procedureId }),
      ),
    );
  }
  switch (item.status) {
    case 'awaiting_confirm':
    case 'awaiting_approval':
      // 글은 확정도 취소도 아니다. 카드는 그대로 두고 다시 보여 준다.
      return 'stop';
    case 'awaiting_choice':
      if (utterance === null) return 'stop';
      return fromSelect(
        await rt.trace.stage('select', () =>
          answerChoice(rt, item, { text: utterance }),
        ),
      );
    case 'blocked_on_lock':
      return 'acquire';
    case 'asking':
      if (
        utterance !== null &&
        item.asking !== null &&
        item.asking.needs.length > 0 &&
        isSelecting(item)
      ) {
        return fromSelect(
          await rt.trace.stage('select', () =>
            answerResolution(rt, item, utterance),
          ),
        );
      }
      if (
        item.asking === null ||
        item.asking.needs.length === 0 ||
        isSelecting(item)
      ) {
        return select(rt, item, utterance, job, messages);
      }
      return 'acquire';
    default:
      if (item.status === 'idle' || isSelecting(item)) {
        return select(rt, item, utterance, job, messages);
      }
      return 'acquire';
  }
}

async function select(
  rt: SopTurnRuntime,
  item: SopCase,
  utterance: string | null,
  job: SopCaseWork,
  messages: readonly SopAcquireMessage[],
): Promise<SopCaseEntry> {
  const focus = job.kind === 'origin' || (job.kind === 'message' && job.focus);
  const result = await rt.trace.stage('select', () =>
    selectProcedure(rt, item, utterance, {
      focus: focus || utterance === null,
      fromMessage: utterance !== null,
      messages,
    }),
  );
  return fromSelect(result);
}

function fromCard(result: SopCardResponseResult): SopCaseEntry {
  if (result === 'execute') return 'execute';
  return result === 'reacquire' || result === 'moved' ? 'acquire' : 'stop';
}

function fromSelect(result: SopSelectResult): SopCaseEntry {
  return result === 'entered' ? 'acquire' : 'stop';
}

/** 4~8단계. 같은 턴에 다음 절차로 이어 가면 다시 4단계부터 돈다. */
async function runProcedure(
  rt: SopTurnRuntime,
  item: SopCase,
  start: 'acquire' | 'execute',
  heard: readonly SopAcquireMessage[],
): Promise<void> {
  let step: 'acquire' | 'execute' = start;
  let messages = heard;
  for (let round = 0; ; round += 1) {
    if (round >= SOP_CASE_LOOP_GUARD) {
      throw new Error(`SOP 요청 건 ${item.id} 의 진행이 끝나지 않습니다`);
    }
    const procedure = rt.procedure(item.procedureId);
    if (!procedure || !isInProgress(item)) return;
    if (step === 'acquire') {
      const acquired = await rt.trace.stage('acquire', () =>
        acquireNeeds(rt, item, procedure.needs, {
          messages,
          allowAsk: true,
          condition: procedure.condition,
        }),
      );
      if (acquired.kind === 'condition_false') {
        if (item.status !== 'active') rt.setStatus(item, 'active');
        const declined = await rt.trace.stage('automation', () =>
          Promise.resolve(
            declineBeforeAsking(rt, item, procedure, acquired.referenced),
          ),
        );
        if (declined === 'blocked') return;
        continue;
      }
      if (acquired.kind !== 'filled') {
        rt.setStatus(item, 'asking');
        return;
      }
      if (item.status !== 'active') rt.setStatus(item, 'active');
      if (procedure.action) {
        const decided = await rt.trace.stage('automation', () =>
          automationStage(rt, item, procedure),
        );
        if (decided === 'blocked') return;
        if (decided !== 'execute') continue;
      }
    }
    step = 'acquire';
    if (procedure.action) {
      const executed = await rt.trace.stage('execute', () =>
        executeStage(rt, item, procedure),
      );
      if (executed !== 'verified') continue;
    }
    const ended = await rt.trace.stage('terminal', () =>
      Promise.resolve(terminalStage(rt, item, procedure)),
    );
    if (ended !== 'forward') return;
    messages = [];
  }
}

/** 턴 LLM 호출 한도 등으로 처리가 끊긴 넘김인가. 이때는 누가 메시지를 받았는지 알 수 없다. */
function isLimitHandoff(signal: SopHandoffSignal): boolean {
  return signal.reason === 'limit';
}

/**
 * 넘김 결과를 만든다. 요청 건을 결과에 담은 뒤 잠금을 풀고, 진행 중인 다른 요청 건은 `handed_off`,
 * `idle` 요청 건은 `done` 으로 끝낸다.
 */
function buildHandoff(
  rt: SopTurnRuntime,
  signal: SopHandoffSignal,
  input: SopTurnInput,
): SopHandoffResult {
  const holder =
    (signal.caseId !== null ? rt.findCase(signal.caseId) : undefined) ??
    (rt.currentCaseId !== null ? rt.findCase(rt.currentCaseId) : undefined) ??
    rt.state.cases.find(isInProgress) ??
    openCase(
      rt,
      NONE_CONCEPT_ID,
      input.kind === 'message' ? input.text : '',
      null,
    );
  // 승인한 action 을 실행한 뒤 넘어가면 넘김 결과의 요청 건에도 처리 결과가 실려야 한다.
  settleApproval(rt);
  holder.handoff = { reason: signal.reason, detail: signal.detail };
  rt.setStatus(holder, 'handed_off');
  const result: SopHandoffResult = {
    reason: signal.reason,
    caseId: holder.id,
    cases: structuredClone(rt.state.cases),
    values: structuredClone(holder.values),
    pendingAction: holder.pendingAction
      ? structuredClone(holder.pendingAction)
      : null,
    detail: signal.detail,
  };
  for (const item of rt.state.cases) {
    rt.releaseLocks(item.id);
    if (
      item.id === holder.id ||
      SOP_TERMINAL_CASE_STATUSES.includes(item.status)
    ) {
      continue;
    }
    rt.setStatus(item, item.status === 'idle' ? 'done' : 'handed_off');
  }
  rt.trace.emit('handoff', holder.id, {
    reason: signal.reason,
    heldActions: heldActions(rt.state.cases),
  });
  return result;
}

/**
 * 담당자의 결정을 기다리는 채로 대화의 한도에 닿으면 `approval_required` 로 넘긴다. `max_turns` 로 끝내면 아무도 이어받지
 * 않는다. 여럿이면 먼저 확정한 요청 건이 넘김을 일으킨 건이다. 기다리는 요청 건이 없으면 null 이다.
 * 근거: `CLE-SOP-APPROVAL` 「턴 번호와 한도」.
 */
function handOffWaitingCase(
  rt: SopTurnRuntime,
  input: SopTurnInput,
): SopHandoffResult | null {
  const item = casesAwaitingApproval(rt.state.cases).find(
    (candidate) => candidate.pendingAction !== null,
  );
  if (!item) return null;
  return buildHandoff(
    rt,
    new SopHandoffSignal(
      'approval_required',
      item.id,
      approvalHandoffDetail(item.pendingAction!, 'max_turns'),
    ),
    input,
  );
}

/**
 * `handoff.heldActions[]`. 넘김을 일으킨 요청 건만이 아니라 모든 요청 건의 보류 action 을 모은다.
 * 인자는 `tool_call.args` 와 같은 모양(인자 이름마다 `{ value, source }`)이다.
 */
function heldActions(cases: readonly SopCase[]): SopTraceHeldAction[] {
  const held: SopTraceHeldAction[] = [];
  for (const item of cases) {
    const pending = item.pendingAction;
    if (!pending) continue;
    held.push({
      caseId: item.id,
      contractId: pending.toolContractId,
      args: rawValues(pending.params),
    });
  }
  return held;
}

/** 요청 건이 하나 이상 있고 모두 끝났는가 */
function allCasesTerminal(cases: readonly SopCase[]): boolean {
  return (
    cases.length > 0 &&
    cases.every((item) => SOP_TERMINAL_CASE_STATUSES.includes(item.status))
  );
}

/**
 * LLM 호출 한도 신호가 턴 바깥으로 올라온 경우의 결과 · 응답 · 넘김.
 * 처리를 마친 뒤(`settled` 가 있을 때)이고 처리가 넘김 · 대화 끝 · 모두 끝남을 정했으면 그 결과를 그대로 둔다.
 * 그 밖에는 세션 한도면 max_turns, 턴 한도면 limit 넘김이다. 담당자의 결정을 기다리는 요청 건이 있으면 세션 한도도
 * 넘김이다.
 */
function outcomeOnReplyLimit(
  rt: SopTurnRuntime,
  err: SopSessionLimitSignal | SopHandoffSignal,
  input: SopTurnInput,
  settled: { handoff: SopHandoffResult | null; userEnded: boolean } | null,
): {
  outcome: SopTurnOutcome;
  replyText: string;
  handoff: SopHandoffResult | null;
} {
  const decided = settled
    ? settledOutcome(rt, settled.handoff, settled.userEnded)
    : null;
  if (decided !== null) {
    // 응답 작성에서 LLM 호출 한도에 닿았다. 처리가 정한 넘김 · 대화 끝 · 모두 끝남과 넘김 사유는 그대로 둔다.
    return {
      outcome: decided,
      replyText:
        decided === 'handoff' ? SOP_LIMIT_HANDOFF_TEXT : SOP_SESSION_LIMIT_TEXT,
      handoff: settled?.handoff ?? null,
    };
  }
  if (err instanceof SopSessionLimitSignal) {
    const waiting = handOffWaitingCase(rt, input);
    if (waiting !== null) {
      return {
        outcome: 'handoff',
        replyText: SOP_LIMIT_HANDOFF_TEXT,
        handoff: waiting,
      };
    }
    return {
      outcome: 'max_turns',
      replyText: SOP_SESSION_LIMIT_TEXT,
      handoff: settled?.handoff ?? null,
    };
  }
  // 응답 작성에서 턴 LLM 호출 한도에 닿았다. 처리 중의 넘김 신호는 안쪽에서 받으므로 여기 오는 것은 응답 작성뿐이다.
  return {
    outcome: 'handoff',
    replyText: SOP_LIMIT_HANDOFF_TEXT,
    handoff: buildHandoff(rt, err, input),
  };
}

/** 처리가 정한 넘김 · 대화 끝. 그 밖이면 null 이다. */
function endedOutcome(
  handoff: SopHandoffResult | null,
  userEnded: boolean,
): Extract<SopTurnOutcome, 'handoff' | 'user_ended'> | null {
  if (handoff) return 'handoff';
  return userEnded ? 'user_ended' : null;
}

/**
 * 처리가 정한 턴 결과 가운데 노드를 끝내는 넘김 · 대화 끝 · 모두 끝남. 그 밖이면 null 이다.
 * 응답 작성에서 LLM 호출 한도에 닿아도 이 결과는 바꾸지 않는다. 별도 추적 이벤트는 더하지 않는다.
 */
function settledOutcome(
  rt: SopTurnRuntime,
  handoff: SopHandoffResult | null,
  userEnded: boolean,
): Extract<SopTurnOutcome, 'handoff' | 'user_ended' | 'completed'> | null {
  return (
    endedOutcome(handoff, userEnded) ??
    (allCasesTerminal(rt.state.cases) ? 'completed' : null)
  );
}

/** 턴 결과. 넘김 · 대화 끝 · 우선순위 · 최대 턴 순서로 정한다. */
function decideOutcome(
  rt: SopTurnRuntime,
  handoff: SopHandoffResult | null,
  userEnded: boolean,
): SopTurnOutcome {
  const ended = endedOutcome(handoff, userEnded);
  if (ended !== null) return ended;
  const outcome = outcomeOfCases(rt.state.cases);
  if (
    rt.limits.maxTurns > 0 &&
    rt.customerTurns >= rt.limits.maxTurns &&
    outcome !== 'completed'
  ) {
    rt.trace.emit('limit', null, {
      counter: 'turns',
      value: rt.customerTurns,
      limit: rt.limits.maxTurns,
    });
    return 'max_turns';
  }
  return outcome;
}

/** 요청 건들의 상태에서 우선순위가 가장 높은 턴 결과 */
function outcomeOfCases(cases: readonly SopCase[]): SopTurnOutcome {
  for (const candidate of SOP_OUTCOME_PRIORITY) {
    if (candidate === 'handoff' || candidate === 'answered') continue;
    if (candidate === 'completed') {
      if (allCasesTerminal(cases)) return 'completed';
      continue;
    }
    if (cases.some((item) => item.status === candidate)) return candidate;
  }
  return 'answered';
}

function pendingInputFor(
  outcome: SopTurnOutcome,
): SopRunnerState['pendingInput'] {
  switch (outcome) {
    case 'awaiting_confirm':
    case 'awaiting_approval':
      return 'confirmation';
    case 'awaiting_choice':
      return 'choice';
    case 'asking':
    case 'blocked_on_lock':
    case 'answered':
      return 'message';
    default:
      return null;
  }
}

/**
 * 이미 반영한 결정의 신호가 다시 왔다. 요청 건 · 대화 기록 · 이행 버전을 그대로 두고 턴 번호만 올린다. 응답 글은 비운다.
 * 턴 번호를 올리지 않으면 다음 턴의 추적이 이 턴과 같은 번호가 된다.
 */
function finishUnchanged(rt: SopTurnRuntime, startedAt: number): SopTurnResult {
  const { state } = rt;
  const outcome = outcomeOfCases(state.cases);
  state.counters.turns = rt.turnIndex;
  const timings = rt.trace.timings(rt.ports.clock.monotonicMs() - startedAt);
  rt.trace.emit('turn_end', null, { reason: outcome, timings });
  return {
    state,
    reply: { text: '', ...replyPrompts(rt, outcome) },
    outcome,
    trace: rt.trace.events,
    handoff: null,
    error: null,
    timings,
  };
}

/** 제공자 에러 턴. 체크포인트는 턴 전 상태로 두고 분류별 고정 안내로 답한다. */
function finishError(
  rt: SopTurnRuntime,
  before: SopRunnerState,
  err: SopLlmProviderError,
  startedAt: number,
): SopTurnResult {
  const { kind, retryAfterMs } = err;
  const reply: SopReply = {
    text: SOP_PROVIDER_ERROR_TEXT[kind],
    cards: [],
    choices: [],
    asking: [],
  };
  rt.trace.emit('reply', null, { text: reply.text });
  const approvals = turnApprovals(rt, { error: true });
  traceApprovals(rt, { error: true });
  const timings = rt.trace.timings(rt.ports.clock.monotonicMs() - startedAt);
  rt.trace.emit('turn_end', null, { reason: 'error', timings });
  return {
    state: before,
    reply,
    outcome: 'error',
    trace: rt.trace.events,
    handoff: null,
    error: { kind, ...(retryAfterMs !== null ? { retryAfterMs } : {}) },
    ...(approvals ? { approvals } : {}),
    timings,
  };
}

/**
 * 대화 기록. 확인 카드와 선택지는 고른 결과만 한 줄로 넣는다. 결정 턴은 고객이 보낸 것이 없어 응답만 넣는다. 응답 글이
 * 없는 턴은 고객 메시지만 넣는다. 최근 N 개만 남긴다.
 */
function appendHistory(
  rt: SopTurnRuntime,
  input: SopTurnInput,
  replyText: string | null,
): SopHistoryEntry[] {
  const entries = [...rt.state.history];
  if (input.kind !== 'approval') {
    entries.push(
      customerHistoryEntry(input, (id) => rt.procedure(id)?.label ?? null),
    );
  }
  if (replyText) entries.push({ role: 'agent', text: replyText });
  return entries.slice(-rt.limits.historyMessages);
}

/**
 * `turn_start.input`. runner 입력을 그대로 옮긴다. 고객 메시지 본문과 확인 카드의 고친 값은 그 시점의 값을 싣는
 * 예외다(`CLE-SOP-EVAL-TRACE` 「id 만 담는 규칙」). 담당자가 고객에게 전할 글은 싣지 않는다. 자르기와 자격 증명 가림은
 * 저장할 때 수집기가 건다.
 */
function describeInput(input: SopTurnInput): SopTraceTurnInput {
  switch (input.kind) {
    case 'message':
      return { kind: 'message', text: input.text };
    case 'confirmation':
      return {
        kind: 'confirmation',
        caseId: input.caseId,
        actionId: input.actionId,
        version: input.version,
        decision: input.decision,
        changes: input.changes,
      };
    case 'approval':
      return {
        kind: 'approval',
        approvalRequestId: input.approvalRequestId,
        decision: input.decision,
      };
    default:
      return {
        kind: 'choice',
        caseId: input.caseId,
        procedureId: input.procedureId,
      };
  }
}
