import { HttpException } from '@nestjs/common';
import {
  CONNECTION_TEST_MAX_CONCURRENCY,
  CONNECTION_TEST_MAX_PER_USER,
  ConnectionTestQueue,
} from './connection-test-queue';

const settle = () => new Promise((resolve) => setImmediate(resolve));

interface Deferred {
  task: jest.Mock<Promise<string>, []>;
  resolve: () => void;
  reject: (err: Error) => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = () => res('done');
    reject = rej;
  });
  return { task: jest.fn(() => promise), resolve, reject };
}

/** 사용자 한 명의 몫을 모두 채운다. */
function fill(queue: ConnectionTestQueue, userId: string) {
  return Array.from({ length: CONNECTION_TEST_MAX_PER_USER }, () => {
    const test = deferred();
    return { ...test, outcome: queue.run(userId, test.task) };
  });
}

describe('ConnectionTestQueue', () => {
  let queue: ConnectionTestQueue;

  beforeEach(() => {
    queue = new ConnectionTestQueue();
  });

  it('동시에 도는 수를 넘는 테스트는 줄을 섰다가 차례로 돈다', async () => {
    const tests = fill(queue, 'user-1');
    await settle();
    const started = () =>
      tests.filter(({ task }) => task.mock.calls.length > 0).length;
    expect(started()).toBe(CONNECTION_TEST_MAX_CONCURRENCY);

    tests[0].resolve();
    await settle();
    expect(started()).toBe(CONNECTION_TEST_MAX_CONCURRENCY + 1);

    for (const { resolve } of tests) resolve();
    await expect(
      Promise.all(tests.map(({ outcome }) => outcome)),
    ).resolves.toEqual(tests.map(() => 'done'));
  });

  it('한 사용자의 몫을 넘으면 돌리지 않고 바로 429 로 거절한다', async () => {
    const tests = fill(queue, 'user-1');
    const extra = jest.fn();

    const err: unknown = await queue
      .run('user-1', extra)
      .catch((err_: unknown) => err_);

    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(429);
    expect((err as HttpException).getResponse()).toEqual({
      code: 'RATE_LIMITED',
      message:
        'Too many connection tests in progress. Wait for one to finish and try again.',
    });
    for (const { resolve } of tests) resolve();
    await Promise.all(tests.map(({ outcome }) => outcome));
    await settle();
    expect(extra).not.toHaveBeenCalled();
  });

  it('다른 사용자의 몫은 줄지 않는다', async () => {
    const mine = fill(queue, 'user-1');
    const other = deferred();
    const outcome = queue.run('user-2', other.task);

    for (const { resolve } of mine) resolve();
    other.resolve();

    await expect(outcome).resolves.toBe('done');
  });

  it.each([
    ['성공하면', (test: Deferred) => test.resolve()],
    ['예외로 끝나면', (test: Deferred) => test.reject(new Error('boom'))],
  ])('테스트가 %s 그 자리를 다시 쓸 수 있다', async (_name, finish) => {
    const tests = fill(queue, 'user-1');
    await settle();
    finish(tests[0]);
    await tests[0].outcome.catch(() => undefined);

    const next = deferred();
    next.resolve();
    const outcome = queue.run('user-1', next.task);
    for (const { resolve } of tests) resolve();

    await expect(outcome).resolves.toBe('done');
    await Promise.allSettled(tests.map((test) => test.outcome));
  });
});
