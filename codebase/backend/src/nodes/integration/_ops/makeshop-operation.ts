import { Logger } from '@nestjs/common';
import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import { IntegrationError } from '../_base/integration-error.js';
import {
  type MakeshopApiClient,
  MakeshopAuthFailedError,
  MakeshopIncompleteCredentialsError,
  MakeshopRateLimitedError,
  MakeshopTransportFailedError,
} from '../makeshop/makeshop-api.client.js';
import {
  type MakeshopOperationMetadata,
  type MakeshopResource,
  findMakeshopOperation,
  isMakeshopDryRunMocked,
  listAllMakeshopOperations,
  scopeForOperation,
  validateMakeshopConstraints,
} from '../makeshop/metadata/index.js';
import {
  type ClassifiedClientError,
  type FoundOperation,
  type ServiceAdapter,
  codeForVendorStatus,
  extractVendorError,
  missingRequiredFields,
} from './service-adapter.js';

/**
 * shop_uid 형식 규약 — 영숫자 · 하이픈 · 언더스코어만 허용한다. base URL 경로 조각(`/api/v1/{shop_uid}/`)으로
 * 들어가므로 SSRF · 경로 이탈을 막는다.
 */
const SHOP_UID_PATTERN = /^[A-Za-z0-9_-]{2,64}$/;
const CLIENT_UNAVAILABLE =
  'MakeshopApiClient is not available in this environment — cannot dispatch';

const logger = new Logger('IntegrationOps');

/** `pagination` 을 바꾼 MakeShop 목록 API query — `limit` · `page` 만 있다. */
export interface MakeshopPageQuery {
  limit?: number;
  page?: number;
}

export type MakeshopPaginationResolution =
  { ok: true; query: MakeshopPageQuery } | { ok: false; message: string };

/** 정수 하나를 읽는다. 없으면 `undefined`, 정수가 아니면 `null` 이다. 식이 풀린 값은 숫자 문자열일 수 있다. */
function readPaginationInt(value: unknown): number | undefined | null {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number') return Number.isInteger(value) ? value : null;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

/**
 * 노드 설정의 `pagination.{limit,offset}` 을 MakeShop 목록 API 의 `limit` · `page` 로 바꾼다. MakeShop 은 offset 을 받지
 * 않고 page 번호로 넘긴다. 그래서 page = offset / limit + 1 이고 offset 은 보내지 않는다.
 *
 * - offset 이 없으면 page 를 만들지 않는다(`fields.page` 가 그대로 간다).
 * - offset 0 은 limit 이 없어도 첫 page 다.
 * - limit 없는 0 초과 offset 은 page 를 셀 수 없어 거절한다.
 * - limit 의 배수가 아닌 offset 은 그 위치에서 시작하는 page 가 없어 거절한다. 내림하면 적은 위치보다 앞 항목이 섞여
 *   다음 page 와 겹치거나 빠진다.
 *
 * NERV CLE-NODE-MAKESHOP, Task CLE-T-XVS8H7.
 */
export function resolveMakeshopPagination(
  raw: unknown,
): MakeshopPaginationResolution {
  if (raw === undefined || raw === null) return { ok: true, query: {} };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'pagination must be an object' };
  }
  const { limit: rawLimit, offset: rawOffset } = raw as Record<string, unknown>;
  const limit = readPaginationInt(rawLimit);
  if (limit === null || (limit !== undefined && limit <= 0)) {
    return {
      ok: false,
      message: `pagination.limit must be a positive integer (got ${JSON.stringify(rawLimit)})`,
    };
  }
  const offset = readPaginationInt(rawOffset);
  if (offset === null || (offset !== undefined && offset < 0)) {
    return {
      ok: false,
      message: `pagination.offset must be a non-negative integer (got ${JSON.stringify(rawOffset)})`,
    };
  }
  const limitPart = limit === undefined ? {} : { limit };
  if (offset === undefined) return { ok: true, query: limitPart };
  if (offset === 0) return { ok: true, query: { ...limitPart, page: 1 } };
  if (limit === undefined) {
    return {
      ok: false,
      message: `pagination.offset requires pagination.limit (offset ${offset}) — MakeShop pages by page number (page = offset / limit + 1)`,
    };
  }
  if (offset % limit !== 0) {
    return {
      ok: false,
      message: `pagination.offset must be a multiple of pagination.limit (offset ${offset}, limit ${limit}) — MakeShop pages by page number (page = offset / limit + 1)`,
    };
  }
  return { ok: true, query: { limit, page: offset / limit + 1 } };
}

let operationsById: Map<
  string,
  FoundOperation<MakeshopOperationMetadata>
> | null = null;

function findById(
  operationId: string,
): FoundOperation<MakeshopOperationMetadata> | undefined {
  if (!operationsById) {
    operationsById = new Map(
      listAllMakeshopOperations().map(({ resource, operation }) => [
        operation.id,
        { resource, operation },
      ]),
    );
  }
  return operationsById.get(operationId);
}

function shopUidOf(integration: Integration): string | undefined {
  return (integration.credentials as { shop_uid?: string } | null | undefined)
    ?.shop_uid;
}

/** MakeShop Shop API operation 을 부르는 방법. 흐름 정본은 [MakeShop 노드 실행](CLE-NODE-MAKESHOP-EXEC)이다. */
export function createMakeshopAdapter(
  client: MakeshopApiClient | undefined,
): ServiceAdapter<MakeshopOperationMetadata> {
  return {
    service: 'makeshop',
    label: 'MakeShop',
    clientUnavailableMessage: CLIENT_UNAVAILABLE,
    unknownOperationCode: 'MAKESHOP_UNKNOWN_OPERATION',
    transportFailedCode: 'MAKESHOP_TRANSPORT_FAILED',
    authFailedCode: 'MAKESHOP_AUTH_FAILED',
    rateLimitedCode: 'MAKESHOP_RATE_LIMITED',
    callFailedCode: 'MAKESHOP_CALL_FAILED',
    hasClient: client !== undefined,
    unresolvedPathMessage: (operationId, unresolved) =>
      `MAKESHOP_UNRESOLVED_PATH_PARAM: operation '${operationId}' has unresolved path placeholder(s): ${unresolved.join(', ')}. Check that required fields are provided and field metadata location='path' is correct.`,

    find(operationId, resource) {
      if (resource === undefined) return findById(operationId);
      const operation = findMakeshopOperation(resource, operationId);
      return operation ? { resource, operation } : undefined;
    },

    isWrite(operation) {
      // 판정 규칙은 `isDryRunMockedOperation` doc 과 CLE-EXEC-RERUN-DRYRUN 「부수효과 판정」.
      if (isMakeshopDryRunMocked(operation)) return true;
      return false;
    },

    requiredScope({ resource, operation }) {
      return scopeForOperation(resource as MakeshopResource, operation);
    },

    validate(operation, params, pagination, label) {
      const missing = missingRequiredFields(operation, params);
      if (missing.length > 0) {
        return {
          problem: {
            code: 'MAKESHOP_MISSING_FIELDS',
            message: `missing required fields [${missing.join(', ')}] for ${label}`,
            invalidInput: { missing },
          },
        };
      }
      const violation = validateMakeshopConstraints(operation, params);
      if (violation) {
        return {
          problem: {
            code: 'MAKESHOP_MISSING_FIELDS',
            message: `${violation} (for ${label})`,
            invalidInput: { violation },
          },
        };
      }
      // pagination → `limit` · `page`(offset 은 보내지 않는다). 페이지가 없는 operation 은 pagination 을 보지 않는다.
      if (!operation.paginated) return { pageQuery: {} };
      const resolved = resolveMakeshopPagination(pagination);
      if (!resolved.ok) {
        return {
          problem: {
            code: 'MAKESHOP_INVALID_PAGINATION',
            message: `${resolved.message} (for ${label})`,
          },
        };
      }
      return { pageQuery: { ...resolved.query } };
    },

    checkCredentials(integration) {
      const shopUid = shopUidOf(integration);
      if (!shopUid || !SHOP_UID_PATTERN.test(shopUid)) {
        return {
          code: 'MAKESHOP_INVALID_SHOP_UID',
          message: `shop_uid "${shopUid ?? '<missing>'}" does not match /^[A-Za-z0-9_-]{2,64}$/`,
        };
      }
      return null;
    },

    identityDetails(integration) {
      const shopUid = shopUidOf(integration);
      return shopUid ? { shopUid } : {};
    },

    async call(integration, request, signal, timeoutMs) {
      // 실행 층은 `hasClient` 를 본 뒤에만 부른다.
      if (!client) {
        throw new IntegrationError(
          'INTEGRATION_SERVICE_UNAVAILABLE',
          CLIENT_UNAVAILABLE,
        );
      }
      const result = await client.call(integration, {
        method: request.method as MakeshopOperationMetadata['method'],
        path: request.path,
        query: request.query,
        body: request.body,
        // [노드 취소](CLE-EXEC-CANCEL-NODES#fetch-자체-타임아웃과의-연쇄) — 실행이 취소되면 요청 한도를 기다리지 않고 끊는다.
        ...(signal !== undefined ? { signal } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      // MakeShop 응답에는 호출 한도 헤더 값을 싣지 않는다.
      return { status: result.status, body: result.body, meta: {} };
    },

    codeForStatus(status) {
      return codeForVendorStatus('MAKESHOP', status);
    },

    errorBodyDetails(body) {
      const { code, message } = extractVendorError(body);
      return {
        ...(code ? { makeshopErrorCode: code } : {}),
        ...(message ? { makeshopMessage: message } : {}),
      };
    },

    classifyClientError(err, integration, nodeId): ClassifiedClientError {
      if (err instanceof MakeshopAuthFailedError) {
        return {
          code: 'MAKESHOP_AUTH_FAILED',
          message: err.message,
          status: err.status,
          ...(err.responseBody !== undefined
            ? { response: err.responseBody }
            : {}),
          details: { statusCode: err.status },
        };
      }
      if (err instanceof MakeshopRateLimitedError) {
        return {
          code: 'MAKESHOP_RATE_LIMITED',
          message: err.message,
          status: 429,
          details: {
            retries: err.retries,
            lastRetryAfterSec: err.lastRetryAfterSec,
          },
        };
      }
      if (err instanceof MakeshopTransportFailedError) {
        return { code: 'MAKESHOP_TRANSPORT_FAILED', message: err.message };
      }
      if (err instanceof MakeshopIncompleteCredentialsError) {
        return { code: 'INTEGRATION_INCOMPLETE', message: err.message };
      }
      if (err instanceof IntegrationError) {
        return { code: err.code, message: err.message };
      }
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(
        `MakeShop unexpected error: ${message} (shop=${shopUidOf(integration)}${nodeId ? `, node=${nodeId}` : ''})`,
      );
      return {
        code: 'MAKESHOP_TRANSPORT_FAILED',
        message,
        unclassified: true,
      };
    },
  };
}
