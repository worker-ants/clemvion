import { createHash } from 'node:crypto';

/** 저장하는 범위 키의 최대 길이. 넘으면 앞부분과 해시로 줄인다. */
export const MEMORY_SCOPE_KEY_MAX_LENGTH = 512;

/** 키에서 지우는 문자. 제어 문자와 짝이 없는 서로게이트다. 서로게이트 반쪽이 든 문자열은 `jsonb` 컬럼에 저장되지 않는다. */
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]|\p{Surrogate}/gu;

/**
 * 평가한 `memoryKey` 에서 메모리 범위 키를 만든다(CLE-AI-MEMORY 「메모리 범위 키」). 범위 키로 쓸 값이 없으면 `null` 이고
 * 부르는 쪽은 실행 ID 로 범위를 좁힌다.
 *
 * 설정 값 전체가 표현식이면 평가한 값의 타입이 그대로 온다. 안전한 정수는 문자열로 바꿔 쓴다. 0 · 불리언 · 객체 · 배열은 고객을
 * 가려내는 값이 아니어서 쓰지 않는다. 문자열로 바꾸면 서로 다른 고객이 `[object Object]` 나 `true` 한 범위를 함께 쓰게 된다.
 * 안전한 정수를 벗어난 숫자도 쓰지 않는다. 2^53 을 넘는 번호는 이미 반올림되어 다른 고객의 번호와 같아졌을 수 있다.
 *
 * {@link UNSAFE_CHARACTERS} 를 지우고 앞뒤 공백을 뗀 뒤 {@link MEMORY_SCOPE_KEY_MAX_LENGTH} 자를 넘으면 줄인다. 같은 입력은
 * 늘 같은 키가 되고 이미 만든 키를 다시 넣어도 바뀌지 않는다. 그래서 재개 체크포인트에는 이 값을 저장한다.
 */
export function memoryScopeKeyOf(memoryKey: unknown): string | null {
  let text = '';
  if (typeof memoryKey === 'string') {
    text = memoryKey;
  } else if (Number.isSafeInteger(memoryKey) && memoryKey !== 0) {
    text = String(memoryKey);
  }
  const cleaned = text.replace(UNSAFE_CHARACTERS, '').trim();
  if (cleaned === '') return null;
  if (cleaned.length <= MEMORY_SCOPE_KEY_MAX_LENGTH) return cleaned;
  const hash = createHash('sha256').update(cleaned).digest('hex');
  const prefixLength = MEMORY_SCOPE_KEY_MAX_LENGTH - hash.length - 1;
  // 이모지처럼 두 자리를 쓰는 문자의 가운데를 자르면 반쪽이 남는다.
  const prefix = cleaned.slice(0, prefixLength).replace(UNSAFE_CHARACTERS, '');
  return `${prefix}:${hash}`;
}
