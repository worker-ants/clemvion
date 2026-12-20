import { BullModule, WorkerHost } from '@nestjs/bullmq';
import { ModulesContainer } from '@nestjs/core';
import { Test, type TestingModule } from '@nestjs/testing';
import { Queue, Worker } from 'bullmq';
import { DataSource } from 'typeorm';
import { AuditLogsModule } from '../../audit-logs/audit-logs.module';
import { LlmModule } from '../../llm/llm.module';
import { LlmService } from '../../llm/llm.service';
import { RerankClientFactory } from '../../llm/rerank/rerank-client.factory';
import { ModelConfigModule } from '../../model-config/model-config.module';
import { RagSearchService } from '../search/rag-search.service';
import { RerankService } from '../search/rerank.service';
import { EvalCliModule } from './eval-cli.module';

/**
 * DB 에 붙지 않고 저장소 주입까지만 채우는 `DataSource` 대역. 부팅만 확인하므로 검색 SQL 은 여기서 돌지 않는다.
 * 부팅 중(`onModuleInit` 등)에 DB 를 읽는 서비스가 생기면 이 대역을 넓혀야 한다.
 */
const fakeDataSource = {
  options: { type: 'postgres' },
  entityMetadatas: [],
  manager: {},
  isInitialized: false,
  getRepository: () => ({}),
};

describe('EvalCliModule', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [EvalCliModule] })
      .overrideProvider(DataSource)
      .useValue(fakeDataSource)
      .compile();
    // 두 명령이 쓰는 `createApplicationContext` 처럼 `onModuleInit` 까지 돌린다.
    await moduleRef.init();
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  // `eval:retrieval` 은 RagSearchService 를, `eval:golden:generate` 는 LlmService 를 꺼내고 둘 다 DataSource 를 쓴다.
  it('AppModule 없이 부팅해 두 명령이 쓰는 서비스를 꺼낼 수 있다', () => {
    expect(moduleRef.get(RagSearchService, { strict: false })).toBeInstanceOf(
      RagSearchService,
    );
    expect(moduleRef.get(LlmService, { strict: false })).toBeInstanceOf(
      LlmService,
    );
    expect(moduleRef.get(DataSource, { strict: false })).toBe(fakeDataSource);
  });

  it('검색이 쓰는 리랭크 서비스도 제품 클래스로 등록돼 있다', () => {
    expect(moduleRef.get(RerankService, { strict: false })).toBeInstanceOf(
      RerankService,
    );
    expect(
      moduleRef.get(RerankClientFactory, { strict: false }),
    ).toBeInstanceOf(RerankClientFactory);
  });

  it('큐 · 워커를 등록하는 모듈을 불러오지 않는다', () => {
    const modules = [...moduleRef.get(ModulesContainer).values()];
    const types = modules.map((module) => module.metatype);

    expect(types).toContain(EvalCliModule);
    // 이름 접두사가 아니라 클래스 참조로 본다. 이 모듈들이 다시 들어오면 큐와 워커가 함께 등록된다.
    for (const forbidden of [
      BullModule,
      AuditLogsModule,
      LlmModule,
      ModelConfigModule,
    ]) {
      expect(types).not.toContain(forbidden);
    }
  });

  it('그래프에 bullmq Queue · Worker 인스턴스가 없다', () => {
    const instances = [...moduleRef.get(ModulesContainer).values()].flatMap(
      (module) =>
        [...module.providers.values()].map((wrapper) => wrapper.instance),
    );

    expect(instances.length).toBeGreaterThan(0);
    expect(
      instances.filter(
        (instance) =>
          instance instanceof Queue ||
          instance instanceof Worker ||
          instance instanceof WorkerHost,
      ),
    ).toEqual([]);
  });
});
