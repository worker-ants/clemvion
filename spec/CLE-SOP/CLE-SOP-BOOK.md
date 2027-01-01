---
id: "CLE-SOP-BOOK"
title: "절차집"
type: "feature"
version: 25
status: "approved"
requirements: ["REQ-SOPBOOK-001", "REQ-SOPBOOK-002", "REQ-SOPBOOK-003", "REQ-SOPBOOK-004", "REQ-SOPBOOK-005", "REQ-SOPBOOK-006", "REQ-SOPBOOK-007", "REQ-SOPBOOK-008", "REQ-SOPBOOK-009", "REQ-SOPBOOK-010", "REQ-SOPBOOK-011", "REQ-SOPBOOK-012", "REQ-SOPBOOK-013", "REQ-SOPBOOK-014", "REQ-SOPBOOK-015", "REQ-SOPBOOK-016", "REQ-SOPBOOK-017", "REQ-SOPBOOK-018", "REQ-SOPBOOK-019", "REQ-SOPBOOK-020", "REQ-SOPBOOK-021", "REQ-SOPBOOK-022", "REQ-SOPBOOK-023", "REQ-SOPBOOK-024", "REQ-SOPBOOK-025", "REQ-SOPBOOK-026", "REQ-SOPBOOK-027", "REQ-SOPBOOK-028", "REQ-SOPBOOK-029", "REQ-SOPBOOK-030", "REQ-SOPBOOK-031", "REQ-SOPBOOK-032", "REQ-SOPBOOK-033", "REQ-SOPBOOK-034", "REQ-SOPBOOK-035", "REQ-SOPBOOK-036", "REQ-SOPBOOK-037", "REQ-SOPBOOK-038", "REQ-SOPBOOK-039", "REQ-SOPBOOK-040", "REQ-SOPBOOK-041", "REQ-SOPBOOK-042", "REQ-SOPBOOK-043", "REQ-SOPBOOK-044", "REQ-SOPBOOK-045", "REQ-SOPBOOK-046", "REQ-SOPBOOK-047", "REQ-SOPBOOK-048", "REQ-SOPBOOK-049", "REQ-SOPBOOK-050", "REQ-SOPBOOK-051", "REQ-SOPBOOK-052", "REQ-SOPBOOK-053", "REQ-SOPBOOK-054", "REQ-SOPBOOK-055"]
basis_superseded: false
parent: "CLE-SOP"
ancestors: ["CLE-VISION", "CLE-SOP"]
area: "CLE-SOP"
content_hash: "6ad3c56a3a29ccfac81c1391a7fd1ad16d326ca14060d0da2accda3071afd7fb"
read_as: "approved_fallback"
task: "CLE-T-3EXKX8"
source_paths: []
mirror_sha256: "662b3a2c798423e8edb1d3c7d997291eb262ff93b79d1f52f31b4f4e0bc2dba1"
etag: "sha256-08e5aaed781f1d099aa2e8a2e86af86f0a5576c82a152a15826396e3fe81e7c2"
---
## 개요

절차집은 [SOP 에이전트](CLE-SOP.md) 영역의 워크스페이스 자원이다. 고객 요청을 처리하는 절차와 그 절차가 쓰는 개념 · 도구 계약 · 바인딩 · 안내 문서를 한 묶음으로 정의하고 승인한다. [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)는 절차집을 골라 그 최신 승인 버전으로 대화를 진행한다.

이 문서는 절차집 자원과 권한, 초안에서 승인 버전까지의 생애를 정하고 요구사항을 모은다. 저장 구조 · 정의 형식 · 승인 검증 항목 · 화면과 API 는 「하위 문서」 절의 네 문서가 정한다. 아래 내용은 다른 문서가 정한다.

- 진행 중인 대화가 새 승인 버전을 쓰기 시작하는 시점, 옛 버전에서 받은 확인의 처리, 개념 · 절차 임베딩으로 후보를 추리는 규칙: [SOP 턴 처리 — 요청 건과 절차 진행](CLE-SOP-TURN-CASE.md)
- 바인딩을 실행하는 규칙(입력 · 출력 매핑, 소유자 대조, 에러 분류): [SOP 도구 실행기](CLE-SOP-TOOL.md)
- 노드에서 연결을 고르는 화면과 저장 검사, 승인 버전이 없을 때의 노드 결과: [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)
- 받지 못한 고객 발화를 묶어 보고 다시 분류하는 화면과 API: [SOP 보강함](CLE-SOP-INBOX.md)
- 대화 시나리오를 돌려 기대와 비교하는 화면과 API: [SOP 시나리오 테스트](CLE-SOP-SCENARIO.md)
- 규정 문서에서 초안에 더할 항목을 제안받는 화면과 API: [SOP 작성 어시스턴트](CLE-SOP-AUTHOR.md)
- 고객이 확정한 승인 수준의 action 을 담당자가 승인하거나 거절하는 화면과 API: [SOP 승인 요청](CLE-SOP-APPROVAL.md). 이 문서의 승인은 초안을 승인 버전으로 만드는 일이다
- 승인 버전을 템플릿으로 게시해 다른 워크스페이스에서도 쓰는 기능: [SOP 절차집 템플릿 공유](CLE-SOP-TEMPLATE.md)
- 뒤 단계의 기능: [SOP 에이전트 「범위 밖」](CLE-SOP.md#범위-밖)

## 용어

| 용어 | 뜻 |
| --- | --- |
| 절차집 (`ProcedureBook`) | 아래 정의를 담는 워크스페이스 자원. 초안 한 벌과 승인 버전 여러 개로 이뤄진다 |
| 절차 (`procedure`) | 고객 요청 하나를 처리하는 단위. 필요한 값, 값을 얻는 단계, 실행할 도구, 자동화 수준, 종료 조건, 이어지는 절차를 적는다. agent-demo 의 DAG 모델에 해당한다 |
| 개념 (`concept`) | 고객 발화를 분류하는 후보. 개념 체계(`ontology`)에서 분류용 클래스에 속한 인스턴스다. 「해당 없음」은 시스템이 늘 더한다 |
| 개념 · 절차 · 안내 문서 임베딩 | 승인 때 계산해 승인 버전에 둔 벡터([임베딩 저장](CLE-SOP-BOOK-DATA.md#임베딩-저장)) |
| 도구 계약 (`tool contract`) | 절차가 부르는 도구의 입력 · 출력 규격, 접근 권한, 부수효과 종류 |
| 바인딩 (`binding`) | 도구 계약을 Cafe24 · MakeShop operation, HTTP 요청, 다른 워크플로우 등에 잇는 구현 |
| 안내 문서 (`guide`) | 응답을 쓸 때 넣거나 검색하는 정책 · 안내 글. 절차집 안에 두거나 [지식 저장소](CLE-SOP-TOOL-SERVICE-KB.md)에서 찾는다 |
| 초안 | 편집 중인 정의. 절차집마다 한 벌이고 실행에 쓰지 않는다 |
| 승인 버전 (`vN`) | 승인 검증을 통과해 저장한 불변 정의. 절차집마다 1부터 번호를 붙인다 |

## 자원과 권한

절차집은 워크스페이스에 속한다. 다른 워크스페이스의 절차집은 없는 것으로 보고 404 `RESOURCE_NOT_FOUND` 로 답한다. 역할 구분은 [지식 저장소 관리](../CLE-KB/CLE-KB-MANAGE.md)와 같다.

| 동작 | 소유자 · 관리자 · 편집자 | 뷰어 |
| --- | --- | --- |
| 목록 · 상세 · 버전 이력 · 옛 버전 보기 · 내보내기 · 사용처 조회 | 가능 | 가능 |
| 만들기 · 이름 수정 · 초안 저장 · 가져오기 · 검증 · 승인 · 옛 버전 불러오기 · 삭제 | 가능 | 403 `EDITOR_REQUIRED` |
| [보강함](CLE-SOP-INBOX.md#권한과-워크스페이스-경계) 조회 | 가능 | 가능 |
| 보강함의 상태 변경 · 임베딩 계산 · 다시 분류 | 가능 | 403 `EDITOR_REQUIRED` |
| [시나리오](CLE-SOP-SCENARIO.md#권한과-워크스페이스-경계)와 시나리오 실행 결과 조회 | 가능 | 가능 |
| 시나리오 만들기 · 고치기 · 지우기 · 실행 · 취소 | 가능 | 403 `EDITOR_REQUIRED` |
| [작성 실행](CLE-SOP-AUTHOR.md#권한과-워크스페이스-경계) 요청 · 조회 · 취소 | 가능 | 403 `EDITOR_REQUIRED` |
| 고객 요청 승인의 목록 조회([SOP 승인 요청 — 데이터 모델과 API 「API」](CLE-SOP-APPROVAL-DATA.md#api)) | 가능 | 가능 |
| 고객 요청의 승인 · 거절 | 가능. 관리자만 결정하게 한 요청이면 편집자는 403 `ADMIN_REQUIRED` | 403 `EDITOR_REQUIRED` |
| [템플릿 게시와 공유 관리](CLE-SOP-TEMPLATE.md#권한) | 관리자 이상만 가능. 편집자는 403 `ADMIN_REQUIRED` | 403 `ADMIN_REQUIRED` |

멤버가 아닌 요청은 역할 가드가 403 `NOT_A_MEMBER` 로 거절한다([API 인가](../CLE-ACCT/CLE-ACCT-WS-AUTHZ.md)).

절차집에는 연결(통합 인스턴스)이 없다. 바인딩에는 서비스 유형과 operation 만 적고 어느 연결을 쓸지는 노드 설정에서 고른다. 워크플로우 바인딩도 이름표만 적고 부를 워크플로우는 노드에서 고른다. 그래서 절차집을 보거나 고칠 때 통합 권한을 따지지 않는다. 노드 작성자가 고른 연결을 쓸 수 있는지는 노드 저장 · 실행 때 [통합 사용 판정](../CLE-INT/CLE-INT-MANAGE-USE.md)으로 본다.

## 저장 구조

절차집 테이블(`procedure_book`), 승인 버전 테이블(`procedure_book_version`), 승인 때 계산하는 임베딩은 [절차집 — 저장 구조](CLE-SOP-BOOK-DATA.md)가 정한다.

### `procedure_book_version`

승인 버전 행의 컬럼은 [저장 구조 「`procedure_book_version`」](CLE-SOP-BOOK-DATA.md#procedure_book_version)에 있다.

### 임베딩 저장

개념 · 진입 절차 · 안내 문서 임베딩의 대상 · 글 · 저장 위치는 [저장 구조 「임베딩 저장」](CLE-SOP-BOOK-DATA.md#임베딩-저장)에 있다.

## 생애

```mermaid
flowchart LR
  NEW[만들기<br/>빈 정의 · 템플릿 · YAML] --> DRAFT[초안<br/>draft_revision]
  DRAFT -->|저장 · 가져오기 · 불러오기| DRAFT
  DRAFT -->|승인| CHECK{승인 검증}
  CHECK -->|오류 있음 · 422| DRAFT
  CHECK -->|오류 없음| EMB[개념 · 절차 · 안내 문서<br/>임베딩 계산]
  EMB -->|설정 없음 · 호출 실패| DRAFT
  EMB --> VER[승인 버전 vN<br/>불변]
  VER -->|최신 승인 버전| NODE[SOP 에이전트 노드]
  VER -->|옛 버전 불러오기| DRAFT
```

절차집을 만들면 초안만 생긴다. 초안을 고쳐 승인하면 불변인 승인 버전이 하나씩 쌓이고 노드는 그 가운데 최신 것을 쓴다.

### 초안

- 저장 · 가져오기 · 옛 버전 불러오기는 초안 전체를 바꾸고 `draft_revision` 을 1 올린다.
- 이 세 요청과 초안을 승인하는 요청은 화면이 읽은 `expectedRevision` 을 싣는다. 지금 값과 다르면 409 로 거절한다.
- 저장은 정의의 구조만 막는다. 구조가 틀리면 400 `PROCEDURE_BOOK_DEFINITION_INVALID` 다. 응답에 싣는 틀린 위치 목록에는 한도가 있다([정의 형식 에러의 한도](CLE-SOP-BOOK-UI-API.md#정의-형식-에러의-한도)). 구조가 맞으면 승인 검증 오류가 있어도 저장하고 검증 결과를 응답에 싣는다.

### 승인

1. 승인하는 요청은 `expectedRevision` 과 메모를 싣는다. 서버는 지금 `draft_revision` 과 견주고 다르면 409 로 거절한다.
2. 최신 승인 버전이 그 revision 을 승인했고 그 버전의 임베딩 설정 · 모델이 지금 워크스페이스 기본 임베딩 설정과 같으면 새 버전을 만들지 않고 그 승인 버전을 돌려준다. 같은 요청을 두 번 보내도 버전은 하나다.
3. [승인 검증](CLE-SOP-BOOK-CHECK.md)의 모든 항목을 돌린다. 오류가 하나라도 있으면 422 `PROCEDURE_BOOK_CHECK_FAILED` 와 검증 결과를 돌려주고 아무것도 저장하지 않는다.
4. 상속을 풀어 컴파일하고 「해당 없음」 개념을 더한다.
5. 워크스페이스 기본 임베딩 설정으로 개념 · 진입 절차 · 안내 문서의 임베딩을 계산한다([임베딩 저장](CLE-SOP-BOOK-DATA.md#임베딩-저장)). 설정이 없으면 404 `MODEL_CONFIG_NOT_FOUND` 로 거절한다. 임베딩 호출이 하나라도 실패하면 502 `PROCEDURE_BOOK_EMBEDDING_FAILED` 로 거절한다. 두 경우 모두 아무것도 저장하지 않는다. 이 계산은 절차집 행을 잠그기 전에 한다. 외부 호출 동안 다른 저장을 막지 않기 위해서다.
6. 절차집 행을 잠그고 revision 을 다시 견준다. 그 사이 초안이 바뀌었으면 409 다. 최신 승인 버전이 그 사이 같은 revision 과 같은 임베딩 설정 · 모델로 생겼으면 그 버전을 돌려준다. 둘 다 아니면 다음 번호의 승인 버전 행([`procedure_book_version`](CLE-SOP-BOOK-DATA.md#procedure_book_version))을 저장한다. 경고는 승인을 막지 않는다.

### 실행이 읽는 버전

- 노드는 절차집 ID 만 저장하고 버전을 고정하지 않는다. 실행이 절차집을 읽을 때마다 그 시점의 최신 승인 버전과 버전 ID 를 받는다.

### 되돌리기

옛 승인 버전으로 돌아가려면 그 버전을 초안으로 불러온 뒤 다시 승인한다. 다시 승인하면 승인 검증과 임베딩 계산이 처음부터 돌고 새 번호가 붙는다.

### 워크플로우 버전과의 관계

승인 버전은 [워크플로우 버전](../CLE-WF/CLE-WF-VERSION.md)과 따로 움직인다. 워크플로우 정의와 그 버전 스냅샷에는 노드 설정의 절차집 ID 만 들어간다. 워크플로우를 옛 버전으로 복원해도 절차집 승인 버전은 그대로다. 절차집을 승인해도 워크플로우 버전은 생기지 않는다.

### 삭제

- 저장된 워크플로우 정의의 SOP 에이전트 노드가 참조하는 절차집은 지우지 못한다. 409 `PROCEDURE_BOOK_IN_USE` 와 사용처 목록(`details.usages`)으로 거절한다. 통합의 [사용처 추적과 삭제 차단](../CLE-INT/CLE-INT-MANAGE-RUN.md#사용처-추적과-삭제-차단)과 같은 방식이다.
- 사용처는 워크플로우의 현재 정의만 본다. 버전 스냅샷의 참조는 삭제를 막지 않고 복원할 때 비운다([노드의 통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조)).
- 결정을 기다리거나 아직 반영하지 않은 고객 요청의 승인 요청이 있는 절차집은 409 `PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN` 으로 거절한다([SOP 승인 요청 — 데이터 모델과 API 「API」](CLE-SOP-APPROVAL-DATA.md#api)).
- 지우면 초안과 승인 버전, [보강함의 처리 기록](CLE-SOP-INBOX.md#삭제), [시나리오와 시나리오 실행 결과](CLE-SOP-SCENARIO.md#데이터-모델), [작성 실행과 그 제안](CLE-SOP-AUTHOR.md#데이터-모델), 고객 요청의 승인 기록([SOP 승인 요청 — 데이터 모델과 API 「데이터 모델」](CLE-SOP-APPROVAL-DATA.md#데이터-모델))을 모두 지운다. 그 절차집으로 좁힌 [알림 규칙](../CLE-OBS/CLE-OBS-NOTIFY-RULES.md)도 함께 지운다. 규칙을 직접 지우는 권한은 관리자에게만 있지만 절차집은 편집자도 지우므로 삭제 확인 창에서 규칙도 지워진다고 알린다. 작성 실행의 제안도 지워진다고 함께 알린다. 지운 절차집을 노드가 찾지 못할 때의 결과는 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)가 정한다.
- 게시한 공유 템플릿은 함께 지우지 않고 확인 창에서 알린다([근거](CLE-SOP-TEMPLATE.md#원본을-지워도-공유-템플릿은-남긴다)).

## 템플릿

이 절은 서버와 함께 배포하는 기본 템플릿만 다룬다. 워크스페이스가 게시한 공유 템플릿은 [SOP 절차집 템플릿 공유](CLE-SOP-TEMPLATE.md)가 정한다.

1단계 템플릿은 「Cafe24 쇼핑몰 CS 표준 절차집」(`cafe24-cs-standard`) 하나다. agent-demo 의 이커머스 CS 절차 · 개념 · 안내 문서를 옮기고 `returns: data` 계약마다 Cafe24 바인딩을 붙인 정의다. 계약 ID 는 agent-demo 도구 카탈로그의 ID 를 그대로 쓴다. 주문 품목 계약 `orders.listItems` 만 새로 더했다.

- 운영자는 절차 문구와 안내 문서의 정책 값(반품 기한 등)을 자기 쇼핑몰에 맞게 고친 뒤 승인한다. 바인딩의 operation 과 응답 경로는 고치지 않는다.
- 노드에는 그 쇼핑몰의 Cafe24 연결을 고른다([SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)).
- 템플릿 정의는 서버 TS 모듈이다. 모듈을 읽을 때 정의를 정규화하고 구조가 틀리면 예외를 내서 서버가 틀린 템플릿으로 뜨지 않는다.
- 계약과 operation 의 대응, 목록과 화면은 [화면과 API 「템플릿」](CLE-SOP-BOOK-UI.md#템플릿)이 정한다.

## 요구사항

- REQ-SOPBOOK-001 WHEN 편집자 이상이 이름을 주어 절차집을 만들면 THE SYSTEM SHALL 현재 워크스페이스에 빈 정의의 초안과 `draft_revision` 1 로 절차집을 만들고 승인 버전은 만들지 않는다.
- REQ-SOPBOOK-002 WHEN 뷰어가 절차집 만들기 · 수정 · 초안 저장 · 가져오기 · 검증 · 승인 · 옛 버전 불러오기 · 삭제를 요청하면 THE SYSTEM SHALL 403 `EDITOR_REQUIRED` 로 거절한다.
- REQ-SOPBOOK-003 WHEN 워크스페이스 멤버가 절차집 목록 · 상세 · 버전 이력 · 사용처를 조회하거나 내보내면 THE SYSTEM SHALL 역할과 상관없이 현재 워크스페이스의 절차집만 돌려준다.
- REQ-SOPBOOK-004 WHEN 요청한 절차집이나 승인 버전이 현재 워크스페이스에 없거나 템플릿 키가 없으면 THE SYSTEM SHALL 404 `RESOURCE_NOT_FOUND` 로 답한다.
- REQ-SOPBOOK-005 WHEN 초안 저장 · 가져오기 · 옛 버전 불러오기 · 초안 승인의 `expectedRevision` 이 지금 `draft_revision` 과 다르면 THE SYSTEM SHALL 409 `PROCEDURE_BOOK_REVISION_CONFLICT` 와 지금 revision 으로 거절하고 아무것도 바꾸지 않는다.
- REQ-SOPBOOK-006 WHEN 구조가 맞는 초안을 저장하면 THE SYSTEM SHALL 승인 검증 오류가 있어도 초안 전체를 바꾸고 `draft_revision` 을 1 올린 뒤 승인 검증 결과를 응답에 싣는다.
- REQ-SOPBOOK-007 WHEN 만들기 · 초안 저장 · 가져오기 요청의 정의가 YAML 로 읽히지 않거나 정의 형식의 구조에 맞지 않으면 THE SYSTEM SHALL 400 `PROCEDURE_BOOK_DEFINITION_INVALID` 와 틀린 위치 목록으로 거절하고 초안을 바꾸지 않는다.
- REQ-SOPBOOK-008 WHEN YAML 파일을 가져오면 THE SYSTEM SHALL 파일들의 최상위 키를 합치고 `formatVersion` 이 없으면 agent-demo 형식으로 읽어 이름 대응표대로 clemvion 형식으로 바꾼다.
- REQ-SOPBOOK-009 WHEN 승인 버전이나 초안을 내보내면 THE SYSTEM SHALL `formatVersion` 을 붙인 clemvion 형식 YAML 을 내려주고 그 파일을 다시 가져오면 같은 정규형이 된다.
- REQ-SOPBOOK-010 WHEN 같은 종류 안에서 ID 가 겹치거나 ID 가 예약어(`NONE` · `ASK` · `END` · `HUMAN`)이거나 절차 ID 가 32자를 넘거나 ASCII 인쇄 가능 문자 밖의 글자를 담으면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.
- REQ-SOPBOOK-011 WHEN 승인할 정의를 컴파일하면 THE SYSTEM SHALL 작성자 정의와 상관없이 「해당 없음」 개념(`NONE`)을 개념 목록에 넣는다.
- REQ-SOPBOOK-012 WHEN 승인 검증을 돌리면 THE SYSTEM SHALL 연결 · 외부 API · LLM · 임베딩 모델을 부르지 않고 정의, 서버의 operation 메타데이터, 서버 설정 `SOP_RELATION_MAX_HOPS` 만으로 판정한다.
- REQ-SOPBOOK-013 WHEN 승인을 요청한 초안의 승인 검증에 오류가 하나라도 있으면 THE SYSTEM SHALL 422 `PROCEDURE_BOOK_CHECK_FAILED` 와 검증 결과로 거절하고 승인 버전을 만들지 않는다.
- REQ-SOPBOOK-014 WHEN 승인을 요청한 초안의 승인 검증에 오류가 없고 임베딩을 계산하면 THE SYSTEM SHALL 정의 원본 · 컴파일 결과 · 쓰는 서비스 유형 · 남은 경고([승인 검증 결과의 한도](CLE-SOP-BOOK-UI-API.md#승인-검증-결과의-한도)까지) · 남은 경고의 전체 수 · 개념 · 진입 절차 · 안내 문서 임베딩 · 그 임베딩 설정 ID · 모델 · 승인자 · 승인 시각을 다음 번호의 승인 버전으로 저장한다.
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
- REQ-SOPBOOK-041 WHEN 멤버가 절차집 상세나 옛 버전 보기의 「그래프」 탭을 열면 THE SYSTEM SHALL 그 화면의 정의(상세는 저장하지 않은 변경 포함)의 클래스 · 인스턴스 · 절차를 종류별 구역에 자동으로 배치하고 다음 절차 · 상속 · 업무 거절 이동 · 상위 클래스 · 관계 간선을 서로 구분해 그리며 노드 위치는 저장하지 않는다.
- REQ-SOPBOOK-042 WHEN 그래프에서 노드를 고르면 THE SYSTEM SHALL 그 노드와 바로 이어진 노드 · 간선을 강조하고 옆 패널에 그 항목의 폼을 편집자 이상의 초안 편집에서는 고칠 수 있게, 뷰어와 옛 버전 보기에서는 읽기 전용으로 보여 준다.
- REQ-SOPBOOK-043 WHEN 그래프에서 중심 노드와 단계 수(1 · 2 · 3)를 고르면 THE SYSTEM SHALL 간선 방향과 상관없이 중심 노드에서 그 수 이하의 간선으로 닿는 노드와 그 노드들 사이의 간선만 그린다.
- REQ-SOPBOOK-044 WHEN 편집자 이상이 그래프에서 두 노드를 이으면 THE SYSTEM SHALL 두 노드의 종류에 맞는 간선 종류만 고르게 하고 고른 종류에 따라 편집 상태의 `next` · `extends` · `failure.onBusiness` · `parent` · `ontology.edges` 를 바꾸며 「저장」 전에는 초안을 바꾸지 않는다.
- REQ-SOPBOOK-045 WHEN 편집자 이상이 그래프에서 간선을 지우면 THE SYSTEM SHALL 그 간선에 해당하는 값 하나만 편집 상태에서 지우고 조상 절차에서 물려받은 다음 절차 간선은 지우지 못하게 한다.
- REQ-SOPBOOK-046 WHEN 편집자 이상이 그래프에서 클래스 · 인스턴스 · 절차 노드를 더하거나 지우면 THE SYSTEM SHALL 더할 때는 폼의 「추가」와 같은 기본값을 쓰고, 지울 때는 그 ID 를 가리키는 필드 수를 보여 확인을 받은 뒤 그 항목만 지우고 가리키던 값은 남긴다.
- REQ-SOPBOOK-047 WHEN 만들기 · 가져오기 요청의 YAML 파일이 20개를 넘으면 THE SYSTEM SHALL 400 `VALIDATION_ERROR` 로 거절한다.
- REQ-SOPBOOK-048 WHEN 워커가 맡은 YAML 가져오기가 10초 안에 끝나지 않으면 THE SYSTEM SHALL 그 처리를 멈추고 422 `PROCEDURE_BOOK_IMPORT_TIMEOUT` 으로 거절하며 초안을 바꾸지 않고 기다리던 가져오기를 이어서 처리한다.
- REQ-SOPBOOK-049 WHEN YAML 가져오기 4건이 기다리는 동안 가져오기가 더 들어오면 THE SYSTEM SHALL 기다리게 하지 않고 503 `SERVICE_UNAVAILABLE` 로 거절한다.
- REQ-SOPBOOK-050 WHEN MCP 바인딩에 도구 규격 사본이 없거나 사본이 형식 · 크기 규칙에 맞지 않거나 사본의 필수 인자가 매핑되지 않았거나 사본이 받지 않는 인자를 적었으면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.
- REQ-SOPBOOK-051 WHEN 조회(`read`) 계약이 MCP 도구에 바인딩되면 THE SYSTEM SHALL 승인을 막지 않고 도구가 조회만 하는지 확인할 수 없다는 승인 검증 경고를 낸다.
- REQ-SOPBOOK-052 WHEN `returns: data` 계약에 `source` 를 적었거나 `source: knowledge_base` 계약의 `access` 가 `public` 이 아니거나 그 계약에 `requiredRoles` 가 있으면 THE SYSTEM SHALL 승인 검증 오류로 승인을 막는다.
- REQ-SOPBOOK-053 WHEN 절차집 상세와 목록을 응답하면 THE SYSTEM SHALL 최신 승인 버전에 `source: knowledge_base` 계약이 있는지를 `latestVersion.usesKnowledgeBase` 에 싣는다.
- REQ-SOPBOOK-054 WHEN 조회(`read`) 계약이 워크플로우에 바인딩되면 THE SYSTEM SHALL 승인을 막지 않고 워크플로우가 조회만 하는지 확인할 수 없다는 승인 검증 경고를 낸다.
- REQ-SOPBOOK-055 WHEN 절차집 상세와 목록을 응답하면 THE SYSTEM SHALL 최신 승인 버전의 워크플로우 바인딩에 나오는 이름표를 겹치지 않게 `latestVersion.workflowLabels` 에 싣는다.

## 하위 문서

| 문서 | 내용 | 상세를 적는 요구사항 |
| --- | --- | --- |
| [절차집 — 저장 구조](CLE-SOP-BOOK-DATA.md) | `procedure_book` · `procedure_book_version` 테이블, 승인 때 계산하는 개념 · 진입 절차 · 안내 문서 임베딩 | REQ-SOPBOOK-014, 016 |
| [절차집 — 정의 형식](CLE-SOP-BOOK-SCHEMA.md) | 개념 체계 · 절차 · 도구 계약 · 바인딩 · 안내 문서의 형식, 상속, YAML 가져오기 · 내보내기, agent-demo 형식 변환 | REQ-SOPBOOK-007 ~ 009, 011, 040 |
| [절차집 — 승인 검증](CLE-SOP-BOOK-CHECK.md) | 정의 검사 · 바인딩 검사 항목과 결과 형식 | REQ-SOPBOOK-010, 012, 013, 017 ~ 024, 036, 038 ~ 040, 050 ~ 052, 054 |
| [절차집 — 화면과 API](CLE-SOP-BOOK-UI.md) | 목록 · 편집 · 절차 그래프 · 바인딩 편집기 · 검증 결과 · 승인 · 버전 이력 · 가져오기 · 내보내기 · 템플릿 화면. REST API 와 에러 코드, 가져오기 한도는 하위 문서 [API 요청 · 응답 · 에러](CLE-SOP-BOOK-UI-API.md)에 있다 | REQ-SOPBOOK-002 ~ 004, 029 ~ 035, 041 ~ 049, 053, 055 |

요구사항 줄은 모두 이 문서에 있고 하위 문서는 표의 요구사항을 어떻게 지키는지 자세히 적는다. 그래서 하위 문서의 frontmatter `requirements` 는 비어 있다. 절차 그래프 요구사항(041 ~ 046)은 화면과 API 의 하위 문서 [절차 그래프](CLE-SOP-BOOK-UI-GRAPH.md)가 자세히 적는다. 나머지 요구사항(001, 005, 006, 015, 025 ~ 028, 037)은 이 문서가 자세히 적는다.

## 구현 위치

- `codebase/backend/src/modules/sop/procedure-books/**`: 엔티티, 저장 API, 승인 검증 요청과 승인
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-approval.service.ts`: 승인 검증 요청과 승인(「승인」 1~6단계)
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-checker.ts`: 저장 응답 · 검증 요청 · 승인이 함께 쓰는 승인 검증(정의 검사 + 바인딩 검사)
- `codebase/backend/src/modules/sop/procedure-books/{procedure-book-yaml-importer,procedure-book-yaml-import.worker,procedure-book-yaml-import.protocol}.ts`: YAML 가져오기를 돌리는 워커 스레드, 처리 시간과 대기 한도, 스레드 사이의 메시지 형식([가져오기 한도](CLE-SOP-BOOK-UI-API.md#가져오기-한도))
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-port.ts`: SOP 에이전트 노드가 쓰는 절차집 포트. 최신 승인 버전의 컴파일 결과와 벡터를 버전 ID 로 캐시한다(REQ-SOPBOOK-025)
- `codebase/backend/src/modules/sop/templates/{cafe24-cs-standard,procedure-book-templates}.ts`: 템플릿 정의, 목록과 찾기(복사본을 준다)
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-templates.controller.ts`: 템플릿 목록 API
- `codebase/backend/src/bootstrap/procedure-book-body-parser.ts`: 만들기 · 초안 저장 · 가져오기 · 검증 본문의 1MB 한도
- `codebase/backend/src/modules/sop/book/procedure-book-errors.ts`: 절차집 에러 코드 상수, 정의 형식 에러 항목의 모양
- `codebase/backend/src/modules/sop/book/{procedure-book-definition-messages,message-template,procedure-book-error-limits}.ts`: 정의 형식 에러의 코드와 영문 문장 표, 문장에 값을 끼우는 함수, 응답에 싣는 한도
- `codebase/backend/test/procedure-book.e2e-spec.ts`: 저장 API e2e
- `codebase/backend/test/procedure-book-approve.e2e-spec.ts`: 검증 요청 · 승인 e2e(LLM 스텁 임베딩)
- `codebase/backend/test/sop-tool-cafe24-template.e2e-spec.ts`: 템플릿 계약 실행 e2e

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

### 템플릿 정의는 코드 모듈로 둔다

결정일: 2026-12-12

- 백엔드 실행 이미지에는 빌드 결과(`dist`)만 들어간다.
- 기각: 저장소의 YAML 파일을 서버가 읽는 안. 빌드에 파일 복사 단계를 더해야 한다.
- 2026-12-27: 이 결정은 기본 템플릿에만 해당한다. 공유 템플릿은 DB 에 둔다.

### 저장 구조는 하위 문서로 나눈다

결정일: 2026-12-14

- 절차 그래프 요구사항(041 ~ 046)을 더하면 본문이 20,000자 한도를 넘는다. 승인된 요구사항 줄은 옮기지 않으므로 한 주제로 떼어 낼 수 있는 테이블 정의 · 임베딩 저장과 그 Rationale 을 [저장 구조](CLE-SOP-BOOK-DATA.md)로 옮겼다.
- 다른 문서가 가리키는 앵커(저장 구조 · `procedure_book_version` · 임베딩 저장)는 같은 제목의 짧은 절로 남겼다.
