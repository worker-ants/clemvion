import type { PageTextResult } from 'pdf-parse';

import type { ParsedSegment } from './parser.factory';

/**
 * `pdf-parse` 를 PDF 를 처음 읽을 때 불러온다.
 *
 * 이 패키지는 pdfjs-dist 를 거쳐 네이티브 모듈 `@napi-rs/canvas` 를 불러온다. 파서 파일을 import 하는 프로세스가 모두
 * 그 모듈을 떠안지 않게 하려고 늦춘다. 한 번 불러온 뒤에는 모듈 캐시가 돌려준다.
 *
 * 타입은 설치된 패키지의 것을 그대로 쓴다. 손으로 적은 함수 타입으로 바꿔 부르면 패키지의 모양이 달라져도 컴파일이
 * 통과한다.
 */
function loadPdfParse(): typeof import('pdf-parse') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('pdf-parse') as typeof import('pdf-parse');
}

/**
 * 쪽마다 글을 뽑는다. 세로 위치가 바뀌는 자리의 줄바꿈은 라이브러리가 넣는다. 손상됐거나 암호가 걸린 파일이면 던진다.
 *
 * - 합친 글(`text`)은 쓰지 않는다. 쪽마다 `-- 1 of 2 --` 같은 쪽 표시가 붙어 있다.
 * - 라이브러리는 같은 줄에서 떨어진 글 사이에 탭을 넣는데 줄 간격이 좁으면 줄 첫머리에도 넣는다. 띄어쓰기는 pdfjs 가 이미
 *   넣으므로 끈다.
 */
async function readPages(buffer: Buffer): Promise<PageTextResult[]> {
  const { PDFParse } = loadPdfParse();
  const parser = new PDFParse({ data: buffer });
  try {
    const { pages } = await parser.getText({ cellSeparator: '' });
    return pages.filter((page) => page.text.trim().length > 0);
  } finally {
    await parser.destroy();
  }
}

/** PDF 의 글을 쪽 사이에 빈 줄을 두고 잇는다. 글이 없는 쪽은 뺀다. */
export async function parsePdf(buffer: Buffer): Promise<string> {
  const pages = await readPages(buffer);
  return pages.map((page) => page.text).join('\n\n');
}

/**
 * PDF 를 쪽마다 한 구간으로 나누고 1부터 센 쪽 번호(`page`)를 붙인다(NERV CLE-KB-EMBED 「지원 형식」). 글이 없는 쪽은
 * 빼지만 남은 쪽의 번호는 바꾸지 않는다. 스캔본처럼 글이 하나도 없으면 빈 배열이다.
 */
export async function parsePdfSegments(
  buffer: Buffer,
): Promise<ParsedSegment[]> {
  const pages = await readPages(buffer);
  return pages.map(({ text, num }) => ({ text, metadata: { page: num } }));
}
