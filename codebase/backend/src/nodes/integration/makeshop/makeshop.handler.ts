import {
  ExecutionContext,
  NodeHandler,
  NodeHandlerOutput,
  ValidationResult,
} from '../../core/node-handler.interface.js';
import {
  IntegrationHandlerBase,
  sanitizeConfigEcho,
} from '../_base/integration-handler-base.js';
import { runOperationNode } from '../_base/operation-node.js';
import { IntegrationOps } from '../_ops/integration-ops.js';
import { IntegrationsService } from '../../../modules/integrations/integrations.service.js';
import { MakeshopApiClient } from './makeshop-api.client.js';
import {
  MAKESHOP_RESOURCES,
  MakeshopResource,
  findMakeshopOperation,
} from './metadata/index.js';

/**
 * MakeShop node handler. 노드 설정을 검증하고 operation 호출은 통합 operation 실행 층(`_ops/`)에 맡긴다. 흐름은
 * [MakeShop 노드 실행](CLE-NODE-MAKESHOP-EXEC), 실행 층의 순서와 출력 모양은 `runOperationNode` 와 [CLE-NODE-INT-COMMON-OPS] 가 정한다.
 */
export class MakeshopHandler
  extends IntegrationHandlerBase
  implements NodeHandler
{
  private readonly ops: IntegrationOps;

  constructor(
    integrationsService: IntegrationsService | undefined,
    apiClient: MakeshopApiClient | undefined,
  ) {
    super(integrationsService);
    this.ops = new IntegrationOps({
      integrationsService,
      makeshopClient: apiClient,
    });
  }

  validate(config: Record<string, unknown>): ValidationResult {
    const errors: string[] = [];
    if (!config.integrationId || typeof config.integrationId !== 'string') {
      errors.push('integrationId is required and must be a string');
    }
    let resourceValid = false;
    if (!config.resource || typeof config.resource !== 'string') {
      errors.push('resource is required and must be a string');
    } else if (
      !(MAKESHOP_RESOURCES as readonly string[]).includes(config.resource)
    ) {
      errors.push(`resource must be one of: ${MAKESHOP_RESOURCES.join(', ')}`);
    } else {
      resourceValid = true;
    }
    if (!config.operation || typeof config.operation !== 'string') {
      errors.push('operation is required and must be a string');
    } else if (resourceValid) {
      const op = findMakeshopOperation(
        config.resource as MakeshopResource,
        config.operation,
      );
      if (!op) {
        errors.push(
          `operation '${String(config.operation)}' is not a supported '${String(config.resource)}' operation in this build. If you intend a planned operation, update the metadata first.`,
        );
      }
    }
    if (
      config.fields !== undefined &&
      (typeof config.fields !== 'object' ||
        config.fields === null ||
        Array.isArray(config.fields))
    ) {
      errors.push('fields must be an object');
    }
    // pagination 은 여기서 보지 않는다. `validate()` 는 저장 시점이 아니라 엔진이 실행 직전에 부르는 사전 검증이라(실패하면
    // `INVALID_NODE_CONFIG`) 여기서 거절하면 규칙을 어긴 설정이 `MAKESHOP_INVALID_PAGINATION` error 포트 대신 노드 실패가
    // 된다. 페이지네이션을 쓰지 않는 operation 에 남은 값도 마찬가지다. 리터럴이든 식이든 규칙 위반은 실행 층의 검사
    // (`_ops/makeshop-operation.ts` 의 `resolveMakeshopPagination`)가 `operation.paginated` 일 때만 본다.
    return { valid: errors.length === 0, errors };
  }

  async execute(
    _input: unknown,
    config: Record<string, unknown>,
    context: ExecutionContext,
  ): Promise<NodeHandlerOutput> {
    const started = Date.now();
    const rawConfig = context.rawConfig ?? config;
    const echo = sanitizeConfigEcho({
      integrationId: rawConfig.integrationId,
      resource: rawConfig.resource,
      operation: rawConfig.operation,
      fields: rawConfig.fields ?? {},
      pagination: rawConfig.pagination,
    });
    const integrationId = config.integrationId as string;

    return runOperationNode({
      ops: this.ops,
      service: 'makeshop',
      resource: config.resource as string,
      operationId: config.operation as string,
      fields: (config.fields ?? {}) as Record<string, unknown>,
      pagination: config.pagination ?? undefined,
      echo,
      context,
      started,
      acquire: () => this.acquireIntegration(integrationId, context),
    });
  }
}
