---
id: "CLE-EXEC-STATE-TURNFAIL"
title: "실행 상태 머신과 대기·재개 — 재개 턴 에러 마감"
type: "design"
version: 13
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-EXEC-STATE"
ancestors: ["CLE-VISION", "CLE-EXEC", "CLE-EXEC-STATE"]
area: "CLE-EXEC"
content_hash: "bc6aba06203b04bdabc0c5832d82383b29b252927546ccdf3fdaf17503b93176"
read_as: "approved_fallback"
task: "CLE-T-A4AF6S"
source_paths: []
mirror_sha256: "cebaf0d4c0b1a3c8076a626653c99f51223b52fdfd59c6ee2d6dd1e55028b5f1"
etag: "sha256-a747fc9b935e7222e7d2d3ae7cbb6fe47cec3a60d6172e7e69bf92f52998e643"
---
## 개요

이 문서는 [실행 상태 머신과 대기·재개](CLE-EXEC-STATE.md) 의 하위 문서로 멀티턴 AI 노드의 재개 턴이 에러로 끝날 때 엔진이 노드 실행과 실행을 `failed` 로 마감하는 절차를 정한다. 한 트랜잭션에 저장하는 범위, 보내는 이벤트와 그 순서, 동시에 들어온 중지와 겹칠 때의 처리를 다룬다.

- 에러 코드, 에러 출력의 모양, 고정 안내 같은 노드 쪽 계약은 노드 문서가 정한다. SOP 에이전트 노드는 [SOP 에이전트 노드 — 실행 「에러 코드」](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#에러-코드)와 [출력 케이스](../CLE-NODE-AI/CLE-NODE-SOP-OUTPUT.md#출력-케이스), AI 에이전트는 [멀티턴 에러](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-MULTI.md#멀티턴-에러-error)다.
- 이렇게 마감한 실행에서 마지막 턴을 다시 돌리는 흐름은 [마지막 턴 재시도](CLE-EXEC-STATE-RETRY.md)가 정한다.
- 재개 진입의 `waiting_for_input → running` claim 은 [원자성 보장](CLE-EXEC-STATE.md#원자성-보장) 규칙 3 이 정한다. 이 문서는 claim 뒤에 턴이 에러로 끝난 다음부터 다룬다.

## 적용 범위

입력 대기에서 재개된 멀티턴 AI 노드(AI 에이전트, 정보 추출기, SOP 에이전트)의 턴이 에러로 끝나고 핸들러가 그 에러를 엔진의 턴 에러 처리에 넘길 때다. 이때 핸들러는 그 턴의 에러 출력을 정상 턴 결과로 돌려주지 않는다. AI 에이전트와 SOP 에이전트는 턴 에러를 모두 넘긴다. 정보 추출기는 턴 루프에 들어가기 전의 예외(상태 복원 · LLM 설정 조회 실패)만 넘긴다.

- 에러 출력의 `port` 는 `error` 다. 그래도 엔진은 `error` 포트로 라우팅하지 않는다. 연결선이 있어도 다음 노드는 돌지 않고 실행이 `failed` 로 끝난다. [노드 에러 처리 정책](../CLE-NODE/CLE-NODE-ERROR.md#2-에러-포트로-라우팅) 규칙 2 ~ 4 의 예외다.
- 재개 턴은 claim 으로 실행이 이미 `running` 인 상태에서 끝나므로 `running → failed` 로 마감한다. 입력 대기에서 바로 `failed` 로 가는 마감([원자성 보장](CLE-EXEC-STATE.md#원자성-보장) 규칙 2)과 다르다. 이렇게 나뉜 경위는 [실행 상태 머신 — Rationale](CLE-EXEC-STATE.md#rationale) 의 `waiting_for_input → failed` 결정에 있다.
- [이어받은 메시지](../CLE-NODE-AI/CLE-NODE-SOP-CARRY.md#첫-턴)로 돌리는 첫 턴도 대상이다. 입력 대기에 들어가지 않지만 재개 턴 경로로 돌고 실행은 이미 `running` 이다.
- 동기로 부른 서브 워크플로우 안의 노드면 노드 실행만 이 순서로 마감한다. 실행은 바로 `failed` 로 마감하지 않고 [워크플로우 호출 노드](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md#실행-로직)의 에러 출력으로 보낸다. 호출 노드에 에러 연결선이 있으면 실행이 이어지고 맨 바깥까지 없으면 `failed` 로 끝난다. 마지막 턴 재시도도 같다([서브 워크플로우 안의 노드](CLE-EXEC-STATE-RETRY.md#서브-워크플로우-안의-노드)).
- 첫 진입에서 턴을 돌리기 전에 난 에러는 대상이 아니다. 일반 노드처럼 [노드 에러 처리 정책](../CLE-NODE/CLE-NODE-ERROR.md#2-에러-포트로-라우팅)을 따른다.
- 정보 추출기는 재개 턴의 LLM 호출 실패(`LLM_CALL_FAILED`)와 수집 재시도 초과(`max_retries`)를 핸들러 안에서 에러 출력(`port: 'error'`)으로 만들어 정상 턴 결과로 돌려준다([정보 추출기 — 실행 흐름 「멀티턴」](../CLE-NODE-AI/CLE-NODE-EXTRACTOR-EXEC.md#멀티턴)). 이 턴은 이 마감을 거치지 않는다. 엔진은 노드 실행을 `completed` 로 마감하고 `error` 연결선만 연다. 연결선이 없으면 다음 노드 없이 실행이 `completed` 로 끝난다. 이렇게 나눈 이유는 [정보 추출기는 LLM 호출 실패를 턴 결과로 돌려준다](#정보-추출기는-llm-호출-실패를-턴-결과로-돌려준다) 에 있다.
- 턴을 시작하기 전에 실행이 이미 `cancelled` 면 턴을 돌리지 않고 노드 실행을 `cancelled` 로 표시한다. 이 마감을 거치지 않는다([DB 관측 취소 가드](CLE-EXEC-CANCEL-DBGUARD.md#db-관측-취소-가드) 규칙 12).
- 체크포인트를 읽지 못한 재개도 대상이 아니다. 실행은 `cancelled`, 노드 실행은 `failed` 로 정리한다([원자성 보장](CLE-EXEC-STATE.md#원자성-보장) 규칙 3).

## 마감 순서

```mermaid
sequenceDiagram
  autonumber
  participant N as 노드 핸들러
  participant E as 실행 엔진
  participant DB as PostgreSQL
  participant WS as 이벤트 발행
  N-->>E: 턴 에러(에러 출력, 응답, 턴 끝 기록)
  E->>DB: BEGIN
  E->>DB: 실행 행 SELECT FOR UPDATE, 비종결 확인
  E->>DB: 노드 실행 failed 저장(에러 출력, meta.turnDebug 포함)
  E->>DB: 턴 끝 기록 저장(SOP 추적 이벤트)
  E->>DB: COMMIT
  E->>WS: execution.ai_message(응답이 있을 때)
  E->>WS: execution.sop_trace(추적을 저장했을 때)
  E->>WS: execution.node.failed
  E->>DB: 실행 failed 조건부 UPDATE
  E->>WS: execution.failed
```

1. 핸들러가 넘긴 턴 에러로 노드 실행의 출력을 정한다. 핸들러가 완성한 에러 출력을 턴 에러에 실었으면 그것을 쓴다. 없으면 턴이 시작되기 전의 상태로 만든다. `_resumeState` 는 지우고 `_retryState` 는 남긴다([마지막 턴 재시도](CLE-EXEC-STATE-RETRY.md)).
2. 실패 마감 트랜잭션을 연다. 실행 행을 `SELECT … FOR UPDATE` 로 잠그고 비종결인지 확인한 뒤 노드 실행을 `failed` 로 저장한다. 저장에는 에러 출력, 에러 메시지, 끝난 시각이 들어간다. LLM 호출 기록(`meta.turnDebug`)도 에러 출력 안에 있어 함께 저장된다. SOP 에이전트와 AI 에이전트는 실패한 턴에서 끝난 LLM 호출의 기록까지 싣는다([실패한 턴의 기록](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-DEBUG.md#실패한-턴의-기록)). 정보 추출기가 이 마감에 넘기는 턴 에러는 LLM 을 부르기 전의 예외라 앞 턴까지의 기록만 있다.
3. 핸들러가 턴 에러에 턴 끝 기록을 실었으면 같은 트랜잭션에서 저장한다. 지금 턴 끝 기록을 싣는 노드는 SOP 에이전트 노드뿐이고 그 기록은 추적 이벤트(`sop_trace_event` 행)다. 그 턴의 `error` 이벤트와 `node_end` 가 여기에 들어간다. 이벤트 필드와 저장 테이블은 [SOP 추적 이벤트](../CLE-SOP/CLE-SOP-EVAL-TRACE.md#저장-시점)가 정한다.
4. 커밋한 뒤 이벤트를 보낸다. 무엇을 어떤 순서로 보내는지는 아래 「보내는 이벤트」에 있다.
5. 노드가 맨 바깥 그래프에 있거나 호출 노드까지 `error` 연결선이 하나도 없으면 실행을 `failed` 로 마감한다. 동기로 부른 서브 워크플로우 안의 노드이고 어느 호출 노드에 `error` 연결선이 있으면 실행을 마감하지 않고 그 연결선으로 이어 간다. 종결 마감 경로의 조건부 UPDATE(`status IN (비종결)`)를 거치고 `execution.failed` 를 보낸다([원자성 보장](CLE-EXEC-STATE.md#원자성-보장) 규칙 7). 그 사이 다른 종결이 먼저 커밋돼 0행이면 덮어쓰지 않고 건너뛴다([DB 관측 취소 가드](CLE-EXEC-CANCEL-DBGUARD.md#db-관측-취소-가드) 규칙 13 · 15).

## 보내는 이벤트

커밋한 뒤 아래 순서로 보낸다. 실행 마감이 커밋되기 전에 보내는 것은 앞의 셋이다.

| 순서 | 이벤트 | 보내는 때 | 내용 |
| --- | --- | --- | --- |
| 1 | `execution.ai_message` | 턴 에러에 응답이 있을 때 | 정상 턴 끝과 같은 모양이다. `message` 는 그 응답이고 `messages` 는 응답을 마지막 항목으로 담은 대화 스냅샷이다. `llmCalls` 는 그 턴의 LLM 호출 기록이다 |
| 2 | `execution.sop_trace` | 추적 이벤트를 저장했을 때 | 이 트랜잭션에서 커밋한 추적 이벤트 묶음 |
| 3 | `execution.node.failed` | 늘 | `error` 는 메시지 문자열이고 `output` 은 에러 출력 래퍼다 |
| 4 | `execution.failed` | 5번의 실행 마감이 적용됐을 때 | 실행의 에러 |

- 응답이 있는 턴 에러는 핸들러가 턴 에러에 고객에게 보일 응답을 실어 넘긴 경우다. 지금은 SOP 에이전트 노드만 싣는다. 응답은 턴 처리가 만든 고정 안내이고 에러 출력의 `output.result.message` 와 같다. 값은 [SOP 에이전트 노드 — 실시간 이벤트](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#실시간-이벤트)를 따른다.
- AI 에이전트와 정보 추출기는 응답을 싣지 않는다. 그 마감은 `execution.ai_message` 없이 `execution.node.failed` 부터 보낸다.
- 편집기는 `execution.node.failed` 를 받으면 대화 노드(멀티턴 AI 에이전트 · 멀티턴 정보 추출기 · SOP 에이전트)의 대화 끝에 `system_error` 항목을 붙인다([대화 스레드](../CLE-IX/CLE-IX-THREAD.md), [실행 결과 드로어 「멀티턴 에러 종료」](CLE-EXEC-RUN-DRAWER.md#라이프사이클)). 화면에 다른 노드의 대화가 있을 때는 [대화 미리보기의 규칙](CLE-EXEC-PREVIEW-STORE.md#다른-노드의-대화가-떠-있을-때의-에러)을 따른다. 정보 추출기 재개 턴의 LLM 호출 실패로 `output.error` 를 실은 `execution.node.completed` 가 와도 같다([정보 추출기는 LLM 호출 실패를 턴 결과로 돌려준다](#정보-추출기는-llm-호출-실패를-턴-결과로-돌려준다)). [다시 시도] 는 AI 에이전트 · SOP 에이전트 항목에만 나온다.
- 이 `execution.ai_message` 는 [AI 대화 턴 이벤트](../CLE-API/CLE-API-WS-EVENTS-AITURN.md) 가 정한 두 발행 분기(입력 대기로 이어지는 발행, 대화 종료 뒤 발행) 밖의 경우다. 뒤에 `execution.waiting_for_input` 은 오지 않고 `execution.node.failed` 와 `execution.failed` 가 온다.
- `execution.ai_message` 의 필드는 [AI 대화 턴 이벤트](../CLE-API/CLE-API-WS-EVENTS-AITURN.md), `execution.node.failed` 의 `error` 와 `output` 은 [WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md) §1.2 가 정한다. 외부 표면으로 보낼 때의 필드 제외도 그 문서들을 따른다.
- 고정 안내를 대화 스레드의 마지막 `ai_assistant` 항목으로 쌓는 일은 핸들러가 턴 처리에서 한다. 엔진은 실패 마감에서 대화 스레드를 고치지 않는다.

## 동시 중지와 겹칠 때

실패 마감 트랜잭션에서 실행 행이 이미 종결 상태면 아무것도 쓰지 않는다. 실행 중지 같은 종결이 먼저 커밋된 경우다([원자성 보장](CLE-EXEC-STATE.md#원자성-보장) 규칙 5, [DB 관측 취소 가드](CLE-EXEC-CANCEL-DBGUARD.md#db-관측-취소-가드) 규칙 13).

- 노드 실행은 `cancelled` 로 표시하고 취소 경로를 따른다.
- `execution.ai_message` · `execution.sop_trace` · `execution.node.failed` 를 보내지 않는다. 저장되지 않은 턴의 응답은 고객에게 가지 않는다.
- 그 턴의 추적과 `turnDebug` 는 남지 않는다. [저장 시점](../CLE-SOP/CLE-SOP-EVAL-TRACE.md#저장-시점) 표의 「실행이 먼저 종결됨」 행과 같다.

## 미결 사항

- 노드 실행 저장과 실행 마감은 두 트랜잭션이다. 둘 사이에 프로세스가 죽으면 노드 실행은 `failed`, 실행은 `running` 으로 남는다. 한 트랜잭션으로 합칠지는 정하지 않았다.

## 구현 위치

- 턴 에러 처리와 노드 마감: `codebase/backend/src/modules/execution-engine/ai-turn-orchestrator.service.ts` 의 `handleAiTurnError`(핸들러가 준비한 에러 출력이 있으면 그것을 쓰고 없으면 `endMultiTurnConversation` 으로 만든다. 턴 끝 기록은 `sopTraceRecordOf` 로 꺼낸다), `finalizeAiNode`(턴 끝 기록을 실패 마감 트랜잭션에 쓰고 커밋 뒤 `emitReplyThenTrace` 로 `execution.ai_message` → `execution.sop_trace` 를 보낸 다음 `execution.node.failed` 를 보낸다), 응답 이벤트를 만드는 `finalAiMessageEmitter`, 추적 묶음을 보내는 `emitSopTrace`
- 실패 마감 트랜잭션: 같은 폴더 `execution-engine.service.ts` 의 `tryLockActiveExecutionAndSaveNodeExec`
- 실행 마감: 같은 파일의 `finalizeFailedExecution`
- 핸들러가 준비한 턴 에러 출력: `codebase/backend/src/nodes/core/turn-error-output.ts` 의 `attachTurnErrorOutput` · `turnErrorOutputOf`. 싣는 쪽은 `codebase/backend/src/nodes/ai/ai-agent/ai-turn-executor.ts` 와 `codebase/backend/src/nodes/ai/sop-agent/sop-agent.handler.ts` 다
- 턴 끝 기록(SOP 추적 저장 행)을 쓰기와 발행 페이로드로 바꾸는 것: `codebase/backend/src/modules/execution-engine/utils/sop-agent-engine.ts` 의 `sopTraceRecordOf`

## Rationale

### 응답은 커밋 뒤, 노드 실패 이벤트 앞에 보낸다

결정일: 2026-12-04

재개 턴 에러에도 고객에게 고정 안내를 보낸다. 안내는 실패 마감 트랜잭션이 커밋된 뒤, `execution.node.failed` 보다 먼저 보낸다.

- 웹채팅과 EIA 알림 웹훅은 `execution.ai_message` 로 응답을 받는다. 이 이벤트가 없으면 고정 안내가 고객에게 닿지 않고 고객은 응답 없이 끊긴다.
- 이벤트는 커밋한 뒤에 보낸다는 원칙([원자성 보장](CLE-EXEC-STATE.md#원자성-보장) 규칙 1)을 지킨다. 저장된 턴의 안내만 고객에게 간다.
- 편집기가 `execution.node.failed` 로 `system_error` 항목을 붙이는 경우에도 안내가 먼저 와야 대화 화면에서 안내 뒤에 에러 항목이 놓인다.
- 기각: 노드가 턴 에러를 넘기기 전에 안내를 직접 보내는 안. 저장 전에 나가므로 규칙 1 을 어긴다. 동시에 들어온 중지로 마감이 적용되지 않으면 저장되지 않은 턴의 안내가 고객에게 보인다.
- 기각: 지금처럼 `execution.node.failed` 만 보내는 안. 고객 표면에 안내 문구가 닿을 길이 없다.

### 서브 워크플로우 안의 턴 에러는 호출 노드의 에러 처리를 따른다

결정일: 2026-12-03(재개), 2026-12-26(마지막 턴 재시도, NERV Task `CLE-T-AMTCYH`)

- 노드 자신의 `error` 포트를 잇지 않는다는 [2026-12-04 결정](CLE-EXEC-STATE-RETRY.md#재개-턴의-에러는-에러-포트로-잇지-않고-재시도-대상으로-둔다)은 그대로다. 열리는 것은 서브 워크플로우를 부른 호출 노드의 `error` 포트다.
- 서브 워크플로우가 중간에 입력을 기다렸는지에 따라 호출 노드의 출력이 달라지지 않게 한다. 근거는 [재개한 호출의 실패도 같은 에러 출력으로 보낸다](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md#재개한-호출의-실패도-같은-에러-출력으로-보낸다)에 있다.
- 대가: 호출 노드에 에러 연결선이 있으면 실행이 `failed` 로 끝나지 않아 그 턴을 다시 시도할 수 없다.

### 정보 추출기는 LLM 호출 실패를 턴 결과로 돌려준다

결정일: 2026-12-18

정보 추출기의 재개 턴 LLM 호출 실패와 수집 재시도 초과는 이 마감의 대상이 아니다. 엔진은 핸들러가 만든 에러 출력을 정상 턴 결과로 받아 노드 실행을 `completed` 로 마감한다.

- 정보 추출기의 `retryable` 은 에러 코드로 정한다(`LLM_CALL_FAILED` 면 늘 `true`, [정보 추출기 노드 출력 「에러」](../CLE-NODE-AI/CLE-NODE-EXTRACTOR-OUTPUT.md#에러-error)). 엔진의 턴 에러 처리가 넘기는 에러 정보는 HTTP 상태로 `retryable` 을 정한다. 그 값을 그대로 쓰면 이 규칙과 어긋나므로 핸들러가 에러 출력을 직접 만든다.
- 정보 추출기는 마지막 턴 재시도(`execution.retry_last_turn`)를 지원하지 않는다. 실행을 `failed` 로 마감해 재시도할 길을 열어 둘 이유가 없다.
- 2026-12-04 에 적용 범위를 정할 때 정보 추출기를 AI 에이전트와 함께 적었지만 핸들러는 그 전부터 이렇게 동작했다. 2026-12-18 에 문서를 핸들러에 맞췄다. 핸들러 쪽 근거는 `information-extractor.handler.ts` 의 `endMultiTurnConversation` 주석에 있다.
- 기각: 정보 추출기도 LLM 호출 실패를 엔진의 턴 에러 처리에 넘기는 안. 코드로 정한 `retryable` 규칙을 바꿔야 하고, 재시도를 지원하지 않는 노드의 실행까지 `failed` 로 끝난다.

### 턴 끝 기록은 실패한 노드 실행과 같은 트랜잭션에 넣는다

결정일: 2026-12-04

SOP 추적 이벤트는 노드 실행을 `failed` 로 저장하는 트랜잭션에 함께 넣는다. 실행 마감의 조건부 UPDATE 와는 묶지 않는다.

- LLM 호출 기록은 에러 출력 안에 있어 노드 실행과 함께 저장된다. 추적도 같은 커밋에 들어가야 `llm` 이벤트의 `callIndex` 가 가리키는 항목이 늘 있다. 추적을 턴 끝 저장과 묶는 근거는 [SOP 추적 이벤트 — Rationale](../CLE-SOP/CLE-SOP-EVAL-TRACE.md#rationale)에 있다.
- 동시 중지로 마감이 거절되면 추적도 함께 쓰이지 않는다. 거절을 따로 처리하지 않아도 노드 실행 없이 추적만 남는 일이 없다.
- 기각: 실패 마감 뒤에 추적을 따로 저장하는 안. 두 저장 사이에 프로세스가 죽으면 노드 실행에는 LLM 호출 기록이 있는데 추적이 없다.
- 기각: 실행 마감의 조건부 UPDATE 와 같은 트랜잭션에 넣는 안. 노드 실행과 다른 커밋이 되어 위 기각안과 같은 틈이 생긴다.
