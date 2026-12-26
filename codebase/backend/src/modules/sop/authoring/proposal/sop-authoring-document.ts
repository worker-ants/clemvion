/**
 * 원문을 절 · 조각 · 문장으로 나누고 인용문을 찾는다. 근거: NERV `CLE-SOP-AUTHOR-PROPOSAL` 「문서 나누기」 · 「근거 문장」.
 *
 * 모든 자리는 원문의 문자열 위치(UTF-16)다. 근거 문장은 모델이 준 글이 아니라 이 위치로 원문에서 잘라 낸다. 원문은
 * 읽을 때 NFC 로 맞춘 것이어야 한다(`source/sop-authoring-source-reader.ts`).
 */
import { toNfc } from '../sop-authoring-text';
import type {
  SopAuthoringEvidence,
  SopAuthoringSourceText,
} from '../sop-authoring.types';

/** 원문의 한 구간. `end` 는 들지 않는다. */
export interface SopAuthoringRange {
  start: number;
  end: number;
}

interface Section extends SopAuthoringRange {
  heading: string | null;
  page: number | null;
}

/** 모델에 한 번에 보내는 조각의 글자 수 */
export const SOP_AUTHORING_CHUNK_CHARS = 6_000;

/** 문장까지 넓힌 근거가 이보다 길면 인용문만 쓴다. */
const MAX_SENTENCE_CHARS = 500;

/** 공백을 빼고 이보다 짧은 인용문은 버린다. 짧은 말은 문서 어디에나 있어 근거가 되지 못한다. */
const MIN_QUOTE_CHARS = 8;

const MAX_HEADING_CHARS = 100;

const MARKDOWN_HEADING = /^\s{0,3}#{1,6}\s+(\S.*)$/;

/**
 * 「제N장」 · 「제N조」로 시작하는 제목 줄. 줄이 바뀐 자리에서 「제5조에 따라」 · 「제5조 제2항의」처럼 문장이 이어지는 줄은
 * 제목이 아니다. 뒤 조건의 `\s` 는 공백이 여러 칸일 때 공백을 덜 먹고 되돌아가서 「제5조  제2항의」를 제목으로 보는 것을
 * 막는다.
 */
const CLAUSE_HEADING =
  /^\s*제\s*\d+\s*[장조](?:\s*의\s*\d+)?(?=$|[(（[【:：.]|\s+(?!\s|제\s*\d|[각및와과]\s|또는|내지|본문|단서|부터|까지))/;

/** 목록이 시작하는 줄 */
const LIST_LINE =
  /^\s*(?:[-*+•·▪○●◦]\s|\(?(?:\d{1,3}|[가-하a-zA-Z])[.)]\s|[①-⑳㉠-㉭㉮-㉻])/u;

/** 줄 첫머리에 오면 번호로 보는 글. 뒤의 마침표는 문장 끝이 아니다. */
const LIST_NUMBER = /(?:(?<!\d)\d{1,3}|[가-힣a-zA-Z])$/;

/** 번호를 볼 때 마침표 앞에서 읽는 글자 수. 세 자리 번호와 네 자리인지 가릴 한 글자다. */
const NUMBER_CHARS_BEFORE = 4;

/** 날짜를 볼 때 마침표부터 읽는 글자 수. 마침표, 공백 두 칸, 숫자 하나다. */
const DATE_CHARS_FROM = 4;

const SENTENCE_END = /[.?!。？！]["'”’)\]」』》]*(?=\s)/g;

export class SopAuthoringDocument {
  readonly text: string;
  private readonly sections: Section[];
  /** 빈 줄 뒤에서 문단이 시작하는 자리 */
  private readonly paragraphs: number[];
  /** 문장이 갈리는 자리. 처음과 끝도 든다. */
  private readonly boundaries: number[];
  /** 이어진 공백을 한 칸으로 줄인 글과 글자마다의 원문 위치 */
  private readonly collapsed: { text: string; at: number[] };

  constructor(source: SopAuthoringSourceText) {
    this.text = source.text;
    this.sections = readSections(source);
    this.paragraphs = readParagraphs(source.text);
    this.boundaries = readBoundaries(
      source.text,
      this.sections.map((section) => section.start),
    );
    this.collapsed = collapse(source.text);
  }

  slice(range: SopAuthoringRange): string {
    return this.text.slice(range.start, range.end);
  }

  /** 이어진 절을 `SOP_AUTHORING_CHUNK_CHARS` 까지 묶는다. 글이 없는 조각은 뺀다. */
  chunks(): SopAuthoringRange[] {
    const chunks: SopAuthoringRange[] = [];
    let current: SopAuthoringRange | null = null;
    for (const piece of this.sections.flatMap((section) => this.cut(section))) {
      if (
        current !== null &&
        piece.end - current.start <= SOP_AUTHORING_CHUNK_CHARS
      ) {
        current.end = piece.end;
        continue;
      }
      current = { ...piece };
      chunks.push(current);
    }
    return chunks.filter((chunk) => this.slice(chunk).trim() !== '');
  }

  /** 조각을 가운데에서 가까운 문장 경계에서 둘로 나눈다. 나눌 자리가 없으면 글자 수로 자른다. */
  halve(chunk: SopAuthoringRange): SopAuthoringRange[] {
    const middle = Math.floor((chunk.start + chunk.end) / 2);
    const cut =
      this.boundaries
        .filter((at) => at > chunk.start && at < chunk.end)
        .sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle))[0] ??
      this.characterCut(middle);
    return [
      { start: chunk.start, end: cut },
      { start: cut, end: chunk.end },
    ].filter((half) => this.slice(half).trim() !== '');
  }

  /** 원문에서 인용문을 찾는다. 같은 글이 여러 번 나오면 `near` 안의 것을 고른다. 없거나 너무 짧으면 null 이다. */
  locate(quote: string, near?: SopAuthoringRange): SopAuthoringRange | null {
    const wanted = toNfc(quote).replace(/\s+/g, ' ').trim();
    if ([...wanted.replaceAll(' ', '')].length < MIN_QUOTE_CHARS) return null;
    const { text, at } = this.collapsed;
    const found = (index: number): SopAuthoringRange => ({
      start: at[index],
      end: at[index + wanted.length - 1] + 1,
    });
    if (near) {
      const index = text.indexOf(wanted, firstAtLeast(at, near.start));
      if (index >= 0 && found(index).end <= near.end) return found(index);
    }
    const index = text.indexOf(wanted);
    return index >= 0 ? found(index) : null;
  }

  /** 찾은 자리를 앞뒤의 문장 끝까지 넓힌다. 넓힌 글이 너무 길면 그대로 둔다. */
  widen(range: SopAuthoringRange): SopAuthoringRange {
    const { boundaries } = this;
    const wide = this.trim({
      start: boundaries[firstAtLeast(boundaries, range.start + 1) - 1] ?? 0,
      end: boundaries[firstAtLeast(boundaries, range.end)] ?? this.text.length,
    });
    return wide.end - wide.start > MAX_SENTENCE_CHARS ? range : wide;
  }

  /** 구간을 문장마다 나눈다. */
  sentences(range: SopAuthoringRange): SopAuthoringRange[] {
    const cuts = this.boundaries.filter(
      (at) => at > range.start && at < range.end,
    );
    return [range.start, ...cuts]
      .map((start, index) =>
        this.trim({ start, end: cuts[index] ?? range.end }),
      )
      .filter((sentence) => sentence.end > sentence.start);
  }

  /** 근거 문장이 든 절을 `max` 자까지 모은다. 긴 절은 근거 문장의 앞뒤만 쓴다. */
  excerpt(evidence: readonly SopAuthoringRange[], max: number): string {
    const parts: SopAuthoringRange[] = [];
    let left = max;
    for (const range of evidence) {
      if (left <= 0) break;
      if (parts.some((p) => p.start <= range.start && range.end <= p.end)) {
        continue;
      }
      const part = this.around(range, left);
      left -= part.end - part.start;
      parts.push(part);
    }
    return mergeSopAuthoringRanges(parts)
      .map((part) => this.slice(part).trim())
      .join('\n\n');
  }

  /** 근거 문장이 든 절들의 처음부터 끝까지. 칸 채우기의 인용문은 여기서 먼저 찾는다. */
  sectionsOf(evidence: readonly SopAuthoringRange[]): SopAuthoringRange {
    const sections = evidence.map((range) => this.sectionAt(range.start));
    return {
      start: Math.min(...sections.map((section) => section.start)),
      end: Math.max(...sections.map((section) => section.end)),
    };
  }

  evidence(range: SopAuthoringRange): SopAuthoringEvidence {
    return { text: this.slice(range), ...this.place(range.start) };
  }

  /** 그 자리의 절 제목과 PDF 쪽 */
  place(at: number): Pick<SopAuthoringEvidence, 'section' | 'page'> {
    const { heading, page } = this.sectionAt(at);
    return { section: heading, page };
  }

  private sectionAt(at: number): Section {
    return this.sections.findLast((section) => section.start <= at)!;
  }

  /** 근거 문장이 든 절. `max` 자를 넘으면 근거 문장을 가운데 두고 문장 경계에 맞춰 줄인다. */
  private around(range: SopAuthoringRange, max: number): SopAuthoringRange {
    const section = this.sectionAt(range.start);
    const whole = {
      start: section.start,
      end: Math.max(section.end, range.end),
    };
    if (whole.end - whole.start <= max) return whole;
    const room = Math.max(0, Math.floor((max - (range.end - range.start)) / 2));
    const from = Math.max(whole.start, range.start - room);
    const to = Math.min(whole.end, range.end + room);
    const { boundaries } = this;
    return {
      start: Math.min(boundaries[firstAtLeast(boundaries, from)], range.start),
      end: Math.max(
        boundaries[firstAtLeast(boundaries, to + 1) - 1],
        range.end,
      ),
    };
  }

  /** 한 절이 조각보다 길면 빈 줄, 문장 끝, 글자 수 순서로 자를 자리를 찾는다. */
  private cut(section: SopAuthoringRange): SopAuthoringRange[] {
    const pieces: SopAuthoringRange[] = [];
    let { start } = section;
    while (section.end - start > SOP_AUTHORING_CHUNK_CHARS) {
      const limit = start + SOP_AUTHORING_CHUNK_CHARS;
      const end =
        lastBetween(this.paragraphs, start, limit) ??
        lastBetween(this.boundaries, start, limit) ??
        this.characterCut(limit);
      pieces.push({ start, end });
      start = end;
    }
    pieces.push({ start, end: section.end });
    return pieces;
  }

  /** 구간의 앞에서 `max` 자까지만 남긴다. */
  cutAt(range: SopAuthoringRange, max: number): SopAuthoringRange {
    return this.trim({
      start: range.start,
      end: Math.min(range.end, this.characterCut(range.start + max)),
    });
  }

  /** 글자 하나를 이루는 두 코드 단위 사이에서는 자르지 않는다. */
  private characterCut(at: number): number {
    const code = this.text.charCodeAt(at);
    return code >= 0xdc00 && code <= 0xdfff ? at - 1 : at;
  }

  private trim({ start, end }: SopAuthoringRange): SopAuthoringRange {
    const text = this.text.slice(start, end);
    const lead = text.length - text.trimStart().length;
    return {
      start: start + lead,
      end: start + Math.max(lead, text.trimEnd().length),
    };
  }
}

/** 원문 순서로 놓고 겹치는 구간을 하나로 만든다. */
export function mergeSopAuthoringRanges(
  ranges: readonly SopAuthoringRange[],
): SopAuthoringRange[] {
  const merged: SopAuthoringRange[] = [];
  for (const range of [...ranges].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  )) {
    const last = merged.at(-1);
    if (last && range.start < last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

function* lines(text: string): Generator<SopAuthoringRange> {
  let start = 0;
  while (start <= text.length) {
    const found = text.indexOf('\n', start);
    const end = found < 0 ? text.length : found;
    yield { start, end };
    start = end + 1;
  }
}

function headingOf(line: string): string | null {
  const markdown = MARKDOWN_HEADING.exec(line);
  if (markdown) return shorten(withoutClosingMarks(markdown[1]));
  return CLAUSE_HEADING.test(line) ? shorten(clauseTitle(line)) : null;
}

/** 제목 뒤에 붙인 「##」를 뺀다. 정규식 하나로 읽으면 공백이 긴 줄에서 끝나지 않아 뒤에서부터 센다. */
function withoutClosingMarks(title: string): string {
  let end = title.trimEnd().length;
  while (end > 1 && title[end - 1] === '#') end -= 1;
  return title.slice(0, end).trimEnd();
}

/** 「제1조(목적) 이 규정은 …」처럼 제목과 본문이 한 줄이면 괄호까지만 쓴다. */
function clauseTitle(line: string): string {
  return (/^\s*제[^(（]*[(（][^)）]*[)）]/.exec(line)?.[0] ?? line).trim();
}

function shorten(heading: string): string {
  return [...heading].slice(0, MAX_HEADING_CHARS).join('');
}

/** 제목 줄과 PDF 쪽에서 절을 나눈다. 쪽이 바뀌어도 새 제목이 나오기 전까지는 앞 절의 제목을 쓴다. */
function readSections({ text, pages }: SopAuthoringSourceText): Section[] {
  const headings = new Map<number, string>();
  for (const { start, end } of lines(text)) {
    const heading = headingOf(text.slice(start, end));
    if (heading !== null) headings.set(start, heading);
  }
  const pageStarts = new Map(pages.map(({ start, page }) => [start, page]));
  const starts = [...new Set([0, ...headings.keys(), ...pageStarts.keys()])]
    .filter((start) => start < text.length || start === 0)
    .sort((a, b) => a - b);
  let heading: string | null = null;
  let page: number | null = null;
  return starts.map((start, index) => {
    heading = headings.get(start) ?? heading;
    page = pageStarts.get(start) ?? page;
    return { start, end: starts[index + 1] ?? text.length, heading, page };
  });
}

function readParagraphs(text: string): number[] {
  return [...text.matchAll(/\n[^\S\n]*\n\s*/g)].map(
    (match) => match.index + match[0].length,
  );
}

function readBoundaries(text: string, sectionStarts: number[]): number[] {
  const found = new Set([0, text.length, ...sectionStarts]);
  for (const match of text.matchAll(/\n[^\S\n]*\n\s*/g)) {
    found.add(match.index).add(match.index + match[0].length);
  }
  for (const match of text.matchAll(SENTENCE_END)) {
    if (!endsNumber(text, match.index)) {
      found.add(match.index + match[0].length);
    }
  }
  for (const { start, end } of lines(text)) {
    const line = text.slice(start, end);
    if (LIST_LINE.test(line)) found.add(start);
    if (MARKDOWN_HEADING.test(line)) found.add(end);
  }
  return [...found].sort((a, b) => a - b);
}

/**
 * 줄 첫머리 번호의 마침표(「1. 접수」)나 날짜 사이의 마침표(「2026. 1. 3.」)인가. 문장 끝이 아니다.
 * 마침표마다 부르므로 줄 전체를 다시 읽지 않고 번호와 그 앞의 공백만 본다.
 */
function endsNumber(text: string, at: number): boolean {
  if (text[at] !== '.') return false;
  const before = text.slice(Math.max(0, at - NUMBER_CHARS_BEFORE), at);
  const from = text.slice(at, at + DATE_CHARS_FROM);
  if (/\d$/.test(before) && /^\.[^\S\n]+\d/.test(from)) return true;
  const number = LIST_NUMBER.exec(before);
  return number !== null && startsLine(text, at - number[0].length);
}

/** `at` 앞이 줄의 처음이거나 줄의 처음부터 공백뿐인가 */
function startsLine(text: string, at: number): boolean {
  let start = at;
  while (start > 0 && text[start - 1] !== '\n') {
    if (!/\s/.test(text[start - 1])) return false;
    start -= 1;
  }
  return true;
}

function collapse(text: string): { text: string; at: number[] } {
  const at: number[] = [];
  let collapsed = '';
  let wasSpace = false;
  for (let index = 0; index < text.length; index += 1) {
    const isSpace = /\s/.test(text[index]);
    if (isSpace && wasSpace) continue;
    collapsed += isSpace ? ' ' : text[index];
    at.push(index);
    wasSpace = isSpace;
  }
  return { text: collapsed, at };
}

/** 정렬된 배열에서 `value` 이상인 첫 자리. 없으면 배열의 길이다. */
function firstAtLeast(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (sorted[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** `after` 보다 크고 `limit` 이하인 마지막 값 */
function lastBetween(
  sorted: readonly number[],
  after: number,
  limit: number,
): number | undefined {
  const value = sorted[firstAtLeast(sorted, limit + 1) - 1];
  return value !== undefined && value > after ? value : undefined;
}
