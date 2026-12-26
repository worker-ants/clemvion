import { DECORATORS } from '@nestjs/swagger';
import {
  buildSwaggerDocument,
  propertyOf,
  schemaOf,
} from '../../../shared/testing/swagger-probe';
import { WorkspacesService } from '../../workspaces/workspaces.service';
import { ProcedureBookApprovalService } from './procedure-book-approval.service';
import { ProcedureBookPublishService } from './procedure-book-publish.service';
import { ProcedureBookVersionsService } from './procedure-book-versions.service';
import { ProcedureBooksController } from './procedure-books.controller';
import { ProcedureBooksService } from './procedure-books.service';

/** 게시 라우트 둘의 문서. 길이 근거: NERV `CLE-API-SWAGGER-TEXT`. 코드 포인트로 센다. */
describe('게시 엔드포인트의 문서', () => {
  it.each(['findPublishReviewItems', 'publish'] as const)(
    '%s 의 summary 는 10~20자, description 은 50~150자다',
    (name) => {
      const { summary, description } = Reflect.getMetadata(
        DECORATORS.API_OPERATION,
        ProcedureBooksController.prototype[name],
      ) as { summary: string; description: string };
      expect([...summary].length).toBeGreaterThanOrEqual(10);
      expect([...summary].length).toBeLessThanOrEqual(20);
      expect([...description].length).toBeGreaterThanOrEqual(50);
      expect([...description].length).toBeLessThanOrEqual(150);
    },
  );

  describe('스키마', () => {
    let doc: Awaited<ReturnType<typeof buildSwaggerDocument>>;
    beforeAll(async () => {
      doc = await buildSwaggerDocument({
        controllers: [ProcedureBooksController],
        providers: [
          ProcedureBooksService,
          ProcedureBookVersionsService,
          ProcedureBookApprovalService,
          ProcedureBookPublishService,
          WorkspacesService,
        ].map((provide) => ({ provide, useValue: {} })),
      });
    });

    it('게시는 201 과 200 을 모두 적는다', () => {
      const { responses } = doc.paths['/procedure-books/{id}/publish'].post!;
      expect(Object.keys(responses).filter((status) => status < '300')).toEqual(
        ['200', '201'],
      );
    });

    it('게시 요청은 설명과 공유 대상만 생략할 수 있고 처음 게시는 expectedPublishVersion 이 null 이다', () => {
      const body = schemaOf(doc, 'PublishProcedureBookDto');
      expect(body.required?.toSorted()).toEqual([
        'approvedVersion',
        'expectedPublishVersion',
        'name',
        'reviewed',
      ]);
      expect(Object.keys(body.properties ?? {})).toEqual(
        expect.arrayContaining(['addWorkspaceIds', 'removeWorkspaceIds']),
      );
      expect(
        propertyOf(doc, 'PublishProcedureBookDto', 'expectedPublishVersion'),
      ).toMatchObject({ type: 'integer', nullable: true });
    });

    it('절차집의 sharedTemplate 은 늘 실리고 nullable 이다', () => {
      for (const dto of ['ProcedureBookSummaryDto', 'ProcedureBookDetailDto']) {
        expect(schemaOf(doc, dto).required).toContain('sharedTemplate');
        expect(propertyOf(doc, dto, 'sharedTemplate')).toMatchObject({
          nullable: true,
        });
      }
    });
  });
});
