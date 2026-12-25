import { DECORATORS } from '@nestjs/swagger';
import {
  buildSwaggerDocument,
  propertyOf,
  schemaOf,
} from '../../../shared/testing/swagger-probe';
import { SopScenarioRunService } from './sop-scenario-run.service';
import { SopScenariosController } from './sop-scenarios.controller';
import { SopScenariosService } from './sop-scenarios.service';

/** 엔드포인트 설명의 길이. 근거: NERV `CLE-API-SWAGGER-TEXT`. 코드 포인트로 센다. */
describe('시나리오 엔드포인트의 설명', () => {
  const operations = Object.getOwnPropertyNames(
    SopScenariosController.prototype,
  ).flatMap((name) => {
    const handler: unknown = Reflect.get(
      SopScenariosController.prototype,
      name,
    );
    const operation = Reflect.getMetadata(
      DECORATORS.API_OPERATION,
      handler as object,
    ) as { summary: string; description: string } | undefined;
    return operation === undefined ? [] : [{ name, ...operation }];
  });

  it('라우트 아홉 개를 모두 본다', () => {
    expect(operations.map(({ name }) => name)).toEqual([
      'list',
      'create',
      'get',
      'update',
      'remove',
      'startRun',
      'getRun',
      'cancelRun',
      'getResult',
    ]);
  });

  it.each(operations)(
    '$name 의 summary 는 10~20자, description 은 50~150자다',
    ({ summary, description }) => {
      expect([...summary].length).toBeGreaterThanOrEqual(10);
      expect([...summary].length).toBeLessThanOrEqual(20);
      expect([...description].length).toBeGreaterThanOrEqual(50);
      expect([...description].length).toBeLessThanOrEqual(150);
    },
  );
});

describe('시나리오 결과의 턴 스키마', () => {
  let doc: Awaited<ReturnType<typeof buildSwaggerDocument>>;
  beforeAll(async () => {
    doc = await buildSwaggerDocument({
      controllers: [SopScenariosController],
      providers: [
        { provide: SopScenariosService, useValue: {} },
        { provide: SopScenarioRunService, useValue: {} },
      ],
    });
  });

  it('턴의 형식이 문서에 실리고 크기 상한으로 빠질 수 있는 필드는 모두 null 이 될 수 있다', () => {
    expect(propertyOf(doc, 'SopScenarioResultDto', 'turns')).toMatchObject({
      type: 'array',
      items: { $ref: '#/components/schemas/SopScenarioTurnResultDto' },
    });
    const { required, properties } = schemaOf(doc, 'SopScenarioTurnResultDto');
    const nullable = Object.entries(properties ?? {})
      .filter(([, schema]) => 'nullable' in schema && schema.nullable)
      .map(([name]) => name);
    expect([...nullable, 'truncated']).toEqual(required);
    expect(required).toEqual([
      'input',
      'reply',
      'actual',
      'judged',
      'failures',
      'toolCalls',
      'usage',
      'stop',
      'truncated',
    ]);
    // 참조로만 쓰는 모양도 문서에 등록된다
    for (const name of [
      'SopScenarioMessageInputDto',
      'SopScenarioCardInputDto',
      'SopScenarioChoiceInputDto',
      'SopScenarioCollectedValueDto',
    ]) {
      expect(() => schemaOf(doc, name)).not.toThrow();
    }
  });

  it('턴에서 닿는 모든 필드에 설명이 있다', () => {
    const seen = new Set<string>();
    const missing: string[] = [];
    const visit = (name: string) => {
      if (seen.has(name)) return;
      seen.add(name);
      for (const [field, schema] of Object.entries(
        schemaOf(doc, name).properties ?? {},
      )) {
        if (!('description' in schema && schema.description)) {
          missing.push(`${name}.${field}`);
        }
        for (const [, ref] of JSON.stringify(schema).matchAll(
          /#\/components\/schemas\/(\w+)/g,
        )) {
          visit(ref);
        }
      }
    };
    visit('SopScenarioTurnResultDto');
    expect(missing).toEqual([]);
    // 훑기가 끝까지 내려갔는지 본다
    expect(seen.size).toBe(17);
  });
});
