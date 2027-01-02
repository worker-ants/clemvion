import { inspect, types } from 'node:util';

import {
  isCredentialKeyName,
  VALUE_MASK_MARKER,
} from '../../shared/utils/sanitize-error-message';
import { MAX_MASKED_TEXT_LENGTH, maskLogText } from './mask-log-text';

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

  get exhausted(): boolean {
    return this.remaining < 0;
  }

  /** 값 하나를 읽어도 되면 `true`. */
  spend(length: number): boolean {
    if (!this.exhausted) this.remaining -= length + ITEM_COST;
    return !this.exhausted;
  }
}

/**
 * 직렬화 도중에 만난 값 하나를 가린다. 한도를 넘었으면 읽지 않고 표식으로 바꾼다. 큰 배열과 객체는 직렬화가
 * 안쪽을 돌기 전에 앞쪽 항목만 남긴다.
 */
export function maskLogEntry(
  key: string,
  value: unknown,
  budget: LogMaskBudget,
): unknown {
  if (!budget.spend(readLength(value))) return TRUNCATED;
  if (isMaskedLogEntry(key, value)) return VALUE_MASK_MARKER;
  if (typeof value === 'string') return maskLogText(value);
  return typeof value === 'object' && value !== null
    ? firstEntries(value)
    : value;
}

/** 항목이 {@link PRINTED_ITEMS} 개를 넘는 배열 · 객체는 앞쪽만 담은 새 값으로 바꾼다. */
function firstEntries(value: object): object {
  const isArray = Array.isArray(value);
  const keys = isArray ? [] : Object.keys(value);
  const size = isArray ? value.length : keys.length;
  const kept = copiedCount(size);
  if (kept === size) return value;
  const omitted = `${size - kept} more items`;
  if (isArray) {
    return [...(value as unknown[]).slice(0, kept), `${TRUNCATED} ${omitted}`];
  }
  const source = value as Record<string, unknown>;
  return Object.fromEntries([
    ...keys.slice(0, kept).map((key) => [key, source[key]] as const),
    [TRUNCATED, omitted],
  ]);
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
  if (!budget.spend(readLength(value))) return TRUNCATED;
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
      out.set(TRUNCATED, `${value.size - copied} more items`);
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
      out.add(`${TRUNCATED} ${value.size - copied} more items`);
    }
    return out;
  }
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    copies.set(value, out);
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
