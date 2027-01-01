import { createHash } from 'crypto';
import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  ConflictException,
  UnauthorizedException,
  BadRequestException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { RefreshToken } from './entities/refresh-token.entity';
import { WebAuthnService } from './webauthn/webauthn.service';
import { UsersService } from '../users/users.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { WorkspaceInvitationsService } from '../workspaces/workspace-invitations.service';
import { MailService } from '../mail/mail.service';
import { User } from '../users/entities/user.entity';
import { LoginHistoryService } from './login-history.service';
import { SessionsService } from './sessions.service';
import { TotpService } from './totp.service';
import { PasswordRecheckFailureLimiterService } from './password-recheck-failure-limiter.service';
import { AUTH_ERROR_BODIES } from './auth-error-bodies';

/**
 * 시험이 직접 만드는 해시의 bcrypt cost. `bcrypt.compare` 는 해시에 적힌 cost 를 따르므로 비교도 함께 빨라진다.
 * 제품 cost(`BCRYPT_ROUNDS`)로 만들면 해시와 비교에 0.5초쯤 걸려서 장비가 바쁠 때 jest 의 5초 제한을 넘긴다(NERV Task `CLE-T-6GW3RN`).
 * 제품이 `BCRYPT_ROUNDS` 로 해시하는지는 `common/utils/password.util.spec.ts` 가 본다.
 */
const TEST_BCRYPT_COST = 4;

function sha256(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

describe('AuthService', () => {
  let service: AuthService;
  let usersService: jest.Mocked<UsersService>;
  let workspacesService: jest.Mocked<WorkspacesService>;
  let invitationsService: jest.Mocked<WorkspaceInvitationsService>;
  let mailService: jest.Mocked<MailService>;

  let jwtService: jest.Mocked<JwtService>;
  let refreshTokenRepo: {
    create: jest.Mock;
    save: jest.Mock;
    findOne: jest.Mock;
    update: jest.Mock;
    manager: { getRepository: jest.Mock };
  };
  let mockDataSource: { transaction: jest.Mock };
  let loginHistoryService: { record: jest.Mock; findForUser: jest.Mock };
  let sessionsService: {
    revokeAllFamilies: jest.Mock;
    reauthenticate: jest.Mock;
  };
  let totpService: {
    setup: jest.Mock;
    verifyForDisable: jest.Mock;
    verifyForLogin: jest.Mock;
    disableUnchecked: jest.Mock;
  };
  let webauthnService: {
    countStoredCredentials: jest.Mock;
    isEnabled: jest.Mock;
  };
  let passwordRecheckLimiter: {
    isBlocked: jest.Mock;
    recordFailure: jest.Mock;
  };

  const mockUser: Partial<User> = {
    id: 'user-uuid-1',
    email: 'test@example.com',
    name: 'Test User',
    passwordHash: '',
    emailVerified: true,
    loginAttempts: 0,
    lockedUntil: null,
  };

  beforeEach(async () => {
    const mockRefreshTokenRepo = {
      create: jest.fn().mockImplementation((data) => data),
      save: jest.fn().mockImplementation((data) => Promise.resolve(data)),
      findOne: jest.fn(),
      // CLE-ACCT-SESSION-TOKEN 「토큰 갱신」 — refresh 회전의 조건부 UPDATE 가 `result.affected` 를 읽으므로
      // 기본값을 affected:1(성공) 로 둔다. affected:0(이중 회전) 케이스는 테스트에서 오버라이드.
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      manager: {
        getRepository: jest.fn().mockReturnValue({
          findOne: jest.fn(),
        }),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: JwtService,
          useValue: {
            sign: jest.fn().mockReturnValue('mock-access-token'),
          },
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue('test-value'),
          },
        },
        {
          provide: UsersService,
          useValue: {
            findByEmail: jest.fn(),
            findById: jest.fn(),
            create: jest.fn(),
            update: jest.fn(),
            emailExists: jest.fn(),
            deleteUnverifiedSignup: jest.fn(),
            incrementLoginAttempts: jest.fn(),
            resetLoginAttempts: jest.fn(),
            isLocked: jest.fn().mockResolvedValue(false),
            emailTakenByOther: jest.fn().mockResolvedValue(false),
          },
        },
        {
          provide: WorkspacesService,
          useValue: {
            findPersonalWorkspace: jest.fn().mockResolvedValue({
              id: 'ws-uuid-1',
            }),
            createPersonalWorkspace: jest.fn().mockResolvedValue({
              id: 'ws-uuid-1',
            }),
            findOrCreatePersonalWorkspace: jest.fn().mockResolvedValue({
              id: 'ws-uuid-1',
            }),
            listForUser: jest.fn().mockResolvedValue([]),
            getMemberRole: jest.fn().mockResolvedValue('owner'),
          },
        },
        {
          provide: WorkspaceInvitationsService,
          useValue: {
            getMetaByToken: jest.fn(),
            consumeForRegistration: jest.fn(),
          },
        },
        {
          provide: MailService,
          useValue: {
            sendVerificationEmail: jest.fn().mockResolvedValue(undefined),
            sendPasswordResetEmail: jest.fn().mockResolvedValue(undefined),
            sendEmailChangeVerification: jest.fn().mockResolvedValue(undefined),
            sendEmailChangedNotice: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: getRepositoryToken(RefreshToken),
          useValue: mockRefreshTokenRepo,
        },
        {
          provide: WebAuthnService,
          useValue: {
            countStoredCredentials: jest.fn().mockResolvedValue(0),
            isEnabled: jest.fn().mockReturnValue(false),
          },
        },
        {
          // 주의: 아래 DataSource.transaction mock 은 위 `mockRefreshTokenRepo` 를
          // 클로저로 캡처한다 — 반드시 그 const 선언보다 나중에 와야 한다(선언 순서 결합).
          provide: DataSource,
          useValue: {
            transaction: jest
              .fn()
              .mockImplementation((cb: (manager: unknown) => Promise<void>) => {
                const mockManager = {
                  // CLE-ACCT-SESSION-TOKEN 「토큰 갱신」 — refresh 회전이 트랜잭션 안에서 RefreshToken repo 로
                  // revoke(update) + INSERT(create/save) 한다. RefreshToken 은
                  // 외부 단언과 동일한 mock 으로 라우팅하고, 그 외(User 등)는 generic.
                  getRepository: jest
                    .fn()
                    .mockImplementation((entity: unknown) =>
                      entity === RefreshToken
                        ? mockRefreshTokenRepo
                        : {
                            update: jest.fn().mockResolvedValue(undefined),
                          },
                    ),
                };
                return cb(mockManager);
              }),
          },
        },
        {
          provide: LoginHistoryService,
          useValue: {
            record: jest.fn().mockResolvedValue(undefined),
            findForUser: jest.fn().mockResolvedValue({
              data: [],
              nextCursor: null,
            }),
            pruneOlderThanRetention: jest.fn().mockResolvedValue(0),
          },
        },
        {
          // CLE-ACCT-SESSION-TOKEN — AuthService.rotateSessionAfterPasswordChange 가 위임.
          // 이메일 변경(requestEmailChange)의 재인증도 reauthenticate 를 통해 위임.
          provide: SessionsService,
          useValue: {
            revokeAllFamilies: jest.fn().mockResolvedValue({ revoked: 0 }),
            reauthenticate: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          // 2FA 해제의 재인증 순서(비밀번호 → 코드 → 해제)를 AuthService.disableTwoFactor 가,
          // 설정 시작의 순서(비밀번호 → 설정 시작)를 AuthService.startTwoFactorSetup 이 지킨다.
          provide: TotpService,
          useValue: {
            setup: jest.fn(),
            verifyForDisable: jest.fn().mockResolvedValue(undefined),
            verifyForLogin: jest.fn().mockResolvedValue(true),
            disableUnchecked: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: PasswordRecheckFailureLimiterService,
          useValue: {
            isBlocked: jest.fn().mockResolvedValue(false),
            recordFailure: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
    usersService = module.get(UsersService);
    workspacesService = module.get(WorkspacesService);
    invitationsService = module.get(WorkspaceInvitationsService);
    mailService = module.get(MailService);
    jwtService = module.get(JwtService);
    refreshTokenRepo = module.get(getRepositoryToken(RefreshToken));
    mockDataSource = module.get(DataSource);
    loginHistoryService = module.get(LoginHistoryService);
    sessionsService = module.get(SessionsService);
    totpService = module.get(TotpService);
    webauthnService = module.get(WebAuthnService);
    passwordRecheckLimiter = module.get(PasswordRecheckFailureLimiterService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('register', () => {
    it('should register a new user and send verification email', async () => {
      usersService.emailExists.mockResolvedValue(false);
      usersService.create.mockResolvedValue(mockUser as User);

      const result = await service.register({
        name: 'Test',
        email: 'test@example.com',
        password: 'Test123!@#',
      });

      expect(result.message).toContain('verify your email');
      expect(usersService.create).toHaveBeenCalled();
      expect(mailService.sendVerificationEmail).toHaveBeenCalledWith(
        'test@example.com',
        'Test',
        expect.any(String),
      );
    });

    it('이메일을 앞뒤 공백을 지우고 소문자로 저장하고 그 주소로 인증 메일을 보낸다 (CLE-T-SFWX84)', async () => {
      usersService.emailExists.mockResolvedValue(false);
      usersService.create.mockResolvedValue(mockUser as User);

      await service.register({
        name: 'Test',
        email: ' Alice@Example.COM ',
        password: 'Test123!@#',
      });

      expect(usersService.create).toHaveBeenCalledWith(
        expect.objectContaining({ email: 'alice@example.com' }),
      );
      expect(mailService.sendVerificationEmail).toHaveBeenCalledWith(
        'alice@example.com',
        'Test',
        expect.any(String),
      );
    });

    it('stores hashed emailVerifyToken in DB and emails the raw token (register round-trip)', async () => {
      usersService.emailExists.mockResolvedValue(false);
      usersService.create.mockResolvedValue(mockUser as User);

      await service.register({
        name: 'Test',
        email: 'test@example.com',
        password: 'Test123!@#',
      });

      const [createArg] = usersService.create.mock.calls[0] as [
        { emailVerifyToken: string },
      ];
      const mailedToken = (
        mailService.sendVerificationEmail.mock.calls[0] as [
          string,
          string,
          string,
        ]
      )[2];

      // DB stores SHA-256 hash (64-char hex), not the raw UUID.
      expect(createArg.emailVerifyToken).toMatch(/^[0-9a-f]{64}$/);
      // The mailed token hashes to the stored token — verify round-trip integrity.
      expect(sha256(mailedToken)).toBe(createArg.emailVerifyToken);
    });

    describe('인증 메일 발송이 실패하면 (REQ-SIGNIN-097)', () => {
      const dto = {
        name: 'Test',
        email: 'test@example.com',
        password: 'Test123!@#',
      };
      const mailError = new Error('smtp down');

      beforeEach(() => {
        usersService.emailExists.mockResolvedValue(false);
        usersService.create.mockResolvedValue({
          ...mockUser,
          id: 'new-user-id',
        } as User);
        mailService.sendVerificationEmail.mockRejectedValue(mailError);
        usersService.deleteUnverifiedSignup.mockResolvedValue(true);
      });

      it('방금 만든 계정을 이번에 저장한 토큰 해시로 지우고 발송 에러를 그대로 던진다', async () => {
        await expect(service.register(dto)).rejects.toBe(mailError);

        const [createArg] = usersService.create.mock.calls[0] as [
          { emailVerifyToken: string },
        ];
        expect(usersService.deleteUnverifiedSignup.mock.calls).toEqual([
          ['new-user-id', createArg.emailVerifyToken],
        ]);
      });

      it('삭제까지 실패하면 로그를 남기고 발송 에러를 던진다', async () => {
        usersService.deleteUnverifiedSignup.mockRejectedValue(
          new Error('fk violation'),
        );
        const errorSpy = jest
          .spyOn(
            (service as unknown as { logger: { error: jest.Mock } }).logger,
            'error',
          )
          .mockImplementation(() => undefined);

        await expect(service.register(dto)).rejects.toBe(mailError);

        expect(errorSpy).toHaveBeenCalledTimes(1);
        const logged = String(errorSpy.mock.calls[0][0]);
        expect(logged).toContain('new-user-id');
        expect(logged).not.toContain(dto.email);
      });
    });

    it('발송이 성공하면 계정을 지우지 않는다', async () => {
      usersService.emailExists.mockResolvedValue(false);
      usersService.create.mockResolvedValue(mockUser as User);

      await service.register({
        name: 'Test',
        email: 'test@example.com',
        password: 'Test123!@#',
      });

      expect(usersService.deleteUnverifiedSignup).not.toHaveBeenCalled();
    });

    it('should throw ConflictException for duplicate email', async () => {
      usersService.emailExists.mockResolvedValue(true);

      await expect(
        service.register({
          name: 'Test',
          email: 'test@example.com',
          password: 'Test123!@#',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('should throw BadRequestException for weak password', async () => {
      usersService.emailExists.mockResolvedValue(false);

      await expect(
        service.register({
          name: 'Test',
          email: 'test@example.com',
          password: 'short',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('강도 정책 위반이면 details[].field 를 요청 필드 이름 password 로 싣는다', async () => {
      usersService.emailExists.mockResolvedValue(false);

      const err: unknown = await service
        .register({
          name: 'Test',
          email: 'test@example.com',
          password: 'short',
        })
        .catch((err_: unknown) => err_);

      const body = (err as BadRequestException).getResponse() as {
        details: Array<{ field: string }>;
      };
      expect(body.details.map((d) => d.field)).toEqual(['password']);
    });

    it('should throw for password with insufficient character types', async () => {
      usersService.emailExists.mockResolvedValue(false);

      await expect(
        service.register({
          name: 'Test',
          email: 'test@example.com',
          password: 'alllowercase',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('register (with invitationToken)', () => {
    function stubInvitationFriendlyDataSource() {
      mockDataSource.transaction.mockImplementation(
        async (cb: (manager: unknown) => Promise<unknown>) => {
          const mockManager = {
            getRepository: jest.fn().mockReturnValue({
              create: jest.fn().mockImplementation((data) => data),
              save: jest.fn().mockImplementation((data) =>
                Promise.resolve({
                  ...data,
                  id: 'user-uuid-new',
                  emailVerified: true,
                }),
              ),
              update: jest.fn().mockResolvedValue(undefined),
            }),
          };
          return cb(mockManager);
        },
      );
    }

    beforeEach(() => {
      stubInvitationFriendlyDataSource();
      // Invitation-token sign-ups land into the team workspace; no personal
      // workspace exists yet, but they ARE a member, so resolveTokenWorkspaceContext
      // should pick that one.
      workspacesService.findPersonalWorkspace.mockResolvedValue(null);
      workspacesService.listForUser.mockResolvedValue([
        {
          id: 'team-ws-1',
          name: 'Team',
          role: 'editor',
        } as never,
      ]);
    });

    it('rejects when invitation email does not match register email', async () => {
      usersService.emailExists.mockResolvedValue(false);
      invitationsService.getMetaByToken.mockResolvedValue({
        workspaceName: 'Team',
        invitedByName: 'Alice',
        email: 'invited@example.com',
        role: 'editor',
        expiresAt: new Date(Date.now() + 60_000),
      });

      await expect(
        service.register({
          name: 'Test',
          email: 'someone-else@example.com',
          password: 'Test123!@#',
          invitationToken: 'a'.repeat(64),
        }),
      ).rejects.toThrow(BadRequestException);

      expect(usersService.create).not.toHaveBeenCalled();
      expect(mailService.sendVerificationEmail).not.toHaveBeenCalled();
    });

    it('creates user inside transaction, consumes invitation, auto-logs in, no verification email', async () => {
      usersService.emailExists.mockResolvedValue(false);
      invitationsService.getMetaByToken.mockResolvedValue({
        workspaceName: 'Team',
        invitedByName: 'Alice',
        email: 'invited@example.com',
        role: 'editor',
        expiresAt: new Date(Date.now() + 60_000),
      });
      invitationsService.consumeForRegistration.mockResolvedValue({
        workspaceId: 'team-ws-1',
        role: 'editor',
        email: 'invited@example.com',
      });

      const result = await service.register({
        name: 'Invitee',
        email: 'invited@example.com',
        password: 'Test123!@#',
        invitationToken: 'a'.repeat(64),
      });

      if (!('accessToken' in result)) {
        throw new Error('expected accessToken in invitation-flow response');
      }
      expect(result.accessToken).toBe('mock-access-token');
      expect(result.refreshToken).toBeDefined();

      // Verification email must NOT be sent (token proves email ownership).
      expect(mailService.sendVerificationEmail).not.toHaveBeenCalled();
      // usersService.create (which is the no-invitation path) is bypassed.
      expect(usersService.create).not.toHaveBeenCalled();
      // Transaction wrapped the user creation + invitation consumption.
      expect(mockDataSource.transaction).toHaveBeenCalled();
      expect(invitationsService.consumeForRegistration).toHaveBeenCalledWith(
        expect.anything(),
        'a'.repeat(64),
        'user-uuid-new',
      );
      // No personal workspace was created — generateTokens used the existing
      // team membership.
      expect(
        workspacesService.findOrCreatePersonalWorkspace,
      ).not.toHaveBeenCalled();
      expect(workspacesService.createPersonalWorkspace).not.toHaveBeenCalled();
    });

    it('초대 가입이 발급한 토큰 행은 로그인 유지가 아니다(7일, CLE-T-BYCGF1)', async () => {
      usersService.emailExists.mockResolvedValue(false);
      invitationsService.getMetaByToken.mockResolvedValue({
        workspaceName: 'Team',
        invitedByName: 'Alice',
        email: 'Invited@Example.com',
        role: 'editor',
        expiresAt: new Date(Date.now() + 60_000),
      });
      invitationsService.consumeForRegistration.mockResolvedValue({
        workspaceId: 'team-ws-1',
        role: 'editor',
        email: 'invited@example.com',
      });
      const before = Date.now();

      await service.register({
        name: 'Invitee',
        email: 'invited@example.com',
        password: 'Test123!@#',
        invitationToken: 'a'.repeat(64),
      });

      const created = refreshTokenRepo.create.mock.calls.at(-1)?.[0] as {
        rememberMe: boolean;
        expiresAt: Date;
      };
      expect(created.rememberMe).toBe(false);
      const lifetime = created.expiresAt.getTime() - before;
      expect(lifetime).toBeGreaterThanOrEqual(7 * 24 * 60 * 60 * 1000);
      expect(lifetime).toBeLessThan(7 * 24 * 60 * 60 * 1000 + 60_000);
    });

    it('propagates GoneException when token is already consumed (transaction rolls back)', async () => {
      usersService.emailExists.mockResolvedValue(false);
      invitationsService.getMetaByToken.mockRejectedValue(
        Object.assign(new Error('used'), { status: 410 }),
      );

      await expect(
        service.register({
          name: 'Test',
          email: 'invited@example.com',
          password: 'Test123!@#',
          invitationToken: 'a'.repeat(64),
        }),
      ).rejects.toBeDefined();

      expect(usersService.create).not.toHaveBeenCalled();
    });
  });

  describe('login', () => {
    it('should login with valid credentials', async () => {
      const hash = await bcrypt.hash('Test123!@#', TEST_BCRYPT_COST);
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        passwordHash: hash,
      } as User);

      const result = await service.login({
        email: 'test@example.com',
        password: 'Test123!@#',
      });

      if ('requires2fa' in result) {
        throw new Error('expected token result, got 2FA challenge');
      }
      expect(result.accessToken).toBe('mock-access-token');
      expect(result.refreshToken).toBeDefined();
      expect(usersService.resetLoginAttempts).toHaveBeenCalled();
    });

    it('should throw for invalid email', async () => {
      usersService.findByEmail.mockResolvedValue(null);

      await expect(
        service.login({
          email: 'wrong@example.com',
          password: 'Test123!@#',
        }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw for invalid password', async () => {
      const hash = await bcrypt.hash('correct-password', TEST_BCRYPT_COST);
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        passwordHash: hash,
      } as User);

      await expect(
        service.login({
          email: 'test@example.com',
          password: 'wrong-password',
        }),
      ).rejects.toThrow(UnauthorizedException);
      expect(usersService.incrementLoginAttempts).toHaveBeenCalled();
    });

    it('should throw for locked account', async () => {
      usersService.findByEmail.mockResolvedValue(mockUser as User);
      usersService.isLocked.mockResolvedValue(true);

      await expect(
        service.login({
          email: 'test@example.com',
          password: 'Test123!@#',
        }),
      ).rejects.toThrow(UnauthorizedException);
    });

    // regression: void → await race (fix-login-history-race).
    // login() 응답이 loginHistory.record() 의 INSERT 완료를 기다리지 않으면, 곧바로 이어지는
    // GET /api/users/me/login-history 가 새 row 를 못 보고 끝난다. 같은 핸들러 내에서
    // sequencing 을 검증해 두면, 미래에 누군가 다시 `void` 로 되돌릴 때 즉시 잡힌다.
    it('await contract: returns only after loginHistory.record resolves', async () => {
      const hash = await bcrypt.hash('Test123!@#', TEST_BCRYPT_COST);
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        passwordHash: hash,
      } as User);

      let recordResolved = false;
      loginHistoryService.record.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(() => {
              recordResolved = true;
              resolve();
            }, 30);
          }),
      );

      await service.login({
        email: 'test@example.com',
        password: 'Test123!@#',
      });
      expect(recordResolved).toBe(true);
    });

    // 회귀 가드: 성공 경로에서 login_success 이벤트가 기록되는지 — 미래에 record 호출
    // 자체가 사라지면 audit 가 조용히 깨지는 위험을 차단한다.
    it('records login_success on successful login', async () => {
      const hash = await bcrypt.hash('Test123!@#', TEST_BCRYPT_COST);
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        passwordHash: hash,
      } as User);

      await service.login({
        email: 'test@example.com',
        password: 'Test123!@#',
      });

      expect(loginHistoryService.record).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: mockUser.id,
          email: mockUser.email,
          event: 'login_success',
        }),
      );
    });
  });

  // NERV CLE-ACCT-SIGNIN 「로그인 처리」 3번 · REQ-SIGNIN-014 · 065 · 066 (CLE-T-AYT4VB).
  // 1단계는 없는 이메일 → 계정 잠금 → 비밀번호 없음 → 비밀번호 불일치 → 이메일 인증 전 순서다.
  // 이메일 인증 여부는 비밀번호가 맞을 때만 알린다.
  describe('login — 1단계 확인 순서', () => {
    const PASSWORD = 'Test123!@#';
    let hash: string;

    beforeAll(async () => {
      hash = await bcrypt.hash(PASSWORD, TEST_BCRYPT_COST);
    });

    async function loginError(password = PASSWORD): Promise<unknown> {
      try {
        await service.login({ email: 'test@example.com', password });
      } catch (err) {
        return err;
      }
      throw new Error('login() 이 거부하지 않았다');
    }

    function errorBody(err: unknown): { code?: string; message?: string } {
      return (err as UnauthorizedException).getResponse() as {
        code?: string;
        message?: string;
      };
    }

    function lastFailureReason(): unknown {
      const calls = loginHistoryService.record.mock.calls;
      return (calls[calls.length - 1]?.[0] as { failureReason?: string })
        ?.failureReason;
    }

    it('없는 이메일은 LOGIN_FAILED 이고 사유는 USER_NOT_FOUND 다', async () => {
      usersService.findByEmail.mockResolvedValue(null);

      const err = await loginError();

      expect(err).toBeInstanceOf(UnauthorizedException);
      expect(errorBody(err)).toEqual({ ...AUTH_ERROR_BODIES.loginFailed });
      expect(lastFailureReason()).toBe('USER_NOT_FOUND');
    });

    it('잠긴 인증 전 계정은 인증 여부를 알리지 않고 ACCOUNT_LOCKED 다', async () => {
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        emailVerified: false,
        passwordHash: hash,
      } as User);
      usersService.isLocked.mockResolvedValue(true);

      const err = await loginError();

      expect(errorBody(err).code).toBe('ACCOUNT_LOCKED');
      expect(lastFailureReason()).toBe('ACCOUNT_LOCKED');
      expect(usersService.resetLoginAttempts).not.toHaveBeenCalled();
    });

    it('비밀번호가 없는 인증 전 계정은 LOGIN_FAILED 이고 사유는 PASSWORD_NOT_SET 이다', async () => {
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        emailVerified: false,
        passwordHash: null,
      } as unknown as User);

      const err = await loginError();

      expect(errorBody(err)).toEqual({ ...AUTH_ERROR_BODIES.loginFailed });
      expect(lastFailureReason()).toBe('PASSWORD_NOT_SET');
    });

    it('비밀번호가 틀린 인증 전 계정은 인증 여부를 알리지 않고 LOGIN_FAILED 다', async () => {
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        emailVerified: false,
        passwordHash: hash,
      } as User);

      const err = await loginError('Wrong123!@#');

      expect(errorBody(err)).toEqual({ ...AUTH_ERROR_BODIES.loginFailed });
      expect(lastFailureReason()).toBe('INVALID_PASSWORD');
      expect(usersService.incrementLoginAttempts).toHaveBeenCalledWith(
        mockUser.id,
      );
      expect(usersService.resetLoginAttempts).not.toHaveBeenCalled();
    });

    it('비밀번호가 맞는 인증 전 계정은 토큰 없이 401 EMAIL_VERIFICATION_REQUIRED 다', async () => {
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        emailVerified: false,
        passwordHash: hash,
      } as User);

      const err = await loginError();

      expect(err).toBeInstanceOf(UnauthorizedException);
      expect(errorBody(err)).toEqual({
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Please verify your email before logging in',
      });
      expect(loginHistoryService.record).toHaveBeenCalledTimes(1);
      expect(loginHistoryService.record).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: mockUser.id,
          event: 'login_failed',
          failureReason: 'EMAIL_NOT_VERIFIED',
        }),
      );
      // 비밀번호가 맞았으므로 실패 횟수는 되돌린다. 실패 횟수를 더하지 않는다.
      expect(usersService.resetLoginAttempts).toHaveBeenCalledWith(mockUser.id);
      expect(usersService.incrementLoginAttempts).not.toHaveBeenCalled();
      expect(jwtService.sign).not.toHaveBeenCalled();
      expect(refreshTokenRepo.save).not.toHaveBeenCalled();
    });

    it('2단계 인증이 켜진 인증 전 계정도 챌린지 전에 EMAIL_VERIFICATION_REQUIRED 로 끝난다', async () => {
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        emailVerified: false,
        passwordHash: hash,
        twoFactorEnabled: true,
      } as User);
      webauthnService.isEnabled.mockReturnValue(true);
      webauthnService.countStoredCredentials.mockResolvedValue(1);

      const err = await loginError();

      expect(errorBody(err).code).toBe('EMAIL_VERIFICATION_REQUIRED');
      expect(jwtService.sign).not.toHaveBeenCalled();
    });
  });

  // NERV CLE-ACCT-SIGNIN 「2단계 인증 방식 선택」 · REQ-SIGNIN-067 (CLE-T-RFSJXQ).
  // countStoredCredentials 는 기능이 꺼져도 저장된 credential 수를 그대로 센다. 분기는 isEnabled 로 고른다.
  describe('login — 2단계 인증 방식 선택', () => {
    const PASSWORD = 'Test123!@#';
    let hash: string;

    beforeAll(async () => {
      hash = await bcrypt.hash(PASSWORD, TEST_BCRYPT_COST);
    });

    function arrange(opts: {
      enabled: boolean;
      credentials: number;
      totp: boolean;
    }): void {
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        passwordHash: hash,
        twoFactorEnabled: opts.totp,
      } as User);
      webauthnService.isEnabled.mockReturnValue(opts.enabled);
      webauthnService.countStoredCredentials.mockResolvedValue(
        opts.credentials,
      );
    }

    function signedMethod(): unknown {
      return (jwtService.sign.mock.calls[0]?.[0] as { method?: string })
        ?.method;
    }

    it.each([
      ['켜짐 · credential 1 · TOTP 꺼짐', true, 1, false],
      [
        '켜짐 · credential 1 · TOTP 켜짐 (TOTP 로 내려가지 않는다)',
        true,
        1,
        true,
      ],
    ])('%s → webauthn 챌린지', async (_label, enabled, credentials, totp) => {
      arrange({ enabled, credentials, totp });

      const result = await service.login({
        email: 'test@example.com',
        password: PASSWORD,
      });

      expect(result).toEqual({
        requires2fa: true,
        methods: ['webauthn'],
        challengeToken: 'mock-access-token',
      });
      expect(signedMethod()).toBe('webauthn');
    });

    it.each([
      ['켜짐 · credential 0 · TOTP 켜짐', true, 0],
      ['꺼짐 · credential 1 · TOTP 켜짐', false, 1],
      ['꺼짐 · credential 0 · TOTP 켜짐', false, 0],
    ])('%s → totp 챌린지', async (_label, enabled, credentials) => {
      arrange({ enabled, credentials, totp: true });

      const result = await service.login({
        email: 'test@example.com',
        password: PASSWORD,
      });

      expect(result).toEqual({
        requires2fa: true,
        methods: ['totp'],
        challengeToken: 'mock-access-token',
      });
      expect(signedMethod()).toBe('totp');
    });

    it.each([
      ['켜짐 · credential 0 · TOTP 꺼짐', true],
      ['꺼짐 · credential 0 · TOTP 꺼짐', false],
    ])('%s → 즉시 로그인', async (_label, enabled) => {
      arrange({ enabled, credentials: 0, totp: false });

      const result = await service.login({
        email: 'test@example.com',
        password: PASSWORD,
      });

      expect(result).toMatchObject({ accessToken: 'mock-access-token' });
      expect(refreshTokenRepo.save).toHaveBeenCalled();
    });

    it('꺼짐 · credential 1 · TOTP 꺼짐 → 토큰 없이 503 WEBAUTHN_DISABLED', async () => {
      arrange({ enabled: false, credentials: 1, totp: false });
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();

      const attempt = service.login({
        email: 'test@example.com',
        password: PASSWORD,
      });

      await expect(attempt).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(attempt).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'WEBAUTHN_DISABLED' }),
      });
      expect(jwtService.sign).not.toHaveBeenCalled();
      expect(refreshTokenRepo.save).not.toHaveBeenCalled();
      // 챌린지 발급과 같이 로그인 이력을 남기지 않는다(자격 증명 실패가 아니다).
      expect(loginHistoryService.record).not.toHaveBeenCalled();
      // 이력이 없으니 운영 쪽 단서는 로그다.
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('WEBAUTHN_RP_ID'),
      );
      warn.mockRestore();
    });
  });

  // NERV CLE-ACCT-SIGNIN `WEBAUTHN_REQUIRED` 행: Passkey 기능이 꺼져 있으면 나지 않는다.
  describe('loginWithTotp — Passkey 백스탑', () => {
    function arrange(opts: { enabled: boolean; credentials: number }): void {
      (jwtService as unknown as { verify: jest.Mock }).verify = jest
        .fn()
        .mockReturnValue({
          sub: mockUser.id,
          mfa_challenge: true,
          method: 'totp',
        });
      usersService.findById.mockResolvedValue({
        ...mockUser,
        twoFactorEnabled: true,
      } as User);
      webauthnService.isEnabled.mockReturnValue(opts.enabled);
      webauthnService.countStoredCredentials.mockResolvedValue(
        opts.credentials,
      );
      totpService.verifyForLogin.mockReset().mockResolvedValue(true);
    }

    it('기능이 켜져 있고 credential 이 있으면 WEBAUTHN_REQUIRED 다', async () => {
      arrange({ enabled: true, credentials: 1 });

      await expect(
        service.loginWithTotp('challenge', '123456'),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'WEBAUTHN_REQUIRED' }),
      });
      expect(totpService.verifyForLogin).not.toHaveBeenCalled();
    });

    it('기능이 꺼져 있으면 credential 이 있어도 TOTP 로 로그인한다', async () => {
      arrange({ enabled: false, credentials: 1 });

      const result = await service.loginWithTotp('challenge', '123456');

      expect(totpService.verifyForLogin).toHaveBeenCalled();
      expect(result).toMatchObject({ accessToken: 'mock-access-token' });
    });

    it.each([true, false])(
      'challenge 의 rememberMe=%s 를 발급한 토큰 행과 반환값에 싣는다 (CLE-T-BYCGF1)',
      async (rememberMe) => {
        arrange({ enabled: false, credentials: 0 });
        (jwtService as unknown as { verify: jest.Mock }).verify = jest
          .fn()
          .mockReturnValue({
            sub: mockUser.id,
            mfa_challenge: true,
            method: 'totp',
            rememberMe,
          });

        const result = await service.loginWithTotp('challenge', '123456');

        expect(result.rememberMe).toBe(rememberMe);
        expect(refreshTokenRepo.create).toHaveBeenLastCalledWith(
          expect.objectContaining({ rememberMe }),
        );
      },
    );

    it.each([true, false])(
      'issueTokensAfterMfa(Passkey)는 rememberMe=%s 를 토큰 행에 싣는다 (CLE-T-BYCGF1)',
      async (rememberMe) => {
        const days = rememberMe ? 30 : 7;
        const before = Date.now();

        await service.issueTokensAfterMfa(mockUser as User, rememberMe);

        const created = refreshTokenRepo.create.mock.calls.at(-1)?.[0] as {
          rememberMe: boolean;
          expiresAt: Date;
        };
        expect(created.rememberMe).toBe(rememberMe);
        const lifetime = created.expiresAt.getTime() - before;
        expect(lifetime).toBeGreaterThanOrEqual(days * 24 * 60 * 60 * 1000);
        expect(lifetime).toBeLessThan(days * 24 * 60 * 60 * 1000 + 60_000);
      },
    );

    it.each([true, false])(
      'consumeChallengeToken 은 challenge 의 rememberMe=%s 를 그대로 돌려준다',
      async (rememberMe) => {
        (jwtService as unknown as { verify: jest.Mock }).verify = jest
          .fn()
          .mockReturnValue({
            sub: mockUser.id,
            mfa_challenge: true,
            method: 'webauthn',
            rememberMe,
          });
        usersService.findById.mockResolvedValue(mockUser as User);

        const result = await service.consumeChallengeToken(
          'challenge',
          'webauthn',
        );

        expect(result.rememberMe).toBe(rememberMe);
      },
    );

    // 켜짐 여부만 보는 판정이면 첫 행이 WEBAUTHN_REQUIRED 로 바뀐다. credential 수만 보는 판정은 위 테스트가 잡는다.
    it.each([
      ['켜짐 · credential 0', true],
      ['꺼짐 · credential 0', false],
    ])('%s → TOTP 로 로그인한다', async (_label, enabled) => {
      arrange({ enabled, credentials: 0 });

      const result = await service.loginWithTotp('challenge', '123456');

      expect(totpService.verifyForLogin).toHaveBeenCalled();
      expect(result).toMatchObject({ accessToken: 'mock-access-token' });
    });
  });

  // 로그인 2단계는 주입받은 TotpService 로 코드를 확인한다. 2FA 해제(disableTwoFactor)와 같은 협력 방식이다(NERV Task
  // CLE-T-4C2EKG). 실패는 `totp_failed` 이력과 401 TOTP_INVALID 이고 계정 잠금 카운터(로그인 시도 수)는 건드리지 않는다.
  describe('loginWithTotp — TotpService 로 코드를 확인한다', () => {
    const totpUser = {
      ...mockUser,
      twoFactorEnabled: true,
      twoFactorSecret: 'secret',
    } as User;

    beforeEach(() => {
      (jwtService as unknown as { verify: jest.Mock }).verify = jest
        .fn()
        .mockReturnValue({
          sub: mockUser.id,
          mfa_challenge: true,
          method: 'totp',
        });
      usersService.findById.mockResolvedValue(totpUser);
      webauthnService.isEnabled.mockReturnValue(false);
      webauthnService.countStoredCredentials.mockResolvedValue(0);
      loginHistoryService.record.mockClear();
    });

    it('찾은 사용자와 받은 코드를 TotpService.verifyForLogin 에 넘긴다', async () => {
      totpService.verifyForLogin.mockReset().mockResolvedValue(true);

      await service.loginWithTotp('challenge', 'ABCD-1234', {
        ip: '203.0.113.9',
      });

      expect(totpService.verifyForLogin).toHaveBeenCalledTimes(1);
      expect(totpService.verifyForLogin).toHaveBeenCalledWith(
        totpUser,
        'ABCD-1234',
      );
      expect(loginHistoryService.record).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'login_success', ip: '203.0.113.9' }),
      );
    });

    it('코드가 틀리면 totp_failed 를 남기고 401 TOTP_INVALID 이며 로그인 시도 수는 세지 않는다', async () => {
      totpService.verifyForLogin.mockReset().mockResolvedValue(false);
      usersService.incrementLoginAttempts.mockClear();

      const err: unknown = await service
        .loginWithTotp('challenge', '000000', { ip: '203.0.113.9' })
        .then(
          () => undefined,
          (err_: unknown) => err_,
        );

      expect(err).toBeInstanceOf(UnauthorizedException);
      expect((err as UnauthorizedException).getResponse()).toEqual({
        code: 'TOTP_INVALID',
        message: 'The verification code is incorrect.',
      });
      expect(loginHistoryService.record).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: mockUser.id,
          event: 'totp_failed',
          failureReason: 'TOTP_INVALID',
          ip: '203.0.113.9',
        }),
      );
      expect(usersService.incrementLoginAttempts).not.toHaveBeenCalled();
      expect(refreshTokenRepo.create).not.toHaveBeenCalled();
    });
  });

  describe('verifyPasswordForUser', () => {
    // 옛 AuthController.disable2fa 의 raw bcrypt 검증을 이관(레이어 정렬) —
    // 에러 코드·메시지·401 shape 이 정확히 보존되는지(컨트롤러 동작 불변) 가드.
    it('사용자 미존재 → PASSWORD_REQUIRED (401)', async () => {
      usersService.findById.mockResolvedValue(null as never);
      await expect(
        service.verifyPasswordForUser('user-uuid', 'anything'),
      ).rejects.toMatchObject({
        status: 401,
        response: { code: 'PASSWORD_REQUIRED' },
      });
    });

    it('passwordHash 부재(OAuth-only) → PASSWORD_REQUIRED (401)', async () => {
      usersService.findById.mockResolvedValue({
        ...mockUser,
        passwordHash: null,
      } as unknown as User);
      await expect(
        service.verifyPasswordForUser('user-uuid', 'anything'),
      ).rejects.toMatchObject({
        status: 401,
        response: { code: 'PASSWORD_REQUIRED' },
      });
    });

    it('비밀번호 불일치 → PASSWORD_INVALID (401)', async () => {
      const hash = await bcrypt.hash('CorrectP@ss1', TEST_BCRYPT_COST);
      usersService.findById.mockResolvedValue({
        ...mockUser,
        passwordHash: hash,
      } as User);
      await expect(
        service.verifyPasswordForUser('user-uuid', 'WrongP@ss1'),
      ).rejects.toMatchObject({
        status: 401,
        response: { code: 'PASSWORD_INVALID' },
      });
    });

    it('비밀번호 일치 → throw 없이 resolve', async () => {
      const hash = await bcrypt.hash('CorrectP@ss1', TEST_BCRYPT_COST);
      usersService.findById.mockResolvedValue({
        ...mockUser,
        passwordHash: hash,
      } as User);
      await expect(
        service.verifyPasswordForUser('user-uuid', 'CorrectP@ss1'),
      ).resolves.toBeUndefined();
      expect(passwordRecheckLimiter.recordFailure).not.toHaveBeenCalled();
    });

    // 사용자 단위 실패 한도(NERV Task `CLE-T-CJ7HB1`). 어느 재확인 라우트든 이 메서드를 지나므로 한 카운터를 함께 쓴다.
    describe('사용자 단위 실패 한도', () => {
      async function withHash(): Promise<void> {
        const hash = await bcrypt.hash('CorrectP@ss1', TEST_BCRYPT_COST);
        usersService.findById.mockResolvedValue({
          ...mockUser,
          passwordHash: hash,
        } as User);
      }

      it('틀린 비밀번호는 사용자 id 로 실패를 센다', async () => {
        await withHash();
        await expect(
          service.verifyPasswordForUser('user-uuid-1', 'WrongP@ss1'),
        ).rejects.toMatchObject({ status: 401 });
        expect(passwordRecheckLimiter.recordFailure).toHaveBeenCalledWith(
          mockUser.id,
        );
      });

      it('한도에 닿았으면 맞는 비밀번호라도 대조하지 않고 429 RATE_LIMITED 로 답한다', async () => {
        await withHash();
        passwordRecheckLimiter.isBlocked.mockResolvedValue(true);
        // 맞는 비밀번호로 부른다. 대조했다면 resolve 했을 것이므로 429 는 대조 전에 막았다는 뜻이다.
        await expect(
          service.verifyPasswordForUser('user-uuid-1', 'CorrectP@ss1'),
        ).rejects.toMatchObject({
          status: 429,
          response: { code: 'RATE_LIMITED' },
        });
        expect(passwordRecheckLimiter.isBlocked).toHaveBeenCalledWith(
          mockUser.id,
        );
        expect(passwordRecheckLimiter.recordFailure).not.toHaveBeenCalled();
      });

      it('비밀번호가 없는 계정은 한도를 보지도 세지도 않는다', async () => {
        usersService.findById.mockResolvedValue({
          ...mockUser,
          passwordHash: null,
        } as unknown as User);
        await expect(
          service.verifyPasswordForUser('user-uuid-1', 'anything'),
        ).rejects.toMatchObject({ response: { code: 'PASSWORD_REQUIRED' } });
        expect(passwordRecheckLimiter.isBlocked).not.toHaveBeenCalled();
        expect(passwordRecheckLimiter.recordFailure).not.toHaveBeenCalled();
      });
    });
  });

  /** 비밀번호 확인이 사용자를 읽는 순간을 `order` 에 남긴다(비밀번호 확인이 가장 먼저인지 보려는 것). */
  async function withPasswordUser(order: string[] = []): Promise<void> {
    const hash = await bcrypt.hash('CorrectP@ss1', TEST_BCRYPT_COST);
    usersService.findById.mockImplementation(() => {
      order.push('password');
      return Promise.resolve({ ...mockUser, passwordHash: hash } as User);
    });
  }

  describe('disableTwoFactor — 비밀번호 → 코드 → 해제 순서', () => {
    it('비밀번호와 코드가 모두 맞으면 비밀번호 → 코드 → 해제 순서로 끈다', async () => {
      const order: string[] = [];
      await withPasswordUser(order);
      totpService.verifyForDisable.mockImplementation(() => {
        order.push('code');
        return Promise.resolve();
      });
      totpService.disableUnchecked.mockImplementation(() => {
        order.push('disable');
        return Promise.resolve();
      });

      await expect(
        service.disableTwoFactor('user-uuid', 'CorrectP@ss1', '123456'),
      ).resolves.toBeUndefined();

      expect(order).toEqual(['password', 'code', 'disable']);
      expect(totpService.verifyForDisable).toHaveBeenCalledWith(
        'user-uuid',
        '123456',
      );
      expect(totpService.disableUnchecked).toHaveBeenCalledWith('user-uuid');
    });

    it('비밀번호가 틀리면 401 PASSWORD_INVALID 이고 코드는 보지 않아 복구 코드를 소모하지 않는다', async () => {
      await withPasswordUser();

      await expect(
        service.disableTwoFactor('user-uuid', 'WrongP@ss1', 'abcd-efgh-ijkl'),
      ).rejects.toMatchObject({
        status: 401,
        response: { code: 'PASSWORD_INVALID' },
      });
      expect(totpService.verifyForDisable).not.toHaveBeenCalled();
      expect(totpService.disableUnchecked).not.toHaveBeenCalled();
    });

    it('비밀번호가 맞아도 코드가 틀리면 401 TOTP_INVALID 이고 2FA 는 켜진 채로 남는다', async () => {
      await withPasswordUser();
      totpService.verifyForDisable.mockRejectedValue(
        new UnauthorizedException({ ...AUTH_ERROR_BODIES.totpInvalid }),
      );

      await expect(
        service.disableTwoFactor('user-uuid', 'CorrectP@ss1', '000000'),
      ).rejects.toMatchObject({
        status: 401,
        response: { code: 'TOTP_INVALID' },
      });
      expect(totpService.disableUnchecked).not.toHaveBeenCalled();
    });
  });

  // 로그인 세션만 가진 사람이 자기 인증 앱으로 TOTP 를 켜지 못하게 설정 시작에서 비밀번호를 다시 확인한다
  // (NERV CLE-ACCT-SIGNIN, CLE-T-94FTMV).
  describe('startTwoFactorSetup — 비밀번호 → 설정 시작 순서', () => {
    const SETUP = {
      secret: 'SECRET',
      otpauthUrl: 'otpauth://totp/x?secret=SECRET',
      qrCodeDataUrl: 'data:image/png;base64,AA',
    };

    it('비밀번호가 맞으면 비밀번호 확인 뒤 설정을 시작하고 그 결과를 돌려준다', async () => {
      const order: string[] = [];
      await withPasswordUser(order);
      totpService.setup.mockImplementation(() => {
        order.push('setup');
        return Promise.resolve(SETUP);
      });

      await expect(
        service.startTwoFactorSetup('user-uuid', 'CorrectP@ss1'),
      ).resolves.toEqual(SETUP);

      expect(order).toEqual(['password', 'setup']);
      expect(totpService.setup).toHaveBeenCalledWith('user-uuid');
    });

    it('비밀번호가 틀리면 401 PASSWORD_INVALID 이고 secret 을 만들지 않는다', async () => {
      await withPasswordUser();

      await expect(
        service.startTwoFactorSetup('user-uuid', 'WrongP@ss1'),
      ).rejects.toMatchObject({
        status: 401,
        response: { code: 'PASSWORD_INVALID' },
      });
      expect(totpService.setup).not.toHaveBeenCalled();
    });

    it('비밀번호가 없는 계정(OAuth 전용)은 401 PASSWORD_REQUIRED 이고 secret 을 만들지 않는다', async () => {
      usersService.findById.mockResolvedValue({
        ...mockUser,
        passwordHash: null,
      } as unknown as User);

      await expect(
        service.startTwoFactorSetup('user-uuid', 'Anything!1'),
      ).rejects.toMatchObject({
        status: 401,
        response: { code: 'PASSWORD_REQUIRED' },
      });
      expect(totpService.setup).not.toHaveBeenCalled();
    });

    it('비밀번호가 맞아도 TOTP 가 켜져 있으면 설정 시작의 409 TOTP_ALREADY_ENABLED 를 그대로 낸다', async () => {
      await withPasswordUser();
      totpService.setup.mockRejectedValue(
        new ConflictException({
          code: 'TOTP_ALREADY_ENABLED',
          message:
            'Two-factor authentication is already enabled. Turn it off first to set it up again.',
        }),
      );

      await expect(
        service.startTwoFactorSetup('user-uuid', 'CorrectP@ss1'),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'TOTP_ALREADY_ENABLED' },
      });
    });
  });

  describe('refresh', () => {
    it('should refresh tokens with valid refresh token', async () => {
      refreshTokenRepo.findOne.mockResolvedValue({
        id: 'rt-1',
        userId: mockUser.id,
        familyId: 'family-1',
        isRevoked: false,
        expiresAt: new Date(Date.now() + 86400000),
        user: mockUser,
      });

      const result = await service.refresh('valid-refresh-token');
      expect(result.accessToken).toBe('mock-access-token');
      expect(refreshTokenRepo.update).toHaveBeenCalled();
    });

    describe('로그인 유지 여부를 이어받는다 (CLE-T-BYCGF1, REQ-SESSION-047)', () => {
      const DAY_MS = 24 * 60 * 60 * 1000;

      it.each([
        [true, 30],
        [false, 7],
      ])(
        'rememberMe=%s 토큰을 회전하면 새 토큰도 같은 값이고 회전 시점부터 %i일 뒤 만료된다',
        async (rememberMe, days) => {
          refreshTokenRepo.findOne.mockResolvedValue({
            id: 'rt-1',
            userId: mockUser.id,
            familyId: 'family-1',
            isRevoked: false,
            rememberMe,
            expiresAt: new Date(Date.now() + DAY_MS),
            user: mockUser,
          });
          const before = Date.now();

          const result = await service.refresh('valid-refresh-token');

          expect(result.rememberMe).toBe(rememberMe);
          const created = refreshTokenRepo.create.mock.calls.at(-1)?.[0] as {
            rememberMe: boolean;
            familyId: string;
            expiresAt: Date;
          };
          expect(created.rememberMe).toBe(rememberMe);
          expect(created.familyId).toBe('family-1');
          const lifetime = created.expiresAt.getTime() - before;
          expect(lifetime).toBeGreaterThanOrEqual(days * DAY_MS);
          expect(lifetime).toBeLessThan(days * DAY_MS + 60_000);
        },
      );
    });

    it('rotates revoke + issue inside a single transaction', async () => {
      // 회귀 가드(CLE-ACCT-SESSION-TOKEN 「토큰 갱신」): 회전이 단일 트랜잭션 안에서 조건부 revoke + INSERT 로 일어난다.
      refreshTokenRepo.findOne.mockResolvedValue({
        id: 'rt-1',
        userId: mockUser.id,
        familyId: 'family-1',
        isRevoked: false,
        expiresAt: new Date(Date.now() + 86400000),
        user: mockUser,
      });

      await service.refresh('valid-refresh-token');

      // revoke(조건부 UPDATE) 와 신규 토큰 INSERT 는 dataSource.transaction 안에서 일어난다.
      expect(mockDataSource.transaction).toHaveBeenCalledTimes(1);
      // revoke 는 id + is_revoked=false + expires_at>now 조건부 UPDATE (TOCTOU 차단).
      expect(refreshTokenRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'rt-1', isRevoked: false }),
        expect.objectContaining({
          isRevoked: true,
          lastUsedAt: expect.any(Date),
          lastUsedIp: null,
        }),
      );
      expect(refreshTokenRepo.save).toHaveBeenCalled();
    });

    it('rejects without issuing a token when the conditional revoke matches 0 rows (concurrent rotation)', async () => {
      // 회귀 가드(CLE-ACCT-SESSION-TOKEN 「토큰 갱신」): 동시 refresh 로 이미 회전된 토큰 — affected=0 이면 신규 토큰을
      // 발급하지 않고 TOKEN_INVALID 로 거부한다 (이중 회전 차단).
      refreshTokenRepo.findOne.mockResolvedValue({
        id: 'rt-1',
        userId: mockUser.id,
        familyId: 'family-1',
        isRevoked: false,
        expiresAt: new Date(Date.now() + 86400000),
        user: mockUser,
      });
      refreshTokenRepo.update.mockResolvedValueOnce({ affected: 0 });

      await expect(service.refresh('raced-refresh-token')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(refreshTokenRepo.save).not.toHaveBeenCalled();
    });

    it('does not open a transaction for an expired refresh token', async () => {
      // 회귀 가드(CLE-ACCT-SESSION-TOKEN 「토큰 갱신」): 단순 만료는 트랜잭션 진입 전에 401 TOKEN_EXPIRED 로 끝난다.
      refreshTokenRepo.findOne.mockResolvedValue({
        id: 'rt-1',
        userId: mockUser.id,
        familyId: 'family-1',
        isRevoked: false,
        expiresAt: new Date(Date.now() - 1000),
        user: mockUser,
      });

      await expect(service.refresh('expired-refresh-token')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
    });

    it('propagates failure when issuing the new token fails (real DB rollback verified by e2e)', async () => {
      // 회귀 가드(CLE-ACCT-SESSION-TOKEN 「토큰 갱신」): INSERT(신규 토큰 save) 실패 시 트랜잭션이 reject 된다.
      // 단위 mock 은 실제 DB 롤백을 재현하지 못하므로 여기선 에러 전파만 검증하고,
      // revoke+INSERT 가 한 트랜잭션 안에 있어 롤백된다는 사실은 dockerized e2e 로 보장한다.
      refreshTokenRepo.findOne.mockResolvedValue({
        id: 'rt-1',
        userId: mockUser.id,
        familyId: 'family-1',
        isRevoked: false,
        expiresAt: new Date(Date.now() + 86400000),
        user: mockUser,
      });
      refreshTokenRepo.save.mockRejectedValueOnce(new Error('insert failed'));

      await expect(service.refresh('valid-refresh-token')).rejects.toThrow(
        'insert failed',
      );
      expect(mockDataSource.transaction).toHaveBeenCalledTimes(1);
      // revoke 는 시도됐으나(조건부 UPDATE) INSERT 실패로 트랜잭션 전체가 reject —
      // 실 DB 에선 이 revoke 도 롤백된다(단위 mock 은 롤백 미재현).
      expect(refreshTokenRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'rt-1', isRevoked: false }),
        expect.objectContaining({ isRevoked: true }),
      );
    });

    it('should revoke family on reuse detection', async () => {
      refreshTokenRepo.findOne.mockResolvedValue({
        id: 'rt-1',
        userId: mockUser.id,
        familyId: 'family-1',
        isRevoked: true,
        expiresAt: new Date(Date.now() + 86400000),
        user: mockUser,
      });

      await expect(service.refresh('reused-refresh-token')).rejects.toThrow(
        UnauthorizedException,
      );
      expect(refreshTokenRepo.update).toHaveBeenCalledWith(
        { familyId: 'family-1' },
        { isRevoked: true },
      );
      // reuse 감지는 보안 이벤트로 LoginHistory 에 반드시 기록되어야 한다.
      const loginHistoryRecord = (
        service as unknown as {
          loginHistory: { record: jest.Mock };
        }
      ).loginHistory.record;
      expect(loginHistoryRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'token_reuse_detected',
          familyId: 'family-1',
        }),
      );
    });
  });

  describe('checkEmail', () => {
    it('should return available: true for new email', async () => {
      usersService.emailExists.mockResolvedValue(false);
      const result = await service.checkEmail('new@example.com');
      expect(result.available).toBe(true);
    });

    it('should return available: false for existing email', async () => {
      usersService.emailExists.mockResolvedValue(true);
      const result = await service.checkEmail('existing@example.com');
      expect(result.available).toBe(false);
    });
  });

  describe('resendVerification', () => {
    it('should return the same message regardless of email existence', async () => {
      usersService.findByEmail.mockResolvedValue(null);
      const result = await service.resendVerification(
        'nonexistent@example.com',
      );
      expect(result.message).toContain('If an account exists');
      expect(mailService.sendVerificationEmail).not.toHaveBeenCalled();
      expect(usersService.update).not.toHaveBeenCalled();
    });

    it('should re-issue a token and mail it for an unverified account', async () => {
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        emailVerified: false,
      } as User);

      const result = await service.resendVerification('test@example.com');

      expect(result.message).toContain('If an account exists');
      expect(usersService.update).toHaveBeenCalledWith(
        mockUser.id,
        expect.objectContaining({
          emailVerifyToken: expect.any(String),
          emailVerifyExpiresAt: expect.any(Date),
        }),
      );
      const mailCall = mailService.sendVerificationEmail.mock.calls[0];
      expect(mailCall[0]).toBe(mockUser.email);
      expect(mailCall[1]).toBe(mockUser.name);
      const [, patch] = usersService.update.mock.calls[0] as [
        string,
        { emailVerifyToken: string; emailVerifyExpiresAt: Date },
      ];
      // DB stores SHA-256 hash; email carries the raw UUID.
      // The raw token (mailed) must hash to the stored token.
      expect(patch.emailVerifyToken).toMatch(/^[0-9a-f]{64}$/);
      expect(sha256(mailCall[2])).toBe(patch.emailVerifyToken);
    });

    it('should NOT re-issue for an already-verified account', async () => {
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        emailVerified: true,
      } as User);

      const result = await service.resendVerification('test@example.com');

      expect(result.message).toContain('If an account exists');
      expect(usersService.update).not.toHaveBeenCalled();
      expect(mailService.sendVerificationEmail).not.toHaveBeenCalled();
    });

    it('should return the same message even if mail dispatch fails', async () => {
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        emailVerified: false,
      } as User);
      mailService.sendVerificationEmail.mockRejectedValueOnce(
        new Error('SMTP error'),
      );

      const result = await service.resendVerification('test@example.com');

      expect(result.message).toContain('If an account exists');
    });
  });

  describe('forgotPassword', () => {
    it('should always return same message regardless of email existence', async () => {
      usersService.findByEmail.mockResolvedValue(null);
      const result = await service.forgotPassword('nonexistent@example.com');
      expect(result.message).toContain('If an account exists');
      expect(mailService.sendPasswordResetEmail).not.toHaveBeenCalled();
      expect(usersService.update).not.toHaveBeenCalled();
    });

    it('should persist a hashed token and mail the raw token to the user', async () => {
      usersService.findByEmail.mockResolvedValue(mockUser as User);
      const before = Date.now();

      const result = await service.forgotPassword('test@example.com');
      const after = Date.now();

      expect(result.message).toContain('If an account exists');
      expect(usersService.update).toHaveBeenCalledWith(
        mockUser.id,
        expect.objectContaining({
          passwordResetToken: expect.any(String),
          passwordResetExpiresAt: expect.any(Date),
        }),
      );
      const [, patch] = usersService.update.mock.calls[0] as [
        string,
        { passwordResetToken: string; passwordResetExpiresAt: Date },
      ];

      // Token persisted to DB must be a SHA-256 hex (64 chars), not the raw UUID.
      expect(patch.passwordResetToken).toMatch(/^[0-9a-f]{64}$/);

      // Expiry must be ~30 minutes from now.
      const expiresAt = patch.passwordResetExpiresAt.getTime();
      expect(expiresAt - before).toBeGreaterThanOrEqual(29 * 60 * 1000);
      expect(expiresAt - after).toBeLessThanOrEqual(30 * 60 * 1000 + 1000);

      // Mail call must receive the RAW token (not the DB-persisted hash),
      // otherwise the reset link in the user's inbox would be unusable.
      const mailCall = mailService.sendPasswordResetEmail.mock.calls[0];
      expect(mailCall[0]).toBe(mockUser.email);
      expect(mailCall[1]).toBe(mockUser.name);
      expect(mailCall[2]).not.toBe(patch.passwordResetToken);
      expect(mailCall[2]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
    });

    it('should return the same message even if mail dispatch fails', async () => {
      usersService.findByEmail.mockResolvedValue(mockUser as User);
      mailService.sendPasswordResetEmail.mockRejectedValueOnce(
        new Error('SMTP error'),
      );

      const result = await service.forgotPassword('test@example.com');

      expect(result.message).toContain('If an account exists');
      expect(usersService.update).toHaveBeenCalled();
      expect(mailService.sendPasswordResetEmail).toHaveBeenCalled();
    });

    it('should return the same message even if the DB update fails', async () => {
      usersService.findByEmail.mockResolvedValue(mockUser as User);
      usersService.update.mockRejectedValueOnce(new Error('DB down'));

      const result = await service.forgotPassword('test@example.com');

      expect(result.message).toContain('If an account exists');
      expect(mailService.sendPasswordResetEmail).not.toHaveBeenCalled();
    });

    // forgot-password 흐름은 로그인 이력 이벤트를 남기지 않는다 (CLE-ACCT-DATA 「LoginHistory」
    // 의 이벤트 enum 에 forgot/reset 이 빠진 의도된 설계). 회귀로 "기록 누락처럼 보여" 잘못
    // 채워 넣는 일이 없도록 명시한다.
    it('does not record a login-history event', async () => {
      usersService.findByEmail.mockResolvedValue(mockUser as User);
      await service.forgotPassword('test@example.com');
      expect(loginHistoryService.record).not.toHaveBeenCalled();
    });
  });

  describe('resetPassword (token hashing)', () => {
    it('should look up the user by hashed token (not the raw value)', async () => {
      const rawToken = '11111111-2222-3333-4444-555555555555';
      const userRepoFindOne = jest.fn().mockResolvedValue(null);
      refreshTokenRepo.manager.getRepository.mockReturnValue({
        findOne: userRepoFindOne,
      });

      await expect(
        service.resetPassword(rawToken, 'NewPass123!@#'),
      ).rejects.toThrow(BadRequestException);

      // The raw UUID must never appear in the DB query — only its SHA-256 hash.
      const whereClause = userRepoFindOne.mock.calls[0][0].where as unknown as {
        passwordResetToken: string;
      };
      expect(whereClause.passwordResetToken).not.toBe(rawToken);
      expect(whereClause.passwordResetToken).toMatch(/^[0-9a-f]{64}$/);
    });

    /**
     * **성공 경로 테스트가 아예 없었다**(리뷰 W2) — 실패 경로만 있었다.
     *
     * `passwordResetToken`/`passwordResetExpiresAt` 을 `null` 로 **명시** 대입해야 한다.
     * TypeORM `update()` 는 `undefined` 필드를 SET 절에서 생략하므로, `undefined` 로
     * 회귀하면 **소비된 재설정 토큰이 DB 에 남아 재사용 가능**해진다.
     *
     * 2026-09-03 에 이 두 줄의 `null as unknown as X` 캐스트를 걷어내며 건드린 자리다.
     */
    /**
     * 강도 정책 위반의 `details[].field` 는 요청 필드 이름 `newPassword` 다(NERV Task
     * `CLE-T-MFWBE1` 항목 1). 예전에는 `password` 로 나가 클라이언트가 필드를 짚지 못했다.
     * 토큰 조회보다 먼저 검사하므로 저장소는 부르지 않는다.
     */
    it('강도 정책 위반이면 details[].field 를 newPassword 로 싣는다', async () => {
      const userRepoFindOne = jest.fn();
      refreshTokenRepo.manager.getRepository.mockReturnValue({
        findOne: userRepoFindOne,
      });

      const err: unknown = await service
        .resetPassword('11111111-2222-3333-4444-555555555555', 'short')
        .catch((err_: unknown) => err_);

      expect(err).toBeInstanceOf(BadRequestException);
      const body = (err as BadRequestException).getResponse() as {
        code: string;
        details: Array<{ field: string; code: string }>;
      };
      expect(body.code).toBe('VALIDATION_ERROR');
      expect(body.details).toEqual([
        expect.objectContaining({
          field: 'newPassword',
          code: 'INVALID_FIELD',
        }),
      ]);
      expect(userRepoFindOne).not.toHaveBeenCalled();
    });

    it('성공 시 소비된 재설정 토큰을 null 로 **명시** 대입한다', async () => {
      const rawToken = '11111111-2222-3333-4444-555555555555';
      refreshTokenRepo.manager.getRepository.mockReturnValue({
        findOne: jest.fn().mockResolvedValue({
          id: 'user-uuid',
          passwordResetExpiresAt: new Date(Date.now() + 3_600_000),
        }),
      });

      await service.resetPassword(rawToken, 'NewPass123!@#');

      expect(usersService.update).toHaveBeenCalledTimes(1);
      expect(usersService.update.mock.calls[0][0]).toBe('user-uuid');
      const patch = usersService.update.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(typeof patch.passwordHash).toBe('string');
      // `toBeNull()` 이어야 한다 — `toBeFalsy()` 면 `undefined` 회귀를 통과시킨다.
      expect(patch.passwordResetToken).toBeNull();
      expect(patch.passwordResetExpiresAt).toBeNull();
    });
  });

  describe('generateTokens (via login)', () => {
    it('should create personal workspace as fallback when user has no memberships', async () => {
      const hash = await bcrypt.hash('Test123!@#', TEST_BCRYPT_COST);
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        passwordHash: hash,
      } as User);

      // resolveTokenWorkspaceContext order: findPersonalWorkspace → listForUser → fallback create.
      workspacesService.findPersonalWorkspace.mockResolvedValue(null);
      workspacesService.listForUser.mockResolvedValue([]);
      workspacesService.findOrCreatePersonalWorkspace.mockResolvedValue({
        id: 'new-ws-uuid',
      } as never);

      const result = await service.login({
        email: 'test@example.com',
        password: 'Test123!@#',
      });

      if ('requires2fa' in result) {
        throw new Error('expected token result, got 2FA challenge');
      }
      expect(result.accessToken).toBe('mock-access-token');
      expect(
        workspacesService.findOrCreatePersonalWorkspace,
      ).toHaveBeenCalledWith('user-uuid-1', 'Test User', 'test@example.com');
    });

    it('uses existing membership over creating a personal workspace', async () => {
      const hash = await bcrypt.hash('Test123!@#', TEST_BCRYPT_COST);
      usersService.findByEmail.mockResolvedValue({
        ...mockUser,
        passwordHash: hash,
      } as User);

      // Invitation-token sign-up scenario: no personal workspace, but a team
      // membership exists — generateTokens must not auto-create personal.
      workspacesService.findPersonalWorkspace.mockResolvedValue(null);
      workspacesService.listForUser.mockResolvedValue([
        { id: 'team-ws-1', name: 'Team', role: 'editor' } as never,
      ]);

      const result = await service.login({
        email: 'test@example.com',
        password: 'Test123!@#',
      });

      if ('requires2fa' in result) {
        throw new Error('expected token result, got 2FA challenge');
      }
      expect(result.accessToken).toBe('mock-access-token');
      expect(
        workspacesService.findOrCreatePersonalWorkspace,
      ).not.toHaveBeenCalled();
      expect(workspacesService.createPersonalWorkspace).not.toHaveBeenCalled();
    });
  });

  describe('switchWorkspace (결정1)', () => {
    it('re-issues access token signed with activeWorkspaceId when the user is a member', async () => {
      usersService.findById.mockResolvedValue(mockUser as User);
      workspacesService.getMemberRole.mockResolvedValue('admin');

      const result = await service.switchWorkspace(
        'user-uuid-1',
        'target-ws-1',
      );

      expect(result.accessToken).toBe('mock-access-token');
      expect(workspacesService.getMemberRole).toHaveBeenCalledWith(
        'target-ws-1',
        'user-uuid-1',
      );
      expect(jwtService.sign).toHaveBeenCalledWith(
        expect.objectContaining({
          activeWorkspaceId: 'target-ws-1',
          role: 'admin',
        }),
        expect.anything(),
      );
      // 전환 경로는 personal 재해석을 하지 않는다(대상 멤버십만 검증).
      expect(workspacesService.findPersonalWorkspace).not.toHaveBeenCalled();
      // 전환은 access token 만 재발급 — refresh token 은 생성하지 않는다(회전 없음).
      expect(refreshTokenRepo.save).not.toHaveBeenCalled();
    });

    it('throws ForbiddenException NOT_A_MEMBER when target membership is absent', async () => {
      usersService.findById.mockResolvedValue(mockUser as User);
      workspacesService.getMemberRole.mockResolvedValue(null);

      await expect(
        service.switchWorkspace('user-uuid-1', 'foreign-ws'),
      ).rejects.toMatchObject({ response: { code: 'NOT_A_MEMBER' } });
    });

    it('throws when user not found', async () => {
      usersService.findById.mockResolvedValue(null as never);

      await expect(
        service.switchWorkspace('ghost', 'ws'),
      ).rejects.toMatchObject({ response: { code: 'TOKEN_INVALID' } });
    });
  });

  describe('verifyEmail', () => {
    it('should verify email and create workspace in transaction', async () => {
      const unverifiedUser = {
        ...mockUser,
        emailVerified: false,
        emailVerifyToken: 'valid-token',
        emailVerifyExpiresAt: new Date(Date.now() + 86400000),
      } as User;

      usersService.findByEmail.mockResolvedValue(null);
      jest
        .spyOn(service as never, 'findUserByVerifyToken' as never)
        .mockResolvedValue(unverifiedUser as never);

      const result = await service.verifyEmail('valid-token');

      expect(mockDataSource.transaction).toHaveBeenCalled();
      expect(result.accessToken).toBe('mock-access-token');
      expect(result.refreshToken).toBeDefined();
    });

    /**
     * `emailVerifyToken`/`emailVerifyExpiresAt` 을 **`null` 로 명시 대입**하는지 본다.
     *
     * TypeORM `update()` 는 `undefined` 필드를 SET 절에서 **통째로 생략**한다 — `null` 과
     * 의미가 다르다. `null` → `undefined` 로 회귀하면 **소비된 인증 토큰이 DB 에 남아**
     * 재사용 가능해지는데, 위 테스트는 `transaction` 호출 여부만 봐서 못 잡는다(리뷰 W2).
     *
     * 2026-09-03 에 이 두 줄의 `null as unknown as X` 캐스트를 걷어내며 건드린 자리다.
     */
    it('소비된 인증 토큰을 null 로 **명시** 대입한다 — undefined 면 토큰이 남는다', async () => {
      const unverifiedUser = {
        ...mockUser,
        emailVerified: false,
        emailVerifyToken: 'valid-token',
        emailVerifyExpiresAt: new Date(Date.now() + 86400000),
      } as User;
      jest
        .spyOn(service as never, 'findUserByVerifyToken' as never)
        .mockResolvedValue(unverifiedUser as never);

      const update = jest.fn().mockResolvedValue(undefined);
      mockDataSource.transaction.mockImplementation(
        async (cb: (manager: unknown) => Promise<unknown>) =>
          cb({ getRepository: jest.fn().mockReturnValue({ update }) }),
      );

      await service.verifyEmail('valid-token');

      expect(update).toHaveBeenCalledTimes(1);
      const patch = update.mock.calls[0][1] as Record<string, unknown>;
      expect(patch.emailVerified).toBe(true);
      // `toBeNull()` 이어야 한다 — `toBeFalsy()` 면 `undefined` 회귀를 통과시킨다.
      expect(patch.emailVerifyToken).toBeNull();
      expect(patch.emailVerifyExpiresAt).toBeNull();
    });

    it('should throw for invalid verification token', async () => {
      jest
        .spyOn(service as never, 'findUserByVerifyToken' as never)
        .mockResolvedValue(null as never);

      await expect(service.verifyEmail('invalid-token')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw for expired verification token', async () => {
      const expiredUser = {
        ...mockUser,
        emailVerified: false,
        emailVerifyToken: 'expired-token',
        emailVerifyExpiresAt: new Date(Date.now() - 86400000),
      } as User;

      jest
        .spyOn(service as never, 'findUserByVerifyToken' as never)
        .mockResolvedValue(expiredUser as never);

      await expect(service.verifyEmail('expired-token')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  // ========== EMAIL CHANGE (W1 — CLE-ACCT-SIGNIN 「이메일 변경」) ==========

  describe('requestEmailChange', () => {
    const NEW_EMAIL = 'new@example.com';

    beforeEach(() => {
      usersService.findById.mockResolvedValue({
        ...mockUser,
        email: 'test@example.com',
        pendingEmail: null,
      } as User);
      usersService.emailTakenByOther.mockResolvedValue(false);
      sessionsService.reauthenticate.mockResolvedValue(undefined);
      usersService.update.mockResolvedValue(mockUser as User);
      mailService.sendEmailChangeVerification.mockResolvedValue(undefined);
    });

    it('정상: 재인증 → pending 저장 → 확인 메일 발송', async () => {
      await service.requestEmailChange('user-uuid-1', NEW_EMAIL, {
        password: 'somePass',
      });

      expect(sessionsService.reauthenticate).toHaveBeenCalledWith(
        'user-uuid-1',
        { password: 'somePass' },
      );
      expect(usersService.update).toHaveBeenCalledWith(
        'user-uuid-1',
        expect.objectContaining({
          pendingEmail: NEW_EMAIL,
          emailChangeToken: expect.any(String),
          emailChangeExpiresAt: expect.any(Date),
        }),
      );
      expect(mailService.sendEmailChangeVerification).toHaveBeenCalledWith(
        NEW_EMAIL,
        mockUser.name,
        expect.any(String),
      );
    });

    it('새 이메일을 앞뒤 공백을 지우고 소문자로 pending 에 저장한다 (CLE-T-SFWX84)', async () => {
      await service.requestEmailChange('user-uuid-1', ' New@Example.COM', {
        password: 'somePass',
      });

      expect(usersService.update).toHaveBeenCalledWith(
        'user-uuid-1',
        expect.objectContaining({ pendingEmail: 'new@example.com' }),
      );
      expect(mailService.sendEmailChangeVerification).toHaveBeenCalledWith(
        'new@example.com',
        mockUser.name,
        expect.any(String),
      );
    });

    it('현재 이메일과 동일 → BadRequestException', async () => {
      await expect(
        service.requestEmailChange('user-uuid-1', 'test@example.com', {
          password: 'pw',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(mailService.sendEmailChangeVerification).not.toHaveBeenCalled();
    });

    it('다른 계정이 신규 이메일 사용 중 → ConflictException', async () => {
      usersService.emailTakenByOther.mockResolvedValue(true);
      await expect(
        service.requestEmailChange('user-uuid-1', NEW_EMAIL, {
          password: 'pw',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('user 없음 → UnauthorizedException (UNAUTHENTICATED)', async () => {
      usersService.findById.mockResolvedValue(null);
      await expect(
        service.requestEmailChange('user-uuid-1', NEW_EMAIL, {
          password: 'pw',
        }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('W6/W9 — 메일 발송 실패 시 clearPendingEmailChange 호출 후 rethrow', async () => {
      mailService.sendEmailChangeVerification.mockRejectedValueOnce(
        new Error('SMTP down'),
      );
      usersService.update.mockResolvedValue(mockUser as User);

      await expect(
        service.requestEmailChange('user-uuid-1', NEW_EMAIL, {
          password: 'pw',
        }),
      ).rejects.toThrow('SMTP down');

      // clearPendingEmailChange 는 update 를 두 번째로 호출한다(1st = pending 저장, 2nd = rollback).
      expect(usersService.update).toHaveBeenCalledTimes(2);
      const [, rollbackPatch] = usersService.update.mock.calls[1] as [
        string,
        Partial<User>,
      ];
      expect(rollbackPatch).toMatchObject({
        pendingEmail: null,
        emailChangeToken: null,
        emailChangeExpiresAt: null,
      });
    });

    it('DB 저장 토큰은 SHA-256 해시이고 메일 링크 토큰은 raw UUID (round-trip)', async () => {
      await service.requestEmailChange('user-uuid-1', NEW_EMAIL, {
        password: 'pw',
      });

      const [, patch] = usersService.update.mock.calls[0] as [
        string,
        { emailChangeToken: string },
      ];
      const mailedToken = (
        mailService.sendEmailChangeVerification.mock.calls[0] as [
          string,
          string,
          string,
        ]
      )[2];

      expect(patch.emailChangeToken).toMatch(/^[0-9a-f]{64}$/);
      expect(sha256(mailedToken)).toBe(patch.emailChangeToken);
    });
  });

  /**
   * 비밀번호 변경 · 이메일 변경 확인이 새로 발급한 세션은 로그인 유지와 상관없이 7일이다
   * ([로그인 세션 — 토큰](CLE-ACCT-SESSION-TOKEN), NERV Task `CLE-T-XF3WMA`). 30일 로그인을 이어받지 않는다.
   */
  function expectSevenDayRefreshIssued(): void {
    const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
    const created = refreshTokenRepo.create.mock.calls.at(-1)?.[0] as {
      rememberMe: boolean;
      expiresAt: Date;
    };
    expect(created.rememberMe).toBe(false);
    const ttl = created.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(SEVEN_DAYS_MS - 60_000);
    expect(ttl).toBeLessThanOrEqual(SEVEN_DAYS_MS);
  }

  describe('verifyEmailChange', () => {
    const RAW_TOKEN = '11111111-2222-3333-4444-555555555555';

    function validUser(): Partial<User> {
      return {
        ...mockUser,
        email: 'old@example.com',
        pendingEmail: 'new@example.com',
        emailChangeToken: sha256(RAW_TOKEN),
        emailChangeExpiresAt: new Date(Date.now() + 3_600_000),
      };
    }

    beforeEach(() => {
      usersService.findById.mockResolvedValue(validUser() as User);
      usersService.emailTakenByOther.mockResolvedValue(false);
      usersService.update.mockResolvedValue({
        ...validUser(),
        email: 'new@example.com',
      } as User);
      sessionsService.revokeAllFamilies.mockResolvedValue({ revoked: 1 });
      mailService.sendEmailChangedNotice.mockResolvedValue(undefined);
    });

    it('정상: 이메일 교체 → revoke → 토큰 재발급 → 통지', async () => {
      const tokens = await service.verifyEmailChange(
        'user-uuid-1',
        RAW_TOKEN,
        {},
      );

      expect(usersService.update).toHaveBeenCalledWith(
        'user-uuid-1',
        expect.objectContaining({
          email: 'new@example.com',
          pendingEmail: null,
          emailChangeToken: null,
        }),
      );
      expect(sessionsService.revokeAllFamilies).toHaveBeenCalledWith(
        'user-uuid-1',
        {},
      );
      expect(tokens.accessToken).toBe('mock-access-token');
      expect(tokens.refreshToken).toBeDefined();
      expectSevenDayRefreshIssued();
    });

    it('토큰 불일치 → BadRequestException', async () => {
      await expect(
        service.verifyEmailChange('user-uuid-1', 'wrong-token', {}),
      ).rejects.toThrow(BadRequestException);
    });

    it('만료된 토큰 → BadRequestException', async () => {
      usersService.findById.mockResolvedValue({
        ...validUser(),
        emailChangeExpiresAt: new Date(Date.now() - 1000),
      } as User);
      await expect(
        service.verifyEmailChange('user-uuid-1', RAW_TOKEN, {}),
      ).rejects.toThrow(BadRequestException);
    });

    it('pending 없음 → BadRequestException', async () => {
      usersService.findById.mockResolvedValue({
        ...mockUser,
        pendingEmail: null,
        emailChangeToken: null,
      } as unknown as User);
      await expect(
        service.verifyEmailChange('user-uuid-1', RAW_TOKEN, {}),
      ).rejects.toThrow(BadRequestException);
    });

    it('확인 시점 이메일 선점 → clearPending + ConflictException', async () => {
      usersService.emailTakenByOther.mockResolvedValue(true);
      await expect(
        service.verifyEmailChange('user-uuid-1', RAW_TOKEN, {}),
      ).rejects.toThrow(ConflictException);
      // clearPendingEmailChange 호출 검증
      expect(usersService.update).toHaveBeenCalledWith(
        'user-uuid-1',
        expect.objectContaining({ pendingEmail: null }),
      );
    });

    it('W7 — sendEmailChangedNotice 실패 시 logger.warn 기록 후 토큰 반환', async () => {
      mailService.sendEmailChangedNotice.mockRejectedValueOnce(
        new Error('mail timeout'),
      );
      // logger 를 spy
      const warnSpy = jest
        .spyOn(
          (service as unknown as { logger: { warn: jest.Mock } }).logger,
          'warn',
        )
        .mockImplementation(() => undefined);

      const tokens = await service.verifyEmailChange(
        'user-uuid-1',
        RAW_TOKEN,
        {},
      );
      expect(tokens.accessToken).toBe('mock-access-token');
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('sendEmailChangedNotice'),
        expect.any(String),
      );
      warnSpy.mockRestore();
    });
  });

  describe('resendEmailChange', () => {
    it('pending 있음 → 토큰 재발급 + 메일 재발송', async () => {
      usersService.findById.mockResolvedValue({
        ...mockUser,
        pendingEmail: 'new@example.com',
      } as User);
      usersService.update.mockResolvedValue(mockUser as User);
      mailService.sendEmailChangeVerification.mockResolvedValue(undefined);

      await service.resendEmailChange('user-uuid-1');

      expect(usersService.update).toHaveBeenCalledWith(
        'user-uuid-1',
        expect.objectContaining({
          emailChangeToken: expect.any(String),
          emailChangeExpiresAt: expect.any(Date),
        }),
      );
      expect(mailService.sendEmailChangeVerification).toHaveBeenCalledWith(
        'new@example.com',
        mockUser.name,
        expect.any(String),
      );
    });

    it('pending 없음 → BadRequestException', async () => {
      usersService.findById.mockResolvedValue({
        ...mockUser,
        pendingEmail: null,
      } as unknown as User);

      await expect(service.resendEmailChange('user-uuid-1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('W2 — 메일 발송 실패 시 토큰 롤백하지 않음 (request 와 비대칭, spec §1.1.B)', async () => {
      usersService.findById.mockResolvedValue({
        ...mockUser,
        pendingEmail: 'new@example.com',
      } as User);
      usersService.update.mockResolvedValue(mockUser as User);
      mailService.sendEmailChangeVerification.mockRejectedValueOnce(
        new Error('SMTP down'),
      );

      await expect(service.resendEmailChange('user-uuid-1')).rejects.toThrow(
        'SMTP down',
      );

      // request 와 달리 롤백 update 가 없다 — 토큰 재발급 1회만, pending 은 유지(NULL화 안 함).
      expect(usersService.update).toHaveBeenCalledTimes(1);
      const [, patch] = usersService.update.mock.calls[0] as [
        string,
        Partial<User>,
      ];
      expect(patch).not.toHaveProperty('pendingEmail', null);
    });
  });

  describe('cancelEmailChange', () => {
    it('pending 있는 경우 — pending 필드 초기화', async () => {
      usersService.update.mockResolvedValue(mockUser as User);

      await service.cancelEmailChange('user-uuid-1');

      expect(usersService.update).toHaveBeenCalledWith(
        'user-uuid-1',
        expect.objectContaining({
          pendingEmail: null,
          emailChangeToken: null,
          emailChangeExpiresAt: null,
        }),
      );
    });

    it('멱등 — pending 없어도 update 호출(clearPendingEmailChange)', async () => {
      usersService.update.mockResolvedValue(mockUser as User);
      await service.cancelEmailChange('user-uuid-1');
      expect(usersService.update).toHaveBeenCalledTimes(1);
    });
  });

  describe('rotateSessionAfterPasswordChange', () => {
    it('revokes all families then issues a fresh session for the current device', async () => {
      usersService.findById.mockResolvedValue({
        ...mockUser,
        id: 'user-uuid-1',
      } as User);
      const ctx = { ip: '9.9.9.9', userAgent: 'agent-x' };

      const tokens = await service.rotateSessionAfterPasswordChange(
        'user-uuid-1',
        ctx,
      );

      expect(sessionsService.revokeAllFamilies).toHaveBeenCalledWith(
        'user-uuid-1',
        ctx,
      );
      expect(tokens.accessToken).toBe('mock-access-token');
      expect(tokens.refreshToken).toBeDefined();

      // 순서 불변식(옵션 B 보안 핵심): 전 family revoke 가 새 토큰 발급보다 **먼저** 일어나야
      // 한다. 순서가 뒤집히면 방금 발급한 새 family 까지 revoke 돼 현재 디바이스가 끊긴다.
      const revokeOrder =
        sessionsService.revokeAllFamilies.mock.invocationCallOrder[0];
      const signOrder = jwtService.sign.mock.invocationCallOrder[0];
      expect(revokeOrder).toBeLessThan(signOrder);
      expectSevenDayRefreshIssued();
    });

    it('throws UnauthorizedException when the user is missing', async () => {
      usersService.findById.mockResolvedValue(null);
      await expect(
        service.rotateSessionAfterPasswordChange('ghost', {}),
      ).rejects.toThrow(UnauthorizedException);
    });
  });
});
