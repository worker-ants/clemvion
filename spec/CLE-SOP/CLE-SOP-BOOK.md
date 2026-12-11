---
id: "CLE-SOP-BOOK"
title: "절차집"
type: "feature"
version: 4
status: "approved"
requirements: ["REQ-SOPBOOK-001", "REQ-SOPBOOK-002", "REQ-SOPBOOK-003", "REQ-SOPBOOK-004", "REQ-SOPBOOK-005", "REQ-SOPBOOK-006", "REQ-SOPBOOK-007", "REQ-SOPBOOK-008", "REQ-SOPBOOK-009", "REQ-SOPBOOK-010", "REQ-SOPBOOK-011", "REQ-SOPBOOK-012", "REQ-SOPBOOK-013", "REQ-SOPBOOK-014", "REQ-SOPBOOK-015", "REQ-SOPBOOK-016", "REQ-SOPBOOK-017", "REQ-SOPBOOK-018", "REQ-SOPBOOK-019", "REQ-SOPBOOK-020", "REQ-SOPBOOK-021", "REQ-SOPBOOK-022", "REQ-SOPBOOK-023", "REQ-SOPBOOK-024", "REQ-SOPBOOK-025", "REQ-SOPBOOK-026", "REQ-SOPBOOK-027", "REQ-SOPBOOK-028", "REQ-SOPBOOK-029", "REQ-SOPBOOK-030", "REQ-SOPBOOK-031", "REQ-SOPBOOK-032", "REQ-SOPBOOK-033", "REQ-SOPBOOK-034", "REQ-SOPBOOK-035", "REQ-SOPBOOK-036", "REQ-SOPBOOK-037", "REQ-SOPBOOK-038", "REQ-SOPBOOK-039", "REQ-SOPBOOK-040"]
basis_superseded: false
parent: "CLE-SOP"
ancestors: ["CLE-VISION", "CLE-SOP"]
area: "CLE-SOP"
content_hash: "20b7d4eb427b95e6913daf28af526ee5765363e1617e9db8a3353900fbc66914"
read_as: "approved_fallback"
task: "CLE-T-610C0P"
source_paths: []
mirror_sha256: "738c2185397e595599d563f117b6ddbf9715fe71d4c4558dbde921bd86acfb8c"
etag: "sha256-ebf099624400f3e5882da31bacae0a7ff0fbee2fe557abbe5f796f03971b0e37"
---
## 개요

절차집은 [SOP 에이전트](CLE-SOP.md) 영역의 워크스페이스 자원이다. 고객 요청을 처리하는 절차와 그 절차가 쓰는 개념 · 도구 계약 · 바인딩 · 안내 문서를 한 묶음으로 정의하고 승인한다. [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)는 절차집을 골라 그 최신 승인 버전으로 대화를 진행한다.

이 문서는 절차집 자원과 권한, 저장 구조, 초안에서 승인 버전까지의 생애를 정하고 요구사항을 모은다. 정의 형식 · 승인 검증 항목 · 화면과 API 는 「하위 문서」 절의 세 문서가 정한다. 아래 내용은 다른 문서가 정한다.

- 진행 중인 대화가 새 승인 버전을 쓰기 시작하는 시점, 옛 버전에서 받은 확인의 처리, 개념 · 절차 임베딩으로 후보를 추리는 규칙: [SOP 턴 처리 — 요청 건과 절차 진행](CLE-SOP-TURN-CASE.md)
- 바인딩을 실행하는 규칙(입력 · 출력 매핑, 소유자 대조, 에러 분류): [SOP 도구 실행기](CLE-SOP-TOOL.md)
- 노드에서 연결을 고르는 화면과 저장 검사, 승인 버전이 없을 때의 노드 결과: [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)
- 2 · 3단계 기능(보강함, 작성 어시스턴트, 지식 저장소 연결, 템플릿 공유 등): [SOP 에이전트 「범위 밖」](CLE-SOP.md#범위-밖)

## 용어

| 용어 | 뜻 |
| --- | --- |
| 절차집 (`ProcedureBook`) | 아래 정의를 담는 워크스페이스 자원. 초안 한 벌과 승인 버전 여러 개로 이뤄진다 |
| 절차 (`procedure`) | 고객 요청 하나를 처리하는 단위. 필요한 값, 값을 얻는 단계, 실행할 도구, 자동화 수준, 종료 조건, 이어지는 절차를 적는다. agent-demo 의 DAG 모델에 해당한다 |
| 개념 (`concept`) | 고객 발화를 분류하는 후보. 개념 체계(`ontology`)에서 분류용 클래스에 속한 인스턴스다. 「해당 없음」은 시스템이 늘 더한다 |
| 개념 · 절차 · 안내 문서 임베딩 | 승인 때 개념 · 진입 절차 · 안내 문서마다 계산해 승인 버전에 저장한 벡터. 턴 처리가 분류 후보와 진입 절차 후보를 추릴 때, 안내 문서 검색이 찾을 때 쓴다 |
| 도구 계약 (`tool contract`) | 절차가 부르는 도구의 입력 · 출력 규격, 접근 권한, 부수효과 종류 |
| 바인딩 (`binding`) | 도구 계약을 Cafe24 · MakeShop operation 이나 HTTP 요청에 잇는 구현 |
| 안내 문서 (`guide`) | 응답을 쓸 때 넣거나 검색하는 정책 · 안내 글. 1단계에는 절차집 안에 둔다 |
| 초안 | 편집 중인 정의. 절차집마다 한 벌이고 실행에 쓰지 않는다 |
| 승인 버전 (`vN`) | 승인 검증을 통과해 저장한 불변 정의. 절차집마다 1부터 번호를 붙인다 |

## 자원과 권한

절차집은 워크스페이스에 속한다. 다른 워크스페이스의 절차집은 없는 것으로 보고 404 `RESOURCE_NOT_FOUND` 로 답한다. 역할 구분은 [지식 저장소 관리](../CLE-KB/CLE-KB-MANAGE.md)와 같다.

| 동작 | 소유자 · 관리자 · 편집자 | 뷰어 |
| --- | --- | --- |
| 목록 · 상세 · 버전 이력 · 옛 버전 보기 · 내보내기 · 사용처 조회 | 가능 | 가능 |
| 만들기 · 이름 수정 · 초안 저장 · 가져오기 · 검증 · 승인 · 옛 버전 불러오기 · 삭제 | 가능 | 403 `EDITOR_REQUIRED` |

멤버가 아닌 요청은 역할 가드가 403 `NOT_A_MEMBER` 로 거절한다([API 인가](../CLE-ACCT/CLE-ACCT-WS-AUTHZ.md)).

절차집에는 연결(통합 인스턴스)이 없다. 바인딩에는 서비스 유형과 operation 만 적고 어느 연결을 쓸지는 노드 설정에서 고른다. 그래서 절차집을 보거나 고칠 때 통합 권한을 따지지 않는다. 노드 작성자가 고른 연결을 쓸 수 있는지는 노드 저장 · 실행 때 [통합 사용 판정](../CLE-INT/CLE-INT-MANAGE-USE.md)으로 본다.

## 저장 구조

### `procedure_book`

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `id` | uuid | 절차집 ID |
| `workspace_id` | uuid | 소속 워크스페이스. DB FK CASCADE 라 워크스페이스를 지우면 함께 지운다 |
| `name` | varchar(100) | 표시 이름. 1~100자 |
| `description` | text, null | 설명 |
| `draft` | jsonb | 초안 정의. 형식은 [정의 형식](CLE-SOP-BOOK-SCHEMA.md) |
| `draft_revision` | integer | 초안을 바꿀 때마다 1씩 오른다. 만들 때 1 |
| `template_key` | varchar(64), null | 템플릿으로 만들었으면 그 키 |
| `created_by` · `updated_by` | uuid | 만든 사람 · 마지막으로 고친 사람. FK NO ACTION |
| `created_at` · `updated_at` | timestamptz | 만든 시각 · 고친 시각 |

### `procedure_book_version`

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `id` | uuid | 승인 버전 ID. 노드 실행과 절차 추적이 기록한다 |
| `procedure_book_id` | uuid | 절차집. DB FK CASCADE 라 절차집을 지우면 함께 지운다 |
| `version` | integer | 1부터. (`procedure_book_id`, `version`) 유일 |
| `definition` | jsonb | 승인한 정의 원본. 옛 버전 보기 · 내보내기 · 불러오기에 쓴다 |
| `compiled` | jsonb | 상속을 풀고 시스템 개념을 더한 실행용 정의. 턴 처리와 도구 실행기는 이것을 읽는다 |
| `services` | text[] | 바인딩이 쓰는 서비스 유형(`cafe24` · `makeshop` · `http`). 노드 설정이 서비스 유형마다 연결 칸을 그리는 근거다([SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)) |
| `warnings` | jsonb | 승인 때 남은 경고 |
| `embedding_config_id` | uuid | 아래 세 임베딩을 계산한 모델 설정. 승인 때의 워크스페이스 기본 임베딩 설정이다. FK 를 걸지 않아 설정을 지워도 값이 남는다 |
| `embedding_model` | varchar(200) | 그 임베딩 모델 ID |
| `concept_embeddings` | jsonb | 개념 ID → 벡터. 시스템 개념 `NONE` 은 분류 후보 끝에 늘 붙으므로 넣지 않는다([LLM 연산](CLE-SOP-TURN-LLM.md#연산)) |
| `procedure_embeddings` | jsonb | 진입 절차 ID → 벡터 |
| `guide_embeddings` | jsonb | 안내 문서 ID → 벡터 |
| `source_revision` | integer | 승인한 초안의 `draft_revision`. 최신 승인 버전의 이 값과 `draft_revision` 이 다르면 승인 뒤 초안이 바뀐 것이다 |
| `note` | varchar(500), null | 승인 메모 |
| `approved_by` · `approved_at` | uuid · timestamptz | 승인한 사람(FK NO ACTION)과 시각 |

- 최신 승인 버전은 그 절차집에서 `version` 이 가장 큰 행이다. 따로 포인터를 두지 않는다.
- `compiled` 의 모양은 runner 가 읽는 형태라 [SOP 턴 처리](CLE-SOP-TURN.md)와 맞춘다. 상속을 푸는 규칙은 [정의 형식 「상속」](CLE-SOP-BOOK-SCHEMA.md#상속)이 정한다.
- 목록 인덱스는 `procedure_book (workspace_id, updated_at DESC)` 다. 임베딩은 jsonb 라 벡터 인덱스를 두지 않는다. FK 와 인덱스는 [FK 삭제 동작](../CLE-PLAT/CLE-PLAT-DATA-FK.md#fk-삭제-동작) · [인덱스 전략](../CLE-PLAT/CLE-PLAT-DATA-INDEX.md) 목록에도 있다.

### 임베딩 저장

승인할 때 워크스페이스 기본 임베딩 설정([모델 설정](../CLE-AI/CLE-AI-MODELS.md)) 하나로 개념 · 진입 절차 · 안내 문서의 임베딩을 계산한다. 결과는 그 설정 ID · 모델 ID 와 함께 승인 버전 행에 둔다. 대상 하나에 벡터가 하나씩이다.

| 대상 | 임베딩할 글 | 저장 컬럼 |
| --- | --- | --- |
| 개념(인스턴스) | `label` 과 `description` 을 줄바꿈으로 이은 글 | `concept_embeddings` |
| 진입 절차(컴파일 결과의 `entry: true`) | `label`, 공백 하나, `semanticCondition` 을 이어 앞뒤 공백을 뗀 글 | `procedure_embeddings` |
| 안내 문서 | `title`, 빈 줄, `body` 를 차례로 이은 글 | `guide_embeddings` |

- 세 대상 모두 문서 쪽 입력 유형(`document`)으로 부른다([LLM 인터페이스](../CLE-AI/CLE-AI-LLM-IFACE.md)).
- 안내 문서의 임베딩할 글은 3,000자(코드 포인트) 이하다. 넘는 문서는 승인 검증이 오류로 막는다([승인 검증](CLE-SOP-BOOK-CHECK.md)). 서버는 글을 자르거나 나누지 않는다.
- 안내 문서는 검색 역할(`acl.roles`)과 상관없이 모두 계산한다. 역할로 거르는 일은 검색할 때 한다([안내 문서 검색](CLE-SOP-TOOL-SERVICE.md#안내-문서-검색)).
- 실행 중 턴 처리와 안내 문서 검색은 고객 발화와 검색어를 버전에 적힌 임베딩 설정으로만 임베딩한다. 지금 워크스페이스 기본 설정과 견주지 않는다.
- 버전에 적힌 설정이 지워졌거나 그 설정의 모델이 `embedding_model` 과 다르면 저장한 벡터를 쓰지 못한다. 그때의 동작은 [요청 건과 절차 진행](CLE-SOP-TURN-CASE.md)과 [안내 문서 검색](CLE-SOP-TOOL-SERVICE.md#안내-문서-검색)이 정한다.
- 지금 기본 설정과 견주는 곳은 승인 2단계의 같은 버전 판정과 화면의 「다시 승인 필요」 표시뿐이다. 둘 다 설정 ID 와 모델 ID 를 모두 견준다.

## 생애

```mermaid
flowchart LR
  NEW[만들기<br/>빈 정의 · 템플릿 · YAML] --> DRAFT[초안<br/>draft_revision]
  DRAFT -->|저장 · 가져오기 · 불러오기| DRAFT
  DRAFT -->|승인 요청| CHECK{승인 검증}
  CHECK -->|오류 있음 · 422| DRAFT
  CHECK -->|오류 없음| EMB[개념 · 절차 · 안내 문서<br/>임베딩 계산]
  EMB -->|설정 없음 · 호출 실패| DRAFT
  EMB --> VER[승인 버전 vN<br/>불변]
  VER -->|최신 승인 버전| NODE[SOP 에이전트 노드]
  VER -->|옛 버전 불러오기| DRAFT
```

절차집을 만들면 초안만 생긴다. 초안을 고쳐 승인하면 불변인 승인 버전이 하나씩 쌓이고 노드는 그 가운데 최신 것을 쓴다.

### 초안

- 초안은 절차집마다 한 벌이다. 저장 · 가져오기 · 옛 버전 불러오기는 초안 전체를 바꾸고 `draft_revision` 을 1 올린다.
- 이 세 요청과 승인 요청은 화면이 읽은 `expectedRevision` 을 싣는다. 지금 값과 다르면 409 `PROCEDURE_BOOK_REVISION_CONFLICT` 로 거절하고 지금 값을 알려 준다.
- 저장은 정의의 구조만 막는다. 구조가 틀리면 400 `PROCEDURE_BOOK_DEFINITION_INVALID` 다. 구조가 맞으면 승인 검증 오류가 있어도 저장하고 검증 결과를 응답에 싣는다.
- 노드는 초안을 읽지 않는다.

### 승인

1. 승인 요청은 `expectedRevision` 과 메모를 싣는다. 서버는 지금 `draft_revision` 과 견주고 다르면 409 로 거절한다.
2. 최신 승인 버전이 그 revision 을 승인했고 그 버전의 임베딩 설정 · 모델이 지금 워크스페이스 기본 임베딩 설정과 같으면 새 버전을 만들지 않고 그 승인 버전을 돌려준다. 같은 요청을 두 번 보내도 버전은 하나다.
3. [승인 검증](CLE-SOP-BOOK-CHECK.md)의 모든 항목을 돌린다. 오류가 하나라도 있으면 422 `PROCEDURE_BOOK_CHECK_FAILED` 와 검증 결과를 돌려주고 아무것도 저장하지 않는다.
4. 상속을 풀어 컴파일하고 「해당 없음」 개념을 더한다.
5. 워크스페이스 기본 임베딩 설정으로 개념 · 진입 절차 · 안내 문서의 임베딩을 계산한다([임베딩 저장](#임베딩-저장)). 설정이 없으면 404 `MODEL_CONFIG_NOT_FOUND` 로 거절한다. 임베딩 호출이 하나라도 실패하면 502 `PROCEDURE_BOOK_EMBEDDING_FAILED` 로 거절한다. 두 경우 모두 아무것도 저장하지 않는다. 이 계산은 절차집 행을 잠그기 전에 한다. 외부 호출 동안 다른 저장을 막지 않기 위해서다.
6. 절차집 행을 잠그고 revision 을 다시 견준다. 그 사이 초안이 바뀌었으면 409 다. 최신 승인 버전이 그 사이 같은 revision 과 같은 임베딩 설정 · 모델로 생겼으면 그 버전을 돌려준다. 둘 다 아니면 다음 번호의 승인 버전 행([`procedure_book_version`](#procedure_book_version))을 저장한다. 경고는 승인을 막지 않는다.

### 실행이 읽는 버전

- 노드는 절차집 ID 만 저장하고 버전을 고정하지 않는다. 실행이 절차집을 읽을 때마다 그 시점의 최신 승인 버전과 버전 ID 를 받는다.
- 같은 초안을 다시 승인하면 지금 설정으로 계산한 새 버전이 생긴다. 화면은 설정이 바뀐 버전에 「다시 승인 필요」를 보인다([화면과 API](CLE-SOP-BOOK-UI.md#승인-대화상자)).

### 되돌리기

옛 승인 버전으로 돌아가려면 그 버전을 초안으로 불러온 뒤 다시 승인한다. 불러오기는 초안을 그 버전의 정의 원본으로 바꾸고 최신 승인 버전은 건드리지 않는다. 다시 승인하면 승인 검증과 임베딩 계산이 처음부터 돌고 새 번호가 붙는다.

### 워크플로우 버전과의 관계

승인 버전은 [워크플로우 버전](../CLE-WF/CLE-WF-VERSION.md)과 따로 움직인다. 워크플로우 정의와 그 버전 스냅샷에는 노드 설정의 절차집 ID 만 들어간다. 워크플로우를 옛 버전으로 복원해도 절차집 승인 버전은 그대로다. 절차집을 승인해도 워크플로우 버전은 생기지 않는다.

### 삭제

- 저장된 워크플로우 정의의 SOP 에이전트 노드가 참조하는 절차집은 지우지 못한다. 409 `PROCEDURE_BOOK_IN_USE` 와 사용처 목록(`details.usages`)으로 거절한다. 통합의 [사용처 추적과 삭제 차단](../CLE-INT/CLE-INT-MANAGE-RUN.md#사용처-추적과-삭제-차단)과 같은 방식이다.
- 사용처는 워크플로우의 현재 정의만 본다. 워크플로우 버전 스냅샷의 참조는 삭제를 막지 않는다. 그 스냅샷으로 복원하면 지운 절차집 참조는 비운다([노드의 통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조)).
- 지우면 초안과 승인 버전을 모두 지운다. 지운 절차집을 노드가 찾지 못할 때의 결과는 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)가 정한다.

## 템플릿

1단계 템플릿은 「Cafe24 쇼핑몰 CS 표준 절차집」(`cafe24-cs-standard`) 하나다. 1단계 첫 적용 대상이 Cafe24 쇼핑몰이기 때문이다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)). agent-demo 의 이커머스 CS 절차 · 개념 · 안내 문서를 옮기고 `returns: data` 계약마다 Cafe24 바인딩을 붙인 정의다. 계약 ID 는 agent-demo 도구 카탈로그의 ID 를 그대로 쓴다.

- 바인딩은 실제 Cafe24 operation 을 가리키므로 operation 과 응답 경로는 쇼핑몰마다 바뀌지 않는다. 운영자는 절차 문구와 안내 문서의 정책 값(반품 기한 등)을 자기 쇼핑몰에 맞게 고친 뒤 승인한다.
- 노드에는 그 쇼핑몰의 Cafe24 연결을 고른다([SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)).
- 템플릿으로 만들면 정의가 새 절차집의 초안으로 복사되고 승인 버전은 생기지 않는다.
- MakeShop 바인딩은 1단계에 고객을 가리지 않는 읽기 계약에만 쓴다([승인 검증 「바인딩 검사」](CLE-SOP-BOOK-CHECK.md#바인딩-검사)).
- 계약과 operation 의 대응, 목록과 화면은 [화면과 API 「템플릿」](CLE-SOP-BOOK-UI.md#템플릿)이 정한다.

## 남은 결정

- 임베딩을 승인 때 계산해 임베딩 설정 ID 와 함께 승인 버전에 저장하는 방식. 사람 확인 필요. 이 문서는 이 방식으로 적었다(Rationale 「개념 · 안내 문서 임베딩은 승인 때 계산해 버전에 둔다」).

## 요구사항

- REQ-SOPBOOK-001 WHEN 편집자 이상이 이름을 주어 절차집을 만들면 THE SYSTEM SHALL 현재 워크스페이스에 빈 정의의 초안과 `draft_revision` 1 로 절차집을 만들고 승인 버전은 만들지 않는다.
- REQ-SOPBOOK-002 WHEN 뷰어가 절차집 만들기 · 수정 · 초안 저장 · 가져오기 · 검증 · 승인 · 옛 버전 불러오기 · 삭제를 요청하면 THE SYSTEM SHALL 403 `EDITOR_REQUIRED` 로 거절한다.
- REQ-SOPBOOK-003 WHEN 워크스페이스 멤버가 절차집 목록 · 상세 · 버전 이력 · 사용처를 조회하거나 내보내면 THE SYSTEM SHALL 역할과 상관없이 현재 워크스페이스의 절차집만 돌려준다.
- REQ-SOPBOOK-004 WHEN 요청한 절차집이나 승인 버전이 현재 워크스페이스에 없거나 템플릿 키가 없으면 THE SYSTEM SHALL 404 `RESOURCE_NOT_FOUND` 로 답한다.
- REQ-SOPBOOK-005 WHEN 초안 저장 · 가져오기 · 옛 버전 불러오기 · 승인 요청의 `expectedRevision` 이 지금 `draft_revision` 과 다르면 THE SYSTEM SHALL 409 `PROCEDURE_BOOK_REVISION_CONFLICT` 와 지금 revision 으로 거절하고 아무것도 바꾸지 않는다.
- REQ-SOPBOOK-006 WHEN 구조가 맞는 초안을 저장하면 THE SYSTEM SHALL 승인 검증 오류가 있어도 초안 전체를 바꾸고 `draft_revision` 을 1 올린 뒤 승인 검증 결과를 응답에 싣는다.
- REQ-SOPBOOK-007 WHEN 만들기 · 초안 저장 · 가져오기 요청의 정의가 YAML 로 읽히지 않거나 정의 형식의 구조에 맞지 않으면 THE SYSTEM SHALL 400 `PROCEDURE_BOOK_DEFINITION_INVALID` 와 틀린 위치 목록으로 거절하고 초안을 바꾸지 않는다.
- REQ-SOPBOOK-008 WHEN YAML 파일을 가져오면 THE SYSTEM SHALL 파일들의 최상위 키를 합치고 `formatVersion` 이 없으면 agent-demo 형식으로 읽어 이름 대응표대로 clemvion 형식으로 바꾼다.
- REQ-SOPBOOK-009 WHEN 승인 버전이나 초안을 내보내면 THE SYSTEM SHALL `formatVersion` 을 붙인 clemvion 형식 YAML 을 내려주고 그 파일을 다시 가져오면 같은 정규형이 된다.
- REQ-SOPBOOK-010 WHEN 같은 종류 안에서 ID 가 겹치거나 ID 가 예약어(`NONE` · `ASK` · `END` · `HUMAN`)이거나 절차 ID 가 32자를 넘거나 ASCII 인쇄 가능 문자 밖의 글자를 담으면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.
- REQ-SOPBOOK-011 WHEN 승인할 정의를 컴파일하면 THE SYSTEM SHALL 작성자 정의와 상관없이 「해당 없음」 개념(`NONE`)을 개념 목록에 넣는다.
- REQ-SOPBOOK-012 WHEN 승인 검증을 돌리면 THE SYSTEM SHALL 연결 · 외부 API · LLM · 임베딩 모델을 부르지 않고 정의와 서버의 operation 메타데이터만으로 판정한다.
- REQ-SOPBOOK-013 WHEN 승인을 요청한 초안의 승인 검증에 오류가 하나라도 있으면 THE SYSTEM SHALL 422 `PROCEDURE_BOOK_CHECK_FAILED` 와 검증 결과로 거절하고 승인 버전을 만들지 않는다.
- REQ-SOPBOOK-014 WHEN 승인을 요청한 초안의 승인 검증에 오류가 없고 임베딩을 계산하면 THE SYSTEM SHALL 정의 원본 · 컴파일 결과 · 쓰는 서비스 유형 · 남은 경고 · 개념 · 진입 절차 · 안내 문서 임베딩 · 그 임베딩 설정 ID · 모델 · 승인자 · 승인 시각을 다음 번호의 승인 버전으로 저장한다.
- REQ-SOPBOOK-015 WHEN 승인을 다시 요청한 `draft_revision` 을 최신 승인 버전이 승인했고 그 버전의 임베딩 설정 · 모델이 지금 워크스페이스 기본 임베딩 설정과 같으면 THE SYSTEM SHALL 새 버전을 만들지 않고 그 승인 버전을 돌려준다.
- REQ-SOPBOOK-016 WHEN 승인 버전을 저장하면 THE SYSTEM SHALL 그 행을 다시 고치지 않고 절차집을 지울 때만 함께 지운다.
- REQ-SOPBOOK-017 WHEN `returns: data` 인 도구 계약에 바인딩이 없으면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.
- REQ-SOPBOOK-018 WHEN 상태를 바꾸는 도구(`create` · `update` · `delete`)를 실행하는 절차의 자동화 수준이 `auto` 면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.
- REQ-SOPBOOK-019 WHEN 확인된 값만 받는(`grounding: strict`) 값에 `classify` · `compose` · `default` 단계가 있으면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.
- REQ-SOPBOOK-020 WHEN `access: owner` 인 도구 계약의 바인딩에 `owner.path` 와 `owner.check` 가 모두 없거나 상태를 바꾸는 `access: owner` 계약의 바인딩에 `owner.check` 가 없으면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.
- REQ-SOPBOOK-021 WHEN Cafe24 · MakeShop 바인딩의 operation 이 메타데이터에 없거나 operation 의 필수 입력 · 경로 입력이 매핑되지 않았으면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.
- REQ-SOPBOOK-022 WHEN 조회(`read`) 계약이 부수효과가 있는 Cafe24 · MakeShop operation 에 바인딩되면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.
- REQ-SOPBOOK-023 WHEN HTTP 바인딩에 응답 예시가 없거나 출력 · 행 · 소유자 경로가 응답 예시에 없으면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.
- REQ-SOPBOOK-024 WHEN 조회 계약의 HTTP 바인딩 메서드가 GET · HEAD 가 아니면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.
- REQ-SOPBOOK-025 WHEN SOP 에이전트 노드의 실행이 절차집을 읽으면 THE SYSTEM SHALL 그 시점의 최신 승인 버전과 그 버전 ID 를 준다.
- REQ-SOPBOOK-026 WHEN 편집자 이상이 옛 승인 버전을 불러오면 THE SYSTEM SHALL 초안을 그 버전의 정의 원본으로 바꾸고 최신 승인 버전은 바꾸지 않는다.
- REQ-SOPBOOK-027 WHEN 워크플로우를 저장하거나 옛 워크플로우 버전으로 복원하면 THE SYSTEM SHALL 절차집의 초안과 승인 버전을 바꾸지 않는다.
- REQ-SOPBOOK-028 WHEN 저장된 워크플로우 정의의 SOP 에이전트 노드가 참조하는 절차집을 지우려 하면 THE SYSTEM SHALL 409 `PROCEDURE_BOOK_IN_USE` 와 사용처 목록(`details.usages`)으로 거절한다.
- REQ-SOPBOOK-029 WHEN 멤버가 절차집 목록을 열면 THE SYSTEM SHALL 이름 · 최신 승인 버전 · 승인 안 된 변경 여부 · 수정 시각을 보여 주고 이름 검색 · 정렬 · 페이지를 목록 규약대로 받는다.
- REQ-SOPBOOK-030 WHEN 편집자 이상이 폼에서 다른 항목의 ID 를 적는 필드를 고치면 THE SYSTEM SHALL 지금 초안에 있는 해당 종류의 ID 를 드롭다운으로 고르게 한다.
- REQ-SOPBOOK-031 WHEN 바인딩 편집기에서 Cafe24 · MakeShop 서비스 유형과 operation 을 고르면 THE SYSTEM SHALL 그 operation 의 입력 필드로 입력 매핑 표를 채우고 필수 입력을 표시한다.
- REQ-SOPBOOK-032 WHEN 승인 검증 결과를 보여 주면 THE SYSTEM SHALL 오류와 경고를 나눠 보여 주고 항목을 누르면 그 항목의 편집 위치로 옮긴다.
- REQ-SOPBOOK-033 WHEN 멤버가 승인 버전 이력을 열면 THE SYSTEM SHALL 버전마다 번호 · 승인자 · 승인 시각 · 메모 · 경고 수를 보여 주고 옛 버전의 정의를 읽기 전용으로 보여 준다.
- REQ-SOPBOOK-034 WHEN 편집자 이상이 템플릿으로 절차집을 만들면 THE SYSTEM SHALL 템플릿 정의를 새 절차집의 초안으로 복사하고 승인 버전은 만들지 않는다.
- REQ-SOPBOOK-035 WHEN 만들기 · 초안 저장 · 가져오기 · 검증 요청의 본문이 1MB 를 넘으면 THE SYSTEM SHALL 413 `PAYLOAD_TOO_LARGE` 로 거절한다.
- REQ-SOPBOOK-036 WHEN MakeShop 바인딩이 상태를 바꾸는 계약이나 `access: owner` 계약에 쓰이거나 부수효과가 있는 operation 을 부르거나 바인딩에 `owner` 가 있거나 값 식 `$principal.userId` 를 쓰면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.
- REQ-SOPBOOK-037 WHEN 승인할 때 워크스페이스에 기본 임베딩 설정이 없거나 개념 · 진입 절차 · 안내 문서 임베딩 호출이 실패하면 THE SYSTEM SHALL 승인 버전을 만들지 않고 404 `MODEL_CONFIG_NOT_FOUND` 나 502 `PROCEDURE_BOOK_EMBEDDING_FAILED` 로 거절한다.
- REQ-SOPBOOK-038 WHEN 안내 문서의 제목 · 빈 줄 · 본문을 이은 글이 3,000자를 넘으면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막고 그 글을 잘라 임베딩하지 않는다.
- REQ-SOPBOOK-039 WHEN action · 조회 단계 · 결과 확인 조회 · 클래스 `verifyTool` 이 `returns: guides` 계약을 가리키면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.
- REQ-SOPBOOK-040 WHEN Cafe24 · MakeShop 바인딩에서 배열 · 객체 종류 입력에 JSON 배열 · 객체가 아닌 값을 적거나 스칼라 입력에 JSON 배열 · 객체를 적거나 그 JSON 값의 잎 값이 올바른 값 식이 아니면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.

## 하위 문서

| 문서 | 내용 | 맡는 요구사항 |
| --- | --- | --- |
| [절차집 — 정의 형식](CLE-SOP-BOOK-SCHEMA.md) | 개념 체계 · 절차 · 도구 계약 · 바인딩 · 안내 문서의 형식, 상속, YAML 가져오기 · 내보내기, agent-demo 형식 변환 | REQ-SOPBOOK-007 ~ 009, 011, 040 |
| [절차집 — 승인 검증](CLE-SOP-BOOK-CHECK.md) | 정의 검사 · 바인딩 검사 항목과 결과 형식 | REQ-SOPBOOK-010, 012, 013, 017 ~ 024, 036, 038 ~ 040 |
| [절차집 — 화면과 API](CLE-SOP-BOOK-UI.md) | 목록 · 편집 · 바인딩 편집기 · 검증 결과 · 승인 · 버전 이력 · 가져오기 · 내보내기 · 템플릿 화면, REST API, 에러 코드 | REQ-SOPBOOK-002 ~ 004, 029 ~ 035 |

나머지 요구사항(001, 005, 006, 014 ~ 016, 025 ~ 028, 037)은 이 문서가 맡는다.

## 구현 위치

- `codebase/backend/migrations/V159__procedure_book.sql`: `procedure_book` · `procedure_book_version` 테이블
- `codebase/backend/src/modules/sop/procedure-books/**`: 엔티티와 저장 API(만들기 · 조회 · 초안 저장 · 가져오기 · 내보내기 · 버전 조회 · 버전 불러오기 · 사용처 · 삭제 · 승인 검증 요청 · 승인)
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-approval.service.ts`: 승인 검증 요청과 승인(「승인」 1~6단계)
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-checker.ts`: 저장 응답 · 검증 요청 · 승인이 함께 쓰는 승인 검증(정의 검사 + 바인딩 검사)
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-port.ts`: SOP 에이전트 노드가 쓰는 절차집 포트. 최신 승인 버전의 컴파일 결과와 벡터를 버전 ID 로 캐시한다(REQ-SOPBOOK-025)
- `codebase/backend/src/modules/sop/book/procedure-book-approval-inputs.ts`: 임베딩할 글 · 서비스 유형 · 벡터 검사(「임베딩 저장」)
- `codebase/backend/src/bootstrap/procedure-book-body-parser.ts`: 만들기 · 초안 저장 · 가져오기 · 검증 본문의 1MB 한도
- `codebase/backend/src/modules/sop/book/procedure-book-errors.ts`: 절차집 에러 코드 상수
- `codebase/backend/test/procedure-book.e2e-spec.ts`: 저장 API e2e
- `codebase/backend/test/procedure-book-approve.e2e-spec.ts`: 검증 요청 · 승인 e2e(LLM 스텁 임베딩)

## Rationale

### 초안은 한 벌이고 revision 으로 겹쳐 쓰기를 막는다

결정일: 2026-12-03

- 검증 결과를 본 초안과 승인되는 초안이 같아야 한다. revision 을 견주지 않으면 검증을 본 뒤 다른 사람이 저장한 내용이 함께 승인된다.
- agent-demo 도 같은 이유로 초안 revision 을 두고 승인 때 기대 revision 을 받는다(`AGE-ADR-037`).
- 기각: 사람마다 초안을 따로 두는 안. 초안을 합치는 규칙과 화면이 필요한데 1단계 운영 규모에 비해 크다.
- 기각: 나중 저장이 이기는 안. 두 사람이 같은 절차를 고치면 한쪽 변경이 알림 없이 사라진다.

### 승인 버전은 고치지 않고 되돌리기는 다시 승인한다

결정일: 2026-12-03

- 실행 기록과 절차 추적이 승인 버전 ID 를 남긴다. 버전 내용이 바뀌면 지난 대화의 처리를 설명할 수 없다.
- 다시 승인하면 승인 검증이 지금 operation 메타데이터로 다시 돈다. 옛 버전이 쓰던 operation 이 그 사이 바뀌었을 수 있다.
- 번호가 늘 오르므로 최신 승인 버전이 하나로 정해진다.
- 기각: 최신 표시를 옛 번호로 옮기는 안. 검증 없이 옛 정의가 실행되고 가장 큰 번호가 최신이 아니게 된다.

### 노드는 승인 버전을 고정하지 않는다

결정일: 2026-12-03

- 절차는 CS 운영자가 고치고 워크플로우는 작성자가 고친다. 고치는 주기가 달라서 승인 한 번이 모든 채널과 워크플로우에 적용돼야 한다.
- 승인이 사람의 확인 단계다. 노드마다 버전을 다시 고르게 하면 확인을 두 번 한다.
- 기각: 노드 설정에 버전 번호를 고정하는 안. 절차를 고칠 때마다 쓰는 워크플로우를 모두 찾아 고쳐야 하고 채널마다 다른 버전이 남는다.
- 기각: 승인 버전을 워크플로우 버전에 함께 담는 안. 워크플로우를 복원하면 CS 정책까지 옛것으로 돌아간다.

### 편집자 이상이 승인한다

결정일: 2026-12-03

작성자 본인의 승인도 막지 않는다.

- 상태를 바꾸는 동작은 승인 검증(확인 없는 실행 금지, 소유자 확인 필수)과 실행 때의 고객 확인이 막는다. 승인 권한을 좁혀 더 얻는 안전은 크지 않다.
- 역할 구분이 지식 저장소와 같아 운영자가 새 규칙을 익히지 않아도 된다.
- 기각: 관리자 이상만 승인하는 안. 작은 CS 팀에서는 작성자와 승인자가 같은 사람인 경우가 많아 관리자를 기다리는 단계만 늘어난다.
- 기각: 작성자가 아닌 사람이 승인하는 안. 같은 이유로 1단계에는 두지 않는다.

### 「해당 없음」은 시스템이 넣는다

결정일: 2026-12-03

작성자는 「해당 없음」 개념을 정의하지 않는다.

- 분류 후보에 늘 빠져나갈 자리가 있어야 LLM 이 맞지 않는 개념을 억지로 고르지 않는다. 작성자에게 맡기면 빠뜨린 절차집에서만 잘못 분류된다.
- agent-demo 도 이 후보를 정의 묶음 밖의 상수로 둔다.

### 승인 버전에 정의 원본과 컴파일 결과를 함께 둔다

결정일: 2026-12-03

- 컴파일은 승인 때 한 번 한다. 턴마다 상속을 다시 풀지 않는다.
- 내보내기와 불러오기는 상속을 풀기 전 모양으로 돌아와야 해서 원본도 둔다. agent-demo 도 승인한 원본 모델을 스냅샷에 둔다.
- `services` 를 따로 두면 노드 설정 화면이 버전 전체를 읽지 않고 연결 칸을 그린다.

### 개념 · 안내 문서 임베딩은 승인 때 계산해 버전에 둔다

결정일: 2026-12-03

진입 절차 임베딩도 같은 설정으로 함께 계산한다. 사람 확인 전이다(「남은 결정」).

- SOP 골든셋 재생은 같은 승인 버전이면 같은 후보와 같은 검색 결과를 내야 한다. 벡터가 버전에 있으면 재생이 문서 쪽 임베딩을 다시 부르지 않는다.
- 승인한 것만 실행한다. 턴 처리나 도구 실행기가 문서 쪽 임베딩을 그때그때 계산하면 임베딩 모델이 바뀔 때 승인 없이 분류와 검색이 달라진다.
- 모든 대상을 한 설정으로 계산하면 다시 승인할지를 설정 ID · 모델 한 쌍으로 판정한다.
- 턴은 고객 발화와 검색어만 임베딩한다. 개념 · 절차 · 문서 수만큼 임베딩을 부르지 않는다.
- 진입 절차의 임베딩할 글은 agent-demo 의 절차 선택과 같은 `label` 과 `semanticCondition` 이다.
- 발화와 검색어를 버전과 다른 설정으로 임베딩하면 다른 모델의 벡터와 견주게 되어 후보와 검색 결과가 틀린다.
- 설정이 없을 때의 404 `MODEL_CONFIG_NOT_FOUND` 는 워크스페이스 기본 임베딩 설정을 찾는 다른 경로와 같은 코드다([에러 코드 카탈로그 — 시스템 · 유효성 검증](../CLE-API/CLE-API-ERRCODES-SYSVAL.md#64-유효성-검증)). 호출 실패는 외부 제공자의 실패라 502 다([응답 규약](../CLE-API/CLE-API-CONV-RESP.md)).
- 기각: 턴 처리가 처음 쓸 때 계산해 캐시하는 안. 위 첫째 · 둘째 이유로 받지 않는다.
- 기각: 안내 문서 임베딩만 도구 실행기가 처음 검색할 때 (버전 ID, 임베딩 모델) 단위로 만들어 다시 쓰는 안. 도구 실행기 초안이 처음 적은 방식이다. 첫 검색 때 문서 수만큼 임베딩을 부르는 동안 고객이 기다리고 그 호출이 실패하면 승인한 버전이 검색하지 못한다.
- 기각: 워크스페이스 임베딩 설정이 바뀌면 서버가 모든 승인 버전을 다시 계산하는 안. 승인한 사람이 모르는 사이 분류와 검색이 바뀐다. 다시 승인하면 새 버전으로 남는다.
- 기각: 실행 때 지금 기본 설정과 견줘 다르면 임베딩을 쓰지 않는 안. 이 문서의 앞 초안이 그 판단을 턴 처리와 검색에 맡겼다. 기본 설정을 바꾸기만 해도 승인한 모든 버전의 후보 추리기와 검색이 멈춘다.
- 기각: 임베딩 설정이 없으면 벡터 없이 승인하는 안. 그 버전으로는 분류 후보를 고르지 못하고 안내 문서를 찾지 못한다.

### 안내 문서는 3,000자를 넘으면 승인하지 않는다

결정일: 2026-12-03

- 문서 하나가 검색 한 단위다. 잘라서 임베딩하면 뒷부분은 검색에 걸리지 않는다. 그런데 응답에는 문서 전체가 들어가서 운영자는 어느 부분이 검색되지 않는지 알 수 없다.
- 승인 검증은 임베딩 모델을 부르지 않고 결과가 결정적이어야 한다. 그래서 모델마다 다른 토큰 한도 대신 글자 수 하나로 정한다.
- 3,000자는 지식 저장소 기본 청크 크기와 같다. 그 크기는 추정 1,000 토큰이고 추정은 글자 수를 3으로 나눈 값이다([문서 임베딩](../CLE-KB/CLE-KB-EMBED.md)). 지식 저장소가 기본 설정으로 이미 이 크기의 임베딩을 부르므로 새 한도를 따로 재지 않았다.
- 글자 수 추정은 실제 토큰 수와 다르다. 모델의 실제 한도가 더 작아 호출이 실패하면 승인은 502 로 끝나고 버전은 생기지 않는다. 잘린 벡터가 조용히 저장되지는 않는다.
- 본문이 2,000자를 넘을 때 내는 `guide-long` 경고는 검색 품질을 위한 것이다. 이 한도와 따로 둔다.
- 기각: 긴 문서를 조각으로 나눠 조각마다 임베딩하는 안. 검색 결과가 문서가 아니라 조각이 되어 문서 하나를 검색 한 단위로 쓰는 agent-demo 방식과 갈린다. 지식 저장소 연결(2단계)에서 다시 본다.
- 기각: 모델 한도까지 잘라 임베딩하는 안. 위 첫째 이유로 받지 않는다.

### 1단계 템플릿은 Cafe24 쇼핑몰 CS 절차집이다

결정일: 2026-12-04

0단계 조사 뒤 한때 템플릿을 자체 사이트 쇼핑몰용(`own-site-cs-standard`)으로 바꿨다. 서드파티 Cafe24 앱의 서버가 회원 ID 에 서명하면 HMAC 제약이 풀려서 Cafe24 템플릿(`cafe24-cs-standard`)으로 되돌렸다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)).

- 템플릿이 실제 Cafe24 operation 을 가리키므로 운영자는 API 경로와 응답 경로를 고치지 않는다.
- 기각: 자체 사이트 템플릿을 유지하는 안. 실제로 붙일 쇼핑몰 API 가 없어서 템플릿이 전제할 API 를 clemvion 이 임의로 정해야 한다.
- 기각: 자체 사이트용 참조 CS API 규격을 clemvion 이 정하는 안. 실제 쇼핑몰 API 만 쓰기로 했다.
- 기각: 직접 처리 클레임 operation(`order_cancellation_create` · `order_return_create` · `order_exchange_create`)을 템플릿에 쓰는 안. 상점이 검토하기 전에 주문 상태가 바로 바뀐다. 고객 요청은 「요청」 operation 으로 접수하고 처리는 상점이 한다.

### 같은 버전 판정은 최신 승인 버전과만 견준다

결정일: 2026-12-10

- 옛 버전까지 보면 v3(revision 5, 설정 A) 뒤에 v4(revision 5, 설정 B)를 승인하고 기본 설정을 A 로 되돌렸을 때 v3 를 돌려준다. 최신은 계속 v4(B)라서 「다시 승인 필요」가 풀리지 않고 실행도 B 벡터를 쓴다.
- 최신과만 견주면 새 v5(A)가 생겨 표시와 실행이 함께 바뀐다.
- 기각: 같은 revision · 같은 설정의 버전이 어느 번호든 있으면 돌려주는 안. 위 이유로 받지 않는다.
- 근거: NERV Task `CLE-T-B8WSZJ`.
