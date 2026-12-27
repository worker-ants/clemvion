---
id: "CLE-SOP-INBOX"
title: "SOP 보강함"
type: "feature"
version: 4
status: "approved"
requirements: ["REQ-SOPINBOX-001", "REQ-SOPINBOX-002", "REQ-SOPINBOX-003", "REQ-SOPINBOX-004", "REQ-SOPINBOX-005", "REQ-SOPINBOX-006", "REQ-SOPINBOX-007", "REQ-SOPINBOX-008", "REQ-SOPINBOX-009", "REQ-SOPINBOX-010", "REQ-SOPINBOX-011", "REQ-SOPINBOX-012", "REQ-SOPINBOX-013", "REQ-SOPINBOX-014"]
basis_superseded: false
parent: "CLE-SOP"
ancestors: ["CLE-VISION", "CLE-SOP"]
area: "CLE-SOP"
content_hash: "8da3e180883ec756b3d6fc41113967351a182e12f760f3da8f1059bd3250d5f4"
read_as: "approved_fallback"
task: "CLE-T-Y9P0GB"
source_paths: []
mirror_sha256: "cd8f2497a43965fd9f463afcac3be6e9fec492e5b21b69aba356b8af8b940fea"
etag: "sha256-998d360f24a7aa710baf77bb391bee6ffccea04a8a1783378e5f050483280998"
---
## 개요

보강함은 [절차집](CLE-SOP-BOOK.md)으로 처리하지 못한 고객 발화를 모아 보는 화면이다. [SOP 에이전트](CLE-SOP.md) 영역의 2단계 기능이다.

SOP 에이전트 노드는 턴이 끝날 때 메시지를 받은 개념이나 절차가 없으면 `unmatched` 이벤트를 남긴다([받지 못한 발화](CLE-SOP-EVAL.md#받지-못한-발화)). 지금은 실행 하나의 절차 추적 탭에서만 이 이벤트를 볼 수 있다. 보강함은 여러 실행에 흩어진 발화를 절차집 단위로 묶어 보여 준다.

### 사용자 가치

- 절차집 편집자는 고객이 자주 묻는데 절차집에 없는 요청을 찾는다.
- 편집자는 묶음에서 바로 빈 개념이나 절차를 초안에 더하고 고객 글을 보며 채운다.
- 편집자는 새 버전을 승인한 뒤 같은 발화를 다시 분류해 해결됐는지 확인한다.

### 용어

| 용어 | 뜻 |
| --- | --- |
| 항목 | `unmatched` 이벤트 하나. 고객 메시지 하나와 그때 찾지 못한 것을 가리킨다 |
| 개념 공백 (`concept`) | 메시지에 맞는 개념이 없던 항목 |
| 절차 공백 (`procedure`) | 개념은 정했지만 맞는 절차가 없던 항목 |
| 기준 개념 | 절차 공백에서 이미 정해진 개념. 개념 공백에는 없다 |
| 묶음 | 종류와 기준 개념이 같고 글이 같거나 비슷한 항목의 모음 |
| 처리 기록 | 항목의 상태 · 제외 사유 · 다시 분류 결과를 담은 행 |

### 요구사항

- REQ-SOPINBOX-001 WHEN 워크스페이스 멤버가 절차집의 보강함을 열면 THE SYSTEM SHALL 역할과 상관없이 그 절차집으로 돈 실행의 `unmatched` 이벤트를 항목으로 보여 주고 이 기능을 배포하기 전에 쌓인 이벤트도 넣으며 dry-run 실행의 이벤트는 뺀다. 처리 기록이 없는 항목의 상태는 `new` 다.
- REQ-SOPINBOX-002 WHEN 항목을 묶으면 THE SYSTEM SHALL 종류와 기준 개념이 같은 항목끼리만 견주고 글이 같거나 임베딩 유사도가 기준값 이상이면 한 묶음으로 보여 준다. 임베딩을 쓸 수 없으면 글이 같은 항목끼리만 묶고 화면에 알린다.
- REQ-SOPINBOX-003 WHEN 새 항목이 들어오거나 묶음이 달라지면 THE SYSTEM SHALL 이미 있던 항목의 상태 · 제외 사유 · 다시 분류 결과를 바꾸지 않는다.
- REQ-SOPINBOX-004 WHEN 원문이 저장 상한에서 잘렸거나 남아 있지 않은 항목을 보여 주면 THE SYSTEM SHALL 그 사실을 표시하고 원문이 없는 항목은 다시 분류하지 않는다.
- REQ-SOPINBOX-005 WHEN 편집자 이상이 항목의 상태를 `new` · `reviewing` · `dismissed` 로 바꾸면 THE SYSTEM SHALL 바꾼 사람과 시각을 함께 저장하고 저장된 상태가 요청에 실린 이전 상태와 다른 항목은 바꾸지 않는다.
- REQ-SOPINBOX-006 WHEN 상태 변경이나 다시 분류 요청이 건수 상한을 넘거나 사유 없는 `dismissed` 이거나 `resolved` 이면 THE SYSTEM SHALL 400 `VALIDATION_ERROR` 로 거절하고 아무것도 바꾸지 않는다.
- REQ-SOPINBOX-007 WHEN 편집자 이상이 묶음에서 개념 추가나 절차 추가를 누르면 THE SYSTEM SHALL 그 묶음의 `new` 항목을 `reviewing` 으로 바꾸고 편집 중인 초안에 빈 개념이나 절차를 더한 뒤 묶음의 글과 함께 그 항목의 카드로 옮긴다. 초안은 저장 버튼을 누르기 전까지 저장하지 않는다.
- REQ-SOPINBOX-008 WHEN 뷰어가 상태 변경 · 임베딩 계산 · 다시 분류를 요청하면 THE SYSTEM SHALL 403 `EDITOR_REQUIRED` 로 거절한다.
- REQ-SOPINBOX-009 WHEN 편집자 이상이 항목을 다시 분류하면 THE SYSTEM SHALL 최신 승인 버전과 SOP runner 의 분류로 판정하고 절차집이 메시지를 받을 때만 상태를 `resolved` 로 바꾼다. 판정하는 동안 새 버전이 승인됐으면 결과만 저장한다.
- REQ-SOPINBOX-010 WHEN 다시 분류가 에러나 시간 한도로 끝나면 THE SYSTEM SHALL 그 항목의 상태와 앞서 저장한 다시 분류 결과를 그대로 두고 실패 이유를 남기며 나머지 항목은 계속 처리한다.
- REQ-SOPINBOX-011 WHEN 다른 요청이 다시 분류하고 있는 항목을 또 다시 분류하려 하면 THE SYSTEM SHALL 그 항목을 건너뛰고 모델을 부르지 않는다.
- REQ-SOPINBOX-012 WHEN 항목을 다시 분류하면 THE SYSTEM SHALL 도구를 부르지 않고 추적 이벤트를 남기지 않으며 LLM 사용량을 원래 실행에 귀속하지 않는다.
- REQ-SOPINBOX-013 WHEN 요청한 절차집이 현재 워크스페이스에 없으면 THE SYSTEM SHALL 404 `RESOURCE_NOT_FOUND` 로 답한다. 절차집은 있고 항목이 거기에 없으면 그 항목을 `not_found` 로 건너뛰고 다른 곳에 있는지를 알리지 않는다.
- REQ-SOPINBOX-014 WHEN 실행이나 절차집을 지우면 THE SYSTEM SHALL 그 실행이나 절차집에 속한 처리 기록을 함께 지운다.

## 항목

### 이벤트에서 읽는 값

항목은 따로 만들지 않는다. 조회할 때 [추적 저장 테이블](CLE-SOP-EVAL-TRACE-STORE.md#저장-테이블) `sop_trace_event` 에서 뽑는다. `unmatched` 행에는 종류(`kind`)만 있고 원문과 기준 개념이 없다. 나머지는 같은 대화의 다른 이벤트에서 읽는다.

| 값 | 읽는 곳 |
| --- | --- |
| 항목 ID | `unmatched` 행의 `id` |
| 종류 | `unmatched` 의 `data.kind` |
| 원문 | `session_id` 와 `turn_index` 가 같은 `turn_start` 가운데 첫 행의 `data.input.text` |
| 기준 개념 | `session_id` 와 `case_id` 가 같고 `id` 가 항목보다 작은 `case` 가운데 마지막 행의 `data.concept` |
| 실행 · 대화 · 턴 · 승인 버전 · 시각 | `unmatched` 행의 공통 컬럼 |

- 한 턴에 항목이 둘 이상 나올 수 있다. 개념 공백과 절차 공백이 함께 나오거나 요청 건마다 절차 공백이 나온다.
- 마지막 턴을 다시 실행해도 항목은 겹치지 않는다. `unmatched` 는 턴이 끝까지 간 뒤에 남고 그런 턴은 다시 실행할 수 없다. `turn_start` 는 시도마다 남는다. 원문은 첫 행에서 읽는다. 재시도할 메시지를 500자에서 자르던 때의 턴은 두 번째 행부터 입력이 잘려 있다.
- 원문과 기준 개념을 처리 기록에 옮겨 적지 않는다.
- 응답에 싣는 글은 추적 조회 API 와 같은 자격 증명 마스킹을 거친다([조회 API](CLE-SOP-EVAL-TRACE.md#조회-api)).
- 추적은 저장하기 전에 자격 증명을 가린다. 임베딩과 다시 분류는 이렇게 가린 글을 쓴다. 자격 증명이 아닌 글이 잘못 가려졌으면 원래 턴과 판정이 다를 수 있다([근거](../CLE-API/CLE-API-EGRESS-SURFACE.md#절차-추적은-저장-전에도-가린다)).
- 기준 개념의 이름은 최신 승인 버전에서 찾는다. 그 버전에 없는 개념이면 ID 를 그대로 보인다.
- 기준 개념을 읽지 못한 절차 공백은 「개념 알 수 없음」으로 보이고 그런 항목끼리만 견준다.

### 원문 상태

추적 이벤트의 문자열은 2,000자에서 잘리고 큰 행은 최상위 필드가 지워진다([행 크기 상한](CLE-SOP-EVAL-TRACE-STORE.md#행-크기-상한)). 지운 필드는 [지운 필드 읽기](CLE-SOP-EVAL-TRACE-STORE.md#지운-필드-읽기) 규칙으로 가린다.

| `textState` | 판정 | 화면 | 묶기 | 다시 분류 |
| --- | --- | --- | --- | --- |
| `full` | 원문이 그대로 있다 | 원문 | 한다 | 한다 |
| `cut` | `truncated[]` 에 `input.text` 가 있고 글이 남아 있다 | 앞 2,000자와 「뒷부분 잘림」 | 남은 글로 한다 | 남은 글로 한다. 결과에 「잘린 글로 분류함」을 붙인다 |
| `missing` | `input` 이 지워졌거나 `turn_start` 를 찾지 못했다 | 「원문 없음」과 실행 링크 | 하지 않는다. 혼자 한 묶음이다 | 하지 않는다. `no_input` 으로 건너뛴다 |

`missing` 항목도 `reviewing` 과 `dismissed` 로 바꿀 수 있다.

## 데이터 모델

### `sop_inbox_item`

처리 기록 테이블이다. 사람이 상태를 바꿨거나 임베딩을 계산했거나 다시 분류한 항목에만 행이 있다.

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `trace_event_id` | BIGINT | PK. 가리키는 `unmatched` 이벤트의 `id`. FK 없음 |
| `execution_id` | UUID | FK → Execution (CASCADE) |
| `procedure_book_id` · `workspace_id` | UUID | FK → ProcedureBook (CASCADE, 같은 워크스페이스). 부모의 `(id, workspace_id)` 를 가리키는 복합 FK 다 |
| `status` | Varchar(16) | `new` · `reviewing` · `resolved` · `dismissed`. 기본 `new` |
| `dismiss_reason` | Varchar(500)? | 제외 사유 |
| `status_changed_by` | UUID? | FK → User (NO ACTION). 상태를 바꾼 사람. 다시 분류로 `resolved` 가 됐으면 그 버튼을 누른 사람 |
| `status_changed_at` | TimestampTZ? | 상태를 바꾼 시각 |
| `embedding` | vector? | 원문 임베딩. 차원을 정하지 않은 pgvector 컬럼 |
| `embedding_config_id` · `embedding_model` | UUID? · Varchar? | 임베딩을 만든 설정과 모델. FK 없음 |
| `result` | Varchar(32)? | 마지막으로 판정한 다시 분류의 결과. 실패는 적지 않는다 |
| `result_reason` | Varchar(32)? | 마지막 다시 분류가 실패한 이유. 다음에 판정하면 비운다. 응답에는 `lastFailureReason` 으로 싣는다 |
| `result_version` | Integer? | `result` 를 판정할 때 쓴 승인 버전 |
| `result_concept_id` · `result_procedure_id` | Varchar? | 찾은 개념과 절차 |
| `result_at` | TimestampTZ? | `result` 를 저장한 시각 |
| `lease_token` · `lease_until` | UUID? · TimestampTZ? | 다시 분류가 진행 중이라는 표시와 만료 시각 |
| `created_at` · `updated_at` | TimestampTZ | 공통 컬럼 |

- CHECK 는 셋이다. `status` 는 네 값 가운데 하나다. `dismissed` 이면 `dismiss_reason` 이 있고 다른 상태이면 없다. `resolved` 이면 `result` 가 `procedure_found` 나 `undecided` 다.
- 새 테이블이라 제약을 `NOT VALID` 로 나누지 않는다.
- 복합 FK 의 대상은 `procedure_book` 의 UNIQUE `(id, workspace_id)` 다([범위 참조의 DB 제약](../CLE-PLAT/CLE-PLAT-DATA-FK.md#범위-참조의-db-제약)).

### 인덱스와 마이그레이션

| 테이블 | 인덱스 | 쓰는 곳 | 파일 |
| --- | --- | --- | --- |
| `sop_trace_event` | `(workspace_id, book_id, at DESC, id DESC)` WHERE `type = 'unmatched'` | 보강함 목록 | V165 |
| `sop_inbox_item` | `(execution_id)` | 실행 삭제 연쇄 | V164 |
| `sop_inbox_item` | `(procedure_book_id, workspace_id)` | 절차집 삭제 연쇄 | V164 |

- 추적 테이블의 인덱스는 `CONCURRENTLY` 로 만들어 파일을 나누고 트랜잭션을 끄는 `.conf` 를 함께 둔다([인덱스 원칙](../CLE-PLAT/CLE-PLAT-DATA-INDEX.md#원칙)).
- 원문과 기준 개념은 이미 있는 `(session_id, id)` 인덱스로 읽는다.

## 묶음

묶음은 조회할 때 계산하고 저장하지 않는다.

1. 기간과 상태에 맞는 최신 항목 300건을 읽는다.
2. 종류와 기준 개념이 같은 항목끼리 나눈다. 다시 분류가 `concept_only` 로 끝난 항목은 찾은 개념을 기준 개념으로 하는 절차 공백으로 본다.
3. 나눈 안에서 `id` 가 작은 항목부터 차례로 본다. 이미 있는 묶음의 대표와 글이 같거나 유사도가 기준값 이상이면 그 묶음에 넣는다. 여러 묶음이 맞으면 유사도가 가장 높은 묶음에 넣고 맞는 묶음이 없으면 그 항목을 대표로 새 묶음을 만든다.

- 글은 앞뒤 공백을 지우고 이어진 공백을 하나로 줄여 견준다.
- 유사도는 코사인 유사도이고 DB 에서 계산한다. 기준값은 0.75 에서 시작한다. 이 값은 agent-demo 에서 가져온 출발점이다. 한국어 고객 발화로 재서 정하기 전에는 맞는 값으로 보지 않는다.
- 새 항목은 `id` 가 가장 크므로 앞선 항목의 묶음을 바꾸지 않는다. 다만 기간이 지나 앞 항목이 목록에서 빠지거나 임베딩이 채워지면 묶음이 달라질 수 있다. 상태는 항목에 있으므로 그때도 그대로다.
- 묶음에는 저장한 ID 가 없다. 상태 변경과 다시 분류는 화면에 보인 항목 ID 로 요청한다.

### 임베딩

- 최신 승인 버전에 적힌 임베딩 설정과 모델로 만든다. 실행 중 고객 발화를 임베딩하는 설정과 같다([임베딩 저장](CLE-SOP-BOOK-DATA.md#임베딩-저장)).
- 목록 조회는 임베딩을 만들지 않는다. 편집자 이상이 화면을 열었을 때 임베딩이 없는 항목이 있으면 화면이 임베딩 계산을 요청한다. 한 번에 100건이고 남은 항목이 있으면 이어서 요청한다.
- 정리한 글이 같은 항목은 한 번만 계산해 함께 저장한다.
- 저장된 설정 ID 나 모델이 최신 승인 버전과 다르면 없는 것으로 본다. 다시 계산해 덮어쓴다.
- 설정과 모델이 같아도 프로바이더나 Base URL 이 바뀌면 벡터 길이가 다를 수 있다([SOP 절차집이 쓰는 설정](../CLE-AI/CLE-AI-MODELS.md#sop-절차집이-쓰는-설정)). 길이가 다른 벡터끼리는 유사도를 계산하지 않고 비슷하지 않은 글로 본다.
- 설정이 지워졌거나 설정의 모델이 버전에 적힌 값과 다르면 임베딩을 쓸 수 없다. 이때 화면은 절차집을 다시 승인하라고 안내한다.

## 상태 전이

| 상태 | 화면 이름 | 뜻 | 되는 길 |
| --- | --- | --- | --- |
| `new` | 새 항목 | 아직 보지 않았다 | 처리 기록이 없거나 사람이 되돌린다 |
| `reviewing` | 검토 중 | 편집자가 보고 있다 | 사람이 고르거나 「개념 추가」 · 「절차 추가」를 누른다 |
| `resolved` | 해결 | 최신 승인 버전으로 다시 분류했더니 절차집이 메시지를 받았다 | 다시 분류만 |
| `dismissed` | 제외 | 절차집에 넣지 않기로 했다 | 사람이 사유(1~500자)를 적고 고른다 |

- 사람은 어느 상태에서든 `new` · `reviewing` · `dismissed` 로 바꿀 수 있다. `dismissed` 에서 벗어나면 사유를 지운다.
- 상태 변경 요청에는 화면에 보인 상태(`from`)를 싣는다. 지금 상태와 다르면 그 항목은 `status_changed` 로 건너뛴다. 다른 사람이 방금 적은 제외 사유를 덮어쓰지 않기 위해서다.
- `resolved` 는 결과를 낸 승인 버전과 함께 보인다. 뒤에 새 버전을 승인해도 저절로 풀리지 않는다. 다시 확인하려면 `reviewing` 으로 되돌린 뒤 다시 분류한다.

## 다시 분류

### 판정

1. 최신 승인 버전을 한 번 읽어 요청의 모든 항목에 쓴다.
2. 항목마다 빈 세션 상태로 runner 의 [개념 분류](CLE-SOP-TURN-CASE.md#한-메시지의-여러-요청-1단계)를 부른다.
3. 기준 개념이 분류 결과에 있으면 그 개념을, 없으면 주 요청의 개념을 대상으로 삼는다.
4. 그 개념으로 runner 의 [후보 절차 검색](CLE-SOP-TURN-CASE-SELECT.md#후보-절차-검색-2단계)과 [절차 선택](CLE-SOP-TURN-CASE-SELECT.md#절차-선택-3단계)의 분류까지 부르고 멈춘다. 값 획득 · 확인 · 실행 · 응답 작성은 하지 않는다.

| 결과 | 화면 이름 | 뜻 | 상태 |
| --- | --- | --- | --- |
| `procedure_found` | 절차 찾음 | 절차 하나를 골랐다. 고객 조건이 맞지 않아 거절될 절차를 고른 것도 넣는다 | `resolved` |
| `undecided` | 후보 절차가 여럿 | 후보 절차가 있고 분류가 「방법을 정하지 않음」을 골랐다. 운영에서는 선택지를 내거나 조건을 묻는다 | `resolved` |
| `concept_only` | 개념만 찾음 | 개념은 찾았고 맞는 절차가 없다 | 그대로 |
| `none` | 맞는 개념 없음 | 맞는 개념이 없다 | 그대로 |
| `human` · `end` | 상담원 연결 · 대화 끝 | 상담원 연결이나 대화 끝을 골랐다 | 그대로 |
| `failed` | 판정 실패 | 판정하지 못했다. 이유는 아래 표에 있다 | 그대로. 이유만 저장하고 앞서 판정한 결과는 남긴다 |
| `skipped` | 건너뜀 | 처리하지 않았다. 이유는 아래 표에 있다 | 그대로. 저장하지 않는다 |

| 이유 | 언제 |
| --- | --- |
| `provider_error` | 모델 호출이 재시도 뒤에도 실패했다 |
| `invalid_answer` | 모델 답이 두 번 모두 형식에 맞지 않았다 |
| `narrow_failed` | 개념이나 진입 절차 후보를 임베딩으로 추리지 못했다 |
| `model_unavailable` | 쓸 모델 설정이 없다 |
| `time_limit` | 요청 시간 한도에 닿았다 |
| `not_found` | 항목이 없거나 실행이 지워졌다 |
| `not_open` | 상태가 `new` · `reviewing` 이 아니다 |
| `in_progress` | 다른 요청이 분류하고 있다 |
| `no_input` | 원문이 없거나 고객 정보(`principal`)가 크기 상한으로 지워졌다 |

앞의 다섯은 `failed`, 뒤의 넷은 `skipped` 의 이유다.

형식에 맞지 않는 답은 runner 의 턴과 다르게 다룬다. 턴은 이런 답을 「해당 없음」으로 보고 대화를 이어 간다([구조화 출력](CLE-SOP-TURN-LLM.md#구조화-출력)). 보강함은 어댑터가 호출 기록에 남기는 형식 위반 표시(`schemaViolation`)를 보고 `invalid_answer` 로 가른다. 모델이 답하지 못한 것을 절차집에 없는 요청으로 보이면 안 되기 때문이다.

절차집이 메시지를 받았다고 보는 결과는 `procedure_found` 와 `undecided` 다. 운영에서 [받지 못한 발화](CLE-SOP-EVAL.md#받지-못한-발화)로 세지 않는 기준과 같다. 개념에 절차가 하나뿐이고 고객 조건으로 빠진 후보가 없으면 runner 는 분류 없이 그 절차로 들어간다. 다시 분류도 같으므로 이런 개념은 개념만 맞으면 `procedure_found` 다.

### 분류에 쓰는 값

- **앞 대화**: 같은 대화의 앞선 턴에서 `turn_start` 와 `reply` 를 읽어 runner 와 같은 모양으로 만든다. 에러로 끝난 시도(`turn_end` 의 `reason` 이 `error`)는 뺀다. 저장할 때 잘린 글은 잘린 대로 쓴다. 고객이 고른 절차의 이름은 최신 승인 버전에서 찾고 없으면 ID 를 쓴다.
- **고객**: `turn_start` 에 남은 `principal` 을 쓴다. 역할은 runner 가 턴을 시작할 때처럼 `ToolPort.principalRoles` 로 구한다. 이 함수는 외부 API 를 부르지 않는다. `principal` 이 지워진 항목을 로그인하지 않은 고객으로 보면 판정이 달라지므로 그런 항목은 건너뛴다.
- **모델**: 원래 노드(`node_id`)의 지금 판단용 모델 설정을 쓴다. 노드의 모델 이름이 표현식이면 실행 밖에서 값을 알 수 없으므로 그 설정의 기본 모델을 쓴다. 노드가 없으면 워크스페이스 기본 채팅 모델을 쓴다.
- **한도**: 후보 수와 앞 대화 길이는 노드 실행과 같은 [서버 설정](CLE-SOP-TURN-RESIL.md#서버-설정의-값)을 쓴다.
- 요청 건과 받은 값은 되살리지 않는다. 그래서 진행 중이던 요청 건에 기대어 정해진 판단은 원래 대화와 다를 수 있다.

사용량은 워크스페이스 · 모델과 함께 남기고 워크플로우 · 실행 · 노드 실행은 비운다([사용량 귀속 현황](../CLE-AI/CLE-AI-USAGE.md#사용량-귀속-현황)). 턴 밖의 호출이라 runner 의 [사용량 기록](CLE-SOP-TURN-LLM.md#사용량-기록)과 달리 추적의 `llm` 이벤트도 남기지 않는다.

### 동시 요청과 실패

1. 시작할 때 항목들을 `id` 순서로 한 번에 점유한다. 점유는 `lease_token` 과 2분 뒤 만료 시각을 적는 조건부 갱신이다. 만료되지 않은 점유가 있는 항목은 `in_progress` 로 건너뛴다.
2. 항목을 4건씩 함께 분류하고 하나가 끝날 때마다 저장한다. 한 항목의 실패는 다른 항목에 영향을 주지 않는다.
3. 저장할 때 `lease_token` 이 같은 행만 고치고 점유를 푼다.
4. `resolved` 는 상태가 아직 `new` · `reviewing` 이고 쓴 버전이 아직 최신일 때만 적는다. 아니면 결과만 적는다.
5. 요청 전체는 45초까지다. 시한이 되면 진행 중인 LLM 호출을 끊고 임베딩 호출은 기다리기를 멈추며 남은 항목을 `time_limit` 로 끝낸다. 앞단 프록시가 흔히 쓰는 60초보다 짧게 둔 값이다.

서버가 도중에 죽으면 끝난 항목의 결과는 남고 나머지는 상태가 그대로다. 점유는 2분 뒤 풀려 다시 누를 수 있다.

## API

응답 봉투와 에러 형식은 [응답 규약](../CLE-API/CLE-API-CONV-RESP.md)을 따른다. `:id` 는 절차집 UUID 다.

| 메서드 | 경로 | 역할 | 하는 일 |
| --- | --- | --- | --- |
| GET | `/api/procedure-books/:id/inbox` | 멤버 | 묶음과 항목 조회 |
| PATCH | `/api/procedure-books/:id/inbox` | 편집자 | 상태 변경 |
| POST | `/api/procedure-books/:id/inbox/embed` | 편집자 | 임베딩 계산 |
| POST | `/api/procedure-books/:id/inbox/reclassify` | 편집자 | 다시 분류 |

POST 둘은 절차집의 하위 채널 `inbox` 에 하는 동작이다([명명 규칙](../CLE-API/CLE-API-CONV-URL.md#22-명명-규칙)의 RPC 형태 하위 채널 액션). 자원을 만들지 않으므로 200 이다([HTTP 상태 코드](../CLE-API/CLE-API-CONV-RESP.md#6-http-상태-코드)).

### 요청

| 요청 | 값 |
| --- | --- |
| 조회 | `period` · `startDate` · `endDate` 는 [통계의 SOP 탭](../CLE-OBS/CLE-OBS-STATS.md#sop-탭)과 같은 규칙이고 비우면 `7d` 다. `status` 는 `open`(기본, `new` 와 `reviewing`) · `resolved` · `dismissed` · `all` 이다 |
| 상태 변경 | `{ items: [{ id, from }], status, dismissReason? }`. 1~300건 |
| 임베딩 계산 | `{ ids }`. 1~100건 |
| 다시 분류 | `{ ids }`. 1~20건 |

### 응답

```json
{
  "latestVersion": 4,
  "limited": false,
  "similarity": { "state": "pending", "missing": 12 },
  "groups": [{
    "kind": "procedure",
    "concept": { "id": "refund", "label": "환불" },
    "items": [{
      "id": 1042, "status": "dismissed", "dismissReason": "광고 문의",
      "text": "…", "textState": "full", "at": "…", "bookVersion": 3,
      "workflowId": "…", "executionId": "…", "sessionId": "…", "turnIndex": 2,
      "changedBy": { "id": "…", "name": "…" }, "changedAt": "…",
      "result": { "outcome": "none", "version": 4, "concept": null, "procedure": null, "at": "…" },
      "lastFailureReason": null
    }]
  }]
}
```

- 묶음은 열린 항목이 많은 순서이고 같으면 최신 항목이 있는 묶음이 앞이다. 묶음 안은 최신 항목부터다.
- `limited` 는 조건에 맞는 항목이 300건을 넘어 최신 것만 실었으면 `true` 다.
- `similarity.state` 는 `ready` · `pending`(임베딩이 없는 항목이 있다) · `unavailable`(설정을 쓸 수 없다)이다.
- `similarity.missing` 은 임베딩이 없는 항목 수다. `ready` 면 0 이고 `unavailable` 이면 `null` 이다.
- 값이 없는 필드는 빼지 않고 `null` 로 싣는다. 개념 공백 묶음의 `concept`, `missing` 항목의 `text`, 제외하지 않은 항목의 `dismissReason`, 처리하지 않은 항목의 `changedBy` · `changedAt` · `result` 가 그렇다.
- `result` 는 마지막으로 판정한 결과다. `lastFailureReason` 은 마지막 다시 분류가 실패했을 때의 이유이고 실패하지 않았으면 `null` 이다. 둘 다 있으면 판정한 뒤에 다시 돌린 분류가 실패한 것이다. `result` 에 `failed` 가 적힌 옛 행은 `result` 를 `null` 로 싣고 이유만 보인다.
- 상태 변경은 `{ changed: [id], skipped: [{ id, reason }] }` 를 돌려준다. 여기의 `reason` 은 `not_found`(이 절차집에 그 항목이 없다)와 `status_changed`(저장된 상태가 `from` 과 다르다) 둘이다. 다시 분류의 이유 표와는 별개의 목록이다.
- 임베딩 계산은 `{ state, embedded }` 를 돌려준다. 조건에 맞지 않는 ID 는 세지 않는다. `state` 는 `done` · `unavailable` · `failed` 다. 실패해도 200 이고 화면은 글이 같은 항목끼리만 묶는다.
- 다시 분류는 `{ version, items: [{ id, outcome, reason, status, concept, procedure }] }` 를 돌려준다.

### 에러

| 코드 | HTTP | 언제 |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | 요청 값이 틀렸다. 건수 초과, 사유 없는 `dismissed`, `resolved` 요청, 90일을 넘는 사용자 지정 기간을 포함한다 |
| `EDITOR_REQUIRED` | 403 | 뷰어가 PATCH 나 POST 를 요청했다 |
| `NOT_A_MEMBER` | 403 | 워크스페이스 멤버가 아니다 |
| `RESOURCE_NOT_FOUND` | 404 | 절차집이 현재 워크스페이스에 없다 |

새 에러 코드는 없다. 항목마다 다른 결과는 에러로 답하지 않고 응답의 `reason` 에 싣는다.

## 화면

절차집 [상세](CLE-SOP-BOOK-UI.md#상세)에 「보강함」 탭을 더한다.

- **조건**: 기간과 상태를 고른다. 처음 열면 최근 30일의 열린 항목을 보인다. 개념 공백과 절차 공백은 화면에서 나눠 본다. 필터 아래에 기준 시간대의 이름을 보인다([기간 해석](../CLE-OBS/CLE-OBS-STATS.md#기간-해석)).
- **묶음**: 대표 글, 기준 개념, 항목 수, 마지막 시각을 보인다. 펼치면 항목마다 원문 · 상태 · 승인 버전 · 다시 분류 결과와 실행 상세 링크를 보인다. 마지막 다시 분류가 실패했으면 앞서 판정한 결과 옆에 실패한 이유를 따로 보인다. `undecided` 로 풀린 항목에는 「후보 절차가 여럿」을 붙인다.
- **개념 추가 · 절차 추가**: 개념 공백에는 「개념 추가」, 절차 공백에는 「절차 추가」를 둔다. 누르면 묶음의 `new` 항목을 `reviewing` 으로 바꾸고 편집 중인 초안에 빈 개념이나 절차를 더한다. 「개념 체계」나 「절차」 탭의 「추가」 버튼과 같은 동작이다. 이어서 그 탭의 새 카드로 옮기고 탭 위에 묶음의 글을 5건까지 참고로 보인다. 상태가 바뀐 묶음이 고른 조건에서 빠져 목록에서 사라져도 같다. 글을 정의에 자동으로 넣지 않는다. 저장 버튼을 눌러야 초안에 저장된다.
- **제외**: 사유를 받는 대화상자를 연다.
- **다시 분류**: 버튼에 쓸 승인 버전과 건수를 적는다. 열린 항목이 20건을 넘으면 오래된 20건을 처리하고 남은 수를 보인다. 초안에 승인 안 된 변경이 있으면 그 변경은 쓰이지 않는다고 알린다.
- **알림**: 비슷한 글을 묶지 못했거나 최신 300건만 보일 때 목록 위에 알린다.

탭을 옮길 때 편집 중인 초안은 그대로다. 뷰어에게는 버튼을 보이지 않는다.

## 권한과 워크스페이스 경계

| 동작 | 소유자 · 관리자 · 편집자 | 뷰어 |
| --- | --- | --- |
| 묶음 · 원문 · 상태 · 결과 조회 | 가능 | 가능 |
| 상태 변경 · 임베딩 계산 · 다시 분류 | 가능 | 403 `EDITOR_REQUIRED` |

원문 조회 권한은 [절차 추적 조회](CLE-SOP-EVAL-TRACE.md#조회-api)와 같고 쓰기 권한은 [절차집 편집](CLE-SOP-BOOK.md#자원과-권한)과 같다. 경계는 세 곳에서 지킨다.

1. 모든 요청은 절차집을 ID 와 현재 워크스페이스로 먼저 찾는다.
2. 이벤트는 `workspace_id` · `book_id` · `type` 과 dry-run 이 아닌 실행이라는 조건으로만 읽는다. 요청의 항목 ID 도 같은 조건으로 걸러 남은 것만 처리한다. `turn_start` · `case` · `reply` 를 읽을 때도 `workspace_id` 를 건다.
3. 처리 기록의 복합 FK 가 다른 워크스페이스의 절차집을 가리키는 행을 막는다.

## 삭제

- 실행을 지우면 추적 이벤트와 처리 기록이 함께 지워진다. 그 발화는 보강함에서 사라진다.
- 절차집을 지우면 처리 기록이 함께 지워진다. 추적 이벤트는 실행이 남아 있는 동안 남고 실행의 추적 탭에서 볼 수 있다.
- 처리 기록에 따로 보존 기간을 두지 않는다.

## 구현 위치

- `codebase/backend/migrations/V164__sop_inbox_item.sql`, `codebase/backend/migrations/V165__sop_trace_event_unmatched_index.sql`, `codebase/backend/migrations/V165__sop_trace_event_unmatched_index.conf`
- `codebase/backend/src/modules/sop/inbox/`: 컨트롤러, 조회, 묶기, 상태 변경, 다시 분류
- `codebase/backend/src/modules/sop/runner/`: 개념 분류부터 절차 선택의 분류까지만 부르는 진입 함수. `routeMessage` 와 `selectProcedure` 의 판정을 함께 쓴다
- `codebase/frontend/src/components/procedure-book/`: 「보강함」 탭
- `codebase/backend/test/sop-inbox.e2e-spec.ts`

## Rationale

### 항목은 조회할 때 이벤트에서 뽑는다

결정일: 2026-12-25

이미 쌓인 이벤트가 옮기는 작업 없이 보강함에 나온다. 고객의 턴을 저장하는 트랜잭션에 쓰기를 더하지 않는다.

- 기각: 이벤트를 저장할 때 항목 행을 함께 만드는 안. 배포 전 이벤트를 채우는 작업이 따로 필요하고 항목 저장이 실패하면 고객의 턴도 실패한다.
- 기각: 원문을 항목에 옮겨 적는 안. 실행을 지워도 고객 글이 남을 길이 생긴다.

### 상태는 항목에 두고 묶음은 저장하지 않는다

결정일: 2026-12-25

묶음은 새 발화 · 기간 · 임베딩 모델에 따라 달라진다. 상태를 묶음에 두면 사람이 제외한 기록이 처음 보는 발화에 붙을 수 있다.

- 기각: 묶음 행을 만들어 상태를 두는 안. 묶음이 갈라지거나 합쳐질 때 상태를 어느 쪽에 남길지 정할 수 없다.
- 기각: 묶음 ID 로 상태를 바꾸는 안. 화면을 연 뒤 들어온 항목까지 함께 바뀐다.

### 추적 이벤트 대신 실행에 FK 를 건다

결정일: 2026-12-25

추적 행은 실행을 지울 때만 연쇄로 지워진다. 실행에 건 FK 하나로 같은 때에 처리 기록이 지워진다.

- 기각: `sop_trace_event(id)` 를 가리키는 FK. 실행을 지울 때 추적 행마다 처리 기록을 찾는 검사가 붙는다. 대부분의 추적 행은 `unmatched` 가 아니다.

### 절차집 참조는 복합 FK 로 건다

결정일: 2026-12-25

추적 이벤트의 `book_id` 에는 FK 가 없다. 처리 기록은 사람이 고치는 행이고 절차집과 함께 지워야 하므로 FK 가 필요하다. 워크스페이스까지 묶으면 다른 워크스페이스의 절차집을 가리키는 행을 DB 가 막는다.

- 기각: 추적 이벤트처럼 FK 없이 두는 안. 절차집을 지워도 실행이 남아 있는 동안 제외 사유가 남는다.

### 임베딩은 편집자의 화면이 요청할 때 만든다

결정일: 2026-12-25

아무도 보지 않는 발화에 비용을 쓰지 않는다. 조회 요청은 외부 호출 없이 끝난다.

- 기각: 턴을 저장할 때 만드는 안. 고객 응답이 늦어지고 보지 않을 글까지 계산한다.
- 기각: 조회할 때 만드는 안. 뷰어의 조회에 비용이 들고 프로바이더에 장애가 나면 목록도 열리지 않는다.
- 기각: 승인 버전처럼 벡터를 JSONB 로 두는 안. 항목이 300건이면 목록을 열 때마다 벡터 300개를 서버로 읽어 와 견줘야 한다. pgvector 는 문서 청크와 에이전트 메모리가 이미 쓰고 DB 에서 견줄 수 있다.

### 다시 분류는 runner 의 판정을 쓰고 값 획득 전에 멈춘다

결정일: 2026-12-25

운영과 같은 규칙으로 판정해야 `resolved` 를 믿을 수 있다. 절차 선택은 「방법을 정하지 않음」이 나오면 조건을 풀려고 조회 도구를 부른다. 지나간 대화의 고객 정보로 외부 API 를 부르지 않도록 그 앞에서 멈춘다.

- 기각: 보강함용 분류를 따로 만드는 안. 두 규칙이 어긋나면 해결 표시가 틀린다.
- 기각: 사용량을 원래 노드 실행에 귀속하는 안. [대화당 비용](CLE-SOP-EVAL-METRIC.md#제품-지표)이 다시 분류할 때마다 늘어난다.
- 기각: 「방법을 정하지 않음」을 `resolved` 로 보지 않는 안. 운영은 이 메시지를 받은 것으로 세므로 절차집을 고친 뒤에도 보강함에만 계속 남는다. 화면에는 절차 하나를 고른 것과 구분해 보인다.
- 기각: `human` · `end` 를 `resolved` 로 보는 안. 운영에서도 이런 메시지를 받지 못한 발화로 세지 않지만 절차집을 고쳐서 풀린 것은 아니다. 사람이 보고 제외할지 정한다.

### 동시에 누르면 항목마다 점유로 가른다

결정일: 2026-12-25

모델 호출은 몇 초씩 걸려서 DB 잠금을 쥔 채 기다릴 수 없다. 만료 시각이 있는 점유는 서버가 죽어도 저절로 풀린다.

- 기각: 절차집 하나에 다시 분류 하나만 허용하는 안. 서로 다른 묶음을 보는 두 사람이 서로를 막는다.
- 기각: 점유 없이 마지막 저장을 남기는 안. 같은 항목에 모델 비용을 두 번 쓴다.

### 목록은 페이지로 나누지 않는다

결정일: 2026-12-25

묶음은 읽은 항목 전체를 견줘 만든다. 페이지마다 따로 묶으면 같은 글이 두 묶음으로 갈린다. 그래서 최신 300건까지만 읽고 `limited` 로 알린다. 저장한 자원의 목록이 아니라 계산한 결과 하나라서 경로도 실행의 `sop-trace` 처럼 단수 `inbox` 로 둔다.

- 기각: 항목을 페이지로 주고 화면에서 묶는 안. 유사도를 화면에서 계산하려면 벡터를 모두 내려보내야 한다.

### 목록용 부분 인덱스를 더한다

결정일: 2026-12-25

목록은 절차집 하나의 `unmatched` 만 최신순으로 읽는다. 부분 인덱스는 이 이벤트만 담아 크기가 작고 다른 이벤트를 저장할 때는 갱신되지 않는다.

- 기각: 이미 있는 `(workspace_id, type, at)` 만 쓰는 안. 절차집이 여럿이면 같은 기간의 다른 절차집 이벤트까지 읽고 버린다.

### 실패한 다시 분류는 앞서 판정한 결과를 지우지 않는다

결정일: 2026-12-27

모델 호출이 잠깐 실패하거나 시간 한도에 닿아도 앞서 판정한 결과는 여전히 맞다. 실패로 덮으면 `concept_only` 로 절차 공백에 묶인 항목이 개념 공백으로 돌아가고 편집자는 앞서 본 판정을 다시 볼 수 없다. 그래서 실패하면 `result_reason` 만 적는다. 이미 덮인 옛 행의 결과는 남아 있지 않아 되살릴 수 없다.

- 기각: 실패한 시각과 버전을 담을 컬럼을 더하는 안. 편집자에게 필요한 것은 다시 눌러야 하는지와 그 이유다.
