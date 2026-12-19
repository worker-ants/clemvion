import { ModulesContainer } from '@nestjs/core';
import { Test, type TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { LlmService } from '../../llm/llm.service';
import { SopEvalCliModule } from './sop-eval-cli.module';

/** DB 에 붙지 않고 저장소 주입까지만 채우는 `DataSource` 대역 */
const fakeDataSource = {
  options: { type: 'postgres' },
  entityMetadatas: [],
  manager: {},
  isInitialized: false,
  getRepository: () => ({}),
};

describe('SopEvalCliModule', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [SopEvalCliModule] })
      .overrideProvider(DataSource)
      .useValue(fakeDataSource)
      .compile();
    // `eval:sop` 이 쓰는 `createApplicationContext` 처럼 `onModuleInit` 까지 돌린다.
    await moduleRef.init();
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('AppModule 없이 부팅해 LlmService 를 꺼낼 수 있다', () => {
    expect(moduleRef.get(LlmService, { strict: false })).toBeInstanceOf(
      LlmService,
    );
  });

  it('BullMQ 큐 · 워커를 등록하는 모듈을 불러오지 않는다', () => {
    const names = [...moduleRef.get(ModulesContainer).values()].map(
      (module) => module.metatype.name,
    );

    expect(names).toContain('SopEvalCliModule');
    expect(names.filter((name) => name.startsWith('Bull'))).toEqual([]);
  });
});
