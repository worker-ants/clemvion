import { ParkReleaseSignal } from '../../shared/execution-resume/park-release-signal';
import type { ResumeCallStackFrame } from '../../shared/execution-resume/resume-call-stack.types';
import {
  SubWorkflowTimeoutAbortReason,
  armCallFrameTimeout,
  armSubWorkflowTimeout,
  rethrowSubWorkflowTimeout,
  runningCallFrame,
  storedCallFrame,
  subWorkflowTimeoutOf,
} from './sub-workflow-timeout';
import {
  ExecutionCancelledError,
  ServerShutdownInterruptedError,
  SubWorkflowTimeoutError,
} from './workflow-errors';
import { isAbortErrorLike } from '../../nodes/core/abort-error.util';

describe('armSubWorkflowTimeout (REQ-SUBWF-012)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('한도가 0 이거나 비어 있으면 신호 · 타이머를 건드리지 않는다', () => {
    const parent = new AbortController();
    const context = { abortSignal: parent.signal };

    for (const timeoutMs of [0, -1, undefined]) {
      const guard = armSubWorkflowTimeout(context, timeoutMs);
      expect(context.abortSignal).toBe(parent.signal);
      expect(jest.getTimerCount()).toBe(0);
      expect(guard.expired()).toBe(false);
      guard.disarm();
    }
  });

  it('한도가 지나면 컨텍스트 신호를 AbortError 이름의 SubWorkflowTimeoutAbortReason 으로 abort 한다', () => {
    const context: { abortSignal?: AbortSignal } = {};
    const guard = armSubWorkflowTimeout(context, 1_000);
    const signal = context.abortSignal!;

    jest.advanceTimersByTime(999);
    expect(signal.aborted).toBe(false);
    expect(guard.expired()).toBe(false);

    jest.advanceTimersByTime(1);
    expect(signal.aborted).toBe(true);
    expect(signal.reason).toBeInstanceOf(SubWorkflowTimeoutAbortReason);
    // 서버 쪽 중단 태그가 아니라 노드 취소로 분류돼야 안쪽 노드가 `cancelled` 로 남는다.
    expect(isAbortErrorLike(signal.reason)).toBe(true);
    expect((signal.reason as SubWorkflowTimeoutAbortReason).timeoutMs).toBe(
      1_000,
    );
    expect(guard.expired()).toBe(true);
    guard.disarm();
  });

  it('바깥 신호의 abort 를 reason 그대로 이어 받고 한도 이유로 덮지 않는다', () => {
    const parent = new AbortController();
    const context = { abortSignal: parent.signal };
    const guard = armSubWorkflowTimeout(context, 1_000);
    const inner = context.abortSignal;
    const reason = new Error('shutdown');

    parent.abort(reason);
    expect(inner.aborted).toBe(true);
    expect(inner.reason).toBe(reason);

    jest.advanceTimersByTime(1_000);
    expect(inner.reason).toBe(reason);
    guard.disarm();
  });

  it('바깥 신호가 이미 abort 돼 있으면 새 신호도 처음부터 abort 상태다', () => {
    const parent = new AbortController();
    const reason = new Error('already');
    parent.abort(reason);
    const context = { abortSignal: parent.signal };

    const guard = armSubWorkflowTimeout(context, 1_000);

    expect(context.abortSignal.aborted).toBe(true);
    expect(context.abortSignal.reason).toBe(reason);
    guard.disarm();
  });

  it('겹쳐 건 한도는 바깥 한도가 먼저 울려도 안쪽 신호까지 abort 하고 disarm 하면 차례로 되돌린다', () => {
    const root = new AbortController();
    const context: { abortSignal?: AbortSignal } = {
      abortSignal: root.signal,
    };
    const outer = armSubWorkflowTimeout(context, 1_000);
    const outerSignal = context.abortSignal!;
    const inner = armSubWorkflowTimeout(context, 5_000);
    const innerSignal = context.abortSignal!;

    jest.advanceTimersByTime(1_000);
    expect(innerSignal.aborted).toBe(true);
    expect(
      (innerSignal.reason as SubWorkflowTimeoutAbortReason).timeoutMs,
    ).toBe(1_000);
    // 안쪽 호출 자신의 한도는 지나지 않았다. 바깥 호출이 한도 초과로 바꾼다.
    expect(inner.expired()).toBe(false);
    expect(outer.expired()).toBe(true);

    inner.disarm();
    expect(context.abortSignal).toBe(outerSignal);
    outer.disarm();
    expect(context.abortSignal).toBe(root.signal);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('disarm 뒤에는 한도가 지나도 abort 하지 않고 바깥 신호 구독도 풀린다', () => {
    const parent = new AbortController();
    const context = { abortSignal: parent.signal };
    const guard = armSubWorkflowTimeout(context, 1_000);
    const inner = context.abortSignal;

    guard.disarm();
    jest.advanceTimersByTime(5_000);
    parent.abort(new Error('later'));

    expect(inner.aborted).toBe(false);
    expect(context.abortSignal).toBe(parent.signal);
  });

  it('disarm 을 여러 번 불러도 처음 한 번만 신호를 되돌린다', () => {
    const parent = new AbortController();
    const context = { abortSignal: parent.signal };
    const guard = armSubWorkflowTimeout(context, 1_000);

    guard.disarm();
    expect(context.abortSignal).toBe(parent.signal);

    // 푼 뒤에 새로 건 한도는 다시 부른 disarm 이 건드리지 않는다.
    const next = armSubWorkflowTimeout(context, 2_000);
    const nextSignal = context.abortSignal;
    guard.disarm();
    expect(context.abortSignal).toBe(nextSignal);
    expect(jest.getTimerCount()).toBe(1);
    next.disarm();
    expect(context.abortSignal).toBe(parent.signal);
  });

  it('그 사이 다른 생산자가 컨텍스트 신호를 바꿨으면 disarm 이 되돌리지 않는다', () => {
    const context: { abortSignal?: AbortSignal } = {};
    const guard = armSubWorkflowTimeout(context, 1_000);
    const other = new AbortController().signal;
    context.abortSignal = other;

    guard.disarm();

    expect(context.abortSignal).toBe(other);
  });

  it('setTimeout 이 받지 못하는 긴 한도는 타이머 없이 경과 시간으로만 판정한다', () => {
    const longMs = 2_147_483_648;
    let now = 0;
    const context: { abortSignal?: AbortSignal } = {};
    const guard = armSubWorkflowTimeout(context, longMs, 0, () => now);

    expect(jest.getTimerCount()).toBe(0);
    now = longMs - 1;
    expect(guard.expired()).toBe(false);
    now = longMs;
    expect(guard.expired()).toBe(true);
    guard.disarm();
  });

  describe('이미 쓴 시간이 있는 호출', () => {
    it('남은 시간에서 abort 하고 에러에는 설정한 한도를 싣는다', () => {
      const context: { abortSignal?: AbortSignal } = {};
      const guard = armSubWorkflowTimeout(context, 5_000, 3_000);
      const signal = context.abortSignal!;

      jest.advanceTimersByTime(1_999);
      expect(signal.aborted).toBe(false);
      expect(guard.expired()).toBe(false);

      jest.advanceTimersByTime(1);
      expect(signal.aborted).toBe(true);
      expect((signal.reason as SubWorkflowTimeoutAbortReason).timeoutMs).toBe(
        5_000,
      );
      expect(() => guard.throwIfExpired()).toThrow(
        new SubWorkflowTimeoutError(5_000),
      );
      guard.disarm();
    });

    it.each([5_000, 9_000])(
      '한도를 다 썼으면(%dms) 무제한으로 보지 않고 바로 한도를 넘긴 것으로 본다',
      (spentMs) => {
        const context: { abortSignal?: AbortSignal } = {};
        const guard = armSubWorkflowTimeout(context, 5_000, spentMs);

        expect(guard.timeoutMs).toBe(5_000);
        expect(guard.expired()).toBe(true);
        jest.advanceTimersByTime(0);
        expect(context.abortSignal?.aborted).toBe(true);
        guard.disarm();
      },
    );

    it('한도가 길어도 남은 시간을 타이머로 잴 수 있으면 타이머를 건다', () => {
      const context: { abortSignal?: AbortSignal } = {};
      const guard = armSubWorkflowTimeout(
        context,
        3_000_000_000,
        2_999_999_000,
      );

      jest.advanceTimersByTime(1_000);

      expect(context.abortSignal?.aborted).toBe(true);
      guard.disarm();
    });
  });

  it('누적 실행 시간은 이미 쓴 시간에 지난 시간을 더한 값이고 시계가 뒤로 가도 줄지 않는다', () => {
    let now = 1_000;
    const guard = armSubWorkflowTimeout({}, 5_000, 3_000, () => now);

    expect(guard.activeRunningMs()).toBe(3_000);
    now = 1_700;
    expect(guard.activeRunningMs()).toBe(3_700);
    now = 0;
    expect(guard.activeRunningMs()).toBe(3_000);
    guard.disarm();
  });
});

describe('SubWorkflowTimeoutGuard.asTimeoutError', () => {
  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });

  it('한도를 넘긴 뒤에 난 에러는 한도 초과로 바꾼다', () => {
    const guard = armSubWorkflowTimeout({}, 1_000, 1_000);

    for (const err of [new Error('boom'), abort, 'text']) {
      expect(guard.asTimeoutError(err)).toEqual(
        new SubWorkflowTimeoutError(1_000),
      );
    }
    guard.disarm();
  });

  it('엔진이 따로 마감하는 신호와 이미 한도 초과인 에러는 그대로 돌려준다', () => {
    const guard = armSubWorkflowTimeout({}, 1_000, 1_000);

    for (const err of [
      new ParkReleaseSignal(),
      new ExecutionCancelledError('e'),
      new ServerShutdownInterruptedError(),
      new SubWorkflowTimeoutError(7),
    ]) {
      expect(guard.asTimeoutError(err)).toBe(err);
    }
    guard.disarm();
  });

  it('한도를 넘기지 않았거나 한도가 없으면 그대로 돌려준다', () => {
    const guard = armSubWorkflowTimeout({}, 1_000);

    expect(guard.asTimeoutError(abort)).toBe(abort);
    expect(armSubWorkflowTimeout({}, 0).asTimeoutError(abort)).toBe(abort);
    guard.disarm();
  });
});

describe('호출 스택 프레임의 한도', () => {
  const base = { workflowId: 'sub', invokerNodeId: 'call', recursionDepth: 1 };

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('저장할 때마다 그때까지의 누적 실행 시간을 적고, 저장한 프레임으로 이어 센다', () => {
    const first = armSubWorkflowTimeout({}, 5_000);
    const running = runningCallFrame(base, first);

    jest.advanceTimersByTime(1_200);
    expect(storedCallFrame(running)).toEqual({
      ...base,
      timeoutMs: 5_000,
      activeRunningMs: 1_200,
    });
    jest.advanceTimersByTime(800);
    const stored = storedCallFrame(running);
    first.disarm();

    const resumed = armCallFrameTimeout({}, stored);
    jest.advanceTimersByTime(500);
    expect(storedCallFrame(runningCallFrame(stored, resumed))).toEqual({
      ...base,
      timeoutMs: 5_000,
      activeRunningMs: 2_500,
    });
    resumed.disarm();
  });

  it('한도가 없는 호출의 프레임에는 두 값을 적지 않는다', () => {
    const running = runningCallFrame(base, armSubWorkflowTimeout({}, 0));

    expect(Object.keys(storedCallFrame(running))).toEqual(Object.keys(base));
  });

  it.each([
    [{}],
    [{ timeoutMs: 1_000 }],
    [{ activeRunningMs: 10 }],
    [{ timeoutMs: 1_000, activeRunningMs: -1 }],
    [{ timeoutMs: -1, activeRunningMs: 0 }],
    [{ timeoutMs: 1_000, activeRunningMs: null }],
    [{ timeoutMs: 1_000, activeRunningMs: Number.NaN }],
    [{ timeoutMs: Number.POSITIVE_INFINITY, activeRunningMs: 0 }],
    [{ timeoutMs: '1000', activeRunningMs: 0 }],
  ])('두 값을 읽을 수 없는 프레임에는 한도를 걸지 않는다: %j', (times) => {
    const context: { abortSignal?: AbortSignal } = {};

    const guard = armCallFrameTimeout(context, {
      ...base,
      ...times,
    } as ResumeCallStackFrame);

    expect(guard.timeoutMs).toBe(0);
    expect(context.abortSignal).toBeUndefined();
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('subWorkflowTimeoutOf', () => {
  it('신호가 시간 한도로 abort 됐을 때만 그 이유를 돌려준다', () => {
    expect(subWorkflowTimeoutOf(undefined)).toBeUndefined();
    expect(subWorkflowTimeoutOf(new AbortController().signal)).toBeUndefined();

    const other = new AbortController();
    other.abort(new Error('shutdown'));
    expect(subWorkflowTimeoutOf(other.signal)).toBeUndefined();

    const limited = new AbortController();
    const reason = new SubWorkflowTimeoutAbortReason(1_000);
    limited.abort(reason);
    expect(subWorkflowTimeoutOf(limited.signal)).toBe(reason);
  });
});

describe('rethrowSubWorkflowTimeout', () => {
  it('시간 한도로 abort 된 신호만 그 이유를 던진다', () => {
    expect(() => rethrowSubWorkflowTimeout(undefined)).not.toThrow();
    const other = new AbortController();
    other.abort(new Error('shutdown'));
    expect(() => rethrowSubWorkflowTimeout(other.signal)).not.toThrow();

    const limited = new AbortController();
    const reason = new SubWorkflowTimeoutAbortReason(1_000);
    limited.abort(reason);
    expect(() => rethrowSubWorkflowTimeout(limited.signal)).toThrow(reason);
  });
});

describe('SubWorkflowTimeoutGuard.throwIfExpired', () => {
  it('한도를 넘겼을 때만 SubWorkflowTimeoutError 를 던진다', () => {
    let now = 0;
    const guard = armSubWorkflowTimeout(
      { abortSignal: undefined },
      1_000,
      0,
      () => now,
    );
    expect(() => guard.throwIfExpired()).not.toThrow();
    now = 1_000;
    expect(() => guard.throwIfExpired()).toThrow(SubWorkflowTimeoutError);
    guard.disarm();
    expect(() =>
      armSubWorkflowTimeout({ abortSignal: undefined }, 0).throwIfExpired(),
    ).not.toThrow();
  });
});
