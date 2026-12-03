/**
 * 인증 설정(AuthConfig) 생성/편집 폼의 순수 로직 — 페이로드 조립·검증·기본값·폼 초기화.
 * 프레젠테이션(page.tsx)에서 분리해 단위 테스트 가능하게 한다 (spec/2-navigation/6-config.md §A.2).
 */

export type AuthConfigType = "api_key" | "bearer_token" | "basic_auth" | "hmac";

/** 폼/페이로드 기본값 단일 소스 (이전엔 page.tsx 여러 곳에 하드코딩). */
export const AUTH_CONFIG_DEFAULTS = {
  apiKeyHeader: "X-API-Key",
  hmacHeader: "X-Hub-Signature-256",
  hmacAlgorithm: "sha256",
} as const;

/** "한 줄에 IP/CIDR 하나" textarea → 공백·빈 줄 제거한 배열. CRLF/LF 모두 처리. */
export function parseIpWhitelist(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** IPv6(+CIDR) pragmatic 검증 — `:::`·중복 `::`·비-hex·4 초과 그룹·잘못된 prefix 배제. */
function isValidIpv6OrCidr(entry: string): boolean {
  const parts = entry.split("/");
  if (parts.length > 2) return false;
  const [addr, prefix] = parts;
  if (prefix !== undefined && !/^(\d|[1-9]\d|1[01]\d|12[0-8])$/.test(prefix)) {
    return false; // /0–128 만 허용
  }
  if (!addr.includes(":")) return false;
  if (/:::/.test(addr)) return false; // 3+ 연속 콜론 불가
  if ((addr.match(/::/g) ?? []).length > 1) return false; // '::' 압축 1회 한정
  if (!/^[0-9a-fA-F:]+$/.test(addr)) return false; // hex + 콜론만
  const groups = addr.split(":").filter((g) => g.length > 0);
  if (addr !== "::" && groups.length === 0) return false; // 최소 1 hex 그룹(단 "::" 허용)
  if (groups.some((g) => g.length > 4)) return false; // 그룹당 최대 4 hex
  return true;
}

/**
 * IPv4/IPv4-CIDR 또는 IPv6/IPv6-CIDR 형식인지 (pragmatic). 전체 RFC 검증은 아니나
 * `javascript:alert(1)`·`:::` 같은 명백한 비-IP 를 거른다. 최종 시행은 백엔드의
 * `ip-address` 라이브러리 기반 fail-closed 매칭 — 본 검증은 입력 단계 UX 가드.
 */
export function isValidIpOrCidr(entry: string): boolean {
  // IPv4 (옵션 /0–32)
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(\/(\d|[12]\d|3[0-2]))?$/;
  const m = entry.match(v4);
  if (m) {
    return [m[1], m[2], m[3], m[4]].every((octet) => Number(octet) <= 255);
  }
  return isValidIpv6OrCidr(entry);
}

/** RFC 7230 token 문자만으로 이뤄진 유효 HTTP 헤더명인지 (개행·콜론·공백 차단). */
export function isValidHeaderName(name: string): boolean {
  return /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name);
}

export interface AuthConfigFormState {
  name: string;
  type: AuthConfigType;
  apiKeyHeader: string;
  hmacHeader: string;
  hmacAlgorithm: "sha256" | "sha512";
  username: string;
  password: string;
  ipWhitelistRaw: string;
}

export interface AuthConfigPayload {
  name: string;
  type: AuthConfigType;
  config: Record<string, unknown>;
  ipWhitelist?: string[];
}

/**
 * 타입별 config 객체를 조립하는 내부 헬퍼 — `buildAuthConfigPayload`(create) 와
 * `buildAuthConfigUpdatePayload`(edit) 에서 공유한다.
 *
 * `mode='create'`: api_key headerName 은 공백이면 미포함(백엔드 기본값 X-API-Key 적용).
 * `mode='edit'`:   api_key headerName 은 항상 명시 전송(공백이면 기본값으로 대체).
 *
 * basic_auth password 는 edit 모드에서 싣지 않는다 — 비밀값이므로 재발급 경로 전용.
 */
function buildTypeConfig(
  state: AuthConfigFormState,
  mode: "create" | "edit",
): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  if (state.type === "hmac") {
    config.header = state.hmacHeader.trim() || AUTH_CONFIG_DEFAULTS.hmacHeader;
    config.algorithm = state.hmacAlgorithm;
  }
  if (state.type === "api_key") {
    const header = state.apiKeyHeader.trim();
    if (mode === "edit") {
      // 편집은 항상 명시 전송 — 공백이면 기본값 적용.
      config.headerName = header || AUTH_CONFIG_DEFAULTS.apiKeyHeader;
    } else {
      // 생성은 공백이면 미포함(백엔드 기본값 X-API-Key 로 처리).
      if (header) config.headerName = header;
    }
  }
  if (state.type === "basic_auth") {
    config.username = state.username.trim();
    if (mode === "create") {
      // password 는 비밀값 — 생성 시에만 포함, 편집 폼에서는 재발급 경로로만 변경.
      config.password = state.password;
    }
  }
  return config;
}

/** 폼 상태 → POST /auth-configs 페이로드 (순수). 빈 ipWhitelist 는 미포함. */
export function buildAuthConfigPayload(
  state: AuthConfigFormState,
): AuthConfigPayload {
  const config = buildTypeConfig(state, "create");
  const ipWhitelist = parseIpWhitelist(state.ipWhitelistRaw);
  return {
    name: state.name,
    type: state.type,
    config,
    ...(ipWhitelist.length > 0 ? { ipWhitelist } : {}),
  };
}

/** PATCH /auth-configs/:id 페이로드 (편집). type·비밀값은 불변 — 미포함.
 *  config 는 non-secret 키만 담고, 백엔드가 기존 config 에 shallow-merge 하며
 *  비밀값(key/token/secret/password)은 보존한다. ipWhitelist 는 빈 배열도 전송해
 *  전체 삭제를 허용한다(생성 폼과 달리 미포함 시 "변경 없음" 이 아니라 비움 의도).
 *  복호화하지 못한 설정을 편집할 때는 config 를 싣지 않는다. */
export interface AuthConfigUpdatePayload {
  name: string;
  config?: Record<string, unknown>;
  ipWhitelist: string[];
}

/** 편집 폼 상태 → PATCH 페이로드 (순수). secret·type 은 싣지 않는다.
 *  `unreadable` 이면 config 를 뺀다. 서버는 복호화하지 못한 설정의 config 를 병합하지 않고,
 *  폼이 채운 빈 username 은 병합 전 입력 검증에 걸려 이름 · IP 편집까지 400 으로 막는다. */
export function buildAuthConfigUpdatePayload(
  state: AuthConfigFormState,
  options: { unreadable?: boolean } = {},
): AuthConfigUpdatePayload {
  const ipWhitelist = parseIpWhitelist(state.ipWhitelistRaw);
  if (options.unreadable) return { name: state.name, ipWhitelist };
  return {
    name: state.name,
    config: buildTypeConfig(state, "edit"),
    ipWhitelist,
  };
}

/** 마스킹된 목록/상세 응답 → 편집 폼 초기 상태 (순수). 비밀값은 싣지 않는다. */
export function formStateFromAuthConfig(c: {
  name: string;
  type: AuthConfigType;
  config?: Record<string, unknown> | null;
  ipWhitelist?: string[] | null;
}): AuthConfigFormState {
  const cfg = c.config ?? {};
  const algorithm =
    cfg.algorithm === "sha512" ? "sha512" : AUTH_CONFIG_DEFAULTS.hmacAlgorithm;
  return {
    name: c.name,
    type: c.type,
    apiKeyHeader:
      typeof cfg.headerName === "string" && cfg.headerName
        ? cfg.headerName
        : AUTH_CONFIG_DEFAULTS.apiKeyHeader,
    hmacHeader:
      typeof cfg.header === "string" && cfg.header
        ? cfg.header
        : AUTH_CONFIG_DEFAULTS.hmacHeader,
    hmacAlgorithm: algorithm,
    username: typeof cfg.username === "string" ? cfg.username : "",
    password: "",
    ipWhitelistRaw: (c.ipWhitelist ?? []).join("\n"),
  };
}

export type AuthConfigFormError =
  | { key: "invalidHeaderName" }
  | { key: "usernameColon" }
  | { key: "invalidIpWhitelist"; invalid: string[] };

/**
 * 제출 전 검증 — 문제 없으면 null. 호출부가 key 로 i18n 토스트를 띄운다.
 * `unreadable` 이면 config 필드(헤더 이름)를 보지 않는다. {@link buildAuthConfigUpdatePayload} 가 config 를 싣지 않기 때문이다.
 */
export function validateAuthConfigForm(
  state: AuthConfigFormState,
  options: { unreadable?: boolean } = {},
): AuthConfigFormError | null {
  // REQ-AUTHCFG-035: RFC 7617 의 user-id 에는 쌍점을 쓸 수 없다. 서버도 400 으로 거부한다.
  // 읽지 못한 설정은 config 를 보내지 않으므로 보지 않는다.
  if (
    !options.unreadable &&
    state.type === "basic_auth" &&
    state.username.includes(":")
  ) {
    return { key: "usernameColon" };
  }
  // api_key 헤더명·hmac 서명 헤더명 모두 RFC 7230 token 검증(빈 값은 기본값 적용이라 통과).
  if (!options.unreadable) {
    const header =
      state.type === "api_key"
        ? state.apiKeyHeader.trim()
        : state.type === "hmac"
          ? state.hmacHeader.trim()
          : "";
    if (header && !isValidHeaderName(header)) {
      return { key: "invalidHeaderName" };
    }
  }
  const invalid = parseIpWhitelist(state.ipWhitelistRaw).filter(
    (entry) => !isValidIpOrCidr(entry),
  );
  if (invalid.length > 0) {
    return { key: "invalidIpWhitelist", invalid };
  }
  return null;
}
