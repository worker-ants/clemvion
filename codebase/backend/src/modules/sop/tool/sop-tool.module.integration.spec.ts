/**
 * `SopToolModule` 단독 배선.
 *
 * 실행 엔진 없이 이 모듈만 컴파일해도 `SopToolExecutor` 가 풀리고 `IntegrationOpsModule` 의 실행 층이 주입되는지 본다.
 * 모듈 import 가 빠지면 Nest 가 컴파일할 때 의존성을 풀지 못해 실패한다.
 * 외부 연결 없이 컴파일하고 `init()` 은 부르지 않는다.
 */

// 모듈 파일 사이의 순환 import 를 운영과 같은 순서로 풀려고 AppModule 파일을 먼저 불러온다.
import '../../../app.module';
import { Test, type TestingModule } from '@nestjs/testing';
import { IntegrationOps } from '../../../nodes/integration/_ops/integration-ops';
import { externalFreeImports } from '../../execution-engine/__test-utils__/module-wiring';
import { SopToolModule } from './sop-tool.module';
import { SopToolExecutor } from './sop-tool-executor';

jest.mock('bullmq', () =>
  jest
    .requireActual<
      typeof import('../../execution-engine/__test-utils__/bullmq-without-connections')
    >('../../execution-engine/__test-utils__/bullmq-without-connections')
    .bullmqWithoutConnections(),
);

describe('SopToolModule 배선', () => {
  let moduleRef: TestingModule;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [...externalFreeImports(), SopToolModule],
    }).compile();
  }, 60_000);

  afterAll(async () => {
    await moduleRef?.close();
  });

  it('SopToolExecutor 가 풀리고 IntegrationOpsModule 의 실행 층을 받는다', () => {
    const executor = moduleRef.get(SopToolExecutor);
    expect(executor).toBeInstanceOf(SopToolExecutor);
    const ops = moduleRef.get(IntegrationOps, { strict: false });
    expect(ops).toBeInstanceOf(IntegrationOps);
    // `ops` 는 private 필드다. 이름이 바뀌어 undefined 가 되면 인스턴스 단언이 실패한다.
    const executorOps = (executor as unknown as { ops: unknown }).ops;
    expect(executorOps).toBeInstanceOf(IntegrationOps);
    expect(executorOps).toBe(ops);
  });
});
