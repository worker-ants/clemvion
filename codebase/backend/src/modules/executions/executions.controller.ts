import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
  UnprocessableEntityException,
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { WorkspaceId } from '../../common/decorators/workspace.decorator';
import { CurrentUser } from '../../common/decorators';
import type { JwtPayload } from '../../common/decorators';
import { Roles } from '../../common/guards/roles.guard';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiBody,
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
  ApiNotFoundResponse,
  ApiUnprocessableEntityResponse,
  ApiForbiddenResponse,
  ApiConflictResponse,
  ApiExcludeEndpoint,
  ApiServiceUnavailableResponse,
} from '@nestjs/swagger';
import {
  ApiOkPaginatedResponse,
  ApiOkWrappedResponse,
  ApiOkWrappedArrayResponse,
  ApiCreatedWrappedResponse,
  FORBIDDEN_NOT_A_MEMBER,
  forbiddenForRole,
  forbiddenWithService,
} from '../../common/swagger';
import { Throttle } from '@nestjs/throttler';
import { ReRunRequestDto } from './dto/re-run.dto';
import { ContinueExecutionRequestDto } from './dto/continue-execution.dto';
import { ExecutionsService } from './executions.service';
import { ExecutionEngineService } from '../execution-engine/execution-engine.service';
import {
  InvalidExecutionStateError,
  FormValidationError,
} from '../execution-engine/workflow-errors';
import { ErrorCode } from '../../nodes/core/error-codes';
import { QueryExecutionDto } from './dto/query-execution.dto';
import {
  ExecutionContinueResultDto,
  ExecutionDetailDto,
  ExecutionDto,
} from './dto/responses/execution-response.dto';

@ApiTags('Executions')
@ApiBearerAuth('access-token')
@Controller('executions')
export class ExecutionsController {
  constructor(
    private readonly executionsService: ExecutionsService,
    private readonly executionEngineService: ExecutionEngineService,
  ) {}

  @Get(':id')
  @ApiOperation({
    summary: '실행 단건 조회',
    description:
      '실행 ID로 워크플로우 실행 상세 정보와 노드별 실행 이력을 함께 반환합니다.',
  })
  @ApiParam({ name: 'id', description: '실행 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(ExecutionDetailDto, {
    description: '실행 상세 정보 (노드 실행 목록 포함)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: '해당 실행을 찾을 수 없음' })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ) {
    // W-44 — IDOR 차단. findById 는 workspace 필터를 적용하지 않으므로
    // ID 만 추측한 다른 workspace 사용자에게 상세를 회신할 수 있었다.
    //
    // `@WorkspaceId()` 가 `X-Workspace-Id` 헤더 우선 + JWT 폴백 (W-44-FU).
    // 옛 `@CurrentUser('workspaceId')` 는 JWT 만 읽어 워크스페이스 스위칭 후
    // 팀 워크스페이스의 실행 조회가 항상 404. workflows / background-runs
    // controller 와 동일한 표준 패턴으로 정렬.
    await this.executionsService.verifyOwnership(id, workspaceId);
    return this.executionsService.findById(id);
  }

  @Get('workflow/:workflowId')
  @ApiOperation({
    summary: '워크플로우별 실행 목록',
    description:
      '특정 워크플로우의 실행 이력을 페이지네이션하여 조회합니다. 상태 필터·정렬 옵션을 지원합니다.',
  })
  @ApiParam({
    name: 'workflowId',
    description: '워크플로우 UUID',
    format: 'uuid',
  })
  @ApiOkPaginatedResponse(ExecutionDto, {
    description: '실행 목록 (페이지네이션)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  async findByWorkflow(
    @Param('workflowId', ParseUUIDPipe) workflowId: string,
    @WorkspaceId() workspaceId: string,
    @Query() query: QueryExecutionDto,
  ) {
    // W-44 — IDOR 차단. workflow 가 사용자의 workspace 에 속하는지 검증한 뒤에만
    // 실행 목록을 반환한다. 일치하지 않으면 NotFound 로 ID enumeration 도 방지.
    await this.executionsService.verifyWorkflowOwnership(
      workflowId,
      workspaceId,
    );
    return this.executionsService.findByWorkflow(workflowId, query);
  }

  @Post(':id/stop')
  @Roles('editor')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '실행 중지',
    description:
      '진행 중(pending/running/waiting_for_input)인 실행과 마지막 턴을 재시도하는 실행(failed 이고 finishedAt 이 null)을 취소합니다. 입력 대기 상태인 경우 예약된 이어실행을 취소합니다.',
  })
  @ApiParam({ name: 'id', description: '실행 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(ExecutionDto, {
    description: '중지 처리된 실행 정보',
  })
  @ApiUnprocessableEntityResponse({
    description:
      'INVALID_STATE — 중지할 수 없는 상태 (완료되었거나 취소된 실행, 실패로 끝났고 마지막 턴을 재시도하는 중이 아닌 실행)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 실행을 찾을 수 없음' })
  @ApiServiceUnavailableResponse({
    description:
      'EXECUTION_ENQUEUE_FAILED — 입력 대기 중인 실행의 취소를 재개 큐에 넣지 못함(Redis 장애 등). 실행은 입력 대기 상태를 유지하므로 다시 보내면 됩니다.',
  })
  async stop(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ) {
    // CRIT #1 — IDOR 차단. 실행 소유 workspace 검증.
    await this.executionsService.verifyOwnership(id, workspaceId);
    return this.executionsService.stopWithResponse(id);
  }

  @Post(':id/continue')
  @Roles('editor')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '입력 대기 실행 이어서 진행',
    description:
      '입력 대기(waiting_for_input) 실행에 제출 값을 전달해 이어 갑니다. ' +
      '폼 노드의 폼, AI 에이전트의 render_form 폼, SOP 확인 카드 응답을 받습니다. ' +
      '버튼 클릭과 대화 메시지는 받지 않습니다. 편집자 이상 전용이며 성공은 접수만 뜻합니다.',
  })
  @ApiParam({ name: 'id', description: '실행 UUID', format: 'uuid' })
  // 본문 스키마는 `@ApiBody` 로만 — DTO 로 타입하면 전역 파이프가 진입해 여분 키가 400 이 된다(`ContinueExecutionRequestDto` 머리 주석).
  @ApiBody({ type: ContinueExecutionRequestDto, required: false })
  @ApiOkWrappedResponse(ExecutionContinueResultDto, {
    description: '이어실행 요청 접수',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 실행을 찾을 수 없음' })
  @ApiBadRequestResponse({
    description:
      'VALIDATION_ERROR (폼 노드의 필드 검증 실패 또는 SOP 확인 카드 응답의 형식 오류 — ' +
      'details[{field,message,code:INVALID_FIELD}], 첫 오류만). 입력 대기는 유지되어 다시 보낼 수 있습니다.',
  })
  @ApiUnprocessableEntityResponse({
    description:
      'INVALID_STATE (실행이 입력 대기(waiting_for_input) 상태가 아니거나, 버튼 대기처럼 폼 제출을 받지 않는 대기)',
  })
  @ApiServiceUnavailableResponse({
    description:
      'EXECUTION_ENQUEUE_FAILED (재개 메시지를 큐에 넣지 못함). 입력 대기는 유지되어 같은 본문을 다시 보낼 수 있습니다.',
  })
  async continueExecution(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @Body() body?: { formData?: unknown },
  ) {
    // CRIT #1 — IDOR 차단.
    await this.executionsService.verifyOwnership(id, workspaceId);
    // spec §7.5.1 — publisher 측 사전 검증 실패는 동기 422 INVALID_STATE 로 surface.
    // WS gateway 의 INVALID_EXECUTION_STATE 와 동일 의미, REST 진입점은 422.
    let queued: boolean;
    try {
      ({ queued } = await this.executionEngineService.continueExecution(
        id,
        body?.formData,
      ));
    } catch (err: unknown) {
      if (err instanceof InvalidExecutionStateError) {
        throw new UnprocessableEntityException({
          error: { code: 'INVALID_STATE', message: err.message },
        });
      }
      // form §4·§6.2 — field 검증 실패는 400 VALIDATION_ERROR + details[] (재제출 가능,
      // waiting 유지). publisher 가 publish 전 throw.
      if (err instanceof FormValidationError) {
        throw new BadRequestException({
          error: {
            code: ErrorCode.VALIDATION_ERROR,
            message: err.message,
            details: err.toHttpDetails(),
          },
        });
      }
      throw err;
    }
    // CLE-EXEC-WORKER-ACK 「발행 결과와 ack 에러 표면」 — 큐에 넣지 못했으면 실행은 입력 대기 그대로다. 성공으로 답하면
    // 제출이 사라진 것을 호출자가 모른다. 조건과 할 일이 REST 중지(`ExecutionsService.stop`)와 같아 같은 코드를 쓴다.
    if (!queued) {
      throw new ServiceUnavailableException({
        code: ErrorCode.EXECUTION_ENQUEUE_FAILED,
        message:
          'Continuation could not be queued (continuation bus unavailable). Please retry.',
      });
    }
    return { success: true };
  }

  /**
   * **e2e 전용 backdoor — 프로덕션 표면 아님.** §7.1/§7.5 case B 크래시/재시작
   * re-drive 는 부팅 시(onApplicationBootstrap)에만 트리거된다. in-network e2e 러너는
   * backend 를 재시작할 수 없어 이 경로를 HTTP 로 검증할 수 없으므로, test 환경에서만
   * on-demand 스캔을 트리거한다. (운영용 on-demand trigger 는 PR4 관측성 트랙에서 별도
   * 검토 — 그때 route/scope 인가를 정식 설계한다.)
   *
   * **다층 방어 (ai-review security/api_contract W)**: (1) `NODE_ENV==='test'` **그리고**
   * (2) 명시 플래그 `E2E_TEST_HOOKS==='1'` 둘 다일 때만 동작 — 단일 env 오설정으로는
   * 활성화되지 않는다(프로덕션 이미지는 `NODE_ENV=production`, 플래그 미설정). 어느 하나라도
   * 아니면 404 로 라우트 부재처럼 취급. (3) `@Roles('owner')` 로 게이트가 뚫려도 임의
   * 인증 사용자가 아니라 워크스페이스 owner 만 트리거 가능(인가 이중화). recoverStuck
   * Executions 는 전역 스캔이나 재구동은 idempotent(re-claim affected 가드)라 부작용 제한적.
   */
  @Post('_test/recover-stuck-executions')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles('owner')
  @ApiExcludeEndpoint()
  @ApiForbiddenResponse({ description: forbiddenForRole('owner') })
  async triggerStuckRecoveryForTest() {
    if (process.env.NODE_ENV !== 'test' || process.env.E2E_TEST_HOOKS !== '1') {
      throw new NotFoundException();
    }
    await this.executionEngineService.runStuckRecoveryScan();
    return { success: true };
  }

  /**
   * **e2e 전용 backdoor (PR4) — 프로덕션 표면 아님.** BullMQ stalled 자동 재배달은 실
   * 워커 크래시 타이밍이 있어야 발생하므로 in-network e2e 러너가 HTTP 로 재현할 수 없다.
   * 본 훅은 stalled 재배달을 시뮬레이션한다 — 크래시로 RUNNING 잔류한 execution 에 대해
   * `runExecutionFromQueue`(BullMQ processor 진입점)를 직접 호출해 그 **RUNNING 분기
   * (§7.5 case B 재구동)**를 구동한다. 게이팅은 `_test/recover-stuck-executions` 와 동일
   * (NODE_ENV==='test' && E2E_TEST_HOOKS==='1' + @Roles('owner')).
   */
  @Post(':id/_test/simulate-execution-run-redelivery')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles('owner')
  @ApiExcludeEndpoint()
  @ApiForbiddenResponse({ description: forbiddenForRole('owner') })
  async simulateExecutionRunRedeliveryForTest(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ) {
    if (process.env.NODE_ENV !== 'test' || process.env.E2E_TEST_HOOKS !== '1') {
      throw new NotFoundException();
    }
    // `:id` 라우트 방어 관례 — 같은 컨트롤러의 다른 `:id` 엔드포인트와 동일하게
    // workspace 소유권을 검증한다(@Roles('owner') 는 요청자의 워크스페이스 owner
    // 여부만 보고 id 의 소속은 보지 않음 — cross-workspace 접근 차단).
    await this.executionsService.verifyOwnership(id, workspaceId);
    await this.executionEngineService.runExecutionFromQueue(id, {});
    return { success: true };
  }

  @Post(':id/re-run')
  @HttpCode(HttpStatus.CREATED)
  @Roles('editor')
  // Rate limit — 사용자당 분당 10회 (spec §12). UserThrottlerGuard 가 user.sub
  // 로 키를 만들어 사용자 단위로 카운트한다 (429 TOO_MANY_REQUESTS).
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  // 근거: [재실행 「POST /api/executions/:id/re-run」](CLE-EXEC-RERUN-API#post-apiexecutionsidre-run)
  @ApiOperation({
    summary: '실행 재실행 (Re-run)',
    description:
      '원본 실행을 기반으로 새 Execution 을 시작합니다 (현재 시점 워크플로 정의 사용). 입력은 원본 그대로 또는 inputOverride 로 대체 가능.',
  })
  @ApiParam({ name: 'id', description: '원본 실행 UUID', format: 'uuid' })
  @ApiCreatedWrappedResponse(ExecutionDetailDto, {
    description: '새로 생성된 실행 (reRunOf / chainId / dryRun 포함)',
  })
  @ApiBadRequestResponse({
    description: 'INVALID_TRIGGER_PARAMETERS / RERUN_DRY_RUN_NOT_APPLICABLE',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({
    description: forbiddenWithService(
      forbiddenForRole('editor'),
      '타인 실행이고 Owner·Admin 아님(RR-PL-06 · RERUN_PERMISSION_DENIED — 서비스 판정)',
    ),
  })
  @ApiNotFoundResponse({
    description: 'RERUN_EXECUTION_NOT_FOUND / RERUN_WORKFLOW_DELETED',
  })
  @ApiConflictResponse({
    description: 'RERUN_CHAIN_DEPTH_EXCEEDED (깊이 32 초과)',
  })
  async reRun(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: ReRunRequestDto,
  ) {
    return this.executionsService.reRun(id, workspaceId, user, dto);
  }

  @Get(':id/chain')
  // 근거: [재실행 「GET /api/executions/:id/chain」](CLE-EXEC-RERUN-API#get-apiexecutionsidchain)
  @ApiOperation({
    summary: '실행 chain 조회',
    description:
      '같은 re-run chain 의 모든 실행을 started_at ASC 로 반환합니다 (chain badge / View chain).',
  })
  @ApiParam({ name: 'id', description: '실행 UUID', format: 'uuid' })
  @ApiOkWrappedArrayResponse(ExecutionDto, {
    description: 'chain 내 실행 목록 (nodeExecutions 생략)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  // `@Roles` 를 붙이지 않는다. 실행 상세 조회처럼 Viewer 를 포함한 멤버가 모두
  // 조회한다. 재실행(RR-PL-06, Editor 이상)은 위 reRun 라우트만 막는다.
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: 'RERUN_EXECUTION_NOT_FOUND' })
  async getChain(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ) {
    return this.executionsService.getChain(id, workspaceId);
  }
}
