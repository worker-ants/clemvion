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
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { CurrentUser, WorkspaceId } from '../../../common/decorators';
import { Roles } from '../../../common/guards/roles.guard';
import {
  ApiOkWrappedResponse,
  FORBIDDEN_NOT_A_MEMBER,
  forbiddenForRole,
} from '../../../common/swagger';
import { ChangeSharedTemplateTargetsDto } from './dto/change-shared-template-targets.dto';
import { LeaveSharedTemplateResultDto } from './dto/responses/leave-shared-template-result.dto';
import {
  SharedProcedureBookTemplateDetailDto,
  SharedProcedureBookTemplateListDto,
} from './dto/responses/shared-procedure-book-template-response.dto';
import { SHARED_TEMPLATE_TARGET_LIMIT } from './shared-procedure-book-template-limits';
import { SharedProcedureBookTemplatesService } from './shared-procedure-book-templates.service';

const UNAUTHORIZED = '인증 실패 또는 토큰 만료';
const NOT_PUBLISHED_HERE =
  '지금 워크스페이스가 게시한 템플릿이 아님(RESOURCE_NOT_FOUND). 공유받은 템플릿도 404 다';

// 근거: NERV `CLE-SOP-TEMPLATE` 「권한」 · 「API」(REQ-SOPTEMPLATE-006 · 007 · 012 · 015).
/**
 * 워크스페이스가 게시한 공유 템플릿 API.
 *
 * 서버와 함께 배포하는 기본 템플릿의 목록은 `GET /api/procedure-book-templates` 다. 게시는
 * `POST /api/procedure-books/:id/publish`, 템플릿으로 만들기는 `POST /api/procedure-books` 의 `sharedTemplateId` 다.
 */
@ApiTags('Shared Procedure Book Templates')
@ApiBearerAuth('access-token')
@Controller('shared-procedure-book-templates')
export class SharedProcedureBookTemplatesController {
  constructor(private readonly service: SharedProcedureBookTemplatesService) {}

  @Get()
  @Roles('viewer')
  @ApiOperation({
    summary: '공유 템플릿 목록 조회',
    description:
      '지금 워크스페이스가 게시했거나 공유받은 템플릿이다. 마지막 게시 시각이 늦은 것부터 준다. 정의는 싣지 않는다.',
  })
  @ApiOkWrappedResponse(SharedProcedureBookTemplateListDto, {
    description: '공유 템플릿 목록',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  findAll(
    @WorkspaceId() workspaceId: string,
  ): Promise<SharedProcedureBookTemplateListDto> {
    return this.service.findAll(workspaceId);
  }

  @Get(':templateId')
  @Roles('admin')
  @ApiOperation({
    summary: '게시한 템플릿 조회',
    description:
      '지금 워크스페이스가 게시한 템플릿 하나와 공유 대상이다. 요청한 사람이 속하지 않은 공유 대상은 이름이 null 이다.',
  })
  @ApiParam({
    name: 'templateId',
    description: '공유 템플릿 UUID',
    format: 'uuid',
  })
  @ApiOkWrappedResponse(SharedProcedureBookTemplateDetailDto, {
    description: '게시한 템플릿과 공유 대상',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('admin') })
  @ApiNotFoundResponse({ description: NOT_PUBLISHED_HERE })
  findOne(
    @Param('templateId', ParseUUIDPipe) templateId: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
  ): Promise<SharedProcedureBookTemplateDetailDto> {
    return this.service.findPublished(templateId, workspaceId, userId);
  }

  @Patch(':templateId')
  @Roles('admin')
  @ApiOperation({
    summary: '템플릿 공유 대상 바꾸기',
    description:
      '더할 워크스페이스와 뺄 워크스페이스만 보낸다. 게시 버전은 오르지 않는다. 하나라도 거절되면 아무것도 바꾸지 않는다.',
  })
  @ApiParam({
    name: 'templateId',
    description: '공유 템플릿 UUID',
    format: 'uuid',
  })
  @ApiOkWrappedResponse(SharedProcedureBookTemplateDetailDto, {
    description: '바꾼 뒤의 템플릿과 공유 대상',
  })
  @ApiBadRequestResponse({
    description:
      '입력값 검증 실패(VALIDATION_ERROR). 같은 워크스페이스가 두 목록에 함께 있는 경우도 여기에 든다',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('admin') })
  @ApiNotFoundResponse({ description: NOT_PUBLISHED_HERE })
  @ApiUnprocessableEntityResponse({
    description:
      '더할 수 없는 워크스페이스가 있음(PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_NOT_ALLOWED, details.workspaceIds) 또는 ' +
      `바꾼 뒤의 공유 대상이 ${SHARED_TEMPLATE_TARGET_LIMIT}곳을 넘음(PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_LIMIT_EXCEEDED, details.limit)`,
  })
  changeTargets(
    @Param('templateId', ParseUUIDPipe) templateId: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Body() dto: ChangeSharedTemplateTargetsDto,
  ): Promise<SharedProcedureBookTemplateDetailDto> {
    return this.service.changeTargets(templateId, workspaceId, userId, dto);
  }

  @Delete(':templateId')
  @Roles('admin')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: '공유 템플릿 게시 거두기',
    description:
      '공유 템플릿과 공유 대상을 지운다. 되돌릴 수 없다. 이 템플릿으로 이미 만든 절차집은 그대로 남는다.',
  })
  @ApiParam({
    name: 'templateId',
    description: '공유 템플릿 UUID',
    format: 'uuid',
  })
  @ApiNoContentResponse({ description: '게시를 거둠' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('admin') })
  @ApiNotFoundResponse({ description: NOT_PUBLISHED_HERE })
  withdraw(
    @Param('templateId', ParseUUIDPipe) templateId: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
  ): Promise<void> {
    return this.service.withdraw(templateId, workspaceId, userId);
  }

  @Post(':templateId/leave')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '공유받은 템플릿 끊기',
    description:
      '공유받은 워크스페이스에서 공유를 끊는다. 지금 워크스페이스만 공유 대상에서 빠지고 이미 만든 절차집은 그대로다.',
  })
  @ApiParam({
    name: 'templateId',
    description: '공유 템플릿 UUID',
    format: 'uuid',
  })
  @ApiOkWrappedResponse(LeaveSharedTemplateResultDto, {
    description: '공유를 끊음',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('admin') })
  @ApiNotFoundResponse({
    description:
      '지금 워크스페이스가 공유받은 템플릿이 아님(RESOURCE_NOT_FOUND). 게시한 템플릿도 404 다',
  })
  async leave(
    @Param('templateId', ParseUUIDPipe) templateId: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
  ): Promise<LeaveSharedTemplateResultDto> {
    await this.service.leave(templateId, workspaceId, userId);
    return { ok: true };
  }
}
