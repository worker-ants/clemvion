import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bullmq';
import { Integration } from './entities/integration.entity';
import { IntegrationUsageLog } from './entities/integration-usage-log.entity';
import { IntegrationOAuthState } from './entities/integration-oauth-state.entity';
import { IntegrationOAuthPreview } from './entities/integration-oauth-preview.entity';
import { IntegrationExpiryDispatch } from './entities/integration-expiry-dispatch.entity';
import { Node } from '../nodes/entities/node.entity';
import { User } from '../users/entities/user.entity';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { MEMBER_PERSONAL_INTEGRATIONS_PURGER } from '../workspaces/member-personal-integrations.port';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { McpModule } from '../mcp/mcp.module';
import { IntegrationsController } from './integrations.controller';
import { ThirdPartyOAuthController } from './third-party-oauth.controller';
import {
  IntegrationsTestHooksController,
  isE2eTestHooksEnabled,
} from './integrations-test-hooks.controller';
import { IntegrationsService } from './integrations.service';
import { MemberPersonalIntegrationsPurgerService } from './member-personal-integrations-purger.service';
import { IntegrationGrantedScopesQuery } from './integration-granted-scopes.query';
import { IntegrationOAuthService } from './integration-oauth.service';
import { PendingInstallWriter } from './pending-install-writer';
import { IntegrationActionRequiredNotifier } from './integration-action-required-notifier.service';
import { Cafe24InstallNonceCache } from './cafe24-install-nonce-cache.service';
import { Cafe24InstallRateLimitService } from './cafe24-install-rate-limit.service';
import {
  IntegrationExpiryScannerService,
  INTEGRATION_EXPIRY_QUEUE,
} from './integration-expiry-scanner.service';
import { CAFE24_REFRESH_QUEUE } from './cafe24-token-refresh.constants';

@Module({
  imports: [
    // Node is queried directly for usage-tracking — Node is a widely-read
    // domain entity and a dedicated read-only service did not yet exist.
    // User is read only to look up per-user notification preferences.
    TypeOrmModule.forFeature([
      Integration,
      IntegrationUsageLog,
      IntegrationOAuthState,
      IntegrationOAuthPreview,
      IntegrationExpiryDispatch,
      Node,
      User,
    ]),
    BullModule.registerQueue({ name: INTEGRATION_EXPIRY_QUEUE }),
    // Background refresh 패스가 enqueue 할 큐. 같은 큐를 Cafe24Module 이
    // worker 와 함께 별도 registerQueue — BullMQ 의 registerQueue 는 동일
    // 이름 다중 호출에 idempotent (Redis queue 는 동일 인스턴스 참조).
    BullModule.registerQueue({ name: CAFE24_REFRESH_QUEUE }),
    WorkspacesModule,
    NotificationsModule,
    AuditLogsModule,
    McpModule,
  ],
  controllers: [
    IntegrationsController,
    ThirdPartyOAuthController,
    // e2e 전용 훅. NODE_ENV=test · E2E_TEST_HOOKS=1 일 때만 등록해 운영에는 라우트 자체가 없다. 이 판정은 모듈을
    // 불러올 때 한 번 하므로 두 변수는 서버 기동 전에 있어야 한다. 핸들러 안의 같은 게이트는 방어선으로 남는다.
    ...(isE2eTestHooksEnabled() ? [IntegrationsTestHooksController] : []),
  ],
  providers: [
    IntegrationsService,
    IntegrationOAuthService,
    PendingInstallWriter,
    IntegrationExpiryScannerService,
    IntegrationActionRequiredNotifier,
    Cafe24InstallNonceCache,
    Cafe24InstallRateLimitService,
    IntegrationGrantedScopesQuery,
    // 멤버가 나가거나 제거될 때 그 사람의 개인 통합을 지운다(REQ-INTMGMT-065). **토큰 별칭**은 워크스페이스 서비스가
    // 모듈 import 없이 `ModuleRef.get(TOKEN, { strict: false })` 로 찾는 입구다. 이 모듈이 WorkspacesModule 을 import
    // 하므로 반대로 import 하면 순환이 닫힌다(`member-personal-integrations.port.ts`).
    MemberPersonalIntegrationsPurgerService,
    {
      provide: MEMBER_PERSONAL_INTEGRATIONS_PURGER,
      useExisting: MemberPersonalIntegrationsPurgerService,
    },
  ],
  exports: [
    IntegrationsService,
    IntegrationActionRequiredNotifier,
    Cafe24InstallNonceCache,
    // 워크플로우 모듈의 SOP 에이전트 그래프 경고 평가기가 읽는다.
    IntegrationGrantedScopesQuery,
  ],
})
export class IntegrationsModule {}
