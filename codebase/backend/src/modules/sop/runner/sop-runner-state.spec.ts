import {
  createInitialSopRunnerState,
  readSopRunnerState,
  serializeSopRunnerState,
  SOP_RUNNER_STATE_VERSION,
  toJsonValue,
} from './sop-runner-state';
import type { SopCase, SopRunnerState } from './sop-runner.types';
import { rawValue } from './sop-values';

function sampleCase(): SopCase {
  return {
    id: 'c1',
    concept: 'order',
    dependsOn: null,
    origin: { turn: 1, text: '주문 A1001 반품할래요' },
    procedureId: 'return_request',
    completedProcedureId: null,
    requested: null,
    stated: 'return_request',
    values: {
      주문번호: {
        value: 'A1001',
        source: 'user',
        evidence: { start: 3, end: 8 },
      },
      사유: { value: '불량', source: 'llm-composed', needsReview: true },
    },
    path: [{ procedureId: 'return_request', kind: 'entry', turn: 1 }],
    status: 'awaiting_confirm',
    counters: { reentries: 0, reasks: { 사유: 1 }, retries: 0, actionSeq: 1 },
    asking: null,
    pendingChoice: null,
    pendingAction: {
      id: 'a1',
      procedureId: 'return_request',
      toolContractId: 'return_create',
      effect: 'create',
      params: {
        order_id: {
          value: 'A1001',
          source: 'user',
          label: 'order_id',
          aiGenerated: false,
          needsReview: false,
        },
      },
      level: 'confirm',
      raisedBy: null,
      version: 3,
      checks: [],
      summary: '반품 접수',
      summaryMissing: false,
      targetKey: ['A1001'],
    },
    actions: [],
    handoff: null,
  };
}

function sampleState(): SopRunnerState {
  return {
    lastVersion: 3,
    cases: [sampleCase()],
    locks: [{ classId: 'order', value: 'A1001', caseId: 'c1' }],
    counters: { turns: 2, sessionLlmCalls: 7, caseSeq: 1 },
    history: [
      { role: 'customer', text: '주문 A1001 반품할래요' },
      { role: 'agent', text: '확인해 주세요' },
    ],
    pendingInput: 'confirmation',
  };
}

const ALLOWED_STATE_KEYS = [
  'cases',
  'counters',
  'history',
  'lastVersion',
  'locks',
  'pendingInput',
];

/** 저장하지 않는 것(`CLE-SOP-TURN-RESIL` 「저장하지 않는 것」)을 흉내 낸 필드 */
const FORBIDDEN = {
  executionId: 'exec-1',
  nodeExecutionId: 'ne-1',
  workflowId: 'wf-1',
  workspaceId: 'ws-1',
  nodeId: 'node-1',
  principal: { userId: 'm_1029', source: null },
  connections: { cafe24: { integrationId: 'int-1', fromExpression: false } },
  model: { configId: 'llm-1' },
  book: { procedures: [] },
  embeddings: { concepts: { order: [0.1, 0.2] } },
};

function collectKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    value.forEach((item) => collectKeys(item, out));
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      out.add(key);
      collectKeys(item, out);
    }
  }
  return out;
}

describe('runner 상태', () => {
  it('상태 형식 버전은 1 이다', () => {
    expect(SOP_RUNNER_STATE_VERSION).toBe(1);
  });

  it('처음 상태는 비어 있고 허용 목록을 그대로 통과한다', () => {
    const initial = createInitialSopRunnerState();
    expect(initial).toEqual({
      lastVersion: null,
      cases: [],
      locks: [],
      counters: { turns: 0, sessionLlmCalls: 0, caseSeq: 0 },
      history: [],
      pendingInput: null,
    });
    expect(serializeSopRunnerState(initial)).toEqual(initial);
  });

  it('허용 목록의 필드는 바꾸지 않고 옮긴다', () => {
    const state = sampleState();
    expect(serializeSopRunnerState(state)).toEqual(state);
  });

  it('asking 은 되묻는 값 목록으로 쓰고 읽는다', () => {
    const state = sampleState();
    state.cases[0].asking = {
      needs: [
        { need: '주문번호', offered: [{ id: 'A1001' }] },
        { need: '환불수단' },
      ],
    };
    const serialized = serializeSopRunnerState(state);
    expect(serialized.cases[0].asking).toEqual(state.cases[0].asking);
    expect(
      readSopRunnerState(toJsonValue(serialized))?.cases[0].asking,
    ).toEqual(state.cases[0].asking);
  });

  it('재개 체크포인트의 옛 asking(값 하나와 목록 하나)은 값 하나짜리 목록으로 읽는다', () => {
    const raw = toJsonValue(sampleState()) as {
      cases: Record<string, unknown>[];
    };
    raw.cases[0].asking = { need: '주문번호', offered: [{ id: 'A1001' }] };
    expect(readSopRunnerState(raw)?.cases[0].asking).toEqual({
      needs: [{ need: '주문번호', offered: [{ id: 'A1001' }] }],
    });

    raw.cases[0].asking = { need: '주문번호' };
    expect(readSopRunnerState(raw)?.cases[0].asking).toEqual({
      needs: [{ need: '주문번호' }],
    });

    raw.cases[0].asking = { need: null };
    expect(readSopRunnerState(raw)?.cases[0].asking).toEqual({ needs: [] });
  });

  it('담당자의 결정을 기다리는 요청 건과 결정 턴 수를 그대로 쓰고 읽는다', () => {
    const state = sampleState();
    state.counters.approvalTurns = 2;
    state.cases[0].status = 'awaiting_approval';
    state.cases[0].approval = {
      approvalRequestId: '603768a7-f7d0-5041-a999-94b4ff505806',
      status: 'pending',
      requestedAt: '2026-12-10T00:00:00.000Z',
      decidedAt: null,
    };
    expect(readSopRunnerState(serializeSopRunnerState(state))).toEqual(state);

    state.cases[0].status = 'idle';
    state.cases[0].approval = {
      ...state.cases[0].approval,
      status: 'approved',
      decidedAt: '2026-12-10T01:00:00.000Z',
      result: 'executed',
    };
    expect(readSopRunnerState(serializeSopRunnerState(state))).toEqual(state);
  });

  it('승인 필드가 없는 옛 상태도 그대로 읽힌다', () => {
    const state = sampleState();
    expect(state.cases[0]).not.toHaveProperty('approval');
    expect(state.counters).not.toHaveProperty('approvalTurns');
    expect(readSopRunnerState(state)).toEqual(state);
  });

  it('승인 요청의 상태나 처리 결과가 목록에 없으면 상태 전체를 읽지 않는다', () => {
    for (const change of [{ status: 'held' }, { result: 'done' }]) {
      const state = JSON.parse(JSON.stringify(sampleState())) as {
        cases: Record<string, unknown>[];
      };
      state.cases[0].approval = {
        approvalRequestId: 'r1',
        status: 'approved',
        requestedAt: '2026-12-10T00:00:00.000Z',
        decidedAt: null,
        ...change,
      };
      expect(readSopRunnerState(state)).toBeNull();
    }
  });

  it('최상위 키는 허용 목록 여섯 개뿐이다', () => {
    const polluted = { ...sampleState(), ...FORBIDDEN } as SopRunnerState;
    const serialized = serializeSopRunnerState(polluted);
    expect(Object.keys(serialized).sort()).toEqual(ALLOWED_STATE_KEYS);
  });

  it('요청 건 · 보류 action · 잠금 · 기록 안에 끼운 식별 필드 · principal · 연결 · 절차집도 빠진다', () => {
    const state = sampleState();
    const polluted = {
      ...state,
      counters: { ...state.counters, ...FORBIDDEN },
      cases: state.cases.map((item) => ({
        ...item,
        ...FORBIDDEN,
        origin: { ...item.origin, ...FORBIDDEN },
        counters: { ...item.counters, ...FORBIDDEN },
        values: Object.fromEntries(
          Object.entries(item.values).map(([name, value]) => [
            name,
            { ...value, ...FORBIDDEN },
          ]),
        ),
        path: item.path.map((step) => ({ ...step, ...FORBIDDEN })),
        pendingAction: {
          ...item.pendingAction!,
          ...FORBIDDEN,
          params: Object.fromEntries(
            Object.entries(item.pendingAction!.params).map(([name, param]) => [
              name,
              { ...param, ...FORBIDDEN },
            ]),
          ),
        },
      })),
      locks: state.locks.map((lock) => ({ ...lock, ...FORBIDDEN })),
      history: state.history.map((entry) => ({ ...entry, ...FORBIDDEN })),
    } as unknown as SopRunnerState;

    const serialized = serializeSopRunnerState(polluted);
    const keys = collectKeys(serialized);
    for (const forbidden of Object.keys(FORBIDDEN)) {
      // '주문번호' 같은 필요 값 이름은 값 목록의 키라 남는다. 금지 필드 이름은 어디에도 없어야 한다.
      expect(keys.has(forbidden)).toBe(false);
    }
    expect(serialized).toEqual(state);
  });

  it('값 자리는 JSON 값만 남기고 원본과 공유하지 않는다', () => {
    const state = sampleState();
    const nested = { rows: [{ id: 1 }] };
    state.cases[0].values.목록 = { value: nested, source: 'api' };
    state.cases[0].values.함수 = {
      value: { fn: () => 1, at: new Date('2026-12-06T00:00:00Z') },
      source: 'api',
    };
    const serialized = serializeSopRunnerState(state);
    expect(rawValue(serialized.cases[0].values.목록)).toEqual(nested);
    expect(rawValue(serialized.cases[0].values.목록)).not.toBe(nested);
    expect(rawValue(serialized.cases[0].values.함수)).toEqual({
      at: '2026-12-06T00:00:00.000Z',
    });
  });

  it('체크포인트 값을 읽고 형식이 맞지 않으면 null 이다', () => {
    const raw = JSON.parse(JSON.stringify(sampleState())) as unknown;
    expect(readSopRunnerState(raw)).toEqual(sampleState());
    expect(readSopRunnerState(null)).toBeNull();
    expect(readSopRunnerState({ cases: [] })).toBeNull();
    expect(
      readSopRunnerState({ ...sampleState(), pendingInput: 'phone' }),
    ).toBeNull();
  });
});

describe('pickedRow 읽기', () => {
  function rawWithPicked(pickedRow?: unknown) {
    const raw = JSON.parse(JSON.stringify(sampleState())) as {
      cases: Array<{ values: Record<string, Record<string, unknown>> }>;
    };
    if (pickedRow !== undefined) {
      raw.cases[0].values['주문번호'].pickedRow = pickedRow;
    }
    return raw;
  }

  it('pickedRow 가 없는 옛 상태도 그대로 읽힌다', () => {
    const read = readSopRunnerState(rawWithPicked());
    expect(read).toEqual(sampleState());
    expect(read?.cases[0].values['주문번호']).not.toHaveProperty('pickedRow');
  });

  it('올바른 pickedRow 는 읽은 뒤에도 남는다', () => {
    const read = readSopRunnerState(rawWithPicked({ name: '양말', qty: 2 }));
    expect(read?.cases[0].values['주문번호']).toHaveProperty('pickedRow', {
      name: '양말',
      qty: 2,
    });
  });

  it('pickedRow 가 객체가 아니면 검증이 실패해 상태 전체를 읽지 않는다', () => {
    expect(readSopRunnerState(rawWithPicked('양말'))).toBeNull();
    expect(readSopRunnerState(rawWithPicked([1, 2]))).toBeNull();
    expect(readSopRunnerState(rawWithPicked(null))).toBeNull();
  });
});

describe('toJsonValue', () => {
  it('유한하지 않은 수는 null, 배열 안의 undefined 는 null 이다', () => {
    expect(toJsonValue([1, Number.NaN, undefined, 'a'])).toEqual([
      1,
      null,
      null,
      'a',
    ]);
  });

  it('순환 참조는 null 로 끊고 __proto__ 키도 자기 속성으로 남긴다', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(toJsonValue(cyclic)).toEqual({ a: 1, self: null });

    const tricky = JSON.parse('{"__proto__": {"x": 1}}') as unknown;
    const copied = toJsonValue(tricky) as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(copied, '__proto__')).toBe(
      true,
    );
    expect(Object.getPrototypeOf(copied)).toBe(Object.prototype);
  });
});
