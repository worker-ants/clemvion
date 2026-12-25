import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { createHash } from 'crypto';
import { RefreshToken } from './entities/refresh-token.entity';
import { SessionsService } from './sessions.service';
import { UsersService } from '../users/users.service';
import { TotpService } from './totp.service';
import { LoginHistoryService } from './login-history.service';
import { PasswordRecheckFailureLimiterService } from './password-recheck-failure-limiter.service';

/** 시험이 직접 만드는 해시의 bcrypt cost. 제품보다 낮춘 이유는 `auth.service.spec.ts` 의 같은 상수에 적었다. */
const TEST_BCRYPT_COST = 4;

function hashRaw(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function makeToken(over: Partial<RefreshToken> = {}): RefreshToken {
  return {
    id: 'rt-id',
    userId: 'user-1',
    user: null as never,
    tokenHash: 'hash',
    familyId: 'fam-1',
    isRevoked: false,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    createdAt: new Date('2026-05-01T00:00:00Z'),
    deviceLabel: 'Chrome on macOS',
    userAgent: 'ua',
    ipAddress: '203.0.113.1',
    lastUsedAt: null,
    lastUsedIp: null,
    ...over,
  } as RefreshToken;
}

describe('SessionsService', () => {
  let service: SessionsService;
  let repo: {
    find: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
  };
  let usersService: jest.Mocked<UsersService>;
  let totpService: jest.Mocked<TotpService>;
  let loginHistory: { record: jest.Mock };
  let limiter: { isBlocked: jest.Mock; recordFailure: jest.Mock };

  beforeEach(async () => {
    limiter = {
      isBlocked: jest.fn().mockResolvedValue(false),
      recordFailure: jest.fn().mockResolvedValue(undefined),
    };
    repo = {
      find: jest.fn(),
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 0 }),
    };
    loginHistory = { record: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SessionsService,
        { provide: getRepositoryToken(RefreshToken), useValue: repo },
        {
          provide: UsersService,
          useValue: { findById: jest.fn() },
        },
        {
          provide: TotpService,
          useValue: { verifyForLogin: jest.fn() },
        },
        { provide: LoginHistoryService, useValue: loginHistory },
        { provide: PasswordRecheckFailureLimiterService, useValue: limiter },
      ],
    }).compile();

    service = module.get(SessionsService);
    usersService = module.get(UsersService);
    totpService = module.get(TotpService);
  });

  describe('listActiveSessions', () => {
    it('groups rows by family and marks current via cookie hash', async () => {
      const rawToken = 'plain-token-abc';
      const currentHash = hashRaw(rawToken);
      const famA = makeToken({
        id: 'a1',
        familyId: 'fam-A',
        tokenHash: currentHash,
      });
      const famAOlder = makeToken({
        id: 'a2',
        familyId: 'fam-A',
        tokenHash: 'other',
        createdAt: new Date('2026-04-01T00:00:00Z'),
      });
      const famB = makeToken({
        id: 'b1',
        familyId: 'fam-B',
        tokenHash: 'b-hash',
      });
      repo.find.mockResolvedValue([famA, famAOlder, famB]);
      repo.findOne.mockImplementation(
        ({ where }: { where: { tokenHash: string } }) => {
          return where.tokenHash === currentHash ? famA : null;
        },
      );

      const result = await service.listActiveSessions('user-1', rawToken);

      const ids = result.map((s) => s.familyId).sort();
      expect(ids).toEqual(['fam-A', 'fam-B']);
      const a = result.find((s) => s.familyId === 'fam-A');
      const b = result.find((s) => s.familyId === 'fam-B');
      expect(a?.isCurrent).toBe(true);
      expect(b?.isCurrent).toBe(false);
    });

    it('returns isCurrent=false for all when no refresh token cookie', async () => {
      repo.find.mockResolvedValue([makeToken({ familyId: 'fam-A' })]);
      const result = await service.listActiveSessions('user-1', null);
      expect(result[0].isCurrent).toBe(false);
    });
  });

  describe('revokeFamily', () => {
    const user = {
      id: 'user-1',
      passwordHash: 'will-set',
      twoFactorEnabled: false,
      email: 'a@b.c',
    };

    beforeEach(async () => {
      user.passwordHash = await bcrypt.hash('correct-pw', TEST_BCRYPT_COST);
      usersService.findById.mockResolvedValue(user as never);
    });

    it('revokes the family and records a session_revoked event with correct password', async () => {
      repo.findOne.mockResolvedValue(makeToken({ familyId: 'fam-A' }));
      repo.update.mockResolvedValue({ affected: 2 });

      await service.revokeFamily(
        'user-1',
        'fam-A',
        { password: 'correct-pw' },
        {},
        null,
      );

      expect(repo.update).toHaveBeenCalledWith(
        { userId: 'user-1', familyId: 'fam-A' },
        { isRevoked: true },
      );
      expect(loginHistory.record).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          email: 'a@b.c',
          event: 'session_revoked',
          familyId: 'fam-A',
        }),
      );
    });

    it('returns 404 when family does not belong to user (information disclosure prevention)', async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(
        service.revokeFamily('user-1', 'fam-X', { password: 'pw' }, {}, null),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects with 401 on wrong password', async () => {
      repo.findOne.mockResolvedValue(makeToken({ familyId: 'fam-A' }));
      await expect(
        service.revokeFamily(
          'user-1',
          'fam-A',
          { password: 'wrong' },
          {},
          null,
        ),
      ).rejects.toThrow(UnauthorizedException);
    });

    /**
     * 코드값까지 본다 — 위 테스트는 예외 *클래스*만 단언하는데 재인증 실패는 조건별로
     * 다른 코드(`PASSWORD_INVALID`·`REAUTH_REQUIRED`·`REAUTH_NOT_AVAILABLE`)를 내므로
     * 클래스만으로는 코드가 뒤바뀌어도 통과한다. `changePassword` 가 두 조건을 한 코드로
     * 합친 채 오래 남아 있던 것이 정확히 이 사각이었다.
     *
     * 단언은 상수가 아니라 **리터럴**로 쓴다 — 상수를 참조하면 값이 통째로 바뀌어도
     * 테스트와 소스가 함께 움직여 아무것도 못 잡는다.
     */
    it('비밀번호 불일치 실패 코드는 PASSWORD_INVALID 다', async () => {
      repo.findOne.mockResolvedValue(makeToken({ familyId: 'fam-A' }));
      // 가드 단언은 catch **밖**에서 한다 — try 안에서 throw 하면 "reject 하지 않는"
      // 회귀가 났을 때 그 가드가 자기 catch 에 잡혀 `getResponse is not a function`
      // 이라는 무관한 메시지로 실패한다(RED 이긴 하나 진단이 거짓말을 한다).
      let thrown: unknown;
      try {
        await service.revokeFamily(
          'user-1',
          'fam-A',
          { password: 'wrong' },
          {},
          null,
        );
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(UnauthorizedException);
      const body = (thrown as UnauthorizedException).getResponse() as {
        code: string;
      };
      expect(body.code).toBe('PASSWORD_INVALID');
    });

    it('requires reauth input (400) when neither password nor totp provided', async () => {
      repo.findOne.mockResolvedValue(makeToken({ familyId: 'fam-A' }));
      await expect(
        service.revokeFamily('user-1', 'fam-A', {}, {}, null),
      ).rejects.toThrow(BadRequestException);
    });

    it('verifies TOTP for 2FA-enabled user', async () => {
      repo.findOne.mockResolvedValue(makeToken({ familyId: 'fam-A' }));
      usersService.findById.mockResolvedValue({
        id: 'user-1',
        passwordHash: null,
        twoFactorEnabled: true,
        email: 'a@b.c',
      } as never);
      totpService.verifyForLogin.mockResolvedValue(true);

      await service.revokeFamily(
        'user-1',
        'fam-A',
        { totpCode: '123456' },
        {},
        null,
      );
      expect(repo.update).toHaveBeenCalled();
    });

    it('refuses (403) when user has neither password nor 2FA (OAuth-only + no 2FA)', async () => {
      repo.findOne.mockResolvedValue(makeToken({ familyId: 'fam-A' }));
      usersService.findById.mockResolvedValue({
        id: 'user-1',
        passwordHash: null,
        twoFactorEnabled: false,
        email: 'a@b.c',
      } as never);

      await expect(
        service.revokeFamily('user-1', 'fam-A', { password: 'pw' }, {}, null),
      ).rejects.toThrow(ForbiddenException);
    });

    // [ai-review C-3 §3 W#2/W#3] self-revoke 방지 분기(currentRefreshToken) 커버리지.
    // 기존 호출이 5번째 인자를 생략(undefined)해 분기가 dead-path 였음.
    it('rejects self-revoke (400) when the target family is the current session', async () => {
      const rawToken = 'rt-current';
      const currentHash = hashRaw(rawToken);
      // owned 조회(userId+familyId)와 현재 family 해석(tokenHash) 두 findOne 분기.
      repo.findOne.mockImplementation(
        ({ where }: { where: Record<string, unknown> }) =>
          'tokenHash' in where
            ? makeToken({ familyId: 'fam-A', tokenHash: currentHash })
            : makeToken({ familyId: 'fam-A' }),
      );

      await expect(
        service.revokeFamily(
          'user-1',
          'fam-A',
          { password: 'correct-pw' },
          {},
          rawToken,
        ),
      ).rejects.toThrow(BadRequestException);
      // self-revoke 차단은 verifyReauth 이전에 발생 → revoke 미수행.
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('revokes a non-current family even when a current refresh token is present', async () => {
      const rawToken = 'rt-current';
      const currentHash = hashRaw(rawToken);
      repo.findOne.mockImplementation(
        ({ where }: { where: Record<string, unknown> }) =>
          'tokenHash' in where
            ? makeToken({ familyId: 'fam-current', tokenHash: currentHash })
            : makeToken({ familyId: 'fam-A' }),
      );
      repo.update.mockResolvedValue({ affected: 1 });

      await service.revokeFamily(
        'user-1',
        'fam-A',
        { password: 'correct-pw' },
        {},
        rawToken,
      );

      expect(repo.update).toHaveBeenCalledWith(
        { userId: 'user-1', familyId: 'fam-A' },
        { isRevoked: true },
      );
    });
  });

  describe('revokeOtherFamilies', () => {
    it('preserves current family and reports revoked count', async () => {
      const user = {
        id: 'user-1',
        passwordHash: await bcrypt.hash('correct-pw', TEST_BCRYPT_COST),
        twoFactorEnabled: false,
        email: 'a@b.c',
      };
      usersService.findById.mockResolvedValue(user as never);

      const rawToken = 'rt-current';
      const currentHash = hashRaw(rawToken);
      repo.findOne.mockResolvedValue(
        makeToken({ familyId: 'fam-current', tokenHash: currentHash }),
      );
      repo.update.mockResolvedValue({ affected: 3 });

      const result = await service.revokeOtherFamilies(
        'user-1',
        rawToken,
        { password: 'correct-pw' },
        {},
      );

      expect(result.revoked).toBe(3);
      // The Not(currentFamilyId) clause is opaque to jest's deep-equality matcher,
      // so we just assert update was called and inspect the criteria object.
      const [criteria] = repo.update.mock.calls[0];
      expect((criteria as { userId: string }).userId).toBe('user-1');
    });

    it('throws when current session cannot be resolved', async () => {
      const user = {
        id: 'user-1',
        passwordHash: await bcrypt.hash('pw', TEST_BCRYPT_COST),
        twoFactorEnabled: false,
        email: 'a@b.c',
      };
      usersService.findById.mockResolvedValue(user as never);
      repo.findOne.mockResolvedValue(null);

      await expect(
        service.revokeOtherFamilies('user-1', 'rt', { password: 'pw' }, {}),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('reauthenticate (W2 — 이메일 변경 재인증 진입점)', () => {
    it('user 없음 → UNAUTHENTICATED (401)', async () => {
      usersService.findById.mockResolvedValue(null as never);
      await expect(
        service.reauthenticate('ghost', { password: 'pw' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('정상 비밀번호 → resolve (verifyReauth 위임)', async () => {
      const hash = await bcrypt.hash('correct', TEST_BCRYPT_COST);
      usersService.findById.mockResolvedValue({
        id: 'user-1',
        passwordHash: hash,
        twoFactorEnabled: false,
        email: 'a@b.c',
      } as never);
      await expect(
        service.reauthenticate('user-1', { password: 'correct' }),
      ).resolves.toBeUndefined();
    });

    it('OAuth-only (no password, no 2FA) → REAUTH_NOT_AVAILABLE (403)', async () => {
      usersService.findById.mockResolvedValue({
        id: 'user-1',
        passwordHash: null,
        twoFactorEnabled: false,
        email: 'a@b.c',
      } as never);
      await expect(service.reauthenticate('user-1', {})).rejects.toThrow(
        ForbiddenException,
      );
    });

    /**
     * 이 응답은 Passkey 만 등록한 계정도 받는다(REQ-SESSION-026). 그 계정은 이미 2단계 인증
     * 수단(Passkey)을 켰으므로 "2FA 활성화" 안내는 맞지 않는다. 안내는 비밀번호 설정과 TOTP
     * 켜기를 가리킨다(NERV Task `CLE-T-MFWBE1` 항목 3).
     */
    it('REAUTH_NOT_AVAILABLE 안내는 비밀번호 설정과 TOTP 를 가리키고 2FA 를 말하지 않는다', async () => {
      usersService.findById.mockResolvedValue({
        id: 'user-1',
        passwordHash: null,
        twoFactorEnabled: false,
        email: 'a@b.c',
      } as never);
      const err: unknown = await service
        .reauthenticate('user-1', {})
        .catch((err_: unknown) => err_);
      const body = (err as ForbiddenException).getResponse() as {
        code: string;
        message: string;
      };
      expect(body.code).toBe('REAUTH_NOT_AVAILABLE');
      expect(body.message).toContain('password');
      expect(body.message).toContain('TOTP');
      expect(body.message).not.toMatch(/2FA|two-factor/i);
    });
  });

  /**
   * 세션 강제 종료 · 이메일 변경 재인증의 실패도 비밀번호 재확인 실패 한도에 센다(NERV CLE-API-CONV-RATE 「비밀번호 재확인 실패
   * 한도」, CLE-T-RDTBZC). 두 경로가 한도 밖이면 탈취한 액세스 토큰으로 이 라우트에서 비밀번호를 계속 추측할 수 있다.
   * 비밀번호 없이 TOTP 만 켠 계정도 재인증에서 대조한 TOTP 실패를 센다(25차 Q2 A).
   */
  describe('verifyReauth 의 재확인 실패 한도 (CLE-T-RDTBZC)', () => {
    const pwUser = {
      id: 'user-1',
      passwordHash: 'will-set',
      twoFactorEnabled: false,
      email: 'a@b.c',
    };
    const totpOnlyUser = {
      id: 'user-2',
      passwordHash: null,
      twoFactorEnabled: true,
      twoFactorSecret: 'secret',
      email: 't@b.c',
    };

    async function codeOf(p: Promise<unknown>): Promise<{
      status: number;
      code: string;
    }> {
      const err: unknown = await p.then(
        () => undefined,
        (err_: unknown) => err_,
      );
      expect(err).toBeInstanceOf(HttpException);
      const res = (err as HttpException).getResponse() as { code: string };
      return { status: (err as HttpException).getStatus(), code: res.code };
    }

    beforeEach(async () => {
      pwUser.passwordHash = await bcrypt.hash('correct-pw', TEST_BCRYPT_COST);
      repo.findOne.mockResolvedValue(makeToken({ familyId: 'fam-A' }));
    });

    it('틀린 비밀번호는 401 PASSWORD_INVALID 이고 사용자 카운터에 하나를 센다', async () => {
      usersService.findById.mockResolvedValue(pwUser as never);
      expect(
        await codeOf(
          service.revokeFamily(
            'user-1',
            'fam-A',
            { password: 'wrong-pw' },
            {},
            null,
          ),
        ),
      ).toEqual({ status: 401, code: 'PASSWORD_INVALID' });
      expect(limiter.recordFailure).toHaveBeenCalledTimes(1);
      expect(limiter.recordFailure).toHaveBeenCalledWith('user-1');
    });

    it('맞힌 비밀번호는 세지 않는다', async () => {
      usersService.findById.mockResolvedValue(pwUser as never);
      await service.revokeFamily(
        'user-1',
        'fam-A',
        { password: 'correct-pw' },
        {},
        null,
      );
      expect(limiter.isBlocked).toHaveBeenCalledWith('user-1');
      expect(limiter.recordFailure).not.toHaveBeenCalled();
    });

    it('TOTP 만 켠 계정의 틀린 코드는 401 TOTP_INVALID 이고 카운터에 센다', async () => {
      usersService.findById.mockResolvedValue(totpOnlyUser as never);
      totpService.verifyForLogin.mockResolvedValue(false);
      expect(
        await codeOf(
          service.revokeOtherFamilies(
            'user-2',
            'raw-refresh',
            { totpCode: '000000' },
            {},
          ),
        ),
      ).toEqual({ status: 401, code: 'TOTP_INVALID' });
      expect(limiter.recordFailure).toHaveBeenCalledWith('user-2');
    });

    it('TOTP 만 켠 계정이 맞힌 코드는 세지 않는다', async () => {
      usersService.findById.mockResolvedValue(totpOnlyUser as never);
      totpService.verifyForLogin.mockResolvedValue(true);
      await expect(
        service.reauthenticate('user-2', { totpCode: '123456' }),
      ).resolves.toBeUndefined();
      expect(limiter.isBlocked).toHaveBeenCalledWith('user-2');
      expect(totpService.verifyForLogin).toHaveBeenCalledTimes(1);
      expect(limiter.recordFailure).not.toHaveBeenCalled();
    });

    it('이메일 변경 재인증(reauthenticate)의 틀린 비밀번호도 같은 카운터에 센다', async () => {
      usersService.findById.mockResolvedValue(pwUser as never);
      expect(
        await codeOf(
          service.reauthenticate('user-1', { password: 'wrong-pw' }),
        ),
      ).toEqual({ status: 401, code: 'PASSWORD_INVALID' });
      expect(limiter.recordFailure).toHaveBeenCalledWith('user-1');
    });

    it('한도에 닿은 사용자는 맞는 비밀번호라도 대조 없이 429 RATE_LIMITED 이고 세션을 끝내지 않는다', async () => {
      usersService.findById.mockResolvedValue(pwUser as never);
      limiter.isBlocked.mockResolvedValue(true);
      expect(
        await codeOf(
          service.revokeFamily(
            'user-1',
            'fam-A',
            { password: 'correct-pw' },
            {},
            null,
          ),
        ),
      ).toEqual({ status: 429, code: 'RATE_LIMITED' });
      expect(repo.update).not.toHaveBeenCalled();
      expect(loginHistory.record).not.toHaveBeenCalled();
      expect(limiter.recordFailure).not.toHaveBeenCalled();
    });

    it('한도에 닿은 TOTP 만 켠 계정은 코드를 대조하지 않는다', async () => {
      usersService.findById.mockResolvedValue(totpOnlyUser as never);
      limiter.isBlocked.mockResolvedValue(true);
      expect(
        await codeOf(service.reauthenticate('user-2', { totpCode: '123456' })),
      ).toEqual({ status: 429, code: 'RATE_LIMITED' });
      expect(totpService.verifyForLogin).not.toHaveBeenCalled();
      expect(usersService.findById).toHaveBeenCalledTimes(1);
    });

    it('재인증 수단이 없는 계정은 한도보다 먼저 403 REAUTH_NOT_AVAILABLE 이다', async () => {
      usersService.findById.mockResolvedValue({
        ...pwUser,
        passwordHash: null,
      } as never);
      limiter.isBlocked.mockResolvedValue(true);
      expect(await codeOf(service.reauthenticate('user-1', {}))).toEqual({
        status: 403,
        code: 'REAUTH_NOT_AVAILABLE',
      });
      expect(limiter.isBlocked).not.toHaveBeenCalled();
    });

    it('재인증 값을 보내지 않은 400 REAUTH_REQUIRED 는 세지 않는다', async () => {
      usersService.findById.mockResolvedValue(pwUser as never);
      expect(await codeOf(service.reauthenticate('user-1', {}))).toEqual({
        status: 400,
        code: 'REAUTH_REQUIRED',
      });
      expect(limiter.recordFailure).not.toHaveBeenCalled();
    });
  });

  describe('revokeAllFamilies (비밀번호 변경 후)', () => {
    it('revokes all active families and records a bulk session_revoked', async () => {
      usersService.findById.mockResolvedValue({
        id: 'user-1',
        email: 'a@b.c',
      } as never);
      repo.update.mockResolvedValue({ affected: 4 });

      const result = await service.revokeAllFamilies('user-1', {
        ip: '9.9.9.9',
        userAgent: 'agent-x',
      });

      expect(result.revoked).toBe(4);
      // 현재 family 제외 없이 전부 revoke — userId + isRevoked:false 조건
      const [criteria, patch] = repo.update.mock.calls[0];
      expect((criteria as { userId: string }).userId).toBe('user-1');
      expect((criteria as { isRevoked: boolean }).isRevoked).toBe(false);
      expect((patch as { isRevoked: boolean }).isRevoked).toBe(true);
      // bulk → familyId=null 로 session_revoked 기록
      expect(loginHistory.record).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          event: 'session_revoked',
          familyId: null,
          ip: '9.9.9.9',
          userAgent: 'agent-x',
        }),
      );
    });

    it('manager 를 주면 refresh_token 갱신을 그 트랜잭션 매니저로 한다 (CLE-T-327K37)', async () => {
      usersService.findById.mockResolvedValue({
        id: 'user-1',
        email: 'a@b.c',
      } as never);
      const txnUpdate = jest.fn().mockResolvedValue({ affected: 2 });
      const manager = {
        getRepository: jest.fn().mockReturnValue({ update: txnUpdate }),
      };

      const result = await service.revokeAllFamilies(
        'user-1',
        {},
        manager as never,
      );

      expect(result.revoked).toBe(2);
      expect(manager.getRepository).toHaveBeenCalledWith(RefreshToken);
      expect(txnUpdate).toHaveBeenCalledWith(
        { userId: 'user-1', isRevoked: false },
        { isRevoked: true },
      );
      expect(repo.update).not.toHaveBeenCalled();
      // 이력은 호출자가 커밋 뒤에 남긴다.
      expect(loginHistory.record).not.toHaveBeenCalled();
    });

    it('recordBulkRevoked 는 familyId=null 인 session_revoked 를 남긴다 (CLE-T-327K37)', async () => {
      usersService.findById.mockResolvedValue({
        id: 'user-1',
        email: 'a@b.c',
      } as never);

      await service.recordBulkRevoked('user-1', { ip: '9.9.9.9' });

      expect(loginHistory.record).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          email: 'a@b.c',
          event: 'session_revoked',
          familyId: null,
        }),
      );
    });

    it('does not record session_revoked when nothing was revoked', async () => {
      usersService.findById.mockResolvedValue({
        id: 'user-1',
        email: 'a@b.c',
      } as never);
      repo.update.mockResolvedValue({ affected: 0 });

      const result = await service.revokeAllFamilies('user-1', {});

      expect(result.revoked).toBe(0);
      expect(loginHistory.record).not.toHaveBeenCalled();
    });

    it('throws UnauthorizedException when user is missing', async () => {
      usersService.findById.mockResolvedValue(null as never);
      await expect(service.revokeAllFamilies('ghost', {})).rejects.toThrow(
        UnauthorizedException,
      );
      expect(repo.update).not.toHaveBeenCalled();
    });
  });
});
