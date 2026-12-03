import {
  SubWorkflowTimeoutAbortReason,
  armSubWorkflowTimeout,
  rethrowSubWorkflowTimeout,
  subWorkflowTimeoutOf,
} from './sub-workflow-timeout';
import { SubWorkflowTimeoutError } from './workflow-errors';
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
    const guard = armSubWorkflowTimeout(context, longMs, () => now);

    expect(jest.getTimerCount()).toBe(0);
    now = longMs - 1;
    expect(guard.expired()).toBe(false);
    now = longMs;
    expect(guard.expired()).toBe(true);
    guard.disarm();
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
