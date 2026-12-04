import { isTriggerIdentity } from './trigger-identity';

// 근거: [웹채팅 고객 식별 「트리거 출력 identity」](CLE-WEBCHAT-IDENTITY#트리거-출력-identity)

const failure = {
  userId: null,
  verified: false,
  method: null,
  source: null,
  reason: 'bad_signature',
};

describe('isTriggerIdentity', () => {
  it.each([
    [
      '성공형(source 없음, reason 없음)',
      { userId: 'member.01', verified: true, method: 'hmac', source: null },
    ],
    [
      '성공형(cafe24 source)',
      {
        userId: 'member.01',
        verified: true,
        method: 'hmac',
        source: { service: 'cafe24', mallId: 'shop1' },
      },
    ],
    ['실패형(reason 있음)', failure],
  ])('통과: %s', (_name, value) => {
    expect(isTriggerIdentity(value)).toBe(true);
  });

  it.each([
    ['null', null],
    ['문자열', 'x'],
    ['배열', []],
    ['verified 없음', { ...failure, verified: undefined }],
    ['userId 가 숫자', { ...failure, userId: 1 }],
    ['method 가 hmac 이 아님', { ...failure, method: 'rsa' }],
    ['source 가 배열', { ...failure, source: [] }],
    ['source 가 원시값', { ...failure, source: 'cafe24' }],
    [
      'source.service 가 다름',
      { ...failure, source: { service: 'x', mallId: 'm' } },
    ],
    [
      'source.mallId 가 문자열이 아님',
      { ...failure, source: { service: 'cafe24', mallId: 1 } },
    ],
    ['reason 이 허용 밖', { ...failure, reason: 'nope' }],
  ])('거부: %s', (_name, value) => {
    expect(isTriggerIdentity(value)).toBe(false);
  });
});
