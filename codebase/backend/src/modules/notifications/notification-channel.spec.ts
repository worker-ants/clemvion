import {
  channelForRecipient,
  computeNotificationChannel,
} from './notification-channel';

/**
 * [알림 설정 「채널 계산」](CLE-OBS-NOTIFY-SETTINGS#채널-계산) 의 네 결과 표와 기본값 규칙 (CLE-T-EJFQ1Y).
 */
describe('computeNotificationChannel', () => {
  describe.each([
    ['execution_failed', 'executionFailedInApp', 'executionFailedEmail'],
    ['schedule_failed', 'scheduleFailedInApp', 'scheduleFailedEmail'],
  ] as const)('%s (이메일 opt-out)', (type, inAppKey, emailKey) => {
    it.each([
      [true, true, 'both'],
      [true, false, 'in_app'],
      [false, true, 'email'],
      [false, false, null],
    ] as const)('인앱 %s · 이메일 %s → %s', (inApp, email, expected) => {
      expect(
        computeNotificationChannel(
          { [inAppKey]: inApp, [emailKey]: email },
          type,
        ),
      ).toBe(expected);
    });

    it('키가 없으면 둘 다 켬으로 본다', () => {
      expect(computeNotificationChannel({}, type)).toBe('both');
      expect(computeNotificationChannel(undefined, type)).toBe('both');
    });
  });

  describe('integration_expired (이메일 opt-in)', () => {
    it.each([
      [true, true, 'both'],
      [true, false, 'in_app'],
      [false, true, 'email'],
      [false, false, null],
    ] as const)('인앱 %s · 이메일 %s → %s', (inApp, email, expected) => {
      expect(
        computeNotificationChannel(
          { integrationExpiryInApp: inApp, integrationExpiryEmail: email },
          'integration_expired',
        ),
      ).toBe(expected);
    });

    it('키가 없으면 인앱만 켬으로 본다', () => {
      expect(computeNotificationChannel({}, 'integration_expired')).toBe(
        'in_app',
      );
    });

    it('인앱을 끄고 이메일 키가 없으면 보내지 않는다', () => {
      expect(
        computeNotificationChannel(
          { integrationExpiryInApp: false },
          'integration_expired',
        ),
      ).toBeNull();
    });
  });
});

describe('sop_approval_requested (인앱 키 없음, 이메일 opt-in)', () => {
  it.each([
    [undefined, 'in_app'],
    [{}, 'in_app'],
    [{ sopApprovalRequestedEmail: false }, 'in_app'],
    [{ sopApprovalRequestedEmail: true }, 'both'],
    // 다른 유형의 인앱 키를 모두 꺼도 이 알림은 인앱으로 보낸다.
    [
      {
        executionFailedInApp: false,
        scheduleFailedInApp: false,
        integrationExpiryInApp: false,
      },
      'in_app',
    ],
  ] as const)('%j → %s', (prefs, expected) => {
    expect(computeNotificationChannel(prefs, 'sop_approval_requested')).toBe(
      expected,
    );
  });
});

describe('channelForRecipient', () => {
  it('맵에 있는 값을 그대로 돌려준다. null 은 보내지 않음이다', () => {
    const m = new Map<string, 'both' | 'in_app' | null>([
      ['a', 'in_app'],
      ['b', null],
    ]);
    expect(channelForRecipient(m, 'a', 'execution_failed')).toBe('in_app');
    expect(channelForRecipient(m, 'b', 'execution_failed')).toBeNull();
  });

  it('맵에 항목이 없으면 유형별 기본값으로 계산한다', () => {
    const m = new Map<string, 'both' | null>();
    expect(channelForRecipient(m, 'x', 'execution_failed')).toBe('both');
    expect(channelForRecipient(m, 'x', 'schedule_failed')).toBe('both');
    expect(channelForRecipient(m, 'x', 'integration_expired')).toBe('in_app');
  });
});
