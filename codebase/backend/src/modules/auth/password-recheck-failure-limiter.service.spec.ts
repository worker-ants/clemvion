import { HttpException, Logger } from '@nestjs/common';
import { SENSITIVE_ACTION_THROTTLE } from '../../common/constants/throttle';
import { RECORD_SIGNATURE_FAILURE_LUA } from '../chat-channel/chat-channel-signature-failure-limiter.service';
import {
  PASSWORD_RECHECK_FAILURE_LIMIT_PER_MIN,
  PASSWORD_RECHECK_FAILURE_WINDOW_SEC,
  PasswordRecheckFailureLimiterService,
  RECORD_PASSWORD_RECHECK_FAILURE_LUA,
  assertRecheckNotBlocked,
  makePasswordRecheckFailureKey,
  recheckTooManyRequestsDescription,
} from './password-recheck-failure-limiter.service';

/**
 * 비밀번호 재확인 실패의 사용자 단위 한도(NERV Task `CLE-T-CJ7HB1`). mock Redis 로 판정 · 기록 · fail-open 을 본다.
 * 실제 Redis 위에서 라우트 여럿이 한 카운터를 함께 쓰는지는 e2e(`password-recheck-shared-limit.e2e-spec.ts`)가 본다.
 */
describe('PasswordRecheckFailureLimiterService', () => {
  const USER_ID = 'user-1';
  const KEY = makePasswordRecheckFailureKey(USER_ID);

  let warnSpy: jest.SpyInstance;
  beforeEach(() => {
    warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });
  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('키는 사용자 하나에 하나다 — 라우트를 담지 않아 어느 라우트의 실패든 같은 키를 센다', () => {
    expect(KEY).toBe('auth:password-recheck-failures:user-1');
    expect(makePasswordRecheckFailureKey('user-2')).not.toBe(KEY);
  });

  it('한도는 라우트별 민감 tier 와 같은 분당 10회다', () => {
    expect(PASSWORD_RECHECK_FAILURE_LIMIT_PER_MIN).toBe(
      SENSITIVE_ACTION_THROTTLE.default.limit,
    );
    expect(PASSWORD_RECHECK_FAILURE_WINDOW_SEC * 1000).toBe(
      SENSITIVE_ACTION_THROTTLE.default.ttl,
    );
  });

  describe('생성자의 Redis 해석', () => {
    it('주입 토큰이 있으면 그것을 쓰고 연결 제공자는 부르지 않는다', async () => {
      const get = jest.fn().mockResolvedValue('10');
      const getClientOrNull = jest.fn();

      const limiter = new PasswordRecheckFailureLimiterService(
        { get } as never,
        { getClientOrNull } as never,
      );

      await expect(limiter.isBlocked(USER_ID)).resolves.toBe(true);
      expect(getClientOrNull).not.toHaveBeenCalled();
    });

    it('주입 토큰이 없으면 RedisConnectionProvider 의 클라이언트로 폴백한다', async () => {
      const get = jest.fn().mockResolvedValue('10');
      const getClientOrNull = jest.fn().mockReturnValue({ get });

      const limiter = new PasswordRecheckFailureLimiterService(undefined, {
        getClientOrNull,
      } as never);

      await expect(limiter.isBlocked(USER_ID)).resolves.toBe(true);
      expect(getClientOrNull).toHaveBeenCalledTimes(1);
    });

    it('연결 제공자가 클라이언트를 못 주면 막지 않는다', async () => {
      const limiter = new PasswordRecheckFailureLimiterService(undefined, {
        getClientOrNull: () => null,
      } as never);

      await expect(limiter.isBlocked(USER_ID)).resolves.toBe(false);
    });
  });

  describe('isBlocked', () => {
    const limiterWith = (get: jest.Mock) =>
      new PasswordRecheckFailureLimiterService({ get } as never);

    it.each([
      ['기록이 없으면', null, false],
      [
        '한도 바로 아래면',
        String(PASSWORD_RECHECK_FAILURE_LIMIT_PER_MIN - 1),
        false,
      ],
      ['한도에 닿으면', String(PASSWORD_RECHECK_FAILURE_LIMIT_PER_MIN), true],
      [
        '한도를 넘으면',
        String(PASSWORD_RECHECK_FAILURE_LIMIT_PER_MIN + 3),
        true,
      ],
      ['값이 숫자가 아니면', 'garbage', false],
    ])('%s %s → %s', async (_label, stored, expected) => {
      const get = jest.fn().mockResolvedValue(stored);

      await expect(limiterWith(get).isBlocked(USER_ID)).resolves.toBe(expected);
      expect(get).toHaveBeenCalledWith(KEY);
    });

    it('Redis 오류면 막지 않는다(fail-open)', async () => {
      const get = jest.fn().mockRejectedValue(new Error('redis down'));

      await expect(limiterWith(get).isBlocked(USER_ID)).resolves.toBe(false);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('fail-open'),
      );
    });

    it('Redis 가 없으면 막지 않는다', async () => {
      await expect(
        new PasswordRecheckFailureLimiterService().isBlocked(USER_ID),
      ).resolves.toBe(false);
    });
  });

  describe('recordFailure', () => {
    const limiterWith = (evalFn: jest.Mock) =>
      new PasswordRecheckFailureLimiterService({ eval: evalFn } as never);

    it('사용자 키 하나를 창 길이 TTL 로 센다', async () => {
      const evalFn = jest.fn().mockResolvedValue(1);

      await limiterWith(evalFn).recordFailure(USER_ID);

      expect(evalFn).toHaveBeenCalledWith(
        RECORD_PASSWORD_RECHECK_FAILURE_LUA,
        1,
        KEY,
        String(PASSWORD_RECHECK_FAILURE_WINDOW_SEC),
      );
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('이 실패로 한도에 닿으면 경고 로그를 한 번 남긴다', async () => {
      const evalFn = jest
        .fn()
        .mockResolvedValueOnce(PASSWORD_RECHECK_FAILURE_LIMIT_PER_MIN)
        .mockResolvedValueOnce(PASSWORD_RECHECK_FAILURE_LIMIT_PER_MIN + 1);
      const limiter = limiterWith(evalFn);

      await limiter.recordFailure(USER_ID);
      await limiter.recordFailure(USER_ID);

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('한도'));
    });

    it('Redis 오류는 삼킨다', async () => {
      const evalFn = jest.fn().mockRejectedValue(new Error('redis down'));

      await expect(
        limiterWith(evalFn).recordFailure(USER_ID),
      ).resolves.toBeUndefined();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('fail-open'),
      );
    });

    it('Redis 가 없으면 아무것도 하지 않는다', async () => {
      await expect(
        new PasswordRecheckFailureLimiterService().recordFailure(USER_ID),
      ).resolves.toBeUndefined();
    });
  });

  // 근거: NERV Task `CLE-T-0KZ7S3`. 두 fail-open 경로를 `clemvion.redis.fail_open` 에 센다
  // (CLE-OBS-LOGGING-METRICS 「Redis fail-open 라벨」). Redis 가 없어 기능을 끈 상태는 장애가 아니라 세지 않는다.
  describe('Redis fail-open 지표', () => {
    const metricsMock = () => ({ recordRedisFailOpen: jest.fn() });

    it('조회가 실패하면 get_failed 로 한 번 센다', async () => {
      const metrics = metricsMock();
      const limiter = new PasswordRecheckFailureLimiterService(
        { get: jest.fn().mockRejectedValue(new Error('redis down')) } as never,
        undefined,
        metrics as never,
      );

      await expect(limiter.isBlocked(USER_ID)).resolves.toBe(false);

      expect(metrics.recordRedisFailOpen).toHaveBeenCalledTimes(1);
      expect(metrics.recordRedisFailOpen).toHaveBeenCalledWith(
        'password_recheck_failure_limit',
        'get_failed',
      );
    });

    it('기록이 실패하면 incr_failed 로 한 번 센다', async () => {
      const metrics = metricsMock();
      const limiter = new PasswordRecheckFailureLimiterService(
        { eval: jest.fn().mockRejectedValue(new Error('boom')) } as never,
        undefined,
        metrics as never,
      );

      await expect(limiter.recordFailure(USER_ID)).resolves.toBeUndefined();

      expect(metrics.recordRedisFailOpen).toHaveBeenCalledTimes(1);
      expect(metrics.recordRedisFailOpen).toHaveBeenCalledWith(
        'password_recheck_failure_limit',
        'incr_failed',
      );
    });

    it('조회 · 기록이 성공하면 세지 않는다', async () => {
      const metrics = metricsMock();
      const limiter = new PasswordRecheckFailureLimiterService(
        {
          get: jest.fn().mockResolvedValue(null),
          eval: jest.fn().mockResolvedValue(1),
        } as never,
        undefined,
        metrics as never,
      );

      await limiter.isBlocked(USER_ID);
      await limiter.recordFailure(USER_ID);

      expect(metrics.recordRedisFailOpen).not.toHaveBeenCalled();
    });

    it('Redis 가 없으면 세지 않는다', async () => {
      const metrics = metricsMock();
      const limiter = new PasswordRecheckFailureLimiterService(
        undefined,
        undefined,
        metrics as never,
      );

      await limiter.isBlocked(USER_ID);
      await limiter.recordFailure(USER_ID);

      expect(metrics.recordRedisFailOpen).not.toHaveBeenCalled();
    });
  });

  it('Lua 스크립트는 첫 실패이거나 TTL 이 없을 때만 창 길이 TTL 을 건다', () => {
    expect(RECORD_PASSWORD_RECHECK_FAILURE_LUA).toContain("redis.call('INCR'");
    expect(RECORD_PASSWORD_RECHECK_FAILURE_LUA).toContain(
      "c == 1 or redis.call('TTL', KEYS[1]) == -1",
    );
  });

  it('Lua 스크립트는 채팅 채널 서명 실패 카운터와 같다(복제본이 어긋나지 않게 한다)', () => {
    expect(RECORD_PASSWORD_RECHECK_FAILURE_LUA).toBe(
      RECORD_SIGNATURE_FAILURE_LUA,
    );
  });
});

describe('assertRecheckNotBlocked', () => {
  it('한도에 닿은 사용자는 429 RATE_LIMITED 본문으로 막는다', async () => {
    const limiter = { isBlocked: jest.fn().mockResolvedValue(true) };
    const err: unknown = await assertRecheckNotBlocked(limiter, 'user-1').catch(
      (err_: unknown) => err_,
    );
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(429);
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'RATE_LIMITED',
    });
    expect(limiter.isBlocked).toHaveBeenCalledWith('user-1');
  });

  it('한도 아래면 그냥 지나간다', async () => {
    const limiter = { isBlocked: jest.fn().mockResolvedValue(false) };
    await expect(
      assertRecheckNotBlocked(limiter, 'user-1'),
    ).resolves.toBeUndefined();
  });
});

describe('recheckTooManyRequestsDescription', () => {
  it('라우트 한도와 사용자 한도 · 창 길이를 상수에서 채운다', () => {
    const text = recheckTooManyRequestsDescription(5);
    expect(text).toContain('라우트별 분당 5회');
    expect(text).toContain(
      `최근 ${PASSWORD_RECHECK_FAILURE_WINDOW_SEC / 60}분 안에`,
    );
    expect(text).toContain(`${PASSWORD_RECHECK_FAILURE_LIMIT_PER_MIN}번 틀려`);
  });
});
