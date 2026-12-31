---
id: "CLE-EXEC-AWAIT"
title: "결과를 기다리는 자식 실행"
type: "design"
version: 4
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-EXEC"
ancestors: ["CLE-VISION", "CLE-EXEC"]
area: "CLE-EXEC"
content_hash: "2a595b58200d4bb29eee722a4eff07c67de001adc5d2d6acaf70439a711391cb"
read_as: "approved_fallback"
task: "CLE-T-ZD6VKJ"
source_paths: []
mirror_sha256: "d9483f85b0f80dcbe27ff5a7f4730e2139163a65eab429b2a8cb8eb9458abe34"
etag: "sha256-3b133474f62cc663afb5d7c78a99a0fdabaadedf7ef9f16e299cfa0f8dd9f8ac"
---
> 구현 상태: 구현됨 · 원문: 없음(2026-12-26 에 새로 정한 규칙) · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

부른 쪽이 결과를 기다리는 자식 실행의 규칙을 정한다. 지금 부르는 곳은 [SOP 도구 실행기의 워크플로우 바인딩](../CLE-SOP/CLE-SOP-TOOL-SERVICE-WF.md) 하나다. 엔진의 진입점은 `executeSync` 다.

워크플로우 호출 노드의 두 방식과는 다르다.

| 방식 | 진입점 | 실행 행 | 부른 쪽 |
| --- | --- | --- | --- |
| [워크플로우 호출 노드](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md)의 동기 호출 | `executeInline` | 부모 실행 안에서 돈다 | 기다린다 |
| 워크플로우 호출 노드의 비동기 호출 | `executeAsync` | 자식 실행을 따로 만든다 | 기다리지 않는다 |
| 결과를 기다리는 자식 실행 | `executeSync` | 자식 실행을 따로 만든다 | 기다린다 |

이 문서에는 요구사항 줄이 없다. 부르는 쪽의 요구사항은 [SOP 도구 실행기](../CLE-SOP/CLE-SOP-TOOL.md)에 있다.

## 시작

1. 대상 워크플로우를 ID 와 부른 쪽의 워크스페이스로 찾는다. 없으면 `SUB_WORKFLOW_NOT_FOUND`, 다른 워크스페이스의 것이면 [서브 워크플로우 진입점의 격리 규칙](CLE-EXEC-ENGINE.md#서브-워크플로우-워크스페이스-격리를-fail-closed-로-바꾼다)대로 `WORKFLOW_FORBIDDEN_WORKSPACE` 다. 둘 다 자식을 만들지 않는다. 부른 쪽은 둘을 갈라 보이지 않는다.
2. 부른 실행의 재귀 깊이에 1 을 더한다. [재귀 깊이 한도](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md#실행-로직)를 넘으면 자식을 만들지 않는다.
3. 자식 실행 행을 `pending` 으로 넣는다. `parent_execution_id` 는 부른 실행, `recursion_depth` 는 2 의 값, `caller_node_execution_id` 는 부른 노드 실행의 ID 다.
4. 시작 큐를 거치지 않고 같은 인스턴스에서 바로 돌린다. 비동기 자식 실행과 같다. 그래서 [동시 실행 제한](CLE-EXEC-WORKER-LIMIT.md)에 막혀 기다리는 일은 없고 `running` 인 동안 실행 수에는 든다.

- 입력은 부르는 쪽이 완성해서 넘긴다. 최상위 `identity` 는 [서브 워크플로우 입력](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md#고객-식별)과 같이 뺀다.
- 워크플로우의 활성 여부(`is_active`)는 보지 않는다. 워크플로우 호출 노드와 같다.
- `caller_node_execution_id` 는 부른 쪽이 기다리는 실행이라는 표시다. 비동기 자식 실행과 재실행에는 없다. FK 를 두지 않는다([근거](#표시-열에-fk-를-두지-않는다)).

## 기다림과 중단

부른 쪽은 아래 셋 가운데 먼저 온 것까지 기다린다.

| 먼저 온 것 | 자식 실행의 끝 | 자식의 `error.code` | 취소 사유 |
| --- | --- | --- | --- |
| 자식이 끝났다 | `completed` · `failed` · `cancelled` 그대로 | 그대로 | 그대로 |
| 부른 쪽의 시한이 지났다(신호의 중단 이유가 `TimeoutError`) | `cancelled` | `CALLER_WAIT_TIMEOUT` | `timeout` |
| 부른 실행을 사용자가 취소했다 | `cancelled` | 없음 | `user` |
| 부른 실행이 그 밖의 이유로 끝났거나 부른 쪽의 신호가 시한이 아닌 이유로 끊겼다 | `cancelled` | `CALLER_ENDED` | `system` |

- 부른 실행의 상태는 기다리는 동안에만 1초마다 DB 에서 읽는다. `cancelled` · `failed` · `completed` 를 모두 끝난 것으로 본다. `cancelled` 이고 `error.code` 가 없으면 사용자 취소다. 이때는 자식 행에도 `error` 를 두지 않는다. 자식이 다시 자식을 기다리고 있었으면 같은 규칙으로 이어진다. 부른 실행의 행이 없으면 끝난 것으로 본다.
- `failed` 여도 `finished_at` 이 비어 있으면 끝난 것으로 보지 않는다. [마지막 턴 재시도](CLE-EXEC-STATE-RETRY.md)가 턴을 돌리는 중이다. 재시도는 실행을 `failed` 로 둔 채 `finished_at` 을 비우고 턴을 시작한다. 그 턴에서 부른 자식을 끊지 않으려는 것이다. 재시도 턴이 다시 실패하면 `finished_at` 이 채워지므로 그때 끝난 것으로 본다.
- 그 조회가 실패하면 자식을 끊지 않고 다음 차례에 다시 읽는다. 시한은 조회와 상관없이 지켜진다.
- 끊을 때는 자식 행을 먼저 `cancelled` 로 바꾸고 그다음 자식의 신호를 중단한다. 행은 `pending` · `running` 일 때만 바꾼다. 그 사이 자식이 끝났으면 행을 바꾸지 않고 자식의 결과를 쓴다. 종결 이벤트는 행을 바꾼 쪽이 한 번만 보낸다.
- 신호를 받은 노드는 [노드 취소](CLE-EXEC-CANCEL.md) 규칙대로 외부 I/O 를 멈춘다. 신호를 받지 않는 노드는 하던 일을 마치고 다음 노드 경계에서 멈춘다. 이미 나간 외부 호출은 되돌리지 않는다.
- 부른 쪽은 자식의 마지막 노드가 멈출 때까지 기다리지 않는다. 행을 바꾼 뒤 바로 돌아간다.
- 자식 안에서 비동기로 시작한 다른 실행은 함께 끊지 않는다. 워크플로우 호출 노드의 비동기 호출과 같은 규칙이다.
- 서버가 안전 종료로 자식을 끊으면 자식은 `failed` + `SERVER_INTERRUPTED` 다([안전 종료](CLE-EXEC-RECOVERY-SHUTDOWN.md#안전-종료)). 자식도 이 인스턴스가 도는 세그먼트로 등록되기 때문이다.
- 자식에도 워크플로우의 [누적 실행 시간 한도](CLE-EXEC-WORKER.md)가 걸린다.

```mermaid
sequenceDiagram
  participant T as 부른 쪽
  participant E as executeSync
  participant C as 자식 실행
  participant DB as execution
  T->>E: 워크플로우 · 입력 · 신호
  E->>DB: 자식 행 INSERT(pending, 표시)
  E->>C: 시작
  loop 1초마다
    E->>DB: 부른 실행의 상태 읽기
  end
  alt 자식이 먼저 끝남
    C-->>E: 끝남
  else 시한이 지났거나 부른 실행이 끝남
    E->>DB: 자식 행을 cancelled 로(조건부)
    E->>C: 신호 중단
  end
  E->>DB: 자식 행 다시 읽기
  E-->>T: 상태 · 최종 출력 · error.code
```

## 결과

- 결과는 자식 행을 다시 읽어 정한다. 자식 실행 ID · 상태 · 최종 출력 · `error.code` 를 돌려준다.
- 최종 출력은 마지막으로 실행한 노드의 핸들러 `output` 이다. 워크플로우 호출 노드의 동기 호출과 같은 기준이다([최종 노드 출력](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md#최종-노드-출력)). 자식 행의 `output_data` 에도 같은 값을 둔다. 그래서 실행 내역에서 본 출력과 부른 쪽이 받은 값이 같다.
- 자식이 실패하면 예외를 던지지 않고 상태로 알린다. 부른 쪽이 분류한다.

## 입력 대기를 허용하지 않는다

결과를 기다리는 자식 실행은 `waiting_for_input` 이 되지 않는다. 부른 쪽의 시한이 최대 120초라 입력이 올 때까지 기다릴 수 없다.

- 부르는 쪽이 부르기 전에 [입력을 기다리는 노드](#입력을-기다리는-노드)가 있는지 본다.
- 그래도 노드가 입력 대기를 내면 엔진이 상태를 바꾸지 않고 자식을 끝낸다. 자식은 `failed` + `CALLED_EXECUTION_INPUT_WAIT`, 그 노드 실행은 `skipped` 다. 그 노드까지 이어진 바깥 노드(워크플로우 호출 노드 · 컨테이너 · Parallel)의 실행도 같은 `error.code` 로 `skipped` 다. 컨테이너 본문이나 병렬 분기에서 부른 서브 워크플로우 안이어도 [본문 제약](CLE-EXEC-CONTAINER.md#본문-제약)보다 이 규칙이 먼저다. [Background 본문](CLE-EXEC-CONTAINER-BG.md)과 같은 방식이고 노드의 에러 처리 정책과 재시도는 이 끝을 바꾸지 못한다.
- 메시지는 늘 같다: `This workflow was called for a result and cannot wait for user input.`

### 입력을 기다리는 노드

워크플로우 하나를 보고 입력을 기다릴 수 있는지 정하는 규칙이다. 저장할 때의 그래프 경고와 부르기 전의 확인이 같은 함수를 쓴다.

| 노드 | 기다리는 때 |
| --- | --- |
| 폼 | 늘 |
| 템플릿 · 테이블 · 차트 · 캐러셀 | 이동만 하는 링크 버튼을 포함해 버튼이 하나라도 있을 때 |
| AI 에이전트 · 정보 추출기 | 멀티턴일 때 |
| SOP 에이전트 | 늘 |
| 워크플로우 호출(동기) | 부르는 워크플로우에 입력을 기다리는 노드가 있을 때 |

- 비활성으로 꺼 둔 노드는 보지 않는다. 그 밖의 노드는 실제로 지나갈 분기인지 따지지 않고 모두 본다.
- 동기 호출은 같은 워크스페이스 안에서 재귀 깊이 한도까지 따라간다. 이미 본 워크플로우는 다시 보지 않는다. 비동기 호출은 부모를 멈추지 않아 따라가지 않는다.
- Background 본문의 노드도 센다. 본문에서는 어차피 입력을 받지 못하고 끝난다.

## 버려진 자식 실행

부른 서버가 죽으면 자식을 기다리는 쪽이 없어진다. 이런 자식은 다시 돌리지 않고 닫는다.

- 대상은 `caller_node_execution_id` 가 있고 상태가 `pending` · `running` 이며 `started_at` 이 5분(`AWAITED_CHILD_STALE_MS`)보다 오래된 실행이다.
- `running` 은 `failed`, `pending` 은 `cancelled` 로 닫고 `error.code` 는 둘 다 `CALLER_LOST` 다. `cancelled` 로 닫은 자식의 취소 사유는 `system` 이다. 그 아래 `running` 노드 실행 행도 `failed` 로 함께 닫는다. 실행 행은 상태를 조건으로 건 UPDATE 로 바꾸므로 그 사이 끝난 실행을 덮지 않는다.
- 닫은 실행마다 종결 이벤트(`execution.failed` · `execution.cancelled`)를 보내고 실행 지표에 센다. 함께 닫은 노드 실행 행은 이벤트로 알리지 않는다.
- 서버가 뜰 때 한 번, 그 5분 뒤에 한 번 더 본다. 뜰 때만 보면 막 죽은 서버의 자식은 아직 5분이 안 돼 남는다. 조건부 UPDATE 라서 여러 인스턴스가 함께 봐도 결과가 같다. 실패하면 로그만 남긴다.
- [부팅 복구 스캔](CLE-EXEC-RECOVERY-REDRIVE.md#부팅-복구-스캔)의 재구동은 표시가 있는 실행을 고르지 않는다. 고르는 UPDATE 의 조건에 `caller_node_execution_id IS NULL` 을 둔다. 순서에 기대지 않는다.
- 같은 스캔의 [작업을 잃은 대기 중 실행](CLE-EXEC-RECOVERY-REDRIVE.md#부팅-복구-스캔) 회수도 표시가 있는 실행을 고르지 않는다. 이 자식은 큐를 거치지 않으므로 큐 대기 한도를 적용할 까닭이 없다. 두 규칙이 겹치면 먼저 도는 쪽에 따라 에러 코드와 취소 사유가 달라진다.
- 5분은 부른 쪽 시한의 최댓값(SOP 도구 시한 120초)보다 길어야 한다. 짧으면 살아 있는 자식을 닫는다. 도구 시한의 최댓값을 올리면 이 값도 함께 본다. 두 값의 관계는 테스트가 견준다.

## 실행 내역 · 알림 · 통계

- 자식 실행은 실행 내역에 따로 보이고 출처는 서브 워크플로우다. 부모 실행으로 이어진다. AI 어시스턴트의 실행 조회도 이 자식을 직계 자식 실행으로 돌려준다([실행 조회 도구](../CLE-WF/CLE-WF-ASSIST-TOOLS-EXEC.md)).
- 실행 실패 알림은 보내지 않는다. 부모가 있는 실행의 지금 규칙과 같다.
- 통계와 실패율 알림 규칙에는 비동기 자식 실행과 같이 든다. 시한과 부른 쪽의 끝으로 끊긴 자식은 `cancelled` 라서 실패로 세지 않는다.
- 자식 실행을 [재실행](CLE-EXEC-RERUN.md)하면 표시가 없는 보통 실행이 된다.

## 구현 위치

- `codebase/backend/src/modules/execution-engine/execution-engine.service.ts` (`executeSync`, `runExecution` 의 바깥 신호 · 입력 대기 금지)
- `codebase/backend/src/modules/execution-engine/awaited-child.ts` (중단 이유 태그와 `error.code` 정하기, 부른 실행의 상태 보기)
- `codebase/backend/src/modules/execution-engine/recovery/stuck-execution-recovery.service.ts` (버려진 자식 실행 닫기, 재구동과 대기 중 실행 회수의 제외 조건)
- `codebase/backend/src/modules/execution-engine/events/cancellation-reason.ts` (취소 사유)
- `codebase/backend/src/nodes/core/error-codes.ts` (`EngineErrorCode`)
- `codebase/packages/graph-warning-rules/src/input-wait.ts` (입력을 기다리는 노드인지 정하기)
- `codebase/backend/src/modules/workflows/workflow-input-wait.ts` (동기 호출을 따라가며 워크플로우 전체 보기)
- `codebase/backend/migrations/V169__sop_workflow_binding.sql` (`execution.caller_node_execution_id`)
- `codebase/backend/test/sop-tool-workflow.e2e-spec.ts`

## Rationale

### 부모 실행 안에서 돌리지 않고 따로 만든다

결정일: 2026-12-26

- `executeInline` 은 부모의 실행 컨텍스트를 함께 쓴다. SOP 에이전트 노드의 턴은 재개 경로에서 돌아 그 컨텍스트를 이어 줄 자리가 없고, 자식 노드의 출력이 대화 실행의 타임라인에 섞인다.
- 따로 만들면 시한이 지났을 때 그 실행만 끊고 무엇이 어디까지 됐는지 실행 내역에서 볼 수 있다.
- 대가: 자식이 도는 동안 실행 수가 하나 더 든다.
- 기각: 비동기 호출로 시작하고 끝날 때까지 DB 를 읽는 안. 시한이 지났을 때 자식의 노드를 멈출 신호가 없다.

### 끊긴 자식은 실패가 아니라 취소로 끝낸다

결정일: 2026-12-26

- 자식의 잘못이 아니라 부른 쪽이 더 기다리지 않은 것이다. 큐에서 오래 기다린 실행을 `cancelled` + `EXECUTION_QUEUE_WAIT_TIMEOUT` 으로 끝내는 규칙과 같다.
- 실패로 두면 시한이 짧은 도구 하나 때문에 워크플로우의 실패율이 오른다.
- 사용자가 부모를 취소한 경우에는 자식에도 코드를 두지 않는다. 사용자 취소에는 `error` 가 없다는 [알림 계약](../CLE-IX/CLE-EIA-NOTIFY-EVENTS.md)을 자식에도 그대로 지킨다.
- 부모가 그 밖의 이유로 끝났으면 `CALLER_ENDED` 를 둔다. 코드가 없으면 시간 한도로 끝난 부모의 자식도 「사용자가 취소」로 알려진다.
- 기각: 부모의 사용자 취소에도 코드를 두고 사유만 `user` 로 하는 안. `error` 가 있으면 시스템 취소라고 보는 받는 쪽이 자식의 취소를 잘못 읽는다.

### 부른 실행의 끝은 DB 를 읽어 안다

결정일: 2026-12-26

- 사용자 중지는 신호를 만들지 않고 행만 바꾼다([노드 취소](CLE-EXEC-CANCEL.md) 규칙 7). 재개 턴에는 엔진 신호가 없다. 그래서 신호만으로는 부모의 끝을 알 수 없다.
- 다른 도구 호출은 부모가 끝나도 시한까지 그대로 둔다. 자식 실행은 여러 노드가 이어서 돌아 그 사이에 쓰기가 더 나갈 수 있으므로 1초마다 본다.
- 마지막 턴 재시도에서는 실행이 처음부터 `failed` 라 상태만으로 끝을 알 수 없다. 그래서 재시도 턴이 도는 동안 비어 있는 `finished_at` 을 함께 본다. 재시도끼리 겹치지 않게 막는 [실행 단위 claim](CLE-EXEC-STATE-RETRY.md) 이 쓰는 표지와 같다(2026-12-27 고침).
- 재시도 턴이 도는 중에 서버가 죽으면 `finished_at` 이 빈 채로 남는다. 자식도 같은 인스턴스에서 돌아 함께 멈추므로 이 표지를 보고 계속 도는 자식은 없다. 남은 표지는 부팅 복구 스캔이 푼다([멈춘 재시도 턴의 실행](CLE-EXEC-RECOVERY-LEFTOVER.md#멈춘-재시도-턴의-실행)).
- 기각: 처음 읽은 상태가 `failed` 면 재시도로 보는 안. 처음에는 이렇게 했다. 첫 조회가 실패하거나 늦은 사이 부른 실행이 정말 실패하면 재시도로 잘못 보아 자식이 시한까지 돌았다. 재시도 턴이 다시 실패해도 알 수 없었다.
- 기각: 재개 턴에 엔진 신호를 넘기는 안. AI 노드를 포함한 모든 재개 턴의 규칙이 바뀐다.

### 입력 대기는 에러 처리 정책을 거치지 않고 끝낸다

결정일: 2026-12-26

- 부른 쪽은 시한 안에 결과를 받아 절차의 판정에 쓴다. 노드를 건너뛰거나 기본 출력으로 이어 간 결과를 돌려주면 사람이 입력하지 않은 값으로 판정하게 된다.
- 부르기 전에 이미 확인하므로 그 확인을 지나친 경우에만 닿는 안전망이다. 예를 들어 확인한 뒤에 워크플로우가 바뀌었거나 노드의 설정이 실행할 때 정해지는 경우다.
- [컨테이너 본문에서 부른 서브 워크플로우](CLE-EXEC-CONTAINER.md#본문에-입력-대기-노드를-두지-않는다)의 입력 대기에는 막힌 노드의 에러 처리 정책을 적용한다. 그 결과는 같은 작성자가 만든 부모 워크플로우가 쓴다. 여기서는 절차가 쓰고 그 절차의 작성자는 부른 워크플로우의 정책을 모른다. 그래서 규칙을 다르게 둔다.

### 버려진 자식은 다시 돌리지 않는다

결정일: 2026-12-26

- 다시 돌려도 결과를 받을 쪽이 없다. 부모의 턴이 다시 처리되면 쓰기는 호출 기록 때문에 다시 부르지 않고 읽기는 새 자식을 만든다.
- 쓰기 노드가 있는 자식을 다시 돌리면 고객에게는 결과를 모른다고 답한 뒤에 접수가 한 번 더 될 수 있다.
- 자식은 큐 작업 없이 돌아 BullMQ 의 stalled 재배달로도 드러나지 않는다. 그래서 부팅 복구 스캔의 30분보다 짧은 기준을 따로 둔다.
- 기각: 5분마다 되풀이해서 보는 안. [새 주기 스캐너를 두지 않는다](CLE-EXEC-RECOVERY-REDRIVE.md#작업을-잃은-대기-중-실행은-부팅-스캔이-취소한다)는 원칙이 있고, 자식을 버리는 것은 서버가 죽은 때뿐이라 뜰 때와 5분 뒤 한 번으로 정리된다. 죽은 서버가 다시 뜨지 않으면 다음에 어느 서버든 뜰 때 닫는다.

### 표시 열에 FK 를 두지 않는다

결정일: 2026-12-26

- 부른 노드 실행이 지워질 때 `ON DELETE SET NULL` 이면 표시가 사라져 버려진 자식이 재구동 대상이 된다. CASCADE 면 자식의 기록이 함께 사라진다.
- 값은 표시와 추적에만 쓰고 조인하지 않는다. `execution.single_node_id` 도 FK 가 없다.
