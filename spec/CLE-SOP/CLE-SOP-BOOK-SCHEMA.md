---
id: "CLE-SOP-BOOK-SCHEMA"
title: "절차집 — 정의 형식"
type: "design"
version: 16
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-BOOK"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-BOOK"]
area: "CLE-SOP"
content_hash: "9e081b0a2f02f3c3ecf0704c0912f72f8d7a64f70554c90fd852f3db17de8e5b"
read_as: "approved_fallback"
task: "CLE-T-FDNPX0"
source_paths: []
mirror_sha256: "6e5782bc0e5bc735d5ec8bfe919323a33e5db303e759a0685a98de4d3bc21b37"
etag: "sha256-c58eeb843fce652182d139f01c2d055128820953ca9d5db38a0cf077448de7b7"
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
| [바인딩](CLE-SOP-BOOK-SCHEMA-BINDING.md) | 도구 계약의 `binding`. 공통 필드, 값 식, 배열 · 객체 입력, 응답 경로, 소유자 확인, 서비스별 필드(Cafe24 · MakeShop, HTTP, 이메일, 웹훅, MCP, 워크플로우), 예시 | 배열 · 객체 입력 |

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

`auto` 는 바로 실행하고 `confirm` 은 고객 확인 카드를 받은 뒤 실행한다. `approve` 는 고객이 확인해도 바로 실행하지 않고 `approval_required` 사유로 처리를 넘긴다. 노드에서 승인 대기를 켜면 넘기지 않고 담당자의 결정을 기다린다([SOP 승인 요청](CLE-SOP-APPROVAL.md)). 수준 올림 · 확인 카드 · 처리 넘김의 동작과 `retries` · `onBusiness` 가 반응하는 에러 분류는 [확인 · 실행 · 처리 넘김](CLE-SOP-TURN-HITL.md)이 정한다.

### 안내 문서 넣기와 검색 (`guides`)

| 필드 | 형식 | 기본값 | 뜻 |
| --- | --- | --- | --- |
| `inject` | 안내 문서 ID 배열 | `[]` | 이 절차에서 응답을 쓸 때 미리 넣을 안내 문서 |
| `search.toolId` | 도구 계약 ID | 없음 | 부를 `returns: guides` 계약 |
| `search.topK` | 정수 1~10 | `3` | 가져올 문서 수. 지식 저장소에서 찾으면 청크 수다 |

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
| `default` | 아무 값 | 없음 | `default` 단계가 쓰는 값. `type` 으로 읽을 수 없으면 승인 검증 오류다([읽을 수 없는 기본값](CLE-SOP-BOOK-CHECK-DEFINITION.md#읽을-수-없는-기본값)) |
| `acquire` | 단계 배열 | `[ask]` | 값을 얻는 단계. 왼쪽부터 시도해 처음 값을 낸 단계를 쓴다 |
| `compose` | `{ from, maxLength }` | 없음 | `compose` 단계의 재료와 최대 길이(기본 200) |

| 단계 | 뜻 |
| --- | --- |
| `previous-output` | 앞선 절차가 저장한 같은 이름의 값 |
| `extract` | 발화에서 근거 구간과 함께 뽑는다 |
| `classify` | `values` 가운데 LLM 이 고른다 |
| `compose` | LLM 이 쓴다 |
| `default` | `default` 값을 쓴다 |
| `ask` | 고객에게 묻고 턴을 끝낸다. 되물을 값이 여럿이면 한 턴에 [함께 묻는다](CLE-SOP-TURN-VALID.md#함께-묻기). [답할 수 없는 값](CLE-SOP-TURN-VALID.md#답할-수-없는-값)은 묻지 않는다 |
| `{ api, params, path, select, pick }` | 조회 계약 `api` 를 부른다. `params` 는 계약 입력 필드 → 값이다. `path` 는 계약 출력에서 읽을 경로다. `select: true` 면 목록 행 가운데 하나를 고르고 `pick` 필드를 읽는다. `pick` 은 내부용 행 필드를 가리켜도 된다. 그 값은 내부용 값으로 받는다([값 출처와 검증 「목록에서 고르기」](CLE-SOP-TURN-VALID.md#목록에서-고르기)) |

- 단계마다 붙는 값 출처 태그는 [값 출처와 검증](CLE-SOP-TURN-VALID.md)이 정한다.
- 조회 단계 · action · 결과 확인 조회의 `params` 값은 필요한 값 이름이거나 `$principal.userId`(서버가 검증한 고객 ID)다.
- `compose.from` 의 항목은 예약어 `conversation`(대화 기록)이거나 요청 건 값 이름이다. 그 이름 앞에 [조건식 변수](CLE-SOP-TURN-CASE-SELECT.md#조건식-변수)처럼 `collected.` 를 붙여도 같은 값이다. 작성 단계는 `conversation` 이 없어도 대화 기록을 받고 요청 건에 없는 값은 재료에서 뺀다. 이름이 `conversation` 인 값은 `collected.conversation` 으로 적는다.

### 값 이름 (`labels`)

외부 서비스의 코드값(`A` · `T` 등)에 사람이 읽을 이름을 붙인다. `labels` 는 값 → 이름 맵이고 이름은 1자 이상이다. 이 문서에서 「필요한 값 이름」과 「요청 건 값 이름」은 `needs` 의 키를 뜻한다. 「값 이름」만 쓰면 `labels` 에 적은 이름이다.

```yaml
취소사유구분:
  type: { kind: enum, values: [A, B], labels: { A: 고객 변심, B: 배송 지연 } }
```

- 필요한 값의 `type` 과 도구 계약의 `output` · `rows` 필드에 적는다. 계약 `input` 에는 적지 않는다. 입력에 넣는 값의 이름은 그 값을 얻은 필요한 값에 적는다.
- `kind` 가 `enum` · `string` 인 값에 쓴다. 다른 종류에 적은 이름은 쓰지 않는다. 값이 더 늘 수 있는 코드(배송 상태 등)는 `string` 으로 두고 이름을 적는다. `enum` 으로 적으면 목록에 없는 코드가 올 때 출력 규격 위반이 된다.
- 이름은 LLM 입력과 고객 화면에만 쓴다. 조건식 · 도구 입력 · 노드 출력에는 값을 그대로 쓴다. 쓰는 자리는 [권한 경계와 LLM 에 넘기는 데이터 「값 이름」](CLE-SOP-TURN-VALID-ACCESS.md#값-이름)이 정한다.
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

`idempotencyKey` 의 값은 그 순서대로 도구 실행기의 대상 키(`targetKey`)가 된다. 같은 action 을 두 번 보내지 않게 하는 실행 키는 runner 가 따로 만든다([실행 키와 대상 키](CLE-SOP-TOOL-CALL-DEDUP.md#실행-키와-대상-키)).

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
| `source` | `knowledge_base` | 없음 | 안내 문서 검색 계약이 찾는 곳. 아래 [안내 문서 검색 계약의 출처](#안내-문서-검색-계약의-출처-source) |
| `binding` | 아래 「바인딩」 | 없음 | 계약을 구현하는 호출. `returns: data` 면 승인에 꼭 있어야 한다 |

- 입력 · 출력의 종류(`kind`)는 모두 단일 값이다. 목록은 `rows` 로만 돌려준다. 행은 실행 결과의 `output.rows` 에 실리므로 `output` 필드 이름으로 `rows` 를 쓰지 못한다([행 매핑](CLE-SOP-TOOL-STEPS.md#행-매핑)).
- 역할: `requiredRoles` 와 안내 문서 `acl.roles` 에는 [역할](CLE-SOP-TOOL-OWNER.md#역할) 표의 이름을 쓴다. 1단계 범위의 principal 에는 `customer` 하나만 붙는다. 표에 없는 이름은 어떤 principal 과도 맞지 않아 승인 검증이 경고한다.

`returns: guides` 계약에는 바인딩이 없다. 입력은 `query`(1자 이상)와 선택 입력 `topK`(1~10, 기본 3)다. 검색 규칙은 [안내 문서 검색](CLE-SOP-TOOL-SERVICE.md#안내-문서-검색)이 정한다.

### 안내 문서 검색 계약의 출처 (`source`)

| `source` | 찾는 곳 | 찾는 단위 |
| --- | --- | --- |
| 없음 | 이 절차집의 안내 문서. 승인 버전과 함께 고정된다 | 문서 하나 |
| `knowledge_base` | 노드 설정에서 고른 [지식 저장소](../CLE-KB/CLE-KB-MANAGE.md). 저장소의 문서를 고치면 새로 승인하지 않아도 답변이 바뀐다 | 청크 하나 |

- 어느 지식 저장소인지는 계약에 적지 않는다. [노드 설정](../CLE-NODE-AI/CLE-NODE-SOP-KB.md#설정-필드)이 정한다.
- `returns: data` 계약에 적으면 승인 검증 오류다.
- `source: knowledge_base` 계약은 `access` 가 `public` 이고 `requiredRoles` 가 비어 있어야 한다. 지식 저장소의 문서는 역할로 거르지 않기 때문이다([고객에게 보이는 범위](CLE-SOP-TOOL-SERVICE-KB.md#고객에게-보이는-범위)). 어기면 승인 검증 오류다.
- 한 절차집에 두 출처의 계약을 함께 둘 수 있다. 절차 하나가 부르는 검색 계약은 `guides.search.toolId` 하나다.

## 바인딩

도구 계약을 구현하는 호출(`binding`)의 형식은 [바인딩](CLE-SOP-BOOK-SCHEMA-BINDING.md)에 있다.

### 배열 · 객체 입력

Cafe24 · MakeShop, MCP, 워크플로우의 배열 · 객체 종류 입력을 적는 법은 [바인딩 「배열 · 객체 입력」](CLE-SOP-BOOK-SCHEMA-BINDING.md#배열--객체-입력)에 있다.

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

이 안내 문서는 승인 버전과 함께 고정된다. 검색 방법은 「도구 계약」의 `returns: guides` 설명에 있다. 지식 저장소의 문서는 여기에 적지 않고 [계약의 `source`](#안내-문서-검색-계약의-출처-source)로 찾는다.

## 가져오기와 내보내기

### 가져오기

- YAML 파일 여러 개를 한 번에 받는다. 파일마다 최상위 키를 합친다. 같은 최상위 키가 두 파일에 있으면 구조 에러다.
- 합친 결과에 `formatVersion` 이 있으면 clemvion 형식이고 없으면 agent-demo 형식이다. 두 형식의 최상위 키가 섞이면 구조 에러다.
- agent-demo 형식은 아래 대응표대로 바꾼다. agent-demo 에는 바인딩이 없으므로 가져온 계약은 바인딩 없이 저장되고 승인 검증이 오류로 알린다.
- agent-demo 절차의 action 이 `returns: knowledge` 계약을 부르면 그 action 을 빼고 계약 ID 를 `guides.search.toolId` 로 옮긴다. 그런 action 이 없는데 `knowledge.search` 가 있으면 `toolId` 를 비워 두고 승인 검증이 오류로 알린다.
- 뺀 action 의 결과를 읽던 `outputs` 와 `terminal` 은 그대로 가져온다. 안내 문서 검색 결과는 [요청 건의 값으로 남지 않으므로](CLE-SOP-TURN-LLM-REPLY.md#안내-문서-검색) 그 값은 채워지지 않고 그 값이 있는지 보는 `terminal` 은 참이 되지 않는다. 그 값을 채울 다른 곳도 절차집에 없으면 승인 검증이 `terminal-unfillable-field` 경고로 알린다([종료 조건이 읽는 값](CLE-SOP-BOOK-CHECK-DEFINITION.md#종료-조건이-읽는-값)). 가져온 뒤 작성자가 지운다([근거](#검색-action-의-결과를-읽던-필드는-가져오기가-지우지-않는다)).
- 구조 검사를 통과하면 정규형으로 만들어 초안 전체를 바꾼다.
- YAML 의 사용자 정의 태그는 받지 않는다. 별칭(alias) 수가 100을 넘으면 구조 에러다.
- 구조 에러 위치는 파일 이름 · 줄 · 열 · 정의 안 경로로 알린다(`details.errors`). 싣는 수와 길이에는 한도가 있다([정의 형식 에러의 한도](CLE-SOP-BOOK-UI-API.md#정의-형식-에러의-한도)).

### 가져오기 한도

서버는 YAML 을 워커 스레드 하나에서 한 건씩 읽는다. 파일 수 · 처리 시간 · 기다리는 가져오기 수의 한도와 넘었을 때의 응답은 [가져오기 한도](CLE-SOP-BOOK-UI-API.md#가져오기-한도)가 정한다.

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
- 2026-12-26: 2단계에서 지식 저장소에서 찾는 계약을 더했다. 검색 단위와 권한 규칙은 맞추지 않고 출처로 갈라 둔다. 승인 버전의 재현성은 절차집 안의 안내 문서에만 해당한다. 절차집 안의 안내 문서는 그대로 두고 계약마다 고르게 했다([근거](CLE-SOP-TOOL-SERVICE-KB.md#승인-없이-바뀌는-내용을-받아들인다)).

### 안내 문서를 찾는 곳은 `source` 로 적는다

결정일: 2026-12-26

- 지식 저장소 검색도 절차의 `guides.search` 로 부르고 결과를 응답 작성에 쓴다. `returns: guides` 를 보는 승인 검증과 실행 규칙이 그대로 맞는다.
- 기본값을 두지 않는다. 기본값을 채우면 저장한 초안과 내보낸 YAML 의 모든 계약에 `source` 가 생긴다. 이 필드가 생기기 전에 승인한 버전도 `source` 가 없으니 절차집 안에서 찾는 것으로 읽는다.
- 기각: `returns` 에 새 값을 더하는 안. `returns: guides` 를 보는 자리를 모두 고쳐야 하고 하나를 빠뜨리면 새 계약이 그 검사를 거치지 않는다. agent-demo 의 `returns: knowledge` 는 `guides` 로 바꿔 들이므로 이름도 겹친다.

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
- 기각: 없는 이름을 승인 검증 오류로 막는 안. 재료만 빠질 뿐 실행은 되는데 지금 승인되는 절차집이 새 버전을 만드는 승인에서 막힌다. 조건식의 없는 항목처럼 경고(`compose-unknown-source`)로 둔다.

### 코드값의 이름은 `values` 옆에 따로 적는다

결정일: 2026-12-19

템플릿 `cafe24-cs-standard` 의 사유 구분 · 수거 신청 · 배송 상태는 Cafe24 코드값이다. 코드의 뜻은 `description` 글에만 있어서 분류 후보에 `A` 만 실렸고 카드와 응답 재료에도 코드가 들어갔다(NERV Task `CLE-T-X2K23B`).

- `labels` 는 선택 필드다. 이미 저장한 정의와 승인 버전은 고치지 않아도 그대로 읽힌다.
- 값은 외부 서비스에 보내고 조건식이 비교하는 것이라 바꾸지 않는다. 이름만 더한다.
- 조회로 얻는 값은 `kind` 가 `string` 이어도 코드일 수 있어서 `enum` 에만 두지 않는다.
- 기각: `values` 를 `[{ value, label }]` 로 바꾸는 안. 이미 저장한 정의와 가져온 agent-demo 정의가 형식 에러가 된다.
- 기각: `description` 에 적은 뜻을 프롬프트에 넣는 안. 카드 줄은 LLM 없이 코드가 만들어서 글에서 이름을 꺼낼 수 없다.
- 기각: 계약 `input` 에도 적는 안. 같은 이름을 두 곳에 적게 되고 둘이 어긋날 수 있다.

### 가져오기 한도의 값을 이렇게 정했다

결정일: 2026-12-19

잰 값과 근거는 [가져오기 한도의 값을 이렇게 정했다](CLE-SOP-BOOK-UI-API.md#가져오기-한도의-값을-이렇게-정했다)에 있다.

### 가져오기 한도는 화면과 API 의 하위 문서가 정한다

결정일: 2026-12-24

- 본문이 18,717자로 한도(20,000자)에 가까워 가져오기 한도와 그 근거를 [API 요청 · 응답 · 에러](CLE-SOP-BOOK-UI-API.md)로 옮겼다(NERV Task `CLE-T-S56K6B`). 옮긴 결정의 날짜는 그대로 두었다.
- 한도를 넘었을 때의 응답은 API 의 동작이다. 이 문서에는 정의를 읽고 쓰는 규칙만 남는다.
- 기각: 「값 이름」 같은 형식 절을 하위 문서로 나누는 안. 절차를 쓰는 사람이 필드 표와 그 설명을 오가며 읽게 된다.

### 검색 action 의 결과를 읽던 필드는 가져오기가 지우지 않는다

결정일: 2026-12-25

가져오기가 검색 action 을 빼도 그 결과를 읽던 `outputs` · `terminal` 은 남는데 이 문서에 그 처리가 없었다(NERV Task `CLE-T-TN63F5`). 지금 동작을 적었고 동작은 바꾸지 않았다.

- 다음 절차가 없으면 종료 조건과 관계없이 요청 건이 끝난다. agent-demo 의 상품 문의 절차(`model.product.ask`)가 이 경우라 남아 있어도 결과가 같다.
- 비용: 다음 절차가 있으면 끝나야 할 요청 건이 끝나지 않고 다음 절차로 가거나 후속 요청을 기다린다. 가져온 사람이 알아채야 한다.
- 기각: 가져오기가 지우는 안. `terminal` 은 다른 값도 함께 읽을 수 있어 코드가 어디까지 지울지 정할 수 없다.
- 승인 검증 경고를 더하는 안은 이 결정에 넣지 않았다. 검사 규칙과 구현을 함께 바꿔야 한다.
- 2027-01-01: 승인 검증이 경고로 알리게 했다(NERV Task `CLE-T-FDNPX0`). 근거는 [채워지지 않는 값을 읽는 종료 조건은 경고한다](CLE-SOP-BOOK-CHECK-DEFINITION.md#채워지지-않는-값을-읽는-종료-조건은-경고한다)에 있다. 가져오기의 동작은 그대로다.
