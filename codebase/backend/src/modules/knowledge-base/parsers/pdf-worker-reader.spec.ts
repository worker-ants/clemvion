import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import { buildPdf } from './__test-utils__/build-pdf';
import type { PdfWorkerRequest } from './pdf-worker.protocol';
import { PdfWorkerReader, type PdfWorkerLimits } from './pdf-worker-reader';

const LIMITS: PdfWorkerLimits = {
  pages: 3,
  timeoutMs: 20_000,
  memoryMb: 512,
  waiting: 4,
};

/** 워커가 할 일을 바꿔 끼운다. `null` 이면 실제 워커를 띄운다. */
class TestReader extends PdfWorkerReader {
  script: string | null = null;
  /** 워커 대신 쓸 것. `script` 보다 먼저 본다. */
  fake: Worker | null = null;
  started = 0;

  protected override createWorker(request: PdfWorkerRequest): Worker {
    this.started += 1;
    if (this.fake) return this.fake;
    return this.script === null
      ? super.createWorker(request)
      : new Worker(this.script, { eval: true, workerData: request });
  }
}

const REPLY = `
const { parentPort, workerData } = require('node:worker_threads');
setTimeout(() => parentPort.postMessage({ ok: true, pages: [
  { page: 1, text: String(workerData.data[0]) },
] }), 30);`;

const FOREVER = 'for (;;) {}';

const bytes = (n: number) => Buffer.from([n]);

describe('PdfWorkerReader', () => {
  const warn = jest.fn();
  let reader: TestReader;

  const use = (limits: Partial<PdfWorkerLimits> = {}) => {
    reader = new TestReader({ ...LIMITS, ...limits }, { warn });
    return reader;
  };

  beforeEach(() => {
    warn.mockClear();
    use();
  });

  afterEach(() => reader.close());

  describe('실제 워커', () => {
    it('쪽마다 글을 뽑고 글이 없는 쪽은 뺀다', async () => {
      const data = buildPdf([[{ text: '환불 규정' }], [], [{ text: '교환' }]]);

      await expect(reader.read(data)).resolves.toEqual({
        ok: true,
        pages: [
          { page: 1, text: '환불 규정' },
          { page: 3, text: '교환' },
        ],
      });
      // 받은 버퍼를 비우지 않는다.
      expect(data.length).toBeGreaterThan(0);
    }, 30_000);

    it('쪽수가 상한을 넘으면 글을 뽑지 않는다', async () => {
      await expect(reader.read(buildPdf([[], [], [], []]))).resolves.toEqual({
        ok: false,
        reason: 'too_many_pages',
      });
    }, 30_000);

    it('글의 길이는 상한을 받았을 때만 본다', async () => {
      const data = buildPdf([[{ text: '환불' }], [{ text: '교환' }]]);

      await expect(reader.read(data, 3)).resolves.toEqual({
        ok: false,
        reason: 'too_long',
      });
      await expect(reader.read(data, 4)).resolves.toMatchObject({ ok: true });
      await expect(reader.read(data)).resolves.toMatchObject({ ok: true });
    }, 60_000);

    it.each([
      ['password', buildPdf([[{ text: 'a' }]], { passwordRequired: true })],
      ['corrupt', Buffer.from('%PDF-1.4 환불은 7일')],
    ])(
      '읽지 못한 까닭(%s)을 나눈다',
      async (reason, data) => {
        await expect(reader.read(data)).resolves.toEqual({ ok: false, reason });
        expect(warn).not.toHaveBeenCalled();
      },
      30_000,
    );
  });

  it('시한 안에 끝나지 않으면 워커를 끝내고 다음 파일을 읽는다', async () => {
    // 다음 파일의 워커도 같은 시한 안에 떠서 답해야 한다. 바쁜 서버에서 모자라지 않게 넉넉히 둔다.
    use({ timeoutMs: 3_000 }).script = FOREVER;
    await expect(reader.read(bytes(1))).resolves.toEqual({
      ok: false,
      reason: 'timeout',
    });

    reader.script = REPLY;
    await expect(reader.read(bytes(2))).resolves.toEqual({
      ok: true,
      pages: [{ page: 1, text: '2' }],
    });
  }, 30_000);

  it.each([
    [
      '힙 밖의 버퍼',
      `const kept = [];
       for (;;) if (kept.length < 40) kept.push(Buffer.alloc(8 << 20, 1));`,
    ],
    [
      'V8 힙',
      `const kept = [];
       for (;;) if (kept.length < 40) kept.push(new Array(1 << 20).fill(1.5));`,
    ],
  ])(
    '쉬지 않고 도는 워커라도 %s 가 메모리 한도를 넘으면 끝낸다',
    async (_, script) => {
      use({ memoryMb: 128 }).script = script;

      await expect(reader.read(bytes(1))).resolves.toEqual({
        ok: false,
        reason: 'memory',
      });
      expect(warn).not.toHaveBeenCalled();
    },
    30_000,
  );

  it('워커가 아직 뜨지 않아 메모리를 재지 못하면 다시 잰다', async () => {
    const heap = jest
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('not running'), {
          code: 'ERR_WORKER_NOT_RUNNING',
        }),
      )
      .mockResolvedValue({ used_heap_size: 0, external_memory: 600 << 20 });
    reader.fake = Object.assign(new EventEmitter(), {
      getHeapStatistics: heap,
      terminate: () => Promise.resolve(0),
    }) as unknown as Worker;

    await expect(reader.read(bytes(1))).resolves.toEqual({
      ok: false,
      reason: 'memory',
    });
    expect(heap).toHaveBeenCalledTimes(2);
  });

  it('메모리를 재는 동안 결과가 나오면 다시 재지 않는다', async () => {
    const reply = { ok: true, pages: [{ page: 1, text: '환불 규정' }] };
    const worker = new EventEmitter();
    const heap = jest.fn(
      () =>
        new Promise((_, reject) => {
          setImmediate(() => {
            worker.emit('message', reply);
            // 워커가 끝나면 재던 것이 거절된다.
            setImmediate(() => reject(new Error('not running')));
          });
        }),
    );
    reader.fake = Object.assign(worker, {
      getHeapStatistics: heap,
      terminate: () => Promise.resolve(0),
    }) as unknown as Worker;

    await expect(reader.read(bytes(1))).resolves.toEqual(reply);
    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(heap).toHaveBeenCalledTimes(1);
  });

  it('V8 이 힙 한도로 워커를 끝내도 메모리로 본다', async () => {
    reader.fake = endingWith(
      'error',
      Object.assign(new Error('환불'), { code: 'ERR_WORKER_OUT_OF_MEMORY' }),
    );

    await expect(reader.read(bytes(1))).resolves.toEqual({
      ok: false,
      reason: 'memory',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['에러로 죽은', `throw new TypeError('환불은 7일 안에')`],
    ['답 없이 끝난', 'process.exit(3)'],
  ])(
    '%s 워커는 읽지 못한 파일로 보고 로그에 내용을 남기지 않는다',
    async (_, script) => {
      reader.script = script;

      await expect(reader.read(bytes(1))).resolves.toEqual({
        ok: false,
        reason: 'corrupt',
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('환불');
    },
  );

  it('에러와 종료를 한 번에 받아도 로그를 한 번만 남긴다', async () => {
    reader.fake = endingWith('error', new TypeError('환불은 7일 안에'));

    await expect(reader.read(bytes(1))).resolves.toEqual({
      ok: false,
      reason: 'corrupt',
    });
    expect(warn.mock.calls).toEqual([['PDF worker stopped: TypeError']]);
  });

  it('답을 받은 뒤의 종료는 로그에 남기지 않는다', async () => {
    const reply = { ok: true, pages: [{ page: 1, text: '환불 규정' }] };
    reader.fake = endingWith('message', reply);

    await expect(reader.read(bytes(1))).resolves.toEqual(reply);
    expect(warn).not.toHaveBeenCalled();
  });

  it('한 번에 하나만 읽고 온 순서대로 처리하며 정한 수까지만 기다리게 한다', async () => {
    reader.script = REPLY;
    const order: number[] = [];
    const reads = [1, 2, 3, 4, 5].map((n) =>
      reader.read(bytes(n)).then(() => order.push(n)),
    );

    await expect(reader.read(bytes(6))).resolves.toEqual({
      ok: false,
      reason: 'busy',
    });
    expect(reader.started).toBe(1);
    await Promise.all(reads);

    expect(order).toEqual([1, 2, 3, 4, 5]);
  });

  it('기다리는 수에 상한이 없으면 모두 읽는다', async () => {
    use({ waiting: null }).script = REPLY;

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, n) => reader.read(bytes(n))),
    );

    expect(results.every(({ ok }) => ok)).toBe(true);
    expect(reader.started).toBe(8);
  });

  it.each([
    ['워커가 뜬 뒤', true],
    ['워커가 뜨기 전', false],
  ])('%s 닫으면 읽던 것과 기다리던 것을 모두 끝낸다', async (_, started) => {
    reader.script = FOREVER;
    const results = Promise.all([reader.read(bytes(1)), reader.read(bytes(2))]);
    if (started) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reader.started).toBe(started ? 1 : 0);

    await reader.close();

    const closed = { ok: false, reason: 'closed' };
    expect(await results).toEqual([closed, closed]);
    expect(warn).not.toHaveBeenCalled();
    await expect(reader.read(bytes(3))).resolves.toEqual(closed);
    expect(reader.started).toBe(started ? 1 : 0);
  });
});

/** 워커가 끝날 때 Node 는 밀린 답 · 에러와 `exit` 을 한 번에 알린다. */
function endingWith(event: string, value: unknown): Worker {
  const worker = Object.assign(new EventEmitter(), {
    terminate: () => Promise.resolve(0),
  });
  setImmediate(() => {
    worker.emit(event, value);
    worker.emit('exit', 1);
  });
  return worker as unknown as Worker;
}
