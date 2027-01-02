---
id: "CLE-GLOSSARY-EXEC"
title: "용어 사전 — 실행"
type: "convention"
version: 18
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-GLOSSARY"
ancestors: ["CLE-VISION", "CLE-GLOSSARY"]
area: null
content_hash: "425f053a75faeddd07272445ef8d8f13d68c6f0132a72b61a27fec46c6d7ec67"
read_as: "approved_fallback"
task: "CLE-T-BHBXYK"
source_paths: []
mirror_sha256: "b6ff41ab01794343ed33b5cbc98d654929e5543306d9e270b6ab2886af4af28e"
etag: "sha256-fba72d7618c282c7626b8e6afa96731fd6321a1772a5948feafcbfa144430c8a"
---
## 개요

[용어 사전](CLE-GLOSSARY.md) 의 「실행」 영역 용어다. 표기 원칙 · 약어와 표의 열 순서는 [용어 사전](CLE-GLOSSARY.md) 에, 상태값 표기는 [용어 사전 — 상태값과 enum 표기](CLE-GLOSSARY-STATUS.md) 에 있다. 여러 영역에 걸친 같은 말은 [용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 이 가른다.

## 용어

| 표준 용어 | 영문 · 코드 식별자 | 정의 | 쓰지 않는 표기 | 기준 문서 |
| --- | --- | --- | --- | --- |
| 실행 | Execution, `execution` | 워크플로우가 한 번 도는 단위와 그 기록. 상태·입력·출력·에러를 담는다. | 실행 인스턴스, 실행 레코드, Execution(본문) | [실행 데이터와 흐름](CLE-EXEC/CLE-EXEC-DATA.md) |
| 노드 실행 | NodeExecution, `node_execution` | 한 실행 안에서 노드가 한 번 도는 단위와 그 기록. 반복 회차와 재시도마다 행이 따로 생긴다. | 실행 이력 행, NodeExecution row | [실행 데이터와 흐름](CLE-EXEC/CLE-EXEC-DATA.md) |
| 실행 상태 | `ExecutionStatus` | 실행의 상태 값. 노드 실행에는 건너뜀이 더 있다. 값과 화면 라벨은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | 없음 | [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md) |
| 대기 중 | pending, `pending` | 실행 기록은 만들어졌지만 아직 워커가 시작하지 않은 상태. | 실행 대기, 큐 대기(상태 이름으로) | [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md) |
| 입력 대기 | waiting for input, `waiting_for_input` | Form·버튼·멀티턴 AI·SOP 에이전트 노드가 사용자 입력을 기다리며 멈춘 상태. | Waiting, Waiting for Input, WFI, 대기(단독) | [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md) |
| 취소됨 | cancelled, `cancelled` | 사용자 중지나 시스템 사유로 끝난 상태. 노드 실행이 취소됐으면 실패가 아니라 중단이다. | 없음 | [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md) |
| park | park | 입력 대기에 들어가면서 세그먼트를 끝내고 큐 없이 DB 에만 실행을 남기는 동작. 기한 없이 보존한다. | 파킹, durable park(본문) | [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md) |
| 세그먼트 | active segment | 워커가 실행을 한 번 이어서 진행하는 구간. 시작이나 재개부터 다음 park 또는 종료까지다. | active 세그먼트, active-running 세그먼트 | [큐 워커와 동시 실행 제한](CLE-EXEC/CLE-EXEC-WORKER.md) |
| 재개 | resume, continuation | 입력 대기 실행에 사용자 입력이 들어와 다시 진행하는 것. SOP [승인 요청](CLE-SOP/CLE-SOP-APPROVAL.md)의 결정과 시한 만료로도 재개한다. | 재수화(이 뜻으로), 재구동(이 뜻으로) | [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md) |
| rehydration | rehydration, `rehydrateContext` | DB 에 저장한 내용으로 실행 컨텍스트를 되살리는 단일 경로. 재개와 재구동이 함께 쓴다. | 재수화 | [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md) |
| 재구동 | re-drive | 서버가 죽을 때 실행 중이던 실행을 다른 워커가 다시 굴리는 것. | 재개(이 뜻으로) | [장애 복구와 안전 종료](CLE-EXEC/CLE-EXEC-RECOVERY.md) |
| 재개 명령 | continuation command | 입력 대기 실행에 보내는 사용자 입력 명령(`submit_form`, `click_button`, `submit_message`, `end_conversation`). | 없음 | [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md) |
| 재개 큐 | `execution-continuation` | 재개 명령을 워커로 넘기는 영속 BullMQ 큐. | Continuation Bus, continuation-queue | [큐 워커와 동시 실행 제한](CLE-EXEC/CLE-EXEC-WORKER.md) |
| 시작 큐 | `execution-run` | 실행 시작 요청을 받아 워커에 나누는 큐. 우선순위는 수동 실행, 웹훅, 스케줄 순이다. | intake 큐, execution intake | [큐 워커와 동시 실행 제한](CLE-EXEC/CLE-EXEC-WORKER.md) |
| 동시 실행 제한 | admission gate, `maxConcurrentExecutions` | 워크스페이스와 워크플로우마다 동시에 돌 수 있는 실행 수의 상한. | admission gate(본문), 동시성 cap | [큐 워커와 동시 실행 제한](CLE-EXEC/CLE-EXEC-WORKER.md) |
| 큐 대기 한도 | `EXECUTION_QUEUE_WAIT_TIMEOUT` | 동시 실행 제한에 걸린 실행이 정한 시간보다 오래 기다리면 취소하는 한도. | 없음 | [큐 워커와 동시 실행 제한](CLE-EXEC/CLE-EXEC-WORKER.md) |
| 실행 시간 한도 | `EXECUTION_MAX_ACTIVE_RUNNING_MS` | 입력 대기 시간을 뺀 세그먼트 누적 시간의 상한. 넘으면 `EXECUTION_TIME_LIMIT_EXCEEDED` 로 실패한다. | Workflow timeout, Workflow 단위 timeout | [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md) |
| 동기 호출 시간 한도 | `timeout`(워크플로우 호출 노드), `SUB_WORKFLOW_TIMEOUT` | 동기로 부른 서브 워크플로우 하나가 실제로 돈 시간의 상한. 「실행 시간 한도」는 실행 전체에 걸고 이 한도는 호출마다 건다. 넘으면 호출 노드의 에러 포트로 간다. | 없음 | [워크플로우 호출 노드 — 동기 호출 시간 한도](CLE-NODE-FLOW/CLE-NODE-SUBWF-TIMEOUT.md) |
| 누적 실행 시간 | `active_running_ms` · API `activeRunningMs`(실행 전체), 호출 프레임의 `activeRunningMs`(호출 하나) | 입력 대기를 빼고 실제로 돈 시간의 합. 실행 전체의 값은 화면에 「실행 시간」으로 표시한다. 동기 호출 하나의 값은 이름이 같아도 따로 센다. 호출 하나의 값은 「호출의 누적 실행 시간」으로 적는다. | 없음 | [큐 워커와 동시 실행 제한 — 한도](CLE-EXEC/CLE-EXEC-WORKER-LIMIT.md) · [동기 호출 시간 한도](CLE-NODE-FLOW/CLE-NODE-SUBWF-TIMEOUT.md#세는-시간) |
| stalled 재배달 | stalled redelivery | 워커가 죽어 잠금이 풀린 시작 큐 작업을 BullMQ 가 한 번 더 배달하는 동작. | 없음 | [장애 복구와 안전 종료](CLE-EXEC/CLE-EXEC-RECOVERY.md) |
| 부팅 복구 스캔 | `recoverStuckExecutions` | 서버가 뜰 때 오래 멈춘 실행 중 실행을 재구동하고 방치된 대기 중 실행을 취소하는 스캔. 끝난 실행에 남은 상태도 닫는다. | 부팅 backstop, stuck recovery | [장애 복구와 안전 종료](CLE-EXEC/CLE-EXEC-RECOVERY.md) |
| 안전 종료 | graceful shutdown | SIGTERM 을 받으면 수동 실행 진입점의 새 실행을 거부하고 진행 중 세그먼트를 기다렸다가 끝내는 절차. 웹훅 · 스케줄처럼 실행을 영속 큐에 넣는 시작 경로는 거부하지 않는다. | Graceful Shutdown(본문) | [안전 종료와 영속 재개 큐 「안전 종료」](CLE-EXEC/CLE-EXEC-RECOVERY-SHUTDOWN.md#안전-종료) |
| DLQ | dead-letter queue | 재시도를 다 쓴 큐 작업이 쌓이는 곳. 쌓인 양이 임계를 넘으면 경고 로그를 남긴다. | 없음 | [비동기 큐와 Redis 키 목록](CLE-PLAT/CLE-PLAT-QUEUE.md) |
| 실행 중지 | stop execution, `POST /api/executions/:id/stop` | 사용자가 진행 중인 실행을 멈추는 동작. 결과 상태는 취소됨이다. | 실행 중단(버튼 이름으로), 실행 취소(버튼 이름으로) | [에디터 실행과 디버깅](CLE-EXEC/CLE-EXEC-RUN.md) |
| 취소 주체 | `result.cancelledBy` | 취소 원인을 나누는 값. 값과 본문 표기는 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | 없음 | [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md) |
| 노드 취소 | node cancellation, `abortSignal` | 실행 중인 노드의 외부 작업을 멈추는 규약. 신호로 알리는 경로와 DB 를 다시 읽어 알아채는 경로가 있다. | abort(본문) | [노드 취소](CLE-EXEC/CLE-EXEC-CANCEL.md) |
| 재실행 | Re-run | 끝난 실행을 바탕으로 새 실행을 만드는 기능. 원본 실행과 재실행 체인으로 묶인다. | Re-run(본문), 리플레이, replay(이 뜻으로), 다시 실행(기능 이름으로) | [재실행](CLE-EXEC/CLE-EXEC-RERUN.md) |
| 원본 실행 | `re_run_of` | 재실행이 가리키는 바로 앞 실행. | 없음 | [재실행](CLE-EXEC/CLE-EXEC-RERUN.md) |
| 재실행 체인 | re-run chain, `chain_id` | 재실행으로 이어진 실행 묶음. 깊이에 상한이 있다. | chain(본문) | [재실행](CLE-EXEC/CLE-EXEC-RERUN.md) |
| dry-run | dry-run, `dry_run` | 부수효과로 판정된 노드 호출과 도구 호출을 외부로 보내지 않는 재실행 모드. 도구 호출에는 AI 에이전트 도구 호출과 SOP 도구 실행기의 호출이 든다. 노드는 모의 출력을, 도구는 모의 응답을 받는다. 판정 기준은 [재실행 — dry-run 「부수효과 판정」](CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md#부수효과-판정) 에 있다. | dryRun(본문), 드라이런 | [재실행](CLE-EXEC/CLE-EXEC-RERUN.md) |
| 부수효과 노드 | `supportsDryRun` | 외부 시스템 상태를 바꿀 수 있어 dry-run 때 외부 호출을 모의 출력으로 대신하는 노드. Database Query 노드는 읽기 동사로 확인된 한 문장만 실제로 실행한다. Cafe24 · MakeShop 노드는 operation 의 HTTP 메서드와 상태를 바꾸는 GET 예외 목록으로 대신할 호출을 고른다. | 외부 호출 노드 | [재실행 — dry-run 「부수효과 판정」](CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md#부수효과-판정) |
| 부수효과 도구 | side-effect tool | dry-run 때 외부로 보내지 않고 모의 응답으로 대신하는 도구. AI 에이전트 도구 가운데 외부 MCP 서버의 도구는 늘 부수효과 도구다. Cafe24 · MakeShop 내부 MCP 브리지 도구는 operation 의 HTTP 메서드와 상태를 바꾸는 GET 예외 목록으로 가린다. SOP 도구 실행기의 호출은 [통합 노드 공통 — 통합 operation 실행 층](CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md) 이 가린다. | 쓰기 도구, 외부 호출 도구 | [재실행 — dry-run 「부수효과 판정」](CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md#부수효과-판정), [SOP 에이전트 노드 — 실행 「dry-run」](CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#dry-run) |
| 모의 출력 | dry-run mock, `buildDryRunMock` | dry-run 에서 부수효과 노드가 외부 호출 대신 돌려주는 노드 출력. `output._dryRun` 이 `true` 다. | 없음 | [재실행 — dry-run 「동작」](CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md#동작) |
| 모의 응답 | `buildDryRunMockedToolResult` | dry-run 에서 부수효과 도구를 부르는 대신 돌려주는 도구 결과. AI 에이전트 도구는 LLM 에 돌려준다. status 는 `success` 이고 본문에 `executed: false` 가 있다. SOP 도구 실행기는 계약 출력 규격으로 만들어 runner 에 돌려주고 `dryRun: true` 를 싣는다. | 모의 결과 | [MCP 클라이언트 — dry-run 재실행](CLE-INT/CLE-INT-MCP-DRYRUN.md), [SOP 도구 실행기 — 바인딩 해석 · 매핑 · dry-run 「모의 응답」](CLE-SOP/CLE-SOP-TOOL-STEPS.md#모의-응답) |
| 모의 응답으로 대신한 호출 | mocked tool call | 모의 응답을 받고 외부로 나가지 않은 도구 호출. AI 에이전트 도구 호출과 SOP 도구 실행기의 호출이 든다. | 건너뛴 호출(이 뜻으로), 모의 처리한 호출 | [MCP 클라이언트 — dry-run 재실행](CLE-INT/CLE-INT-MCP-DRYRUN.md), [SOP 에이전트 노드 — 실행 「dry-run」](CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#dry-run) |
| 마지막 턴 재시도 | `retry_last_turn` | 재시도 가능한 에러로 끝난 AI 에이전트(멀티턴)·SOP 에이전트 노드의 마지막 턴을 같은 실행 안에서 다시 돌리는 명령. 재실행과 다르다. | 재진입(단독), replay(이 뜻으로) | [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md) |
| 전체 실행 | Run | 에디터에서 워크플로우 전체를 실행하는 기본 방식. | 없음 | [에디터 실행과 디버깅](CLE-EXEC/CLE-EXEC-RUN.md) |
| 입력과 함께 실행 | Run with Input | 테스트 입력 JSON 을 넣어 실행하는 방식. | Run with Input(본문) | [에디터 실행과 디버깅](CLE-EXEC/CLE-EXEC-RUN.md) |
| 선택 노드부터 실행 | run from selected, `input.fromNodeId` | 고른 노드부터 뒤쪽 끝까지만 실행하는 방식. | 부분 실행, 여기서부터 실행, Run from Selected | [에디터 실행과 디버깅](CLE-EXEC/CLE-EXEC-RUN.md) |
| 단일 노드 실행 | single node run, `single_node_id` | 대상 노드 하나만 실행하는 디버그 실행. 화면 메뉴 이름은 "이 노드 실행" 이다. | 단일 노드 테스트, 테스트 실행(이 뜻으로) | [에디터 실행과 디버깅](CLE-EXEC/CLE-EXEC-RUN.md) |
| 테스트 입력 | Mock Input | 에디터 실행에 넣는 입력 JSON. | Mock Input(본문), Test Input Data | [에디터 실행과 디버깅](CLE-EXEC/CLE-EXEC-RUN.md) |
| 테스트 데이터셋 | test dataset, `WorkflowTestDataset` | 이름을 붙여 저장한 테스트 입력. 기본은 나만 보고, 워크스페이스에 공유하면 읽기 전용이다. | 데이터셋(단독) | [에디터 실행과 디버깅](CLE-EXEC/CLE-EXEC-RUN.md) |
| 실행 결과 드로어 | Run Results drawer | 에디터 아래쪽에서 노드 타임라인과 결과 상세를 보여 주는 패널. | Run Results 드로어, Run Results Drawer | [에디터 실행과 디버깅](CLE-EXEC/CLE-EXEC-RUN.md) |
| 실행 트리 | Run Tree | 실행 결과 드로어 왼쪽의 노드 실행 타임라인. | Run Tree 패널, 좌측 실행 트리 | [에디터 실행과 디버깅](CLE-EXEC/CLE-EXEC-RUN.md) |
| 결과 상세 탭 | `ResultDetail` | 노드 결과를 미리보기·입력·출력·응답·요청·LLM 사용량·참조·설정·메타·포트·상태·오류 탭으로 나눠 보여 주는 묶음. 실행 상세 화면도 같은 탭을 쓴다. | 서브 탭, LLM Information 탭 | [에디터 실행과 디버깅](CLE-EXEC/CLE-EXEC-RUN.md) |
| 대화 미리보기 | Conversation Preview | 대화 스레드를 출처별 모양으로 그리는 AI 노드 결과 탭. | Preview 탭, conversation Preview, Conversation Inspector | [대화 미리보기](CLE-EXEC/CLE-EXEC-PREVIEW.md) |
| 실행 내역 | Execution History | 워크플로우별 실행 목록 화면과 실행 상세 화면. 에디터 안 패널은 "실행 내역 패널" 이다. | 실행 이력, 실행 히스토리, 실행 기록(화면 이름으로), Execution History(본문) | [실행 내역](CLE-EXEC/CLE-EXEC-HISTORY.md) |
| 실행 출처 | `triggerSource` | 실행이 어디서 시작됐는지 화면용으로 정리한 값. 값과 화면 라벨은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. 엔진 내부 마커(`__triggerSource`)나 우선순위용 값(`triggerType`)과 다르다. | 트리거 출처, Trigger 출처 | [실행 내역](CLE-EXEC/CLE-EXEC-HISTORY.md) |
| 노드 실행 순서 로그 | `ExecutionNodeLog` | 노드가 처리된 순서를 쌓는 append-only 테이블. 응답의 `executionPath` 를 채운다. | execution_path(현행 컬럼처럼) | [실행 데이터와 흐름](CLE-EXEC/CLE-EXEC-DATA.md) |
| 실행 컨텍스트 | `ExecutionContext` | 엔진이 핸들러에 넘기는 실행 상태 객체(변수, 노드 출력 캐시, 대화 스레드 등). 세그먼트가 끝나면 사라지고 재개할 때 DB 에서 다시 만든다. | 컨텍스트(단독) | [실행 컨텍스트](CLE-EXEC/CLE-EXEC-CONTEXT.md) |
| 호출 스택 | `resume_call_stack` | 중첩 서브 워크플로우 안에서 park 할 때 저장하는 호출 체인. | 없음 | [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md) |
| AI 재개 체크포인트 | `_resumeCheckpoint` | 서버가 다시 시작된 뒤 멀티턴을 이어 가려고 매 턴 DB 에 남기는 상태 일부. | 체크포인트(단독) | [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md) |
| 실행 이벤트 | execution events, `execution.*` | 엔진이 내보내는 실시간 이벤트. WebSocket·SSE·EIA 알림 웹훅이 받아 간다. | 없음 | [WebSocket 이벤트와 명령](CLE-API/CLE-API-WS-EVENTS.md) |
| 이벤트 순번 | `seq` | 한 실행 안에서 이벤트마다 1씩 늘어나는 번호. WebSocket·SSE·EIA 알림 웹훅이 같은 값을 쓴다. | seq(본문 단독) | [WebSocket 이벤트와 명령](CLE-API/CLE-API-WS-EVENTS.md) |
| 실행 스냅샷 이벤트 | `execution.snapshot` | 다시 구독할 때 실행 전체 상태를 한 번 보내는 이벤트. | 스냅샷(단독) | [WebSocket 이벤트와 명령](CLE-API/CLE-API-WS-EVENTS.md) |
| 상태 불일치 에러 | invalid execution state | 입력 대기가 아닌 실행에 재개 명령을 보냈을 때의 거부. WebSocket 은 `INVALID_EXECUTION_STATE`, REST 는 `INVALID_STATE`(422), EIA 는 `STATE_MISMATCH`(409)로 같은 뜻이다. | 없음 | [실행 상태 머신과 대기·재개](CLE-EXEC/CLE-EXEC-STATE.md) |
| 엔진 에러 코드 | `EngineErrorCode` | 노드 핸들러가 아니라 엔진만 내는 에러 코드(`SERVER_INTERRUPTED`, `WORKER_HEARTBEAT_TIMEOUT` 등). 대부분 실행 자체를 끝낸다. `BACKGROUND_BODY_INPUT_WAIT` 는 실행이 아니라 Background 본문만 끝낸다. 노드 에러 코드는 `output.error.code` 로 에러 포트에 실린다. | 엔진 수준 에러(코드 이름으로) | [에러 코드 규약과 카탈로그](CLE-API/CLE-API-ERRCODES.md) |
| 실행 화면 복원 | hydration | 저장된 노드 출력을 실시간·대기·내역 화면에 되살리는 프론트엔드 동작. 엔진의 rehydration 과 다르다. | 하이드레이션(이 뜻으로) | [실행 화면 복원 규약](CLE-EXEC/CLE-EXEC-HYDRATION.md) |
| WebSocket | WebSocket, Socket.IO, `/ws` | 서버와 화면 사이 실시간 채널. 구현은 Socket.IO 다. | 웹소켓 | [WebSocket 연결과 채널 구독](CLE-API/CLE-API-WS.md) |
| 구독 채널 | subscription channel, `execution:<id>` | WebSocket 이벤트를 받으려고 구독하는 이름(`execution:`, `workflow:`, `kb:`, `notifications:`, `background:run:`). | room, 채널(단독) | [WebSocket 연결과 채널 구독 — 메시지 · 구독 · 에러 「4.2 채널 패턴」](CLE-API/CLE-API-WS-MSG.md#42-채널-패턴) |
| SSE | Server-Sent Events | 서버에서 클라이언트로 한 방향으로 흐르는 스트림. AI 어시스턴트 응답과 EIA 이벤트 스트림이 쓴다. 둘은 재연결 규칙이 다르다. | 스트리밍(단독) | [EIA 수신 API와 SSE](CLE-IX/CLE-EIA-INBOUND.md) |

## Rationale

2026-10-02 에 [용어 사전](CLE-GLOSSARY.md) 한 문서의 「실행」 절에서 옮겼다. 나눈 이유와 표준을 고른 기준은 그 문서의 Rationale 에 있다.

### 정의 보정

결정일: 2026-10-03

NERV Task `CLE-T-V22XN8` 가 정한 정의 보정을 반영했다.

- 「실행 내역」 의 쓰지 않는 표기 「실행 기록」 에 「화면 이름으로」 조건을 붙였다. 실행 행을 뜻하는 「실행 기록」 은 다른 정의가 쓴다.
- 「동시 실행 제한」 · 「큐 대기 한도」 · 「실행 시간 한도」 · 「재실행 체인」: 정의에서 기준 문서의 수치를 뺐다(색인 표기 원칙 14).
- 「실행 상태」 · 「취소 주체」 · 「실행 출처」: 값 목록을 지우고 색인 「상태값과 enum 표기」 를 가리킨다.

### dry-run 용어를 AI 에이전트 도구까지 넓혔다

결정일: 2026-11-20

NERV Task `CLE-T-M6W7RE` 가 고쳤다. 2026-10-23 부터 AI 에이전트 도구도 [부수효과 판정](CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md#부수효과-판정) 을 받는다. 옛 「dry-run」 · 「부수효과 노드」 정의는 노드만 적어서 도구가 모의 응답을 받는 경우를 담지 못했다.

- 「모의 출력」 과 「모의 응답」 을 나눴다. 모의 출력은 노드 출력(`output`)에 남는다. 모의 응답은 LLM 에 돌려주는 도구 결과 본문에만 있다. 남는 곳이 달라 배지 판정과 실행 기록에서 다르게 보인다.
- 모의 응답을 받은 도구 호출은 «모의 응답으로 대신한 호출» 하나로 부른다(2026-11-20 사용자 결정). «건너뛴 호출» 은 노드 실행 상태 건너뜀(`skipped`)으로 읽히기 쉽다. 이 호출의 결과 상태는 `success` 다.
- «쓰기 도구» 는 쓰지 않는다. 판정은 HTTP 메서드와 예외 목록으로 한다. 그래서 상태를 바꾸는 GET 도 부수효과 도구이고 읽기 의도인 POST 도 모의 응답을 받는다.
- «외부 호출 도구» 도 쓰지 않는다. 읽기로 판정된 도구도 외부를 부른다.
- 판정 기준은 정의에 줄여 적고 세부는 기준 문서 칸이 가리킨다. 기준이 바뀌면 사전이 뒤처지는 것을 막으려는 것이다(색인 표기 원칙 14 와 같은 이유).

### dry-run 도구 용어를 SOP 도구 실행기까지 넓혔다

결정일: 2026-12-04

[SOP 에이전트 노드 — 실행 「dry-run」](CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#dry-run) 의 SOP 도구 실행기도 dry-run 에서 쓰기 호출을 외부로 보내지 않고 모의 응답으로 대신한다. 옛 「dry-run」 · 「부수효과 도구」 · 「모의 응답」 · 「모의 응답으로 대신한 호출」 정의는 AI 에이전트 도구로 한정해서 이 호출을 부를 이름이 없었다. 네 행을 함께 넓혔다.

- 「모의 출력」 은 노드 출력에만 쓰고 도구 결과는 「모의 응답」 으로 쓴다는 2026-11-20 의 구분을 그대로 따른다(2026-12-04 결정). SOP 노드 자체는 dry-run 에서도 그대로 돌아 노드 출력이 모의 출력이 되는 경우가 없다.
- SOP 도구 실행기의 모의 응답은 LLM 이 아니라 runner 에 돌아간다. 계약 출력 규격으로 만들어야 runner 가 다음 절차로 넘어가기 때문이다. 받는 쪽과 모양은 다르지만 외부 호출 대신 돌려주는 도구 결과라는 점이 같아 같은 말을 쓴다.
- 쓰기 판정은 [통합 노드 공통 — 통합 operation 실행 층](CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md) 이 한다. 사전에는 판정 주체만 적고 판정 규칙은 그 문서가 맡는다(색인 표기 원칙 14).
- «모의 결과» 는 쓰지 않는다. 노드 출력과 도구 결과 어느 쪽인지 드러나지 않아 두 말의 경계가 흐려진다. 그래서 「모의 응답」 의 쓰지 않는 표기에 올렸다.
- 정의 칸에 구현 상태를 적지 않는다. 구현이 끝나면 정의가 낡기 때문이다. SOP 도구 실행기의 구현 상태는 기준 문서가 맡는다.

