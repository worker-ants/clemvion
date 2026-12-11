---
id: "CLE-SOP-TURN-HITL"
title: "SOP 턴 처리 — 확인 · 실행 · 처리 넘김"
type: "design"
version: 1
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-TURN"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-TURN"]
area: "CLE-SOP"
content_hash: "20ad2761c4aea13e9923824c53f4d32b8ad958163dc6d3f0e109f95c997363f3"
read_as: "approved_fallback"
task: "CLE-T-1P8H31"
source_paths: []
mirror_sha256: "afb0b71f0edeb2be0779da285a9522ace84ce5c0bb06637c9c687fbad8ef705c"
etag: "sha256-c10cdf327c8209fdc70f451c6c1fd8481ef737ab041d7bfb95637575048e5102"
---
## 개요

이 문서는 [SOP 턴 처리](CLE-SOP-TURN.md)의 하위 문서다. runner 루프의 5 · 6 · 7단계를 정한다. 자동화 수준, 확인 카드와 카드 응답, 승인 수준, 실행과 결과 검증, 도구 에러 분류별 반응, 처리 넘김 사유와 넘김 결과가 여기 있다. 이 문서가 맡는 요구사항은 부모 문서의 「하위 문서」 절에 있다.

처리 넘김 사유 목록과 사유마다 생기는 조건은 이 문서가 정본이다. 노드 출력의 표기와 `handoff` 포트 모양은 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)가 정한다. 도구 에러 분류(`errorClass`)의 판정 기준과 실행기 입력 · 결과의 모양은 [SOP 도구 실행기](CLE-SOP-TOOL.md)가 정하고 이 문서는 분류별 반응만 정한다.

## 자동화 수준 (5단계)

| 수준 | 코드 | 실행 전에 |
| --- | --- | --- |
| 자동 | `auto` | 바로 실행한다 |
| 확인 | `confirm` | 고객이 확인 카드를 확정해야 실행한다 |
| 승인 | `approve` | 고객이 확정해도 실행하지 않고 처리를 넘긴다 |

- 절차집이 절차마다 `automation` 으로 수준을 적는다([절차집 — 정의 형식](CLE-SOP-BOOK-SCHEMA.md)).
- action 이 생성 · 수정 · 삭제이면 절차 정의가 자동이어도 확인으로 다룬다. 승인 검증이 이 정의를 걸러 내는지와 관계없이 runner 가 다시 강제한다. 그래서 자동 수준으로 실행되는 action 은 읽기뿐이다.
- 수준 올림 조건(`escalateTo { level, when, reason }`)을 수집한 값으로 판정한다. 조건식 평가기는 구조 조건과 같은 것을 쓰고 변수 규칙은 [조건식 변수](CLE-SOP-TURN-CASE.md#조건식-변수)를 따른다. 참이면 수준을 올린다. 값이 없어 판정할 수 없어도 올린다. 모르는 채로 낮은 수준에서 실행하지 않는다.
- 수준은 올리기만 하고 내리지 않는다.
- 정한 수준과 올린 이유는 확인 카드와 넘김 결과에 남는다.
- 확인 이상이면 카드를 만들기 직전에 의미 검증을 한다([값 출처와 검증](CLE-SOP-TURN-VALID.md)).

## 확인 카드

### 내용

| 항목 | 내용 |
| --- | --- |
| 요청 건 · 절차 | 무엇을 처리하는지 |
| action | 도구 계약 이름과 종류(생성 · 수정 · 삭제) |
| 값 | action 에 넣을 값과 출처. `llm-composed` · `user-classified` 값은 빠짐없이 넣고 AI 가 만든 값으로 표시한다. 의미 검증에서 떨어진 글은 「확인 필요」로 표시한다 |
| 요약 | 응답 작성 모델이 쓴 짧은 요약 |
| 수준과 이유 | 확인인지 승인인지, 올렸으면 그 이유 |
| 키 | 요청 건 ID(`caseId`) · 보류 action ID(`actionId`) · 승인 버전(`version`) |

- 요약을 쓰는 LLM 호출이 실패하면 코드가 만든 항목 줄로 카드를 만든다. 카드에 요약이 없다는 표시를 붙인다. 제공자 에러로 턴을 끝내는 규칙([LLM 연산](CLE-SOP-TURN-LLM.md))의 예외는 이 호출 하나뿐이다.
- 노드는 카드를 확인 카드 대기로 내보낸다. 대기 유형은 [인터랙션 타입 레지스트리](../CLE-IX/CLE-IX-TYPES.md)에 올린다. 화면과 채널별 표시는 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)가 정한다.

### 보류 action

카드를 만들 때 보류 action(`pendingAction`)을 요청 건에 남긴다.

| 필드 | 내용 |
| --- | --- |
| `id` | 보류 action ID. runner 가 만들고 형식은 요청 건 ID 와 같은 16자 이하 ASCII 다([ID 형식](CLE-SOP-TURN-CASE.md#id-형식)). 요청 건 안에서 유일하고 재처리해도 바뀌지 않는다. 카드와 카드 응답에서는 `actionId` 라는 이름으로 나간다 |
| `toolContractId` | 부를 도구 계약 |
| `params` | 값 · 출처 · 표시 이름 |
| `level` · `raisedBy` | 정한 수준과 올린 이유 |
| `version` | 카드를 만든 승인 버전 |
| `checks` | 의미 검증 · 의도 부합 검증 결과 |
| `summary` | 카드 요약. 실패했으면 없음 표시 |

- 보류 action ID 는 쓰기(생성 · 수정 · 삭제) action 의 실행 키에 `pendingActionId` 로 들어간다. 실행 키 규칙은 [한도 · 체크포인트 · 모듈 경계](CLE-SOP-TURN-RESIL.md#실행-키)에 있다.
- 실행에는 보류 action 에 남긴 값을 그대로 쓴다. 카드를 보여 준 뒤 값을 다시 획득하지 않는다. 고객이 본 값과 실행한 값이 같아야 한다.

### 카드 응답

| 응답 | 처리 |
| --- | --- |
| 확정(`confirm`) | 실행 직전에 규칙 계층을 다시 판정하고 6단계로 간다. 승인 수준이면 실행하지 않고 처리를 넘긴다 |
| 취소(`cancel`) | 실행하지 않고 요청 건을 `cancelled` 로 끝낸다 |
| 수정(`modify`) | 고객이 고친 값을 `user` 출처로 넣고 4단계부터 다시 돌아 새 카드를 만든다 |

- 카드 응답의 `formData` 는 `{ decision, caseId, actionId, version, changes? }` 다. `decision` 은 위 표의 `confirm` · `cancel` · `modify` 가운데 하나이고 `changes` 는 수정일 때 고친 값이다. 노드가 이 값을 턴 입력으로 넘기는 모양은 [턴 함수](CLE-SOP-TURN-RESIL.md#턴-함수)에 있다.
- `actionId` 는 카드에 실은 `actionId` 이고 보류 action 의 `id` 다. 실행 키의 `pendingActionId` 와 같은 값이다. 이름만 다르고 카드와 카드 응답에서는 늘 `actionId` 로 나간다.
- 응답은 이 구조화된 응답으로만 받는다. 「네, 진행해 주세요」 같은 텍스트는 확정이 아니다. 텍스트가 오면 보통 턴으로 처리하고 카드는 그대로 둔다. 그 턴의 응답에서 카드를 다시 보여 준다.
- 응답의 `caseId` · `actionId` · `version` 가운데 하나라도 지금 보류 중인 요청 건 ID · 보류 action 의 `id` · 보류 action 의 `version` 과 다르면 그 응답으로 실행하지 않는다. 지금 카드를 다시 보여 준다. 버전 이행으로 카드를 다시 만든 뒤 옛 카드의 응답이 온 경우가 여기다.
- 수정한 값이 엄격한 참조값이면 참조값 확인을 다시 거친다. 수정으로 수준 올림 조건이 참이 되면 수준을 다시 정한다.
- 기다리는 종류가 아닌 응답(선택지를 기다리는데 카드 응답이 옴)은 적용하지 않는다.

### 취소는 완료가 아니다

- 취소하면 실행하지 않고 요청 건을 끝낸다. 응답 작성 재료에는 「취소」로 싣는다. 「접수가 완료되었습니다」 같은 문장이 나오지 않게 한다.
- `done` 도 실행했다는 뜻이 아니다. 응답은 실행 여부를 요청 건의 action 결과로만 말한다.
- 노드의 `completed` 는 모든 요청 건이 끝났다는 뜻이다. 취소한 요청 건도 끝난 요청 건이다. 다음 노드는 요청 건 상태로 실행 · 취소를 가른다.

## 승인 수준

clemvion 에는 승인 큐가 없다. 승인 수준 action 은 실행하지 않는다.

1. 먼저 확인 카드를 보여 준다. 카드에는 승인이 필요하다는 것과 그 이유를 싣는다.
2. 고객이 확정하면 의도 부합 검증을 한다. 결과와 관계없이 보류 action 을 실어 `approval_required` 로 처리를 넘긴다. 검증 결과는 보류 action 의 `checks` 에 들어간다.
3. 고객이 취소하면 요청 건은 `cancelled` 다. 처리를 넘기지 않는다.

- 넘김 턴의 응답은 승인이 필요해 담당자에게 넘겼다고만 말한다. 완료로 쓰지 않는다.
- 담당자의 승인 결과를 같은 대화로 되돌리는 방식은 3단계에서 정한다([범위 밖](CLE-SOP.md#범위-밖)).

## 실행 (6단계)

- 확정받은 action 과 자동 수준의 읽기 action 을 [SOP 도구 실행기](CLE-SOP-TOOL.md)로 부른다.
- action 은 `returns: guides` 계약을 부르지 않는다. 안내 문서는 절차의 `guides.search` 로만 찾는다([안내 문서 검색](CLE-SOP-TURN-LLM.md#안내-문서-검색)). 그런 action 은 [승인 검증](CLE-SOP-BOOK-CHECK.md)이 막는다.
- 실행기 입력은 아래와 같다. 모양은 실행기 문서가 정한다.

| 입력 | runner 가 넣는 값 |
| --- | --- |
| `workspaceId` | 턴 맥락의 워크스페이스 |
| `bookVersionId` | 그 턴의 승인 버전 |
| `contractId` | action 의 도구 계약 |
| `args` | 값과 출처. 확인을 거친 action 이면 보류 action 의 `params` 그대로 |
| `principal` | 턴 맥락의 principal. 없으면 null |
| `connections` | 턴 맥락의 연결 맵 |
| `dryRun` | 턴 맥락의 값 그대로 |
| `signal` | 도구 호출 시한 신호. 엔진이 턴 맥락에 취소 신호를 넘기는 경우(지금은 넘기는 쪽이 없다)에는 그 신호와 묶는다 |
| `actionKey` | 쓰기(생성 · 수정 · 삭제) action 에만. 구성은 [실행 키](CLE-SOP-TURN-RESIL.md#실행-키) |
| `targetKey` | 쓰기 action 에만. action 의 `idempotencyKey` 에 적힌 값들을 적힌 순서대로 |
| `nodeExecutionId` · `workflowId` · `nodeId` | 턴 맥락의 값 |

- 실행기는 [연동 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)으로 실제 외부 서비스를 부른다. dry-run 에서 쓰기 operation 을 모의 응답으로 대신하는 판정도 그 층이 한다. runner 는 턴 맥락의 `dryRun` 을 그대로 넘기기만 한다.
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
| `not_found` | 대상이 없는 것과 남의 것을 가리지 않고 찾을 수 없다고 답한다. 그 값을 버리고 다시 묻는다 | 되묻기 한도에서 `validation_failed` |
| `invalid_input` | 문제가 된 값을 버리고 다시 묻는다. 외부 호출 전에 걸린 것이라 부수효과가 없다 | 되묻기 한도에서 `validation_failed` |
| `rejected` | 절차의 `failure.onBusiness` 에 정한 대체 절차로 이동한다. 이 이동은 관문을 지나고 다음 절차 연결이 아니면 재진입으로 센다 | 대체 절차가 없으면 `unavailable` |
| `auth` | 다시 부르지 않는다. 연결의 재인증이나 권한 설정이 필요해서 고객이 풀 수 없다 | `tool_failed` |
| `unavailable` | 절차의 `failure.retries`(기본 0)만큼 같은 실행 키로 다시 부른다. 실행기가 `retryAfterMs` 를 주면 그 시간이 지난 뒤 부른다. 다시 부르기는 재실행 이동으로 센다 | 재시도 뒤에도 실패하면 `tool_failed` |
| `unknown_outcome` | 같은 action 을 다시 부르지 않는다. 결과 확인 조회가 있으면 불러 결과를 확인한다 | 확인하지 못하면 `tool_failed` |
| `output_mismatch` | 다시 부르지 않는다. 계약과 실제 응답이 어긋난 것이라 절차집이나 연결을 고쳐야 한다 | `tool_failed` |

- 이 반응표는 절차 action 의 결과에만 쓴다. 응답 작성 직전에 부르는 안내 문서 검색이 실패하면 [안내 문서 검색](CLE-SOP-TURN-LLM.md#안내-문서-검색)대로 결과 없이 작성한다.
- `unknown_outcome` 은 쓰기 호출이 본 호출 뒤에 시한을 넘긴 경우와 같은 실행 키의 호출이 이미 시작됐거나 결과를 모르는 경우(`SOP_TOOL_ALREADY_STARTED`)에 온다.
- 실행되지 않은 것으로 기록된 실행 키는 실행기가 같은 키로 다시 보낸다. 그래서 `unavailable` 재시도는 같은 키를 쓴다.
- 도구 실패가 넘김을 만들면 넘김 결과의 `detail` 에 실행기 결과의 `errorClass` 와 `code`(`SOP_TOOL_*`)를 함께 싣는다. 실행기가 준 그 밖의 사실도 싣는다. 제공자가 준 에러 원문은 싣지 않는다.
- 넘긴 신호가 중단되면(지금은 시한 초과뿐이다) 결과를 기다리지 않는다. 분류는 실행기가 정한다([시한과 취소](CLE-SOP-TOOL-CALL.md#시한과-취소)). 주 호출을 보낸 쓰기 호출은 결과를 모르는 호출로 남는다.

### 결과 확인 조회

결과 확인 조회는 쓰기 action 의 결과를 읽기 도구로 확인하는 방법이다. 절차집이 action 마다 `outcomeCheck { toolId, params, succeeded, outputs }` 로 적는다([절차집 — 정의 형식](CLE-SOP-BOOK-SCHEMA.md)).

- `unknown_outcome` 을 받으면 `toolId` 의 읽기 도구를 실행기로 부른다. 보통 읽기 호출과 같고 실행 키를 넣지 않는다. `params` 는 조회 단계의 입력과 같은 규칙으로 채운다([값 출처와 검증](CLE-SOP-TURN-VALID.md)).
- `succeeded` 조건식이 조회 출력(`output.<필드>`)으로 참이면 성공으로 이어 간다. 절차의 출력 매핑 대신 `outcomeCheck.outputs` 의 값을 `previous-output` 출처로 넣는다.
- `succeeded` 가 거짓이거나 판정할 수 없으면, 또는 조회가 실패하면 `tool_failed` 로 넘긴다.
- 확인해도 그 실행 키를 다시 부르지 않는다. 실행기 장부의 그 키는 결과를 모르는 상태로 남아 같은 키로 부르면 다시 `SOP_TOOL_ALREADY_STARTED` 가 온다.
- `outcomeCheck` 가 없으면 `unknown_outcome` 은 바로 `tool_failed` 로 넘긴다.

## 처리 넘김

### 사유

사유는 아래 여섯으로 고정한다. 새 사유는 이 문서를 고쳐 더한다. Switch 노드가 사유로 나눠 받으므로 사유 이름을 바꾸지 않는다.

| 사유 | 뜻 | 생기는 조건 |
| --- | --- | --- |
| `customer_request` | 고객이 절차 밖 처리를 원한다 | 개념 분류가 사람 상담 요청(`HUMAN`)을 골랐다 |
| `unavailable` | 절차를 실행할 조건이 맞지 않는다 | 조건이 맞지 않는 절차를 골랐는데 대안이 없다. principal 이 없어 쓸 수 없는 절차를 골랐는데 대안이 없다. 업무 거절(`rejected`)에 대체 절차가 없다 |
| `approval_required` | 승인이 필요한 action 이다 | 승인 수준 action 의 확인 카드를 고객이 확정했다 |
| `validation_failed` | 필요한 값을 받지 못한다 | 같은 값을 되묻기 한도만큼 물어도 받지 못했다. `not_found` · `invalid_input` 뒤의 되묻기도 센다 |
| `tool_failed` | 외부 서비스 호출이 실패한다 | `unavailable` 이 재시도 뒤에도 남았다. `auth` · `output_mismatch` 를 받았다. `unknown_outcome` 을 확인하지 못했다 |
| `limit` | 턴 한도에 닿았다 | 턴당 이동 수 · 턴당 LLM 호출 수에 닿았다. 요청 건의 재진입이 한도를 넘었다 |

- 최대 턴과 세션 LLM 호출 한도는 처리 넘김이 아니다. `max_turns` 턴 결과로 끝난다.
- LLM 제공자 에러도 처리 넘김이 아니다. `error` 턴 결과로 끝난다([LLM 연산](CLE-SOP-TURN-LLM.md)).

### 넘김 결과

| 필드 | 내용 |
| --- | --- |
| `reason` | 위 사유 하나 |
| `caseId` | 넘김을 일으킨 요청 건 |
| `cases` | 세션의 모든 요청 건. 상태 · 절차 · 실행한 action · 값과 출처 |
| `values` | 넘김을 일으킨 요청 건의 수집한 값과 출처 |
| `pendingAction` | 보류한 action. `approval_required` 면 늘 있다. 다른 사유에서는 확인 카드가 남아 있었을 때만 있다 |
| `detail` | 사유를 만든 사실. 도구 실패면 실행기 결과의 `errorClass` 와 `code`. 그 밖에 닿은 한도 이름, 거절한 절차와 판정 값 등 |

- 한 요청 건이 넘기면 그 턴의 진행을 멈춘다. 처음 생긴 사유 하나를 쓴다. 진행을 멈추므로 다른 사유는 생기지 않는다.
- 진행 중인 다른 요청 건은 `handed_off` 로 끝내고 `idle` 요청 건은 `done` 으로 끝낸다. 이미 끝난 요청 건은 그대로 둔다.
- 다른 요청 건에 남은 확인 카드의 보류 action 은 `cases` 의 그 요청 건에 함께 실린다. `pendingAction` 은 넘김을 일으킨 요청 건의 것 하나다.
- 잠금은 넘김 결과에 요청 건을 담은 뒤에 푼다.
- 넘김 턴의 응답은 넘긴 사실을 말한다. `limit` 이면 LLM 을 더 부르지 않고 고정 안내를 쓴다([문체: 다국어와 화면 문구 「규칙」 7](../CLE-UI/CLE-UI-I18N.md#규칙)).
- 노드가 넘김 결과를 `handoff` 포트 출력으로 바꾸는 규칙은 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)가 정한다. `detail` 의 `code` 를 담당자가 읽는 방법은 [출력과 절차 추적 「처리 넘김 출력」](../CLE-NODE-AI/CLE-NODE-SOP-OUTPUT.md#처리-넘김-출력)에 있다.

## Rationale

### 승인 수준은 고객 확인 뒤에 넘긴다

결정일: 2026-12-03

승인 수준 action 도 먼저 고객 확인 카드를 거친다. 고객이 확정한 뒤에 보류 action 을 실어 `approval_required` 로 넘긴다.

- 담당자가 받는 요청은 고객이 동의한 내용이어야 한다. 확인 없이 넘기면 담당자가 LLM 이 분류한 사유처럼 고객이 확인하지 않은 값으로 승인할 수 있다.
- 생성 · 수정 · 삭제는 최소 확인이라는 규칙이 승인 수준에서도 그대로 성립한다.
- 기각: 승인 수준이면 확인 없이 바로 넘기는 안. 위 첫째 이유로 받지 않는다.
- 기각: agent-demo(`AGE-HITL`)처럼 담당자 승인 뒤 runner 가 실행하는 안. clemvion 에는 승인 큐도 승인 결과를 같은 대화로 되돌리는 경로도 없다. 3단계에서 다시 본다.

### 텍스트 응답은 확정으로 받지 않는다

결정일: 2026-12-03

- 「네」는 여러 카드나 여러 질문 가운데 어느 것에 대한 답인지 모호하다. 요청 건 ID 와 보류 action ID 가 붙은 응답만 어느 action 을 확정했는지 보장한다.
- 상태를 바꾸는 실행의 근거를 LLM 의 해석에 맡기지 않는다.
- 기각: 텍스트를 판정 연산으로 확정 · 취소로 분류하는 안. 오판 한 번이 확인 없는 실행이 된다.

### 실행기 에러 분류마다 반응을 정한다

결정일: 2026-12-03

agent-demo(`AGE-VALIDATION`)의 세 갈래(`transient` · `business` · `schema`)를 실행기의 일곱 분류에 맞춰 다시 나눴다.

- `not_found` · `invalid_input` 은 고객이 준 값이 원인인 경우가 많아 다시 묻는다. 고객이 고칠 수 있는 일을 바로 넘기지 않는다.
- `rejected` 는 agent-demo 의 업무 에러다. 절차집이 정한 대체 절차가 있으면 따르고 없으면 실행 조건이 맞지 않는 것과 같아 `unavailable` 로 넘긴다.
- `auth` · `output_mismatch` 는 연결이나 절차집을 고쳐야 한다. 다시 불러도 결과가 같다.
- `unknown_outcome` 은 다시 부르면 반품이 두 건 접수될 수 있다. 확인할 수 없으면 사람이 확인하도록 넘긴다.
- 기각: 모든 실패를 `tool_failed` 로 넘기는 안. 고객이 고칠 수 있는 값 문제까지 대화가 끊긴다.

### 결과 확인으로 성공을 확인해도 같은 키를 다시 부르지 않는다

결정일: 2026-12-03

결과 확인 조회가 성공을 확인하면 그 출력으로 이어 간다. 실행 키를 다시 부르거나 실행기 장부를 성공으로 고치지 않는다.

- 실행기 장부는 실행기만 고친다. runner 가 읽기 조회로 쓰기 결과를 판정해 장부를 바꾸면 실행기의 중복 방지 근거가 runner 의 판정에 기대게 된다.
- 같은 키로 다시 부르면 실행기가 `SOP_TOOL_ALREADY_STARTED` 로 답하므로 다시 부르는 길에서 얻을 것이 없다.
- 기각: 확인한 뒤 같은 키로 다시 불러 `replayed` 결과를 받는 안. 장부가 결과를 모르는 상태라 `replayed` 가 오지 않는다.
