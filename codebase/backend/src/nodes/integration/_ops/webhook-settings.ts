import { IntegrationError } from '../_base/integration-error.js';

/**
 * 웹훅 통합(`service_type=webhook`)의 자격 증명 읽기([CLE-NODE-INT-COMMON-OPS-MSG] 「요청 만들기」). 발송과 연결 테스트가 함께
 * 써서 여기서 거르는 값은 두 곳에서 똑같이 걸린다. `Headers` 는 받고 `fetch` 가 거절하는 기본 헤더(제어 문자가 든 값,
 * `Transfer-Encoding` 등)는 거르지 못해 보낼 때 실패한다. 문구에는 URL 과 헤더 값을 싣지 않는다.
 */

const WEBHOOK_METHODS = new Set(['POST', 'PUT', 'PATCH']);
export const DEFAULT_WEBHOOK_METHOD = 'POST';
const DEFAULT_SIGNATURE_HEADER = 'X-Signature';
export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
/** 발송이 직접 정하는 헤더. 서명 헤더의 이름으로 쓸 수 없다. */
const RESERVED_HEADERS = ['content-type', IDEMPOTENCY_HEADER.toLowerCase()];

/** 저장된 값의 모양은 믿지 않는다. 보내기 전에 확인한다. */
export interface WebhookCredentials {
  url?: unknown;
  method?: unknown;
  default_headers?: unknown;
  signing_secret?: unknown;
  signature_header?: unknown;
}

export interface WebhookEndpoint {
  url: URL;
  method: string;
}

export interface WebhookSettings {
  endpoint: WebhookEndpoint;
  defaultHeaders: Headers;
  /** 서명 키가 없으면 서명하지 않는다. */
  signing?: { secret: string; headerName: string };
}

/** 보낼 수 없는 값이면 까닭을 `INTEGRATION_INCOMPLETE` 로 돌려준다. */
export function readWebhookSettings(
  raw: WebhookCredentials,
): WebhookSettings | IntegrationError {
  const endpoint = readWebhookEndpoint(raw);
  if (!endpoint) {
    return incomplete('Webhook integration has no usable url or method');
  }
  // `Headers` 는 이름의 대소문자를 가리지 않고, 헤더로 쓸 수 없는 이름 · 값이면 던진다.
  const defaultHeaders = new Headers();
  try {
    for (const [name, value] of defaultHeaderEntries(raw.default_headers)) {
      defaultHeaders.set(name, value);
    }
  } catch {
    return incomplete('Webhook default_headers cannot be sent as headers');
  }

  const secret = textOf(raw.signing_secret);
  if (secret === undefined) return { endpoint, defaultHeaders };
  const headerName = textOf(raw.signature_header) ?? DEFAULT_SIGNATURE_HEADER;
  if (RESERVED_HEADERS.includes(headerName.toLowerCase())) {
    return incomplete(`Webhook signature_header cannot be "${headerName}"`);
  }
  try {
    new Headers([[headerName, '']]);
  } catch {
    return incomplete('Webhook signature_header is not a valid header name');
  }
  return { endpoint, defaultHeaders, signing: { secret, headerName } };
}

/**
 * 통합의 URL 과 메서드. 보낼 수 없는 값이면 `undefined` 다. 사용자 정보(`user:pass@`)가 든 URL 은 `fetch` 가 받지 않아
 * 여기서 막는다.
 */
export function readWebhookEndpoint(
  raw: WebhookCredentials,
): WebhookEndpoint | undefined {
  const text = textOf(raw.url);
  const url = text === undefined ? null : URL.parse(text);
  if (!url || !['http:', 'https:'].includes(url.protocol)) return undefined;
  if (url.username !== '' || url.password !== '') return undefined;
  const method = (textOf(raw.method) ?? DEFAULT_WEBHOOK_METHOD).toUpperCase();
  return WEBHOOK_METHODS.has(method) ? { url, method } : undefined;
}

function incomplete(message: string): IntegrationError {
  return new IntegrationError('INTEGRATION_INCOMPLETE', message);
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function defaultHeaderEntries(raw: unknown): Array<[string, string]> {
  if (typeof raw !== 'object' || raw === null) return [];
  return Object.entries(raw).map(([name, value]) => [name, String(value)]);
}
