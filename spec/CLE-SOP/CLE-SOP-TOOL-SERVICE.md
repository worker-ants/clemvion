---
id: "CLE-SOP-TOOL-SERVICE"
title: "SOP 도구 실행기 — 통합별 규칙 · 안내 문서 검색"
type: "design"
version: 10
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-TOOL"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-TOOL"]
area: "CLE-SOP"
content_hash: "d396772d2609a023f38e0b8f8d075d55ba19c02e6bba34dfd8965d10427dc7a2"
read_as: "approved_fallback"
task: "CLE-T-NM50EW"
source_paths: []
mirror_sha256: "b9c2604473a7beb2bc6bf200ca23cb56419e3428b2b0883914fff974dfa3c0b4"
etag: "sha256-154a84b07de8fc54d7adabb7f3bfd76ee2f73e4500785b299f943d3b474b7a7a"
---
## 개요

[SOP 도구 실행기](CLE-SOP-TOOL.md)에서 서비스 유형마다 다른 규칙과 `returns: guides` 계약의 안내 문서 검색을 정한다. 이 문서가 맡는 요구사항은 부모 문서의 [하위 문서](CLE-SOP-TOOL.md#하위-문서) 절에 있다.

1단계 첫 적용 대상은 Cafe24 쇼핑몰이다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)). 주문 조회 · 취소 · 반품 · 교환 요청 도구를 Cafe24 바인딩으로 만든다.

| 종류 | 출시 단계 | 쓰는 도구 | 실행기가 더하는 것 |
| --- | --- | --- | --- |
| HTTP | 0단계부터 | 운영자가 자기 API 로 만드는 도구. 소유자 확인도 한다 | 경로 · 질의 · 본문 조립, 헤더, JSON 응답 읽기 |
| Cafe24 | 1단계 | 읽기 · 쓰기 계약 모두. 소유자 확인도 한다 | 권한 범위 확인, 회원 ID 출처 대조, 쓰기의 429 재전송 끄기, 클레임 상태 확인 |
| MakeShop | 1단계 | 소유자 확인이 필요 없는 읽기 계약 | 없음 |
| 안내 문서 검색 | 1단계 | `returns: guides` 계약 | 임베딩 유사도 검색 |

서비스마다 operation 을 찾고 보내는 일은 [실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)이 한다. 바인딩 형식은 [정의 형식](CLE-SOP-BOOK-SCHEMA.md#바인딩)이 정한다. MakeShop 쓰기 계약과 회원 확인은 [2단계에서 다룰 것](CLE-SOP-TOOL-SERVICE.md#2단계에서-다룰-것)에 있다.

## HTTP 바인딩

HTTP 바인딩은 연결 `base_url` 아래의 경로 하나를 부른다. 형식은 [정의 형식의 HTTP](CLE-SOP-BOOK-SCHEMA.md#http)가 정한다.

### 연결

- 연결은 `http` 서비스 유형의 통합이다. 연결 맵의 `connections.http` 로 고른다.
- 연결에 `base_url` 이 있어야 한다. 없으면 실행 층이 `HTTP_ORIGIN_MISMATCH` 로 막는다.
- 인증 방식은 통합이 정한 `api_key` · `bearer_token` · `basic` 가운데 하나다. 실행기는 인증 값을 읽지 않고 실행 층이 붙인다.
- 한 노드에 HTTP 연결은 하나다. 서로 다른 서버 두 곳을 부르는 절차집은 0 · 1단계에서 쓸 수 없다.

### 요청 조립

| 부분 | 만드는 법 |
| --- | --- |
| 메서드 | 바인딩 `method` 그대로 |
| 경로 | `path` 의 `{이름}` 마다 `params.path` 의 같은 이름 값 식을 푼 값을 넣는다 |
| 질의 | `params.query` 의 이름마다 값 식을 푼 값을 넣는다 |
| 본문 | `params.body` 의 JSON 객체에서 잎 값마다 값 식을 푼다 |

경로 자리표시자 값은 아래 규칙을 따른다.

- 문자열은 그대로, 숫자는 10진 문자열로, 불리언은 `true` · `false` 로 바꾼다.
- 바꾼 값을 경로 조각 하나로 퍼센트 인코딩한다. `/` · `?` · `#` 도 인코딩한다. 값이 경로를 넘어 다른 경로를 가리킬 수 없다.
- 값이 없거나 빈 문자열이거나 `.` · `..` 이면 `invalid_input` 이다.

질의와 본문은 아래 규칙을 따른다.

- 질의 값도 같은 규칙으로 문자열로 바꾼다. 값이 없는 선택 입력은 그 이름을 넣지 않는다.
- 본문 잎 값은 종류를 그대로 둔다. 값이 없는 선택 입력은 그 키를 뺀다. 빼서 빈 객체가 된 상위 키는 남긴다.
- GET · HEAD 에는 본문을 싣지 않는다. 승인 검사가 먼저 거른다.

URL 은 실행 층이 연결 `base_url` 과 경로 · 질의를 이어 만든다. 실행기는 `baseUrlOnly` 를 켜서 넘긴다. 이은 URL 이 `base_url` 의 origin 을 벗어나거나 연결에 `base_url` 이 없으면 실행 층이 보내기 전에 `HTTP_ORIGIN_MISMATCH` 로 막는다. 사설망 차단과 리다이렉트(최대 5번, origin 이 바뀌면 자격 증명을 떼고 따라감)도 실행 층이 한다([사설망 차단](../CLE-NODE-INT/CLE-NODE-INT-COMMON-ERROR.md#사설망-차단)).

### 소유자 확인

| 계약 | 바인딩 `owner` | 쇼핑몰 API 에 있어야 하는 것 |
| --- | --- | --- |
| 단건 조회 | `{ path }`. 응답에서 소유자 회원 ID 필드를 가리킨다 | 응답에 소유자 회원 ID 필드 |
| 목록 조회 | `{ path }`. 행 항목에서 소유자 회원 ID 필드를 가리킨다 | 행마다 소유자 회원 ID 필드 |
| 쓰기 | `{ check, params }`. 위 단건 조회 계약을 가리킨다 | 같은 대상의 단건 조회 API |

- 소유자 회원 ID 는 HMAC 서명에 넣은 회원 ID 와 같은 문자열이어야 한다. 실행기는 정규화 없이 그대로 견준다([소유자 값과 서명한 회원 ID](CLE-SOP-TOOL-OWNER.md#소유자-값과-서명한-회원-id)).
- HTTP 바인딩은 principal 의 회원 ID 출처를 대조하지 않는다. 출처 대조는 Cafe24 바인딩에만 한다([1단계 범위](CLE-SOP-TOOL-SERVICE.md#1단계-범위)).
- `$principal.userId` 는 `params.path` · `params.query` · `params.body` 어디에나 쓸 수 있다. 예를 들어 `GET /customers/{customerId}/orders` 의 `customerId` 에 넣어 회원의 주문 목록을 부른다.
- `$principal.userId` 로 거른 목록에도 `owner.path` 를 함께 둔다. 쇼핑몰이 거르기를 빠뜨려도 남의 행이 나가지 않는다.
- 쓰기 계약은 `owner.path` 만으로 확인하지 않는다. 대조하기 전에 상태가 이미 바뀌기 때문이다([쓸 수 없는 조합](CLE-SOP-TOOL-OWNER.md#쓸-수-없는-조합)).

### 조립 예시

부모 문서 [0단계 완료 확인](CLE-SOP-TOOL.md#0단계-완료-확인)의 시험 계약 둘로 본 처리다. `orders.get` 은 `GET /orders/{orderNo}` 이고 `owner.path` 가 `customerId` 다. `orders.createReturn` 은 `POST /orders/{orderNo}/returns` 이고 `owner.check` 로 `orders.get` 을 부른다.

| 계약과 입력 | 결과 |
| --- | --- |
| `orders.get`, 주문번호 `A-100` | `GET /orders/A-100` 을 보낸다 |
| `orders.get`, 주문번호 `A/100` | `GET /orders/A%2F100` 을 보낸다. 다른 경로가 되지 않는다 |
| `orders.get`, 주문번호 `..` | 보내지 않고 `invalid_input` |
| `orders.get`, principal `c-1`, 응답 `{ "orderNo": "A-100", "customerId": "c-1", "status": "delivered", "amount": 32000 }` | 성공. 출력은 `{ "주문번호": "A-100", "상태": "delivered", "금액": 32000 }` 이다 |
| `orders.get`, principal `c-2`, 같은 응답 | `not_found` |
| `orders.get`, principal `c-1`, 응답의 `amount` 가 문자열 `"32000"` | `output_mismatch`. 실행기는 값을 숫자로 바꾸지 않는다 |
| `orders.get`, principal `c-1`, 응답 본문이 HTML | `output_mismatch` |
| `orders.createReturn`, principal `c-1`, 주문번호 `A-100` | `GET /orders/A-100` 으로 소유자가 맞는 것을 확인한다. 그 뒤 `POST /orders/A-100/returns` 를 본문 `{ "reason": "customer_request" }` 와 `Idempotency-Key` 헤더로 보낸다 |
| `orders.createReturn`, principal `c-1`, 주문번호 `B-200` | 사전 조회 GET 만 가고 `not_found`. POST 는 가지 않는다 |

### 헤더

| 헤더 | 값 | 넣는 때 |
| --- | --- | --- |
| `Accept` | `application/json` | 늘 |
| `Content-Type` | `application/json` | 본문이 있을 때 |
| `Idempotency-Key` | 실행 키 문자열의 SHA-256 16진 문자열 | 쓰기 계약이고 메서드가 GET · HEAD 가 아닐 때 |

- 인증 헤더는 연결 자격 증명에서 실행 층이 붙인다. 이름이 같으면 자격 증명이 위 헤더를 덮는다.
- 인자 값으로 헤더를 만들지 않는다. 바인딩에도 헤더를 적는 자리가 없다.
- 같은 실행 키로 다시 부르면 `Idempotency-Key` 도 같다. 쇼핑몰이 이 헤더를 지키면 중복 방지가 한 겹 더 생긴다. 실행기는 이 헤더에 기대지 않는다.

### 응답

- 2xx 응답 본문을 JSON 으로 읽어 응답 경로의 뿌리로 쓴다.
- 본문이 비었거나 HEAD 요청이면 빈 객체 `{}` 로 본다.
- 본문을 JSON 으로 읽지 못하면 `output_mismatch` 다. 쓰기 계약이면 호출 기록은 `unknown` 이다.
- 429 응답의 `Retry-After` 는 초 값이나 HTTP 날짜를 밀리초로 바꿔 `retryAfterMs` 에 싣는다. 읽지 못하거나 음수면 싣지 않는다.
- 실패 응답의 본문은 결과에 싣지 않는다.

### 중복 실행 방지

HTTP 에는 멱등 키 규격이 없다. 그래서 HTTP 쓰기도 서비스 유형과 무관한 일반 규칙으로 막는다([중복 실행 방지](CLE-SOP-TOOL-CALL.md#중복-실행-방지)).

- 같은 action 의 재처리는 실행 키 호출 기록이 막는다.
- 같은 주문에 다른 요청 건이 겹치는 것은 대상 잠금이 막는다. 결과 모름 기록도 잠금 시간 안에는 막는다.
- 결과를 모르는 반품 접수는 runner 가 action 의 결과 확인 조회(`outcomeCheck`)로 푼다. 그래서 쇼핑몰 API 에는 접수 결과를 읽을 조회가 있어야 한다. 주문 조회 응답의 반품 상태나 반품 목록 조회가 그런 예다.
- 상태 코드 없이 실패한 쓰기 POST 는 자동으로 다시 보내지 않는다. 실행기도 다시 보내지 않고 실행 층의 HTTP 전송 경로에도 자동 재전송이 없다([다시 보내기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#다시-보내기)). 리다이렉트를 따라가는 요청은 재전송이 아니다.

### dry-run

- 실행 층은 GET · HEAD 가 아닌 HTTP 호출을 쓰기로 판정한다. 쓰기 계약은 선언한 부수효과로도 쓰기다.
- 그래서 dry-run 에서 실제로 보내는 HTTP 호출은 읽기 계약의 GET · HEAD 뿐이다. 쓰기 계약의 사전 조회 GET 은 실제로 간다.

### 활동 로그

- HTTP 바인딩 호출의 활동 로그에는 API 라벨이 없다(null).
- 메서드와 `host` + 경로를 남기고 질의는 남기지 않는다. 질의에 고객 값이 들어갈 수 있기 때문이다.
- 채우는 규칙의 정본은 [호출 API 식별 채우기 규칙](../CLE-INT/CLE-INT-DATA-ENTITY.md#호출-api-식별-채우기-규칙)이다. SOP 경로를 그 규칙에 더하는 일은 그 문서에서 한다.

## Cafe24 · MakeShop

### 1단계 범위

Cafe24 와 MakeShop 은 1단계에서 쓸 수 있는 범위가 다르다.

| 서비스 | 소유자 확인 · `$principal.userId` | 쓰기 계약 · 쓰기 operation |
| --- | --- | --- |
| Cafe24 | 쓴다. 외부 호출 전에 회원 ID 출처를 대조한다 | 쓴다. 429 재전송을 끄고 보낸다 |
| MakeShop | 쓰지 않는다 | 쓰지 않는다 |

Cafe24 바인딩은 아래 규칙을 따른다.

- 바인딩이 소유자 확인(`owner.path` · `owner.check`)을 하거나 값 식 `$principal.userId` 를 쓰면 외부 호출 전에 principal 의 출처를 노드가 고른 Cafe24 연결의 쇼핑몰과 대조한다. 맞지 않으면 외부 호출 없이 `auth`(`SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH`)다. 규칙의 정본은 [회원 ID 출처 확인](CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)이다.
- `owner.check` 가 Cafe24 조회 계약을 가리키면 그 조회 계약을 부르기 전에도 같은 대조를 한다.
- 쓰기는 [Cafe24 쓰기 계약](CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약), 소유자 경로는 [Cafe24 소유자 도구](CLE-SOP-TOOL-SERVICE.md#cafe24-소유자-도구), 클레임의 중복 접수는 [클레임 상태 확인](CLE-SOP-TOOL-SERVICE.md#클레임-상태-확인)이 정한다.

MakeShop 바인딩은 소유자 확인이 필요 없는 읽기 계약에만 쓴다. 상품 조회 · 재고 확인 · 배송 정책 안내 같은 도구다.

- 바인딩을 `access: owner` 계약에 쓰거나 `owner` 와 `$principal.userId` 를 쓰면 `auth`(`SOP_TOOL_BINDING_INVALID`)다([쓸 수 없는 조합](CLE-SOP-TOOL-OWNER.md#쓸-수-없는-조합)). 서버가 검증할 수 있는 MakeShop 회원 확인 경로가 없다.
- 쓰기 계약에 쓰거나 실행 층 `describe` 의 `effect` 가 쓰기인 operation 을 가리켜도 `auth`(`SOP_TOOL_BINDING_INVALID`)다. 승인 검사가 먼저 거르고 실행기는 쓸 수 없는 조합 확인에서 다시 본다.
- 쓰기를 막는 까닭은 쓰기 자동 재전송 금지다([쓰기 요청은 자동으로 다시 보내지 않는다](CLE-SOP-TOOL-CALL.md#쓰기-요청은-자동으로-다시-보내지-않는다)). MakeShop 클라이언트는 메서드와 상관없이 429 를 받으면 기다렸다가 최대 2번 다시 보낸다([다시 보내기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#다시-보내기)). 이 재전송은 호출 기록 밖에서 일어나고 재전송 끄기 옵션은 MakeShop 에 걸리지 않는다.
- 계약 `type` 과 함께 실행 층 판정도 본다. 읽기 계약을 쓰기 operation 에 묶으면 실행 층은 그 호출을 쓰기로 보내고 429 재전송도 일어난다.

두 서비스에 함께 걸리는 규칙은 아래와 같다.

- 읽기 호출에서는 429 재전송이 그대로 일어난다. 재전송 뒤에도 남은 429 는 `unavailable` 이다.
- 응답 경로의 뿌리는 Cafe24 · MakeShop 응답 본문이다. Cafe24 상품 조회면 `{ "product": { … } }` 라서 상품명 경로가 `product.product_name` 이다.
- 한 번에 한 페이지를 부르고 상태 코드와 실행 층 코드로 분류하는 규칙은 HTTP 와 같다.

### 권한 범위 확인

Cafe24 연결에만 한다. 실행기가 실행 층에 넘기는 `acquire` 안에서 통합을 얻은 뒤 실행 층의 `scopeStatus` 로 본다([권한 범위](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#권한-범위)). 실행 층의 `send` 와 `run` 은 권한 범위를 보지 않기 때문이다.

operation 의 권한 범위는 실행 층 `describe(…).requiredScope` 다. 메타데이터의 `scopeForOperation` 값이고 권한 범위 목록은 [Cafe24 권한 범위](CLE-C24-SCOPES)가 정한다.

| `scopeStatus` | 뜻 | 처리 |
| --- | --- | --- |
| `granted` | 연결 자격 증명의 `scopes` 목록에 그 이름이 있다 | 통합을 돌려주고 보낸다 |
| `missing` | 목록은 있는데 그 이름이 없다 | `acquire` 가 코드 `SOP_TOOL_SCOPE_MISSING`, `requestSent: false` 인 실패를 돌려준다. 결과는 `auth`(`SOP_TOOL_SCOPE_MISSING`)이고 요청과 활동 로그가 없다 |
| `unknown` | 자격 증명에 `scopes` 목록이 없다 | 확인을 건너뛰고 보낸다. 권한이 없으면 응답의 403 으로 `auth` 다 |

- 이름이 목록에 그대로 있어야 `granted` 다. 쓰기 범위가 읽기 범위를 포함한다고 가정하지 않는다.
- 쓰기 operation 도 같은 규칙이다. 주문 쓰기 operation 은 `mall.write_order` 가 목록에 있어야 `granted` 다.
- `unknown` 에서 권한 범위 부족 403 을 받으면 실행 층이 통합 상태를 바꿀 수 있다. 목록이 없는 연결은 이 위험을 안고 보낸다.
- MakeShop 연결은 권한 범위를 보지 않는다.
- 노드를 저장할 때 절차집이 쓰는 operation 의 권한 범위를 경고하는 일은 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)가 맡는다.

### Cafe24 쓰기 계약

Cafe24 바인딩의 쓰기 호출은 실행 층 `run` 의 429 재전송 끄기 옵션을 켜서 보낸다([다시 보내기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#다시-보내기)).

- 쓰기 호출은 계약 `type` 이 `read` 가 아니거나 실행 층 `describe` 의 `effect` 가 쓰기인 호출이다.
- 옵션이 켜지면 Cafe24 클라이언트는 429 를 받아도 다시 보내지 않는다. 쓰기의 429 는 `unavailable` 이고 호출 기록은 `not_executed` 다.
- `Retry-After` 가 있으면 `retryAfterMs` 에 싣는다. 실행기는 기다렸다가 다시 보내지 않는다.
- runner 가 같은 실행 키로 다시 부르면 기록이 `not_executed` 라서 다시 보낸다.
- 사전 조회와 상태 확인은 읽기 호출이라서 옵션을 켜지 않는다. 429 에는 지금처럼 다시 보낸다.
- Cafe24 클레임 생성 API 에는 멱등 키가 없다. 중복 접수는 호출 기록 · 대상 잠금과 아래 [클레임 상태 확인](CLE-SOP-TOOL-SERVICE.md#클레임-상태-확인)으로 막는다.
- 요청 operation 의 품목 목록 `items` 는 배열 입력이다. 바인딩에 적는 법은 [배열 · 객체 입력](CLE-SOP-BOOK-SCHEMA.md#배열--객체-입력)이 정한다.

### Cafe24 소유자 도구

Cafe24 쇼핑몰의 고객 식별은 HMAC 방식이다. 그 쇼핑몰에 설치된 서드파티 Cafe24 앱의 서버가 로그인한 회원의 Cafe24 `member_id` 를 `userId` 로 서명한다([웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md)). 그래서 principal 의 `userId` 는 Cafe24 `member_id` 다.

| operation | 응답 | 소유자 확인 |
| --- | --- | --- |
| 주문 조회 `order_get` | `{ "order": { … } }` | `owner.path: order.member_id` |
| 주문 목록 `order_list` | 행 경로 `orders` | `member_id: $principal.userId` 로 걸러 부른다. 행 소유자 경로 `member_id` 로 행마다 대조해 남의 행을 뺀다 |
| 품목 `order_items_list` · 배송 `order_shipments_list` | 회원 필드가 없다 | `owner.check` 로 `order_get` 조회 계약을 가리킨다 |
| 취소 · 반품 · 교환 요청 생성 | 쓰기다 | `owner.check` 로 `order_get` 조회 계약을 가리킨다 |

- `order.member_id` 와 서명한 `userId` 는 같은 `member_id` 체계다. 그래서 [회원 ID 대조](CLE-SOP-TOOL-OWNER.md#회원-id-대조) 규칙대로 글자 그대로 견준다.
- 서드파티 앱이 서명하는 값이 `member_id` 와 글자까지 같은지는 첫 쇼핑몰 연결 때 실제 호출로 확인한다.
- 클레임 요청 본문에는 회원 필드가 없어서 Cafe24 가 대신 막아 주지 않는다. 그래서 쓰기는 사전 조회로 소유자를 확인한다.
- 비회원 주문(`member_type` 3)은 `member_id` 가 없어서 대조가 늘 불일치다. 그래서 `not_found` 다. `member_id` 가 빈 문자열인지 필드가 없는지는 실측하지 않았고 어느 쪽이든 불일치다.

### 클레임 상태 확인

Cafe24 클레임 생성 operation 은 주 호출 전에 주문 품목 상태를 조회한다.

| 주 호출 operation | 상태 확인 operation |
| --- | --- |
| `cancellationrequests_create` | `order_items_list` |
| `returnrequests_create` | `order_items_list` |
| `exchangerequests_create_bulk` | `order_items_list` |
| `order_cancellation_create` | `order_items_list` |
| `order_return_create` | `order_items_list` |
| `order_exchange_create` | `order_items_list` |

- 앞의 셋은 고객 요청을 접수하는 요청 operation 이고 템플릿 `cafe24-cs-standard` 가 쓴다. 처리는 상점이 검토한 뒤 한다.
- 뒤의 셋은 주문 상태를 바로 바꾸는 직접 처리 operation 이다. 템플릿에는 쓰지 않지만 운영자가 직접 바인딩할 수 있어서 표에 둔다.

1. 호출 기록에 시작 기록을 넣은 뒤 상태 확인을 보낸다. 그래야 대상 잠금이 확인부터 주 호출까지 이어진다.
2. 주문번호는 주 호출 operation 입력의 `order_id` 를 쓴다. 같은 연결 · 신호로 실행 층에 보낸다. `calls` 에는 목적 값 `state_check` 로 남긴다.
3. 대상 품목은 주 호출 operation 입력의 품목 코드가 가리키는 품목이다. 요청 operation 은 `items[].order_item_code` 에 있는 품목 코드들이 대상이다. 품목 코드가 없으면 주문의 모든 품목이 대상이다.
4. 대상 품목 가운데 하나라도 아래에 걸리면 이미 접수된 것으로 본다.

| 품목 필드 | 이미 접수된 것으로 보는 값 |
| --- | --- |
| `claim_code` | 빈 값이 아니다 |
| `order_status` | `C` · `R` · `E` 로 시작한다(취소 · 반품 · 교환 계열) |
| `status_code` | `C1` · `C2` · `C3` · `E1` |

- 이미 접수됐으면 주 호출을 보내지 않고 `rejected`(`SOP_TOOL_ALREADY_APPLIED`)다. 호출 기록은 `not_executed` 다.
- `SOP_TOOL_ALREADY_STARTED` 는 같은 실행 키의 호출 기록이 막은 것이고 이 코드는 상대 서비스의 품목 상태가 막은 것이다.
- 상태 확인이 실패하면 읽기 호출 분류표대로 분류한다. 주 호출을 보내지 않았으므로 기록은 `not_executed` 다.
- dry-run 에서는 하지 않는다. 주 호출을 모의 응답으로 대신하기 때문이다.
- 상태 확인과 주 호출 사이에 상점 관리자나 고객이 다른 경로로 클레임을 넣으면 막지 못한다.
- 요청 operation 으로 접수한 품목의 `order_status` 가 `C` · `R` · `E` 로 시작하는 값(예: 취소신청 `C00`)으로 바뀌는지는 아직 모른다. 첫 쇼핑몰에서 실측한다.

판정 예시는 아래와 같다. 반품 요청(`returnrequests_create`)의 `items` 에 품목 1 만 넣은 경우다.

| 품목 1 | 품목 2 | 결과 |
| --- | --- | --- |
| `claim_code` 없음, `order_status` `N40`(배송 완료) | `claim_code` `R2024…`, `order_status` `R10` | 품목 2 는 대상이 아니다. 주 호출을 보낸다 |
| `claim_code` `R2024…`, `order_status` `R10` | `claim_code` 없음, `order_status` `N40` | `rejected`(`SOP_TOOL_ALREADY_APPLIED`) |

품목 코드가 없는 직접 처리 operation 이면 주문의 모든 품목이 대상이다. 그래서 첫 줄도 품목 2 에 걸려 `rejected` 다.

## 2단계에서 다룰 것

이 절은 요구사항이 아니다. 1단계에서 쓰지 않는 MakeShop 쓰기 계약과 회원 확인의 규칙을 남긴다. 2단계에서 정해지면 이 절을 요구사항으로 옮긴다. 근거는 [회원 확인 조사](../CLE-RESEARCH/CLE-RESEARCH-SOP-MEMBER.md)다. MCP 바인딩은 [영역 문서의 범위 밖](CLE-SOP.md#범위-밖)이 다룬다.

### MakeShop

- 실행 층의 429 재전송 끄기 옵션을 MakeShop 클라이언트도 따르게 되면 쓰기 계약을 연다([다시 보내기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#다시-보내기)). 그 뒤 쓰기의 429 는 Cafe24 와 같이 `unavailable` 이고 호출 기록은 `not_executed` 다.
- 소유자 확인이 필요 없는 쓰기 계약은 이 옵션만으로 열 수 있다. 소유자 확인이 필요한 쓰기는 회원 확인도 정해져야 한다.
- MakeShop 에는 위젯 뒤 회원을 서명으로 검증하는 경로를 찾지 못했다. 소유자 도구는 그런 경로가 생길 때 다시 본다.
- MakeShop 클레임 API 의 상태 기준은 조사하지 않았다.

## 안내 문서 검색

`returns: guides` 계약은 바인딩이 없다. 실행기가 같은 승인 버전의 안내 문서를 찾아 돌려준다. 실행 층을 부르지 않는다.

- 절차는 `guides.search.toolId` 로 부를 `returns: guides` 계약을 직접 적는다([안내 문서 넣기와 검색](CLE-SOP-BOOK-SCHEMA.md#안내-문서-넣기와-검색-guides)). 실행기는 받은 계약 ID 로만 찾는다.
- action 은 `returns: guides` 계약을 부르지 못한다. 검색은 절차의 `guides.search` 로만 한다. 이 조합은 [승인 검증](CLE-SOP-BOOK-CHECK.md)이 막는다. 실행기 입력에는 어느 자리에서 불렀는지가 없어서 실행기는 다시 확인하지 않는다.
- 검색어는 고객의 마지막 발화 원문이다. runner 가 `query` 에 넣는다. 그 규칙은 [SOP 턴 처리 — LLM 「안내 문서 검색」](CLE-SOP-TURN-LLM.md#안내-문서-검색)이 정한다.

### 입력

| 입력 | 형식 | 범위 |
| --- | --- | --- |
| `query` | 문자열 | 1자 이상 |
| `topK` | 정수, 선택 | 1 ~ 10, 기본 3 |

- `query` 가 비었거나 `topK` 가 범위를 벗어나면 `invalid_input` 이다.
- 검색어는 고객 발화 원문이라서 길 수 있다. 1,000자를 넘으면 앞 1,000자만 임베딩에 쓰고 실패로 보지 않는다.

### 안내 문서 임베딩

- 안내 문서 임베딩은 승인 때 개념 임베딩과 같은 임베딩 설정으로 계산해 승인 버전의 `guide_embeddings` 에 저장한다([임베딩 저장](CLE-SOP-BOOK.md#임베딩-저장)). 계산할 글과 저장 형식도 그 문서가 정한다.
- 실행기는 저장된 문서 임베딩을 읽기만 한다. 실행 때 문서 임베딩을 계산하지 않는다.
- 검색어 임베딩은 승인 버전에 기록한 임베딩 설정 · 모델로만 만든다. 지금 워크스페이스 기본 설정과 견주지 않는다. 문서 벡터와 같은 모델이어야 유사도가 뜻이 있기 때문이다. 검색어는 질의 쪽 입력 유형으로 부른다.
- 그 설정이 지워졌거나 설정의 모델이 버전에 기록한 모델과 다르면 `auth`(`SOP_TOOL_SEARCH_NOT_CONFIGURED`)다. 같은 초안을 다시 승인하면 지금 설정으로 계산한 새 버전이 생긴다.
- 임베딩을 쓸 수 없을 때 runner 가 어떻게 하는지는 [임베딩을 쓸 수 없을 때](CLE-SOP-TURN-LLM.md#임베딩을-쓸-수-없을-때)가 정한다.
- 검색어 임베딩은 저장하지 않는다. 고객 발화가 들어 있기 때문이다.
- 임베딩 호출은 상태를 바꾸지 않는 모델 호출이다. 통합 호출로 세지 않는다.
- 3,000자 안내 문서 한 건을 실제 임베딩 모델로 부른 시간 · 결과는 아직 재지 못했다. 2026-12-10 구현(NERV Task `CLE-T-B8WSZJ`) 때 쓸 수 있는 임베딩 제공자(API 키 · 로컬 모델)가 없었다. 첫 쇼핑몰에 적용할 때 모델 · 날짜 · 문서 수와 함께 잰다.

### 찾는 법

1. 그 승인 버전의 `guides` 에서 볼 수 있는 문서를 고른다. `acl.roles` 가 없는 문서는 누구나 본다. 있으면 principal 역할과 하나라도 겹쳐야 한다([역할](CLE-SOP-TOOL-OWNER.md#역할)).
2. 검색어 임베딩과 고른 문서마다 저장된 임베딩의 코사인 유사도를 구한다.
3. 유사도가 높은 순으로 `topK` 개를 고른다. 점수가 같으면 절차집에 적힌 순서를 따른다.

- 점수 하한은 두지 않는다. 검색 결과를 쓸지는 runner 가 정한다.
- 볼 수 있는 문서가 없어도 검색어 임베딩은 만든다. 역할에 따라 실패 코드가 달라지지 않는다.
- dry-run 에서도 같은 방법으로 찾는다. 모의 응답을 만들지 않는다.

### 결과

```json
{ "rows": [ { "docId": "return-policy", "title": "반품 안내", "body": "…", "score": 0.82 } ] }
```

- `ok: true` · `effect: read` · `owner.method: null` 이고 `calls` 는 비어 있다.
- 호출 기록과 활동 로그를 남기지 않는다.
- 볼 수 있는 문서가 없으면 `rows` 는 빈 배열이다.
- 검색어 임베딩을 만들지 못하면 `unavailable`(`SOP_TOOL_SEARCH_UNAVAILABLE`)이다.
- 임베딩이 없거나 값이 잘못된 안내 문서가 있거나 그 임베딩 설정을 쓸 수 없으면 `auth`(`SOP_TOOL_SEARCH_NOT_CONFIGURED`)다. 문서끼리나 검색어와 임베딩 차원이 달라도 같다.
- 입력 신호가 시한으로 끊기면 `unavailable`(`SOP_TOOL_TIMEOUT`)이다.

## 구현 위치

- `codebase/backend/src/modules/sop/tool/binding-adapter.ts` (어댑터의 모양)
- `codebase/backend/src/modules/sop/tool/binding-adapters.ts` (서비스와 어댑터 짝)
- `codebase/backend/src/modules/sop/tool/http-binding.ts` (HTTP 어댑터)
- `codebase/backend/src/modules/sop/tool/operation-binding.ts` (Cafe24 · MakeShop 어댑터)
- `codebase/backend/src/modules/sop/tool/sop-tool-executor.ts` (권한 범위 확인, 회원 ID 출처 확인, 클레임 상태 확인, 안내 문서 검색 분기)
- `codebase/backend/src/modules/sop/tool/sop-tool-owner.ts` (회원 ID 출처 판정, MakeShop 제한)
- `codebase/backend/src/modules/sop/tool/sop-tool-claim-state.ts` (클레임 상태 판정)
- `codebase/backend/src/modules/sop/tool/sop-guide-search.ts` (안내 문서 검색)
- `codebase/backend/src/modules/sop/tool/sop-guide-embeddings.ts` (안내 문서 임베딩 읽기)
- `codebase/backend/src/modules/sop/tool/sop-query-embedder.ts` (검색어 임베딩)
- `codebase/backend/test/sop-tool-shop.e2e-spec.ts`
- `codebase/backend/test/sop-tool-cafe24-owner.e2e-spec.ts`
- `codebase/backend/test/sop-guide-search.e2e-spec.ts`

## Rationale

### Cafe24 소유자 도구를 1단계에서 연다

결정일: 2026-12-04

- 첫 적용 대상이 Cafe24 쇼핑몰이 되었다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)). 주문 조회와 클레임 요청은 고객을 가려야 하므로 1단계에 소유자 도구가 있어야 한다.
- 쇼핑몰에 설치된 서드파티 Cafe24 앱의 서버가 회원 `member_id` 에 HMAC 서명을 붙인다. 호스팅 쇼핑몰이어도 서버가 검증한 회원 ID 를 얻는다. 서명 규격과 검증 순서는 바꾸지 않는다.
- 서명한 `userId` 와 주문의 `member_id` 는 같은 체계라서 기존 회원 ID 대조를 그대로 쓴다.
- 다른 쇼핑몰의 회원 ID 가 우연히 같으면 남의 주문이 열린다. 그래서 principal 의 출처가 노드의 Cafe24 연결과 같은 쇼핑몰인지 먼저 대조한다.
- 이력: 2026-12-03 에는 첫 적용 대상이 달라 이 규칙을 2단계 절에 두었다.
- 기각: Cafe24 Front SDK 회원 JWT(`method: 'cafe24'`)로 회원을 확인하는 안. clemvion 공개 앱과 실측 세 건이 필요하다. 방식 이름만 예약해 둔다.

### Cafe24 쓰기는 429 재전송을 끄고 연다

결정일: 2026-12-04

- 쓰기는 자동으로 다시 보내지 않는다. Cafe24 클라이언트는 429 에 쓰기도 다시 보내고 그 재전송은 호출 기록 밖에서 일어난다.
- 첫 적용 대상의 취소 · 반품 · 교환 요청이 모두 Cafe24 쓰기다. 재전송 끄기 옵션을 2단계로 미루면 1단계 템플릿에 쓰기 도구가 하나도 없다. 그래서 옵션을 1단계로 당긴다.
- 옵션을 켜면 429 가 `not_executed` 결과로 돌아온다. 다시 보낼지는 runner 가 정하고 같은 실행 키라서 호출 기록이 그 재전송을 본다.
- 계약 `type` 만 보면 읽기 계약을 쓰기 operation 에 묶어 옵션을 피할 수 있다. 그래서 실행 층의 부수효과 판정도 본다.
- 이력: 2026-12-03 에는 「1단계 Cafe24 · MakeShop 바인딩은 읽기 계약에만 쓴다」로 정했다. 재전송 끄기 옵션이 실행 층의 2단계 작업이었고 1단계 반품 접수는 HTTP 바인딩으로 만들었기 때문이다.
- 기각: 429 는 처리하지 않은 요청이라고 보고 재전송을 켠 채 쓰기를 허용하는 안. 실행기가 그 보장을 확인할 수 없고 재전송이 호출 기록에 남지 않는다.
- 기각: Cafe24 쓰기만 실행기가 실행 층을 거치지 않고 보내는 안. 전송 · 자격 증명 · 활동 로그 규칙이 실행 층과 갈라진다.

### 1단계 HTTP 쓰기에는 상태 확인을 두지 않는다

결정일: 2026-12-03

- HTTP 로 붙인 쇼핑몰 API 마다 반품 상태 필드가 다르다. 실행기가 공통 기준을 정할 수 없다.
- 대신 대상 잠금이 결과 모름 기록까지 막고 runner 가 결과 확인 조회로 결과를 읽는다.
- 이미 접수된 주문은 쇼핑몰이 4xx 로 거절하면 `rejected` 로 끝난다.
- 기각: HTTP 바인딩에 상태 확인 계약을 적는 형식을 더하는 안. 절차에서 조회 계약을 먼저 부르고 조건으로 거르는 방법이 이미 있다.

### Cafe24 클레임은 보내기 전에 품목 상태를 본다

결정일: 2026-12-04

- Cafe24 클레임 생성 API 에는 멱등 키가 없다. 호출 기록은 이 노드 안의 재처리만 막는다.
- 고객이 다른 세션이나 상점 화면에서 이미 접수한 품목에 다시 접수하면 클레임이 둘이 된다. 품목 상태를 보면 이 경우를 거를 수 있다.
- 템플릿은 고객 요청을 요청 operation 으로 접수만 한다. 취소 · 반품 · 교환의 처리는 상점이 검토한 뒤 한다. 직접 처리 operation 은 상점의 검토 없이 주문 상태를 바로 바꾸기 때문이다.
- 이력: 2026-12-03 에는 직접 처리 operation 셋에 대해 2단계 안으로 정했다. 첫 적용 대상이 Cafe24 가 되어 1단계로 옮기고 요청 operation 셋을 더했다.
- 기각: Cafe24 가 중복 접수를 거절하기를 기대하는 안. [회원 확인 조사](../CLE-RESEARCH/CLE-RESEARCH-SOP-MEMBER.md)에서 그런 보장을 찾지 못했다.
- 기각: 템플릿에 직접 처리 operation(`order_cancellation_create` · `order_return_create` · `order_exchange_create`)을 쓰는 안. 상점의 검토 없이 주문 상태가 바로 바뀐다.

### 권한 범위는 보내기 전에 본다

결정일: 2026-12-03

- Cafe24 의 권한 범위 부족 403 은 통합 상태를 `insufficient_scope` 로 바꾼다. 같은 통합을 쓰는 다른 워크플로우가 모두 멈춘다.
- 절차집이 쓰는 operation 하나의 권한이 빠진 일로 통합 전체를 멈출 까닭이 없다.
- 실행 층은 판정 값만 주고 막지 않는다. 그래서 실행기가 `acquire` 안에서 막는다.
- 기각: 403 을 받고 분류만 하는 안. 통합 상태가 이미 바뀐 뒤다.
- 기각: `unknown` 도 `missing` 처럼 막는 안. `scopes` 목록이 없는 연결은 Cafe24 도구를 하나도 쓰지 못하고 그 절차가 늘 처리 넘김으로 끝난다.

### 자리표시자 값은 경로 조각 하나로 인코딩한다

결정일: 2026-12-03

- 주문번호 자리에 `../admin` 같은 값이 들어오면 다른 경로를 부를 수 있다.
- 인코딩하고 `.` · `..` 를 거절하면 값이 경로 조각 하나를 넘지 못한다.
- 기각: 값을 그대로 끼워 넣고 실행 층의 origin 검사에 맡기는 안. origin 안의 다른 경로는 막지 못한다.

### 인자로 헤더를 만들지 않는다

결정일: 2026-12-03

- 헤더에는 인증과 라우팅이 실린다. 대화에서 온 값이 헤더에 들어가면 인증을 바꾸거나 다른 테넌트를 가리킬 수 있다.
- 기각: 바인딩에 헤더 값 식을 허용하는 안. 필요한 값은 경로 · 질의 · 본문으로 넘길 수 있다.

### Idempotency-Key 는 실행 키의 해시다

결정일: 2026-12-03

- 실행 키에는 실행 ID 와 노드 ID 가 들어 있다. 외부 서버에 내부 ID 를 넘길 까닭이 없다.
- 해시는 같은 실행 키에서 늘 같다. 재시도에서도 같은 값이 나간다.
- 기각: 호출마다 새 UUID 를 만드는 안. runner 재시도가 다른 키로 나가서 쇼핑몰의 중복 방지가 듣지 않는다.

### 안내 문서는 임베딩 유사도로 찾는다

결정일: 2026-12-03

- 고객 질문은 문서 제목과 다른 말로 온다. 낱말이 맞는지로 찾으면 한국어 어미 변화와 바꿔 말하기에 약하다.
- 기각: LLM 에게 모든 안내 문서를 넣고 고르게 하는 안. 문서가 늘면 턴마다 입력이 커진다.

### 안내 문서 임베딩은 승인 때 계산해 버전에 둔다

결정일: 2026-12-03

- 개념 임베딩과 같은 방식이다. 승인 버전 하나에 분류와 검색이 쓰는 벡터가 함께 들어 있다.
- SOP 골든셋 재생은 같은 승인 버전이면 같은 검색 결과를 내야 한다. 벡터가 버전에 있으면 재생이 문서 쪽 임베딩을 다시 부르지 않는다.
- 승인한 것만 실행한다. 실행 때 계산하면 임베딩 모델이 바뀔 때 승인 없이 검색 결과가 달라진다.
- 첫 검색이 문서 수만큼 임베딩 호출을 기다리지 않는다.
- 기각: 실행기가 (버전, 모델) 단위로 처음 쓸 때 계산해 저장하는 안. 위 둘째 · 셋째 이유로 받지 않는다.
- 기각: 지금 워크스페이스 기본 설정으로 검색어를 임베딩하는 안. 문서 벡터와 모델이 다르면 유사도가 뜻이 없다.
- 기각: 1,000자를 넘는 검색어를 `invalid_input` 으로 거절하는 안. 검색어가 고객 발화 원문이라서 긴 발화마다 안내 문서를 찾지 못한다.
