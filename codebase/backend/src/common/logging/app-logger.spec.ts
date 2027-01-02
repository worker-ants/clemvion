import { AppLogger, resolveLogFormat } from './app-logger';

/** 로거가 쓴 것을 모아 돌려준다. */
function capture(run: () => void): string {
  let written = '';
  const write = (chunk: unknown): boolean => {
    written += String(chunk);
    return true;
  };
  const out = jest.spyOn(process.stdout, 'write').mockImplementation(write);
  const err = jest.spyOn(process.stderr, 'write').mockImplementation(write);
  try {
    run();
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
  return written;
}

const parseLines = (written: string): Record<string, unknown>[] =>
  written
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe('resolveLogFormat', () => {
  it.each([
    [{ NODE_ENV: 'production' }, 'json'],
    [{ NODE_ENV: 'development' }, 'text'],
    [{}, 'text'],
    [{ NODE_ENV: 'production', LOG_FORMAT: 'text' }, 'text'],
    [{ LOG_FORMAT: ' JSON ' }, 'json'],
    [{ NODE_ENV: 'production', LOG_FORMAT: 'xml' }, 'json'],
    [{ NODE_ENV: 'production', LOG_FORMAT: '' }, 'json'],
  ])('%j → %s', (env, expected) => {
    expect(resolveLogFormat(env as NodeJS.ProcessEnv)).toBe(expected);
  });
});

describe('AppLogger', () => {
  describe('json', () => {
    const logger = new AppLogger({ format: 'json', service: 'svc' });

    it('한 줄에 JSON 하나를 쓰고 스펙의 필드 이름을 쓴다', () => {
      const [line] = parseLines(capture(() => logger.log('hello', 'Ctx')));
      expect(line).toMatchObject({
        level: 'INFO',
        service: 'svc',
        message: 'hello',
        context: 'Ctx',
      });
      expect(line.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
      // 요청 밖의 로그다.
      expect(line).not.toHaveProperty('requestId');
    });

    it.each([
      ['warn', 'WARN'],
      ['error', 'ERROR'],
      ['debug', 'DEBUG'],
    ] as const)('%s 의 level 은 %s 다', (method, level) => {
      const [line] = parseLines(capture(() => logger[method]('m', 'Ctx')));
      expect(line.level).toBe(level);
    });

    it('여러 줄 메시지와 stack 도 한 줄에 담는다', () => {
      const error = new Error('boom');
      const lines = parseLines(
        capture(() => logger.error('first\nsecond', error.stack, 'Ctx')),
      );
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        message: 'first\nsecond',
        stack: error.stack,
      });
    });

    it('메시지 · stack · 객체 · Error 의 자격 증명과 이메일을 가린다', () => {
      const error = new Error('failed for alice@example.com');
      const written = capture(() => {
        logger.warn('Bearer secret-1', 'Ctx');
        logger.error('x', `Error: password=secret-2\n    at f (a.js:1:1)`);
        logger.log(
          { password: 'secret-3', headers: { cookie: ['secret-4'] }, n: 1 },
          'Ctx',
        );
        logger.error(error);
        logger.log('with params', { clientSecret: 'secret-5' }, 'Ctx');
      });
      expect(written).not.toMatch(/secret-\d|alice/);
      expect(written).toContain('a***@example.com');
      expect(parseLines(written)).toHaveLength(5);
    });

    it('값이 비었거나 글자가 아닌 자격 증명 필드는 그대로 둔다', () => {
      const [line] = parseLines(
        capture(() => logger.log({ token: null, apiKey: false }, 'Ctx')),
      );
      expect(line.message).toEqual({ token: null, apiKey: false });
    });

    it('직렬화할 수 없는 객체도 가린다', () => {
      const broken = {
        password: 'secret-6',
        toJSON: () => {
          throw new Error('no json');
        },
      };
      const written = capture(() => logger.log(broken, 'Ctx'));
      expect(written).toContain('password');
      expect(written).not.toContain('secret-6');
    });
  });

  describe('text', () => {
    const logger = new AppLogger({ format: 'text', service: 'svc' });

    it('읽기 쉬운 한 줄을 쓰고 메시지 · 객체 · stack 을 가린다', () => {
      const written = capture(() => {
        logger.log('hello alice@example.com', 'Ctx');
        logger.log({ password: 'secret-1' }, 'Ctx');
        logger.log('params', { api_key: 'secret-2' }, 'Ctx');
        logger.error('x', 'Error: token=secret-3\n    at f (a.js:1:1)', 'Ctx');
      });
      expect(written).toContain('hello a***@example.com');
      expect(written).toContain('Ctx');
      expect(written).not.toMatch(/secret-\d/);
      expect(() => JSON.parse(written.split('\n')[0]) as unknown).toThrow();
    });
  });
});
