---
id: "CLE-SOP-BOOK-SCHEMA"
title: "절차집 — 정의 형식"
type: "design"
version: 8
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-BOOK"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-BOOK"]
area: "CLE-SOP"
content_hash: "526cc3038cad9fe0746b5d3ddeb8af8d6b53f730fbff6387cf900b270a10e481"
read_as: "approved_fallback"
task: "CLE-T-X2K23B"
source_paths: []
mirror_sha256: "4062f8f8237ab45792fe8269dc4020f2ee4a0a6a77efec1b0cb216bd8c70ee5e"
etag: "sha256-9d2ba8ac7d27cfed9e4ebde9301f8b1a0202a7d8c2c813e56713cea4867618a7"
---
## 개요

[절차집](CLE-SOP-BOOK.md)의 정의 형식을 정한다. 초안 · 승인 버전의 정의 원본 · 가져오기 · 내보내기가 모두 이 형식을 쓴다. 이 문서에는 요구사항 번호가 없고 부모 문서의 요구사항(정의 구조 에러, 가져오기, 내보내기, 「해당 없음」 개념)을 자세히 적는다.

- 조건식이 읽는 변수 이름과 runner 의 동작은 [SOP 턴 처리](CLE-SOP-TURN.md)가 정한다.
- 저장 때는 구조만 본다. 항목 사이의 참조와 규칙은 [승인 검증](CLE-SOP-BOOK-CHECK.md)이 본다.

원형은 agent-demo 의 정의 묶음(`AGE-DEFINITION`)이다. clemvion 용어와 부딪치는 이름만 바꿨다(「가져오기와 내보내기」의 대응표).

## 하위 문서

| 문서 | 다루는 것 | 자세히 적는 요구사항 |
| --- | --- | --- |
| 이 문서 | 최상위 구조, 공통 규칙, 개념 체계, 절차, 도구 계약, 안내 문서, 가져오기와 내보내기 | 정의 구조 에러, 가져오기, 내보내기, 「해당 없음」 개념 |
| [바인딩](CLE-SOP-BOOK-SCHEMA-BINDING.md) | 도구 계약의 `binding`. 공통 필드, 값 식, 배열 · 객체 입력, 응답 경로, 소유자 확인, Cafe24 · MakeShop, HTTP, 예시 | 배열 · 객체 입력 |

요구사항 번호는 [절차집 「하위 문서」](CLE-SOP-BOOK.md#하위-문서)에 있다.

## 최상위 구조

```yaml
formatVersion: 1
ontology: { classes: [], instances: [], relations: [], edges: [] }
procedures: []
tools: []
guides: []
```

| 키 | 내용 |
| --- | --- |
| `formatVersion` | 형식 버전. 1단계는 `1` 만 받는다 |
| `ontology` | 개념 체계. 클래스 · 인스턴스 · 관계 · 간선 |
| `procedures` | 절차 목록 |
| `tools` | 도구 계약 목록. 계약마다 바인딩을 둔다 |
| `guides` | 안내 문서 목록 |

## 공통 규칙

- 정의는 JSON 으로 저장하고 YAML 로 주고받는다. 두 표현의 구조는 같다.
- 아래 표에 없는 키나 형식이 틀린 값은 구조 에러다. 저장 요청은 400 `PROCEDURE_BOOK_DEFINITION_INVALID` 로 거절된다.
- ID 와 이름은 앞뒤 공백이 없는 1~100자 문자열이다.
- 절차 ID 는 32자 이하이고 ASCII 인쇄 가능 문자(U+0020~U+007E)만 쓴다. 채팅 채널 선택지 버튼의 콜백 데이터에 들어가기 때문이다([SOP 확인 카드와 선택지](../CLE-CHAT/CLE-CHAT-ADAPTER.md#sop-확인-카드와-선택지)). 어기면 저장은 되고 승인 검증이 오류로 막는다.
- 클래스 · 인스턴스 · 절차 ID 는 간선이 함께 가리키므로 하나의 ID 공간이다. 도구 계약 ID · 안내 문서 ID · 관계 이름은 각자 종류 안에서 유일하다.
- `NONE` · `ASK` · `END` · `HUMAN` 은 예약어다. 클래스 · 인스턴스 · 절차 ID 로 쓰지 못한다. 턴 처리가 분류와 절차 선택의 특별한 후보로 쓴다.
- 기본값이 있는 키를 빼면 저장할 때 기본값을 채운다. 기본값을 모두 채운 모양이 정규형이다. 초안 · 승인 버전 · 내보내기는 정규형이다.
- 승인 때 개념 · 진입 절차 · 안내 문서의 임베딩을 계산한다([임베딩 저장](CLE-SOP-BOOK.md#임베딩-저장)). 임베딩할 필드를 고치면 다음 승인에서 다시 계산한다.

## 개념 체계

### 클래스 (`ontology.classes`)

| 필드 | 형식 | 기본값 | 뜻 |
| --- | --- | --- | --- |
| `id` | 문자열 | 필수 | 클래스 ID |
| `label` | 문자열 | 없음 | 표시 이름 |
| `parent` | 클래스 ID | 없음 | 상위 클래스(is-a) |
| `anchorable` | 불리언 | `false` | 이 클래스의 인스턴스를 개념(분류 후보)으로 쓰는가 |
| `identifier` | 속성 이름 | 없음 | 인스턴스를 식별하는 속성. 아래 「식별자와 잠금」 |
| `owner` | 속성 이름 | 없음 | 소유자를 가리키는 속성 |
| `verifyTool` | 도구 계약 ID | 없음 | 고객이 말한 식별자를 확인할 조회 계약 |
| `properties` | 문자열 배열 | `[]` | 속성 이름 목록 |

### 식별자와 잠금

필요한 값 이름이 어느 클래스의 `identifier` 와 같고 `grounding: strict` 면 그 값은 그 클래스의 식별자다(예: 클래스 `주문` 의 `identifier: 주문번호`). runner 는 `(클래스 ID, 값)` 을 요청 건 잠금 키로 쓴다([요청 건과 절차 진행 「잠금」](CLE-SOP-TURN-CASE.md#잠금)). 그래서 두 클래스가 같은 `identifier` 이름을 쓰지 못한다.

### 인스턴스 (`ontology.instances`)

| 필드 | 형식 | 기본값 | 뜻 |
| --- | --- | --- | --- |
| `id` | 문자열 | 필수 | 인스턴스 ID |
| `classId` | 클래스 ID | 필수 | 속한 클래스 |
| `label` | 문자열 | 필수 | 분류 프롬프트에 보이는 이름 |
| `description` | 문자열 | 없음 | 분류 프롬프트에 보이는 설명 |
| `guides` | 안내 문서 ID 배열 | `[]` | 이 개념으로 분류되면 미리 넣을 안내 문서 |

개념은 `anchorable: true` 인 클래스의 인스턴스다. 「해당 없음」은 작성자가 정의하지 않는다. 승인 때 컴파일 결과에 시스템 개념 `NONE` 이 들어간다.

### 관계와 간선

| 위치 | 필드 | 기본값 | 뜻 |
| --- | --- | --- | --- |
| `ontology.relations` | `name` | 필수 | 관계 이름 |
| | `traversable` | `false` | 개념에서 절차를 찾을 때 이 관계를 따라가는가 |
| | `direction` | `out` | `out` 은 from → to 만, `both` 는 양방향 |
| | `description` | 없음 | 설명 |
| `ontology.edges` | `from` · `to` | 필수 | 클래스 · 인스턴스 · 절차 ID |
| | `name` | 필수 | 관계 이름 |

## 절차 (`procedures`)

| 필드 | 형식 | 기본값 | 뜻 |
| --- | --- | --- | --- |
| `id` · `label` | 문자열 | 필수 | 절차 ID 와 표시 이름 |
| `entry` | 불리언 | `false` | 앞선 절차 없이 시작할 수 있는가 |
| `extends` | 절차 ID | 없음 | 상속할 절차 |
| `semanticCondition` | 문자열 | 없음 | 분류 · 선택 프롬프트에 보일 자연어 조건 |
| `condition` | 조건식 | 없음 | 코드로 판정하는 시작 조건 |
| `unavailable` | 문자열 | 없음 | `condition` 이 맞지 않아 고를 수 없을 때 고객에게 할 설명 |
| `needs` | 이름 → 필요한 값 | `{}` | 실행에 필요한 값 |
| `automation` | `auto` · `confirm` · `approve` | `auto` | 자동화 수준 |
| `escalateTo` | `{ level, when, reason }` | 없음 | 수집한 값이 `when` 에 맞으면 수준을 `level`(`confirm` · `approve`)로 올린다. `reason` 은 고객에게 보일 이유 |
| `action` | 아래 「실행」 | 없음 | 실행할 도구. 없으면 안내만 하는 절차다 |
| `outputs` | 이름 → 출력 경로 | `{}` | 실행 결과에서 요청 건에 저장할 값. 경로는 도구 계약의 출력 기준이고 `''` 는 출력 전체다 |
| `failure` | `{ retries, onBusiness }` | `{ retries: 0 }` | 다시 시도할 횟수와 업무 거절 때 옮겨 갈 절차 |
| `terminal` | 조건식 | 없음 | 참이면 이 절차에서 요청 건을 끝낸다 |
| `next` | 절차 ID 배열 | `[]` | 이어지는 절차 |
| `guides` | `{ inject, search }` | `{ inject: [] }` | 미리 넣을 안내 문서 ID(`inject`)와 안내 문서 검색(`search`). 아래 「안내 문서 넣기와 검색」 |

`auto` 는 바로 실행하고 `confirm` 은 고객 확인 카드를 받은 뒤 실행한다. `approve` 는 고객이 확인해도 실행하지 않고 `approval_required` 사유로 처리를 넘긴다. 수준 올림 · 확인 카드 · 처리 넘김의 동작과 `retries` · `onBusiness` 가 반응하는 에러 분류는 [확인 · 실행 · 처리 넘김](CLE-SOP-TURN-HITL.md)이 정한다.

### 안내 문서 넣기와 검색 (`guides`)

| 필드 | 형식 | 기본값 | 뜻 |
| --- | --- | --- | --- |
| `inject` | 안내 문서 ID 배열 | `[]` | 이 절차에서 응답을 쓸 때 미리 넣을 안내 문서 |
| `search.toolId` | 도구 계약 ID | 없음 | 부를 `returns: guides` 계약 |
| `search.topK` | 정수 1~10 | `3` | 가져올 문서 수 |

- `search` 가 있으면 runner 가 `search.toolId` 계약으로 안내 문서를 찾는다. 검색어와 부르는 시점은 [LLM 연산](CLE-SOP-TURN-LLM.md#연산)이 정한다.
- `search.toolId` 를 빼도 저장은 되고 승인 검증이 오류로 막는다.
- 안내 문서 검색은 `guides.search` 로만 한다. action · 조회 단계 · 결과 확인 조회 · 클래스 `verifyTool` 이 `returns: guides` 계약을 가리키면 승인 검증 오류다.

### 조건식

`condition` · `terminal` · `escalateTo.when` · `outcomeCheck.succeeded` 는 JSONLogic 의 부분집합이다. 쓸 수 있는 연산자는 아래와 같다.

- 논리 · 비교 · 산술: `var` · `missing` · `and` · `or` · `!` · `!!` · `if` · `==` · `===` · `!=` · `!==` · `>` · `>=` · `<` · `<=` · `+` · `-` · `*` · `/` · `%` · `in` · `cat` · `length`
- 추가 연산자: `daysSince`(ISO 날짜부터 오늘까지의 일수) · `hasSource`(필드 값이 그 출처에서 왔는가) · `has`(필드 값을 모았는가)

`outcomeCheck.succeeded` 만 `output.<필드>` 로 조회 결과를 읽는다. 문법이 틀리면 승인 검증 오류다.

### 필요한 값 (`needs`)

| 필드 | 형식 | 기본값 | 뜻 |
| --- | --- | --- | --- |
| `type` | `{ kind, values, labels }` | 필수 | `kind` 는 `string` · `number` · `boolean` · `enum` · `text`. `enum` 이면 `values` 를 적는다. `labels` 는 [값 이름](#값-이름-labels)이다 |
| `required` | 불리언 | `true` | 없으면 실행하지 않는가 |
| `grounding` | `strict` · `loose` | `loose` | `strict` 면 엄격한 참조값이다. 받는 출처는 턴 처리가 정한다 |
| `description` | 문자열 | 없음 | 추출 · 질문 프롬프트에 보일 설명 |
| `default` | 아무 값 | 없음 | `default` 단계가 쓰는 값 |
| `acquire` | 단계 배열 | `[ask]` | 값을 얻는 단계. 왼쪽부터 시도해 처음 값을 낸 단계를 쓴다 |
| `compose` | `{ from, maxLength }` | 없음 | `compose` 단계의 재료와 최대 길이(기본 200) |

| 단계 | 뜻 |
| --- | --- |
| `previous-output` | 앞선 절차가 저장한 같은 이름의 값 |
| `extract` | 발화에서 근거 구간과 함께 뽑는다 |
| `classify` | `values` 가운데 LLM 이 고른다 |
| `compose` | LLM 이 쓴다 |
| `default` | `default` 값을 쓴다 |
| `ask` | 고객에게 묻고 턴을 끝낸다 |
| `{ api, params, path, select, pick }` | 조회 계약 `api` 를 부른다. `params` 는 계약 입력 필드 → 값이다. `path` 는 계약 출력에서 읽을 경로다. `select: true` 면 목록 행 가운데 하나를 고르고 `pick` 필드를 읽는다. `pick` 은 내부용 행 필드를 가리켜도 된다. 그 값은 내부용 값으로 받는다([값 출처와 검증 「목록에서 고르기」](CLE-SOP-TURN-VALID.md#목록에서-고르기)) |

- 단계마다 붙는 값 출처 태그는 [값 출처와 검증](CLE-SOP-TURN-VALID.md)이 정한다.
- 조회 단계 · action · 결과 확인 조회의 `params` 값은 필요한 값 이름이거나 `$principal.userId`(서버가 검증한 고객 ID)다.
- `compose.from` 의 항목은 예약어 `conversation`(대화 기록)이거나 요청 건 값 이름이다. 그 이름 앞에 [조건식 변수](CLE-SOP-TURN-CASE.md#조건식-변수)처럼 `collected.` 를 붙여도 같은 값이다. 작성 단계는 `conversation` 이 없어도 대화 기록을 받고 요청 건에 없는 값은 재료에서 뺀다. 이름이 `conversation` 인 값은 `collected.conversation` 으로 적는다.

### 값 이름 (`labels`)

외부 서비스의 코드값(`A` · `T` 등)에 사람이 읽을 이름을 붙인다. `labels` 는 값 → 이름 맵이고 이름은 1자 이상이다. 이 문서에서 「필요한 값 이름」과 「요청 건 값 이름」은 `needs` 의 키를 뜻한다. 「값 이름」만 쓰면 `labels` 에 적은 이름이다.

```yaml
취소사유구분:
  type: { kind: enum, values: [A, B], labels: { A: 고객 변심, B: 배송 지연 } }
```

- 필요한 값의 `type` 과 도구 계약의 `output` · `rows` 필드에 적는다. 계약 `input` 에는 적지 않는다. 입력에 넣는 값의 이름은 그 값을 얻은 필요한 값에 적는다.
- `kind` 가 `enum` · `string` 인 값에 쓴다. 다른 종류에 적은 이름은 쓰지 않는다. 값이 더 늘 수 있는 코드(배송 상태 등)는 `string` 으로 두고 이름을 적는다. `enum` 으로 적으면 목록에 없는 코드가 올 때 출력 규격 위반이 된다.
- 이름은 LLM 입력과 고객 화면에만 쓴다. 조건식 · 도구 입력 · 노드 출력에는 값을 그대로 쓴다. 쓰는 자리는 [값 출처와 검증 「값 이름」](CLE-SOP-TURN-VALID.md#값-이름)이 정한다.
- 이름을 값으로 되돌리는 일은 `enum` 인 필요한 값에서만 한다. 그래서 승인 검증도 그 값의 이름만 검사한다([승인 검증 「오류」](CLE-SOP-BOOK-CHECK-DEFINITION.md#오류)).
- 적지 않아도 된다. 이름이 없는 값은 값을 그대로 보인다.
- 개념 · 절차의 `label` 은 그 항목 하나의 표시 이름이고 `labels` 는 한 필드에 올 수 있는 값마다 붙이는 이름이다.

### 실행 (`action`)

| 필드 | 형식 | 기본값 | 뜻 |
| --- | --- | --- | --- |
| `toolId` | 도구 계약 ID | 필수 | 부를 계약. `returns: guides` 계약은 쓰지 못한다 |
| `type` | `read` · `create` · `update` · `delete` | 필수 | 계약의 `type` 과 같아야 한다 |
| `params` | 계약 입력 필드 → 값 | `{}` | 입력 매핑 |
| `idempotencyKey` | 필요한 값 이름 배열 | `[]` | 대상 키를 만들 값. 같은 대상을 바꾸는 다른 action 과 겹치지 않게 한다 |
| `outcomeCheck` | 아래 표 | 없음 | 결과 확인 조회. `read` 가 아닌 action 에만 둔다 |

`idempotencyKey` 의 값은 그 순서대로 도구 실행기의 대상 키(`targetKey`)가 된다. 같은 action 을 두 번 보내지 않게 하는 실행 키는 runner 가 따로 만든다([실행 키와 대상 키](CLE-SOP-TOOL-CALL.md#실행-키와-대상-키)).

결과 확인 조회는 생성 · 수정 · 삭제 호출의 결과를 모를 때(`unknown_outcome`) 실제로 실행됐는지 읽기 계약으로 확인한다. 없으면 그 호출은 바로 처리 넘김이 된다. 반응 규칙은 [확인 · 실행 · 처리 넘김](CLE-SOP-TURN-HITL.md)이 정한다.

| 필드 | 형식 | 기본값 | 뜻 |
| --- | --- | --- | --- |
| `toolId` | 도구 계약 ID | 필수 | 부를 `read` 계약 |
| `params` | 계약 입력 필드 → 값 | `{}` | action 과 같은 규칙 |
| `succeeded` | 조건식 | 필수 | 참이면 action 이 실행된 것으로 본다. 조회 출력을 `output.<필드>` 로 읽는다 |
| `outputs` | 이름 → 조회 출력 경로 | `{}` | 실행된 것으로 볼 때 절차 `outputs` 대신 요청 건에 저장할 값 |

### 상속

`extends` 로 여러 절차가 공통 필요한 값과 조건을 나눠 쓴다. 승인 때 컴파일이 상속을 푼다.

- 조상부터 자손 순서로 `needs` 를 합친다. 같은 이름은 자손 것을 쓴다.
- 조상들과 자신의 `condition` 을 모두 `and` 로 묶는다.
- `next` 는 자신부터 조상 쪽으로 보아 처음 비어 있지 않은 목록을 쓴다.
- 나머지 필드는 상속하지 않는다. `action` · `automation` · `outputs` · `failure` · `terminal` · `guides` 같은 실행 정보는 절차마다 적는다.
- 상속용 공통 절차는 `entry: false` 로 둔다.

컴파일 결과의 절차에는 상속 사슬(`inheritedFrom`)이 함께 남는다.

## 도구 계약 (`tools`)

| 필드 | 형식 | 기본값 | 뜻 |
| --- | --- | --- | --- |
| `id` | 문자열 | 필수 | 계약 ID |
| `type` | `read` · `create` · `update` · `delete` | 필수 | `read` 가 아니면 상태를 바꾸는 계약이다 |
| `description` | 문자열 | 없음 | 설명 |
| `access` | `public` · `owner` · `role` | `public` | 누구나 · 대상의 소유자만 · 역할이 있는 사람만 |
| `owner` | `{ class, via }` | 없음 | `access: owner` 일 때 소유자를 정하는 클래스와 속성 |
| `requiredRoles` | 문자열 배열 | `[]` | 부를 수 있는 역할. 아래 역할 규칙을 따른다 |
| `input` | 필드 → `{ kind, values, optional }` | `{}` | 입력 규격 |
| `output` | 필드 → `{ kind, values, labels, optional, internal }` | `{}` | 출력 규격. `labels` 는 [값 이름](#값-이름-labels)이다. `internal` 은 시스템 식별자이고 LLM 에 보내지 않는다 |
| `rows` | 필드 → 출력 필드 규격 | 없음 | 목록을 돌려주는 계약의 행 규격. 행 필드에도 `internal` 을 쓸 수 있다. 내부용 행 필드는 LLM 입력 · 목록 카드 · 되묻기 상태(`asking`)에 넣지 않는다([값 출처와 검증 「목록에서 고르기」](CLE-SOP-TURN-VALID.md#목록에서-고르기)) |
| `returns` | `data` · `guides` | `data` | `guides` 면 안내 문서 검색 계약이다 |
| `binding` | 아래 「바인딩」 | 없음 | 계약을 구현하는 호출. `returns: data` 면 승인에 꼭 있어야 한다 |

- 입력 · 출력의 종류(`kind`)는 모두 단일 값이다. 목록은 `rows` 로만 돌려준다. 행은 실행 결과의 `output.rows` 에 실리므로 `output` 필드 이름으로 `rows` 를 쓰지 못한다([행 매핑](CLE-SOP-TOOL-STEPS.md#행-매핑)).
- 역할: `requiredRoles` 와 안내 문서 `acl.roles` 에는 [역할](CLE-SOP-TOOL-OWNER.md#역할) 표의 이름을 쓴다. 1단계 범위의 principal 에는 `customer` 하나만 붙는다. 표에 없는 이름은 어떤 principal 과도 맞지 않아 승인 검증이 경고한다.

`returns: guides` 계약에는 바인딩이 없다. 입력은 `query`(1자 이상)와 선택 입력 `topK`(1~10, 기본 3)다. 검색 규칙은 [안내 문서 검색](CLE-SOP-TOOL-SERVICE.md#안내-문서-검색)이 정한다.

## 바인딩

도구 계약을 구현하는 호출(`binding`)의 형식은 [바인딩](CLE-SOP-BOOK-SCHEMA-BINDING.md)에 있다.

### 배열 · 객체 입력

Cafe24 · MakeShop 의 배열 · 객체 종류 입력을 적는 법은 [바인딩 「배열 · 객체 입력」](CLE-SOP-BOOK-SCHEMA-BINDING.md#배열--객체-입력)에 있다.

### 응답 경로

출력 · 목록 · 소유자 경로를 적는 꼴은 [바인딩 「응답 경로」](CLE-SOP-BOOK-SCHEMA-BINDING.md#응답-경로)에 있다.

### 소유자 확인 (`owner`)

`access: owner` 계약이 소유자를 확인하는 방법은 [바인딩 「소유자 확인」](CLE-SOP-BOOK-SCHEMA-BINDING.md#소유자-확인-owner)에 있다.

### HTTP

HTTP 바인딩의 필드는 [바인딩 「HTTP」](CLE-SOP-BOOK-SCHEMA-BINDING.md#http)에 있다.

## 안내 문서 (`guides`)

| 필드 | 형식 | 기본값 | 뜻 |
| --- | --- | --- | --- |
| `id` | 문자열 | 필수 | 문서 ID |
| `title` · `body` | 문자열 | 필수 | 제목과 본문 |
| `acl.roles` | 문자열 배열 | `[]` | 이 문서를 검색할 수 있는 역할. 비면 모두. 이름은 「도구 계약」의 역할 규칙을 따른다 |

1단계 안내 문서는 절차집 안에 있고 승인 버전과 함께 고정된다. 검색 방법은 「도구 계약」의 `returns: guides` 설명에 있다. [지식 저장소](../CLE-KB/CLE-KB-MANAGE.md) 연결은 2단계다([SOP 에이전트 「범위 밖」](CLE-SOP.md#범위-밖)).

## 가져오기와 내보내기

### 가져오기

- YAML 파일 여러 개를 한 번에 받는다. 파일마다 최상위 키를 합친다. 같은 최상위 키가 두 파일에 있으면 구조 에러다.
- 합친 결과에 `formatVersion` 이 있으면 clemvion 형식이고 없으면 agent-demo 형식이다. 두 형식의 최상위 키가 섞이면 구조 에러다.
- agent-demo 형식은 아래 대응표대로 바꾼다. agent-demo 에는 바인딩이 없으므로 가져온 계약은 바인딩 없이 저장되고 승인 검증이 오류로 알린다.
- agent-demo 절차의 action 이 `returns: knowledge` 계약을 부르면 그 action 을 빼고 계약 ID 를 `guides.search.toolId` 로 옮긴다. 그런 action 이 없는데 `knowledge.search` 가 있으면 `toolId` 를 비워 두고 승인 검증이 오류로 알린다.
- 구조 검사를 통과하면 정규형으로 만들어 초안 전체를 바꾼다.
- YAML 의 사용자 정의 태그는 받지 않는다. 별칭(alias) 수가 100을 넘으면 구조 에러다.
- 구조 에러 위치는 파일 이름 · 줄 · 열 · 정의 안 경로로 알린다(`details.errors`).

### 가져오기 한도

서버는 YAML 을 워커 스레드 하나에서 한 건씩 읽는다. 절차집 가져오기와 `files` 로 만들기가 이 워커를 함께 쓴다. 한도는 서버 프로세스마다 따로 센다.

| 한도 | 값 | 넘었을 때 |
| --- | --- | --- |
| 파일 수 | 20개 | 400 `VALIDATION_ERROR` |
| 처리 시간 | 10초 | 처리를 멈추고 422 `PROCEDURE_BOOK_IMPORT_TIMEOUT` |
| 기다리는 가져오기 | 4건 | 기다리게 하지 않고 503 `SERVICE_UNAVAILABLE` |

- 본문 크기 한도 1MB 는 [화면과 API 「요청」](CLE-SOP-BOOK-UI.md#요청)이 정한다.
- 처리 시간은 워커가 그 가져오기를 맡은 때부터 잰다. 앞 가져오기를 기다린 시간은 넣지 않는다.
- 시간을 넘기면 워커를 멈추고 새로 띄운다. 거절하는 것은 시간을 넘긴 한 건뿐이고 기다리던 가져오기는 새 워커가 이어서 처리한다.
- 워커가 죽으면 맡고 있던 한 건만 500 `INTERNAL_ERROR` 로 끝난다. 기다리던 가져오기는 마찬가지로 이어서 처리한다. 서버가 꺼지면 맡긴 것과 기다리던 것이 모두 500 `INTERNAL_ERROR` 로 끝난다.
- 거절하거나 실패한 가져오기는 초안을 바꾸지 않고 절차집도 만들지 않는다.

SOP 골든셋 픽스처(`fixtures/book.yaml`)가 이 형식과 action 종류 이름을 그대로 쓴다([SOP 골든셋](CLE-SOP-EVAL-GOLDEN.md)). 바꾸면 픽스처도 함께 고친다.

### 내보내기

내보내기는 clemvion 형식 YAML 파일 하나를 정규형으로 낸다. 내보낸 파일을 다시 가져오면 같은 정규형이 된다. agent-demo 형식으로는 내보내지 않는다.

### 이름 대응표

| agent-demo | clemvion | 이유 |
| --- | --- | --- |
| 최상위 `models` | `procedures` | clemvion 의 「모델」은 LLM 모델 설정이다 |
| 최상위 · 절차 · 인스턴스 `knowledge` | `guides` | 「지식」은 지식 저장소를 가리킨다 |
| 계약 `returns: knowledge` | `returns: guides` | 같은 이유 |
| 절차 `version` | 버린다 | 승인 버전 번호가 대신한다 |
| 없음 | `formatVersion` | 형식을 구분한다 |
| 없음 | 계약 `binding` · action `outcomeCheck` | 실제 호출을 잇고 결과를 모르는 호출을 확인한다 |
| 없음 | 필요한 값 `type` · 계약 `output` · `rows` 의 `labels` | 코드값에 사람이 읽을 이름을 붙인다 |
| 검색 계약을 부르는 절차 `action` | 절차 `guides.search.toolId`. action 은 뺀다 | 검색은 `guides.search` 로만 한다 |

ID 값은 바꾸지 않는다. agent-demo 의 `knowledge.search` 계약도 ID 는 그대로이고 `returns` 만 `guides` 가 된다.

## Rationale

### 부딪치는 이름만 바꾼다

결정일: 2026-12-03

- agent-demo 골든셋과 기록한 응답은 ID 를 그대로 쓴다. 필드 이름도 대부분 두면 그 시나리오를 SOP 골든셋으로 옮길 때 대응표 몇 줄만 고친다.
- `models` 와 `knowledge` 는 clemvion 에서 이미 다른 뜻이다(LLM 모델 설정, 지식 저장소).
- 절차의 `version` 은 절차집 승인 버전과 겹쳐 어느 번호가 실행 기준인지 헷갈린다.
- 기각: 필드 이름을 모두 새로 짓는 안. 옮길 때 고칠 곳이 늘고 agent-demo 설계 문서와 대조하기 어렵다.

### 1단계 안내 문서는 절차집 안에 둔다

결정일: 2026-12-03

- 승인은 절차와 그 절차가 넣는 안내 문서를 함께 고정해야 의미가 있다. 지식 저장소 문서는 승인 없이 바뀐다.
- 지식 저장소의 청크 · 권한 규칙을 agent-demo 방식(문서 하나가 검색 한 단위)과 맞추는 일은 2단계에 한다.
- 기각: 1단계부터 지식 저장소를 연결하는 안. 승인 버전의 재현성이 깨진다.

### 결과 확인 조회를 action 에 둔다

결정일: 2026-12-03

- 결과를 모르는 쓰기를 다시 부르면 반품이 두 건 접수될 수 있다. 쓰기가 남긴 흔적을 읽어 확인하는 방법은 절차마다 다르다.
- 같은 계약을 여러 절차가 다른 목적으로 부를 수 있어서 확인 방법은 action 에 둔다.
- 기각: 바인딩에 확인 operation 을 두는 안. 확인 조회도 소유자 확인 · 출력 대조를 거쳐야 해서 읽기 계약을 다시 쓰는 편이 검사 규칙을 늘리지 않는다.

### 검색할 계약은 절차가 직접 적는다

결정일: 2026-12-03

- 검색 계약은 역할 규칙이 다른 것을 여럿 둘 수 있다. 절차가 계약 ID 를 적어야 runner 가 정의만 보고 부를 계약을 정한다.
- 승인 검증이 그 ID 가 `returns: guides` 계약인지 정적으로 확인한다.
- 기각: agent-demo 처럼 action 이 검색 계약을 부르는 절차만 검색하는 안. 검색이 action 자리를 차지해 같은 절차에서 다른 도구를 부르지 못한다.

### 행 필드도 내부용으로 표시한다

결정일: 2026-12-12

도구 계약의 행 규격(`rows`)에도 `internal` 을 쓸 수 있다고 밝혔다. 조회 단계의 `pick` 이 내부용 행 필드를 가리킬 수 있다는 것도 적었다(NERV Task `CLE-T-CBCKNT`).

- 템플릿 `cafe24-cs-standard` 의 취소 · 반품 · 교환 요청에는 고객이 목록에서 고른 품목의 품목코드가 필요하다. 품목코드는 시스템 식별자라 LLM 에 보내지 않는다.
- 행 규격은 처음부터 출력 필드 규격과 같은 모양이라 `internal` 을 적을 수 있었다. 그 뜻이 이 문서에 적혀 있지 않았다.
- 다음 턴에 고를 때의 동작은 [값 출처와 검증 「내부용 필드를 고른 목록은 다음 턴에 조회를 다시 부른다」](CLE-SOP-TURN-VALID.md#내부용-필드를-고른-목록은-다음-턴에-조회를-다시-부른다)에 있다.

### 작성 재료 이름은 조건식과 같은 꼴로 적는다

결정일: 2026-12-13

`compose.from` 항목의 꼴이 정해져 있지 않았다. 실행기가 항목을 요청 건 값 이름으로만 찾아서 템플릿 `cafe24-cs-standard` 의 사유 작성 단계(`collected.<X>사유구분`)에 사유 구분 값이 들어가지 않았다(NERV Task `CLE-T-MYGAXW`).

- 조건식 변수가 `collected.<이름>` 꼴이다. 접두 없는 이름은 실행기가 지금까지 찾던 꼴이라 함께 받는다.
- agent-demo 정의와 템플릿이 `conversation` · `collected.<이름>` 을 쓴다. 승인 버전은 컴파일 결과를 저장하므로 실행기가 접두를 떼야 이미 승인한 절차집도 고쳐진다.
- 기각: 접두 없는 이름만 받고 템플릿을 고치는 안. 이미 저장한 절차집과 가져온 agent-demo 정의는 계속 재료를 잃는다.
- 기각: 없는 이름을 승인 검증 오류로 막는 안. 재료만 빠질 뿐 실행은 되는데 지금 승인되는 절차집이 다음 승인에서 막힌다. 조건식의 없는 항목처럼 경고(`compose-unknown-source`)로 둔다.

### 코드값의 이름은 `values` 옆에 따로 적는다

결정일: 2026-12-19

템플릿 `cafe24-cs-standard` 의 사유 구분 · 수거 신청 · 배송 상태는 Cafe24 코드값이다. 코드의 뜻은 `description` 글에만 있어서 분류 후보에 `A` 만 실렸고 카드와 응답 재료에도 코드가 들어갔다(NERV Task `CLE-T-X2K23B`).

- `labels` 는 선택 필드다. 이미 저장한 정의와 승인 버전은 고치지 않아도 그대로 읽힌다.
- 값은 외부 서비스에 보내고 조건식이 비교하는 것이라 바꾸지 않는다. 이름만 더한다.
- 조회로 얻는 값은 `kind` 가 `string` 이어도 코드일 수 있어서 `enum` 에만 두지 않는다.
- 기각: `values` 를 `[{ value, label }]` 로 바꾸는 안. 이미 저장한 정의와 가져온 agent-demo 정의가 형식 에러가 된다.
- 기각: `description` 에 적은 뜻을 프롬프트에 넣는 안. 카드 줄은 LLM 없이 코드가 만들어서 글에서 이름을 꺼낼 수 없다.
- 기각: 계약 `input` 에도 적는 안. 같은 이름을 두 곳에 적게 되고 둘이 어긋날 수 있다.

### 가져오기는 워커 스레드 하나에서 한 건씩 처리한다

결정일: 2026-12-18

NERV Task `CLE-T-11MVZX` 가 워커로 옮겼고 `CLE-T-17CZN9` 가 근거를 여기에 적었다. YAML 파싱 · 병합 · 정규화는 중간에 쉬지 않는 계산이다. 요청을 받는 스레드에서 돌리면 끝날 때까지 다른 요청이 모두 멈춘다. 1MB 본문의 가져오기는 길면 0.6초쯤 걸리고 같은 키가 되풀이되는 맵은 수십 초가 걸린다.

- 대가: 동시에 들어온 가져오기는 줄을 선다. 워커를 새로 띄우면 0.1초쯤 더 걸린다. 본문과 결과를 스레드 사이에서 복제하는 비용은 요청을 받는 스레드에 남는다.
- 기각: 요청을 받는 스레드에서 동시에 처리하는 수만 제한하는 안. 한 건이 그 스레드를 막는 시간은 그대로다.
- 기각: 본문 한도를 줄이는 안. 1MB 는 절차 수십 개와 안내 문서를 담으려고 정한 값이다([화면과 API 「본문 한도는 1MB 다」](CLE-SOP-BOOK-UI.md#본문-한도는-1mb-다)). 같은 키가 되풀이되는 맵은 280KB 로도 2초를 넘겨서 한도를 줄여도 막지 못한다.
- 기각: 가져올 때마다 워커를 띄우는 안. 매번 띄우는 시간이 더해지고 동시에 뜨는 워커 수를 따로 막아야 한다.
- 기각: 워커를 여러 개 두는 안. 가져오기는 편집자가 가끔 하는 일이고 보통 0.1초 안에 끝난다. 워커를 늘리면 무거운 입력이 CPU 를 그만큼 더 쓴다.

### 가져오기 한도의 값을 이렇게 정했다

결정일: 2026-12-19

NERV Task `CLE-T-17CZN9` 다. 2026-12-19 에 Apple M3 Pro(부하 평균 4)에서 가져오기 한 건을 5번씩 쟀다.

| 입력 | 걸린 시간 |
| --- | --- |
| 안내 문서로 채운 1MB 파일 | 67 ~ 91ms |
| 틀린 값이 가득해 에러가 6만 건쯤 나는 1MB 파일 | 453 ~ 567ms |
| 작은 파일 2만여 개 | 224 ~ 255ms |
| 같은 키가 되풀이되는 맵 60KB · 280KB · 1MB | 0.15초 · 2.3초 · 28.8초 |

- **처리 시간 10초**: 같은 키가 되풀이되는 맵을 빼면 가장 느린 입력이 0.6초다. 다른 작업으로 장비가 바쁠 때는 이 시간이 3배까지 늘었다. 10초면 그보다 다섯 배 넘게 느린 서버에서도 올바른 파일이 걸리지 않는다.
- **기다리는 가져오기 4건**: 받아 준 다섯 건이 모두 10초를 다 써도 마지막 요청이 50초쯤이면 답을 받는다. 흔히 쓰는 프록시의 응답 대기 기본값 60초를 넘지 않는다. 보통 파일이면 다섯 건이 1초 안에 끝나서 이 한도에 닿지 않는다.
- **파일 20개**: 최상위 키는 다섯 개이고 두 파일에 같은 키가 있으면 에러라서 내용이 있는 파일은 다섯 개를 넘을 수 없다. 20개는 빈 파일이나 주석만 있는 파일이 섞여도 남는 값이다. 작은 파일이 2만 개면 요청 검증에만 40 ~ 70ms 가 들고 이 비용은 워커로 옮길 수 없다.
- **같은 키가 되풀이되는 맵은 시간 한도로 끊는다.** 느린 까닭은 YAML 라이브러리의 중복 키 검사가 키마다 앞 키를 모두 견주기 때문이다. 직접 검사해 에러를 만들면 에러의 위치 · 문구 · 순서가 라이브러리와 달라질 수 있다.
- **시간 초과는 맡은 때부터 잰다.** 요청이 들어온 때부터 재면 남의 무거운 파일을 기다리다가 올바른 파일이 시간 초과로 거절된다.
- **워커가 죽거나 서버가 꺼질 때는 500 이다.** 예상하지 못한 서버 오류라서 기본 코드 `INTERNAL_ERROR` 를 쓴다. 503 `SERVER_SHUTTING_DOWN` 은 종료 신호를 받은 뒤 수동 실행을 새로 받지 않을 때의 코드라서 이미 받은 가져오기에는 쓰지 않는다.
- 기각: 대기 한도를 두지 않는 안. 무거운 파일이 몇 건만 쌓여도 뒤 요청이 몇 분씩 기다린다.
- 기각: 워크스페이스마다 대기열을 나누는 안. 편집자 한 명이 무거운 파일을 잇달아 보내면 그동안 다른 사람의 가져오기가 503 을 받을 수 있다. 편집자 이상만 부를 수 있고 한 건이 10초를 넘지 않아서 지금은 받아들인다.

응답 코드를 고른 근거는 [시간 초과의 새 코드](../CLE-API/CLE-API-ERRCODES-SOP.md#가져오기-시간-초과에-새-코드를-만들었다)와 [대기 한도의 `SERVICE_UNAVAILABLE`](../CLE-API/CLE-API-ERRCODES-SYSVAL.md#가져오기-대기-한도-초과에도-service_unavailable-을-쓴다)에 있다.
