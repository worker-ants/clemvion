import { Logger } from '@nestjs/common';
import type { Dispatcher } from 'undici';
import type { IntegrationsService } from '../../../modules/integrations/integrations.service.js';
import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import { findCause } from '../../../common/utils/guarded-lookup-dispatcher.js';
import {
  SSRF_BLOCKED_CLIENT_MESSAGE,
  SSRF_GUARD_FAILED_CLIENT_MESSAGE,
  SsrfBlockedError,
  assertSafeOutboundHostResolved,
  assertSafeOutboundUrl,
  safeOutboundDispatcher,
} from '../../../common/utils/ssrf/outbound-guard.js';
import { ErrorCode } from '../../core/error-codes.js';
import {
  isUpstreamAbort,
  linkUpstreamAbort,
} from '../_base/abort-cascade.util.js';
import { IntegrationError } from '../_base/integration-error.js';
import { toLogError } from '../_base/log-error.util.js';
import { sanitizeResponseHeaders } from '../_base/sanitize-response-headers.util.js';
import {
  type HttpCredentials,
  appendQueryParams,
  resolveHttpCredentials,
} from './http-credentials.js';
import { followRedirectsSafely } from './http-redirect.js';
import { deadlineMessage } from './op-deadline.js';
import type {
  ApiIdentity,
  HttpOpCall,
  HttpOpFailure,
  HttpOpRequest,
  HttpOpResponse,
  HttpOpTarget,
  OpContext,
  OpEffect,
  OpFailure,
} from './integration-ops.types.js';
import {
  checkIntegrationUsable,
  recordIntegrationUsage,
} from './integration-usage.js';
import { isDeadlineInterruption, isDeadlineSignal } from './op-deadline.js';

/**
 * 실행 층의 HTTP 전송 경로([CLE-NODE-INT-COMMON-OPS] 「인터페이스」, 동작의 정본은 `CLE-NODE-HTTP-EXEC`).
 *
 * URL · 헤더 · 본문 조립, 자격 증명 부착, 사설망 차단, 요청 시간 한도와 취소 신호 연결, 리다이렉트, 응답 읽기,
 * 활동 로그, 모의 미리보기와 자격 증명 가림이 여기 한 벌 있다. HTTP Request 노드가 이 경로로 보내고 SOP 의 HTTP
 * 바인딩이 같은 경로를 쓴다. 노드 출력의 겉모양은 호출자가 만든다.
 */

const logger = new Logger('HttpOperation');

/** 시한 실패 문구 등에 쓰는 서비스 이름. */
export const HTTP_LABEL = 'HTTP';
export const HTTP_TRANSPORT_FAILED = 'HTTP_TRANSPORT_FAILED';
/**
 * `baseUrlOnly` 인 호출에서 URL 의 origin 이 연결의 `base_url` origin 과 다르거나 `base_url` 이 없다. 실행 층 결과
 * 코드이고 노드 출력에는 나오지 않는다(`CLE-API-ERRCODES-INTNODE`).
 */
export const HTTP_ORIGIN_MISMATCH = 'HTTP_ORIGIN_MISMATCH';

const DEFAULT_TIMEOUT_MS = 30_000;
const READ_METHODS = new Set(['GET', 'HEAD']);

const NO_BASE_URL_MESSAGE =
  'baseUrlOnly needs the integration base_url, but none is set';
const ORIGIN_MISMATCH_MESSAGE =
  'Request URL origin differs from the integration base_url origin';

/**
 * 출력에 싣는 URL 에서 값을 가릴 query 이름(소문자). Stripe webhook 서명, S3 presigned URL 처럼 자격 증명을
 * query 로 받는 API 가 많다. 가리지 않으면 4xx · 5xx 응답이 비밀 값을 노드 실행 행 · 식 캐시 · websocket 이벤트에
 * 남긴다.
 */
const QUERY_PARAM_BLACKLIST = new Set<string>([
  'api_key',
  'apikey',
  'access_token',
  'accesstoken',
  'auth_token',
  'authtoken',
  'token',
  'secret',
  'password',
  'sig',
  'signature',
  'x-amz-security-token',
  'x-amz-signature',
]);

const REDACTED = '[REDACTED]';

/**
 * `params` 에서 이름(대소문자 무시)이 {@link QUERY_PARAM_BLACKLIST} 나 `credentialNames`(소문자) 에 든 항목의 값을
 * {@link REDACTED} 로 바꾼다. 하나라도 바꿨으면 `true`.
 */
function redactSensitiveParams(
  params: URLSearchParams,
  credentialNames: ReadonlySet<string>,
): boolean {
  // 순회하면서 바꾸면 순서가 꼬이므로 이름을 먼저 모은다.
  const sensitive = new Set<string>();
  for (const key of params.keys()) {
    const lower = key.toLowerCase();
    if (QUERY_PARAM_BLACKLIST.has(lower) || credentialNames.has(lower)) {
      sensitive.add(key);
    }
  }
  for (const key of sensitive) params.set(key, REDACTED);
  return sensitive.size > 0;
}

/**
 * 출력 · 미리보기에 싣는 URL 에서 자격 증명을 가린다. `user:pass@` 를 지우고, 이름이
 * {@link QUERY_PARAM_BLACKLIST} 에 든 query 와 `credentialQueryNames` 에 든 query 의 값을 `[REDACTED]` 로 바꾼다.
 *
 * `credentialQueryNames` 는 이번 호출에 붙인 통합 자격 증명 query 의 이름이다(`api_key` + `location=query` 의
 * `key_name`). 사용자가 정한 이름이라 목록으로는 다 막을 수 없어서 따로 받는다(NERV Task `CLE-T-6H2AKH`).
 * 이름은 대소문자를 가리지 않고 비교한다.
 *
 * URL 로 파싱되지 않는 값(base_url 없는 상대 경로 등)도 `?` 뒤를 query 로 읽어 같은 규칙으로 가린다.
 */
export function sanitizeUrlCredentials(
  raw: string,
  credentialQueryNames: readonly string[] = [],
): string {
  const credentialNames = new Set(
    credentialQueryNames.map((name) => name.toLowerCase()),
  );
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) {
      parsed.username = '';
      parsed.password = '';
    }
    if (parsed.searchParams.size > 0) {
      redactSensitiveParams(parsed.searchParams, credentialNames);
    }
    return parsed.toString();
  } catch {
    const stripped = raw.replace(/^([a-zA-Z][\w+\-.]*:\/\/)[^/@]*@/, '$1');
    const queryStart = stripped.indexOf('?');
    if (queryStart === -1) return stripped;
    const hashStart = stripped.indexOf('#', queryStart);
    const queryEnd = hashStart === -1 ? stripped.length : hashStart;
    const params = new URLSearchParams(
      stripped.slice(queryStart + 1, queryEnd),
    );
    if (!redactSensitiveParams(params, credentialNames)) return stripped;
    return `${stripped.slice(0, queryStart + 1)}${params.toString()}${stripped.slice(queryEnd)}`;
  }
}

/**
 * 활동 로그 `api.path` 용 host+path(INT-US-05). query 는 엔드포인트 단위 묶음을 깨고 개인정보 · 자격 증명이 섞일
 * 수 있어 늘 뺀다. 절대 URL 이면 `host+pathname`, 상대 URL(base_url 을 잇지 못한 경우)이면 경로만 남긴다.
 */
export function extractApiPath(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    const q = url.indexOf('?');
    const h = url.indexOf('#');
    const candidates = [q, h].filter((i) => i !== -1);
    const end = candidates.length > 0 ? Math.min(...candidates) : url.length;
    return url.slice(0, end);
  }
}

/**
 * `Array<{ key, value }>` 나 `Record<string, unknown>` 을 `[key, value]` 목록으로 바꾼다. 빈 키는 버리고 키 · 값의
 * 줄바꿈을 지운다(식으로 만든 값의 헤더 주입 방지).
 */
export function toKeyValueEntries(value: unknown): Array<[string, string]> {
  if (value == null) return [];
  if (Array.isArray(value)) {
    const entries: Array<[string, string]> = [];
    for (const item of value) {
      if (item && typeof item === 'object' && 'key' in item) {
        const rec = item as { key: unknown; value: unknown };
        const key = stripCrlf(stringifyScalar(rec.key)).trim();
        if (!key) continue;
        entries.push([key, stripCrlf(stringifyScalar(rec.value))]);
      }
    }
    return entries;
  }
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]): [string, string] => [
        stripCrlf(k).trim(),
        stripCrlf(stringifyScalar(v)),
      ])
      .filter(([k]) => k.length > 0);
  }
  return [];
}

function stripCrlf(value: string): string {
  return value.replace(/[\r\n]/g, '');
}

function stringifyScalar(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

/**
 * 설정 URL 이 절대 URL(`http://` · `https://`)이면 그대로 쓴다. 아니면 `base_url` 이 있을 때 앞에 잇는다. 잇는
 * 자리의 `/` 는 하나만 남기고 경로 안의 `/` 는 건드리지 않는다.
 */
function resolveUrl(baseUrl: string | undefined, configUrl: string): string {
  if (/^https?:\/\//i.test(configUrl)) return configUrl;
  if (!baseUrl) return configUrl;
  return `${baseUrl.replace(/\/+$/, '')}/${configUrl.replace(/^\/+/, '')}`;
}

/**
 * 보낼 본문을 만든다. `GET` · `HEAD` 이거나 본문이 없으면 `undefined` 다. 형식에 맞는 `Content-Type` 을 `headers`
 * 에 넣는다(이미 있으면 둔다). `form-data` 는 경계 값을 런타임이 넣도록 `Content-Type` 을 지운다.
 */
function buildRequestBody(
  method: string,
  request: HttpOpRequest,
  headers: Record<string, string>,
): BodyInit | undefined {
  const { body } = request;
  if (body === undefined || READ_METHODS.has(method)) return undefined;
  const bodyType = request.bodyType ?? 'json';
  if (bodyType === 'json') {
    headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
    return typeof body === 'string' ? body : JSON.stringify(body);
  }
  if (bodyType === 'x-www-form-urlencoded' || bodyType === 'form') {
    const form = new URLSearchParams();
    for (const [key, value] of toKeyValueEntries(body)) form.append(key, value);
    headers['Content-Type'] =
      headers['Content-Type'] ?? 'application/x-www-form-urlencoded';
    return form.toString();
  }
  if (bodyType === 'form-data') {
    const form = new FormData();
    for (const [key, value] of toKeyValueEntries(body)) form.append(key, value);
    delete headers['Content-Type'];
    return form;
  }
  return typeof body === 'string' ? body : JSON.stringify(body);
}

const BODY_PREVIEW_LIMIT = 200;

/**
 * 모의 미리보기에 싣는 본문 앞부분(최대 200자). 본문이 없으면 `undefined` 다. `FormData` 는 문자열로 만들 수 없어
 * 값 대신 파트 이름만 싣는다([dry-run](CLE-EXEC-RERUN-DRYRUN)).
 */
function previewRequestBody(
  body: BodyInit | null | undefined,
): string | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return body.slice(0, BODY_PREVIEW_LIMIT);
  if (body instanceof URLSearchParams) {
    return body.toString().slice(0, BODY_PREVIEW_LIMIT);
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const keys = [...body.keys()];
    return `[multipart form-data: ${keys.join(', ')}]`.slice(
      0,
      BODY_PREVIEW_LIMIT,
    );
  }
  return undefined;
}

/**
 * `baseUrlOnly` 판정. 이은 URL 의 origin 이 `base_url` origin 과 같으면 `null`, 아니면 실패 문구다. 문구에는 URL 을
 * 싣지 않는다. origin 이 없는 URL(`null` origin)은 같은 값끼리도 같다고 보지 않는다.
 */
function originMismatchMessage(
  url: string,
  baseUrl: string | undefined,
): string | null {
  if (!baseUrl) return NO_BASE_URL_MESSAGE;
  try {
    const origin = new URL(url).origin;
    return origin !== 'null' && origin === new URL(baseUrl).origin
      ? null
      : ORIGIN_MISMATCH_MESSAGE;
  } catch {
    return ORIGIN_MISMATCH_MESSAGE;
  }
}

/**
 * 응답 본문을 읽는다. `json` 이면 파싱할 수 없는 본문은 `null` 이다. 읽다가 끊긴 것(호출자 신호 · 요청 시간 한도)은
 * `null` 로 삼키지 않고 던진다.
 */
async function readResponseBody(
  res: Response,
  responseType: string,
  upstream: AbortSignal | undefined,
  own: AbortSignal,
): Promise<unknown> {
  if (responseType !== 'json') return res.text();
  return res.json().catch((err: unknown) => {
    if (isUpstreamAbort(err, upstream)) throw err;
    if (own.aborted) throw err;
    return null;
  });
}

type HttpCallStage = 'begun' | 'attached' | 'failed' | 'sent';

/** 실패를 만들 때 넘기는 값. `details` 의 `url` · `method` 와 `durationMs` 는 호출이 채운다. */
type HttpFailureInput = Omit<OpFailure, 'kind'> & {
  headers?: Record<string, string>;
};

/**
 * HTTP 요청 하나의 호출. `begin` 이 만든다. 단계는 `attach`(선택) → `send` 이고 순서를 어기면 프로그래밍 오류로
 * 던진다. 통합을 붙였을 때만 활동 로그를 남긴다.
 */
export class HttpOperationCall implements HttpOpCall {
  readonly effect: OpEffect;
  private readonly startedAt = Date.now();
  private readonly method: string;
  private stage: HttpCallStage = 'begun';
  private integration: Integration | undefined;
  private credentials: HttpCredentials = {};
  private baseUrl: string | undefined;
  /** 활동 로그 `api.path` 와 에러 `details.url` 이 가리키는 URL. 조립 · 리다이렉트로 바뀐다. */
  private currentUrl: string;
  /** `details.url` 에서 가릴 자격 증명 query 이름. 자격 증명 query 를 붙인 뒤에 채운다. */
  private credentialQueryNames: string[] = [];

  constructor(
    private readonly target: HttpOpTarget,
    private readonly ctx: OpContext,
    private readonly integrationsService: IntegrationsService | undefined,
  ) {
    this.method = target.request.method.toUpperCase();
    this.currentUrl = target.request.url;
    this.effect =
      READ_METHODS.has(this.method) && target.declaredEffect !== 'write'
        ? 'read'
        : 'write';
  }

  /** 활동 로그의 `api`. `label` 이 없고 `path` 는 지금 URL 의 host+path 다. */
  get api(): ApiIdentity {
    return { method: this.method, path: extractApiPath(this.currentUrl) };
  }

  shouldMock(): boolean {
    if (this.ctx.dryRun === 'all') return true;
    return this.ctx.dryRun === 'writes' && this.effect === 'write';
  }

  /**
   * 메서드, 자격 증명 query 를 붙이기 전 URL 을 가린 값, 본문 앞부분. `attach` 뒤에 부르면 URL 에 `base_url` 이
   * 이어진다.
   */
  preview(): Record<string, unknown> {
    const bodyPreview = previewRequestBody(
      buildRequestBody(this.method, this.target.request, {}),
    );
    return {
      method: this.method,
      url: sanitizeUrlCredentials(this.urlBeforeCredentialQuery()),
      ...(bodyPreview !== undefined ? { bodyPreview } : {}),
    };
  }

  /** HTTP 에는 볼 메타데이터가 없어 늘 통과한다. */
  validate(): Promise<OpFailure | null> {
    return Promise.resolve(null);
  }

  /**
   * 유형 · 연결 상태를 보고 자격 증명을 해석한다. 실패는 요청 전 URL 로 활동 로그에 한 줄 남긴다. 실패한 호출은
   * 보낼 수 없다.
   */
  async attach(integration: Integration): Promise<HttpOpFailure | null> {
    if (this.stage !== 'begun') {
      throw new Error('HttpOpCall.attach() must come once, before send()');
    }
    let problem: unknown = checkIntegrationUsable(integration, 'http');
    if (!problem) {
      try {
        const resolved = resolveHttpCredentials(
          integration.authType,
          integration.credentials,
        );
        if (resolved.ok) {
          this.integration = integration;
          this.credentials = resolved.credentials;
          this.baseUrl = resolved.baseUrl;
          this.stage = 'attached';
          return null;
        }
        problem = new IntegrationError(resolved.code, resolved.message);
      } catch (err) {
        problem = err;
      }
    }
    this.stage = 'failed';
    // 출력 문구는 원문이고 활동 로그 문구는 비밀 값 모양을 가린 값이다(`toLogError`).
    const logged = toLogError(problem);
    return this.fail(
      {
        code: logged.code,
        message: problem instanceof Error ? problem.message : String(problem),
        requestSent: false,
      },
      { log: logged, integration },
    );
  }

  /**
   * 조립 · `baseUrlOnly` 판정 · 사설망 차단 · 외부 호출 · 응답 읽기 · 활동 로그. 2xx 가 아닌 응답과 그 밖의
   * 실패는 결과로 돌려준다. 취소(호출자 신호가 시한이 아닌 이유로 끊김)는 그대로 던진다.
   */
  async send(): Promise<HttpOpResponse | HttpOpFailure> {
    if (this.stage === 'failed' || this.stage === 'sent') {
      throw new Error('HttpOpCall.send() must follow a passing attach()');
    }
    this.stage = 'sent';
    const { request } = this.target;

    this.currentUrl = appendQueryParams(
      this.urlBeforeCredentialQuery(),
      this.credentials.queryParams,
    );
    // 이 뒤로 출력에 싣는 URL 은 붙인 자격 증명 query 의 이름까지 가린다. 리다이렉트로 바뀐 URL 에 같은 이름이
    // 다시 실려 와도 가린다.
    this.credentialQueryNames = Object.keys(this.credentials.queryParams ?? {});

    if (this.target.baseUrlOnly) {
      const mismatch = originMismatchMessage(this.currentUrl, this.baseUrl);
      if (mismatch) {
        return this.fail({
          code: HTTP_ORIGIN_MISMATCH,
          message: mismatch,
          requestSent: false,
        });
      }
    }

    // 자격 증명 헤더가 같은 이름의 사용자 헤더를 덮는다. 워크플로 작성자가 통합의 Authorization 을 바꿔치지 못한다.
    const headers: Record<string, string> = {
      ...(this.credentials.defaultHeaders ?? {}),
      ...(request.headers ?? {}),
      ...(this.credentials.headers ?? {}),
    };
    // `dispatcher` 는 Node fetch(undici) 확장이라 DOM 의 `RequestInit` 타입에 없다.
    const fetchOptions: RequestInit & { dispatcher?: Dispatcher } = {
      method: this.method,
      headers,
    };
    const body = buildRequestBody(this.method, request, headers);
    if (body !== undefined) fetchOptions.body = body;

    const blocked = await this.checkOutboundAddress();
    if (blocked) return blocked;

    // 보내기 전에 시한이 지났으면 보내지 않고 활동 로그도 남기지 않는다.
    if (isDeadlineSignal(this.ctx.signal)) return this.deadlineFailure(false);

    return this.dispatch(fetchOptions);
  }

  /**
   * 사설망 차단 사전 검사. 호스트 리터럴을 본 뒤 DNS 로 푼 주소를 다시 본다(DNS rebinding). 검사와 연결 사이에
   * DNS 응답이 바뀌는 경우는 연결할 때 dispatcher 가 다시 판정한다. `ALLOW_PRIVATE_HOST_TARGETS=true` 는 가드
   * 안에서 처리한다.
   */
  private async checkOutboundAddress(): Promise<HttpOpFailure | null> {
    try {
      const parsed = assertSafeOutboundUrl(this.currentUrl);
      await assertSafeOutboundHostResolved(parsed.hostname);
      return null;
    } catch (err) {
      // 차단된 host · IP 원문은 서버 경고 로그에만 남긴다. 출력과 활동 로그는 정찰 면을 줄이려고 고정 문구다.
      const detail = err instanceof Error ? err.message : String(err);
      if (!(err instanceof SsrfBlockedError)) {
        // 판정은 `SsrfBlockedError` 하나뿐이다. 그 밖의 오류는 가드의 고장이라 차단으로 보고하지 않는다
        // (CLE-T-E991S1). 리다이렉트 홉의 같은 사건(`outboundBlockReason`)과 코드 · 문구가 같다.
        logger.warn(`SSRF guard failed (http-request): ${detail}`);
        return this.fail({
          code: 'INTEGRATION_CALL_FAILED',
          message: SSRF_GUARD_FAILED_CLIENT_MESSAGE,
          requestSent: false,
        });
      }
      logger.warn(`SSRF block (http-request): ${detail}`);
      return this.fail({
        code: ErrorCode.HTTP_BLOCKED,
        message: SSRF_BLOCKED_CLIENT_MESSAGE,
        requestSent: false,
      });
    }
  }

  /** 보내고 응답을 읽는다. 예외는 여기서 분류한다. */
  private async dispatch(
    fetchOptions: RequestInit & { dispatcher?: Dispatcher },
  ): Promise<HttpOpResponse | HttpOpFailure> {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      this.ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
    fetchOptions.signal = controller.signal;
    // 호출자 신호를 이 요청의 controller 에 잇는다([노드 취소 「fetch 자체 타임아웃과의 연쇄」]
    // (CLE-EXEC-CANCEL-NODES#fetch-자체-타임아웃과의-연쇄)). 리스너는 본문까지 읽은 뒤 finally 에서 뗀다.
    // 성공한 요청은 controller 를 abort 하지 않으므로 controller 의 abort 이벤트에 정리를 걸면 리스너가 남는다.
    const upstream = this.ctx.signal;
    const unlinkUpstream = linkUpstreamAbort(controller, upstream);
    // 리다이렉트는 손으로 따른다. 사설 주소로 가는 리다이렉트가 사전 검사를 건너뛰지 못하게 홉마다 다시 검사한다.
    fetchOptions.redirect = 'manual';
    // 연결할 때 푼 주소를 같은 대역표로 다시 판정한다(CLE-T-BS1WD1). 리다이렉트 홉도 이 옵션을 물려받는다.
    // `ALLOW_PRIVATE_HOST_TARGETS=true` 면 없어서 전역 dispatcher 를 쓴다.
    const connectGuard = safeOutboundDispatcher();
    if (connectGuard) fetchOptions.dispatcher = connectGuard;

    const { request } = this.target;
    // 첫 요청에 응답을 받았는지. 연결 시점 차단이 첫 요청이면 요청이 나가지 않았다.
    let responded = false;
    try {
      let res = await fetch(this.currentUrl, fetchOptions);
      responded = true;
      if (request.followRedirects ?? this.integration !== undefined) {
        const followed = await followRedirectsSafely(
          res,
          this.currentUrl,
          fetchOptions,
          this.credentials,
        );
        if (followed.blocked) {
          // 리다이렉트 대상의 차단과 한도 초과는 모두 HTTP_BLOCKED 다. 원문은 서버 경고 로그에만 남긴다.
          logger.warn(`SSRF block (http-request redirect): ${followed.reason}`);
          throw new IntegrationError(
            ErrorCode.HTTP_BLOCKED,
            SSRF_BLOCKED_CLIENT_MESSAGE,
          );
        }
        res = followed.response;
        this.currentUrl = followed.url;
      }

      // 걸린 시간은 응답 헤더를 받은 때까지다. 시간 한도 타이머는 본문을 다 읽을 때까지 살려 두고 finally 에서
      // 지운다. 헤더만 오고 본문이 끝나지 않는 서버도 한도에서 끊긴다.
      const durationMs = this.elapsed();
      const responseBody = await readResponseBody(
        res,
        request.responseType ?? 'json',
        upstream,
        controller.signal,
      );
      const headers = sanitizeResponseHeaders(res.headers);

      if (!res.ok) {
        // 따라가지 않은 3xx 도 여기로 온다. 출력 코드는 HTTP_4XX 다(CLE-NODE-HTTP-OUTPUT 「3xx 와 리다이렉트 한도
        // 초과의 코드를 바꾸지 않는다」). 활동 로그는 상태 번호를 그대로 코드로 쓴다.
        return this.fail(
          {
            code: res.status >= 500 ? 'HTTP_5XX' : 'HTTP_4XX',
            message: `HTTP ${res.status} ${res.statusText}`,
            requestSent: true,
            status: res.status,
            response: responseBody,
            headers,
            details: { statusCode: res.status, statusText: res.statusText },
          },
          {
            log: { code: `HTTP_${res.status}`, message: res.statusText },
            durationMs,
          },
        );
      }

      if (this.integration) {
        await recordIntegrationUsage(
          this.integrationsService,
          this.integration,
          this.ctx,
          { status: 'success', durationMs, error: null, api: this.api },
        );
      }
      return {
        kind: 'response',
        status: res.status,
        body: responseBody,
        meta: {},
        durationMs,
        headers,
      };
    } catch (err: unknown) {
      if (isDeadlineInterruption(err, upstream)) {
        return this.deadlineFailure(true);
      }
      // 취소는 결과가 아니다. 엔진이 노드 실행의 상태(`cancelled` · `failed`)를 정하도록 그대로 던지고 활동 로그를 남기지
      // 않는다([노드 취소](CLE-EXEC-CANCEL#취소-에러-분류) 규칙 19 · 23). 요청 시간 한도로 끊긴 것은 호출자 신호가 열려
      // 있어서 아래 전송 실패로 간다.
      if (isUpstreamAbort(err, upstream)) throw err;
      // 연결 시점 판정이 막으면 fetch 는 `TypeError('fetch failed')` 로 끝나고 판정은 `cause` 에 있다.
      const connectBlock = findCause(err, SsrfBlockedError);
      if (connectBlock) {
        logger.warn(
          `SSRF block (http-request connect): ${connectBlock.message}`,
        );
        return this.fail({
          code: ErrorCode.HTTP_BLOCKED,
          message: SSRF_BLOCKED_CLIENT_MESSAGE,
          requestSent: responded,
        });
      }
      // 리다이렉트 홉의 차단 · 가드 고장은 고정 문구의 IntegrationError 로 온다. 전송 실패로 바꾸지 않는다.
      if (err instanceof IntegrationError) {
        return this.fail({
          code: err.code,
          message: err.message,
          requestSent: true,
        });
      }
      // 전송 오류 문구는 URL 자격 증명 등을 품을 수 있어 가려서 낸다.
      return this.fail({
        code: HTTP_TRANSPORT_FAILED,
        message: toLogError(err).message,
        requestSent: true,
      });
    } finally {
      clearTimeout(timer);
      unlinkUpstream();
    }
  }

  /** 붙인 `base_url` 을 잇고 사용자 query 를 붙인 URL. 자격 증명 query 는 아직 없다. */
  private urlBeforeCredentialQuery(): string {
    const url = resolveUrl(this.baseUrl, this.target.request.url);
    const query = this.target.request.query;
    if (!query || Object.keys(query).length === 0) return url;
    return appendQueryParams(
      url,
      Object.fromEntries(
        Object.entries(query).map(([key, value]) => [key, String(value)]),
      ),
    );
  }

  /**
   * 호출자 시한으로 끊긴 결과. 코드는 `HTTP_TRANSPORT_FAILED` 이고 `timedOut: true` 다. 보낸 뒤면 활동 로그에
   * 같은 코드로 한 줄 남기고 보내기 전이면 남기지 않는다.
   */
  private deadlineFailure(requestSent: boolean): Promise<HttpOpFailure> {
    return this.fail(
      {
        code: HTTP_TRANSPORT_FAILED,
        message: deadlineMessage(HTTP_LABEL),
        requestSent,
        timedOut: true,
      },
      requestSent ? {} : { integration: null },
    );
  }

  private elapsed(): number {
    return Date.now() - this.startedAt;
  }

  /**
   * 실패를 만든다. `details` 에 가린 URL 과 메서드를 더한다. 통합이 붙어 있으면 활동 로그에 한 줄 남긴다.
   *
   * - `log`: 활동 로그의 코드 · 문구. 없으면 결과와 같다.
   * - `durationMs`: 없으면 지금까지 잰 시간이다.
   * - `integration`: 기록할 통합. 없으면 붙인 통합이고 `null` 이면 기록하지 않는다.
   */
  private async fail(
    input: HttpFailureInput,
    options: {
      log?: { code: string; message: string };
      durationMs?: number;
      integration?: Integration | null;
    } = {},
  ): Promise<HttpOpFailure> {
    const durationMs = options.durationMs ?? this.elapsed();
    const integration =
      options.integration === undefined
        ? this.integration
        : (options.integration ?? undefined);
    if (integration) {
      await recordIntegrationUsage(
        this.integrationsService,
        integration,
        this.ctx,
        {
          status: 'failed',
          durationMs,
          error: options.log ?? { code: input.code, message: input.message },
          api: this.api,
        },
      );
    }
    return {
      kind: 'failed',
      ...input,
      details: {
        ...input.details,
        url: sanitizeUrlCredentials(this.currentUrl, this.credentialQueryNames),
        method: this.method,
      },
      durationMs,
    };
  }
}
