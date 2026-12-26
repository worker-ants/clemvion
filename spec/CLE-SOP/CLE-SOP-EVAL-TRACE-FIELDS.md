---
id: "CLE-SOP-EVAL-TRACE-FIELDS"
title: "SOP 추적과 평가 — 추적 이벤트 세부 필드"
type: "design"
version: 11
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-EVAL-TRACE"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-EVAL", "CLE-SOP-EVAL-TRACE"]
area: "CLE-SOP"
content_hash: "e66f49e5c70fd48b0427d41370279a03eaad2cdd0fedd5fdd798d8dd2e938a74"
read_as: "approved_fallback"
task: "CLE-T-9DF775"
source_paths: []
mirror_sha256: "d571d22c3902eab5da4e650fe4fa78072f4b7a1eed81ac00a82212d4e39c0439"
etag: "sha256-0cf26755d136412bfb163805b4a3c0fb4d8390eeb3f897b2d5193aad0ac18e94"
---
## 개요

[추적 이벤트](CLE-SOP-EVAL-TRACE.md)의 필드 가운데 표 한 칸에 담기 어려운 세부 필드와 runner 의 판정 규칙을 정한다. 이벤트 종류 · 공통 필드 · 저장 시점 · 전달 · 조회는 부모 문서가 정하고, 행 크기 상한 · 보존 기간 · 범위 컬럼은 [추적 저장 규칙](CLE-SOP-EVAL-TRACE-STORE.md)이 정한다.

이 문서가 맡는 것은 아래와 같다.

- `turn_start.input`(턴 입력)과 고객 식별을 싣는 근거, `knowledge`(`mode: search`)의 필드, `tool_call` 과 `llm` 의 필드, `tool_call.sourceCode`(도구 실패의 근거 코드), `turn_end.timings`(턴 소요 시간)
- `concept.claimed` 를 정하는 규칙
- `candidates.narrowFailed` 를 남기는 경우
- `unmatched` 를 남기는 판정

## 턴 입력

`turn_start.input` 은 runner 입력을 그대로 옮긴다([SOP 에이전트 노드 — 실행](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#턴-처리)).

| `kind` | 필드 |
| --- | --- |
| `message` | `text` |
| `confirmation` | `caseId` · `actionId` · `version` · `decision`(`confirm` · `cancel` · `modify`) · `changes` |
| `choice` | `caseId` · `procedureId` |
| `approval` (미구현) | `approvalRequestId` · `decision`(`approved` · `rejected` · `expired`). 결정 턴의 입력이다([SOP 승인 요청 「저장과 반영」](CLE-SOP-APPROVAL.md#저장과-반영)). 담당자가 적은 고객 안내(`customerMessage`)는 싣지 않는다 |

대화 종료 명령은 runner 를 부르지 않으므로 `turn_start` 가 없다. 노드가 `user_ended` 로 나가면서 `node_end` 만 남긴다. 이 `node_end` 의 `turnIndex` 는 끝난 턴 수 + 1 이고 `bookVersion` 은 마지막 턴이 쓴 승인 버전이다. 끝난 턴이 없어 승인 버전이 없거나 절차집 ID 가 없으면 `node_end` 를 남기지 않는다. 저장 행의 `book_id` · `book_version` 을 채울 수 없기 때문이다.

## 안내 문서 검색

`knowledge`(`mode: search`)는 runner 가 응답 작성 직전에 부른 안내 문서 검색 한 번을 남긴다. 부르는 시점과 계약을 고르는 규칙은 [SOP 턴 처리 — 응답 작성과 안내 문서 검색](CLE-SOP-TURN-LLM-REPLY.md#안내-문서-검색)이 정한다.

| 필드 | 뜻 |
| --- | --- |
| `toolId` | 부른 계약 ID. 절차의 `guides.search` 에 적힌 계약이다 |
| `topK` | 가져올 문서 수. 지식 저장소에서 찾았으면 청크 수다 |
| `query` | 검색어. 고객의 마지막 메시지 원문이다 |
| `caseIds[]` | 이 검색 결과를 쓴 요청 건. 계약 ID 와 `topK` 가 같은 요청 건이 여럿이면 검색은 한 번이고 이벤트도 하나다 |
| `ok` | 검색이 성공했는가 |
| `results[]` | 결과 문서마다 `docId` 와 `score`. 검색 결과 순서다. 성공했는데 찾은 문서가 없으면 빈 배열이다 |
| `results[].chunkId` · `results[].title` | 지식 저장소에서 찾은 청크의 ID 와 문서 이름. 이때 `docId` 는 저장소의 문서 ID 다. 절차집 안에서 찾았으면 싣지 않는다 |
| `knowledgeBase` | [지식 저장소](CLE-SOP-TOOL-SERVICE-KB.md)에서 찾은 저장소 `{ id, name }`. 검색이 실패하면 노드 설정의 `id` 만 싣는다. 노드가 저장소를 고르지 않았거나 절차집 안에서 찾았으면 없다 |
| `errorClass` · `code` | 실패했을 때의 에러 분류와 실행기 코드(`SOP_TOOL_*`). 이름은 [SOP 도구 실행기 — 호출 인터페이스](CLE-SOP-TOOL-IFACE.md#결과)를 따른다 |

- 공통 필드 `caseId` 는 결과를 쓴 요청 건이 하나일 때만 단다. 여럿이면 null 이고 `caseIds[]` 로 가린다.
- 검색이 실패해도 턴은 결과 없이 답하고 실패로 끝나지 않는다. 그래서 실패 기록은 이 이벤트에만 남는다.
- 안내 문서 검색은 action 이 아니다. `tool_call` 이벤트를 남기지 않고 도구 호출 지표에도 들지 않는다.
- `query` 는 `turn_start` 의 고객 메시지와 같은 규칙을 따른다.
- 문서 본문과 청크 본문은 싣지 않는다. 지식 저장소의 문서는 나중에 바뀌거나 지워질 수 있어서 답변에 쓴 글을 추적만으로 되살리지 못한다.

## 도구 호출

필드는 실행기 결과([SOP 도구 실행기 — 호출 인터페이스](CLE-SOP-TOOL-IFACE.md#결과))에서 이름을 바꾸지 않고 옮긴다.

| 필드 | 뜻 |
| --- | --- |
| `callId` | 실행기 호출 ID. 다시 시도할 때마다 새로 만든다 |
| `contractId` · `service` · `operation` | 도구 계약과 주 호출의 바인딩. `service` 는 `cafe24` · `makeshop` · `http` · `email` · `webhook` · `mcp` · `workflow` 가운데 하나다. `workflow` 의 `operation` 은 이름표다 |
| `effect` | 계약 종류(`type`). `read` · `create` · `update` · `delete` 가운데 하나이고 `read` 가 아니면 상태 변경 호출이다 |
| `args` | 인자 이름마다 `{ value, source }` |
| `ok` · `errorClass` · `code` · `sourceCode` | 결과, 에러 분류, 실행기 코드(`SOP_TOOL_*`), [근거 코드](#도구-실패의-근거-코드) |
| `attempt` | 같은 action 의 몇 번째 시도인지(1부터) |
| `durationMs` | 실행기에 들어가서 나올 때까지 걸린 시간 |
| `dryRun` | 모의 응답을 받았는가. dry-run 실행이어도 실제로 보낸 읽기 호출은 false 다 |
| `replayed` | 같은 실행 키로 성공한 기록의 출력을 돌려받았는가 |
| `owner` | `required`(소유자 도구인가), `method`(`path` · `check` · null), `result`(`matched` · `mismatched` · `no_principal` · null) |
| `calls[]` | 외부 호출 기록. `purpose` · `contractId` · `service` · `operation` · `outcome` · `status` · `code` · `durationMs` · `droppedContent`(MCP 바인딩만) · `childExecutionId`(워크플로우 바인딩만)([외부 호출 기록](CLE-SOP-TOOL-IFACE.md#외부-호출-기록)). `purpose` 는 소유권 확인 호출 `owner_check`, 클레임 상태 확인 호출 `state_check`, 주 호출 `main` 셋 가운데 하나다 |
| `droppedRows` | 소유자가 달라 뺀 목록 행 수 |
| `outputFields[]` | 응답 매핑으로 얻은 출력 필드 이름. 값은 싣지 않는다 |

## LLM 호출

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

## 도구 실패의 근거 코드

`tool_call.sourceCode` 는 실행기가 실패를 분류할 때 근거로 쓴 실행 층 코드다. 워크플로우 바인딩에서는 자식 실행의 `error.code` 이고 코드가 없으면 `SUB_WORKFLOW_FAILED` 다. 실행기 결과의 `sourceCode`([SOP 도구 실행기 — 호출 인터페이스](CLE-SOP-TOOL-IFACE.md#결과))를 바꾸지 않고 옮긴다. `SOP_TOOL_AUTH_FAILED` 처럼 여러 원인을 묶은 실행기 코드에서 운영자가 원인을 가를 때 쓴다.

- 실행 층이나 자식 실행의 실패를 분류한 결과일 때만 값이 있다([실행기 코드](CLE-SOP-TOOL-OWNER.md#실행기-코드)). 성공한 호출, `not_found`, `output_mismatch`, 이미 접수된 클레임(`SOP_TOOL_ALREADY_APPLIED`), 권한 범위 부족, 실행 층을 부르기 전에 끝난 실패에는 없고 그때는 필드를 싣지 않는다.
- 값은 서버가 정한 코드 이름이다(예: `HTTP_4XX` · `CAFE24_RATE_LIMITED` · `INTEGRATION_NOT_CONNECTED`). 상대 서비스의 응답 본문 · 에러 메시지 · 자체 에러 코드는 들어가지 않는다. 그래서 이 필드만의 길이 상한은 두지 않는다. 다른 필드와 똑같이 저장 전 자격 증명 가림과 [행 크기 상한](CLE-SOP-EVAL-TRACE-STORE.md#행-크기-상한)을 거친다.
- 안내 문서 검색 실패(`knowledge`)에는 이 필드가 없다. 검색은 실행 층을 부르지 않아 근거로 쓸 코드가 없다.
- 운영자가 보는 값이다. 다른 추적 필드와 같이 고객 응답과 외부 표면으로 나가지 않는다([실시간 전달](CLE-SOP-EVAL-TRACE.md#실시간-전달)).
- 이 필드를 싣기 전에 저장된 이벤트에는 값이 없다. 탭은 값이 있을 때만 실행기 코드 뒤에 「원인」 표기를 붙여 보인다.

## 턴 소요 시간

`turn_end.timings` 는 runner 가 단조 시계로 잰 값이다.

| 필드 | 뜻 |
| --- | --- |
| `totalMs` | 턴 시작부터 끝까지 |
| `stages` | 단계마다 머문 시간의 합(ms). 키는 [SOP 턴 처리](CLE-SOP-TURN.md)의 단계 코드와 `reply` 다 |
| `llmMs` · `llmCalls` | 이 턴 LLM 호출 시간의 합과 호출 수 |
| `toolMs` · `toolCalls` | 이 턴 도구 호출 시간의 합과 호출 수 |

- 단계 시간은 단계 표의 단계마다 따로 세고 겹치지 않는다. `stages` 를 모두 더해도 `totalMs` 를 넘지 않는다.
- runner 는 후보 절차 검색(`candidates`)을 절차 선택(`select`) 처리 중에, 결과 검증(`verify`)을 실행(`execute`) 처리 중에 부른다. 불린 단계의 시간은 그 단계에만 넣고 부른 단계에서 뺀다.
- `reply` 는 runner 단계 표에 없는 이름이다. 처리 단계가 끝난 뒤 고객에게 보낼 응답을 작성하는 시간이다.
- 그 턴에 들어가지 않은 단계는 `stages` 에 키가 없다.
- `llmMs` · `toolMs` 는 단계와 따로 센다. LLM · 도구 호출 시간은 그 호출을 한 단계의 시간에도 들어 있다.

## 선택지 답 판정

`concept.claimed` 는 이 메시지를 선택지의 답으로도 판정하는지 알린다. 판정 규칙의 정본은 [선택지와 답](CLE-SOP-TURN-CASE-SELECT.md#선택지와-답)이다.

- 메시지 턴에 선택을 기다리는 요청 건(`awaiting_choice` 이고 보여 준 선택지가 남음)이 하나라도 있으면 `true` 다. 없으면 `false` 다.
- 메시지 턴의 `concept` 이벤트마다 싣는다. `primary` 가 `HUMAN` · `END` 이거나 개념 후보를 추리지 못한 경우도 같다.
- `true` 는 답으로 판정했다는 뜻이고 답이 됐다는 뜻은 아니다. 답이 됐는지는 같은 턴 `choice` 이벤트의 `state` 로 본다.
  - `chosen`: 보여 준 후보를 골랐거나, 조건으로 뺀 후보를 골랐고 다시 판정한 조건이 참이다. 그 절차로 들어간다.
  - `unmatched`: 아무 후보도 고르지 않았거나, 뺀 후보를 골랐고 다시 판정한 조건이 거짓이거나 미확정이다. 뒤의 경우에만 고른 후보의 `procedureId` 를 싣는다.
- 확인 카드(`awaiting_confirm`)만 기다리는 요청 건은 `true` 로 만들지 않는다. 글은 확인 카드의 답이 되지 않는다. 그 요청 건은 카드를 그대로 두고 다시 보여 준다. 담당자의 승인만 기다리는 요청 건(`awaiting_approval`, 미구현)도 `true` 로 만들지 않는다.

## 진입 절차를 추리지 못했을 때

진입 절차 후보가 한도를 넘어 임베딩으로 추려야 하는데 추리지 못하면 [후보 절차 검색](CLE-SOP-TURN-CASE-SELECT.md#후보-절차-검색-2단계)대로 「해당 없음」과 같은 길로 간다. 이때 추적은 아래와 같다.

- 그 요청 건의 `candidates` 를 한 번 남긴다. `selected` 는 null, `method` 는 `none` 이고 `narrowFailed` 에 이유를 싣는다. 이유 코드는 `concept.narrowFailed` 와 같다(`embedding_mismatch` · `embedding_failed`).
- 요청 건에 지금 절차가 없으면 무엇을 원하는지 되묻는다. 지금 절차가 있으면 묻지 않고 기다린다.
- 분류가 에러로 끝난 것이라 `unmatched` 는 남기지 않는다(아래 「받지 못한 발화」).

## 받지 못한 발화

`unmatched` 는 메시지 턴의 처리 단계가 모두 끝난 뒤 응답을 작성하기 직전에 한 번 판정한다. 개념이 「해당 없음」이어도 되묻던 요청 건의 답일 수 있어서 누가 메시지를 받았는지는 처리가 끝나야 안다. runner 는 같은 판정으로 [범위 밖 문의](CLE-SOP-TURN-CASE.md#범위-밖-문의)도 가린다. 그래서 `out_of_scope` 로 나가는 턴에도 `unmatched` 가 남는다. 무엇을 세는지는 [받지 못한 발화](CLE-SOP-EVAL.md#받지-못한-발화)가 정한다.

요청 건이 이 턴 메시지를 받았다는 것은 아래 가운데 하나다.

- 개념 분류가 메시지를 그 요청 건으로 보냈고(새로 열었거나 살아 있는 요청 건으로 보냄) 그 요청 건이 무엇을 원하는지 되묻지 않았다.
- 그 요청 건이 이 메시지를 처리하면서 아래 이벤트를 하나라도 남겼다.
  - `transition` 또는 `declined`
  - `choice` 의 `chosen`, 또는 메시지로 뺀 후보를 골랐지만 다시 판정한 조건이 참이 아닌 `unmatched`(`via: message` 이고 `procedureId` 가 있음)
  - `acquire` 가운데 고객 값을 받은 것(`ok` 가 참이고 `source` 가 `user` · `user-classified`)

남기는 경우는 둘이다.

| `kind` | 남기는 경우 | 공통 필드 `caseId` |
| --- | --- | --- |
| `concept` | 개념 분류가 「해당 없음」이고 메시지를 받은 요청 건이 없다 | null |
| `procedure` | 메시지를 처리한 요청 건이 개념은 정했지만 맞는 절차가 없어 무엇을 원하는지 되물었고, 다른 요청 건은 메시지를 받지 않았다 | 되물은 요청 건 |

남기지 않는 경우는 아래와 같다.

- 확인 카드 응답 · 고르기 응답 턴과 결정 턴([SOP 승인 요청 「결정 턴」](CLE-SOP-APPROVAL.md#결정-턴), 미구현). 고객 메시지가 없다.
- 개념 분류가 대화 끝(`END`)을 고른 턴, 개념 후보를 추리지 못한 턴, 진입 절차를 추리지 못한 요청 건. 앞의 하나는 고객의 답이고 뒤의 둘은 분류가 에러로 끝난 것이다.
- 개념을 「해당 없음」으로 둔 채 연 요청 건(개념 ID `NONE`). 처리를 넘길 때 넘김을 맡을 요청 건이 없어서 연 것이다.
- 처리 중에 턴 한도를 넘어 처리를 넘긴 턴(`handoff.reason` 이 `limit`), 처리 중에 세션 LLM 호출 한도에 닿아 끝난 턴, 에러로 끝난 턴. 처리가 중간에 끊겨 누가 메시지를 받았을지 알 수 없다.

처리를 마친 뒤 응답 작성에서 턴당 · 세션 LLM 호출 한도에 닿은 턴은 판정한다. 처리 단계는 끝까지 돌았으므로 누가 메시지를 받았는지 이미 정해졌다. 그 턴의 결과는 [한도 · 체크포인트 · 모듈 경계 「응답 작성에서 LLM 호출 한도에 닿은 턴」](CLE-SOP-TURN-RESIL.md#응답-작성에서-llm-호출-한도에-닿은-턴)을 따른다.

[받지 못한 발화](CLE-SOP-EVAL.md#받지-못한-발화)가 세지 않는 「선택지에 답한 메시지」는 선택지 답 분류가 보여 준 후보나 조건으로 뺀 후보를 고른 메시지다. 선택지 답 분류도 「해당 없음」이면 그 메시지는 선택지에 답하지 않았으므로 다른 요청 건이 받지 않았다면 `concept` 으로 센다.

`choice` 의 `state: unmatched` 는 고객의 답으로 절차를 정하지 못했다는 뜻이다. 두 경우는 「선택지 답 판정」에 있다. 턴 끝에 남기는 `unmatched` 이벤트와는 이름만 같다.

## 구현 위치

- `codebase/backend/src/modules/sop/runner/sop-unmatched.ts` `recordUnmatched`(받지 못한 발화 판정)
- `codebase/backend/src/modules/sop/runner/sop-select.ts` `routeMessage`(`concept.claimed`), `selectProcedure` · `answerResolution`(`candidates.narrowFailed`)
- `codebase/backend/src/modules/sop/runner/sop-trace.ts` `SopTraceRecorder.stage`(단계 시간, 안쪽 단계 시간 빼기)
- `codebase/backend/src/modules/sop/runner/sop-run-turn.ts` 턴 입력 기록, `reply` 단계, 받지 못한 발화를 판정하는 시점
- `codebase/backend/src/modules/sop/runner/sop-turn-runtime.ts` `callTool`(`tool_call.sourceCode`)

## Rationale

### 단계 소요 시간은 `turn_end` 에 모은다

결정일: 2026-12-03

이벤트 시각의 차이로 단계 시간을 계산하면 이벤트가 없는 단계의 시간이 앞 단계에 섞인다. runner 가 단계마다 직접 재서 턴 끝에 한 번 싣는다.

기각한 대안은 단계 시작 · 끝 이벤트를 따로 두는 방식이다. 이벤트 수가 두 배 가까이 늘고 탭에 보일 정보는 늘지 않는다.

### 단계 시간은 겹치지 않게 센다

결정일: 2026-12-17

runner 코드에서 `candidates` 는 `select` 처리 중에, `verify` 는 `execute` 처리 중에 불린다. 부른 단계에도 같은 시간을 세면 `stages` 를 더한 값이 턴 시간보다 커지고 어느 단계가 느린지 가릴 수 없다.

- 지연 분석은 단계별 몫을 본다. 후보 검색의 임베딩 호출이 느린지 절차 선택의 분류가 느린지는 `candidates` 를 따로 떼어야 보인다.
- 기각: `select` 에 `candidates` 를 포함해 세는 안. 겹친 시간은 나중에 더할 수 있지만 빼려면 이벤트 순서를 다시 맞춰야 한다.

### 고객 식별은 턴 시작에 그 시점 값으로 싣는다

결정일: 2026-12-17

`turn_start` 는 트리거가 넘긴 고객 식별(`identity`)과 runner 가 쓴 회원 ID(`principal`)를 그 턴의 값 그대로 싣는다. [id 만 담는 규칙](CLE-SOP-EVAL-TRACE.md#id-만-담는-규칙)의 예외 표에 있다.

- 소유자 도구의 판정(`tool_call.owner`)이나 공개 도구만 쓴 턴을 디버깅하려면 runner 가 쓴 회원 ID 와 그 근거(검증 여부 · 방법 · 출처 · 실패 이유)를 같은 턴의 추적에서 함께 봐야 한다.
- 회원 ID 는 절차집 정의처럼 id 로 다시 읽을 곳이 없다. 값은 실행 입력의 `identity` 에서 오지만 탭의 조회 API 와 지표 리포트는 실행 입력을 읽지 않는다. 턴마다 싣는 것은 턴 하나만 읽어도 판단 근거가 보이게 하려는 것이다.
- 둘 다 자격 증명이 아니다. 고객 메시지와 같은 개인 정보라 같은 보존 규칙을 따른다([보존 기간](CLE-SOP-EVAL-TRACE-STORE.md#보존-기간)).
- 기각: 회원 ID 만 남기고 식별 근거는 빼는 안. 검증 실패(`reason`)나 출처 때문에 회원 ID 를 쓰지 않은 턴을 가릴 수 없다.

### 안내 문서 검색은 `tool_call` 이 아닌 `knowledge` 로 남긴다

결정일: 2026-12-03

안내 문서 검색은 실행기를 거쳐 부르지만 `knowledge`(`mode: search`) 이벤트 하나로만 남긴다.

- 검색은 action 이 아니다. 확인 · 소유권 · 실행 키 규칙이 걸리지 않고 실패해도 턴이 결과 없이 답한다. 같은 이벤트로 남기면 도구 호출 실패율과 지연 지표에 action 이 아닌 호출이 섞인다.
- 검색 실패를 찾을 곳은 이 이벤트뿐이라 에러 분류와 코드를 여기에 싣는다.
- 기각: `tool_call` 과 `knowledge` 를 함께 남기는 안. 같은 호출이 두 번 세어지고 지표마다 검색 호출을 따로 빼야 한다.

### 받지 못한 발화는 턴 끝에 판정한다

결정일: 2026-12-17

개념 분류가 「해당 없음」을 낸 시점에는 그 메시지가 정말 받을 곳이 없는지 모른다. 되묻던 요청 건이 값으로 받거나 지금 절차에서 다음 절차로 옮겨 갈 수 있다. 개념 분류 직후에 남기면 이런 메시지까지 받지 못한 발화로 세어져 개념 공백 지표가 실제보다 커진다.

- 판정 근거는 같은 턴에 이미 남은 이벤트다. 새 상태를 두지 않고 추적만 보고 다시 계산할 수 있다.
- 처리가 끊긴 턴(처리 중의 한도 넘김 · 에러)은 판정하지 않는다. 남은 처리가 메시지를 받았을지 모르기 때문이다.
- 응답 작성에서 LLM 호출 한도에 닿은 턴은 판정한다(2026-12-18 추가). 끊긴 것은 응답 작성뿐이고 처리 단계는 다 마쳤다. 그 전에는 「세션 LLM 호출 한도로 끝난 턴」을 모두 뺀다고 적었으나 구현은 처리 중에 닿은 턴만 뺐다. 이번에 문장을 그 근거(처리가 끊긴 턴)에 맞췄다(NERV Task `CLE-T-VYFGJ1`).
- 기각: 개념 분류 직후에 남기고 나중에 받은 요청 건이 생기면 지우는 안. 추적은 버퍼에 쌓은 순서대로 저장하는데 이벤트를 지우는 경로가 따로 생긴다.

### 「선택지의 답으로 판정함」과 「답이 됨」을 나눈다

결정일: 2026-12-17

`concept.claimed` 는 판정했는지만 싣고 답이 됐는지는 `choice` 가 싣는다. 선택지를 기다리던 턴의 메시지는 개념 분류와 선택지 답 분류를 함께 거치므로, 탭에서 개념이 「해당 없음」인 이유가 선택지 때문인지 먼저 알아야 한다. 답이 됐는지는 선택지 답 분류가 끝나야 알고 그 결과는 이미 `choice` 에 있다.

- 기각: `claimed` 를 답이 됐는지로 정의하는 안. `concept` 은 선택지 답 분류보다 먼저 남으므로 그 시점에는 값을 알 수 없다.

### 근거 코드는 실행기가 준 값 그대로 싣는다

결정일: 2026-12-18

근거 코드는 처리 넘김 출력의 `detail` 에만 있었다. 넘김으로 끝나지 않은 도구 실패는 추적에서 원인을 가를 수 없어 `tool_call` 에도 싣는다(NERV Task `CLE-T-Y94ZPA`).

- 처리 넘김 `detail.sourceCode` 와 같은 이름 · 같은 값이다. 두 곳을 견줄 때 바꿔 읽을 것이 없다.
- 기각: 상대 서비스가 응답에 실은 자체 에러 코드를 함께 싣는 안. 외부 문자열이라 가림과 길이 규칙을 따로 정해야 한다. HTTP 상태 코드는 이미 `calls[].status` 에 있다.

