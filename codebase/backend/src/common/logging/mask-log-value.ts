import { inspect, types } from 'node:util';

import {
  isCredentialKeyName,
  VALUE_MASK_MARKER,
} from '../../shared/utils/sanitize-error-message';
import { maskLogText } from './mask-log-text';

// 근거: [로깅과 헬스 체크 「로그 마스킹」](CLE-OBS-LOGGING#로그-마스킹)

/** 이 깊이를 넘는 객체는 내려가지 않고 표식으로 바꾼다. 텍스트 형식의 `inspect` 깊이(5)보다 크다. */
export const MAX_LOG_VALUE_DEPTH = 8;

const DEPTH_EXCEEDED = '[Truncated]';

/** `inspect` 는 배열을 이 개수까지만 찍는다. 나머지는 옮기지 않는다(개수는 그대로 남는다). */
const PRINTED_ARRAY_ITEMS = 100;

/**
 * 이름이 자격 증명인 필드라서 값을 통째로 가려야 하는가. 두 형식이 같은 판정을 쓴다.
 * 비었거나 참 · 거짓 · 숫자인 값은 그대로 둔다.
 */
export function isMaskedLogEntry(key: string, value: unknown): boolean {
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
 * 값을 읽다가 예외가 나면 가리지 못한 값을 남기지 않고 표식을 돌려준다.
 */
export function maskLogValue(value: unknown): unknown {
  try {
    return copy(value, 0, new Map());
  } catch {
    return VALUE_MASK_MARKER;
  }
}

function copy(
  value: unknown,
  depth: number,
  copies: Map<object, unknown>,
): unknown {
  if (typeof value === 'string') return maskLogText(value);
  if (typeof value !== 'object' || value === null) return value;
  // 순환 참조와 같은 객체를 여러 번 가리키는 구조는 사본에서도 같은 모양이 된다.
  const known = copies.get(value);
  if (known !== undefined) return known;
  if (keepsAsIs(value)) return value;
  if (depth >= MAX_LOG_VALUE_DEPTH) return DEPTH_EXCEEDED;

  const entry = (key: unknown, item: unknown): unknown =>
    typeof key === 'string' && isMaskedLogEntry(key, item)
      ? VALUE_MASK_MARKER
      : copy(item, depth + 1, copies);

  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    copies.set(value, out);
    for (const [key, item] of value) out.set(key, entry(key, item));
    return out;
  }
  if (value instanceof Set) {
    const out = new Set<unknown>();
    copies.set(value, out);
    for (const item of value) out.add(copy(item, depth + 1, copies));
    return out;
  }
  if (Array.isArray(value)) {
    const out = new Array<unknown>(value.length);
    copies.set(value, out);
    const printed = Math.min(value.length, PRINTED_ARRAY_ITEMS);
    for (let i = 0; i < printed; i++) {
      out[i] = copy(value[i], depth + 1, copies);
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
