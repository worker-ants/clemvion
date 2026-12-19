import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  HttpCode,
  HttpStatus,
  ParseUUIDPipe,
  ServiceUnavailableException,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { BadRequestException, Logger } from '@nestjs/common';
import { Roles } from '../../common/guards/roles.guard';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiNoContentResponse,
  ApiBadRequestResponse,
  ApiBody,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiConflictResponse,
  ApiResponse,
} from '@nestjs/swagger';
import {
  ApiAcceptedWrappedResponse,
  ApiCreatedWrappedResponse,
  ApiOkPaginatedResponse,
  ApiOkWrappedResponse,
  FORBIDDEN_NOT_A_MEMBER,
  forbiddenForRole,
} from '../../common/swagger';
import { Node } from '../nodes/entities/node.entity';
import { Execution } from '../executions/entities/execution.entity';
import { WorkflowsService } from './workflows.service';
import { ExecutionEngineService } from '../execution-engine/execution-engine.service';
import { ShutdownStateService } from '../execution-engine/shutdown/shutdown-state.service';
import { loadTriggerParameterSchema } from '../execution-engine/utils/load-trigger-parameter-schema';
import { resolveTriggerParametersRejectingMasked } from '../execution-engine/utils/reject-masked-resubmission';
import {
  TriggerParameterValidationException,
  toTriggerParameterErrorDetails,
} from '../execution-engine/types/trigger-parameter.types';
import { CreateWorkflowDto } from './dto/create-workflow.dto';
import { UpdateWorkflowDto } from './dto/update-workflow.dto';
import { QueryWorkflowDto } from './dto/query-workflow.dto';
import { SaveCanvasDto } from './dto/save-canvas.dto';
import { ImportWorkflowDto } from './dto/import-workflow.dto';
import { ExecuteNodeDto } from './dto/execute-node.dto';
import { ExecuteWorkflowDto } from './dto/execute-workflow.dto';
import {
  CanvasSaveResultDto,
  DuplicateWorkflowResultDto,
  ExecuteAcceptedDto,
  ExportWorkflowDto,
  GraphWarningsResponseDto,
  ImportWorkflowResultDto,
  RestoreVersionResultDto,
  WorkflowDto,
} from './dto/responses/workflow-response.dto';
import { CurrentUser, WorkspaceId } from '../../common/decorators';
import type { JwtPayload } from '../../common/decorators';
import { withoutIdentityKey } from '../../nodes/core/trigger-identity';

@ApiTags('Workflows')
@ApiBearerAuth('access-token')
@Controller('workflows')
export class WorkflowsController {
  private readonly logger = new Logger(WorkflowsController.name);

  constructor(
    private readonly workflowsService: WorkflowsService,
    private readonly executionEngineService: ExecutionEngineService,
    private readonly shutdownState: ShutdownStateService,
    @InjectRepository(Node)
    private readonly nodeRepository: Repository<Node>,
    @InjectRepository(Execution)
    private readonly executionRepository: Repository<Execution>,
  ) {}

  @Get()
  @ApiOperation({
    summary: '워크플로우 목록 조회',
    description:
      '현재 워크스페이스의 워크플로우 목록을 페이지네이션/검색/태그/폴더/소유 필터로 조회합니다. `ownership` 은 팀 워크스페이스에서만 의미가 있고, 개인 워크스페이스에서는 서버가 무시합니다.',
  })
  @ApiOkPaginatedResponse(WorkflowDto, {
    description: '워크플로우 목록 (페이지네이션 포함)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  async findAll(
    @CurrentUser() user: JwtPayload,
    @WorkspaceId() workspaceId: string,
    @Query() query: QueryWorkflowDto,
  ) {
    return this.workflowsService.findAll(workspaceId, query, user.sub);
  }

  @Get(':id')
  @ApiOperation({
    summary: '워크플로우 단건 조회',
    description:
      '현재 워크스페이스에 속한 워크플로우의 상세 정보를 반환합니다.',
  })
  @ApiParam({ name: 'id', description: '워크플로우 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(WorkflowDto, { description: '워크플로우 상세' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: '해당 워크플로우를 찾을 수 없음' })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ) {
    return this.workflowsService.findById(id, workspaceId);
  }

  @Get(':id/graph-warnings')
  @Roles('viewer')
  // 근거: [그래프 경고 규칙](CLE-WF-WARN)
  @ApiOperation({
    summary: '워크플로우 graph-level warnings 평가',
    description:
      'NodeComponentMetadata 의 graphWarningRules (cross-node) 를 워크플로우 nodes/edges 전체에 대해 평가해 위반 목록을 반환합니다. severity `error` 가 하나라도 있으면 frontend canvas 가 저장 버튼을 disable 하고, `warning` 은 노란 배지로 표시합니다. 백엔드 전용 규칙(AI 에이전트 도구 예산, SOP 에이전트)의 결과도 함께 싣습니다.',
  })
  @ApiParam({ name: 'id', description: '워크플로우 UUID', format: 'uuid' })
  @ApiResponse({
    status: 200,
    description: 'graphWarningRules 평가 결과 (results + summary)',
    type: GraphWarningsResponseDto,
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('viewer') })
  @ApiNotFoundResponse({ description: '해당 워크플로우를 찾을 수 없음' })
  async graphWarnings(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ) {
    // SUMMARY#1/2 — Repository 직접 접근 제거. 서비스 메서드로 위임해 레이어 책임 분리.
    await this.workflowsService.findById(id, workspaceId);
    // workspaceId 는 백엔드 전용 규칙의 평가기가 테넌트 경계 안에서 조회하는 데 필요하다(CLE-WF-WARN).
    return this.workflowsService.getGraphWarnings(id, workspaceId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles('editor')
  @ApiOperation({
    summary: '워크플로우 생성',
    description:
      '새로운 워크플로우를 생성하고, 초기 시작 지점으로 Manual Trigger 노드를 함께 생성합니다.',
  })
  @ApiCreatedWrappedResponse(WorkflowDto, {
    description: '생성된 워크플로우 정보',
  })
  @ApiBadRequestResponse({ description: '입력값 검증 실패' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  async create(
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateWorkflowDto,
  ) {
    return this.workflowsService.create(workspaceId, user.sub, dto);
  }

  @Patch(':id')
  @Roles('editor')
  @ApiOperation({
    summary: '워크플로우 정보 수정',
    description:
      '워크플로우의 이름·설명·태그·활성여부·폴더·설정을 부분 수정합니다.',
  })
  @ApiParam({ name: 'id', description: '워크플로우 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(WorkflowDto, {
    description: '수정된 워크플로우 정보',
  })
  @ApiBadRequestResponse({ description: '입력값 검증 실패' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 워크플로우를 찾을 수 없음' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @Body() dto: UpdateWorkflowDto,
    @CurrentUser('sub') userId: string,
  ) {
    return this.workflowsService.update(id, workspaceId, dto, userId);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles('editor')
  @ApiOperation({
    summary: '워크플로우 삭제',
    description:
      '워크플로우를 영구 삭제합니다. 관련 노드·엣지·버전 이력도 함께 제거됩니다.',
  })
  @ApiParam({ name: 'id', description: '워크플로우 UUID', format: 'uuid' })
  @ApiNoContentResponse({ description: '삭제 완료' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 워크플로우를 찾을 수 없음' })
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
  ) {
    await this.workflowsService.remove(id, workspaceId, userId);
  }

  @Post(':id/duplicate')
  @HttpCode(HttpStatus.CREATED)
  @Roles('editor')
  @ApiOperation({
    summary: '워크플로우 복제',
    description:
      '노드·엣지를 새 UUID 로 복사해 비활성 "(Copy)" 사본을 만듭니다. 버전 이력·트리거·테스트 데이터셋·실행 이력은 복제하지 않고 사본은 버전 1 로 시작합니다. 쓸 수 없는 통합 참조는 비우고 `data.clearedIntegrationRefs` 로 알립니다.',
  })
  @ApiParam({ name: 'id', description: '원본 워크플로우 UUID', format: 'uuid' })
  @ApiCreatedWrappedResponse(DuplicateWorkflowResultDto, {
    description: '복제된 워크플로우 정보와 비운 통합 참조',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '원본 워크플로우를 찾을 수 없음' })
  async duplicate(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.workflowsService.duplicate(id, workspaceId, user.sub);
  }

  @Post(':id/execute')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles('editor')
  @ApiOperation({
    summary: '워크플로우 수동 실행',
    description:
      '워크플로우를 수동으로 실행 큐에 등록합니다. 트리거 파라미터는 노드 스키마에 따라 검증됩니다.',
  })
  @ApiParam({ name: 'id', description: '워크플로우 UUID', format: 'uuid' })
  // 본문 스키마는 `@ApiBody` 로만 선언하고 `@Body()` 파라미터는 인라인 타입을 유지한다 —
  // 파라미터 타입을 DTO 로 바꾸면 전역 파이프가 진입해 `forbidNonWhitelisted` 가 켜지고
  // 여분 키를 보내던 클라이언트가 400 으로 깨진다. 근거: `ExecuteWorkflowDto` docstring.
  @ApiBody({ type: ExecuteWorkflowDto, required: false })
  @ApiAcceptedWrappedResponse(ExecuteAcceptedDto, {
    description: '실행 큐 등록 완료 (비동기 실행)',
  })
  @ApiBadRequestResponse({ description: '트리거 파라미터 검증 실패' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 워크플로우를 찾을 수 없음' })
  // W-14 fix (SUMMARY#W-14): Graceful Shutdown gate 의 503 응답 문서화.
  @ApiResponse({
    status: 503,
    description: '서버 종료 중 — Retry-After 헤더 초 단위 대기 후 재시도',
    schema: {
      example: {
        statusCode: 503,
        code: 'SERVER_SHUTTING_DOWN',
        message: 'Service temporarily unavailable. Please retry.',
      },
    },
  })
  async execute(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    @Res({ passthrough: true }) res: Response,
    @Body()
    body?: {
      input?: Record<string, unknown>;
      parameterValues?: Record<string, unknown>;
    },
  ) {
    // workflow-resumable-execution Phase 1.2 — Graceful Shutdown gate.
    // SoT: spec/5-system/4-execution-engine.md §11. SIGTERM 수신 후에는 신규
    // Execution 시작을 503 으로 거부해 LB drain 동안 다른 인스턴스로 라우팅.
    if (this.shutdownState.isShuttingDown) {
      res.setHeader('Retry-After', String(this.shutdownState.retryAfterSec));
      // W-3 fix (SUMMARY#W-3): 내부 운영 상태("Server is shutting down...")
      // 대신 중립 메시지 사용. code 는 클라이언트 분기용으로 유지.
      throw new ServiceUnavailableException({
        code: 'SERVER_SHUTTING_DOWN',
        message: 'Service temporarily unavailable. Please retry.',
      });
    }

    // Verify workflow belongs to workspace
    await this.workflowsService.findById(id, workspaceId);

    // Resolve trigger parameters against the workflow's trigger node schema.
    // Accepts `parameterValues` (preferred) or `input.parameters` for
    // back-compat with older clients.
    const rawValues =
      body?.parameterValues ??
      (body?.input && typeof body.input === 'object' && body.input !== null
        ? (body.input.parameters as Record<string, unknown> | undefined)
        : undefined) ??
      {};

    const schema = await loadTriggerParameterSchema(
      this.nodeRepository,
      id,
      workspaceId,
      this.logger,
    );
    let parameters: Record<string, unknown>;
    try {
      // 마스킹된 값이 그대로 재제출됐는가 — 프런트 가드(EIA §R17)의 서버측 2층.
      // 이 엔드포인트는 재제출 전용이 아니라 Manual 실행 전체의 진입점이고 출처를 구분할
      // 플래그가 없다 — 마커 세 문자열은 Manual 파라미터의 예약어다(프런트도 동일 규칙).
      parameters = resolveTriggerParametersRejectingMasked(schema, rawValues);
    } catch (err) {
      if (err instanceof TriggerParameterValidationException) {
        // `errors` 가 아니라 `details` 다 — `GlobalExceptionFilter` 는 `details` 만
        // 읽으므로 필드별 내역이 공식 봉투의 `error.details[]` 에 실린다(webhook 경로와
        // 동일 형태, spec manual-trigger §6). 항목 코드는 UPPER_SNAKE_CASE.
        throw new BadRequestException({
          code: 'INVALID_TRIGGER_PARAMETERS',
          message: 'Invalid trigger parameters',
          details: toTriggerParameterErrorDetails(err.errors),
        });
      }
      throw err;
    }

    // Stamp the trigger-source marker so the Manual Trigger handler can
    // record `meta.source: 'manual'` deterministically (CONVENTIONS
    // Principle 2). The marker is stripped by the handler before the
    // structured output is exposed to expression resolvers.
    // 최상위 `identity` 는 웹채팅 시작 검증만 채운다. 수동 실행 입력으로는 넣을 수 없다
    // ([웹채팅 고객 식별 「트리거 출력 identity」](CLE-WEBCHAT-IDENTITY#트리거-출력-identity)).
    const executionInput = {
      ...withoutIdentityKey(body?.input ?? {}),
      __triggerSource: 'manual' as const,
      parameters,
    };
    const executionId = await this.executionEngineService.execute(
      id,
      executionInput,
      { executedBy: user.sub, workspaceId },
    );
    return { executionId };
  }

  @Post(':id/nodes/:nodeId/execute')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles('editor')
  // 근거: [에디터 실행과 디버깅 「단일 노드 실행」](CLE-EXEC-RUN-START#단일-노드-실행)
  @ApiOperation({
    summary: '단일 노드 실행',
    description:
      '대상 노드 1개만 실행 큐에 등록한다(downstream 미진행 — Run-from-Selected 와 구분). 입력은 previousExecutionId 의 상류 노드 출력을 자동 주입하며 미지정 시 body.input(수동 입력)으로 대체한다. 결과는 GET /api/executions/:id 로 조회한다.',
  })
  @ApiParam({ name: 'id', description: '워크플로우 UUID', format: 'uuid' })
  @ApiParam({ name: 'nodeId', description: '대상 노드 UUID', format: 'uuid' })
  @ApiAcceptedWrappedResponse(ExecuteAcceptedDto, {
    description: '단일 노드 실행 큐 등록 완료 (비동기 실행)',
  })
  @ApiBadRequestResponse({
    description:
      '대상 노드가 워크플로우에 없거나 previousExecutionId 가 유효하지 않음',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 워크플로우를 찾을 수 없음' })
  @ApiResponse({
    status: 503,
    description: '서버 종료 중 — Retry-After 헤더 초 단위 대기 후 재시도',
    schema: {
      example: {
        statusCode: 503,
        code: 'SERVER_SHUTTING_DOWN',
        message: 'Service temporarily unavailable. Please retry.',
      },
    },
  })
  async executeNode(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('nodeId', ParseUUIDPipe) nodeId: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    @Res({ passthrough: true }) res: Response,
    @Body() body?: ExecuteNodeDto,
  ) {
    // Graceful Shutdown gate (execute 와 동일 — spec/5-system/4-execution-engine.md §11).
    if (this.shutdownState.isShuttingDown) {
      res.setHeader('Retry-After', String(this.shutdownState.retryAfterSec));
      throw new ServiceUnavailableException({
        code: 'SERVER_SHUTTING_DOWN',
        message: 'Service temporarily unavailable. Please retry.',
      });
    }

    // Verify workflow belongs to workspace (404 if not).
    await this.workflowsService.findById(id, workspaceId);

    // 대상 노드가 이 워크플로우에 속하는지 검증 (workflow 스코핑으로 IDOR 방지).
    const node = await this.nodeRepository.findOneBy({
      id: nodeId,
      workflowId: id,
    });
    if (!node) {
      throw new BadRequestException({
        code: 'NODE_NOT_IN_WORKFLOW',
        message: '대상 노드가 해당 워크플로우에 존재하지 않습니다.',
      });
    }

    // previousExecutionId(있으면)가 같은 워크플로우의 실행인지 검증 — 타 워크플로우
    // 실행의 노드 출력을 seed 출처로 지정하는 것을 차단.
    if (body?.previousExecutionId) {
      const prev = await this.executionRepository.findOneBy({
        id: body.previousExecutionId,
        workflowId: id,
      });
      if (!prev) {
        throw new BadRequestException({
          code: 'PREVIOUS_EXECUTION_NOT_FOUND',
          message:
            'previousExecutionId 가 해당 워크플로우의 실행이 아니거나 존재하지 않습니다.',
        });
      }
    }

    // 최상위 `identity` 는 웹채팅 시작 검증만 채운다(워크플로우 실행과 같다).
    const executionInput = {
      ...withoutIdentityKey(body?.input ?? {}),
      __triggerSource: 'manual' as const,
    };
    const executionId = await this.executionEngineService.execute(
      id,
      executionInput,
      {
        executedBy: user.sub,
        workspaceId,
        singleNodeId: nodeId,
        previousExecutionId: body?.previousExecutionId,
      },
    );
    return { executionId };
  }

  @Post(':id/save')
  @Roles('editor')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '캔버스 저장',
    description:
      '캔버스의 노드/엣지 전체 상태를 서버와 동기화합니다. 제출되지 않은 노드는 삭제되고 엣지는 전부 교체되며, Manual Trigger는 정확히 하나 존재해야 합니다. 저장한 뒤 판정한 백엔드 전용 그래프 경고(SOP 에이전트 규칙)를 `data.graphWarnings` 로 알리며, 이 경고는 저장을 막지 않습니다.',
  })
  @ApiParam({ name: 'id', description: '워크플로우 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(CanvasSaveResultDto, {
    description: '캔버스 저장 결과 (워크플로우/노드/엣지)',
  })
  @ApiBadRequestResponse({
    description:
      'Manual Trigger 누락/중복, 입력값 검증 실패, 새로 넣거나 바꾼 통합 참조를 쓸 수 없음 또는 워크플로우 호출 노드의 identity 입력 매핑 이름(이미 저장된 것도 거부)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 워크플로우를 찾을 수 없음' })
  @ApiConflictResponse({ description: '노드 라벨 중복' })
  async saveCanvas(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: SaveCanvasDto,
  ) {
    return this.workflowsService.saveCanvas(id, workspaceId, user.sub, dto);
  }

  @Post(':id/versions/:versionId/restore')
  @HttpCode(HttpStatus.OK)
  @Roles('editor')
  @ApiOperation({
    summary: '워크플로우 버전 복원',
    description:
      '지정한 버전의 스냅샷으로 현재 워크플로우를 덮어쓰고 새 버전으로 기록합니다. 쓸 수 없는 통합 참조는 비우고 `data.clearedIntegrationRefs` 로 알립니다. 복원한 뒤 판정한 백엔드 전용 그래프 경고(SOP 에이전트 규칙)를 `data.graphWarnings` 로 알리며, 이 경고는 복원을 막지 않습니다.',
  })
  @ApiParam({ name: 'id', description: '워크플로우 UUID', format: 'uuid' })
  @ApiParam({ name: 'versionId', description: '버전 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(RestoreVersionResultDto, {
    description: '복원 결과 (워크플로우/노드/엣지)와 비운 통합 참조',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '워크플로우 또는 버전을 찾을 수 없음' })
  @ApiConflictResponse({ description: '스냅샷 노드 라벨 충돌' })
  async restoreVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.workflowsService.restoreVersion(
      id,
      workspaceId,
      versionId,
      user.sub,
    );
  }

  @Get(':id/export')
  @ApiOperation({
    summary: '워크플로우 내보내기',
    description:
      '노드/엣지를 포함한 워크플로우 정의를 JSON 형태로 내보냅니다. 노드 참조는 인덱스로 치환되어 가져오기(import) 시 재사용 가능합니다.',
  })
  @ApiParam({ name: 'id', description: '워크플로우 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(ExportWorkflowDto, {
    description: '내보내기 JSON 객체',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: '해당 워크플로우를 찾을 수 없음' })
  async exportWorkflow(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ) {
    return this.workflowsService.exportWorkflow(id, workspaceId);
  }

  @Post('import')
  @Roles('editor')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: '워크플로우 가져오기',
    description:
      '내보내기 JSON 포맷을 그대로 받아 새 워크플로우·노드·엣지를 생성합니다. 노드 라벨은 페이로드 내에서 유일해야 합니다. 요청자가 쓸 수 없는 통합 참조(없는 통합, 남의 개인 통합)는 비우고 `data.clearedIntegrationRefs` 로 알립니다.',
  })
  @ApiCreatedWrappedResponse(ImportWorkflowResultDto, {
    description: '생성된 워크플로우 정보와 비운 통합 참조',
  })
  @ApiBadRequestResponse({
    description:
      '입력값 검증 실패 또는 워크플로우 호출 노드의 identity 입력 매핑 이름',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiConflictResponse({ description: '페이로드 내 노드 라벨 중복' })
  async importWorkflow(
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: ImportWorkflowDto,
  ) {
    return this.workflowsService.importWorkflow(workspaceId, user.sub, dto);
  }
}
