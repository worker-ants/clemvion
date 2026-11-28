import { VALUE_MASK_MARKER } from '../../../shared/utils/sanitize-error-message';
import { describeClientFailure } from './client-failure';

describe('describeClientFailure', () => {
  const secret = 'xoxb-AAA\nBBBB';

  it('Error 면 로그 · 반환 문장 모두 원문에서 비밀을 지운다', () => {
    const error = new Error(`Headers.append: "Bearer ${secret}" is bad`);

    const text = describeClientFailure(error, secret, { fallback: 'unknown' });

    expect(text.reason).toBe(
      `Headers.append: "Bearer ${VALUE_MASK_MARKER}" is bad`,
    );
    expect(text.log).toBe(text.reason);
  });

  it('detail 을 주면 로그는 그 문장을 쓰고 반환값은 message 를 쓴다. 둘 다 비밀을 지운다', () => {
    const error = new Error('fetch failed');
    const detail = jest.fn(() => `fetch failed ← cause /bot${secret}/getMe`);

    const text = describeClientFailure(error, secret, {
      fallback: 'unknown',
      detail,
    });

    expect(detail).toHaveBeenCalledWith(error);
    expect(text.log).toBe(
      `fetch failed ← cause /bot${VALUE_MASK_MARKER}/getMe`,
    );
    expect(text.reason).toBe('fetch failed');
  });

  it('Error 가 아니면 반환값은 fallback 이고 로그는 원문 문자열에서 비밀을 지운다', () => {
    const text = describeClientFailure(`raw ${secret}`, secret, {
      fallback: 'Unknown error in X',
    });

    expect(text.reason).toBe('Unknown error in X');
    expect(text.log).toBe(`raw ${VALUE_MASK_MARKER}`);
  });
});
