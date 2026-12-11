import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import type {
  OpInvalidInput,
  OpMeta,
  OpRateLimitRetry,
  OperationService,
} from './integration-ops.types.js';

/**
 * 실행 층이 서비스마다 다르게 하는 일. Cafe24 는 `cafe24-operation.ts`, MakeShop 은 `makeshop-operation.ts` 가
 * 구현하고 흐름(검사 순서 · 활동 로그 · 중단 처리)은 `integration-ops.ts` 가 한 벌로 맡는다.
 */

/** operation 메타데이터에서 실행 층이 읽는 부분. */
export interface OperationShape {
  id: string;
  method: string;
  path: string;
  requiredFields: readonly string[];
  fields: Record<string, { location: 'path' | 'query' | 'body' }>;
  paginated?: boolean;
}

export interface FoundOperation<TOp extends OperationShape> {
  resource: string;
  operation: TOp;
}

export interface OpProblem {
  code: string;
  message: string;
  /** 필수 필드 · 조건부 제약에서 거절한 입력. 페이지 입력 거절에는 없다. */
  invalidInput?: OpInvalidInput;
}

/** API 클라이언트에 넘길 요청. */
export interface AssembledRequest {
  method: string;
  path: string;
  query: Record<string, unknown>;
  body: Record<string, unknown> | undefined;
}

/** API 클라이언트가 돌려준 응답. `meta` 는 호출 한도 헤더 값이다. */
export interface ServiceResponse {
  status: number;
  body: unknown;
  meta: OpMeta;
}

/** API 클라이언트 예외를 분류한 결과. */
export interface ClassifiedClientError {
  code: string;
  message: string;
  status?: number;
  response?: unknown;
  details?: Record<string, unknown>;
  unclassified?: true;
  /** `rateLimitRetry: 'off'` 로 받은 429 의 `Retry-After`(밀리초). 실행 층이 실패 결과에 그대로 옮긴다. */
  retryAfterMs?: number;
}

export interface ServiceAdapter<TOp extends OperationShape> {
  readonly service: OperationService;
  /** 응답 실패 메시지(`<label> API returned <status>`)에 쓰는 이름. */
  readonly label: string;
  /** API 클라이언트가 없을 때의 `INTEGRATION_SERVICE_UNAVAILABLE` 메시지. */
  readonly clientUnavailableMessage: string;
  readonly unknownOperationCode: string;
  readonly transportFailedCode: string;
  /** 도구 경로 규칙의 코드([CLE-NODE-INT-COMMON-OPS-RESULT] 「도구 경로 규칙」). 401 · 403 과 인증 실패 예외다. */
  readonly authFailedCode: string;
  /** 도구 경로 규칙의 코드. 429 와 한도 초과 예외다. */
  readonly rateLimitedCode: string;
  /** 도구 경로 규칙에서 인증 · 한도 · 전송 실패 밖의 클라이언트 예외에 붙는 코드다. */
  readonly callFailedCode: string;
  readonly hasClient: boolean;
  /**
   * 조립한 경로에 자리표시자가 남았을 때의 메시지. 코드는 `INTEGRATION_CALL_FAILED` 이고 접두
   * `<SERVICE>_UNRESOLVED_PATH_PARAM:` 은 메시지일 뿐이다. 유저 가이드가 이 문구를 옮겨 적고 프런트엔드 가드
   * (`guide-error-code-parity.test.ts` · `guide-identifier-scan.ts`)가 대조하므로 서비스마다 템플릿 리터럴로 둔다.
   */
  unresolvedPathMessage(operationId: string, unresolved: string[]): string;

  find(operationId: string, resource?: string): FoundOperation<TOp> | undefined;
  /** 메타데이터 판정(dry-run 판정 규칙 1). 메서드가 `GET` 이 아니거나 상태를 바꾸는 `GET` 예외 목록에 있으면 쓰기다. */
  isWrite(operation: TOp): boolean;
  requiredScope(found: FoundOperation<TOp>): string;
  /** 응답 본문의 필드 경로. 응답 필드 메타데이터가 없는 서비스는 두지 않는다. */
  responseFields?(found: FoundOperation<TOp>): readonly string[] | undefined;
  /**
   * 필수 필드 · 조건부 제약 · 페이지 입력을 본다. 통과하면 `query` 에 더할 페이지 값을 돌려준다.
   * `label` 은 메시지에 싣는 `<resource>.<operation>` 이다.
   */
  validate(
    operation: TOp,
    params: Record<string, unknown>,
    pagination: unknown,
    label: string,
  ): { problem: OpProblem } | { pageQuery: Record<string, unknown> };
  /** 자격 증명의 쇼핑몰 식별자 형식을 본다(4단계). */
  checkCredentials(integration: Integration): OpProblem | null;
  /** 노드 출력 `error.details` 에 실을 쇼핑몰 식별자(`mallId` · `shopUid`). 값이 없으면 빈 객체다. */
  identityDetails(integration: Integration): Record<string, unknown>;
  /**
   * `rateLimitRetry` 는 Cafe24 어댑터만 클라이언트에 넘긴다. MakeShop 어댑터는 받지 않는다
   * ([CLE-NODE-INT-COMMON-OPS-RESULT] 「다시 보내기」).
   */
  call(
    integration: Integration,
    request: AssembledRequest,
    signal: AbortSignal | undefined,
    timeoutMs: number | undefined,
    rateLimitRetry?: OpRateLimitRetry,
  ): Promise<ServiceResponse>;
  codeForStatus(status: number): string;
  /** 실패 응답 본문에서 상대 에러 코드 · 메시지를 꺼내 `details` 로 만든다. */
  errorBodyDetails(body: unknown): Record<string, unknown>;
  /**
   * API 클라이언트 예외를 코드로 분류한다. 분류하지 못한 예외는 서버 경고 로그를 남기고 `unclassified` 다.
   * `nodeId` 는 그 경고에만 싣는다.
   */
  classifyClientError(
    err: unknown,
    integration: Integration,
    nodeId?: string | null,
  ): ClassifiedClientError;
}

/** 경로 자리표시자 값을 문자열로 바꾼다. 스칼라가 아니면 `[object Object]` 대신 JSON 으로 드러낸다. */
function stringifyPathValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value === 'bigint') return value.toString();
  return JSON.stringify(value);
}

/**
 * 인자를 메타데이터의 필드 위치대로 path · query · body 로 나눈다. 선언되지 않은 키와 `null` · `undefined` 값은
 * 버리고 경로 값은 URL 인코딩한다. `pageQuery` 는 마지막에 query 를 덮는다. body 는 `GET` 이 아니고 값이 있을 때만 싣는다.
 *
 * 조립한 경로에 자리표시자가 남으면 `unresolved` 에 담는다. 호출자는 보내지 않는다
 * ([CLE-NODE-INT-COMMON-OPS] 「인터페이스」).
 */
export function assembleRequest(
  operation: OperationShape,
  params: Record<string, unknown>,
  pageQuery: Record<string, unknown>,
): { request: AssembledRequest; unresolved: string[] } {
  let path = operation.path;
  const query: Record<string, unknown> = {};
  const body: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const fieldSpec = operation.fields[key];
    if (!fieldSpec) continue;
    switch (fieldSpec.location) {
      case 'path':
        path = path.replace(
          new RegExp(`\\{${key}\\}`, 'g'),
          encodeURIComponent(stringifyPathValue(value)),
        );
        break;
      case 'query':
        query[key] = value;
        break;
      case 'body':
        body[key] = value;
        break;
    }
  }
  Object.assign(query, pageQuery);

  const hasBody = Object.keys(body).length > 0 && operation.method !== 'GET';
  return {
    request: {
      method: operation.method,
      path,
      query,
      body: hasBody ? body : undefined,
    },
    unresolved: path.match(/\{[^}]+\}/g) ?? [],
  };
}

/** 필수 필드 가운데 빠진 것. `undefined` · `null` · 빈 문자열을 빠진 것으로 본다. */
export function missingRequiredFields(
  operation: OperationShape,
  params: Record<string, unknown>,
): string[] {
  return operation.requiredFields.filter(
    (key) =>
      params[key] === undefined || params[key] === null || params[key] === '',
  );
}

/** 실패 응답 본문의 에러 코드 · 메시지. `{ error: { code, message } }` 와 최상위 필드 둘 다 본다. */
export function extractVendorError(body: unknown): {
  code?: string;
  message?: string;
} {
  if (!body || typeof body !== 'object') return {};
  const obj = body as Record<string, unknown>;
  const err =
    obj.error && typeof obj.error === 'object'
      ? (obj.error as Record<string, unknown>)
      : obj;
  const code =
    typeof err.code === 'string'
      ? err.code
      : typeof err.error_code === 'string'
        ? err.error_code
        : undefined;
  const message =
    typeof err.message === 'string'
      ? err.message
      : typeof err.error_message === 'string'
        ? err.error_message
        : undefined;
  return { code, message };
}

/** 404 · 422 · 5XX 는 따로, 그 밖(남은 3xx 포함)은 4XX 다. */
export function codeForVendorStatus(prefix: string, status: number): string {
  if (status === 404) return `${prefix}_404`;
  if (status === 422) return `${prefix}_422`;
  if (status >= 500 && status < 600) return `${prefix}_5XX`;
  return `${prefix}_4XX`;
}
