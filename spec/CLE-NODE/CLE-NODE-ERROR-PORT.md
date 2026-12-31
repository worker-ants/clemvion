---
id: "CLE-NODE-ERROR-PORT"
title: "노드 에러 처리 — 에러 포트로 라우팅"
type: "convention"
version: 1
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-ERROR"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-ERROR"]
area: "CLE-NODE"
content_hash: "4e28330f2798948f1d0f3a4e3e74b810a8278719986c3f3434171106f8ac066b"
read_as: "approved_fallback"
task: "CLE-T-VY0N5B"
source_paths: []
mirror_sha256: "899797108681a6402e4c0443081fadf651a3b860fcb7db33104c0e6df5788d9f"
etag: "sha256-d0e0ff8ec1bcc0b4b9ab0a6ab39b815be2fac1da4bf58dcb6cef2f95e0c6476c"
---
## 개요

이 문서는 [노드 에러 처리 정책](CLE-NODE-ERROR.md) 의 하위 문서다. 에러 포트의 종류와 라우팅 규칙 및 그 결정 근거를 다룬다.

## 2. 에러 포트로 라우팅

에러 포트는 두 가지다.

- 고정 에러 포트: 노드 정의에 원래 있는 `error` 포트. 어떤 노드에 있는지는 [노드 출력 규약 Principle 3](CLE-NODE-OUTPUT.md#principle-3-에러-계약)의 3.3 이 정한다.
- 동적 에러 포트: 고정 에러 포트가 없는 노드에서 에러 처리 정책을 "에러 포트로 라우팅" 으로 고를 때 생기는 `error` 포트. 고정 에러 포트가 있는 노드에는 생기지 않는다([노드 출력 규약](CLE-NODE-OUTPUT-FLOW.md#error-포트-id-를-한-노드에-하나만-둔다)). 노드 오른쪽 아래에 빨간 원으로 그린다. 정책을 다른 값으로 바꿔 저장하면 동적 에러 포트와 그 연결선이 사라진다([노드 포트와 설정 패널 「에러 처리 정책 설정」](../CLE-WF/CLE-WF-NODEPANEL.md#에러-처리-정책-설정)).

노드가 성공해서 포트를 고르지 않은 출력은 `error` 연결선을 열지 않는다. 엔진은 노드 출력에 고른 포트(`_selectedPort`)가 없거나 빈 배열이면 `error` 연결선만 막고 나머지 연결선은 연다(`graph-traversal.service.ts` 의 `isPortFiltered`). 이 규칙은 모든 노드와 정책에 같고 노드 건너뛰기 · 기본 출력 사용 노드에도 걸린다. 근거는 [고른 포트가 없는 출력은 `error` 연결선을 열지 않는다](#고른-포트가-없는-출력은-error-연결선을-열지-않는다) 에 있다.

노드 핸들러는 런타임 실패를 `port: 'error'` 출력으로 보낸다. `output.error`(`code`, `message`, `details`)의 형태는 [노드 출력 규약 3.2](CLE-NODE-OUTPUT.md#32-outputerror-표준-형태)가 정하고 `details` 의 공통 필드와 노드별 스키마는 [3.2.1](CLE-NODE-OUTPUT.md#321-details-의-공통-표준-필드) · [3.2.2](CLE-NODE-OUTPUT.md#322-details-의-노드별-선택-스키마)가 정한다.

동작 규칙은 다음과 같다. 규칙 2 ~ 4 의 예외는 규칙 7 에 있다.

1. 사전 검증 에러(설정 오류)는 이 형태로 감싸지 않는다. 그대로 throw 해서 실행 전체를 `failed` 로 바꾼다.
2. `error` 포트에 연결선이 있으면 `output.error` 를 포함한 `output` 전체를 그 연결선으로 보내고 다음 노드를 실행한다.
3. `error` 포트에 연결선이 없으면 `ERROR_PORT_FALLBACK` 에러를 로그에 남기고 워크플로우 중단으로 대신 처리한다.
4. 에러 포트로 보낸 노드의 노드 실행 상태는 `failed` 로 기록한다. 실행은 계속 진행한다.
5. 다음 노드는 `$node["X"].output.error?.code` 로 분기하거나 `$node["X"].port === 'error'` 로 판단한다.
6. 멀티턴 AI 노드가 `max_retries` 같은 사유로 에러 종료하면 `output.error` 와 `output.result` 가 함께 있을 수 있다. 에러 여부는 `output.error` 가 있는지로 판단하고 부분 수집한 결과는 `output.result` 에서 읽는다.
7. 입력 대기에서 재개된 멀티턴 AI 노드의 턴이 에러로 끝나 핸들러가 그 에러를 엔진의 턴 에러 처리에 넘기면 출력의 `port` 가 `error` 여도 규칙 2 ~ 4 를 적용하지 않는다. 엔진은 노드 실행과 실행을 `failed` 로 마감하고 다음 노드를 실행하지 않는다. 절차와 대상 노드, 동기 서브 워크플로우 안의 예외는 [재개 턴 에러 마감](../CLE-EXEC/CLE-EXEC-STATE-TURNFAIL.md#적용-범위)에 있다. 정보 추출기가 LLM 호출 실패 · 수집 재시도 초과를 에러 출력으로 돌려준 재개 턴은 대상이 아니다. 이 턴은 규칙 2 를 따르고 규칙 3 · 4 는 적용하지 않는다. 노드 실행은 `completed` 이고 연결선이 없어도 실행은 `failed` 가 되지 않는다. 첫 진입 턴의 에러는 규칙 2 ~ 4 를 그대로 따른다. 다만 [이어받은 메시지](../CLE-NODE-AI/CLE-NODE-SOP-CARRY.md#첫-턴)로 돌리는 첫 턴은 재개 턴 경로로 돌므로 이 규칙을 따른다.

핸들러가 실패를 throw 하고 이 정책이 걸리면 엔진이 출력을 만든다(`error-policy.handler.ts`). `output` 은 `{ error: { code, message } }` 이고 `details` 는 싣지 않는다. 엔진은 이 출력에 `error` 포트를 고르므로 위 규칙 2 · 3 · 4 가 `port: 'error'` 출력과 똑같이 걸린다.

- `message` 는 던진 Error 의 `message` 다. Error 가 아닌 값을 던지면 문자열로 바꾼 값이다.
- `code` 는 ForEach · Map · Parallel 이 실패한 회차의 `error.code` 를 고르는 규칙(`resolveIterationErrorCode`)과 같다([Logic 노드 공통](../CLE-NODE-LOGIC/CLE-NODE-LOGIC-COMMON.md#반복-결과-출력-구조) 4번). 던진 Error 가 백엔드가 직접 싣는 카탈로그 코드(예: `CAFE24_RATE_LIMITED` · `INTEGRATION_NOT_CONNECTED`)를 문자열 `code` 로 실으면 그 값이다. 그 밖은 `UNKNOWN_ERROR` 다.
- 취소(`AbortError` · `ExecutionCancelledError`)에는 정책을 적용하지 않으므로([1. 에러 처리 정책 다섯 가지](CLE-NODE-ERROR.md#1-에러-처리-정책-다섯-가지)) 이 출력이 생기지 않는다.
- `error` 연결선만 활성화한다. `out` 같은 다른 출력 포트의 연결선은 열리지 않는다.
- 노드 실행 기록에는 이 출력과 `error.code` · `error.message` 가 남고 노드 실패 이벤트(`NODE_FAILED`)도 낸다. 마감은 `port: 'error'` 출력과 같은 함수(`execution-engine.service.ts` 의 `finalizeErrorPortNode`)가 맡는다. 이렇게 맞춘 이유는 [throw 한 실패도 `error` 포트를 고른다](#throw-한-실패도-error-포트를-고른다) 에 있다.

`code` 를 이 규칙으로 고른 이유는 [throw 한 실패의 `error.code` 를 반복 결과와 같은 규칙으로 고른다](CLE-NODE-ERROR.md#throw-한-실패의-errorcode-를-반복-결과와-같은-규칙으로-고른다) 에 있다.

노드 카테고리별 대표 에러 코드는 아래와 같다. 전체 목록은 [에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md)에 있다.

| 노드 카테고리 | 코드 |
| --- | --- |
| HTTP | `HTTP_TRANSPORT_FAILED`, `HTTP_4XX`(따라가지 않은 3xx 포함), `HTTP_5XX`, `HTTP_BLOCKED`(사설망 차단. `integration` 인증의 리다이렉트 한도 초과도 포함). 조건은 [HTTP 요청 노드 출력 「런타임 에러」](../CLE-NODE-INT/CLE-NODE-HTTP-OUTPUT.md#런타임-에러-port-error)가 정한다. |
| Database | `DB_QUERY_FAILED`, `DB_CONNECTION_ERROR`, `DB_CONSTRAINT_VIOLATION`, `DB_PERMISSION_DENIED`, `DB_HOST_BLOCKED` |
| Email | `EMAIL_SEND_FAILED`, `EMAIL_HOST_BLOCKED`, `EMAIL_NO_RECIPIENTS` |
| LLM | `LLM_CALL_FAILED`, `LLM_RATE_LIMIT`, `LLM_RESPONSE_INVALID`, `MAX_COLLECTION_RETRIES_EXCEEDED` |
| Code | `CODE_EXECUTION_FAILED`, `CODE_TIMEOUT`, `CODE_MEMORY_LIMIT` |
| 서브 워크플로우 | `SUB_WORKFLOW_FAILED`, `SUB_WORKFLOW_NOT_FOUND`, `SUB_WORKFLOW_TIMEOUT`, `SUB_WORKFLOW_QUEUE_FAILED`, `WORKFLOW_FORBIDDEN_WORKSPACE`. 어떤 실패가 어떤 코드인지는 [워크플로우 호출 노드](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md)가 정한다. |

## 구현 위치

- `codebase/backend/src/modules/execution-engine/execution-engine.service.ts`: 재시도 경로, 노드 핸들러 호출 실패에 에러 처리 정책 적용(`executeNode`), 에러 포트로 보낸 노드의 마감(`finalizeErrorPortNode`)
- `codebase/backend/src/modules/execution-engine/graph/graph-traversal.service.ts`: 고른 포트가 없는 출력에서 `error` 연결선을 막는 규칙(`isPortFiltered`)
- `codebase/frontend/src/lib/node-definitions/resolve-dynamic-ports.ts`: 동적 에러 포트를 출력 포트 목록에 더한다

## Rationale

### 런타임 에러만 에러 포트로 보내는 이유

통합 노드의 사설망 차단과 자격 증명 해석 실패를 런타임 에러 포트로 보내기로 한 결정의 근거는 [노드 출력 규약](CLE-NODE-OUTPUT.md#rationale)에 있다. 사용자가 `error` 포트로 분기해 복구할 수 있게 하려는 결정이다.

### throw 한 실패도 `error` 포트를 고른다

결정일: 2026-11-14

**결정**: 핸들러가 throw 한 실패에 `route_to_error_port` 가 걸리면 엔진은 출력에 `error` 포트를 고르고 `port: 'error'` 출력과 같은 마감(`finalizeErrorPortNode`)을 쓴다. `error` 연결선만 활성화하고 연결선이 없으면 `ERROR_PORT_FALLBACK` 으로 중단한다. 노드 실행 기록에 출력과 `error.code` 를 남기고 `NODE_FAILED` 를 낸다. 사람이 정했다(NERV 질문 `01a1d82a-3276-741c-a192-1e10ec498e81`, NERV Task `CLE-T-0R8F99`).

**근거**: [1. 에러 처리 정책 다섯 가지](CLE-NODE-ERROR.md#1-에러-처리-정책-다섯-가지) 5번과 [Logic 노드 공통](../CLE-NODE-LOGIC/CLE-NODE-LOGIC-COMMON.md#항목-에러-정책) 규칙 5 는 연결선이 없으면 워크플로우를 중단한다고 적었다. 그런데 엔진은 throw 경로에서 포트를 고르지 않아 출력 연결선을 모두 열었다. 그래서 정상 경로의 다음 노드가 `{ error }` 를 입력으로 받아 실행됐고 고정 `error` 포트가 있는 노드는 정상 분기와 에러 분기가 함께 실행됐다. 같은 정책이 실패를 throw 했는지 `error` 포트로 돌려줬는지에 따라 다르게 동작하지 않도록 두 경로를 맞췄다.

**기존 워크플로우 영향**: 고정 `error` 포트가 있는 노드([노드 출력 규약 Principle 3](CLE-NODE-OUTPUT.md#principle-3-에러-계약)의 3.3)에 이 정책을 건 워크플로우는 이제 에러 분기만 실행한다. 고정 `error` 포트가 없는 노드에는 같은 날 동적 에러 포트가 생겨 에러 분기를 이을 수 있다(NERV Task `CLE-T-K0Y546`). 그 포트에 연결선을 잇지 않았으면 throw 한 실패에서 `ERROR_PORT_FALLBACK` 으로 중단한다. 전에는 다음 노드가 실행됐다. 노드 실행 기록에도 출력과 `error.code` 가 남는다. 바뀐 동작은 사용자 가이드(에러 처리)에 안내했다.

**기각한 대안** (2026-11-14 사용자 선택):

- 문서를 지금 동작에 맞춘다: 정상 분기와 에러 분기가 함께 실행되는 동작이 규칙으로 남는다.
- 고정 `error` 포트가 있는 노드만 고친다: 고정 포트가 없는 노드는 연결선이 없어도 다음 노드가 실행되는 동작이 남고 문서에 예외를 하나 더 적어야 한다.
- 동적 에러 포트를 구현할 때까지 미룬다: 그동안 고정 포트가 있는 노드에서 두 분기가 함께 실행된다.

### 고른 포트가 없는 출력은 `error` 연결선을 열지 않는다

결정일: 2026-11-14

**결정**: 엔진은 노드 출력에 고른 포트(`_selectedPort`)가 없거나 빈 배열이면 `error` 연결선만 막고 나머지 연결선은 연다(`graph-traversal.service.ts` 의 `isPortFiltered`). 모든 노드와 정책에 같은 규칙을 쓴다. 그래서 정상 성공한 노드, 노드 건너뛰기 노드, 기본 출력 사용 노드의 `error` 연결선은 열리지 않는다. 사람이 정했다(NERV 질문 `01a1da28-58f8-75d5-a951-bf90afb0a263` 의 (a), NERV Task `CLE-T-K0Y546`).

**근거**: 동적 에러 포트가 생기는 노드는 성공할 때 포트를 고르지 않는다. 엔진은 고른 포트가 없으면 출력 연결선을 모두 열었으므로 동적 에러 포트에 이은 에러 분기가 성공할 때도 실행됐다. 고정 `error` 포트가 있는 노드는 성공할 때 `success` 나 `out` 을 직접 골라서 이 문제가 없었다.

**기존 워크플로우 영향**: 노드 건너뛰기나 기본 출력 사용 정책을 건 노드에 `error` 연결선을 이어 둔 워크플로우는 그 연결선이 더는 열리지 않는다.

**기각한 대안** (2026-11-14 사용자 선택):

- (b) `route_to_error_port` 노드만 막는다: 정책을 바꾼 뒤에도 남은 `error` 연결선이 성공할 때 열리는 경로가 남는다.
- (c) 지금 동작을 둔다: 동적 에러 포트에 이은 노드가 성공할 때도 실행된다.

### 재개 턴의 에러는 에러 포트로 보내지 않는다

결정일: 2026-12-04

입력 대기에서 재개된 멀티턴 AI 노드의 턴이 에러로 끝나면 `port` 가 `error` 여도 규칙 2 ~ 4 로 라우팅하지 않고 노드 실행과 실행을 `failed` 로 마감한다(§2 규칙 7). `port: 'error'` 출력을 경로와 무관하게 같은 규칙으로 다룬다는 앞선 결정([throw 한 실패도 `error` 포트를 고른다](#throw-한-실패도-error-포트를-고른다) 등)의 예외이고 재개 턴과 이어받은 첫 턴에만 둔다.

- 입력 대기 중인 멀티턴 AI 턴의 에러는 실행을 `failed` 로 마감한다는 결정이 이미 있다([실행 상태 머신 — Rationale](../CLE-EXEC/CLE-EXEC-STATE.md#rationale) 의 `waiting_for_input → failed` 결정). 규칙 7 은 그 결정을 에러 포트 규칙 쪽에 적은 것이다.
- 마지막 턴 재시도는 실행이 `failed` 일 때만 받는다([재시도 전제와 재시도 턴 시작](../CLE-EXEC/CLE-EXEC-STATE-RETRY.md#재시도-전제와-재시도-턴-시작)). 에러 포트로 흐름을 이으면 실행이 `failed` 로 끝나지 않아 재시도할 수 없다.
- 기각: 재개 턴도 첫 진입 턴처럼 규칙 2 ~ 4 로 라우팅하는 안. 위 두 결정과 어긋난다.
- 기각: 첫 진입 턴까지 예외를 넓히는 안. 첫 진입 턴은 입력 대기 전이라 `waiting_for_input → failed` 결정이 걸리지 않는다. 다른 노드처럼 에러 포트로 흐름을 잇고, 그때는 실행이 `failed` 가 아니라 재시도하지 않는다.
- 2026-12-25 에 SOP 에이전트가 이어받은 메시지로 돌리는 첫 턴을 재개 턴과 같이 다루기로 했다(NERV Task `CLE-T-HBTKJ5`). 엔진이 재개 턴 경로로 돌리고 실패하면 마지막 턴 재시도를 받아야 해서다. 메시지를 이어받지 않은 첫 진입에는 지금처럼 규칙 2 ~ 4 를 적용한다.
