---
id: "CLE-SOP-TEMPLATE"
title: "SOP 절차집 템플릿 공유"
type: "feature"
version: 3
status: "approved"
requirements: ["REQ-SOPTEMPLATE-001", "REQ-SOPTEMPLATE-002", "REQ-SOPTEMPLATE-003", "REQ-SOPTEMPLATE-004", "REQ-SOPTEMPLATE-005", "REQ-SOPTEMPLATE-006", "REQ-SOPTEMPLATE-007", "REQ-SOPTEMPLATE-008", "REQ-SOPTEMPLATE-009", "REQ-SOPTEMPLATE-010", "REQ-SOPTEMPLATE-011", "REQ-SOPTEMPLATE-012", "REQ-SOPTEMPLATE-013", "REQ-SOPTEMPLATE-014", "REQ-SOPTEMPLATE-015", "REQ-SOPTEMPLATE-016", "REQ-SOPTEMPLATE-017"]
basis_superseded: false
parent: "CLE-SOP"
ancestors: ["CLE-VISION", "CLE-SOP"]
area: "CLE-SOP"
content_hash: "d214affd5cc42082b5876ae3165c2bd7071e07891490ebe9ab47ff749e233e7e"
read_as: "approved_fallback"
task: "CLE-T-J6SZC1"
source_paths: []
mirror_sha256: "29dd97e191c08331b0e63a0ba86a99c6931624d26d55daa1266b507b1376e12c"
etag: "sha256-139713ee4318c25a3111f37b377ad76aab40389a0b038646fe5743f774b1491c"
---
> 구현 상태: 구현됨 · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

SOP 절차집 템플릿 공유는 승인한 절차집을 템플릿으로 게시하고 다른 워크스페이스에서 그 템플릿으로 새 절차집을 만드는 기능이다. [SOP 에이전트](CLE-SOP.md) 영역의 3단계 기능이다.

지금 템플릿은 서버 코드에 든 [기본 템플릿](CLE-SOP-BOOK.md#템플릿) 하나다. 워크스페이스가 만든 절차집을 옮기려면 사람이 YAML 로 내보내고 다시 가져와야 한다. 어느 절차집에서 왔는지 남지 않고 원본이 바뀌어도 알 수 없다.

### 사용자 가치

- 쇼핑몰을 여러 개 운영하는 회사는 한 곳에서 다듬은 절차집을 다른 쇼핑몰에서도 시작점으로 쓴다.
- 가져다 쓰는 쪽은 자기 정책에 맞게 고치고 따로 승인한다. 원본이 바뀌어도 운영 중인 절차집은 그대로다.
- 게시하는 쪽은 회사 내부 정보가 들어 있을 만한 자리를 한 화면에서 확인한 뒤 내보낸다.

### 용어

| 용어 | 뜻 |
| --- | --- |
| 기본 템플릿 | 서버와 함께 배포하는 템플릿. 모든 워크스페이스가 쓴다 |
| 공유 템플릿 | 워크스페이스가 게시한 템플릿. 게시한 워크스페이스와 공유 대상만 쓴다 |
| 게시 | 절차집의 승인 버전 하나를 복사해 공유 템플릿으로 만들거나 새 게시 버전으로 바꾸는 일 |
| 게시 버전 | 공유 템플릿을 게시할 때마다 1씩 오르는 번호. 절차집의 승인 버전 번호와 다르다 |
| 공유 대상 | 공유 템플릿을 쓸 수 있게 고른 다른 워크스페이스 |
| 게시 거두기 | 공유 템플릿을 지워 더는 쓸 수 없게 하는 일 |

공유 템플릿은 마켓플레이스가 아니다. 누구나 보는 목록, 검색, 평점, 결제가 없다. [마켓플레이스](../CLE-UI/CLE-UI-MARKET.md) 의 요구사항은 이 기능으로 충족되지 않는다.

### 요구사항

- REQ-SOPTEMPLATE-001 WHEN 관리자 이상이 절차집의 최신 승인 버전을 게시하면 THE SYSTEM SHALL 그 버전의 정의를 복사해 게시 버전 1 의 공유 템플릿을 만들고 절차집은 바꾸지 않는다.
- REQ-SOPTEMPLATE-002 WHEN 이미 게시한 절차집을 다시 게시하면 THE SYSTEM SHALL 같은 공유 템플릿의 정의를 바꾸고 게시 버전을 1 올린다.
- REQ-SOPTEMPLATE-003 IF 게시 요청의 승인 버전이 최신이 아니거나 `expectedPublishVersion` 이 지금 게시 버전과 다르면 THEN THE SYSTEM SHALL 409 로 거절하고 아무것도 바꾸지 않는다.
- REQ-SOPTEMPLATE-004 WHEN 게시 화면을 열면 THE SYSTEM SHALL 게시할 승인 버전에서 회사 내부 정보가 들어 있을 만한 자리를 종류별로 모아 값과 함께 보여 준다.
- REQ-SOPTEMPLATE-005 IF 게시 요청에 확인했다는 표시가 없으면 THEN THE SYSTEM SHALL 422 로 거절하고 아무것도 바꾸지 않는다.
- REQ-SOPTEMPLATE-006 WHEN 공유 대상을 더하면 THE SYSTEM SHALL 요청한 사람이 그 워크스페이스에서 편집자 이상인지 확인하고 아니면 그 워크스페이스가 없는 것과 같은 답으로 거절한다.
- REQ-SOPTEMPLATE-007 WHEN 멤버가 템플릿 목록을 열면 THE SYSTEM SHALL 지금 워크스페이스가 게시했거나 공유받은 공유 템플릿만 이름 · 설명 · 게시한 워크스페이스 · 게시 버전 · 만든 뒤 이어야 할 연결과 함께 보여 준다.
- REQ-SOPTEMPLATE-008 WHEN 편집자 이상이 공유 템플릿으로 절차집을 만들면 THE SYSTEM SHALL 지금 게시 버전의 정의를 새 절차집의 초안으로 복사하고 승인 버전은 만들지 않는다.
- REQ-SOPTEMPLATE-009 WHEN 공유 템플릿으로 절차집을 만들면 THE SYSTEM SHALL 정의를 지금 형식으로 다시 검사하고 맞지 않으면 422 로 거절해 절차집을 만들지 않는다.
- REQ-SOPTEMPLATE-010 IF 공유 템플릿이 없거나 지금 워크스페이스와 공유되지 않았으면 THEN THE SYSTEM SHALL 두 경우를 가르지 않고 404 `RESOURCE_NOT_FOUND` 로 답한다.
- REQ-SOPTEMPLATE-011 WHEN 공유 템플릿으로 만든 절차집을 보여 주면 THE SYSTEM SHALL 만들 때의 템플릿 이름과 게시 버전을 보여 주고 더 새로운 게시 버전이 있으면 새 버전이 있다고 알린다.
- REQ-SOPTEMPLATE-012 WHEN 관리자 이상이 게시를 거두면 THE SYSTEM SHALL 공유 템플릿과 공유 대상을 지우고 이미 만든 절차집은 바꾸지 않는다.
- REQ-SOPTEMPLATE-013 WHEN 원본 절차집을 고치거나 지우면 THE SYSTEM SHALL 공유 템플릿의 정의를 바꾸지 않는다.
- REQ-SOPTEMPLATE-014 WHEN 게시한 워크스페이스를 지우면 THE SYSTEM SHALL 그 워크스페이스의 공유 템플릿과 공유 대상을 함께 지우고 다른 워크스페이스가 이미 만든 절차집은 남긴다.
- REQ-SOPTEMPLATE-015 WHEN 공유받은 워크스페이스의 관리자 이상이 공유를 끊으면 THE SYSTEM SHALL 그 워크스페이스만 공유 대상에서 뺀다.
- REQ-SOPTEMPLATE-016 WHEN 게시 · 공유 대상 변경 · 게시 거두기 · 공유 끊기가 끝나면 THE SYSTEM SHALL 그 일을 한 워크스페이스의 감사 로그에 남긴다.
- REQ-SOPTEMPLATE-017 WHEN 공유 템플릿을 저장하면 THE SYSTEM SHALL 공유 템플릿에 통합 연결 · 자격 증명 · 지식 저장소와 워크플로우의 ID · 시나리오 · 보강함 기록 · 대화 기록을 싣지 않는다.

## 권한

역할은 [워크스페이스 멤버와 역할](../CLE-ACCT/CLE-ACCT-WS-MEMBER.md)을 따른다.

| 하는 일 | 필요한 역할 |
| --- | --- |
| 게시할 내용 확인, 게시, 다시 게시, 공유 대상 변경, 게시 거두기, 게시한 템플릿 목록 | 게시하는 워크스페이스의 관리자 이상 |
| 공유 대상에 더하기 | 위 역할과 함께 대상 워크스페이스의 편집자 이상 |
| 템플릿 목록 보기 | 지금 워크스페이스의 멤버 |
| 공유 템플릿으로 절차집 만들기 | 지금 워크스페이스의 편집자 이상 |
| 공유 끊기 | 공유받은 워크스페이스의 관리자 이상 |

- 개인 워크스페이스도 게시하는 쪽과 공유 대상이 될 수 있다. 소유자의 멤버십 행으로 똑같이 판정한다.
- 공유 템플릿은 게시한 사람이 아니라 워크스페이스에 속한다. 게시한 사람이 나가거나 역할이 바뀌어도 공유 템플릿과 공유 대상은 그대로고 그 워크스페이스의 다른 관리자가 관리한다.
- 대상 워크스페이스의 역할은 공유 대상을 더할 때 한 번 확인한다. 그 뒤 역할이 바뀌어도 공유는 이어진다. 원하지 않으면 어느 쪽이든 끊을 수 있다.
- 대상 워크스페이스의 역할은 역할 가드가 보지 않는다. 가드는 지금 워크스페이스 하나만 판정하므로 서비스가 대상마다 멤버십을 확인한다.

## 게시

### 확인할 자리

게시하기 전에 승인 버전의 정의에서 사람이 적은 글과 값을 모아 보여 준다. 화면은 값을 고치거나 지우지 않는다. 고칠 것이 있으면 절차집에서 고쳐 다시 승인한 뒤 게시한다.

| 종류 | 자리 |
| --- | --- |
| 안내 문서 | 제목 · 본문 · 볼 수 있는 역할 |
| 고객에게 하는 말 | 절차의 `unavailable`, `escalateTo` 의 `reason` |
| 절차 설명 | 절차의 이름 · 의미 조건, 필요한 값의 이름 · 설명 · 값 목록과 값 이름 · 기본값, 저장할 값의 이름, 작성 재료(`compose.from`) 가운데 정의에 없는 이름 |
| 조건식 | `condition` · `terminal` · `escalateTo.when` · `outcomeCheck.succeeded` 에 적은 상수와 정의에 없는 이름 |
| 개념 체계 | 클래스의 이름과 속성 이름(식별 속성 · 소유자 속성 포함), 인스턴스의 이름 · 설명, 관계의 이름 · 설명 |
| 도구 계약 | 계약의 설명, 필요한 역할, 입력 · 출력 · 행의 값 이름과 값 목록, 소유자 확인에 쓰는 속성 |
| HTTP 바인딩 | 경로, 경로 · 쿼리 · 본문의 고정 값, 쿼리 · 본문 입력의 이름, 응답 예시 |
| 이메일 바인딩 | 받는 주소, 제목, 본문 |
| 웹훅 바인딩 | 본문의 고정 값, 본문 입력의 이름, 응답 예시 |
| MCP 바인딩 | 도구 이름, 고정 값, 입력의 이름, 입력 규격, 응답 예시 |
| [워크플로우 바인딩](CLE-SOP-TOOL-SERVICE-WF.md) | 이름표, 고정 값, 입력의 이름, 응답 예시 |
| 쇼핑몰 바인딩 | 입력의 고정 값 |

- 자리마다 그 글이 있는 곳을 절차 · 도구 계약 · 클래스 같은 요소의 ID 로 알린다. ID 도 사람이 짓는 이름이라 회사 안의 말이 들어 있을 수 있다. 다른 글이 없는 요소도 ID 는 보여 준다.
- 다른 요소나 값을 가리키는 이름과 값 식(`$` 로 시작하는 참조), 형식이 정한 값은 보여 주지 않는다. 가리키는 대상의 자리에서 이미 보인다. 조건식과 작성 재료에서 정의에 없는 값을 가리키는 이름은 보여 준다. 승인할 때는 경고만 하고 다른 자리에서는 보이지 않는 이름이다.
- 정의 형식의 필드마다 「보여 준다」와 「보여 주지 않는다」 가운데 하나를 코드의 표에 적는다. 표에 없는 필드가 있으면 테스트가 실패한다. 형식에 필드를 더한 사람이 이 표를 빠뜨리지 않게 하려는 것이다.
- 자동으로 찾아 지우는 기능은 없다. 무엇이 내부 정보인지는 회사마다 다르다.

### 게시하기

1. 이름(100자 이하)과 설명(500자 이하)을 적는다. 처음 값은 절차집의 이름과 설명이고 길이를 넘는 뒷부분은 자른다.
2. 확인할 자리를 보고 「확인했습니다」에 표시한다.
3. 공유 대상을 고른다. 고르지 않으면 지금 워크스페이스에서만 쓴다. 최대 50곳이다.
4. 게시한다. 게시한 워크스페이스의 이름이 공유 대상에 보인다고 같은 화면에서 알린다.

- 최신 승인 버전만 게시한다. 초안과 옛 승인 버전은 게시하지 못한다.
- 게시 요청은 확인한 승인 버전의 번호를 함께 보낸다. 그 사이에 새 버전이 승인됐으면 409 로 거절한다. 확인하지 않은 내용이 게시되지 않게 한다.
- 다시 게시하면 정의 · 이름 · 설명이 바뀌고 게시 버전이 오른다. 이전 게시 버전의 정의는 남기지 않는다. 같은 승인 버전을 다시 게시해도 게시 버전이 오른다.
- 동시에 두 번 게시하면 하나만 성공한다. `expectedPublishVersion` 을 조건으로 한 번에 갱신한다.
- 공유 대상만 바꿀 때는 게시 버전이 오르지 않는다.

### 게시 거두기

- 공유 템플릿을 지운다. 확인 창에서 되돌릴 수 없고 이미 만든 절차집은 그대로라고 알린다.
- 거둔 뒤 같은 절차집을 다시 게시하면 새 공유 템플릿이고 게시 버전은 1 부터다. 전에 만든 절차집과는 이어지지 않는다.
- 잘못 게시한 내용을 없애는 방법도 이것이다. 이미 만들어진 절차집에 복사된 내용은 지우지 못한다고 확인 창에서 알린다.

## 공유 템플릿으로 만들기

- 만들기 창의 템플릿 목록을 「기본 템플릿」과 「공유 템플릿」으로 나눈다. 공유 템플릿이 없으면 두 번째 묶음은 보이지 않는다. 고를 템플릿이 하나뿐이면 지금처럼 미리 골라 두고 둘 이상이면 고르지 않은 채로 연다.
- 늘 지금 게시 버전으로 만든다. 옛 게시 버전은 고를 수 없다.
- 정의는 [초안을 저장할 때](CLE-SOP-BOOK.md#초안)와 같은 방식으로 다시 정규화한다. 지금 서버가 읽지 못하는 형식이면 422 로 거절하고 만들지 않는다. 화면은 게시한 쪽에서 다시 게시해야 한다고 알린다. 만드는 사람은 그 정의를 고칠 수 없어서 [YAML 을 가져올 때](CLE-SOP-BOOK-UI-API.md)의 형식 에러와 안내가 다르다. 서버를 차례로 배포하는 동안 새 서버가 게시한 정의를 옛 서버가 읽는 경우가 여기에 든다.
- 정의에는 연결 · 지식 저장소 · 워크플로우의 ID 가 없다. 만든 쪽이 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)의 설정에서 자기 워크스페이스의 것을 고른다. 고르지 않았을 때의 경고와 실행 결과는 노드의 기존 규칙을 따른다. 무엇을 골라야 하는지는 목록에서 알 수 있다. 바인딩에 쓰인 서비스 유형, 워크플로우 바인딩의 이름표, 지식 저장소를 찾는지가 나온다.
- 만든 절차집은 원본과 따로 고치고 따로 승인한다. 승인 검증과 임베딩은 만든 워크스페이스의 설정으로 한다.

### 새 버전 알림

- 절차집 목록과 상세에 「템플릿: 이름 (게시 버전 N)」을 보여 준다. 공유가 이어지고 있고 지금 게시 버전이 더 크면 「새 버전 있음」을 함께 보여 준다.
- 합치기는 없다. 새 버전을 쓰려면 새 절차집을 만들고 고친 내용을 사람이 옮긴다.
- 공유가 끊겼거나 게시를 거뒀으면 만들 때의 이름과 게시 버전만 남고 새 버전은 알리지 않는다.

## 데이터 모델

### `procedure_book_shared_template`

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `id` | UUID | PK |
| `workspace_id` | UUID | FK → Workspace (CASCADE). 게시한 워크스페이스 |
| `procedure_book_id` | UUID? | FK → ProcedureBook (SET NULL, 같은 워크스페이스). 원본 절차집. 지우면 비고 다시 게시할 수 없다 |
| `name` · `description` | Varchar(100) · Varchar(500)? | 공유 대상에 보이는 이름과 설명 |
| `publish_version` | Integer | 게시 버전. 1 부터 |
| `approved_version` | Integer | 게시한 승인 버전의 번호 |
| `definition` | JSONB | 게시한 정의의 사본 |
| `services` · `workflow_labels` | Text[] · Text[] | 바인딩에 쓰인 서비스 유형, 워크플로우 바인딩의 이름표. 목록에서 정의를 읽지 않으려고 따로 둔다 |
| `uses_knowledge_base` | Boolean | 지식 저장소에서 찾는 안내 문서 검색 계약이 있는지. 따로 두는 이유는 위와 같다 |
| `published_by` | UUID | FK → User (NO ACTION). 마지막으로 게시한 사람 |
| `published_at` | TimestampTZ | 마지막 게시 시각 |
| `created_at` · `updated_at` | TimestampTZ | 공통 컬럼 |

- `procedure_book_id` 에 부분 UNIQUE(`IS NOT NULL`)를 둔다. 절차집 하나에 공유 템플릿은 하나다.
- 원본 절차집 참조는 부모의 `(id, workspace_id)` 를 가리키는 [복합 FK](../CLE-PLAT/CLE-PLAT-DATA-FK.md) 다. 원본을 지우면 `procedure_book_id` 만 비운다.
- `(workspace_id, published_at DESC)` 인덱스를 둔다. 목록과 워크스페이스 삭제가 쓴다. 사용자를 가리키는 FK 에는 [다른 SOP 테이블](../CLE-PLAT/CLE-PLAT-DATA-INDEX.md)과 같은 이유로 인덱스를 두지 않는다.

### `procedure_book_shared_template_target`

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `template_id` | UUID | FK → `procedure_book_shared_template` (CASCADE) |
| `workspace_id` | UUID | FK → Workspace (CASCADE). 공유 대상 |
| `shared_by` | UUID | FK → User (NO ACTION) |
| `created_at` | TimestampTZ | 공유한 시각 |

PK 는 `(template_id, workspace_id)` 다. 공유받은 목록을 찾는 `(workspace_id)` 인덱스를 둔다.

### `procedure_book` 에 더하는 컬럼

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `shared_template_id` | UUID? | FK → `procedure_book_shared_template` (SET NULL) |
| `shared_template_name` | Varchar(100)? | 만들 때의 템플릿 이름 |
| `shared_template_publish_version` | Integer? | 만들 때의 게시 버전 |

- `shared_template_id` 는 다른 워크스페이스의 행을 가리킬 수 있어서 복합 FK 로 막지 않는다. 만들 때 서버가 공유 여부를 확인하고 채운다. 만든 뒤에는 바꾸는 API 가 없다.
- `shared_template_id` 에 부분 인덱스(`IS NOT NULL`)를 둔다. 게시를 거둘 때 `SET NULL` 이 찾는 행이다.
- 기본 템플릿으로 만든 절차집은 지금처럼 `template_key` 만 쓴다. 두 가지를 함께 갖는 절차집은 없다.

## API

모두 현재 워크스페이스 기준이다.

| 메서드 · 경로 | 역할 | 하는 일 |
| --- | --- | --- |
| `GET /api/procedure-book-templates` | 뷰어 | 기본 템플릿 목록. 응답은 바뀌지 않는다 |
| `GET /api/shared-procedure-book-templates` | 뷰어 | 게시했거나 공유받은 공유 템플릿 목록 |
| `GET /api/shared-procedure-book-templates/:templateId` | 관리자 | 지금 워크스페이스가 게시한 템플릿 하나와 공유 대상 |
| `GET /api/procedure-books/:id/publish-review-items` | 관리자 | 최신 승인 버전의 번호와 확인할 자리 |
| `POST /api/procedure-books/:id/publish` | 관리자 | 게시하거나 다시 게시. 공유 템플릿을 새로 만들면 201, 이미 있던 것을 바꾸면 200 이다 |
| `PATCH /api/shared-procedure-book-templates/:templateId` | 관리자 | 공유 대상 바꾸기. 본문은 `{ addWorkspaceIds?, removeWorkspaceIds? }` 다 |
| `DELETE /api/shared-procedure-book-templates/:templateId` | 관리자 | 게시 거두기. 204 |
| `POST /api/shared-procedure-book-templates/:templateId/leave` | 관리자 | 공유받은 쪽에서 공유 끊기. 200 과 `{ ok: true }` |
| `POST /api/procedure-books` | 편집자 | `sharedTemplateId` 를 받는다. `templateKey` · `files` 와 함께 주면 400 `VALIDATION_ERROR` 다 |

- 에러 코드의 접두는 `PROCEDURE_BOOK_SHARED_TEMPLATE_` 다. 아래에는 뒷부분만 적는다. 기본 템플릿에는 쓰지 않는다.
- 게시 본문은 `{ approvedVersion, expectedPublishVersion, name, description?, reviewed, addWorkspaceIds?, removeWorkspaceIds? }` 다. 처음 게시할 때 `expectedPublishVersion` 은 `null` 이다. 이름과 설명이 길이를 넘으면 400 `VALIDATION_ERROR` 다. `description` 을 생략하거나 `null` 로 주면 설명이 없다. 다시 게시할 때도 전에 있던 설명이 지워지므로 화면은 늘 지금 설명을 보낸다.
- `reviewed` 가 `true` 가 아니면 422 `…_REVIEW_REQUIRED` 다. `details` 는 없다.
- 승인 버전이 최신이 아니거나 게시 버전이 다르면 409 `…_VERSION_CONFLICT` 와 `details: { approvedVersion, publishVersion }` 이다. 두 값은 지금 값이다. 게시한 템플릿이 없으면 `publishVersion` 은 `null` 이다. 어느 쪽이 달라도 화면은 확인할 자리를 다시 불러오므로 코드를 나누지 않는다.
- 승인 버전이 없는 절차집은 409 `…_SOURCE_NOT_APPROVED` 다. `details` 는 없다.
- 공유 템플릿의 정의가 지금 형식에 맞지 않아 절차집을 만들 수 없으면 422 `…_DEFINITION_INVALID` 다. `details` 는 없다. 어긋난 자리는 서버 로그에만 남긴다.
- 공유 대상은 더할 것과 뺄 것만 보낸다([근거](#공유-대상은-더할-것과-뺄-것만-보낸다)). 두 목록은 생략할 수 있고 `null` 이나 UUID 가 아닌 값은 400 `VALIDATION_ERROR` 다. 겹친 값은 하나로 센다. 이미 있는 대상을 더하거나 없는 대상을 빼는 것은 무시한다. 같은 워크스페이스가 두 목록에 함께 있으면 400 `VALIDATION_ERROR` 다. 바꾼 뒤의 대상이 50곳을 넘으면 422 `…_TARGET_LIMIT_EXCEEDED` 와 `details: { limit }` 이고 아무것도 바꾸지 않는다.
- 공유 대상에 더할 수 없는 워크스페이스가 있으면 422 `…_TARGET_NOT_ALLOWED` 와 `details: { workspaceIds }` 다. 없는 워크스페이스와 권한이 없는 워크스페이스를 가르지 않는다. 하나라도 있으면 아무것도 바꾸지 않는다.
- 목록은 기본 템플릿 목록처럼 [고정 목록](../CLE-API/CLE-API-CONV-RESP.md#53-고정-목록-응답) `{ data: { items } }` 다. 한 워크스페이스에서 보이는 템플릿은 많아야 수십 건이다. 마지막 게시 시각이 늦은 것부터 준다. 항목은 `{ id, name, description, publisherName, publishVersion, publishedAt, services, workflowLabels, usesKnowledgeBase, owned }` 다. `procedureBookId`(원본 절차집)와 `shareCount`(공유 대상 수)도 모든 항목에 있다. 공유받은 항목(`owned: false`)에서는 둘 다 `null` 이고 게시한 항목에서 원본을 지웠으면 `procedureBookId` 만 `null` 이다.
- 게시와 공유 대상 바꾸기는 관리자 조회와 같은 모양으로 답한다. 목록 항목에 `shares: [{ workspaceId, workspaceName }]` 를 더한 것이다.
- `:templateId` 는 역할에 맞는 쪽에서만 찾는다. 조회 · 변경 · 게시 거두기는 게시한 워크스페이스에서, 끊기는 공유받은 워크스페이스에서 찾고 없으면 404 `RESOURCE_NOT_FOUND` 다.
- `shares` 에서 요청한 사람이 속하지 않은 워크스페이스는 `workspaceName` 이 `null` 이다. 화면은 「내가 속하지 않은 워크스페이스」로 보여 주고 뺄 수 있게 한다. 이미 있는 대상을 그대로 두거나 빼는 데는 대상 쪽 역할이 필요 없다.
- 지금 워크스페이스를 공유 대상으로 주면 무시한다. 게시한 워크스페이스는 늘 쓸 수 있다.
- 절차집 목록과 상세 응답에 `sharedTemplate: { name, publishVersion, currentPublishVersion }` 을 더한다. 공유 템플릿으로 만들지 않았으면 `sharedTemplate` 이 `null` 이고 공유가 끊겼으면 `currentPublishVersion` 이 `null` 이다.
- 공유 템플릿의 정의를 그대로 돌려주는 API 는 없다. 내용을 보려면 절차집을 만든다.

### 다른 워크스페이스를 가리키는 두 필드

본문의 `sharedTemplateId` 와 `addWorkspaceIds` 는 다른 워크스페이스의 행을 가리킨다. [참조의 소속](../CLE-PLAT/CLE-PLAT-DATA-REFSCOPE.md#참조의-소속)의 예외다.

| 필드 | 대신 하는 검사 | 거절 |
| --- | --- | --- |
| 절차집 만들기의 `sharedTemplateId` | 지금 워크스페이스가 게시했거나 공유받은 템플릿인지 | 404 `RESOURCE_NOT_FOUND` |
| 게시와 공유 대상 바꾸기의 `addWorkspaceIds` | 새로 더하는 대상마다 요청한 사람이 편집자 이상인지 | 422 `…_TARGET_NOT_ALLOWED` |

- `removeWorkspaceIds` 는 이미 있는 대상에서 찾기만 하고 저장하지 않아서 예외에 들지 않는다.
- 검사와 저장은 한 트랜잭션에서 한다.
- 게시 거두기나 공유 끊기와 절차집 만들기가 겹치면 먼저 끝난 쪽을 따른다. 만들기는 공유 템플릿 행을 잠그고 읽는다.

## 화면

- 절차집 상세에 관리자 이상에게 「템플릿으로 게시」를 보여 준다. 승인 버전이 없으면 비활성으로 두고 이유를 알린다. 이미 게시했으면 「새 버전 게시」다.
- 절차집 목록에서 관리자 이상에게 「게시한 템플릿」을 보여 준다. 이름 · 게시 버전 · 공유 대상 수 · 원본 절차집을 보여 주고 공유 대상 변경과 게시 거두기를 여기서 한다. 원본을 지운 템플릿도 여기에 남는다.
- 만들기 창의 공유 템플릿마다 게시한 워크스페이스 · 설명 · 게시 시각과 만든 뒤 이어야 할 것(서비스 유형 · 워크플로우 이름표 · 지식 저장소)을 보여 준다. 관리자 이상에게는 「공유 끊기」를 보여 준다.
- 절차집을 지우는 확인 창에서 게시한 템플릿은 지워지지 않는다고 알린다.

## 감사 로그

| 액션 | 남기는 워크스페이스 | `details` |
| --- | --- | --- |
| `procedure_book_shared_template.published` | 게시한 곳 | `procedureBookId`, `approvedVersion`, `publishVersion`, `shareWorkspaceIds` |
| `procedure_book_shared_template.targets_updated` | 게시한 곳 | `addedWorkspaceIds`, `removedWorkspaceIds` |
| `procedure_book_shared_template.withdrawn` | 게시한 곳 | `procedureBookId`(원본을 지웠으면 `null`), `publishVersion` |
| `procedure_book_shared_template.left` | 공유받은 곳 | `publishVersion` |

`resource_type` 은 `procedure_book_shared_template` 이고 `resource_id` 는 템플릿 ID 다. 정의의 내용은 감사 로그에 싣지 않는다. `shareWorkspaceIds` 는 게시한 뒤의 공유 대상 전체다. `targets_updated` 에는 실제로 더하거나 뺀 것만 싣고 바뀐 것이 없으면 남기지 않는다. 공유받은 곳에서 템플릿으로 절차집을 만드는 일은 지금의 절차집 만들기처럼 감사 로그에 남기지 않는다.

## 배포

- 마이그레이션을 먼저 돌리고 서버를 배포한다. 두 테이블과 `procedure_book` 의 새 컬럼은 비어 있는 상태로 시작한다. 이미 있는 `procedure_book` 의 인덱스는 `CREATE INDEX CONCURRENTLY` 로 따로 만들고 FK 는 `NOT VALID` 로 더한 뒤 다음 파일에서 검증한다.
- 서버를 모두 배포한 뒤 화면을 배포한다. 옛 서버는 새 경로에 404 로 답한다.

## 남은 과제

- 옛 게시 버전 보기와 두 버전의 차이 보기
- 새 게시 버전을 이미 만든 절차집에 합치기
- 시나리오를 템플릿과 함께 옮기기
- 조직이 다른 회사끼리의 공유와 공개 목록

## 구현 위치

- `codebase/backend/src/modules/sop/book/procedure-book-review-items.ts`: 확인할 자리 모으기
- `codebase/backend/src/modules/sop/book/procedure-book-review-fields.ts`: 정의 형식의 필드마다 보여 줄지 감출지 적은 표
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-publish.service.ts`: 확인할 자리 조회와 게시
- `codebase/backend/src/modules/sop/procedure-books/procedure-books.service.ts`: 공유 템플릿으로 만들기
- `codebase/backend/src/modules/sop/shared-templates/**`: 목록 · 조회 · 공유 대상 바꾸기 · 게시 거두기 · 공유 끊기, 두 테이블의 엔티티
- `codebase/backend/migrations/V175__procedure_book_shared_template.sql`: 두 테이블
- `codebase/backend/migrations/V176__procedure_book_shared_template_source.sql` ~ `codebase/backend/migrations/V178__procedure_book_shared_template_source_index.sql`: `procedure_book` 의 새 컬럼 · FK · 인덱스
- `codebase/frontend/src/lib/api/shared-procedure-book-templates.ts` · `codebase/frontend/src/components/procedure-book/use-shared-templates.ts`: 화면의 API 호출
- `codebase/frontend/src/components/procedure-book/publish-template-button.tsx` · `codebase/frontend/src/components/procedure-book/publish-template-dialog.tsx` · `codebase/frontend/src/components/procedure-book/use-publish-template.ts`: 게시 버튼과 게시 창
- `codebase/frontend/src/components/procedure-book/shared-template-review-items.tsx` · `codebase/frontend/src/components/procedure-book/shared-template-targets.tsx`: 확인할 자리와 공유 대상 고르기
- `codebase/frontend/src/components/procedure-book/published-templates-dialog.tsx` · `codebase/frontend/src/components/procedure-book/shared-template-confirm-dialog.tsx`: 게시한 템플릿 창, 게시 거두기 · 공유 끊기 확인 창
- `codebase/frontend/src/components/procedure-book/template-picker.tsx` · `codebase/frontend/src/components/procedure-book/shared-template-origin.tsx`: 만들기 창의 템플릿 목록, 절차집의 출처와 새 버전 표시
- `codebase/backend/test/sop-shared-template.e2e-spec.ts` · `codebase/backend/test/sop-shared-template-store.e2e-spec.ts`: 전체 흐름과 겹친 요청

## Rationale

### 게시한 사람이 속한 워크스페이스에만 공유한다

결정일: 2026-12-26

- 여러 쇼핑몰을 운영하는 회사가 자기 워크스페이스 사이에서 옮기는 것이 이 기능의 목적이다.
- 대상에서 편집자 이상인 사람은 지금도 YAML 을 가져와 같은 절차집을 만들 수 있다. 공유는 그보다 많은 것을 허용하지 않는다.
- 기각: 전체 공개. 절차집에는 회사의 응대 정책과 내부 API 경로가 들어 있다. 실수로 공개했을 때 되돌릴 수 없다.
- 기각: 대상 워크스페이스의 ID 나 초대 링크로 공유하는 안. 속하지 않은 워크스페이스의 목록에 글을 넣을 수 있게 된다.
- 기각: 대상에서 뷰어인 사람도 더하게 하는 안. 뷰어는 그 워크스페이스에 절차집을 만들 수 없는데 목록에는 템플릿을 넣게 된다.

### 게시는 관리자 이상이 한다

결정일: 2026-12-26

- 절차집 내보내기는 뷰어도 할 수 있어서 게시가 새로운 유출 경로는 아니다. 그래도 게시는 한 번의 파일 전달과 다르다. 대상 워크스페이스의 모든 멤버에게 계속 보이고 새 버전이 이어서 전달된다.
- 승인은 편집자가 한다. 승인은 자기 워크스페이스 안의 일이고 게시는 밖으로 내보내는 일이라 역할을 다르게 둔다.
- 기각: 편집자도 게시하게 하는 안. 위 이유로 받지 않는다.

### 내용을 복사하고 최신 게시본만 남긴다

결정일: 2026-12-26

- 원본을 가리키기만 하면 원본을 고칠 때마다 대상에 보이는 내용이 바뀌고 확인 절차를 건너뛴다.
- 옛 게시 버전의 정의는 아무도 볼 수 없으므로 남기지 않는다. 잘못 게시한 내용이 서버에 남는 일도 막는다. 누가 언제 몇 번째 승인 버전을 게시했는지는 감사 로그로 찾는다. 내용은 원본의 승인 버전에 있다. 원본을 지웠거나 감사 로그의 보존 기간이 지났으면 찾을 수 없다.
- 기각: 게시 버전마다 행을 두는 안. 옛 버전을 보거나 고르는 기능이 없어서 쓰이지 않는다. 필요해지면 테이블을 더한다.
- 기각: 거둔 템플릿을 상태로만 표시하고 남기는 안. 내용을 없애려고 거두는 경우에 내용이 남는다.

### 확인할 자리를 보여 주고 사람이 판단한다

결정일: 2026-12-26

- 무엇이 내부 정보인지는 회사마다 다르다. 자동 검사가 통과했다고 하면 사람이 보지 않게 된다.
- 응답 예시를 자동으로 비우면 가져다 쓰는 쪽의 승인 검증이 오류로 막힌다([바인딩 검사 「오류」](CLE-SOP-BOOK-CHECK.md#오류)). 값을 고칠지는 게시하는 사람이 정한다.
- 기각: 게시 화면에서 값을 바로 고치는 안. 승인하지 않은 내용이 게시된다.

### 「설치」 대신 「템플릿으로 만들기」라고 쓴다

결정일: 2026-12-26

- 「설치」는 이미 외부 마켓 앱의 설치([통합 용어](../CLE-GLOSSARY-INT.md))와 [마켓플레이스](../CLE-UI/CLE-UI-MARKET.md) 템플릿의 설치에 쓰는 말이다. 기본 템플릿에서도 「템플릿으로 만들기」를 쓴다.

### 원본을 지워도 공유 템플릿은 남긴다

결정일: 2026-12-26

- 가져다 쓰는 쪽은 원본이 있는지 알 수 없다. 원본을 정리했다고 다른 워크스페이스의 템플릿이 사라지면 까닭을 찾기 어렵다.
- 없애려면 게시를 거둔다. 절차집 삭제는 편집자도 하고 게시 거두기는 관리자가 한다.
- 기각: 원본과 함께 지우는 안. 편집자의 삭제가 관리자의 게시를 거두게 된다.

### 두 필드는 참조의 소속 규칙에서 뺀다

결정일: 2026-12-26

- 이 기능은 워크스페이스 사이에서 옮기는 것이라 두 필드가 다른 워크스페이스를 가리키는 것이 정상이다. 막으려던 것은 권한 없는 행을 가리키는 일이고 위 표의 검사가 그것을 막는다. 대상 쪽 역할은 더할 때만 확인한다. 더한 사람이 나중에 그 워크스페이스를 떠나도 공유는 이어진다. 원하지 않으면 어느 쪽이든 끊을 수 있다.
- `sharedTemplateId` 를 400 이 아니라 404 로 거절한다. 공유받지 않은 템플릿은 그 워크스페이스에 없는 것과 같다. 목록에서 고르는 사이에 게시가 거둬지는 경우가 가장 흔하다.
- `addWorkspaceIds` 는 422 다. 본문의 형식은 맞고 요청한 사람의 역할이 모자란 경우다. 여러 개 가운데 어느 것이 걸렸는지 알려야 고칠 수 있다.
- 기각: 요청마다 대상 워크스페이스로 전환해 거기서 받아 오게 하는 안. 받는 쪽이 게시한 워크스페이스의 템플릿을 고르려면 그쪽 목록을 봐야 해서 같은 예외가 생긴다.

### 공유 템플릿의 정의가 맞지 않으면 422 로 거절한다

결정일: 2026-12-26

- 요청 본문은 맞고 저장된 정의가 문제라서 만드는 사람이 요청을 고쳐 풀 수 없다. 게시한 쪽이 다시 게시해야 한다.
- 기각: YAML 을 가져올 때의 형식 에러(400)와 같은 코드를 쓰는 안. 그 코드는 보낸 내용을 고치라는 뜻이다.

### 공유 대상은 더할 것과 뺄 것만 보낸다

결정일: 2026-12-27

- 화면을 열어 둔 동안 공유받은 쪽이 공유를 끊을 수 있다. 목록 전체를 보내면 옛 화면의 저장이 끊은 워크스페이스를 다시 더한다. 끊은 쪽은 그 사실을 모른다.
- 기각: 공유 대상에도 버전을 두고 다르면 409 로 거절하는 안. 두 사람이 서로 다른 대상을 고치는 흔한 경우까지 막는다.
