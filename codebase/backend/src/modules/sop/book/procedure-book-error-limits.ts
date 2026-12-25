/**
 * 정의 형식 에러의 한도. 근거: NERV `CLE-SOP-BOOK-UI-API` 「정의 형식 에러의 한도」.
 *
 * 응답에 싣는 양만 줄인다. 정의가 형식에 맞는지 판정하는 기준은 한도와 무관하다.
 */

/** 싣는 에러 수 */
export const MAX_DEFINITION_ERRORS = 200;

/** 문장에 끼우는 문자열 하나의 글자 수 */
export const MAX_ERROR_VALUE_LENGTH = 300;

/** `path` 의 글자 수 */
export const MAX_ERROR_PATH_LENGTH = 1_000;

/** `errors` 배열을 JSON 으로 적었을 때의 바이트 수 */
export const MAX_ERRORS_BYTES = 900_000;

const ELLIPSIS = '…';

/** `max` 글자를 넘으면 앞부분만 남기고 끝에 줄임표를 붙인다. 줄임표까지 `max` 글자 이하다. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  // 두 글자(서로게이트 쌍)로 적는 문자를 반으로 자르지 않는다.
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end) + ELLIPSIS;
}

/** 앞에서부터 한도까지만 만들어 담고 나머지는 세기만 하는 에러 목록 */
export class LimitedErrors<T> {
  readonly items: T[] = [];
  private count = 0;

  /** 찾은 에러의 수. 담지 않은 것도 센다. */
  get total(): number {
    return this.count;
  }

  /** 한도보다 많이 찾았는가. 중간에 멈출 수 있는 검사는 이때 멈춘다. */
  get isOver(): boolean {
    return this.count > MAX_DEFINITION_ERRORS;
  }

  /** 에러 하나를 센다. `create` 는 담을 자리가 있을 때만 부른다. */
  add(create: () => T): void {
    this.count += 1;
    if (this.items.length < MAX_DEFINITION_ERRORS) this.items.push(create());
  }
}

/** 전체를 JSON 으로 적은 크기가 {@link MAX_ERRORS_BYTES} 를 넘기 전까지의 앞 항목들 */
export function withinErrorBytes<T>(items: readonly T[]): T[] {
  let bytes = 1; // 여는 대괄호. 항목마다 뒤의 쉼표나 닫는 대괄호까지 센다.
  const end = items.findIndex((item) => {
    bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    return bytes > MAX_ERRORS_BYTES;
  });
  return end < 0 ? [...items] : items.slice(0, end);
}
