---
id: "CLE-NODE-SOP-EXEC"
title: "SOP 에이전트 노드 — 실행과 확인 카드"
type: "design"
version: 6
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-SOP"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI", "CLE-NODE-SOP"]
area: "CLE-NODE-AI"
content_hash: "1ce274588363c47bccd2e8a941adb9f1fae3521e5f2b6ba466c4211fb1480b53"
read_as: "approved_fallback"
task: "CLE-T-746E1B"
source_paths: []
mirror_sha256: "a0d5008347d60474a12e6d1606a75a42af2723026ca0c647472921f4870b1570"
etag: "sha256-bc653911f6a4c3f79d5f460816097079af7ab909198da7b67807a1782b5645ca"
---
## 개요

이 문서는 [SOP 에이전트 노드](CLE-NODE-SOP.md)의 하위 문서로 노드가 실행되는 순서와 확인 카드 · 선택지의 대기와 응답 경로를 정한다. 이 문서가 맡는 요구사항은 부모 문서의 「하위 문서」 절에 있다.

턴 안에서 무엇을 판단하는지는 [SOP 턴 처리](../CLE-SOP/CLE-SOP-TURN.md)가 정한다. 이 문서는 노드가 턴 함수 `runTurn` 을 부르기 전후에 하는 일을 정한다. 멀티턴 대기 · 재개 · 채널 경로는 [AI 에이전트 노드의 멀티턴](CLE-NODE-AGENT-EXEC.md#멀티턴)과 같은 것을 쓰고 다른 점만 적는다.

## 수명 주기

```mermaid
sequenceDiagram
  autonumber
  participant E as 실행 엔진
  participant N as SOP 노드
  participant R as runner
  participant S as 고객 표면
  E->>N: execute (in 포트)
  N->>N: 절차집 · 연결 확인, sessionId 생성
  N-->>E: waiting_for_input (ai_conversation)
  S->>E: 메시지 · 카드 응답
  E->>N: resume (체크포인트, 입력, principal)
  N->>N: 입력 변환, 절차집 · 연결 재확인
  N->>R: runTurn(state, input, ctx, ports)
  R-->>N: state · reply · outcome · trace
  alt 기다리는 턴 결과
    N-->>E: waiting_for_input (ai_conversation 또는 sop_confirmation)
  else 끝나는 턴 결과
    N-->>E: completed · handoff · user_ended · max_turns 포트
  else 턴 에러
    N-->>E: 턴 에러 (엔진이 failed 로 마감)
  end
```

## 첫 진입

노드에 처음 들어오면 아래 순서로 확인한다. 하나라도 실패하면 대기에 들어가지 않고 `error` 포트로 나간다.

1. `procedureBookId` 의 절차집이 같은 워크스페이스에 있는지 본다. 없거나 지워졌으면 `SOP_BOOK_NOT_FOUND`.
2. 승인 버전이 하나라도 있는지 본다. 없으면 `SOP_BOOK_NOT_APPROVED`.
3. 최신 승인 버전의 `services` 에 있는 서비스 유형마다 `connections` 에 통합이 있고 그 통합이 남아 있으며 유형이 맞는지 본다. HTTP 통합에는 기준 URL(`base_url`)이 있어야 한다. 아니면 `SOP_CONNECTION_MISSING`.

통과하면 대화 ID `sessionId`(UUID v7)를 만들고 LLM 을 부르지 않은 채 `ai_conversation` 입력 대기에 들어간다. 대기 출력은 `output.result.message` 가 빈 문자열이고 `turnCount` 가 0 이다. 첫 인사가 필요하면 앞 노드가 보낸다. 대화 시작 방식을 고르는 설정은 2단계다([범위 밖](../CLE-SOP/CLE-SOP.md#범위-밖)).

## 턴 처리

고객 입력으로 재개되면 아래 순서로 턴 하나를 처리한다.

1. 재개 체크포인트에서 상태를 꺼낸다. `sopStateVersion` 을 읽을 수 없으면 턴을 돌리지 않고 엔진의 재개 정리를 따른다. 실행은 `cancelled`, 노드 실행은 `failed` 로 끝나고 `error` 포트로 가지 않는다([실행 상태 머신 — Rationale](../CLE-EXEC/CLE-EXEC-STATE.md#rationale), [노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md) 규칙 22).
2. 재개 입력을 runner 입력으로 바꾼다. 규칙은 아래 표다.
3. 첫 진입과 같은 절차집 · 연결 확인을 다시 한다. 대화 도중 절차집이 지워졌거나 새 승인 버전이 연결 없는 서비스 유형을 쓰면 같은 에러 코드의 턴 에러로 끝난다.
4. 엔진이 노드 핸들러 맥락의 `principal` 필드로 넘긴 값을 받는다([턴 맥락](#턴-맥락)).
5. 턴 맥락을 만들어 `runTurn` 을 한 번 부른다.
6. 턴 결과를 대기나 포트로 옮긴다([턴 결과와 포트](CLE-NODE-SOP.md#턴-결과와-포트)). 고객 입력과 응답을 대화 스레드에 쌓는다.
7. 새 상태를 재개 체크포인트로 남긴다. 그 턴의 추적 이벤트와 LLM 호출 기록(`meta.turnDebug`)도 함께 저장한다. 입력 대기면 대기 출력과, 포트로 나가면 마지막 노드 출력과, 턴 에러면 엔진이 노드 실행을 `failed` 로 마감하는 저장과 같은 트랜잭션이다([저장 시점](../CLE-SOP/CLE-SOP-EVAL-TRACE.md#저장-시점)).

- 턴 중간에는 추적 이벤트도 LLM 호출 기록도 저장하지 않는다. 그래서 프로세스가 죽어 끝나지 못한 턴(크래시)에는 둘 다 남지 않는다. 생성 · 수정 호출의 시작 기록은 실행기가 따로 커밋하므로 남는다([호출 기록](../CLE-SOP/CLE-SOP-TOOL-CALL.md#호출-기록-sop_tool_call)).
- 실행이 종결된 뒤 끝난 턴도 7단계 저장이 종결 가드에 막혀 둘 다 남지 않는다. 호출 기록(`sop_tool_call`)과 `llm_usage_log` 는 남는다([시간 한도와 취소](#시간-한도와-취소)).

| 재개 입력 | runner 입력 |
| --- | --- |
| 메시지(`submit_message`) | `{ kind: 'message', text }` |
| 메시지가 보여 준 선택지 문구 하나와 같다 | `{ kind: 'choice', caseId, procedureId }`. 아래 [선택지](#선택지) |
| 확인 카드 응답(`submit_form`) | `{ kind: 'confirmation', caseId, actionId, version, decision, changes? }`. 값은 모두 응답의 `formData` 에서 옮긴다 |
| 대화 종료(`end_conversation`) | runner 를 부르지 않고 `user_ended` 포트로 끝낸다. 진행 중인 요청 건은 상태를 그대로 내보낸다. 추적에는 노드가 `node_end` 이벤트 하나만 남기고 마지막 노드 출력과 같은 트랜잭션으로 저장한다. LLM 호출 기록은 늘지 않는다 |

최신 승인 버전을 읽고 이전 버전에서 넘어오는 일은 runner 가 한다([요청 건과 절차 진행](../CLE-SOP/CLE-SOP-TURN-CASE.md#승인-버전-이행-0단계)). 노드는 3단계 확인에만 최신 승인 버전을 읽는다.

### 턴 맥락

| 필드 | 값 |
| --- | --- |
| `nodeId` · `nodeExecutionId` · `workflowId` · `executionId` · `workspaceId` | 호출하는 실행 맥락에서 매 턴 다시 넣는다. 체크포인트에서 읽지 않는다 |
| `dryRun` | `variables.__dryRun` |
| `signal` | 엔진이 노드 취소 신호(`context.abortSignal`)를 넘기는 경우에만 싣는다. 지금은 넘기는 쪽이 없다([시간 한도와 취소](#시간-한도와-취소)) |
| `principal` | 엔진이 노드 핸들러 맥락의 `principal` 필드로 넘긴 `{ userId, method, source }`. 넘기지 않았으면 없음 |
| `connections` | 노드 설정의 연결 맵. 서비스 유형마다 `{ integrationId, fromExpression: false }` 로 넘긴다. 연결 필드는 리터럴만 받으므로 `fromExpression` 은 늘 false 다. Cafe24 연결에는 연결 행의 평문 `mall_id` 열([통합 데이터와 흐름](../CLE-INT/CLE-INT-DATA.md))을 `mallId` 로 더한다. 열이 비었으면 `mallId` 를 넣지 않고 실행기가 대조할 때 막는다([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)). 매 턴 다시 읽고 자격 증명은 풀지 않는다. 타입은 [SOP 도구 실행기 입력](../CLE-SOP/CLE-SOP-TOOL.md#입력)이 정한다 |
| `limits` | 노드 설정 셋(`maxTransitionsPerTurn` · `maxTurns` · `toolTimeoutSec`)과 서버 설정 `SOP_*` |
| 모델 | 판단용 설정 · 모델, 응답 작성용 설정 · 모델. 응답 작성용이 비면 판단용 |

runner 포트(LLM · 도구 · 승인 버전 · 임베딩 · 추적)는 노드 모듈이 만들어 넘긴다([한도 · 체크포인트 · 모듈 경계](../CLE-SOP/CLE-SOP-TURN-RESIL.md#모듈-경계)).

`principal` 은 엔진이 만든다.

- 엔진은 검증을 마친 실행 입력의 최상위 `identity` 에서 `verified` 가 `true` 일 때만 `{ userId, method, source }` 를 만들어 노드 핸들러 맥락의 `principal` 필드로 넘긴다. 그 밖에는 넘기지 않는다. `identity` 의 모양과 채우는 규칙은 [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md)이 정한다.
- `source` 는 `identity.source`(회원 ID 출처)를 그대로 옮긴 값이고 출처가 없으면 `null` 이다([회원 ID 출처](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md#회원-id-출처)). Cafe24 바인딩의 출처 대조는 도구 실행기가 한다([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)).
- SOP 노드 핸들러는 이 값을 그대로 턴 맥락에 넣고 `$trigger` · triggerData 는 직접 읽지 않는다([표현식 변수](../CLE-WF/CLE-WF-EXPR-VARS.md#sop-노드의-principal-은-엔진이-넘긴다)).
- principal 과 연결 맵은 재개 체크포인트에 넣지 않는다. 엔진과 노드가 재개할 때마다 실행 입력과 노드 설정에서 다시 만든다.

## 실시간 이벤트

노드는 AI 에이전트 멀티턴과 같은 메시지 이벤트를 보낸다. 응답 이벤트(`execution.ai_message` · 후속 `execution.waiting_for_input`)는 그 턴의 저장이 커밋된 뒤에 나간다. 커밋 뒤 발행이 실패해도 턴은 실패로 돌리지 않는다.

| 이벤트 | 보내는 때 | 내용 |
| --- | --- | --- |
| `execution.user_message` | 메시지로 재개할 때 runner 를 부르기 전. 엔진의 재개 관문이 보낸다 | 고객 메시지. 선택지 버튼도 문구를 메시지로 보내므로 같다. 확인 카드 응답(`submit_form`)과 대화 종료에는 보내지 않는다 |
| `execution.ai_message` | 응답이 있는 턴이 끝날 때 한 번. 대기 · 포트 · `error` 모두 | `message` 는 그 턴의 응답, `messages` 는 대화 스냅샷이다. `source` 는 모두 `live` 다. 이 노드는 대화 스레드를 앞에 주입하지 않는다. `metadata.model` 은 판단용 모델, `llmCalls` 는 그 턴의 LLM 호출 기록이다. `presentations` 는 없다 |
| `execution.sop_trace` | 추적 이벤트를 저장한 턴마다 한 번. 대화 종료의 `node_end` 도 포함 | 그 턴의 추적 이벤트 묶음. 내부 WebSocket 전용이다([추적 이벤트](../CLE-SOP/CLE-SOP-EVAL-TRACE.md#실시간-전달)) |

- `execution.tool_call_started` · `execution.tool_call_completed` 는 보내지 않는다. 도구 호출은 `execution.sop_trace` 의 `tool_call` 이벤트로만 보인다.
- 웹채팅은 SSE 의 `execution.ai_message` 로 응답을 보이고 확인 카드 · 선택지는 `execution.waiting_for_input` 으로 받는다. `llmCalls` 는 외부 표면에서 빠진다.
- 두 메시지 이벤트의 필드는 [AI 대화 턴 이벤트](../CLE-API/CLE-API-WS-EVENTS-AITURN.md)를 따른다.

## 재개 체크포인트

| 필드 | 내용 |
| --- | --- |
| `sopStateVersion` | runner 상태 형식 버전 |
| `state` | runner 가 돌려준 상태. `lastVersion` · `cases` · `locks` · `counters` · `history` · `pendingInput` |
| `sessionId` | 대화 ID |
| `tokens` | 입력 · 출력 · 합계 · thinking 토큰 누적 |
| `turnDebugHistory` | 최근 50턴의 LLM 호출 기록 |

- 넣지 않는 것: 실행 식별 필드, principal, 연결 맵, 모델 설정, 절차집 본문, 자격 증명.
- 실행 엔진의 체크포인트 허용 목록에 `sop_agent` 와 위 필드를 올린다. 올리지 않으면 재개가 `RESUME_INCOMPATIBLE_STATE` 로 거절된다([입력 대기와 재개](../CLE-EXEC/CLE-EXEC-STATE-RESUME.md)).
- `sopStateVersion` 은 엔진이 체크포인트에 함께 싣는 `CHECKPOINT_SCHEMA_VERSION` 과 따로 센다. runner 상태 형식이 바뀔 때만 올린다([입력 대기와 재개](../CLE-EXEC/CLE-EXEC-STATE-RESUME.md)).
- 크래시 재구동은 엔진의 `resumed` 스냅샷에서 그 턴을 처음부터 다시 돌린다. 턴 입력은 스냅샷의 `output.interaction` 에서 [턴 처리](#턴-처리) 2단계 규칙으로 다시 만든다([크래시 재구동](../CLE-SOP/CLE-SOP-TURN-RESIL.md#크래시-재구동)). 스냅샷이 없으면 노드가 첫 진입부터 다시 시작하고 새 `sessionId` 를 만든다.

## 재시도

- 재개 턴이 재시도할 수 있는 에러로 끝나면 턴 전 상태와 그 턴의 입력을 `_retryState` 로 남긴다. 노드 실행과 실행은 `failed` 로 끝난다. AI 에이전트 노드와 같은 규칙이다([AI 에이전트 노드 출력 — 멀티턴](CLE-NODE-AGENT-OUTPUT-MULTI.md)).
- `execution.retry_last_turn` 이 오면 그 상태와 입력으로 턴을 다시 돌린다. `_retryState` 의 만료 시각이 지났거나 이미 썼으면 `RETRY_STATE_NOT_FOUND` 다. 만료 시각은 [WS 명령](../CLE-API/CLE-API-WS-EVENTS-COMMANDS.md)의 TTL 을 따른다(기본 60분, `AI_RETRY_STATE_TTL_MINUTES`).
- 다시 돌린 턴의 생성 · 수정 호출은 같은 실행 키를 쓴다. 중복 실행은 실행기가 막는다([한도 · 체크포인트 · 모듈 경계](../CLE-SOP/CLE-SOP-TURN-RESIL.md#실행-키)).

## 에러 코드

| 코드 | 언제 | `retryable` |
| --- | --- | --- |
| `SOP_BOOK_NOT_FOUND` | 절차집이 없거나 지워졌다 | false |
| `SOP_BOOK_NOT_APPROVED` | 승인 버전이 없다 | false |
| `SOP_CONNECTION_MISSING` | 필요한 연결이 없거나 쓸 수 없다. `details.service` 와 `details.cause`(`not_set` · `not_found` · `type_mismatch` · `base_url_missing`) | false |
| `SOP_TURN_FAILED` | runner 가 분류되지 않은 예외를 던졌다. 원문 메시지는 서버 로그에만 남긴다 | false |

턴 결과가 `error` 면 LLM 에러 분류를 AI 노드의 기존 코드로 옮긴다. 분류 원문은 `details.llmErrorClass` 에 싣는다.

| LLM 에러 분류 | 코드 | `retryable` |
| --- | --- | --- |
| `rate_limit` | `LLM_RATE_LIMIT` | true. 제공자가 알려 주면 `retryAfterSec` |
| `unavailable` | `LLM_CALL_FAILED` | true |
| `timeout` | `LLM_CALL_FAILED` | true |
| `empty_reply` | `LLM_RESPONSE_INVALID` | true |
| `quota` | `LLM_CALL_FAILED` | false |
| `auth` | `LLM_CALL_FAILED` | false |
| `invalid_request` | `LLM_CALL_FAILED` | false |

- `error` 출력에도 그때까지의 `output.result` 를 함께 싣는다. 실패한 노드 실행의 출력에서 요청 건 상태를 볼 수 있다([AI 노드 공통 — 출력 형태](CLE-NODE-AI-COMMON-OUTPUT.md#출력-형태)).
- 턴 처리가 만든 고정 안내를 마지막 `ai_assistant` 항목으로 남긴다. 고객은 응답 없이 끊기지 않는다.
- 새 `SOP_*` 코드는 [에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md)에 올린다.
- 체크포인트를 읽을 수 없는 재개는 노드 에러 코드 없이 끝난다([턴 처리](#턴-처리) 1단계).

### 도구 실행기 코드

도구 실행기 코드(`SOP_TOOL_*`)는 `output.error.code` 로 쓰지 않는다. 도구 호출이 실패해도 노드는 `error` 포트로 가지 않기 때문이다. 코드는 아래 두 곳에 남는다.

| 남는 곳 | 내용 |
| --- | --- |
| 처리 넘김 출력 | 도구 실패가 넘김 사유를 만들었으면 `output.result.handoff.detail` 에 `errorClass` 와 실행기 `code` 를 싣는다. `tool_failed` 가 대표이고 `rejected` 뒤의 `unavailable`, `not_found` · `invalid_input` 뒤의 `validation_failed` 도 같다 |
| 추적 이벤트 `tool_call` | 호출마다 분류 · 코드 · 소유자 확인 · 외부 호출 기록. 「절차 추적」 탭이 보여 준다 |

- 코드 목록과 분류는 [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드)가 정본이다. 메시지는 코드마다 정한 고정 문장이고 외부 응답 원문은 싣지 않는다.
- 코드별 한국어 화면 표기는 아직 없다(미구현). 카탈로그 등록은 [에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md)에서 한다.
- `not_found` 는 없는 대상과 남의 대상을 가리지 않는다. 처리 넘김 출력에도 `owner` · `calls` 는 싣지 않는다. 둘은 추적 이벤트에만 있다.

## 시간 한도와 취소

이 노드의 턴은 모두 재개 턴이다. 첫 진입에서는 턴 처리를 부르지 않기 때문이다. 엔진은 재개 턴에 노드 취소 신호를 넘기지 않는다([노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md#신호를-만드는-쪽) 규칙 9). AI 에이전트 노드의 멀티턴 재개와 같다.

- **턴 시작**: 엔진의 재개 경로는 턴을 돌리기 전에 턴 경계 취소 확인(`assertExecutionNotCancelled`)을 부른다. 실행이 이미 `cancelled` 면 턴을 돌리지 않고 노드 실행을 `cancelled` 로 표시한다. 이 확인은 턴 실패를 `failed` 로 마감하는 처리 바깥에 둔다. 안에 두면 취소가 실패로 잘못 분류된다([DB 관측 취소 가드](../CLE-EXEC/CLE-EXEC-CANCEL-DBGUARD.md#db-관측-취소-가드) 규칙 12).
- **도구 호출**: 노드는 `toolTimeoutSec` 을 한도로 넘긴다. runner 는 시한 신호를 만든다. 엔진이 노드 취소 신호를 넘기는 경우에는 둘을 묶어 실행기에 넘긴다([확인 · 실행 · 처리 넘김](../CLE-SOP/CLE-SOP-TURN-HITL.md#실행-6단계)). 시한으로 끊긴 호출의 분류는 [시한과 취소](../CLE-SOP/CLE-SOP-TOOL-CALL.md#시한과-취소)가, 최댓값과 대상 잠금 시간의 관계는 [설정과 포트](CLE-NODE-SOP-CONFIG.md#설정-필드)가 정한다.
- **LLM 호출**: 호출 하나의 시한은 서버 설정 `SOP_LLM_CALL_TIMEOUT_MS`(기본 60초)다. [AI 노드 공통](CLE-NODE-AI-COMMON.md#llm-호출-경로별-타임아웃)의 경로별 표에 이 노드의 줄이 있다.
- **실행 시간**: 턴 처리 시간은 실행 활성 시간에 쌓이고 기다리는 시간은 쌓이지 않는다. 한도에 닿으면 실행 엔진이 실행을 실패로 끝내고 노드 포트로는 나가지 않는다([실행 시간 한도](../CLE-EXEC/CLE-EXEC-WORKER-LIMIT.md)).
- **진행 중인 턴**: 실행 중지 · 실행 시간 한도 · 안전 종료 어느 것도 진행 중인 턴을 끊지 않는다. 턴은 LLM 호출 시한과 도구 호출 시한 안에서 끝까지 돈다. 그 사이 쓰기 도구 요청이 나갈 수 있다. 같은 쓰기가 두 번 나가는 것은 실행 키와 대상 잠금이 막는다([진행 중인 턴과 실행 종결](../CLE-SOP/CLE-SOP-TURN-RESIL.md#진행-중인-턴과-실행-종결)).
- **종결 뒤 저장**: 턴 끝의 [턴 처리](#턴-처리) 7단계 저장은 park · 재개 짝 전이의 종결 가드를 거친다([DB 관측 취소 가드](../CLE-EXEC/CLE-EXEC-CANCEL-DBGUARD.md#db-관측-취소-가드) 규칙 13). 실행이 이미 종결됐으면 저장은 반영되지 않는다. 노드 실행과 실행의 상태는 엔진 규칙(같은 문서 규칙 10 · 12 · 13, [실행 시간 한도](../CLE-EXEC/CLE-EXEC-WORKER-LIMIT.md))을 따른다.
- **취소 신호**: 앞으로 엔진이 신호를 넘길 때의 계약이다. 턴 맥락의 신호가 중단되면 runner 는 새 LLM · 도구 호출을 시작하지 않는다. 실행기는 시한이 아닌 중단에 결과를 만들지 않고 취소 예외를 다시 던진다. 노드는 `AbortError` 를 던지고 엔진이 노드 실행을 `cancelled` 로 기록한다. `error` 포트로 가지 않는다([AI 노드 공통](CLE-NODE-AI-COMMON.md#규칙)).

## dry-run

용어는 [용어 사전 — 실행](../CLE-GLOSSARY-EXEC.md)을 따른다.

- 노드는 dry-run 실행에서도 대화를 그대로 진행한다. `variables.__dryRun` 을 턴 맥락의 `dryRun` 으로 넘기기만 한다.
- 실행기는 [연동 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)을 `dryRun: 'writes'` 로 부른다. 읽기는 실제로 부르고 쓰기는 외부로 보내지 않고 모의 응답을 runner 에 돌려준다([외부 호출 기록](../CLE-SOP/CLE-SOP-TOOL.md#외부-호출-기록)). runner 는 그 action 을 요청 건 출력의 `outcome: 'mocked'` 로 남긴다.
- 모의 응답으로 대신한 호출은 호출 기록과 활동 로그를 남기지 않는다.
- LLM 은 dry-run 에서도 실제로 부른다. AI 노드와 같다. 그래서 노드는 부수효과 노드 표시(`supportsDryRun`)를 하지 않는다([재실행 — dry-run](../CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md#부수효과-판정)).
- 재실행 창의 안내에서 SOP 노드는 부수효과 노드 수에 들지 않고 MCP 서버를 연결한 AI 에이전트 노드와 같은 줄에서 센다([재실행 화면](../CLE-EXEC/CLE-EXEC-RERUN-UI.md)). 표시가 없다는 이유로 dry-run 재실행을 거절하지 않는다.

## 사용량 기록

- LLM 호출마다 `llm_usage_log` 에 한 행을 남긴다. `node_execution_id` 는 그 턴의 턴 맥락 `nodeExecutionId` 다. 크래시 재구동으로 행이 바뀌면 그 뒤 호출은 새 행의 ID 로 남는다. 한 대화의 비용은 [SOP 추적과 평가](../CLE-SOP/CLE-SOP-EVAL.md)가 대화의 노드 실행 ID 를 모아 더한다.
- 호출 종류에 SOP 노드 줄을 더한다([LLM 사용량 기록](../CLE-AI/CLE-AI-USAGE.md)).
- 외부 서비스 호출의 사용량은 [연동 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)이 남긴다. 활동 로그는 SOP 노드 실행에 귀속된다([활동 로그](../CLE-SOP/CLE-SOP-TOOL-CALL.md#활동-로그)).

## 확인 카드

### 대기 출력

턴 결과가 확인 대기면 대기 표면 `sop_confirmation` 으로 기다린다. `meta.interactionType` 이 `sop_confirmation` 이고 카드는 `conversationConfig.pendingConfirmations` 에 싣는다. 카드를 보여 준 요청 건이 여럿이면 요청 건을 만든 순서로 모두 싣는다.

```ts
interface SopPendingConfirmation {
  caseId: string;
  actionId: string;              // 보류 action ID. 응답 formData 의 actionId
  version: number;               // 카드를 만든 승인 버전
  procedureName: string;
  actionKind: 'create' | 'update' | 'delete';
  level: 'confirm' | 'approve';
  raisedBy?: string;             // 수준을 올린 이유
  summary: string | null;        // null 이면 요약 없음 표시
  values: Array<{
    name: string; label: string; value: unknown; source: string;
    aiGenerated: boolean;        // llm-composed · user-classified
    needsCheck: boolean;         // 의미 검증에서 떨어진 글
    editable: boolean;
  }>;
}
```

- 카드 내용은 턴 처리가 만든 보류 action 에서 옮긴다([확인 · 실행 · 처리 넘김](../CLE-SOP/CLE-SOP-TURN-HITL.md#확인-카드)). 노드는 값을 더하거나 고치지 않는다.
- `actionId` 는 턴 처리의 보류 action ID 다. 쓰기 action 실행 키의 `pendingActionId` 와 같은 값이다([한도 · 체크포인트 · 모듈 경계](../CLE-SOP/CLE-SOP-TURN-RESIL.md#실행-키)).
- `editable` 은 출처가 `user` · `user-classified` · `llm-composed` · `default` 인 값이다. `api` · `previous-output` 값은 고칠 수 없다.
- 카드를 기다리는 동안 메시지 입력은 열려 있다. 메시지가 오면 보통 턴으로 처리한다.

### 응답

| 항목 | 값 |
| --- | --- |
| 명령 | `execution.submit_form`. WS 페이로드는 `{ executionId, formData }` 이고 `toolCallId` 는 없다([WebSocket 명령](../CLE-API/CLE-API-WS-EVENTS-COMMANDS.md)) |
| `formData` | `{ decision: 'confirm' \| 'cancel' \| 'modify', caseId, actionId, version, changes? }`. `caseId` · `actionId` · `version` 은 응답하는 카드의 값을 그대로 싣는다. `changes` 는 `modify` 일 때만 받고 `editable` 값의 이름과 새 값이다 |
| 재개 페이로드 | `{ type: 'form_submitted', formData }` |
| `output.interaction` | `{ type: 'form_submitted', data: { decision, caseId, actionId, version, changes?, via: 'sop_confirmation' }, receivedAt }`. 노드 출력 규약의 폼 제출 형태를 따른다([노드 출력 규약 — 포트 · 흐름 상태 · 에러](../CLE-NODE/CLE-NODE-OUTPUT-FLOW.md#45-interactiondata-형태)) |

- 형식은 명령 경계에서 검사한다. `decision` 이 세 값 밖이거나 `caseId` · `actionId` · `version` 이 없거나 필드 타입이 맞지 않으면 명령을 거부한다.
- 어느 카드에 대한 응답인지는 `formData` 의 세 키로만 정한다. 노드와 엔진은 대기 중인 카드에서 빠진 키를 채우지 않는다.
- `output.interaction.data` 에는 카드 응답 키(`decision` · `caseId` · `actionId` · `version`, `modify` 일 때 `changes`)만 옮긴다. runner 가 받은 입력과 같은 값이다. 다음 노드와 실행 기록에서 고객의 답과 고친 값을 볼 수 있고 크래시 재구동은 이 값으로 runner 입력을 다시 만든다([크래시 재구동](../CLE-SOP/CLE-SOP-TURN-RESIL.md#크래시-재구동)).
- 보류 중인 카드가 하나도 없으면 턴을 돌리지 않고 지금 대기를 그대로 둔다.
- 카드는 있지만 요청 건 · 보류 action · 승인 버전 가운데 하나라도 다르면 runner 가 실행하지 않고 지금 카드를 다시 보여 준다([확인 · 실행 · 처리 넘김 — 카드 응답](../CLE-SOP/CLE-SOP-TURN-HITL.md#카드-응답)). 노드는 응답을 그대로 넘긴다.
- 고객이 고른 버튼의 문구(「확정」 · 「취소」 · 「수정」)를 `ai_user` 항목으로 남긴다.

### 표면별 표시와 응답

| 표면 | 표시 | 응답 |
| --- | --- | --- |
| 편집기 실행 패널 | 마지막 응답 말풍선 아래 카드. 값 표, AI 작성 · 확인 필요 표시, 확정 · 취소 · 수정 버튼 | 수정은 `editable` 값을 그 자리에서 고치게 한다. 모두 `submit_form` |
| 웹채팅 | EIA 상태 · SSE 의 `ai_conversation` 맥락에 실린 `pendingConfirmations` 로 같은 카드 | EIA 명령 `submit_form`. `formData` 는 위와 같다 |
| Slack · Telegram · Discord | 카드 문구와 확정 · 취소 네이티브 버튼 | 어댑터가 버튼 클릭을 위 `formData` 의 `submit_form` 으로 바꾼다. 1단계에는 수정 버튼이 없다 |
| 버튼을 보낼 수 없는 채널 | 카드 문구와 「이 채널에서는 확정할 수 없습니다」 안내 | 없음. 텍스트 답은 확정이 아니다 |

- 외부 표면(EIA 상태 조회 · SSE · 알림 웹훅)에는 대기 표면을 `ai_conversation` 으로 합쳐 내보낸다. 외부 표면의 표면 값은 늘지 않는다. 대기 유형 등록과 합치는 규칙은 [인터랙션 타입 레지스트리](../CLE-IX/CLE-IX-TYPES.md)에 올린다.
- 채널 렌더러가 카드를 그리는 방법은 [채팅 채널 어댑터 규약](../CLE-CHAT/CLE-CHAT-ADAPTER.md)에, 위젯 화면은 [웹채팅 아키텍처](../CLE-WEBCHAT/CLE-WEBCHAT-ARCH.md)에 올린다.
- 카드 문구는 고객에게 보이므로 합쇼체다. 편집기 버튼 이름도 위젯과 같은 문구를 쓴다.

## 선택지

턴 결과가 선택 대기면 `ai_conversation` 으로 기다리고 선택지를 `conversationConfig.pendingChoices` 에 싣는다. 확인 카드와 함께 뜨면 표면은 `sop_confirmation` 이다. 카드 응답은 `submit_form`, 고르기는 `submit_message` 로 온다. 턴은 먼저 온 입력으로 한 번 돌고 다음 대기는 그 결과로 정한다.

```ts
interface SopPendingChoice {
  caseId: string;
  options: Array<{ procedureId: string; label: string }>;
}
```

- 편집기 · 웹채팅 · 버튼을 지원하는 채널은 선택지를 버튼으로 보인다. 버튼을 누르면 그 문구를 보통 메시지로 보낸다.
- 노드는 메시지 원문의 앞뒤 공백을 지운 값이 보여 준 선택지 문구 하나와 같으면 `{ kind: 'choice', caseId, procedureId }` 로 넘긴다. 같은 문구가 두 요청 건에 있으면 바꾸지 않고 메시지로 넘긴다.
- 문구가 다르면 메시지로 넘긴다. runner 가 보여 준 후보 안에서만 분류한다([요청 건과 절차 진행](../CLE-SOP/CLE-SOP-TURN-CASE.md#선택지와-답)).
- 버튼이 없는 채널에서도 고객이 문구를 그대로 쓰면 같은 길로 간다.

## Rationale

### 확인 카드는 새 대기 표면으로 둔다

결정일: 2026-12-03

확인 카드 대기를 `ai_conversation` 의 하위 상태 `sop_confirmation` 으로 둔다. AI 에이전트의 폼 렌더(`ai_form_render`)와 같은 방식이다.

- 카드 응답은 메시지와 다른 명령(`submit_form`)으로 온다. 대기 표면이 달라야 명령 허용 판정과 채널 렌더러가 카드를 알아본다.
- 외부 표면에서는 `ai_conversation` 으로 합치므로 웹채팅과 EIA 의 표면 값은 늘지 않는다.
- 기각: Presentation 노드의 버튼 응답(`click_button`). 버튼 정의와 대기 유형 `buttons` 가 노드 설정에 묶여 있고 카드의 요청 건 · 보류 action · 버전 키를 실을 자리가 없다.
- 기각: 새 명령을 만드는 안. EIA · 채널 · 웹채팅 세 곳에 명령 경로를 새로 열어야 한다.

### 카드 응답은 formData 에 카드 키를 모두 싣는다

결정일: 2026-12-03

확인 카드 응답의 `formData` 에 요청 건 ID · 보류 action ID · 승인 버전을 모두 싣는다.

- `execution.submit_form` 의 WS 페이로드에는 `toolCallId` 가 없다. 2026-06-10 에 없앴다([WebSocket 명령](../CLE-API/CLE-API-WS-EVENTS-COMMANDS.md)). 카드를 가리킬 자리는 `formData` 뿐이다.
- 카드가 여럿 떠 있으면 대기 중인 카드만 보고 어느 카드인지 정할 수 없다. 옛 카드의 응답이 새 카드에 적용되면 고객이 보지 않은 값으로 실행한다.
- 기각: `toolCallId` 에 `actionId` 를 싣는 안. WS 명령 계약에 없는 필드라 다시 들여야 하고 EIA · 채널 경로도 따라 바꿔야 한다.
- 기각: 서버가 대기 중인 카드에서 빠진 키를 채우는 안. 위 둘째 이유로 받지 않는다.

### 선택지는 문구 일치로 구조화된 응답을 만든다

결정일: 2026-12-03

선택지 버튼은 문구를 보통 메시지로 보낸다. 노드가 보여 준 문구와 똑같으면 구조화된 고르기 응답으로 바꾼다.

- 선택 대기는 입력 대기라서 표면이 `ai_conversation` 그대로다. 새 명령이나 표면이 필요 없다.
- 버튼을 누르면 문구가 정확히 같으므로 LLM 분류 없이 고른 절차가 정해진다. 버튼이 없는 채널에서도 같은 문구를 쓰면 같다.
- 기각: 선택지에도 `submit_form` 을 쓰는 안. 이 노드에서 `submit_form` 의 `formData` 는 확인 카드의 키와 확정 · 취소 · 수정이라는 재개 뜻을 싣는다. 선택지 응답까지 실으면 같은 명령의 뜻이 둘이 되고 버튼이 없는 채널의 텍스트 답과도 길이 갈린다.
- 기각: 버튼 문구도 늘 LLM 으로 분류하는 안. 답이 정해진 입력에 LLM 호출을 쓴다.

### LLM 에러는 기존 AI 노드 코드로 낸다

결정일: 2026-12-03

- 같은 워크플로우의 AI 에이전트와 SOP 노드가 같은 장애에 같은 코드를 낸다. Switch 로 에러를 나누는 워크플로우가 두 노드를 따로 다루지 않아도 된다.
- 재시도 여부는 `retryable` 이 이미 나타낸다.
- 기각: `SOP_LLM_*` 코드 일곱 개를 만드는 안. 카탈로그와 번역만 늘고 받는 쪽이 할 수 있는 일은 같다.

### 도구 실행기 코드는 error 포트 코드로 쓰지 않는다

결정일: 2026-12-03

- 도구 실패에 어떻게 반응할지는 턴 처리가 분류로 정한다. 다시 묻거나 대체 절차로 가거나 처리를 넘긴다. 노드가 `error` 포트로 끝내면 고객이 말한 값이 넘김 결과에 남지 않는다.
- 처리를 이어 받는 담당자는 `detail` 의 코드로 연결 재인증 · 권한 · 바인딩 가운데 무엇을 고칠지 안다.
- 기각: `auth` 분류만 `error` 포트로 보내는 안. 실행기가 구성 문제도 결과로 돌려주기로 한 까닭([구성 문제도 결과로 돌려준다](../CLE-SOP/CLE-SOP-TOOL.md#구성-문제도-결과로-돌려준다))과 어긋난다.
- 기각: 노드가 코드를 새 이름으로 바꿔 싣는 안. 실행기 코드표와 이름이 둘이 된다.

### 추적은 턴 끝 저장과 같은 트랜잭션에 넣는다

결정일: 2026-12-03

- 실행 엔진은 노드 출력을 대기 지점, 포트 출력, 턴 에러의 실패 마감에서만 쓴다. 같은 트랜잭션이면 체크포인트 · 노드 출력 · 추적이 서로 어긋나지 않는다.
- runner 는 DB 를 쓰지 않는다. 턴 중간 저장을 하려면 runner 포트가 저장소에 닿아야 한다.
- 끊긴 턴의 기록이 남지 않는 대가가 있다. 상태를 바꾸는 호출이 두 번 나가지 않게 하는 일은 실행기의 호출 기록이 따로 맡는다.
- 기각: 이벤트마다 바로 저장하는 안. 크래시 재구동이 그 턴을 처음부터 다시 돌리면 같은 이벤트가 두 번 남는다.

### 응답은 AI 에이전트와 같은 메시지 이벤트로 보낸다

결정일: 2026-12-03

- 웹채팅 · EIA 알림 웹훅 · 편집기 대화 화면이 이미 `execution.ai_message` 로 응답을 받는다. 같은 이벤트를 쓰면 표면마다 새 매핑을 만들지 않는다.
- 도구 호출의 인자 출처와 소유권 판정은 `execution.tool_call_*` 의 필드에 들어가지 않는다. 그 정보는 내부 전용 `execution.sop_trace` 에 있다.
- 기각: SOP 전용 응답 이벤트를 만드는 안. SSE · 알림 웹훅 · 위젯에 이벤트 매핑을 하나씩 더해야 한다.
- 기각: 응답을 `execution.sop_trace` 에만 싣는 안. 그 이벤트는 외부로 나가지 않아 웹채팅이 응답을 받지 못한다.

### 재개 턴의 취소는 턴 경계에서 처리한다

결정일: 2026-12-04

SOP 재개 턴은 AI 노드의 멀티턴 재개와 같이 다룬다. 엔진이 넘기는 취소 신호가 없고 실행 중지는 턴 시작 전의 DB 관측이 처리한다. 진행 중인 턴은 끊지 않고 턴 끝 저장을 엔진의 종결 가드에 맡긴다([시간 한도와 취소](#시간-한도와-취소)).

- 재개 턴 신호를 만들 생산자를 새로 두면 엔진 전체가 바뀐다. AI 에이전트 노드의 재개 턴도 같은 상태다.
- 사용자 실행 중지는 첫 턴에도 신호를 만들지 않는다([노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md#신호를-만드는-쪽) 규칙 7). 생산자를 새로 둬도 이 경로는 턴 경계에서 멈춘다.
- 대가로 실행이 끝난 뒤에도 진행 중인 턴은 끝까지 돌고 쓰기 요청이 나갈 수 있다. 길어야 LLM 호출 시한과 도구 호출 시한을 더한 만큼이다. 그 턴의 저장은 종결 가드에 막혀 반영되지 않는다.
- 기각: SOP 노드만 재개 턴 신호 생산자를 두는 안. 생산자 도입은 AI 노드와 함께 따로 다룬다.

### 핸들러는 엔진이 만든 principal 만 받는다

결정일: 2026-12-04

엔진이 검증된 실행 입력의 `identity` 로 `principal` 을 만들어 노드 핸들러 맥락의 필드 하나로 넘긴다. SOP 노드 핸들러는 `$trigger` · triggerData 를 읽지 않는다.

- 실행 컨텍스트 규약은 핸들러가 읽는 표면을 최소로 둔다. triggerData 는 표현식 resolver 만 쓰는 출처다([표현식 변수](../CLE-WF/CLE-WF-EXPR-VARS.md#sop-노드의-principal-은-엔진이-넘긴다)). 엔진이 좁은 필드 하나만 넘기면 이 원칙의 예외가 그 필드 하나로 그친다.
- 넘기는 값은 서버가 서명을 검증해 채운 것뿐이다. 고객이 보낸 요청 원문은 핸들러에 닿지 않는다.
- 기각: 핸들러가 triggerData 에서 `identity` 를 읽는 안. 핸들러가 요청 원문 전체에 닿고 다른 노드도 같은 길을 쓰게 된다.

### 카드와 선택지가 함께 있는 대기

결정일: 2026-12-11

- 한 턴에 카드와 선택지가 함께 생길 수 있다. 대기 표면은 하나만 고를 수 있어 카드를 잃지 않도록 `sop_confirmation` 을 고른다. 선택지를 빼면 고객이 고를 수 없어 함께 싣는다(NERV Task `CLE-T-1P8H31`).
- 재개 스냅샷의 `output.interaction.data` 를 카드 응답 키로 좁혀 클라이언트가 보낸 다른 키가 다음 노드 입력과 실행 기록으로 흘러가지 않게 한다. 크래시 재구동이 만드는 runner 입력과도 같은 값이 남는다.
