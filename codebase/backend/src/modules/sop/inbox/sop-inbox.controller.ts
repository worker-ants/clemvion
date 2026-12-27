import {
  Body,
  Controller,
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
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CurrentUser, WorkspaceId } from '../../../common/decorators';
import { Roles } from '../../../common/guards/roles.guard';
import {
  ApiOkWrappedResponse,
  FORBIDDEN_NOT_A_MEMBER,
  forbiddenForRole,
} from '../../../common/swagger';
import { QuerySopInboxDto } from './dto/query-sop-inbox.dto';
import {
  SopInboxChangeResultDto,
  SopInboxDto,
  SopInboxEmbedResultDto,
  SopInboxReclassifyResultDto,
} from './dto/responses/sop-inbox-response.dto';
import {
  EmbedSopInboxDto,
  ReclassifySopInboxDto,
} from './dto/sop-inbox-ids.dto';
import { UpdateSopInboxDto } from './dto/update-sop-inbox.dto';
import { SopInboxEmbedService } from './sop-inbox-embed.service';
import { SopInboxReclassifyService } from './sop-inbox-reclassify.service';
import { SopInboxService } from './sop-inbox.service';
import {
  SOP_INBOX_EMBED_LIMIT,
  SOP_INBOX_LIST_LIMIT,
  SOP_INBOX_RECLASSIFY_LIMIT,
} from './sop-inbox.types';

const UNAUTHORIZED = '인증 실패 또는 토큰 만료';
const NOT_FOUND =
  '절차집이 없음(RESOURCE_NOT_FOUND). 다른 워크스페이스의 절차집도 404 다';

// 근거: NERV `CLE-SOP-INBOX` 「API」 · 「권한과 워크스페이스 경계」.
/**
 * 보강함 API. 절차집이 받지 못한 고객 발화를 모아 보고 처리한다.
 *
 * 조회는 워크스페이스 멤버 전체, 상태 변경 · 임베딩 계산 · 다시 분류는 Editor 이상이다.
 */
@ApiTags('Procedure Books')
@ApiBearerAuth('access-token')
@Controller('procedure-books')
export class SopInboxController {
  constructor(
    private readonly inbox: SopInboxService,
    private readonly embedService: SopInboxEmbedService,
    private readonly reclassifyService: SopInboxReclassifyService,
  ) {}

  @Get(':id/inbox')
  @ApiOperation({
    summary: '절차집 보강함 묶음 조회',
    description:
      `절차집이 받지 못한 고객 발화를 비슷한 글끼리 묶어 돌려준다. 최신 ${SOP_INBOX_LIST_LIMIT}건까지 싣고 dry-run 실행은 뺀다. ` +
      '기간은 통계의 SOP 탭과 같은 규칙이고 비우면 최근 7일이다. 모델을 부르지 않는다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(SopInboxDto, { description: '묶음과 항목' })
  @ApiBadRequestResponse({
    description:
      '조회 조건이 올바르지 않거나 사용자 지정 기간이 90일보다 김(VALIDATION_ERROR)',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  async list(
    @WorkspaceId() workspaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: QuerySopInboxDto,
  ): Promise<SopInboxDto> {
    return this.inbox.list(workspaceId, id, query);
  }

  @Patch(':id/inbox')
  @Roles('editor')
  @ApiOperation({
    summary: '보강함 항목의 상태 변경',
    description:
      '저장된 상태가 from 과 같은 항목만 바꾼다. 나머지는 바꾸지 않고 skipped 에 이유를 싣는다. 해결(resolved)은 다시 분류만 정한다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(SopInboxChangeResultDto, {
    description: '바꾼 항목과 건너뛴 항목',
  })
  @ApiBadRequestResponse({
    description:
      '요청 값이 틀림(VALIDATION_ERROR). 건수 초과, 사유 없는 dismissed, resolved 요청을 포함한다',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  async changeStatus(
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSopInboxDto,
  ): Promise<SopInboxChangeResultDto> {
    return this.inbox.changeStatus(workspaceId, id, userId, dto);
  }

  @Post(':id/inbox/embed')
  @HttpCode(HttpStatus.OK)
  @Roles('editor')
  @ApiOperation({
    summary: '보강함 항목의 임베딩 계산',
    description:
      `비슷한 글을 묶는 데 쓸 임베딩을 계산해 저장한다. 한 번에 ${SOP_INBOX_EMBED_LIMIT}건까지다. ` +
      '최신 승인 버전에 적힌 임베딩 설정과 모델을 쓴다. 설정을 쓸 수 없거나 계산에 실패해도 200 이고 state 로 알린다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(SopInboxEmbedResultDto, {
    description: '계산 결과와 저장한 항목 수',
  })
  @ApiBadRequestResponse({
    description: '요청 값이 틀림(VALIDATION_ERROR). 건수 초과를 포함한다',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  async embed(
    @WorkspaceId() workspaceId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EmbedSopInboxDto,
  ): Promise<SopInboxEmbedResultDto> {
    return this.embedService.embed(workspaceId, id, dto.ids);
  }

  @Post(':id/inbox/reclassify')
  @HttpCode(HttpStatus.OK)
  @Roles('editor')
  @ApiOperation({
    summary: '보강함 항목 다시 분류',
    description:
      `최신 승인 버전으로 열린 항목을 다시 분류한다. 한 번에 ${SOP_INBOX_RECLASSIFY_LIMIT}건까지다. ` +
      '맞는 절차를 찾거나(procedure_found) 후보 절차가 여럿이면(undecided) 해결로 바꾼다. 도구를 부르지 않고 고객에게 답하지 않는다. 항목마다의 실패는 reason 으로 알리고 앞서 판정한 결과는 그대로 둔다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(SopInboxReclassifyResultDto, {
    description: '분류에 쓴 승인 버전과 항목마다의 결과',
  })
  @ApiBadRequestResponse({
    description: '요청 값이 틀림(VALIDATION_ERROR). 건수 초과를 포함한다',
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: NOT_FOUND })
  async reclassify(
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReclassifySopInboxDto,
  ): Promise<SopInboxReclassifyResultDto> {
    return this.reclassifyService.reclassify(workspaceId, id, userId, dto.ids);
  }
}
