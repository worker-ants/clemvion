---
id: "CLE-SOP-APPROVAL-DATA"
title: "SOP 승인 요청 — 데이터 모델과 API"
type: "design"
version: 7
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-APPROVAL"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-APPROVAL"]
area: "CLE-SOP"
content_hash: "bf5d77df32c588355f938cede0f6bad48235fcfefc17f61c14145e31f191c2d5"
read_as: "approved_fallback"
task: "CLE-T-FQ2K6H"
source_paths: []
mirror_sha256: "c6f0fa4694832c7b99c63bf43d5941016c90829cb9d021cec0f7ec681e36a8c2"
etag: "sha256-0ad0d97ab2eb460e1ed2eee960dae170d91dbd3fed6adaa7ddc362e6f3efa47f"
---
> 구현 상태: 구현됨 · 상위: [SOP 승인 요청](CLE-SOP-APPROVAL.md) · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

[SOP 승인 요청](CLE-SOP-APPROVAL.md)의 저장 구조, 정리 작업, API, 알림을 정한다. 승인 대기를 시작하고 결정을 대화에 반영하는 규칙과 화면은 부모 문서가 정한다. 맡는 요구사항은 부모의 [하위 문서](CLE-SOP-APPROVAL.md#하위-문서) 절에 있다.

- 승인 요청은 `sop_approval_request` 테이블에 한 행씩 저장한다. 담당자의 목록과 결정에 쓴다.
- 요청 건 상태의 정본은 재개 체크포인트다. 이 테이블에는 결정에 필요한 사본만 둔다.

## 데이터 모델

### `sop_approval_request`

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `id` | UUID | PK. `approvalRequestId` 와 같다. 값을 정하는 방법은 [시작](CLE-SOP-APPROVAL.md#시작)에 있다 |
| `execution_id` | UUID | FK → Execution (CASCADE). 결정을 기다리는 실행 |
| `node_execution_id` | UUID | FK → NodeExecution (CASCADE). 결정을 기다리는 노드 실행 |
| `procedure_book_id` · `workspace_id` | UUID | 부모의 `(id, workspace_id)` 를 가리키는 복합 FK → ProcedureBook (CASCADE) |
| `book_version` | Integer | 요청을 만든 턴의 승인 버전 |
| `node_id` | Varchar | 노드 ID |
| `case_id` | Varchar | 요청 건 ID |
| `action_id` | Varchar | 보류 action 의 ID |
| `action` | JSONB | 담당자에게 보일 사본. 절차와 action 의 ID · 이름, 입력마다 이름 · 값 · 출처, 의도 부합 검증 결과(`checks`). [자격 증명은 가린다](#자격-증명은-가려서-보인다) |
| `approver_role` | Varchar(16) | 결정할 수 있는 역할. `editor` · `admin` |
| `dry_run` | Boolean | dry-run 실행인지 |
| `status` | Varchar(16) | [상태](#상태) |
| `action_started_at` | TimestampTZ? | [승인한 action 을 실행하기 시작한 시각](#실행-시작-표시) |
| `result` | Varchar(16)? | [처리 결과](#상태). 반영하거나 닫기 전에는 비어 있다 |
| `close_reason` | Varchar(32)? | `closed` 인 이유 |
| `expires_at` | TimestampTZ | 시한. 노드 설정의 시한으로 만들 때 정하고 바꾸지 않는다 |
| `notified_at` | TimestampTZ? | 알림을 보낸 시각 |
| `decided_by` | UUID? | FK → User (NO ACTION). 승인하거나 거절한 사람 |
| `decided_at` | TimestampTZ? | 승인하거나 거절한 시각 |
| `memo` | Varchar(500)? | 담당자끼리 보는 메모 |
| `customer_message` | Varchar(500)? | 거절할 때 고객에게 그대로 전할 글 |
| `applied_at` | TimestampTZ? | 결정이나 만료를 대화에 반영한 시각 |
| `created_at` · `updated_at` | TimestampTZ | 공통 컬럼 |

- UNIQUE 는 `(execution_id, node_id, case_id, action_id)` 다. [실행 키](CLE-SOP-TURN-RESIL.md#실행-키)와 같은 값이라 같은 확정을 두 번 처리해도 행은 하나다.
- 행은 재개 체크포인트와 같은 트랜잭션에서 만든다. 체크포인트에 없는 승인 요청을 결정하는 일은 없다.
- 닫힌 행을 새 요청으로 [다시 쓸](CLE-SOP-APPROVAL.md#시작) 때는 `id` 를 뺀 모든 컬럼을 새로 만든 행과 같은 값으로 채운다. 앞 요청의 결정 · 메모 · 시각은 남지 않는다.
- 편집기에서 노드를 지우면 노드 실행과 함께 그 노드의 승인 요청도 지워진다.
- `action` 의 보존 기간은 실행과 같다. 담긴 값은 노드 출력에 이미 남는 값이다.
- 크래시 재구동과 재시도는 새 노드 실행 행을 만든다. 그래서 턴이 끝나는 저장에서 남은 요청의 `node_execution_id` 를 지금 노드 실행으로 맞춘다.

CHECK 로 아래를 지킨다.

- `status` · `result` · `close_reason` · `approver_role` 은 정해진 값만 받는다.
- `approved` 와 `rejected` 에는 결정한 사람과 시각이 있다.
- `close_reason` 은 `closed` 에만, `customer_message` 는 `rejected` 에만 있다.
- `rejected` 와 `expired` 의 `result` 는 비었거나 `not_applied` 다.
- `action_started_at` 은 `approved` 에만 있다.

| 인덱스 | 쓰는 곳 |
| --- | --- |
| `(procedure_book_id, workspace_id, created_at DESC)` | 목록, 절차집 삭제 전 확인 |
| `(expires_at)` WHERE `status = 'pending'` | 시한 만료 |
| `(updated_at)` WHERE `applied_at IS NULL AND result IS NULL AND status IN ('approved','rejected','expired')` | 반영하지 않은 결정과 만료 찾기 |
| `(node_execution_id)` | 삭제 연쇄 |

실행으로 찾는 조회는 UNIQUE 의 첫 열을 쓴다. [유휴 회수](CLE-SOP-APPROVAL.md#실행-유지)가 남은 요청과 가장 늦은 `applied_at` 을 볼 때도 같다.

### 자격 증명은 가려서 보인다

`action` 사본에서 이름이 자격 증명을 뜻하는 입력은 `value` 를 `***` 로 바꾼다. 이름과 자리는 [이름으로 가리는 값](CLE-SOP-EVAL-TRACE-STORE.md#이름으로-가리는-값)이 정한다. 그 밖의 값은 [응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md)의 값 패턴과 키 이름으로 가린다.

- 저장하기 전에 가리고 목록과 결정의 응답에서 한 번 더 가린다. 규칙이 없을 때 저장한 사본도 응답에서는 가려진다.
- 승인한 action 은 재개 체크포인트의 원래 값으로 실행한다. 사본은 실행에 쓰지 않는다.

### 상태

| 상태 | 화면 이름 | 되는 때 |
| --- | --- | --- |
| `pending` | 승인 대기 | 고객이 확정했다 |
| `approved` | 승인 | 담당자가 승인했다 |
| `rejected` | 거절 | 담당자가 거절했다 |
| `expired` | 시한 만료 | 시한까지 결정이 없었다 |
| `closed` | 종료 | 결정하기 전에 기다릴 필요가 없어졌다 |

`pending` 에서만 다른 상태로 바뀐다. 예외는 [재시도로 다시 열기](CLE-SOP-APPROVAL.md#재시도로-다시-열기)와 닫힌 행을 새 요청에 [다시 쓰는 경우](CLE-SOP-APPROVAL.md#시작)뿐이다. 결정을 취소하거나 고치는 기능은 없다.

| `close_reason` | 닫은 까닭 |
| --- | --- |
| `customer_cancelled` | 고객이 카드에서 취소했다 |
| `version_changed` | 절차집에 새 승인 버전이 생겼다 |
| `session_ended` | 노드가 끝났다 |
| `execution_ended` | 노드가 끝나는 저장을 거치지 않고 실행이 끝났거나 크래시 뒤에 노드를 처음부터 다시 실행했다 |

`result` 는 승인한 action 이 어떻게 됐는지를 담는다. 결정 턴이 반영했으면 실행한 결과로 정한다. 반영하기 전에 [남은 요청을 닫으면](CLE-SOP-APPROVAL.md#남은-요청-닫기) `action_started_at` 과 실행 키로 찾은 [호출 기록](CLE-SOP-TOOL-CALL.md#호출-기록-sop_tool_call)의 `state` 로 정한다.

| `result` | 화면 이름 | 뜻 | 닫을 때의 조건 |
| --- | --- | --- | --- |
| `executed` | 실행됨 | action 이 성공했다 | `succeeded` |
| `failed` | 실행 실패 | 실행했지만 실패했다 | `not_executed` |
| `unknown` | 처리 결과를 확인하지 못함 | 요청을 보냈지만 결과를 모른다. 「외부 서비스에서 처리됐는지 확인해 주세요.」를 함께 보인다 | `started` · `unknown`. `action_started_at` 이 있는데 기록이 없어도 같다 |
| `not_run` | 실행하지 않음 | 승인했지만 고객 역할 · 조건이 맞지 않거나 승인 버전이 바뀌었다 | |
| `not_applied` | 실행하지 않고 대화가 끝남 | 반영하기 전에 대화가 끝났거나 노드를 처음부터 다시 실행했다 | `action_started_at` 이 비어 있다 |

표의 `started` 같은 값은 호출 기록의 `state` 다. dry-run 의 쓰기는 호출 기록을 남기지 않고 외부로 나가지도 않으므로 dry-run 요청을 닫을 때는 늘 `not_applied` 다.

반영한 `result` 는 고치지 않는다. 결정 턴이 LLM 에러로 끝난 뒤의 [재시도](CLE-SOP-APPROVAL.md#llm-에러)만 `failed` 와 `unknown` 을 새로 얻은 결과로 고친다.

### 실행 시작 표시

결정 턴은 승인한 action 을 실행하기 직전에 `action_started_at` 을 저장한다. `status` 가 `approved` 이고 아래 둘 중 하나일 때만 조건부 UPDATE 로 저장한다. 시각이 이미 있으면 그대로 둔다. 앞선 결정 턴이 실행을 시작했고 결과가 없거나 `executed` · `unknown` 이면 결정 턴은 이 UPDATE 를 거치지 않고 같은 실행 키로 도구를 다시 부른다.

- `result` 가 비었다.
- `result` 가 `failed` 이고 `applied_at` 이 있다. 반영까지 마친 실패다. 반영하기 전에 닫히면서 `failed` 가 된 요청은 담당자에게 이미 끝난 것으로 보였으므로 [재시도로 다시 열기](CLE-SOP-APPROVAL.md#재시도로-다시-열기) 전에는 부르지 않는다.

실패한 action 을 [재시도](CLE-SOP-APPROVAL.md#llm-에러)로 다시 부를 때는 `result` 를 먼저 `unknown` 으로 바꾼다. 부르는 사이에 서버가 멈추면 앞의 실패가 이번 결과로 읽히기 때문이다. 저장하지 못하면 요청이 이미 닫힌 것이므로 도구를 부르지 않는다.

닫힌 요청을 다시 열 때 `result` 가 `failed` 나 `not_applied` 였으면 `action_started_at` 을 비운다. 쓰기가 처리되지 않은 것이 분명하므로 결정 턴이 고객 역할과 조건을 다시 판정한다. `executed` 나 `unknown` 이었으면 표시를 남겨 같은 실행 키로 이어 간다.

닫는 쪽은 `action_started_at` 이 비어 있을 때만 `not_applied` 를 저장한다. 두 UPDATE 가 같은 행을 두고 겹치면 먼저 저장된 쪽이 이긴다. 그래서 `not_applied` 로 닫은 요청의 쓰기가 뒤늦게 나가지 않는다.

### 정리 작업

`sop-approval-reconcile` 큐에서 매분 돈다. 시한은 DB 시각으로 판정한다.

- 시한이 지난 `pending` 을 `expired` 로 바꾼다.
- 끝난 실행에 남은 요청을 [남은 요청 닫기](CLE-SOP-APPROVAL.md#남은-요청-닫기)의 규칙으로 닫는다.
- 실행이 입력을 기다리는데 반영하지 않은 결정이나 만료가 있으면 [재개 신호](CLE-SOP-APPROVAL.md#저장과-반영)를 다시 넣는다.
- 보내지 못한 [알림](#알림)을 보낸다.

끝난 실행은 상태가 `completed` · `failed` · `cancelled` 이고 `finished_at` 이 채워진 실행이다. 정리 작업과 결정 API 가 이 뜻으로 판정한다. 목록 API 는 저장된 상태를 그대로 돌려준다. 그래서 정리 작업이 닫을 때까지는 끝난 실행의 요청도 `pending` 으로 보이고 결정하면 409 다. [재시도 턴](../CLE-EXEC/CLE-EXEC-STATE-RETRY.md#재시도-전제와-재시도-턴-시작)이 도는 동안의 실행은 `failed` 이지만 `finished_at` 이 비어 있어서 끝난 실행이 아니다.

재시도 턴이 도는 중에 서버가 죽으면 실행은 [부팅 복구 스캔이 닫을 때까지](../CLE-EXEC/CLE-EXEC-RECOVERY-LEFTOVER.md#멈춘-재시도-턴의-실행) `finished_at` 이 빈 `failed` 로 남는다. 정리 작업은 그런 실행의 요청이 `updated_at` 에서 1시간과 재시도할 수 있는 시간([`_retryState` 의 유효 시간](../CLE-EXEC/CLE-EXEC-STATE-RETRY.md#재시도-전제와-재시도-턴-시작), 기본 60분) 가운데 긴 쪽을 넘기면 끝난 실행의 요청처럼 닫는다. 1시간은 턴 하나가 도는 시간보다 길다.

반영하지 않은 결정이나 만료는 `applied_at` 과 `result` 가 모두 빈 행이다. 닫으면서 `result` 를 채운 행은 들지 않는다. [유휴 회수](CLE-SOP-APPROVAL.md#실행-유지)와 절차집 삭제도 이 뜻으로 판정한다.

## API

응답 봉투와 에러 형식은 [응답 규약](../CLE-API/CLE-API-CONV-RESP.md)을 따른다. `:id` 는 절차집 UUID 다.

| 메서드 | 경로 | 역할 | 하는 일 |
| --- | --- | --- | --- |
| GET | `/api/procedure-books/:id/approval-requests` | 멤버 | 목록 조회 |
| POST | `/api/procedure-books/:id/approval-requests/:approvalRequestId/decide` | 편집자 | 결정 |

- 목록은 `status` 로 거른다. 값은 상태나 `all` 이고 기본은 `pending` 이다. `approvalRequestId` 를 주면 상태와 관계없이 그 요청 하나만 돌려준다.
- 목록 응답은 `{ data, pagination }` 이다. `page` 와 `limit` 을 받는다. `pending` 은 시한이 가까운 순서이고 나머지는 최신 순서다. 순서는 바꿀 수 없어서 `sort` 와 `order` 는 받지 않는다.
- 항목에는 요청 ID, 상태, 닫은 까닭, 결정할 수 있는 역할, 만든 시각과 시한, 결정한 사람의 이름과 시각, 메모와 고객 안내, 처리 결과와 반영한 시각, dry-run 여부, [자격 증명을 가린](#자격-증명은-가려서-보인다) `action` 사본, 워크플로우 ID, 실행 ID 를 싣는다. 값이 없는 필드는 `null` 이다.
- 결정 요청은 `{ decision, memo?, customerMessage? }` 다. `decision` 은 `approve` 나 `reject` 다. `customerMessage` 는 `reject` 일 때만 받는다.
- 결정은 저장한 항목을 200 으로 돌려주고 실행 결과를 기다리지 않는다. 재개 신호를 넣지 못해도 저장한 결정은 그대로이고 [정리 작업](#정리-작업)이 신호를 다시 넣는다.
- 공백뿐인 `memo` 와 `customerMessage` 는 없는 것으로 저장한다. 나머지는 적은 그대로 둔다.

| 거절하는 경우 | 응답 |
| --- | --- |
| 값이 틀렸다. 500자를 넘는 글과 `approve` 에 붙은 `customerMessage` 도 여기에 든다 | 400 `VALIDATION_ERROR` |
| 뷰어가 결정하려 한다 | 403 `EDITOR_REQUIRED` |
| 관리자만 결정하는 요청을 편집자가 결정하려 한다 | 403 `ADMIN_REQUIRED` |
| 현재 워크스페이스에 없는 절차집이나 승인 요청이다. 다른 곳에 있는지는 알리지 않는다 | 404 `RESOURCE_NOT_FOUND` |
| 이미 결정 · 만료 · 종료됐거나 시한이 지났거나 [끝난 실행](#정리-작업)의 요청이다 | 409 `SOP_APPROVAL_NOT_PENDING` |

- 409 의 `details.status` 에는 저장된 상태를 싣는다. 시한이 지났거나 실행이 끝났어도 정리 작업이 돌기 전이면 `pending` 이다.
- [절차집 삭제](CLE-SOP-BOOK.md#삭제)는 `pending` 이거나 반영하지 않은 결정 · 만료가 있으면 409 `PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN` 으로 거절한다. `details.openApprovalRequests` 에 그 승인 요청의 수를 싣는다. 워크플로우가 쓰는 절차집이면 `PROCEDURE_BOOK_IN_USE` 가 먼저다.

## 알림

알림 유형 `sop_approval_requested` 를 더한다([알림](../CLE-OBS/CLE-OBS-NOTIFY.md)). 받는 사람은 그 요청을 결정할 수 있는 역할의 멤버다. 인앱 알림은 늘 보내고 이메일은 설정 키 `sopApprovalRequestedEmail`(기본 꺼짐)을 켠 사용자에게 보낸다. 본문에는 절차 이름과 워크플로우 이름만 싣는다.

- 알림의 `resource_id` 에는 절차집 ID 를 둔다. 승인 요청 ID 는 `notification` 에 더하는 컬럼 `approval_request_id` 에 둔다. FK 없는 nullable UUID 이고 다른 유형의 알림에서는 비어 있다.
- `approvalRequestId` 를 알림 REST 응답과 WebSocket 이벤트 `notification.new` 에 싣는다. 다른 유형의 알림이면 REST 는 `null` 이고 WebSocket 은 키를 뺀다. 화면은 절차집 ID 와 이 값으로 절차집 상세의 `?tab=approvals&request=<승인 요청 ID>` 링크를 만든다. 누르면 [그 요청의 화면](CLE-SOP-APPROVAL.md#화면)으로 간다.
- 승인 요청을 저장한 뒤 바로 보내고 `notified_at` 을 적는다. 만든 지 2분이 지났는데 `notified_at` 이 비어 있는 `pending` 요청은 정리 작업이 보낸다. dry-run 실행은 뺀다.
- 중복은 승인 요청마다 `notified_at` 으로 판정한다. `resource_id` 로 세는 [중복 방지](../CLE-OBS/CLE-OBS-NOTIFY.md#중복-방지)는 같은 절차집의 다른 요청 알림을 막으므로 쓰지 않는다.
- 재시도로 요청을 다시 열 때는 알림을 다시 보내지 않는다.

## 구현 위치

- `codebase/backend/migrations/V172__sop_approval_request.sql`
- `codebase/backend/migrations/V173__notification_sop_approval_request.sql`: `V174__notification_sop_approval_request_validate.sql` 이 제약을 검증한다
- `codebase/backend/src/modules/sop/approval/`: 엔티티, 저장소, API, 정리 작업, 알림, 재개 신호
- `codebase/frontend/src/lib/api/sop-approval-requests.ts`
- `codebase/backend/test/sop-approval-request.e2e-spec.ts`: `sop-approval-request-store.e2e-spec.ts` 가 저장소의 조건부 저장을 실제 DB 로 본다

## Rationale

### 승인 요청만 따로 테이블에 둔다

결정일: 2026-12-26

runner 의 상태는 체크포인트에만 두고 세션을 넘는 조회가 필요해지면 다시 보기로 했다([runner 상태는 체크포인트에 둔다](CLE-SOP-TURN-RESIL.md)). 담당자의 목록과 결정이 그 경우다. 그래도 정본이 둘이 되지 않게 결정에 필요한 사본만 테이블에 둔다.

runner 는 DB 없이 돌아야 평가에서도 같은 코드를 쓴다. 그래서 노드가 행을 읽고 저장한다. 고객의 취소와 버전 변경은 포트로 바로 닫고 실행 시작 표시도 포트로 바로 저장한다. 턴 끝까지 미루면 그 사이 담당자가 결정하거나 정리 작업이 요청을 닫을 수 있다.

- 기각한 대안: `approvalRequestId` 를 난수로 만든다. 요청 건 ID 처럼 재처리해도 같은 값이 나와야 한다.

### 사본은 저장 전에 가린다

결정일: 2026-12-27

DB 에 원문을 두고 나갈 때만 가리는 [기본 원칙](../CLE-API/CLE-API-EGRESS.md#규칙)의 예외다. 원칙의 근거는 저장한 글을 대화에 다시 넣는다는 것인데 사본은 담당자에게 보이는 데만 쓴다. 실행에 쓰는 값은 체크포인트에 따로 있다.

- 대가: 자격 증명이 아닌 값이 가려지면 담당자가 목록에서 그 값을 볼 수 없다. 고객이 말한 값은 실행 상세의 노드 출력에서 볼 수 있다. 공용 규칙도 자격 증명으로 보는 이름이면 그쪽에서도 가려진다. 가려진 채 승인해도 고객이 확정한 값으로 실행하므로 받아들인다.
- 기각한 대안: 원문으로 저장하고 조회할 때만 가린다. 요청은 실행과 같은 기간 남으므로 쓸 일이 없는 자격 증명이 DB 에 오래 남는다.
- 기각한 대안: 담당자에게는 가리지 않고 보인다. 목록은 뷰어도 읽는다. 역할에 따라 가리는 정도를 나누면 [규칙 2](../CLE-API/CLE-API-EGRESS.md#규칙)가 피하려는 역할 게이트가 생긴다.

### 알림은 빠지는 것보다 두 번 가는 편이 낫다

결정일: 2026-12-26

알림을 보낸 뒤 `notified_at` 을 적기 전에 서버가 멈추면 정리 작업이 한 번 더 보낸다. 기각한 대안은 먼저 적고 보내는 것이다. 그 사이 멈추면 알림이 빠지고 담당자가 모르는 채 시한이 지난다.

### 알림에는 승인 요청 ID 를 따로 둔다

결정일: 2026-12-26

그 요청을 여는 링크에는 절차집 ID 와 승인 요청 ID 가 모두 필요하다. `resource_id` 한 칸에는 둘을 담지 못한다. `background_run_id` 도 같은 까닭으로 컬럼을 나눴다([근거](../CLE-OBS/CLE-OBS-NOTIFY-INBOX.md)). 그 컬럼은 서버만 읽어서 REST 에 싣지 않는다. 승인 요청 ID 는 화면이 링크를 만들 때 쓰므로 REST 와 WebSocket 에 모두 싣는다.

### 기다리는 요청이 있으면 절차집을 지우지 못한다

결정일: 2026-12-26

워크플로우에서 절차집을 뺀 뒤에는 기다리는 대화가 있어도 지울 수 있었다. 승인 요청이 함께 지워지면 시한 만료도 오지 않아 대화가 계속 기다린다. 기각한 대안은 지울 때 그 대화를 모두 넘기는 것이다. 삭제 하나가 진행 중인 대화 여럿을 바꾼다.

- 기각한 대안: `PROCEDURE_BOOK_IN_USE` 를 함께 쓴다. 워크플로우 목록으로 안내하던 화면이 빈 목록을 보게 된다.

### 끝난 실행의 요청은 주기 작업이 닫는다

결정일: 2026-12-26

노드 저장을 거치지 않고 실행을 끝내는 길은 여러 곳이라 길마다 정리를 넣으면 새 길이 생길 때 빠진다. 닫히기 전의 1분 동안은 결정 API 에서 실행 상태를 확인해 거절한다. [실행 복구](../CLE-EXEC/CLE-EXEC-RECOVERY-REDRIVE.md)에서는 큐에 작업이 남아 있어 새 주기 스캐너를 두지 않기로 했다. 승인 대기는 큐에 남은 작업이 없어서 주기 작업이 필요하다.

끝났는지는 `finished_at` 까지 본다. 상태만 보면 재시도 턴이 도는 실행도 `failed` 라서 다시 연 요청을 턴이 도는 사이에 닫는다.

### 시작한 쓰기는 다시 판정하지 않고 이어 간다

결정일: 2026-12-27

승인한 action 은 실행하기 직전에 고객 역할과 조건을 다시 판정한다. 같은 결정을 다시 처리할 때는 앞선 실행이 어디까지 갔는지에 따라 다르다.

- 실행을 시작했고 결과가 없거나 `executed` · `unknown` 이면 다시 판정하지 않는다. 쓰기가 이미 끝났을 수 있다. 다시 판정해 거절하면 끝난 쓰기를 하지 않았다고 답하게 된다. 실행 키가 같아서 다시 불러도 두 번 처리되지 않는다.
- `failed` 이면 다시 판정한다. 처리되지 않은 것이 확인됐으므로 처음 실행하는 것과 같다. 그 사이 고객 역할이나 조건이 바뀌었으면 실행하지 않아야 한다.
- `failed` 인 요청을 다시 부를 때는 `result` 를 먼저 `unknown` 으로 바꾼다. 부르는 사이에 서버가 멈추면 남아 있던 `failed` 때문에 끝난 쓰기를 실패로 읽는다.
- 닫혔다가 다시 열린 요청도 같다. 닫을 때 정한 결과가 `failed` 나 `not_applied` 이면 실행 시작 표시를 지워 다시 판정하게 한다. 표시만 남으면 결과를 모르는 실행과 구분되지 않는다.
- 기각: 다시 열 때 `result` 를 남겨 구분하는 안. 반영하지 않은 결정을 `result` 가 빈 행으로 찾으므로 결정 턴이 그 요청을 받지 못한다.
- 기각: 모든 재처리에서 판정을 건너뛰는 안. 실패한 쓰기를 다시 부르는 재시도가 바뀐 역할과 조건을 보지 않게 된다.
