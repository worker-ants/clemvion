---
id: "CLE-API-ERRCODES-SOP"
title: "에러 코드 카탈로그 — SOP 에이전트 · 절차집"
type: "convention"
version: 19
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-API-ERRCODES"
ancestors: ["CLE-VISION", "CLE-API", "CLE-API-ERRCODES"]
area: "CLE-API"
content_hash: "86d3fd067df61d9e1174924bf98a718eacaec9e2a422aedd39074ff6c0b910ae"
read_as: "approved_fallback"
task: "CLE-T-46Z95R"
source_paths: []
mirror_sha256: "565df6681e77feb9311fba090449c21b4666f9288c54171a96c76ed03985ad2c"
etag: "sha256-2694519957a23d49c9e997c7976a83c6f52d9921692f7b0fb175e36e17348259"
---
## 개요

이 문서는 [에러 코드 규약과 카탈로그](CLE-API-ERRCODES.md) 의 하위 문서로 카탈로그 가운데 [SOP 에이전트](../CLE-SOP/CLE-SOP.md) 영역의 절차집 HTTP API 코드(§6.26)와 SOP 도구 실행기 코드(§6.27)를 정한다. 절 번호(§)와 「규칙 n」 은 부모 문서의 번호를 그대로 쓴다. 이 문서가 소유한 요구사항 줄은 없다.

SOP 에이전트 영역의 코드는 접두로 나가는 곳을 가른다.

| 접두 | 나가는 곳 | 등재한 절 |
| --- | --- | --- |
| `PROCEDURE_BOOK_*` | 절차집 HTTP API 에러 응답의 `error.code` | §6.26 |
| `PROCEDURE_BOOK_SHARED_TEMPLATE_*` | [절차집 템플릿 공유](../CLE-SOP/CLE-SOP-TEMPLATE.md#api) HTTP API 에러 응답의 `error.code` | §6.26 |
| `SOP_TOOL_*` | 처리 넘김 출력 `output.result.handoff.detail` 의 `code` 와 추적 이벤트 `tool_call`. 안내 문서 검색의 실패는 추적 이벤트 `knowledge` | §6.27 |
| `SOP_SCENARIO_*` | [시나리오 테스트](../CLE-SOP/CLE-SOP-SCENARIO.md) HTTP API 에러 응답의 `error.code` | §6.26 |
| `SOP_AUTHORING_*` | [작성 어시스턴트](../CLE-SOP/CLE-SOP-AUTHOR.md) HTTP API 에러 응답의 `error.code` 와 제안 항목의 `problems[].code` | §6.26 |
| `SOP_APPROVAL_*` | [SOP 승인 요청 — 데이터 모델과 API](../CLE-SOP/CLE-SOP-APPROVAL-DATA.md#api) HTTP API 에러 응답의 `error.code` | §6.26 |
| 그 밖의 `SOP_*` | SOP 에이전트 노드의 `output.error.code`(error 포트) | [워크플로우 실행](CLE-API-ERRCODES-EXEC.md) §6.6 |

## 6.26 SOP 에이전트 · 절차집

절차집, 절차집 템플릿 공유, 시나리오 테스트, 작성 어시스턴트의 HTTP API 가 내는 코드다. 시나리오 실행 요청도 초안을 대상으로 하면 `PROCEDURE_BOOK_REVISION_CONFLICT` 와 `PROCEDURE_BOOK_CHECK_FAILED` 를 낸다. 조건과 `details` 의 정본은 행마다 링크한 정의 문서다. SOP 에이전트 노드의 error 포트 코드 5개(`SOP_BOOK_NOT_FOUND` · `SOP_BOOK_NOT_APPROVED` · `SOP_CONNECTION_MISSING` · `SOP_WORKFLOW_MISSING` · `SOP_TURN_FAILED`)는 §6.6 표에 있다.

| 코드 | HTTP | 설명 | 정의 문서 |
| --- | --- | --- | --- |
| `PROCEDURE_BOOK_DEFINITION_INVALID` | 400 | 절차집 정의가 YAML 로 읽히지 않거나 정의 형식의 구조에 맞지 않음. `details.errors` 에 틀린 위치 목록. 싣는 양에는 한도가 있다([정의 형식 에러의 한도](../CLE-SOP/CLE-SOP-BOOK-UI-API.md#정의-형식-에러의-한도)) | [절차집 — 화면과 API 「에러」](../CLE-SOP/CLE-SOP-BOOK-UI.md#에러) |
| `PROCEDURE_BOOK_REVISION_CONFLICT` | 409 | 요청의 `expectedRevision` 이 지금 초안 revision 과 다름. `details.currentRevision` | [절차집 — 화면과 API 「에러」](../CLE-SOP/CLE-SOP-BOOK-UI.md#에러) |
| `PROCEDURE_BOOK_IN_USE` | 409 | 워크플로우의 SOP 에이전트 노드가 참조하는 절차집이라 지우지 못함. `details.usages`. | [절차집 — 화면과 API 「에러」](../CLE-SOP/CLE-SOP-BOOK-UI.md#에러) |
| `PROCEDURE_BOOK_CHECK_FAILED` | 422 | 승인이나 시나리오 실행을 요청한 초안의 승인 검증에 오류가 있음. `details.check` 에 검증 결과 | [절차집 — 화면과 API 「에러」](../CLE-SOP/CLE-SOP-BOOK-UI.md#에러) |
| `PROCEDURE_BOOK_IMPORT_TIMEOUT` | 422 | 절차집 YAML 을 처리하는 데 [정해진 시간](../CLE-SOP/CLE-SOP-BOOK-SCHEMA.md#가져오기-한도)을 넘김. 초안은 바꾸지 않음. 같은 파일을 다시 보내도 다시 넘기기 쉬우므로 파일을 고쳐야 함 | [절차집 — 화면과 API 「에러」](../CLE-SOP/CLE-SOP-BOOK-UI.md#에러) |
| `PROCEDURE_BOOK_EMBEDDING_FAILED` | 502 | 승인할 때 개념 · 진입 절차 · 안내 문서 임베딩 호출이 실패하거나 쓸 수 없는 벡터가 옴. 승인 버전은 만들지 않음. 기본 임베딩 설정이 없으면 이 코드가 아니라 404 `MODEL_CONFIG_NOT_FOUND`(§6.4) | [절차집 — 화면과 API 「에러」](../CLE-SOP/CLE-SOP-BOOK-UI.md#에러) |
| `PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN` | 409 | 결정을 기다리거나 아직 반영하지 않은 승인 요청이 있는 절차집을 지우려 함. `details.openApprovalRequests` 에 그 수 | [SOP 승인 요청 — 데이터 모델과 API 「API」](../CLE-SOP/CLE-SOP-APPROVAL-DATA.md#api) |
| `PROCEDURE_BOOK_SHARED_TEMPLATE_REVIEW_REQUIRED` | 422 | 확인할 자리를 확인했다는 표시 없이 절차집을 게시하려 함. `details` 는 없다 | [SOP 절차집 템플릿 공유 「API」](../CLE-SOP/CLE-SOP-TEMPLATE.md#api) |
| `PROCEDURE_BOOK_SHARED_TEMPLATE_VERSION_CONFLICT` | 409 | 게시 요청의 승인 버전이 최신이 아니거나 `expectedPublishVersion` 이 지금 게시 버전과 다름. `details.approvedVersion` · `details.publishVersion` | [SOP 절차집 템플릿 공유 「API」](../CLE-SOP/CLE-SOP-TEMPLATE.md#api) |
| `PROCEDURE_BOOK_SHARED_TEMPLATE_SOURCE_NOT_APPROVED` | 409 | 승인 버전이 없는 절차집을 게시하려 함. `details` 는 없다 | [SOP 절차집 템플릿 공유 「API」](../CLE-SOP/CLE-SOP-TEMPLATE.md#api) |
| `PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_NOT_ALLOWED` | 422 | 새로 더하는 공유 대상 가운데 없는 워크스페이스나 요청한 사람이 편집자 이상이 아닌 워크스페이스가 있음. `details.workspaceIds` | [SOP 절차집 템플릿 공유 「API」](../CLE-SOP/CLE-SOP-TEMPLATE.md#api) |
| `PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_LIMIT_EXCEEDED` | 422 | 바꾼 뒤의 공유 대상이 50곳을 넘음. `details` 는 `{ limit }` 다 | [SOP 절차집 템플릿 공유 「API」](../CLE-SOP/CLE-SOP-TEMPLATE.md#api) |
| `PROCEDURE_BOOK_SHARED_TEMPLATE_DEFINITION_INVALID` | 422 | 공유 템플릿의 정의가 지금 서버의 형식에 맞지 않아 절차집을 만들 수 없음. `details` 는 없다. 만드는 사람이 고칠 수 없어서 `PROCEDURE_BOOK_DEFINITION_INVALID` 와 나눴다 | [SOP 절차집 템플릿 공유 「API」](../CLE-SOP/CLE-SOP-TEMPLATE.md#api) |
| `SOP_APPROVAL_NOT_PENDING` | 409 | 이미 결정 · 만료 · 종료됐거나 시한이 지났거나 실행이 끝난 승인 요청을 결정하려 함. `details.status` | [SOP 승인 요청 — 데이터 모델과 API 「API」](../CLE-SOP/CLE-SOP-APPROVAL-DATA.md#api) |
| `SOP_SCENARIO_REVISION_CONFLICT` | 409 | 요청의 `expectedRevision` 이 지금 시나리오 revision 과 다름. `details.currentRevision` | [SOP 시나리오 테스트 「에러」](../CLE-SOP/CLE-SOP-SCENARIO.md#에러) |
| `SOP_SCENARIO_RUN_IN_PROGRESS` | 409 | 워크스페이스에 끝나지 않은 시나리오 실행이 있음. `details.runId` · `details.procedureBookId` | [SOP 시나리오 테스트 「에러」](../CLE-SOP/CLE-SOP-SCENARIO.md#에러) |
| `SOP_SCENARIO_LIMIT_EXCEEDED` | 422 | 절차집의 시나리오 수가 [상한](../CLE-SOP/CLE-SOP-SCENARIO.md#상한)임 | [SOP 시나리오 테스트 「에러」](../CLE-SOP/CLE-SOP-SCENARIO.md#에러) |
| `SOP_AUTHORING_RUN_IN_PROGRESS` | 409 | 절차집에 끝나지 않은 작성 실행이 있음. `details.runId` | [SOP 작성 어시스턴트 「에러」](../CLE-SOP/CLE-SOP-AUTHOR.md#에러) |
| `SOP_AUTHORING_SOURCE_EMPTY` | 422 | 규정 문서에서 읽은 글이 없음. 스캔한 PDF 도 여기에 듦 | [SOP 작성 어시스턴트 「에러」](../CLE-SOP/CLE-SOP-AUTHOR.md#에러) |
| `SOP_AUTHORING_SOURCE_TOO_LONG` | 422 | 규정 문서의 글자 수나 PDF 쪽수가 [상한](../CLE-SOP/CLE-SOP-AUTHOR.md#상한)을 넘음. `details.unit` · `details.limit` | [SOP 작성 어시스턴트 「에러」](../CLE-SOP/CLE-SOP-AUTHOR.md#에러) |
| `SOP_AUTHORING_FILE_UNREADABLE` | 422 | 올린 파일을 글로 바꾸지 못함(손상 · 암호 · 인코딩 · 시한 · 메모리). `details.reason` | [SOP 작성 어시스턴트 「에러」](../CLE-SOP/CLE-SOP-AUTHOR.md#에러) |

`PROCEDURE_BOOK_DEFINITION_INVALID` 의 `details.errors[].code` 와 `PROCEDURE_BOOK_CHECK_FAILED` 의 `details.check.issues[].code` 는 이 카탈로그에 올리지 않는다. 표기 규칙도 다르다([절차집 항목 코드](CLE-API-ERRCODES.md#절차집-항목-코드)).

작성 어시스턴트의 다음 코드는 에러 응답이 아니라 작성 실행 조회 응답(200)의 제안 항목 `problems[].code` 에 실린다. 정의 문서는 모두 [제안의 모양](../CLE-SOP/CLE-SOP-AUTHOR-PROPOSAL.md#제안의-모양)이다.

| 코드 | 설명 |
| --- | --- |
| `SOP_AUTHORING_EVIDENCE_NOT_FOUND` | 제안 항목의 근거 문장을 원문에서 찾지 못함 |
| `SOP_AUTHORING_NUMBER_NOT_IN_EVIDENCE` | 제안 항목이 근거 문장에 없는 수를 씀. `params.numbers` |
| `SOP_AUTHORING_ITEM_NOT_FILLED` | 모델 호출이 끝내 실패했거나, 답이 형식에 맞지 않거나 끊겼거나, 호출 상한에 닿아 제안 항목의 칸을 채우지 못함 |
| `SOP_AUTHORING_ITEM_INVALID` | 만든 제안 항목이 정의 스키마에 맞지 않음 |

승인 요청 결정 API 는 공용 코드도 낸다. 뷰어가 결정하면 403 `EDITOR_REQUIRED` 다. 관리자만 결정하는 요청을 편집자가 결정하면 403 `ADMIN_REQUIRED` 다. 두 코드의 뜻은 [§6.2](CLE-API-ERRCODES-AUTH.md)에 있다.

절차집 템플릿 공유 API 도 공용 코드를 낸다. 공유 템플릿이 없거나 지금 워크스페이스와 공유되지 않았으면 404 `RESOURCE_NOT_FOUND` 다. 이름이나 설명이 길이를 넘거나 `sharedTemplateId` 를 `templateKey` · `files` 와 함께 주거나 공유 대상 목록의 형식이 틀리면 400 `VALIDATION_ERROR` 다. 게시와 공유 관리는 관리자 이상만 할 수 있어 편집자가 요청하면 403 `ADMIN_REQUIRED` 다.

## 6.27 SOP 도구 실행기

SOP 도구 실행기가 도구 호출 결과로 돌려주는 코드다. HTTP 응답과 `output.error.code` 로는 나가지 않는다. 도구 호출이 실패해도 노드는 error 포트로 가지 않기 때문이다. 코드는 처리 넘김 출력의 `detail` 과 추적 이벤트 `tool_call` 에 남는다([SOP 에이전트 노드 — 실행 「도구 실행기 코드」](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#도구-실행기-코드)). 다만 안내 문서 검색이 실패한 때의 코드는 추적 이벤트 [`knowledge`](../CLE-SOP/CLE-SOP-EVAL-TRACE-FIELDS.md#안내-문서-검색)에만 남는다.

- 이 절의 표는 HTTP 열 대신 `분류` 열을 둔다. 분류는 실행기 결과의 `errorClass` 다. 턴 처리는 코드가 아니라 분류를 보고 반응을 고른다.
- 코드 · 분류 · 나는 때의 정본은 [SOP 도구 실행기 — 역할 · 소유권 · 에러 분류 「실행기 코드」](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) 다. 이 표는 그 표의 코드와 분류를 그대로 등재한다.
- 메시지는 코드마다 정한 고정 문장이다. 외부 응답 본문 · 상대 메시지 · 인자 값은 넣지 않는다.
- `sourceCode` 는 분류의 근거가 된 실행 층 코드다. [워크플로우 바인딩](../CLE-SOP/CLE-SOP-TOOL-SERVICE-WF.md#실패)은 자식 실행의 `error.code` 다. 실행 층을 부르기 전에 끝난 실패와 `not_found` 에는 없다.
- `SOP_TOOL_AUTH_FAILED` · `SOP_TOOL_BINDING_INVALID` · `SOP_TOOL_CALL_INVALID` 는 이름과 맡는 범위가 달라 §3 예외 등록부에도 있다. `SOP_TOOL_AUTH_FAILED` 의 원인은 `sourceCode` 로 가른다.

| 코드 | 분류 | 설명 | 정의 문서 |
| --- | --- | --- | --- |
| `SOP_TOOL_NOT_FOUND` | `not_found` | 404, 소유자 불일치, principal 없음, 사전 조회의 `not_found`, `owner.path` 가 있는 읽기의 MCP `isError` 와 자식 실행의 실패 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_INVALID_INPUT` | `invalid_input` | 입력 규격, 참조 필드 출처, operation 입력, HTTP 자리표시자 값, 이메일 받는 주소의 출처 · 형식과 빈 제목 · 본문, MCP 규격 사본과 맞지 않는 인자, 비었거나 형 변환에 실패한 워크플로우 파라미터, 검색 인자 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_REJECTED` | `rejected` | 그 밖의 4xx, 읽기의 3xx, 메일 서버의 영구 거절, MCP 의 `-32601` · `-32602`, `owner.path` 가 없는 읽기의 `isError` | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_ALREADY_APPLIED` | `rejected` | Cafe24 클레임 생성 전 상태 확인에서 대상 품목이 이미 접수됨([클레임 상태 확인](../CLE-SOP/CLE-SOP-TOOL-SERVICE.md#클레임-상태-확인)) | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_AUTH_FAILED` | `auth` | 401 · 403, 연결 얻기 실패, 구성 코드, 읽기와 보내지 않은 쓰기의 `HTTP_BLOCKED`, `HTTP_ORIGIN_MISMATCH`, `EMAIL_HOST_BLOCKED`, 메일 서버의 로그인 거절, `MCP_HTTPS_REQUIRED` · `MCP_HOST_BLOCKED` · `MCP_AUTH_FAILED` | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_SCOPE_MISSING` | `auth` | Cafe24 권한 범위 부족(1단계 범위). 연결 얻기에서 실행 층 `scopeStatus` 가 `missing` | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_ROLE_DENIED` | `auth` | 역할이 겹치지 않음 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH` | `auth` | Cafe24 바인딩의 소유자 확인 · `$principal.userId` 에서 principal 출처가 없거나 연결의 쇼핑몰과 다름, 연결 맵의 `mallId` 가 없음([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)) | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_CONTRACT_NOT_FOUND` | `auth` | 승인 버전이나 계약이 없음 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_NO_CONNECTION` | `auth` | 서비스 유형의 연결이 없음 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_NO_WORKFLOW` | `auth` | 워크플로우 바인딩의 이름표에 고른 워크플로우가 없거나 워크스페이스에 없음. 턴을 시작할 때 걸리면 도구를 부르지 않고 노드의 error 포트로 `SOP_WORKFLOW_MISSING` 이 나감 | [워크플로우 바인딩 「실패」](../CLE-SOP/CLE-SOP-TOOL-SERVICE-WF.md#실패) |
| `SOP_TOOL_WORKFLOW_NOT_CALLABLE` | `auth` | 고른 워크플로우에 입력을 기다리는 노드가 있거나 재귀 깊이 한도를 넘음, 읽기의 자식 실행이 도중에 입력 대기를 냄 | 같음 |
| `SOP_TOOL_BINDING_INVALID` | `auth` | 바인딩 에러, 쓸 수 없는 조합(1단계 MakeShop 의 소유자 확인 · 쓰기, 읽기 계약의 이메일 · 웹훅 포함), 없는 operation, MCP 서버에 없는 도구나 인자를 받지 않게 바뀐 도구, 바인딩과 이름이 맞지 않는 워크플로우 파라미터 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_CALL_INVALID` | `auth` | 쓰기 계약에 실행 키가 없음 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_SEARCH_NOT_CONFIGURED` | `auth` | 승인 버전에 안내 문서 임베딩이 없거나 그 임베딩 설정을 지금 쓸 수 없음. 지식 저장소에서 찾는 계약이면 노드가 저장소를 고르지 않았거나 그 저장소를 찾거나 검색할 수 없음 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_UNAVAILABLE` | `unavailable` | 429, 읽기의 5xx, 읽기와 보내지 않은 쓰기의 상태 코드 없는 전송 실패, 메일 서버의 임시 거절, MCP 연결 · 목록 조회 실패와 끝난 세션, `owner.path` 가 없는 읽기에서 자식 실행의 실패 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_TIMEOUT` | `unavailable` | 시한. 요청을 보낸 쓰기 주 호출은 빼고 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_TARGET_BUSY` | `unavailable` | 대상 잠금 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_LEDGER_UNAVAILABLE` | `unavailable` | 호출 기록을 쓰지 못함 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_SEARCH_UNAVAILABLE` | `unavailable` | 검색어 임베딩을 만들지 못했거나 지식 저장소 검색이 실패함 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_UNKNOWN_OUTCOME` | `unknown_outcome` | 쓰기의 5xx · 3xx, 요청을 보낸 뒤 상태 코드도 거절 표시도 없이 끝난 쓰기(보낸 뒤 시한과 MCP 의 `isError` 포함), 자식 실행을 만든 뒤 성공하지 못한 쓰기 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_ALREADY_STARTED` | `unknown_outcome` | 같은 실행 키의 기록이 시작됨이나 결과 모름 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |
| `SOP_TOOL_OUTPUT_MISMATCH` | `output_mismatch` | 출력 규격 불일치, HTTP 와 출력이 있는 웹훅의 JSON 아닌 응답, 크기 한도를 넘은 MCP 응답 | [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) |

## Rationale

### SOP 도구 실행기 코드를 카탈로그 표에 올렸다

결정일: 2026-12-18

NERV Task `CLE-T-60X6AS` 다. v52 까지 부모 문서 §6.26 은 `SOP_TOOL_*` 를 표 아래 「아직 발행하지 않은 목록」 으로 적었다. 그런데 실행기는 SOP 에이전트 노드에 붙어 있고 실패한 호출의 코드를 처리 넘김 출력 `detail` 과 추적 이벤트에 이미 싣는다. 그래서 표에 올렸다.

- **규칙 8 을 따랐다.** 발행하는 코드는 모두 카탈로그에 올린다. 적용 범위는 프로젝트의 에러 코드 문자열 전체이고 HTTP 응답과 `output.error.code` 로 좁히지 않는다. 처리를 이어 받는 담당자는 이 값을 보고 무엇을 고칠지 정하므로(규칙 4) 제품 전체 목록에서 찾을 수 있어야 한다.
- **다른 곳으로 나가는 코드를 올린 선례가 있다.** §6.23 의 `INVALID_TOOL_ARGUMENTS` 는 LLM 의 `tool_result.error`, §6.25 는 SSE `error` 이벤트, §3 의 `HTTP_{status}` 는 통합 활동 로그로 나간다.
- **§6.26 과 절을 나눴다.** §6.26 은 HTTP 응답 코드라 열이 다르다. 한 절에 두면 「발행할 때 표로 옮긴다」 같은 문장이 두 표면에 함께 걸려 읽힌다. 그러면 처리 넘김 값을 error 포트 코드로 쓰지 않는다는 결정([SOP 에이전트 노드 — 실행](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#도구-실행기-코드는-error-포트-코드로-쓰지-않는다))과 어긋나 보인다.
- **표는 정본을 옮긴다.** 코드 · 분류 · 나는 때는 [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드) 가 정하고 이 절은 등재만 한다. 백엔드 테스트(`sop-tool-codes.spec.ts`)가 코드 표, 정본 표, 이 절의 표를 견준다.
- 기각: 카탈로그에 올리지 않고 정본 표만 두는 안. 규칙 8 에 처리 넘김 값의 예외를 새로 만들어야 하고 제품 전체 목록이라는 카탈로그의 선언과 어긋난다.
- 기각: §6.22 통합 노드 절에 표면으로 더하는 안. §6.22 는 통합 노드의 `output.error.code` 다. 실행기 코드는 나가는 곳과 받는 쪽이 다르다. 통합 실행 층 코드를 분류로 다시 묶은 값이라 원래 코드는 `sourceCode` 로 따로 실린다.
- 기각: 표 아래 목록으로 그대로 두는 안. 규칙 9 단서는 아직 발행하지 않은 코드의 자리이고 이 코드는 이미 나간다.

### SOP 에이전트 영역의 두 절을 이 하위 문서로 옮겼다

결정일: 2026-12-18

부모 문서는 본문이 20,000자 한도에 붙어 있어 §6.27 표를 더할 자리가 없었다. 다른 영역처럼 카탈로그 표를 하위 문서로 옮기고 부모 문서에는 규칙과 공통 결정만 남겼다. 절 번호는 부모 문서의 번호를 그대로 쓴다. §6.26 을 절 앵커로 가리키는 문서가 없어 부모 문서에 제목을 남기지 않았다.

### 가져오기 시간 초과에 새 코드를 만들었다

결정일: 2026-12-19

NERV Task `CLE-T-17CZN9` 다. 절차집 YAML 을 처리하는 시간에 상한을 두면서 422 `PROCEDURE_BOOK_IMPORT_TIMEOUT` 을 만들었다. 상한 값과 잰 시간은 [가져오기 한도의 값을 이렇게 정했다](../CLE-SOP/CLE-SOP-BOOK-SCHEMA.md#가져오기-한도의-값을-이렇게-정했다)에 있다.

- **4xx 다.** 올바른 파일은 상한의 10분의 1도 쓰지 않는다. 상한을 넘기는 것은 같은 키가 수만 번 되풀이되는 것 같은 입력이고 고칠 수 있는 사람은 파일을 보낸 편집자다. 이름이 `_TIMEOUT` 으로 끝나도 상대 서버가 늦은 것이 아니다.
- **새 조건이다(규칙 6).** 클라이언트가 할 일이 「파일을 고쳐 다시 보낸다」라서 기존 코드와 안내가 다르다.
- 기각: 400 `PROCEDURE_BOOK_DEFINITION_INVALID`. 이 코드는 틀린 위치 목록을 함께 준다. 처리를 멈췄으면 위치를 모르고 정의가 틀렸는지도 확인하지 못했다.
- 기각: 413 `PAYLOAD_TOO_LARGE`. 본문이 한도보다 작아도 시간을 넘긴다.
- 기각: 503 · 504. 다시 보내면 된다는 뜻으로 읽혀서 같은 무거운 파일이 되풀이해 들어온다. 5xx 는 서버 장애 경보에도 잡힌다.
