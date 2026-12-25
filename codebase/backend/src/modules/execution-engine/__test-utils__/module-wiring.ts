/**
 * 실제 Nest 모듈을 외부 연결 없이 컴파일하는 배선 시험의 공통 준비물. 컴파일만 하고 `init()` 은 부르지 않는다.
 *
 * 사용하는 시험 파일은 맨 위에서 `AppModule` 파일을 먼저 import 해야 한다(모듈 파일 사이의 순환 import 를 운영과
 * 같은 순서로 푼다). 그리고 `jest.mock('bullmq', ...)` 를 직접 두고 `./bullmq-without-connections` 의 값으로 채운다.
 * 이 파일은 `@nestjs/bullmq` 를 불러오므로 mock 팩토리가 이 파일을 거치면 순환이 생겨서 별도 파일로 뒀다.
 *
 * `jest.mock` 여러 줄은 시험 파일마다 되풀이해서 둔다. ts-jest 는 `jest.mock` 을 그 파일의 import 보다 위로 올리는데,
 * 다른 파일로 빼면 이 순서가 import 를 적은 순서에 달린다. `AppModule` 보다 늦게 불러오면 앱 모듈은 진짜 BullMQ 를
 * 쓰는데도 아래의 확인은 통과한다.
 *
 * 사용하는 곳은 `execution-engine` 과 `sop/tool` 의 배선 시험 둘이다. 셋째가 생기면 두 파일을 공용 위치로 옮긴다.
 */
import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { getDataSourceToken } from '@nestjs/typeorm';
import { Queue, QueueEvents, Worker } from 'bullmq';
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
import type { SopToolExecutor } from '../../sop/tool/sop-tool-executor';
import { ConnectionFreeBullmq } from './bullmq-without-connections';

/** 아무것도 듣지 않는 주소. 실수로 연결해도 개발 머신의 Redis 나 S3 에 닿지 않게 한다. */
const CLOSED_ADDRESS = { host: '127.0.0.1', port: 1 };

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

/** 운영 설정 로더에 필수 값만 덮는다. */
const testConfig = () => ({
  s3: {
    bucket: 'test-bucket',
    endpoint: `http://${CLOSED_ADDRESS.host}:${CLOSED_ADDRESS.port}`,
    accessKey: 'test',
    secretKey: 'test',
    region: 'us-east-1',
  },
  redis: CLOSED_ADDRESS,
});

/**
 * 시험 파일에 BullMQ 가짜가 빠졌으면 바로 실패시킨다. 빠진 채로 두면 단언은 통과하고 `afterAll` 이 5초 제한에 걸려서
 * 원인을 알기 어렵다.
 */
function assertBullmqIsFake(): void {
  const real = Object.entries({ Queue, QueueEvents, Worker })
    .filter(
      ([, bullmqClass]) => (bullmqClass as unknown) !== ConnectionFreeBullmq,
    )
    .map(([name]) => name);
  if (real.length === 0) return;
  throw new Error(
    `BullMQ 의 ${real.join(' · ')} 가 가짜로 바뀌지 않아서 컴파일하면 Redis 에 연결한다. ` +
      "시험 파일에 jest.mock('bullmq', ...) 를 두고 " +
      '__test-utils__/bullmq-without-connections 의 bullmqWithoutConnections() 를 돌려주게 한다.',
  );
}

/**
 * 컴파일할 모듈 앞에 놓는 imports. 가짜 DataSource · 운영 설정 로더 · 닫힌 포트의 BullMQ 연결과
 * AppModule 이 전역으로 두는 모듈(Redis · Metrics)이다. BullMQ 가짜가 빠졌으면 예외를 던진다.
 */
export function externalFreeImports() {
  assertBullmqIsFake();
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
    BullModule.forRoot({ connection: CLOSED_ADDRESS }),
    RedisModule,
    MetricsModule,
  ];
}

/**
 * `SopToolExecutor` 가 주입받은 실행 층. private 필드라 대괄호로 읽는다. 필드 이름이 바뀌어도 타입 검사는 통과하고
 * 값이 undefined 가 되므로, 부르는 시험이 `IntegrationOps` 인스턴스인지 단언한다.
 */
export function integrationOpsOf(executor: SopToolExecutor): unknown {
  return executor['ops'];
}
