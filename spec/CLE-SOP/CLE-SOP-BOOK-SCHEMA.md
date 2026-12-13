---
id: "CLE-SOP-BOOK-SCHEMA"
title: "절차집 — 정의 형식"
type: "design"
version: 4
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-BOOK"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-BOOK"]
area: "CLE-SOP"
content_hash: "8fd40e7ac7e71dd4b62cf3e278a27ec93cffe7ad268acb5dd1df66de99140b2b"
read_as: "approved"
task: null
source_paths: []
mirror_sha256: "26109b66ffa525373d9b79db9120499dcb74c11b5421d010b48b6fe9c3eb3ba0"
etag: "sha256-776b5008af6b45bd03f348f33c7599cb4a0143d361b0974d7ff35907d4aa4a83"
---
## 개요

[절차집](CLE-SOP-BOOK.md)의 정의 형식을 정한다. 초안 · 승인 버전의 정의 원본 · 가져오기 · 내보내기가 모두 이 형식을 쓴다. 이 문서에는 요구사항 번호가 없고 부모 문서의 요구사항(정의 구조 에러, 가져오기, 내보내기, 「해당 없음」 개념)을 자세히 적는다.

- 바인딩은 형식만 정한다. 값을 넣고 응답을 읽는 순서, 소유자 대조, 에러 분류는 [SOP 도구 실행기](CLE-SOP-TOOL.md)가 정한다.
- 조건식이 읽는 변수 이름과 runner 의 동작은 [SOP 턴 처리](CLE-SOP-TURN.md)가 정한다.
- 저장 때는 구조만 본다. 항목 사이의 참조와 규칙은 [승인 검증](CLE-SOP-BOOK-CHECK.md)이 본다.

원형은 agent-demo 의 정의 묶음(`AGE-DEFINITION`)이다. clemvion 용어와 부딪치는 이름만 바꿨다(「가져오기와 내보내기」의 대응표).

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
| `type` | `{ kind, values }` | 필수 | `kind` 는 `string` · `number` · `boolean` · `enum` · `text`. `enum` 이면 `values` 를 적는다 |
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
- `compose.from` 의 항목은 예약어 `conversation`(대화 기록)이거나 요청 건 값 이름이다. 값 이름 앞에 [조건식 변수](CLE-SOP-TURN-CASE.md#조건식-변수)처럼 `collected.` 를 붙여도 같은 값이다. 작성 단계는 `conversation` 이 없어도 대화 기록을 받고 요청 건에 없는 값은 재료에서 뺀다. 이름이 `conversation` 인 값은 `collected.conversation` 으로 적는다.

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
| `output` | 필드 → `{ kind, values, optional, internal }` | `{}` | 출력 규격. `internal` 은 시스템 식별자이고 LLM 에 보내지 않는다 |
| `rows` | 필드 → 출력 필드 규격 | 없음 | 목록을 돌려주는 계약의 행 규격. 행 필드에도 `internal` 을 쓸 수 있다. 내부용 행 필드는 LLM 입력 · 목록 카드 · 되묻기 상태(`asking`)에 넣지 않는다([값 출처와 검증 「목록에서 고르기」](CLE-SOP-TURN-VALID.md#목록에서-고르기)) |
| `returns` | `data` · `guides` | `data` | `guides` 면 안내 문서 검색 계약이다 |
| `binding` | 아래 「바인딩」 | 없음 | 계약을 구현하는 호출. `returns: data` 면 승인에 꼭 있어야 한다 |

- 입력 · 출력의 종류(`kind`)는 모두 단일 값이다. 목록은 `rows` 로만 돌려준다. 행은 실행 결과의 `output.rows` 에 실리므로 `output` 필드 이름으로 `rows` 를 쓰지 못한다([행 매핑](CLE-SOP-TOOL-STEPS.md#행-매핑)).
- 역할: `requiredRoles` 와 안내 문서 `acl.roles` 에는 [역할](CLE-SOP-TOOL-OWNER.md#역할) 표의 이름을 쓴다. 1단계 범위의 principal 에는 `customer` 하나만 붙는다. 표에 없는 이름은 어떤 principal 과도 맞지 않아 승인 검증이 경고한다.

`returns: guides` 계약에는 바인딩이 없다. 입력은 `query`(1자 이상)와 선택 입력 `topK`(1~10, 기본 3)다. 검색 규칙은 [안내 문서 검색](CLE-SOP-TOOL-SERVICE.md#안내-문서-검색)이 정한다.

## 바인딩

### 공통 필드

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `service` | `cafe24` · `makeshop` · `http` | 서비스 유형. 필수 |
| `operation` | 문자열 | Cafe24 · MakeShop 의 operation ID(예 `order_get`). 카탈로그 키는 쓰지 않는다. `http` 에는 없다 |
| `params` | operation 입력 필드 → 값 식 | 입력 매핑. `http` 는 아래 「HTTP」 |
| `output` | 계약 출력 필드 → 응답 경로 | 출력 매핑 |
| `rows` | `{ path, fields }` | 목록 매핑. `path` 는 응답의 목록 경로, `fields` 는 행 필드 → 행 안 경로 |
| `owner` | `{ path }` 또는 `{ check, params }` | 소유자 확인. 아래 「소유자 확인」 |

연결은 바인딩에 적지 않는다. 노드가 서비스 유형마다 연결을 고른다([SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)).

### 값 식

입력 매핑의 값은 값 하나 전체가 아래 가운데 하나다. 실행 때 푸는 규칙은 [값 식](CLE-SOP-TOOL-STEPS.md#값-식)에 있다.

| 적는 값 | 뜻 |
| --- | --- |
| `$input.<필드>` | 계약 입력 필드의 값. 값이 없는 선택 입력이면 그 키를 operation 입력에서 뺀다 |
| `$principal.userId` | 서버가 검증한 고객 ID([웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md)) |
| `$$` 로 시작하는 문자열 | 앞의 `$` 하나를 뗀 리터럴 문자열 |
| 그 밖의 리터럴 | 문자열 · 숫자 · 불리언 그대로 |

- 그 밖의 `$` 로 시작하는 값은 승인 검증 오류다.
- 문자열 중간의 `$` 는 리터럴 글자다. 값 식은 값 하나 전체를 차지하고 문자열 안에 끼워 넣지 못한다.
- 값 식 하나는 단일 값 하나를 만든다. Cafe24 · MakeShop 의 배열 · 객체 종류 입력은 아래 「배열 · 객체 입력」대로 JSON 값 안에 값 식을 둔다.

### 배열 · 객체 입력

Cafe24 · MakeShop operation 입력 가운데 종류가 배열 · 객체인 것은 JSON 값(배열 · 객체)으로 적는다. 그 JSON 값의 잎 값은 값 식이다. 예: `items: [{ order_item_code: $input.품목코드, quantity: $input.수량 }]`(아래 「예시」의 반품 요청).

- 실행 때는 HTTP `params.body` 와 같은 규칙으로 푼다.
- 승인 검증은 잎 값이 올바른 값 식인지와 값의 모양이 입력 종류와 맞는지만 보고 어기면 오류다([승인 검증 「바인딩 검사」](CLE-SOP-BOOK-CHECK.md#바인딩-검사)). 원소 안의 필드 이름과 형식은 [공통 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)이 operation 정의로 검사하고 그 실패는 [SOP 도구 실행기](CLE-SOP-TOOL.md)의 에러 분류를 따른다.

### 응답 경로

`a.b[0].c` 처럼 점으로 조각을 나누고 조각마다 키 이름 하나와 `[n]` 0개 이상을 적는다. 빈 문자열은 응답 본문 전체다. 뿌리는 [공통 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)이 돌려준 응답 본문이다.

- 키가 없거나 첨자가 범위 밖이거나 값이 JSON `null` 이면 값이 없는 것이다.
- 점이나 대괄호가 들어간 키는 경로로 적지 못한다.
- `rows.fields` 의 경로는 목록 항목 하나를 뿌리로 읽는다.
- 실행 때 읽는 규칙은 [응답 경로](CLE-SOP-TOOL-STEPS.md#응답-경로)에 있다.

### 소유자 확인 (`owner`)

`access: owner` 계약이 대상의 소유자를 확인하는 방법이다. 소유자가 다를 때의 결과와 대조 규칙은 [소유권](CLE-SOP-TOOL-OWNER.md#소유권)이 정한다.

| 방법 | 적는 것 | 쓰는 계약 |
| --- | --- | --- |
| 응답 경로 | `path`: 응답에서 소유자 ID 를 읽는 경로. `rows` 가 있으면 행 항목을 뿌리로 읽는다 | 읽기 계약 |
| 사전 조회 | `check`: 이 계약보다 먼저 부를 조회 계약 ID. `params`: 그 계약의 입력 필드 → 값 식 | 읽기 · 쓰기 계약. 쓰기 계약은 이 방법만 쓴다 |

- `access: owner` 계약에는 둘 가운데 하나가 있어야 한다. 쓰기 응답의 소유자는 상태를 바꾼 뒤에야 읽히므로 상태를 바꾸는 계약은 `check` 를 쓴다.
- 사전 조회 계약은 `type: read` 이고 자기 자신이 아니며 바인딩에 `owner.path` 가 있어야 한다. 그 바인딩에 다시 `owner.check` 가 있으면 안 된다. 사전 조회는 한 단계다.
- `check` 의 `params` 값 식에서 `$input` 은 주 계약의 입력 필드다. 부르는 순서는 [사전 조회](CLE-SOP-TOOL-OWNER.md#사전-조회)가 정한다.

### Cafe24 · MakeShop

- `operation` 은 서버 operation 메타데이터([Cafe24 메타데이터](CLE-C24-META) · [MakeShop 메타데이터](CLE-MKS-META))에 있는 ID 다.
- `params` 의 키는 그 operation 의 입력 필드 이름이다. 필수 입력과 경로 입력(`location: path`)은 늘 매핑한다. 경로 입력을 선택 계약 입력으로 매핑하면 값이 빠질 때 경로를 채우지 못하므로 승인 검증 오류다. 배열 · 객체 종류의 입력은 「배열 · 객체 입력」대로 적는다.
- Cafe24 바인딩은 1단계에 `access: owner` 계약 · `owner` · `$principal.userId` · 상태를 바꾸는 계약 · 부수효과가 있는 operation 을 모두 쓸 수 있다. 소유자를 확인하거나 `$principal.userId` 를 쓰는 바인딩은 실행 때 회원 ID 출처를 대조한다([회원 ID 출처 확인](CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)). 쓰기는 429 에 다시 보내지 않는다([Cafe24 쓰기 계약](CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)).
- MakeShop 바인딩은 1단계에 고객을 가리지 않는 읽기 계약에만 쓴다. `access: owner` 계약 · `owner` · `$principal.userId` · 상태를 바꾸는 계약 · 부수효과가 있는 operation 은 승인 검증 오류다([승인 검증 「바인딩 검사」](CLE-SOP-BOOK-CHECK.md#바인딩-검사)).
- operation 의 부수효과(`effect`)와 응답 필드 목록(`responseFields`)은 공통 실행 층이 준다([응답 필드 메타데이터](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#응답-필드-메타데이터)). 응답 필드 목록은 Cafe24 에만 있고 MakeShop 은 1단계에 없다. 목록이 없거나 경로가 목록에 없으면 승인 검증은 경고만 낸다.

### HTTP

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

### 예시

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

### 바인딩을 계약 안에 둔다

결정일: 2026-12-03

- 계약과 그 구현을 함께 승인해야 승인 검증이 출력 매핑과 계약 규격을 견준다.
- 연결은 노드가 고르므로 바인딩에는 서비스 유형과 operation 만 남는다. 계약 하나에 바인딩 하나면 충분하다.
- 기각: 바인딩을 연결마다 두는 안. 절차집이 연결에 묶여 워크스페이스마다 복제해야 한다.

### 값 식은 두 가지만 둔다

결정일: 2026-12-03

- 입력 매핑을 `$input` · `$principal.userId` · 리터럴로 좁히면 승인 검증이 모든 참조를 정적으로 확인하고 다른 고객 ID 를 넣는 매핑도 쉽게 찾는다.
- 기각: 템플릿 식이나 조건식을 허용하는 안. 값 가공은 필요한 값 단계에서 하고 바인딩은 옮기기만 한다.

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

### 배열 · 객체 입력을 JSON 값으로 적는다

결정일: 2026-12-04

처음에는 값 식이 단일 값만 만들어 배열 · 객체 종류 입력을 매핑하지 못했다. 첫 적용 대상을 Cafe24 쇼핑몰로 바꾸면서 템플릿이 Cafe24 요청 operation 을 부르게 되어 이 제한을 풀었다.

- Cafe24 반품 · 취소 · 교환 요청 operation 은 품목 목록 `items` 를 배열로 받는다.
- HTTP `params.body` 와 같은 규칙이라 값 식을 푸는 풀이기 하나로 두 바인딩을 처리한다.
- 잎 값만 값 식이라 승인 검증이 모든 참조를 정적으로 확인하는 성질은 그대로다.
- 기각: 품목 없이 주문 전체로 요청하는 안. `items` 를 뺐을 때의 동작이 Cafe24 문서에 없다.
- 기각: 품목 목록 전용 값 식을 새로 만드는 안. 값 식 종류가 늘고 HTTP 본문과 규칙이 갈린다.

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
