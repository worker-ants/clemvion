import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  APP_FILTER,
  APP_GUARD,
  APP_INTERCEPTOR,
  APP_PIPE,
  DiscoveryModule,
} from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import {
  buildThrottlerOptions,
  ThrottlerStorageModule,
} from './common/throttler/throttler-storage.module';
import { RedisThrottlerStorage } from './common/throttler/redis-throttler.storage';
import { UserThrottlerGuard } from './common/guards/user-throttler.guard';
import { BullModule } from '@nestjs/bullmq';
import {
  appConfig,
  databaseConfig,
  redisConfig,
  s3Config,
  jwtConfig,
  mailConfig,
  llmConfig,
  oauthConfig,
  mcpConfig,
  interactionConfig,
  webauthnConfig,
} from './common/config';
import { GlobalExceptionFilter } from './common/filters/http-exception.filter';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { RedisModule } from './common/redis/redis.module';
import { MetricsModule } from './modules/metrics/metrics.module';
import { RolesGuard } from './common/guards/roles.guard';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { CustomValidationPipe } from './common/pipes/validation.pipe';
import { HealthModule } from './modules/health/health.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { WorkspacesModule } from './modules/workspaces/workspaces.module';
import { ExecutionsModule } from './modules/executions/executions.module';
import { WorkflowVersionsModule } from './modules/workflow-versions/workflow-versions.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { StatisticsModule } from './modules/statistics/statistics.module';
import { SystemStatusModule } from './modules/system-status/system-status.module';
import { WorkflowsModule } from './modules/workflows/workflows.module';
import { NodesModule } from './modules/nodes/nodes.module';
import { EdgesModule } from './modules/edges/edges.module';
import { TriggersModule } from './modules/triggers/triggers.module';
import { SchedulesModule } from './modules/schedules/schedules.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { AuthConfigsModule } from './modules/auth-configs/auth-configs.module';
import { WorkflowTestDatasetsModule } from './modules/workflow-test-datasets/workflow-test-datasets.module';
import { ProcedureBooksModule } from './modules/sop/procedure-books/procedure-books.module';
import { SopApprovalModule } from './modules/sop/approval/sop-approval.module';
import { SopAuthoringModule } from './modules/sop/authoring/sop-authoring.module';
import { SopInboxModule } from './modules/sop/inbox/sop-inbox.module';
import { SopScenariosModule } from './modules/sop/scenarios/sop-scenarios.module';
import { SharedProcedureBookTemplatesModule } from './modules/sop/shared-templates/shared-procedure-book-templates.module';
import { SopToolModule } from './modules/sop/tool/sop-tool.module';
import { FoldersModule } from './modules/folders/folders.module';
import { ExecutionEngineModule } from './modules/execution-engine/execution-engine.module';
import { WebsocketModule } from './modules/websocket/websocket.module';
import { MailModule } from './modules/mail/mail.module';
import { ModelConfigModule } from './modules/model-config/model-config.module';
import { LlmModule } from './modules/llm/llm.module';
import { WorkflowAssistantModule } from './modules/workflow-assistant/workflow-assistant.module';
import { KnowledgeBaseModule } from './modules/knowledge-base/knowledge-base.module';
import { AgentMemoryModule } from './modules/agent-memory/agent-memory.module';
import { HooksModule } from './modules/hooks/hooks.module';
import { ExternalInteractionModule } from './modules/external-interaction/external-interaction.module';
import { WebChatCorsModule } from './modules/web-chat-cors/web-chat-cors.module';
import { ChatChannelModule } from './modules/chat-channel/chat-channel.module';
import { AlertsModule } from './modules/alerts/alerts.module';
// 루트 TypeORM 옵션(엔티티 목록 포함)은 ./database/typeorm-options 가 만든다.
import { buildRootTypeOrmOptions } from './database/typeorm-options';

// ROOT_ENTITIES 정의는 ./database/root-entities 로 이동. 기존 import 사이트
// (app.module.spec 등) 호환을 위해 여기서 re-export 한다.
export { ROOT_ENTITIES } from './database/root-entities';

@Module({
  imports: [
    // 부팅 시 `@WorkspaceId()` reflection 캐너리가 등록된 컨트롤러를 훑는 데 쓴다
    // (`common/decorators/workspace-reflection-canary.ts`). 런타임 요청 경로에는 관여하지 않는다.
    DiscoveryModule,
    // Config
    ConfigModule.forRoot({
      isGlobal: true,
      load: [
        appConfig,
        databaseConfig,
        redisConfig,
        s3Config,
        jwtConfig,
        mailConfig,
        llmConfig,
        oauthConfig,
        mcpConfig,
        interactionConfig,
        webauthnConfig,
      ],
      envFilePath: '.env',
    }),

    // Database
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: buildRootTypeOrmOptions,
    }),

    // BullMQ (Redis-backed job queue for scheduled workflow execution)
    // redis.config 가 노출하는 password/tls 옵션을 누락 없이 전달 — 운영 Redis 에
    // AUTH 가 도입될 때 BullMQ Queue/Worker 의 reconnect loop (일일 스케줄러 fire
    // 실패) 회귀를 차단. cafe24-install-nonce-cache / continuation-bus 의 동일 패턴
    // (`...(password ? { password } : {})`) 과 일치.
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const password = config.get<string>('redis.password');
        const tls = config.get<boolean>('redis.tls');
        return {
          connection: {
            host: config.get<string>('redis.host'),
            port: config.get<number>('redis.port'),
            ...(password ? { password } : {}),
            ...(tls ? { tls: {} } : {}),
          },
        };
      },
    }),

    // Rate Limiting
    // 저장소는 공유 Redis, Redis 를 쓸 수 없으면 메모리 (RedisThrottlerStorage).
    ThrottlerModule.forRootAsync({
      imports: [ThrottlerStorageModule],
      inject: [RedisThrottlerStorage],
      useFactory: buildThrottlerOptions,
    }),

    // 공유 인프라 — command Redis 단일 연결 (ai-review INFO-12). @Global.
    RedisModule,

    // NF-OB-07 도메인 메트릭 — @Global, 계측 지점(execution-engine·llm·continuation)에 주입.
    MetricsModule,

    // Feature Modules
    HealthModule,
    AuthModule,
    UsersModule,
    WorkspacesModule,
    ExecutionsModule,
    WorkflowVersionsModule,
    NotificationsModule,
    AuditLogsModule,
    DashboardModule,
    StatisticsModule,
    SystemStatusModule,
    WorkflowsModule,
    NodesModule,
    EdgesModule,
    TriggersModule,
    SchedulesModule,
    IntegrationsModule,
    AuthConfigsModule,
    WorkflowTestDatasetsModule,
    ProcedureBooksModule,
    SopApprovalModule,
    SopAuthoringModule,
    SopInboxModule,
    SopScenariosModule,
    SharedProcedureBookTemplatesModule,
    SopToolModule,
    FoldersModule,
    ExecutionEngineModule,
    WebsocketModule,
    MailModule,
    ModelConfigModule,
    LlmModule,
    KnowledgeBaseModule,
    AgentMemoryModule,
    HooksModule,
    ExternalInteractionModule,
    WebChatCorsModule,
    ChatChannelModule,
    AlertsModule,
    WorkflowAssistantModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
    { provide: APP_PIPE, useClass: CustomValidationPipe },
    { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    // JwtAuthGuard 를 throttler 앞에 둬서 req.user 가 채워진 상태로 throttle 키를
    // 만든다 → UserThrottlerGuard 가 사용자당 rate-limit (re-run §12 등) 보장.
    // @Public 라우트(login/register 등)는 JwtAuthGuard 가 통과시키고 throttler 가
    // IP 폴백으로 여전히 보호하므로 pre-auth flood 방어는 유지된다.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: UserThrottlerGuard },
    // RolesGuard 는 JwtAuthGuard 다음에 실행돼야 한다 (req.user 가 채워진 뒤 역할 검사).
    // @Roles 가 붙지 않은 라우트는 default-allow 로 통과하므로 opt-in 시맨틱은 유지된다.
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
