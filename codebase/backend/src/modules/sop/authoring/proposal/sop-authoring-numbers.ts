/**
 * 모델이 쓴 글의 수가 근거 문장에 있는지 본다. 근거: NERV `CLE-SOP-AUTHOR-PROPOSAL` 「수」.
 *
 * 값과 단위가 모두 같아야 같은 수다. 한글로 쓴 수는 값으로 바꾸지 않고 같은 글이 있는지만 본다. 양쪽을 같은 함수로
 * 읽으므로 「열두 번」이 「두 번」의 근거가 되지 않는다. 그 수가 맞는 자리에 쓰였는지는 사람이 판단한다.
 */

import { toNfc } from '../sop-authoring-text';

/** 화면에 알릴 수의 수와 길이 */
const MAX_REPORTED = 10;
const MAX_RAW_CHARS = 40;

type Quantity = { raw: string } & (
  | { value: number; unit: string; known: boolean }
  /** 한글로 쓴 수, 전화번호, 시각, 영문자에 붙은 수. 글이 같은지만 본다. */
  | { literal: string }
);

/** 뜻이 같은 단위는 한 이름으로 모은다. */
const UNIT_NAMES: Readonly<Record<string, string>> = {
  '%': '%',
  퍼센트: '%',
  프로: '%',
  주일: '주',
  주간: '주',
  일간: '일',
  년간: '년',
};

const KNOWN_UNITS = [
  ...Object.keys(UNIT_NAMES),
  ...['영업일', '개월', '시간', '번째', '차례', '달러', '가지', '포인트'],
  ...['일', '주', '달', '월', '년', '시', '분', '초', '회', '번', '원', '개'],
  ...['건', '명', '인', '장', '쪽', '조', '항', '호', '배', '점', '세', '도'],
].sort((a, b) => b.length - a.length);

const KNOWN_UNIT = new RegExp(`\\s?(${KNOWN_UNITS.join('|')})`, 'y');
const ENGLISH_BUSINESS_DAY = /[\s-]?(?:business|working)\s+days?\b/iy;
const UNKNOWN_UNIT = /[\s-]?([A-Za-z]+|[가-힣]+)/y;

/** 수 바로 뒤에 온 조사와 범위를 나타내는 말. 단위가 아니다. */
const NOT_UNIT =
  /^(?:은|는|이|가|을|를|과|와|의|에|로|으로|만|까지|부터|보다|씩|미만|초과|내|정도|및|또는)/;

const DIGITS = /(\d{1,3}(?:,\d{3})+(?!\d)|\d+)(\.\d+)?/y;
/** 「조」는 금액 앞에서만 자릿수다. 「제3조」의 조는 단위다. */
const SCALE = /\s?([천백십])?([억만]|조(?=\s?(?:\d|원|달러)))?/y;
const SMALL_SCALE: Readonly<Record<string, number>> = {
  십: 10,
  백: 100,
  천: 1_000,
};
const BIG_SCALE: Readonly<Record<string, number>> = {
  만: 10_000,
  억: 100_000_000,
  조: 1_000_000_000_000,
};

/** 금액 앞에 붙는 통화 표기의 길이(「KRW 」) */
const MAX_SIGN_CHARS = 4;

const RANGE = /\s?[~∼〜–-]\s?(?=\d)/y;

/** 전화번호, 시각과 1:1, 영문자로 시작하는 말에 든 수 */
const CODE =
  /\d{2,4}-\d{3,4}(?:-\d{3,4})?(?!\d)|\d{1,2}:\d{1,2}(?!\d)|[A-Za-z][A-Za-z0-9]*\d[A-Za-z0-9]*/y;

const NATIVE_DIGIT = '한|두|세|네|다섯|여섯|일곱|여덟|아홉';
const NATIVE_TENS = '열|스물|서른|마흔|쉰|예순|일흔|여든|아흔';
const COUNTED = [
  '번(?!호)|차례|달|개월|가지|명|시간|건|곳|해(?![가-힣])',
  '주(?!문|소|의|제|체|장)|개(?!인|별|발|념|선|체|정)|회(?!원|사|신|의|복|수)',
  '배(?!송|달|열|경|정|포)|장(?!소|바|애|기|치|부)',
].join('|');
const SINO_DIGIT = '일이삼사오육칠팔구';
const SINO_SCALE = '십백천만억';
/** 한글로 쓴 수에서 자릿수 앞뒤로 읽는 길이. 끝없이 이어진 글에서 되돌아가는 횟수를 묶는다. */
const MAX_SINO_CHARS = 20;
const DURATION_END = '이내|내|안|간|동안|전|후|까지|부터|이상|이하';

/** 한글로 쓴 수. 앞 글자가 한글이면 다른 말의 일부라 읽지 않는다(「만일」의 「일」). */
const HANGUL_NUMBER = new RegExp(
  `(?<![가-힣])(?:${[
    `(?:(?:${NATIVE_TENS})?(?:${NATIVE_DIGIT})|두세|서너|너댓|대여섯|스무|${NATIVE_TENS})\\s?(?:${COUNTED})`,
    '일주일|하루|이틀|사흘|나흘|닷새|엿새|여드레|아흐레|열흘|보름|반년|반나절|한나절',
    `(?!만일|만회|십분\\s?(?:활용|이해|고려|반영))[${SINO_DIGIT}${SINO_SCALE}]{0,${MAX_SINO_CHARS}}[${SINO_SCALE}][${SINO_DIGIT}${SINO_SCALE}\\s]{0,${MAX_SINO_CHARS}}(?:영업일|개월|시간|퍼센트|프로|달러|원|일|주|년|회|명|건|개|분|초|번|장|배)`,
    `[${SINO_DIGIT}]\\s?(?:개월|년(?!도)|주일|영업일|퍼센트|프로)`,
    `[${SINO_DIGIT}]\\s?일(?=\\s?(?:${DURATION_END}))`,
  ].join('|')})`,
  'y',
);

/** `written` 의 수 가운데 `evidence` 에 없는 것을 적힌 그대로 돌려준다. */
export function numbersNotInEvidence(
  written: readonly string[],
  evidence: readonly string[],
): string[] {
  const known = evidence.flatMap(readQuantities);
  const missing = written
    .flatMap(readQuantities)
    .filter((quantity) => !known.some((other) => sameQuantity(quantity, other)))
    .map(({ raw }) => raw.slice(0, MAX_RAW_CHARS));
  return [...new Set(missing)].slice(0, MAX_REPORTED);
}

function sameQuantity(a: Quantity, b: Quantity): boolean {
  if ('literal' in a || 'literal' in b) {
    return 'literal' in a && 'literal' in b && a.literal === b.literal;
  }
  if (a.value !== b.value) return false;
  if (a.unit === b.unit) return true;
  // 모르는 단위에는 조사가 붙어 있을 수 있다(「3박스를」).
  return (
    !a.known &&
    !b.known &&
    a.unit !== '' &&
    b.unit !== '' &&
    (a.unit.startsWith(b.unit) || b.unit.startsWith(a.unit))
  );
}

function readQuantities(source: string): Quantity[] {
  const text = normalize(source);
  const found: Quantity[] = [];
  let at = 0;
  while (at < text.length) {
    // 말의 가운데에서는 읽지 않는다. 글자마다 말의 끝까지 다시 읽으면 긴 말에서 시간이 제곱으로 는다.
    const literal = /[A-Za-z0-9]/.test(text[at - 1] ?? '')
      ? null
      : (match(CODE, text, at) ?? match(HANGUL_NUMBER, text, at));
    if (literal) {
      const raw = literal[0].trim();
      found.push({ raw, literal: raw.replace(/\s/g, '').toLowerCase() });
      at += literal[0].length;
      continue;
    }
    const number = readNumber(text, at);
    if (!number) {
      at += 1;
      continue;
    }
    const start = at;
    const values = [number.value];
    at = number.end;
    const range = match(RANGE, text, at);
    const upper = range && readNumber(text, at + range[0].length);
    if (upper) {
      values.push(upper.value);
      at = upper.end;
    }
    const unit = readUnit(text, at, start);
    at = unit.end;
    const raw = text.slice(start, at).trim();
    for (const value of values) {
      found.push({ raw, value, unit: unit.name, known: unit.known });
    }
  }
  return found;
}

/** 전각 숫자와 기호를 반각으로 바꾸고 이어진 공백을 한 칸으로 줄인다. */
function normalize(source: string): string {
  return toNfc(source)
    .replace(/[０-９％，．＄]/g, (char) =>
      String.fromCharCode(char.charCodeAt(0) - 0xfee0),
    )
    .replace(/\s+/g, ' ');
}

/** 숫자와 「만 · 천」 같은 자릿수를 한 값으로 읽는다. 「3만 5천」은 35,000 이다. */
function readNumber(
  text: string,
  start: number,
): { value: number; end: number } | null {
  let total = 0;
  let section = 0;
  let end = start;
  let at = start;
  while (true) {
    const digits = match(DIGITS, text, at);
    if (!digits) break;
    at += digits[0].length;
    const scale = match(SCALE, text, at);
    const small = scale?.[1];
    const big = scale?.[2];
    section +=
      Number(digits[0].replaceAll(',', '')) * (SMALL_SCALE[small ?? ''] ?? 1);
    if (big) {
      total += section * BIG_SCALE[big];
      section = 0;
    }
    if (!small && !big) {
      end = at;
      break;
    }
    at += scale[0].length;
    end = at;
    if (text[at] === ' ' && /\d/.test(text[at + 1] ?? '')) at += 1;
  }
  return end > start ? { value: total + section, end } : null;
}

function readUnit(
  text: string,
  at: number,
  numberStart: number,
): { name: string; known: boolean; end: number } {
  const sign = /(?:([₩￦]|KRW ?)|([$]|USD ?))$/.exec(
    text.slice(Math.max(0, numberStart - MAX_SIGN_CHARS), numberStart),
  );
  if (sign) return { name: sign[1] ? '원' : '달러', known: true, end: at };
  const known = match(KNOWN_UNIT, text, at);
  if (known) {
    const name = UNIT_NAMES[known[1]] ?? known[1];
    return { name, known: true, end: at + known[0].length };
  }
  const businessDay = match(ENGLISH_BUSINESS_DAY, text, at);
  if (businessDay) {
    const end = at + businessDay[0].length;
    return { name: 'business day', known: true, end };
  }
  const word = match(UNKNOWN_UNIT, text, at);
  if (!word || NOT_UNIT.test(word[1]))
    return { name: '', known: true, end: at };
  const name = word[1].toLowerCase().replace(/(?<=[a-z]{2})s$/, '');
  return { name, known: false, end: at + word[0].length };
}

function match(
  pattern: RegExp,
  text: string,
  at: number,
): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}
