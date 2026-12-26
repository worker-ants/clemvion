---
id: "CLE-SOP-BOOK-SCHEMA-BINDING"
title: "절차집 정의 형식 — 바인딩"
type: "design"
version: 4
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-BOOK-SCHEMA"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-BOOK", "CLE-SOP-BOOK-SCHEMA"]
area: "CLE-SOP"
content_hash: "4603e15309c8014185176a38f3188aa769958684793e4d4aacd6a1a890d77087"
read_as: "approved_fallback"
task: "CLE-T-H04HYM"
source_paths: []
mirror_sha256: "872d97e8c2836cff96c49b58d2f3437f9460694feadb94cebbef18542ef4f441"
etag: "sha256-e23e1fed453e09311c792dcd6086f0dc5227c411c01aca9212675cdce2111bf7"
---
## 개요

[절차집 정의 형식](CLE-SOP-BOOK-SCHEMA.md)의 하위 문서다. 도구 계약을 구현하는 호출인 바인딩(`binding`)의 형식을 정한다. 바인딩을 뺀 계약 필드는 [도구 계약](CLE-SOP-BOOK-SCHEMA.md#도구-계약-tools)에 있다. 이 문서에는 요구사항 번호가 없다. 맡는 범위는 부모 문서의 [하위 문서](CLE-SOP-BOOK-SCHEMA.md#하위-문서) 절에 있다.

- 바인딩은 형식만 정한다. 값을 넣고 응답을 읽는 순서, 소유자 대조, 에러 분류는 [SOP 도구 실행기](CLE-SOP-TOOL.md)가 정한다.
- 바인딩에 걸리는 검사 코드는 [승인 검증 「바인딩 검사」](CLE-SOP-BOOK-CHECK.md#바인딩-검사)에 있다.

## 공통 필드

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `service` | `cafe24` · `makeshop` · `http` · `email` · `webhook` · `mcp` · `workflow` | 서비스 유형. 필수 |
| `operation` | 문자열 | Cafe24 · MakeShop 의 operation ID(예 `order_get`), MCP 서버의 도구 이름, 워크플로우의 이름표. 카탈로그 키는 쓰지 않는다. 나머지 서비스에는 없다 |
| `params` | operation 입력 필드 → 값 식 | 입력 매핑. `http` · `email` · `webhook` · `mcp` · `workflow` 는 아래 서비스별 절 |
| `output` | 계약 출력 필드 → 응답 경로 | 출력 매핑 |
| `rows` | `{ path, fields }` | 목록 매핑. `path` 는 응답의 목록 경로, `fields` 는 행 필드 → 행 안 경로 |
| `owner` | `{ path }` 또는 `{ check, params }` | 소유자 확인. 아래 「소유자 확인」 |

연결은 바인딩에 적지 않는다. 노드가 서비스 유형마다 연결을 고른다([SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)). 워크플로우 바인딩은 이름표만 적고 실제 워크플로우는 노드가 이름표마다 고른다([워크플로우 설정](../CLE-NODE-AI/CLE-NODE-SOP-WF.md)).

## 값 식

입력 매핑의 값은 값 하나 전체가 아래 가운데 하나다. 실행 때 푸는 규칙은 [값 식](CLE-SOP-TOOL-STEPS.md#값-식)에 있다.

| 적는 값 | 뜻 |
| --- | --- |
| `$input.<필드>` | 계약 입력 필드의 값. 값이 없는 선택 입력이면 그 키를 operation 입력에서 뺀다 |
| `$principal.userId` | 서버가 검증한 고객 ID([웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md)) |
| `$$` 로 시작하는 문자열 | 앞의 `$` 하나를 뗀 리터럴 문자열 |
| 그 밖의 리터럴 | 문자열 · 숫자 · 불리언 그대로 |

- 그 밖의 `$` 로 시작하는 값은 승인 검증 오류다.
- 문자열 중간의 `$` 는 리터럴 글자다. 값 식은 값 하나 전체를 차지하고 문자열 안에 끼워 넣지 못한다.
- 값 식 하나는 단일 값 하나를 만든다. Cafe24 · MakeShop, MCP, 워크플로우의 배열 · 객체 종류 입력은 아래 「배열 · 객체 입력」대로 JSON 값 안에 값 식을 둔다.

## 배열 · 객체 입력

Cafe24 · MakeShop operation 입력 가운데 종류가 배열 · 객체인 것은 JSON 값(배열 · 객체)으로 적는다. 그 JSON 값의 잎 값은 값 식이다. 예: `items: [{ order_item_code: $input.품목코드, quantity: $input.수량 }]`(아래 「예시」의 반품 요청).

- 실행 때는 HTTP `params.body` 와 같은 규칙으로 푼다.
- 승인 검증은 잎 값이 올바른 값 식인지와 값의 모양이 입력 종류와 맞는지만 보고 어기면 오류다([승인 검증 「바인딩 검사」](CLE-SOP-BOOK-CHECK.md#바인딩-검사)). 원소 안의 필드 이름과 형식은 [공통 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)이 operation 정의로 검사하고 그 실패는 [SOP 도구 실행기](CLE-SOP-TOOL.md)의 에러 분류를 따른다.
- MCP 도구의 배열 · 객체 인자도 같은 방법으로 적는다. 원소 안의 필드는 실행 층도 보지 않고 서버가 검사한다.
- 워크플로우의 배열 · 객체 파라미터도 같은 방법으로 적는다. 원소 안의 필드는 검사하지 않는다.

## 응답 경로

`a.b[0].c` 처럼 점으로 조각을 나누고 조각마다 키 이름 하나와 `[n]` 0개 이상을 적는다. 빈 문자열은 응답 본문 전체다. 뿌리는 [공통 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)이 돌려준 응답 본문이다. 이메일 · MCP · 워크플로우의 뿌리는 아래 「이메일」 · 「MCP」 · 「워크플로우」에 있다.

- 키가 없거나 첨자가 범위 밖이거나 값이 JSON `null` 이면 값이 없는 것이다.
- 점이나 대괄호가 들어간 키는 경로로 적지 못한다.
- `rows.fields` 의 경로는 목록 항목 하나를 뿌리로 읽는다.
- 실행 때 읽는 규칙은 [응답 경로](CLE-SOP-TOOL-STEPS.md#응답-경로)에 있다.

## 소유자 확인 (`owner`)

`access: owner` 계약이 대상의 소유자를 확인하는 방법이다. 소유자가 다를 때의 결과와 대조 규칙은 [소유권](CLE-SOP-TOOL-OWNER.md#소유권)이 정한다.

| 방법 | 적는 것 | 쓰는 계약 |
| --- | --- | --- |
| 응답 경로 | `path`: 응답에서 소유자 ID 를 읽는 경로. `rows` 가 있으면 행 항목을 뿌리로 읽는다 | 읽기 계약 |
| 사전 조회 | `check`: 이 계약보다 먼저 부를 조회 계약 ID. `params`: 그 계약의 입력 필드 → 값 식 | 읽기 · 쓰기 계약. 쓰기 계약은 이 방법만 쓴다 |

- `access: owner` 계약에는 둘 가운데 하나가 있어야 한다. 쓰기 응답의 소유자는 상태를 바꾼 뒤에야 읽히므로 상태를 바꾸는 계약은 `check` 를 쓴다.
- 사전 조회 계약은 `type: read` 이고 자기 자신이 아니며 바인딩에 `owner.path` 가 있어야 한다. 그 바인딩에 다시 `owner.check` 가 있으면 안 된다. 사전 조회는 한 단계다.
- `check` 의 `params` 값 식에서 `$input` 은 주 계약의 입력 필드다. 부르는 순서는 [사전 조회](CLE-SOP-TOOL-OWNER.md#사전-조회)가 정한다.

## Cafe24 · MakeShop

- `operation` 은 서버 operation 메타데이터([Cafe24 메타데이터](CLE-C24-META) · [MakeShop 메타데이터](CLE-MKS-META))에 있는 ID 다.
- `params` 의 키는 그 operation 의 입력 필드 이름이다. 필수 입력과 경로 입력(`location: path`)은 늘 매핑한다. 경로 입력을 선택 계약 입력으로 매핑하면 값이 빠질 때 경로를 채우지 못하므로 승인 검증 오류다. 배열 · 객체 종류의 입력은 「배열 · 객체 입력」대로 적는다.
- Cafe24 바인딩은 1단계에 `access: owner` 계약 · `owner` · `$principal.userId` · 상태를 바꾸는 계약 · 부수효과가 있는 operation 을 모두 쓸 수 있다. 소유자를 확인하거나 `$principal.userId` 를 쓰는 바인딩은 실행 때 회원 ID 출처를 대조한다([회원 ID 출처 확인](CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)). 쓰기는 429 에 다시 보내지 않는다([Cafe24 쓰기 계약](CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)).
- MakeShop 바인딩은 1단계에 고객을 가리지 않는 읽기 계약에만 쓴다. `access: owner` 계약 · `owner` · `$principal.userId` · 상태를 바꾸는 계약 · 부수효과가 있는 operation 은 승인 검증 오류다([승인 검증 「바인딩 검사」](CLE-SOP-BOOK-CHECK.md#바인딩-검사)).
- operation 의 부수효과(`effect`)와 응답 필드 목록(`responseFields`)은 공통 실행 층이 준다([응답 필드 메타데이터](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#응답-필드-메타데이터)). 응답 필드 목록은 Cafe24 에만 있고 MakeShop 은 1단계에 없다. 목록이 없거나 경로가 목록에 없으면 승인 검증은 경고만 낸다.

## HTTP

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `method` | `GET` · `HEAD` · `POST` · `PUT` · `PATCH` · `DELETE` | 필수 |
| `path` | `/` 로 시작하는 경로 템플릿 | 필수. 연결의 `base_url` 뒤에 붙는다. 스킴 · 호스트 · 쿼리 문자열은 넣지 않는다. `{이름}` 이 자리표시자다 |
| `params.path` | 자리표시자 → 값 식 | 경로 값 |
| `params.query` | 쿼리 이름 → 값 식 | 쿼리 값 |
| `params.body` | JSON 객체. 잎 값은 값 식 | 요청 본문. `GET` · `HEAD` 에는 쓰지 않는다 |
| `responseExample` | JSON | 필수. 응답 본문 예시. 승인 검증이 경로를 이 예시로 확인한다 |
| `output` · `rows` · `owner` | 공통 필드와 같다 | |

요청 헤더는 적지 않는다. 인증과 `base_url` 은 연결에서 온다. 주소 결합과 내부망 차단은 공통 실행 층이 맡는다. 요청을 조립하는 규칙은 [HTTP 바인딩](CLE-SOP-TOOL-SERVICE.md#http-바인딩)에 있다.

## 이메일

메일 한 통을 보낸다. 상태를 바꾸는 계약에만 쓴다.

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `params.to` | 값 식의 목록. 1 ~ 10개 | 필수. 받는 주소. 원소는 고정 주소이거나 `$input.<필드>` 다 |
| `params.subject` | 값 식 | 필수. 제목 |
| `params.text` | 값 식 | 필수. 일반 글 본문 |
| `output` · `rows` · `owner` | 공통 필드와 같다 | `owner` 는 `check` 만 쓴다 |

- 응답 경로의 뿌리는 `{ messageId, accepted, rejected }` 다. `messageId` 는 문자열이고 `accepted` · `rejected` 는 주소 문자열의 목록이다. 모양이 정해져 있어 `responseExample` 을 적지 않는다.
- 보내는 주소는 적지 않는다. 연결의 기본 주소를 쓴다. HTML 본문 · 첨부 파일 · 참조 · 숨은 참조를 적는 자리도 없다.
- `$input` 으로 적은 받는 주소는 실행 때 값 출처와 형식을 다시 본다([받는 주소](CLE-SOP-TOOL-SERVICE-MSG.md#받는-주소)).

## 웹훅

연결에 적은 URL 로 JSON 본문 하나를 보낸다. 상태를 바꾸는 계약에만 쓴다.

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `params.body` | JSON 객체. 잎 값은 값 식 | 필수. 요청 본문 |
| `responseExample` | JSON | `output` 이나 `rows` 가 있으면 필수. 승인 검증이 경로를 이 예시로 확인한다 |
| `output` · `rows` · `owner` | 공통 필드와 같다 | `owner` 는 `check` 만 쓴다 |

URL · 메서드 · 헤더 · 서명 키는 적지 않는다. 모두 연결에서 온다. 요청을 만드는 규칙은 [웹훅 바인딩](CLE-SOP-TOOL-SERVICE-MSG.md#웹훅-바인딩)에 있다.

## MCP

외부 MCP 서버의 도구 하나를 부른다. 읽기 계약과 쓰기 계약에 모두 쓴다.

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `operation` | 문자열. 1 ~ 200자 | 필수. 서버가 알린 도구 이름. AI 에이전트가 쓰는 `mcp_` 접두 이름이 아니다 |
| `params` | 인자 이름 → 값 식이나 JSON 값 | 도구에 넘길 인자 |
| `inputSchema` | JSON 객체 | 도구 입력 규격(JSON Schema)의 사본. 편집기가 서버에서 가져와 적는다. 승인하려면 있어야 한다 |
| `responseExample` | JSON | `output` · `rows` · `owner.path` 가운데 하나라도 있으면 필수. 승인 검증이 경로를 이 예시로 확인한다 |
| `output` · `rows` · `owner` | 공통 필드와 같다 | |

- `inputSchema` 의 최상위 `type` 은 `object` 다. 크기는 JSON 으로 적은 글의 UTF-8 기준 32KB(32,768바이트)까지다. 둘 다 승인 검증이 본다. 사본이 없어도 초안은 저장된다.
- 사본에서 읽는 항목은 최상위의 `required` · `properties` · `additionalProperties` 와 인자마다의 `type` · `enum` 이다([인자 대조](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MCP.md#인자-대조)). 나머지는 그대로 두고 쓰지 않는다.
- 응답 경로의 뿌리는 도구 결과의 `structuredContent` 다. 없으면 글 content 를 이은 값이다. 고르는 차례는 [MCP 바인딩 「응답」](CLE-SOP-TOOL-SERVICE-MCP.md#응답)에 있다. `responseExample` 에는 그 뿌리의 예시를 적는다.
- 서버 주소 · 인증 · 헤더는 적지 않는다. 모두 연결에서 온다. 도구가 알린 `outputSchema` 도 적지 않는다.

## 워크플로우

같은 워크스페이스의 다른 워크플로우를 부르고 결과를 기다린다. 읽기 계약과 쓰기 계약에 모두 쓴다.

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `operation` | 문자열. 1 ~ 40자 | 필수. 워크플로우의 이름표. 글자 · 숫자로 시작하고 끝나며 사이에는 빈칸 · `_` · `-` 도 쓴다. 한글을 쓸 수 있다 |
| `params` | 파라미터 이름 → 값 식이나 JSON 값 | 워크플로우의 수동 트리거 파라미터에 넣을 값. 이름은 영문자나 `_` 로 시작하고 영문자 · 숫자 · `_` 로만 적는다 |
| `responseExample` | JSON | `output` · `rows` · `owner.path` 가운데 하나라도 있으면 필수. 승인 검증이 경로를 이 예시로 확인한다 |
| `output` · `rows` · `owner` | 공통 필드와 같다 | |

- 이름표는 워크플로우의 이름과 같지 않아도 된다. 두 계약이 같은 이름표를 적으면 같은 워크플로우를 부른다. 절차집에 워크플로우 ID 는 적지 않는다([근거](CLE-SOP-TOOL-SERVICE-WF.md#절차집에는-이름표만-적는다)).
- 이름표나 파라미터 이름의 형식이 틀리면 정의 형식 에러다. 초안도 저장되지 않는다.
- 파라미터가 실제 워크플로우와 맞는지는 절차집에서 볼 수 없다. 노드의 [그래프 경고](../CLE-NODE-AI/CLE-NODE-SOP-WF.md#그래프-경고)가 알리고 실행할 때 다시 본다([부르기 전](CLE-SOP-TOOL-SERVICE-WF.md#부르기-전)).
- 응답 경로의 뿌리는 워크플로우의 최종 출력이다([응답](CLE-SOP-TOOL-SERVICE-WF.md#응답)). `responseExample` 에는 최종 출력의 예시를 적는다.

## 예시

주문 조회 · 반품 요청 · 상품 조회를 Cafe24 바인딩으로 적었다. 주문 조회는 응답 경로로, 반품 요청은 주문 조회를 사전 조회로 불러 소유자를 확인한다. 상품 조회는 고객을 가리지 않는다.

```yaml
tools:
  - id: orders.get
    type: read
    access: owner
    owner: { class: 주문, via: member_id }
    input: { 주문번호: { kind: string } }
    output:
      주문번호: { kind: string }
      주문일: { kind: string }
    binding:
      service: cafe24
      operation: order_get
      params: { order_id: $input.주문번호 }
      output: { 주문번호: order.order_id, 주문일: order.order_date }
      owner: { path: order.member_id }

  - id: orders.requestReturn
    type: create
    access: owner
    owner: { class: 주문, via: member_id }
    input:
      주문번호: { kind: string }
      품목코드: { kind: string }
      수량: { kind: number }
      사유구분: { kind: enum, values: [A, E, K, J, I] }
      사유: { kind: text }
      수거신청: { kind: enum, values: [T, F] }
    binding:
      service: cafe24
      operation: returnrequests_create
      params:
        order_id: $input.주문번호
        items: [{ order_item_code: $input.품목코드, quantity: $input.수량 }]
        reason_type: $input.사유구분
        reason: $input.사유
        request_pickup: $input.수거신청
      owner: { check: orders.get, params: { 주문번호: $input.주문번호 } }

  - id: products.get
    type: read
    access: public
    input: { 상품번호: { kind: number } }
    output:
      상품명: { kind: string }
      판매가: { kind: string }
    binding:
      service: cafe24
      operation: product_get
      params: { product_no: $input.상품번호 }
      output: { 상품명: product.product_name, 판매가: product.price }
```

담당 부서에 메일로 알리는 계약, 접수 사실을 웹훅으로 알리는 계약, 교환을 접수하는 워크플로우를 부르는 계약은 아래처럼 적는다.

```yaml
tools:
  - id: notify.team
    type: create
    access: public
    input:
      제목: { kind: string }
      내용: { kind: text }
    binding:
      service: email
      params:
        to: [cs-team@shop.example]
        subject: $input.제목
        text: $input.내용

  - id: tickets.notify
    type: create
    access: public
    input: { 접수번호: { kind: string } }
    output: { 티켓번호: { kind: string } }
    binding:
      service: webhook
      params: { body: { event: ticket.created, ticket: $input.접수번호 } }
      responseExample: { id: T-100 }
      output: { 티켓번호: id }

  - id: exchanges.request
    type: create
    access: owner
    owner: { class: 주문, via: member_id }
    input:
      주문번호: { kind: string }
      수량: { kind: number }
    output: { 접수번호: { kind: string } }
    binding:
      service: workflow
      operation: 교환 접수
      params: { orderId: $input.주문번호, count: $input.수량 }
      responseExample: { ticket: T-1 }
      output: { 접수번호: ticket }
      owner: { check: orders.get, params: { 주문번호: $input.주문번호 } }
```

사내 티켓 서버의 도구로 접수 상태를 읽는 계약은 아래처럼 적는다.

```yaml
tools:
  - id: tickets.get
    type: read
    access: public
    input: { 접수번호: { kind: string } }
    output: { 상태: { kind: string } }
    binding:
      service: mcp
      operation: get_ticket
      params: { ticket_id: $input.접수번호 }
      inputSchema:
        type: object
        properties: { ticket_id: { type: string } }
        required: [ticket_id]
      responseExample: { status: open }
      output: { 상태: status }
```

## Rationale

### 바인딩을 계약 안에 둔다

결정일: 2026-12-03

- 계약과 그 구현을 함께 승인해야 승인 검증이 출력 매핑과 계약 규격을 견준다.
- 연결은 노드가 고르므로 바인딩에는 서비스 유형과 operation 만 남는다. 계약 하나에 바인딩 하나면 충분하다.
- 기각: 바인딩을 연결마다 두는 안. 절차집이 연결에 묶여 워크스페이스마다 복제해야 한다.

### 값 식은 두 가지만 둔다

결정일: 2026-12-03

- 입력 매핑을 `$input` · `$principal.userId` · 리터럴로 좁히면 승인 검증이 모든 참조를 정적으로 확인하고 다른 고객 ID 를 넣는 매핑도 쉽게 찾는다.
- 기각: 템플릿 식이나 조건식을 허용하는 안. 값 가공은 필요한 값 단계에서 하고 바인딩은 옮기기만 한다.

### 배열 · 객체 입력을 JSON 값으로 적는다

결정일: 2026-12-04

처음에는 값 식이 단일 값만 만들어 배열 · 객체 종류 입력을 매핑하지 못했다. 첫 적용 대상을 Cafe24 쇼핑몰로 바꾸면서 템플릿이 Cafe24 요청 operation 을 부르게 되어 이 제한을 풀었다.

- Cafe24 반품 · 취소 · 교환 요청 operation 은 품목 목록 `items` 를 배열로 받는다.
- HTTP `params.body` 와 같은 규칙이라 값 식을 푸는 풀이기 하나로 두 바인딩을 처리한다.
- 잎 값만 값 식이라 승인 검증이 모든 참조를 정적으로 확인하는 성질은 그대로다.
- 기각: 품목 없이 주문 전체로 요청하는 안. `items` 를 뺐을 때의 동작이 Cafe24 문서에 없다.
- 기각: 품목 목록 전용 값 식을 새로 만드는 안. 값 식 종류가 늘고 HTTP 본문과 규칙이 갈린다.

### 이메일과 웹훅은 연결에 있는 값을 다시 적지 않는다

결정일: 2026-12-25

- 보내는 주소 · 웹훅 URL · 서명 키는 워크스페이스마다 다르다. 절차집에 적으면 복제할 때 함께 옮겨진다.
- 승인한 사람이 볼 것은 누구에게 무엇을 보내는가다. 그래서 바인딩에는 받는 주소 · 제목 · 본문과 웹훅 본문만 둔다.
- 기각: 바인딩에서 보내는 주소를 바꿀 수 있게 하는 안. 메일 서버가 허락하지 않은 주소면 거절되고 받는 사람이 보낸 곳을 잘못 안다.
- 기각: 이메일에도 `responseExample` 을 적게 하는 안. 응답 모양이 하나로 정해져 있어 예시를 적을 까닭이 없다.

### MCP 바인딩에는 도구 규격의 사본을 적는다

결정일: 2026-12-26

- 승인 검증은 외부를 부르지 않는다. 필수 인자가 빠졌는지, 없는 인자를 적었는지 보려면 규격이 정의 안에 있어야 한다.
- 사본은 편집자가 가져올 때만 바뀐다. 서버 규격이 바뀌었는지는 실행할 때 다시 본다. 자세한 까닭은 [도구 규격의 사본을 절차집에 둔다](CLE-SOP-TOOL-SERVICE-MCP.md#도구-규격의-사본을-절차집에-둔다)에 있다.
- 크기 한도를 두지 않으면 도구 몇 개로 정의 본문 한도(1MB)가 찬다. 실제로 쓰는 도구 규격은 대개 수 KB 다.
- 기각: `outputSchema` 도 함께 적는 안. 알리지 않는 서버가 많아 응답 예시를 없앨 수 없다. 둘을 함께 두면 어느 쪽으로 경로를 확인했는지 헷갈린다.
- 기각: 연결 ID 를 바인딩에 적는 안. 위 「바인딩을 계약 안에 둔다」에서 버린 안과 같다.
