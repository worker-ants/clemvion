import { Logger } from '@nestjs/common';
import type { Dispatcher } from 'undici';
import {
  ExecutionContext,
  NodeHandler,
  NodeHandlerOutput,
  ValidationResult,
} from '../../core/node-handler.interface.js';
import { evaluateMetadataBlockingErrors } from '../../core/metadata-validation.js';
import {
  IntegrationError,
  IntegrationHandlerBase,
  toLogError,
} from '../_base/integration-handler-base.js';
import { ErrorCode } from '../../core/error-codes.js';
import { truncateBodyForOutput } from '../../core/truncate-output.util.js';
import { isDryRun, buildDryRunMock } from '../../core/dry-run.util.js';
import { sanitizeResponseHeaders } from '../_base/sanitize-response-headers.util.js';
import {
  isUpstreamAbort,
  linkUpstreamAbort,
} from '../_base/abort-cascade.util.js';
import { IntegrationsService } from '../../../modules/integrations/integrations.service.js';
import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import {
  SSRF_BLOCKED_CLIENT_MESSAGE,
  SSRF_GUARD_FAILED_CLIENT_MESSAGE,
  SsrfBlockedError,
  assertSafeOutboundHostResolved,
  assertSafeOutboundUrl,
  safeOutboundDispatcher,
} from '../../../common/utils/ssrf/outbound-guard.js';
import { findCause } from '../../../common/utils/guarded-lookup-dispatcher.js';
import { httpRequestNodeMetadata } from './http-request.schema.js';
import {
  HttpCredentials,
  appendQueryParams,
  resolveHttpCredentials,
} from './http-credentials.js';
import { followRedirectsSafely } from './http-redirect.js';

const logger = new Logger('HttpRequestHandler');

/**
 * Strip URL-borne credentials before echoing on `NodeHandlerOutput.config`
 * or inside `output.error.details.url` (CONVENTIONS §7).
 *
 * Two attack surfaces:
 *  1. `user:password@host` userinfo segment — replaced with empty strings.
 *  2. `?api_key=…` / `?token=…` style query-string secrets — many APIs
 *     accept credentials this way (Stripe webhook signing, S3 presigned
 *     URLs, etc.). Without this redaction, a 4xx/5xx response would land
 *     the raw secret on the NodeExecution row, expression cache, and
 *     websocket event.
 *
 * Falls back to a regex userinfo strip on parse failure so malformed input
 * still gets some protection.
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
  // Mutating searchParams during iteration is awkward; collect the
  // sensitive keys first.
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
function sanitizeUrlCredentials(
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

export class HttpRequestHandler
  extends IntegrationHandlerBase
  implements NodeHandler
{
  constructor(integrationsService?: IntegrationsService) {
    super(integrationsService);
  }

  metadata = httpRequestNodeMetadata;

  validate(config: Record<string, unknown>): ValidationResult {
    // Schema SSOT (warningRules + validateConfig) covers URL required,
    // integration-auth-needs-integrationId, and timeout numeric guard. The
    // method enum + non-string url + non-string integrationId guards stay
    // handler-side because the mini-DSL can't express the case-folded enum
    // membership and zod narrows them at parse time only.
    const errors = [...evaluateMetadataBlockingErrors(this.metadata, config)];
    if (config.method !== undefined) {
      if (typeof config.method !== 'string') {
        errors.push('method must be a string');
      } else {
        const allowed = [
          'GET',
          'POST',
          'PUT',
          'PATCH',
          'DELETE',
          'HEAD',
          'OPTIONS',
        ];
        if (!allowed.includes(config.method.toUpperCase())) {
          errors.push(`method must be one of: ${allowed.join(', ')}`);
        }
      }
    }
    if (config.url !== undefined && typeof config.url !== 'string') {
      errors.push('url is required and must be a string');
    }
    if (
      config.authentication === 'integration' &&
      config.integrationId !== undefined &&
      typeof config.integrationId !== 'string'
    ) {
      errors.push(
        'integrationId is required when authentication is "integration"',
      );
    }
    return { valid: errors.length === 0, errors };
  }

  async execute(
    _input: unknown,
    config: Record<string, unknown>,
    context: ExecutionContext,
  ): Promise<NodeHandlerOutput> {
    const method = (
      (config.method as string | undefined) ?? 'GET'
    ).toUpperCase();
    const initialUrl = config.url as string;
    const userHeaders = toKeyValueRecord(config.headers);
    const queryParams = toKeyValueRecord(config.queryParams);
    const body = config.body;
    const bodyType = (config.bodyType as string) ?? 'json';
    const responseType = (config.responseType as string) ?? 'json';
    const timeout = (config.timeout as number) ?? 30000;
    const authentication = (config.authentication as string) ?? 'none';
    const integrationId = config.integrationId as string | undefined;

    // CONVENTIONS Principle 7 — config echo carries the **raw** user input
    // (`{{ ... }}` preserved, URL credentials stripped). evaluated request
    // body is surfaced on `output.requestBody` so a downstream node can
    // observe the bytes that actually went on the wire. Engine populates
    // `rawConfig` for every dispatch (Phase 1); fallback to evaluated config
    // is purely for unit tests that bypass the engine.
    const rawConfig = context.rawConfig ?? config;
    const rawUrl =
      typeof rawConfig.url === 'string'
        ? sanitizeUrlCredentials(rawConfig.url)
        : rawConfig.url;
    // CONVENTIONS Principle 7 (D1) — echo by **explicit field enumeration**,
    // never `{ ...rawConfig }`. Spreading would auto-leak any future
    // credential-shaped config field into the output. NOTE: adding a new
    // schema field (http-request.schema.ts) requires adding it here too — this
    // manual sync is intentional; it keeps the echo a known, audited surface.
    // `url` carries the credential-sanitized value.
    const configEcho: Record<string, unknown> = {
      method: rawConfig.method,
      url: rawUrl,
      authentication: rawConfig.authentication,
      integrationId: rawConfig.integrationId,
      headers: rawConfig.headers,
      queryParams: rawConfig.queryParams,
      body: rawConfig.body,
      bodyType: rawConfig.bodyType,
      responseType: rawConfig.responseType,
      timeout: rawConfig.timeout,
      followRedirects: rawConfig.followRedirects,
      verifySsl: rawConfig.verifySsl,
    };

    // The evaluated body reflects what was actually sent (after expression
    // substitution). For `form-data` we record the multipart parts as a
    // plain object since `FormData` itself isn't JSON-serializable.
    const evaluatedRequestBody = serializeEvaluatedBody(body, bodyType);
    const cappedRequestBody = truncateBodyForOutput(evaluatedRequestBody);

    const start = Date.now();

    // Resolve integration-backed authentication, if requested.
    let credentials: HttpCredentials = {};
    let baseUrl: string | undefined;
    // 얻은 통합. 통합 인증이고 통합을 얻었을 때만 값이 있다. 활동 로그는 이 통합에만 남긴다 — `none` · `custom`
    // 인증과 통합을 얻기 전에 끝난 실패(워크스페이스 확인 · 조회 거절 · 조회 중 일시 오류)는 기록하지 않는다
    // (REQ-INTMGMT-053 · 062).
    let integration: Integration | undefined;
    if (authentication === 'integration' && integrationId) {
      if (!this.integrationsService) {
        // D4 (2026-05-17, plan/in-progress/node-output-redesign) — 종전 throw
        // 였으나 모든 IntegrationError + 환경 오류를 port:'error' 로 통일.
        // URL resolve / SSRF guard 전이라 base_url 결합 전의 raw URL 만 보유.
        return buildPreflightErrorOutput(
          new IntegrationError(
            'INTEGRATION_SERVICE_UNAVAILABLE',
            'Integration-based authentication is not available in this environment',
          ),
          configEcho,
          cappedRequestBody,
          bodyType,
          method,
          initialUrl,
          Date.now() - start,
        );
      }
      try {
        integration = await this.acquireIntegration(integrationId, context);
        this.assertUsable(integration, 'http');
        const result = buildHttpCredentials(
          integration.authType,
          integration.credentials,
        );
        credentials = result.credentials;
        baseUrl = result.baseUrl;
      } catch (err) {
        if (integration) {
          await this.logUsage(integration, context, {
            status: 'failed',
            durationMs: Date.now() - start,
            error: toLogError(err),
            api: { method, path: extractApiPath(initialUrl) },
          });
        }
        // D4 — 종전 throw 였으나 port:'error' 로 통일.
        return buildPreflightErrorOutput(
          err,
          configEcho,
          cappedRequestBody,
          bodyType,
          method,
          initialUrl,
          Date.now() - start,
        );
      }
    }

    // Build request URL: prepend base_url if present and the config URL is relative.
    let url = resolveUrl(baseUrl, initialUrl);

    // Append query parameters to the resolved URL.
    if (Object.keys(queryParams).length > 0) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(queryParams)) {
        params.append(key, String(value));
      }
      const separator = url.includes('?') ? '&' : '?';
      url = `${url}${separator}${params.toString()}`;
    }

    // dry-run preview 는 자격증명 query param 이 붙기 **전** 의 URL 을 쓴다 —
    // credentials.queryParams 는 임의 키명의 API 키일 수 있어 blacklist 기반
    // sanitize 로는 못 거른다. 여기서 캡처해 노출 자체를 차단한다 (security).
    const urlBeforeCredentialParams = url;

    // Apply integration-provided query params (api_key in query mode) — shared
    // with the integration connection test so both build the same URL.
    url = appendQueryParams(url, credentials.queryParams);
    // 이 뒤로 출력에 싣는 URL 은 붙인 자격 증명 query 의 이름까지 가린다. `key_name` 은 사용자가 정해서
    // `QUERY_PARAM_BLACKLIST` 로는 다 막을 수 없다(NERV Task `CLE-T-6H2AKH`). 리다이렉트로 바뀐 URL 에 같은 이름이
    // 다시 실려 와도 가린다.
    const credentialQueryNames = Object.keys(credentials.queryParams ?? {});

    // Credential headers must take precedence over user-supplied headers to
    // prevent a workflow author from silently overwriting an integration's
    // Authorization header with an attacker-controlled value.
    const mergedHeaders: Record<string, string> = {
      ...(credentials.defaultHeaders ?? {}),
      ...userHeaders,
      ...(credentials.headers ?? {}),
    };

    // `dispatcher` 는 Node fetch(undici) 확장이라 DOM 의 `RequestInit` 타입에 없다.
    const fetchOptions: RequestInit & { dispatcher?: Dispatcher } = {
      method,
      headers: mergedHeaders,
    };

    if (body !== undefined && !['GET', 'HEAD'].includes(method)) {
      if (bodyType === 'json') {
        mergedHeaders['Content-Type'] =
          mergedHeaders['Content-Type'] ?? 'application/json';
        fetchOptions.body =
          typeof body === 'string' ? body : JSON.stringify(body);
      } else if (bodyType === 'x-www-form-urlencoded' || bodyType === 'form') {
        const formData = new URLSearchParams();
        const entries = toKeyValueEntries(body);
        for (const [key, value] of entries) {
          formData.append(key, value);
        }
        fetchOptions.body = formData.toString();
        mergedHeaders['Content-Type'] =
          mergedHeaders['Content-Type'] ?? 'application/x-www-form-urlencoded';
      } else if (bodyType === 'form-data') {
        const formData = new FormData();
        const entries = toKeyValueEntries(body);
        for (const [key, value] of entries) {
          formData.append(key, value);
        }
        fetchOptions.body = formData;
        // Let the runtime set the multipart boundary; explicit Content-Type
        // would prevent the boundary parameter from being added.
        delete mergedHeaders['Content-Type'];
      } else {
        fetchOptions.body =
          typeof body === 'string' ? body : JSON.stringify(body);
      }
    }

    // Re-run dry-run (spec/5-system/13-replay-rerun.md §7) — when the run is
    // in dry-run mode we MUST NOT perform the real HTTP call. Return a mock
    // shaped like the normal success path (config echo preserved, success
    // port) so downstream nodes keep flowing (§7.2). We deliberately branch
    // BEFORE the SSRF host checks and the `fetch` below: no real request
    // leaves the process, so those guards have nothing to protect against.
    // `wouldHaveCalled` carries method/url and a short body preview only —
    // never the merged auth headers / credentials. URL 은 자격증명 query param
    // 적용 전 값에 추가로 sanitizeUrlCredentials 를 거쳐 userinfo·blacklist
    // 시크릿까지 마스킹한다.
    if (isDryRun(context)) {
      const bodyPreview = previewRequestBody(fetchOptions.body);
      return {
        config: configEcho,
        output: buildDryRunMock('http_request', {
          method,
          url: sanitizeUrlCredentials(urlBeforeCredentialParams),
          ...(bodyPreview !== undefined ? { bodyPreview } : {}),
        }),
        meta: { statusCode: 0, durationMs: Date.now() - start },
        port: 'success',
      };
    }

    // SSRF guard — applies to ALL authentication methods (none / integration /
    // custom). Private / loopback / link-local / CGNAT (incl. cloud IMDS
    // 169.254.169.254) targets are blocked by default (secure-by-default,
    // spec §4 step 8). Legitimate internal access is opt-in via
    // ALLOW_PRIVATE_HOST_TARGETS=true (spec §105) — already wired inside
    // the shared SSRF guard (common/utils/ssrf/outbound-guard), so no auth-method gating is needed here (CLE-NODE-INT-COMMON-ERROR).
    //
    // Two-layer 검증: 호스트 리터럴 (IP 직접 지정 차단) → DNS resolve 후 IP
    // 재검사 (DNS rebinding 차단). hostname literal 검사만으로는 공격자가 통제하는
    // DNS 가 공개 hostname 을 내부 IP 로 resolve 하는 DNS rebinding 시나리오에 무방어다.
    // 이 검사와 실제 연결 사이에 DNS 응답이 바뀌는 경우는 아래 fetch 의 dispatcher 가 연결할 때 다시 판정한다.
    try {
      const parsed = assertSafeOutboundUrl(url);
      await assertSafeOutboundHostResolved(parsed.hostname);
    } catch (err) {
      // 원본 상세(차단된 hostname/IP)는 서버 로그·usage 로그에만 남기고,
      // 클라이언트 output.error.message 는 정찰 면 축소를 위해 host/IP 미노출
      // 일반화 문구로 대체한다 (DB_HOST_BLOCKED·EMAIL_HOST_BLOCKED 대칭).
      const detail = err instanceof Error ? err.message : String(err);
      // 판정은 `SsrfBlockedError` 하나뿐이다 — 그 밖의 오류는 가드의 고장이지 차단이
      // 아니므로 «당신의 URL 이 SSRF 정책에 막혔다» 로 보고하지 않는다(그 거짓은 Activity
      // 로그에도 남는다). 자격증명 resolve 실패와 같은 preflight 경로로 보내
      // `INTEGRATION_CALL_FAILED`(공통 §4.2 — 분류되지 않은 실패)로 surface 한다.
      if (!(err instanceof SsrfBlockedError)) {
        logger.warn(`SSRF guard failed (http-request): ${detail}`);
        // 원문 대신 고정 문구를 쓴다(CLE-T-E991S1). 가드가 앞으로 어떤 오류를 던질지 모르고, 이 message 는
        // `output.error` 와 활동 로그로 workspace 사용자에게 나간다. 리다이렉트 홉의 같은 사건(`outboundBlockReason`)과
        // 코드 · 문구가 같다.
        const logError = new IntegrationError(
          'INTEGRATION_CALL_FAILED',
          SSRF_GUARD_FAILED_CLIENT_MESSAGE,
        );
        if (integration) {
          await this.logUsage(integration, context, {
            status: 'failed',
            durationMs: Date.now() - start,
            error: { code: logError.code, message: logError.message },
            api: { method, path: extractApiPath(url) },
          }).catch(() => {});
        }
        return buildPreflightErrorOutput(
          logError,
          configEcho,
          cappedRequestBody,
          bodyType,
          method,
          url,
          Date.now() - start,
          credentialQueryNames,
        );
      }
      logger.warn(`SSRF block (http-request): ${detail}`);
      // Usage 로그는 integration 인증에 한정 (none/custom 은 활동 로그 미생성,
      // spec §4.2). SSRF 차단의 error 포트 라우팅(HTTP_BLOCKED)은 전 인증 공통.
      if (integration) {
        await this.logUsage(integration, context, {
          status: 'failed',
          durationMs: Date.now() - start,
          error: {
            // 원본 host/IP 는 Activity 로그 API(GET /integrations/:id/activity)로
            // workspace 사용자에게 노출되므로 usage 로그 message 도 일반화한다.
            // 원본 상세는 logger.warn(사용자 API 미노출 경로)에만 남긴다.
            code: ErrorCode.HTTP_BLOCKED,
            message: SSRF_BLOCKED_CLIENT_MESSAGE,
          },
          api: { method, path: extractApiPath(url) },
        }).catch(() => {});
      }
      // D4 (2026-05-17) — SSRF 차단 throw → port:'error' (HTTP_BLOCKED).
      return buildPreflightErrorOutput(
        new IntegrationError(
          ErrorCode.HTTP_BLOCKED,
          SSRF_BLOCKED_CLIENT_MESSAGE,
        ),
        configEcho,
        cappedRequestBody,
        bodyType,
        method,
        url,
        Date.now() - start,
        credentialQueryNames,
      );
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);
    fetchOptions.signal = controller.signal;
    // [노드 취소 「fetch 자체 타임아웃과의 연쇄」](CLE-EXEC-CANCEL-NODES#fetch-자체-타임아웃과의-연쇄): 노드 취소 신호(context.abortSignal)를
    // 이 요청의 controller 에 잇는다. 지금 이 신호를 만드는 곳은 Parallel cancel-others-on-fail
    // 하나다(규칙 9). 사용자 실행 중지는 신호를 만들지 않아 진행 중인 fetch 를 끊지 않는다.
    // 리스너는 응답 본문까지 읽은 뒤 아래 finally 에서 뗀다. 성공한 요청은 controller 를
    // abort 하지 않으므로 controller 의 abort 이벤트에 정리를 걸면 리스너가 남는다.
    const upstream = context.abortSignal;
    const unlinkUpstream = linkUpstreamAbort(controller, upstream);
    // Follow redirects manually so that a redirect to an internal host does
    // not bypass `assertSafeOutboundUrl` — `followRedirectsSafely` honours up to
    // `MAX_REDIRECT_HOPS` and re-validates each target (shared with the
    // integration connection test). It also drops the integration credentials
    // (headers and query) on hops whose origin differs from the first request.
    fetchOptions.redirect = 'manual';
    // 연결할 때 푼 주소를 같은 대역표로 다시 판정한다(CLE-T-BS1WD1). 리다이렉트 홉도 이 옵션을 물려받는다.
    // `ALLOW_PRIVATE_HOST_TARGETS=true` 면 없어서 전역 dispatcher 를 쓴다.
    const connectGuard = safeOutboundDispatcher();
    if (connectGuard) fetchOptions.dispatcher = connectGuard;

    try {
      let res = await fetch(url, fetchOptions);
      if (authentication === 'integration') {
        const followed = await followRedirectsSafely(
          res,
          url,
          fetchOptions,
          credentials,
        );
        if (followed.blocked) {
          // spec §4.2/§6 — redirect 대상의 SSRF 차단 · 한도 초과 모두 HTTP_BLOCKED. 원본 host/IP 는
          // 서버 로그에만, 클라이언트엔 일반화(preflight 경로와 대칭).
          logger.warn(`SSRF block (http-request redirect): ${followed.reason}`);
          throw new IntegrationError(
            ErrorCode.HTTP_BLOCKED,
            SSRF_BLOCKED_CLIENT_MESSAGE,
          );
        }
        res = followed.response;
        url = followed.url;
      }

      const durationMs = Date.now() - start;

      // 자체 타임아웃 타이머는 본문을 다 읽을 때까지 살려 두고 finally 에서 지운다(Cafe24 · MakeShop 의
      // `readResponseBody` 와 같다). 헤더만 오고 본문이 끝나지 않는 서버도 `timeout` 에서 끊긴다.
      let responseData: unknown;
      if (responseType === 'json') {
        // 파싱할 수 없는 본문은 null 이다. 본문을 읽다가 끊긴 것은 null 로 삼키지 않고 아래 catch 로
        // 올린다. 실행 취소는 다시 던지고, 자체 타임아웃은 헤더 전 타임아웃과 같은 HTTP_TRANSPORT_FAILED 다.
        responseData = await res.json().catch((err: unknown) => {
          if (isUpstreamAbort(err, upstream)) throw err;
          if (controller.signal.aborted) throw err;
          return null;
        });
      } else if (responseType === 'text') {
        responseData = await res.text();
      } else {
        responseData = await res.text();
      }

      const meta = { statusCode: res.status, durationMs };

      if (integration) {
        await this.logUsage(integration, context, {
          status: res.ok ? 'success' : 'failed',
          durationMs,
          error: res.ok
            ? null
            : { code: `HTTP_${res.status}`, message: res.statusText },
          api: { method, path: extractApiPath(url) },
        });
      }

      const responseHeaders = sanitizeResponseHeaders(res.headers);
      const bodyFields = buildBodyOutputFields(
        cappedRequestBody,
        bodyType,
        responseHeaders,
      );
      if (res.ok) {
        return {
          config: configEcho,
          output: { response: responseData, ...bodyFields },
          meta,
          port: 'success',
        };
      }
      // Non-2xx: surface both the raw response (`output.response`) for
      // inspection AND the standardized runtime-error envelope required by
      // CONVENTIONS §3.2. Sanitize embedded credentials before echoing the
      // URL into `details` so workflow authors reading `output.error` can't
      // accidentally persist Basic Auth secrets or the integration's query
      // API key (whatever `key_name` the user chose).
      return {
        config: configEcho,
        output: {
          response: responseData,
          ...bodyFields,
          error: {
            code: res.status >= 500 ? 'HTTP_5XX' : 'HTTP_4XX',
            message: `HTTP ${res.status} ${res.statusText}`,
            details: {
              statusCode: res.status,
              statusText: res.statusText,
              url: sanitizeUrlCredentials(url, credentialQueryNames),
              method,
            },
          },
        },
        meta,
        port: 'error',
      };
    } catch (err: unknown) {
      // [노드 취소](CLE-EXEC-CANCEL#취소-에러-분류) 규칙 19: 노드 취소 신호로 생긴 AbortError 는 error 포트로 보내지 않고 다시 던진다.
      // 엔진이 노드를 cancelled 로 기록한다. 끝난 호출이 아니므로 활동 로그도 남기지 않는다(Cafe24 ·
      // MakeShop 과 같다). 노드 자체 타임아웃의 AbortError 는 upstream 이 열려 있어서 아래
      // HTTP_TRANSPORT_FAILED 로 간다.
      if (isUpstreamAbort(err, upstream)) throw err;
      const durationMs = Date.now() - start;
      // 연결 시점 판정이 막으면 fetch 는 `TypeError('fetch failed')` 로 끝나고 판정은 `cause` 에 있다. 사전 검사
      // 차단과 같은 HTTP_BLOCKED 로 보낸다. 원본 host/IP 는 서버 로그에만 남긴다.
      const connectBlock = findCause(err, SsrfBlockedError);
      if (connectBlock) {
        logger.warn(
          `SSRF block (http-request connect): ${connectBlock.message}`,
        );
      }
      const failure = connectBlock
        ? new IntegrationError(
            ErrorCode.HTTP_BLOCKED,
            SSRF_BLOCKED_CLIENT_MESSAGE,
          )
        : err;
      // redirect hop 의 SSRF 차단은 IntegrationError(HTTP_BLOCKED)로 승격돼 이 catch
      // 에 도달한다 — transport 실패로 오분류하지 말고 그 code/message(일반화)를 보존.
      if (failure instanceof IntegrationError) {
        if (integration) {
          await this.logUsage(integration, context, {
            status: 'failed',
            durationMs,
            error: { code: failure.code, message: failure.message },
            api: { method, path: extractApiPath(url) },
          }).catch(() => {});
        }
        return buildPreflightErrorOutput(
          failure,
          configEcho,
          cappedRequestBody,
          bodyType,
          method,
          url,
          durationMs,
          credentialQueryNames,
        );
      }
      // 전송 오류 문구는 URL 자격증명 등을 품을 수 있어 마스킹해서 내보낸다. 리다이렉트 홉 검사에서 가드가 고장 난
      // 경우는 `outboundBlockReason` 이 고정 문구의 IntegrationError 로 던져 위 분기로 간다(CLE-T-E991S1).
      const message = toLogError(err).message;
      if (integration) {
        await this.logUsage(integration, context, {
          status: 'failed',
          durationMs,
          error: { code: 'HTTP_TRANSPORT_FAILED', message },
          api: { method, path: extractApiPath(url) },
        });
      }
      // Transport failures don't carry a Response, so `response` and
      // `responseHeaders` are omitted. Downstream nodes can detect this via
      // `port === 'error'` + `error.code === 'HTTP_TRANSPORT_FAILED'`. 옛 호환
      // 필드 `output.response.error` 는 2026-11-28 에 걷었다(NERV Task
      // CLE-T-RR16EK, 스펙 CLE-NODE-HTTP-OUTPUT).
      const bodyFields = buildBodyOutputFields(cappedRequestBody, bodyType);
      return {
        config: configEcho,
        output: {
          ...bodyFields,
          error: {
            code: 'HTTP_TRANSPORT_FAILED',
            message,
            details: {
              url: sanitizeUrlCredentials(url, credentialQueryNames),
              method,
            },
          },
        },
        meta: { statusCode: 0, durationMs },
        port: 'error',
      };
    } finally {
      clearTimeout(timeoutId);
      unlinkUpstream();
    }
  }
}

/**
 * Shared `output.*` body-related fields builder. Used at all three return
 * sites (success / non-2xx / transport error) so the contract stays
 * lock-step. `requestBodyType` carries the **evaluated** type (with the
 * `'json'` schema default applied) — Principle 7 + review W-5.
 */
function buildBodyOutputFields(
  capped: { value: unknown; truncated: boolean },
  evaluatedBodyType: string,
  responseHeaders?: Record<string, string>,
): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    requestBodyType: evaluatedBodyType,
  };
  if (capped.value !== undefined) fields.requestBody = capped.value;
  if (capped.truncated) fields.bodyTruncated = true;
  if (responseHeaders !== undefined) fields.responseHeaders = responseHeaders;
  return fields;
}

/**
 * D4 (2026-05-17, plan/in-progress/node-output-redesign) — Integration 4종
 * 모두 send-email 의 catch-all 패턴으로 통일. 종전 HTTP / DB / cafe24 의
 * pre-flight throw (integration resolve / auth build / SSRF guard) 가 노드
 * 실행 실패로 흘렀던 동작을 `port: 'error'` + `output.error.*` envelope 로
 * 변환. transport-error / non-2xx 경로와 동일 envelope 형태를 유지한다.
 */
function buildPreflightErrorOutput(
  err: unknown,
  configEcho: Record<string, unknown>,
  cappedRequestBody: { value: unknown; truncated: boolean },
  bodyType: string,
  method: string,
  url: string,
  durationMs: number,
  credentialQueryNames: readonly string[] = [],
): NodeHandlerOutput {
  const code =
    err instanceof IntegrationError ? err.code : 'INTEGRATION_CALL_FAILED';
  const message = err instanceof Error ? err.message : String(err);
  const bodyFields = buildBodyOutputFields(cappedRequestBody, bodyType);
  return {
    config: configEcho,
    output: {
      ...bodyFields,
      error: {
        code,
        message,
        details: {
          url: sanitizeUrlCredentials(url, credentialQueryNames),
          method,
        },
      },
    },
    meta: { statusCode: 0, durationMs },
    port: 'error',
  };
}

/**
 * Re-run dry-run preview of the request body (spec §7). Returns the first
 * ~200 chars of the wire-shaped request body as a string, or `undefined`
 * when there is no body (GET/HEAD or `body` omitted) so the caller can drop
 * the field entirely. `FormData` isn't stringifiable, so we record a small
 * placeholder listing the part keys rather than leaking values.
 */
const DRY_RUN_BODY_PREVIEW_LIMIT = 200;
function previewRequestBody(
  body: BodyInit | null | undefined,
): string | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') {
    return body.slice(0, DRY_RUN_BODY_PREVIEW_LIMIT);
  }
  if (body instanceof URLSearchParams) {
    return body.toString().slice(0, DRY_RUN_BODY_PREVIEW_LIMIT);
  }
  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const keys = [...body.keys()];
    return `[multipart form-data: ${keys.join(', ')}]`.slice(
      0,
      DRY_RUN_BODY_PREVIEW_LIMIT,
    );
  }
  return undefined;
}

/**
 * Best-effort serialisation of the request body for echoing on
 * `output.requestBody`. Mirrors the shape that hit the wire — JSON / form /
 * raw all become inspectable values without re-parsing the network frame.
 * `FormData` isn't JSON-serialisable so we record the {key,value} entries
 * the user supplied (after `toKeyValueEntries` would normalise them).
 */
function serializeEvaluatedBody(body: unknown, bodyType: string): unknown {
  if (body === undefined) return undefined;
  if (bodyType === 'form-data') {
    const entries: Record<string, string> = {};
    for (const [k, v] of toKeyValueEntries(body)) {
      entries[k] = v;
    }
    return entries;
  }
  return body;
}

/**
 * Normalize config values that the schema declares as
 * `Array<{ key, value }>` but callers may legacy-pass as
 * `Record<string, string>`. Empty keys are dropped so malformed rows
 * in the UI don't produce invalid headers.
 */
function toKeyValueRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of toKeyValueEntries(value)) {
    out[k] = v;
  }
  return out;
}

function toKeyValueEntries(value: unknown): Array<[string, string]> {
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
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]): [string, string] => [
        stripCrlf(k).trim(),
        stripCrlf(stringifyScalar(v)),
      ])
      .filter(([k]) => k.length > 0);
  }
  return [];
}

// Strip CR/LF from header-like values to prevent HTTP header injection when
// the workflow author can influence the key or value via expressions.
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

function buildHttpCredentials(
  authType: string,
  raw: Record<string, unknown>,
): { credentials: HttpCredentials; baseUrl: string | undefined } {
  const result = resolveHttpCredentials(authType, raw);
  if (!result.ok) throw new IntegrationError(result.code, result.message);
  return { credentials: result.credentials, baseUrl: result.baseUrl };
}

/**
 * If the config URL is absolute (starts with `http://` or `https://`), use
 * it verbatim. Otherwise, prefix with `base_url` (if provided). Trims a
 * trailing slash from `base_url` and a leading slash from `configUrl` so
 * the join point yields exactly one `/`. Slashes inside the path are left
 * untouched.
 */
function resolveUrl(baseUrl: string | undefined, configUrl: string): string {
  if (/^https?:\/\//i.test(configUrl)) return configUrl;
  if (!baseUrl) return configUrl;
  return `${baseUrl.replace(/\/+$/, '')}/${configUrl.replace(/^\/+/, '')}`;
}

/**
 * INT-US-05 — `IntegrationUsageLog.api_path` 용 host+path 추출. query string
 * 은 (a) endpoint 단위 그룹화를 깨고 (b) PII/credentials 가 흘러들 수 있어
 * 항상 제거한다. absolute URL 이면 `host+pathname`, relative URL 이면
 * path-only fallback (baseUrl 미해소 케이스).
 */
export function extractApiPath(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    // relative URL fallback: strip query string and fragment
    const q = url.indexOf('?');
    const h = url.indexOf('#');
    const candidates = [q, h].filter((i) => i !== -1);
    const end = candidates.length > 0 ? Math.min(...candidates) : url.length;
    return url.slice(0, end);
  }
}
