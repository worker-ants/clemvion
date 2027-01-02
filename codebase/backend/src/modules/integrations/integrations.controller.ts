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
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Roles } from '../../common/guards/roles.guard';
import {
  ApiTags,
  ApiBadGatewayResponse,
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiNoContentResponse,
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiConflictResponse,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import {
  ApiCreatedWrappedResponse,
  ApiOkPaginatedResponse,
  ApiOkWrappedOneOfResponse,
  ApiOkWrappedResponse,
  forbiddenForRole,
  forbiddenWithService,
  FORBIDDEN_NOT_A_MEMBER,
} from '../../common/swagger';
import {
  Cafe24PrecheckResultDto,
  IntegrationActivityDto,
  IntegrationDto,
  IntegrationUsagesDto,
  McpToolListDto,
  OAuthBeginCafe24PendingResultDto,
  OAuthBeginMakeshopPendingResultDto,
  OAuthBeginPopupResultDto,
  PreviewTestResultDto,
  ServiceCatalogDto,
  OperationCatalogDto,
  TestConnectionResultDto,
} from './dto/responses/integration-response.dto';
import { IntegrationsService } from './integrations.service';
import type { IntegrationModifyAction } from './integration-visibility';
import { ROLE_REQUIRED } from '../../common/constants/workspace-roles';
import { IntegrationOAuthService } from './integration-oauth.service';
import { CONNECTION_TEST_MAX_PER_USER } from './connection-test-queue';
import { CurrentUser, WorkspaceId } from '../../common/decorators';
import type { JwtPayload } from '../../common/decorators';
import { CurrentWorkspaceRole } from '../../common/decorators/workspace-role.decorator';
import {
  ActivityQueryDto,
  Cafe24PrecheckQueryDto,
  MakeshopPrecheckQueryDto,
  CreateIntegrationDto,
  ListIntegrationsQueryDto,
  OAuthBeginDto,
  PreviewTestDto,
  RequestScopesDto,
  RotateCredentialsDto,
  UpdateIntegrationDto,
  UpdateScopeDto,
} from './dto/integration.dto';

/** 외부로 실제 접속하는 라우트(저장 전 · 저장된 통합 테스트, MCP 도구 목록, 교체)의 분당 한도. 횟수는 라우트마다 따로 센다. */
const OUTBOUND_TEST_THROTTLE = { default: { limit: 20, ttl: 60_000 } };
const OUTBOUND_TEST_LIMITED = `요청 한도(분당 ${OUTBOUND_TEST_THROTTLE.default.limit}회)나 사용자 한 명이 한꺼번에 걸어 둘 수 있는 연결 테스트 수(${CONNECTION_TEST_MAX_PER_USER}개)를 넘음. 코드는 둘 다 RATE_LIMITED`;

/**
 * `oauth/begin` 의 oneOf 응답. 팝업 `{ authUrl, state }`, Cafe24 Private 설치 대기 안내, MakeShop 설치 대기 안내 셋이다.
 * MakeShop 안내는 `new` 모드가 설치 대기 행을 만들거나 다시 쓸 때만 나온다.
 */
const OAUTH_BEGIN_RESULT_DTOS = [
  OAuthBeginPopupResultDto,
  OAuthBeginCafe24PendingResultDto,
  OAuthBeginMakeshopPendingResultDto,
] as const;

/**
 * `:id/reauthorize` · `:id/request-scopes` 의 oneOf 응답. 두 경로는 MakeShop 통합을 400 으로 거절하므로
 * MakeShop 안내가 빠진다. `oauth/begin` 과 응답 모양이 갈리므로 두 상수를 따로 둔다.
 */
const OAUTH_REAUTH_RESULT_DTOS = [
  OAuthBeginPopupResultDto,
  OAuthBeginCafe24PendingResultDto,
] as const;

/**
 * `oauth/begin` 응답 설명. `scopesAdded` 는 추가 스코프 요청에서만 채워지므로 늘 optional 마커(`scopesAdded?`)로 적는다.
 */
const OAUTH_BEGIN_RESULT_DESCRIPTION =
  '일반 흐름은 { authUrl, state }, Cafe24 Private 흐름은 { mode, integrationId, appUrl, callbackUrl, scopesAdded?, scope? }. oauth/begin 의 MakeShop 흐름은 { mode: makeshop_pending_install, integrationId, appUrl, callbackUrl, scope } 다. scope 는 new 모드가 만들거나 다시 쓴 설치 대기 행의 공개 범위다.';

/** `:id/reauthorize` · `:id/request-scopes` 응답 설명. 재설치 요청 안내에는 `scope` 를 싣지 않는다. */
const OAUTH_REAUTH_RESULT_DESCRIPTION =
  '일반 흐름은 { authUrl, state }, Cafe24 Private 흐름은 { mode: cafe24_private_pending, integrationId, appUrl, callbackUrl, scopesAdded? } 다. scopesAdded 는 추가 스코프 요청에서만 싣는다. MakeShop 통합은 400 이라 MakeShop 응답이 없다.';

/*
 * 403 · 404 설명 — 거부 코드는 공유 거부 표(`common/constants/workspace-roles.ts`)의 `.code` 를 보간한다(코드명이 바뀌면
 * 설명이 따라온다). 남의 personal 통합은 없는 통합과 같은 404 다 — `spec/2-navigation/4-integration.md` §8 판정 규칙.
 */
const FORBIDDEN_MEMBER_OR_ORG_ADMIN = forbiddenWithService(
  FORBIDDEN_NOT_A_MEMBER,
  `Organization 통합의 변경에 Admin 이상 권한 필요(${ROLE_REQUIRED.admin.code})`,
);
const FORBIDDEN_EDITOR_OR_ORG_ADMIN = forbiddenWithService(
  forbiddenForRole('editor'),
  `Organization 통합의 변경에 Admin 이상 권한 필요(${ROLE_REQUIRED.admin.code})`,
);
const NOT_FOUND_INTEGRATION =
  '해당 통합을 찾을 수 없음 — 남의 personal 통합도 같은 응답(`RESOURCE_NOT_FOUND`)';

/**
 * `oauth/begin` 의 mode 가 기존 통합(`integrationId`)을 바꾸는가 — 바꾼다면 그 동작, 아니면 `null`.
 * `mode: 'new'` 는 콜백이 새 통합을 만들 뿐 `integrationId` 를 쓰지 않는다. mode 가 늘면 아래 `never` 에서 컴파일이
 * 멈춘다 — 새 mode 가 판정 없이 기존 통합에 쓰지 못하게(`:id` 라우트 전수 캐너리가 못 보는 자리다).
 */
function modifyActionOfBeginMode(
  mode: 'new' | 'reauthorize' | 'request_scopes',
): IntegrationModifyAction | null {
  switch (mode) {
    case 'new':
      return null;
    case 'reauthorize':
      return 'reauthorize';
    case 'request_scopes':
      return 'request-scopes';
    default: {
      const unreachable: never = mode;
      return unreachable;
    }
  }
}

@ApiTags('Integrations')
@ApiBearerAuth('access-token')
@Controller('integrations')
export class IntegrationsController {
  constructor(
    private readonly integrationsService: IntegrationsService,
    private readonly oauthService: IntegrationOAuthService,
  ) {}

  @Get()
  @ApiOperation({
    summary: '통합 목록 조회',
    description:
      '현재 워크스페이스에 등록된 통합 목록을 페이지네이션으로 조회합니다. 서비스 타입, 상태, 범위(개인/조직)로 필터링할 수 있습니다. 다른 멤버의 개인(personal) 통합은 목록에 나오지 않습니다.',
  })
  @ApiQuery({
    name: 'sort',
    required: false,
    description:
      '정렬 컬럼. name · service_type · status · created_at · updated_at · last_used_at · token_expires_at 중 하나다. 그 밖의 값은 created_at 으로 정렬하고 order 는 그대로 반영한다.',
    example: 'created_at',
  })
  @ApiOkPaginatedResponse(IntegrationDto, {
    description: '통합 목록 및 페이지네이션 메타',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  async findAll(
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    @Query() query: ListIntegrationsQueryDto,
  ) {
    return this.integrationsService.findAll(workspaceId, user.sub, query);
  }

  @Get('services')
  @ApiOperation({
    summary: '지원 서비스 카탈로그',
    description:
      '플랫폼이 통합 가능한 서비스 메타데이터(서비스 타입, 인증 방식, 스코프 등)를 반환합니다.',
  })
  @ApiOkWrappedResponse(ServiceCatalogDto, {
    description: '지원 서비스 카탈로그',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  getAvailableServices() {
    return this.integrationsService.getAvailableServices();
  }

  // 라우트 선언 순서 주의: `services/:type/catalog` 는 정적 prefix 라 동적
  // `@Get(':id')` 보다 앞에 있어야 한다 (NestJS = Express 라우터). 위의
  // `cafe24/precheck` 와 동일 패턴.
  @Get('services/:type/catalog')
  // 근거:
  //   - [통합 관리 「사용처와 활동 API」](CLE-INT-MANAGE-API#사용처와-활동-api)
  //   - [통합 관리 「활동 탭의 API 라벨은 카탈로그 엔드포인트와 프런트엔드 i18n 으로 그린다」](CLE-INT-MANAGE-DETAIL#활동-탭의-api-라벨은-카탈로그-엔드포인트와-프런트엔드-i18n-으로-그린다)
  @ApiOperation({
    summary: '통합별 API operation 카탈로그',
    description:
      '특정 서비스 타입이 노출하는 API operation 목록을 반환합니다. 통합 상세 Recent activity 탭에서 활동 로그 `apiLabel` (catalog key) 을 사람 친화 라벨로 변환할 때 frontend 가 i18n dict 와 결합해 사용합니다. `cafe24` · `makeshop` 은 operations 목록을 채워 반환하고 그 외 서비스 타입은 빈 배열을 반환합니다.',
  })
  @ApiParam({
    name: 'type',
    description:
      '서비스 타입. 현재 지원: `cafe24` · `makeshop` (operations 목록 반환). 그 외 값은 빈 배열 반환.',
    example: 'cafe24',
  })
  @ApiOkWrappedResponse(OperationCatalogDto, {
    description: '서비스 타입의 operation 카탈로그 (빈 배열 가능)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  getServiceCatalog(@Param('type') type: string) {
    return this.integrationsService.getServiceCatalog(type);
  }

  // 근거: [통합 관리 「연결 테스트」](CLE-INT-MANAGE#연결-테스트)
  /**
   * Connection test with unsaved credentials.
   *
   * Credentials are schema-validated against the static SERVICE_REGISTRY first;
   * services with a transport tester (mcp · email · database · http · webhook) then make a
   * real outbound connection — the rest stop at the structural check. Throttled
   * because it would otherwise let a user drive repeated outbound probes.
   */
  @Throttle(OUTBOUND_TEST_THROTTLE)
  @Post('preview-test')
  @HttpCode(HttpStatus.OK)
  // 저장하지 않은 자격 증명으로 사용자가 적은 host 를 부른다 — 편집자 이상(REQ-INTMGMT-061).
  @Roles('editor')
  @ApiOperation({
    summary: '자격 증명 사전 검증',
    description:
      '자격 증명을 저장하기 전에 연결을 테스트합니다. 필드 구조를 먼저 검증하고, MCP · Email · Database · HTTP · Webhook 은 실제로 접속해 확인합니다(그 밖의 서비스는 구조 검증만). 남용 방지를 위해 분당 20회로 제한됩니다.',
  })
  @ApiOkWrappedResponse(PreviewTestResultDto, {
    description: '연결 테스트 결과 — 실패 시 `code` 로 원인을 구분합니다',
  })
  @ApiBadRequestResponse({
    description:
      '지원하지 않는 serviceType/authType 조합 또는 자격 증명 검증 실패',
  })
  @ApiTooManyRequestsResponse({ description: OUTBOUND_TEST_LIMITED })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  previewTest(@CurrentUser() user: JwtPayload, @Body() body: PreviewTestDto) {
    // m-1: serviceType/authType 조합 검증은 IntegrationsService.validateServiceAuthType
    // (previewTest 내부 호출)로 이관 — controller 의 도메인 registry(findVariant) 의존 제거.
    return this.integrationsService.previewTest(user.sub, body);
  }

  @Post('oauth/begin')
  @HttpCode(HttpStatus.OK)
  // 모드와 서비스에 상관없이 편집자 이상(REQ-INTOAUTH-063) — `new` 모드는 통합 생성으로 본다.
  @Roles('editor')
  @ApiOperation({
    summary: 'OAuth 인증 시작',
    description:
      'OAuth 흐름을 시작합니다. new · reauthorize · request_scopes 모드를 받고, 모드와 서비스에 상관없이 편집자 이상이 부를 수 있습니다. Google · GitHub · Cafe24 Public 은 인증 URL 과 state 를 반환합니다. Cafe24 Private · MakeShop 의 new 모드는 같은 설치 대기 행(Cafe24 Private 은 같은 상점, MakeShop 은 같은 client_id)이 있으면 그 행을 다시 쓰고 없으면 새로 만든 뒤 App URL 안내를 반환합니다. 다시 쓸 설치 대기 행이 다른 멤버의 개인 통합이면 409 입니다. new 가 아닌 모드는 본문의 서비스 · 상점 · 앱 유형이 대상 통합과 같아야 합니다.',
  })
  @ApiOkWrappedOneOfResponse(OAUTH_BEGIN_RESULT_DTOS, {
    description: OAUTH_BEGIN_RESULT_DESCRIPTION,
  })
  // 근거: [OAuth 연결과 토큰 갱신 「`oauth/begin` 요청과 응답」](CLE-INT-OAUTH#oauthbegin-요청과-응답)
  @ApiBadRequestResponse({
    description:
      '입력값 검증 실패 또는 미지원 서비스. OAUTH_TARGET_MISMATCH — reauthorize · request_scopes 모드에서 본문의 서비스가 대상 통합의 서비스 유형과 다르거나, Cafe24 요청의 상점 식별자 · 앱 유형이 대상 통합과 다름. state 를 만들지 않는다.',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({
    description: forbiddenWithService(
      forbiddenForRole('editor'),
      `new 모드에서 Organization 공개 범위를 고르거나, new 모드가 다시 쓸 설치 대기 행이 Organization 통합이거나, reauthorize · request_scopes 모드에서 Organization 통합을 바꾸려면 Admin 이상 권한 필요(${ROLE_REQUIRED.admin.code})`,
    ),
  })
  @ApiNotFoundResponse({
    description: `reauthorize · request_scopes 모드의 integrationId — ${NOT_FOUND_INTEGRATION}`,
  })
  // 근거:
  //   - [통합 관리 「에러 코드」](CLE-INT-MANAGE#에러-코드)
  //   - [OAuth 연결과 토큰 갱신 「CAFE24_PRIVATE_APP_ALREADY_CONNECTED 이름을 유지한다」](CLE-INT-OAUTH#cafe24_private_app_already_connected-이름을-유지한다)
  @ApiConflictResponse({
    description:
      'CAFE24_PRIVATE_APP_ALREADY_CONNECTED — 동일 (workspaceId, mall_id) 의 connected cafe24 통합이 이미 존재 (app_type 무관 — public/private 둘 다). 에러 코드 이름의 `PRIVATE` 토큰은 historical artifact 이며 의미는 "app_type 무관" 이다. 클라이언트는 코드 이름이 아닌 명시된 의미 (mall_id 기준 중복) 로 분기해야 한다. 기존 통합을 사용하거나 삭제 후 재등록. 겹친 행의 통합 ID 는 싣지 않는다. ' +
      'CAFE24_PRIVATE_APP_INSTALL_PENDING · MAKESHOP_INSTALL_PENDING — new 모드가 다시 쓸 설치 대기 행(Cafe24 Private 은 같은 상점, MakeShop 은 같은 client_id)이 다른 멤버의 개인 통합. 그 행의 통합 ID 와 App URL 은 싣지 않고 설치 기한 `details.pendingInstallExpiresAt`(ISO 8601)만 싣는다. ' +
      'INTEGRATION_NAME_TAKEN — new 모드가 설치 대기 행을 만들다 이름이 워크스페이스의 다른 통합과 겹침(Cafe24 Private · MakeShop). 통합 생성 · 별칭 수정과 같은 코드다.',
  })
  async oauthBegin(
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    @CurrentWorkspaceRole() requesterRole: string | null,
    @Body() body: OAuthBeginDto,
  ) {
    // `request_scopes` 와 `request-scopes` 표기: state · DB 의 모드 값과 서비스 인자는 밑줄(`request_scopes`)이고, URL 경로
    // (`:id/request-scopes`)와 인가 판정의 동작 이름(`IntegrationModifyAction`)은 하이픈이다. begin 본문은 둘 다 받아 여기서
    // 밑줄로 맞춘다. 모드에서 동작 이름으로 넘어갈 때는 하이픈으로 바꾼다(`modifyActionOfBeginMode`, 콜백 재판정).
    const mode = body.mode === 'request-scopes' ? 'request_scopes' : body.mode;
    // `integrationId` 를 지정한 재인증 · scope 추가는 그 통합의 자격 증명을 덮어쓴다 — `:id/reauthorize` ·
    // `:id/request-scopes` 와 같은 판정을 받아야 한다(없으면 그 두 경로를 우회하는 입구가 된다, spec §8).
    const action = modifyActionOfBeginMode(mode);
    if (action && body.integrationId) {
      await this.integrationsService.requireModifiable(
        body.integrationId,
        workspaceId,
        user.sub,
        requesterRole,
        action,
      );
    } else if (mode === 'new') {
      // `new` 는 통합 생성과 같은 판정이다 — 관리자 미만의 Organization 공개 범위는 다시 쓸 설치 대기 행을 찾거나
      // 만들기 전에 요청 본문만 보고 거절한다(REQ-INTOAUTH-064). 같은 역할로 서비스가 설치 대기 행 재사용을 판정한다.
      this.integrationsService.assertCanCreate(body.scope, requesterRole);
    }
    let providerMeta: Record<string, unknown> | undefined;
    if (body.service === 'cafe24') {
      providerMeta = {
        mall_id: body.mallId,
        app_type: body.appType,
        ...(body.appType === 'private'
          ? {
              client_id: body.clientId,
              client_secret: body.clientSecret,
            }
          : {}),
      };
    } else if (body.service === 'makeshop') {
      // MakeShop is confidential-client-only — client_id/client_secret are
      // always required at begin (shop_uid is learned at install). Reuse the
      // OAuthBeginDto clientId/clientSecret fields (same printable-ASCII guard).
      providerMeta = {
        client_id: body.clientId,
        client_secret: body.clientSecret,
      };
    } else {
      providerMeta = undefined;
    }
    return this.oauthService.begin({
      workspaceId,
      userId: user.sub,
      service: body.service,
      scopes: body.scopes,
      mode,
      integrationId: body.integrationId,
      integrationName: body.integrationName,
      scope: body.scope,
      requesterRole,
      providerMeta,
    });
  }

  // 본 controller 는 사용자가 호출하는 통합 관리 API 전용. 3rd-party
  // 가 호출하는 endpoints (Cafe24 install + OAuth callback) 는
  // `ThirdPartyOAuthController` (`/api/3rd-party/...`) 가 담당.
  // 근거: [통합 관리 「인증·교체·권한」](CLE-INT-MANAGE-API#인증교체권한)

  // ※ 라우트 선언 순서 주의: `cafe24/precheck` 는 동적 경로
  // `@Get(':id')` / `@Get(':id/usages')` / `@Get(':id/activity')` 보다
  // **앞에** 선언되어야 한다. NestJS 는 Express 라우터 순서를 따르므로
  // `:id` 가 먼저 매칭되면 `cafe24/precheck` 가 `id='cafe24'` 의
  // `ParseUUIDPipe` 위반으로 400 을 받는다. 빌드 타임에 탐지되지 않으므로
  // 향후 리팩토링 시 본 주석을 보존할 것.
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('cafe24/precheck')
  // 근거:
  //   - [통합 관리 「인증·교체·권한」](CLE-INT-MANAGE-API#인증교체권한)
  //   - [통합 관리 「중복 사전 감지로 상점 식별자 입력 단계에서 미리 알린다」](CLE-INT-MANAGE-LIST#중복-사전-감지로-상점-식별자-입력-단계에서-미리-알린다)
  @ApiOperation({
    summary: 'Cafe24 mall_id 중복 사전 감지',
    description:
      '현재 워크스페이스에 같은 mall_id 의 cafe24 통합이 이미 있는지 사전 확인합니다. 프론트엔드가 mall_id 입력 단계에서 debounce 호출해 inline 경고 배너를 띄우는 용도. 자격 증명·토큰은 포함되지 않으며, 가장 제한적인 상태 (connected > pending_install > error > expired) 만 반환합니다. 분당 60회 제한.',
  })
  @ApiOkWrappedResponse(Cafe24PrecheckResultDto, {
    description:
      'conflict 여부 + (존재 시) 충돌 대상 통합의 id/name/status. 자격 증명 미포함. 충돌 대상이 다른 멤버의 개인(personal) 통합이면 id/name 을 싣지 않는다',
  })
  @ApiBadRequestResponse({
    description: 'mallId 형식 위반 (^[a-z0-9-]{3,50}$)',
  })
  @ApiTooManyRequestsResponse({ description: '요청 한도 초과 (분당 60회)' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  async cafe24Precheck(
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    @Query() query: Cafe24PrecheckQueryDto,
  ) {
    return this.oauthService.precheckCafe24Mall(
      workspaceId,
      query.mallId,
      user.sub,
    );
  }

  // 라우트 선언 순서 주의: `:id` 동적 경로보다 앞 (cafe24/precheck 와 동일 사유).
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('makeshop/precheck')
  // 근거: [통합 관리 「인증·교체·권한」](CLE-INT-MANAGE-API#인증교체권한)
  @ApiOperation({
    summary: 'MakeShop shop_uid 중복 사전 감지',
    description:
      '현재 워크스페이스에 같은 shop_uid 의 makeshop 통합이 이미 있는지 사전 확인합니다. cafe24/precheck 의 makeshop 대응. 자격 증명·토큰 미포함, 가장 제한적인 상태 (connected > pending_install > error > expired) 만 반환. 분당 60회 제한.',
  })
  @ApiOkWrappedResponse(Cafe24PrecheckResultDto, {
    description:
      'conflict 여부 + (존재 시) 충돌 대상 통합의 id/name/status. 자격 증명 미포함. 충돌 대상이 다른 멤버의 개인(personal) 통합이면 id/name 을 싣지 않는다',
  })
  @ApiBadRequestResponse({
    description: 'shopUid 형식 위반 (^[A-Za-z0-9_-]{2,64}$)',
  })
  @ApiTooManyRequestsResponse({ description: '요청 한도 초과 (분당 60회)' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  async makeshopPrecheck(
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    @Query() query: MakeshopPrecheckQueryDto,
  ) {
    return this.oauthService.precheckMakeshopShop(
      workspaceId,
      query.shopUid,
      user.sub,
    );
  }

  @Get(':id')
  @ApiOperation({
    summary: '통합 단건 조회',
    description:
      'ID로 통합 상세를 조회합니다. 자격 증명은 마스킹되어 반환됩니다.',
  })
  @ApiParam({ name: 'id', description: '통합 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(IntegrationDto, {
    description: '통합 상세 정보 (마스킹된 자격 증명 포함)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: NOT_FOUND_INTEGRATION })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.integrationsService.findById(id, workspaceId, user.sub);
  }

  @Get(':id/usages')
  @ApiOperation({
    summary: '통합 사용처 조회',
    description:
      '해당 통합을 사용 중인 워크플로우·노드 목록을 반환합니다. 삭제 영향도 확인용.',
  })
  @ApiParam({ name: 'id', description: '통합 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(IntegrationUsagesDto, {
    description: '통합이 사용 중인 워크플로우·노드 목록',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: NOT_FOUND_INTEGRATION })
  async listUsages(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.integrationsService.getUsages(id, workspaceId, user.sub);
  }

  @Get(':id/activity')
  @ApiOperation({
    summary: '통합 최근 활동 조회',
    description:
      '지정 기간(일) 동안의 호출 성공/실패 등 최근 활동 로그를 반환합니다.',
  })
  @ApiParam({ name: 'id', description: '통합 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(IntegrationActivityDto, {
    description: '최근 활동 로그 목록',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: NOT_FOUND_INTEGRATION })
  async activity(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    @Query() query: ActivityQueryDto,
  ) {
    return this.integrationsService.getActivity(
      id,
      workspaceId,
      user.sub,
      query.limit ?? 20,
      query.days ?? 7,
    );
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles('editor')
  @ApiOperation({
    summary: '통합 생성',
    description:
      '자격 증명(API Key/토큰) 또는 OAuth preview 토큰을 사용해 새 통합을 생성합니다. scope=organization으로 생성하려면 관리자 권한이 필요합니다.',
  })
  @ApiCreatedWrappedResponse(IntegrationDto, {
    description: '생성된 통합 정보 (자격 증명 마스킹)',
  })
  @ApiBadRequestResponse({
    description:
      '입력값 검증 실패(`VALIDATION_ERROR`, `__` 로 시작하는 자격 증명 키 포함) 또는 자격 증명 유효성 오류',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_EDITOR_OR_ORG_ADMIN })
  // 근거: [통합 관리 「에러 코드」](CLE-INT-MANAGE#에러-코드)
  @ApiConflictResponse({
    description:
      '동일 조건의 통합이 이미 존재(상점 식별자 중복). INTEGRATION_NAME_TAKEN — 이름이 워크스페이스의 다른 통합과 겹침',
  })
  async create(
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    // 요청자의 워크스페이스 역할. Organization 통합의 변경 판정(관리자 이상)에 넘긴다.
    @CurrentWorkspaceRole() role: string | null,
    @Body() body: CreateIntegrationDto,
  ) {
    return this.integrationsService.create(workspaceId, user.sub, role, body);
  }

  @Patch(':id')
  @Roles('editor')
  @ApiOperation({
    summary: '통합 수정',
    description: '통합의 이름 등 메타 정보를 수정합니다.',
  })
  @ApiParam({ name: 'id', description: '통합 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(IntegrationDto, { description: '수정된 통합 정보' })
  @ApiBadRequestResponse({ description: '입력값 검증 실패' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_EDITOR_OR_ORG_ADMIN })
  @ApiNotFoundResponse({ description: NOT_FOUND_INTEGRATION })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    // 요청자의 워크스페이스 역할. Organization 통합의 변경 판정(관리자 이상)에 넘긴다.
    @CurrentWorkspaceRole() role: string | null,
    @Body() body: UpdateIntegrationDto,
  ) {
    return this.integrationsService.update(
      id,
      workspaceId,
      user.sub,
      role,
      body,
    );
  }

  // 근거: [통합 관리 「연결 테스트의 탐색 위험을 받아들인다」](CLE-INT-MANAGE-RUN#연결-테스트의-탐색-위험을-받아들인다)
  // (CLE-T-SG4GRQ). 사용자가 적은 공개 host 에 실제로 접속하고 실패 원인을 구분해 돌려주므로 탐색에
  // 쓰일 수 있다. 위험은 받아들이고 `preview-test` 와 같은 한도로 빈도만 묶는다.
  /**
   * Connection test with the stored credentials. Throttled like `preview-test`
   * because it makes a real outbound connection to the configured host.
   */
  @Throttle(OUTBOUND_TEST_THROTTLE)
  @Post(':id/test')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '통합 연결 테스트',
    description:
      '저장된 자격 증명을 사용해 실제 외부 서비스에 테스트 호출을 수행합니다. 남용 방지를 위해 분당 20회로 제한됩니다.',
  })
  @ApiParam({ name: 'id', description: '통합 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(TestConnectionResultDto, {
    description:
      '연결 테스트 결과 (성공 여부, 실패 시 분류 코드, MCP 성공 시 capability 미리보기)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_NOT_A_MEMBER })
  @ApiNotFoundResponse({ description: NOT_FOUND_INTEGRATION })
  @ApiTooManyRequestsResponse({ description: OUTBOUND_TEST_LIMITED })
  async testConnection(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.integrationsService.testConnection(id, workspaceId, user.sub);
  }

  // 근거: [MCP 연결 「도구 목록 조회」](CLE-INT-MCP-CONN#도구-목록-조회). 저장된 주소에 실제로 접속하므로 한도가 연결 테스트와 같다.
  @Throttle(OUTBOUND_TEST_THROTTLE)
  @Get(':id/mcp-tools')
  @Roles('editor')
  @ApiOperation({
    summary: 'MCP 도구 목록 조회',
    description:
      '저장된 MCP 통합의 서버에 연결해 도구 목록을 읽습니다. 도구는 부르지 않습니다. 분당 20회로 제한됩니다.',
  })
  @ApiParam({ name: 'id', description: '통합 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(McpToolListDto, { description: '도구 목록' })
  @ApiBadRequestResponse({
    description:
      'MCP 통합이 아님(`INTEGRATION_TYPE_MISMATCH`), 연결됨 상태가 아님(`INTEGRATION_NOT_CONNECTED`), 자격 증명 복호화 실패(`INTEGRATION_CREDENTIALS_UNREADABLE`), 쓸 수 없는 주소(`MCP_HTTPS_REQUIRED` · `MCP_HOST_BLOCKED`), 인증 실패(`MCP_AUTH_FAILED`)',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('editor') })
  @ApiNotFoundResponse({ description: NOT_FOUND_INTEGRATION })
  @ApiTooManyRequestsResponse({ description: OUTBOUND_TEST_LIMITED })
  @ApiBadGatewayResponse({
    description:
      'MCP 서버에 닿지 못했거나 서버가 목록을 돌려주지 않음(`MCP_CONNECT_FAILED` · `MCP_LIST_FAILED` · `MCP_TIMEOUT` · `MCP_READ_LIMIT_EXCEEDED`)',
  })
  async listMcpTools(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.integrationsService.listMcpTools(id, workspaceId, user.sub);
  }

  // 저장하기 전에 새 값으로 연결 테스트를 돌리므로 한도도 연결 테스트와 같다(CLE-INT-MANAGE-RUN).
  @Throttle(OUTBOUND_TEST_THROTTLE)
  @Post(':id/rotate')
  @Roles('editor')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '자격 증명 교체(rotate)',
    description:
      '저장된 자격 증명을 새 값으로 교체합니다. 새 값으로 연결 테스트를 먼저 실행해 통과해야 저장합니다 — MCP · Email · Database · HTTP · Webhook 은 실제로 접속합니다. 관리자 권한이 필요할 수 있습니다. 분당 20회로 제한됩니다.',
  })
  @ApiParam({ name: 'id', description: '통합 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(IntegrationDto, {
    description: '교체 후 통합 정보 (마스킹된 자격 증명)',
  })
  @ApiBadRequestResponse({
    description:
      '입력값 검증 실패(`VALIDATION_ERROR`, `__` 로 시작하는 자격 증명 키 포함) 또는 자격 증명 유효성 오류, 새 값의 연결 테스트 실패(`INTEGRATION_TEST_FAILED`). 연결 테스트 실패면 `error.message` 는 테스트 결과 문구이고, 결과 코드(`HTTP_AUTH_FAILED` 등)가 있으면 `error.details.testCode` 에 싣는다.',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_EDITOR_OR_ORG_ADMIN })
  @ApiNotFoundResponse({ description: NOT_FOUND_INTEGRATION })
  @ApiTooManyRequestsResponse({ description: OUTBOUND_TEST_LIMITED })
  async rotate(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    // 요청자의 워크스페이스 역할. Organization 통합의 변경 판정(관리자 이상)에 넘긴다.
    @CurrentWorkspaceRole() role: string | null,
    @Body() body: RotateCredentialsDto,
  ) {
    return this.integrationsService.rotate(
      id,
      workspaceId,
      user.sub,
      role,
      body,
    );
  }

  @Post(':id/reauthorize')
  @HttpCode(HttpStatus.OK)
  @Roles('editor')
  @ApiOperation({
    summary: '재인증(reauthorize) 시작',
    description:
      'OAuth 통합의 재인증을 시작합니다. Cafe24 Private 은 재설치 요청을 기록하고 App URL 안내(`cafe24_private_pending`)를 반환합니다. 설치 대기·설치 토큰 없는 Cafe24 Private 과 MakeShop 은 400 입니다.',
  })
  @ApiParam({ name: 'id', description: '통합 UUID', format: 'uuid' })
  @ApiOkWrappedOneOfResponse(OAUTH_REAUTH_RESULT_DTOS, {
    description: OAUTH_REAUTH_RESULT_DESCRIPTION,
  })
  @ApiBadRequestResponse({
    description:
      '코드마다 처방이 다릅니다. CAFE24_PRIVATE_APP_USE_TEST_RUN(설치 대기 Cafe24 Private 통합)은 Cafe24 개발자 센터에서 「테스트 실행」을 누릅니다. CAFE24_PRIVATE_APP_INSTALL_TOKEN_MISSING(설치 토큰이 없는 Cafe24 Private 통합)과 CAFE24_INVALID_MALL_ID · CAFE24_INVALID_APP_TYPE(상점 · 앱 유형이 없는 옛 Cafe24 통합)은 삭제 후 다시 등록합니다. MakeShop 통합은 MAKESHOP_CREDENTIALS_REQUIRED 로 거절되며 역시 삭제 후 다시 등록합니다.',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_EDITOR_OR_ORG_ADMIN })
  @ApiNotFoundResponse({ description: NOT_FOUND_INTEGRATION })
  async reauthorize(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    // 요청자의 워크스페이스 역할. Organization 통합의 변경 판정(관리자 이상)에 넘긴다.
    @CurrentWorkspaceRole() role: string | null,
  ) {
    return this.integrationsService.reauthorize(
      id,
      workspaceId,
      user.sub,
      role,
    );
  }

  @Post(':id/request-scopes')
  @HttpCode(HttpStatus.OK)
  @Roles('editor')
  @ApiOperation({
    summary: '추가 스코프 요청',
    description:
      'OAuth 통합에 추가 스코프를 요청합니다. 설치 토큰이 있는 Cafe24 Private 은 스코프를 저장하고 App URL 안내(`cafe24_private_pending`)를 반환합니다. 토큰 없는 Cafe24 Private 과 MakeShop 은 400 입니다.',
  })
  @ApiParam({ name: 'id', description: '통합 UUID', format: 'uuid' })
  @ApiOkWrappedOneOfResponse(OAUTH_REAUTH_RESULT_DTOS, {
    description: OAUTH_REAUTH_RESULT_DESCRIPTION,
  })
  @ApiBadRequestResponse({
    description:
      '입력값 검증 실패, OAuth 기반 통합이 아님(INTEGRATION_SCOPE_UNSUPPORTED). CAFE24_PRIVATE_APP_INSTALL_TOKEN_MISSING(설치 토큰이 없는 Cafe24 Private 통합)과 CAFE24_INVALID_MALL_ID · CAFE24_INVALID_APP_TYPE(상점 · 앱 유형이 없는 옛 Cafe24 통합)은 삭제 후 다시 등록합니다. MakeShop 통합은 MAKESHOP_CREDENTIALS_REQUIRED 로 거절되며 역시 삭제 후 다시 등록합니다.',
  })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_EDITOR_OR_ORG_ADMIN })
  @ApiNotFoundResponse({ description: NOT_FOUND_INTEGRATION })
  async requestScopes(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    // 요청자의 워크스페이스 역할. Organization 통합의 변경 판정(관리자 이상)에 넘긴다.
    @CurrentWorkspaceRole() role: string | null,
    @Body() body: RequestScopesDto,
  ) {
    return this.integrationsService.requestScopes(
      id,
      workspaceId,
      user.sub,
      role,
      body,
    );
  }

  @Patch(':id/scope')
  // 공개 범위 전환은 관리자 동작이다 — 뷰어도 `ADMIN_REQUIRED` 를 받는다(CLE-INT-MANAGE 「권한」).
  @Roles('admin')
  @ApiOperation({
    summary: '통합 범위 변경',
    description:
      '개인(personal) ↔ 조직(organization) 범위를 변경합니다. 어느 방향이든 관리자 이상 권한이 필요합니다(뷰어 · 편집자는 ADMIN_REQUIRED).',
  })
  @ApiParam({ name: 'id', description: '통합 UUID', format: 'uuid' })
  @ApiOkWrappedResponse(IntegrationDto, {
    description: '범위가 변경된 통합 정보',
  })
  @ApiBadRequestResponse({ description: '입력값 검증 실패' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: forbiddenForRole('admin') })
  @ApiNotFoundResponse({ description: NOT_FOUND_INTEGRATION })
  // 근거: [통합 관리 「에러 코드」](CLE-INT-MANAGE#에러-코드)
  @ApiConflictResponse({
    description:
      'INTEGRATION_OWNER_NOT_MEMBER — 조직 통합을 개인으로 바꾸려는데 통합을 만든 사람이 워크스페이스 멤버가 아님. 통합은 바뀌지 않는다.',
  })
  async updateScope(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    // 요청자의 워크스페이스 역할. Organization 통합의 변경 판정(관리자 이상)에 넘긴다.
    @CurrentWorkspaceRole() role: string | null,
    @Body() body: UpdateScopeDto,
  ) {
    return this.integrationsService.updateScope(
      id,
      workspaceId,
      user.sub,
      role,
      body,
    );
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  // 뷰어도 자기 개인 통합을 지운다(REQ-INTMGMT-051). 라우트 가드는 대상의 공개 범위를 보기 전에 돌므로 Organization
  // 통합의 관리자 검사는 서비스가 대상을 읽은 뒤에 한다(404 → 403 → 409, REQ-INTMGMT-060).
  @Roles('viewer')
  @ApiOperation({
    summary: '통합 삭제',
    description:
      '통합을 영구 삭제합니다. 이 통합을 사용 중인 노드는 실행 시 오류가 발생할 수 있으니 사전에 `/usages`로 확인하세요.',
  })
  @ApiParam({ name: 'id', description: '통합 UUID', format: 'uuid' })
  @ApiNoContentResponse({ description: '삭제 성공' })
  @ApiUnauthorizedResponse({ description: '인증 실패 또는 토큰 만료' })
  @ApiForbiddenResponse({ description: FORBIDDEN_MEMBER_OR_ORG_ADMIN })
  @ApiNotFoundResponse({ description: NOT_FOUND_INTEGRATION })
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @WorkspaceId() workspaceId: string,
    @CurrentUser() user: JwtPayload,
    // 요청자의 워크스페이스 역할. Organization 통합의 변경 판정(관리자 이상)에 넘긴다.
    @CurrentWorkspaceRole() role: string | null,
  ) {
    await this.integrationsService.remove(id, workspaceId, user.sub, role);
  }
}
