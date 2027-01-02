---
id: "CLE-EXEC-CONTAINER-BG"
title: "컨테이너 실행 — Background 본문"
type: "design"
version: 7
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-EXEC-CONTAINER"
ancestors: ["CLE-VISION", "CLE-EXEC", "CLE-EXEC-CONTAINER"]
area: "CLE-EXEC"
content_hash: "fbcd61257861160f7fa8b913ff9050ffd1e2d2aa48ef20d61422cf30934d8a7a"
read_as: "approved_fallback"
task: "CLE-T-BHBXYK"
source_paths: ["spec/5-system/4-execution-engine.md"]
mirror_sha256: "559e26f8a21ed7be61d49892c4ef2cc25f4423673cdba4e2df2802cda55a29cf"
etag: "sha256-3342947337e562083f02886c3d46e4c4f7397f66636c9d85cc404c8cb06cc9b7"
---
> 구현 상태: 부분 구현 · 원문: `spec/5-system/4-execution-engine.md` (§3.0~§3.4 중 Background 본문) · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

이 문서는 [컨테이너 실행](CLE-EXEC-CONTAINER.md) 의 하위 문서로 엔진이 Background 본문을 별도 큐로 넘겨 실행하는 방법과 컨테이너 본문 안에 둔 Background 의 처리를 정한다. Background 노드의 설정 · 격리 계약 · 모니터링 API 는 [Background 노드](../CLE-NODE-LOGIC/CLE-NODE-BACKGROUND.md) 가 정한다.

## Background 본문 실행

Background 노드는 컨테이너 소속(`container_id`) 모델을 쓰지 않는다. `background` 포트 연결선으로 본문 진입점을 찾고 별도 BullMQ 큐 `background-execution` 과 워커가 본문을 비동기로 실행한다(컨테이너 박스를 쓰지 않는 평면 구조). 컨테이너 본문 안에 둔 Background 라면 본문 노드에도 `containerId` 가 있다. 이 값은 에디터 연결선 체인 규칙이 준 위치 속성으로, Background 가 놓인 컨테이너를 가리킬 뿐이다([컨테이너 본문 안 Background](#컨테이너-본문-안-background)). 노드 동작·격리 계약·모니터링 API 는 [Background 노드](../CLE-NODE-LOGIC/CLE-NODE-BACKGROUND.md) 가 기준이다. 이 절은 엔진 쪽 동작만 적는다.

```mermaid
sequenceDiagram
  participant M as 메인 흐름
  participant E as ExecutionEngineService
  participant Q as background-execution 큐
  participant W as Background 워커
  M->>E: Background 핸들러 완료(main 포트로 입력 통과)
  E->>Q: scheduleBackgroundBody 가 스냅샷과 본문 진입점 발행
  M->>M: 다음 노드로 계속
  Q->>W: 작업 전달
  W->>W: executeBackgroundSubgraph 가 격리 컨텍스트로 본문 실행
  W-->>M: 실패해도 메인 실행 상태에 영향 없음
  W->>W: notifyOnFailure 면 인앱 알림
```

1. `main` 포트로 입력을 바로 넘겨 메인 흐름이 계속된다.
2. 핸들러가 끝난 직후 `ExecutionEngineService.scheduleBackgroundBody()` 가 현재 컨텍스트 스냅샷과 본문 진입점을 `background-execution` 큐에 넣는다. 스냅샷 항목의 기준은 [Background 노드 §실행 로직](../CLE-NODE-LOGIC/CLE-NODE-BACKGROUND.md#실행-로직) 이다. 대화 스레드는 `{ ...thread, turns: [...thread.turns] }` 형태로 `turns` 배열까지 새로 복사해 싣는다.
3. 워커의 `executeBackgroundSubgraph()` 가 `background` 포트 연결선에서 앞으로 닿는 서브그래프를 격리된 컨텍스트로 실행한다. 본문 노드 실행은 `parentNodeExecutionId` 로 묶인다.
4. 본문이 끝나거나 실패하면 설정에 따라 `NotificationsService` 로 알린다.

- 본문은 메인 실행과 같은 `execution_id` 를 쓴다. 노드 실행 묶음, WebSocket 채널, 권한의 1차 키가 모두 이것이다. 다만 **메모리의 실행 컨텍스트 Map 키만** 따로 `bg:<executionId>:<backgroundRunId>` 를 써서 부모 컨텍스트와 격리하고 `executeBackgroundSubgraph` 가 자기 `finally` 에서 정리한다. 이 키의 분류는 [실행 컨텍스트](CLE-EXEC-CONTEXT.md) 가 정한다.
- 본문 노드의 `parentNodeExecutionId` 는 Background 노드 자신의 노드 실행 ID 를 가리킨다.
- 본문의 Parallel 도 엔진의 Parallel 실행 경로를 탄다(`PARALLEL_ENGINE=v1`). 본문은 격리된 새 컨텍스트에서 실행되므로 Parallel 중첩 깊이를 1부터 센다. 병렬 분기 본문이나 컨테이너 본문에 둔 Background 의 본문도 저장 규칙 `parallel:nested-depth-exceeded` 와 실행 사전 검사 모두 깊이 1 부터 센다. 병렬 분기 안 Background 본문의 블로킹 노드는 사전 검사가 `PARALLEL_INVALID_CHILD` 로 막지 않고 본문이 그 지점에서 에러 없이 끝난다([Parallel 노드 — 놓인 위치와 중첩 §저장 규칙과 실행 검사의 범위](../CLE-NODE-LOGIC/CLE-NODE-PARALLEL-NEST.md#저장-규칙과-실행-검사의-범위), [본문 안 Parallel](CLE-EXEC-CONTAINER.md#본문-안-parallel)).
- 본문 실패는 메인 실행 상태에 영향을 주지 않는다.
- 본문의 Workflow 노드도 메인 흐름에서처럼 서브 워크플로우를 동기 · 비동기로 부른다. 동기로 부른 서브 워크플로우는 본문의 격리된 컨텍스트에서 돈다.
- 본문의 시간 한도(`maxDurationMs`)와 본문이 동기로 부른 [서브 워크플로우의 시간 한도](../CLE-NODE-FLOW/CLE-NODE-SUBWF-TIMEOUT.md)는 따로 잰다. 먼저 지난 쪽이 결과를 정한다. `maxDurationMs` 가 먼저 지나면 본문이 실패로 끝난다. 서브 워크플로우 한도가 먼저 지나면 호출 노드가 `SUB_WORKFLOW_TIMEOUT` 으로 에러 포트를 타고 본문은 에러 연결선을 따라 이어진다.
- 재귀 깊이는 Background 노드가 놓인 깊이에서 이어 센다. 서브 워크플로우 안의 Background 는 작업에 그 깊이(`recursionDepth`)를 싣고 워커가 본문 컨텍스트에 되살린다. 맨 바깥 Background 의 작업과 필드를 넣기 전에 큐에 들어간 작업은 0 부터 센다.
- 동기로 부른 서브 워크플로우 안의 Background 는 작업에 자기 노드가 있는 워크플로우 ID(`bodyWorkflowId`)를 싣고 워커는 그 워크플로우의 그래프에서 본문을 찾는다. 작업의 `workflowId` 는 맨 바깥 워크플로우이고 실패 알림이 이 값을 쓴다. `bodyWorkflowId` 가 없는 작업은 `workflowId` 의 그래프에서 본문을 찾는다.
- 본문 진입 노드가 그래프에 없으면 워커는 경고 로그를 남기고 그 진입점에서는 아무 노드도 실행하지 않는다. 에러로 다루지 않는다.
- 대화 스레드는 발행 시점 스냅샷으로 격리된다. 본문에서 생긴 턴은 메인 스레드에 영향이 없고 반대도 같다([대화 스레드](../CLE-IX/CLE-IX-THREAD.md)).
- 본문이 실패하고 `notifyOnFailure=true` 이면 **워크스페이스 관리자에게 인앱 알림**(`type: background_failed`, `channel: in_app`)을 보낸다. 이메일 채널과 실행자(`executed_by`) 수신은 현재 지원하지 않는다.
- 실행 상세 화면은 성공·실패와 상관없이 Background 본문 결과를 별도 섹션으로 보인다([에디터 실행과 디버깅](CLE-EXEC-RUN.md) 의 실행 결과 드로어).

### 본문의 입력 대기

본문은 사용자 입력을 기다리지 않는다. 본문을 밖에서 재개할 경로가 없기 때문이다. 본문의 노드가 입력을 기다려야 하면(폼, 버튼, AI 대화) 엔진은 다음과 같이 처리한다([REQ-BGRUN-010](../CLE-NODE-LOGIC/CLE-NODE-BACKGROUND.md#요구사항)).

1. 본문 전체를 그 지점에서 에러 없이 끝낸다. 남은 본문 노드는 실행하지 않는다. 실패로 세지 않으므로 실패 알림도 보내지 않는다.
2. 그 노드의 실행 기록을 `skipped` 로 닫는다. 종료 시각을 채우고 `error` 에 코드 `BACKGROUND_BODY_INPUT_WAIT` 와 멈춘 사유(`message`)를 적는다. 사유에는 입력을 기다려야 했던 노드의 라벨이 들어간다. 노드가 돌려준 대기 출력은 실행 기록과 출력 캐시에 남기지 않는다. 닫는 실행 기록마다 `execution.node.skipped` 이벤트를 보내고 이벤트의 `error` 에 사유 문자열을 싣는다.
3. 이미 끝난 노드의 실행 기록은 바꾸지 않는다.
4. 메인 실행 행은 상태 · 대화 스레드 · 호출 체인(`resume_call_stack`) 가운데 어느 것도 쓰지 않는다. 입력 대기 이벤트도 보내지 않는다. 그래서 메인이 다른 노드에서 입력을 기다리는 동안 본문이 끝나도 메인은 그대로 재개된다.

본문의 Workflow 노드가 동기로 부른 서브 워크플로우 안에서 입력을 기다려야 할 때도 본문 전체를 끝낸다. 그때는 입력을 기다려야 하는 노드와 그 노드까지 이어진 호출 Workflow 노드를 모두 `skipped` 로 닫는다. 호출이 여러 겹이면 바깥 호출 노드까지 닫고 `error` 는 모두 같다.

컨테이너와 Parallel 의 금지 규칙은 본문 안에서도 그대로다. 입력을 기다려야 하는 노드가 놓인 위치에 따라 처리가 갈린다.

| 놓인 위치 | 처리 |
| --- | --- |
| 본문 | 본문 전체를 에러 없이 끝낸다 |
| 본문에서 동기로 부른 서브 워크플로우(중첩 포함) | 본문 전체를 에러 없이 끝낸다 |
| 본문 안 컨테이너 본문이나 병렬 분기 | 메인 흐름과 같은 금지 규칙으로 실패한다([본문 제약](CLE-EXEC-CONTAINER.md#본문-제약)) |
| 본문 안 컨테이너 본문이나 병렬 분기에서 동기로 부른 서브 워크플로우 | 기다리기 전에 그 노드가 실패하고 노드 에러 정책을 따른다([본문 제약](CLE-EXEC-CONTAINER.md#본문-제약)) |
| 비동기로 부른 서브 워크플로우 | 별도 실행이므로 그 실행이 입력을 기다린다 |

컨테이너 본문 안에 둔 Background 의 본문 노드는 첫 행을 따른다. 컨테이너가 직접 실행하는 노드가 아니기 때문이다.

### 컨테이너 본문 안 Background

Loop · ForEach · Map 본문 안의 Background 도 메인 흐름의 Background 처럼 본문을 큐에 넣는다. 본문 루프는 `PARALLEL_ENGINE` 값과 상관없이 Background 를 이 경로로 넘긴다.

| 규칙 | 설명 |
| --- | --- |
| 발행 횟수 | 회차마다 한 번 큐에 넣는다. 회차가 3번이면 작업도 3개다 |
| 진입 입력 | 그 회차에 Background 노드가 받은 입력이다. 기준은 [Background 노드](../CLE-NODE-LOGIC/CLE-NODE-BACKGROUND.md#본문-진입-background-포트-fire-and-forget) 의 본문 진입 입력 표다 |
| 회차 루프 | `background` 포트 뒤 노드는 회차 루프에서 실행하지 않는다. 워커만 실행한다 |
| 본문 노드 소속 | 에디터의 연결선 체인 규칙에 따라 `background` 포트 뒤 노드도 Background 와 같은 컨테이너 소속을 받는다 |
| 작업 범위 | 작업에 Background 가 속한 컨테이너 ID(`containerScopeId`)를 싣는다. 워커는 그 컨테이너의 본문 노드만으로 그래프를 만들어 진입점부터 실행한다. 큐에 넣은 뒤 그 컨테이너가 워크플로우에서 지워졌으면 워커가 만든 그래프가 비어 경고 로그를 남기고 본문을 실행하지 않은 채 오류 없이 끝난다. 필드가 없는 작업(맨 바깥 Background, 필드를 넣기 전에 큐에 들어간 작업)은 맨 바깥 그래프로 실행한다 |
| 병렬 분기 | 컨테이너 본문 안 Parallel 의 병렬 분기에 둔 Background 도 같은 컨테이너 ID 를 싣는다 |
| 반복 변수 | 큐에 넣는 시점의 ForEach · Map `itemContext`(`$item` · `$itemIndex` · `$itemIsFirst` · `$itemIsLast`)와 Loop `loopContext`(`$loop`)를 작업 스냅샷에 복사해 싣고 워커가 본문 실행 컨텍스트에 되살린다. 그래서 본문 노드는 큐에 넣은 회차의 값을 읽고 컨테이너가 다음 회차로 넘어가도 값이 바뀌지 않는다. 병렬 분기에 둔 Background 는 그 병렬 분기가 이어받은 반복 변수를 싣는다. 병렬 분기가 바깥 반복 변수를 이어받는 규칙([본문 안 Parallel](CLE-EXEC-CONTAINER.md#본문-안-parallel), [Parallel 노드 요구사항](../CLE-NODE-LOGIC/CLE-NODE-PARALLEL.md#요구사항))과 같다(NERV 질문 `01a1cd70-d2c0-74dd-9078-f6f0b3492ff3`, 답 A). 맨 바깥 Background 의 작업과 필드를 넣기 전에 큐에 들어간 작업은 본문에서 반복 변수가 비어 있다 |

## 구현 위치

- `codebase/backend/src/modules/execution-engine/execution-engine.service.ts` (`scheduleBackgroundBody`, `executeBackgroundSubgraph`, 본문 루프의 Background 넘기기(`executeContainerBody`))
- `codebase/backend/src/modules/execution-engine/queues/background-execution.queue.ts`, `background-execution.processor.ts`
- `codebase/backend/src/modules/execution-engine/workflow-errors.ts` (입력 대기로 본문을 끝내는 신호 `BackgroundBodyInputWaitSignal`)
- `codebase/backend/src/modules/execution-engine/utils/node-execution-rows.ts` (자기 호출의 노드 실행 행을 고르는 `latestRowInCall`, 메인 흐름을 복원할 때 본문 행을 빼는 `withoutBackgroundBodyRows`)

## Rationale

### Background 본문은 컨테이너 소속 모델을 쓰지 않는다

Background 본문은 메인 흐름과 따로 끝나며 결과가 메인으로 돌아오지 않는다. 반복하며 결과를 모으는 컨테이너 구조와 맞지 않아 `background` 포트 연결선으로 본문을 찾는 평면 구조를 택했다. 캔버스도 본문을 컨테이너 박스로 감싸지 않는다([Background 노드](../CLE-NODE-LOGIC/CLE-NODE-BACKGROUND.md#요구사항)). 본문이 부모와 같은 `executionId` 를 Map 키로 쓰던 때 먼저 끝난 부모가 본문 컨텍스트를 지우는 경쟁이 있었다. 그래서 메모리 Map 키만 따로 둔다. 결정 경위는 [실행 컨텍스트](CLE-EXEC-CONTEXT.md) 에 있다.

컨테이너 본문 안 Background 의 본문 노드가 받는 `containerId` 와 이 결정의 관계는 [본문 안 컨테이너와 Background 도 실행 경로로 넘긴다](#본문-안-컨테이너와-background-도-실행-경로로-넘긴다) 에 있다.

### 본문 안 컨테이너와 Background 도 실행 경로로 넘긴다

결정일: 2026-11-12

이 개정 전에는 본문 루프가 Parallel 만 실행 경로로 넘겼다. 본문 안 Loop · ForEach · Map 은 핸들러만 돌고 안쪽 본문은 실행되지 않았다. 본문 안 Background 는 `main` 으로 입력만 넘겨 본문이 큐에 들어가지 않았고, 워커도 맨 바깥 노드로만 그래프를 만들었다. 스펙은 중첩을 허용했지만 구현이 따라가지 않았다. 그래서 메인 루프와 병렬 분기 루프가 노드 종류에 따라 실행 경로를 고르는 규칙을 본문 루프에도 적용했다.

Background 본문은 여전히 `background` 포트 연결선으로 찾는다([Background 본문은 컨테이너 소속 모델을 쓰지 않는다](#background-본문은-컨테이너-소속-모델을-쓰지-않는다)). 컨테이너 ID 는 워커가 그래프를 만들 단계를 고르는 데만 쓴다.

기각한 대안은 네 가지다.

- **워커가 소속을 무시하고 진입점에서 닿는 노드를 모두 모으는 안**: 안쪽 컨테이너의 본문 노드까지 평평하게 실행해 회차 구분이 깨진다.
- **에디터가 `background` 포트 뒤 노드에 컨테이너 소속을 주지 않게 바꾸는 안**: 저장된 워크플로우의 소속을 옮기는 마이그레이션이 필요하고 캔버스 배치도 바뀐다.
- **컨테이너 본문 안 Background 를 금지하는 안**: 이미 저장된 워크플로우가 검증에서 막히고 회차마다 비동기 작업을 띄우는 쓰임을 잃는다.
- **Background 본문을 컨테이너 소속 모델로 바꾸는 안**: 위의 평면 구조 결정을 뒤집는다.

반복 변수는 사람이 정했다(NERV 질문 `01a1cd70-d2c0-74dd-9078-f6f0b3492ff3`, 답 A). 큐에 넣는 시점의 반복 변수를 작업 스냅샷에 실어 워커가 되살린다([컨테이너 본문 안 Background](#컨테이너-본문-안-background)). 병렬 분기가 바깥 반복 변수를 이어받는 결정(NERV 질문 `01a1b060-de22-7734-a37a-69c25ee314a3`, 답 A)과 같은 규칙이다. 기각한 대안은 두 가지다.

- **반복 변수를 싣지 않는 안**: 필요한 값을 앞 노드 출력으로 넘겨야 한다. 에디터가 `background` 포트 뒤 노드를 컨테이너 본문 노드처럼 그리는 모델과 어긋나고 병렬 분기가 반복 변수를 이어받는 규칙과도 갈린다.
- **컨테이너 본문 안 Background 를 금지하는 안**: 지금 저장된 워크플로우가 실행 오류로 끝난다. 실행 경로를 정할 때도 같은 안을 기각했다.

**호환**: `containerScopeId` 가 없는 작업은 맨 바깥 그래프로 실행하므로 필드를 넣기 전에 큐에 남은 작업도 그대로 돈다. 반복 변수가 없는 옛 작업은 본문에서 반복 변수가 비어 있다(개정 전과 같은 동작). 롤링 배포 중에 옛 워커는 반복 변수 필드를 무시한다.

본문 진입 노드가 받는 입력을 어디서나 Background 노드가 받은 입력으로 맞춘 근거는 [Background 노드 Rationale](../CLE-NODE-LOGIC/CLE-NODE-BACKGROUND.md#본문-진입-노드는-background-노드가-받은-입력을-받는다) 에 있다.

### 본문의 입력 대기는 `skipped` 로 닫고 본문 전체를 끝낸다

결정일: 2026-12-26

본문은 메인 실행과 `execution_id` 를 함께 쓴다. 개정 전 구현은 본문의 입력 대기를 메인 실행 행에 적었다. 메인이 `running` 이면 메인이 `waiting_for_input` 으로 바뀌었고, 메인이 이미 입력을 기다리거나 끝났으면 상태 전이 에러로 본문이 실패했다. 본문의 동기 Workflow 노드는 서브 워크플로우를 시작하지 못하고 실패했다. 두 문제를 함께 고치면서 본문이 부른 서브 워크플로우 안의 입력 대기와 실행 기록의 끝 상태를 정했다(NERV Task `CLE-T-SPW8MA` · `CLE-T-5649E5`).

본문이 부른 서브 워크플로우도 본문에 바로 둔 노드와 똑같이 끝낸다. 같은 노드를 서브 워크플로우로 묶었다고 결과가 달라지지 않는다. 실행 기록은 `skipped` 로 닫는다. 본문 집계가 `skipped` 를 끝난 것으로 세므로 조회 API 와 구독 채널이 모두 `completed` 를 낸다.

기각한 대안은 다음과 같다.

- **서브 워크플로우 안의 입력 대기를 기다리기 전에 실패시키는 안**: 컨테이너 본문 · 병렬 분기와 같은 규칙이고 노드 에러 정책을 쓸 수 있다. 대신 본문에 바로 둔 노드와 결과가 갈리고 실패 알림이 간다. 컨테이너와 Parallel 은 결과를 모아 다음 노드로 넘기므로 빠진 결과를 에러로 알려야 하지만, 본문의 결과는 메인 흐름으로 돌아오지 않는다.
- **`cancelled` 로 닫는 안**: 중단이라는 뜻에는 더 가깝다. 대신 `cancelled` 는 취소 경로에서만 쓰는 상태이고([실행 상태 머신과 대기·재개](CLE-EXEC-STATE.md#노드-실행-상태)), 본문 집계가 이 상태를 세지 않아 조회 API 가 계속 `running` 을 낸다. 본문 취소를 어떻게 표시할지([미결 사항](../CLE-NODE-LOGIC/CLE-NODE-BACKGROUND-RUNS.md#미결-사항))도 함께 정해야 한다.
- **`completed` 로 닫는 안**: 바꿀 곳이 가장 적다. 대신 제출받지 않은 폼이 완료로 보인다.

대가: 실행 결과 타임라인은 `skipped` 행을 숨긴다. 멈춘 사유는 Background 노드의 본문 결과에서 본다. 본문 결과에는 본문에 바로 둔 노드만 나온다. 그래서 서브 워크플로우 안에서 멈추면 입력을 기다려야 했던 노드 행은 없고 호출 Workflow 노드 행에 그 노드의 라벨이 든 사유가 보인다. 서브 워크플로우에서 그 전에 끝난 노드는 호출 노드가 숨겨져 타임라인의 맨 위 단계에 보인다.

에러 코드 `BACKGROUND_BODY_INPUT_WAIT` 를 새로 둔 이유는 화면이 사유를 사용자의 언어로 보이게 하려는 것이다([백엔드 문구의 화면 번역](../CLE-UI/CLE-UI-I18N-BACKEND.md)). 노드가 실패한 것이 아니므로 노드 핸들러의 코드를 쓰지 않고 `EngineErrorCode` 에 둔다. 에러 정책과 에러 포트는 이 코드를 다루지 않는다.

재귀 깊이를 이어 세는 이유는 본문이 자기 워크플로우를 부를 때 한도가 걸리게 하려는 것이다. 본문마다 0 부터 세면 본문이 새 작업을 끝없이 만든다.

작업의 `workflowId` 를 본문이 있는 워크플로우로 바꾸는 대신 `bodyWorkflowId` 를 따로 둔 이유는 실패 알림이 `workflowId` 로 맨 바깥 워크플로우를 가리키기 때문이다.

**호환**: 개정 전에 `waiting_for_input` 으로 남은 본문 노드의 실행 기록은 고치지 않는다. 그런 본문은 조회 API 에서 계속 `running` 으로 보인다. 개정 전에는 동기로 부른 서브 워크플로우 안 Background 의 본문이 한 노드도 실행되지 않았다. 워커가 맨 바깥 워크플로우의 그래프에서 본문을 찾았기 때문이다. 개정 뒤에는 실행된다. `bodyWorkflowId` 를 넣기 전에 큐에 들어간 작업과 롤링 배포 중에 옛 워커가 꺼낸 작업은 개정 전처럼 실행되지 않는다.


