import {
  baselineThreadCpuMs,
  quadrupledInputCpu,
  smallestThreadCpuMs,
  THREAD_CPU_ATTEMPTS,
  THREAD_CPU_BASELINE_ATTEMPTS,
  threadCpuMs,
} from './thread-cpu';

/** 재는 순서대로 `costsMs` 만큼 CPU 를 쓴 것처럼 `process.threadCpuUsage` 를 바꾼다. */
function mockCpuCosts(costsMs: number[]): jest.SpyInstance {
  const costs = [...costsMs];
  return jest.spyOn(process, 'threadCpuUsage').mockImplementation((start) => {
    if (start === undefined) return { user: 0, system: 0 };
    const cost = costs.shift();
    if (cost === undefined) throw new Error('잴 값이 더 없다');
    // user 와 system 을 함께 세는지 보려고 나눠 담는다.
    return { user: cost * 750, system: cost * 250 };
  });
}

describe('shared/testing/thread-cpu', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('threadCpuMs', () => {
    it('user 와 system 시간을 더해 ms 로 돌려준다', async () => {
      mockCpuCosts([40]);

      await expect(threadCpuMs(() => undefined)).resolves.toBe(40);
    });

    it('promise 를 돌려주면 끝난 뒤에 잰다', async () => {
      const usage = mockCpuCosts([1]);
      let finish: () => void = () => undefined;
      const pending = threadCpuMs(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      await Promise.resolve();
      expect(usage).toHaveBeenCalledTimes(1);

      finish();
      await pending;

      expect(usage).toHaveBeenCalledTimes(2);
    });
  });

  describe('baselineThreadCpuMs', () => {
    it('정해진 횟수만큼 재고 가장 작은 값을 돌려준다', async () => {
      const costs = [900, 400, 650];
      expect(costs).toHaveLength(THREAD_CPU_BASELINE_ATTEMPTS);
      mockCpuCosts(costs);
      const run = jest.fn();

      await expect(baselineThreadCpuMs(run)).resolves.toBe(400);

      expect(run).toHaveBeenCalledTimes(THREAD_CPU_BASELINE_ATTEMPTS);
    });
  });

  describe('smallestThreadCpuMs', () => {
    it('첫 값이 한도보다 작으면 한 번만 잰다', async () => {
      mockCpuCosts([10]);
      const run = jest.fn();

      await expect(smallestThreadCpuMs(run, 100)).resolves.toBe(10);

      expect(run).toHaveBeenCalledTimes(1);
    });

    it('튄 값 뒤에 한도보다 작은 값이 나오면 그 값을 돌려주고 멈춘다', async () => {
      mockCpuCosts([665, 300, 12]);
      const run = jest.fn();

      await expect(smallestThreadCpuMs(run, 100)).resolves.toBe(12);

      expect(run).toHaveBeenCalledTimes(3);
    });

    it('잴 때마다 한도 이상이면 정해진 횟수만큼 재고 가장 작은 값을 돌려준다', async () => {
      const costs = [500, 420, 100, 450, 480];
      expect(costs).toHaveLength(THREAD_CPU_ATTEMPTS);
      mockCpuCosts(costs);
      const run = jest.fn();

      // 한도와 같은 값은 한도 안이 아니다.
      await expect(smallestThreadCpuMs(run, 100)).resolves.toBe(100);

      expect(run).toHaveBeenCalledTimes(THREAD_CPU_ATTEMPTS);
    });

    it('재는 코드가 던진 예외를 그대로 넘긴다', async () => {
      const run = () => Promise.reject(new Error('boom'));

      await expect(smallestThreadCpuMs(run, 100)).rejects.toThrow('boom');
    });
  });

  describe('quadrupledInputCpu', () => {
    it('네 배 길이의 입력을 재고 기준의 8배를 한도로 돌려준다', async () => {
      mockCpuCosts([40, 20, 30, 45]);
      const run = jest.fn();

      await expect(quadrupledInputCpu(run, 'ab')).resolves.toEqual({
        cpuMs: 45,
        limitMs: 160,
      });

      const lengths = run.mock.calls.map(([input]: [string]) => input.length);
      expect(lengths).toEqual([32_000, 32_000, 32_000, 128_000]);
    });

    it('기준 길이를 주면 그 길이와 네 배 길이를 잰다', async () => {
      mockCpuCosts([40, 20, 30, 45]);
      const run = jest.fn();

      await quadrupledInputCpu(run, 'abc', 100);

      const lengths = run.mock.calls.map(([input]: [string]) => input.length);
      expect(lengths).toEqual([99, 99, 99, 396]);
    });

    it('기준이 아주 짧으면 5ms 로 보고 한도를 잡는다', async () => {
      mockCpuCosts([0, 0, 0, 1]);

      await expect(quadrupledInputCpu(jest.fn(), 'a')).resolves.toEqual({
        cpuMs: 1,
        limitMs: 40,
      });
    });
  });
});
