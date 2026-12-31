---
id: "CLE-API-ERRCODES-EXCEPT"
title: "에러 코드 — 예외 · 내부 분류 · 은퇴 코드"
type: "convention"
version: 13
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-API-ERRCODES"
ancestors: ["CLE-VISION", "CLE-API", "CLE-API-ERRCODES"]
area: "CLE-API"
content_hash: "08d161e3d0a6294e1cd492f03eacc20d6789e1b0e7499f528c7191688764b8d2"
read_as: "approved_fallback"
task: "CLE-T-2Y7K56"
source_paths: []
mirror_sha256: "ef058fdf023cad4385f7eb5d8e3dc0bf6c99dbecafc97f0c2e72be36070a3fee"
etag: "sha256-b6afedc0ef3110455fd76e310859093edc570123f427679411a6c9b163afa6ae"
---
## 개요

이 문서는 [에러 코드 규약과 카탈로그](CLE-API-ERRCODES.md) 의 하위 문서로 이름 규칙(규칙 1~3)을 따르지 않지만 유지하는 예외 등록 코드, 클라이언트에 나가지 않는 내부 분류 코드의 정규화, 교체한 은퇴 코드를 정한다. 규칙 1~10 은 부모 문서 「규칙」 절이 정한다.

## 3. 예외 등록 코드

이름 규칙(규칙 1~3)을 따르지 않는 기존 코드를 여기에 등록한다. 부정확한 이름이지만 유지하는 활성 코드의 등록부다. 교체·은퇴한 옛 코드는 §5 에 둔다(목적이 다르다). 새 코드는 예외를 선례로 삼지 않는다. 기존 코드를 다시 쓰는 결정은 이름을 정하는 결정이 아니어서 이 등록부에 올리지 않는다. 예를 들어 규칙 6 의 예외(웹훅 인증의 `AUTH_FAILED`), 규칙 6 의 단서(같은 표면 안의 다른 워크스페이스 조건), 뜻이 같아 새 조건이 아닌 재사용이 그렇다.

| 코드 | HTTP | 이름이 부정확한 이유 | 실제 뜻 | 정의 문서 |
|---|---|---|---|---|
| `CAFE24_PRIVATE_APP_ALREADY_CONNECTED` | 409 | `PRIVATE` 토큰이 역사적 흔적이다. 처음 만들 때는 Private 앱 한정이었으나 app_type 과 무관하게 넓어졌다 | 같은 `(workspaceId, mall_id)` 에 Cafe24 통합이 중복된다 | [OAuth 연결과 토큰 갱신 「`CAFE24_PRIVATE_APP_ALREADY_CONNECTED` 이름을 유지한다」](../CLE-INT/CLE-INT-OAUTH.md#cafe24_private_app_already_connected-이름을-유지한다) |
| `CAFE24_PRIVATE_APP_USE_TEST_RUN` · `MAKESHOP_USE_SHOPSTORE_INSTALL` | 400 · 400 | 이름이 거절 조건이 아니라 사용자가 할 일을 적는다(Cafe24 Developers 의 「테스트 실행」, MakeShop 샵스토어 설치). 바꾸면 호환이 깨진다(§2) | 이 통합은 이 요청으로 OAuth 를 시작하지 않는다는 거절이다. Cafe24 코드는 Private 앱의 `oauth/begin` 이 `new` 가 아닌 모드로 오거나, 설치 대기 중인 Private 통합에 재인증(`POST /api/integrations/:id/reauthorize`)을 요청할 때 난다. MakeShop 코드는 본문에 자격 증명을 실은 `oauth/begin` 이 `new` 가 아닌 모드로 올 때 난다 | [OAuth 연결과 토큰 갱신 「`CAFE24_PRIVATE_APP_USE_TEST_RUN`·`MAKESHOP_USE_SHOPSTORE_INSTALL` 이름을 유지한다」](../CLE-INT/CLE-INT-OAUTH.md#cafe24_private_app_use_test_runmakeshop_use_shopstore_install-이름을-유지한다) |
| `CAFE24_PRIVATE_APP_INSTALL_PENDING` | 409 | `PRIVATE_APP` 토큰은 흔적이다. 거절을 가르는 것은 앱 유형이 아니라 설치 대기 행의 주인이다. 이름이 상태 값 `pending_install` 처럼 읽히지만 이 코드는 거절이다. 프론트엔드가 이 코드로 안내 문구를 고르므로 바꾸면 호환이 깨진다(§2) | `oauth/begin`(`new`)이 같은 mall 의 설치 대기 행을 다시 쓰려는데 그 행이 남의 개인 통합이다. `details` 에는 `pendingInstallExpiresAt` 만 싣고 통합 ID 와 App URL 은 싣지 않는다 | [통합 관리 「에러 코드」](../CLE-INT/CLE-INT-MANAGE.md#에러-코드), [OAuth 연결과 토큰 갱신 — 설치 대기 행 재사용 「남의 개인 설치 대기 행은 409 로 거절한다」](../CLE-INT/CLE-INT-OAUTH-PENDING.md#남의-개인-설치-대기-행은-409-로-거절한다) |
| `MAKESHOP_INSTALL_PENDING` | 409 | 설치 엔드포인트 코드(`MAKESHOP_INSTALL_REPLAY` 등)와 같은 `MAKESHOP_INSTALL_` 접두를 쓰지만 설치 엔드포인트가 아니라 `oauth/begin` 이 낸다. 프론트엔드가 이 코드로 안내 문구를 고르므로 바꾸면 호환이 깨진다(§2) | `oauth/begin`(`new`)이 같은 `client_id` 의 설치 대기 행을 다시 쓰려는데 그 행이 남의 개인 통합이다. `details` 는 `CAFE24_PRIVATE_APP_INSTALL_PENDING` 과 같다 | [통합 관리 「에러 코드」](../CLE-INT/CLE-INT-MANAGE.md#에러-코드), [OAuth 연결과 토큰 갱신 「설치 대기 행 재사용의 권한」](../CLE-INT/CLE-INT-OAUTH.md#설치-대기-행-재사용의-권한) |
| `CAFE24_404` · `CAFE24_422` · `CAFE24_4XX` · `CAFE24_5XX` · `MAKESHOP_404` · `MAKESHOP_422` · `MAKESHOP_4XX` · `MAKESHOP_5XX` | 없음 (노드 `output.error.code`) | 이름이 조건의 뜻 대신 HTTP 상태 번호를 적는다(규칙 1). 노드 출력 값이라 워크플로우가 이 값으로 분기할 수 있고 바꾸면 호환이 깨진다(§2) | Cafe24 · MakeShop API 가 2xx 가 아닌 상태로 답했다. `*_404` · `*_422` 는 그 상태이고 `*_5XX` 는 500~599, `*_4XX` 는 그 밖의 4xx 와 리다이렉트를 따른 뒤에도 남은 3xx 다. 401 · 403 · 429 는 API 클라이언트가 먼저 처리해 인증 실패 · 빈도 제한 코드가 된다(§6.22). AI 에이전트 도구 호출에서는 이 코드를 도구 결과에 싣지 않고 `mcpDiagnostics.errors[].code` 와 활동 로그, 통합 `last_error.code` 에 남긴다 | [Cafe24 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-CAFE24.md#에러-코드), [MakeShop 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md#에러-코드) |
| `HTTP_4XX` · `HTTP_5XX` | 없음 (노드 `output.error.code`) | 이름이 조건의 뜻 대신 HTTP 상태 범주를 적는다(규칙 1). `HTTP_4XX` 는 이름과 달리 따라가지 않은 3xx 도 담는다. 노드 출력 값이라 워크플로우가 이 값으로 분기할 수 있고 바꾸면 호환이 깨진다(§2) | HTTP Request 노드가 받은 응답이 2xx 가 아니다. 상태가 500 이상이면 `HTTP_5XX`, 그 밖(3xx · 4xx)은 `HTTP_4XX` 다. 상태 번호는 `output.error.details.statusCode` 에 있다. 같은 실패의 활동 로그와 통합 `last_error.code` 에는 아래 `HTTP_{status}` 가 남는다 | [HTTP Request 노드 — 출력과 에러 「에러 코드」](../CLE-NODE-INT/CLE-NODE-HTTP-OUTPUT.md#에러-코드) |
| `HTTP_{status}` (예: `HTTP_404` · `HTTP_502`) | 없음 (통합 활동 로그 `error.code` · 통합 `last_error.code`) | 이름이 조건의 뜻 대신 HTTP 상태 번호를 적는다(규칙 1). 활동 로그 API(`GET /api/integrations/:id/activity`)와 통합 `last_error.code` 로 클라이언트에 나가고 이미 쌓인 활동 로그 행에도 남아 있다. 바꾸면 옛 행과 새 행의 값이 갈린다(§2) | `integration` 인증의 HTTP Request 노드가 보낸 요청에 서버가 2xx 가 아닌 상태(3xx · 4xx · 5xx)로 답했다. 번호는 응답 상태 그대로다. 같은 실패의 노드 출력 `output.error.code` 는 `HTTP_4XX` · `HTTP_5XX` 다(§6.6) | [HTTP Request 노드 — 실행 로직 「활동 로그」](../CLE-NODE-INT/CLE-NODE-HTTP-EXEC.md#활동-로그) |
| `MCP_HTTPS_REQUIRED` | 200 (연결 테스트 결과 `code`) | 이름은 `https://` 가 아닌 URL 만 말한다. 실제로는 파싱할 수 없는 URL 에도 난다 | MCP 서버 URL 이 https 가 아니거나 파싱할 수 없다. 두 연결 테스트(`POST /api/integrations/:id/test` · `POST /api/integrations/preview-test`)가 이 코드를 돌려준다. 노드 실행의 도구 목록 구성(`buildTools`)에서는 같은 실패가 `MCP_CONNECT_FAILED` 로 남는다 | [MCP 클라이언트 — 에러 처리 「에러 코드」](../CLE-INT/CLE-INT-MCP-ERROR.md#에러-코드), [MCP 클라이언트 — 연결과 URL 검증 「연결 테스트」](../CLE-INT/CLE-INT-MCP-CONN.md#연결-테스트) |
| `invitation_not_found` · `invitation_expired` · `invitation_already_used` · `invitation_email_mismatch` | 404 · 410 · 410 · 400 (순서대로) | `lower_snake_case` 로 표기 규칙을 어긴다. 워크스페이스 초대 흐름 v1 에서 이 형태로 굳었고 프론트엔드(`invitations.ts` 의 `INVITATION_ERROR`)와 백엔드(`workspace-invitations.service.ts`, `auth.service.ts`)가 `code` 값으로 분기한다. 바꾸면 호환이 깨진다(§2) | 초대 토큰 없음·만료·사용됨·이메일 불일치. **초대 API 한정**이다. 초대 빈도 제한은 전역 필터의 대문자 `RATE_LIMITED`(429)다. 2026-11-20 에 발행처가 없던 소문자 `rate_limited` 를 이 행에서 뺐다([에러 코드 규약과 카탈로그 「발행처가 없는 등재 코드를 코드별로 정리했다」](CLE-API-ERRCODES.md#발행처가-없는-등재-코드를-코드별로-정리했다)). 2026-09-25 에 발행처가 없던 `forbidden` 을 이 행에서 뺐다(`code: 'forbidden'` 0건). 초대 권한 부족은 `RolesGuard` 의 `ADMIN_REQUIRED` 다. 소유자가 아닌 요청자의 관리자 역할 초대 거부는 서비스 계층이 내는 대문자 `OWNER_REQUIRED`(§6.2)라 이 예외에 들지 않는다. | [워크스페이스와 멤버](../CLE-ACCT/CLE-ACCT-WS.md#초대-에러-코드) 의 초대 에러 코드 |
| `workspace_type_mismatch` · `already_a_member` · `invitation_already_pending` · `invitation_already_accepted` | 403 · 409 · 409 · 409 | `lower_snake_case`. 위 초대 토큰 코드와 같은 모듈(`workspace-invitations.service.ts`)의 초대 발급·재발송 흐름 코드다. 프론트엔드는 `code` 로 분기하지 않고 `message` 만 보이지만 정규화하면 같은 모듈의 다른 소문자 코드와 대소문자가 섞이고 호환 이득이 0이라 소문자를 유지한다(2026-06-28 결정) | non-team 워크스페이스에 초대 / 이미 멤버 / 같은 이메일의 대기 초대 경합(partial UNIQUE) / 이미 수락된 초대의 재발송·취소. **초대 발급·재발송·취소 API 한정**이다. 직접 추가 경로의 대문자 코드와 같은 뜻의 **별개 코드**다(§6.12) | [워크스페이스와 멤버](../CLE-ACCT/CLE-ACCT-WS.md#초대-에러-코드) 의 초대 에러 코드 |
| `workspace_not_found` · `user_not_found` · `admin_required` | 404 · 404 · 403 | `lower_snake_case`. 위 두 행과 같은 초대 모듈이 조회·RBAC 단계에서 발행한다. 모듈 안 소문자 일관성을 위해 유지한다(등록부 완전성 차원의 등재) | 워크스페이스 없음 / 대상 사용자 없음 / 관리자 미만 권한. 2026-09-25 이후 `admin_required` 는 HTTP 로 나가지 않는다. 초대 라우트가 `RolesGuard` 의 `@Roles('admin')` 를 먼저 거쳐 `ADMIN_REQUIRED` 가 나기 때문이다. 서비스 계층의 `admin_required` 는 가드가 빠졌을 때만 닿는 두 번째 방어선이다. **초대 모듈 한정**이고 직접 추가·관리 경로의 `WORKSPACE_NOT_FOUND`·`USER_NOT_FOUND`(§6.4)와 별개 코드다 | [계정과 워크스페이스 데이터 흐름 — 워크스페이스 데이터와 흐름 「초대 발급」](../CLE-ACCT/CLE-ACCT-DATA-WS.md#초대-발급). 세 코드는 도메인 문서에 적혀 있지 않아 이 행이 유일한 등재다 |
| `invalid_state` · `token_exchange_failed` · `email_required` · `server_error` (OAuth 콜백 `?error=`) | 없음 (302 리다이렉트) | `lower_snake_case`. 봉투의 `error.code` 가 아니라 로그인 OAuth 콜백이 `{frontend_url}/callback?error=<값>` 으로 보내는 **URL query 값**이다. v1 에서 굳었고 콜백 페이지가 이 값으로 분기한다(§2) | 소셜 로그인 콜백 실패 사유(state 불일치 / 코드 교환 실패 / 이메일 미제공 / 서버 에러 · 연결할 계정을 정하지 못함). 연결할 계정을 정하지 못한 경우는 이메일이 대소문자만 다른 기존 계정 여럿과 맞고 대소문자까지 같은 계정이 없을 때다([가입과 로그인 — 가입 · 재설정 · 이메일 변경 「이메일 비교 규칙」](../CLE-ACCT/CLE-ACCT-SIGNIN-SIGNUP.md#이메일-비교-규칙)). 새 값을 두지 않고 `server_error` 를 쓴다. **로그인 OAuth 콜백 URL 한정**이다. 통합 OAuth 콜백의 실패 사유는 봉투에 실리지 않고 팝업 HTML 과 `last_error` 로 남는다. `invalid_state` 는 §6.4 의 봉투 코드 `INVALID_STATE`(422, 상태 전이 불가)와 대소문자만 같고 뜻이 다른 별개 값이다 | [가입과 로그인 — 로그인과 소셜 로그인 「에러 처리」](../CLE-ACCT/CLE-ACCT-SIGNIN-LOGIN.md#에러-처리) |
| `WORKER_HEARTBEAT_TIMEOUT` | 없음 (HTTP 무관. 엔진 수준 `error.code`, 실행 `failed`) | "HEARTBEAT" 는 워커가 주기적으로 보내는 별도 heartbeat 채널을 암시하지만 그런 채널은 만들지 않는다. 처음에는 부팅 때 30분 넘게 멈춘 `running` 실행을 실패 처리했다. 2026-07-04 에 부팅 경로는 rehydration 재구동(`recoverStuckExecutions`, 이 코드를 쓰지 않음)으로 바꾸고 이 코드는 BullMQ stalled 재배달(`maxStalledCount=1`)을 다 쓸 때 `finalizeStalledExhausted` 가 내도록 뜻을 다시 정의했다. 코드와 여러 문서가 값으로 참조하므로 바꾸면 호환이 깨진다(§2) | 활성 세그먼트 워커의 최종 실패로 실행이 `failed` 가 된다 | [장애 복구와 안전 종료](../CLE-EXEC/CLE-EXEC-RECOVERY.md) |
| `AbortError` | 없음 (HTTP 무관. 노드 실행의 `error.code`, 노드 실행 `cancelled`) | PascalCase 다. 우리가 정한 코드가 아니라 웹 표준 `AbortSignal` 의 `DOMException.name` 을 그대로 옮긴 값이다. fetch 는 이 이름으로 던진다. DB 드라이버는 쿼리 취소 코드(PostgreSQL `57014` · MySQL `ER_QUERY_INTERRUPTED`)로 끝나고 Database Query 노드가 이 이름의 에러로 바꾼다. Anthropic · OpenAI SDK 는 `name` 이 `'Error'` 인 `APIUserAbortError` 를 던지고 AI 노드가 이를 메시지 `LLM call was aborted` 로 고정한 이 이름의 에러로 감싼다. 정규화하면 엔진 분류 키(`error.name === 'AbortError'`)와 `code` 가 갈라진다. 여러 핸들러와 테스트가 값으로 참조한다(§2) | 노드의 외부 I/O 가 노드 취소 신호(`context.abortSignal`)로 중단돼 노드 실행이 `cancelled` 가 된다. 엔진은 이 값을 노드 실행의 `error.code` 에 남기고 `output.error` 는 쓰지 않는다. 엔진의 `ExecutionCancelledError`(DB 관측 취소 가드)는 같은 상태로 끝나지만 `code` 를 싣지 않는 별개 신호다. ForEach · Map · Parallel 이 실패한 회차 · 병렬 분기를 결과에 담을 때도 `name` 이 `AbortError` 인 에러는 이 값이다([Logic 노드 공통](../CLE-NODE-LOGIC/CLE-NODE-LOGIC-COMMON.md#반복-결과-출력-구조)) | [노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md), [노드 취소 「취소 에러 분류」](../CLE-EXEC/CLE-EXEC-CANCEL.md#취소-에러-분류) |
| `SOP_TOOL_AUTH_FAILED` · `SOP_TOOL_BINDING_INVALID` · `SOP_TOOL_CALL_INVALID` | 없음 (처리 넘김 출력 `detail.code` · 추적 이벤트 `tool_call`) | 이름과 맡는 범위가 다르다(규칙 1). `AUTH_FAILED` 는 401 · 403 밖의 `auth` 분류도 받는다. `BINDING_INVALID` 는 쓸 수 없는 조합, 없는 operation, 부르는 상대와 맞지 않는 인자(MCP 도구 · 워크플로우 파라미터)에도 난다. `CALL_INVALID` 는 쓰기 계약에 실행 키가 없을 때만 난다. 받는 쪽은 분류로 반응을 고르므로 이름만 고치려고 바꾸지 않는다(규칙 5) | 실행기의 `auth` 분류 코드다. 뜻은 §6.27 표에 있고 `AUTH_FAILED` 의 원인은 `sourceCode` 로 가른다 | [SOP 도구 실행기 「실행기 코드」](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드), [SOP 에이전트 노드 — 실행 「도구 실행기 코드 이름은 분류 이름을 따르고 바꾸지 않는다」](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#도구-실행기-코드-이름은-분류-이름을-따르고-바꾸지-않는다) |
| `tool_call_budget_exceeded` | 없음 (AI 에이전트의 LLM 도구 결과 `error`) | `lower_snake_case` 로 표기 규칙을 어긴다. 이 값으로 분기하는 클라이언트가 없어 바꿔서 얻는 것이 없다(규칙 5) | 남은 도구 호출 한도를 넘어 그 도구 호출을 실행하지 않았다 | [AI 에이전트 노드 — 실행 로직](../CLE-NODE-AI/CLE-NODE-AGENT-EXEC.md#단일-턴) |

## 4. 내부 분류 코드의 정규화

이 절의 코드는 §1 적용 범위 밖이다. 클라이언트에 나가지 않는 구현 내부 이름이므로 명명 위반 예외가 아니다.

이 절에는 서로 독립한 정규화 파이프라인 둘이 있다. 둘 다 "내부 분류 문자열을 발행 직전에 public 코드로 정규화한다" 는 형태는 같다. 그러나 정규화 함수도 목적지 필드도 다르므로 한쪽 표를 다른 쪽의 근거로 읽지 않는다.

| 절 | 파이프라인 | 정규화 함수 | 목적지 필드 |
|---|---|---|---|
| §4.1 | Code 노드 핸들러 내부 분류 | `LEGACY_TO_NORMALIZED` | 노드 `output.error.code` |
| §4.2 | 수동 트리거·웹훅 트리거 파라미터 검증 사유 | `toTriggerParameterErrorDetails` | 에러 응답 봉투의 `error.details[].code` |

### 4.1 Code 노드 내부 분류 → 노드 `output.error.code`

`classifyCodeNodeError` 가 내는 분류 문자열은 노드의 `output.error.code` 로 바로 나가지 않는다. `LEGACY_TO_NORMALIZED` 표가 발행 직전에 public 코드로 바꾼다(`code.handler.ts`). 그래서 노드 출력 계약에 영향이 없고 디버깅용으로 `output.error.details.legacyCode` 에만 남는다. 정식 public 코드는 가운데 열이다. 내부 이름을 더 정확하게 바꾸는 것은 클라이언트에 보이지 않으므로 안전하다.

| 내부 분류 코드 | 정규화한 public 코드 (노드 `output.error.code`) | 뜻 | 정의 문서 |
|---|---|---|---|
| `EXECUTION_TIMEOUT` | `CODE_TIMEOUT` | Code 노드 스크립트의 wall-clock 타임아웃 | [Code 노드](../CLE-NODE-DATA/CLE-NODE-CODE.md) |
| `EXECUTION_MEMORY_EXCEEDED` | `CODE_MEMORY_LIMIT` | isolate 메모리 하드 리밋 초과 (기본 128MB, `CODE_NODE_MEMORY_LIMIT_MB` 로 조정. isolated-vm 강제 종료) | [Code 노드](../CLE-NODE-DATA/CLE-NODE-CODE.md) |
| `CODE_RUNTIME_ERROR` | `CODE_EXECUTION_FAILED` | 그 밖의 사용자 코드 런타임 throw | [Code 노드](../CLE-NODE-DATA/CLE-NODE-CODE.md) |

**층 주의: 같은 이름 `EXECUTION_TIMEOUT`.** 이 표의 `EXECUTION_TIMEOUT` 은 Code 노드 핸들러 내부 분류 층 한정이고 노드 출력으로는 `CODE_TIMEOUT` 이 된다. 이와 별개로 엔진 수준의 EIA `execution.failed.error.code` 에는 같은 이름 `EXECUTION_TIMEOUT` 이 나온다(§6.5, [EIA 알림 웹훅](../CLE-IX/CLE-EIA-NOTIFY.md)). 그 엔진 수준 코드는 `LEGACY_TO_NORMALIZED` 관할이 아니다. 엔진 수준 누적 실행 시간 초과는 또 다른 코드 `EXECUTION_TIME_LIMIT_EXCEEDED` 다.

### 4.2 트리거 파라미터 검증 사유 → 봉투 `error.details[].code`

수동 트리거 파라미터 스키마 검증(`resolveTriggerParameters`)이 내는 내부 사유 문자열이다. `output.error.code` 가 아니라 에러 응답 봉투의 `error.details[].code` 로 정규화해 나가며 정규화 함수는 `toTriggerParameterErrorDetails`(`trigger-parameter.types.ts`)다.

| 내부 사유 | 정규화한 항목 코드 (`error.details[].code`) | 뜻 | 정의 문서 |
|---|---|---|---|
| `missing_required` | `MISSING_REQUIRED_FIELD` | `required: true` 파라미터 값 누락 | [수동 트리거 노드 「실행할 때의 검증」](../CLE-NODE-TRIG/CLE-NODE-MANUAL.md#실행할-때의-검증) |
| `coerce_failed` | `TYPE_COERCION_FAILED` | 선언한 타입으로 바꿀 수 없음 | [수동 트리거 노드 「실행할 때의 검증」](../CLE-NODE-TRIG/CLE-NODE-MANUAL.md#실행할-때의-검증) |
| `invalid_schema` | `INVALID_SCHEMA` | 파라미터 스키마 구조 위반 | [수동 트리거 노드 「실행할 때의 검증」](../CLE-NODE-TRIG/CLE-NODE-MANUAL.md#실행할-때의-검증) |
| `masked_value_resubmitted` | `MASKED_VALUE_RESUBMITTED` | 마스킹 마커가 그대로 다시 제출됨 | [응답 자격 증명 마스킹](CLE-API-EGRESS.md) |

**최상위 봉투 코드는 진입점이 정한다.** 이 표는 `details[]` 항목 코드만 다룬다. 같은 사유가 수동 트리거 세 경로에서는 `INVALID_TRIGGER_PARAMETERS`, 웹훅 진입점에서는 `INVALID_WEBHOOK_PAYLOAD` 로 감싸진다([수동 트리거 노드](../CLE-NODE-TRIG/CLE-NODE-MANUAL.md), [웹훅](../CLE-TRIG/CLE-TRIG-WEBHOOK.md)).

## 5. 은퇴 코드

§2 는 이름 바꾸기를 호환성 파괴로 규정한다. 그래도 아래 코드는 흡수 조건을 충족해 교체했다. 옛 코드는 더 이상 발행하지 않고(코드베이스에서 완전히 제거) 이름 바꾸기 배경을 추적하는 이력으로만 남긴다.

- **"제거" 는 에러 코드로 내보내지 않는다는 뜻이다.** 같은 문자열이 다른 층(감사 사유값, 엔진 내부 분류 등)에 계속 살아 있을 수 있고 그런 잔존은 각 행의 비고에 적는다. 머리말에 일반화해 적으면 그 사실이 없는 행까지 매번 다시 확인하게 된다.
- 교체가 1:1 이 아닐 수 있다. 옛 코드 하나가 조건별로 여러 코드로 갈리면 대체 코드 칸에 조건을 함께 적는다.

**흡수 조건은 두 등급이다.** 어느 등급으로 들어왔는지 각 행의 비고에 적는다.

| 등급 | 조건 | 근거의 성격 |
|---|---|---|
| **A. 영향 부재 확인** | 소비자가 자사 클라이언트뿐이고(프론트엔드가 옛 코드와 새 코드를 모두 매핑) 외부 client 코드에 분기로 노출된 적이 없다. 문서 목록에만 노출된 코드는 새 코드로 맞춘다 | 배제 |
| **B. 잔여 위험 인수** | 저장소 밖 호출자를 원리적으로 배제할 수 없는 표면(워크스페이스 JWT 로 부를 수 있는 내부 REST 등)이지만 관측 가능한 범위(자사 프론트엔드 코드와 저장소 전수 grep)에서 분기 지점이 발견되지 않았고 남는 위험을 명시적으로 인수했다 | 미발견과 인수 |

- **현재 B 등급 행은 2건이다**: `INVALID_INPUT` → `INVALID_TRIGGER_PARAMETERS`(2026-08-22, `#1193`)와 `INVALID_PASSWORD` → `PASSWORD_REQUIRED`·`PASSWORD_INVALID`(2026-09-02). 개수를 세어 두는 자리이고 새 B 행을 더하는 사람은 이 숫자도 함께 고친다.
- **B 는 A 를 완화한 것이 아니라 별개 등급이다.** A 는 "영향이 없다" 를, B 는 "영향을 관측하지 못했다" 를 주장한다. 뒤의 것은 반증될 수 있으므로 사용자 결정이 필요하고 그 결정 사실을 행에 남긴다. B 행이 늘면 §2 의 안정성 보장이 실제로 약해지므로 B 는 예외로 세어야 하고 관행으로 굳히지 않는다.

| 옛 코드 | 대체 코드 | HTTP | 변경 | 비고 |
|---|---|---|---|---|
| `LLM_CONFIG_NOT_FOUND` | `MODEL_CONFIG_DEFAULT_MISSING` | 400 | 모델 설정 통합 작업 | id 를 지정하지 않았을 때 워크스페이스 기본 설정이 없는 경로. `resolveConfig`(chat/LLM) 전용이다. id 로 찾지 못한 경우(404)는 `MODEL_CONFIG_NOT_FOUND` 로 따로 나눴다. `resolveEmbedding` 의 워크스페이스 기본값 부재도 `MODEL_CONFIG_NOT_FOUND`(404)를 유지한다(리소스 부재, 사용자 결정 2026-06-12). 근거는 Rationale 의 모델 설정 코드 분리 항목 |
| `LLM_CONFIG_INVALID` | `MODEL_CONFIG_INVALID` | 400 | 모델 설정 통합 작업 | 접두어를 `MODEL_CONFIG_*` 로 맞췄다(LLMConfig 를 ModelConfig 로 1급 통합). 뜻과 상태 코드는 그대로다 |
| `INVALID_INPUT` | `INVALID_TRIGGER_PARAMETERS` | 400 | #1193 | **[등급 B, 잔여 위험 인수]** 수동 재실행(`POST /executions/:id/re-run`)의 `inputOverride` 검증 실패 봉투. 같은 검증을 쓰는 자매 두 경로(주 실행·저장)는 처음부터 `INVALID_TRIGGER_PARAMETERS` 였고 이 경로만 달랐던 어긋남을 맞췄다. **이 표에서 위험 등급이 가장 높다.** 근거는 등급 B 정의대로 관측 범위의 미발견이다(프론트엔드 `rerun-modal.tsx` 는 `RERUN_*` 넷만 매핑하고 이 코드는 일반 fallback, 나머지 노출은 사용자 가이드 두 곳). 잔여 위험을 명시 인수한 첫 사례(사용자 결정 2026-08-22)이므로 "공개 API 도 이름 바꾸기가 안전하다" 로 일반화하지 않는다 |
| `WORKSPACE_REQUIRED` | `WORKSPACE_ID_REQUIRED` | 400 | #566 | 채팅 채널 `rotate-bot-token` 컨트롤러의 인라인 코드(`401`)를 공용 `@WorkspaceId()` 데코레이터 코드(`400`)로 맞췄다(상태 코드도 401 에서 400 으로 바로잡음). 사용자 문서 목록에만 노출됐고 client 하드코딩 분기가 없어 호환 영향은 0이다. 2026-08-08 에 이 엔드포인트에 `@Roles('editor')` 가 붙은 뒤로는 워크스페이스 문맥이 없으면 전역 가드 `RolesGuard` 가 먼저 돌아 `403 FORBIDDEN` 으로 거부한다. 그래서 대체 코드 `400 WORKSPACE_ID_REQUIRED` 도 이 엔드포인트에서는 나지 않는다(§6.15, 2026-11-12 정정). 경위는 [채팅 채널](../CLE-CHAT/CLE-CHAT-CORE.md) 의 「R-CC-18 rotate-bot-token 의 워크스페이스 검증은 공용 데코레이터로 한다」 Rationale 에 있다 |
| `INVALID_PASSWORD` | **조건별 두 코드**: `PASSWORD_REQUIRED`(비밀번호 미설정, OAuth 전용 계정) · `PASSWORD_INVALID`(현재 비밀번호 불일치) | 401 | 비밀번호 변경 코드 분리 작업 | **[등급 B, 잔여 위험 인수]** `POST /users/me/change-password` 가 두 조건에 같은 코드를 던지던 것을 형제 흐름(`verifyPasswordForUser`)과 같은 두 코드로 갈랐다. 새 코드는 만들지 않았다. 새로 만드는 안(`PASSWORD_NOT_SET`)은 비슷한 이름을 넷으로 늘리고 그 이름이 이미 `login_history.failure_reason` 감사값이라 같은 이름 충돌을 다시 만든다. 내부 REST 라 저장소 밖 호출자를 배제할 수 없어 등급 B 다(프론트엔드 분기 0건은 부재가 아니라 미발견). 사용자 결정 2026-09-02. **문자열은 남는다**: `INVALID_PASSWORD` 는 로그인 실패(`AuthService.login`)의 `login_history.failure_reason` 감사값으로 계속 기록된다. 감사값 정리는 `login_history` enum 변경을 동반하는 별개 작업이다([계정과 워크스페이스 데이터 흐름 — 사용자 · 인증 엔티티](../CLE-ACCT/CLE-ACCT-DATA-MODEL.md#loginhistory)) |

## Rationale

### 왜 예외 등록부인가

완벽한 이름을 소급해 강제하면 호환을 깨는 이름 바꾸기가 쏟아진다. 부정확하지만 안정적인 기존 코드는 "예외 등록과 정의 명확화" 로 흡수하고 규율은 새 코드에만 적용해 일관성을 점점 높인다.

### 예외 등록 근거에 "모듈 안 일관성 보존" 도 들어가는 이유

§2 의 호환 우려가 없는 코드라도 이미 소문자로 굳은 모듈의 일부라면 일부만 `UPPER_SNAKE_CASE` 로 바꾸는 것이 모듈 안에 대소문자를 섞어 국소 일관성을 해친다. 이런 코드는 정규화의 가독성 이득(0)보다 모듈 일관성 이득이 커서 §5 가 아니라 §3 으로 흡수한다(워크스페이스 초대 모듈, 2026-06-28 결정). 즉 §3 흡수 조건은 "이름 바꾸기가 호환을 깬다" 와 "이름 바꾸기가 모듈 일관성을 해친다" 의 합집합이다.

### 은퇴 코드의 진입 기준이 "client 코드 분기 없음" 인 이유

§5 의 기준은 "외부 노출 여부" 가 아니라 "외부 client 코드에 옛 코드로 분기하는 지점이 있었는가" 다. 사용자 문서 목록에만 나온 코드는 client 가 그 문자열로 분기하지 않으므로 교체의 호환 영향이 0이고 문서만 맞추면 된다. client 에 하드코딩 분기가 있었다면 §2 가 적용돼 새 코드나 정식 마이그레이션을 거친다(`WORKSPACE_REQUIRED` 가 이 기준의 첫 적용이다).

### 그 이분법에 없던 세 번째 상태를 등급 B 로 적었다

결정일: 2026-08-22

위 기준은 "분기 0 을 확인" 과 "하드코딩 분기 있음" 두 갈래만 다룬다. 워크스페이스 JWT 로 부를 수 있는 내부 REST 는 저장소 밖 호출자를 배제할 수 없어 어느 쪽으로도 판정되지 않고 "찾지 못했다" 만 관측된다. `INVALID_INPUT` 통일이 그 첫 사례라 등급을 A 와 B 로 갈랐다. 갈래가 없으면 근거를 부풀려 A 로 적거나(원칙이 실제보다 강해진다) 위험이 없는데도 정식 마이그레이션을 강제하는 수밖에 없다. 등급을 나누면 각 행이 자기 근거의 강도를 드러낸다.

### 재실행 경로의 코드를 `INVALID_INPUT` 에서 옮긴 경위

결정일: 2026-08-22

옛 카탈로그는 "`RERUN_` prefix 를 붙이지 않고 이름 안정성상 유지한다" 고 적었다. 그 문장이 기각한 것은 `RERUN_INVALID_INPUT` 으로의 개명이었지 세 경로 통일이 아니었다. 통일 결정으로 이름 바꾸기 자체가 뒤집혔다(§5). 재실행은 2026-08-20 에 파라미터 검증 헬퍼의 세 번째 소비처가 됐다. 그전에는 내부 사유를 `errors` 키로 던져 필터가 읽지 못했고 필드별 내역이 응답에 실리지 않았다. `MASKED_VALUE_RESUBMITTED` 를 더하면서 배선을 함께 고쳤다.

### 모델 설정 코드 분리: `MODEL_CONFIG_NOT_FOUND`(404)와 `MODEL_CONFIG_DEFAULT_MISSING`(400)

옛 코드 하나가 "지정한 설정 없음"(404)과 "워크스페이스 기본값 미설정"(400)을 함께 담아 같은 코드가 두 상태를 가졌다. id 경로는 `MODEL_CONFIG_NOT_FOUND`(404, 존재 누설 방지)로 한정하고 기본값 미설정은 설정을 안내하는 `MODEL_CONFIG_DEFAULT_MISSING`(400)으로 나눴다. `resolveEmbedding` 의 기본값 부재는 "설정 미완료 안내" 가 아니라 "이 자원을 지금 해석할 수 없음" 이 더 정확해 404 를 유지한다. 설정 안내(400)는 chat/LLM 기본값 경로(`resolveConfig`)에서만 낸다(사용자 결정 2026-06-12).

### HTTP Request 노드의 활동 로그 코드 `HTTP_{status}` 를 등록했다

결정일: 2026-11-14

NERV Task `CLE-T-6G3084` 다. `integration` 인증의 HTTP Request 노드는 활동 로그에 상태 번호별 코드를 남겨 왔지만 카탈로그에 없었다(규칙 8). 이름이 규칙 1 을 어기므로 이 등록부에 올렸다.

- 값을 `HTTP_4XX` · `HTTP_5XX` 로 바꾸지 않았다. 동작이 바뀌고 이미 쌓인 활동 로그 행과 값이 갈린다. [HTTP Request 노드 — 실행 로직](../CLE-NODE-INT/CLE-NODE-HTTP-EXEC.md) 도 활동 로그는 상태 코드별로, 노드 출력은 범주별로 나눠 적는다.
- `CAFE24_404` 행과 같은 근거다. 다만 노드 출력이 아니라 통합 활동 로그와 `last_error` 에만 나간다.
- §6.6 에는 이 행을 가리키는 설명만 두었다.

### 소셜 로그인 콜백 행에 계정을 정하지 못한 경우를 더했다

결정일: 2026-11-14

NERV Task `CLE-T-NFNMZG` 다. 2026-11-05 에 소셜 로그인 콜백은 연결할 계정을 정하지 못하면 `server_error` 로 보내기로 했다(NERV Task `CLE-T-SFWX84`). 새 `error=` 값을 만들지 않았으므로 이 행의 값 목록은 그대로 두고 뜻 열에 그 경우를 더했다. 정의 문서는 그 표가 있는 로그인 문서의 「에러 처리」 절로 바꿨다. 새 값을 두지 않은 근거는 [가입과 로그인 — 가입 · 재설정 · 이메일 변경 Rationale 「대소문자만 다른 기존 계정은 대소문자까지 같은 계정만 쓰고 나머지는 모호로 거부한다」](../CLE-ACCT/CLE-ACCT-SIGNIN-SIGNUP.md#대소문자만-다른-기존-계정은-대소문자까지-같은-계정만-쓰고-나머지는-모호로-거부한다) 에 있다.

### HTTP Request 노드의 `HTTP_4XX` · `HTTP_5XX` 를 등록했다

결정일: 2026-11-14

NERV Task `CLE-T-43KCNP` 다. 사람이 따라가지 않은 3xx 를 계속 `HTTP_4XX` 로 내기로 정했다([HTTP Request 노드 — 출력과 에러 「3xx 와 리다이렉트 한도 초과의 코드를 바꾸지 않는다」](../CLE-NODE-INT/CLE-NODE-HTTP-OUTPUT.md#3xx-와-리다이렉트-한도-초과의-코드를-바꾸지-않는다)). 이름은 4xx 만 말하는데 3xx 도 담는다는 것이 문서에 드러나서 이 등록부에 올렸다.

- `CAFE24_4XX` · `CAFE24_5XX` 행과 같은 근거다. 이름이 조건의 뜻 대신 상태 범주를 적고, 노드 출력 값이라 바꾸면 워크플로우 분기가 깨진다.
- `HTTP_5XX` 는 3xx 와 상관없지만 같은 이름 꼴이고 같은 이유로 유지하는 코드라 한 행에 두었다. 이날 전에는 두 코드 모두 이 등록부에 없었다.
- 3xx 를 `HTTP_4XX` 에 담는 결정 자체는 [워크플로우 실행](CLE-API-ERRCODES-EXEC.md) §6.6 과 그 Rationale 에 적었다. 이 행은 이름이 부정확하다는 사실만 다룬다.

### `AbortError` 행을 구현 사실에 맞췄다

결정일: 2026-11-19

NERV Task `CLE-T-GZRYQ3` 다. 옛 행은 fetch · SDK · DB 드라이버가 모두 이 이름으로 던진다고 적었다. 실제로 이 이름으로 던지는 것은 fetch 뿐이다. DB 드라이버는 쿼리 취소 코드로 끝나고 Anthropic · OpenAI SDK 의 `APIUserAbortError` 는 `name` 이 `'Error'` 라 엔진의 이름 판정을 비껴간다. 그래서 Database Query 노드와 AI 노드가 이 이름으로 바꿔 던진다([노드 취소 「노드 핸들러 의무」](../CLE-EXEC/CLE-EXEC-CANCEL.md#노드-핸들러-의무)). 값과 이름을 유지하는 근거는 그대로다. 기록 위치도 노드 출력이 아니라 노드 실행의 `error.code` 로 적었다. 노드 취소는 에러 포트로 가지 않아 `output.error` 가 없다.

### `MCP_HTTPS_REQUIRED` 행을 줄였다

결정일: 2026-11-20

NERV Task `CLE-T-DDN3MS` 가 MCP 서버의 주소 차단을 새 코드 `MCP_HOST_BLOCKED` 로 갈랐다. `MCP_HTTPS_REQUIRED` 에는 https 위반과 파싱할 수 없는 URL 만 남는다. 이름이 파싱 실패를 담지 못하므로 행은 남기고 이유와 뜻만 줄였다.

- `MCP_HOST_BLOCKED` 는 이 등록부에 올리지 않는다. 이름이 조건의 뜻을 적고(규칙 1) `MCP_` 도메인 접두를 쓰며(규칙 3) `DB_HOST_BLOCKED` · `EMAIL_HOST_BLOCKED` 와 같은 꼴이라 이름 규칙을 따른다. 카탈로그 행은 [통합 노드 · MCP](CLE-API-ERRCODES-INTNODE.md) §6.23 에 있다.
- 코드를 가른 근거와 파싱 실패용 새 코드를 두지 않은 이유는 [MCP 클라이언트 — 연결과 URL 검증](../CLE-INT/CLE-INT-MCP-CONN.md) Rationale 「주소 차단을 `MCP_HOST_BLOCKED` 로 가른다 (2026-11-20)」 에 있다.

### SOP 도구 실행기 코드 세 개를 등록했다

결정일: 2026-12-18

NERV Task `CLE-T-60X6AS` 다. 세 이름을 그대로 두는 결정은 [SOP 에이전트 노드 — 실행](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#도구-실행기-코드-이름은-분류-이름을-따르고-바꾸지-않는다) 이 했고 카탈로그에 올릴 때 이 등록부에도 올리라고 적었다(규칙 7). 실행기 코드를 §6.27 에 올리면서 함께 등록했다. 나머지 `SOP_TOOL_*` 는 이름이 조건을 적거나(규칙 1) 분류 이름 그대로 그 분류의 나머지를 받아 올리지 않았다.
