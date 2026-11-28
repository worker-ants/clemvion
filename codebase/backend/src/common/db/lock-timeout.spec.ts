import { describe, it, expect, jest } from '@jest/globals';
import type { EntityManager } from 'typeorm';

import { setLocalLockTimeout } from './lock-timeout';

/**
 * `setLocalLockTimeout` 의 값은 **파라미터 바인딩이 안 되는 자리**에 보간된다.
 *
 * 지금 호출부는 모듈 상수만 넘기므로 익스플로잇은 불가능하다. 그래도 보간이 남아 있는 한 값의 형태는
 * 이 함수가 스스로 보장해야 한다. 다음 호출부가 계산식을 넘겨도 SQL 이 깨지지 않게 하려는 것이다
 * (`/ai-review` `review/code/2026/09/15/01_42_04` security·database INFO#2).
 */
describe('setLocalLockTimeout — 값은 SQL 에 보간되기 전에 좁혀진다', () => {
  function makeQueryingManager() {
    const statements: string[] = [];
    const query = jest.fn(async (...args: unknown[]) => {
      statements.push(String(args[0]));
      return [];
    });
    return { manager: { query } as unknown as EntityManager, statements };
  }

  // `Math.trunc(NaN)` 은 `NaN`, `Math.trunc(±Infinity)` 는 `±Infinity` 라 종전엔 `'NaNms'` 가 그대로
  // SQL 에 실렸다. **조용히 clamp 하면** 삭제 경로가 «왜인지 늘 타임아웃» 하거나 상한이 사라진다.
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    '유한하지 않은 %p 는 던진다 — clamp 하지 않고 SQL 도 보내지 않는다',
    async (bad) => {
      const { manager, statements } = makeQueryingManager();
      await expect(setLocalLockTimeout(manager, bad)).rejects.toThrow(
        '유한한 수',
      );
      expect(statements).toEqual([]);
    },
  );

  // 입력마다 **서로 다른 출력**을 내야 관측된다. 경계값(1 · 60000)은 clamp 가 `<` 와 `<=` 를
  // 헷갈려도 같은 값을 내므로, 경계 바로 밖(0 · 60001)과 함께 둔다.
  it.each<[number, string]>([
    [-5, "SET LOCAL lock_timeout = '1ms'"],
    [0, "SET LOCAL lock_timeout = '1ms'"],
    [1, "SET LOCAL lock_timeout = '1ms'"],
    [2, "SET LOCAL lock_timeout = '2ms'"],
    [1_500.9, "SET LOCAL lock_timeout = '1500ms'"],
    [5_000, "SET LOCAL lock_timeout = '5000ms'"],
    [59_999, "SET LOCAL lock_timeout = '59999ms'"],
    [60_000, "SET LOCAL lock_timeout = '60000ms'"],
    [60_001, "SET LOCAL lock_timeout = '60000ms'"],
    [999_999, "SET LOCAL lock_timeout = '60000ms'"],
  ])('%p 는 %p 가 된다', async (input, expected) => {
    const { manager, statements } = makeQueryingManager();
    await setLocalLockTimeout(manager, input);
    expect(statements).toEqual([expected]);
  });
});
