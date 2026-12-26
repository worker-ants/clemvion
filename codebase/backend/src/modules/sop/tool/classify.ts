import { EngineErrorCode } from '../../../nodes/core/error-codes';
import type {
  OpFailure,
  OpRefusal,
} from '../../../nodes/integration/_ops/integration-ops.types';
import { MCP_ERROR_CODES } from '../../mcp/mcp-error-codes';
import { sopToolFailure, type SopToolCode } from './sop-tool-codes';
import { parseRetryAfterHeader } from '../../../shared/utils/retry-after';
import type { SopToolFailure } from './sop-tool.types';

/**
 * 실행 층 실패 결과를 실행기 에러 분류로 나눈다. 정본은 NERV `CLE-SOP-TOOL-OWNER` 「에러 분류」와
 * `CLE-SOP-TOOL-CALL` 「시한과 취소」다. 순서는 `timedOut` → 연결 얻기 실패 → `status` → `refused` → 상태 코드 없는 실패다.
 * MCP 의 코드마다의 분류는 `CLE-SOP-TOOL-SERVICE-MCP` 「실패 분류」가 정한다. 워크플로우 바인딩은 실행 층을 거치지 않아
 * `classifyChildExecution` 이 따로 나눈다.
 */

export interface ClassifyContext {
  /**
   * 쓰기로 나눌 호출인가. 쓰기 계약의 주 호출만 참이다. 사전 조회는 읽기 계약이라 거짓이다.
   */
  write: boolean;
  /**
   * 실행기가 넘긴 `acquire` 에서 난 실패인가. 코드와 무관하게 `auth` 다. 예외로 `ACQUIRE_SCOPE_MISSING` 코드는
   * `SOP_TOOL_SCOPE_MISSING`(`auth`, 근거 코드 없음)으로 나눈다. 시한(`timedOut`)이 이 판정보다 먼저다.
   */
  acquireFailed: boolean;
  /**
   * 응답 경로로 소유자를 확인하는 바인딩인가. MCP 도구가 알린 에러(`isError`)를 없는 대상으로 볼지 정한다. 서버는 대상이
   * 없다는 것도 이 에러로 알리므로 남의 대상과 결과가 달라지지 않게 한다.
   */
  ownerPath?: boolean;
}

/** 실행 층 실패 결과. HTTP 실패에는 응답 헤더(소문자 이름)가 붙는다. */
export type ClassifiableFailure = OpFailure & {
  headers?: Record<string, string>;
};

/**
 * 실행기 `acquire` 가 Cafe24 권한 범위 부족(`scopeStatus` 가 `missing`)을 알리는 실패 코드. 실행 층 코드와 겹치지 않게
 * 실행기 코드 이름을 그대로 쓴다(`CLE-SOP-TOOL-SERVICE` 「권한 범위 확인」).
 */
export const ACQUIRE_SCOPE_MISSING =
  'SOP_TOOL_SCOPE_MISSING' satisfies SopToolCode;

const AUTH_CODES: ReadonlySet<string> = new Set([
  'INTEGRATION_TYPE_MISMATCH',
  'INTEGRATION_NOT_CONNECTED',
  'INTEGRATION_INCOMPLETE',
  'INTEGRATION_AUTH_UNSUPPORTED',
  'INTEGRATION_SERVICE_UNAVAILABLE',
  'HTTP_BLOCKED',
  'HTTP_ORIGIN_MISMATCH',
  'EMAIL_HOST_BLOCKED',
  MCP_ERROR_CODES.HTTPS_REQUIRED,
  MCP_ERROR_CODES.HOST_BLOCKED,
  MCP_ERROR_CODES.AUTH_FAILED,
]);

/** 바인딩이 서버의 지금 도구와 맞지 않는다. */
const STALE_TOOL_CODES: ReadonlySet<string> = new Set([
  MCP_ERROR_CODES.UNKNOWN_TOOL,
  MCP_ERROR_CODES.TOOL_CHANGED,
]);

/** 메일 서버와 MCP 서버의 거절. 처리하지 않았다는 답이라 쓰기여도 결과를 아는 실패다. */
const REFUSED_CODES: Readonly<Record<OpRefusal, SopToolCode>> = {
  auth: 'SOP_TOOL_AUTH_FAILED',
  temporary: 'SOP_TOOL_UNAVAILABLE',
  permanent: 'SOP_TOOL_REJECTED',
};

function codeForStatus(status: number, write: boolean): SopToolCode {
  if (status === 404) return 'SOP_TOOL_NOT_FOUND';
  if (status === 401 || status === 403) return 'SOP_TOOL_AUTH_FAILED';
  if (status === 429) return 'SOP_TOOL_UNAVAILABLE';
  if (status >= 300 && status < 400) {
    return write ? 'SOP_TOOL_UNKNOWN_OUTCOME' : 'SOP_TOOL_REJECTED';
  }
  if (status >= 400 && status < 500) return 'SOP_TOOL_REJECTED';
  if (status >= 500) {
    return write ? 'SOP_TOOL_UNKNOWN_OUTCOME' : 'SOP_TOOL_UNAVAILABLE';
  }
  // 2xx 가 실패로 올 일은 없다. 분류되지 않은 실패처럼 다룬다.
  return 'SOP_TOOL_UNAVAILABLE';
}

function codeWithoutStatus(code: string): SopToolCode {
  if (
    code.endsWith('_MISSING_FIELDS') ||
    code.endsWith('_INVALID_PAGINATION') ||
    code === MCP_ERROR_CODES.INVALID_TOOL_ARGUMENTS
  ) {
    return 'SOP_TOOL_INVALID_INPUT';
  }
  if (code.endsWith('_UNKNOWN_OPERATION') || STALE_TOOL_CODES.has(code)) {
    return 'SOP_TOOL_BINDING_INVALID';
  }
  if (code === MCP_ERROR_CODES.TOOL_ERROR) return 'SOP_TOOL_REJECTED';
  if (
    AUTH_CODES.has(code) ||
    code.endsWith('_INVALID_MALL_ID') ||
    code.endsWith('_INVALID_SHOP_UID')
  ) {
    return 'SOP_TOOL_AUTH_FAILED';
  }
  // `*_TRANSPORT_FAILED` · `INTEGRATION_CALL_FAILED` · `*_CALL_FAILED` · 분류되지 않은 실패
  return 'SOP_TOOL_UNAVAILABLE';
}

export function classifyOpFailure(
  failure: ClassifiableFailure,
  ctx: ClassifyContext,
): SopToolFailure {
  const sourceCode = failure.code;
  if (failure.timedOut) {
    return sopToolFailure(
      ctx.write && failure.requestSent
        ? 'SOP_TOOL_UNKNOWN_OUTCOME'
        : 'SOP_TOOL_TIMEOUT',
      { sourceCode },
    );
  }
  if (ctx.acquireFailed) {
    // 권한 범위 부족은 실행기가 `acquire` 에서 낸 실패라 근거가 된 실행 층 코드가 없다.
    if (failure.code === ACQUIRE_SCOPE_MISSING) {
      return sopToolFailure('SOP_TOOL_SCOPE_MISSING');
    }
    return sopToolFailure('SOP_TOOL_AUTH_FAILED', { sourceCode });
  }
  if (failure.status !== undefined) {
    const code = codeForStatus(failure.status, ctx.write);
    if (code === 'SOP_TOOL_NOT_FOUND') return sopToolFailure(code);
    // 재전송을 끈 Cafe24 429 는 실행 층이 `retryAfterMs` 를 싣는다. HTTP 바인딩 429 는 응답 헤더에서 읽는다.
    const retryAfterMs =
      failure.status === 429
        ? (failure.retryAfterMs ??
          parseRetryAfterHeader(failure.headers?.['retry-after']))
        : undefined;
    return sopToolFailure(code, { sourceCode, retryAfterMs });
  }
  if (failure.refused !== undefined) {
    return sopToolFailure(REFUSED_CODES[failure.refused], { sourceCode });
  }
  if (ctx.write && failure.requestSent) {
    return sopToolFailure('SOP_TOOL_UNKNOWN_OUTCOME', { sourceCode });
  }
  // 도구는 답했지만 응답이 커서 읽다가 끊었다. 다 읽은 결과가 큰 경우와 같은 분류를 써야 소유자를 확인하는 바인딩에서도
  // 두 경우가 갈리지 않는다. 근거 코드도 그 경우처럼 싣지 않는다.
  if (
    failure.code === MCP_ERROR_CODES.READ_LIMIT_EXCEEDED &&
    failure.requestSent
  ) {
    return sopToolFailure('SOP_TOOL_OUTPUT_MISMATCH');
  }
  if (ctx.ownerPath && failure.code === MCP_ERROR_CODES.TOOL_ERROR) {
    return sopToolFailure('SOP_TOOL_NOT_FOUND');
  }
  return sopToolFailure(codeWithoutStatus(failure.code), { sourceCode });
}

/** 에러 코드 없이 실패로 끝난 자식 실행의 근거 코드. */
const CHILD_FAILED_WITHOUT_CODE = 'SUB_WORKFLOW_FAILED';

/** 성공하지 못한 자식 실행의 끝. */
export interface FailedChildExecution {
  /** 자식 실행의 `error.code`. 자식의 끝을 확인하지 못했으면 부른 쪽이 끊은 까닭의 코드다. */
  errorCode?: string;
  /** 부른 쪽이 그만 기다려 끊었는가. */
  callerStopped: boolean;
}

/** 자식 실행의 실패에 남길 코드. */
export function childFailureCode(end: FailedChildExecution): string {
  return end.errorCode ?? CHILD_FAILED_WITHOUT_CODE;
}

/**
 * 성공하지 못한 자식 실행을 실행기 에러 분류로 나눈다. 정본은 NERV `CLE-SOP-TOOL-SERVICE-WF` 「실패」다.
 *
 * 쓰기는 어디까지 처리했는지 알 수 없어 늘 결과를 모르는 것이다. 소유자 경로가 있는 읽기는 자식이 스스로 실패한 경우만 없는
 * 대상으로 바꾼다. 시한 · 부른 쪽의 끝 · 입력 대기는 대상이 있는지와 상관없다.
 */
export function classifyChildExecution(
  end: FailedChildExecution,
  ctx: Pick<ClassifyContext, 'write' | 'ownerPath'>,
): SopToolFailure {
  const sourceCode = childFailureCode(end);
  if (ctx.write) {
    return sopToolFailure('SOP_TOOL_UNKNOWN_OUTCOME', { sourceCode });
  }
  switch (end.errorCode) {
    case EngineErrorCode.CALLER_WAIT_TIMEOUT:
      return sopToolFailure('SOP_TOOL_TIMEOUT', { sourceCode });
    case EngineErrorCode.CALLED_EXECUTION_INPUT_WAIT:
      return sopToolFailure('SOP_TOOL_WORKFLOW_NOT_CALLABLE', { sourceCode });
  }
  if (ctx.ownerPath && !end.callerStopped) {
    return sopToolFailure('SOP_TOOL_NOT_FOUND');
  }
  return sopToolFailure('SOP_TOOL_UNAVAILABLE', { sourceCode });
}

/**
 * 시작 기록을 넣은 뒤 끝난 실패의 기록 상태(`CLE-SOP-TOOL-CALL` 「보낸 뒤」).
 *
 * `not_executed` 는 상대가 주 호출을 처리하지 않았다고 판단한 기록이다. `answered` 는 주 호출이 성공 응답을 받았다는
 * 뜻이라 그 뒤의 실패(응답 매핑의 바인딩 오류 등)는 분류와 상관없이 `unknown` 으로 둔다. 상대가 처리했을 수 있다.
 */
export function ledgerStateForFailure(
  failure: SopToolFailure,
  answered: boolean,
): 'unknown' | 'not_executed' {
  if (answered) return 'unknown';
  return failure.errorClass === 'unknown_outcome' ||
    failure.errorClass === 'output_mismatch'
    ? 'unknown'
    : 'not_executed';
}
