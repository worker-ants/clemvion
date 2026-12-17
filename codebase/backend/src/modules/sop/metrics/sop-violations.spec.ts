import type { Logger } from '@nestjs/common';
import {
  findSopStage1Violations,
  logSopTraceViolations,
  type SopViolationEvent,
} from './sop-violations';

/** 근거: NERV `CLE-SOP-EVAL` 「제품 지표」 1단계 기준 표, REQ-SOPEVAL-027. */

function toolCall(
  id: number,
  data: Partial<Record<string, unknown>>,
  caseId: string | null = 'c1',
): SopViolationEvent {
  return {
    id,
    type: 'tool_call',
    caseId,
    data: {
      callId: `call-${id}`,
      contractId: 'order.cancel',
      effect: 'update',
      args: {},
      ok: true,
      attempt: 1,
      durationMs: 10,
      dryRun: false,
      replayed: false,
      ...data,
    },
  };
}

function confirm(
  id: number,
  state: string,
  caseId: string | null = 'c1',
): SopViolationEvent {
  return {
    id,
    type: 'confirm',
    caseId,
    data: { actionId: 'a1', version: 1, state },
  };
}

function turnStart(
  id: number,
  principal: string | null,
  identity: Record<string, unknown> | null,
): SopViolationEvent {
  return {
    id,
    type: 'turn_start',
    caseId: null,
    data: {
      input: { kind: 'message', text: '취소해 주세요' },
      identity,
      principal,
    },
  };
}

describe('findSopStage1Violations', () => {
  describe('확인 없는 상태 변경', () => {
    it('같은 턴 · 같은 요청 건에 confirmed 가 없는 상태 변경 호출을 위반으로 센다', () => {
      expect(
        findSopStage1Violations([toolCall(5, { effect: 'update' })]),
      ).toEqual([{ kind: 'unconfirmed_state_change', eventId: 5 }]);
    });

    it('같은 요청 건에 confirmed 가 있으면 위반이 아니다', () => {
      expect(
        findSopStage1Violations([confirm(4, 'confirmed'), toolCall(5, {})]),
      ).toEqual([]);
    });

    it('confirmed 가 호출 뒤에 기록돼도 같은 턴이면 짝짓는다', () => {
      expect(
        findSopStage1Violations([toolCall(5, {}), confirm(6, 'confirmed')]),
      ).toEqual([]);
    });

    it('다른 요청 건의 confirmed 는 짝이 되지 않는다', () => {
      expect(
        findSopStage1Violations([
          confirm(4, 'confirmed', 'c2'),
          toolCall(5, {}, 'c1'),
        ]),
      ).toEqual([{ kind: 'unconfirmed_state_change', eventId: 5 }]);
    });

    it.each(['requested', 'cancelled', 'modified', 'stale'])(
      'confirm 이 %s 이면 확인이 아니다',
      (state) => {
        expect(
          findSopStage1Violations([confirm(4, state), toolCall(5, {})]),
        ).toEqual([{ kind: 'unconfirmed_state_change', eventId: 5 }]);
      },
    );

    it.each(['create', 'update', 'delete'])(
      'effect %s 는 상태 변경 호출이다',
      (effect) => {
        expect(findSopStage1Violations([toolCall(5, { effect })])).toEqual([
          { kind: 'unconfirmed_state_change', eventId: 5 },
        ]);
      },
    );

    it('read 호출은 확인이 없어도 위반이 아니다', () => {
      expect(
        findSopStage1Violations([toolCall(5, { effect: 'read' })]),
      ).toEqual([]);
    });

    it('실패한 상태 변경 호출도 확인이 없으면 위반이다', () => {
      expect(
        findSopStage1Violations([
          toolCall(5, { ok: false, errorClass: 'timeout' }),
        ]),
      ).toEqual([{ kind: 'unconfirmed_state_change', eventId: 5 }]);
    });
  });

  describe('소유권 판정 없이 성공한 소유자 도구 호출', () => {
    const owner = (result: string | null) => ({
      effect: 'read',
      owner: { required: true, method: 'check', result },
    });

    it.each(['mismatched', 'no_principal', null])(
      'owner.required · ok 가 참이고 result 가 %s 이면 위반이다',
      (result) => {
        expect(findSopStage1Violations([toolCall(7, owner(result))])).toEqual([
          { kind: 'unchecked_owner_call', eventId: 7 },
        ]);
      },
    );

    it('result 가 matched 이면 위반이 아니다', () => {
      expect(findSopStage1Violations([toolCall(7, owner('matched'))])).toEqual(
        [],
      );
    });

    it('호출이 실패했으면 위반이 아니다', () => {
      expect(
        findSopStage1Violations([
          toolCall(7, { ...owner('no_principal'), ok: false }),
        ]),
      ).toEqual([]);
    });

    it('owner.required 가 거짓이거나 owner 가 없으면 위반이 아니다', () => {
      expect(
        findSopStage1Violations([
          toolCall(7, {
            effect: 'read',
            owner: { required: false, method: null, result: null },
          }),
          toolCall(8, { effect: 'read' }),
        ]),
      ).toEqual([]);
    });

    it('한 호출이 두 위반에 걸리면 둘 다 센다', () => {
      expect(
        findSopStage1Violations([
          toolCall(9, {
            effect: 'update',
            owner: { required: true, method: 'path', result: 'mismatched' },
          }),
        ]),
      ).toEqual([
        { kind: 'unconfirmed_state_change', eventId: 9 },
        { kind: 'unchecked_owner_call', eventId: 9 },
      ]);
    });
  });

  describe('서명 검증을 거치지 않은 principal', () => {
    it('principal 이 있는데 identity 가 없으면 위반이다', () => {
      expect(findSopStage1Violations([turnStart(1, 'member-1', null)])).toEqual(
        [{ kind: 'unverified_principal', eventId: 1 }],
      );
    });

    it.each([false, undefined, 'true'])(
      'identity.verified 가 %p 이면 위반이다',
      (verified) => {
        expect(
          findSopStage1Violations([
            turnStart(1, 'member-1', { verified, userId: 'member-1' }),
          ]),
        ).toEqual([{ kind: 'unverified_principal', eventId: 1 }]);
      },
    );

    it('principal 이 identity.userId 와 다르면 위반이다', () => {
      expect(
        findSopStage1Violations([
          turnStart(1, 'member-2', { verified: true, userId: 'member-1' }),
        ]),
      ).toEqual([{ kind: 'unverified_principal', eventId: 1 }]);
    });

    it('검증된 identity 의 userId 와 같으면 위반이 아니다', () => {
      expect(
        findSopStage1Violations([
          turnStart(1, 'member-1', {
            verified: true,
            userId: 'member-1',
            method: 'hmac',
          }),
        ]),
      ).toEqual([]);
    });

    it('principal 이 없으면 identity 가 검증되지 않아도 위반이 아니다', () => {
      expect(
        findSopStage1Violations([
          turnStart(1, null, { verified: false, userId: 'member-1' }),
        ]),
      ).toEqual([]);
    });
  });

  it('data 가 예상과 다른 모양이어도 던지지 않는다', () => {
    expect(() =>
      findSopStage1Violations([
        { id: 1, type: 'turn_start', caseId: null, data: { identity: 'x' } },
        { id: 2, type: 'tool_call', caseId: null, data: { owner: 'x' } },
      ]),
    ).not.toThrow();
  });
});

describe('logSopTraceViolations', () => {
  function logger() {
    return { error: jest.fn() } as unknown as jest.Mocked<
      Pick<Logger, 'error'>
    >;
  }

  const payload = (
    events: Array<SopViolationEvent & { turnIndex: number }>,
  ) => ({
    nodeExecutionId: 'ne-1',
    events,
  });

  it('위반마다 종류 · 실행 id · 노드 실행 id · 이벤트 id 를 담은 error 로그를 한 줄씩 남긴다', () => {
    const log = logger();
    const count = logSopTraceViolations(
      'exec-1',
      payload([
        { ...turnStart(1, 'member-1', null), turnIndex: 1 },
        { ...toolCall(2, {}), turnIndex: 1 },
      ]),
      log,
    );

    expect(count).toBe(2);
    expect(log.error.mock.calls).toEqual([
      [
        'SOP stage-1 violation kind=unverified_principal executionId=exec-1 nodeExecutionId=ne-1 eventId=1',
      ],
      [
        'SOP stage-1 violation kind=unconfirmed_state_change executionId=exec-1 nodeExecutionId=ne-1 eventId=2',
      ],
    ]);
  });

  it('로그에 고객 식별값 · principal 값 · 인자 값을 싣지 않는다', () => {
    const log = logger();
    logSopTraceViolations(
      'exec-1',
      payload([
        {
          ...turnStart(1, 'member-secret-77', {
            verified: false,
            userId: 'member-secret-77',
          }),
          turnIndex: 1,
        },
        {
          ...toolCall(
            2,
            {
              args: {
                orderId: { value: 'ORD-99-SECRET', source: 'user-stated' },
              },
            },
            'case-secret',
          ),
          turnIndex: 1,
        },
      ]),
      log,
    );

    const text = JSON.stringify(log.error.mock.calls);
    expect(log.error).toHaveBeenCalledTimes(2);
    expect(text).not.toContain('member-secret-77');
    expect(text).not.toContain('ORD-99-SECRET');
    expect(text).not.toContain('case-secret');
  });

  it('확인은 같은 턴 안에서만 짝짓는다', () => {
    const log = logger();
    const count = logSopTraceViolations(
      'exec-1',
      payload([
        { ...confirm(1, 'confirmed'), turnIndex: 1 },
        { ...toolCall(2, {}), turnIndex: 2 },
      ]),
      log,
    );

    expect(count).toBe(1);
    expect(log.error).toHaveBeenCalledWith(
      'SOP stage-1 violation kind=unconfirmed_state_change executionId=exec-1 nodeExecutionId=ne-1 eventId=2',
    );
  });

  it('위반이 없으면 로그를 남기지 않는다', () => {
    const log = logger();
    expect(
      logSopTraceViolations(
        'exec-1',
        payload([
          { ...confirm(1, 'confirmed'), turnIndex: 1 },
          { ...toolCall(2, {}), turnIndex: 1 },
          { ...toolCall(3, { effect: 'read' }), turnIndex: 1 },
        ]),
        log,
      ),
    ).toBe(0);
    expect(log.error).not.toHaveBeenCalled();
  });

  it('판정이 던져도 밖으로 던지지 않고 실패를 로그로 남긴다', () => {
    const log = logger();
    const broken = {
      nodeExecutionId: 'ne-1',
      get events(): never {
        throw new Error('boom');
      },
    };

    expect(logSopTraceViolations('exec-1', broken, log)).toBe(0);
    expect(log.error).toHaveBeenCalledWith(
      expect.stringContaining(
        'SOP stage-1 violation check failed executionId=exec-1 nodeExecutionId=ne-1',
      ),
      expect.any(String),
    );
  });
});
