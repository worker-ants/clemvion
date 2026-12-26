import { DECORATORS } from '@nestjs/swagger';
import {
  buildSwaggerDocument,
  propertyOf,
  schemaOf,
} from '../../../shared/testing/swagger-probe';
import { WorkspacesService } from '../../workspaces/workspaces.service';
import { SopApprovalRequestController } from './sop-approval-request.controller';
import { SopApprovalRequestService } from './sop-approval-request.service';

/** 엔드포인트 설명의 길이. 근거: NERV `CLE-API-SWAGGER-TEXT`. 코드 포인트로 센다. */
describe('고객 요청 승인 엔드포인트의 설명', () => {
  it.each(['list', 'decide'] as const)(
    '%s 의 summary 는 10~20자, description 은 50~150자다',
    (name) => {
      const { summary, description } = Reflect.getMetadata(
        DECORATORS.API_OPERATION,
        SopApprovalRequestController.prototype[name],
      ) as { summary: string; description: string };
      expect([...summary].length).toBeGreaterThanOrEqual(10);
      expect([...summary].length).toBeLessThanOrEqual(20);
      expect([...description].length).toBeGreaterThanOrEqual(50);
      expect([...description].length).toBeLessThanOrEqual(150);
    },
  );
});

describe('고객 요청 승인의 스키마', () => {
  let doc: Awaited<ReturnType<typeof buildSwaggerDocument>>;
  beforeAll(async () => {
    doc = await buildSwaggerDocument({
      controllers: [SopApprovalRequestController],
      providers: [
        { provide: SopApprovalRequestService, useValue: {} },
        { provide: WorkspacesService, useValue: {} },
      ],
    });
  });

  it('라우트 둘이 문서에 실리고 결정은 200 으로 답한다', () => {
    const routes = Object.entries(doc.paths).flatMap(([path, methods]) =>
      Object.keys(methods).map((method) => `${method} ${path}`),
    );
    expect(routes.sort()).toEqual([
      'get /procedure-books/{id}/approval-requests',
      'post /procedure-books/{id}/approval-requests/{approvalRequestId}/decide',
    ]);
    const { responses } =
      doc.paths[
        '/procedure-books/{id}/approval-requests/{approvalRequestId}/decide'
      ].post!;
    expect(Object.keys(responses)).toContain('200');
    expect(Object.keys(responses)).not.toContain('201');
  });

  it('목록은 정렬과 검색 조건을 받지 않는다', () => {
    const { parameters } =
      doc.paths['/procedure-books/{id}/approval-requests'].get!;
    expect(
      parameters!.map((p) => ('name' in p ? p.name : '')).toSorted(),
    ).toEqual(['approvalRequestId', 'id', 'limit', 'page', 'status']);
  });

  it('항목의 모든 필드가 응답에 실리고 값이 없을 수 있는 필드는 nullable 이다', () => {
    const item = schemaOf(doc, 'SopApprovalRequestDto');
    const names = Object.keys(item.properties ?? {}).sort();
    expect(item.required?.toSorted()).toEqual(names);
    const nullable = names.filter(
      (name) =>
        (
          propertyOf(doc, 'SopApprovalRequestDto', name) as {
            nullable?: boolean;
          }
        ).nullable,
    );
    expect(nullable).toEqual([
      'appliedAt',
      'closeReason',
      'customerMessage',
      'decidedAt',
      'decidedBy',
      'memo',
      'result',
    ]);
  });

  it('결정의 메모와 고객 안내는 500자까지이고 생략할 수 있다', () => {
    const body = schemaOf(doc, 'DecideSopApprovalRequestDto');
    expect(body.required).toEqual(['decision']);
    for (const name of ['memo', 'customerMessage']) {
      expect(
        propertyOf(doc, 'DecideSopApprovalRequestDto', name),
      ).toMatchObject({ maxLength: 500 });
    }
  });
});
