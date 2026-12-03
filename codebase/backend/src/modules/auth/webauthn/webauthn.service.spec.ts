import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { WebAuthnService } from './webauthn.service';
import { WebAuthnCredential } from './entities/webauthn-credential.entity';
import { RefreshToken } from '../entities/refresh-token.entity';
import { User } from '../../users/entities/user.entity';
import { UsersService } from '../../users/users.service';
import { LoginHistoryService } from '../login-history.service';
import { WebAuthnAuthChallengeService } from './webauthn-auth-challenge.service';

jest.mock('@simplewebauthn/server', () => ({
  generateRegistrationOptions: jest.fn(),
  verifyRegistrationResponse: jest.fn(),
  generateAuthenticationOptions: jest.fn(),
  verifyAuthenticationResponse: jest.fn(),
}));

import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';
import { AUTH_ERROR_BODIES } from '../auth-error-bodies';

const mockedGenerateRegOpts = generateRegistrationOptions as jest.Mock;
const mockedVerifyRegResp = verifyRegistrationResponse as jest.Mock;
const _mockedGenerateAuthOpts = generateAuthenticationOptions as jest.Mock;
const mockedVerifyAuthResp = verifyAuthenticationResponse as jest.Mock;

describe('WebAuthnService', () => {
  let service: WebAuthnService;
  let credentialRepo: jest.Mocked<any>;
  let refreshTokenRepo: jest.Mocked<any>;
  // 트랜잭션 안의 `manager.getRepository(User)`. 등록 저장 · 삭제가 사용자 행을 잠그고
  // 복구 코드를 같은 트랜잭션에서 쓴다(CLE-ACCT-SIGNIN-PASSKEY 「Passkey 등록 흐름」).
  let userRepo: { findOne: jest.Mock; update: jest.Mock };
  let usersService: jest.Mocked<any>;
  let jwtService: jest.Mocked<JwtService>;
  let loginHistory: jest.Mocked<LoginHistoryService>;
  let authChallenges: { consume: jest.Mock };
  let dataSource: { transaction: jest.Mock };
  // 트랜잭션 안의 `manager.query`. 사용자 행 잠금 헬퍼가 `SET LOCAL lock_timeout` 을 보낸다.
  let managerQuery: jest.Mock;

  const userId = 'user-uuid-1';
  const mockUser = {
    id: userId,
    email: 'test@example.com',
    name: 'Test User',
    webauthnRecoveryCodes: null as string[] | null,
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    credentialRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      create: jest
        .fn()
        .mockImplementation((d) => ({ id: 'cred-uuid-1', ...d })),
      save: jest.fn().mockImplementation((d) => Promise.resolve(d)),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    refreshTokenRepo = {
      update: jest.fn().mockResolvedValue({ affected: 0 }),
    };

    userRepo = {
      findOne: jest.fn().mockResolvedValue({ id: userId }),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    usersService = {
      findById: jest.fn().mockResolvedValue(mockUser),
      update: jest.fn().mockResolvedValue(undefined),
    };

    jwtService = {
      sign: jest.fn().mockReturnValue('mock.options.token'),
      verify: jest.fn().mockReturnValue({
        kind: 'webauthn_register',
        sub: userId,
        challenge: 'abc',
      }),
    } as unknown as jest.Mocked<JwtService>;

    loginHistory = {
      record: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<LoginHistoryService>;

    authChallenges = { consume: jest.fn().mockResolvedValue(true) };

    managerQuery = jest.fn().mockResolvedValue(undefined);

    // 트랜잭션 콜백을 즉시 실행하고, manager.getRepository(Entity) 호출은
    // beforeEach 에서 만든 동일 mock 으로 라우팅한다. 이 mock 은 잠금을 흉내 내지 않는다.
    // 단위 테스트는 잠금 옵션과 호출 순서만 단언한다(verifyAuthentication 의 「행 잠금 순서」).
    // 같은 챌린지의 재전송이 한 번만 통과하는지는 e2e(`test/webauthn-2fa.e2e-spec.ts`)가
    // 실제 Redis 로 본다. 서로 다른 챌린지의 동시 요청이 행 잠금으로 직렬화되는지는
    // 어느 테스트도 실제 DB 로 보지 않는다.
    dataSource = {
      transaction: jest
        .fn()
        .mockImplementation(
          (
            cb: (manager: {
              query: jest.Mock;
              getRepository: (entity: unknown) => unknown;
            }) => Promise<unknown>,
          ) =>
            cb({
              query: managerQuery,
              getRepository: (entity: unknown) => {
                if (entity === WebAuthnCredential) return credentialRepo;
                if (entity === RefreshToken) return refreshTokenRepo;
                if (entity === User) return userRepo;
                throw new Error(
                  `unexpected entity in mock manager.getRepository: ${String(entity)}`,
                );
              },
            }),
        ),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WebAuthnService,
        {
          provide: getRepositoryToken(WebAuthnCredential),
          useValue: credentialRepo,
        },
        {
          provide: getRepositoryToken(RefreshToken),
          useValue: refreshTokenRepo,
        },
        { provide: UsersService, useValue: usersService },
        { provide: JwtService, useValue: jwtService },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockImplementation((key: string) => {
              if (key === 'webauthn') {
                return {
                  enabled: true,
                  rpID: 'localhost',
                  rpName: 'Clemvion',
                  origins: ['http://localhost:3012'],
                };
              }
              return undefined;
            }),
          },
        },
        { provide: LoginHistoryService, useValue: loginHistory },
        { provide: DataSource, useValue: dataSource },
        { provide: WebAuthnAuthChallengeService, useValue: authChallenges },
      ],
    }).compile();

    service = module.get<WebAuthnService>(WebAuthnService);
  });

  describe('generateRegistrationOptionsFor', () => {
    it('returns options + optionsToken (kind=webauthn_register)', async () => {
      mockedGenerateRegOpts.mockResolvedValue({
        challenge: 'reg-challenge',
        user: { id: 'u', name: 't', displayName: 'Test User' },
      });
      const result = await service.generateRegistrationOptionsFor(userId);
      expect(result.publicKey).toBeDefined();
      expect(result.optionsToken).toBe('mock.options.token');
      expect(jwtService.sign).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'webauthn_register',
          sub: userId,
          challenge: 'reg-challenge',
        }),
        expect.objectContaining({ expiresIn: 300 }),
      );
    });

    it('throws when user not found', async () => {
      usersService.findById.mockResolvedValue(null);
      await expect(
        service.generateRegistrationOptionsFor(userId),
      ).rejects.toThrow(NotFoundException);
    });

    it('passes excludeCredentials of existing registrations', async () => {
      credentialRepo.find.mockResolvedValue([
        { credentialId: 'cid1', transports: ['internal'] },
        { credentialId: 'cid2', transports: ['usb'] },
      ]);
      mockedGenerateRegOpts.mockResolvedValue({ challenge: 'x' });
      await service.generateRegistrationOptionsFor(userId);
      const args = mockedGenerateRegOpts.mock.calls[0][0];
      expect(args.excludeCredentials).toHaveLength(2);
      expect(args.excludeCredentials[0].id).toBe('cid1');
    });

    // v14 는 PQC 를 지원하는 런타임에서 기본 목록 맨 앞에 ML-DSA-44(-48)를 넣는다.
    // COSE 번호를 상수가 아닌 값으로 적어 상수 이름이 틀려도 잡히게 한다.
    it('pins supportedAlgorithmIDs to EdDSA, ES256, RS256 (no ML-DSA-44)', async () => {
      mockedGenerateRegOpts.mockResolvedValue({ challenge: 'x' });
      await service.generateRegistrationOptionsFor(userId);
      const args = mockedGenerateRegOpts.mock.calls[0][0];
      expect(args.supportedAlgorithmIDs).toEqual([-8, -7, -257]);
    });
  });

  describe('verifyRegistration', () => {
    const validResponse = {
      id: 'cred-base64url',
      rawId: 'cred-base64url',
      response: { transports: ['usb'] },
      type: 'public-key',
      clientExtensionResults: {},
    };

    beforeEach(() => {
      jwtService.verify = jest.fn().mockReturnValue({
        kind: 'webauthn_register',
        sub: userId,
        challenge: 'reg-challenge',
      });
      mockedVerifyRegResp.mockResolvedValue({
        verified: true,
        registrationInfo: {
          credential: {
            id: 'cred-base64url',
            publicKey: new Uint8Array([1, 2, 3]),
            counter: 0,
          },
          aaguid: '00000000-0000-0000-0000-000000000000',
        },
      });
    });

    it('saves credential + returns recovery codes on first registration', async () => {
      credentialRepo.count.mockResolvedValue(0); // before insert
      const result = await service.verifyRegistration(
        userId,
        'opts.tok',
        validResponse as never,
        'My Mac',
      );
      expect(result.verified).toBe(true);
      expect(result.credentialUuid).toBe('cred-uuid-1');
      expect(result.webauthnRecoveryCodes).toHaveLength(10);
      // credential 과 같은 트랜잭션에서 쓴다. 트랜잭션 밖 `usersService.update` 로 쓰면
      // credential 만 커밋되고 복구 코드가 빠질 수 있다.
      expect(userRepo.update).toHaveBeenCalledWith(userId, {
        webauthnRecoveryCodes: expect.any(Array),
      });
      expect(usersService.update).not.toHaveBeenCalled();
      const codes = userRepo.update.mock.calls[0][1].webauthnRecoveryCodes;
      // Verify codes are hashed (64-char hex)
      expect(codes[0]).toMatch(/^[a-f0-9]{64}$/);
    });

    // 같은 사용자의 첫 등록이 동시에 오면 둘 다 credential 0개를 읽어 복구 코드 묶음을
    // 서로 덮어썼다. 사용자 행을 먼저 잠그고 그 안에서 세고 저장해야 한 요청만 첫 등록이 된다.
    // 실제 잠금 대기는 e2e(webauthn-2fa.e2e-spec.ts)가 본다.
    it('locks the user row before counting and saving, all in one transaction', async () => {
      credentialRepo.count.mockResolvedValue(0);
      await service.verifyRegistration(
        userId,
        'opts.tok',
        validResponse as never,
      );

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(userRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: userId },
          lock: { mode: 'for_no_key_update' },
        }),
      );
      const lockOrder = userRepo.findOne.mock.invocationCallOrder[0];
      expect(lockOrder).toBeLessThan(
        credentialRepo.findOne.mock.invocationCallOrder[0],
      );
      expect(lockOrder).toBeLessThan(
        credentialRepo.count.mock.invocationCallOrder[0],
      );
      expect(lockOrder).toBeLessThan(
        credentialRepo.save.mock.invocationCallOrder[0],
      );
    });

    // REQ-SIGNIN-095: 첫 등록의 복구 코드를 저장하지 못하면 credential 저장도 되돌린다.
    // 목 트랜잭션이 예외 때 트랜잭션 안의 저장분을 버리는 모델로 바꿔서 판별한다.
    // save 가 트랜잭션 밖(`this.credentialRepo`)으로 빠지면 곧바로 커밋분에 남아 RED 가 된다.
    it('does not keep the credential when saving the recovery codes fails', async () => {
      credentialRepo.count.mockResolvedValue(0);
      userRepo.update.mockRejectedValueOnce(new Error('db down'));
      const committed: unknown[] = [];
      const pending: unknown[] = [];
      // 트랜잭션 밖 저장소(`this.credentialRepo`)의 save 는 바로 커밋분이 된다.
      credentialRepo.save.mockImplementation((d: unknown) => {
        committed.push(d);
        return Promise.resolve(d);
      });
      // 트랜잭션 안 저장소의 save 는 콜백이 끝나야 커밋분이 되고, 예외면 버려진다.
      const txCredentialRepo = {
        ...credentialRepo,
        save: jest.fn().mockImplementation((d: unknown) => {
          pending.push(d);
          return Promise.resolve(d);
        }),
      };
      dataSource.transaction.mockImplementation(
        async (cb: (m: unknown) => Promise<unknown>) => {
          const out = await cb({
            query: managerQuery,
            getRepository: (entity: unknown) =>
              entity === User ? userRepo : txCredentialRepo,
          });
          committed.push(...pending);
          return out;
        },
      );

      await expect(
        service.verifyRegistration(userId, 'opts.tok', validResponse as never),
      ).rejects.toThrow('db down');
      expect(pending).toHaveLength(1);
      expect(committed).toHaveLength(0);
    });

    it('verifies against the same pinned algorithm list as the options', async () => {
      credentialRepo.count.mockResolvedValue(0);
      await service.verifyRegistration(
        userId,
        'opts.tok',
        validResponse as never,
        'My Mac',
      );
      const args = mockedVerifyRegResp.mock.calls[0][0];
      expect(args.supportedAlgorithmIDs).toEqual([-8, -7, -257]);
    });

    it('does not regenerate recovery codes on subsequent registration', async () => {
      credentialRepo.count.mockResolvedValue(2);
      const result = await service.verifyRegistration(
        userId,
        'opts.tok',
        validResponse as never,
      );
      expect(result.webauthnRecoveryCodes).toHaveLength(0);
      expect(userRepo.update).not.toHaveBeenCalled();
      expect(usersService.update).not.toHaveBeenCalled();
    });

    it('rejects mismatched optionsToken kind', async () => {
      jwtService.verify = jest.fn().mockReturnValue({
        kind: 'webauthn_auth',
        sub: userId,
        challenge: 'x',
      });
      await expect(
        service.verifyRegistration(userId, 'opts.tok', validResponse as never),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects optionsToken sub mismatch (cross-user)', async () => {
      jwtService.verify = jest.fn().mockReturnValue({
        kind: 'webauthn_register',
        sub: 'other-user',
        challenge: 'x',
      });
      await expect(
        service.verifyRegistration(userId, 'opts.tok', validResponse as never),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects when @simplewebauthn rejects verification', async () => {
      mockedVerifyRegResp.mockResolvedValue({ verified: false });
      await expect(
        service.verifyRegistration(userId, 'opts.tok', validResponse as never),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws conflict on duplicate credentialId', async () => {
      credentialRepo.findOne.mockResolvedValueOnce({
        id: 'existing',
        credentialId: 'cred-base64url',
      });
      const err: unknown = await service
        .verifyRegistration(userId, 'opts.tok', validResponse as never)
        .catch((err_: unknown) => err_);
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as ConflictException).getResponse()).toEqual({
        ...AUTH_ERROR_BODIES.webauthnCredentialExists,
      });
      expect(credentialRepo.save).not.toHaveBeenCalled();
      expect(userRepo.update).not.toHaveBeenCalled();
    });

    // 사용자 행 잠금은 같은 사용자끼리만 줄을 세운다. 다른 사용자가 같은 credential ID 를 동시에
    // 등록하면 중복 조회를 둘 다 통과하고 UNIQUE 제약이 막는다. 순차 중복과 같은 409 로 답한다.
    it.each([
      [
        'on the error',
        { code: '23505', constraint: 'uq_webauthn_credential_credential_id' },
      ],
      [
        'on driverError',
        {
          driverError: {
            code: '23505',
            constraint: 'uq_webauthn_credential_credential_id',
          },
        },
      ],
    ])(
      'maps a concurrent credential_id unique violation (%s) to 409 WEBAUTHN_CREDENTIAL_EXISTS',
      async (_label, pgError) => {
        credentialRepo.save.mockRejectedValueOnce(
          Object.assign(new Error('duplicate key'), pgError),
        );
        const err: unknown = await service
          .verifyRegistration(userId, 'opts.tok', validResponse as never)
          .catch((err_: unknown) => err_);
        expect(err).toBeInstanceOf(ConflictException);
        expect((err as ConflictException).getResponse()).toEqual({
          ...AUTH_ERROR_BODIES.webauthnCredentialExists,
        });
      },
    );

    // 다른 UNIQUE 위반까지 이 코드로 덮으면 원인이 가려진다. 그대로 올려 전역 매핑에 맡긴다.
    it.each([
      ['another constraint', { code: '23505', constraint: 'pk_other' }],
      ['no constraint name', { code: '23505' }],
      [
        'another SQLSTATE',
        { code: '23503', constraint: 'uq_webauthn_credential_credential_id' },
      ],
    ])('rethrows a save error with %s unchanged', async (_label, pgError) => {
      const original = Object.assign(new Error('db error'), pgError);
      credentialRepo.save.mockRejectedValueOnce(original);
      await expect(
        service.verifyRegistration(userId, 'opts.tok', validResponse as never),
      ).rejects.toBe(original);
    });

    it('saves the client transports unchanged, including values outside the standard list', async () => {
      await service.verifyRegistration(userId, 'opts.tok', {
        ...validResponse,
        response: { transports: ['usb', 'smart-card', 'future-transport'] },
      } as never);
      expect(credentialRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          transports: ['usb', 'smart-card', 'future-transport'],
        }),
      );
    });

    // 필드가 없는 경우와 인증기가 getTransports() 로 빈 배열을 돌려주는 경우 둘 다 정상 등록이다.
    it.each([
      ['sends none', {}],
      ['sends an empty array', { transports: [] }],
    ])(
      'saves an empty transport list when the client %s',
      async (_label, responseBody) => {
        await service.verifyRegistration(userId, 'opts.tok', {
          ...validResponse,
          response: responseBody,
        } as never);
        expect(credentialRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({ transports: [] }),
        );
        expect(credentialRepo.save).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['is omitted', undefined, null],
      ['is empty', '', null],
      ['has only spaces', '   ', null],
      ['has surrounding spaces', '  My Mac  ', 'My Mac'],
    ])(
      'saves a trimmed device name or null when the name %s',
      async (_label, deviceName, stored) => {
        await service.verifyRegistration(
          userId,
          'opts.tok',
          validResponse as never,
          deviceName,
        );
        expect(credentialRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({ deviceName: stored }),
        );
      },
    );

    // 라이브러리는 transports 를 검증하지 않고 그대로 돌려준다. mock 이 아닌 실제 라이브러리와
    // DB 컬럼에서의 동작은 e2e(webauthn-2fa.e2e-spec.ts 케이스 H)가 본다.
    it.each([
      ['a string', 'usb'],
      ['null', null],
      ['an object', { 0: 'usb' }],
      ['an array with a number', ['usb', 1]],
      ['an array with null', ['usb', null]],
      // text[] 컬럼은 NUL 문자를 저장하지 못한다.
      ['an array with a NUL character', ['usb', 'a\u0000b']],
      ['an array with only a NUL character', ['\u0000']],
      ['an array with a leading NUL character', ['\u0000usb']],
    ])(
      'rejects transports that is %s with 400 WEBAUTHN_VERIFY_FAILED and saves nothing',
      async (_label, transports) => {
        const err: unknown = await service
          .verifyRegistration(userId, 'opts.tok', {
            ...validResponse,
            response: { transports },
          } as never)
          .catch((err_: unknown) => err_);
        expect(err).toBeInstanceOf(BadRequestException);
        expect((err as BadRequestException).getResponse()).toMatchObject({
          code: 'WEBAUTHN_VERIFY_FAILED',
        });
        expect(credentialRepo.save).not.toHaveBeenCalled();
        expect(userRepo.update).not.toHaveBeenCalled();
        expect(usersService.update).not.toHaveBeenCalled();
      },
    );
  });

  describe('verifyAuthentication', () => {
    const credentialRow = {
      id: 'cred-uuid-1',
      userId,
      credentialId: 'cred-base64url',
      publicKey: Buffer.from([1, 2, 3]),
      counter: '0',
      transports: ['usb'],
    };
    const validResponse = {
      id: 'cred-base64url',
      rawId: 'cred-base64url',
      response: {},
      type: 'public-key',
      clientExtensionResults: {},
    };

    const challengeExp = 1_800_000_300;

    beforeEach(() => {
      jwtService.verify = jest.fn().mockReturnValue({
        kind: 'webauthn_auth',
        sub: userId,
        challenge: 'auth-challenge',
        exp: challengeExp,
      });
      credentialRepo.findOne.mockResolvedValue(credentialRow);
      mockedVerifyAuthResp.mockResolvedValue({
        verified: true,
        authenticationInfo: { newCounter: 5 },
      });
    });

    it('updates counter + lastUsedAt on success', async () => {
      const result = await service.verifyAuthentication(
        userId,
        'opts.tok',
        validResponse as never,
      );
      expect(result.verified).toBe(true);
      expect(credentialRepo.update).toHaveBeenCalledWith(
        credentialRow.id,
        expect.objectContaining({
          counter: '5',
          lastUsedAt: expect.any(Date),
        }),
      );
    });

    // 행 잠금 순서(CLE-T-3QYDB2). 사용자 행(#1725)을 먼저 잠그고 그 credential 행을
    // `pessimistic_write` 로 읽어야 같은 credential 의 counter 갱신이 서로 덮어쓰지 않는다.
    describe('행 잠금 순서', () => {
      it('트랜잭션 안에서 사용자 행을 잠근 뒤 credential 행을 pessimistic_write 로 읽는다', async () => {
        await service.verifyAuthentication(
          userId,
          'opts.tok',
          validResponse as never,
        );

        expect(dataSource.transaction).toHaveBeenCalledTimes(1);
        expect(userRepo.findOne).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { id: userId },
            lock: { mode: 'for_no_key_update' },
          }),
        );
        expect(credentialRepo.findOne).toHaveBeenCalledTimes(1);
        expect(credentialRepo.findOne).toHaveBeenCalledWith({
          where: { credentialId: validResponse.id, userId },
          lock: { mode: 'pessimistic_write' },
        });
        expect(userRepo.findOne.mock.invocationCallOrder[0]).toBeLessThan(
          credentialRepo.findOne.mock.invocationCallOrder[0],
        );
        // 잠금 대기 상한(5초)은 사용자 행 잠금보다 먼저 걸려야 그 대기에도 적용된다.
        expect(managerQuery).toHaveBeenCalledWith(
          "SET LOCAL lock_timeout = '5000ms'",
        );
        expect(managerQuery.mock.invocationCallOrder[0]).toBeLessThan(
          userRepo.findOne.mock.invocationCallOrder[0],
        );
      });

      it('credential 이 없어도 같은 잠금으로 조회한다', async () => {
        credentialRepo.findOne.mockResolvedValue(null);

        await expect(
          service.verifyAuthentication(
            userId,
            'opts.tok',
            validResponse as never,
          ),
        ).rejects.toBeInstanceOf(UnauthorizedException);

        expect(credentialRepo.findOne).toHaveBeenCalledWith({
          where: { credentialId: validResponse.id, userId },
          lock: { mode: 'pessimistic_write' },
        });
        expect(credentialRepo.update).not.toHaveBeenCalled();
      });
    });

    // 라이브러리는 counter 비교를 서명 검증보다 먼저 한다. 저장값을 넘기면 서명이 틀린
    // 응답도 역행으로 거부되므로 0 을 넘겨 그 비교를 끈다(REQ-SIGNIN-070).
    it('passes counter 0 to the library so its counter check never runs before the signature check', async () => {
      credentialRepo.findOne.mockResolvedValue({
        ...credentialRow,
        counter: '7',
      });
      mockedVerifyAuthResp.mockResolvedValue({
        verified: true,
        authenticationInfo: { newCounter: 8 },
      });
      await service.verifyAuthentication(
        userId,
        'opts.tok',
        validResponse as never,
      );
      expect(mockedVerifyAuthResp).toHaveBeenCalledWith(
        expect.objectContaining({
          credential: expect.objectContaining({ counter: 0 }),
        }),
      );
      // 라이브러리에 0 을 넘겨도 저장값 비교는 서비스가 한다. 7 → 8 은 정상 증가다.
      expect(credentialRepo.update).toHaveBeenCalledWith(
        credentialRow.id,
        expect.objectContaining({ counter: '8' }),
      );
      expect(credentialRepo.delete).not.toHaveBeenCalled();
    });

    // counter 역행 삭제가 사용자 행 잠금 밖이면 같은 사용자의 삭제 · 등록 · 재발급과 순서가 갈린다.
    // credential 행 잠금보다 먼저 잡는다(사용자 행 → credential). 거꾸로 잡으면 삭제와 교착한다.
    it('locks the user row before the credential row', async () => {
      await service.verifyAuthentication(
        userId,
        'opts.tok',
        validResponse as never,
      );
      expect(userRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: userId },
          lock: { mode: 'for_no_key_update' },
        }),
      );
      expect(userRepo.findOne.mock.invocationCallOrder[0]).toBeLessThan(
        credentialRepo.findOne.mock.invocationCallOrder[0],
      );
    });

    describe('signature verified, counter compared by the service', () => {
      it.each([
        ['equal to stored (5 → 5)', '5', 5],
        ['equal to stored (1 → 1)', '1', 1],
        ['lower than stored (5 → 3)', '5', 3],
        ['zero while stored is above zero (5 → 0)', '5', 0],
      ])(
        'deletes credential + revokes all active refresh tokens + records WEBAUTHN_COUNTER_REGRESSION when %s',
        async (_label, stored, newCounter) => {
          credentialRepo.findOne.mockResolvedValue({
            ...credentialRow,
            counter: stored,
          });
          mockedVerifyAuthResp.mockResolvedValue({
            verified: true,
            authenticationInfo: { newCounter },
          });
          await expect(
            service.verifyAuthentication(
              userId,
              'opts.tok',
              validResponse as never,
            ),
          ).rejects.toMatchObject({
            response: expect.objectContaining({
              code: 'WEBAUTHN_COUNTER_REGRESSION',
            }),
          });
          expect(credentialRepo.delete).toHaveBeenCalledWith({
            id: credentialRow.id,
          });
          // 클론 공격 시 기존 활성 세션 즉시 revoke (review C-3)
          expect(refreshTokenRepo.update).toHaveBeenCalledWith(
            { userId, isRevoked: false },
            { isRevoked: true },
          );
          expect(credentialRepo.update).not.toHaveBeenCalled();
          expect(loginHistory.record).toHaveBeenCalledWith(
            expect.objectContaining({
              event: 'webauthn_failed',
              failureReason: 'WEBAUTHN_COUNTER_REGRESSION',
            }),
          );
        },
      );

      // counter 를 쓰지 않는 인증기(대부분의 플랫폼 Passkey)는 늘 0 을 보낸다.
      it('accepts stored 0 and response 0 (authenticator without a counter)', async () => {
        mockedVerifyAuthResp.mockResolvedValue({
          verified: true,
          authenticationInfo: { newCounter: 0 },
        });
        const result = await service.verifyAuthentication(
          userId,
          'opts.tok',
          validResponse as never,
        );
        expect(result.verified).toBe(true);
        expect(credentialRepo.delete).not.toHaveBeenCalled();
        expect(credentialRepo.update).toHaveBeenCalledWith(
          credentialRow.id,
          expect.objectContaining({ counter: '0' }),
        );
      });
    });

    describe('signature not verified', () => {
      // 비밀번호만 아는 사람이 서명 없이 counter 만 낮춘 응답을 보내는 경우다.
      it('rejects with WEBAUTHN_INVALID and keeps the credential and sessions even if the counter went back', async () => {
        credentialRepo.findOne.mockResolvedValue({
          ...credentialRow,
          counter: '5',
        });
        mockedVerifyAuthResp.mockResolvedValue({
          verified: false,
          authenticationInfo: { newCounter: 0 },
        });
        await expect(
          service.verifyAuthentication(
            userId,
            'opts.tok',
            validResponse as never,
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'WEBAUTHN_INVALID' }),
        });
        expect(credentialRepo.delete).not.toHaveBeenCalled();
        expect(refreshTokenRepo.update).not.toHaveBeenCalled();
        expect(credentialRepo.update).not.toHaveBeenCalled();
        expect(loginHistory.record).toHaveBeenCalledWith(
          expect.objectContaining({
            event: 'webauthn_failed',
            failureReason: 'WEBAUTHN_INVALID',
          }),
        );
      });

      // 라이브러리가 counter 문구로 던져도 서명을 확인하기 전이라 역행으로 보지 않는다.
      // 판정이 에러 문구에 기대지 않는다는 것을 잠근다.
      it('treats a library error mentioning the counter as WEBAUTHN_INVALID, not regression', async () => {
        mockedVerifyAuthResp.mockRejectedValue(
          new Error('Response counter value 0 was lower than expected 5'),
        );
        await expect(
          service.verifyAuthentication(
            userId,
            'opts.tok',
            validResponse as never,
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'WEBAUTHN_INVALID' }),
        });
        expect(credentialRepo.delete).not.toHaveBeenCalled();
        expect(refreshTokenRepo.update).not.toHaveBeenCalled();
      });
    });

    describe('Passkey authentication challenge single use', () => {
      it('records the challenge and its exp from the verified options token', async () => {
        await service.verifyAuthentication(
          userId,
          'opts.tok',
          validResponse as never,
        );
        expect(authChallenges.consume).toHaveBeenCalledWith(
          'auth-challenge',
          challengeExp,
        );
      });

      // 판정 뒤에 기록하면 동시에 온 두 요청이 모두 판정으로 간다(REQ-SIGNIN-068).
      it('records the challenge before the signature and counter judgment', async () => {
        await service.verifyAuthentication(
          userId,
          'opts.tok',
          validResponse as never,
        );
        expect(authChallenges.consume.mock.invocationCallOrder[0]).toBeLessThan(
          dataSource.transaction.mock.invocationCallOrder[0],
        );
      });

      it('rejects a used challenge with WEBAUTHN_INVALID without touching the credential or sessions', async () => {
        authChallenges.consume.mockResolvedValue(false);
        await expect(
          service.verifyAuthentication(
            userId,
            'opts.tok',
            validResponse as never,
          ),
        ).rejects.toMatchObject({
          status: 401,
          response: expect.objectContaining({ code: 'WEBAUTHN_INVALID' }),
        });
        expect(dataSource.transaction).not.toHaveBeenCalled();
        expect(mockedVerifyAuthResp).not.toHaveBeenCalled();
        expect(credentialRepo.delete).not.toHaveBeenCalled();
        expect(credentialRepo.update).not.toHaveBeenCalled();
        expect(refreshTokenRepo.update).not.toHaveBeenCalled();
        expect(loginHistory.record).toHaveBeenCalledWith(
          expect.objectContaining({
            event: 'webauthn_failed',
            failureReason: 'WEBAUTHN_INVALID',
          }),
        );
      });

      // 기록하지 못하면 한 번만 쓴다는 보장이 없어 판정으로 보내지 않는다(fail-closed).
      it('answers 503 SERVICE_UNAVAILABLE when the challenge cannot be recorded', async () => {
        authChallenges.consume.mockRejectedValue(new Error('connection lost'));
        await expect(
          service.verifyAuthentication(
            userId,
            'opts.tok',
            validResponse as never,
          ),
        ).rejects.toMatchObject({
          status: 503,
          response: expect.objectContaining({
            code: 'SERVICE_UNAVAILABLE',
            message: 'The service is temporarily unavailable.',
          }),
        });
        expect(dataSource.transaction).not.toHaveBeenCalled();
        expect(credentialRepo.delete).not.toHaveBeenCalled();
        expect(refreshTokenRepo.update).not.toHaveBeenCalled();
        expect(loginHistory.record).not.toHaveBeenCalled();
      });

      // 위조 · 만료 · 다른 사용자의 옵션 토큰으로 남의 챌린지를 미리 소진하지 못한다.
      it('does not record anything when the options token is rejected', async () => {
        jwtService.verify = jest.fn().mockReturnValue({
          kind: 'webauthn_auth',
          sub: 'someone-else',
          challenge: 'auth-challenge',
          exp: challengeExp,
        });
        await expect(
          service.verifyAuthentication(
            userId,
            'opts.tok',
            validResponse as never,
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'INVALID_OPTIONS_TOKEN' }),
        });
        expect(authChallenges.consume).not.toHaveBeenCalled();
      });
    });

    it('records WEBAUTHN_INVALID on generic verify failure', async () => {
      mockedVerifyAuthResp.mockRejectedValue(new Error('signature failed'));
      await expect(
        service.verifyAuthentication(
          userId,
          'opts.tok',
          validResponse as never,
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(loginHistory.record).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'webauthn_failed',
          failureReason: 'WEBAUTHN_INVALID',
        }),
      );
      expect(credentialRepo.delete).not.toHaveBeenCalled();
    });

    // 로그인 2단계에서 credential 이 없을 때는 서명 실패와 같은 401 `WEBAUTHN_INVALID` 다.
    // 이름 변경 · 삭제의 404 `WEBAUTHN_CREDENTIAL_NOT_FOUND` 와 뜻이 달라 나눴다(규칙 6).
    // 로그인 이력은 남기지 않는다(이전과 같다).
    it('throws 401 WEBAUTHN_INVALID without login history when credential not found', async () => {
      credentialRepo.findOne.mockResolvedValue(null);
      await expect(
        service.verifyAuthentication(
          userId,
          'opts.tok',
          validResponse as never,
        ),
      ).rejects.toMatchObject({
        status: 401,
        response: {
          code: 'WEBAUTHN_INVALID',
          message: 'WebAuthn authentication failed.',
        },
      });
      expect(loginHistory.record).not.toHaveBeenCalled();
    });
  });

  describe('verifyRecoveryCode', () => {
    function seedCodes(codes: string[] | null) {
      userRepo.findOne.mockResolvedValue({
        id: userId,
        webauthnRecoveryCodes: codes,
      });
    }

    it('returns true and removes code on match', async () => {
      const code = 'aaaa-bbbb-cccc';
      const hash = createHash('sha256').update(code).digest('hex');
      seedCodes([hash, 'other-hash']);
      const ok = await service.verifyRecoveryCode(userId, code);
      expect(ok).toBe(true);
      expect(userRepo.update).toHaveBeenCalledWith(userId, {
        webauthnRecoveryCodes: ['other-hash'],
      });
      expect(usersService.update).not.toHaveBeenCalled();
    });

    it('returns false on mismatch', async () => {
      seedCodes(['something-else']);
      const ok = await service.verifyRecoveryCode(userId, 'nope');
      expect(ok).toBe(false);
      expect(userRepo.update).not.toHaveBeenCalled();
    });

    it('returns false when the user has no recovery codes or no row', async () => {
      seedCodes(null);
      await expect(service.verifyRecoveryCode(userId, 'any')).resolves.toBe(
        false,
      );
      userRepo.findOne.mockResolvedValue(null);
      await expect(service.verifyRecoveryCode(userId, 'any')).resolves.toBe(
        false,
      );
      expect(userRepo.update).not.toHaveBeenCalled();
    });

    it('nulls out codes column when last code used', async () => {
      const code = 'last-code-aa';
      const hash = createHash('sha256').update(code).digest('hex');
      seedCodes([hash]);
      await service.verifyRecoveryCode(userId, code);
      expect(userRepo.update).toHaveBeenCalledWith(userId, {
        webauthnRecoveryCodes: null,
      });
    });

    // 읽기-수정-쓰기라 잠금 없이 같은 코드를 동시에 두 번 보내면 둘 다 통과한다. 재발급 · 마지막
    // credential 삭제와 겹치면 한쪽 쓰기가 사라진다. 사용자 행을 잠근 뒤에 코드를 읽어야 앞 요청이
    // 커밋한 값을 본다(CLE-ACCT-SIGNIN-PASSKEY 「Passkey 삭제」).
    it('locks the user row, then reads and writes the codes in the same transaction', async () => {
      const code = 'aaaa-bbbb-cccc';
      const hash = createHash('sha256').update(code).digest('hex');
      seedCodes([hash, 'other-hash']);

      await service.verifyRecoveryCode(userId, code);

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(usersService.findById).not.toHaveBeenCalled();
      expect(userRepo.findOne).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          where: { id: userId },
          lock: { mode: 'for_no_key_update' },
        }),
      );
      // 잠금 뒤의 조회가 코드를 읽는다. 잠금 전 값을 쓰면 앞 요청이 지운 코드가 다시 통과한다.
      expect(userRepo.findOne).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: { id: userId },
          select: expect.objectContaining({ webauthnRecoveryCodes: true }),
        }),
      );
      expect(userRepo.findOne.mock.invocationCallOrder[1]).toBeLessThan(
        userRepo.update.mock.invocationCallOrder[0],
      );
    });
  });

  describe('deleteCredential', () => {
    it('nulls webauthn_recovery_codes when last credential removed', async () => {
      credentialRepo.findOne.mockResolvedValue({ id: 'cred-1', userId });
      credentialRepo.count.mockResolvedValue(0); // after delete
      const result = await service.deleteCredential(userId, 'cred-1');
      expect(userRepo.update).toHaveBeenCalledWith(userId, {
        webauthnRecoveryCodes: null,
      });
      expect(usersService.update).not.toHaveBeenCalled();
      // 호출자(controller)가 2fa_disabled 감사 details 에 쓰는 remaining count.
      expect(result).toEqual({ remaining: 0 });
    });

    // 마지막 credential 삭제와 첫 등록이 겹치면 credential 이 남았는데 복구 코드가 NULL 인
    // 상태가 생길 수 있다. 등록 저장과 같은 사용자 행 잠금 안에서 조회 · 삭제 · 개수 확인 ·
    // 복구 코드 비우기를 한다(CLE-ACCT-SIGNIN-PASSKEY 「Passkey 삭제」).
    it('locks the user row before the lookup, delete and count, all in one transaction', async () => {
      credentialRepo.findOne.mockResolvedValue({ id: 'cred-1', userId });
      credentialRepo.count.mockResolvedValue(0);
      await service.deleteCredential(userId, 'cred-1');

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(userRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: userId },
          lock: { mode: 'for_no_key_update' },
        }),
      );
      const lockOrder = userRepo.findOne.mock.invocationCallOrder[0];
      for (const call of [
        credentialRepo.findOne,
        credentialRepo.delete,
        credentialRepo.count,
        userRepo.update,
      ]) {
        expect(lockOrder).toBeLessThan(call.mock.invocationCallOrder[0]);
      }
    });

    it('keeps recovery codes when other credentials remain', async () => {
      credentialRepo.findOne.mockResolvedValue({ id: 'cred-1', userId });
      credentialRepo.count.mockResolvedValue(1); // after delete
      const result = await service.deleteCredential(userId, 'cred-1');
      expect(userRepo.update).not.toHaveBeenCalled();
      expect(usersService.update).not.toHaveBeenCalled();
      expect(result).toEqual({ remaining: 1 });
    });

    it('throws NotFound for other user credential (enumeration block)', async () => {
      credentialRepo.findOne.mockResolvedValue({
        id: 'cred-1',
        userId: 'someone-else',
      });
      await expect(service.deleteCredential(userId, 'cred-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    /**
     * 동시 삭제 두 건이 `user.2fa_disabled` 감사를 두 번 남기던 결함의 회귀 테스트.
     * 형제 여덟(#1369~#1375)과 같은 클래스의 **아홉 번째이자 마지막** 자리다. 다만 이 자리는
     * 이미 `delete()` 를 쓰고 있었고 **`affected` 를 버렸을 뿐**이며, 감사는 서비스가 아니라
     * 컨트롤러가 남긴다 — 서비스가 던지면 컨트롤러가 감사에 도달하지 않는다
     * (`webauthn.controller.spec.ts` «does not record an audit log when deleteCredential throws»).
     */
    describe('동시 삭제', () => {
      it('소유자로 스코프한 DELETE 를 친다', async () => {
        credentialRepo.findOne.mockResolvedValue({ id: 'cred-1', userId });

        await service.deleteCredential(userId, 'cred-1');

        // `userId` 가 빠지면 소유권이 무락 조회 뒤 JS 비교로만 남는다 — 조건을 통째로 단언한다.
        expect(credentialRepo.delete).toHaveBeenCalledWith({
          id: 'cred-1',
          userId,
        });
      });

      it('진 쪽은 404 이고 남은 개수 조회·복구 코드 쓰기도 타지 않는다', async () => {
        credentialRepo.findOne.mockResolvedValue({ id: 'cred-1', userId });
        // 둘 다 무락 조회·소유권 비교를 통과했지만 DELETE 는 하나만 1행을 지운다.
        credentialRepo.delete.mockResolvedValueOnce({ affected: 0 });

        await expect(
          service.deleteCredential(userId, 'cred-1'),
        ).rejects.toMatchObject({
          response: { code: 'WEBAUTHN_CREDENTIAL_NOT_FOUND' },
        });
        // 진 쪽이 여기까지 오면 `remaining === 0` 일 때 복구 코드를 한 번 더 NULL 화한다.
        expect(credentialRepo.count).not.toHaveBeenCalled();
        expect(userRepo.update).not.toHaveBeenCalled();
        expect(usersService.update).not.toHaveBeenCalled();
      });

      /**
       * 판정이 `affected === 0` **명시 비교**인 이유를 붙드는 대조군.
       * `null`·`undefined` 는 드라이버가 «보고하지 않았다» 는 뜻이지 «못 지웠다» 가 아니다 —
       * `!affected` 로 되돌리면 정상 삭제가 404 로 뒤집힌다. #1371 에서 이 대조군이 빠져
       * 같은 뮤턴트가 32건을 통과했다.
       */
      it.each([[undefined], [null]])(
        'affected 가 %p(드라이버 미보고)면 정상 삭제로 취급한다',
        async (affected) => {
          credentialRepo.findOne.mockResolvedValue({ id: 'cred-1', userId });
          credentialRepo.count.mockResolvedValue(1);
          credentialRepo.delete.mockResolvedValueOnce({ affected });

          await expect(
            service.deleteCredential(userId, 'cred-1'),
          ).resolves.toEqual({ remaining: 1 });
        },
      );
    });
  });

  describe('renameCredential', () => {
    it('updates device_name when caller owns the credential', async () => {
      credentialRepo.findOne.mockResolvedValue({
        id: 'cred-1',
        userId,
        deviceName: 'old',
      });
      await service.renameCredential(userId, 'cred-1', '  My Yubikey  ');
      expect(credentialRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ deviceName: 'My Yubikey' }),
      );
    });

    it('throws NotFound for other user credential', async () => {
      credentialRepo.findOne.mockResolvedValue({
        id: 'cred-1',
        userId: 'someone-else',
      });
      await expect(
        service.renameCredential(userId, 'cred-1', 'name'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('regenerateRecoveryCodes', () => {
    it('returns 10 fresh codes when credentials registered', async () => {
      credentialRepo.count.mockResolvedValue(1);
      const codes = await service.regenerateRecoveryCodes(userId);
      expect(codes).toHaveLength(10);
      expect(userRepo.update).toHaveBeenCalledWith(userId, {
        webauthnRecoveryCodes: codes.map((c) =>
          createHash('sha256').update(c).digest('hex'),
        ),
      });
      expect(usersService.update).not.toHaveBeenCalled();
    });

    it('rejects when no credentials registered', async () => {
      credentialRepo.count.mockResolvedValue(0);
      await expect(service.regenerateRecoveryCodes(userId)).rejects.toThrow(
        ForbiddenException,
      );
      expect(userRepo.update).not.toHaveBeenCalled();
    });

    // 개수 확인과 쓰기 사이에 마지막 credential 삭제가 끼면 credential 0개 + 복구 코드 10개가 된다.
    // 삭제와 같은 사용자 행 잠금을 먼저 잡고 같은 트랜잭션에서 세고 쓴다.
    it('locks the user row before counting and writing, all in one transaction', async () => {
      credentialRepo.count.mockResolvedValue(1);
      await service.regenerateRecoveryCodes(userId);

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(userRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: userId },
          lock: { mode: 'for_no_key_update' },
        }),
      );
      const lockOrder = userRepo.findOne.mock.invocationCallOrder[0];
      expect(lockOrder).toBeLessThan(
        credentialRepo.count.mock.invocationCallOrder[0],
      );
      expect(credentialRepo.count.mock.invocationCallOrder[0]).toBeLessThan(
        userRepo.update.mock.invocationCallOrder[0],
      );
    });
  });

  describe('when feature disabled (env not configured)', () => {
    beforeEach(() => {
      (
        jest.mocked(
          (
            service as unknown as {
              configService: { get: jest.Mock };
            }
          ).configService.get,
        ) as jest.Mock
      ).mockImplementation((key: string) => {
        if (key === 'webauthn') {
          return { enabled: false, rpID: '', rpName: 'Clemvion', origins: [] };
        }
        return undefined;
      });
    });

    it('isEnabled() returns false', () => {
      expect(service.isEnabled()).toBe(false);
    });

    it('listCredentials returns empty array without DB hit', async () => {
      const result = await service.listCredentials(userId);
      expect(result).toEqual([]);
      expect(credentialRepo.find).not.toHaveBeenCalled();
    });

    // 기능이 꺼져도 저장된 credential 수를 그대로 센다. 로그인은 isEnabled() 와 함께 보고
    // Passkey 만 등록한 계정을 503 WEBAUTHN_DISABLED 로 막는다(NERV CLE-ACCT-SIGNIN
    // 「2단계 인증 방식 선택」, CLE-T-RFSJXQ). 0 을 돌려주면 그 계정이 비밀번호만으로 로그인한다.
    it('countStoredCredentials still counts stored rows', async () => {
      credentialRepo.count.mockResolvedValue(2);
      const result = await service.countStoredCredentials(userId);
      expect(result).toBe(2);
      expect(credentialRepo.count).toHaveBeenCalledWith({ where: { userId } });
    });

    it.each([
      [
        'generateRegistrationOptionsFor',
        () => service.generateRegistrationOptionsFor(userId),
      ],
      [
        'verifyRegistration',
        () => service.verifyRegistration(userId, 'token', {} as never),
      ],
      [
        'generateAuthenticationOptionsForUser',
        () => service.generateAuthenticationOptionsForUser(userId),
      ],
      [
        'verifyAuthentication',
        () => service.verifyAuthentication(userId, 'token', {} as never),
      ],
      ['verifyRecoveryCode', () => service.verifyRecoveryCode(userId, 'code')],
      [
        'renameCredential',
        () => service.renameCredential(userId, 'cred-1', 'name'),
      ],
      ['deleteCredential', () => service.deleteCredential(userId, 'cred-1')],
      [
        'regenerateRecoveryCodes',
        () => service.regenerateRecoveryCodes(userId),
      ],
    ])(
      '%s throws ServiceUnavailable (WEBAUTHN_DISABLED)',
      async (_name, fn) => {
        await expect(fn()).rejects.toThrow(ServiceUnavailableException);
        expect(authChallenges.consume).not.toHaveBeenCalled();
      },
    );
  });
});
