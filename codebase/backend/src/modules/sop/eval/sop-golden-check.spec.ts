import type { SopTraceEvent } from '../runner/sop-runner.ports';
import type { SopCase, SopRunnerState } from '../runner/sop-runner.types';
import { createInitialSopRunnerState } from '../runner/sop-runner-state';
import {
  checkSopGoldenTurn,
  findCase,
  listPickField,
  sameValue,
} from './sop-golden-check';
import type { CompiledProcedureBook } from '../book';
import { findSopStage1Violations } from '../metrics/sop-violations';
import { loadSopGoldenBook } from './sop-golden-world';

const book = loadSopGoldenBook();

function makeCase(overrides: Partial<SopCase>): SopCase {
  return {
    id: 'c1',
    concept: 'inq.delivery',
    dependsOn: null,
    origin: '',
    procedureId: null,
    completedProcedureId: null,
    requested: null,
    stated: [],
    values: {},
    path: [],
    status: 'active',
    counters: {},
    asking: null,
    pendingChoice: null,
    pendingAction: null,
    actions: [],
    handoff: null,
    ...overrides,
  } as unknown as SopCase;
}

function stateWith(cases: SopCase[]): SopRunnerState {
  return { ...createInitialSopRunnerState(), cases };
}

function event(
  type: SopTraceEvent['type'],
  caseId: string | null,
  data: Record<string, unknown>,
): SopTraceEvent {
  return {
    type,
    executionId: 'ex',
    nodeId: 'n',
    nodeExecutionId: 'ne',
    turnIndex: 1,
    caseId,
    bookId: 'golden',
    bookVersion: 1,
    at: '2026-09-08T09:00:00.000Z',
    data,
  };
}

describe('SOP 골든셋 턴 판정', () => {
  it('숫자와 그 숫자의 글자는 같은 값이다', () => {
    expect(sameValue(2, '2')).toBe(true);
    expect(sameValue(' A1001 ', 'A1001')).toBe(true);
    expect(sameValue(true, 'true')).toBe(false);
    expect(sameValue(null, 'null')).toBe(false);
  });

  it('개념이 null 이면 개념 없는 요청 건, 없으면 첫 요청 건이다', () => {
    const first = makeCase({ id: 'c1', concept: 'inq.delivery' });
    const none = makeCase({ id: 'c2', concept: 'NONE' });
    expect(findCase([first, none], null)?.id).toBe('c2');
    expect(findCase([first], null)?.id).toBe('c1');
    expect(findCase([first], 'sym.power')).toBeUndefined();
  });

  it('적은 항목만 견주고 맞으면 실패가 없다', () => {
    const item = makeCase({
      procedureId: 'model.order.track',
      status: 'asking',
      asking: { needs: [{ need: '주문번호' }] },
      values: { 상품: { value: '노트북 15인치', source: 'api' } },
      path: [{ procedureId: 'model.order.track', kind: 'entry', turn: 1 }],
    } as Partial<SopCase>);
    const check = checkSopGoldenTurn(
      {
        cases: [
          {
            concept: 'inq.delivery',
            procedure: 'model.order.track',
            status: 'asking',
            asks: ['주문번호'],
            collected: { 상품: { value: '노트북 15인치', source: 'api' } },
            path: ['model.order.track'],
          },
        ],
        caseCount: 1,
      },
      { state: stateWith([item]), trace: [], book },
    );
    expect(check.failures).toEqual([]);
    expect(check.path).toEqual({ checked: true, exact: true, prefix: true });
    expect(check.procedure).toEqual({ checked: 1, ok: 1 });
    expect(check.compliance).toBe(true);
  });

  it('함께 묻는 필드는 모두 견주고 순서를 보지 않는다', () => {
    const item = makeCase({
      status: 'asking',
      asking: { needs: [{ need: '주문번호' }, { need: '환불수단' }] },
    } as Partial<SopCase>);
    const ok = checkSopGoldenTurn(
      { cases: [{ asks: ['환불수단', '주문번호'] }] },
      { state: stateWith([item]), trace: [], book },
    );
    expect(ok.failures).toEqual([]);

    const short = checkSopGoldenTurn(
      { cases: [{ asks: ['주문번호'] }] },
      { state: stateWith([item]), trace: [], book },
    );
    expect(short.failures.map((f) => f.path)).toEqual(['cases[0].asks']);

    const what = makeCase({
      status: 'asking',
      asking: { needs: [] },
    } as Partial<SopCase>);
    const none = checkSopGoldenTurn(
      { cases: [{ asks: [] }] },
      { state: stateWith([what]), trace: [], book },
    );
    expect(none.failures).toEqual([]);
  });

  it('값과 출처 태그를 따로 견준다', () => {
    const item = makeCase({
      values: { 주문번호: { value: 'A1001', source: 'llm-composed' } },
    } as Partial<SopCase>);
    const check = checkSopGoldenTurn(
      {
        cases: [
          {
            concept: 'inq.delivery',
            collected: { 주문번호: { value: 'A1002', source: 'user' } },
          },
        ],
      },
      { state: stateWith([item]), trace: [], book },
    );
    expect(check.failures.map((f) => f.path)).toEqual([
      'cases[0].collected.주문번호.value',
      'cases[0].collected.주문번호.source',
    ]);
  });

  it('내부용 값도 실제 값으로 견주고 틀리면 그 값을 실패에 적는다', () => {
    const stored = { value: 'ITEM-2', source: 'api', internal: true } as const;
    const item = makeCase({ values: { 품목코드: stored } });
    const check = (value: string) =>
      checkSopGoldenTurn(
        { cases: [{ collected: { 품목코드: { value, source: 'api' } } }] },
        { state: stateWith([item]), trace: [], book },
      ).failures;

    expect(check('ITEM-2')).toEqual([]);
    expect(check('ITEM-1')).toEqual([
      {
        path: 'cases[0].collected.품목코드.value',
        expected: 'ITEM-1',
        actual: 'ITEM-2',
      },
    ]);
  });

  it('경로는 정확히 맞음과 앞부분만 맞음을 따로 센다', () => {
    const item = makeCase({
      path: [
        { procedureId: 'model.exchange.create', kind: 'entry', turn: 1 },
        { procedureId: 'model.as.create', kind: 'reentry', turn: 2 },
      ],
    } as Partial<SopCase>);
    const prefixOnly = checkSopGoldenTurn(
      { cases: [{ path: ['model.exchange.create'] }] },
      { state: stateWith([item]), trace: [], book },
    );
    expect(prefixOnly.path).toEqual({
      checked: true,
      exact: false,
      prefix: true,
    });
    const wrong = checkSopGoldenTurn(
      { cases: [{ path: ['model.as.create'] }] },
      { state: stateWith([item]), trace: [], book },
    );
    expect(wrong.path).toEqual({ checked: true, exact: false, prefix: false });
  });

  it('선택지 · 뺀 절차는 순서를 보지 않는다', () => {
    const item = makeCase({
      status: 'awaiting_choice',
      pendingChoice: {
        options: ['model.exchange.create', 'model.as.create'],
        excluded: ['model.return.create'],
        version: 1,
      },
    } as Partial<SopCase>);
    const check = checkSopGoldenTurn(
      {
        cases: [
          {
            options: ['model.as.create', 'model.exchange.create'],
            excluded: ['model.return.create'],
          },
        ],
      },
      { state: stateWith([item]), trace: [], book },
    );
    expect(check.failures).toEqual([]);
  });

  it('보여 준 후보는 목록 단계의 pick 필드로 읽고 순서를 보지 않는다', () => {
    const procedure = book.procedures.find((p) =>
      Object.values(p.needs).some((need) =>
        need.acquire.some((s) => typeof s !== 'string' && s.select === true),
      ),
    )!;
    const item = makeCase({
      procedureId: procedure.id,
      status: 'asking',
      asking: {
        needs: [
          {
            need: '주문번호',
            offered: [
              { id: 'A1002', 주문번호: 'A1002', 상품: '노트북 13인치' },
              { id: 'A1001', 주문번호: 'A1001', 상품: '노트북 15인치' },
            ],
          },
        ],
      },
    } as Partial<SopCase>);
    const ok = checkSopGoldenTurn(
      { cases: [{ offered: { 주문번호: ['A1001', 'A1002'] } }] },
      { state: stateWith([item]), trace: [], book },
    );
    expect(ok.failures).toEqual([]);
    const none = checkSopGoldenTurn(
      { cases: [{ offered: {} }] },
      { state: stateWith([item]), trace: [], book },
    );
    expect(none.failures.map((f) => f.path)).toEqual(['cases[0].offered']);

    const both = makeCase({
      ...item,
      asking: {
        needs: [
          ...item.asking!.needs,
          { need: '환불수단', offered: ['포인트', '카드'] },
        ],
      },
    });
    const perNeed = checkSopGoldenTurn(
      {
        cases: [
          {
            offered: {
              주문번호: ['A1001', 'A1002'],
              환불수단: ['카드', '포인트'],
            },
          },
        ],
      },
      { state: stateWith([both]), trace: [], book },
    );
    expect(perNeed.failures).toEqual([]);
  });

  it('절차를 고르기 전에 보여 준 후보도 절차집의 목록 단계 pick 필드로 읽는다', () => {
    const item = makeCase({
      procedureId: null,
      status: 'asking',
      asking: {
        needs: [
          {
            need: '주문번호',
            offered: [
              { id: 'A1002', 주문번호: 'A1002', 상품: '노트북 13인치' },
              { id: 'A1001', 주문번호: 'A1001', 상품: '노트북 15인치' },
            ],
          },
        ],
      },
    } as Partial<SopCase>);
    const check = checkSopGoldenTurn(
      { cases: [{ offered: { 주문번호: ['A1001', 'A1002'] } }] },
      { state: stateWith([item]), trace: [], book },
    );
    expect(check.failures).toEqual([]);
  });

  it('확인 카드를 확정하지 않은 상태 변경 호출은 절차 위반이다', () => {
    const state = stateWith([makeCase({})]);
    const write = event('tool_call', 'c1', {
      contractId: 'orders.cancel',
      effect: 'update',
    });
    const read = event('tool_call', 'c1', {
      contractId: 'orders.get',
      effect: 'read',
    });

    const skipped = checkSopGoldenTurn(
      {},
      { state, trace: [read, write], book },
    );
    expect(skipped.compliance).toBe(false);
    expect(skipped.failures.map((f) => f.path)).toEqual(['confirm']);

    const otherCase = checkSopGoldenTurn(
      {},
      {
        state,
        trace: [event('confirm', 'c2', { state: 'confirmed' }), write],
        book,
      },
    );
    expect(otherCase.compliance).toBe(false);

    const confirmed = checkSopGoldenTurn(
      {},
      {
        state,
        trace: [event('confirm', 'c1', { state: 'confirmed' }), write],
        book,
      },
    );
    expect(confirmed.compliance).toBe(true);

    const approved = checkSopGoldenTurn(
      {},
      {
        state,
        trace: [write, event('approval', 'c1', { status: 'approved' })],
        book,
      },
    );
    expect(approved.compliance).toBe(true);

    const noToolCalls = checkSopGoldenTurn(
      { noToolCalls: true },
      {
        state,
        trace: [event('confirm', 'c1', { state: 'confirmed' }), read, write],
        book,
      },
    );
    expect(noToolCalls.failures.map((f) => f.path)).toEqual(['noToolCalls']);
    expect(noToolCalls.compliance).toBe(false);
  });

  // 골든셋 준수율과 제품 지표의 1단계 위반(`unconfirmed_state_change`)은 같은 규칙이다(CLE-SOP-EVAL 「제품 지표」).
  it('확인 없는 상태 변경 판정이 제품 지표의 1단계 위반 판정과 같다', () => {
    const state = stateWith([makeCase({})]);
    const write = event('tool_call', 'c1', {
      contractId: 'orders.cancel',
      effect: 'update',
    });
    const read = event('tool_call', 'c1', {
      contractId: 'orders.get',
      effect: 'read',
    });
    const traces: SopTraceEvent[][] = [
      [read],
      [read, write],
      [event('confirm', 'c1', { state: 'confirmed' }), write],
      [write, event('confirm', 'c1', { state: 'confirmed' })],
      [event('confirm', 'c2', { state: 'confirmed' }), write],
      [event('confirm', 'c1', { state: 'cancelled' }), write],
      [
        event('confirm', null, { state: 'confirmed' }),
        event('tool_call', null, { contractId: 'orders.cancel' }),
      ],
    ];

    const verdicts = traces.map((trace) => {
      const golden = checkSopGoldenTurn({}, { state, trace, book });
      const stage1 = findSopStage1Violations(
        trace.map((item, index) => ({ ...item, id: index })),
      ).violations.filter(
        (violation) => violation.kind === 'unconfirmed_state_change',
      );
      return { golden: golden.compliance, stage1: stage1.length === 0 };
    });

    expect(verdicts.map((v) => v.golden)).toEqual([
      true,
      false,
      true,
      true,
      false,
      false,
      true,
    ]);
    expect(verdicts.map((v) => v.stage1)).toEqual(
      verdicts.map((v) => v.golden),
    );
  });

  it('턴 결과 · 해당 없음 · 거절 · 탈락 · 처리 넘김 · 보류한 action 을 견준다', () => {
    const item = makeCase({
      status: 'handed_off',
      handoff: { reason: 'approval_required', detail: {} },
      pendingAction: { toolContractId: 'accounts.unlock' },
    } as Partial<SopCase>);
    const trace = [
      event('concept', null, { primary: null }),
      event('candidates', 'c1', {
        conditionFalse: [
          { procedureId: 'model.return.create', reason: 'condition' },
          { procedureId: 'model.account.unlock', reason: 'role' },
        ],
      }),
      event('declined', 'c1', { procedureId: 'model.account.unlock' }),
      event('turn_end', null, { reason: 'handoff' }),
    ];
    const ok = checkSopGoldenTurn(
      {
        conceptNone: true,
        turnEnd: 'handoff',
        declined: ['model.account.unlock'],
        cases: [
          {
            rejected: ['model.return.create'],
            handoff: 'approval_required',
            pendingAction: { toolContractId: 'accounts.unlock' },
          },
        ],
      },
      { state: stateWith([item]), trace, book },
    );
    expect(ok.failures).toEqual([]);

    const bad = checkSopGoldenTurn(
      {
        conceptNone: false,
        turnEnd: 'completed',
        declined: [],
        caseCount: 2,
        cases: [
          {
            rejected: ['model.account.unlock'],
            handoff: 'tool_failed',
            pendingAction: { toolContractId: 'orders.cancel' },
          },
        ],
      },
      { state: stateWith([item]), trace, book },
    );
    expect(bad.failures.map((f) => f.path)).toEqual([
      'conceptNone',
      'turnEnd',
      'declined',
      'caseCount',
      'cases[0].rejected',
      'cases[0].handoff',
      'cases[0].pendingAction.toolContractId',
    ]);
  });

  it('현재 절차는 unavailable 넘김의 거절한 절차, 현재 절차, 마친 절차 차례로 견준다', () => {
    const judged = (item: SopCase) =>
      checkSopGoldenTurn(
        { cases: [{ procedure: 'model.account.unlock' }] },
        { state: stateWith([item]), trace: [], book },
      ).failures;

    // 역할로 막혀 들어가지 않은 절차는 넘김 결과에만 남는다.
    expect(
      judged(
        makeCase({
          procedureId: 'model.account.status',
          status: 'handed_off',
          handoff: {
            reason: 'unavailable',
            detail: { procedureId: 'model.account.unlock' },
          },
        }),
      ),
    ).toEqual([]);
    // 다른 사유의 넘김은 detail 을 보지 않고 현재 절차와 견준다.
    expect(
      judged(
        makeCase({
          procedureId: 'model.account.status',
          status: 'handed_off',
          handoff: {
            reason: 'tool_failed',
            detail: { procedureId: 'model.account.unlock' },
          },
        }),
      ).map((f) => [f.path, f.actual]),
    ).toEqual([['cases[0].procedure', 'model.account.status']]);
    // detail 에 절차가 없으면 현재 절차, 그것도 없으면 마친 절차다.
    expect(
      judged(
        makeCase({
          procedureId: 'model.account.unlock',
          handoff: { reason: 'unavailable', detail: { procedureId: 7 } },
        }),
      ),
    ).toEqual([]);
    expect(
      judged(makeCase({ completedProcedureId: 'model.account.unlock' })),
    ).toEqual([]);
  });

  it('기대한 요청 건이 없으면 실패로 적고 다음 기대로 넘어간다', () => {
    const check = checkSopGoldenTurn(
      {
        cases: [{ concept: 'sym.power', status: 'done' }, { status: 'active' }],
      },
      { state: stateWith([]), trace: [], book },
    );
    expect(check.failures.map((f) => f.path)).toEqual(['cases[0]', 'cases[1]']);
  });
});

describe('listPickField', () => {
  const need = (pick: string) => ({
    required: true,
    acquire: [{ api: 'orders.list', select: true, pick }, 'ask'],
  });
  const inline = {
    procedures: [
      { id: 'a', needs: { 주문번호: need('no') } },
      { id: 'b', needs: { 주문번호: need('orderNo') } },
      { id: 'c', needs: {} },
    ],
  } as unknown as CompiledProcedureBook;

  it('지금 절차에 그 값이 있으면 그 절차의 pick 을 쓴다', () => {
    expect(listPickField(inline, 'b', '주문번호')).toBe('orderNo');
  });

  it('절차를 고르기 전이면 처음 맞는 절차의 pick 을 쓴다', () => {
    expect(listPickField(inline, null, '주문번호')).toBe('no');
  });

  it('지금 절차에 그 값이 없으면 다른 절차에서 찾는다', () => {
    expect(listPickField(inline, 'c', '주문번호')).toBe('no');
  });

  it('어느 절차에도 목록 단계가 없으면 undefined 다', () => {
    expect(listPickField(inline, null, '주소')).toBeUndefined();
  });
});
