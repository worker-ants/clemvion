/**
 * 작성 어시스턴트 모듈의 배선. 제안을 만드는 동안 연동을 부를 수 있는 객체가 주입되지 않는지 본다.
 * 근거: NERV `CLE-SOP-AUTHOR` 「모델과 사용량」.
 *
 * 외부 연결 없이 컴파일만 하고 `init()` 은 부르지 않는다. 준비물은 `execution-engine/__test-utils__/module-wiring` 이다.
 */
// 모듈 파일 사이의 순환 import 를 운영과 같은 순서로 풀려고 AppModule 파일을 먼저 불러온다.
import '../../../app.module';
import type { Type } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test, type TestingModule } from '@nestjs/testing';
import { IntegrationOps } from '../../../nodes/integration/_ops/integration-ops';
import { LlmService } from '../../llm/llm.service';
import { RagSearchService } from '../../knowledge-base/search/rag-search.service';
import { externalFreeImports } from '../../execution-engine/__test-utils__/module-wiring';
import { SopGuideSearch } from '../tool/sop-guide-search';
import { SopKnowledgeSearch } from '../tool/sop-knowledge-search';
import { SopToolExecutor } from '../tool/sop-tool-executor';
import { SopToolModule } from '../tool/sop-tool.module';
import { SopAuthoringRunExecutor } from './sop-authoring-run.executor';
import { SopAuthoringRunProcessor } from './sop-authoring-run.processor';
import { SopAuthoringRunService } from './sop-authoring-run.service';
import { SopAuthoringController } from './sop-authoring.controller';
import { SopAuthoringModule } from './sop-authoring.module';

jest.mock('bullmq', () =>
  jest
    .requireActual<
      typeof import('../../execution-engine/__test-utils__/bullmq-without-connections')
    >('../../execution-engine/__test-utils__/bullmq-without-connections')
    .bullmqWithoutConnections(),
);

/** 객체의 필드를 따라가 닿는 클래스 이름 */
function reachable(root: object): Set<string> {
  const seen = new Set<object>([root]);
  const names = new Set<string>();
  for (const value of seen) {
    names.add(value.constructor?.name ?? '');
    for (const key of Reflect.ownKeys(value)) {
      const next = Object.getOwnPropertyDescriptor(value, key)
        ?.value as unknown;
      if (typeof next === 'object' && next !== null) seen.add(next);
    }
  }
  return names;
}

describe('SopAuthoringModule 배선', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [...externalFreeImports(), SopAuthoringModule],
    }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('컨트롤러와 큐 워커가 만들어진다', () => {
    expect(moduleRef.get(SopAuthoringController)).toBeDefined();
    expect(moduleRef.get(SopAuthoringRunProcessor)).toBeDefined();
  });

  it('도구 실행기 모듈을 import 하지 않는다', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      SopAuthoringModule,
    ) as unknown[];
    expect(imports).not.toContain(SopToolModule);
  });

  it('실행기는 모델까지만 닿고 요청을 받는 서비스는 모델에도 닿지 않는다', () => {
    const outside = [
      SopToolExecutor,
      IntegrationOps,
      SopGuideSearch,
      SopKnowledgeSearch,
      RagSearchService,
      LlmService,
    ].map(({ name }) => name);
    const reached = (entry: Type) => {
      const names = reachable(moduleRef.get<object>(entry));
      expect(names).toContain('SopAuthoringSourceStore');
      return outside.filter((name) => names.has(name));
    };
    expect(reached(SopAuthoringRunExecutor)).toEqual(['LlmService']);
    expect(reached(SopAuthoringRunService)).toEqual([]);
  });
});
