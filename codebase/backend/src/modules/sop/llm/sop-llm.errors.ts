/**
 * `LlmService.chat` 이 던진 에러를 SOP 제공자 에러 분류 일곱 가지로 나눈다.
 * 근거: NERV `CLE-SOP-TURN-LLM` 「제공자 에러」.
 *
 * LLM 계층은 에러 속성을 약속하지 않는다. 그래서 SDK 가 다는 `status` · `code` · `headers` 와 메시지로 짐작한다.
 * - 사용 한도(`quota`)와 호출 빈도 제한(`rate_limit`)은 상태 코드만으로 나눌 수 없어 코드 · 메시지로 가른다.
 *   Google 의 `RESOURCE_EXHAUSTED` 는 둘을 나누지 않아 `rate_limit` 으로 본다.
 * - 어디에도 맞지 않는 에러는 `unavailable` 로 본다. 스펙 표에 정한 곳이 없다.
 */
import { HttpException } from '@nestjs/common';
import { extractRetryAfterMs } from '../../../shared/utils/retry-after';
import type { SopLlmErrorKind } from '../runner/sop-runner.types';

export interface SopLlmErrorClass {
  kind: SopLlmErrorKind;
  /** 제공자가 준 HTTP 상태 코드. 없으면 undefined */
  status?: number;
  /** 제공자가 알린 대기 시간(Retry-After). 없으면 null */
  retryAfterMs: number | null;
}

/** 사용 한도 · 결제 문제. OpenAI `insufficient_quota`, Anthropic 잔액 부족(400) 등 */
const QUOTA_PATTERN =
  /insufficient_quota|exceeded your current quota|billing|credit balance|payment required/i;
const QUOTA_CODES = new Set([
  'insufficient_quota',
  'billing_hard_limit_reached',
]);

const RATE_LIMIT_PATTERN = /\b429\b|rate.?limit|too many requests/i;

/** `LlmService` 앱 시한(`withAbortTimeout`)과 SDK 요청 시한 */
const TIMEOUT_PATTERN = /timed?\s*out|timeout/i;
const TIMEOUT_NAMES = new Set(['TimeoutError', 'APIConnectionTimeoutError']);
const TIMEOUT_ERRNO = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT']);

const NETWORK_ERRNO = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'EHOSTUNREACH',
]);

/** SDK 가 키 없이 클라이언트를 만들 때 던지는 메시지 */
const MISSING_KEY_PATTERN = /api[_\s-]?key/i;

export function classifySopLlmError(err: unknown): SopLlmErrorClass {
  const status = httpStatus(err);
  const retryAfterMs = extractRetryAfterMs(err);
  const message = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : '';
  const code = errorCode(err);
  const of = (kind: SopLlmErrorKind): SopLlmErrorClass => ({
    kind,
    ...(status !== undefined ? { status } : {}),
    retryAfterMs,
  });

  if ((code && QUOTA_CODES.has(code)) || status === 402) return of('quota');
  if (
    status !== undefined &&
    status >= 400 &&
    status < 500 &&
    QUOTA_PATTERN.test(message)
  ) {
    return of('quota');
  }
  if (status === 429) return of('rate_limit');
  if (status === 401 || status === 403) return of('auth');
  if (status === 408) return of('timeout');
  // 409 는 모델 SDK 도 다시 보내는 일시 충돌이다
  if (status === 409 || (status !== undefined && status >= 500)) {
    return of('unavailable');
  }
  if (status !== undefined && status >= 400) return of('invalid_request');

  if (
    TIMEOUT_NAMES.has(name) ||
    (code !== undefined && TIMEOUT_ERRNO.has(code)) ||
    TIMEOUT_PATTERN.test(message)
  ) {
    return of('timeout');
  }
  if (code !== undefined && NETWORK_ERRNO.has(code)) return of('unavailable');
  if (RATE_LIMIT_PATTERN.test(message)) return of('rate_limit');
  if (MISSING_KEY_PATTERN.test(message)) return of('auth');
  return of('unavailable');
}

/** SDK `APIError` 는 `status`, axios 풍은 `response.status`, 일부 래퍼는 `statusCode`, Nest 예외는 `getStatus()` 다. */
function httpStatus(err: unknown): number | undefined {
  if (err instanceof HttpException) return err.getStatus();
  if (!err || typeof err !== 'object') return undefined;
  const e = err as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown } | null;
  };
  const raw =
    e.status ??
    e.statusCode ??
    (e.response && typeof e.response === 'object'
      ? e.response.status
      : undefined);
  return typeof raw === 'number' && Number.isInteger(raw) ? raw : undefined;
}

/** errno(`ECONNRESET`)나 제공자 에러 코드(`insufficient_quota`). `cause` 에 숨은 errno 도 본다(undici `fetch failed`). */
function errorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as { code?: unknown; cause?: unknown };
  if (typeof e.code === 'string') return e.code;
  if (e.cause && typeof e.cause === 'object') {
    const cause = (e.cause as { code?: unknown }).code;
    if (typeof cause === 'string') return cause;
  }
  return undefined;
}
