---
id: "CLE-SOP-APPROVAL"
title: "SOP 승인 요청"
type: "feature"
version: 5
status: "approved"
requirements: ["REQ-SOPAPPROVAL-001", "REQ-SOPAPPROVAL-002", "REQ-SOPAPPROVAL-003", "REQ-SOPAPPROVAL-004", "REQ-SOPAPPROVAL-005", "REQ-SOPAPPROVAL-006", "REQ-SOPAPPROVAL-007", "REQ-SOPAPPROVAL-008", "REQ-SOPAPPROVAL-009", "REQ-SOPAPPROVAL-010", "REQ-SOPAPPROVAL-011", "REQ-SOPAPPROVAL-012", "REQ-SOPAPPROVAL-013", "REQ-SOPAPPROVAL-014", "REQ-SOPAPPROVAL-015", "REQ-SOPAPPROVAL-016", "REQ-SOPAPPROVAL-017", "REQ-SOPAPPROVAL-018", "REQ-SOPAPPROVAL-019", "REQ-SOPAPPROVAL-020", "REQ-SOPAPPROVAL-021", "REQ-SOPAPPROVAL-022", "REQ-SOPAPPROVAL-023", "REQ-SOPAPPROVAL-024"]
basis_superseded: false
parent: "CLE-SOP"
ancestors: ["CLE-VISION", "CLE-SOP"]
area: "CLE-SOP"
content_hash: "c24b6e778387aa890fc602d65697dfcb0053ea4271c080f7325fa136a41ee865"
read_as: "approved_fallback"
task: "CLE-T-FQ2K6H"
source_paths: []
mirror_sha256: "8e7de62f8fa74fb9e34ef1cf24f79c35e769b27d627c2571378b2d74cfce3322"
etag: "sha256-9032dc035ba200a1d71473aaf9cbc651478007f96639fa62a451f75219e4e3d0"
---
> 구현 상태: 구현됨 · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

SOP 승인 요청은 승인 수준의 action 을 담당자가 승인하거나 거절하고 그 결정을 같은 대화에서 이어 처리하는 기능이다. [SOP 에이전트](CLE-SOP.md) 영역의 3단계 기능이다.

[승인 수준](CLE-SOP-TURN-HITL.md#승인-수준)의 action 은 고객이 확정해도 바로 실행하지 않는다. 지금은 대화를 `handoff` 포트로 끝내고 담당자가 대화 밖에서 처리한다. 노드에서 승인 대기를 켜면 대화를 끝내지 않고 담당자의 결정을 기다린다.

### 사용자 가치

- 고객은 상담을 다시 시작하지 않고 같은 대화에서 처리 결과를 받는다.
- 담당자는 고객이 확정한 내용을 보고 승인이나 거절만 고르고 외부 서비스에 다시 입력하지 않는다.
- 운영자는 누가 언제 승인했고 실제로 실행됐는지 나중에 확인한다.

### 용어

| 용어 | 뜻 |
| --- | --- |
| 승인 대기 | 고객이 확정한 action 을 실행하지 않고 담당자의 결정을 기다리는 요청 건의 상태(`awaiting_approval`) |
| 승인 요청 | 담당자에게 보이는 결정 대상 한 건. 보류 action 하나에 하나씩 생긴다 |
| 결정 턴 | 고객 메시지 없이 결정이나 시한 만료를 대화에 반영하는 턴 |

저장 구조 · 정리 작업 · API · 알림은 [데이터 모델과 API](CLE-SOP-APPROVAL-DATA.md)가 정한다.

초안을 승인 버전으로 만드는 [절차집 승인](CLE-SOP-BOOK.md#승인)과 다른 승인이다. 절차집 상세의 탭과 알림에서는 「고객 요청 승인」으로 쓴다.

### 요구사항

- REQ-SOPAPPROVAL-001 WHEN 노드의 승인 처리 설정이 없거나 넘기기이면 THE SYSTEM SHALL 고객이 확정한 승인 수준의 action 을 지금처럼 `approval_required` 사유로 넘기고 승인 요청을 만들지 않는다.
- REQ-SOPAPPROVAL-002 WHEN 승인 대기를 켠 노드에서 고객이 승인 수준의 action 을 확정하면 THE SYSTEM SHALL 고객 역할과 조건을 다시 판정한 뒤 action 을 실행하지 않고 승인 요청을 만들며 대화를 끝내지 않는다.
- REQ-SOPAPPROVAL-003 WHEN 같은 확정이 서버 재시작이나 다시 보내기로 두 번 처리되면 THE SYSTEM SHALL 승인 요청을 하나만 만든다.
- REQ-SOPAPPROVAL-004 WHEN 담당자가 승인하면 THE SYSTEM SHALL 고객 역할과 조건을 다시 판정하고 고객이 확정한 값과 그 확정의 실행 키로 action 을 실행한다. 담당자는 값을 고치지 못한다. 실행을 이미 시작했고 실패로 확인되지 않은 요청을 다시 처리할 때는 다시 판정하지 않는다.
- REQ-SOPAPPROVAL-005 WHEN 담당자가 거절하면 THE SYSTEM SHALL action 을 실행하지 않고 요청 건을 `cancelled` 로 끝내며 담당자가 고객에게 전할 말을 적었으면 그 글을 바꾸지 않고 응답에 싣는다.
- REQ-SOPAPPROVAL-006 WHEN 시한 안에 결정이 없으면 THE SYSTEM SHALL 승인 요청을 `expired` 로 바꾸고 `approval_required` 사유로 넘긴다.
- REQ-SOPAPPROVAL-007 WHEN 두 사람이 같은 승인 요청을 결정하거나 이미 결정 · 만료 · 종료된 승인 요청을 결정하려 하면 THE SYSTEM SHALL 먼저 저장된 결과 하나만 남기고 나머지는 409 `SOP_APPROVAL_NOT_PENDING` 으로 거절한다.
- REQ-SOPAPPROVAL-008 WHEN 결정이 저장됐는데 고객 턴이 진행 중이거나 서버가 멈춰 바로 반영하지 못하면 THE SYSTEM SHALL 결정을 잃지 않고 대화가 다시 입력을 기다릴 때 반영한다.
- REQ-SOPAPPROVAL-009 WHEN 승인을 기다리는 동안 고객이 메시지를 보내면 THE SYSTEM SHALL 보통 턴으로 답하고 승인 요청과 고객이 확정한 값을 바꾸지 않는다.
- REQ-SOPAPPROVAL-010 WHEN 승인을 기다리는 동안 고객이 카드에서 취소하면 THE SYSTEM SHALL 아직 결정되지 않은 승인 요청을 닫고 요청 건을 `cancelled` 로 끝낸다. 결정이 먼저 저장됐으면 그 결정을 따른다.
- REQ-SOPAPPROVAL-011 WHEN 승인을 기다리는 요청 건의 절차집에 새 승인 버전이 생기면 THE SYSTEM SHALL 옛 버전에서 확정한 action 을 실행하지 않고 승인 요청을 닫은 뒤 새 버전으로 다시 계산한 확인 카드를 고객에게 보여 준다.
- REQ-SOPAPPROVAL-012 WHEN 노드나 실행이 끝나거나 크래시 뒤에 노드를 처음부터 다시 실행하면 THE SYSTEM SHALL 결정되지 않은 승인 요청을 닫고 그 뒤의 결정을 받지 않는다.
- REQ-SOPAPPROVAL-013 WHEN 뷰어가 결정하려 하면 THE SYSTEM SHALL 403 `EDITOR_REQUIRED` 로 거절하고 관리자만 결정하도록 만든 승인 요청을 편집자가 결정하려 하면 403 `ADMIN_REQUIRED` 로 거절한다.
- REQ-SOPAPPROVAL-014 WHEN 현재 워크스페이스에 없는 절차집이나 승인 요청을 조회하거나 결정하려 하면 THE SYSTEM SHALL 404 `RESOURCE_NOT_FOUND` 로 답하고 다른 곳에 있는지를 알리지 않는다.
- REQ-SOPAPPROVAL-015 WHEN 승인 요청이 생기면 THE SYSTEM SHALL 결정할 수 있는 멤버에게 알림을 보내고 알림에 고객이 말한 값을 싣지 않는다. dry-run 실행이면 보내지 않는다.
- REQ-SOPAPPROVAL-016 WHEN 결정이나 만료를 대화에 반영하면 THE SYSTEM SHALL 메모 · 결정한 사람 · 내부용 값을 고객 응답과 LLM 입력과 공개 이벤트에 싣지 않는다.
- REQ-SOPAPPROVAL-017 WHEN 결정 턴이 응답을 만들면 THE SYSTEM SHALL 웹채팅 · Slack · Telegram · Discord · 외부 연동 가운데 그 대화가 시작된 곳으로 보통 턴의 응답처럼 보낸다.
- REQ-SOPAPPROVAL-018 WHEN 승인을 기다리는 실행의 웹채팅 고객이 자리를 비우면 THE SYSTEM SHALL 승인 요청이 끝나고 그 결과를 반영할 때까지 유휴 회수로 실행을 취소하지 않는다.
- REQ-SOPAPPROVAL-019 WHEN 승인을 기다리는 요청 건이 있는 채로 최대 턴이나 세션 LLM 호출 한도에 닿아 노드가 끝나면 THE SYSTEM SHALL `max_turns` 대신 `approval_required` 로 넘기고 담당자가 이어받는다고 고객에게 알린다.
- REQ-SOPAPPROVAL-020 WHEN 마지막 턴 재시도로 끝난 대화를 이어 가면 THE SYSTEM SHALL 재시도 턴을 시작하기 전에 대화가 끝나면서 닫은 승인 요청을 닫기 전 상태로 되돌리고 시한은 바꾸지 않는다.
- REQ-SOPAPPROVAL-021 WHEN 승인을 기다리는 요청 건과 개념이 같은 메시지가 다른 대상을 말하면 THE SYSTEM SHALL 그 요청 건과 섞지 않고 새 요청 건으로 처리한다.
- REQ-SOPAPPROVAL-022 WHEN 결정을 반영하기 전에 노드나 실행이 끝나거나 크래시 뒤에 노드를 처음부터 다시 실행하면 THE SYSTEM SHALL 실행을 시작했는지와 호출 기록으로 처리 결과를 정해 승인 요청에 저장하고 그 뒤에는 승인한 action 을 실행하지 않는다.
- REQ-SOPAPPROVAL-023 WHEN 결정 턴이 action 을 실행한 뒤 LLM 에러로 끝나면 THE SYSTEM SHALL 실행 결과를 저장하고 재시도할 때 같은 쓰기를 다시 보내지 않는다.
- REQ-SOPAPPROVAL-024 WHEN 결정되지 않았거나 반영하지 않은 승인 요청이 있는 절차집을 지우려 하면 THE SYSTEM SHALL 409 `PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN` 으로 거절한다.

## 노드 설정

[SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP-CONFIG.md)에 설정 셋을 더한다.

| 설정 | 값 | 기본 |
| --- | --- | --- |
| `approvalAction` | `handoff`(담당자에게 넘기기) · `wait`(승인을 받아 이어서 처리) | `handoff` |
| `approvalTimeoutHours` | 1~72 | 24 |
| `approverRole` | `editor`(편집자 이상) · `admin`(관리자 이상) | `editor` |

- 시한과 결정 권한은 `wait` 일 때만 쓰고 승인 요청에 저장한다. 워크플로우를 고쳐도 이미 만든 요청은 바뀌지 않는다.
- 저장된 워크플로우에 값이 없으면 기본값으로 읽는다.
- 설정 화면의 `wait` 설명에는 [자리를 비운 웹채팅 고객](#실행-유지)이 결과를 보지 못할 수 있다고 적는다.
- [시나리오](CLE-SOP-SCENARIO.md)와 [골든셋](CLE-SOP-EVAL-GOLDEN.md)은 이 설정과 상관없이 늘 넘기기로 돈다.

## 승인 대기

### 시작

고객이 확인 카드에서 확정하면 [카드 응답](CLE-SOP-TURN-HITL-CARD.md#카드-응답)의 규칙대로 보류 action 을 대조하고 역할 · 조건의 재판정과 의도 부합 검증을 한다. 여기까지는 넘기기와 같다. 검증 결과와 관계없이 요청 건을 `awaiting_approval` 로 바꾸고 승인 요청을 만든다.

- runner 는 [실행 키](CLE-SOP-TURN-RESIL.md#실행-키)의 네 값(실행 · 노드 · 요청 건 · 보류 action 의 ID)으로 계산한 UUID 를 `approvalRequestId` 로 쓴다. 같은 확정을 다시 처리해도 값이 같다. 보류 action 의 `id` 는 바꾸지 않는다.
- 노드를 처음부터 다시 실행하면 요청 건과 보류 action 의 번호도 처음부터 센다. 그래서 새 요청의 `approvalRequestId` 가 앞서 [닫은 요청](#남은-요청-닫기)과 같을 수 있다. runner 는 요청을 만들기 전에 같은 ID 의 행을 읽는다. `closed` 면 그 행을 새 내용의 `pending` 으로 바꾸고 알림도 새로 보낸다. 담당자가 결정했거나 시한이 지난 행이면 기다리지 않고 `approval_required` 로 넘긴다.
- runner 는 새 승인 요청과 반영 결과를 턴 결과의 `approvals`(`requested[]` · `settled[]`)로 돌려준다. 노드가 재개 체크포인트와 같은 트랜잭션에서 저장한다. `error` 로 끝난 턴에서는 `settled[]` 만 저장한다.
- `awaiting_approval` 은 진행 중 상태이고 가진 잠금을 유지한다. 새 요청을 막지 않도록 [활성 한도](CLE-SOP-TURN-CASE.md#상태)에는 세지 않는다. 결정 턴에서 다시 진행 중이 된 요청 건은 한도를 넘어도 이어 간다.
- 턴 결과에 `awaiting_approval` 을 더한다. 순위는 추가 질문 다음이고 잠금 대기 앞이다.

### 고객의 취소와 버전 변경

고객 턴에서 [승인 요청](CLE-SOP-APPROVAL-DATA.md#sop_approval_request)을 닫을 때는 턴 끝을 기다리지 않고 승인 요청 포트로 바로 쓴다. `pending` 인 행만 `closed` 로 바꾸는 조건부 UPDATE 다. 담당자의 결정과 겹치면 먼저 저장된 쪽을 따른다.

- 고객이 카드에서 취소하면 승인 요청을 닫고 요청 건을 `cancelled` 로 끝낸다. 이미 결정됐으면 취소하지 않고 카드를 다시 보인다.
- 새 승인 버전이 생기면 승인 요청을 닫고 확인 대기와 같이 `recompute_card` 로 이행한다([승인 버전 이행](CLE-SOP-TURN-CASE.md#승인-버전-이행-0단계)). 고객이 다시 확정하면 새 승인 요청을 만든다. 이미 결정됐으면 고객 턴에서는 그대로 둔다. 결정 턴이 거절과 만료는 그대로 반영하고 승인은 실행하지 않고 이행한다.
- 버전 변경은 보류 action 의 `version` 으로 판정한다. 체크포인트의 `lastVersion` 은 앞선 고객 턴이 이미 올렸을 수 있다.
- [추적](CLE-SOP-EVAL-TRACE.md#이벤트-종류와-필드)의 `confirm.state` 는 받아들인 취소면 `cancelled` 다. 결정된 뒤의 취소와 다시 보낸 확정 · 수정은 `stale` 이다.
- 턴이 저장되기 전에 서버가 멈춰 다시 처리하면 닫힌 행의 `close_reason` 을 보고 같은 처리를 이어 간다.

### 같은 개념의 새 메시지

승인을 기다리는 요청 건과 개념이 같은 메시지는 대상으로 가른다. 대상은 [잠금](CLE-SOP-TURN-CASE.md#잠금)에 쓰는 식별자의 값이다(예: 주문번호). 아래에서 먼저 맞는 것 하나를 쓴다.

1. 대상이 같은 승인 대기 요청 건이 있으면 그리로 보내 상태를 안내한다.
2. 승인을 기다리지 않는 같은 개념의 진행 중 요청 건이 있으면 그리로 보낸다.
3. 대상이 다르면 새 요청 건을 만든다.
4. 대상을 말하지 않았거나 절차에 식별자가 없으면 가장 먼저 확정한 승인 대기 요청 건으로 보내 상태를 안내한다.

식별자는 [값 획득](CLE-SOP-TURN-VALID.md#값-획득-4단계)의 추출과 근거 확인으로 읽는다. 대상이 같은지는 코드가 값을 비교해 정한다.

### 고객에게 보이는 것

- 승인 대기가 된 턴에는 아래 고정 안내를 싣는다. 다른 요청 건이 말할 것이 있으면 작성한 응답 뒤에 붙인다. 없으면 응답 작성에 LLM 을 부르지 않는다.
- 턴 결과가 `awaiting_approval` 이면 이미 확정한 카드를 다시 보여 주고 취소만 받는다. 카드의 요약은 다시 만들지 않는다. 기다리는 요청 건이 여럿이면 먼저 확정한 것 하나만 보인다.
- 카드는 지금의 확인 카드 대기(`sop_confirmation`)를 그대로 쓰고 [카드 계약](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md)에 `allowedDecisions` 를 더한다. 값은 `confirm` · `modify` · `cancel` 의 배열이고 없으면 셋 다 받는다. 승인 대기 카드는 `["cancel"]` 이다. 편집기 · 웹채팅 · 채널은 배열에 있는 버튼만 보인다.
- 이 필드를 모르는 화면에서 고객이 확정이나 수정을 눌러도 서버는 실행하거나 값을 바꾸지 않고 카드를 다시 보여 준다.
- 고객이 진행 상황을 물으면 응답 작성 재료에 담당자의 확인을 기다린다는 사실과 요청한 시각을 넣는다. 시각은 제품 기본 시간대(`PRODUCT_DEFAULT_TIMEZONE`)로 적는다. 결정한 사람과 시한은 넣지 않는다.

| 상황 | 고정 안내 |
| --- | --- |
| 승인 대기 시작 | 담당자 확인이 필요한 요청이라 확인을 요청했습니다. 결과가 나오면 이 대화에서 알려 드리겠습니다. |
| 거절 | 요청하신 내용을 담당자가 확인했고 이번에는 진행하지 않기로 했습니다. |
| 만료 | 담당자 확인이 늦어지고 있습니다. 담당자가 이어서 도와드리겠습니다. |

새 안내는 합쇼체 한국어로만 두고 [문체 규칙](../CLE-UI/CLE-UI-I18N.md#규칙)의 예외 범위에 더한다.

## 결정 턴

### 저장과 반영

1. 결정 API 는 승인 요청이 `pending` 이고 시한이 지나지 않았고 실행이 끝나지 않았을 때만 저장한다. 조건부 UPDATE 하나로 판정한다. 실행이 끝났는지는 [끝난 실행](CLE-SOP-APPROVAL-DATA.md#정리-작업)의 뜻을 따른다.
2. 저장한 뒤 [실행 재개 큐](../CLE-EXEC/CLE-EXEC-WORKER-RESUME.md)에 재개 신호를 넣는다. 메시지 타입은 `sop_approval`, payload 는 `{ approvalRequestId }` 다. claim 은 고객 메시지와 같은 지점(`waiting_for_input → running` 조건부 전이)에서 한다. 같은 트랜잭션에서 그 대기에 반영할 결정이나 만료가 남았는지도 본다. 없으면 전이를 되돌리고 신호를 버린다. WebSocket 이나 외부 API 명령으로는 받지 않는다.
3. 재개한 노드가 승인 요청 행을 읽어 runner 에 `{ kind: 'approval', approvalRequestId, decision, customerMessage? }` 를 넘긴다. `decision` 은 `approved` · `rejected` · `expired` 다. 이해 · 분류 단계를 거치지 않고 고객 발화로 기록하거나 방송하지 않는다.
4. 재개 스냅샷의 `output.interaction` 은 `{ type: 'approval_decided', data: { approvalRequestId }, receivedAt }` 이고 `meta.interactionType` 은 `ai_conversation` 이다. 결정 턴이 도중에 끊기면 이 값으로 같은 입력을 다시 만든다([크래시 재구동](CLE-SOP-TURN-RESIL.md#크래시-재구동)).
5. 턴이 끝나면 체크포인트와 같은 트랜잭션에서 승인 요청의 `applied_at` 과 [`result`](CLE-SOP-APPROVAL-DATA.md#상태)를 저장한다.

| 반영할 것 | 처리 | 요청 건 |
| --- | --- | --- |
| 승인 | 고객 역할과 조건을 저장된 값으로 다시 판정한다. 맞으면 고객이 확정한 값으로 6단계를 실행하고 [7단계](CLE-SOP-TURN-HITL.md#결과-검증-7단계)로 이어 간다. 맞지 않으면 실행하지 않고 고객이 확정한 직후의 재판정과 같은 규칙으로 거절하거나 넘긴다 | 결과에 따른다 |
| 거절 | 실행하지 않는다. 고정 안내와 담당자가 적은 고객 안내를 차례로 싣는다. 고객 안내는 고치지 않는다 | `cancelled` |
| 만료 | `approval_required` 로 넘긴다. 넘김 결과의 `detail.approvalEndedBy` 에 `expired` 를 싣는다 | `handed_off` |

- 승인한 action 은 [실행을 시작한다고 저장](CLE-SOP-APPROVAL-DATA.md#실행-시작-표시)한 뒤에만 실행한다. 그 사이 요청이 닫혔으면 실행하지 않고 턴을 끝낸다.
- 실행기에 넘기는 principal 은 고객의 것이다. 소유권 확인과 사전 조회는 실행기가 이 호출에서 다시 한다([SOP 도구 실행기](CLE-SOP-TOOL.md)).
- 결정 턴이 저장되기 전에 서버가 멈추면 같은 결정을 다시 반영한다. 실행 시작을 저장한 뒤에 멈췄으면 역할과 조건을 [다시 판정하지 않는다](CLE-SOP-APPROVAL-DATA.md#시작한-쓰기는-다시-판정하지-않고-이어-간다). 실행 키가 같아서 이미 끝난 쓰기는 저장된 결과를 돌려받는다. 결과를 모르는 쓰기는 [결과 확인 조회](CLE-SOP-TURN-HITL.md#결과-확인-조회)의 규칙을 따른다.
- 같은 신호가 두 번 오면 두 번째는 반영할 것이 없어 claim 에서 버린다. 턴이 돌지 않고 실행 상태도 바뀌지 않는다.
- 결정 턴이 먼저 재개해 claim 을 얻지 못한 고객 입력은 버리지 않고 [미룬다](../CLE-EXEC/CLE-EXEC-WORKER-RESUME.md#결정-턴과-겹친-고객-입력).
- 요청 건이 끝나 잠금이 풀리면 기다리던 요청 건을 그 턴에 이어 간다. 그 요청 건에 고객의 확정이 필요하면 카드까지만 보인다.
- 거절을 반영한 턴에 이어 간 요청 건이 말할 것이 있으면 작성한 응답을 거절 안내와 고객 안내 뒤에 붙인다. 없으면 응답 작성에 LLM 을 부르지 않는다.
- 응답은 마지막 고객 턴의 언어로 쓴다. 고정 안내와 담당자가 적은 글은 번역하지 않는다.
- 결정 턴에는 `confirm` 이벤트가 없다. [지표](CLE-SOP-EVAL-METRIC.md#1단계-위반)는 같은 턴 · 같은 요청 건에 `approval`(`approved`)이 있으면 확정으로 본다.

### 턴 번호와 한도

- 결정 턴에도 턴 번호(`turnIndex` · `turnCount`)를 다음 값으로 매긴다. 최대 턴에는 고객 턴만 세도록 체크포인트의 `counters.approvalTurns` 에 결정 턴 수를 따로 둔다. LLM 호출 한도에는 결정 턴의 호출도 넣는다.
- 한도에 닿아 `approval_required` 로 넘길 때는 `detail.approvalEndedBy` 에 `max_turns` 를 싣는다. 기다리는 건이 여럿이면 넘김 출력의 `caseId` · `pendingAction` 은 가장 먼저 확정한 건이다.
- 이 넘김의 응답에는 [`limit` 넘김의 고정 안내](CLE-SOP-TURN-HITL.md#넘김-결과)를 싣는다. 그 턴에 작성한 응답이 있으면 그 뒤에 붙인다.

### LLM 에러

action 을 실행한 뒤 응답 작성에서 LLM 에러가 나면 `applied_at` 과 `result` 를 에러 저장과 함께 남긴다. [`_retryState`](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#재시도)에는 `lastUserMessage` 대신 `approval: { approvalRequestId }` 를 둔다. 재시도는 같은 입력으로 결정 턴을 다시 돈다.

- 앞선 결과가 `executed` 나 `unknown` 이면 고객 역할과 조건을 다시 판정하지 않고 같은 실행 키로 다시 부른다. 성공한 쓰기는 저장된 결과를 돌려받는다.
- 앞선 결과가 `failed` 이면 처리되지 않은 것이 확인됐으므로 다시 판정한다. 맞지 않으면 실행하지 않고 `result` 는 `failed` 로 둔다.
- 앞선 결과가 `failed` 나 `unknown` 이면 재시도에서 얻은 결과로 `result` 를 고친다.
- 그 사이 절차가 부르는 도구가 바뀌었거나 앞선 결과가 `not_run` 이면 실행하지 않고 `approval_required` 로 넘긴다.

## 대화가 끝날 때

### 넘김과 노드 출력

- 다른 사유로 넘기면 그 사유 그대로 넘긴다. 승인을 기다리던 요청 건은 다른 진행 중 요청 건처럼 `handed_off` 가 된다.
- 고객이 대화를 끝내면 지금처럼 `user_ended` 포트로 나간다. 요청 건은 `awaiting_approval` 그대로 실려서 다음 노드가 처리할 수 있다([노드 출력](../CLE-NODE-AI/CLE-NODE-SOP-OUTPUT.md)).
- `cases` 에서 승인 요청을 만든 요청 건에는 `approval`(`approvalRequestId` · `status` · `decidedAt` · `result`)을 싣는다. 노드가 끝나면서 닫은 요청은 닫은 뒤의 값으로 싣는다. 담당자가 처리한 내용이므로 외부로 나가는 값(채널과 SSE 의 이벤트, EIA 상태 조회와 알림 웹훅)에서는 뺀다([응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md)).
- 담당자의 거절과 고객의 취소는 요청 건 상태가 모두 `cancelled` 라서 `approval.status` 로 가른다.
- `approval.result` 는 [처리 결과](CLE-SOP-APPROVAL-DATA.md#상태)와 같은 값이고 아직 없으면 뺀다. 승인한 action 이 실행된 뒤 다른 까닭으로 노드가 끝나도 이미 실행된 요청인지 이 값으로 가린다. 재개한 턴이 `error` 로 끝나면 다음 노드는 돌지 않으므로 실패한 노드 실행의 출력에서 본다.

### 남은 요청 닫기

노드가 어느 포트로 끝나든 남은 승인 요청을 같은 규칙으로 닫는다. 턴이 `error` 로 끝나도 같고 담당자에게 넘기지 않는다.

- 노드가 끝나는 저장과 같은 트랜잭션에서 닫는다. 실행 취소나 재개 큐의 시도 소진(`RESUME_FAILED`)처럼 그 저장을 거치지 않고 끝난 실행은 [정리 작업](CLE-SOP-APPROVAL-DATA.md#정리-작업)이 닫는다.
- [크래시 재구동](CLE-SOP-TURN-RESIL.md#크래시-재구동)이 노드를 처음부터 다시 실행할 때는 다시 실행하기 전에 같은 실행 · 노드의 남은 요청을 닫는다.
- `pending` 은 `closed` 로 바꾼다. `close_reason` 은 노드가 끝나는 저장이면 `session_ended`, 정리 작업이거나 노드를 처음부터 다시 실행하는 경우면 `execution_ended` 다.
- 저장됐지만 반영하지 못한 결정과 만료는 `status` 와 빈 `applied_at` 을 그대로 두고 `result` 를 채운다. 값은 [실행 시작 표시와 호출 기록](CLE-SOP-APPROVAL-DATA.md#상태)으로 정한다.

### 재시도로 다시 열기

[마지막 턴 재시도](../CLE-EXEC/CLE-EXEC-STATE-RETRY.md#재시도-전제와-재시도-턴-시작)로 대화를 이어 가면 재시도 턴이 돌기 전에 남은 요청을 다시 연다. 재시도 턴이 실행 단위 claim 을 얻는 트랜잭션에서 함께 한다. claim 을 얻지 못하면 요청도 다시 열리지 않는다.

- 재시도하는 노드 실행(`node_execution_id`)이 끝나면서 닫은 요청만 연다. `close_reason` 이 `session_ended` 나 `execution_ended` 인 `closed` 는 `pending` 으로 되돌리고 `close_reason` 을 비운다. 반영하지 못한 결정과 만료는 `result` 를 비운다. 비운 값이 `failed` · `not_applied` 이면 [실행 시작 표시](CLE-SOP-APPROVAL-DATA.md#실행-시작-표시)도 지운다.
- 어느 노드 실행이 닫았는지는 `_retryState` 의 `retriedNodeExecutionId` 로 안다. 이 값이 없는 옛 `_retryState` 로는 요청을 다시 열지 않는다.
- 고객의 취소나 버전 변경으로 닫은 요청은 다시 열지 않는다.
- 재시도 턴이 도는 동안의 실행은 [끝난 실행](CLE-SOP-APPROVAL-DATA.md#정리-작업)이 아니다. 담당자는 다시 연 요청을 결정할 수 있고 정리 작업은 그 요청을 닫지 않는다.
- 재시도 턴이 다시 실패하면 [남은 요청 닫기](#남은-요청-닫기)대로 닫는다.
- 시한이 이미 지났으면 이어 간 턴 다음에 만료를 반영한다. 알림은 다시 보내지 않는다.

## 실행 유지

- 승인을 기다리는 실행은 보통의 입력 대기와 같은 상태다. 기다린 시간은 [실행 시간 한도](../CLE-EXEC/CLE-EXEC-WORKER-LIMIT.md)에 들지 않는다.
- 웹채팅의 [유휴 회수](../CLE-WEBCHAT/CLE-WEBCHAT-SESSION.md#유휴-실행-회수)는 `pending` 이거나 반영하지 않은 결정 · 만료가 있는 실행을 건너뛴다. 취소하기 직전에 실행 행을 잠그고 같은 조건을 다시 본다.
- 회수하는 조건에는 그 실행의 가장 늦은 `applied_at` 뒤로도 유예(`WEBCHAT_IDLE_REAP_GRACE_MS`)가 지났다는 조건을 더한다. 그래서 유예는 결정 턴이 끝난 때부터 다시 잰다. 토큰의 유예와 이 유예가 모두 지났으면 다음 회차에 회수한다.
- 고객이 떠난 뒤 승인해도 이미 확정한 요청이므로 action 을 실행한다.
- 웹채팅 고객은 위젯을 열어 둔 동안이나 토큰이 만료되기 전에 돌아왔을 때만 결과를 본다([대화 복원](../CLE-WEBCHAT/CLE-WEBCHAT-SESSION-RESTORE.md)). 결과를 꼭 알려야 하면 `sop_agent` 뒤에 이메일 같은 노드를 잇는다.
- 채팅 채널의 고객은 토큰과 관계없이 결과를 받는다.

## 화면

- 절차집 [상세](CLE-SOP-BOOK-UI.md#상세)에 「고객 요청 승인」 탭을 더한다. 처음 열면 승인 대기만 보인다. 상세는 주소의 `tab` 쿼리로 탭을 연다. `?tab=approvals&request=<승인 요청 ID>` 면 그 요청을 보인다.
- 항목에는 절차와 action 의 이름, 입력값, 요청한 시각과 남은 시간, 실행 상세 링크를 보인다. 내부용 값도 보이고 [자격 증명은 가린다](CLE-SOP-APPROVAL-DATA.md#자격-증명은-가려서-보인다). dry-run 실행에는 「테스트」 표시를 붙인다.
- 의도 부합 검증 결과(`checks`)도 보인다. 맞지 않으면 카드 위에 경고와 이유를 보이고 결정은 막지 않는다.
- 승인과 거절은 확인 대화상자를 거친다. 승인 대화상자에는 외부 서비스에 실제로 반영된다고 적는다. 거절 대화상자에서는 메모와 고객 안내를 따로 받고 고객 안내는 그대로 전달된다고 적는다.
- 결정한 항목에는 결정한 사람 · 시각 · 메모와 처리 결과를 보인다. `applied_at` 과 `result` 가 모두 비었으면 「처리 중」으로 보인다.
- 결정할 권한이 없으면 버튼을 보이지 않는다.
- 실행 상세의 [절차 추적](CLE-SOP-EVAL-TRACE.md)에는 `approval` 이벤트(`approvalRequestId` · `status` · `closeReason` · `result`)를 턴 끝에 남긴다. 고객이 확정한 턴에는 생성을, 결정 턴에는 반영한 결정을, 고객 턴이 요청을 닫았으면 종료를 남긴다. 턴 없이 닫힌 요청은 승인 요청 목록에서만 본다. 메모와 고객 안내는 싣지 않는다.

## 배포

옛 서버는 체크포인트의 `awaiting_approval` 을 읽지 못한다. 모든 서버를 새 버전으로 바꾼 뒤에 노드에서 승인 대기를 켠다. 켠 뒤 옛 버전으로 되돌리면 승인을 기다리던 대화는 재개할 수 없다. `sopStateVersion` 은 올리지 않고 이 순서로 막는다([근거](#상태-버전은-올리지-않는다)).

## 남은 과제

- 시나리오에서 담당자의 결정을 적는 방법과 골든셋의 승인 시나리오.
- 앞 요청에 기대는(`dependsOn`) 요청은 앞 요청의 승인이 끝날 때까지 기다린다.
- 창을 닫은 웹채팅 고객에게 결과를 따로 알리지 않는다. 결정을 반영한 뒤에도 노드가 다른 입력을 기다리다 회수되면 뒤에 이은 노드도 실행되지 않는다.
- 승인이 오래 걸렸을 때 조회로 얻은 값을 다시 얻어 견주는 방법.
- 시한이 가까운 요청을 다시 알리는 방법과 승인 비율 · 걸린 시간 지표.

## 하위 문서

| 문서 | 다루는 것 | 자세히 적는 요구사항 |
| --- | --- | --- |
| [SOP 승인 요청 — 데이터 모델과 API](CLE-SOP-APPROVAL-DATA.md) | `sop_approval_request` 테이블, 상태와 처리 결과, 정리 작업, 목록 · 결정 API 와 에러, 절차집 삭제 거절, 알림 | REQ-SOPAPPROVAL-003, 006 ~ 008, 012 ~ 015, 022, 024 |

요구사항 줄은 모두 이 문서에 있고 하위 문서는 표의 요구사항을 어떻게 지키는지 적는다. 화면 · 실행 유지 · 배포는 이 문서가 정한다.

## 구현 위치

- `codebase/backend/src/modules/sop/runner/sop-approval.ts`: 승인 대기의 시작과 종료, 결정 턴. 같은 폴더의 `sop-approval-decision.ts` 가 결정을 반영하고 `sop-approval-id.ts` 가 `approvalRequestId` 를 만든다
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-approval.ts`: 노드가 엔진에 넘기는 승인 요청의 변경
- `codebase/backend/src/modules/execution-engine/utils/sop-agent-engine.ts`: 턴 저장과 함께 하는 요청의 저장 · 종료, 결정 턴의 입력
- `codebase/backend/src/modules/execution-engine/execution-engine.service.ts`: 결정 신호의 claim, 유휴 취소, 처음부터 다시 실행할 때의 종료
- `codebase/backend/src/modules/execution-engine/retry-turn.service.ts`: 재시도로 다시 열기
- `codebase/backend/src/modules/external-interaction/webchat-idle-reaper.service.ts`: 유휴 회수의 조건
- `codebase/backend/src/shared/utils/strip-external-only-fields.ts`: 외부로 나가는 값에서 승인 기록을 뺀다
- `codebase/frontend/src/components/procedure-book/approval-requests-panel.tsx`: 「승인」 탭. 같은 폴더의 `approval-request-card.tsx` 와 `approval-request-dialog.tsx` 가 항목과 확인 대화 상자다
- `codebase/backend/test/sop-approval-return.e2e-spec.ts`

## Rationale

### 기본은 넘기기로 둔다

결정일: 2026-12-26

이미 쓰는 워크플로우는 `handoff` 포트 뒤에 담당자 연결을 이어 두었다. 기본을 바꾸면 그 연결이 불리지 않는다. 넘김 사유는 더하지 않고 승인 대기 뒤에 나온 넘김인지는 `detail.approvalEndedBy` 로 가린다.

담당자가 승인한 뒤 runner 가 실행하는 안은 승인 큐와 결정을 대화로 되돌리는 길이 없어서 3단계로 미뤘다([승인 수준은 고객 확인 뒤에 넘긴다](CLE-SOP-TURN-HITL.md)). 이 기능이 그 둘을 두므로 채택한다.

### 고객 확정이 먼저라는 결정을 유지한다

결정일: 2026-12-26

담당자가 보는 값은 고객이 확정한 값이어야 한다. agent-demo 처럼 담당자 승인을 먼저 받으면 승인한 뒤 고객이 값을 고치거나 취소할 수 있다. 3단계에 다시 보기로 했던 결정이고 바꾸지 않는다.

### 결정은 DB 에 저장하고 신호는 가리키기만 한다

결정일: 2026-12-26

재개 신호는 고객 턴이 진행 중이면 버려진다. 신호에 결정을 실으면 승인했는데 실행되지 않는 경우가 생긴다. 신호의 내용은 실행 기록에 남으므로 메모도 남는다. 그래서 결정을 먼저 저장하고 신호에는 ID 만 싣는다. 반영이 늦어지는 시간은 길어야 1분 남짓이다.

- 기각한 대안: 고객 턴이 시작할 때 결정을 먼저 반영한다. 한 턴에서 결정과 고객 메시지를 함께 처리해야 해서 규칙이 복잡해진다.

### 한도에 닿으면 넘긴다

결정일: 2026-12-26

`max_turns` 로 나가면 고객이 확정한 요청을 담당자가 이어받지 못하고 닫힌다. 승인 대기를 켜지 않았다면 `approval_required` 로 넘어갔을 요청이라 같은 포트와 사유로 넘긴다. 승인 대기를 켠 노드에서만 생겨서 이미 쓰는 워크플로우의 갈래는 바뀌지 않는다.

- 기각한 대안: 응답은 `max_turns` 의 안내로 둔다. 담당자가 이어받는다는 사실을 고객이 알 수 없다.
- 기각한 대안: 결정 턴도 최대 턴에 센다. 담당자의 결정 때문에 고객이 쓸 수 있는 턴이 줄어든다.

### 대화가 끝나면 호출 기록으로 결과를 정한다

결정일: 2026-12-26

실행이 취소돼도 진행 중인 결정 턴은 끝까지 돌고 그 결과는 저장되지 않는다([재개 턴의 취소는 턴 경계에서 처리한다](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#재개-턴의-취소는-턴-경계에서-처리한다)). 이때 실행하지 않았다고 적으면 담당자가 같은 일을 다시 할 수 있다. 호출 기록만 보면 기록을 읽은 뒤에 나가는 쓰기를 놓친다. 그래서 실행 전에 요청에 표시를 남기고 닫힌 요청은 다시 열기 전에는 실행하지 않는다. 표시를 남긴 뒤 도구를 부르기 전에 닫으면 쓰기가 나가지 않았어도 `unknown` 이다. 담당자가 외부 서비스를 다시 확인하는 편이 낫다.

- 기각한 대안: 턴 하나가 도는 시간만큼 기다렸다가 정한다. 대부분은 바로 정할 수 있는데 모두 늦어진다.

- 기각한 대안: LLM 장애로 끝나면 담당자에게 넘긴다. 재시도로 이어 갈 수 있는 대화까지 넘어간다.
- 기각한 대안: 재시도하면 새 승인 요청을 만든다. 보류 action 이 같아서 UNIQUE 와 부딪친다.
- 기각한 대안: 재개 큐의 시도를 모두 써도 `sop_approval` 이면 실행을 끝내지 않는다. 다른 재개 메시지와 규칙이 갈린다.

### 재시도 턴이 돌기 전에 요청을 다시 연다

결정일: 2026-12-26

재시도 턴의 입력이 고객의 카드 취소이거나 그사이 절차집의 승인 버전이 바뀌었으면 그 턴에서 `pending` 인 행을 닫아야 한다. 그래서 턴보다 먼저 연다. 실행 단위 claim 과 한 트랜잭션으로 묶으면 재시도 턴을 시작하지 못했는데 요청만 열리는 일이 없다.

- 기각한 대안: 실행을 `running` 으로 되돌리는 저장에서 연다. 재시도 턴이 끝나면 실행은 `running` 을 거치지 않고 입력 대기가 될 수 있어서 요청이 닫힌 채로 남는다.

### 노드를 처음부터 다시 실행하면 남은 요청을 닫는다

결정일: 2026-12-26

새로 시작한 노드에는 그 요청을 기다리는 요청 건이 없다. 열어 두면 담당자가 승인해도 반영할 곳이 없다.

다시 시작한 대화에서 같은 `approvalRequestId` 가 나오면 닫힌 행만 다시 쓴다. 닫힌 요청은 승인된 적이 없어서 도구를 부른 기록도 없다. 이미 결정된 행이면 같은 실행 키로 도구를 불렀을 수 있으므로 사람에게 넘긴다.

- 기각한 대안: `approvalRequestId` 에 노드 실행 ID 를 넣는다. 다시 시작할 때마다 값이 달라져서 겹치지 않지만 [실행 키](CLE-SOP-TURN-RESIL.md#실행-키)와 짝이 맞지 않아 앞 대화에서 부른 기록을 놓친다.

### 같은 개념의 메시지는 대상으로 가른다

결정일: 2026-12-26

기존 규칙은 개념이 같은 메시지를 살아 있는 요청 건으로 보낸다. 그대로 두면 반품 승인을 기다리는 고객이 다른 주문의 반품을 말해도 최장 72시간 처리되지 않는다.

- 기각한 대안: 새 요청인지 LLM 이 판정한다. 틀리면 같은 요청이 두 번 접수된다.

### 승인을 기다리는 실행은 회수하지 않는다

결정일: 2026-12-26

유휴 회수는 토큰이 모두 만료되어 고객이 다시 이을 수 없는 실행을 정리한다. 승인을 기다리는 실행에는 담당자의 결정과 action 의 실행이 남아 있다. 회수하면 고객이 확정한 요청이 처리되지 않고 사라진다. 회수하지 않는 기간도 시한 안에서 끝난다.

결정을 반영할 때는 토큰의 유예가 이미 지났을 수 있다. 유예를 토큰으로만 재면 결정 턴이 끝난 바로 다음 회차에 회수된다. 그래서 가장 늦은 `applied_at` 부터도 유예를 잰다.

### 저장된 값으로 판정하고 시한은 72시간까지로 둔다

결정일: 2026-12-26

승인까지 몇 시간이 걸리면 조회로 얻은 값이 달라질 수 있다. 그래도 다시 얻지 않는다. 고객이 목록에서 고른 값은 다시 조회하면 어느 행이었는지 알 수 없다. 값이 달라지면 고객의 확정부터 다시 받아야 한다. 대신 실행기가 호출 직전에 소유권과 사전 조회를 다시 확인하고 시한을 제한한다.

기본 24시간은 다음 근무일 안에 답하는 운영을, 상한 72시간은 주말을 낀 경우를 생각한 값이다. 채널 대화의 상태가 남는 7일보다 짧다. 운영에서 잰 값은 아니다.

입력 대기에 기한을 두지 않는 [규칙](../CLE-NODE-PRES/CLE-NODE-PRES-COMMON.md#규칙) 10 은 그대로다. 시한이 지나면 그 요청만 담당자에게 넘기고 실행은 취소하거나 실패시키지 않는다.

### 기다리는 동안의 취소는 카드로만 받는다

결정일: 2026-12-26

확정과 마찬가지로 글로 온 「취소해 주세요」는 취소로 받지 않는다([텍스트 응답은 확정으로 받지 않는다](CLE-SOP-TURN-HITL-CARD.md)). 요청이 여럿이면 무엇을 취소하는지 글로는 가리기 어렵다. 값을 고치려면 취소한 뒤 다시 요청한다. 기다리는 중에 값을 바꾸면 담당자가 보는 내용과 달라진다.

### 승인 대기 안내는 고정 문구다

결정일: 2026-12-26

아직 처리하지 않은 요청을 LLM 이 처리됐다고 쓰면 고객이 잘못 안다. 승인 뒤의 응답은 도구 결과를 설명해야 하므로 보통 턴처럼 작성한다.

거절 안내와 담당자의 글은 그 턴에 작성한 다른 응답보다 앞에 둔다. 고객이 기다리던 결과를 먼저 읽게 하려는 것이다.

### 목록은 절차집 상세에 둔다

결정일: 2026-12-26

[보강함](CLE-SOP-INBOX.md)과 같은 자리다. 알림을 누르면 해당 탭이 열려서 워크스페이스 전체 목록이 없어도 결정할 수 있다.

### 상태 버전은 올리지 않는다

결정일: 2026-12-27

`sopStateVersion` 을 올리면 배포할 때 입력을 기다리던 대화가 모두 끝난다([SOP 상태 버전](../CLE-EXEC/CLE-EXEC-STATE-RESUME.md)). 새 상태는 승인 대기를 켠 노드에만 생기므로 켜는 순서로 막을 수 있다. 되돌리면 승인을 기다리던 대화를 재개할 수 없는 위험은 받아들인다.
