import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Trigger } from '../triggers/entities/trigger.entity';
import { Node } from '../nodes/entities/node.entity';
import { Workspace } from '../workspaces/entities/workspace.entity';
import { Workflow } from '../workflows/entities/workflow.entity';
import { Integration } from '../integrations/entities/integration.entity';
import { HooksController } from './hooks.controller';
import { HooksService } from './hooks.service';
import { PublicWebhookQuotaService } from './public-webhook-quota.service';
import { PublicWebhookThrottleGuard } from './public-webhook-throttle.guard';
import { HookTriggerThrottlerGuard } from './hook-trigger-throttler.guard';
import { EmbedConfigService } from './embed-config.service';
import { WebChatIdentityService } from './webchat-identity.service';
import { ExecutionEngineModule } from '../execution-engine/execution-engine.module';
import { ExternalInteractionModule } from '../external-interaction/external-interaction.module';
import { ExecutionsModule } from '../executions/executions.module';
import { ChatChannelModule } from '../chat-channel/chat-channel.module';
import { AuthConfigsModule } from '../auth-configs/auth-configs.module';
import { SecretStoreModule } from '../secret-store/secret-store.module';

@Module({
  imports: [
    // Integration: 웹채팅 고객 식별 회원 ID 출처의 Cafe24 쇼핑몰 ID(mall_id) 조회.
    TypeOrmModule.forFeature([Trigger, Node, Workspace, Workflow, Integration]),
    ExecutionEngineModule,
    forwardRef(() => ExternalInteractionModule),
    forwardRef(() => ExecutionsModule),
    // ChatChannelInboundAuthenticator 는 ChatChannelModule 에서 export — secret store
    // 의존성은 그 안에 캡슐화 (Guard 패턴).
    ChatChannelModule,
    // Webhook 인증 검증 위임 — AuthConfigsService.verifyWebhookRequest.
    AuthConfigsModule,
    // 웹채팅 고객 식별 시크릿 조회 — WebChatIdentityService.
    SecretStoreModule,
  ],
  controllers: [HooksController],
  providers: [
    HooksService,
    PublicWebhookQuotaService,
    PublicWebhookThrottleGuard,
    HookTriggerThrottlerGuard,
    EmbedConfigService,
    WebChatIdentityService,
  ],
})
export class HooksModule {}
