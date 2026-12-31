---
id: "CLE-SOP-BOOK-CHECK-DEFINITION"
title: "절차집 승인 검증 — 정의 검사"
type: "design"
version: 10
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-BOOK-CHECK"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-BOOK", "CLE-SOP-BOOK-CHECK"]
area: "CLE-SOP"
content_hash: "ba3c0a1d79daed4f9db5be1468bf64513e12a81a7befec78b129666cc88b53a1"
read_as: "approved_fallback"
task: "CLE-T-46Z95R"
source_paths: []
mirror_sha256: "0cb9c18b83bd1b80b819d368a4dd67c10d8f3f15fbe6f60fe946aff60f8989d7"
etag: "sha256-28c8d9a953d401185e64ba791ac804b7b3345fd6dd1766db90edd0d966fc99bb"
---
## 개요

[절차집 승인 검증](CLE-SOP-BOOK-CHECK.md)의 하위 문서다. 정의 검사의 오류 · 경고 코드와 agent-demo 와 다른 점을 정한다. 이 문서에는 요구사항 번호가 없다. 맡는 범위는 부모 문서의 [하위 문서](CLE-SOP-BOOK-CHECK.md#하위-문서) 절에 있다.

- 언제 도는지, 입력과 범위, 결과 형식은 부모 문서에 있다. 「오류」 · 「경고」는 [결과 형식](CLE-SOP-BOOK-CHECK.md#결과-형식)의 수준 이름이다.
- 바인딩은 부모 문서의 [바인딩 검사](CLE-SOP-BOOK-CHECK.md#바인딩-검사)가 본다.
- 검사 대상 필드의 뜻은 [정의 형식](CLE-SOP-BOOK-SCHEMA.md)에 있다.
- [내부용 필드를 읽는 값의 기본값](#내부용-필드를-읽는-값의-기본값)은 검사하지 않고 실행할 때 처리한다. 그 규칙도 여기서 정한다.
- `ask-internal-identifier` 를 내지 않는 경우는 [목록에서 고르는 값](#목록에서-고르는-값)에 있다.

## 오류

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
| `search-source-misplaced` | 계약 | `returns: data` 계약에 [`source`](CLE-SOP-BOOK-SCHEMA.md#안내-문서-검색-계약의-출처-source)가 있다 |
| `search-source-restricted` | 계약 | `source: knowledge_base` 계약의 `access` 가 `public` 이 아니거나 `requiredRoles` 가 비어 있지 않다. 지식 저장소의 문서는 역할로 거르지 않아서 적은 제한이 지켜지지 않는다. 이 계약에는 `missing-owner` · `missing-roles` 를 함께 내지 않는다 |
| `escalate-not-stricter` | 절차 | `escalateTo.level` 이 지금 수준보다 높지 않다 |
| `unknown-param-source` | 절차 | `action.params` · 조회 단계 `params` · `outcomeCheck.params` 의 값이 필요한 값 이름도 `$principal.userId` 도 아니다 |
| `unknown-tool-field` | 절차 | `params` 키가 계약 입력에 없다 |
| `unknown-idempotency-field` | 절차 | `idempotencyKey` 항목이 필요한 값에 없다 |
| `acquire-not-read` | 절차 | 조회 단계의 계약이 `read` 가 아니다 |
| `select-not-owner` | 절차 | 목록에서 고르는 조회 단계의 계약이 `access: owner` 가 아니다 |
| `enum-without-values` | 절차 | `kind: enum` 인데 `values` 가 없다 |
| `label-without-value` | 절차 | `kind: enum` 인 필요한 값의 `labels` 에 `values` 에 없는 값이 있다 |
| `ambiguous-value-label` | 절차 | `kind: enum` 인 필요한 값에서 한 선택지의 이름이 다른 선택지의 값이나 이름과 같다 |
| `strict-with-llm-acquire` | 절차 | `grounding: strict` 값에 `classify` · `compose` 단계가 있다 |
| `strict-default` | 절차 | `grounding: strict` 값에 `default` 단계가 있다 |
| `unreadable-default` | 절차 | `default` 단계가 쓸 기본값을 그 값의 종류로 읽을 수 없다([읽을 수 없는 기본값](#읽을-수-없는-기본값)) |
| `outcome-check-on-read` | 절차 | `read` action 에 `outcomeCheck` 가 있다 |
| `outcome-check-not-read` | 절차 | `outcomeCheck.toolId` 가 `read` 계약이 아니다 |
| `bad-outcome-condition` | 절차 | `outcomeCheck.succeeded` 의 문법이 틀렸다 |

## 경고

| 코드 | 대상 | 걸리는 것 |
| --- | --- | --- |
| `guide-long` | 안내 문서 | 본문이 2,000자를 넘는다. 문서 하나가 검색 한 단위라 길면 검색이 흐려진다 |
| `guide-boundary-tag` | 안내 문서 | 제목 · 본문에 LLM 입력의 데이터 경계 태그 이름이 있다. 전달할 때 표시용 문자로 바뀐다 |
| `output-unspecified` | 계약 | `returns: data` 인데 `output` 과 `rows` 가 모두 없다 |
| `unknown-role` | 계약 · 안내 문서 | `requiredRoles` · `acl.roles` 에 [역할](CLE-SOP-TOOL-OWNER.md#역할) 표에 없는 이름이 있다. 그 이름은 어떤 principal 과도 맞지 않는다 |
| `ask-internal-identifier` | 절차 | 내부용 필드를 [읽는 값](#내부용-필드를-읽는-값의-기본값)을 고객에게 묻는다. [목록에서만 고르는 값](#목록에서-고르는-값)은 뺀다 |
| `condition-unknown-field` | 절차 | 조건이 읽는 항목이 필요한 값 · 앞 절차 출력 · 클래스 속성 어디에도 없다. `var` · `has` · `hasSource` 의 첫 인자와 `missing` 의 모든 인자를 항목으로 읽는다. 숫자로 적은 이름도 글자로 바꿔 본다. principal 변수는 뺀다 |
| `escalate-unknown-field` | 절차 | `escalateTo.when` 이 읽는 항목이 필요한 값 · 앞 절차 출력에 없다. 항목은 `condition-unknown-field` 와 같게 읽는다. 값이 없으면 늘 올라간다 |
| `compose-unknown-source` | 절차 | `compose.from` 항목이 `conversation` 도 아니고 `collected.` 를 뗀 이름이 필요한 값 · 앞 절차 출력에도 없다. 그 항목은 재료에서 빠진다 |
| `compose-conversation-shadows-need` | 절차 | `compose.from` 에 `conversation` 을 적었는데 이름이 `conversation` 인 필요한 값이나 앞 절차 출력이 있다. 그 항목은 대화 기록으로 읽혀 그 값이 재료에 들어가지 않는다. 값을 재료로 쓰려면 `collected.conversation` 으로 적는다([필요한 값](CLE-SOP-BOOK-SCHEMA.md#필요한-값-needs)). 그 값 자신의 작성 재료에 적은 `conversation` 은 대화 기록으로 보고 걸지 않는다 |
| `unfillable-need` | 절차 | 필수 값인데 `ask` 앞에 추출 · 조회 · 작성 · 값 있는 분류 · 값 있는 기본값 단계가 없고 앞 절차 출력도 없다 |
| `unreachable-procedure` | 절차 | 시작 절차가 아니고 어느 절차의 `next` · `failure.onBusiness` 에도 없다. 상속용 절차는 빼고 본다 |
| `concept-to-non-entry` | 간선 | 개념에서 시작할 수 없는 절차로 가는 탐색 관계다 |
| `concept-untraversable` | 인스턴스 | 개념이 탐색하지 않는 관계로만 절차에 이어진다 |
| `concept-without-procedure` | 인스턴스 | 개념에서 관계로 닿는 절차가 없다 |
| `terminal-before-next` | 절차 | 다음 절차가 있는데 종료 조건이 실행에 성공하면 늘 참이다 |
| `terminal-unfillable-field` | 절차 | 종료 조건이 읽는 항목을 채울 곳이 절차집에 없다([종료 조건이 읽는 값](#종료-조건이-읽는-값)). 조건은 늘 그 값이 없는 것으로 본다 |
| `missing-unavailable` | 절차 | `condition` 이 있는데 `unavailable` 이 없다. 상속용 절차는 빼고 본다 |

「앞 절차 출력」은 앞선 절차의 action 이 남기는 `outputs` 와 `outcomeCheck.outputs` 의 이름이다. `next` 를 여러 번 거쳐 이어진 절차까지 본다. action 이 없는 절차의 `outputs` 는 실행할 때 값이 되지 않으므로 세지 않는다.

## 읽을 수 없는 기본값

획득 순서에 `default` 단계가 있고 `default` 값이 있으면 runner 의 [스키마 계층](CLE-SOP-TURN-VALID-CHECK.md#3계층-검증)과 같은 함수로 그 값을 읽어 본다. 읽지 못하면 `unreadable-default` 오류다. 실행할 때도 같은 함수가 그 값을 버리므로 기본값이 쓰이는 일이 없다.

| 종류 | 읽지 못하는 값 |
| --- | --- |
| `string` · `text` | 빈 글, 글도 수도 아닌 값 |
| `number` | 수가 아니고 [수 표기](CLE-SOP-TURN-VALID-CHECK.md#수-표기)로도 읽지 못하는 값 |
| `boolean` | 참 · 거짓이 아니고 글 `true` · `false` 도 아닌 값 |
| `enum` | `values` 에 없는 값 |

- 설명 문장은 빈 값, 종류에 맞지 않는 값, 선택지에 없는 값의 셋이고 `params.reason` 이 `empty` · `type` · `enum` 이다.
- 이미 다른 오류가 있는 값에는 겹쳐 내지 않는다. `strict-default` 는 단계를 빼야 하고 `enum-without-values` 는 선택지부터 적어야 한다.
- 초안 저장은 막지 않는다. 이미 승인한 버전은 다시 검사하지 않으므로 그 버전의 실행은 그대로다.

## 내부용 필드를 읽는 값의 기본값

내부용 필드(`internal: true`)를 읽는 필요한 값에 `default` 를 적어도 그 이유로 막거나 경고하지 않는다. 실행할 때 runner 가 그 기본값에 내부용 표시를 붙인다.

- 아래 자리 가운데 한 곳에서라도 내부용 필드를 읽으면 내부용 필드를 읽는 값이다. 요청 건의 값은 이름으로 이어지므로 절차집 전체에서 이름으로 모은다.
  - 조회 단계. 목록에서 고르면(`select: true`) `pick` 이 가리키는 행 필드(`rows`)를 보고 아니면 `path` 가 가리키는 출력 필드(`output`)를 본다.
  - 절차의 `outputs` 와 `outcomeCheck.outputs` 가 가리키는 출력 필드
- 표시가 붙은 기본값은 다른 내부용 값과 같게 다룬다([LLM 에 넘기는 데이터](CLE-SOP-TURN-VALID.md#llm-에-넘기는-데이터)). 고른 행이 없으므로 LLM 입력 · 확인 카드 · 값 획득 추적에서 빠진다. 보류 action 에는 남고 실행은 그 값으로 한다. 출처는 `default` 그대로다.
- 카드에 없는 값이므로 수정 응답의 `changes` 로도 바꾸지 않는다.
- 도구가 거절한 기본값은 다른 기본값과 같게 버리고 그 턴에 다시 채우지 않는다([값 획득](CLE-SOP-TURN-VALID.md#값-획득-4단계)).
- 고객의 말에서 얻은 값(추출 · 분류)과 작성한 글에는 붙이지 않는다.
- 이 규칙을 넣기 전에 저장한 대화의 기본값에는 표시가 없다. 그 값은 채울 때의 규칙대로 실린다. 상태 형식 버전(`sopStateVersion`)은 올리지 않는다.
- `ask-internal-identifier` 도 같은 함수로 내부용 필드를 읽는 값을 가린다.

## 목록에서 고르는 값

「목록에서만 고르는 값」은 `ask` 앞에 [목록에서 고르는](CLE-SOP-TURN-VALID.md#목록에서-고르기) 조회 단계(`select: true`)가 있고 아래 세 경우에 들지 않는 값이다. 되물을 때 보이는 필드만 담은 목록 카드를 붙이고 고객에게 코드를 적으라고 하지 않으므로 `ask-internal-identifier` 를 내지 않는다.

runner 는 `ask` 뒤의 단계를 실행하지 않으므로 `ask` 앞에 적은 단계만 본다. 앞 단계를 가리는 함수는 하나이고 runner 도 그것을 쓴다. 목록에서 고르는 조회 단계가 있어도 아래 세 경우에는 경고를 낸다.

- 목록에서 고르는 조회 단계가 `ask` 뒤에만 있다. 그 단계가 실행되지 않아 목록 카드 없이 묻는다.
- `ask` 앞에 `extract` 가 있다. 고객이 글로 적은 코드가 그대로 값이 되고 내부용 표시 없이 확인 카드에 실린다. `extract` 를 빼면 목록에서 고른 값만 받는다.
- `ask` 앞에 목록에서 고르지 않는 조회 단계도 있고 그 단계가 내부용 필드를 읽는다. 목록 단계는 이미 있으므로 「조회 단계로 채우라」고 하지 않고 어느 조회 단계 때문인지 계약 ID 로 알린다(`params.tools`).

한 값에는 문장 하나만 낸다. 위에서부터 처음 맞는 문장이다.

| 차례 | `ask` 앞의 단계 | `params.reason` |
| --- | --- | --- |
| 1 | 목록에서 고르는 조회 단계가 없다 | `identifier` |
| 2 | 목록에서 고르지 않는 조회 단계가 내부용 필드를 읽는다 | `list-and-lookup` |
| 3 | `extract` 가 있다 | `list-or-utterance` |

절차마다 본다. 같은 이름의 값을 다른 절차가 목록 없이 물으면 그 절차에는 낸다.

이 값이 [답할 수 없는 값](CLE-SOP-TURN-VALID.md#답할-수-없는-값)의 조건을 만족하면 runner 는 묻지 않는다. 조회 입력이 남아 있는데 고를 행이 없고 고객이 적은 코드도 값이 되지 않는 경우다. 다른 값도 물을 것이 없으면 사람에게 넘긴다.

## 종료 조건이 읽는 값

`terminal` 이 읽는 항목을 아래 가운데 어느 것도 채우지 않으면 `terminal-unfillable-field` 를 낸다. 요청 건의 값은 이름으로 다음 절차까지 이어지므로 절차집 전체에서 이름으로 모은다.

- 획득 순서의 `ask` 앞에 추출 · 조회 · 작성 · 값 있는 분류 · 값 있는 기본값 단계가 있는 필요한 값. `ask` 가 없으면 모든 단계를 본다
- action 이 있는 절차의 `outputs` 와 `outcomeCheck.outputs`

항목은 `condition-unknown-field` 와 같게 읽는다. 클래스 속성은 요청 건의 값이 되지 않으므로 세지 않는다. 다음 절차가 없는 절차에도 낸다.

## agent-demo 와 다른 점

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
| 없음 | `search-source-misplaced` · `search-source-restricted` | 계약의 `source` 가 새 필드다 |
| 없음 | `guide-embedding-too-long` | 안내 문서 임베딩을 승인 때 계산한다 |
| 없음 | `compose-unknown-source` · `compose-conversation-shadows-need` | 작성 재료 이름의 꼴을 정의 형식이 정한다 |
| `ask-internal-identifier`(내부용 필드를 읽는 값에 `ask` 가 있으면 낸다) | `ask-internal-identifier`([목록에서만 고르는 값](#목록에서-고르는-값)에는 내지 않는다) | 목록 카드를 붙이는 `ask` 는 코드를 묻지 않는다([근거](#목록에서만-고르는-값에는-식별자-경고를-내지-않는다)) |
| 없음 | `label-without-value` · `ambiguous-value-label` | 값 이름(`labels`)이 새 필드다 |
| 없음 | `unreadable-default` | 실행할 때마다 버려지는 기본값을 승인에서 막는다 |
| 없음 | `terminal-unfillable-field` | [가져오기](CLE-SOP-BOOK-SCHEMA.md#가져오기)가 검색 action 을 빼면 그 결과를 읽던 종료 조건이 남는다 |

`identifier` 는 요청 건 잠금의 식별자 종류를 정한다([요청 건과 절차 진행](CLE-SOP-TURN-CASE.md#잠금)). 두 클래스가 같은 이름을 쓰면 잠금 키의 종류가 정해지지 않는다.

`idempotencyKey` 는 도구 실행기의 대상 키가 된다([실행 키와 대상 키](CLE-SOP-TOOL-CALL.md#실행-키와-대상-키)). 같은 action 의 재시도는 실행 키가 두 번 보내지 않게 막는다. `retry-without-idempotency` 는 다시 시도하는 쓰기에 대상 잠금도 걸게 하려고 agent-demo 그대로 둔다.

## 구현 위치

- `codebase/backend/src/modules/sop/book/procedure-book-check-{definitions,procedures,graph,compiled,context}.ts` 정의 검사
- `codebase/backend/src/modules/sop/book/procedure-book-internal-fields.ts` `needNamesReadingInternalField`(내부용 필드를 읽는 값의 이름 모으기. 정의 검사와 runner 가 함께 쓴다)
- `codebase/backend/src/modules/sop/book/procedure-book-acquire-steps.ts` `stepsBeforeAsk`(`ask` 앞의 획득 단계. 정의 검사와 runner 가 함께 쓴다)
- `codebase/backend/src/modules/sop/book/procedure-book-need-value.ts` `checkNeedSchema`(값을 종류로 읽는 스키마 계층. 정의 검사와 runner 가 함께 쓴다)

## Rationale

### agent-demo 검사를 모두 옮기고 코드 이름만 바꾼다

결정일: 2026-12-03

- agent-demo 의 검사는 agent-demo 골든셋을 만들며 실제로 걸린 정의 실수에서 나왔다. 하나라도 빼면 그 실수가 승인을 지나 runner 에서 드러난다.
- 코드 이름은 필드 이름 대응표(`procedures` · `guides`)와 용어(개념)에 맞춰 바꿨다. 화면에 보이는 코드가 정의의 필드 이름과 다르면 운영자가 어디를 고칠지 헷갈린다.
- `search-without-tool` 은 이름을 그대로 두고 조건만 바꿨다. 검색을 선언했는데 부를 검색 계약이 없다는 뜻은 같고 그 계약을 적는 자리가 action 에서 `guides.search.toolId` 로 옮겨 갔다.
- `search-undeclared` 경고는 `search-tool-misplaced` 오류로 바꿨다(아래 「안내 문서 검색 계약은 `guides.search` 에서만 부른다」).
- `ask-internal-identifier` 는 조건을 좁혔다(아래 「목록에서만 고르는 값에는 식별자 경고를 내지 않는다」).
- 기각: agent-demo 코드 이름을 그대로 두는 안. 「model」 「knowledge」 가 clemvion 의 다른 기능 이름으로 읽힌다.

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

### 작성 재료 예약어가 값을 가리면 경고한다

결정일: 2026-12-14

`compose.from` 항목 `conversation` 은 대화 기록이다([필요한 값](CLE-SOP-BOOK-SCHEMA.md#필요한-값-needs)). 예약어를 정하기 전 실행기는 이 항목을 요청 건 값 이름으로 찾았다. 그래서 이름이 `conversation` 인 값을 `conversation` 으로 적은 정의는 이제 그 값이 재료에서 조용히 빠진다(NERV Task `CLE-T-JGYZER`).

- 경고로 둔다. 작성 단계는 대화 기록을 늘 받으므로 실행은 되고 재료 하나가 빠질 뿐이다. 오류로 막으면 지금 승인되는 절차집이 새 버전을 만드는 승인에서 막힌다.
- 앞 절차 출력도 본다. 앞 절차 출력은 요청 건 값으로 남아서 `collected.conversation` 으로 적으면 그 값이 재료에 들어간다.
- 그 값 자신의 작성 재료에 적은 `conversation` 은 걸지 않는다. 만드는 중인 값을 자기 재료로 쓸 일은 없어서 대화 기록을 뜻한다고 본다.
- `compose-unknown-source` 와 코드를 나눈다. 그 경고는 항목에 맞는 값이 없는 경우이고 이 경고는 항목이 대화 기록으로 읽히는 경우라 고칠 방법이 다르다.
- 기각: 같은 이름의 값이 있으면 실행기가 `conversation` 을 그 값으로 읽는 안. 같은 정의가 값이 있느냐에 따라 다르게 읽히고 정의 형식이 정한 예약어([필요한 값](CLE-SOP-BOOK-SCHEMA.md#필요한-값-needs))와 어긋난다.

### 값 이름은 이름으로 값을 찾을 수 있어야 한다

결정일: 2026-12-19

필요한 값의 이름([값 이름](CLE-SOP-BOOK-SCHEMA.md#값-이름-labels))은 고객이 카드에서 고친 이름을 값으로 되돌릴 때도 쓴다([카드 응답](CLE-SOP-TURN-HITL.md#카드-응답)). 이름이 겹치면 어느 값인지 정할 수 없어서 오류로 막는다.

- `values` 에 없는 값의 이름은 선택지를 빠뜨렸거나 값을 잘못 적었다는 뜻이다. 그대로 승인하면 고객이 그 선택지를 고를 수 없거나 코드가 그대로 보인다. 그래서 실행에 영향이 없을 때 경고로 두는 `compose-unknown-source` 와 다르게 오류로 막는다. 새 필드라서 이미 저장한 정의는 걸리지 않는다.
- 이름이 없거나 일부만 있는 선택지는 걸지 않는다. 값이 이미 사람이 읽을 글인 선택지에는 이름이 필요 없다.
- `kind: string` 인 값과 계약 출력 필드는 보지 않는다. 이름으로 값을 되찾는 일이 없다.
- 기각: 경고로 두는 안. 겹친 이름으로 고친 값이 고객이 고른 것과 다른 값으로 실행될 수 있다.

### 내부용 필드를 읽는 값의 기본값은 막지 않고 표시를 붙인다

결정일: 2026-12-24

이전에는 조회나 출력 매핑으로 얻은 값에만 내부용 표시를 붙였다. 그래서 내부용 필드를 읽는 값에 적은 기본값은 확인 카드와 LLM 입력에 그대로 실렸다(NERV Task `CLE-T-P0SDY6`). [LLM 연산](CLE-SOP-TURN-LLM.md#rationale)의 근거에 적힌 「기본값에는 내부용 표시가 붙지 않아서」는 이 결정 전의 동작이다.

- 내부용 값을 고객 화면과 LLM 입력에서 빼고 보류 action 에만 남기는 규칙이 이미 있다. 기본값에 표시를 붙이면 자리마다 새 규칙을 더하지 않아도 된다.
- 승인 검증 결과가 바뀌지 않는다. 이미 저장하거나 승인한 절차집을 고치지 않아도 된다. 그런 기본값이 있는 절차집은 이 규칙을 넣은 뒤 새로 채우는 기본값부터 카드와 LLM 입력에서 빠지고 실행 인자는 그대로다.
- 템플릿 `cafe24-cs-standard` 와 골든 절차집에는 그런 기본값이 없어서 동작이 바뀌지 않는다.
- 대가: 고객은 카드에서 그 기본값이 쓰이는지 볼 수 없다. 목록에서 고르지 않은 다른 내부용 값과 같다([고른 행 표시](CLE-SOP-TURN-HITL.md#고른-행-표시)). 이전에는 카드에서 이 기본값을 고칠 수 있었는데 이제 고칠 수 없다. 카드에 없는 값을 `changes` 로 덮으면 고객이 보지 못한 입력이 바뀌고 내부용 표시도 사라진다.
- 이 규칙은 실행할 때의 동작이지만 기본값을 승인 검증에서 막지 않는 결정과 한 벌이라 이 문서에 둔다. [값 출처와 검증](CLE-SOP-TURN-VALID.md)과 [확인 카드](CLE-SOP-TURN-HITL.md)는 여기를 가리킨다.
- 기각: 승인 검증 오류로 막는 안. 지금 승인되는 절차집이 새 버전을 만드는 승인에서 막힌다. 이미 승인한 버전은 다시 검사하지 않으므로 새 버전을 승인하기 전까지 값이 계속 실린다.
- 기각: 경고만 더하는 안. 경고는 승인을 막지 않아서 값이 계속 실린다. 표시를 붙이면 실행에 문제가 없으므로 알릴 것도 없다.
- 기각: 그대로 두는 안. 도구 계약이 시스템 식별자로 표시한 값은 LLM 입력과 확인 카드에 싣지 않는다는 요구사항([값 출처와 검증](CLE-SOP-TURN.md#값-출처와-검증))을 이 경로에서 지키지 못한다.

### 읽을 수 없는 기본값은 승인에서 막는다

결정일: 2026-12-25

NERV Task `CLE-T-ZKD91P` 다. 숫자 값에 `1e3` 처럼 [수 표기](CLE-SOP-TURN-VALID-CHECK.md#수-표기)에 없는 글을 기본값으로 적어도 승인됐고 실행할 때마다 스키마 계층에서 버려졌다. 실행 기록을 열어 보기 전에는 알 수 없었다.

- 늘 버려지는 값이라 저자의 실수다. 고객의 말에 따라 달라지는 일이 아니어서 승인할 때 확실히 알 수 있다.
- 종류만 보고 가를 수 있는 값에 한한다. 쇼핑몰 조회가 거절하는 기본값은 정의만으로 알 수 없어 그대로 실행 중에 처리한다.
- 판정은 runner 의 함수를 그대로 부른다. 규칙을 따로 두면 승인은 됐는데 실행에서 버려지는 값이 다시 생긴다. 그래서 숫자 말고 다른 종류도 함께 본다.
- 위의 [내부용 필드를 읽는 값의 기본값](#내부용-필드를-읽는-값의-기본값은-막지-않고-표시를-붙인다)과 [작성 재료 예약어](#작성-재료-예약어가-값을-가리면-경고한다)는 막지 않기로 했다. 그 둘은 실행이 되고 값도 쓰인다. 이 기본값은 쓰이는 일이 없다.
- 대가: 이런 기본값이 있는 절차집은 새 버전을 만드는 승인에서 막힌다. 초안과 임베딩 설정이 그대로면 승인을 요청해도 검증 없이 기존 버전을 돌려준다([승인](CLE-SOP-BOOK.md#승인)). 기본값을 고치거나 `default` 단계를 빼면 된다. 템플릿 `cafe24-cs-standard` 와 골든 절차집에는 이런 기본값이 없다.
- `ask` 뒤에 적은 `default` 단계도 막는다. runner 가 지금은 실행하지 않지만 획득 순서만 바꿔도 쓰이는 값이다. 읽을 수 없는 값은 어느 자리에 적어도 저자의 실수다.
- `default` 단계가 없으면 보지 않는다. 기본값이 쓰일 자리가 없어서 읽을 수 있는지가 실행을 바꾸지 않는다.
- 기각: 경고로 두는 안. 경고는 승인을 막지 않아서 버려지는 기본값이 계속 실행에 올라간다.
- 기각: 초안 저장부터 막는 안. 고치는 중인 정의를 저장하지 못한다.

### 목록에서만 고르는 값에는 식별자 경고를 내지 않는다

결정일: 2026-12-24

내부용 필드를 읽는 값인지는 정의 검사와 runner 가 함수 하나로 판정한다. 그 값을 목록에서만 고르면 `ask-internal-identifier` 를 내지 않는다. 고객이 글로 적은 코드를 받거나(`extract`) 목록에서 고르지 않는 내부용 조회 단계가 함께 있으면 낸다(NERV Task `CLE-T-0AHGNH`).

- 이전에는 기준이 둘이었다. 조회 단계에 `path` 와 `pick` 을 함께 적은 목록 고르기는 경고가 나오지 않는데 기본값에는 내부용 표시가 붙었다.
- 기준만 맞추면 바르게 쓴 정의에 고칠 수 없는 경고가 붙는다. 템플릿 `cafe24-cs-standard` 의 `품목코드` 가 그렇다. 목록에서 고르는 값의 `ask` 는 목록 카드를 보여 주는 단계라 뺄 수 없다.
- `extract` 가 있으면 고객이 적은 코드가 목록과 맞는지 보지 않고 값이 된다. 가짜 LLM 으로 목록을 보여 준 때와 목록이 빈 때를 확인했다(2026-12-24).
- `ask` 뒤에 적은 단계는 실행되지 않으므로 세지 않는다.
- `ask` 가 없는 값은 고객에게 묻지 않으므로 `extract` 가 있어도 경고하지 않는다.
- `ask` 와 `extract` 가 함께 있는 값은 경고로만 알린다. 고객이 직접 적은 글이라 확인 카드와 LLM 입력에 실려도 고객에게 새로 드러나는 값이 없다. 운영자는 획득 순서에서 `extract` 를 빼서 고칠 수 있다. 고객이 적지 않은 기본값에는 표시를 붙인다(위 「내부용 필드를 읽는 값의 기본값은 막지 않고 표시를 붙인다」).
- 기각: 목록에서 고르는 값에 늘 경고하는 안. 위 둘째 이유로 받지 않는다.
- 기각: 목록에서 고르는 값에 경고를 아예 내지 않는 안. 위 셋째 이유로 받지 않는다.
- 기각: 획득 순서 전체를 보는 안(이 문서의 버전 5 규칙). 실행되지 않는 목록 고르기를 세면 코드를 글로 묻는 정의를 놓친다. 실행되지 않는 `extract` 를 세면 고칠 것이 없는 정의에 경고가 붙는다.

### 채워지지 않는 값을 읽는 종료 조건은 경고한다

결정일: 2027-01-01

agent-demo 절차집을 가져오면 빠진 검색 action 의 결과를 읽던 `terminal` 이 남는다. 다음 절차가 있으면 끝나야 할 요청 건이 끝나지 않는데 승인 검증은 알리지 않았다(NERV Task `CLE-T-FDNPX0`).

- 모든 초안에서 본다. 손으로 쓴 정의에서 이름을 잘못 적어도 결과가 같다.
- 경고로 둔다. 실행은 되고 다음 절차가 없으면 결과도 같다. 오류로 막으면 지금 승인되는 절차집이 새 버전을 만드는 승인에서 막힌다.
- 다음 절차가 없어도 낸다. 나중에 다음 절차를 더하면 그때부터 요청 건이 끝나지 않는다.
- `ask` 뒤에 적은 단계는 실행되지 않으므로 세지 않는다. 같은 이유로 `unfillable-need` 도 `ask` 앞만 본다. 확인 카드는 이미 있는 값만 보여 주므로 `action.params` 도 채울 곳으로 세지 않는다.
- 대가: 다른 절차가 같은 이름을 채우면 이 절차에서 채우지 못해도 알리지 않는다. `outputs` 의 경로가 계약의 출력에 없는 것도 보지 않는다.
- 템플릿 `cafe24-cs-standard` 와 골든 절차집에는 걸리는 조건이 없다. 가져온 agent-demo 절차집에서는 `model.product.ask` 하나만 걸린다(2027-01-01 확인).
- `outputs` 에는 같은 경고를 두지 않는다. 읽는 곳이 없으면 실행이 바뀌지 않는다. 읽는 곳이 있으면 그 조건이나 작성 재료 쪽에서 알린다. 그러려고 앞 절차 출력에서 action 이 없는 절차의 `outputs` 를 뺐다.
- 기각: 그 절차의 필요한 값과 앞 절차 출력만 보는 안. 앞 절차에서 얻은 필요한 값도 요청 건에 남는데 그 값을 읽는 맞는 조건에 경고가 붙는다.
- 기각: 가져온 초안에서만 보는 안. 초안에는 가져온 것인지 남지 않고 손으로 쓴 정의의 같은 실수를 놓친다.
