import { BullModule, WorkerHost } from '@nestjs/bullmq';
import type { Type } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { Test, type TestingModule } from '@nestjs/testing';
import { Queue, Worker } from 'bullmq';
import { DataSource } from 'typeorm';
import { AuditLogsModule } from '../../../audit-logs/audit-logs.module';
import { ModelConfigModule } from '../../../model-config/model-config.module';
import { LlmModule } from '../../llm.module';

/** 평가 명령의 경량 모듈 spec 둘이 함께 쓰는 부팅 · 검사 헬퍼(NERV Task `CLE-T-66JD1A`). */

/**
 * DB 에 붙지 않고 저장소 주입까지만 채우는 `DataSource` 대역. 부팅만 확인하므로 SQL 은 여기서 돌지 않는다.
 * 부팅 중(`onModuleInit` 등)에 DB 를 읽는 서비스가 생기면 이 대역을 넓혀야 한다.
 */
export const fakeDataSource = {
  options: { type: 'postgres' },
  entityMetadatas: [],
  manager: {},
  isInitialized: false,
  getRepository: () => ({}),
};

/** 큐와 워커를 등록하는 모듈. 경량 모듈의 그래프에 다시 들어오면 큐와 워커가 함께 등록된다. */
const QUEUE_MODULES = [
  BullModule,
  AuditLogsModule,
  LlmModule,
  ModelConfigModule,
];

/** `module` 을 {@link fakeDataSource} 로 부팅한다. 명령이 쓰는 `createApplicationContext` 처럼 `onModuleInit` 까지 돌린다. */
export async function bootEvalCliModule(
  module: Type<unknown>,
): Promise<TestingModule> {
  const moduleRef = await Test.createTestingModule({ imports: [module] })
    .overrideProvider(DataSource)
    .useValue(fakeDataSource)
    .compile();
  return moduleRef.init();
}

/** `moduleRef` 의 그래프에 `module` 이 있고 {@link QUEUE_MODULES} 는 없는지 단언한다. */
export function expectNoQueueModules(
  moduleRef: TestingModule,
  module: Type<unknown>,
): void {
  const types = [...moduleRef.get(ModulesContainer).values()].map(
    (loaded) => loaded.metatype,
  );

  expect(types).toContain(module);
  // 이름 접두사가 아니라 클래스 참조로 본다.
  for (const forbidden of QUEUE_MODULES) {
    expect(types).not.toContain(forbidden);
  }
}

/** `moduleRef` 의 그래프에 bullmq `Queue` · `Worker` 와 `WorkerHost` 인스턴스가 없는지 단언한다. */
export function expectNoQueueInstances(moduleRef: TestingModule): void {
  const instances = [...moduleRef.get(ModulesContainer).values()].flatMap(
    (loaded) =>
      [...loaded.providers.values()].map((wrapper) => wrapper.instance),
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
}
