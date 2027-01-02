import { inspect, types } from 'node:util';

import {
  isCredentialKeyName,
  VALUE_MASK_MARKER,
} from '../../shared/utils/sanitize-error-message';
import { MAX_MASKED_TEXT_LENGTH, maskLogText } from './mask-log-text';

// 서버 로그에 싣는 값을 가린다. 실행 기록에 저장하는 변수 값은 `nodes/logic/_shared/value-masking.util.ts` 의
// `maskValueForLog` 가 맡는다.
// 근거: [로깅과 헬스 체크 「로그 마스킹」](CLE-OBS-LOGGING#로그-마스킹)

/** 이 깊이를 넘는 객체는 내려가지 않고 표식으로 바꾼다. 텍스트 형식의 `inspect` 깊이(5)보다 크다. */
export const MAX_LOG_VALUE_DEPTH = 8;

const TRUNCATED = '[Truncated]';

/**
 * `inspect` 는 배열 · Map · Set 을 이 개수까지만 찍는다. 나머지는 옮기지 않는다. JSON 형식의 배열과 객체에도
 * 같은 개수를 쓴다.
 */
export const PRINTED_ITEMS = 100;

/**
 * {@link LogMaskBudget} 하나로 읽을 수 있는 글자 수. 마스킹은 동기로 돌아서 큰 값이 이벤트 루프를 막지 않게
 * 한다.
 */
export const LOG_MASK_BUDGET_CHARS = 262_144;

/** 길이와 상관없이 값마다 드는 비용을 글자 수로 센 것. 짧은 값이 아주 많은 객체도 한도에 걸린다. */
const ITEM_COST = 100;

/**
 * 가리면서 읽을 수 있는 양. JSON 형식은 로그 한 줄에, 텍스트 형식은 값 하나에 하나씩 쓴다. 다 쓰면 그 뒤의 값은
 * 읽지 않는다.
 */
export class LogMaskBudget {
  private remaining = LOG_MASK_BUDGET_CHARS;

  /**
   * 앞쪽만 남긴 사본과 그 원본의 짝. Nest 는 같은 객체를 다시 만나는지로 순환 참조를 찾으므로 원본이 같으면 사본도
   * 같아야 한다.
   */
  readonly shortenedCopies = new WeakMap<object, object>();

  get exhausted(): boolean {
    return this.remaining < 0;
  }

  /** 읽을 글자 수를 센다. 읽어도 되면 `true`. */
  chargeText(length: number): boolean {
    if (!this.exhausted) this.remaining -= length;
    return !this.exhausted;
  }

  /**
   * 항목 수를 센다. 텍스트 형식은 값을 만날 때마다 하나씩, JSON 형식은 묶음을 열 때 안쪽 항목을 한꺼번에 센다. 한
   * 항목을 두 번 세지 않는다.
   */
  chargeItems(count: number): boolean {
    return this.chargeText(count * ITEM_COST);
  }
}

/**
 * 직렬화 도중에 만난 값 하나를 가린다. 한도를 넘었으면 읽지 않고 표식으로 바꾼다. 큰 배열과 객체는 직렬화가
 * 안쪽을 돌기 전에 앞쪽 항목만 남긴다.
 *
 * 배열과 객체는 안쪽 항목의 비용을 미리 센다. 안쪽을 돌면서 세면 한도를 넘긴 뒤에도 이미 연 묶음마다 남은 항목
 * 수만큼 표식이 남아서, 깊게 중첩된 값의 로그 한 줄이 한도보다 훨씬 커진다.
 */
export function maskLogEntry(
  key: string,
  value: unknown,
  budget: LogMaskBudget,
): unknown {
  if (budget.exhausted) return TRUNCATED;
  if (isMaskedLogEntry(key, value)) return VALUE_MASK_MARKER;
  if (typeof value === 'object' && value !== null) {
    const shortened = budget.shortenedCopies.get(value);
    if (shortened) {
      // 직렬화가 같은 사본의 안쪽을 다시 돌므로 항목도 다시 센다.
      return budget.chargeItems(PRINTED_ITEMS) ? shortened : TRUNCATED;
    }
    return limitEntries(value, budget);
  }
  if (!budget.chargeText(readLength(value))) return TRUNCATED;
  return typeof value === 'string' ? maskLogText(value) : value;
}

/**
 * 배열 · 객체의 안쪽 항목을 미리 세고 한도를 넘으면 표식을 돌려준다. 항목이 {@link PRINTED_ITEMS} 개를 넘으면
 * 앞쪽만 담은 사본으로 바꾸고 그 사본을 `budget` 에 적어 둔다.
 */
function limitEntries(
  value: object,
  budget: LogMaskBudget,
): object | typeof TRUNCATED {
  const isArray = Array.isArray(value);
  const keys = isArray ? [] : Object.keys(value);
  const size = isArray ? value.length : keys.length;
  const kept = copiedCount(size);
  if (!budget.chargeItems(Math.min(size, PRINTED_ITEMS))) return TRUNCATED;
  if (kept === size) return value;
  const source = value as Record<string, unknown>;
  const shortened = isArray
    ? [
        ...(value as unknown[]).slice(0, kept),
        `${TRUNCATED} ${omittedNote(size - kept)}`,
      ]
    : Object.fromEntries([
        ...keys.slice(0, kept).map((key) => [key, source[key]] as const),
        [TRUNCATED, omittedNote(size - kept)],
      ]);
  budget.shortenedCopies.set(value, shortened);
  return shortened;
}

function omittedNote(count: number): string {
  return `${count} more items`;
}

function readLength(value: unknown): number {
  return typeof value === 'string'
    ? Math.min(value.length, MAX_MASKED_TEXT_LENGTH)
    : 0;
}

/**
 * 이름이 자격 증명인 필드라서 값을 통째로 가려야 하는가. 두 형식이 같은 판정을 쓴다.
 * `null` · `undefined` · 참 · 거짓 · 숫자는 그대로 둔다.
 */
function isMaskedLogEntry(key: string, value: unknown): boolean {
  if (!isCredentialKeyName(key)) return false;
  return (
    typeof value === 'string' ||
    typeof value === 'bigint' ||
    (typeof value === 'object' && value !== null)
  );
}

/**
 * 직렬화하기 전의 값에서 자격 증명과 이메일을 가린 **사본**을 만든다. 원본은 바꾸지 않는다.
 *
 * 사본은 프로토타입과 속성 모양을 이어받아 `inspect` 가 원본과 같은 모양으로 찍는다. 내용을 내부
 * 슬롯에 두는 값(Buffer · Date 등)과 자체 `inspect` 를 가진 값은 그대로 돌려준다. 그런 값이 찍힌
 * 글자는 로거가 {@link maskLogText} 로 한 번 더 가린다.
 *
 * 값을 읽다가 예외가 나면 가리지 못한 값을 남기지 않고 표식을 돌려준다. 읽는 양에는 한도가 있다
 * ({@link LogMaskBudget}).
 */
export function maskLogValue(
  value: unknown,
  budget = new LogMaskBudget(),
): unknown {
  try {
    return copy(value, 0, { copies: new Map(), budget });
  } catch {
    return VALUE_MASK_MARKER;
  }
}

interface CopyState {
  /** 원본과 사본의 짝. */
  copies: Map<object, unknown>;
  budget: LogMaskBudget;
}

function copy(value: unknown, depth: number, state: CopyState): unknown {
  const { copies, budget } = state;
  if (!budget.chargeItems(1) || !budget.chargeText(readLength(value))) {
    return TRUNCATED;
  }
  if (typeof value === 'string') return maskLogText(value);
  if (typeof value !== 'object' || value === null) return value;
  // 순환 참조와 같은 객체를 여러 번 가리키는 구조는 사본에서도 같은 모양이 된다.
  const known = copies.get(value);
  if (known !== undefined) return known;
  if (keepsAsIs(value)) return value;
  if (depth >= MAX_LOG_VALUE_DEPTH) return TRUNCATED;

  const entry = (key: unknown, item: unknown): unknown =>
    typeof key === 'string' && isMaskedLogEntry(key, item)
      ? VALUE_MASK_MARKER
      : copy(item, depth + 1, state);

  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    copies.set(value, out);
    const copied = copiedCount(value.size);
    for (const [key, item] of take(value, copied)) {
      out.set(key, entry(key, item));
    }
    if (copied < value.size) {
      out.set(TRUNCATED, omittedNote(value.size - copied));
    }
    return out;
  }
  if (value instanceof Set) {
    const out = new Set<unknown>();
    copies.set(value, out);
    const copied = copiedCount(value.size);
    for (const item of take(value, copied)) {
      out.add(copy(item, depth + 1, state));
    }
    if (copied < value.size) {
      out.add(`${TRUNCATED} ${omittedNote(value.size - copied)}`);
    }
    return out;
  }
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    copies.set(value, out);
    // 길이를 원본과 맞추면 나머지 개수는 `inspect` 가 적는다.
    const printed = Math.min(value.length, PRINTED_ITEMS);
    for (let i = 0; i < printed && !budget.exhausted; i++) {
      out[i] = copy(value[i], depth + 1, state);
    }
    return out;
  }

  const isError = value instanceof Error;
  const prototype = Object.getPrototypeOf(value) as object;
  // `inspect` 는 진짜 Error 객체만 메시지 · stack 모양으로 찍는다.
  const out = (
    isError
      ? Object.setPrototypeOf(new Error(), prototype)
      : Object.create(prototype)
  ) as object;
  copies.set(value, out);
  for (const key of Reflect.ownKeys(value)) {
    if (budget.exhausted) break;
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    // V8 의 `stack` 접근자는 원본에서만 읽힌다.
    const readFromSource = isError && key === 'stack';
    if (!readFromSource && !('value' in descriptor)) {
      Object.defineProperty(out, key, descriptor);
      continue;
    }
    const item: unknown = readFromSource ? value.stack : descriptor.value;
    Object.defineProperty(out, key, {
      value: entry(key, item),
      enumerable: descriptor.enumerable,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/** 옮길 항목의 개수. 넘치면 한 자리를 나머지 개수를 적는 데 쓴다. */
function copiedCount(size: number): number {
  return size > PRINTED_ITEMS ? PRINTED_ITEMS - 1 : size;
}

function* take<T>(items: Iterable<T>, count: number): Generator<T> {
  let taken = 0;
  for (const item of items) {
    if (taken++ >= count) return;
    yield item;
  }
}

/** 사본을 만들면 모양이 깨지는 값. */
function keepsAsIs(value: object): boolean {
  return (
    ArrayBuffer.isView(value) ||
    types.isAnyArrayBuffer(value) ||
    types.isDate(value) ||
    types.isRegExp(value) ||
    types.isPromise(value) ||
    types.isBoxedPrimitive(value) ||
    value instanceof WeakMap ||
    value instanceof WeakSet ||
    value instanceof DOMException ||
    typeof (value as { [inspect.custom]?: unknown })[inspect.custom] ===
      'function'
  );
}
