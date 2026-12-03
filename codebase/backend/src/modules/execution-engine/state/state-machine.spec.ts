import {
  canTransition,
  assertTransition,
  nonTerminalStatuses,
} from './state-machine';
import { ExecutionStatus } from '../../executions/entities/execution.entity';
import { InvalidExecutionStateError } from '../workflow-errors';

describe('StateMachine', () => {
  describe('canTransition', () => {
    it('should allow pending -> running', () => {
      expect(
        canTransition(ExecutionStatus.PENDING, ExecutionStatus.RUNNING),
      ).toBe(true);
    });

    it('should allow pending -> cancelled', () => {
      expect(
        canTransition(ExecutionStatus.PENDING, ExecutionStatus.CANCELLED),
      ).toBe(true);
    });

    it('should allow running -> completed', () => {
      expect(
        canTransition(ExecutionStatus.RUNNING, ExecutionStatus.COMPLETED),
      ).toBe(true);
    });

    it('should allow running -> failed', () => {
      expect(
        canTransition(ExecutionStatus.RUNNING, ExecutionStatus.FAILED),
      ).toBe(true);
    });

    it('should allow running -> cancelled', () => {
      expect(
        canTransition(ExecutionStatus.RUNNING, ExecutionStatus.CANCELLED),
      ).toBe(true);
    });

    it('should allow running -> waiting_for_input', () => {
      expect(
        canTransition(
          ExecutionStatus.RUNNING,
          ExecutionStatus.WAITING_FOR_INPUT,
        ),
      ).toBe(true);
    });

    it('should allow waiting_for_input -> running', () => {
      expect(
        canTransition(
          ExecutionStatus.WAITING_FOR_INPUT,
          ExecutionStatus.RUNNING,
        ),
      ).toBe(true);
    });

    it('should allow waiting_for_input -> cancelled', () => {
      expect(
        canTransition(
          ExecutionStatus.WAITING_FOR_INPUT,
          ExecutionStatus.CANCELLED,
        ),
      ).toBe(true);
    });

    it('should disallow completed -> running', () => {
      expect(
        canTransition(ExecutionStatus.COMPLETED, ExecutionStatus.RUNNING),
      ).toBe(false);
    });

    // spec/5-system/6-websocket-protocol.md §4.2 / 4-execution-engine.md §1.3 —
    // execution.retry_last_turn 재진입은 FAILED Execution 을 RUNNING 으로
    // 전이시켜 spawn 된 노드 turn 을 구동한다 (retry 전용 전이).
    // W5 하드닝 — 이 전이는 `allowRetryReentry` opt-in 으로만 허용된다. 일반
    // 호출(opts 없음)은 거부해 실패 종결 실행의 우발적 부활을 차단한다.
    it('should disallow failed -> running without retry opt-in (W5)', () => {
      expect(
        canTransition(ExecutionStatus.FAILED, ExecutionStatus.RUNNING),
      ).toBe(false);
    });

    it('should allow failed -> running with retry opt-in (retry_last_turn re-entry)', () => {
      expect(
        canTransition(ExecutionStatus.FAILED, ExecutionStatus.RUNNING, {
          allowRetryReentry: true,
        }),
      ).toBe(true);
    });

    // ai-review CRITICAL #1 (2026-07-30) — retry 재진입 turn 이 **계속**되면
    // `reparkAiResumeTurn` 이 `FAILED → WAITING_FOR_INPUT` 전이를 요구한다. 이
    // opt-in 이 없으면 `assertTransition` 이 동기 throw 하고 그 일반 예외 메시지가
    // EXECUTION_FAILED payload 로 노출된다(동시성 무관, 매 호출 결정적 실패).
    // multi-turn 재진입에서 가장 흔한 경로다.
    it('should disallow failed -> waiting_for_input without retry opt-in', () => {
      expect(
        canTransition(
          ExecutionStatus.FAILED,
          ExecutionStatus.WAITING_FOR_INPUT,
        ),
      ).toBe(false);
    });

    it('should allow failed -> waiting_for_input with retry opt-in (turn 계속 → re-park)', () => {
      expect(
        canTransition(
          ExecutionStatus.FAILED,
          ExecutionStatus.WAITING_FOR_INPUT,
          { allowRetryReentry: true },
        ),
      ).toBe(true);
    });

    // 표(ALLOWED_TRANSITIONS[FAILED])는 여전히 비어 있어야 한다 — opt-in 만 넓히고
    // 일반 경로는 그대로 차단한다는 것이 이 설계의 요지다.
    it('should keep failed terminal for every other target even with opt-in', () => {
      for (const to of [
        ExecutionStatus.COMPLETED,
        ExecutionStatus.CANCELLED,
        ExecutionStatus.PENDING,
      ]) {
        expect(
          canTransition(ExecutionStatus.FAILED, to, {
            allowRetryReentry: true,
          }),
        ).toBe(false);
      }
    });

    // opt-in 은 FAILED → RUNNING 외 전이에는 영향을 주지 않는다.
    it('should not let retry opt-in widen other transitions (W5)', () => {
      expect(
        canTransition(ExecutionStatus.CANCELLED, ExecutionStatus.RUNNING, {
          allowRetryReentry: true,
        }),
      ).toBe(false);
      expect(
        canTransition(ExecutionStatus.FAILED, ExecutionStatus.COMPLETED, {
          allowRetryReentry: true,
        }),
      ).toBe(false);
    });

    it('should disallow cancelled -> running', () => {
      expect(
        canTransition(ExecutionStatus.CANCELLED, ExecutionStatus.RUNNING),
      ).toBe(false);
    });

    it('should disallow pending -> completed', () => {
      expect(
        canTransition(ExecutionStatus.PENDING, ExecutionStatus.COMPLETED),
      ).toBe(false);
    });

    it('should disallow pending -> failed', () => {
      expect(
        canTransition(ExecutionStatus.PENDING, ExecutionStatus.FAILED),
      ).toBe(false);
    });

    it('should return false for unknown states', () => {
      expect(canTransition('unknown', ExecutionStatus.RUNNING)).toBe(false);
    });
  });

  describe('assertTransition', () => {
    it('should not throw for valid transitions', () => {
      expect(() =>
        assertTransition(ExecutionStatus.PENDING, ExecutionStatus.RUNNING),
      ).not.toThrow();
    });

    it('should throw for invalid transitions', () => {
      expect(() =>
        assertTransition(ExecutionStatus.COMPLETED, ExecutionStatus.RUNNING),
      ).toThrow(InvalidExecutionStateError);
    });

    // CLE-T-1RCCXE — 거부는 client-safe 에러다. client 에 나가는 message 는 고정 문구이고 두
    // 상태 값은 서버 로그용 serverDetail 에만 있다.
    it('거부하면 고정 message 와 INVALID_EXECUTION_STATE 코드로 던지고 상태 값은 serverDetail 에만 둔다', () => {
      let caught: unknown;
      try {
        assertTransition(ExecutionStatus.COMPLETED, ExecutionStatus.RUNNING);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(InvalidExecutionStateError);
      const err = caught as InvalidExecutionStateError;
      expect(err.code).toBe('INVALID_EXECUTION_STATE');
      expect(err.message).toBe(
        'This execution cannot change to the requested state.',
      );
      expect(err.serverDetail).toBe(
        'Invalid state transition: cannot transition from "completed" to "running"',
      );
    });

    // WARNING #3 / INFO #25 — `allowRetryReentry` opt-in 이 assertTransition 에도
    // 정상 전파되는지 확인. failed → running 은 opts 없으면 throw, opts 있으면 통과.
    it('should not throw for failed -> running with retry opt-in', () => {
      expect(() =>
        assertTransition(ExecutionStatus.FAILED, ExecutionStatus.RUNNING, {
          allowRetryReentry: true,
        }),
      ).not.toThrow();
    });

    it('should throw for failed -> running without retry opt-in', () => {
      expect(() =>
        assertTransition(ExecutionStatus.FAILED, ExecutionStatus.RUNNING),
      ).toThrow(InvalidExecutionStateError);
    });
  });

  // CLE-T-9WG82W — DB 가드(엔진의 `NON_TERMINAL_STATUSES_SQL` ·
  // `NON_TERMINAL_OR_FAILED_STATUSES_SQL`)가 손으로 맞추던 status 목록을 전이 표에서
  // 파생한다. 8R CRITICAL 은 두 진실 소스(상태 머신 opt-in · DB 가드 목록)가 어긋난
  // 결함이었다. 그래서 목록 값 자체와 「전이 표와 같은 정의인가」를 함께 잠근다.
  describe('nonTerminalStatuses', () => {
    const ALL = Object.values(ExecutionStatus);

    it('기본은 pending · running · waiting_for_input 이다', () => {
      expect(nonTerminalStatuses()).toEqual([
        ExecutionStatus.PENDING,
        ExecutionStatus.RUNNING,
        ExecutionStatus.WAITING_FOR_INPUT,
      ]);
    });

    it('재진입 opt-in 이면 failed 가 더해진다', () => {
      expect(nonTerminalStatuses({ allowRetryReentry: true })).toEqual([
        ExecutionStatus.PENDING,
        ExecutionStatus.RUNNING,
        ExecutionStatus.FAILED,
        ExecutionStatus.WAITING_FOR_INPUT,
      ]);
    });

    it('opt-in 이어도 completed · cancelled 는 빠진다', () => {
      for (const opts of [undefined, { allowRetryReentry: true }]) {
        expect(nonTerminalStatuses(opts)).not.toContain(
          ExecutionStatus.COMPLETED,
        );
        expect(nonTerminalStatuses(opts)).not.toContain(
          ExecutionStatus.CANCELLED,
        );
      }
    });

    it('allowRetryReentry: false 는 opt-in 이 없는 것과 같다', () => {
      expect(nonTerminalStatuses({ allowRetryReentry: false })).toEqual(
        nonTerminalStatuses(),
      );
    });

    // 상태마다 「나가는 전이가 있는가」를 손으로 적어 둔다. 전이 표에 상태나 전이를
    // 더하거나 빼면 이 표를 같이 고치지 않는 한 실패한다. 구현과 같은 식을 쓰지 않는다.
    const S = ExecutionStatus;
    it.each([
      [
        'opt-in 없음',
        undefined,
        {
          [S.PENDING]: true,
          [S.RUNNING]: true,
          [S.WAITING_FOR_INPUT]: true,
          [S.FAILED]: false,
          [S.COMPLETED]: false,
          [S.CANCELLED]: false,
        },
      ],
      [
        'opt-in',
        { allowRetryReentry: true },
        {
          [S.PENDING]: true,
          [S.RUNNING]: true,
          [S.WAITING_FOR_INPUT]: true,
          [S.FAILED]: true,
          [S.COMPLETED]: false,
          [S.CANCELLED]: false,
        },
      ],
    ])(
      '%s: 상태별로 나가는 전이 유무가 기대와 같다',
      (_label, opts, expected) => {
        expect(Object.keys(expected).sort()).toEqual([...ALL].sort());
        const listed = new Set(nonTerminalStatuses(opts));
        for (const from of ALL) {
          expect([from, listed.has(from)]).toEqual([from, expected[from]]);
        }
      },
    );
  });
});
