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
  BadRequestException,
} from '@nestjs/common';
import { Roles } from '../../common/guards/roles.guard';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiBody,
  ApiNoContentResponse,
  ApiBadRequestResponse,
  ApiBadGatewayResponse,
  ApiConflictResponse,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
} from '@nestjs/swagger';
import {
  ApiCreatedWrappedResponse,
  ApiOkPaginatedResponse,
  ApiOkWrappedArrayResponse,
  ApiOkWrappedResponse,
  FORBIDDEN_NOT_A_MEMBER,
  forbiddenForRole,
} from '../../common/swagger';
import { TriggersService } from './triggers.service';
import { CreateTriggerDto } from './dto/create-trigger.dto';
import { UpdateTriggerDto } from './dto/update-trigger.dto';
import {
  RAW_CONFIG_REJECTION_FIELD_NOTE,
  RAW_CONFIG_REJECTION_SUMMARY,
} from './trigger-config-internal-fields';
import { CurrentUser, WorkspaceId } from '../../common/decorators';
import { QueryTriggerDto } from './dto/query-trigger.dto';
import { ChatChannelRotateBotTokenDto } from './dto/responses/chat-channel-rotate-bot-token-response.dto';
import { ChatChannelRotateBotTokenRequestDto } from './dto/chat-channel-rotate-bot-token-request.dto';
import { isWellFormedBotToken } from './dto/chat-channel-bot-token';
import {
  TriggerDto,
  TriggerHistoryItemDto,
} from './dto/responses/trigger-response.dto';
import {
  NotificationRotateSecretDto,
  InteractionRevokeTokenDto,
  WebChatIdentityRotateSecretDto,
} from './dto/responses/trigger-secret-issue-response.dto';
import { WebChatIdentityRotateSecretRequestDto } from './dto/web-chat-identity.dto';

/**
 * Swagger description SoT — `create` · `update` 두 엔드포인트의 409 설명을 한 곳에서 관리한다
 * (한쪽만 고치면 문서가 조용히 어긋난다 — `integrations.controller.ts` 의 `OAUTH_BEGIN_RESULT_DESCRIPTION` 과 같은 이유).
 */
const TRIGGER_ENDPOINT_PATH_CONFLICT_DESCRIPTION =
  '같은 `endpointPath` 를 쓰는 트리거가 이미 있거나(다른 워크스페이스의 트리거 포함 — `endpoint_path` 는 전역 유일, V132), 그 경로를 다른 워크스페이스가 예약했다(지웠거나 바꾼 경로 — V133). 둘을 구분하지 않는다. `code=RESOURCE_CONFLICT`, `details.field="endpoint_path"`, `details.code="TRIGGER_ENDPOINT_PATH_CONFLICT"`.';

@ApiTags('Triggers')
@ApiBearerAuth('access-token')
@Controller('triggers')
export class TriggersController {
  constructor(private readonly triggersService: TriggersService) {}

  @Get()
  @ApiOperation({
    summary: '트리거 목록 조회',
    description:
      '현재 워크스페이스의 트리거 목록을 페이지네이션하여 반환합니다. 타입·활성 상태·이름 검색으로 필터링할 수 있습니다.',
  })
  @ApiOkPaginatedResponse(TriggerDto, {
    description: '트리거 목록 (페이지네이션)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  async findAll(
    @WorkspaceId() workspaceId: string,
    @Query() query: QueryTriggerDto,
  ) {
    return this.triggersService.findAll(workspaceId, query);
  }

  @Get(':id')
  @ApiOperation({
    summary: '트리거 단건 조회',
    description:
      '워크스페이스 내 트리거 상세 정보를 연결된 워크플로우 정보와 함께 반환합니다.',
  })
  @ApiParam({ name: 'id', description: '트리거 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(TriggerDto, { description: '트리거 상세' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: '해당 트리거를 찾을 수 없음' })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ) {
    return this.triggersService.findOneDetail(id, workspaceId);
  }

  // 발급 조건 · 함께 실패하는 규칙은 `TriggerDto.secrets` · `TriggerIssuedSecretsDto` 의 필드 설명에 있다(NERV Task `CLE-T-1T7Y35`).
  @Post()
  @Roles('editor')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: '트리거 생성',
    description:
      'webhook · manual 타입 트리거를 생성합니다(schedule 타입은 Schedules API 가 만듭니다). ' +
      '서버가 이 요청에서 발급한 비밀의 평문은 data.secrets 에 한 번만 실립니다.',
  })
  @ApiCreatedWrappedResponse(TriggerDto, { description: '생성된 트리거 정보' })
  @ApiBadRequestResponse({
    description: `입력값 검증 실패. 원시 config 거부: ${RAW_CONFIG_REJECTION_SUMMARY} ${RAW_CONFIG_REJECTION_FIELD_NOTE}`,
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiConflictResponse({
    description: TRIGGER_ENDPOINT_PATH_CONFLICT_DESCRIPTION,
  })
  async create(
    @WorkspaceId() workspaceId: string,
    @Body() dto: CreateTriggerDto,
    @CurrentUser('sub') userId: string,
  ) {
    return this.triggersService.create(workspaceId, dto, userId);
  }

  // 발급 조건은 `TriggerIssuedSecretsDto`, 토큰 삭제 · 스트림 닫기와 서버가 정하는 값은 `UpdateTriggerDto` 의
  // `notification` · `interaction` 주석, config 병합 규칙은 `UpdateTriggerDto.config` 설명에 있다(NERV Task `CLE-T-1T7Y35`).
  @Patch(':id')
  @Roles('editor')
  @ApiOperation({
    summary: '트리거 수정',
    description:
      '트리거의 이름 · 활성 상태 · 설정 · 엔드포인트 경로 · 인증 설정을 수정합니다(schedule 타입은 name · isActive 만). ' +
      '서버가 이 요청에서 발급한 비밀의 평문은 data.secrets 에 한 번만 실립니다.',
  })
  @ApiParam({ name: 'id', description: '트리거 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(TriggerDto, { description: '수정된 트리거 정보' })
  @ApiBadRequestResponse({
    description:
      '입력값 검증 실패. schedule 타입에 허용되지 않는 필드가 포함된 경우 code=VALIDATION_ERROR, details.field="type", details.disallowed=[...] 를 반환합니다. ' +
      'chatChannel 관련 3가지 사유가 추가로 400 을 냅니다 — (1) 비밀 필드를 실은 경우 ' +
      '(변경은 rotate 엔드포인트 / 회전은 v1 미정의 — Spec Chat Channel §5.4.1·§5.4.1.1). ' +
      'details.field 형식이 값에 따라 갈립니다: 비어있지 않은 값이면 전역 파이프가 거부해 ' +
      'details 는 배열이고 field 는 중첩 경로("chatChannel.botToken"), null 또는 빈 문자열이면 ' +
      '@IsEmpty() 를 통과해 서비스가 거부하므로 details 는 단일 object 이고 field 는 ' +
      'flat("botToken") 입니다, ' +
      '(2) chatChannel 이 없는 트리거에 처음 붙이려는 경우: details.field="chatChannel" ' +
      '(최초 설정은 생성 POST 한정), (3) provider 를 바꾸려는 경우: details.field="provider". ' +
      `원시 config 거부: ${RAW_CONFIG_REJECTION_SUMMARY} ${RAW_CONFIG_REJECTION_FIELD_NOTE}`,
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 트리거를 찾을 수 없음' })
  @ApiConflictResponse({
    description: TRIGGER_ENDPOINT_PATH_CONFLICT_DESCRIPTION,
  })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @Body() dto: UpdateTriggerDto,
    @CurrentUser('sub') userId: string,
  ) {
    return this.triggersService.update(id, workspaceId, dto, userId);
  }

  @Get(':id/history')
  @ApiOperation({
    summary: '트리거 실행 이력 조회',
    description:
      '해당 트리거로 시작된 최근 실행 10건의 요약(ID/상태/시작 시각/소요 시간)을 반환합니다.',
  })
  @ApiParam({ name: 'id', description: '트리거 UUID', format: 'uuid' })
  @ApiOkWrappedArrayResponse(TriggerHistoryItemDto, {
    description: '최근 실행 이력 (최대 10건)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: '해당 트리거를 찾을 수 없음' })
  async getHistory(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
  ) {
    return this.triggersService.getHistory(id, workspaceId);
  }

  @Delete(':id')
  @Roles('editor')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: '트리거 삭제',
    description: '트리거를 삭제합니다. 과거 실행 이력은 유지됩니다.',
  })
  @ApiParam({ name: 'id', description: '트리거 UUID', format: 'uuid' })
  @ApiNoContentResponse({ description: '삭제 성공 (본문 없음)' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: '해당 트리거를 찾을 수 없음' })
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
  ) {
    await this.triggersService.remove(id, workspaceId, userId);
  }

  // ============================================================
  // External Interaction API — Secret rotation / itk_* revoke
  // [Spec EIA §3.1 EIA-NX-12 / §3.3 EIA-AU-07]
  // ============================================================

  @Post(':id/notification/rotate-secret')
  @Roles('editor')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Outbound notification secret 회전',
    description:
      '새 HMAC secret 을 발급하고 trigger 의 `notification_secret_v2` 컬럼에 저장합니다. 24h grace 동안 NotificationWebhookProcessor 가 두 secret 으로 모두 서명 (v1= 두 개 동봉) — 외부 검증자가 새 secret 으로 미배포 상태여도 기존 secret 으로 통과 가능. grace 종료 후 scheduled job 이 v2 → primary 로 승격. 유예 중 다시 호출하면 앞의 새 secret 을 덮어쓰고 24h 를 다시 셉니다. 응답의 `secret` 평문은 1회만 표시되므로 외부 시스템에 즉시 배포해야 합니다.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkWrappedResponse(NotificationRotateSecretDto, {
    description: '새 secret(평문 1회) 과 회전 시각',
  })
  @ApiBadRequestResponse({
    description:
      'NOTIFICATION_NOT_CONFIGURED — trigger 에 notification 설정 없음',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: 'Trigger 없음' })
  async rotateNotificationSecret(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
  ): Promise<NotificationRotateSecretDto> {
    return this.triggersService.rotateNotificationSecret(
      id,
      workspaceId,
      userId,
    );
  }

  // 근거: [웹채팅 고객 식별 — 고객 식별 시크릿 발급과 설치 「API」](CLE-WEBCHAT-IDENTITY-SECRET#api) REQ-WCIDENT-003 · REQ-WCIDENT-004
  @Post(':id/identity/rotate-secret')
  @Roles('admin')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '웹채팅 고객 식별 시크릿 발급 · 교체',
    description:
      '웹채팅 인스턴스(인터랙션을 켠 웹훅 트리거)의 고객 식별 시크릿(`wci_*`)을 발급하거나 교체합니다. 시크릿이 없으면 처음 발급하고, 있으면 새 값으로 교체하면서 직전 시크릿을 24시간 동안 함께 받습니다. `revokePrevious: true` 면 직전 시크릿을 바로 지웁니다. 유예 중 다시 교체하면 유예를 새로 시작하고 그 전의 직전 시크릿은 지웁니다. 응답의 `secret` 평문은 이 응답에서만 보이므로 호스트 서버에 바로 배포해야 합니다.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkWrappedResponse(WebChatIdentityRotateSecretDto, {
    description:
      '새 시크릿(평문 1회) · 마스킹 값 · 발급 시각 · 직전 시크릿 유예 끝 시각',
  })
  @ApiBadRequestResponse({
    description:
      'VALIDATION_ERROR — 웹채팅 인스턴스(인터랙션을 켠 웹훅 트리거)가 아님, :id 가 UUID 형식이 아님, 본문 검증 실패(`revokePrevious` 가 boolean 이 아님 · 알 수 없는 키)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패' })
  @ApiForbiddenResponse({ description: forbiddenForRole('admin') })
  @ApiNotFoundResponse({
    description: 'RESOURCE_NOT_FOUND — Trigger 없음(처리 중 삭제된 경우 포함)',
  })
  async rotateIdentitySecret(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    @Body() body: WebChatIdentityRotateSecretRequestDto,
  ): Promise<WebChatIdentityRotateSecretDto> {
    return this.triggersService.rotateIdentitySecret(
      id,
      workspaceId,
      userId,
      body?.revokePrevious === true,
    );
  }

  @Post(':id/interaction/revoke-token')
  @Roles('editor')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Per-trigger interaction token (itk_*) 재발급',
    description:
      'trigger 의 `config.interaction.tokenStrategy === "per_trigger"` 일 때만 호출 가능. 기존 itk_* 는 즉시 무효화되고(그 토큰으로 연 SSE 스트림은 서버가 닫습니다) 새 itk_* 가 발급됩니다. 응답의 `token` 평문은 1회만 표시되므로 외부 시스템에 즉시 배포해야 합니다.',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkWrappedResponse(InteractionRevokeTokenDto, {
    description: '새 interaction token(평문 1회)',
  })
  @ApiBadRequestResponse({
    description:
      'NOT_PER_TRIGGER_STRATEGY — interaction.tokenStrategy 가 per_trigger 가 아님',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: 'Trigger 없음' })
  async revokePerTriggerToken(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
  ): Promise<InteractionRevokeTokenDto> {
    return this.triggersService.revokePerTriggerToken(id, workspaceId, userId);
  }

  // (C-2: ChatChannelController 에서 이전 — chat-channel↔triggers forwardRef 순환 해소.)
  //
  // 근거:
  //   - [채팅 채널 「봇 토큰 재발급 API」](CLE-CHAT-CORE-TOKEN#봇-토큰-재발급-api)
  //   - [Telegram 어댑터 「보안」](CLE-CHAT-TELEGRAM#보안)
  //   - [채팅 채널 「R7 동사를 rotate-bot-token 으로 둔다」](CLE-CHAT-CORE-TOKEN#r7-동사를-rotate-bot-token-으로-둔다)
  //   - [HTTP API 규약 「2.2 명명 규칙」](CLE-API-CONV#22-명명-규칙) RPC 형태 하위 채널 액션
  //   - [채팅 채널 데이터와 흐름 「봇 토큰 라이프사이클」](CLE-CHAT-DATA#봇-토큰-라이프사이클) grace 만료 뒤 v2 정리
  /**
   * `POST /api/triggers/:id/chat-channel/rotate-bot-token`
   *
   * Chat Channel bot token 회전.
   * 위임: `TriggersService.rotateBotToken()` 가 secret store + adapter 오케스트레이션
   * 6단계 담당. 본 메서드는 input validation 만. 동사 `rotate-bot-token` — EIA
   * `/notification/rotate-secret` 와 다른 자원이라 별도 동사(RPC 형태 하위 채널 액션)를 쓴다.
   */
  @Post(':id/chat-channel/rotate-bot-token')
  @Roles('editor')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Chat Channel bot token 회전',
    description:
      '외부 provider bot token 회전. 기존 token 은 24h grace 동안 chat_channel_token_v2 (secret store v2 ref) 로 보관하고 grace 가 끝나면 정리 작업(cron)이 지운다.',
  })
  @ApiParam({ name: 'id', description: '트리거 UUID', format: 'uuid' })
  // 본문 스키마는 `@ApiBody` 로만 선언하고 `@Body()` 파라미터는 인라인 타입을 유지한다 — DTO 로 타입하면 전역 파이프가 진입해
  // `INVALID_BOT_TOKEN` 이 `VALIDATION_ERROR` 로 바뀌고 여분 키가 400 이 된다. 근거: `ChatChannelRotateBotTokenRequestDto` 머리 주석.
  @ApiBody({ type: ChatChannelRotateBotTokenRequestDto })
  @ApiUnauthorizedResponse({ description: '인증 실패' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  // §5.4 실패 응답 표의 두 축을 함께 문서화한다 — 400 과 502 를 **가르는 것**이 이 엔드포인트의
  // 계약이라(R-CC-23) 한쪽만 적으면 나머지 절반이 문서에 없는 상태로 남는다.
  @ApiBadRequestResponse({
    description:
      'VALIDATION_ERROR (:id 가 UUID 형식이 아님 — ParseUUIDPipe) · INVALID_BOT_TOKEN (newBotToken 누락/비-string/256자 초과/보이는 ASCII 밖 문자) · BOT_TOKEN_INVALID (provider 가 자격 증명을 거부) · CHAT_CHANNEL_NOT_CONFIGURED · CHAT_CHANNEL_PROVIDER_UNKNOWN · CHAT_CHANNEL_ENDPOINT_REQUIRED',
  })
  @ApiBadGatewayResponse({
    description:
      'CHAT_CHANNEL_SETUP_FAILED — 외부 provider 호출 실패 (5xx·네트워크·타임아웃). 클라이언트가 입력으로 고칠 수 없는 실패 (spec §5.4)',
  })
  @ApiNotFoundResponse({
    description:
      'RESOURCE_NOT_FOUND — trigger 미존재 또는 워크스페이스 권한 없음',
  })
  @ApiOkWrappedResponse(ChatChannelRotateBotTokenDto, {
    description:
      '회전 결과 — rotatedAt · triggerId · chatChannelHealth · botIdentity',
  })
  async rotateBotToken(
    // 형제 6곳과 같은 형태. 파이프가 없으면 비-UUID 가 그대로 `findById` 까지 흘러
    // Postgres 가 SQLSTATE 22P02 로 거부하는데, `GlobalExceptionFilter` 에 그 분기가 없어
    // **500 INTERNAL_ERROR 로 마스킹**된다 — 클라이언트 입력 오류가 서버 장애로 보인다
    // (`common/utils/uuid.ts` 가 같은 사슬을 이미 적어 두었다). 이제 400 VALIDATION_ERROR.
    @Param('id', ParseUUIDPipe) triggerId: string,
    @Body() body: { newBotToken?: string },
    @WorkspaceId() workspaceId: string,
    @CurrentUser('sub') userId: string,
    // 반환 타입을 **DTO 로 선언**한다 — 종전 `Awaited<ReturnType<...>>` 은 서비스가 무엇을
    // 돌려주든 따라가므로 swagger 선언과 실제 응답이 갈려도 조용하다. DTO 로 받으면 서비스
    // 반환 형태가 바뀌는 순간 `tsc` 가 이 자리를 가리킨다.
  ): Promise<ChatChannelRotateBotTokenDto> {
    if (!body?.newBotToken || typeof body?.newBotToken !== 'string') {
      throw new BadRequestException({
        code: 'INVALID_BOT_TOKEN',
        message: 'newBotToken is required',
      });
    }
    // 생성 경로(`ChatChannelConfigDto.botToken`)와 같은 형식 판정. 공백 · 제어 문자 · ASCII 밖 문자는
    // fetch 가 헤더를 만들지 못해 502 로 갔다. 시크릿 저장 · 프로바이더 호출 전에 400 으로 거부한다.
    // 메시지에 입력값을 싣지 않는다(NERV Task `CLE-T-FX354C`).
    if (!isWellFormedBotToken(body.newBotToken)) {
      throw new BadRequestException({
        code: 'INVALID_BOT_TOKEN',
        message:
          'newBotToken must be 1-256 visible ASCII characters (U+0021-U+007E)',
      });
    }
    return this.triggersService.rotateBotToken(
      triggerId,
      workspaceId,
      body.newBotToken,
      userId,
    );
  }
}
