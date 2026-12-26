import type { FactoryProvider } from '@nestjs/common';
import { IntegrationsService } from '../../../modules/integrations/integrations.service.js';
import { McpClientService } from '../../../modules/mcp/mcp-client.service.js';
import { Cafe24ApiClient } from '../cafe24/cafe24-api.client.js';
import { MakeshopApiClient } from '../makeshop/makeshop-api.client.js';
import { IntegrationOps } from './integration-ops.js';

/**
 * 실행 층을 Nest provider 로 등록한다([CLE-NODE-INT-COMMON-OPS] 「옮기는 순서」 0단계). AI 에이전트 브리지가
 * `HandlerDependencies.integrationOps` 로 받는다. API · MCP 클라이언트가 없는 환경이면 그 서비스의 `begin` 이
 * `INTEGRATION_SERVICE_UNAVAILABLE` 를 돌려준다.
 */
export const integrationOpsProvider: FactoryProvider<IntegrationOps> = {
  provide: IntegrationOps,
  useFactory: (
    integrationsService: IntegrationsService,
    cafe24Client?: Cafe24ApiClient,
    makeshopClient?: MakeshopApiClient,
    mcpClient?: McpClientService,
  ) =>
    new IntegrationOps({
      integrationsService,
      cafe24Client,
      makeshopClient,
      mcpClient,
    }),
  inject: [
    IntegrationsService,
    { token: Cafe24ApiClient, optional: true },
    { token: MakeshopApiClient, optional: true },
    { token: McpClientService, optional: true },
  ],
};
