---
id: "CLE-SOP-EVAL-TRACE-STORE"
title: "SOP 추적과 평가 — 추적 저장 규칙"
type: "design"
version: 1
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-EVAL-TRACE"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-EVAL", "CLE-SOP-EVAL-TRACE"]
area: "CLE-SOP"
content_hash: "42ed45ca1923a2cbc24fca49e91bf47821f84916de2373b39aaaca8c232459a3"
read_as: "approved_fallback"
task: "CLE-T-R74C1C"
source_paths: []
mirror_sha256: "0caf61632808cd6252c943e0b7298bcf83c5893b59608d31ce2f0195799587d7"
etag: "sha256-a1fa876a0746e32b309a3e0c61ec89b8ac553412902e0a767b2d4eeaa725eab7"
---
## 개요

[추적 이벤트](CLE-SOP-EVAL-TRACE.md)를 [저장 테이블](CLE-SOP-EVAL-TRACE.md#저장-테이블) `sop_trace_event` 에 넣을 때 지키는 규칙을 정한다. 다루는 것은 셋이다.

- 행 하나의 `data` 가 가질 수 있는 크기와 줄인 자리를 적는 `data.truncated[]`
- 행을 얼마나 두는가(보존 기간)
- 범위 컬럼 `workspace_id` · `workflow_id` 에 FK 를 두지 않는 근거

테이블 컬럼과 인덱스, 저장 시점은 부모 문서가 정한다.

## 행 크기 상한

수집기는 이벤트를 저장 행으로 바꿀 때 `data` 에 아래 순서로 상한을 건다. 실시간 전달과 조회 API 는 상한을 건 저장 값을 싣는다.

| 순서 | 대상 | 상한 | 넘으면 |
| --- | --- | --- | --- |
| 1 | 자격 증명 | — | 저장 전에 가린다 |
| 2 | 문자열 값 | 2,000자(코드 포인트) | 앞 2,000자만 남긴다 |
| 3 | 배열 | 항목 50개 | 앞 50개만 남긴다 |
| 4 | `data` 전체 | UTF-8 JSON 으로 16 KiB | 최상위 필드를 하나씩 지운다 |

- 문자열과 배열은 깊이와 상관없이 모든 자리에 건다. 배열을 자른 뒤 남은 항목 안의 문자열도 2,000자 상한을 지킨다.
- 4 의 크기는 `truncated[]` 까지 넣어 직렬화한 크기다. 넘으면 직렬화 크기가 가장 큰 최상위 필드부터 지운다. 크기가 같으면 키 이름 순서로 먼저 오는 필드를 지운다. 상한 아래로 내려갈 때까지 되풀이한다.
- `truncated[]` 자신은 지우지 않는다.
- `data` 밖의 공통 필드(`type` · `turnIndex` · `caseId` · `bookId` · `bookVersion` · `at` 등)는 자기 컬럼에 있어 상한과 상관없이 남는다.

### 줄인 자리 표시

줄인 자리는 `data.truncated[]` 에 `data` 를 뿌리로 하는 경로로 적는다. 경로는 점으로 키를 잇고 배열 항목은 `[번호]` 로 적는다(예: `input.text`, `args.memo.value`, `calls[0].operation`, `items`).

| 경로가 가리키는 값 | 뜻 |
| --- | --- |
| 문자열 | 앞 2,000자만 남긴 문자열 |
| 배열 | 앞 50개만 남긴 배열 |
| 없음 | 크기 상한 때문에 지운 최상위 필드 |

- 한 자리는 한 번만 적는다. 같은 경로가 두 번 줄어들 수는 없다.
- 줄인 자리가 없으면 `truncated` 키를 싣지 않는다.
- 지운 필드 안에서 먼저 자른 자리의 경로는 지우지 않고 남긴다. 그 경로는 가리키는 값이 없으므로 「없음」으로 읽어도 결과가 같다.

## 보존 기간

추적 행은 따로 보존 기간을 두지 않는다. 행은 실행 행과 수명이 같다.

- `execution_id` FK 는 CASCADE 다. 실행을 지우면 그 실행의 추적 행도 함께 지워진다([FK 삭제 동작](../CLE-PLAT/CLE-PLAT-DATA-FK.md#fk-삭제-동작)).
- 실행 이력을 보존 기간으로 정리하는 배치는 없다([실행 데이터 — 삭제와 보존](../CLE-EXEC/CLE-EXEC-DATA.md#삭제와-보존)). 추적 행도 그 정책을 따른다.
- 실행 이력에 보존 기간을 두게 되면 추적 행도 실행과 같은 시점에 지워진다. 추적 행만 따로 정리하는 배치는 두지 않는다.

## 범위 컬럼

`workspace_id` · `workflow_id` 는 지표 리포트가 실행과 조인하지 않고 행을 거르려고 실행 행에서 옮겨 적은 값이다([공통 컬럼 규칙](../CLE-PLAT/CLE-PLAT-DATA.md#공통-컬럼-규칙) 6 의 비정규화 컬럼).

- 노드가 턴 끝에 실행 컨텍스트의 값으로 채운다. 고객 입력 · 절차집 · 요청 본문에서 오지 않는다.
- 두 컬럼에는 FK 를 두지 않는다. 행의 수명은 `execution_id` FK 가 정한다. 워크스페이스나 워크플로우를 지우면 실행이 CASCADE 로 지워지면서 추적 행도 지워진다.
- 실행 행과 다른 워크스페이스 · 워크플로우를 적은 행을 DB 가 막지 않는다. 쓰는 경로가 노드의 턴 끝 저장 하나이고 그 경로는 실행 컨텍스트에서만 값을 읽는다.
- [범위 참조의 DB 제약](../CLE-PLAT/CLE-PLAT-DATA-FK.md#범위-참조의-db-제약)의 복합 FK 대상이 아니다.

## 구현 위치

- `codebase/backend/src/modules/sop/trace/sop-trace-sanitize.ts` `sanitizeSopTraceData`(자격 증명 가림, 문자열 2,000자 자르기와 `truncated`)
- `codebase/backend/src/modules/sop/trace/sop-trace-event.types.ts` `SOP_TRACE_STRING_LIMIT`
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-trace.ts` 범위 컬럼을 실행 컨텍스트에서 채운다
- `codebase/backend/migrations/V161__sop_trace_event.sql` FK 와 인덱스

배열 50개 상한과 `data` 16 KiB 상한은 아직 구현 위치가 없다.

## Rationale

### 추적 행의 크기에 상한을 둔다

결정일: 2026-12-17

문자열 2,000자 상한만으로는 행 크기가 정해지지 않는다. 배열 항목 수와 객체 필드 수에 상한이 없어서 값 획득의 후보 값(`acquire.offered[]`), 개념 후보(`concept.shortlist[]`), 실행기 호출 목록(`tool_call.calls[]`)이 길어지면 행 하나가 그만큼 커진다.

- 행 크기는 실시간 전달 메시지 크기와 조회 API 한 페이지의 크기를 함께 정한다. 둘 다 이벤트를 그대로 싣는다.
- 배열 50개는 런타임 한도보다 크게 잡았다. 후보 수 한도와 대화 기록 한도는 20 이고 동시 요청 건은 3 이다([복원력과 한도](CLE-SOP-TURN-RESIL.md)). 정상 턴의 이벤트는 걸리지 않고 조회 결과나 절차집 정의가 큰 경우에만 걸린다.
- 16 KiB 는 2,000자까지 자른 한글 문자열(UTF-8 로 6,000바이트) 둘과 나머지 필드가 들어가는 크기로 잡았다. 문자열 상한에 닿은 필드가 하나 있는 이벤트는 걸리지 않는다.
- 최상위 필드를 지우는 것은 판단 근거가 일부 사라지는 대신 행이 남게 하려는 것이다. 어떤 필드가 빠졌는지는 `truncated[]` 에 남는다.
- 기각: 상한을 넘은 이벤트를 저장하지 않는 안. 그 이벤트가 있었다는 사실과 공통 필드까지 사라져 탭에서 단계가 빈다.
- 기각: 넘은 `data` 를 문자열로 바꿔 앞부분만 남기는 안. 지표 리포트와 탭이 JSON 필드로 읽지 못한다.

### 추적 행은 실행과 같은 수명이다

결정일: 2026-12-17

추적 행에는 고객 메시지 · 인자 값 · 응답처럼 개인 정보가 들어 있다. 그래도 추적 행에만 보존 기간을 두지 않는다.

- 같은 값이 실행에도 있다. 노드 출력, 재개 체크포인트의 대화 기록, `turnDebug` 가 같은 턴의 메시지와 응답을 담는다. 추적 행만 먼저 지워도 그 값은 실행에 남는다.
- 보존 기간은 실행 이력 전체에 한 번 정해야 한다. 실행을 지우면 추적 행은 FK 로 함께 지워지므로 따로 정할 것이 없다.
- 실행 이력에 보존 기간을 정하게 되면 이 결정도 함께 다시 본다.
- 기각: 추적 행에 90일 보존 배치를 두는 안. 실행이 남아 있는 동안 탭의 추적이 비고, 개인 정보는 실행 쪽에 그대로 남는다.

### 범위 컬럼에는 FK 를 두지 않는다

결정일: 2026-12-17

`workspace_id` · `workflow_id` 는 서버가 실행 컨텍스트로 채우는 복사본이다.

- 행 수명은 `execution_id` FK 하나로 정해진다. 범위 컬럼에 FK 를 더해도 삭제 결과가 같다. 워크스페이스나 워크플로우를 지우면 실행을 거쳐 함께 지워진다.
- 복합 FK(`(execution_id, workspace_id)` → 실행 `(id, workspace_id)`)로 소속까지 막으려면 실행 테이블에 그 UNIQUE 인덱스를 하나 더 두어야 한다. 그 비용에 비해 막을 경로가 좁다. 추적 행을 쓰는 경로는 노드의 턴 끝 저장 하나다.
- 같은 판단의 선례가 있다. LLM 사용량 기록의 `workflow_id` · `llm_config_id` 를 서버만 쓰는 기록이라는 이유로 복합 FK 에 넣지 않았다([워크스페이스 범위 참조를 복합 FK 로도 막는다](../CLE-PLAT/CLE-PLAT-DATA-FK.md#워크스페이스-범위-참조를-복합-fk-로도-막는다)). SOP 도구 호출 기록의 `workspace_id` 도 FK 가 없다([호출 기록의 FK 결정](CLE-SOP-TOOL-CALL.md#호출-기록의-workspace_id--integration_id-에는-fk-를-두지-않는다)).
- 기각: 두 컬럼에 단일 FK(CASCADE)를 두는 안. 삭제 연쇄가 실행 FK 와 겹치고, 추적 행을 넣을 때마다 부모 행을 확인하는 비용만 는다. 다른 워크스페이스의 실행을 적은 행도 막지 못한다.
