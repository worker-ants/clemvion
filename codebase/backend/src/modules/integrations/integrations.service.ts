import {
  Injectable,
  Logger,
  BadGatewayException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, DataSource, Repository } from 'typeorm';
import { createTransport } from 'nodemailer';
import pLimit from 'p-limit';
import {
  EMAIL_HOST_BLOCKED_MESSAGE,
  checkSmtpHost,
  guardedSmtpGetSocket,
} from '../../nodes/integration/send-email/smtp-host-guard';
import { SSRF_GUARD_FAILED_CLIENT_MESSAGE } from '../../common/utils/ssrf/outbound-guard';
import {
  findConnectTimeBlock,
  runSsrfPreflight,
} from '../../common/utils/ssrf/guard-outcome';
import { Integration } from './entities/integration.entity';
import {
  lockForIntegrationWrite,
  throwUnlessIntegrationCreateLocked,
} from './integration-owner-write-lock';
import {
  INTEGRATION_USER_PARAM,
  adminRequiredError,
  assertOrgScopeModifiable,
  integrationNotFoundError,
  integrationVisibilityClause,
  isIntegrationVisibleTo,
  type IntegrationModifyAction,
} from './integration-visibility';
import {
  isCafe24PrivateRow,
  isReinstallRequestActive,
} from './reinstall-request';
import { getAppBaseUrl } from '../../common/utils/app-base-url';
import { ADMIN_ROLES } from '../../common/constants/workspace-roles';
import { IntegrationUsageLog } from './entities/integration-usage-log.entity';
import { Node } from '../nodes/entities/node.entity';
import { Workflow } from '../workflows/entities/workflow.entity';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-action.const';
import { IntegrationCacheBus } from '../../common/redis/integration-cache-bus.service';
import {
  IntegrationOAuthService,
  type BeginResult,
} from './integration-oauth.service';
import {
  buildCafe24InstallUrl,
  buildMakeshopInstallUrl,
  buildOauthCallbackUrl,
} from './third-party-oauth.constants';
import { PaginatedResponseDto } from '../../common/dto/paginated-response.dto';
import { pickSortColumn } from '../../common/utils/list-sort';
import {
  ListIntegrationsQueryDto,
  CreateIntegrationDto,
  UpdateIntegrationDto,
  RotateCredentialsDto,
  RequestScopesDto,
  UpdateScopeDto,
  PreviewTestDto,
} from './dto/integration.dto';
import {
  SERVICE_REGISTRY,
  findService,
  findVariant,
  maskCredentials,
  httpDefaultHeaderErrors,
  validateCredentials,
} from './services/service-registry';
import { isUnreadableCredentials } from './services/credentials-transformer';
import {
  isPersonalIntegration,
  judgePersonalIntegrationUse,
  type IntegrationUse,
} from './personal-integration-use';
import {
  loadExecutionUseFacts,
  logPersonalIntegrationUseRejection,
} from './personal-integration-use-facts';
import type {
  ExecutionLookupOptions,
  ExecutionLookupScope,
} from './execution-lookup-scope';
import {
  ConnectionPreview,
  McpTestConnectionService,
} from '../mcp/mcp-test-connection.service';
import {
  type McpListedTool,
  McpToolListService,
} from '../mcp/mcp-tool-list.service';
import { readMcpConnectParams } from '../mcp/mcp-connect-params';
import { MCP_ERROR_CODES } from '../mcp/mcp-error-codes';
import { IntegrationActionRequiredNotifier } from './integration-action-required-notifier.service';
import { clampMessage } from './clamp-message';
import { throwInvalidReferences } from '../../common/utils/reference-in-scope';
import { testDatabaseConnection } from './database-connection-tester';
import { testHttpConnection } from './http-connection-tester';
import { testWebhookConnection } from './webhook-connection-tester';
import { ServerCapabilities, ServerInfo } from '../mcp/mcp-client.service';
import { listAllCafe24Operations } from '../../nodes/integration/cafe24/metadata';
import { listAllMakeshopOperations } from '../../nodes/integration/makeshop/metadata';
import { OperationCatalogDto } from './dto/responses/integration-response.dto';
import {
  CONNECTION_REF_KEYS,
  CONNECTION_REF_NODE_TYPES,
  connectionRefContainment,
} from './node-integration-refs';
import {
  STORE_IDENTIFIER_UNIQUE_CONSTRAINT,
  ALREADY_CONNECTED_BY_SERVICE,
  GENERIC_ALREADY_CONNECTED,
  WORKSPACE_NAME_UNIQUE_CONSTRAINT,
  INTEGRATION_NAME_TAKEN,
  INTEGRATION_OWNER_NOT_MEMBER,
} from './integrations.constants';
import {
  CONNECTION_TEST_CODES,
  type IntegrationTestResultCode,
} from './connection-test-codes';

/**
 * Public shape returned to the integrations UI for both `previewTest` and
 * `testConnection`. `success`/`message` are universal; `capabilities`,
 * `serverInfo`, `preview` are populated only for `service_type='mcp'`.
 */
export interface IntegrationTestResult {
  success: boolean;
  message: string;
  /** Failure code — the connection-test vocabulary ({@link IntegrationTestResultCode}); absent on success. */
  code?: IntegrationTestResultCode;
  capabilities?: ServerCapabilities;
  serverInfo?: ServerInfo;
  preview?: ConnectionPreview;
  /** 받은 HTTP 상태 코드. 웹훅 테스트가 성공했을 때만 싣는다. 성공은 서버에 닿았다는 뜻이라 4xx · 5xx 일 수 있다. */
  statusCode?: number;
}

/**
 * Strategy for performing the per-service transport test invoked from
 * {@link IntegrationsService.dispatchTest}. New services register a tester
 * here so {@link dispatchTest} stays closed against modification.
 */
type TransportTester = (
  authType: string,
  credentials: Record<string, unknown>,
) => Promise<IntegrationTestResult>;

/**
 * Entity-aware variant — receives the persisted Integration row so the tester
 * can use side-effects like proactive token refresh, status transitions, or
 * DB-backed retry state. Registered out-of-band by infrastructure modules
 * that own these side-effects (e.g. Cafe24Module → registers cafe24's
 * `pingConnection` here so IntegrationsModule never has to depend on
 * `nodes/*`). Falls through to {@link TransportTester} when not registered.
 */
export type EntityAwareTester = (
  integration: Integration,
) => Promise<IntegrationTestResult>;

// `__` 로 시작하는 최상위 키는 복호화하지 못한 자격 증명의 표식(`services/credentials-transformer.ts` 의 `__unreadable` ·
// `__original_ciphertext`)이 쓰는 이름이다. 사용자 입력으로 받지 않는다.
const RESERVED_CREDENTIAL_KEY_PREFIX = '__';

/**
 * 생성 · 교체 요청의 `credentials` 최상위에 `__` 로 시작하는 키가 있으면 걸린 키를 모두 적어 400 `VALIDATION_ERROR` 로
 * 거부한다. 그대로 저장하면 `encryptJson` 이 표식으로 보고 `__original_ciphertext` 에 적힌 값을 암호화하지 않고 저장한다
 * (CLE-T-WANRPY). 서버가 만드는 값(OAuth 토큰 등)에는 부르지 않는다.
 */
function assertNoReservedCredentialKeys(
  credentials: Record<string, unknown> | undefined,
): void {
  const problems = Object.keys(credentials ?? {})
    .filter((key) => key.startsWith(RESERVED_CREDENTIAL_KEY_PREFIX))
    .map((key) => ({
      field: `credentials.${key}`,
      message: `credentials.${key} uses a reserved key prefix "${RESERVED_CREDENTIAL_KEY_PREFIX}"`,
    }));
  if (problems.length > 0) throwInvalidReferences(problems);
}

/**
 * 사용자가 보낸 자격 증명의 오류 문구. 필드 규칙은 합친 결과(`merged`)를 보고, HTTP 기본 헤더의 이름과 값은 이번 요청에
 * 든 값(`input`)만 본다. 이미 저장된 헤더 때문에 토큰 교체가 막히지 않게 하려는 것이다.
 */
function credentialInputErrors(
  serviceType: string,
  authType: string,
  merged: Record<string, unknown>,
  input: Record<string, unknown> | undefined,
): string[] {
  return [
    ...validateCredentials(serviceType, authType, merged),
    ...httpDefaultHeaderErrors(serviceType, input),
  ];
}

/** email(SMTP) 연결 테스트의 connection/greeting/socket 공통 타임아웃 (ms). */
const SMTP_TEST_TIMEOUT_MS = 10_000;

/** 통합 목록 정렬 컬럼. 허용 밖 값은 created_at 으로 폴백한다(CONV-URL §4.1 규칙 2). */
const INTEGRATION_SORT_COLUMNS: Record<string, string> = {
  name: 'i.name',
  service_type: 'i.service_type',
  status: 'i.status',
  created_at: 'i.created_at',
  updated_at: 'i.updated_at',
  last_used_at: 'i.last_used_at',
  token_expires_at: 'i.token_expires_at',
};

/**
 * 프로세스 안에서 동시에 도는 연결 테스트의 상한 — transport 테스터(mcp · email · database · http · webhook)와 entity tester
 * (`registerEntityTester`, 지금은 Cafe24 · MakeShop)가 **한 줄을 공유**한다. 넘는 요청은 줄을 선다.
 *
 * 연결 테스트는 사용자가 준 host 를 `dns.lookup` 으로 푼다(SSRF 가드 · 드라이버 · `fetch`). `dns.lookup` 은 libuv
 * 스레드풀(기본 4)을 쓰고 Node 쪽 타임아웃 옵션이 없다 — 스레드는 libc resolver 가 포기할 때까지 잡힌다(backend 이미지
 * `node:24-alpine`(musl)에서 응답 없는 네임서버로 실측 5.0초 뒤 `EAI_AGAIN`, 2026-09-19). 그런 테스트가 겹치면 풀이 차서
 * 같은 풀을 쓰는 무관한 작업(`fs` · `crypto` · `zlib`)까지 멈춘다 — `@Throttle` 은 요청 **속도**만 묶고 동시 **개수**는
 * 묶지 않는다. 슬롯은 영구히 잡히지 않는다: Database 는 가드 lookup(5) · 연결(10) · 쿼리(10) · 닫기(1) 상한의 합(약 26초),
 * HTTP 는 가드 lookup(5)과 리다이렉트 체인 전체에 걸린 10초 신호, 그리고 신호가 끝나기 직전에 시작한 홉 가드 lookup 하나(5)
 * 까지(약 20초)다. 웹훅은 리다이렉트를 따라가지 않아 가드 lookup(5)과 10초 신호(약 15초)다.
 * Database · HTTP · 웹훅 테스트는 lookup 을 한 번에 하나씩 한다(가드 → 연결, 리다이렉트 홉마다 순차) — 그 셋만 보면 이 상한이
 * 테스트가 쥘 수 있는 스레드 수이고, 풀의 절반으로 둬 나머지를 남긴다. MCP 는 SDK 가 연결 중 요청을 겹치는지 재지
 * 않았으므로 테스트 하나가 스레드를 둘 이상 쥘 수 있다(그래도 테스트 수에 비례해 묶인다). 타임아웃을 거는 것으로는
 * 안 된다 — 응답만 끊을 뿐 스레드는 lookup 이 끝날 때까지 잡혀 있다.
 *
 * MCP 도구 목록 조회(`listMcpTools`)도 이 줄을 함께 쓴다. 슬롯을 얻은 뒤의 전체 한도는 `MCP_CALL_TIMEOUT_MS`(기본
 * 30초)이고 닫기에 최대 1초가 더 든다. 데이터베이스 연결 테스트가 잡는 시간과 비슷하다.
 *
 * 지금의 entity tester 둘은 호스트가 `*.cafe24api.com` · `connect.makeshop.co.kr` 로 고정이라 이 위험이 없지만, 확장점으로
 * 들어오는 테스터가 사용자 host 를 받을 수 있으므로 기본적으로 같은 상한에 묶는다.
 */
export const CONNECTION_TEST_MAX_CONCURRENCY = 2;

const UNREADABLE_CREDENTIALS_MESSAGE =
  'Credentials cannot be decrypted with the current key. Reconnect to rebuild this integration.';

/** 저장한 값을 고쳐도 풀리지 않는 도구 목록 조회 실패. 에러 봉투의 상태가 502 다. */
const MCP_SERVER_SIDE_FAILURES: ReadonlySet<string> = new Set([
  MCP_ERROR_CODES.CONNECT_FAILED,
  MCP_ERROR_CODES.LIST_FAILED,
  MCP_ERROR_CODES.TIMEOUT,
  MCP_ERROR_CODES.READ_LIMIT_EXCEEDED,
]);

/**
 * `integration_usage_log.api_{label,method,path}` 컬럼의 길이 제약 (각각 128/8/256)
 * 을 넘는 입력은 끝에 `…` (U+2026) 를 부착해 잘라 저장한다. SoT:
 * `spec/conventions/cafe24-api-metadata.md §7.5` 와 INT-US-05. `clampMessage` 와
 * 달리 ellipsis 가 들어가는 이유는 UI 가 잘린 사실을 사용자에게 시각적으로
 * 노출하기 위함 (path 가 미묘하게 다르게 보이면 디버깅 혼란을 막을 수 있다).
 */
function clampApiField(
  raw: string | null | undefined,
  max: number,
): string | null {
  if (raw === null || raw === undefined) return null;
  if (raw.length === 0) return null;
  if (raw.length <= max) return raw;
  if (max <= 1) return raw.slice(0, max);
  return raw.slice(0, max - 1) + '…';
}

/**
 * provider operation 메타데이터 리스트를 `OperationCatalogDto` 로 투영한다.
 * cafe24·makeshop 의 catalog key 조립이 동일해 (`<provider>.<resource>.<id>`)
 * 단일 헬퍼로 묶는다 — `key`/`labelKey` 동일성과 `descriptionKey` suffix
 * 규칙을 한곳에서 보장. 새 provider 추가 시 분기 한 줄만 늘리면 된다.
 */
function buildOperationCatalog(
  provider: 'cafe24' | 'makeshop',
  ops: ReadonlyArray<{
    resource: string;
    operation: { id: string; method: string; path: string };
  }>,
): OperationCatalogDto {
  const operations = ops.map(({ resource, operation }) => {
    const key = `${provider}.${resource}.${operation.id}`;
    return {
      key,
      method: operation.method,
      path: operation.path,
      labelKey: key,
      descriptionKey: `${key}.description`,
    };
  });
  return { operations };
}

export const API_LABEL_MAX = 128;
export const API_METHOD_MAX = 8;
export const API_PATH_MAX = 256;

/**
 * 노드가 통합을 참조하는 방식. `direct` 는 노드 `config.integrationId`, `mcp` 는 AI 에이전트 `config.mcpServers[].integrationId`,
 * `connection` 은 SOP 에이전트 `config.connections.<서비스 유형>` 이다. 여러 경로에 걸리면 이 순서로 앞의 값이다(REQ-INTMGMT-018).
 */
export type IntegrationUsageKind = 'direct' | 'mcp' | 'connection';

export interface IntegrationUsageNode {
  id: string;
  label: string;
  type: string;
  usageKind: IntegrationUsageKind;
}

export interface IntegrationUsageWorkflow {
  workflowId: string;
  workflowName: string;
  isActive: boolean;
  /** 워크플로우 작성자가 통합 소유자인가(REQ-INTMGMT-057). 작성자 id 는 싣지 않는다. */
  authorIsIntegrationOwner: boolean;
  nodes: IntegrationUsageNode[];
}

export type CredentialsStatus = 'ok' | 'needs_reauth';

/**
 * Safe-to-expose hints derived from credentials. Frontend must use these
 * instead of poking at the encrypted `credentials` blob — e.g. for deciding
 * whether the Reauthorize button is enabled (Cafe24 Private apps have no
 * reauthorize entry point). Only Cafe24 currently emits anything here.
 */
export interface IntegrationMeta {
  appType: 'public' | 'private' | null;
}

/**
 * Service-specific derived fields exposed on the API response — `meta.appType`
 * (this `IntegrationMeta`) plus the top-level `appUrl` (built in `toPublic`).
 * C-6: these were cafe24-hardcoded; now each service registers its own
 * derivation fn in {@link INTEGRATION_DERIVED_REGISTRY} keyed by `serviceType`.
 */
export interface IntegrationDerivedFields {
  appType: IntegrationMeta['appType'];
  /**
   * Actionable install/App URL for the integration's detail page, or `null`.
   * cafe24 Private 통합은 `${APP_URL}/api/3rd-party/cafe24/install/:installToken`.
   * makeshop ShopStore 설치 URL 은 Phase 3 (install controller) 에서 채운다.
   */
  appUrl: string | null;
}

/**
 * Context threaded into a service's derivation fn for fields that need
 * request-time inputs not present on the entity itself (the configured app
 * base URL, the install token, etc.). `buildIntegrationMeta` (appType-only,
 * standalone) passes no context — only `toPublic` supplies it when it also
 * needs `appUrl`.
 */
export interface IntegrationDerivedContext {
  appBaseUrl: string;
}

/**
 * Per-service derivation of {@link IntegrationDerivedFields}. Registered by
 * `serviceType` so adding a provider no longer means editing a cafe24-shaped
 * `if` chain. Each fn receives the entity (with already-decrypted credentials)
 * and an optional context; it returns only the fields it owns — callers merge
 * over a `{ appType: null, appUrl: null }` baseline. Implementations assume
 * `credentials` is readable (the dispatcher short-circuits unreadable rows to
 * the all-null baseline before calling).
 *
 * SoT: spec/2-navigation/4-integration.md §9.2 (C-6 derived-field 일반화),
 * spec/4-nodes/4-integration/5-makeshop.md §9.8.
 */
/**
 * The minimal entity shape a derivation fn reads. `installToken` is optional so
 * the standalone `buildIntegrationMeta` (appType-only, no install URL) can pass
 * a row projection without it.
 */
type DerivedEntityInput = Pick<Integration, 'serviceType' | 'credentials'> & {
  installToken?: Integration['installToken'];
};

/**
 * 행에 install_token 이 있는가 — App URL(`appUrl`)의 유무와 같다. 파생 필드 두 서비스(cafe24 · makeshop)와
 * {@link isCafe24PrivateWithInstallToken} 가 같은 판정을 쓴다. 프런트엔드는 이 판정을 응답의 `appUrl` 유무로
 * 읽는다(`reauthorize.ts` 의 `no_app_url`) — 조건을 바꾸면 그쪽의 비활성 사유도 함께 본다.
 */
function hasInstallToken<T extends { installToken?: string | null }>(
  entity: T,
): entity is T & { installToken: string } {
  return (
    typeof entity.installToken === 'string' && entity.installToken.length > 0
  );
}

type IntegrationDerivedFn = (
  entity: DerivedEntityInput,
  ctx?: IntegrationDerivedContext,
) => Partial<IntegrationDerivedFields>;

const DERIVED_BASELINE: IntegrationDerivedFields = {
  appType: null,
  appUrl: null,
};

export const INTEGRATION_DERIVED_REGISTRY = new Map<
  string,
  IntegrationDerivedFn
>([
  // cafe24 — behavior-preserving: appType from credentials.app_type, appUrl
  // for Private apps with an install_token (verbatim from the old hardcoded
  // paths). spec/2-navigation/4-integration.md §4.2 + §9.1 + Rationale
  // "Cafe24 App URL 상세 페이지 표시".
  [
    'cafe24',
    (entity, ctx): Partial<IntegrationDerivedFields> => {
      const appTypeRaw = entity.credentials?.app_type;
      const appType =
        appTypeRaw === 'public' || appTypeRaw === 'private' ? appTypeRaw : null;
      let appUrl: string | null = null;
      if (appType === 'private' && ctx && hasInstallToken(entity)) {
        appUrl = buildCafe24InstallUrl(ctx.appBaseUrl, entity.installToken);
      }
      return { appType, appUrl };
    },
  ],
  // makeshop — no app_type (confidential-client single form). appUrl is the
  // ShopStore install App URL (`${APP_URL}/api/3rd-party/makeshop/install/
  // :installToken`), built when the row has an install_token (Phase 3 install
  // controller now exists). autoRefresh / mall_id (=shop_uid) projection flow
  // through the generic service-registry paths, not here.
  // spec/2-navigation/4-integration.md §5.9 설치(ShopStore) + makeshop node §9.8.
  [
    'makeshop',
    (entity, ctx): Partial<IntegrationDerivedFields> => {
      let appUrl: string | null = null;
      if (ctx && hasInstallToken(entity)) {
        appUrl = buildMakeshopInstallUrl(ctx.appBaseUrl, entity.installToken);
      }
      return { appType: null, appUrl };
    },
  ],
]);

/**
 * Compute the full set of service-specific derived fields for a row. Unreadable
 * credentials short-circuit to the all-null baseline (no decrypt → no peek, and
 * appUrl needs app_type which we cannot read). Services without a registry
 * entry also get the baseline.
 */
export function buildDerivedFields(
  entity: DerivedEntityInput,
  ctx?: IntegrationDerivedContext,
  credsUnreadable: boolean = isUnreadableCredentials(entity.credentials),
): IntegrationDerivedFields {
  if (credsUnreadable) return { ...DERIVED_BASELINE };
  const fn = INTEGRATION_DERIVED_REGISTRY.get(entity.serviceType);
  if (!fn) return { ...DERIVED_BASELINE };
  return { ...DERIVED_BASELINE, ...fn(entity, ctx) };
}

/**
 * Build the safe-to-expose meta hints (`appType`). Thin wrapper over
 * {@link buildDerivedFields} that projects out just the `meta` slice — kept as
 * a named export so existing callers/tests stay stable. `credsUnreadable` lets
 * the caller skip a duplicate `isUnreadableCredentials` call.
 *
 * Pure helper (no class state) — directly unit-testable.
 */
export function buildIntegrationMeta(
  entity: DerivedEntityInput,
  credsUnreadable: boolean = isUnreadableCredentials(entity.credentials),
): IntegrationMeta {
  // appType needs no context — install URL is the only ctx-dependent field.
  const { appType } = buildDerivedFields(entity, undefined, credsUnreadable);
  return { appType };
}

/**
 * App URL 이 있는 Cafe24 Private 통합인가 — 권한 추가 · 재인증이 begin 대신 App URL 안내(`cafe24_private_pending`)로
 * 가는 조건이다. install_token 이 없는 행(설치 시간 초과)은 App URL 이 없어 이 경로를 탈 수 없다.
 */
function isCafe24PrivateWithInstallToken(
  entity: Integration,
): entity is Integration & { installToken: string } {
  return isCafe24PrivateRow(entity) && hasInstallToken(entity);
}

/**
 * Cafe24 Private 행이면 begin 을 부르기 전에 거절한다. Private 이 아닌 행은 아무것도 하지 않고 돌아온다.
 *
 * **호출 전제**: App URL 안내로 보낼 수 있는 Private 행(`isCafe24PrivateWithInstallToken`)은 호출부가 먼저 처리해 이미 빠졌다.
 * 그래서 여기 오는 Private 행은 설치 토큰이 없는 행이거나(권한 추가 · 재인증 공통) 설치 대기 행(재인증만)이다. 이 호출을 앞의
 * 분기보다 위로 옮기면 정상 흐름이 막힌다.
 *
 * begin 은 Private 의 OAuth 를 시작하지 못하고 저장된 자격 증명을 받지 않으므로 그대로 넘기면 원인과 상관없는 코드
 * (`CAFE24_PRIVATE_APP_CREDENTIALS_REQUIRED`)가 난다. install_token 이 없는 행(설치 시간 초과 · 토큰 보존 전 옛 행)은
 * App URL 이 없어 삭제 후 재등록만 남는다. 설치 대기 행은 App URL 이 이미 OAuth 로 보내므로 「테스트 실행」을 안내한다.
 * 근거: [OAuth 연결과 토큰 갱신 「통합 재인증과 추가 권한 요청」](CLE-INT-OAUTH#통합-재인증과-추가-권한-요청),
 * Rationale 「begin 으로 갈 수 없는 Cafe24 Private 행은 서비스가 먼저 거절한다 (2026-10-15)」.
 */
function rejectCafe24PrivateRowBeforeBegin(entity: Integration): void {
  if (!isCafe24PrivateRow(entity)) return;
  if (!hasInstallToken(entity)) {
    throw new BadRequestException({
      code: 'CAFE24_PRIVATE_APP_INSTALL_TOKEN_MISSING',
      message:
        'This private Cafe24 integration has no install token (App URL) — delete it and register it again',
    });
  }
  throw new BadRequestException({
    code: 'CAFE24_PRIVATE_APP_USE_TEST_RUN',
    message:
      'Private Cafe24 apps cannot be reauthorized via this endpoint — trigger "테스트 실행" on Cafe24 Developers to restart the install flow',
  });
}

/**
 * `:id/reauthorize` · `:id/request-scopes` 가 begin 에 넘길 Cafe24 상점 식별자와 앱 유형. begin 의 Cafe24 검증은 상점(`mall_id`)과 앱 유형
 * (`app_type`)을 `providerMeta` 에서 읽는다. 다른 서비스는 메타를 넘기지 않는다.
 * 근거: [OAuth 연결과 토큰 갱신 「통합 재인증과 추가 권한 요청」](CLE-INT-OAUTH#통합-재인증과-추가-권한-요청),
 * Rationale 「`:id/reauthorize`·`:id/request-scopes` 는 Cafe24 상점 식별자와 앱 유형을 같은 함수로 만든다 (2026-10-15)」.
 */
function buildCafe24BeginMeta(
  entity: Integration,
): Record<string, unknown> | undefined {
  if (entity.serviceType !== 'cafe24') return undefined;
  return {
    mall_id: entity.credentials.mall_id,
    app_type: entity.credentials.app_type,
  };
}

/** 권한 추가 · 재인증이 돌려주는 Cafe24 Private App URL 안내. 권한 추가는 여기에 `scopesAdded` 를 더한다. */
function buildCafe24PrivatePendingResult(
  integrationId: string,
  installToken: string,
): Extract<BeginResult, { mode: 'cafe24_private_pending' }> {
  const appBaseUrl = getAppBaseUrl();
  return {
    mode: 'cafe24_private_pending',
    integrationId,
    appUrl: buildCafe24InstallUrl(appBaseUrl, installToken),
    callbackUrl: buildOauthCallbackUrl(appBaseUrl, 'cafe24'),
  };
}

export type PublicIntegration = Omit<
  Integration,
  | 'credentials'
  | 'installToken'
  | 'installTokenIssuedAt'
  | 'consecutiveNetworkFailures'
> & {
  credentials: Record<string, unknown>;
  credentialsStatus: CredentialsStatus;
  meta: IntegrationMeta;
  /**
   * Cafe24 Private 통합 한정의 actionable URL. Cafe24 Developers Console
   * 의 "앱 URL" 갱신용으로 상세 페이지의 Cafe24 App URL 카드가 노출한다.
   * `${APP_URL}/api/3rd-party/cafe24/install/:installToken` 형식이며,
   * 그 외 통합은 항상 `null`. `installToken` 은 본 URL 의 path segment 안
   * 에만 존재하며 별도 필드로 노출되지 않는다 (식별자 분산 방지 —
   * spec/2-navigation/4-integration.md Rationale "Cafe24 App URL 상세
   * 페이지 표시" 참조).
   */
  appUrl: string | null;
  /**
   * Derived 가상 필드 — `ServiceDefinition.supportsTokenAutoRefresh`
   * (`service-registry.ts`) 에서 매 응답 시점에 계산. DB 컬럼 아님.
   * UI 의 attention/expiring 술어, 상세 페이지 헤더의 "Auto-renews"
   * 보조 라벨, Reauthorize hover 안내 분기 신호.
   *
   * spec/2-navigation/4-integration.md §9.1 + Rationale "자동 갱신 통합을
   * attention 술어에서 제외 (2026-05-17)" + spec/1-data-model.md §2.10
   * "응답 DTO 전용 derived 필드".
   */
  autoRefresh: boolean;
};

/**
 * Thrown when execution-engine code paths try to use an integration whose
 * stored credentials cannot be decrypted (key rotation / corruption). The
 * caller must surface this to the user as a 400 with a reconnect hint rather
 * than attempt the outbound call with empty credentials.
 */
export class IntegrationCredentialsUnreadableError extends BadRequestException {
  constructor(integrationId: string) {
    super({
      code: 'INTEGRATION_CREDENTIALS_UNREADABLE',
      message:
        'Integration credentials could not be decrypted — reconnect required',
      integrationId,
    });
  }
}

/** 사용처 조회의 direct 판정. WHERE 와 `usage_kind` CASE 가 같은 조각을 쓴다. */
const USAGE_DIRECT_SQL = "n.config ->> 'integrationId' = :integrationId";
/** 사용처 조회의 mcp 판정. WHERE 와 `usage_kind` CASE 가 같은 조각을 쓴다. */
const USAGE_MCP_SQL = "n.config -> 'mcpServers' @> :mcpProbe::jsonb";

/**
 * SOP 에이전트 연결 참조(`config.connections.<키>`) 조건. 연결 참조 노드 유형에서만, 키마다 containment 로 찾는다.
 * 파라미터 이름은 고정 키 목록(`CONNECTION_REF_KEYS`)에서만 만든다. 사용처의 `usageKind`(`direct` · `mcp` · `connection`)는
 * 노드 참조 종류(`NodeIntegrationRefKind`)와 다른 집합이다.
 */
function buildConnectionRefCondition(id: string): Brackets {
  return new Brackets((qb) => {
    qb.where('n.type IN (:...connectionNodeTypes)', {
      connectionNodeTypes: [...CONNECTION_REF_NODE_TYPES],
    }).andWhere(
      new Brackets((keyQb) => {
        for (const key of CONNECTION_REF_KEYS) {
          const param = `connectionProbe_${key}`;
          keyQb.orWhere(`n.config @> :${param}::jsonb`, {
            [param]: JSON.stringify(connectionRefContainment(key, id)),
          });
        }
      }),
    );
  });
}

/** 사용처 조회 WHERE 의 참조 합집합: direct ∪ mcp ∪ 연결 참조. */
function buildUsageRefCondition(id: string): Brackets {
  return new Brackets((qb) => {
    qb.where(USAGE_DIRECT_SQL, { integrationId: id })
      .orWhere(USAGE_MCP_SQL, {
        mcpProbe: JSON.stringify([{ integrationId: id }]),
      })
      .orWhere(buildConnectionRefCondition(id));
  });
}

@Injectable()
export class IntegrationsService {
  private readonly logger = new Logger(IntegrationsService.name);
  /**
   * Map of `service_type` → transport-level test. Services without an entry
   * fall back to the structural-only validation in {@link dispatchTest}.
   */
  private readonly transportTesters: Map<string, TransportTester>;

  /**
   * Map of `service_type` → entity-aware test. Populated at runtime by
   * infrastructure modules via {@link registerEntityTester}. Used only by
   * {@link testConnection} (saved integration), not by {@link previewTest}
   * (entity does not yet exist).
   */
  private readonly entityTesters = new Map<string, EntityAwareTester>();

  /** 연결 테스트(transport · entity)의 동시 실행 상한 — {@link CONNECTION_TEST_MAX_CONCURRENCY}. */
  private readonly connectionTestLimit = pLimit(
    CONNECTION_TEST_MAX_CONCURRENCY,
  );

  constructor(
    @InjectRepository(Integration)
    private readonly integrationRepository: Repository<Integration>,
    @InjectRepository(IntegrationUsageLog)
    private readonly usageLogRepository: Repository<IntegrationUsageLog>,
    @InjectRepository(Node)
    private readonly nodeRepository: Repository<Node>,
    private readonly workspacesService: WorkspacesService,
    private readonly oauthService: IntegrationOAuthService,
    private readonly auditLogsService: AuditLogsService,
    private readonly mcpTestConnection: McpTestConnectionService,
    private readonly integrationCacheBus: IntegrationCacheBus,
    private readonly dataSource: DataSource,
    private readonly actionRequiredNotifier: IntegrationActionRequiredNotifier,
    private readonly mcpToolList: McpToolListService,
  ) {
    this.transportTesters = new Map<string, TransportTester>([
      ['mcp', this.testMcpTransport.bind(this)],
      ['email', this.testEmailTransport.bind(this)],
      [
        'database',
        (_authType, credentials) => testDatabaseConnection(credentials),
      ],
      ['http', testHttpConnection],
      ['webhook', testWebhookConnection],
    ]);
  }

  /**
   * CLE-INT-DATA-RUN 「자격 증명 캐시 무효화」 — 자격증명이 바뀌거나 integration 이 삭제될 때, 전 인스턴스의
   * 인스턴스-로컬 자격증명 캐시(예: database-query 연결 풀)를 Redis pub/sub 으로
   * 즉시 evict 시킨다. fail-safe: bus 가 미가용이어도 각 핸들러의 credsHash 비교
   * evict 가 다음 실행에서 stale 자원을 교체하므로 best-effort 다 (await 하되 throw 안 함).
   *
   * 적용 지점은 **동기 자격증명 변경**인 `rotate`(회전) 와 `remove`(삭제) 다. `update`
   * 는 name 만 바꾸고, OAuth 토큰 갱신은 DB/email 같은 풀-캐시 소비자가 OAuth 자격증명을
   * 쓰지 않아(구독자 부재) broadcast 대상이 아니다.
   */
  private async broadcastCredentialChange(
    integrationId: string,
  ): Promise<void> {
    await this.integrationCacheBus.publish(integrationId);
  }

  /**
   * Out-of-band registration of an entity-aware tester for a given
   * `service_type`. Called by infrastructure modules at startup
   * (Cafe24Module.onModuleInit) so this module never has to depend on
   * `nodes/*` directly.
   *
   * **Calling contract** — invoke once per service_type from the owning
   * module's `onModuleInit`. Re-registration is allowed (test resets) but
   * emits a warning so production wiring drift surfaces in logs. The tester
   * itself MUST not throw — return a failure result instead, since
   * {@link testConnection} surfaces the result as-is to the HTTP response.
   * It runs inside the connection-test concurrency limit
   * ({@link CONNECTION_TEST_MAX_CONCURRENCY}), so it MUST NOT call back into
   * `testConnection` / `previewTest` / `rotate` — a nested wait on the same
   * limit can deadlock once every slot is held by such a tester.
   */
  registerEntityTester(serviceType: string, tester: EntityAwareTester): void {
    if (this.entityTesters.has(serviceType)) {
      this.logger.warn(
        `Overwriting existing entity-aware tester for service_type='${serviceType}' — likely duplicate registration in module wiring`,
      );
    }
    this.entityTesters.set(serviceType, tester);
  }

  // ---------------------------------------------------------------
  // Listing
  // ---------------------------------------------------------------

  async findAll(
    workspaceId: string,
    userId: string,
    query: ListIntegrationsQueryDto,
  ): Promise<PaginatedResponseDto<PublicIntegration>> {
    const {
      page = 1,
      limit = 20,
      q,
      scope,
      serviceType,
      status,
      sort,
      order = 'desc',
    } = query;

    // 남의 personal 은 SQL 에서 거른다 — 메모리에서 거르면 페이지네이션 total 이 그것까지 센다(spec §8).
    const qb = this.integrationRepository
      .createQueryBuilder('i')
      .where('i.workspace_id = :workspaceId', { workspaceId })
      .andWhere(integrationVisibilityClause('i'), {
        [INTEGRATION_USER_PARAM]: userId,
      });

    if (q) {
      qb.andWhere('i.name ILIKE :search', { search: `%${q}%` });
    }
    if (scope && scope !== 'all') {
      qb.andWhere('i.scope = :scope', { scope });
    }
    if (serviceType && serviceType.length > 0) {
      qb.andWhere('i.service_type IN (:...serviceTypes)', {
        serviceTypes: serviceType,
      });
    }
    // EXPIRING_SOON_INTERVAL — 7 days threshold shared with frontend
    // `EXPIRING_SOON_DAYS` (status-badge.tsx). Update both layers together.
    // spec/2-navigation/4-integration.md §2.3, §2.4, §11.4.
    const EXPIRING_SOON_INTERVAL = "INTERVAL '7 days'";
    // 자동 갱신 통합(`autoRefresh=true`, §9.1)은 expiring/attention 만료 임박
    // 분기에서 제외한다 — 짧은-수명 토큰(cafe24 access_token 2h 등)의 거짓
    // 양성 방지. spec/2-navigation/4-integration.md §2.3·§2.4·§9.1·§11.4 +
    // Rationale "자동 갱신 통합을 attention 술어에서 제외".
    //
    // `autoRefresh` 는 응답 DTO 의 derived 필드(`supportsTokenAutoRefresh`)로
    // DB 컬럼이 아니므로 WHERE 절에 직접 쓸 수 없다. service registry 에서
    // 해당 service_type 목록을 동적으로 조회해 `NOT IN` 으로 번역한다 —
    // service_type 리터럴 하드코딩은 derived 필드 단일 진실 원칙을 깨므로 금지
    // (Rationale "왜 derived 필드인가"). 현재 cafe24/makeshop = true.
    const autoRefreshServiceTypes = SERVICE_REGISTRY.filter(
      (s) => s.supportsTokenAutoRefresh === true,
    ).map((s) => s.type);
    const hasAutoRefreshTypes = autoRefreshServiceTypes.length > 0;
    // 자동 갱신 service_type 제외 절의 SQL fragment·파라미터를 단일 진실로 둔다
    // — expiring 헬퍼와 attention 인라인 두 경로가 같은 상수를 참조하므로
    // 파라미터 키·컬럼명 변경 시 한쪽만 고쳐 어긋날 위험이 없다 (ai-review W-2).
    const AUTO_REFRESH_NOT_IN =
      'i.service_type NOT IN (:...autoRefreshServiceTypes)';
    const autoRefreshParams = { autoRefreshServiceTypes };
    /**
     * 자동 갱신 service_type 를 **최상위 AND 절**로 제외한다. 빈 목록이면
     * `NOT IN ()` 가 무의미/오류이므로 절을 생략(현재는 항상 비어있지 않음).
     *
     * 주의: 최상위 AND 라서 술어가 단일 connected 집합인 `expiring` 분기에서만
     * 쓸 수 있다. `attention` 은 OR 합집합(Expired ∪ Error ∪ Connected)이라
     * 최상위 AND 로 제외하면 expired/error 행까지 잘못 걸러진다 → attention 은
     * 이 헬퍼 대신 connected 서브절 **안쪽**에 같은 `AUTO_REFRESH_NOT_IN`
     * fragment 를 인라인으로 넣는다(아래 분기 참고).
     */
    const excludeAutoRefresh = (qbRef: typeof qb): void => {
      if (hasAutoRefreshTypes) {
        qbRef.andWhere(AUTO_REFRESH_NOT_IN, autoRefreshParams);
      }
    };
    if (status === 'connected') {
      qb.andWhere('i.status = :s', { s: 'connected' }).andWhere(
        `(i.token_expires_at IS NULL OR i.token_expires_at > NOW() + ${EXPIRING_SOON_INTERVAL})`,
      );
    } else if (status === 'expiring') {
      qb.andWhere('i.status = :s', { s: 'connected' })
        .andWhere('i.token_expires_at IS NOT NULL')
        .andWhere(`i.token_expires_at <= NOW() + ${EXPIRING_SOON_INTERVAL}`)
        .andWhere('i.token_expires_at > NOW()');
      excludeAutoRefresh(qb);
    } else if (status === 'expired') {
      qb.andWhere('i.status = :s', { s: 'expired' });
    } else if (status === 'error') {
      qb.andWhere('i.status = :s', { s: 'error' });
    } else if (status === 'attention') {
      // Virtual filter — Expired ∪ Error ∪ (Connected within 7d, NOT autoRefresh).
      // pending_install is excluded by design (spec §2.4): it represents an
      // active external flow (Cafe24 Developers "Test Run") in progress, not
      // a state that needs the user's attention here. autoRefresh 통합의 갱신이
      // 실패해 error/expired 로 전이하면 IN ('expired','error') 분기로 다시
      // 포함되므로 사용자 신호 회귀는 없다 (§10.5).
      const autoRefreshExclusion = hasAutoRefreshTypes
        ? ` AND ${AUTO_REFRESH_NOT_IN}`
        : '';
      qb.andWhere(
        `(i.status IN ('expired', 'error')
          OR (i.status = 'connected'
              AND i.token_expires_at IS NOT NULL
              AND i.token_expires_at > NOW()
              AND i.token_expires_at <= NOW() + ${EXPIRING_SOON_INTERVAL}${autoRefreshExclusion}))`,
        hasAutoRefreshTypes ? autoRefreshParams : {},
      );
    }

    // 허용 밖 sort 는 created_at 으로 폴백한다(CONV-URL §4.1 규칙 2).
    // 정렬 컬럼이 유일하지 않으므로 id 로 동순위를 가린다. NULL 위치는 PostgreSQL 기본을 따른다.
    const direction = order.toUpperCase() as 'ASC' | 'DESC';
    qb.orderBy(
      pickSortColumn(INTEGRATION_SORT_COLUMNS, sort, 'i.created_at'),
      direction,
    ).addOrderBy('i.id', direction);

    const totalItems = await qb.getCount();
    const rows = await qb
      .skip((page - 1) * limit)
      .take(limit)
      .getMany();

    const data = rows.map((row) => this.toPublic(row));
    return PaginatedResponseDto.create(data, totalItems, page, limit);
  }

  async findById(
    id: string,
    workspaceId: string,
    userId: string,
  ): Promise<PublicIntegration> {
    return this.toPublic(await this.requireVisible(id, workspaceId, userId));
  }

  /**
   * 요청자에게 **보이는** 통합을 읽는다 — 없거나 남의 personal 이면 같은 404(`spec/2-navigation/4-integration.md` §8
   * 판정 규칙). 역할은 보지 않는다 — Personal 통합에는 역할 우위가 없다. 사용자 요청이 `:id` 로 통합에 닿는 경로는 전부
   * 이것을 거친다(실행 엔진 전용 {@link getForExecution} 만 예외 — 그쪽은 개인 통합 사용 판정을 본다).
   */
  private async requireVisible(
    id: string,
    workspaceId: string,
    userId: string,
  ): Promise<Integration> {
    const row = await this.integrationRepository.findOne({
      where: { id, workspaceId },
    });
    if (!row || !isIntegrationVisibleTo(row, userId)) {
      this.throwIntegrationNotFound();
    }
    return row;
  }

  /**
   * Organization 통합의 변경은 Admin 이상이다(§8) — 판정 · 거부 문구는 공유 함수(`assertOrgScopeModifiable`)가 OAuth 콜백의
   * 재판정과 함께 쓴다. Personal 통합은 여기서 막지 않는다 — 보이는 personal 은 본인 것이고 쓰기의 편집자 하한은 라우트
   * 가드가 본다(삭제만 뷰어 이상).
   *
   * rotate 는 이 판정을 락 전(요청 시작 시점 스냅샷)·락 안(재읽은 행) 두 지점에서 부른다 — 보안 직결 판정이라 조건 ·
   * 에러 코드를 이 한 곳에 두지 않으면 두 지점이 drift 한다.
   */
  private assertCanModify(
    row: Pick<Integration, 'scope'>,
    userRole: string | null,
    action: IntegrationModifyAction,
  ): void {
    assertOrgScopeModifiable(row, userRole, action);
  }

  /**
   * 판정한 행에만 쓴다 — 쓰기 조건에 **판정 근거인 scope** 를 싣는다(compare-and-set). 판정과 쓰기 사이에 다른 요청이
   * scope 를 바꿨으면 0행이고 호출부는 404 로 끝낸다. `created_by` 는 바뀌지 않으므로 scope 가 같으면 가시성 판정도
   * 그대로 유효하다.
   *
   * 락이 아니라 조건부 한 문장인 이유: 삭제가 이미 락 없이 원자적 `DELETE` 의 `affected` 로 동시 삭제를 판별한다
   * (`remove` 주석) — 같은 원자성에 판정 근거를 한 칸 더 실으면 된다. 엔티티 전체 `save()` 도 쓰지 않는다 — TypeORM
   * `save` 는 메모리의 옛 스냅샷과 DB 를 비교해 바뀐 컬럼을 쓰므로, 그 사이 다른 요청이 바꾼 `scope` 를 옛 값으로
   * 되돌린다(lost update). 바꾸는 컬럼만 쓴다.
   */
  private judgedRow(row: Pick<Integration, 'id' | 'workspaceId' | 'scope'>): {
    id: string;
    workspaceId: string;
    scope: string;
  } {
    return { id: row.id, workspaceId: row.workspaceId, scope: row.scope };
  }

  /**
   * 판정한 행에만 · 바꾸는 컬럼만 쓴다(`judgedRow`). 0행이면 그 사이 행이 지워졌거나 scope 가 바뀐 것이라 404 로 끝낸다.
   * 트랜잭션 안에서는 그 매니저의 저장소를 넘긴다. `patch` 타입은 `rotate` 의 changes 와 같은 이유로 넓힌다(JSONB 컬럼이
   * QueryDeepPartialEntity 를 통과하지 못한다).
   */
  private async updateJudgedOrNotFound(
    row: Pick<Integration, 'id' | 'workspaceId' | 'scope'>,
    patch: Record<string, unknown>,
    repo: Repository<Integration> = this.integrationRepository,
  ): Promise<void> {
    const { affected } = await repo.update(this.judgedRow(row), patch);
    if (affected === 0) this.throwIntegrationNotFound();
  }

  /**
   * Cafe24 Private 의 재설치 대기 표시를 남긴다 — `:id/reauthorize` · `:id/request-scopes` 가 같은 방식으로 쓴다.
   *
   * 판정한 행에만 · 바꾸는 컬럼만 `update` 한다(`judgedRow`). 엔티티 전체를 `save` 하면 읽은 뒤 다른 요청이 바꾼 컬럼을
   * 옛 값으로 되돌린다(`logUsage` 의 `lastUsedAt`, 콜백이 회전한 `credentials`). Cafe24 는 refresh_token 을 회전하므로
   * 옛 `credentials` 가 되살아나면 통합이 끊긴다. 행이 그 사이 지워졌거나 scope 가 바뀌었으면 0행이고 404 로 끝낸다.
   *
   * 설치 대기 행은 표시를 남기지 않는다 — App URL 이 표시 없이도 OAuth 로 보낸다. `extra` 만 있으면 그것만 쓴다
   * (`request-scopes` 의 `credentials` 병합). 바꿀 컬럼이 없으면 쓰지 않는다. `credentials` transformer 는 `update` 에도
   * 걸린다(`rotate` 주석). 타입은 `rotate` 의 changes 와 같은 이유로 넓힌다.
   */
  private async markReinstallRequested(
    entity: Integration,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    const changes: Record<string, unknown> = { ...extra };
    if (entity.status !== 'pending_install') {
      changes.reinstallRequestedAt = new Date();
    }
    if (Object.keys(changes).length === 0) return;
    await this.updateJudgedOrNotFound(entity, changes);
  }

  /** 조건부 쓰기 뒤 응답용으로 다시 읽는다 — `updated_at` 은 DB 가 정한다(rotate 와 같은 이유). */
  private async reloadOrNotFound(
    id: string,
    workspaceId: string,
  ): Promise<Integration> {
    const row = await this.integrationRepository.findOne({
      where: { id, workspaceId },
    });
    if (!row) this.throwIntegrationNotFound();
    return row;
  }

  /**
   * 새 통합의 공개 범위를 고를 수 있는가 — Organization 은 Admin 이상이다(생략하면 personal). `POST /api/integrations` 와
   * `oauth/begin` 의 `new` 모드(컨트롤러가 부른다, REQ-INTOAUTH-064)가 같은 판정을 받는다. 편집자 하한은 두 라우트의 가드가
   * 본다.
   */
  assertCanCreate(
    requestedScope: 'personal' | 'organization' | undefined,
    userRole: string | null,
  ): void {
    this.assertCanModify(
      { scope: requestedScope ?? 'personal' },
      userRole,
      'create',
    );
  }

  /**
   * 보이는가(404) → Organization 이면 Admin 인가(403) 순서로 판정해 행을 돌려준다. `:id` 로 통합을 바꾸는 경로와
   * `oauth/begin` 의 `reauthorize` · `request_scopes` 모드(`integrationId` 지정 — 컨트롤러가 부른다)가 같은 판정을 받는다.
   */
  async requireModifiable(
    id: string,
    workspaceId: string,
    userId: string,
    userRole: string | null,
    action: IntegrationModifyAction,
  ): Promise<Integration> {
    const row = await this.requireVisible(id, workspaceId, userId);
    this.assertCanModify(row, userRole, action);
    return row;
  }

  /**
   * «없다» 를 그대로 던진다 — 형제 `triggers.service.ts` 의 `throwTriggerNotFound()` /
   * `schedules.service.ts` 의 `throwScheduleNotFound()` 선례와 같은 이유다. 같은 리터럴이
   * `findById` · `update` · `remove`(두 판정) · `rotate`(두 판정) · `requireEntity` 까지
   * 파일 전체 7곳으로 늘어 있었다 (`/ai-review` `review/code/2026/09/21/10_54_47`
   * maintainability WARNING 2). 남의 personal 도 이 응답이다 — 없는 통합과 구별되면 안 된다({@link requireVisible}).
   */
  private throwIntegrationNotFound(): never {
    throw integrationNotFoundError();
  }

  // ---------------------------------------------------------------
  // Create / Update
  // ---------------------------------------------------------------

  async create(
    workspaceId: string,
    userId: string,
    userRole: string | null,
    body: CreateIntegrationDto,
  ): Promise<PublicIntegration> {
    this.validateServiceAuthType(body.serviceType, body.authType);

    const requestedScope = body.scope ?? 'personal';
    this.assertCanCreate(requestedScope, userRole);

    // 미리보기 토큰을 쓰기 전에 본다. 서버가 채우는 `preview.credentials` 는 사용자 입력이 아니라서 검사하지 않는다.
    assertNoReservedCredentialKeys(body.credentials);
    let credentials: Record<string, unknown> = body.credentials ?? {};
    let tokenExpiresAt: Date | null = null;
    if (body.previewToken) {
      const preview = await this.oauthService.consumePreviewToken(
        body.previewToken,
        workspaceId,
        userId,
      );
      if (preview.serviceType !== body.serviceType) {
        throw new BadRequestException({
          code: 'OAUTH_PREVIEW_MISMATCH',
          message: 'Preview token does not match the selected service',
        });
      }
      credentials = { ...credentials, ...preview.credentials };
      tokenExpiresAt = preview.tokenExpiresAt;
    }

    const errors = credentialInputErrors(
      body.serviceType,
      body.authType,
      credentials,
      body.credentials,
    );
    if (errors.length) {
      throw new BadRequestException({
        code: 'INTEGRATION_INVALID_CREDENTIALS',
        message: errors.join('; '),
      });
    }

    const entity = this.integrationRepository.create({
      workspaceId,
      createdBy: userId,
      serviceType: body.serviceType,
      name: body.name,
      authType: body.authType,
      credentials,
      scope: requestedScope,
      status: 'connected',
      tokenExpiresAt,
      // lastRotatedAt 을 명시 초기화한다. 본 컬럼은
      // `IntegrationExpiryScannerService.enqueueCafe24BackgroundRefresh` 의
      // cutoff 비교 (`LessThan(now - 10d)`) 에 사용된다. NULL 로 저장하면
      // PostgreSQL 의 NULL < value = NULL (FALSE) 시맨틱으로 row 가
      // background refresh 대상에서 영원히 제외 → 신규 Cafe24 통합이 14일
      // idle 시 refresh_token 까지 만료되어 PR #56 의 idle 보호가 무력화된다.
      // 발급 시점을 기록해 cutoff 비교가 의도대로 동작하게 한다.
      lastRotatedAt: new Date(),
    });

    // best-effort audit 의도 — [통합 관리 「감사 로그」](CLE-INT-MANAGE#감사-로그) 참조.
    // 요약: (a) INSERT 한 문장이 atomic 이다. 트랜잭션은 그 앞의
    // 쓰기 잠금 때문에 둔다, (b) audit 실패는 row commit 후 swallow (사용자 흐름 깨지지 않음),
    // (c) preview_token 은 capability token 으로 race-loser 재사용 차단이 의도.
    // ai-review W23 (2026-05-16) + INFO 10 (audit 별도 try/catch backstop).
    // 저장은 쓰기 잠금 도우미 뒤에 한다(REQ-INTMGMT-066). 개인 통합이면 통합 소유자(요청자)가 그 사이 나가거나 제거됐는지
    // 멤버십을 잠가 다시 읽는다. 위의 미리보기 토큰 소비 · 자격 증명 검증은 잠금 밖에서 끝낸다.
    let saved!: Integration;
    try {
      saved = await this.dataSource.transaction(async (manager) => {
        throwUnlessIntegrationCreateLocked(
          await lockForIntegrationWrite(manager, {
            workspaceId,
            personalOwnerId: requestedScope === 'personal' ? userId : null,
          }),
        );
        return manager.save(Integration, entity);
      });
    } catch (err) {
      this.throwIfUniqueViolation(err, body.serviceType);
      throw err;
    }
    // audit 기록은 best-effort — row 는 이미 commit 됐으므로 audit 실패가
    // 호출자에게 500 으로 노출되면 안 된다. AuditLogsService.record 자체도
    // 내부 try/catch 로 swallow 하지만, 방어선을 본 메서드에도 둬서 향후
    // record 구현이 throw 하도록 변경돼도 회귀 없게 한다.
    try {
      await this.auditLogsService.record({
        workspaceId,
        userId,
        action: AUDIT_ACTIONS.INTEGRATION_CREATED,
        resourceType: 'integration',
        resourceId: saved.id,
        details: {
          serviceType: saved.serviceType,
          authType: saved.authType,
          scope: saved.scope,
        },
      });
    } catch (err) {
      this.logger.warn(
        `Failed to record audit log for integration.created id=${saved.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return this.toPublic(saved);
  }

  async update(
    id: string,
    workspaceId: string,
    userId: string,
    userRole: string | null,
    body: UpdateIntegrationDto,
  ): Promise<PublicIntegration> {
    const entity = await this.requireModifiable(
      id,
      workspaceId,
      userId,
      userRole,
      'modify',
    );
    if (body.name === undefined || body.name === entity.name) {
      return this.toPublic(entity);
    }
    const changes = { name: { from: entity.name, to: body.name } };
    try {
      const { affected } = await this.integrationRepository.update(
        this.judgedRow(entity),
        { name: body.name },
      );
      if (affected === 0) this.throwIntegrationNotFound();
    } catch (err) {
      this.throwIfUniqueViolation(err, entity.serviceType);
      throw err;
    }
    const saved = await this.reloadOrNotFound(id, workspaceId);
    await this.auditLogsService.record({
      workspaceId,
      userId,
      action: AUDIT_ACTIONS.INTEGRATION_UPDATED,
      resourceType: 'integration',
      resourceId: saved.id,
      details: changes,
    });
    return this.toPublic(saved);
  }

  async remove(
    id: string,
    workspaceId: string,
    userId: string,
    userRole: string | null,
  ): Promise<void> {
    // 인가가 사용처 조회보다 먼저다 — 권한 없는 요청자가 409(`INTEGRATION_IN_USE`)로 존재를 확인하지 못하게.
    const entity = await this.requireModifiable(
      id,
      workspaceId,
      userId,
      userRole,
      'delete',
    );

    // remove() 가 이미 위에서 requireModifiable 로 통합 존재·workspace 소유·가시성을 검증했으므로,
    // getUsages 의 findById 선검증을 거치지 않고 사용처 조회 헬퍼를 직접 호출한다
    // (통합 행 중복 조회 제거 — PR #633 후속 ⑦).
    const usages = await this.queryUsageNodes(entity, workspaceId);
    if (usages.length > 0) {
      throw new ConflictException({
        code: 'INTEGRATION_IN_USE',
        message: 'Integration is still referenced by workflow nodes',
        usages,
      });
    }

    // **원자적 `DELETE` 의 `affected` 가 판별자다.** 위 선조회는 잠금이 없어 동시 DELETE 두
    // 건이 모두 통과하고, 종전의 `remove(entity)` 는 이미 없는 PK 에 0행이어도 던지지 않아 진 쪽도
    // 성공으로 끝나며 `integration.deleted` 감사를 한 번 더 남겼다(e2e 로 재현: 둘 다 204 · 감사 2건).
    //
    // 조건에는 **판정 근거인 scope** 도 싣는다(`judgedRow`) — 판정 뒤 다른 요청이 personal 을 organization 으로
    // 바꿨으면 Editor 의 삭제가 그 Organization 통합을 지우면 안 된다. 그때도 0행이라 404 다.
    //
    // **형제 네 경로와 처방이 다르다** — 그쪽은 행 락(`pessimistic_write`)이나 advisory lock 안에서
    // 다시 읽어 판정하지만, 이 경로엔 락이 없다. 락을 새로 들이는 대신
    // `DELETE … WHERE id = $1 AND workspace_id = $2 AND scope = $3` 한 문장의 원자성에 기댄다 — 둘 중 하나만 1행을
    // 지운다. (`4-integration.md` Rationale 이 기각한 advisory lock 의 재도입이 아니다: 그 기각 사유는
    // «lock 보유 중 HTTP 요청» 이고 여기엔 외부 호출이 없으며, 애초에 락을 쓰지 않는다.)
    //
    // `remove(entity)` → `delete(criteria)` 전환은 동작을 바꾸지 않는다 — `Integration` 엔티티에
    // `cascade: true` 관계도 `@OneToMany` 도 없고, DB 레벨 FK CASCADE 는 그대로다.
    //
    // 판정은 `=== 0` **명시 비교**다. `affected` 가 `null`·`undefined` 인 것은 드라이버가 «보고하지
    // 않았다» 는 뜻이지 «지우지 못했다» 가 아니다 — 그것을 0 과 같이 읽으면 정상 삭제를 404 로
    // 뒤집는다(`rewriteTriggerConfigLocked` 가 세운 규율, 스케줄 경로도 같다).
    const { affected } = await this.integrationRepository.delete(
      this.judgedRow(entity),
    );
    if (affected === 0) this.throwIntegrationNotFound();
    // `delete(criteria)` 는 entity 를 변형하지 않지만, 위 findOne 이 읽은 스냅샷 대신 요청 파라미터 `id` 를 쓰는 편이 명확하다.
    await this.finishIntegrationDeletion(
      { id, serviceType: entity.serviceType, name: entity.name },
      { workspaceId, userId },
    );
  }

  /**
   * 통합 삭제의 커밋 뒤 후처리. `integration.deleted` 감사를 남기고 전 인스턴스의 자격 증명 캐시를 무효화한다. 일반 삭제
   * ({@link remove})와 멤버가 나가거나 제거될 때의 삭제(`MemberPersonalIntegrationsPurgerService`)가 함께 쓴다. 판정
   * (역할, 사용처 차단)은 각 경로가 하고 여기서는 하지 않는다.
   *
   * `departure` 는 나가기 · 제거의 맥락이다. 있으면 감사 `details` 에 같은 요청의 `member.removed` 와 같은 키인 `mode` ·
   * `memberUserId` 를 더한다. 일반 삭제에는 두 키가 없다.
   * 근거: [통합 관리 「감사 로그」](CLE-INT-MANAGE#감사-로그), [통합 데이터와 흐름 「멤버가 나가거나 제거될 때」](CLE-INT-DATA#멤버가-나가거나-제거될-때)
   */
  async finishIntegrationDeletion(
    deleted: { id: string; serviceType: string; name: string },
    actor: { workspaceId: string; userId: string },
    departure?: { mode: 'left' | 'removed'; memberUserId: string },
  ): Promise<void> {
    await this.auditLogsService.record({
      workspaceId: actor.workspaceId,
      userId: actor.userId,
      action: AUDIT_ACTIONS.INTEGRATION_DELETED,
      resourceType: 'integration',
      resourceId: deleted.id,
      details: {
        serviceType: deleted.serviceType,
        name: deleted.name,
        ...(departure
          ? { mode: departure.mode, memberUserId: departure.memberUserId }
          : {}),
      },
    });
    // 삭제된 integration 의 잔존 연결을 전 인스턴스에서 정리한다.
    await this.broadcastCredentialChange(deleted.id);
  }

  // ---------------------------------------------------------------
  // Usage tracking
  // ---------------------------------------------------------------

  async getUsages(
    id: string,
    workspaceId: string,
    userId: string,
  ): Promise<IntegrationUsageWorkflow[]> {
    // Verify integration belongs to workspace (throws if missing). The actual
    // usage-node query lives in {@link queryUsageNodes} so callers that have
    // already established existence (e.g. {@link remove}) can skip this
    // duplicate lookup. Public contract — controller-facing NotFound throw
    // (없거나 남의 personal — spec §8) — is preserved here.
    const integration = await this.requireVisible(id, workspaceId, userId);
    return this.queryUsageNodes(integration, workspaceId);
  }

  /**
   * Query workflow nodes that reference the integration, grouped by workflow.
   * **No existence check** — the caller is responsible for having verified the
   * integration belongs to the workspace. {@link getUsages} prepends a
   * `findById` for the public/controller path; {@link remove} calls this
   * directly because it has already loaded the row (avoids a duplicate
   * integration-row read — PR #633 후속 ⑦).
   *
   * Reference union: direct (`config.integrationId`) ∪ MCP
   * (`config.mcpServers[].integrationId`) ∪ SOP 에이전트 연결 참조(`sop_agent` 노드의 `config.connections.<키>`, 키마다
   * containment). `usageKind` discriminates them (REQ-INTMGMT-017 · 018).
   *
   * 워크플로우 작성자는 `authorIsIntegrationOwner` 를 정하는 데만 읽고 응답에 싣지 않는다(CLE-INT-MANAGE 「사용처 추적과 삭제 차단」).
   */
  private async queryUsageNodes(
    integration: Pick<Integration, 'id' | 'createdBy'>,
    workspaceId: string,
  ): Promise<IntegrationUsageWorkflow[]> {
    const id = integration.id;
    const rows: Array<{
      node_id: string;
      node_label: string;
      node_type: string;
      workflow_id: string;
      workflow_name: string;
      is_active: boolean;
      workflow_author_id: string | null;
      usage_kind: IntegrationUsageKind;
    }> = await this.nodeRepository
      .createQueryBuilder('n')
      .innerJoin(Workflow, 'w', 'w.id = n.workflow_id')
      .where('w.workspace_id = :workspaceId', { workspaceId })
      .andWhere(buildUsageRefCondition(id))
      .select('n.id', 'node_id')
      .addSelect('n.label', 'node_label')
      .addSelect('n.type', 'node_type')
      .addSelect('w.id', 'workflow_id')
      .addSelect('w.name', 'workflow_name')
      .addSelect('w.is_active', 'is_active')
      .addSelect('w.created_by', 'workflow_author_id')
      .addSelect(
        `CASE WHEN ${USAGE_DIRECT_SQL} THEN 'direct'` +
          ` WHEN ${USAGE_MCP_SQL} THEN 'mcp'` +
          " ELSE 'connection' END",
        'usage_kind',
      )
      .orderBy('w.name', 'ASC')
      .addOrderBy('n.label', 'ASC')
      .getRawMany();

    const grouped = new Map<string, IntegrationUsageWorkflow>();
    for (const r of rows) {
      let bucket = grouped.get(r.workflow_id);
      if (!bucket) {
        bucket = {
          workflowId: r.workflow_id,
          workflowName: r.workflow_name,
          isActive: r.is_active,
          authorIsIntegrationOwner:
            r.workflow_author_id !== null &&
            r.workflow_author_id === integration.createdBy,
          nodes: [],
        };
        grouped.set(r.workflow_id, bucket);
      }
      bucket.nodes.push({
        id: r.node_id,
        label: r.node_label,
        type: r.node_type,
        usageKind: r.usage_kind,
      });
    }
    return [...grouped.values()];
  }

  async getActivity(
    id: string,
    workspaceId: string,
    userId: string,
    limit: number,
    days: number,
  ): Promise<{
    items: IntegrationUsageLog[];
    summary: {
      totalCalls: number;
      successRate: number;
      dailyCounts: Array<{ date: string; count: number; failed: number }>;
    };
  }> {
    await this.requireVisible(id, workspaceId, userId);
    const effectiveLimit = Math.min(Math.max(limit, 1), 100);
    const effectiveDays = Math.min(Math.max(days, 1), 30);

    const since = new Date(Date.now() - effectiveDays * 24 * 60 * 60 * 1000);

    const items = await this.usageLogRepository
      .createQueryBuilder('u')
      .where('u.integration_id = :id', { id })
      .andWhere('u.at >= :since', { since })
      .orderBy('u.at', 'DESC')
      .limit(effectiveLimit)
      .getMany();

    const summaryRows: Array<{
      day: string;
      total: string;
      failed: string;
    }> = await this.usageLogRepository
      .createQueryBuilder('u')
      .where('u.integration_id = :id', { id })
      .andWhere('u.at >= :since', { since })
      .select("DATE_TRUNC('day', u.at)::date::text", 'day')
      .addSelect('COUNT(*)', 'total')
      .addSelect("COUNT(*) FILTER (WHERE u.status = 'failed')", 'failed')
      .groupBy('day')
      .orderBy('day', 'ASC')
      .getRawMany();

    const totalCalls = summaryRows.reduce((acc, r) => acc + Number(r.total), 0);
    const failedCalls = summaryRows.reduce(
      (acc, r) => acc + Number(r.failed),
      0,
    );
    const successRate =
      totalCalls === 0 ? 1 : (totalCalls - failedCalls) / totalCalls;

    return {
      items,
      summary: {
        totalCalls,
        successRate,
        dailyCounts: summaryRows.map((r) => ({
          date: r.day,
          count: Number(r.total),
          failed: Number(r.failed),
        })),
      },
    };
  }

  // ---------------------------------------------------------------
  // Testing / Rotation / Scopes
  // ---------------------------------------------------------------

  async testConnection(
    id: string,
    workspaceId: string,
    userId: string,
  ): Promise<IntegrationTestResult> {
    const entity = await this.requireVisible(id, workspaceId, userId);
    if (isUnreadableCredentials(entity.credentials)) {
      return {
        success: false,
        code: 'INTEGRATION_CREDENTIALS_UNREADABLE',
        message: UNREADABLE_CREDENTIALS_MESSAGE,
      };
    }
    // pending_install: token not yet issued — external probe is meaningless.
    // Backend backstop for the UI's disabled Test-connection button (§4.2).
    // service_type-agnostic: status alone gates the call.
    // spec/2-navigation/4-integration.md §9.1 + Rationale "연결 테스트 endpoint
    // 의 `pending_install` 가드 — 응답 형식 (2026-05-18)".
    if (entity.status === 'pending_install') {
      return {
        success: false,
        code: 'INTEGRATION_INCOMPLETE',
        message:
          'Integration is in pending_install state — complete the install flow before testing the connection.',
      };
    }
    // Entity-aware tester wins when registered (e.g. cafe24's pingConnection
    // needs the row for proactive refresh + 401 retry against the real API).
    const entityTester = this.entityTesters.get(entity.serviceType);
    if (entityTester) {
      // 같은 동시 상한 안에서 — 확장점으로 들어오는 테스터도 기본적으로 묶는다(CONNECTION_TEST_MAX_CONCURRENCY).
      return this.connectionTestLimit(() => entityTester(entity));
    }
    return this.dispatchTest(
      entity.serviceType,
      entity.authType,
      entity.credentials,
    );
  }

  /**
   * 저장된 MCP 통합의 도구 목록([MCP 연결 「도구 목록 조회」](CLE-INT-MCP-CONN#도구-목록-조회)). 연결 테스트처럼 활동 로그를
   * 남기지 않고 통합 상태도 바꾸지 않는다. 동시 실행 상한도 연결 테스트와 나눠 쓴다. 실패는 에러 봉투로 답한다. 저장한 값을
   * 고쳐야 풀리면 400, 상대 서버 쪽 실패면 502 다.
   */
  async listMcpTools(
    id: string,
    workspaceId: string,
    userId: string,
  ): Promise<{ items: McpListedTool[]; truncated: boolean }> {
    const entity = await this.requireVisible(id, workspaceId, userId);
    if (entity.serviceType !== 'mcp') {
      throw new BadRequestException({
        code: 'INTEGRATION_TYPE_MISMATCH',
        message: 'This integration is not an MCP server',
      });
    }
    if (entity.status !== 'connected') {
      throw new BadRequestException({
        code: 'INTEGRATION_NOT_CONNECTED',
        message: 'This integration is not connected',
      });
    }
    if (isUnreadableCredentials(entity.credentials)) {
      throw new BadRequestException({
        code: 'INTEGRATION_CREDENTIALS_UNREADABLE',
        message: UNREADABLE_CREDENTIALS_MESSAGE,
      });
    }
    const { authType, credentials } = entity;
    const result = await this.connectionTestLimit(() =>
      this.mcpToolList.list(authType, credentials),
    );
    if (result.ok) {
      return { items: result.items, truncated: result.truncated };
    }
    const { code, message } = result;
    throw MCP_SERVER_SIDE_FAILURES.has(code)
      ? new BadGatewayException({ code, message })
      : new BadRequestException({ code, message });
  }

  async previewTest(body: PreviewTestDto): Promise<IntegrationTestResult> {
    this.validateServiceAuthType(body.serviceType, body.authType);
    // 테스트에 성공한 값이 저장에서 거부되지 않도록 생성과 같은 검사를 먼저 한다.
    const errors = credentialInputErrors(
      body.serviceType,
      body.authType,
      body.credentials,
      body.credentials,
    );
    if (errors.length) return { success: false, message: errors.join('; ') };
    return this.dispatchTest(body.serviceType, body.authType, body.credentials);
  }

  /**
   * Record an integration call for activity tracking and error surfacing.
   * Invoked by execution engine handlers after they complete an integration
   * call.
   *
   * `integration` 은 `getForExecution` 이 돌려준 통합이다. 얻지 못한 통합은 넘길 값이 없으므로 통합을 얻기 전에 끝난
   * 실행은 기록되지 않는다(REQ-INTMGMT-053 · 062). 받은 엔티티는 `id` 만 읽는다. 자격 증명 평문이 든 엔티티라
   * `save` 하지 않고, 아래 UPDATE 한 번으로 필요한 컬럼만 고친다.
   *
   * **Side effect** — `error.code === MCP_AUTH_FAILED` flips
   * `Integration.status` to `error` with `statusReason = 'auth_failed'` so
   * the editor surfaces a "needs reauthorization" badge. Other failure codes
   * only update `lastError`; transient errors do not transition status.
   *
   * MCP 인증 실패 전이는 "이미 `error(auth_failed)` 가 아닌 행" 조건부 UPDATE 다. 다른 사유의 `error` 도 `auth_failed`
   * 로 바꾼다(REQ-INTSTAT-011, Cafe24 · MakeShop `markAuthFailed` 와 같은 기준). 영향 행이 있을 때만 실제 전이로 보고 조치
   * 필요 알림(`mcp_call` 계기)을 보낸다(CLE-T-184JJD). 이미 `error(auth_failed)` 인 행은 사용 시각 · 마지막 오류만 고친다.
   * 그래서 동시에 들어온 두 호출이 같은 통합을 바꿔도 알림은 한 번이다.
   *
   * **Never throws** — DB failures and notifier failures are swallowed with a
   * warn so a logging hiccup cannot break the surrounding tool execution.
   */
  async logUsage(
    // 전체 엔티티 타입이라 `{ id }` 같은 손으로 만든 값으로는 부를 수 없다. 얻은 통합만 넘기게 하는 서명이다.
    integration: Integration,
    params: {
      nodeExecutionId: string;
      workflowId: string;
      status: 'success' | 'failed';
      durationMs: number;
      error?: { code?: string; message?: string } | null;
      api?: {
        label?: string | null;
        method?: string | null;
        path?: string | null;
      };
    },
  ): Promise<void> {
    try {
      await this.usageLogRepository.save(
        this.usageLogRepository.create({
          integrationId: integration.id,
          nodeExecutionId: params.nodeExecutionId,
          workflowId: params.workflowId,
          status: params.status,
          durationMs: params.durationMs,
          error: params.error
            ? {
                code: params.error.code ?? 'unknown',
                message: clampMessage(params.error.message),
              }
            : null,
          apiLabel: clampApiField(params.api?.label, API_LABEL_MAX),
          apiMethod: clampApiField(params.api?.method, API_METHOD_MAX),
          apiPath: clampApiField(params.api?.path, API_PATH_MAX),
        }),
      );

      // Atomic UPDATE — avoids the read-modify-write race where a
      // concurrent success call's save() would overwrite an in-flight
      // status='error' transition. The patch only touches columns we
      // actually want to update; relation fields are intentionally left
      // out so TypeORM's QueryDeepPartialEntity stays satisfied.
      const patch: Record<string, unknown> = { lastUsedAt: new Date() };
      if (params.status === 'failed') {
        patch.lastError = {
          code: params.error?.code ?? 'unknown',
          message: clampMessage(params.error?.message),
          at: new Date().toISOString(),
        };
      }
      if (
        params.status === 'failed' &&
        params.error?.code === MCP_ERROR_CODES.AUTH_FAILED
      ) {
        // 다른 사유의 `error` 도 `auth_failed` 로 바꾼다(REQ-INTSTAT-011). 이미 `error(auth_failed)` 인 행만 조건에서
        // 빠진다. 판정을 UPDATE 조건에 두어 동시에 들어온 호출 중 한 건만 영향 행을 얻는다.
        const transition = await this.integrationRepository
          .createQueryBuilder()
          .update()
          .set({ ...patch, status: 'error', statusReason: 'auth_failed' })
          .where('id = :id', { id: integration.id })
          .andWhere(
            new Brackets((qb) => {
              qb.where('status <> :errorStatus', {
                errorStatus: 'error',
              }).orWhere('status_reason IS DISTINCT FROM :authFailed', {
                authFailed: 'auth_failed',
              });
            }),
          )
          .execute();
        if ((transition.affected ?? 0) > 0) {
          await this.notifyMcpAuthFailed(integration);
          return;
        }
        // 이미 `error(auth_failed)` 였다. 사용 시각 · 마지막 오류만 고치고 알림은 보내지 않는다.
      }
      await this.integrationRepository.update({ id: integration.id }, patch);
    } catch (err) {
      // Usage logging must not break execution — swallow and continue.
      this.logger.warn(
        `Failed to log integration usage: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * MCP 인증 실패로 바뀐 통합의 조치 필요 알림. 알림기는 자체 오류를 삼키지만(`notify` 는 던지지 않는 계약) 바깥 catch 에
   * 맡기면 알림 실패가 사용 기록 실패로 잘못 남아서, 계약이 깨질 때를 대비해 이 자리에서 한 번 더 감싼다.
   */
  private async notifyMcpAuthFailed(integration: Integration): Promise<void> {
    try {
      await this.actionRequiredNotifier.notify(
        integration,
        'auth_failed',
        'mcp_call',
      );
    } catch (err) {
      this.logger.warn(
        `Failed to notify MCP auth failure for ${integration.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * `row.credentials` 를 base 로 `patch` 를 머지하고 구조 검증한다. 락 전(요청 시작 시점
   * 스냅샷)·락 안(재읽은 행) 두 지점에서 base 만 다르게 호출된다 — base 가 다르므로 결과
   * (`merged`/`committed`)도 호출부마다 별도 변수로 받는다.
   */
  private mergeAndValidateCredentials(
    row: Pick<Integration, 'credentials' | 'serviceType' | 'authType'>,
    patch: Record<string, unknown>,
  ): Record<string, unknown> {
    // If the existing row's credentials cannot be decrypted (key rotation),
    // start from a clean slate — merging in the sentinel marker would persist
    // it through re-encryption and defeat the rotation.
    const base = isUnreadableCredentials(row.credentials)
      ? {}
      : row.credentials;
    const merged = { ...base, ...patch };
    const errors = credentialInputErrors(
      row.serviceType,
      row.authType,
      merged,
      patch,
    );
    if (errors.length) {
      throw new BadRequestException({
        code: 'INTEGRATION_INVALID_CREDENTIALS',
        message: errors.join('; '),
      });
    }
    return merged;
  }

  async rotate(
    id: string,
    workspaceId: string,
    userId: string,
    userRole: string | null,
    body: RotateCredentialsDto,
  ): Promise<PublicIntegration> {
    const entity = await this.requireVisible(id, workspaceId, userId);
    // 404 → 403 → 400 순서다(REQ-INTMGMT-031, `requestScopes` 와 같다). 역할 거부를 인증 유형 거부보다 먼저 본다. 그래야
    // 관리자 미만이 OAuth2 조직 통합에 교체를 요청해도 다른 조직 통합 변경과 같이 403 을 받는다.
    this.assertCanModify(entity, userRole, 'rotate');

    if (entity.authType === 'oauth2') {
      throw new BadRequestException({
        code: 'INTEGRATION_ROTATE_UNSUPPORTED',
        message: 'Use the reauthorize endpoint to rotate OAuth credentials',
      });
    }

    assertNoReservedCredentialKeys(body.credentials);
    const merged = this.mergeAndValidateCredentials(entity, body.credentials);

    const test = await this.dispatchTest(
      entity.serviceType,
      entity.authType,
      merged,
    );
    if (!test.success) {
      // 테스트 결과의 `code` 는 연결 테스트 이름공간이라 최상위 `code` 나 `details.code` 가 아니라 `details.testCode` 에
      // 싣는다. 결과에 `code` 가 없으면 `details` 를 싣지 않는다(NERV CLE-INT-MANAGE 「에러 코드」 · Rationale 2026-11-12).
      throw new BadRequestException({
        code: 'INTEGRATION_TEST_FAILED',
        message: test.message,
        ...(test.code ? { details: { testCode: test.code } } : {}),
      });
    }

    // 위 연결 테스트는 실제 접속이라 수 초 걸린다. 그동안 같은 통합을 다른 요청이 회전시킬 수 있으므로,
    // **머지의 base 를 여기서 다시 읽는다** — `entity.credentials` 는 요청 시작 시점의 스냅샷이고, 그 위에 머지해
    // 저장하면 먼저 커밋된 교체가 옛 값으로 되돌아간다(조용한 유실).
    //
    // 형태는 같은 모듈의 재인증 콜백(`integration-oauth.service.ts` CONC H-3)과 같다 — 외부 호출을 마친 **뒤**
    // 트랜잭션 안에서 `pessimistic_write` 로 행을 잡고, 그 안에서 읽고 쓴다.
    //
    // **`4-integration.md` Rationale 이 기각한 advisory lock 의 재도입이 아니다**: 그 기각 사유는 «lock 보유 중
    // HTTP 요청을 transaction 안에 묶어야 해 DB 커넥션 점유가 늘어난다» 였는데, 여기서는 연결 테스트가
    // 트랜잭션 **밖**이고 임계 구간은 «재읽기 + 머지 + UPDATE» 뿐이다. 그래서 대기 상한도 두지 않는다(CONC H-3 동일).
    //
    // 남는 것: 테스트는 옛 base 위 머지로 돌았고 커밋은 새 base 위 머지다. 두 회전이 **서로 다른 필드**를 바꾸면
    // 최종 조합 자체는 테스트된 적이 없다 — 그래도 «먼저 커밋된 필드가 옛 값으로 되돌아가는» 지금보다 낫다
    // (`plan/complete/rotate-lost-update.md` §B).
    const saved = await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(Integration);
      const fresh = await repo.findOne({
        where: { id: entity.id, workspaceId },
        lock: { mode: 'pessimistic_write' },
      });
      // 권한도 이 시점 값으로 다시 본다 — 테스트(수 초)가 도는 동안 scope 가 바뀌었을 수 있고(personal → organization
      // 이면 Admin 이어야 하고, organization → 남의 personal 이면 이제 보이지 않는다), 요청자가 강등됐을 수 있다.
      // 역할은 Organization 일 때만 다시 읽는다 — 같은 트랜잭션 커넥션으로(OAuth 콜백 재판정과 같은 보장).
      if (!fresh || !isIntegrationVisibleTo(fresh, userId)) {
        this.throwIntegrationNotFound();
      }
      const lockedRole =
        fresh.scope === 'organization'
          ? await this.workspacesService.getMemberRole(
              workspaceId,
              userId,
              manager,
            )
          : userRole;
      this.assertCanModify(fresh, lockedRole, 'rotate');

      // 머지 base 가 바뀌었으므로 구조 검증도 다시 돈다 — 순수 함수라 임계 구간을 늘리지 않는다.
      const committed = this.mergeAndValidateCredentials(
        fresh,
        body.credentials,
      );

      // 바꾸는 컬럼만 `update` 한다 — 엔티티 전체를 `save` 하면 `logUsage` 가 원자적 `update` 로 쓴 `lastUsedAt` 같은
      // 컬럼을 재읽기 시점 값으로 되돌린다(`logUsage` 는 이 락을 잡지 않는다). `save` 는 그 사이 행이 지워졌으면
      // INSERT 를 시도하므로 쓰지 않는다 — `update` 가 0행이면 404 다. (자격증명 transformer 는 `update` 에도 걸린다.)
      // 타입은 `logUsage` 의 patch 와 같은 이유로 넓힌다 — JSONB 컬럼(`Record<string, unknown>`)이
      // QueryDeepPartialEntity 를 통과하지 못한다.
      const changes: Record<string, unknown> = {
        credentials: committed,
        lastRotatedAt: new Date(),
        status: 'connected',
        statusReason: null,
        lastError: null,
      };
      const { affected } = await repo.update({ id: entity.id }, changes);
      // 응답은 저장 뒤 다시 읽은 행으로 만든다 — `updated_at` 은 DB 가 정하고(메모리의 엔티티에 값을 넣어도 DB 값과
      // 어긋났다 — e2e 실측 1ms), 테스트 동안 `logUsage` 가 쓴 컬럼도 그대로 보인다.
      const row = affected
        ? await repo.findOne({ where: { id: entity.id } })
        : null;
      if (!row) this.throwIntegrationNotFound();
      return row;
    });
    await this.auditLogsService.record({
      workspaceId,
      userId,
      action: AUDIT_ACTIONS.INTEGRATION_ROTATED,
      resourceType: 'integration',
      resourceId: saved.id,
      details: { authType: saved.authType },
    });
    // 회전된 자격증명의 stale 연결을 전 인스턴스에서 즉시 차단 (MTTR).
    await this.broadcastCredentialChange(saved.id);
    return this.toPublic(saved);
  }

  async requestScopes(
    id: string,
    workspaceId: string,
    userId: string,
    userRole: string | null,
    body: RequestScopesDto,
  ): Promise<BeginResult> {
    const entity = await this.requireVisible(id, workspaceId, userId);
    // 404 → 403 → 400 순서다(REQ-INTMGMT-031). 역할 거부를 인증 유형 거부보다 먼저 본다. 그래야 관리자 미만이 OAuth2 가
    // 아닌 조직 통합에 요청해도 다른 조직 통합 변경과 같이 403 을 받는다.
    this.assertCanModify(entity, userRole, 'request-scopes');

    if (entity.authType !== 'oauth2') {
      throw new BadRequestException({
        code: 'INTEGRATION_SCOPE_UNSUPPORTED',
        message: 'Scope requests are only supported for OAuth integrations',
      });
    }

    const existingScopes = Array.isArray(entity.credentials.scopes)
      ? (entity.credentials.scopes as string[])
      : [];
    const mergedScopes = Array.from(
      new Set([...existingScopes, ...body.scopes]),
    );
    const scopesAdded = mergedScopes.filter((s) => !existingScopes.includes(s));

    // Cafe24 Private 분기 — OAuth popup 진입점이 없어 begin 호출 불가
    // (Private 은 우리 서버가 OAuth 를 시작 못 함). 대신 기존 install_token
    // 을 그대로 두고 `credentials.scopes` 만 merge 갱신한 뒤,
    // 사용자에게 Cafe24 Developers 에서 권한 추가 후 "테스트 실행" 재호출
    // 안내. 설치 대기가 아닌 행에는 재설치 대기 표시를 함께 남긴다 — App URL 이
    // 그 표시를 보고 OAuth 로 보낸다(설치 대기 행은 표시 없이도 OAuth 로 간다).
    // NERV CLE-INT-OAUTH Rationale, Task CLE-T-NNENG8.
    if (isCafe24PrivateWithInstallToken(entity)) {
      await this.markReinstallRequested(entity, {
        credentials: { ...entity.credentials, scopes: mergedScopes },
      });

      return {
        ...buildCafe24PrivatePendingResult(entity.id, entity.installToken),
        scopesAdded,
      };
    }

    rejectCafe24PrivateRowBeforeBegin(entity);

    // Cafe24 Public 은 begin 의 검증이 상점을 providerMeta 에서 읽는다 — 빠뜨리면 credentials 에 mall_id 가 있어도
    // `CAFE24_INVALID_MALL_ID` 로 거절된다(2026-05-15 사용자 보고).
    const providerMeta = buildCafe24BeginMeta(entity);

    return this.oauthService.begin({
      workspaceId,
      userId,
      service: entity.serviceType,
      scopes: mergedScopes,
      mode: 'request_scopes',
      integrationId: entity.id,
      ...(providerMeta ? { providerMeta } : {}),
    });
  }

  async updateScope(
    id: string,
    workspaceId: string,
    userId: string,
    userRole: string | null,
    body: UpdateScopeDto,
  ): Promise<PublicIntegration> {
    // `assertCanModify` 를 쓰지 않는다 — 그쪽은 Organization 이 아니면 통과시키는데, 범위 전환은 personal → organization
    // 승격(자격 증명을 워크스페이스 전체에 공유)이라 늘 Admin 이어야 한다.
    if (!this.isAdmin(userRole)) throw adminRequiredError('change-scope');
    // Admin 도 볼 수 있는 통합만 전환한다 — 남의 personal 은 404(§8). 전환해도 created_by 는 그대로라
    // organization → personal 은 생성자의 personal 이 된다.
    const entity = await this.requireVisible(id, workspaceId, userId);
    const from = entity.scope;
    if (from === body.scope) return this.toPublic(entity);
    if (body.scope === 'personal') {
      await this.switchToPersonalLocked(entity);
    } else {
      await this.updateJudgedOrNotFound(entity, { scope: body.scope });
    }
    const saved = await this.reloadOrNotFound(id, workspaceId);
    await this.auditLogsService.record({
      workspaceId,
      userId,
      action: AUDIT_ACTIONS.INTEGRATION_SCOPE_CHANGED,
      resourceType: 'integration',
      resourceId: saved.id,
      details: { from, to: body.scope },
    });
    return this.toPublic(saved);
  }

  /**
   * 조직 → 개인 전환(REQ-INTMGMT-067). 전환해도 `created_by` 는 그대로라 통합을 만든 사람이 통합 소유자가 된다. 그 사람이
   * 이미 나갔으면 아무도 보거나 지울 수 없는 개인 통합이 다시 생기므로 409 `INTEGRATION_OWNER_NOT_MEMBER` 로 거절한다.
   *
   * 생성과 같은 쓰기 잠금 도우미로 워크스페이스 → 만든 사람의 멤버십 순으로 잠근 뒤 통합 행을 바꾼다. `created_by` 의 첫
   * 읽기는 잠그지 않았으므로 UPDATE 를 판정한 행(`scope='organization'`)에만 걸고 0행이면 404 다. 거절하면 아무것도 바꾸지
   * 않았으므로 감사 로그를 남기지 않는다. 409 에는 `details` 를 싣지 않고 `message` 에 사용자 식별자를 넣지 않는다.
   */
  private async switchToPersonalLocked(entity: Integration): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const lock = await lockForIntegrationWrite(manager, {
        workspaceId: entity.workspaceId,
        personalOwnerId: entity.createdBy,
      });
      if (lock === 'workspace_absent') this.throwIntegrationNotFound();
      if (lock === 'owner_not_member') {
        throw new ConflictException({ ...INTEGRATION_OWNER_NOT_MEMBER });
      }
      await this.updateJudgedOrNotFound(
        entity,
        { scope: 'personal' },
        manager.getRepository(Integration),
      );
    });
  }

  // ---------------------------------------------------------------
  // OAuth
  // ---------------------------------------------------------------

  async reauthorize(
    id: string,
    workspaceId: string,
    userId: string,
    userRole: string | null,
  ): Promise<BeginResult> {
    // OAuth 재인증 콜백은 credentials 를 통째로 교체한다 — 판정이 없으면 누구든 Organization 통합을 자기 외부 계정으로
    // 바꿔치기한다(§8 · Rationale «Personal 통합 소유자 강제»).
    const entity = await this.requireModifiable(
      id,
      workspaceId,
      userId,
      userRole,
      'reauthorize',
    );
    const service = findService(entity.serviceType);

    if (!service?.oauthProvider) {
      // 판정한 행에만 · 바꾸는 컬럼만 쓴다 — 엔티티 `save()` 는 그 사이 바뀐 scope 를 되돌린다.
      await this.updateJudgedOrNotFound(entity, {
        status: 'connected',
        statusReason: null,
        lastError: null,
      });
      await this.auditLogsService.record({
        workspaceId,
        userId,
        action: AUDIT_ACTIONS.INTEGRATION_REAUTHORIZED,
        resourceType: 'integration',
        resourceId: entity.id,
        details: { mode: 'reset' },
      });
      return { authUrl: '', state: '' };
    }

    // Cafe24 Private — 우리 서버가 OAuth 를 시작하지 못한다. 재설치 대기 표시를 남기고 App URL 을 돌려준다. 사용자가
    // Cafe24 에서 「테스트 실행」을 누르면 App URL 이 표시를 보고 OAuth 로 보낸다. 설치 대기 행과 install_token 이 없는 행
    // (설치 시간 초과)은 아래 `rejectCafe24PrivateRowBeforeBegin` 호출이 begin 전에 거절한다. 상태 · 사유는 그대로 둔다 — connected 행은 기존 토큰으로 계속
    // 실행되고 error · expired 행은 OAuth 가 끝날 때까지 실행되지 않는다(`INTEGRATION_NOT_CONNECTED`). 표시는 24시간
    // 동안만 유효하다(`isReinstallRequestActive`).
    // NERV CLE-INT-OAUTH · CLE-INT-MANAGE, Task CLE-T-NNENG8.
    if (
      isCafe24PrivateWithInstallToken(entity) &&
      entity.status !== 'pending_install'
    ) {
      await this.markReinstallRequested(entity);
      return buildCafe24PrivatePendingResult(entity.id, entity.installToken);
    }

    const existingScopes = Array.isArray(entity.credentials.scopes)
      ? (entity.credentials.scopes as string[])
      : (service.scopes?.filter((s) => s.recommended).map((s) => s.value) ??
        []);

    rejectCafe24PrivateRowBeforeBegin(entity);
    const providerMeta = buildCafe24BeginMeta(entity);

    return this.oauthService.begin({
      workspaceId,
      userId,
      service: entity.serviceType,
      scopes: existingScopes,
      mode: 'reauthorize',
      integrationId: entity.id,
      ...(providerMeta ? { providerMeta } : {}),
    });
  }

  // ---------------------------------------------------------------
  // Service metadata
  // ---------------------------------------------------------------

  /**
   * `GET /api/integrations/services/:type/catalog` 의 백엔드 로직. 통합
   * 활동 로그의 `api_label` (catalog key) 을 frontend 가 사람 친화
   * 라벨로 변환할 때 참조하는 메타데이터. SoT: `spec/conventions/cafe24-api-metadata.md
   * §7.5` · `spec/conventions/makeshop-api-metadata.md §2` + 통합 spec §9.3.
   *
   * `cafe24` · `makeshop` 은 backend 메타데이터에서 `operations[]` 를 채워
   * 반환한다 (spec §9.3 초기 응답 정책). 그 외 미지원 서비스 타입
   * (http, database, email, mcp, google, github 등) 은 빈 배열 — 활동
   * 로그의 `apiLabel` 이 NULL 이라 lookup 할 것이 없거나(http · database ·
   * email) 카탈로그 키가 아니라 프런트가 그대로 그린다(mcp 도구 이름). 완전
   * 미지원 type 도 빈 배열을 반환해 frontend 의 1회 fetch + caching 흐름이
   * 분기 없이 일관 동작.
   */
  getServiceCatalog(serviceType: string): OperationCatalogDto {
    if (serviceType === 'cafe24') {
      return buildOperationCatalog('cafe24', listAllCafe24Operations());
    }
    if (serviceType === 'makeshop') {
      return buildOperationCatalog('makeshop', listAllMakeshopOperations());
    }
    return { operations: [] };
  }

  getAvailableServices() {
    // Cafe24 Public app 흐름은 우리 서버에 `CAFE24_CLIENT_ID` / `CAFE24_CLIENT_SECRET`
    // env 가 등록된 경우에만 동작 (앱스토어 등록 앱의 OAuth client credentials).
    // 미등록이면 신규 통합 폼에서 Public 옵션을 숨겨야 한다 — Private 은 사용자가
    // 직접 client_id/secret 을 입력하므로 항상 사용 가능. spec/2-navigation/4-integration.md
    // §5.8 Cafe24 의 `app_type` 필드 enum 분기 기준.
    const cafe24PublicAvailable = Boolean(
      process.env.CAFE24_CLIENT_ID && process.env.CAFE24_CLIENT_SECRET,
    );
    return SERVICE_REGISTRY.map((s) => {
      const base = {
        type: s.type,
        name: s.name,
        oauthProvider: s.oauthProvider ?? null,
        authTypes: s.authVariants.map((v) => v.authType),
        authVariants: s.authVariants,
        scopes: s.scopes ?? [],
      };
      if (s.type === 'cafe24') {
        return {
          ...base,
          meta: { publicAppAvailable: cafe24PublicAvailable },
        };
      }
      return base;
    });
  }

  /**
   * Fetch the raw entity (with decrypted credentials via the TypeORM
   * transformer) for use by the execution engine.
   *
   * 워크스페이스를 보고, 개인 통합이면 개인 통합 사용 판정(CLE-INT-MANAGE 「개인 통합 사용 판정」)의 실행 시점 조건을 본다.
   * 기준은 `use.nodeId` 가 속한 워크플로우의 작성자이고 실행을 시작한 사람은 보지 않는다. 판정을 통과하지 못하면 없는 통합과
   * 같은 예외를 던진다(REQ-INTMGMT-052). 이유는 서버 로그에만 남긴다. 조직 통합은 노드를 읽지 않는다.
   *
   * 사용자 요청 경로의 가시성 판정({@link requireVisible})은 거치지 않는다. 실행 엔진 · 도구 프로바이더만 부른다.
   *
   * `options.scope` 를 넘기면 한 노드 실행 · 한 에이전트 턴 안의 같은 조회가 통합 행 · 판정 사실을 한 번만 읽고 거절 로그도 한 번만
   * 남긴다({@link ExecutionLookupScope}). 판정과 거절 응답은 범위가 있든 없든 같다.
   *
   * Credentials on the returned object are NOT masked — callers must treat
   * the result as secret material and avoid logging it.
   */
  async getForExecution(
    id: string,
    workspaceId: string,
    use: IntegrationUse,
    options: ExecutionLookupOptions = {},
  ): Promise<Integration> {
    const { scope, reread = false } = options;
    if (!scope) return this.lookupForExecution(id, workspaceId, use);
    return scope.lookup(
      { workspaceId, integrationId: id, use },
      () => this.lookupForExecution(id, workspaceId, use, scope),
      reread,
    );
  }

  /** {@link getForExecution} 의 조회 한 번. 범위가 있으면 판정 사실과 거절 로그를 범위에서 같이 쓴다. */
  private async lookupForExecution(
    id: string,
    workspaceId: string,
    use: IntegrationUse,
    scope?: ExecutionLookupScope,
  ): Promise<Integration> {
    const entity = await this.requireEntity(id, workspaceId);
    if (isPersonalIntegration(entity)) {
      const factsArgs = {
        nodeId: use.nodeId,
        workspaceId,
        integrationOwnerId: entity.createdBy,
      };
      const loadFacts = () => loadExecutionUseFacts(this.dataSource, factsArgs);
      const facts = await (scope
        ? scope.useFacts(factsArgs, loadFacts)
        : loadFacts());
      const reason = judgePersonalIntegrationUse({
        path: 'execution',
        integrationOwnerId: entity.createdBy,
        workflowAuthorId: facts.workflowAuthorId,
        ownerIsMember: facts.ownerIsMember,
        fromExpression: use.fromExpression,
      });
      if (reason) {
        const rejection = {
          workspaceId,
          nodeId: use.nodeId,
          integrationId: entity.id,
          reason,
        };
        if (!scope || scope.claimRejectionLog(rejection)) {
          logPersonalIntegrationUseRejection(this.logger, {
            path: 'execution',
            ...rejection,
          });
        }
        this.throwIntegrationNotFound();
      }
    }
    if (isUnreadableCredentials(entity.credentials)) {
      throw new IntegrationCredentialsUnreadableError(entity.id);
    }
    return entity;
  }

  // ---------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------

  private async requireEntity(
    id: string,
    workspaceId: string,
  ): Promise<Integration> {
    const entity = await this.integrationRepository.findOne({
      where: { id, workspaceId },
    });
    if (!entity) this.throwIntegrationNotFound();
    return entity;
  }

  private toPublic(entity: Integration): PublicIntegration {
    const credsUnreadable = isUnreadableCredentials(entity.credentials);
    const lastErrorUnreadable = isUnreadableCredentials(entity.lastError);
    // C-6: service-specific derived fields (meta.appType + top-level appUrl)
    // dispatched via INTEGRATION_DERIVED_REGISTRY keyed by serviceType, instead
    // of the old cafe24-hardcoded branches. The install-URL needs the app base
    // URL so it's threaded through the context.
    const derived = buildDerivedFields(
      entity,
      { appBaseUrl: getAppBaseUrl() },
      credsUnreadable,
    );
    const meta: IntegrationMeta = { appType: derived.appType };
    // `installToken` / `installTokenIssuedAt` 는 PublicIntegration 응답에서
    // 제외 — App URL path segment 안에 이미 포함되어 별도 필드 노출은 식별자
    // 분산을 유발한다. spec/2-navigation/4-integration.md Rationale "Cafe24
    // App URL 상세 페이지 표시" 참조. entity spread 후 명시적 제거.
    // `consecutiveNetworkFailures` 는 health 판정의 내부 카운터라 함께 뺀다(CLE-T-M2FG35).
    const {
      installToken: _installToken,
      installTokenIssuedAt: _installTokenIssuedAt,
      consecutiveNetworkFailures: _consecutiveNetworkFailures,
      ...sanitizedEntity
    } = entity;
    void _installToken;
    void _installTokenIssuedAt;
    void _consecutiveNetworkFailures;
    const appUrl = derived.appUrl;
    // 재설치 대기 표시는 유효할 때만 싣는다(24시간 — `isReinstallRequestActive`). 만료된 표시는 값이 DB 에 남아 있어도
    // `null` 이다 — 상세 화면의 안내 배너는 이 값만 보므로 판정을 서버 한곳에서 한다.
    const reinstallRequestedAt = isReinstallRequestActive(entity)
      ? entity.reinstallRequestedAt
      : null;
    // autoRefresh — derived from service registry, not a DB column. Computed
    // once per response. credsUnreadable 분기에서도 service 정의 기반이라
    // 일관된 값. spec/2-navigation/4-integration.md §9.1 + Rationale.
    const autoRefresh =
      findService(entity.serviceType)?.supportsTokenAutoRefresh === true;
    if (credsUnreadable) {
      // Single corrupted row must not leak the sentinel marker into the API
      // response and must surface as a reconnect prompt rather than a
      // half-broken "connected" card.
      return {
        ...sanitizedEntity,
        credentials: {},
        lastError: lastErrorUnreadable ? null : entity.lastError,
        status: 'error',
        statusReason: 'credentials_unreadable',
        credentialsStatus: 'needs_reauth',
        meta,
        appUrl,
        reinstallRequestedAt,
        autoRefresh,
      };
    }
    return {
      ...sanitizedEntity,
      credentials: maskCredentials(
        entity.credentials,
        entity.serviceType,
        entity.authType,
      ),
      lastError: lastErrorUnreadable ? null : entity.lastError,
      credentialsStatus: 'ok',
      meta,
      appUrl,
      reinstallRequestedAt,
      autoRefresh,
    };
  }

  /**
   * serviceType/authType 조합이 service-registry(`findVariant`)에 존재하는지 검증.
   * `create()`(저장)와 `previewTest()`(미저장 미리보기) 가 공유하는 단일 진입점 —
   * m-1 에서 옛 controller 인라인 검증을 본 메서드로 일원화해(중복 제거) controller 의
   * 도메인 registry 직접 의존을 제거했다.
   *
   * **내부 공유 guard** (`private`) — 외부에서 직접 호출하지 않는다. 소비자는 `create()`/
   * `previewTest()` 경유로 검증된다.
   *
   * @param serviceType 통합 서비스 타입 (예: `http`, `mcp`, `cafe24`).
   * @param authType 인증 방식 (예: `api_key`, `bearer_token`).
   * @throws {BadRequestException} 미지원 조합이면 `INTEGRATION_INVALID_SERVICE` (400).
   */
  private validateServiceAuthType(serviceType: string, authType: string): void {
    const variant = findVariant(serviceType, authType);
    if (!variant) {
      throw new BadRequestException({
        code: 'INTEGRATION_INVALID_SERVICE',
        message: `Unsupported service/auth combination: ${serviceType}/${authType}`,
      });
    }
  }

  private isAdmin(role: string | null): boolean {
    return !!role && ADMIN_ROLES.has(role);
  }

  /**
   * Map a Postgres unique-violation (23505) onto the right 409 error.
   *
   * `serviceType` is supplied by the caller (the entity/DTO being saved) so the
   * unified store-identifier UNIQUE index ({@link STORE_IDENTIFIER_UNIQUE_CONSTRAINT},
   * V072 — `(workspace_id, service_type, mall_id)`) can be translated to the
   * per-service "already connected" code via the {@link ALREADY_CONNECTED_BY_SERVICE}
   * `Record<string, {code, message}>` registry (see `integrations.constants.ts`)
   * instead of the old per-service index-name branches. Unknown/unmapped
   * services degrade to {@link GENERIC_ALREADY_CONNECTED} (still a 409).
   *
   * See `spec/1-data-model.md §3` for the full index table.
   *
   * @param err  The raw error thrown by the TypeORM/Postgres driver.
   * @param serviceType  `integration.service_type` of the row being saved
   *   (optional — omitting yields the generic 409 fallback).
   */
  private throwIfUniqueViolation(err: unknown, serviceType?: string): void {
    const code = (err as { code?: string })?.code;
    const constraint = (err as { constraint?: string })?.constraint;
    if (code !== '23505') return;
    if (constraint === WORKSPACE_NAME_UNIQUE_CONSTRAINT) {
      throw new ConflictException({ ...INTEGRATION_NAME_TAKEN });
    }
    // 통일 store-identifier UNIQUE `(workspace_id, service_type, mall_id) WHERE
    // mall_id IS NOT NULL` (V072) — cafe24 Public finalize race / begin pre-check
    // 통과 후 DB-level race / makeshop shop_uid 중복 등 모든 service 의 중복
    // 식별자 INSERT 가 본 constraint 로 잡힌다. serviceType 으로 service 별 코드를
    // 분기 (옛 per-service 인덱스 분기 대체). 미등록 service 는 generic 409 로
    // degrade. spec/2-navigation/4-integration.md §9.4 / §5.9 race backstop.
    if (constraint === STORE_IDENTIFIER_UNIQUE_CONSTRAINT) {
      const mapped =
        (serviceType && ALREADY_CONNECTED_BY_SERVICE[serviceType]) ||
        GENERIC_ALREADY_CONNECTED;
      throw new ConflictException({
        code: mapped.code,
        message: mapped.message,
      });
    }
  }

  private async dispatchTest(
    serviceType: string,
    authType: string,
    credentials: Record<string, unknown>,
  ): Promise<IntegrationTestResult> {
    // Step 1: structural validation always runs first — the transport probe
    // would just fail with a less-actionable error if required fields are
    // missing.
    const errors = validateCredentials(serviceType, authType, credentials);
    if (errors.length) {
      return { success: false, message: errors.join('; ') };
    }
    // Step 2: services with a registered transport tester perform a real
    // round-trip; the rest fall back to the structural-only "ok" until a
    // transport tester is added for them.
    const tester = this.transportTesters.get(serviceType);
    if (tester) {
      return this.connectionTestLimit(() => tester(authType, credentials));
    }
    return {
      success: true,
      message: 'Connection successful',
    };
  }

  /**
   * Email(SMTP) 통합 연결 테스트 — `nodemailer` transporter 의 `verify()` 로
   * 실제 SMTP 접속 + 인증 + (STARTTLS/TLS) 핸드셰이크를 검증한다. 종전엔
   * transport tester 가 없어 구조 검증만 통과하면 무조건 "성공" 으로 표시돼,
   * 인증 실패한 자격증명도 연결 성공으로 보이던 문제를 해소한다.
   *
   * 구성은 send-email 핸들러의 `resolveTransport` 와 동일한 매핑을 따른다
   * (`secure: 'tls'` → 암묵 TLS, `'starttls'` → requireTLS). 단 연결 테스트는
   * 1회성이므로 pool 을 쓰지 않고, 매달리지 않도록 짧은 타임아웃을 둔다.
   * `dispatchTest` 가 `validateCredentials` 로 필수 필드(host/port/secure/
   * username/password)를 이미 보장하므로 여기서는 형변환만 한다.
   */
  private async testEmailTransport(
    _authType: string,
    credentials: Record<string, unknown>,
  ): Promise<IntegrationTestResult> {
    // SSRF 가드 (기본 ON) — 사설 · loopback · link-local · CGNAT host 로의 연결 시도를 차단한다.
    // `ALLOW_PRIVATE_HOST_TARGETS=true` 로만 끈다. send_email 발송 경로 · HTTP Request 노드와 같은 가드.
    // 연결 전 판정에 더해 `getSocket` 이 연결할 때 푼 주소를 다시 판정한다(CLE-T-PTCRM4).
    // 판정 원문(host · IP)은 헬퍼가 서버 경고 로그에만 남긴다(CLE-T-FWSAJ4 · CLE-T-NTKWWV).
    const preflight = await runSsrfPreflight(
      () => checkSmtpHost(credentials.host as string),
      this.logger,
      'email connection test',
    );
    if (preflight === 'guard_failed') {
      // 판정이 아닌 오류(가드의 고장)는 «host 가 막혔다» 로 보고하지 않는다. 코드는 연결 실패로 두고 고정 문구를
      // 낸다(CLE-T-PTCRM4).
      return {
        success: false,
        code: CONNECTION_TEST_CODES.EMAIL_CONNECT_FAILED,
        message: SSRF_GUARD_FAILED_CLIENT_MESSAGE,
      };
    }
    if (preflight === 'blocked') {
      // 연결 테스트 응답에는 고정 문구만 간다.
      return {
        success: false,
        code: CONNECTION_TEST_CODES.EMAIL_HOST_BLOCKED,
        message: EMAIL_HOST_BLOCKED_MESSAGE,
      };
    }
    const secure = credentials.secure as 'none' | 'starttls' | 'tls';
    const transporter = createTransport({
      host: credentials.host as string,
      port: credentials.port as number,
      secure: secure === 'tls',
      requireTLS: secure === 'starttls',
      auth: {
        user: credentials.username as string,
        pass: credentials.password as string,
      },
      // 연결 테스트가 응답 없는 서버에 매달리지 않도록 3종 타임아웃을 동일하게 둔다.
      connectionTimeout: SMTP_TEST_TIMEOUT_MS,
      greetingTimeout: SMTP_TEST_TIMEOUT_MS,
      socketTimeout: SMTP_TEST_TIMEOUT_MS,
      getSocket: guardedSmtpGetSocket(),
    });
    try {
      await transporter.verify();
      return { success: true, message: 'Connection successful' };
    } catch (err) {
      if (findConnectTimeBlock(err, this.logger, 'email connection test')) {
        return {
          success: false,
          code: CONNECTION_TEST_CODES.EMAIL_HOST_BLOCKED,
          message: EMAIL_HOST_BLOCKED_MESSAGE,
        };
      }
      return {
        success: false,
        message: clampMessage(err instanceof Error ? err.message : String(err)),
        code: CONNECTION_TEST_CODES.EMAIL_CONNECT_FAILED,
      };
    } finally {
      transporter.close();
    }
  }

  private async testMcpTransport(
    authType: string,
    credentials: Record<string, unknown>,
  ): Promise<IntegrationTestResult> {
    const params = readMcpConnectParams(authType, credentials);
    if ('problem' in params) {
      return {
        success: false,
        message: params.problem,
        code: MCP_ERROR_CODES.AUTH_FAILED,
      };
    }
    const result = await this.mcpTestConnection.test(params);
    if (result.success) {
      return {
        success: true,
        message: result.message,
        capabilities: result.capabilities,
        serverInfo: result.serverInfo,
        preview: result.preview,
      };
    }
    return {
      success: false,
      message: result.message,
      code: result.code ?? 'MCP_CONNECT_FAILED',
    };
  }
}
