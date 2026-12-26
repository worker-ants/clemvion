/**
 * 시나리오 모듈의 배선. 실제 연동을 부를 수 있는 객체가 시나리오에 주입되지 않는지 본다.
 * 근거: NERV `CLE-SOP-SCENARIO` REQ-SOPSCENARIO-004.
 *
 * 외부 연결 없이 컴파일만 하고 `init()` 은 부르지 않는다. 준비물은 `execution-engine/__test-utils__/module-wiring` 이다.
 */
// 모듈 파일 사이의 순환 import 를 운영과 같은 순서로 풀려고 AppModule 파일을 먼저 불러온다.
import '../../../app.module';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test, type TestingModule } from '@nestjs/testing';
import { IntegrationOps } from '../../../nodes/integration/_ops/integration-ops';
import { RagSearchService } from '../../knowledge-base/search/rag-search.service';
import { externalFreeImports } from '../../execution-engine/__test-utils__/module-wiring';
import { SopGuideSearch } from '../tool/sop-guide-search';
import { SopKnowledgeSearch } from '../tool/sop-knowledge-search';
import { SopToolExecutor } from '../tool/sop-tool-executor';
import { SopToolModule } from '../tool/sop-tool.module';
import { SopScenarioRunExecutor } from './sop-scenario-run.executor';
import { SopScenarioRunProcessor } from './sop-scenario-run.processor';
import { SopScenarioRunService } from './sop-scenario-run.service';
import { SopScenariosController } from './sop-scenarios.controller';
import { SopScenariosModule } from './sop-scenarios.module';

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

describe('SopScenariosModule 배선', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [...externalFreeImports(), SopScenariosModule],
    }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('컨트롤러와 큐 워커가 만들어진다', () => {
    expect(moduleRef.get(SopScenariosController)).toBeDefined();
    expect(moduleRef.get(SopScenarioRunProcessor)).toBeDefined();
  });

  it('도구 실행기 모듈을 import 하지 않는다', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      SopScenariosModule,
    ) as unknown[];
    expect(imports).not.toContain(SopToolModule);
  });

  it.each([SopScenarioRunExecutor, SopScenarioRunService])(
    '$name 에서 도구 실행기 · 통합 실행 층 · 안내 문서 검색 · 지식 저장소 검색에 닿지 않는다',
    (entry) => {
      const names = reachable(moduleRef.get<object>(entry));
      // 모델 호출까지는 따라간다.
      expect(names).toContain('SopScenarioTargets');
      expect(names).toContain('LlmService');
      const forbidden = [
        SopToolExecutor,
        IntegrationOps,
        SopGuideSearch,
        SopKnowledgeSearch,
        RagSearchService,
      ];
      expect(forbidden.filter(({ name }) => names.has(name))).toEqual([]);
    },
  );
});
