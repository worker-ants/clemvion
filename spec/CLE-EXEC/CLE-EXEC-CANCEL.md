---
id: "CLE-EXEC-CANCEL"
title: "노드 취소"
type: "convention"
version: 16
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-EXEC"
ancestors: ["CLE-VISION", "CLE-EXEC"]
area: "CLE-EXEC"
content_hash: "324e32c533e87b063413d60f0ac6f1c7410f8c0ec2dfabf8bfdc3e57e87c2a63"
read_as: "approved_fallback"
task: "CLE-T-C1GEEQ"
source_paths: ["spec/conventions/node-cancellation.md"]
mirror_sha256: "c81c7d2e583ab4c4b4eb12f289bdb3a0050d8574a59ab61e4f272a9d67c20a38"
etag: "sha256-783d642aeb3a665d0e005c2f97c378bc33bc3fbf4b4bbcf768aa99f9b607777f"
---
> 구현 상태: 부분 구현 · 원문: `spec/conventions/node-cancellation.md` (전체) · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

오래 걸리는 외부 I/O 를 하는 노드(HTTP, DB, AI, Email, 이커머스 통합 Cafe24·MakeShop)는 실행 도중 바깥에서 온 취소를 받을 수 있어야 한다. 그래야 다음 기능이 동작한다.

- **Parallel `cancel-others-on-fail`**: 첫 분기가 실패하면 다른 분기의 외부 I/O 를 바로 멈춘다. Parallel 노드를 설계할 때 이 정책에 노드 취소가 필요하다고 정했다.
- **워크플로우 시간 한도**: 실행 시간 한도를 넘으면 진행 중인 노드의 외부 I/O 를 멈춘다(규칙 6).
- **사용자 실행 중지**: UI 에서 실행 중인 워크플로우를 멈춘다(규칙 7). 최종 `cancelled` 는 WebSocket `execution.cancelled` 이벤트로 확정된다.
- **안전 종료**: 서버가 끝날 때 진행 중인 노드의 외부 I/O 를 멈춘다(규칙 8).
- **동기 서브 워크플로우 시간 한도**: 워크플로우 호출 노드의 동기 호출이 설정한 한도를 넘기면 진행 중인 안쪽 노드의 외부 I/O 를 멈춘다(규칙 9).

이 규약은 노드 취소(node cancellation)의 두 메커니즘을 정한다. 하나는 실행 컨텍스트의 노드 취소 신호(`ExecutionContext.abortSignal`)를 전파하는 것이고 다른 하나는 신호를 만들지 않는 취소(사용자 실행 중지)를 엔진이 DB 를 다시 읽어 알아채는 것이다.

범위 밖:

- `abortSignal` 이 실행 컨텍스트의 어느 분류(안정 핵심)에 속하는지는 [실행 컨텍스트](CLE-EXEC-CONTEXT.md) 가 정한다. 이 문서는 동작 계약(전파 의무, best-effort, 에러 분류)을 정한다.
- 실행·노드 실행의 상태 전이는 [실행 상태 머신과 대기·재개](CLE-EXEC-STATE.md) 가 정한다.
- Stop 버튼의 위치와 표시 조건은 [에디터 실행과 디버깅](CLE-EXEC-RUN.md) 에, 역할별 권한은 [워크스페이스와 멤버](../CLE-ACCT/CLE-ACCT-WS.md) 에 있다.
- 워크플로우 시간 한도의 판정은 [큐 워커와 동시 실행 제한](CLE-EXEC-WORKER.md), 안전 종료 절차는 [장애 복구와 안전 종료](CLE-EXEC-RECOVERY.md) 에 있다.

## 하위 문서

규칙 번호(1~23)는 하위 문서와 이어서 매긴다.

- [노드 취소 — DB 관측 취소 가드](CLE-EXEC-CANCEL-DBGUARD.md): 사용자 실행 중지를 엔진이 노드 경계 · 턴 경계 · 짝 전이 · 종결 경로에서 알아채는 규칙 10~17, 가드의 구현 현황과 그 Rationale. 맡는 요구사항: 없음.
- [노드 취소 — 노드별 적용과 구현 현황](CLE-EXEC-CANCEL-NODES.md): fetch 연쇄 패턴, 노드별 신호 전파 · 취소 에러 분류의 구현 현황, HTTP Request · AI 노드의 취소 판정과 응답 본문 읽기 연쇄 결정. 맡는 요구사항: 없음.

## 규칙

### 노드 핸들러 의무

1. `NodeHandler.execute(input, config, context)` 는 `context.abortSignal?: AbortSignal` 을 받는다.
2. **외부 I/O 노드**는 오래 걸리는 외부 호출에 `context.abortSignal` 을 전파한다.

   | 호출 | 신호 전파 | 상태 |
   | --- | --- | --- |
   | `fetch(url, init)` | `init.signal` 에 넣는다. 자체 타임아웃과 함께 쓰면 연쇄 패턴을 따른다([fetch 자체 타임아웃과의 연쇄](CLE-EXEC-CANCEL-NODES.md#fetch-자체-타임아웃과의-연쇄)) | 구현됨(HTTP Request·Cafe24·MakeShop). 신호 전파와 취소 에러 분류(`AbortError` 를 엔진까지 전달)를 모두 한다 |
   | LLM 호출 | AI 노드(AI 에이전트·텍스트 분류기·정보 추출기)는 `llmService.chat` 에 `signal` 을 넘기고 프로바이더 클라이언트가 진행 중인 요청을 끊는다([LLM 클라이언트](../CLE-AI/CLE-AI-LLM.md)). AI 에이전트 단일 턴의 롤링 요약(`summary_buffer`·`persistent`) 호출도 같은 신호를 받는다. 정보 추출기의 첫 멀티턴 경로(`executeMultiTurn`)는 첫 턴의 LLM 호출에 `context.abortSignal` 을 그대로 넘긴다. AI 에이전트의 첫 멀티턴 경로는 LLM 을 부르지 않고 바로 입력 대기로 간다. 멀티턴 재개 경로(`processMultiTurnMessage`)에는 전파할 신호가 없다. 재개 턴의 요약 호출을 포함한 LLM 호출의 취소는 턴 경계 DB 관측이 처리한다. `ResumableMessageOptions.signal` 은 지금 늘 `undefined` 인 자리다. 나중에 신호를 만드는 곳이 생기면 전파되도록 열어 둔 것이지 도입이 예정된 것은 아니다 | 신호 전파는 구현됨(재개 경로는 신호 소스가 없다). 취소 에러 분류는 세 AI 노드 모두 구현됨(규칙 3, [구현 현황](CLE-EXEC-CANCEL-NODES.md#구현-현황)) |
   | SOP 에이전트 노드의 턴(`runTurn`) | 노드는 받은 신호를 runner 에 넘긴다. 첫 진입에서 턴을 처리하지 않아 턴이 모두 재개 턴이고 재개 경로에는 신호 소스가 없다(규칙 9). 진행 중인 턴은 LLM 호출 시한(`SOP_LLM_CALL_TIMEOUT_MS`)과 도구 호출 시한(`toolTimeoutSec`) 안에서 끝까지 돈다. 종결은 턴 경계에서 엔진이 보고, 실행이 이미 종결됐으면 턴 끝의 저장은 반영되지 않는다(규칙 12 · 13). 신호가 오면 runner 는 시한과 묶고 노드는 `AbortError` 를 던진다([SOP 에이전트 노드 「시간 한도와 취소」](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#시간-한도와-취소), [근거](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#rationale)) | 구현됨(재개 경로는 신호 소스가 없다) |
   | PostgreSQL(`pg`)·MySQL(`mysql2`) | `signal.addEventListener('abort', ...)` 로 진행 중 쿼리 취소를 등록한다. 취소되면 **별도 풀 연결**로 PG `SELECT pg_cancel_backend(<pid>)`·MySQL `KILL QUERY <threadId>` 를 보내 진행 중 쿼리만 끊는다(연결은 유지). 취소로 난 드라이버 에러(PG `57014`·MySQL `ER_QUERY_INTERRUPTED`)는 catch 에서 `AbortError` 로 다시 던져 `cancelled` 로 분류되게 한다. 취소 권한(PG 소유자·MySQL `PROCESS`)과 타이밍에 따라 실패할 수 있지만 무해하다. 정상 완료하면 리스너를 해제한다 | 구현됨 |
   | MongoDB | 드라이버의 `signal` 옵션에 바로 넘긴다 | 미구현(Planned). 지금 DB 노드는 pg·mysql 만 지원한다 |
   | Email(nodemailer) | 노드는 진행 중 중단을 일부러 택하지 않았다. 전송 중에 `transporter.close()` 를 부르면 일부만 가거나 두 번 갈 위험이 있어 직전 `abortSignal?.aborted` 확인만 한다. 안전한 방법이 확인되면 다시 검토한다. SOP 발송은 시한에 끊는다([이메일](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MSG.md#이메일)) | 부분 구현 |

   AI 에이전트는 신호와 별도로 턴 응답을 만드는 `chat` 호출과 롤링 요약 호출에 앱 수준 타임아웃(`AI_AGENT_LLM_CALL_TIMEOUT_MS`, 기본 10분)을 건다. 대상 호출은 [AI 에이전트 노드](../CLE-NODE-AI/CLE-NODE-AGENT.md#llm-호출-타임아웃) 가 정한다. `withTimeout` 이 **자체 `AbortController`** 로 동작해 신호가 있든 없든 무기한 대기를 막는다. 신호가 없는 멀티턴 재개 경로에서는 이 타임아웃이 요약 호출을 포함한 LLM 호출의 상한이다.
3. 취소 때 나는 에러는 노드가 이름이 `AbortError` 인 채로 엔진까지 던진다(AI 노드가 다른 이름의 SDK 에러를 감싸 던지는 방식은 아래 문단). 엔진의 노드 실행 catch 가 에러 처리 정책을 적용하기 전에 그 에러를 취소로 분류하므로 노드가 따로 처리하지 않는다. 에러를 잡아 다른 코드로 바꾸면 엔진이 취소로 분류하지 못한다. 요청 자신의 타임아웃처럼 노드 취소 신호에서 오지 않은 `AbortError` 는 노드가 자기 실패로 다룬다([fetch 자체 타임아웃과의 연쇄](CLE-EXEC-CANCEL-NODES.md#fetch-자체-타임아웃과의-연쇄)). 노드 취소 신호로 끝난 외부 호출은 통합 활동 로그를 남기지 않는다. 그 호출은 끝나지 않았기 때문이다(근거는 아래 Rationale). 노드별 적용 현황은 [구현 현황](CLE-EXEC-CANCEL-NODES.md#구현-현황) 에 있다.

   노드 취소를 가르는 방식은 호출 종류마다 다르다. fetch 를 쓰는 노드(HTTP Request·Cafe24·MakeShop)는 `isUpstreamAbort` 로 가른다. 에러 이름이 `AbortError` 이고 노드 취소 신호가 켜져 있어야 노드 취소다. 요청 자신의 타임아웃도 이름이 `AbortError` 라서 신호를 함께 본다. AI 노드는 LLM 호출이 실패했을 때 노드 취소 신호가 켜져 있으면 에러 이름과 상관없이 노드 취소로 본다. 프로바이더 SDK 마다 취소된 요청이 던지는 에러가 달라 이름으로는 가를 수 없기 때문이다. Anthropic·OpenAI SDK 는 `name` 이 `'Error'` 인 `APIUserAbortError` 를 던지고 fetch 기반 클라이언트는 `name` 이 `AbortError` 인 DOMException 을 던진다. AI 노드는 이름이 `AbortError` 인 에러를 그대로 던지고 이름이 다른 에러는 이름이 `AbortError` 인 새 에러로 감싸 던진다. 새 에러의 메시지는 고정 문구 `LLM call was aborted` 이고 원래 에러는 `cause` 에만 남긴다. 메시지를 고정해 두면 취소와 경합한 401·5xx 같은 실패의 프로바이더 문구가 노드 실행의 `error` 와 취소 이벤트로 가지 않는다(규칙 19). 노드 취소 신호가 열려 있을 때 실패한 LLM 호출은 앱 수준 타임아웃을 포함해 노드 자신의 실패다. 두 방식 모두 노드 취소 신호가 켜지지 않은 실패를 취소로 보지 않는다(근거는 [AI 노드는 노드 신호로 취소를 판정한다](CLE-EXEC-CANCEL-NODES.md#ai-노드는-노드-신호로-취소를-판정한다)).
4. **CPU 위주이거나 바로 끝나는 노드**는 신호를 지원하지 않아도 된다(best-effort). 작업을 끝까지 해도 되지만 시작 직전에 `context.abortSignal?.aborted` 를 확인하기를 권한다. 시작 전에 이미 취소됐으면 바로 끝낸다.

### 신호를 만드는 쪽

5. **`ParallelExecutor`**(구현됨): `errorPolicy === 'cancel-others-on-fail'` 이면 내부 `AbortController` 를 만들고 첫 분기가 실패하면 `controller.abort()` 를 부르며 각 `branchContext.abortSignal` 에 넣는다. 위쪽 `context.abortSignal` 이 있으면 그 취소도 그룹 controller 로 이어 준다(`parallel-executor.ts`).
6. **워크플로우 시간 한도**(신호 연결 구현됨 2026-11-29): **입력 대기 시간을 뺀 누적 실행 시간 한도**다. 판정 규칙은 [큐 워커와 동시 실행 제한](CLE-EXEC-WORKER.md) 에 있다. 선형 dispatch 루프(`runExecution`·`runNodeDispatchLoop`)는 세그먼트마다 `AbortController` 하나를 만들어 `context.abortSignal` 에 넣고 남은 한도만큼 타이머를 건다. 세그먼트 안에서는 누적 실행 시간이 벽시계와 같이 늘기 때문이다. 타이머가 울리면 시간 한도 태그로 abort 해 진행 중 노드의 외부 I/O 를 끊는다. 노드 사이에서도 `assertActiveTimeWithinLimit` 로 다시 판정한다. 어느 쪽이든 `EXECUTION_TIME_LIMIT_EXCEEDED` 로 끝나고 상태는 규칙 23 을 따른다. SOP 에이전트 노드의 턴은 이 신호를 받지 않아 끊기지 않는다(규칙 2).
7. **사용자 실행 중지**(구현됨 2026-05-31): REST `POST /api/executions/:id/stop` 이 실행을 멈춘다. `running`·`pending` 은 `cancelled` 로, `waiting_for_input` 은 재개 취소로 처리한다. 에디터 툴바 Stop 버튼이 진입점이고 **편집자 이상**만 쓸 수 있다. 뷰어에게는 버튼이 보이지 않고(프론트엔드 `canEdit` 가드) 서버도 `@Roles('editor')` 로 403 을 낸다. **이 경로는 `AbortController` 를 만들지 않고 실행 행만 UPDATE 한다**. 진행 중 dispatch 를 실제로 멈추는 일은 [DB 관측 취소 가드](CLE-EXEC-CANCEL-DBGUARD.md#db-관측-취소-가드) 가 맡는다.
8. **안전 종료**: grace 시간을 넘긴 노드 실행과 실행을 `failed` 와 `SERVER_INTERRUPTED` 로 마감한다. 노드 에러 처리 정책은 보지 않는다([안전 종료와 영속 재개 큐](CLE-EXEC-RECOVERY-SHUTDOWN.md#안전-종료)). 표시한 실행은 그 세그먼트의 신호(규칙 6)를 안전 종료 태그로 abort 해 진행 중 노드의 외부 I/O 를 끊는다(구현됨 2026-11-29, `ShutdownStateService.onInterrupted`). 마감 상태는 규칙 23 의 생산자 태그로 사용자 취소와 가른다. SOP 에이전트 노드의 턴은 이 신호를 받지 않아 끊기지 않는다(규칙 2).
9. `context.abortSignal` 을 채우는 생산자는 셋이다. 선형 dispatch 루프의 세그먼트 신호(규칙 6 · 8), `ParallelExecutor`(규칙 5), 동기 서브 워크플로우 호출의 시간 한도(아래)다. 세그먼트 신호는 서버 쪽 중단만 abort 하고 사용자 실행 중지는 신호를 만들지 않는다(규칙 7). HTTP 노드의 자체 타임아웃이나 AI 에이전트의 `withTimeout` 도 `AbortController` 를 만들지만 이들은 자기 호출 안에서만 쓰고 `context.abortSignal` 을 채우지 않는다. 멀티턴 AI 의 재개 턴처럼 dispatch 루프 밖에서 노드를 다시 돌리는 경로에서는 `context.abortSignal` 이 여전히 `undefined` 다. HTTP 노드의 자체 타임아웃이 낸 `AbortError` 는 노드 취소로 분류되지 않는다. HTTP 노드는 이 에러를 `HTTP_TRANSPORT_FAILED` 로 에러 포트에 보낸다([HTTP Request 노드](../CLE-NODE-INT/CLE-NODE-HTTP.md)).

   **동기 서브 워크플로우 호출의 시간 한도**(구현됨, `armSubWorkflowTimeout`)는 워크플로우 호출 노드의 동기 호출(`executeInline`) 하나에 거는 한도다. 사용자가 노드 설정 `timeout` 으로 정한다.

   - 호출하는 동안 `context.abortSignal` 에 새 `AbortController` 의 신호를 건다. 바깥 신호가 abort 되면 그 `reason` 을 그대로 이어 받는다. 그래서 안전 종료 · 워크플로우 시간 한도 · Parallel 의 분기 취소도 안쪽 노드까지 간다.
   - 한도가 지나면 `SubWorkflowTimeoutAbortReason` 으로 abort 한다. 이 값은 이름이 `AbortError` 인 `Error` 이고 서버 쪽 중단 태그(`ServerAbortReason`, 규칙 23)가 아니다. 그래서 진행 중이던 안쪽 노드는 규칙 3 · 19 대로 `cancelled` 로 끝난다.
   - `setTimeout` 이 받지 못하는 긴 한도(2^31-1 ms 초과)는 타이머를 걸지 않고 경과 시간 비교로만 확인한다.
   - 호출이 끝나면(성공 · 실패 · park 모두) 타이머를 풀고 원래 신호로 되돌린다. 그 사이 다른 생산자가 컨텍스트 신호를 바꿨으면 되돌리지 않는다.
   - 호출의 결과는 워크플로우 호출 노드가 맡는다. 한도를 넘긴 호출은 `SUB_WORKFLOW_TIMEOUT` 으로 에러 포트에 간다([워크플로우 호출 노드](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md#동기-호출-시간-한도)).

### 신호 전파 흐름

```mermaid
flowchart LR
  P["생산자(세그먼트 신호 · ParallelExecutor · 서브 워크플로우 시간 한도)"] -- "AbortController 생성" --> C["취소 범위 컨텍스트의 abortSignal"]
  C -- "handler.execute 에 주입" --> N["소비자 노드"]
  N --> F["fetch(url, { signal })"]
  N --> L["llmService.chat(..., signal)"]
  N --> D["DB 드라이버 취소 등록"]
```

생산자는 `AbortController` 를 만든 뒤 그 `signal` 을 취소 범위의 컨텍스트(예: 분기 컨텍스트)의 `abortSignal` 에 넣는다. 소비자는 자기 호출에 전파한다. fetch 노드의 연쇄 패턴은 [fetch 자체 타임아웃과의 연쇄](CLE-EXEC-CANCEL-NODES.md#fetch-자체-타임아웃과의-연쇄) 에 있다.

### DB 관측 취소 가드

→ [노드 취소 — DB 관측 취소 가드](CLE-EXEC-CANCEL-DBGUARD.md#db-관측-취소-가드)

### 취소 에러 분류

18. **두 sentinel 은 같은 상태로 끝난다**. 핸들러가 던지는 `error.name === 'AbortError'` 와 엔진 경계 가드가 던지는 `ExecutionCancelledError` 는 나는 곳이 다르지만 둘 다 `NodeExecution.status = cancelled`·`Execution.status = cancelled` 로 끝난다. 분류는 `instanceof` 나 `error.name` 으로 하고 에러 문구는 판정에 쓰지 않는다. AI 노드가 SDK 의 취소 에러를 감싸 던지므로(규칙 3) 엔진은 이름만 본다. 동기 서브 워크플로우 시간 한도(규칙 9)는 이 규칙과 규칙 19 · 20 의 예외다. 이 한도로 끊긴 `AbortError` 는 안쪽 노드 실행만 `cancelled` 로 끝낸다. 호출 노드 경계(`executeInline`)에서 `SUB_WORKFLOW_TIMEOUT` 으로 바뀌므로 부모 실행에는 취소로 전파되지 않는다. 노드 경계 가드와 컨테이너는 실행 신호의 `reason` 이 `SubWorkflowTimeoutAbortReason` 인지로 이 경우를 가른다(`subWorkflowTimeoutOf`). 사용자 실행 중지와 서버 쪽 중단 태그(규칙 23)는 한도 안에서 나도 그대로 전파된다.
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
23. **노드를 돌리던 중에 서버가 끊으면 `failed` 로 기록한다**. 안전 종료와 워크플로우 시간 한도가 그 경우다(규칙 6 · 8). 생산자는 `controller.abort(reason)` 의 `reason` 에 생산자 태그 `ServerAbortReason`(`server-abort.ts`)을 싣는다. 태그는 이름이 `AbortError` 인 `Error` 이고 생산자 `producer`(`'shutdown'` · `'time_limit'`)와 마감에 쓸 중단 에러(`ServerShutdownInterruptedError` · `ExecutionTimeLimitError`)를 담는다. 이름이 `AbortError` 라서 `reason` 을 그대로 던지는 `fetch` · `throwIfAborted()` 도 규칙 3 대로 취소로 전파된다. 엔진은 던져진 에러가 아니라 `context.abortSignal.reason` 에서 태그를 읽는다(이유는 Rationale). 엔진은 취소 에러를 분류할 때 규칙 18 · 19 보다 먼저 이 태그를 본다. 태그가 있으면 노드 실행과 실행을 `cancelled` 가 아니라 `failed` 로 기록하고 에러 코드는 태그가 정한다(안전 종료 `SERVER_INTERRUPTED`, 시간 한도 `EXECUTION_TIME_LIMIT_EXCEEDED`). 두 코드는 [엔진 수준 에러 코드](../CLE-API/CLE-API-ERRCODES-EXEC.md#65-워크플로우-실행-엔진-수준) 표의 `failed` 코드이고 사용자 취소의 `cancelledBy` 값과 다른 부류다. 노드 에러 처리 정책은 쓰지 않는다(규칙 20 과 같다). `ParallelExecutor` 가 위쪽 취소를 그룹 controller 로 이을 때(규칙 5)도 태그를 그대로 넘기고, 분기 하나가 서버 쪽 중단으로 끝나면 다른 분기도 같은 태그로 끊는다. 동기 서브 워크플로우 시간 한도도 위쪽 태그를 그대로 넘긴다(규칙 9). `ForEachExecutor`·`ParallelExecutor` 는 중단 에러를 규칙 21 처럼 항목 에러 정책보다 먼저 다시 던지고 `ParallelExecutor` 는 사용자 취소보다도 먼저 던진다. 안전 종료의 일괄 UPDATE 와 abort 경로가 같은 상태를 쓰므로 어느 쪽이 먼저 와도 결과가 같다. 노드를 시작하기 전에 회수하는 큐 대기 초과(`EXECUTION_QUEUE_WAIT_TIMEOUT`)와 재개 인프라 실패(규칙 22)는 이 규칙에 들지 않고 실행을 `cancelled` 로 끝낸다. SOP 에이전트 노드의 턴은 신호를 받지 않아 이 태그로 끝나지 않는다(규칙 2).

## 미결 사항

- **에디터의 강제 중단(Force)**: [에디터 실행과 디버깅](CLE-EXEC-RUN.md) 은 Stop 버튼을 3초 이상 누르면 진행 중인 노드를 바로 멈추는 Force 모드를 약속한다. 이 규약에서 사용자 실행 중지는 신호를 만들지 않고 실행 행만 UPDATE 하며 다음 노드·턴 경계에서만 관측된다. Force 에 대응하는 생산자가 없고 현재 코드(`editor-toolbar.tsx`·`executions.controller.ts`)에도 Force 경로가 없다. External Interaction API 도 force 옵션을 지원하지 않는다고 적는다. Force 를 만들지(그러면 이 규약에 생산자를 더해야 한다), 에디터 문서에서 지우거나 미구현으로 둘지 결정해야 한다.

## 구현 위치

나머지는 [노드별 적용](CLE-EXEC-CANCEL-NODES.md#구현-위치) · [DB 관측 취소 가드](CLE-EXEC-CANCEL-DBGUARD.md#구현-위치) 의 구현 위치 절에 있다.

- `codebase/backend/src/nodes/core/node-handler.interface.ts` (`ExecutionContext.abortSignal`)
- `codebase/backend/src/modules/execution-engine/containers/parallel-executor.ts` (규칙 5, 한도 다시 던지기 규칙 21)
- `codebase/backend/src/modules/execution-engine/containers/foreach-executor.ts` (ForEach · Map 의 한도 다시 던지기, 규칙 21)
- `codebase/backend/src/modules/execution-engine/server-abort.ts` (생산자 태그, 규칙 23)
- `codebase/backend/src/modules/execution-engine/execution-engine.service.ts` (`armSegmentAbort` 세그먼트 신호, 규칙 6 · 8 · 23)
- `codebase/backend/src/modules/execution-engine/sub-workflow-timeout.ts` (`armSubWorkflowTimeout` 동기 서브 워크플로우 시간 한도 생산자 규칙 9, `subWorkflowTimeoutOf` 한도 판정 규칙 18 · 21)
- `codebase/backend/src/modules/execution-engine/shutdown/shutdown-state.service.ts` (`onInterrupted`, 규칙 8)
- `codebase/backend/src/modules/executions/executions.controller.ts`, `executions.service.ts` (`stop()`, 규칙 7)
- `codebase/frontend/src/components/editor/toolbar/editor-toolbar.tsx`, `codebase/frontend/src/lib/api/executions.ts` (Stop 버튼, 규칙 7)

## Rationale

### 취소를 노드 공통 기반으로 따로 둔다

이 규약은 Parallel 노드의 `cancel-others-on-fail` 요구에서 시작했다. 그러나 노드 단계 취소는 워크플로우 시간 한도, 사용자 실행 중지, 안전 종료 같은 여러 기능이 함께 다시 쓰는 기반이다. 그래서 노드 단계 취소를 Parallel 설계에서 떼어 별도 규약으로 두기로 했다.

### 표준 `AbortSignal` API 를 쓴다

- 주요 SDK·fetch·드라이버가 모두 표준으로 지원해 별도 래퍼가 필요 없다.
- 외부 타임아웃과의 연쇄가 표준 패턴이다(`AbortController` 의 취소가 이어진다).
- `AbortSignal.any([...])`(Node.js 18+)나 `AbortSignal.timeout(ms)` 같은 표준 도구를 나중에 쓸 수 있다.
- 지금 연쇄는 `AbortSignal.any` 대신 공용 헬퍼(`linkUpstreamAbort`)로 직접 잇는다(fetch 노드인 HTTP Request·Cafe24·MakeShop 한정). 직접 이으면 리스너를 떼는 시점을 호출자가 `finally` 로 정한다. 세 노드 모두 자체 타임아웃 타이머와 리스너를 응답 본문을 다 읽은 뒤에 정리한다. `AbortSignal.any` 로 바꾸면 리스너 해제를 런타임이 맡으므로 옮기기 전에 이 시점이 지켜지는지 확인한다. LLM 호출의 연쇄는 다르다. `LlmService.chat` 은 타임아웃을 건 호출에서 타임아웃 신호와 호출자 신호를 `AbortSignal.any` 로 합쳐 프로바이더 클라이언트에 넘긴다.

### 핸들러 시그니처를 바꾸지 않고 실행 컨텍스트 필드로 전파한다

- 운영 핸들러 24개의 시그니처를 바꾸면 모든 모듈이 영향을 받아 기반 변경 PR 이 너무 커진다.
- 실행 컨텍스트는 이미 엔진이 dispatch 직전에 넣어 주는 통합 진입점이라 필드 하나를 더하는 비용이 작다.
- 모듈마다 조금씩 도입할 수 있다. 노드 핸들러가 `context.abortSignal` 을 읽는지만 다르고 시그니처는 그대로다.

### 취소 뒤 흐름을 정하는 정책을 두 층으로 나눠 적는다

원문 규칙은 "노드의 `errorPolicy` 가 dispatch 진행을 정한다" 고만 적었다. 일반 노드의 에러 처리 정책(`config.errorHandling.policy`)에는 `continue`·`cancel-others-on-fail` 값이 없어 어느 정책을 뜻하는지 문장만으로는 알 수 없었다. 원문이 든 세 값(`stop`·`continue`·`cancel-others-on-fail`)은 Parallel 의 항목 에러 정책 값 집합과 같다. 현재 구현(`parallel-executor.ts` 의 `ParallelErrorPolicy`)도 이 세 값으로 병렬 분기 실패를 모은다. 엔진의 `executeNode` 는 `AbortError` 를 노드 에러 처리 정책보다 먼저 가로채 `cancelled` 로 기록하고 다시 던진다. 그래서 규칙 20 은 노드 자신의 정책과 Parallel 항목 에러 정책을 나눠 적었다.

### HTTP Request 노드도 노드 취소를 `cancelled` 로 끝낸다

결정일: 2026-10-10

→ [노드 취소 — 노드별 적용과 구현 현황](CLE-EXEC-CANCEL-NODES.md#http-request-노드도-노드-취소를-cancelled-로-끝낸다)

### 노드 취소로 끝난 호출은 활동 로그를 남기지 않는다

결정일: 2026-10-10

활동 로그는 통합 호출 한 건이 성공했는지 실패했는지를 남긴다. 노드 취소 신호로 끊긴 호출은 끝나지 않았으므로 어느 쪽에도 들지 않는다. `failed` 로 남기면 다른 분기의 실패로 멈춘 호출이 이 통합의 실패로 기록된다.

로그 `status` 에 `cancelled` 값을 새로 두지 않는다. 그래서 취소된 호출은 통합 관리 화면의 호출 수 차트에도 잡히지 않는다. DB 노드는 처음에 취소 때도 `failed` 활동 로그를 남겼고 2026-11-19 에 이 규칙에 맞췄다(NERV Task `CLE-T-GZRYQ3`).

### 취소 에러는 노드 실행의 `error` 에 남긴다

결정일: 2026-10-10

규칙 19 는 원래 `output.error` 를 표준 형태에 `code: 'AbortError'` 로 기록하고 `meta.success = false` 를 둔다고 적었다. 구현은 엔진이 `NodeExecution.error` 에 `{ code: 'AbortError', message }` 를 저장하고 같은 값을 `execution.node.cancelled` 이벤트의 `error` 로 보내며 `output_data` 는 쓰지 않는다. [WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md) 의 `node.cancelled` payload(`executionId`·`nodeId`·`nodeExecutionId`·`nodeLabel`·`error?`)도 이미 이 형태다.

그래서 구현을 바꾸지 않고 규칙 19 의 문구를 구현에 맞췄다. `meta.success` 는 [Code 노드](../CLE-NODE-DATA/CLE-NODE-CODE.md) 전용 편의 필드라 취소에 쓸 근거가 없다. 구현에 `meta.success` 를 더하는 대안은 이 이유로 기각했다.

이 기록 위치에서도 사용자는 취소 에러를 본다. 실행 결과 패널의 오류 탭은 노드 결과에 `error` 가 있을 때만 보인다(`codebase/frontend/src/components/editor/run-results/result-detail.tsx`). 실행 기록 화면에서는 그 값이 노드 실행의 `error.message` 에서 온다(`executions/[executionId]/page.tsx` 의 `toNodeResult`). 실시간 화면에서는 `execution.node.cancelled` 이벤트의 `error.message` 에서 온다(`codebase/frontend/src/lib/websocket/use-execution-events.ts`). 이웃 문서는 2026-11-19 NERV Task `CLE-T-GZRYQ3` 에서 이 기록 위치에 맞췄다. 고친 곳은 [노드 출력 규약 — 포트 · 흐름 상태 · 에러](../CLE-NODE/CLE-NODE-OUTPUT-FLOW.md) 의 §3.1 표 취소 행과 §3.2 규칙 1(노드 실행의 `error.code`), [에러 코드 — 예외 · 내부 분류 · 은퇴 코드](../CLE-API/CLE-API-ERRCODES-EXCEPT.md) 의 `AbortError` 행, [에러 코드 카탈로그 — 워크플로우 실행](../CLE-API/CLE-API-ERRCODES-EXEC.md) 의 §6.6 머리말이다.

### 서버 쪽 중단은 생산자 태그로 `failed` 를 지킨다

결정일: 2026-11-14

NERV Task `CLE-T-GQ7WHS` 에서 정했다. 안전 종료와 시간 한도를 취소 신호 생산자로 이으면 끊긴 노드는 규칙 18 · 19 에 따라 `cancelled` 로 끝난다. 안전 종료의 일괄 UPDATE 는 같은 행을 `failed` 로 쓰므로 어느 쪽이 먼저 오느냐에 따라 상태가 갈린다. 사람 결정(2026-11-14, 질문 `01a1d831-1847-7708-9d89-32bc5322ea64`)으로 서버 쪽 중단은 `failed` 로 기록하고 생산자 태그로 사용자 취소와 가르기로 했다(규칙 23).

- **노드를 돌리던 중에 끊긴 서버 쪽 중단만 `failed` 다**: 사용자 실행 중지와 cancel-others-on-fail 은 그대로 `cancelled` 다. 규칙 23 은 노드를 돌리는 도중에 서버가 끊어 외부 호출이나 부수효과가 반쯤 남았을 수 있는 경우만 다룬다. 이런 중단은 사용자가 원한 멈춤이 아니고 결과를 확인해야 하므로 실패로 기록한다. 상태를 고른 근거는 [안전 종료와 영속 재개 큐](CLE-EXEC-RECOVERY-SHUTDOWN.md) Rationale 에 있다.
- **두 경로가 같은 상태를 쓴다**: 일괄 UPDATE 와 abort 경로가 모두 `failed` 와 같은 에러 코드를 쓰므로 순서와 상관없이 결과가 같다.
- **태그는 `reason` 에 싣고 신호에서 읽는다**(2026-11-29, `CLE-T-6WSCPE`): 노드가 던지는 에러에 태그를 붙이면 fetch 연쇄처럼 `reason` 없이 abort 하는 경로에서 태그가 사라진다. 실행 신호의 `reason` 은 생산자가 abort 한 값 그대로 남으므로 엔진이 거기서 읽는다. 태그 이름을 `AbortError` 로 둔 것은 핸들러가 이미 쓰는 취소 판정(규칙 3)을 바꾸지 않으려는 것이다.

### 동기 서브 워크플로우 시간 한도는 컨텍스트 신호로 끊는다

결정일: 2026-12-03

NERV Task `CLE-T-WZ77R2` 에서 정했다. 그 전에는 [워크플로우 호출 노드](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md#동기-호출-시간-한도) 의 동기 호출 시간 한도가 동작하지 않았다. 핸들러가 `timeout` 을 `executeInline` 에 넘기지 않았고 `executeInline` 에도 한도가 없었다.

- **`Promise.race` 로 먼저 돌아오지 않는다**: 동기 호출은 부모 실행 컨텍스트와 노드 출력 캐시를 같이 쓴다. race 로 호출만 먼저 돌아오면 안쪽 노드는 계속 돌면서 같은 컨텍스트에 쓴다. 그래서 컨텍스트 신호로 안쪽 노드를 끊고 노드 경계에서 호출을 멈춘다. race 는 이 이유로 기각했다.
- **끊긴 안쪽 노드는 `cancelled` 로 남긴다**: 이 한도는 서버가 끊은 중단이 아니고 호출 하나에 사용자가 설정한 한도다. 그래서 서버 쪽 중단 태그(규칙 23)를 싣지 않는다. 한도 이유의 이름을 `AbortError` 로 둔 것은 핸들러가 이미 쓰는 취소 판정(규칙 3)을 그대로 쓰려는 것이다.
