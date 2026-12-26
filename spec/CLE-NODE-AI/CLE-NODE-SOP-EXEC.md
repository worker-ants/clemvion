---
id: "CLE-NODE-SOP-EXEC"
title: "SOP 에이전트 노드 — 실행"
type: "design"
version: 22
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-SOP"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI", "CLE-NODE-SOP"]
area: "CLE-NODE-AI"
content_hash: "45d68790778302d91d16790643bdb0142c1caeb24f8c87d6f9059450a3981689"
read_as: "approved_fallback"
task: "CLE-T-9DF775"
source_paths: []
mirror_sha256: "f4023058bc3476ee2d759c26a55b339dfea90ac4d23f53cfce40bf6ac9167df5"
etag: "sha256-7e0ff9133f52dc297a7a2af2c4583ac9a76dd95e6d95b8a11e355e046d880a69"
---
## 개요

이 문서는 [SOP 에이전트 노드](CLE-NODE-SOP.md)의 하위 문서로 노드가 실행되는 순서를 정한다. 이 문서가 맡는 요구사항은 부모 문서의 「하위 문서」 절에 있다.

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
  N->>N: 절차집 · 연결 · 워크플로우 확인, sessionId 생성
  alt 이어받을 고객 메시지가 없음
    N-->>E: waiting_for_input (ai_conversation)
    S->>E: 메시지 · 카드 응답
  else 이어받을 고객 메시지가 있음
    N-->>E: 대기에 들어가지 않고 그 메시지로 첫 턴 요청
  end
  E->>N: 턴 (체크포인트, 입력, principal · identity · outOfScopePortConnected)
  N->>N: 입력 변환, 절차집 · 연결 · 워크플로우 재확인
  N->>R: runTurn(state, input, ctx, ports)
  R-->>N: state · reply · outcome · trace
  alt 기다리는 턴 결과
    N-->>E: waiting_for_input (ai_conversation 또는 sop_confirmation)
  else 끝나는 턴 결과
    N-->>E: completed · handoff · user_ended · max_turns · out_of_scope 포트
  else 턴 에러
    N-->>E: 턴 에러 (엔진이 failed 로 마감)
  end
```

## 첫 진입

노드에 처음 들어오면 아래 순서로 확인한다. 하나라도 실패하면 대기에 들어가지 않고 `error` 포트로 나간다.

1. `procedureBookId` 의 절차집이 같은 워크스페이스에 있는지 본다. 없거나 지워졌으면 `SOP_BOOK_NOT_FOUND`.
2. 승인 버전이 하나라도 있는지 본다. 없으면 `SOP_BOOK_NOT_APPROVED`.
3. 최신 승인 버전의 `services` 에 있는 서비스 유형마다 `connections` 에 통합이 있고 그 통합이 남아 있으며 유형이 맞는지 본다. HTTP 통합에는 기준 URL(`base_url`)이 있어야 한다. 아니면 `SOP_CONNECTION_MISSING`.
4. 최신 승인 버전에 나오는 이름표마다 워크플로우를 골랐고 이 워크스페이스에 있는지 본다. 아니면 `SOP_WORKFLOW_MISSING`([실행할 때의 확인](CLE-NODE-SOP-WF.md#실행할-때의-확인)).

통과하면 대화 ID `sessionId`(UUID v7)를 만든다. 이어받을 고객 메시지가 있으면 그 메시지로 첫 턴을 돌린다([고객 메시지 이어받기](CLE-NODE-SOP-CARRY.md)). 없으면 LLM 을 부르지 않은 채 `ai_conversation` 입력 대기에 들어간다. 대기 출력은 `output.result.message` 가 빈 문자열이고 `turnCount` 가 0 이다. 첫 인사가 필요하면 앞 노드가 보낸다.

같은 실행에서 이 노드에 다시 들어오면 대화는 새로 시작하고 요청 건 번호만 이어서 센다([다시 들어온 노드](CLE-NODE-SOP-CARRY.md#다시-들어온-노드)).

## 턴 처리

고객 입력으로 재개되면 아래 순서로 턴 하나를 처리한다. 승인 요청의 결정이나 만료를 반영하는 턴([SOP 승인 요청 「결정 턴」](../CLE-SOP/CLE-SOP-APPROVAL.md#결정-턴), 미구현)도 순서가 같다.

1. 재개 체크포인트에서 상태를 꺼낸다. `sopStateVersion` 을 읽을 수 없으면 턴을 돌리지 않고 엔진의 재개 정리를 따른다. 실행은 `cancelled`, 노드 실행은 `failed` 로 끝나고 `error` 포트로 가지 않는다([실행 상태 머신 — Rationale](../CLE-EXEC/CLE-EXEC-STATE.md#rationale), [노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md) 규칙 22).
2. 재개 입력을 runner 입력으로 바꾼다. 규칙은 아래 표다.
3. 첫 진입과 같은 확인을 다시 한다. 대화 도중 절차집이 지워졌거나 새 승인 버전이 노드에 없는 연결 · 워크플로우를 쓰면 같은 에러 코드의 턴 에러로 끝난다.
4. 엔진이 넘긴 `principal` · `identity` · `outOfScopePortConnected` 를 받는다([턴 맥락](#턴-맥락)).
5. 턴 맥락을 만들어 `runTurn` 을 한 번 부른다.
6. 턴 결과를 대기나 포트로 옮긴다([턴 결과와 포트](CLE-NODE-SOP.md#턴-결과와-포트)). 고객 입력과 응답을 대화 스레드에 쌓는다. 이어받은 첫 턴과 결정 턴은 응답만 쌓고 `out_of_scope` 턴은 고객 입력만 쌓는다.
7. 새 상태를 재개 체크포인트로 남긴다. 그 턴의 추적 이벤트와 LLM 호출 기록(`meta.turnDebug`)도 함께 저장한다. 입력 대기면 대기 출력과, 포트로 나가면 마지막 노드 출력과, 턴 에러면 엔진이 노드 실행을 `failed` 로 마감하는 저장과 같은 트랜잭션이다([저장 시점](../CLE-SOP/CLE-SOP-EVAL-TRACE.md#저장-시점)). 턴 결과의 `approvals`(새 승인 요청과 반영 결과)도 이 트랜잭션에 넣는다(미구현). 턴 에러면 반영 결과만 넣는다.

- 대화 종료와 턴 에러를 포함해 노드가 끝나는 저장에서는 남은 승인 요청도 닫는다([SOP 승인 요청 「남은 요청 닫기」](../CLE-SOP/CLE-SOP-APPROVAL.md#남은-요청-닫기), 미구현).
- 턴 중간에는 추적 이벤트도 LLM 호출 기록도 저장하지 않는다. 그래서 프로세스가 죽어 끝나지 못한 턴(크래시)에는 둘 다 남지 않는다. 생성 · 수정 호출의 시작 기록은 실행기가 따로 커밋하므로 남는다([호출 기록](../CLE-SOP/CLE-SOP-TOOL-CALL.md#호출-기록-sop_tool_call)).
- 실행이 종결된 뒤 끝난 턴도 7단계 저장이 종결 가드에 막혀 둘 다 남지 않는다. 호출 기록(`sop_tool_call`)과 `llm_usage_log` 는 남는다([시간 한도와 취소](#시간-한도와-취소)).

| 재개 입력 | runner 입력 |
| --- | --- |
| 메시지(`submit_message`) | `{ kind: 'message', text }` |
| 메시지가 보여 준 선택지 문구 하나와 같다 | `{ kind: 'choice', caseId, procedureId }`. [선택지](CLE-NODE-SOP-CARD.md#선택지) |
| 확인 카드 응답(`submit_form`) | `{ kind: 'confirmation', caseId, actionId, version, decision, changes? }`. 값은 모두 응답의 `formData` 에서 옮긴다 |
| 승인 요청의 결정 · 만료(`sop_approval`, 미구현) | `{ kind: 'approval', approvalRequestId, decision, customerMessage? }`. 큐 메시지에는 `approvalRequestId` 만 있고 나머지는 노드가 승인 요청 행에서 읽는다 |
| 대화 종료(`end_conversation`) | runner 를 부르지 않고 `user_ended` 포트로 끝낸다. 진행 중인 요청 건은 상태를 그대로 내보낸다. 추적에는 노드가 `node_end` 이벤트 하나만 남기고 마지막 노드 출력과 같은 트랜잭션으로 저장한다. LLM 호출 기록은 늘지 않는다 |

최신 승인 버전을 읽고 이전 버전에서 넘어오는 일은 runner 가 한다([요청 건과 절차 진행](../CLE-SOP/CLE-SOP-TURN-CASE.md#승인-버전-이행-0단계)). 노드는 3단계 확인에만 최신 승인 버전을 읽는다.

### 턴 맥락

| 필드 | 값 |
| --- | --- |
| `nodeId` · `nodeExecutionId` · `workflowId` · `executionId` · `workspaceId` | 호출하는 실행 맥락에서 매 턴 다시 넣는다. 체크포인트에서 읽지 않는다 |
| `dryRun` | `variables.__dryRun` |
| `signal` | 엔진이 노드 취소 신호(`context.abortSignal`)를 넘기는 경우에만 싣는다. 지금은 넘기는 쪽이 없다([시간 한도와 취소](#시간-한도와-취소)) |
| `principal` | 엔진이 같은 이름의 필드로 넘긴 `{ userId, method, source }`. 넘기지 않았으면 없음 |
| `identity` | 엔진이 같은 이름의 필드로 넘긴 실행 입력의 `identity`. 검증 실패의 `reason` 까지 그대로이고 없으면 `null`. runner 는 [`turn_start` 추적](../CLE-SOP/CLE-SOP-EVAL-TRACE.md#이벤트-종류와-필드)에만 싣는다 |
| `connections` | 노드 설정의 연결 맵. 서비스 유형마다 `{ integrationId, fromExpression: false }` 로 넘긴다. 연결 필드는 리터럴만 받으므로 `fromExpression` 은 늘 false 다. Cafe24 연결에는 연결 행의 평문 `mall_id` 열([통합 데이터와 흐름](../CLE-INT/CLE-INT-DATA.md))을 `mallId` 로 더한다. 열이 비었으면 `mallId` 를 넣지 않고 실행기가 대조할 때 막는다([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)). 매 턴 다시 읽고 자격 증명은 풀지 않는다. 타입은 [SOP 도구 실행기 입력](../CLE-SOP/CLE-SOP-TOOL-IFACE.md#입력)이 정한다 |
| `knowledgeBase` | 노드 설정의 지식 저장소 `{ id, threshold }`. 고르지 않았으면 null. 매 턴 다시 읽으므로 대화 도중 저장소를 바꾸면 다음 턴부터 새 저장소에서 찾는다([지식 저장소](CLE-NODE-SOP-KB.md)) |
| `workflows` | 노드 설정의 이름표 → 워크플로우 ID. 고르지 않은 이름표는 넣지 않는다([워크플로우](CLE-NODE-SOP-WF.md)) |
| `recursionDepth` | 이 실행의 재귀 깊이. 엔진이 턴마다 같은 이름의 필드로 넘긴다. 자식 실행의 깊이를 정할 때 쓴다([부르기 전](../CLE-SOP/CLE-SOP-TOOL-SERVICE-WF.md#부르기-전)) |
| `limits` | 노드 설정 셋(`maxTransitionsPerTurn` · `maxTurns` · `toolTimeoutSec`)과 서버 설정 여덟(`SOP_MAX_LLM_CALLS_PER_TURN` · `SOP_MAX_LLM_CALLS_PER_SESSION` · `SOP_MAX_REENTRIES` · `SOP_MAX_REASKS` · `SOP_MAX_ACTIVE_CASES` · `SOP_CANDIDATE_CLASSIFY_LIMIT` · `SOP_RELATION_MAX_HOPS` · `SOP_HISTORY_MESSAGES`. [서버 설정의 값](../CLE-SOP/CLE-SOP-TURN-RESIL.md#서버-설정의-값)) |
| `outOfScopeAllowed` | `outOfScopePort` 설정이 켜져 있고 `out_of_scope` 포트에 연결선이 있으면 true. 연결 여부는 엔진이 첫 진입 · 재개 · 마지막 턴 재시도 때마다 노드가 든 워크플로우의 그래프에서 보고 `outOfScopePortConnected` 필드로 넘긴다. 서브 워크플로우 안의 노드도 같다 |
| 모델 | 판단용 설정 · 모델, 응답 작성용 설정 · 모델. 응답 작성용이 비면 판단용 |
| 승인 처리(미구현) | 승인 처리 설정 셋([SOP 승인 요청 「노드 설정」](../CLE-SOP/CLE-SOP-APPROVAL.md#노드-설정)) |

runner 포트(LLM · 도구 · 승인 버전 · 임베딩 · 추적, 미구현인 승인 요청)는 노드 모듈이 만들어 넘긴다([모듈 경계](../CLE-SOP/CLE-SOP-TURN-RESIL.md#모듈-경계)).

`principal` 과 `identity` 는 엔진이 실행 입력의 최상위 `identity`([웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md))로 만든다.

- `principal` 은 `verified` 가 `true` 일 때만 `{ userId, method, source }` 로 만들어 넘긴다. `source` 는 `identity.source` 를 그대로 옮기고 없으면 `null` 이다([회원 ID 출처](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md#회원-id-출처)).
- SOP 노드 핸들러는 두 값을 그대로 턴 맥락에 넣고 `$trigger` · triggerData 는 직접 읽지 않는다.
- 재개할 때마다 엔진과 노드가 턴 맥락의 값을 실행 입력 · 그래프 · 노드 설정에서 다시 만든다. [체크포인트](#재개-체크포인트)에는 넣지 않는다.

## 실시간 이벤트

노드는 AI 에이전트 멀티턴과 같은 [메시지 이벤트](../CLE-API/CLE-API-WS-EVENTS-AITURN.md)를 보낸다. 응답 이벤트(`execution.ai_message` · 후속 `execution.waiting_for_input`)는 그 턴의 저장이 커밋된 뒤에 나간다. 커밋 뒤 발행이 실패해도 턴은 실패로 돌리지 않는다.

| 이벤트 | 보내는 때 | 내용 |
| --- | --- | --- |
| `execution.user_message` | 메시지로 재개할 때 runner 를 부르기 전. 엔진의 재개 관문이 보낸다 | 고객 메시지. 선택지 버튼도 문구를 메시지로 보내므로 같다. 확인 카드 응답(`submit_form`)과 대화 종료, 이어받은 첫 턴, 결정 턴에는 보내지 않는다 |
| `execution.ai_message` | 응답이 있는 턴이 끝날 때 한 번. 대기 · 포트 · `error` 모두. `out_of_scope` 턴에는 응답이 없어 보내지 않는다 | `message` 는 그 턴의 응답, `messages` 는 대화 스냅샷이다. `source` 는 모두 `live` 다. 이 노드는 대화 스레드를 앞에 주입하지 않는다. `metadata.model` 은 판단용 모델, `llmCalls` 는 그 턴의 LLM 호출 기록이다. `presentations` 는 없다 |
| `execution.sop_trace` | 추적 이벤트를 저장한 턴마다 한 번. 대화 종료의 `node_end` 도 포함 | 그 턴의 추적 이벤트 묶음. 내부 WebSocket 전용이다([추적 이벤트](../CLE-SOP/CLE-SOP-EVAL-TRACE.md#실시간-전달)) |

- `execution.tool_call_started` · `execution.tool_call_completed` 는 보내지 않는다. 도구 호출은 `execution.sop_trace` 의 `tool_call` 이벤트로만 보인다.
- 웹채팅은 SSE 의 `execution.ai_message` 로 응답을 보이고 확인 카드 · 선택지는 `execution.waiting_for_input` 으로 받는다. `llmCalls` 는 외부 표면에서 빠진다.

## 재개 체크포인트

| 필드 | 내용 |
| --- | --- |
| `sopStateVersion` | runner 상태 형식 버전 |
| `state` | runner 가 돌려준 상태. `lastVersion` · `cases` · `locks` · `counters` · `history` · `pendingInput` · `outOfScopeMessage` |
| `sessionId` | 대화 ID |
| `tokens` | 입력 · 출력 · 합계 · thinking 토큰 누적 |
| `turnDebugHistory` | 최근 50턴의 LLM 호출 기록 |
| `carriedOver?` | 이어받은 메시지로 첫 턴을 돌리는 중이면 true. 그 턴이 끝나면 뺀다([고객 메시지 이어받기](CLE-NODE-SOP-CARRY.md#첫-턴)) |
| `carriedMessage?` | 이 실행에서 이 노드가 마지막으로 이어받은 고객 메시지. 끝날 때 출력에 남긴다([다시 들어온 노드](CLE-NODE-SOP-CARRY.md#다시-들어온-노드)) |

- 넣지 않는 것: 실행 식별 필드, principal · identity · outOfScopePortConnected · recursionDepth, 연결 맵, 워크플로우, 지식 저장소, 모델 설정, 절차집 본문, 자격 증명.
- 실행 엔진의 체크포인트 허용 목록에 `sop_agent` 와 위 필드를 올린다. 올리지 않으면 재개가 `RESUME_INCOMPATIBLE_STATE` 로 거절된다([입력 대기와 재개](../CLE-EXEC/CLE-EXEC-STATE-RESUME.md)).
- `sopStateVersion` 은 엔진이 체크포인트에 함께 싣는 `CHECKPOINT_SCHEMA_VERSION` 과 따로 센다. runner 상태 형식이 바뀔 때만 올린다([입력 대기와 재개](../CLE-EXEC/CLE-EXEC-STATE-RESUME.md)).
- 크래시 재구동은 엔진의 `resumed` 스냅샷에서 그 턴을 처음부터 다시 돌린다. 턴 입력은 스냅샷의 `output.interaction` 에서 [턴 처리](#턴-처리) 2단계 규칙으로 다시 만든다([크래시 재구동](../CLE-SOP/CLE-SOP-TURN-RESIL.md#크래시-재구동)). 스냅샷이 없으면 노드가 첫 진입부터 다시 시작하고 새 `sessionId` 를 만든다.

## 재시도

- 턴이 재시도할 수 있는 에러로 끝나면 턴 전 상태와 그 턴의 입력을 `_retryState` 로 남긴다. 결정 턴이면 고객 메시지 대신 `approval: { approvalRequestId }` 를 둔다(미구현). AI 에이전트 노드와 같은 규칙이다([AI 에이전트 노드 출력 — 멀티턴](CLE-NODE-AGENT-OUTPUT-MULTI.md)).
- `execution.retry_last_turn` 이 오면 그 상태와 입력으로 턴을 다시 돌린다. 대화가 끝날 때 닫은 승인 요청은 턴이 돌기 전에 다시 연다([SOP 승인 요청 「재시도로 다시 열기」](../CLE-SOP/CLE-SOP-APPROVAL.md#재시도로-다시-열기), 미구현). `_retryState` 의 만료 시각이 지났거나 이미 썼으면 `RETRY_STATE_NOT_FOUND` 다. 만료 시각은 [WS 명령](../CLE-API/CLE-API-WS-EVENTS-COMMANDS.md)의 TTL 을 따른다.
- 다시 돌린 턴의 생성 · 수정 호출은 같은 실행 키를 쓴다. 중복 실행은 실행기가 막는다([실행 키](../CLE-SOP/CLE-SOP-TURN-RESIL.md#실행-키)).

## 에러 코드

| 코드 | 언제 | `retryable` |
| --- | --- | --- |
| `SOP_BOOK_NOT_FOUND` | 절차집이 없거나 지워졌다 | false |
| `SOP_BOOK_NOT_APPROVED` | 승인 버전이 없다 | false |
| `SOP_CONNECTION_MISSING` | 필요한 연결이 없거나 쓸 수 없다. `details.service` 와 `details.cause`(`not_set` · `not_found` · `type_mismatch` · `base_url_missing`) | false |
| `SOP_WORKFLOW_MISSING` | 이름표에 고른 워크플로우가 없거나 찾을 수 없다. `details.workflow`(이름표)와 `details.cause`(`not_set` · `not_found`) | false |
| `SOP_TURN_FAILED` | runner 가 분류되지 않은 예외를 던졌다. 원문 메시지는 서버 로그에만 남긴다 | false |

턴 결과가 `error` 면 LLM 에러 분류를 AI 노드의 기존 코드로 옮긴다. 분류 원문은 `details.llmErrorClass` 에 싣는다.

| LLM 에러 분류 | 코드 | `retryable` |
| --- | --- | --- |
| `rate_limit` | `LLM_RATE_LIMIT` | true. 제공자가 알려 주면 `retryAfterSec`. 싣지 않는 값은 [출력 예시 「Case: 에러」](CLE-NODE-SOP-OUTPUT-CASES.md#case-에러)에 있다 |
| `unavailable` | `LLM_CALL_FAILED` | true |
| `timeout` | `LLM_CALL_FAILED` | true |
| `empty_reply` | `LLM_RESPONSE_INVALID` | false |
| `quota` | `LLM_CALL_FAILED` | false |
| `auth` | `LLM_CALL_FAILED` | false |
| `invalid_request` | `LLM_CALL_FAILED` | false |

- `error` 출력에도 그때까지의 `output.result` 를 함께 싣는다. 실패한 노드 실행의 출력에서 요청 건 상태를 볼 수 있다([AI 노드 공통 — 출력 형태](CLE-NODE-AI-COMMON-OUTPUT.md#출력-형태)).
- 턴 처리가 만든 고정 안내를 마지막 `ai_assistant` 항목으로 남긴다. 고객은 응답 없이 끊기지 않는다.
- 새 `SOP_*` 코드는 [에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md)에 올린다.

### 도구 실행기 코드

도구 실행기 코드(`SOP_TOOL_*`)는 `output.error.code` 로 쓰지 않는다. 도구 호출이 실패해도 노드는 `error` 포트로 가지 않기 때문이다. 코드는 아래 두 곳에 남는다.

| 남는 곳 | 내용 |
| --- | --- |
| 처리 넘김 출력 | 도구 실패가 넘김 사유를 만들었으면 `output.result.handoff.detail` 에 `errorClass` 와 실행기 `code` 를 싣는다. `tool_failed` 가 대표이고 `rejected` 뒤의 `unavailable` 도 같다. `validation_failed` 는 값 획득 조회가 `not_found` · `invalid_input` 으로 실패해 [답할 수 없는 값](../CLE-SOP/CLE-SOP-TURN-VALID.md#답할-수-없는-값)이 남았을 때만 둘을 싣는다. 조회 결과가 비었거나, 물을 단계가 없거나, 되묻기 한도에 닿은 넘김에는 싣지 않는다 |
| 추적 이벤트 `tool_call` | 호출마다 분류 · 코드 · 소유자 확인 · 외부 호출 기록. 「절차 추적」 탭이 보여 준다 |

- 코드 목록과 분류는 [실행기 코드](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#실행기-코드)가 정본이다. 메시지는 코드마다 정한 고정 문장이고 외부 응답 원문은 싣지 않는다.
- 코드는 [에러 코드 카탈로그 「6.27 SOP 도구 실행기」](../CLE-API/CLE-API-ERRCODES-SOP.md#627-sop-도구-실행기)에 있다.
- 코드마다 화면에 보일 한국어 설명 문장을 백엔드 문구 매핑의 `ERROR_KO` 에 둔다([백엔드 문구 매핑 규칙 5](../CLE-UI/CLE-UI-I18N-BACKEND.md#코드와-동적-메시지-매핑-규칙-5)). 분류 7개와 코드별 짧은 표기는 「절차 추적」 탭 사전에 ko/en 짝으로 둔다. 도구 호출이나 안내 문서 검색이 실패하면 탭에 분류 · 짧은 표기 · 코드가 표시된다. 한국어 화면에는 설명 문장이 한 줄 더 표시된다. 영어 화면에는 설명 문장이 표시되지 않는다. 추적 이벤트에는 영문 메시지가 실리지 않기 때문이다.
- 코드나 분류를 더하거나 바꾸면 카탈로그 §6.27 과 화면 표기(`ERROR_KO`, 탭 사전)를 같은 변경에서 고친다. 백엔드 코드 표와 두 화면 표의 키가 어긋나면 프런트엔드 테스트가 실패한다.
- `not_found` 는 없는 대상과 남의 대상을 가리지 않는다. 처리 넘김 출력에도 `owner` · `calls` 는 싣지 않는다. 둘은 추적 이벤트에만 있다.

## 시간 한도와 취소

이 노드의 턴은 모두 엔진의 재개 턴 경로로 돈다. 이어받은 첫 턴도 같다. 엔진은 재개 턴에 노드 취소 신호를 넘기지 않는다([노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md#신호를-만드는-쪽) 규칙 9). 이어받은 첫 턴이 도는 구간에는 실행 신호가 있지만 그 신호도 턴에 넘기지 않는다([첫 턴](CLE-NODE-SOP-CARRY.md#첫-턴)).

- **턴 시작**: 엔진의 재개 경로는 턴을 돌리기 전에 턴 경계 취소 확인(`assertExecutionNotCancelled`)을 부른다. 실행이 이미 `cancelled` 면 턴을 돌리지 않고 노드 실행을 `cancelled` 로 표시한다. 이 확인은 턴 실패를 `failed` 로 마감하는 처리 바깥에 둔다. 안에 두면 취소가 실패로 잘못 분류된다([DB 관측 취소 가드](../CLE-EXEC/CLE-EXEC-CANCEL-DBGUARD.md#db-관측-취소-가드) 규칙 12).
- **도구 호출**: 노드는 `toolTimeoutSec` 을 한도로 넘긴다. runner 는 시한 신호를 만든다. 엔진이 노드 취소 신호를 넘기는 경우에는 둘을 묶어 실행기에 넘긴다([실행 6단계](../CLE-SOP/CLE-SOP-TURN-HITL.md#실행-6단계)). 시한으로 끊긴 호출의 분류는 [시한과 취소](../CLE-SOP/CLE-SOP-TOOL-CALL.md#시한과-취소)가, 최댓값과 대상 잠금 시간의 관계는 [설정과 포트](CLE-NODE-SOP-CONFIG.md#설정-필드)가 정한다.
- **LLM 호출**: 호출 하나의 시한은 서버 설정 `SOP_LLM_CALL_TIMEOUT_MS` 다. [AI 노드 공통](CLE-NODE-AI-COMMON.md#llm-호출-경로별-타임아웃)의 경로별 표에 이 노드의 줄이 있다.
- **실행 시간**: 턴 처리 시간은 실행 활성 시간에 쌓이고 기다리는 시간은 쌓이지 않는다. 한도에 닿으면 실행 엔진이 실행을 실패로 끝내고 노드 포트로는 나가지 않는다([실행 시간 한도](../CLE-EXEC/CLE-EXEC-WORKER-LIMIT.md)).
- **진행 중인 턴**: 실행 중지 · 실행 시간 한도 · 안전 종료 어느 것도 진행 중인 턴을 끊지 않는다. 워크플로우 바인딩이 기다리던 자식 실행만 끝낸다([시한과 취소](../CLE-SOP/CLE-SOP-TOOL-SERVICE-WF.md#시한과-취소)). 턴은 LLM 호출 시한과 도구 호출 시한 안에서 끝까지 돈다. 그 사이 쓰기 도구 요청이 나갈 수 있다. 같은 쓰기가 두 번 나가는 것은 실행 키와 대상 잠금이 막는다([진행 중인 턴과 실행 종결](../CLE-SOP/CLE-SOP-TURN-RESIL.md#진행-중인-턴과-실행-종결)).
- **종결 뒤 저장**: 턴 끝의 [턴 처리](#턴-처리) 7단계 저장은 park · 재개 짝 전이의 종결 가드를 거친다([DB 관측 취소 가드](../CLE-EXEC/CLE-EXEC-CANCEL-DBGUARD.md#db-관측-취소-가드) 규칙 13). 실행이 이미 종결됐으면 저장은 반영되지 않는다. 노드 실행과 실행의 상태는 엔진 규칙(같은 문서 규칙 10 · 12 · 13, [실행 시간 한도](../CLE-EXEC/CLE-EXEC-WORKER-LIMIT.md))을 따른다.
- **취소 신호**: 앞으로 엔진이 신호를 넘길 때의 계약이다. 턴 맥락의 신호가 중단되면 runner 는 새 LLM · 도구 호출을 시작하지 않는다. 실행기는 시한이 아닌 중단에 결과를 만들지 않고 취소 예외를 다시 던진다. 노드는 `AbortError` 를 던지고 엔진이 노드 실행을 `cancelled` 로 기록한다. `error` 포트로 가지 않는다([AI 노드 공통](CLE-NODE-AI-COMMON.md#규칙)).

## dry-run

용어는 [용어 사전 — 실행](../CLE-GLOSSARY-EXEC.md)을 따른다.

- 노드는 dry-run 실행에서도 대화를 그대로 진행한다. `variables.__dryRun` 을 턴 맥락의 `dryRun` 으로 넘기기만 한다.
- 실행기는 [통합 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)을 `dryRun: 'writes'` 로 부른다. 읽기는 실제로 부르고 쓰기는 외부로 보내지 않고 모의 응답을 runner 에 돌려준다([외부 호출 기록](../CLE-SOP/CLE-SOP-TOOL-IFACE.md#외부-호출-기록)). [MCP](../CLE-SOP/CLE-SOP-TOOL-SERVICE-MCP.md#dry-run) · [워크플로우](../CLE-SOP/CLE-SOP-TOOL-SERVICE-WF.md#dry-run) 바인딩은 읽기 계약도 모의 응답으로 대신한다. runner 는 모의 응답으로 대신한 action 을 요청 건 출력의 `outcome: 'mocked'` 로 남긴다.
- 모의 응답으로 대신한 호출은 호출 기록과 활동 로그를 남기지 않는다.
- LLM 은 dry-run 에서도 실제로 부른다. AI 노드와 같다. 그래서 노드는 부수효과 노드 표시(`supportsDryRun`)를 하지 않는다([재실행 — dry-run](../CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md#부수효과-판정)).
- 재실행 창의 안내에서 SOP 노드는 부수효과 노드 수에 들지 않고 MCP 서버를 연결한 AI 에이전트 노드와 같은 줄에서 센다([재실행 화면](../CLE-EXEC/CLE-EXEC-RERUN-UI.md)). 표시가 없다는 이유로 dry-run 재실행을 거절하지 않는다.

## 사용량 기록

- LLM 호출마다 `llm_usage_log` 에 한 행을 남긴다. `node_execution_id` 는 그 턴의 턴 맥락 `nodeExecutionId` 다. 크래시 재구동으로 행이 바뀌면 그 뒤 호출은 새 행의 ID 로 남는다. 한 대화의 비용은 [SOP 추적과 평가](../CLE-SOP/CLE-SOP-EVAL.md)가 대화의 노드 실행 ID 를 모아 더한다.
- 호출 종류에 SOP 노드 줄을 더한다([LLM 사용량 기록](../CLE-AI/CLE-AI-USAGE.md)).
- 외부 서비스 호출의 사용량은 [통합 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)이 남긴다. 활동 로그는 SOP 노드 실행에 귀속된다([활동 로그](../CLE-SOP/CLE-SOP-TOOL-CALL.md#활동-로그)).
- 지식 저장소의 LLM 그레이딩 사용량은 이 노드에 귀속되지 않는다([기록과 사용량](../CLE-SOP/CLE-SOP-TOOL-SERVICE-KB.md#기록과-사용량)).

## 구현 위치

- `codebase/backend/src/nodes/ai/sop-agent/sop-agent.handler.ts` `SopAgentHandler` 설정 검증, 첫 진입 확인, 턴 실행, 대기 · 포트 결정, 대화 종료(`user_ended`). 취소 처리 `rethrowIfNodeCancelled`
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-state.ts` 설정 읽기와 기본값, runner 상태의 대화 · 노드 위치
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-checkpoint.ts` 재개 체크포인트, `codebase/backend/src/modules/execution-engine/utils/resume-state.schema.ts` 체크포인트 허용 목록 `sopCheckpointShape`
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-errors.ts` 노드 에러 코드와 LLM 에러 분류 매핑, 에러 출력 블록 `sopErrorBlock`
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-retry.ts` 재시도 상태 `buildSopRetryState`, `codebase/backend/src/nodes/ai/shared/retry-state-ttl.ts` 만료 시각(`AI_RETRY_STATE_TTL_MINUTES`)
- `codebase/backend/src/modules/sop/node/sop-node-runtime.ts` `SopNodeRuntime` 첫 진입 확인과 runner 턴 실행, `codebase/backend/src/modules/sop/node/sop-embedding.adapter.ts` 질의 임베딩, `codebase/backend/src/modules/sop/node/sop-node.module.ts` 모듈
- `codebase/backend/src/nodes/core/trigger-identity.ts` `verifiedPrincipalOf`, `codebase/backend/src/nodes/core/node-handler.interface.ts` `SopAgentExecutionContext`
- `codebase/backend/src/nodes/core/turn-error-output.ts` 턴 에러 출력 전달 `attachTurnErrorOutput` · `turnErrorOutputOf`
- `codebase/backend/src/modules/execution-engine/utils/sop-agent-engine.ts` principal 채우기 `sopEntryContextFields`, `out_of_scope` 포트의 연결 여부 `outOfScopePortFields`, 재시도 재구성 `prepareSopResumeState`, 체크포인트 필드 선별 `sopCheckpointFieldsOf`
- 턴 기록을 저장하고 이벤트를 보내는 엔진 코드는 [출력과 절차 추적 「구현 위치」](CLE-NODE-SOP-OUTPUT.md#구현-위치)에 있다

## 확인 카드

→ [확인 카드와 선택지](CLE-NODE-SOP-CARD.md#확인-카드)

### 대기 출력

→ [확인 카드와 선택지](CLE-NODE-SOP-CARD.md#대기-출력)

### 응답

→ [확인 카드와 선택지](CLE-NODE-SOP-CARD.md#응답)

### 표면별 표시와 응답

→ [확인 카드와 선택지](CLE-NODE-SOP-CARD.md#표면별-표시와-응답)

## 선택지

→ [확인 카드와 선택지](CLE-NODE-SOP-CARD.md#선택지)

## Rationale

확인 카드 · 선택지의 결정은 [확인 카드와 선택지 「Rationale」](CLE-NODE-SOP-CARD.md#rationale)에 있다.

### LLM 에러는 기존 AI 노드 코드로 낸다

결정일: 2026-12-03

- 같은 워크플로우의 AI 에이전트와 SOP 노드가 같은 장애에 같은 코드를 낸다. Switch 로 에러를 나누는 워크플로우가 두 노드를 따로 다루지 않아도 된다.
- 재시도 여부는 `retryable` 이 나타내고 같은 장애면 값도 같다([빈 응답](../CLE-SOP/CLE-SOP-TURN-LLM.md#빈-응답은-어댑터에서만-다시-묻는다)).
- 기각: `SOP_LLM_*` 코드 일곱 개를 만드는 안. 카탈로그와 번역만 늘고 받는 쪽이 할 수 있는 일은 같다.

### 도구 실행기 코드는 error 포트 코드로 쓰지 않는다

결정일: 2026-12-03

- 도구 실패에 어떻게 반응할지는 턴 처리가 분류로 정한다. 다시 묻거나 대체 절차로 가거나 처리를 넘긴다. 노드가 `error` 포트로 끝내면 고객이 말한 값이 넘김 결과에 남지 않는다.
- 처리를 이어 받는 담당자는 `detail` 의 코드로 연결 재인증 · 권한 · 바인딩 가운데 무엇을 고칠지 안다.
- `validation_failed` 가운데 물을 단계가 없거나 되묻기 한도에 닿은 넘김에 두 값을 싣지 않는 까닭은 도구 실패가 만든 사유가 아니어서다.
- 기각: `auth` 분류만 `error` 포트로 보내는 안. 실행기가 구성 문제도 결과로 돌려주기로 한 까닭([구성 문제도 결과로 돌려준다](../CLE-SOP/CLE-SOP-TOOL.md#구성-문제도-결과로-돌려준다))과 어긋난다.
- 기각: 노드가 코드를 새 이름으로 바꿔 싣는 안. 실행기 코드표와 이름이 둘이 된다.

### 도구 실행기 코드 이름은 분류 이름을 따르고 바꾸지 않는다

이름 규칙을 다 따르지 못하는 코드 셋도 이름을 그대로 둔다. 근거와 기각한 대안은 [에러 분류 기준](../CLE-SOP/CLE-SOP-TOOL-OWNER-ERROR.md#도구-실행기-코드-이름은-분류-이름을-따르고-바꾸지-않는다)에 있다.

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
- 대가로 실행이 끝난 뒤에도 진행 중인 턴은 끝까지 돌고 쓰기 요청이 나갈 수 있다. 길어야 LLM 호출 시한과 도구 호출 시한을 더한 만큼이다.
- 기각: SOP 노드만 재개 턴 신호 생산자를 두는 안. 생산자 도입은 AI 노드와 함께 따로 다룬다.
- 재개 턴 신호의 생산자를 도입하는 작업이 신호가 중단될 때의 동작(본문 「취소 신호」 줄)을 요구사항으로 올리고 REQ-SOPNODE-023 을 고칠지도 함께 정한다. 그때까지 REQ-SOPNODE-023 은 이 결정을 따른다.
- 2026-12-26: 워크플로우 바인딩이 기다리는 자식 실행만 예외로 끝낸다. 신호 생산자는 두지 않고 [부른 실행의 상태를 DB 에서 읽는다](../CLE-EXEC/CLE-EXEC-AWAIT.md#부른-실행의-끝은-db-를-읽어-안다). 위 기각은 그대로다.

### 핸들러는 엔진이 넘긴 값만 받는다

결정일: 2026-12-04

엔진이 검증된 실행 입력의 `identity` 로 `principal` 을 만들어 노드 핸들러 맥락의 필드로 넘긴다. SOP 노드 핸들러는 `$trigger` · triggerData 를 읽지 않는다.

- 실행 컨텍스트 규약은 핸들러가 읽는 표면을 최소로 둔다. triggerData 는 표현식 resolver 만 쓰는 출처다([표현식 변수](../CLE-WF/CLE-WF-EXPR-VARS.md#sop-노드의-principal-은-엔진이-넘긴다)). 엔진이 좁은 필드만 넘기면 이 원칙의 예외가 그 필드로 그친다.
- 고객 식별에 쓰는 값은 서버가 서명 검증 결과로 채운 것뿐이다. 고객이 보낸 요청 원문은 핸들러에 닿지 않는다.
- 기각: 핸들러가 triggerData 에서 `identity` 를 읽는 안. 핸들러가 요청 원문 전체에 닿고 다른 노드도 같은 길을 쓰게 된다.
- 2026-12-17: 추적용 `identity` 도 같은 길로 넘긴다([표현식 변수](../CLE-WF/CLE-WF-EXPR-VARS.md#sop-노드의-identity-도-엔진이-넘긴다)).
- 2026-12-26: `out_of_scope` 포트의 연결 여부(`outOfScopePortConnected`)와 재귀 깊이(`recursionDepth`)도 엔진이 넘긴다. 고객 요청과 상관없는 값이라 위 원칙은 그대로다. 필드 분류는 [실행 컨텍스트](../CLE-EXEC/CLE-EXEC-CONTEXT.md#필드-분류)에 있다.

