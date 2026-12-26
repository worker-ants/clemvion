import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import pLimit, { LimitFunction } from 'p-limit';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  CallToolResultSchema,
  ListToolsResultSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { TimeoutError, withTimeout } from '../../common/utils/with-timeout';
import {
  createGuardedLookupDispatcher,
  createLazyGuardedDispatcher,
  findCause,
} from '../../common/utils/guarded-lookup-dispatcher';
import { isBlockedIpLiteral } from '../../common/utils/ssrf/ip-classifier';
import { stageInterrupt, untilAborted } from './mcp-interrupt';
import { MCP_READ_LIMIT_WARNING } from './mcp-limits';
import { limitReads, withReadLimit } from './mcp-read-limit';

/**
 * Identifier sent to MCP servers in `clientInfo`. The MCP spec is happy with
 * any non-empty string — servers may log it for debugging. Keep stable so
 * downstream operators can correlate logs across deploys; bump the version
 * when the wire-level behavior of this client changes.
 */
const MCP_CLIENT_NAME = 'clemvion-backend';
const MCP_CLIENT_VERSION = '1.0.0';

/**
 * Connection parameters for an MCP server. Resolved from a workspace
 * Integration ({@link Integration}) of `service_type='mcp'`. The shape
 * mirrors the credentials JSONB schema declared in
 * `spec/2-navigation/4-integration.md §5.6`.
 *
 * The required-field discriminated union here lets the type system catch
 * "auth credentials missing" at compile time. Tests that intentionally pass
 * incomplete credentials must do so via an explicit cast (`as never`).
 */
export type McpConnectParams =
  | {
      url: string;
      authType: 'bearer_token';
      token: string;
      defaultHeaders?: Record<string, string>;
    }
  | {
      url: string;
      authType: 'api_key';
      headerName: string;
      value: string;
      defaultHeaders?: Record<string, string>;
    }
  | {
      url: string;
      authType: 'none';
      defaultHeaders?: Record<string, string>;
    };

/**
 * Subset of the official `@modelcontextprotocol/sdk` `Client` surface that
 * AI Agent code paths consume. Re-exposed so callers do not need to depend on
 * the SDK type imports directly.
 */
export interface McpSession {
  readonly capabilities: ServerCapabilities;
  readonly serverInfo: ServerInfo;
  listTools(params?: ListParams): Promise<ListToolsResult>;
  callTool(params: CallToolParams): Promise<CallToolResult>;
  /** 도구 목록 한 쪽. 한도와 호출자 신호를 따른다. */
  listToolsPage(
    params: ListParams,
    options: McpRequestOptions,
  ): Promise<ListToolsResult>;
  /**
   * 도구를 한 번 부른다. 한도와 호출자 신호를 따르고, 끊으면 서버에 취소를 알린다. {@link callTool} 과 달리 결과를 서버의
   * `outputSchema` 로 검사하지 않는다.
   */
  invokeTool(
    params: CallToolParams,
    options: McpRequestOptions,
  ): Promise<CallToolResult>;
  listResources(params?: ListParams): Promise<ListResourcesResult>;
  readResource(params: { uri: string }): Promise<ReadResourceResult>;
  listPrompts(params?: ListParams): Promise<ListPromptsResult>;
  getPrompt(params: GetPromptParams): Promise<GetPromptResult>;
  close(): Promise<void>;
}

/**
 * 요청 하나의 한도와 호출자 신호. 한도가 지나면 `TimeoutError` 를, 호출자가 끊으면 신호의 이유를 그대로 던진다.
 */
export interface McpRequestOptions {
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface ServerCapabilities {
  tools?: Record<string, unknown>;
  resources?: Record<string, unknown>;
  prompts?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ServerInfo {
  name: string;
  version: string;
}

export type ListParams = { cursor?: string };

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ListToolsResult {
  tools: McpToolDef[];
  nextCursor?: string;
}

export interface CallToolParams {
  name: string;
  arguments?: Record<string, unknown>;
}

export interface CallToolResult {
  content: Array<Record<string, unknown>>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  [key: string]: unknown;
}

export interface McpResourceDef {
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
}

export interface ListResourcesResult {
  resources: McpResourceDef[];
  nextCursor?: string;
}

export interface ReadResourceResult {
  contents: Array<Record<string, unknown>>;
}

export interface McpPromptDef {
  name: string;
  description?: string;
  arguments?: Array<{
    name: string;
    description?: string;
    required?: boolean;
  }>;
}

export interface ListPromptsResult {
  prompts: McpPromptDef[];
  nextCursor?: string;
}

export interface GetPromptParams {
  name: string;
  /**
   * MCP prompt arguments are string-valued by spec — the LLM caller is
   * expected to coerce non-string values to text before invoking the prompt.
   */
  arguments?: Record<string, string>;
}

export interface GetPromptResult {
  description?: string;
  messages: Array<Record<string, unknown>>;
}

/**
 * MCP 서버 URL 이 `https://` 가 아니거나(`MCP_ALLOW_INSECURE_URL` 이 켜져 있으면 http(s) 가 아닌 스킴) 파싱할 수 없다.
 * 주소 차단은 {@link McpHostBlockedError} 가 따로 맡는다. 근거는 [MCP 연결](CLE-INT-MCP-CONN) 「자격 증명과 URL 검증」.
 */
export class McpHttpsRequiredError extends Error {
  readonly code = 'MCP_HTTPS_REQUIRED';
  constructor(reason: string) {
    super(reason);
    this.name = 'McpHttpsRequiredError';
  }
}

/**
 * MCP 서버 호스트가 SSRF 정책으로 막혔다. 리터럴 판정 · DNS 해석 주소 판정 · 연결 시점 판정 세 곳이 이 오류를 낸다
 * (NERV Task `CLE-T-DDN3MS`). message 에는 사용자가 적은 호스트 이름만 싣는다. 해석된 주소는 서버 로그에만 남긴다.
 * 연결 테스트는 `MCP_HOST_BLOCKED` 로 돌려주고, 노드 실행의 도구 목록 구성은 다른 connect 실패처럼 `MCP_CONNECT_FAILED` 로 모은다.
 */
export class McpHostBlockedError extends Error {
  readonly code = 'MCP_HOST_BLOCKED';
  constructor(reason: string) {
    super(reason);
    this.name = 'McpHostBlockedError';
  }
}

/**
 * Auth credentials are missing or malformed. Maps to the user-facing
 * `MCP_AUTH_FAILED` vocabulary downstream.
 */
export class McpAuthError extends Error {
  readonly code = 'MCP_AUTH_FAILED';
  constructor(message: string) {
    super(message);
    this.name = 'McpAuthError';
  }
}

/**
 * `default_headers` contains a forbidden value — CRLF in name/value or an
 * attempt to override a hop-by-hop / framing-relevant header. Mapped upstream
 * to the same `MCP_AUTH_FAILED` vocabulary for user simplicity (the failure
 * is structural rather than transport-level so emitting `MCP_HEADER_*`
 * separately would force a UI distinction with no practical value).
 */
export class McpInvalidHeaderError extends Error {
  readonly code = 'MCP_AUTH_FAILED';
  constructor(message: string) {
    super(message);
    this.name = 'McpInvalidHeaderError';
  }
}

/** Default — environment override via `MCP_MAX_CONCURRENT_CONNECTIONS`. */
const DEFAULT_MAX_CONCURRENT_CONNECTIONS = 20;
/** Default connect+initialize timeout in ms (spec §4.4). */
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
/** SDK 자체 한도(기본 60초)에 더하는 여유. 우리 한도가 늘 먼저 걸린다. */
const SDK_TIMEOUT_MARGIN_MS = 1_000;
/** 취소 통지를 보내는 중에 닫으면 이만큼까지 기다린다. */
const CANCEL_NOTICE_GRACE_MS = 1_000;

/**
 * Headers the user is NOT allowed to override via `default_headers`. These
 * either control framing (Content-Length, Transfer-Encoding) or are computed
 * by the transport itself (Host, Connection). Allowing them through would
 * either break the request or let an attacker smuggle traffic.
 */
const FORBIDDEN_HEADER_NAMES = new Set(
  [
    'host',
    'connection',
    'content-length',
    'transfer-encoding',
    'upgrade',
    'te',
    'expect',
    'trailer',
    'proxy-authenticate',
    'proxy-authorization',
    'mcp-session-id',
  ].map((s) => s.toLowerCase()),
);

/**
 * Wraps the `@modelcontextprotocol/sdk` Streamable HTTP client into a
 * Nest-friendly service. Each {@link connect} call yields a fresh
 * {@link McpSession} — the service itself holds no per-request state, which
 * keeps the lifecycle decision (per node execution, per request, etc.) in
 * the hands of the caller. AI Agent uses one session per node execution
 * (see `spec/5-system/11-mcp-client.md §4`).
 *
 * A process-wide semaphore (`MCP_MAX_CONCURRENT_CONNECTIONS`, default 20)
 * caps the number of simultaneous outbound MCP connections so a single
 * workspace cannot exhaust the Node event loop's connection capacity.
 *
 * 서버의 응답은 읽기 한도(`MCP_MAX_READ_BYTES`)까지만 읽는다. 세션의 어느 요청이든 응답이 한도를 넘으면 그 요청만
 * `McpReadLimitExceededError` 로 실패하고 세션은 남는다.
 *
 * Connection failures surface as the SDK's native errors verbatim — callers
 * are expected to translate them into the `MCP_*` vocabulary at the boundary
 * where they enter user-visible state (`mcpDiagnostics`, `IntegrationUsageLog`).
 */
@Injectable()
export class McpClientService {
  private readonly logger = new Logger(McpClientService.name);
  private readonly limit: LimitFunction;
  private readonly connectTimeoutMs: number;
  /** {@link transportFetch} 가 나눠 쓰는 연결 시점 판정 dispatcher. 처음 쓸 때 만든다. */
  private readonly connectGuardDispatcher = createLazyGuardedDispatcher(() =>
    createGuardedLookupDispatcher(({ address }, hostname) => {
      if (!this.isBlockedHost(address.toLowerCase())) return null;
      this.logger.warn(
        `[mcp] SSRF block at connect: host ${hostname} resolved to ${address}`,
      );
      return new McpHostBlockedError(
        `MCP server host is blocked by SSRF policy (host=${hostname})`,
      );
    }),
  );

  // refactor M-6: MCP_MAX_CONCURRENT_CONNECTIONS / MCP_CONNECT_TIMEOUT_MS 직접 접근을
  // ConfigService(`mcp.*`, number|undefined 로 파싱됨)로 이전. `@Optional()` — 수동 생성
  // 테스트(`new McpClientService()`)는 configService 미주입 → `undefined || DEFAULT_*` 로
  // 기존 폴백 동작을 보존한다(`'0'`→DEFAULT 등 `||` 의미 동일).
  constructor(@Optional() private readonly configService?: ConfigService) {
    const max =
      this.configService?.get<number>('mcp.maxConcurrentConnections') ||
      DEFAULT_MAX_CONCURRENT_CONNECTIONS;
    this.limit = pLimit(max);
    this.connectTimeoutMs =
      this.configService?.get<number>('mcp.connectTimeoutMs') ||
      DEFAULT_CONNECT_TIMEOUT_MS;
    if (MCP_READ_LIMIT_WARNING) this.logger.warn(MCP_READ_LIMIT_WARNING);
  }

  /**
   * refactor M-6: MCP_ALLOW_INSECURE_URL escape hatch 의 단일 source. ConfigService
   * (`mcp.allowInsecureUrl`, boolean — `'true'`/`'1'` 만 ON 으로 config 레이어가 파싱)를 읽는다.
   * configService 미주입(수동 테스트) 시 false(strict). `McpToolProvider` 가 주입된 본 인스턴스
   * 경유로 동일 source 를 공유한다.
   */
  get allowInsecureUrl(): boolean {
    return this.configService?.get<boolean>('mcp.allowInsecureUrl') ?? false;
  }

  /**
   * 연결하고 `initialize` 까지 마친 세션을 돌려준다. `signal` 이 끊기면 DNS 해석 · 동시 연결 대기 · 연결 어디에 있든 바로
   * 신호의 이유로 끝낸다.
   */
  async connect(
    params: McpConnectParams,
    { signal }: { signal?: AbortSignal } = {},
  ): Promise<McpSession> {
    const url = this.requireSafeHttpsUrl(params.url);
    const headers = this.buildHeaders(params);
    await untilAborted(() => this.requireSafeResolvedHost(url), signal);

    return untilAborted(
      () =>
        this.limit(() => {
          // 자리를 기다리는 동안 끊긴 호출은 연결하지 않는다.
          signal?.throwIfAborted();
          return this.connectInner(url, headers, signal);
        }),
      signal,
      (session) => void session.close(),
    );
  }

  private async connectInner(
    url: URL,
    headers: Record<string, string>,
    signal: AbortSignal | undefined,
  ): Promise<McpSession> {
    // `requestInit.signal` 은 넘기지 않는다. SDK 가 요청마다 자기 신호로 덮어써서 걸리지 않는다. 한도와 호출자 신호는
    // 세션을 닫아서 건다. MCP 규격은 `initialize` 의 취소 통지를 금지하므로 SDK 의 `signal` 옵션도 쓰지 않는다.
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers },
      fetch: this.transportFetch(),
    });
    const cancelNoticeSent = trackCancelNotice(transport);

    const client = new Client({
      name: MCP_CLIENT_NAME,
      version: MCP_CLIENT_VERSION,
    });

    const stage = stageInterrupt(
      `connect ${url.host}`,
      this.connectTimeoutMs,
      signal,
    );
    try {
      // 서버가 보내는 알림의 스트림도 이 문맥에서 열린다. 연결이 끝난 뒤 그 스트림이 읽기 한도를 넘으면 스트림만 끊긴다.
      await withReadLimit(stage.signal, async (interrupted) => {
        try {
          await untilAborted(() => client.connect(transport), interrupted);
        } catch (err) {
          if (interrupted.aborted) {
            client
              .close()
              .catch((closeErr: unknown) => this.warnClose(closeErr));
          }
          throw err;
        }
      });
    } catch (err) {
      // 연결 시점 판정이 막으면 fetch 오류의 `cause` 에 판정 오류가 있다. 사전 검사 차단과 같은 오류로 올린다.
      throw findCause(err, McpHostBlockedError) ?? err;
    } finally {
      stage.dispose();
    }

    const capabilities: ServerCapabilities =
      client.getServerCapabilities() ?? {};
    const serverInfo: ServerInfo = client.getServerVersion() ?? {
      name: 'unknown',
      version: '0.0.0',
    };

    return new SessionImpl(
      client,
      capabilities,
      serverInfo,
      cancelNoticeSent,
      (err) => this.warnClose(err),
    );
  }

  /** 닫기 실패는 경고 로그에만 남긴다. 던지면 닫게 된 원래 실패를 가린다. */
  private warnClose(err: unknown): void {
    this.logger.warn(
      `Failed to close MCP client: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  /**
   * Validate URL is well-formed, https-only, and the host is not a known
   * SSRF-sensitive endpoint. Returns the parsed URL for downstream use.
   *
   * This is the literal check. A hostname that resolves to a private address
   * is caught right after by {@link requireSafeResolvedHost}.
   */
  private requireSafeHttpsUrl(raw: string): URL {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new McpHttpsRequiredError(
        `MCP server URL must be a well-formed URL`,
      );
    }

    // Local-development escape hatch. When set, the operator has explicitly
    // accepted that http:// + private-network / loopback hosts may be used
    // (e.g. running a sample MCP server on http://localhost:3001). The flag
    // is resolved via ConfigService (`mcp.allowInsecureUrl`, refactor M-6).
    if (this.allowInsecureUrl) {
      // Still require http/https — file://, ftp://, ws:// etc. are never OK.
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new McpHttpsRequiredError(
          `MCP server URL must use http(s):// (got ${parsed.protocol})`,
        );
      }
      return parsed;
    }

    if (parsed.protocol !== 'https:') {
      throw new McpHttpsRequiredError(
        `MCP server URL must use https:// (got ${parsed.protocol})`,
      );
    }
    // Node URL.hostname returns IPv6 literals with surrounding brackets —
    // strip them before pattern matching.
    const rawHost = parsed.hostname.toLowerCase();
    const host =
      rawHost.startsWith('[') && rawHost.endsWith(']')
        ? rawHost.slice(1, -1)
        : rawHost;
    if (this.isBlockedHost(host)) {
      throw new McpHostBlockedError(
        `MCP server host is blocked by SSRF policy (host=${host})`,
      );
    }
    return parsed;
  }

  /**
   * 호스트 이름(IP literal 이 아닌 것)을 연결 직전에 DNS 로 해석해, 나온 주소 가운데 하나라도
   * {@link isBlockedHost} 에 걸리면 literal 차단과 같은 {@link McpHostBlockedError} 를 던진다
   * (CLE-INT-MCP 「자격 증명과 URL 검증」 3항, NERV Task `CLE-T-RAPNHB`).
   *
   * - 오류 메시지에는 사용자가 적은 호스트 이름만 싣는다. 해석된 주소는 내부망 정찰에 쓰일 수 있어 서버 로그에만 남긴다.
   * - `MCP_ALLOW_INSECURE_URL`(`allowInsecureUrl`)이 켜져 있으면 literal 검사처럼 건너뛴다. 통합 노드의
   *   `ALLOW_PRIVATE_HOST_TARGETS` 는 보지 않는다.
   * - 해석에는 connect 타임아웃(`mcp.connectTimeoutMs`)과 같은 상한을 둔다. 시간 초과는 `TimeoutError` 로 던져
   *   `MCP_TIMEOUT` 으로 분류된다(검사를 건너뛰지 않는다).
   * - 시간 초과가 아닌 DNS 해석 실패는 막지 않는다(fail-open). 같은 이름은 SDK 의 fetch 에서도 풀리지 않아 연결 실패로 드러난다.
   * - 검사와 SDK 의 실제 연결은 각자 해석한다. 그 사이 DNS 응답이 바뀌는 경우는 {@link transportFetch} 가 연결할 때 다시
   *   판정해서 막는다(NERV Task `CLE-T-BS1WD1`). 이 검사는 차단을 연결 전에 같은 오류로 알리려고 남긴다.
   */
  private async requireSafeResolvedHost(url: URL): Promise<void> {
    if (this.allowInsecureUrl) return;
    const host = url.hostname.toLowerCase();
    // IPv6 literal 은 `[...]` 로 오고 IPv4 literal 은 그대로 온다. 둘 다 literal 검사가 이미 봤다.
    if (host.startsWith('[') || isIP(host) !== 0) return;

    let addresses: LookupAddress[];
    try {
      addresses = await withTimeout(
        lookup(host, { all: true, verbatim: true }),
        this.connectTimeoutMs,
        `resolve ${host}`,
      );
    } catch (err) {
      // 시간 초과는 넘기지 않는다. 느린 응답으로 검사를 건너뛰게 할 수 없고, connect 타임아웃과 같은 MCP_TIMEOUT 으로 분류된다.
      if (err instanceof TimeoutError) throw err;
      return;
    }
    const blocked = addresses.find((entry) =>
      this.isBlockedHost(entry.address.toLowerCase()),
    );
    if (blocked) {
      this.logger.warn(
        `[mcp] SSRF block: host ${host} resolved to ${blocked.address}`,
      );
      throw new McpHostBlockedError(
        `MCP server host is blocked by SSRF policy (host=${host})`,
      );
    }
  }

  /**
   * SDK transport 에 넘기는 fetch. 응답을 읽기 한도까지만 읽고, 실제 연결이 쓰는 주소 조회에 {@link isBlockedHost} 판정을
   * 넣은 dispatcher 를 붙인다. 연결할 때 푼 주소가 막힌 대역이면 연결하지 않고, `fetch` 오류의 `cause` 에
   * {@link McpHostBlockedError} 를 싣는다.
   *
   * - 메시지는 사전 검사와 같이 사용자가 적은 호스트 이름만 싣는다. 해석된 주소는 서버 로그에만 남긴다.
   * - `MCP_ALLOW_INSECURE_URL` 이 켜져 있으면 주소 판정만 빠진다. 읽기 한도는 그대로 건다.
   * - SDK 의 요청(초기화 · 알림 스트림 · 인증 탐색)이 모두 이 fetch 를 쓰므로 같은 판정과 한도를 받는다.
   * - IP 리터럴 호스트는 연결 때 조회하지 않으므로 {@link requireSafeHttpsUrl} 이 맡는다.
   */
  private transportFetch(): FetchLike {
    if (this.allowInsecureUrl) {
      return limitReads((input, init) => fetch(input, init));
    }
    const dispatcher = this.connectGuardDispatcher.get();
    // `dispatcher` 는 Node fetch(undici) 확장이라 DOM 의 `RequestInit` 타입에 없다.
    return limitReads((input, init) =>
      fetch(input, { ...init, dispatcher } as RequestInit),
    );
  }

  /**
   * SSRF host blocklist. host 이름(literal)과 DNS 로 해석된 주소({@link requireSafeResolvedHost}) 모두에 쓴다.
   * Returns true if the host is a private/loopback/metadata endpoint that must not be reachable from a
   * workspace-controlled URL. See spec §3.2.
   */
  private isBlockedHost(host: string): boolean {
    if (!host) return true;
    if (host === 'localhost' || host === 'localhost.') return true;
    // Cloud metadata endpoints
    if (host === 'metadata.google.internal') return true;
    if (host === 'metadata.azure.com') return true;
    if (host === 'metadata.amazonaws.com') return true;
    // IP 리터럴은 SSRF 가드 네 벌이 함께 쓰는 판정(`common/utils/ssrf/ip-classifier.ts`)으로 본다. 정규화하지 못한 IPv6
    // 모양 문자열과 255 를 넘는 octet 은 막는다(fail-closed).
    return isBlockedIpLiteral(host);
  }

  /**
   * Build the outbound HTTP header map. Precedence (lowest → highest):
   *   default_headers → auth header
   *
   * default_headers is sanitized: CRLF in name or value triggers
   * {@link McpInvalidHeaderError}, and a small set of framing-relevant
   * headers are forbidden outright (Host, Content-Length, etc).
   */
  private buildHeaders(params: McpConnectParams): Record<string, string> {
    const headers: Record<string, string> = {};
    if (params.defaultHeaders) {
      for (const [name, value] of Object.entries(params.defaultHeaders)) {
        const sanitizedName = this.sanitizeHeaderName(name);
        headers[sanitizedName] = this.sanitizeHeaderValue(value);
      }
    }

    if (params.authType === 'bearer_token') {
      // Defense in depth — types enforce `token: string`, but a caller using
      // `as never` could still slip an empty string or undefined through.
      if (!params.token) {
        throw new McpAuthError(
          'bearer_token credential requires a non-empty token',
        );
      }
      this.deleteHeaderCaseInsensitive(headers, 'authorization');
      // 붙여 넣은 토큰의 끝에 남은 줄바꿈과 공백은 fetch 도 잘라 내고 보낸다.
      headers.Authorization = this.sanitizeHeaderValue(
        `Bearer ${params.token.replace(/(?<![\t\n\r ])[\t\n\r ]+$/, '')}`,
      );
      return headers;
    }

    if (params.authType === 'api_key') {
      if (!params.headerName || !params.value) {
        throw new McpAuthError(
          'api_key credential requires both header_name and value',
        );
      }
      const headerName = this.sanitizeHeaderName(params.headerName);
      this.deleteHeaderCaseInsensitive(headers, headerName);
      headers[headerName] = this.sanitizeHeaderValue(params.value);
      return headers;
    }

    return headers;
  }

  private sanitizeHeaderName(name: string): string {
    if (typeof name !== 'string' || name.length === 0) {
      throw new McpInvalidHeaderError('Header name must be a non-empty string');
    }
    if (/[\r\n\0]/.test(name)) {
      throw new McpInvalidHeaderError(
        `Header name contains forbidden control characters`,
      );
    }
    // RFC 7230 token = ALPHA / DIGIT / "!#$%&'*+-.^_`|~"
    if (!/^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/.test(name)) {
      throw new McpInvalidHeaderError(`Header name must be an RFC 7230 token`);
    }
    if (FORBIDDEN_HEADER_NAMES.has(name.toLowerCase())) {
      throw new McpInvalidHeaderError(
        `Header "${name}" cannot be set via default_headers (reserved)`,
      );
    }
    return name;
  }

  private sanitizeHeaderValue(value: unknown): string {
    if (typeof value !== 'string') {
      throw new McpInvalidHeaderError('Header value must be a string');
    }
    // HTTP 요청에 실을 수 있는 글자는 탭, ASCII 인쇄 문자, `0x80`-`0xFF` 뿐이다. 그 밖의 글자는 보낼 때 fetch 가 값을 담은
    // 문구로 거절한다.
    if (/[^\t\x20-\x7e\x80-\xff]/.test(value)) {
      throw new McpInvalidHeaderError(
        'Header value contains characters that cannot be sent',
      );
    }
    return value;
  }

  private deleteHeaderCaseInsensitive(
    headers: Record<string, string>,
    key: string,
  ): void {
    const lower = key.toLowerCase();
    for (const existing of Object.keys(headers)) {
      if (existing.toLowerCase() === lower) {
        delete headers[existing];
      }
    }
  }
}

/**
 * SDK 가 보내는 취소 통지(`notifications/cancelled`)를 다 보냈는지 지켜본다. 요청을 끊자마자 세션을 닫으면 아직 나가지 않은
 * 통지까지 끊긴다.
 */
function trackCancelNotice(
  transport: StreamableHTTPClientTransport,
): () => Promise<void> {
  const send = transport.send;
  let sending: Promise<void> = Promise.resolve();
  transport.send = (message, options) => {
    const sent = send.call(transport, message, options) as Promise<void>;
    if ('method' in message && message.method === 'notifications/cancelled') {
      sending = sent.catch(() => undefined);
    }
    return sent;
  };
  return () => sending;
}

class SessionImpl implements McpSession {
  constructor(
    private readonly client: Client,
    readonly capabilities: ServerCapabilities,
    readonly serverInfo: ServerInfo,
    private readonly cancelNoticeSent: () => Promise<void>,
    private readonly warnClose: (err: unknown) => void,
  ) {}

  listTools(params?: ListParams): Promise<ListToolsResult> {
    return this.limited((options) => this.client.listTools(params, options));
  }

  callTool(params: CallToolParams): Promise<CallToolResult> {
    return this.limited(
      (options) =>
        this.client.callTool(
          params,
          undefined,
          options,
        ) as Promise<CallToolResult>,
    );
  }

  listToolsPage(
    params: ListParams,
    options: McpRequestOptions,
  ): Promise<ListToolsResult> {
    // SDK 의 `listTools` 는 도구마다 `outputSchema` 를 컴파일해 두고 `callTool` 결과를 그것으로 검사한다. 여기서는 쓰지 않는다.
    return this.request('tools/list', options, (requestOptions) =>
      this.client.request(
        { method: 'tools/list', params },
        ListToolsResultSchema,
        requestOptions,
      ),
    );
  }

  invokeTool(
    params: CallToolParams,
    options: McpRequestOptions,
  ): Promise<CallToolResult> {
    return this.request('tools/call', options, (requestOptions) =>
      this.client.request(
        { method: 'tools/call', params: { ...params } },
        CallToolResultSchema,
        requestOptions,
      ),
    );
  }

  /** 시한과 취소를 호출자가 맡는 요청. 읽기 한도만 건다. */
  private limited<T>(
    run: (options: { signal: AbortSignal }) => Promise<T>,
  ): Promise<T> {
    return withReadLimit(undefined, (signal) => run({ signal }));
  }

  private async request<T>(
    label: string,
    { timeoutMs, signal }: McpRequestOptions,
    run: (options: { signal: AbortSignal; timeout: number }) => Promise<T>,
  ): Promise<T> {
    const stage = stageInterrupt(label, timeoutMs, signal);
    try {
      return await withReadLimit(stage.signal, (interrupted) =>
        run({
          signal: interrupted,
          timeout: timeoutMs + SDK_TIMEOUT_MARGIN_MS,
        }),
      );
    } catch (err) {
      throw findCause(err, McpHostBlockedError) ?? err;
    } finally {
      stage.dispose();
    }
  }

  listResources(params?: ListParams): Promise<ListResourcesResult> {
    return this.limited((options) =>
      this.client.listResources(params, options),
    );
  }

  readResource(params: { uri: string }): Promise<ReadResourceResult> {
    return this.limited((options) => this.client.readResource(params, options));
  }

  listPrompts(params?: ListParams): Promise<ListPromptsResult> {
    return this.limited((options) => this.client.listPrompts(params, options));
  }

  getPrompt(params: GetPromptParams): Promise<GetPromptResult> {
    return this.limited((options) => this.client.getPrompt(params, options));
  }

  async close(): Promise<void> {
    try {
      await withTimeout(
        this.cancelNoticeSent(),
        CANCEL_NOTICE_GRACE_MS,
        'cancel notice',
      ).catch(() => undefined);
      await this.client.close();
    } catch (err) {
      // Closing is best-effort. Surfacing a partial-close error to the caller
      // would mask the real upstream failure that triggered the close.
      this.warnClose(err);
    }
  }
}
