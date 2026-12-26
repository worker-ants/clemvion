import { PDFParse } from 'pdf-parse';

import { buildPdf } from './__test-utils__/build-pdf';
import { parsePdf, parsePdfSegments } from './pdf.parser';

/**
 * `pdf-parse` 를 mock 하지 않는다. 예전 스펙은 1.x 의 함수 모양을 흉내 낸 mock 을 써서, 설치된 2.x 를 부르지 못하는
 * 코드가 통과했다(NERV Task CLE-T-72SAV6).
 */
describe('parsePdfSegments', () => {
  it('쪽마다 1부터 센 쪽 번호와 본문을 돌려준다', async () => {
    const pdf = buildPdf([[{ text: 'page one' }], [{ text: 'page two' }]]);

    await expect(parsePdfSegments(pdf)).resolves.toEqual([
      { text: 'page one', metadata: { page: 1 } },
      { text: 'page two', metadata: { page: 2 } },
    ]);
  });

  it('글꼴과 유니코드 대응표를 넣지 않은 한글 글도 뽑는다', async () => {
    const pdf = buildPdf([[{ text: '환불 규정' }]]);

    await expect(parsePdfSegments(pdf)).resolves.toEqual([
      { text: '환불 규정', metadata: { page: 1 } },
    ]);
  });

  it('세로 위치가 바뀌면 줄을 바꾼다', async () => {
    const pdf = buildPdf([
      [
        { text: 'line1', y: 700 },
        { text: 'line2', y: 680 },
      ],
    ]);

    const [segment] = await parsePdfSegments(pdf);

    expect(segment.text).toBe('line1\nline2');
  });

  it.each([
    [
      '왼쪽부터 그린 칸',
      [
        { text: 'left', x: 72 },
        { text: 'right', x: 300 },
      ],
      'left right',
    ],
    [
      '오른쪽부터 그린 칸',
      [
        { text: 'right', x: 300 },
        { text: 'left', x: 72 },
      ],
      'right left',
    ],
    [
      '줄 간격이 좁은 두 줄',
      [
        { text: 'a line', y: 700, size: 4 },
        { text: 'b line', y: 696, size: 4 },
      ],
      'a line\nb line',
    ],
  ])('%s은 붙거나 빈칸으로 시작하지 않는다', async (_name, items, expected) => {
    const [segment] = await parsePdfSegments(buildPdf([items]));

    expect(segment.text).toBe(expected);
  });

  it('빈 쪽은 빼고 남은 쪽의 번호는 그대로 둔다', async () => {
    const pdf = buildPdf([[{ text: 'first' }], [], [{ text: 'third' }]]);

    await expect(parsePdfSegments(pdf)).resolves.toEqual([
      { text: 'first', metadata: { page: 1 } },
      { text: 'third', metadata: { page: 3 } },
    ]);
  });

  it('글이 없는 문서는 구간이 없다', async () => {
    await expect(parsePdfSegments(buildPdf([[], []]))).resolves.toEqual([]);
  });

  it('읽은 뒤에도 넘겨받은 버퍼를 바꾸지 않는다', async () => {
    const pdf = buildPdf([[{ text: 'page one' }]]);
    const before = Buffer.from(pdf);

    await parsePdfSegments(pdf);

    expect(pdf.equals(before)).toBe(true);
  });
});

describe('parsePdfSegments 가 읽지 못하는 파일', () => {
  const page = [[{ text: 'page one' }]];

  it.each([
    ['PDF 가 아닌 파일', Buffer.from('not a pdf'), 'Invalid PDF structure.'],
    [
      '앞부분만 남은 파일',
      buildPdf(page).subarray(0, 200),
      'Invalid PDF structure.',
    ],
    [
      '빈 파일',
      Buffer.alloc(0),
      'The PDF file is empty, i.e. its size is zero bytes.',
    ],
    [
      '암호가 걸린 파일',
      buildPdf(page, { passwordRequired: true }),
      'No password given',
    ],
  ])('%s은 예외로 끝난다', async (_name, file, message) => {
    await expect(parsePdfSegments(file)).rejects.toThrow(message);
  });
});

describe('파서 정리', () => {
  let destroy: jest.SpiedFunction<PDFParse['destroy']>;

  beforeEach(() => {
    destroy = jest.spyOn(PDFParse.prototype, 'destroy');
  });

  afterEach(() => {
    destroy.mockRestore();
  });

  it('다 읽으면 파서를 정리한다', async () => {
    await parsePdfSegments(buildPdf([[{ text: 'page one' }]]));

    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('읽다가 실패해도 파서를 정리한다', async () => {
    await expect(parsePdfSegments(Buffer.from('not a pdf'))).rejects.toThrow();

    expect(destroy).toHaveBeenCalledTimes(1);
  });
});

describe('parsePdf', () => {
  it('쪽 표시 없이 쪽의 글을 빈 줄로 잇는다', async () => {
    const pdf = buildPdf([
      [{ text: 'page one' }],
      [],
      [{ text: 'page three' }],
    ]);

    await expect(parsePdf(pdf)).resolves.toBe('page one\n\npage three');
  });
});

describe('pdf.parser 를 불러올 때', () => {
  afterEach(() => {
    jest.dontMock('pdf-parse');
  });

  it('PDF 를 처음 읽을 때 pdf-parse 를 불러온다', async () => {
    const loadPdfParse = jest.fn(() => ({ PDFParse }));
    jest.doMock('pdf-parse', loadPdfParse);
    let parser!: typeof import('./pdf.parser');

    jest.isolateModules(() => {
      parser = jest.requireActual('./pdf.parser');
    });
    expect(loadPdfParse).not.toHaveBeenCalled();

    await parser.parsePdfSegments(buildPdf([[{ text: 'page one' }]]));
    expect(loadPdfParse).toHaveBeenCalledTimes(1);
  });
});
