import {
  BadRequestException,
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
  ApiTags,
  ApiUnauthorizedResponse,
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
import { CreateProcedureBookDto } from './dto/create-procedure-book.dto';
import { ExportProcedureBookQueryDto } from './dto/export-procedure-book-query.dto';
import { ImportProcedureBookDto } from './dto/import-procedure-book.dto';
import { ListProcedureBookVersionsQueryDto } from './dto/list-procedure-book-versions-query.dto';
import { ListProcedureBooksQueryDto } from './dto/list-procedure-books-query.dto';
import {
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
import { ProcedureBookVersionsService } from './procedure-book-versions.service';
import {
  ParseProcedureBookVersionPipe,
  parseProcedureBookExportTarget,
} from './procedure-book-version-param';
import { ProcedureBooksService } from './procedure-books.service';

const UNAUTHORIZED = '인증 실패 또는 토큰 만료';
const NOT_FOUND =
  '절차집이 없음(RESOURCE_NOT_FOUND). 다른 워크스페이스의 절차집도 404 다';
const VERSION_NOT_FOUND =
  '절차집이나 그 번호의 승인 버전이 없음(RESOURCE_NOT_FOUND). 다른 워크스페이스의 절차집도 404 다';
const PAYLOAD_TOO_LARGE = '본문이 1MB 를 넘음(PAYLOAD_TOO_LARGE)';
const REVISION_CONFLICT =
  '다른 요청이 먼저 초안을 바꿈(PROCEDURE_BOOK_REVISION_CONFLICT, details.currentRevision)';
const VERSION_PARAM = {
  name: 'version',
  description: '승인 버전 번호(1 이상의 정수)',
  schema: { type: 'integer' as const, minimum: 1 },
};

// 근거: NERV `CLE-SOP-BOOK` 「저장」 · 「초안」 · 「되돌리기」 · 「삭제」 · 「권한」(REQ-SOPBOOK-002 · 003 · 026 · 035),
// `CLE-SOP-BOOK-UI` 「API」, `CLE-SOP-BOOK-SCHEMA` 「가져오기와 내보내기」.
/**
 * 절차집 저장 API.
 *
 * 읽기(목록 · 상세 · 버전 · 내보내기 · 사용처)는 워크스페이스 멤버 전체, 쓰기는 Editor 이상이다.
 * 만들기 · 초안 저장 · 가져오기의 본문 한도 1MB 는 `main.ts` 의 절차집 본문 파서가 건다.
 */
@ApiTags('Procedure Books')
@ApiBearerAuth('access-token')
@Controller('procedure-books')
export class ProcedureBooksController {
  constructor(
    private readonly service: ProcedureBooksService,
    private readonly versionsService: ProcedureBookVersionsService,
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
      '없으면 빈 정의다. templateKey 와 files 는 함께 줄 수 없다. 템플릿은 아직 없어 templateKey 를 주면 404 다.',
  })
  @ApiCreatedWrappedResponse(ProcedureBookDetailDto, {
    description: '만든 절차집',
  })
  @ApiBadRequestResponse({
    description:
      '입력값 검증 실패(VALIDATION_ERROR. templateKey 와 files 를 함께 줌 포함) 또는 YAML 을 읽지 못하거나 구조가 틀림' +
      '(PROCEDURE_BOOK_DEFINITION_INVALID, details.errors 에 파일 · 줄 · 열 · 경로)',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({
    description: '템플릿이 없음(RESOURCE_NOT_FOUND)',
  })
  @ApiPayloadTooLargeResponse({ description: PAYLOAD_TOO_LARGE })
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
    description:
      '입력값 검증 실패(VALIDATION_ERROR) 또는 정의 구조 오류(PROCEDURE_BOOK_DEFINITION_INVALID, details.errors)',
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
      '워크플로우의 SOP 에이전트 노드가 참조하면 지우지 않고 409 와 사용처를 돌려준다. 승인 버전은 함께 지운다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiNoContentResponse({ description: '삭제됨' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  @ApiConflictResponse({
    description:
      '워크플로우가 참조하는 절차집(PROCEDURE_BOOK_IN_USE, details.usages)',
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
      '입력값 검증 실패(VALIDATION_ERROR) 또는 YAML 을 읽지 못하거나 구조가 틀림' +
      '(PROCEDURE_BOOK_DEFINITION_INVALID, details.errors 에 파일 · 줄 · 열 · 경로). 초안은 그대로다',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  @ApiConflictResponse({ description: REVISION_CONFLICT })
  @ApiPayloadTooLargeResponse({ description: PAYLOAD_TOO_LARGE })
  async importYaml(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Body() dto: ImportProcedureBookDto,
  ): Promise<ProcedureBookSaveResultDto> {
    return this.service.importYaml(id, workspaceId, userId, dto);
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
    const target = parseProcedureBookExportTarget(query.version);
    if (target === undefined) {
      // DTO 검증이 이미 걸렀다. 검증 규칙과 읽는 함수가 어긋날 때만 온다.
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'version must be a positive integer or "draft"',
      });
    }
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
