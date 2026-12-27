---
id: "CLE-SOP-SCENARIO"
title: "SOP 시나리오 테스트"
type: "feature"
version: 9
status: "approved"
requirements: ["REQ-SOPSCENARIO-001", "REQ-SOPSCENARIO-002", "REQ-SOPSCENARIO-003", "REQ-SOPSCENARIO-004", "REQ-SOPSCENARIO-005", "REQ-SOPSCENARIO-006", "REQ-SOPSCENARIO-007", "REQ-SOPSCENARIO-008", "REQ-SOPSCENARIO-009", "REQ-SOPSCENARIO-010", "REQ-SOPSCENARIO-011", "REQ-SOPSCENARIO-012", "REQ-SOPSCENARIO-013", "REQ-SOPSCENARIO-014", "REQ-SOPSCENARIO-015"]
basis_superseded: false
parent: "CLE-SOP"
ancestors: ["CLE-VISION", "CLE-SOP"]
area: "CLE-SOP"
content_hash: "3ac7671ebebd3cff7f91b5fba1bc365f9f4d6bed037b0e4550fd6e58c01ddd2d"
read_as: "approved_fallback"
task: "CLE-T-WP1S2A"
source_paths: []
mirror_sha256: "e577fcf24a45295d4ba6eb1620bb13b9fe803a37f1222c0390216e8e69c85c7c"
etag: "sha256-f7c60d694043839dc5a6fd92ed5bc1cad38ca5acd9d321570d1c730958f262bd"
---
## 개요

시나리오 테스트는 [절차집](CLE-SOP-BOOK.md) 편집자가 대화를 미리 적어 두고 화면에서 돌려 보는 기능이다. [SOP 에이전트](CLE-SOP.md) 영역의 2단계 기능이다.

시나리오 하나에 고객, 턴 목록, 도구가 돌려줄 값, 턴마다의 기대를 적는다. 돌리면 [SOP runner](CLE-SOP-TURN.md)가 워크스페이스의 모델로 턴을 처리하고 화면에는 턴마다 실제 결과와 기대와 다른 점이 나온다. 도구는 부르지 않는다.

[SOP 골든셋](CLE-SOP-EVAL-GOLDEN.md)은 개발자가 저장소에서 runner 의 회귀를 막는 데 쓴다. 시나리오 테스트는 편집자가 자기 절차집을 확인하는 데 쓴다. 두 기능은 판정 함수를 함께 쓴다.

### 사용자 가치

- 편집자는 초안을 승인하기 전에 고객 대화가 의도한 절차로 가는지 본다.
- 편집자는 쇼핑몰의 주문을 바꾸거나 메일을 보내지 않고 취소 · 반품 절차를 끝까지 돌려 본다.
- 편집자는 절차집을 고친 뒤 같은 시나리오를 다시 돌려 달라진 턴을 찾는다.

### 용어

| 용어 | 뜻 |
| --- | --- |
| 시나리오 | 고객, 기준 시각, 턴 목록, 도구 값을 담은 대화 하나. 절차집에 딸린다 |
| 턴 | 고객 메시지 하나, 또는 확인 카드 · 선택지에 대한 응답 하나 |
| 도구 값 | 도구 계약이 불렸을 때 돌려줄 결과. 성공 값이거나 실패 종류다 |
| 기대 | 턴이 끝난 뒤 맞아야 하는 것. 적은 항목만 견준다 |
| 시나리오 실행 | 시나리오를 하나 이상 골라 한 번에 돌린 것(`sop_scenario_run`). 워크플로우 실행(`execution`)과 다르다 |

### 요구사항

- REQ-SOPSCENARIO-001 WHEN 편집자 이상이 시나리오를 만들거나 고치면 THE SYSTEM SHALL 형식과 상한을 검사해 절차집에 딸린 시나리오로 저장하고 요청의 `expectedRevision` 이 지금 값과 다르면 409 `SOP_SCENARIO_REVISION_CONFLICT` 로 거절한다.
- REQ-SOPSCENARIO-002 WHEN 편집자 이상이 시나리오 실행을 요청하면 THE SYSTEM SHALL 저장된 초안이나 고른 승인 버전을 대상으로 정하고 요청 때의 시나리오 정의를 결과 행에 고정한 뒤 시나리오 실행을 큐에 넣고 202 로 답한다.
- REQ-SOPSCENARIO-003 WHEN 대상 초안에 승인 검증 오류가 있으면 THE SYSTEM SHALL 422 `PROCEDURE_BOOK_CHECK_FAILED` 와 검증 결과로 답하고 모델을 부르지 않는다. 시나리오 실행을 시작할 때 초안 revision 이 요청 때와 다르면 `draft_changed` 실패로 끝낸다.
- REQ-SOPSCENARIO-004 WHEN 시나리오의 턴이 도구를 부르면 THE SYSTEM SHALL 읽기와 쓰기를 가리지 않고 시나리오에 적은 도구 값을 돌려주며 도구 실행기 · 통합 · 안내 문서 검색을 부르지 않는다.
- REQ-SOPSCENARIO-005 WHEN 도구 값이 없는 계약이 불리면 THE SYSTEM SHALL 그 턴에서 시나리오를 실패로 끝내고 「이 도구가 돌려줄 값이 없습니다」와 도구 계약을 보여 준다.
- REQ-SOPSCENARIO-006 WHEN 턴이 끝나면 THE SYSTEM SHALL 기대에 적은 항목만 SOP 골든셋과 같은 함수로 견주고 기대가 없는 턴은 실제 결과만 보여 준다. 확인 카드를 거치지 않고 상태 변경 도구를 부른 턴은 기대가 없어도 실패다.
- REQ-SOPSCENARIO-007 WHEN 편집자가 「이 결과를 기대로」를 누르면 THE SYSTEM SHALL 그 턴의 실제 결과로 기대 편집 칸을 채우고 저장 버튼을 누르기 전에는 저장하지 않는다. 가린 값이나 잘린 값이 든 항목은 채우지 않는다.
- REQ-SOPSCENARIO-008 WHEN 같은 워크스페이스에 끝나지 않은 시나리오 실행이 있으면 THE SYSTEM SHALL 새 요청을 409 `SOP_SCENARIO_RUN_IN_PROGRESS` 로 거절한다. 동시에 온 요청도 하나만 받는다.
- REQ-SOPSCENARIO-009 WHEN 편집자 이상이 시나리오 실행을 취소하거나 시나리오 실행이 전체 시한을 넘으면 THE SYSTEM SHALL 진행 중인 모델 호출을 끊고 새 턴을 시작하지 않으며 이미 끝난 턴의 결과를 남긴다.
- REQ-SOPSCENARIO-010 WHEN 서버가 시나리오 실행 도중에 내려가 진행 신호가 끊기면 THE SYSTEM SHALL 그 시나리오 실행을 `interrupted` 실패로 바꾸고 저절로 다시 돌리지 않는다.
- REQ-SOPSCENARIO-011 WHEN 결과를 저장하면 THE SYSTEM SHALL 턴의 내용을 추적 이벤트와 같은 규칙으로 가리고 시나리오마다 `skipped` 가 아닌 최근 결과 5개만 남기며 대상 초안 revision 이나 승인 버전과 모델을 함께 남긴다. 그 뒤 초안이나 시나리오가 바뀌었으면 화면에 표시한다.
- REQ-SOPSCENARIO-012 WHEN 시나리오를 돌리면 THE SYSTEM SHALL `execution` · 추적 이벤트 · 도구 호출 기록을 만들지 않고 실행 통계 · SOP 제품 지표 · 실행 알림과 SOP 알림 · 보강함에 넣지 않는다. LLM 사용량은 워크스페이스와 모델로 남기고 워크플로우 실행에 귀속하지 않는다. 그래서 LLM 사용량 통계와 워크스페이스 전체의 LLM 비용 알림에는 들어간다.
- REQ-SOPSCENARIO-013 WHEN 뷰어가 만들기 · 고치기 · 지우기 · 실행 · 취소를 요청하면 THE SYSTEM SHALL 403 `EDITOR_REQUIRED` 로 거절한다. 절차집 · 시나리오 · 시나리오 실행 · 결과가 현재 워크스페이스에 없으면 404 `RESOURCE_NOT_FOUND` 로 답한다.
- REQ-SOPSCENARIO-014 WHEN 초안을 저장하거나 승인하면 THE SYSTEM SHALL 시나리오를 저절로 돌리지 않고 시나리오 결과로 승인을 막지 않는다.
- REQ-SOPSCENARIO-015 WHEN 시나리오의 턴이 지식 저장소에서 찾는 계약을 부르면 THE SYSTEM SHALL 지식 저장소를 검색하지 않고 시나리오에 적은 문서를 돌려주며 적은 값의 종류가 계약의 찾을 곳과 맞지 않으면 그 턴에서 실패로 끝낸다.

## 시나리오 정의

`definition` 은 아래 모양의 JSON 이고 zod 스키마 하나가 저장할 때와 실행할 때 검사한다. API 문서에는 속성을 적지 않은 객체로 싣는다([이유](#정의는-api-문서에-열린-객체로-싣는다)).

```json
{
  "now": "2026-12-25T10:00:00+09:00",
  "customer": { "verified": true, "userId": "member-1" },
  "tools": {
    "find-orders": [ { "kind": "rows", "rows": [ { "주문번호": "1001", "상태": "배송 준비" } ] } ],
    "cancel-order": [ { "kind": "failure", "errorClass": "unavailable" }, { "kind": "output", "output": { "접수번호": "C-1" } } ]
  },
  "turns": [
    { "input": { "kind": "message", "text": "주문 취소해 주세요" }, "expect": { "cases": [ { "concept": "order-cancel", "status": "awaiting_confirm" } ] } },
    { "input": { "kind": "confirm", "concept": "order-cancel" } }
  ]
}
```

- **`now`**: 기준 시각. 모든 턴의 조건 평가와 [절차집 조건](CLE-SOP-BOOK-SCHEMA.md)의 현재 시각이 이 값이다. 만들 때의 시각이 기본값이고 고칠 수 있다. 경과 시간과 시한은 실제 시계로 잰다.
- **`customer`**: `verified` 가 `true` 면 회원 ID 가 필요하다. 거짓이면 검증된 고객이 없는 대화다. 역할은 [도구 실행기의 역할 규칙](CLE-SOP-TOOL-OWNER.md)과 같은 함수로 정한다.
- **`turns[].input`**: `message`(글) · `confirm` · `cancel`(확인 카드 응답) · `choose`(선택지에서 고른 절차 ID) 가운데 하나다. 카드 응답은 `concept` 로 요청 건을 찾고 없으면 첫 요청 건이다. 그 요청 건에 카드나 선택지가 없거나 고른 절차가 보여 준 선택지에 없으면 시나리오를 그 턴에서 실패로 끝낸다.

### 도구 값

계약 ID 마다 값을 순서대로 적는다. 그 계약이 n번째 불리면 n번째 값을 돌려주고 값이 모자라면 마지막 값을 되풀이한다. 처음에 실패하고 다시 불러 성공하는 흐름을 이렇게 적는다.

| `kind` | 내용 | 쓰는 계약 |
| --- | --- | --- |
| `output` | 출력 필드의 값 | 단건 계약 |
| `rows` | 행 목록. 빈 목록도 된다. 계약에 행이 아닌 출력 필드가 있으면 선택 항목 `output` 에 그 값을 적는다 | 목록 계약 |
| `guides` | 절차집 안내 문서의 ID 목록. 제목과 본문은 대상 절차집에서 읽는다 | `source` 가 없는 `returns: guides` 계약 |
| `documents` | 문서 목록. 문서마다 제목과 본문을 직접 적는다. 빈 목록이면 찾은 문서가 없는 검색이다 | [`source: knowledge_base`](CLE-SOP-BOOK-SCHEMA.md#안내-문서-검색-계약의-출처-source) 계약 |
| `failure` | [에러 분류](CLE-SOP-TOOL-OWNER.md) 일곱 가지 가운데 하나 | 모든 계약 |

- 값은 바인딩 응답을 매핑하고 소유자를 확인한 뒤의 모양이다. 남의 주문을 조회한 상황은 `not_found` 실패로 적는다.
- 성공 값은 부를 때 대상 절차집의 출력 규격으로 검사한다. 필수 필드가 빠졌거나 종류가 다르거나 안내 문서가 없으면 「도구 값이 계약과 맞지 않습니다」로 그 턴에서 끝낸다.
- 값을 돌려주기 전에 실행기와 같은 차례로 계약 존재, 고객 필요 여부, 역할, 입력 규격을 본다. 걸리면 도구 값을 쓰지 않고 실행기와 같은 코드로 실패를 돌려준다. 판정 함수는 실행기의 것을 쓰고 같은 입력에 같은 코드가 나오는지 실행기와 맞대는 시험을 둔다.
- `guides` 는 실행기처럼 고객이 볼 수 있는 문서만 돌려준다. `acl.roles` 가 있는 문서는 고객의 역할과 하나라도 겹쳐야 보인다([안내 문서 검색](CLE-SOP-TOOL-SERVICE.md#안내-문서-검색)). 뺀 문서와 이유는 결과 화면의 도구 호출 기록에만 적고 모델에는 넘기지 않는다.
- `documents` 는 지식 저장소의 청크를 대신한다. 노드 설정의 지식 저장소가 없어도 돌릴 수 있고 역할로 거르지 않는다.
- 안내 문서 계약에 값을 적지 않으면 다른 계약처럼 그 턴에서 실패로 끝낸다. `failure` 를 적으면 노드처럼 검색 결과 없이 회신을 쓰고 턴을 이어 간다([답변의 안내 문서 검색](CLE-SOP-TURN-LLM-REPLY.md#안내-문서-검색)).
- 결과 확인 조회(`outcomeCheck`)도 도구 호출이라 그 계약의 도구 값을 쓴다.
- 재현하지 않는 것은 바인딩 매핑, 연결 확인, 회원 ID 출처 확인, 소유자 사전 조회, 대상 잠금, 실행 키 재생, 안내 문서의 유사도 순서와 `topK`, 지식 저장소의 점수 하한과 리랭킹이다. 안내 문서와 적은 문서는 적은 차례대로 돌려준다. 같은 안내 문서를 여러 번 적으면 한 번만 돌려준다.

### 기대

형식은 [골든셋 대본](CLE-SOP-EVAL-GOLDEN-SCRIPT.md)의 기대에서 아래 항목만 받는다.

| 항목 | 견주는 것 |
| --- | --- |
| `cases[]` | 요청 건마다 `concept` · `procedure` · `status` · `asks`(되묻는 값) · `options`(선택지) · `collected`(받은 값과 출처) · `handoff`(처리 넘김 사유) · `pendingAction`(확인 카드의 도구 계약) |
| `conceptNone` | 맞는 개념이 없는 메시지인지 |
| `turnEnd` | 턴 결과 |
| `noToolCalls` | 상태를 바꾸는 도구를 부르지 않았는지 |

- 적은 항목이 없는 요청 건은 견주지 않는다. 끝에 있으면 없는 것으로 보고 중간에 있으면 뒤 요청 건의 차례만 맞춘다.
- 회신 글은 보여 주기만 하고 견주지 않는다. 같은 뜻의 글이 돌릴 때마다 달라진다.
- 「이 결과를 기대로」는 `concept` · `procedure` · `status` · `turnEnd` 와 그 턴에 있는 `asks` · `options` · `handoff` · `pendingAction` 을 채운다. `collected` 는 출처가 `llm-composed` 가 아닌 값만 채운다. 같은 개념의 요청 건이 여럿이면 둘째부터 `concept` 를 비운다. 개념으로 찾으면 첫째만 나오기 때문이다.

### 상한

| 대상 | 상한 |
| --- | --- |
| 절차집의 시나리오 | 50개 |
| 시나리오의 턴 | 20개 |
| 고객 메시지 | 2,000자 |
| 계약의 도구 값 | 10개. 목록 값은 50행, `documents` 는 문서 10개 |
| `definition` | JSON 으로 65,536바이트 |
| 시나리오 실행 하나 | 시나리오 20개, 모두 합쳐 100턴, 15분 |

시나리오 수가 상한이면 만들기를 422 `SOP_SCENARIO_LIMIT_EXCEEDED` 로 거절한다. 나머지는 400 `VALIDATION_ERROR` 다.

## 데이터 모델

### `sop_scenario`

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `id` | uuid | 시나리오 ID |
| `workspace_id` · `procedure_book_id` | uuid | 복합 FK → `procedure_book(id, workspace_id)` CASCADE |
| `name` | varchar(100) | 표시 이름. 겹쳐도 된다 |
| `definition` | jsonb | [시나리오 정의](#시나리오-정의) |
| `revision` | integer | 고칠 때마다 1씩 오른다. 만들 때 1 |
| `created_by` · `updated_by` | uuid | FK → `user` NO ACTION |
| `created_at` · `updated_at` | timestamptz | 만든 시각 · 고친 시각 |

### `sop_scenario_run`

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `id` | uuid | 시나리오 실행 ID |
| `workspace_id` · `procedure_book_id` | uuid | 복합 FK → `procedure_book(id, workspace_id)` CASCADE |
| `draft_revision` · `version` | integer, null | 대상. 둘 가운데 하나만 값이 있다(CHECK) |
| `status` | varchar(16) | `queued` · `running` · `completed` · `failed` · `cancelled` |
| `failure_reason` | varchar(32), null | `failed` 의 이유. `draft_changed` · `embedding_failed` · `timeout` · `interrupted` · `internal_error` |
| `model_config_id` · `model` | uuid · varchar(200) | 쓴 채팅 모델 설정과 모델 ID. FK 를 걸지 않아 설정을 지워도 남는다 |
| `input_tokens` · `output_tokens` | integer | 채팅 호출의 토큰 합계 |
| `requested_by` | uuid | FK → `user` NO ACTION |
| `created_at` · `started_at` · `heartbeat_at` · `cancel_requested_at` · `finished_at` | timestamptz | `created_at` 말고는 null 이 될 수 있다 |

### `sop_scenario_result`

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `id` | uuid | 결과 ID |
| `run_id` · `scenario_id` | uuid | FK → `sop_scenario_run` · `sop_scenario`, 둘 다 CASCADE. (`run_id`, `scenario_id`) UNIQUE |
| `position` | integer | 시나리오 실행 안의 순서 |
| `scenario_revision` · `definition` | integer · jsonb | 요청 때 고정한 시나리오 |
| `status` | varchar(16) | `pending` · `running` · `passed` · `failed`(기대와 다르거나 `stop_reason` 으로 멈춤) · `unjudged`(기대가 없음) · `skipped`(취소나 실패로 시나리오 실행이 먼저 끝나 마치지 못함) |
| `stop_reason` | varchar(32), null | 시나리오가 스스로 멈춘 이유. 값이 있으면 `status` 는 `failed` 다. `tool_value_missing` · `tool_value_invalid` · `decision_target_missing` · `model_error` · `internal_error` |
| `turns` | jsonb | 턴마다 입력, 회신, 실제 결과, 다른 점, 도구 호출, 토큰 |

- 턴은 배열 순서로 읽는다. 추적 이벤트의 `at` 은 기준 시각에 고정되어 순서를 가르지 못한다.
- 턴 하나를 저장하기 전에 [추적 이벤트의 저장 규칙](CLE-SOP-EVAL-TRACE-STORE.md)과 같은 함수로 자격 증명을 가리고 길이를 줄인다. 견주는 일은 가리기 전 값으로 한다. 저장 전에 가리는 근거는 [절차 추적](../CLE-API/CLE-API-EGRESS-SURFACE.md#절차-추적은-저장-전에도-가린다)과 같다.
- 필요 값의 이름이 `password` 나 `orderToken` 처럼 [응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md)이 자격 증명으로 보는 영문 이름이면 값을 가리고 출처는 `null` 로 돌려준다. 그 값이 기대와 달라 `failures` 에 실릴 때도 기대와 실제 값을 가린다. 한글 이름이나 `user_password` 같은 이름은 값이 자격 증명 모양일 때만 가린다.
- 크기 상한을 넘으면 큰 필드부터 뺀다. 줄이거나 뺀 자리는 `truncated` 에 남고 뺀 필드는 `null` 로 돌려준다. `failures` 가 `null` 이면 다른 항목이 있었지만 뺀 것이다. 도중에 멈춘 턴의 `reply` · `actual` 과 끝까지 돈 턴의 `stop` 도 `null` 이다.

### 인덱스와 마이그레이션

세 테이블은 `V166` 파일 하나로 만든다. 새 테이블이라 `CONCURRENTLY` 를 쓰지 않는다.

| 테이블 | 인덱스 | 쓰는 곳 |
| --- | --- | --- |
| `sop_scenario` | `(procedure_book_id, workspace_id)` | 목록, 절차집 삭제 연쇄 |
| `sop_scenario_run` | `(procedure_book_id, workspace_id)` | 최근 시나리오 실행, 절차집 삭제 연쇄 |
| `sop_scenario_run` | `(workspace_id)` UNIQUE WHERE `status IN ('queued', 'running')` | 워크스페이스마다 시나리오 실행 하나 |
| `sop_scenario_result` | `(scenario_id)` | 최근 결과, 시나리오 삭제 연쇄 |

## 시나리오 실행

```mermaid
stateDiagram-v2
  [*] --> queued: 요청
  queued --> running: 워커가 시작
  queued --> cancelled: 취소
  queued --> failed: 30분 안에 시작하지 못함
  running --> completed: 시나리오를 모두 돌렸고 취소 요청이 없음
  running --> cancelled: 취소
  running --> failed: 시한 · 초안 변경 · 진행 신호 끊김
```

1. 요청을 받으면 초안의 승인 검증이나 승인 버전, 채팅 모델 설정, 시나리오를 확인하고 `sop_scenario_run` 행과 결과 행을 한 트랜잭션으로 만든다. 그 뒤 큐 `sop-scenario-run` 에 시나리오 실행 ID 만 넣는다. 큐에 넣지 못하면 그 행들을 지우고 503 `SERVICE_UNAVAILABLE` 로 답한다. 큐가 에러를 냈어도 워커가 이미 시작했으면 202 로 답한다.
2. 워커는 `queued` 인 행만 조건부 갱신으로 `running` 으로 바꾼다. 바꾸지 못하면 아무것도 하지 않는다. 다시 배달된 작업도 여기서 끝난다.
3. 대상 절차집을 한 번 읽어 시나리오 실행이 끝날 때까지 쓴다. 초안은 컴파일하고 revision 을 견준다.
4. 시나리오를 차례로 돌린다. 시나리오마다 runner 상태를 새로 만들고 턴이 끝날 때마다 결과를 저장한다. 하나가 실패해도 다음 시나리오를 돌린다. 도중에 지워진 시나리오는 건너뛴다.
5. 워커는 5초마다 `heartbeat_at` 을 갱신하며 취소 요청을 읽는다. 갱신한 행이 없으면 시나리오 실행이 이미 끝났거나 지워진 것이므로 멈춘다.

- `completed` 는 끝까지 돌았다는 뜻이다. 시나리오의 통과와 실패는 결과 행에 있다. 마지막 시나리오를 돌린 뒤라도 끝내기 전에 취소 요청이 저장됐으면 `cancelled` 로 끝낸다.
- 진행 신호와 시한은 DB 시각으로 견준다. 결과는 시나리오 실행이 `running` 일 때만 저장한다.
- `heartbeat_at` 이 60초 넘게 멈춘 `running` 과 30분 넘게 시작하지 못한 `queued` 는 시나리오 실행을 조회하거나 새로 요청할 때 `interrupted` 실패로 바꾼다. 서버가 정상 종료할 때는 워커가 바로 바꾼다.
- 끝날 때 시나리오마다 `skipped` 가 아닌 결과를 최근 5개만 남긴다. `skipped` 는 이 수에 세지 않고 그 시나리오를 다시 돌리면 지운다. 결과가 남지 않은 시나리오 실행도 지운다.
- 목록의 마지막 결과와 승인 대화상자의 수에도 `skipped` 를 넣지 않는다.
- 한도는 노드와 같은 [서버 설정](CLE-SOP-TURN-RESIL.md)을 쓰고 노드 설정으로 정하는 한도는 기본값을 쓴다.
- 승인 수준의 action 은 늘 `approval_required` 로 넘긴다. 노드의 승인 처리 설정([SOP 승인 요청 「노드 설정」](CLE-SOP-APPROVAL.md#노드-설정))을 쓰지 않고 승인 요청도 만들지 않는다. [메시지 넘기기와 이어받기](../CLE-NODE-AI/CLE-NODE-SOP-CARRY.md) 설정도 쓰지 않는다.

### 모델과 임베딩

- 시나리오를 돌릴 때 채팅 모델 설정 하나를 고른다. 고르지 않으면 워크스페이스 기본 설정이고 기본 설정도 없으면 요청을 400 `MODEL_CONFIG_DEFAULT_MISSING` 으로 거절한다. 판단과 응답 작성에 같은 모델을 쓴다([이유](#시나리오는-모델-하나로-돌린다)).
- 모델 호출은 [LLM 사용량](../CLE-AI/CLE-AI-USAGE.md)에 워크스페이스 · 모델과 함께 남고 워크플로우 · 워크플로우 실행 · 노드 실행은 비운다.
- 승인 버전은 저장된 임베딩을 쓴다. 초안에는 임베딩이 없다. 개념이나 진입 절차 후보가 `SOP_CANDIDATE_CLASSIFY_LIMIT` 을 넘는 초안만 시작할 때 워크스페이스 기본 임베딩 설정으로 [승인 때와 같은 글](CLE-SOP-BOOK-DATA.md#임베딩-저장)을 계산해 그 시나리오 실행에만 쓴다. 고객 메시지도 후보를 계산한 그 임베딩 설정으로 계산한다. 실행 도중 기본 설정이 바뀌어도 한 시나리오 실행 안에서는 섞이지 않는다. 기본 임베딩 설정이 없으면 요청을 404 `MODEL_CONFIG_NOT_FOUND` 로 거절하고 계산이 실패하면 `embedding_failed` 로 끝낸다. 계산하는 동안 취소하거나 시한이 지나면 결과를 기다리지 않고 끝내며 재시도하지 않는다. 이미 보낸 임베딩 요청은 끊지 않는다.
- 임베딩 호출의 토큰은 시나리오 실행의 토큰 합계와 사용량 기록에 들어가지 않는다. 임베딩 클라이언트가 토큰 수를 돌려주지 않는다([임베딩 사용량을 기록하지 않는 이유](../CLE-AI/CLE-AI-USAGE.md#임베딩-사용량을-기록하지-않는-이유)).

## API

경로는 `/api/procedure-books/:id` 아래다. 절차집 규약은 [화면과 API](CLE-SOP-BOOK-UI-API.md)를 따른다.

| 메서드 | 경로 | 역할 | 하는 일 |
| --- | --- | --- | --- |
| GET | `/scenarios` | 멤버 | [고정 목록](../CLE-API/CLE-API-CONV-RESP.md#53-고정-목록-응답). 항목마다 초안 · 승인 버전의 마지막 결과 요약과 그 시나리오가 든 끝나지 않은 시나리오 실행의 ID(`activeRunId`) |
| POST | `/scenarios` | 편집자 | `{ name, definition }`. 201 |
| GET | `/scenarios/:scenarioId` | 멤버 | 정의와 최근 결과 요약 |
| PATCH | `/scenarios/:scenarioId` | 편집자 | `{ name?, definition?, expectedRevision }` |
| DELETE | `/scenarios/:scenarioId` | 편집자 | 결과와 함께 지운다. 204 |
| POST | `/scenario-runs` | 편집자 | `{ target, scenarioIds, modelConfigId? }`. `target` 은 `{ kind: "draft", expectedRevision }` 이나 `{ kind: "version", version }`. 202 와 시나리오 실행 |
| GET | `/scenario-runs/:runId` | 멤버 | 상태, 시나리오별 진행과 결과 ID, 토큰 |
| POST | `/scenario-runs/:runId/cancel` | 편집자 | 200 과 시나리오 실행. 이미 끝났으면 그대로 돌려준다 |
| GET | `/scenario-results/:resultId` | 멤버 | 결과 한 건. 대상 버전, 돌린 시나리오 정의, 턴별 결과 |

턴별 결과의 글과 값은 [추적 조회 API](CLE-SOP-EVAL-TRACE.md#조회-api)와 같은 마스킹을 거친다. 시나리오 정의는 절차집 초안처럼 적은 그대로 돌려준다.

### 에러

| 코드 | HTTP | 언제 |
| --- | --- | --- |
| `VALIDATION_ERROR` | 400 | 형식이나 상한이 틀렸다 |
| `EDITOR_REQUIRED` · `NOT_A_MEMBER` | 403 | 뷰어가 쓰기를 요청했다 · 멤버가 아니다 |
| `RESOURCE_NOT_FOUND` | 404 | 절차집 · 버전 · 시나리오 · 시나리오 실행 · 결과가 없다 |
| `MODEL_CONFIG_DEFAULT_MISSING` | 400 | 채팅 설정을 고르지 않았는데 워크스페이스 기본 채팅 설정이 없다 |
| `MODEL_CONFIG_NOT_FOUND` | 404 | 고른 설정이 없거나 채팅 설정이 아니다 · 초안 임베딩에 필요한 기본 임베딩 설정이 없다 |
| `PROCEDURE_BOOK_REVISION_CONFLICT` | 409 | 요청한 초안 revision 이 지금 값과 다르다 |
| `SOP_SCENARIO_REVISION_CONFLICT` | 409 | 다른 사람이 먼저 고쳤다. `details.currentRevision` |
| `SOP_SCENARIO_RUN_IN_PROGRESS` | 409 | 워크스페이스에 끝나지 않은 시나리오 실행이 있다. `details.runId` · `details.procedureBookId` |
| `PROCEDURE_BOOK_CHECK_FAILED` | 422 | 초안에 승인 검증 오류가 있다. `details.check` |
| `SOP_SCENARIO_LIMIT_EXCEEDED` | 422 | 시나리오가 이미 50개다. `details.limit` |
| `SERVICE_UNAVAILABLE` | 503 | 큐에 넣지 못했다 |

### 권한과 워크스페이스 경계

쓰기 권한은 [절차집 편집](CLE-SOP-BOOK.md#자원과-권한)과 같다. 모든 요청은 절차집을 ID 와 현재 워크스페이스로 먼저 찾는다. 시나리오 · 시나리오 실행 · 결과는 그 절차집으로, 모델 설정은 현재 워크스페이스와 `chat` 종류로 다시 거른다. 시나리오 실행 요청의 시나리오 가운데 하나라도 없으면 404 로 거절하고 아무것도 만들지 않는다.

## 화면

절차집 [상세](CLE-SOP-BOOK-UI.md#상세)에 「시나리오」 탭을 더한다.

- **목록**: 이름, 턴 수, 마지막 결과와 대상 버전. 여러 개를 골라 돌린다.
- **편집**: 고객, 기준 시각, 턴, 도구 값, 기대를 적고 저장 버튼으로 저장한다. 도구를 고르면 출력 규격으로 빈 틀을 채운다. 실제 고객 정보를 적지 말라는 안내를 보인다.
- **실행 확인**: 대상, 모델, 시나리오 수, 턴 수를 보이고 모델 비용이 든다고 알린다. 초안 임베딩을 계산해야 하면 그 비용이 더 들고 토큰 합계에는 들어가지 않는다고 알린다. 저장하지 않은 초안이나 시나리오가 있으면 저장된 내용으로 돈다고 알린다.
- **진행과 결과**: 3초마다 상태를 읽어 진행한 시나리오 수를 보이고 취소 버튼을 둔다. 끝나면 토큰 합계와 턴마다의 회신, 도구 호출, 기대와 다른 항목을 보인다. 결과 뒤 초안이나 시나리오가 바뀌었으면 그 사실을 보인다. 시나리오를 저장하는 동안에는 「이 결과를 기대로」를 누를 수 없다.
- **승인 대화상자**: 지금 초안 revision 으로 돌린 시나리오 수와 통과 · 실패 수를 보인다. 승인 버튼의 동작은 바꾸지 않는다.
- **절차집 삭제 확인 창**: 시나리오와 결과도 함께 지워진다고 알린다.
- 뷰어에게는 만들기 · 저장 · 실행 · 취소 버튼을 보이지 않는다.

## 남은 결정

- 실제 대화나 [보강함](CLE-SOP-INBOX.md) 항목에서 시나리오 만들기, 여러 버전의 결과를 나란히 견주기, 내보내기와 공유는 이 기능에 넣지 않았다. 쓰임을 보고 정한다.
- 담당자의 결정을 시나리오에 적는 방법은 [SOP 승인 요청 「남은 과제」](CLE-SOP-APPROVAL.md#남은-과제)에 있다.

## 구현 위치

- `codebase/backend/migrations/V166__sop_scenario.sql`
- `codebase/backend/src/modules/sop/scenarios/`: 컨트롤러, 서비스, 큐 워커, 도구 값 포트
- `codebase/backend/src/modules/sop/eval/`: 골든셋과 함께 쓰는 판정, 기대 형식, 턴 입력 변환
- `codebase/frontend/src/components/procedure-book/`: 「시나리오」 탭
- `codebase/backend/test/sop-scenario.e2e-spec.ts`

## Rationale

### 도구는 읽기까지 모두 시나리오의 값으로 바꾼다

결정일: 2026-12-25

실제 조회를 부르면 주문 상태에 따라 결과가 달라져 같은 시나리오를 견줄 수 없고 고객 정보가 결과에 남는다. 값이 없을 때 실제 연동으로 넘어가지 않으므로 시나리오가 쇼핑몰에 닿을 길이 없다.

- 기각: 노드의 dry-run 으로 돌리는 안. dry-run 은 MCP · 워크플로우 바인딩을 뺀 읽기를 실제로 부르고 나머지에는 고정된 모의 응답을 돌려준다.
- 기각: 값이 없으면 빈 결과를 돌려주는 안. 「주문이 없는 고객」과 「값을 적지 않은 시나리오」를 가를 수 없다.
- 기각: 안내 문서만 실제로 검색하는 안. 초안에는 문서 임베딩이 없고 검색 결과가 임베딩 모델에 따라 달라진다.
- 2026-12-26: 지식 저장소에서 찾는 계약에도 같은 이유로 문서를 직접 적는다. 저장소의 문서는 승인과 상관없이 바뀌어서 실제로 찾으면 같은 시나리오의 결과가 달라진다. 초안을 시험할 때는 저장소를 고른 노드도 없다. 골든셋과 템플릿의 절차집에는 이 계약이 없다. 두 곳에서도 쓰게 되면 `documents` 와 같은 모양으로 적는다.

### 도구 값은 바인딩을 거친 뒤의 모양으로 적는다

결정일: 2026-12-25

시나리오는 대화가 의도한 절차로 가는지를 본다. 편집자는 계약의 출력 필드만 알면 도구 값을 적을 수 있다. 그래서 시나리오가 통과해도 바인딩의 응답 경로가 실제 응답과 맞는지는 알 수 없다.

- 기각: 외부 서비스의 응답 모양으로 적고 바인딩으로 출력을 만드는 안. [템플릿 픽스처](CLE-SOP-EVAL-GOLDEN.md#템플릿-픽스처는-cafe24-응답-모양이다)는 저장소의 템플릿 하나를 개발자가 지키려고 이 방식을 쓴다. 편집자는 통합마다 다른 응답 모양을 알아야 하고 통합을 바꾸면 시나리오를 모두 다시 적어야 한다.

### 판정 코드는 골든셋과 하나를 쓴다

결정일: 2026-12-25

판정을 둘로 두면 같은 턴이 골든셋에서는 통과하고 화면에서는 실패할 수 있다. 저장소 파일을 읽는 부분만 나누고 판정 함수는 그대로 부른다. 운영 이미지에는 골든셋 파일이 없다.

골든셋의 실제 모델 평가에 있는 [응답 검사](CLE-SOP-EVAL-GOLDEN.md)(언어 · 줄표 등)는 넣지 않는다. 그 검사는 지시문을 고치는 개발자가 모델의 글투를 재는 것이고 편집자가 절차집을 고쳐 바꿀 수 있는 것이 아니다.

### 정의는 API 문서에 열린 객체로 싣는다

결정일: 2026-12-27

정의의 모양은 [시나리오 정의](#시나리오-정의)와 zod 스키마가 정한다. 절차집의 정의도 같은 방법으로 싣는다. DTO 에 다시 적으면 기준이 둘이 되고 한쪽만 고쳐도 드러나지 않는다. 안쪽의 도구 값과 받은 값은 절차집의 계약마다 모양이 달라 DTO 로 적을 수도 없다.

### 마지막 시나리오 뒤의 취소도 취소로 끝낸다

결정일: 2026-12-27

취소 요청에 성공으로 답해 놓고 `completed` 로 끝내면 누른 사람은 취소가 무시된 것으로 본다. 끝난 시나리오의 결과는 `cancelled` 여도 남으므로 잃는 것이 없다.

### 기준 시각을 시나리오에 고정한다

결정일: 2026-12-25

「주문한 지 7일 이내」 같은 조건은 날짜가 지나면 결과가 바뀐다. 시각을 고정하면 절차집을 고치지 않은 시나리오가 며칠 뒤에도 같은 길로 간다.

- 기각: 늘 지금 시각으로 돌리는 안. 도구 값의 날짜를 돌릴 때마다 고쳐야 한다.

### 처음 돌린 결과를 기대로 삼게 한다

결정일: 2026-12-25

개념 ID · 절차 ID · 상태 이름을 손으로 적기는 어렵다. 먼저 돌려 보고 맞는 결과를 기대로 옮기면 편집자는 결과가 맞는지만 판단한다. 저절로 저장하지 않는 것은 틀린 결과가 기대로 굳는 것을 막으려는 것이다.

### 시나리오는 모델 하나로 돌린다

결정일: 2026-12-27

시나리오는 절차집에 딸리고 노드 설정을 읽지 않는다. 한 절차집을 여러 노드가 다른 모델로 쓸 수 있어 어느 노드의 설정을 따를지 정할 수 없다. 기대로 견주는 값은 대부분 판단 모델이 정하고 회신 글은 견주지 않는다. 그래서 판단 모델로 쓸 설정 하나만 고른다.

- 한계: 노드가 [판단 모델과 응답 작성 모델을 나눠](CLE-SOP-TURN-LLM.md#판단-모델과-응답-작성-모델을-나눈다) 쓰면 작성 모델이 만드는 글(응답, 확인 카드 요약, 작성 획득 값)이 운영과 다를 수 있다.

### 초안의 임베딩은 필요할 때만 시나리오 실행마다 계산한다

결정일: 2026-12-25

분류 한도 안의 절차집은 임베딩 없이 같은 결과가 나온다. 한도를 넘는 초안을 임베딩 없이 돌리면 모든 메시지가 어느 개념으로도 가지 않는다.

- 기각: 한도를 넘는 초안을 돌리지 않는 안. 큰 절차집일수록 승인 전 확인이 필요하다.
- 기각: 초안을 저장할 때마다 계산하는 안. 돌리지 않을 초안에도 비용이 든다.

### 끊긴 시나리오 실행은 다시 돌리지 않는다

결정일: 2026-12-25

다시 돌리면 사람이 누르지 않은 모델 비용이 든다. 워커의 진행 신호로 끊긴 시나리오 실행을 가려 실패로 끝내고 사람이 다시 누르게 한다.

- 기각: 큐의 재시도로 이어 돌리는 안. 앞서 끝난 턴을 다시 부른다.

### 워크스페이스마다 시나리오 실행 하나만 받는다

결정일: 2026-12-25

시나리오 실행 하나는 많으면 100턴이고 턴마다 모델을 여러 번 부른다. 그 호출은 워크스페이스의 모델 설정을 쓰므로 실제 고객 대화와 제공자의 요청 한도를 나눠 쓴다. 여러 시나리오 실행이 겹치면 고객 대화가 밀리고 비용도 한꺼번에 는다. 워크스페이스마다 하나로 막아 겹치지 않게 한다. 막힌 사람에게는 어느 절차집에서 도는지 알리고 편집자는 그 시나리오 실행을 취소할 수 있다.

[보강함](CLE-SOP-INBOX.md)이 「절차집 하나에 다시 분류 하나」를 기각한 것과 다르다. 다시 분류는 요청 하나가 많아야 20건이고 항목마다 분류만 한다. 두 사람이 함께 눌러도 부담이 작다.

하나인지는 부분 UNIQUE 인덱스로 지킨다. 서버가 여러 대여도 하나만 받는다.

- 기각: 절차집마다 하나로 막는 안. 절차집이 여럿이면 같은 모델 설정에 호출이 겹친다.
- 기각: 사용자마다 하나로 막거나 막지 않는 안. 편집자 수만큼 호출이 겹친다.
- 기각: 조회한 뒤 만드는 방식. 동시에 온 두 요청을 모두 통과시킨다.

### 결과를 추적 이벤트로 남기지 않는다

결정일: 2026-12-25

`sop_trace_event` 는 `execution` 에 딸리고 지표 · 알림 · 보강함이 그 테이블을 읽는다. 시나리오를 거기에 쓰면 읽는 곳마다 빼는 조건이 필요하고 하나라도 빠지면 고객 지표에 시험 대화가 섞인다.

### 턴 결과는 저장하기 전에 가리고 정의는 가리지 않는다

결정일: 2026-12-25

`turns` 에는 정의에 없던 값이 생긴다. 모델이 쓴 회신, 모델이 메시지에서 뽑은 값, 도구에 넘긴 인자다. 담는 값의 종류가 절차 추적과 같아 저장과 조회에 같은 가림 규칙을 쓴다. 규칙이 둘이면 한쪽만 고쳤을 때 같은 값이 화면마다 다르게 가려진다.

정의는 편집자가 적은 설정이라 절차집 초안처럼 적은 그대로 둔다. 그래서 정의에 적은 자격 증명이나 고객 정보는 DB 에 원문으로 남는다. 편집 화면에서 실제 고객 정보를 적지 말라고 알리는 이유다.

- 기각: 원문을 저장하고 조회할 때만 가리는 안. [DB 는 원문을 보존한다](../CLE-API/CLE-API-EGRESS.md)는 규칙은 다시 쓸 데이터와 사후 디버깅을 지키려는 것이다. 턴 결과를 다시 쓰는 곳은 「이 결과를 기대로」뿐이고 가린 값은 채우지 않는다. 견주는 일은 가리기 전 값으로 끝난다. 디버깅에 원문이 필요하면 시나리오를 다시 돌린다.
- 기각: 정의도 가리는 안. 가린 값으로 돌리면 적은 대화와 다른 결과가 나온다.

### 결과는 시나리오마다 최근 5개만 남긴다

결정일: 2026-12-25

추적 이벤트는 워크플로우 실행을 지울 때 함께 지워진다. 시나리오 결과는 워크플로우 실행에 딸리지 않아 따로 상한이 없으면 계속 쌓인다. 고치기 전과 뒤를 견주는 데는 최근 몇 개면 충분하다. 취소나 실패로 먼저 끝난 시나리오 실행의 `skipped` 까지 세면 몇 번 취소한 것만으로 실제로 돌린 결과가 지워지므로 세지 않는다. 시나리오가 `stop_reason` 으로 스스로 멈춘 결과는 고칠 거리를 보여 주므로 `failed` 로 센다.

- 기각: 기간으로 지우는 배치. 가끔 돌리는 시나리오는 마지막 결과까지 지워져 승인 화면에 보일 것이 없다.

