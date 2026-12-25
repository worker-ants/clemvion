/**
 * 값 다루기: 응답 경로 읽기, 스키마 계층 검사, 근거 구간 확인, 엄격한 참조값 출처 판정.
 * 근거: NERV `CLE-SOP-TURN-VALID` 「값 획득」 「근거 확인」, `CLE-SOP-TURN-VALID-CHECK` 「3계층 검증」,
 * `CLE-SOP-BOOK-SCHEMA` 「응답 경로」.
 */
import type { ProcedureBookNeed } from '../book';
import {
  STRICT_VALUE_SOURCES,
  type SopCallArg,
  type SopCaseValue,
  type SopPendingActionParam,
  type SopResponseMark,
  type SopShownActionParam,
  type SopValueSource,
} from './sop-runner.types';

/**
 * 내부용 값까지 그대로 읽는다. 내부용이면 타입에 `value` 가 없어서 이 함수로만 읽을 수 있다. 실행 인자 · 조건 판정 ·
 * 값 검사 · 담당자에게 가는 출력 · `tool_call` 과 `handoff` 추적에서만 쓴다. 고객 화면과 LLM 입력에는
 * {@link cardActionParams} · {@link llmActionParams} · {@link llmCaseValue} 를 쓴다.
 */
export function rawValue(entry: SopCaseValue | SopPendingActionParam): unknown {
  return (entry as { value?: unknown }).value;
}

/** 이름마다 값과 출처. 넘김 결과 · 추적의 인자 모양이고 내부용 값도 그대로 싣는다({@link rawValue}). */
export function rawValues(
  entries: Record<string, SopCaseValue | SopPendingActionParam>,
): Record<string, { value: unknown; source: SopValueSource }> {
  return Object.fromEntries(
    Object.entries(entries).map(([name, entry]) => [
      name,
      { value: rawValue(entry), source: entry.source },
    ]),
  );
}

/** 보류 action 의 값을 실행기 인자로 바꾼다. {@link rawValues} 와 달리 응답에서 읽은 값의 표시를 함께 싣는다. */
export function callArgs(
  params: Record<string, SopPendingActionParam>,
): Record<string, SopCallArg> {
  return Object.fromEntries(
    Object.entries(params).map(([name, param]) => [name, callArg(param)]),
  );
}

/** 요청 건 값이나 보류 action 값 하나를 실행기 인자로 바꾼다. */
export function callArg(
  entry: SopCaseValue | SopPendingActionParam,
): SopCallArg {
  return {
    value: rawValue(entry),
    source: entry.source,
    ...responseMark(entry),
  };
}

/** `tool_call` 추적에 싣는 인자. 값과 출처만 남긴다. */
export function tracedArgs(
  args: Record<string, SopCallArg>,
): Record<string, { value: unknown; source: SopValueSource }> {
  return Object.fromEntries(
    Object.entries(args).map(([name, { value, source }]) => [
      name,
      { value, source },
    ]),
  );
}

/** 응답에서 읽은 값의 표시만 옮긴다. 표시가 없으면 칸을 만들지 않는다. */
export function responseMark(entry: SopResponseMark): SopResponseMark {
  return entry.readFromResponse ? { readFromResponse: true } : {};
}

/**
 * 보류 action 값 가운데 고객 화면(확인 카드)에 싣는 값. 내부용 값은 싣지 않는다. 목록에서 고른 내부용 값이면
 * 그 자리에 고른 행의 필드 값을 필드 순서대로 「 · 」로 이은 글을 싣는다. 고른 행이 없거나 이을 값이 없으면 뺀다.
 * 근거: NERV `CLE-SOP-TURN-VALID-ACCESS` 「LLM 에 넘기는 데이터」, `CLE-SOP-TURN-HITL-CARD` 「내용」 「고른 행 표시」.
 */
export function cardActionParams(
  params: Record<string, SopPendingActionParam>,
): Record<string, SopShownActionParam> {
  return shownActionParams(params, (_row, text) => text);
}

/**
 * 보류 action 값 가운데 LLM 입력(카드 요약 · 의도 판정)에 싣는 값. 카드에 싣는 값과 같고, 고른 행의 자리에는
 * 이은 글 대신 필드 이름이 있는 행을 싣는다.
 */
export function llmActionParams(
  params: Record<string, SopPendingActionParam>,
): Record<string, SopShownActionParam> {
  return shownActionParams(params, (row) => row);
}

function shownActionParams(
  params: Record<string, SopPendingActionParam>,
  shown: (row: Record<string, unknown>, text: string) => unknown,
): Record<string, SopShownActionParam> {
  const result: Record<string, SopShownActionParam> = {};
  for (const [name, param] of Object.entries(params)) {
    if (param.internal !== true) {
      const { readFromResponse: _mark, ...shownParam } = param;
      result[name] = shownParam;
      continue;
    }
    const row = shownPickedRow(param.pickedRow);
    if (row === undefined) continue;
    result[name] = {
      value: shown(row, pickedRowText(row)),
      source: param.source,
      label: param.label,
      aiGenerated: param.aiGenerated,
      needsReview: param.needsReview,
    };
  }
  return result;
}

/**
 * 요청 건 값 가운데 LLM 입력(응답 작성 재료의 요청 건 값 · 작성 단계의 재료)에 싣는 값. 싣지 않으면 undefined 다.
 * 값이 없으면 싣지 않는다. 내부용 값도 싣지 않는다. 목록에서 고른 내부용 값이면 그 자리에 고른 행(필드 이름과 값)을
 * 싣는다. 고른 행이 없거나 이을 값이 없으면 싣지 않는다. 카드 요약 · 의도 판정 입력의 {@link llmActionParams} 와
 * 같은 규칙이다.
 * 근거: NERV `CLE-SOP-TURN-VALID-ACCESS` 「LLM 에 넘기는 데이터」, `CLE-SOP-TURN-HITL-CARD` 「고른 행 표시」.
 */
export function llmCaseValue(value: SopCaseValue | undefined): unknown {
  if (value === undefined || !hasValue(value)) return undefined;
  if (value.internal !== true) return value.value;
  return shownPickedRow(value.pickedRow);
}

/** 보일 수 있는 고른 행. 고른 행이 없거나 이을 값이 하나도 없으면 undefined 다. */
function shownPickedRow(
  row: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  return row !== undefined && pickedRowText(row) !== '' ? row : undefined;
}

/** 고른 행의 필드 값을 필드 순서대로 「 · 」로 잇는다. 빈 값(null · 빈 문자열)은 건너뛴다. */
function pickedRowText(row: Record<string, unknown>): string {
  return Object.values(row)
    .map((value) => valueText(value))
    .filter((text) => text !== '')
    .join(' · ');
}

/**
 * 조건이 참조한 값(`referenced`) 가운데 응답 작성 재료의 거절 항목(LLM 입력)에 싣는 값. 내부용 값은 뺀다.
 * `values` 는 그 조건을 판정한 요청 건의 값이다. 그 값에 없는 이름은 내부용인지 알 수 없어 싣지 않는다.
 * 판정과 넘김 결과의 `detail` 에는 내부용 값도 그대로 쓴다.
 * 근거: NERV `CLE-SOP-TURN-VALID-ACCESS` 「LLM 에 넘기는 데이터」, `CLE-SOP-TURN-HITL` 「넘김 결과」.
 */
export function visibleReferencedValues(
  referenced: Record<string, unknown>,
  values: Record<string, SopCaseValue>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(referenced).filter(
      ([name]) => Object.hasOwn(values, name) && values[name].internal !== true,
    ),
  );
}

/** 값을 키 · 표시용 글자로 바꾼다. 객체 · 배열은 JSON 으로 쓴다. */
export function valueText(value: unknown): string {
  if (value === null) return '';
  switch (typeof value) {
    case 'string':
      return value;
    case 'number':
    case 'boolean':
    case 'bigint':
      return String(value);
    case 'object':
      return JSON.stringify(value);
    default:
      return '';
  }
}

/**
 * 응답 경로(`a.b[0].c`)로 값을 읽는다. 빈 문자열은 전체다. 없으면 undefined 다.
 * 자기 속성만 따라간다. 프로토타입의 키를 값으로 읽지 않는다.
 */
export function readResponsePath(root: unknown, path: string): unknown {
  if (path === '') return root;
  let current: unknown = root;
  for (const segment of path.split('.')) {
    const match = /^([^[\]]+)((?:\[\d+\])*)$/.exec(segment);
    if (!match) return undefined;
    current = ownProperty(current, match[1]);
    for (const index of match[2].match(/\d+/g) ?? []) {
      if (!Array.isArray(current)) return undefined;
      current = current[Number(index)];
    }
    if (current === undefined) return undefined;
  }
  return current;
}

function ownProperty(value: unknown, key: string): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  return Object.prototype.hasOwnProperty.call(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

export type SchemaCheck =
  { ok: true; value: unknown } | { ok: false; reason: string };

/** 부호 · 십진 숫자(쉼표는 천 단위 자리만) · 소수부. */
const NUMBER_TEXT = /^[+-]?(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/;

/**
 * 글을 수로 읽는다. 받는 표기가 아니면 undefined 다. `Number()` 만 쓰면 「1,5」 가 15, 「0x10」 이 16 이 되어 고객이 쓴 것과
 * 다른 수로 카드나 주문이 만들어진다. 받는 표기의 표는 `codebase/shared-fixtures/sop/number-text.json` 이고 웹채팅 ·
 * 편집기의 확인 카드도 같은 표로 시험한다.
 * 근거: NERV `CLE-SOP-TURN-VALID-CHECK` 「수 표기」.
 */
export function parseNumberText(text: string): number | undefined {
  const trimmed = text.trim();
  if (!NUMBER_TEXT.test(trimmed)) return undefined;
  // 자릿수가 아주 많으면 표기는 맞아도 Infinity 가 된다.
  const value = Number(trimmed.replace(/,/g, ''));
  return Number.isFinite(value) ? value : undefined;
}

/**
 * 스키마 계층. 필요 값 규격의 형식만 느슨하게 본다. 수는 십진 표기의 글도({@link parseNumberText}), 불리언은
 * 'true' · 'false' 도 받아 그 종류의 값으로 바꾼다. null · undefined 는 위반이 아니라 찾지 못한 것이라 이 함수에 넣지 않는다.
 */
export function checkNeedSchema(
  need: Pick<ProcedureBookNeed, 'type'>,
  value: unknown,
): SchemaCheck {
  const { kind, values } = need.type;
  switch (kind) {
    case 'string':
    case 'text':
      if (typeof value === 'string') {
        return value.trim() === ''
          ? { ok: false, reason: 'empty' }
          : { ok: true, value };
      }
      if (typeof value === 'number' && Number.isFinite(value)) {
        return { ok: true, value: String(value) };
      }
      return { ok: false, reason: 'type' };
    case 'number': {
      if (typeof value === 'number') {
        return Number.isFinite(value)
          ? { ok: true, value }
          : { ok: false, reason: 'type' };
      }
      if (typeof value === 'string') {
        const parsed = parseNumberText(value);
        if (parsed !== undefined) return { ok: true, value: parsed };
      }
      return { ok: false, reason: 'type' };
    }
    case 'boolean':
      if (typeof value === 'boolean') return { ok: true, value };
      if (value === 'true' || value === 'false') {
        return { ok: true, value: value === 'true' };
      }
      return { ok: false, reason: 'type' };
    case 'enum':
      return typeof value === 'string' && (values ?? []).includes(value)
        ? { ok: true, value }
        : { ok: false, reason: 'enum' };
    default:
      return { ok: true, value };
  }
}

/** 엄격한 참조값이 그 출처를 받는가 */
export function acceptsSource(
  need: Pick<ProcedureBookNeed, 'grounding'>,
  source: SopValueSource,
): boolean {
  return need.grounding !== 'strict' || STRICT_VALUE_SOURCES.includes(source);
}

/**
 * 작성 단계가 쓴 글인가. 추출한 값도 근거와 맞지 않으면 출처가 `llm-composed` 로 내려가는데, 그 값에는 근거 구간
 * 칸(`evidence`)이 있다.
 */
export function isComposedText(
  value: Pick<SopCaseValue, 'source' | 'evidence'>,
): boolean {
  return value.source === 'llm-composed' && value.evidence === undefined;
}

/**
 * 고객의 말에서 읽은 값인가. 고객이 말한 값, 고객의 말을 분류한 값, 근거와 맞지 않아 `llm-composed` 로 낮춘 추출
 * 값이다. 작성 단계가 쓴 글은 여기 들지 않는다({@link isComposedText}).
 */
export function isCustomerStated(
  value: Pick<SopCaseValue, 'source' | 'evidence'>,
): boolean {
  return (
    value.source === 'user' ||
    value.source === 'user-classified' ||
    (value.source === 'llm-composed' && !isComposedText(value))
  );
}

declare const FILLED: unique symbol;

/** 채워진 요청 건 값. 표시는 타입에만 있다. */
type SopFilledValue = SopCaseValue & { readonly [FILLED]: true };

/**
 * 값이 채워졌는가. null 은 찾지 못한 것이다. 거짓이면 값이 없거나 null 이라서 타입을 `undefined` 로 좁히지 않는다
 * ({@link SopFilledValue} 로 좁히는 이유다).
 */
export function hasValue(
  entry: SopCaseValue | undefined,
): entry is SopFilledValue {
  if (entry === undefined) return false;
  const value = rawValue(entry);
  return value !== null && value !== undefined;
}

/**
 * 근거 구간(`text` 의 `start` 부터 `end` 앞까지)의 글에서 값을 끌어낼 수 있는지 코드로 본다. 값을 새로 만들지 않고 맞는지만 본다.
 * - 글: 공백과 대소문자를 무시하고 구간 안에 값이 있다.
 * - 수: 구간의 숫자나 「3만 5천」 「1.5만」 같은 한국어 단위 표기가 값과 같다. 쉼표는 천 단위 자리에 맞으면 한 수로 읽고
 *   맞지 않으면 구분자로 본다. 「1,5」 는 1 과 5 이고 15 의 근거가 아니다. 부호도 함께 본다. 「-3」 은 3 의 근거가 아니다.
 *   구간이 붙여 쓴 수를 자르면 그 수 전체를 읽는다. 「15」 에서 「5」 만 받아도 5 의 근거가 아니다.
 * - 날짜(YYYY-MM-DD): 그 문자열이 있거나 구간에 월과 일이 숫자로 있다.
 * - 불리언: 구간이 비어 있지 않다. 예 · 아니오는 근거 문장 자체가 근거다.
 */
export function isDerivableFromSpan(
  value: unknown,
  text: string,
  start = 0,
  end = text.length,
): boolean {
  const span = text.slice(start, end);
  if (span.trim() === '') return false;
  if (typeof value === 'boolean') return true;
  if (typeof value === 'number') {
    return numbersInSpan(text, start, end).includes(value);
  }
  if (typeof value !== 'string' || value.trim() === '') return false;
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (date) {
    if (span.includes(value)) return true;
    const numbers = span.match(/\d+/g)?.map(Number) ?? [];
    return (
      numbers.includes(Number(date[2])) && numbers.includes(Number(date[3]))
    );
  }
  return normalizeText(span).includes(normalizeText(value));
}

function normalizeText(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, '').toLowerCase();
}

const KOREAN_UNITS: Record<string, number> = {
  십: 10,
  백: 100,
  천: 1_000,
  만: 10_000,
  억: 100_000_000,
};

const DIGITS = String.raw`\d+(?:\.\d+)?`;
const UNIT = `[${Object.keys(KOREAN_UNITS).join('')}]`;

/**
 * 부호. 처음이거나 공백 · 여는 괄호(`\p{Ps}`) 뒤에서 숫자에 바로 붙었을 때만 읽는다. 「3-5개」 「A-3」 의 붙임표는 부호가
 * 아니다.
 */
const SIGN = String.raw`(?<=^|[\s\p{Ps}])[+-]`;

/** 부호, 그다음 「3만 5천」 「1.5만」 같은 한국어 단위 묶음이나 숫자 하나 */
const SPAN_AMOUNT = new RegExp(
  String.raw`(${SIGN})?(?:((?:${DIGITS}\s*${UNIT}+\s*)+(?:${DIGITS})?)|(${DIGITS}))`,
  'gu',
);

/** 띄어쓰기 없이 붙여 쓴 수. 부호 · 숫자 · 쉼표 · 점 · 단위가 이어진다. 끝의 쉼표와 점은 문장 부호라 넣지 않는다. */
const WRITTEN_NUMBER = new RegExp(
  String.raw`(?:${SIGN})?\d(?:[.,]*(?:\d|${UNIT}))*`,
  'gu',
);

/** 묶음 안의 숫자 하나와 바로 붙은 단위 */
const GROUP_NUMBER = new RegExp(`(${DIGITS})(${UNIT})?`, 'g');

/** 묶음 안의 정수부 · 소수부 · 단위 */
const GROUP_PART = new RegExp(
  String.raw`(\d+)(?:\.(\d+))?\s*(${UNIT}*)\s*`,
  'g',
);

interface AmountPart {
  integer: string;
  fraction: string;
  multipliers: number[];
}

/**
 * 구간에 나오는 수. 숫자 하나하나와, 숫자 + 한국어 단위 묶음을 읽는다. 부호는 묶음의 첫 수와 첫 숫자에 붙는다.
 * 계산량은 글 길이에 비례한다. 근거 구간은 고객 메시지 전체일 수 있다.
 */
function numbersInSpan(text: string, start: number, end: number): number[] {
  // 구간의 처음이나 끝이 붙여 쓴 수를 자르면 그 수 전체가 들어가게 넓힌다.
  const cuts = cutNumbers(text);
  const from = cuts.get(start)?.[0] ?? start;
  const to = cuts.get(end)?.[1] ?? end;
  // 구간의 첫 글자가 부호인지 가리려고 바로 앞 글자를 붙인다. 읽기는 그 글자 다음부터다.
  const before = text.slice(Math.max(0, from - 1), from);
  const reader = new RegExp(SPAN_AMOUNT);
  reader.lastIndex = before.length;
  const numbers: number[] = [];
  const span = before + joinThousands(text.slice(from, to));
  for (const match of span.matchAll(reader)) {
    const [, sign, group, single] = match;
    const direction = sign === '-' ? -1 : 1;
    if (group === undefined) {
      numbers.push(Number(single) * direction);
      continue;
    }
    for (const part of group.matchAll(GROUP_NUMBER)) {
      const [, digits, unit] = part;
      // 단위에 바로 붙은 소수는 묶음으로만 읽는다. 「1.5만」 은 15000 이고 1.5 가 아니다.
      if (unit !== undefined && digits.includes('.')) continue;
      numbers.push(Number(digits) * (part.index === 0 ? direction : 1));
    }
    for (const [index, parts] of splitAmounts(group).entries()) {
      numbers.push(amountOf(parts) * (index === 0 ? direction : 1));
    }
  }
  return numbers;
}

/** 붙여 쓴 수를 자르는 자리마다 그 수의 처음과 끝. 수의 처음과 끝은 자르는 자리가 아니다. */
function cutNumbers(text: string): Map<number, [number, number]> {
  const cuts = new Map<number, [number, number]>();
  for (const { index, 0: written } of text.matchAll(WRITTEN_NUMBER)) {
    const range: [number, number] = [index, index + written.length];
    for (let at = range[0] + 1; at < range[1]; at++) cuts.set(at, range);
  }
  return cuts;
}

/**
 * 인용문이 나오는 구간. 붙여 쓴 수를 자르지 않는 첫 자리이고, 그런 자리가 없으면 처음 나오는 자리다. 「주문 1005 에서 5개」 의
 * 「5」 는 「5개」 의 자리다. 숫자가 없는 인용문은 늘 처음 나오는 자리다. 글에 없으면 null.
 */
export function locateQuote(
  text: string,
  quote: string,
): [number, number] | null {
  const first = text.indexOf(quote);
  if (first < 0) return null;
  if (/\d/.test(quote)) {
    const cuts = cutNumbers(text);
    for (const start of occurrencesOf(text, quote)) {
      const end = start + quote.length;
      if (!cuts.has(start) && !cuts.has(end)) return [start, end];
    }
  }
  return [first, first + quote.length];
}

/**
 * 인용문이 나오는 자리를 겹치는 것까지 차례로 낸다(KMP). `indexOf` 를 되풀이하면 자리마다 인용문을 처음부터 다시 견줘서,
 * 「11 11 11 …」 의 긴 부분을 인용했을 때 계산량이 제곱으로 는다.
 */
function* occurrencesOf(text: string, quote: string): Generator<number> {
  // 인용문의 앞부분마다, 그 처음이면서 끝이기도 한 가장 긴 글의 길이. 어긋났을 때 이만큼은 다시 견주지 않는다.
  const borders = [0];
  for (let at = 1, matched = 0; at < quote.length; at++) {
    while (matched > 0 && quote[at] !== quote[matched])
      matched = borders[matched - 1];
    if (quote[at] === quote[matched]) matched++;
    borders.push(matched);
  }
  for (let at = 0, matched = 0; at < text.length; at++) {
    while (matched > 0 && text[at] !== quote[matched])
      matched = borders[matched - 1];
    if (text[at] === quote[matched]) matched++;
    if (matched === quote.length) {
      yield at + 1 - matched;
      matched = borders[matched - 1];
    }
  }
}

/**
 * 천 단위 자리에 맞는 쉼표만 지운다. 하나라도 맞지 않는 묶음은 쉼표를 모두 남겨 구분자가 되게 한다. 자리는
 * {@link parseNumberText} 와 같은 식으로 가린다. 쉼표 없는 수도 소수부까지 한 묶음으로 찾아야 「1.5,200」 의 소수부가
 * 뒤 숫자와 붙지 않는다.
 */
function joinThousands(span: string): string {
  return span.replace(/\d+(?:,\d+)*(?:\.\d+)?/g, (group) =>
    NUMBER_TEXT.test(group) ? group.replace(/,/g, '') : group,
  );
}

/**
 * 묶음을 수마다 나눈다. 앞의 단위와 같거나 더 큰 단위가 다시 나오면 새 수다. 「3만 5만」 은 30000 과 50000 이다.
 * 만 · 억은 앞의 천 · 백 · 십까지 함께 곱하므로 만 · 억끼리, 그 사이의 천 · 백 · 십끼리 견준다. 「3천 5백만」 은 한 수다.
 * 한 수 안에서 단위가 늘 작아지므로 조각은 많아야 열둘이다. {@link amountOf} 의 계산량이 글 길이에 비례하는 근거다.
 */
function splitAmounts(group: string): AmountPart[][] {
  const amounts: AmountPart[][] = [];
  // 지금 읽는 수의 마지막 단위. 0 에서 시작해 첫 조각이 늘 새 수를 연다.
  let small = 0;
  let large = 0;
  for (const [, integer, fraction = '', units] of group.matchAll(GROUP_PART)) {
    const multipliers = [...units].map((unit) => KOREAN_UNITS[unit]);
    const repeated = multipliers.some(
      (multiplier) => multiplier >= (multiplier >= 10_000 ? large : small),
    );
    if (repeated) {
      amounts.push([]);
      small = Infinity;
      large = Infinity;
    }
    amounts.at(-1)!.push({ integer, fraction, multipliers });
    for (const multiplier of multipliers) {
      if (multiplier >= 10_000) {
        large = multiplier;
        small = Infinity;
      } else {
        small = multiplier;
      }
    }
  }
  return amounts;
}

/**
 * 쉼표와 부호가 없는 수 하나를 읽는다. 소수가 있으면 가장 긴 소수부만큼 모든 조각의 자리를 올려 정수로 셈하고 끝에
 * 되돌린다. 소수에 바로 곱하면 1.15 × 1억이 114999999.99999999 가 된다.
 */
function amountOf(parts: AmountPart[]): number {
  const places = Math.max(...parts.map(({ fraction }) => fraction.length));
  let total = 0;
  let section = 0;
  for (const { integer, fraction, multipliers } of parts) {
    let value = Number(integer + fraction.padEnd(places, '0'));
    for (const multiplier of multipliers) {
      if (multiplier >= 10_000) {
        section = (section + value) * multiplier;
        total += section;
        section = 0;
        value = 0;
      } else {
        value *= multiplier;
      }
    }
    section += value;
  }
  return (total + section) / 10 ** places;
}
