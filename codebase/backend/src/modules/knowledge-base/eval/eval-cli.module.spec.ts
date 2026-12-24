import type { TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import {
  bootEvalCliModule,
  expectNoQueueInstances,
  expectNoQueueModules,
  fakeDataSource,
} from '../../llm/eval/__test-utils__/eval-cli-module';
import { LlmService } from '../../llm/llm.service';
import { RerankClientFactory } from '../../llm/rerank/rerank-client.factory';
import { RagSearchService } from '../search/rag-search.service';
import { RerankService } from '../search/rerank.service';
import { EvalCliModule } from './eval-cli.module';

describe('EvalCliModule', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await bootEvalCliModule(EvalCliModule);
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
    expectNoQueueModules(moduleRef, EvalCliModule);
  });

  it('그래프에 bullmq Queue · Worker 인스턴스가 없다', () => {
    expectNoQueueInstances(moduleRef);
  });
});
