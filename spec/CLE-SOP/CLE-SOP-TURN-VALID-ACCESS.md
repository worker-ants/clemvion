---
id: "CLE-SOP-TURN-VALID-ACCESS"
title: "SOP 턴 처리 — 권한 경계와 LLM 에 넘기는 데이터"
type: "design"
version: 2
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-TURN-VALID"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-TURN", "CLE-SOP-TURN-VALID"]
area: "CLE-SOP"
content_hash: "8c5a00f8bebb76ed8c7d21a9cfb52c4fe3e4f20793cd2d44a4a4d991b8f3c746"
read_as: "approved_fallback"
task: "CLE-T-C1GEEQ"
source_paths: []
mirror_sha256: "e56b3e99550a91c26c6470fa3637535ec89de89a625d33d4b192159379ce083a"
etag: "sha256-d3d7b0ea702ca81027436ef8ba508d36a0539c04d5e9c3953847ba97fbac3892"
---
## 개요

[SOP 턴 처리](CLE-SOP-TURN.md)가 고객 식별(principal)에 따라 무엇을 할 수 있는지와 LLM 에 어떤 데이터를 넘기는지를 정한다. 값에 붙은 이름을 어디에 쓰는지도 여기 있다. 상위 문서는 [값 출처와 검증](CLE-SOP-TURN-VALID.md)이고 맡는 요구사항은 그 문서의 [하위 문서](CLE-SOP-TURN-VALID.md#하위-문서) 절에 있다.

다른 문서가 맡는 것은 아래와 같다.

- 서명 검증과 트리거 출력의 `identity`: [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md)
- 소유권 대조(`owner { path | check }`)와 역할: [역할 · 소유권 · 에러 분류](CLE-SOP-TOOL-OWNER.md)
- 값 이름과 내부용 표시의 정의 형식: [절차집 — 정의 형식](CLE-SOP-BOOK-SCHEMA.md)

## principal

- principal 은 트리거가 준 고객 식별에서만 온다. [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md)이 `verified=true` 로 준 `userId` 만 principal 이 된다.
- 엔진이 검증된 실행 입력 최상위의 `identity` 로 principal 을 만들어 노드 핸들러 맥락의 `principal` 필드로 넘긴다. 노드는 턴마다 그 값을 턴 맥락에 넣고 `$trigger` 나 트리거 데이터(triggerData)를 직접 읽지 않는다([표현식 변수 「Rationale」](../CLE-WF/CLE-WF-EXPR-VARS.md#rationale)). runner 는 체크포인트 상태에서 principal 을 찾지 않는다.
- principal 에는 회원 ID 출처(`source`)도 실린다. 도구 실행기가 Cafe24 소유자 확인에서 출처 대조에만 쓴다([회원 ID 출처 확인](CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)).
- 발화 · LLM 출력 · 확인 카드 응답 · 선택지 응답으로 principal 을 정하거나 바꾸지 않는다. 「저는 m_1029 회원이에요」는 principal 이 아니라 그냥 발화다.

## principal 이 없을 때

- 검증된 고객 식별이 없으면 principal 이 없다. 공개 도구만 쓴다.
- 공개가 아닌 도구(소유자 확인 · 역할이 필요한 도구)를 쓰는 절차는 조건이 거짓인 후보로 다룬다. 고객이 그 절차를 고르면 거절한다. 절차집의 거절 설명에 로그인 안내를 적어 둘 수 있다.
- 대안이 없으면 `unavailable` 로 처리를 넘긴다([요청 건과 절차 진행](CLE-SOP-TURN-CASE.md)).
- 도구 계약의 접근 범위(공개 · 소유자 · 역할) 표기는 [절차집](CLE-SOP-BOOK.md)이 정한다.

## 참조값 확인

- 고객이 말한 참조값(`user` 출처의 식별자)은 그 값을 쓰는 action 전에 principal 범위 조회로 확인한다. 절차집은 그 조회를 획득 순서의 조회 단계로 적는다. 확인한 값은 `api` 출처로 올린다.
- 조회가 `not_found` 면 대상이 없는 경우와 남의 것인 경우를 가리지 않는다. 응답은 그 값으로는 찾을 수 없었다고만 쓴다. 응답 작성 재료에 넘기는 거절된 값은 [응답 작성과 안내 문서 검색 「응답 작성」](CLE-SOP-TURN-LLM-REPLY.md#응답-작성)이 정한다.
- 소유권 대조 자체는 실행기가 한다. runner 는 결과의 `errorClass` 만 본다.

`api` 값에는 두 가지가 있다. 조회 응답에서 읽은 값과 고객이 말한 값을 조회로 확인한 값이다. runner 는 둘을 `readFromResponse` 표시로 가른다.

| 값 | 출처 | `readFromResponse` |
| --- | --- | --- |
| 획득 순서의 조회 단계가 응답 경로에서 읽은 값. 목록에서 고른 행의 값도 같다 | `api` | `true` |
| 고객이 말한 값을 조회로 확인해 올린 값 | `api` | 없음 |
| action 의 출력에서 온 값(`outputs` · `outcomeCheck.outputs`) | `previous-output` | 없음 |
| 확인 카드에서 고객이 고친 값 | `user` | 없음 |

- 표시는 요청 건 값과 보류 action 값에 저장하고 도구 호출의 `args` 까지 싣는다([호출 인터페이스](CLE-SOP-TOOL-IFACE.md#호출-인터페이스)). 노드 출력 · 추적 · LLM 입력에는 싣지 않는다.
- 쓰는 곳은 [이메일의 받는 주소](CLE-SOP-TOOL-SERVICE-MSG.md#받는-주소) 검사 하나다. 다른 규칙은 출처만 본다.
- 표시가 생기기 전에 저장된 대화의 값에는 표시가 없다. 대화는 이어지고 그 값을 받는 주소로는 쓰지 못한다.

## LLM 에 넘기는 데이터

- 응답 작성에는 요청 건마다 그 요청 건의 값과 그 턴에 그 요청 건이 받은 도구 결과만 묶어 넘긴다. 다른 요청 건의 값이나 앞 턴의 도구 결과는 넘기지 않는다.
- 도구 계약 출력에서 내부용으로 표시한 필드(`internal`)는 LLM 입력과 목록 카드 후보에서 뺀다.
- 내부용 필드에서 읽은 값에는 내부용 표시가 붙는다. 그런 필드를 읽는 필요 값이면 [기본값](CLE-SOP-BOOK-CHECK-DEFINITION.md#내부용-필드를-읽는-값의-기본값)에도 붙는다.
- 내부용 값은 LLM 입력에 넣지 않는다. 응답 작성 재료 · 작성 단계의 재료 · 카드 요약 재료 · 의도 부합 검증 입력이 모두 LLM 입력이다.
- 목록에서 고른 내부용 값은 그 LLM 입력에서 값 자리에 고른 행(필드 이름과 값)을 넣는다. 고른 행이 없거나 이을 값이 하나도 없으면 빼기만 한다. 응답 작성 재료의 거절 항목에 싣는 조건 값에는 넣지 않는다. 같은 요청 건 값에 이미 들어 있다.
- 내부용 값은 값 획득 추적(`acquire`)의 값과 고객에게 보이는 [확인 카드](CLE-SOP-TURN-HITL-CARD.md#내용)에 넣지 않는다. 보류 action 에는 남기고 실행은 그 값으로 한다. 실행 인자를 싣는 `tool_call` · `handoff` 추적에는 내부용 값도 싣는다([추적 이벤트](CLE-SOP-EVAL-TRACE.md)).
- 실행기 결과의 `owner` · `calls` 는 추적에만 쓴다. LLM 입력과 응답 작성 재료에 넣지 않는다([SOP 도구 실행기](CLE-SOP-TOOL.md)).
- 시스템 식별자(요청 건 ID · 보류 action ID · 내부 키)는 값에 표시를 붙여 두고 LLM 입력을 만드는 한 곳에서 뺀다. LLM 이 시스템 식별자를 값으로 되돌려 주는 길을 막는다. 고객이 스스로 적은 코드는 시스템 식별자도 내부용 값도 아니다.

## 값 이름

절차집이 값에 이름을 붙였으면([정의 형식 「값 이름」](CLE-SOP-BOOK-SCHEMA.md#값-이름-labels)) LLM 입력과 고객 화면에는 값 대신 이름을 쓴다. 이름이 없는 값은 값을 그대로 쓴다.

| 자리 | 쓰는 것 |
| --- | --- |
| 분류 후보 | 후보 ID 는 값, 문구는 이름 |
| 추출의 선택지 | 값과 이름. 이름으로 답해도 값으로 바꿔 받는다 |
| 목록에서 고르기의 후보 행, 고른 행 | 이름 |
| 의미 검증 · 의도 부합 검증 · 작성 단계 · 카드 요약의 재료 | 이름 |
| 응답 작성 재료(값 · 도구 결과 · 질문 · 거절 · 확인하지 못한 값) | 이름 |
| 확인 카드의 값과 항목 줄 | 이름 |
| 조건식 · 도구 입력 · 보류 action · 되묻기 상태(`asking`) · 노드 출력의 요청 건 값 · 처리 넘김 · 추적 | 값 |

- 요청 건 값의 이름은 지금 절차에서 이름이 같은 필요 값의 `labels` 에서 찾는다. 지금 절차에 그 필요 값이 없으면 절차집 순서로 그 값이 있는 첫 절차에서 찾는다.
- 어느 절차의 필요 값도 아니면 그 값을 저장하는 출력 매핑(`outputs` · `outcomeCheck.outputs`)의 계약 출력 필드에서 찾는다.
- 조회 응답과 출력 매핑 값은 계약 필드의 이름으로 바꾼다. 값이 응답 전체나 목록이면 그 안의 필드마다 바꾼다.
- 보여 준 행과 같은 행을 찾을 때([목록에서 고르기](CLE-SOP-TURN-VALID.md#목록에서-고르기))는 이름으로 바꾸기 전의 행을 견준다.

## 구현 위치

- `codebase/backend/src/modules/sop/runner/sop-value-names.ts` 값 이름 찾기와 이름 → 값 바꾸기
- `codebase/backend/src/modules/sop/runner/sop-candidates.ts` `procedureAccess`(principal 이 없을 때 고를 수 있는 절차)
- `codebase/backend/src/modules/sop/runner/sop-values.ts` `llmCaseValue` · `llmActionParams` · `visibleReferencedValues`(LLM 에 넘기는 데이터), `callArgs`(`readFromResponse` 를 도구 호출에 싣기) · `tracedArgs`(추적에서 빼기)
- `codebase/backend/src/modules/sop/runner/sop-acquire.ts` 조회 응답에서 읽은 값에 `readFromResponse` 붙이기

## Rationale

### 없는 것과 남의 것을 같은 답으로 한다

결정일: 2026-12-03

- 실행기도 소유권이 맞지 않는 대상을 `not_found` 로 돌려준다. runner 는 이 두 경우를 가를 정보를 받지 않는다.
- 기각: 「다른 회원의 주문입니다」처럼 이유를 밝히는 안. 고객이 남의 주문번호가 있는지 알아낼 수 있다.

### principal 은 턴 맥락으로만 받는다

결정일: 2026-12-03

- principal 은 서버가 검증한 값이어야 한다. 체크포인트에 넣으면 상태 형식이 바뀌거나 재처리될 때 검증을 거치지 않은 값이 끼어들 여지가 생긴다.
- 엔진이 검증된 `identity` 로 만든 값만 턴 맥락으로 넘기면 검증 경로가 하나로 남고 고객이 보낸 원문이 principal 로 들어갈 길이 없다. 핸들러가 트리거 데이터를 읽지 않는 원칙에서 엔진이 따로 넘기는 예외다.
- 기각: 첫 턴의 principal 을 상태에 저장해 다음 턴부터 쓰는 안.
- 기각: 노드 핸들러가 트리거 데이터에서 `identity` 를 직접 읽는 안. 위 원칙이 깨지고 검증하지 않은 필드를 읽을 길이 열린다.
- 2026-12-17: 엔진은 추적용 `identity` 도 같은 길로 넘긴다. 그 값은 추적에만 싣고 principal 을 만들거나 바꾸지 않는다([표현식 변수](../CLE-WF/CLE-WF-EXPR-VARS.md#sop-노드의-identity-도-엔진이-넘긴다)).

### 조회 입력의 principal 값은 `userId` 하나다

결정일: 2026-12-03

- 고객 식별이 서버에 넘기는 검증된 값은 `userId` 하나다. 다른 속성을 조회 입력에 열면 검증하지 않은 값이 도구 입력으로 들어갈 길이 생긴다.
- 기각: principal 의 모든 속성을 조회 입력에 쓰게 하는 안. 고객 식별이 검증된 속성을 더 주면 그때 넓힌다.
- 2026-12-04: principal 에 회원 ID 출처(`source`)가 더해졌다. 실행기의 출처 대조에만 쓰고 조회 입력에는 열지 않는다. 조회할 회원을 고르는 값이 아니고 그 회원 ID 가 어느 쇼핑몰 것인지 나타내는 값이라서다.

### 응답에서 읽은 값과 확인만 된 값을 가른다

결정일: 2026-12-25

- 이메일의 받는 주소는 쇼핑몰이 저장해 둔 값이어야 한다. 고객이 적은 주소도 조회가 성공하면 `api` 가 되므로 출처만으로는 가를 수 없다(NERV Task `CLE-T-C1GEEQ`).
- 기각: 확인한 값을 다른 출처로 두는 안. 출처 태그를 보는 규칙이 여럿이라 이메일과 상관없는 action 의 동작까지 바뀐다.
- 추적에 싣지 않는 까닭은 `acquire` 추적으로 가를 수 있어서다. 응답에서 읽은 값은 `acquire` 에 출처 `api` 로 남고 고객이 말한 값은 `user` 로 남는다.
- 기각: 확인만 된 값에 표시를 붙이는 안. 표시를 빠뜨리면 보내는 쪽으로 틀린다.

### 값 이름은 내보낼 때만 쓴다

결정일: 2026-12-19

요청 건에는 값을 저장하고 LLM 입력과 고객 화면을 만들 때 이름으로 바꾼다(NERV Task `CLE-T-X2K23B`).

- 조건식과 도구 입력은 외부 서비스의 값으로 동작한다. 이름을 저장하면 쓰는 곳마다 값으로 되돌려야 한다.
- 다음 노드와 담당자에게 가는 출력의 값 모양도 그대로 남는다.
- 고른 행(`pickedRow`)만 이름으로 바꿔 남긴다. 화면과 LLM 입력에만 쓰고 도구 입력에는 쓰지 않는다. 상태에는 그 행을 읽은 계약이 남지 않아서 나중에는 이름을 찾을 수 없다. 승인 버전이 바뀌어도 고객이 고를 때 본 이름이 그대로 남는다.
- 기각: 값과 이름을 함께 요청 건 상태에 저장하는 안. 승인 버전이 바뀌면 옛 이름이 남는다. 상태에서 읽을 때 절차집에서 찾으면 늘 지금 버전의 이름이다.
