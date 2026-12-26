---
id: "CLE-SOP-TOOL"
title: "SOP 도구 실행기"
type: "feature"
version: 11
status: "approved"
requirements: ["REQ-SOPTOOL-001", "REQ-SOPTOOL-002", "REQ-SOPTOOL-003", "REQ-SOPTOOL-004", "REQ-SOPTOOL-005", "REQ-SOPTOOL-006", "REQ-SOPTOOL-007", "REQ-SOPTOOL-008", "REQ-SOPTOOL-009", "REQ-SOPTOOL-010", "REQ-SOPTOOL-011", "REQ-SOPTOOL-012", "REQ-SOPTOOL-013", "REQ-SOPTOOL-014", "REQ-SOPTOOL-015", "REQ-SOPTOOL-016", "REQ-SOPTOOL-017", "REQ-SOPTOOL-018", "REQ-SOPTOOL-019", "REQ-SOPTOOL-020", "REQ-SOPTOOL-021", "REQ-SOPTOOL-022", "REQ-SOPTOOL-023", "REQ-SOPTOOL-024", "REQ-SOPTOOL-025", "REQ-SOPTOOL-026", "REQ-SOPTOOL-027", "REQ-SOPTOOL-028", "REQ-SOPTOOL-029", "REQ-SOPTOOL-030", "REQ-SOPTOOL-031", "REQ-SOPTOOL-032", "REQ-SOPTOOL-033", "REQ-SOPTOOL-034", "REQ-SOPTOOL-035", "REQ-SOPTOOL-036", "REQ-SOPTOOL-037", "REQ-SOPTOOL-039", "REQ-SOPTOOL-040", "REQ-SOPTOOL-041", "REQ-SOPTOOL-042", "REQ-SOPTOOL-043", "REQ-SOPTOOL-044", "REQ-SOPTOOL-045", "REQ-SOPTOOL-046", "REQ-SOPTOOL-047", "REQ-SOPTOOL-048", "REQ-SOPTOOL-049", "REQ-SOPTOOL-050", "REQ-SOPTOOL-051", "REQ-SOPTOOL-052", "REQ-SOPTOOL-053", "REQ-SOPTOOL-054", "REQ-SOPTOOL-055", "REQ-SOPTOOL-056", "REQ-SOPTOOL-057", "REQ-SOPTOOL-058", "REQ-SOPTOOL-059", "REQ-SOPTOOL-060", "REQ-SOPTOOL-061", "REQ-SOPTOOL-062", "REQ-SOPTOOL-063", "REQ-SOPTOOL-064", "REQ-SOPTOOL-065", "REQ-SOPTOOL-066", "REQ-SOPTOOL-067", "REQ-SOPTOOL-068", "REQ-SOPTOOL-069", "REQ-SOPTOOL-070", "REQ-SOPTOOL-071", "REQ-SOPTOOL-072", "REQ-SOPTOOL-073", "REQ-SOPTOOL-074"]
basis_superseded: false
parent: "CLE-SOP"
ancestors: ["CLE-VISION", "CLE-SOP"]
area: "CLE-SOP"
content_hash: "03160f18c56d650690acc880c5e7f25040471813724a1cee83182ec0a7405909"
read_as: "approved_fallback"
task: "CLE-T-H04HYM"
source_paths: []
mirror_sha256: "540de58ce4322c82e6c27120d75f8540ec30e388921fee5066c03153680cdf21"
etag: "sha256-8a4f10775765e6b0534a7ac24380c24cb70cb2b442cf162dd46de10151f94c41"
---
## 개요

SOP 도구 실행기는 [SOP 턴 처리](CLE-SOP-TURN.md)의 runner 가 도구 계약을 부를 때 쓰는 백엔드 서비스다. 노드가 아니다. runner 의 [`ToolPort`](CLE-SOP-TURN-RESIL.md#포트)를 구현하고 [절차집](CLE-SOP-BOOK.md) 승인 버전에 적힌 바인딩대로 Cafe24 · MakeShop operation 이나 HTTP 요청, MCP 서버의 도구, 다른 워크플로우를 부르고 이메일 · 웹훅을 보낸다.

이 문서와 하위 문서가 runner 가 보는 실행기 인터페이스의 정본이다. 입력과 결과의 모양, 에러 분류 일곱 가지, 실행 순서를 정한다. runner 가 결과에 어떻게 반응하는지는 [확인 · 실행 · 처리 넘김](CLE-SOP-TURN-HITL.md)이 정한다.

1단계 첫 적용 대상은 Cafe24 쇼핑몰이다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)). 소유자 확인이 필요한 도구도 Cafe24 바인딩으로 부르고 소유자는 서명된 고객 식별로 만든 principal 로 확인한다. MakeShop 바인딩은 소유자 확인이 필요 없는 읽기 계약에만 쓴다([1단계 범위](CLE-SOP-TOOL-SERVICE.md#1단계-범위)).

| 말 | 뜻 |
| --- | --- |
| 도구 계약 | 절차집 `tools` 의 항목 하나. 입력 · 출력 규격, 접근 범위(`access`), 종류(`type`)를 적는다 |
| 읽기 계약 · 쓰기 계약 | `type` 이 `read` 인 계약과 `create` · `update` · `delete` 인 계약 |
| 바인딩 | 계약을 HTTP 요청이나 Cafe24 · MakeShop operation, 이메일, 웹훅, MCP 도구, 워크플로우에 잇는 정의. `binding { service, operation, params, output, owner }` |
| principal | 엔진이 검증된 고객 식별로 만들어 노드가 넘긴 고객. 실행기는 회원 ID(`userId`)와 출처(`source`)를 쓴다 |
| 실행 층 | [통합 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md). 실행기의 외부 호출은 모두 이 층으로 간다. 워크플로우 바인딩만 [실행 엔진](../CLE-EXEC/CLE-EXEC-AWAIT.md)을 부른다 |
| 실행 키 | 쓰기 action 한 번을 가리키는 키(`actionKey`). 턴을 다시 처리해도 바뀌지 않는다 |

## 다른 문서와 나눈 일

| 일 | 정본 |
| --- | --- |
| 계약 · 바인딩 · 값 식의 형식 | [절차집 — 정의 형식](CLE-SOP-BOOK-SCHEMA.md) |
| 승인 때 바인딩 검사 | [절차집 — 승인 검증](CLE-SOP-BOOK-CHECK.md) |
| 개념 · 안내 문서 임베딩 저장 | [절차집 「임베딩 저장」](CLE-SOP-BOOK.md#임베딩-저장) |
| 값 출처 태그, principal 을 정하는 규칙 | [값 출처와 검증](CLE-SOP-TURN-VALID.md) |
| 실행 키 구성, 분류별 반응, 결과 확인 조회(`outcomeCheck`) | [한도 · 체크포인트 · 모듈 경계](CLE-SOP-TURN-RESIL.md), [확인 · 실행 · 처리 넘김](CLE-SOP-TURN-HITL.md) |
| operation 찾기, 부수효과 판정, 전송, 자격 증명, 사설망 차단, 활동 로그 쓰기, 시한과 취소 구분, 요청을 보냈는지 표시(`requestSent`), 권한 범위 판정 값 | [통합 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md) |
| 연결 맵과 지식 저장소 · 워크플로우 설정, 노드 저장 때 권한 범위 · 회원 ID 출처 경고, 에러 코드 카탈로그 등록 | [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md) |
| 자식 실행의 시작 · 기다림 · 중단, 입력을 기다리는 노드 | [결과를 기다리는 자식 실행](../CLE-EXEC/CLE-EXEC-AWAIT.md) |
| 추적 이벤트 `tool_call` 의 필드 | [추적 이벤트](CLE-SOP-EVAL-TRACE.md) |
| 고객 식별 서명 검증과 회원 ID 출처 | [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md) |

## 출시 단계별 범위

| 출시 단계 | 실행기가 하는 일 | 요구사항 |
| --- | --- | --- |
| 0단계 | 인터페이스, 실행 순서 전체, HTTP 바인딩, 역할 · 소유권 확인, 에러 분류, 실행 키 호출 기록 | REQ-SOPTOOL-001 ~ 011(009 는 배열 · 객체 입력 제외), 013 ~ 022, 024 ~ 032, 034 ~ 036, 039 ~ 041 |
| 1단계 | dry-run, 대상 잠금, Cafe24 [소유자 도구](CLE-SOP-TOOL-SERVICE.md#cafe24-소유자-도구)와 [쓰기 계약](CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)(429 재전송 끄기), [배열 · 객체 입력](CLE-SOP-BOOK-SCHEMA.md#배열--객체-입력) 매핑, MakeShop 읽기 계약, Cafe24 권한 범위 확인, 안내 문서 검색 | REQ-SOPTOOL-009 의 배열 · 객체 입력, 012, 023, 033, 037, 042 ~ 047 |
| 2단계 | 쓰기 계약의 [이메일 · 웹훅 바인딩](CLE-SOP-TOOL-SERVICE-MSG.md) | REQ-SOPTOOL-048 ~ 055 |
| 2단계 | [MCP 바인딩](CLE-SOP-TOOL-SERVICE-MCP.md) | REQ-SOPTOOL-056 ~ 064 |
| 2단계 | [지식 저장소 검색](CLE-SOP-TOOL-SERVICE-KB.md) | REQ-SOPTOOL-065 ~ 068 |
| 3단계 | [워크플로우 바인딩](CLE-SOP-TOOL-SERVICE-WF.md) | REQ-SOPTOOL-069 ~ 074 |
| 2단계 이후 | MakeShop 쓰기 계약과 소유자 확인 | [2단계에서 다룰 것](CLE-SOP-TOOL-SERVICE.md#2단계에서-다룰-것) |

## 호출 인터페이스

입력 `SopToolCall` 과 결과 `SopToolResult` 의 모양은 [SOP 도구 실행기 — 호출 인터페이스](CLE-SOP-TOOL-IFACE.md)가 정한다. 시한과 구성 문제를 포함한 실패는 예외 없이 결과로 돌려준다. 예외는 시한이 아닌 이유로 신호가 끊긴 때 하나다.

### 입력

입력 필드의 뜻은 [호출 인터페이스 「입력」](CLE-SOP-TOOL-IFACE.md#입력)에 있다.

### 결과

결과 필드의 뜻과 실패를 돌려주는 규칙은 [호출 인터페이스 「결과」](CLE-SOP-TOOL-IFACE.md#결과)에 있다.

### 외부 호출 기록

`calls` 의 필드는 [호출 인터페이스 「외부 호출 기록」](CLE-SOP-TOOL-IFACE.md#외부-호출-기록)에 있다.

## 실행 7단계

| 단계 | 하는 일 | 걸리면 | 상세 |
| --- | --- | --- | --- |
| 1 계약 · 바인딩 찾기 | 승인 버전에서 계약과 바인딩을 찾고 서비스 유형으로 연결을 고른다 | `auth` | [계약과 연결 찾기](CLE-SOP-TOOL-STEPS.md#1단계-계약과-연결-찾기) |
| 2 역할 · 소유권 | principal 과 역할을 본다. Cafe24 소유자 확인이면 회원 ID 출처를 대조하고 `owner.check` 가 있으면 사전 조회를 부른다 | `not_found` · `auth` · 사전 조회의 분류 | [소유권](CLE-SOP-TOOL-OWNER.md#소유권) |
| 3 입력 매핑 · 규격 검사 | 인자를 계약 입력 규격과 참조 필드 출처로 검사하고 값 식을 풀어 operation 입력이나 HTTP 요청, 메일, 웹훅 본문, MCP 인자, 워크플로우 입력을 만든다 | `invalid_input` · `auth` | [입력 매핑](CLE-SOP-TOOL-STEPS.md#3단계-입력-매핑과-규격-검사) |
| 4 dry-run | dry-run 실행에서 실행 층이 쓰기로 판정한 호출과 워크플로우 호출을 모의 응답으로 대신한다 | 없음 | [dry-run](CLE-SOP-TOOL-STEPS.md#4단계-dry-run) |
| 5 실행 층 호출 | 쓰기면 호출 기록을 열고 실행 층 `run` 으로 보낸다. 워크플로우는 자식 실행을 만들고 기다린다. Cafe24 쓰기는 429 재전송을 끄고 클레임 생성이면 먼저 품목 상태를 확인한다 | 실행 층 결과대로, 이미 접수면 `rejected` | [실행 층 호출](CLE-SOP-TOOL-CALL.md#5단계-실행-층-호출) |
| 6 응답 매핑 · 출력 검증 | `owner.path` 를 대조하고 응답에서 계약 출력만 옮겨 규격을 검사한다 | `not_found` · `output_mismatch` | [응답 매핑](CLE-SOP-TOOL-STEPS.md#6단계-응답-매핑과-출력-검증) |
| 7 에러 분류 · 활동 로그 | 실패를 일곱 분류로 나누고 호출 기록을 끝맺는다. 활동 로그는 5단계에서 실행 층이 쓴다 | | [에러 분류](CLE-SOP-TOOL-OWNER-ERROR.md#에러-분류), [활동 로그](CLE-SOP-TOOL-CALL.md#활동-로그) |

- 2단계의 사전 조회는 조회 계약을 같은 7단계로 부른다. 깊이는 한 단계다.
- 실행기는 실패한 호출을 다시 보내지 않는다. 다시 부를지는 runner 가 분류와 절차의 `failure.retries` 로 정한다.
- 결과를 모르는 쓰기는 실행기가 확인하지 않는다. runner 가 action 의 결과 확인 조회(`outcomeCheck`)로 읽기 계약을 다시 부른다.

## 0단계 완료 확인

0단계는 가짜 HTTP 쇼핑몰 서버와 실제 실행 층으로 아래를 확인하면 끝난다. 시험용 절차집에는 계약 둘을 둔다.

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

가짜 서버는 `A-100` 을 `c-1` 의 주문으로, `B-200` 을 `c-2` 의 주문으로 돌려주고 `X-404` 에는 404 를 준다. 로컬 주소라서 [사설망 차단](../CLE-NODE-INT/CLE-NODE-INT-COMMON-ERROR.md#사설망-차단)의 허용 설정을 켠다.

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
- REQ-SOPTOOL-036 WHEN 쓰기 호출이 5xx 나 실행 층이 따라가지 않은 3xx 를 받거나 요청을 보낸 뒤(`requestSent: true`) 상태 코드도 상대의 거절 표시(`refused`)도 없이 실패하면 THE SYSTEM SHALL `unknown_outcome` 을 돌려주고 요청을 보내지 않은(`requestSent: false`) 실패는 `unknown_outcome` 으로 돌려주지 않는다
- REQ-SOPTOOL-037 WHEN Cafe24 연결의 권한 범위에 operation 의 권한 범위가 없으면 THE SYSTEM SHALL 요청을 보내지 않고 `auth`(`SOP_TOOL_SCOPE_MISSING`)를 돌려준다
- REQ-SOPTOOL-039 WHEN HTTP 바인딩의 요청을 조립하면 THE SYSTEM SHALL 자리표시자 값을 경로 조각 하나로 인코딩하고 빈 값 · `.` · `..` 은 `invalid_input` 으로 거절하며 연결 `base_url` 의 origin 밖으로 보내지 않는다
- REQ-SOPTOOL-040 WHEN HTTP 요청 헤더를 만들면 THE SYSTEM SHALL 인증은 연결에서만 가져오고 인자로 헤더를 만들지 않으며 쓰기 계약에는 실행 키에서 만든 `Idempotency-Key` 를 싣는다
- REQ-SOPTOOL-041 WHEN HTTP 2xx 응답 본문이 JSON 이 아니면 THE SYSTEM SHALL `output_mismatch` 를 돌려주고 429 응답의 `Retry-After` 는 `retryAfterMs` 로 싣는다
- REQ-SOPTOOL-042 WHEN `source` 가 없는 `returns: guides` 계약을 부르면 THE SYSTEM SHALL 같은 승인 버전에 승인 때 저장한 안내 문서 임베딩 가운데 principal 역할로 볼 수 있는 문서를 질의 임베딩과의 유사도 순으로 `topK` 개까지 돌려준다
- REQ-SOPTOOL-043 WHEN 안내 문서를 검색하면 THE SYSTEM SHALL 실행 층을 부르지 않고 호출 기록 · 활동 로그를 남기지 않으며 임베딩을 만들지 못하면 `unavailable` 을 돌려준다
- REQ-SOPTOOL-044 WHEN 1단계 범위에서 MakeShop 바인딩이 쓰기 계약에 쓰이거나 실행 층이 쓰기로 판정하는 operation 을 가리키면 THE SYSTEM SHALL 외부 호출 없이 `auth`(`SOP_TOOL_BINDING_INVALID`)를 돌려준다
- REQ-SOPTOOL-045 WHEN principal 이 있고 Cafe24 바인딩이 `owner.path` · `owner.check` 로 소유자를 확인하거나 `$principal.userId` 를 쓰면 THE SYSTEM SHALL principal 의 `source` 가 null 이거나 서비스가 `cafe24` 가 아니거나 `mallId` 가 연결 맵의 Cafe24 연결 `mallId` 와 같지 않을 때 사전 조회를 포함한 외부 호출 없이 `auth`(`SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH`)를 돌려준다
- REQ-SOPTOOL-046 WHEN Cafe24 바인딩이 쓰기 계약에 쓰이거나 실행 층이 쓰기로 판정하는 operation 을 가리키면 THE SYSTEM SHALL 실행 층 `run` 을 429 재전송을 끄는 옵션으로 부르고 429 응답은 `Retry-After` 를 `retryAfterMs` 에 실은 `unavailable` 로 돌려주며 호출 기록을 실행하지 않음으로 남긴다
- REQ-SOPTOOL-047 WHEN dry-run 이 아닌 실행에서 Cafe24 취소 · 반품 · 교환 생성 operation 을 부르면 THE SYSTEM SHALL 시작 기록 뒤 주 호출 전에 `order_items_list` 로 대상 품목 상태를 확인하고 이미 접수된 품목이 있으면 주 호출 없이 `rejected`(`SOP_TOOL_ALREADY_APPLIED`)를 돌려주며 호출 기록을 실행하지 않음으로 남긴다
- REQ-SOPTOOL-048 WHEN 이메일 · 웹훅 바인딩이 읽기 계약에 쓰이면 THE SYSTEM SHALL 외부 호출 없이 `auth`(`SOP_TOOL_BINDING_INVALID`)를 돌려준다
- REQ-SOPTOOL-049 WHEN 이메일 바인딩의 받는 주소를 계약 입력에서 가져오면 THE SYSTEM SHALL 그 인자가 조회 응답에서 읽은 값이고 주소 형식이 맞을 때만 보내고 아니면 외부 호출 없이 `invalid_input` 을 돌려준다
- REQ-SOPTOOL-050 WHEN 이메일을 보내면 THE SYSTEM SHALL 통합의 기본 주소에서 일반 글 본문으로 한 통을 보내고 실행 키에서 만든 `Message-ID` 를 싣는다
- REQ-SOPTOOL-051 WHEN 메일 서버가 받는 주소 일부만 거절하면 THE SYSTEM SHALL 성공으로 보고 `messageId` · `accepted` · `rejected` 를 응답으로 읽는다
- REQ-SOPTOOL-052 WHEN 메일 서버가 메시지를 거절하면 THE SYSTEM SHALL 로그인 거절은 `auth`, 임시 거절은 `unavailable`, 영구 거절은 `rejected` 로 돌려주고 호출 기록을 실행하지 않음으로 남긴다
- REQ-SOPTOOL-053 WHEN 웹훅을 보내면 THE SYSTEM SHALL URL · 메서드 · 기본 헤더 · 서명 키를 통합에서만 가져오고 실행 키에서 만든 `Idempotency-Key` 를 실으며 서명 키가 있으면 `{시각}.{본문}` 의 HMAC-SHA256 서명을 싣고 리다이렉트를 따라가지 않는다
- REQ-SOPTOOL-054 WHEN 웹훅이 2xx 를 돌려주면 THE SYSTEM SHALL 계약에 출력이 없을 때 본문을 읽지 않고 성공으로 보고 출력이 있을 때 본문을 JSON 으로 읽는다
- REQ-SOPTOOL-055 WHEN 이메일 · 웹훅 바인딩을 부르면 THE SYSTEM SHALL 조립한 메일 본문 · 웹훅 본문과 서명 키를 추적 이벤트 · 활동 로그 · 서버 로그에 남기지 않는다
- REQ-SOPTOOL-056 WHEN MCP 바인딩을 부르면 THE SYSTEM SHALL 서버 주소와 자격 증명을 통합에서만 가져오고 도구를 한 번만 부르며 실패해도 다시 보내지 않는다
- REQ-SOPTOOL-057 WHEN MCP 인자가 바인딩의 규격 사본과 맞지 않으면 THE SYSTEM SHALL 서버에 연결하지 않고 `invalid_input` 을 돌려준다
- REQ-SOPTOOL-058 WHEN 서버에 그 도구가 없거나 서버의 지금 규격이 인자를 받지 않으면 THE SYSTEM SHALL 도구를 부르지 않고 `auth`(`SOP_TOOL_BINDING_INVALID`)를 돌려준다
- REQ-SOPTOOL-059 WHEN MCP 도구가 성공으로 답하면 THE SYSTEM SHALL `structuredContent` 를, 없으면 이어 붙인 글 content 를 응답 본문으로 읽고 읽지 않은 content 는 종류와 개수만 외부 호출 기록에 남긴다
- REQ-SOPTOOL-060 WHEN MCP 응답 본문이 크기 한도를 넘으면 THE SYSTEM SHALL 자르지 않고 `output_mismatch` 를 돌려준다
- REQ-SOPTOOL-061 WHEN MCP 도구를 부르기 전의 연결이나 목록 조회가 실패하거나 시한이 지나면 THE SYSTEM SHALL 쓰기 계약이어도 `unknown_outcome` 으로 돌려주지 않고 호출 기록을 실행하지 않음으로 남긴다
- REQ-SOPTOOL-062 WHEN MCP 도구가 `isError` 로 답하면 THE SYSTEM SHALL 쓰기 계약은 `unknown_outcome`, `owner.path` 가 있는 읽기 계약은 `not_found`, 그 밖의 읽기 계약은 `rejected` 로 돌려준다
- REQ-SOPTOOL-063 WHEN dry-run 실행에서 MCP 바인딩을 부르면 THE SYSTEM SHALL 읽기 계약도 서버에 연결하지 않고 모의 응답을 돌려주며 사전 조회가 모의 응답으로 끝나면 주 호출도 모의 응답이 될 때만 이어 간다
- REQ-SOPTOOL-064 WHEN MCP 서버가 에러 글이나 읽지 않은 content 를 돌려주면 THE SYSTEM SHALL 그 내용을 결과의 메시지 · 추적 이벤트 · 활동 로그 · 서버 로그에 남기지 않는다
- REQ-SOPTOOL-065 WHEN `source: knowledge_base` 인 `returns: guides` 계약을 부르면 THE SYSTEM SHALL 입력 `knowledgeBase` 의 지식 저장소를 실행의 워크스페이스에서만 찾아 [점수 하한](CLE-SOP-TOOL-SERVICE-KB.md#점수-하한)을 지킨 청크를 점수가 높은 순으로 `topK` 개까지 돌려준다
- REQ-SOPTOOL-066 IF 지식 저장소를 고르지 않았거나 실행의 워크스페이스에 그 저장소가 없거나 그 저장소를 지금 검색할 수 없으면 THE SYSTEM SHALL `auth`(`SOP_TOOL_SEARCH_NOT_CONFIGURED`)를 돌려주고 없는 저장소와 다른 워크스페이스의 저장소를 같은 코드 · 메시지로 답한다
- REQ-SOPTOOL-067 IF 지식 저장소 검색의 검색어 임베딩이나 DB 조회가 실패하면 THE SYSTEM SHALL 빈 결과로 바꾸지 않고 `unavailable`(`SOP_TOOL_SEARCH_UNAVAILABLE`)을 돌려준다
- REQ-SOPTOOL-068 IF 지식 저장소의 리랭킹이 실패해 유사도 순서로 대신하면 THE SYSTEM SHALL 노드 설정의 점수 하한에 못 미치는 청크를 결과에서 뺀다
- REQ-SOPTOOL-069 WHEN 워크플로우 바인딩을 부르면 THE SYSTEM SHALL 이름표에 고른 워크플로우를 실행의 워크스페이스에서만 찾아 자식 실행으로 시작하고 끝날 때까지 기다려 최종 출력을 응답 본문으로 읽는다
- REQ-SOPTOOL-070 IF 이름표에 워크플로우를 고르지 않았거나 실행의 워크스페이스에 그 워크플로우가 없으면 THE SYSTEM SHALL 자식 실행을 만들지 않고 `auth`(`SOP_TOOL_NO_WORKFLOW`)를 돌려주고 지워진 워크플로우와 다른 워크스페이스의 워크플로우를 같은 코드 · 메시지로 답한다
- REQ-SOPTOOL-071 IF 고른 워크플로우에 입력을 기다리는 노드가 있거나 파라미터가 맞지 않거나 재귀 깊이 한도를 넘으면 THE SYSTEM SHALL 자식 실행과 호출 기록을 만들지 않고 쓰기 계약이어도 `unknown_outcome` 이 아닌 분류로 끝낸다
- REQ-SOPTOOL-072 WHEN 자식 실행을 기다리는 동안 도구 시한이 지나거나 부른 실행이 끝나거나 자식이 입력 대기를 내면 THE SYSTEM SHALL 자식 실행을 끝내고 쓰기 계약은 `unknown_outcome` 으로 돌려주고 읽기 계약은 `not_found` 로 바꾸지 않는다
- REQ-SOPTOOL-073 WHEN REQ-SOPTOOL-072 의 경우를 빼고 자식 실행이 실패나 취소로 끝나면 THE SYSTEM SHALL 쓰기 계약은 `unknown_outcome`, `owner.path` 가 있는 읽기 계약은 `not_found`, 그 밖의 읽기 계약은 `unavailable` 로 돌려준다
- REQ-SOPTOOL-074 WHEN dry-run 실행에서 워크플로우 바인딩을 부르면 THE SYSTEM SHALL 읽기 계약도 자식 실행을 만들지 않고 모의 응답을 돌려준다

## 하위 문서

| 문서 | 다루는 것 | 요구사항 |
| --- | --- | --- |
| 이 문서 | 7단계 개요, 0단계 완료 확인 | REQ-SOPTOOL-001, 004, 005 |
| [호출 인터페이스](CLE-SOP-TOOL-IFACE.md) | 입력과 결과의 모양, 외부 호출 기록 | REQ-SOPTOOL-002, 003 |
| [바인딩 해석 · 매핑 · dry-run](CLE-SOP-TOOL-STEPS.md) | 1 · 3 · 4 · 6단계. 계약과 연결 찾기, 입력 규격과 값 식, 모의 응답, 응답 경로와 출력 매핑 | REQ-SOPTOOL-006 ~ 016 |
| [외부 호출 · 중복 실행 방지](CLE-SOP-TOOL-CALL.md) | 5단계. 실행 키와 대상 키, 호출 기록, 시한과 취소, 활동 로그 | REQ-SOPTOOL-017 ~ 026 |
| [역할 · 소유권 · 에러 분류](CLE-SOP-TOOL-OWNER.md) | 2 · 7단계. 역할, 소유권, 쓸 수 없는 조합, 분류 기준과 코드표 | REQ-SOPTOOL-027 ~ 036, 045 |
| [통합별 규칙 · 안내 문서 검색](CLE-SOP-TOOL-SERVICE.md) | HTTP · 이메일 · 웹훅 · MCP · 워크플로우 바인딩, Cafe24 · MakeShop 의 규칙, 2단계에서 다룰 것, `returns: guides` 검색 | REQ-SOPTOOL-037, 039 ~ 044, 046 ~ 074 |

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
- 이력: 2026-12-03 에는 HTTP 바인딩으로 열기로 하고 Cafe24 소유자 도구를 기각했다. Cafe24 호스팅 쇼핑몰은 HMAC 서명을 만들지 못하고 서명한 ID 가 Cafe24 회원 ID 와 같다는 보장도 없다고 봤기 때문이다([회원 확인 조사](../CLE-RESEARCH/CLE-RESEARCH-SOP-MEMBER.md)). 이 전제는 서드파티 앱 서버의 서명으로 풀렸다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)).
- 기각: 자체 사이트 쇼핑몰을 첫 대상으로 유지하는 안. 실제로 붙일 쇼핑몰 API 가 없어서 템플릿이 전제할 API 를 clemvion 이 임의로 정해야 한다.
- 기각: Cafe24 Front SDK 회원 JWT(`method: 'cafe24'`)로 식별하는 안. clemvion 공개 앱과 실측 세 건이 필요해서 이름만 예약해 둔다.

### 구성 문제도 결과로 돌려준다

결정일: 2026-12-03

- runner 는 분류로만 반응한다([확인 · 실행 · 처리 넘김](CLE-SOP-TURN-HITL.md)). 예외 경로를 두면 분류 밖 처리가 하나 더 생긴다.
- `auth` 면 runner 가 다시 부르지 않고 `tool_failed` 로 넘긴다. 넘김 결과에 요청 건과 수집한 값이 실려 담당자가 이어 받는다.
- 기각: 구성 문제를 예외로 던져 노드를 `error` 포트로 끝내는 안. 고객이 말한 값이 넘김 결과에 남지 않는다.
- 기각: `config` 분류를 따로 두는 안. 분류 일곱 가지는 영역 전체가 함께 쓰는 고정 이름이고 원인은 코드로 가른다.

### 호출 인터페이스를 하위 문서로 나눴다

결정일: 2026-12-24

- 본문이 한도(20,000자)에 닿아 「호출 인터페이스」를 [호출 인터페이스](CLE-SOP-TOOL-IFACE.md)로 옮겼다.
- 기각: 중복 서술만 걷어내는 안. 걷어낼 중복이 적다.
