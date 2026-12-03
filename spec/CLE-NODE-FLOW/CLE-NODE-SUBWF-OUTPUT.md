---
id: "CLE-NODE-SUBWF-OUTPUT"
title: "워크플로우 호출 노드 — 출력 구조"
type: "design"
version: 1
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-SUBWF"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-FLOW", "CLE-NODE-SUBWF"]
area: "CLE-NODE-FLOW"
content_hash: "070673c80833e133844e895e5329379e8fbd61da11610eb06a90ce131543b0f6"
read_as: "approved_fallback"
task: "CLE-T-WZ77R2"
source_paths: []
mirror_sha256: "a5eb2587a74f3ba6505edd097a3df87a4cd694e53fd584cab3ec8a6a7c002517"
etag: "sha256-c50a8360393d0ce0f2a0702c8c302916267300b9040ce12669d417a113556e41"
---
## 개요

이 문서는 [워크플로우 호출 노드](CLE-NODE-SUBWF.md) 의 하위 문서로 호출 방식별 노드 출력(동기 호출 성공 · 비동기 호출 성공 · 런타임 에러)과 사전 검증 throw 를 정한다. 출력 필드 규칙은 [노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md) 이 정한다. 실행 로직과 에러 코드 표는 부모 문서에 있다.

## 출력 구조

[노드 출력 규약 Principle 11](../CLE-NODE/CLE-NODE-OUTPUT.md#principle-11-출력-예시-작성-규칙) 형식을 따른다. 호출 방식에 따라 `output` 형태가 다르므로 네 경우로 나눈다.

### 동기 호출 성공 (port `out`)

```json
{
  "config": {
    "workflowId": "wf_uuid_1234",
    "workflowName": "Data Processing Pipeline",
    "mode": "sync",
    "inputMapping": [
      { "paramName": "userId", "expression": "{{ $input.user.id }}" }
    ],
    "timeout": 300
  },
  "output": {
    "result": {
      "result": "success",
      "data": [1, 2, 3]
    }
  },
  "meta": {
    "durationMs": 0
  }
}
```

| 필드 | 타입 | 출처 | 설명 |
| --- | --- | --- | --- |
| `config.*` | [설정](CLE-NODE-SUBWF.md#설정) 필드 | 설정 에코 | `workflowId`(모든 실행에서 같다)·`workflowName?`(설정 요약·디버깅용)·`mode`(기본 `'sync'`)·`inputMapping`(`{{ }}` 템플릿 그대로)·`timeout` 원본 |
| `output.result` | 서브 워크플로우 출력 | 런타임, `executeInline` 반환값 | [최종 노드 출력](CLE-NODE-SUBWF.md#최종-노드-출력)을 한 겹 감싼다. 키 구조는 호출한 워크플로우에 달려 있고 `workflowNodeOutputSchema` 는 Tier 3 unknown 으로 표시한다. |
| `meta.durationMs` | number | 핸들러가 채움 | `executeInline` 호출 직전부터 반환까지의 실제 시간(ms) |
| `port` | 생략(= `'out'`) | 핸들러 반환 | 단일 성공 출력 |

표현식 접근 예: `$node["X"].output.result.data` → `[1, 2, 3]`, `$node["X"].output.result` → 최종 노드 출력 전체, `$node["X"].port` → `undefined`(= 기본 `'out'`).

최종 노드 출력에 `result` 키가 있으면 경로가 `output.result.result` 가 된다(위 예시는 `'success'`).

### 비동기 호출 성공 (port `out`)

```json
{
  "config": {
    "workflowId": "wf_uuid_1234",
    "workflowName": "Email Notification Flow",
    "mode": "async",
    "inputMapping": [],
    "timeout": 300
  },
  "output": {
    "executionId": "sub-exec-async-1",
    "workflowId": "wf_uuid_1234",
    "status": "started"
  },
  "status": "started"
}
```

| 필드 | 타입 | 출처 | 설명 |
| --- | --- | --- | --- |
| `config.*` | 동기 호출과 같음 | 설정 에코 | `mode: 'async'` |
| `output.executionId` | string | 런타임, `executeAsync` 반환값 | 이번 호출로 큐에 등록한 서브 실행의 추적 ID. 호출마다 다르고 `config.workflowId` 와 뜻이 다르다. |
| `output.workflowId` | string | 런타임 | 대상 워크플로우 정의 ID. 편의상 다시 싣고 늘 `config.workflowId` 와 같다. |
| `output.status` | `'started'` | 런타임 | 큐 등록 완료 |
| `status` | `'started'` | 핸들러 반환 | 큐 등록 완료를 최상위에도 알린다. 허용 여부는 [미결 사항](CLE-NODE-SUBWF.md#미결-사항) |
| `port` | 생략(= `'out'`) | 핸들러 반환 | 단일 성공 출력 |

비동기 호출은 `meta` 를 돌려주지 않는다. 표현식 접근 예: `$node["X"].status` → `"started"`.

### 런타임 에러 (port `error`)

`executeInline`·`executeAsync` 가 throw 한 모든 경우다(서브 워크플로우 안 노드 실패 · Parallel 깊이 위반, 시간 한도 초과, `Workflow not found`, 표현식 평가 에러, 큐 등록 실패 등). [실행 로직](CLE-NODE-SUBWF.md#실행-로직) 4번의 예외(park 신호 · 노드 취소 · 서버 쪽 중단 · 사용자 실행 중지)는 들어가지 않는다.

```json
{
  "config": {
    "workflowId": "wf_uuid_9999",
    "mode": "sync",
    "inputMapping": [],
    "timeout": 300
  },
  "output": {
    "error": {
      "code": "SUB_WORKFLOW_NOT_FOUND",
      "message": "Workflow not found: wf_uuid_9999",
      "details": {
        "workflowId": "wf_uuid_9999",
        "mode": "sync"
      }
    }
  },
  "port": "error"
}
```

| 필드 | 타입 | 출처 | 설명 |
| --- | --- | --- | --- |
| `config.*` | 동기 호출과 같음 | 설정 에코 | 에러일 때도 싣는다. |
| `output.error.code` | `ErrorCodeValue` | 핸들러 반환 | [에러 코드](CLE-NODE-SUBWF.md#에러-코드) 표 |
| `output.error.message` | string | 핸들러 반환 | `err.message` 원문(현지화하지 않음) |
| `output.error.details.workflowId` | string | 핸들러 반환 | 실패한 서브 워크플로우 정의 ID. 에러 맥락은 자유 스키마라 [Principle 1.1](../CLE-NODE/CLE-NODE-OUTPUT.md#principle-11-설정과-출력-값은-겹치지-않는다)의 겹침 금지 예외다. |
| `output.error.details.mode` | `'sync'` / `'async'` | 핸들러 반환 | 실패한 호출 방식 |
| `port` | `'error'` | 핸들러 반환 | 에러 분기 |

표현식 접근 예: `$node["X"].port === "error"` 로 에러 분기에 들어왔는지 판단한다.

### 사전 검증 throw (포트 라우팅 없음)

아래 조건이면 핸들러가 throw 하고 엔진이 노드 실행을 `failed` 로 표시한다. `output`·`port` 가 없어 다음 노드로 넘어가지 않는다.

| 조건 | 메시지 | 시점 |
| --- | --- | --- |
| `workflowId` 가 없거나 빈 문자열 | `Target workflow must be selected.` | 경고 규칙(캔버스 배지)과 `handler.validate` |
| `workflowId` 가 문자열이 아님 | `workflowId is required and must be a string` | `handler.validate` |
| `mode` 가 `sync`·`async` 밖 | `mode must be "sync" or "async"` | `handler.validate` |
| `timeout` 이 음수이거나 숫자가 아님 | `timeout must be a non-negative number (0 = no timeout)` | `validateConfig`(스키마) |
| `inputMapping` 이 배열이 아님 | `inputMapping must be an array` | `validateConfig` |
| `inputMapping[i].paramName` 이 없거나 문자열이 아니거나 빈 문자열 | `inputMapping[i].paramName is required and must be a string` | `validateConfig` |
| `context.recursionDepth >= 10` | `Maximum recursion depth exceeded (limit: 10)` | 실행 중 |
| 동기 호출에서 `context._executedNodes` 가 없음 | `Inline execution requires _executedNodes in context` | 실행 중(내부 불변식 방어) |

## Rationale

### 동기 호출 결과를 늘 한 겹 감싸는 이유

서브 워크플로우 출력의 키 구조는 워크플로우마다 다르다. 감싸기를 조건에 따라 바꾸면 표현식 경로가 워크플로우마다 달라진다. 그래서 늘 `output.result` 한 겹을 적용하고 `output.result.result` 같은 이중 중첩도 의도된 동작으로 둔다.

### 재귀 깊이 초과를 사전 검증 에러로 분류한 이유

실행 중에 발견되지만 사용자 입력으로 회복할 비즈니스 실패가 아니라 실행 환경의 불변식 위반이다. 그래서 에러 포트로 보내지 않고 throw 한다. throw 에는 에러 코드 없이 메시지만 싣는다. 2026-11-20 에 사람이 이 형태를 유지하기로 정했다. 카탈로그의 `RECURSION_DEPTH_EXCEEDED` 행은 2026-11-26 에 걷었다([에러 코드 카탈로그 — 워크플로우 실행](../CLE-API/CLE-API-ERRCODES-EXEC.md)).
