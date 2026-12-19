/**
 * 실제 Nest 모듈을 외부 연결 없이 컴파일하는 배선 시험의 공통 준비물.
 *
 * 사용하는 시험 파일은 맨 위에서 `AppModule` 파일을 먼저 import 해야 한다(모듈 파일 사이의 순환 import 를 운영과
 * 같은 순서로 푼다). 그리고 `jest.mock('bullmq', ...)` 를 직접 두고 `./bullmq-without-connections` 의 값으로 채운다.
 * 이 파일은 `@nestjs/bullmq` 를 불러오므로 mock 팩토리가 이 파일을 거치면 순환이 생겨서 별도 파일로 뒀다.
 */
import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { getDataSourceToken } from '@nestjs/typeorm';
import {
  appConfig,
  databaseConfig,
  interactionConfig,
  jwtConfig,
  llmConfig,
  mailConfig,
  mcpConfig,
  oauthConfig,
  redisConfig,
  s3Config,
  webauthnConfig,
} from '../../../common/config';
import { RedisModule } from '../../../common/redis/redis.module';
import { MetricsModule } from '../../metrics/metrics.module';

/** `TypeOrmModule.forFeature` 의 Repository 팩토리가 부르는 만큼만 있는 DataSource. */
const fakeDataSource = {
  options: { type: 'postgres' },
  entityMetadatas: [],
  manager: {},
  getRepository: () => ({}),
};

@Global()
@Module({
  providers: [{ provide: getDataSourceToken(), useValue: fakeDataSource }],
  exports: [getDataSourceToken()],
})
class FakeDataSourceModule {}

/** 운영 설정 로더에 필수 값만 덮는다. Redis 는 닫힌 포트를 가리켜 실수로 연결해도 개발 머신의 Redis 에 닿지 않게 한다. */
const testConfig = () => ({
  s3: {
    bucket: 'test-bucket',
    endpoint: 'http://127.0.0.1:1',
    accessKey: 'test',
    secretKey: 'test',
    region: 'us-east-1',
  },
  redis: { host: '127.0.0.1', port: 1 },
});

/**
 * 컴파일할 모듈 앞에 놓는 imports. 가짜 DataSource · 운영 설정 로더 · 닫힌 포트의 BullMQ 연결과
 * AppModule 이 전역으로 두는 모듈(Redis · Metrics)이다.
 */
export function externalFreeImports() {
  return [
    FakeDataSourceModule,
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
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
        testConfig,
      ],
    }),
    BullModule.forRoot({ connection: { host: '127.0.0.1', port: 1 } }),
    RedisModule,
    MetricsModule,
  ];
}
