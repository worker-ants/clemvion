---
id: "CLE-SOP-TOOL-SERVICE-HTTP"
title: "SOP 도구 실행기 — HTTP 바인딩"
type: "design"
version: 1
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-TOOL-SERVICE"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-TOOL", "CLE-SOP-TOOL-SERVICE"]
area: "CLE-SOP"
content_hash: "66436180da1588fae08f2a53e68dd99cac911957b0d889d55664aff37e274a77"
read_as: "approved_fallback"
task: "CLE-T-S56K6B"
source_paths: []
mirror_sha256: "5a0339d7a8d9d70cce3a199eeabdce7466163b1f215e6e2131d3199e0c303e81"
etag: "sha256-de6c00b874afa2d785585506ca77202cebebbcad4c18787fb523f2cfd6b13115"
---
## 개요

[SOP 도구 실행기](CLE-SOP-TOOL.md)가 HTTP 바인딩을 요청으로 바꾸고 응답을 읽는 규칙을 정한다. 상위 문서는 [통합별 규칙 · 안내 문서 검색](CLE-SOP-TOOL-SERVICE.md)이고 맡는 요구사항은 그 문서의 [하위 문서](CLE-SOP-TOOL-SERVICE.md#하위-문서) 절에 있다.

HTTP 바인딩은 0단계부터 쓴다. 운영자가 자기 API 로 만드는 도구를 부르고 소유자 확인도 한다.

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

SOP 도구 실행기 [0단계 완료 확인](CLE-SOP-TOOL.md#0단계-완료-확인)의 시험 계약 둘로 본 처리다. `orders.get` 은 `GET /orders/{orderNo}` 이고 `owner.path` 가 `customerId` 다. `orders.createReturn` 은 `POST /orders/{orderNo}/returns` 이고 `owner.check` 로 `orders.get` 을 부른다.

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

HTTP 에는 멱등 키 규격이 없다. 그래서 HTTP 쓰기도 서비스 유형과 무관한 일반 규칙으로 막는다([중복 실행 방지](CLE-SOP-TOOL-CALL-DEDUP.md#중복-실행-방지)).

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

## 구현 위치

- `codebase/backend/src/modules/sop/tool/http-binding.ts` (HTTP 어댑터)
- `codebase/backend/test/sop-tool-executor.e2e-spec.ts` (가짜 쇼핑몰 HTTP 서버로 본 조회 · 반품 접수)

## Rationale

### 1단계 HTTP 쓰기에는 상태 확인을 두지 않는다

결정일: 2026-12-03

- HTTP 로 붙인 쇼핑몰 API 마다 반품 상태 필드가 다르다. 실행기가 공통 기준을 정할 수 없다.
- 대신 대상 잠금이 결과 모름 기록까지 막고 runner 가 결과 확인 조회로 결과를 읽는다.
- 이미 접수된 주문은 쇼핑몰이 4xx 로 거절하면 `rejected` 로 끝난다.
- 기각: HTTP 바인딩에 상태 확인 계약을 적는 형식을 더하는 안. 절차에서 조회 계약을 먼저 부르고 조건으로 거르는 방법이 이미 있다.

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
