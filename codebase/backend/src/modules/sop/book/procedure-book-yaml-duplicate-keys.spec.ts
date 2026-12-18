import { type Document, LineCounter, parseDocument } from 'yaml';
import { parseProcedureBookYamlDocument } from './procedure-book-yaml';

/**
 * 가져오기는 yaml 의 같은 키 판정(`uniqueKeys`)을 끄고 읽은 뒤 같은 키가 있는지 따로 본다. 같은 키가 있을 때만
 * 판정을 켜고 다시 읽는다. 판정을 켠 yaml 은 키마다 앞 키를 모두 훑어서 키가 많은 맵에서 느리다(NERV Task `CLE-T-11MVZX`).
 * 이 파일은 두 경로의 결과가 판정을 켜고 한 번 읽은 결과와 같은지 본다. 에러 · 경고의 코드 · 위치 · 문구와 값이 모두 같아야 한다.
 */

/** 기준: yaml 의 같은 키 판정을 켜고 한 번 읽는다. 옵션은 가져오기와 같고 `uniqueKeys` 만 켠다. */
function parseStrict(content: string): {
  doc: Document.Parsed;
  lineCounter: LineCounter;
} {
  const lineCounter = new LineCounter();
  const doc = parseDocument(content, {
    version: '1.2',
    schema: 'core',
    merge: false,
    uniqueKeys: true,
    prettyErrors: false,
    customTags: [],
    lineCounter,
  });
  return { doc, lineCounter };
}

function summarize({
  doc,
  lineCounter,
}: {
  doc: Document.Parsed;
  lineCounter: LineCounter;
}) {
  let value: string;
  try {
    value = JSON.stringify(doc.toJS({ maxAliasCount: -1 }));
  } catch (err) {
    value = `throw: ${(err as Error).message}`;
  }
  return {
    problems: [...doc.errors, ...doc.warnings].map((problem) => ({
      code: problem.code,
      pos: problem.pos,
      message: problem.message,
      at: lineCounter.linePos(problem.pos[0]),
    })),
    value,
  };
}

function hasDuplicateKeyError(doc: Document.Parsed): boolean {
  return doc.errors.some((error) => error.code === 'DUPLICATE_KEY');
}

/** 시드를 고정한 선형 합동 난수. 실패를 같은 입력으로 다시 볼 수 있다. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

/** yaml 이 같다고 보는 키와 다르다고 보는 키를 섞은 키 후보. 스칼라 값 비교의 경계(1 · "1" · 01 · .nan · ~ · null)를 넣었다. */
const KEYS = [
  'a',
  'b',
  'c',
  '"a"',
  "'b'",
  '1',
  '"1"',
  '01',
  '+1',
  '~',
  'null',
  'NULL',
  'true',
  'True',
  '.nan',
  '.NaN',
  '.inf',
  '-.inf',
  '0x1',
  '0o1',
  '1.0',
  '1e0',
  '0',
  '-0',
  '!!str a',
  '!!str 1',
  '!!int 1',
  '&x a',
  '*x',
  '? a',
  '? |\n  a\n',
  '? [a]',
  '? {a: 1}',
  '[a]',
  '',
];

/** 값 후보. flow 맵 안의 같은 키, flow 시퀀스 안의 한 쌍짜리 맵, 문법 오류를 넣었다. */
const VALUES = [
  '1',
  'x',
  '[1, 2]',
  '{a: 1, a: 2}',
  '{a: 1, b: 2}',
  '{"a": 1, a: 2}',
  '[a: 1, a: 2]',
  '[',
  ']',
  '}',
  '{',
  '"unterminated',
  '*x',
  '&x v',
  '&y v',
  '!!int 3',
  '- a',
  ':',
  '@bad',
  '`bad',
  '|\n  t',
];

function generateDocument(random: () => number): string {
  const pick = (items: readonly string[]) =>
    items[Math.floor(random() * items.length)];
  const map = (depth: number, indent: number): string => {
    const pad = ' '.repeat(indent);
    const lines: string[] = [];
    const count = 1 + Math.floor(random() * 6);
    for (let index = 0; index < count; index += 1) {
      const key = pick(KEYS);
      const roll = random();
      if (depth > 0 && roll < 0.3) {
        lines.push(`${pad}${key}:`, map(depth - 1, indent + 2));
      } else if (depth > 0 && roll < 0.45) {
        lines.push(
          `${pad}${key}:`,
          `${pad}  - ${pick(KEYS)}: ${pick(VALUES)}`,
          `${pad}    ${pick(KEYS)}: ${pick(VALUES)}`,
        );
      } else if (roll < 0.55) {
        lines.push(
          `${pad}{ ${key}: ${pick(VALUES)}, ${pick(KEYS)}: ${pick(VALUES)} }: 1`,
        );
      } else {
        lines.push(`${pad}${key}: ${pick(VALUES)}`);
      }
      if (random() < 0.04) lines.push(`${pad} ${pick(VALUES)}`);
      if (random() < 0.03) lines.push('---');
      if (random() < 0.05) lines.push(`# c ${pick(VALUES)}`);
    }
    return lines.join('\n');
  };
  return map(3, 0) + (random() < 0.5 ? '\n' : '');
}

describe('parseProcedureBookYamlDocument — 같은 키 판정', () => {
  beforeEach(() => {
    // 컬렉션 키를 값으로 바꾸면 yaml 이 경고를 출력한다. 가져오기는 그런 키를 값으로 바꾸기 전에 막는다.
    jest.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ['같은 키', 'a: 1\na: 2\n'],
    ['따옴표만 다른 같은 키', 'a: 1\n"a": 2\n'],
    ['0 과 -0', '0: a\n-0: b\n'],
    ['중첩 맵의 같은 키', 'x:\n  a: 1\n  a: 2\n'],
    ['flow 맵의 같은 키', 'x: {a: 1, a: 2}\n'],
    ['앞 키보다 뒤에 오는 같은 키 여러 개', 'a: 1\nb: 2\na: 3\nb: 4\na: 5\n'],
    ['같은 키와 문법 오류', 'a: 1\nb: [\na: 2\n'],
    ['태그를 단 같은 키', '!!str a: 1\na: 2\n'],
    ['빈 키 두 개', ': 1\n: 2\n'],
  ])('%s 는 판정을 켜고 읽은 결과와 같다', (_label, content) => {
    const parsed = parseProcedureBookYamlDocument(content);
    const strict = parseStrict(content);

    expect(hasDuplicateKeyError(strict.doc)).toBe(true);
    expect(summarize(parsed)).toEqual(summarize(strict));
  });

  it.each([
    ['숫자 1 과 문자열 "1"', '1: a\n"1": b\n'],
    ['.nan 두 개', '.nan: a\n.nan: b\n'],
    ['flow 시퀀스 안의 한 쌍짜리 맵', 'x: [a: 1, a: 2]\n'],
    ['컬렉션 키 두 개', '? [a]\n: 1\n? [a]\n: 2\n'],
    ['다른 맵에 있는 같은 이름의 키', 'x:\n  a: 1\ny:\n  a: 2\n'],
  ])(
    '%s 는 같은 키가 아니고 판정을 켜고 읽은 결과와 같다',
    (_label, content) => {
      const parsed = parseProcedureBookYamlDocument(content);
      const strict = parseStrict(content);

      expect(hasDuplicateKeyError(strict.doc)).toBe(false);
      expect(summarize(parsed)).toEqual(summarize(strict));
    },
  );

  it.each([1, 7, 42])(
    '만든 문서 1,500개(시드 %i)에서 판정을 켜고 읽은 결과와 같다',
    (seed) => {
      const random = seededRandom(seed);
      const mismatches: string[] = [];
      let duplicates = 0;
      let distinct = 0;
      for (let index = 0; index < 1500; index += 1) {
        const content = generateDocument(random);
        const strict = parseStrict(content);
        if (hasDuplicateKeyError(strict.doc)) duplicates += 1;
        else distinct += 1;
        const expected = summarize(strict);
        const actual = summarize(parseProcedureBookYamlDocument(content));
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          mismatches.push(content);
        }
      }

      expect(mismatches.slice(0, 3)).toEqual([]);
      // 두 경로를 모두 지나야 비교가 의미 있다. 시드 1 · 7 · 42 는 둘 다 수백 건씩 나온다.
      expect(duplicates).toBeGreaterThan(300);
      expect(distinct).toBeGreaterThan(300);
    },
  );
});
