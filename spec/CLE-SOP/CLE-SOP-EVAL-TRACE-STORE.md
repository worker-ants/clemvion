---
id: "CLE-SOP-EVAL-TRACE-STORE"
title: "SOP 추적과 평가 — 추적 저장 규칙"
type: "design"
version: 7
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-EVAL-TRACE"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-EVAL", "CLE-SOP-EVAL-TRACE"]
area: "CLE-SOP"
content_hash: "c704e6937e6827a3fe3dd46349a8ea1f539956ec1381571d4c7194118ec16e01"
read_as: "approved_fallback"
task: "CLE-T-9DF775"
source_paths: []
mirror_sha256: "3bb6efc6f97e43f0a08315c85f1f7ad2ccc0a252b204808a3a887933fb739a37"
etag: "sha256-b1e8cf725958b58ab5fa75be3546a950ff2d1c015c25a508415fc59d51c3c321"
---
## 개요

[추적 이벤트](CLE-SOP-EVAL-TRACE.md)를 [저장 테이블](#저장-테이블) `sop_trace_event` 에 넣을 때 지키는 규칙을 정한다. 다루는 것은 다섯이다.

- 테이블 컬럼과 인덱스
- 행 하나의 `data` 크기 상한과 줄인 자리를 적는 `data.truncated[]`
- 크기 상한 때문에 지운 필드를 위반 로그와 지표 리포트가 읽는 법
- 행을 얼마나 두는가(보존 기간)
- 범위 컬럼 `workspace_id` · `workflow_id` 에 FK 를 두지 않는 근거

저장 시점은 부모 문서의 [저장 시점](CLE-SOP-EVAL-TRACE.md#저장-시점)이 정한다.

## 저장 테이블

`sop_trace_event` 는 append-only 다. 행을 지우는 경로는 실행 삭제의 연쇄 하나뿐이다.

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `id` | BIGSERIAL | PK. 이벤트 순서 |
| `workspace_id` | UUID | 워크스페이스. 지표 범위. FK 없음 |
| `workflow_id` | UUID | 워크플로우. FK 없음 |
| `execution_id` | UUID | FK → Execution (ON DELETE CASCADE) |
| `node_execution_id` | UUID | 노드 실행 |
| `node_id` | UUID | 노드 |
| `session_id` | UUID | 대화 |
| `turn_index` | Integer | 턴 번호 |
| `case_id` | Varchar? | 요청 건 |
| `book_id` | UUID | 절차집 |
| `book_version` | Integer | 승인 버전 |
| `type` | Varchar(32) | 이벤트 종류 |
| `data` | JSONB | 종류별 필드 |
| `at` | TimestampTZ | 이벤트가 생긴 시각 |

- 인덱스는 넷이다. `(execution_id, id)` 는 탭 조회, `(session_id, id)` 는 대화 단위 조회, `(workspace_id, type, at)` 은 지표 리포트가 쓴다. `(workspace_id, book_id, at DESC, id DESC)` 는 `type` 이 `unmatched` 인 행만 담는 부분 인덱스이고 [보강함](CLE-SOP-INBOX.md#인덱스와-마이그레이션) 목록이 쓴다.
- `node_execution_id` · `node_id` · `book_id` 에는 FK 를 두지 않는다. 노드 실행은 실행과 함께 지워지고 절차집을 지워도 추적은 실행이 남아 있는 동안 남는다.
- `workspace_id` · `workflow_id` 에도 FK 를 두지 않는다. 지표 범위를 실행과 조인하지 않고 거르려고 옮겨 적은 값이다. 워크스페이스나 워크플로우를 지우면 실행이 CASCADE 로 지워지고 이 테이블의 행도 그 연쇄로 함께 지워진다([FK 삭제 동작](../CLE-PLAT/CLE-PLAT-DATA-FK.md#fk-삭제-동작)). 근거는 [범위 컬럼](#범위-컬럼)에 있다.
- 따로 보존 기간을 두지 않는다([보존 기간](#보존-기간)).
- 한 턴의 이벤트는 버퍼 순서대로 넣는다. 그래서 같은 턴 안에서는 `id` 순서가 생긴 순서와 같다.

## 행 크기 상한

수집기는 이벤트를 저장 행으로 바꿀 때 `data` 에 아래 순서로 상한을 건다. 실시간 전달과 조회 API 는 상한을 건 저장 값을 싣는다.

| 순서 | 대상 | 상한 | 넘으면 |
| --- | --- | --- | --- |
| 1 | 자격 증명 | — | 저장 전에 가린다 |
| 2 | 문자열 값 | 2,000자(코드 포인트) | 앞 2,000자만 남긴다 |
| 3 | 배열 | 항목 50개 | 앞 50개만 남긴다 |
| 4 | `data` 전체 | UTF-8 JSON 으로 16 KiB | 최상위 필드를 하나씩 지운다 |

- 문자열과 배열은 깊이와 상관없이 모든 자리에 건다. 배열을 자른 뒤 남은 항목 안의 문자열도 2,000자 상한을 지킨다.
- 4 의 크기는 `truncated[]` 까지 넣어 직렬화한 크기다. 넘으면 값을 직렬화한 크기가 가장 큰 최상위 필드부터 지운다. 크기가 같으면 키 이름을 UTF-16 코드 단위로 견주어 먼저 오는 필드를 지운다. 상한 아래로 내려갈 때까지 되풀이한다.
- `truncated[]` 자신은 지우지 않는다. 지울 최상위 필드가 남지 않으면 상한을 넘어도 그대로 저장한다.
- `data` 밖의 공통 필드(`type` · `turnIndex` · `caseId` · `bookId` · `bookVersion` · `at` 등)는 자기 컬럼에 있어 상한과 상관없이 남는다.

### 줄인 자리 표시

줄인 자리는 `data.truncated[]` 에 `data` 를 뿌리로 하는 경로로 적는다. 경로는 점으로 키를 잇고 배열 항목은 `[번호]` 로 적는다(예: `input.text`, `args.memo.value`, `calls[0].operation`, `items`).

| 경로가 가리키는 값 | 뜻 |
| --- | --- |
| 문자열 | 앞 2,000자만 남긴 문자열 |
| 배열 | 앞 50개만 남긴 배열 |
| 없음 | 크기 상한 때문에 지운 최상위 필드 |

- 한 자리는 한 번만 적는다. 2 · 3 에서 자른 최상위 필드를 4 에서 지워도 경로는 하나만 남는다. 가리키는 값이 없으므로 「없음」으로 읽는다.
- 배열에서 잘라 낸 항목 안의 자리는 적지 않는다. 그 항목은 저장 값에 없다.
- 줄인 자리가 없으면 `truncated` 키를 싣지 않는다.
- 지운 필드 안에서 먼저 자른 자리의 경로는 지우지 않고 남긴다. 그 경로는 가리키는 값이 없으므로 「없음」으로 읽어도 결과가 같다.

## 지운 필드 읽기

위반 로그와 [지표 리포트](CLE-SOP-EVAL-METRIC.md#제품-지표)는 상한을 건 저장 값을 읽는다. 둘은 크기 상한 때문에 지운 최상위 필드를 값이 없는 필드로 읽지 않고 아래 규칙으로 읽는다.

- 지운 필드는 `truncated[]` 에 최상위 필드 이름이 있고 `data` 에 그 키가 없는 필드다. `truncated[]` 에 이름이 없는 빈 필드는 처음부터 값이 없던 것으로 읽는다.
- 문자열이나 배열의 뒷부분만 잘린 필드는 지운 필드가 아니다. 남은 값으로 읽는다.
- SOP 골든셋 판정은 상한을 걸기 전 이벤트를 읽으므로 이 규칙과 상관없다.

### 위반 판정

남은 필드만으로 답이 정해지면 그 답을 쓴다. 정해지지 않으면 「미판정」이다. 미판정은 위반으로도 위반이 아닌 것으로도 세지 않는다. LLM 판정 연산이 돌려주는 「판정 불가」([연산](CLE-SOP-TURN-LLM.md#연산))와는 다른 말이다.

| 위반 종류 | 판정에 쓰는 필드 | 하나가 지워졌어도 위반이 아닌 경우 |
| --- | --- | --- |
| `unconfirmed_state_change` | `tool_call` 의 `effect`, `confirm` 의 `state`, `approval` 의 `status`(미구현) | 같은 턴 · 같은 요청 건에 `confirmed` 로 남은 `confirm` 이 있다. 결정 턴이면 같은 턴 · 같은 요청 건에 `approved` 로 남은 `approval` 이 있다([SOP 승인 요청 「결정 턴」](CLE-SOP-APPROVAL.md#결정-턴), 미구현). `effect` 가 `read` 로 남아 있다 |
| `unchecked_owner_call` | `tool_call` 의 `owner` · `ok` | `ok` 가 거짓으로 남아 있다. `owner` 가 남아 있고 `required` 가 거짓이거나 `result` 가 `matched` 다 |
| `unverified_principal` | `turn_start` 의 `principal` · `identity` | `principal` 이 `null` 로 남아 있다 |

- 위반 로그는 미판정을 warn 등급으로 남긴다. 싣는 것은 위반과 같이 위반 종류 · 실행 id · 노드 실행 id · 이벤트 id 다.
- 리포트는 위반 종류마다 미판정 수와 목록을 싣는다. 목록의 모양과 200건 한도는 위반 목록과 같다.
- 미판정이 하나라도 있으면 그 종류의 「0건」 기준을 채운 것으로 보지 않는다. 운영자가 그 실행의 [도구 호출 기록](CLE-SOP-TOOL-CALL.md#호출-기록-sop_tool_call)과 통합 활동 로그로 확인한다.

### 지표 계산

지표가 읽는 필드가 지워진 이벤트는 그 지표의 분자와 분모에서 모두 뺀다. 리포트는 지표마다 뺀 수를 함께 싣는다.

| 지표 | 지워지면 빼는 필드 | 빼는 단위 |
| --- | --- | --- |
| 절차 준수율 | `tool_call` 의 `effect`. 위반 판정이 미판정인 상태 변경 호출도 뺀다 | 호출 |
| 자동 완결률 | `node_end` 의 `port` | 대화 |
| 사유별 처리 넘김 비율 | `node_end` 의 `port` · `handoffReason` | 대화 |
| 범위 밖 비율 | `turn_start` 의 `input`, `unmatched` 의 `kind` | 턴 |
| 도구 호출 실패율 | `tool_call` 의 `contractId` · `operation` · `ok` | 호출 |
| 도구 호출 지연 | `tool_call` 의 `contractId` · `operation` · `durationMs` · `dryRun` · `replayed` | 호출 |
| AI 작성 값 비율 | `tool_call` 의 `args` | 호출 |

- 실패한 호출에서 `errorClass` 만 지워졌으면 빼지 않고 `unknown` 으로 묶는다.
- 대화당 비용은 `data` 를 읽지 않으므로 바뀌지 않는다.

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

- `codebase/backend/src/modules/sop/trace/sop-trace-sanitize.ts` `sanitizeSopTraceData`(자격 증명 가림, 문자열 2,000자 · 배열 50개 · `data` 16 KiB 상한과 `truncated`) · `isSopTraceFieldDropped`(지운 필드 판정)
- `codebase/backend/src/modules/sop/metrics/` 위반과 미판정 판정 · 로그 · 지표에서 뺀 수. 파일별 역할은 [제품 지표의 구현 위치](CLE-SOP-EVAL-METRIC.md#구현-위치)에 있다
- `codebase/backend/src/modules/sop/trace/sop-trace-event.types.ts` `SOP_TRACE_STRING_LIMIT` · `SOP_TRACE_ARRAY_LIMIT` · `SOP_TRACE_DATA_BYTE_LIMIT`
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-trace.ts` 범위 컬럼을 실행 컨텍스트에서 채운다
- `codebase/backend/migrations/V161__sop_trace_event.sql` FK 와 인덱스. 보강함이 쓰는 부분 인덱스는 `V165__sop_trace_event_unmatched_index.sql` 이다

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

### 상한 규칙의 빈 자리를 정한다

결정일: 2026-12-18

상한을 구현하면서 규칙이 답하지 않던 경우 넷을 정했다. 넷 다 저장 값과 `truncated[]` 가 같은 입력에 늘 같게 나오게 하려는 것이다.

- 배열에서 잘라 낸 항목 안의 자리는 적지 않는다. 저장 값에 없는 항목의 경로를 적으면 「없음」이 지운 최상위 필드라는 표의 뜻과 어긋난다. 배열 경로 하나로 뒤쪽 항목이 빠졌다는 것은 드러난다.
- 자른 최상위 필드를 다시 지우면 경로를 한 번만 적는다. 같은 경로를 두 번 적어도 더 알려 주는 것이 없고, 값이 없으므로 「없음」으로 읽힌다.
- `truncated[]` 만으로 상한을 넘으면 그대로 저장한다. 경로를 지우면 어느 자리가 줄었는지 알 수 없다. 기각: `truncated[]` 도 앞부분만 남기는 안. 빠진 경로가 있다는 표시를 또 두어야 한다.
- 크기가 같은 필드의 순서는 키 이름의 UTF-16 코드 단위 순서다. 로케일 정렬은 실행 환경에 따라 결과가 달라질 수 있다.

### 크기 상한은 모든 이벤트에 한 번에 건다

결정일: 2026-12-19

저장 전 가림과 크기 상한을 [SOP 추적과 평가](CLE-SOP-EVAL.md#요구사항)의 요구사항으로 올렸다. 상한 수치와 줄이는 순서는 바꾸지 않았다.

- 어느 값을 싣는지 적은 요구사항(받은 값, 도구 인자 등)에는 「상한 안에서」 단서를 붙이지 않는다. 상한은 이벤트 종류와 상관없이 걸린다.
- 기각: 값을 싣는 요구사항마다 단서를 다는 안. 단서가 빠진 요구사항은 상한을 받지 않는 것으로 읽힌다.

### 지운 필드는 미판정으로 남긴다

결정일: 2026-12-19

상한에 걸린 이벤트는 판정에 쓸 필드가 없을 수 있다. 그 필드를 없는 값으로 읽으면 위반 종류마다 결과가 반대로 틀린다. `effect` · `confirm.state` · `identity` 가 지워지면 없는 위반이 생기고 `owner` · `ok` · `principal` 이 지워지면 있는 위반이 빠진다.

- 위반 세 가지는 0건이 기준이다. 위반이 조용히 빠지는 것이 가장 위험하므로 판정하지 못한 호출이 있다는 사실을 따로 남긴다.
- 큰 필드부터 지우므로 크기가 작은 판정 필드가 지워지는 일은 드물다. 실제로 지워지기 쉬운 것은 `args` · `calls` 처럼 큰 필드다.
- 지표에서 빼는 이유도 같다. 지워진 값을 0 이나 거짓으로 세면 비율이 한쪽으로 기운다. 뺀 수를 함께 실으면 비율을 얼마나 믿을 수 있는지 보인다.
- 지표는 남은 값에서 답을 추측하지 않는다. 예를 들어 `unmatched` 가 남은 턴은 고객 메시지로 시작한 턴이다. 그래도 `turn_start` 의 `input` 이 지워졌으면 뺀다. 분자에 드는 턴만 남기면 비율이 높아진다.
- 기각: 미판정을 위반으로 세는 안. 위반이 없는 실행에도 error 로그가 남아 진짜 위반과 구분되지 않는다.
- 기각: 판정 필드를 지울 대상에서 빼는 안. 줄이는 순서가 「큰 것부터」에서 필드 목록으로 바뀌고 판정 기준이 늘 때마다 저장 규칙도 고쳐야 한다. 이미 저장한 행에는 효과가 없다.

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
