import {
  findSopStage1Violations,
  findSopUnconfirmedStateChanges,
  type SopStage1Finding,
  type SopViolationEvent,
} from './sop-violations';
import {
  approval,
  confirm,
  dropFields,
  toolCall,
  turnStart,
} from './__test-utils__/sop-violation-events';

/** 근거: NERV `CLE-SOP-EVAL` 「제품 지표」 1단계 기준 표, REQ-SOPEVAL-027. */

/** 지운 필드가 없는 이벤트의 위반. 지운 필드가 없으면 미판정도 없어야 한다. */
function violationsOf(events: readonly SopViolationEvent[]) {
  const found = findSopStage1Violations(events);
  expect(found.undecided).toEqual([]);
  return found.violations;
}

describe('findSopStage1Violations', () => {
  describe('확인 없는 상태 변경', () => {
    it('같은 턴 · 같은 요청 건에 confirmed 가 없는 상태 변경 호출을 위반으로 센다', () => {
      expect(violationsOf([toolCall(5, { effect: 'update' })])).toEqual([
        { kind: 'unconfirmed_state_change', eventId: 5 },
      ]);
    });

    it('같은 요청 건에 confirmed 가 있으면 위반이 아니다', () => {
      expect(violationsOf([confirm(4, 'confirmed'), toolCall(5, {})])).toEqual(
        [],
      );
    });

    it('confirmed 가 호출 뒤에 기록돼도 같은 턴이면 짝짓는다', () => {
      expect(violationsOf([toolCall(5, {}), confirm(6, 'confirmed')])).toEqual(
        [],
      );
    });

    it('다른 요청 건의 confirmed 는 짝이 되지 않는다', () => {
      expect(
        violationsOf([confirm(4, 'confirmed', 'c2'), toolCall(5, {}, 'c1')]),
      ).toEqual([{ kind: 'unconfirmed_state_change', eventId: 5 }]);
    });

    it.each(['requested', 'cancelled', 'modified', 'stale'])(
      'confirm 이 %s 이면 확인이 아니다',
      (state) => {
        expect(violationsOf([confirm(4, state), toolCall(5, {})])).toEqual([
          { kind: 'unconfirmed_state_change', eventId: 5 },
        ]);
      },
    );

    it.each(['create', 'update', 'delete'])(
      'effect %s 는 상태 변경 호출이다',
      (effect) => {
        expect(violationsOf([toolCall(5, { effect })])).toEqual([
          { kind: 'unconfirmed_state_change', eventId: 5 },
        ]);
      },
    );

    it('같은 요청 건에 담당자의 승인이 있으면 고객이 앞 턴에서 확정한 것이다', () => {
      expect(violationsOf([toolCall(5, {}), approval(6, 'approved')])).toEqual(
        [],
      );
    });

    it('다른 요청 건의 승인은 짝이 되지 않는다', () => {
      expect(
        violationsOf([toolCall(5, {}, 'c1'), approval(6, 'approved', 'c2')]),
      ).toEqual([{ kind: 'unconfirmed_state_change', eventId: 5 }]);
    });

    it.each(['pending', 'rejected', 'expired', 'closed'])(
      'approval 이 %s 이면 확정이 아니다',
      (status) => {
        expect(violationsOf([toolCall(5, {}), approval(6, status)])).toEqual([
          { kind: 'unconfirmed_state_change', eventId: 5 },
        ]);
      },
    );

    it('read 호출은 확인이 없어도 위반이 아니다', () => {
      expect(violationsOf([toolCall(5, { effect: 'read' })])).toEqual([]);
    });

    it('실패한 상태 변경 호출도 확인이 없으면 위반이다', () => {
      expect(
        violationsOf([toolCall(5, { ok: false, errorClass: 'timeout' })]),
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
        expect(violationsOf([toolCall(7, owner(result))])).toEqual([
          { kind: 'unchecked_owner_call', eventId: 7 },
        ]);
      },
    );

    it('result 가 matched 이면 위반이 아니다', () => {
      expect(violationsOf([toolCall(7, owner('matched'))])).toEqual([]);
    });

    it('호출이 실패했으면 위반이 아니다', () => {
      expect(
        violationsOf([toolCall(7, { ...owner('no_principal'), ok: false })]),
      ).toEqual([]);
    });

    it('owner.required 가 거짓이거나 owner 가 없으면 위반이 아니다', () => {
      expect(
        violationsOf([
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
        violationsOf([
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
      expect(violationsOf([turnStart(1, 'member-1', null)])).toEqual([
        { kind: 'unverified_principal', eventId: 1 },
      ]);
    });

    it.each([false, undefined, 'true'])(
      'identity.verified 가 %p 이면 위반이다',
      (verified) => {
        expect(
          violationsOf([
            turnStart(1, 'member-1', { verified, userId: 'member-1' }),
          ]),
        ).toEqual([{ kind: 'unverified_principal', eventId: 1 }]);
      },
    );

    it('principal 이 identity.userId 와 다르면 위반이다', () => {
      expect(
        violationsOf([
          turnStart(1, 'member-2', { verified: true, userId: 'member-1' }),
        ]),
      ).toEqual([{ kind: 'unverified_principal', eventId: 1 }]);
    });

    it('검증된 identity 의 userId 와 같으면 위반이 아니다', () => {
      expect(
        violationsOf([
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
        violationsOf([
          turnStart(1, null, { verified: false, userId: 'member-1' }),
        ]),
      ).toEqual([]);
    });
  });

  it('data 가 예상과 다른 모양이어도 던지지 않는다', () => {
    expect(() =>
      violationsOf([
        { id: 1, type: 'turn_start', caseId: null, data: { identity: 'x' } },
        { id: 2, type: 'tool_call', caseId: null, data: { owner: 'x' } },
      ]),
    ).not.toThrow();
  });
});

describe('findSopStage1Violations — 크기 상한으로 지운 필드', () => {
  /** 근거: NERV `CLE-SOP-EVAL-TRACE-STORE` 「지운 필드 읽기」, REQ-SOPEVAL-030. */
  type Verdict = { name: string; events: SopViolationEvent[] };

  const violation = (found: SopStage1Finding) => ({
    violations: [found],
    undecided: [],
  });
  const undecided = (found: SopStage1Finding) => ({
    violations: [],
    undecided: [found],
  });
  const none = { violations: [], undecided: [] };

  describe('확인 없는 상태 변경', () => {
    const found = { kind: 'unconfirmed_state_change', eventId: 5 } as const;

    it.each<Verdict>([
      {
        name: 'effect 가 지워졌고 확인이 없다',
        events: [dropFields(toolCall(5, {}), 'effect')],
      },
      {
        name: 'effect 가 지워졌고 다른 요청 건에만 확인이 있다',
        events: [
          confirm(4, 'confirmed', 'c2'),
          dropFields(toolCall(5, {}), 'effect'),
        ],
      },
      {
        name: '같은 요청 건의 confirm 에서 state 가 지워졌다',
        events: [dropFields(confirm(4, 'confirmed'), 'state'), toolCall(5, {})],
      },
      {
        name: '호출 뒤에 기록된 confirm 에서 state 가 지워졌다',
        events: [toolCall(5, {}), dropFields(confirm(6, 'confirmed'), 'state')],
      },
      {
        name: 'confirmed 가 아닌 confirm 과 state 가 지워진 confirm 이 함께 있다',
        events: [
          confirm(3, 'requested'),
          dropFields(confirm(4, 'confirmed'), 'state'),
          toolCall(5, {}),
        ],
      },
      {
        name: '같은 요청 건의 approval 에서 status 가 지워졌다',
        events: [
          toolCall(5, {}),
          dropFields(approval(6, 'approved'), 'status'),
        ],
      },
    ])('미판정: $name', ({ events }) => {
      expect(findSopStage1Violations(events)).toEqual(undecided(found));
    });

    it.each<Verdict>([
      {
        name: 'effect 가 지워졌어도 같은 요청 건에 confirmed 가 있다',
        events: [
          confirm(4, 'confirmed'),
          dropFields(toolCall(5, {}), 'effect'),
        ],
      },
      {
        name: 'state 가 지워진 confirm 이 있어도 confirmed 로 남은 confirm 이 있다',
        events: [
          dropFields(confirm(3, 'requested'), 'state'),
          confirm(4, 'confirmed'),
          toolCall(5, {}),
        ],
      },
      {
        name: 'state 가 지워진 confirm 이 있어도 approved 로 남은 approval 이 있다',
        events: [
          dropFields(confirm(3, 'requested'), 'state'),
          toolCall(5, {}),
          approval(6, 'approved'),
        ],
      },
      {
        name: 'state 가 지워진 confirm 이 있어도 effect 가 read 로 남아 있다',
        events: [
          dropFields(confirm(4, 'confirmed'), 'state'),
          toolCall(5, { effect: 'read' }),
        ],
      },
    ])('위반 아님: $name', ({ events }) => {
      expect(findSopStage1Violations(events)).toEqual(none);
    });

    it.each<Verdict>([
      {
        name: '다른 요청 건의 confirm 에서만 state 가 지워졌다',
        events: [
          dropFields(confirm(4, 'confirmed', 'c2'), 'state'),
          toolCall(5, {}, 'c1'),
        ],
      },
      {
        name: '다른 요청 건의 approval 에서만 status 가 지워졌다',
        events: [
          toolCall(5, {}, 'c1'),
          dropFields(approval(6, 'approved', 'c2'), 'status'),
        ],
      },
      {
        name: '판정에 쓰지 않는 필드만 지워졌다',
        events: [dropFields(toolCall(5, {}), 'args', 'ok')],
      },
      {
        name: 'effect 가 지운 표시 없이 처음부터 없다',
        events: [toolCall(5, { effect: undefined })],
      },
      {
        name: 'confirm 의 state 가 지운 표시 없이 처음부터 없다',
        events: [
          { ...confirm(4, 'confirmed'), data: { actionId: 'a1' } },
          toolCall(5, {}),
        ],
      },
      {
        name: 'truncated 에 이름이 있지만 키가 남아 있다',
        events: [toolCall(5, { truncated: ['effect'] })],
      },
    ])('위반: $name', ({ events }) => {
      expect(findSopStage1Violations(events)).toEqual(violation(found));
    });
  });

  describe('소유권 판정 없이 성공한 소유자 도구 호출', () => {
    const found = { kind: 'unchecked_owner_call', eventId: 7 } as const;
    const ownerCall = (
      owner: Record<string, unknown>,
      data: Record<string, unknown> = {},
    ) => toolCall(7, { effect: 'read', owner, ...data });
    const mismatched = {
      required: true,
      method: 'check',
      result: 'mismatched',
    };

    it.each<Verdict>([
      {
        name: 'owner 가 지워졌고 ok 가 참이다',
        events: [dropFields(ownerCall(mismatched), 'owner')],
      },
      {
        name: 'owner 와 ok 가 함께 지워졌다',
        events: [dropFields(ownerCall(mismatched), 'owner', 'ok')],
      },
      {
        name: 'owner 는 matched 가 아닌데 ok 가 지워졌다',
        events: [dropFields(ownerCall(mismatched), 'ok')],
      },
    ])('미판정: $name', ({ events }) => {
      expect(findSopStage1Violations(events)).toEqual(undecided(found));
    });

    it.each<Verdict>([
      {
        name: 'owner 가 지워졌어도 ok 가 거짓이다',
        events: [dropFields(ownerCall(mismatched, { ok: false }), 'owner')],
      },
      {
        name: 'ok 가 지워졌어도 owner.required 가 거짓이다',
        events: [
          dropFields(
            ownerCall({ required: false, method: null, result: null }),
            'ok',
          ),
        ],
      },
      {
        name: 'ok 가 지워졌어도 owner.result 가 matched 다',
        events: [
          dropFields(ownerCall({ ...mismatched, result: 'matched' }), 'ok'),
        ],
      },
      {
        name: 'ok 가 지워졌고 owner 는 처음부터 없다',
        events: [dropFields(toolCall(7, { effect: 'read' }), 'ok')],
      },
    ])('위반 아님: $name', ({ events }) => {
      expect(findSopStage1Violations(events)).toEqual(none);
    });

    it('위반: 판정에 쓰지 않는 필드만 지워졌다', () => {
      expect(
        findSopStage1Violations([dropFields(ownerCall(mismatched), 'args')]),
      ).toEqual(violation(found));
    });
  });

  describe('서명 검증을 거치지 않은 principal', () => {
    const found = { kind: 'unverified_principal', eventId: 1 } as const;
    const verified = { verified: true, userId: 'member-1' };

    it.each<Verdict>([
      {
        name: 'principal 이 지워졌다',
        events: [dropFields(turnStart(1, 'member-1', verified), 'principal')],
      },
      {
        name: 'principal 은 있는데 identity 가 지워졌다',
        events: [dropFields(turnStart(1, 'member-1', verified), 'identity')],
      },
      {
        name: 'principal 과 identity 가 함께 지워졌다',
        events: [
          dropFields(
            turnStart(1, 'member-1', verified),
            'principal',
            'identity',
          ),
        ],
      },
    ])('미판정: $name', ({ events }) => {
      expect(findSopStage1Violations(events)).toEqual(undecided(found));
    });

    it('위반 아님: identity 가 지워졌어도 principal 이 null 로 남아 있다', () => {
      expect(
        findSopStage1Violations([
          dropFields(turnStart(1, null, verified), 'identity'),
        ]),
      ).toEqual(none);
    });

    it('위반: 판정에 쓰지 않는 input 만 지워졌다', () => {
      expect(
        findSopStage1Violations([
          dropFields(turnStart(1, 'member-1', null), 'input'),
        ]),
      ).toEqual(violation(found));
    });
  });

  it('한 호출이 두 기준에서 미판정이면 둘 다 내고 이벤트 순서를 지킨다', () => {
    expect(
      findSopStage1Violations([
        dropFields(turnStart(1, 'member-1', null), 'identity'),
        toolCall(2, {}, 'c2'),
        dropFields(toolCall(3, {}), 'effect', 'owner'),
      ]),
    ).toEqual({
      violations: [{ kind: 'unconfirmed_state_change', eventId: 2 }],
      undecided: [
        { kind: 'unverified_principal', eventId: 1 },
        { kind: 'unconfirmed_state_change', eventId: 3 },
        { kind: 'unchecked_owner_call', eventId: 3 },
      ],
    });
  });

  it('truncated 가 배열이 아니어도 던지지 않고 지운 필드로 보지 않는다', () => {
    expect(
      findSopStage1Violations([toolCall(5, { truncated: 'effect' })]),
    ).toEqual(violation({ kind: 'unconfirmed_state_change', eventId: 5 }));
  });
});

describe('findSopUnconfirmedStateChanges', () => {
  it('확인 없는 상태 변경 호출을 이벤트 순서대로, 받은 이벤트 그대로 돌려준다', () => {
    const first = toolCall(1, {}, 'c1');
    const read = toolCall(2, { effect: 'read' }, 'c1');
    const confirmed = toolCall(3, {}, 'c2');
    const last = toolCall(4, {}, 'c3');

    const found = findSopUnconfirmedStateChanges([
      first,
      read,
      confirm(5, 'confirmed', 'c2'),
      confirmed,
      last,
    ]);

    expect(found).toEqual([first, last]);
    expect(found[0]).toBe(first);
  });

  it('id 가 없는 이벤트도 판정한다', () => {
    expect(
      findSopUnconfirmedStateChanges([
        { type: 'tool_call', caseId: 'c1', data: { effect: 'delete' } },
      ]),
    ).toHaveLength(1);
  });

  it('지운 필드를 따로 보지 않는다. 골든셋은 상한을 걸기 전 이벤트를 넣는다', () => {
    const dropped = dropFields(toolCall(1, {}), 'effect');
    expect(findSopUnconfirmedStateChanges([dropped])).toEqual([dropped]);
  });
});
