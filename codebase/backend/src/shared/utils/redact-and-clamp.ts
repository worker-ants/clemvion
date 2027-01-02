import { redactSecrets } from './sanitize-error-message';

/** 마스킹에 넘기는 원문의 최대 길이(글자). 마스킹은 동기로 돌아서 외부가 정하는 길이를 그대로 넘기지 않는다. */
export const REDACT_INPUT_MAX_LEN = 65_536;

/**
 * 외부가 준 문구에서 자격 증명 꼴의 값을 가린 뒤 `maxLen` 글자로 자른다. 먼저 자르면 경계에 걸린 값이 마스킹 패턴에
 * 맞지 않게 되므로 이 순서를 지킨다.
 *
 * 원문이 {@link REDACT_INPUT_MAX_LEN} 을 넘으면 앞부분만 본다. 그 경계에 걸린 값도 남기지 않는다.
 * - 마지막 공백 뒤의 조각은 버린다. 공백이 없으면 전체를 버리고 빈 문자열을 돌려준다.
 * - 공백이 든 따옴표 값은 닫는 따옴표를 붙여서 마스킹한다.
 */
export function redactAndClamp(raw: string, maxLen: number): string {
  if (raw.length <= REDACT_INPUT_MAX_LEN) {
    return redactSecrets(raw).slice(0, maxLen);
  }
  const head = raw.slice(0, lastWhitespaceBefore(raw, REDACT_INPUT_MAX_LEN));
  if (head === '') return '';
  const masked = redactSecrets(`${head}"`);
  return (masked.endsWith('"') ? masked.slice(0, -1) : masked).slice(0, maxLen);
}

/** `limit` 이하에서 가장 뒤에 있는 공백의 위치. 없으면 0. */
function lastWhitespaceBefore(text: string, limit: number): number {
  for (let at = limit; at > 0; at--) {
    if (/\s/.test(text[at])) return at;
  }
  return 0;
}
