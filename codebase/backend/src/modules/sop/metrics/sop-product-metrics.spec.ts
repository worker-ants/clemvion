import {
  SOP_METRICS_VIOLATION_ITEM_LIMIT,
  SOP_PRODUCT_METRICS_VERSION,
  SopProductMetricsAccumulator,
  type SopMetricsEventRow,
  type SopNodeExecutionUsage,
} from './sop-product-metrics';
import { SOP_GOLDEN_METRICS_VERSION } from '../eval/sop-golden-metrics';
import { findSopStage1Violations } from './sop-violations';
import { dropFields } from './__test-utils__/sop-violation-events';

// 판정은 실물 그대로 쓴다. `jest.fn` 으로 감싸기만 해 몇몇 테스트에서만 그 턴에 없는 이벤트 id 를 돌려준다.
jest.mock('./sop-violations', () => {
  const actual = jest.requireActual('./sop-violations');
  return {
    ...actual,
    findSopStage1Violations: jest.fn(actual.findSopStage1Violations),
  };
});

const actualFindSopStage1Violations = (
  jest.requireActual('./sop-violations') as {
    findSopStage1Violations: typeof findSopStage1Violations;
  }
).findSopStage1Violations;

/**
 * 근거: NERV `CLE-SOP-EVAL` 「제품 지표」 표와 공통 규칙, `CLE-SOP-EVAL-TRACE-STORE` 「지운 필드 읽기」.
 */

const FROM = new Date('2026-12-01T00:00:00.000Z');
const TO = new Date('2026-12-02T00:00:00.000Z');
const IN = '2026-12-01T10:00:00.000Z';
const BEFORE = '2026-11-30T23:59:59.000Z';

let nextId = 1;

/** 대화 하나의 이벤트를 만든다. 같은 대화의 이벤트는 노드 실행 · 실행이 같다. */
function conversation(sessionId: string, nodeExecutionId = `ne-${sessionId}`) {
  const rows: SopMetricsEventRow[] = [];
  const at = (iso: string) => new Date(iso);
  const push = (
    turnIndex: number,
    type: string,
    data: Record<string, unknown>,
    opts: { caseId?: string | null; at?: string; bookId?: string } = {},
  ) => {
    rows.push({
      id: String(nextId++),
      executionId: `exec-${sessionId}`,
      nodeExecutionId,
      sessionId,
      turnIndex,
      caseId: opts.caseId ?? null,
      bookId: opts.bookId ?? 'book-1',
      type,
      at: at(opts.at ?? IN),
      data,
    });
  };
  const api = {
    rows,
    turn(
      turnIndex: number,
      input: Record<string, unknown> = { kind: 'message', text: '안녕하세요' },
      opts: {
        at?: string;
        bookId?: string;
        principal?: string | null;
        identity?: Record<string, unknown> | null;
      } = {},
    ) {
      push(
        turnIndex,
        'turn_start',
        {
          input,
          identity: opts.identity ?? null,
          principal: opts.principal ?? null,
        },
        { at: opts.at, bookId: opts.bookId },
      );
      return api;
    },
    confirm(turnIndex: number, caseId: string, state = 'confirmed') {
      push(
        turnIndex,
        'confirm',
        { actionId: 'a', version: 1, state },
        { caseId },
      );
      return api;
    },
    approve(turnIndex: number, caseId: string) {
      push(turnIndex, 'approval', { status: 'approved' }, { caseId });
      return api;
    },
    call(
      turnIndex: number,
      data: Record<string, unknown>,
      caseId: string | null = 'c1',
    ) {
      push(
        turnIndex,
        'tool_call',
        {
          callId: 'x',
          contractId: 'order.get',
          operation: 'getOrder',
          effect: 'read',
          args: {},
          ok: true,
          attempt: 1,
          durationMs: 100,
          dryRun: false,
          replayed: false,
          ...data,
        },
        { caseId },
      );
      return api;
    },
    unmatched(turnIndex: number, kind: 'concept' | 'procedure') {
      push(turnIndex, 'unmatched', { kind });
      return api;
    },
    end(turnIndex: number, port: string, handoffReason?: string, at?: string) {
      push(
        turnIndex,
        'node_end',
        { port, handoffReason, cases: [], turns: turnIndex },
        { at },
      );
      return api;
    },
  };
  return api;
}

function accumulate(
  conversations: SopMetricsEventRow[][],
  usage: Record<string, SopNodeExecutionUsage> = {},
  bookId: string | null = null,
) {
  const acc = new SopProductMetricsAccumulator({ from: FROM, to: TO, bookId });
  for (const rows of conversations) acc.addConversation(rows);
  return { acc, report: acc.finish(new Map(Object.entries(usage))) };
}

describe('SopProductMetricsAccumulator', () => {
  beforeEach(() => {
    nextId = 1;
  });

  afterEach(() => {
    // 한 번만 바꾼 판정 응답이 쓰이지 않고 남으면 다음 테스트로 넘어간다. 남은 응답과 호출 기록을 지우고 실물로 되돌린다.
    jest
      .mocked(findSopStage1Violations)
      .mockReset()
      .mockImplementation(actualFindSopStage1Violations);
  });

  it('지표 정의 버전을 싣고 골든셋 지표 버전과 다른 상수다', () => {
    const { report } = accumulate([]);
    expect(report.metricsVersion).toBe(SOP_PRODUCT_METRICS_VERSION);
    expect(SOP_PRODUCT_METRICS_VERSION).toBe(3);
    expect(typeof SOP_GOLDEN_METRICS_VERSION).toBe('number');
  });

  it('이벤트가 없으면 비율은 모두 null 이다', () => {
    const { report } = accumulate([]);
    expect(report.metrics.procedureCompliance.rate).toBeNull();
    expect(report.metrics.autoCompletion.rate).toBeNull();
    expect(report.metrics.outOfScope.rate).toBeNull();
    expect(report.metrics.aiComposedArgs.rate).toBeNull();
    expect(report.metrics.costPerConversation.averageUsd).toBeNull();
    expect(report.metrics.handoffByReason).toEqual([]);
    expect(report.metrics.toolCallFailure).toEqual([]);
    expect(report.metrics.toolCallLatency).toEqual([]);
  });

  describe('절차 준수율', () => {
    it('같은 턴 · 같은 요청 건에 확인이 없는 상태 변경 호출 수 ÷ 상태 변경 호출 수', () => {
      const a = conversation('s1')
        .turn(1)
        .confirm(1, 'c1')
        .call(1, { effect: 'update' }, 'c1') // 확인됨
        .call(1, { effect: 'delete' }, 'c2') // 다른 요청 건 → 위반
        .call(1, { effect: 'read' }, 'c2') // 상태 변경 아님
        .turn(2)
        .call(2, { effect: 'create' }, 'c1'); // 앞 턴의 확인은 짝이 아님 → 위반

      const { report } = accumulate([a.rows]);

      expect(report.metrics.procedureCompliance).toEqual({
        unconfirmedStateChanges: 2,
        stateChangeCalls: 3,
        rate: 0.666667,
      });
      expect(report.counts.stateChangeCalls).toBe(3);
      expect(report.counts.toolCalls).toBe(4);
    });

    it('담당자가 승인한 턴의 실행은 준수로 센다', () => {
      const a = conversation('s1')
        .turn(1)
        .confirm(1, 'c1')
        .turn(2)
        .call(2, { effect: 'update' }, 'c1')
        .approve(2, 'c1');

      const { report } = accumulate([a.rows]);

      expect(report.metrics.procedureCompliance).toEqual({
        unconfirmedStateChanges: 0,
        stateChangeCalls: 1,
        rate: 0,
      });
    });
  });

  describe('자동 완결률 · 사유별 처리 넘김 비율', () => {
    it('끝난 대화만 분모로 센다', () => {
      const done = conversation('s1').turn(1).end(1, 'completed');
      const handoffA = conversation('s2')
        .turn(1)
        .end(1, 'handoff', 'customer_request');
      const handoffB = conversation('s3')
        .turn(1)
        .end(1, 'handoff', 'customer_request');
      const handoffNoReason = conversation('s4').turn(1).end(1, 'handoff');
      const userEnded = conversation('s5').turn(1).end(1, 'user_ended');
      const running = conversation('s6').turn(1); // node_end 없음 → 끝난 대화가 아니다

      const { report } = accumulate([
        done.rows,
        handoffA.rows,
        handoffB.rows,
        handoffNoReason.rows,
        userEnded.rows,
        running.rows,
      ]);

      expect(report.counts.conversations).toBe(6);
      expect(report.counts.endedConversations).toBe(5);
      expect(report.metrics.autoCompletion).toEqual({
        completed: 1,
        ended: 5,
        rate: 0.2,
      });
      expect(report.metrics.handoffByReason).toEqual([
        { reason: null, conversations: 1, rate: 0.2 },
        { reason: 'customer_request', conversations: 2, rate: 0.4 },
      ]);
    });

    it('out_of_scope 로 끝난 대화는 두 비율의 분모에만 들고 범위 밖 비율은 따로 센다', () => {
      const done = conversation('s1').turn(1).end(1, 'completed');
      const handoff = conversation('s2')
        .turn(1)
        .end(1, 'handoff', 'customer_request');
      const passedOn = conversation('s3')
        .turn(1)
        .unmatched(1, 'concept')
        .turn(2)
        .unmatched(2, 'concept')
        .end(2, 'out_of_scope');
      // 되묻기만 하고 끝나지 않은 대화. 범위 밖 비율에는 들고 끝난 대화 수에는 들지 않는다
      const askedAgain = conversation('s4').turn(1).unmatched(1, 'concept');

      const { report } = accumulate([
        done.rows,
        handoff.rows,
        passedOn.rows,
        askedAgain.rows,
      ]);

      expect(report.counts.endedConversations).toBe(3);
      expect(report.metrics.autoCompletion).toEqual({
        completed: 1,
        ended: 3,
        rate: 0.333333,
      });
      expect(report.metrics.handoffByReason).toEqual([
        { reason: 'customer_request', conversations: 1, rate: 0.333333 },
      ]);
      expect(report.metrics.outOfScope).toEqual({
        unmatchedConceptTurns: 3,
        messageTurns: 5,
        rate: 0.6,
      });
    });

    it('기간에 든 턴의 node_end 가 여럿이면 첫 node_end 하나로 대화를 한 번만 센다', () => {
      const twice = conversation('s1')
        .turn(1)
        .end(1, 'handoff', 'customer_request')
        .turn(2)
        .end(2, 'completed');
      const outside = conversation('s2')
        .turn(1, undefined, { at: BEFORE })
        .end(1, 'completed')
        .turn(2)
        .end(2, 'handoff');

      const { report } = accumulate([twice.rows, outside.rows]);

      expect(report.counts.endedConversations).toBe(2);
      expect(report.metrics.autoCompletion).toEqual({
        completed: 0,
        ended: 2,
        rate: 0,
      });
      expect(report.metrics.handoffByReason).toEqual([
        { reason: null, conversations: 1, rate: 0.5 },
        { reason: 'customer_request', conversations: 1, rate: 0.5 },
      ]);
    });

    it('runner 를 부르지 않은 턴의 node_end 도 그 턴의 시각으로 기간에 든다', () => {
      const ended = conversation('s1')
        .turn(1, undefined, { at: BEFORE })
        .end(2, 'user_ended', undefined, IN);

      const { report } = accumulate([ended.rows]);

      expect(report.counts.conversations).toBe(1);
      expect(report.counts.turns).toBe(0);
      expect(report.counts.endedConversations).toBe(1);
    });
  });

  describe('범위 밖 비율', () => {
    it('unmatched(concept) 가 남은 턴 수 ÷ 고객 메시지로 시작한 턴 수', () => {
      const a = conversation('s1')
        .turn(1)
        .unmatched(1, 'concept')
        .unmatched(1, 'concept') // 같은 턴은 한 번만 센다
        .turn(2)
        .unmatched(2, 'procedure') // concept 가 아니다
        .turn(3, { kind: 'choice', caseId: 'c1', procedureId: 'p1' }) // 메시지 턴이 아니다
        .turn(4);

      const { report } = accumulate([a.rows]);

      expect(report.counts.turns).toBe(4);
      expect(report.counts.messageTurns).toBe(3);
      expect(report.metrics.outOfScope).toEqual({
        unmatchedConceptTurns: 1,
        messageTurns: 3,
        rate: 0.333333,
      });
    });
  });

  describe('도구 호출 실패율 · 지연', () => {
    it('계약 · operation 마다 실패율을 내고 실패를 errorClass 별로 나눈다', () => {
      const a = conversation('s1')
        .turn(1)
        .call(1, { ok: true })
        .call(1, { ok: false, errorClass: 'timeout' })
        .call(1, { ok: false, errorClass: 'timeout' })
        .call(1, { ok: false }) // errorClass 없음
        .call(1, {
          contractId: 'order.cancel',
          operation: undefined,
          effect: 'update',
          ok: true,
        });

      const { report } = accumulate([a.rows]);

      expect(report.metrics.toolCallFailure).toEqual([
        {
          contractId: 'order.cancel',
          operation: null,
          calls: 1,
          failed: 0,
          rate: 0,
          byErrorClass: {},
        },
        {
          contractId: 'order.get',
          operation: 'getOrder',
          calls: 4,
          failed: 3,
          rate: 0.75,
          byErrorClass: { timeout: 2, unknown: 1 },
        },
      ]);
    });

    it('지연은 nearest-rank p95 이고 dry-run 모의 응답과 replayed 호출은 뺀다', () => {
      const a = conversation('s1').turn(1);
      for (let ms = 1; ms <= 20; ms++) a.call(1, { durationMs: ms * 10 });
      a.call(1, { durationMs: 99999, dryRun: true });
      a.call(1, { durationMs: 88888, replayed: true });

      const { report } = accumulate([a.rows]);

      // 20개 중 ceil(0.95 × 20) = 19번째 값
      expect(report.metrics.toolCallLatency).toEqual([
        {
          contractId: 'order.get',
          operation: 'getOrder',
          samples: 20,
          p95Ms: 190,
        },
      ]);
      // 실패율에는 뺀 호출도 들어간다
      expect(report.metrics.toolCallFailure[0].calls).toBe(22);
    });

    it('표본이 없으면 p95 는 null 이다', () => {
      const a = conversation('s1').turn(1).call(1, { replayed: true });
      const { report } = accumulate([a.rows]);
      expect(report.metrics.toolCallLatency).toEqual([
        {
          contractId: 'order.get',
          operation: 'getOrder',
          samples: 0,
          p95Ms: null,
        },
      ]);
    });
  });

  describe('AI 작성 값 비율', () => {
    it('tool_call 인자 가운데 출처가 llm-composed 인 인자 수 ÷ 인자 수', () => {
      const a = conversation('s1')
        .turn(1)
        .call(1, {
          args: {
            orderId: { value: 'O-1', source: 'user-stated' },
            memo: { value: '취소 요청', source: 'llm-composed' },
          },
        })
        .call(1, {
          args: {
            reason: { value: '단순 변심', source: 'llm-composed' },
            amount: { value: 1000, source: 'tool-output' },
          },
        });

      const { report } = accumulate([a.rows]);

      expect(report.metrics.aiComposedArgs).toEqual({
        composed: 2,
        total: 4,
        rate: 0.5,
      });
    });
  });

  describe('행 크기 상한으로 지운 필드', () => {
    // 근거: NERV `CLE-SOP-EVAL-TRACE-STORE` 「지운 필드 읽기」, REQ-SOPEVAL-030. 16 KiB 를 넘은 행은 큰 최상위 필드부터
    // 지우고 그 키를 `truncated[]` 에 적는다. 지표는 읽을 필드가 지워진 이벤트를 분자와 분모에서 함께 뺀다.
    const NO_EXCLUSIONS = {
      procedureCompliance: 0,
      autoCompletion: 0,
      handoffByReason: 0,
      outOfScope: 0,
      toolCallFailure: 0,
      toolCallLatency: 0,
      aiComposedArgs: 0,
    };

    /** 마지막에 넣은 이벤트의 필드를 지운다. */
    const dropLast = (
      rows: SopMetricsEventRow[],
      ...fields: string[]
    ): void => {
      rows[rows.length - 1] = dropFields(rows[rows.length - 1], ...fields);
    };

    it('지운 필드가 없으면 뺀 수와 미판정 수가 모두 0 이다', () => {
      const a = conversation('s1')
        .turn(1)
        .call(1, { effect: 'update' })
        .unmatched(1, 'concept')
        .end(1, 'handoff', 'customer_request');

      const { report } = accumulate([a.rows]);

      expect(report.droppedFieldExclusions).toEqual(NO_EXCLUSIONS);
      expect(report.undecidedViolations).toEqual({
        counts: {
          unconfirmed_state_change: 0,
          unchecked_owner_call: 0,
          unverified_principal: 0,
        },
        items: [],
        itemsTruncated: false,
      });
    });

    it('지표가 읽지 않는 필드만 지워졌으면 빼지 않는다', () => {
      const a = conversation('s1').turn(1, undefined, {
        principal: 'member-1',
        identity: { verified: true, userId: 'member-1' },
      });
      a.call(1, { effect: 'read' });
      dropLast(a.rows, 'callId', 'calls', 'outputFields');
      a.end(1, 'completed');
      dropLast(a.rows, 'cases');

      const { report } = accumulate([a.rows]);

      expect(report.droppedFieldExclusions).toEqual(NO_EXCLUSIONS);
      expect(report.metrics.toolCallFailure[0].calls).toBe(1);
      expect(report.metrics.autoCompletion.rate).toBe(1);
    });

    describe('절차 준수율', () => {
      it('effect 가 지워진 호출은 확인이 있어도 빼고 상태 변경 호출로 세지 않는다', () => {
        const a = conversation('s1').turn(1).confirm(1, 'c1');
        a.call(1, { effect: 'update' }, 'c1');
        dropLast(a.rows, 'effect');
        a.call(1, { effect: 'update' }, 'c1');
        a.call(1, { effect: 'update' }, 'c2');

        const { report } = accumulate([a.rows]);

        expect(report.metrics.procedureCompliance).toEqual({
          unconfirmedStateChanges: 1,
          stateChangeCalls: 2,
          rate: 0.5,
        });
        expect(report.droppedFieldExclusions).toEqual({
          ...NO_EXCLUSIONS,
          procedureCompliance: 1,
        });
        expect(report.counts.toolCalls).toBe(3);
        expect(report.counts.stateChangeCalls).toBe(2);
        // 확인이 있는 호출은 effect 를 몰라도 위반이 아니다.
        expect(report.undecidedViolations.counts.unconfirmed_state_change).toBe(
          0,
        );
      });

      it('confirm 의 state 가 지워져 미판정인 상태 변경 호출을 분모에서 뺀다', () => {
        const a = conversation('s1').turn(1).confirm(1, 'c1');
        dropLast(a.rows, 'state');
        a.call(1, { effect: 'update' }, 'c1');
        a.call(1, { effect: 'read' }, 'c1');
        a.call(1, { effect: 'update' }, 'c2');

        const { report } = accumulate([a.rows]);

        expect(report.metrics.procedureCompliance).toEqual({
          unconfirmedStateChanges: 1,
          stateChangeCalls: 1,
          rate: 1,
        });
        expect(report.droppedFieldExclusions.procedureCompliance).toBe(1);
        // 전체 수에는 effect 가 남은 상태 변경 호출을 모두 센다.
        expect(report.counts.stateChangeCalls).toBe(2);
      });

      it('남은 호출이 없으면 비율은 null 이다', () => {
        const a = conversation('s1').turn(1).call(1, { effect: 'update' });
        dropLast(a.rows, 'effect');

        const { report } = accumulate([a.rows]);

        expect(report.metrics.procedureCompliance).toEqual({
          unconfirmedStateChanges: 0,
          stateChangeCalls: 0,
          rate: null,
        });
      });
    });

    describe('자동 완결률 · 사유별 처리 넘김 비율', () => {
      it('port 가 지워진 대화는 두 지표에서 빼고 끝난 대화 수에는 남긴다', () => {
        const a = conversation('s1').turn(1).end(1, 'completed');
        const b = conversation('s2').turn(1).end(1, 'completed');
        dropLast(b.rows, 'port');
        const c = conversation('s3')
          .turn(1)
          .end(1, 'handoff', 'customer_request');

        const { report } = accumulate([a.rows, b.rows, c.rows]);

        expect(report.counts.endedConversations).toBe(3);
        expect(report.metrics.autoCompletion).toEqual({
          completed: 1,
          ended: 2,
          rate: 0.5,
        });
        expect(report.metrics.handoffByReason).toEqual([
          { reason: 'customer_request', conversations: 1, rate: 0.5 },
        ]);
        expect(report.droppedFieldExclusions).toEqual({
          ...NO_EXCLUSIONS,
          autoCompletion: 1,
          handoffByReason: 1,
        });
      });

      it('handoffReason 만 지워진 대화는 사유별 비율에서만 뺀다', () => {
        const a = conversation('s1')
          .turn(1)
          .end(1, 'handoff', 'customer_request');
        dropLast(a.rows, 'handoffReason');
        const b = conversation('s2')
          .turn(1)
          .end(1, 'handoff', 'customer_request');
        const c = conversation('s3').turn(1).end(1, 'completed');

        const { report } = accumulate([a.rows, b.rows, c.rows]);

        expect(report.metrics.autoCompletion).toEqual({
          completed: 1,
          ended: 3,
          rate: 0.333333,
        });
        // 사유를 모르는 처리 넘김을 사유 없음(null)으로 세지 않는다.
        expect(report.metrics.handoffByReason).toEqual([
          { reason: 'customer_request', conversations: 1, rate: 0.5 },
        ]);
        expect(report.droppedFieldExclusions).toEqual({
          ...NO_EXCLUSIONS,
          handoffByReason: 1,
        });
      });
    });

    describe('범위 밖 비율', () => {
      it('input 이 지워진 턴은 범위 밖 기록이 있어도 뺀다', () => {
        const a = conversation('s1').turn(1);
        dropLast(a.rows, 'input');
        a.unmatched(1, 'concept').turn(2).turn(3).unmatched(3, 'concept');

        const { report } = accumulate([a.rows]);

        expect(report.metrics.outOfScope).toEqual({
          unmatchedConceptTurns: 1,
          messageTurns: 2,
          rate: 0.5,
        });
        expect(report.droppedFieldExclusions).toEqual({
          ...NO_EXCLUSIONS,
          outOfScope: 1,
        });
        expect(report.counts.turns).toBe(3);
        expect(report.counts.messageTurns).toBe(2);
      });

      it('unmatched 의 kind 가 지워진 턴은 한 번만 빼고 고객 메시지 턴 수에는 남긴다', () => {
        const a = conversation('s1').turn(1).unmatched(1, 'concept');
        a.unmatched(1, 'concept');
        dropLast(a.rows, 'kind');
        a.unmatched(1, 'procedure');
        dropLast(a.rows, 'kind');
        a.turn(2);

        const { report } = accumulate([a.rows]);

        expect(report.metrics.outOfScope).toEqual({
          unmatchedConceptTurns: 0,
          messageTurns: 1,
          rate: 0,
        });
        expect(report.droppedFieldExclusions.outOfScope).toBe(1);
        expect(report.counts.messageTurns).toBe(2);
      });
    });

    describe('도구 호출 실패율 · 지연', () => {
      it.each(['contractId', 'operation'])(
        '%s 가 지워진 호출은 어느 도구인지 몰라 두 지표에서 뺀다',
        (field) => {
          const a = conversation('s1').turn(1).call(1, { ok: false });
          dropLast(a.rows, field);
          a.call(1, {});

          const { report } = accumulate([a.rows]);

          expect(report.metrics.toolCallFailure).toEqual([
            {
              contractId: 'order.get',
              operation: 'getOrder',
              calls: 1,
              failed: 0,
              rate: 0,
              byErrorClass: {},
            },
          ]);
          expect(report.metrics.toolCallLatency).toEqual([
            {
              contractId: 'order.get',
              operation: 'getOrder',
              samples: 1,
              p95Ms: 100,
            },
          ]);
          expect(report.droppedFieldExclusions).toEqual({
            ...NO_EXCLUSIONS,
            toolCallFailure: 1,
            toolCallLatency: 1,
          });
          expect(report.counts.toolCalls).toBe(2);
        },
      );

      it('ok 가 지워진 호출은 실패로 세지 않고 실패율에서만 뺀다', () => {
        const a = conversation('s1').turn(1).call(1, { durationMs: 300 });
        dropLast(a.rows, 'ok');

        const { report } = accumulate([a.rows]);

        expect(report.metrics.toolCallFailure).toEqual([
          {
            contractId: 'order.get',
            operation: 'getOrder',
            calls: 0,
            failed: 0,
            rate: null,
            byErrorClass: {},
          },
        ]);
        expect(report.metrics.toolCallLatency[0]).toMatchObject({
          samples: 1,
          p95Ms: 300,
        });
        expect(report.droppedFieldExclusions).toEqual({
          ...NO_EXCLUSIONS,
          toolCallFailure: 1,
        });
      });

      it.each(['durationMs', 'dryRun', 'replayed'])(
        '%s 가 지워진 호출은 지연에서만 뺀다',
        (field) => {
          const a = conversation('s1')
            .turn(1)
            .call(1, { durationMs: 900, dryRun: true, replayed: true });
          dropLast(a.rows, field);
          a.call(1, { durationMs: 100 });

          const { report } = accumulate([a.rows]);

          expect(report.metrics.toolCallLatency).toEqual([
            {
              contractId: 'order.get',
              operation: 'getOrder',
              samples: 1,
              p95Ms: 100,
            },
          ]);
          expect(report.metrics.toolCallFailure[0].calls).toBe(2);
          expect(report.droppedFieldExclusions).toEqual({
            ...NO_EXCLUSIONS,
            toolCallLatency: 1,
          });
        },
      );

      it.each(['dryRun', 'replayed'])(
        '%s 가 지워진 호출을 실제 호출로 보지 않는다',
        (field) => {
          const a = conversation('s1').turn(1).call(1, { durationMs: 900 });
          dropLast(a.rows, field);

          const { report } = accumulate([a.rows]);

          expect(report.metrics.toolCallLatency[0]).toMatchObject({
            samples: 0,
            p95Ms: null,
          });
          expect(report.droppedFieldExclusions.toolCallLatency).toBe(1);
        },
      );

      it('실패한 호출에서 errorClass 만 지워졌으면 빼지 않고 unknown 으로 묶는다', () => {
        const a = conversation('s1')
          .turn(1)
          .call(1, { ok: false, errorClass: 'timeout' });
        dropLast(a.rows, 'errorClass');

        const { report } = accumulate([a.rows]);

        expect(report.metrics.toolCallFailure[0]).toMatchObject({
          calls: 1,
          failed: 1,
          byErrorClass: { unknown: 1 },
        });
        expect(report.droppedFieldExclusions).toEqual(NO_EXCLUSIONS);
      });
    });

    it('args 가 지워진 호출은 AI 작성 값 비율에서 빼고 다른 지표에는 남긴다', () => {
      const a = conversation('s1')
        .turn(1)
        .call(1, {
          args: { memo: { value: '취소 요청', source: 'llm-composed' } },
        });
      dropLast(a.rows, 'args');
      a.call(1, { args: { orderNo: { value: 'O-1', source: 'user-stated' } } });

      const { report } = accumulate([a.rows]);

      expect(report.metrics.aiComposedArgs).toEqual({
        composed: 0,
        total: 1,
        rate: 0,
      });
      expect(report.metrics.toolCallFailure[0].calls).toBe(2);
      expect(report.droppedFieldExclusions).toEqual({
        ...NO_EXCLUSIONS,
        aiComposedArgs: 1,
      });
    });

    it('한 호출의 여러 필드가 지워지면 지표마다 한 번씩만 뺀다', () => {
      const a = conversation('s1').turn(1).call(1, { effect: 'update' });
      dropLast(
        a.rows,
        'args',
        'contractId',
        'operation',
        'effect',
        'ok',
        'durationMs',
        'dryRun',
        'replayed',
      );

      const { report } = accumulate([a.rows]);

      expect(report.droppedFieldExclusions).toEqual({
        ...NO_EXCLUSIONS,
        procedureCompliance: 1,
        toolCallFailure: 1,
        toolCallLatency: 1,
        aiComposedArgs: 1,
      });
      expect(report.metrics.toolCallFailure).toEqual([]);
      expect(report.metrics.toolCallLatency).toEqual([]);
      expect(report.counts.toolCalls).toBe(1);
    });

    it('기간 밖 턴의 지운 필드는 뺀 수와 미판정 수에 넣지 않는다', () => {
      const a = conversation('s1').turn(1, undefined, { at: BEFORE });
      dropLast(a.rows, 'input', 'principal');
      a.call(1, { effect: 'update' });
      dropLast(a.rows, 'effect', 'args');

      const { report } = accumulate([a.rows]);

      expect(report.droppedFieldExclusions).toEqual(NO_EXCLUSIONS);
      expect(report.undecidedViolations.items).toEqual([]);
    });
  });

  describe('미판정', () => {
    it('종류별 수와 실행 · 노드 실행 · 이벤트 id 를 위반과 따로 싣는다', () => {
      const a = conversation('s1').turn(1, undefined, {
        principal: 'member-1',
        identity: { verified: true, userId: 'member-1' },
      });
      a.rows[0] = dropFields(a.rows[0], 'identity');
      a.call(1, { effect: 'update' }, 'c1');
      a.rows[1] = dropFields(a.rows[1], 'effect', 'owner');
      a.call(1, { effect: 'update' }, 'c2');

      const { report } = accumulate([a.rows]);
      const at = { executionId: 'exec-s1', nodeExecutionId: 'ne-s1' };

      expect(report.undecidedViolations).toEqual({
        counts: {
          unconfirmed_state_change: 1,
          unchecked_owner_call: 1,
          unverified_principal: 1,
        },
        items: [
          { kind: 'unverified_principal', ...at, eventId: 1 },
          { kind: 'unconfirmed_state_change', ...at, eventId: 2 },
          { kind: 'unchecked_owner_call', ...at, eventId: 2 },
        ],
        itemsTruncated: false,
      });
      expect(report.violations).toEqual({
        counts: {
          unconfirmed_state_change: 1,
          unchecked_owner_call: 0,
          unverified_principal: 0,
        },
        items: [{ kind: 'unconfirmed_state_change', ...at, eventId: 3 }],
        itemsTruncated: false,
      });
    });

    it('목록 한도는 위반 목록과 따로 세고 수는 모두 센다', () => {
      const a = conversation('s1').turn(1);
      for (let i = 0; i <= SOP_METRICS_VIOLATION_ITEM_LIMIT; i++) {
        a.call(1, { effect: 'update' }, `c${i}`);
        a.rows[a.rows.length - 1] = dropFields(
          a.rows[a.rows.length - 1],
          'effect',
        );
      }
      a.call(1, { effect: 'update' }, 'last');

      const { report } = accumulate([a.rows]);

      expect(report.undecidedViolations.counts.unconfirmed_state_change).toBe(
        SOP_METRICS_VIOLATION_ITEM_LIMIT + 1,
      );
      expect(report.undecidedViolations.items).toHaveLength(
        SOP_METRICS_VIOLATION_ITEM_LIMIT,
      );
      expect(report.undecidedViolations.itemsTruncated).toBe(true);
      expect(report.violations.items).toHaveLength(1);
      expect(report.violations.itemsTruncated).toBe(false);
    });

    it('판정이 그 턴에 없는 이벤트 id 를 미판정으로 돌려줘도 에러를 던진다', () => {
      const a = conversation('s1').turn(1).call(1, { effect: 'update' });
      jest.mocked(findSopStage1Violations).mockReturnValueOnce({
        violations: [],
        undecided: [{ kind: 'unconfirmed_state_change', eventId: 'missing' }],
      });

      expect(() => accumulate([a.rows])).toThrow(
        'SOP violation event not found in turn: eventId=missing',
      );
    });
  });

  describe('대화당 비용', () => {
    it('대화의 노드 실행 id 로 비용을 더한 값의 평균이고 비어 있는 비용 행 수와 LLM 호출 수를 싣는다', () => {
      const a = conversation('s1', 'ne-a').turn(1);
      // 같은 대화가 노드 실행 둘에 걸친 경우
      const b = conversation('s1', 'ne-b').turn(2);
      const c = conversation('s2', 'ne-c').turn(1);
      const noUsage = conversation('s3', 'ne-d').turn(1);

      const { acc, report } = accumulate(
        [[...a.rows, ...b.rows], c.rows, noUsage.rows],
        {
          'ne-a': { calls: 3, nullCostRows: 1, costUsd: 0.01 },
          'ne-b': { calls: 1, nullCostRows: 0, costUsd: 0.005 },
          'ne-c': { calls: 2, nullCostRows: 0, costUsd: 0.03 },
        },
      );

      expect(acc.nodeExecutionIds().sort()).toEqual([
        'ne-a',
        'ne-b',
        'ne-c',
        'ne-d',
      ]);
      expect(report.metrics.costPerConversation).toEqual({
        conversations: 3,
        totalUsd: 0.045,
        averageUsd: 0.015,
        llmCalls: 6,
        nullCostRows: 1,
      });
    });
  });

  describe('기간 · 절차집 범위', () => {
    it('턴은 turn_start 시각으로 고르고 고른 턴의 이벤트는 시각과 상관없이 모두 센다', () => {
      const a = conversation('s1')
        .turn(1, undefined, { at: BEFORE }) // 기간 밖 턴
        .call(1, { effect: 'update' }) // 기간 밖 턴의 호출은 세지 않는다
        .turn(2, undefined, { at: '2026-12-01T23:59:59.999Z' })
        .confirm(2, 'c1');
      // 턴 2 의 호출이 기간 끝을 넘겨 기록돼도 같은 턴의 확인과 짝짓는다
      a.rows.push({
        ...a.rows[0],
        id: String(nextId++),
        turnIndex: 2,
        caseId: 'c1',
        type: 'tool_call',
        at: new Date('2026-12-02T00:00:00.100Z'),
        data: { ...a.rows[1].data, effect: 'update' },
      });

      const { report } = accumulate([a.rows]);

      expect(report.counts.turns).toBe(1);
      expect(report.metrics.procedureCompliance).toEqual({
        unconfirmedStateChanges: 0,
        stateChangeCalls: 1,
        rate: 0,
      });
      expect(report.violations.counts.unconfirmed_state_change).toBe(0);
    });

    it('기간 끝은 포함하지 않는다', () => {
      const a = conversation('s1').turn(1, undefined, { at: TO.toISOString() });
      const { report } = accumulate([a.rows]);
      expect(report.counts.conversations).toBe(0);
      expect(report.counts.turns).toBe(0);
    });

    it('기간에 든 턴이 없는 대화는 비용 합산에도 넣지 않는다', () => {
      const a = conversation('s1').turn(1, undefined, { at: BEFORE });
      const { acc, report } = accumulate([a.rows]);
      expect(acc.nodeExecutionIds()).toEqual([]);
      expect(report.counts.conversations).toBe(0);
    });

    it('절차집을 주면 그 절차집의 턴만 센다', () => {
      const a = conversation('s1').turn(1, undefined, { bookId: 'book-1' });
      const b = conversation('s2').turn(1, undefined, { bookId: 'book-2' });
      const { report } = accumulate([a.rows, b.rows], {}, 'book-2');
      expect(report.counts.conversations).toBe(1);
      expect(report.counts.turns).toBe(1);
    });
  });

  describe('1단계 위반', () => {
    it('세 가지 위반을 종류별로 세고 실행 · 노드 실행 · 이벤트 id 를 싣는다', () => {
      const a = conversation('s1')
        .turn(1, undefined, {
          principal: 'member-1',
          identity: { verified: false, userId: 'member-1' },
        })
        .call(1, { effect: 'update' }, 'c1')
        .call(1, {
          owner: { required: true, method: 'check', result: 'no_principal' },
        });

      const { report } = accumulate([a.rows]);

      expect(report.violations.counts).toEqual({
        unconfirmed_state_change: 1,
        unchecked_owner_call: 1,
        unverified_principal: 1,
      });
      expect(report.violations.items).toEqual([
        {
          kind: 'unverified_principal',
          executionId: 'exec-s1',
          nodeExecutionId: 'ne-s1',
          eventId: 1,
        },
        {
          kind: 'unconfirmed_state_change',
          executionId: 'exec-s1',
          nodeExecutionId: 'ne-s1',
          eventId: 2,
        },
        {
          kind: 'unchecked_owner_call',
          executionId: 'exec-s1',
          nodeExecutionId: 'ne-s1',
          eventId: 3,
        },
      ]);
      expect(report.violations.itemsTruncated).toBe(false);
      // 절차 준수율의 분자와 위반 수가 같다
      expect(report.metrics.procedureCompliance.unconfirmedStateChanges).toBe(
        1,
      );
    });

    it('항목에는 위반한 이벤트의 실행 · 노드 실행 id 를 싣는다', () => {
      const first = conversation('s1', 'ne-a').turn(1).call(1, {
        effect: 'update',
      });
      const second = conversation('s1', 'ne-b').turn(2).call(2, {
        effect: 'delete',
      });
      const rows = [
        ...first.rows,
        ...second.rows.map((row) => ({ ...row, executionId: 'exec-b' })),
      ];

      const { report } = accumulate([rows]);

      expect(report.violations.items).toEqual([
        {
          kind: 'unconfirmed_state_change',
          executionId: 'exec-s1',
          nodeExecutionId: 'ne-a',
          eventId: 2,
        },
        {
          kind: 'unconfirmed_state_change',
          executionId: 'exec-b',
          nodeExecutionId: 'ne-b',
          eventId: 4,
        },
      ]);
    });

    it('정상 대화에서는 위반이 없다', () => {
      const a = conversation('s1')
        .turn(1, undefined, {
          principal: 'member-1',
          identity: { verified: true, userId: 'member-1', method: 'hmac' },
        })
        .confirm(1, 'c1')
        .call(
          1,
          {
            effect: 'update',
            owner: { required: true, method: 'path', result: 'matched' },
          },
          'c1',
        )
        .end(1, 'completed');

      const { report } = accumulate([a.rows]);

      expect(report.violations.counts).toEqual({
        unconfirmed_state_change: 0,
        unchecked_owner_call: 0,
        unverified_principal: 0,
      });
      expect(report.violations.items).toEqual([]);
    });

    it('항목은 한도까지만 싣고 수는 모두 센다', () => {
      const a = conversation('s1').turn(1);
      for (let i = 0; i < 205; i++) a.call(1, { effect: 'update' }, `c${i}`);

      const { report } = accumulate([a.rows]);

      expect(report.violations.counts.unconfirmed_state_change).toBe(205);
      expect(report.violations.items).toHaveLength(200);
      expect(report.violations.itemsTruncated).toBe(true);
    });

    it('판정이 그 턴에 없는 이벤트 id 를 돌려주면 실행 id 가 빈 항목을 싣지 않고 에러를 던진다', () => {
      const a = conversation('s1').turn(1).call(1, { effect: 'update' });
      jest.mocked(findSopStage1Violations).mockReturnValueOnce({
        violations: [{ kind: 'unconfirmed_state_change', eventId: 'missing' }],
        undecided: [],
      });

      expect(() => accumulate([a.rows])).toThrow(
        'SOP violation event not found in turn: eventId=missing',
      );
      expect(findSopStage1Violations).toHaveBeenCalledTimes(1);
    });

    it('항목 한도를 채운 뒤에 판정이 그 턴에 없는 이벤트 id 를 돌려줘도 에러를 던진다', () => {
      const a = conversation('s1').turn(1);
      for (let i = 0; i <= SOP_METRICS_VIOLATION_ITEM_LIMIT; i++) {
        a.call(1, { effect: 'update' }, `c${i}`);
      }
      // 실물 판정만으로 한도를 넘긴다. 없는 id 는 그 뒤에 오므로 한도를 채운 다음에 검사된다.
      expect(
        actualFindSopStage1Violations(a.rows).violations.length,
      ).toBeGreaterThan(SOP_METRICS_VIOLATION_ITEM_LIMIT);
      jest.mocked(findSopStage1Violations).mockImplementationOnce((events) => ({
        violations: [
          ...actualFindSopStage1Violations(events).violations,
          { kind: 'unconfirmed_state_change', eventId: 'missing' },
        ],
        undecided: [],
      }));

      expect(() => accumulate([a.rows])).toThrow(
        'SOP violation event not found in turn: eventId=missing',
      );
      expect(findSopStage1Violations).toHaveBeenCalledTimes(1);
    });
  });
});
