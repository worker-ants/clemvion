import type Mail from 'nodemailer/lib/mailer';
import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';

/**
 * 통합 operation 실행 층의 인터페이스([CLE-NODE-INT-COMMON-OPS] 「인터페이스」).
 *
 * Cafe24 · MakeShop operation, HTTP 전송 경로(`service: 'http'`), 이메일(`email`), 웹훅(`webhook`), MCP 서버의
 * 도구(`mcp`)를 받는다. 노드 핸들러는 웹훅 · MCP 를 뺀 넷을, AI 에이전트 브리지는 operation 만 쓴다. SOP 도구 실행기는 모두
 * 쓰고 Cafe24 쓰기 호출에 429 재전송 끄기(`rateLimitRetry`)를 넘긴다.
 */

/** 메타데이터에서 operation 을 찾는 서비스. */
export type OperationService = 'cafe24' | 'makeshop';
export type OpService = OperationService | 'http' | 'email' | 'webhook' | 'mcp';
export type OpEffect = 'read' | 'write';

/**
 * dry-run 에서 무엇을 모의로 대신할지. `off` 는 dry-run 이 아닌 실행, `writes` 는 `effect` 가 쓰기인 호출,
 * `all` 은 모든 호출이다([CLE-NODE-INT-COMMON-OPS] 「dry-run 판정」).
 */
export type OpDryRunMode = 'off' | 'writes' | 'all';

/**
 * 어느 코드 규칙으로 결과를 낼지. `node` 는 노드 출력 규칙이고 `tool` 은 AI 에이전트 브리지의 도구 경로 규칙이다
 * ([CLE-NODE-INT-COMMON-OPS-RESULT] 「도구 경로 규칙」).
 */
export type OpRules = 'node' | 'tool';

export interface OperationOpTarget {
  service: OperationService;
  operationId: string;
  /** 주면 그 resource 안에서만 찾는다. 없으면 서비스 전체에서 ID 로 찾는다(ID 는 서비스 안에서 하나뿐이다). */
  resource?: string;
  /** 평가가 끝난 인자. 메타데이터에 없는 키와 `null` · `undefined` 값은 버린다. */
  params: Record<string, unknown>;
  pagination?: unknown;
  /** 호출자가 선언한 부수효과. `'write'` 면 메타데이터가 읽기여도 쓰기로 본다. */
  declaredEffect?: OpEffect;
}

/** HTTP 전송 경로가 보낼 요청. 값은 평가가 끝난 것이다. */
export interface HttpOpRequest {
  /** 대문자 메서드. */
  method: string;
  /** 절대 URL, 또는 붙인 통합의 `base_url` 에 이을 상대 경로. */
  url: string;
  /** URL 뒤에 붙일 query. 통합의 자격 증명 query 는 이 뒤에 붙는다. */
  query?: Record<string, string>;
  /** 통합의 `default_headers` 위, 자격 증명 헤더 아래에 놓인다. 같은 이름(대소문자 무시)이면 자격 증명 헤더가 이긴다. */
  headers?: Record<string, string>;
  /** 본문. `GET` · `HEAD` 에는 싣지 않는다. */
  body?: unknown;
  /** 본문을 보내는 형식. `json`(기본) · `form` · `x-www-form-urlencoded` · `form-data` · 그 밖은 문자열 그대로다. */
  bodyType?: string;
  /** 응답 본문을 읽는 형식. `json`(기본)이면 파싱하지 못한 본문은 `null` 이고 그 밖이면 문자열이다. */
  responseType?: string;
  /**
   * 3xx 를 직접 따라갈지. 따라가면 홉마다 사설망 차단을 다시 검사하고 최대 `MAX_REDIRECT_HOPS` 홉까지 간다.
   * 따라가지 않으면 3xx 를 그대로 돌려준다. 없으면 통합을 붙였을 때(`attach` 성공)만 따라간다.
   */
  followRedirects?: boolean;
}

export interface HttpOpTarget {
  service: 'http';
  request: HttpOpRequest;
  /** 켜면 이은 URL 의 origin 이 붙인 통합의 `base_url` origin 과 같을 때만 보낸다. */
  baseUrlOnly?: boolean;
  /** 호출자가 선언한 부수효과. `'write'` 면 `GET` · `HEAD` 도 쓰기로 본다. */
  declaredEffect?: OpEffect;
}

/** 보낼 메일. 보내는 주소는 붙인 통합의 `default_from` 이라 여기 없다. */
export interface EmailOpMessage {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text?: string;
  /** 있으면 `text` 대신 보낸다. */
  html?: string;
  /** 파일 경로 · URL 은 읽지 않는다. 내용(`content`)만 싣는다. */
  attachments?: Mail.Attachment[];
  /** `Message-ID` 헤더 값. 없으면 전송 라이브러리가 만든다. */
  messageId?: string;
}

/** 이메일 대상([CLE-NODE-INT-COMMON-OPS-MSG] 「이메일」). `effect` 는 늘 쓰기다. */
export interface EmailOpTarget {
  service: 'email';
  message: EmailOpMessage;
}

/** 웹훅 대상(같은 문서 「웹훅」). `effect` 는 늘 쓰기다. URL · 메서드 · 헤더 · 서명 키는 붙인 통합에서만 읽는다. */
export interface WebhookOpTarget {
  service: 'webhook';
  body: Record<string, unknown>;
  idempotencyKey?: string;
  /** 2xx 응답 본문을 글자로 돌려줄지. 아니면 읽지 않고 버리고 `body` 는 빈 객체다. */
  readResponseBody: boolean;
}

/**
 * MCP 서버의 도구 하나([CLE-NODE-INT-COMMON-OPS-MCP]). 서버가 읽기라고 알려도 `effect` 는 늘 쓰기다. 서버 주소와 자격
 * 증명은 붙인 통합에서만 읽는다.
 */
export interface McpOpTarget {
  service: 'mcp';
  /** 서버가 알린 도구 이름. */
  tool: string;
  args: Record<string, unknown>;
  /** 호출자가 저장해 둔 도구 입력 규격의 사본. */
  inputSchema: Record<string, unknown>;
}

export type OpTarget =
  | OperationOpTarget
  | HttpOpTarget
  | EmailOpTarget
  | WebhookOpTarget
  | McpOpTarget;

export interface OpContext {
  /** 활동 로그 행을 묶을 노드 실행. 없으면 행을 남기지 않는다. */
  nodeExecutionId?: string;
  workflowId?: string;
  /** 서버 경고 로그에만 싣는다. */
  nodeId?: string | null;
  dryRun: OpDryRunMode;
  /**
   * 호출을 끊는 신호. 이유의 이름이 `TimeoutError` 면 호출자가 건 시한이라 결과(`timedOut`)로 돌려주고,
   * 그 밖이면 취소라 예외를 다시 던진다.
   */
  signal?: AbortSignal;
  /** 요청 한 번의 시간 한도. 없으면 API 클라이언트 기본값(30초)이다. 넘기면 전송 실패로 센다. */
  timeoutMs?: number;
  /**
   * 코드 규칙. 기본값은 `node` 다. `tool` 이면 쇼핑몰 식별자 형식을 보지 않고, 2xx 밖의 응답과 클라이언트 예외의
   * 코드를 도구 경로 규칙으로 낸다. 메시지 · `status` · `response` · `details` 와 다른 단계의 실패는 같다.
   * HTTP 전송 경로(`service: 'http'`)는 이 값을 보지 않는다.
   */
  rules?: OpRules;
  /**
   * 429 를 받았을 때 API 클라이언트가 기다렸다가 다시 보낼지. 기본값은 `'on'` 이다. `'off'` 면 Cafe24 클라이언트가
   * 첫 429 를 `CAFE24_RATE_LIMITED`(`status: 429`) 실패로 돌려주고 `Retry-After` 를 `retryAfterMs` 에 싣는다.
   * MakeShop 클라이언트와 HTTP 전송 경로는 이 값을 보지 않는다([CLE-NODE-INT-COMMON-OPS-RESULT] 「다시 보내기」).
   */
  rateLimitRetry?: OpRateLimitRetry;
}

/** 429 재전송 여부. `CLE-NODE-INT-COMMON-OPS` 「인터페이스」의 `rateLimitRetry`. */
export type OpRateLimitRetry = 'on' | 'off';

/**
 * 활동 로그의 `api`. operation 은 `label` 이 `<service>.<resource>.<operation>`, `path` 가 메타데이터 템플릿
 * 그대로다. HTTP 는 `label` 이 없고 `path` 가 query 를 뺀 `host+path` 다. 이메일은 `path` 가 SMTP host, 웹훅은 host 이고
 * 쓸 수 있는 통합을 붙이기 전에는 `null` 이다. MCP 는 `label` 이 도구 이름이고 `method` · `path` 가 `null` 이다.
 */
export interface ApiIdentity {
  label?: string;
  method: string | null;
  path: string | null;
}

/** 응답 헤더의 호출 한도 값(Cafe24 `callUsage` 등). 없으면 빈 객체다. */
export type OpMeta = Record<string, number | string>;

export interface OpResponse {
  kind: 'response';
  /** 상대 서버가 답한 HTTP 상태. 이메일과 MCP 에는 없다. SMTP 응답 코드와 JSON-RPC 결과는 HTTP 상태가 아니다. */
  status?: number;
  body: unknown;
  meta: OpMeta;
  /** `begin` 부터 잰 시간. */
  durationMs: number;
}

export interface OpMocked {
  kind: 'mocked';
  wouldHaveCalled: Record<string, unknown>;
}

/**
 * 상대 서버가 처리하지 않겠다고 답한 까닭. `auth` 는 로그인 거절, `temporary` 는 다시 하면 될 수 있는 거절, `permanent` 는
 * 다시 해도 안 되는 거절이다.
 */
export type OpRefusal = 'auth' | 'temporary' | 'permanent';

export interface OpFailure {
  kind: 'failed';
  /** `IntegrationError` 코드. 노드 코드 집합으로 낸다. */
  code: string;
  message: string;
  /** 요청이 나갔을 수 있는지. API 클라이언트에 넘긴 뒤면 `true` 다. */
  requestSent: boolean;
  /** 호출자 `signal` 의 `TimeoutError` 로 끊겼다. 연속 전송 실패로 세지 않는다. */
  timedOut?: true;
  /** 상대 서버가 답한 HTTP 상태. 응답 없이 끝난 실패와 이메일에는 없다. MCP 는 도구를 부른 요청의 상태만 싣는다. */
  status?: number;
  /** 이메일과 MCP 만 싣는다. 이 값이 있으면 `requestSent` 가 `true` 여도 상대가 요청을 처리하지 않았다. */
  refused?: OpRefusal;
  /**
   * 다시 보내기 전에 기다릴 시간(밀리초). `rateLimitRetry: 'off'` 로 받은 Cafe24 429 와 웹훅 429 의 `Retry-After` 를
   * 바꾼 값이다.
   * 헤더가 없거나 읽지 못하거나 음수 · 지난 날짜면 싣지 않는다.
   */
  retryAfterMs?: number;
  /** 외부 API 가 돌려준 에러 본문. */
  response?: unknown;
  /** API 클라이언트가 분류하지 못한 예외다. 실행 층은 이 예외를 서버 경고 로그에 남긴다. */
  unclassified?: true;
  /** 클라이언트가 예외 없이 2xx 밖의 응답을 돌려준 실패다. 이때 `response` 는 응답 본문이다. */
  fromResponse?: true;
  /** `validate` 가 필수 필드 · 조건부 제약 · 도구 규격에서 거절한 입력. 페이지 입력 거절에는 싣지 않는다. */
  invalidInput?: OpInvalidInput;
  /** 노드 출력 `error.details` 에 더할 서비스 사실(상태 코드, 재시도 횟수, 상대 에러 코드). */
  details?: Record<string, unknown>;
  /** 실패 응답 헤더의 호출 한도 값. */
  meta?: OpMeta;
}

/** 빠진 필수 필드 목록이나 어긴 제약 문장. 문장에 입력값은 싣지 않는다. */
export type OpInvalidInput = { missing: string[] } | { violation: string };

export type OpResult = OpResponse | OpMocked | OpFailure;

/** 통합 자격 증명이 operation 의 권한 범위를 받았는지. 목록이 없으면 `unknown` 이다. */
export type OpScopeStatus = 'granted' | 'missing' | 'unknown';

/**
 * HTTP 전송 경로의 2xx 응답. `meta` 는 빈 객체다. `durationMs` 는 응답 헤더를 받은 때까지다.
 */
export interface HttpOpResponse extends OpResponse {
  status: number;
  /** 가린 응답 헤더(`sanitizeResponseHeaders`). */
  headers: Record<string, string>;
}

/**
 * HTTP 전송 경로의 실패. 2xx 가 아닌 응답(따라가지 않은 3xx 포함)도 실패이고 `status` · `response` · `headers` 를
 * 싣는다. `details` 는 늘 `url`(자격 증명을 가린 값) · `method` 를 싣고, 응답이 있으면 `statusCode` · `statusText`
 * 도 싣는다.
 */
export interface HttpOpFailure extends OpFailure {
  /** `begin` 부터 실패가 정해진 때까지 잰 시간. */
  durationMs: number;
  /** 가린 응답 헤더. 응답을 받은 실패에만 있다. */
  headers?: Record<string, string>;
}

/**
 * `begin` 이 돌려주는 호출 객체. 단계마다 내용은 실행 층에 한 벌 두고 순서는 호출자가 고른다
 * ([CLE-NODE-INT-COMMON-OPS] 「호출자별 순서」).
 *
 * `attach` 가 통합을 받은 뒤의 실패는 `attach` 자신의 실패까지 활동 로그에 한 줄 남긴다. 그 전의 실패는 남기지 않는다.
 */
export interface OpCall {
  readonly api: ApiIdentity;
  readonly effect: OpEffect;
  shouldMock(): boolean;
  /** 모의 출력 · 모의 응답에 담을 사실(`wouldHaveCalled`). 자격 증명은 싣지 않는다. */
  preview(): Record<string, unknown>;
  /** 필수 필드 · 조건부 제약 · 페이지 입력을 본다. */
  validate(): Promise<OpFailure | null>;
  /** 얻은 통합의 유형 · 연결 상태를 본다. */
  attach(integration: Integration): Promise<OpFailure | null>;
  /** 자격 증명 확인 · 조립 · 외부 호출 · 활동 로그. `attach` 가 성공한 뒤에만 보낸다. */
  send(): Promise<OpResponse | OpFailure>;
}

/**
 * HTTP 전송 경로의 호출. 통합 없이도 보낸다(인증 `none` · `custom`). 그때는 `attach` 를 부르지 않고 활동 로그도 없다.
 * `attach` 는 유형 · 연결 상태와 함께 자격 증명을 해석한다.
 */
export interface HttpOpCall extends OpCall {
  attach(integration: Integration): Promise<HttpOpFailure | null>;
  send(): Promise<HttpOpResponse | HttpOpFailure>;
}

/** 메일 서버가 받은 결과. 받는 주소 가운데 하나라도 받으면 성공이다. `accepted` · `rejected` 는 주소 목록이다. */
export interface EmailOpResponse extends OpResponse {
  body: { messageId?: string; accepted?: string[]; rejected?: string[] };
}

export interface EmailOpCall extends OpCall {
  send(): Promise<EmailOpResponse | OpFailure>;
}

/** 메타데이터 operation 의 호출. 응답에는 늘 HTTP 상태가 있다. */
export interface OperationOpCall extends OpCall {
  send(): Promise<OperationOpResponse | OpFailure>;
}

export interface OperationOpResponse extends OpResponse {
  status: number;
}

export interface OpDescription {
  api: ApiIdentity;
  effect: OpEffect;
  /** operation 의 권한 범위 이름. 메타데이터의 `scopeForOperation` 값이다. */
  requiredScope: string;
  /**
   * 응답 본문의 필드 경로(`order.order_id`). 배열 첨자는 적지 않는다. Cafe24 만 있고, 생성 파일에 그 operation 이
   * 없으면 키가 없다([CLE-NODE-INT-COMMON-OPS] 「응답 필드 메타데이터」).
   */
  responseFields?: readonly string[];
}

/**
 * 서비스 하나의 operation 을 ID 로 설명하는 함수(`IntegrationOps.describe` 를 서비스에 묶은 것). 모르는 operation 이면
 * `null` 이다. 노드 정의 API 의 공개 부가 정보가 `effect` · `responseFields` 를 여기서 받는다.
 */
export type OpDescriber = (
  operationId: string,
) => Pick<OpDescription, 'effect' | 'responseFields'> | null;

export function isOpFailure(value: unknown): value is OpFailure {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'failed'
  );
}
