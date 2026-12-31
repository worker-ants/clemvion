import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { LoginHistoryService } from './login-history.service';
import type { SessionDto } from './dto/responses/session-response.dto';
import type { LoginHistoryPageDto } from './dto/responses/login-history-response.dto';
import { REFRESH_COOKIE_PATH } from './utils/refresh-cookie';

const sample: SessionDto = {
  familyId: 'fam-1',
  deviceLabel: 'Chrome on macOS',
  ipAddress: '203.0.113.7',
  lastUsedAt: '2026-05-12T03:00:00Z',
  createdAt: '2026-05-10T22:00:00Z',
  expiresAt: '2026-05-17T22:00:00Z',
  isCurrent: false,
};

describe('SessionsController', () => {
  let controller: SessionsController;
  let sessionsService: jest.Mocked<SessionsService>;
  let loginHistoryService: jest.Mocked<LoginHistoryService>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [SessionsController],
      providers: [
        {
          provide: SessionsService,
          useValue: {
            listActiveSessions: jest.fn(),
            revokeFamily: jest.fn(),
            revokeOtherFamilies: jest.fn(),
          },
        },
        {
          provide: LoginHistoryService,
          useValue: { findForUser: jest.fn() },
        },
      ],
    }).compile();

    controller = module.get(SessionsController);
    sessionsService = module.get(SessionsService);
    loginHistoryService = module.get(LoginHistoryService);
  });

  /**
   * 현재 세션은 refresh cookie 로 가린다. 세션 라우트가 쿠키 Path 밖에 있으면 브라우저가 쿠키를 보내지
   * 않아 `isCurrent` · 현재 세션 종료 차단 · 다른 세션 종료가 모두 깨진다(CLE-T-ERAJ7P). 이 테스트는
   * 경로 선언만 고정하고, 브라우저 쿠키 규칙까지는 `test/session-revocation.e2e-spec.ts` 가 본다.
   */
  describe('세션 라우트는 refresh cookie Path 안에 있다', () => {
    const GLOBAL_PREFIX = 'api'; // main.ts 의 setGlobalPrefix

    function fullPath(handler: keyof SessionsController): string {
      const base = Reflect.getMetadata(
        PATH_METADATA,
        SessionsController,
      ) as string;
      const route = Reflect.getMetadata(
        PATH_METADATA,
        SessionsController.prototype[handler],
      ) as string;
      return (
        '/' +
        [GLOBAL_PREFIX, base, route]
          .filter((seg) => seg && seg !== '/')
          .join('/')
      );
    }

    it.each(['listSessions', 'revokeSession', 'revokeOtherSessions'] as const)(
      '%s',
      (handler) => {
        expect(fullPath(handler)).toMatch(
          new RegExp(`^${REFRESH_COOKIE_PATH}/`),
        );
      },
    );

    it('로그인 이력은 쿠키가 필요 없어 /api/users/me 아래에 남는다', () => {
      expect(fullPath('getLoginHistory')).toBe('/api/users/me/login-history');
    });
  });

  describe('listSessions', () => {
    it('passes through refreshToken cookie to service', async () => {
      sessionsService.listActiveSessions.mockResolvedValue([sample]);
      const req = { cookies: { refreshToken: 'cookie-val' }, headers: {} };

      const result = await controller.listSessions(
        { sub: 'u' } as never,
        req as never,
      );

      expect(result).toEqual({ data: { items: [sample] } });
      expect(sessionsService.listActiveSessions).toHaveBeenCalledWith(
        'u',
        'cookie-val',
      );
    });

    it('forwards null when no refresh cookie', async () => {
      sessionsService.listActiveSessions.mockResolvedValue([]);
      await controller.listSessions(
        { sub: 'u' } as never,
        { cookies: {}, headers: {} } as never,
      );
      expect(sessionsService.listActiveSessions).toHaveBeenCalledWith(
        'u',
        null,
      );
    });
  });

  describe('revokeSession', () => {
    it('passes familyId and ctx to service, then returns refreshed list', async () => {
      // CLE-ACCT-SESSION REQ-SESSION-018 — CF-Connecting-IP 신뢰는 기본 off 라, CF 헤더에서 IP 추출을 검증하려면
      // 명시 활성화한다. (테스트 후 원복)
      const prevTrustCf = process.env.TRUST_CF_CONNECTING_IP;
      process.env.TRUST_CF_CONNECTING_IP = 'true';
      try {
        sessionsService.revokeFamily.mockResolvedValue();
        sessionsService.listActiveSessions.mockResolvedValue([sample]);
        const req = {
          cookies: { refreshToken: 'cookie-val' },
          headers: {
            'user-agent': 'curl/8.4.0',
            'cf-connecting-ip': '198.51.100.9',
          },
        };

        const result = await controller.revokeSession(
          { sub: 'u' } as never,
          'fam-1',
          { password: 'pw' },
          req as never,
        );

        expect(sessionsService.revokeFamily).toHaveBeenCalledWith(
          'u',
          'fam-1',
          { password: 'pw' },
          expect.objectContaining({
            ip: '198.51.100.9',
            userAgent: 'curl/8.4.0',
          }),
          'cookie-val',
        );
        expect(result).toEqual({ data: { items: [sample] } });
      } finally {
        if (prevTrustCf === undefined)
          delete process.env.TRUST_CF_CONNECTING_IP;
        else process.env.TRUST_CF_CONNECTING_IP = prevTrustCf;
      }
    });
  });

  describe('revokeOtherSessions', () => {
    it('throws 400 when no current session cookie', async () => {
      const req = { cookies: {}, headers: {} };
      await expect(
        controller.revokeOtherSessions(
          { sub: 'u' } as never,
          { password: 'pw' },
          req as never,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(sessionsService.revokeOtherFamilies).not.toHaveBeenCalled();
    });

    it('proxies to service when cookie is present', async () => {
      sessionsService.revokeOtherFamilies.mockResolvedValue({ revoked: 2 });
      sessionsService.listActiveSessions.mockResolvedValue([sample]);
      const req = {
        cookies: { refreshToken: 'cookie-val' },
        headers: {},
      };

      await controller.revokeOtherSessions(
        { sub: 'u' } as never,
        { password: 'pw' },
        req as never,
      );

      expect(sessionsService.revokeOtherFamilies).toHaveBeenCalledWith(
        'u',
        'cookie-val',
        { password: 'pw' },
        expect.objectContaining({ ip: null, userAgent: null }),
      );
    });
  });

  describe('getLoginHistory', () => {
    const page: LoginHistoryPageDto = {
      items: [
        {
          id: 'h1',
          event: 'login_success',
          ipAddress: '203.0.113.7',
          deviceLabel: 'Chrome on macOS',
          failureReason: null,
          createdAt: '2026-05-12T03:00:00Z',
        },
      ],
      nextCursor: null,
    };

    it('parses limit/cursor and returns the page directly', async () => {
      loginHistoryService.findForUser.mockResolvedValue(page);
      const result = await controller.getLoginHistory(
        { sub: 'u' } as never,
        '25',
        '2026-04-01T00:00:00Z|abc',
      );
      expect(result).toEqual({ data: page });
      expect(loginHistoryService.findForUser).toHaveBeenCalledWith({
        userId: 'u',
        cursor: '2026-04-01T00:00:00Z|abc',
        limit: 25,
      });
    });

    it('drops malformed limit and defaults via service', async () => {
      loginHistoryService.findForUser.mockResolvedValue(page);
      await controller.getLoginHistory({ sub: 'u' } as never, 'abc');
      expect(loginHistoryService.findForUser).toHaveBeenCalledWith(
        expect.objectContaining({ limit: undefined }),
      );
    });
  });
});
