import type { IntegrationsService } from '../../../modules/integrations/integrations.service.js';
import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import { isAbortErrorLike } from '../../core/abort-error.util.js';
import { isHttpFailureStatus } from '../_base/http-failure-status.util.js';
import { IntegrationError } from '../_base/integration-error.js';
import type { Cafe24ApiClient } from '../cafe24/cafe24-api.client.js';
import type { MakeshopApiClient } from '../makeshop/makeshop-api.client.js';
import { createCafe24Adapter } from './cafe24-operation.js';
import {
  type ApiIdentity,
  type OpCall,
  type OpContext,
  type OpDescription,
  type OpEffect,
  type OpFailure,
  type OpResponse,
  type OpResult,
  type OpService,
  type OpTarget,
  isOpFailure,
} from './integration-ops.types.js';
import {
  checkIntegrationUsable,
  recordIntegrationUsage,
} from './integration-usage.js';
import { createMakeshopAdapter } from './makeshop-operation.js';
import {
  type AssembledRequest,
  type FoundOperation,
  type OperationShape,
  type ServiceAdapter,
  type ServiceResponse,
  assembleRequest,
} from './service-adapter.js';

export interface IntegrationOpsOptions {
  /** 활동 로그를 남길 서비스. 없으면 남기지 않는다(단위 테스트 · 서비스 없는 환경). */
  integrationsService?: IntegrationsService;
  cafe24Client?: Cafe24ApiClient;
  makeshopClient?: MakeshopApiClient;
}

/** 이름이 `TimeoutError` 인 이유로 끊긴 신호인지. 호출자가 건 시한이다. */
function isDeadlineSignal(signal: AbortSignal | undefined): boolean {
  if (!signal?.aborted) return false;
  const reason: unknown = signal.reason;
  return (
    typeof reason === 'object' &&
    reason !== null &&
    (reason as { name?: unknown }).name === 'TimeoutError'
  );
}

/** `err` 가 호출자 시한으로 끊긴 데서 나온 예외인지. 클라이언트는 중단을 `AbortError` 로 던진다. */
function isDeadlineInterruption(
  err: unknown,
  signal: AbortSignal | undefined,
): boolean {
  return (
    isDeadlineSignal(signal) &&
    (isAbortErrorLike(err) || err === signal?.reason)
  );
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
 * 호출자 시한으로 끊긴 결과. 코드는 `*_TRANSPORT_FAILED` 이고 `timedOut: true` 다. 연속 전송 실패로 세지 않는다
 * (API 클라이언트는 호출자 신호로 끊긴 요청을 세지 않는다).
 */
function deadlineFailure(
  adapter: ServiceAdapter<OperationShape>,
  requestSent: boolean,
  details?: Record<string, unknown>,
): OpFailure {
  return failure(
    adapter.transportFailedCode,
    `${adapter.label} call stopped by the caller deadline`,
    requestSent,
    { timedOut: true, ...(details ? { details } : {}) },
  );
}

/**
 * 통합 operation 실행 층([CLE-NODE-INT-COMMON-OPS]). Cafe24 · MakeShop operation 하나를 찾아 검사 · 조립 · 호출 ·
 * 분류하고 활동 로그를 남긴다. 노드 출력 · 도구 결과의 겉모양은 호출자가 만든다.
 *
 * 지금은 Cafe24 · MakeShop 노드 핸들러가 저마다 만들어 쓴다. 브리지 · SOP 실행기가 붙는 단계에서 Nest provider 로
 * 등록한다.
 */
export class IntegrationOps {
  private readonly adapters: Record<OpService, ServiceAdapter<OperationShape>>;

  constructor(private readonly options: IntegrationOpsOptions = {}) {
    this.adapters = {
      cafe24: createCafe24Adapter(options.cafe24Client),
      makeshop: createMakeshopAdapter(options.makeshopClient),
    };
  }

  /**
   * 통합 없이 operation 을 찾고 `api` · `effect` 를 정한다. API 클라이언트가 없으면
   * `INTEGRATION_SERVICE_UNAVAILABLE`, 모르는 operation 이면 `*_UNKNOWN_OPERATION` 실패다.
   */
  begin(target: OpTarget, ctx: OpContext): OpCall | OpFailure {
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
        return deadlineFailure(this.adapters[target.service], false);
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

  /** operation 의 `api` · `effect` · 권한 범위. 클라이언트 · 통합 없이 메타데이터만 본다. 모르는 operation 이면 `null`. */
  describe(service: OpService, operationId: string): OpDescription | null {
    const adapter = this.adapters[service];
    const found = adapter.find(operationId);
    if (!found) return null;
    return {
      api: apiIdentityOf(service, found),
      effect: adapter.isWrite(found.operation) ? 'write' : 'read',
      requiredScope: adapter.requiredScope(found),
    };
  }
}

function apiIdentityOf(
  service: OpService,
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
class ServiceOpCall implements OpCall {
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
    private readonly target: OpTarget,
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
      return Promise.resolve(
        failure(checked.problem.code, checked.problem.message, false),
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

  async send(): Promise<OpResponse | OpFailure> {
    const integration = this.integration;
    if (this.stage !== 'attached' || !integration) {
      throw new Error('OpCall.send() must follow a passing attach()');
    }
    const identity = this.adapter.identityDetails(integration);

    const credentialProblem = this.adapter.checkCredentials(integration);
    if (credentialProblem) {
      return this.fail(
        integration,
        failure(credentialProblem.code, credentialProblem.message, false, {
          details: identity,
        }),
      );
    }

    let request: AssembledRequest;
    try {
      const assembled = assembleRequest(
        this.found.operation,
        this.target.params,
        this.pageQuery,
      );
      if (assembled.unresolved.length > 0) {
        // 접두 `*_UNRESOLVED_PATH_PARAM:` 은 메시지일 뿐 코드가 아니다. 코드는 INTEGRATION_CALL_FAILED 다.
        return this.fail(
          integration,
          failure(
            'INTEGRATION_CALL_FAILED',
            `${this.adapter.service.toUpperCase()}_UNRESOLVED_PATH_PARAM: operation '${this.found.operation.id}' has unresolved path placeholder(s): ${assembled.unresolved.join(', ')}. Check that required fields are provided and field metadata location='path' is correct.`,
            false,
            { details: identity },
          ),
        );
      }
      request = assembled.request;
    } catch (err) {
      // 경로 값 인코딩 실패(짝 없는 서로게이트 등). 요청은 나가지 않았다.
      return this.fail(
        integration,
        failure('INTEGRATION_CALL_FAILED', errorMessage(err), false, {
          details: identity,
        }),
      );
    }

    // 보내기 전에 시한이 지났으면 보내지 않고 활동 로그도 남기지 않는다.
    if (isDeadlineSignal(this.ctx.signal)) {
      return deadlineFailure(this.adapter, false, identity);
    }

    let response: ServiceResponse;
    try {
      response = await this.adapter.call(
        integration,
        request,
        this.ctx.signal,
        this.ctx.timeoutMs,
      );
    } catch (err) {
      if (isDeadlineInterruption(err, this.ctx.signal)) {
        return this.fail(
          integration,
          deadlineFailure(this.adapter, true, identity),
        );
      }
      // 취소는 결과가 아니다. 엔진이 노드를 `cancelled` 로 끝내도록 그대로 던지고 활동 로그를 남기지 않는다
      // ([노드 취소](CLE-EXEC-CANCEL#취소-에러-분류)).
      if (isAbortErrorLike(err)) throw err;
      const classified = this.adapter.classifyClientError(
        err,
        integration,
        this.ctx.nodeId,
      );
      return this.fail(
        integration,
        failure(classified.code, classified.message, true, {
          ...(classified.status !== undefined
            ? { status: classified.status }
            : {}),
          ...(classified.response !== undefined
            ? { response: classified.response }
            : {}),
          ...(classified.unclassified ? { unclassified: true } : {}),
          details: { ...identity, ...classified.details },
        }),
      );
    }

    // 자동 추종 뒤에도 남은 3xx 도 실패다(CLE-T-8SCV17).
    if (isHttpFailureStatus(response.status)) {
      return this.fail(
        integration,
        failure(
          this.adapter.codeForStatus(response.status),
          `${this.adapter.label} API returned ${response.status}`,
          true,
          {
            status: response.status,
            response: response.body,
            details: {
              statusCode: response.status,
              ...identity,
              ...this.adapter.errorBodyDetails(response.body),
            },
            meta: response.meta,
          },
        ),
      );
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
