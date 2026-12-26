import {
  mergeSopAuthoringRanges,
  SOP_AUTHORING_CHUNK_CHARS,
  SopAuthoringDocument,
} from './sop-authoring-document';

const doc = (
  text: string,
  pages: { page: number; start: number }[] = [],
): SopAuthoringDocument => new SopAuthoringDocument({ text, pages });

/** 인용문을 찾아 문장까지 넓힌 글 */
const sentence = (document: SopAuthoringDocument, quote: string): string => {
  const found = document.locate(quote);
  if (!found) throw new Error(`not found: ${quote}`);
  return document.slice(document.widen(found));
};

describe('SopAuthoringDocument 절', () => {
  it('마크다운 제목마다 절을 나눈다', () => {
    const text = '머리말입니다.\n\n# 환불 규정 #\n본문\n\n### 배송비\n본문';
    const document = doc(text);

    expect(document.place(0)).toEqual({ section: null, page: null });
    expect(document.place(text.indexOf('본문')).section).toBe('환불 규정');
    expect(document.place(text.lastIndexOf('본문')).section).toBe('배송비');
  });

  it.each([
    ['# 환불 ##', '환불'],
    ['# C# 규정', 'C# 규정'],
    ['# 환불 #1', '환불 #1'],
    ['# #', '#'],
  ])('「%s」 의 제목에서 뒤에 붙인 표시만 뺀다', (line, heading) => {
    const text = `${line}\n본문`;

    expect(doc(text).place(text.indexOf('본문')).section).toBe(heading);
  });

  it('제목 줄에 공백이 길게 이어져도 바로 끝난다', () => {
    const text = `# 제목${' '.repeat(3_000)}끝`;
    const started = performance.now();

    doc(text);

    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it.each([
    ['제1장 총칙', '제1장 총칙'],
    ['제 3 조 (환불 기한) 환불은 7일 안에 한다.', '제 3 조 (환불 기한)'],
    ['제12조의2(교환) 교환은 한 번만 한다.', '제12조의2(교환)'],
    ['제5조', '제5조'],
    ['제5조  (환불 기한)', '제5조  (환불 기한)'],
    ['제5조  환불', '제5조  환불'],
  ])('「%s」 줄을 제목으로 본다', (line, heading) => {
    const text = `앞 내용\n${line}\n뒤 내용`;

    expect(doc(text).place(text.indexOf('뒤 내용')).section).toBe(heading);
  });

  it.each([
    '제5조에 따라 처리한다.',
    '제5조 제2항의 경우에는 처리한다.',
    '제5조 각 호의 경우에는 처리한다.',
    '제5조의 규정에 따른다.',
    '제5조 및 제6조를 따른다.',
    '제5조  제2항의 규정에 따라 처리한다.',
    '제5조\t 각 호의 경우에는 처리한다.',
  ])('문장이 이어지는 줄 「%s」은 제목이 아니다', (line) => {
    const text = `앞 문장은\n${line}`;

    expect(doc(text).place(text.length - 1).section).toBeNull();
  });

  it('PDF 의 쪽마다 절을 나누고 새 제목이 나오기 전까지 앞 제목을 쓴다', () => {
    const text = '제1조(목적) 첫 쪽의 글.\n\n둘째 쪽의 글.';
    const second = text.indexOf('둘째');
    const document = doc(text, [
      { page: 1, start: 0 },
      { page: 3, start: second },
    ]);

    expect(document.place(5)).toEqual({ section: '제1조(목적)', page: 1 });
    expect(document.place(second)).toEqual({ section: '제1조(목적)', page: 3 });
  });
});

describe('SopAuthoringDocument 조각', () => {
  it('이어진 절을 상한까지 한 조각으로 묶는다', () => {
    const section = (name: string) => `# ${name}\n${'가'.repeat(2_500)}\n`;
    const text = ['하나', '둘', '셋'].map(section).join('');
    const document = doc(text);

    const chunks = document.chunks();

    expect(
      chunks.map((chunk) => document.slice(chunk).match(/# \S+/g)),
    ).toEqual([['# 하나', '# 둘'], ['# 셋']]);
    expect(chunks.map((chunk) => document.slice(chunk)).join('')).toBe(text);
  });

  it('한 절이 상한보다 길면 빈 줄에서 자른다', () => {
    const paragraph = `${'가'.repeat(2_000)}. ${'나'.repeat(1_900)}`;
    const text = [paragraph, paragraph, paragraph].join('\n\n');
    const document = doc(text);

    const chunks = document.chunks();

    expect(chunks.map((chunk) => document.slice(chunk).trim())).toEqual([
      paragraph,
      paragraph,
      paragraph,
    ]);
  });

  it('빈 줄이 없으면 문장 끝에서, 문장 끝도 없으면 글자 수로 자른다', () => {
    const sentences = doc(`${'가'.repeat(5_000)}. ${'나'.repeat(3_000)}`);
    expect(sentences.slice(sentences.chunks()[0])).toBe(
      `${'가'.repeat(5_000)}.`,
    );

    const solid = doc('다'.repeat(SOP_AUTHORING_CHUNK_CHARS + 10));
    expect(solid.chunks()).toEqual([
      { start: 0, end: SOP_AUTHORING_CHUNK_CHARS },
      { start: SOP_AUTHORING_CHUNK_CHARS, end: SOP_AUTHORING_CHUNK_CHARS + 10 },
    ]);
  });

  it('글자 수로 자를 때 이모지를 반으로 가르지 않는다', () => {
    const document = doc(`가${'😀'.repeat(SOP_AUTHORING_CHUNK_CHARS)}`);

    for (const chunk of document.chunks()) {
      expect(document.slice(chunk)).not.toMatch(/\p{Cs}/u);
    }
  });

  it('글이 없는 조각은 만들지 않는다', () => {
    expect(doc('  \n\n ').chunks()).toEqual([]);
  });

  it('조각을 가운데에서 가까운 문장 경계에서 둘로 나눈다', () => {
    const document = doc('첫 문장이다. 둘째 문장이다. 셋째 문장이다. 끝.');

    const halves = document.halve(document.chunks()[0]);

    expect(halves.map((half) => document.slice(half).trim())).toEqual([
      '첫 문장이다. 둘째 문장이다.',
      '셋째 문장이다. 끝.',
    ]);
  });

  it('나눌 문장 경계가 없으면 글자 수로 나눈다', () => {
    const document = doc('가'.repeat(100));

    expect(document.halve({ start: 0, end: 100 })).toEqual([
      { start: 0, end: 50 },
      { start: 50, end: 100 },
    ]);
  });
});

describe('SopAuthoringDocument 인용문', () => {
  const text =
    '제1조(환불)\n1. 상품을 받은 날부터\n   7일  안에 신청하면 환불한다. 다만 사용한 상품은 환불하지 않는다.\n2. 배송비는 고객이 낸다.\n\n문의는 고객센터로 한다.';

  it('공백과 줄바꿈이 달라도 찾는다', () => {
    const document = doc(text);
    const found = document.locate('상품을 받은 날부터 7일 안에 신청하면');

    expect(found && document.slice(found)).toBe(
      '상품을 받은 날부터\n   7일  안에 신청하면',
    );
  });

  it('조합형(NFD) 인용문도 찾는다', () => {
    expect(
      doc(text).locate('배송비는 고객이 낸다'.normalize('NFD')),
    ).not.toBeNull();
  });

  it.each([
    ['원문에 없는 글', '상품을 받은 날부터 17일 안에 신청하면'],
    ['조사를 바꾼 글', '배송비를 고객이 낸다'],
    ['공백을 빼고 8자보다 짧은 글', '7일  안에 신청'],
    ['빈 글', '   '],
  ])('%s은 찾지 않는다', (_, quote) => {
    expect(doc(text).locate(quote)).toBeNull();
  });

  it('같은 글이 여러 번 나오면 가까운 구간의 것을 고른다', () => {
    const twice = '환불은 7일 안에 한다.\n\n교환 안내\n\n환불은 7일 안에 한다.';
    const document = doc(twice);
    const second = twice.lastIndexOf('환불은');

    expect(document.locate('환불은 7일 안에 한다')?.start).toBe(0);
    expect(
      document.locate('환불은 7일 안에 한다', {
        start: 15,
        end: twice.length,
      })?.start,
    ).toBe(second);
    expect(
      document.locate('환불은 7일 안에 한다', { start: 15, end: 20 })?.start,
    ).toBe(0);
  });

  it('찾은 자리를 앞뒤의 문장 끝까지 넓힌다', () => {
    const document = doc(text);

    expect(sentence(document, '사용한 상품은 환불')).toBe(
      '다만 사용한 상품은 환불하지 않는다.',
    );
    expect(sentence(document, '7일 안에 신청하면')).toBe(
      '1. 상품을 받은 날부터\n   7일  안에 신청하면 환불한다.',
    );
    expect(sentence(document, '배송비는 고객이 낸다')).toBe(
      '2. 배송비는 고객이 낸다.',
    );
    expect(sentence(document, '문의는 고객센터로')).toBe(
      '문의는 고객센터로 한다.',
    );
  });

  it('날짜의 마침표를 문장 끝으로 보지 않는다', () => {
    const dated = '앞 문장. 2026. 1. 3. 이후 주문에 적용한다. 뒤 문장.';

    expect(sentence(doc(dated), '1. 3. 이후 주문에 적용')).toContain(
      '2026. 1. 3.',
    );
  });

  it.each([
    ['1. 환불 신청을 접수한다.', '1. 환불 신청을 접수한다.'],
    ['   12. 환불 신청을 접수한다.', '12. 환불 신청을 접수한다.'],
    ['가. 환불 신청을 접수한다.', '가. 환불 신청을 접수한다.'],
  ])('줄 첫머리 번호 「%s」의 마침표는 문장 끝이 아니다', (line, expected) => {
    const document = doc(`앞 문장이다.\n${line}`);

    expect(sentence(document, '환불 신청을 접수한다')).toBe(expected);
  });

  it.each(['주문 번호는 12.', '코드는 1234.', '1234.', '등급은 가.'])(
    '번호가 아닌 「%s」는 문장 끝이다',
    (line) => {
      const document = doc(`${line} 둘째 문장이다.`);

      expect(
        document
          .sentences({ start: 0, end: document.text.length })
          .map((range) => document.slice(range)),
      ).toEqual([line, '둘째 문장이다.']);
    },
  );

  it('줄바꿈 없이 문장이 길게 이어져도 바로 끝난다', () => {
    const text = '환불한다. '.repeat(100_000);
    const started = performance.now();

    doc(text);

    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('넓힌 글이 500자를 넘으면 인용문만 쓴다', () => {
    const long = `${'가'.repeat(300)} 환불은 7일 안에 한다 ${'나'.repeat(300)}`;

    expect(sentence(doc(long), '환불은 7일 안에 한다')).toBe(
      '환불은 7일 안에 한다',
    );
  });

  it('구간을 문장으로 나눈다', () => {
    const document = doc('첫 문장이다. 둘째 문장이다.\n- 목록이다');

    expect(
      document
        .sentences({ start: 0, end: document.text.length })
        .map((range) => document.slice(range)),
    ).toEqual(['첫 문장이다.', '둘째 문장이다.', '- 목록이다']);
  });
});

describe('SopAuthoringDocument 발췌', () => {
  it('근거 문장이 든 절을 통째로 준다', () => {
    const text =
      '# 환불\n환불은 7일 안에 한다.\n조건이 있다.\n# 교환\n교환은 안 된다.';
    const document = doc(text);
    const range = document.locate('환불은 7일 안에 한다')!;

    expect(document.excerpt([range], 4_000)).toBe(
      '# 환불\n환불은 7일 안에 한다.\n조건이 있다.',
    );
  });

  it('긴 절은 근거 문장의 앞뒤만 쓰고 상한을 넘지 않는다', () => {
    const filler = Array.from({ length: 400 }, (_, i) => `채움 문장 ${i}이다.`);
    const text = [...filler, '환불은 7일 안에 한다.', ...filler].join(' ');
    const document = doc(text);
    const range = document.locate('환불은 7일 안에 한다')!;

    const excerpt = document.excerpt([range], 1_000);

    expect(excerpt).toContain('환불은 7일 안에 한다.');
    expect(excerpt.length).toBeLessThanOrEqual(1_000);
    expect(excerpt.startsWith('채움 문장')).toBe(true);
    expect(excerpt.endsWith('이다.')).toBe(true);
  });
});

describe('mergeSopAuthoringRanges', () => {
  it('원문 순서로 놓고 겹치는 구간만 합친다', () => {
    expect(
      mergeSopAuthoringRanges([
        { start: 10, end: 20 },
        { start: 0, end: 5 },
        { start: 15, end: 25 },
        { start: 25, end: 30 },
      ]),
    ).toEqual([
      { start: 0, end: 5 },
      { start: 10, end: 25 },
      { start: 25, end: 30 },
    ]);
  });
});
