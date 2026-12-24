import type { TestingModule } from '@nestjs/testing';
import {
  bootEvalCliModule,
  expectNoQueueInstances,
  expectNoQueueModules,
} from '../../llm/eval/__test-utils__/eval-cli-module';
import { LlmService } from '../../llm/llm.service';
import { SopEvalCliModule } from './sop-eval-cli.module';

describe('SopEvalCliModule', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await bootEvalCliModule(SopEvalCliModule);
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('AppModule 없이 부팅해 LlmService 를 꺼낼 수 있다', () => {
    expect(moduleRef.get(LlmService, { strict: false })).toBeInstanceOf(
      LlmService,
    );
  });

  it('큐 · 워커를 등록하는 모듈을 불러오지 않는다', () => {
    expectNoQueueModules(moduleRef, SopEvalCliModule);
  });

  it('그래프에 bullmq Queue · Worker 인스턴스가 없다', () => {
    expectNoQueueInstances(moduleRef);
  });
});
