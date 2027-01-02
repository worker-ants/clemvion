import { Logger } from '@nestjs/common';
import type { IntegrationsService } from '../../../modules/integrations/integrations.service.js';
import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import { SSRF_BLOCKED_CLIENT_MESSAGE } from '../../../common/utils/ssrf/outbound-guard.js';
import { ErrorCode } from '../../core/error-codes.js';
import { isUpstreamAbort } from '../_base/abort-cascade.util.js';
import { IntegrationError } from '../_base/integration-error.js';
import { toLogError } from '../_base/log-error.util.js';
import { sanitizeResponseHeaders } from '../_base/sanitize-response-headers.util.js';
import {
  type HttpCredentials,
  appendQueryParams,
  resolveHttpCredentials,
} from './http-credentials.js';
import { mergeHeaders, omitHeader } from './http-headers.js';
import { followRedirectsSafely } from './http-redirect.js';
import {
  type HttpFetchOptions,
  checkOutboundAddress,
  exchangeHttp,
  httpDeadlineFailure,
} from './http-transport.js';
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
import { isDeadlineSignal } from './op-deadline.js';

/**
 * 실행 층의 HTTP 전송 경로([CLE-NODE-INT-COMMON-OPS] 「인터페이스」, 동작의 정본은 `CLE-NODE-HTTP-EXEC`).
 *
 * URL · 헤더 · 본문 조립, 자격 증명 부착, 리다이렉트, 응답 읽기, 활동 로그, 모의 미리보기와 자격 증명 가림이 여기 한 벌
 * 있다. 사설망 차단, 요청 시간 한도, 취소 신호 연결은 웹훅과 함께 쓰는 `http-transport.ts` 에 있다. HTTP Request 노드가
 * 이 경로로 보내고 SOP 의 HTTP 바인딩이 같은 경로를 쓴다. 노드 출력의 겉모양은 호출자가 만든다.
 */

const logger = new Logger('HttpOperation');

/** 시한 실패 문구 등에 쓰는 서비스 이름. */
export const HTTP_LABEL = 'HTTP';
/** 경고 로그에서 이 경로를 가리는 이름. */
const HTTP_SITE = 'http-request';
/**
 * `baseUrlOnly` 인 호출에서 URL 의 origin 이 연결의 `base_url` origin 과 다르거나 `base_url` 이 없다. 실행 층 결과
 * 코드이고 노드 출력에는 나오지 않는다(`CLE-API-ERRCODES-INTNODE`).
 */
export const HTTP_ORIGIN_MISMATCH = 'HTTP_ORIGIN_MISMATCH';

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
 * 보낼 본문과 그 본문에 맞춘 헤더를 만든다. 입력 `headers` 는 바꾸지 않는다. `GET` · `HEAD` 이거나 본문이 없으면 본문은
 * `undefined` 이고 헤더는 그대로다. 형식에 맞는 `Content-Type` 은 적힌 것이 없을 때만 넣는다. `form-data` 는 경계 값을
 * 런타임이 넣도록 적힌 `Content-Type` 을 뺀다. 이름은 대소문자를 구분하지 않고 비교한다.
 */
function buildRequestBody(
  method: string,
  request: HttpOpRequest,
  headers: Record<string, string>,
): { body: BodyInit | undefined; headers: Record<string, string> } {
  const { body } = request;
  if (body === undefined || READ_METHODS.has(method)) {
    return { body: undefined, headers };
  }
  const bodyType = request.bodyType ?? 'json';
  if (bodyType === 'x-www-form-urlencoded' || bodyType === 'form') {
    const form = new URLSearchParams();
    for (const [key, value] of toKeyValueEntries(body)) form.append(key, value);
    return {
      body: form.toString(),
      headers: mergeHeaders(
        { 'Content-Type': 'application/x-www-form-urlencoded' },
        headers,
      ),
    };
  }
  if (bodyType === 'form-data') {
    const form = new FormData();
    for (const [key, value] of toKeyValueEntries(body)) form.append(key, value);
    return { body: form, headers: omitHeader(headers, 'Content-Type') };
  }
  return {
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers:
      bodyType === 'json'
        ? mergeHeaders({ 'Content-Type': 'application/json' }, headers)
        : headers,
  };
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
      buildRequestBody(this.method, this.target.request, {}).body,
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

    // 자격 증명 헤더가 같은 이름(대소문자 무시)의 사용자 헤더를 덮는다. 워크플로 작성자가 통합의 Authorization 을
    // 바꿔치거나 값을 덧붙이지 못한다.
    const { body, headers } = buildRequestBody(
      this.method,
      request,
      mergeHeaders(
        this.credentials.defaultHeaders,
        request.headers,
        this.credentials.headers,
      ),
    );
    const fetchOptions: HttpFetchOptions = { method: this.method, headers };
    if (body !== undefined) fetchOptions.body = body;

    const blocked = await checkOutboundAddress(this.currentUrl, HTTP_SITE);
    if (blocked) return this.fail(blocked);

    // 보내기 전에 시한이 지났으면 보내지 않고 활동 로그도 남기지 않는다.
    if (isDeadlineSignal(this.ctx.signal)) {
      return this.fail(httpDeadlineFailure(HTTP_LABEL, false), {
        integration: null,
      });
    }

    return this.dispatch(fetchOptions);
  }

  /** 보내고 응답을 결과로 바꾼다. 활동 로그는 응답 처리가 끝난 뒤에 남긴다. */
  private async dispatch(
    fetchOptions: HttpFetchOptions,
  ): Promise<HttpOpResponse | HttpOpFailure> {
    const exchanged = await exchangeHttp(
      {
        url: this.currentUrl,
        fetchOptions,
        signal: this.ctx.signal,
        timeoutMs: this.ctx.timeoutMs,
        label: HTTP_LABEL,
        site: HTTP_SITE,
      },
      (response, sentOptions, own) => this.receive(response, sentOptions, own),
    );
    if (!exchanged.ok) return this.fail(exchanged.failure);

    const { res, durationMs, body } = exchanged.value;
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
          response: body,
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
      body,
      meta: {},
      durationMs,
      headers,
    };
  }

  /** 리다이렉트를 따르고 본문을 읽는다. 걸린 시간은 응답 헤더를 받은 때까지다. */
  private async receive(
    first: Response,
    fetchOptions: HttpFetchOptions,
    own: AbortSignal,
  ): Promise<{ res: Response; durationMs: number; body: unknown }> {
    const { request } = this.target;
    let res = first;
    if (request.followRedirects ?? this.integration !== undefined) {
      // 리다이렉트는 손으로 따른다. 홉마다 사설망 차단을 다시 검사한다.
      const followed = await followRedirectsSafely(
        res,
        this.currentUrl,
        fetchOptions,
        this.credentials,
      );
      if (followed.blocked) {
        // 리다이렉트 대상의 차단과 한도 초과는 모두 HTTP_BLOCKED 다. 원문은 서버 경고 로그에만 남긴다.
        logger.warn(`SSRF block (${HTTP_SITE} redirect): ${followed.reason}`);
        throw new IntegrationError(
          ErrorCode.HTTP_BLOCKED,
          SSRF_BLOCKED_CLIENT_MESSAGE,
        );
      }
      res = followed.response;
      this.currentUrl = followed.url;
    }
    const durationMs = this.elapsed();
    const body = await readResponseBody(
      res,
      request.responseType ?? 'json',
      this.ctx.signal,
      own,
    );
    return { res, durationMs, body };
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
