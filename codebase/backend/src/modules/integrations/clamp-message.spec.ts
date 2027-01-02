import {
  baselineThreadCpuMs,
  smallestThreadCpuMs,
} from '../../shared/testing/thread-cpu';
import { MCP_ERROR_MESSAGE_MAX_LEN } from '../mcp/mcp-error-codes';
import { clampMessage, testFailureMessage } from './clamp-message';

describe('clampMessage', () => {
  it.each([undefined, ''])('%p 이면 Unknown error', (raw) => {
    expect(clampMessage(raw)).toBe('Unknown error');
  });

  it('상한 이하는 그대로, 넘으면 상한에서 자른다', () => {
    const atLimit = 'x'.repeat(MCP_ERROR_MESSAGE_MAX_LEN);
    expect(clampMessage(atLimit)).toBe(atLimit);
    expect(clampMessage(`${atLimit}overflow`)).toBe(atLimit);
  });
});

describe('testFailureMessage', () => {
  it.each([undefined, ''])('%p 이면 Unknown error', (raw) => {
    expect(testFailureMessage(raw)).toBe('Unknown error');
  });

  it('자격 증명 꼴의 값을 가리고 나머지는 남긴다', () => {
    expect(testFailureMessage('login failed: password=hunter2 (535)')).toBe(
      'login failed: *** (535)',
    );
  });

  it('길이 상한에 걸린 값도 가린 뒤에 자른다', () => {
    const head = `${'x'.repeat(MCP_ERROR_MESSAGE_MAX_LEN - 14)} `;
    expect(testFailureMessage(`${head}password="hunter2 rest"`)).toBe(
      `${head}***`,
    );
  });

  it.each(['a-', 'eyJ-'])(
    '긴 문구도 길이에 비례하는 시간 안에 처리한다 (%#)',
    async (unit) => {
      const short = unit.repeat(64_000 / unit.length);
      const limit =
        Math.max(
          await baselineThreadCpuMs(() => testFailureMessage(short)),
          5,
        ) * 3;
      expect(
        await smallestThreadCpuMs(
          () => testFailureMessage(short.repeat(2)),
          limit,
        ),
      ).toBeLessThan(limit);
    },
    60_000,
  );
});
