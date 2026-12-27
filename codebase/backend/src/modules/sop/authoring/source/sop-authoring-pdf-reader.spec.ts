import { HttpException } from '@nestjs/common';
import { buildPdf } from '../../../knowledge-base/parsers/__test-utils__/build-pdf';
import {
  PdfWorkerReader,
  type PdfReadFailure,
} from '../../../knowledge-base/parsers/pdf-worker-reader';
import { SOP_AUTHORING_PDF_LIMITS } from '../sop-authoring.config';
import { SopAuthoringPdfReader } from './sop-authoring-pdf-reader';

const MAX_CHARS = 30_000;

async function rejection(work: Promise<unknown>) {
  const err: unknown = await work.catch((err_: unknown) => err_);
  if (!(err instanceof HttpException)) throw new Error('거절하지 않았다');
  return { status: err.getStatus(), body: err.getResponse() };
}

describe('SopAuthoringPdfReader', () => {
  let reader: SopAuthoringPdfReader;

  beforeEach(() => {
    reader = new SopAuthoringPdfReader();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await reader.onModuleDestroy();
  });

  it('스펙의 한도로 읽는다', () => {
    expect(SOP_AUTHORING_PDF_LIMITS).toEqual({
      pages: 50,
      timeoutMs: 10_000,
      memoryMb: 512,
      waiting: 4,
    });
  });

  it('실제 워커로 읽은 쪽을 돌려준다', async () => {
    const data = buildPdf([[{ text: '환불 규정' }], [], [{ text: '교환' }]]);

    await expect(reader.read(data, MAX_CHARS)).resolves.toEqual([
      { page: 1, text: '환불 규정' },
      { page: 3, text: '교환' },
    ]);
  }, 30_000);

  it('50쪽을 넘으면 422 다', async () => {
    const data = buildPdf(Array.from({ length: 51 }, () => []));

    expect(await rejection(reader.read(data, MAX_CHARS))).toMatchObject({
      status: 422,
      body: {
        code: 'SOP_AUTHORING_SOURCE_TOO_LONG',
        details: { unit: 'pages', limit: 50 },
      },
    });
  }, 30_000);

  it('글이 상한을 훌쩍 넘으면 422 다', async () => {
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

  const failWith = (reason: PdfReadFailure) =>
    jest
      .spyOn(PdfWorkerReader.prototype, 'read')
      .mockResolvedValue({ ok: false, reason });

  it.each(['password', 'corrupt', 'timeout', 'memory'] as const)(
    '읽지 못하면 이유(%s)만 알린다',
    async (reason) => {
      failWith(reason);

      expect(await rejection(reader.read(Buffer.from([1]), MAX_CHARS))).toEqual(
        {
          status: 422,
          body: {
            code: 'SOP_AUTHORING_FILE_UNREADABLE',
            message: 'The file could not be read',
            details: { reason },
          },
        },
      );
    },
  );

  it('기다리는 PDF 가 많으면 503 이다', async () => {
    failWith('busy');

    expect(
      await rejection(reader.read(Buffer.from([1]), MAX_CHARS)),
    ).toMatchObject({ status: 503, body: { code: 'SERVICE_UNAVAILABLE' } });
  });

  it('모듈을 닫으면 읽던 요청과 새 요청을 503 으로 끝낸다', async () => {
    const running = rejection(reader.read(buildPdf([[]]), MAX_CHARS));

    await reader.onModuleDestroy();

    const interrupted = {
      status: 503,
      body: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'The server stopped while reading the PDF file. Try again.',
      },
    };
    expect(await running).toEqual(interrupted);
    expect(await rejection(reader.read(Buffer.from([1]), MAX_CHARS))).toEqual(
      interrupted,
    );
  });
});
