import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiProduces,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser, WorkspaceId } from '../../../common/decorators';
import { Roles } from '../../../common/guards/roles.guard';
import {
  ApiCreatedWrappedResponse,
  ApiOkPaginatedResponse,
  ApiOkWrappedResponse,
  FORBIDDEN_NOT_A_MEMBER,
  forbiddenForRole,
} from '../../../common/swagger';
import { MAX_DEFINITION_ERRORS } from '../book/procedure-book-error-limits';
import { SharedProcedureBookTemplateDetailDto } from '../shared-templates/dto/responses/shared-procedure-book-template-response.dto';
import { SHARED_TEMPLATE_TARGET_LIMIT } from '../shared-templates/shared-procedure-book-template-limits';
import { ApproveProcedureBookDto } from './dto/approve-procedure-book.dto';
import { CheckProcedureBookDto } from './dto/check-procedure-book.dto';
import { CreateProcedureBookDto } from './dto/create-procedure-book.dto';
import { ExportProcedureBookQueryDto } from './dto/export-procedure-book-query.dto';
import { ImportProcedureBookDto } from './dto/import-procedure-book.dto';
import { ListProcedureBookVersionsQueryDto } from './dto/list-procedure-book-versions-query.dto';
import { ListProcedureBooksQueryDto } from './dto/list-procedure-books-query.dto';
import { PublishProcedureBookDto } from './dto/publish-procedure-book.dto';
import { ProcedureBookPublishReviewDto } from './dto/responses/procedure-book-publish-review.dto';
import {
  ProcedureBookCheckResultDto,
  ProcedureBookDetailDto,
  ProcedureBookSaveResultDto,
  ProcedureBookSummaryDto,
} from './dto/responses/procedure-book-response.dto';
import { ProcedureBookUsageListDto } from './dto/responses/procedure-book-usage.dto';
import {
  ProcedureBookVersionDetailDto,
  ProcedureBookVersionSummaryDto,
} from './dto/responses/procedure-book-version-response.dto';
import { RestoreProcedureBookVersionDto } from './dto/restore-procedure-book-version.dto';
import { UpdateProcedureBookDto } from './dto/update-procedure-book.dto';
import { ProcedureBookApprovalService } from './procedure-book-approval.service';
import {
  PROCEDURE_BOOK_IMPORT_MAX_FILES,
  PROCEDURE_BOOK_IMPORT_MAX_WAITING,
  PROCEDURE_BOOK_IMPORT_TIME_LIMIT_MS,
} from './procedure-book-import-limits';
import { ProcedureBookPublishService } from './procedure-book-publish.service';
import { ProcedureBookVersionsService } from './procedure-book-versions.service';
import {
  ParseProcedureBookVersionPipe,
  parseProcedureBookExportTarget,
  type ProcedureBookExportTarget,
} from './procedure-book-version-param';
import { ProcedureBooksService } from './procedure-books.service';

const UNAUTHORIZED = '인증 실패 또는 토큰 만료';
const NOT_FOUND =
  '절차집이 없음(RESOURCE_NOT_FOUND). 다른 워크스페이스의 절차집도 404 다';
const VERSION_NOT_FOUND =
  '절차집이나 그 번호의 승인 버전이 없음(RESOURCE_NOT_FOUND). 다른 워크스페이스의 절차집도 404 다';
const PAYLOAD_TOO_LARGE = '본문이 1MB 를 넘음(PAYLOAD_TOO_LARGE)';
const IMPORT_TIMEOUT = `YAML 처리가 ${PROCEDURE_BOOK_IMPORT_TIME_LIMIT_MS / 1_000}초를 넘어 멈춤(PROCEDURE_BOOK_IMPORT_TIMEOUT). 아무것도 저장하지 않는다`;
const IMPORT_QUEUE_FULL = `기다리는 가져오기가 ${PROCEDURE_BOOK_IMPORT_MAX_WAITING}건이라 받지 않음(SERVICE_UNAVAILABLE). 같은 요청을 다시 보낼 수 있다`;
const TOO_MANY_FILES = `files 가 ${PROCEDURE_BOOK_IMPORT_MAX_FILES}개를 넘음`;
const DEFINITION_ERROR_LIMITS =
  `앞에서부터 최대 ${MAX_DEFINITION_ERRORS}건이고 크기가 크면 더 적게 싣는다. 긴 경로는 잘라서 pathTruncated 를 함께 싣는다. ` +
  'details.totalErrors 에 찾은 수, details.totalErrorsExact 에 그 수가 정확한지';
const REVISION_CONFLICT =
  '다른 요청이 먼저 초안을 바꿈(PROCEDURE_BOOK_REVISION_CONFLICT, details.currentRevision)';
const SOURCE_NOT_APPROVED =
  '승인 버전이 없는 절차집(PROCEDURE_BOOK_SHARED_TEMPLATE_SOURCE_NOT_APPROVED)';
const VERSION_PARAM = {
  name: 'version',
  description: '승인 버전 번호(1 이상의 정수)',
  schema: { type: 'integer' as const, minimum: 1 },
};

// 근거: NERV `CLE-SOP-BOOK` 「저장 구조」 · 「초안」 · 「승인」 · 「되돌리기」 · 「삭제」 · 「자원과 권한」
// (REQ-SOPBOOK-002 · 003 · 013 · 014 · 026 · 035 · 037 · 047 ~ 049), `CLE-SOP-BOOK-UI` 「API」 · 「에러」,
// `CLE-SOP-BOOK-SCHEMA` 「가져오기와 내보내기」, `CLE-SOP-TEMPLATE` 「권한」 · 「API」(REQ-SOPTEMPLATE-001 ~ 010).
/**
 * 절차집 저장 API.
 *
 * 읽기(목록 · 상세 · 버전 · 내보내기 · 사용처)는 워크스페이스 멤버 전체, 쓰기는 Editor 이상이다. 공유 템플릿으로 게시하기와
 * 게시할 내용 확인은 Admin 이상이다.
 * 만들기 · 초안 저장 · 가져오기 · 검증의 본문 한도 1MB 는 `main.ts` 의 절차집 본문 파서가 건다.
 */
@ApiTags('Procedure Books')
@ApiBearerAuth('access-token')
@Controller('procedure-books')
export class ProcedureBooksController {
  constructor(
    private readonly service: ProcedureBooksService,
    private readonly versionsService: ProcedureBookVersionsService,
    private readonly approvalService: ProcedureBookApprovalService,
    private readonly publishService: ProcedureBookPublishService,
  ) {}

  @Get()
  @ApiOperation({
    summary: '절차집 목록',
    description:
      '워크스페이스의 절차집 목록이다. 초안 정의는 싣지 않는다. 기본 정렬은 updated_at 내림차순이다.',
  })
  @ApiOkPaginatedResponse(ProcedureBookSummaryDto, {
    description: '절차집 목록과 페이지네이션 메타',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  async findAll(
    @WorkspaceId() workspaceId: string,
    @Query() query: ListProcedureBooksQueryDto,
  ) {
    return this.service.findAll(workspaceId, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles('editor')
  @ApiOperation({
    summary: '절차집 만들기',
    description:
      '초안(revision 1)으로 만든다. 승인 버전은 만들지 않는다. files 를 주면 가져오기와 같은 규칙으로 읽어 초안을 채우고, ' +
      '없으면 빈 정의다. templateKey 를 주면 그 템플릿 정의를 초안으로 복사하고 templateKey 를 남긴다. ' +
      'sharedTemplateId 를 주면 공유 템플릿의 지금 게시 버전을 복사한다. 셋은 함께 줄 수 없다.',
  })
  @ApiCreatedWrappedResponse(ProcedureBookDetailDto, {
    description: '만든 절차집',
  })
  @ApiBadRequestResponse({
    description:
      `입력값 검증 실패(VALIDATION_ERROR. templateKey · files · sharedTemplateId 가운데 둘 이상을 함께 줌, ${TOO_MANY_FILES} 포함) 또는 YAML 을 읽지 못하거나 구조가 틀림` +
      `(PROCEDURE_BOOK_DEFINITION_INVALID, details.errors 에 파일 · 줄 · 열 · 경로와 code · message · params, ${DEFINITION_ERROR_LIMITS})`,
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({
    description:
      '템플릿이 없음(RESOURCE_NOT_FOUND). 지금 워크스페이스에 공유되지 않은 템플릿도 404 다',
  })
  @ApiPayloadTooLargeResponse({ description: PAYLOAD_TOO_LARGE })
  @ApiUnprocessableEntityResponse({
    description:
      `${IMPORT_TIMEOUT}. 또는 공유 템플릿의 정의가 지금 형식에 맞지 않음` +
      '(PROCEDURE_BOOK_SHARED_TEMPLATE_DEFINITION_INVALID). 다시 게시해야 쓸 수 있다',
  })
  @ApiServiceUnavailableResponse({ description: IMPORT_QUEUE_FULL })
  async create(
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Body() dto: CreateProcedureBookDto,
  ): Promise<ProcedureBookDetailDto> {
    return this.service.create(workspaceId, userId, dto);
  }

  @Get(':id')
  @ApiOperation({
    summary: '절차집 상세',
    description: '초안 정의와 revision, 최신 승인 버전 요약을 싣는다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(ProcedureBookDetailDto, { description: '절차집 상세' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ): Promise<ProcedureBookDetailDto> {
    return this.service.findById(id, workspaceId);
  }

  @Patch(':id')
  @Roles('editor')
  @ApiOperation({
    summary: '이름 · 설명 수정과 초안 저장',
    description:
      'definition 을 주면 초안 전체를 바꾸고 revision 을 1 올린다. 이때 expectedRevision 이 필요하고, 지금 revision 과 다르면 409 다. ' +
      '구조가 맞으면 승인 검증 오류가 있어도 저장하고 응답의 check 에 결과를 싣는다. 이름 · 설명만 바꾸면 revision 은 그대로다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(ProcedureBookSaveResultDto, {
    description: '저장한 절차집과 초안 검증 결과',
  })
  @ApiBadRequestResponse({
    description: `입력값 검증 실패(VALIDATION_ERROR) 또는 정의 구조 오류(PROCEDURE_BOOK_DEFINITION_INVALID, details.errors 에 경로와 code · message · params, ${DEFINITION_ERROR_LIMITS})`,
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  @ApiConflictResponse({ description: REVISION_CONFLICT })
  @ApiPayloadTooLargeResponse({ description: PAYLOAD_TOO_LARGE })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Body() dto: UpdateProcedureBookDto,
  ): Promise<ProcedureBookSaveResultDto> {
    return this.service.update(id, workspaceId, userId, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles('editor')
  @ApiOperation({
    summary: '절차집 삭제',
    description:
      '워크플로우의 SOP 에이전트 노드가 참조하거나 기다리는 고객 요청 승인이 있으면 지우지 않고 409 를 돌려준다. 승인 버전은 함께 지운다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiNoContentResponse({ description: '삭제됨' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  @ApiConflictResponse({
    description:
      '워크플로우가 참조하는 절차집(PROCEDURE_BOOK_IN_USE, details.usages) 또는 ' +
      '기다리는 고객 요청 승인이 있는 절차집(PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN, details.openApprovalRequests)',
  })
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ): Promise<void> {
    await this.service.remove(id, workspaceId);
  }

  @Post(':id/import')
  @HttpCode(HttpStatus.OK)
  @Roles('editor')
  @ApiOperation({
    summary: 'YAML 가져오기',
    description:
      'YAML 파일들의 최상위 키를 합쳐 정규형으로 만든 뒤 초안 전체를 바꾸고 revision 을 1 올린다. ' +
      'formatVersion 이 없으면 agent-demo 형식으로 읽어 이름 대응표대로 바꾼다. 새 자원을 만들지 않으므로 200 이다. ' +
      '구조가 맞으면 승인 검증 오류가 있어도 저장하고 응답의 check 에 결과를 싣는다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(ProcedureBookSaveResultDto, {
    description: '가져온 뒤의 절차집과 초안 검증 결과',
  })
  @ApiBadRequestResponse({
    description:
      `입력값 검증 실패(VALIDATION_ERROR. ${TOO_MANY_FILES} 포함) 또는 YAML 을 읽지 못하거나 구조가 틀림` +
      `(PROCEDURE_BOOK_DEFINITION_INVALID, details.errors 에 파일 · 줄 · 열 · 경로와 code · message · params, ${DEFINITION_ERROR_LIMITS}). 초안은 그대로다`,
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  @ApiConflictResponse({ description: REVISION_CONFLICT })
  @ApiPayloadTooLargeResponse({ description: PAYLOAD_TOO_LARGE })
  @ApiUnprocessableEntityResponse({ description: IMPORT_TIMEOUT })
  @ApiServiceUnavailableResponse({ description: IMPORT_QUEUE_FULL })
  async importYaml(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Body() dto: ImportProcedureBookDto,
  ): Promise<ProcedureBookSaveResultDto> {
    return this.service.importYaml(id, workspaceId, userId, dto);
  }

  @Post(':id/check')
  @HttpCode(HttpStatus.OK)
  @Roles('editor')
  @ApiOperation({
    summary: '절차집 승인 검증 실행',
    description:
      '정의 검사와 바인딩 검사를 돌려 결과만 돌려준다. definition 을 주면 그 정의를, 없으면 지금 초안을 검증한다. ' +
      '아무것도 저장하지 않고 모델 · 외부 API 를 부르지 않는다. 새 자원을 만들지 않으므로 200 이다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(ProcedureBookCheckResultDto, {
    description: '승인 검증 결과. 오류가 있어도 200 이다',
  })
  @ApiBadRequestResponse({
    description: `입력값 검증 실패(VALIDATION_ERROR) 또는 준 정의의 구조 오류(PROCEDURE_BOOK_DEFINITION_INVALID, details.errors 에 경로와 code · message · params, ${DEFINITION_ERROR_LIMITS})`,
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  @ApiPayloadTooLargeResponse({ description: PAYLOAD_TOO_LARGE })
  async check(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @Body() dto: CheckProcedureBookDto,
  ): Promise<ProcedureBookCheckResultDto> {
    return this.approvalService.check(id, workspaceId, dto);
  }

  @Post(':id/approve')
  @Roles('editor')
  @ApiOperation({
    summary: '절차집 초안을 승인',
    description:
      '초안을 승인 검증 · 컴파일하고 워크스페이스 기본 임베딩 설정으로 개념 · 진입 절차 · 안내 문서를 임베딩해 ' +
      '다음 승인 버전을 만든다(201). 최신 승인 버전이 같은 revision 과 같은 임베딩 설정 · 모델이면 그 버전을 돌려준다(200).',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiCreatedWrappedResponse(ProcedureBookVersionDetailDto, {
    description: '새로 만든 승인 버전',
  })
  @ApiOkWrappedResponse(ProcedureBookVersionDetailDto, {
    description:
      '이미 있는 승인 버전. 같은 revision 을 같은 임베딩 설정 · 모델로 다시 승인했다',
  })
  @ApiBadRequestResponse({
    description: '입력값 검증 실패(VALIDATION_ERROR)',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({
    description:
      '절차집이 없음(RESOURCE_NOT_FOUND) 또는 워크스페이스 기본 임베딩 설정이 없음(MODEL_CONFIG_NOT_FOUND)',
  })
  @ApiConflictResponse({ description: REVISION_CONFLICT })
  @ApiUnprocessableEntityResponse({
    description:
      '승인 검증에 오류가 있음(PROCEDURE_BOOK_CHECK_FAILED, details.check)',
  })
  @ApiBadGatewayResponse({
    description:
      '임베딩 호출이 실패함(PROCEDURE_BOOK_EMBEDDING_FAILED). 승인 버전은 만들지 않았고 같은 요청을 다시 보낼 수 있다',
  })
  async approve(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Body() dto: ApproveProcedureBookDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ProcedureBookVersionDetailDto> {
    const result = await this.approvalService.approve(
      id,
      workspaceId,
      userId,
      dto,
    );
    res.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return result.version;
  }

  @Get(':id/publish-review-items')
  @Roles('admin')
  @ApiOperation({
    summary: '게시 전 확인할 자리 조회',
    description:
      '최신 승인 버전의 번호와 게시하기 전에 확인할 자리를 준다. 게시할 때 이 번호를 approvedVersion 으로 보낸다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(ProcedureBookPublishReviewDto, {
    description: '승인 버전 번호와 확인할 자리',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('admin') })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  @ApiConflictResponse({ description: SOURCE_NOT_APPROVED })
  async findPublishReviewItems(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ): Promise<ProcedureBookPublishReviewDto> {
    return this.publishService.findReviewItems(id, workspaceId);
  }

  @Post(':id/publish')
  @Roles('admin')
  @ApiOperation({
    summary: '공유 템플릿으로 게시',
    description:
      '최신 승인 버전의 정의를 공유 템플릿으로 게시한다. 처음이면 새로 만들고(201) 이미 있으면 바꾼다(200). 게시할 때마다 게시 버전이 1 오른다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiCreatedWrappedResponse(SharedProcedureBookTemplateDetailDto, {
    description: '새로 만든 공유 템플릿과 공유 대상',
  })
  @ApiOkWrappedResponse(SharedProcedureBookTemplateDetailDto, {
    description: '다시 게시한 공유 템플릿과 공유 대상',
  })
  @ApiBadRequestResponse({
    description:
      '입력값 검증 실패(VALIDATION_ERROR). 같은 워크스페이스가 두 목록에 함께 있는 경우도 여기에 든다',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('admin') })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  @ApiConflictResponse({
    description:
      `${SOURCE_NOT_APPROVED} 또는 확인한 뒤에 다른 요청이 승인하거나 게시함` +
      '(PROCEDURE_BOOK_SHARED_TEMPLATE_VERSION_CONFLICT, details.approvedVersion · publishVersion 에 지금 값)',
  })
  @ApiUnprocessableEntityResponse({
    description:
      'reviewed 가 true 가 아님(PROCEDURE_BOOK_SHARED_TEMPLATE_REVIEW_REQUIRED), 더할 수 없는 워크스페이스가 있음' +
      '(PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_NOT_ALLOWED, details.workspaceIds) 또는 ' +
      `바꾼 뒤의 공유 대상이 ${SHARED_TEMPLATE_TARGET_LIMIT}곳을 넘음(PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_LIMIT_EXCEEDED, details.limit)`,
  })
  async publish(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Body() dto: PublishProcedureBookDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SharedProcedureBookTemplateDetailDto> {
    const result = await this.publishService.publish(
      id,
      workspaceId,
      userId,
      dto,
    );
    res.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return result.template;
  }

  @Get(':id/export')
  @ApiOperation({
    summary: 'YAML 내보내기',
    description:
      '초안(version=draft)이나 승인 버전(version=<번호>)의 정의를 clemvion 형식 YAML 파일 하나로 내려받는다. ' +
      '응답 봉투 없이 application/yaml 로 답하고 Content-Disposition 에 첨부 파일 이름(<이름>-v<번호>.yaml 또는 ' +
      '<이름>-draft.yaml)을 싣는다. 파일 이름에 쓸 수 없는 글자는 _ 로 바꾼다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiProduces('application/yaml')
  @ApiOkResponse({
    description: '정규형 YAML 파일',
    content: {
      'application/yaml': {
        schema: { type: 'string', example: 'formatVersion: 1\n' },
      },
    },
    headers: {
      'Content-Disposition': {
        description: '첨부 파일 이름',
        schema: {
          type: 'string',
          example: 'attachment; filename="CS-v3.yaml"',
        },
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'version 쿼리가 숫자도 draft 도 아님(VALIDATION_ERROR)',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: VERSION_NOT_FOUND })
  async exportYaml(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @Query() query: ExportProcedureBookQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    // DTO 검증이 이미 걸렀으므로 읽기에 실패하지 않는다. 타입을 좁히기 위한 단언이다.
    const target = parseProcedureBookExportTarget(
      query.version,
    ) as ProcedureBookExportTarget;
    const file = await this.versionsService.exportYaml(id, workspaceId, target);
    // 첨부 파일 이름은 content-disposition 이 ASCII 대체 이름과 UTF-8 이름(filename*)을 함께 적는다.
    res.attachment(file.fileName);
    res.type('application/yaml');
    res.send(file.content);
  }

  @Get(':id/versions')
  @ApiOperation({
    summary: '승인 버전 목록',
    description:
      '승인 버전을 번호 · 승인자 · 승인 시각 · 메모 · 경고 수 · 임베딩 모델로 보인다. 정렬 컬럼은 version 하나이고 기본은 내림차순이다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiOkPaginatedResponse(ProcedureBookVersionSummaryDto, {
    description: '승인 버전 목록과 페이지네이션 메타',
  })
  @ApiBadRequestResponse({ description: '입력값 검증 실패(VALIDATION_ERROR)' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  async findVersions(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @Query() query: ListProcedureBookVersionsQueryDto,
  ) {
    return this.versionsService.findAll(id, workspaceId, query);
  }

  @Get(':id/versions/:version')
  @ApiOperation({
    summary: '승인 버전 하나',
    description:
      '목록 항목에 승인한 정의 원본과 승인 때 남은 경고를 더한다. 실행용 컴파일 결과와 임베딩 벡터는 싣지 않는다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiParam(VERSION_PARAM)
  @ApiOkWrappedResponse(ProcedureBookVersionDetailDto, {
    description: '승인 버전',
  })
  @ApiBadRequestResponse({
    description: 'version 이 1 이상의 정수가 아님(VALIDATION_ERROR)',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: VERSION_NOT_FOUND })
  async findVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseProcedureBookVersionPipe) version: number,
    @WorkspaceId() workspaceId: string,
  ): Promise<ProcedureBookVersionDetailDto> {
    return this.versionsService.findOne(id, workspaceId, version);
  }

  @Post(':id/versions/:version/restore')
  @HttpCode(HttpStatus.OK)
  @Roles('editor')
  @ApiOperation({
    summary: '승인 버전을 초안으로 불러오기',
    description:
      '초안을 그 버전의 정의 원본으로 바꾸고 revision 을 1 올린다. 최신 승인 버전은 바꾸지 않는다. ' +
      '새 자원을 만들지 않으므로 200 이다. 다시 쓰려면 승인을 다시 받는다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiParam(VERSION_PARAM)
  @ApiOkWrappedResponse(ProcedureBookSaveResultDto, {
    description: '불러온 뒤의 절차집과 초안 검증 결과',
  })
  @ApiBadRequestResponse({
    description:
      '입력값 검증 실패(VALIDATION_ERROR. version 이 1 이상의 정수가 아님 포함)',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: VERSION_NOT_FOUND })
  @ApiConflictResponse({ description: REVISION_CONFLICT })
  async restoreVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('version', ParseProcedureBookVersionPipe) version: number,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Body() dto: RestoreProcedureBookVersionDto,
  ): Promise<ProcedureBookSaveResultDto> {
    return this.service.restoreVersion(id, workspaceId, userId, version, dto);
  }

  @Get(':id/usages')
  @ApiOperation({
    summary: '사용처',
    description:
      '이 절차집을 고른 SOP 에이전트 노드가 지금 정의에 있는 워크플로우와 그 노드다. 워크플로우 버전 스냅샷은 보지 않는다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(ProcedureBookUsageListDto, {
    description: '워크플로우별 사용처',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  async findUsages(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ): Promise<ProcedureBookUsageListDto> {
    return this.service.findUsages(id, workspaceId);
  }
}
