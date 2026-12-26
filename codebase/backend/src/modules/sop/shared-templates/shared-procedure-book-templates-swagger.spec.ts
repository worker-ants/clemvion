import { DECORATORS } from '@nestjs/swagger';
import {
  buildSwaggerDocument,
  propertyOf,
  schemaOf,
} from '../../../shared/testing/swagger-probe';
import { WorkspacesService } from '../../workspaces/workspaces.service';
import { SharedProcedureBookTemplatesController } from './shared-procedure-book-templates.controller';
import { SharedProcedureBookTemplatesService } from './shared-procedure-book-templates.service';

/** 엔드포인트 설명의 길이. 근거: NERV `CLE-API-SWAGGER-TEXT`. 코드 포인트로 센다. */
describe('공유 템플릿 엔드포인트의 설명', () => {
  it.each([
    'findAll',
    'findOne',
    'changeTargets',
    'withdraw',
    'leave',
  ] as const)('%s 의 summary 는 10~20자, description 은 50~150자다', (name) => {
    const { summary, description } = Reflect.getMetadata(
      DECORATORS.API_OPERATION,
      SharedProcedureBookTemplatesController.prototype[name],
    ) as { summary: string; description: string };
    expect([...summary].length).toBeGreaterThanOrEqual(10);
    expect([...summary].length).toBeLessThanOrEqual(20);
    expect([...description].length).toBeGreaterThanOrEqual(50);
    expect([...description].length).toBeLessThanOrEqual(150);
  });
});

describe('공유 템플릿의 스키마', () => {
  let doc: Awaited<ReturnType<typeof buildSwaggerDocument>>;
  beforeAll(async () => {
    doc = await buildSwaggerDocument({
      controllers: [SharedProcedureBookTemplatesController],
      providers: [
        { provide: SharedProcedureBookTemplatesService, useValue: {} },
        { provide: WorkspacesService, useValue: {} },
      ],
    });
  });

  it('라우트 다섯이 문서에 실리고 끊기는 200, 거두기는 204 로 답한다', () => {
    const routes = Object.entries(doc.paths).flatMap(([path, methods]) =>
      Object.keys(methods).map((method) => `${method} ${path}`),
    );
    const base = '/shared-procedure-book-templates';
    expect(routes.sort()).toEqual([
      `delete ${base}/{templateId}`,
      `get ${base}`,
      `get ${base}/{templateId}`,
      `patch ${base}/{templateId}`,
      `post ${base}/{templateId}/leave`,
    ]);
    const statuses = (operation?: { responses: object }): string[] =>
      Object.keys(operation!.responses).filter((status) => status < '300');
    expect(statuses(doc.paths[`${base}/{templateId}/leave`].post)).toEqual([
      '200',
    ]);
    expect(statuses(doc.paths[`${base}/{templateId}`].delete)).toEqual(['204']);
  });

  it.each([
    [
      'SharedProcedureBookTemplateDto',
      ['description', 'procedureBookId', 'shareCount'],
    ],
    [
      'SharedProcedureBookTemplateDetailDto',
      ['description', 'procedureBookId', 'shareCount'],
    ],
    ['SharedProcedureBookTemplateShareDto', ['workspaceName']],
  ])(
    '%s 의 필드는 늘 실리고 값이 없을 수 있는 필드만 nullable 이다',
    (dto, nullable) => {
      const schema = schemaOf(doc, dto);
      const names = Object.keys(schema.properties ?? {}).sort();
      expect(schema.required?.toSorted()).toEqual(names);
      expect(
        names.filter(
          (name) =>
            (propertyOf(doc, dto, name) as { nullable?: boolean }).nullable,
        ),
      ).toEqual(nullable);
      expect(names).not.toContain('definition');
    },
  );
});
