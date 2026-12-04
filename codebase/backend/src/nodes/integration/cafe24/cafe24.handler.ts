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
import { Cafe24ApiClient } from './cafe24-api.client.js';
import {
  CAFE24_RESOURCES,
  Cafe24Resource,
  findCafe24Operation,
} from './metadata/index.js';

/**
 * Cafe24 node handler. 노드 설정을 검증하고 operation 호출은 통합 operation 실행 층(`_ops/`)에 맡긴다. 흐름은
 * [Cafe24 노드 실행](CLE-NODE-CAFE24-EXEC), 실행 층의 순서와 출력 모양은 `runOperationNode` 와 [CLE-NODE-INT-COMMON-OPS] 가 정한다.
 */
export class Cafe24Handler
  extends IntegrationHandlerBase
  implements NodeHandler
{
  private readonly ops: IntegrationOps;

  constructor(
    integrationsService: IntegrationsService | undefined,
    apiClient: Cafe24ApiClient | undefined,
  ) {
    super(integrationsService);
    this.ops = new IntegrationOps({
      integrationsService,
      cafe24Client: apiClient,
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
      !(CAFE24_RESOURCES as readonly string[]).includes(config.resource)
    ) {
      errors.push(`resource must be one of: ${CAFE24_RESOURCES.join(', ')}`);
    } else {
      resourceValid = true;
    }
    if (!config.operation || typeof config.operation !== 'string') {
      errors.push('operation is required and must be a string');
    } else if (resourceValid) {
      // B-3-3: 캔버스 배지가 잘못된 operation 선택을 즉시 경고할 수 있도록
      // resource + operation 조합이 메타데이터에 존재하는지 검증한다. 잘못된
      // 조합은 실행 직전에 IntegrationError(CAFE24_UNKNOWN_OPERATION) 로
      // 터질텐데, validate() 가 같은 검사를 미리 수행해 캔버스에서 차단.
      // planned 작업은 아직 메타데이터에 없으므로 INFO 분류로 메시지에 명시.
      const op = findCafe24Operation(
        config.resource as Cafe24Resource,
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
      service: 'cafe24',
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
