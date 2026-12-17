/**
 * SOP 제품 지표 계산. 근거: NERV `CLE-SOP-EVAL` 「제품 지표」, REQ-SOPEVAL-026.
 *
 * DB 를 읽지 않는다. 리포트(`sop-metrics-report`)가 대화 단위로 읽은 추적 이벤트를 넣고, 노드 실행별 LLM 사용량을
 * 마지막에 넘긴다. 이벤트 픽스처만으로 지표를 검증할 수 있게 계산과 읽기를 나눴다.
 *
 * 기간은 턴 단위로 고른다. 턴의 시각은 `turn_start` 의 `at` 이고, runner 를 부르지 않아 `turn_start` 가 없는 턴
 * (대화 종료 명령)은 `node_end` 의 `at` 이다. 고른 턴의 이벤트는 각자의 시각과 상관없이 모두 센다. 한 턴의 확인과
 * 호출이 기간 경계 양쪽에 기록돼도 위반으로 잘못 세지 않기 위해서다.
 */
import { isPlainRecord } from '../../../common/utils/plain-record';
import { sopTraceIdToNumber } from '../trace/sop-trace-event.view';
import {
  findSopStage1Violations,
  isSopStateChangeCall,
  SOP_STAGE1_VIOLATION_KINDS,
  type SopStage1ViolationKind,
} from './sop-violations';
import { groupSopEventsByTurn } from './sop-trace-turns';

/**
 * 제품 지표 정의의 버전. 계산 규칙이 바뀌면 올린다. 골든셋 리포트의 `SOP_GOLDEN_METRICS_VERSION` 과는 다른 번호다.
 */
export const SOP_PRODUCT_METRICS_VERSION = 1;

/** 리포트에 싣는 위반 항목의 최대 수. 위반 수는 한도와 상관없이 모두 센다. */
export const SOP_METRICS_VIOLATION_ITEM_LIMIT = 200;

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

export interface SopViolationItem {
  kind: SopStage1ViolationKind;
  executionId: string;
  nodeExecutionId: string;
  eventId: number;
}

export interface SopToolCallFailureRow {
  contractId: string;
  operation: string | null;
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
    messageTurns: number;
    toolCalls: number;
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
  violations: {
    counts: Record<SopStage1ViolationKind, number>;
    items: SopViolationItem[];
    itemsTruncated: boolean;
  };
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
  private unmatchedConceptTurns = 0;
  private toolCalls = 0;
  private stateChangeCalls = 0;
  private composedArgs = 0;
  private totalArgs = 0;
  private ended = 0;
  private completed = 0;
  private readonly handoffs = new Map<string | null, number>();
  private readonly tools = new Map<string, ToolStats>();
  private readonly violationCounts = Object.fromEntries(
    SOP_STAGE1_VIOLATION_KINDS.map((kind) => [kind, 0]),
  ) as Record<SopStage1ViolationKind, number>;
  private readonly violationItems: SopViolationItem[] = [];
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
      this.collectViolations(turnEvents);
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
          unconfirmedStateChanges:
            this.violationCounts.unconfirmed_state_change,
          stateChangeCalls: this.stateChangeCalls,
          rate: ratio(
            this.violationCounts.unconfirmed_state_change,
            this.stateChangeCalls,
          ),
        },
        autoCompletion: {
          completed: this.completed,
          ended: this.ended,
          rate: ratio(this.completed, this.ended),
        },
        handoffByReason: this.handoffByReason(),
        outOfScope: {
          unmatchedConceptTurns: this.unmatchedConceptTurns,
          messageTurns: this.messageTurns,
          rate: ratio(this.unmatchedConceptTurns, this.messageTurns),
        },
        toolCallFailure: tools.map(toolFailureRow),
        toolCallLatency: tools.map(toolLatencyRow),
        aiComposedArgs: {
          composed: this.composedArgs,
          total: this.totalArgs,
          rate: ratio(this.composedArgs, this.totalArgs),
        },
        costPerConversation: this.costPerConversation(usage),
      },
      violations: this.violationSummary(),
    };
  }

  private handoffByReason(): SopProductMetrics['metrics']['handoffByReason'] {
    return [...this.handoffs.entries()]
      .sort(([a], [b]) => compareNullableText(a, b))
      .map(([reason, count]) => ({
        reason,
        conversations: count,
        rate: ratio(count, this.ended),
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

  private violationSummary(): SopProductMetrics['violations'] {
    const total = Object.values(this.violationCounts).reduce(
      (a, b) => a + b,
      0,
    );
    return {
      counts: { ...this.violationCounts },
      items: [...this.violationItems],
      itemsTruncated: this.violationItems.length < total,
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

  /** 기간에 든 턴 하나의 턴 · 메시지 턴 · 범위 밖 턴 수와 도구 호출을 센다. 대화 종료와 위반은 따로 센다. */
  private addTurn(turnEvents: readonly SopMetricsEventRow[]): void {
    let outOfScope = false;
    for (const event of turnEvents) {
      switch (event.type) {
        case 'turn_start': {
          this.turns++;
          const input = event.data.input;
          if (isPlainRecord(input) && input.kind === 'message') {
            this.messageTurns++;
          }
          break;
        }
        case 'unmatched':
          if (event.data.kind === 'concept') outOfScope = true;
          break;
        case 'tool_call':
          this.addToolCall(event.data);
          break;
      }
    }
    if (outOfScope) this.unmatchedConceptTurns++;
  }

  /**
   * 기간에 든 턴 하나의 1단계 위반을 종류별로 세고 항목은 한도까지만 싣는다.
   *
   * 항목의 실행 · 노드 실행 id 는 판정이 돌려준 이벤트 id 로 그 턴의 이벤트에서 찾는다. id 가 같은 이벤트가 여럿이면
   * 첫 이벤트를 쓴다. 추적 이벤트 id 는 `sop_trace_event` 의 기본 키라 실제로는 겹치지 않는다.
   *
   * 판정은 넘긴 이벤트의 id 만 돌려주므로 이벤트를 못 찾는 경우는 판정 함수의 계약이 깨졌을 때뿐이다. 그때는
   * 실행 id 가 빈 항목을 싣지 않고 에러를 던진다. 빈 id 항목은 어느 실행의 위반인지 알 수 없어 리포트를 믿을 수
   * 없게 만든다. 이 검사는 항목 한도와 상관없이 모든 위반에 한다. 한도를 채운 뒤의 위반은 항목에 싣지 않지만
   * 계약이 깨진 것은 똑같기 때문이다. 이 계산기는 `report:sop-metrics` 만 쓰므로 리포트가 종료 코드 1 로 끝난다.
   * 실행 엔진의 위반 로그(`sop-violation-log`)는 이 계산기를 쓰지 않아 영향이 없다.
   */
  private collectViolations(turnEvents: readonly SopMetricsEventRow[]): void {
    const violations = findSopStage1Violations(turnEvents);
    if (violations.length === 0) return;

    const eventsById = new Map<number | string, SopMetricsEventRow>();
    for (const event of turnEvents) {
      if (!eventsById.has(event.id)) eventsById.set(event.id, event);
    }
    for (const violation of violations) {
      this.violationCounts[violation.kind]++;
      // 판정은 넘긴 이벤트의 id 만 돌려준다. 못 찾으면 빈 id 로 싣지 않고 리포트를 멈춘다.
      // 한도를 채운 뒤에도 같은 검사를 하도록 한도 검사보다 먼저 찾는다.
      const event = eventsById.get(violation.eventId);
      if (!event) {
        throw new Error(
          `SOP violation event not found in turn: eventId=${violation.eventId}`,
        );
      }
      if (this.violationItems.length >= SOP_METRICS_VIOLATION_ITEM_LIMIT) {
        continue;
      }
      this.violationItems.push({
        kind: violation.kind,
        executionId: event.executionId,
        nodeExecutionId: event.nodeExecutionId,
        eventId: sopTraceIdToNumber(String(violation.eventId)),
      });
    }
  }

  private addToolCall(data: Record<string, unknown>): void {
    this.toolCalls++;
    if (isSopStateChangeCall(data)) this.stateChangeCalls++;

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
    tool.calls++;
    if (data.ok !== true) {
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
    if (
      data.dryRun !== true &&
      data.replayed !== true &&
      typeof data.durationMs === 'number' &&
      Number.isFinite(data.durationMs)
    ) {
      tool.durations.push(data.durationMs);
    }

    const args = data.args;
    if (isPlainRecord(args)) {
      for (const arg of Object.values(args)) {
        this.totalArgs++;
        if (isPlainRecord(arg) && arg.source === 'llm-composed') {
          this.composedArgs++;
        }
      }
    }
  }

  private addNodeEnd(data: Record<string, unknown>): void {
    this.ended++;
    if (data.port === 'completed') this.completed++;
    if (data.port === 'handoff') {
      const reason =
        typeof data.handoffReason === 'string' && data.handoffReason !== ''
          ? data.handoffReason
          : null;
      this.handoffs.set(reason, (this.handoffs.get(reason) ?? 0) + 1);
    }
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
