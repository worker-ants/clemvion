---
id: "CLE-SOP-BOOK-UI"
title: "절차집 — 화면과 API"
type: "design"
version: 11
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-BOOK"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-BOOK"]
area: "CLE-SOP"
content_hash: "3819229ebd8b0fafd68375e479eaf9347bf533af890df3648cab5c40dc384ca7"
read_as: "approved_fallback"
task: "CLE-T-X2K23B"
source_paths: []
mirror_sha256: "1118ce6165f8792988bf65f5834819da21d85feef4214618a6c3824fae5e658e"
etag: "sha256-03f8dcc246c51730fff70ae526da96d51dfc05994da144fdc2c50604aa5fc0db"
---
## 개요

[절차집](CLE-SOP-BOOK.md)의 1단계 화면과 REST API 를 정한다. 이 문서에는 요구사항 번호가 없고 부모 문서의 권한 · 화면 · 본문 한도 요구사항을 자세히 적는다. 정의 필드의 뜻은 [정의 형식](CLE-SOP-BOOK-SCHEMA.md), 검증 코드는 [승인 검증](CLE-SOP-BOOK-CHECK.md)에 있다.

보강함 · 작성 어시스턴트 · 초안과 승인 버전의 비교 화면 같은 2 · 3단계 화면은 여기서 정하지 않는다([SOP 에이전트 「범위 밖」](CLE-SOP.md#범위-밖)).

## 하위 문서

| 문서 | 다루는 것 | 자세히 적는 요구사항 |
| --- | --- | --- |
| 이 문서 | 그래프를 뺀 화면, 템플릿, REST API, 에러 | 권한, 목록, ID 드롭다운, 바인딩 편집기, 검증 결과, 버전 이력, 템플릿, 본문 한도 |
| [절차 그래프](CLE-SOP-BOOK-UI-GRAPH.md) | 상세의 「그래프」 탭. 클래스 · 인스턴스 · 절차와 간선 그리기, 중심 · 단계 보기, 그래프에서 간선 · 노드 고치기 | 절차 그래프 |

요구사항 번호는 [절차집 「하위 문서」](CLE-SOP-BOOK.md#하위-문서)에 있다.

## 화면

### 목록

사이드바의 「절차집」 메뉴가 목록을 연다. 메뉴는 「지식 저장소」와 같은 묶음에 둔다.

| 열 | 내용 |
| --- | --- |
| 이름 | 누르면 상세로 간다 |
| 승인 버전 | 최신 승인 버전 번호(`v3`). 없으면 「승인 전」 |
| 상태 | 승인 뒤 초안이 바뀌었으면 「승인 안 된 변경」 배지. 최신 승인 버전의 임베딩 설정이 지금 기본 임베딩 설정과 다르면 「다시 승인 필요」 배지 |
| 수정 | 마지막 수정 시각과 수정한 사람 |

- 이름 검색 · 정렬 · 페이지는 [목록 조회 쿼리 파라미터](../CLE-API/CLE-API-CONV-URL.md#41-목록-조회-쿼리-파라미터)를 따른다. 정렬 허용 목록은 `name` · `created_at` · `updated_at` 이고 기본 정렬 컬럼은 `updated_at` 이다. 기본 순서는 수정 시각 내림차순이 된다.
- 편집자 이상에게 「새 절차집」 버튼을 보인다. 대화상자에서 이름 · 설명과 시작 방법(빈 정의 · 템플릿 · YAML 파일)을 고른다.
- 시작 방법으로 템플릿을 고르면 템플릿 목록에서 하나를 고른다. 템플릿이 하나뿐이면 미리 골라 둔다. 템플릿마다 쓰는 서비스를 보이고 고른 템플릿에 필요한 권한 안내도 보인다([템플릿](#템플릿)).
- 뷰어에게는 쓰기 버튼을 보이지 않는다.

### 상세

머리에 이름 · 최신 승인 버전 · 배지와 버튼(저장 · 검증 · 승인 · 가져오기 · 내보내기 · 삭제)을 둔다. 탭은 아래와 같다.

| 탭 | 내용 |
| --- | --- |
| 절차 | 절차 목록과 폼. 상속 사슬과 다음 절차를 함께 보여 준다 |
| 그래프 | 클래스 · 인스턴스 · 절차와 그 사이 연결을 그린 그래프. 그래프에서 간선과 노드를 고친다([절차 그래프](CLE-SOP-BOOK-UI-GRAPH.md)) |
| 개념 체계 | 클래스 · 인스턴스 · 관계 · 간선 폼 |
| 도구 | 도구 계약 폼과 바인딩 편집기 |
| 안내 문서 | 제목 · 본문 · 검색 역할. 임베딩할 글(제목 · 빈 줄 · 본문)의 글자 수와 한도 3,000자를 편집 칸 아래에 보인다 |
| 승인 검증 | 마지막 검증 결과. 탭 이름에 「오류」 · 「경고」 수를 붙인다 |
| 버전 이력 | 승인 버전 목록과 옛 버전 보기 |
| 사용처 | 이 절차집을 쓰는 워크플로우 |

- 뷰어는 모든 탭을 읽기 전용으로 본다. 쓰기 버튼은 보이지 않는다.
- 편집은 폼과 「그래프」 탭에서 한다. 두 곳은 같은 편집 상태를 고친다. 조건식(JSONLogic)은 JSON 편집기로 고치고 문법 에러를 그 자리에서 표시한다.
- 절차 ID 칸 아래에 상한(32자, ASCII 인쇄 가능 문자)을 보이고 어기면 그 자리에서 에러 표시를 붙인다([정의 형식](CLE-SOP-BOOK-SCHEMA.md)).
- 저장 버튼을 눌러야 저장한다. 자동 저장은 없다. 저장하지 않은 변경이 있으면 화면을 떠날 때 묻는다.
- 저장이 409 `PROCEDURE_BOOK_REVISION_CONFLICT` 면 대화상자로 알린다. 「다시 불러오기」와 「내 변경 내려받기」(YAML) 가운데 고른다. 내 변경을 말없이 덮어쓰지 않는다.
- 저장 응답에 실린 검증 결과로 승인 검증 탭과 항목 옆 표시를 바꾼다.
- 「다시 승인 필요」 배지에는 워크스페이스 기본 임베딩 설정이 바뀌었다는 설명을 붙인다. 실행은 버전에 적힌 설정을 계속 쓰고 다시 승인해야 지금 설정으로 바뀐다. 버전에 적힌 설정이 지워졌거나 모델이 바뀌었으면 다시 승인하기 전까지 임베딩으로 후보를 추리지 못하고 안내 문서를 검색하지 못한다는 것도 알린다([임베딩 저장](CLE-SOP-BOOK-DATA.md#임베딩-저장)).

### ID 필드 드롭다운

다른 항목의 ID 를 적는 필드는 지금 편집 중인 정의에서 후보를 모아 드롭다운으로 고른다.

| 필드 | 후보 |
| --- | --- |
| 클래스 `parent` · 인스턴스 `classId` · 계약 `owner.class` | 클래스 |
| 클래스 `identifier` · `owner` · 계약 `owner.via` | 그 클래스의 `properties` |
| 클래스 `verifyTool` · 조회 단계 `api` · `outcomeCheck.toolId` · 바인딩 `owner.check` | `returns: data` 인 `read` 계약 |
| 절차 `guides.search.toolId` | `returns: guides` 계약 |
| 인스턴스 · 절차 `guides` | 안내 문서(여러 개) |
| 간선 `from` · `to` | 클래스 · 인스턴스 · 절차 |
| 간선 `name` | 관계 |
| 절차 `extends` · `next` · `failure.onBusiness` | 자신을 뺀 절차 |
| `action.toolId` | `returns: data` 계약. 고르면 `action.type` 을 계약의 `type` 으로 채운다 |
| `params` 키 | 그 계약의 입력 필드 |
| `params` 값 | 그 절차의 필요한 값 이름과 `$principal.userId` |
| `idempotencyKey` | 그 절차의 필요한 값 이름 |

- `returns: guides` 계약은 `guides.search.toolId` 에만 후보로 나온다. 안내 문서 검색은 `guides.search` 로만 한다([승인 검증 「정의 검사」](CLE-SOP-BOOK-CHECK.md#정의-검사)).
- 후보에 없는 값(지운 항목을 가리키는 값)은 지우지 않고 에러 표시와 함께 보여 준다. 저장은 되고 승인 검증이 「오류」로 알린다.
- 항목 ID 를 바꾸면 그 ID 를 가리키는 필드도 함께 바꿀지 묻는다.

### 바인딩 편집기

도구 계약 폼 안에 있다. `returns: guides` 계약에는 보이지 않는다.

1. 서비스 유형을 고른다. Cafe24 · MakeShop · HTTP 다. 1단계에 상태를 바꾸는 계약이나 `access: owner` 계약에서 MakeShop 을 고르면 에러 표시를 붙인다. Cafe24 는 고를 수 있다.
2. Cafe24 · MakeShop 이면 operation 을 고른다. 리소스로 묶고 이름 · 설명으로 검색한다. operation 마다 부수효과 판정(`effect`)과 별도 승인 배지를 보인다. 1단계에는 MakeShop 의 `effect` 가 `write` 인 operation 에 에러 표시를 붙인다.
3. 입력 매핑 표를 그 operation 의 입력 필드로 채운다. 필수 입력 · 경로 입력과 조건부 필수 묶음을 표시한다. 값 칸에서는 계약 입력 필드(`$input.<필드>`) · `$principal.userId` · 리터럴 가운데 고른다. 선택형 필드의 리터럴은 선택지에서 고른다. 배열 · 객체 종류의 입력 필드는 JSON 값 편집 칸으로 적고 잎마다 값 식을 적는다([배열 · 객체 입력](CLE-SOP-BOOK-SCHEMA.md#배열--객체-입력)).
4. 출력 매핑 표는 계약 출력 필드마다 응답 경로를 적는다. `rows` 가 있으면 목록 경로와 항목 필드마다 경로를 적는다. operation 에 응답 필드 목록(`responseFields`)이 있으면 트리에서 고른다. 목록이 없는 operation(1단계 MakeShop 전부)이나 목록에 없는 경로는 직접 적고 「확인 안 된 경로」로 표시한다. 승인 검증은 이 경로에 경고만 낸다.
5. `access: owner` 계약이면 소유자 확인을 적는다. 조회 계약은 응답 경로(`path`)와 사전 조회(`check`) 가운데 고른다. 상태를 바꾸는 계약은 사전 조회만 고를 수 있다. 사전 조회는 `read` 계약을 고른 뒤 그 계약의 입력마다 이 계약의 입력 필드를 고른다.
6. HTTP 면 메서드 · 경로 템플릿 · 경로 · 쿼리 · 본문 매핑과 응답 예시(JSON 편집기)를 적는다. 조회 계약에서 `GET` · `HEAD` 밖의 메서드를 고르면 에러 표시를 붙인다. 출력 경로는 응답 예시의 트리에서 고른다.

- 1단계에는 MakeShop 바인딩에서 소유자 확인과 `$principal.userId` 를 고를 수 없다([승인 검증 「바인딩 검사」](CLE-SOP-BOOK-CHECK.md#바인딩-검사)). Cafe24 바인딩에서는 고를 수 있다.
- `$` 로 시작하는 리터럴은 저장할 때 `$` 를 하나 더 붙인다. 값 식으로 읽히지 않게 하려는 것이다([값 식](CLE-SOP-TOOL-STEPS.md#값-식)).
- operation 목록은 노드 정의 API(`GET /nodes/definitions`)의 Cafe24 · MakeShop 노드 부가 정보(`operationsByResource`)에서 읽는다. 항목마다 `effect` 와 `responseFields`(Cafe24 만)가 실린다([응답 필드 메타데이터](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#응답-필드-메타데이터)).
- 서비스 유형을 바꾸면 operation · 입력 매핑 · HTTP 요청은 비우고 출력 · 목록 경로와 소유자 확인은 남긴다. 「(바인딩 없음)」을 고르면 바인딩을 지운다.
- 에러 표시는 승인 검증 결과로 붙인다. 편집기는 바인딩 검사 규칙을 따로 두지 않고 검증 항목의 `path` 에 맞는 칸 아래에 보인다. 저장하거나 「검증」을 누르면 표시가 바뀐다([승인 검증 「바인딩 검사」](CLE-SOP-BOOK-CHECK.md#바인딩-검사)).
- 편집기는 연결을 고르지 않는다. 바인딩을 실제로 불러 보는 기능은 1단계에 없다.

### 승인 검증 탭

- 「검증」 버튼은 저장하지 않은 변경까지 담은 지금 편집 내용을 검증 API 로 보낸다.
- 결과는 「오류」와 「경고」로 나누고 그 안에서 대상 종류로 묶는다. 항목을 누르면 그 대상의 편집 위치로 옮긴다. `path` 가 있으면 그 필드에 초점을 둔다.
- 검증 API 는 편집자 이상만 부를 수 있다. 뷰어에게는 「검증」 버튼을 보이지 않고 이 탭에 결과 대신 편집자 이상이 검증을 돌릴 수 있다는 안내를 보인다.

### 승인 대화상자

- 저장하지 않은 변경이 있으면 먼저 저장하라고 알린다. 승인은 저장된 초안만 대상으로 한다.
- 워크스페이스에 기본 임베딩 설정이 없으면(`embeddingConfigured: false`) 승인 버튼을 막는다. [모델 설정](../CLE-AI/CLE-AI-MODELS.md)에서 기본 임베딩 설정을 정하라는 안내를 보인다. 승인할 때 개념 · 진입 절차 · 안내 문서의 임베딩을 계산하므로 설정이 없으면 버전을 만들지 못한다([승인](CLE-SOP-BOOK.md#승인)).
- 남은 경고 목록, 이 절차집을 쓰는 워크플로우 수, 메모 입력(500자)을 보여 준다.
- 최신 승인 버전에 「다시 승인 필요」 배지가 있으면 승인 안 된 변경이 없어도 승인할 수 있다. 지금 임베딩 설정으로 계산한 새 버전이 생긴다고 알린다.
- 진행 중인 대화는 다음 턴부터 새 버전을 쓰고 확인을 기다리던 action 은 다시 확인받는다는 안내를 싣는다([요청 건과 절차 진행](CLE-SOP-TURN-CASE.md)).
- 승인 요청이 끝날 때까지 버튼을 막는다. 임베딩 계산이 끝나야 응답이 온다.
- 422 `PROCEDURE_BOOK_CHECK_FAILED` 면 대화상자를 닫고 승인 검증 탭으로 옮긴다.
- 404 `MODEL_CONFIG_NOT_FOUND` 면 기본 임베딩 설정 안내를 대화상자에 보인다. 대화상자를 연 뒤 설정이 지워진 경우다.
- 502 `PROCEDURE_BOOK_EMBEDDING_FAILED` 면 대화상자를 닫지 않고 다시 시도하라고 알린다. 적은 메모는 그대로 둔다.

### 버전 이력

- 목록은 버전 번호 · 승인자 · 승인 시각 · 메모 · 경고 수 · 임베딩 모델을 보인다.
- 버전을 고르면 상세와 같은 탭 구성으로 그 버전의 정의를 읽기 전용으로 보여 준다.
- 버전마다 「내보내기」와 「초안으로 불러오기」를 둔다. 불러오기는 편집자 이상에게만 보인다. 초안이 바뀐다는 것을 확인 대화상자로 알린다.

### 가져오기와 내보내기

- 가져오기 대화상자는 YAML 파일(`.yaml` · `.yml`)을 20개까지 받는다. 더 고르면 넘는 파일을 빼고 알린다. 새 절차집 대화상자도 같다. 초안 전체를 바꾼다는 것을 알리고 확인을 받는다.
- 400 `PROCEDURE_BOOK_DEFINITION_INVALID` 면 파일 · 줄 · 열 · 정의 안 경로 목록을 보여 준다. 초안은 그대로다.
- 가져오기와 새 절차집 만들기가 422 `PROCEDURE_BOOK_IMPORT_TIMEOUT` 이면 같은 키가 되풀이된 곳이 있는지 보거나 내용을 줄이라고 알린다. 503 `SERVICE_UNAVAILABLE` 이면 잠시 뒤 다시 하라고 알린다.
- 내보내기 파일 이름은 `<절차집 이름>-v<번호>.yaml`, 초안이면 `<절차집 이름>-draft.yaml` 이다. 파일 이름에 쓸 수 없는 글자는 `_` 로 바꾼다.

### 사용처 탭

이 절차집을 고른 SOP 에이전트 노드가 지금 워크플로우 정의에 있는 워크플로우를 보여 준다. 워크플로우 이름과 노드 이름을 보이고 누르면 그 워크플로우 편집기로 간다.

## 템플릿

| 키 | 이름 | 서비스 유형 |
| --- | --- | --- |
| `cafe24-cs-standard` | Cafe24 쇼핑몰 CS 표준 절차집 | `cafe24` |

- 템플릿 정의의 정본은 서버 코드의 파일이고 서버와 함께 배포한다. 이 절은 계약과 operation 의 대응과 소유자 확인 방법만 정한다.
- 템플릿으로 만들면 그 시점의 템플릿 정의가 초안으로 복사되고 `template_key` 가 남는다. 템플릿이 나중에 바뀌어도 이미 만든 절차집은 바뀌지 않는다.
- 템플릿 정의에는 승인 검증 「오류」가 없어야 한다. 서버 테스트가 이를 확인한다.
- 템플릿은 실제 Cafe24 operation 을 가리키므로 응답 경로가 쇼핑몰마다 바뀌지 않는다. 운영자는 절차 문구와 안내 문서를 자기 쇼핑몰에 맞게 고친 뒤 승인한다([절차집 「템플릿」](CLE-SOP-BOOK.md#템플릿)).
- SOP 골든셋의 템플릿 시나리오(`scenarios/template.yaml`)는 이 템플릿과 Cafe24 응답 픽스처로 돈다([SOP 골든셋](CLE-SOP-EVAL-GOLDEN.md)).

### 계약과 operation

`cafe24-cs-standard` 의 계약과 operation 의 대응은 이 표가 정본이다.

| 계약 | 계약 ID | 종류 · 접근 | operation | 소유자 확인 |
| --- | --- | --- | --- | --- |
| 주문 목록 | `orders.listByCustomer` | read · owner | `order_list` (`member_id: $principal.userId`) | 행 `member_id` |
| 주문 조회 | `orders.get` | read · owner | `order_get` | `order.member_id` |
| 주문 품목 | `orders.listItems` | read · owner | `order_items_list` | 사전 조회(주문 조회) |
| 배송 조회 | `orders.track` | read · owner | `order_shipments_list` | 사전 조회(주문 조회) |
| 취소 요청 | `orders.cancel` | create · owner | `cancellationrequests_create` | 사전 조회(주문 조회) |
| 반품 요청 | `orders.createReturn` | create · owner | `returnrequests_create` | 사전 조회(주문 조회) |
| 교환 요청 | `orders.createExchange` | create · owner | `exchangerequests_create_bulk` | 사전 조회(주문 조회) |
| 상품 조회 | `products.get` | read · public | `product_get` | 없음 |
| 안내 문서 검색 | `knowledge.search` | `returns: guides` | 바인딩 없음 | 없음 |

- 주문 목록 계약은 시작일 · 종료일을 입력으로 받는다. Cafe24 `order_list` 의 필수 입력이 `shop_no` · `start_date` · `end_date` 이기 때문이다. 기간은 주문 내역 조회 절차가 고객에게 묻는다. `shop_no` 는 1 로 고정한다. 주문번호로 주문 한 건을 찾을 때는 주문 조회 계약을 쓴다.
- 소유자 대조 · 사전 조회 · 클레임 상태 확인은 도구 실행기가 한다([Cafe24 소유자 도구](CLE-SOP-TOOL-SERVICE.md#cafe24-소유자-도구) · [클레임 상태 확인](CLE-SOP-TOOL-SERVICE.md#클레임-상태-확인)).
- 품목 코드(`order_item_code`)는 주문 품목 계약의 출력에서 `internal: true` 로 받아 요청 계약 입력으로 넘긴다. 요청 계약은 품목 하나와 수량을 받아 `items` 원소 하나로 보낸다. 여러 품목은 요청을 여러 번 한다.
- 사유 구분(`reason_type`)은 값 변환식이 없어서 슬롯 `values` 에 Cafe24 코드값을 쓰고 [값 이름](CLE-SOP-BOOK-SCHEMA.md#값-이름-labels)을 붙인다. 반품의 `request_pickup` 은 고객에게 묻는 슬롯이다(T 수거 신청 · F 직접 발송).
- 배송지 변경(`order_receivers_update`) · 현금영수증 · 적립금 · 쿠폰은 템플릿에 넣지 않는다. 직접 처리 API 이거나 추가 권한 승인이 필요하다. 운영자는 이런 계약을 직접 더할 수 있다.
- 필요한 Cafe24 권한 범위는 `mall.read_order` · `mall.write_order` · `mall.read_product` 다. 새 절차집 대화상자의 템플릿 항목 안내와 사용자 가이드의 절차집 문서(「Cafe24 쇼핑몰 CS 표준 템플릿」 절)에 적는다.

## API

워크스페이스는 규약대로 정한다([워크스페이스 스코핑](../CLE-API/CLE-API-CONV-URL.md#23-워크스페이스-스코핑)). 응답 봉투와 에러 형식은 [응답 규약](../CLE-API/CLE-API-CONV-RESP.md)을 따른다.

| 메서드 | 경로 | 역할 | 하는 일 |
| --- | --- | --- | --- |
| GET | `/api/procedure-books` | 멤버 | 목록 |
| POST | `/api/procedure-books` | 편집자 | 만들기. 201 과 상세 |
| GET | `/api/procedure-books/:id` | 멤버 | 상세(초안 포함) |
| PATCH | `/api/procedure-books/:id` | 편집자 | 이름 · 설명 · 초안 저장 |
| DELETE | `/api/procedure-books/:id` | 편집자 | 삭제. 204 |
| POST | `/api/procedure-books/:id/import` | 편집자 | YAML 가져오기. 200 과 상세 · 검증 결과 |
| POST | `/api/procedure-books/:id/check` | 편집자 | 승인 검증만. 200 과 검증 결과 |
| POST | `/api/procedure-books/:id/approve` | 편집자 | 승인. 새 버전이면 201. 최신 승인 버전이 그 revision 을 승인했고 임베딩 설정 · 모델이 같으면 그 버전을 돌려주고 200 |
| GET | `/api/procedure-books/:id/versions` | 멤버 | 승인 버전 목록 |
| GET | `/api/procedure-books/:id/versions/:version` | 멤버 | 승인 버전 하나(정의 원본 포함) |
| POST | `/api/procedure-books/:id/versions/:version/restore` | 편집자 | 그 버전을 초안으로 불러오기. 200 과 상세 · 검증 결과 |
| GET | `/api/procedure-books/:id/export?version=<n>\|draft` | 멤버 | YAML 파일 내려받기 |
| GET | `/api/procedure-books/:id/usages` | 멤버 | 사용처 |
| GET | `/api/procedure-book-templates` | 멤버 | 템플릿 목록 |

- 가져오기 · 검증 · 불러오기는 새 자원을 만들지 않으므로 200 이다([응답 규약 §6](../CLE-API/CLE-API-CONV-RESP.md#6-http-상태-코드)).
- `:id` 는 UUID 이고 `:version` 은 1 이상의 정수다([경로 id 파라미터](../CLE-API/CLE-API-CONV-URL.md#43-경로-id-파라미터)).

### 요청

| 요청 | 본문 |
| --- | --- |
| 만들기 | `{ name, description?, templateKey?, files? }`. `templateKey` 와 `files` 는 함께 줄 수 없다. 둘 다 없으면 빈 정의다 |
| 저장 | `{ name?, description?, definition?, expectedRevision? }`. `definition` 을 주면 `expectedRevision` 이 필요하다 |
| 가져오기 | `{ files: [{ name, content }], expectedRevision }` |
| 검증 | `{ definition? }`. 없으면 지금 초안을 검증한다 |
| 승인 | `{ expectedRevision, note? }` |
| 불러오기 | `{ expectedRevision }` |

저장의 `description` 은 키를 빼면 그대로 두고 `null` 을 주면 지운다([PATCH 의 `null`](../CLE-API/CLE-API-CONV-RESP.md#55-부재-표현-null-과-키-생략)).

`files[].content` 는 YAML 문자열이다. `files` 는 20개까지 받는다. 처리 시간과 대기 한도는 [정의 형식 「가져오기 한도」](CLE-SOP-BOOK-SCHEMA.md#가져오기-한도)가 정한다. 만들기 · 저장 · 가져오기 · 검증의 본문 한도는 1MB 다. 절차집 경로에만 body-parser 한도를 올린 것이다. 나머지 요청은 서버 기본 한도(100KB)를 따른다. 한도를 넘으면 전역 413 `PAYLOAD_TOO_LARGE` 다([시스템 · 유효성 검증 에러 코드](../CLE-API/CLE-API-ERRCODES-SYSVAL.md)).

### 응답

상세 · 버전 하나 · 검증 결과는 응답 봉투의 `data` 안에 싣는다([단일 리소스](../CLE-API/CLE-API-CONV-RESP.md#51-단일-리소스)). 상세는 아래 모양이다.

```json
{
  "id": "…", "name": "CS 절차", "description": null, "templateKey": "cafe24-cs-standard",
  "draft": { "definition": { "formatVersion": 1 }, "revision": 7 },
  "latestVersion": { "version": 3, "versionId": "…", "approvedAt": "…", "approvedBy": { "id": "…", "name": "…" }, "services": ["cafe24"], "warningCount": 2, "embeddingModel": "…", "needsReapproval": false },
  "hasUnapprovedChanges": true,
  "embeddingConfigured": true,
  "createdAt": "…", "updatedAt": "…", "updatedBy": { "id": "…", "name": "…" }
}
```

- 승인 버전이 없으면 `latestVersion` 은 `null` 이다.
- `embeddingConfigured` 는 워크스페이스에 기본 임베딩 설정이 있으면 `true` 다.
- `latestVersion.needsReapproval` 은 그 버전의 임베딩 설정 ID · 모델이 지금 기본 임베딩 설정과 다르면 `true` 다. 기본 임베딩 설정이 없으면 `false` 다. 그때 화면은 승인 대화상자의 설정 안내로 알린다.
- 저장 · 가져오기 · 불러오기 응답은 상세에 `check`(검증 결과)를 더한다. 검증 응답은 검증 결과 하나다([승인 검증 「결과 형식」](CLE-SOP-BOOK-CHECK.md#결과-형식)).
- 절차집 목록은 [페이지 목록](../CLE-API/CLE-API-CONV-RESP.md#52-목록-응답) `{ data: [...], pagination }` 이고 [offset 방식](../CLE-API/CLE-API-CONV-RESP.md#81-offset-방식-기본)으로 나눈다. 항목은 상세에서 `draft` 와 `embeddingConfigured` 를 뺀 모양이다.
- 버전 목록도 페이지 목록이다. 정렬 허용 목록과 기본 정렬 컬럼은 `version` 이다. 항목은 `{ version, versionId, approvedAt, approvedBy, note, services, warningCount, embeddingModel }` 다. 버전 하나는 여기에 `definition` · `warnings` 를 더한다. 실행용 컴파일 결과와 개념 · 진입 절차 · 안내 문서 임베딩 벡터는 API 로 내보내지 않는다.
- 사용처와 템플릿 목록은 [고정 목록](../CLE-API/CLE-API-CONV-RESP.md#53-고정-목록-응답) `{ data: { items } }` 다. 사용처 항목은 `{ workflowId, workflowName, nodes: [{ nodeId, nodeName }] }`, 템플릿 항목은 `{ key, name, services }` 다.
- 내보내기는 [파일 내려받기](../CLE-API/CLE-API-CONV-RESP.md#56-파일-내려받기-응답) 응답이다. `Content-Type` 은 `application/yaml` 이다.

### 에러

| 코드 | HTTP | 언제 |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | 요청 본문 · 경로 · 쿼리 값이 틀렸다. 이름 길이, `templateKey` 와 `files` 를 함께 줌, `files` 가 20개를 넘음, `definition` 만 주고 `expectedRevision` 이 없음, `:id` 가 UUID 가 아님, `:version` 이 양의 정수가 아님, `version` 쿼리가 숫자도 `draft` 도 아님, 형식이 틀린 `sort` · `order` |
| `PROCEDURE_BOOK_DEFINITION_INVALID` | 400 | 정의가 YAML 로 읽히지 않거나 구조가 틀렸다. `details.errors[{ file, line, column, path, message }]` |
| `EDITOR_REQUIRED` | 403 | 뷰어가 쓰기를 요청했다 |
| `NOT_A_MEMBER` | 403 | 워크스페이스 멤버가 아니다 |
| `RESOURCE_NOT_FOUND` | 404 | 절차집 · 버전 · 템플릿이 없다 |
| `MODEL_CONFIG_NOT_FOUND` | 404 | 승인할 때 워크스페이스에 기본 임베딩 설정이 없다 |
| `PROCEDURE_BOOK_REVISION_CONFLICT` | 409 | `expectedRevision` 이 지금 값과 다르다. `details.currentRevision` |
| `PROCEDURE_BOOK_IN_USE` | 409 | 쓰는 워크플로우가 있어 지우지 못한다. `details.usages` |
| `PAYLOAD_TOO_LARGE` | 413 | 본문이 한도를 넘었다 |
| `PROCEDURE_BOOK_CHECK_FAILED` | 422 | 승인 검증에 「오류」가 있다. `details.check` 에 검증 결과 |
| `PROCEDURE_BOOK_IMPORT_TIMEOUT` | 422 | 만들기 · 가져오기의 YAML 처리가 10초를 넘었다. 초안은 그대로다 |
| `INTERNAL_ERROR` | 500 | 만들기 · 가져오기의 YAML 을 처리하던 워커가 죽었거나 서버가 꺼지는 중이다. 초안은 그대로다 |
| `PROCEDURE_BOOK_EMBEDDING_FAILED` | 502 | 승인할 때 개념 · 진입 절차 · 안내 문서 임베딩 호출이 실패했다. 같은 요청을 다시 보낼 수 있다 |
| `SERVICE_UNAVAILABLE` | 503 | 기다리는 가져오기가 한도만큼 있어 만들기 · 가져오기를 받지 못했다. 같은 요청을 다시 보낼 수 있다 |

새 `PROCEDURE_BOOK_*` 코드는 [에러 코드 카탈로그](../CLE-API/CLE-API-ERRCODES.md)에 올린다. 나머지는 공용 코드다.

## 구현 위치

- `codebase/frontend/src/app/(main)/w/[slug]/procedure-books/page.tsx`: 목록(이름 검색 · 정렬 · 페이지 · 새 절차집)
- `codebase/frontend/src/app/(main)/w/[slug]/procedure-books/[id]/page.tsx`: 상세(머리 · 탭 · 저장 · 변경 취소 · 삭제). 편집자 이상은 절차 · 개념 체계 · 도구 · 안내 문서 탭을 편집 폼으로, 뷰어는 읽기 전용 보기로 본다
- `codebase/frontend/src/components/procedure-book/use-definition-editor.ts` · `use-rename-item.ts`: 편집 상태와 초안 저장, 저장하지 않은 변경의 검증, ID 바꾸기 확인, 형식이 틀린 칸이 있는 동안 저장 막기
- `codebase/frontend/src/components/procedure-book/procedure-editor.tsx` · `procedure-needs-editor.tsx` · `procedure-action-editor.tsx` · `ontology-editor.tsx` · `definition-editors.tsx` · `form-fields.tsx` · `editor-parts.tsx`: 절차(`needs` · `action`) · 개념 체계 · 도구 · 안내 문서 편집 폼과 칸 부품(ID 드롭다운 · JSON 칸 · 입력 매핑)
- `codebase/frontend/src/components/procedure-book/binding-editor.tsx` · `binding-fields.tsx` · `binding-model.ts` · `binding-http.tsx` · `binding-output.tsx` · `binding-owner.tsx`: 바인딩 편집기(서비스 유형 · operation 고르기 · 입력 매핑 · HTTP 요청 · 출력 매핑 · 소유자 확인). operation 목록은 노드 정의 스토어에서 읽는다
- `codebase/frontend/src/components/procedure-book/definition-edit.ts` · `reference-fields.ts` · `id-candidates.ts` · `editor-candidates.ts`: 정의 고치기 도우미, 「ID 필드 드롭다운」 표의 선언 테이블과 후보 모으기
- `codebase/frontend/src/components/procedure-book/editor-dialogs.tsx` · `definition-yaml.ts`: 저장 충돌 대화상자(「다시 불러오기」 · 「내 변경 내려받기」 YAML 파일 `<절차집 이름>-unsaved.yaml`)와 ID 바꾸기 확인 대화상자
- `codebase/frontend/src/components/procedure-book/use-leave-guard.ts`: 저장하지 않은 변경이 있을 때 떠나기 전에 묻기
- `codebase/frontend/src/components/procedure-book/**` 의 나머지: 정의 보기 · 승인 검증 · 버전 이력 · 사용처 탭과 승인 · 가져오기 · 새 절차집 대화상자
- `codebase/frontend/src/lib/api/procedure-books.ts`: 절차집 API 클라이언트
- `codebase/frontend/src/lib/i18n/dict/ko/procedureBooks.ts` · `codebase/frontend/src/lib/i18n/dict/en/procedureBooks.ts`: 화면 문구
- `codebase/frontend/e2e/procedure-books/procedure-book-lifecycle.spec.ts`: 가져오기 → 검증 → 승인 → 버전 이력 e2e
- `codebase/frontend/e2e/procedure-books/procedure-book-editor.spec.ts`: 편집 → 저장 → 검증 오류가 사라짐, 저장 충돌 → 다시 불러오기 · 내 변경 내려받기, 저장 실패 → 편집 유지 · 다시 저장 e2e
- `codebase/frontend/e2e/procedure-books/procedure-book-binding-editor.spec.ts`: 바인딩 검증 오류 → 오류 위치로 옮김 → operation · 입력 매핑 · 사전 조회 고치기 → 저장 → 오류가 사라짐 e2e
- `codebase/frontend/e2e/procedure-books/procedure-book-create-template.spec.ts`: 목록 → 새 절차집 → 템플릿으로 만들기 → 상세 e2e
- 서버 API 는 [절차집 「구현 위치」](CLE-SOP-BOOK.md#구현-위치), 「그래프」 탭은 [절차 그래프](CLE-SOP-BOOK-UI-GRAPH.md#구현-위치)에 있다.
- 아직 없는 것: 바인딩 편집기의 조건부 필수 묶음 표시(노드 정의 API 의 operation 부가 정보에 묶음이 없어 승인 검증의 `binding.params` 오류로만 보인다). 응답 필드 트리(지금은 응답 경로 칸의 자동 완성 후보 목록에서 고른다).

## Rationale

### 편집기는 연결 없이 동작한다

결정일: 2026-12-03

- 절차집은 연결을 담지 않는다. 연결 없이 operation 메타데이터만으로 입력 매핑을 채울 수 있다.
- 통합 권한이 없는 편집자도 절차를 고칠 수 있다. CS 운영자와 통합을 관리하는 사람이 다른 팀이 많다.
- 기각: 편집기에서 연결을 골라 바인딩을 실제로 불러 보는 안. 그 연결의 권한 판정과 부수효과 차단이 편집 화면에 들어온다. 실제 호출 확인은 노드의 dry-run 실행으로 한다.

### 본문 한도는 1MB 다

결정일: 2026-12-03

- 서버 기본 한도(100KB)로는 절차 수십 개와 안내 문서를 담은 정의가 들어가지 않는다. agent-demo 의 87개 절차 정의도 기본 한도를 넘었다.
- 1MB 는 시작값이다. Cafe24 쇼핑몰 CS 표준 템플릿의 크기를 잰 뒤 다시 정한다.
- 한도를 절차집 경로에만 둔다. 서버 전체 한도를 올리면 다른 API 의 남용 방어가 약해진다.
- 기각: 16MB 처럼 크게 두는 안. 정의 하나를 매 저장마다 통째로 검증하므로 큰 본문은 저장 지연으로 바로 이어진다.

### 승인 검증 실패는 422 다

결정일: 2026-12-03

- 요청 형식은 맞고 정의 내용이 승인 규칙을 어긴 경우다. 형식 에러(400)와 나눠야 화면이 검증 결과를 보여 줄지 필드 에러를 보여 줄지 가른다.
- 응답에 검증 결과 전체를 싣는다. 화면이 검증을 다시 부르지 않는다.
- 기각: 409 를 쓰는 안. 409 는 revision 충돌에 쓰고 있어 둘을 가를 수 없다.

### 템플릿은 초안만 만든다

결정일: 2026-12-03

- 템플릿의 정책 값(반품 기한 등)은 쇼핑몰마다 다르다. 승인 버전까지 만들면 고치지 않은 기본 정책이 바로 고객에게 나갈 수 있다.
- 절차 문구와 안내 문서도 쇼핑몰마다 다르다. 고치지 않고 승인하면 다른 쇼핑몰을 전제한 안내가 고객에게 나간다.
- 승인은 운영자가 내용을 보고 하는 확인 단계다. 템플릿도 같은 단계를 거친다.
- 이력: 2026-12-04 템플릿을 HTTP 바인딩 템플릿(`own-site-cs-standard`)에서 `cafe24-cs-standard` 로 바꿨다. 그 전에는 바인딩 경로와 응답 예시도 쇼핑몰마다 고쳐야 했다. 바꾼 까닭과 이력은 [절차집](CLE-SOP-BOOK.md) Rationale 이 정본이다.
- 기각: 템플릿으로 만들 때 v1 까지 승인하는 안. 위 첫째 · 둘째 이유로 받지 않는다.

### Cafe24 템플릿은 클레임 「요청」 API 를 쓴다

결정일: 2026-12-04

- 고객의 취소 · 반품 · 교환은 「요청」 API(`cancellationrequests_create` · `returnrequests_create` · `exchangerequests_create_bulk`)로 접수한다. 처리는 상점이 한다.
- 배송지 변경 · 현금영수증 · 적립금 · 쿠폰은 직접 처리 API 이거나 추가 권한 승인이 필요해서 템플릿에서 뺀다.
- 기각: 직접 처리 클레임 API(`order_cancellation_create` · `order_return_create` · `order_exchange_create`)를 템플릿에 쓰는 안. 상점의 검토 없이 주문 상태가 바로 바뀐다. 운영자가 직접 바인딩할 수는 있다.

### 자원을 만들지 않는 POST 는 200 이다

결정일: 2026-12-04

- 가져오기 · 검증 · 불러오기는 있는 절차집의 초안을 바꾸거나 결과만 돌려준다. 이 문서가 먼저 정했고 2026-12-18 에 [HTTP API 규약](../CLE-API/CLE-API-CONV.md#규칙) 규칙 9 가 모든 API 의 규칙으로 올렸다.
- 승인은 새 버전을 만들 때만 201 이다. 이미 있는 버전을 돌려주면 200 이다.

### 떠날 때 확인은 앱 안 링크 · 새로고침 · 탭 닫기에서 묻는다

결정일: 2026-12-12

- 자동 저장이 없어서 저장하지 않은 변경은 화면을 떠나면 사라진다. 그래서 떠나기 전에 묻는다.
- App Router 에는 화면 이동을 막는 공용 API 가 없다. 앱 안 링크는 문서가 클릭을 먼저 받아서 묻고, 새로고침 · 탭 닫기는 브라우저의 `beforeunload` 확인으로 묻는다.
- 브라우저 뒤로 가기는 묻지 않는다. 뒤로 가기는 기록이 바뀐 뒤에야 알 수 있어서 막으려면 기록 항목을 미리 하나 더 쌓아 두어야 한다.
- 기각: 기록 항목을 하나 더 쌓아 뒤로 가기를 가로채는 안. 브라우저 기록에 화면과 맞지 않는 항목이 남고, App Router 가 관리하는 기록 위에 따로 항목을 얹어야 한다.

### 바인딩 편집기는 승인 검증으로 에러를 표시한다

결정일: 2026-12-12

- 바인딩 검사 규칙(필수 입력 · 조건부 묶음 · 값 식 · 1단계 MakeShop 제한 · 소유자 확인 조합 · HTTP 메서드)은 서버 승인 검증에 있다. 화면에 같은 규칙을 다시 두면 두 곳이 어긋날 수 있다.
- 편집기는 고를 수 없는 값을 후보에서 뺀다(MakeShop 의 `$principal.userId` · 소유자 확인, 쓰기 계약의 응답 경로 소유자 확인). 이미 적힌 값은 지우지 않고 보이고 승인 검증이 알린다.
- 기각: 화면에서 바인딩을 따로 검증하는 안. 규칙이 바뀔 때마다 서버와 화면을 함께 고쳐야 하고 하나를 빠뜨리면 화면은 통과인데 승인이 막힌다.
