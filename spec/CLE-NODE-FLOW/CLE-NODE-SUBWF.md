---
id: "CLE-NODE-SUBWF"
title: "워크플로우 호출 노드"
type: "feature"
version: 20
status: "approved"
requirements: ["REQ-SUBWF-001", "REQ-SUBWF-002", "REQ-SUBWF-003", "REQ-SUBWF-004", "REQ-SUBWF-005", "REQ-SUBWF-006", "REQ-SUBWF-007", "REQ-SUBWF-008", "REQ-SUBWF-009", "REQ-SUBWF-010", "REQ-SUBWF-011", "REQ-SUBWF-012", "REQ-SUBWF-013", "REQ-SUBWF-014", "REQ-SUBWF-015", "REQ-SUBWF-016", "REQ-SUBWF-017", "REQ-SUBWF-018", "REQ-SUBWF-019", "REQ-SUBWF-020", "REQ-SUBWF-021", "REQ-SUBWF-022", "REQ-SUBWF-023", "REQ-SUBWF-024", "REQ-SUBWF-025", "REQ-SUBWF-026", "REQ-SUBWF-027", "REQ-SUBWF-028", "REQ-SUBWF-029", "REQ-SUBWF-030", "REQ-SUBWF-031", "REQ-SUBWF-032", "REQ-SUBWF-033"]
basis_superseded: false
parent: "CLE-NODE-FLOW"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-FLOW"]
area: "CLE-NODE-FLOW"
content_hash: "472e21762dd19a242880f5cf2e287fdb2ef0a792747f46c5aa0066fc7f44b829"
read_as: "approved_fallback"
task: "CLE-T-D39A94"
source_paths: ["spec/4-nodes/2-flow/1-workflow.md", "spec/4-nodes/_product-overview.md"]
mirror_sha256: "5547fe960d50ac6d22f9f5ff41deeb5a7c653e17c26a2d4e0dfdc4668523b80b"
etag: "sha256-f81c86ed943335a6f975534a81393922231790b74014812b18ab114a74344c80"
---
> 구현 상태: 부분 구현(메타 노출 일부 미구현) · 원문: `spec/4-nodes/2-flow/1-workflow.md`, `spec/4-nodes/_product-overview.md` (§5.1) · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

워크플로우 호출 노드(Workflow node, `workflow`)는 다른 워크플로우를 서브 워크플로우(sub-workflow)로 불러 재사용과 모듈화를 돕는 Flow 노드다. 캔버스 표시 이름은 "Workflow" 다.

호출 방식은 동기(`sync`, 부모 실행 안에서 인라인으로 돌려 최종 출력을 받는다)와 비동기(`async`, 별도 실행으로 큐에 등록하고 추적 ID 를 바로 받는 fire-and-forget) 두 가지다.

Flow 공통 규약은 [Flow 노드 공통](CLE-NODE-FLOW-COMMON.md), 노드 출력 필드 규칙은 [노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md), 에러 처리 정책은 [노드 에러 처리 정책](../CLE-NODE/CLE-NODE-ERROR.md)이 정한다. 서브 워크플로우 안 입력 대기의 재개 방법은 [실행 상태 머신과 대기·재개](../CLE-EXEC/CLE-EXEC-STATE.md)와 [장애 복구와 안전 종료](../CLE-EXEC/CLE-EXEC-RECOVERY.md)에 있다.

## 요구사항

- REQ-SUBWF-001 WHEN 워크플로우 호출 노드가 실행되면 THE SYSTEM SHALL `workflowId` 가 가리키는 다른 워크플로우를 서브 워크플로우로 호출한다. (원본: ND-WF-01)
- REQ-SUBWF-002 WHEN 사용자가 대상 워크플로우 셀렉터를 열면 THE SYSTEM SHALL 같은 워크스페이스의 워크플로우를 후보로 보여 주고 지금 편집 중인 워크플로우는 뺀다. (원본: ND-WF-02)
- REQ-SUBWF-003 WHEN 사용자가 셀렉터에서 워크플로우를 고르면 THE SYSTEM SHALL `workflowId` 와 `workflowName` 을 함께 저장한다.
- REQ-SUBWF-004 WHEN 사용자가 `workflowId` 를 직접 입력하면 THE SYSTEM SHALL `workflowName` 을 비운다.
- REQ-SUBWF-005 WHEN `inputMapping` 에 항목이 하나 이상 있으면 THE SYSTEM SHALL 항목마다 `paramName` 을 키로, 평가한 `expression` 을 값으로 한 객체를 서브 워크플로우 입력으로 넘기되 `paramName` 이 `identity` 인 항목은 넘기지 않는다. (원본: ND-WF-03)
- REQ-SUBWF-006 WHEN `inputMapping` 이 비어 있으면 THE SYSTEM SHALL 부모 입력을 서브 워크플로우에 넘기되 최상위 `identity` 키는 뺀다.
- REQ-SUBWF-007 WHEN `mode` 가 `sync` 이면 THE SYSTEM SHALL 서브 워크플로우를 부모 실행 안에서 인라인으로 실행하고 끝날 때까지 기다린다. (원본: ND-WF-05)
- REQ-SUBWF-008 WHEN 동기 호출이 성공하면 THE SYSTEM SHALL 서브 워크플로우의 최종 노드 출력을 `output.result` 에 한 겹 감싸 `out` 포트로 내보낸다. (원본: ND-WF-04)
- REQ-SUBWF-009 WHEN `mode` 가 `async` 이면 THE SYSTEM SHALL 서브 워크플로우를 별도 실행으로 큐에 등록하고 `output: { executionId, workflowId, status: 'started' }` 를 바로 돌려준다. (원본: ND-WF-05)
- REQ-SUBWF-010 IF 비동기 호출로 등록한 서브 워크플로우가 실행 중에 실패하면 THE SYSTEM SHALL 그 에러를 부모 실행에 전파하지 않고 서브 실행의 로그와 상태에만 남긴다.
- REQ-SUBWF-011 WHEN 서브 워크플로우를 호출하면 THE SYSTEM SHALL 서브 실행 상태를 `parentExecutionId` 로 조회해 지켜볼 수 있게 한다. (원본: ND-WF-06)
- REQ-SUBWF-012 WHILE `mode` 가 `sync` 인 동안 THE SYSTEM SHALL `timeout`(기본 300초, `0` 은 무제한)을 넘긴 호출을 `SUB_WORKFLOW_TIMEOUT` 으로 에러 포트에 보낸다.
- REQ-SUBWF-013 WHILE `mode` 가 `async` 인 동안 THE SYSTEM SHALL `timeout` 설정을 무시한다.
- REQ-SUBWF-014 IF 재귀 깊이(`context.recursionDepth`)가 10 이상이면 THE SYSTEM SHALL `Maximum recursion depth exceeded (limit: 10)` 를 throw 해 노드 실행을 실패로 끝낸다.
- REQ-SUBWF-015 WHEN 서브 워크플로우를 호출하면 THE SYSTEM SHALL 재귀 깊이를 1 늘려 넘기고, 동기 호출은 실행 컨텍스트에, 비동기 호출은 실행 행(`Execution`)에 누적한다.
- REQ-SUBWF-016 WHEN 워크플로우가 자기 자신을 직접 호출하면 THE SYSTEM SHALL 재귀 깊이 한도 안에서 허용한다.
- REQ-SUBWF-017 IF 대상 워크플로우가 호출자와 다른 워크스페이스에 있거나 호출자 워크스페이스 ID 가 없으면 THE SYSTEM SHALL 호출을 막고 `WORKFLOW_FORBIDDEN_WORKSPACE` 로 에러 포트에 보낸다.
- REQ-SUBWF-018 IF 동기·비동기 호출이 실행 중에 실패하면 THE SYSTEM SHALL `output.error.{code, message, details: {workflowId, mode}}` 와 `port: 'error'` 를 돌려준다.
- REQ-SUBWF-019 IF 대상 워크플로우 정의가 없으면 THE SYSTEM SHALL `SUB_WORKFLOW_NOT_FOUND` 로 에러 포트에 보낸다.
- REQ-SUBWF-020 IF 서브 워크플로우 안의 블로킹 노드가 park 신호(`ParkReleaseSignal`)나 입력 대기 종료 신호(`InputWaitEndSignal`)를 보내면 THE SYSTEM SHALL 에러 포트로 보내지 않고 다시 던진다.
- REQ-SUBWF-021 WHEN 동기 호출한 서브 워크플로우 안의 블로킹 노드가 park 하면 THE SYSTEM SHALL 이 노드의 ID(`invokerNodeId`)를 호출 스택(`resume_call_stack`) 프레임 키로 저장해 재개 때 이 노드로 다시 들어오게 한다.
- REQ-SUBWF-022 IF 동기 호출한 서브 워크플로우에 `manual_trigger` 가 아닌 트리거 카테고리 노드가 있으면 THE SYSTEM SHALL 조용히 건너뛰지 않고 실행을 실패시킨다.
- REQ-SUBWF-023 IF `workflowId` 가 비어 있으면 THE SYSTEM SHALL 캔버스에 경고 `Target workflow must be selected.` 를 보이고 실행 때 사전 검증 에러로 throw 한다.
- REQ-SUBWF-024 IF `workflowId`·`mode`·`timeout`·`inputMapping` 값이 형식에 맞지 않으면 THE SYSTEM SHALL 사전 검증 에러로 throw 한다.
- REQ-SUBWF-025 WHEN 노드가 출력을 돌려주면 THE SYSTEM SHALL 설정 에코에 `workflowId`, `workflowName`, `mode`, `inputMapping`, `timeout` 원본을 싣는다.
- REQ-SUBWF-026 WHEN 동기 호출이 끝나면 THE SYSTEM SHALL `meta.durationMs` 에 인라인 실행 소요 시간을 싣는다(입력 대기 시간 포함).
- REQ-SUBWF-027 WHEN 서브 워크플로우를 호출하면 THE SYSTEM SHALL `meta` 에 `recursionDepth`, `subExecutionId`, `mode` 를 싣는다. (미구현)
- REQ-SUBWF-028 WHEN 캔버스에 노드를 그리면 THE SYSTEM SHALL `{{workflowName|fallback:workflowId}} · {{mode|default:sync}}` 형식의 설정 요약을 보인다.
- REQ-SUBWF-029 IF `workflowId` 는 있는데 `workflowName` 이 비었으면 THE SYSTEM SHALL 캔버스에 `⚠ Missing workflow` 배지를 보인다.
- REQ-SUBWF-030 IF `error` 포트에 연결선이 없는 상태에서 서브 워크플로우가 실패하면 THE SYSTEM SHALL [노드 에러 처리 정책](../CLE-NODE/CLE-NODE-ERROR.md)의 일반 규칙대로 워크플로우 중단으로 대신 처리한다.
- REQ-SUBWF-031 WHEN 동기 호출한 서브 워크플로우 안에서 Parallel 노드가 실행되면 THE SYSTEM SHALL 호출한 쪽 Parallel 의 중첩 깊이를 이어받지 않고 서브 워크플로우 안에서 깊이를 1부터 센다.
- REQ-SUBWF-032 WHILE 서브 워크플로우 안의 노드가 실행되는 동안 THE SYSTEM SHALL 동기 호출을 포함해 그 노드의 `$trigger` 와 SOP 에이전트 노드의 고객 식별에 바깥 실행의 `identity` 를 보이지 않는다.
- REQ-SUBWF-033 IF 워크플로우 저장 · 노드 생성 · 노드 수정 · 가져오기 요청에 `paramName` 이 `identity` 인 입력 매핑이 있으면 THE SYSTEM SHALL 그 요청을 `VALIDATION_ERROR`(400)로 거부한다.

## 하위 문서

| 문서 | 맡는 내용 | 요구사항 |
| --- | --- | --- |
| [워크플로우 호출 노드 — 출력 구조](CLE-NODE-SUBWF-OUTPUT.md) | 호출 방식별 노드 출력(동기 호출 성공 · 비동기 호출 성공 · 런타임 에러), 사전 검증 throw 조건과 메시지, 동기 호출의 최종 노드 출력, 에러 코드 표, 그 결정의 근거 | REQ-SUBWF-008, 009, 014, 018, 019, 023, 024, 025, 026 |

## 설정

| 필드 | 타입 | 필수 | 기본값 | 설명 |
| --- | --- | --- | --- | --- |
| `workflowId` | UUID(string) | ✓ | `''` | 호출할 워크플로우 정의 ID. 셀렉터나 표현식(`{{ }}`)으로 넣는다. |
| `workflowName` | string | | `undefined` | 설정 요약에 보일 이름. 셀렉터가 자동으로 채우고, UUID 를 직접 넣으면 비운다. |
| `mode` | `sync` / `async` | ✓ | `sync` | 호출 방식 |
| `inputMapping` | MappingDef[] | | `[]` | 서브 워크플로우 입력 매핑 |
| `timeout` | Integer | | `300` | 동기 호출 타임아웃(초). `0` 은 무제한이다. |

`MappingDef` 는 다음과 같다.

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `paramName` | string | 서브 워크플로우 입력 키 이름. 핸들러가 이 키로 읽는다. `identity` 는 저장 때 거부한다([고객 식별](#고객-식별)). |
| `expression` | string | 넘길 값의 표현식 또는 리터럴. 스키마(zod)는 `z.string()` 으로 저장하고, 엔진이 평가한 값(런타임 `unknown`)을 핸들러에 넘긴다. |

설정 스키마의 기준은 `workflow.schema.ts` 의 `workflowNodeConfigSchema` 다.

## 설정 화면

설정 스키마의 `widget: 'workflow-selector'` 는 프론트엔드 `WIDGET_REGISTRY`(`widget-registry.ts`)에서 `WorkflowSelectorWidget` 으로 그려진다.

| 영역 | 위치 | 들어가는 요소 | 동작 |
| --- | --- | --- | --- |
| Target Workflow | 맨 위 | "Select a workflow..." 드롭다운 | 같은 워크스페이스의 워크플로우(편집 중인 것 제외)를 후보로 보이고, 고르면 `workflowId`·`workflowName` 을 저장한다. |
| Workflow ID | 셀렉터 아래 | 텍스트 입력(UUID 또는 표현식) | 직접 넣으면 `workflowName` 을 비운다. |
| Mode | Workflow ID 아래 | `Sync`·`Async` 드롭다운 | `mode` 를 정한다. |
| Input Mapping | Mode 아래 | `paramName ← expression` 행 목록, "+ Add Parameter" 버튼 | 행마다 `MappingDef` 하나(예: `param1 ← {{ $input.data }}`) |
| Timeout | 맨 아래 | 숫자 입력(초, 0 은 무제한) | 동기 호출에서만 보인다. |

런타임 호출(`executeInline`·`executeAsync`)은 [워크플로우 활성 관문](../CLE-TRIG/CLE-TRIG-DATA.md#워크플로우-활성-관문)을 거치지 않아 대상이 비활성이어도 실행된다. `⚠ Missing workflow` 배지([설정 요약](#설정-요약))는 화면 안내일 뿐이다.

셀렉터의 후보 거르기와 별개로 엔진은 실행 때 워크스페이스 격리를 강제한다.

1. 핸들러가 부모 워크스페이스 ID(`parentWorkspaceId`, `context.variables.__workspaceId`)를 `executeInline`·`executeAsync` 에 넘긴다.
2. 엔진(`execution-engine.service.ts`)의 `assertSameWorkspace` 가 대상이 다른 워크스페이스이거나 호출자 워크스페이스 ID(`callerWorkspaceId`)가 없으면(fail-closed) typed `WorkflowForbiddenWorkspaceError`(메시지 접두사 `WORKFLOW_FORBIDDEN_WORKSPACE:`)를 던진다.
3. `mapSubWorkflowError`(`sub-workflow-error-output.ts`)가 이를 `ErrorCode.WORKFLOW_FORBIDDEN_WORKSPACE` 로 바꿔 `output.error.code` 에 싣는다.

## 포트

입력 포트는 다음과 같다.

| id | label | type | dynamic | 설명 |
| --- | --- | --- | --- | --- |
| `in` | Input | data | false | 부모에게서 받는 입력(1개 필수) |

출력 포트는 다음과 같다.

| id | label | type | dynamic | 설명 |
| --- | --- | --- | --- | --- |
| `out` | Output | data | false | 동기: `output.result`, 비동기: `output.{executionId, workflowId, status}` 와 최상위 `status: 'started'` |
| `error` | Error | error | false | 런타임 실패. `port: 'error'` 와 `output.error`([노드 출력 규약 Principle 3](../CLE-NODE/CLE-NODE-OUTPUT.md#principle-3-에러-계약)) |

동적 포트는 없고 `error` 포트는 항상 보인다.

## 실행 로직

```mermaid
flowchart TD
    A[사전 검증] -->|실패| X[throw 후 노드 실행 실패]
    A --> B{입력 매핑 항목이 있나}
    B -->|있음| C[paramName 별 평가 값으로 입력 구성]
    B -->|없음| D[부모 입력을 그대로 사용]
    C --> E{호출 방식}
    D --> E
    E -->|sync| F[executeInline 호출]
    E -->|async| G[executeAsync 호출]
    F -->|성공| H[output.result 로 감싸 out 포트]
    G -->|성공| I[추적 정보와 status started 를 out 포트]
    F -->|실패 · 시간 한도 초과| J[에러 코드로 바꿔 error 포트]
    G -->|실패| J
    F -->|park · 입력 대기 종료 · 취소 · 서버 쪽 중단| K[다시 던져 엔진이 처리]
```

1. 사전 검증(throw, [노드 출력 규약 Principle 3](../CLE-NODE/CLE-NODE-OUTPUT.md#principle-3-에러-계약)의 3.1). 조건과 메시지는 [사전 검증 throw](CLE-NODE-SUBWF-OUTPUT.md#사전-검증-throw-포트-라우팅-없음) 표가 정한다.
2. 서브 워크플로우 입력을 만든다. `inputMapping` 이 있으면 `{ [paramName]: 평가한 expression }`, 비어 있으면 부모 `input` 이다. 어느 쪽이든 최상위 `identity` 키는 엔진이 뺀다([고객 식별](#고객-식별)).
3. 호출 방식에 따라 나뉜다.
   - 동기: `executionEngine.executeInline(workflowId, effectiveInput, { executionId, context, recursionDepth: depth+1, parentNodeExecutionId, invokerNodeId, timeoutMs })` 를 부른다. 반환값([최종 노드 출력](CLE-NODE-SUBWF-OUTPUT.md#최종-노드-출력))을 `output: { result: <inlineResult> }` 로 한 겹 감싼다([동기 호출 성공](CLE-NODE-SUBWF-OUTPUT.md#동기-호출-성공-port-out)). `invokerNodeId` 는 이 노드의 `Node.id` 이고 park 때 호출 스택 프레임 키가 된다([중첩 서브 워크플로우 재개](../CLE-EXEC/CLE-EXEC-RECOVERY-REHYDRATE.md#중첩-서브-워크플로우-재개)). `timeoutMs` 는 `timeout`(초)을 ms 로 바꾼 값이다(`syncTimeoutMs`). 없거나 숫자가 아니면 300초, `0` 이하는 무제한이다. 동기 호출은 부모 실행 컨텍스트를 같이 쓰므로 부모가 dry-run 이면 서브 워크플로우도 dry-run 이다.
   - 비동기: `executionEngine.executeAsync(workflowId, effectiveInput, { parentExecutionId, recursionDepth: depth+1, dryRun })` 를 부른다. 추적 정보와 최상위 `status: 'started'` 를 바로 돌려준다([비동기 호출 성공](CLE-NODE-SUBWF-OUTPUT.md#비동기-호출-성공-port-out)). `dryRun` 은 `isDryRun(context)` 이고, 엔진은 이를 서브 실행 행의 `dry_run` 에 남겨 서브 실행도 dry-run 으로 돌린다. 기준 규칙은 [재실행](../CLE-EXEC/CLE-EXEC-RERUN.md#서브-워크플로우와-background-본문)에 있다.
4. 런타임 에러를 처리한다.
   - `executeInline`·`executeAsync` 가 throw 하면 [런타임 에러](CLE-NODE-SUBWF-OUTPUT.md#런타임-에러-port-error) 출력으로 에러 포트에 보낸다. `code` 는 실행기 에러(typed error 또는 메시지)로 정한다([에러 코드](CLE-NODE-SUBWF-OUTPUT.md#에러-코드)).
   - 예외: 아래 에러는 이 노드의 실패가 아니라서 그대로 다시 던진다.
     - `ParkReleaseSignal`: 엔진이 세그먼트를 끝내고 rehydration 으로 재개한다. [대기를 막은 곳](../CLE-EXEC/CLE-EXEC-CONTAINER.md#본문-제약)에서는 보내지 않는다.
     - 입력 대기 종료(`InputWaitEndSignal`): 엔진이 이 노드 실행을 `skipped` 로 마감한다([본문의 입력 대기](../CLE-EXEC/CLE-EXEC-CONTAINER-BG.md#본문의-입력-대기) · [결과를 기다리는 자식 실행](../CLE-EXEC/CLE-EXEC-AWAIT.md)).
     - 노드 취소(`AbortError`): 엔진이 이 노드 실행을 `cancelled` 로 마감한다([노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md) 규칙 19 · 20).
     - 서버 쪽 중단(`ExecutionInterruptedError`): 엔진이 이 노드 실행을 `failed` 로 마감한다(같은 문서 규칙 23).
     - 사용자 실행 중지(`ExecutionCancelledError`): 엔진이 실행을 `cancelled` 로 마감한다(같은 문서 규칙 21).
   - park 뒤 재개하거나 안쪽 노드를 [재시도](../CLE-EXEC/CLE-EXEC-STATE-RETRY.md#서브-워크플로우-안의-노드)한 동기 호출도 대기 없는 호출과 같이 끝난다. 엔진(`driveCalledFrames`)이 출력과 노드 이벤트를 남기고 이 노드 실행을 `completed` 나 `failed` 로 닫는다. 실패했을 때 에러 연결선이 없으면 이 노드가 있는 프레임이 `ERROR_PORT_FALLBACK` 으로 실패하고(REQ-SUBWF-030) 그 프레임이 서브 워크플로우면 바깥 호출 노드의 에러 출력이 된다. 다시 던지는 에러에는 재개 절차 실패(`RehydrationError`)가 더해진다.
5. 재귀 깊이(`recursionDepth`)는 자식을 부를 때 1 을 더해 넘긴다(동기는 실행 컨텍스트, 비동기는 `Execution` 행). 최대 깊이는 10 이고 자기 호출(A→A)도 한도 안에서 허용한다.
6. 동기 호출한 서브 워크플로우의 진입점 트리거는 `manual_trigger` 만 허용한다. 다른 트리거 카테고리 노드를 만나면 엔진이 `INVALID_SUB_WORKFLOW_TRIGGER:` 로 시작하는 메시지를 throw 한다.
7. 동기 호출한 서브 워크플로우 안의 Parallel 도 엔진의 Parallel 실행 경로를 탄다(`PARALLEL_ENGINE=v1`, 코드 기본값). 병렬 분기를 동시에 실행하고 완료 시점 엔진 덮어쓰기(`{ branches, count, skipped? }`, `port: 'done'`)를 받는다. 실행 규칙은 [Parallel 노드](../CLE-NODE-LOGIC/CLE-NODE-PARALLEL.md#컨테이너-본문과-서브-워크플로우의-parallel-도-parallel-실행-경로로-넘긴다) 가 정한다.
   - 서브 워크플로우는 Parallel 중첩 깊이를 1부터 새로 센다(REQ-SUBWF-031). 병렬 분기 안에서 불러도 맨 바깥 Parallel 은 깊이 1 이다(근거와 대가는 [Rationale](#서브-워크플로우의-parallel-은-깊이를-새로-센다)). `executeInline` 은 실행하는 동안 `parentParallelConcurrency` 를 떼었다가 끝나면(실패해도) 되돌린다.
   - 서브 워크플로우 안 Parallel 의 깊이 위반(`PARALLEL_NESTED_DEPTH_EXCEEDED:`)·병렬 분기 안 블로킹 노드(`PARALLEL_INVALID_CHILD:`) 에러는 `executeInline` 이 던지고 이 노드가 `error` 포트로 보낸다(REQ-SUBWF-018, `code` 는 `SUB_WORKFLOW_FAILED`). 컨테이너 본문이나 병렬 분기에서 부른 호출의 입력 대기는 [막는다](../CLE-EXEC/CLE-EXEC-CONTAINER.md#본문-제약).
   - `PARALLEL_ENGINE=off` 되돌림 경로에서는 병렬 분기 노드를 서브 워크플로우 루프가 차례로 실행한다.

### 동기 호출 시간 한도

`executeInline` 은 `timeoutMs` 를 넘긴 호출을 끊는다(REQ-SUBWF-012). 한도는 노드 취소 신호로 건다. 신호를 걸고 푸는 규칙은 [노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md) 규칙 9 에 있다. 근거는 [Rationale](#동기-호출-시간-한도를-넘긴-호출은-한도-초과로-끝낸다) 에 있다.

- 한도가 지나면 진행 중인 안쪽 노드를 끊고 그 실행은 `cancelled` 로 남긴다.
- 신호를 보지 않는 노드가 한도를 넘겨 끝나면 다음 노드 경계에서 한도를 확인한다. 마지막 노드면 루프가 끝난 뒤에 확인한다.
- 한도를 넘긴 호출은 뒤 노드를 돌리지 않고 `SubWorkflowTimeoutError` 를 던진다. 한도를 넘긴 뒤에 난 다른 에러(안쪽 노드의 `AbortError` 포함)도 이 에러로 바꾼다. 이 노드는 `error` 포트에 `SUB_WORKFLOW_TIMEOUT` 으로 보낸다.
- 서브 워크플로우 안의 ForEach · Map · Parallel 은 항목 에러 정책으로 한도 abort 를 흡수하지 않는다([노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md) 규칙 21).
- 서버 쪽 중단 · 사용자 실행 중지 · park · 입력 대기 종료는 한도 초과보다 먼저다. 한도를 넘긴 뒤에 나도 그대로 던진다.
- 호출이 겹쳐 있으면 바깥 호출의 한도가 안쪽 호출에도 걸린다. 바깥 한도가 지나면 안쪽 호출의 신호도 같은 이유로 끊긴다. 안쪽 워크플로우 호출 노드는 그 `AbortError` 를 다시 던지고 바깥 `executeInline` 이 한도 초과로 바꾼다.
- park 뒤 재개한 구간에는 한도를 걸지 않는다([미결 사항](#미결-사항)).

### 최종 노드 출력

동기 호출이 돌려받는 최종 노드 출력(`executeInline` 반환값)은 서브 워크플로우에서 마지막으로 실행한 노드의 핸들러 `output` 이다. 경우별 규칙은 [워크플로우 호출 노드 — 출력 구조](CLE-NODE-SUBWF-OUTPUT.md#최종-노드-출력)에 있다.

### 고객 식별

서브 워크플로우 안의 노드는 바깥 실행의 고객 식별(`identity`, [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md#트리거-출력-identity))을 보지 않는다(REQ-SUBWF-005 · 006 · 032). 이어받을지는 [미결 사항](#미결-사항)이고 근거는 [Rationale](#서브-워크플로우-안에는-identity-를-보이지-않는다)에 있다.

- 입력: 엔진이 서브 워크플로우 입력에서 최상위 `identity` 키를 뺀다. 비동기 호출은 서브 실행에 저장하는 입력에서, 동기 호출은 안쪽 트리거 노드의 출력에서 뺀다.
- 맥락: 재귀 깊이가 1 이상인 노드의 `$trigger` 와 SOP 에이전트 노드의 고객 식별(principal, 추적의 `identity`)은 `identity` 를 빼고 읽는다. 동기 호출은 부모 실행 컨텍스트를 같이 써서 부모가 검증한 값이 남아 있기 때문이다.
- 저장: `paramName` 이 `identity` 인 매핑은 저장 · 노드 생성 · 노드 수정 · 가져오기에서 거부한다(REQ-SUBWF-033). 이미 저장된 매핑도 다음 저장에서 거부되므로 키 이름을 바꿔야 저장된다. 복제 · 버전 복원은 검사 없이 복사하고 복사본도 다음 저장에서 거부된다. 그때까지 그 매핑은 실행 때 빠진다(REQ-SUBWF-005).

## 출력 구조

하위 문서 [워크플로우 호출 노드 — 출력 구조](CLE-NODE-SUBWF-OUTPUT.md#출력-구조) 에 있다.

### 동기 호출 성공 (port `out`)

→ [워크플로우 호출 노드 — 출력 구조](CLE-NODE-SUBWF-OUTPUT.md#동기-호출-성공-port-out)

### 비동기 호출 성공 (port `out`)

→ [워크플로우 호출 노드 — 출력 구조](CLE-NODE-SUBWF-OUTPUT.md#비동기-호출-성공-port-out)

### 런타임 에러 (port `error`)

→ [워크플로우 호출 노드 — 출력 구조](CLE-NODE-SUBWF-OUTPUT.md#런타임-에러-port-error)

### 사전 검증 throw (포트 라우팅 없음)

→ [워크플로우 호출 노드 — 출력 구조](CLE-NODE-SUBWF-OUTPUT.md#사전-검증-throw-포트-라우팅-없음)

## 에러 코드

하위 문서 [워크플로우 호출 노드 — 출력 구조](CLE-NODE-SUBWF-OUTPUT.md#에러-코드) 에 있다.

## 설정 요약

`workflowNodeMetadata.summaryTemplate` 은 `{{workflowName|fallback:workflowId}} · {{mode|default:sync}}` 이고 `node-config-summary.ts` 가 `renderSummaryTemplate` 으로 그린다. 예: `Data Pipeline · sync`

1. ID 를 직접 입력해 `workflowName` 이 비면 `⚠ Missing workflow` 배지를 보인다(`warnWhen: 'workflowId && !workflowName'`). 대상을 삭제·비활성화해도 저장된 이름이 남아 배지가 뜨지 않는다.
2. `workflowId` 가 비어 있으면 blocking 경고 규칙 `workflow:no-workflow-selected` 가 먼저 나서 `⚠ Target workflow must be selected.` 를 보인다. 캔버스 배지는 i18n 으로 한국어를 보인다.

템플릿 문법은 [노드 시스템 구조와 카탈로그](../CLE-NODE/CLE-NODE-ARCH.md#템플릿-문법)에 있다.

## 미결 사항

- **비동기 호출의 최상위 `status: 'started'`**: [노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md#principle-0-노드-출력의-다섯-필드)은 `status` 를 흐름 지시 상태(`waiting_for_input`, `resumed`, `ended` 등)로 정의하고, Flow 노드 공통 규약의 옛 서술은 Flow 노드 `status` 를 `undefined` 로 적었다. 엔진이 모르는 값을 받는 셈이다. 결정 필요: `output.status` 만 남기고 최상위 `status` 를 없앨지, `started` 를 허용 값으로 규약에 더할지.
- **park 뒤 재개 구간의 시간 한도**: 지금은 park 전 구간만 센다. 안쪽 노드가 park 하면 `executeInline` 이 끝나며 타이머를 푼다. 재개(`driveCallStackResume`)는 `executeInline` 을 거치지 않아 재개 뒤 구간에는 한도가 없다. park 앞뒤 구간을 어떻게 셀지 결정이 필요하다(NERV 질문 `01a23a93-2fa1-70fd-88a6-880d59f86f6a`).
- **바깥 실행의 `identity` 이어받기**: 서브 워크플로우가 바깥 실행의 `identity` 를 이어받을지 정하지 않았다. 정하기 전까지는 동기 호출을 포함해 [고객 식별](#고객-식별) 규칙대로 보이지 않는다. 이 결정은 이 문서가 맡고 [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md#미결-사항) · [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md#미결-사항)는 여기를 가리킨다.

## 구현 위치

- `codebase/backend/src/nodes/flow/workflow/`: `workflow.handler.ts`(핸들러, `syncTimeoutMs`), `sub-workflow-error-output.ts`(에러 출력 `buildSubWorkflowErrorOutput` · `buildWorkflowConfigEcho` · `mapSubWorkflowError`, 핸들러와 엔진 재개 경로가 함께 쓴다), `workflow.schema.ts`(설정 스키마, `summaryTemplate`, 경고 규칙), `workflow.component.ts`(컴포넌트)
- `codebase/backend/src/modules/execution-engine/`: `execution-engine.service.ts`(동기 호출 실행 `executeInline`(최종 노드 출력, Parallel 넘기기, Parallel 깊이 새로 세기, 시간 한도 확인), 재개한 호출의 최종 노드 출력 `driveResumeFrame`, 성공 마감 `completeCalledFrame`, 실패 라우팅 `routeCalledFrameFailure`), `utils/sub-workflow-identity.ts`(입력의 `identity` 제외 `subWorkflowChildInput`, 깊이에 따라 `identity` 를 뺀 트리거 데이터 `triggerDataOf`), `workflow-errors.ts`(다시 던질 에러 판정 `isSubWorkflowPassThroughError`), `sub-workflow-timeout.ts`(동기 호출 시간 한도 `armSubWorkflowTimeout`)

## Rationale

### 동기 호출의 진입점을 수동 트리거 노드로 제한한 이유

웹훅·스케줄 트리거에는 외부 이벤트(HTTP, cron)와 묶인 실행 출처 의미가 있다. 동기 호출은 부모 실행 안에서 돌므로 이런 트리거를 허용하면 부모 실행의 출처를 몰래 덮어쓴다. 그래서 조용히 건너뛰지 않고 바로 실패시킨다.

### 워크스페이스 격리를 fail-closed 로 바꾼 이유

결정일: 2026-06-19 (PR #637)

예전에는 호출자 워크스페이스 ID 가 없으면 로그만 남기고 통과시켰다(fail-open). 운영 호출처가 모두 이 값을 넘기는 것을 확인하고 값이 없어도 막도록 바꿨다. 경위는 [실행 엔진 개요와 그래프 순회](../CLE-EXEC/CLE-EXEC-ENGINE.md#서브-워크플로우-워크스페이스-격리를-fail-closed-로-바꾼다) 의 Rationale 에 있다.

### 서브 워크플로우의 Parallel 은 깊이를 새로 센다

결정일: 2026-11-06

서브 워크플로우 루프(`executeInline`)도 Parallel 을 엔진의 Parallel 실행 경로(`runParallel`)로 넘긴다. 전에는 핸들러만 부르고 병렬 분기 노드를 차례로 실행했다. 실행 경로의 규칙은 [Parallel 노드](../CLE-NODE-LOGIC/CLE-NODE-PARALLEL.md) 가 정하고 컨테이너 본문 쪽은 [컨테이너 실행](../CLE-EXEC/CLE-EXEC-CONTAINER.md#컨테이너-본문의-parallel-도-덮어쓰기를-받는다) 이 정한다.

**중첩 깊이**: 병렬 분기 안에서 이 노드를 부르면 바깥 병렬 분기의 `parentParallelConcurrency` 가 따라와 서브 워크플로우의 맨 바깥 Parallel 이 깊이 2 로 판정된다. 사람의 결정에 따라 동기 서브 워크플로우는 깊이를 새로 센다. 이유는 두 가지다.

- 사전 검사의 범위가 저장 규칙과 같아진다. 저장 규칙 `parallel:nested-depth-exceeded` 와 실행 시점 사전 검사 모두 그래프 하나만 보므로, 저장을 통과한 서브 워크플로우가 부르는 위치에 따라 실패하지 않는다.
- 바깥 `continue` 가 흡수하는 예외를 만들지 않는다. 바깥 Parallel 의 사전 검사는 다른 그래프로 내려가지 않고, `workflowId` 가 표현식이면 대상도 모른다. 깊이를 이어받으면 서브 워크플로우 안 위반이 실행 때에야 바깥 병렬 분기 하나의 실패로 드러나고 바깥 `errorPolicy='continue'` 가 흡수한다. 깊이 위반이 실행을 실패시킨다는 [Parallel 노드 요구사항](../CLE-NODE-LOGIC/CLE-NODE-PARALLEL.md#요구사항) 에 예외가 생긴다.

대가로 호출한 쪽의 동시 실행 수 곱 상한 32 가 걸리지 않아, 바깥 Parallel 과 서브 워크플로우 맨 바깥 Parallel 의 곱은 최대 16×16 이다.

기각: 호출한 쪽 깊이를 이어받는 안. 곱 상한은 지키지만 위 두 문제가 생긴다.

**기존 워크플로우 영향**: 서브 워크플로우 안 병렬 분기가 동시에 실행되고, Parallel 로 끝나는 서브 워크플로우의 `output.result` 가 `{ branches, count, skipped? }` 가 됐다. 깊이 3 이 되는 옛 그래프는 이 노드의 `error` 포트로 간다.

### 동기 호출 시간 한도를 넘긴 호출은 한도 초과로 끝낸다

결정일: 2026-12-03

NERV Task `CLE-T-WZ77R2` 에서 정했다. 한도를 노드 취소 신호로 거는 방식과 기각한 대안(`Promise.race`)은 [노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md#동기-서브-워크플로우-시간-한도는-컨텍스트-신호로-끊는다) 의 Rationale 에 있다.

- **한도를 넘긴 뒤의 에러는 모두 `SubWorkflowTimeoutError` 로 바꾼다**: 한도로 끊긴 안쪽 노드는 `AbortError` 나 다른 에러를 던진다. 그대로 두면 취소나 일반 실패(`SUB_WORKFLOW_FAILED`)로 보여 사용자가 한도 때문에 끊긴 것을 알 수 없다.
- **서버 쪽 중단 · 사용자 실행 중지 · park · 입력 대기 종료는 한도보다 먼저다**: 네 신호는 엔진이 따로 마감한다. 한도 초과로 바꾸면 에러 포트로 나가 엔진의 마감 경로에 닿지 않는다.
- **기존 워크플로우 영향**: 전에는 `timeout` 이 걸리지 않았다. 이제 기본값 300초가 걸려 그보다 오래 걸리던 동기 호출은 에러 포트로 간다. `timeout` 이 `0` 이면 무제한이라 바뀌지 않는다.

### 재개한 호출의 실패도 같은 에러 출력으로 보낸다

결정일: 2026-12-03 (NERV Task `CLE-T-H9GDDD`). 2026-12-26 에 성공한 호출의 마감도 맞췄다(`CLE-T-RWBCH5`).

실패 출력을 정한 REQ-SUBWF-018 은 대기 여부를 조건으로 두지 않는다. 같은 서브 워크플로우가 중간에 입력을 기다렸는지에 따라 호출 노드 출력이 달라지면 사용자가 에러 연결선으로 짠 처리가 돌기도 하고 안 돌기도 한다. 출력은 핸들러와 같은 함수로 만들어 두 경로가 갈라지지 않게 했다.

같은 이유로 재개 뒤 실패를 실행 전체 실패로 마감하던 종전 동작은 버렸다.

**기존 워크플로우 영향**: 호출 노드에 에러 연결선이 있으면 재개 뒤 실패가 이제 그 연결선으로 간다.

### 서브 워크플로우 안에는 `identity` 를 보이지 않는다

결정일: 2026-12-17 (NERV Task `CLE-T-T632E3`)

`identity` 는 웹채팅 시작 검증만 채운다([웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md#트리거-출력-identity)). 서브 워크플로우가 그 값을 이어받을지 정하기 전까지 서브 워크플로우 안의 노드에는 검증된 고객이 없다.

- 입력 매핑 키와 부모 입력은 작성자가 정한다. 그대로 넘기면 웹훅 입력 모양의 최상위 `identity` 가 `$trigger.identity` 로 옮겨져 서브 실행의 SOP 에이전트 노드가 서명을 거치지 않은 값을 principal 로 받는다.
- 동기 호출도 가린다. 부모 실행 컨텍스트를 같이 써서 입력만 거르면 부모가 검증한 값이 안쪽 노드에 보인다. 호출 방식에 따라 다르면 이어받기를 정하기 전에 한쪽이 먼저 열린다. NERV 질문 `01a28426-d2e6-74c3-8079-b2df9bfc53a6` 의 답으로 정했다.

기각한 대안:

- 바깥 실행의 `identity` 를 이어받는다: 이어받기가 [미결 사항](#미결-사항)이다. 먼저 열면 이 값으로 소유권을 판단한 대화가 생겨 되돌리기 어렵다.
- 입력 모양을 보고 최상위 `identity` 를 `$trigger.identity` 로 옮기는 종전 동작을 둔다: 입력 매핑으로 누구나 만들 수 있는 값이라 서명 검증을 건너뛴다.

**기존 워크플로우 영향**: `paramName` 이 `identity` 인 매핑의 값은 서브 워크플로우에 가지 않는다. 다른 키 이름으로 바꿔야 읽힌다.

### `identity` 입력 매핑은 저장 때 거부한다

결정일: 2026-12-18

실행 때 말없이 빠지면 작성자는 서브 워크플로우에서 값이 왜 비었는지 알기 어렵다. 저장 때 거부하면 키 이름을 바로 바꿀 수 있다. 사람이 정했다(NERV Task `CLE-T-WG54QQ`).

기각한 대안:

- 막지 않는다: 값이 조용히 빠져 원인을 찾기 어렵다.
- 그래프 경고만 띄운다: 저장은 되므로 경고를 지나치면 같은 문제가 남는다.
- 편집기에서만 막는다: API 저장과 가져오기로 들어온다.

이미 저장된 매핑은 다음 저장에서 거부한다. 실행은 그 항목을 빼므로 동작이 바뀌지 않는다. 기각한 대안:

- 매핑이 바뀐 노드만 거부한다: 저장할 때마다 저장된 노드와 비교해야 하고, 손대지 않은 매핑은 계속 말없이 빠진다.
- 데이터 이전으로 지운다: 작성자 모르게 설정이 바뀌고, 버전 스냅샷과 내보낸 파일에는 그대로 남는다.
