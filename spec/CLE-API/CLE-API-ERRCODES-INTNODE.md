---
id: "CLE-API-ERRCODES-INTNODE"
title: "에러 코드 카탈로그 — 통합 노드 · MCP"
type: "convention"
version: 16
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-API-ERRCODES"
ancestors: ["CLE-VISION", "CLE-API", "CLE-API-ERRCODES"]
area: "CLE-API"
content_hash: "f3615bc8a43d3fe604ae0214a14b6488c8783d12cc3bce4ff617c734bbc55ca4"
read_as: "approved_fallback"
task: "CLE-T-BHBXYK"
source_paths: []
mirror_sha256: "957883cbb00668323f1f3a9eff31fa8969c0837f76dcff6efe8572b929517d2d"
etag: "sha256-c42027e8a3a1bbfbe2c48ffc172fba02a9b7647686dc3ff1010178d8102620bb"
---
## 개요

이 문서는 [에러 코드 규약과 카탈로그](CLE-API-ERRCODES.md) 의 하위 문서로 카탈로그 가운데 통합 노드 · 통합 연결 테스트 · AI 에이전트 도구 호출 코드(§6.22)와 MCP 클라이언트 코드(§6.23)를 정한다.

## 6.22 통합 노드 (도메인 문서 참조)

통합을 쓰는 노드, 통합 연결 테스트, AI 에이전트의 Cafe24 · MakeShop 도구 호출, 통합 operation 실행 층이 내는 코드다. 네 표면 모두 HTTP 응답 봉투가 아니다. 이 가운데 `INTEGRATION_*` 코드 셋은 MCP [도구 목록 조회](../CLE-INT/CLE-INT-MCP-CONN.md#도구-목록-조회)의 400 에러 봉투로도 나간다.

- **노드**: 에러 포트의 `output.error.code` 다([노드 에러 처리 정책](../CLE-NODE/CLE-NODE-ERROR.md)).
- **연결 테스트**: `POST /api/integrations/:id/test` 와 `POST /api/integrations/preview-test` 는 실패해도 200 과 `{ success: false, code, message }` 로 답한다. 이 `code` 는 노드 코드와 따로 정한 이름이다. 이름과 뜻이 노드 코드와 같은 것은 사설망 차단 셋(`HTTP_BLOCKED` · `DB_HOST_BLOCKED` · `EMAIL_HOST_BLOCKED`, §6.6)뿐이다. `DB_CONNECT_FAILED` · `HTTP_CONNECT_FAILED` 는 노드의 `DB_CONNECTION_ERROR` · `HTTP_TRANSPORT_FAILED` 와 이름만 비슷하다. MCP 연결 테스트의 주소 차단 `MCP_HOST_BLOCKED`(§6.23)는 사설망 차단 셋과 이름이 짝이지만 AI 에이전트 노드 실행에서는 `MCP_CONNECT_FAILED` 로 모인다.
- **도구 결과**: Cafe24 · MakeShop 도구는 호출 전에 거절하거나 호출 중 예외가 나면 도구 결과 content 의 `error.code` 에 코드를 싣는다. API 가 2xx 가 아닌 상태로 답하면 content 에는 `status` 와 `response` 만 싣고 코드는 `mcpDiagnostics.errors[].code` 와 활동 로그에 남긴다.
- **실행 층 결과**: 통합 operation 실행 층([통합 노드 공통 — 통합 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md))이 실패 결과의 `code` 에 싣는다. 실행 층으로 보내는 노드(HTTP Request · Cafe24 · MakeShop · Send Email)는 이 `code` 를 출력에 그대로 옮긴다. 노드가 쓰지 않는 호출 옵션에서만 나는 `HTTP_ORIGIN_MISMATCH` 는 이 표면에만 있다.

활동 로그에 실패로 남은 코드는 통합의 `last_error.code` 에도 들어간다. HTTP · Database · Email 노드의 고유 코드는 §6.6, `CAFE24_INVALID_MALL_ID` · `MAKESHOP_INVALID_SHOP_UID` 는 §6.21, 외부 MCP 서버의 코드는 §6.23 에 있다.

| 코드 | HTTP | 설명 | 정의 문서 |
|------|--------|------|-----------|
| `CAFE24_404` · `CAFE24_422` · `CAFE24_4XX` · `CAFE24_5XX` | 없음 (노드 `output.error.code`) · 없음 (도구 `mcpDiagnostics.errors[].code`) | Cafe24 API 가 2xx 가 아닌 상태로 답함. 상태별 분류와 이름의 경위는 §3. `details` 에 `statusCode` · `mallId` · `resource` · `operation` 을, 응답에 있으면 `cafe24ErrorCode` · `cafe24Message` 도 싣는다. 서버 본문은 `output.response` 에 둔다 | [Cafe24 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-CAFE24.md#에러-코드) |
| `MAKESHOP_404` · `MAKESHOP_422` · `MAKESHOP_4XX` · `MAKESHOP_5XX` | 없음 (노드 `output.error.code`) · 없음 (도구 `mcpDiagnostics.errors[].code`) | MakeShop API 가 2xx 가 아닌 상태로 답함. 상태별 분류와 이름의 경위는 §3. `details` 에 `statusCode` · `shopUid` · `resource` · `operation` 을, 응답에 있으면 `makeshopErrorCode` · `makeshopMessage` 도 싣는다. 서버 본문은 `output.response` 에 둔다 | [MakeShop 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md#에러-코드) |
| `CAFE24_AUTH_FAILED` | 없음 (노드 `output.error.code`) · 200 (연결 테스트 결과 `code`) · 없음 (도구 결과 `error.code`) | 노드 · 도구: 403 이거나, 토큰을 갱신하고 다시 보낸 요청도 401 이거나, 토큰 갱신이 401 · 403 으로 거절되거나 400 `invalid_grant` 로 실패함. 통합은 `error` 가 되고 사유는 403 에 권한 범위 부족 신호가 있으면 `insufficient_scope`, 그 밖은 `auth_failed` 다. 연결 테스트: 토큰 갱신이 401 · 403 으로 거절되거나 400 `invalid_grant` 로 실패하거나, 토큰을 갱신하고 다시 보낸 요청도 401 임. 두 경우 모두 통합은 `error(auth_failed)` 가 된다. 400 `invalid_grant` 는 갱신 응답이 400 이고 본문 JSON 의 `error` 값이 `invalid_grant` 인 경우다. 401 · 403 과 갱신의 400 `invalid_grant` 를 뺀 상태는 `CAFE24_API_ERROR` 다 | [Cafe24 노드 「인증 실패 처리」](../CLE-NODE-INT/CLE-NODE-CAFE24.md#인증-실패-처리), [서비스별 인증 방식과 자격 증명 「Cafe24」](../CLE-INT/CLE-INT-AUTH.md#cafe24) |
| `MAKESHOP_AUTH_FAILED` | 없음 (노드 `output.error.code`) · 200 (연결 테스트 결과 `code`) · 없음 (도구 결과 `error.code`) | 노드 · 도구: 403 이거나, 토큰을 갱신하고 다시 보낸 요청도 401 이거나, 토큰 갱신이 401 · 403 으로 거절되거나 400 `invalid_grant` 로 실패함. 통합은 `error(auth_failed)` 가 된다. 연결 테스트: 첫 요청이나 다시 보낸 요청이 403 이거나, 토큰 갱신이 401 · 403 으로 거절되거나 400 `invalid_grant` 로 실패하거나, 토큰을 갱신하고 다시 보낸 요청도 401 임. 갱신의 인증 실패와 다시 보낸 요청의 401 만 통합 상태를 바꾼다. 그래서 같은 403 에 노드는 통합을 `error(auth_failed)` 로 낮추고 연결 테스트는 낮추지 않는다. 이름은 두 경로가 같은 API 클라이언트를 써서 같다([통합 관리 「연결 테스트」](../CLE-INT/CLE-INT-MANAGE.md#연결-테스트)). 401 · 403 과 갱신의 400 `invalid_grant` 를 뺀 상태는 `MAKESHOP_API_ERROR` 다 | [MakeShop 노드 「인증 실패 처리」](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md#인증-실패-처리), [서비스별 인증 방식과 자격 증명 「MakeShop」](../CLE-INT/CLE-INT-AUTH.md#makeshop), [통합 관리 「연결 테스트」](../CLE-INT/CLE-INT-MANAGE.md#연결-테스트) |
| `CAFE24_TRANSPORT_FAILED` · `MAKESHOP_TRANSPORT_FAILED` | 없음 (노드 `output.error.code`) · 200 (연결 테스트 결과 `code`) · 없음 (도구 결과 `error.code`) | 요청이 응답을 받지 못함(DNS · 연결 · 타임아웃). 노드는 API 호출 중 분류되지 않은 예외도 이 코드로 내고 `meta.statusCode` 는 0 이다. 노드는 토큰 갱신 요청이 인증 실패(401 · 403 · 400 `invalid_grant`) 밖 상태로 실패할 때도 이 코드를 낸다. 이 실패는 연속 전송 실패 횟수에 세지 않는다 | [Cafe24 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-CAFE24.md#에러-코드), [MakeShop 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md#에러-코드) |
| `CAFE24_RATE_LIMITED` · `MAKESHOP_RATE_LIMITED` | 없음 (노드 `output.error.code`) · 없음 (도구 결과 `error.code`) | 429 를 받고 재시도를 다 씀. 노드는 `details` 에 `retries` · `lastRetryAfterSec` 를 싣는다. 설치 엔드포인트의 `*_INSTALL_RATE_LIMITED`(§6.21)와 다른 코드다 | [Cafe24 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-CAFE24.md#에러-코드), [MakeShop 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md#에러-코드) |
| `CAFE24_UNKNOWN_OPERATION` · `MAKESHOP_UNKNOWN_OPERATION` | 없음 (노드 `output.error.code`) · 없음 (도구 결과 `error.code`) | `operation` 이 메타데이터에 없음. 도구는 도구 이름의 operation 이 그 통합의 도구 목록에 없을 때 낸다 | [Cafe24 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-CAFE24.md#에러-코드), [MakeShop 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md#에러-코드) |
| `CAFE24_MISSING_FIELDS` · `MAKESHOP_MISSING_FIELDS` | 없음 (노드 `output.error.code`) · 없음 (도구 결과 `error.code`) | 필수 필드가 비었거나 조건부 필수 제약을 어김. MakeShop 도구는 경로의 자리표시자가 채워지지 않아도 이 코드를 낸다 | [Cafe24 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-CAFE24.md#에러-코드), [MakeShop 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md#에러-코드) |
| `MAKESHOP_INVALID_PAGINATION` | 없음 (노드 `output.error.code`) | 외부 호출 전에 `pagination` 이 페이지네이션 변환 규칙을 어긴 것을 거름 | [MakeShop 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md#에러-코드) |
| `INTEGRATION_TYPE_MISMATCH` · `INTEGRATION_NOT_CONNECTED` | 없음 (노드 `output.error.code`) · 없음 (도구 결과 `error.code`) · 400 (MCP 도구 목록 조회) | 참조한 통합의 서비스 유형이 노드와 다름 / 통합 상태가 `connected` 가 아님. [도구 목록 조회](../CLE-INT/CLE-INT-MCP-CONN.md#도구-목록-조회)는 MCP 가 아닌 통합과 연결됨이 아닌 통합을 이 코드로 거절한다 | [통합 노드 공통 「공통 에러 코드」](../CLE-NODE-INT/CLE-NODE-INT-COMMON.md#공통-에러-코드) |
| `INTEGRATION_INCOMPLETE` | 없음 (노드 `output.error.code`) · 200 (연결 테스트 결과 `code`) | 자격 증명에 서비스별 필수 필드가 없음. SOP 의 [웹훅 발송](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MSG.md#요청-만들기)은 `url` 이 `http` · `https` 가 아니거나 기본 헤더 · 서명 헤더를 헤더로 쓸 수 없을 때도 내고 웹훅 연결 테스트도 같다(본문이 있어야 아는 `Content-Length` 불일치는 뺀다). SOP 의 [MCP 호출](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MCP.md#실패-분류)은 기본 헤더나 인증 헤더를 헤더로 쓸 수 없을 때도 낸다. 연결 테스트는 설치 대기(`pending_install`) 통합에도 이 코드를 돌려준다 | [통합 노드 공통 「공통 에러 코드」](../CLE-NODE-INT/CLE-NODE-INT-COMMON.md#공통-에러-코드), [통합 관리 「연결 테스트」](../CLE-INT/CLE-INT-MANAGE.md#연결-테스트) |
| `INTEGRATION_CALL_FAILED` | 없음 (노드 `output.error.code`) · 없음 (도구 결과 `error.code`) | 분류되지 않은 그 밖의 실패. `IntegrationError` 가 아닌 예외의 기본 코드다 | [통합 노드 공통 「공통 에러 코드」](../CLE-NODE-INT/CLE-NODE-INT-COMMON.md#공통-에러-코드) |
| `INTEGRATION_SERVICE_UNAVAILABLE` | 없음 (노드 `output.error.code`) | 통합 서비스가 주입되지 않았거나 현재 워크스페이스가 없음(배포 구성 에러) | [통합 노드 공통 「공통 에러 코드」](../CLE-NODE-INT/CLE-NODE-INT-COMMON.md#공통-에러-코드) |
| `INTEGRATION_AUTH_UNSUPPORTED` | 없음 (노드 `output.error.code`) · 200 (연결 테스트 결과 `code`) | HTTP 통합의 인증 방식을 지원하지 않음 | [서비스별 인증 방식과 자격 증명 「HTTP/REST」](../CLE-INT/CLE-INT-AUTH.md#httprest) |
| `HTTP_ORIGIN_MISMATCH` | 없음 (실행 층 결과 `code`) | 실행 층의 HTTP 호출이 `baseUrlOnly` 인데 이은 URL 의 origin 이 연결 `base_url` 의 origin 과 다르거나 연결에 `base_url` 이 없어 보내지 않음(`requestSent: false`). `baseUrlOnly` 는 SOP 도구 실행기의 HTTP 바인딩만 쓰므로 노드 출력에는 나오지 않는다. 통합이 붙어 있으면 활동 로그와 통합의 `last_error.code` 에 남는다. `HTTP_BLOCKED`(§6.6)는 사설망 · 리다이렉트 차단 판정에 쓰고 이 코드는 연결 범위를 벗어난 구성 문제에 쓴다 | [통합 operation 실행 층 「결과와 에러」](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-RESULT.md#결과와-에러), [통합 노드 에러 「공통 에러 코드」](../CLE-NODE-INT/CLE-NODE-INT-COMMON-ERROR.md#공통-에러-코드) |
| `INTEGRATION_CREDENTIALS_UNREADABLE` | 200 (연결 테스트 결과 `code`) · 400 (MCP 도구 목록 조회) | 저장된 자격 증명을 지금 키로 복호화하지 못함. 다시 연결해야 한다 | [통합 관리 「연결 테스트」](../CLE-INT/CLE-INT-MANAGE.md#연결-테스트) |
| `HTTP_AUTH_FAILED` · `HTTP_SERVER_ERROR` · `HTTP_CONNECT_FAILED` | 200 (연결 테스트 결과 `code`) | HTTP 통합 연결 테스트가 401 · 403 을 받음 / 5xx 를 받음 / `base_url` 이 URL 이 아니거나 사용자 정보가 들어 있거나 연결 · 타임아웃으로 실패함. 웹훅 통합 연결 테스트도 연결 · 타임아웃 실패에 `HTTP_CONNECT_FAILED` 를 낸다. 노드의 `HTTP_*`(§6.6)와 다른 이름이다 | [서비스별 인증 방식과 자격 증명 「HTTP/REST」](../CLE-INT/CLE-INT-AUTH.md#httprest) · [「Webhook」](../CLE-INT/CLE-INT-AUTH.md#webhook-outbound) |
| `DB_AUTH_FAILED` · `DB_CONNECT_FAILED` | 200 (연결 테스트 결과 `code`) | Database 통합 연결 테스트가 인증 거부를 받음 / 그 밖의 이유로 연결하지 못함. 노드의 `DB_CONNECTION_ERROR`(§6.6)와 다른 이름이다 | [서비스별 인증 방식과 자격 증명 「Database」](../CLE-INT/CLE-INT-AUTH.md#database) |
| `EMAIL_CONNECT_FAILED` | 200 (연결 테스트 결과 `code`) | SMTP 통합 연결 테스트가 서버에 연결하거나 인증하지 못함 | [서비스별 인증 방식과 자격 증명 「Email (SMTP)」](../CLE-INT/CLE-INT-AUTH.md#email-smtp) |
| `CAFE24_INSUFFICIENT_SCOPE` | 200 (연결 테스트 결과 `code`) | Cafe24 연결 테스트가 403 을 받음(권한 범위 부족 · 앱 미설치). 통합 상태는 바꾸지 않는다. 노드는 같은 403 을 `CAFE24_AUTH_FAILED` 로 낸다(§6.21 표 아래) | [서비스별 인증 방식과 자격 증명 「Cafe24」](../CLE-INT/CLE-INT-AUTH.md#cafe24) |
| `CAFE24_API_ERROR` · `MAKESHOP_API_ERROR` | 200 (연결 테스트 결과 `code`) | 인증 실패가 아닌 응답 실패다. Cafe24 · MakeShop 연결 테스트가 2xx 가 아닌 상태 가운데 401 · 403 을 뺀 나머지(429 · 5xx · 404 등)를 받음. 401 을 받아 보낸 토큰 갱신 요청이 인증 실패(401 · 403 · 400 `invalid_grant`) 밖 상태(5xx · 429 · 다른 400 등)로 실패해도 이 코드다. 노드에서는 같은 갱신 실패가 분류되지 않은 예외라 `*_TRANSPORT_FAILED` 다. 도구 호출에서 나는 경우는 `*_CALL_FAILED` 행에 적는다. 첫 요청이면 토큰을 갱신하지 않는다. 토큰을 갱신하고 다시 보낸 요청이면 더 시도하지 않는다. 통합 상태는 바꾸지 않는다. 받은 상태는 `message` 에 싣는다. 노드는 같은 응답을 `CAFE24_5XX` · `CAFE24_RATE_LIMITED` 같은 노드 코드로 낸다 | [서비스별 인증 방식과 자격 증명 「Cafe24」](../CLE-INT/CLE-INT-AUTH.md#cafe24), [서비스별 인증 방식과 자격 증명 「MakeShop」](../CLE-INT/CLE-INT-AUTH.md#makeshop) |
| `CAFE24_MCP_TOOL_NAME_INVALID` · `MAKESHOP_MCP_TOOL_NAME_INVALID` | 없음 (도구 결과 `error.code`) | LLM 이 부른 도구 이름에서 서버 id 나 operation 을 읽지 못함 | [Cafe24 노드 「AI 에이전트 노출」](../CLE-NODE-INT/CLE-NODE-CAFE24.md#ai-에이전트-노출), [MakeShop 노드 「AI 에이전트 노출」](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md#ai-에이전트-노출) |
| `CAFE24_MCP_NO_SESSION` · `MAKESHOP_MCP_NO_SESSION` | 없음 (도구 결과 `error.code`) | 이 실행에서 도구 목록을 만들지 않았는데 도구가 불림 | [Cafe24 노드 「AI 에이전트 노출」](../CLE-NODE-INT/CLE-NODE-CAFE24.md#ai-에이전트-노출), [MakeShop 노드 「AI 에이전트 노출」](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md#ai-에이전트-노출) |
| `CAFE24_MCP_INTEGRATION_UNKNOWN` · `MAKESHOP_MCP_INTEGRATION_UNKNOWN` | 없음 (도구 결과 `error.code`) | 도구 이름의 서버 id 에 맞는 통합이 이 실행의 도구 목록에 없음 | [Cafe24 노드 「AI 에이전트 노출」](../CLE-NODE-INT/CLE-NODE-CAFE24.md#ai-에이전트-노출), [MakeShop 노드 「AI 에이전트 노출」](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md#ai-에이전트-노출) |
| `CAFE24_MCP_TOOL_ARGS_INVALID` · `MAKESHOP_MCP_TOOL_ARGS_INVALID` | 없음 (도구 결과 `error.code`) | 도구 인자가 JSON 으로 해석되지 않음 | [Cafe24 노드 「AI 에이전트 노출」](../CLE-NODE-INT/CLE-NODE-CAFE24.md#ai-에이전트-노출), [MakeShop 노드 「AI 에이전트 노출」](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md#ai-에이전트-노출) |
| `CAFE24_CALL_FAILED` · `MAKESHOP_CALL_FAILED` | 없음 (도구 결과 `error.code`) | 도구 호출 중 인증 · 한도 · 전송 실패 밖의 API 클라이언트 예외(불완전한 자격 증명, `IntegrationError`, 분류되지 않은 예외). 도구 경로에서만 쓴다. 토큰 갱신이 인증 실패 밖 상태로 실패해도 이 코드다(갱신 큐를 거치면 `CAFE24_TRANSPORT_FAILED` · `MAKESHOP_TRANSPORT_FAILED`) | [통합 operation 실행 층 — 결과와 에러 「도구 경로 규칙」](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-RESULT.md#도구-경로-규칙), [Cafe24 노드 「AI 에이전트 노출」](../CLE-NODE-INT/CLE-NODE-CAFE24.md#ai-에이전트-노출), [MakeShop 노드 「AI 에이전트 노출」](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md#ai-에이전트-노출) |

- **경로 자리표시자 접두는 코드가 아니다(규칙 9).** Cafe24 · MakeShop 노드는 operation 경로의 자리표시자가 채워지지 않으면 메시지가 `CAFE24_UNRESOLVED_PATH_PARAM: …` · `MAKESHOP_UNRESOLVED_PATH_PARAM: …` 로 시작하는 에러를 던진다. 출력 코드는 `INTEGRATION_CALL_FAILED` 다. 이 접두로 분기하지 않는다(규칙 4). 메시지 전체는 [Cafe24 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-CAFE24.md#에러-코드) · [MakeShop 노드 「에러 코드」](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md#에러-코드) 에 있다.
- **429 재전송을 끈 호출도 `CAFE24_RATE_LIMITED` 다(규칙 9).** 실행 층 호출자는 429 재전송을 끄는 옵션(`rateLimitRetry: 'off'`, Cafe24 만)을 넘길 수 있다. 지금은 SOP 도구 실행기의 Cafe24 쓰기 호출만 넘긴다. 그 호출은 첫 429 에서 `CAFE24_RATE_LIMITED` 로 끝난다([통합 노드 공통 — 통합 operation 실행 층 「다시 보내기」](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-RESULT.md#다시-보내기), 아래 Rationale 「재전송을 끈 429 도 `CAFE24_RATE_LIMITED` 다」).

## 6.23 MCP 클라이언트 (도메인 문서 참조)

외부 MCP 서버 통합이 내는 코드다. 표면은 다섯이다. 연결 테스트 결과의 `code`(200, §6.22 머리말), [도구 목록 조회](../CLE-INT/CLE-INT-MCP-CONN.md#도구-목록-조회)의 400 · 502 에러 봉투, AI 에이전트 노드의 `mcpDiagnostics.errors[].code`, 도구 결과, SOP 도구 실행기가 쓰는 [실행 층의 결과](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MCP.md#실패-분류)다. 실행 층의 코드는 활동 로그의 `error.code` 와 도구 결과의 `sourceCode` 에 실린다. 외부 MCP 도구 결과는 content 에 `{ error: <코드>, message }` 를 싣는다. Cafe24 · MakeShop 도구의 `error.code` 객체와 형태가 다르다. 도구 호출(`tools/call`)의 `MCP_TOOL_ERROR` · `MCP_CALL_FAILED` · `MCP_AUTH_FAILED` · `MCP_TIMEOUT` 은 활동 로그와 통합의 `last_error.code` 에도 남는다. 메타 도구의 실패는 활동 로그에 남기지 않는다.

| 코드 | HTTP | 설명 | 정의 문서 |
|------|--------|------|-----------|
| `MCP_CONNECT_FAILED` | 200 (연결 테스트 결과 `code`) · 502 (도구 목록 조회) · 없음 (`mcpDiagnostics.errors[].code`, 실행 층 결과 `code`) | 연결 · TLS · DNS 실패나 `initialize` 실패. AI 에이전트 노드가 도구 목록을 만들 때는 통합이 `connected` 가 아니거나 `MCP_HTTPS_REQUIRED` · `MCP_HOST_BLOCKED` 에 해당하는 실패, `initialize` 응답의 [읽기 한도](../CLE-INT/CLE-INT-MCP-CONN.md#응답-읽기-한도) 초과도 이 코드로 남는다 | [MCP 클라이언트 — 에러 처리 「에러 코드」](../CLE-INT/CLE-INT-MCP-ERROR.md#에러-코드), [MCP 클라이언트 — 연결과 URL 검증 「연결 테스트」](../CLE-INT/CLE-INT-MCP-CONN.md#연결-테스트) |
| `MCP_LIST_FAILED` | 200 (연결 테스트 결과 `code`) · 502 (도구 목록 조회) · 없음 (`mcpDiagnostics.errors[].code`, 실행 층 결과 `code`) | `tools/list` 등 목록 RPC 실패. AI 에이전트 노드에서는 응답이 읽기 한도를 넘은 것도 이 코드다 | [MCP 클라이언트 — 에러 처리 「에러 코드」](../CLE-INT/CLE-INT-MCP-ERROR.md#에러-코드) |
| `MCP_CALL_FAILED` | 없음 (도구 결과 `error`) · 없음 (실행 층 결과 `code`) | `tools/call` 이나 메타 도구(`resources/read` · `prompts/get` · `resources/list` · `prompts/list`) 호출 실패. AI 에이전트 노드에서는 응답이 읽기 한도를 넘은 것도 이 코드다 | [MCP 클라이언트 — 에러 처리 「에러 코드」](../CLE-INT/CLE-INT-MCP-ERROR.md#에러-코드) |
| `MCP_TOOL_ERROR` | 없음 (도구 결과 `error`) · 없음 (실행 층 결과 `code`) | `tools/call` 응답이 `isError: true` 임. AI 에이전트의 도구 결과에는 서버 content 를 함께 싣고 실행 층은 싣지 않는다 | [MCP 클라이언트 — 에러 처리 「에러 코드」](../CLE-INT/CLE-INT-MCP-ERROR.md#에러-코드) |
| `MCP_TIMEOUT` | 200 (연결 테스트 결과 `code`) · 502 (도구 목록 조회) · 없음 (도구 결과 `error`) · 없음 (실행 층 결과 `code`) | 연결 · 목록 · 호출 단계가 시간 안에 끝나지 않음 | [MCP 클라이언트 — 에러 처리 「에러 코드」](../CLE-INT/CLE-INT-MCP-ERROR.md#에러-코드) |
| `MCP_AUTH_FAILED` | 200 (연결 테스트 결과 `code`) · 400 (도구 목록 조회) · 없음 (도구 결과 `error`) · 없음 (실행 층 결과 `code`) | 자격 증명이 없거나 형식이 틀림, 또는 401 · 403. 도구 호출에서 나면 통합이 `error(auth_failed)` 가 된다. 실행 층은 401 · 403 에만 쓰고 도구를 부르기 전의 연결 · 목록 조회에서 나도 같다 | [MCP 클라이언트 — 에러 처리 「에러 코드」](../CLE-INT/CLE-INT-MCP-ERROR.md#에러-코드), [MCP 클라이언트 — 에러 처리 「인증 실패 상태 전환」](../CLE-INT/CLE-INT-MCP-ERROR.md#인증-실패-상태-전환) |
| `MCP_HTTPS_REQUIRED` | 200 (연결 테스트 결과 `code`) · 400 (도구 목록 조회) · 없음 (실행 층 결과 `code`) | URL 이 `https://` 가 아니거나 파싱되지 않음. 이름의 경위는 §3 | [MCP 클라이언트 — 에러 처리 「에러 코드」](../CLE-INT/CLE-INT-MCP-ERROR.md#에러-코드), [MCP 클라이언트 — 연결과 URL 검증 「연결 테스트」](../CLE-INT/CLE-INT-MCP-CONN.md#연결-테스트) |
| `MCP_HOST_BLOCKED` | 200 (연결 테스트 결과 `code`) · 400 (도구 목록 조회) · 없음 (실행 층 결과 `code`) | 호스트가 사설 · loopback · 메타데이터 주소이거나 그런 주소로 풀림(SSRF 차단). 리터럴 판정 · 연결 직전 해석 주소 검사 · 연결 시점 판정이 낸다. `message` 에는 호스트 이름만 싣는다 | [MCP 클라이언트 — 에러 처리 「에러 코드」](../CLE-INT/CLE-INT-MCP-ERROR.md#에러-코드), [MCP 클라이언트 — 연결과 URL 검증 「자격 증명과 URL 검증」](../CLE-INT/CLE-INT-MCP-CONN.md#자격-증명과-url-검증) |
| `MCP_UNKNOWN_TOOL` | 없음 (도구 결과 `error`) · 없음 (실행 층 결과 `code`) | 실행에 활성 세션이 없거나 세션이 노출하지 않은 도구를 LLM 이 부름. 실행 층은 서버의 도구 목록에 바인딩의 도구가 없을 때 낸다 | [MCP 클라이언트 — 에러 처리 「에러 코드」](../CLE-INT/CLE-INT-MCP-ERROR.md#에러-코드) |
| `MCP_TOOL_CHANGED` | 없음 (실행 층 결과 `code`) | 서버의 지금 도구 규격이 바인딩의 인자를 받지 않거나 태스크로만 부르는 도구임. 도구를 부르지 않는다(`requestSent: false`) | [통합 operation 실행 층 — MCP 대상 「인자 대조」](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MCP.md#인자-대조) |
| `INVALID_TOOL_ARGUMENTS` | 없음 (도구 결과 `error`) · 없음 (실행 층 결과 `code`) | 도구 이름 형식이 틀림, 인자가 JSON 객체가 아님, 또는 메타 도구 인자에 `uri` · `name` 이 없음. 실행 층에서는 인자가 바인딩의 규격 사본과 맞지 않음. 호출하지 않고 돌려준다. prefix 가 없는 이유는 §1 | [MCP 클라이언트 — 에러 처리 「에러 코드」](../CLE-INT/CLE-INT-MCP-ERROR.md#에러-코드) |
| `MCP_RESPONSE_TOO_LARGE` | 없음 (도구 결과 `error`) | 도구 결과 content 가 크기 상한을 넘음. 호출은 성공했고 결과 대신 `originalSizeBytes` 와 `previewBase64` 를 싣는다 | [MCP 클라이언트 — 에러 처리 「에러 코드」](../CLE-INT/CLE-INT-MCP-ERROR.md#에러-코드) |
| `MCP_READ_LIMIT_EXCEEDED` | 200 (연결 테스트 결과 `code`) · 502 (도구 목록 조회) · 없음 (실행 층 결과 `code`) | 응답이 읽기 한도를 넘어 읽다가 끊음. AI 에이전트 노드는 위의 단계별 코드를 쓴다 | [MCP 클라이언트 — 에러 처리 「에러 코드」](../CLE-INT/CLE-INT-MCP-ERROR.md#에러-코드) |

## Rationale

### Cafe24 · MakeShop 연결 테스트의 401 · 403 밖 실패에 `*_API_ERROR` 를 새로 만들었다

결정일: 2026-11-06

NERV Task `CLE-T-H9FQHR` 이다. Cafe24 · MakeShop 연결 테스트는 첫 요청이 401 · 403 이 아닌 상태로 실패해도 401 처럼 토큰을 갱신하고 다시 보냈다. 다시 보낸 요청이 5xx · 429 로 실패하면 `*_AUTH_FAILED` 로 답해 서버 장애나 호출 제한을 인증 실패로 안내했다. 정의는 [서비스별 인증 방식과 자격 증명](../CLE-INT/CLE-INT-AUTH.md#연결-테스트는-401-만-토큰-문제로-본다) 에 있다.

- **401 · 403 이 아닌 상태는 새 코드로 낸다.** 인증 실패가 아닌 새 조건이라 새 코드를 만들었다(규칙 6). 사용자가 할 일이 상태와 관계없이 «잠시 뒤 다시 시도하거나 상점 쪽 상태를 확인» 으로 같아서 코드를 하나로 묶고 받은 상태는 `message` 에 싣는다.
- `*_TRANSPORT_FAILED` 를 쓰는 안은 기각했다. 그 코드는 응답을 받지 못한 실패다. 응답을 받은 실패까지 담으면 뜻이 갈린다.
- 노드의 `*_RATE_LIMITED` 를 429 에 쓰는 안도 기각했다. 그 코드는 429 재시도를 다 썼다는 뜻인데 연결 테스트는 429 를 다시 시도하지 않는다. §6.21 표 아래 「빈도 제한 코드는 세 부류다」 의 구분도 흐려진다.
- 노드처럼 `*_5XX` · `*_4XX` 로 상태를 나누는 안도 기각했다. 상태 번호 이름은 §3 예외라 새 코드의 선례가 아니다(규칙 7).
- HTTP 통합 연결 테스트처럼 401 · 403 이 아닌 4xx 를 성공으로 보는 안도 기각했다. HTTP 통합은 사용자가 정한 주소를 부르므로 4xx 응답도 서버가 살아 있다는 신호다. Cafe24 · MakeShop 연결 테스트는 정해진 진단 주소를 부르므로 4xx 도 실패다.
- 토큰 갱신 요청 자체가 401 · 403 이 아닌 상태로 실패한 경우도 처음에는 `*_TRANSPORT_FAILED` 로 답했다. 응답을 받은 실패라 위에서 `*_TRANSPORT_FAILED` 를 기각한 근거와 어긋나 2026-11-28 에 `*_API_ERROR` 로 옮겼다(NERV Task `CLE-T-DJGSBR`). 같은 날 갱신의 400 `invalid_grant` 는 인증 실패로 보기로 사람이 정했다(NERV Task `CLE-T-S0BJBV`, 질문 30 의 답 A). 그래서 이 경우는 연결 테스트 · 노드 · 도구 모두 `*_AUTH_FAILED` 다. 근거와 기각한 대안은 [서비스별 인증 방식과 자격 증명 — Cafe24 · MakeShop 「토큰 갱신의 400 `invalid_grant` 는 인증 실패로 본다」](../CLE-INT/CLE-INT-AUTH-COMMERCE.md#토큰-갱신의-400-invalid_grant-는-인증-실패로-본다) 에 있다.
- 2026-12-04 에 실행 층의 429 처리를 정하면서 연결 테스트의 429 도 다시 보았고 그대로 두었다([아래 절](#재전송을-끈-429-도-cafe24_rate_limited-다)).

### 통합 · MCP · Background Runs 코드를 도메인 참조 절 6.21~6.24 로 등재했다

결정일: 2026-11-05

NERV Task `CLE-T-5BZ3M2` 다. 통합 관리 · OAuth, 통합 노드, MCP 클라이언트, Background Runs REST 가 내는 코드는 도메인 문서에만 있고 이 카탈로그에 행이 없었다(규칙 8). 2026-11-05 에 사람이 구조와 이름을 정했다.

- **§6.1~6.20 은 그대로 두고 §6.21~6.24 를 더했다.** 6.21 과 6.22 를 한 절로 합치는 안, §6 번호를 다시 매기는 안, 도구 결과 코드와 콜백 코드의 등재를 미루는 안은 기각했다. 번호를 다시 매기면 절 앵커와 링크가 깨진다. 코드 주석도 절 제목을 인용한다. 6.21 의 코드는 REST 응답 · 설치 진입점 응답 · 콜백 기록으로 나가고 6.22 의 코드는 노드 출력 · 연결 테스트 결과 · 도구 결과로 나간다. 나가는 곳이 달라 절을 나눴다. 도구 결과 코드와 콜백 코드는 이미 발행 중이라 등재를 미루면 규칙 8 위반이 그대로 남는다.
- **이름은 모두 유지하고 이름이 부정확한 코드를 §3 에 올렸다.** `MCP_HTTPS_REQUIRED` 를 지금 나누는 안, `CAFE24_PRIVATE_APP_INSTALL_PENDING` · `MAKESHOP_INSTALL_PENDING` 의 이름을 지금 바꾸는 안, 상태 번호 코드를 §3 에서 빼는 안은 기각했다. 이름 바꾸기는 규칙 5 에 따라 호환을 깨는 변경이다. 상태 번호 코드를 §3 에서 빼면 규칙 1 에 맞지 않는 이름이 예외 표시 없이 남는다. 그러면 새 코드가 그 이름을 선례로 삼을 수 있다. `MCP_HTTPS_REQUIRED` 를 나누는 일은 코드 변경이라 NERV Task `CLE-T-DDN3MS` 로 넘겼고 2026-11-20 에 나눴다([아래 절](#mcp-주소-차단-코드-mcp_host_blocked-를-등재했다)).

### MCP 주소 차단 코드 `MCP_HOST_BLOCKED` 를 등재했다

결정일: 2026-11-20

NERV Task `CLE-T-DDN3MS` 가 MCP 서버의 주소 차단(리터럴 판정 · 연결 직전 해석 주소 검사 · 연결 시점 판정)을 `MCP_HTTPS_REQUIRED` 에서 새 코드 `MCP_HOST_BLOCKED` 로 갈랐다. 2026-11-05 에 미룬 일을 2026-11-20 에 사람이 정했다.

- 연결 테스트 응답의 `code` 값이 바뀌는 변경이다. 규칙 5 의 이름 바꾸기가 아니라 새 조건에 새 코드를 낸 것이다. `MCP_HTTPS_REQUIRED` 는 https 위반과 파싱할 수 없는 URL 에 그대로 쓴다.
- 이름은 `DB_HOST_BLOCKED` · `EMAIL_HOST_BLOCKED` 와 짝이다. 이름 규칙을 따르므로 §3 에 올리지 않는다.
- AI 에이전트 노드 실행의 도구 목록 구성은 전처럼 `MCP_CONNECT_FAILED` 로 모은다. 그래서 `mcpDiagnostics.errors[].code` 에는 이 코드가 나오지 않는다.
- 결정의 근거와 기각한 대안(파싱 실패용 `MCP_URL_INVALID`)은 [MCP 클라이언트 — 연결과 URL 검증](../CLE-INT/CLE-INT-MCP-CONN.md) Rationale 「주소 차단을 `MCP_HOST_BLOCKED` 로 가른다 (2026-11-20)」 에 있다.

### 재전송을 끈 429 도 `CAFE24_RATE_LIMITED` 다

결정일: 2026-12-04

NERV Task `CLE-T-86SBWH` 다. 실행 층을 부르는 쪽이 429 재전송을 끌 수 있게 됐다(`rateLimitRetry: 'off'`, [통합 노드 공통 — 통합 operation 실행 층 「다시 보내기」](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-RESULT.md#다시-보내기)). 이 옵션을 넘긴 Cafe24 호출은 기다리거나 다시 보내지 않고 첫 429 에서 실패로 끝난다. 그 실패에도 `CAFE24_RATE_LIMITED` 를 쓴다.

- **새 코드로 얻는 것이 없다.** 이 옵션을 넘기는 곳은 SOP 도구 실행기의 Cafe24 쓰기 호출이다. 실행기는 그 429 를 실패의 `status` 로 가른다([SOP 도구 실행기 「상태 코드가 있는 실패」](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#상태-코드가-있는-실패)). 코드를 나눠도 실행기의 판정은 바뀌지 않는다.
- **이 코드를 «호출자가 허용한 재시도(0번 포함)를 다 쓰고 429 로 끝났다» 로 읽는다.** 노드는 이 옵션을 넘기지 않는다. 그래서 노드 출력에서 이 코드의 뜻은 그대로다.
- **규칙 6 의 새 조건으로 보지 않는다.** [에러 코드 규약 「규칙」](CLE-API-ERRCODES.md#규칙) 6 은 의미가 갈리거나 새 조건이 생기면 새 코드를 만들게 한다. 이 실패의 조건은 기존 코드와 같다. Cafe24 가 429 로 거절했고 실행 층이 더 보내지 않고 실패로 끝냈다. 몇 번 다시 보낼지는 호출자가 고르는 값이라 조건을 가르지 않는다. 그래서 규칙 6 의 사람이 받아들인 예외 목록에 올리지 않는다.
- **연결 테스트의 429 결정은 바꾸지 않는다.** [「Cafe24 · MakeShop 연결 테스트의 401 · 403 밖 실패에 `*_API_ERROR` 를 새로 만들었다」](#cafe24--makeshop-연결-테스트의-401--403-밖-실패에-_api_error-를-새로-만들었다) 는 연결 테스트가 429 를 다시 시도하지 않는다는 이유로 노드의 `*_RATE_LIMITED` 를 쓰지 않았다. 재시도 0번을 이 코드에 담으면 그 이유가 약해 보일 수 있다. 그래도 연결 테스트는 실행 층 호출이 아니고 재시도 횟수를 고르는 호출자가 없다. 그래서 연결 테스트의 429 는 그대로 `*_API_ERROR` 다.
- 기각한 안: 재전송을 끈 429 에 새 코드(예: `CAFE24_RATE_LIMITED_NO_RETRY`)를 둔다. 카탈로그와 노드 출력의 분기만 늘고 SOP 실행기의 판정에는 쓰이지 않는다.

### `HTTP_ORIGIN_MISMATCH` 를 등재했다

결정일: 2026-12-05

NERV Task `CLE-T-MBCGZ6` 에서 실행 층의 HTTP 전송 경로가 이 코드를 내기 시작해 §6.22 에 올렸다. 등재 전에는 표 아래에 「아직 발행하지 않는다」 고 적어 두었다. 새 코드를 만든 이유와 `HTTP_BLOCKED` 를 다시 쓰는 안을 기각한 이유는 [통합 operation 실행 층 「origin 이탈에는 새 코드를 둔다」](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#origin-이탈에는-새-코드를-둔다) 에 있다.

