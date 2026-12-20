import type { Logger } from '@nestjs/common';
import { logSopTraceViolations } from './sop-violation-log';
import type { SopViolationEvent } from './sop-violations';
import {
  confirm,
  dropFields,
  toolCall,
  turnStart,
} from './__test-utils__/sop-violation-events';

/** 근거: NERV `CLE-SOP-EVAL` 「제품 지표」 1단계 기준 표, REQ-SOPEVAL-027 · REQ-SOPEVAL-030. */

describe('logSopTraceViolations', () => {
  function logger() {
    return { error: jest.fn(), warn: jest.fn() } as unknown as jest.Mocked<
      Pick<Logger, 'error' | 'warn'>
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
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('미판정마다 warn 로그를 한 줄씩 남기고 위반 수에는 넣지 않는다', () => {
    const log = logger();
    const count = logSopTraceViolations(
      'exec-1',
      payload([
        {
          ...dropFields(turnStart(1, 'member-1', null), 'identity'),
          turnIndex: 1,
        },
        { ...dropFields(toolCall(2, {}), 'effect', 'owner'), turnIndex: 1 },
        { ...toolCall(3, {}, 'c2'), turnIndex: 1 },
      ]),
      log,
    );

    expect(count).toBe(1);
    expect(log.error.mock.calls).toEqual([
      [
        'SOP stage-1 violation kind=unconfirmed_state_change executionId=exec-1 nodeExecutionId=ne-1 eventId=3',
      ],
    ]);
    expect(log.warn.mock.calls).toEqual([
      [
        'SOP stage-1 undecided kind=unverified_principal executionId=exec-1 nodeExecutionId=ne-1 eventId=1',
      ],
      [
        'SOP stage-1 undecided kind=unconfirmed_state_change executionId=exec-1 nodeExecutionId=ne-1 eventId=2',
      ],
      [
        'SOP stage-1 undecided kind=unchecked_owner_call executionId=exec-1 nodeExecutionId=ne-1 eventId=2',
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
        {
          ...dropFields(
            toolCall(
              3,
              {
                args: {
                  orderId: { value: 'ORD-99-SECRET', source: 'user-stated' },
                },
              },
              'case-secret',
            ),
            'effect',
          ),
          turnIndex: 1,
        },
      ]),
      log,
    );

    const text = JSON.stringify([log.error.mock.calls, log.warn.mock.calls]);
    expect(log.error).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledTimes(1);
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
    expect(log.warn).not.toHaveBeenCalled();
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
