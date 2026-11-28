import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, MoreThan, Not, Repository } from 'typeorm';
import { createHash } from 'crypto';
import { comparePassword } from '../../common/utils/password.util';
import { RefreshToken } from './entities/refresh-token.entity';
import { UsersService } from '../users/users.service';
import { TotpService } from './totp.service';
import { LoginHistoryService } from './login-history.service';
import { RevokeSessionDto } from './dto/requests/revoke-session.dto';
import { SessionDto } from './dto/responses/session.dto';
import { deriveDeviceLabel } from './utils/device-label';
import type { AuthContext } from './types/auth-context';
import { AUTH_ERROR_BODIES } from './auth-error-bodies';
import { PasswordRecheckFailureLimiterService } from './password-recheck-failure-limiter.service';

@Injectable()
export class SessionsService {
  constructor(
    @InjectRepository(RefreshToken)
    private readonly refreshTokenRepository: Repository<RefreshToken>,
    private readonly usersService: UsersService,
    private readonly totpService: TotpService,
    private readonly loginHistory: LoginHistoryService,
    private readonly recheckLimiter: PasswordRecheckFailureLimiterService,
  ) {}

  /**
   * 사용자의 활성 세션을 family 단위로 묶어 반환한다.
   * 같은 family 의 가장 최근 row 메타데이터를 노출한다.
   */
  async listActiveSessions(
    userId: string,
    currentRefreshToken: string | null,
  ): Promise<SessionDto[]> {
    const [rows, currentFamilyId] = await Promise.all([
      this.refreshTokenRepository.find({
        where: {
          userId,
          isRevoked: false,
          expiresAt: MoreThan(new Date()),
        },
        order: { createdAt: 'DESC' },
      }),
      currentRefreshToken !== null
        ? this.resolveCurrentFamilyId(currentRefreshToken)
        : Promise.resolve<string | null>(null),
    ]);

    const grouped = new Map<string, RefreshToken>();
    for (const row of rows) {
      const existing = grouped.get(row.familyId);
      if (!existing) {
        grouped.set(row.familyId, row);
        continue;
      }
      grouped.set(row.familyId, pickNewer(row, existing));
    }

    return Array.from(grouped.values()).map((row) =>
      this.toDto(row, currentFamilyId),
    );
  }

  /**
   * 단일 세션(family) 강제 종료. 본인 인증 필수.
   *
   * `currentRefreshToken` 이 주어지면 self-revoke 시도를 API 레벨에서 차단한다.
   * (현재 세션은 /auth/logout 으로 종료해야 한다.)
   */
  async revokeFamily(
    userId: string,
    familyId: string,
    auth: RevokeSessionDto,
    ctx: AuthContext,
    currentRefreshToken: string | null,
  ): Promise<void> {
    const owned = await this.refreshTokenRepository.findOne({
      where: { userId, familyId },
    });
    if (!owned) {
      // 정보 누출 방지: 타인의 family 든 없는 family 든 동일하게 404
      throw new NotFoundException({
        code: 'SESSION_NOT_FOUND',
        message: 'Session not found.',
      });
    }

    if (currentRefreshToken) {
      const currentFamilyId =
        await this.resolveCurrentFamilyId(currentRefreshToken);
      if (currentFamilyId && currentFamilyId === familyId) {
        throw new BadRequestException({
          code: 'CANNOT_REVOKE_CURRENT_SESSION',
          message: 'The current session cannot be revoked. Sign out instead.',
        });
      }
    }

    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
    }
    await this.verifyReauth(user, auth);

    await this.refreshTokenRepository.update(
      { userId, familyId },
      { isRevoked: true },
    );

    await this.loginHistory.record({
      userId,
      email: user.email,
      event: 'session_revoked',
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      familyId,
    });
  }

  /**
   * 현재 세션을 제외한 모든 활성 세션을 종료한다.
   */
  async revokeOtherFamilies(
    userId: string,
    currentRefreshToken: string,
    auth: RevokeSessionDto,
    ctx: AuthContext,
  ): Promise<{ revoked: number }> {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
    }
    await this.verifyReauth(user, auth);

    const currentFamilyId =
      await this.resolveCurrentFamilyId(currentRefreshToken);
    if (!currentFamilyId) {
      throw new BadRequestException({
        code: 'CURRENT_SESSION_REQUIRED',
        message:
          'The current session cannot be identified. Sign in again and retry.',
      });
    }

    const result = await this.refreshTokenRepository.update(
      {
        userId,
        isRevoked: false,
        familyId: Not(currentFamilyId),
      },
      { isRevoked: true },
    );

    const revoked = result.affected ?? 0;
    if (revoked > 0) {
      // bulk revoke 는 단일 familyId 가 없으므로 familyId=null 로 기록.
      // failureReason 은 "실패 원인" 의미라 성공 이벤트엔 사용하지 않는다.
      await this.loginHistory.record({
        userId,
        email: user.email,
        event: 'session_revoked',
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        familyId: null,
      });
    }
    return { revoked };
  }

  /**
   * 사용자의 **모든** 활성 family 를 revoke 한다 (비밀번호 변경 후 호출, CLE-ACCT-SESSION-TOKEN).
   *
   * 비밀번호 변경(`POST /users/me/change-password`)은 변경 직전 `currentPassword` 로 본인
   * 확인이 끝났으므로 별도 재인증(`verifyReauth`)을 요구하지 않는다 — 현재 family 제외 없이
   * 전부 revoke 하고, 호출자(controller)가 현재 디바이스에 새 세션을 재발급한다(Rationale 2.3.C).
   * revoke 가 1건 이상이면 `login_history` 에 `session_revoked`(bulk, `familyId=null`) 를 기록해
   * data-flow §1.2(session_revoked emitter = SessionsService) 일관성을 유지한다.
   *
   * `manager` 를 주면 refresh_token 갱신을 그 트랜잭션 안에서 하고 `session_revoked` 이력은
   * 남기지 않는다(미인증 계정 소셜 연결의 점유 UPDATE 와 원자적으로 묶는 용도, CLE-T-327K37).
   * 이력은 트랜잭션 커밋 뒤에 호출자가 `recordBulkRevoked` 로 남긴다. 커밋 전에 남기면
   * 롤백된 폐기의 이력만 남는다. 생략하면 기존 동작이다.
   *
   * @returns `{ revoked }` — revoke 된 row 수.
   */
  async revokeAllFamilies(
    userId: string,
    ctx: AuthContext,
    manager?: EntityManager,
  ): Promise<{ revoked: number }> {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
    }

    const tokenRepo = manager
      ? manager.getRepository(RefreshToken)
      : this.refreshTokenRepository;
    const result = await tokenRepo.update(
      { userId, isRevoked: false },
      { isRevoked: true },
    );

    const revoked = result.affected ?? 0;
    if (revoked > 0 && !manager) {
      await this.recordBulkRevoked(userId, ctx, user.email);
    }
    return { revoked };
  }

  /**
   * 일괄 폐기 이력(`session_revoked`, `familyId=null`)을 남긴다. bulk revoke 는 단일 familyId 가
   * 없어 revokeOtherFamilies 와 같이 null 로 기록한다. `revokeAllFamilies` 에 `manager` 를 준
   * 호출자가 트랜잭션 커밋 뒤에 부른다.
   */
  async recordBulkRevoked(
    userId: string,
    ctx: AuthContext,
    email?: string,
  ): Promise<void> {
    const resolvedEmail =
      email ?? (await this.usersService.findById(userId))?.email;
    if (!resolvedEmail) return;
    await this.loginHistory.record({
      userId,
      email: resolvedEmail,
      event: 'session_revoked',
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
      familyId: null,
    });
  }

  /**
   * 본인 재인증 (민감 작업 step-up). 세션 강제 종료와 동일 계약을 재사용한다 —
   * `password` 또는 `totpCode` (password 없는 2FA 사용자). 둘 다 없는 OAuth-only 는
   * `REAUTH_NOT_AVAILABLE`. 이메일 변경 시작(CLE-ACCT-SIGNIN 「이메일 변경」)이 호출한다.
   *
   * WebAuthn 은 challenge/response step-up 이 필요해 본 동기 경로에서 미지원(verifyReauth
   * 와 동일 한계) — WebAuthn-only 계정은 password/TOTP 설정 후 재시도.
   *
   * @throws REAUTH_NOT_AVAILABLE / RATE_LIMITED / REAUTH_REQUIRED / PASSWORD_INVALID / TOTP_INVALID
   */
  async reauthenticate(userId: string, auth: RevokeSessionDto): Promise<void> {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
    }
    await this.verifyReauth(user, auth);
  }

  /**
   * 사용자 유형별 본인 재인증.
   *
   * 우선순위 (위에서부터 매치):
   *   1) `passwordHash` 보유 + `password` 입력 → comparePassword 헬퍼로 검증
   *   2) `twoFactorEnabled` + `totpCode` 입력 → TOTP 검증
   *   3) 둘 다 가진 사용자는 1 → 2 순으로 한 가지만 통과해도 된다
   *   4) 어느 자격증명도 없거나 미입력 → `REAUTH_REQUIRED`
   *
   * `passwordHash` 도 TOTP 도 없는 OAuth-only 사용자는 `REAUTH_NOT_AVAILABLE`
   * 로 차단한다. Passkey 만 등록한 계정도 여기에 든다(Passkey 로 하는 계정 재인증은
   * 지원하지 않는다). 이 사용자는 먼저 비밀번호를 설정하거나 TOTP 를 켜야 한다.
 
   *
   * 틀린 비밀번호 · TOTP 코드는 비밀번호 재확인과 같은 사용자 카운터(`PasswordRecheckFailureLimiterService`)에 센다.
   * 한도에 닿은 사용자는 창이 끝날 때까지 대조하지 않고 429 `RATE_LIMITED` 로 답한다. 맞힌 시도, 재인증 값을 보내지
   * 않은 요청(`REAUTH_REQUIRED`), 재인증 수단이 없는 계정(`REAUTH_NOT_AVAILABLE`)은 세지 않는다
   * (NERV CLE-API-CONV-RATE 「비밀번호 재확인 실패 한도」, CLE-T-RDTBZC).
   */
  private async verifyReauth(
    user: {
      id: string;
      passwordHash: string | null;
      twoFactorEnabled: boolean;
    },
    auth: RevokeSessionDto,
  ): Promise<void> {
    const hasPassword = !!user.passwordHash;
    const has2fa = user.twoFactorEnabled;

    if (!hasPassword && !has2fa) {
      throw new ForbiddenException({
        code: 'REAUTH_NOT_AVAILABLE',
        message: 'Set a password or turn on TOTP before doing this.',
      });
    }

    if (await this.recheckLimiter.isBlocked(user.id)) {
      throw new HttpException(
        { ...AUTH_ERROR_BODIES.recheckRateLimited },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    if (hasPassword && auth.password) {
      const ok = await comparePassword(auth.password, user.passwordHash!);
      if (ok) return;
      await this.recheckLimiter.recordFailure(user.id);
      throw new UnauthorizedException({ ...AUTH_ERROR_BODIES.passwordInvalid });
    }

    if (has2fa && auth.totpCode) {
      const userFull = await this.usersService.findById(user.id);
      if (!userFull) {
        throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
      }
      const ok = await this.totpService.verifyForLogin(userFull, auth.totpCode);
      if (ok) return;
      await this.recheckLimiter.recordFailure(user.id);
      throw new UnauthorizedException({ ...AUTH_ERROR_BODIES.totpInvalid });
    }

    throw new BadRequestException({
      code: 'REAUTH_REQUIRED',
      message: hasPassword
        ? 'Confirm your password to continue.'
        : 'Enter your two-factor authentication code to continue.',
    });
  }

  private async resolveCurrentFamilyId(
    refreshToken: string,
  ): Promise<string | null> {
    if (!refreshToken) return null;
    const hash = createHash('sha256').update(refreshToken).digest('hex');
    const row = await this.refreshTokenRepository.findOne({
      where: { tokenHash: hash, isRevoked: false },
    });
    return row?.familyId ?? null;
  }

  private toDto(row: RefreshToken, currentFamilyId: string | null): SessionDto {
    return {
      familyId: row.familyId,
      deviceLabel: row.deviceLabel ?? deriveDeviceLabel(row.userAgent),
      ipAddress: row.lastUsedIp ?? row.ipAddress,
      lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      isCurrent: currentFamilyId !== null && row.familyId === currentFamilyId,
    };
  }
}

function pickNewer(a: RefreshToken, b: RefreshToken): RefreshToken {
  const ta = (a.lastUsedAt ?? a.createdAt).getTime();
  const tb = (b.lastUsedAt ?? b.createdAt).getTime();
  return ta >= tb ? a : b;
}
