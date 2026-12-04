import { Logger, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { Integration } from '../integrations/entities/integration.entity';
import type { SecretResolverService } from '../secret-store/secret-resolver.service';
import {
  identityPreviousSigningSecretRef,
  identitySigningSecretRef,
  isWebChatIdentityTarget,
  readWebChatIdentityMode,
} from '../triggers/webchat-identity-secret';
import {
  parseSignedWebChatIdentity,
  signWebChatIdentity,
  WebChatIdentityService,
  webChatIdentitySignatureMatches,
  webChatIdentityTimeReason,
} from './webchat-identity.service';

// 근거: [웹채팅 고객 식별 「서명 규격」 · 「검증」](CLE-WEBCHAT-IDENTITY#검증) REQ-WCIDENT-014 ~ 024 · 036

const SECRET =
  'wci_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const PREVIOUS_SECRET =
  'wci_fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const USER_ID = 'member.01';
const ISSUED_AT = 1_700_000_000;
/** `openssl dgst -sha256 -hmac <SECRET>` 로 `v1.member.01.1700000000` 을 서명한 값. 구현과 따로 만든 기준값이다. */
const KNOWN_SIGNATURE =
  'a5b14e3ab1dfcf87deccf3e1f3512bb1ff53596868c246f6ca909accb898b60a';
const NOW_MS = ISSUED_AT * 1000 + 60_000;
const TRIGGER_ID = '11111111-1111-4111-8111-111111111111';
const WORKSPACE_ID = '22222222-2222-4222-8222-222222222222';
const INTEGRATION_ID = '33333333-3333-4333-8333-333333333333';

function signedBody(
  overrides: Record<string, unknown> = {},
  secret = SECRET,
): Record<string, unknown> {
  const userId = (overrides.userId as string | undefined) ?? USER_ID;
  const issuedAt = (overrides.issuedAt as number | undefined) ?? ISSUED_AT;
  return {
    profile: { name: '홍길동' },
    identity: {
      userId,
      issuedAt,
      signature: signWebChatIdentity(secret, userId, issuedAt),
      ...overrides,
    },
  };
}

function triggerWith(identity: Record<string, unknown> | undefined) {
  return {
    id: TRIGGER_ID,
    workspaceId: WORKSPACE_ID,
    config: {
      interaction: {
        enabled: true,
        ...(identity ? { identity } : {}),
      },
    } as Record<string, unknown>,
  };
}

function makeService(
  secretValues: Record<string, string | Error> = {
    [identitySigningSecretRef(TRIGGER_ID)]: SECRET,
  },
  integration: Partial<Integration> | null | Error = null,
) {
  const resolve = jest.fn((ref: string) => {
    const value = secretValues[ref];
    if (value === undefined) {
      return Promise.reject(new NotFoundException('Secret not found'));
    }
    if (value instanceof Error) return Promise.reject(value);
    return Promise.resolve(value);
  });
  const findOne = jest.fn(() =>
    integration instanceof Error
      ? Promise.reject(integration)
      : Promise.resolve(integration),
  );
  const service = new WebChatIdentityService(
    { resolve } as unknown as SecretResolverService,
    { findOne } as unknown as Repository<Integration>,
  );
  return { service, resolve, findOne };
}

describe('parseSignedWebChatIdentity', () => {
  const valid = {
    userId: USER_ID,
    issuedAt: ISSUED_AT,
    signature: KNOWN_SIGNATURE,
  };

  it('없거나 null 이면 missing', () => {
    expect(parseSignedWebChatIdentity(undefined)).toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(parseSignedWebChatIdentity(null)).toEqual({
      ok: false,
      reason: 'missing',
    });
  });

  it('규격에 맞으면 세 값을 그대로 돌려준다(여분 키는 보지 않는다)', () => {
    expect(parseSignedWebChatIdentity({ ...valid, extra: 1 })).toEqual({
      ok: true,
      ...valid,
    });
  });

  it.each([
    ['문자열', 'abc'],
    ['배열', [valid]],
    ['userId 숫자', { ...valid, userId: 123 }],
    ['userId 빈 문자열', { ...valid, userId: '' }],
    ['userId 129자', { ...valid, userId: 'a'.repeat(129) }],
    ['userId 줄바꿈', { ...valid, userId: 'a\nb' }],
    ['userId NUL', { ...valid, userId: 'a\u0000b' }],
    ['userId DEL', { ...valid, userId: 'a\u007fb' }],
    ['issuedAt 문자열', { ...valid, issuedAt: String(ISSUED_AT) }],
    ['issuedAt 소수', { ...valid, issuedAt: ISSUED_AT + 0.5 }],
    ['issuedAt 음수', { ...valid, issuedAt: -1 }],
    ['issuedAt NaN', { ...valid, issuedAt: Number.NaN }],
    ['issuedAt 안전 정수 밖', { ...valid, issuedAt: 2 ** 53 }],
    ['signature 63자', { ...valid, signature: KNOWN_SIGNATURE.slice(1) }],
    ['signature 65자', { ...valid, signature: `${KNOWN_SIGNATURE}0` }],
    ['signature hex 아님', { ...valid, signature: 'g'.repeat(64) }],
    ['signature 숫자', { ...valid, signature: 1 }],
  ])('%s 이면 malformed', (_label, value) => {
    expect(parseSignedWebChatIdentity(value)).toEqual({
      ok: false,
      reason: 'malformed',
    });
  });

  it('userId 는 코드 포인트로 128자까지 받는다', () => {
    expect(
      parseSignedWebChatIdentity({ ...valid, userId: '가'.repeat(128) }).ok,
    ).toBe(true);
    expect(
      parseSignedWebChatIdentity({ ...valid, userId: '😀'.repeat(128) }).ok,
    ).toBe(true);
    expect(
      parseSignedWebChatIdentity({ ...valid, userId: '😀'.repeat(129) }).ok,
    ).toBe(false);
  });

  it('대문자 hex 서명도 받는다', () => {
    expect(
      parseSignedWebChatIdentity({
        ...valid,
        signature: KNOWN_SIGNATURE.toUpperCase(),
      }).ok,
    ).toBe(true);
  });
});

describe('signWebChatIdentity · webChatIdentitySignatureMatches', () => {
  it('v1.{userId}.{issuedAt} 를 시크릿 전체로 HMAC-SHA256 서명한다', () => {
    expect(signWebChatIdentity(SECRET, USER_ID, ISSUED_AT)).toBe(
      KNOWN_SIGNATURE,
    );
  });

  it('대소문자와 상관없이 같은 서명이면 맞다', () => {
    const identity = { userId: USER_ID, issuedAt: ISSUED_AT };
    expect(
      webChatIdentitySignatureMatches(SECRET, {
        ...identity,
        signature: KNOWN_SIGNATURE,
      }),
    ).toBe(true);
    expect(
      webChatIdentitySignatureMatches(SECRET, {
        ...identity,
        signature: KNOWN_SIGNATURE.toUpperCase(),
      }),
    ).toBe(true);
  });

  it('userId · issuedAt · 시크릿 중 하나라도 다르면 맞지 않는다', () => {
    expect(
      webChatIdentitySignatureMatches(SECRET, {
        userId: 'member.02',
        issuedAt: ISSUED_AT,
        signature: KNOWN_SIGNATURE,
      }),
    ).toBe(false);
    expect(
      webChatIdentitySignatureMatches(SECRET, {
        userId: USER_ID,
        issuedAt: ISSUED_AT + 1,
        signature: KNOWN_SIGNATURE,
      }),
    ).toBe(false);
    expect(
      webChatIdentitySignatureMatches(PREVIOUS_SECRET, {
        userId: USER_ID,
        issuedAt: ISSUED_AT,
        signature: KNOWN_SIGNATURE,
      }),
    ).toBe(false);
  });
});

describe('webChatIdentityTimeReason', () => {
  const now = ISSUED_AT * 1000;

  it('86,400초 지난 것까지 받고 넘으면 expired', () => {
    expect(webChatIdentityTimeReason(ISSUED_AT - 86_400, now)).toBeNull();
    expect(webChatIdentityTimeReason(ISSUED_AT - 86_401, now)).toBe('expired');
  });

  it('300초 앞선 것까지 받고 넘으면 future', () => {
    expect(webChatIdentityTimeReason(ISSUED_AT + 300, now)).toBeNull();
    expect(webChatIdentityTimeReason(ISSUED_AT + 301, now)).toBe('future');
  });

  it('밀리초로 보낸 issuedAt 은 future 로 걸린다', () => {
    expect(webChatIdentityTimeReason(ISSUED_AT * 1000, now)).toBe('future');
  });

  it('서버 시각의 밀리초는 버린다', () => {
    expect(webChatIdentityTimeReason(ISSUED_AT - 86_400, now + 999)).toBeNull();
  });
});

describe('readWebChatIdentityMode · isWebChatIdentityTarget', () => {
  it('모드가 없거나 알 수 없는 값이면 off', () => {
    expect(readWebChatIdentityMode(undefined)).toBe('off');
    expect(readWebChatIdentityMode({})).toBe('off');
    expect(readWebChatIdentityMode({ interaction: { enabled: true } })).toBe(
      'off',
    );
    expect(
      readWebChatIdentityMode({ interaction: { identity: { mode: 'bogus' } } }),
    ).toBe('off');
    expect(
      readWebChatIdentityMode({
        interaction: { identity: { mode: 'required' } },
      }),
    ).toBe('required');
    expect(
      readWebChatIdentityMode({
        interaction: { identity: { mode: 'optional' } },
      }),
    ).toBe('optional');
  });

  it('인터랙션을 켠 공개 웹훅만 검증 대상이다', () => {
    const config = { interaction: { enabled: true } };
    expect(
      isWebChatIdentityTarget({ type: 'webhook', config, authConfigId: null }),
    ).toBe(true);
    expect(
      isWebChatIdentityTarget({
        type: 'webhook',
        config,
        authConfigId: 'auth-1',
      }),
    ).toBe(false);
    expect(
      isWebChatIdentityTarget({
        type: 'webhook',
        config: { interaction: { enabled: false } },
        authConfigId: null,
      }),
    ).toBe(false);
    expect(
      isWebChatIdentityTarget({ type: 'schedule', config, authConfigId: null }),
    ).toBe(false);
  });
});

describe('WebChatIdentityService.verifyStart', () => {
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function loggedText(): string {
    return [...warn.mock.calls, ...error.mock.calls]
      .map((args) => args.map(String).join(' '))
      .join('\n');
  }

  it('모드 off 면 서명을 보지 않고 disabled 를 남기며 로그를 쓰지 않는다(REQ-WCIDENT-014)', async () => {
    const { service, resolve } = makeService();
    const result = await service.verifyStart(
      triggerWith(undefined),
      signedBody(),
      NOW_MS,
    );
    expect(result).toEqual({
      mode: 'off',
      identity: {
        userId: null,
        verified: false,
        method: null,
        source: null,
        reason: 'disabled',
      },
    });
    expect(resolve).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('서명이 맞으면 verified 이고 reason 키가 없다(REQ-WCIDENT-020)', async () => {
    const { service, resolve } = makeService();
    const result = await service.verifyStart(
      triggerWith({ mode: 'optional' }),
      signedBody(),
      NOW_MS,
    );
    expect(result.mode).toBe('optional');
    expect(result.identity).toEqual({
      userId: USER_ID,
      verified: true,
      method: 'hmac',
      source: null,
    });
    expect('reason' in result.identity).toBe(false);
    expect(resolve).toHaveBeenCalledWith(identitySigningSecretRef(TRIGGER_ID));
    expect(warn).not.toHaveBeenCalled();
  });

  it('userId 는 받은 문자열 그대로 둔다', async () => {
    const { service } = makeService();
    const userId = ' Member.01 ';
    const result = await service.verifyStart(
      triggerWith({ mode: 'required' }),
      signedBody({ userId }),
      NOW_MS,
    );
    expect(result.identity.userId).toBe(userId);
  });

  it.each([
    ['identity 없음', { profile: {} }, 'missing'],
    ['본문이 객체가 아님', 'not-an-object', 'missing'],
    [
      '형식이 다름',
      { identity: { userId: USER_ID, issuedAt: 'x', signature: 'y' } },
      'malformed',
    ],
  ])(
    '%s 이면 서명을 계산하지 않고 %s(REQ-WCIDENT-015)',
    async (_label, body, reason) => {
      const { service, resolve } = makeService();
      const result = await service.verifyStart(
        triggerWith({ mode: 'optional' }),
        body,
        NOW_MS,
      );
      expect(result.identity).toEqual({
        userId: null,
        verified: false,
        method: null,
        source: null,
        reason,
      });
      expect(resolve).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(loggedText()).toContain(TRIGGER_ID);
      expect(loggedText()).toContain(`reason=${reason}`);
    },
  );

  it('서명이 맞지 않으면 bad_signature 이고 warn 로그에 서명 값 · 시크릿 · userId 가 없다(REQ-WCIDENT-016 · 024)', async () => {
    const { service } = makeService();
    const body = signedBody({}, PREVIOUS_SECRET);
    const result = await service.verifyStart(
      triggerWith({ mode: 'optional' }),
      body,
      NOW_MS,
    );
    expect(result.identity.reason).toBe('bad_signature');
    expect(result.identity.verified).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
    const text = loggedText();
    expect(text).toContain(TRIGGER_ID);
    expect(text).toContain('reason=bad_signature');
    expect(text).not.toContain(USER_ID);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(
      (body.identity as { signature: string }).signature,
    );
  });

  it('현재 시크릿을 읽지 못하면 secret_unavailable 이고 error 로그를 남긴다(REQ-WCIDENT-017)', async () => {
    const { service } = makeService({});
    const result = await service.verifyStart(
      triggerWith({ mode: 'required' }),
      signedBody(),
      NOW_MS,
    );
    expect(result).toEqual({
      mode: 'required',
      identity: {
        userId: null,
        verified: false,
        method: null,
        source: null,
        reason: 'secret_unavailable',
      },
    });
    expect(error).toHaveBeenCalled();
    expect(loggedText()).toContain('reason=secret_unavailable');
    expect(loggedText()).not.toContain(USER_ID);
  });

  it('복호화 실패도 secret_unavailable 이다', async () => {
    const { service } = makeService({
      [identitySigningSecretRef(TRIGGER_ID)]: new Error(
        'Secret decryption failed',
      ),
    });
    const result = await service.verifyStart(
      triggerWith({ mode: 'optional' }),
      signedBody(),
      NOW_MS,
    );
    expect(result.identity.reason).toBe('secret_unavailable');
  });

  describe('교체 유예 중인 직전 시크릿(REQ-WCIDENT-006)', () => {
    const graceUntil = new Date(NOW_MS + 60_000).toISOString();
    const graceOver = new Date(NOW_MS - 1).toISOString();
    const both = {
      [identitySigningSecretRef(TRIGGER_ID)]: SECRET,
      [identityPreviousSigningSecretRef(TRIGGER_ID)]: PREVIOUS_SECRET,
    };

    it('유예 중이면 직전 시크릿의 서명도 맞다', async () => {
      const { service, resolve } = makeService(both);
      const result = await service.verifyStart(
        triggerWith({ mode: 'required', previousExpiresAt: graceUntil }),
        signedBody({}, PREVIOUS_SECRET),
        NOW_MS,
      );
      expect(result.identity.verified).toBe(true);
      expect(resolve).toHaveBeenCalledWith(
        identityPreviousSigningSecretRef(TRIGGER_ID),
      );
    });

    it('현재 시크릿이 맞으면 직전 시크릿을 읽지 않는다', async () => {
      const { service, resolve } = makeService(both);
      await service.verifyStart(
        triggerWith({ mode: 'required', previousExpiresAt: graceUntil }),
        signedBody(),
        NOW_MS,
      );
      expect(resolve).toHaveBeenCalledTimes(1);
    });

    it('유예가 끝났으면 직전 시크릿을 쓰지 않는다', async () => {
      const { service, resolve } = makeService(both);
      const result = await service.verifyStart(
        triggerWith({ mode: 'required', previousExpiresAt: graceOver }),
        signedBody({}, PREVIOUS_SECRET),
        NOW_MS,
      );
      expect(result.identity.reason).toBe('bad_signature');
      expect(resolve).toHaveBeenCalledTimes(1);
    });

    it('previousExpiresAt 이 null 이면(즉시 폐기) 직전 시크릿을 쓰지 않는다', async () => {
      const { service, resolve } = makeService(both);
      const result = await service.verifyStart(
        triggerWith({ mode: 'required', previousExpiresAt: null }),
        signedBody({}, PREVIOUS_SECRET),
        NOW_MS,
      );
      expect(result.identity.reason).toBe('bad_signature');
      expect(resolve).toHaveBeenCalledTimes(1);
    });

    it('현재 시크릿을 읽지 못해도 직전 시크릿이 맞으면 성공한다', async () => {
      const { service } = makeService({
        [identityPreviousSigningSecretRef(TRIGGER_ID)]: PREVIOUS_SECRET,
      });
      const result = await service.verifyStart(
        triggerWith({ mode: 'required', previousExpiresAt: graceUntil }),
        signedBody({}, PREVIOUS_SECRET),
        NOW_MS,
      );
      expect(result.identity.verified).toBe(true);
    });

    it('맞는 것이 없고 직전 시크릿을 읽지 못하면 secret_unavailable', async () => {
      const { service } = makeService({
        [identitySigningSecretRef(TRIGGER_ID)]: SECRET,
      });
      const result = await service.verifyStart(
        triggerWith({ mode: 'required', previousExpiresAt: graceUntil }),
        signedBody({}, PREVIOUS_SECRET),
        NOW_MS,
      );
      expect(result.identity.reason).toBe('secret_unavailable');
    });
  });

  describe('시각(REQ-WCIDENT-018 · 019)', () => {
    it('서명이 맞고 86,400초 넘게 지났으면 expired', async () => {
      const { service } = makeService();
      const result = await service.verifyStart(
        triggerWith({ mode: 'optional' }),
        signedBody(),
        (ISSUED_AT + 86_401) * 1000,
      );
      expect(result.identity.reason).toBe('expired');
    });

    it('서명이 맞고 300초 넘게 앞서면 future', async () => {
      const { service } = makeService();
      const result = await service.verifyStart(
        triggerWith({ mode: 'optional' }),
        signedBody(),
        (ISSUED_AT - 301) * 1000,
      );
      expect(result.identity.reason).toBe('future');
    });

    it('서명을 시각보다 먼저 본다 — 오래되고 서명도 틀리면 bad_signature', async () => {
      const { service } = makeService();
      const result = await service.verifyStart(
        triggerWith({ mode: 'optional' }),
        signedBody({}, PREVIOUS_SECRET),
        (ISSUED_AT + 86_401) * 1000,
      );
      expect(result.identity.reason).toBe('bad_signature');
    });
  });

  describe('회원 ID 출처(REQ-WCIDENT-036)', () => {
    const withSource = {
      mode: 'required',
      memberSource: { service: 'cafe24', integrationId: INTEGRATION_ID },
    };

    it('같은 워크스페이스의 조직 Cafe24 통합이면 mall_id 로 source 를 채운다', async () => {
      const { service, findOne } = makeService(undefined, {
        id: INTEGRATION_ID,
        mallId: 'myshop',
      });
      const result = await service.verifyStart(
        triggerWith(withSource),
        signedBody(),
        NOW_MS,
      );
      expect(result.identity).toEqual({
        userId: USER_ID,
        verified: true,
        method: 'hmac',
        source: { service: 'cafe24', mallId: 'myshop' },
      });
      expect(findOne).toHaveBeenCalledWith({
        where: {
          id: INTEGRATION_ID,
          workspaceId: WORKSPACE_ID,
          serviceType: 'cafe24',
          scope: 'organization',
        },
        select: { id: true, mallId: true },
      });
    });

    it.each([
      ['통합이 없음(지워짐 · 개인 통합 · 다른 워크스페이스)', null],
      ['mall_id 가 비어 있음', { id: INTEGRATION_ID, mallId: null }],
      ['mall_id 가 빈 문자열', { id: INTEGRATION_ID, mallId: '' }],
    ])('%s 이면 source 는 null 이고 검증 성공은 그대로다', async (_l, row) => {
      const { service } = makeService(undefined, row as Partial<Integration>);
      const result = await service.verifyStart(
        triggerWith(withSource),
        signedBody(),
        NOW_MS,
      );
      expect(result.identity.verified).toBe(true);
      expect(result.identity.source).toBeNull();
    });

    it('통합을 읽다 실패해도 source 만 null 이다', async () => {
      const { service } = makeService(undefined, new Error('db down'));
      const result = await service.verifyStart(
        triggerWith(withSource),
        signedBody(),
        NOW_MS,
      );
      expect(result.identity.verified).toBe(true);
      expect(result.identity.source).toBeNull();
      expect(loggedText()).toContain(TRIGGER_ID);
      expect(loggedText()).not.toContain(USER_ID);
    });

    it('출처가 없으면 통합을 조회하지 않는다', async () => {
      const { service, findOne } = makeService();
      const result = await service.verifyStart(
        triggerWith({ mode: 'required' }),
        signedBody(),
        NOW_MS,
      );
      expect(result.identity.source).toBeNull();
      expect(findOne).not.toHaveBeenCalled();
    });

    it('검증에 실패하면 출처가 있어도 source 는 null 이고 통합을 조회하지 않는다', async () => {
      const { service, findOne } = makeService(undefined, {
        id: INTEGRATION_ID,
        mallId: 'myshop',
      });
      const result = await service.verifyStart(
        triggerWith({ ...withSource, mode: 'optional' }),
        signedBody({}, PREVIOUS_SECRET),
        NOW_MS,
      );
      expect(result.identity.source).toBeNull();
      expect(findOne).not.toHaveBeenCalled();
    });
  });
});
