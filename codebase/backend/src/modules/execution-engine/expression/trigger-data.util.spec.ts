import { extractTriggerData } from './trigger-data.util';

describe('extractTriggerData', () => {
  it('extracts webhook transport (body/headers/query/method) from __triggerSource=webhook', () => {
    const data = extractTriggerData({
      __triggerSource: 'webhook',
      parameters: { userId: '1' },
      body: { event: 'push' },
      headers: { 'content-type': 'application/json' },
      query: { ref: 'main' },
      method: 'POST',
    });
    expect(data).toEqual({
      body: { event: 'push' },
      headers: { 'content-type': 'application/json' },
      query: { ref: 'main' },
      method: 'POST',
    });
    // parameters is NOT included ($params / $input.parameters exposes it).
    expect(data).not.toHaveProperty('parameters');
  });

  it('returns undefined for manual (__triggerSource=manual, only parameters)', () => {
    expect(
      extractTriggerData({ __triggerSource: 'manual', parameters: {} }),
    ).toBeUndefined();
  });

  it('returns undefined for schedule', () => {
    expect(
      extractTriggerData({ __triggerSource: 'schedule', parameters: {} }),
    ).toBeUndefined();
  });

  it('back-detects webhook when marker absent but transport fields present', () => {
    const data = extractTriggerData({ body: { x: 1 }, method: 'GET' });
    expect(data).toEqual({ body: { x: 1 }, method: 'GET' });
  });

  it('returns undefined for empty/non-object/array inputs', () => {
    expect(extractTriggerData(undefined)).toBeUndefined();
    expect(extractTriggerData(null)).toBeUndefined();
    expect(extractTriggerData('str')).toBeUndefined();
    expect(extractTriggerData([1, 2])).toBeUndefined();
    expect(extractTriggerData({})).toBeUndefined();
    expect(extractTriggerData({ parameters: {} })).toBeUndefined();
  });

  it('omits non-record headers/query and preserves body even when null', () => {
    const data = extractTriggerData({
      __triggerSource: 'webhook',
      body: null,
      headers: 'not-a-record',
      query: ['not', 'record'],
    });
    expect(data).toEqual({ body: null });
  });

  // 근거: [표현식 변수 「웹훅 요청 뷰와 환경 변수 주입」](CLE-WF-EXPR-VARS#웹훅-요청-뷰와-환경-변수-주입)
  describe('identity', () => {
    const identity = {
      userId: null,
      verified: false,
      method: null,
      source: null,
      reason: 'missing',
    };

    it('웹훅 실행 입력의 최상위 identity 를 옮긴다', () => {
      const data = extractTriggerData({
        __triggerSource: 'webhook',
        body: { message: 'hi' },
        method: 'POST',
        identity,
      });
      expect(data).toEqual({
        body: { message: 'hi' },
        method: 'POST',
        identity,
      });
    });

    it('성공형 identity 를 옮긴다(source 포함, reason 없음)', () => {
      const ok = {
        userId: 'member.01',
        verified: true,
        method: 'hmac',
        source: { service: 'cafe24', mallId: 'shop1' },
      };
      const data = extractTriggerData({
        __triggerSource: 'webhook',
        body: {},
        identity: ok,
      });
      expect(data?.identity).toEqual(ok);
      expect(data?.identity).not.toHaveProperty('reason');
    });

    it.each([
      ['null', null],
      ['문자열', 'member.01'],
      ['배열', ['x']],
      ['숫자', 1],
    ])('identity 가 객체가 아니면 옮기지 않는다: %s', (_name, value) => {
      const data = extractTriggerData({
        __triggerSource: 'webhook',
        body: {},
        identity: value,
      });
      expect(data).not.toHaveProperty('identity');
    });

    it.each([
      ['빈 객체', {}],
      ['verified 가 boolean 이 아님', { ...identity, verified: 'yes' }],
      ['알 수 없는 reason', { ...identity, reason: 'unknown' }],
      ['알 수 없는 method', { ...identity, method: 'rsa' }],
      [
        '알 수 없는 source.service',
        { ...identity, source: { service: 'x', mallId: 'm' } },
      ],
    ])('identity 모양이 규격과 다르면 옮기지 않는다: %s', (_name, value) => {
      const data = extractTriggerData({
        __triggerSource: 'webhook',
        body: {},
        identity: value,
      });
      expect(data).not.toHaveProperty('identity');
    });

    it('수동 실행 입력의 identity 는 $trigger 에 오지 않는다', () => {
      expect(
        extractTriggerData({
          __triggerSource: 'manual',
          parameters: {},
          identity,
        }),
      ).toBeUndefined();
    });

    it('identity 는 웹훅 판정 키가 아니다(마커 없이 identity 만 있으면 웹훅이 아니다)', () => {
      expect(extractTriggerData({ identity })).toBeUndefined();
    });
  });
});
