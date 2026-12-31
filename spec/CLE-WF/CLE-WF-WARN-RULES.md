---
id: "CLE-WF-WARN-RULES"
title: "그래프 경고 규칙 — 등록된 규칙"
type: "convention"
version: 1
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-WF-WARN"
ancestors: ["CLE-VISION", "CLE-WF", "CLE-WF-WARN"]
area: "CLE-WF"
content_hash: "c3da7635fe688d99c3a4cf9b9846f7393847c13be81e30b20743f2c249d70616"
read_as: "approved_fallback"
task: "CLE-T-VY0N5B"
source_paths: []
mirror_sha256: "2c6f8556c83b15ed99649976c4909102f84982c53440b0845ef67c22bb15a63c"
etag: "sha256-0321ebe39146b0eb72d0dcbb0e78e04b2cde02f1ee0c7770e8ad6f039060575a"
---
## 개요

이 문서는 [그래프 경고 규칙](CLE-WF-WARN.md) 의 하위 문서로 등록된 그래프 경고 규칙과 `advisory` 노드 경고 규칙을 다룬다. 규칙의 타입과 평가 시점은 [부모 문서](CLE-WF-WARN.md#평가-시점과-3중-가드)가 정한다.

## 등록된 규칙

그래프 경고 규칙은 다음과 같다.

| 노드 | 규칙 id | 심각도 | 뜻 |
| --- | --- | --- | --- |
| Parallel | `parallel:nested-depth-exceeded` | `error` | 바깥 Parallel 의 병렬 분기 본문에 안쪽 Parallel 이 있고 그 분기 본문에 또 Parallel 이 있으면 깊이 3이라 거부한다. Background 의 `background` 연결선 뒤 본문은 병렬 분기 본문으로 세지 않는다. 그 본문의 Parallel 은 깊이 1 부터 검사한다([Parallel 노드 — 놓인 위치와 중첩 §저장 규칙과 실행 검사의 범위](../CLE-NODE-LOGIC/CLE-NODE-PARALLEL-NEST.md#저장-규칙과-실행-검사의-범위)). |
| Parallel | `parallel:nested-concurrency-cap` | `warning` | 바깥 유효 동시성 × 안쪽 유효 동시성이 32를 넘으면 경고한다. 실행 시 말없이 상한을 낮추는 조정이 안전망이다. 병렬 분기 본문의 범위는 위 규칙과 같아서 Background 본문의 Parallel 은 곱하지 않는다. |
| 그래프 수준 | `graph:unescapable-cycle` | `warning` | 빠져나갈 출구가 있는 노드가 하나도 없는 순환에 경고한다. 에디터는 경고만 하고 막지 않는다. 출구 판정, 경고를 붙이는 노드, 컨테이너 연결선 예외는 [연결선](CLE-WF-EDGE.md#순환은-경고만-하고-막지-않는다) 이 정한다. |
| AI 에이전트 노드(**백엔드 전용**, 예외 규칙) | `ai_agent:tool-payload-budget` | `warning`. `AI_AGENT_TOOL_BUDGET_STRICT_SAVE=true` 면 hard 예산이나 도구 개수 상한을 넘은 것을 `error` 로 올린다. | 노드의 도구 정의(스키마) payload 가 예산(`AI_AGENT_TOOL_PAYLOAD_SOFT_BYTES`, `_HARD_BYTES`)을 넘거나 도구 개수가 상한(`AI_AGENT_TOOL_COUNT_MAX`)을 넘는다. 통합 권한 범위를 비동기로 조회해야 해서 백엔드 전용으로 평가한다(가드 ② 생략, 실행 시 `TOOL_DEFINITION_PAYLOAD_EXCEEDED` 가 안전망). 저장 트랜잭션에서 심각도가 `error` 면 막는다. 기준은 [AI 에이전트 노드 — 도구와 조건](../CLE-NODE-AI/CLE-NODE-AGENT-TOOLS.md#도구-정의-크기-예산) 이다. |
| SOP 에이전트 노드 | `sop_agent:out-of-scope-not-connected` | `warning` | 범위 밖 문의 넘기기(`outOfScopePort`)를 켰는데 `out_of_scope` 포트에 연결선이 없다. 실행하면 설정을 끈 노드와 같다([근거](../CLE-NODE-AI/CLE-NODE-SOP-CARRY.md#연결하지-않은-out_of_scope-포트는-끈-것으로-본다)). |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:book-not-approved` | `warning` | 고른 절차집이 지워졌거나 승인 버전이 하나도 없다. 실행 시 노드가 첫 진입과 턴마다 같은 조건을 다시 보고 `SOP_BOOK_NOT_FOUND` · `SOP_BOOK_NOT_APPROVED` 로 `error` 포트에 간다. 기준은 [SOP 에이전트 노드 — 설정과 포트 「그래프 경고」](../CLE-NODE-AI/CLE-NODE-SOP-CONFIG.md#그래프-경고) 다. |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:connection-missing` | `warning` | 최신 승인 버전이 쓰는 서비스 유형에 연결이 없거나 그 통합이 지워졌다. 실행 시 `SOP_CONNECTION_MISSING` 이 안전망이다. |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:connection-permission` | `warning` | Cafe24 연결의 권한 범위에 최신 승인 버전이 바인딩한 operation 의 권한 범위가 없다. 실행 시 도구 실행기가 요청을 보내지 않고 `SOP_TOOL_SCOPE_MISSING` 으로 돌려준다. |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:member-source-mismatch` | `warning` | 최신 승인 버전에 소유자 확인이나 `$principal.userId` 를 쓰는 Cafe24 바인딩이 있는데 대상 웹채팅 트리거 가운데 회원 ID 출처(`memberSource`)가 없거나 노드의 Cafe24 연결과 다른 것이 있다. 실행 시 도구 실행기가 쇼핑몰 ID 를 다시 대조해 맞지 않으면 `SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH` 로 돌려준다. 기준은 [SOP 에이전트 노드 — 설정과 포트 「그래프 경고」](../CLE-NODE-AI/CLE-NODE-SOP-CONFIG.md#그래프-경고) 와 [SOP 도구 실행기 「회원 ID 출처 확인」](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인) 이다. |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:knowledge-base-missing` | `warning` | 최신 승인 버전이 지식 저장소에서 찾는데 노드가 저장소를 고르지 않았거나 그 저장소가 없다. 실행 시 검색 결과 없이 답한다. 기준은 [지식 저장소 「그래프 경고」](../CLE-NODE-AI/CLE-NODE-SOP-KB.md#그래프-경고)다. |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:workflow-missing` | `warning` | 최신 승인 버전의 워크플로우 바인딩이 쓰는 이름표에 고른 워크플로우가 없거나 지워졌다. 실행 시 `SOP_WORKFLOW_MISSING` 이 안전망이다. 기준은 [워크플로우 「그래프 경고」](../CLE-NODE-AI/CLE-NODE-SOP-WF.md#그래프-경고)이고 아래 두 규칙도 같다. |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:workflow-waits-input` | `warning` | 고른 워크플로우에 입력을 기다리는 노드가 있다. 실행 시 부르지 않는다. |
| SOP 에이전트 노드(**백엔드 전용**, 예외 규칙) | `sop_agent:workflow-params` | `warning` | 고른 워크플로우의 수동 트리거 파라미터와 바인딩의 이름이 맞지 않는다. 실행 시 부르지 않는다. |

심각도가 `advisory` 인 노드 경고 규칙은 다음과 같다. `blocking` 노드 경고 규칙은 노드가 많아 이 표에 적지 않고 각 노드 문서의 에러 절이 적는다.

| 노드 | 규칙 id | 심각도 | 뜻 |
| --- | --- | --- | --- |
| Merge | `merge:strategy-first-not-arrival-order` | `advisory` | `strategy` 가 `first` 면 먼저 도착한 입력이 아니라 ID 순으로 첫 선행 노드의 입력을 남긴다고 알린다([Merge 노드](../CLE-NODE-LOGIC/CLE-NODE-MERGE.md#요구사항)). |
| Merge | `merge:strategy-append-same-as-wait-all` | `advisory` | `strategy` 가 `append` 면 `wait_all` 과 결과가 같다고 알린다([Merge 노드](../CLE-NODE-LOGIC/CLE-NODE-MERGE.md#요구사항)). |

## 구현 위치

- `codebase/packages/graph-warning-rules/**`
- `codebase/backend/src/nodes/logic/parallel/parallel.schema.ts`
- `codebase/backend/src/modules/workflows/ai-agent-tool-budget-warning.evaluator.ts`
- `codebase/backend/src/modules/workflows/sop-agent-graph-warning.evaluator.ts`
- `codebase/backend/src/nodes/ai/ai-agent/tool-payload-save-warning.ts`
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-graph-warnings.ts`
- `codebase/backend/src/modules/workflows/sop-agent-graph-warning-facts.ts`

## Rationale

규칙을 평가하는 때와 경고를 표시하는 방식에 관한 결정은 부모 문서의 [Rationale](CLE-WF-WARN.md#rationale)에 있다.
