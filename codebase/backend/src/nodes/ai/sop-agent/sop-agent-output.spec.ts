import {
  createInitialSopRunnerState,
  type SopCase,
  type SopPendingAction,
} from '../../../modules/sop/runner';
import { buildSopAgentConfigEcho, buildResult } from './sop-agent-output';
import { sopAgentNodeConfigSchema } from './sop-agent.schema';
import { readSettings } from './sop-agent-state';

describe('buildSopAgentConfigEcho', () => {
  it('한도가 비정상이면 실제 동작(readSettings)과 같은 기본값을 에코한다', () => {
    const raw = {
      maxTurns: -1,
      maxTransitionsPerTurn: 'x',
      toolTimeoutSec: 1.5,
    };
    const echo = buildSopAgentConfigEcho(raw);
    const settings = readSettings(raw);
    expect(echo.maxTurns).toBe(settings.maxTurns);
    expect(echo.maxTransitionsPerTurn).toBe(settings.maxTransitionsPerTurn);
    expect(echo.toolTimeoutSec).toBe(settings.toolTimeoutSec);
    expect(echo.maxTurns).toBe(30);
  });

  it('올바른 한도는 그대로 에코한다', () => {
    const echo = buildSopAgentConfigEcho({ maxTurns: 5 });
    expect(echo.maxTurns).toBe(5);
  });

  it.each([
    ['적지 않으면', {}, 0.7],
    ['0 이면', { ragThreshold: 0 }, 0],
    ['1 이면', { ragThreshold: 1 }, 1],
    ['숫자가 아니면', { ragThreshold: '0.2' }, 0.7],
    ['범위를 벗어나면', { ragThreshold: 1.2 }, 0.7],
  ])('점수 하한을 %s 실제 동작과 같은 값을 에코한다', (_, raw, expected) => {
    expect(buildSopAgentConfigEcho(raw).ragThreshold).toBe(expected);
    expect(readSettings(raw).ragThreshold).toBe(expected);
  });

  it('고르지 않은 지식 저장소는 키만 두고 값을 비운다', () => {
    expect(buildSopAgentConfigEcho({ knowledgeBaseId: 'kb-1' })).toMatchObject({
      knowledgeBaseId: 'kb-1',
    });
    expect(buildSopAgentConfigEcho({ knowledgeBaseId: '' })).toHaveProperty(
      'knowledgeBaseId',
      undefined,
    );
  });

  it.each([
    ['설정이 비어 있어도', {}],
    ['일부만 적혀 있어도', { procedureBookId: 'book-1', maxTurns: 5 }],
  ])('%s 스키마 필드를 모두 싣는다', (_, raw) => {
    expect(Object.keys(buildSopAgentConfigEcho(raw)).sort()).toEqual(
      Object.keys(sopAgentNodeConfigSchema.shape).sort(),
    );
  });

  it('필드마다 자기 원본 값을 싣는다', () => {
    const raw = {
      ...Object.fromEntries(
        Object.keys(sopAgentNodeConfigSchema.shape).map((key) => [
          key,
          `raw ${key}`,
        ]),
      ),
      // 읽는 규칙이 있는 필드는 기본값과 다른 올바른 값
      ragThreshold: 0.35,
      maxTransitionsPerTurn: 3,
      maxTurns: 7,
      toolTimeoutSec: 11,
      outOfScopePort: true,
      carryOverMessage: false,
      approvalAction: 'wait',
      approvalTimeoutHours: 5,
      approverRole: 'admin',
    };

    expect(buildSopAgentConfigEcho(raw)).toStrictEqual(raw);
  });

  it('스키마에 없는 값은 싣지 않는다', () => {
    expect(buildSopAgentConfigEcho({ apiKey: 'sk-secret' })).not.toHaveProperty(
      'apiKey',
    );
  });
});

describe('승인 처리 설정 (CLE-SOP-APPROVAL 「노드 설정」)', () => {
  it('저장된 값이 없으면 넘기기 · 24시간 · 편집자 이상으로 읽고 에코는 값을 비운다', () => {
    expect(readSettings({})).toMatchObject({
      approvalAction: 'handoff',
      approvalWait: { timeoutHours: 24, approverRole: 'editor' },
    });
    const echo = buildSopAgentConfigEcho({});
    for (const key of [
      'approvalAction',
      'approvalTimeoutHours',
      'approverRole',
    ]) {
      expect(echo).toHaveProperty(key, undefined);
    }
  });

  it('적힌 값을 그대로 읽고 에코한다', () => {
    const raw = {
      approvalAction: 'wait',
      approvalTimeoutHours: 2,
      approverRole: 'admin',
    };
    expect(readSettings(raw)).toMatchObject({
      approvalAction: 'wait',
      approvalWait: { timeoutHours: 2, approverRole: 'admin' },
    });
    expect(buildSopAgentConfigEcho(raw)).toMatchObject(raw);
  });

  it.each([
    [{ approvalAction: 'WAIT' }, { approvalAction: 'handoff' }],
    [{ approvalTimeoutHours: 73 }, { approvalTimeoutHours: 24 }],
    [{ approvalTimeoutHours: 0 }, { approvalTimeoutHours: 24 }],
    [{ approverRole: 'viewer' }, { approverRole: 'editor' }],
  ])('정한 값이 아니면 실제로 쓰는 기본값을 에코한다: %p', (raw, expected) => {
    expect(buildSopAgentConfigEcho(raw)).toMatchObject(expected);
  });
});

// 근거: [출력과 절차 추적 「설정 에코」](CLE-NODE-SOP-OUTPUT)
describe('buildSopAgentConfigEcho 의 workflows', () => {
  it('고른 값을 저장한 모양 그대로 에코한다', () => {
    const workflows = { '교환 접수': 'wf-1', '옛 이름표': null };
    expect(buildSopAgentConfigEcho({ workflows }).workflows).toEqual(workflows);
  });

  it('설정하지 않았어도 키를 싣는다', () => {
    const echo = buildSopAgentConfigEcho({});
    expect(Object.keys(echo)).toContain('workflows');
    expect(echo.workflows).toBeUndefined();
  });
});

describe('readSettings 의 workflows', () => {
  it('문자열 값만 남긴다', () => {
    expect(
      readSettings({
        workflows: { '교환 접수': 'wf-1', '고르지 않음': null, 숫자: 3 },
      }).workflows,
    ).toEqual({ '교환 접수': 'wf-1' });
  });

  it.each([undefined, null, 'x', 3, ['wf-1']])(
    '객체가 아닌 %p 는 빈 맵이다',
    (workflows) => {
      expect(readSettings({ workflows }).workflows).toEqual({});
    },
  );
});

describe('buildResult 의 내부용 값', () => {
  // 내부용 값의 타입에는 `value` 가 없다. 상태에 저장된 모양대로 적으려고 타입을 붙이지 않은 변수로 둔다.
  const storedCode = {
    value: 'ITEM-2',
    source: 'api' as const,
    internal: true as const,
    pickedRow: { name: '양말', qty: 2 },
  };
  const storedCodeParam = {
    ...storedCode,
    label: 'itemCode',
    aiGenerated: false,
    needsReview: false,
  };
  const values: SopCase['values'] = {
    주문번호: { value: 'A100', source: 'user' },
    품목코드: storedCode,
  };
  const pendingAction: SopPendingAction = {
    id: 'a1',
    procedureId: 'cancel',
    toolContractId: 'orders.cancel',
    effect: 'update',
    params: { itemCode: storedCodeParam },
    level: 'approve',
    raisedBy: null,
    version: 1,
    checks: [],
    summary: null,
    summaryMissing: false,
    targetKey: [],
  };
  const item: SopCase = {
    id: 'c1',
    concept: 'inq.cancel',
    dependsOn: null,
    origin: { turn: 1, text: '취소해 주세요' },
    procedureId: 'cancel',
    completedProcedureId: null,
    requested: null,
    stated: null,
    values,
    path: [],
    status: 'handed_off',
    counters: { reentries: 0, reasks: {}, retries: 0, actionSeq: 1 },
    asking: null,
    pendingChoice: null,
    pendingAction,
    actions: [],
    handoff: null,
  };

  it('요청 건 값 · 넘김 값 · 보류 인자에 값과 출처만 싣고 내부용 값도 빼지 않는다', () => {
    const result = buildResult(
      {
        nodeExecutionId: 'ne-1',
        checkpoint: {
          state: { ...createInitialSopRunnerState(), cases: [item] },
          sessionId: 's-1',
          tokens: { input: 0, output: 0, total: 0, thinking: 0 },
          turnDebugHistory: [],
        },
        messages: [],
        judgmentModel: null,
      },
      {
        endReason: null,
        message: '',
        principal: null,
        portExit: true,
        handoff: {
          reason: 'approval_required',
          caseId: 'c1',
          cases: [item],
          values,
          pendingAction,
          detail: {},
        },
      },
    );

    const expected = {
      주문번호: { value: 'A100', source: 'user' },
      품목코드: { value: 'ITEM-2', source: 'api' },
    };
    expect(result.cases[0].values).toEqual(expected);
    expect(result.handoff?.values).toEqual(expected);
    expect(result.handoff?.pendingAction?.args).toEqual({
      itemCode: { value: 'ITEM-2', source: 'api' },
    });
  });
});
