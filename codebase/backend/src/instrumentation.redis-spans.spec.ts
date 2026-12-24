/**
 * `OTEL_ENABLED=true` 일 때 Redis 스팬에 작업 데이터 · 고객 식별값이 남지 않는지 확인한다
 * (CLE-OBS-LOGGING-METRICS 「Redis 스팬에 남기는 값」).
 *
 * `instrumentation.ts` 가 만든 계측을 그대로 가져와 실제 ioredis · BullMQ 에 붙이고, 스팬은
 * 메모리에 모은다. Redis 는 RESP 요청에 정해진 답만 주는 로컬 TCP 서버로 대신한다. 스팬에 남는
 * 값은 클라이언트가 보내는 명령에서 정해지므로 서버가 명령을 실제로 실행할 필요가 없다.
 *
 * jest 는 Node 의 `require` 를 거치지 않아서 계측의 require 훅이 걸리지 않는다. 그래서 계측이
 * 등록한 patch 함수를 직접 부른다.
 */
import { createServer, type AddressInfo, type Server } from 'node:net';
import { trace } from '@opentelemetry/api';
import type { NodeSDKConfiguration } from '@opentelemetry/sdk-node';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { serializeRedisCommand } from './instrumentation';

type Instrumentations = NodeSDKConfiguration['instrumentations'];
type Instrumentation = Exclude<Instrumentations[number], unknown[]>;
type SpanProcessor = NonNullable<
  NodeSDKConfiguration['spanProcessors']
>[number];
type FinishedSpan = Parameters<SpanProcessor['onEnd']>[0];

/** 스팬 어디에도 나오면 안 되는 표시. 명령의 키 · 인자 · 스크립트에 섞어 보낸다. */
const SECRET = 'SECRET-VALUE';
const IOREDIS = '@opentelemetry/instrumentation-ioredis';
const NODE_REDIS = '@opentelemetry/instrumentation-redis';

/** `*<n>\r\n$<len>\r\n<bytes>\r\n…` 요청 하나를 읽는다. 아직 덜 왔으면 null. */
function readCommand(
  buffer: Buffer,
): { args: string[]; consumed: number } | null {
  let offset = 0;
  const readHeader = (): number | null => {
    const end = buffer.indexOf('\r\n', offset);
    if (end < 0) return null;
    const value = Number(buffer.toString('latin1', offset + 1, end));
    offset = end + 2;
    return value;
  };
  const count = readHeader();
  if (count === null) return null;
  const args: string[] = [];
  for (let i = 0; i < count; i++) {
    const length = readHeader();
    if (length === null || buffer.length < offset + length + 2) return null;
    args.push(buffer.toString('utf8', offset, offset + length));
    offset += length + 2;
  }
  return { args, consumed: offset };
}

const bulk = (text: string) => `$${Buffer.byteLength(text)}\r\n${text}\r\n`;

/** BullMQ 가 연결할 때 읽는 값과, 이 테스트가 쓰는 명령의 답만 돌려준다. */
function reply(name: string): string {
  switch (name) {
    case 'info':
      return bulk('redis_version:7.2.4\r\nmaxmemory_policy:noeviction\r\n');
    case 'eval':
    case 'evalsha':
      return bulk('1');
    case 'lpush':
      return '-WRONGTYPE Operation against a key holding the wrong kind of value\r\n';
    default:
      return '+OK\r\n';
  }
}

function startFakeRedis(received: string[][]): Promise<Server> {
  const server = createServer((socket) => {
    let pending = Buffer.alloc(0);
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      for (
        let next = readCommand(pending);
        next !== null;
        next = readCommand(pending)
      ) {
        pending = pending.subarray(next.consumed);
        received.push(next.args);
        const name = next.args[0].toLowerCase();
        socket.write(reply(name));
        if (name === 'quit') socket.end();
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(server)),
  );
}

/**
 * `OTEL_ENABLED=true` 로 `instrumentation.ts` 를 읽어 NodeSDK 에 넘긴 계측을 돌려준다. NodeSDK 와
 * Prometheus 서버만 가짜이고 계측은 실제 패키지다.
 */
function loadConfiguredInstrumentations(): Instrumentation[] {
  const captured: Instrumentations[] = [];
  const originalEnv = process.env;
  process.env = {
    ...originalEnv,
    OTEL_ENABLED: 'true',
    // 나머지 계측은 만들지 않는다. undici 처럼 프로세스 전역 채널을 구독하는 계측이 있어서
    // 같은 jest worker 의 다른 테스트에 남을 수 있다.
    OTEL_NODE_ENABLED_INSTRUMENTATIONS: 'ioredis,redis',
  };
  const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  const once = jest.spyOn(process, 'once').mockReturnValue(process);
  jest.doMock('@opentelemetry/sdk-node', () => ({
    NodeSDK: class {
      constructor(config: Partial<NodeSDKConfiguration>) {
        captured.push(config.instrumentations ?? []);
      }
      start() {}
    },
  }));
  jest.doMock('@opentelemetry/exporter-prometheus', () => ({
    PrometheusExporter: class {},
  }));
  try {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('./instrumentation');
    });
  } finally {
    jest.dontMock('@opentelemetry/sdk-node');
    jest.dontMock('@opentelemetry/exporter-prometheus');
    process.env = originalEnv;
    once.mockRestore();
    log.mockRestore();
  }
  expect(captured).toHaveLength(1);
  return captured[0].flat() as Instrumentation[];
}

describe('Redis 스팬에 남는 값 (OTEL_ENABLED=true)', () => {
  const spans: FinishedSpan[] = [];
  const received: string[][] = [];
  let instrumentations: Instrumentation[];
  let sdk: { start(): void; shutdown(): Promise<void> };
  let unpatch: () => void;
  let server: Server;
  let redis: Redis;
  let queue: Queue;

  beforeAll(async () => {
    instrumentations = loadConfiguredInstrumentations();
    const collector: SpanProcessor = {
      onStart: () => undefined,
      onEnd: (span) => void spans.push(span),
      forceFlush: () => Promise.resolve(),
      shutdown: () => Promise.resolve(),
    };
    const { NodeSDK } = jest.requireActual<
      typeof import('@opentelemetry/sdk-node')
    >('@opentelemetry/sdk-node');
    sdk = new NodeSDK({
      autoDetectResources: false,
      spanProcessors: [collector],
      metricReaders: [],
      logRecordProcessors: [],
      instrumentations,
    });
    sdk.start();

    const ioredis = instrumentations.find(
      (item) => item.instrumentationName === IOREDIS,
    ) as unknown as {
      getModuleDefinitions(): {
        patch(moduleExports: unknown, version?: string): unknown;
        unpatch(moduleExports: unknown): void;
      }[];
    };
    const [definition] = ioredis.getModuleDefinitions();
    definition.patch(Redis);
    unpatch = () => definition.unpatch(Redis);

    server = await startFakeRedis(received);
    const { port } = server.address() as AddressInfo;
    const connection = { host: '127.0.0.1', port, maxRetriesPerRequest: null };
    redis = new Redis(connection);
    queue = new Queue('execution-run', { connection });
    await queue.waitUntilReady();
  });

  // beforeAll 이 중간에 실패하면 뒤쪽 값은 비어 있다. 정리 중에 난 에러가 그 원인을 가리지 않게 한다.
  afterAll(async () => {
    await queue?.close().catch(() => undefined);
    redis?.disconnect();
    if (server) await new Promise((resolve) => server.close(resolve));
    unpatch?.();
    await sdk?.shutdown();
  });

  beforeEach(() => {
    spans.length = 0;
    received.length = 0;
  });

  /** 부모 스팬 안에서 돌린다. ioredis 계측은 부모 스팬이 있을 때만 스팬을 만든다. */
  async function traced(run: () => Promise<unknown>): Promise<FinishedSpan[]> {
    await trace.getTracer('test').startActiveSpan('parent', async (parent) => {
      await run();
      parent.end();
    });
    return spans.filter((span) => span.name !== 'parent');
  }

  const queryTexts = (list: FinishedSpan[]) =>
    list.map((span) => span.attributes['db.query.text']);

  /** 속성 · 상태 · 이벤트를 모두 이어 붙인 글. 어느 자리에 남아도 잡는다. */
  const dump = (list: FinishedSpan[]) =>
    JSON.stringify(
      list.map(({ name, attributes, status, events }) => ({
        name,
        attributes,
        status,
        events,
      })),
    );

  /**
   * 비밀값을 실어 서버까지 간 명령 수. 0 이면 스팬에 비밀값이 없는 것이 당연하므로 테스트마다 확인한다.
   *
   * 이름은 스팬과 다를 수 있다. ioredis 는 연결마다 스크립트를 처음 보낼 때 `evalsha` 를 `eval` 로
   * 바꿔 보내는데 스팬은 바꾸기 전 이름으로 남는다.
   */
  const sentWithSecret = () =>
    received.filter((args) => args.some((arg) => arg.includes(SECRET))).length;

  it('BullMQ 가 작업을 넣는 EVALSHA 스팬에 작업 데이터와 작업 id 를 남기지 않는다', async () => {
    const list = await traced(() =>
      queue.add(
        'run',
        { input: SECRET, identity: { userId: SECRET } },
        { jobId: `job-${SECRET}` },
      ),
    );

    expect(sentWithSecret()).toBe(1);
    expect(queryTexts(list)).toEqual(['evalsha bull:execution-run']);
    expect(dump(list)).not.toContain(SECRET);
  });

  it('BullMQ 가 여러 작업을 한꺼번에 넣을 때도 명령마다 큐 이름만 남긴다', async () => {
    const list = await traced(() =>
      queue.addBulk([
        { name: 'run', data: { input: SECRET } },
        { name: 'run', data: { input: SECRET } },
      ]),
    );

    expect(sentWithSecret()).toBe(2);
    expect(
      queryTexts(list).filter((text) => String(text).startsWith('evalsha')),
    ).toEqual(['evalsha bull:execution-run', 'evalsha bull:execution-run']);
    expect(dump(list)).not.toContain(SECRET);
  });

  it('직접 부른 EVAL · EVALSHA 스팬에 스크립트 본문 · 키 · 인자를 남기지 않는다', async () => {
    const list = await traced(async () => {
      await redis.eval(`return '${SECRET}'`, 1, `lock:${SECRET}`, SECRET);
      await redis.evalsha('0'.repeat(40), 1, `lock:${SECRET}`, SECRET);
    });

    expect(sentWithSecret()).toBe(2);
    expect(queryTexts(list)).toEqual(['eval', 'evalsha']);
    expect(dump(list)).not.toContain(SECRET);
  });

  it('일반 명령 스팬에 키와 값을 남기지 않는다', async () => {
    const list = await traced(async () => {
      await redis.set(`cc:sigfail:trigger:${SECRET}`, SECRET);
      await redis.get(`cc:sigfail:trigger:${SECRET}`);
      await redis.hset(`h:${SECRET}`, SECRET, SECRET);
      await redis.publish(`channel:${SECRET}`, SECRET);
    });

    expect(sentWithSecret()).toBe(4);
    expect(queryTexts(list)).toEqual(['set', 'get', 'hset', 'publish']);
    expect(dump(list)).not.toContain(SECRET);
  });

  it('명령이 WRONGTYPE 에러로 끝난 스팬에도 인자를 남기지 않는다', async () => {
    const list = await traced(() =>
      redis.lpush(`list:${SECRET}`, SECRET).catch(() => undefined),
    );

    expect(sentWithSecret()).toBe(1);
    expect(list).toHaveLength(1);
    expect(list[0].status.message).toContain('WRONGTYPE');
    expect(dump(list)).not.toContain(SECRET);
  });

  it('node-redis 계측에도 같은 직렬화를 준다', () => {
    const serializerOf = (name: string) =>
      (
        instrumentations
          .find((item) => item.instrumentationName === name)
          ?.getConfig() as {
          dbStatementSerializer?: (name: string, args: unknown[]) => string;
        }
      ).dbStatementSerializer;

    expect(serializerOf(NODE_REDIS)).toBeDefined();
    expect(serializerOf(NODE_REDIS)).toBe(serializerOf(IOREDIS));
  });
});

describe('serializeRedisCommand', () => {
  it.each<[string, string, unknown[], string]>([
    [
      '첫 인자가 BullMQ 키',
      'hgetall',
      ['bull:execution-run:job-1'],
      'hgetall bull:execution-run',
    ],
    ['BullMQ 가 아닌 키', 'get', ['cc:sigfail:t1:203.0.113.7'], 'get'],
    ['인자가 없음', 'info', [], 'info'],
    [
      'EVALSHA 의 KEYS 에 BullMQ 키',
      'evalsha',
      ['sha', 2, 'bull:q-1:wait', 'bull:q-1:id', 'secret'],
      'evalsha bull:q-1',
    ],
    [
      '콜론이 여러 개인 작업 키',
      'evalsha',
      ['sha', 1, 'bull:q-1:job-7:lock'],
      'evalsha bull:q-1',
    ],
    [
      'BullMQ 키가 KEYS 의 첫째가 아님',
      'evalsha',
      ['sha', 2, 'lock:a', 'bull:q-1:id'],
      'evalsha bull:q-1',
    ],
    [
      'numkeys 가 문자열',
      'evalsha',
      ['sha', '1', 'bull:q-1:wait'],
      'evalsha bull:q-1',
    ],
    [
      '대문자 명령 이름',
      'EVALSHA',
      ['sha', 1, 'bull:q-1:wait', 'secret'],
      'EVALSHA bull:q-1',
    ],
    [
      'KEYS 가 아닌 인자에만 BullMQ 꼴 값',
      'evalsha',
      ['sha', 1, 'lock:a', 'bull:secret:x'],
      'evalsha',
    ],
    ['numkeys 가 0', 'eval', ['return 1', 0, 'bull:secret:x'], 'eval'],
    ['스크립트 본문이 BullMQ 꼴', 'eval', ['bull:secret:x', 0], 'eval'],
    [
      'numkeys 가 숫자가 아님',
      'eval',
      ['return 1', 'x', 'bull:secret:x'],
      'eval',
    ],
    ['둘째 인자에만 BullMQ 꼴 값', 'set', ['k', 'bull:secret:x'], 'set'],
    ['키 중간에 bull:', 'get', ['lock:bull:secret:x'], 'get'],
    [
      '키가 첫 인자가 아닌 XREAD',
      'xread',
      ['COUNT', 1, 'STREAMS', 'bull:q-1:events', '0'],
      'xread',
    ],
    ['키 앞부분만 있고 큐 이름 뒤가 없음', 'get', ['bull:secret'], 'get'],
    ['키가 문자열이 아님', 'get', [Buffer.from('bull:q-1:wait')], 'get'],
  ])('%s', (_name, command, args, expected) => {
    expect(serializeRedisCommand(command, args)).toBe(expected);
  });
});
