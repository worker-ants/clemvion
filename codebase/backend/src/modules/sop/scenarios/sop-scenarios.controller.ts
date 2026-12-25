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
  ApiConflictResponse,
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
  ApiCreatedWrappedResponse,
  ApiOkWrappedResponse,
  FORBIDDEN_NOT_A_MEMBER,
  forbiddenForRole,
} from '../../../common/swagger';
import { CreateSopScenarioDto } from './dto/create-sop-scenario.dto';
import {
  SopScenarioDto,
  SopScenarioListDto,
} from './dto/responses/sop-scenario-response.dto';
import { UpdateSopScenarioDto } from './dto/update-sop-scenario.dto';
import { SOP_SCENARIO_LIMIT } from './sop-scenario.types';
import { SopScenariosService } from './sop-scenarios.service';

const UNAUTHORIZED = '인증 실패 또는 토큰 만료';
const BOOK_NOT_FOUND =
  '절차집이 없음(RESOURCE_NOT_FOUND). 다른 워크스페이스의 절차집도 404 다';
const SCENARIO_NOT_FOUND =
  '절차집이나 시나리오가 없음(RESOURCE_NOT_FOUND). 다른 절차집의 시나리오도 404 다';
const DEFINITION_INVALID =
  '이름이나 시나리오 정의의 형식 · 상한이 틀림(VALIDATION_ERROR). 틀린 위치를 details 에 싣는다';

// 근거: NERV `CLE-SOP-SCENARIO` 「API」 · 「권한과 워크스페이스 경계」.
/**
 * 절차집 시나리오의 저장 API. 시나리오를 돌리는 API 는 따로 있다.
 *
 * 조회는 워크스페이스 멤버 전체, 만들기 · 고치기 · 지우기는 Editor 이상이다.
 */
@ApiTags('Procedure Books')
@ApiBearerAuth('access-token')
@Controller('procedure-books')
export class SopScenariosController {
  constructor(private readonly scenarios: SopScenariosService) {}

  @Get(':id/scenarios')
  @ApiOperation({
    summary: '절차집의 시나리오 목록 조회',
    description:
      '만든 순서대로 모두 돌려준다. 항목마다 초안과 승인 버전으로 돌린 마지막 결과의 요약을 싣는다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(SopScenarioListDto, { description: '시나리오 목록' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: BOOK_NOT_FOUND })
  async list(
    @WorkspaceId() workspaceId: string,
    @Param('id', ParseUUIDPipe) bookId: string,
  ): Promise<SopScenarioListDto> {
    return this.scenarios.list({ workspaceId, bookId });
  }

  @Post(':id/scenarios')
  @Roles('editor')
  @ApiOperation({
    summary: '시나리오 만들기',
    description: `revision 1 로 만든다. 절차집마다 ${SOP_SCENARIO_LIMIT}개까지다. 시나리오를 돌리지는 않는다.`,
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiCreatedWrappedResponse(SopScenarioDto, { description: '만든 시나리오' })
  @ApiBadRequestResponse({ description: DEFINITION_INVALID })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: BOOK_NOT_FOUND })
  @ApiUnprocessableEntityResponse({
    description: `시나리오가 이미 ${SOP_SCENARIO_LIMIT}개임(SOP_SCENARIO_LIMIT_EXCEEDED)`,
  })
  async create(
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Param('id', ParseUUIDPipe) bookId: string,
    @Body() dto: CreateSopScenarioDto,
  ): Promise<SopScenarioDto> {
    return this.scenarios.create({ workspaceId, bookId }, userId, dto);
  }

  @Get(':id/scenarios/:scenarioId')
  @ApiOperation({
    summary: '시나리오 조회',
    description: '시나리오 정의와 최근 결과의 요약을 돌려준다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiParam({
    name: 'scenarioId',
    description: '시나리오 UUID',
    format: 'uuid',
  })
  @ApiOkWrappedResponse(SopScenarioDto, { description: '시나리오' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: SCENARIO_NOT_FOUND })
  async get(
    @WorkspaceId() workspaceId: string,
    @Param('id', ParseUUIDPipe) bookId: string,
    @Param('scenarioId', ParseUUIDPipe) scenarioId: string,
  ): Promise<SopScenarioDto> {
    return this.scenarios.get({ workspaceId, bookId }, scenarioId);
  }

  @Patch(':id/scenarios/:scenarioId')
  @Roles('editor')
  @ApiOperation({
    summary: '시나리오 고치기',
    description:
      '준 필드만 바꾸고 revision 을 1 올린다. 바꿀 필드가 없으면 revision 도 그대로다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiParam({
    name: 'scenarioId',
    description: '시나리오 UUID',
    format: 'uuid',
  })
  @ApiOkWrappedResponse(SopScenarioDto, { description: '고친 시나리오' })
  @ApiBadRequestResponse({ description: DEFINITION_INVALID })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: SCENARIO_NOT_FOUND })
  @ApiConflictResponse({
    description:
      '다른 요청이 먼저 고침(SOP_SCENARIO_REVISION_CONFLICT). details.currentRevision 에 지금 값을 싣는다',
  })
  async update(
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Param('id', ParseUUIDPipe) bookId: string,
    @Param('scenarioId', ParseUUIDPipe) scenarioId: string,
    @Body() dto: UpdateSopScenarioDto,
  ): Promise<SopScenarioDto> {
    return this.scenarios.update(
      { workspaceId, bookId },
      scenarioId,
      userId,
      dto,
    );
  }

  @Delete(':id/scenarios/:scenarioId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles('editor')
  @ApiOperation({
    summary: '시나리오 지우기',
    description: '그 시나리오의 결과도 함께 지운다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiParam({
    name: 'scenarioId',
    description: '시나리오 UUID',
    format: 'uuid',
  })
  @ApiNoContentResponse({ description: '지움' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: SCENARIO_NOT_FOUND })
  async remove(
    @WorkspaceId() workspaceId: string,
    @Param('id', ParseUUIDPipe) bookId: string,
    @Param('scenarioId', ParseUUIDPipe) scenarioId: string,
  ): Promise<void> {
    await this.scenarios.remove({ workspaceId, bookId }, scenarioId);
  }
}
