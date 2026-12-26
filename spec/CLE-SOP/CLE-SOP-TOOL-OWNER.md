---
id: "CLE-SOP-TOOL-OWNER"
title: "SOP 도구 실행기 — 역할 · 소유권 · 에러 분류"
type: "design"
version: 14
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-TOOL"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-TOOL"]
area: "CLE-SOP"
content_hash: "5bfb97a569a626f91e5a3cf665c89ec3c329118e35f6e60854023f3b9c0b65d6"
read_as: "approved_fallback"
task: "CLE-T-H04HYM"
source_paths: []
mirror_sha256: "34032bed361cb29649b9a7efd18bc7eca38f731935ff339a9b098f85ac3243ab"
etag: "sha256-de43f0a2e804e683f63b5546a3c09bea1bccd6476f339c3c6b89852c2cbb8b0e"
---
## 개요

[SOP 도구 실행기](CLE-SOP-TOOL.md#실행-7단계)의 2단계(역할 · 소유권)와 7단계(에러 분류)를 정한다. 이 문서가 맡는 요구사항은 부모 문서의 [하위 문서](CLE-SOP-TOOL.md#하위-문서) 절에 있다.

실행기는 외부 API 를 연결의 서버 자격 증명으로 부른다. 그래서 외부 API 는 지금 대화하는 고객이 누구인지 모른다. 1단계 첫 대상인 Cafe24 쇼핑몰의 API 도 같다. 주문번호만 맞으면 어느 회원의 주문이든 돌려주고 취소 · 반품 요청도 받는다. 그래서 「이 고객의 주문인가」는 실행기가 확인한다.

principal 을 만드는 규칙은 [값 출처와 검증](CLE-SOP-TURN-VALID.md#principal)이, 바인딩의 `owner` 형식은 [정의 형식](CLE-SOP-BOOK-SCHEMA.md#소유자-확인-owner)이 정한다. 1단계의 principal 은 HMAC 으로 서명한 고객 식별에서만 나온다([웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md)). Cafe24 쇼핑몰에서는 그 쇼핑몰에 설치된 서드파티 Cafe24 앱의 서버가 로그인한 회원의 `member_id` 에 서명한다. principal 의 `source` 에는 그 회원 ID 가 어느 Cafe24 쇼핑몰의 것인지 실린다.

## 2단계 순서

2단계는 아래 순서로 한다. 앞에서 걸리면 뒤를 하지 않고 외부 호출도 없다.

1. principal 필요 확인. 계약이 `access: owner` 이거나 바인딩이 `$principal.userId` 를 쓰는데 principal 이 없으면 `not_found` 다.
2. 회원 ID 출처 확인. Cafe24 바인딩이 소유자를 확인하거나 `$principal.userId` 를 쓰는데 principal 의 출처가 연결 맵의 Cafe24 쇼핑몰 ID 와 맞지 않거나 그 쇼핑몰 ID 가 없으면 `auth`(`SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH`)다([회원 ID 출처 확인](#회원-id-출처-확인)).
3. 역할 확인. 계약의 `requiredRoles` 와 principal 역할이 겹치지 않으면 `auth`(`SOP_TOOL_ROLE_DENIED`)다.
4. 쓸 수 없는 조합 확인. 아래 [쓸 수 없는 조합](#쓸-수-없는-조합)에 걸리면 `auth`(`SOP_TOOL_BINDING_INVALID`)다.
5. 바인딩에 `owner.check` 가 있으면 [사전 조회](#사전-조회)를 부른다. 조회 계약이 Cafe24 바인딩이면 그 조회 계약도 자기 2단계에서 출처를 확인한 뒤에 보낸다.

principal 필요 확인을 역할 확인보다 먼저 한다. principal 이 없는 고객이 `access: owner` 계약을 부르면 역할도 없어서 역할 확인에 걸린다. 그 결과가 `auth` 면 runner 가 바로 처리를 넘긴다. 고객 응답은 없는 대상과 같아야 하므로 `not_found` 가 먼저다. 같은 까닭으로 출처 확인도 principal 필요 확인 뒤에 한다.

## 역할

| 역할 | 붙는 principal |
| --- | --- |
| `customer` | 1단계 범위에서는 모든 principal 에 붙는다 |
| `agent` | 상담원. 1단계 운영 실행기에는 이 역할을 붙이는 길이 없다. 골든셋 재생의 픽스처 도구만 붙인다 |

- 실행기 입력의 principal 에는 역할이 없다. 역할은 실행기가 이 표대로 붙인다. [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md)은 역할을 싣지 않는다.
- runner 도 절차에 들어갈 때 역할을 본다. 역할 표를 따로 두지 않고 실행기 포트(`ToolPort`)의 `principalRoles(principal)` 로 받는다. 골든셋 재생에서는 픽스처 도구가 돌려준다([픽스처 역할](CLE-SOP-EVAL-GOLDEN.md#픽스처-역할)).
- principal 이 없으면 역할도 없다.
- `requiredRoles` 가 없거나 비었으면 역할을 보지 않는다. 값이 여럿이면 하나만 겹쳐도 된다.
- 표에 없는 역할 이름은 어느 principal 과도 겹치지 않는다. 그런 역할만 적은 계약은 늘 `auth` 다.
- `access: role` 계약은 `requiredRoles` 가 있어야 뜻이 있다. principal 이 없으면 역할 확인에서 `auth` 다.
- [안내 문서](CLE-SOP-BOOK-SCHEMA.md#안내-문서-guides)의 `acl.roles` 도 같은 역할 이름을 쓴다([안내 문서 검색](CLE-SOP-TOOL-SERVICE.md#안내-문서-검색)). 지식 저장소에서 찾은 문서는 역할로 거르지 않는다([고객에게 보이는 범위](CLE-SOP-TOOL-SERVICE-KB.md#고객에게-보이는-범위)).

## 소유권

### 확인 방법

| 바인딩 `owner` | 확인하는 때 | `owner.method` |
| --- | --- | --- |
| `{ path }` | 주 호출의 응답을 받은 뒤 6단계에서 | `path` |
| `{ check, params }` | 주 호출 전에 2단계에서 | `check` |
| 없음 | 확인하지 않는다 | null |

- 결과의 `owner.required` 는 계약이 `access: owner` 인가다.
- `owner.result` 는 `matched` · `mismatched` · `no_principal` · null 가운데 하나다. principal 필요 확인에 걸렸으면 `no_principal` 이다. 확인하지 않았거나 대조하기 전에 끝났으면 null 이다.
- `access: owner` 가 아닌 계약에 `owner` 가 있어도 적힌 대로 확인한다. 쓰기 계약의 `owner.path` 는 [쓸 수 없는 조합](#쓸-수-없는-조합)이다.
- 1단계 첫 대상의 소유자 도구는 Cafe24 바인딩으로 만든다. 주문 조회 · 목록은 `owner.path` 로, 품목 · 배송 조회와 쓰기는 주문 조회 계약을 가리키는 `owner.check` 로 확인한다([Cafe24 소유자 도구](CLE-SOP-TOOL-SERVICE.md#cafe24-소유자-도구)). 운영자가 자기 API 를 [HTTP 바인딩](CLE-SOP-TOOL-SERVICE-HTTP.md#http-바인딩)으로 붙일 때도 같은 방법을 쓴다.

### 회원 ID 대조

`owner.path` 로 읽은 값을 principal 의 `userId` 와 견준다. Cafe24 쇼핑몰에서 `userId` 는 서드파티 Cafe24 앱 서버가 서명한 회원의 `member_id` 다.

| 읽은 값 | 처리 |
| --- | --- |
| 문자열 | 그대로 견준다 |
| 정수 | 10진 문자열로 바꿔 견준다 |
| 없음 · null · 빈 문자열 · 소수 · 불리언 · 객체 · 배열 | 불일치 |

- 같다는 것은 글자가 모두 같다는 뜻이다. 문자열 값은 정규화하지 않는다. 앞뒤 공백 · 대소문자 · 유니코드 정규화 · 앞자리 0 을 맞추지 않는다.
- 정수를 10진 문자열로 바꾸는 것은 JSON 숫자로 온 회원 번호를 글자로 읽는 규칙이다. 문자열 값을 고치는 정규화가 아니다. 정수가 아닌 숫자는 바꾸지 않고 불일치로 본다. 절댓값이 2^53 − 1 을 넘는 정수도 불일치다. JSON 을 읽을 때 자릿수를 잃어 다른 회원 ID 와 같아질 수 있다.
- 회원 ID 의 대소문자나 공백이 다르게 오는 서비스가 있으면 그 서비스를 부르는 바인딩이 고칠 일이다. 대조를 느슨하게 하면 비슷한 ID 의 다른 회원이 맞게 된다.
- `userId` 가 빈 문자열인 principal 은 principal 이 없는 것으로 본다.

### 회원 ID 출처 확인

서명한 회원 ID 는 그 쇼핑몰 안에서만 뜻이 있다. 그래서 Cafe24 바인딩은 principal 의 회원 ID 가 노드가 고른 Cafe24 연결의 쇼핑몰에서 왔는지 먼저 확인한다.

- 대상은 Cafe24 바인딩이 소유자를 확인하거나(`owner.path` · `owner.check`) 값 식 `$principal.userId` 를 쓰는 호출이다. 둘 다 없는 Cafe24 읽기 호출은 연결의 쇼핑몰 ID 를 보지 않는다.
- 2단계에서 principal 필요 확인 바로 다음에 한다. 외부 호출보다 먼저다.
- principal 의 `source` 는 웹채팅 고객 식별 `identity.source` 의 값 그대로다. `{ service: 'cafe24', mallId }` 이거나 null 이다. 값을 채우는 규칙은 [회원 ID 출처](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md#회원-id-출처)가 정한다.
- 연결의 쇼핑몰 ID 는 실행기 입력 `connections.cafe24.mallId` 다([입력](CLE-SOP-TOOL-IFACE.md#입력)). 노드가 매 턴 연결 맵을 만들 때 연결 행의 평문 `mall_id` 열 값을 넣는다([SOP 에이전트 노드 — 실행](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md)).
- 실행기는 이 값만 보고 `acquire` 를 부르지 않는다. 그래서 연결을 얻지 않는 dry-run 에서도 같은 확인을 한다.

| 경우 | 결과 |
| --- | --- |
| principal `source` 가 null | `auth`(`SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH`) |
| `source.service` 가 `cafe24` 가 아니다 | 같음 |
| 연결 맵의 Cafe24 연결에 `mallId` 가 없다 | 같음. 대조할 수 없어서 막는다 |
| `source.mallId` 가 `connections.cafe24.mallId` 와 다르다 | 같음 |
| 두 값이 같다 | 다음 확인으로 간다 |

- 걸리면 외부 호출이 없다. 두 쇼핑몰 ID 는 문자열 그대로 견준다.
- 연결 맵에 Cafe24 연결이 없으면 이 확인에 닿기 전에 [계약과 연결 찾기](CLE-SOP-TOOL-STEPS.md#1단계-계약과-연결-찾기)에서 `auth`(`SOP_TOOL_NO_CONNECTION`)로 끝난다.
- 연결에 `mallId` 가 비는 것은 연결 행의 `mall_id` 열이 비었을 때다(만료로 비었거나 옛 행). 이때 막는 규칙(fail closed)의 정본은 이 문서다.
- 연결 ID 로 견주지 않고 쇼핑몰 ID 로 견준다. 같은 쇼핑몰에 연결이 둘일 수 있다.
- 사전 조회의 조회 계약이 Cafe24 바인딩이면 그 조회 계약도 같은 확인을 한다. 주 계약이 HTTP 바인딩이어도 Cafe24 조회를 보내기 전에 걸린다.
- HTTP · MCP · 워크플로우 바인딩은 출처를 확인하지 않는다. MakeShop 바인딩은 소유자 확인과 `$principal.userId` 를 쓸 수 없다([쓸 수 없는 조합](#쓸-수-없는-조합)).
- `not_found` 로 답하지 않는다. 출처가 맞지 않는 것은 고객 잘못이 아니라 설정 잘못이다. 고객에게 「주문이 없다」고 답하면 안 된다. `auth` 면 runner 가 바로 처리를 넘기고 운영자는 코드로 원인을 본다.
- 노드를 저장할 때도 웹채팅 트리거의 회원 ID 출처가 없거나 다른 연결을 가리키면 그래프 경고가 나온다([그래프 경고](../CLE-NODE-AI/CLE-NODE-SOP-CONFIG.md#그래프-경고)). 경고는 저장 · 실행을 막지 않는다. 실행 때는 이 확인이 막는다.
- 실행기 코드 `SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH` 와 그래프 경고 `sop_agent:member-source-mismatch`([그래프 경고](../CLE-NODE-AI/CLE-NODE-SOP-CONFIG.md#그래프-경고))는 같은 어긋남을 실행 때와 편집 때 본다. 코드는 principal 의 출처를 보고 경고는 트리거의 회원 ID 출처 설정을 본다. 그래서 이름이 다르다.

### 소유자 값과 서명한 회원 ID

principal `userId` 는 HMAC 서명에 넣은 회원 ID 다. 응답의 소유자 값과 `$principal.userId` 는 그대로의 문자열 일치로 견주고 정규화하지 않는다. 그래서 응답의 소유자 값은 서명한 회원 ID 와 글자까지 같은 문자열이어야 한다.

- Cafe24 는 서드파티 앱 서버가 Cafe24 `member_id` 로 서명한다. 주문 조회의 `order.member_id` 와 주문 목록 행의 `member_id` 는 서명한 `userId` 와 같은 체계로 본다. 첫 쇼핑몰을 연결하기 전에는 실측하지 않은 가정이다.
- 서드파티 앱이 `member_id` 가 아닌 값(회원 번호 등)을 서명하면 본인 주문도 불일치다. 고객에게는 주문이 없다고 답하게 된다. 남의 주문은 다른 회원의 `member_id` 가 서명한 값과 글자까지 같을 때만 보인다.
- 서명에는 `Kim01` 을, 응답에는 `kim01` 을 쓰는 것처럼 대소문자나 공백만 달라도 불일치다.
- HTTP 바인딩으로 붙인 API 와 MCP 서버, 바인딩한 워크플로우는 그쪽이 두 값을 맞춘다. 같은 회원 ID 를 서명과 주문 응답에 함께 쓰거나 응답에 서명용 회원 ID 필드를 더한다. 절차집 작성자는 그 필드를 `owner.path` 로 가리킨다.
- 승인 검사는 그 경로가 응답에 있는지만 본다. 값이 서명과 같은 체계인지는 첫 쇼핑몰 연결 때 실제 호출로 확인한다.

### 단건 응답

바인딩에 `rows` 가 없으면 응답 하나가 대상 하나다. `owner.path` 가 맞지 않으면 응답을 버리고 `not_found` 다. 계약 출력은 만들지 않는다.

### 목록의 소유권

바인딩에 `rows` 가 있으면 `owner.path` 는 행 항목을 뿌리로 읽는다.

- 맞지 않는 행만 빼고 나머지를 돌려준다. 뺀 행 수는 `droppedRows` 다.
- 모든 행이 빠져도 `not_found` 가 아니다. 빈 목록을 돌려준다.
- 한 행이라도 뺐으면 `owner.result` 는 `mismatched` 다. 결과는 성공이다.
- 회원으로 거른 목록 요청이라도 `owner.path` 를 함께 두면 서비스가 거르기를 빠뜨렸을 때 남의 행이 나가지 않는다.

### 사전 조회

`owner.check` 는 주 호출 전에 조회 계약을 불러 대상이 principal 의 것인지 확인한다. 쓰기 계약은 이 방법만 쓴다. 쓰기는 응답을 받은 뒤 대조하면 이미 늦기 때문이다.

1. `owner.check.params` 의 값 식을 주 계약 인자로 풀어 조회 계약의 인자를 만든다([값 식](CLE-SOP-TOOL-STEPS.md#값-식)).
2. 인자의 출처는 `$input.<필드>` 면 그 주 계약 인자의 출처를 그대로 쓴다. `$principal.userId` 와 리터럴로 만든 인자는 참조 필드 출처 검사를 하지 않는다. 대화에서 온 값이 아니기 때문이다.
3. 조회 계약을 같은 principal · 연결 맵 · dry-run 여부 · 신호로 부른다. 실행 키는 넘기지 않는다.
4. 조회 계약은 자기 7단계를 모두 거친다. 자기 출처 확인과 `owner.path` 대조도 한다.
5. 조회 결과에 따라 주 호출을 이어 가거나 끝낸다.

| 조회 결과 | 주 계약 결과 |
| --- | --- |
| 성공이고 `owner.result` 가 `matched` | 주 계약의 3단계로 간다. 조회 출력은 버린다 |
| 성공이지만 `owner.result` 가 `matched` 가 아니다(목록 조회에서 행을 뺐거나 빈 목록) | `not_found` |
| `not_found` | `not_found`. 없는 주문과 남의 주문이 갈리지 않는다 |
| dry-run 에서 모의 응답으로 대신했다(MCP · 워크플로우 조회) | 주 호출도 모의 응답으로 대신할 호출이면 이어 간다. 실제로 나갈 읽기 호출이면 `not_found` |
| 그 밖의 실패 | 조회 결과의 분류와 코드를 그대로 돌려준다 |

- 조회의 외부 호출은 주 계약 결과의 `calls` 에 `purpose: owner_check` 로 들어간다. 조회의 출력은 결과에 싣지 않는다.
- 조회 계약의 결과가 `unavailable` 이면 주 계약도 `unavailable` 이다. 아직 호출 기록을 만들지 않았으므로 runner 가 같은 실행 키로 다시 불러도 된다.
- 깊이는 한 단계다. 조회 계약이 다시 `owner.check` 를 쓰면 `auth`(`SOP_TOOL_BINDING_INVALID`)다.
- 조회 계약은 읽기 계약이라서 dry-run 에서도 실제로 보낸다. MCP 조회와 워크플로우 조회만 모의 응답으로 대신한다([MCP](CLE-SOP-TOOL-SERVICE-MCP.md#dry-run), [워크플로우](CLE-SOP-TOOL-SERVICE-WF.md#dry-run)). 이때 `owner.result` 는 null 이다. 확인하지 못한 채 실제 응답을 돌려주지 않도록 주 호출이 나가는 경우는 막는다.
- 조회 계약은 목록 계약(`rows`)이어도 된다. 행이 하나 이상이고 뺀 행이 없을 때만 `matched` 다([목록의 소유권](#목록의-소유권)).

### 쓸 수 없는 조합

승인 검사가 먼저 거르는 조합도 있다. 실행기는 실행 때 다시 확인하고 걸리면 외부 호출 없이 `auth`(`SOP_TOOL_BINDING_INVALID`)다.

| 조합 | 까닭 |
| --- | --- |
| `access: owner` 인데 바인딩에 `owner` 가 없다 | 소유자를 확인할 길이 없다 |
| 쓰기 계약의 바인딩이 `owner.path` 를 쓴다. `access` 는 보지 않는다 | 대조하기 전에 상태가 이미 바뀐다 |
| `owner.check` 의 조회 계약이 없거나 자기 자신이거나 읽기가 아니거나 `owner.path` 가 없다 | 사전 조회가 소유자를 확인하지 못한다 |
| 읽기 계약의 바인딩이 이메일 · 웹훅이다 | 두 바인딩은 늘 부수효과가 있다([이메일 · 웹훅 바인딩](CLE-SOP-TOOL-SERVICE-MSG.md)) |
| MakeShop 바인딩이 `access: owner` 계약에 쓰이거나 `owner` · `$principal.userId` 를 쓴다(1단계 범위) | 서버가 검증할 수 있는 MakeShop 회원 확인 경로가 없다 |
| MakeShop 바인딩이 쓰기 계약에 쓰이거나 실행 층 `describe` 의 `effect` 가 쓰기인 operation 을 가리킨다(1단계 범위) | MakeShop 클라이언트가 429 에 쓰기도 다시 보낸다. 호출 기록 밖의 재전송이다([1단계 범위](CLE-SOP-TOOL-SERVICE.md#1단계-범위)) |

- 끝의 두 줄 때문에 MakeShop 바인딩은 1단계에서 상품 · 배송 정책 조회처럼 소유자 확인이 필요 없는 읽기 계약에만 쓴다.
- Cafe24 바인딩은 1단계에서 소유자 확인과 쓰기 계약에 쓸 수 있다. 소유자 확인에는 [회원 ID 출처 확인](#회원-id-출처-확인)이 붙고 쓰기는 429 에 다시 보내지 않는다([Cafe24 소유자 도구](CLE-SOP-TOOL-SERVICE.md#cafe24-소유자-도구), [Cafe24 쓰기 계약](CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)).
- HTTP 쓰기 계약의 `owner.check` 가 MakeShop 조회 계약을 가리키면 소유자 금지 줄에 걸린다. 조회 계약의 `owner` 가 금지이기 때문이다. Cafe24 조회 계약을 가리키면 그 조회 계약이 자기 2단계에서 출처를 확인한다.
- MakeShop 쓰기 계약과 소유자 도구는 [2단계에서 다룰 것](CLE-SOP-TOOL-SERVICE.md#2단계에서-다룰-것)에 있다.

### 비회원 주문

- 쇼핑몰에 로그인하지 않은 고객에게는 HMAC 고객 식별이 없다. principal 이 없으므로 `access: owner` 계약은 `not_found` 다.
- 응답이 비회원 주문의 소유자 값을 비워 돌려주면 위 대조 표에서 불일치다. 그래서 회원으로 식별된 고객도 비회원 주문은 `not_found` 다.
- Cafe24 비회원 주문(`member_type` 3)에는 `member_id` 가 없어서 대조가 늘 불일치다. 그래서 `not_found` 다([Cafe24 소유자 도구](CLE-SOP-TOOL-SERVICE.md#cafe24-소유자-도구)).
- 비회원 주문을 주문자 확인 같은 다른 방법으로 받는 일은 [영역 문서의 범위 밖](CLE-SOP.md#범위-밖)이다.

### 없는 대상과 남의 대상

`not_found` 는 아래 다섯을 가르지 않는다.

- 서비스가 404 를 돌려줬다.
- 소유자가 맞지 않았다.
- principal 이 없었다.
- `owner.path` 가 있는 MCP 조회에 도구가 `isError` 로 답했다. 없는 대상을 이렇게 알리는 서버가 많다.
- `owner.path` 가 있는 워크플로우 조회에서 자식 실행이 실패나 취소로 끝났다.

다섯 모두 코드는 `SOP_TOOL_NOT_FOUND`, 메시지는 같은 고정 문장이다. `sourceCode` 와 `retryAfterMs` 를 싣지 않는다. 차이는 `owner` 와 `calls` 에만 남는다. runner 는 이 둘을 LLM 입력과 고객 응답 재료에 넣지 않는다([LLM 에 넘기는 데이터](CLE-SOP-TURN-VALID.md#llm-에-넘기는-데이터)).

## 에러 분류

실패는 일곱 분류 가운데 하나와 실행기 코드로 돌려준다. 분류 기준은 [SOP 도구 실행기 — 에러 분류 기준](CLE-SOP-TOOL-OWNER-ERROR.md)이, 코드표는 아래 「실행기 코드」가 정한다.

### 분류 기준

일곱 분류의 뜻과 나누는 순서는 [분류 기준](CLE-SOP-TOOL-OWNER-ERROR.md#분류-기준)에 있다.

### 상태 코드가 있는 실패

404 는 `not_found`, 401 · 403 은 `auth`, 429 는 `unavailable`, 그 밖의 4xx 는 `rejected` 다. 읽기의 5xx 는 `unavailable`, 3xx 는 `rejected` 이고 쓰기의 5xx · 3xx 는 `unknown_outcome` 이다([상태 코드가 있는 실패](CLE-SOP-TOOL-OWNER-ERROR.md#상태-코드가-있는-실패)).

### 상태 코드가 없는 실패

상대가 거절했다고 알린 실패(`refused`)는 거절 종류로 나눈다. 그 밖에 요청을 보낸 쓰기는 `unknown_outcome` 이고 나머지는 코드로 나눈다([상태 코드가 없는 실패](CLE-SOP-TOOL-OWNER-ERROR.md#상태-코드가-없는-실패)).

### 실행기 코드

| 코드 | 분류 | 나는 때 |
| --- | --- | --- |
| `SOP_TOOL_NOT_FOUND` | `not_found` | 404, 소유자 불일치, principal 없음, 사전 조회의 `not_found`, `owner.path` 가 있는 읽기의 MCP `isError` 와 자식 실행의 실패 |
| `SOP_TOOL_INVALID_INPUT` | `invalid_input` | 입력 규격, 참조 필드 출처, operation 입력, HTTP 자리표시자 값, 이메일 받는 주소의 출처 · 형식과 빈 제목 · 본문, MCP 규격 사본과 맞지 않는 인자, 비었거나 형 변환에 실패한 워크플로우 파라미터, 검색 인자 |
| `SOP_TOOL_REJECTED` | `rejected` | 그 밖의 4xx, 읽기의 3xx, 메일 서버의 영구 거절, MCP 의 `-32601` · `-32602`, `owner.path` 가 없는 읽기의 `isError` |
| `SOP_TOOL_ALREADY_APPLIED` | `rejected` | Cafe24 클레임 생성 전 상태 확인에서 대상 품목이 이미 접수됨([클레임 상태 확인](CLE-SOP-TOOL-SERVICE.md#클레임-상태-확인)) |
| `SOP_TOOL_AUTH_FAILED` | `auth` | 401 · 403, 연결 얻기 실패, 구성 코드, 읽기와 보내지 않은 쓰기의 `HTTP_BLOCKED`, `HTTP_ORIGIN_MISMATCH`, `EMAIL_HOST_BLOCKED`, 메일 서버의 로그인 거절, `MCP_HTTPS_REQUIRED` · `MCP_HOST_BLOCKED` · `MCP_AUTH_FAILED` |
| `SOP_TOOL_SCOPE_MISSING` | `auth` | Cafe24 권한 범위 부족(1단계 범위). 연결 얻기에서 실행 층 `scopeStatus` 가 `missing` |
| `SOP_TOOL_ROLE_DENIED` | `auth` | 역할이 겹치지 않음 |
| `SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH` | `auth` | Cafe24 바인딩의 소유자 확인 · `$principal.userId` 에서 principal 출처가 없거나 연결의 쇼핑몰과 다름, 연결 맵의 `mallId` 가 없음([회원 ID 출처 확인](#회원-id-출처-확인)) |
| `SOP_TOOL_CONTRACT_NOT_FOUND` | `auth` | 승인 버전이나 계약이 없음 |
| `SOP_TOOL_NO_CONNECTION` | `auth` | 서비스 유형의 연결이 없음 |
| `SOP_TOOL_NO_WORKFLOW` | `auth` | 워크플로우 바인딩의 이름표에 고른 워크플로우가 없거나 워크스페이스에 없음. 턴을 시작할 때 걸리면 노드 코드 `SOP_WORKFLOW_MISSING` 이고 이 코드는 그 뒤에 도구를 부르다 걸린 경우다 |
| `SOP_TOOL_WORKFLOW_NOT_CALLABLE` | `auth` | 고른 워크플로우에 입력을 기다리는 노드가 있거나 재귀 깊이 한도를 넘음, 읽기의 자식 실행이 도중에 입력 대기를 냄 |
| `SOP_TOOL_BINDING_INVALID` | `auth` | 바인딩 에러, 쓸 수 없는 조합(1단계 MakeShop 의 소유자 확인 · 쓰기, 읽기 계약의 이메일 · 웹훅 포함), 없는 operation, MCP 서버에 없는 도구나 인자를 받지 않게 바뀐 도구, 바인딩과 이름이 맞지 않는 워크플로우 파라미터 |
| `SOP_TOOL_CALL_INVALID` | `auth` | 쓰기 계약에 실행 키가 없음 |
| `SOP_TOOL_SEARCH_NOT_CONFIGURED` | `auth` | 승인 버전에 안내 문서 임베딩이 없거나 그 임베딩 설정을 지금 쓸 수 없음. 지식 저장소에서 찾는 계약이면 노드가 저장소를 고르지 않았거나 그 저장소를 찾거나 검색할 수 없음 |
| `SOP_TOOL_UNAVAILABLE` | `unavailable` | 429, 읽기의 5xx, 읽기와 보내지 않은 쓰기의 상태 코드 없는 전송 실패, 메일 서버의 임시 거절, MCP 연결 · 목록 조회 실패와 끝난 세션, `owner.path` 가 없는 읽기에서 자식 실행의 실패 |
| `SOP_TOOL_TIMEOUT` | `unavailable` | 시한. 요청을 보낸 쓰기 주 호출은 빼고 |
| `SOP_TOOL_TARGET_BUSY` | `unavailable` | 대상 잠금 |
| `SOP_TOOL_LEDGER_UNAVAILABLE` | `unavailable` | 호출 기록을 쓰지 못함 |
| `SOP_TOOL_SEARCH_UNAVAILABLE` | `unavailable` | 검색어 임베딩을 만들지 못했거나 지식 저장소 검색이 실패함 |
| `SOP_TOOL_UNKNOWN_OUTCOME` | `unknown_outcome` | 쓰기의 5xx · 3xx, 요청을 보낸 뒤 상태 코드도 거절 표시도 없이 끝난 쓰기(보낸 뒤 시한과 MCP 의 `isError` 포함), 자식 실행을 만든 뒤 성공하지 못한 쓰기 |
| `SOP_TOOL_ALREADY_STARTED` | `unknown_outcome` | 같은 실행 키의 기록이 시작됨이나 결과 모름 |
| `SOP_TOOL_OUTPUT_MISMATCH` | `output_mismatch` | 출력 규격 불일치, HTTP 와 출력이 있는 웹훅의 JSON 아닌 응답, 크기 한도를 넘은 MCP 응답 |

- 메시지는 코드마다 정한 고정 문장이다. 외부 응답 본문 · 상대 메시지 · 인자 값을 넣지 않는다.
- `SOP_TOOL_AUTH_FAILED` 는 따로 이름을 둔 `auth` 코드에 들지 않는 `auth` 를 모두 받는다. 인증 실패(401 · 403)뿐 아니라 연결 · 자격 증명 · 구성 문제, 사설망 차단(`HTTP_BLOCKED` · `EMAIL_HOST_BLOCKED` · `MCP_HOST_BLOCKED`), origin 이탈(`HTTP_ORIGIN_MISMATCH`)도 이 코드다. 원인은 `sourceCode` 로 가른다.
- `sourceCode` 는 분류의 근거가 된 실행 층 코드다. 워크플로우 바인딩은 자식 실행의 `error.code` 다. 실행 층을 부르기 전에 끝난 실패, `not_found`, 권한 범위 부족처럼 실행기가 `acquire` 에서 낸 실패에는 없다.
- 카탈로그 등재는 [§6.27](../CLE-API/CLE-API-ERRCODES-SOP.md#627-sop-도구-실행기)이, 노드 출력과 화면 표기는 [SOP 노드](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#도구-실행기-코드)가 정한다.

## 하위 문서

| 문서 | 다루는 것 | 자세히 적는 요구사항 |
| --- | --- | --- |
| 이 문서 | 역할, 회원 ID 대조와 출처 확인, 사전 조회, 쓸 수 없는 조합, 없는 대상과 남의 대상, `SOP_TOOL_*` 코드표 | 역할, principal 없음, 소유자 확인, 출처 대조 |
| [에러 분류 기준](CLE-SOP-TOOL-OWNER-ERROR.md) | 분류 기준, 상태 코드 유무에 따른 분류, 코드 이름을 정한 결정 | 실패 분류, 쓰기의 결과 모름 |

요구사항 번호는 [SOP 도구 실행기 「하위 문서」](CLE-SOP-TOOL.md#하위-문서)에 있다.

## Rationale

### 남의 대상은 없는 대상처럼 답한다

결정일: 2026-12-03

- 남의 주문번호를 넣어 본 사람이 「있지만 당신 것이 아님」과 「없음」을 가를 수 있으면 남의 주문번호가 맞는지 확인하는 수단이 된다.
- 코드 · 메시지 · `sourceCode` 를 같게 둔다. 운영자가 원인을 볼 수 있도록 차이는 추적용 필드에만 남긴다.
- 기각: 소유자 불일치를 `auth` 로 돌려주는 안. runner 반응이 달라 고객에게 보이는 흐름이 갈린다.
- MCP 에는 404 가 없다. 없는 대상을 `isError` 로 알리는 서버에서 그것만 `rejected` 로 두면 있는 남의 대상(`not_found`)과 갈린다. 그래서 `owner.path` 가 있는 조회의 `isError` 도 `not_found` 다(2026-12-26). 까닭은 [MCP 바인딩 Rationale](CLE-SOP-TOOL-SERVICE-MCP.md#소유자를-확인하는-조회의-iserror-는-없는-대상과-같다)에 있다.

### 쓰기는 사전 조회로만 소유자를 확인한다

결정일: 2026-12-03

- 쓰기 응답에서 소유자를 대조하면 남의 주문에 반품이 이미 접수된 뒤다.
- 실행기는 쓰기 API 를 서버 자격 증명으로 부른다. 요청에 회원 필드가 없거나 있어도 상대가 대조한다는 보장이 없다. 그래서 서비스가 대신 막아 준다고 기대하지 않는다.
- 기각: 쓰기 응답의 `owner.path` 를 허용하고 불일치면 취소를 보내는 안. 취소도 실패할 수 있고 남의 주문에 흔적이 남는다.
- 기각: 쓰기 요청에 `$principal.userId` 를 실어 쇼핑몰이 대조하게 하는 것만으로 확인을 끝내는 안. 쇼핑몰이 그 값을 무시해도 실행기가 알 수 없다. `$principal.userId` 는 사전 조회와 함께 쓸 수 있다.
- 사전 조회가 성공해도 `owner.result` 가 `matched` 가 아니면 `not_found` 다(2026-12-10). 목록 조회는 남의 행을 빼고 성공하므로 성공만 보면 남의 대상에 쓰기를 보낼 수 있다.
- dry-run 에서 사전 조회가 모의 응답으로 끝나고 주 호출도 모의 응답이 될 때는 이어 간다(2026-12-26). `owner.result` 는 null 이다. 외부로 나가는 호출이 없어 남의 대상을 바꾸거나 읽을 수 없다. 주 호출이 실제로 나가면 전처럼 `not_found` 다.
- `access: owner` 가 아닌 쓰기 계약의 `owner.path` 도 막는다(2026-12-10). 적힌 `owner` 는 확인한다는 규칙만 있으면 쓰기를 보낸 뒤에 대조하게 된다. 남의 주문이면 쓰기가 이미 들어간 뒤에 `not_found` 로 답한다.

### 목록은 남의 행만 뺀다

결정일: 2026-12-03

- 회원으로 거른 목록에 남의 행이 섞이는 것은 서비스 쪽 잘못이다. 그 때문에 고객의 행까지 감출 까닭이 없다.
- 기각: 한 행이라도 맞지 않으면 목록 전체를 `not_found` 로 하는 안. 고객이 자기 주문 목록을 보지 못한다.

### 회원 ID 는 글자 그대로 견준다

결정일: 2026-12-03

- 소유권 확인은 느슨하면 다른 회원이 맞게 되는 쪽으로 틀린다. 엄격하면 본인이 막히는 쪽으로 틀린다. 뒤쪽이 덜 위험하다.
- Cafe24 쇼핑몰에서는 서드파티 앱 서버가 주문 응답과 같은 `member_id` 로 서명한다. 같은 회원 ID 체계라서 글자가 같다.
- 정수만 문자열로 바꾼다. 같은 회원 번호가 API 에 따라 JSON 숫자나 문자열로 오기 때문이다. 정수의 10진 표기는 하나뿐이라서 다른 회원이 맞게 될 일이 없다.
- 절댓값이 2^53 − 1 을 넘는 정수는 불일치로 본다(2026-12-10). JSON 을 읽으면 가까운 다른 수가 되므로 위 근거가 서지 않는다. 그 값이 다른 회원 번호와 같아질 수 있다.
- 기각: 대소문자를 맞추고 공백을 지우는 안. 대소문자를 가리는 회원 ID 체계에서 다른 회원이 맞는다.
- 기각: 유니코드 정규화를 하는 안. 정규화 방식에 따라 서로 다른 ID 가 같아질 수 있고 쇼핑몰이 어떤 방식을 쓰는지 실행기가 알 수 없다.

### 1단계 범위의 역할은 customer 하나다

결정일: 2026-12-03

- 1단계 범위의 principal 은 `hmac` 방식의 웹채팅 고객 식별에서만 나온다. 모두 고객이다.
- 상담원 역할은 상담원 식별이 생길 때 붙이는 길을 정한다. 이름은 지금 정해 절차집이 쓸 수 있게 둔다.
- 기각: 고객 식별 토큰에 역할을 싣는 안. 상점이 서명한 토큰으로 상담원 역할을 줄 수 있게 된다.
- runner 가 역할을 실행기에서 받는 규칙은 2026-12-12 에 더했다. 표가 두 곳에 있으면 갈린다([골든셋의 결정](CLE-SOP-EVAL-GOLDEN.md#역할은-픽스처-도구가-실행기-자리에서-준다)).

### 1단계 범위에서 MakeShop 은 소유권 확인 도구에 쓰지 않는다

결정일: 2026-12-04

- MakeShop 에는 위젯 뒤 회원을 서명으로 검증하는 경로를 찾지 못했다([회원 확인 조사](../CLE-RESEARCH/CLE-RESEARCH-SOP-MEMBER.md)). 서명한 회원 ID 를 MakeShop 회원 ID 와 견줄 근거가 없다.
- MakeShop 클라이언트는 429 에 쓰기도 다시 보낸다. 1단계의 재전송 끄기 옵션은 MakeShop 을 대상으로 하지 않는다. 그래서 쓰기 계약도 막는다.
- 처음 결정(2026-12-03)은 Cafe24 도 막았다. 그때 1단계 principal 은 자체 사이트 쇼핑몰이 서명한 회원 ID 였다. Cafe24 호스팅 쇼핑몰은 상점주가 서버 코드를 돌릴 수 없어서 HMAC 서명을 만들지 못한다고 봤다.
- 2026-12-04 Cafe24 를 열었다. 쇼핑몰에 설치된 서드파티 Cafe24 앱의 서버가 회원의 `member_id` 에 서명하면 호스팅 쇼핑몰의 제약이 풀린다. principal `userId` 가 주문 응답의 `member_id` 와 같은 체계가 된다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)). 대신 아래 결정대로 쇼핑몰 출처를 대조한다.
- 기각: Cafe24 Front SDK 회원 JWT(`method: 'cafe24'`)로 Cafe24 를 여는 안. clemvion 공개 앱과 실측 세 건이 필요하다. `cafe24` 는 이름만 예약으로 남긴다.
- 기각: 1단계에도 MakeShop 소유자 도구를 허용하는 안. 서명한 회원 ID 가 우연히 다른 MakeShop 회원 ID 와 같으면 남의 주문이 열린다.
- 기각: MakeShop 바인딩 전체를 1단계에서 막는 안. 상품 · 배송 정책 조회처럼 고객과 무관한 읽기 계약은 소유자 확인 없이 안전하게 쓸 수 있다.

### Cafe24 바인딩은 principal 의 쇼핑몰 출처를 대조한다

결정일: 2026-12-04

- 서명한 회원 ID 는 그 쇼핑몰 안에서만 뜻이 있다. 다른 쇼핑몰 연결에 쓰면 남의 주문이 열린다. A 쇼핑몰 회원 `kim01` 의 서명으로 B 쇼핑몰 연결을 부르면 B 쇼핑몰 `kim01` 회원의 주문이 보인다.
- 출처가 맞지 않는 것은 설정 잘못이다. `not_found` 로 답하면 고객은 주문이 없다는 틀린 답을 듣는다. `auth` 면 runner 가 바로 처리를 넘기고 운영자는 코드로 원인을 본다.
- 연결의 쇼핑몰 ID 는 노드가 연결 맵에 넣은 값으로 본다. 연결을 얻는 `acquire` 는 5단계라서 외부 호출 전의 대조에 쓸 수 없다. 연결 맵의 값을 쓰면 연결을 얻지 않는 dry-run 에서도 같은 대조를 한다.
- 연결에 쇼핑몰 ID 가 없으면 대조할 수 없으므로 막는다. 통과시키면 출처를 모르는 회원 ID 로 주문을 열게 된다.
- 워크플로우 바인딩은 이 대조를 하지 않는다. 까닭과 받아들인 위험은 [회원 ID 출처를 대조하지 않는다](CLE-SOP-TOOL-SERVICE-WF.md#회원-id-출처를-대조하지-않는다)에 있다.
- 기각: 대조 없이 Cafe24 를 여는 안. 위 첫째 이유로 남의 주문이 열린다.
- 기각: 연결 ID 로 대조하는 안. 같은 쇼핑몰에 연결이 둘일 수 있다. 그래서 쇼핑몰 ID 로 본다.
- 기각: `acquire` 결과에서 쇼핑몰 ID 를 읽는 안. 대조보다 늦게 불리고 dry-run 에서는 불리지 않는다.

### 에러 분류를 하위 문서로 나눴다

결정일: 2026-12-24

- 본문이 19,986자로 한도(20,000자)에 닿아 「에러 분류」의 분류 기준을 [에러 분류 기준](CLE-SOP-TOOL-OWNER-ERROR.md)으로 옮겼다(NERV Task `CLE-T-S56K6B`). 옮긴 절의 결정 근거도 함께 옮기고 결정일은 그대로 두었다.
- 다른 문서나 코드 주석이 가리키는 제목은 요약과 링크로 남겼다.
- 기각: 중복 서술만 걷어내는 안. 걷어낼 중복이 적어 다음 개정에서 다시 한도에 닿는다.
- 「실행기 코드」 표는 옮기지 않았다. 백엔드 테스트 `sop-tool-codes.spec.ts` 가 이 문서 미러의 그 표를 읽어 코드와 맞춘다.
