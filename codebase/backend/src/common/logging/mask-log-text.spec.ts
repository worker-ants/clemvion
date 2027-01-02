import { inspect } from 'node:util';

import { HEADER_VALUE_ERROR_MAX_LEN } from '../../shared/utils/sanitize-error-message';
import {
  LOG_TEXT_MASK_MARGIN,
  MAX_LOG_TEXT_LENGTH,
  maskLogText,
} from './mask-log-text';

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

  it('원문이 한도 안이면 가린 뒤에 길어져도 자르지 않는다', () => {
    const raw = 'a@bc.de '.repeat(MAX_LOG_TEXT_LENGTH / 8);
    expect(raw).toHaveLength(MAX_LOG_TEXT_LENGTH);
    expect(maskLogText(raw)).toBe('***@bc.de '.repeat(MAX_LOG_TEXT_LENGTH / 8));
  });

  it('원문이 한도를 넘고 가린 뒤에 길어지면 실제로 잘라 낸 글자 수를 적는다', () => {
    const count = MAX_LOG_TEXT_LENGTH / 8 + 1;
    const masked = '***@bc.de '.repeat(count);
    expect(maskLogText('a@bc.de '.repeat(count))).toBe(
      `${masked.slice(0, MAX_LOG_TEXT_LENGTH)}…(+${masked.length - MAX_LOG_TEXT_LENGTH} chars truncated)`,
    );
  });

  it('더 읽는 길이는 공용 패턴의 가장 긴 상한보다 크다', () => {
    expect(LOG_TEXT_MASK_MARGIN).toBeGreaterThan(HEADER_VALUE_ERROR_MAX_LEN);
  });

  describe('긴 문자열은 가린 뒤에 자른다', () => {
    /** `tail` 이 `keep` 글자만 한도 안에 들어가게 앞을 채운다. */
    const straddle = (tail: string, keep: number): string =>
      `${' '.repeat(MAX_LOG_TEXT_LENGTH - keep)}${tail}`;

    it.each([
      ['접속 문자열', 'redis://:fake-password-123@cache', 20, /fake-passw/],
      ['이메일', 'fake.user@example.com', 11, /fake\.user/],
      [
        '헤더 값 오류',
        'Headers.append: "fake-bot-token-123" is an invalid header value',
        30,
        /fake-bot/,
      ],
    ])('한도에 걸친 %s', (_name, tail, keep, leak) => {
      for (const padding of [0, LOG_TEXT_MASK_MARGIN * 2]) {
        const raw = straddle(tail, keep) + ' '.repeat(padding);
        expect(maskLogText(raw)).not.toMatch(leak);
      }
    });

    it('앞에서 많이 가려 결과가 짧아져도 읽은 범위 끝의 조각을 남기지 않는다', () => {
      const head = `Bearer ${'a'.repeat(MAX_LOG_TEXT_LENGTH)} `;
      const url = 'redis://:fake-password-123@cache';
      const window = MAX_LOG_TEXT_LENGTH + LOG_TEXT_MASK_MARGIN;
      const raw =
        head + ' '.repeat(window - head.length - 20) + url + ' '.repeat(100);
      const masked = maskLogText(raw);
      expect(masked).not.toMatch(/fake/);
      expect(masked).toMatch(/…\(\+\d+ chars truncated\)$/);
    });

    it.each([
      ['"', 'password="'],
      ["'", "apiKey: '"],
      ['`', 'clientSecret: `'],
    ])('읽은 범위에서 닫히지 않은 %s 값은 끝까지 가린다', (_quote, open) => {
      const masked = maskLogText(
        `head ${open}${'fake '.repeat(MAX_LOG_TEXT_LENGTH)}`,
      );
      expect(masked).not.toMatch(/fake/);
      expect(masked).toMatch(/^head /);
    });
  });
});
