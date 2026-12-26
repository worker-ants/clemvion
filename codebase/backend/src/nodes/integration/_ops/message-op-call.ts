import type { IntegrationsService } from '../../../modules/integrations/integrations.service.js';
import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import type { IntegrationError } from '../_base/integration-error.js';
import { sanitizeMessage } from '../_base/log-error.util.js';
import type {
  ApiIdentity,
  OpCall,
  OpContext,
  OpFailure,
  OpResponse,
} from './integration-ops.types.js';
import {
  checkIntegrationUsable,
  recordIntegrationUsage,
} from './integration-usage.js';

/** 실패를 만들 때 넘기는 값. */
export type OpFailureInput = Omit<OpFailure, 'kind'>;

/**
 * 이메일 · 웹훅([CLE-NODE-INT-COMMON-OPS-MSG]) · MCP 도구([CLE-NODE-INT-COMMON-OPS-MCP]) 호출의 공통 단계. 순서는
 * `validate` → `attach` → `send` 이고 어기면 프로그래밍 오류로 던진다. 셋 다 늘 쓰기이고 통합을 받은 뒤의 결과는 활동
 * 로그에 한 줄 남긴다. 취소와 MCP 도구를 부르기 전에 걸린 호출자 시한은 남기지 않는다.
 */
export abstract class MessageOpCall<
  R extends OpResponse = OpResponse,
> implements OpCall {
  readonly effect = 'write';
  protected readonly startedAt = Date.now();
  private stage: 'begun' | 'validated' | 'attached' | 'sent' = 'begun';
  private integration: Integration | undefined;

  constructor(
    private readonly service: 'email' | 'webhook' | 'mcp',
    protected readonly ctx: OpContext,
    private readonly integrationsService: IntegrationsService | undefined,
  ) {}

  abstract get api(): ApiIdentity;
  abstract preview(): Record<string, unknown>;
  /** 통합 없이 볼 수 있는 입력 오류. 없으면 `null` 이다. */
  protected abstract checkInput(): OpFailure | null;
  /** 통합이 쓸 수 있는 것으로 확인됐을 때 부른다. */
  protected abstract onAttached(integration: Integration): void;
  protected abstract deliver(integration: Integration): Promise<R | OpFailure>;

  shouldMock(): boolean {
    return this.ctx.dryRun !== 'off';
  }

  validate(): Promise<OpFailure | null> {
    const problem = this.checkInput();
    if (!problem) this.stage = 'validated';
    return Promise.resolve(problem);
  }

  async attach(integration: Integration): Promise<OpFailure | null> {
    if (this.stage !== 'validated') {
      throw new Error('OpCall.attach() must follow a passing validate()');
    }
    const problem = checkIntegrationUsable(integration, this.service);
    if (problem) return this.fail(integration, notSent(problem));
    this.integration = integration;
    this.stage = 'attached';
    this.onAttached(integration);
    return null;
  }

  async send(): Promise<R | OpFailure> {
    const integration = this.integration;
    if (this.stage !== 'attached' || !integration) {
      throw new Error('OpCall.send() must follow a passing attach()');
    }
    this.stage = 'sent';
    return this.deliver(integration);
  }

  /** 성공을 활동 로그에 남긴다. */
  protected recordSuccess(
    integration: Integration,
    durationMs: number,
  ): Promise<void> {
    return recordIntegrationUsage(
      this.integrationsService,
      integration,
      this.ctx,
      { status: 'success', durationMs, api: this.api },
    );
  }

  /** 실패를 활동 로그에 남기고 결과로 돌려준다. `logged` 를 주면 활동 로그에만 그 코드 · 문구를 쓴다. */
  protected async fail(
    integration: Integration,
    input: OpFailureInput,
    logged: { code: string; message: string } = input,
    durationMs = Date.now() - this.startedAt,
  ): Promise<OpFailure> {
    await recordIntegrationUsage(
      this.integrationsService,
      integration,
      this.ctx,
      {
        status: 'failed',
        durationMs,
        error: { code: logged.code, message: logged.message },
        api: this.api,
      },
    );
    return { kind: 'failed', ...input };
  }
}

/**
 * 보내기 전에 정해진 실패. `details.integrationCode` 는 노드가 에러 출력에 그대로 싣는 값이다. 전송 도중의 실패에는 없다.
 */
export function notSent(problem: IntegrationError): OpFailureInput {
  return {
    code: problem.code,
    message: sanitizeMessage(problem.message),
    requestSent: false,
    details: { integrationCode: problem.code },
  };
}
