import { AppLogger, resolveLogFormat } from './app-logger';
import { LOG_MASK_BUDGET_CHARS, PRINTED_ITEMS } from './mask-log-value';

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

    it('직렬화할 수 없는 객체의 배열 · 객체 값 자격 증명도 가린다', () => {
      const broken = {
        password: ['fake-1'],
        nested: { token: { value: 'fake-2' } },
        toJSON: () => {
          throw new Error('no json');
        },
      };
      const written = capture(() => logger.log(broken, 'Ctx'));
      expect(written).toContain('password');
      expect(written).not.toMatch(/fake-\d/);
    });

    it('아주 큰 객체는 일부만 싣고 나머지 필드는 그대로 둔다', () => {
      const big = Object.fromEntries(
        Array.from({ length: PRINTED_ITEMS }, (_, i) => [
          `f${i}`,
          'a'.repeat(10_000),
        ]),
      );
      const written = capture(() =>
        logger.error(big, 'Error: x\n  at y', 'Ctx'),
      );
      const line = JSON.parse(written) as Record<string, unknown>;
      expect(written.length).toBeLessThan(LOG_MASK_BUDGET_CHARS * 2);
      expect(Object.values(line.message as object).at(-1)).toBe('[Truncated]');
      expect(line).toMatchObject({ context: 'Ctx', level: 'ERROR' });
      expect(String(line.stack)).toContain('at y');
    });

    it.each<[string, () => unknown]>([
      ['배열', () => new Array<number>(200_000).fill(1)],
      ['Buffer', () => ({ data: Buffer.alloc(200_000) })],
      [
        '객체',
        () =>
          Object.fromEntries(
            Array.from({ length: 50_000 }, (_, i) => [`k${i}`, i]),
          ),
      ],
      ['Uint8Array', () => new Uint8Array(200_000)],
      [
        '객체의 배열',
        () => Array.from({ length: 50_000 }, (_, i) => ({ id: i, on: true })),
      ],
    ])('항목이 아주 많은 %s 은 앞쪽만 싣고 뺀 개수를 적는다', (_name, big) => {
      const written = capture(() =>
        logger.log('done', { value: big() }, 'Ctx'),
      );
      expect(written.length).toBeLessThan(10_000);
      expect(written).toContain('[Truncated]');
      expect(written).toMatch(/\d+ more items/);
      expect(parseLines(written)[0]).toMatchObject({ message: 'done' });
    });

    it('항목이 한도와 같은 배열 · 객체는 모두 싣는다', () => {
      const list = Array.from({ length: PRINTED_ITEMS }, (_, i) => i);
      const fields = Object.fromEntries(list.map((i) => [`k${i}`, i]));
      const [line] = parseLines(capture(() => logger.log({ list, fields })));
      expect(line.message).toEqual({ list, fields });
    });

    it('항목이 한도보다 하나 많으면 앞의 항목과 뺀 개수만 남긴다', () => {
      const list = Array.from({ length: PRINTED_ITEMS + 1 }, (_, i) => i);
      const fields: Record<string, unknown> = Object.fromEntries(
        list.map((i) => [`k${i}`, i]),
      );
      fields.k0 = { password: 'secret-7' };
      const [line] = parseLines(capture(() => logger.log({ list, fields })));
      const kept = list.slice(0, PRINTED_ITEMS - 1);
      expect(line.message).toEqual({
        list: [...kept, '[Truncated] 2 more items'],
        fields: {
          ...Object.fromEntries(kept.map((i) => [`k${i}`, i])),
          k0: { password: '***' },
          '[Truncated]': '2 more items',
        },
      });
    });

    it.each<[string, () => unknown]>([
      [
        '객체',
        () => {
          const big: Record<string, unknown> = { self: null };
          for (let i = 0; i < 5_000; i++) big[`k${i}`] = i;
          big.self = big;
          return big;
        },
      ],
      [
        '배열',
        () => {
          const big: unknown[] = Array.from({ length: 5_000 }, (_, i) => i);
          big[0] = big;
          return big;
        },
      ],
      [
        '부모를 가리키는 항목의 배열',
        () => {
          const big: unknown[] = [];
          for (let i = 0; i < 5_000; i++) big.push({ id: i, parent: big });
          return big;
        },
      ],
    ])('자기 자신을 참조하는 큰 %s 도 한 번만 싣는다', (_name, big) => {
      const written = capture(() => logger.log('done', { value: big() }));
      expect(written.length).toBeLessThan(20_000);
      expect(parseLines(written)[0]).toMatchObject({ message: 'done' });
      expect(written).toContain('[Circular]');
    });

    it('깊게 중첩되거나 여러 번 가리키는 값도 항목 수의 합을 묶는다', () => {
      let deep: unknown = 1;
      for (let i = 0; i < 2_000; i++) {
        // 층마다 항목 수가 한도보다 적어서 앞쪽만 남기는 처리에는 걸리지 않는다.
        deep = [deep, ...Array.from({ length: PRINTED_ITEMS - 2 }, () => 0)];
      }
      let shared: unknown = 1;
      for (let i = 0; i < 6; i++) {
        shared = Array.from({ length: 200 }, () => shared);
      }
      for (const value of [deep, shared]) {
        const written = capture(() => logger.log('done', { value }));
        expect(written.length).toBeLessThan(LOG_MASK_BUDGET_CHARS);
        expect(parseLines(written)[0]).toMatchObject({ message: 'done' });
      }
    });

    it('직렬화에 실패한 뒤에도 한도를 처음부터 센다', () => {
      // 한 번 직렬화하면 한도의 절반을 넘게 쓴다. 이어서 세면 두 번째에 한도를 넘는다.
      const lists = Array.from({ length: 15 }, () =>
        Array.from({ length: PRINTED_ITEMS }, () => 0),
      );
      let calls = 0;
      const broken = {
        toJSON: () => {
          calls += 1;
          if (calls === 1) throw new Error('no json');
          return 'ok';
        },
      };
      const written = capture(() => logger.log({ lists, broken }));
      expect(calls).toBe(2);
      expect(parseLines(written)[0].message).toEqual({ lists, broken: 'ok' });
    });

    it('순환하지 않는 큰 값을 두 곳에서 가리키면 둘 다 싣는다', () => {
      const big = Array.from({ length: PRINTED_ITEMS + 1 }, (_, i) => i);
      const [line] = parseLines(
        capture(() => logger.log({ first: big, second: big })),
      );
      const kept = [
        ...big.slice(0, PRINTED_ITEMS - 1),
        '[Truncated] 2 more items',
      ];
      expect(line.message).toEqual({ first: kept, second: kept });
    });

    it('추가 인자가 아주 커도 로그 문장은 남긴다', () => {
      const big = Array.from({ length: PRINTED_ITEMS }, () =>
        'a'.repeat(10_000),
      );
      const written = capture(() => logger.log('job failed', { big }, 'Ctx'));
      const [line] = parseLines(written);
      expect(line).toMatchObject({ message: 'job failed', context: 'Ctx' });
      expect(written).toContain('[Truncated]');
    });

    it('읽는 양의 한도는 줄마다 새로 시작한다', () => {
      const text = 'a'.repeat(10_000);
      const written = capture(() => {
        for (let i = 0; i < 60; i++) logger.log({ text });
      });
      const texts = written
        .trim()
        .split('\n')
        .map((l) => (JSON.parse(l) as { message: { text: string } }).message);
      expect(texts).toHaveLength(60);
      expect(texts.every((m) => m.text === text)).toBe(true);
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

/** 두 형식이 함께 지켜야 하는 입력. 값은 모두 가짜이고 `fake-` 로 시작한다. */
const MASKED_INPUTS: ReadonlyArray<[string, () => unknown]> = [
  ['맨 앞의 password=', () => 'password=fake-1 rejected'],
  ['맨 앞의 Bearer', () => 'Bearer fake-2'],
  ['맨 앞의 Authorization', () => 'Authorization: Basic fake-3'],
  ['맨 앞의 이메일', () => 'fake-4@example.com failed'],
  ['배열 값', () => ({ password: ['fake-5'] })],
  ['중첩 객체 안의 배열', () => ({ headers: { cookie: ['fake-6'] } })],
  ['객체 값', () => ({ apiKey: { v: 'fake-7' } })],
  ['따옴표가 섞인 값', () => ({ clientSecret: 'fake-8\'b"c' })],
  ['Buffer 값', () => ({ botToken: Buffer.from('fake-9') })],
  ['배열 안의 객체', () => [{ token: { value: 'fake-10' } }]],
  ['Map 값', () => ({ m: new Map([['password', ['fake-11']]]) })],
  ['Set 안의 객체', () => new Set([{ cookie: ['fake-12'] }])],
  [
    'Error 의 속성',
    () => Object.assign(new Error('x'), { cookie: ['fake-13'] }),
  ],
  [
    'Error 의 cause',
    () => new Error('x', { cause: { password: ['fake-14'] } }),
  ],
  ['함수형 메시지', () => () => 'secret=fake-15'],
];

/** 원문에 남으면 안 되는 조각. Buffer 는 `inspect` 가 16진수로 찍는다. */
const LEAK = new RegExp(
  `fake-\\d|${Buffer.from('fake-9').toString('hex').match(/../g)!.join(' ')}`,
);

describe.each([
  ['색 켜짐', undefined],
  ['색 꺼짐', '1'],
])('AppLogger 마스킹 (%s)', (_name, noColor) => {
  const original = process.env.NO_COLOR;
  beforeAll(() => {
    if (noColor === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = noColor;
  });
  afterAll(() => {
    if (original === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = original;
  });

  describe.each(['json', 'text'] as const)('%s', (format) => {
    const write = (run: (logger: AppLogger) => void): string =>
      capture(() => run(new AppLogger({ format, service: 'svc' })));

    it.each(MASKED_INPUTS)('%s 을 가린다', (caseName, input) => {
      const written = write((logger) => logger.warn(input(), 'Ctx'));
      expect(written).not.toMatch(LEAK);
      // JSON 의 `error` 필드는 객체 · 배열 속성을 싣지 않는다.
      if (!(format === 'json' && caseName === 'Error 의 속성')) {
        expect(written).toContain('***');
      }
    });

    it('Error 는 가린 뒤에도 메시지와 stack 을 찍는다', () => {
      const written = write((logger) =>
        logger.log({ cause: new Error('failed password=fake-1') }, 'Ctx'),
      );
      expect(written).toContain('failed ***');
      expect(written).toContain('app-logger.spec');
      expect(written).not.toMatch(LEAK);
    });

    it('추가 인자의 중첩 값을 가린다', () => {
      const written = write((logger) =>
        logger.log('params', { headers: { cookie: ['fake-1'] } }, 'Ctx'),
      );
      expect(written).toContain('cookie');
      expect(written).not.toMatch(LEAK);
    });

    it('원본 객체를 바꾸지 않는다', () => {
      const input = { password: ['fake-1'], nested: { token: 'fake-2' } };
      write((logger) => logger.log(input, 'Ctx'));
      expect(input).toEqual({
        password: ['fake-1'],
        nested: { token: 'fake-2' },
      });
    });

    it('순환 참조가 있어도 가린다', () => {
      const input: Record<string, unknown> = { password: 'fake-1' };
      input.self = input;
      const written = write((logger) => logger.log(input, 'Ctx'));
      expect(written).toContain('Circular');
      expect(written).not.toMatch(LEAK);
    });
  });
});

describe('AppLogger text 의 색', () => {
  const original = process.env.NO_COLOR;
  beforeAll(() => {
    delete process.env.NO_COLOR;
  });
  afterAll(() => {
    if (original !== undefined) process.env.NO_COLOR = original;
  });

  it('문자열 메시지는 가린 뒤에 색을 입힌다', () => {
    const logger = new AppLogger({ format: 'text', service: 'svc' });
    const written = capture(() => logger.log('Bearer fake-1', 'Ctx'));
    expect(written).toContain('\x1B[32m***\x1B[39m');
  });
});
