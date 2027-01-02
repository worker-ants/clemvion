import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CONNECTION_TEST_UNVERIFIED_REASONS,
  type UnverifiedReason,
} from '../../connection-test-codes';
import type { IntegrationStatus } from '../../entities/integration.entity';

/** 통합(Integration) 응답 DTO. credentials 필드는 마스킹된 상태로 반환됩니다. */
export class IntegrationDto {
  /** 통합 UUID */
  @ApiProperty({ format: 'uuid' })
  id: string;

  /** 소속 워크스페이스 UUID */
  @ApiProperty({ format: 'uuid' })
  workspaceId: string;

  /** 서비스 타입 (예: slack, notion) */
  @ApiProperty({ example: 'slack' })
  serviceType: string;

  /** 통합 이름 */
  @ApiProperty()
  name: string;

  /** 인증 방식 (예: api_key, oauth2) */
  @ApiProperty({ example: 'oauth2' })
  authType: string;

  /** 마스킹된 자격 증명 객체 */
  @ApiProperty({ type: 'object', additionalProperties: true })
  credentials: Record<string, unknown>;

  /** 범위 (personal | organization) */
  @ApiProperty({ enum: ['personal', 'organization'], example: 'personal' })
  scope: string;

  // 근거: [통합 상태와 만료 알림 「상태 전이」](CLE-INT-STATUS#상태-전이)
  /**
   * 상태. `pending_install` 은 Cafe24 Private 앱의 OAuth 미완료 상태이며
   * 노드·AI Agent 에서 사용 불가.
   */
  @ApiProperty({
    enum: ['connected', 'expired', 'error', 'pending_install'],
    example: 'connected',
  })
  status: IntegrationStatus;

  /** 상태 사유 코드 (snake_case). pending_install + callback 실패 시 `oauth_token_exchange_failed` 등 진단 단서. 없으면 null. */
  @ApiProperty({ nullable: true, type: String })
  statusReason: string | null;

  // 저장된 값을 현재 키로 복호화하지 못하면 `null` 로 내린다(`IntegrationsService.toPublic`).
  /** 마지막 에러 요약. callback / 노드 실행 실패의 진단 단서. 없으면 null. */
  @ApiProperty({
    type: 'object',
    nullable: true,
    properties: {
      code: { type: 'string', description: 'UPPER_SNAKE_CASE 에러 코드' },
      message: { type: 'string', description: '사람 친화 메시지' },
      at: { type: 'string', format: 'date-time' },
    },
  })
  lastError: { code?: string; message?: string; at?: string } | null;

  /**
   * Safe-to-expose hints derived from credentials. Frontend must use these
   * instead of `credentials.*` for flow gating — only `meta.appType` is
   * populated today, used to decide Reauthorize button visibility for
   * Cafe24 Private apps (which have no reauthorize entry point).
   */
  @ApiProperty({
    type: 'object',
    properties: {
      appType: {
        type: 'string',
        enum: ['public', 'private'],
        nullable: true,
      },
    },
  })
  meta: { appType: 'public' | 'private' | null };

  /**
   * 자격 증명 복호화 상태. `needs_reauth`는 저장된 envelope을 현재 키로
   * 복호화하지 못한 행이며, UI는 재인증 흐름을 노출해야 한다.
   */
  @ApiProperty({ enum: ['ok', 'needs_reauth'], example: 'ok' })
  credentialsStatus: 'ok' | 'needs_reauth';

  // `lastCheckedAt` · `expiresAt` 선언은 지웠다. 엔티티 컬럼도 채우는 코드도 없어 응답에 한 번도 실린 적이 없다(실측).
  // 토큰 만료 시각은 아래 `tokenExpiresAt` 이 싣는다.

  /** 생성자 UUID */
  @ApiProperty({ format: 'uuid' })
  createdBy: string;

  /** 생성 시각 */
  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  /** 수정 시각 */
  @ApiProperty({ format: 'date-time' })
  updatedAt: string;

  // 근거:
  //   - [통합 관리 「목록과 CRUD」](CLE-INT-MANAGE-API#목록과-crud)
  //   - [통합 상태와 만료 알림 「자동 갱신 통합을 주의 필요에서 뺀다」](CLE-INT-STATUS#자동-갱신-통합을-주의-필요에서-뺀다)
  /**
   * 자동 갱신 가능 통합 식별자 (derived 가상 필드, DB 컬럼 아님).
   * `ServiceDefinition.supportsTokenAutoRefresh` (service registry)
   * 에서 매 응답 시점에 계산. 현재 cafe24·makeshop 만 true,
   * google(갱신 경로 없음)·github(Refresh ✗) 포함 그 외는 false.
   * UI 의 attention/expiring 술어 제외, 상세 페이지 헤더의 "Auto-renews"
   * 보조 라벨, Reauthorize hover 안내 분기 신호로 사용된다.
   */
  @ApiProperty({ type: 'boolean', example: true })
  autoRefresh: boolean;

  // ── 아래 필드는 **이미 응답에 실려 나가고 있었다** — 컨트롤러가 엔티티를 그대로
  // 반환하기 때문이다. §5.5 응답-계약 스윕이 "선언되지 않은 키" 로 검출했고,
  // 프런트엔드가 실제로 소비하므로 빼면 계약 회귀다. 선언을 실제에 맞춘다.
  //
  // 전부 **엔티티 컬럼이라 응답에 상시 존재**한다 → §5.5 의 기본형
  // (`@ApiProperty` + 컬럼이 nullable 이면 `nullable: true`). `@ApiPropertyOptional`
  // 은 `required: false` 의 별칭이라 상시 존재 필드에 쓰면 "상시 존재" 와 모순된다.

  // `appUrl` 은 엔티티 컬럼이 아니지만 **상시 존재**한다 — `IntegrationsService.toPublic`
  // 이 `{ appType: null, appUrl: null }` 기저값 위에 얹으므로, 채우는 통합이 아니면
  // `null` 이 실린다. 그래서 키 생략형이 아니라 §5.5 기본형이다.
  //
  // (첫 판은 키 생략형으로 적었다가 e2e 계약 대조가 `appUrl [null] 키 생략형인데 null 이
  //  왔다` 로 잡았다 — 검증자가 제 선언을 반증한 자리다.)

  // 근거: [통합 관리 「목록과 CRUD」](CLE-INT-MANAGE-API#목록과-crud)
  /**
   * 설치용 App URL — `${APP_URL}/api/3rd-party/<provider>/install/:installToken`.
   *
   * **Cafe24 Private** (`app_type='private'`) 과 **MakeShop ShopStore 설치 통합** 두
   * 갈래가 채운다. 그 외 통합과 `install_token` 이 없는 행은 `null`.
   */
  @ApiProperty({ nullable: true, type: String, example: null })
  appUrl: string | null;

  /** 쇼핑몰 식별자 — cafe24/makeshop 계열에서만 채워진다 (없으면 `null`) */
  @ApiProperty({ nullable: true, type: String })
  mallId: string | null;

  /** 액세스 토큰 만료 시각 (없으면 `null`) */
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  tokenExpiresAt: string | null;

  /** 자격 증명 최종 회전 시각 (없으면 `null`) */
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  lastRotatedAt: string | null;

  /**
   * Cafe24 Private 재설치 대기 표시(시각 값). 권한 추가 · 재인증이 남기고 App URL 로 OAuth 를 마치면 `null` 로 돌아간다.
   * 값이 있으면 상세 화면이 Cafe24 에서 「테스트 실행」을 누르라고 안내한다. 표시는 남긴 뒤 24시간 동안만 유효하다 —
   * 그 뒤에는 서버가 `null` 로 내려 준다(DB 값은 남는다). 그 외 통합은 늘 `null`.
   */
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  reinstallRequestedAt: string | null;

  /** 최종 사용 시각 (없으면 `null`) */
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  lastUsedAt: string | null;
}

/** 지원 서비스 카탈로그 엔트리 */
export class ServiceCatalogEntryDto {
  @ApiProperty({ example: 'slack' })
  serviceType: string;

  @ApiProperty({ example: 'Slack' })
  label: string;

  @ApiProperty({ type: [String], example: ['oauth2', 'webhook'] })
  authTypes: string[];

  @ApiPropertyOptional()
  description?: string;

  @ApiPropertyOptional({ type: [String] })
  scopes?: string[];
}

/** 서비스 카탈로그 응답 */
export class ServiceCatalogDto {
  @ApiProperty({ type: [ServiceCatalogEntryDto] })
  services: ServiceCatalogEntryDto[];
}

// 근거:
//   - [통합 관리 「사용처와 활동 API」](CLE-INT-MANAGE-API#사용처와-활동-api)
//   - [통합 관리 「활동 탭의 API 라벨은 카탈로그 엔드포인트와 프런트엔드 i18n 으로 그린다」](CLE-INT-MANAGE-DETAIL#활동-탭의-api-라벨은-카탈로그-엔드포인트와-프런트엔드-i18n-으로-그린다)
/**
 * 통합별 API operation 카탈로그 한 행.
 * `key` 는 활동 로그 `api_label` 의 join key (cafe24 의 경우
 * `cafe24.<resource>.<operation>`). `labelKey`/`descriptionKey` 는
 * frontend i18n dict 의 lookup key — 백엔드는 i18n 결과를 직접 반환하지
 * 않는다 (UI 언어 변경 시 stale 회귀 방지).
 */
export class OperationCatalogEntryDto {
  @ApiProperty({ example: 'cafe24.order.order_list' })
  key: string;

  @ApiProperty({ example: 'GET' })
  method: string;

  @ApiProperty({ example: '/admin/orders' })
  path: string;

  @ApiProperty({ example: 'cafe24.order.order_list' })
  labelKey: string;

  @ApiProperty({
    example: 'cafe24.order.order_list.description',
    required: false,
  })
  descriptionKey?: string;
}

/**
 * `GET /api/integrations/services/:type/catalog` 응답 shape.
 * 기존 `ServiceCatalogDto` (서비스 종류 목록) 와 명확히 구분되도록 `Operation`
 * 접두 — 이 카탈로그는 "특정 서비스 타입이 노출하는 operation 목록".
 * 초기엔 cafe24 만 채워 반환하고 다른 서비스는 빈 배열.
 */
export class OperationCatalogDto {
  @ApiProperty({ type: [OperationCatalogEntryDto] })
  operations: OperationCatalogEntryDto[];
}

/** MCP `tools/list` 미리보기 — 등록 UI 의 capability 카운트 표시용 */
export class McpConnectionPreviewDto {
  @ApiProperty({ required: false, description: '서버가 노출하는 도구 수' })
  toolCount?: number;

  @ApiProperty({ description: '서버가 resources capability 를 보고했는지' })
  resourceSupported: boolean;

  @ApiProperty({ description: '서버가 prompts capability 를 보고했는지' })
  promptSupported: boolean;
}

/** 자격 증명 사전 검증 결과 */
export class PreviewTestResultDto {
  @ApiProperty()
  success: boolean;

  @ApiProperty()
  message: string;

  /**
   * 실패 분류 코드. `MCP_*` · `EMAIL_*` · `DB_*` · `HTTP_*` 등이며, 성공 응답에는 실리지 않습니다.
   * 형제 {@link TestConnectionResultDto} 와 같은 필드다 — 두 엔드포인트가 같은 `dispatchTest` 결과를 돌려준다.
   */
  @ApiPropertyOptional()
  code?: string;

  /**
   * MCP service_type 한정 — 성공 시 서버가 보고한 capabilities 객체 그대로.
   * 다른 service_type 에서는 생략된다.
   */
  @ApiProperty({
    required: false,
    additionalProperties: true,
    description: 'MCP capabilities (mcp service_type only)',
  })
  capabilities?: Record<string, unknown>;

  /** MCP service_type 한정 — 성공 시 서버 이름·버전 */
  @ApiProperty({
    required: false,
    additionalProperties: true,
    description: 'MCP server identity (mcp service_type only)',
  })
  serverInfo?: { name: string; version: string };

  /** MCP service_type 한정 — 등록 UI 의 capability 미리보기 */
  @ApiProperty({ required: false, type: McpConnectionPreviewDto })
  preview?: McpConnectionPreviewDto;

  /**
   * 성공했지만 자격 증명을 확인하지 못했을 때만 `false` 로 실립니다. 확인했거나 실패했으면 실리지 않습니다. `success` 는 그대로
   * `true` 라 저장을 막지 않습니다.
   */
  @ApiPropertyOptional({ type: Boolean, example: false })
  verified?: boolean;

  /** 자격 증명을 확인하지 못한 이유. `verified: false` 와 함께 실립니다. */
  @ApiPropertyOptional({
    enum: Object.values(CONNECTION_TEST_UNVERIFIED_REASONS),
    enumName: 'ConnectionTestUnverifiedReason',
  })
  unverifiedReason?: UnverifiedReason;

  /**
   * 받은 HTTP 상태 코드. 웹훅 테스트가 성공했을 때와 HTTP 테스트가 4xx 때문에 자격 증명을 확인하지 못했을 때만 실립니다.
   * 웹훅은 서버에 닿으면 성공이라 4xx · 5xx 일 수 있고, 경로와 인증이 맞는지는 확인하지 않습니다.
   */
  @ApiPropertyOptional()
  statusCode?: number;
}

// 근거: [OAuth 연결과 토큰 갱신 「oauth/begin 요청과 응답」](CLE-INT-OAUTH#oauthbegin-요청과-응답)
/**
 * OAuth 시작 결과 — 세 가지 분기.
 *
 * 1. 일반 흐름 (google/github/cafe24 Public): `OAuthBeginPopupResultDto`
 *    = `{ authUrl, state }`. 사용자 브라우저를 authorize URL 로 보낸다.
 * 2. Cafe24 Private 흐름: `OAuthBeginCafe24PendingResultDto`
 *    = `{ mode: 'cafe24_private_pending', integrationId, appUrl,
 *    callbackUrl, scopesAdded? }`. Cafe24 가 OAuth flow 를 시작하므로
 *    우리는 사용자에게 등록할 URL 만 반환. 새 등록(`oauth/begin`)은 새
 *    pending_install 행의 URL 이고, 이미 설치를 마친 통합의
 *    재인증(`:id/reauthorize`) · 권한 추가(`:id/request-scopes`)는 재설치 요청
 *    (`reinstall_requested_at`)을 남기고 같은 App URL 을 돌려준다. 사용자가
 *    Cafe24 에서 「테스트 실행」을 누르면 그 URL 이 OAuth 로 보낸다.
 * 3. MakeShop 흐름: `OAuthBeginMakeshopPendingResultDto`
 *    = `{ mode: 'makeshop_pending_install', integrationId, appUrl,
 *    callbackUrl, scope }`. 상점 식별자(`shop_uid`)는 설치 단계에서야 알려져
 *    OAuth 를 먼저 시작하지 않는다. 사용자에게 MakeShop 파트너센터에 등록할
 *    URL 만 돌려준다.
 *
 * Swagger 표현 — 세 분기를 명시적으로 보여주기 위해 controller 가
 * `ApiOkWrappedOneOfResponse([Popup, Cafe24Pending, MakeshopPending], ...)` 를
 * 사용해 `data: oneOf` 스키마로 문서화한다.
 */
export class OAuthBeginPopupResultDto {
  /** OAuth provider 인증 URL. 사용자 브라우저를 이 URL 로 redirect. */
  @ApiProperty({ description: 'OAuth provider 인증 URL' })
  authUrl!: string;

  /** CSRF 방지용 state 토큰. */
  @ApiProperty({ description: 'CSRF 방지용 state 토큰' })
  state!: string;
}

export class OAuthBeginCafe24PendingResultDto {
  /** 분기 식별자 — Cafe24 Private 앱 install 흐름. */
  @ApiProperty({
    enum: ['cafe24_private_pending'],
    description:
      'Cafe24 Private 앱 install 흐름 — 새 등록의 설치 안내 또는 기존 통합의 재설치 요청 안내(재인증 · 권한 추가). 일반 흐름에서는 본 DTO 가 아닌 OAuthBeginPopupResultDto 가 반환된다.',
  })
  mode!: 'cafe24_private_pending';

  /** 대상 통합 ID. 새 등록은 새 pending_install 행, 재인증 · 권한 추가는 기존 행. */
  @ApiProperty({
    format: 'uuid',
    description:
      '대상 통합 ID. 새 등록은 새 pending_install 행, 재인증 · 권한 추가는 기존 행',
  })
  integrationId!: string;

  /**
   * 사용자가 Cafe24 Developers 의 "App URL" 에 등록할 URL.
   * Cafe24 "테스트 실행" 이 이 URL 을 호출.
   */
  @ApiProperty({ description: 'Cafe24 Developers "App URL" 등록용 URL' })
  appUrl!: string;

  /**
   * 사용자가 Cafe24 Developers 의 "Redirect URI" 에 등록할 URL.
   * OAuth authorize 후 Cafe24 가 이 URL 로 redirect.
   */
  @ApiProperty({ description: 'Cafe24 Developers Redirect URI 등록용 URL' })
  callbackUrl!: string;

  /**
   * request-scopes 진입점에서 scopes 가 변경된 경우의 추가 분량.
   * `request_scopes` mode 에서만 채워진다.
   */
  @ApiProperty({ required: false, type: [String] })
  scopesAdded?: string[];

  /**
   * `oauth/begin`(`new`)이 만들거나 다시 쓴 행의 공개 범위. 다시 쓴 행이면 요청 본문의 `scope` 와
   * 다를 수 있다. 재인증 · 권한 추가의 재설치 요청 안내에는 없다.
   */
  @ApiProperty({
    required: false,
    enum: ['personal', 'organization'],
    description:
      'oauth/begin new 모드가 만들거나 다시 쓴 설치 대기 행의 공개 범위. 다시 쓴 행이면 요청한 공개 범위와 다를 수 있다. 재인증 · 권한 추가 응답에는 없다',
  })
  scope?: string;
}

export class OAuthBeginMakeshopPendingResultDto {
  /** 분기 식별자 — MakeShop 설치 흐름. */
  @ApiProperty({
    enum: ['makeshop_pending_install'],
    description:
      'MakeShop 설치 흐름 — 파트너센터에 등록할 URL 을 안내한다. 일반 흐름에서는 본 DTO 가 아닌 OAuthBeginPopupResultDto 가 반환된다.',
  })
  mode!: 'makeshop_pending_install';

  /** 대상 통합 ID. 새 설치 대기 행이거나 다시 쓴 설치 대기 행. */
  @ApiProperty({
    format: 'uuid',
    description: '대상 통합 ID. 새로 만들었거나 다시 쓴 설치 대기 행',
  })
  integrationId!: string;

  /** MakeShop 파트너센터 ShopStore 앱의 "App URL" 에 등록할 URL. */
  @ApiProperty({ description: 'MakeShop 파트너센터 App URL 등록용 URL' })
  appUrl!: string;

  /** MakeShop 파트너센터의 "Redirect URI" 에 등록할 URL. */
  @ApiProperty({ description: 'MakeShop 파트너센터 Redirect URI 등록용 URL' })
  callbackUrl!: string;

  /**
   * `oauth/begin`(`new`)이 만들거나 다시 쓴 설치 대기 행의 공개 범위. 다시 쓴 행이면 요청 본문의 `scope` 와
   * 다를 수 있다. 응답에 늘 있다.
   */
  @ApiProperty({
    enum: ['personal', 'organization'],
    description:
      '만들거나 다시 쓴 설치 대기 행의 공개 범위. 다시 쓴 행이면 요청한 공개 범위와 다를 수 있다',
  })
  scope!: string;
}

/** precheck 응답의 식별자 필드 공통 조건 — 두 필드 설명이 같은 문장을 쓴다. */
const PRECHECK_IDENTITY_MASKED =
  '— 다만 충돌 대상이 다른 멤버의 개인(personal) 통합이면 conflict=true 여도 생략한다(spec 통합 §8 · §9.2).';

// 근거:
//   - [통합 관리 「인증·교체·권한」](CLE-INT-MANAGE-API#인증교체권한) 중복 사전 감지(precheck)
//   - [통합 관리 「중복 사전 감지로 상점 식별자 입력 단계에서 미리 알린다」](CLE-INT-MANAGE-LIST#중복-사전-감지로-상점-식별자-입력-단계에서-미리-알린다)
//   - [통합 관리 「권한」](CLE-INT-MANAGE#권한) 남의 개인 통합 식별자 생략
/**
 * Cafe24 mall_id 사전 중복 감지 응답.
 *
 * 프론트엔드가 mall_id 입력 시점에 350ms debounce 로 호출해 inline 경고
 * 배너를 띄우는 read-only endpoint. 동일 (workspaceId, mall_id) cafe24 row 의
 * 상태를 가장 제한적인 것부터 (`connected > pending_install > error > expired`)
 * 반환. 인증 정보 누설 방지를 위해 (id, name, status) 만 노출 — 자격 증명·
 * 토큰·timestamps 비포함.
 *
 * 충돌 대상이 다른 멤버의 개인(personal) 통합이면 `existingIntegrationId` ·
 * `existingName` 을 싣지 않는다 — 충돌 · status 는 그대로 알린다.
 */
export class Cafe24PrecheckResultDto {
  @ApiProperty({
    description:
      '동일 (workspaceId, mall_id) cafe24 통합이 이미 존재하면 true. false 면 begin 호출이 안전.',
  })
  conflict!: boolean;

  @ApiPropertyOptional({
    format: 'uuid',
    description: `충돌 대상 통합의 UUID. conflict=true 일 때만 채워진다 ${PRECHECK_IDENTITY_MASKED}`,
  })
  existingIntegrationId?: string;

  @ApiPropertyOptional({
    description: `충돌 대상 통합의 표시 이름. conflict=true 일 때만 채워진다 ${PRECHECK_IDENTITY_MASKED}`,
  })
  existingName?: string;

  @ApiPropertyOptional({
    enum: ['connected', 'pending_install', 'expired', 'error'],
    description:
      '충돌 대상 통합의 현재 상태. 프론트엔드 inline 안내 메시지 분기 기준.',
  })
  status?: 'connected' | 'pending_install' | 'expired' | 'error';
}

/** 사용처 조회 응답의 노드 항목 */
export class IntegrationUsageNodeDto {
  /** 노드 UUID */
  @ApiProperty({ format: 'uuid' })
  id: string;

  /** 노드 표시 라벨 */
  @ApiProperty()
  label: string;

  /** 노드 타입 (예: http-request, ai-agent) */
  @ApiProperty()
  type: string;

  /**
   * 통합 참조 방식 — 'direct'=노드 config.integrationId,
   * 'mcp'=AI Agent config.mcpServers[].integrationId,
   * 'connection'=SOP 에이전트 config.connections.<서비스 유형>.
   * 한 노드가 여러 경로에 해당하면 direct, mcp, connection 순으로 앞의 값이다.
   */
  @ApiProperty({ enum: ['direct', 'mcp', 'connection'] })
  usageKind: 'direct' | 'mcp' | 'connection';
}

/** 사용처 조회 응답 */
export class IntegrationUsageItemDto {
  @ApiProperty({ format: 'uuid' })
  workflowId: string;

  @ApiProperty()
  workflowName: string;

  /** 워크플로우 활성화 여부. 사용처 목록에서 활성/비활성 구분 표시에 사용. */
  @ApiProperty({ type: Boolean })
  isActive: boolean;

  // 공개 범위 전환 다이얼로그가 쓴다(REQ-INTMGMT-057).
  /**
   * 워크플로우 작성자(`workflow.created_by`)가 통합 소유자(`integration.created_by`)인가. 개인으로 전환하면 `false` 인
   * 워크플로우의 노드는 이 통합을 쓰지 못한다. 작성자 id 는 싣지 않는다.
   */
  @ApiProperty({ type: Boolean })
  authorIsIntegrationOwner: boolean;

  @ApiProperty({ type: [IntegrationUsageNodeDto] })
  nodes: IntegrationUsageNodeDto[];
}

export class IntegrationUsagesDto {
  @ApiProperty({ type: [IntegrationUsageItemDto] })
  usages: IntegrationUsageItemDto[];
}

// 근거: [통합 관리 「사용처와 활동 API」](CLE-INT-MANAGE-API#사용처와-활동-api)
// 서비스가 활동 로그 행(`IntegrationUsageLog`)을 그대로 싣는다. 컬럼이 NOT NULL 인 필드는 required, nullable 인 필드는
// required + nullable 이다. 관계(`integration`)는 불러오지 않아 실리지 않는다.
/** 최근 활동 로그 */
export class IntegrationActivityItemDto {
  /** 활동 로그 UUID */
  @ApiProperty({ format: 'uuid' })
  id: string;

  /** 통합 UUID */
  @ApiProperty({ format: 'uuid' })
  integrationId: string;

  /** 호출한 노드 실행 UUID */
  @ApiProperty({ format: 'uuid' })
  nodeExecutionId: string;

  /** 호출한 워크플로우 UUID */
  @ApiProperty({ format: 'uuid' })
  workflowId: string;

  /** 호출 결과 */
  @ApiProperty({ enum: ['success', 'failed'], example: 'success' })
  status: 'success' | 'failed';

  /** 실패 코드와 메시지. 성공한 호출은 null. */
  @ApiProperty({
    type: 'object',
    nullable: true,
    properties: {
      code: { type: 'string', description: 'UPPER_SNAKE_CASE 에러 코드' },
      message: { type: 'string', description: '사람 친화 메시지' },
    },
  })
  error: { code?: string; message?: string } | null;

  /** 호출 소요 시간(ms) */
  @ApiProperty({ example: 120 })
  durationMs: number;

  /** 호출 시각 */
  @ApiProperty({ format: 'date-time' })
  at: string;

  // 근거: [통합 데이터와 흐름 「호출 API 식별 채우기 규칙」](CLE-INT-DATA#호출-api-식별-채우기-규칙)
  /** 호출된 API 의 catalog key. cafe24 = `cafe24.<resource>.<operation>`. 채우지 않는 통합은 null. */
  @ApiProperty({ nullable: true, type: String })
  apiLabel: string | null;

  // 근거: [통합 데이터와 흐름 「호출 API 식별 채우기 규칙」](CLE-INT-DATA#호출-api-식별-채우기-규칙)
  /** HTTP method / SQL 동사 / `SEND` 등. 채우는 값은 통합마다 다르고 없으면 null. */
  @ApiProperty({ nullable: true, type: String })
  apiMethod: string | null;

  // 근거: [통합 데이터와 흐름 「호출 API 식별 채우기 규칙」](CLE-INT-DATA#호출-api-식별-채우기-규칙)
  /** endpoint path / driver token / SMTP host 등. PII 제거 후 저장. 없으면 null. */
  @ApiProperty({ nullable: true, type: String })
  apiPath: string | null;
}

export class IntegrationActivityDto {
  @ApiProperty({ type: [IntegrationActivityItemDto] })
  items: IntegrationActivityItemDto[];

  @ApiProperty({ type: 'object', additionalProperties: true })
  summary: Record<string, unknown>;
}

// 근거: [MCP 연결 「도구 목록 조회」](CLE-INT-MCP-CONN#도구-목록-조회)
/** MCP 서버가 알린 도구 하나 */
export class McpListedToolDto {
  /** 도구 이름. `tools/call` 에 그대로 쓴다. */
  @ApiProperty({ example: 'create_ticket' })
  name: string;

  /** 서버가 알린 표시 이름. 알리지 않았으면 실리지 않습니다. */
  @ApiPropertyOptional()
  title?: string;

  /** 서버가 알린 설명. 알리지 않았으면 실리지 않습니다. */
  @ApiPropertyOptional()
  description?: string;

  /** 서버가 알린 입력 규격(JSON Schema) */
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: {
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
    },
  })
  inputSchema: Record<string, unknown>;
}

/** MCP 도구 목록 */
export class McpToolListDto {
  /** 서버가 알린 도구 목록 */
  @ApiProperty({ type: [McpListedToolDto] })
  items: McpListedToolDto[];

  /** 도구 500개, 20쪽, 읽기 한도 중 하나에서 멈춰 받지 못한 도구가 남았는지 */
  @ApiProperty()
  truncated: boolean;
}

/** 연결 테스트 결과 */
export class TestConnectionResultDto {
  @ApiProperty()
  success: boolean;

  // `latencyMs` 는 이 DTO 에서도 **발행 생산자가 0건**이었다(실측). 자매
  // `ModelTestConnectionResultDto` 를 고치며 같은 유령을 함께 걷어낸다 — 한쪽만 고치면
  // 같은 거짓 광고가 남는다.

  // 이 선언은 `latencyMs` 의 **정반대 방향** 결함을 닫는다 — 그쪽은 선언만 있고 생산자가
  // 0건이었고, 이쪽은 **생산자가 있는데 선언이 없었다**(`IntegrationTestResult.code`,
  // `integrations.service.ts`). `spec/2-navigation/4-integration.md §9.1` 이 이 엔드포인트의
  // `200 + { success:false, code:'INTEGRATION_INCOMPLETE' }` 를 **이미 문서화**하고 있었으므로
  // spec 이 아니라 DTO 가 낡은 상태였다.
  /**
   * 실패 분류 코드. `MCP_*` · `EMAIL_*` · `DB_*` · `HTTP_*` · `INTEGRATION_INCOMPLETE` 등이며,
   * 성공 응답에는 실리지 않습니다.
   */
  @ApiPropertyOptional()
  code?: string;

  // 서비스 결과 타입(`IntegrationTestResult.message`)이 필수 문자열이라 성공 · 실패 모두 실린다.
  /** 결과 문구. 성공 · 실패 모두 실립니다. */
  @ApiProperty()
  message: string;

  // 아래 셋도 `code` 와 같은 방향의 결함이었다 — `IntegrationTestResult` 가 MCP 성공 시 싣는데(`testMcpTransport`)
  // 선언이 없었고, spec(`4-integration.md §5.6` · `11-mcp-client.md §9`)은 이미 문서화하고 있었다. 선언은 형제
  // `PreviewTestResultDto` 와 같게 둔다 — 두 엔드포인트가 같은 `dispatchTest` 결과를 돌려주므로 다르게 적으면 같은 값을
  // 다르게 광고한다. `serverInfo` 가 닫힌 DTO 가 아니라 열린 맵인 것도 형제와 같은 이유다(SDK 가 `name`·`version` 밖의
  // 키를 실을 수 있다 — 닫으면 응답 계약 검증자가 그 키를 미선언으로 잡는다).

  /**
   * MCP service_type 한정 — 성공 시 서버가 보고한 capabilities 객체 그대로.
   * 다른 service_type 에서는 생략된다.
   */
  @ApiProperty({
    required: false,
    additionalProperties: true,
    description: 'MCP capabilities (mcp service_type only)',
  })
  capabilities?: Record<string, unknown>;

  /** MCP service_type 한정 — 성공 시 서버 이름·버전 */
  @ApiProperty({
    required: false,
    additionalProperties: true,
    description: 'MCP server identity (mcp service_type only)',
  })
  serverInfo?: { name: string; version: string };

  /** MCP service_type 한정 — 성공 시 capability 미리보기 */
  @ApiProperty({ required: false, type: McpConnectionPreviewDto })
  preview?: McpConnectionPreviewDto;

  /**
   * 성공했지만 자격 증명을 확인하지 못했을 때만 `false` 로 실립니다. 확인했거나 실패했으면 실리지 않습니다. `success` 는 그대로
   * `true` 라 저장을 막지 않습니다.
   */
  @ApiPropertyOptional({ type: Boolean, example: false })
  verified?: boolean;

  /** 자격 증명을 확인하지 못한 이유. `verified: false` 와 함께 실립니다. */
  @ApiPropertyOptional({
    enum: Object.values(CONNECTION_TEST_UNVERIFIED_REASONS),
    enumName: 'ConnectionTestUnverifiedReason',
  })
  unverifiedReason?: UnverifiedReason;

  /**
   * 받은 HTTP 상태 코드. 웹훅 테스트가 성공했을 때와 HTTP 테스트가 4xx 때문에 자격 증명을 확인하지 못했을 때만 실립니다.
   * 웹훅은 서버에 닿으면 성공이라 4xx · 5xx 일 수 있고, 경로와 인증이 맞는지는 확인하지 않습니다.
   */
  @ApiPropertyOptional()
  statusCode?: number;

  // `meta` 도 `latencyMs` 와 같은 유령이었다 — 이 DTO 를 쓰는 엔드포인트는 하나
  // (`POST /api/integrations/:id/test`, `integrations.controller.ts`)이고 그 핸들러가 돌려주는
  // `IntegrationTestResult` 에는 `meta` 필드가 **없다**(전수 확인). 같은 서비스의 `meta:`
  // 출현 두 곳은 서비스 카탈로그 조회용 `IntegrationMeta` 라 이 경로와 무관하다.
  //
  // 이 필드를 찾은 경로를 적어 둔다: `code` 를 등재하며 트래커에 *"`meta` 는 방향을 먼저
  // 재라 — 생산자 0건이면 추가가 아니라 제거가 답이다"* 라고 써 둔 선행조건이 그대로 걸렸다.
}
