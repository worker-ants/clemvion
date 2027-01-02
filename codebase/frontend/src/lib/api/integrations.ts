import { apiClient } from "./client";

export type IntegrationStatus = "connected" | "expired" | "error" | "pending_install";
export type IntegrationScope = "personal" | "organization";
// `expiring` and `attention` are virtual filter values — spec
// /2-navigation/4-integration.md §2.3, §9.1, Rationale "Attention 가상
// 필터값". The DB Integration.status enum holds only `connected`/`expired`/
// `error`/`pending_install`; the backend rewrites these two virtual values
// into union WHERE clauses.
export type ListStatusFilter =
  | "all"
  | "attention"
  | "connected"
  | "expiring"
  | "expired"
  | "error";

export type CredentialsStatus = "ok" | "needs_reauth";

export interface Cafe24PrivatePendingBase {
  mode: "cafe24_private_pending";
  integrationId: string;
  appUrl: string;
  callbackUrl: string;
  /**
   * `oauth/begin`(`new`)이 만들거나 다시 쓴 설치 대기 행의 공개 범위. 다시 쓴 행은 공개 범위가 바뀌지 않아 요청과
   * 다를 수 있다(REQ-INTOAUTH-067). 재인증 · 추가 권한 요청 응답에는 없다.
   */
  scope?: IntegrationScope;
}

/**
 * MakeShop install-first confidential-client pending result. Returned by
 * `oauth/begin {service:'makeshop'}` — the merchant must register the returned
 * `appUrl` as the ShopStore app's App URL in MakeShop Partner Center, then the
 * ShopStore install drives the callback. shop_uid is NOT supplied at begin; it
 * arrives via the install redirect. spec/2-navigation/4-integration.md §5.9.
 */
export interface MakeshopPendingBase {
  mode: "makeshop_pending_install";
  integrationId: string;
  appUrl: string;
  callbackUrl: string;
  /** 만들거나 다시 쓴 설치 대기 행의 공개 범위(REQ-INTOAUTH-067). */
  scope?: IntegrationScope;
}

export type OAuthBeginResult =
  | { authUrl: string; state: string }
  | Cafe24PrivatePendingBase
  | MakeshopPendingBase;

export type RequestScopesResult =
  | { authUrl: string; state: string }
  | (Cafe24PrivatePendingBase & { scopesAdded: string[] })
  | (MakeshopPendingBase & { scopesAdded: string[] });

export interface IntegrationMeta {
  appType: "public" | "private" | null;
}

export interface IntegrationDto {
  id: string;
  workspaceId: string;
  serviceType: string;
  name: string;
  authType: string;
  credentials: Record<string, unknown>;
  scope: IntegrationScope;
  status: IntegrationStatus;
  statusReason: string | null;
  credentialsStatus: CredentialsStatus;
  tokenExpiresAt: string | null;
  lastUsedAt: string | null;
  lastRotatedAt: string | null;
  lastError:
    | {
        code?: string;
        message?: string;
        at?: string;
        /**
         * Per-status_reason structured context. Backend may populate
         * `requiresCafe24Approval: string[]` when a Cafe24 scope failure
         * overlaps the partner-approval list. Other known keys are
         * provider-defined extensions — readers MUST runtime-check the
         * fields they consume (the index signature on this type only
         * promises "JSON-shaped" not "schema-validated").
         * SoT: `spec/conventions/cafe24-restricted-scopes.md` §4.3.
         */
        details?: {
          requiresCafe24Approval?: string[];
        } & Record<string, unknown>;
      }
    | Record<string, unknown>
    | null;
  meta: IntegrationMeta;
  /**
   * Cafe24 Private 통합 한정의 actionable URL. Cafe24 Developers Console
   * 의 "앱 URL" 갱신용으로 상세 페이지 App URL 카드가 노출.
   * `${APP_URL}/api/3rd-party/cafe24/install/:installToken` 형식이며, 그 외
   * 통합은 항상 `null`. `installToken` 은 본 URL 의 path segment 안에만
   * 존재하며 별도 필드로 노출되지 않는다 — 식별자 분산 방지.
   * spec/2-navigation/4-integration.md §9.1 + Rationale "Cafe24 App URL
   * 상세 페이지 표시".
   */
  appUrl: string | null;
  /**
   * Cafe24 Private 재설치 대기 표시 시각. 권한 추가 · 재인증이 남기고 콜백이
   * 성공하면 `null` 로 돌아간다. 값이 있으면 상세 화면이 Cafe24 Developers 의
   * '테스트 실행' 안내를 띄운다. 표시는 남긴 뒤 24시간 동안만 유효하고, 서버가
   * 만료를 판정해 그 뒤에는 `null` 을 보낸다(화면은 이 값만 본다). 그 외 통합은
   * 항상 `null`. 서버는 늘 `string | null` 을 보낸다. optional 로 둔 것은 이
   * 필드가 없는 테스트 픽스처가 많아서다. NERV CLE-INT-OAUTH · CLE-T-NNENG8.
   */
  reinstallRequestedAt?: string | null;
  /**
   * 자동 갱신 가능 통합 식별자 (derived 가상 필드 — 백엔드
   * `ServiceDefinition.supportsTokenAutoRefresh` 에서 매 응답 시점에 계산.
   * DB 컬럼 아님). 현재 cafe24·makeshop 만 true, google(갱신 경로 없음)·github 포함
   * 그 외는 false (CLE-T-81270P).
   * UI 의 attention/expiring 술어 제외, 상세 페이지 헤더의 "Auto-renews"
   * 보조 라벨, Reauthorize hover 안내의 분기 신호.
   * spec/2-navigation/4-integration.md §9.1 + Rationale "자동 갱신 통합을
   * attention 술어에서 제외 (2026-05-17)".
   */
  autoRefresh: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CredentialField {
  key: string;
  label: string;
  type: "string" | "number" | "enum" | "record";
  required: boolean;
  secret?: boolean;
  enum?: string[];
  default?: string | number;
  placeholder?: string;
  description?: string;
}

export interface AuthVariant {
  authType: string;
  label: string;
  fields: CredentialField[];
}

export interface ScopeOption {
  value: string;
  label: string;
  recommended?: boolean;
  /**
   * Cafe24 partner-approval marker — true when this scope requires explicit
   * approval from Cafe24 before consent succeeds. Frontend renders a ⚠
   * badge + tooltip. SoT: `spec/conventions/cafe24-restricted-scopes.md` §1.
   */
  requiresApproval?: boolean;
}

export interface ServiceDefinition {
  type: string;
  name: string;
  oauthProvider: "google" | "github" | null;
  authTypes: string[];
  authVariants: AuthVariant[];
  scopes: ScopeOption[];
  /**
   * Service-specific availability hints derived server-side from env / runtime
   * config. Currently populated only for cafe24 — `publicAppAvailable` reflects
   * whether the deployment has `CAFE24_CLIENT_ID` / `CAFE24_CLIENT_SECRET` set
   * (i.e. whether the app-store public-app OAuth flow is usable). Private apps
   * are always available because the user supplies their own client_id/secret.
   */
  meta?: { publicAppAvailable?: boolean };
}

/**
 * 노드가 통합을 참조하는 방식. `direct` 는 노드 `config.integrationId`, `mcp` 는 AI 에이전트 `config.mcpServers[]`,
 * `connection` 은 SOP 에이전트 `config.connections.<서비스 유형>` 이다(REQ-INTMGMT-018).
 */
export type UsageKind = "direct" | "mcp" | "connection";

export interface UsageWorkflow {
  workflowId: string;
  workflowName: string;
  isActive: boolean;
  /**
   * 워크플로우 작성자가 통합 소유자인지. 조직 통합을 개인으로 바꾸면 `false` 인 워크플로우의 노드가 이 통합을 쓰지 못한다.
   */
  authorIsIntegrationOwner: boolean;
  nodes: { id: string; label: string; type: string; usageKind: UsageKind }[];
}

export interface ActivityItem {
  id: string;
  integrationId: string;
  nodeExecutionId: string;
  workflowId: string;
  status: "success" | "failed";
  error: Record<string, unknown> | null;
  durationMs: number;
  at: string;
  /**
   * INT-US-05 — API 식별 정보. 통합별로 채우기 정책이 비대칭이라 3필드 모두
   * optional. SoT: `spec/4-nodes/4-integration/_product-overview.md INT-US-05`.
   *  - cafe24: `apiLabel` = `cafe24.<resource>.<operation>` (catalog key)
   *  - http-request / database-query / send-email: `apiLabel` = null,
   *    `apiMethod`/`apiPath` 채워짐
   *  - mcp(외부 MCP 서버): `apiLabel` = 서버가 알린 도구 이름, `apiMethod`/`apiPath` = null
   */
  apiLabel?: string | null;
  apiMethod?: string | null;
  apiPath?: string | null;
}

/**
 * `GET /api/integrations/services/:type/catalog` 응답. cafe24 만 채워지고
 * 그 외 서비스는 빈 배열. SoT: `spec/2-navigation/4-integration.md §9.3`.
 */
export interface OperationCatalogEntry {
  key: string;
  method: string;
  path: string;
  labelKey: string;
  descriptionKey?: string;
}

export interface OperationCatalogResponse {
  operations: OperationCatalogEntry[];
}

/** MCP 서버가 알린 도구 하나. `title` 과 `description` 은 서버가 알렸을 때만 온다. */
export interface McpListedTool {
  name: string;
  title?: string;
  description?: string;
  /** 서버가 알린 입력 규격(JSON Schema). */
  inputSchema: Record<string, unknown>;
}

/** `GET /api/integrations/:id/mcp-tools` 응답. 받지 못한 도구가 남았으면 `truncated` 가 `true` 다. */
export interface McpToolListResponse {
  items: McpListedTool[];
  truncated: boolean;
}

export interface ActivityResponse {
  items: ActivityItem[];
  summary: {
    totalCalls: number;
    successRate: number;
    dailyCounts: { date: string; count: number; failed: number }[];
  };
}

export interface ListParams {
  page?: number;
  limit?: number;
  q?: string;
  scope?: "personal" | "organization" | "all";
  serviceType?: string[];
  status?: ListStatusFilter;
}

function unwrap<T>(raw: { data?: T } | T): T {
  if (raw && typeof raw === "object" && "data" in (raw as Record<string, unknown>)) {
    const d = (raw as { data?: T }).data;
    if (d !== undefined) return d;
  }
  return raw as T;
}

/** 연결 테스트 결과. */
export interface ConnectionTestResult {
  success: boolean;
  /** 서버의 영문 문구. 화면은 `code` · `unverifiedReason` 으로 문구를 먼저 고른다(`lib/api/integration-error-codes.ts`). */
  message: string;
  /** 실패 분류 코드. 성공이면 없다. */
  code?: string;
  /** 성공했지만 자격 증명을 확인하지 못했을 때만 `false` 다. 필드가 없으면(옛 서버 포함) 보통의 성공이다. */
  verified?: boolean;
  /** 자격 증명을 확인하지 못한 이유 코드. `verified: false` 와 함께 온다. */
  unverifiedReason?: string;
  /** 웹훅 테스트나 자격 증명을 확인하지 못한 HTTP 테스트가 받은 상태 코드. 웹훅의 성공은 4xx · 5xx 일 수 있다. */
  statusCode?: number;
}

export const integrationsApi = {
  async list(params: ListParams = {}) {
    const { data } = await apiClient.get("/integrations", { params });
    // Paginated response: { data: IntegrationDto[], pagination }
    return data as {
      data: IntegrationDto[];
      pagination: { page: number; limit: number; totalItems: number; totalPages: number };
    };
  },

  async services(): Promise<ServiceDefinition[]> {
    const { data } = await apiClient.get("/integrations/services");
    return unwrap<ServiceDefinition[]>(data);
  },

  async get(id: string): Promise<IntegrationDto> {
    const { data } = await apiClient.get(`/integrations/${id}`);
    return unwrap<IntegrationDto>(data);
  },

  async usages(id: string): Promise<UsageWorkflow[]> {
    const { data } = await apiClient.get(`/integrations/${id}/usages`);
    return unwrap<UsageWorkflow[]>(data);
  },

  async activity(id: string, params: { limit?: number; days?: number } = {}) {
    const { data } = await apiClient.get(`/integrations/${id}/activity`, {
      params,
    });
    return unwrap<ActivityResponse>(data);
  },

  /**
   * 서비스 타입별 API operation 카탈로그. Recent activity 탭이 `apiLabel`
   * (catalog key) 을 사람 친화 라벨로 변환할 때 i18n dict 와 결합해 사용.
   * cafe24 만 채워지고 나머지 서비스는 빈 배열.
   */
  async catalog(type: string): Promise<OperationCatalogResponse> {
    const { data } = await apiClient.get(`/integrations/services/${type}/catalog`);
    return unwrap<OperationCatalogResponse>(data);
  },

  async create(body: {
    serviceType: string;
    name: string;
    authType: string;
    credentials?: Record<string, unknown>;
    scope?: IntegrationScope;
    previewToken?: string;
  }): Promise<IntegrationDto> {
    const { data } = await apiClient.post("/integrations", body);
    return unwrap<IntegrationDto>(data);
  },

  async previewTest(body: {
    serviceType: string;
    authType: string;
    credentials: Record<string, unknown>;
  }): Promise<ConnectionTestResult> {
    const { data } = await apiClient.post("/integrations/preview-test", body);
    return unwrap<ConnectionTestResult>(data);
  },

  async oauthBegin(body: {
    service: string;
    scopes: string[];
    mode: "new" | "reauthorize" | "request_scopes";
    integrationId?: string;
    integrationName?: string;
    scope?: IntegrationScope;
    // Cafe24-only fields — backend ignores them for other services.
    // mall_id is part of the base URL, so it must be supplied before the
    // authorize popup opens. Public apps read client_id/secret from server
    // env; private apps pass them in here for the state-row TTL.
    mallId?: string;
    appType?: "public" | "private";
    clientId?: string;
    clientSecret?: string;
  }): Promise<OAuthBeginResult> {
    const { data } = await apiClient.post("/integrations/oauth/begin", body);
    return unwrap<OAuthBeginResult>(data);
  },

  async update(
    id: string,
    body: { name?: string },
  ): Promise<IntegrationDto> {
    const { data } = await apiClient.patch(`/integrations/${id}`, body);
    return unwrap<IntegrationDto>(data);
  },

  async remove(id: string): Promise<void> {
    await apiClient.delete(`/integrations/${id}`);
  },

  async test(id: string): Promise<ConnectionTestResult> {
    const { data } = await apiClient.post(`/integrations/${id}/test`);
    return unwrap<ConnectionTestResult>(data);
  },

  /** MCP 통합의 도구 목록. 부를 때마다 서버에 연결해 읽고 도구는 부르지 않는다. NERV CLE-INT-MCP-CONN 「도구 목록 조회」. */
  async mcpTools(id: string): Promise<McpToolListResponse> {
    const { data } = await apiClient.get(`/integrations/${id}/mcp-tools`);
    return unwrap<McpToolListResponse>(data);
  },

  async rotate(
    id: string,
    credentials: Record<string, unknown>,
  ): Promise<IntegrationDto> {
    const { data } = await apiClient.post(`/integrations/${id}/rotate`, {
      credentials,
    });
    return unwrap<IntegrationDto>(data);
  },

  async reauthorize(id: string): Promise<OAuthBeginResult> {
    const { data } = await apiClient.post(`/integrations/${id}/reauthorize`);
    return unwrap<OAuthBeginResult>(data);
  },

  async requestScopes(
    id: string,
    scopes: string[],
  ): Promise<RequestScopesResult> {
    const { data } = await apiClient.post(
      `/integrations/${id}/request-scopes`,
      { scopes },
    );
    return unwrap<RequestScopesResult>(data);
  },

  async updateScope(
    id: string,
    scope: IntegrationScope,
  ): Promise<IntegrationDto> {
    const { data } = await apiClient.patch(`/integrations/${id}/scope`, {
      scope,
    });
    return unwrap<IntegrationDto>(data);
  },

  /**
   * Cafe24 mall_id 사전 중복 감지.
   *
   * `/integrations/new` 의 cafe24 step 에서 mall_id 입력 시점에 debounce 로
   * 호출. 같은 워크스페이스에 같은 mall_id 의 cafe24 통합이 이미 존재하면
   * inline 경고 배너를 띄워 OAuth 진입 자체를 사전 차단한다.
   *
   * 응답에는 자격 증명·토큰·timestamps 가 포함되지 않으며, 가장 제한적인
   * 상태 (`connected > pending_install > error > expired`) 만 반환된다.
   *
   * `signal` 인자로 AbortController.signal 을 받으면 호출자가 unmount /
   * 사용자 입력 변경 시 in-flight 요청을 cancel 할 수 있다 (backend 호출
   * 자체를 차단해 부하·throttle 카운터 절약). spec/2-navigation/4-integration.md §9.2.
   */
  async cafe24Precheck(
    mallId: string,
    signal?: AbortSignal,
  ): Promise<Cafe24PrecheckResult> {
    const { data } = await apiClient.get("/integrations/cafe24/precheck", {
      params: { mallId },
      signal,
    });
    return unwrap<Cafe24PrecheckResult>(data);
  },

  /**
   * MakeShop shop_uid 사전 중복 감지 — cafe24Precheck 의 makeshop 대응.
   * 같은 워크스페이스에 같은 shop_uid 의 makeshop 통합이 이미 존재하는지 확인.
   * 응답 shape 은 cafe24 와 동일 (`Cafe24PrecheckResult`). `signal` 로 in-flight
   * 요청 cancel 가능. spec/2-navigation/4-integration.md §5.9 / §9.2.
   */
  async makeshopPrecheck(
    shopUid: string,
    signal?: AbortSignal,
  ): Promise<Cafe24PrecheckResult> {
    const { data } = await apiClient.get("/integrations/makeshop/precheck", {
      params: { shopUid },
      signal,
    });
    return unwrap<Cafe24PrecheckResult>(data);
  },
};

export interface Cafe24PrecheckResult {
  conflict: boolean;
  existingIntegrationId?: string;
  existingName?: string;
  status?: "connected" | "pending_install" | "expired" | "error";
}

/**
 * MakeShop precheck response — identical shape to `Cafe24PrecheckResult`.
 * Declared as an alias (INFO8) so callers in MakeShop context reference a
 * MakeShop-specific type name, making future shape divergence easier to handle.
 */
export type MakeshopPrecheckResult = Cafe24PrecheckResult;
