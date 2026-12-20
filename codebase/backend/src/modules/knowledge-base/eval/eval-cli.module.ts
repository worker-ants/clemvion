import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { appConfig, databaseConfig, llmConfig } from '../../../common/config';
import { ROOT_ENTITIES } from '../../../database/root-entities';
import { INVALID_WHERE_VALUES_BEHAVIOR } from '../../../database/typeorm-options';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuditLog } from '../../audit-logs/entities/audit-log.entity';
import { LlmUsageLog } from '../../llm/entities/llm-usage-log.entity';
import { LLMClientFactory } from '../../llm/llm-client.factory';
import { LlmUsageLogService } from '../../llm/llm-usage-log.service';
import { LlmService } from '../../llm/llm.service';
import { RerankClientFactory } from '../../llm/rerank/rerank-client.factory';
import { MetricsModule } from '../../metrics/metrics.module';
import { ModelConfig } from '../../model-config/entities/model-config.entity';
import { ModelConfigService } from '../../model-config/model-config.service';
import { RagSearchService } from '../search/rag-search.service';
import { RerankService } from '../search/rerank.service';

/**
 * 평가 하베스 CLI 전용 경량 DI 모듈.
 *
 * `KnowledgeBaseModule` 은 `RagSearchService` 와 함께 BullMQ 큐·프로세서
 * (document-embedding / graph-extraction / stuck-recovery) 를 등록한다 →
 * `createApplicationContext(AppModule)` 로 부팅하면 워커가 실 작업 job 을
 * 소비한다. 본 모듈은 **큐·프로세서를 제외**하고 검색 경로(`RagSearchService`/
 * `RerankService`)와 `LlmService`, 그리고 이 서비스들이 의존하는 서비스만 재구성해,
 * CLI 스크립트가 운영 워커를 깨우지 않고 DI 를 쓰게 한다(프로젝트의 "스크립트는 AppModule 미부팅" 관례 준수).
 *
 * `LlmModule` · `ModelConfigModule` 도 불러오지 않는다. `ModelConfigModule` 이 불러오는 `AuditLogsModule` 에
 * BullMQ 큐와 워커가 있어서 부팅이 실패하거나 워커가 뜬다. `RagSearchService`/`RerankService` 는 raw SQL
 * (DataSource) · `LlmService` · `ModelConfigService` · `RerankClientFactory` 를 쓴다. 이 서비스들과 이들이 의존하는
 * 서비스만 직접 등록한다. [`eval:sop` 의 모듈](../../sop/eval/sop-eval-cli.module.ts)과 같은 방식이다.
 *
 * 이 목록은 제품 `LlmModule` · `ModelConfigModule` 의 provider 를 손으로 복제한 것이다. 여기 등록한 서비스의 생성자
 * 의존성이 바뀌면 이 목록을 함께 고친다. 빠뜨리면 같은 폴더의 spec 이 `compile` 단계에서 DI 오류로 잡는다.
 *
 * 엔티티 메타데이터는 app.module 과 공유하는 `ROOT_ENTITIES` 전체를 등록해 충족
 * (ModelConfig→Workspace 등 관계 타깃 누락 방지. 검색/생성의 document_chunk·
 * knowledge_base 직접 접근은 raw SQL 이라 별도 메타 불요).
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
        // 명시 목록 재사용: 엔티티 간 관계(예: ModelConfig→Workspace) 메타데이터가
        // 모두 로드돼야 하므로 autoLoadEntities 로는 부족(관계 타깃 누락). app.module
        // 의 ROOT_ENTITIES 를 그대로 import — import 만으로 큐/프로세서가 기동되진
        // 않는다(해당 모듈이 본 모듈 DI 그래프에 없으므로 미인스턴스화).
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
    RerankClientFactory,
    RerankService,
    RagSearchService,
  ],
  exports: [RagSearchService, LlmService],
})
export class EvalCliModule {}
