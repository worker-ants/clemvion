---
id: "CLE-NODE-SOP-WF"
title: "SOP 에이전트 노드 — 워크플로우"
type: "design"
version: 2
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-SOP"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI", "CLE-NODE-SOP"]
area: "CLE-NODE-AI"
content_hash: "065b589f10ded8127c94ab8950c77bd3830d7a6239eaa3f8a4adb138255fcf68"
read_as: "approved_fallback"
task: "CLE-T-H04HYM"
source_paths: []
mirror_sha256: "67b14ecac56679c8610e18622b7143ef1e31d843155efc96dee4abfcbfb41dc8"
etag: "sha256-5ab11fea6a58561a265c86807c1950d10d71a2289ea849b0ea4c2033fd077e11"
---
## 개요

이 문서는 [SOP 에이전트 노드](CLE-NODE-SOP.md)의 하위 문서다. 절차집의 워크플로우 바인딩이 부를 워크플로우를 노드에서 고르는 설정과 검증, 화면, 그래프 경고, 실행할 때의 확인을 정한다. 이 문서가 맡는 요구사항은 부모 문서의 「하위 문서」 절에 있다.

절차집의 도구 계약은 워크플로우의 이름표만 적는다([절차집 — 바인딩 「워크플로우」](../CLE-SOP/CLE-SOP-BOOK-SCHEMA-BINDING.md#워크플로우)). 노드는 최신 승인 버전에 나오는 이름표마다 실제 워크플로우를 하나씩 고른다. 부르는 법과 실패는 [워크플로우 바인딩](../CLE-SOP/CLE-SOP-TOOL-SERVICE-WF.md)이 정한다.

## 설정 필드

| 필드 | 타입 · 범위 | 필수 | 기본값 | 표현식 | 설명 |
| --- | --- | --- | --- | --- | --- |
| `workflows` | 이름표 → 워크플로우 ID(UUID) 또는 null | 아니요 | 없음 | 아니요 | 이름표마다 부를 워크플로우 |

- 필요한 이름표는 최신 승인 버전의 워크플로우 바인딩에 나오는 이름표 전부다. 두 계약이 같은 이름표를 쓰면 같은 워크플로우를 부른다.
- 승인 버전에 없는 이름표의 값은 저장하고 쓰지 않는다. 절차집을 바꾸거나 이름표를 고쳐도 지우지 않는다.
- 통합 연결(`connections`)과 따로 둔다. 워크플로우는 통합이 아니고 키도 서비스 유형이 아니라 절차집이 정한 이름표다.
- 노드는 값을 턴마다 다시 읽는다. 대화 도중에 워크플로우를 바꾸면 다음 턴부터 새 워크플로우를 부른다.

## 검증

- 저장할 때는 값의 모양만 본다. 키는 [이름표 형식](../CLE-SOP/CLE-SOP-BOOK-SCHEMA-BINDING.md#워크플로우)이고 값은 UUID 나 null 이다. 어긋나면 [저장 검증](CLE-NODE-SOP-CONFIG.md#저장-검증)대로 400 이다.
- 워크플로우가 이 워크스페이스에 있는지는 저장할 때 보지 않는다. 복제 · 가져오기 · 복원 때 비우지도 않는다. [통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조)의 위치 목록에 없다. 지식 저장소와 워크플로우 호출 노드의 `workflowId` 도 같다.
- 다른 워크스페이스의 워크플로우는 실행과 그래프 경고에서 없는 것으로 본다. 두 곳 모두 실행의 워크스페이스와 ID 를 함께 견주어 찾는다.

## 실행할 때의 확인

노드에 들어올 때와 턴을 시작할 때 [연결을 확인하는 자리](CLE-NODE-SOP-EXEC.md#첫-진입)에서 이름표도 함께 본다.

- 최신 승인 버전에 나오는 이름표에 워크플로우를 고르지 않았거나 이 워크스페이스에서 찾을 수 없으면 `error` 포트로 나간다. 코드는 `SOP_WORKFLOW_MISSING` 이고 `details` 는 `{ workflow, cause }` 다. `workflow` 는 이름표, `cause` 는 `not_set` 이나 `not_found` 다. `retryable` 은 거짓이다.
- 지워진 워크플로우와 다른 워크스페이스의 워크플로우는 둘 다 `not_found` 다.
- 연결과 이름표가 함께 빠졌으면 연결부터 알린다. 이름표가 여럿 빠졌으면 절차집에 먼저 나오는 것 하나만 알린다.
- 입력을 기다리는 노드가 있는지와 파라미터가 맞는지는 여기서 보지 않는다. 그 계약을 부를 때 도구 실행기가 본다. 그 계약을 쓰지 않는 절차는 이어 갈 수 있다.

## 그래프 경고

| 규칙 ID | 조건 | 심각도 | params |
| --- | --- | --- | --- |
| `sop_agent:workflow-missing` | 최신 승인 버전에 나오는 이름표에 워크플로우를 고르지 않았거나 이 워크스페이스에 없다 | `warning` | `workflow`(이름표) |
| `sop_agent:workflow-waits-input` | 고른 워크플로우에 [입력을 기다리는 노드](../CLE-EXEC/CLE-EXEC-AWAIT.md#입력을-기다리는-노드)가 있다 | `warning` | `workflow`(이름표) |
| `sop_agent:workflow-params` | 바인딩의 `params` 에 고른 워크플로우의 수동 트리거에 없는 파라미터가 있거나 필수 파라미터를 적지 않았다 | `warning` | `workflow`(이름표), `params`(파라미터 이름을 쉼표로 이은 글) |

- 백엔드 전용 규칙이다. 언제 판정하고 어디에 보이는지, 조회에 실패하면 어떻게 하는지는 [설정과 포트 「그래프 경고」](CLE-NODE-SOP-CONFIG.md#그래프-경고)와 같다.
- 이름표마다 하나씩 낸다. 이름표 하나에 첫째 경고가 있으면 나머지 둘은 보지 않는다.
- UUID 모양이 아닌 값은 조회하지 않고 없는 것으로 본다.
- 부르는 워크플로우를 고치거나 지울 때는 알리지 않는다. 이 노드가 있는 워크플로우를 열거나 저장할 때 다시 판정한다. 워크플로우 호출 노드와 같다.

| 규칙 ID | 원문(영문) | 한국어 문구 |
| --- | --- | --- |
| `sop_agent:workflow-missing` | `Choose a workflow for "{{workflow}}". If none is chosen or the chosen one was deleted, this node cannot start a conversation.` | 「{{workflow}}」에 연결할 워크플로우를 골라 주세요. 고르지 않았거나 지워졌으면 이 노드에서 대화를 시작할 수 없어요. |
| `sop_agent:workflow-waits-input` | `The workflow chosen for "{{workflow}}" waits for user input, so the agent cannot call it. Remove the nodes that wait for input.` | 「{{workflow}}」에 고른 워크플로우에 입력을 기다리는 노드가 있어서 부를 수 없어요. 그 노드를 빼 주세요. |
| `sop_agent:workflow-params` | `The parameters of the workflow chosen for "{{workflow}}" do not match the procedure book: {{params}}.` | 「{{workflow}}」에 고른 워크플로우의 파라미터가 절차집과 맞지 않아요: {{params}} |

## 설정 화면

최신 승인 버전에 워크플로우 바인딩이 있을 때만 「워크플로우」 묶음을 보인다. 자리는 「연결」과 「지식 저장소」 묶음 아래다. 이름표 목록은 절차집 응답의 `latestVersion.workflowLabels` 로 안다([API](../CLE-SOP/CLE-SOP-BOOK-UI-API.md#응답)).

- 이름표마다 선택 칸을 하나 둔다. 칸 이름은 이름표다. 이 워크스페이스의 워크플로우 가운데 하나를 고르고 비울 수 있다.
- 묶음 아래에 「폼처럼 입력을 기다리는 노드가 있는 워크플로우는 부를 수 없어요. 도구 시한 안에 끝나는 워크플로우를 골라 주세요.」를 보인다.
- 저장된 워크플로우가 목록에 없으면 선택 칸에 「{ID 앞 8자} (찾을 수 없음)」을 보인다. 저장된 값은 지우지 않는다.
- 워크플로우가 하나뿐이어도, 이름표와 이름이 같은 워크플로우가 있어도 저절로 채우지 않는다.
- 절차집을 바꿔 묶음이 사라져도 저장된 값은 지우지 않는다. 연결 칸과 같은 규칙이다.

## 구현 위치

- `codebase/backend/src/nodes/ai/sop-agent/sop-agent.schema.ts` 설정 필드와 모양 검증
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-state.ts` 값을 턴 맥락으로 옮기기
- `codebase/backend/src/modules/sop/node/sop-node-runtime.ts` 실행할 때의 확인
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-graph-warnings.ts` 그래프 경고 판정
- `codebase/backend/src/modules/workflows/sop-agent-graph-warning-facts.ts` 워크플로우 · 파라미터 · 입력 대기 노드 읽기
- `codebase/backend/src/modules/workflows/callable-workflow.query.ts` 고른 워크플로우가 이 워크스페이스에 있는지 읽기
- `codebase/frontend/src/components/editor/settings-panel/node-configs/sop-agent-workflows.tsx` 설정 화면의 「워크플로우」 묶음

## Rationale

### 워크플로우가 없으면 대화를 시작하지 않는다

결정일: 2026-12-26

- 이름표가 비면 그 계약의 조회나 접수를 할 수 없다. 연결이 없을 때와 같은 상황이라 같게 막는다. 안내 문서는 없어도 절차가 이어져서 지식 저장소는 막지 않는다([근거](CLE-NODE-SOP-KB.md#저장소가-없어도-대화를-막지-않는다)).
- 보는 범위도 연결과 같다. 승인 버전에 나오는 이름표 전부를 보고 그 턴에 쓸 절차만 가려 보지 않는다. 들어올 때는 어느 절차로 갈지 모른다.
- 기각: `SOP_CONNECTION_MISSING` 을 함께 쓰는 안. `details.service` 가 서비스 유형이라 이름표를 담을 수 없고 코드 이름도 연결을 뜻한다.

### 입력 대기와 파라미터는 저장할 때 경고만 한다

결정일: 2026-12-26

- 승인 검증은 노드가 어느 워크플로우를 고를지 모른다. 노드를 저장할 때가 처음 알 수 있는 자리다.
- 저장을 막지 않는 것은 다른 워크플로우의 상태 때문에 이 워크플로우를 저장하지 못하게 되기 때문이다. 부르기 전에 실행기가 다시 보므로 경고를 넘겨도 잘못 부르지 않는다.
- 기각: 노드에 들어올 때 함께 막는 안. 그 계약을 쓰지 않는 절차까지 멈춘다. 고르지 않은 워크플로우와 달리 부르는 워크플로우는 대화 도중에도 바뀔 수 있어 어차피 부를 때 다시 봐야 한다.

### 워크플로우가 있는지는 저장할 때 막지 않는다

결정일: 2026-12-26

- 통합 연결은 자격 증명이라 다른 워크스페이스의 것을 가리키는 값을 저장에서 막고 복제 · 가져오기 때 비운다. 워크플로우 ID 는 실행할 때 워크스페이스와 함께 찾으므로 남아 있어도 아무것도 드러나지 않는다. [지식 저장소](CLE-NODE-SOP-KB.md)와 워크플로우 호출 노드도 이렇게 둔다.
- 기각: 저장에서 막는 안. 부르는 워크플로우를 먼저 지우면 이 워크플로우의 다른 노드를 고쳐도 저장할 수 없다.

### 워크플로우를 저절로 고르지 않는다

결정일: 2026-12-26

- 통합 연결은 유형이 맞으면 같은 일을 한다. 워크플로우는 이름이 같아도 하는 일이 다를 수 있다. 접수하는 워크플로우를 잘못 고르면 실제로 접수된다.
- 기각: 이름표와 이름이 같은 워크플로우를 채우는 안. 이름은 언제든 바뀌고 이름이 같은 워크플로우가 둘일 수 있다.
