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
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiParam,
  ApiPayloadTooLargeResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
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
import { ListProcedureBooksQueryDto } from './dto/list-procedure-books-query.dto';
import {
  ProcedureBookDetailDto,
  ProcedureBookSaveResultDto,
  ProcedureBookSummaryDto,
} from './dto/responses/procedure-book-response.dto';
import { UpdateProcedureBookDto } from './dto/update-procedure-book.dto';
import { ProcedureBooksService } from './procedure-books.service';

const UNAUTHORIZED = '인증 실패 또는 토큰 만료';
const NOT_FOUND =
  '절차집이 없음(RESOURCE_NOT_FOUND). 다른 워크스페이스의 절차집도 404 다';
const PAYLOAD_TOO_LARGE = '본문이 1MB 를 넘음(PAYLOAD_TOO_LARGE)';

// 근거: NERV `CLE-SOP-BOOK` 「저장」 · 「초안」 · 「삭제」 · 「권한」(REQ-SOPBOOK-002 · 003 · 035), `CLE-SOP-BOOK-UI` 「API」.
/**
 * 절차집 저장 API.
 *
 * 읽기는 워크스페이스 멤버 전체, 쓰기는 Editor 이상이다.
 * 만들기 · 초안 저장의 본문 한도 1MB 는 `main.ts` 의 절차집 본문 파서가 건다.
 */
@ApiTags('Procedure Books')
@ApiBearerAuth('access-token')
@Controller('procedure-books')
export class ProcedureBooksController {
  constructor(private readonly service: ProcedureBooksService) {}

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
      '빈 정의의 초안(revision 1)으로 만든다. 승인 버전은 만들지 않는다. 템플릿은 아직 없어 templateKey 를 주면 404 다.',
  })
  @ApiCreatedWrappedResponse(ProcedureBookDetailDto, {
    description: '만든 절차집',
  })
  @ApiBadRequestResponse({ description: '입력값 검증 실패(VALIDATION_ERROR)' })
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
  @ApiConflictResponse({
    description:
      '다른 요청이 먼저 초안을 바꿈(PROCEDURE_BOOK_REVISION_CONFLICT, details.currentRevision)',
  })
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
}
