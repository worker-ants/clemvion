import { EngineErrorCode } from '../../nodes/core/error-codes';
import { ExecutionStatus } from '../executions/entities/execution.entity';
import { SOP_TOOL_TIMEOUT_MAX_SEC } from '../sop/tool/sop-tool.config';
import {
  AWAITED_CHILD_STALE_MS,
  AwaitedChildAbortReason,
  AwaitedChildRun,
  CALLER_POLL_INTERVAL_MS,
  type CallerStop,
  awaitedChildAbortOf,
  callerStopOfSignal,
  rethrowAwaitedChildAbort,
  watchCaller,
} from './awaited-child';
import { ServerAbortReason } from './server-abort';
import {
  ExecutionTimeLimitError,
  ServerShutdownInterruptedError,
} from './workflow-errors';

/**
 * 결과를 기다리는 자식 실행의 보조 로직. 정본은 CLE-EXEC-AWAIT 다(CLE-T-H04HYM).
 */
const cancelledWith = (code: string) => ({
  kind: 'cancel',
  error: { code, message: expect.any(String) as string },
});
const BY_USER = { kind: 'cancel', error: null };

const abortedWith = (reason: unknown): AbortSignal => {
  const controller = new AbortController();
  controller.abort(reason);
  return controller.signal;
};

describe('버려진 자식으로 보는 나이', () => {
  it('SOP 도구 시한의 최댓값보다 길다. 짧으면 살아 있는 자식을 닫는다', () => {
    expect(AWAITED_CHILD_STALE_MS).toBeGreaterThan(
      SOP_TOOL_TIMEOUT_MAX_SEC * 1000,
    );
  });
});

describe('callerStopOfSignal', () => {
  it('시한이 지난 신호는 CALLER_WAIT_TIMEOUT 이다', async () => {
    const signal = AbortSignal.timeout(1);
    await new Promise((resolve) => signal.addEventListener('abort', resolve));

    expect(callerStopOfSignal(signal)).toEqual(
      cancelledWith(EngineErrorCode.CALLER_WAIT_TIMEOUT),
    );
  });

  it.each([
    ['이유 없는 중단', undefined],
    ['다른 에러', new Error('Parallel 의 다른 분기가 실패했다')],
    ['문자열', 'stopped'],
    [
      '시간 한도',
      new ServerAbortReason(new ExecutionTimeLimitError(2000, 1000)),
    ],
  ])('%s 은 CALLER_ENDED 다', (_label, reason) => {
    expect(callerStopOfSignal(abortedWith(reason))).toEqual(
      cancelledWith(EngineErrorCode.CALLER_ENDED),
    );
  });

  it('안전 종료면 부른 쪽의 중단 이유를 그대로 넘긴다', () => {
    const reason = new ServerAbortReason(new ServerShutdownInterruptedError());

    const stop = callerStopOfSignal(abortedWith(reason));

    expect(stop.kind).toBe('shutdown');
    expect((stop as Extract<CallerStop, { kind: 'shutdown' }>).reason).toBe(
      reason,
    );
  });

  it('부른 실행도 결과를 기다리는 자식이면 사용자 취소는 그대로, 시한은 CALLER_ENDED 로 이어진다', () => {
    expect(
      callerStopOfSignal(
        abortedWith(
          new AwaitedChildAbortReason({ kind: 'cancel', error: null }),
        ),
      ),
    ).toEqual(BY_USER);
    expect(
      callerStopOfSignal(
        abortedWith(
          new AwaitedChildAbortReason({
            kind: 'cancel',
            error: { code: EngineErrorCode.CALLER_WAIT_TIMEOUT, message: 'm' },
          }),
        ),
      ),
    ).toEqual(cancelledWith(EngineErrorCode.CALLER_ENDED));
  });
});

describe('watchCaller', () => {
  type Row = {
    status: ExecutionStatus;
    error?: { code?: string } | null;
    finishedAt?: Date | null;
  };
  const running: Row = { status: ExecutionStatus.RUNNING };
  const failed: Row = {
    status: ExecutionStatus.FAILED,
    error: { code: 'X' },
    finishedAt: new Date('2026-12-27T00:00:00Z'),
  };
  /** 마지막 턴 재시도가 도는 실행. 재시도는 `failed` 인 채로 끝난 시각을 비우고 턴을 돌린다 */
  const retrying: Row = {
    status: ExecutionStatus.FAILED,
    error: null,
    finishedAt: null,
  };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  /** 읽기마다 차례대로 돌려준다. 마지막 값은 되풀이한다. `Error` 면 던진다. */
  const watch = (reads: (Row | null | Error)[], signal?: AbortSignal) => {
    const readCaller = jest.fn(() => {
      const next = reads.length > 1 ? reads.shift() : reads[0];
      return next instanceof Error
        ? Promise.reject(next)
        : Promise.resolve(next as never);
    });
    const onReadError = jest.fn();
    const watcher = watchCaller({ signal, readCaller, onReadError });
    let stop: CallerStop | undefined;
    void watcher.stopped.then((s) => (stop = s));
    return { watcher, readCaller, onReadError, stopped: () => stop };
  };
  const tick = (times = 1) =>
    jest.advanceTimersByTimeAsync(CALLER_POLL_INTERVAL_MS * times);

  it.each([
    [
      'cancelled 이고 코드가 없으면 사용자 취소',
      { status: ExecutionStatus.CANCELLED, error: null },
      BY_USER,
    ],
    [
      'cancelled 이고 코드가 있으면 CALLER_ENDED',
      {
        status: ExecutionStatus.CANCELLED,
        error: { code: 'EXECUTION_QUEUE_WAIT_TIMEOUT' },
      },
      cancelledWith(EngineErrorCode.CALLER_ENDED),
    ],
    [
      'failed 면 CALLER_ENDED',
      failed,
      cancelledWith(EngineErrorCode.CALLER_ENDED),
    ],
    [
      'completed 면 CALLER_ENDED',
      { status: ExecutionStatus.COMPLETED },
      cancelledWith(EngineErrorCode.CALLER_ENDED),
    ],
    ['행이 없으면 CALLER_ENDED', null, cancelledWith('CALLER_ENDED')],
  ])('도는 중이던 부른 실행이 %s 다', async (_label, ended, expected) => {
    const w = watch([running, ended]);
    await tick(0);
    expect(w.stopped()).toBeUndefined();

    await tick();

    expect(w.stopped()).toEqual(expected);
    w.watcher.dispose();
  });

  it.each([
    [
      '취소돼',
      { status: ExecutionStatus.CANCELLED, error: null } satisfies Row,
      BY_USER,
    ],
    ['실패로 끝나', failed, cancelledWith(EngineErrorCode.CALLER_ENDED)],
  ])(
    '처음 읽었을 때 이미 %s 있으면 바로 알린다',
    async (_label, row, expected) => {
      const w = watch([row]);

      await tick(0);

      expect(w.stopped()).toEqual(expected);
      w.watcher.dispose();
    },
  );

  it.each([
    [
      '취소되면 사용자 취소',
      { status: ExecutionStatus.CANCELLED, error: null } satisfies Row,
      BY_USER,
    ],
    [
      '다시 실패하면 CALLER_ENDED',
      failed,
      cancelledWith(EngineErrorCode.CALLER_ENDED),
    ],
  ])(
    '마지막 턴 재시도가 도는 동안은 failed 를 끝으로 보지 않고 %s 다',
    async (_label, ended, expected) => {
      const w = watch([retrying, retrying, retrying, ended]);

      await tick(2);
      expect(w.stopped()).toBeUndefined();

      await tick();
      expect(w.stopped()).toEqual(expected);
      w.watcher.dispose();
    },
  );

  it('조회가 실패하면 끝난 것으로 보지 않고 다음 차례에 다시 읽는다', async () => {
    const w = watch([
      new Error('connection reset'),
      new Error('connection reset'),
      running,
      failed,
    ]);

    await tick(2);
    expect(w.onReadError).toHaveBeenCalledTimes(2);
    expect(w.stopped()).toBeUndefined();

    await tick();
    expect(w.stopped()).toEqual(cancelledWith(EngineErrorCode.CALLER_ENDED));
    w.watcher.dispose();
  });

  it('첫 조회가 실패한 사이 부른 실행이 실패로 끝나도 알린다', async () => {
    const w = watch([new Error('connection reset'), failed]);

    await tick();

    expect(w.onReadError).toHaveBeenCalledTimes(1);
    expect(w.stopped()).toEqual(cancelledWith(EngineErrorCode.CALLER_ENDED));
    w.watcher.dispose();
  });

  it('조회가 끝나지 않아도 신호는 바로 알린다', async () => {
    const controller = new AbortController();
    const watcher = watchCaller({
      signal: controller.signal,
      readCaller: () => new Promise(() => undefined),
      onReadError: jest.fn(),
    });

    controller.abort();

    await expect(watcher.stopped).resolves.toEqual(
      cancelledWith(EngineErrorCode.CALLER_ENDED),
    );
    watcher.dispose();
  });

  it('이미 끊긴 신호면 부른 실행을 읽지 않는다', async () => {
    const w = watch([running], abortedWith(undefined));

    await tick(0);

    expect(w.stopped()).toEqual(cancelledWith(EngineErrorCode.CALLER_ENDED));
    expect(w.readCaller).not.toHaveBeenCalled();
    w.watcher.dispose();
  });

  it('dispose 뒤에는 읽지 않고 신호 구독과 타이머를 남기지 않는다', async () => {
    const controller = new AbortController();
    const remove = jest.spyOn(controller.signal, 'removeEventListener');
    const w = watch([running], controller.signal);
    await tick();
    expect(w.readCaller).toHaveBeenCalledTimes(2);

    w.watcher.dispose();
    await tick(3);

    expect(w.readCaller).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('AwaitedChildRun', () => {
  const timedOut = callerStopOfSignal(
    abortedWith(Object.assign(new Error('t'), { name: 'TimeoutError' })),
  );

  it('행을 닫은 뒤에 신호를 중단한다', async () => {
    const run = new AwaitedChildRun();
    const abortedWhileClosing: boolean[] = [];

    await run.stop(timedOut, async () => {
      await Promise.resolve();
      abortedWhileClosing.push(run.signal.aborted);
      return true;
    });

    expect(abortedWhileClosing).toEqual([false]);
    expect(awaitedChildAbortOf(run.signal)?.stop).toEqual(timedOut);
    await expect(run.closedByCaller()).resolves.toBe(true);
  });

  it('자식이 먼저 끝나 행을 닫지 못했어도 신호를 중단한다', async () => {
    const run = new AwaitedChildRun();

    await run.stop(timedOut, () => Promise.resolve(false));

    expect(run.signal.aborted).toBe(true);
    await expect(run.closedByCaller()).resolves.toBe(false);
  });

  it('안전 종료는 행을 닫지 않고 부른 쪽의 이유로 중단한다', async () => {
    const run = new AwaitedChildRun();
    const closeRow = jest.fn();
    const reason = new ServerAbortReason(new ServerShutdownInterruptedError());

    await run.stop({ kind: 'shutdown', reason }, closeRow);

    expect(closeRow).not.toHaveBeenCalled();
    expect(run.signal.reason).toBe(reason);
    expect(awaitedChildAbortOf(run.signal)).toBeUndefined();
  });

  it('끊지 않았으면 closedByCaller 는 false 다', async () => {
    await expect(new AwaitedChildRun().closedByCaller()).resolves.toBe(false);
  });
});

describe('rethrowAwaitedChildAbort', () => {
  it('부른 쪽이 끊은 신호만 그 이유를 던진다', () => {
    const reason = new AwaitedChildAbortReason({ kind: 'cancel', error: null });

    expect(() => rethrowAwaitedChildAbort(abortedWith(reason))).toThrow(reason);
    expect(() =>
      rethrowAwaitedChildAbort(abortedWith(new Error('다른 이유'))),
    ).not.toThrow();
    expect(() =>
      rethrowAwaitedChildAbort(new AbortController().signal),
    ).not.toThrow();
    expect(() => rethrowAwaitedChildAbort(undefined)).not.toThrow();
  });
});
