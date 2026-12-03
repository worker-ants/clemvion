import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  THROTTLER_LIMIT,
  THROTTLER_TTL,
} from '@nestjs/throttler/dist/throttler.constants';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthOauthService } from './auth-oauth.service';
import { TotpService } from './totp.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-action.const';
import type { JwtPayload } from '../../common/decorators';
import { SENSITIVE_ACTION_THROTTLE } from '../../common/constants/throttle';
import { AUTH_ERROR_BODIES } from './auth-error-bodies';

describe('AuthController', () => {
  let controller: AuthController;
  let authService: jest.Mocked<AuthService>;
  let oauthService: jest.Mocked<AuthOauthService>;
  let totpService: jest.Mocked<TotpService>;
  let auditLogsService: jest.Mocked<AuditLogsService>;

  const mockRes = {
    cookie: jest.fn(),
    clearCookie: jest.fn(),
    redirect: jest.fn(),
    setHeader: jest.fn(),
  };

  const mockConfigService = {
    get: jest.fn().mockImplementation((key: string) => {
      if (key === 'app.frontendUrl') return 'http://frontend.test';
      return '';
    }),
  } as unknown as ConfigService;

  beforeEach(() => {
    jest.clearAllMocks();
    authService = {
      register: jest.fn(),
      verifyEmail: jest.fn(),
      login: jest.fn(),
      refresh: jest.fn(),
      loginWithTotp: jest.fn(),
      logout: jest.fn(),
      resendVerification: jest.fn(),
      verifyPasswordForUser: jest.fn(),
      startTwoFactorSetup: jest.fn(),
      disableTwoFactor: jest.fn(),
      switchWorkspace: jest.fn(),
    } as unknown as jest.Mocked<AuthService>;

    oauthService = {
      beginAuth: jest.fn(),
      handleCallback: jest.fn(),
      getEnabledProviders: jest.fn(),
    } as unknown as jest.Mocked<AuthOauthService>;

    totpService = {
      setup: jest.fn(),
      verifyAndEnable: jest.fn(),
      verifyForLogin: jest.fn(),
      verifyForDisable: jest.fn(),
      disableUnchecked: jest.fn(),
    } as unknown as jest.Mocked<TotpService>;

    auditLogsService = {
      record: jest.fn(),
    } as unknown as jest.Mocked<AuditLogsService>;

    controller = new AuthController(
      authService,
      mockConfigService,
      oauthService,
      totpService,
      auditLogsService,
    );
  });

  describe('switchWorkspace', () => {
    it('re-issues only the access token (no refresh rotation) and returns it', async () => {
      const user = { sub: 'user-1' } as never;
      authService.switchWorkspace.mockResolvedValue({
        accessToken: 'switched-access',
      });

      const result = await controller.switchWorkspace(user, 'ws-target');

      expect(authService.switchWorkspace).toHaveBeenCalledWith(
        'user-1',
        'ws-target',
      );
      expect(result).toEqual({ data: { accessToken: 'switched-access' } });
      // 전환은 refresh cookie 를 건드리지 않는다(access token 만 재발급).
      expect(mockRes.cookie).not.toHaveBeenCalled();
    });
  });

  describe('쿠키 수명 (CLE-T-BYCGF1)', () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const req = {} as never;

    it.each([
      [true, 30],
      [false, 7],
      [undefined, 7],
    ])(
      'login: rememberMe=%s 이면 쿠키 maxAge 는 %i일이다',
      async (rememberMe, days) => {
        authService.login.mockResolvedValue({
          accessToken: 'a',
          refreshToken: 'r',
        } as never);

        await controller.login({ rememberMe } as never, req, mockRes as never);

        expect(mockRes.cookie).toHaveBeenLastCalledWith(
          'refreshToken',
          'r',
          expect.objectContaining({ maxAge: days * DAY_MS }),
        );
      },
    );

    it('register: 초대 가입은 7일 쿠키를 발급한다', async () => {
      authService.register.mockResolvedValue({
        message: 'ok',
        accessToken: 'a',
        refreshToken: 'r',
      } as never);

      await controller.register({} as never, req, mockRes as never);

      expect(mockRes.cookie).toHaveBeenLastCalledWith(
        'refreshToken',
        'r',
        expect.objectContaining({ maxAge: 7 * DAY_MS }),
      );
    });

    it('verifyEmail: 7일 쿠키를 발급한다', async () => {
      authService.verifyEmail.mockResolvedValue({
        accessToken: 'a',
        refreshToken: 'r',
      } as never);

      await controller.verifyEmail(
        { token: 't' } as never,
        req,
        mockRes as never,
      );

      expect(mockRes.cookie).toHaveBeenLastCalledWith(
        'refreshToken',
        'r',
        expect.objectContaining({ maxAge: 7 * DAY_MS }),
      );
    });
  });

  describe('loginTotp', () => {
    // 코드 확인은 AuthService 가 주입받은 TotpService 로 한다. 컨트롤러는 콜백을 넘기지 않는다(NERV Task CLE-T-4C2EKG).
    it('challengeToken · 코드 · 요청 맥락만 AuthService 에 넘긴다', async () => {
      authService.loginWithTotp.mockResolvedValue({
        accessToken: 'a',
        refreshToken: 'r',
        rememberMe: false,
      });

      await controller.loginTotp(
        { challengeToken: 'c', code: '123456' } as never,
        { ip: '203.0.113.9', headers: {} } as never,
        mockRes as never,
      );

      expect(authService.loginWithTotp).toHaveBeenCalledTimes(1);
      const args = authService.loginWithTotp.mock.calls[0];
      expect(args).toHaveLength(3);
      expect(args[0]).toBe('c');
      expect(args[1]).toBe('123456');
      expect(typeof args[2]).toBe('object');
      expect(totpService.verifyForLogin).not.toHaveBeenCalled();
    });

    it.each([
      [true, 30],
      [false, 7],
    ])(
      '쿠키 maxAge 는 발급한 토큰의 rememberMe=%s 를 따라 %i일이다 (CLE-T-BYCGF1)',
      async (rememberMe, days) => {
        authService.loginWithTotp.mockResolvedValue({
          accessToken: 'a',
          refreshToken: 'r',
          rememberMe,
        });

        const result = await controller.loginTotp(
          { challengeToken: 'c', code: '123456' } as never,
          {} as never,
          mockRes as never,
        );

        expect(result).toEqual({ data: { accessToken: 'a' } });
        expect(mockRes.cookie).toHaveBeenLastCalledWith(
          'refreshToken',
          'r',
          expect.objectContaining({ maxAge: days * 24 * 60 * 60 * 1000 }),
        );
      },
    );
  });

  describe('refresh', () => {
    it('should throw UnauthorizedException when no cookie token provided', async () => {
      const req = { cookies: {} } as never;
      await expect(controller.refresh(req, mockRes as never)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it.each([
      [true, 30],
      [false, 7],
    ])(
      '갱신 응답의 쿠키 maxAge 는 회전한 토큰의 rememberMe=%s 를 따라 %i일이다 (CLE-T-BYCGF1)',
      async (rememberMe, days) => {
        const req = { cookies: { refreshToken: 'valid-token' } } as never;
        authService.refresh.mockResolvedValue({
          accessToken: 'new-access',
          refreshToken: 'new-refresh',
          rememberMe,
        });

        await controller.refresh(req, mockRes as never);

        expect(mockRes.cookie).toHaveBeenLastCalledWith(
          'refreshToken',
          'new-refresh',
          expect.objectContaining({ maxAge: days * 24 * 60 * 60 * 1000 }),
        );
      },
    );

    it('should throw UnauthorizedException when cookies object is missing', async () => {
      const req = {} as never;
      await expect(controller.refresh(req, mockRes as never)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('should refresh tokens when cookie contains valid token', async () => {
      const req = { cookies: { refreshToken: 'valid-token' } } as never;
      authService.refresh.mockResolvedValue({
        accessToken: 'new-access',
        refreshToken: 'new-refresh',
        rememberMe: false,
      });

      const result = await controller.refresh(req, mockRes as never);

      expect(authService.refresh).toHaveBeenCalledWith(
        'valid-token',
        expect.objectContaining({ ip: null, userAgent: null }),
      );
      expect(result).toEqual({
        data: { accessToken: 'new-access' },
      });
      expect(mockRes.cookie).toHaveBeenCalledWith(
        'refreshToken',
        'new-refresh',
        // CLE-ACCT-SESSION-POLICY — path 를 /api/auth 로 축소(표면 한정). sameSite 는 COOKIE_SAMESITE
        // 기본 none.
        expect.objectContaining({
          httpOnly: true,
          path: '/api/auth',
          sameSite: 'none',
        }),
      );
    });

    // CLE-ACCT-SESSION-POLICY — CSRF: allowlist 외 Origin 의 강제 refresh 는 403 으로 선차단.
    it('rejects refresh from a disallowed Origin (CSRF defense)', async () => {
      const prev = process.env.CORS_ORIGINS;
      process.env.CORS_ORIGINS = 'https://app.example.com';
      try {
        const req = {
          cookies: { refreshToken: 'valid-token' },
          headers: { origin: 'https://evil.example' },
        } as never;
        await expect(controller.refresh(req, mockRes as never)).rejects.toThrow(
          /Origin not allowed/,
        );
        // 인증 로직 진입 전에 차단되어야 한다.
        expect(authService.refresh).not.toHaveBeenCalled();
      } finally {
        if (prev === undefined) delete process.env.CORS_ORIGINS;
        else process.env.CORS_ORIGINS = prev;
      }
    });

    // 04 후속 — 불투명 'null' Origin(sandbox iframe 등)은 wildcard 모드에서도 거부.
    it('rejects refresh from a null origin (sandbox iframe CSRF)', async () => {
      const prev = process.env.CORS_ORIGINS;
      delete process.env.CORS_ORIGINS; // wildcard 모드라도 'null' 은 거부돼야 함
      const prevFe = process.env.FRONTEND_URL;
      delete process.env.FRONTEND_URL;
      try {
        const req = {
          cookies: { refreshToken: 'valid-token' },
          headers: { origin: 'null' },
        } as never;
        await expect(controller.refresh(req, mockRes as never)).rejects.toThrow(
          /Origin not allowed/,
        );
        expect(authService.refresh).not.toHaveBeenCalled();
      } finally {
        if (prev === undefined) delete process.env.CORS_ORIGINS;
        else process.env.CORS_ORIGINS = prev;
        if (prevFe === undefined) delete process.env.FRONTEND_URL;
        else process.env.FRONTEND_URL = prevFe;
      }
    });

    // CLE-ACCT-SESSION-POLICY — allowlist 내 Origin 은 정상 통과.
    it('allows refresh from an allowlisted Origin', async () => {
      const prev = process.env.CORS_ORIGINS;
      process.env.CORS_ORIGINS = 'https://app.example.com';
      try {
        authService.refresh.mockResolvedValue({
          accessToken: 'a',
          refreshToken: 'r',
          rememberMe: false,
        });
        const req = {
          cookies: { refreshToken: 'valid-token' },
          headers: { origin: 'https://app.example.com' },
        } as never;
        const result = await controller.refresh(req, mockRes as never);
        expect(result).toEqual({ data: { accessToken: 'a' } });
      } finally {
        if (prev === undefined) delete process.env.CORS_ORIGINS;
        else process.env.CORS_ORIGINS = prev;
      }
    });
  });

  describe('resendVerification', () => {
    it('should delegate to authService and wrap the generic message', async () => {
      authService.resendVerification.mockResolvedValue({
        message: 'If an account exists and is not yet verified, ...',
      });

      const result = await controller.resendVerification({
        email: 'user@example.com',
      });

      expect(authService.resendVerification).toHaveBeenCalledWith(
        'user@example.com',
      );
      expect(result).toEqual({
        data: {
          message: 'If an account exists and is not yet verified, ...',
        },
      });
    });
  });

  describe('logout', () => {
    it('should clear cookie with path option', async () => {
      const req = { cookies: { refreshToken: 'token' } } as never;
      authService.logout.mockResolvedValue(undefined);

      await controller.logout(req, mockRes as never);

      expect(mockRes.clearCookie).toHaveBeenCalledWith('refreshToken', {
        path: '/api/auth',
      });
    });
  });

  describe('getOauthProviders', () => {
    // Cache-Control header is applied via @Header() decorator and verified
    // implicitly by NestJS — controller method just returns the payload.
    it('returns enabled providers', () => {
      oauthService.getEnabledProviders.mockReturnValue(['google']);
      expect(controller.getOauthProviders()).toEqual({
        data: { providers: ['google'] },
      });
    });

    it('returns empty list when no providers are configured', () => {
      oauthService.getEnabledProviders.mockReturnValue([]);
      expect(controller.getOauthProviders()).toEqual({
        data: { providers: [] },
      });
    });
  });

  describe('beginOauth', () => {
    it('redirects to the provider authorize URL', async () => {
      oauthService.beginAuth.mockResolvedValue({
        authUrl: 'https://provider/auth',
      });
      await controller.beginOauth(
        'google',
        'register',
        'true',
        mockRes as never,
      );
      expect(oauthService.beginAuth).toHaveBeenCalledWith('google', {
        mode: 'register',
        rememberMe: true,
      });
      expect(mockRes.redirect).toHaveBeenCalledWith('https://provider/auth');
    });

    it('defaults mode and rememberMe correctly', async () => {
      oauthService.beginAuth.mockResolvedValue({ authUrl: 'https://p' });
      await controller.beginOauth(
        'github',
        undefined,
        undefined,
        mockRes as never,
      );
      expect(oauthService.beginAuth).toHaveBeenCalledWith('github', {
        mode: 'login',
        rememberMe: false,
      });
    });
  });

  describe('oauthCallback', () => {
    it('redirects with success + token and sets refresh cookie', async () => {
      oauthService.handleCallback.mockResolvedValue({
        accessToken: 'A',
        refreshToken: 'R',
        rememberMe: false,
      });
      await controller.oauthCallback(
        'google',
        'code-1',
        'state-1',
        undefined,
        {} as never,
        mockRes as never,
      );
      expect(mockRes.cookie).toHaveBeenCalledWith(
        'refreshToken',
        'R',
        expect.objectContaining({ httpOnly: true }),
      );
      // decision A — access token 은 URL 에 싣지 않는다. refresh 쿠키만 설정하고
      // 프론트가 /auth/refresh 로 access token 을 발급받는다.
      expect(mockRes.redirect).toHaveBeenCalledWith(
        'http://frontend.test/callback?success=true',
      );
    });

    it('redirects with invalid_state when state or code missing', async () => {
      await controller.oauthCallback(
        'google',
        undefined,
        undefined,
        undefined,
        {} as never,
        mockRes as never,
      );
      expect(mockRes.redirect).toHaveBeenCalledWith(
        'http://frontend.test/callback?error=invalid_state',
      );
    });

    it('redirects with token_exchange_failed when provider returned error', async () => {
      await controller.oauthCallback(
        'google',
        undefined,
        undefined,
        'access_denied',
        {} as never,
        mockRes as never,
      );
      expect(mockRes.redirect).toHaveBeenCalledWith(
        'http://frontend.test/callback?error=token_exchange_failed',
      );
    });

    it('maps OAUTH_EMAIL_REQUIRED to email_required', async () => {
      const err = Object.assign(new Error('x'), {
        response: { code: 'OAUTH_EMAIL_REQUIRED' },
      });
      oauthService.handleCallback.mockRejectedValue(err);
      await controller.oauthCallback(
        'github',
        'c',
        's',
        undefined,
        {} as never,
        mockRes as never,
      );
      expect(mockRes.redirect).toHaveBeenCalledWith(
        'http://frontend.test/callback?error=email_required',
      );
    });

    it('maps OAUTH_ACCOUNT_AMBIGUOUS to server_error (CLE-T-SFWX84)', async () => {
      const err = Object.assign(new Error('ambiguous'), {
        response: { code: 'OAUTH_ACCOUNT_AMBIGUOUS' },
      });
      oauthService.handleCallback.mockRejectedValue(err);
      await controller.oauthCallback(
        'google',
        'c',
        's',
        undefined,
        {} as never,
        mockRes as never,
      );
      expect(mockRes.redirect).toHaveBeenCalledWith(
        'http://frontend.test/callback?error=server_error',
      );
    });

    it('maps OAUTH_STATE_MISMATCH to invalid_state', async () => {
      const err = Object.assign(new Error('x'), {
        response: { code: 'OAUTH_STATE_MISMATCH' },
      });
      oauthService.handleCallback.mockRejectedValue(err);
      await controller.oauthCallback(
        'google',
        'c',
        's',
        undefined,
        {} as never,
        mockRes as never,
      );
      expect(mockRes.redirect).toHaveBeenCalledWith(
        'http://frontend.test/callback?error=invalid_state',
      );
    });

    it('falls back to server_error for unknown errors', async () => {
      oauthService.handleCallback.mockRejectedValue(new Error('boom'));
      await controller.oauthCallback(
        'google',
        'c',
        's',
        undefined,
        {} as never,
        mockRes as never,
      );
      expect(mockRes.redirect).toHaveBeenCalledWith(
        'http://frontend.test/callback?error=server_error',
      );
    });
  });

  // [Spec Auth §4.1 / Rationale 4.1.B] 2FA enable/disable 감사 — 액터의 현재
  // 세션 workspaceId 에 귀속.
  describe('2FA audit logging', () => {
    const payload: JwtPayload = {
      sub: 'user-uuid',
      email: 'u@example.com',
      workspaceId: 'ws-uuid',
      role: 'owner',
    };

    // extractClientIp: CF-신뢰 off 기본 → X-Forwarded-For 첫 IP.
    const mock2faReq = {
      headers: { 'x-forwarded-for': '5.5.5.5' },
      ip: '5.5.5.5',
      socket: {},
    } as never;

    beforeEach(() => {
      // 테스트 격리: CF 신뢰 env leak 시 IP 단언이 깨질 수 있어 off(부재)로 고정.
      delete process.env.TRUST_CF_CONNECTING_IP;
    });

    it('setup2fa 는 비밀번호 확인과 설정 시작을 AuthService 에 맡기고 secret 은 응답에 넣지 않는다', async () => {
      authService.startTwoFactorSetup.mockResolvedValue({
        secret: 'SECRET',
        otpauthUrl: 'otpauth://totp/x?secret=SECRET',
        qrCodeDataUrl: 'data:image/png;base64,AA',
      });

      const result = await controller.setup2fa(payload, {
        password: 'OldP@ssw0rd1',
      });

      // 비밀번호 → 설정 시작 순서는 AuthService.startTwoFactorSetup 한 메서드가 지킨다(auth.service.spec 이 고정).
      expect(authService.startTwoFactorSetup).toHaveBeenCalledWith(
        'user-uuid',
        'OldP@ssw0rd1',
      );
      expect(totpService.setup).not.toHaveBeenCalled();
      expect(result).toEqual({
        data: {
          otpauthUrl: 'otpauth://totp/x?secret=SECRET',
          qrCodeDataUrl: 'data:image/png;base64,AA',
        },
      });
    });

    it('records user.2fa_enabled (with ipAddress) on verify2fa', async () => {
      totpService.verifyAndEnable.mockResolvedValue({
        recoveryCodes: ['a', 'b'],
      });

      await controller.verify2fa(payload, { code: '123456' }, mock2faReq);

      expect(totpService.verifyAndEnable).toHaveBeenCalledWith(
        'user-uuid',
        '123456',
      );
      expect(auditLogsService.record).toHaveBeenCalledWith({
        workspaceId: 'ws-uuid',
        userId: 'user-uuid',
        action: AUDIT_ACTIONS.USER_2FA_ENABLED,
        resourceType: 'user',
        resourceId: 'user-uuid',
        details: { method: 'totp' },
        ipAddress: '5.5.5.5',
      });
    });

    it('does not record an audit log when verify2fa code is invalid', async () => {
      totpService.verifyAndEnable.mockRejectedValue(
        new UnauthorizedException('TOTP_INVALID'),
      );

      await expect(
        controller.verify2fa(payload, { code: '000000' }, mock2faReq),
      ).rejects.toThrow(UnauthorizedException);
      expect(auditLogsService.record).not.toHaveBeenCalled();
    });

    it('records user.2fa_disabled (with ipAddress) on disable2fa after password and code reconfirm', async () => {
      authService.disableTwoFactor.mockResolvedValue(undefined);

      await controller.disable2fa(
        payload,
        { password: 'OldP@ssw0rd1', code: '123456' },
        mock2faReq,
      );

      // 재인증 순서는 AuthService.disableTwoFactor 한 메서드가 지킨다(auth.service.spec 이 고정).
      expect(authService.disableTwoFactor).toHaveBeenCalledWith(
        'user-uuid',
        'OldP@ssw0rd1',
        '123456',
      );
      expect(totpService.disableUnchecked).not.toHaveBeenCalled();
      expect(auditLogsService.record).toHaveBeenCalledWith({
        workspaceId: 'ws-uuid',
        userId: 'user-uuid',
        action: AUDIT_ACTIONS.USER_2FA_DISABLED,
        resourceType: 'user',
        resourceId: 'user-uuid',
        details: { method: 'totp' },
        ipAddress: '5.5.5.5',
      });
    });

    it('does not record an audit log when disable2fa password is wrong', async () => {
      authService.disableTwoFactor.mockRejectedValue(
        new UnauthorizedException({ ...AUTH_ERROR_BODIES.passwordInvalid }),
      );

      await expect(
        controller.disable2fa(
          payload,
          { password: 'WrongPass!', code: '123456' },
          mock2faReq,
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(auditLogsService.record).not.toHaveBeenCalled();
    });

    it('비밀번호가 맞아도 코드가 틀리면 감사 로그를 남기지 않는다', async () => {
      authService.disableTwoFactor.mockRejectedValue(
        new UnauthorizedException({ ...AUTH_ERROR_BODIES.totpInvalid }),
      );

      await expect(
        controller.disable2fa(
          payload,
          { password: 'OldP@ssw0rd1', code: '000000' },
          mock2faReq,
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(auditLogsService.record).not.toHaveBeenCalled();
    });
  });

  // 2FA 라우트는 비밀번호 · 인증 코드 추측을 막으려고 민감 tier(분당 10회)를 건다. 비밀번호를 다시 확인하는 라우트 전체는
  // password-recheck-throttle.spec.ts 가 고정하고 여기서는 2FA 컨트롤러의 세 라우트를 함께 본다.
  // 근거: NERV CLE-API-CONV §7, CLE-ACCT-SIGNIN 「TOTP 켜기」 (CLE-T-FRCRF7)
  describe('2FA throttle', () => {
    it.each(['setup2fa', 'verify2fa', 'disable2fa'] as const)(
      '%s 는 민감 tier(분당 10회) throttle 을 건다',
      (method) => {
        const handler = AuthController.prototype[method];
        expect(Reflect.getMetadata(`${THROTTLER_LIMIT}default`, handler)).toBe(
          SENSITIVE_ACTION_THROTTLE.default.limit,
        );
        expect(Reflect.getMetadata(`${THROTTLER_TTL}default`, handler)).toBe(
          SENSITIVE_ACTION_THROTTLE.default.ttl,
        );
      },
    );
  });
});
