/**
 * `integrationOpsProvider` 팩토리를 Nest DI 로 해석한다.
 *
 * optional 인 API · MCP 클라이언트의 유무 조합마다 실행 층이 만들어지는지 본다. 주입된 클라이언트로 호출하고
 * 주입된 `IntegrationsService` 에 활동 로그를 남기는지, 없는 서비스는 `INTEGRATION_SERVICE_UNAVAILABLE` 로
 * 거절하는지도 본다. 실제 모듈 배선은 `modules/execution-engine/execution-engine.module.integration.spec.ts` 가 본다.
 */
import { Test } from '@nestjs/testing';
import type { Provider } from '@nestjs/common';
import { IntegrationsService } from '../../../modules/integrations/integrations.service';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
} from '../../../modules/integrations/__test-utils__/integrations-service.mock';
import { McpClientService } from '../../../modules/mcp/mcp-client.service';
import { Cafe24ApiClient } from '../cafe24/cafe24-api.client';
import { MakeshopApiClient } from '../makeshop/makeshop-api.client';
import { listAllMakeshopOperations } from '../makeshop/metadata/index';
import {
  makeCafe24Integration,
  makeMakeshopIntegration,
  rows,
} from '../ops-pin/__test-utils__/ops-pin-fixtures';
import { makeMcpIntegration } from './__test-utils__/message-integrations';
import { IntegrationOps } from './integration-ops';
import { IntegrationOpsModule } from './integration-ops.module';
import { integrationOpsProvider } from './integration-ops.provider';
import type {
  OpContext,
  OperationOpTarget,
  OperationService,
} from './integration-ops.types';

const DAY_MS = 24 * 60 * 60 * 1000;

const CTX: OpContext = { nodeExecutionId: 'ne-1', dryRun: 'off' };

const makeshopRead = listAllMakeshopOperations().find(
  ({ operation }) =>
    operation.method === 'GET' && operation.requiredFields.length === 0,
);

const TARGETS: Record<OperationService, OperationOpTarget> = {
  cafe24: {
    service: 'cafe24',
    operationId: 'product_get',
    resource: 'product',
    params: { product_no: 7 },
  },
  makeshop: {
    service: 'makeshop',
    operationId: makeshopRead!.operation.id,
    resource: makeshopRead!.resource,
    params: {},
  },
};

/** 토큰이 아직 유효한 통합. 클라이언트가 갱신하러 가지 않게 한다. */
const INTEGRATIONS = {
  cafe24: () =>
    makeCafe24Integration({
      tokenExpiresAt: new Date(Date.now() + DAY_MS),
      consecutiveNetworkFailures: 0,
    }),
  makeshop: () =>
    makeMakeshopIntegration({ tokenExpiresAt: new Date(Date.now() + DAY_MS) }),
};

function makeClient() {
  return {
    call: jest.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
  };
}

async function resolve(present: OperationService[]) {
  const service = makeIntegrationsServiceMock();
  const clients = { cafe24: makeClient(), makeshop: makeClient() };
  const providers: Provider[] = [
    integrationOpsProvider,
    { provide: IntegrationsService, useValue: asIntegrationsService(service) },
  ];
  if (present.includes('cafe24')) {
    providers.push({ provide: Cafe24ApiClient, useValue: clients.cafe24 });
  }
  if (present.includes('makeshop')) {
    providers.push({ provide: MakeshopApiClient, useValue: clients.makeshop });
  }
  const moduleRef = await Test.createTestingModule({ providers }).compile();
  return { ops: moduleRef.get(IntegrationOps), service, clients };
}

describe('integrationOpsProvider', () => {
  it('MakeShop 읽기 operation fixture 가 있다(아래 테스트의 전제)', () => {
    expect(makeshopRead).toBeDefined();
  });

  it.each<[string, OperationService[]]>([
    ['둘 다', ['cafe24', 'makeshop']],
    ['Cafe24 만', ['cafe24']],
    ['MakeShop 만', ['makeshop']],
    ['둘 다 없음', []],
  ])(
    'API 클라이언트가 %s 주입되면 실행 층을 만들고 서비스마다 주입 여부대로 동작한다',
    async (_label, present) => {
      const { ops, service, clients } = await resolve(present);
      expect(ops).toBeInstanceOf(IntegrationOps);

      for (const name of ['cafe24', 'makeshop'] as const) {
        const target = TARGETS[name];
        if (!present.includes(name)) {
          expect(ops.begin(target, CTX)).toMatchObject({
            kind: 'failed',
            code: 'INTEGRATION_SERVICE_UNAVAILABLE',
            requestSent: false,
          });
          continue;
        }
        const integration = INTEGRATIONS[name]();
        await expect(
          ops.run(target, CTX, () => Promise.resolve(integration)),
        ).resolves.toMatchObject({ kind: 'response', status: 200 });
        expect(clients[name].call).toHaveBeenCalledTimes(1);
      }
      // 활동 로그는 주입된 IntegrationsService 에 남는다. 호출한 서비스마다 한 줄이다.
      expect(rows(service)).toHaveLength(present.length);
    },
  );
});

describe('integrationOpsProvider — MCP 클라이언트', () => {
  const target = {
    service: 'mcp',
    tool: 'echo',
    args: {},
    inputSchema: { type: 'object' },
  } as const;

  async function opsWith(providers: Provider[]): Promise<IntegrationOps> {
    const moduleRef = await Test.createTestingModule({
      providers: [
        integrationOpsProvider,
        {
          provide: IntegrationsService,
          useValue: asIntegrationsService(makeIntegrationsServiceMock()),
        },
        ...providers,
      ],
    }).compile();
    return moduleRef.get(IntegrationOps);
  }

  it('주입되면 그 클라이언트로 연결한다', async () => {
    const connect = jest.fn().mockRejectedValue(new Error('refused'));
    const ops = await opsWith([
      { provide: McpClientService, useValue: { connect } },
    ]);
    await expect(
      ops.run(target, CTX, () =>
        Promise.resolve(makeMcpIntegration({ url: 'https://mcp.example.com' })),
      ),
    ).resolves.toMatchObject({ kind: 'failed', code: 'MCP_CONNECT_FAILED' });
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('없으면 INTEGRATION_SERVICE_UNAVAILABLE 이다', async () => {
    const ops = await opsWith([]);
    expect(ops.begin(target, CTX)).toMatchObject({
      kind: 'failed',
      code: 'INTEGRATION_SERVICE_UNAVAILABLE',
      requestSent: false,
    });
  });
});

describe('IntegrationOpsModule', () => {
  it('서버를 내릴 때 주입한 인스턴스의 SMTP 연결을 닫는다', async () => {
    const ops = new IntegrationOps({});
    const close = jest.spyOn(ops, 'close');
    const moduleRef = await Test.createTestingModule({
      providers: [
        IntegrationOpsModule,
        { provide: IntegrationOps, useValue: ops },
      ],
    }).compile();
    await moduleRef.close();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
