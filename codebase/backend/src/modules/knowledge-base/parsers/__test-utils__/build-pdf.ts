/** 쪽에 놓을 글 한 조각. 좌표의 원점은 왼쪽 아래이고 단위는 포인트다. */
export interface PdfTextItem {
  text: string;
  x?: number;
  y?: number;
  size?: number;
}

const HEADER = '%PDF-1.4\n';
/**
 * 글꼴 개체. `F1` 은 ASCII 글에, `F2` 는 그 밖의 글에 쓴다. `F2` 는 한글 글꼴이라 다른 글자는 제대로 뽑히지 않을 수 있다.
 * 개체 번호는 3~6번이고 아래의 `5 0 R` · `6 0 R` 과 쪽의 `/F1 3 0 R /F2 4 0 R` 이 그 번호를 적는다.
 *
 * `F2` 는 글꼴 파일과 유니코드 대응표(`ToUnicode`)를 문서에 넣지 않고 Adobe 가 미리 정한 한글 CMap 의 이름만 적는다.
 * 읽는 쪽에 CMap 파일이 있어야 글이 뽑힌다.
 */
const FONT_OBJECTS = [
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  '<< /Type /Font /Subtype /Type0 /BaseFont /HYGoThic-Medium /Encoding /UniKS-UCS2-H /DescendantFonts [5 0 R] >>',
  '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HYGoThic-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (Korea1) /Supplement 1 >> /FontDescriptor 6 0 R /DW 1000 >>',
  '<< /Type /FontDescriptor /FontName /HYGoThic-Medium /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 720 /StemV 80 >>',
];
/** 개체 번호는 1부터 센다. 1번은 문서, 2번은 쪽 목록이고 글꼴이 이어진다. */
const FIRST_PAGE_OBJECT = 3 + FONT_OBJECTS.length;

/** 쪽마다 쪽 개체와 내용 개체가 차례로 온다. */
const pageObject = (index: number): number => FIRST_PAGE_OBJECT + index * 2;
const contentObject = (index: number): number => pageObject(index) + 1;

const escapeLiteral = (text: string): string =>
  text.replace(/[\\()]/g, (char) => `\\${char}`);

const toUcs2Hex = (text: string): string =>
  Buffer.from(text, 'utf16le').swap16().toString('hex');

const isAscii = (text: string): boolean => /^[\x20-\x7e]*$/.test(text);

const drawText = ({
  text,
  x = 72,
  y = 700,
  size = 12,
}: PdfTextItem): string => {
  const [font, operand] = isAscii(text)
    ? ['F1', `(${escapeLiteral(text)})`]
    : ['F2', `<${toUcs2Hex(text)}>`];
  return `BT /${font} ${size} Tf ${x} ${y} Td ${operand} Tj ET`;
};

/**
 * 암호를 넣어야 열리는 문서로 보이게 하는 트레일러. 내용은 암호화하지 않는다. 열람 암호 확인값(`/U`)이 빈 암호의
 * 값과 달라서 읽는 쪽이 암호를 묻고 멈춘다.
 */
function encryptTrailer(): string {
  const id = `<${'00'.repeat(16)}>`;
  const key = `<${'ab'.repeat(32)}>`;
  return `/ID [${id} ${id}] /Encrypt << /Filter /Standard /V 1 /R 2 /O ${key} /U ${key} /P -4 >>`;
}

/**
 * 쪽마다 글 조각을 놓은 최소 PDF 를 만든다. 빈 배열을 준 쪽은 글이 없는 쪽(스캔본의 모양)이다.
 */
export function buildPdf(
  pages: readonly (readonly PdfTextItem[])[],
  { passwordRequired = false } = {},
): Buffer {
  const pageRefs = pages.map((_, i) => `${pageObject(i)} 0 R`);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${pages.length} >>`,
    ...FONT_OBJECTS,
  ];
  pages.forEach((items, i) => {
    const content = items.map(drawText).join('\n');
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObject(i)} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  });

  let body = HEADER;
  const offsets = objects.map((object, i) => {
    const offset = body.length;
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  const size = objects.length + 1;
  const xref = `xref\n0 ${size}\n0000000000 65535 f \n${offsets.join('')}`;
  const trailer = `trailer\n<< /Size ${size} /Root 1 0 R ${passwordRequired ? encryptTrailer() : ''} >>`;
  return Buffer.from(
    `${body}${xref}${trailer}\nstartxref\n${body.length}\n%%EOF`,
    'latin1',
  );
}
