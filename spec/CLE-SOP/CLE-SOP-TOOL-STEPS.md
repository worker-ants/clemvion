---
id: "CLE-SOP-TOOL-STEPS"
title: "SOP 도구 실행기 — 바인딩 해석 · 매핑 · dry-run"
type: "design"
version: 7
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-TOOL"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-TOOL"]
area: "CLE-SOP"
content_hash: "44e6c214e7ef384455884247f2a6ce2d5daa18e3839963fe015450fb398bbe3c"
read_as: "approved_fallback"
task: "CLE-T-H04HYM"
source_paths: []
mirror_sha256: "cf7c1d83ea273c050783682034ec42facd59cb32bfd3639f7862bdb406ab0871"
etag: "sha256-7c9c91cf6b28a24ddc0eaf98c77c0babfef36f5456ec4c1d30e81f11f71f8ff6"
---
## 개요

[SOP 도구 실행기](CLE-SOP-TOOL.md#실행-7단계) 7단계 가운데 바인딩을 읽고 값을 옮기는 단계를 정한다. 1단계(계약과 연결 찾기), 3단계(입력 매핑과 규격 검사), 4단계(dry-run), 6단계(응답 매핑과 출력 검증)다. 이 문서가 맡는 요구사항은 부모 문서의 [하위 문서](CLE-SOP-TOOL.md#하위-문서) 절에 있다.

0단계의 소유자 도구는 HTTP 바인딩으로 가짜 쇼핑몰 API 를 부른다([0단계 완료 확인](CLE-SOP-TOOL.md#0단계-완료-확인)). 1단계 템플릿의 소유자 도구는 Cafe24 바인딩으로 Cafe24 operation 을 부른다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)). 이 문서의 규칙은 모든 바인딩에 똑같이 쓴다. 서비스 유형마다 다른 부분은 [통합별 규칙](CLE-SOP-TOOL-SERVICE.md)에 있다.

계약 · 바인딩 · 값 식의 형식은 [절차집 — 정의 형식](CLE-SOP-BOOK-SCHEMA.md)이 정한다. 이 문서는 그 형식을 실행 때 어떻게 읽는지 정한다. 승인 때 걸러지는 에러도 실행기가 다시 확인한다. 승인 검사가 바뀌거나 빠져도 잘못된 호출이 외부로 나가지 않게 하기 위해서다.

## 1단계 계약과 연결 찾기

### 승인 버전과 계약

1. `bookVersionId` 로 절차집 버전을 찾는다. 그 버전이 입력 `workspaceId` 의 절차집에 속하고 승인을 거친 버전이어야 한다. 지금 승인본이 아니어도 된다. 한 턴은 시작할 때 정한 버전 하나로 돌고 그 사이 새 버전이 승인될 수 있기 때문이다([요청 건과 절차 진행 「승인 버전 이행」](CLE-SOP-TURN-CASE.md#승인-버전-이행-0단계)).
2. 그 버전의 `compiled` 에서 `contractId` 계약을 찾는다.
3. 버전이 없거나 조건에 맞지 않거나 계약이 없으면 `auth`(`SOP_TOOL_CONTRACT_NOT_FOUND`)다.
4. 계약이 `returns: guides` 면 바인딩을 보지 않고 [안내 문서 검색](CLE-SOP-TOOL-SERVICE.md#안내-문서-검색)으로 간다.
5. `returns: data` 계약에 바인딩이 없으면 `auth`(`SOP_TOOL_BINDING_INVALID`)다.

같은 버전의 `compiled` 는 바뀌지 않는다. 실행기는 버전 ID 를 키로 읽은 결과를 캐시해도 된다.

### 연결 고르기

- 바인딩 `service` 로 입력 `connections` 에서 연결을 고른다. `http` 바인딩은 `connections.http` 를 쓴다.
- 워크플로우 바인딩은 연결을 쓰지 않는다. 입력 `workflows` 에서 이름표로 워크플로우 ID 를 고른다. 고른 값이 없는지는 3단계에서 본다([부르기 전](CLE-SOP-TOOL-SERVICE-WF.md#부르기-전)).
- 고를 연결이 없으면 외부 호출 없이 `auth`(`SOP_TOOL_NO_CONNECTION`)다. HTTP 바인딩도 연결이 있어야 한다. 주소와 인증을 연결에서만 읽기 때문이다.
- 1단계는 연결이 있는지만 본다. 실제로 연결을 얻는 일은 5단계에서 실행 층이 `acquire` 를 부를 때 한다. dry-run 에서 모의 응답으로 대신하는 호출은 연결을 얻지 않는다.
- Cafe24 연결에는 노드가 넣은 `mallId` 가 함께 온다. 연결 행의 평문 `mall_id` 열 값이다. 소유자 확인 단계의 회원 ID 출처 대조는 이 값을 쓰고 `acquire` 를 부르지 않는다. 그래서 dry-run 에서도 같은 대조를 한다. `mallId` 가 비었을 때의 처리는 [회원 ID 출처 확인](CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)이 정한다.

### 연결 얻기

실행기가 실행 층에 넘기는 `acquire` 는 통합 노드가 쓰는 연결 얻기와 같은 확인을 거친다.

| 확인 | 근거 |
| --- | --- |
| 통합이 실행의 워크스페이스에 속한다 | [통합 사용 판정](../CLE-INT/CLE-INT-MANAGE-USE.md#개인-통합-사용-판정) |
| 통합의 서비스 유형이 바인딩 `service` 와 같다. 다르면 `INTEGRATION_TYPE_MISMATCH` | [공통 에러 코드](../CLE-NODE-INT/CLE-NODE-INT-COMMON-ERROR.md#공통-에러-코드) |
| 통합이 연결됨 상태이고 자격 증명이 갖춰져 있다 | [공통 에러 코드](../CLE-NODE-INT/CLE-NODE-INT-COMMON-ERROR.md#공통-에러-코드) |
| 개인 통합이면 그 워크플로우 노드가 쓸 수 있다. 노드 ID 와 `fromExpression` 을 사용 판정에 넘긴다 | [통합 사용 판정](../CLE-INT/CLE-INT-MANAGE-USE.md#개인-통합-사용-판정) |
| Cafe24 연결이면 실행 층 `scopeStatus` 가 `missing` 이 아니다(1단계 범위) | [통합별 규칙](CLE-SOP-TOOL-SERVICE.md#권한-범위-확인) |

- `acquire` 는 던지지 않는다. 확인에 걸리면 `OpFailure` 를 돌려주고 `run` 이 그것을 그대로 결과로 낸다. 요청은 나가지 않았고(`requestSent: false`) 활동 로그도 없다([결과와 에러](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#결과와-에러)).
- 실행기는 연결 얻기에서 난 실패를 `auth` 로 바꾼다. 코드는 `SOP_TOOL_AUTH_FAILED` 이고 근거 코드는 `sourceCode` 에 싣는다. 권한 범위가 모자라면 `SOP_TOOL_SCOPE_MISSING` 이다.
- `acquire` 안에서 예상하지 못한 예외가 나도 실행 층이 `INTEGRATION_CALL_FAILED` 실패로 돌려준다. 실행기는 이것도 `auth` 로 바꾼다.
- 한 실행기 호출에서 사전 조회 · 클레임 상태 확인과 주 호출이 같은 연결을 쓰면 연결을 호출마다 얻는다. 사이에 통합 상태가 바뀌면 뒤 호출이 그 상태를 본다.

## 3단계 입력 매핑과 규격 검사

3단계는 2단계(역할 · 소유권)를 지난 뒤에 한다. 순서는 아래와 같다. 앞에서 걸리면 뒤를 하지 않는다.

1. 계약 입력에 없는 인자는 버린다.
2. 남은 인자를 계약 입력 규격으로 검사한다.
3. 참조 필드의 출처를 검사한다.
4. 바인딩 `params` 의 값 식을 풀어 operation 입력이나 HTTP 요청, 메일, 웹훅 본문, MCP 인자, 워크플로우 입력의 값을 만든다.

### 입력 규격 검사

값이 없다는 말은 인자가 없거나 값이 `null` 이거나 빈 문자열이라는 뜻이다.

| 종류(`kind`) | 받는 값 |
| --- | --- |
| `string` · `text` | 문자열 |
| `number` | 유한한 숫자. 숫자 모양의 문자열은 받지 않는다 |
| `boolean` | `true` · `false` |
| `enum` | 문자열이고 `values` 가운데 하나 |

- 필수 필드의 값이 없으면 `invalid_input` 이다.
- 값이 있는데 종류나 선택지에 맞지 않으면 `invalid_input` 이다.
- 실행기는 값을 바꾸지 않는다. 문자열 앞뒤 공백 제거, 대소문자 맞추기, 숫자 변환은 runner 가 슬롯 값을 정규화할 때 한다.
- 실패 결과의 코드는 `SOP_TOOL_INVALID_INPUT` 하나다. 어느 필드가 왜 걸렸는지는 서버 경고 로그에 필드 이름으로만 남기고 값은 남기지 않는다.

### 참조 필드의 출처

참조 필드는 이름이 절차집 개념 체계의 어느 클래스 `identifier` 와 같은 계약 입력 필드다. 주문 클래스의 `identifier` 가 `주문번호` 면 `orders.get` 의 입력 `주문번호` 가 참조 필드다.

- 참조 필드 인자의 출처는 `user` · `api` · `previous-output` 가운데 하나여야 한다. 그 밖의 태그면 `invalid_input` 이다.
- 태그의 뜻은 [값 출처와 검증](CLE-SOP-TURN-VALID.md#값-출처-태그)이 정한다. runner 도 같은 검사를 한다. 실행기 검사는 runner 검사가 빠졌을 때 남의 주문번호를 모델이 지어내 부르는 길을 막는다.
- 이름이 같지 않으면 참조 필드로 보지 않는다. 절차집 작성자가 참조 값을 다른 이름으로 받으면 이 검사가 걸리지 않는다. 그런 계약은 `access: owner` 의 소유권 확인으로 막는다.

### 값 식

바인딩 `params` 의 값마다 아래 규칙으로 푼다. 값 식은 값 하나 전체를 차지한다. 문자열 중간에 있는 `$` 는 리터럴 글자다.

| 적힌 값 | 넣는 값 |
| --- | --- |
| `$input.<필드>` | 그 계약 입력 필드의 인자 값. 값이 없는 선택 입력이면 그 키를 operation 입력에서 뺀다 |
| `$principal.userId` | principal 의 `userId`. principal 이 없으면 2단계에서 이미 `not_found` 로 끝났다. Cafe24 바인딩에서 principal 출처가 노드의 Cafe24 연결 쇼핑몰과 같지 않으면 2단계에서 이미 `auth`(`SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH`)로 끝났다([회원 ID 출처 확인](CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)) |
| `$$` 로 시작하는 문자열 | 앞의 `$` 하나를 뗀 문자열 |
| 그 밖의 리터럴 | 적힌 문자열 · 숫자 · 불리언 그대로 |

- `$input.` 뒤의 필드가 계약 입력에 없거나 위 형식이 아닌 `$` 식이면 `auth`(`SOP_TOOL_BINDING_INVALID`)다. 승인 검사가 먼저 거르는 에러다.
- HTTP 바인딩의 `params.path` · `params.query` · `params.body` 를 푸는 규칙은 [HTTP 바인딩](CLE-SOP-TOOL-SERVICE.md#http-바인딩)에 있다.
- 이메일의 `params.to` · `params.subject` · `params.text` 와 웹훅의 `params.body` 를 푸는 규칙은 [이메일 · 웹훅 바인딩](CLE-SOP-TOOL-SERVICE-MSG.md)에 있다.
- MCP 의 `params` 를 푸는 규칙은 [MCP 바인딩](CLE-SOP-TOOL-SERVICE-MCP.md#요청-만들기)에, 워크플로우의 `params` 를 푸는 규칙은 [워크플로우 바인딩](CLE-SOP-TOOL-SERVICE-WF.md#입력)에 있다.
- `owner.check` 의 `params` 도 같은 규칙으로 풀어 조회 계약의 인자로 넘긴다. 이렇게 넘긴 인자의 출처는 주 계약 인자의 출처를 그대로 쓴다([사전 조회](CLE-SOP-TOOL-OWNER.md#사전-조회)).

#### 배열 · 객체 입력

Cafe24 · MakeShop 바인딩에서 종류가 배열 · 객체인 operation 입력은 JSON 값(배열 · 객체)으로 적는다. 형식은 [배열 · 객체 입력](CLE-SOP-BOOK-SCHEMA.md#배열--객체-입력)이 정한다.

- JSON 값의 잎마다 위 표로 푼다. 배열 · 객체의 모양은 적힌 그대로 둔다.
- 잎이 값이 없는 선택 입력이면 그 키를 뺀다. 배열 원소 안의 키도 같다. HTTP 본문과 같은 규칙이다.
- 예를 들어 `items: [{ order_item_code: $input.itemCode, quantity: $input.quantity }]` 에서 `quantity` 가 값이 없는 선택 입력이면 `items` 원소에서 `quantity` 키를 빼고 넘긴다.
- 스칼라 입력에 JSON 배열 · 객체를 적거나 배열 · 객체 입력에 단일 값 식을 적으면 `auth`(`SOP_TOOL_BINDING_INVALID`)다. 승인 검사가 먼저 거르는 에러다.

### 요청 값 검사

HTTP 바인딩은 실행기가 경로 자리표시자 · 질의 · 본문을 직접 만들고 검사한다. 자리표시자 값이 비었거나 `.` · `..` 이면 `invalid_input` 이다([HTTP 바인딩](CLE-SOP-TOOL-SERVICE.md#http-바인딩)).

이메일 바인딩은 실행기가 받는 주소의 값 출처와 형식을 본다. 조회 응답에서 읽은 값이 아닌 계약 입력이거나 형식이 틀리면 `invalid_input` 이다. 제목이나 본문이 비어도 같다([받는 주소](CLE-SOP-TOOL-SERVICE-MSG.md#받는-주소)).

MCP 바인딩은 푼 인자를 규격 사본과 함께 실행 층에 넘긴다. 사본과 맞지 않으면 `invalid_input` 이다([인자 대조](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MCP.md#인자-대조)).

워크플로우 바인딩은 실행기가 워크플로우를 찾고 푼 값을 수동 트리거 파라미터에 맞춘다. 값이 비었거나 형 변환에 실패하면 `invalid_input` 이다([부르기 전](CLE-SOP-TOOL-SERVICE-WF.md#부르기-전)).

Cafe24 · MakeShop 바인딩은 푼 값을 실행 층에 operation 입력으로 넘긴다. 실행 층은 operation 정의로 입력을 검사한다.

| 실행 층 코드 | 실행기 분류 | 까닭 |
| --- | --- | --- |
| `*_MISSING_FIELDS` | `invalid_input` | 값이 없는 선택 입력을 빼서 operation 필수 필드가 비었다. 고객에게 다시 물어 채울 수 있다 |
| `*_INVALID_PAGINATION` | `invalid_input` | 인자로 받은 페이지 값이 범위 밖이다 |

그 밖의 실행 층 코드는 [에러 분류](CLE-SOP-TOOL-OWNER.md#에러-분류)를 따른다.

- 배열 · 객체 입력의 원소 안 필드는 승인 검사가 보지 못한다. 실행 층이 operation 정의로 검사하고 그 코드는 위 표대로 나눈다. 원소 안 키를 빼서 필수 필드가 빈 경우도 `*_MISSING_FIELDS` 면 같은 `invalid_input` 이다.
- 실행 층이 거르지 못한 원소 안 누락은 상대 서버의 4xx 로 오고 [에러 분류](CLE-SOP-TOOL-OWNER.md#에러-분류)를 따른다.

## 4단계 dry-run

dry-run 은 1단계 범위다. dry-run 실행(`dryRun: true`)에서 무엇을 보내고 무엇을 모의로 대신할지는 [실행 층의 dry-run 판정](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#dry-run-판정)이 정한다. 실행기는 판정에 쓸 값만 넘긴다.

| 실행 층에 넘기는 값 | 내용 |
| --- | --- |
| `dryRun` | dry-run 실행이면 `'writes'`, 아니면 `'off'` |
| `declaredEffect` | 계약 `type` 이 `read` 가 아니면 `'write'` |

- 쓰기 계약은 바인딩의 메서드와 무관하게 모의 응답으로 대신한다. 계약이 상태를 바꾼다고 적었기 때문이다.
- 읽기 계약은 실행 층 판정을 따른다. HTTP 는 GET · HEAD 만 실제로 보낸다. Cafe24 · MakeShop 은 GET operation 을 보내고 메서드가 GET 이 아니거나 예외 목록에 있는 operation 은 모의 응답으로 대신한다. 이메일 · 웹훅과 MCP 는 늘 모의 응답으로 대신한다. 실행 층을 쓰지 않는 워크플로우 바인딩은 실행기가 늘 모의 응답으로 대신한다.
- 사전 조회는 읽기 계약이라서 dry-run 에서도 실제로 보낸다. 그래서 dry-run 결과에도 소유권 확인이 반영된다. MCP 조회와 워크플로우 조회는 모의 응답이라 소유권이 확인되지 않는다([사전 조회](CLE-SOP-TOOL-OWNER.md#사전-조회)).
- dry-run 의 쓰기 계약은 반드시 모의 응답으로 대신하므로 실행기는 호출 기록을 열지 않고 대상 잠금도 걸지 않는다.
- Cafe24 클레임 상태 확인도 dry-run 에서는 하지 않는다. 주 호출을 모의 응답으로 대신하기 때문이다([클레임 상태 확인](CLE-SOP-TOOL-SERVICE.md#클레임-상태-확인)).

### 모의 응답

실행 층이 호출을 모의로 대신하면 실행기는 실행 층이 돌려준 미리보기를 쓰지 않는다. 계약 출력 규격으로 모의 응답을 만든다.

| 종류 | 모의 값 |
| --- | --- |
| `string` · `text` | `"dry-run"` |
| `number` | `0` |
| `boolean` | `false` |
| `enum` | `values` 의 첫 값 |

- 선택 출력 필드는 넣지 않는다.
- 목록 계약의 `rows` 는 빈 배열이다.
- `internal` 필드도 같은 규칙으로 만든다.
- 결과는 `ok: true` · `dryRun: true` 이고 `calls` 에 `outcome: mocked` 기록이 하나 남는다. 모의 응답으로 대신한 호출은 연결을 얻지 않고 활동 로그도 남지 않는다.
- 상대 서버의 응답이 없으므로 `owner.path` 대조는 하지 않는다. 모의 응답은 고객 데이터가 아니기 때문이다.

## 6단계 응답 매핑과 출력 검증

호출이 성공하면(HTTP 로 부르는 서비스는 2xx, 이메일은 메일 서버가 받음, MCP 는 `isError` 가 아닌 도구 결과, 워크플로우는 `completed` 로 끝난 자식 실행) 아래 순서로 처리한다.

1. 응답 본문을 얻는다. 뿌리는 실행 층이 돌려준 응답 본문이다. HTTP 는 JSON 으로 읽는다([HTTP 응답](CLE-SOP-TOOL-SERVICE.md#http-바인딩)). 웹훅은 계약에 출력이 있을 때만 읽는다([웹훅 응답](CLE-SOP-TOOL-SERVICE-MSG.md#웹훅-응답)). 이메일의 뿌리는 `{ messageId, accepted, rejected }` 다. MCP 의 뿌리는 도구 결과에서 고른다([MCP 응답](CLE-SOP-TOOL-SERVICE-MCP.md#응답)). 워크플로우의 뿌리는 자식 실행의 최종 출력이다([워크플로우 응답](CLE-SOP-TOOL-SERVICE-WF.md#응답)).
2. 바인딩에 `owner.path` 가 있으면 소유자를 대조한다([소유권](CLE-SOP-TOOL-OWNER.md#소유권)). 단건 응답에서 맞지 않으면 `not_found` 로 끝낸다.
3. 바인딩 `output` 의 필드마다 응답 경로를 읽어 계약 출력에 옮긴다.
4. 바인딩 `rows` 가 있으면 행 목록을 만든다.
5. 옮긴 값을 계약 출력 규격으로 검사한다.

3xx · 4xx · 5xx 와 상태 코드 없는 실패는 6단계를 하지 않고 [에러 분류](CLE-SOP-TOOL-OWNER.md#에러-분류)로 간다.

### 응답 경로

| 경로 | 뜻 |
| --- | --- |
| 빈 문자열 | 응답 본문 전체 |
| `customerId` | 최상위의 `customerId` |
| `order.customer.id` | `order` 안 `customer` 의 `id` |
| `items[0].status` | `items` 배열 첫 항목의 `status` |
| `data.list[2][0]` | 배열 안 배열의 항목 |

- 조각은 점으로 나눈다. 조각마다 키 이름 하나와 그 뒤의 `[n]` 0개 이상이다. `n` 은 0 이상의 정수다.
- 키 이름은 대소문자까지 정확히 같아야 한다.
- 키가 없거나 첨자가 범위 밖이거나 객체 · 배열이 아닌 값 안으로 들어가려 하면 경로가 끊긴다. 끊긴 경로는 값이 없는 것이다.
- JSON `null` 도 값이 없는 것으로 본다.
- 점이나 대괄호가 들어간 키는 경로로 쓸 수 없다. 그런 키를 쓰는 HTTP API 는 응답 모양을 바꿔야 한다. Cafe24 · MakeShop 응답에는 없다.

### 출력 매핑

- 바인딩 `output` 에 적힌 필드만 계약 출력에 옮긴다. 응답의 다른 필드는 결과 · 추적 · 서버 로그 어디에도 싣지 않는다.
- 값은 바꾸지 않고 옮긴다. 숫자 모양의 문자열을 숫자로 바꾸지 않는다.
- 응답 필드 메타데이터와 HTTP · 웹훅 · MCP · 워크플로우 `responseExample` 은 승인 검사에만 쓴다. 실행 때는 응답 본문만 본다.

### 행 매핑

목록 계약은 바인딩 `rows { path, fields }` 로 행을 만든다.

- `rows.path` 의 값은 배열이어야 한다. 값이 없거나 배열이 아니면 `output_mismatch` 다.
- 배열 항목마다 `rows.fields` 의 필드별 경로를 그 항목을 뿌리로 읽어 행 하나를 만든다.
- `owner.path` 가 있으면 행마다 항목을 뿌리로 대조하고 맞지 않는 행을 뺀다([목록의 소유권](CLE-SOP-TOOL-OWNER.md#목록의-소유권)).
- 만든 행 목록은 `output.rows` 에 싣는다. 그래서 계약 출력 필드 이름으로 `rows` 를 따로 쓸 수 없다.
- 행이 없으면 빈 배열이다. 빈 목록은 실패가 아니다.

### 출력 규격 검사

옮긴 값을 계약 `output` 규격으로 검사한다. 목록이면 행마다 `rows.fields` 에 대응하는 계약 출력 규격으로 검사한다.

| 경우 | 처리 |
| --- | --- |
| 필수 필드의 값이 없다 | `output_mismatch` |
| 선택 필드의 값이 없다 | 그 필드를 넣지 않는다 |
| 값이 종류 · 선택지에 맞지 않는다 | `output_mismatch` |
| 값이 객체나 배열이다 | `output_mismatch`. 계약 출력 종류는 모두 단일 값이다 |
| 행 하나가 규격에 맞지 않는다 | 호출 전체가 `output_mismatch`. 그 행만 빼지 않는다 |

- `output_mismatch` 의 코드는 `SOP_TOOL_OUTPUT_MISMATCH` 다. 서버 경고 로그에 계약 ID · 필드 이름 · 이유를 남기고 값은 남기지 않는다.
- 쓰기 계약의 `output_mismatch` 는 상대 서버가 요청을 처리했을 수 있다. 그래서 호출 기록을 결과 모름으로 둔다([호출 기록](CLE-SOP-TOOL-CALL.md#중복-실행-방지)).

### 페이지

- 목록을 돌려주는 operation 이나 HTTP 요청도 실행기 호출 한 번에 한 번만 부른다.
- 실행기는 페이지 인자를 따로 넣지 않는다. 바인딩에 `limit` · `offset` 같은 값이 있으면 그대로 넘기고 없으면 상대 기본값을 쓴다.
- 응답에 다음 페이지가 있어도 따라가지 않는다. 더 많은 행이 필요하면 절차집 작성자가 페이지 값을 계약 입력으로 받는다.

## Rationale

### 참조 필드는 클래스 identifier 이름으로 가린다

결정일: 2026-12-03

- 개념 체계는 이미 클래스마다 `identifier` 를 적는다. 계약 입력 이름이 그와 같으면 참조 값이라는 규칙은 절차집에 새 표시를 더하지 않는다.
- 모델이 지어낸 주문번호로 남의 주문을 부르는 것이 이 영역에서 가장 피해가 큰 실패다. runner 검사 하나에만 맡기지 않는다.
- 기각: runner 검사를 믿고 실행기는 출처를 보지 않는 안. runner 와 실행기는 따로 시험되고 SOP 골든셋 재생은 runner 만 돈다. 한쪽이 빠져도 막혀야 한다.
- 기각: 계약 입력마다 참조 여부를 표시하게 하는 안. 표시를 빠뜨린 계약이 검사 없이 통과한다. 이름 규칙은 빠뜨릴 표시가 없다.

### 실행기 호출 한 번에 한 페이지만 부른다

결정일: 2026-12-03

- 도구 호출 시한은 기본 30초다. 페이지를 모두 따라가면 시한을 넘기고 응답 크기도 정할 수 없다.
- 고객 상담에서 쓰는 목록은 최근 주문 몇 건이다. 첫 페이지로 충분하다.
- 기각: 실행기가 모든 페이지를 모아 돌려주는 안. 주문이 많은 회원에서 시한을 넘기고 LLM 입력이 커진다.

### 모의 응답은 계약 출력 규격으로 만든다

결정일: 2026-12-03

- runner 는 모의 응답도 계약 출력 규격대로 받아야 다음 절차로 넘어간다.
- 실행 층이 모의로 대신하고 돌려주는 값은 operation 미리보기라서 계약 출력 모양이 아니다. 그대로 6단계에 넣으면 dry-run 이 늘 `output_mismatch` 로 끝난다.
- AI 에이전트 도구의 모의 응답은 본문에 `executed: false` 와 「같은 호출을 다시 하지 마라」는 안내를 싣는다([dry-run 에서 부수효과 도구만 모의 응답으로 대신한다](../CLE-EXEC/CLE-EXEC-RERUN-AGENT.md#dry-run-에서-부수효과-도구만-모의-응답으로-대신한다)). SOP 모의 응답에는 싣지 않는다. 계약 출력 규격에 없는 필드라서 출력 검증과 다음 절차의 입력이 어긋난다. SOP 는 절차 그래프가 도구 순서를 정해서 LLM 이 같은 호출을 되풀이할 길도 없다. 모의 여부는 결과의 `dryRun` 과 추적 이벤트로 본다.
- 기각: HTTP `responseExample` 로 모의 응답을 만드는 안. Cafe24 · MakeShop 바인딩에는 응답 예시가 없어서 서비스 유형마다 규칙이 갈린다.
- 기각: AI 에이전트 도구처럼 모의 응답에 `executed: false` 를 싣는 안. 위 이유로 계약 출력 규격을 어긴다.

### 실행 때 값의 형식을 바꾸지 않는다

결정일: 2026-12-03

- 응답 필드 형식은 승인 때 응답 필드 메타데이터와 응답 예시로 맞춘다. 실행 때 형식이 다르면 상대 서버가 바뀐 것이고 바로 드러나야 한다.
- 기각: 실행 때 메타데이터로 문자열 숫자를 숫자로 바꾸는 안. 바뀐 응답이 조용히 통과하고 금액 같은 값이 다른 뜻으로 옮겨진다.
- 기각: 행 하나가 규격에 맞지 않을 때 그 행만 빼는 안. 소유권으로 뺀 행과 섞여 원인을 알 수 없다.
