import { inspect } from 'node:util';

import { MAX_LOG_TEXT_LENGTH, maskLogText } from './mask-log-text';

describe('maskLogText', () => {
  it.each([
    ['Bearer 토큰', 'sent Bearer abc.def-123 to host', 'sent *** to host'],
    ['password=', 'login password=hunter2 failed', 'login *** failed'],
    ['api_key:', 'api_key: k-123 rejected', '*** rejected'],
    ['JSON 본문의 토큰', '{"access_token":"t-1","a":1}', '{***,"a":1}'],
    ['이메일', 'invite gildong@example.com now', 'invite g***@example.com now'],
    ['이메일 여러 개', 'a.b@x.io, c@y.co.kr', 'a***@x.io, ***@y.co.kr'],
  ])('%s 을 가린다', (_name, raw, expected) => {
    expect(maskLogText(raw)).toBe(expected);
  });

  it('inspect 가 찍은 객체의 자격 증명 필드만 가린다', () => {
    const text = inspect({
      user: 'kim',
      password: "p'w",
      'x-api-key': 'k-1',
      nested: { botToken: 'b-1', count: 2 },
    });
    const masked = maskLogText(text);
    expect(masked).not.toMatch(/k-1|b-1|p'w/);
    expect(masked).toContain("user: 'kim'");
    expect(masked).toContain('count: 2');
  });

  it.each([
    'workflow 6f1c2b7e-1d1f-4f0e-9a55-0b8f3a1d2c3e saved in 12ms',
    'at node_modules/.pnpm/@nestjs+core@12.7.4/node_modules/x.js:1:2',
    '이미 가린 g***@example.com 은 그대로 둔다',
  ])('가릴 것이 없으면 그대로 둔다: %s', (raw) => {
    expect(maskLogText(raw)).toBe(raw);
  });

  it('너무 길면 자르고 잘라 낸 글자 수를 적는다', () => {
    const masked = maskLogText('가'.repeat(MAX_LOG_TEXT_LENGTH + 5));
    expect(masked).toBe(
      `${'가'.repeat(MAX_LOG_TEXT_LENGTH)}…(+5 chars truncated)`,
    );
  });
});
