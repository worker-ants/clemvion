import { maskEmail } from './mask-email';

describe('maskEmail', () => {
  it.each([
    ['alice@example.com', 'a***@example.com'],
    ['a@example.com', '***@example.com'],
    ['no-at-sign', '***'],
    ['@example.com', '***'],
  ])('%s → %s', (raw, expected) => {
    expect(maskEmail(raw)).toBe(expected);
  });
});
