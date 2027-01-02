---
id: "CLE-EXEC-CANCEL-DBGUARD"
title: "노드 취소 — DB 관측 취소 가드"
type: "convention"
version: 15
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-EXEC-CANCEL"
ancestors: ["CLE-VISION", "CLE-EXEC", "CLE-EXEC-CANCEL"]
area: "CLE-EXEC"
content_hash: "6f57f591e45ddadea839704922f1bd556c7fd51ba230a51270c82b21bbbf02eb"
read_as: "approved_fallback"
task: "CLE-T-4EGBWV"
source_paths: []
mirror_sha256: "67a760e65e51b92b29137f98bc719c606c8c79317da5372e062845bf00235dfd"
etag: "sha256-911515df0e42b52e249e84996d116c73c3db9074b8c6e0fb74258a824be735df"
---
## 개요

이 문서는 [노드 취소](CLE-EXEC-CANCEL.md) 의 하위 문서로 신호를 만들지 않는 취소(사용자 실행 중지)를 엔진이 DB 를 다시 읽어 알아채는 방식을 정한다. 규칙 번호는 부모 문서와 이어지는 10~17 이다.

## DB 관측 취소 가드

[신호를 만드는 쪽](CLE-EXEC-CANCEL.md#신호를-만드는-쪽) 의 신호 생산자와 **메커니즘이 다르다**. 두 메커니즘을 섞으면 "신호 사전 확인이 있으니 실행 중지도 걸린다" 는 오해가 생기고 실제로 그 오해가 결함의 배경이었다.

| | 취소 신호(`abortSignal`) | DB 관측 |
| --- | --- | --- |
| 신호 | 표준 `AbortSignal` API | 실행 행 `status` 다시 읽기 |
| 알아채는 쪽 | 핸들러가 `signal.aborted` 를 읽거나 SDK·fetch 에 넘김 | 엔진이 경계마다 DB 를 다시 읽음 |
| 필요한 이유 | 병렬 분기 취소, 서버 쪽 중단(시간 한도 · 안전 종료), 동기 호출 시간 한도, 결과를 기다리는 자식 실행의 중단 | `abortSignal` 은 [규칙 9](CLE-EXEC-CANCEL.md#신호를-만드는-쪽)의 생산자 넷만 abort 한다. 실행 중지는 신호를 만들지 않으므로 다시 읽기가 유일한 수단이다 |
| 던지는 것 | `error.name === 'AbortError'`(핸들러) | `ExecutionCancelledError`(엔진, `workflow-errors.ts`) |

10. **노드 경계 확인**(구현됨 2026-07-26, 헬퍼 하나로 묶음 2026-11-29): dispatch 순회 루프 세 곳(`runExecution`·`runNodeDispatchLoop`·`executeInline`)과 컨테이너·Parallel 반복(`executeContainerBody` 항목 경계, `executeParallelBranchBody` 노드 경계)은 노드 경계 헬퍼 `assertNodeBoundary()` 를 부른다. 헬퍼는 네 가지를 차례로 본다.
    - 실행 신호(`context.abortSignal`)가 서버 쪽 중단 태그로 abort 됐으면 그 중단 에러를 던진다([노드 취소](CLE-EXEC-CANCEL.md#취소-에러-분류) 규칙 23).
    - 실행 신호가 [동기 서브 워크플로우 시간 한도](../CLE-NODE-FLOW/CLE-NODE-SUBWF-TIMEOUT.md#한도를-넘긴-호출)나 [결과를 기다리는 자식 실행](CLE-EXEC-AWAIT.md)의 중단으로 abort 됐으면 그 이유를 그대로 던진다. 컨테이너도 한도를 넘긴 뒤 다음 항목으로 가지 않는다.
    - 워크플로우 시간 한도를 넘었으면 `ExecutionTimeLimitError` 를 던진다. 이 판정은 선형 루프 두 곳(`runExecution`·`runNodeDispatchLoop`)에서만 한다. inline · 컨테이너 · Parallel 분기는 바깥 선형 루프의 판정과 세그먼트 신호에 기댄다.
    - 실행 행을 다시 읽는다. `cancelled` 면 `ExecutionCancelledError` 로, `failed` 이고 `error.code` 가 `SERVER_INTERRUPTED` 면 `ServerShutdownInterruptedError` 로 dispatch 를 멈춘다. `error` 컬럼은 행이 `failed` 일 때만 읽는다. 다른 사유의 `failed` 는 멈추지 않는다. 백그라운드 서브그래프가 부모와 실행 id 를 함께 쓰므로 부모 실패에 본문이 끊기지 않게 하려는 것이다.

    이 확인은 기록되는 상태를 바꾸지 않는다. 서버 쪽 중단은 `failed` 다. 한도를 넘긴 호출은 [에러 포트](../CLE-NODE-FLOW/CLE-NODE-SUBWF-TIMEOUT.md#한도를-넘긴-호출)로 간다.
11. **컨테이너 항목 경계는 250ms 로 묶는다**: 컨테이너 안에서는 항목 경계마다 확인한다. `CONTAINER_CANCEL_CHECK_THROTTLE_MS = 250` 안에 다시 부르면 직전 결과를 쓴다. 선형 노드 경계와 Parallel 분기 노드 경계는 묶지 않고 매번 조회한다.
12. **턴 경계 확인**(구현됨 2026-07-27): 멀티턴 AI 는 턴마다 park 로 세그먼트가 끝나 노드 경계 확인에 닿지 않는다. 그래서 `AiTurnOrchestrator` 가 **턴 경계**에서 취소 확인(`assertExecutionNotCancelled`, 행 다시 읽기만 한다)을 직접 부른다. 이 호출은 턴 실패를 `FAILED` 로 마감하는 try/catch **바깥**에 있어야 한다. 안에 두면 취소가 실패로 잘못 분류된다. SOP 에이전트 노드의 턴도 멀티턴 AI 와 같은 재개 경로로 돌므로 같은 턴 경계 확인을 쓴다([SOP 에이전트 노드 — 실행 「시간 한도와 취소」](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#시간-한도와-취소)). 이 노드의 턴은 [이어받은 첫 턴](../CLE-NODE-AI/CLE-NODE-SOP-CARRY.md#첫-턴)까지 모두 재개 턴 경로로 돌고 엔진이 이 경로에서 신호를 넘기지 않아 진행 중에 끊기지 않는다([노드 취소](CLE-EXEC-CANCEL.md#신호를-만드는-쪽) 규칙 9). 턴 끝의 저장(체크포인트 · 추적 이벤트 · `turnDebug`)은 규칙 13 의 짝 전이 종결 가드를 거치므로 실행이 이미 종결됐으면 반영되지 않는다.
13. **park·재개 짝 전이의 종결 가드**(구현됨 2026-07-27): 실행과 노드 실행을 한 트랜잭션으로 옮기는 경로는 같은 트랜잭션에서 대상 행을 `SELECT … FOR UPDATE` 로 잠그고 **비종결 상태를 확인한 뒤에만** 쓴다. 확인 없이 쓰면 턴 진행 중 도착한 실행 중지가 덮여 **취소가 사라진다**. 선점을 보면 짝 노드 실행을 `cancelled` 로 표시한 뒤 `ExecutionCancelledError` 를 전파한다. 이 가드를 쓰는 곳은 짝 전이, `finalizeFailedExecution`, `failFirstSegmentSetup`, AI 턴 마감에서 노드 실행만 저장하는 `tryLockActiveExecutionAndSaveNodeExec` 다. 이 함수는 두 곳에서 부른다. 재개된 멀티턴 대화가 정상으로 끝나면 실행을 `running` 으로 둔 채 노드 실행을 완료로 저장한다. 재개 턴이 에러로 끝나면 노드 실행을 `failed` 로 저장한다([재개 턴 에러 마감](CLE-EXEC-STATE-TURNFAIL.md#마감-순서)). 마지막 턴 재시도 재진입에 한해 비종결 판정에 `failed` 가 조건부로 들어간다(`allowRetryReentry` opt-in). 자세한 내용은 [실행 상태 머신과 대기·재개](CLE-EXEC-STATE.md) 의 원자성 보장에 있다. 부른 쪽이 기다리는 자식 실행을 끊을 때는 짝 노드 실행을 함께 쓰지 않으므로 잠금 대신 `pending` · `running` 을 조건으로 건 UPDATE 하나로 실행 행만 바꾼다([기다림과 중단](CLE-EXEC-AWAIT.md#기다림과-중단)).
14. **마지막 턴 재시도 종결 가드**(구현됨 2026-07-28): 재진입의 종결(`completed`·`failed`·`cancelled`)은 메모리 엔티티를 믿지 않는다. 재진입 전이(`failed → running`)가 **다른 엔티티 인스턴스**에 적용돼 종결 시점의 메모리 `status` 가 낡았을 수 있다. 그래서 종결 직전에 **행을 다시 읽어 비종결을 확인**하고 그 상태에서 목표로 옮길 수 없거나 조건부 UPDATE 가 0행이면 **저장과 종결 이벤트 발행을 모두 건너뛴다**. 0행이어도 `completed`·`failed` 전이에는 규칙 16 의 `active_running_ms` 가산이 예외로 일어나고 `cancelled` 로 마감하는 갈래는 가산하지 않는다. 확인 없이 쓰면 턴 진행 중 도착한 실행 중지가 `failed`·`completed` 로 덮여 취소가 사라진다. `retry-turn.service.ts` 의 `completeRetryExecution`·`failRetryExecution` 이 공용 `finalizeGuarded` 로 처리한다.
15. **최상위 취소 종결 가드**(`finalizeCancelledExecution`): 조건부 UPDATE(`status IN (비종결)`)가 0행이면 **행을 다시 읽어 DB 값으로 가른다**. 이미 `CANCELLED` 면 **이벤트를 낸다**. `stop()` 은 `running`·`pending` 경로에서 이벤트를 내지 않으므로 여기가 유일한 알림 지점이다. 재시도 턴 중에 멈춘 실행도 `stop()` 은 이벤트를 내지 않고 재시도 턴의 마감(`failRetryExecution`)이 같은 판정으로 낸다. 다른 종결자가 `FAILED`·`COMPLETED` 로 먼저 마감했으면 건너뛴다. 0행이어도 규칙 16 의 `active_running_ms` 가산은 예외이고 이 가산은 `cancelled` 행에만 닿는다. 형제 `finalizeFailedExecution` 은 진입만 같고 0행 뒤의 방향이 반대다. 그쪽은 "덮어쓰지 말라" 가 목적이라 무조건 건너뛴다. 새 취소 마감 경로를 만들 때 무조건 건너뛰기를 기본으로 가정하지 않는다.
16. 이미 `cancelled` 인 행에 종결 경로가 다시 닿아도 **먼저 커밋된 취소 시각(`finishedAt`·`durationMs`)이 기준**이다. 취소할 때 `error` 는 저장하지 않는다. 취소를 실패와 가르고 REST 로 내부 예외 메시지가 나가지 않게 하려는 것이다. 규칙 13~15 의 조건부 UPDATE 가 0행으로 끝난 뒤에도 엔진은 REST 중지로 `cancelled` 가 된 행의 `active_running_ms` 하나만 더한다. 더하는 값은 엔진이 닫은 마지막 실행 구간이고 구간 끝은 중지 시각(`finished_at`)과 지금 중 이른 쪽이라 실행 시간이 `duration_ms` 를 넘지 않는다. 예외는 이 컬럼 하나뿐이다. 상태와 `finishedAt`·`durationMs` 는 그대로다. 근거는 [REST 중지 실행의 마지막 구간은 중지 시각까지 센다](CLE-EXEC-DATA-MODEL.md#rest-중지-실행의-마지막-구간은-중지-시각까지-센다) 에 있다.
17. 규칙 13~15 의 조건부 UPDATE 를 `.query()` 로 실행한 raw `UPDATE … RETURNING` 으로 쓰면 결과는 `[rows, affectedCount]` 튜플이다. 0행 판정은 `updateReturningRows` 를 거쳐 읽는다. QueryBuilder 의 `.update().returning().execute()` 는 이 규칙의 대상이 아니다([raw SQL 결과 읽기 규약](../CLE-ENG/CLE-ENG-RAWQUERY.md) 규칙 1·2).

## 구현 현황

2026-07-28 코드 대조 기준이다.

| 항목 | 상태 | 비고 |
| --- | --- | --- |
| 사용자 실행 중지(`POST /api/executions/:id/stop`, 툴바 Stop) | ✅ | `executions.controller.ts`·`executions.service.ts`·`editor-toolbar.tsx`. 실행 행 UPDATE 까지가 이 행의 범위이고 dispatch 를 멈추는 것은 아래 가드 행이다. 진입점 규칙은 [노드 취소](CLE-EXEC-CANCEL.md) 규칙 7 |
| 노드 경계 확인(`assertNodeBoundary`) | ✅ | 선형 세 곳과 컨테이너(250ms 묶음)·Parallel 반복 루프. 2026-11-29 에 헬퍼 하나로 묶고 서버 쪽 중단 관측을 더했다(`CLE-T-ST51H4`) |
| 멀티턴 AI 턴 경계 취소 확인 | ✅ | `ai-turn-orchestrator.service.ts` |
| park·재개 짝 전이 종결 가드 | ✅ | `execution-engine.service.ts`. mutation 6/6. 선점을 본 소비처의 마감은 공용 헬퍼 `linked-transition-guard.ts` 가 맡는다. 짝 노드 실행을 `cancelled` 로 표시하고 `ExecutionCancelledError` 를 던진다. AI 턴 오케스트레이터와 Form·버튼 상호작용 서비스(park·재개 재claim)가 이 헬퍼를 함께 쓴다(`CLE-T-J6GRJ9`) |
| 최상위 취소 종결 가드(`finalizeCancelledExecution`) | ✅ | 회귀 테스트 세 갈래(이미 취소, 다른 종결자 선점, 다시 읽기 실패) |
| 마지막 턴 재시도 종결 가드 | ✅ | `retry-turn.service.ts`. mutation 13/13 |

남은 과제는 NERV Task 가 추적한다.

- `CLE-T-WKESFB`: 실행 엔진 테스트를 정리한다.

## 구현 위치

- `codebase/backend/src/modules/execution-engine/execution-engine.service.ts` (`assertNodeBoundary`, `assertExecutionNotCancelled`, 짝 전이 가드, `finalizeCancelledExecution`, `markNodeCancelled`)
- `codebase/backend/src/modules/execution-engine/linked-transition-guard.ts` (`assertLinkedTransitionApplied`, 짝 전이 선점 때 짝 노드 실행 마감과 취소 전파)
- `codebase/backend/src/modules/execution-engine/ai-turn-orchestrator.service.ts` (턴 경계 가드)
- `codebase/backend/src/modules/execution-engine/retry-turn.service.ts` (`finalizeGuarded`)
- `codebase/backend/src/modules/execution-engine/workflow-errors.ts` (`ExecutionCancelledError`)

## Rationale

### 사용자 실행 중지는 DB 관측으로 알아챈다

결정일: 2026-07-27

사용자 실행 중지(`POST /api/executions/:id/stop`)는 **`AbortController` 를 만들지 않고** 실행 행을 UPDATE 할 뿐이다. 결정 당시 `context.abortSignal` 을 채우는 곳은 `parallel-executor.ts`(cancel-others-on-fail) 하나뿐이라 **선형 경로와 재개 경로에서 `context.abortSignal` 은 늘 `undefined`** 였다. 2026-11-29 부터 선형 세그먼트에도 신호가 있다. 그 신호를 abort 하는 것은 시간 한도, 안전 종료, 부른 쪽의 중단이다([노드 취소](CLE-EXEC-CANCEL.md) 규칙 9). 실행 중지에는 여전히 전파할 신호가 없어 "신호를 전파하면 된다" 는 접근은 성립하지 않는다. 엔진이 경계마다 행을 다시 읽는 것이 유일한 수단이다.

그래서 `context.abortSignal?.throwIfAborted()` 는 실행 중지의 보장 근거가 되지 못하고 "타임아웃으로 완화된다" 는 판단도 틀렸다. 실제 결함은 취소가 사라지는 것이었다. 2026-07-26 이전에는 노드 경계 가드가 없어 실행 중지 뒤에도 하류 노드가 계속 dispatch 됐다.

### 짝 전이에 종결 가드를 둔다

결정일: 2026-07-27

park·재개 경로는 실행을 메모리에 읽은 뒤 **다시 읽지 않는다**. 그래서 턴이 도는 동안(LLM 호출은 수 초에서 수 분) 도착한 실행 중지가 DB 를 `cancelled` 로 바꿔도 메모리 엔티티는 `running` 이고 상태 전이 검사는 `running → waiting_for_input` 을 정상으로 통과시킨다. 가드가 없으면 그 쓰기가 `cancelled` 를 덮어 **사용자가 누른 실행 중지가 그대로 사라진다**.

같은 트랜잭션 안에서 행을 잠그는(`SELECT … FOR UPDATE`) 것은 확인과 쓰기 사이의 창을 없애기 위해서다. 다시 읽기와 쓰기를 따로 하면 그 사이에 실행 중지가 끼어들 수 있다.

### 취소 시각을 지키는 방식이 두 가지다

결정일: 2026-07-28

이미 `cancelled` 인 행에 종결 경로가 다시 닿을 때 `stop()` 이 쓴 `finishedAt`·`durationMs` 를 지키는 방식이 소비자마다 다르다.

- `finalizeCancelledExecution` 은 **앱 수준 `??` 병합**을 쓴다. 메모리 값이 비었을 때만 채운다. 조건부 UPDATE 가 0행이면 행을 다시 읽어 DB 가 `CANCELLED` 면 이벤트를 내고 다른 종결이면 건너뛴다.
- `finalizeGuarded`(마지막 턴 재시도)는 **SQL `COALESCE(col, :new)`** 를 쓴다. 다시 읽기(`SELECT`)와 `UPDATE` 사이의 창을 믿지 않으려는 것이다. UPDATE 문이 그 순간의 DB 값을 다시 평가하므로 그 사이 다른 트랜잭션이 값을 채웠어도 덮지 않는다. 앱 수준 병합은 `SELECT` 시점 스냅샷으로 판단하므로 같은 창을 닫지 못한다.

두 방식 모두 "먼저 커밋된 취소 시각이 기준" 이라는 같은 계약을 지킨다. 노드 실행 행에서는 `markNodeCancelled` 가 같은 계약을 지킨다. 이미 취소로 닫힌 행이면 저장된 `finishedAt`·`durationMs` 를 그대로 둔다. `durationMs` 만 비어 있으면 저장된 `finishedAt` 으로 계산해 채운다.

`finalizeCancelledExecution` 의 0행 처리는 2026-08-15 에 두 번 고쳤다. 처음에는 호출자가 UPDATE 결과를 읽지 않아 이미 선점된 실행에도 `EXECUTION_CANCELLED` 가 나갔다. 1차 수정은 형제 `finalizeFailedExecution` 을 그대로 따라 0행이면 무조건 건너뛰게 했는데 그러자 **사용자가 누른 실행 중지가 바깥에 알려지지 않았다**. `stop()` 이 `running`·`pending` 경로에서 이벤트를 내지 않아 이 함수가 유일한 알림 지점이었기 때문이다. 그래서 0행의 두 가지 뜻(`stop()` 이 이미 마감함, 다른 종결자가 이김)을 DB 에 실제로 남은 값으로 가르게 했다. UPDATE 가 썼는지만으로는 둘을 가를 수 없다.

### 컨테이너 항목 경계 확인을 250ms 로 묶는다

노드 경계 헬퍼 `assertNodeBoundary` 는 컨테이너(ForEach·Loop·Map)에서 **항목 경계마다** 불린다(2026-11-29 이전 이름은 `assertExecutionNotCancelled`). 묶는 것은 행 다시 읽기 결과이고 신호 태그 확인은 매번 한다. ForEach 입력 배열에는 길이 상한이 없고 중첩 컨테이너는 곱으로 늘어나, 묶지 않으면 항목 수에 비례하는 순차 DB 왕복이 쌓인다.

개수 기준(예: N 개마다 한 번)은 항목마다 걸리는 시간이 고르지 않아 기각했다. 빠른 항목 1000개와 느린 항목 10개에서 같은 개수가 전혀 다른 지연을 뜻한다. 시간 기준은 "취소 관측이 최대 250ms 늦어진다" 는 상한을 항목 특성과 상관없이 보장한다.

### 서버 쪽 중단도 같은 경계에서 관측한다

결정일: 2026-11-29

규칙 10 의 노드 경계 헬퍼는 사용자 실행 중지에 더해 서버 쪽 중단(시간 한도 · 안전 종료)도 본다(`CLE-T-ST51H4` · `CLE-T-6WSCPE`). 그 전에는 경계 확인이 `cancelled` 만 봤다. 그래서 다른 인스턴스의 안전 종료가 행을 `failed` + `SERVER_INTERRUPTED` 로 표시해도 이 인스턴스는 다음 노드를 계속 dispatch 했다.

- **헬퍼 하나로 묶었다**: 신호 태그, 시간 한도, 행 다시 읽기를 경계마다 따로 부르면 다섯 곳의 순서가 어긋나기 쉽다. 순서는 비용이 싼 것부터다. 신호 태그는 메모리만 읽고 행 다시 읽기는 DB 왕복이다.
- **`failed` 는 `SERVER_INTERRUPTED` 일 때만 멈춘다**: 모든 `failed` 에서 멈추는 안은 기각했다. 백그라운드 서브그래프가 부모와 실행 id 를 함께 써서 부모가 실패하면 본문까지 끊긴다.
- **시간 한도는 선형 루프에서만 판정한다**: inline · 컨테이너 · Parallel 분기에서도 판정하는 안은 기각했다. 시간 한도는 바깥 선형 루프가 판정하고, 넘으면 세그먼트 신호를 abort 해서 안쪽 경계는 신호 태그 확인으로 알아챈다. 같은 판정을 여러 곳에 두면 한도 계산이 갈라질 수 있다.
- **에러가 아니라 신호의 `reason` 에서 태그를 읽는다**: 던져진 에러로 판정하는 안은 기각했다. fetch 연쇄가 자기 controller 를 `reason` 없이 abort 해서 에러에 태그가 남지 않는다([노드 취소](CLE-EXEC-CANCEL.md) 규칙 23).

### 0행 분기가 넉 달 동안 닿지 않았다

결정일: 2026-08-30

규칙 13·14 의 "조건부 UPDATE 가 0행이면 건너뛴다" 판정에 쓴 반환값은 `[rows, affectedCount]` 튜플이었다. 그래서 `length > 0` 이 늘 참이었고 0행 분기는 운영에서 닿지 않았다. `8332d9a20`(2026-08-13)이 고쳤다.

영향은 좁다. 노드 경계와 턴 경계의 `assertExecutionNotCancelled()` 는 반환값으로 가르지 않아 영향이 없다. 짝 전이의 `SELECT … FOR UPDATE` 잠금 자체도 정상 동작했다. 영향을 받은 것은 짝 전이의 "0행이면 건너뜀" 과 마지막 턴 재시도 종결의 "0행이면 저장·발행 모두 건너뜀" 이다. 원인은 소비자들이 함께 쓰는 드라이버 메서드(`updateExecutionStatus`) 한 곳이었다. `finalizeCancelledExecution` 은 반환값으로 가르기 시작한 것이 수정 뒤(2026-08-15)라 영향 밖이다.

위 [구현 현황](#구현-현황) 표의 mutation 6/6·13/13 은 드라이버 mock 경계 **안쪽**의 로직 검증이다. mock 이 불리언을 정직하게 돌려주는 세계에서 가드 로직은 옳았다. 그러나 그때 실제 드라이버는 튜플을 행 배열로 오해해 늘 참을 돌려줬다. "mutation N/N 검증" 은 로직이 옳다는 뜻이지 그 분기가 실제로 탔다는 뜻이 아니다. 헬퍼 경계 안쪽 검증은 그 경계 **밖**의 계약이 참일 때만 결론으로 이어진다. 불변식은 [raw SQL 결과 읽기 규약](../CLE-ENG/CLE-ENG-RAWQUERY.md) 이 정한다.

### 종결 가드가 0행이어도 실행 시간은 더한다

결정일: 2026-11-14

규칙 13~15 의 종결 가드는 먼저 커밋된 상태와 종결 컬럼(`finished_at`·`duration_ms`)을 덮지 않으려는 장치다. 규칙 16 의 가산은 `active_running_ms` 하나만 쓰고 그 컬럼들을 건드리지 않으므로 가드가 막을 대상이 아니다. 0행이라고 이 가산까지 버리면 중지된 실행의 실행 시간에서 마지막 구간이 빠진다. 결정 근거는 [REST 중지 실행의 마지막 구간은 중지 시각까지 센다](CLE-EXEC-DATA-MODEL.md#rest-중지-실행의-마지막-구간은-중지-시각까지-센다) 에 있다.


