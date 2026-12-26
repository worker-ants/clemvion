import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CurrentUser, WorkspaceId } from '../../../common/decorators';
import { CurrentWorkspaceRole } from '../../../common/decorators/workspace-role.decorator';
import type { PaginatedResponseDto } from '../../../common/dto/paginated-response.dto';
import { Roles } from '../../../common/guards/roles.guard';
import {
  ApiOkPaginatedResponse,
  ApiOkWrappedResponse,
  FORBIDDEN_NOT_A_MEMBER,
  forbiddenForRole,
  forbiddenWithService,
} from '../../../common/swagger';
import {
  DecideSopApprovalRequestDto,
  SOP_APPROVAL_TEXT_MAX,
} from './dto/decide-sop-approval-request.dto';
import { QuerySopApprovalRequestDto } from './dto/query-sop-approval-request.dto';
import { SopApprovalRequestDto } from './dto/responses/sop-approval-request-response.dto';
import { SopApprovalRequestService } from './sop-approval-request.service';

const UNAUTHORIZED = '인증 실패 또는 토큰 만료';

// 근거: NERV `CLE-SOP-APPROVAL-DATA` 「API」.
/**
 * 고객 요청 승인 API. 고객이 확정한 action 을 담당자가 승인하거나 거절한다. 초안을 승인 버전으로 만드는 절차집 승인과 다르다.
 *
 * 조회는 워크스페이스 멤버 전체, 결정은 요청마다 저장된 역할(Editor 또는 Admin) 이상이다.
 */
@ApiTags('Procedure Books')
@ApiBearerAuth('access-token')
@Controller('procedure-books')
export class SopApprovalRequestController {
  constructor(private readonly requests: SopApprovalRequestService) {}

  @Get(':id/approval-requests')
  @ApiOperation({
    summary: '고객 요청 승인 목록 조회',
    description:
      '담당자의 결정을 기다리는 고객 요청을 돌려준다. pending 은 시한이 가까운 순서이고 나머지는 최신 순서다. 순서는 바꿀 수 없다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiOkPaginatedResponse(SopApprovalRequestDto, {
    description: '고객 요청 승인 목록(페이지네이션)',
  })
  @ApiBadRequestResponse({
    description: '조회 조건이 올바르지 않음(VALIDATION_ERROR)',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({
    description:
      '절차집이 없음(RESOURCE_NOT_FOUND). 다른 워크스페이스의 절차집도 404 다',
  })
  async list(
    @WorkspaceId() workspaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: QuerySopApprovalRequestDto,
  ): Promise<PaginatedResponseDto<SopApprovalRequestDto>> {
    return this.requests.list({ workspaceId, bookId: id }, query);
  }

  @Post(':id/approval-requests/:approvalRequestId/decide')
  @HttpCode(HttpStatus.OK)
  @Roles('editor')
  @ApiOperation({
    summary: '고객 요청 승인 결정',
    description:
      '고객이 확정한 action 을 승인하거나 거절하고 저장한 항목을 돌려준다. 실행이 끝나기를 기다리지 않아서 처리 결과는 목록에서 확인한다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiParam({
    name: 'approvalRequestId',
    description: '승인 요청 UUID',
    format: 'uuid',
  })
  @ApiOkWrappedResponse(SopApprovalRequestDto, {
    description: '결정을 저장한 고객 요청 승인',
  })
  @ApiBadRequestResponse({
    description:
      `요청 값이 틀림(VALIDATION_ERROR). ${SOP_APPROVAL_TEXT_MAX}자를 넘는 글과 ` +
      'approve 에 붙은 customerMessage 를 포함한다',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({
    description: forbiddenWithService(
      forbiddenForRole('editor'),
      '관리자만 결정하는 요청을 Editor 가 결정함(ADMIN_REQUIRED)',
    ),
  })
  @ApiNotFoundResponse({
    description:
      '절차집이나 승인 요청이 없음(RESOURCE_NOT_FOUND). 다른 워크스페이스의 요청도 404 다',
  })
  @ApiConflictResponse({
    description:
      '이미 결정 · 만료 · 종료됐거나 시한이 지났거나 실행이 끝남(SOP_APPROVAL_NOT_PENDING, details.status 에 저장된 상태)',
  })
  async decide(
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @CurrentWorkspaceRole() role: string | null,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('approvalRequestId', ParseUUIDPipe) approvalRequestId: string,
    @Body() dto: DecideSopApprovalRequestDto,
  ): Promise<SopApprovalRequestDto> {
    return this.requests.decide(
      { workspaceId, bookId: id, approvalRequestId },
      { userId, role },
      dto,
    );
  }
}
