/**
 * 통합 operation 실행 층([CLE-NODE-INT-COMMON-OPS]) 단위 테스트.
 *
 * 노드가 이미 쓰는 동작(노드 출력 · 활동 로그 행 · 에러 코드 표)은 `ops-pin/*.pin.spec.ts` 가 노드 표면에서 고정한다.
 * 여기서는 노드가 쓰지 않는 표면(`run` · `describe` · 시한 결과 · `requestSent`)과 단계 순서를 본다.
 */
import { Logger } from '@nestjs/common';
import {
  Cafe24ApiClient,
  Cafe24AuthFailedError,
  Cafe24IncompleteCredentialsError,
  Cafe24RateLimitedError,
  Cafe24TokenRefreshFailedError,
  Cafe24TransportFailedError,
  __resetCafe24LocksForTesting,
} from '../cafe24/cafe24-api.client';
import {
  type MakeshopApiClient,
  MakeshopAuthFailedError,
} from '../makeshop/makeshop-api.client';
import {
  findCafe24Operation,
  listAllCafe24Operations,
  scopeForOperation,
  validateCafe24Constraints,
} from '../cafe24/metadata/index';
import { CAFE24_RESPONSE_FIELDS } from '../cafe24/metadata/response-fields.generated';
import { listAllMakeshopOperations } from '../makeshop/metadata/index';
import { IntegrationError } from '../_base/integration-error';
import type { Integration } from '../../../modules/integrations/entities/integration.entity';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
  type IntegrationsServiceMock,
} from '../../../modules/integrations/__test-utils__/integrations-service.mock';
import {
  SERVER_ABORT_KINDS,
  makeAbortError,
  makeCafe24Integration,
  makeMakeshopIntegration,
  makeServerAbortReason,
  rows,
} from '../ops-pin/__test-utils__/ops-pin-fixtures';
import { IntegrationOps } from './integration-ops';
import {
  type OpCall,
  type OpContext,
  type OpFailure,
  type OpTarget,
  isOpFailure,
} from './integration-ops.types';
import { assembleRequest } from './service-adapter';

const CTX: OpContext = {
  nodeExecutionId: 'ne-1',
  workflowId: 'wf-1',
  nodeId: 'node-1',
  dryRun: 'off',
};

const PRODUCT_GET: OpTarget = {
  service: 'cafe24',
  operationId: 'product_get',
  resource: 'product',
  params: { product_no: 7 },
};

const PRODUCT_UPDATE: OpTarget = {
  service: 'cafe24',
  operationId: 'product_update',
  resource: 'product',
  params: { product_no: 7, shop_no: 1, display: 'T' },
};

const PRODUCT_GET_API = {
  label: 'cafe24.product.product_get',
  method: 'GET',
  path: 'products/{product_no}',
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** 토큰이 아직 유효한 Cafe24 통합. 실제 클라이언트가 갱신하러 가지 않게 한다. */
function freshCafe24Integration(
  overrides: Partial<Integration> = {},
): Integration {
  return makeCafe24Integration({
    tokenExpiresAt: new Date(Date.now() + DAY_MS),
    consecutiveNetworkFailures: 0,
    ...overrides,
  });
}

/** 호출자가 건 시한의 이유. `AbortSignal.timeout` 이 싣는 이유와 이름(`TimeoutError`)이 같다. */
function timeoutReason(): DOMException {
  return new DOMException('signal timed out', 'TimeoutError');
}

interface Subject {
  ops: IntegrationOps;
  service: IntegrationsServiceMock;
  cafe24: { call: jest.Mock };
  makeshop: { call: jest.Mock };
}

function makeSubject(): Subject {
  const service = makeIntegrationsServiceMock();
  const cafe24 = {
    call: jest.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
  };
  const makeshop = {
    call: jest.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
  };
  const ops = new IntegrationOps({
    integrationsService: asIntegrationsService(service),
    cafe24Client: cafe24 as unknown as Cafe24ApiClient,
    makeshopClient: makeshop as unknown as MakeshopApiClient,
  });
  return { ops, service, cafe24, makeshop };
}

function asCall(value: OpCall | OpFailure): OpCall {
  if (isOpFailure(value)) {
    throw new Error(`begin failed: ${value.code} ${value.message}`);
  }
  return value;
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('IntegrationOps.begin', () => {
  it('API 클라이언트가 없으면 INTEGRATION_SERVICE_UNAVAILABLE 이고 요청은 나가지 않았다', () => {
    const ops = new IntegrationOps({});
    expect(ops.begin(PRODUCT_GET, CTX)).toEqual({
      kind: 'failed',
      code: 'INTEGRATION_SERVICE_UNAVAILABLE',
      message:
        'Cafe24ApiClient is not available in this environment — cannot dispatch',
      requestSent: false,
    });
  });

  it('resource 를 주면 그 resource 안에서만 찾는다', () => {
    const { ops } = makeSubject();
    expect(ops.begin({ ...PRODUCT_GET, resource: 'order' }, CTX)).toEqual({
      kind: 'failed',
      code: 'CAFE24_UNKNOWN_OPERATION',
      message: 'operation "product_get" not defined for resource "order"',
      requestSent: false,
    });
  });

  it('resource 없이 서비스 전체에서 ID 로 찾는다', () => {
    const { ops } = makeSubject();
    const call = asCall(
      ops.begin({ ...PRODUCT_GET, resource: undefined }, CTX),
    );
    expect(call.api).toEqual(PRODUCT_GET_API);
    expect(call.effect).toBe('read');
  });

  it('모르는 ID 는 서비스 코드의 UNKNOWN_OPERATION 이다', () => {
    const { ops } = makeSubject();
    expect(
      ops.begin(
        { service: 'makeshop', operationId: 'no_such_operation', params: {} },
        CTX,
      ),
    ).toMatchObject({
      kind: 'failed',
      code: 'MAKESHOP_UNKNOWN_OPERATION',
      requestSent: false,
    });
  });

  it("declaredEffect 'write' 면 메타데이터가 읽기여도 쓰기다", () => {
    const { ops } = makeSubject();
    expect(asCall(ops.begin(PRODUCT_GET, CTX)).effect).toBe('read');
    expect(
      asCall(ops.begin({ ...PRODUCT_GET, declaredEffect: 'write' }, CTX))
        .effect,
    ).toBe('write');
    expect(
      asCall(ops.begin({ ...PRODUCT_UPDATE, declaredEffect: 'read' }, CTX))
        .effect,
    ).toBe('write');
  });

  it.each([
    ['off', PRODUCT_GET, false],
    ['off', PRODUCT_UPDATE, false],
    ['writes', PRODUCT_GET, false],
    ['writes', PRODUCT_UPDATE, true],
    ['all', PRODUCT_GET, true],
    ['all', PRODUCT_UPDATE, true],
  ] as const)(
    "dryRun '%s' · %o → shouldMock %s",
    (dryRun, target, expected) => {
      const { ops } = makeSubject();
      expect(asCall(ops.begin(target, { ...CTX, dryRun })).shouldMock()).toBe(
        expected,
      );
    },
  );
});

describe('IntegrationOps.describe', () => {
  it('api · effect · 권한 범위를 메타데이터에서 낸다. 클라이언트가 없어도 된다', () => {
    const ops = new IntegrationOps({});
    const operation = findCafe24Operation('product', 'product_get');
    expect(operation).toBeDefined();
    expect(ops.describe('cafe24', 'product_get')).toEqual({
      api: PRODUCT_GET_API,
      effect: 'read',
      requiredScope: scopeForOperation('product', operation!),
      responseFields: CAFE24_RESPONSE_FIELDS['cafe24.product.product_get'],
    });
    expect(ops.describe('cafe24', 'product_update')).toMatchObject({
      effect: 'write',
    });
  });

  it('Cafe24 응답 필드는 생성 파일의 카탈로그 키 값이다. 생성 파일에 키가 없으면 싣지 않는다', () => {
    const ops = new IntegrationOps({});
    const described = ops.describe('cafe24', 'product_get');
    expect(described?.responseFields).toContain('product.product_no');
    for (const { resource, operation } of listAllCafe24Operations()) {
      const key = `cafe24.${resource}.${operation.id}`;
      const fields = ops.describe('cafe24', operation.id);
      if (key in CAFE24_RESPONSE_FIELDS) {
        expect(fields?.responseFields).toBe(CAFE24_RESPONSE_FIELDS[key]);
      } else {
        expect(fields).not.toHaveProperty('responseFields');
      }
    }
  });

  it('모르는 operation 이면 null 이다. MakeShop 도 label 규칙이 같고 응답 필드는 없다', () => {
    const ops = new IntegrationOps({});
    expect(ops.describe('cafe24', 'no_such_operation')).toBeNull();
    const [{ resource, operation }] = listAllMakeshopOperations();
    const described = ops.describe('makeshop', operation.id);
    expect(described?.api.label).toBe(`makeshop.${resource}.${operation.id}`);
    expect(described).not.toHaveProperty('responseFields');
  });
});

describe('IntegrationOps.run — 표준 순서', () => {
  const acquireOf = (integration: Integration) =>
    jest.fn<Promise<Integration | OpFailure>, []>(async () => integration);

  it('쓰기 operation 은 dry-run 에서 모의로 대신하고 통합을 얻지 않는다', async () => {
    const { ops, service, cafe24 } = makeSubject();
    const acquire = acquireOf(freshCafe24Integration());
    await expect(
      ops.run(PRODUCT_UPDATE, { ...CTX, dryRun: 'writes' }, acquire),
    ).resolves.toEqual({
      kind: 'mocked',
      wouldHaveCalled: {
        operation: 'product_update',
        method: 'PUT',
        resource: 'product',
      },
    });
    expect(acquire).not.toHaveBeenCalled();
    expect(cafe24.call).not.toHaveBeenCalled();
    expect(rows(service)).toEqual([]);
  });

  it('필수 필드 검사는 모의 판정보다 먼저다', async () => {
    const { ops, service } = makeSubject();
    const acquire = acquireOf(freshCafe24Integration());
    await expect(
      ops.run(
        { ...PRODUCT_UPDATE, params: { shop_no: 1 } },
        { ...CTX, dryRun: 'writes' },
        acquire,
      ),
    ).resolves.toEqual({
      kind: 'failed',
      code: 'CAFE24_MISSING_FIELDS',
      message:
        'missing required fields [product_no] for product.product_update',
      requestSent: false,
      invalidInput: { missing: ['product_no'] },
    });
    expect(acquire).not.toHaveBeenCalled();
    expect(rows(service)).toEqual([]);
  });

  it('acquire 가 돌려준 실패는 그대로 내고 활동 로그를 남기지 않는다', async () => {
    const { ops, service } = makeSubject();
    const refused: OpFailure = {
      kind: 'failed',
      code: 'SOP_SCOPE_MISSING',
      message: 'scope missing',
      requestSent: false,
    };
    await expect(ops.run(PRODUCT_GET, CTX, async () => refused)).resolves.toBe(
      refused,
    );
    expect(rows(service)).toEqual([]);
  });

  it.each([
    [
      'IntegrationError 는 그 코드',
      new IntegrationError('INTEGRATION_NOT_FOUND', 'not found'),
      'INTEGRATION_NOT_FOUND',
      'not found',
    ],
    [
      '그 밖의 예외는 INTEGRATION_CALL_FAILED',
      new Error('db down'),
      'INTEGRATION_CALL_FAILED',
      'db down',
    ],
  ])('acquire 가 던진 예외 — %s', async (_label, thrown, code, message) => {
    const { ops, service } = makeSubject();
    await expect(
      ops.run(PRODUCT_GET, CTX, () => Promise.reject(thrown)),
    ).resolves.toEqual({ kind: 'failed', code, message, requestSent: false });
    expect(rows(service)).toEqual([]);
  });

  it('acquire 중의 취소는 다시 던진다', async () => {
    const { ops, service } = makeSubject();
    const aborted = makeAbortError();
    await expect(
      ops.run(PRODUCT_GET, CTX, () => Promise.reject(aborted)),
    ).rejects.toBe(aborted);
    expect(rows(service)).toEqual([]);
  });

  it('연결되지 않은 통합은 attach 에서 끝나고 활동 로그에 한 줄 남긴다', async () => {
    const { ops, service, cafe24 } = makeSubject();
    const integration = freshCafe24Integration({ status: 'error' });
    const result = await ops.run(PRODUCT_GET, CTX, acquireOf(integration));
    expect(result).toMatchObject({
      kind: 'failed',
      code: 'INTEGRATION_NOT_CONNECTED',
      requestSent: false,
    });
    expect(cafe24.call).not.toHaveBeenCalled();
    expect(rows(service)).toEqual([
      expect.objectContaining({
        status: 'failed',
        error: {
          code: 'INTEGRATION_NOT_CONNECTED',
          message: (result as OpFailure).message,
        },
        api: PRODUCT_GET_API,
      }),
    ]);
  });

  it('성공 응답은 상태 · 본문 · 호출 한도 값을 내고 활동 로그에 성공 한 줄을 남긴다', async () => {
    const { ops, service, cafe24 } = makeSubject();
    const integration = freshCafe24Integration();
    cafe24.call.mockResolvedValue({
      status: 200,
      body: { product: { product_no: 7 } },
      callUsage: 3,
      callLimit: 40,
    });
    const result = await ops.run(
      PRODUCT_GET,
      { ...CTX, timeoutMs: 5_000 },
      acquireOf(integration),
    );
    expect(result).toEqual({
      kind: 'response',
      status: 200,
      body: { product: { product_no: 7 } },
      meta: { callUsage: 3, callLimit: 40 },
      durationMs: expect.any(Number),
    });
    expect(cafe24.call).toHaveBeenCalledWith(integration, {
      method: 'GET',
      path: 'products/7',
      query: {},
      body: undefined,
      signal: undefined,
      timeoutMs: 5_000,
    });
    expect(rows(service)).toEqual([
      {
        nodeExecutionId: 'ne-1',
        workflowId: 'wf-1',
        status: 'success',
        durationMs: expect.any(Number),
        error: null,
        api: PRODUCT_GET_API,
      },
    ]);
  });

  it('실패 응답은 상태 · 본문 · 상대 에러를 싣고 요청이 나갔다', async () => {
    const { ops, cafe24 } = makeSubject();
    cafe24.call.mockResolvedValue({
      status: 404,
      body: { error: { code: 'NF', message: 'no product' } },
    });
    await expect(
      ops.run(PRODUCT_GET, CTX, acquireOf(freshCafe24Integration())),
    ).resolves.toEqual({
      kind: 'failed',
      code: 'CAFE24_404',
      message: 'Cafe24 API returned 404',
      requestSent: true,
      fromResponse: true,
      status: 404,
      response: { error: { code: 'NF', message: 'no product' } },
      details: {
        statusCode: 404,
        mallId: 'pinmall',
        cafe24ErrorCode: 'NF',
        cafe24Message: 'no product',
      },
      meta: {},
    });
  });

  it('클라이언트가 분류한 401 은 상태와 에러 본문을 싣는다', async () => {
    const { ops, cafe24 } = makeSubject();
    cafe24.call.mockRejectedValue(
      new Cafe24AuthFailedError(401, 'pinmall', { error: 'invalid_token' }),
    );
    await expect(
      ops.run(PRODUCT_GET, CTX, acquireOf(freshCafe24Integration())),
    ).resolves.toMatchObject({
      kind: 'failed',
      code: 'CAFE24_AUTH_FAILED',
      requestSent: true,
      status: 401,
      response: { error: 'invalid_token' },
      details: { mallId: 'pinmall', statusCode: 401 },
    });
  });

  it('분류하지 못한 예외는 unclassified 이고 상태가 없다. 서버 경고에 노드 ID 를 싣는다', async () => {
    const { ops, cafe24 } = makeSubject();
    cafe24.call.mockRejectedValue(new Error('socket hang up'));
    const result = await ops.run(
      PRODUCT_GET,
      CTX,
      acquireOf(freshCafe24Integration()),
    );
    expect(result).toEqual({
      kind: 'failed',
      code: 'CAFE24_TRANSPORT_FAILED',
      message: 'socket hang up',
      requestSent: true,
      unclassified: true,
      details: { mallId: 'pinmall' },
    });
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      'Cafe24 unexpected error: socket hang up (mall=pinmall, node=node-1)',
    );
  });

  it('쇼핑몰 식별자 형식이 틀리면 보내지 않고 활동 로그에 한 줄 남긴다', async () => {
    const { ops, service, cafe24 } = makeSubject();
    const base = freshCafe24Integration();
    const integration = freshCafe24Integration({
      credentials: { ...base.credentials, mall_id: 'Bad_Mall' },
    });
    await expect(
      ops.run(PRODUCT_GET, CTX, acquireOf(integration)),
    ).resolves.toEqual({
      kind: 'failed',
      code: 'CAFE24_INVALID_MALL_ID',
      message: 'mall_id "Bad_Mall" does not match /^[a-z0-9-]{3,50}$/',
      requestSent: false,
      details: { mallId: 'Bad_Mall' },
    });
    expect(cafe24.call).not.toHaveBeenCalled();
    expect(rows(service)).toHaveLength(1);
  });

  it('nodeExecutionId 가 없으면 활동 로그를 남기지 않는다', async () => {
    const { ops, service } = makeSubject();
    await ops.run(
      PRODUCT_GET,
      { ...CTX, nodeExecutionId: undefined },
      acquireOf(freshCafe24Integration()),
    );
    expect(rows(service)).toEqual([]);
  });
});

describe('OpCall.validate — 거절한 입력', () => {
  it('조건부 제약을 어기면 어긴 제약 문장을 그대로 invalidInput 에 싣는다', async () => {
    // 필수 필드는 채우고 oneOf 제약의 필드는 하나도 주지 않는다.
    const target = listAllCafe24Operations()
      .map(({ resource, operation }) => ({
        resource,
        operation,
        params: Object.fromEntries(
          operation.requiredFields.map((f) => [f, '1']),
        ),
      }))
      .find(
        ({ operation, params }) =>
          (operation.constraints ?? []).some((c) => c.kind === 'oneOf') &&
          validateCafe24Constraints(operation, params) !== null,
      );
    expect(target).toBeDefined();
    const { resource, operation, params } = target!;
    const violation = validateCafe24Constraints(operation, params)!;
    const { ops } = makeSubject();
    const call = asCall(
      ops.begin(
        { service: 'cafe24', operationId: operation.id, resource, params },
        CTX,
      ),
    );
    await expect(call.validate()).resolves.toEqual({
      kind: 'failed',
      code: 'CAFE24_MISSING_FIELDS',
      message: `${violation} (for ${resource}.${operation.id})`,
      requestSent: false,
      invalidInput: { violation },
    });
  });
});

describe('도구 경로 규칙 — rules: tool', () => {
  const TOOL: OpContext = { ...CTX, rules: 'tool' };
  const acquireOf = (integration: Integration) => async () => integration;

  it('쇼핑몰 식별자 형식을 보지 않고 보낸다', async () => {
    const { ops, service, cafe24 } = makeSubject();
    const base = freshCafe24Integration();
    const integration = freshCafe24Integration({
      credentials: { ...base.credentials, mall_id: 'Bad_Mall' },
    });
    const result = await ops.run(PRODUCT_GET, TOOL, acquireOf(integration));
    expect(result).toMatchObject({ kind: 'response', status: 200 });
    expect(cafe24.call).toHaveBeenCalledTimes(1);
    expect(rows(service)).toEqual([
      expect.objectContaining({ status: 'success', error: null }),
    ]);
  });

  it.each([
    [401, 'CAFE24_AUTH_FAILED', 'CAFE24_4XX'],
    [403, 'CAFE24_AUTH_FAILED', 'CAFE24_4XX'],
    [429, 'CAFE24_RATE_LIMITED', 'CAFE24_4XX'],
    [404, 'CAFE24_404', 'CAFE24_404'],
    [302, 'CAFE24_4XX', 'CAFE24_4XX'],
    [503, 'CAFE24_5XX', 'CAFE24_5XX'],
  ])(
    '응답 %i 은 도구 경로에서 %s, 노드 규칙에서 %s 이고 행도 같은 코드다',
    async (status, toolCode, nodeCode) => {
      for (const [ctx, code] of [
        [TOOL, toolCode],
        [CTX, nodeCode],
      ] as const) {
        const { ops, service, cafe24 } = makeSubject();
        cafe24.call.mockResolvedValue({ status, body: { reason: 'x' } });
        const result = await ops.run(
          PRODUCT_GET,
          ctx,
          acquireOf(freshCafe24Integration()),
        );
        expect(result).toEqual({
          kind: 'failed',
          code,
          message: `Cafe24 API returned ${status}`,
          requestSent: true,
          fromResponse: true,
          status,
          response: { reason: 'x' },
          details: { statusCode: status, mallId: 'pinmall' },
          meta: {},
        });
        expect(rows(service)).toEqual([
          expect.objectContaining({
            status: 'failed',
            error: { code, message: `Cafe24 API returned ${status}` },
          }),
        ]);
      }
    },
  );

  it.each([
    [
      '인증 실패',
      'CAFE24_AUTH_FAILED',
      () => new Cafe24AuthFailedError(401, 'pinmall', { error: 'x' }),
    ],
    [
      '한도 초과',
      'CAFE24_RATE_LIMITED',
      () => new Cafe24RateLimitedError(2, 3, 'pinmall'),
    ],
    [
      '전송 실패',
      'CAFE24_TRANSPORT_FAILED',
      () => new Cafe24TransportFailedError(new Error('ECONNRESET')),
    ],
    [
      '토큰 갱신 실패',
      'CAFE24_CALL_FAILED',
      () => new Cafe24TokenRefreshFailedError(503, 'unavailable'),
    ],
    [
      '자격 증명 부족',
      'CAFE24_CALL_FAILED',
      () => new Cafe24IncompleteCredentialsError('mall_id missing'),
    ],
    [
      'IntegrationError',
      'CAFE24_CALL_FAILED',
      () => new IntegrationError('INTEGRATION_NOT_CONNECTED', 'gone'),
    ],
    ['분류하지 못한 예외', 'CAFE24_CALL_FAILED', () => new Error('boom')],
  ] as const)(
    '클라이언트 예외(%s)는 도구 경로에서 %s 이고 행도 같은 코드다',
    async (_label, code, make) => {
      const { ops, service, cafe24 } = makeSubject();
      const err = make();
      cafe24.call.mockRejectedValue(err);
      const result = await ops.run(
        PRODUCT_GET,
        TOOL,
        acquireOf(freshCafe24Integration()),
      );
      expect(result).toMatchObject({
        kind: 'failed',
        code,
        message: err.message,
        requestSent: true,
      });
      expect('fromResponse' in (result as OpFailure)).toBe(false);
      expect(rows(service)).toEqual([
        expect.objectContaining({
          status: 'failed',
          error: { code, message: err.message },
        }),
      ]);
    },
  );

  it('분류하지 못한 예외는 도구 경로에서도 unclassified 를 싣는다', async () => {
    const { ops, cafe24 } = makeSubject();
    cafe24.call.mockRejectedValue(new Error('boom'));
    await expect(
      ops.run(PRODUCT_GET, TOOL, acquireOf(freshCafe24Integration())),
    ).resolves.toEqual({
      kind: 'failed',
      code: 'CAFE24_CALL_FAILED',
      message: 'boom',
      requestSent: true,
      unclassified: true,
      details: { mallId: 'pinmall' },
    });
  });

  it('인증 실패 예외는 상태와 에러 본문을 노드 규칙과 같이 싣는다', async () => {
    const { ops, cafe24 } = makeSubject();
    cafe24.call.mockRejectedValue(
      new Cafe24AuthFailedError(401, 'pinmall', { error: 'invalid_token' }),
    );
    await expect(
      ops.run(PRODUCT_GET, TOOL, acquireOf(freshCafe24Integration())),
    ).resolves.toMatchObject({
      code: 'CAFE24_AUTH_FAILED',
      status: 401,
      response: { error: 'invalid_token' },
      details: { mallId: 'pinmall', statusCode: 401 },
    });
  });

  it('MakeShop 도 같은 규칙으로 MAKESHOP 코드를 낸다', async () => {
    const { ops, makeshop } = makeSubject();
    const { operation, resource } = listAllMakeshopOperations().find(
      ({ operation }) =>
        operation.method === 'GET' && operation.requiredFields.length === 0,
    )!;
    const target: OpTarget = {
      service: 'makeshop',
      operationId: operation.id,
      resource,
      params: {},
    };
    const integration = makeMakeshopIntegration();
    makeshop.call.mockResolvedValueOnce({ status: 403, body: {} });
    await expect(
      ops.run(target, TOOL, acquireOf(integration)),
    ).resolves.toMatchObject({ code: 'MAKESHOP_AUTH_FAILED' });
    makeshop.call.mockRejectedValueOnce(
      new MakeshopAuthFailedError(401, 'pin_shop', { message: 'denied' }),
    );
    await expect(
      ops.run(target, TOOL, acquireOf(integration)),
    ).resolves.toMatchObject({ code: 'MAKESHOP_AUTH_FAILED' });
    makeshop.call.mockRejectedValueOnce(new Error('boom'));
    await expect(
      ops.run(target, TOOL, acquireOf(integration)),
    ).resolves.toMatchObject({ code: 'MAKESHOP_CALL_FAILED' });
  });

  it('attach 실패는 노드 규칙과 같다', async () => {
    const { ops } = makeSubject();
    const result = await ops.run(
      PRODUCT_GET,
      TOOL,
      acquireOf(freshCafe24Integration({ status: 'error' })),
    );
    expect(result).toMatchObject({
      code: 'INTEGRATION_NOT_CONNECTED',
      requestSent: false,
    });
  });
});

describe('IntegrationOps.scopeStatus', () => {
  const { resource, operation } = listAllCafe24Operations()[0];
  const required = scopeForOperation(resource, operation);

  function withScopes(scopes: unknown): Integration {
    const base = makeCafe24Integration();
    return makeCafe24Integration({
      credentials: { ...base.credentials, scopes },
    });
  }

  it('자격 증명의 scopes 에 권한 범위가 있으면 granted 다', () => {
    const { ops } = makeSubject();
    expect(
      ops.scopeStatus(withScopes([required]), 'cafe24', operation.id),
    ).toBe('granted');
  });

  it('목록에 없으면 missing 이다', () => {
    const { ops } = makeSubject();
    expect(
      ops.scopeStatus(
        withScopes(['mall.read_nothing']),
        'cafe24',
        operation.id,
      ),
    ).toBe('missing');
  });

  it('목록이 없으면 unknown 이다', () => {
    const { ops } = makeSubject();
    expect(ops.scopeStatus(withScopes(undefined), 'cafe24', operation.id)).toBe(
      'unknown',
    );
  });

  it('모르는 operation 은 missing 이다', () => {
    const { ops } = makeSubject();
    expect(
      ops.scopeStatus(withScopes([required]), 'cafe24', 'no_such_operation'),
    ).toBe('missing');
    expect(
      ops.scopeStatus(withScopes(undefined), 'cafe24', 'no_such_operation'),
    ).toBe('missing');
  });
});

describe('OpCall 단계 순서', () => {
  it('attach 는 통과한 validate 뒤에만, send 는 통과한 attach 뒤에만 부른다', async () => {
    const { ops } = makeSubject();
    const call = asCall(ops.begin(PRODUCT_GET, CTX));
    await expect(call.attach(freshCafe24Integration())).rejects.toThrow(
      'OpCall.attach() must follow a passing validate()',
    );
    await expect(call.validate()).resolves.toBeNull();
    await expect(call.send()).rejects.toThrow(
      'OpCall.send() must follow a passing attach()',
    );
  });
});

describe('MakeShop 페이지 입력', () => {
  const listOp = listAllMakeshopOperations().find(
    ({ operation }) =>
      operation.paginated &&
      operation.method === 'GET' &&
      operation.requiredFields.length === 0 &&
      !operation.path.includes('{'),
  );

  it('목록 operation 이 메타데이터에 있다', () => {
    expect(listOp).toBeDefined();
  });

  it('pagination.offset 을 page 로 바꿔 query 에 싣는다', async () => {
    const { ops, makeshop } = makeSubject();
    const integration = makeMakeshopIntegration();
    const result = await ops.run(
      {
        service: 'makeshop',
        operationId: listOp!.operation.id,
        params: {},
        pagination: { limit: 10, offset: 20 },
      },
      CTX,
      async () => integration,
    );
    expect(result).toMatchObject({ kind: 'response', status: 200 });
    expect(makeshop.call.mock.calls[0][1]).toMatchObject({
      query: { limit: 10, page: 3 },
    });
  });

  it('limit 의 배수가 아닌 offset 은 MAKESHOP_INVALID_PAGINATION 이다', async () => {
    const { ops, makeshop } = makeSubject();
    await expect(
      ops.run(
        {
          service: 'makeshop',
          operationId: listOp!.operation.id,
          params: {},
          pagination: { limit: 10, offset: 5 },
        },
        CTX,
        async () => makeMakeshopIntegration(),
      ),
    ).resolves.toMatchObject({
      kind: 'failed',
      code: 'MAKESHOP_INVALID_PAGINATION',
      requestSent: false,
    });
    expect(makeshop.call).not.toHaveBeenCalled();
  });
});

describe('assembleRequest', () => {
  const operation = {
    id: 'thing_update',
    method: 'PUT',
    path: 'things/{thing_no}/parts/{part_no}',
    requiredFields: [],
    fields: {
      thing_no: { location: 'path' as const },
      part_no: { location: 'path' as const },
      shop_no: { location: 'query' as const },
      name: { location: 'body' as const },
    },
  };

  it('필드 위치대로 나누고 선언되지 않은 키와 null 은 버린다. 경로 값은 인코딩한다', () => {
    expect(
      assembleRequest(
        operation,
        {
          thing_no: 'a b',
          part_no: 3,
          shop_no: 1,
          name: 'x',
          unknown: 'y',
          extra: null,
        },
        { limit: 5 },
      ),
    ).toEqual({
      request: {
        method: 'PUT',
        path: 'things/a%20b/parts/3',
        query: { shop_no: 1, limit: 5 },
        body: { name: 'x' },
      },
      unresolved: [],
    });
  });

  it('남은 자리표시자를 unresolved 로 돌려준다', () => {
    expect(assembleRequest(operation, { thing_no: 1 }, {}).unresolved).toEqual([
      '{part_no}',
    ]);
  });

  it('GET 은 body 를 싣지 않는다', () => {
    expect(
      assembleRequest({ ...operation, method: 'GET' }, { name: 'x' }, {})
        .request.body,
    ).toBeUndefined();
  });
});

/**
 * 시한 · 취소 · 요청 한도 초과를 실제 Cafe24 클라이언트로 가른다([CLE-NODE-INT-COMMON-OPS] 「결과와 에러」).
 *
 * - 호출자 신호의 `TimeoutError` 는 시한이다. 결과(`timedOut`)로 돌려주고 연속 전송 실패로 세지 않는다.
 * - 이름이 `AbortError` 인 이유(엔진 취소 · `ServerAbortReason`)는 취소다. 다시 던지고 행을 남기지 않는다.
 * - 요청 한 번의 한도 `timeoutMs` 초과는 전송 실패다. `timedOut` 없이 돌려주고 연속 전송 실패로 센다(REQ-INTSTAT-008).
 */
describe('시한 · 취소 · 요청 한도 — 실제 Cafe24 클라이언트', () => {
  interface RealSubject {
    ops: IntegrationOps;
    service: IntegrationsServiceMock;
    repo: { update: jest.Mock };
    fetchImpl: jest.Mock;
    integration: Integration;
  }

  /** 끊길 때까지 답하지 않는 fetch. 부르는 순간 `onCall` 을 실행한다. */
  function makeRealSubject(onCall: () => void = () => undefined): RealSubject {
    __resetCafe24LocksForTesting();
    const repo = { update: jest.fn().mockResolvedValue(undefined) };
    const fetchImpl = jest.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init.signal as AbortSignal;
          const fail = (): void => reject(makeAbortError());
          if (signal.aborted) return fail();
          signal.addEventListener('abort', fail, { once: true });
          onCall();
        }),
    );
    const client = new Cafe24ApiClient(
      repo as never,
      { transaction: jest.fn() } as never,
      fetchImpl as unknown as typeof fetch,
      jest.fn().mockResolvedValue(undefined),
    );
    const service = makeIntegrationsServiceMock();
    const ops = new IntegrationOps({
      integrationsService: asIntegrationsService(service),
      cafe24Client: client,
    });
    return {
      ops,
      service,
      repo,
      fetchImpl,
      integration: freshCafe24Integration(),
    };
  }

  it('보낸 뒤 호출자 시한(TimeoutError)이면 timedOut 결과와 행 한 줄이고 세지 않는다', async () => {
    const controller = new AbortController();
    const s = makeRealSubject(() => controller.abort(timeoutReason()));
    const result = await s.ops.run(
      PRODUCT_GET,
      { ...CTX, signal: controller.signal },
      async () => s.integration,
    );
    expect(result).toEqual({
      kind: 'failed',
      code: 'CAFE24_TRANSPORT_FAILED',
      message: 'Cafe24 call stopped by the caller deadline',
      requestSent: true,
      timedOut: true,
      details: { mallId: 'pinmall' },
    });
    expect(s.fetchImpl).toHaveBeenCalledTimes(1);
    expect(s.repo.update).not.toHaveBeenCalled();
    expect(rows(s.service)).toEqual([
      expect.objectContaining({
        status: 'failed',
        error: {
          code: 'CAFE24_TRANSPORT_FAILED',
          message: 'Cafe24 call stopped by the caller deadline',
        },
      }),
    ]);
  });

  it('보내기 전에 시한이 지났으면 보내지 않고 행도 남기지 않는다', async () => {
    const controller = new AbortController();
    controller.abort(timeoutReason());
    const s = makeRealSubject();
    await expect(
      s.ops.run(
        PRODUCT_GET,
        { ...CTX, signal: controller.signal },
        async () => s.integration,
      ),
    ).resolves.toMatchObject({
      kind: 'failed',
      code: 'CAFE24_TRANSPORT_FAILED',
      requestSent: false,
      timedOut: true,
    });
    expect(s.fetchImpl).not.toHaveBeenCalled();
    expect(rows(s.service)).toEqual([]);
  });

  it('통합을 얻는 중에 시한이 지나면 requestSent false 이고 행이 없다', async () => {
    const controller = new AbortController();
    const s = makeRealSubject();
    await expect(
      s.ops.run(PRODUCT_GET, { ...CTX, signal: controller.signal }, () => {
        controller.abort(timeoutReason());
        return Promise.reject(makeAbortError());
      }),
    ).resolves.toMatchObject({
      kind: 'failed',
      code: 'CAFE24_TRANSPORT_FAILED',
      requestSent: false,
      timedOut: true,
    });
    expect(rows(s.service)).toEqual([]);
  });

  it.each([
    ...SERVER_ABORT_KINDS.map(
      (kind) =>
        [
          `ServerAbortReason(${kind})`,
          () => makeServerAbortReason(kind),
        ] as const,
    ),
    ['이유 없는 abort()', () => undefined] as const,
  ])(
    '이름이 AbortError 인 이유(%s)는 취소라 다시 던지고 행이 없고 세지 않는다',
    async (_label, reason) => {
      const controller = new AbortController();
      const s = makeRealSubject(() => controller.abort(reason()));
      await expect(
        s.ops.run(
          PRODUCT_GET,
          { ...CTX, signal: controller.signal },
          async () => s.integration,
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(s.repo.update).not.toHaveBeenCalled();
      expect(rows(s.service)).toEqual([]);
    },
  );

  it('요청 한도 timeoutMs 를 넘기면 timedOut 없는 전송 실패이고 연속 전송 실패로 센다', async () => {
    const s = makeRealSubject();
    const result = await s.ops.run(
      PRODUCT_GET,
      { ...CTX, timeoutMs: 5 },
      async () => s.integration,
    );
    expect(result).toMatchObject({
      kind: 'failed',
      code: 'CAFE24_TRANSPORT_FAILED',
      requestSent: true,
      details: { mallId: 'pinmall' },
    });
    expect(result).not.toHaveProperty('timedOut');
    expect(result).not.toHaveProperty('unclassified');
    expect(s.repo.update).toHaveBeenCalledWith(s.integration.id, {
      consecutiveNetworkFailures: 1,
    });
    expect(rows(s.service)).toEqual([
      expect.objectContaining({
        status: 'failed',
        error: expect.objectContaining({ code: 'CAFE24_TRANSPORT_FAILED' }),
      }),
    ]);
  });
});

describe('429 재전송 끄기 — rateLimitRetry ([CLE-NODE-INT-COMMON-OPS-RESULT] 「다시 보내기」)', () => {
  const makeshopGet = listAllMakeshopOperations().find(
    ({ operation }) =>
      operation.method === 'GET' && operation.requiredFields.length === 0,
  )!;
  const MAKESHOP_GET: OpTarget = {
    service: 'makeshop',
    operationId: makeshopGet.operation.id,
    resource: makeshopGet.resource,
    params: {},
  };

  it("'off' 는 Cafe24 클라이언트에 넘기고 MakeShop 클라이언트에는 넘기지 않는다", async () => {
    const s = makeSubject();
    await s.ops.run(
      PRODUCT_UPDATE,
      { ...CTX, rateLimitRetry: 'off' },
      async () => freshCafe24Integration(),
    );
    await s.ops.run(MAKESHOP_GET, { ...CTX, rateLimitRetry: 'off' }, async () =>
      makeMakeshopIntegration(),
    );
    expect(s.cafe24.call).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ rateLimitRetry: 'off' }),
    );
    expect(s.makeshop.call).toHaveBeenCalledTimes(1);
    expect(s.makeshop.call.mock.calls[0][1]).not.toHaveProperty(
      'rateLimitRetry',
    );
  });

  it.each([undefined, 'on'] as const)(
    '옵션이 %s 면 Cafe24 클라이언트에 옵션을 넘기지 않는다',
    async (rateLimitRetry) => {
      const s = makeSubject();
      await s.ops.run(
        PRODUCT_UPDATE,
        { ...CTX, ...(rateLimitRetry ? { rateLimitRetry } : {}) },
        async () => freshCafe24Integration(),
      );
      expect(s.cafe24.call).toHaveBeenCalledTimes(1);
      expect(s.cafe24.call.mock.calls[0][1]).not.toHaveProperty(
        'rateLimitRetry',
      );
    },
  );

  describe('실제 Cafe24 클라이언트', () => {
    function makeRateLimitedSubject(headers: Record<string, string>): {
      ops: IntegrationOps;
      service: IntegrationsServiceMock;
      fetchImpl: jest.Mock;
      sleep: jest.Mock;
    } {
      __resetCafe24LocksForTesting();
      const fetchImpl = jest.fn(
        async () =>
          new Response(JSON.stringify({ error: { code: 429 } }), {
            status: 429,
            headers: { 'content-type': 'application/json', ...headers },
          }),
      );
      const sleep = jest.fn().mockResolvedValue(undefined);
      const client = new Cafe24ApiClient(
        { update: jest.fn().mockResolvedValue(undefined) } as never,
        { transaction: jest.fn() } as never,
        fetchImpl as unknown as typeof fetch,
        sleep,
      );
      const service = makeIntegrationsServiceMock();
      const ops = new IntegrationOps({
        integrationsService: asIntegrationsService(service),
        cafe24Client: client,
      });
      return { ops, service, fetchImpl, sleep };
    }

    it("'off' 면 첫 429 를 다시 보내지 않고 retryAfterMs 를 실은 실패로 돌려준다", async () => {
      const s = makeRateLimitedSubject({
        'retry-after': '3',
        'x-cafe24-call-remain': '2',
      });
      const result = await s.ops.run(
        PRODUCT_UPDATE,
        { ...CTX, rateLimitRetry: 'off' },
        async () => freshCafe24Integration(),
      );
      expect(result).toMatchObject({
        kind: 'failed',
        code: 'CAFE24_RATE_LIMITED',
        requestSent: true,
        status: 429,
        retryAfterMs: 3000,
        details: { mallId: 'pinmall', retries: 0, lastRetryAfterSec: 2 },
      });
      expect(s.fetchImpl).toHaveBeenCalledTimes(1);
      expect(s.sleep).not.toHaveBeenCalled();
      expect(rows(s.service)).toEqual([
        expect.objectContaining({
          status: 'failed',
          error: expect.objectContaining({ code: 'CAFE24_RATE_LIMITED' }),
        }),
      ]);
    });

    it("'off' 인데 Retry-After 가 없으면 retryAfterMs 를 싣지 않는다", async () => {
      const s = makeRateLimitedSubject({});
      const result = await s.ops.run(
        PRODUCT_UPDATE,
        { ...CTX, rateLimitRetry: 'off' },
        async () => freshCafe24Integration(),
      );
      expect(result).toMatchObject({
        code: 'CAFE24_RATE_LIMITED',
        status: 429,
      });
      expect(result).not.toHaveProperty('retryAfterMs');
    });

    // [CLE-NODE-INT-COMMON-OPS] 「회귀 위험과 확인」 — 노드 · 브리지처럼 옵션 없이 부르면 쓰기도 2번 다시 보낸다.
    it('옵션 없이 부른 쓰기는 429 에 2번 다시 보내고 retryAfterMs 가 없다', async () => {
      const s = makeRateLimitedSubject({ 'retry-after': '3' });
      const result = await s.ops.run(PRODUCT_UPDATE, CTX, async () =>
        freshCafe24Integration(),
      );
      expect(result).toMatchObject({
        kind: 'failed',
        code: 'CAFE24_RATE_LIMITED',
        status: 429,
        details: { retries: 2 },
      });
      expect(result).not.toHaveProperty('retryAfterMs');
      expect(s.fetchImpl).toHaveBeenCalledTimes(3);
      expect(s.sleep).toHaveBeenCalledTimes(2);
    });
  });
});
