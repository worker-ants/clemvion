import { withTimeout, TimeoutError } from './with-timeout';

describe('withTimeout', () => {
  it('정상 resolve 시 값을 그대로 전달한다', async () => {
    await expect(withTimeout(Promise.resolve(42), 1000, 'op')).resolves.toBe(
      42,
    );
  });

  it('deadline 경과 시 TimeoutError 로 reject 한다', async () => {
    const never = new Promise<never>(() => {});
    await expect(withTimeout(never, 10, 'slow op')).rejects.toBeInstanceOf(
      TimeoutError,
    );
  });

  it('TimeoutError 는 `<label> timed out after <ms>ms` 포맷 메시지를 갖는다', async () => {
    const never = new Promise<never>(() => {});
    await expect(withTimeout(never, 5, 'connect X')).rejects.toThrow(
      'connect X timed out after 5ms',
    );
  });

  it('non-Error reject 값은 Error 로 래핑된다', async () => {
    // 비-Error reject 흡수를 검증하는 것이 본 테스트의 목적이므로 규칙을 끈다.
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    const rejected = Promise.reject('boom');
    await expect(withTimeout(rejected, 1000, 'op')).rejects.toThrow('boom');
  });

  it('Error reject 는 원본 인스턴스를 그대로 전파한다 (래핑하지 않음)', async () => {
    const original = new Error('orig');
    await expect(
      withTimeout(Promise.reject(original), 1000, 'op'),
    ).rejects.toBe(original);
  });

  describe('타이머 정리', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('상한 안에 resolve 하면 타이머를 남기지 않는다', async () => {
      const pending = withTimeout(Promise.resolve('ok'), 1000, 'op');
      await expect(pending).resolves.toBe('ok');
      expect(jest.getTimerCount()).toBe(0);
    });

    it('상한 안에 reject 해도 타이머를 남기지 않는다', async () => {
      const pending = withTimeout(
        Promise.reject(new Error('fail')),
        1000,
        'op',
      );
      await expect(pending).rejects.toThrow('fail');
      expect(jest.getTimerCount()).toBe(0);
    });

    it('상한이 지나 거부한 뒤에도 타이머를 남기지 않는다', async () => {
      const pending = withTimeout(new Promise<never>(() => {}), 50, 'op');
      expect(jest.getTimerCount()).toBe(1);
      jest.advanceTimersByTime(50);
      await expect(pending).rejects.toBeInstanceOf(TimeoutError);
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  // Jest 는 처리되지 않은 거부를 `process` 의 'unhandledRejection' 리스너에 넘기지 않고 그 거부가 난
  // 테스트를 실패시킨다. 그래서 따로 단언하지 않고 늦은 거부를 테스트 안에서 일으킨다. 거부 핸들러를
  // 지운 구현에서는 이 테스트가 'late failure' 로 실패한다.
  it('상한 뒤에 원래 약속이 늦게 거부돼도 처리되지 않은 거부로 새지 않는다', async () => {
    let rejectLate!: (err: Error) => void;
    const late = new Promise<never>((_resolve, reject) => {
      rejectLate = reject;
    });
    await expect(withTimeout(late, 5, 'op')).rejects.toBeInstanceOf(
      TimeoutError,
    );

    rejectLate(new Error('late failure'));
    await new Promise<void>((resolve) => setImmediate(resolve));
  });

  it('TimeoutError 는 Error 하위클래스이며 name=TimeoutError (하위호환)', () => {
    const err = new TimeoutError('connect', 100);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('TimeoutError');
    expect(err.message).toBe('connect timed out after 100ms');
  });
});
