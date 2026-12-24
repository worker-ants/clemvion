import {
  WEBCHAT_IDENTITY_SECRET_GRACE_MS,
  identityPreviousSigningSecretRef,
  identitySigningSecretRef,
  isWebChatIdentityTarget,
  isWebChatInstance,
  maskWebChatIdentitySecret,
  mergeWebChatIdentity,
  newWebChatIdentitySecret,
  pickStoredWebChatIdentity,
  planWebChatIdentityRotation,
  readStoredIdentity,
  readWebChatIdentityMode,
  requestedModeNeedsSecret,
} from './webchat-identity-secret';

// 근거: [웹채팅 고객 식별 — 고객 식별 시크릿 발급과 설치](CLE-WEBCHAT-IDENTITY-SECRET), [트리거 관리](CLE-TRIG-MANAGE) REQ-TRIG-064

const TRIGGER_ID = '11111111-2222-4333-8444-555555555555';
const INTEGRATION_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

describe('newWebChatIdentitySecret (REQ-WCIDENT-004)', () => {
  it('`wci_` 와 hex 64자다', () => {
    expect(newWebChatIdentitySecret()).toMatch(/^wci_[0-9a-f]{64}$/);
  });

  it('부를 때마다 다른 값이다', () => {
    const values = new Set(
      Array.from({ length: 20 }, () => newWebChatIdentitySecret()),
    );
    expect(values.size).toBe(20);
  });
});

describe('maskWebChatIdentitySecret (REQ-WCIDENT-005)', () => {
  it('`***` 와 끝 4자만 남긴다', () => {
    expect(maskWebChatIdentitySecret(`wci_${'0'.repeat(60)}abcd`)).toBe(
      '***abcd',
    );
  });
});

describe('시크릿 참조', () => {
  it('현재 시크릿은 `identity-signing`, 직전 시크릿은 `.v2` 다', () => {
    expect(identitySigningSecretRef(TRIGGER_ID)).toBe(
      `secret://triggers/${TRIGGER_ID}/identity-signing`,
    );
    expect(identityPreviousSigningSecretRef(TRIGGER_ID)).toBe(
      `secret://triggers/${TRIGGER_ID}/identity-signing.v2`,
    );
  });
});

describe('isWebChatInstance', () => {
  it('인터랙션을 켠 웹훅 트리거만 웹채팅 인스턴스다', () => {
    expect(
      isWebChatInstance({
        type: 'webhook',
        config: { interaction: { enabled: true } },
      }),
    ).toBe(true);
  });

  it.each([
    [
      'schedule 타입',
      { type: 'schedule', config: { interaction: { enabled: true } } },
    ],
    [
      '인터랙션 꺼짐',
      { type: 'webhook', config: { interaction: { enabled: false } } },
    ],
    ['인터랙션 없음', { type: 'webhook', config: {} }],
    ['config null', { type: 'webhook', config: null }],
  ])('%s 이면 아니다', (_label, trigger) => {
    expect(isWebChatInstance(trigger)).toBe(false);
  });
});

describe('pickStoredWebChatIdentity', () => {
  it('다섯 키만 남기고 그 밖의 키는 버린다', () => {
    expect(
      pickStoredWebChatIdentity({
        mode: 'optional',
        memberSource: { service: 'cafe24', integrationId: INTEGRATION_ID },
        maskedSecret: '***abcd',
        issuedAt: '2026-12-04T00:00:00.000Z',
        previousExpiresAt: null,
        secretRef: 'secret://triggers/x/identity-signing',
        secret: 'wci_leak',
      }),
    ).toEqual({
      mode: 'optional',
      memberSource: { service: 'cafe24', integrationId: INTEGRATION_ID },
      maskedSecret: '***abcd',
      issuedAt: '2026-12-04T00:00:00.000Z',
      previousExpiresAt: null,
    });
  });

  it.each([undefined, null, 'x', ['mode']])(
    '객체가 아니면(%p) undefined 다',
    (value) => {
      expect(pickStoredWebChatIdentity(value)).toBeUndefined();
    },
  );
});

describe('mergeWebChatIdentity (REQ-TRIG-064)', () => {
  const stored = {
    mode: 'required',
    memberSource: { service: 'cafe24', integrationId: INTEGRATION_ID },
    maskedSecret: '***abcd',
    issuedAt: '2026-12-04T00:00:00.000Z',
    previousExpiresAt: '2026-12-05T00:00:00.000Z',
  };

  it('요청에 `identity` 키가 없으면 행의 값을 그대로 둔다', () => {
    expect(mergeWebChatIdentity(stored, undefined)).toEqual(stored);
  });

  it('`{ mode }` 만 보내면 출처와 상태 필드는 행의 값이다', () => {
    expect(mergeWebChatIdentity(stored, { mode: 'off' })).toEqual({
      ...stored,
      mode: 'off',
    });
  });

  it('`memberSource: null` 이면 출처를 지운다', () => {
    const merged = mergeWebChatIdentity(stored, { memberSource: null });
    expect(merged).not.toHaveProperty('memberSource');
    expect(merged).toMatchObject({
      mode: 'required',
      issuedAt: stored.issuedAt,
    });
  });

  it('`memberSource` 객체는 `service` · `integrationId` 만 옮긴다', () => {
    const other = 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    expect(
      mergeWebChatIdentity(stored, {
        memberSource: { service: 'cafe24', integrationId: other, extra: 1 },
      }),
    ).toEqual({
      ...stored,
      memberSource: { service: 'cafe24', integrationId: other },
    });
  });

  it('서버 상태 필드는 요청에 실려도 행의 값을 이어받는다', () => {
    expect(
      mergeWebChatIdentity(stored, {
        maskedSecret: '***zzzz',
        issuedAt: '2030-01-01T00:00:00.000Z',
        previousExpiresAt: null,
      }),
    ).toEqual(stored);
  });

  it('행에 `identity` 가 없으면 요청의 `mode` · `memberSource` 만 남는다', () => {
    expect(
      mergeWebChatIdentity(undefined, {
        mode: 'off',
        memberSource: { service: 'cafe24', integrationId: INTEGRATION_ID },
      }),
    ).toEqual({
      mode: 'off',
      memberSource: { service: 'cafe24', integrationId: INTEGRATION_ID },
    });
  });

  it('남는 키가 없으면 undefined 다', () => {
    expect(mergeWebChatIdentity(undefined, {})).toBeUndefined();
    expect(mergeWebChatIdentity(undefined, undefined)).toBeUndefined();
    expect(
      mergeWebChatIdentity(undefined, { memberSource: null }),
    ).toBeUndefined();
  });
});

describe('requestedModeNeedsSecret (REQ-WCIDENT-002)', () => {
  it.each(['optional', 'required'])(
    '시크릿이 없는데 %s 를 요청하면 true 다',
    (mode) => {
      expect(requestedModeNeedsSecret({ mode }, { mode })).toBe(true);
    },
  );

  it('시크릿이 있으면 false 다', () => {
    expect(
      requestedModeNeedsSecret(
        { mode: 'required' },
        { mode: 'required', issuedAt: '2026-12-04T00:00:00.000Z' },
      ),
    ).toBe(false);
  });

  it.each([
    ['off', { mode: 'off' }],
    ['mode 없음', { memberSource: null }],
    ['identity 없음', undefined],
  ])('%s 이면 false 다', (_label, requested) => {
    expect(requestedModeNeedsSecret(requested, undefined)).toBe(false);
  });
});

describe('planWebChatIdentityRotation (REQ-WCIDENT-003 · 006 · 007 · 008)', () => {
  const now = new Date('2026-12-04T09:00:00.000Z');
  const secret = `wci_${'1'.repeat(60)}9xyz`;
  const issued = {
    mode: 'required',
    memberSource: { service: 'cafe24', integrationId: INTEGRATION_ID },
    maskedSecret: '***abcd',
    issuedAt: '2026-12-01T00:00:00.000Z',
    previousExpiresAt: null,
  };

  it('시크릿이 없으면 첫 발급이다 — 유예 없음, revokePrevious 는 무시한다', () => {
    const plan = planWebChatIdentityRotation({
      stored: { mode: 'off' },
      secret,
      revokePrevious: true,
      currentAvailable: false,
      now,
    });
    expect(plan).toEqual({
      firstIssue: true,
      revokePrevious: false,
      keepPrevious: false,
      identity: {
        mode: 'off',
        maskedSecret: '***9xyz',
        issuedAt: now.toISOString(),
        previousExpiresAt: null,
      },
    });
  });

  it('교체하면 현재 시크릿을 직전으로 두고 24시간 유예한다', () => {
    const plan = planWebChatIdentityRotation({
      stored: issued,
      secret,
      revokePrevious: false,
      currentAvailable: true,
      now,
    });
    expect(plan.firstIssue).toBe(false);
    expect(plan.revokePrevious).toBe(false);
    expect(plan.keepPrevious).toBe(true);
    expect(plan.identity).toEqual({
      ...issued,
      maskedSecret: '***9xyz',
      issuedAt: now.toISOString(),
      previousExpiresAt: new Date(
        now.getTime() + WEBCHAT_IDENTITY_SECRET_GRACE_MS,
      ).toISOString(),
    });
  });

  it('유예는 24시간이다', () => {
    expect(WEBCHAT_IDENTITY_SECRET_GRACE_MS).toBe(24 * 60 * 60 * 1000);
  });

  it('유예 중 다시 교체하면 유예를 다시 시작한다', () => {
    const plan = planWebChatIdentityRotation({
      stored: { ...issued, previousExpiresAt: '2026-12-04T10:00:00.000Z' },
      secret,
      revokePrevious: false,
      currentAvailable: true,
      now,
    });
    expect(plan.keepPrevious).toBe(true);
    expect(plan.identity.previousExpiresAt).toBe('2026-12-05T09:00:00.000Z');
  });

  it('`revokePrevious` 면 직전 시크릿을 두지 않는다', () => {
    const plan = planWebChatIdentityRotation({
      stored: { ...issued, previousExpiresAt: '2026-12-04T10:00:00.000Z' },
      secret,
      revokePrevious: true,
      currentAvailable: true,
      now,
    });
    expect(plan).toMatchObject({
      firstIssue: false,
      revokePrevious: true,
      keepPrevious: false,
    });
    expect(plan.identity.previousExpiresAt).toBeNull();
  });

  it('현재 시크릿 값을 읽지 못하면 직전 시크릿 없이 교체한다', () => {
    const plan = planWebChatIdentityRotation({
      stored: issued,
      secret,
      revokePrevious: false,
      currentAvailable: false,
      now,
    });
    expect(plan.firstIssue).toBe(false);
    expect(plan.keepPrevious).toBe(false);
    expect(plan.identity.previousExpiresAt).toBeNull();
  });

  it('결과 identity 에 평문을 싣지 않는다', () => {
    const plan = planWebChatIdentityRotation({
      stored: issued,
      secret,
      revokePrevious: false,
      currentAvailable: true,
      now,
    });
    expect(JSON.stringify(plan)).not.toContain(secret);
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

describe('readStoredIdentity', () => {
  it('config 가 없거나 interaction 이 객체가 아니면 빈 객체', () => {
    expect(readStoredIdentity(undefined)).toEqual({});
    expect(readStoredIdentity(null)).toEqual({});
    expect(readStoredIdentity({})).toEqual({});
    expect(readStoredIdentity({ interaction: 'x' })).toEqual({});
    expect(readStoredIdentity({ interaction: [] })).toEqual({});
  });

  it('identity 가 객체가 아니면 빈 객체', () => {
    expect(readStoredIdentity({ interaction: {} })).toEqual({});
    expect(readStoredIdentity({ interaction: { identity: 'x' } })).toEqual({});
    expect(readStoredIdentity({ interaction: { identity: [] } })).toEqual({});
    expect(readStoredIdentity({ interaction: { identity: null } })).toEqual({});
  });

  it('identity 객체를 그대로 돌려준다', () => {
    const identity = { mode: 'required' };
    expect(readStoredIdentity({ interaction: { identity } })).toBe(identity);
  });
});
