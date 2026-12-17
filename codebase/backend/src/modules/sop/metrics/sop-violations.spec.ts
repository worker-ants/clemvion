import { readFileSync } from 'fs';
import { join } from 'path';
import {
  findSopStage1Violations,
  findSopUnconfirmedStateChanges,
} from './sop-violations';
import {
  confirm,
  toolCall,
  turnStart,
} from './__test-utils__/sop-violation-events';

/** 근거: NERV `CLE-SOP-EVAL` 「제품 지표」 1단계 기준 표, REQ-SOPEVAL-027. */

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
});

describe('판정 모듈의 의존', () => {
  it.each([
    'sop-violations.ts',
    'sop-trace-turns.ts',
    'sop-product-metrics.ts',
    'sop-metrics-report.ts',
  ])('%s 는 Nest 를 불러오지 않는다', (file) => {
    const source = readFileSync(join(__dirname, file), 'utf8');
    expect(source).not.toMatch(/from '@nestjs\//);
  });
});
