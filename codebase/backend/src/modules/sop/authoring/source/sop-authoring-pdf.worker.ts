import { parentPort, workerData } from 'node:worker_threads';
import { PDFParse } from 'pdf-parse';
import { parsePdfSegments } from '../../../knowledge-base/parsers/pdf.parser';
import type {
  SopAuthoringPdfReply,
  SopAuthoringPdfRequest,
} from './sop-authoring-pdf.protocol';

/**
 * PDF 하나를 글로 바꾸고 끝나는 워커. `SopAuthoringPdfReader` 가 띄운다.
 *
 * 쪽수가 상한을 넘으면 글을 뽑지 않는다. 작은 파일에서도 아주 긴 글이 나올 수 있어 글이 상한을 훌쩍 넘으면 돌려주지
 * 않는다. 라이브러리가 받은 버퍼를 넘겨받아 비우므로 부를 때마다 복사본을 준다.
 */
async function read({
  data,
  maxPages,
  maxTextLength,
}: SopAuthoringPdfRequest): Promise<SopAuthoringPdfReply> {
  try {
    if ((await countPages(Buffer.from(data))) > maxPages) {
      return { ok: false, reason: 'too_many_pages' };
    }
    const segments = await parsePdfSegments(Buffer.from(data));
    const length = segments.reduce((sum, { text }) => sum + text.length, 0);
    if (length > maxTextLength) return { ok: false, reason: 'too_long' };
    return {
      ok: true,
      pages: segments.map(({ text, metadata }) => ({
        page: Number(metadata.page),
        text,
      })),
    };
  } catch (err) {
    const password = err instanceof Error && err.name === 'PasswordException';
    return { ok: false, reason: password ? 'password' : 'corrupt' };
  }
}

async function countPages(data: Buffer): Promise<number> {
  const parser = new PDFParse({ data });
  try {
    return (await parser.getInfo()).total;
  } finally {
    await parser.destroy();
  }
}

void read(workerData as SopAuthoringPdfRequest).then((reply) =>
  parentPort?.postMessage(reply),
);
