---
id: "CLE-SOP-TURN-HITL"
title: "SOP 턴 처리 — 확인 · 실행 · 처리 넘김"
type: "design"
version: 18
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-TURN"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-TURN"]
area: "CLE-SOP"
content_hash: "bbf7c8e6d46e6b4b08f7cee0757ba7742214b9f2ba0c0db1742e18cb13bcef6b"
read_as: "approved_fallback"
task: "CLE-T-9DF775"
source_paths: []
mirror_sha256: "fd7f061b391b0c13bc91dbf10d5dd2e434809b5e3ed75bf025f17e6fbadacce5"
etag: "sha256-748204c7c230f948bb50744f405e565d9677580830a97772f5df61f634b33826"
---
## 개요

이 문서는 [SOP 턴 처리](CLE-SOP-TURN.md)의 하위 문서다. runner 루프의 5 · 6 · 7단계를 정한다. 자동화 수준, 승인 수준, 실행과 결과 검증, 도구 에러 분류별 반응, 처리 넘김 사유와 넘김 결과가 여기 있다. 확인 카드와 카드 응답은 [확인 카드](CLE-SOP-TURN-HITL-CARD.md)로 나눠 두었다. 이 문서가 맡는 요구사항은 부모 문서의 「하위 문서」 절에 있다.

처리 넘김 사유 목록과 사유마다 생기는 조건은 이 문서가 정본이다. 노드 출력의 표기와 `handoff` 포트 모양은 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)가 정한다. 도구 에러 분류(`errorClass`)의 판정 기준과 실행기 입력 · 결과의 모양은 [SOP 도구 실행기](CLE-SOP-TOOL.md)가 정하고 이 문서는 분류별 반응만 정한다.

## 자동화 수준 (5단계)

| 수준 | 코드 | 실행 전에 |
| --- | --- | --- |
| 자동 | `auto` | 바로 실행한다 |
| 확인 | `confirm` | 고객이 확인 카드를 확정해야 실행한다 |
| 승인 | `approve` | 고객이 확정해도 바로 실행하지 않는다. 처리를 넘기거나 담당자의 승인을 기다린다([승인 수준](#승인-수준)) |

- 절차집이 절차마다 `automation` 으로 수준을 적는다([절차집 — 정의 형식](CLE-SOP-BOOK-SCHEMA.md)).
- action 이 생성 · 수정 · 삭제이면 절차 정의가 자동이어도 확인으로 다룬다. 승인 검증이 이 정의를 걸러 내는지와 관계없이 runner 가 다시 강제한다. 그래서 자동 수준으로 실행되는 action 은 읽기뿐이다.
- 수준 올림 조건(`escalateTo { level, when, reason }`)을 수집한 값으로 판정한다. 조건식 평가기는 구조 조건과 같은 것을 쓰고 변수 규칙은 [조건식 변수](CLE-SOP-TURN-CASE-SELECT.md#조건식-변수)를 따른다. 참이면 수준을 올린다. 값이 없어 판정할 수 없어도 올린다. 모르는 채로 낮은 수준에서 실행하지 않는다.
- 수준은 올리기만 하고 내리지 않는다.
- 정한 수준과 올린 이유는 확인 카드와 넘김 결과에 남는다.
- 확인 이상이면 카드를 만들기 직전에 의미 검증을 한다([값 출처와 검증](CLE-SOP-TURN-VALID.md)).

## 확인 카드

확인 수준 이상의 action 은 확인 카드를 보여 주고 고객이 확정한 뒤에 실행한다. 카드의 내용과 응답 규칙은 [확인 카드](CLE-SOP-TURN-HITL-CARD.md)가 정한다.

### 내용

카드에는 action 의 값과 출처, 요약, 수준과 이유, 응답을 대조할 키를 싣는다. 항목마다의 규칙은 [내용](CLE-SOP-TURN-HITL-CARD.md#내용)에 있다.

### 고른 행 표시

목록에서 고른 내부용 값은 그 값 대신 고객이 고른 행을 보여 준다([고른 행 표시](CLE-SOP-TURN-HITL-CARD.md#고른-행-표시)).

### 보류 action

카드를 만들 때 실행할 값을 보류 action(`pendingAction`)으로 남기고 확정받으면 그 값 그대로 실행한다. 필드는 [보류 action](CLE-SOP-TURN-HITL-CARD.md#보류-action)에 있다.

### 카드 응답

구조화된 응답 `confirm` · `cancel` · `modify` 만 받는다. 카드의 키가 지금 보류 중인 action 과 다르면 실행하지 않는다([카드 응답](CLE-SOP-TURN-HITL-CARD.md#카드-응답)).

### 취소는 완료가 아니다

취소하면 실행하지 않고 요청 건을 `cancelled` 로 끝낸다. 응답에서 완료로 쓰지 않는다([취소는 완료가 아니다](CLE-SOP-TURN-HITL-CARD.md#취소는-완료가-아니다)).

## 승인 수준

승인 수준 action 은 고객이 확정해도 바로 실행하지 않는다. 기본은 아래 순서로 처리를 넘기는 것이다. 노드에서 승인 대기를 켜면 넘기지 않고 담당자의 결정을 기다린다([SOP 승인 요청](CLE-SOP-APPROVAL.md)).

1. 먼저 확인 카드를 보여 준다. 카드에는 승인이 필요하다는 것과 그 이유를 싣는다.
2. 고객이 확정하면 의도 부합 검증을 한다. 검증 입력에서 내부용 값은 빼고 고른 행이 있으면 그 자리에 넣는다([고른 행 표시](CLE-SOP-TURN-HITL-CARD.md#고른-행-표시)). 결과와 관계없이 보류 action 을 실어 `approval_required` 로 처리를 넘긴다. 승인 대기를 켠 노드에서는 여기서 넘기지 않고 담당자의 결정을 기다린다([SOP 승인 요청 「승인 대기」](CLE-SOP-APPROVAL.md#승인-대기)). 검증 결과는 보류 action 의 `checks` 에 들어간다. 승인 대기면 승인 요청에도 실려 담당자가 본다.
3. 고객이 취소하면 요청 건은 `cancelled` 다. 처리를 넘기지 않는다.

- 넘김 턴의 응답은 승인이 필요해 담당자에게 넘겼다고만 말한다. 완료로 쓰지 않는다.

## 실행 (6단계)

- 확정받은 action 과 자동 수준의 읽기 action 을 [SOP 도구 실행기](CLE-SOP-TOOL.md)로 부른다. 승인 수준 action 은 담당자의 승인을 반영하는 턴에서만 부른다([SOP 승인 요청 「결정 턴」](CLE-SOP-APPROVAL.md#결정-턴)).
- action 은 `returns: guides` 계약을 부르지 않는다. 안내 문서는 절차의 `guides.search` 로만 찾는다([안내 문서 검색](CLE-SOP-TURN-LLM-REPLY.md#안내-문서-검색)). 그런 action 은 [승인 검증](CLE-SOP-BOOK-CHECK.md)이 막는다.
- 실행기 입력은 아래와 같다. 모양은 실행기 문서가 정한다.

| 입력 | runner 가 넣는 값 |
| --- | --- |
| `workspaceId` | 턴 맥락의 워크스페이스 |
| `bookVersionId` | 그 턴의 승인 버전 |
| `contractId` | action 의 도구 계약 |
| `args` | 값과 출처. 확인을 거친 action 이면 보류 action 의 `params` 그대로 |
| `principal` | 턴 맥락의 principal. 없으면 null |
| `connections` | 턴 맥락의 연결 맵 |
| `knowledgeBase` | 턴 맥락의 지식 저장소와 점수 하한. 고르지 않았으면 null |
| `dryRun` | 턴 맥락의 값 그대로 |
| `signal` | 도구 호출 시한 신호. 엔진이 턴 맥락에 취소 신호를 넘기는 경우(지금은 넘기는 쪽이 없다)에는 그 신호와 묶는다 |
| `actionKey` | 쓰기(생성 · 수정 · 삭제) action 에만. 구성은 [실행 키](CLE-SOP-TURN-RESIL.md#실행-키) |
| `targetKey` | 쓰기 action 에만. action 의 `idempotencyKey` 에 적힌 값들을 적힌 순서대로 |
| `nodeExecutionId` · `workflowId` · `nodeId` | 턴 맥락의 값 |

- 실행기는 [통합 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)으로 실제 외부 서비스를 부른다. dry-run 에서 쓰기 operation 을 모의 응답으로 대신하는 판정도 그 층이 한다. runner 는 턴 맥락의 `dryRun` 을 그대로 넘기기만 한다.
- 호출 시한은 노드 설정의 도구 호출 시한(기본 30초)이다. runner 는 이 시한으로 신호를 만들어 넘긴다. 엔진이 턴 맥락에 취소 신호를 넘기는 경우(지금은 넘기는 쪽이 없다)에는 두 신호를 묶어 하나로 넘긴다. 실행기는 넘겨받은 신호 하나만 본다.
- 실행기는 다시 부르지 않는다. 재시도는 아래 반응표대로 runner 가 정한다.
- 실행 결과를 요청 건의 `actions` 에 남긴다. 도구 계약 · 결과 · 다시 돌려준 결과인지(`replayed`) · 만든 대상 ID 가 들어간다.
- 실행기 결과의 `owner` · `calls` 는 추적에만 남긴다. 응답 작성 재료와 LLM 입력에 넣지 않는다([값 출처와 검증](CLE-SOP-TURN-VALID.md)).

## 결과 검증 (7단계)

- 성공이면 절차의 출력 매핑(`outputs`)대로 값을 요청 건에 `previous-output` 출처로 넣는다. 응답 객체를 통째로 합치지 않는다. 출력 규격 대조는 실행기가 이미 했다.
- 같은 실행 키의 성공 기록을 실행기가 다시 돌려준 결과(`replayed: true`)도 성공으로 이어 간다. 크래시 재처리에서 이미 끝난 쓰기가 이렇게 돌아온다.
- 잠금을 가진 요청 건이면 action 이 끝난 뒤 잠금을 푼다.
- 실패면 `errorClass` 로 반응을 정한다.

| errorClass | 반응 | 넘김 사유 |
| --- | --- | --- |
| `not_found` | 대상이 없는 것과 남의 것을 가리지 않고 찾을 수 없다고 답한다. 그 값을 버리고 4단계에서 [남은 단계로 다시 얻는다](CLE-SOP-TURN-VALID.md#값-획득-4단계) | 못 채운 필수 값을 되물을 수 없거나 되묻기 한도에 닿으면 `validation_failed` |
| `invalid_input` | `not_found` 와 같이 값을 버리고 다시 얻는다. 외부 호출 전에 걸린 것이라 부수효과가 없다 | `not_found` 와 같다 |
| `rejected` | 절차의 `failure.onBusiness` 에 정한 대체 절차로 이동한다. 이 이동은 관문을 지나고 다음 절차 연결이 아니면 재진입으로 센다 | 대체 절차가 없으면 `unavailable` |
| `auth` | 다시 부르지 않는다. 연결의 재인증이나 권한 설정이 필요해서 고객이 풀 수 없다 | `tool_failed` |
| `unavailable` | 절차의 `failure.retries`(기본 0)만큼 같은 실행 키로 다시 부른다. 실행기가 `retryAfterMs` 를 주면 그 시간이 지난 뒤 부른다. 다시 부르기는 재실행 이동으로 센다 | 재시도 뒤에도 실패하면 `tool_failed` |
| `unknown_outcome` | 같은 action 을 다시 부르지 않는다. 결과 확인 조회가 있으면 불러 결과를 확인한다 | 확인하지 못하면 `tool_failed` |
| `output_mismatch` | 다시 부르지 않는다. 계약과 실제 응답이 어긋난 것이라 절차집이나 연결을 고쳐야 한다 | `tool_failed` |

- 이 반응표는 절차 action 의 결과에만 쓴다. 응답 작성 직전에 부르는 안내 문서 검색이 실패하면 [안내 문서 검색](CLE-SOP-TURN-LLM-REPLY.md#안내-문서-검색)대로 결과 없이 작성한다.
- `unknown_outcome` 은 쓰기 호출이 본 호출 뒤에 시한을 넘긴 경우, 워크플로우 바인딩의 자식 실행이 시작된 뒤 성공하지 못한 경우, 같은 실행 키의 호출이 이미 시작됐거나 결과를 모르는 경우(`SOP_TOOL_ALREADY_STARTED`)에 온다.
- 실행되지 않은 것으로 기록된 실행 키는 실행기가 같은 키로 다시 보낸다. 그래서 `unavailable` 재시도는 같은 키를 쓴다.
- 도구 실패가 넘김을 만들면 넘김 결과의 `detail` 에 실행기 결과의 `errorClass` 와 `code`(`SOP_TOOL_*`)를 함께 싣는다. 실행기가 준 그 밖의 사실(`sourceCode` 등)도 싣는다. 제공자가 준 에러 원문은 싣지 않는다.
- 값 획득 조회의 실패로 [답할 수 없는 값](CLE-SOP-TURN-VALID.md#답할-수-없는-값)이 남아 넘기면(`unanswerable`) `errorClass` 와 `code` 만 싣는다. 나머지 필드로는 없는 대상인지 남의 대상인지 갈릴 수 있어서다([없는 것과 남의 것을 같은 답으로 한다](CLE-SOP-TURN-VALID-ACCESS.md#없는-것과-남의-것을-같은-답으로-한다)).
- 넘긴 신호가 중단되면(지금은 시한 초과뿐이다) 결과를 기다리지 않는다. 분류는 실행기가 정한다([시한과 취소](CLE-SOP-TOOL-CALL.md#시한과-취소)). 주 호출을 보낸 쓰기 호출은 결과를 모르는 호출로 남는다.

### 결과 확인 조회

결과 확인 조회는 쓰기 action 의 결과를 읽기 도구로 확인하는 방법이다. 절차집이 action 마다 `outcomeCheck { toolId, params, succeeded, outputs }` 로 적는다([절차집 — 정의 형식](CLE-SOP-BOOK-SCHEMA.md)).

- `unknown_outcome` 을 받으면 `toolId` 의 읽기 도구를 실행기로 부른다. 보통 읽기 호출과 같고 실행 키를 넣지 않는다. `params` 는 조회 단계의 입력과 같은 규칙으로 채운다([값 출처와 검증](CLE-SOP-TURN-VALID.md)).
- `succeeded` 조건식이 조회 출력(`output.<필드>`)으로 참이면 성공으로 이어 간다. 절차의 출력 매핑 대신 `outcomeCheck.outputs` 의 값을 `previous-output` 출처로 넣는다.
- `succeeded` 가 거짓이거나 판정할 수 없으면, 또는 조회가 실패하면 `tool_failed` 로 넘긴다.
- 확인해도 그 실행 키를 다시 부르지 않는다. 호출 기록의 그 키는 결과 모름 상태로 남아 같은 키로 부르면 다시 `SOP_TOOL_ALREADY_STARTED` 가 온다.
- `outcomeCheck` 가 없으면 `unknown_outcome` 은 바로 `tool_failed` 로 넘긴다.

## 처리 넘김

### 사유

사유는 아래 여섯으로 고정한다. 새 사유는 이 문서를 고쳐 더한다. Switch 노드가 사유로 나눠 받으므로 사유 이름을 바꾸지 않는다.

| 사유 | 뜻 | 생기는 조건 |
| --- | --- | --- |
| `customer_request` | 고객이 절차 밖 처리를 원한다 | 개념 분류가 사람 상담 요청(`HUMAN`)을 골랐다 |
| `unavailable` | 절차를 실행할 조건이 맞지 않는다 | 조건이 맞지 않는 절차를 골랐는데 대안이 없다. 절차에 들어간 뒤 [되묻기 직전](CLE-SOP-TURN-CASE-SELECT.md#되묻기-직전에-조건을-판정한다)이나 action 직전에 판정한 조건이 맞지 않는데 대안이 없다. principal 이 없어 쓸 수 없는 절차를 골랐는데 대안이 없다. 업무 거절(`rejected`)에 대체 절차가 없다 |
| `approval_required` | 승인이 필요한 action 이다 | 승인 대기를 켜지 않은 노드에서 고객이 승인 수준 action 의 확인 카드를 확정했다. 승인 대기를 켠 노드에서 시한 안에 결정이 없었다. 승인을 기다리는 요청 건이 있는 채로 최대 턴이나 세션 LLM 호출 한도에 닿았다([SOP 승인 요청 「결정 턴」](CLE-SOP-APPROVAL.md#결정-턴)) |
| `validation_failed` | 필요한 값을 받지 못한다 | 같은 값을 되묻기 한도만큼 물어도 받지 못했거나 [되물을 값이 하나도 없다](CLE-SOP-TURN-VALID.md#함께-묻기). `not_found` · `invalid_input` 뒤의 되묻기도 센다. 절차의 조건이 거짓이면 이 사유로 넘기지 않고 조건으로 거절한다 |
| `tool_failed` | 외부 서비스 호출이 실패한다 | `unavailable` 이 재시도 뒤에도 남았다. `auth` · `output_mismatch` 를 받았다. `unknown_outcome` 을 확인하지 못했다 |
| `limit` | 턴 한도에 닿았다 | 턴당 이동 수 · 턴당 LLM 호출 수에 닿았다. 요청 건의 재진입이 한도를 넘었다 |

- 최대 턴과 세션 LLM 호출 한도는 처리 넘김이 아니다. `max_turns` 턴 결과로 끝난다. 승인을 기다리는 요청 건이 있을 때만 위 표의 `approval_required` 로 넘긴다. 넘김이 정해진 뒤 응답 작성에서 세션 한도에 닿은 턴은 넘김 그대로다(아래 「넘김 결과」).
- LLM 제공자 에러도 처리 넘김이 아니다. `error` 턴 결과로 끝난다([LLM 연산](CLE-SOP-TURN-LLM.md)).

### 넘김 결과

| 필드 | 내용 |
| --- | --- |
| `reason` | 위 사유 하나 |
| `caseId` | 넘김을 일으킨 요청 건 |
| `cases` | 세션의 모든 요청 건. 상태 · 절차 · 실행한 action · 값과 출처 |
| `values` | 넘김을 일으킨 요청 건의 수집한 값과 출처 |
| `pendingAction` | 보류한 action. `approval_required` 면 늘 있다. 다른 사유에서는 확인 카드가 남아 있었거나 승인을 기다리고 있었을 때만 있다 |
| `detail` | 사유를 만든 사실. 도구 실패면 실행기 결과의 `errorClass` 와 `code`. 절차나 action 때문에 넘겼으면 그 절차 ID 인 `procedureId`. 되물을 값이 없어 넘겼으면 그 값의 이름 `need` 와 이유 `reason`(`unanswerable` · `no_ask_step`, [함께 묻기](CLE-SOP-TURN-VALID.md#함께-묻기)). 되묻기 한도에 닿았으면 `need` 와 물은 수 `reasks`. 승인을 기다리다 넘겼으면 기다림을 끝낸 이유 `approvalEndedBy`(`expired` · `max_turns`). `reason` 의 값은 넘김 사유마다 다르다. 그 밖에 닿은 한도 이름, 판정 값 등 |

- `detail.procedureId` 가 가리키는 절차는 넘김을 만든 일에 따라 다르다.
  - 역할이나 조건 때문에 거절했는데 내놓을 다른 절차가 없으면 거절한 절차다. [되묻기 직전](CLE-SOP-TURN-CASE-SELECT.md#되묻기-직전에-조건을-판정한다)이나 action 직전에 판정해 거절한 때도 같다. 그때 거절한 절차는 요청 건의 현재 절차다.
  - 승인이 필요하거나 action 입력을 만들지 못했거나 action 의 도구 호출이 실패했으면 그 action 의 절차다.
  - 값 획득 조회의 실패, 되묻기, 한도, 고객 요청으로 넘기면 싣지 않는다.
- 한 요청 건이 넘기면 그 턴의 진행을 멈춘다. 처음 생긴 사유 하나를 쓴다. 진행을 멈추므로 다른 사유는 생기지 않는다.
- 진행 중인 다른 요청 건은 `handed_off` 로 끝내고 `idle` 요청 건은 `done` 으로 끝낸다. 이미 끝난 요청 건은 그대로 둔다.
- 한도에 닿아 넘길 때 승인을 기다리는 요청 건이 여럿이면 가장 먼저 확정한 것이 넘김을 일으킨 요청 건이다.
- 다른 요청 건에 남은 확인 카드와 승인 대기의 보류 action 은 `cases` 의 그 요청 건에 함께 실린다. `pendingAction` 은 넘김을 일으킨 요청 건의 것 하나다.
- 넘김 결과는 담당자에게 가는 출력이다. `values` · `pendingAction` 에는 내부용 값도 싣는다.
- 잠금은 넘김 결과에 요청 건을 담은 뒤에 푼다.
- 넘김 턴의 응답은 넘긴 사실을 말한다. `limit` 이면 LLM 을 더 부르지 않고 아래 고정 안내를 쓴다. 응답을 작성하다 턴당 LLM 호출 한도에 닿아 `limit` 으로 넘긴 턴도 같다.
- 다른 사유로 넘긴 턴이 응답을 작성하다 턴당 · 세션 LLM 호출 한도에 닿으면 사유와 넘김 결과를 바꾸지 않고 아래 고정 안내로 답한다. 응답 작성에서 닿은 한도는 새 사유가 되지 않는다. 어느 턴이 `limit` 으로 넘어가는지는 [한도 · 체크포인트 · 모듈 경계 「응답 작성에서 LLM 호출 한도에 닿은 턴」](CLE-SOP-TURN-RESIL.md#응답-작성에서-llm-호출-한도에-닿은-턴)에 있다.
- 승인을 기다리다 시한이 지나 넘긴 턴은 만료의 고정 안내로 답한다([SOP 승인 요청 「고객에게 보이는 것」](CLE-SOP-APPROVAL.md#고객에게-보이는-것)).
- 승인을 기다리는 요청 건이 있어 최대 턴이나 세션 LLM 호출 한도에서 넘긴 턴에는 아래 고정 안내를 싣는다. 그 턴에 작성한 응답이 있으면 그 뒤에 붙인다([SOP 승인 요청 「턴 번호와 한도」](CLE-SOP-APPROVAL.md#턴-번호와-한도)).

| `limit` 넘김의 고정 안내 |
| --- |
| 이 상담은 담당자가 이어서 도와드리겠습니다. 잠시만 기다려 주세요. |

- 이 안내는 고객에게 보내는 고정 문구라 합쇼체로 쓴다([문체: 다국어와 화면 문구 「규칙」 7](../CLE-UI/CLE-UI-I18N.md#규칙)). 1단계에서는 한국어만 둔다([응답 작성과 안내 문서 검색 「응답 작성」](CLE-SOP-TURN-LLM-REPLY.md#응답-작성)).
- 노드가 넘김 결과를 `handoff` 포트 출력으로 바꾸는 규칙은 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)가 정한다. `detail` 의 `code` 를 담당자가 읽는 방법은 [출력과 절차 추적 「처리 넘김 출력」](../CLE-NODE-AI/CLE-NODE-SOP-OUTPUT.md#처리-넘김-출력)에 있다.

## 하위 문서

| 문서 | 다루는 것 | 자세히 적는 요구사항 |
| --- | --- | --- |
| 이 문서 | 자동화 수준, 승인 수준, 실행기 입력, 결과 검증과 결과 확인 조회, 처리 넘김 | 수준 정하기, 승인 수준의 넘김, 도구 에러 분류별 반응, 처리 넘김 사유와 넘김 결과 |
| [확인 카드](CLE-SOP-TURN-HITL-CARD.md) | 카드 내용, 고른 행 표시, 보류 action, 카드 응답, 취소 | 확정 전 실행 금지, 카드에 싣는 값, 카드 응답 대조, 취소 |

요구사항 번호는 [SOP 턴 처리 「하위 문서」](CLE-SOP-TURN.md#하위-문서)에 있다.

## 구현 위치

- `codebase/backend/src/modules/sop/runner/sop-action.ts` `automationStage`(자동화 수준과 승인 수준) · `executeStage`(실행기 입력, 결과 검증, 결과 확인 조회, 도구 에러 분류별 반응)
- `codebase/backend/src/modules/sop/runner/sop-reply.ts` `SOP_LIMIT_HANDOFF_TEXT`(`limit` 넘김의 고정 안내)
- `codebase/backend/src/modules/sop/runner/sop-turn-runtime.ts` `SopHandoffSignal`(처리 넘김 사유와 `detail`) · `SopTurnRuntime.callTool`(실행 키를 실은 실행기 호출)
- `codebase/backend/src/modules/sop/runner/sop-run-turn.ts` `runTurn`(넘김 결과 만들기, 다른 요청 건 끝내기, 넘김 턴의 응답)
- `codebase/backend/src/modules/sop/runner/sop-runner.types.ts` `SopAutomationLevel` · `SopHandoffReason` · `SopHandoffResult`

승인 대기와 결정 턴의 구현 위치는 [SOP 승인 요청 「구현 위치」](CLE-SOP-APPROVAL.md#구현-위치)에 있다. 넘김 결과를 `handoff` 포트 출력으로 바꾸는 구현 위치는 [출력과 절차 추적 「구현 위치」](../CLE-NODE-AI/CLE-NODE-SOP-OUTPUT.md#구현-위치)에 있다.

## Rationale

### 승인 수준은 고객 확인 뒤에 넘긴다

결정일: 2026-12-03

승인 수준 action 도 먼저 고객 확인 카드를 거친다. 고객이 확정한 뒤에 보류 action 을 실어 `approval_required` 로 넘긴다.

- 담당자가 받는 요청은 고객이 동의한 내용이어야 한다. 확인 없이 넘기면 담당자가 LLM 이 분류한 사유처럼 고객이 확인하지 않은 값으로 승인할 수 있다.
- 생성 · 수정 · 삭제는 최소 확인이라는 규칙이 승인 수준에서도 그대로 성립한다.
- 기각: 승인 수준이면 확인 없이 바로 넘기는 안. 위 첫째 이유로 받지 않는다.
- 기각: agent-demo(`AGE-HITL`)처럼 담당자 승인 뒤 runner 가 실행하는 안. clemvion 에는 승인 큐도 승인 결과를 같은 대화로 되돌리는 경로도 없다. 3단계에서 다시 본다.
- 2026-12-26: 3단계에서 승인 요청과 결정 턴을 두기로 하면서 바로 위 안을 노드 설정으로 채택했다. 기본은 이 결정대로 넘기기이고 고객 확정이 먼저인 순서도 그대로다([SOP 승인 요청 「기본은 넘기기로 둔다」](CLE-SOP-APPROVAL.md#기본은-넘기기로-둔다)).

### 실행기 에러 분류마다 반응을 정한다

결정일: 2026-12-03

agent-demo(`AGE-VALIDATION`)의 세 갈래(`transient` · `business` · `schema`)를 실행기의 일곱 분류에 맞춰 다시 나눴다.

- `not_found` · `invalid_input` 은 고객이 준 값이 원인인 경우가 많아 남은 단계로 채워 보고 못 채우면 다시 묻는다. 고객이 고칠 수 있는 일을 바로 넘기지 않는다.
- `rejected` 는 agent-demo 의 업무 에러다. 절차집이 정한 대체 절차가 있으면 따르고 없으면 실행 조건이 맞지 않는 것과 같아 `unavailable` 로 넘긴다.
- `auth` · `output_mismatch` 는 연결이나 절차집을 고쳐야 한다. 다시 불러도 결과가 같다.
- `unknown_outcome` 은 다시 부르면 반품이 두 건 접수될 수 있다. 확인할 수 없으면 사람이 확인하도록 넘긴다.
- 기각: 모든 실패를 `tool_failed` 로 넘기는 안. 고객이 고칠 수 있는 값 문제까지 대화가 끊긴다.

### 결과 확인으로 성공을 확인해도 같은 키를 다시 부르지 않는다

결정일: 2026-12-03

결과 확인 조회가 성공을 확인하면 그 출력으로 이어 간다. 실행 키를 다시 부르거나 [호출 기록](CLE-SOP-TOOL-CALL.md#호출-기록-sop_tool_call)을 성공으로 고치지 않는다.

- 호출 기록은 실행기만 고친다. runner 가 읽기 조회로 쓰기 결과를 판정해 호출 기록을 바꾸면 실행기의 중복 방지 근거가 runner 의 판정에 기대게 된다.
- 같은 키로 다시 부르면 실행기가 `SOP_TOOL_ALREADY_STARTED` 로 답하므로 다시 부르는 길에서 얻을 것이 없다.
- 기각: 확인한 뒤 같은 키로 다시 불러 `replayed` 결과를 받는 안. 호출 기록이 결과 모름 상태라 `replayed` 가 오지 않는다.

### 확인 카드를 하위 문서로 나눈다

결정일: 2026-12-24

- 본문이 19,942자로 한도(20,000자)에 닿아 「확인 카드」 절을 [확인 카드](CLE-SOP-TURN-HITL-CARD.md)로 옮겼다(NERV Task `CLE-T-S56K6B`). 옮긴 절의 결정 근거도 함께 옮기고 결정일은 그대로 두었다.
- 다른 문서나 코드 주석이 가리키는 제목은 요약과 링크로 남겼다.
- 기각: 중복 서술만 걷어내는 안. 걷어낼 중복이 적어 다음 개정에서 다시 한도에 닿는다.
