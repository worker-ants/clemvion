---
id: "CLE-SOP-BOOK-CHECK"
title: "절차집 — 승인 검증"
type: "design"
version: 4
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-BOOK"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-BOOK"]
area: "CLE-SOP"
content_hash: "3d14dc3bb22cc045fb535500333cb0aff2724a359f26756b72ad2b6259b73f3e"
read_as: "approved_fallback"
task: "CLE-T-B8WSZJ"
source_paths: []
mirror_sha256: "ea592d3bf84860aa37984463a25cc2402f5f8d9169be57bc23b7a1edbda7098f"
etag: "sha256-7599779331a22318b0c843783b66ed15b4badafde1b2e3c1255b332a4f0af72d"
---
## 개요

[절차집](CLE-SOP-BOOK.md)의 승인 검증 항목과 결과 형식을 정한다. 승인 검증은 승인 전에 정의를 검사해 오류와 경고를 낸다. 오류가 하나라도 있으면 승인하지 못하고 경고는 승인을 막지 않는다. 이 문서에는 요구사항 번호가 없고 부모 문서의 승인 검증 요구사항을 자세히 적는다.

검사 대상 필드의 뜻은 [정의 형식](CLE-SOP-BOOK-SCHEMA.md)에 있다. 원형은 agent-demo 의 승인 검증(`AGE-VALIDATION`)이다. 실행기가 실행 때 다시 막는 조합은 [SOP 도구 실행기](CLE-SOP-TOOL.md)가 정한다. 승인 검증은 같은 조합을 승인 전에 먼저 막는다.

## 언제 도는가

| 때 | 대상 | 결과 |
| --- | --- | --- |
| 초안 저장 · 가져오기 | 저장한 초안 | 응답에 싣는다. 저장을 막지 않는다 |
| 검증 요청 | 요청 본문의 정의. 본문이 없으면 지금 초안 | 결과만 돌려주고 저장하지 않는다 |
| 승인 | 지금 초안 | 오류가 있으면 422 `PROCEDURE_BOOK_CHECK_FAILED` 와 결과로 거절한다 |

세 경우 모두 같은 검사를 돌리고 같은 형식으로 답한다. 요청 경로는 [화면과 API 「API」](CLE-SOP-BOOK-UI.md#api)가 정한다.

## 입력과 범위

- 입력은 정의와 서버의 operation 메타데이터뿐이다. 연결 · 외부 API · LLM · 임베딩 모델을 부르지 않는다. 정의와 서버 버전이 같으면 결과도 같다.
- 개념 · 절차 · 안내 문서 임베딩은 승인 검증에서 계산하지 않는다. 검증을 통과한 뒤 승인 단계가 계산한다([임베딩 저장](CLE-SOP-BOOK.md#임베딩-저장)).
- 노드 설정은 보지 않는다. 연결에 관한 경고도 내지 않는다. 연결이 있는지와 그 권한 범위는 노드 저장 때 그래프 경고(`sop_agent:connection-missing` · `sop_agent:connection-permission`)가 본다([설정과 포트](../CLE-NODE-AI/CLE-NODE-SOP-CONFIG.md#그래프-경고)). 승인 검증은 연결과 무관한 operation 성질(별도 승인이 필요한 권한 범위)만 경고한다.
- 정의 검사와 바인딩 검사는 따로 부를 수 있게 나눈다. SOP 골든셋 재생이 어느 쪽을 돌리는지는 [SOP 추적과 평가](CLE-SOP-EVAL.md)가 정한다.
- 상속을 푼 뒤에 보는 항목은 컴파일 결과로 본다. 상속 순환에 걸린 절차는 컴파일에서 빠지고 그 절차의 컴파일 뒤 항목은 보지 않는다.
- 개념에서 관계를 따라가는 깊이는 턴 처리의 `SOP_RELATION_MAX_HOPS`(기본 2)와 같은 값을 쓴다([요청 건과 절차 진행](CLE-SOP-TURN-CASE.md)). 값이 다르면 승인 검증이 본 개념과 runner 가 찾는 절차가 어긋난다.
- 「1단계」라고 적은 검사는 1단계 범위의 제약이다. 뒤 단계에서 풀 때 이 문서와 도구 실행기 문서를 함께 고친다.

## 결과 형식

```json
{
  "ok": false,
  "errorCount": 1,
  "warningCount": 1,
  "issues": [
    { "severity": "error", "code": "binding-missing", "kind": "tool", "target": "orders.get", "path": "binding", "message": "바인딩이 없습니다" },
    { "severity": "warning", "code": "missing-unavailable", "kind": "procedure", "target": "proc.exchange", "path": "unavailable", "message": "조건은 있지만 불가 사유가 없습니다" }
  ]
}
```

| 필드 | 뜻 |
| --- | --- |
| `ok` | 오류가 없으면 `true` |
| `errorCount` · `warningCount` | 오류 · 경고 수 |
| `issues[].severity` | `error` · `warning` |
| `issues[].code` | 아래 표의 코드 |
| `issues[].kind` | 대상 종류. `class` · `instance` · `relation` · `edge` · `procedure` · `tool` · `guide` |
| `issues[].target` | 대상 ID. 간선은 `<from>-<name>-><to>`, 순환은 `a → b → a` |
| `issues[].path` | 대상 안의 필드 경로. 정확히 알 때만 싣는다 |
| `issues[].message` | 한국어 설명 |

- `severity` 의 `error` · `warning` 은 화면에 「오류」 · 「경고」로 보인다. 이 문서의 「오류」 · 「경고」는 이 수준 이름이다.
- 순서는 정의 검사 다음 바인딩 검사다. 각 검사 안에서는 정의의 순서를 따른다.
- 화면은 `kind` · `target` · `path` 로 편집 위치를 찾는다. `path` 가 없으면 대상까지만 옮긴다.

## 정의 검사

### 오류

| 코드 | 대상 | 걸리는 것 |
| --- | --- | --- |
| `duplicate-id` | 전부 | 같은 ID 공간에 같은 ID 가 둘 이상 있다 |
| `reserved-id` | 클래스 · 인스턴스 · 절차 | ID 가 `NONE` · `ASK` · `END` · `HUMAN` 이다 |
| `bad-procedure-id` | 절차 | ID 가 32자를 넘거나 ASCII 인쇄 가능 문자(U+0020~U+007E) 밖의 글자를 담았다. 채팅 채널 선택지 버튼의 콜백 데이터에 절차 ID 가 들어간다([SOP 확인 카드와 선택지](../CLE-CHAT/CLE-CHAT-ADAPTER.md#sop-확인-카드와-선택지)) |
| `identifier-ambiguous` | 클래스 | 두 클래스의 `identifier` 이름이 같다 |
| `dangling-parent` | 클래스 | `parent` 클래스가 없다 |
| `parent-cycle` | 클래스 | 상위 클래스 관계가 순환한다 |
| `bad-identifier` · `bad-owner` | 클래스 | `identifier` · `owner` 가 `properties` 에 없다(`properties` 가 비어 있지 않을 때) |
| `dangling-tool` | 클래스 · 절차 | `verifyTool` · `action.toolId` · 조회 단계 `api` · `outcomeCheck.toolId` · `guides.search.toolId` 가 가리키는 계약이 없다 |
| `verify-not-read` | 클래스 | `verifyTool` 이 `read` 계약이 아니다 |
| `dangling-class` | 인스턴스 | `classId` 클래스가 없다 |
| `dangling-guide` | 인스턴스 · 절차 | 미리 넣을 안내 문서가 없다 |
| `dangling-relation` | 간선 | 관계 이름이 선언되지 않았다 |
| `dangling-edge` | 간선 | `from` · `to` 가 클래스 · 인스턴스 · 절차에 없다 |
| `guide-embedding-too-long` | 안내 문서 | 제목 · 빈 줄 · 본문을 이은 글이 3,000자를 넘는다. 승인 때 문서 하나를 벡터 하나로 임베딩하고 글을 자르지 않는다([임베딩 저장](CLE-SOP-BOOK.md#임베딩-저장)) |
| `missing-owner` | 계약 | `access: owner` 인데 `owner` 가 없다 |
| `dangling-owner-class` · `bad-owner-via` | 계약 | `owner.class` 가 없거나 `owner.via` 가 그 클래스의 속성이 아니다 |
| `missing-roles` | 계약 | `access: role` 인데 `requiredRoles` 가 비었다 |
| `reserved-output-name` | 계약 | `output` 필드 이름이 `rows` 다. 목록 계약의 행이 실행 결과의 `output.rows` 에 실린다 |
| `dangling-extends` · `extends-cycle` | 절차 | 상속할 절차가 없거나 상속이 순환한다 |
| `dangling-next` · `next-cycle` | 절차 | 다음 절차가 없거나 다음 절차 연결이 순환한다 |
| `dangling-fallback` | 절차 | `failure.onBusiness` 절차가 없다 |
| `bad-condition` · `bad-terminal` · `bad-escalate-condition` | 절차 | `condition` · `terminal` · `escalateTo.when` 의 문법이 틀렸다 |
| `action-type-mismatch` | 절차 | `action.type` 이 계약의 `type` 과 다르다 |
| `cud-without-hitl` | 절차 | 상태를 바꾸는 action 인데 `automation: auto` 다 |
| `retry-without-idempotency` | 절차 | 상태를 바꾸는 action 을 다시 시도하는데(`retries` > 0) `idempotencyKey` 가 비었다 |
| `search-without-tool` | 절차 | `guides.search` 에 `toolId` 가 없거나 그 계약이 `returns: guides` 계약이 아니다 |
| `search-tool-misplaced` | 클래스 · 절차 | `action.toolId` · 조회 단계 `api` · `outcomeCheck.toolId` · `verifyTool` 이 `returns: guides` 계약을 가리킨다. 안내 문서 검색은 `guides.search` 로만 한다. 실행기 입력에는 어느 자리에서 불렀는지가 없어 실행 때 다시 막지 못한다 |
| `escalate-not-stricter` | 절차 | `escalateTo.level` 이 지금 수준보다 높지 않다 |
| `unknown-param-source` | 절차 | `action.params` · 조회 단계 `params` · `outcomeCheck.params` 의 값이 필요한 값 이름도 `$principal.userId` 도 아니다 |
| `unknown-tool-field` | 절차 | `params` 키가 계약 입력에 없다 |
| `unknown-idempotency-field` | 절차 | `idempotencyKey` 항목이 필요한 값에 없다 |
| `acquire-not-read` | 절차 | 조회 단계의 계약이 `read` 가 아니다 |
| `select-not-owner` | 절차 | 목록에서 고르는 조회 단계의 계약이 `access: owner` 가 아니다 |
| `enum-without-values` | 절차 | `kind: enum` 인데 `values` 가 없다 |
| `strict-with-llm-acquire` | 절차 | `grounding: strict` 값에 `classify` · `compose` 단계가 있다 |
| `strict-default` | 절차 | `grounding: strict` 값에 `default` 단계가 있다 |
| `outcome-check-on-read` | 절차 | `read` action 에 `outcomeCheck` 가 있다 |
| `outcome-check-not-read` | 절차 | `outcomeCheck.toolId` 가 `read` 계약이 아니다 |
| `bad-outcome-condition` | 절차 | `outcomeCheck.succeeded` 의 문법이 틀렸다 |

### 경고

| 코드 | 대상 | 걸리는 것 |
| --- | --- | --- |
| `guide-long` | 안내 문서 | 본문이 2,000자를 넘는다. 문서 하나가 검색 한 단위라 길면 검색이 흐려진다 |
| `guide-boundary-tag` | 안내 문서 | 제목 · 본문에 LLM 입력의 데이터 경계 태그 이름이 있다. 전달할 때 표시용 문자로 바뀐다 |
| `output-unspecified` | 계약 | `returns: data` 인데 `output` 과 `rows` 가 모두 없다 |
| `unknown-role` | 계약 · 안내 문서 | `requiredRoles` · `acl.roles` 에 [역할](CLE-SOP-TOOL-OWNER.md#역할) 표에 없는 이름이 있다. 그 이름은 어떤 principal 과도 맞지 않는다 |
| `ask-internal-identifier` | 절차 | 시스템 식별자(`internal` 출력)에서 오는 값을 고객에게 묻는다 |
| `condition-unknown-field` | 절차 | 조건이 읽는 항목이 필요한 값 · 앞 절차 출력 · 클래스 속성 어디에도 없다 |
| `escalate-unknown-field` | 절차 | `escalateTo.when` 이 읽는 항목이 필요한 값 · 앞 절차 출력에 없다. 값이 없으면 늘 올라간다 |
| `unfillable-need` | 절차 | 필수 값인데 추출 · 조회 · 작성 · 값 있는 분류 · 값 있는 기본값 단계가 없고 앞 절차 출력도 없다 |
| `unreachable-procedure` | 절차 | 시작 절차가 아니고 어느 절차의 `next` · `failure.onBusiness` 에도 없다. 상속용 절차는 빼고 본다 |
| `concept-to-non-entry` | 간선 | 개념에서 시작할 수 없는 절차로 가는 탐색 관계다 |
| `concept-untraversable` | 인스턴스 | 개념이 탐색하지 않는 관계로만 절차에 이어진다 |
| `concept-without-procedure` | 인스턴스 | 개념에서 관계로 닿는 절차가 없다 |
| `terminal-before-next` | 절차 | 다음 절차가 있는데 종료 조건이 실행에 성공하면 늘 참이다 |
| `missing-unavailable` | 절차 | `condition` 이 있는데 `unavailable` 이 없다. 상속용 절차는 빼고 본다 |

### agent-demo 와 다른 점

| agent-demo | clemvion | 이유 |
| --- | --- | --- |
| `duplicate-model` | `duplicate-id` | 절차뿐 아니라 모든 ID 공간을 본다 |
| `dangling-knowledge` · `knowledge-long` · `knowledge-boundary-tag` | `dangling-guide` · `guide-long` · `guide-boundary-tag` | 필드 이름 `guides` 를 따른다 |
| `unreachable-model` | `unreachable-procedure` | 「모델」을 쓰지 않는다 |
| `anchor-to-non-entry` · `anchor-untraversable` · `anchor-without-procedure` | `concept-*` | 「개념」으로 부른다 |
| `search-without-tool`(action 이 검색 계약이 아니다) | `search-without-tool`(`guides.search.toolId` 가 없거나 검색 계약이 아니다) | 검색할 계약을 절차가 직접 적는다([정의 형식](CLE-SOP-BOOK-SCHEMA.md)) |
| `search-undeclared`(경고. action 이 검색 계약을 부르는데 검색 선언이 없다) | `search-tool-misplaced`(오류) | 안내 문서 검색은 `guides.search` 로만 한다 |
| 없음 | `reserved-id` · `identifier-ambiguous` | 예약어와 잠금 키를 정의 안에서 막는다 |
| 없음 | `bad-procedure-id` | 채팅 채널 콜백 데이터의 길이 한도 |
| 없음 | `outcome-check-*` · `bad-outcome-condition` | 결과 확인 조회가 새 필드다 |
| 없음 | `reserved-output-name` · `unknown-role` | 도구 실행기의 결과 모양과 역할 표를 정의 안에서 확인한다 |
| 없음 | `guide-embedding-too-long` | 안내 문서 임베딩을 승인 때 계산한다 |

`identifier` 는 요청 건 잠금의 식별자 종류를 정한다([요청 건과 절차 진행](CLE-SOP-TURN-CASE.md#잠금)). 두 클래스가 같은 이름을 쓰면 잠금 키의 종류가 정해지지 않는다.

`idempotencyKey` 는 도구 실행기의 대상 키가 된다([실행 키와 대상 키](CLE-SOP-TOOL-CALL.md#실행-키와-대상-키)). 같은 action 의 재시도는 실행 키가 두 번 보내지 않게 막는다. `retry-without-idempotency` 는 다시 시도하는 쓰기에 대상 잠금도 걸게 하려고 agent-demo 그대로 둔다.

## 바인딩 검사

### 오류

| 코드 | 걸리는 것 |
| --- | --- |
| `binding-missing` | `returns: data` 계약에 바인딩이 없다 |
| `binding-not-allowed` | `returns: guides` 계약에 바인딩이 있다 |
| `binding-unknown-operation` | Cafe24 · MakeShop `operation` 이 메타데이터에 없다 |
| `binding-unknown-field` | `params` 키가 그 operation 의 입력 필드에 없다 |
| `binding-field-kind-mismatch` | `params` 값의 모양이 operation 입력의 필드 종류와 맞지 않는다. 스칼라 입력에 JSON 배열 · 객체를 적었거나 배열 · 객체 입력에 단일 값 식을 적었다 |
| `binding-missing-required` | operation 의 필수 입력 · 경로 입력(`location: path`) · 조건부 필수 입력(한 개 이상 · 전부 아니면 없음)을 매핑하지 않았다. 경로 입력을 선택 계약 입력(`optional: true`)으로 매핑한 것도 걸린다 |
| `binding-side-effect` | `read` 계약이 부수효과가 있는 호출에 바인딩됐다. Cafe24 · MakeShop 은 operation 의 `effect` 가 `write` 일 때, HTTP 는 메서드가 `GET` · `HEAD` 가 아닐 때다 |
| `binding-bad-expression` | `$` 로 시작하는 값이 `$input.<필드>` · `$principal.userId` 가 아니고 `$$` 로 시작하지도 않는다. 배열 · 객체 입력은 잎 값마다 본다 |
| `binding-unknown-input` | `$input.<필드>` 의 필드가 계약 입력에 없다 |
| `binding-output-unmapped` | 계약 `output` · `rows` 의 필수 필드를 매핑하지 않았다 |
| `binding-output-unknown` | 매핑한 필드가 계약 `output` · `rows` 에 없다 |
| `binding-owner-missing` | `access: owner` 계약에 `owner.path` 와 `owner.check` 가 모두 없다 |
| `binding-owner-path-on-write` | 상태를 바꾸는 계약의 바인딩에 `owner.path` 가 있다(`access` 는 보지 않는다). 또는 상태를 바꾸는 `access: owner` 계약에 `owner.check` 가 없다 |
| `binding-owner-check-invalid` | `owner.check` 가 없는 계약 · 자기 자신 · `read` 가 아닌 계약 · 바인딩에 `owner.path` 가 없는 계약 · 바인딩에 다시 `owner.check` 가 있는 계약을 가리킨다. 또는 `params` 키가 대상 계약 입력에 없거나 대상 계약의 필수 입력을 채우지 않는다 |
| `binding-owner-service` | 1단계. MakeShop 바인딩이 `access: owner` 계약에 쓰였거나 `owner` 가 있거나 값 식 `$principal.userId` 를 쓴다 |
| `binding-write-service` | 1단계. MakeShop 바인딩이 상태를 바꾸는 계약에 쓰였거나 operation 의 `effect` 가 `write` 다. 실행 때는 도구 실행기가 같은 조합을 `auth` 로 막는다([SOP 도구 실행기](CLE-SOP-TOOL.md)) |
| `binding-http-path` | HTTP `path` 가 `/` 로 시작하지 않거나 스킴 · 호스트 · 쿼리 문자열 · `..` 을 담았다. 자리표시자와 `params.path` 가 어긋난다. `GET` · `HEAD` 에 `params.body` 가 있다 |
| `binding-http-no-example` | HTTP 바인딩에 `responseExample` 이 없다 |
| `binding-path-not-in-example` | HTTP 바인딩의 `output` · `rows` · `owner.path` 경로가 `responseExample` 에 없다. `rows` 가 있으면 `rows.fields` 와 `owner.path` 는 예시 목록의 항목에서 찾는다 |

### 경고

| 코드 | 걸리는 것 |
| --- | --- |
| `binding-write-no-side-effect` | 상태를 바꾸는 계약이 부수효과가 없는 operation 이나 HTTP `GET` · `HEAD` 에 바인딩됐다 |
| `binding-path-unverified` | Cafe24 · MakeShop operation 에 응답 필드 목록(`responseFields`)이 없거나 출력 · 행 · `owner.path` 경로가 그 목록에 없다 |
| `binding-restricted-operation` | operation 이 별도 승인이 필요한 권한 범위에 속한다. 연결에 그 승인이 없으면 실행 때 실패한다 |

### Cafe24 와 MakeShop

- `binding-owner-service` · `binding-write-service` 는 MakeShop 바인딩에만 낸다. Cafe24 바인딩은 1단계에서 `access: owner` 계약 · `owner` · `$principal.userId` · 상태를 바꾸는 계약 · 쓰기 operation 을 모두 쓸 수 있다.
- Cafe24 바인딩의 `owner` 도 `binding-owner-missing` · `binding-owner-path-on-write` · `binding-owner-check-invalid` 를 HTTP 바인딩과 같이 받는다. 소유자 경로와 사전 조회 대상은 [Cafe24 소유자 도구](CLE-SOP-TOOL-SERVICE.md#cafe24-소유자-도구)에 있다.
- Cafe24 쓰기 계약은 도구 실행기가 429 재전송을 끄고 부른다([Cafe24 쓰기 계약](CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)). 승인 검증이 따로 보는 것은 없다.
- 회원 ID 출처 대조는 승인 때 하지 않고 실행 때 도구 실행기가 한다([회원 ID 출처 확인](CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)). 웹채팅 트리거의 회원 ID 출처와 맞는지는 노드 그래프 경고로 알린다([그래프 경고](../CLE-NODE-AI/CLE-NODE-SOP-CONFIG.md#그래프-경고)).

### 배열 · 객체 입력

Cafe24 · MakeShop 바인딩의 배열 · 객체 종류 입력은 JSON 값으로 적고 잎 값은 값 식이다([배열 · 객체 입력](CLE-SOP-BOOK-SCHEMA.md#배열--객체-입력)). 예를 들어 `items: [{ order_item_code: $input.itemCode, quantity: $input.quantity }]` 처럼 적는다.

- 승인 검증은 잎 값이 올바른 값 식인지만 본다. 잎마다 `binding-bad-expression` · `binding-unknown-input` 을 내고 MakeShop 바인딩의 잎에 쓴 `$principal.userId` 는 `binding-owner-service` 를 낸다.
- 원소 안의 필드 이름 · 형식은 operation 메타데이터에 없어서 보지 않는다. 실행 층이 operation 정의로 검사한다.
- 값의 모양과 필드 종류가 어긋나면 `binding-field-kind-mismatch` 다.

### 부수효과 판정

부수효과는 [공통 실행 층 「dry-run 판정」](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-DRYRUN.md#dry-run-판정)의 `effect` 규칙 1 · 2 로 정한다. Cafe24 · MakeShop 은 operation 메타데이터의 `effect` 가 `write` 면 부수효과가 있다. 메서드가 `GET` 이 아닌 operation, 상태를 바꾸는 `GET` 예외, MakeShop 의 읽기 의도 `POST` 가 여기에 든다. 메타데이터의 권한 종류(`scopeType`)는 보지 않는다. HTTP 는 `GET` · `HEAD` 만 부수효과가 없다.

HTTP 바인딩으로 붙이는 조회 API 는 `GET` 이어야 한다. `POST` 로 조회하는 API 는 읽기 계약으로 묶지 못한다(`binding-side-effect`).

### 메타데이터

- 입력 필드 · 필드 종류 · 위치(`location`) · 필수 입력 · 조건부 필수 입력 · 별도 승인 표시(Cafe24 `restrictedApproval`)는 지금 operation 메타데이터([Cafe24 메타데이터](CLE-C24-META) · [MakeShop 메타데이터](CLE-MKS-META))에서 읽는다.
- 부수효과 `effect` 와 응답 필드 목록 `responseFields` 는 공통 실행 층의 operation 설명에서 읽는다([응답 필드 메타데이터](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-DRYRUN.md#응답-필드-메타데이터)). 화면은 같은 값을 노드 정의 API 의 `operationsByResource` 에서 받는다.
- `responseFields` 는 Cafe24 에만 있다. MakeShop 은 1단계에 없다. 출력 · 행 · `owner.path` 경로가 `responseFields` 에 있으면 통과한다. 목록이 없는 operation(1단계 MakeShop 전부)이나 목록에 없는 경로는 `binding-path-unverified` 경고만 내고 승인을 막지 않는다. 경로를 견주는 표기는 [Cafe24 응답 필드](CLE-C24-META#9-응답-필드)를 따른다.
- 서버를 올려 메타데이터가 바뀌어도 이미 저장한 승인 버전은 다시 검사하지 않는다. 다음 승인 때 지금 메타데이터로 검사한다.

## 구현 위치

- `codebase/backend/src/modules/sop/book/procedure-book-check.ts` `checkProcedureBookDefinition` · `checkProcedureBook`(정의 검사 다음 바인딩 검사)
- `codebase/backend/src/modules/sop/book/procedure-book-check-{definitions,procedures,graph,compiled,context}.ts` 정의 검사
- `codebase/backend/src/modules/sop/book/procedure-book-check-bindings.ts` 바인딩 검사
- `codebase/backend/src/modules/sop/book/procedure-book-binding-operations.ts` 검사가 보는 operation 메타데이터 인터페이스
- `codebase/backend/src/modules/sop/book/procedure-book-binding-metadata.ts` 서버 메타데이터로 만든 구현
- `codebase/backend/src/modules/sop/book/procedure-book-response-path.ts` `responseExample` 경로 찾기
- `codebase/backend/src/modules/sop/book/procedure-book-check-issues.ts` 결과 형식

## Rationale

### agent-demo 검사를 모두 옮기고 코드 이름만 바꾼다

결정일: 2026-12-03

- agent-demo 의 검사는 agent-demo 골든셋을 만들며 실제로 걸린 정의 실수에서 나왔다. 하나라도 빼면 그 실수가 승인을 지나 runner 에서 드러난다.
- 코드 이름은 필드 이름 대응표(`procedures` · `guides`)와 용어(개념)에 맞춰 바꿨다. 화면에 보이는 코드가 정의의 필드 이름과 다르면 운영자가 어디를 고칠지 헷갈린다.
- `search-without-tool` 은 이름을 그대로 두고 조건만 바꿨다. 검색을 선언했는데 부를 검색 계약이 없다는 뜻은 같고 그 계약을 적는 자리가 action 에서 `guides.search.toolId` 로 옮겨 갔다.
- `search-undeclared` 경고는 `search-tool-misplaced` 오류로 바꿨다(아래 「안내 문서 검색 계약은 `guides.search` 에서만 부른다」).
- 기각: agent-demo 코드 이름을 그대로 두는 안. 「model」 「knowledge」 가 clemvion 의 다른 기능 이름으로 읽힌다.

### 바인딩이 없는 계약은 승인하지 않는다

결정일: 2026-12-03

- 바인딩이 없으면 그 계약을 부르는 절차는 실행 때 늘 실패한다. 승인 뒤에 처음 알게 되면 고객 대화가 처리 넘김으로 끝난다.
- agent-demo 형식을 가져오면 바인딩이 없다. 저장은 받아 두고 승인에서 막아야 운영자가 가져온 정의를 고쳐 나갈 수 있다.
- 기각: 바인딩 없는 계약을 경고로 두고 실행 때 `tool_failed` 로 넘기는 안. 위 첫째 이유로 받지 않는다.

### 안내 문서 검색 계약은 `guides.search` 에서만 부른다

결정일: 2026-12-03

action · 조회 단계 · 결과 확인 조회 · `verifyTool` 이 `returns: guides` 계약을 가리키면 승인 검증 오류다. 안내 문서 검색은 `guides.search` 단계로만 한다는 조율 결정을 따른다.

- 검색 결과는 응답을 쓸 때 넣는 안내 문서다. 확인 카드 · 자동화 수준 · 결과 확인을 거치는 action 호출이 아니다.
- 조회 단계 · 결과 확인 · `verifyTool` 은 계약 출력에서 값을 읽는다. 검색 계약의 출력은 안내 문서 목록이라 이 자리에서 읽을 값이 없다.
- 도구 실행기의 입력에는 어느 자리에서 불렀는지가 없다. 실행기가 다시 확인하지 못하므로 승인 검증이 막는 유일한 곳이다.
- 기각: agent-demo 처럼 action 이 검색 계약을 부르는 것을 경고(`search-undeclared`)로 두는 안. 검색이 action 자리를 차지해 같은 절차에서 다른 도구를 부르지 못하고 runner 에 검색 경로가 둘이 된다.

### 절차 ID 는 32자 이하 ASCII 다

결정일: 2026-12-03

- 채팅 채널은 선택지 버튼의 콜백 데이터에 `sp:<caseId>:<procedureId>` 를 싣는다([SOP 확인 카드와 선택지](../CLE-CHAT/CLE-CHAT-ADAPTER.md#sop-확인-카드와-선택지)). Telegram `callback_data` 는 64바이트다. 요청 건 ID 가 16자 이하라([요청 건과 절차 진행](CLE-SOP-TURN-CASE.md)) 절차 ID 가 32바이트 이하면 52바이트 안에 든다.
- ASCII 로 묶어야 글자 수와 바이트 수가 같다. 한글은 한 글자가 UTF-8 3바이트라 글자 수 상한만으로는 바이트 길이를 정하지 못한다.
- 저장은 받고 승인에서 막는다. agent-demo 형식을 가져올 때 ID 를 바꾸지 않으므로 가져온 정의를 저장해 두고 고칠 수 있어야 한다.
- 기각: 콜백 데이터에 절차 순번만 싣는 안. 채널 규약이 키를 줄이거나 순번으로 바꿔 싣지 않기로 했다.

### 부수효과는 dry-run 판정으로 본다

결정일: 2026-12-03

- 승인 검증이 「읽기」로 본 operation 과 dry-run 에서 실제로 부르는 operation 이 같아야 한다. 규칙이 둘이면 읽기 계약이 dry-run 에서 모의 응답으로 바뀌거나 쓰기가 실제로 나간다.
- 도구 실행기는 읽기 계약을 확인 카드 없이 보내고 호출 기록도 남기지 않는다. 실행 층은 계약과 상관없이 operation 이나 메서드가 쓰기면 쓰기로 보고 dry-run 에서 모의 응답으로 바꾼다. 둘이 어긋나면 dry-run 으로 다음 단계를 검증하지 못하고 실제 실행에서는 쓰기가 기록 없이 나간다.
- `scopeType` 은 OAuth 권한 범위의 분류다. 같은 읽기 권한 안에도 상태를 바꾸는 호출이 있어 부수효과의 기준이 되지 못한다.
- 기각: 메타데이터 `scopeType` 으로 판정하는 안. 위 이유로 받지 않는다.
- 기각: HTTP 읽기 계약의 `GET` 아닌 메서드를 경고로 두는 안. 이 문서의 앞 초안이 그렇게 적었다. 위 둘째 이유로 받지 않는다.

### Cafe24 · MakeShop 경로는 경고로 둔다

결정일: 2026-12-03

- HTTP 바인딩은 작성자가 응답 예시를 함께 적으므로 경로를 확실히 확인할 수 있다. 그래서 오류로 막는다.
- Cafe24 응답 필드 목록(`responseFields`)은 이번에 새로 만든다. 처음에는 빠진 필드가 있을 수 있다. 오류로 막으면 맞는 경로도 목록이 채워질 때까지 승인하지 못한다.
- MakeShop 은 1단계에 응답 필드 목록이 없다. 오류로 막으면 MakeShop 바인딩은 하나도 승인하지 못한다. 그래서 편집기는 경로를 직접 적게 하고 승인 검증은 경고만 낸다.
- 실행 때는 도구 실행기가 계약 출력 규격으로 응답을 다시 대조한다. 경로가 틀리면 `output_mismatch` 로 드러난다.
- 기각: 목록이 갖춰질 때까지 Cafe24 · MakeShop 바인딩을 막는 안. 고객을 가리지 않는 조회 계약(상품 조회 등)은 1단계에서도 쓴다. 1단계 템플릿은 데이터 계약(`returns: data`)이 모두 Cafe24 바인딩이다([템플릿](CLE-SOP-BOOK.md#템플릿)).
- 2026-12-04: 기각 근거에 1단계 템플릿의 데이터 계약이 모두 Cafe24 바인딩이라는 점을 더했다. 첫 적용 대상이 Cafe24 쇼핑몰로 바뀌었다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)).

### 검증은 연결을 보지 않는다

결정일: 2026-12-03

- 절차집에는 연결이 없다. 연결은 노드가 고르므로 같은 승인 버전이 연결마다 다른 결과를 내면 승인의 의미가 흐려진다.
- 연결을 부르지 않아야 결과가 결정적이다. 저장할 때마다 외부 API 를 부르지도 않는다.
- 연결의 권한 범위 · `base_url` 은 노드를 저장할 때 본다. 그 시점에 어느 연결을 쓸지 정해진다.
- 그래서 승인 검증은 연결 경고를 내지 않는다. 승인할 때는 어느 연결이 쓰일지 몰라 경고가 맞는지 알 수 없다. 같은 경고를 노드 그래프 경고와 두 곳에서 내면 운영자가 어느 쪽을 고칠지 헷갈린다.

### 1단계에서 MakeShop 바인딩으로 고객을 가리지 않는다

결정일: 2026-12-04

- 소유자 확인은 principal 의 회원 ID 가 그 쇼핑몰의 회원 ID 와 같을 때만 뜻이 있다. MakeShop 에는 서버가 검증할 회원 확인 경로가 없다([회원 확인 조사](../CLE-RESEARCH/CLE-RESEARCH-SOP-MEMBER.md)).
- 실행기도 같은 조합을 `auth` 로 막는다([쓸 수 없는 조합](CLE-SOP-TOOL-OWNER.md#쓸-수-없는-조합)). 승인에서 먼저 막아야 운영자가 고객 대화 전에 안다.
- 이력: 2026-12-03 에는 Cafe24 바인딩도 막았다. Cafe24 호스팅 쇼핑몰은 상점주가 서버 코드를 돌릴 수 없어 고객 식별 서명을 만들지 못한다고 봤다. 2026-12-04 Cafe24 를 풀었다. 쇼핑몰에 설치된 서드파티 Cafe24 앱의 서버가 회원 `member_id` 에 서명한다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)).
- 서명한 회원 ID 가 노드가 고른 쇼핑몰의 회원인지는 실행 때 출처 대조로 확인한다. 대조할 쇼핑몰 ID 가 연결에 있어서 승인 검증에 두지 않는다(위 「검증은 연결을 보지 않는다」).
- 기각: 경고로 두고 승인을 받는 안. 승인한 계약이 실행 때마다 `auth` 로 실패하고 대화가 처리 넘김으로 끝난다.
- 기각: Cafe24 를 계속 막고 Front SDK 회원 JWT(`method: 'cafe24'`)가 생길 때 여는 안. clemvion 공개 앱과 실측 세 건이 있어야 한다.

### 1단계에서 MakeShop 바인딩은 읽기 계약에만 쓴다

결정일: 2026-12-04

- 공통 실행 층은 401 토큰 갱신 말고는 쓰기를 다시 보내지 않는다. 그런데 MakeShop 클라이언트는 그 아래에서 메서드와 상관없이 429 응답에 최대 2번 다시 보낸다([다시 보내기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-RESULT.md#다시-보내기)). 1단계의 429 재전송 끄기 옵션은 Cafe24 쓰기에만 쓴다.
- 클라이언트가 다시 보낸 요청은 도구 실행기의 호출 기록에 남지 않는다. 고객이 한 번 확인한 쓰기가 실행기가 모르는 사이 여러 번 나갈 수 있다.
- 계약 `type` 만 보지 않고 operation 의 `effect` 도 본다. 읽기 계약을 쓰기 operation 에 묶어도 나가는 요청은 쓰기다.
- 이력: 2026-12-03 에는 Cafe24 바인딩도 읽기 계약에만 썼다. 재전송 끄기 옵션이 2단계였고 1단계 쓰기 계약은 HTTP 바인딩으로 적었다. 2026-12-04 첫 적용 대상을 Cafe24 쇼핑몰로 바꾸면서 옵션을 1단계로 당기고 Cafe24 쓰기 계약을 열었다([Cafe24 쓰기 계약](CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)). 템플릿의 취소 · 반품 · 교환 요청이 Cafe24 쓰기 계약이다([템플릿](CLE-SOP-BOOK.md#템플릿)).
- 기각: 경고로 두고 승인을 받는 안. 다시 보내기를 끌 수 없는 동안에는 경고를 본 운영자도 막을 방법이 없다.

### 배열 · 객체 입력은 잎 값만 검사한다

결정일: 2026-12-04

- 2026-12-03 에는 배열 · 객체 종류의 operation 입력을 매핑하지 못하게 막았다(`binding-field-not-scalar`). Cafe24 취소 · 반품 · 교환 요청 API 는 품목 목록 `items` 를 배열로 받는다. 템플릿의 요청 계약을 바인딩하려고 이 제한을 풀었다.
- 원소 안의 필드 이름 · 형식은 operation 메타데이터에 없다. 승인 검증이 견줄 기준이 없어서 실행 층이 operation 정의로 검사한다.
- 값의 모양이 필드 종류와 어긋나는지는 메타데이터의 필드 종류로 가릴 수 있다. 그래서 승인에서 막는다.
- 기각: 원소 안의 필드 이름 · 형식까지 승인 검증에서 검사하는 안. operation 메타데이터에 원소 규격이 없어 견줄 기준이 없다.
- 배열 · 객체 입력을 JSON 값으로 적는 형식의 근거와 기각한 대안은 [배열 · 객체 입력을 JSON 값으로 적는다](CLE-SOP-BOOK-SCHEMA.md#배열--객체-입력을-json-값으로-적는다)에 있다.

### 쓰기 계약의 소유자는 사전 조회로만 확인한다

결정일: 2026-12-03

- 쓰기 응답에서 소유자를 읽으면 이미 상태를 바꾼 뒤다. 소유자가 달라도 되돌릴 수 없다.
- 사전 조회는 보내기 전에 대상의 소유자를 읽는다. 맞지 않으면 쓰기를 보내지 않는다([사전 조회](CLE-SOP-TOOL-OWNER.md#사전-조회)).
- 기각: `owner.path` 만으로 쓰기 계약을 승인하는 안. 남의 주문에 반품이 접수된 뒤에야 불일치를 안다.
- `access: owner` 가 아닌 쓰기 계약의 `owner.path` 도 같은 코드로 막는다(2026-12-10). 그대로 두면 실행기가 쓰기를 보낸 뒤에 대조한다. 실행기도 같은 조합을 외부 호출 없이 막는다([쓸 수 없는 조합](CLE-SOP-TOOL-OWNER.md#쓸-수-없는-조합)).
