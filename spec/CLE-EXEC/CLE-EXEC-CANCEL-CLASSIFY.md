---
id: "CLE-EXEC-CANCEL-CLASSIFY"
title: "노드 취소 — 취소 에러 분류"
type: "convention"
version: 4
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-EXEC-CANCEL"
ancestors: ["CLE-VISION", "CLE-EXEC", "CLE-EXEC-CANCEL"]
area: "CLE-EXEC"
content_hash: "5179720c5686325a742e95e7b8bd952b7d48847defb5ca7fab7df1d85055a365"
read_as: "approved_fallback"
task: "CLE-T-HPCQMC"
source_paths: []
mirror_sha256: "596b716654002b6871e56b1ba1da35c9d0227dca07574c3f33d5df6714a41ceb"
etag: "sha256-070225cb973043f5a8c2f76cfe81f23e94df257ad3a47c5e6e16d8275c7751e8"
---
## 개요

이 문서는 [노드 취소](CLE-EXEC-CANCEL.md) 의 하위 문서다. 취소 에러를 어떤 실행 상태로 기록하고 뒤의 흐름을 어떻게 정하는지 다룬다. 규칙 번호는 부모 문서와 이어서 매긴다. 규칙 1~9 는 부모에 있고 규칙 10~17 은 [DB 관측 취소 가드](CLE-EXEC-CANCEL-DBGUARD.md)에 있다.

## 취소 에러 분류

18. **두 sentinel 은 같은 상태로 끝난다**. 핸들러가 던지는 `error.name === 'AbortError'` 와 엔진 경계 가드가 던지는 `ExecutionCancelledError` 는 나는 곳이 다르지만 둘 다 `NodeExecution.status = cancelled`·`Execution.status = cancelled` 로 끝난다. 분류는 `instanceof` 나 `error.name` 으로 하고 에러 문구는 판정에 쓰지 않는다. AI 노드가 SDK 의 취소 에러를 감싸 던지므로(규칙 3) 엔진은 이름만 본다. 동기 서브 워크플로우 시간 한도(규칙 9)는 이 규칙과 규칙 19 · 20 의 예외다. 이 한도로 끊긴 `AbortError` 는 안쪽 노드 실행만 `cancelled` 로 끝낸다. 한도를 넘긴 호출의 경계에서 `SUB_WORKFLOW_TIMEOUT` 으로 바뀌므로 부모 실행에는 취소로 전파되지 않는다. 경계는 대기 없이 도는 호출이면 `executeInline`, [재개한 호출](../CLE-NODE-FLOW/CLE-NODE-SUBWF-TIMEOUT.md#재개한-구간)이면 `driveCalledFrames` 다. 한도를 넘긴 호출 안에 아직 자기 한도를 넘기지 않은 호출이 [겹쳐 있고](../CLE-NODE-FLOW/CLE-NODE-SUBWF-TIMEOUT.md#겹친-호출) 그 안쪽 호출이 이 신호로 끊기면 안쪽 호출 노드 실행도 `cancelled` 로 끝난다. 노드 경계 가드와 컨테이너는 실행 신호의 `reason` 이 `SubWorkflowTimeoutAbortReason` 인지로 이 경우를 가른다(`subWorkflowTimeoutOf`). 사용자 실행 중지와 서버 쪽 중단 태그(규칙 23)는 한도 안에서 나도 그대로 전파된다.
19. **`AbortError` 는 실패가 아니라 중단이다**. 엔진은 노드 실행 상태를 `failed` 가 아닌 `cancelled` 로 기록한다. dispatch 직전에 `context.abortSignal?.aborted` 가 이미 참이면 핸들러를 실행하지 않고 바로 `cancelled` 로 기록한다. 끝날 때 `execution.node.cancelled` 이벤트를 내 타임라인이 `running` 에 남지 않게 한다([WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md)). 취소 에러는 `NodeExecution.error` 에 `{ code: 'AbortError', message }` 로 남고 같은 값이 `execution.node.cancelled` 이벤트의 `error` 로 나간다. 엔진은 취소된 노드 실행의 `output_data`(출력 봉투 전체)를 쓰지 않는다. 이 기록은 `AbortError` 경로 한정이다. 엔진의 `ExecutionCancelledError`(DB 관측 취소 가드)도 노드 실행을 같은 상태로 끝내지만 `error` 를 싣지 않는다. 그 sentinel 의 메시지에는 실행 id 가 들어 있어 클라이언트로 내보내지 않는다. `AbortError` 는 에러 코드 이름 규칙(UPPER_SNAKE_CASE)의 예외다. 웹 표준 `AbortSignal` 이 던지는 `DOMException.name` 을 그대로 옮긴 값이기 때문이다([에러 코드 규약과 카탈로그 §3](../CLE-API/CLE-API-ERRCODES.md#3-예외-등록-코드)).
20. **취소된 노드 뒤의 워크플로우 흐름**: 노드 실행이 `cancelled` 로 끝난 뒤의 흐름은 두 층으로 나눠 정한다.
    - **노드 자신의 에러 처리 정책**(`config.errorHandling.policy`, [노드 에러 처리 정책](../CLE-NODE/CLE-NODE-ERROR.md))은 `AbortError` 에 쓰지 않는다. 현재 구현의 엔진은 정책과 상관없이 노드 실행을 `cancelled` 로 기록하고 `AbortError` 를 다시 던진다. `retry` 정책이어도 다시 시도하지 않는다. `skip_node`·`use_default_output`·`route_to_error_port` 정책도 취소를 흡수하지 않는다.
    - **Parallel 의 항목 에러 정책**(`config.errorPolicy`, [Parallel 노드](../CLE-NODE-LOGIC/CLE-NODE-PARALLEL.md))이 흐름을 정한다. 다시 던진 `AbortError` 는 그 노드가 속한 병렬 분기의 실패가 되고 Parallel 이 정책에 따라 모은다.
      - `stop`(기본): 취소가 위쪽 취소 범위에서 왔으면 워크플로우는 그 원인대로 마감한다. 사용자 취소면 실행 `cancelled`, cancel-others-on-fail 이면 최초 실패 원인으로 실행 `failed` 다. 노드 하나의 `AbortError` 자체가 워크플로우를 새로 실패시키지는 않는다. 동기 서브 워크플로우 시간 한도도 위쪽 취소 범위다. 이 원인은 워크플로우 호출 노드에서 `SUB_WORKFLOW_TIMEOUT` 이 된다(규칙 18).
      - `continue`: 그 노드를 `cancelled` 로 기록하고 뒤 분기를 계속한다. 동기 서브 워크플로우 시간 한도로 끊긴 분기는 예외다(규칙 21).
      - `cancel-others-on-fail`: 이미 취소 중이므로 취소된 뒤 분기도 `cancelled` 로 기록한다. 근본 원인(최초의 취소가 아닌 실패)은 `ParallelExecutor` 가 따로 드러낸다.
    - 여기의 `continue` 는 Parallel 항목 에러 정책의 값이다. 노드 에러 처리 정책에는 `continue` 가 없다. 두 정책의 층 구분은 [Logic 노드 공통 §항목 에러 정책](../CLE-NODE-LOGIC/CLE-NODE-LOGIC-COMMON.md#항목-에러-정책) 이 정한다.
21. **`ExecutionCancelledError` 는 에러 정책을 따르지 않는다**. 위 흐름 규칙은 핸들러가 던진 `AbortError` 에만 적용된다. 엔진이 던진 `ExecutionCancelledError` 는 정책과 상관없이 늘 다시 던진다. `ForEachExecutor`·`ParallelExecutor` 는 항목 에러 정책을 판정하기 **전에** 이 sentinel 을 다시 던지므로 항목 에러 정책이 `skip`·`continue` 여도 계속하지 않는다. 사용자 실행 중지가 `continue` 정책 때문에 조용히 무시되면 안 되기 때문이다. 동기 서브 워크플로우 시간 한도(규칙 9)로 끊긴 실패도 항목 에러 정책을 판정하기 전에 다시 던진다. 두 executor 는 항목이나 분기가 실패했을 때 사용자 취소 · 중단 에러 다음에 실행 신호가 한도로 abort 됐는지 본다. 그래서 ForEach · Map 의 `skip` · `continue` 와 Parallel 의 `continue` 도 이 실패를 흡수하지 않는다. 흡수하면 한도를 넘긴 뒤에도 남은 아이템 · 분기를 돈다. 컨테이너 아이템 경계의 노드 경계 가드도 한도가 지났으면 다음 아이템으로 넘어가지 않는다.
22. **rehydration 실패는 노드 취소 신호 경로가 아니다**. 재개 인프라 실패(`RESUME_*`)에서 노드 실행은 실패(`failed`)로 끝난다. 실행은 취소됨(`cancelled`)으로 끝난다([실행 상태 머신과 대기·재개](CLE-EXEC-STATE.md)).
23. **노드를 돌리던 중에 서버가 끊으면 `failed` 로 기록한다**. 안전 종료와 워크플로우 시간 한도가 그 경우다(규칙 6 · 8). 생산자는 `controller.abort(reason)` 의 `reason` 에 생산자 태그 `ServerAbortReason`(`server-abort.ts`)을 싣는다. 태그는 이름이 `AbortError` 인 `Error` 이고 생산자 `producer`(`'shutdown'` · `'time_limit'`)와 마감에 쓸 중단 에러(`ServerShutdownInterruptedError` · `ExecutionTimeLimitError`)를 담는다. 이름이 `AbortError` 라서 `reason` 을 그대로 던지는 `fetch` · `throwIfAborted()` 도 규칙 3 대로 취소로 전파된다. 엔진은 던져진 에러가 아니라 `context.abortSignal.reason` 에서 태그를 읽는다(이유는 Rationale). 엔진은 취소 에러를 분류할 때 규칙 18 · 19 보다 먼저 이 태그를 본다. 태그가 있으면 노드 실행과 실행을 `cancelled` 가 아니라 `failed` 로 기록하고 에러 코드는 태그가 정한다(안전 종료 `SERVER_INTERRUPTED`, 시간 한도 `EXECUTION_TIME_LIMIT_EXCEEDED`). 두 코드는 [엔진 수준 에러 코드](../CLE-API/CLE-API-ERRCODES-EXEC.md#65-워크플로우-실행-엔진-수준) 표의 `failed` 코드이고 사용자 취소의 `cancelledBy` 값과 다른 부류다. 노드 에러 처리 정책은 쓰지 않는다(규칙 20 과 같다). `ParallelExecutor` 가 위쪽 취소를 그룹 controller 로 이을 때(규칙 5)도 태그를 그대로 넘기고, 분기 하나가 서버 쪽 중단으로 끝나면 다른 분기도 같은 태그로 끊는다. 동기 서브 워크플로우 시간 한도도 위쪽 태그를 그대로 넘긴다(규칙 9). `ForEachExecutor`·`ParallelExecutor` 는 중단 에러를 규칙 21 처럼 항목 에러 정책보다 먼저 다시 던지고 `ParallelExecutor` 는 사용자 취소보다도 먼저 던진다. 안전 종료의 일괄 UPDATE 와 abort 경로가 같은 상태를 쓰므로 어느 쪽이 먼저 와도 결과가 같다. 노드를 시작하기 전에 회수하는 큐 대기 초과(`EXECUTION_QUEUE_WAIT_TIMEOUT`)와 재개 인프라 실패(규칙 22)는 이 규칙에 들지 않고 실행을 `cancelled` 로 끝낸다. 재개 턴 경로로 도는 턴은 신호를 받지 않아 이 태그로 끝나지 않는다(규칙 9).

## 구현 위치

- `codebase/backend/src/modules/execution-engine/containers/parallel-executor.ts` (규칙 5, 한도 다시 던지기 규칙 21)
- `codebase/backend/src/modules/execution-engine/containers/foreach-executor.ts` (ForEach · Map 의 한도 다시 던지기, 규칙 21)
- `codebase/backend/src/modules/execution-engine/server-abort.ts` (생산자 태그, 규칙 23)
- `codebase/backend/src/modules/execution-engine/execution-engine.service.ts` (`armSegmentAbort` 세그먼트 신호, 규칙 6 · 8 · 23)
- `codebase/backend/src/modules/execution-engine/sub-workflow-timeout.ts` (`armSubWorkflowTimeout` 동기 서브 워크플로우 시간 한도 생산자 규칙 9, `subWorkflowTimeoutOf` 한도 판정 규칙 18 · 21)

## Rationale

### 취소 뒤 흐름을 정하는 정책을 두 층으로 나눠 적는다

원문 규칙은 "노드의 `errorPolicy` 가 dispatch 진행을 정한다" 고만 적었다. 일반 노드의 에러 처리 정책(`config.errorHandling.policy`)에는 `continue`·`cancel-others-on-fail` 값이 없어 어느 정책을 뜻하는지 문장만으로는 알 수 없었다. 원문이 든 세 값(`stop`·`continue`·`cancel-others-on-fail`)은 Parallel 의 항목 에러 정책 값이다. 엔진의 `executeNode` 는 `AbortError` 를 노드 에러 처리 정책보다 먼저 가로채 `cancelled` 로 기록하고 다시 던진다. 그래서 규칙 20 은 노드 자신의 정책과 Parallel 항목 에러 정책을 나눠 적었다.

### 취소 에러는 노드 실행의 `error` 에 남긴다

결정일: 2026-10-10

규칙 19 는 원래 `output.error` 를 표준 형태에 `code: 'AbortError'` 로 기록하고 `meta.success = false` 를 둔다고 적었다. 구현은 엔진이 `NodeExecution.error` 에 `{ code: 'AbortError', message }` 를 저장하고 같은 값을 `execution.node.cancelled` 이벤트의 `error` 로 보내며 `output_data` 는 쓰지 않는다. [WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md) 의 `node.cancelled` payload(`executionId`·`nodeId`·`nodeExecutionId`·`nodeLabel`·`error?`)도 이미 이 형태다.

그래서 구현을 바꾸지 않고 규칙 19 의 문구를 구현에 맞췄다. `meta.success` 는 [Code 노드](../CLE-NODE-DATA/CLE-NODE-CODE.md) 전용 편의 필드라 취소에 쓸 근거가 없다. 구현에 `meta.success` 를 더하는 대안은 이 이유로 기각했다.

이 기록 위치에서도 사용자는 취소 에러를 본다. 실행 결과 패널의 오류 탭은 노드 결과에 `error` 가 있을 때만 보인다. 실행 기록 화면에서는 그 값이 노드 실행의 `error.message` 에서 오고 실시간 화면에서는 `execution.node.cancelled` 이벤트의 `error.message` 에서 온다.

### 서버 쪽 중단은 생산자 태그로 `failed` 를 지킨다

결정일: 2026-11-14

NERV Task `CLE-T-GQ7WHS` 에서 정했다. 안전 종료와 시간 한도를 취소 신호 생산자로 이으면 끊긴 노드는 규칙 18 · 19 에 따라 `cancelled` 로 끝난다. 안전 종료의 일괄 UPDATE 는 같은 행을 `failed` 로 쓰므로 어느 쪽이 먼저 오느냐에 따라 상태가 갈린다. 사람 결정(2026-11-14, 질문 `01a1d831-1847-7708-9d89-32bc5322ea64`)으로 서버 쪽 중단은 `failed` 로 기록하고 생산자 태그로 사용자 취소와 가르기로 했다(규칙 23).

- **노드를 돌리던 중에 끊긴 서버 쪽 중단만 `failed` 다**: 사용자 실행 중지와 cancel-others-on-fail 은 그대로 `cancelled` 다. 규칙 23 은 노드를 돌리는 도중에 서버가 끊어 외부 호출이나 부수효과가 반쯤 남았을 수 있는 경우만 다룬다. 이런 중단은 사용자가 원한 멈춤이 아니고 결과를 확인해야 하므로 실패로 기록한다. 상태를 고른 근거는 [안전 종료와 영속 재개 큐](CLE-EXEC-RECOVERY-SHUTDOWN.md) Rationale 에 있다.
- **두 경로가 같은 상태를 쓴다**: 일괄 UPDATE 와 abort 경로가 모두 `failed` 와 같은 에러 코드를 쓰므로 순서와 상관없이 결과가 같다.
- **태그는 `reason` 에 싣고 신호에서 읽는다**(2026-11-29, `CLE-T-6WSCPE`): 노드가 던지는 에러에 태그를 붙이면 fetch 연쇄처럼 `reason` 없이 abort 하는 경로에서 태그가 사라진다. 실행 신호의 `reason` 은 생산자가 abort 한 값 그대로 남으므로 엔진이 거기서 읽는다. 태그 이름을 `AbortError` 로 둔 것은 핸들러가 이미 쓰는 취소 판정(규칙 3)을 바꾸지 않으려는 것이다.
