---
id: "CLE-SOP-EVAL-TRACE"
title: "SOP 추적과 평가 — 추적 이벤트"
type: "design"
version: 6
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-EVAL"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-EVAL"]
area: "CLE-SOP"
content_hash: "c043d48e092ced8c67d1c1f75efdf2a7d58b089a8220286a910e4816ff3ac99b"
read_as: "approved_fallback"
task: "CLE-T-EGV30Q"
source_paths: []
mirror_sha256: "cd670748521ee92e4cedffd9d9f13419fd5a4d247cc346a4b4c17b8463812a87"
etag: "sha256-4e2cec77b93a85f382a33a27316b7f31a4a2e185db48fa1eb373e3699236c50f"
---
## 개요

이 문서는 [SOP 추적과 평가](CLE-SOP-EVAL.md)의 추적 이벤트를 자세히 정한다. 요구사항은 부모 문서에 있다.

이벤트 값에 쓰는 이름은 아래 문서가 정한다. 이 문서의 이벤트는 그 이름을 그대로 싣는다.

| 이름 | 정본 |
| --- | --- |
| 단계 이름과 순서, 턴 결과, LLM 연산 이름 | [SOP 턴 처리](CLE-SOP-TURN.md) |
| 안내 문서 검색을 부르는 규칙 | [SOP 턴 처리 — LLM 연산](CLE-SOP-TURN-LLM.md#안내-문서-검색) |
| 요청 건 상태, 이동 종류, 승인 버전 이행의 경우, 잠금 키 | [요청 건과 절차 진행](CLE-SOP-TURN-CASE.md) |
| 값 출처 태그 6종 | [값 출처와 검증](CLE-SOP-TURN-VALID.md#값-출처-태그) |
| 도구 결과 필드와 에러 분류 | [SOP 도구 실행기](CLE-SOP-TOOL.md#결과) |
| 출력 포트, 처리 넘김 사유, 확인 카드 응답 형식 | [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md) |

## 공통 필드

모든 이벤트는 아래 필드를 싣는다.

| 필드 | 형식 | 뜻 |
| --- | --- | --- |
| `id` | 정수 | 저장할 때 매기는 순번. 같은 실행 안에서는 이 순서가 이벤트 순서다 |
| `type` | 문자열 | 이벤트 종류 |
| `executionId` | UUID | 실행 |
| `nodeId` · `nodeExecutionId` | UUID | SOP 노드와 노드 실행. 크래시 재구동으로 노드 실행 행이 바뀌면 그 뒤 턴은 새 행의 ID 를 단다 |
| `sessionId` | UUID | 대화 ID. 노드가 첫 진입에서 만들고 체크포인트에 실어 재개 · 재시도 뒤에도 그대로 쓴다 |
| `turnIndex` | 정수 | 턴 번호(1부터). 같은 턴 `turnDebug` 항목의 `turnIndex` 와 같은 값이다 |
| `caseId` | 문자열 · null | 요청 건. 요청 건이 정해지기 전의 이벤트는 null 이다 |
| `bookId` · `bookVersion` | UUID · 정수 | 이 판단에 쓴 절차집과 승인 버전 |
| `at` | ISO 8601 | 이벤트가 생긴 시각(밀리초) |
| `data` | 객체 | 종류별 필드 |

## 이벤트 종류와 필드

「남기는 때」는 runner 단계 기준이다. id 필드는 절차집 안의 id 다(절차 `procedureId`, 개념 `conceptId`, 도구 계약 `contractId`, 문서 `docId`). 필드 이름 끝의 `[]` 는 배열이다. 값이 없는 필드는 선택적 부가 맥락이라 싣지 않는다(응답 규약 §5.5 기준 b). 표에 적은 null 은 싣는다.

| 종류 | 남기는 때 | `data` |
| --- | --- | --- |
| `turn_start` | 턴을 시작할 때 | `input`(아래 「턴 입력」), `identity`(트리거가 넘긴 값을 바꾸지 않고 싣는다. `{ userId, verified, method, source }` 와 검증 실패 때의 `reason` 이다. 회원 ID 출처(`source`)는 [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md#회원-id-출처)이 정한다. 트리거가 넘기지 않았으면 null), `principal`(runner 가 쓴 회원 ID 또는 null) |
| `version` | 턴 시작에 승인 버전이 바뀌었을 때 | `from` · `to`(승인 버전), `cases[]`(이행한 요청 건마다 `caseId` 와 해당한 경우 `rules[]`) |
| `concept` | 개념 분류 뒤 | `shortlist[]`, `narrowed`(임베딩으로 줄였으면 `{ from, to }` 후보 수), `narrowFailed`(줄이지 못한 이유 `embedding_mismatch` · `embedding_failed`), `primary`(개념 ID. null 이면 해당 없음. `HUMAN` · `END` 도 여기에 온다), `others[]`(`conceptId`, `dependsOn`), `routed`(`new_case` · `existing_case` · `pending` · `none`), `suppressed[]`(선택을 기다리던 요청 건이 맡아 새 요청 건으로 열지 않은 개념), `claimed`(선택지 · 확인 카드의 답으로 쓰였는가) |
| `candidates` | 후보 절차를 고른 뒤 | `items[]`(`procedureId`, `origin`(`concept` · `next`), `path[]`(따라간 개념 · 절차 id), `filtered`(걸러진 이유. 남았으면 없음)), `conditionFalse[]`(`procedureId`, `reason`), `selected`, `method`(`single` · `classify` · `resolved` · `ask_user` · `declined` · `none`) |
| `declined` | 절차를 이유와 함께 거절할 때 | `procedureId`, `reason`, `alternatives[]` |
| `choice` | 선택지를 내거나 답을 받을 때 | `state`(`offered` · `chosen` · `unmatched`), `options[]`, `excluded[]`(조건으로 뺀 후보), `procedureId`, `via`(`choice` 입력 · `message` 분류) |
| `transition` | 절차를 옮길 때 | `kind`(`entry` · `forward` · `retry` · `reentry`), `from`, `to`, `counted`(재진입 수에 넣었는가) |
| `knowledge` | 안내 문서를 넣거나 안내 문서 검색을 불렀을 때 | `mode`(`inject` · `search`), `docIds[]`(`inject` 로 넣은 문서). `search` 의 필드는 아래 「안내 문서 검색」 |
| `acquire` | 값 하나를 받았거나 받지 못했을 때 | `field`, `resolver`, `ok`, `source`(값 출처 태그 6종 가운데 하나), `value`, `reason`, `offered[]`(보여 준 후보 값) |
| `validation` | 검증 한 층을 지날 때 | `layer`(`schema` · `rule` · `semantic`), `target`, `ok`, `reason` |
| `automation` | 자동화 수준을 정할 때 | `procedureId`, `level`(`auto` · `confirm` · `approve`), `raised`(조건 때문에 수준이 올라갔는가) |
| `confirm` | 확인 카드를 만들거나 답을 받을 때 | `procedureId`, `actionId`, `version`(카드를 만든 승인 버전), `state`(`requested` · `confirmed` · `cancelled` · `modified` · `stale`) |
| `lock` | 잠금을 걸거나 기다리거나 풀 때 | `op`(`acquire` · `wait` · `release`), `key`(`{ classId, value }` 잠금 클래스 ID 와 값), `holder`(`wait` 일 때 잠금을 가진 요청 건) |
| `tool_call` | 실행기 호출이 끝났을 때 | 아래 「도구 호출」 |
| `llm` | LLM 호출이 끝났을 때 | 아래 「LLM 호출」 |
| `case` | 요청 건 상태가 바뀌거나 요청 건을 지울 때 | `status`, `prev`, `concept`(요청 건을 연 개념 ID), `waited`(대기열에서 올렸으면 `{ turns, reason }`. `reason` 은 `active_limit` · `depends_on`), `dropped`(안전망으로 지운 요청 건이면 `stated`. 이때 `status` 는 없다) |
| `handoff` | 처리를 넘기기로 했을 때 | `reason`(처리 넘김 사유), `heldActions[]`(넘김 시점에 모든 요청 건이 보류한 action. 항목마다 `caseId` · `contractId` · `args`) |
| `limit` | 한도를 넘었을 때 | `counter`, `value`, `limit` |
| `error` | 에러를 만났을 때 | `scope`(`llm` · `runner` · `tool`), `kind`, `message`, `retryable` |
| `reply` | 고객에게 보낼 응답을 만든 뒤 | `text`, `placeholder`(SOP 골든셋 재생에서 기록이 없어 자리표시를 썼는가) |
| `unmatched` | 턴 끝에 고객 메시지를 받은 개념 · 절차가 없을 때 | `kind`(`concept` · `procedure`) |
| `turn_end` | 턴이 끝날 때 | `reason`(턴 결과), `timings`(아래 「턴 소요 시간」) |
| `node_end` | 노드가 끝날 때(출력 포트로 나가거나 엔진이 재개 턴 에러로 노드 실행을 `failed` 로 마감할 때) | `port`, `handoffReason`, `cases[]`(`caseId`, `status`), `turns` |

- `case.status` 는 [요청 건 상태](CLE-SOP-TURN-CASE.md#상태) 열 가지다. 진행 중 상태는 `pending` · `active` · `asking` · `awaiting_choice` · `awaiting_confirm` · `blocked_on_lock` · `idle` 이고 끝난 상태는 `done` · `cancelled` · `handed_off` 다.
- `node_end.cases[]` 는 노드 출력과 같은 상태를 싣는다. `idle` 은 `done` 으로 바뀌어 있다. 처리 넘김이면 할 일이 남은 요청 건은 `handed_off` 다. `user_ended` · `max_turns` · `error` 면 진행 중 상태가 그대로 온다.
- `version.cases[].rules[]` 는 [승인 버전 이행](CLE-SOP-TURN-CASE.md#승인-버전-이행-0단계)의 경우 표를 따른다. `revalidate`(필요 값 규격이 바뀜), `reselect`(절차가 없어지거나 진입할 수 없음), `recompute_card`(확인 카드가 남음), `rebuild_choice`(선택지가 남음)다.
- `concept.narrowFailed` 가 있으면 그 메시지는 「해당 없음」과 같은 길로 되묻는다.
- `candidates.method` 의 `resolved` 는 묻기 전에 미확정 조건을 풀어 후보가 하나만 남은 경우다. 절차 사이의 우선순위로 고르는 방법은 없다.
- `confirm` 의 `modified` 는 결정이 아니다. 고객이 값을 고치면 같은 카드의 `requested` 가 다시 온다. `stale` 은 요청 건 · 보류 action · 승인 버전이 맞지 않아 실행하지 않은 응답이다.
- 1단계는 승인 수준(`approve`)에 닿아도 대화 안에서 승인을 받지 않는다. `automation`(`approve`) 다음에 `handoff`(`approval_required`)가 온다.
- `lock.key` 는 같은 값이라도 잠금 클래스가 다르면 다른 잠금이다.
- 턴 처리의 넘김 결과에는 넘김을 일으킨 요청 건의 `pendingAction` 하나만 있고 다른 요청 건의 보류 action 은 `cases` 안에 있다. `handoff.heldActions[]` 는 둘을 모아 한 배열로 싣는다. 보류 action 이 없는 요청 건은 넣지 않는다.
- `node_end` 의 `port` · `handoffReason` 은 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)의 이름을 쓴다.
- 엔진이 재개 턴 에러로 노드 실행을 `failed` 로 마감할 때 `node_end.port` 는 `error` 다. 에러 출력의 `port` 와 같은 값이다. 엔진은 이 포트로 라우팅하지 않으므로 다음 노드로 나간 포트를 뜻하지 않는다([재개 턴 에러 마감](../CLE-EXEC/CLE-EXEC-STATE-TURNFAIL.md)).

### 턴 입력

`turn_start.input` 은 runner 입력을 그대로 옮긴다([SOP 에이전트 노드 — 실행과 확인 카드](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#턴-처리)).

| `kind` | 필드 |
| --- | --- |
| `message` | `text` |
| `confirmation` | `caseId` · `actionId` · `version` · `decision`(`confirm` · `cancel` · `modify`) · `changes` |
| `choice` | `caseId` · `procedureId` |

대화 종료 명령은 runner 를 부르지 않으므로 `turn_start` 가 없다. 노드가 `user_ended` 로 나가면서 `node_end` 만 남긴다. 이 `node_end` 의 `turnIndex` 는 끝난 턴 수 + 1 이고 `bookVersion` 은 마지막 턴이 쓴 승인 버전이다. 끝난 턴이 없어 승인 버전이 없거나 절차집 ID 가 없으면 `node_end` 를 남기지 않는다. 저장 행의 `book_id` · `book_version` 을 채울 수 없기 때문이다.

### 안내 문서 검색

`knowledge`(`mode: search`)는 runner 가 응답 작성 직전에 부른 안내 문서 검색 한 번을 남긴다. 부르는 시점과 계약을 고르는 규칙은 [SOP 턴 처리 — LLM 연산](CLE-SOP-TURN-LLM.md#안내-문서-검색)이 정한다.

| 필드 | 뜻 |
| --- | --- |
| `toolId` | 부른 계약 ID. 절차의 `guides.search` 에 적힌 계약이다 |
| `topK` | 가져올 문서 수 |
| `query` | 검색어. 고객의 마지막 메시지 원문이다 |
| `caseIds[]` | 이 검색 결과를 쓴 요청 건. 계약 ID 와 `topK` 가 같은 요청 건이 여럿이면 검색은 한 번이고 이벤트도 하나다 |
| `ok` | 검색이 성공했는가 |
| `results[]` | 결과 문서마다 `docId` 와 `score`. 검색 결과 순서다. 성공했는데 찾은 문서가 없으면 빈 배열이다 |
| `errorClass` · `code` | 실패했을 때의 에러 분류와 실행기 코드(`SOP_TOOL_*`). 이름은 [SOP 도구 실행기](CLE-SOP-TOOL.md#결과)를 따른다 |

- 공통 필드 `caseId` 는 결과를 쓴 요청 건이 하나일 때만 단다. 여럿이면 null 이고 `caseIds[]` 로 가린다.
- 검색이 실패해도 턴은 결과 없이 답하고 실패로 끝나지 않는다. 그래서 실패 기록은 이 이벤트에만 남는다.
- 안내 문서 검색은 action 이 아니다. `tool_call` 이벤트를 남기지 않고 도구 호출 지표에도 들지 않는다.
- `query` 는 `turn_start` 의 고객 메시지와 같은 규칙을 따른다.

### 도구 호출

필드는 실행기 결과([SOP 도구 실행기](CLE-SOP-TOOL.md#결과))에서 이름을 바꾸지 않고 옮긴다.

| 필드 | 뜻 |
| --- | --- |
| `callId` | 실행기 호출 ID. 다시 시도할 때마다 새로 만든다 |
| `contractId` · `service` · `operation` | 도구 계약과 주 호출의 바인딩. `service` 는 `cafe24` · `makeshop` · `http` 가운데 하나다 |
| `effect` | 계약 종류(`type`). `read` · `create` · `update` · `delete` 가운데 하나이고 `read` 가 아니면 상태 변경 호출이다 |
| `args` | 인자 이름마다 `{ value, source }` |
| `ok` · `errorClass` · `code` | 결과, 에러 분류, 실행기 코드(`SOP_TOOL_*`) |
| `attempt` | 같은 action 의 몇 번째 시도인지(1부터) |
| `durationMs` | 실행기에 들어가서 나올 때까지 걸린 시간 |
| `dryRun` | 모의 응답을 받았는가. dry-run 실행이어도 실제로 보낸 읽기 호출은 false 다 |
| `replayed` | 같은 실행 키로 성공한 기록의 출력을 돌려받았는가 |
| `owner` | `required`(소유자 도구인가), `method`(`path` · `check` · null), `result`(`matched` · `mismatched` · `no_principal` · null) |
| `calls[]` | 외부 호출 기록. `purpose` · `contractId` · `service` · `operation` · `outcome` · `status` · `code` · `durationMs`([외부 호출 기록](CLE-SOP-TOOL.md#외부-호출-기록)). `purpose` 는 소유권 확인 호출 `owner_check` 와 주 호출 `main` 둘 가운데 하나다 |
| `droppedRows` | 소유자가 달라 뺀 목록 행 수 |
| `outputFields[]` | 응답 매핑으로 얻은 출력 필드 이름. 값은 싣지 않는다 |

### LLM 호출

| 필드 | 뜻 |
| --- | --- |
| `op` | LLM 연산 이름 |
| `role` | 쓴 모델 설정. `judgment`(판단용) · `compose`(응답 작성용) |
| `promptVersion` · `promptHash` | 프롬프트 이름과 버전, 본문 해시(SHA-256 앞 12자) |
| `provider` · `model` · `params` | 프로바이더, 모델, 생성 설정(온도 · 최대 토큰 등) |
| `usage` | `input` · `output` · `thinking` 토큰 수 |
| `durationMs` | 호출 소요 시간. 재생한 호출은 0 이다 |
| `finish` | `stop` · `length` · `other` |
| `schemaViolation` | 응답이 JSON 스키마를 어겼는가 |
| `reasoningChars` | 생각 출력의 길이. 내용은 싣지 않는다 |
| `callIndex` | 같은 턴 `turnDebug` 항목의 `llmCalls` 안 위치 |
| `replayed` | SOP 골든셋 재생에서 기록을 돌려준 호출인가 |

### 턴 소요 시간

`turn_end.timings` 는 runner 가 단조 시계로 잰 값이다.

| 필드 | 뜻 |
| --- | --- |
| `totalMs` | 턴 시작부터 끝까지 |
| `stages` | 단계 이름마다 머문 시간의 합(ms). 단계 이름은 [SOP 턴 처리](CLE-SOP-TURN.md)의 runner 단계를 쓴다 |
| `llmMs` · `llmCalls` | 이 턴 LLM 호출 시간의 합과 호출 수 |
| `toolMs` · `toolCalls` | 이 턴 도구 호출 시간의 합과 호출 수 |

## id 만 담는 규칙

절차 · 개념 · 도구 계약 · 문서는 id 로만 가리킨다. 탭은 id 와 `bookVersion` 으로 그 승인 버전의 정의를 따로 읽는다. LLM 프롬프트와 응답 본문은 `turnDebug` 에만 둔다.

그 시점의 값을 싣는 예외는 아래뿐이다.

| 이벤트 | 싣는 값 |
| --- | --- |
| `turn_start` | 고객 메시지 본문, 확인 카드 응답의 결정과 고친 값 |
| `acquire` | 받거나 거부한 값과 보여 준 후보 값 |
| `tool_call` | 인자 값 |
| `handoff` | 보류한 action 의 인자 값 |
| `lock` | 잠금 키 값(예: 주문번호) |
| `knowledge` | 안내 문서 검색어(고객 메시지 원문)와 결과 문서의 점수 |
| `reply` | 고객에게 보낸 응답 |
| `error` | 에러 메시지 |

- 문자열 값은 2,000자에서 자른다. 자른 필드의 경로는 `data.truncated[]` 에 적는다. 자격 증명은 저장 전에 가린다.
- `tool_call` 의 출력 값은 싣지 않는다. 판단에 쓴 출력 값은 `acquire` 가 출처 `api` 로 싣는다.

## 저장 시점

runner 는 단계 경계에서 이벤트를 추적 포트로 낸다. 노드는 턴 동안 그 이벤트를 메모리 버퍼에 모은다. 턴 중간에는 저장하지도 발행하지도 않는다. 턴이 끝날 때 그 턴의 추적 이벤트와 `turnDebug` 항목을 한 번에 저장한다.

| 턴이 끝나는 방식 | 추적 이벤트와 `turnDebug` 저장 |
| --- | --- |
| 입력 대기에 들어감(다음 메시지 · 확인 카드 · 선택지를 기다림) | 재개 체크포인트와 같은 트랜잭션 |
| 출력 포트로 나감(`completed` · `handoff` · `user_ended` · `max_turns`) | 마지막 노드 출력과 같은 트랜잭션 |
| 재개 턴 에러(엔진이 노드 실행과 실행을 `failed` 로 마감) | 엔진이 실패한 노드 실행과 에러 출력을 저장하는 트랜잭션([재개 턴 에러 마감](../CLE-EXEC/CLE-EXEC-STATE-TURNFAIL.md#마감-순서), [출력 케이스](../CLE-NODE-AI/CLE-NODE-SOP-OUTPUT.md#출력-케이스)) |
| 실행이 먼저 종결됨(실행 중지 · 실행 시간 한도 · 안전 종료) | 턴 끝 저장이 반영되지 않는다([시간 한도와 취소](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#시간-한도와-취소)) |
| 크래시로 끊김(프로세스가 죽어 턴이 끝나지 못함) | 저장하지 않는다 |

```mermaid
sequenceDiagram
  participant R as runner
  participant N as SOP 노드와 실행 엔진
  participant DB as PostgreSQL
  participant WS as 내부 WebSocket
  R->>N: 단계마다 추적 포트로 이벤트
  N->>N: 턴 버퍼에 모음
  R-->>N: 턴 결과(state · reply · outcome · trace)
  N->>DB: BEGIN
  N->>DB: 재개 체크포인트, 마지막 노드 출력 또는 실패한 노드 실행(turnDebug 포함)
  N->>DB: INSERT sop_trace_event
  N->>DB: COMMIT
  N->>WS: execution.sop_trace
```

- 그 턴의 추적과 `turnDebug` 항목은 위 표의 저장과 함께 커밋되거나 함께 사라진다([SOP 에이전트 노드 — 실행과 확인 카드](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#턴-처리)).
- 재개 턴 에러로 끝난 턴은 `error` 이벤트(LLM 실패면 `scope: llm`)와 LLM 호출 기록이 실패한 노드 실행과 함께 남는다.
- 첫 진입 확인 실패는 대화가 시작되기 전이라 추적할 턴이 없다.
- 「끊긴 턴」은 크래시로 끝나지 못한 턴만 가리킨다. 끊긴 턴은 탭에 보이지 않고 같은 턴의 `turnDebug` 항목도 없어 「기록 없음」으로 보인다.
- 크래시 재구동은 엔진의 재개 스냅샷에서 그 턴을 처음부터 다시 돈다. 이벤트도 다시 생긴다. 앞선 시도의 이벤트는 저장된 적이 없으므로 같은 이벤트가 두 번 남지 않는다.
- 실행기의 생성 · 수정 · 삭제 호출 기록은 턴 중간에 따로 커밋된다([호출 기록](CLE-SOP-TOOL-CALL.md#호출-기록-sop_tool_call)). 추적 이벤트가 아니다. 끊긴 턴과 저장되지 않은 턴의 도구 호출은 이 기록과 활동 로그로만 확인한다.
- `llm_usage_log` 는 호출마다 바로 쌓인다. 끊긴 턴과 저장되지 않은 턴의 LLM 비용은 사용량에는 남고 추적에는 없다.

발행은 커밋한 뒤에만 한다. 발행이 실패해도 저장한 이벤트는 그대로 둔다. 탭은 조회 API 로 빠진 이벤트를 읽는다.

## 저장 테이블

`sop_trace_event` 는 append-only 다. 행을 지우는 경로는 실행 삭제의 연쇄 하나뿐이다.

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `id` | BIGSERIAL | PK. 이벤트 순서 |
| `workspace_id` | UUID | 워크스페이스. 지표 범위. FK 없음 |
| `workflow_id` | UUID | 워크플로우. FK 없음 |
| `execution_id` | UUID | FK → Execution (ON DELETE CASCADE) |
| `node_execution_id` | UUID | 노드 실행 |
| `node_id` | UUID | 노드 |
| `session_id` | UUID | 대화 |
| `turn_index` | Integer | 턴 번호 |
| `case_id` | Varchar? | 요청 건 |
| `book_id` | UUID | 절차집 |
| `book_version` | Integer | 승인 버전 |
| `type` | Varchar(32) | 이벤트 종류 |
| `data` | JSONB | 종류별 필드 |
| `at` | TimestampTZ | 이벤트가 생긴 시각 |

- 인덱스는 셋이다. `(execution_id, id)` 는 탭 조회, `(session_id, id)` 는 대화 단위 조회, `(workspace_id, type, at)` 은 지표 리포트가 쓴다.
- `node_execution_id` · `node_id` · `book_id` 에는 FK 를 두지 않는다. 노드 실행은 실행과 함께 지워지고 절차집을 지워도 추적은 실행이 남아 있는 동안 남는다.
- `workspace_id` · `workflow_id` 에도 FK 를 두지 않는다. 지표 범위를 실행과 조인하지 않고 거르려고 옮겨 적은 값이다. 워크스페이스나 워크플로우를 지우면 실행이 CASCADE 로 지워지고 이 테이블의 행도 그 연쇄로 함께 지워진다([FK 삭제 동작](../CLE-PLAT/CLE-PLAT-DATA-FK.md#fk-삭제-동작)).
- 한 턴의 이벤트는 버퍼 순서대로 넣는다. 그래서 같은 턴 안에서는 `id` 순서가 생긴 순서와 같다.

## 실시간 전달

`execution.sop_trace` 의 페이로드는 아래와 같다.

```json
{
  "executionId": "uuid",
  "nodeId": "uuid",
  "nodeExecutionId": "uuid",
  "sessionId": "uuid",
  "events": [
    { "id": 1042, "type": "acquire", "turnIndex": 3, "caseId": "c1", "bookId": "uuid", "bookVersion": 4, "at": "2026-12-03T09:00:01.250Z", "data": { "field": "orderNo", "ok": true, "source": "user", "value": "A1002" } }
  ],
  "timestamp": "2026-12-03T09:00:04.120Z"
}
```

- 채널은 `execution:{executionId}` 다.
- `events` 는 한 턴의 저장에서 커밋한 이벤트 전부이고 id 순서다. 턴 하나에 한 번 온다.
- 실행 이벤트 순번 `seq` 를 싣지 않는다. 외부로 나가지 않는 이벤트라 SSE 와 순번을 함께 쓰지 않는다. 규칙의 정본은 [WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md#7-외부-표면-매핑-external-interaction-api)이다.
- 순서와 복구는 이벤트 `id` 로 한다. 탭은 마지막으로 붙인 id 를 기억하고 WebSocket 으로 받은 이벤트 가운데 그보다 큰 id 만 붙인다. WebSocket 을 다시 구독했거나 `execution.snapshot` 을 받으면 그 id 를 `afterId` 로 넘겨 조회 API 로 빠진 이벤트를 채운다.
- 외부 표면(SSE · EIA 알림 웹훅)으로 보내지 않는다. 외부 매핑 표에는 「없음(내부 전용)」으로 올라 있다.
- 발행할 때 [응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md)으로 다시 가린다.

## 조회 API

`GET /api/executions/:executionId/sop-trace`

| 쿼리 | 뜻 |
| --- | --- |
| `sessionId` | 대화 하나로 좁힌다 |
| `nodeExecutionId` | 노드 실행 하나로 좁힌다 |
| `afterId` | 이 id 보다 큰 이벤트만 읽는다. 탭이 마지막으로 붙인 id 뒤를 채울 때 쓰는 필터다 |
| `cursor` | 앞 응답의 `nextCursor`. `afterId` 와 함께 오면 `cursor` 를 따른다 |
| `limit` | 기본 500, 최대 2,000 |

- 페이지는 [HTTP API 규약 §8.2](../CLE-API/CLE-API-CONV-RESP.md#82-cursor-방식-대량-노드-실행-목록-등)의 커서 목록이다. §8.2 에서 따르는 것은 `nextCursor` · `hasMore` 키와 400 `INVALID_CURSOR` 이고 목록 키는 `items` 다. 응답은 `{ data: { items: 이벤트[], nextCursor: 문자열 | null, hasMore: boolean } }` 이고 이벤트는 id 순서다. `nextCursor` 는 불투명한 문자열이고 더 읽을 이벤트가 없으면 null 이다.
- 권한은 실행 상세 조회(`GET /api/executions/:id`)와 같다. 실행이 없거나 다른 워크스페이스의 실행이면 404 `RESOURCE_NOT_FOUND` 다.
- 쿼리 값이 형식에 맞지 않으면 400 `VALIDATION_ERROR` 다. 서버가 해석할 수 없는 `cursor` 는 400 `INVALID_CURSOR` 다([에러 코드 카탈로그 §6.24 `INVALID_CURSOR`](../CLE-API/CLE-API-ERRCODES-WSEIA.md#624-background-runs-rest-도메인-문서-참조)).
- 응답에도 자격 증명을 다시 가린다.

## LLM 호출 기록과의 연결

`llm` 이벤트에는 본문이 없다. 본문은 같은 노드 실행 `meta.turnDebug` 에서 `turnIndex` 가 같은 항목의 `llmCalls[callIndex]` 에 있다. 형식은 [LLM 호출 기록](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-DEBUG.md#llm-호출-기록-metaturndebug)을 따른다.

- `turnDebug` 는 최근 50턴만 남는다([재개 체크포인트](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#재개-체크포인트)). 그보다 오래된 턴의 `llm` 이벤트는 요약만 보인다.
- 토큰과 비용은 [LLM 사용량](../CLE-AI/CLE-AI-USAGE.md#llm-사용량-엔티티)에 같은 노드 실행 id 로 쌓인다.

## 구현 위치

- `codebase/backend/src/modules/sop/trace/` `sop-trace-event.types.ts`(`SOP_TRACE_KINDS`, 종류별 `data` 타입), `sop-trace-event.entity.ts`(`SopTraceEventEntry`), `sop-trace-event.store.ts`(`insertSopTraceEvents`, 호출자 트랜잭션에서만 쓴다, 같은 턴의 `id` 는 버퍼 순서), `sop-trace-collector.ts`(`SopTraceCollector`, 턴 버퍼 · `node_end` · 저장 행 변환), `sop-trace-sanitize.ts`(`sanitizeSopTraceData`, 2,000자 자르기와 `truncated`, 저장 전 자격 증명 가림), `sop-trace-event.view.ts`(발행 묶음과 조회 이벤트 모양)
- `codebase/backend/migrations/V161__sop_trace_event.sql` 저장 테이블
- `codebase/backend/src/modules/sop/runner/sop-run-turn.ts` · `sop-action.ts` · `sop-select.ts` runner 가 내는 이벤트
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-trace.ts` `attachTraceRows`(턴의 저장 행을 핸들러 결과에 싣는다), `recordNodeEnd`(`node_end`)
- `codebase/backend/src/modules/execution-engine/` `utils/sop-agent-engine.ts` `sopTraceRecordOf`(저장 쓰기와 발행 묶음), `ai-turn-orchestrator.service.ts`(저장 트랜잭션에서 쓰고 커밋 뒤 발행)
- 「실시간 전달」 `codebase/backend/src/modules/websocket/websocket.service.ts` `emitSopTraceEvent`
- 「조회 API」 `codebase/backend/src/modules/executions/sop-trace/`, `codebase/backend/src/common/utils/keyset-cursor.ts` `decodeIdCursor`

재개 턴 에러의 저장은 아직 구현 위치가 없다.

## Rationale

### 추적은 턴 끝에 체크포인트와 같은 트랜잭션으로 저장한다

결정일: 2026-12-03

턴 중간에는 추적을 저장하지 않는다. 「저장 시점」 표의 위 세 행(입력 대기 · 출력 포트 · 재개 턴 에러)이 저장하는 지점에서 그 저장과 같은 트랜잭션으로 한 번에 저장한다.

- runner 는 턴 중간에 상태를 저장하지 않는다([한도 · 체크포인트 · 모듈 경계](CLE-SOP-TURN-RESIL.md)). 크래시 뒤에는 턴 시작 상태에서 그 턴을 처음부터 다시 돈다. 추적만 턴 중간에 저장하면 재처리가 같은 단계의 이벤트를 한 번 더 남긴다.
- 체크포인트와 같은 트랜잭션이면 둘이 함께 남거나 함께 사라진다. 저장된 추적은 늘 저장된 상태와 맞는다.
- `turnDebug` 도 같은 트랜잭션에 든다. 추적과 LLM 호출 기록이 같은 턴 단위로 남아 `callIndex` 가 가리키는 항목이 어긋나지 않는다.
- 대가는 둘이다. 첫째로 크래시로 끊긴 턴과 실행이 먼저 종결되어 저장이 반영되지 않은 턴의 추적은 남지 않는다([시간 한도와 취소](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#시간-한도와-취소)). 둘째로 긴 턴 동안에는 탭에 새 이벤트가 나오지 않는다. agent-demo 에서 절차 하나가 끝날 때까지 29초 동안 화면이 비었던 문제가 턴 단위로 남는다. 이 영향은 0단계 턴 지연 측정으로 잰다.
- 기각: 단계 경계마다 체크포인트와 함께 저장하는 안. runner 에 턴 중간 체크포인트가 없으므로 추적을 위해 runner 상태를 단계마다 써야 한다. 재처리 규칙도 「턴을 처음부터」에서 「단계부터」로 바뀐다.
- 기각: 추적만 단계 경계마다 따로 저장하는 안. 재처리가 이미 커밋된 이벤트를 다시 만들어 중복이 생긴다. 중복을 막으려면 이벤트마다 멱등 키가 있어야 한다.

### 이벤트에는 id 만 담는다

결정일: 2026-12-03

정의 본문을 담으면 같은 정의가 매 턴 다시 쌓이고 이벤트마다 지난 버전 내용이 굳어 남는다. id 와 승인 버전이 있으면 탭이 그 버전 정의를 따로 읽을 수 있다. 그 시점의 값은 예외다. 나중에 값이 바뀌어도 그때 무엇을 받고 보냈는지 봐야 디버깅할 수 있다.

기각한 대안은 정의 본문과 프롬프트를 이벤트에 함께 싣는 방식이다. 저장 크기가 커지고 같은 내용이 `turnDebug` 와 두 곳에 생긴다.

### 이벤트 이름을 clemvion 용어와 snake_case 로 바꾼다

결정일: 2026-12-03

agent-demo 는 `turn.start` · `anchoring` · `hitl` · `thread` · `escalation` · `action` · `message` 를 썼다. clemvion 은 `turn_start` · `concept` · `automation` 과 `confirm` · `case` · `handoff` · `tool_call` · `reply` 로 바꾼다. 요청 건 · 처리 넘김 · 확인 카드 같은 clemvion 용어와 맞추기 위해서다. 점이 든 이름은 `execution.*` WebSocket 이벤트 이름과 섞여 보인다.

기각한 대안은 agent-demo 이름을 그대로 쓰는 방식이다. 판정 코드를 덜 고치지만 「스레드」 같은 이름이 clemvion 의 대화 스레드와 부딪친다.

### 자동화 수준과 확인 카드를 두 이벤트로 나눈다

결정일: 2026-12-03

agent-demo 의 `hitl` 하나가 수준과 카드 상태를 함께 실었다. clemvion 1단계는 승인 수준이 처리 넘김으로 끝나서 수준 판정과 카드 상태의 수명이 다르다. 절차 준수 판정은 `confirm` 만 보면 된다.

기각한 대안은 `hitl` 하나를 그대로 두는 방식이다. 승인 수준에서는 카드가 생기지 않는데도 카드 상태 필드가 남는다.

### 단계 소요 시간은 `turn_end` 에 모은다

결정일: 2026-12-03

이벤트 시각의 차이로 단계 시간을 계산하면 이벤트가 없는 단계의 시간이 앞 단계에 섞인다. runner 가 단계마다 직접 재서 턴 끝에 한 번 싣는다.

기각한 대안은 단계 시작 · 끝 이벤트를 따로 두는 방식이다. 이벤트 수가 두 배 가까이 늘고 탭에 보일 정보는 늘지 않는다.

### 안내 문서 검색은 `tool_call` 이 아닌 `knowledge` 로 남긴다

결정일: 2026-12-03

안내 문서 검색은 실행기를 거쳐 부르지만 `knowledge`(`mode: search`) 이벤트 하나로만 남긴다.

- 검색은 action 이 아니다. 확인 · 소유권 · 실행 키 규칙이 걸리지 않고 실패해도 턴이 결과 없이 답한다. 같은 이벤트로 남기면 도구 호출 실패율과 지연 지표에 action 이 아닌 호출이 섞인다.
- 검색 실패를 찾을 곳은 이 이벤트뿐이라 에러 분류와 코드를 여기에 싣는다.
- 기각: `tool_call` 과 `knowledge` 를 함께 남기는 안. 같은 호출이 두 번 세어지고 지표마다 검색 호출을 따로 빼야 한다.

### 조회 API 는 커서 페이지와 `afterId` 를 함께 둔다

결정일: 2026-12-04

페이지는 [HTTP API 규약 §8.2](../CLE-API/CLE-API-CONV-RESP.md#82-cursor-방식-대량-노드-실행-목록-등)의 커서 방식을 따르고 `afterId` 는 필터로 남긴다. 커서는 불투명한 문자열이라 탭이 WebSocket 으로 받은 이벤트 id 로 커서를 만들 수 없다.

- 응답 모양은 §8.2 의 다른 커서 목록과 다르다. Background Runs 는 상세 응답의 `nodeExecutions` 묶음 안에 페이지를 두고 로그인 이력은 `items` 와 `nextCursor` 만 싣는다. 이 조회는 상세 응답에 딸린 목록이 아니어서 묶음 키가 필요 없다. 그래서 로그인 이력과 같은 `items` 를 쓰고 §8.2 의 `hasMore` 를 함께 싣는다. 이 조회는 §8.2 의 커서 목록 표와 [에러 코드 카탈로그 §6.24](../CLE-API/CLE-API-ERRCODES-WSEIA.md#624-background-runs-rest-도메인-문서-참조) 의 `INVALID_CURSOR` 발행처에 함께 올린다.
- 기각: `afterId` 와 `nextAfterId` 만 두는 안. 규약의 커서 키와 실패 코드(`INVALID_CURSOR`)를 따르지 않는 페이지 계약이 하나 더 생긴다.
- 기각: 탭이 이벤트 id 로 커서를 직접 만드는 안. 커서의 내부 형식이 계약이 되어 서버가 형식을 바꿀 수 없다.

### 재개 턴 에러의 `node_end.port` 는 `error` 로 둔다

결정일: 2026-12-04

엔진이 재개 턴 에러로 노드 실행을 마감할 때도 `node_end.port` 에 `error` 를 싣는다.

- 노드 에러 출력의 `port` 가 `error` 다. 같은 값이면 탭과 평가가 추적과 노드 출력을 따로 맞추지 않아도 된다.
- `port` 는 늘 SOP 에이전트 노드의 포트 이름이다. 읽는 쪽이 빈 값이나 새 값을 따로 처리하지 않는다.
- 기각: `null` 로 두는 안. 다음 노드로 나가지 않은 것은 맞지만 출력과 추적이 다른 값을 싣게 되고 읽는 쪽이 `null` 을 따로 다뤄야 한다.
- 기각: `failed` 같은 새 값을 쓰는 안. 노드 포트에 없는 이름이 생겨 「SOP 에이전트 노드의 이름을 쓴다」는 규칙을 어긴다.
