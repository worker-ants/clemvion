import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { appConfig, databaseConfig, llmConfig } from '../../../common/config';
import { ROOT_ENTITIES } from '../../../database/root-entities';
import { INVALID_WHERE_VALUES_BEHAVIOR } from '../../../database/typeorm-options';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuditLog } from '../../audit-logs/entities/audit-log.entity';
import { MetricsModule } from '../../metrics/metrics.module';
import { ModelConfig } from '../../model-config/entities/model-config.entity';
import { ModelConfigService } from '../../model-config/model-config.service';
import { LlmUsageLog } from '../entities/llm-usage-log.entity';
import { LLMClientFactory } from '../llm-client.factory';
import { LlmUsageLogService } from '../llm-usage-log.service';
import { LlmService } from '../llm.service';

/**
 * 평가 명령이 함께 쓰는 경량 DI 모듈. 설정 · DB 연결과 제품 `LlmService` · `ModelConfigService` 를 등록한다.
 * 근거: NERV `CLE-KB-EVAL` 「부트스트랩 격리」.
 *
 * [RAG 품질 평가](../../knowledge-base/eval/eval-cli.module.ts)와 [`eval:sop`](../../sop/eval/sop-eval-cli.module.ts)
 * 의 모듈이 불러온다. 두 명령은 `AppModule` 을 부팅하지 않아서 큐 · 워커 · 실행 엔진이 깨어나지 않는다. 모델 설정과
 * 사용량 기록이 DB 에 있으므로 DB 연결은 필요하다.
 *
 * `LlmModule` · `ModelConfigModule` 은 불러오지 않는다. `ModelConfigModule` 이 불러오는 `AuditLogsModule` 에
 * BullMQ 큐와 워커가 있어서 부팅이 실패하거나 워커가 뜬다. 필요한 서비스만 직접 등록한다. 큐 등록을
 * `AuditLogsModule` 에서 떼어 내는 구조 분리는 제품 모듈을 건드려야 해서 이 모듈의 범위 밖이다.
 *
 * 이 목록은 제품 `LlmModule` · `ModelConfigModule` 의 provider 를 손으로 복제한 것이다. 여기 등록한 서비스의 생성자
 * 의존성이 바뀌면 이 목록을 함께 고친다. 빠뜨리면 두 평가 모듈의 spec 이 `compile` 단계에서 DI 오류로 잡는다.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [appConfig, databaseConfig, llmConfig],
      envFilePath: '.env',
    }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        type: 'postgres' as const,
        host: configService.get<string>('database.host'),
        port: configService.get<number>('database.port'),
        username: configService.get<string>('database.username'),
        password: configService.get<string>('database.password'),
        database: configService.get<string>('database.database'),
        // 엔티티 간 관계(ModelConfig→Workspace 등)의 메타데이터가 모두 있어야 해서 앱 루트 목록을 그대로 쓴다.
        // 이 목록을 불러와도 큐 · 프로세서는 뜨지 않는다. 그 모듈들이 이 모듈의 DI 그래프에 없다.
        entities: [...ROOT_ENTITIES],
        synchronize: false,
        logging: false,
        // 앱 루트와 같은 where 처리(`database/typeorm-options.ts`). 기본값에 기대지 않고 명시한다.
        invalidWhereValuesBehavior: INVALID_WHERE_VALUES_BEHAVIOR,
      }),
    }),
    TypeOrmModule.forFeature([ModelConfig, LlmUsageLog, AuditLog]),
    MetricsModule,
  ],
  providers: [
    AuditLogsService,
    ModelConfigService,
    LLMClientFactory,
    LlmUsageLogService,
    LlmService,
  ],
  exports: [LlmService, ModelConfigService],
})
export class LlmEvalCliModule {}
