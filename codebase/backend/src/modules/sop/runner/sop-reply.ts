/**
 * 턴 끝 응답 작성. 요청 건마다 재료를 모으고 안내 문서를 찾아 응답 작성을 한 번 부른다.
 * 근거: NERV `CLE-SOP-TURN-LLM` 「응답 작성」 「안내 문서」 「안내 문서 검색」 「제공자 에러」,
 * `CLE-SOP-TURN-VALID-ACCESS` 「LLM 에 넘기는 데이터」, `CLE-SOP-TURN-HITL-CARD` 「내용」 「고른 행 표시」,
 * `CLE-SOP-APPROVAL` 「고객에게 보이는 것」.
 */
import { isPlainRecord } from '../../../common/utils/plain-record';
import { PRODUCT_DEFAULT_TIMEZONE } from '../../../common/utils/timezone';
import { searchesKnowledgeBase } from '../book';
import type { SopTraceKnowledgeData } from '../trace/sop-trace-event.types';
import type {
  SopAskingNeed,
  SopAskingPrompt,
  SopCase,
  SopChoicePrompt,
  SopConfirmCard,
  SopHandoffReason,
  SopLlmErrorKind,
  SopPendingAction,
  SopReply,
  SopTurnInput,
  SopTurnOutcome,
  SopValueSource,
} from './sop-runner.types';
import { casesAwaitingApproval, isLive } from './sop-case-state';
import type { SopTurnRuntime } from './sop-turn-runtime';
import {
  choiceNames,
  findNeed,
  namedActionParams,
  namedCaseValue,
  namedRow,
  namedValue,
} from './sop-value-names';
import { cardActionParams, isCustomerStated } from './sop-values';

/** LLM 제공자 에러의 고정 안내. 정본은 `CLE-SOP-TURN-LLM` 「제공자 에러」다. */
export const SOP_PROVIDER_ERROR_TEXT: Readonly<
  Record<SopLlmErrorKind, string>
> = {
  quota: '지금은 상담을 이어 갈 수 없습니다. 잠시 뒤 다시 시도해 주세요.',
  rate_limit: '요청이 많아 답하지 못했습니다. 잠시 뒤 다시 보내 주세요.',
  auth: '상담 설정에 문제가 있어 답하지 못했습니다. 담당자에게 알려 주세요.',
  unavailable: '응답 서비스에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
  timeout: '응답이 늦어 처리를 멈췄습니다. 다시 보내 주세요.',
  invalid_request: '요청을 처리하지 못했습니다. 다른 말로 다시 보내 주세요.',
  empty_reply: '답을 만들지 못했습니다. 다시 보내 주세요.',
};

/** 턴 한도로 넘길 때의 고정 안내. LLM 을 더 부르지 않는다. 정본은 `CLE-SOP-TURN-HITL` 「넘김 결과」다. */
export const SOP_LIMIT_HANDOFF_TEXT =
  '이 상담은 담당자가 이어서 도와드리겠습니다. 잠시만 기다려 주세요.';

/** 세션 LLM 호출 한도에 닿았을 때의 고정 안내. 정본은 `CLE-SOP-TURN-RESIL` 「세션 LLM 호출 한도에 닿은 턴」이다. */
export const SOP_SESSION_LIMIT_TEXT = '이 대화에서는 더 답변드릴 수 없습니다.';

/** 고객 요청 승인의 고정 안내. 번역하지 않는다. 정본은 `CLE-SOP-APPROVAL` 「고객에게 보이는 것」이다. */
export const SOP_APPROVAL_WAIT_TEXT =
  '담당자 확인이 필요한 요청이라 확인을 요청했습니다. 결과가 나오면 이 대화에서 알려 드리겠습니다.';
export const SOP_APPROVAL_REJECTED_TEXT =
  '요청하신 내용을 담당자가 확인했고 이번에는 진행하지 않기로 했습니다.';
export const SOP_APPROVAL_EXPIRED_TEXT =
  '담당자 확인이 늦어지고 있습니다. 담당자가 이어서 도와드리겠습니다.';

/** 응답 작성이 쓰는 사실. 시스템 식별자(요청 건 ID · 보류 action ID)는 넣지 않는다. */
export interface SopReplyContext {
  input: SopTurnInput;
  /** 이 턴에 진행한 요청 건 */
  touched: ReadonlySet<string>;
  handoff: { reason: SopHandoffReason; caseId: string } | null;
  /** 진행 중인 요청 건이 없을 때 고객이 대화를 끝냈다 */
  userEnded: boolean;
}

/**
 * 확인 카드 · 선택지 · 되묻기 표시를 요청 건 상태에서 만든다. 턴 결과가 `awaiting_approval` 이면 담당자의 결정을
 * 기다리는 카드도 보이고 취소만 받는다. 기다리는 요청 건이 여럿이면 먼저 확정한 것 하나만 보인다.
 */
export function replyPrompts(
  rt: SopTurnRuntime,
  outcome?: SopTurnOutcome,
): Omit<SopReply, 'text'> {
  const cards: SopConfirmCard[] = [];
  const choices: SopChoicePrompt[] = [];
  const asking: SopAskingPrompt[] = [];
  for (const item of rt.state.cases) {
    if (item.status === 'awaiting_confirm' && item.pendingAction) {
      cards.push(confirmCard(rt, item, item.pendingAction));
    }
    if (item.status === 'awaiting_choice' && item.pendingChoice) {
      choices.push({
        caseId: item.id,
        options: item.pendingChoice.options.map((procedureId) => ({
          procedureId,
          label: rt.procedure(procedureId)?.label ?? procedureId,
        })),
      });
    }
    if (item.status === 'asking' && item.asking) {
      if (item.asking.needs.length === 0) {
        asking.push({ caseId: item.id, need: null, description: null });
      }
      for (const { need, offered } of item.asking.needs) {
        asking.push({
          caseId: item.id,
          need,
          description: findNeed(rt, item, need)?.description ?? null,
          ...(offered
            ? { offered: namedOfferedRows(rt, item, need, offered) }
            : {}),
        });
      }
    }
  }
  if (outcome === 'awaiting_approval') {
    const [item] = casesAwaitingApproval(rt.state.cases);
    if (item?.pendingAction) {
      cards.push({
        ...confirmCard(rt, item, item.pendingAction),
        allowedDecisions: ['cancel'],
      });
    }
  }
  return { cards, choices, asking };
}

function confirmCard(
  rt: SopTurnRuntime,
  item: SopCase,
  pending: SopPendingAction,
): SopConfirmCard {
  const procedure = rt.procedure(pending.procedureId);
  // 내부용 값은 카드에 보이지 않는다. 목록에서 고른 내부용 값은 그 자리에 고른 행을 보인다.
  // 값 이름이 있는 값은 이름을 보인다. 실행은 보류 action 의 값으로 한다.
  const params = cardActionParams(
    namedActionParams(rt, item, pending.procedureId, pending.params),
  );
  return {
    caseId: item.id,
    actionId: pending.id,
    version: pending.version,
    procedureId: pending.procedureId,
    procedureLabel: procedure?.label ?? pending.procedureId,
    toolContractId: pending.toolContractId,
    effect: pending.effect,
    level: pending.level,
    raisedBy: pending.raisedBy,
    params,
    summary: pending.summary,
    summaryMissing: pending.summaryMissing,
    lines: cardLines(params),
  };
}

/** 코드가 만든 카드 항목 줄. AI 가 만든 값과 「확인 필요」 값을 표시한다. */
export function cardLines(params: SopConfirmCard['params']): string[] {
  return Object.values(params).map((param) => {
    const marks = [
      ...(param.aiGenerated ? ['AI 작성'] : []),
      ...(param.needsReview ? ['확인 필요'] : []),
    ];
    const value =
      typeof param.value === 'string'
        ? param.value
        : JSON.stringify(param.value);
    return `${param.label}: ${value}${marks.length > 0 ? ` (${marks.join(', ')})` : ''}`;
  });
}

/** 되물을 때 보여 줄 목록의 행. 그 값의 조회 단계가 부른 계약의 이름으로 바꾼다. 되묻기 상태의 행은 그대로 둔다. */
function namedOfferedRows(
  rt: SopTurnRuntime,
  item: SopCase,
  need: string,
  offered: unknown[],
): unknown[] {
  const step = findNeed(rt, item, need)?.acquire.find(
    (candidate) => typeof candidate !== 'string' && candidate.select === true,
  );
  const tool = typeof step === 'object' ? rt.tool(step.api) : undefined;
  return offered.map((row) => namedRow(tool, row));
}

/**
 * 되물을 값 하나의 재료. 값 이름이 있는 선택형 값이면 고를 이름(`options`)을, 조회가 목록을 가져왔으면 그 행
 * (`offered`)을 이름으로 바꿔 함께 넣는다.
 */
function questionMaterial(
  rt: SopTurnRuntime,
  item: SopCase,
  { need: name, offered }: SopAskingNeed,
): Record<string, unknown> {
  const need = findNeed(rt, item, name);
  const options = need ? choiceNames(need.type) : undefined;
  return {
    need: name,
    description: need?.description,
    ...(options ? { options } : {}),
    ...(offered ? { offered: namedOfferedRows(rt, item, name, offered) } : {}),
  };
}

/**
 * 응답 글에 승인 고정 안내를 붙인다. 거절 안내와 담당자가 고객에게 전할 글은 앞에, 승인 대기 안내는 뒤에 둔다. 담당자의
 * 글은 고치지 않는다. 이 턴에 기다리기 시작했어도 그 뒤에 다른 사유로 넘어갔으면 기다린다고 알리지 않는다.
 */
export function withApprovalNotices(
  rt: SopTurnRuntime,
  text: string | null,
): string {
  const { applied, requested } = rt.approvals;
  const rejected = applied?.decision === 'rejected';
  const waiting = requested.some(
    ({ caseId }) => rt.findCase(caseId)?.status === 'awaiting_approval',
  );
  return [
    rejected ? SOP_APPROVAL_REJECTED_TEXT : null,
    rejected ? applied.customerMessage : null,
    text,
    waiting ? SOP_APPROVAL_WAIT_TEXT : null,
  ]
    .filter((part) => typeof part === 'string' && part.trim() !== '')
    .join('\n\n');
}

/** 고정 안내가 대신 말하거나 이 턴에 바뀐 것이 없어 작성한 응답에서 뺄 요청 건 */
function casesLeftOut(rt: SopTurnRuntime): Set<string> {
  const { applied, notStartedCaseId, requested } = rt.approvals;
  const left = new Set<string>();
  for (const { caseId } of requested) {
    if (rt.findCase(caseId)?.status === 'awaiting_approval') left.add(caseId);
  }
  if (applied?.decision === 'rejected') left.add(applied.item.id);
  if (notStartedCaseId !== null) left.add(notStartedCaseId);
  return left;
}

/**
 * 뺀 요청 건 말고 말할 것이 있는가. 이 턴에 진행한 요청 건이 있거나, 고객이 카드를 확정한 턴이면 고객의 답을 기다리는
 * 요청 건이 있다. 결정 턴에서는 진행하지 않은 요청 건을 다시 묻지 않는다.
 */
function hasMoreToSay(
  rt: SopTurnRuntime,
  context: SopReplyContext,
  left: ReadonlySet<string>,
): boolean {
  if (left.size === 0 || context.handoff !== null) return true;
  return rt.state.cases.some(
    (item) =>
      !left.has(item.id) &&
      (context.touched.has(item.id) ||
        (context.input.kind !== 'approval' &&
          (item.status === 'asking' ||
            item.status === 'awaiting_choice' ||
            item.status === 'awaiting_confirm'))),
  );
}

/**
 * 응답 글을 쓴다. 한도 넘김과 승인 만료는 LLM 을 부르지 않고 고정 안내를 쓴다. 승인 고정 안내 말고 말할 것이 없으면
 * null 이다. 그 밖에는 안내 문서 검색 뒤 재료를 모아 응답 작성을 한 번 부른다.
 */
export async function composeReplyText(
  rt: SopTurnRuntime,
  context: SopReplyContext,
): Promise<string | null> {
  if (rt.approvals.applied?.decision === 'expired') {
    return SOP_APPROVAL_EXPIRED_TEXT;
  }
  if (context.handoff?.reason === 'limit') return SOP_LIMIT_HANDOFF_TEXT;
  const left = casesLeftOut(rt);
  if (!hasMoreToSay(rt, context, left)) return null;
  const query = searchQuery(rt, context.input);
  const searched =
    query === null
      ? new Map<string, SearchedGuide[]>()
      : await searchGuides(rt, context, query, left);
  const cases = rt.state.cases
    .filter(
      (item) =>
        !left.has(item.id) && (context.touched.has(item.id) || isLive(item)),
    )
    .map((item) => caseMaterials(rt, item, context, searched));
  const materials: Record<string, unknown> = {
    cases,
    ...(context.handoff ? { handoff: { reason: context.handoff.reason } } : {}),
    ...(context.userEnded ? { ended: true } : {}),
  };
  const result = await rt.compose(
    {
      purpose: 'reply',
      materials,
      history: rt.history,
      lastCustomerMessage: query,
    },
    null,
  );
  return result.text;
}

/** 검색어: 고객의 마지막 메시지 원문. 글이 아닌 입력이면 대화 기록에서 고객이 가장 최근에 보낸 메시지다. */
function searchQuery(rt: SopTurnRuntime, input: SopTurnInput): string | null {
  if (input.kind === 'message') return input.text;
  for (let index = rt.history.length - 1; index >= 0; index -= 1) {
    const entry = rt.history[index];
    if (entry.role === 'customer' && entry.input === undefined)
      return entry.text;
  }
  return null;
}

interface SearchedGuide {
  docId: string;
  title: string;
  body: string;
  score: number;
  /** 지식 저장소에서 찾은 행에만 있다. */
  chunkId?: string;
}

/**
 * 지금 절차에 `guides.search` 가 있는 요청 건마다 검색한다. 계약 ID 와 `topK` 가 같으면 한 번만 부른다.
 * 실패하면 다시 부르지 않고 결과 없이 작성한다.
 *
 * 이어질 응답 작성이 LLM 호출 한도에 걸리면 지식 저장소는 찾지 않는다. 고정 안내로 답하므로 결과를 쓸 곳이 없고 저장소에
 * 따라 LLM 을 더 부를 수 있다(`CLE-SOP-TURN-LLM-REPLY` 「안내 문서 검색」).
 */
async function searchGuides(
  rt: SopTurnRuntime,
  context: SopReplyContext,
  query: string,
  left: ReadonlySet<string>,
): Promise<Map<string, SearchedGuide[]>> {
  const groups = new Map<
    string,
    { toolId: string; topK: number; caseIds: string[] }
  >();
  for (const item of rt.state.cases) {
    if (!context.touched.has(item.id) || left.has(item.id)) continue;
    const search = rt.procedure(item.procedureId)?.guides.search;
    if (!search?.toolId) continue;
    const key = `${search.toolId}\u0000${search.topK}`;
    const group = groups.get(key) ?? {
      toolId: search.toolId,
      topK: search.topK,
      caseIds: [],
    };
    group.caseIds.push(item.id);
    groups.set(key, group);
  }
  const byCase = new Map<string, SearchedGuide[]>();
  for (const group of groups.values()) {
    const tool = rt.tool(group.toolId);
    const inKnowledgeBase = tool !== undefined && searchesKnowledgeBase(tool);
    if (inKnowledgeBase && rt.llmLimitReached) continue;
    const result = await rt.callTool({
      caseId: group.caseIds.length === 1 ? group.caseIds[0] : null,
      contractId: group.toolId,
      args: {
        query: { value: query, source: 'user' },
        topK: { value: group.topK, source: 'user' },
      },
      search: true,
    });
    const rows = result.ok ? guideRows(result.output) : [];
    rt.trace.emit(
      'knowledge',
      group.caseIds.length === 1 ? group.caseIds[0] : null,
      {
        mode: 'search',
        toolId: group.toolId,
        topK: group.topK,
        query,
        caseIds: group.caseIds,
        ok: result.ok,
        results: rows.map(({ docId, score, chunkId, title }) => ({
          docId,
          score,
          ...(inKnowledgeBase ? { chunkId, title } : {}),
        })),
        ...(inKnowledgeBase
          ? {
              knowledgeBase: searchedKnowledgeBase(
                rt,
                result.ok ? result.output : null,
              ),
            }
          : {}),
        errorClass: result.ok ? undefined : result.errorClass,
        code: result.ok ? undefined : result.code,
      },
    );
    for (const caseId of group.caseIds) byCase.set(caseId, rows);
  }
  return byCase;
}

/** 추적에 싣는 저장소. 검색이 실패했으면 이름을 몰라 노드가 고른 ID 만 싣고 고르지 않았으면 싣지 않는다. */
function searchedKnowledgeBase(
  rt: SopTurnRuntime,
  output: Record<string, unknown> | null,
): SopTraceKnowledgeData['knowledgeBase'] {
  if (output !== null) {
    const found = output.knowledgeBase;
    return isPlainRecord(found) &&
      typeof found.id === 'string' &&
      typeof found.name === 'string'
      ? { id: found.id, name: found.name }
      : undefined;
  }
  const chosen = rt.ctx.knowledgeBase;
  return chosen === null ? undefined : { id: chosen.id };
}

function guideRows(output: Record<string, unknown>): SearchedGuide[] {
  const rows = output.rows;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row: unknown) => {
    if (row === null || typeof row !== 'object') return [];
    const record = row as Record<string, unknown>;
    if (typeof record.docId !== 'string') return [];
    return [
      {
        docId: record.docId,
        title: typeof record.title === 'string' ? record.title : '',
        body: typeof record.body === 'string' ? record.body : '',
        score: typeof record.score === 'number' ? record.score : 0,
        ...(typeof record.chunkId === 'string'
          ? { chunkId: record.chunkId }
          : {}),
      },
    ];
  });
}

/** 개념 · 지금 절차에 붙은 안내 문서. 역할(`acl.roles`)은 검색에만 쓰므로 넣기에는 거르지 않는다. */
function injectedGuides(
  rt: SopTurnRuntime,
  item: SopCase,
): { title: string; body: string }[] {
  const ids = [
    ...(rt.book.concepts.find((concept) => concept.id === item.concept)
      ?.guides ?? []),
    ...(rt.procedure(item.procedureId)?.guides.inject ?? []),
  ];
  const guides = [...new Set(ids)]
    .map((id) => rt.book.guides.find((guide) => guide.id === id))
    .filter((guide): guide is NonNullable<typeof guide> => guide !== undefined);
  if (guides.length > 0) {
    rt.trace.emit('knowledge', item.id, {
      mode: 'inject',
      docIds: guides.map((guide) => guide.id),
    });
  }
  return guides.map((guide) => ({ title: guide.title, body: guide.body }));
}

/** 고객에게 말할 시각. 저장한 UTC 값을 그대로 넘기면 응답에 몇 시간 어긋난 시각이 적힌다. */
function localTime(iso: string): string {
  return LOCAL_TIME.format(new Date(iso));
}

/** `2026-12-10 09:00 GMT+09:00` 모양 */
const LOCAL_TIME = new Intl.DateTimeFormat('sv-SE', {
  timeZone: PRODUCT_DEFAULT_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'longOffset',
});

/**
 * 요청 건 하나의 재료. 그 요청 건의 값과 이 턴에 받은 도구 결과만 넣는다. 내부용 값 · 시스템 식별자 ·
 * 실행기 `owner` · `calls` 는 넣지 않는다. 값 이름이 있으면 이름을, 목록에서 고른 내부용 값은 그 자리에 고른 행을
 * 넣는다({@link namedCaseValue}).
 */
function caseMaterials(
  rt: SopTurnRuntime,
  item: SopCase,
  context: SopReplyContext,
  searched: Map<string, SearchedGuide[]>,
): Record<string, unknown> {
  const turn = rt.caseTurn(item.id);
  const procedure = rt.procedure(item.procedureId);
  const values: Record<string, { value: unknown; aiGenerated?: true }> = {};
  for (const [name, value] of Object.entries(item.values)) {
    const shown = namedCaseValue(rt, item, name);
    if (shown === undefined) continue;
    values[name] = {
      value: shown,
      ...aiGeneratedMark(value.source),
    };
  }
  const unconfirmed = unconfirmedMaterial(rt, item);
  const touched = context.touched.has(item.id);
  const question =
    item.status === 'asking' && item.asking
      ? item.asking.needs.length === 0
        ? { what: true }
        : {
            needs: item.asking.needs.map((asked) =>
              questionMaterial(rt, item, asked),
            ),
          }
      : undefined;
  const choices =
    item.status === 'awaiting_choice' && item.pendingChoice
      ? item.pendingChoice.options.map((id) => rt.procedure(id)?.label ?? id)
      : undefined;
  const guides = touched
    ? [
        ...injectedGuides(rt, item),
        ...(searched.get(item.id) ?? []).map((guide) => ({
          title: guide.title,
          body: guide.body,
        })),
      ]
    : [];
  return {
    concept: rt.conceptLabel(item.concept),
    status: item.status,
    ...(procedure ? { procedure: procedure.label } : {}),
    values,
    ...(touched
      ? { toolResults: (rt.toolResults.get(item.id) ?? []).map(toolMaterial) }
      : {}),
    ...(guides.length > 0 ? { guides } : {}),
    ...(question ? { question } : {}),
    ...(choices ? { choices } : {}),
    ...(item.status === 'awaiting_confirm' ? { awaitingConfirm: true } : {}),
    ...(item.status === 'awaiting_approval' && item.approval
      ? {
          awaitingApproval: {
            requestedAt: localTime(item.approval.requestedAt),
          },
        }
      : {}),
    ...(turn.declined.length > 0
      ? {
          declined: turn.declined.map((entry) => ({
            procedure: entry.label,
            reason: entry.reason,
            values: Object.fromEntries(
              Object.entries(entry.values).map(([name, value]) => [
                name,
                namedValue(rt, item, name, value),
              ]),
            ),
          })),
        }
      : {}),
    ...(unconfirmed.length > 0 ? { unconfirmed } : {}),
    ...(item.status === 'cancelled' && touched ? { cancelled: true } : {}),
    ...(item.status === 'handed_off' || context.handoff?.caseId === item.id
      ? { handedOff: true }
      : {}),
  };
}

/**
 * 「확인하지 못한 값」. 실행기가 이 턴에 거절한 값 가운데 고객의 말에서 읽은 값만 싣는다. 고객이 말하지 않은 기본값과 작성
 * 글을 실으면 고객이 모르는 값을 두고 찾을 수 없다고 답하게 된다. 내부용 값은 도구 응답에서 읽었거나 기본값이라 여기 들지
 * 않지만 다른 재료처럼 표시로도 거른다.
 */
function unconfirmedMaterial(
  rt: SopTurnRuntime,
  item: SopCase,
): { name: string; value: unknown; aiGenerated?: true }[] {
  return rt.caseTurn(item.id).unconfirmed.flatMap((rejected) =>
    rejected.internal || !isCustomerStated(rejected)
      ? []
      : [
          {
            name: rejected.name,
            value: namedValue(rt, item, rejected.name, rejected.value),
            ...aiGeneratedMark(rejected.source),
          },
        ],
  );
}

/** LLM 이 쓴 값이라는 표시. 응답 작성 지시문은 이 값을 고객의 말로 쓰지 않는다. 고객의 말을 분류한 값에는 붙이지 않는다. */
function aiGeneratedMark(source: SopValueSource): { aiGenerated?: true } {
  return source === 'llm-composed' ? { aiGenerated: true } : {};
}

function toolMaterial(result: {
  contractId: string;
  ok: boolean;
  outputs: Record<string, unknown>;
  errorClass?: string;
}): Record<string, unknown> {
  return {
    tool: result.contractId,
    ok: result.ok,
    ...(result.ok
      ? { outputs: result.outputs }
      : { errorClass: result.errorClass }),
  };
}
