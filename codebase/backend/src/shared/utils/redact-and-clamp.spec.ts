import { quadrupledInputCpu } from '../testing/thread-cpu';
import { REDACT_INPUT_MAX_LEN, redactAndClamp } from './redact-and-clamp';

describe('redactAndClamp', () => {
  it('자격 증명이 없는 문구는 길이만 자른다', () => {
    expect(redactAndClamp('connection refused', 200)).toBe(
      'connection refused',
    );
    expect(redactAndClamp('connection refused', 10)).toBe('connection');
  });

  it.each([
    `token=${'f'.repeat(40)}`,
    `"password":"fake ${'f'.repeat(40)}"`,
    `https://fake:${'f'.repeat(40)}@api.example.com`,
  ])('값이 자르는 경계에 걸려도 먼저 가린다 (%#)', (value) => {
    const masked = redactAndClamp(`before ${value}`, 30);
    expect(masked).toContain('***');
    expect(masked).not.toMatch(/fake|fff/);
  });

  describe('원문이 상한보다 길 때', () => {
    const long = 'f'.repeat(REDACT_INPUT_MAX_LEN);

    it.each([
      `token=${long}`,
      `"password":"${long}"`,
      `"password":"fake ${long}"`,
      `https://fake:${long}@api.example.com`,
      `https://fake:fff,${long}@api.example.com`,
      `Bearer ${long}`,
    ])('상한에 걸린 값을 남기지 않는다 (%#)', (value) => {
      const masked = redactAndClamp(`before ${value} after`, 2048);
      expect(masked).toMatch(/^before/);
      expect(masked).not.toMatch(/fake|fff/);
    });

    it('앞부분의 문구는 그대로 남긴다', () => {
      const raw = `connection refused ${'word '.repeat(20_000)}`;
      expect(redactAndClamp(raw, 200)).toBe(raw.slice(0, 200));
    });

    it('붙인 따옴표를 결과에 남기지 않는다', () => {
      const raw = `done token=${'f'.repeat(65_000)} tail ${long}`;
      expect(redactAndClamp(raw, 2048)).toBe('done *** tail');
    });

    it('공백이 없으면 상한까지는 그대로 자르고 넘으면 빈 문자열을 돌려준다', () => {
      expect(redactAndClamp(long, 200)).toBe('f'.repeat(200));
      expect(redactAndClamp(`x${long}`, 200)).toBe('');
    });
  });

  it('상한 안의 긴 문구도 길이에 비례하는 시간 안에 처리한다', async () => {
    const { cpuMs, limitMs } = await quadrupledInputCpu(
      (input) => redactAndClamp(input, 2048),
      'a-',
      REDACT_INPUT_MAX_LEN / 4,
    );
    expect(cpuMs).toBeLessThan(limitMs);
  }, 60_000);
});
