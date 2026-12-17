import {
  isTriggerIdentity,
  triggerIdentityOf,
  verifiedPrincipalOf,
} from './trigger-identity';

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

// 근거: [실행 맥락 「노드 핸들러 맥락」](CLE-EXEC-CONTEXT), [SOP 노드 「턴 맥락」](CLE-NODE-SOP-EXEC)
describe('verifiedPrincipalOf', () => {
  const verified = {
    userId: 'member.01',
    verified: true,
    method: 'hmac',
    source: { service: 'cafe24', mallId: 'shop1' },
  };

  it('검증된 고객이면 회원 ID · 검증 방식 · 출처만 옮긴다', () => {
    expect(verifiedPrincipalOf({ ...verified, extra: 'x' })).toEqual({
      userId: 'member.01',
      method: 'hmac',
      source: { service: 'cafe24', mallId: 'shop1' },
    });
  });

  it('출처가 없으면 source 는 null 이다', () => {
    expect(verifiedPrincipalOf({ ...verified, source: null })).toEqual({
      userId: 'member.01',
      method: 'hmac',
      source: null,
    });
  });

  it.each([
    ['identity 없음', undefined],
    ['검증 실패', failure],
    ['verified 가 false 인데 userId 가 있음', { ...verified, verified: false }],
    ['userId 가 빈 문자열', { ...verified, userId: '' }],
    ['userId 가 null', { ...verified, userId: null }],
    ['method 가 null', { ...verified, method: null }],
    ['모양이 아님', { userId: 'member.01', verified: 'true' }],
  ])('검증된 고객이 아니면 null 이다: %s', (_name, value) => {
    expect(verifiedPrincipalOf(value)).toBeNull();
  });
});

// 근거: [SOP 노드 「턴 맥락」](CLE-NODE-SOP-EXEC#턴-맥락), [추적 이벤트 「turn_start」](CLE-SOP-EVAL-TRACE#이벤트-종류와-필드)
describe('triggerIdentityOf', () => {
  const verified = {
    userId: 'member.01',
    verified: true,
    method: 'hmac',
    source: { service: 'cafe24', mallId: 'shop1' },
  };

  it('검증된 identity 는 값을 바꾸지 않은 사본을 돌려준다', () => {
    const copy = triggerIdentityOf(verified);
    expect(copy).toEqual(verified);
    expect(copy).not.toBe(verified);
    expect(copy?.source).not.toBe(verified.source);
  });

  it('검증에 실패한 identity 는 reason 까지 그대로 옮긴다', () => {
    expect(triggerIdentityOf(failure)).toEqual(failure);
  });

  it('성공한 identity 에는 reason 키를 만들지 않는다', () => {
    expect(triggerIdentityOf(verified)).not.toHaveProperty('reason');
  });

  it('규격 밖 키는 옮기지 않는다', () => {
    expect(triggerIdentityOf({ ...verified, extra: 'x' })).toEqual(verified);
  });

  it.each([
    ['identity 없음', undefined],
    ['null', null],
    ['모양이 아님', { userId: 'member.01', verified: 'true' }],
    ['허용하지 않는 reason', { ...failure, reason: 'other' }],
  ])('identity 모양이 아니면 null 이다: %s', (_name, value) => {
    expect(triggerIdentityOf(value)).toBeNull();
  });
});
