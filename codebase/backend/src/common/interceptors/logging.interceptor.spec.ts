import { of } from 'rxjs';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { loggablePath, LoggingInterceptor } from './logging.interceptor';

/**
 * LoggingInterceptor 의 health probe 경로 로그 게이팅 (CLE-OBS-LOGGING 「로그 게이팅」).
 * - health probe 경로(/api/health, /api/health/live):
 *   성공(<400)은 HEALTH_CHECK_LOG=true 일 때만 INFO, 실패(>=400)는 항상 WARN.
 * - 그 외 경로: 기존 동작(항상 INFO).
 */
describe('LoggingInterceptor', () => {
  const buildConfig = (value?: string): ConfigService =>
    ({
      get: jest.fn((key: string) =>
        key === 'HEALTH_CHECK_LOG' ? value : undefined,
      ),
    }) as unknown as ConfigService;

  const buildContext = (url: string, statusCode: number) =>
    ({
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => ({ method: 'GET', url }),
        getResponse: () => ({ statusCode }),
      }),
    }) as any;

  const createHandler = (data: unknown) => ({ handle: () => of(data) });

  let logSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  const run = (interceptor: LoggingInterceptor, url: string, status: number) =>
    new Promise<void>((resolve) => {
      interceptor
        .intercept(buildContext(url, status), createHandler({ ok: true }))
        .subscribe(() => resolve());
    });

  describe('health probe 경로 (HEALTH_CHECK_LOG 미설정 → 기본 false)', () => {
    it('성공(200)은 로그하지 않는다 — /api/health', async () => {
      const interceptor = new LoggingInterceptor(buildConfig(undefined));
      await run(interceptor, '/api/health', 200);
      expect(logSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('성공(200)은 로그하지 않는다 — /api/health/live', async () => {
      const interceptor = new LoggingInterceptor(buildConfig('false'));
      await run(interceptor, '/api/health/live', 200);
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('실패(503)는 HEALTH_CHECK_LOG 와 무관하게 WARN 으로 항상 로그한다', async () => {
      const interceptor = new LoggingInterceptor(buildConfig(undefined));
      await run(interceptor, '/api/health', 503);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toContain('GET /api/health 503');
      expect(logSpy).not.toHaveBeenCalled();
    });

    // 경계값 커버리지: >=400 조건의 경계값과 인접값 검증
    it('실패(400) — 경계값: WARN 로그한다', async () => {
      const interceptor = new LoggingInterceptor(buildConfig(undefined));
      await run(interceptor, '/api/health', 400);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toContain('GET /api/health 400');
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('성공(399) — 경계값 바로 아래: WARN 하지 않는다', async () => {
      const interceptor = new LoggingInterceptor(buildConfig(undefined));
      await run(interceptor, '/api/health', 399);
      expect(warnSpy).not.toHaveBeenCalled();
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('실패(401) — 인증 오류: WARN 로그한다', async () => {
      const interceptor = new LoggingInterceptor(buildConfig(undefined));
      await run(interceptor, '/api/health', 401);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toContain('GET /api/health 401');
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('실패(404) — 미발견: WARN 로그한다', async () => {
      const interceptor = new LoggingInterceptor(buildConfig(undefined));
      await run(interceptor, '/api/health', 404);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toContain('GET /api/health 404');
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('실패(500) — 서버 오류: WARN 로그한다', async () => {
      const interceptor = new LoggingInterceptor(buildConfig(undefined));
      await run(interceptor, '/api/health', 500);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toContain('GET /api/health 500');
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('쿼리스트링이 붙어도 health 경로로 인식한다', async () => {
      const interceptor = new LoggingInterceptor(buildConfig(undefined));
      await run(interceptor, '/api/health?foo=1', 200);
      expect(logSpy).not.toHaveBeenCalled();
    });
  });

  describe('health probe 경로 (HEALTH_CHECK_LOG=true)', () => {
    it('성공(200)도 INFO 로 로그한다', async () => {
      const interceptor = new LoggingInterceptor(buildConfig('true'));
      await run(interceptor, '/api/health', 200);
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(logSpy.mock.calls[0][0]).toContain('GET /api/health 200');
    });

    it('실패(503)는 여전히 WARN 으로 로그한다', async () => {
      const interceptor = new LoggingInterceptor(buildConfig('true'));
      await run(interceptor, '/api/health/live', 503);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(logSpy).not.toHaveBeenCalled();
    });

    it.each(['True', 'TRUE', '  true  '])(
      '대소문자/공백 무관하게 %p 도 활성으로 해석한다',
      async (raw) => {
        const interceptor = new LoggingInterceptor(buildConfig(raw));
        await run(interceptor, '/api/health', 200);
        expect(logSpy).toHaveBeenCalledTimes(1);
      },
    );
  });

  describe('그 외 경로 (게이팅 미적용)', () => {
    it('성공(200)을 항상 INFO 로 로그한다', async () => {
      const interceptor = new LoggingInterceptor(buildConfig(undefined));
      await run(interceptor, '/api/workflows', 200);
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(logSpy.mock.calls[0][0]).toContain('GET /api/workflows 200');
    });

    it('HEALTH_CHECK_LOG 설정과 무관하게 비-health 경로는 항상 로그한다', async () => {
      const interceptor = new LoggingInterceptor(buildConfig('false'));
      await run(interceptor, '/api/health-records', 200);
      // /api/health-records 는 health probe 경로(정확 매치)가 아니므로 항상 로그
      expect(logSpy).toHaveBeenCalledTimes(1);
    });
  });

  // 전역 인터셉터는 WebSocket 게이트웨이 핸들러에도 붙는다(근거는 common/utils/http-context.ts).
  // 그 컨텍스트의 요청은 소켓이라 url 이 없다. 예전에는 여기서
  // `url.split` 이 TypeError 를 던져 `subscribe` 가 `exception` 으로 끝났다.
  describe('HTTP 가 아닌 컨텍스트 (WebSocket)', () => {
    const buildWsContext = () =>
      ({
        getType: () => 'ws',
        switchToHttp: () => ({
          getRequest: () => ({ id: 'socket-1', handshake: {} }),
          getResponse: () => ({ channel: 'execution:e-1' }),
        }),
      }) as any;

    it('던지지 않고 핸들러 결과를 그대로 넘기며 HTTP 로그를 남기지 않는다', async () => {
      const interceptor = new LoggingInterceptor(buildConfig('true'));
      const ack = { event: 'subscribed', data: { success: true } };
      const result = await new Promise<unknown>((resolve) => {
        interceptor
          .intercept(buildWsContext(), createHandler(ack))
          .subscribe((value) => resolve(value));
      });
      expect(result).toBe(ack);
      expect(logSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });
});

describe('loggablePath', () => {
  it.each([
    ['경로 변수가 없으면', '/a/b', undefined, '/a/b'],
    ['token 이름이 아니면', '/a/b', { id: 'b' }, '/a/b'],
    ['token 값을 가린다', '/a/fake-1/c', { inviteToken: 'fake-1' }, '/a/***/c'],
    [
      '웹훅 엔드포인트 경로를 가린다',
      '/api/hooks/fake-1/embed-config',
      { endpointPath: 'fake-1' },
      '/api/hooks/***/embed-config',
    ],
    ['인코딩한 값', '/a/fake%2B1', { token: 'fake+1' }, '/a/***'],
    ['디코딩할 수 없는 값', '/a/fake%ZZ', { token: 'fake%ZZ' }, '/a/***'],
  ])('%s', (_name, path, params, expected) => {
    expect(loggablePath(path, params)).toBe(expected);
  });
});
