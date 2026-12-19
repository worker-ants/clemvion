---
id: "CLE-SOP-TOOL"
title: "SOP 도구 실행기"
type: "feature"
version: 4
status: "approved"
requirements: ["REQ-SOPTOOL-001", "REQ-SOPTOOL-002", "REQ-SOPTOOL-003", "REQ-SOPTOOL-004", "REQ-SOPTOOL-005", "REQ-SOPTOOL-006", "REQ-SOPTOOL-007", "REQ-SOPTOOL-008", "REQ-SOPTOOL-009", "REQ-SOPTOOL-010", "REQ-SOPTOOL-011", "REQ-SOPTOOL-012", "REQ-SOPTOOL-013", "REQ-SOPTOOL-014", "REQ-SOPTOOL-015", "REQ-SOPTOOL-016", "REQ-SOPTOOL-017", "REQ-SOPTOOL-018", "REQ-SOPTOOL-019", "REQ-SOPTOOL-020", "REQ-SOPTOOL-021", "REQ-SOPTOOL-022", "REQ-SOPTOOL-023", "REQ-SOPTOOL-024", "REQ-SOPTOOL-025", "REQ-SOPTOOL-026", "REQ-SOPTOOL-027", "REQ-SOPTOOL-028", "REQ-SOPTOOL-029", "REQ-SOPTOOL-030", "REQ-SOPTOOL-031", "REQ-SOPTOOL-032", "REQ-SOPTOOL-033", "REQ-SOPTOOL-034", "REQ-SOPTOOL-035", "REQ-SOPTOOL-036", "REQ-SOPTOOL-037", "REQ-SOPTOOL-039", "REQ-SOPTOOL-040", "REQ-SOPTOOL-041", "REQ-SOPTOOL-042", "REQ-SOPTOOL-043", "REQ-SOPTOOL-044", "REQ-SOPTOOL-045", "REQ-SOPTOOL-046", "REQ-SOPTOOL-047"]
basis_superseded: false
parent: "CLE-SOP"
ancestors: ["CLE-VISION", "CLE-SOP"]
area: "CLE-SOP"
content_hash: "0e06561efc27fefa3e80f6ef95f93df6942c12c037625586167e4fceb1696fb9"
read_as: "approved_fallback"
task: "CLE-T-YGSP3Y"
source_paths: []
mirror_sha256: "269d889745626627e57f631f679bbfdd4e39538e38155cbe3ebf2e8827af21ff"
etag: "sha256-9e41cd5172577bcd7f760d45de8a557bd4966862b156373e0c9b3dd568505015"
---
## 개요

SOP 도구 실행기는 [SOP 턴 처리](CLE-SOP-TURN.md)의 runner 가 도구 계약을 부를 때 쓰는 백엔드 서비스다. 노드가 아니다. runner 의 [`ToolPort`](CLE-SOP-TURN-RESIL.md#포트)를 구현하고 [절차집](CLE-SOP-BOOK.md) 승인 버전에 적힌 바인딩대로 Cafe24 · MakeShop operation 이나 HTTP 요청을 부른다. 상위 영역은 [SOP 에이전트](CLE-SOP.md)다.

이 문서는 runner 가 보는 실행기 인터페이스의 정본이다. 입력과 결과의 모양, 에러 분류 일곱 가지, 실행 순서를 이 문서와 하위 문서가 정한다. runner 가 결과에 어떻게 반응하는지는 [확인 · 실행 · 처리 넘김](CLE-SOP-TURN-HITL.md)이 정한다.

1단계 첫 적용 대상은 Cafe24 쇼핑몰이다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)). 주문 조회 · 반품 요청처럼 소유자 확인이 필요한 도구도 Cafe24 바인딩으로 부른다. 소유자는 HMAC 고객 식별로 만든 principal 로 확인한다. 그 회원 ID 는 서드파티 Cafe24 앱의 서버가 서명한 `member_id` 다. MakeShop 바인딩은 1단계에서 소유자 확인이 필요 없는 읽기 계약에만 쓴다([1단계 범위](CLE-SOP-TOOL-SERVICE.md#1단계-범위)).

| 말 | 뜻 |
| --- | --- |
| 도구 계약 | 절차집 `tools` 의 항목 하나. 입력 · 출력 규격, 접근 범위(`access`), 종류(`type`)를 적는다 |
| 읽기 계약 · 쓰기 계약 | `type` 이 `read` 인 계약과 `create` · `update` · `delete` 인 계약 |
| 바인딩 | 계약을 HTTP 요청이나 Cafe24 · MakeShop operation 에 잇는 정의. `binding { service, operation, params, output, owner }` |
| principal | 엔진이 검증된 고객 식별로 만들어 노드가 넘긴 고객. 실행기는 회원 ID(`userId`)와 출처(`source`)를 쓴다 |
| 실행 층 | [연동 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md). 실행기의 외부 호출은 모두 이 층으로 간다 |
| 실행 키 | 생성 · 수정 action 한 번을 가리키는 키(`actionKey`). 턴을 다시 처리해도 바뀌지 않는다 |

## 다른 문서와 나눈 일

| 일 | 정본 |
| --- | --- |
| 계약 · 바인딩 · 값 식의 형식 | [절차집 — 정의 형식](CLE-SOP-BOOK-SCHEMA.md) |
| 승인 때 바인딩 검사(operation 존재, 응답 예시 경로, 사전 조회 대상) | [절차집 — 승인 검증](CLE-SOP-BOOK-CHECK.md) |
| 개념 · 안내 문서 임베딩 저장 | [절차집 「임베딩 저장」](CLE-SOP-BOOK.md#임베딩-저장) |
| 값 출처 태그, principal 을 정하는 규칙 | [값 출처와 검증](CLE-SOP-TURN-VALID.md) |
| 실행 키 구성, 분류별 반응, 결과 확인 조회(`outcomeCheck`) | [한도 · 체크포인트 · 모듈 경계](CLE-SOP-TURN-RESIL.md), [확인 · 실행 · 처리 넘김](CLE-SOP-TURN-HITL.md) |
| operation 찾기, 부수효과 판정, 전송, 자격 증명, 사설망 차단, 활동 로그 쓰기, 시한과 취소 구분, 요청을 보냈는지 표시(`requestSent`), 권한 범위 판정 값 | [연동 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md) |
| 연결 맵 설정, 노드 저장 때 권한 범위 · 회원 ID 출처 경고, 에러 코드 카탈로그 등록 | [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md) |
| 추적 이벤트 `tool_call` 의 필드 | [추적 이벤트](CLE-SOP-EVAL-TRACE.md) |
| 고객 식별 서명 검증과 회원 ID 출처. 1단계는 `hmac` 하나 | [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md) |

## 출시 단계별 범위

| 출시 단계 | 실행기가 하는 일 | 요구사항 |
| --- | --- | --- |
| 0단계 | 인터페이스, 실행 순서 전체, HTTP 바인딩, 역할 · 소유권 확인, 에러 분류, 실행 키 호출 기록 | REQ-SOPTOOL-001 ~ 011(009 는 배열 · 객체 입력 제외), 013 ~ 022, 024 ~ 032, 034 ~ 036, 039 ~ 041 |
| 1단계 | dry-run, 대상 잠금, Cafe24 [소유자 도구](CLE-SOP-TOOL-SERVICE.md#cafe24-소유자-도구)(회원 ID 대조 · [출처 대조](CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인) · [클레임 상태 확인](CLE-SOP-TOOL-SERVICE.md#클레임-상태-확인))와 [쓰기 계약](CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)(429 재전송 끄기), [배열 · 객체 입력](CLE-SOP-BOOK-SCHEMA.md#배열--객체-입력) 매핑, MakeShop 읽기 계약, Cafe24 권한 범위 확인, 안내 문서 검색 | REQ-SOPTOOL-009 의 배열 · 객체 입력, 012, 023, 033, 037, 042 ~ 047 |
| 2단계 이후 | MakeShop 쓰기 계약과 소유자 확인, MCP 바인딩 | [2단계에서 다룰 것](CLE-SOP-TOOL-SERVICE.md#2단계에서-다룰-것), [영역 문서의 범위 밖](CLE-SOP.md#범위-밖) |

## 호출 인터페이스

```ts
interface SopToolCall {
  workspaceId: string;
  bookVersionId: string;
  contractId: string;
  args: Record<string, { value: unknown; source: SopValueSource }>;
  principal: { userId: string; source: { service: 'cafe24'; mallId: string } | null } | null;
  connections: Partial<Record<'cafe24' | 'makeshop' | 'http',
    { integrationId: string; fromExpression: boolean; mallId?: string }>>;
  dryRun: boolean;
  signal: AbortSignal;
  actionKey?: { executionId: string; nodeId: string; caseId: string; pendingActionId: string };
  targetKey?: string[];
  nodeExecutionId: string;
  workflowId: string;
  nodeId: string;
}

type SopToolResult = (SopToolSuccess | SopToolFailure) & {
  effect: 'read' | 'create' | 'update' | 'delete';
  owner: { required: boolean; method: 'path' | 'check' | null;
           result: 'matched' | 'mismatched' | 'no_principal' | null };
  dryRun: boolean;
  durationMs: number;
  calls: SopToolCallRecord[];
};

interface SopToolSuccess { ok: true; output: Record<string, unknown>; replayed: boolean; droppedRows: number }
interface SopToolFailure { ok: false; errorClass: SopErrorClass; code: string; message: string;
                           sourceCode?: string; retryAfterMs?: number }
```

### 입력

| 필드 | 뜻 |
| --- | --- |
| `workspaceId` | 실행의 워크스페이스. 승인 버전과 연결이 이 워크스페이스에 속해야 한다 |
| `bookVersionId` | 턴이 쓰는 승인 버전 ID(`procedure_book_version.id`). 실행기는 그 버전의 `compiled` 를 읽는다 |
| `contractId` | 부를 도구 계약 ID |
| `args` | 계약 입력 필드마다 값과 출처 태그. 태그 목록은 [값 출처와 검증](CLE-SOP-TURN-VALID.md#값-출처-태그)이 정한다 |
| `principal` | 엔진이 `verified=true` 인 고객 식별에서만 만들어 노드를 거쳐 넘긴다([값 출처와 검증](CLE-SOP-TURN-VALID.md#principal)). 실행기는 서명을 다시 검증하지 않는다. 없으면 null. `source` 는 회원 ID 가 속한 쇼핑몰이고 트리거 출력 `identity.source` 그대로다([회원 ID 출처](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md#회원-id-출처)). `method` 는 실행기가 쓰지 않는다 |
| `connections` | 노드 설정의 서비스 유형별 연결. `fromExpression` 은 설정 값이 표현식이었는지이고 개인 통합 사용 판정에 쓴다. `mallId` 는 Cafe24 연결에만 있는 쇼핑몰 ID 다. 노드가 연결 행의 평문 `mall_id` 열([통합 데이터](../CLE-INT/CLE-INT-DATA.md))에서 읽어 넣는다. [출처 대조](CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)에 쓰고 `acquire` 전에 대조하므로 dry-run 에서도 같다 |
| `dryRun` | dry-run 실행인가 |
| `signal` | runner 가 도구 호출 시한(기본 30초)으로 만든 신호. 엔진이 턴에 신호를 넘기는 경우 그 신호와 묶는다(지금은 넘기는 쪽이 없다). 시한으로 끊기면 중단 이유가 `TimeoutError` 다 |
| `actionKey` | 실행 키. 쓰기 계약이면 꼭 있어야 하고 읽기 계약에서는 쓰지 않는다. 구성은 [실행 키](CLE-SOP-TURN-RESIL.md#실행-키)가 정한다 |
| `targetKey` | action 의 `idempotencyKey` 가 가리키는 필요 값을 그 순서대로 문자열로 넣은 목록. 없으면 대상 잠금을 하지 않는다 |
| `nodeExecutionId` · `workflowId` · `nodeId` | 활동 로그 귀속과 서버 경고 로그 |

### 결과

| 필드 | 뜻 |
| --- | --- |
| `ok` | 성공인가 |
| `output` | 성공이면 계약 출력 필드만 싣는다. 목록 계약의 행은 `output.rows` 다. `internal` 필드도 싣고 LLM 입력에서 빼는 일은 runner 가 한다 |
| `replayed` | 같은 실행 키로 성공한 기록의 출력을 다시 돌려줬는가 |
| `droppedRows` | 소유자가 달라 뺀 목록 행 수 |
| `errorClass` | `not_found` · `invalid_input` · `rejected` · `auth` · `unavailable` · `unknown_outcome` · `output_mismatch` 가운데 하나 |
| `code` · `message` | 실행기 코드(`SOP_TOOL_*`)와 코드마다 정한 고정 문장. 외부 응답 원문은 싣지 않는다 |
| `sourceCode` | 분류의 근거가 된 실행 층 코드. `not_found` 에는 싣지 않는다 |
| `retryAfterMs` | 429 응답의 `Retry-After` |
| `effect` | 계약의 `type` |
| `owner` | [추적 이벤트의 도구 호출](CLE-SOP-EVAL-TRACE.md#도구-호출) `owner` 와 같은 모양. `required` 는 `access: owner` 인가, `method` 는 쓴 확인 방법, `result` 는 대조 결과다 |
| `dryRun` | 모의 응답인가. dry-run 실행이어도 실제로 보낸 읽기 호출은 false 다 |
| `durationMs` | 실행기에 들어가서 나올 때까지 걸린 시간 |
| `calls` | 아래 「외부 호출 기록」 |

- `owner` 와 `calls` 는 추적용이다. runner 는 이 둘을 LLM 입력과 응답 작성 재료에 넣지 않는다. 남의 대상과 없는 대상이 고객 응답에서 갈리지 않게 하기 위해서다.
- 예외는 신호의 중단 하나다. 신호가 시한이 아닌 이유로 끊기면 실행 층이 던진 취소 예외를 그대로 다시 던진다. 끝낼 상태는 엔진이 중단 이유로 가른다([노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md#취소-에러-분류)).
- 그 밖의 실패는 시한과 구성 문제를 포함해 모두 결과로 돌려준다.

### 외부 호출 기록

| 필드 | 뜻 |
| --- | --- |
| `purpose` | `owner_check`(사전 조회) · `state_check`(클레임 상태 확인) · `main`(주 호출) |
| `contractId` | 그 호출의 계약. 사전 조회면 조회 계약이고 상태 확인이면 그 확인을 부른 쓰기 계약이다(`operation` 은 `order_items_list`) |
| `service` · `operation` | 서비스 유형과 operation ID. HTTP 는 메서드와 경로 템플릿이다 |
| `outcome` | `response`(응답을 받음) · `mocked`(모의 응답으로 대신함) · `failed`(실행 층 실패) |
| `status` · `code` | 응답 상태 코드와 실행 층 실패 코드 |
| `durationMs` | 실행 층 호출에 걸린 시간 |

- 주 호출 전에 끝났거나 같은 실행 키의 성공 기록을 되돌려 준 실행기 호출에는 `main` 기록이 없다. 사전 조회나 상태 확인을 보냈으면 그 기록만 있다.

## 실행 7단계

| 단계 | 하는 일 | 걸리면 | 상세 |
| --- | --- | --- | --- |
| 1 계약 · 바인딩 찾기 | 승인 버전에서 계약과 바인딩을 찾고 서비스 유형으로 연결을 고른다 | `auth` | [계약과 연결 찾기](CLE-SOP-TOOL-STEPS.md#1단계-계약과-연결-찾기) |
| 2 역할 · 소유권 | principal 과 역할을 본다. Cafe24 소유자 확인이면 회원 ID 출처를 대조하고 `owner.check` 가 있으면 사전 조회를 부른다 | `not_found` · `auth` · 사전 조회의 분류 | [소유권](CLE-SOP-TOOL-OWNER.md#소유권) |
| 3 입력 매핑 · 규격 검사 | 인자를 계약 입력 규격과 참조 필드 출처로 검사하고 값 식을 풀어 operation 입력이나 HTTP 요청을 만든다 | `invalid_input` · `auth` | [입력 매핑](CLE-SOP-TOOL-STEPS.md#3단계-입력-매핑과-규격-검사) |
| 4 dry-run | dry-run 실행에서 실행 층이 쓰기로 판정한 호출을 모의 응답으로 대신한다 | 없음 | [dry-run](CLE-SOP-TOOL-STEPS.md#4단계-dry-run) |
| 5 실행 층 호출 | 쓰기면 호출 기록을 열고 실행 층 `run` 으로 보낸다. Cafe24 쓰기는 429 재전송을 끄고 클레임 생성이면 먼저 품목 상태를 확인한다 | 실행 층 결과대로, 이미 접수면 `rejected` | [실행 층 호출](CLE-SOP-TOOL-CALL.md#5단계-실행-층-호출) |
| 6 응답 매핑 · 출력 검증 | `owner.path` 를 대조하고 응답에서 계약 출력만 옮겨 규격을 검사한다 | `not_found` · `output_mismatch` | [응답 매핑](CLE-SOP-TOOL-STEPS.md#6단계-응답-매핑과-출력-검증) |
| 7 에러 분류 · 활동 로그 | 실패를 일곱 분류로 나누고 호출 기록을 끝맺는다. 활동 로그는 5단계에서 실행 층이 쓴다 | | [에러 분류](CLE-SOP-TOOL-OWNER.md#에러-분류), [활동 로그](CLE-SOP-TOOL-CALL.md#활동-로그) |

- 2단계의 사전 조회는 조회 계약을 같은 7단계로 부른다. 깊이는 한 단계다.
- 실행기는 실패한 호출을 다시 보내지 않는다. 다시 부를지는 runner 가 분류와 절차의 `failure.retries` 로 정한다.
- 결과를 모르는 쓰기는 실행기가 확인하지 않는다. runner 가 action 의 결과 확인 조회(`outcomeCheck`)로 읽기 계약을 다시 부른다.

## 0단계 완료 확인

0단계는 가짜 HTTP 쇼핑몰 서버와 실제 실행 층으로 아래를 확인하면 끝난다. Cafe24 는 쓰지 않는다. 시험용 절차집에는 아래 계약 둘을 둔다.

```yaml
tools:
  - id: orders.get
    type: read
    access: owner
    owner: { class: 주문, via: customerId }
    requiredRoles: [customer]
    input: { 주문번호: { kind: string } }
    output: { 주문번호: { kind: string }, 상태: { kind: string }, 금액: { kind: number } }
    binding:
      service: http
      method: GET
      path: /orders/{orderNo}
      params: { path: { orderNo: $input.주문번호 } }
      responseExample: { orderNo: A-100, customerId: c-1, status: delivered, amount: 32000 }
      output: { 주문번호: orderNo, 상태: status, 금액: amount }
      owner: { path: customerId }
  - id: orders.createReturn
    type: create
    access: owner
    owner: { class: 주문, via: customerId }
    requiredRoles: [customer]
    input: { 주문번호: { kind: string } }
    output: { 접수번호: { kind: string } }
    binding:
      service: http
      method: POST
      path: /orders/{orderNo}/returns
      params: { path: { orderNo: $input.주문번호 }, body: { reason: customer_request } }
      responseExample: { returnId: R-1 }
      output: { 접수번호: returnId }
      owner: { check: orders.get, params: { 주문번호: $input.주문번호 } }
```

가짜 서버는 `A-100` 을 고객 `c-1` 의 주문으로, `B-200` 을 고객 `c-2` 의 주문으로 돌려주고 `X-404` 에는 404 를 준다. 가짜 서버가 로컬 주소라서 시험 환경은 [사설망 차단](../CLE-NODE-INT/CLE-NODE-INT-COMMON-ERROR.md#사설망-차단)의 허용 설정을 켠다.

| 시나리오 | 기대 |
| --- | --- |
| 본인 주문 조회 | principal `c-1` 이 `A-100` 으로 `orders.get` 을 부른다. 서버에 GET 이 한 번 간다. 결과는 성공이고 `output` 에는 계약 출력 필드 셋만 있다. `owner.result` 는 `matched` 다. 활동 로그가 한 줄 생긴다 |
| 다른 회원의 주문 조회 | principal `c-1` 이 `B-200` 으로 부른다. 결과는 `not_found` 이고 `output` 이 없다. 코드와 메시지는 `X-404` 를 부른 결과와 같다 |
| 다른 회원의 주문 반품 접수 | principal `c-1` 이 `B-200` 으로 `orders.createReturn` 을 실행 키와 함께 부른다. 사전 조회 GET 만 가고 `not_found` 로 끝난다. POST 가 가지 않고 호출 기록도 생기지 않는다 |

같은 시험에서 아래 둘도 본다.

- principal 없이 `orders.get` 을 부르면 요청 없이 `not_found` 다.
- principal `c-1` 이 `A-100` 의 반품 접수를 같은 실행 키로 두 번 부르면 POST 는 한 번만 가고 두 번째 결과는 `replayed: true` 다.

## 요구사항

- REQ-SOPTOOL-001 WHEN runner 가 도구 계약 하나를 부르면 THE SYSTEM SHALL 계약 · 바인딩 찾기, 역할 · 소유권, 입력 매핑 · 규격 검사, dry-run, 실행 층 호출, 응답 매핑 · 출력 검증, 에러 분류 순서로 처리하고 앞 단계가 실패하면 뒤 단계를 하지 않는다
- REQ-SOPTOOL-002 WHEN 실행기가 결과를 돌려주면 THE SYSTEM SHALL 성공이면 계약 출력을, 실패면 일곱 분류 가운데 하나와 실행기 코드를 싣고 계약 종류(`effect`) · 소유자 확인(`owner`) · 모의 여부(`dryRun`) · 소요 시간(`durationMs`) · 외부 호출 기록(`calls`)을 함께 싣는다
- REQ-SOPTOOL-003 WHEN 취소가 아닌 이유로 실패하면 THE SYSTEM SHALL 예외를 던지지 않고 실패 결과로 돌려주며 계약 없음 · 연결 없음 · 바인딩 에러 · 실행 키 없음 같은 구성 문제는 `auth` 로 분류한다
- REQ-SOPTOOL-004 WHEN 0단계 시험이 본인 주문번호로 HTTP 바인딩 주문 조회 계약을 부르면 THE SYSTEM SHALL 실행 층으로 가짜 HTTP 쇼핑몰 서버를 한 번 부르고 계약 출력 필드만 담은 성공 결과를 돌려주며 활동 로그를 한 줄 남긴다
- REQ-SOPTOOL-005 WHEN 0단계 시험이 다른 회원의 주문번호로 HTTP 바인딩 주문 조회 · 반품 접수 계약을 부르면 THE SYSTEM SHALL 없는 주문과 같은 코드 · 메시지의 `not_found` 를 돌려주고 반품 생성 요청은 보내지 않는다
- REQ-SOPTOOL-006 WHEN 계약을 찾으면 THE SYSTEM SHALL 입력의 승인 버전이 그 워크스페이스 절차집의 승인 버전일 때만 그 버전의 컴파일 결과에서 찾고 버전이나 계약이 없으면 외부 호출 없이 `auth`(`SOP_TOOL_CONTRACT_NOT_FOUND`)를 돌려준다
- REQ-SOPTOOL-007 WHEN 바인딩의 서비스 유형에 맞는 연결이 연결 맵에 없으면 THE SYSTEM SHALL 외부 호출 없이 `auth`(`SOP_TOOL_NO_CONNECTION`)를 돌려준다
- REQ-SOPTOOL-008 WHEN 연결을 얻으면 THE SYSTEM SHALL 통합 노드와 같은 워크스페이스 확인 · 통합 조회 · 개인 통합 사용 판정을 거치고 실패하면 요청을 보내지 않고 `auth` 를 돌려준다
- REQ-SOPTOOL-009 WHEN 바인딩의 값 식을 풀면 THE SYSTEM SHALL `$input.<필드>` 는 그 인자의 값, `$principal.userId` 는 principal 의 회원 ID, 리터럴은 적힌 값으로 넣고 배열 · 객체 종류 operation 입력에 적힌 JSON 값은 잎 값마다 같은 규칙으로 풀며 값이 없는 선택 입력은 operation 입력에서 빼고 잎이면 배열 원소 안에서도 그 키를 뺀다
- REQ-SOPTOOL-010 WHEN 인자가 계약 입력 규격의 필수 여부 · 종류 · 선택지에 맞지 않으면 THE SYSTEM SHALL 외부 호출 없이 `invalid_input` 을 돌려준다
- REQ-SOPTOOL-011 WHEN 이름이 개념 체계 클래스의 `identifier` 와 같은 계약 입력 필드의 인자 출처가 `user` · `api` · `previous-output` 이 아니면 THE SYSTEM SHALL 외부 호출 없이 `invalid_input` 을 돌려준다
- REQ-SOPTOOL-012 WHEN dry-run 실행에서 실행 층이 호출을 쓰기로 판정하면 THE SYSTEM SHALL 그 호출을 보내지 않고 계약 출력 규격으로 만든 모의 응답과 `dryRun: true` 를 돌려주며 연결을 얻지 않고 호출 기록 · 활동 로그를 남기지 않는다
- REQ-SOPTOOL-013 WHEN 응답 경로를 읽으면 THE SYSTEM SHALL 실행 층이 돌려준 응답 본문을 뿌리로 점과 `[n]` 을 따라가고 경로가 끊기면 값이 없는 것으로 본다
- REQ-SOPTOOL-014 WHEN 2xx 응답을 받으면 THE SYSTEM SHALL 바인딩의 출력 매핑과 행 매핑에 적힌 필드만 계약 출력으로 옮기고 응답의 다른 필드는 결과에 싣지 않는다
- REQ-SOPTOOL-015 WHEN 2xx 응답에서 옮긴 값이 계약 출력 규격의 필수 여부 · 종류 · 선택지에 맞지 않으면 THE SYSTEM SHALL `output_mismatch` 를 돌려준다
- REQ-SOPTOOL-016 WHEN 목록을 돌려주는 operation 이나 HTTP 요청을 부르면 THE SYSTEM SHALL 실행기 호출 한 번에 한 페이지만 부르고 다음 페이지를 따라가지 않는다
- REQ-SOPTOOL-017 WHEN 외부 호출을 하면 THE SYSTEM SHALL 실행 층의 `run` 을 dry-run 모드 · 계약 종류로 정한 부수효과 · 입력 신호와 함께 부르고 실패한 호출을 실행기가 다시 보내지 않으며 쓰기 계약은 runner 가 같은 실행 키로 다시 부를 때만 다시 보낸다
- REQ-SOPTOOL-018 WHEN 쓰기 계약을 실행 키 없이 부르면 THE SYSTEM SHALL 외부 호출 없이 `auth`(`SOP_TOOL_CALL_INVALID`)를 돌려준다
- REQ-SOPTOOL-019 WHEN 쓰기 계약의 주 호출을 보내기 전이면 THE SYSTEM SHALL 실행 키로 시작 기록을 턴 체크포인트와 따로 커밋되는 실행기 저장소에 남기고 남기지 못하면 보내지 않고 `unavailable` 을 돌려준다
- REQ-SOPTOOL-020 WHEN 같은 실행 키의 기록이 시작됨이나 결과 모름이면 THE SYSTEM SHALL 다시 보내지 않고 `unknown_outcome`(`SOP_TOOL_ALREADY_STARTED`)을 돌려준다
- REQ-SOPTOOL-021 WHEN 같은 실행 키의 기록이 성공이면 THE SYSTEM SHALL 주 호출을 보내지 않고 기록한 출력을 `replayed: true` 로 돌려준다
- REQ-SOPTOOL-022 WHEN 쓰기 호출이 끝나면 THE SYSTEM SHALL 성공은 성공으로, `unknown_outcome` 과 쓰기의 `output_mismatch` 는 결과 모름으로, 그 밖의 실패는 실행하지 않음으로 기록하고 실행하지 않음 기록의 실행 키로 다시 부르면 다시 보낸다
- REQ-SOPTOOL-023 WHEN 대상 키가 같은 다른 실행 키의 쓰기 기록이 시작됨이나 결과 모름이고 잠금 시간 안에 시작됐으면 THE SYSTEM SHALL 보내지 않고 `unavailable`(`SOP_TOOL_TARGET_BUSY`)을 돌려준다
- REQ-SOPTOOL-024 WHEN 입력 신호가 시한으로 끊기면 THE SYSTEM SHALL 읽기 계약과 주 호출 요청을 보내기 전에 끊긴 쓰기 계약은 `unavailable` 로, 실행 층이 주 호출 요청을 보냈다고 알린(`requestSent: true`) 쓰기 계약은 `unknown_outcome` 으로 돌려준다
- REQ-SOPTOOL-025 WHEN 입력 신호가 시한이 아닌 이유로 끊기면 THE SYSTEM SHALL 결과를 만들지 않고 취소 예외를 다시 던지며 주 호출을 시작한 쓰기의 기록은 시작됨으로 둔다
- REQ-SOPTOOL-026 WHEN 실행 층이 통합을 받은 뒤 사전 조회 · 주 호출이 끝나면 THE SYSTEM SHALL 실행 층이 호출마다 그 노드 실행으로 귀속한 활동 로그를 남기게 하고 시한으로 끊긴 호출은 요청을 보냈을 때만 남기며 모의 응답으로 대신한 호출과 시한이 아닌 중단으로 끊긴 호출에는 남기지 않는다
- REQ-SOPTOOL-027 WHEN 계약에 `requiredRoles` 가 있으면 THE SYSTEM SHALL principal 의 역할과 하나라도 겹칠 때만 부르고 겹치지 않으면 외부 호출 없이 `auth`(`SOP_TOOL_ROLE_DENIED`)를 돌려주며 1단계 범위의 운영 실행기는 principal 에 `customer` 역할 하나만 붙인다
- REQ-SOPTOOL-028 WHEN `access: owner` 계약이나 `$principal.userId` 를 쓰는 바인딩을 principal 없이 부르면 THE SYSTEM SHALL 외부 호출 없이 `not_found` 를 돌려준다
- REQ-SOPTOOL-029 WHEN 바인딩에 `owner.check` 가 있으면 THE SYSTEM SHALL 주 계약의 입력 매핑 전에 그 조회 계약을 같은 principal · 연결 · dry-run 여부 · 신호로 부르고 조회가 성공하지 않으면 주 호출을 보내지 않고 조회 결과의 분류를 돌려준다
- REQ-SOPTOOL-030 WHEN `owner.path` 값을 principal 과 견주면 THE SYSTEM SHALL 문자열은 그대로, 안전 범위의 정수는 10진 문자열로 바꿔 회원 ID 와 정확히 같을 때만 맞다고 보고 그 밖의 값은 불일치로 본다
- REQ-SOPTOOL-031 WHEN 목록 계약의 행에서 `owner.path` 가 맞지 않으면 THE SYSTEM SHALL 그 행만 빼고 뺀 수를 `droppedRows` 에 싣는다
- REQ-SOPTOOL-032 WHEN `access: owner` 인 쓰기 계약의 바인딩에 `owner.check` 가 없으면 THE SYSTEM SHALL 외부 호출 없이 `auth`(`SOP_TOOL_BINDING_INVALID`)를 돌려준다
- REQ-SOPTOOL-033 WHEN 1단계 범위에서 MakeShop 바인딩이 `access: owner` 계약에 쓰이거나 바인딩에 `owner` 가 있거나 `$principal.userId` 를 쓰면 THE SYSTEM SHALL 외부 호출 없이 `auth`(`SOP_TOOL_BINDING_INVALID`)를 돌려준다
- REQ-SOPTOOL-034 WHEN `not_found` 를 돌려주면 THE SYSTEM SHALL 대상이 없을 때와 소유자가 다를 때와 principal 이 없을 때 같은 코드 · 메시지를 쓰고 `sourceCode` 를 싣지 않는다
- REQ-SOPTOOL-035 WHEN 실행 층 결과가 실패면 THE SYSTEM SHALL 상태 코드와 실행 층 코드로 분류표에 따라 분류하고 근거 코드를 `sourceCode` 에 싣는다
- REQ-SOPTOOL-036 WHEN 쓰기 호출이 5xx 나 실행 층이 따라가지 않은 3xx 를 받거나 요청을 보낸 뒤(`requestSent: true`) 상태 코드 없이 실패하면 THE SYSTEM SHALL `unknown_outcome` 을 돌려주고 요청을 보내지 않은(`requestSent: false`) 실패는 `unknown_outcome` 으로 돌려주지 않는다
- REQ-SOPTOOL-037 WHEN Cafe24 연결의 권한 범위에 operation 의 권한 범위가 없으면 THE SYSTEM SHALL 요청을 보내지 않고 `auth`(`SOP_TOOL_SCOPE_MISSING`)를 돌려준다
- REQ-SOPTOOL-039 WHEN HTTP 바인딩의 요청을 조립하면 THE SYSTEM SHALL 자리표시자 값을 경로 조각 하나로 인코딩하고 빈 값 · `.` · `..` 은 `invalid_input` 으로 거절하며 연결 `base_url` 의 origin 밖으로 보내지 않는다
- REQ-SOPTOOL-040 WHEN HTTP 요청 헤더를 만들면 THE SYSTEM SHALL 인증은 연결에서만 가져오고 인자로 헤더를 만들지 않으며 쓰기 계약에는 실행 키에서 만든 `Idempotency-Key` 를 싣는다
- REQ-SOPTOOL-041 WHEN HTTP 2xx 응답 본문이 JSON 이 아니면 THE SYSTEM SHALL `output_mismatch` 를 돌려주고 429 응답의 `Retry-After` 는 `retryAfterMs` 로 싣는다
- REQ-SOPTOOL-042 WHEN `returns: guides` 계약을 부르면 THE SYSTEM SHALL 같은 승인 버전에 승인 때 저장한 안내 문서 임베딩 가운데 principal 역할로 볼 수 있는 문서를 질의 임베딩과의 유사도 순으로 `topK` 개까지 돌려준다
- REQ-SOPTOOL-043 WHEN 안내 문서를 검색하면 THE SYSTEM SHALL 실행 층을 부르지 않고 호출 기록 · 활동 로그를 남기지 않으며 임베딩을 만들지 못하면 `unavailable` 을 돌려준다
- REQ-SOPTOOL-044 WHEN 1단계 범위에서 MakeShop 바인딩이 쓰기 계약에 쓰이거나 실행 층이 쓰기로 판정하는 operation 을 가리키면 THE SYSTEM SHALL 외부 호출 없이 `auth`(`SOP_TOOL_BINDING_INVALID`)를 돌려준다
- REQ-SOPTOOL-045 WHEN principal 이 있고 Cafe24 바인딩이 `owner.path` · `owner.check` 로 소유자를 확인하거나 `$principal.userId` 를 쓰면 THE SYSTEM SHALL principal 의 `source` 가 null 이거나 서비스가 `cafe24` 가 아니거나 `mallId` 가 연결 맵의 Cafe24 연결 `mallId` 와 같지 않을 때 사전 조회를 포함한 외부 호출 없이 `auth`(`SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH`)를 돌려준다
- REQ-SOPTOOL-046 WHEN Cafe24 바인딩이 쓰기 계약에 쓰이거나 실행 층이 쓰기로 판정하는 operation 을 가리키면 THE SYSTEM SHALL 실행 층 `run` 을 429 재전송을 끄는 옵션으로 부르고 429 응답은 `Retry-After` 를 `retryAfterMs` 에 실은 `unavailable` 로 돌려주며 호출 기록을 실행하지 않음으로 남긴다
- REQ-SOPTOOL-047 WHEN dry-run 이 아닌 실행에서 Cafe24 취소 · 반품 · 교환 생성 operation 을 부르면 THE SYSTEM SHALL 시작 기록 뒤 주 호출 전에 `order_items_list` 로 대상 품목 상태를 확인하고 이미 접수된 품목이 있으면 주 호출 없이 `rejected`(`SOP_TOOL_ALREADY_APPLIED`)를 돌려주며 호출 기록을 실행하지 않음으로 남긴다

## 하위 문서

| 문서 | 다루는 것 | 요구사항 |
| --- | --- | --- |
| 이 문서 | 인터페이스, 7단계 개요, 0단계 완료 확인 | REQ-SOPTOOL-001 ~ 005 |
| [바인딩 해석 · 매핑 · dry-run](CLE-SOP-TOOL-STEPS.md) | 1 · 3 · 4 · 6단계. 계약과 연결 찾기, 입력 규격과 참조 필드 출처, 값 식과 배열 · 객체 입력, 모의 응답, 응답 경로, 출력 매핑과 규격 검사 | REQ-SOPTOOL-006 ~ 016 |
| [외부 호출 · 중복 실행 방지](CLE-SOP-TOOL-CALL.md) | 5단계. 실행 층에 넘기는 값, 실행 키와 대상 키, 호출 기록, 시한과 취소, 활동 로그 | REQ-SOPTOOL-017 ~ 026 |
| [역할 · 소유권 · 에러 분류](CLE-SOP-TOOL-OWNER.md) | 2 · 7단계. 역할, principal, 회원 ID 대조와 출처 확인, 사전 조회, 쓸 수 없는 조합, 분류 기준과 코드표 | REQ-SOPTOOL-027 ~ 036, 045 |
| [통합별 규칙 · 안내 문서 검색](CLE-SOP-TOOL-SERVICE.md) | HTTP 바인딩, Cafe24 소유자 도구 · 쓰기 계약 · 클레임 상태 확인 · 권한 범위 확인, MakeShop 의 1단계 제한, 2단계에서 다룰 것, `returns: guides` 검색 | REQ-SOPTOOL-037, 039 ~ 044, 046, 047 |

요구사항 번호 038 은 지운 번호라서 비워 두고 다시 쓰지 않는다.

## Rationale

### 실행기는 runner 밖의 서비스다

결정일: 2026-12-03

- runner 는 DB · 큐 · NestJS 에 닿지 않는다([모듈 경계](CLE-SOP-TURN-RESIL.md#모듈-경계)). 연결 조회 · 호출 기록 · 활동 로그는 DB 를 쓰므로 포트 뒤의 서비스에 둔다.
- SOP 골든셋 재생은 같은 포트에 기록한 결과를 꽂는다. 실행기가 포트 뒤에 있어야 재생이 외부를 부르지 않는다.
- 기각: runner 가 실행 층을 직접 부르는 안. 소유권 확인과 출력 검증이 runner 에 섞이고 runner 가 NestJS 에 묶인다.
- 기각: 도구 호출마다 워크플로우 노드를 두는 안. 절차 그래프가 이미 도구 순서를 정하므로 워크플로우에 같은 순서를 다시 그리게 된다.

### 1단계 소유자 도구는 Cafe24 바인딩으로 연다

결정일: 2026-12-04

- 1단계 고객 식별은 HMAC 서명 하나다. Cafe24 쇼핑몰에 설치된 서드파티 앱의 서버가 로그인한 회원의 `member_id` 에 서명한다. clemvion 은 Cafe24 앱을 만들지 않는다.
- 서명한 회원 ID 는 주문의 `member_id` 와 같은 체계라서 글자 그대로 견준다. 글자까지 같은지는 첫 쇼핑몰 연결 때 실제 호출로 확인한다.
- 출처를 먼저 대조해서 다른 쇼핑몰의 회원 ID 로 이 연결의 주문을 견주지 않는다. 출처가 맞지 않으면 설정 잘못이다. 고객에게 「주문이 없다」고 답하지 않도록 `not_found` 대신 `auth` 로 돌려준다.
- 이력: 2026-12-03 에는 HTTP 바인딩으로 열기로 했다. 0단계 조사([회원 확인 조사](../CLE-RESEARCH/CLE-RESEARCH-SOP-MEMBER.md))에서 Cafe24 호스팅 쇼핑몰은 상점주가 서버 코드를 돌릴 수 없어 HMAC 서명을 만들지 못한다고 보고 첫 대상을 자체 사이트 쇼핑몰로 바꿨기 때문이다. 1단계 Cafe24 소유자 도구는 HMAC principal 이 Cafe24 회원 ID 와 같다는 보장이 없다는 이유로 기각했다. 그때의 전제(호스팅 쇼핑몰은 서명 불가)가 서드파티 앱 서버 서명으로 풀렸다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)).
- 기각: 자체 사이트 쇼핑몰을 첫 대상으로 유지하는 안. 실제로 붙일 쇼핑몰 API 가 없어서 템플릿이 전제할 API 를 clemvion 이 임의로 정해야 한다.
- 기각: Cafe24 Front SDK 회원 JWT(`method: 'cafe24'`)로 식별하는 안. clemvion 공개 앱과 실측 세 건이 필요해서 이름만 예약해 둔다.

### 구성 문제도 결과로 돌려준다

결정일: 2026-12-03

- runner 는 분류로만 반응한다([확인 · 실행 · 처리 넘김](CLE-SOP-TURN-HITL.md)). 예외 경로를 두면 분류 밖 처리가 하나 더 생긴다.
- `auth` 면 runner 가 다시 부르지 않고 `tool_failed` 로 넘긴다. 넘김 결과에 요청 건과 수집한 값이 실려 담당자가 이어 받는다.
- 기각: 구성 문제를 예외로 던져 노드를 `error` 포트로 끝내는 안. 고객이 말한 값이 넘김 결과에 남지 않는다.
- 기각: `config` 분류를 따로 두는 안. 분류 일곱 가지는 영역 전체가 함께 쓰는 고정 이름이고 원인은 코드로 가른다.

### 결과에는 계약 출력만 싣는다

결정일: 2026-12-03

- 바인딩 출력 매핑에 적은 필드만 옮긴다. 응답의 다른 필드가 LLM 입력과 추적에 들어갈 길이 없다.
- runner 가 보는 모양은 계약 출력 규격 하나다. 바인딩을 바꿔도 절차는 그대로다.
- 기각: 응답 본문을 통째로 돌려주고 runner 가 고르는 안. 계약 밖의 개인 정보가 체크포인트와 추적에 남는다.
