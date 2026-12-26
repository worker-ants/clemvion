/**
 * 한 턴의 실행 맥락. LLM · 도구 호출을 세고 추적을 남기며, 이동 관문과 처리 넘김 신호를 둔다.
 * 근거: NERV `CLE-SOP-TURN-RESIL` 「한도」 「세는 법」 「실행 키」, `CLE-SOP-TURN-CASE` 「이동과 재진입」,
 * `CLE-SOP-TURN-HITL` 「실행 (6단계)」, `CLE-SOP-EVAL-TRACE` 「도구 호출」 「LLM 호출」.
 */
import {
  bindingOperationName,
  type CompiledProcedure,
  type CompiledProcedureBook,
  needNamesReadingInternalField,
  type ProcedureBookTool,
} from '../book';
import type {
  SopTraceApprovalData,
  SopTraceLlmData,
} from '../trace/sop-trace-event.types';
import type { SopRouteResult } from './sop-select';
import type { SopConditionInput } from './sop-condition';
import type {
  SopBookVersion,
  SopClassifyRequest,
  SopClassifyResult,
  SopComposeRequest,
  SopComposeResult,
  SopExtractRequest,
  SopExtractResult,
  SopJudgeRequest,
  SopJudgeResult,
  SopLlmCallMeta,
  SopLlmFocus,
  SopLlmResponse,
  SopLlmScope,
  SopRunnerPorts,
  SopToolResult,
} from './sop-runner.ports';
import { SopLlmProviderError } from './sop-runner.ports';
import type { SopTraceRecorder } from './sop-trace';
import type {
  SopApprovalDecision,
  SopApprovalRequested,
  SopApprovalSettled,
  SopCallArg,
  SopCase,
  SopCaseStatus,
  SopCaseValue,
  SopHandoffReason,
  SopHistoryEntry,
  SopLlmSafe,
  SopLock,
  SopLockKey,
  SopRunnerLimits,
  SopRunnerState,
  SopTransitionKind,
  SopTurnContext,
} from './sop-runner.types';
import { tracedArgs } from './sop-values';

/** 처리 넘김. 던지면 그 턴의 진행을 멈춘다(`CLE-SOP-TURN-HITL` 「넘김 결과」). */
export class SopHandoffSignal extends Error {
  constructor(
    readonly reason: SopHandoffReason,
    readonly caseId: string | null,
    readonly detail: Record<string, unknown>,
  ) {
    super(`SOP 처리 넘김: ${reason}`);
    this.name = 'SopHandoffSignal';
  }
}

/** 세션 LLM 호출 한도. 처리 넘김이 아니라 `max_turns` 턴 결과로 끝난다. */
export class SopSessionLimitSignal extends Error {
  constructor(
    readonly value: number,
    readonly limit: number,
  ) {
    super('SOP 세션 LLM 호출 한도');
    this.name = 'SopSessionLimitSignal';
  }
}

/** 턴 맥락의 취소 신호가 중단됐다. 새 LLM · 도구 호출을 시작하지 않고 턴을 멈춘다. */
export class SopTurnAbortedError extends Error {
  constructor() {
    super('SOP 턴이 취소 신호로 멈췄습니다');
    this.name = 'SopTurnAbortedError';
  }
}

/** 쓸 수 있는 승인 버전이 없다. 턴을 돌리지 않고 노드가 `error` 로 끝낸다. */
export class SopNoApprovedVersionError extends Error {
  constructor() {
    super('쓸 수 있는 승인 버전이 없습니다');
    this.name = 'SopNoApprovedVersionError';
  }
}

/** 이 턴에 요청 건이 도구에서 받은 결과. 응답 작성 재료로만 쓴다. */
export interface SopTurnToolResult {
  contractId: string;
  ok: boolean;
  /** 출력 매핑으로 넣은 값. 내부용 필드는 뺐다. */
  outputs: Record<string, unknown>;
  errorClass?: string;
}

/**
 * 실행기 결과에 이 호출의 순번(`callSeq`)을 붙인 값. 순번은 턴 안에서 1부터 센다. 요청 건의 실행 기록은 이 순번만
 * 남기고, 노드 출력이 `sopToolCallId` 로 `tool_call` 추적 이벤트와 같은 `callId` 를 만든다(CLE-NODE-SOP-OUTPUT
 * 「출력 케이스」의 `actions[].callId`). 상태에는 실행 식별자를 싣지 않으므로 `callId` 를 그대로 두지 않는다.
 */
export type SopRuntimeToolResult = SopToolResult & { callSeq: number };

/** 실행기 호출 하나의 ID. `tool_call` 추적 이벤트의 `callId` 이고 노드 출력의 `actions[].callId` 다. */
export function sopToolCallId(
  nodeExecutionId: string,
  turn: number,
  callSeq: number,
): string {
  return `${nodeExecutionId}:${turn}:${callSeq}`;
}

export interface SopToolCallOptions {
  caseId: string | null;
  contractId: string;
  args: Record<string, SopCallArg>;
  attempt?: number;
  actionKey?: { caseId: string; pendingActionId: string };
  targetKey?: string[];
  /** 안내 문서 검색은 `tool_call` 이벤트와 도구 호출 지표에 넣지 않는다. */
  search?: boolean;
}

/** 실행기가 거절해 버린 값 하나. 출처와 근거 구간은 고객의 말에서 읽은 값인지 가를 때 쓴다(`isCustomerStated`). */
export type SopRejectedValue = { name: string } & SopCaseValue;

/** 요청 건 하나의 이 턴 기록. 체크포인트에 넣지 않는다. */
export interface SopCaseTurnState {
  /** 이 턴에 물은 필요 값. 한 턴에 같은 질문을 두 번 하지 않는다. */
  asked: Set<string>;
  /** 의미 검증에서 떨어졌거나 실행기가 거절해 이 턴에 다시 추출 · 분류하지 않는 필요 값 */
  noRelearn: Set<string>;
  /** 작성 글을 실행기가 거절해 이 턴에 다시 쓰지 않는 필요 값 */
  noRecompose: Set<string>;
  /** 의미 검증 결과. 같은 값과 질문은 다시 판정하지 않는다. */
  judged: Map<string, SopJudgeResult>;
  /** 버전 이행의 `reselect` 로 절차를 비웠다. 다음 진입은 재진입 경로를 쓰되 재진입 수에 넣지 않는다. */
  reselect: boolean;
  /**
   * 실행기가 거절해 버린 값 전부. 값 획득은 같은 기본값을 이 턴에 다시 채우지 않으려고 읽는다. 응답 재료의 「확인하지 못한
   * 값」에는 이 가운데 고객의 말에서 읽은 값만 싣는다(`sop-reply.ts`).
   */
  unconfirmed: SopRejectedValue[];
  /** 응답 재료의 거절. `values` 에는 내부용 값을 넣지 않는다. */
  declined: {
    procedureId: string;
    label: string;
    reason: string;
    values: Record<string, unknown>;
  }[];
  /** 묻기 전에 조건을 풀었다. 같은 턴에 한 번만 푼다. */
  resolved: boolean;
  /** 무엇을 원하는지 되물었다 */
  askedWhat: boolean;
  /** 이 턴 고객 메시지를 받아 처리했다. 턴 끝의 받지 못한 발화 판정(`recordUnmatched`)이 쓴다. */
  heardMessage: boolean;
  /**
   * 이 턴에 이 요청 건을 진행한 고객 메시지. 대화 기록에는 턴이 끝나야 들어가서 의미 검증과 작성 단계가 여기서 읽는다.
   * 메시지 없이 진행했으면 null 이다.
   */
  utterance: string | null;
}

/**
 * 이 턴 메시지의 개념 라우팅 결과. 턴 끝의 받지 못한 발화 판정(`recordUnmatched`)이 쓴다.
 * 필드의 뜻은 `SopRouteResult` 의 같은 이름 필드와 같다. `routed` 는 판정에서 찾기 쉽게 집합으로 둔다.
 */
export type SopMessageRoute = Pick<SopRouteResult, 'conceptNone'> & {
  routed: ReadonlySet<string>;
};

/** 이 턴에 반영하는 담당자의 결정이나 만료 */
export interface SopAppliedApproval {
  approvalRequestId: string;
  item: SopCase;
  /** 고객이 확정한 보류 action. 실행 기록에서 처리 결과를 찾는다. */
  actionId: string;
  decision: SopApprovalDecision;
  customerMessage?: string;
  /** 이 턴에 도구를 부르지 않았을 때의 처리 결과. 거절과 만료는 null 이다. */
  resultWithoutCall: SopApprovalSettled['result'];
}

/** 이 턴에 다룬 고객 요청 승인. 체크포인트에 넣지 않는다. */
export interface SopApprovalTurnState {
  requested: SopApprovalRequested[];
  /** 결정 턴 하나는 결정 하나를 반영한다. */
  applied: SopAppliedApproval | null;
  /** 승인했지만 실행을 시작한다고 저장하지 못해 그대로 둔 요청 건 */
  notStartedCaseId: string | null;
  /** 요청마다 이 턴의 마지막 상태. 턴 끝에 `approval` 추적 이벤트로 남긴다. */
  touched: Map<
    string,
    { caseId: string } & Omit<SopTraceApprovalData, 'approvalRequestId'>
  >;
}

/**
 * `llm` 이벤트의 data. 어댑터 메타에서 CLE-SOP-EVAL-TRACE 「LLM 호출」이 정한 필드만 골라 싣는다.
 * 어댑터가 메타에 다른 키를 더해도 추적에는 들어가지 않는다.
 */
function llmTraceData(
  op: string,
  role: SopTraceLlmData['role'],
  meta: SopLlmCallMeta,
  callIndex: number,
): SopTraceLlmData {
  return {
    op,
    role,
    promptVersion: meta.promptVersion,
    promptHash: meta.promptHash,
    provider: meta.provider,
    model: meta.model,
    params: meta.params,
    usage: meta.usage,
    durationMs: meta.durationMs,
    finish: meta.finish,
    schemaViolation: meta.schemaViolation,
    reasoningChars: meta.reasoningChars,
    callIndex: meta.callIndex ?? callIndex,
    replayed: meta.replayed,
  };
}

const LLM_ROLE: Record<string, 'judgment' | 'compose'> = {
  classify: 'judgment',
  extract: 'judgment',
  judge: 'judgment',
  compose: 'compose',
};

export class SopTurnRuntime {
  readonly book: CompiledProcedureBook;
  readonly procedures: Map<string, CompiledProcedure>;
  /** 이 턴 LLM 호출에 넣는 대화 기록(턴 전 기록의 최근 N 개) */
  readonly history: SopHistoryEntry[];
  /** 이 턴 요청 건마다 받은 도구 결과 */
  readonly toolResults = new Map<string, SopTurnToolResult[]>();
  /** 지금 진행 중인 요청 건. 한도 넘김의 요청 건이 된다. */
  currentCaseId: string | null = null;
  /** 메시지 턴의 개념 라우팅 결과. 메시지 턴이 아니거나 대화 끝(`END`)을 골랐으면 null */
  messageRoute: SopMessageRoute | null = null;
  readonly approvals: SopApprovalTurnState = {
    requested: [],
    applied: null,
    notStartedCaseId: null,
    touched: new Map(),
  };
  private readonly caseTurns = new Map<string, SopCaseTurnState>();
  /** 도구 실행기 포트가 이 턴의 principal 에 붙인 역할. 절차에 들어갈 때 본다. */
  readonly principalRoles: readonly string[];
  private internalFieldNeeds: ReadonlySet<string> | null = null;
  private transitions = 0;
  private llmCalls = 0;
  private callSeq = 0;

  constructor(
    readonly state: SopRunnerState,
    readonly version: SopBookVersion,
    readonly ctx: SopTurnContext,
    readonly ports: SopRunnerPorts,
    readonly limits: SopRunnerLimits,
    readonly trace: SopTraceRecorder,
    readonly turnIndex: number,
  ) {
    this.book = version.book;
    this.principalRoles = ports.tools.principalRoles(ctx.principal);
    this.procedures = new Map();
    for (const procedure of version.book.procedures) {
      if (!this.procedures.has(procedure.id)) {
        this.procedures.set(procedure.id, procedure);
      }
    }
    this.history = state.history.slice(-limits.historyMessages);
  }

  /** 최대 턴에 세는 턴 수. 담당자의 결정을 반영한 턴은 뺀다. */
  get customerTurns(): number {
    return this.turnIndex - (this.state.counters.approvalTurns ?? 0);
  }

  procedure(id: string | null): CompiledProcedure | undefined {
    return id === null ? undefined : this.procedures.get(id);
  }

  tool(id: string): ProcedureBookTool | undefined {
    return this.book.tools.find((item) => item.id === id);
  }

  /** 이름이 `name` 인 값이 내부용 필드를 읽는가. 이런 값은 기본값에도 내부용 표시를 붙인다. */
  readsInternalField(name: string): boolean {
    this.internalFieldNeeds ??= needNamesReadingInternalField(this.book);
    return this.internalFieldNeeds.has(name);
  }

  findCase(id: string): SopCase | undefined {
    return this.state.cases.find((item) => item.id === id);
  }

  caseTurn(caseId: string): SopCaseTurnState {
    let found = this.caseTurns.get(caseId);
    if (!found) {
      found = {
        asked: new Set(),
        noRelearn: new Set(),
        noRecompose: new Set(),
        judged: new Map(),
        reselect: false,
        unconfirmed: [],
        declined: [],
        resolved: false,
        askedWhat: false,
        heardMessage: false,
        utterance: null,
      };
      this.caseTurns.set(caseId, found);
    }
    return found;
  }

  conceptLabel(conceptId: string): string {
    return (
      this.book.concepts.find((concept) => concept.id === conceptId)?.label ??
      conceptId
    );
  }

  /** 요청 건 안의 LLM 호출에 넘기는 초점 */
  focus(item: SopCase, withProcedure = true): SopLlmFocus {
    const procedure = withProcedure
      ? this.procedure(item.procedureId)
      : undefined;
    return {
      conceptLabel: this.conceptLabel(item.concept),
      ...(procedure ? { procedureLabel: procedure.label } : {}),
    };
  }

  conditionInput(
    item: SopCase,
    output?: Record<string, unknown> | null,
  ): SopConditionInput {
    return {
      values: item.values,
      principal: this.ctx.principal,
      now: this.ports.clock.now(),
      ...(output !== undefined ? { output } : {}),
    };
  }

  /** 요청 건 ID 를 만든다. 순번을 상태에 두어 재처리해도 같은 ID 가 나온다. */
  nextCaseId(): string {
    this.state.counters.caseSeq += 1;
    return `c${this.state.counters.caseSeq}`;
  }

  /* ─────────── LLM ─────────── */

  classify(
    request: SopClassifyRequest,
    caseId: string | null,
  ): Promise<SopClassifyResult> {
    return this.callLlm('classify', caseId, (scope) =>
      this.ports.llm.classify(request, scope),
    );
  }

  extract(
    request: SopExtractRequest,
    caseId: string | null,
  ): Promise<SopExtractResult> {
    return this.callLlm('extract', caseId, (scope) =>
      this.ports.llm.extract(request, scope),
    );
  }

  judge<V>(
    request: SopJudgeRequest & { value: V & SopLlmSafe<V> },
    caseId: string | null,
  ): Promise<SopJudgeResult> {
    return this.callLlm('judge', caseId, (scope) =>
      this.ports.llm.judge(request, scope),
    );
  }

  compose<M extends Record<string, unknown>>(
    request: SopComposeRequest & { materials: M & SopLlmSafe<M> },
    caseId: string | null,
  ): Promise<SopComposeResult> {
    return this.callLlm('compose', caseId, (scope) =>
      this.ports.llm.compose(request, scope),
    );
  }

  /** 다음 LLM 호출이 턴당 · 세션 한도에 걸리는가. 추적을 남기지 않는다. */
  get llmLimitReached(): boolean {
    return this.turnLlmLimitReached() || this.sessionLlmLimitReached();
  }

  private turnLlmLimitReached(): boolean {
    return this.llmCalls >= this.limits.maxLlmCallsPerTurn;
  }

  private sessionLlmLimitReached(): boolean {
    const limit = this.limits.maxLlmCallsPerSession;
    return limit !== null && this.state.counters.sessionLlmCalls >= limit;
  }

  /**
   * LLM 포트 호출 하나. 호출 전에 취소 신호 · 턴당 한도 · 세션 한도를 본다(행동하기 전에 센다).
   * 제공자 에러는 추적에 남기고 그대로 던진다.
   */
  private async callLlm<T>(
    op: string,
    caseId: string | null,
    run: (scope: SopLlmScope) => Promise<SopLlmResponse<T>>,
  ): Promise<T> {
    this.assertNotAborted();
    if (this.turnLlmLimitReached()) {
      this.trace.emit('limit', caseId, {
        counter: 'llm_calls_per_turn',
        value: this.llmCalls,
        limit: this.limits.maxLlmCallsPerTurn,
      });
      throw new SopHandoffSignal('limit', caseId ?? this.currentCaseId, {
        limit: 'maxLlmCallsPerTurn',
        value: this.llmCalls,
      });
    }
    const sessionLimit = this.limits.maxLlmCallsPerSession;
    if (sessionLimit !== null && this.sessionLlmLimitReached()) {
      this.trace.emit('limit', caseId, {
        counter: 'llm_calls_per_session',
        value: this.state.counters.sessionLlmCalls,
        limit: sessionLimit,
      });
      throw new SopSessionLimitSignal(
        this.state.counters.sessionLlmCalls,
        sessionLimit,
      );
    }
    const callIndex = this.llmCalls;
    this.llmCalls += 1;
    this.state.counters.sessionLlmCalls += 1;
    const role = LLM_ROLE[op];
    try {
      const response = await run(this.llmScope());
      this.trace.recordLlm(response.meta.durationMs);
      this.trace.emit(
        'llm',
        caseId,
        llmTraceData(op, role, response.meta, callIndex),
      );
      return response.result;
    } catch (err) {
      if (err instanceof SopLlmProviderError) {
        if (err.meta) {
          this.trace.recordLlm(err.meta.durationMs);
          this.trace.emit(
            'llm',
            caseId,
            llmTraceData(op, role, err.meta, callIndex),
          );
        }
        this.trace.emit('error', caseId, {
          scope: 'llm',
          kind: err.kind,
          message: err.message,
          retryable: false,
        });
      }
      throw err;
    }
  }

  private llmScope(): SopLlmScope {
    return {
      workspaceId: this.ctx.workspaceId,
      workflowId: this.ctx.workflowId,
      executionId: this.ctx.executionId,
      nodeId: this.ctx.nodeId,
      nodeExecutionId: this.ctx.nodeExecutionId,
      turnIndex: this.turnIndex,
      ...(this.ctx.signal ? { signal: this.ctx.signal } : {}),
    };
  }

  /* ─────────── 도구 ─────────── */

  /**
   * 실행기 호출 하나. 도구 호출 시한으로 신호를 만들고 턴 맥락의 취소 신호가 있으면 묶는다.
   * 쓰기 action 에만 실행 키 · 대상 키를 넣는다.
   */
  async callTool(options: SopToolCallOptions): Promise<SopRuntimeToolResult> {
    this.assertNotAborted();
    const timeout = AbortSignal.timeout(this.limits.toolTimeoutSec * 1000);
    const signal = this.ctx.signal
      ? AbortSignal.any([this.ctx.signal, timeout])
      : timeout;
    this.callSeq += 1;
    const callSeq = this.callSeq;
    const callId = sopToolCallId(
      this.ctx.nodeExecutionId,
      this.turnIndex,
      callSeq,
    );
    const result = await this.ports.tools.call({
      workspaceId: this.ctx.workspaceId,
      bookVersionId: this.version.versionId,
      contractId: options.contractId,
      args: options.args,
      principal: this.ctx.principal
        ? {
            userId: this.ctx.principal.userId,
            source: this.ctx.principal.source,
          }
        : null,
      connections: this.ctx.connections,
      workflows: this.ctx.workflows,
      knowledgeBase: this.ctx.knowledgeBase,
      dryRun: this.ctx.dryRun,
      signal,
      ...(options.actionKey
        ? {
            actionKey: {
              executionId: this.ctx.executionId,
              nodeId: this.ctx.nodeId,
              caseId: options.actionKey.caseId,
              pendingActionId: options.actionKey.pendingActionId,
            },
          }
        : {}),
      ...(options.targetKey ? { targetKey: options.targetKey } : {}),
      nodeExecutionId: this.ctx.nodeExecutionId,
      executionId: this.ctx.executionId,
      recursionDepth: this.ctx.recursionDepth,
      workflowId: this.ctx.workflowId,
      nodeId: this.ctx.nodeId,
    });
    if (options.search) return { ...result, callSeq };
    this.trace.recordTool(result.durationMs);
    const main = result.calls.find((call) => call.purpose === 'main');
    const binding = this.toolBinding(options.contractId);
    this.trace.emit('tool_call', options.caseId, {
      callId,
      contractId: options.contractId,
      service: main?.service ?? binding?.service,
      operation: main?.operation ?? binding?.operation,
      effect: result.effect,
      args: tracedArgs(options.args),
      ok: result.ok,
      errorClass: result.ok ? undefined : result.errorClass,
      code: result.ok ? undefined : result.code,
      sourceCode: result.ok ? undefined : result.sourceCode,
      attempt: options.attempt ?? 1,
      durationMs: result.durationMs,
      dryRun: result.dryRun,
      replayed: result.ok ? result.replayed : false,
      owner: result.owner,
      calls: result.calls,
      droppedRows: result.ok ? result.droppedRows : undefined,
      outputFields: result.ok ? Object.keys(result.output) : undefined,
    });
    return { ...result, callSeq };
  }

  /**
   * 도구 계약이 부르는 외부 API 이름. `서비스 연산` 이고 HTTP 바인딩은 연산 자리에 `메서드 경로` 를 쓴다
   * (예: `cafe24 returnrequests_create`). 계약 · 바인딩이 없으면 null 이다.
   */
  toolApi(contractId: string): string | null {
    const binding = this.toolBinding(contractId);
    return binding ? `${binding.service} ${binding.operation}` : null;
  }

  /** 계약 바인딩의 서비스와 연산. `tool_call` 이벤트와 실행 기록이 같은 이름을 쓴다. */
  private toolBinding(
    contractId: string,
  ): { service: string; operation: string } | null {
    const binding = this.book.tools.find(
      (item) => item.id === contractId,
    )?.binding;
    if (!binding) return null;
    return {
      service: binding.service,
      operation: bindingOperationName(binding),
    };
  }

  recordToolResult(caseId: string, item: SopTurnToolResult): void {
    const list = this.toolResults.get(caseId) ?? [];
    list.push(item);
    this.toolResults.set(caseId, list);
  }

  /* ─────────── 이동 관문 ─────────── */

  /**
   * 모든 진입이 지나는 관문. 진입(`entry`)이 아닌 이동은 턴당 이동 수로 세고, 센 재진입은 요청 건의 재진입 수로
   * 센다. 한도에 닿으면 이동하기 전에 `limit` 로 넘긴다. 절차를 바꾸면 되묻기 · 재시도 수를 지운다.
   */
  enter(
    item: SopCase,
    to: string,
    kind: SopTransitionKind,
    options: { countReentry?: boolean } = {},
  ): void {
    const from = item.procedureId;
    const counted = this.gate(item, from, to, kind, options.countReentry);
    if (from !== to) {
      item.counters.reasks = {};
      item.counters.retries = 0;
    }
    item.procedureId = to;
    item.completedProcedureId = null;
    item.pendingAction = null;
    item.pendingChoice = null;
    item.asking = null;
    item.path.push({ procedureId: to, kind, turn: this.turnIndex });
    this.trace.emit('transition', item.id, { kind, from, to, counted });
  }

  /** 같은 절차를 다시 부르는 재실행 이동. 관문을 지나 턴당 이동 수로 센다. */
  retry(item: SopCase): void {
    const at = item.procedureId!;
    this.gate(item, at, at, 'retry', false);
    item.counters.retries += 1;
    this.trace.emit('transition', item.id, {
      kind: 'retry',
      from: at,
      to: at,
      counted: false,
    });
  }

  private gate(
    item: SopCase,
    _from: string | null,
    _to: string,
    kind: SopTransitionKind,
    countReentry: boolean | undefined,
  ): boolean {
    if (kind !== 'entry') {
      if (this.transitions >= this.limits.maxTransitionsPerTurn) {
        this.trace.emit('limit', item.id, {
          counter: 'transitions_per_turn',
          value: this.transitions,
          limit: this.limits.maxTransitionsPerTurn,
        });
        throw new SopHandoffSignal('limit', item.id, {
          limit: 'maxTransitionsPerTurn',
          value: this.transitions,
        });
      }
      this.transitions += 1;
    }
    const counted = kind === 'reentry' && countReentry !== false;
    if (counted) {
      if (item.counters.reentries >= this.limits.maxReentries) {
        this.trace.emit('limit', item.id, {
          counter: 'reentries',
          value: item.counters.reentries,
          limit: this.limits.maxReentries,
        });
        throw new SopHandoffSignal('limit', item.id, {
          limit: 'maxReentries',
          value: item.counters.reentries,
        });
      }
      item.counters.reentries += 1;
    }
    return counted;
  }

  /* ─────────── 상태 · 잠금 ─────────── */

  setStatus(item: SopCase, status: SopCaseStatus): void {
    if (item.status === status) return;
    const prev = item.status;
    item.status = status;
    this.trace.emit('case', item.id, { status, prev, concept: item.concept });
  }

  lockHolder(key: SopLockKey): string | null {
    return (
      this.state.locks.find(
        (lock) => lock.classId === key.classId && lock.value === key.value,
      )?.caseId ?? null
    );
  }

  acquireLock(item: SopCase, key: SopLockKey): void {
    if (this.lockHolder(key) === item.id) return;
    this.state.locks.push({ ...key, caseId: item.id });
    this.trace.emit('lock', item.id, { op: 'acquire', key });
  }

  releaseLocks(caseId: string): void {
    const kept: SopLock[] = [];
    for (const lock of this.state.locks) {
      if (lock.caseId === caseId) {
        this.trace.emit('lock', caseId, {
          op: 'release',
          key: { classId: lock.classId, value: lock.value },
        });
      } else {
        kept.push(lock);
      }
    }
    this.state.locks = kept;
  }

  assertNotAborted(): void {
    if (this.ctx.signal?.aborted) throw new SopTurnAbortedError();
  }
}
