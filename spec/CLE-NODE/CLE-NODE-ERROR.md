---
id: "CLE-NODE-ERROR"
title: "노드 에러 처리 정책"
type: "convention"
version: 29
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE"
ancestors: ["CLE-VISION", "CLE-NODE"]
area: "CLE-NODE"
content_hash: "ccfda6a010ec890e574aa5274d58ebe2e8da59f75e7a9042819b7ba2955905c1"
read_as: "approved_fallback"
task: "CLE-T-4EGBWV"
source_paths: ["spec/5-system/3-error-handling.md"]
mirror_sha256: "01b383c38836035cc766e73c924e3d0038748e68e9bec32e86a5f8e2c79c2b71"
etag: "sha256-1ab6d68b4fb38989b7adc28a105b69d95573daeb173d366933c00e61e41cbb03"
---
> 구현 상태: 부분 구현(재시도 간격 상한·워크플로우 수준 자동 재시도는 미구현) · 원문: `spec/5-system/3-error-handling.md` (§3, §4) · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

이 문서는 노드가 실패했을 때 엔진이 어떻게 동작하는지 정한다. 노드마다 고르는 에러 처리 정책(Error Handling, `config.errorHandling.policy`) 다섯 가지의 실행 동작, 에러 포트로 보내는 조건과 출력 형태([하위 문서](CLE-NODE-ERROR-PORT.md)), 노드 재시도(`retryConfig`) 설정, 그리고 워크플로우 수준 자동 재시도를 다룬다.

설정 이름이 비슷한 두 층을 구분한다.

| 설정 | 키 | 쓰는 노드 | 다루는 것 |
| --- | --- | --- | --- |
| 에러 처리 정책 | `config.errorHandling = { policy, retryConfig?, defaultOutput? }` | 모든 노드 | 노드 자체가 실패했을 때의 동작. 이 문서가 정한다. |
| 항목 에러 정책(item error policy) | `config.errorPolicy` | ForEach·Map(`stop`, `skip`, `continue`), Parallel(`stop`, `continue`, `cancel-others-on-fail`) | 반복 항목이나 병렬 분기 하나가 실패했을 때의 동작. [Logic 노드 공통](../CLE-NODE-LOGIC/CLE-NODE-LOGIC-COMMON.md)이 정한다. |

두 설정은 서로 다른 층이다. 한 노드에서 두 키를 같은 뜻으로 섞어 쓰지 않는다. ForEach·Map·Parallel 에는 두 키가 함께 있을 수 있다. Logic 노드도 다른 노드처럼 에러 처리 정책 다섯 가지를 모두 쓸 수 있다([Logic 노드 공통](../CLE-NODE-LOGIC/CLE-NODE-LOGIC-COMMON.md#항목-에러-정책)). 두 키가 함께 있는 노드의 동작은 다음과 같다.

1. ForEach·Map·Parallel 노드의 `config.errorHandling` 은 그 노드의 핸들러 호출이 실패할 때 적용한다.
2. 본문 노드나 병렬 분기 안의 노드가 실패하면 그 노드 자신의 `config.errorHandling` 을 먼저 적용한다.
3. 그 결과 반복 항목이나 병렬 분기 하나가 실패하면 ForEach·Map·Parallel 노드의 `config.errorPolicy` 를 적용한다.
4. 반복 회차나 병렬 분기를 실행하는 단계에서 ForEach·Map·Parallel 노드 자신이 실패해도 그 노드의 `config.errorHandling` 은 적용하지 않는다. `config.errorPolicy` 가 `stop` 이라 노드가 실패한 경우와 메시지가 `CONTAINER_MISSING_EMIT: ` 나 `CONTAINER_MULTIPLE_EMIT: ` 로 시작하는 에러로 실패한 경우가 여기에 든다.
5. Parallel 은 `config.errorPolicy` 가 비었을 때만 `config.errorHandling.policy` 를 읽어 항목 에러 정책 값으로 바꿔 쓴다. 대응 규칙은 [Parallel 노드](../CLE-NODE-LOGIC/CLE-NODE-PARALLEL.md)가 정한다. 이 예외를 둔 이유는 [두 키가 함께 있는 이유](#두-키가-함께-있는-이유)에 있다.

레거시 평면 키 `config.errorPolicy` 의 단축값(`stop`, `skip`, `default_output`, `retry`, `error_port`)은 ForEach·Map·Parallel 이 아닌 노드에서만 에러 처리 정책으로 옮긴다. 설정 패널은 `config.errorHandling.policy` 가 없는 노드를 불러올 때 이 값을 대응하는 `policy`(`stop_workflow`, `skip_node`, `use_default_output`, `retry`, `route_to_error_port`)로 읽고 저장할 때 `config.errorPolicy` 를 지운다. ForEach·Map·Parallel 에서는 이 키가 현행 항목 에러 정책이라 옮기지도 지우지도 않는다. 근거는 [레거시 평면 키 이전 범위를 좁힌 이유](#레거시-평면-키-이전-범위를-좁힌-이유)에 있다.

이 문서가 다루지 않는 것은 다음과 같다.

- 설정 패널의 정책 선택 화면, 기본 출력 입력 UI, 저장 형태: [노드 포트와 설정 패널](../CLE-WF/CLE-WF-NODEPANEL.md)
- 노드 출력 안의 `output.error` 표준 형태, 사전 검증 에러와 런타임 에러의 분류, 고정 에러 포트가 있는 노드 목록: [노드 출력 규약 Principle 3](CLE-NODE-OUTPUT.md#principle-3-에러-계약)
- 에러 코드 전체 카탈로그와 명명 규칙: [에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md)
- 노드 실행 실패를 REST 로 감싸는 실행 에러 응답 형식: [에러 응답과 클라이언트 처리](../CLE-API/CLE-API-ERROR.md)
- 엔진이 핸들러를 부르고 재시도하는 구현 계약: [노드 핸들러 계약](../CLE-EXEC/CLE-EXEC-HANDLER.md)
- 노드 취소(`AbortError`, `ExecutionCancelledError`)의 기록과 전파: [노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md)

하위 문서: [노드 에러 처리 — 에러 포트로 라우팅](CLE-NODE-ERROR-PORT.md) (에러 포트 라우팅 규칙과 그 Rationale).

## 규칙

### 1. 에러 처리 정책 다섯 가지

노드 설정에서 다섯 정책 가운데 하나를 고른다. 화면 라벨은 "오류 처리" 다. 값은 `stop_workflow`(기본) · `skip_node` · `use_default_output` · `retry` · `route_to_error_port` 다. 값마다의 화면 라벨과 본문 표기는 용어 사전의 [에러 처리 정책](../CLE-GLOSSARY-STATUS.md#에러-처리-정책-configerrorhandlingpolicy) 표가 정한다.

노드에서 에러가 나면 엔진은 정책에 따라 다르게 진행한다.

```mermaid
flowchart TD
    A[노드 에러 발생] --> B{에러 처리 정책}
    B -->|워크플로우 중단| C[실행 실패로 끝남]
    B -->|노드 건너뛰기| D[노드 실행 건너뜀, 출력 없음]
    B -->|기본 출력 사용| E[노드 실행 완료, 출력은 기본 출력]
    B -->|노드 재시도| F{재시도 남음?}
    F -->|예| G[간격을 두고 다시 실행]
    F -->|아니오| C
    B -->|에러 포트로 라우팅| H{에러 포트에 연결선?}
    H -->|있음| I[에러 데이터를 에러 포트로 전달]
    H -->|없음| C
    D --> J[다음 노드 실행]
    E --> J
    I --> J
```

1. 워크플로우 중단(`stop_workflow`)이 기본이다.
   - 실행 상태(`Execution.status`)를 `failed` 로 바꾼다.
   - 에러가 난 노드를 캔버스에 강조한다.
   - 뒤의 노드는 실행하지 않는다.
2. 노드 건너뛰기(`skip_node`)
   - 노드 실행 상태(`NodeExecution.status`)를 `skipped` 로 둔다.
   - 에러 정보는 `NodeExecution.error = { message: "..." }` 에 남긴다.
   - 엔진은 이 노드의 출력을 실행 캐시에 쓰지 않는다. 다음 노드는 이 노드에서 오는 입력이 빈 값(`undefined`)인 채로 실행한다.
   - 같은 노드가 이 실행에서 앞서 쓴 출력도 실행 캐시에서 지운다. 반복의 다음 회차나 되돌아가는 연결선으로 다시 실행한 노드를 건너뛰어도 다음 노드는 빈 값을 받는다. 서버를 다시 시작해 실행을 되살릴 때([되살리는 자료](../CLE-EXEC/CLE-EXEC-RECOVERY-RESTORE.md#되살리는-자료))와 뒤에 [단일 노드 실행](../CLE-EXEC/CLE-EXEC-RUN-START.md#단일-노드-실행)이 이 실행을 직전 실행으로 골라 출력을 가져올 때도 같다.
   - 고른 포트가 없으므로 `error` 를 뺀 출력 연결선이 모두 활성화된다.
   - [Parallel 노드](../CLE-NODE-LOGIC/CLE-NODE-PARALLEL.md#병렬-분기의-노드-집합과-위상-순서) 의 병렬 분기 안에서 건너뛴 노드는 출력을 쓰지 않으므로 그 병렬 분기의 결과 노드 후보가 아니다(REQ-PARALLEL-030).
3. 기본 출력 사용(`use_default_output`)
   - 노드 실행 상태를 `completed` 로 둔다. 경고를 함께 남긴다.
   - 출력은 미리 설정한 기본 출력(`config.errorHandling.defaultOutput`)이다. 다음 노드는 이 값으로 실행한다.
   - 기본 출력을 비워 두면 `null` 을 낸다(`defaultOutput ?? null`). 기본 출력 입력 UI, 원래 에러 기록, 캔버스 경고 표시는 [노드 포트와 설정 패널](../CLE-WF/CLE-WF-NODEPANEL.md)이 정한다.
   - 기본 출력이 어떤 모양이어도 노드는 입력을 기다리지 않고 포트를 고르지 않는다([노드 핸들러 계약](../CLE-EXEC/CLE-EXEC-HANDLER.md#포트-선택)). 그래서 `error` 를 뺀 출력 연결선이 모두 활성화된다.
4. 노드 재시도(`retry`)
   - `maxRetries`, `retryInterval` 에 따라 다시 실행한다. 설정 값은 [3. 노드 재시도 설정](#3-노드-재시도-설정)에 있다.
   - 모든 재시도가 실패하면 워크플로우 중단으로 끝난다.
5. 에러 포트로 라우팅(`route_to_error_port`)
   - 에러 데이터를 `error` 포트로 보낸다. 연결된 다음 노드가 에러 데이터를 입력으로 받아 실행한다.
   - `error` 포트에 연결선이 없으면 워크플로우 중단으로 대신 처리한다.
   - 자세한 규칙은 [2. 에러 포트로 라우팅](CLE-NODE-ERROR-PORT.md#2-에러-포트로-라우팅)에 있다.

노드 취소에는 에러 처리 정책을 적용하지 않는다. 엔진은 `AbortError` 와 `ExecutionCancelledError` 를 실패로 보지 않는다. 노드 실행 상태를 `cancelled` 로 기록하고 에러를 다시 던진다(`execution-engine.service.ts` 의 `executeNode`). 노드 재시도도 이 두 에러는 다시 실행하지 않는다. 취소 흐름은 [노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md)가 정한다.

안전 종료가 유예 시간 안에 끝내지 못한 노드에도 에러 처리 정책을 적용하지 않는다. 노드 실행과 실행을 `failed` + `SERVER_INTERRUPTED` 로 표시한다([안전 종료](../CLE-EXEC/CLE-EXEC-RECOVERY-SHUTDOWN.md#안전-종료)).

핸들러가 런타임 실패를 throw 하지 않고 `port: 'error'` 출력으로 돌려주면 엔진은 그 실패에 에러 처리 정책을 적용하지 않는다. 노드 재시도도 하지 않는다. 핸들러의 실패 가운데 throw 한 것에만 정책을 건다(`executeNode`). 그 출력이 어디로 가는지는 [2. 에러 포트로 라우팅](CLE-NODE-ERROR-PORT.md#2-에러-포트로-라우팅) 규칙을 따른다.

컨테이너 본문·병렬 분기에서 부른 서브 워크플로우의 입력 대기를 막을 때도 노드 재시도 없이 정책을 적용한다([본문 제약](../CLE-EXEC/CLE-EXEC-CONTAINER.md#본문-제약)). 본문·병렬 분기에 바로 놓인 노드는 제외한다. 결과를 기다리는 자식 실행은 [그쪽 규칙](../CLE-EXEC/CLE-EXEC-AWAIT.md#입력-대기를-허용하지-않는다)을 따른다.

### 2. 에러 포트로 라우팅

고정 · 동적 에러 포트, `port: 'error'` 출력과 throw 한 실패의 라우팅 규칙, 노드 카테고리별 대표 에러 코드는 [노드 에러 처리 — 에러 포트로 라우팅](CLE-NODE-ERROR-PORT.md#2-에러-포트로-라우팅) 이 정한다. `error` 포트에 연결선이 없으면 워크플로우 중단으로 대신 처리하며 재개 턴에는 예외가 있다.

### 3. 노드 재시도 설정

| 필드 | 타입 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `maxRetries` | Integer | 3 | 최대 재시도 횟수 |
| `retryInterval` | Integer | 1000 | 재시도 간격(ms) |
| `backoffMultiplier` | Float | 2.0 | 지수 백오프 배수 |
| `maxInterval` | Integer | 30000 | 최대 재시도 간격(ms). 미구현(아래 5번) |

1. 설정은 `config.errorHandling.retryConfig.*` 에 저장한다.
2. 기본 정책은 워크플로우 중단이다. 노드 재시도는 사용자가 정책으로 고를 때만 적용한다.
3. 노드 카테고리별 기본 재시도는 두지 않는다. 모든 노드가 같은 `maxRetries` 기본값 3 을 쓴다(`error-policy.handler.ts`). Logic 노드의 재시도도 막지 않는다. 이유는 [Rationale](#rationale) 에 있다.
4. 재시도 간격은 `interval = retryInterval × backoffMultiplier^attempt` 로 계산한다. 현재 구현은 상한 없이 늘어난다. `error-policy.handler.ts` 와 `execution-engine.service.ts` 의 재시도 경로가 모두 그렇다.
5. `maxInterval` 로 간격을 자르는 것(`min(..., maxInterval)`)은 계획이다(미구현). 현재 `RetryConfig`(`execution-engine/error/error-policy.handler.ts`)에는 이 필드가 없다.

### 4. 워크플로우 수준 자동 재시도

트리거나 스케줄로 자동 실행한 워크플로우가 실패하면 워크플로우 전체를 다시 실행한다.

| 항목 | 설명 |
| --- | --- |
| 적용 대상 | 트리거·스케줄로 시작한 자동 실행만. 수동 실행은 제외한다. |
| 재시도 횟수 | 워크플로우 설정에서 정한다. 기본 0, 최대 5. |
| 재시도 간격 | 고정 또는 지수 백오프 |
| 재시도 대상 에러 | 시스템 에러, 통합 에러, 타임아웃만 재시도한다. 유효성 에러는 재시도하지 않는다. |

이 기능의 구현 여부는 확인이 필요하다. [미결 사항](#미결-사항) 참조.

## 미결 사항

- **워크플로우 수준 자동 재시도의 구현 상태**: 4절은 트리거·스케줄 자동 실행에 워크플로우 설정 재시도(기본 0, 최대 5)를 약속하고 [비기능 요구사항](../CLE-PLAT/CLE-PLAT-NFR.md)은 자동 재시도 요구를 구현 완료로 표시한다. 그러나 워크플로우 설정(`Workflow.settings`)에는 재시도 키가 없고([워크플로우 데이터와 저장 흐름](../CLE-WF/CLE-WF-DATA.md)) 시작 큐(`execution-run`)는 `attempts:1` 로 애플리케이션 재시도를 하지 않는다([큐 워커와 동시 실행 제한](../CLE-EXEC/CLE-EXEC-WORKER.md)). 코드에서 구현을 찾지 못했다. 결정 필요: 4절을 미구현으로 표시하고 비기능 요구사항을 노드 재시도 기준으로 다시 쓸지, 기능을 구현할지.

## 구현 위치

- `codebase/backend/src/modules/execution-engine/error/error-policy.handler.ts`: 에러 처리 정책과 재시도
- `codebase/backend/src/nodes/core/error-codes.ts`: `ErrorCode` enum
- `codebase/backend/src/modules/execution-engine/execution-engine.service.ts`: 재시도 경로, 노드 핸들러 호출 실패에 에러 처리 정책 적용(`executeNode`), 에러 포트로 보낸 노드의 마감(`finalizeErrorPortNode`)
- `codebase/backend/src/modules/execution-engine/graph/graph-traversal.service.ts`: 고른 포트가 없는 출력에서 `error` 연결선을 막는 규칙(`isPortFiltered`)
- `codebase/frontend/src/lib/node-definitions/resolve-dynamic-ports.ts`: 동적 에러 포트를 출력 포트 목록에 더한다
- `codebase/frontend/src/components/editor/settings-panel/node-settings-panel.tsx`: 에러 처리 정책 저장과 레거시 평면 키 이전(`LEGACY_POLICY_MAP`, 이전에서 뺄 노드 유형 `ITEM_ERROR_POLICY_NODE_TYPES`), 정책을 바꿀 때 동적 에러 포트 연결선 정리

코드 식별자 `*ErrorPolicy*` 는 두 계열이다. `error-policy.handler.ts` 의 `ErrorPolicy` · `ErrorPolicyConfig` · `ErrorPolicyHandler` 는 에러 처리 정책(`config.errorHandling`)이다. `execution-engine/` 아래의 `ContainerErrorPolicy` · `ForEachErrorPolicy` · `ParallelErrorPolicy` 와 설정 키 `config.errorPolicy` 는 항목 에러 정책이다.

## Rationale

### 설정 이름을 "에러 처리 정책" 과 "항목 에러 정책" 으로 나눈 이유

컨테이너와 Parallel 에는 이미 `config.errorPolicy` 라는 항목 단위 정책이 있다. 노드 전체에 거는 정책을 사용자 가이드 용어집처럼 "에러 정책" 으로 부르면 이 키와 이름이 부딪힌다. 그래서 노드 정책은 "에러 처리 정책", 컨테이너 정책은 "항목 에러 정책" 으로 부른다. 결정 경위는 [용어 사전](../CLE-GLOSSARY.md)의 Rationale 에 있다.

### 두 키가 함께 있는 이유

`config.errorHandling` 은 노드 핸들러 호출의 실패를, `config.errorPolicy` 는 반복 회차나 병렬 분기를 실행하는 단계의 실패를 다룬다. 한 노드의 한 실패에 두 키가 함께 걸리지 않으므로 ForEach·Map·Parallel 에 두 키를 함께 둔다.

Parallel 이 `config.errorPolicy` 가 비었을 때 `config.errorHandling.policy` 를 읽는 규칙([Parallel 노드](../CLE-NODE-LOGIC/CLE-NODE-PARALLEL.md)의 REQ-PARALLEL-016)은 이 구분의 예외다. 예전 설정과 호환하려고 남긴 규칙이다.

### 레거시 평면 키 이전 범위를 좁힌 이유

`config.errorPolicy` 는 [Logic 노드 공통](../CLE-NODE-LOGIC/CLE-NODE-LOGIC-COMMON.md)과 ForEach·Map·Parallel 문서에서 현행 항목 에러 정책이었다. 그런데 설정 패널(`node-settings-panel.tsx`)은 이 키를 노드 유형을 가리지 않고 레거시 평면 키로 옮겨서 세 노드에서 고른 항목 에러 정책이 저장할 때 사라졌다.

2026-10-10 에 레거시 키 이전과 삭제를 ForEach·Map·Parallel 이 아닌 노드로 한정하기로 정했다(NERV Task `CLE-T-V0JAG1`). 이 안은 설정 패널 한 곳만 고치면 되고 저장된 워크플로우와 승인된 문서의 키 이름은 그대로 둔다.

기각한 대안은 항목 에러 정책 키를 `itemErrorPolicy` 같은 새 이름으로 바꾸고 저장된 워크플로우를 마이그레이션하는 안이다. 기각한 이유는 두 가지다.

- 승인된 문서 여러 개가 쓰는 키를 바꿔야 한다. [ForEach 노드](../CLE-NODE-LOGIC/CLE-NODE-FOREACH.md), [Map 노드](../CLE-NODE-LOGIC/CLE-NODE-MAP.md), [Parallel 노드](../CLE-NODE-LOGIC/CLE-NODE-PARALLEL.md), [컨테이너 실행](../CLE-EXEC/CLE-EXEC-CONTAINER.md), [노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md), [용어 사전](../CLE-GLOSSARY.md)이 이 키를 쓴다.
- 저장된 워크플로우의 노드 설정을 옮기는 데이터 마이그레이션이 필요하다.

### 노드 카테고리별 기본 재시도를 두지 않는다

결정일: 2026-10-24

모든 노드의 기본 정책은 워크플로우 중단이고 재시도는 사용자가 고를 때만 `maxRetries` 기본값 3 으로 적용한다. 현재 구현이 그렇게 동작해서 그대로 계약으로 정했다(NERV Task `CLE-T-3HJ8MM`). 엔진 원문의 카테고리별 기본 재시도 표와 옮기지 않은 이유는 [노드 핸들러 계약](../CLE-EXEC/CLE-EXEC-HANDLER.md#노드-카테고리별-기본-재시도-표를-옮기지-않는다) 에 있다.

기각한 대안은 Logic 노드에서 재시도를 막는 안이다. Logic 노드도 다섯 정책을 모두 고를 수 있게 둔 결정([Logic 노드 공통](../CLE-NODE-LOGIC/CLE-NODE-LOGIC-COMMON.md#rationale))과 맞지 않고 설정 패널과 엔진에 카테고리 검사를 새로 넣어야 한다.

### `error` 포트로 돌려준 실패에 정책을 걸지 않는다

결정일: 2026-11-01

핸들러의 실패 가운데 throw 한 것에만 에러 처리 정책을 건다. AI 에이전트 단일 턴의 LLM 호출 실패를 `error` 포트로 옮기면서(NERV Task `CLE-T-ZHBMAC`) 이 규칙이 사용자에게 보이게 돼 문서에 적었다.

기존 워크플로우에는 영향이 있다. AI 에이전트 단일 턴에 `retry` · `skip_node` · `use_default_output` 을 걸어 둔 워크플로우는 LLM 호출이 실패해도 그 정책이 걸리지 않는다. `error` 연결선이 없으면 엔진은 `ERROR_PORT_FALLBACK` 을 남기고 워크플로우 중단으로 처리한다. 같은 처리가 필요하면 `error` 포트에 에이전트를 다시 실행하거나 기본값을 내는 분기를 잇는다.

기각한 대안은 두 가지다.

- 엔진이 `error` 포트 출력에도 `retry` 정책을 적용하는 안. [정보 추출기 노드](../CLE-NODE-AI/CLE-NODE-EXTRACTOR.md)와 [텍스트 분류기 노드](../CLE-NODE-AI/CLE-NODE-CLASSIFIER.md)처럼 이미 `error` 포트를 쓰는 노드의 동작까지 바뀐다. 작성자가 `error` 연결선으로 고른 처리와 엔진 재시도가 겹친다.
- `error` 포트를 쓰는 노드에서 정책 선택 UI 를 막는 안. 결정할 때 AI 에이전트에는 단일 턴의 노드 LLM 설정(`llmConfigId`) 조회 실패처럼 throw 로 끝나는 경로가 남아 있었다. 이 실패도 2027-01-01 부터 `error` 포트로 간다([결정](../CLE-NODE-AI/CLE-NODE-AGENT-ERROR.md#노드-llm-설정-조회-실패도-error-포트로-보낸다)).

### 노드 건너뛰기는 출력을 쓰지 않는다

결정일: 2026-11-06

이 문서는 노드 건너뛰기(`skip_node`)의 출력을 `null` 로 적었지만 엔진은 건너뛴 노드의 출력을 실행 캐시에 쓰지 않는다. 그래서 문서를 엔진 동작에 맞췄다(NERV Task `CLE-T-HW2GKD`). 다음 노드가 받는 값은 `null` 이 아니라 빈 값(`undefined`)이다. 활성화되는 연결선은 [에러 포트 문서의 결정](CLE-NODE-ERROR-PORT.md#고른-포트가-없는-출력은-error-연결선을-열지-않는다)을 따른다.

기각한 대안은 엔진이 `null` 을 쓰게 바꾸는 안이다. 출력을 쓰면 Parallel 결과 노드 판정(REQ-PARALLEL-030)이 건너뛴 노드를 후보로 보게 되고 실행 캐시를 읽는 다른 규칙도 함께 바뀐다.

**기존 워크플로우 영향**: 엔진 동작은 바꾸지 않았으므로 실행 결과는 그대로다. 건너뛴 노드의 출력을 `null` 과 엄격하게 비교하던 표현식은 처음부터 빈 값을 받아 왔으므로 빈 값도 함께 검사하도록 고쳐야 한다.

### 건너뛴 노드는 앞서 남긴 출력도 지운다

결정일: 2027-01-02

같은 노드를 한 실행에서 여러 번 실행하면 앞 실행의 출력이 실행 캐시에 남아 있었다. 그 노드를 이번에 건너뛰면 다음 노드가 지난 회차의 값을 이번 값으로 알고 계속 진행했다. 에러가 난 회차에 다른 회차의 값으로 메일을 보내거나 저장할 수 있으므로 앞 출력을 지우기로 했다.

- 기각한 대안은 앞 출력을 그대로 두는 안이다. 마지막으로 성공한 값을 이어 쓰고 싶으면 그 값을 변수에 담으면 된다. 반대로 지난 회차의 값인지는 다음 노드에서 알아낼 방법이 없다.
- 지우는 것은 노드 건너뛰기뿐이다. 비활성 노드와 이번 회차에 타지 않은 갈래의 노드는 지우지 않는다. 실행하지 않은 노드라서 `$node["…"]` 로 읽으면 마지막으로 실행한 결과가 나오는 것이 맞다.

**기존 워크플로우 영향**: 반복이나 되돌아가는 연결선으로 다시 실행한 노드를 건너뛸 때 지난 실행의 출력을 받던 워크플로우는 이제 빈 값을 받는다. `$node["…"]` 로 그 노드를 읽던 표현식과 그 노드가 마지막 노드인 서브 워크플로우의 반환값도 마찬가지다.

### throw 한 실패의 `error.code` 를 반복 결과와 같은 규칙으로 고른다

결정일: 2026-11-13

**결정**: 핸들러가 throw 한 실패에 `route_to_error_port` 가 걸릴 때 `output.error.code` 를 [Logic 노드 공통](../CLE-NODE-LOGIC/CLE-NODE-LOGIC-COMMON.md#반복-결과-출력-구조) 4번 규칙(`resolveIterationErrorCode`)으로 고른다. 카탈로그 코드는 그대로 내고 그 밖은 `UNKNOWN_ERROR` 다. 사람이 정했다(NERV 질문 `01a1d2f4-3808-72c5-b859-5a6c7b295c9d`, NERV Task `CLE-T-KXARNK`).

**근거**: 전에는 던진 Error 의 `name` 을 그대로 실었다. 값은 대부분 `Error` · `TypeError` 같은 클래스 이름이었고 Error 가 아닌 값을 던져도 `Error` 였다. 이 값은 [에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md#규칙) 규칙 2(`UPPER_SNAKE_CASE`)와 규칙 8(발행하는 코드는 카탈로그에 둔다)을 따르지 않았다. ForEach · Map · Parallel 의 실패 회차도 같은 문제가 있어 2026-11-05 에 이 함수로 고쳤다(NERV Task `CLE-T-REC4X3`). 같은 실패가 반복 결과와 에러 포트에서 다른 코드를 내지 않도록 같은 함수를 쓴다. `UNKNOWN_ERROR` 는 이미 카탈로그 §6.6 에 있어서 새 코드는 만들지 않았다.

**기존 워크플로우 영향**: `$node["X"].output.error.code == "Error"` 처럼 옛 값으로 나누던 표현식은 `UNKNOWN_ERROR` 와 비교하도록 고쳐야 한다. 옛 값을 따로 남기는 장치는 두지 않았고 사용자 가이드에 바뀐 값과 비교법을 안내했다.

**기각한 대안** (2026-11-13 사용자 선택):

- 원래 클래스 이름을 `error.details.name` 에 함께 남긴다: 옛 분기를 옮기기는 쉽다. 하지만 [노드 출력 규약 3.2.1](CLE-NODE-OUTPUT.md#321-details-의-공통-표준-필드) 에 없는 공통 필드를 새로 만들어야 한다. 지금 이 값을 읽는 길은 표현식 하나뿐이라 그 비용이 얻는 값보다 크다고 봤다.
- 바꾸지 않고 `error.name` 을 예외로 둔다: 카탈로그 밖 값이 계속 나가고 반복 결과와 값이 갈린다.
- 카탈로그에 없는 실패에 이 정책 전용 새 코드를 쓴다: 카탈로그 등재를 먼저 해야 하고 같은 실패가 반복 결과(`UNKNOWN_ERROR`)와 다른 코드를 낸다. 질문에 예로 든 `NODE_EXECUTION_FAILED` 는 [에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md) §6.6 이 노드 출력에 더 이상 쓰지 않는다고 적은 옛 코드라 그대로 쓸 수도 없다.



