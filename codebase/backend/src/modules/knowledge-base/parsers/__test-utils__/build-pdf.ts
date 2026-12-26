/** 쪽에 놓을 글 한 조각. 좌표의 원점은 왼쪽 아래이고 단위는 포인트다. */
export interface PdfTextItem {
  text: string;
  x?: number;
  y?: number;
  size?: number;
}

const HEADER = '%PDF-1.4\n';
/** 개체 번호는 1부터 센다. 1~3번은 문서 · 쪽 목록 · 글꼴이고 그 뒤로 쪽마다 쪽 개체와 내용 개체가 하나씩 온다. */
const FIRST_PAGE_OBJECT = 4;

const escapeLiteral = (text: string): string =>
  text.replace(/[\\()]/g, (char) => `\\${char}`);

const drawText = ({ text, x = 72, y = 700, size = 12 }: PdfTextItem): string =>
  `BT /F1 ${size} Tf ${x} ${y} Td (${escapeLiteral(text)}) Tj ET`;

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
 * 쪽마다 글 조각을 놓은 최소 PDF 를 만든다. 빈 배열을 준 쪽은 글이 없는 쪽(스캔본의 모양)이다. 내장 글꼴 Helvetica 만
 * 쓰므로 글은 ASCII 여야 한다.
 */
export function buildPdf(
  pages: readonly (readonly PdfTextItem[])[],
  { passwordRequired = false } = {},
): Buffer {
  const pageRefs = pages.map((_, i) => `${FIRST_PAGE_OBJECT + i * 2} 0 R`);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageRefs.join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  pages.forEach((items, i) => {
    const content = items.map(drawText).join('\n');
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${FIRST_PAGE_OBJECT + i * 2 + 1} 0 R >>`,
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
