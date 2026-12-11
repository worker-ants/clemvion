import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { appConfig, databaseConfig, llmConfig } from '../../../common/config';
import { ROOT_ENTITIES } from '../../../database/root-entities';
import { INVALID_WHERE_VALUES_BEHAVIOR } from '../../../database/typeorm-options';
import { LlmModule } from '../../llm/llm.module';
import { ModelConfigModule } from '../../model-config/model-config.module';

/**
 * `eval:sop` 전용 경량 DI 모듈. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「명령」.
 *
 * [RAG 품질 평가 CLI](../../knowledge-base/eval/eval-cli.module.ts)와 같은 방식이다. `AppModule` 을 부팅하지 않고
 * 제품 `LlmService` 와 모델 설정 조회만 재구성한다. 그래서 큐 · 워커 · 실행 엔진이 깨어나지 않는다.
 * 모델 설정과 사용량 기록이 DB 에 있으므로 DB 연결은 필요하다.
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
        // 엔티티 간 관계(ModelConfig→Workspace 등) 메타데이터가 모두 있어야 해서 앱 루트 목록을 그대로 쓴다.
        entities: [...ROOT_ENTITIES],
        synchronize: false,
        logging: false,
        invalidWhereValuesBehavior: INVALID_WHERE_VALUES_BEHAVIOR,
      }),
    }),
    LlmModule,
    ModelConfigModule,
  ],
  exports: [LlmModule],
})
export class SopEvalCliModule {}
