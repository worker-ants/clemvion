/**
 * `ExecutionEngineModule` 배선 — AI 에이전트의 Cafe24 · MakeShop 도구 브리지.
 *
 * 실행 층(`IntegrationOps`)은 `NodeHandlerDependenciesProvider` 에 @Optional 로 주입된다. 모듈에서 등록이 빠지면
 * 부팅은 되고 브리지 도구만 경고와 함께 사라진다. 그래서 실제 모듈을 컴파일해 `HandlerDependencies` 에 실행 층과
 * 두 API 클라이언트가 들어가고, AI 에이전트의 provider 조립에 두 브리지가 들어가는지 본다.
 *
 * 외부 연결 없이 컴파일한다. DB 는 가짜 DataSource 로, BullMQ 큐는 연결하지 않는 가짜 클래스로 바꾼다.
 * 컴파일만 하고 `init()` 은 부르지 않아서 lifecycle 훅(워커 · 스케줄러)은 돌지 않는다.
 */

// 모듈 파일 사이의 순환 import 를 운영과 같은 순서로 풀려고 AppModule 파일을 먼저 불러온다.
// ExecutionEngineModule 파일을 먼저 부르면 ExecutionsModule 의 imports 에 undefined 가 들어간다.
import '../../app.module';
import { Global, Logger, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { getDataSourceToken } from '@nestjs/typeorm';
import { Test, type TestingModule } from '@nestjs/testing';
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
} from '../../common/config';
import { RedisModule } from '../../common/redis/redis.module';
import type { HandlerDependencies } from '../../nodes/core/node-component.interface';
import type { WorkflowExecutor } from '../../nodes/core/workflow-executor.interface';
import { buildAiAgentToolProviders } from '../../nodes/ai/ai-agent/ai-agent.component';
import { Cafe24McpToolProvider } from '../../nodes/ai/ai-agent/tool-providers/cafe24-mcp-tool-provider';
import { KbToolProvider } from '../../nodes/ai/ai-agent/tool-providers/kb-tool-provider';
import { MakeshopMcpToolProvider } from '../../nodes/ai/ai-agent/tool-providers/makeshop-mcp-tool-provider';
import { McpToolProvider } from '../../nodes/ai/ai-agent/tool-providers/mcp-tool-provider';
import { RenderToolProvider } from '../../nodes/ai/ai-agent/tool-providers/render-tool-provider';
import { Cafe24ApiClient } from '../../nodes/integration/cafe24/cafe24-api.client';
import { MakeshopApiClient } from '../../nodes/integration/makeshop/makeshop-api.client';
import { IntegrationOps } from '../../nodes/integration/_ops/integration-ops';
import { MetricsModule } from '../metrics/metrics.module';
import { SopToolExecutor } from '../sop/tool/sop-tool-executor';
import { ExecutionEngineModule } from './execution-engine.module';
import { NodeHandlerDependenciesProvider } from './handlers/node-handler-dependencies.provider';

// BullMQ 의 Queue · QueueEvents · Worker 는 만들 때 Redis 에 연결한다. 연결하지 않는 가짜로 바꾼다.
jest.mock('bullmq', () => {
  const actual = jest.requireActual<Record<string, unknown>>('bullmq');
  class MockQueueBase {
    constructor(readonly name: string) {}
    on(): this {
      return this;
    }
    once(): this {
      return this;
    }
    async close(): Promise<void> {}
    async disconnect(): Promise<void> {}
    async waitUntilReady(): Promise<void> {}
  }
  return {
    ...actual,
    Queue: MockQueueBase,
    QueueEvents: MockQueueBase,
    Worker: MockQueueBase,
  };
});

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

describe('ExecutionEngineModule 배선 — AI 에이전트 통합 도구 브리지', () => {
  let moduleRef: TestingModule;
  let deps: HandlerDependencies;

  // 이 beforeAll 이 실패하면 배선보다 먼저 AppModule import 그래프나 config 로더 · 가짜 DataSource 가 TypeORM 내부 호출과
  // 어긋났는지 의심한다. 모듈 컴파일이 오래 걸릴 수 있어 타임아웃을 명시한다.
  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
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
        // AppModule 이 전역으로 두는 모듈. ExecutionEngineModule 의 provider 가 주입받는다.
        RedisModule,
        MetricsModule,
        ExecutionEngineModule,
      ],
    }).compile();
    deps = moduleRef
      .get(NodeHandlerDependenciesProvider)
      .build({} as WorkflowExecutor);
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('HandlerDependencies 에 실행 층과 Cafe24 · MakeShop API 클라이언트가 들어간다', () => {
    expect(deps.integrationOps).toBeInstanceOf(IntegrationOps);
    expect(deps.cafe24ApiClient).toBeInstanceOf(Cafe24ApiClient);
    expect(deps.makeshopApiClient).toBeInstanceOf(MakeshopApiClient);
  });

  it('SOP 도구 실행기와 AI 에이전트 브리지가 같은 실행 층을 쓴다', () => {
    const executor = moduleRef.get(SopToolExecutor, { strict: false });
    // `ops` 는 private 이다. 모듈마다 실행 층을 따로 만들면 값은 같은 모양이라 여기서만 드러난다.
    expect((executor as unknown as { ops: unknown }).ops).toBe(
      deps.integrationOps,
    );
  });

  it('AI 에이전트 provider 조립에 두 브리지가 들어가고 조립 중 경고가 없다', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    try {
      expect(buildAiAgentToolProviders(deps).map((p) => p.constructor)).toEqual(
        [
          KbToolProvider,
          Cafe24McpToolProvider,
          MakeshopMcpToolProvider,
          McpToolProvider,
          RenderToolProvider,
        ],
      );
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
