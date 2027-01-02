/**
 * 시간을 재는 테스트가 함께 쓰는 CPU 시간 헬퍼(NERV Task `CLE-T-BZVJRP` · `CLE-T-46ND8X`).
 *
 * 한 번 잰 값은 재려는 코드와 상관없는 이유로 수백 ms 까지 늘어난다. 이유는 둘이다.
 *
 * - 다른 프로세스가 CPU 를 쓰면 벽시계 시간이 늘어난다. 그래서 이 스레드가 쓴 CPU 시간을 잰다.
 * - unit 전체를 돌리면 jest 워커의 힙이 1GB 를 넘고 V8 의 전체 가비지 수집이 이 스레드에서 돈다. 그 시간은 CPU
 *   시간에도 들어간다. 스레드가 쉬고 있어도 점진 표시(incremental marking)가 돈다. `perf_hooks` 의 `gc` 이벤트에는
 *   그 시간이 일부만 나와서(266ms 가운데 7ms) 빼는 방법은 쓸 수 없다.
 *
 * 수집은 힙이 다시 자라야 또 시작한다. 그래서 여러 번 재서 가장 작은 값을 쓴다. 재려는 코드가 정말 느리면 잴 때마다
 * 느리므로 가장 작은 값도 크다.
 *
 * 한도를 만드는 비교 기준도 여러 번 잰다. 한 번만 재면 수집 시간이 겹친 만큼 한도가 커져서 회귀가 통과할 수 있다.
 */

/** {@link smallestThreadCpuMs} 가 다시 재는 최대 횟수. */
export const THREAD_CPU_ATTEMPTS = 5;

/** {@link baselineThreadCpuMs} 가 기준을 재는 횟수. */
export const THREAD_CPU_BASELINE_ATTEMPTS = 3;

/** `run` 이 끝날 때까지 이 스레드가 쓴 CPU 시간(ms). `run` 이 promise 를 돌려주면 끝나기를 기다린다. */
export async function threadCpuMs(run: () => unknown): Promise<number> {
  const start = process.threadCpuUsage();
  await run();
  const used = process.threadCpuUsage(start);
  return (used.user + used.system) / 1_000;
}

/**
 * `run` 을 최대 {@link THREAD_CPU_ATTEMPTS} 번 재서 가장 작은 CPU 시간(ms)을 돌려준다. `limitMs` 보다 작은 값이 나오면
 * 거기서 멈춘다. 부른 쪽은 돌려받은 값이 `limitMs` 보다 작은지 단언한다.
 */
export async function smallestThreadCpuMs(
  run: () => unknown,
  limitMs: number,
): Promise<number> {
  let smallest = Infinity;
  for (let attempt = 0; attempt < THREAD_CPU_ATTEMPTS; attempt += 1) {
    smallest = Math.min(smallest, await threadCpuMs(run));
    if (smallest < limitMs) break;
  }
  return smallest;
}

/** `run` 을 {@link THREAD_CPU_BASELINE_ATTEMPTS} 번 재서 가장 작은 CPU 시간(ms)을 돌려준다. 비교 기준을 잴 때 쓴다. */
export async function baselineThreadCpuMs(run: () => unknown): Promise<number> {
  let smallest = Infinity;
  for (let attempt = 0; attempt < THREAD_CPU_BASELINE_ATTEMPTS; attempt += 1) {
    smallest = Math.min(smallest, await threadCpuMs(run));
  }
  return smallest;
}

/** {@link quadrupledInputCpu} 가 기준을 재는 입력의 기본 길이(글자). */
const GROWTH_INPUT_BASE_LEN = 32_000;
/** 기준이 이보다 짧으면 이 값으로 본다(ms). 너무 짧은 기준은 측정 오차에 묻힌다. */
const GROWTH_INPUT_MIN_BASELINE_MS = 5;
/** 잴 입력의 길이 배수. 두 배로 늘려 3배와 비교하던 때에는 선형인 코드도 CI 에서 3.7배가 나와 실패했다. */
const GROWTH_INPUT_FACTOR = 4;
/** 네 배로 늘렸을 때의 한도. 선형이면 약 4배, 이차면 약 16배라서 그 사이 값이다. */
const GROWTH_INPUT_LIMIT_RATIO = 8;

/**
 * 문자열을 처리하는 시간이 길이에 비례하는지 본다. `unit` 을 이어 붙인 입력으로 기준을 재고 길이를 네 배로 늘려 다시 잰다.
 * 부른 쪽은 `cpuMs` 가 `limitMs` 보다 작은지 단언한다. 재려는 코드에 입력 길이 상한이 있으면 네 배 길이가 상한을 넘지 않도록
 * `baseLen` 을 준다.
 */
export async function quadrupledInputCpu(
  run: (input: string) => unknown,
  unit: string,
  baseLen = GROWTH_INPUT_BASE_LEN,
): Promise<{ cpuMs: number; limitMs: number }> {
  const base = unit.repeat(Math.floor(baseLen / unit.length));
  const baseline = await baselineThreadCpuMs(() => run(base));
  const limitMs =
    Math.max(baseline, GROWTH_INPUT_MIN_BASELINE_MS) * GROWTH_INPUT_LIMIT_RATIO;
  const grown = base.repeat(GROWTH_INPUT_FACTOR);
  return {
    cpuMs: await smallestThreadCpuMs(() => run(grown), limitMs),
    limitMs,
  };
}
