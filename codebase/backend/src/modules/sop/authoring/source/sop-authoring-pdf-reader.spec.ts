import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import { HttpException, Logger } from '@nestjs/common';
import { buildPdf } from '../../../knowledge-base/parsers/__test-utils__/build-pdf';
import { SOP_AUTHORING_PDF_LIMITS } from '../sop-authoring.config';
import type { SopAuthoringPdfRequest } from './sop-authoring-pdf.protocol';
import { SopAuthoringPdfReader } from './sop-authoring-pdf-reader';

/** 워커가 할 일을 바꿔 끼운다. `null` 이면 실제 워커를 띄운다. */
class TestReader extends SopAuthoringPdfReader {
  script: string | null = null;
  /** 워커 대신 쓸 것. `script` 보다 먼저 본다. */
  fake: Worker | null = null;
  limitMs = 20_000;
  started = 0;

  protected override get timeLimitMs(): number {
    return this.limitMs;
  }

  protected override createWorker(request: SopAuthoringPdfRequest): Worker {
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

const MAX_CHARS = 30_000;

async function rejection(work: Promise<unknown>) {
  const err: unknown = await work.catch((err_: unknown) => err_);
  if (!(err instanceof HttpException)) throw new Error('거절하지 않았다');
  return { status: err.getStatus(), body: err.getResponse() };
}

describe('SopAuthoringPdfReader', () => {
  let reader: TestReader;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    reader = new TestReader();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(async () => {
    await reader.onModuleDestroy();
    warn.mockRestore();
  });

  describe('실제 워커', () => {
    it('쪽마다 글을 뽑고 글이 없는 쪽은 뺀다', async () => {
      const data = buildPdf([[{ text: '환불 규정' }], [], [{ text: '교환' }]]);

      await expect(reader.read(data, MAX_CHARS)).resolves.toEqual([
        { page: 1, text: '환불 규정' },
        { page: 3, text: '교환' },
      ]);
      // 받은 버퍼를 비우지 않는다.
      expect(data.length).toBeGreaterThan(0);
    }, 30_000);

    it('쪽수가 상한을 넘으면 422 다', async () => {
      const pages = Array.from(
        { length: SOP_AUTHORING_PDF_LIMITS.pages + 1 },
        () => [],
      );

      expect(
        await rejection(reader.read(buildPdf(pages), MAX_CHARS)),
      ).toMatchObject({
        status: 422,
        body: {
          code: 'SOP_AUTHORING_SOURCE_TOO_LONG',
          details: { unit: 'pages', limit: 50 },
        },
      });
    }, 30_000);

    it('글이 상한을 훌쩍 넘으면 옮겨 오지 않고 422 다', async () => {
      const data = buildPdf([[{ text: '환불 규정' }], [{ text: '교환 규정' }]]);

      expect(await rejection(reader.read(data, 1))).toEqual({
        status: 422,
        body: {
          code: 'SOP_AUTHORING_SOURCE_TOO_LONG',
          message: 'The document is too long. The limit is 1 characters.',
          details: { unit: 'chars', limit: 1 },
        },
      });
    }, 30_000);

    it.each([
      ['password', buildPdf([[{ text: 'a' }]], { passwordRequired: true })],
      ['corrupt', Buffer.from('%PDF-1.4 환불은 7일')],
    ])(
      '읽지 못하면 이유(%s)만 알린다',
      async (reason, data) => {
        expect(await rejection(reader.read(data, MAX_CHARS))).toEqual({
          status: 422,
          body: {
            code: 'SOP_AUTHORING_FILE_UNREADABLE',
            message: 'The file could not be read',
            details: { reason },
          },
        });
      },
      30_000,
    );
  });

  it('시한 안에 끝나지 않으면 워커를 끝내고 다음 파일을 읽는다', async () => {
    reader.script = FOREVER;
    reader.limitMs = 200;
    expect(
      await rejection(reader.read(Buffer.from([1]), MAX_CHARS)),
    ).toMatchObject({
      status: 422,
      body: { details: { reason: 'timeout' } },
    });

    reader.script = REPLY;
    reader.limitMs = 20_000;
    await expect(reader.read(Buffer.from([2]), MAX_CHARS)).resolves.toEqual([
      { page: 1, text: '2' },
    ]);
  });

  it.each([
    ['에러로 죽은', `throw new TypeError('환불은 7일 안에')`],
    ['답 없이 끝난', 'process.exit(3)'],
  ])(
    '%s 워커는 읽지 못한 파일로 보고 로그에 내용을 남기지 않는다',
    async (_, script) => {
      reader.script = script;

      expect(
        await rejection(reader.read(Buffer.from([1]), MAX_CHARS)),
      ).toMatchObject({
        status: 422,
        body: { details: { reason: 'corrupt' } },
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('환불');
    },
  );

  /** 워커가 끝날 때 Node 는 밀린 답 · 에러와 `exit` 을 한 번에 알린다. */
  const endingWith = (event: string, value: unknown) => {
    const worker = Object.assign(new EventEmitter(), {
      terminate: () => Promise.resolve(0),
    });
    setImmediate(() => {
      worker.emit(event, value);
      worker.emit('exit', 1);
    });
    return worker as unknown as Worker;
  };

  it('에러와 종료를 한 번에 받아도 로그를 한 번만 남긴다', async () => {
    reader.fake = endingWith('error', new TypeError('환불은 7일 안에'));

    expect(
      await rejection(reader.read(Buffer.from([1]), MAX_CHARS)),
    ).toMatchObject({ body: { details: { reason: 'corrupt' } } });

    expect(warn.mock.calls).toEqual([
      ['authoring PDF worker stopped: TypeError'],
    ]);
  });

  it('답을 받은 뒤의 종료는 로그에 남기지 않는다', async () => {
    const pages = [{ page: 1, text: '환불 규정' }];
    reader.fake = endingWith('message', { ok: true, pages });

    await expect(reader.read(Buffer.from([1]), MAX_CHARS)).resolves.toEqual(
      pages,
    );

    expect(warn).not.toHaveBeenCalled();
  });

  it('한 번에 하나만 읽고 온 순서대로 처리하며 네 건까지만 기다리게 한다', async () => {
    reader.script = REPLY;
    const order: number[] = [];
    const reads = [1, 2, 3, 4, 5].map((n) =>
      reader.read(Buffer.from([n]), MAX_CHARS).then(() => order.push(n)),
    );

    expect(
      await rejection(reader.read(Buffer.from([6]), MAX_CHARS)),
    ).toMatchObject({
      status: 503,
      body: { code: 'SERVICE_UNAVAILABLE' },
    });
    expect(reader.started).toBe(1);
    await Promise.all(reads);

    expect(order).toEqual([1, 2, 3, 4, 5]);
  });

  it.each([
    ['워커가 뜬 뒤', true],
    ['워커가 뜨기 전', false],
  ])('%s 모듈을 닫으면 모두 503 으로 끝낸다', async (_, started) => {
    reader.script = FOREVER;
    const running = reader.read(Buffer.from([1]), MAX_CHARS);
    const waiting = reader.read(Buffer.from([2]), MAX_CHARS);
    const results = Promise.all([rejection(running), rejection(waiting)]);
    if (started) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reader.started).toBe(started ? 1 : 0);

    await reader.onModuleDestroy();

    const interrupted = {
      status: 503,
      body: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'The server stopped while reading the PDF file. Try again.',
      },
    };
    expect(await results).toEqual([interrupted, interrupted]);
    expect(await rejection(reader.read(Buffer.from([3]), MAX_CHARS))).toEqual(
      interrupted,
    );
    expect(reader.started).toBe(started ? 1 : 0);
  });
});
