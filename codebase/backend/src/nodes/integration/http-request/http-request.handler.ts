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
} from '../_base/integration-handler-base.js';
import { truncateBodyForOutput } from '../../core/truncate-output.util.js';
import { isDryRun, buildDryRunMock } from '../../core/dry-run.util.js';
import { IntegrationsService } from '../../../modules/integrations/integrations.service.js';
import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import { IntegrationOps } from '../_ops/integration-ops.js';
import type { HttpOpFailure } from '../_ops/integration-ops.types.js';
import {
  sanitizeUrlCredentials,
  toKeyValueEntries,
} from '../_ops/http-operation.js';
import { httpRequestNodeMetadata } from './http-request.schema.js';

/**
 * HTTP Request 노드 핸들러. 설정을 해석하고 출력을 만든다. 요청은 통합 operation 실행 층의 HTTP 전송 경로
 * (`_ops/http-operation.ts`)로 보낸다. 실행 흐름은 [HTTP Request 노드 — 실행 로직](CLE-NODE-HTTP-EXEC)이 정본이다.
 */
export class HttpRequestHandler
  extends IntegrationHandlerBase
  implements NodeHandler
{
  private readonly ops: IntegrationOps;

  constructor(integrationsService?: IntegrationsService) {
    super(integrationsService);
    this.ops = new IntegrationOps({ integrationsService });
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
    const failed = (failure: HttpOpFailure): NodeHandlerOutput =>
      buildFailureOutput(failure, configEcho, cappedRequestBody, bodyType);

    const start = Date.now();
    const call = this.ops.begin(
      {
        service: 'http',
        request: {
          method,
          url: initialUrl,
          query: queryParams,
          headers: userHeaders,
          body,
          bodyType,
          responseType,
          // 3xx 는 통합 인증에서만 따라간다. 통합 id 가 비어 통합을 붙이지 않은 경우도 따라간다(추출 전 동작).
          followRedirects: authentication === 'integration',
        },
      },
      {
        nodeExecutionId: context.nodeExecutionId,
        workflowId: context.workflowId,
        nodeId: context.nodeId,
        // 노드 종류로 늘 부수효과로 본다([CLE-NODE-INT-COMMON-OPS] 「dry-run 판정」).
        dryRun: isDryRun(context) ? 'all' : 'off',
        signal: context.abortSignal,
        timeoutMs: timeout,
      },
    );

    // 통합 인증이면 통합을 얻어 붙인다. 활동 로그는 얻은 통합에만 남는다. 얻기 전에 끝난 실패(서비스 없음 ·
    // 워크스페이스 확인 · 조회 거절 · 조회 중 일시 오류)는 기록하지 않는다(REQ-INTMGMT-053 · 062).
    if (authentication === 'integration' && integrationId) {
      if (!this.integrationsService) {
        // D4 (2026-05-17) — 모든 IntegrationError 와 환경 오류를 port:'error' 로 낸다. base_url 을 잇기 전이라 설정
        // URL 그대로 싣는다.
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
      let integration: Integration;
      try {
        integration = await this.acquireIntegration(integrationId, context);
      } catch (err) {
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
      const unusable = await call.attach(integration);
      if (unusable) return failed(unusable);
    }

    // 재실행 dry-run([dry-run](CLE-EXEC-RERUN-DRYRUN))에서는 실제 요청을 보내지 않고 성공 포트의 모의 출력을 낸다.
    // 사설망 검사 전에 갈라진다. 요청이 나가지 않아 막을 것이 없다. `wouldHaveCalled` 에는 메서드 · 자격 증명 query 를
    // 붙이기 전 URL(가린 값) · 본문 앞부분만 싣는다.
    if (call.shouldMock()) {
      return {
        config: configEcho,
        output: buildDryRunMock('http_request', call.preview()),
        meta: { statusCode: 0, durationMs: Date.now() - start },
        port: 'success',
      };
    }

    // 노드 취소 신호로 끊긴 요청은 실행 층이 다시 던진다. 노드 실행의 상태는 엔진이 정한다. 서버가 끊은 중단이면 `failed`
    // 이고 그 밖에는 `cancelled` 다([노드 취소](CLE-EXEC-CANCEL#취소-에러-분류) 규칙 19 · 23).
    const result = await call.send();
    if (result.kind === 'failed') return failed(result);
    return {
      config: configEcho,
      output: {
        response: result.body,
        ...buildBodyOutputFields(cappedRequestBody, bodyType, result.headers),
      },
      meta: { statusCode: result.status, durationMs: result.durationMs },
      port: 'success',
    };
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
 * 통합을 얻기 전에 끝난 실패의 출력(D4, 2026-05-17). 실행 층 실패의 출력({@link buildFailureOutput})과 겉모양이
 * 같다.
 */
function buildPreflightErrorOutput(
  err: unknown,
  configEcho: Record<string, unknown>,
  cappedRequestBody: { value: unknown; truncated: boolean },
  bodyType: string,
  method: string,
  url: string,
  durationMs: number,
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
          url: sanitizeUrlCredentials(url),
          method,
        },
      },
    },
    meta: { statusCode: 0, durationMs },
    port: 'error',
  };
}

/**
 * 실행 층 실패의 출력. 응답을 받은 실패(2xx 가 아닌 상태)는 응답 본문 · 헤더를 함께 싣고 `meta.statusCode` 가 그
 * 상태다. 응답 없이 끝난 실패는 응답 필드가 없고 `meta.statusCode` 가 0 이다.
 */
function buildFailureOutput(
  failure: HttpOpFailure,
  configEcho: Record<string, unknown>,
  cappedRequestBody: { value: unknown; truncated: boolean },
  bodyType: string,
): NodeHandlerOutput {
  const responded = failure.status !== undefined;
  return {
    config: configEcho,
    output: {
      ...(responded ? { response: failure.response } : {}),
      ...buildBodyOutputFields(cappedRequestBody, bodyType, failure.headers),
      error: {
        code: failure.code,
        message: failure.message,
        details: failure.details,
      },
    },
    meta: { statusCode: failure.status ?? 0, durationMs: failure.durationMs },
    port: 'error',
  };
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
