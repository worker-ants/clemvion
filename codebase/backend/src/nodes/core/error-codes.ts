/**
 * Canonical error-code enum for node handlers' `output.error.code` — and for the
 * engine, which emits some of these too (e.g. `EXECUTION_TIME_LIMIT_EXCEEDED`).
 *
 * So membership here does **not** mean "node-level": the boundary with the sibling
 * `EngineErrorCode` below is asymmetric, and the catalog's "engine-level error"
 * grouping does not map 1:1 onto these two consts. See
 * [에러 코드 규약과 카탈로그 「개요」](CLE-API-ERRCODES#개요).
 *
 * CONVENTIONS §3.2 — runtime failures emitted by a node handler follow
 * the shape `{ code, message, details? }` and route to the `error` port.
 * Codes are UPPER_SNAKE_CASE and grouped by node category for grep-ability.
 */
export const ErrorCode = {
  // HTTP
  HTTP_TRANSPORT_FAILED: 'HTTP_TRANSPORT_FAILED',
  HTTP_4XX: 'HTTP_4XX',
  HTTP_5XX: 'HTTP_5XX',
  // SSRF block (private/loopback/link-local/CGNAT target or redirect-hop /
  // non-http(s) scheme). Applies to ALL auth methods (CLE-NODE-INT-COMMON-ERROR).
  // 가드 정책의 SoT 는 `common/utils/ssrf/outbound-guard.ts` (HTTP/DB/Email 공용); 기본 ON,
  // `ALLOW_PRIVATE_HOST_TARGETS=true` 로 opt-out (EMAIL_HOST_BLOCKED 와 대칭).
  HTTP_BLOCKED: 'HTTP_BLOCKED',
  // Database
  // `DB_QUERY_FAILED` is the fallback / generic SQL execution failure.
  // The other three are mapped from driver-specific error codes
  // (PostgreSQL SQLSTATE / MySQL error code strings) so workflow authors
  // can branch on retry-worthy connection issues vs permanent constraint
  // / permission failures. See `database-query.handler.ts#mapDbError`.
  DB_QUERY_FAILED: 'DB_QUERY_FAILED',
  DB_CONNECTION_ERROR: 'DB_CONNECTION_ERROR',
  DB_CONSTRAINT_VIOLATION: 'DB_CONSTRAINT_VIOLATION',
  DB_PERMISSION_DENIED: 'DB_PERMISSION_DENIED',
  // DB host 가 사설/loopback/link-local/CGNAT 대역으로 해석돼 SSRF 가드에 차단된 경우
  // (기본 ON, `ALLOW_PRIVATE_HOST_TARGETS=true` 로 opt-out). 가드 SoT 는 공용
  // `common/utils/ssrf/outbound-guard.ts`. HTTP(`HTTP_BLOCKED`)·Email(`EMAIL_HOST_BLOCKED`)과 대칭.
  DB_HOST_BLOCKED: 'DB_HOST_BLOCKED',
  // Email
  EMAIL_SEND_FAILED: 'EMAIL_SEND_FAILED',
  // SMTP host 가 사설/loopback 대역이라 SSRF 가드에 차단된 경우 (기본 ON,
  // `ALLOW_PRIVATE_HOST_TARGETS=true` 로 opt-out). connection test / 발송 양쪽 공통.
  EMAIL_HOST_BLOCKED: 'EMAIL_HOST_BLOCKED',
  // 수신자(`to`)를 정규화(trim · 빈 문자열 제거)한 결과가 비어 보낼 곳이 없는 경우.
  // 표현식이 빈 값으로 평가될 때 생긴다. 에러 포트로 나간다(REQ-EMAIL-010).
  EMAIL_NO_RECIPIENTS: 'EMAIL_NO_RECIPIENTS',
  // LLM
  LLM_CALL_FAILED: 'LLM_CALL_FAILED',
  LLM_RATE_LIMIT: 'LLM_RATE_LIMIT',
  LLM_RESPONSE_INVALID: 'LLM_RESPONSE_INVALID',
  MAX_COLLECTION_RETRIES_EXCEEDED: 'MAX_COLLECTION_RETRIES_EXCEEDED',
  // SOP 에이전트 노드([SOP 에이전트 노드 — 실행 「에러 코드」](CLE-NODE-SOP-EXEC#에러-코드)). 첫 진입 확인과 재개 턴의 다시 확인이
  // 내고 모두 `retryable: false` 다. LLM 에러는 위 `LLM_*` 코드로 낸다.
  //  - SOP_BOOK_NOT_FOUND: 절차집이 같은 워크스페이스에 없거나 지워졌다.
  //  - SOP_BOOK_NOT_APPROVED: 승인 버전이 하나도 없다.
  //  - SOP_CONNECTION_MISSING: 최신 승인 버전이 쓰는 서비스의 연결이 없거나 쓸 수 없다(`details.service` · `details.cause`).
  //  - SOP_WORKFLOW_MISSING: 최신 승인 버전에 나오는 이름표에 고른 워크플로우가 없거나 이 워크스페이스에 없다(`details.workflow` ·
  //    `details.cause`).
  //  - SOP_TURN_FAILED: runner 가 분류되지 않은 예외로 끝났다.
  SOP_BOOK_NOT_FOUND: 'SOP_BOOK_NOT_FOUND',
  SOP_BOOK_NOT_APPROVED: 'SOP_BOOK_NOT_APPROVED',
  SOP_CONNECTION_MISSING: 'SOP_CONNECTION_MISSING',
  SOP_WORKFLOW_MISSING: 'SOP_WORKFLOW_MISSING',
  SOP_TURN_FAILED: 'SOP_TURN_FAILED',
  // Code execution
  CODE_EXECUTION_FAILED: 'CODE_EXECUTION_FAILED',
  CODE_TIMEOUT: 'CODE_TIMEOUT',
  // Code node isolate (isolated-vm) exceeded its memory hard limit (default
  // 128MB, CODE_NODE_MEMORY_LIMIT_MB env-tunable) — distinct from CODE_TIMEOUT
  // so authors can branch on resource cause.
  CODE_MEMORY_LIMIT: 'CODE_MEMORY_LIMIT',
  // Workflow / sub-workflow
  // SUB_WORKFLOW_FAILED is the generic fallback. The other three express
  // distinct failure modes so workflow authors can branch on cause: a
  // missing target workflow, a synchronous timeout, or an async-queue
  // enqueue failure. The Sub-Workflow handler picks the right code based
  // on the executor's thrown message.
  SUB_WORKFLOW_FAILED: 'SUB_WORKFLOW_FAILED',
  SUB_WORKFLOW_NOT_FOUND: 'SUB_WORKFLOW_NOT_FOUND',
  SUB_WORKFLOW_TIMEOUT: 'SUB_WORKFLOW_TIMEOUT',
  SUB_WORKFLOW_QUEUE_FAILED: 'SUB_WORKFLOW_QUEUE_FAILED',
  // WORKFLOW_FORBIDDEN_WORKSPACE: cross-workspace sub-workflow call blocked
  // (W-6 fail-closed). assertSameWorkspace throws WorkflowForbiddenWorkspaceError
  // when the target workflow belongs to a different workspace, or when the caller
  // workspace context is missing (deny-by-default). Surfaced at the Sub-Workflow
  // node's error port. spec/4-nodes/2-flow/1-workflow.md §2 W-6.
  WORKFLOW_FORBIDDEN_WORKSPACE: 'WORKFLOW_FORBIDDEN_WORKSPACE',
  // Execution Engine — engine-level limits (spec/5-system/4-execution-engine.md §8).
  // EXECUTION_TIME_LIMIT_EXCEEDED: a single Execution exceeded its max **active-running**
  // cumulative time (default 30min; waiting_for_input park time excluded). Distinct from
  // `EXECUTION_TIMEOUT`, which is the Code node's *script* timeout — see
  // spec/5-system/3-error-handling.md §1.4. The two MUST be branched explicitly
  // (e.g. chat-channel/shared/execution-failure-classifier.ts).
  EXECUTION_TIME_LIMIT_EXCEEDED: 'EXECUTION_TIME_LIMIT_EXCEEDED',
  // Continuation boundary codes (spec/5-system/4-execution-engine.md §7.5.2). EXECUTION_INTERNAL_ERROR
  // and EXECUTION_MESSAGE_TOO_LONG surface in the WS continuation ack's flat `errorCode` field.
  //  - EXECUTION_INTERNAL_ERROR: generic fallback for any NON-typed error reaching the
  //    continuation ack builder. The internal `error.message`/stack is logged server-side
  //    only and NEVER sent to the client (leak-block security gate) — the ack carries a
  //    fixed generic string instead.
  //  - EXECUTION_MESSAGE_TOO_LONG: `submit_message` exceeded the max message length
  //    (publisher-side sync validation, typed `MessageTooLongError`).
  //  - EXECUTION_ENQUEUE_FAILED: continuation publish (BullMQ enqueue) failed — Redis
  //    dependency outage. Surfaced synchronously as `queued:false`. It is an HTTP-only code:
  //    the WS continuation ack does NOT carry it (CLE-API-ERRCODES §6.7). The HTTP entry points
  //    map it to 503 (retryable upstream failure): REST `POST /executions/:id/continue`, REST
  //    `stop()` WAITING cancel path, and the External Interaction API `/interact` resume
  //    commands + `/cancel` (token-authenticated calls only; the trusted in-process
  //    chat-channel inbound call does not throw).
  //    C-1 (06-concurrency).
  EXECUTION_INTERNAL_ERROR: 'EXECUTION_INTERNAL_ERROR',
  EXECUTION_MESSAGE_TOO_LONG: 'EXECUTION_MESSAGE_TOO_LONG',
  EXECUTION_ENQUEUE_FAILED: 'EXECUTION_ENQUEUE_FAILED',
  // Interaction / blocking — user-cancellation on presentation or
  // AI-conversation waits. Presentation node engine paths raise this when a
  // `waitFor*` promise is rejected externally.
  USER_CANCELLED: 'USER_CANCELLED',
  // AI Agent multi-turn `execution.retry_last_turn` (spec/5-system/
  // 6-websocket-protocol.md §4.2). These surface in the WS ack's nested
  // `error: { code, message }` object (not a node `output.error.code`), but
  // live here so the canonical code strings have one source of truth.
  //  - RETRY_STATE_NOT_FOUND: `_retryState` missing / expired / already consumed.
  //  - NODE_NOT_RETRYABLE: error not retryable (retryable !== true) or node did
  //    not terminate on a retryable error.
  //  - RETRY_TOO_EARLY: `retryAfterSec` countdown has not elapsed yet.
  RETRY_STATE_NOT_FOUND: 'RETRY_STATE_NOT_FOUND',
  NODE_NOT_RETRYABLE: 'NODE_NOT_RETRYABLE',
  RETRY_TOO_EARLY: 'RETRY_TOO_EARLY',
  // VALIDATION_ERROR: API 공통 400 검증 실패 코드 (prefix 없는 시스템 전역 공용 —
  // [에러 코드 규약과 카탈로그](CLE-API-ERRCODES)). submit_form field 검증(publisher 측 동기 검증,
  // spec/4-nodes/6-presentation/4-form.md §4·§6.2 / EIA §5.1)도 이 코드를 재사용하며
  // `FormValidationError.code` 값과 일치해야 한다.
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  // INVALID_FIELD: VALIDATION_ERROR 응답 `details[].code` — 개별 field 검증 실패 사유.
  INVALID_FIELD: 'INVALID_FIELD',
  // UNKNOWN_ERROR: ForEach · Map · Parallel 의 실패 회차 `error.code` 중 백엔드가 싣지 않은
  // 에러(평범한 Error, Error 가 아닌 값, 런타임 · 드라이버 code). 고르는 규칙은
  // `modules/execution-engine/containers/iteration-error-code.ts`.
  UNKNOWN_ERROR: 'UNKNOWN_ERROR',
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];

/**
 * 엔진만 발행하는 에러 코드. 위 `ErrorCode` 와 같은 파일에 있는 자매 const 이고 두 const 의
 * 키는 겹치지 않는다(테스트로 고정한다). 엔진은 `ErrorCode` 의 코드도 일부 쓰므로 "엔진 수준
 * 에러는 이 const" 로 나누어 읽지 않는다. 코드가 어느 봉투(`Execution.error` ·
 * `NodeExecution.error`)에 실리는지는 카탈로그가 코드마다 정한다. 근거:
 * [에러 코드 규약과 카탈로그 「개요」](CLE-API-ERRCODES#개요).
 *
 * ## 왜 별 const 인가 (같은 파일 안에서)
 *
 * 위 `ErrorCode` 는 docstring 이 스스로 범위를 *"node handlers' `output.error.code`"* 로
 * 못박는다. 엔진 코드를 거기 섞으면 그 계약이 조용히 넓어진다. 그렇다고 **파일을 나누면**
 * 같은 파일이 이미 명시한 *"canonical code strings 는 one source of truth"* 원칙이 깨진다
 * (그래서 WS ack 용 `RETRY_*` 도 여기 산다). 그래서 **파일은 하나, const 는 둘** —
 * 엔진만 발행하는 코드는 타입에 드러나고 SoT 는 하나로 남는다.
 *
 * ## 여기 있는 것 / 없는 것
 *
 * 앞의 넷은 전부 **맨 문자열이었다**(2026-08-31 실측: 5지점).
 * DB 에 영속되고 FE·알림이 값으로 분기하는데 앵커가 없어 **오탈자가 조용히 통과**했다.
 *
 * 반면 아래 **셋**은 **이미 타입 앵커가 있어** 옮기지 않았다 — 옮기면 앵커가 두 개가 된다:
 *  - `INVALID_EXECUTION_STATE` / `ERROR_PORT_FALLBACK` — 에러 클래스의 `readonly code`
 *  - trigger 파라미터 검증 4종 — `TriggerParameterErrorDetail['code']` 유니온
 *    (규약 §4.2 가 소유하는 `details[].code` 레이어이며 봉투 `code` 가 아니다)
 *  - `RESUME_CHECKPOINT_MISSING` / `RESUME_INCOMPATIBLE_STATE` —
 *    `RehydrationError.code` 리터럴 유니온으로 **생성자 positional 인자**로 넘어간다
 *    (리뷰 `20_43_35` W1 이 드러낸 형태. `RESUME_FAILED` 는 일반 메서드 인자로만 쓰여
 *    가드 스캔 표면 밖이라 예외 목록에 두지 않았다 — 아래 경계 문단 참조)
 *
 * 형제 가드 `repo-guards/__tests__/engine-error-code-anchor-guard.ts` 가 이 구분을
 * 강제한다 — 엔진 모듈에서 `code`/`errorCode` 에 바인딩되거나 `new XxxError('X', …)` 로
 * 넘어가는 맨 문자열이 생기면 RED. (그 **다섯 형태**가 가드가 실제로 훑는 범위다.
 * 처음엔 "새 맨 문자열 코드가 생기면 RED" 라 적었는데 생성자 인자를 안 보고 있었다 —
 * 리뷰 `20_43_35` W1. 보장을 좁히는 대신 스캔을 넓혔다.)
 */
export const EngineErrorCode = {
  /**
   * Execution 이 admission(큐 대기)에서 한도를 넘겨 시작조차 못 한 경우.
   * `started_at` 이 admission 이전 시각이라 `durationMs` 는 **큐 대기 시간**이다
   * (`14-external-interaction-api.md` §6 durationMs 행).
   */
  EXECUTION_QUEUE_WAIT_TIMEOUT: 'EXECUTION_QUEUE_WAIT_TIMEOUT',
  /**
   * 활성 세그먼트 워커의 terminal 실패 → Execution `failed`. 이름의 "HEARTBEAT" 는
   * 별도 heartbeat 채널을 암시하지만 그런 채널은 없다 — 2026-07-04 부터 의미가
   * "BullMQ stalled-job 재배달 소진" 으로 재정의됐고 **코드명은 유지**(rename = breaking).
   * SoT: [에러 코드 규약과 카탈로그 「예외 등록 코드」](CLE-API-ERRCODES#3-예외-등록-코드).
   */
  WORKER_HEARTBEAT_TIMEOUT: 'WORKER_HEARTBEAT_TIMEOUT',
  /**
   * SIGTERM grace 가 끝났는데 in-flight 노드가 남아 강제 마감된 경우
   * (`shutdown-state.service.ts`). Execution·NodeExecution 양쪽 봉투에 실린다.
   * 서버가 멈춘 뒤 다시 배달된 Background 본문이 닫는 앞선 노드 실행에도 쓴다. 이때는 NodeExecution 에만 실린다
   * ([끝난 노드의 복원과 이어 갈 지점 「Background 본문의 행」](CLE-EXEC-RECOVERY-RESTORE#background-본문의-행)).
   * 마지막 턴을 재시도하다 서버가 멈춘 실행을 부팅 스캔이 닫을 때도 쓴다. 이때는 Execution 에만 실린다
   * ([멈춘 재시도 턴의 실행](CLE-EXEC-RECOVERY-LEFTOVER#멈춘-재시도-턴의-실행)).
   */
  SERVER_INTERRUPTED: 'SERVER_INTERRUPTED',
  /**
   * 공개 웹채팅 위젯이 입력 대기 상태로 idle 한도를 넘겨 reaper 가 취소한 경우.
   * `failed` 가 아니라 `cancelled` 로 마감된다.
   */
  WEBCHAT_IDLE_TIMEOUT: 'WEBCHAT_IDLE_TIMEOUT',
  /**
   * Background 본문에서 입력을 기다려야 하는 노드를 만나 본문을 끝낸 경우. 그 노드와 호출 Workflow
   * 노드의 `NodeExecution.error` 에만 실리고 그 행들은 `skipped` 로 닫힌다. 실행 상태는 바꾸지 않는다
   * ([컨테이너 안 Background 「본문의 입력 대기」](CLE-EXEC-CONTAINER-BG#본문의-입력-대기)).
   */
  BACKGROUND_BODY_INPUT_WAIT: 'BACKGROUND_BODY_INPUT_WAIT',
  /**
   * 결과를 기다리는 자식 실행을 부른 쪽의 시한이 지나 끊은 경우. 자식은 `cancelled` 이고 취소 사유는 `timeout` 이다
   * ([결과를 기다리는 자식 실행 「기다림과 중단」](CLE-EXEC-AWAIT#기다림과-중단)). 아래 셋도 같은 문서가 정한다.
   */
  CALLER_WAIT_TIMEOUT: 'CALLER_WAIT_TIMEOUT',
  /**
   * 부른 실행이 사용자 취소가 아닌 이유로 끝났거나 부른 쪽의 신호가 시한이 아닌 이유로 끊겨 자식을 끊은 경우. 자식은
   * `cancelled` 이고 취소 사유는 `system` 이다. 사용자 취소로 끊긴 자식에는 코드를 두지 않는다.
   */
  CALLER_ENDED: 'CALLER_ENDED',
  /**
   * 부른 서버가 죽어 결과를 기다리는 쪽이 없어진 자식을 닫은 경우. `running` 이었으면 `failed`, `pending` 이었으면
   * `cancelled`(취소 사유 `system`)다.
   */
  CALLER_LOST: 'CALLER_LOST',
  /**
   * 결과를 기다리는 자식 실행의 노드가 입력을 기다리려 해서 자식을 끝낸 경우. 자식은 `failed`, 그 노드와 호출
   * 노드의 행은 `skipped` 이고 모두 이 코드를 싣는다.
   */
  CALLED_EXECUTION_INPUT_WAIT: 'CALLED_EXECUTION_INPUT_WAIT',
} as const;

export type EngineErrorCodeValue =
  (typeof EngineErrorCode)[keyof typeof EngineErrorCode];

/**
 * Build a standardized runtime-error `output.error` envelope. `details` is
 * free-form per node; callers should ensure it's JSON-serializable.
 */
export function buildErrorEnvelope(
  code: ErrorCodeValue,
  message: string,
  details?: Record<string, unknown>,
): {
  code: ErrorCodeValue;
  message: string;
  details?: Record<string, unknown>;
} {
  return details === undefined ? { code, message } : { code, message, details };
}

/**
 * Truncate a user-supplied string before embedding it in an error envelope's
 * `details`. LLM prompts, emails, form inputs etc. may exceed reasonable
 * envelope sizes or leak PII when echoed verbatim. Default cap is 500 chars.
 */
export function truncateForErrorDetails(
  value: unknown,
  maxLen = 500,
): string | undefined {
  if (value === null || value === undefined) return undefined;
  let str: string;
  if (typeof value === 'string') {
    str = value;
  } else if (typeof value === 'number' || typeof value === 'boolean') {
    str = String(value);
  } else {
    // Fallback for objects/arrays — JSON serialise so the result is
    // readable and doesn't end up as "[object Object]".
    try {
      str = JSON.stringify(value);
    } catch {
      str = '[unserializable]';
    }
  }
  if (str.length <= maxLen) return str;
  return `${str.slice(0, maxLen)}…(+${str.length - maxLen} chars truncated)`;
}

/**
 * Mask an email address for error `details`. Keeps the first character of
 * the local-part + domain suffix so operators can recognise the account
 * without exposing the full identifier. `alice@example.com` → `a***@example.com`.
 */
export function maskEmailForErrorDetails(email: string): string {
  const at = email.indexOf('@');
  if (at <= 0) return '***';
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const masked = local.length <= 1 ? '***' : `${local[0]}***`;
  return `${masked}@${domain}`;
}
