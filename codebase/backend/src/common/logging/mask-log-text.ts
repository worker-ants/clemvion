import { maskEmail } from '../../shared/utils/mask-email';
import {
  isCredentialKeyName,
  redactSecrets,
  VALUE_MASK_MARKER,
} from '../../shared/utils/sanitize-error-message';

// 근거: [로깅과 헬스 체크 「로그 마스킹」](CLE-OBS-LOGGING#로그-마스킹)

/** 로그 문자열 하나의 최대 길이. */
export const MAX_LOG_TEXT_LENGTH = 16_384;

/**
 * 긴 문자열은 {@link MAX_LOG_TEXT_LENGTH} 보다 이만큼 더 읽어 가린 다음 자른다. 마스킹 비용이
 * 길이에 따라 커져서 전체를 읽지는 않는다. 공용 패턴의 가장 긴 상한(`HEADER_VALUE_ERROR_MAX_LEN`)보다 크다.
 */
export const LOG_TEXT_MASK_MARGIN = 4_096;

/** 문자열 하나에서 읽는 최대 길이. */
export const MAX_MASKED_TEXT_LENGTH =
  MAX_LOG_TEXT_LENGTH + LOG_TEXT_MASK_MARGIN;

/** `util.inspect` 가 찍은 객체의 자격 증명 필드(`password: 'x'`). 공용 패턴은 작은따옴표 값을 보지 않는다. */
const INSPECTED_CREDENTIAL_PATTERN =
  /(?<![A-Za-z0-9_-])('?)([A-Za-z0-9_-]+)\1: '(?:[^'\\]|\\.)*'/g;

/** 앞 글자를 막아 둔 것은 한 덩어리를 여러 번 훑지 않기 위해서다. */
const EMAIL_PATTERN =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** 키 · 구분자 · 여는 따옴표. */
const QUOTED_FIELD_OPEN =
  /(?<![A-Za-z0-9_-])(["'`]?)([A-Za-z0-9_-]+)\1\s*[:=]\s*(["'`])/g;

/** 여는 따옴표 뒤에서 짝이 되는 닫는 따옴표까지. */
const QUOTED_VALUE_REST: Record<string, RegExp> = {
  '"': /(?:[^"\\]|\\.)*"/y,
  "'": /(?:[^'\\]|\\.)*'/y,
  '`': /(?:[^`\\]|\\.)*`/y,
};

/** 읽은 범위 안에서 닫히지 않은 자격 증명 따옴표 값은 끝까지 가린다. */
function maskUnclosedCredential(text: string): string {
  const open = new RegExp(QUOTED_FIELD_OPEN.source, 'g');
  for (let m = open.exec(text); m !== null; m = open.exec(text)) {
    const [, , key, quote] = m;
    if (!isCredentialKeyName(key)) continue;
    const rest = QUOTED_VALUE_REST[quote];
    rest.lastIndex = open.lastIndex;
    if (!rest.test(text)) {
      return `${text.slice(0, open.lastIndex)}${VALUE_MASK_MARKER}`;
    }
    open.lastIndex = rest.lastIndex;
  }
  return text;
}

function maskPatterns(text: string): string {
  // `inspect` 모양을 먼저 가린다. 공용 패턴이 키를 먼저 지우면 값만 남는다.
  const fieldsMasked = text.replace(
    INSPECTED_CREDENTIAL_PATTERN,
    (matched: string, quote: string, key: string) =>
      isCredentialKeyName(key)
        ? `${quote}${key}${quote}: '${VALUE_MASK_MARKER}'`
        : matched,
  );
  return redactSecrets(fieldsMasked).replace(EMAIL_PATTERN, maskEmail);
}

/**
 * 로그에 남길 문자열에서 자격 증명과 이메일을 가린다. 원문이 {@link MAX_LOG_TEXT_LENGTH} 를 넘으면
 * 가린 뒤에 자르고 남기지 않은 글자 수를 적는다.
 */
export function maskLogText(raw: string): string {
  if (raw.length <= MAX_LOG_TEXT_LENGTH) return maskPatterns(raw);

  const head = raw.slice(0, MAX_MASKED_TEXT_LENGTH);
  const unread = raw.length - head.length;
  const closed = unread > 0 ? maskUnclosedCredential(head) : head;
  const masked = maskPatterns(closed);
  // 일부만 읽었으면 읽은 범위의 끝에는 패턴이 알아보지 못한 조각이 있을 수 있다. 앞에서 많이
  // 가려 결과가 짧아졌더라도 그 끝부분은 남기지 않는다. 끝을 표식으로 바꿨으면 조각이 없다.
  const tailMayLeak = unread > 0 && closed === head;
  const safeLength = tailMayLeak
    ? Math.max(0, masked.length - LOG_TEXT_MASK_MARGIN)
    : masked.length;
  const kept = masked.slice(0, Math.min(MAX_LOG_TEXT_LENGTH, safeLength));
  const dropped = masked.length - kept.length + unread;
  return dropped === 0 ? kept : `${kept}…(+${dropped} chars truncated)`;
}
