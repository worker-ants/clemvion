/**
 * PostgreSQL `jsonb` 가 저장하지 못하는 글자(NUL 문자와 짝이 없는 서로게이트)를 다룬다. 편집자가 적은 시나리오 정의는
 * 그런 글자가 있으면 거절한다. 고객이 보낸 글과 모델이 만든 글은 거절할 수 없으므로 고쳐서 저장한다.
 */

/** `u` 플래그에서는 짝이 맞는 서로게이트가 한 글자로 읽혀 걸리지 않는다. */
const UNSTORABLE = /[\0\p{Surrogate}]/u;
const NUL = /\0/g;
const LONE_SURROGATE = /\p{Surrogate}/gu;

/** 그대로 저장할 수 있는 JSON 값인가. 키도 본다. */
export function isStorableJson(value: unknown): boolean {
  if (typeof value === 'string') return !UNSTORABLE.test(value);
  if (Array.isArray(value)) return value.every(isStorableJson);
  if (value === null || typeof value !== 'object') return true;
  return Object.entries(value).every(
    ([key, item]) => isStorableJson(key) && isStorableJson(item),
  );
}

/** NUL 문자는 지우고 짝이 없는 서로게이트는 대체 문자(U+FFFD)로 바꾼 사본을 돌려준다. */
export function toStorableJson(value: unknown): unknown {
  if (typeof value === 'string') return storableText(value);
  if (Array.isArray(value)) return value.map(toStorableJson);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      storableText(key),
      toStorableJson(item),
    ]),
  );
}

const storableText = (text: string): string =>
  text.replace(NUL, '').replace(LONE_SURROGATE, '\uFFFD');
