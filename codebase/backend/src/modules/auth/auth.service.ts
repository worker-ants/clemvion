import {
  Injectable,
  BadRequestException,
  Logger,
  UnauthorizedException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, MoreThan, Repository } from 'typeorm';
import { v4 as uuidv4 } from 'uuid';
import { createHash } from 'crypto';
import { User } from '../users/entities/user.entity';
import { RefreshToken } from './entities/refresh-token.entity';
import { UsersService } from '../users/users.service';
import { normalizeEmail } from '../users/utils/normalize-email';
import { WebAuthnService } from './webauthn/webauthn.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { WorkspaceInvitationsService } from '../workspaces/workspace-invitations.service';
import { MailService } from '../mail/mail.service';
import {
  PASSWORD_VERIFY_CODES,
  comparePassword,
  hashPassword,
  validatePasswordStrength,
} from '../../common/utils/password.util';
import { NOT_A_MEMBER } from '../../common/constants/workspace-roles';
import { LoginHistoryService } from './login-history.service';
import { deriveDeviceLabel } from './utils/device-label';
import type { AuthContext } from './types/auth-context';
import { SessionsService } from './sessions.service';
import { TotpService } from './totp.service';
import {
  PasswordRecheckFailureLimiterService,
  assertRecheckNotBlocked,
} from './password-recheck-failure-limiter.service';
import { AUTH_ERROR_BODIES } from './auth-error-bodies';

export type { AuthContext };

/** 이메일 변경 토큰 TTL (1시간). requestEmailChange / resendEmailChange 두 곳에서 동일하게 사용. */
const EMAIL_CHANGE_TTL_MS = 60 * 60 * 1000; // 1h

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly usersService: UsersService,
    private readonly workspacesService: WorkspacesService,
    private readonly invitationsService: WorkspaceInvitationsService,
    private readonly mailService: MailService,
    @InjectRepository(RefreshToken)
    private readonly refreshTokenRepository: Repository<RefreshToken>,
    private readonly webauthnService: WebAuthnService,
    private readonly dataSource: DataSource,
    private readonly loginHistory: LoginHistoryService,
    private readonly sessionsService: SessionsService,
    private readonly totpService: TotpService,
    private readonly passwordRecheckLimiter: PasswordRecheckFailureLimiterService,
  ) {}

  // ========== PASSWORD RE-VERIFICATION (레이어 정렬) ==========

  /**
   * 현재 사용자의 비밀번호를 재확인한다 (2FA 비활성화 등 민감 작업의 재인증용).
   * 옛 `AuthController.disable2fa` 가 raw `bcrypt.compare` 로 직접 수행하던 검증을
   * Service 로 이관한 것 — `data-flow/2-auth.md §1.2` 가 bcrypt 비교를 일관되게
   * `AuthService` 에 배치한다(레이어 정렬). 검증은 login 과 동일한 `comparePassword`
   * 헬퍼를 쓰며, 실패 시 에러 코드(`PASSWORD_REQUIRED`/`PASSWORD_INVALID`)·메시지·
   * 401 shape 은 옛 컨트롤러 동작 그대로 보존한다.
   *
   * 틀린 비밀번호는 사용자 단위로 센다. 어느 재확인 라우트에서 틀렸든 같은 카운터다. 창 안에서 한도에 닿은 사용자는 창이 끝날
   * 때까지 비밀번호를 대조하지 않고 429(`RATE_LIMITED`)로 답한다. 라우트마다 따로 세는 `@Throttle` 만으로는 재확인 라우트 수만큼
   * 추측 예산이 늘기 때문이다([HTTP API 규약 — 요청 빈도 제한](CLE-API-CONV-RATE), NERV Task `CLE-T-CJ7HB1`).
   * 비밀번호가 없는 계정(`PASSWORD_REQUIRED`)과 맞힌 시도는 세지 않는다.
   */
  async verifyPasswordForUser(
    userId: string,
    plainPassword: string,
  ): Promise<void> {
    const user = await this.usersService.findById(userId);
    // !user: 사용자 미존재 / !passwordHash: OAuth-only 계정 — 둘 다 비밀번호 재확인 불가
    if (!user || !user.passwordHash) {
      throw new UnauthorizedException({
        code: PASSWORD_VERIFY_CODES.REQUIRED,
        message: 'Password confirmation is required.',
      });
    }
    await assertRecheckNotBlocked(this.passwordRecheckLimiter, user.id);
    const ok = await comparePassword(plainPassword, user.passwordHash);
    if (!ok) {
      await this.passwordRecheckLimiter.recordFailure(user.id);
      throw new UnauthorizedException({ ...AUTH_ERROR_BODIES.passwordInvalid });
    }
  }

  /**
   * 2FA 를 끈다. 비밀번호 재확인 → 인증 코드 확인 → 해제 순서를 이 메서드 하나가 지킨다 — 순서가 컨트롤러의 호출 순서에만
   * 있으면 다른 호출자가 `TotpService.disableUnchecked` 만 불러 재인증을 건너뛴다. 비밀번호가 틀리면 코드는 보지 않아 복구 코드를
   * 헛되이 소모하지 않고, 코드가 틀리면 2FA 는 켜진 채로 남는다. 실패는 각 확인이 내는 401(`PASSWORD_REQUIRED` ·
   * `PASSWORD_INVALID` · `TOTP_INVALID`) 그대로다(NERV CLE-ACCT-SIGNIN, CLE-T-75TDTN).
   */
  async disableTwoFactor(
    userId: string,
    plainPassword: string,
    code: string,
  ): Promise<void> {
    await this.verifyPasswordForUser(userId, plainPassword);
    await this.totpService.verifyForDisable(userId, code);
    await this.totpService.disableUnchecked(userId);
  }

  /**
   * TOTP 설정을 시작한다. 비밀번호 재확인 → 설정 시작 순서를 이 메서드 하나가 지킨다. 로그인 세션만 가진 사람이 자기 인증 앱으로
   * TOTP 를 켜 원래 사용자의 다음 로그인을 막지 못하게 한다. 비밀번호가 틀리면 secret 을 만들지 않는다. 실패는 비밀번호 확인의
   * 401(`PASSWORD_REQUIRED` · `PASSWORD_INVALID`)과 `TotpService.setup` 의 409(`TOTP_ALREADY_ENABLED`) 그대로다
   * (NERV CLE-ACCT-SIGNIN, CLE-T-94FTMV).
   */
  async startTwoFactorSetup(
    userId: string,
    plainPassword: string,
  ): Promise<{ secret: string; otpauthUrl: string; qrCodeDataUrl: string }> {
    await this.verifyPasswordForUser(userId, plainPassword);
    return this.totpService.setup(userId);
  }

  // ========== REGISTER ==========
  async register(
    dto: {
      name: string;
      email: string;
      password: string;
      invitationToken?: string;
    },
    ctx: AuthContext = {},
  ): Promise<
    | { message: string }
    | { message: string; accessToken: string; refreshToken: string }
  > {
    const exists = await this.usersService.emailExists(dto.email);
    if (exists) {
      throw new ConflictException({ ...AUTH_ERROR_BODIES.emailTaken });
    }

    validatePasswordStrength(dto.password, 'password');

    if (dto.invitationToken) {
      return this.registerWithInvitation(dto, dto.invitationToken, ctx);
    }

    const passwordHash = await hashPassword(dto.password);
    const emailVerifyToken = uuidv4();
    const emailVerifyExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h

    // Store SHA-256 hash; only the raw token is emailed (mirrors passwordResetToken).
    const emailVerifyTokenHash = this.hashToken(emailVerifyToken);
    const email = normalizeEmail(dto.email);
    const user = await this.usersService.create({
      name: dto.name,
      email,
      passwordHash,
      emailVerifyToken: emailVerifyTokenHash,
      emailVerifyExpiresAt,
      emailVerified: false,
    });

    try {
      await this.mailService.sendVerificationEmail(
        email,
        dto.name,
        emailVerifyToken, // raw UUID — only the hashed copy lives in DB
      );
    } catch (mailErr) {
      // 계정이 남으면 같은 이메일의 재가입이 409 로 막히므로 방금 만든 계정을 지운다 (REQ-SIGNIN-097).
      await this.discardFailedSignup(user.id, emailVerifyTokenHash);
      throw mailErr;
    }

    return { message: 'Registration successful. Please verify your email.' };
  }

  /** 인증 메일을 보내지 못한 가입의 계정을 지운다. 삭제 실패는 로그만 남긴다. 호출부가 발송 에러를 던진다. */
  private async discardFailedSignup(
    userId: string,
    emailVerifyTokenHash: string,
  ): Promise<void> {
    try {
      await this.usersService.deleteUnverifiedSignup(
        userId,
        emailVerifyTokenHash,
      );
    } catch (err) {
      this.logger.error(
        `Failed to delete unverified signup after mail failure (userId=${userId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * Sign-up via an invitation token. The token is the proof of email
   * ownership, so we skip the verification mail and auto-login. User row +
   * workspace membership + invitation.acceptedAt all live in one transaction
   * so a partial failure rolls back the whole thing (CLE-ACCT-DATA 「초대 가입 (미가입자)」).
   *
   * No personal workspace is auto-created — the invited team workspace is the
   * user's first context (spec/2-navigation/10-auth-flow.md §6.1).
   */
  private async registerWithInvitation(
    dto: { name: string; email: string; password: string },
    invitationToken: string,
    ctx: AuthContext,
  ): Promise<{
    message: string;
    accessToken: string;
    refreshToken: string;
  }> {
    const meta = await this.invitationsService.getMetaByToken(invitationToken);
    if (normalizeEmail(meta.email) !== normalizeEmail(dto.email)) {
      throw new BadRequestException({
        code: 'invitation_email_mismatch',
        message: 'The sign-up email does not match the invitation email.',
      });
    }

    const passwordHash = await hashPassword(dto.password);

    const savedUser = await this.dataSource.transaction(async (manager) => {
      const userRepo = manager.getRepository(User);
      const newUser = userRepo.create({
        name: dto.name,
        email: normalizeEmail(dto.email),
        passwordHash,
        emailVerified: true,
      });
      const saved = await userRepo.save(newUser);

      // consumeForRegistration enforces token validity + adds the membership.
      // Email match was already enforced above; the token's email is the
      // source of truth for the workspace association.
      await this.invitationsService.consumeForRegistration(
        manager,
        invitationToken,
        saved.id,
      );

      return saved;
    });

    const tokens = await this.generateTokens(savedUser, false, undefined, ctx);
    await this.loginHistory.record({
      userId: savedUser.id,
      email: savedUser.email,
      event: 'login_success',
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
    });

    return {
      message: 'Registration successful.',
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }

  // ========== VERIFY EMAIL ==========
  async verifyEmail(
    token: string,
    ctx: AuthContext = {},
  ): Promise<{
    accessToken: string;
    refreshToken: string;
  }> {
    const userByToken = await this.findUserByVerifyToken(token);
    if (!userByToken) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Invalid or expired verification token',
      });
    }

    if (
      userByToken.emailVerifyExpiresAt &&
      new Date() > userByToken.emailVerifyExpiresAt
    ) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Verification token has expired',
      });
    }

    await this.dataSource.transaction(async (manager) => {
      await manager.getRepository(User).update(userByToken.id, {
        emailVerified: true,
        emailVerifyToken: null,
        emailVerifyExpiresAt: null,
      });

      await this.workspacesService.createPersonalWorkspace(
        userByToken.id,
        userByToken.name,
        userByToken.email,
        manager,
      );
    });

    const tokens = await this.generateTokens(
      userByToken,
      false,
      undefined,
      ctx,
    );
    await this.loginHistory.record({
      userId: userByToken.id,
      email: userByToken.email,
      event: 'login_success',
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
    });
    return tokens;
  }

  // ========== LOGIN ==========
  /**
   * 로그인 경로가 Passkey 를 어떻게 다룰지 정하는 한 곳. `login` 과 `loginWithTotp` 가 같은 판정을 쓴다.
   * - `active`: 기능이 켜져 있고 저장된 credential 이 1개 이상이다. 이때 TOTP 로 자동 전환하지 않는다.
   * - `storedCount`: 기능이 꺼져 있어도 센 저장된 credential 수. 꺼진 동안 Passkey 만 등록한 계정을
   *   비밀번호만으로 들이지 않는 판정(REQ-SIGNIN-067)에 쓴다.
   */
  private async passkeyState(
    userId: string,
  ): Promise<{ active: boolean; storedCount: number }> {
    const storedCount =
      await this.webauthnService.countStoredCredentials(userId);
    return {
      active: this.webauthnService.isEnabled() && storedCount > 0,
      storedCount,
    };
  }

  async login(
    dto: {
      email: string;
      password: string;
      rememberMe?: boolean;
    },
    ctx: AuthContext = {},
  ): Promise<
    | { accessToken: string; refreshToken: string }
    | {
        requires2fa: true;
        methods: Array<'webauthn' | 'totp'>;
        challengeToken: string;
      }
  > {
    const user = await this.usersService.findByEmail(dto.email);
    if (!user) {
      await this.loginHistory.record({
        userId: null,
        email: dto.email,
        event: 'login_failed',
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        failureReason: 'USER_NOT_FOUND',
      });
      throw new UnauthorizedException({ ...AUTH_ERROR_BODIES.loginFailed });
    }

    // Check lock
    if (await this.usersService.isLocked(user)) {
      await this.loginHistory.record({
        userId: user.id,
        email: user.email,
        event: 'login_failed',
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        failureReason: 'ACCOUNT_LOCKED',
      });
      throw new UnauthorizedException({
        code: 'ACCOUNT_LOCKED',
        message: 'Account locked. Try again in 10 minutes.',
      });
    }

    if (!user.passwordHash) {
      await this.loginHistory.record({
        userId: user.id,
        email: user.email,
        event: 'login_failed',
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        failureReason: 'PASSWORD_NOT_SET',
      });
      throw new UnauthorizedException({ ...AUTH_ERROR_BODIES.loginFailed });
    }

    const isValid = await comparePassword(dto.password, user.passwordHash);
    if (!isValid) {
      await this.usersService.incrementLoginAttempts(user.id);
      await this.loginHistory.record({
        userId: user.id,
        email: user.email,
        event: 'login_failed',
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        failureReason: 'INVALID_PASSWORD',
      });
      throw new UnauthorizedException({ ...AUTH_ERROR_BODIES.loginFailed });
    }

    // 비밀번호가 맞았으므로 실패 횟수를 되돌린다. 이메일 인증 전 계정도 같다.
    await this.usersService.resetLoginAttempts(user.id);

    // 이메일 인증 여부는 비밀번호가 맞을 때만 알린다. 비밀번호가 틀린 인증 전 계정은 위에서
    // LOGIN_FAILED 로 끝난다(NERV CLE-ACCT-SIGNIN 「로그인 처리」 3 · 7번, REQ-SIGNIN-065 · 066).
    if (!user.emailVerified) {
      await this.loginHistory.record({
        userId: user.id,
        email: user.email,
        event: 'login_failed',
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        failureReason: 'EMAIL_NOT_VERIFIED',
      });
      throw new UnauthorizedException({
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Please verify your email before logging in',
      });
    }

    // 2단계 인증 방식 선택(NERV CLE-ACCT-SIGNIN 「2단계 인증 방식 선택」). 챌린지는 5분 만료다.
    //   Passkey 기능 켜짐 + credential ≥ 1 → methods=['webauthn'] (TOTP 로 자동 전환하지 않는다)
    //   그 밖에 two_factor_enabled → methods=['totp']
    //   Passkey 기능 꺼짐 + credential ≥ 1 + TOTP 꺼짐 → 503 WEBAUTHN_DISABLED (REQ-SIGNIN-067).
    //     비밀번호만으로 2단계 인증을 건너뛰지 않게 막는다. 챌린지 발급처럼 로그인 이력은 남기지 않는다.
    const { active: useWebauthn, storedCount: webauthnCount } =
      await this.passkeyState(user.id);
    const hasTotp = user.twoFactorEnabled;
    if (useWebauthn || hasTotp) {
      const methods: Array<'webauthn' | 'totp'> = useWebauthn
        ? ['webauthn']
        : ['totp'];
      const challengeToken = this.jwtService.sign(
        {
          sub: user.id,
          mfa_challenge: true,
          method: methods[0],
          rememberMe: !!dto.rememberMe,
        },
        { expiresIn: 300 },
      );
      return {
        requires2fa: true,
        methods,
        challengeToken,
      };
    }
    if (webauthnCount > 0) {
      // 로그인 이력은 남기지 않으므로 운영 쪽이 이 락아웃을 알 단서는 로그뿐이다.
      this.logger.warn(
        `Login blocked for passkey-only user ${user.id}: WebAuthn is disabled. Set WEBAUTHN_RP_ID and WEBAUTHN_ORIGIN to enable it.`,
      );
      throw new ServiceUnavailableException({
        code: 'WEBAUTHN_DISABLED',
        message:
          'Passkey sign-in is turned off on this server. Contact your administrator.',
      });
    }

    const tokens = await this.generateTokens(
      user,
      dto.rememberMe,
      undefined,
      ctx,
    );
    await this.loginHistory.record({
      userId: user.id,
      email: user.email,
      event: 'login_success',
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
    });
    return tokens;
  }

  /**
   * 2FA 활성 사용자의 로그인 2단계.
   * `/auth/login`에서 받은 challengeToken과 6자리 TOTP 코드(또는 복구 코드)를 주입받은 `TotpService` 로 검증한다.
   * 2FA 해제(`disableTwoFactor`)와 같은 협력 방식이다(NERV Task `CLE-T-4C2EKG`). 틀린 코드는 `totp_failed` 이력과
   * 401 `TOTP_INVALID` 로 끝나고 비밀번호 로그인의 잠금 카운터는 건드리지 않는다.
   */
  async loginWithTotp(
    challengeToken: string,
    code: string,
    ctx: AuthContext = {},
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    rememberMe: boolean;
  }> {
    let payload: { sub: string; mfa_challenge?: boolean; rememberMe?: boolean };
    try {
      payload = this.jwtService.verify(challengeToken);
    } catch {
      throw new UnauthorizedException({
        code: 'CHALLENGE_INVALID',
        message: 'The sign-in session has expired. Sign in again.',
      });
    }
    if (!payload.mfa_challenge) {
      throw new UnauthorizedException({
        code: 'CHALLENGE_INVALID',
        message: 'Invalid challenge token.',
      });
    }
    const user = await this.usersService.findById(payload.sub);
    if (!user || !user.twoFactorEnabled) {
      throw new UnauthorizedException({
        code: 'TOTP_NOT_ENABLED',
        message:
          'Two-factor authentication is not enabled for this account. Sign in again.',
      });
    }
    // Passkey 가 등록된 사용자는 TOTP 로 자동 전환하지 않는다. Passkey 기능이 꺼져 있으면
    // 이 백스탑을 건너뛴다. 꺼진 동안 TOTP 가 켜진 사용자는 TOTP 로 로그인한다
    // (NERV CLE-ACCT-SIGNIN `WEBAUTHN_REQUIRED` 행 · 「Passkey 기능 켜기와 환경 변수」).
    if ((await this.passkeyState(user.id)).active) {
      throw new UnauthorizedException({
        code: 'WEBAUTHN_REQUIRED',
        message:
          'Sign in with your passkey. Accounts with a registered passkey cannot use TOTP instead.',
      });
    }
    const ok = await this.totpService.verifyForLogin(user, code);
    if (!ok) {
      await this.loginHistory.record({
        userId: user.id,
        email: user.email,
        event: 'totp_failed',
        ip: ctx.ip ?? null,
        userAgent: ctx.userAgent ?? null,
        failureReason: 'TOTP_INVALID',
      });
      throw new UnauthorizedException({ ...AUTH_ERROR_BODIES.totpInvalid });
    }
    const rememberMe = !!payload.rememberMe;
    const tokens = await this.generateTokens(user, rememberMe, undefined, ctx);
    await this.loginHistory.record({
      userId: user.id,
      email: user.email,
      event: 'login_success',
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
    });
    // 컨트롤러가 쿠키 `maxAge` 를 토큰 행 수명과 맞춘다(CLE-T-BYCGF1).
    return { ...tokens, rememberMe };
  }

  /**
   * WebAuthn 2FA 단계 진입 — `/auth/login` 발급 challengeToken 을 검증하고
   * 사용자/`rememberMe` 를 추출한다. WebAuthnService 가 실제 ceremony 검증을 마친 뒤
   * 본 함수가 반환한 user 로 `issueTokensAfterMfa` 를 호출해 토큰 발급한다.
   */
  async consumeChallengeToken(
    challengeToken: string,
    expectedMethod: 'webauthn' | 'totp',
  ): Promise<{ user: User; rememberMe: boolean }> {
    let payload: {
      sub: string;
      mfa_challenge?: boolean;
      method?: string;
      rememberMe?: boolean;
    };
    try {
      payload = this.jwtService.verify(challengeToken);
    } catch {
      throw new UnauthorizedException({
        code: 'CHALLENGE_INVALID',
        message: 'The sign-in session has expired. Sign in again.',
      });
    }
    if (!payload.mfa_challenge) {
      throw new UnauthorizedException({
        code: 'CHALLENGE_INVALID',
        message: 'Invalid challenge token.',
      });
    }
    // method 가 박혀있으면 일치 검증 (예: TOTP 분기 토큰을 WebAuthn verify 로 우회 차단)
    if (payload.method && payload.method !== expectedMethod) {
      throw new UnauthorizedException({
        code: 'CHALLENGE_METHOD_MISMATCH',
        message:
          'This challenge token is for a different authentication method.',
      });
    }
    const user = await this.usersService.findById(payload.sub);
    if (!user) {
      throw new UnauthorizedException({
        code: 'CHALLENGE_INVALID',
        message: 'The sign-in session is not valid.',
      });
    }
    return { user, rememberMe: !!payload.rememberMe };
  }

  /** WebAuthn 또는 다른 2FA 방식 verify 성공 후 정식 토큰 발급. */
  async issueTokensAfterMfa(
    user: User,
    rememberMe: boolean,
    ctx: AuthContext = {},
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const tokens = await this.generateTokens(user, rememberMe, undefined, ctx);
    await this.loginHistory.record({
      userId: user.id,
      email: user.email,
      event: 'login_success',
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
    });
    return tokens;
  }

  // ========== LOGOUT ==========
  async logout(refreshToken: string, ctx: AuthContext = {}): Promise<void> {
    const tokenHash = this.hashToken(refreshToken);
    const stored = await this.refreshTokenRepository.findOne({
      where: { tokenHash },
      relations: { user: true },
    });
    if (stored) {
      // Revoke entire family
      await this.refreshTokenRepository.update(
        { familyId: stored.familyId },
        { isRevoked: true },
      );
      const user = stored.user;
      if (user) {
        await this.loginHistory.record({
          userId: user.id,
          email: user.email,
          event: 'logout',
          ip: ctx.ip ?? null,
          userAgent: ctx.userAgent ?? null,
          familyId: stored.familyId,
        });
      }
    }
  }

  // ========== REFRESH ==========
  /**
   * Refresh token 회전. 세 분기로 갈린다:
   *  1. **reuse 탐지** (`stored.isRevoked`) — 이미 revoke 된 토큰 재사용 → family 전체
   *     revoke + `loginHistory` 보안 이벤트 기록 후 401.
   *  2. **만료** (`expiresAt < now`) — 부작용 없이 401 `TOKEN_EXPIRED` (트랜잭션 미진입).
   *  3. **정상 회전** — 구 토큰 revoke + 신규 토큰 INSERT 를 **단일 트랜잭션**으로 원자화
   *     (CLE-ACCT-SESSION-TOKEN 「토큰 갱신」). revoke 는 조건부 UPDATE 라 동시 회전(TOCTOU)을 `affected=0` 으로 차단한다.
   */
  async refresh(
    refreshToken: string,
    ctx: AuthContext = {},
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    /** 새 토큰이 이어받은 로그인 유지 여부. 컨트롤러가 갱신 쿠키 `maxAge` 를 정한다. */
    rememberMe: boolean;
  }> {
    const tokenHash = this.hashToken(refreshToken);
    const stored = await this.refreshTokenRepository.findOne({
      where: { tokenHash },
      relations: { user: true },
    });

    if (!stored) {
      throw new UnauthorizedException({
        ...AUTH_ERROR_BODIES.refreshTokenInvalid,
      });
    }

    // Reuse detection: if token is revoked, revoke entire family (potential theft)
    if (stored.isRevoked) {
      await this.refreshTokenRepository.update(
        { familyId: stored.familyId },
        { isRevoked: true },
      );
      if (stored.user) {
        await this.loginHistory.record({
          userId: stored.user.id,
          email: stored.user.email,
          event: 'token_reuse_detected',
          ip: ctx.ip ?? null,
          userAgent: ctx.userAgent ?? null,
          familyId: stored.familyId,
        });
      }
      throw new UnauthorizedException({
        code: 'TOKEN_INVALID',
        message: 'Refresh token reuse detected. All sessions revoked.',
      });
    }

    if (new Date() > stored.expiresAt) {
      throw new UnauthorizedException({
        code: 'TOKEN_EXPIRED',
        message: 'Refresh token expired',
      });
    }

    const user = stored.user;
    if (!user) {
      // 토큰은 유효하나 user 관계가 비어있다 (데이터 손상). 회전 불가 — reuse 분기의
      // `if (stored.user)` 방어와 동일하게 안전 거부한다.
      throw new UnauthorizedException({
        ...AUTH_ERROR_BODIES.refreshTokenInvalid,
      });
    }

    // CLE-ACCT-SESSION-TOKEN 「토큰 갱신」 — revoke(구 토큰)+INSERT(신규 토큰)를 단일 트랜잭션으로 원자화한다.
    // 중간 실패 시 구 토큰의 `is_revoked=false` 가 유지돼 세션 소실을 막는다.
    // (옛 구현은 revoke 후 별도 INSERT — 그 사이 크래시 시 구 토큰만 무효화되고
    // 신규 토큰이 없어 세션이 통째로 사라졌다.)
    //
    // revoke 는 **조건부 UPDATE** (`is_revoked=false AND expires_at>now`)로 수행해,
    // 위 findOne→검증→update 사이의 TOCTOU 창(동일 토큰 동시 refresh 로 인한 이중 회전)을
    // 닫는다 — affected=0 이면 다른 요청이 먼저 회전·무효화한 것이므로 거부한다.
    // `lastUsedAt`/`lastUsedIp` 스탬프도 같은 UPDATE 에 포함해 /profile/sessions 의
    // "last activity" 정확성을 유지한다. loginHistory 기록은 회전 원자성과 무관하고
    // refresh 정상 회전은 보안 이벤트가 아니므로(CLE-ACCT-DATA 「LoginHistory」 이벤트 enum 에
    // refresh 가 없다) 남기지 않는다.
    return this.dataSource.transaction(async (manager) => {
      const now = new Date();
      const result = await manager.getRepository(RefreshToken).update(
        { id: stored.id, isRevoked: false, expiresAt: MoreThan(now) },
        {
          isRevoked: true,
          lastUsedAt: now,
          lastUsedIp: ctx.ip ?? null,
        },
      );
      // affected 가 0/undefined/null 이면(드라이버별) 매칭 행 없음 — 다른 요청이
      // 먼저 회전했거나 만료 경계에 걸린 것이므로 신규 토큰을 발급하지 않는다.
      if (!result.affected) {
        throw new UnauthorizedException({
          ...AUTH_ERROR_BODIES.refreshTokenInvalid,
        });
      }
      // Issue new tokens in same family — INSERT joins this transaction.
      // 새 토큰은 옛 행의 로그인 유지 여부를 이어받고 수명은 회전 시점부터 다시 센다
      // (REQ-SESSION-047, CLE-T-BYCGF1). 옛 구현은 늘 false 로 넘겨 30일 세션이 첫 회전에서
      // 7일로 줄었다.
      const rememberMe = !!stored.rememberMe;
      const tokens = await this.generateTokens(
        user,
        rememberMe,
        stored.familyId,
        ctx,
        manager,
      );
      return { ...tokens, rememberMe };
    });
  }

  // ========== FORGOT PASSWORD ==========
  async forgotPassword(email: string): Promise<{ message: string }> {
    try {
      const user = await this.usersService.findByEmail(email);
      if (user) {
        const resetToken = uuidv4();
        const resetExpires = new Date(Date.now() + 30 * 60 * 1000); // 30 min
        await this.usersService.update(user.id, {
          passwordResetToken: this.hashToken(resetToken),
          passwordResetExpiresAt: resetExpires,
        });
        await this.mailService.sendPasswordResetEmail(
          user.email,
          user.name,
          resetToken,
        );
      }
    } catch {
      // Swallow all errors (DB, mail dispatch) so the response is
      // indistinguishable from the "user not found" path. Without this,
      // different failure modes leak whether an account exists. The
      // underlying services log their own errors for operators.
    }
    // Always return same response to prevent email enumeration
    return {
      message: 'If an account exists, a password reset link has been sent.',
    };
  }

  // ========== RESEND VERIFICATION ==========
  async resendVerification(email: string): Promise<{ message: string }> {
    try {
      const user = await this.usersService.findByEmail(email);
      // Only re-issue for accounts that exist and are not yet verified.
      if (user && !user.emailVerified) {
        const emailVerifyToken = uuidv4();
        const emailVerifyExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h
        await this.usersService.update(user.id, {
          // Store SHA-256 hash; only the raw token is emailed (mirrors passwordResetToken).
          emailVerifyToken: this.hashToken(emailVerifyToken),
          emailVerifyExpiresAt,
        });
        await this.mailService.sendVerificationEmail(
          user.email,
          user.name,
          emailVerifyToken, // raw UUID — only the hashed copy lives in DB
        );
      }
    } catch {
      // Swallow all errors (DB, mail dispatch) so the response is
      // indistinguishable from the "user not found / already verified" path.
      // Without this, different failure modes leak whether an account exists.
      // The underlying services log their own errors for operators.
    }
    // Always return the same response to prevent email enumeration.
    return {
      message:
        'If an account exists and is not yet verified, a verification email has been sent.',
    };
  }

  // ========== RESET PASSWORD ==========
  async resetPassword(token: string, newPassword: string): Promise<void> {
    validatePasswordStrength(newPassword, 'newPassword');

    const user = await this.findUserByResetToken(token);
    if (!user) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Invalid or expired reset token',
      });
    }

    if (
      user.passwordResetExpiresAt &&
      new Date() > user.passwordResetExpiresAt
    ) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Reset token has expired',
      });
    }

    const passwordHash = await hashPassword(newPassword);
    await this.usersService.update(user.id, {
      passwordHash,
      passwordResetToken: null,
      passwordResetExpiresAt: null,
    });

    // Revoke all refresh tokens for this user
    await this.refreshTokenRepository.update(
      { userId: user.id },
      { isRevoked: true },
    );
  }

  // ========== CHECK EMAIL ==========
  async checkEmail(email: string): Promise<{ available: boolean }> {
    const exists = await this.usersService.emailExists(email);
    return { available: !exists };
  }

  // ========== HELPERS ==========

  /**
   * 비밀번호 변경 후 세션 회전 (CLE-ACCT-SESSION-TOKEN). 인증 spec §2.3 / Rationale 2.3.C.
   *
   * 변경을 수행한 본인은 이미 `currentPassword` 로 재인증됐다는 전제에서:
   *   1) 사용자의 **모든** 활성 family 를 revoke (탈취 가능한 구 refresh token 전부 무효화) +
   *      `session_revoked`(bulk) 기록 — `SessionsService` 경유(data-flow §1.2 emitter 일관성).
   *   2) 현재 디바이스에 새 세션(access + refresh) 재발급 — 표준 7일(`rememberMe=false`).
   *      현재 family 를 식별할 수단이 없어(refresh 쿠키 Path `/api/auth` 한정) remember-me 미승계.
   *
   * @returns 재발급된 `{ accessToken, refreshToken }`. 호출자(UsersController)가 refresh 쿠키를
   *   설정하고 accessToken 을 응답 본문으로 반환한다.
   * @throws UnauthorizedException `UNAUTHENTICATED` — 사용자 없음.
   */
  async rotateSessionAfterPasswordChange(
    userId: string,
    ctx: AuthContext = {},
  ): Promise<{ accessToken: string; refreshToken: string }> {
    await this.sessionsService.revokeAllFamilies(userId, ctx);
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
    }
    return this.generateTokens(user, false, undefined, ctx);
  }

  // ========== EMAIL CHANGE (CLE-ACCT-SIGNIN 「이메일 변경」) ==========

  /**
   * 이메일 변경 시작. 재인증(password 또는 TOTP) → 신규 이메일 검증 → SHA-256 토큰(1h)
   * 저장 → 신규 이메일로 확인 메일 발송. 재인증 수단 없는 OAuth-only 는
   * `REAUTH_NOT_AVAILABLE`. 이메일 OTP 는 변경 대상 메일함과의 순환성으로 배제(Rationale 1.1.B-4).
   */
  async requestEmailChange(
    userId: string,
    newEmail: string,
    auth: { password?: string; totpCode?: string },
  ): Promise<void> {
    // 1) 재인증 — 세션 강제 종료와 동일 계약 재사용(password OR TOTP).
    await this.sessionsService.reauthenticate(userId, auth);

    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
    }

    // 2) 신규 이메일 검증 — 현재와 동일(대소문자 무시) 금지 + 타 계정 사용 중 금지.
    // 저장 값은 앞뒤 공백을 지운 소문자다(CLE-T-SFWX84).
    const email = normalizeEmail(newEmail);
    if (email === normalizeEmail(user.email)) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'The new email is the same as the current email.',
      });
    }
    if (await this.usersService.emailTakenByOther(email, userId)) {
      throw new ConflictException({ ...AUTH_ERROR_BODIES.emailTaken });
    }

    // 3) 토큰 발급 — raw 는 메일로만, DB 엔 SHA-256 해시(email_verify_token 패턴 §1.1).
    // TOCTOU 주의: emailTakenByOther 검사 후 이 update 사이에 다른 계정이 동일 이메일로
    // 가입할 수 있다. 최종 가드는 verifyEmailChange 의 email UNIQUE 제약이므로 여기서는
    // 관측 가능한 UX 저하(409 at verify time)로 수용한다 — transaction-per-request 구조.
    const rawToken = uuidv4();
    await this.usersService.update(userId, {
      pendingEmail: email,
      emailChangeToken: this.hashToken(rawToken),
      emailChangeExpiresAt: new Date(Date.now() + EMAIL_CHANGE_TTL_MS),
    });

    // 4) 신규 이메일로 확인 메일. 발송 실패 시 pending 필드를 롤백해 DB 잔류를 방지한다
    // (롤백 실패는 무시 — 이미 주 오류를 rethrow 했으므로 부작용 정리가 best-effort).
    try {
      await this.mailService.sendEmailChangeVerification(
        email,
        user.name,
        rawToken,
      );
    } catch (mailErr) {
      try {
        await this.clearPendingEmailChange(userId);
      } catch {
        // clearPendingEmailChange 실패는 무시 — 주 오류를 rethrow 하는 게 우선.
      }
      throw mailErr;
    }
  }

  /**
   * 이메일 변경 확인. 토큰을 **인증 사용자에 바인딩**해 검증(누출 링크 단독 무용,
   * Rationale 1.1.B-2) → email 교체 → 전 세션 revoke + 현재 디바이스 재발급(Rationale 2.3.C)
   * → 옛 이메일 통지(best-effort). 감사(`user.email_changed`)·쿠키 set 은 controller 책임.
   */
  async verifyEmailChange(
    userId: string,
    token: string,
    ctx: AuthContext = {},
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const user = await this.usersService.findById(userId);
    if (
      !user ||
      !user.pendingEmail ||
      !user.emailChangeToken ||
      user.emailChangeToken !== this.hashToken(token) ||
      !user.emailChangeExpiresAt ||
      user.emailChangeExpiresAt.getTime() < Date.now()
    ) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Invalid or expired email change token',
      });
    }

    const oldEmail = user.email;
    const newEmail = user.pendingEmail;

    // 확인 시점 재검사 — request 이후 신규 이메일이 타 계정에 선점됐는지(대소문자 무시).
    if (await this.usersService.emailTakenByOther(newEmail, userId)) {
      await this.clearPendingEmailChange(userId);
      throw new ConflictException({ ...AUTH_ERROR_BODIES.emailTaken });
    }

    // email 교체 + 검증 완료 + pending 정리. email UNIQUE 제약이 race 의 최종 가드.
    try {
      await this.usersService.update(userId, {
        email: newEmail,
        emailVerified: true,
        pendingEmail: null,
        emailChangeToken: null,
        emailChangeExpiresAt: null,
      });
    } catch (err) {
      if (this.isUniqueEmailViolation(err)) {
        await this.clearPendingEmailChange(userId);
        throw new ConflictException({ ...AUTH_ERROR_BODIES.emailTaken });
      }
      throw err;
    }

    // 전 세션 revoke + 현재 디바이스 재발급 (비밀번호 변경과 동형).
    // revoke 실패 시: 이메일 교체는 이미 커밋됐으므로 여기서 롤백할 수 없다. spec §2.3 /
    // Rationale 2.3.C — best-effort 이지만 반드시 관측 가능해야 한다. revokeAllFamilies
    // 자체에서 내부 에러를 throw 하면 그대로 전파돼 호출자가 500 을 받으므로 관측 가능하다.
    // (구 세션 무효화 불변식 위반은 로그 알림 + 운영자 대응 경로로 처리.)
    await this.sessionsService.revokeAllFamilies(userId, ctx);

    // generateTokens 는 revoke 성공 후 새 family 를 발급한다. 만약 이 단계가 실패하면
    // 이메일은 이미 변경 + 전 세션 revoke 완료 상태가 되어 사용자가 강제 로그아웃된다.
    // 이 경우 사용자는 새 이메일로 재로그인하면 되므로 허용 가능한 상태이다(주석 명시 — W10).
    const updated = await this.usersService.findById(userId);
    if (!updated) {
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
    }
    const tokens = await this.generateTokens(updated, false, undefined, ctx);

    // 옛 이메일 통지 — best-effort(변경은 이미 커밋). 실패해도 주 동작을 깨지 않는다.
    try {
      await this.mailService.sendEmailChangedNotice(
        oldEmail,
        updated.name,
        newEmail,
      );
    } catch (noticeErr) {
      // 통지 누락이 변경을 되돌리지 않는다. MailService 가 error 를 자체 로깅하지만
      // AuthService 에서도 warn 을 남겨 운영자가 알림 채널(구 이메일)에 이상을 감지할 수 있게 한다.
      this.logger.warn(
        `sendEmailChangedNotice to ${oldEmail} failed — email change already committed`,
        noticeErr instanceof Error ? noticeErr.message : String(noticeErr),
      );
    }

    return tokens;
  }

  /**
   * 진행 중인 이메일 변경의 확인 메일 재발송(토큰 재발급, 1h). pending 없으면 VALIDATION_ERROR.
   */
  async resendEmailChange(userId: string): Promise<void> {
    const user = await this.usersService.findById(userId);
    if (!user || !user.pendingEmail) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'No pending email change',
      });
    }
    const rawToken = uuidv4();
    await this.usersService.update(userId, {
      emailChangeToken: this.hashToken(rawToken),
      emailChangeExpiresAt: new Date(Date.now() + EMAIL_CHANGE_TTL_MS),
    });
    await this.mailService.sendEmailChangeVerification(
      user.pendingEmail,
      user.name,
      rawToken,
    );
  }

  /** 진행 중인 이메일 변경 취소(pending 정리). 멱등 — pending 없어도 정상 동작. */
  async cancelEmailChange(userId: string): Promise<void> {
    await this.clearPendingEmailChange(userId);
  }

  private async clearPendingEmailChange(userId: string): Promise<void> {
    await this.usersService.update(userId, {
      pendingEmail: null,
      emailChangeToken: null,
      emailChangeExpiresAt: null,
    });
  }

  private isUniqueEmailViolation(err: unknown): boolean {
    if (typeof err !== 'object' || err === null) return false;
    const e = err as { code?: string; driverError?: { code?: string } };
    // 23505 = PostgreSQL unique_violation — email UNIQUE 제약 위반.
    return e.code === '23505' || e.driverError?.code === '23505';
  }

  // Public entry point for OAuth sign-in — wraps the private token issuance
  // so other auth paths (email/password login, refresh) remain the only callers
  // of the private implementation.
  async issueTokensForOauthUser(
    user: User,
    rememberMe: boolean,
    ctx: AuthContext = {},
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const tokens = await this.generateTokens(user, rememberMe, undefined, ctx);
    await this.loginHistory.record({
      userId: user.id,
      email: user.email,
      event: 'login_success',
      ip: ctx.ip ?? null,
      userAgent: ctx.userAgent ?? null,
    });
    return tokens;
  }

  /**
   * Access JWT + 회전 refresh token 발급. **`private` — 외부 노출 금지.**
   *
   * `@param manager`: 전달되면 refresh token INSERT 가 그 `EntityManager` 의
   * 트랜잭션에 합류한다 (refresh 회전이 revoke+INSERT 를 원자화하는 경로). 미전달 시
   * (login / OAuth callback / verifyEmail / invitation 가입)엔 기본 repository 로 INSERT —
   * 호출처 무변경. JWT sign·workspace context 조회는 DB write 가 아니므로 트랜잭션 의미와
   * 무관하게 선행된다.
   *
   * @internal 트랜잭션 컨텍스트 전파 전용 — `public` 승격 금지(trust boundary 확장 방지).
   */
  /**
   * 활성 워크스페이스 전환 (data-flow/12-workspace §1.5, 결정1 = A).
   * 대상 워크스페이스 멤버십을 검증하고(비멤버 `403 NOT_A_MEMBER`) **access token 만**
   * `activeWorkspaceId=targetWorkspaceId` 로 재발급한다. refresh token 은 워크스페이스와
   * 무관한 opaque UUID 라 회전하지 않는다 — 매 전환마다 새 refresh family 를 만들면 세션이
   * 누적되고 구 토큰이 orphan 으로 남을 뿐이므로. 토큰이 활성 워크스페이스의 단일 진실이라
   * 헤더 없이도 다음 요청부터 전환이 적용되고, 다음 `refresh` 는 기존 refresh 로 동작한다.
   */
  async switchWorkspace(
    userId: string,
    targetWorkspaceId: string,
  ): Promise<{ accessToken: string }> {
    const user = await this.usersService.findById(userId);
    if (!user) {
      throw new UnauthorizedException({
        code: 'TOKEN_INVALID',
        message: 'Invalid token or unverified account',
      });
    }
    // 멤버십 검증은 resolveTokenWorkspaceContext(targetWorkspaceId) 가 수행 —
    // 비멤버면 ForbiddenException(NOT_A_MEMBER) 를 던진다.
    const context = await this.resolveTokenWorkspaceContext(
      user,
      targetWorkspaceId,
    );
    return { accessToken: this.signAccessToken(user, context) };
  }

  /** access token 서명 — 활성 워크스페이스 클레임은 activeWorkspaceId (결정2 = B). */
  private signAccessToken(
    user: User,
    context: { workspaceId: string; role: string },
  ): string {
    return this.jwtService.sign(
      {
        sub: user.id,
        email: user.email,
        // jwt.strategy 가 activeWorkspaceId ?? workspaceId 로 dual-read 하며,
        // 서명은 신규 필드만 발행한다.
        activeWorkspaceId: context.workspaceId,
        role: context.role,
      },
      { expiresIn: 900 }, // 15분
    );
  }

  private async generateTokens(
    user: User,
    rememberMe = false,
    familyId?: string,
    ctx: AuthContext = {},
    // CLE-ACCT-SESSION-TOKEN 「토큰 갱신」 — refresh 회전 시 revoke(구 토큰)+INSERT(신규 토큰)를 단일 트랜잭션에
    // 묶기 위한 optional manager. 미전달 시(login/OAuth 경로) 기존 repository 사용 —
    // 호출처 무변경. JWT sign 은 DB 무관이라 트랜잭션 밖에서 선계산된다.
    manager?: EntityManager,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const context = await this.resolveTokenWorkspaceContext(user);

    const accessToken = this.signAccessToken(user, context);

    // refresh token 생성
    const rawRefreshToken = uuidv4();
    const tokenHash = this.hashToken(rawRefreshToken);
    const refreshExpDays = rememberMe ? 30 : 7;
    const expiresAt = new Date(
      Date.now() + refreshExpDays * 24 * 60 * 60 * 1000,
    );

    const userAgent = ctx.userAgent ?? null;
    const refreshRepo = manager
      ? manager.getRepository(RefreshToken)
      : this.refreshTokenRepository;
    const refreshTokenEntity = refreshRepo.create({
      userId: user.id,
      tokenHash,
      familyId: familyId ?? uuidv4(),
      expiresAt,
      rememberMe,
      ipAddress: ctx.ip ?? null,
      userAgent,
      deviceLabel: userAgent ? deriveDeviceLabel(userAgent) : null,
    });
    await refreshRepo.save(refreshTokenEntity);

    return { accessToken, refreshToken: rawRefreshToken };
  }

  /**
   * Resolve which workspace this token's `workspaceId` claim should point at.
   * Order:
   *   1. The user's personal workspace if one exists (legacy users stay sticky).
   *   2. Otherwise the first workspace they're a member of (invitation-token
   *      sign-ups land here — their only membership is the team that invited
   *      them, so no personal workspace gets auto-created).
   *   3. Otherwise create the personal workspace (true cold-start fallback).
   *
   * This is the choke point that keeps spec/2-navigation/10-auth-flow.md §6.1
   * honest — `invitationToken` sign-ups must NOT trigger a personal workspace.
   */
  private async resolveTokenWorkspaceContext(
    user: User,
    targetWorkspaceId?: string,
  ): Promise<{ workspaceId: string; role: string }> {
    // 전환 대상이 지정되면 멤버십을 검증해 그 워크스페이스를 활성값으로 확정한다
    // (data-flow/12-workspace §1.5 switchWorkspace). 비멤버면 전환 거부.
    //
    // HTTP 전환 라우트(`POST /auth/workspaces/:id/switch`)는 `@WorkspaceParam('id')` 라 `RolesGuard`
    // 가 같은 멤버십을 **먼저** 조회해 막는다 — 여기 재조회는 가드 인식이 깨졌을 때의 두 번째 선이라
    // 의도된 중복이다(role 은 토큰 발급에도 쓰므로 어차피 읽어야 한다). 본문은 가드와 같은 표에서 온다.
    if (targetWorkspaceId) {
      const role = await this.workspacesService.getMemberRole(
        targetWorkspaceId,
        user.id,
      );
      if (!role) throw new ForbiddenException({ ...NOT_A_MEMBER });
      return { workspaceId: targetWorkspaceId, role };
    }

    const personal = await this.workspacesService.findPersonalWorkspace(
      user.id,
    );
    if (personal) {
      const role =
        (await this.workspacesService.getMemberRole(personal.id, user.id)) ??
        'owner';
      return { workspaceId: personal.id, role };
    }

    const memberships = await this.workspacesService.listForUser(user.id);
    if (memberships.length > 0) {
      const first = memberships[0];
      return { workspaceId: first.id, role: first.role };
    }

    const workspace =
      await this.workspacesService.findOrCreatePersonalWorkspace(
        user.id,
        user.name,
        user.email,
      );
    return { workspaceId: workspace.id, role: 'owner' };
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private async findUserByVerifyToken(token: string): Promise<User | null> {
    // Hash-on-compare: DB stores the SHA-256 hash (mirrors passwordResetToken).
    const repo = this.refreshTokenRepository.manager.getRepository(User);
    return repo.findOne({ where: { emailVerifyToken: this.hashToken(token) } });
  }

  private async findUserByResetToken(token: string): Promise<User | null> {
    const repo = this.refreshTokenRepository.manager.getRepository(User);
    return repo.findOne({
      where: { passwordResetToken: this.hashToken(token) },
    });
  }
}
