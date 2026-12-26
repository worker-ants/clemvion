import { HttpException } from '@nestjs/common';
import type { SopAuthoringPdfReader } from './sop-authoring-pdf-reader';
import {
  type SopAuthoringSourceInput,
  SopAuthoringSourceReader,
} from './sop-authoring-source-reader';

const pdfPages = jest.fn();
const reader = new SopAuthoringSourceReader({
  read: pdfPages,
} as unknown as SopAuthoringPdfReader);

/** 브라우저가 보낸 이름은 업로드 라이브러리를 거치면서 latin1 로 읽힌다. */
const upload = (
  name: string,
  content: string | Buffer,
): SopAuthoringSourceInput => ({
  file: {
    originalname: Buffer.from(name, 'utf8').toString('latin1'),
    buffer: Buffer.from(content as string),
  },
});

async function rejection(
  input: SopAuthoringSourceInput,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const err: unknown = await reader.read(input).catch((err_: unknown) => err_);
  if (!(err instanceof HttpException)) throw new Error('거절하지 않았다');
  return {
    status: err.getStatus(),
    body: err.getResponse() as Record<string, unknown>,
  };
}

/** 상한을 훌쩍 넘는 결합 문자. 서로 순서가 바뀌는 둘을 번갈아 놓았다. */
const MARKS = `가${'\u0301\u0316'.repeat(100_000)}`;

describe('SopAuthoringSourceReader', () => {
  afterEach(() => {
    delete process.env.SOP_AUTHORING_MAX_SOURCE_CHARS;
    pdfPages.mockReset();
  });

  it('붙여 넣은 글은 줄바꿈과 저장하지 못하는 글자만 고친다', async () => {
    await expect(
      reader.read({ text: '환불\r\n7일\u0000 안에\ud800\t신청' }),
    ).resolves.toEqual({
      kind: 'text',
      name: null,
      text: '환불\n7일 안에\t신청',
      pages: [],
      chars: 11,
    });
  });

  it.each([
    ['규정.md', 'md'],
    ['규정.TXT', 'txt'],
  ])('%s 를 UTF-8 로 읽고 이름을 되돌린다', async (name, kind) => {
    await expect(
      reader.read(upload(name, '\ufeff# 환불\r7일')),
    ).resolves.toEqual({
      kind,
      name,
      text: '# 환불\n7일',
      pages: [],
      chars: 7,
    });
  });

  it('자모가 나뉜 이름과 글을 합친다', async () => {
    const source = await reader.read(
      upload('환불.md'.normalize('NFD'), '환불'.normalize('NFD')),
    );

    expect(source).toMatchObject({ name: '환불.md', text: '환불', chars: 2 });
  });

  it('PDF 는 쪽을 빈 줄로 잇고 쪽이 시작하는 자리를 남긴다', async () => {
    pdfPages.mockResolvedValue([
      { page: 1, text: '첫 쪽' },
      { page: 2, text: '\u0000 ' },
      { page: 4, text: '넷째 쪽' },
    ]);

    await expect(reader.read(upload('규정.pdf', '%PDF'))).resolves.toEqual({
      kind: 'pdf',
      name: '규정.pdf',
      text: '첫 쪽\n\n넷째 쪽',
      pages: [
        { page: 1, start: 0 },
        { page: 4, start: 5 },
      ],
      chars: 9,
    });
  });

  it('긴 파일 이름은 확장자가 남게 자른다', async () => {
    const { name, kind } = await reader.read(
      upload(`${'가'.repeat(300)}.txt`, '글'),
    );

    expect([...(name ?? '')]).toHaveLength(255);
    expect(name?.endsWith('가.txt')).toBe(true);
    expect(kind).toBe('txt');
  });

  it.each<[string, SopAuthoringSourceInput]>([
    ['둘 다 없으면', {}],
    ['둘 다 있으면', { text: '글', ...upload('a.md', '글') }],
  ])('글과 파일이 %s 400 이다', async (_, input) => {
    expect(await rejection(input)).toMatchObject({
      status: 400,
      body: { code: 'VALIDATION_ERROR' },
    });
  });

  it.each(['규정.docx', '규정', 'pdf', '규정.pdf.exe'])(
    '받지 않는 형식(%s)이면 400 이다',
    async (name) => {
      expect(await rejection(upload(name, '글'))).toMatchObject({
        status: 400,
        body: { code: 'INVALID_FILE_TYPE' },
      });
    },
  );

  it.each<[string, SopAuthoringSourceInput]>([
    ['빈 글', { text: ' \n\t' }],
    ['빈 파일', upload('a.txt', '')],
    ['빈 PDF 파일', upload('a.pdf', '')],
    ['공백만 든 파일', upload('a.md', '\n \n')],
  ])('%s은 422 SOP_AUTHORING_SOURCE_EMPTY 다', async (_, input) => {
    expect(await rejection(input)).toMatchObject({
      status: 422,
      body: { code: 'SOP_AUTHORING_SOURCE_EMPTY' },
    });
    expect(pdfPages).not.toHaveBeenCalled();
  });

  it('스캔한 PDF 는 빈 문서다', async () => {
    pdfPages.mockResolvedValue([]);

    expect(await rejection(upload('스캔.pdf', '%PDF'))).toMatchObject({
      status: 422,
      body: { code: 'SOP_AUTHORING_SOURCE_EMPTY' },
    });
  });

  it('UTF-8 이 아니면 읽지 못한 파일이고 원문을 싣지 않는다', async () => {
    const { status, body } = await rejection(
      upload('a.txt', Buffer.from([0xc8, 0xaf, 0xba, 0xd2, 0x20, 0x41])),
    );

    expect(status).toBe(422);
    expect(body).toEqual({
      code: 'SOP_AUTHORING_FILE_UNREADABLE',
      message: 'The file could not be read',
      details: { reason: 'encoding' },
    });
  });

  it('글자 수 상한을 넘으면 422 이고 상한을 알린다', async () => {
    process.env.SOP_AUTHORING_MAX_SOURCE_CHARS = '3';

    // 두 코드 단위로 적는 글자도 하나로 센다.
    await expect(reader.read({ text: '😀😀😀' })).resolves.toMatchObject({
      chars: 3,
    });
    // 상한보다 한 글자 많다.
    expect(await rejection({ text: '환불 7' })).toMatchObject({
      status: 422,
      body: {
        code: 'SOP_AUTHORING_SOURCE_TOO_LONG',
        details: { unit: 'chars', limit: 3 },
      },
    });
  });

  it.each<[string, () => SopAuthoringSourceInput]>([
    ['붙여 넣은 글', () => ({ text: MARKS })],
    ['글 파일', () => upload('a.txt', MARKS)],
  ])(
    '%s에 결합 문자가 길게 이어져도 바로 거절한다',
    async (_, input) => {
      const startedAt = performance.now();

      expect(await rejection(input())).toMatchObject({
        status: 422,
        body: { code: 'SOP_AUTHORING_SOURCE_TOO_LONG' },
      });
      // 순서를 맞추는 시간은 이어진 길이의 제곱으로 는다. 그대로 맞추면 10초를 넘는다.
      expect(performance.now() - startedAt).toBeLessThan(2_000);
    },
    60_000,
  );

  it('상한 안의 글도 이어진 결합 문자는 30개까지만 남긴다', async () => {
    const { chars } = await reader.read({
      text: `환불${'\u0301\u0316'.repeat(10_000)} 규정`,
    });

    expect(chars).toBe(2 + 30 + 3);
  });

  it('자모가 나뉜 글은 합친 뒤의 글자 수로 센다', async () => {
    process.env.SOP_AUTHORING_MAX_SOURCE_CHARS = '3';

    await expect(
      reader.read({ text: '각각각'.normalize('NFD') }),
    ).resolves.toMatchObject({ text: '각각각', chars: 3 });
  });

  it('PDF 를 읽을 때 글자 수 상한을 넘긴다', async () => {
    process.env.SOP_AUTHORING_MAX_SOURCE_CHARS = '3';
    pdfPages.mockResolvedValue([{ page: 1, text: '글' }]);

    await reader.read(upload('a.pdf', '%PDF'));

    expect(pdfPages).toHaveBeenCalledWith(Buffer.from('%PDF'), 3);
  });
});
