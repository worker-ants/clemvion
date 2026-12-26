/**
 * SOP 제품 지표 계산. 근거: NERV `CLE-SOP-EVAL` 「제품 지표」, REQ-SOPEVAL-026.
 *
 * DB 를 읽지 않는다. 리포트(`sop-metrics-report`)가 대화 단위로 읽은 추적 이벤트를 넣고, 노드 실행별 LLM 사용량을
 * 마지막에 넘긴다. 이벤트 픽스처만으로 지표를 검증할 수 있게 계산과 읽기를 나눴다.
 *
 * 기간은 턴 단위로 고른다. 턴의 시각은 `turn_start` 의 `at` 이고, runner 를 부르지 않아 `turn_start` 가 없는 턴
 * (대화 종료 명령)은 `node_end` 의 `at` 이다. 고른 턴의 이벤트는 각자의 시각과 상관없이 모두 센다. 한 턴의 확인과
 * 호출이 기간 경계 양쪽에 기록돼도 위반으로 잘못 세지 않기 위해서다.
 *
 * 저장 값은 행 크기 상한 때문에 최상위 필드가 지워졌을 수 있다. 지표가 읽는 필드가 지워진 이벤트는 남은 값으로 답을
 * 추측하지 않고 그 지표의 분자와 분모에서 함께 뺀다(NERV `CLE-SOP-EVAL-TRACE-STORE` 「지표 계산」, REQ-SOPEVAL-030).
 */
import { isPlainRecord } from '../../../common/utils/plain-record';
import { sopTraceIdToNumber } from '../trace/sop-trace-event.view';
import { isSopTraceFieldDropped } from '../trace/sop-trace-sanitize';
import {
  findSopStage1Violations,
  isSopStateChangeCall,
  SOP_STAGE1_VIOLATION_KINDS,
  type SopStage1Finding,
  type SopStage1ViolationKind,
} from './sop-violations';
import { groupSopEventsByTurn } from './sop-trace-turns';

/**
 * 제품 지표 정의의 버전. 계산 규칙이 바뀌면 올린다. 골든셋 리포트의 `SOP_GOLDEN_METRICS_VERSION` 과는 다른 번호다.
 *
 * - 2: 행 크기 상한으로 지운 필드를 값이 없는 필드로 읽지 않는다. 그 이벤트를 지표에서 빼고 뺀 수와 미판정을 싣는다.
 * - 3: 절차 준수율이 담당자의 승인(`approval` 의 `approved`)도 고객의 확정으로 본다.
 */
export const SOP_PRODUCT_METRICS_VERSION = 3;

/** 리포트에 싣는 위반 항목의 최대 수. 미판정 목록에도 따로 같은 한도를 건다. 수는 한도와 상관없이 모두 센다. */
export const SOP_METRICS_VIOLATION_ITEM_LIMIT = 200;

/**
 * 지워지면 그 지표에서 이벤트를 빼는 최상위 필드(NERV `CLE-SOP-EVAL-TRACE-STORE` 「지표 계산」 표).
 *
 * 이 표 밖에 있는 규칙은 하나다. 절차 준수율은 `effect` 말고도 위반 판정(`findSopStage1Violations`)이 미판정으로 낸
 * 상태 변경 호출을 함께 뺀다(`addProcedureCompliance`). 판정이 읽는 필드를 늘리면 그쪽도 함께 본다.
 * 범위 밖 비율은 필드가 두 이벤트에 나뉘어 있어 이벤트 종류별로 적고 `addTurn` 이 읽는다.
 */
const DROPPABLE_FIELDS = {
  procedureCompliance: ['effect'],
  outOfScope: { turn_start: ['input'], unmatched: ['kind'] },
  autoCompletion: ['port'],
  handoffByReason: ['port', 'handoffReason'],
  toolCallFailure: ['contractId', 'operation', 'ok'],
  toolCallLatency: [
    'contractId',
    'operation',
    'durationMs',
    'dryRun',
    'replayed',
  ],
  aiComposedArgs: ['args'],
} as const;

/** 소수 자리. 비율과 금액을 이 자리에서 반올림해 부동소수 꼬리를 없앤다. */
const DECIMALS = 6;

/** 리포트가 읽은 `sop_trace_event` 행 하나. */
export interface SopMetricsEventRow {
  /** BIGSERIAL. 드라이버가 문자열로 돌려준다. */
  id: string;
  executionId: string;
  nodeExecutionId: string;
  sessionId: string;
  turnIndex: number;
  caseId: string | null;
  bookId: string;
  type: string;
  at: Date;
  data: Record<string, unknown>;
}

export interface SopMetricsWindow {
  /** 포함 */
  from: Date;
  /** 제외 */
  to: Date;
  /** null 이면 모든 절차집 */
  bookId: string | null;
}

/** 노드 실행 하나의 `llm_usage_log` 합계 */
export interface SopNodeExecutionUsage {
  /** 사용량 행 수. LLM 호출 수로 싣는다 */
  calls: number;
  /** `cost_usd` 가 비어 있는 행 수 */
  nullCostRows: number;
  /** 비어 있지 않은 `cost_usd` 의 합 */
  costUsd: number;
}

/** 위반이나 미판정 한 건의 위치 */
export interface SopViolationItem {
  kind: SopStage1ViolationKind;
  executionId: string;
  nodeExecutionId: string;
  eventId: number;
}

/** 종류별 수와 목록. 위반과 미판정이 같은 모양을 쓴다. */
export interface SopViolationSummary {
  counts: Record<SopStage1ViolationKind, number>;
  /** 최대 `SOP_METRICS_VIOLATION_ITEM_LIMIT` 건 */
  items: SopViolationItem[];
  itemsTruncated: boolean;
}

/** 행 크기 상한으로 필드가 지워져 지표의 분자와 분모에서 뺀 수 */
export interface SopDroppedFieldExclusions {
  /** 호출 수. `effect` 가 지워졌거나 확인 없는 상태 변경 판정이 미판정인 호출이다 */
  procedureCompliance: number;
  /** 대화 수 */
  autoCompletion: number;
  /** 대화 수. 이 지표의 분모는 `counts.endedConversations` 에서 이 수를 뺀 값이다 */
  handoffByReason: number;
  /** 턴 수 */
  outOfScope: number;
  /** 호출 수. 도구 계약이 지워진 호출도 세므로 도구별로 나누지 않는다 */
  toolCallFailure: number;
  /** 호출 수. 도구 계약이 지워진 호출도 세므로 도구별로 나누지 않는다 */
  toolCallLatency: number;
  /** 호출 수 */
  aiComposedArgs: number;
}

export interface SopToolCallFailureRow {
  contractId: string;
  operation: string | null;
  /** 실패율의 분모. 지연만 잴 수 있는 호출뿐인 도구는 0 이다 */
  calls: number;
  failed: number;
  rate: number | null;
  /** 실패한 호출을 `errorClass` 별로 나눈 수. `errorClass` 가 없으면 `unknown` */
  byErrorClass: Record<string, number>;
}

export interface SopToolCallLatencyRow {
  contractId: string;
  operation: string | null;
  /** p95 를 낸 호출 수. dry-run 모의 응답과 `replayed` 호출은 뺀다 */
  samples: number;
  p95Ms: number | null;
}

export interface SopProductMetrics {
  metricsVersion: number;
  counts: {
    /** 기간에 든 턴이 하나라도 있는 대화 */
    conversations: number;
    endedConversations: number;
    /** 기간에 든 `turn_start` 수 */
    turns: number;
    /** 입력이 고객 메시지로 남은 턴. `input` 이 지워진 턴은 세지 않는다 */
    messageTurns: number;
    toolCalls: number;
    /** `effect` 가 지워진 호출은 세지 않는다 */
    stateChangeCalls: number;
  };
  metrics: {
    procedureCompliance: {
      unconfirmedStateChanges: number;
      stateChangeCalls: number;
      rate: number | null;
    };
    autoCompletion: { completed: number; ended: number; rate: number | null };
    handoffByReason: {
      reason: string | null;
      conversations: number;
      rate: number | null;
    }[];
    outOfScope: {
      unmatchedConceptTurns: number;
      messageTurns: number;
      rate: number | null;
    };
    toolCallFailure: SopToolCallFailureRow[];
    toolCallLatency: SopToolCallLatencyRow[];
    aiComposedArgs: { composed: number; total: number; rate: number | null };
    costPerConversation: {
      conversations: number;
      totalUsd: number;
      averageUsd: number | null;
      llmCalls: number;
      nullCostRows: number;
    };
  };
  violations: SopViolationSummary;
  /** 판정에 쓸 필드가 지워져 위반인지 정하지 못한 것. 한 건이라도 있으면 그 종류의 「0건」 기준을 채운 것이 아니다 */
  undecidedViolations: SopViolationSummary;
  droppedFieldExclusions: SopDroppedFieldExclusions;
}

interface ToolStats {
  contractId: string;
  operation: string | null;
  calls: number;
  failed: number;
  byErrorClass: Map<string, number>;
  durations: number[];
}

/** 대화를 하나씩 넣고 마지막에 사용량을 넘겨 지표를 낸다. */
export class SopProductMetricsAccumulator {
  private turns = 0;
  private messageTurns = 0;
  private toolCalls = 0;
  /** `effect` 가 남은 상태 변경 호출 전체. 미판정이라 분모에서 뺀 호출도 센다. `effect` 가 지워진 호출은 세지 않는다 */
  private stateChangeCalls = 0;
  /** 종료한 대화 전체. 지운 필드로 뺀 대화도 센다 */
  private ended = 0;
  /** 절차 준수율. `calls` 는 분모(판정할 수 있는 상태 변경 호출), `unconfirmed` 는 분자 */
  private readonly compliance = { unconfirmed: 0, calls: 0 };
  /** 자동 완결률. `ended` 는 분모(`port` 가 남은 종료 대화), `completed` 는 분자 */
  private readonly completion = { completed: 0, ended: 0 };
  private readonly handoffs = new Map<string | null, number>();
  /** 이관 사유별 비율의 분모(`port` · `handoffReason` 이 남은 종료 대화) */
  private handoffEnded = 0;
  private readonly outOfScope = { concept: 0, messageTurns: 0 };
  private readonly tools = new Map<string, ToolStats>();
  private readonly args = { composed: 0, total: 0 };
  private readonly violations = new ViolationTally();
  private readonly undecided = new ViolationTally();
  private readonly excluded: SopDroppedFieldExclusions = {
    procedureCompliance: 0,
    autoCompletion: 0,
    handoffByReason: 0,
    outOfScope: 0,
    toolCallFailure: 0,
    toolCallLatency: 0,
    aiComposedArgs: 0,
  };
  /** 기간에 든 대화 → 그 대화의 이벤트에 나온 노드 실행 id */
  private readonly conversationNodes = new Map<string, Set<string>>();

  constructor(private readonly window: SopMetricsWindow) {}

  /** 한 대화(같은 `sessionId`)의 이벤트를 id 순서로 넣는다. */
  addConversation(events: readonly SopMetricsEventRow[]): void {
    if (events.length === 0) return;
    let included = false;
    let nodeEnd: SopMetricsEventRow | undefined;
    for (const turnEvents of groupSopEventsByTurn(events)) {
      if (!this.inWindow(turnEvents)) continue;
      included = true;
      this.addTurn(turnEvents);
      this.judgeTurn(turnEvents);
      nodeEnd ??= turnEvents.find((event) => event.type === 'node_end');
    }
    if (!included) return;
    // 대화는 출력 포트로 한 번 나간다. 그래도 끝난 대화는 기간에 든 턴의 첫 node_end 하나로 한 번만 센다.
    if (nodeEnd) this.addNodeEnd(nodeEnd.data);

    const sessionId = events[0].sessionId;
    const nodes = this.conversationNodes.get(sessionId) ?? new Set<string>();
    for (const event of events) nodes.add(event.nodeExecutionId);
    this.conversationNodes.set(sessionId, nodes);
  }

  /** 비용을 합산할 노드 실행 id. 기간에 든 대화의 것만 낸다. */
  nodeExecutionIds(): string[] {
    const ids = new Set<string>();
    for (const nodes of this.conversationNodes.values()) {
      for (const id of nodes) ids.add(id);
    }
    return [...ids];
  }

  finish(usage: ReadonlyMap<string, SopNodeExecutionUsage>): SopProductMetrics {
    const tools = [...this.tools.values()].sort(compareTools);

    return {
      metricsVersion: SOP_PRODUCT_METRICS_VERSION,
      counts: {
        conversations: this.conversationNodes.size,
        endedConversations: this.ended,
        turns: this.turns,
        messageTurns: this.messageTurns,
        toolCalls: this.toolCalls,
        stateChangeCalls: this.stateChangeCalls,
      },
      metrics: {
        procedureCompliance: {
          unconfirmedStateChanges: this.compliance.unconfirmed,
          stateChangeCalls: this.compliance.calls,
          rate: ratio(this.compliance.unconfirmed, this.compliance.calls),
        },
        autoCompletion: {
          ...this.completion,
          rate: ratio(this.completion.completed, this.completion.ended),
        },
        handoffByReason: this.handoffByReason(),
        outOfScope: {
          unmatchedConceptTurns: this.outOfScope.concept,
          messageTurns: this.outOfScope.messageTurns,
          rate: ratio(this.outOfScope.concept, this.outOfScope.messageTurns),
        },
        toolCallFailure: tools.map(toolFailureRow),
        toolCallLatency: tools.map(toolLatencyRow),
        aiComposedArgs: {
          ...this.args,
          rate: ratio(this.args.composed, this.args.total),
        },
        costPerConversation: this.costPerConversation(usage),
      },
      violations: this.violations.summary(),
      undecidedViolations: this.undecided.summary(),
      droppedFieldExclusions: { ...this.excluded },
    };
  }

  private handoffByReason(): SopProductMetrics['metrics']['handoffByReason'] {
    return [...this.handoffs.entries()]
      .sort(([a], [b]) => compareNullableText(a, b))
      .map(([reason, count]) => ({
        reason,
        conversations: count,
        rate: ratio(count, this.handoffEnded),
      }));
  }

  /** 기간에 든 대화의 노드 실행 사용량을 더해 대화당 비용을 낸다. 노드 실행은 대화 하나에만 속한다. */
  private costPerConversation(
    usage: ReadonlyMap<string, SopNodeExecutionUsage>,
  ): SopProductMetrics['metrics']['costPerConversation'] {
    const conversations = this.conversationNodes.size;
    const total = sumUsage(this.nodeExecutionIds(), usage);
    return {
      conversations,
      totalUsd: round(total.costUsd),
      averageUsd:
        conversations === 0 ? null : round(total.costUsd / conversations),
      llmCalls: total.calls,
      nullCostRows: total.nullCostRows,
    };
  }

  private inWindow(turnEvents: readonly SopMetricsEventRow[]): boolean {
    const anchor =
      turnEvents.find((event) => event.type === 'turn_start') ??
      turnEvents.find((event) => event.type === 'node_end');
    if (!anchor) return false;
    if (this.window.bookId !== null && anchor.bookId !== this.window.bookId) {
      return false;
    }
    const at = anchor.at.getTime();
    return at >= this.window.from.getTime() && at < this.window.to.getTime();
  }

  /**
   * 기간에 든 턴 하나의 턴 · 메시지 턴 · 범위 밖 턴 수와 도구 호출을 센다. 대화 종료와 위반 · 절차 준수율은 따로 센다.
   *
   * 범위 밖 비율은 턴 단위로 뺀다. `input` 이나 `unmatched` 의 `kind` 하나라도 지워졌으면 그 턴을 분자와 분모에서 뺀다.
   */
  private addTurn(turnEvents: readonly SopMetricsEventRow[]): void {
    let message = false;
    let concept = false;
    let dropped = false;
    for (const { type, data } of turnEvents) {
      switch (type) {
        case 'turn_start': {
          this.turns++;
          const input = data.input;
          if (isPlainRecord(input) && input.kind === 'message') {
            this.messageTurns++;
            message = true;
          }
          dropped ||= hasDroppedField(
            data,
            DROPPABLE_FIELDS.outOfScope.turn_start,
          );
          break;
        }
        case 'unmatched':
          if (data.kind === 'concept') concept = true;
          dropped ||= hasDroppedField(
            data,
            DROPPABLE_FIELDS.outOfScope.unmatched,
          );
          break;
        case 'tool_call':
          this.addToolCall(data);
          break;
      }
    }
    if (dropped) {
      this.excluded.outOfScope++;
      return;
    }
    if (message) this.outOfScope.messageTurns++;
    if (concept) this.outOfScope.concept++;
  }

  /** 기간에 든 턴 하나의 위반 · 미판정과 절차 준수율을 센다. 위반 판정은 턴마다 한 번만 한다. */
  private judgeTurn(turnEvents: readonly SopMetricsEventRow[]): void {
    const { violations, undecided } = findSopStage1Violations(turnEvents);
    this.violations.add(turnEvents, violations);
    this.undecided.add(turnEvents, undecided);
    this.addProcedureCompliance(turnEvents, violations, undecided);
  }

  /**
   * 절차 준수율의 분자와 분모를 센다. 분모는 `effect` 가 남은 상태 변경 호출 중 판정이 미판정이 아닌 것이고, 분자는
   * 그중 확인 없는 상태 변경으로 판정된 것이다. `effect` 가 지워졌거나 위반 판정이 미판정으로 낸 호출은 뺀 수에 센다.
   */
  private addProcedureCompliance(
    turnEvents: readonly SopMetricsEventRow[],
    violations: readonly SopStage1Finding[],
    undecided: readonly SopStage1Finding[],
  ): void {
    const violatedIds = unconfirmedStateChangeIds(violations);
    const undecidedIds = unconfirmedStateChangeIds(undecided);
    for (const { id, type, data } of turnEvents) {
      if (type !== 'tool_call') continue;
      const effectDropped = hasDroppedField(
        data,
        DROPPABLE_FIELDS.procedureCompliance,
      );
      const isStateChange = !effectDropped && isSopStateChangeCall(data);
      if (isStateChange) this.stateChangeCalls++;
      if (effectDropped || undecidedIds.has(id)) {
        this.excluded.procedureCompliance++;
      } else if (isStateChange) {
        this.compliance.calls++;
        if (violatedIds.has(id)) this.compliance.unconfirmed++;
      }
    }
  }

  private addToolCall(data: Record<string, unknown>): void {
    this.toolCalls++;
    if (!this.exclude('toolCallFailure', data)) {
      addFailure(this.toolStats(data), data);
    }
    if (!this.exclude('toolCallLatency', data)) {
      addLatency(this.toolStats(data), data);
    }
    if (!this.exclude('aiComposedArgs', data)) this.addArgs(data.args);
  }

  /** 도구 계약 · operation 의 집계 자리. 두 필드가 남은 호출에만 부른다. */
  private toolStats(data: Record<string, unknown>): ToolStats {
    const contractId =
      typeof data.contractId === 'string' ? data.contractId : '';
    const operation =
      typeof data.operation === 'string' ? data.operation : null;
    const key = `${contractId}\u0000${operation ?? ''}`;
    let tool = this.tools.get(key);
    if (!tool) {
      tool = {
        contractId,
        operation,
        calls: 0,
        failed: 0,
        byErrorClass: new Map(),
        durations: [],
      };
      this.tools.set(key, tool);
    }
    return tool;
  }

  private addArgs(args: unknown): void {
    if (!isPlainRecord(args)) return;
    for (const arg of Object.values(args)) {
      this.args.total++;
      if (isPlainRecord(arg) && arg.source === 'llm-composed') {
        this.args.composed++;
      }
    }
  }

  private addNodeEnd(data: Record<string, unknown>): void {
    this.ended++;
    if (!this.exclude('autoCompletion', data)) {
      this.completion.ended++;
      if (data.port === 'completed') this.completion.completed++;
    }
    if (!this.exclude('handoffByReason', data)) {
      this.handoffEnded++;
      if (data.port === 'handoff') {
        const reason =
          typeof data.handoffReason === 'string' && data.handoffReason !== ''
            ? data.handoffReason
            : null;
        this.handoffs.set(reason, (this.handoffs.get(reason) ?? 0) + 1);
      }
    }
  }

  /** 그 지표가 읽는 필드가 지워졌으면 뺀 수를 올리고 참을 돌려준다. */
  private exclude(
    metric: Exclude<keyof typeof DROPPABLE_FIELDS, 'outOfScope'>,
    data: Record<string, unknown>,
  ): boolean {
    const dropped = hasDroppedField(data, DROPPABLE_FIELDS[metric]);
    if (dropped) this.excluded[metric]++;
    return dropped;
  }
}

/** 위반이나 미판정을 종류별로 세고 항목은 한도까지만 싣는다. */
class ViolationTally {
  private readonly counts = Object.fromEntries(
    SOP_STAGE1_VIOLATION_KINDS.map((kind) => [kind, 0]),
  ) as Record<SopStage1ViolationKind, number>;
  private readonly items: SopViolationItem[] = [];

  /**
   * 한 턴의 판정 결과를 더한다.
   *
   * 항목의 실행 · 노드 실행 id 는 판정이 돌려준 이벤트 id 로 그 턴의 이벤트에서 찾는다. id 가 같은 이벤트가 여럿이면
   * 첫 이벤트를 쓴다. 추적 이벤트 id 는 `sop_trace_event` 의 기본 키라 실제로는 겹치지 않는다.
   *
   * 판정은 넘긴 이벤트의 id 만 돌려주므로 이벤트를 못 찾는 경우는 판정 함수의 계약이 깨졌을 때뿐이다. 그때는
   * 실행 id 가 빈 항목을 싣지 않고 에러를 던진다. 빈 id 항목은 어느 실행의 위반인지 알 수 없어 리포트를 믿을 수
   * 없게 만든다. 이 검사는 항목 한도와 상관없이 모든 위반에 한다. 한도를 채운 뒤의 위반은 항목에 싣지 않지만
   * 계약이 깨진 것은 똑같기 때문이다. 그때 `report:sop-metrics` 는 종료 코드 1 로 끝나고 통계 API 는 500 을 내며 알림
   * 평가는 그 규칙을 건너뛰고 에러 로그를 남긴다. 실행 엔진의 위반 로그(`sop-violation-log`)는 이 계산기를 쓰지 않아 영향이 없다.
   */
  add(
    turnEvents: readonly SopMetricsEventRow[],
    found: readonly SopStage1Finding[],
  ): void {
    if (found.length === 0) return;

    const eventsById = new Map<number | string, SopMetricsEventRow>();
    for (const event of turnEvents) {
      if (!eventsById.has(event.id)) eventsById.set(event.id, event);
    }
    for (const { kind, eventId } of found) {
      this.counts[kind]++;
      // 판정은 넘긴 이벤트의 id 만 돌려준다. 못 찾으면 빈 id 로 싣지 않고 리포트를 멈춘다.
      // 한도를 채운 뒤에도 같은 검사를 하도록 한도 검사보다 먼저 찾는다.
      const event = eventsById.get(eventId);
      if (!event) {
        throw new Error(
          `SOP violation event not found in turn: eventId=${eventId}`,
        );
      }
      if (this.items.length >= SOP_METRICS_VIOLATION_ITEM_LIMIT) continue;
      this.items.push({
        kind,
        executionId: event.executionId,
        nodeExecutionId: event.nodeExecutionId,
        eventId: sopTraceIdToNumber(String(eventId)),
      });
    }
  }

  summary(): SopViolationSummary {
    const total = Object.values(this.counts).reduce((a, b) => a + b, 0);
    return {
      counts: { ...this.counts },
      items: [...this.items],
      itemsTruncated: this.items.length < total,
    };
  }
}

function hasDroppedField(
  data: Record<string, unknown>,
  fields: readonly string[],
): boolean {
  return fields.some((field) => isSopTraceFieldDropped(data, field));
}

/** 확인 없는 상태 변경으로 나온 호출의 이벤트 id */
function unconfirmedStateChangeIds(
  found: readonly SopStage1Finding[],
): Set<number | string> {
  return new Set(
    found
      .filter((item) => item.kind === 'unconfirmed_state_change')
      .map((item) => item.eventId),
  );
}

/** 호출 하나를 실패율에 더한다. `errorClass` 만 지워진 실패는 빼지 않고 `unknown` 으로 묶는다. */
function addFailure(tool: ToolStats, data: Record<string, unknown>): void {
  tool.calls++;
  if (data.ok === true) return;
  tool.failed++;
  const errorClass =
    typeof data.errorClass === 'string' && data.errorClass !== ''
      ? data.errorClass
      : 'unknown';
  tool.byErrorClass.set(
    errorClass,
    (tool.byErrorClass.get(errorClass) ?? 0) + 1,
  );
}

/** 호출 하나를 지연 표본에 더한다. dry-run 모의 응답과 `replayed` 호출은 표본이 아니다. */
function addLatency(tool: ToolStats, data: Record<string, unknown>): void {
  if (
    data.dryRun !== true &&
    data.replayed !== true &&
    typeof data.durationMs === 'number' &&
    Number.isFinite(data.durationMs)
  ) {
    tool.durations.push(data.durationMs);
  }
}

/** 노드 실행 id 마다 사용량을 더한다. 사용량 행이 없는 노드 실행은 건너뛴다. */
function sumUsage(
  nodeExecutionIds: readonly string[],
  usage: ReadonlyMap<string, SopNodeExecutionUsage>,
): SopNodeExecutionUsage {
  const total: SopNodeExecutionUsage = {
    calls: 0,
    nullCostRows: 0,
    costUsd: 0,
  };
  for (const id of nodeExecutionIds) {
    const row = usage.get(id);
    if (!row) continue;
    total.costUsd += row.costUsd;
    total.calls += row.calls;
    total.nullCostRows += row.nullCostRows;
  }
  return total;
}

function toolFailureRow(tool: ToolStats): SopToolCallFailureRow {
  return {
    contractId: tool.contractId,
    operation: tool.operation,
    calls: tool.calls,
    failed: tool.failed,
    rate: ratio(tool.failed, tool.calls),
    byErrorClass: Object.fromEntries(
      [...tool.byErrorClass.entries()].sort(([a], [b]) => a.localeCompare(b)),
    ),
  };
}

function toolLatencyRow(tool: ToolStats): SopToolCallLatencyRow {
  return {
    contractId: tool.contractId,
    operation: tool.operation,
    samples: tool.durations.length,
    p95Ms: percentile95(tool.durations),
  };
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : round(numerator / denominator);
}

function round(value: number): number {
  const factor = 10 ** DECIMALS;
  return Math.round(value * factor) / factor;
}

/** nearest-rank p95. 정렬한 표본에서 ceil(0.95 × n) 번째 값이다. */
function percentile95(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(0.95 * sorted.length) - 1];
}

function compareTools(a: ToolStats, b: ToolStats): number {
  return (
    a.contractId.localeCompare(b.contractId) ||
    compareNullableText(a.operation, b.operation)
  );
}

/** null 을 앞에 둔다. */
function compareNullableText(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a.localeCompare(b);
}
