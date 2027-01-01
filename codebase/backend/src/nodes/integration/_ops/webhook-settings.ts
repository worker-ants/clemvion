import { validateHeaderName, validateHeaderValue } from 'node:http';
import { IntegrationError } from '../_base/integration-error.js';

/**
 * 웹훅 통합(`service_type=webhook`)의 자격 증명 읽기([CLE-NODE-INT-COMMON-OPS-MSG] 「요청 만들기」). 발송과 연결 테스트가 함께
 * 써서 여기서 거르는 값은 두 곳에서 똑같이 걸린다. 문구에는 URL 과 헤더 값을 싣지 않는다.
 */

const WEBHOOK_METHODS = new Set(['POST', 'PUT', 'PATCH']);
export const DEFAULT_WEBHOOK_METHOD = 'POST';
const DEFAULT_SIGNATURE_HEADER = 'X-Signature';
export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
/** 발송이 직접 정하는 헤더. 서명 헤더의 이름으로 쓸 수 없다. */
const RESERVED_HEADERS = ['content-type', IDEMPOTENCY_HEADER.toLowerCase()];
/** 값과 상관없이 `fetch` 가 보내기 전에 거절하는 헤더. `webhook-settings.spec.ts` 가 설치된 Node 로 확인한다. */
const REFUSED_HEADERS = [
  'transfer-encoding',
  'keep-alive',
  'upgrade',
  'expect',
];
/** 서명 값의 모양. 서명 헤더로 쓸 수 있는 이름인지 볼 때 쓴다. */
const SIGNATURE_SAMPLE = 't=0,v1=0';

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
  const entries = defaultHeaderEntries(raw.default_headers);
  if (!entries.every(([name, value]) => isSendable(name, value))) {
    return incomplete('Webhook default_headers cannot be sent as headers');
  }
  // 대소문자만 다른 같은 이름은 뒤의 값이 남는다.
  const defaultHeaders = new Headers();
  for (const [name, value] of entries) defaultHeaders.set(name, value);

  const secret = textOf(raw.signing_secret);
  if (secret === undefined) return { endpoint, defaultHeaders };
  const headerName = textOf(raw.signature_header) ?? DEFAULT_SIGNATURE_HEADER;
  if (RESERVED_HEADERS.includes(headerName.toLowerCase())) {
    return incomplete(`Webhook signature_header cannot be "${headerName}"`);
  }
  if (!isSendable(headerName, SIGNATURE_SAMPLE)) {
    return incomplete('Webhook signature_header cannot be sent as a header');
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

/**
 * `fetch` 가 보내기 전에 거절하지 않는 헤더인지. `Headers` 는 제어 문자가 든 값과 연결을 다루는 헤더를 받아 주므로 따로
 * 본다. 앞뒤 공백과 줄바꿈은 `Headers` 가 잘라 내서 거르지 않는다. HTTP 통합의 기본 헤더를 저장할 때도 쓴다.
 */
export function isSendable(name: string, value: string): boolean {
  const key = name.toLowerCase();
  if (REFUSED_HEADERS.includes(key)) return false;
  try {
    const sent = new Headers([[name, value]]).get(name) ?? '';
    validateHeaderValue(name, sent);
    if (key === 'content-length') return /^\d+$/.test(sent);
    if (key === 'connection') {
      sent.split(',').forEach((token) => validateHeaderName(token.trim()));
    }
    return true;
  } catch {
    return false;
  }
}

export function incomplete(message: string): IntegrationError {
  return new IntegrationError('INTEGRATION_INCOMPLETE', message);
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function defaultHeaderEntries(raw: unknown): Array<[string, string]> {
  if (typeof raw !== 'object' || raw === null) return [];
  return Object.entries(raw).map(([name, value]) => [name, String(value)]);
}
