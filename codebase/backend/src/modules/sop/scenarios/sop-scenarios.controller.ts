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
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { CurrentUser, WorkspaceId } from '../../../common/decorators';
import { Roles } from '../../../common/guards/roles.guard';
import {
  ApiAcceptedWrappedResponse,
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
import {
  SopScenarioResultDto,
  SopScenarioRunDto,
} from './dto/responses/sop-scenario-run-response.dto';
import { StartSopScenarioRunDto } from './dto/start-sop-scenario-run.dto';
import { UpdateSopScenarioDto } from './dto/update-sop-scenario.dto';
import { SopScenarioRunService } from './sop-scenario-run.service';
import {
  SOP_SCENARIO_LIMIT,
  SOP_SCENARIO_RUN_LIMITS,
} from './sop-scenario.types';
import { SopScenariosService } from './sop-scenarios.service';

const UNAUTHORIZED = '인증 실패 또는 토큰 만료';
const BOOK_NOT_FOUND =
  '절차집이 없음(RESOURCE_NOT_FOUND). 다른 워크스페이스의 절차집도 404 다';
const SCENARIO_NOT_FOUND =
  '절차집이나 시나리오가 없음(RESOURCE_NOT_FOUND). 다른 절차집의 시나리오도 404 다';
const RUN_NOT_FOUND =
  '절차집이나 시나리오 실행이 없음(RESOURCE_NOT_FOUND). 다른 절차집의 시나리오 실행도 404 다';
const DEFINITION_INVALID =
  '이름이나 시나리오 정의의 형식 · 상한이 틀림(VALIDATION_ERROR). 틀린 위치를 details 에 싣는다';

// 근거: NERV `CLE-SOP-SCENARIO` 「API」 · 「권한과 워크스페이스 경계」.
/**
 * 절차집 시나리오를 저장하고 돌리는 API.
 *
 * 조회는 워크스페이스 멤버 전체, 만들기 · 고치기 · 지우기 · 돌리기 · 취소는 Editor 이상이다.
 */
@ApiTags('Procedure Books')
@ApiBearerAuth('access-token')
@Controller('procedure-books')
export class SopScenariosController {
  constructor(
    private readonly scenarios: SopScenariosService,
    private readonly runs: SopScenarioRunService,
  ) {}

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
    summary: '절차집 시나리오 만들기',
    description: `시나리오를 revision 1 로 만든다. 절차집마다 ${SOP_SCENARIO_LIMIT}개까지 만들 수 있다. 만들기만 하고 돌리지는 않는다.`,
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
    summary: '절차집 시나리오 조회',
    description:
      '시나리오 정의와 최근 결과의 요약을 돌려준다. 결과는 새것부터 싣고 턴별 내용은 시나리오 결과 조회로 읽는다.',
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
    summary: '절차집 시나리오 고치기',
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
    summary: '절차집 시나리오 지우기',
    description:
      '시나리오와 그 결과를 함께 지운다. 되돌릴 수 없다. 돌리는 중인 시나리오를 지우면 그 시나리오의 결과는 남지 않는다.',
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

  @Post(':id/scenario-runs')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles('editor')
  @ApiOperation({
    summary: '절차집 시나리오 돌리기',
    description:
      '저장된 초안이나 승인 버전으로 시나리오를 돌린다. 큐에 넣고 바로 답하므로 진행은 시나리오 실행 조회로 읽는다. 모델은 실제로 부르고 도구는 부르지 않는다. 시나리오에 적은 도구 값을 쓴다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiAcceptedWrappedResponse(SopScenarioRunDto, {
    description: '큐에 넣은 시나리오 실행',
  })
  @ApiBadRequestResponse({
    description: `요청 형식 · 시나리오 수(${SOP_SCENARIO_RUN_LIMITS.scenarios}개) · 턴 수(${SOP_SCENARIO_RUN_LIMITS.turns}개)가 틀림(VALIDATION_ERROR), 기본 채팅 모델 설정이 없음(MODEL_CONFIG_DEFAULT_MISSING)`,
  })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({
    description:
      '절차집 · 버전 · 시나리오가 없음(RESOURCE_NOT_FOUND), 채팅 모델 설정이나 초안 임베딩에 쓸 기본 임베딩 설정이 없음(MODEL_CONFIG_NOT_FOUND)',
  })
  @ApiConflictResponse({
    description:
      '초안이 바뀜(PROCEDURE_BOOK_REVISION_CONFLICT). 워크스페이스에 끝나지 않은 시나리오 실행이 있음(SOP_SCENARIO_RUN_IN_PROGRESS, details.runId · details.procedureBookId)',
  })
  @ApiUnprocessableEntityResponse({
    description:
      '초안에 승인 검증 오류가 있음(PROCEDURE_BOOK_CHECK_FAILED). details.check 에 검증 결과를 싣는다',
  })
  @ApiServiceUnavailableResponse({
    description:
      '큐에 넣지 못함(SERVICE_UNAVAILABLE). 만든 것은 없고 다시 보낼 수 있다',
  })
  async startRun(
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Param('id', ParseUUIDPipe) bookId: string,
    @Body() dto: StartSopScenarioRunDto,
  ): Promise<SopScenarioRunDto> {
    return this.runs.start({ workspaceId, bookId }, userId, dto);
  }

  @Get(':id/scenario-runs/:runId')
  @ApiOperation({
    summary: '시나리오 실행 조회',
    description:
      '상태와 시나리오별 진행, 지금까지 쓴 토큰을 돌려준다. 서버가 내려가 멈춘 시나리오 실행은 이때 failed 로 바꾼다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiParam({
    name: 'runId',
    description: '시나리오 실행 UUID',
    format: 'uuid',
  })
  @ApiOkWrappedResponse(SopScenarioRunDto, { description: '시나리오 실행' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: RUN_NOT_FOUND })
  async getRun(
    @WorkspaceId() workspaceId: string,
    @Param('id', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
  ): Promise<SopScenarioRunDto> {
    return this.runs.get({ workspaceId, bookId }, runId);
  }

  @Post(':id/scenario-runs/:runId/cancel')
  @HttpCode(HttpStatus.OK)
  @Roles('editor')
  @ApiOperation({
    summary: '시나리오 실행 취소',
    description:
      '시작하지 않았으면 바로 취소하고 도는 중이면 취소를 요청한다(cancelRequested). 요청한 뒤에는 completed 로 끝나지 않는다(cancelled, 그 사이 실패하면 failed). 이미 끝난 턴의 결과는 남는다. 끝난 시나리오 실행은 그대로 돌려준다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiParam({
    name: 'runId',
    description: '시나리오 실행 UUID',
    format: 'uuid',
  })
  @ApiOkWrappedResponse(SopScenarioRunDto, { description: '시나리오 실행' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: RUN_NOT_FOUND })
  async cancelRun(
    @WorkspaceId() workspaceId: string,
    @Param('id', ParseUUIDPipe) bookId: string,
    @Param('runId', ParseUUIDPipe) runId: string,
  ): Promise<SopScenarioRunDto> {
    return this.runs.cancel({ workspaceId, bookId }, runId);
  }

  @Get(':id/scenario-results/:resultId')
  @ApiOperation({
    summary: '시나리오 결과 조회',
    description:
      '결과 한 건의 턴별 회신, 도구 호출, 기대와 다른 항목을 돌려준다. 자격 증명은 가린다.',
  })
  @ApiParam({ name: 'id', description: '절차집 UUID', format: 'uuid' })
  @ApiParam({ name: 'resultId', description: '결과 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(SopScenarioResultDto, { description: '시나리오 결과' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({
    description:
      '절차집이나 결과가 없음(RESOURCE_NOT_FOUND). 시나리오마다 최근 결과만 남긴다',
  })
  async getResult(
    @WorkspaceId() workspaceId: string,
    @Param('id', ParseUUIDPipe) bookId: string,
    @Param('resultId', ParseUUIDPipe) resultId: string,
  ): Promise<SopScenarioResultDto> {
    return this.runs.getResult({ workspaceId, bookId }, resultId);
  }
}
