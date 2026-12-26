import { DECORATORS } from '@nestjs/swagger';
import {
  buildSwaggerDocument,
  propertyOf,
  schemaOf,
} from '../../../shared/testing/swagger-probe';
import { SopAuthoringRunService } from './sop-authoring-run.service';
import { SopAuthoringController } from './sop-authoring.controller';

const HANDLERS = ['start', 'list', 'get', 'cancel'] as const;

/** 엔드포인트 설명의 길이. 근거: NERV `CLE-API-SWAGGER-TEXT`. 코드 포인트로 센다. */
describe('작성 실행 엔드포인트의 설명', () => {
  it.each(HANDLERS)(
    '%s 의 summary 는 10~20자, description 은 50~150자다',
    (name) => {
      const { summary, description } = Reflect.getMetadata(
        DECORATORS.API_OPERATION,
        SopAuthoringController.prototype[name],
      ) as { summary: string; description: string };
      expect([...summary].length).toBeGreaterThanOrEqual(10);
      expect([...summary].length).toBeLessThanOrEqual(20);
      expect([...description].length).toBeGreaterThanOrEqual(50);
      expect([...description].length).toBeLessThanOrEqual(150);
    },
  );
});

describe('작성 실행의 스키마', () => {
  let doc: Awaited<ReturnType<typeof buildSwaggerDocument>>;
  beforeAll(async () => {
    doc = await buildSwaggerDocument({
      controllers: [SopAuthoringController],
      providers: [{ provide: SopAuthoringRunService, useValue: {} }],
    });
  });

  it('라우트 넷이 모두 문서에 실린다', () => {
    const routes = Object.entries(doc.paths).flatMap(([path, methods]) =>
      Object.keys(methods).map((method) => `${method} ${path}`),
    );
    expect(routes.sort()).toEqual([
      'get /procedure-books/{id}/authoring-runs',
      'get /procedure-books/{id}/authoring-runs/{runId}',
      'post /procedure-books/{id}/authoring-runs',
      'post /procedure-books/{id}/authoring-runs/{runId}/cancel',
    ]);
  });

  it('모든 필드가 응답에 실리고 목록에는 제안이 없다', () => {
    const run = schemaOf(doc, 'SopAuthoringRunDto');
    expect(run.required?.toSorted()).toEqual(
      Object.keys(run.properties ?? {}).sort(),
    );
    expect(propertyOf(doc, 'SopAuthoringRunDto', 'proposal')).toMatchObject({
      nullable: true,
    });
    expect(
      Object.keys(schemaOf(doc, 'SopAuthoringRunSummaryDto').properties ?? {}),
    ).not.toContain('proposal');
  });
});
