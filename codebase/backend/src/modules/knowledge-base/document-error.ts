import { extractRetryAfterMs } from '../../shared/utils/retry-after';
import { sanitizeLlmErrorMessage } from '../llm/utils/sanitize-error.util';
import { isRetryableLlmError } from './utils/retry-with-backoff.util';

/**
 * 문서 처리에 실패했을 때 저장하고 화면에 내는 문구(NERV `CLE-KB-EMBED-REPROC` 「실패 문구」).
 *
 * 화면은 이 영문을 통째로 찾아 번역한다. 문구를 바꾸면 프런트엔드의 `DOCUMENT_ERROR_KO` 도 함께 바꾼다.
 */
export const DOCUMENT_ERROR_MESSAGES = {
  password:
    'This PDF is password-protected. Remove the password and upload it again.',
  corrupt: 'This PDF could not be read. The file may be damaged.',
  too_many_pages:
    'This PDF has more than 2,000 pages. Split it into smaller files and upload them again.',
  timeout:
    'This PDF took too long to read. Split it into smaller files and upload them again.',
  memory:
    'This PDF needs too much memory to read. Split it into smaller files and upload them again.',
  dimension_mismatch:
    'The embedding size does not match this knowledge base. Re-embed the whole knowledge base.',
  empty_vector:
    'The embedding model returned an empty vector. Check the model settings.',
  recovered: 'Recovered from stuck processing state at boot',
  other:
    'Document processing failed. Try again later or check the model settings.',
} as const;

export type DocumentErrorKind = Exclude<
  keyof typeof DOCUMENT_ERROR_MESSAGES,
  'recovered' | 'other'
>;

/**
 * 원인을 아는 처리 실패. 다시 해도 결과가 같아서 재시도하지 않는다. 화면에는 `kind` 의 문구가 나가고 `message` 는
 * 로그에만 남는다.
 */
export class DocumentError extends Error {
  constructor(
    readonly kind: DocumentErrorKind,
    detail: string,
  ) {
    super(detail);
    this.name = 'DocumentError';
  }
}

/**
 * 모델 설정을 찾거나 모델을 부르다 난 에러. 원래 문구를 그대로 두어 재시도 판정과 로그가 달라지지 않는다. 모델 SDK 의
 * 에러는 응답 헤더와 본문을 속성으로 들고 있어서 `cause` 로 붙이지 않는다(NERV `CLE-OBS-LOGGING` 의 부착 기준 C2).
 * 다시 부를지 정하는 상태 코드와 대기 시간만 숫자로 옮긴다.
 */
class ModelCallError extends Error {
  readonly retryAfterMs: number;
  readonly status?: number;

  constructor(err: unknown) {
    super(err instanceof Error ? err.message : String(err));
    this.name = 'ModelCallError';
    this.retryAfterMs = extractRetryAfterMs(err) ?? 0;
    const status = (err as { status?: unknown } | null | undefined)?.status;
    if (typeof status === 'number') this.status = status;
  }
}

/** 모델이 끝까지 내지 못한 답. 일부만 저장하지 않고 일시 실패처럼 다시 부른다. */
export class IncompleteModelReplyError extends Error {
  constructor(finishReason: string) {
    super(`Model reply ended early (finish reason: ${finishReason})`);
    this.name = 'IncompleteModelReplyError';
  }
}

/**
 * 모델 호출에서 난 에러를 표시해 둔다. LLM 서비스의 고정 문구는 모델을 부르다 난 에러에만 맞다. 파일 저장소가 준 403 을
 * 「API 키 권한을 확인하세요」로 알리지 않으려면 어디서 난 에러인지 알아야 한다.
 */
export async function modelCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    throw new ModelCallError(err);
  }
}

/** 어느 갈래에도 들지 않을 때 LLM 서비스가 쓰는 문구. 연결 테스트에 맞춘 말이라 문서 처리에는 쓰지 않는다. */
const UNKNOWN_MODEL_ERROR = sanitizeLlmErrorMessage('');

/** 저장하고 화면에 낼 문구. 파서나 모델 프로바이더의 원문은 담지 않는다. */
export function documentErrorMessage(err: unknown): string {
  if (err instanceof DocumentError) return DOCUMENT_ERROR_MESSAGES[err.kind];
  if (err instanceof ModelCallError) {
    const message = sanitizeLlmErrorMessage(err.message);
    if (message !== UNKNOWN_MODEL_ERROR) return message;
  }
  return DOCUMENT_ERROR_MESSAGES.other;
}

export function isRetryableDocumentError(err: Error): boolean {
  if (err instanceof IncompleteModelReplyError) return true;
  return !(err instanceof DocumentError) && isRetryableLlmError(err);
}

/** 프로바이더가 더 긴 시간을 알려도 이보다 오래 기다리지 않는다. LLM 서비스의 상한과 같다. */
const RETRY_AFTER_MAX_MS = 60_000;

/** 다시 부르기 전에 기다려야 하는 시간(ms). 프로바이더가 `Retry-After` 로 알린 값이고 없으면 0 이다. */
export function documentRetryAfterMs(err: Error): number {
  return err instanceof ModelCallError
    ? Math.min(err.retryAfterMs, RETRY_AFTER_MAX_MS)
    : 0;
}
