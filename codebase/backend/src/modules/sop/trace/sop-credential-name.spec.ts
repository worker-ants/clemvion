import {
  isSopCredentialName,
  redactSopNamedValue,
  redactSopSourcedValue,
  redactSopTraceNames,
} from './sop-credential-name';

describe('isSopCredentialName', () => {
  it.each([
    'password',
    'user_password',
    'password2',
    'orderToken',
    'access-token',
    'API Key',
    'x-api-key',
    'authorization',
    'cookie',
    '비밀번호',
    '회원 비밀번호',
    '비밀번호 확인',
    '비밀번호2',
    '인증번호(6자리)',
    '인증번호（6자리）',
    '(비밀번호)',
    'PIN 번호',
    'OTP 번호',
    'API 키',
    'ＯＴＰ',
  ])('자격 증명이다: %s', (name) => {
    expect(isSopCredentialName(name)).toBe(true);
  });

  it.each([
    '주문번호',
    '비밀번호 재설정 이메일',
    '비밀번호 변경 여부',
    'token_count',
    'secretary',
    '전화번호',
    '번호',
    '123',
    '(6자리)',
    '',
  ])('자격 증명이 아니다: %s', (name) => {
    expect(isSopCredentialName(name)).toBe(false);
  });

  it.each([
    'password',
    'passwd',
    'pwd',
    'passcode',
    'passphrase',
    'secret',
    'token',
    'otp',
    'apikey',
    'privatekey',
    'secretkey',
    'accesskey',
    '비밀번호',
    '비밀번호확인',
    '비번',
    '암호',
    '패스워드',
    '토큰',
    '시크릿',
    '인증번호',
    '인증코드',
    '핀번호',
    'pin번호',
    'otp번호',
    '비밀키',
    '개인키',
    '인증키',
    '액세스키',
    'api키',
  ])('이 말로 끝나면 자격 증명이다: %s', (ending) => {
    expect(isSopCredentialName(`회원 ${ending}`)).toBe(true);
  });

  // 고객이 보낸 카드 응답의 키가 그대로 이름이 된다. 길이 제한이 없어서 판단이 길이에 비례해야 한다.
  it.each([
    ['여는 괄호', '('.repeat(100_000)],
    ['닫힌 괄호', `${'(a)'.repeat(100_000)}b`],
    ['괄호 뒤 빈칸', `(a)${' '.repeat(100_000)}b`],
    ['숫자', `${'1'.repeat(100_000)}a`],
    ['숫자와 글자', '1a'.repeat(100_000)],
    ['기호', '-'.repeat(100_000)],
  ])('아주 긴 이름도 바로 판단한다: %s', (_kind, name) => {
    const started = performance.now();
    expect(isSopCredentialName(name)).toBe(false);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('redactSopNamedValue', () => {
  it.each([['hunter2'], [1234], [0], [false], [['a', 'b']], [{ v: 'x' }]])(
    '값을 통째로 가린다: %j',
    (value) => {
      expect(redactSopNamedValue('비밀번호', value)).toBe('***');
    },
  );

  it.each([[null], [undefined], [''], ['***'], ['[REDACTED]']])(
    '빈 값과 이미 가린 값은 그대로 둔다: %j',
    (value) => {
      expect(redactSopNamedValue('비밀번호', value)).toBe(value);
    },
  );

  it('자격 증명이 아닌 이름의 값은 그대로 둔다', () => {
    const value = { v: 'A100' };
    expect(redactSopNamedValue('주문번호', value)).toBe(value);
  });
});

describe('redactSopSourcedValue', () => {
  it.each([
    [
      '값만 가리고 출처는 남긴다',
      { value: 'x', source: 'user' },
      { value: '***', source: 'user' },
    ],
    ['출처만 있으면 그대로 둔다', { source: 'user' }, { source: 'user' }],
    ['모르는 필드가 섞이면 통째로 가린다', { source: 'user', raw: 'x' }, '***'],
    ['그 모양이 아니면 통째로 가린다', 'x', '***'],
  ])('%s', (_label, entry, masked) => {
    expect(redactSopSourcedValue('비밀번호', entry)).toEqual(masked);
    expect(redactSopSourcedValue('비밀번호 안내', entry)).toEqual(entry);
  });
});

describe('redactSopTraceNames', () => {
  const args = {
    비밀번호: { value: 'hunter2', source: 'user' },
    주문번호: { value: 'A100', source: 'user' },
  };
  const maskedArgs = {
    비밀번호: { value: '***', source: 'user' },
    주문번호: { value: 'A100', source: 'user' },
  };

  it('acquire 의 받은 값과 고를 값을 가리고 이름 · 출처는 남긴다', () => {
    expect(
      redactSopTraceNames('acquire', {
        field: '회원 비밀번호',
        resolver: 'user',
        ok: true,
        source: 'user',
        value: 'hunter2',
        offered: ['hunter2', 'swordfish'],
      }),
    ).toEqual({
      field: '회원 비밀번호',
      resolver: 'user',
      ok: true,
      source: 'user',
      value: '***',
      offered: ['***', '***'],
    });
  });

  it('acquire 가 값을 받지 못했으면 value 를 만들지 않는다', () => {
    const data = { field: '비밀번호', ok: false, reason: 'missing' };
    expect(redactSopTraceNames('acquire', data)).toEqual(data);
  });

  it('확인 카드에서 고친 값을 가린다', () => {
    expect(
      redactSopTraceNames('turn_start', {
        input: {
          kind: 'confirmation',
          changes: { 비밀번호: 'hunter2', 주문번호: 'A100' },
        },
      }),
    ).toEqual({
      input: {
        kind: 'confirmation',
        changes: { 비밀번호: '***', 주문번호: 'A100' },
      },
    });
  });

  it('도구 인자와 넘긴 작업의 인자를 가린다', () => {
    expect(
      redactSopTraceNames('tool_call', { contractId: 'login', args }),
    ).toEqual({ contractId: 'login', args: maskedArgs });
    expect(
      redactSopTraceNames('handoff', {
        reason: 'policy',
        heldActions: [{ caseId: 'c1', contractId: 'login', args }],
      }),
    ).toEqual({
      reason: 'policy',
      heldActions: [{ caseId: 'c1', contractId: 'login', args: maskedArgs }],
    });
  });

  it('두 번 걸어도 결과가 같고 넘긴 객체는 바꾸지 않는다', () => {
    const data = { contractId: 'login', args };
    const before = structuredClone(data);
    const once = redactSopTraceNames('tool_call', data);
    expect(redactSopTraceNames('tool_call', once)).toEqual(once);
    expect(data).toEqual(before);
  });

  // 조회하는 행은 크기 상한으로 필드가 빠졌거나 공용 마스킹이 `{ value, source }` 를 통째로 가렸을 수 있다.
  it.each([
    ['acquire', { truncated: ['data.field'] }],
    ['acquire', { value: 'hunter2' }],
    ['turn_start', { input: { kind: 'message', text: '안녕' } }],
    ['turn_start', { truncated: ['data.input'] }],
    ['tool_call', { args: '***' }],
    ['tool_call', { args: { password: '***' } }],
    ['handoff', { heldActions: '***' }],
    ['handoff', { heldActions: ['***'] }],
    ['llm', { params: { 비밀번호: 'x' } }],
  ])('모양이 다른 %s 는 그대로 둔다: %j', (type, data) => {
    expect(redactSopTraceNames(type, data)).toEqual(data);
  });
});
