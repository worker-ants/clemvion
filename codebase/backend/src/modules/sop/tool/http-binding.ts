import type { HttpOpRequest } from '../../../nodes/integration/_ops/integration-ops.types';
import type { ProcedureBookBinding } from '../book';
import { idempotencyKeyOf } from './sop-tool-keys';
import type { SopActionKey } from './sop-tool.types';
import {
  resolveBindingJson,
  resolveValueExpression,
  SopBindingInvalidError,
  type ValueExpressionContext,
} from './value-expression';

/**
 * HTTP 바인딩의 요청 조립과 응답 읽기. 정본은 NERV `CLE-SOP-TOOL-SERVICE` 「HTTP 바인딩」이다.
 */

export type HttpBinding = Extract<ProcedureBookBinding, { service: 'http' }>;

const NO_BODY_METHODS = new Set(['GET', 'HEAD']);
const PLACEHOLDER = /\{([^{}]+)\}/g;

/** 경로 자리표시자 값이 비었거나 `.` · `..` 다. 실행기는 `invalid_input` 으로 바꾼다. */
export class SopHttpPlaceholderError extends Error {
  constructor(readonly placeholder: string) {
    super(`path placeholder "${placeholder}" has no usable value`);
    this.name = 'SopHttpPlaceholderError';
  }
}

/** 문자열은 그대로, 숫자는 10진 문자열, 불리언은 `true` · `false`. 그 밖의 값은 바인딩 결함이다. */
function stringifyScalar(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  throw new SopBindingInvalidError('path or query value is not a scalar');
}

function buildPath(binding: HttpBinding, ctx: ValueExpressionContext): string {
  const pathParams = binding.params?.path ?? {};
  return binding.path.replace(PLACEHOLDER, (_match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(pathParams, name)) {
      throw new SopBindingInvalidError(
        `path placeholder "${name}" has no param`,
      );
    }
    const resolved = resolveValueExpression(pathParams[name], ctx);
    if (resolved.kind === 'absent') throw new SopHttpPlaceholderError(name);
    const text = stringifyScalar(resolved.value);
    if (text === '' || text === '.' || text === '..') {
      throw new SopHttpPlaceholderError(name);
    }
    // 경로 조각 하나로 인코딩한다. `/` · `?` · `#` 도 인코딩해 값이 다른 경로를 가리키지 못한다.
    return encodeURIComponent(text);
  });
}

function buildQuery(
  binding: HttpBinding,
  ctx: ValueExpressionContext,
): Record<string, string> | undefined {
  const queryParams = binding.params?.query;
  if (!queryParams) return undefined;
  const query: Record<string, string> = {};
  for (const [name, expression] of Object.entries(queryParams)) {
    const resolved = resolveValueExpression(expression, ctx);
    if (resolved.kind === 'absent') continue;
    query[name] = stringifyScalar(resolved.value);
  }
  return Object.keys(query).length > 0 ? query : undefined;
}

export interface HttpRequestOptions {
  /** 계약 `type` 이 `read` 가 아니다. */
  write: boolean;
  /** 쓰기 계약의 실행 키. 쓰기이고 메서드가 GET · HEAD 가 아니면 `Idempotency-Key` 를 만든다. */
  actionKey?: SopActionKey;
}

/**
 * 실행 층에 넘길 HTTP 요청을 만든다. URL 은 경로 · 질의만이고 `base_url` 은 실행 층이 잇는다(`baseUrlOnly`).
 * 응답은 문자열로 받아 실행기가 JSON 으로 읽는다. 실행 층의 `json` 읽기는 읽지 못한 본문을 `null` 로 삼켜서
 * 빈 본문과 JSON 이 아닌 본문을 가르지 못한다.
 *
 * @throws SopHttpPlaceholderError 경로 자리표시자 값이 없거나 빈 문자열 · `.` · `..`
 * @throws SopBindingInvalidError 승인 검사가 거르는 바인딩 결함
 */
export function buildHttpRequest(
  binding: HttpBinding,
  ctx: ValueExpressionContext,
  options: HttpRequestOptions,
): HttpOpRequest {
  const method = binding.method;
  const url = buildPath(binding, ctx);
  const query = buildQuery(binding, ctx);
  const headers: Record<string, string> = { Accept: 'application/json' };

  let body: unknown;
  if (binding.params?.body !== undefined) {
    if (NO_BODY_METHODS.has(method)) {
      throw new SopBindingInvalidError('GET/HEAD binding has a body');
    }
    const resolved = resolveBindingJson(binding.params.body, ctx);
    body = resolved.kind === 'value' ? resolved.value : {};
    headers['Content-Type'] = 'application/json';
  }
  if (options.write && !NO_BODY_METHODS.has(method)) {
    if (!options.actionKey) {
      throw new SopBindingInvalidError('write request without action key');
    }
    headers['Idempotency-Key'] = idempotencyKeyOf(options.actionKey);
  }

  return {
    method,
    url,
    ...(query ? { query } : {}),
    headers,
    ...(body !== undefined ? { body, bodyType: 'json' } : {}),
    responseType: 'text',
  };
}

/** 계약 기록 · 결과의 operation 값. HTTP 는 메서드와 경로 템플릿이다. */
export function httpOperationLabel(binding: HttpBinding): string {
  return `${binding.method} ${binding.path}`;
}

export type HttpBodyRead = { ok: true; body: unknown } | { ok: false };

/** 2xx 응답 본문을 JSON 으로 읽는다. 비었거나 HEAD 면 `{}` 이고 읽지 못하면 실패다. */
export function readHttpResponseBody(
  method: string,
  raw: unknown,
): HttpBodyRead {
  if (method === 'HEAD') return { ok: true, body: {} };
  if (raw === undefined || raw === null) return { ok: true, body: {} };
  if (typeof raw !== 'string') return { ok: true, body: raw };
  if (raw.trim() === '') return { ok: true, body: {} };
  try {
    return { ok: true, body: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false };
  }
}

/**
 * `Retry-After` 를 밀리초로 바꾼다. 초 값이나 HTTP 날짜를 받는다. 읽지 못하거나 음수면 `undefined` 다.
 */
export function parseRetryAfter(
  value: string | undefined,
  now: number = Date.now(),
): number | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (text === '') return undefined;
  if (/^-?\d+(\.\d+)?$/.test(text)) {
    const ms = Math.round(Number(text) * 1000);
    return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
  }
  const at = Date.parse(text);
  if (Number.isNaN(at)) return undefined;
  const ms = at - now;
  return ms >= 0 ? ms : undefined;
}
