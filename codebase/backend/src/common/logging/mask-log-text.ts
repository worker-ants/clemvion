import { maskEmail } from '../../shared/utils/mask-email';
import {
  isCredentialKeyName,
  redactSecrets,
  VALUE_MASK_MARKER,
} from '../../shared/utils/sanitize-error-message';

// 근거: [로깅과 헬스 체크 「로그 마스킹」](CLE-OBS-LOGGING#로그-마스킹)

/**
 * 로그 문자열 하나의 최대 길이. 마스킹 정규식의 시간이 길이의 제곱으로 늘 수 있는 입력이 있어 먼저 자른다.
 */
export const MAX_LOG_TEXT_LENGTH = 16_384;

/** `util.inspect` 가 찍은 객체의 자격 증명 필드(`password: 'x'`). 공용 패턴은 작은따옴표 값을 보지 않는다. */
const INSPECTED_CREDENTIAL_PATTERN =
  /(?<![A-Za-z0-9_-])('?)([A-Za-z0-9_-]+)\1: '(?:[^'\\]|\\.)*'/g;

/** 앞 글자를 막아 둔 것은 한 덩어리를 여러 번 훑지 않기 위해서다. */
const EMAIL_PATTERN =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** 로그에 남길 문자열에서 자격 증명과 이메일을 가린다. 너무 길면 자르고 몇 자를 잘랐는지 적는다. */
export function maskLogText(raw: string): string {
  const text =
    raw.length > MAX_LOG_TEXT_LENGTH
      ? `${raw.slice(0, MAX_LOG_TEXT_LENGTH)}…(+${raw.length - MAX_LOG_TEXT_LENGTH} chars truncated)`
      : raw;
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
