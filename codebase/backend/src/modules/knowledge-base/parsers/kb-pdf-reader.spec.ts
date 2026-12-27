import { DOCUMENT_ERROR_MESSAGES, DocumentError } from '../document-error';
import { buildPdf } from './__test-utils__/build-pdf';
import { KB_PDF_LIMITS, KbPdfReader } from './kb-pdf-reader';
import { type PdfReadResult, PdfWorkerReader } from './pdf-worker-reader';

/** 진짜 워커로 읽는 경우의 여유. 처음 뜨는 워커는 TypeScript 를 읽느라 느리다. */
const WORKER_TEST_MS = 30_000;

describe('KbPdfReader', () => {
  let reader: KbPdfReader;

  beforeEach(() => {
    reader = new KbPdfReader();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await reader.onApplicationShutdown();
  });

  function stubResult(result: PdfReadResult) {
    return jest
      .spyOn(PdfWorkerReader.prototype, 'read')
      .mockResolvedValue(result);
  }

  it('스펙의 한도로 읽는다', () => {
    expect(KB_PDF_LIMITS).toEqual({
      pages: 2_000,
      timeoutMs: 60_000,
      memoryMb: 512,
      waiting: null,
    });
  });

  it('쪽수 한도의 문구에 실제 한도가 적혀 있다', () => {
    expect(DOCUMENT_ERROR_MESSAGES.too_many_pages).toContain(
      `more than ${KB_PDF_LIMITS.pages.toLocaleString('en-US')} pages`,
    );
  });

  it(
    '글이 있는 쪽을 쪽 번호와 함께 돌려준다',
    async () => {
      const data = buildPdf([[{ text: 'one' }], [], [{ text: 'three' }]]);

      await expect(reader.read(data)).resolves.toEqual([
        { text: 'one', metadata: { page: 1 } },
        { text: 'three', metadata: { page: 3 } },
      ]);
    },
    WORKER_TEST_MS,
  );

  it(
    '손상된 파일은 읽지 못한 에러로 던진다',
    async () => {
      const failure = reader.read(Buffer.from('not a pdf'));

      await expect(failure).rejects.toBeInstanceOf(DocumentError);
      await expect(failure).rejects.toMatchObject({ kind: 'corrupt' });
    },
    WORKER_TEST_MS,
  );

  it.each([
    'password',
    'corrupt',
    'too_many_pages',
    'timeout',
    'memory',
  ] as const)('읽지 못한 까닭 %s 를 그대로 옮긴다', async (reason) => {
    stubResult({ ok: false, reason });

    await expect(reader.read(Buffer.alloc(0))).rejects.toMatchObject({
      name: 'DocumentError',
      kind: reason,
    });
  });

  it('서버가 내려가며 멈춘 것은 파일 탓으로 알리지 않는다', async () => {
    stubResult({ ok: false, reason: 'closed' });

    const failure = reader.read(Buffer.alloc(0));

    await expect(failure).rejects.toBeInstanceOf(Error);
    await expect(failure).rejects.not.toBeInstanceOf(DocumentError);
  });

  it('글의 길이는 제한하지 않는다', async () => {
    const read = stubResult({ ok: true, pages: [] });

    await reader.read(Buffer.from('x'));

    expect(read).toHaveBeenCalledWith(Buffer.from('x'));
  });

  it('서버가 내려가면 읽던 것을 멈추고 파일 탓으로 알리지 않는다', async () => {
    const running = reader.read(buildPdf([[]])).catch((err: unknown) => err);

    await reader.onApplicationShutdown();

    for (const err of [
      await running,
      await reader.read(buildPdf([[]])).catch((err: unknown) => err),
    ]) {
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(DocumentError);
    }
  });

  it('큐 워커가 닫히는 단계(onModuleDestroy)에서는 닫지 않는다', () => {
    // 그 단계에서는 처리 중이던 문서가 끝나기를 기다린다. 여기서 닫으면 읽던 문서가 실패로 남는다.
    expect('onModuleDestroy' in reader).toBe(false);
  });
});
