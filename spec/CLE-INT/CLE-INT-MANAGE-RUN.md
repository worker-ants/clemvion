---
id: "CLE-INT-MANAGE-RUN"
title: "통합 관리 — 사용처 · 연결 테스트 · 실행 연동"
type: "design"
version: 12
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-INT-MANAGE"
ancestors: ["CLE-VISION", "CLE-INT", "CLE-INT-MANAGE"]
area: "CLE-INT"
content_hash: "87da72cc0f2a2f685d13393cc3b2bc4aa24f628d96d5806b10df9aca138e5378"
read_as: "approved_fallback"
task: "CLE-T-J2CN91"
source_paths: []
mirror_sha256: "bc9b50d1535e186f25a443699718202c371a2f21c6c1dfbf421bc56e09993c34"
etag: "sha256-25e14594d338704c206b69e8ea09fd39664fb4275aa18308d8e73a6274e70f50"
---
## 개요

이 문서는 [통합 관리](CLE-INT-MANAGE.md) 의 하위 문서로 사용처 추적과 삭제 차단, 연결 테스트 세 경로, 노드 실행 · 워크플로우 에디터와의 연동, 통합 감사 로그를 정한다. 노드가 개인 통합을 쓸 수 있는지는 [통합 관리 — 개인 통합 사용 판정](CLE-INT-MANAGE-USE.md#개인-통합-사용-판정), 에러 코드 표는 [통합 관리 — API 와 에러 코드](CLE-INT-MANAGE-API.md#에러-코드) 가 정한다.

## 사용처 추적과 삭제 차단

`GET /api/integrations/:id/usages` 는 모든 워크플로우의 `Node.config` 를 JSONB 로 조회해 세 참조 경로의 합집합을 돌려준다. 세 경로는 [노드의 통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조) 목록의 통합 자리다. 그 목록의 절차집 자리(`config.procedureBookId`)는 통합이 아니라서 보지 않는다. 절차집의 사용처는 [절차집 「삭제」](../CLE-SOP/CLE-SOP-BOOK.md#삭제)가 정한다.

- 직접 참조: 최상위 `config->>'integrationId' = :id`. HTTP·Database·Send Email·Cafe24·MakeShop 등 통합 노드다. 목록의 «조건» 열은 보지 않는다. HTTP Request 노드는 `authentication` 이 `integration` 이 아니어도 남아 있는 `integrationId` 가 사용처로 잡힌다.
- MCP 참조: AI 에이전트 노드 `config->'mcpServers'` 배열 안 객체의 `integrationId`. JSONB containment 로 찾는다: `config->'mcpServers' @> '[{"integrationId":"<id>"}]'::jsonb`.
- 연결 참조: SOP 에이전트 노드(`sop_agent`)의 `config.connections` 안 서비스 유형 키의 값. 키 목록은 [노드의 통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조)가 정한다(`http` · `cafe24` · `makeshop` · `email` · `webhook` · `mcp`). 키마다 JSONB containment 로 찾는다: `config @> '{"connections":{"<키>":"<id>"}}'::jsonb`. 다른 유형의 노드는 `connections` 가 있어도 보지 않는다.

결과는 워크플로우 단위로 묶는다: `{ workflowId, workflowName, isActive, authorIsIntegrationOwner, nodes: [{ id, label, type, usageKind }] }[]`.

- `usageKind: 'direct' | 'mcp' | 'connection'` 는 노드가 통합을 참조하는 방식이다. 세 경로는 실제로 겹치지 않는다. 통합 노드에는 `mcpServers` · `connections` 가 없고 AI 에이전트 · SOP 에이전트 노드는 최상위 `integrationId` 를 쓰지 않는다. 한 노드가 여러 경로에 걸리면 `direct`, `mcp`, `connection` 순으로 앞의 것을 둔다.
- `authorIsIntegrationOwner` 는 그 워크플로우의 작성자(`workflow.created_by`)가 통합 소유자(`integration.created_by`)와 같은지다. 공개 범위 전환 다이얼로그([위험 영역 탭](CLE-INT-MANAGE-DETAIL.md#위험-영역-탭))가 쓴다. 워크플로우 작성자 id 는 싣지 않는다.
- 응답에는 요청자가 볼 수 있는 워크스페이스의 워크플로우만 넣는다.

삭제 차단 다이얼로그 문구:

> Cannot delete "Google - Team Account"
>
> This integration is still referenced by the following nodes:
>
> Workflow A (Active) · Send Email message (node id: abc) · Lookup Google user (node id: def)
> Workflow B (Inactive) · Notify on failure (node id: ghi)
>
> Please replace or remove these node references first.
>
> [Close] [Open Workflow A →]

- 서버의 `DELETE /api/integrations/:id` 도 같은 조건을 확인해 409 `INTEGRATION_IN_USE` 를 돌려준다. 사용처 목록은 에러 봉투의 `details.usages` 에 싣는다. 사전 조회와 삭제 사이에 사용처가 생겨 409 가 오면 화면은 그 목록으로 같은 차단 다이얼로그를 띄우고 목록이 없으면 토스트로 알린다. 현재 구현은 이 목록을 응답에 싣지 못한다([미결 사항](CLE-INT-MANAGE.md#미결-사항)).
- 통합을 MCP 도구로 참조하는 AI 에이전트 노드도 차단 대상이다. 쓰이고 있는 MCP 통합을 실수로 지워 AI 에이전트가 실행 중에 깨지는 것을 막는다. 다이얼로그의 MCP 노드 행에도 `MCP` 배지를 붙인다.
- 통합을 연결로 고른 SOP 에이전트 노드도 차단 대상이다. 그 연결을 쓰는 절차 도구가 실행 중에 연결을 얻지 못하는 것을 막는다. 다이얼로그의 연결 노드 행에는 `SOP` 배지를 붙인다.
- 삭제 후 재등록으로 복구하는 통합(MakeShop, 설치 토큰 보존 전에 연결된 옛 Cafe24 Private)은 이 차단 때문에 노드의 통합 참조를 먼저 비우거나 바꿔야 지울 수 있다. 다시 등록한 뒤에는 노드에서 새 통합을 다시 고른다. 순서와 이유는 [OAuth 연결과 토큰 갱신](CLE-INT-OAUTH.md#makeshop-은-삭제-후-재등록으로만-복구한다) 이 정한다. 24시간 설치 기한을 넘겨 만료된 설치 대기 행(`install_timeout`)은 서비스와 관계없이 지우지 않고 같은 상점을 새로 등록하므로 삭제 전에 참조를 먼저 비우는 단계가 없다. 이 행을 쓰던 노드와 AI 에이전트가 있으면 새로 등록한 통합을 다시 고른다([OAuth 연결과 토큰 갱신](CLE-INT-OAUTH.md#만료된-설치-대기-행은-상점-자리를-놓는다)).
- 멤버가 나가거나 제거될 때 그 사람의 개인 통합을 지우는 경로는 이 차단을 거치지 않는다([멤버가 나가거나 제거될 때](CLE-INT-MANAGE-PERM.md#멤버가-나가거나-제거될-때)). 그 통합을 참조하던 노드는 삭제된 통합과 같다. 에디터의 선택기에는 `(missing)` 옵션이 보이고 캔버스에는 [삭제된 통합 표시](../CLE-NODE-INT/CLE-NODE-INT-COMMON.md#삭제된-통합-표시) 배지가 붙는다. 통합 노드는 실행에서 실패한다. AI 에이전트의 MCP 서버 항목은 도구 목록에서 빠진다([MCP 클라이언트](CLE-INT-MCP.md)). SOP 에이전트는 그 연결을 쓰는 도구 호출이 연결 얻기에서 실패한다([SOP 도구 실행기 — 바인딩 해석 「연결 얻기」](../CLE-SOP/CLE-SOP-TOOL-STEPS.md#연결-얻기)).

통합이 만료됨이나 오류가 되면 그 통합을 참조하는 모든 노드는 워크플로우 에디터에서 경고 배지(🟡·🔴)와 tooltip "Integration needs attention — open settings" 를 보인다. 노드 설정 패널에는 통합 상세로 가는 바로가기 링크를 둔다.

## 연결 테스트

연결 테스트를 하는 경로는 셋이다. 저장 전 연결 테스트 `preview-test`(본문 `{ serviceType, authType, credentials }`, `PreviewTestDto`), 저장된 자격 증명으로 하는 `:id/test`, 안에서 새 자격 증명으로 테스트하고 성공할 때만 저장하는 자격 증명 교체 `:id/rotate` 다. 엔드포인트 목록은 [통합 관리 — API](CLE-INT-MANAGE-API.md#api) 가 정한다.

- 결과는 `IntegrationTestResult`(`{ success, code, message }` 와 서비스별 추가 필드)다. 서비스마다 무엇을 확인하고 어떤 코드를 내는지는 [서비스별 인증 방식과 자격 증명](CLE-INT-AUTH.md) 이 정한다.
- 성공했지만 자격 증명을 확인하지 못했으면 `verified: false` 와 이유 코드 `unverifiedReason` 을 함께 싣는다. 지금은 HTTP/REST 만 싣고 그 밖의 성공에는 두 키가 없다([부재 표현](../CLE-API/CLE-API-CONV-RESP.md#55-부재-표현-null-과-키-생략) 기준 (b)). 추가 화면과 상세 화면은 이 결과를 성공 대신 경고로 보인다. 저장은 막지 않고 자격 증명 교체는 경고 없이 저장한다([근거](#확인하지-못한-성공은-경고로-보인다)).
- 화면은 결과 코드로 사전 문구를 고르고 괄호에 `message` 를 붙인다. 교체 실패는 `details.testCode` 로 같은 문구를 고른다([백엔드 문구 매핑](../CLE-UI/CLE-UI-I18N-BACKEND.md#코드와-동적-메시지-매핑-규칙-5)).
- 실패 코드는 노드 출력의 `output.error.code` 와 다른 이름공간이다. 노드 코드와 이름이 같은 값도 연결 테스트 결과로 받았으면 연결 테스트의 정의로 읽는다. 이름이 같은 값은 두 무리다.
  - host 차단 코드(`EMAIL_HOST_BLOCKED`·`DB_HOST_BLOCKED`·`HTTP_BLOCKED`)는 노드와 같은 SSRF 가드의 판정이라 뜻도 같다.
  - Cafe24·MakeShop 의 인증 실패와 전송 실패(`CAFE24_AUTH_FAILED`·`CAFE24_TRANSPORT_FAILED`·`MAKESHOP_AUTH_FAILED`·`MAKESHOP_TRANSPORT_FAILED`)는 노드와 같은 API 클라이언트가 내서 이름이 같다. 뜻은 다를 수 있다. MakeShop 연결 테스트는 403 을 `MAKESHOP_AUTH_FAILED` 로 내지만 통합 상태를 낮추지 않는다. 노드 실행은 같은 403 에 같은 코드를 내고 상태를 `error(auth_failed)` 로 낮춘다([서비스별 인증 방식과 자격 증명 「MakeShop」](CLE-INT-AUTH.md#makeshop)).
- 외부를 실제로 부르는 서비스는 Email·MCP·HTTP·Database·Webhook 이고 Cafe24·MakeShop·Google·GitHub 은 저장 전 테스트에서 구조만 확인한다. Cafe24·MakeShop 은 저장 뒤 `:id/test` 에서 실제로 부른다.
- `preview-test` · `:id/test` · `:id/rotate` 는 사용자 기준 분당 20회로 제한한다. 라우트마다 따로 센다. 수치의 정본은 [HTTP API 규약 — 요청 빈도 제한](../CLE-API/CLE-API-CONV-RATE.md#7-요청-빈도-제한) 표다. 실패 원인을 코드로 구분해 돌려주므로 제한적인 포트 탐색에 쓰일 수 있는 위험은 받아들였다([연결 테스트의 탐색 위험을 받아들인다](#연결-테스트의-탐색-위험을-받아들인다)).
- 외부를 부르는 테스트와 [MCP 도구 목록 조회](CLE-INT-MCP-CONN.md#도구-목록-조회)는 서버 프로세스마다 동시에 2개까지 돌고 나머지는 줄을 선다. 한 사용자가 걸어 둔 수(도는 것과 줄 선 것)가 위 표의 동시 상한을 넘으면 줄을 세우지 않고 429 `RATE_LIMITED` 로 거절한다. 자리가 언제 날지 몰라 `Retry-After` 는 없다([근거](#연결-테스트를-동시에-2개-사용자마다-4개로-묶는다)).
- 설치 대기 통합에 `:id/test` 를 부르면 외부 호출 없이 `200 + { success:false, code:'INTEGRATION_INCOMPLETE' }` 로 바로 거절한다. 서비스 유형이 아니라 상태만 보므로 설치 대기를 쓰는 모든 서비스에 적용된다([근거](#설치-대기-연결-테스트는-200-과-successfalse-로-거절한다)).
- 같은 엔드포인트의 다른 가드도 같은 모양이다. 복호화 실패는 `INTEGRATION_CREDENTIALS_UNREADABLE`, Cafe24 자격 증명 필드 누락은 `INTEGRATION_INCOMPLETE` 를 200 과 `IntegrationTestResult` 로 돌려준다.
- 사용자가 직접 누른 연결 테스트의 실패는 연속 네트워크 실패(`consecutive_network_failures`)에 합산하지 않는다.
- 자격 증명 교체(`:id/rotate`)는 결과 객체를 돌려주지 않는다. 안의 연결 테스트가 실패하면 400 `INTEGRATION_TEST_FAILED` 에러 봉투로 거절하고 자격 증명과 상태를 바꾸지 않는다. 테스트 결과의 `message` 와 `code` 를 어디에 싣는지는 [에러 코드](CLE-INT-MANAGE-API.md#에러-코드) 가 정한다.

## 노드 실행 연동

핸들러 실행 계약은 [통합 노드 공통](../CLE-NODE-INT/CLE-NODE-INT-COMMON.md) 과 [노드 핸들러 계약](../CLE-EXEC/CLE-EXEC-HANDLER.md) 이 정한다. 통합 쪽에서 보는 핵심은 이렇다.

- 모든 통합 핸들러는 `IntegrationsService.getForExecution` 으로 자격 증명을 꺼내고 호출 결과를 그 통합과 함께 `IntegrationsService.logUsage` 로 기록한다. 개인 통합이면 조회가 [개인 통합 사용 판정](CLE-INT-MANAGE-USE.md#개인-통합-사용-판정) 을 거친다. 부르는 쪽이 넘기는 인자와 통합 서비스가 워크플로우 작성자를 구하는 방법은 [통합 노드 공통](../CLE-NODE-INT/CLE-NODE-INT-COMMON.md#integrationsservice-api-실행-엔진용) 이 정한다.
- 통합을 얻기 전에 끝난 실행은 조회 거절이든 그 앞 단계의 실패든 활동 로그를 남기지 않는다. 설정의 통합 ID 가 가리키는 통합의 `last_used_at`·`last_error` 도 쓰지 않는다. 자격 증명을 읽지 못한 통합도 얻지 못한 통합으로 본다([통합 노드 공통 Rationale](../CLE-NODE-INT/CLE-NODE-INT-COMMON.md#자격-증명을-읽지-못한-통합은-얻지-못한-통합으로-본다)).
- `logUsage` 는 조회가 돌려준 통합을 인자로 받는다. 그래서 얻지 못한 통합에는 기록할 수 없다([활동 로그는 얻은 통합에만 쓴다](CLE-INT-MANAGE-USE.md#활동-로그는-얻은-통합에만-쓴다)).
- 엔진은 노드 실행 직전에 `ExecutionContext.nodeExecutionId` 를 넣어 활동 로그의 귀속을 보장한다.
- 실패하면 핸들러는 `IntegrationError(code, message)` 를 throw 하지 않고 `port: 'error'` 와 `output.error` 로 보낸다. 통합을 얻은 뒤의 실패면 `logUsage(통합, { status: 'failed' })` 로 기록한다. config 형식 오류(`handler.validate` 실패)만 throw 로 남는다. 실패가 통합 상태를 어디까지 바꾸는지는 [통합 상태와 만료 알림](CLE-INT-STATUS.md) 의 미결 사항이다.
- 실행 취소는 실패가 아니다. 노드 취소로 생긴 AbortError 는 에러 포트로 보내지 않고 활동 로그도 남기지 않은 채 AbortError 로 다시 던진다. 엔진이 노드를 `cancelled` 로 기록한다([통합 노드 공통 규칙 7](../CLE-NODE-INT/CLE-NODE-INT-COMMON.md#규칙), [노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md#노드-핸들러-의무) 규칙 3 · 19).
- 노드 에러 코드(`INTEGRATION_CALL_FAILED`·`INTEGRATION_TYPE_MISMATCH`·`INTEGRATION_NOT_CONNECTED`·`INTEGRATION_INCOMPLETE`·`INTEGRATION_AUTH_UNSUPPORTED`·`INTEGRATION_SERVICE_UNAVAILABLE` 등 공통 코드와 노드별 코드)는 [통합 노드 공통](../CLE-NODE-INT/CLE-NODE-INT-COMMON.md) 과 각 노드 문서가 정한다. 존재하지 않거나 다른 워크스페이스의 통합은 별도 `INTEGRATION_NOT_FOUND` 없이 `INTEGRATION_CALL_FAILED` 다.
- 개인 통합 사용 판정을 통과하지 못한 개인 통합도 같은 코드와 같은 문구로 실패한다. 노드 출력만 보고는 남의 개인 통합인지 알 수 없다. AI 에이전트의 `mcpServers[].integrationId` 는 없는 통합과 같이 그 서버만 건너뛰고 노드는 계속 실행한다. 건너뛴 서버를 알리는 방식은 [MCP 클라이언트 「통합 조회 기준」](CLE-INT-MCP.md#통합-조회-기준) 이 정한다.
- HTTP Request 노드는 2xx 가 아닌 응답을 노드 출력 `HTTP_4XX`·`HTTP_5XX` 로 내고 활동 로그에는 `HTTP_{status}`(예: `HTTP_502`)로 남긴다([HTTP Request 노드](../CLE-NODE-INT/CLE-NODE-HTTP.md)).
- 연결 테스트가 내는 코드의 전체 목록은 [서비스별 인증 방식과 자격 증명](CLE-INT-AUTH.md) 이 서비스마다 정한다.

활동 로그 기록 시점:

| 노드 · 경로 | 기록 조건 |
| --- | --- |
| `send_email` | 매 호출(성공·실패 모두) |
| `database_query` | 매 호출(성공·실패 모두) |
| `http_request` | `authentication === 'integration'` 일 때만. None·Custom 은 대상이 아니다 |
| `cafe24` | 매 호출(성공·실패 모두). AI 에이전트의 `Cafe24McpToolProvider` 호출도 같은 로그에 남긴다. `node_execution_id` 는 호출 시점의 AI 에이전트 노드 실행이다. 메타 도구 호출은 남기지 않는다([MCP 클라이언트](CLE-INT-MCP.md)) |
| `makeshop` | 매 호출(성공·실패 모두). `MakeshopMcpToolProvider` 호출도 같다 |
| AI 에이전트의 외부 MCP 서버 | `tools/call` 한 번마다. 연결 · 목록 조회와 메타 도구는 남기지 않는다([활동 로그](CLE-INT-MCP-ERROR.md#활동-로그)) |
| SOP 도구 실행기 | 통합 operation 실행 층을 거친 호출마다. 규칙은 [실행 층 「인터페이스」](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#인터페이스)가 정한다 |

표의 «매 호출» 은 통합을 얻은 뒤의 호출이다. 통합을 얻기 전에 끝난 실패는 남기지 않는다. 실행 취소로 끝난 호출도 성공이나 실패가 아니라서 남기지 않는다. dry-run 재실행의 모의 출력 · 모의 응답도 외부로 나가지 않아 남기지 않는다([재실행 — dry-run 「부수효과 판정」](../CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md#부수효과-판정)). 그래서 통합의 `last_used_at` 도 바뀌지 않는다.

### 워크플로우 에디터

- 노드 설정 패널은 공용 드롭다운인 통합 선택기(`IntegrationSelector`)로 통합을 고른다. 지금 사용자가 워크플로우 작성자가 아니면 자기 개인 통합은 고를 수 없는 항목으로 보이고 워크플로우 작성자의 개인 통합만 노드에서 쓸 수 있다는 이유가 함께 보인다. 화면 문구는 [다국어와 화면 문구](../CLE-UI/CLE-UI-I18N.md) 규칙을 따른다. 조직 통합은 누구나 고른다. `serviceTypes` prop 으로 거른다: Send Email 은 `email`, Database 는 `database`, HTTP 의 `authentication='integration'` 모드는 `http`, Cafe24 노드는 `cafe24`, MakeShop 노드는 `makeshop`, AI 에이전트의 `mcpServers` 항목은 `['mcp', 'cafe24', 'makeshop']`.
- AI 에이전트의 `mcpServers` 선택은 외부 MCP 서버와 Cafe24·MakeShop 통합을 모두 받는다. Cafe24·MakeShop 은 `Cafe24McpToolProvider`·`MakeshopMcpToolProvider` 가 서버 안의 `AgentToolProvider` 로 동작한다([MCP 클라이언트](CLE-INT-MCP.md)). 화면은 그룹을 나눠 보인다(`🌐 Generic MCP (HTTP) servers` / `🛒 Cafe24 stores (Internal Bridge)` / `🛒 MakeShop stores (Internal Bridge)`).
- AI 에이전트의 `mcpServers` 는 다중 선택이고 서버별로 노출 도구 목록과 resource·prompt 노출 토글이 붙는다. Cafe24 는 도구가 많아(리소스 × operation 485개, 2026-07-17 실측, 수치 기준은 저장소 `codebase/api-catalogs/cafe24/_overview.md` §5 이고 NERV 사본은 [Cafe24 API 카탈로그](CLE-C24-CATALOG#5-coverage-matrix) 다) 노출 도구 목록을 카테고리 단위로 묶어 보인다. 이 규모는 `AI_AGENT_TOOL_COUNT_MAX` 기본값(128)을 늘 넘으므로 노출 도구 목록은 편의가 아니라 사실상 필수다([AI 에이전트 노드](../CLE-NODE-AI/CLE-NODE-AGENT.md), [Cafe24 operation 메타데이터](CLE-C24-META)).
- 통합 상태 배지를 함께 보이고 해당 유형 통합이 0건이면 선택기 아래에 `+ Create {Service} integration` 링크(`/integrations/new?service=…&step=auth`)를 보인다.
- 삭제된 통합 ID 가 저장돼 있으면 `{id앞8자}… (missing)` 옵션을 더해 값을 보존한다. 캔버스의 배지는 [통합 노드 공통 「삭제된 통합 표시」](../CLE-NODE-INT/CLE-NODE-INT-COMMON.md#삭제된-통합-표시) 가 정한다.
- 워크플로우 작성자가 아닌 사용자에게는 워크플로우 작성자의 개인 통합이 목록에 없으므로 같은 `(missing)` 옵션으로 보이고 값은 그대로 남는다. 저장 검사는 바뀐 참조만 보므로 그 노드의 다른 필드를 고쳐 저장해도 거절되지 않는다.
- 그 사용자가 통합 참조를 그대로 두고 같은 노드의 다른 필드(HTTP Request 노드의 URL, Send Email 노드의 받는 사람 등)를 바꾸는 것은 막지 않는다. 노드는 워크플로우 작성자의 자격 증명으로 바뀐 목적지를 부른다([Rationale](CLE-INT-MANAGE-USE.md#개인-통합의-역할-하한과-노드-사용-기준을-정한다) 의 받아들인 잔여).
- 노드를 붙여넣거나 복제하면 지금 사용자가 그 워크플로우에서 고를 수 없는 통합 참조를 비우고 경고한다. 지금 사용자, 워크플로우 작성자, 통합 목록 가운데 하나라도 모르면 비우지 않는다. 규칙은 [에디터](../CLE-WF/CLE-WF-EDITOR.md#노드-조작) 가 정한다.

## 감사 로그

통합 생성·수정·삭제·교체·통합 재인증·공개 범위 전환을 `resource_type='integration'` 으로 기록한다. 액션은 `integration.created`, `integration.updated`, `integration.deleted`, `integration.rotated`, `integration.reauthorized`, `integration.scope_changed` 다. `integration.scope_changed` 는 개인과 조직 사이의 공개 범위 전환이며 `details { from, to }` 를 싣는다. OAuth 권한 범위 변경이 아니다. 전환이 커밋됐을 때만 남기고 통합을 만든 사람이 멤버가 아니라 거절한 전환은 남기지 않는다. 액션 카탈로그는 [감사 로그](../CLE-OBS/CLE-OBS-AUDIT.md), 명명 규약은 [감사 action 명명](../CLE-OBS/CLE-OBS-AUDITNAME.md) 이 정한다.

멤버가 나가거나 제거되면서 지운 개인 통합도 통합마다 `integration.deleted` 를 남긴다. `details` 에는 일반 삭제와 같은 `serviceType`·`name` 에 `mode` 와 `memberUserId` 를 더한다. 두 키는 같은 요청의 `member.removed` 와 같다. 나가기는 `mode='left'`, 제거는 `mode='removed'` 이고 `memberUserId` 는 나가거나 제거된 멤버다. 일반 삭제에는 두 키가 없다. 감사 행의 행위자는 나가기면 나간 멤버, 제거면 제거한 관리자다. 같은 요청의 `member.removed` 와 함께 남는다. 이 기록은 커밋 뒤 삭제 포트의 후처리가 일반 삭제와 같은 마무리로 남긴다([통합 데이터와 흐름 「멤버가 나가거나 제거될 때」](CLE-INT-DATA.md#멤버가-나가거나-제거될-때)).

`integration.reauthorized` 는 모든 통합 재인증을 포괄하지 않는다. OAuth 제공자가 없는 통합의 reset 경로 전용이다. `reauthorize()` 가 상태를 연결됨으로 되돌리는 즉시 `details.mode='reset'` 으로 기록한다. OAuth 통합에서는 `reauthorize()` 가 `oauth/begin` 에 맡기기만 하므로 시작 시점에 기록하지 않고 이어지는 콜백 완료도 현재 기록하지 않는다. OAuth 통합의 통합 재인증 완료는 현재 감사 커버리지의 빈틈이다. 확장할 때 콜백 성공 지점에서 기록한다.

Cafe24 Private 의 재설치 대기 경로도 같은 빈틈에 들어간다. 통합 재인증과 추가 권한 요청이 재설치 대기 표시를 남길 때도, 그 뒤 «테스트 실행» 콜백이 표시를 지우고 자격 증명을 바꿀 때도 감사 로그를 남기지 않는다. `integration.reauthorized` 는 여전히 reset 경로에서만 남는다.

## 구현 위치

- `codebase/backend/src/modules/integrations/**` (`integrations.service.ts`: `getForExecution`·`logUsage`·`testConnection`, 사용처 조회 `queryUsageNodes`. 연결 참조의 노드 유형과 키는 `node-integration-refs.ts` 의 `CONNECTION_REF_NODE_TYPES` · `CONNECTION_REF_KEYS` 에서 가져온다)
- `codebase/backend/src/modules/integrations/connection-test-queue.ts` (동시 실행과 사용자별 상한)
- `codebase/backend/src/modules/integrations/integrations.controller.ts` (`preview-test` · `:id/test` · `:id/rotate` 의 `@Throttle`)
- `codebase/backend/src/modules/integrations/integrations.controller.throttle.spec.ts` (세 경로의 한도 메타데이터를 확인하는 단위 테스트. 테스트 환경은 요청 빈도 제한을 건너뛰어 e2e 로는 확인하지 않는다)
- e2e: `codebase/backend/test/integration-connection-test.e2e-spec.ts`(연결 테스트 세 경로와 교체 실패의 `details.testCode`), `codebase/backend/test/integration-usage-mcp.e2e-spec.ts`(사용처 세 경로의 `usageKind` 와 삭제 차단)

## Rationale

### 연결 테스트의 탐색 위험을 받아들인다

결정일: 2026-11-14

연결 테스트는 사용자가 적은 host 에 실제로 접속하고 실패 원인(거부 · 타임아웃 · TLS 실패)을 코드와 문구로 구분해 돌려준다. 그래서 어떤 host 의 어떤 포트가 열려 있는지 알아보는 데 쓰일 수 있다. 2026-11-14 에 사용자가 이 위험을 받아들이고 `:id/test` 에 `preview-test` 와 같은 한도를 걸기로 정했다(NERV Task `CLE-T-SG4GRQ`).

- 닿는 대상은 공개 host 뿐이다. 사설 · 루프백 · 메타데이터 주소는 노드와 같은 SSRF 가드가 막는다([통합 노드 공통 — 에러 코드와 사설망 차단](../CLE-NODE-INT/CLE-NODE-INT-COMMON-ERROR.md#사설망-차단)). 남는 위험은 우리 서버 주소에서 공개 host 로 접속을 시도하게 하는 것이고 한도로 그 빈도를 묶는다.
- 원인 구분은 연결 테스트의 목적이다. 사용자는 이 구분으로 자격 증명 오류와 네트워크 오류를 가린다.
- `preview-test` 는 이미 편집자 이상과 분당 20회였다. `:id/test` 는 워크스페이스 멤버면 부를 수 있었고 전역 한도(분당 100회)만 받았다. 두 경로가 같은 일을 하므로 같은 분당 20회(사용자 기준)를 건다. 라우트마다 따로 센다.
- 역할 하한은 바꾸지 않았다. `:id/test` 는 지금처럼 워크스페이스 멤버면 부를 수 있다.
- 자격 증명 교체(`:id/rotate`)에도 같은 분당 20회를 건다. 2027-01-01 에 사용자가 정했다(NERV Task `CLE-T-KNXT0Y`). 교체도 저장 전에 같은 연결 테스트로 외부에 접속하고 실패 원인을 `details.testCode` 로 돌려준다.
- 라우트마다 따로 세므로 연결 테스트를 하는 세 경로를 합치면 한 사용자가 분당 60회까지 접속할 수 있다. 이 잔여도 받아들였다. MCP 도구 목록 조회(분당 20회)는 합계에 넣지 않았다.

검토한 다른 안:

- 분당 10회(공통 등급 `SENSITIVE_ACTION_THROTTLE`)는 쓰지 않았다. 같은 일을 하는 `preview-test` 와 값이 달라진다.
- 실패 문구를 일반화해 원인 구분을 줄이는 안은 쓰지 않았다. 연결 테스트의 진단성을 잃는다.
- 위험 수용만 적고 `:id/test` 를 전역 한도로 두는 안은 쓰지 않았다. 같은 탐색을 `preview-test` 보다 다섯 배 빠르게 할 수 있다.

교체 한도를 정할 때 검토한 다른 안(2027-01-01):

- 세 경로가 한도 하나를 나눠 쓰는 안은 쓰지 않았다. 공용 카운터를 새로 만들어야 하고 기존 두 경로의 동작이 바뀐다.
- 분당 10회와 한도를 두지 않는 안은 위와 같은 이유로 쓰지 않았다.

### 확인하지 못한 성공은 경고로 보인다

결정일: 2027-01-02

HTTP/REST 연결 테스트는 `base_url` 이 비었거나 401 · 403 밖의 4xx 를 받으면 자격 증명을 확인하지 못한다. 전에는 이 사실이 `message` 에만 있었다. 추가 화면은 «연결 성공» 으로만 보였다(NERV Task `CLE-T-A87QFZ`).

- 실패로 바꾸지 않는다. 맞는 자격 증명의 저장과 교체가 막힌다([근거](CLE-INT-AUTH.md#연결-테스트-databasehttp-는-실제로-접속하고-googlegithubwebhook-은-구조만-검증한다)).
- 두 키는 확인하지 못했을 때만 싣는다. 모든 성공에 `verified: true` 를 실으면 구조만 본 결과가 확인한 것으로 읽힌다.
- 웹훅은 확인하지 않은 것을 성공 문구에 이미 적는다. 구조만 보는 Google · GitHub 의 표시는 바꾸지 않았다.
- 이유는 `code` 에 싣지 않는다. `code` 는 실패 코드의 이름공간이다. 이유 코드도 에러 코드가 아니라 카탈로그에 올리지 않는다.

### 연결 테스트를 동시에 2개, 사용자마다 4개로 묶는다

결정일: 2027-01-02

Node 의 이름 풀이(`dns.lookup`)는 프로세스마다 4개인 libuv 스레드를 쓰고 중간에 끊을 수 없다. 같은 스레드를 쓰는 다른 작업에 자리를 남기려고 동시에 2개까지만 돌린다. 전에는 줄에 상한이 없어 한 사용자가 쌓은 만큼 다른 사용자가 수 분을 기다렸다(NERV Task `CLE-T-9B8CDS`).

- 테스트 하나는 길어야 약 31초다. 4개를 다 채워도 약 62초면 빈다.
- 사용자별 상한을 2개로 낮추지 않았다. 화면을 벗어나도 앞 테스트는 서버에서 끝까지 돌아 값을 고쳐 다시 누르면 막힌다.
- 프로세스마다 센다. 지키려는 스레드풀이 프로세스마다 있다.
- 기각: 이름 풀이를 c-ares(`dns.resolve`)로 바꾸는 안. 이 가드는 노드 실행과 함께 쓰고 `/etc/hosts` 와 TLS SNI 의 의미가 바뀐다.
- 기각: 스레드를 놓아주려고 거는 `Promise.race` 타임아웃. 응답만 끊기고 스레드는 조회가 끝날 때까지 묶여 있다.
- 재지 않음: glibc 의 조회 시간. 배포 이미지가 `node:24-alpine`(musl)이다.
- MCP 연결 테스트를 한 번에 하나로 더 줄이지 않았다. 잠깐의 지연을 막으려고 다른 사용자를 길게는 31초 더 기다리게 하는 손해가 더 크다. 스레드풀의 절반이 늘 남는다고는 보장하지 않는다.
- 새 에러 코드를 만들지 않았다. 사용자가 할 일이 분당 한도를 넘었을 때와 같다.

### 자격 증명 교체의 연결 테스트 실패는 400 이다

결정일: 2026-11-12

`INTEGRATION_TEST_FAILED` 의 HTTP 상태가 문서마다 달랐다. 2026-11-12 에 사용자가 아래를 정했다.

- 400 으로 둔다. 실패 원인은 대개 새 값이다(틀린 비밀번호 · 토큰). 외부 서버 장애로 실패해도 클라이언트가 할 일은 값을 확인하고 다시 보내는 것으로 같다. 같은 경로의 다른 거절도 400 이다.
- 422 는 기각했다. 문서에만 있던 값이고 옮기면 클라이언트 계약이 바뀌는데 새로 얻는 구분이 없다.
- 테스트 결과의 `code` 는 `details.testCode` 에 싣는다. 전에는 이 값을 버려 화면이 갈래를 문구로만 알 수 있었다. 최상위 `code` 는 `INTEGRATION_TEST_FAILED` 로 둔다. 값은 연결 테스트 결과의 이름공간이다. 이름을 `details.code` 로 두면 에러 코드로 읽혀 «세부 사유는 한 자리에만 싣는다» 와 부딪힌다([에러 응답과 클라이언트 처리 2.3](../CLE-API/CLE-API-ERROR.md#23-도메인-세부-사유를-어디에-싣는가-top-level-code-교체와-detailscode)).
- 교체 실패 토스트는 `details.testCode` 로 연결 테스트 결과와 같은 사전 문구를 고른다(2027-01-02, NERV Task `CLE-T-KJJ68T`). 전에는 테스트 결과의 `message` 가 영문 그대로 보였다. `INTEGRATION_TEST_FAILED` 에 문구 하나를 두는 안은 기각했다. 실패 이유를 나누지 못한다.
- `:id/test` · `preview-test` 의 실패는 그대로 200 결과 객체다. 그 둘은 테스트가 요청의 목적이라 실패도 결과다([설치 대기 연결 테스트는 200 과 `success:false` 로 거절한다](#설치-대기-연결-테스트는-200-과-successfalse-로-거절한다)). 교체는 저장이 목적이고 테스트 실패는 저장을 거절한 이유다.
- 연결 테스트 코드는 노드 코드와 다른 이름공간이고 이름이 같은 두 무리만 예외다. Cafe24 · MakeShop 코드의 이름을 가르면 같은 API 클라이언트가 호출 경로에 따라 다른 이름을 내야 한다. 그래서 이름은 두고 뜻이 다른 자리(MakeShop 403)를 [연결 테스트](#연결-테스트) 에 적었다.

### 설치 대기 연결 테스트는 200 과 `success:false` 로 거절한다

`:id/test` 는 설치 대기 행을 외부 호출 없이 거절한다. 토큰이 없어 외부 호출이 의미가 없고 화면의 버튼 비활성을 우회한 직접 호출도 막아야 했다.

- 같은 엔드포인트의 다른 가드 둘(`INTEGRATION_CREDENTIALS_UNREADABLE` 복호화 실패, Cafe24 `pingConnection` 의 `INTEGRATION_INCOMPLETE`, `cafe24-api.client.ts` `mapPingError`)이 모두 200 과 `IntegrationTestResult` 모양이다.
- `:id/test` 는 테스트를 하고 결과를 돌려주는 엔드포인트다. 가드 결과도 같은 모양이면 화면이 그대로 보인다.

검토한 다른 안: 422 는 HTTP 의미로 가장 정확하지만 프런트엔드가 결과 카드와 별도 에러 토스트 두 경로를 처리해야 하고 이 서비스의 다른 throw(교체, 권한 범위, `INVALID_CREDENTIALS`)가 모두 400 이라 상태 코드가 늘어나는 부담이 있다. 400 은 기존 throw 와 일관되지만 «입력 검증 실패» 로 읽혀 «자원 상태 거부» 와 맞지 않는다.

### 사용처 추적에 AI 에이전트 MCP 참조를 넣는다

처음 사용처 추적은 최상위 `config.integrationId` 만 훑어 AI 에이전트 노드의 `config.mcpServers[].integrationId` 가 빠졌다. 두 가지 이유로 합집합에 넣는다.

- **스펙 정합**: 에디터 절과 Cafe24·MakeShop 절은 이미 통합이 `mcpServers` 에서 쓰인다고 적고 활동 로그는 MCP 호출을 이미 기록한다. 사용 탭만 빼면 «활동 탭에는 호출이 있는데 사용 탭에는 사용처가 없다» 는 모순이 생긴다.
- **삭제 안전**: 삭제 차단이 같은 쿼리를 쓰므로 MCP 참조가 빠지면 쓰이는 통합이 경고 없이 지워져 AI 에이전트가 깨진다. 멤버가 나가거나 제거될 때의 개인 통합 삭제는 이 차단을 거치지 않는다([나간 멤버의 개인 통합은 나갈 때 지운다](CLE-INT-MANAGE-PERM.md#나간-멤버의-개인-통합은-나갈-때-지운다)).

`usageKind` 로 `direct`·`mcp` 를 나눠 배지로 보인다. 한 통합이 일반 노드와 MCP 양쪽에서 쓰일 때 사용자가 맥락을 구분하게 한다. 두 경로는 노드 유형상 실제로 겹치지 않지만 방어적으로 `direct` 우선 규칙을 둔다. MCP 참조를 찾는 `@>` 는 GIN 인덱스를 탈 수 있어 워크플로우가 늘어도 확장된다.

### 사용처 추적에 SOP 에이전트 연결 참조를 넣는다

결정일: 2026-12-17

SOP 에이전트 노드는 서비스 유형마다 고른 통합을 `config.connections` 에 둔다. [노드의 통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조) 목록은 이 자리를 통합 참조로 올려 저장 검사와 비우기를 받게 했다. 그런데 사용처 조회는 직접 참조와 MCP 참조만 훑었다. 그래서 SOP 에이전트가 쓰는 통합도 막힘 없이 지워졌다. MCP 참조를 넣은 [위 결정](#사용처-추적에-ai-에이전트-mcp-참조를-넣는다)의 이유가 그대로 맞아 합집합에 넣는다(NERV Task `CLE-T-JQ8X85`).

- **삭제 안전**: 지운 통합을 가리키는 연결은 도구 호출의 연결 얻기에서 실패한다. 그래프 경고 `sop_agent:connection-missing` 은 지운 통합도 잡지만 워크플로우를 저장 · 복원하거나 편집기로 열 때 판정한다. 통합을 지우는 순간에는 아무 경고도 없고 아무도 편집기를 열지 않는 활성 워크플로우는 실행에서야 드러난다.
- **스펙 정합**: SOP 도구의 통합 호출도 통합 노드와 같은 공용 ops 층을 거쳐 활동 로그를 남긴다([SOP 도구 실행기 — 통합별 규칙 「활동 로그」](../CLE-SOP/CLE-SOP-TOOL-SERVICE.md#활동-로그)). 사용 탭에서만 빠지면 MCP 때와 같은 모순이 생긴다.
- **목록 하나**: 통합 참조의 자리는 [노드의 통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조) 목록 하나가 정한다. 사용처 조회도 그 목록의 통합 자리를 다 본다.

`usageKind` 에는 새 값 `connection` 을 더한다. 화면은 이 값에 `SOP` 배지를 붙인다.

- 기존 값 `direct` 에 넣는 안은 쓰지 않았다. `direct` 는 최상위 `integrationId` 라는 뜻으로 정해 두었다. 같은 값에 넣으면 응답만 보고는 노드의 어느 자리를 고쳐야 하는지 알 수 없다. 새 값은 응답 enum 이 늘어나는 변경이고 화면은 모르는 값을 배지 없이 보인다.
- 넣지 않는 안도 기각했다. [웹채팅 고객 식별 — 고객 식별 시크릿 발급과 설치 「출처 통합의 삭제는 막지 않는다」](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY-SECRET.md#출처-통합의-삭제는-막지-않는다)는 트리거의 회원 ID 출처 참조를 사용처에서 뺐다. 응답에 트리거 설정을 실을 자리가 없고 출처가 사라져도 남의 데이터가 보이지 않기 때문이었다. SOP 에이전트의 연결 참조는 응답의 노드 목록에 그대로 실리고 그 통합을 지우면 연결을 쓰는 절차 도구가 모두 실패한다.
- 절차집 자리는 넣지 않는다. 절차집은 통합이 아니고 절차집 삭제는 절차집 사용처가 따로 막는다([절차집 「삭제」](../CLE-SOP/CLE-SOP-BOOK.md#삭제)).

