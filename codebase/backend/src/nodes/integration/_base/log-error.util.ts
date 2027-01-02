import { redactSecrets } from '../../../shared/utils/sanitize-error-message.js';
import { IntegrationError } from './integration-error.js';

/**
 * Sanitizes an arbitrary thrown value for recording in IntegrationUsageLog.
 * Prefers the structured `IntegrationError` code/message pair, otherwise
 * extracts a safe string from the error and masks credential-like tokens
 * so that pg / nodemailer messages don't leak secrets
 * into activity logs.
 */
export function toLogError(err: unknown): {
  code: string;
  message: string;
} {
  if (err instanceof IntegrationError) {
    return { code: err.code, message: sanitizeMessage(err.message) };
  }

  return {
    code: 'INTEGRATION_CALL_FAILED',
    message: sanitizeMessage(err instanceof Error ? err.message : String(err)),
  };
}

/** 공용 마스킹({@link redactSecrets})에 더해 가리는 모양. */
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  // password=..., pwd=..., secret=..., token=..., api_key=..., apikey=...
  [/((?:password|pwd|secret|token|api[_-]?key)=)[^&\s"']+/gi, '$1***'],
  // Bearer / Basic Authorization header fragments
  [/(Bearer|Basic)\s+[A-Za-z0-9+/=._-]{8,}/g, '$1 ***'],
  // Long opaque hex/base64-ish blobs (24+ chars)
  [/(?<![A-Za-z0-9+/=._-])[A-Za-z0-9+/=]{32,}(?![A-Za-z0-9+/=])/g, '***'],
];

/**
 * 오류 문구에서 자격 증명 꼴의 값을 `***` 로 가린다. 공용 마스킹을 먼저 거치고 남은 모양을 {@link SECRET_PATTERNS} 로
 * 가린다. 길이는 자르지 않는다. 자르는 쪽은 이 함수를 거친 값을 자른다.
 */
export function sanitizeMessage(input: string): string {
  let out = redactSecrets(input);
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}
