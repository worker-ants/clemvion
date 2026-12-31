import type { ConversationItem } from "@/lib/stores/execution-store";
import type { SopTraceEvent } from "@/lib/sop-trace/sop-trace-events";
import { turnsOfItems } from "@/lib/conversation/node-turns";
import { extractLlmCalls, type LlmCallTrace } from "../llm-call-trace";
import { unwrapNodeOutput } from "../output-shape";

/**
 * 「절차 추적」 탭이 그리는 모양. 이벤트를 턴과 다섯 묶음으로 나누고 머리 요약과 요청 건 칩을 만든다.
 *
 * 근거: NERV `CLE-NODE-SOP-OUTPUT` 「절차 추적 탭」 「화면」, 이벤트 필드는 `CLE-SOP-EVAL-TRACE`
 * 「이벤트 종류와 필드」.
 */

export type SopTraceBundleKey =
  | "cases"
  | "procedures"
  | "values"
  | "validation"
  | "tools";

/** 펼친 턴에 보이는 묶음 순서. */
export const SOP_TRACE_BUNDLE_ORDER: readonly SopTraceBundleKey[] = [
  "cases",
  "procedures",
  "values",
  "validation",
  "tools",
];

const BUNDLE_OF_TYPE: Readonly<Record<string, SopTraceBundleKey>> = {
  case: "cases",
  concept: "cases",
  version: "cases",
  candidates: "procedures",
  choice: "procedures",
  declined: "procedures",
  transition: "procedures",
  lock: "procedures",
  acquire: "values",
  knowledge: "values",
  validation: "validation",
  automation: "validation",
  confirm: "validation",
  approval: "validation",
  tool_call: "tools",
};

/** 턴 끝에 강조해 보이는 이벤트. */
export const SOP_TRACE_HIGHLIGHT_TYPES: ReadonlySet<string> = new Set([
  "handoff",
  "limit",
  "error",
  "unmatched",
  "node_end",
]);

export interface SopTraceBundle {
  key: SopTraceBundleKey;
  /** `llm` 을 뺀 이벤트. id 순서다. */
  events: SopTraceEvent[];
  /** 이 묶음의 판단에 쓴 `llm` 이벤트. */
  llm: SopTraceEvent[];
}

export type SopTraceTurnInput =
  | { kind: "message"; text: string }
  | { kind: "confirmation"; decision: string; caseId?: string }
  | { kind: "choice"; procedureId: string; caseId?: string }
  /** 담당자의 결정이나 승인 시한 만료로 시작한 턴. 고객 입력이 아니다. */
  | { kind: "approval"; decision: string }
  | { kind: "other" };

export interface SopTraceTurn {
  turnIndex: number;
  /** 턴 시작 시각. 턴 시작 이벤트가 없으면 첫 이벤트 시각. */
  at: string | null;
  input: SopTraceTurnInput | null;
  reply: string | null;
  /** 응답 작성에 쓴 `llm` 이벤트. */
  replyLlm: SopTraceEvent[];
  /** 비지 않은 묶음만, `SOP_TRACE_BUNDLE_ORDER` 순서. */
  bundles: SopTraceBundle[];
  highlights: SopTraceEvent[];
  /** `turn_end` 의 턴 결과. */
  endReason: string | null;
  totalMs: number | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readTurnInput(data: Record<string, unknown>): SopTraceTurnInput | null {
  const input = asRecord(data.input);
  if (!input) return null;
  switch (input.kind) {
    case "message":
      return { kind: "message", text: str(input.text) ?? "" };
    case "confirmation":
      return {
        kind: "confirmation",
        decision: str(input.decision) ?? "",
        ...(str(input.caseId) ? { caseId: str(input.caseId)! } : {}),
      };
    case "choice":
      return {
        kind: "choice",
        procedureId: str(input.procedureId) ?? "",
        ...(str(input.caseId) ? { caseId: str(input.caseId)! } : {}),
      };
    case "approval":
      return { kind: "approval", decision: str(input.decision) ?? "" };
    default:
      return { kind: "other" };
  }
}

interface TurnDraft {
  turnIndex: number;
  at: string | null;
  input: SopTraceTurnInput | null;
  reply: string | null;
  replyLlm: SopTraceEvent[];
  bundles: Map<SopTraceBundleKey, SopTraceBundle>;
  highlights: SopTraceEvent[];
  endReason: string | null;
  totalMs: number | null;
  /** 아직 붙일 곳을 못 찾은 `llm` 이벤트. */
  pendingLlm: SopTraceEvent[];
  lastBundle: SopTraceBundleKey | null;
}

function bundleOf(draft: TurnDraft, key: SopTraceBundleKey): SopTraceBundle {
  let bundle = draft.bundles.get(key);
  if (!bundle) {
    bundle = { key, events: [], llm: [] };
    draft.bundles.set(key, bundle);
  }
  return bundle;
}

/**
 * 이벤트를 턴으로 묶는다.
 *
 * - `llm` 이벤트는 그 결과를 받아 다음에 나온 판단 이벤트의 묶음에 넣는다(호출이 끝난 뒤 결과 이벤트가 쌓인다).
 *   다음 이벤트가 `reply` 면 응답 작성 호출이다. 턴 끝까지 붙일 곳이 없으면 마지막 묶음에, 묶음이 없으면 응답에 붙인다.
 * - `caseId` 를 주면 그 요청 건의 이벤트(`llm` 포함)만 남기고 남은 것이 없는 턴은 뺀다. 고객 입력과 응답은
 *   맥락이라 남긴다. 요청 건이 정해지기 전의 개념 분류처럼 `caseId` 가 null 인 이벤트는 빠진다.
 */
export function groupSopTraceTurns(
  events: readonly SopTraceEvent[],
  options: { caseId?: string | null } = {},
): SopTraceTurn[] {
  const drafts = new Map<number, TurnDraft>();
  const sorted = [...events].sort((a, b) => a.id - b.id);
  for (const event of sorted) {
    let draft = drafts.get(event.turnIndex);
    if (!draft) {
      draft = {
        turnIndex: event.turnIndex,
        at: event.at || null,
        input: null,
        reply: null,
        replyLlm: [],
        bundles: new Map(),
        highlights: [],
        endReason: null,
        totalMs: null,
        pendingLlm: [],
        lastBundle: null,
      };
      drafts.set(event.turnIndex, draft);
    }
    const bundleKey = BUNDLE_OF_TYPE[event.type];
    if (event.type === "llm") {
      draft.pendingLlm.push(event);
    } else if (bundleKey) {
      const bundle = bundleOf(draft, bundleKey);
      bundle.events.push(event);
      bundle.llm.push(...draft.pendingLlm);
      draft.pendingLlm = [];
      draft.lastBundle = bundleKey;
    } else if (event.type === "reply") {
      draft.reply = str(event.data.text) ?? draft.reply;
      draft.replyLlm.push(...draft.pendingLlm);
      draft.pendingLlm = [];
    } else if (event.type === "turn_start") {
      draft.at = event.at || draft.at;
      draft.input = readTurnInput(event.data);
    } else if (event.type === "turn_end") {
      draft.endReason = str(event.data.reason);
      draft.totalMs = num(asRecord(event.data.timings)?.totalMs);
    } else if (SOP_TRACE_HIGHLIGHT_TYPES.has(event.type)) {
      draft.highlights.push(event);
    }
    // 모르는 종류는 그리지 않는다(서버가 새 종류를 더해도 탭이 깨지지 않는다).
  }

  const caseId = options.caseId ?? null;
  const turns: SopTraceTurn[] = [];
  for (const draft of [...drafts.values()].sort(
    (a, b) => a.turnIndex - b.turnIndex,
  )) {
    if (draft.pendingLlm.length > 0) {
      if (draft.lastBundle) {
        bundleOf(draft, draft.lastBundle).llm.push(...draft.pendingLlm);
      } else {
        draft.replyLlm.push(...draft.pendingLlm);
      }
      draft.pendingLlm = [];
    }
    let bundles = SOP_TRACE_BUNDLE_ORDER.flatMap((key) => {
      const b = draft.bundles.get(key);
      return b ? [b] : [];
    });
    let highlights = draft.highlights;
    let replyLlm = draft.replyLlm;
    if (caseId !== null) {
      bundles = bundles.flatMap((b) => {
        const kept = b.events.filter((e) => e.caseId === caseId);
        if (kept.length === 0) return [];
        const llm = b.llm.filter((e) => e.caseId === caseId);
        return [{ key: b.key, events: kept, llm }];
      });
      highlights = highlights.filter((e) => e.caseId === caseId);
      replyLlm = replyLlm.filter((e) => e.caseId === caseId);
      if (bundles.length === 0 && highlights.length === 0) continue;
    }
    turns.push({
      turnIndex: draft.turnIndex,
      at: draft.at,
      input: draft.input,
      reply: draft.reply,
      replyLlm,
      bundles,
      highlights,
      endReason: draft.endReason,
      totalMs: draft.totalMs,
    });
  }
  return turns;
}

/* ─────────── 노드 출력 ─────────── */

/** 요청 건의 마지막 고객 요청 승인. */
export interface SopAgentCaseApproval {
  status: string;
  /** 승인한 action 의 처리 결과. 결정을 반영하기 전이면 null. */
  result: string | null;
}

export interface SopAgentResultCase {
  caseId: string;
  concept: string | null;
  status: string | null;
  /** 승인 요청을 만든 요청 건에만 있다. */
  approval?: SopAgentCaseApproval;
}

/** 탭이 쓰는 `output.result` 필드만 읽은 모양. */
export interface SopAgentResultView {
  sessionId: string | null;
  endReason: string | null;
  definitionVersion: number | null;
  turnCount: number | null;
  cases: SopAgentResultCase[];
  handoff: { reason: string | null } | null;
  principal: { userId: string | null } | null;
}

/** `cases[].approval` 과 `approval` 이벤트의 `data` 를 읽는다. `status` 가 없으면 null. */
function readCaseApproval(raw: unknown): SopAgentCaseApproval | null {
  const approval = asRecord(raw);
  const status = str(approval?.status);
  return approval && status ? { status, result: str(approval.result) } : null;
}

/** `sop_agent` 노드 출력의 `output.result` 를 읽는다. 없으면 null. */
export function extractSopAgentResult(
  outputData: unknown,
): SopAgentResultView | null {
  const output = asRecord(unwrapNodeOutput(outputData).output);
  const result = asRecord(output?.result);
  if (!result) return null;
  const cases: SopAgentResultCase[] = [];
  if (Array.isArray(result.cases)) {
    for (const raw of result.cases) {
      const c = asRecord(raw);
      const id = str(c?.caseId);
      if (!c || !id) continue;
      const approval = readCaseApproval(c.approval);
      cases.push({
        caseId: id,
        concept: str(c.concept),
        status: str(c.status),
        ...(approval ? { approval } : {}),
      });
    }
  }
  const handoff = asRecord(result.handoff);
  const principal = asRecord(result.principal);
  return {
    sessionId: str(result.sessionId),
    endReason: str(result.endReason),
    definitionVersion: num(result.definitionVersion),
    turnCount: num(result.turnCount),
    cases,
    handoff: handoff ? { reason: str(handoff.reason) } : null,
    principal: principal ? { userId: str(principal.userId) } : null,
  };
}

/* ─────────── 머리 ─────────── */

export interface SopTraceSummary {
  /** 마지막 이벤트의 승인 버전. 이벤트가 없으면 노드 출력의 `definitionVersion`. */
  bookVersion: number | null;
  turnCount: number;
  /** 노드가 끝났으면 종료 사유(= 나간 포트). 대기 중이면 null. */
  endReason: string | null;
  handoffReason: string | null;
  /** 검증된 고객인가. 식별 값이 없으면 null. */
  verified: boolean | null;
}

export function summarizeSopTrace(
  events: readonly SopTraceEvent[],
  result: SopAgentResultView | null,
): SopTraceSummary {
  let bookVersion: number | null = null;
  let nodeEnd: SopTraceEvent | null = null;
  let lastHandoff: SopTraceEvent | null = null;
  let identityVerified: boolean | null = null;
  const turnIndexes = new Set<number>();
  for (const e of events) {
    if (e.bookVersion !== null) bookVersion = e.bookVersion;
    if (e.type === "turn_start") {
      turnIndexes.add(e.turnIndex);
      const identity = asRecord(e.data.identity);
      if (identity) identityVerified = identity.verified === true;
    } else if (e.type === "node_end") {
      nodeEnd = e;
    } else if (e.type === "handoff") {
      lastHandoff = e;
    }
  }
  const nodeEndTurns = nodeEnd ? num(nodeEnd.data.turns) : null;
  const turnCount =
    nodeEndTurns ?? Math.max(turnIndexes.size, result?.turnCount ?? 0);
  const endReason =
    result?.endReason ?? (nodeEnd ? str(nodeEnd.data.port) : null);
  const handoffReason =
    result?.handoff?.reason ??
    (nodeEnd ? str(nodeEnd.data.handoffReason) : null) ??
    (lastHandoff ? str(lastHandoff.data.reason) : null);
  const verified =
    identityVerified ?? (result?.principal ? true : null);
  return {
    bookVersion: bookVersion ?? result?.definitionVersion ?? null,
    turnCount,
    endReason,
    handoffReason,
    verified,
  };
}

/* ─────────── 요청 건 칩 ─────────── */

/**
 * 요청 건 칩 목록. 노드 출력의 `cases` 를 먼저 두고 추적 이벤트의 최신 상태 · 개념 · 승인으로 덮는다.
 * 안전망으로 지운 요청 건(`case.dropped`)은 뺀다. 이벤트에만 나온 요청 건은 처음 나온 순서로 뒤에 붙는다.
 */
export function listSopTraceCases(
  events: readonly SopTraceEvent[],
  resultCases: readonly SopAgentResultCase[],
): SopAgentResultCase[] {
  const byId = new Map<string, SopAgentResultCase>();
  for (const c of resultCases) byId.set(c.caseId, { ...c });
  const dropped = new Set<string>();
  for (const e of events) {
    if (e.caseId === null) continue;
    const current = byId.get(e.caseId) ?? {
      caseId: e.caseId,
      concept: null,
      status: null,
    };
    if (e.type === "case") {
      if (e.data.dropped !== undefined) {
        dropped.add(e.caseId);
        continue;
      }
      current.status = str(e.data.status) ?? current.status;
      current.concept = str(e.data.concept) ?? current.concept;
    } else if (e.type === "approval") {
      current.approval = readCaseApproval(e.data) ?? current.approval;
    }
    byId.set(e.caseId, current);
  }
  return [...byId.values()].filter((c) => !dropped.has(c.caseId));
}

/* ─────────── 값 출처 · LLM 호출 기록 ─────────── */

/** AI 가 만든 값으로 표시하는 출처 태그(`CLE-SOP-TURN-VALID` 「값 출처 태그」). */
export function isAiMadeSource(source: unknown): boolean {
  return source === "llm-composed" || source === "user-classified";
}

export interface SopLlmCallRecord {
  requestPayload: unknown;
  responsePayload: unknown;
  durationMs?: number;
}

/**
 * `llm` 이벤트가 가리키는 LLM 호출 기록. 노드 출력 `meta.turnDebug` 의 같은 턴 항목에서
 * `llmCalls[callIndex]` 를 찾고, 그 턴 항목이 없으면 노드 출력에 저장된 다른 모양의 기록에서 찾는다. 대화 메시지에 붙은
 * 호출 기록(실시간 대기 중)은 노드 출력에 저장된 기록이 하나도 없을 때만 본다.
 *
 * `turnIndex` 는 노드가 센 번호다. 노드 출력의 기록도 같은 번호를 쓰므로 그대로 견준다. 화면 항목의 턴 번호는 다른
 * 번호라 견주지 않고 노드의 턴 순서로 찾는다. 메모리 압축으로 앞 메시지가 지워진 대화에서는 그 순서가 밀릴 수 있다.
 */
export function findSopLlmCallRecord(
  outputData: unknown,
  conversationMessages: ConversationItem[] | undefined,
  turnIndex: number,
  callIndex: number,
): SopLlmCallRecord | null {
  const meta = unwrapNodeOutput(outputData).meta;
  const turnDebug = Array.isArray(meta?.turnDebug) ? meta.turnDebug : [];
  for (const raw of turnDebug) {
    const entry = asRecord(raw);
    if (!entry || entry.turnIndex !== turnIndex) continue;
    const calls = Array.isArray(entry.llmCalls) ? entry.llmCalls : [];
    const call = asRecord(calls[callIndex]);
    if (!call) return null;
    return {
      requestPayload: call.requestPayload,
      responsePayload: call.responsePayload,
      ...(num(call.durationMs) !== null ? { durationMs: num(call.durationMs)! } : {}),
    };
  }
  const stored = extractLlmCalls(outputData);
  const fallback =
    stored.length > 0
      ? stored.find(
          (c) => c.turnIndex === turnIndex && c.callIndexInTurn === callIndex,
        )
      : callsOfTurn(conversationMessages ?? [], turnIndex)[callIndex];
  return fallback
    ? {
        requestPayload: fallback.requestPayload,
        responsePayload: fallback.responsePayload,
        durationMs: fallback.durationMs,
      }
    : null;
}

/** 노드의 `turnIndex` 번째 턴의 답에 붙은 호출 기록. */
function callsOfTurn(
  items: ConversationItem[],
  turnIndex: number,
): LlmCallTrace[] {
  const answers = turnsOfItems(items)[turnIndex - 1]?.assistantAt ?? [];
  return extractLlmCalls(
    null,
    answers.map((at) => items[at]),
  );
}
