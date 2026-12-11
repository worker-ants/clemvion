import { Logger } from '@nestjs/common';
import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import { IntegrationError } from '../_base/integration-error.js';
import {
  type Cafe24ApiClient,
  type Cafe24CallResult,
  Cafe24AuthFailedError,
  Cafe24IncompleteCredentialsError,
  Cafe24RateLimitedError,
  Cafe24TransportFailedError,
} from '../cafe24/cafe24-api.client.js';
import {
  type Cafe24OperationMetadata,
  type Cafe24Resource,
  findCafe24Operation,
  isCafe24DryRunMocked,
  listAllCafe24Operations,
  scopeForOperation,
  validateCafe24Constraints,
} from '../cafe24/metadata/index.js';
import { CAFE24_RESPONSE_FIELDS } from '../cafe24/metadata/response-fields.generated.js';
import type { OpMeta } from './integration-ops.types.js';
import {
  type ClassifiedClientError,
  type FoundOperation,
  type ServiceAdapter,
  codeForVendorStatus,
  extractVendorError,
  missingRequiredFields,
} from './service-adapter.js';

const MALL_ID_PATTERN = /^[a-z0-9-]{3,50}$/;
const CLIENT_UNAVAILABLE =
  'Cafe24ApiClient is not available in this environment — cannot dispatch';

const logger = new Logger('IntegrationOps');

let operationsById: Map<
  string,
  FoundOperation<Cafe24OperationMetadata>
> | null = null;

function findById(
  operationId: string,
): FoundOperation<Cafe24OperationMetadata> | undefined {
  if (!operationsById) {
    operationsById = new Map(
      listAllCafe24Operations().map(({ resource, operation }) => [
        operation.id,
        { resource, operation },
      ]),
    );
  }
  return operationsById.get(operationId);
}

function mallIdOf(integration: Integration): string | undefined {
  return (integration.credentials as { mall_id?: string } | null | undefined)
    ?.mall_id;
}

/** 응답 헤더의 호출 한도 값 가운데 있는 것만. */
function cafe24Meta(result: Cafe24CallResult): OpMeta {
  const meta: OpMeta = {};
  if (result.callUsage !== undefined) meta.callUsage = result.callUsage;
  if (result.callRemain !== undefined) meta.callRemain = result.callRemain;
  if (result.callLimit !== undefined) meta.callLimit = result.callLimit;
  if (result.timeUsage !== undefined) meta.timeUsage = result.timeUsage;
  if (result.timeRemain !== undefined) meta.timeRemain = result.timeRemain;
  return meta;
}

/** Cafe24 Admin API operation 을 부르는 방법. 흐름 정본은 [Cafe24 노드 실행](CLE-NODE-CAFE24-EXEC)이다. */
export function createCafe24Adapter(
  client: Cafe24ApiClient | undefined,
): ServiceAdapter<Cafe24OperationMetadata> {
  return {
    service: 'cafe24',
    label: 'Cafe24',
    clientUnavailableMessage: CLIENT_UNAVAILABLE,
    unknownOperationCode: 'CAFE24_UNKNOWN_OPERATION',
    transportFailedCode: 'CAFE24_TRANSPORT_FAILED',
    authFailedCode: 'CAFE24_AUTH_FAILED',
    rateLimitedCode: 'CAFE24_RATE_LIMITED',
    callFailedCode: 'CAFE24_CALL_FAILED',
    hasClient: client !== undefined,
    unresolvedPathMessage: (operationId, unresolved) =>
      `CAFE24_UNRESOLVED_PATH_PARAM: operation '${operationId}' has unresolved path placeholder(s): ${unresolved.join(', ')}. Check that required fields are provided and field metadata location='path' is correct.`,

    find(operationId, resource) {
      if (resource === undefined) return findById(operationId);
      const operation = findCafe24Operation(resource, operationId);
      return operation ? { resource, operation } : undefined;
    },

    isWrite(operation) {
      // 판정 규칙은 `isDryRunMockedOperation` doc 과 CLE-EXEC-RERUN-DRYRUN 「부수효과 판정」.
      if (isCafe24DryRunMocked(operation)) return true;
      return false;
    },

    requiredScope({ resource, operation }) {
      return scopeForOperation(resource as Cafe24Resource, operation);
    },

    responseFields({ resource, operation }) {
      return CAFE24_RESPONSE_FIELDS[`cafe24.${resource}.${operation.id}`];
    },

    validate(operation, params, pagination, label) {
      const missing = missingRequiredFields(operation, params);
      if (missing.length > 0) {
        return {
          problem: {
            code: 'CAFE24_MISSING_FIELDS',
            message: `missing required fields [${missing.join(', ')}] for ${label}`,
            invalidInput: { missing },
          },
        };
      }
      // 조건부 제약도 CAFE24_MISSING_FIELDS 다. 어느 제약을 어겼는지는 메시지가 말한다.
      const violation = validateCafe24Constraints(operation, params);
      if (violation) {
        return {
          problem: {
            code: 'CAFE24_MISSING_FIELDS',
            message: `${violation} (for ${label})`,
            invalidInput: { violation },
          },
        };
      }
      // Cafe24 Admin API 는 limit · offset 만 받는다. 페이지가 없는 operation 은 pagination 을 무시한다.
      const pageQuery: Record<string, unknown> = {};
      const page = pagination as { limit?: unknown; offset?: unknown } | null;
      if (page && operation.paginated) {
        if (page.limit !== undefined) pageQuery.limit = page.limit;
        if (page.offset !== undefined) pageQuery.offset = page.offset;
      }
      return { pageQuery };
    },

    checkCredentials(integration) {
      const mallId = mallIdOf(integration);
      if (!mallId || !MALL_ID_PATTERN.test(mallId)) {
        return {
          code: 'CAFE24_INVALID_MALL_ID',
          message: `mall_id "${mallId ?? '<missing>'}" does not match /^[a-z0-9-]{3,50}$/`,
        };
      }
      return null;
    },

    identityDetails(integration) {
      const mallId = mallIdOf(integration);
      return mallId ? { mallId } : {};
    },

    async call(integration, request, signal, timeoutMs, rateLimitRetry) {
      // 실행 층은 `hasClient` 를 본 뒤에만 부른다.
      if (!client) {
        throw new IntegrationError(
          'INTEGRATION_SERVICE_UNAVAILABLE',
          CLIENT_UNAVAILABLE,
        );
      }
      const result = await client.call(integration, {
        method: request.method as Cafe24OperationMetadata['method'],
        path: request.path,
        query: request.query,
        body: request.body,
        // [노드 취소](CLE-EXEC-CANCEL-NODES#fetch-자체-타임아웃과의-연쇄) — 실행이 취소되면 요청 한도를 기다리지 않고 끊는다.
        ...(signal !== undefined ? { signal } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        // 노드 · 브리지는 넘기지 않으므로 클라이언트가 429 에 지금처럼 2번 다시 보낸다.
        ...(rateLimitRetry === 'off' ? { rateLimitRetry } : {}),
      });
      return {
        status: result.status,
        body: result.body,
        meta: cafe24Meta(result),
      };
    },

    codeForStatus(status) {
      return codeForVendorStatus('CAFE24', status);
    },

    errorBodyDetails(body) {
      const { code, message } = extractVendorError(body);
      return {
        ...(code ? { cafe24ErrorCode: code } : {}),
        ...(message ? { cafe24Message: message } : {}),
      };
    },

    classifyClientError(err, integration, nodeId): ClassifiedClientError {
      if (err instanceof Cafe24AuthFailedError) {
        return {
          code: 'CAFE24_AUTH_FAILED',
          message: err.message,
          status: err.status,
          ...(err.responseBody !== undefined
            ? { response: err.responseBody }
            : {}),
          details: { statusCode: err.status },
        };
      }
      if (err instanceof Cafe24RateLimitedError) {
        return {
          code: 'CAFE24_RATE_LIMITED',
          message: err.message,
          status: 429,
          details: {
            retries: err.retries,
            lastRetryAfterSec: err.lastRetryAfterSec,
          },
          ...(err.retryAfterMs !== undefined
            ? { retryAfterMs: err.retryAfterMs }
            : {}),
        };
      }
      if (err instanceof Cafe24TransportFailedError) {
        return { code: 'CAFE24_TRANSPORT_FAILED', message: err.message };
      }
      if (err instanceof Cafe24IncompleteCredentialsError) {
        return { code: 'INTEGRATION_INCOMPLETE', message: err.message };
      }
      if (err instanceof IntegrationError) {
        return { code: err.code, message: err.message };
      }
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(
        `Cafe24 unexpected error: ${message} (mall=${mallIdOf(integration)}${nodeId ? `, node=${nodeId}` : ''})`,
      );
      return {
        code: 'CAFE24_TRANSPORT_FAILED',
        message,
        unclassified: true,
      };
    },
  };
}
