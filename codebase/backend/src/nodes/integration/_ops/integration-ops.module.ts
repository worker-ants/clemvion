import { Module, type OnModuleDestroy } from '@nestjs/common';
import { IntegrationsModule } from '../../../modules/integrations/integrations.module.js';
import { McpModule } from '../../../modules/mcp/mcp.module.js';
import { Cafe24Module } from '../cafe24/cafe24.module.js';
import { MakeshopModule } from '../makeshop/makeshop.module.js';
import { IntegrationOps } from './integration-ops.js';
import { integrationOpsProvider } from './integration-ops.provider.js';

/**
 * 통합 operation 실행 층([CLE-NODE-INT-COMMON-OPS]) 모듈. 실행 층을 주입받는 모듈은 provider 를 따로 등록하지 않고
 * 이 모듈을 import 한다. 그래야 실행 엔진과 SOP 도구 실행기가 같은 인스턴스를 쓰고 API 클라이언트 배선이 한 곳에 모인다.
 * 서버를 내릴 때 그 인스턴스가 열어 둔 SMTP 연결을 닫는다.
 */
@Module({
  imports: [IntegrationsModule, Cafe24Module, MakeshopModule, McpModule],
  providers: [integrationOpsProvider],
  exports: [IntegrationOps],
})
export class IntegrationOpsModule implements OnModuleDestroy {
  constructor(private readonly ops: IntegrationOps) {}

  onModuleDestroy(): void {
    this.ops.close();
  }
}
