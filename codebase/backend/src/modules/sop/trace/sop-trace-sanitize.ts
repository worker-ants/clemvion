/**
 * 저장 전 추적 `data` 정리. 자격 증명을 가리고 문자열을 자른다.
 * 근거: NERV `CLE-SOP-EVAL-TRACE` 「id 만 담는 규칙」(2,000자 자르기 · `data.truncated[]`), Task `CLE-T-684HF0` 경계
 * 「이벤트에 비밀 값 · 자격 증명을 싣지 않는다」.
 *
 * 스펙은 발행 · 조회 때 자격 증명 마스킹을 건다. 저장 전에도 같은 함수(`deepRedactSecrets`)로 가려 DB 에 비밀 값이
 * 남지 않게 한다. 같은 마스킹을 두 번 걸어도 결과가 같아서 발행 · 조회에서 보이는 값은 달라지지 않는다.
 */
import { deepRedactSecrets } from '../../../shared/utils/sanitize-error-message';
import { SOP_TRACE_STRING_LIMIT } from './sop-trace-event.types';

/**
 * 가림 뒤 자르기를 건 새 `data` 를 돌려준다. 입력은 바꾸지 않는다.
 *
 * 가림을 먼저 건다. 먼저 자르면 비밀 값이 경계에서 잘려 가림 패턴에 걸리지 않을 수 있다.
 * 자른 문자열이 있으면 `truncated` 에 그 경로(`input.text`, `args.memo.value`, `calls[0].operation`)를 적는다.
 */
export function sanitizeSopTraceData(
  data: Record<string, unknown>,
): Record<string, unknown> {
  const redacted = deepRedactSecrets(data);
  const truncated: string[] = [];
  const out = truncateStrings(redacted, '', truncated);
  const record =
    out !== null && typeof out === 'object' && !Array.isArray(out)
      ? (out as Record<string, unknown>)
      : {};
  return truncated.length > 0 ? { ...record, truncated } : record;
}

function truncateStrings(
  value: unknown,
  path: string,
  truncated: string[],
): unknown {
  if (typeof value === 'string') {
    const cut = cutCodePoints(value, SOP_TRACE_STRING_LIMIT);
    if (cut !== null) truncated.push(path);
    return cut ?? value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      truncateStrings(item, `${path}[${index}]`, truncated),
    );
  }
  if (value === null || typeof value !== 'object') return value;
  // 일반 객체만 내려간다. Date 같은 객체는 JSON 직렬화에 맡긴다.
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = truncateStrings(item, path ? `${path}.${key}` : key, truncated);
  }
  return out;
}

/** 코드 포인트가 `limit` 개를 넘으면 앞 `limit` 개를 돌려준다. 넘지 않으면 null. 서로게이트 쌍을 가르지 않는다. */
function cutCodePoints(value: string, limit: number): string | null {
  // UTF-16 길이가 한도 이하면 코드 포인트 수도 한도 이하다.
  if (value.length <= limit) return null;
  let count = 0;
  let end = 0;
  for (const codePoint of value) {
    if (count === limit) return value.slice(0, end);
    count += 1;
    end += codePoint.length;
  }
  return null;
}
