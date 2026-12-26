import type { IntegrationsService } from '../../../modules/integrations/integrations.service.js';
import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import { MCP_ERROR_CODES } from '../../../modules/mcp/mcp-error-codes.js';
import type { McpClientService } from '../../../modules/mcp/mcp-client.service.js';
import { isAbortErrorLike } from '../../core/abort-error.util.js';
import { isHttpFailureStatus } from '../_base/http-failure-status.util.js';
import { IntegrationError } from '../_base/integration-error.js';
import type { Cafe24ApiClient } from '../cafe24/cafe24-api.client.js';
import type { MakeshopApiClient } from '../makeshop/makeshop-api.client.js';
import { createCafe24Adapter } from './cafe24-operation.js';
import {
  EMAIL_LABEL,
  EMAIL_SEND_FAILED,
  EmailOperationCall,
} from './email-operation.js';
import { SmtpTransportPool } from './email-transport.js';
import { HTTP_LABEL, HttpOperationCall } from './http-operation.js';
import { HTTP_TRANSPORT_FAILED } from './http-transport.js';
import {
  type ApiIdentity,
  type EmailOpCall,
  type EmailOpTarget,
  type HttpOpCall,
  type HttpOpTarget,
  type McpOpTarget,
  type OpCall,
  type OpContext,
  type OpDescription,
  type OpEffect,
  type OpFailure,
  type OpResult,
  type OpScopeStatus,
  type OperationOpCall,
  type OperationOpResponse,
  type OperationOpTarget,
  type OperationService,
  type OpService,
  type OpTarget,
  isOpFailure,
} from './integration-ops.types.js';
import {
  checkIntegrationUsable,
  recordIntegrationUsage,
} from './integration-usage.js';
import { createMakeshopAdapter } from './makeshop-operation.js';
import { MCP_LABEL, McpOperationCall } from './mcp-operation.js';
import { scopeStatusOf } from './scope-status.js';
import {
  deadlineMessage,
  isDeadlineInterruption,
  isDeadlineSignal,
} from './op-deadline.js';
import {
  type AssembledRequest,
  type ClassifiedClientError,
  type FoundOperation,
  type OperationShape,
  type ServiceAdapter,
  type ServiceResponse,
  assembleRequest,
} from './service-adapter.js';
import { WEBHOOK_LABEL, WebhookOperationCall } from './webhook-operation.js';

export interface IntegrationOpsOptions {
  /** 활동 로그를 남길 서비스. 없으면 남기지 않는다(단위 테스트 · 서비스 없는 환경). */
  integrationsService?: IntegrationsService;
  cafe24Client?: Cafe24ApiClient;
  makeshopClient?: MakeshopApiClient;
  mcpClient?: McpClientService;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function failure(
  code: string,
  message: string,
  requestSent: boolean,
  extra: Omit<OpFailure, 'kind' | 'code' | 'message' | 'requestSent'> = {},
): OpFailure {
  return { kind: 'failed', code, message, requestSent, ...extra };
}

/**
 * 도구 경로 규칙의 2xx 밖 응답 코드. 401 · 403 은 인증 실패, 429 는 한도 초과고 나머지는 노드 규칙과 같다
 * ([CLE-NODE-INT-COMMON-OPS-RESULT] 「도구 경로 규칙」).
 */
function toolStatusCode(
  adapter: ServiceAdapter<OperationShape>,
  status: number,
): string {
  if (status === 401 || status === 403) return adapter.authFailedCode;
  if (status === 429) return adapter.rateLimitedCode;
  return adapter.codeForStatus(status);
}

/**
 * 도구 경로 규칙의 클라이언트 예외 코드. 분류한 인증 · 한도 · 전송 실패는 같은 코드고 나머지(불완전한 자격 증명,
 * `IntegrationError`, 분류하지 못한 예외)는 `*_CALL_FAILED` 다.
 */
function toolClientErrorCode(
  adapter: ServiceAdapter<OperationShape>,
  classified: ClassifiedClientError,
): string {
  if (classified.unclassified) return adapter.callFailedCode;
  const kept = [
    adapter.authFailedCode,
    adapter.rateLimitedCode,
    adapter.transportFailedCode,
  ];
  return kept.includes(classified.code)
    ? classified.code
    : adapter.callFailedCode;
}

/**
 * 호출자 시한으로 끊긴 결과. 코드는 `*_TRANSPORT_FAILED` 이고 `timedOut: true` 다. 연속 전송 실패로 세지 않는다
 * (API 클라이언트는 호출자 신호로 끊긴 요청을 세지 않는다).
 */
function deadlineFailure(
  adapter: Pick<
    ServiceAdapter<OperationShape>,
    'transportFailedCode' | 'label'
  >,
  requestSent: boolean,
  details?: Record<string, unknown>,
): OpFailure {
  return failure(
    adapter.transportFailedCode,
    deadlineMessage(adapter.label),
    requestSent,
    { timedOut: true, ...(details ? { details } : {}) },
  );
}

/** 어댑터가 없는 대상의 `deadlineFailure` 인자. */
const DIRECT_DEADLINES = {
  http: { transportFailedCode: HTTP_TRANSPORT_FAILED, label: HTTP_LABEL },
  email: { transportFailedCode: EMAIL_SEND_FAILED, label: EMAIL_LABEL },
  webhook: { transportFailedCode: HTTP_TRANSPORT_FAILED, label: WEBHOOK_LABEL },
  mcp: { transportFailedCode: MCP_ERROR_CODES.TIMEOUT, label: MCP_LABEL },
} satisfies Record<
  Exclude<OpService, OperationService>,
  Parameters<typeof deadlineFailure>[0]
>;

/**
 * 통합 operation 실행 층([CLE-NODE-INT-COMMON-OPS]). Cafe24 · MakeShop operation 하나를 찾아 검사 · 조립 · 호출 ·
 * 분류하고 활동 로그를 남긴다. HTTP 요청(`http-operation.ts`) · 이메일(`email-operation.ts`) · 웹훅
 * (`webhook-operation.ts`) · MCP 도구(`mcp-operation.ts`) 하나도 같은 계약으로 보낸다. 노드 출력 · 도구 결과의 겉모양은 호출자가 만든다.
 *
 * `IntegrationOpsModule`(`integration-ops.module.ts`)이 Nest provider 로 등록해 AI 에이전트 브리지와 SOP 도구 실행기가
 * 주입받는다. Cafe24 · MakeShop · HTTP Request · Send Email 노드 핸들러는 아직 저마다 만들어 쓴다. 상태는 SMTP 연결 풀
 * 하나뿐이고 인스턴스를 만든 쪽이 `close` 로 닫는다.
 */
export class IntegrationOps {
  private readonly adapters: Record<
    OperationService,
    ServiceAdapter<OperationShape>
  >;
  private readonly smtpPool = new SmtpTransportPool();

  constructor(private readonly options: IntegrationOpsOptions = {}) {
    this.adapters = {
      cafe24: createCafe24Adapter(options.cafe24Client),
      makeshop: createMakeshopAdapter(options.makeshopClient),
    };
  }

  /**
   * 통합 없이 operation 을 찾고 `api` · `effect` 를 정한다. API 클라이언트가 없으면
   * `INTEGRATION_SERVICE_UNAVAILABLE`, 모르는 operation 이면 `*_UNKNOWN_OPERATION` 실패다.
   *
   * HTTP · 이메일 · 웹훅은 찾을 operation 이 없어 실패하지 않는다. MCP 도구는 서버에 물어야 알 수 있어 여기서는
   * 클라이언트가 있는지만 본다. HTTP 는 `GET` · `HEAD` 만 읽기고 이메일 · 웹훅 · MCP 는 늘 쓰기다.
   */
  begin(target: HttpOpTarget, ctx: OpContext): HttpOpCall;
  begin(target: EmailOpTarget, ctx: OpContext): EmailOpCall;
  begin(target: OperationOpTarget, ctx: OpContext): OperationOpCall | OpFailure;
  begin(target: OpTarget, ctx: OpContext): OpCall | OpFailure;
  begin(target: OpTarget, ctx: OpContext): OpCall | OpFailure {
    const { integrationsService } = this.options;
    switch (target.service) {
      case 'http':
        return new HttpOperationCall(target, ctx, integrationsService);
      case 'email':
        return new EmailOperationCall(
          target,
          ctx,
          integrationsService,
          this.smtpPool,
        );
      case 'webhook':
        return new WebhookOperationCall(target, ctx, integrationsService);
      case 'mcp':
        return this.beginMcp(target, ctx);
      default:
        return this.beginOperation(target, ctx);
    }
  }

  private beginMcp(target: McpOpTarget, ctx: OpContext): OpCall | OpFailure {
    const { integrationsService, mcpClient } = this.options;
    if (!mcpClient) {
      return failure(
        'INTEGRATION_SERVICE_UNAVAILABLE',
        'MCP client is not available in this environment',
        false,
      );
    }
    return new McpOperationCall(target, ctx, integrationsService, mcpClient);
  }

  private beginOperation(
    target: OperationOpTarget,
    ctx: OpContext,
  ): OperationOpCall | OpFailure {
    const adapter = this.adapters[target.service];
    if (!adapter.hasClient) {
      return failure(
        'INTEGRATION_SERVICE_UNAVAILABLE',
        adapter.clientUnavailableMessage,
        false,
      );
    }
    const found = adapter.find(target.operationId, target.resource);
    if (!found) {
      return failure(
        adapter.unknownOperationCode,
        target.resource !== undefined
          ? `operation "${target.operationId}" not defined for resource "${target.resource}"`
          : `operation "${target.operationId}" not defined for ${adapter.label}`,
        false,
      );
    }
    const effect: OpEffect =
      adapter.isWrite(found.operation) || target.declaredEffect === 'write'
        ? 'write'
        : 'read';
    return new ServiceOpCall(
      adapter,
      found,
      effect,
      target,
      ctx,
      this.options.integrationsService,
    );
  }

  /**
   * 표준 순서 하나로 부른다. `begin` → `validate` → 모의 판정 → `acquire` · `attach` → `send`.
   *
   * 노드(`runOperationNode`)는 `begin` → 모의 판정 → `validate` 순서라 이 순서와 다르다. 의도된 차이다.
   * [CLE-NODE-INT-COMMON-OPS] 「호출자별 순서」가 호출자마다 정한다. 노드는 필수 필드가 빠진 쓰기도 dry-run 에서
   * 모의 출력을 내야 하고(추출 전 핸들러와 같은 동작), 이 메서드의 호출자는 모의 판정 전에 입력 오류를 알려야 한다.
   * 두 순서는 `integration-ops.spec.ts` 와 `operation-node.spec.ts` 가 각각 고정한다.
   *
   * `acquire` 가 돌려준 `OpFailure` 는 그대로 낸다. `acquire` 가 `IntegrationError` 를 던지면 그 코드를, 그 밖의 예외면
   * `INTEGRATION_CALL_FAILED` 를 싣는다. 모두 `requestSent: false` 이고 활동 로그는 남기지 않는다.
   */
  async run(
    target: OpTarget,
    ctx: OpContext,
    acquire: () => Promise<Integration | OpFailure>,
  ): Promise<OpResult> {
    const call = this.begin(target, ctx);
    if (isOpFailure(call)) return call;
    const invalid = await call.validate();
    if (invalid) return invalid;
    if (call.shouldMock()) {
      return { kind: 'mocked', wouldHaveCalled: call.preview() };
    }

    let acquired: Integration | OpFailure;
    try {
      acquired = await acquire();
    } catch (err) {
      if (isDeadlineInterruption(err, ctx.signal)) {
        return deadlineFailure(
          isOperationTarget(target)
            ? this.adapters[target.service]
            : DIRECT_DEADLINES[target.service],
          false,
        );
      }
      if (isAbortErrorLike(err)) throw err;
      return err instanceof IntegrationError
        ? failure(err.code, err.message, false)
        : failure('INTEGRATION_CALL_FAILED', errorMessage(err), false);
    }
    if (isOpFailure(acquired)) return acquired;

    const unusable = await call.attach(acquired);
    if (unusable) return unusable;
    return call.send();
  }

  /** 통합 하나의 SMTP 연결을 닫는다. 자격 증명이 바뀌면 다음 전송이 알아서 새로 연결하므로 부르지 않아도 된다. */
  closeEmailTransport(integrationId: string): void {
    this.smtpPool.invalidate(integrationId);
  }

  /** 열어 둔 SMTP 연결을 모두 닫는다. 인스턴스를 만든 쪽이 끝날 때 부른다. */
  close(): void {
    this.smtpPool.close();
  }

  /**
   * operation 의 `api` · `effect` · 권한 범위 · 응답 필드. 클라이언트 · 통합 없이 메타데이터만 본다.
   * 모르는 operation 이면 `null`.
   */
  describe(
    service: OperationService,
    operationId: string,
  ): OpDescription | null {
    const adapter = this.adapters[service];
    const found = adapter.find(operationId);
    if (!found) return null;
    const responseFields = adapter.responseFields?.(found);
    return {
      api: apiIdentityOf(service, found),
      effect: adapter.isWrite(found.operation) ? 'write' : 'read',
      requiredScope: adapter.requiredScope(found),
      ...(responseFields ? { responseFields } : {}),
    };
  }

  /**
   * 통합 자격 증명이 operation 의 권한 범위를 받았는지([CLE-NODE-INT-COMMON-OPS-RESULT] 「권한 범위」). 모르는
   * operation 은 `missing` 이다. `send` · `run` 은 이 값을 보지 않는다.
   */
  scopeStatus(
    integration: Integration,
    service: OperationService,
    operationId: string,
  ): OpScopeStatus {
    return scopeStatusOf(
      integration,
      this.describe(service, operationId)?.requiredScope ?? null,
    );
  }
}

function isOperationTarget(target: OpTarget): target is OperationOpTarget {
  return target.service === 'cafe24' || target.service === 'makeshop';
}

function apiIdentityOf(
  service: OperationService,
  { resource, operation }: FoundOperation<OperationShape>,
): ApiIdentity {
  return {
    label: `${service}.${resource}.${operation.id}`,
    method: operation.method,
    path: operation.path,
  };
}

type CallStage = 'begun' | 'validated' | 'attached';

/** `begin` 이 돌려주는 호출. 단계 순서(`validate` → `attach` → `send`)를 어기면 프로그래밍 오류로 던진다. */
class ServiceOpCall implements OperationOpCall {
  readonly api: ApiIdentity;
  private readonly startedAt = Date.now();
  private readonly label: string;
  private stage: CallStage = 'begun';
  private pageQuery: Record<string, unknown> = {};
  private integration: Integration | undefined;

  constructor(
    private readonly adapter: ServiceAdapter<OperationShape>,
    private readonly found: FoundOperation<OperationShape>,
    readonly effect: OpEffect,
    private readonly target: OperationOpTarget,
    private readonly ctx: OpContext,
    private readonly integrationsService: IntegrationsService | undefined,
  ) {
    this.api = apiIdentityOf(adapter.service, found);
    this.label = `${found.resource}.${found.operation.id}`;
  }

  shouldMock(): boolean {
    if (this.ctx.dryRun === 'all') return true;
    return this.ctx.dryRun === 'writes' && this.effect === 'write';
  }

  preview(): Record<string, unknown> {
    return {
      operation: this.found.operation.id,
      method: this.found.operation.method,
      resource: this.found.resource,
    };
  }

  validate(): Promise<OpFailure | null> {
    const checked = this.adapter.validate(
      this.found.operation,
      this.target.params,
      this.target.pagination,
      this.label,
    );
    if ('problem' in checked) {
      const { code, message, invalidInput } = checked.problem;
      return Promise.resolve(
        failure(code, message, false, invalidInput ? { invalidInput } : {}),
      );
    }
    this.pageQuery = checked.pageQuery;
    this.stage = 'validated';
    return Promise.resolve(null);
  }

  async attach(integration: Integration): Promise<OpFailure | null> {
    if (this.stage !== 'validated') {
      throw new Error('OpCall.attach() must follow a passing validate()');
    }
    const problem = checkIntegrationUsable(integration, this.adapter.service);
    if (problem) {
      return this.fail(
        integration,
        failure(problem.code, problem.message, false),
      );
    }
    this.integration = integration;
    this.stage = 'attached';
    return null;
  }

  async send(): Promise<OperationOpResponse | OpFailure> {
    const integration = this.integration;
    if (this.stage !== 'attached' || !integration) {
      throw new Error('OpCall.send() must follow a passing attach()');
    }
    const identity = this.adapter.identityDetails(integration);

    // 도구 경로 규칙은 쇼핑몰 식별자 형식을 보지 않는다([CLE-NODE-INT-COMMON-OPS-RESULT] 「도구 경로 규칙」).
    const credentialProblem = this.toolRules
      ? null
      : this.adapter.checkCredentials(integration);
    if (credentialProblem) {
      return this.failWith(
        integration,
        identity,
        credentialProblem.code,
        credentialProblem.message,
        false,
      );
    }

    const built = this.buildRequest(identity);
    if (isOpFailure(built)) return this.fail(integration, built);

    // 보내기 전에 시한이 지났으면 보내지 않고 활동 로그도 남기지 않는다.
    if (isDeadlineSignal(this.ctx.signal)) {
      return deadlineFailure(this.adapter, false, identity);
    }

    const response = await this.dispatch(integration, built, identity);
    if (isOpFailure(response)) return response;

    // 자동 추종 뒤에도 남은 3xx 도 실패다(CLE-T-8SCV17).
    if (isHttpFailureStatus(response.status)) {
      return this.fail(integration, this.httpFailure(response, identity));
    }

    const durationMs = this.elapsed();
    await recordIntegrationUsage(
      this.integrationsService,
      integration,
      this.ctx,
      {
        status: 'success',
        durationMs,
        api: this.api,
      },
    );
    return {
      kind: 'response',
      status: response.status,
      body: response.body,
      meta: response.meta,
      durationMs,
    };
  }

  /** 요청을 조립한다. 조립하지 못하면 보내지 않은 실패(`requestSent: false`)를 돌려준다. 기록은 호출자가 한다. */
  private buildRequest(
    identity: Record<string, unknown>,
  ): AssembledRequest | OpFailure {
    try {
      const assembled = assembleRequest(
        this.found.operation,
        this.target.params,
        this.pageQuery,
      );
      if (assembled.unresolved.length > 0) {
        // 접두 `*_UNRESOLVED_PATH_PARAM:` 은 메시지일 뿐 코드가 아니다. 코드는 INTEGRATION_CALL_FAILED 다.
        return failure(
          'INTEGRATION_CALL_FAILED',
          this.adapter.unresolvedPathMessage(
            this.found.operation.id,
            assembled.unresolved,
          ),
          false,
          { details: identity },
        );
      }
      return assembled.request;
    } catch (err) {
      // 경로 값 인코딩 실패(짝 없는 서로게이트 등). 요청은 나가지 않았다.
      return failure('INTEGRATION_CALL_FAILED', errorMessage(err), false, {
        details: identity,
      });
    }
  }

  /**
   * 클라이언트로 보낸다. 예외는 여기서 분류하고 활동 로그에 한 줄 남긴 실패로 돌려준다. 취소(`AbortError`)는 그대로
   * 던진다.
   */
  private async dispatch(
    integration: Integration,
    request: AssembledRequest,
    identity: Record<string, unknown>,
  ): Promise<ServiceResponse | OpFailure> {
    try {
      return await this.adapter.call(
        integration,
        request,
        this.ctx.signal,
        this.ctx.timeoutMs,
        this.ctx.rateLimitRetry,
      );
    } catch (err) {
      if (isDeadlineInterruption(err, this.ctx.signal)) {
        return this.fail(
          integration,
          deadlineFailure(this.adapter, true, identity),
        );
      }
      // 취소는 결과가 아니다. 엔진이 노드 실행의 상태(`cancelled` · `failed`)를 정하도록 그대로 던지고 활동 로그를 남기지
      // 않는다([노드 취소](CLE-EXEC-CANCEL#취소-에러-분류) 규칙 19 · 23).
      if (isAbortErrorLike(err)) throw err;
      const classified = this.adapter.classifyClientError(
        err,
        integration,
        this.ctx.nodeId,
      );
      const code = this.toolRules
        ? toolClientErrorCode(this.adapter, classified)
        : classified.code;
      return this.fail(
        integration,
        failure(code, classified.message, true, {
          ...(classified.status !== undefined
            ? { status: classified.status }
            : {}),
          ...(classified.response !== undefined
            ? { response: classified.response }
            : {}),
          ...(classified.unclassified ? { unclassified: true } : {}),
          ...(classified.retryAfterMs !== undefined
            ? { retryAfterMs: classified.retryAfterMs }
            : {}),
          details: { ...identity, ...classified.details },
        }),
      );
    }
  }

  /** 2xx 밖 응답을 실패로 바꾼다. 상태 · 본문 · 호출 한도 값 · 상대 에러를 싣는다. */
  private httpFailure(
    response: ServiceResponse,
    identity: Record<string, unknown>,
  ): OpFailure {
    return failure(
      this.toolRules
        ? toolStatusCode(this.adapter, response.status)
        : this.adapter.codeForStatus(response.status),
      `${this.adapter.label} API returned ${response.status}`,
      true,
      {
        fromResponse: true,
        status: response.status,
        response: response.body,
        details: {
          statusCode: response.status,
          ...identity,
          ...this.adapter.errorBodyDetails(response.body),
        },
        meta: response.meta,
      },
    );
  }

  /** 서비스 식별 정보를 `details` 로 싣는 실패를 만들어 기록하고 돌려준다. */
  private failWith(
    integration: Integration,
    identity: Record<string, unknown>,
    code: string,
    message: string,
    requestSent: boolean,
  ): Promise<OpFailure> {
    return this.fail(
      integration,
      failure(code, message, requestSent, { details: identity }),
    );
  }

  private get toolRules(): boolean {
    return this.ctx.rules === 'tool';
  }

  private elapsed(): number {
    return Date.now() - this.startedAt;
  }

  /** 통합을 받은 뒤의 실패를 활동 로그에 한 줄 남기고 그대로 돌려준다. */
  private async fail(
    integration: Integration,
    result: OpFailure,
  ): Promise<OpFailure> {
    await recordIntegrationUsage(
      this.integrationsService,
      integration,
      this.ctx,
      {
        status: 'failed',
        durationMs: this.elapsed(),
        error: { code: result.code, message: result.message },
        api: this.api,
      },
    );
    return result;
  }
}
