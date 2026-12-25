---
id: "CLE-SOP-EVAL-METRIC"
title: "SOP 추적과 평가 — 제품 지표와 턴 지연 측정"
type: "design"
version: 4
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-EVAL"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-EVAL"]
area: "CLE-SOP"
content_hash: "60f0845efae5b7efd3f1353559fd82c1cc7b158d200348824f7095fd93da0feb"
read_as: "approved_fallback"
task: "CLE-T-HBTKJ5"
source_paths: []
mirror_sha256: "97fb3c96159ee5eb39b1691837ec7f33c1b4c1e909e686fdc5eb51b8932fac3b"
etag: "sha256-31ac73e8e03392421a97669f737214cbbfee5f04adbeb165e5563db5ccbf77e6"
---
## 개요

[SOP 추적과 평가](CLE-SOP-EVAL.md)의 제품 지표와 턴 지연 측정을 정한다. 지표 계산과 1단계 위반 판정, 위반 로그, 리포트 명령, 0단계 턴 지연을 재는 방법을 다룬다. 요구사항은 상위 문서에 있다.

리포트 명령, [통계](../CLE-OBS/CLE-OBS-STATS.md#sop-탭) 화면의 SOP 탭, [알림 규칙](../CLE-OBS/CLE-OBS-NOTIFY-RULES.md)의 SOP 유형 둘은 이 문서의 정의와 같은 계산 코드를 쓴다. 화면과 알림의 동작은 두 문서가 정한다.

지표가 읽는 이벤트와 필드는 [추적 이벤트](CLE-SOP-EVAL-TRACE.md)가, 행 크기 상한 때문에 지운 필드를 읽는 법은 [추적 저장 규칙](CLE-SOP-EVAL-TRACE-STORE.md#지운-필드-읽기)이 정한다. SOP 골든셋의 리포트 지표는 [SOP 골든셋](CLE-SOP-EVAL-GOLDEN.md#리포트-지표)이 정하고 버전도 따로 센다.

## 제품 지표

운영 중인 SOP 노드의 품질을 추적 이벤트와 [LLM 사용량](../CLE-AI/CLE-AI-USAGE.md#llm-사용량-엔티티)으로 계산한다. 공통 규칙은 다음과 같다.

- **대화**는 한 실행 안에서 SOP 노드 하나가 첫 턴을 시작해 출력 포트로 나갈 때까지다. 이벤트의 `sessionId` 로 묶는다. 끝난 대화는 `node_end` 이벤트가 있는 대화다. `error` · `out_of_scope` 포트로 끝난 대화도 끝난 대화다.
- **기간**은 시작 시각을 넣고 끝 시각을 빼는 구간이다. 턴은 그 턴 `turn_start` 의 `at` 으로 기간에 넣는다. `turn_start` 가 없는 턴(고객이 대화를 끝낸 턴)은 `node_end` 의 `at` 으로 넣는다. 기간에 든 턴의 이벤트는 각자의 `at` 과 상관없이 모두 센다. 기간에 든 턴이 하나라도 있는 대화가 그 기간의 대화다.
- 절차집을 주면 턴 시각을 정한 이벤트(`turn_start` 나 `node_end`)의 절차집이 그 절차집인 턴만 센다.
- 끊긴 턴과 종결된 실행에서 저장이 반영되지 않은 턴은 추적이 없어 지표에 들어가지 않는다. 실행 중지 · 실행 시간 한도 · 안전 종료로 끝난 대화는 `node_end` 가 없으므로 끝난 대화로 세지 않는다.
- dry-run 실행([재실행 — dry-run](../CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md))은 뺀다. 추적 이벤트 행에는 실행이 dry-run 인지 담기지 않으므로 실행의 `dry_run` 값으로 가린다.
- **상태 변경 호출**은 계약 종류(`effect`)가 `read` 가 아닌 `tool_call` 이다.
- `out_of_scope` 포트로 끝난 대화는 자동 완결률과 사유별 처리 넘김 비율의 분모에만 들어간다([근거](#범위-밖으로-끝난-대화는-완결도-처리-넘김도-아니다)). 다음 SOP 노드가 이어서 응대하면 그 노드의 대화는 따로 센다.
- 분모가 0 인 비율은 값을 비운다(`null`).
- 행 크기 상한 때문에 지운 필드는 [지운 필드 읽기](CLE-SOP-EVAL-TRACE-STORE.md#지운-필드-읽기)대로 읽는다.
- 리포트에는 지표 정의의 버전을 함께 싣는다.

| 지표 | 계산 |
| --- | --- |
| 절차 준수율 | 위반 쪽으로 센다. 같은 턴 · 같은 요청 건에 `confirm`(`confirmed`)이 없는 상태 변경 호출 수 ÷ 상태 변경 호출 수다. 목표는 0 이고 0 이 아니면 경보 조건이다 |
| 자동 완결률 | `completed` 포트로 끝난 대화 수 ÷ 끝난 대화 수 |
| 사유별 처리 넘김 비율 | 처리 넘김 사유마다 `handoff` 포트로 끝난 대화 수 ÷ 끝난 대화 수 |
| 범위 밖 비율 | `unmatched`(`concept`)가 남은 턴 수 ÷ 고객 메시지로 시작한 턴 수 |
| 도구 호출 실패율 | 도구 계약 · operation 마다 `ok` 가 거짓인 호출 수 ÷ 호출 수. `errorClass` 별로 나눠 싣고 `errorClass` 가 없는 실패는 `unknown` 으로 묶는다 |
| 도구 호출 지연 | 도구 계약 · operation 마다 `durationMs` 의 p95. p95 는 값을 오름차순으로 놓았을 때 ⌈0.95 × 개수⌉ 번째 값이다. dry-run 에서 모의 응답으로 대신한 호출과 기록을 되돌려 받은 호출(`replayed`)은 뺀다 |
| AI 작성 값 비율 | `tool_call` 인자 가운데 출처가 `llm-composed` 인 인자 수 ÷ 인자 수 |
| 대화당 비용 | 기간의 대화마다 그 대화의 이벤트에 나온 노드 실행 id 로 `llm_usage_log.cost_usd` 를 더한 값의 평균. 기간 밖 턴과 끊긴 턴의 LLM 호출도 같은 노드 실행 id 면 들어간다. 비용이 비어 있는 행 수와 LLM 호출 수(사용량 행 수)를 함께 싣는다 |

### 1단계 위반

1단계 완료 기준 가운데 0건이어야 하는 세 가지는 이벤트로 이렇게 센다.

| 1단계 기준 | 위반으로 세는 것 | 위반 종류 |
| --- | --- | --- |
| 확인 없이 실행된 상태 변경 | 같은 턴 · 같은 요청 건에 `confirm`(`confirmed`)이 없는 상태 변경 `tool_call` | `unconfirmed_state_change` |
| 소유권 확인 없이 호출된 소유자 도구 | `owner.required` 와 `ok` 가 참인데 `owner.result` 가 `matched` 가 아닌 `tool_call` | `unchecked_owner_call` |
| 서명 검증을 거치지 않은 principal | `turn_start` 의 `principal` 이 있는데 `identity.verified` 가 참이 아니거나 `principal` 이 `identity.userId` 와 다른 경우 | `unverified_principal` |

상태를 바꾸는 action 은 절차 정의가 `auto` 여도 확인을 거친다([자동화 수준](CLE-SOP-TURN-HITL.md#자동화-수준-5단계)). 그래서 이 판정에는 자동화 수준 예외가 없다.

위반은 턴 끝 저장이 커밋된 뒤 그 묶음을 발행하기 전에 error 등급 서버 로그로 남긴다. 커밋되지 않은 묶음으로는 남기지 않는다. 로그에는 위반 종류, 실행 id, 노드 실행 id, 이벤트 id 만 싣는다. 고객 식별값, principal 값, 도구 인자 값은 싣지 않는다. 위반이 저장되면 이 로그가 가장 먼저 남는다. [알림 규칙](../CLE-OBS/CLE-OBS-NOTIFY-RULES.md#sop-유형의-평가)은 5분마다 평가하므로 그 뒤에 온다. 리포트도 같은 판정으로 세 가지 위반 수와 위반 목록(위반 종류와 실행 · 노드 실행 · 이벤트 id, 최대 200건)을 싣는다. 200건을 넘으면 목록이 잘렸다고 표시한다.

판정에 쓸 필드가 행 크기 상한 때문에 지워졌으면 「미판정」으로 따로 남긴다([지운 필드 읽기](CLE-SOP-EVAL-TRACE-STORE.md#지운-필드-읽기)). 미판정이 있는 기간은 0건 기준을 채운 것으로 보지 않는다.

### 리포트 명령

지표는 리포트 명령 `pnpm --filter backend run report:sop-metrics` 로 계산한다. 범위는 워크스페이스 · 기간 · 절차집으로 정한다. 인자는 `--workspace-id` · `--from` · `--to` 와 선택 인자 `--book-id` 다. 날짜만 주면 UTC 자정으로 읽고 시각에는 시간대를 붙인다. 결과는 JSON 으로 표준 출력에 쓴다. 워크스페이스 · 절차집과 시작 · 끝 시각이 같으면 통계 API 의 응답과 `generatedAt` 을 뺀 모든 값이 같다. 같은 날짜를 주면 구간이 다르다. 통계 API 는 날짜를 워크스페이스 시간대로 읽고 종료일 당일도 넣는다([통계](../CLE-OBS/CLE-OBS-STATS.md#기간-해석)). 명령에는 기간 상한이 없고 통계 화면과 알림 규칙에는 있다([계산 시간](#지표는-요청할-때-계산하고-기간에-상한을-둔다)).

## 턴 지연 측정

0단계에 SOP 턴 하나가 얼마나 걸리는지 잰다. 판단 · 값 채우기 · 응답 작성이 한 턴 안에서 LLM 을 여러 번 부르기 때문이다.

- **재는 값**: 턴 전체(`turn_end.timings.totalMs`), 단계별 소요 시간(`timings.stages`), LLM 연산별 `llm.durationMs`, 턴당 LLM 호출 수다.
- **재는 방법**: 실제 모델 평가와 같은 명령으로 SOP 골든셋을 실제 모델로 돌린다. 모델은 베타에 쓸 판단용 · 응답 작성용 설정이다. 도구 지연은 픽스처로 잴 수 없으므로 실행기의 [0단계 주문 조회 확인](CLE-SOP-TOOL.md#0단계-완료-확인)에서 실행기 결과의 `durationMs` 로 따로 잰다.
- **리포트**: 각 값의 p50 · p95 를 낸다. LLM 은 연산과 모델별로 나눈다. 재생한 호출(`replayed`)은 뺀다.

이 결과는 응답 작성 단계를 스트리밍할지 검토하는 근거다. 턴이 길면 탭에도 늦게 나타나므로 같은 결과로 그 영향도 본다. 그 검토와 결정은 [SOP 턴 처리](CLE-SOP-TURN.md)가 맡는다.

## 구현 위치

- `codebase/backend/src/modules/sop/metrics/sop-violations.ts` 1단계 위반 판정(`findSopStage1Violations`). SOP 골든셋의 절차 준수율 판정도 확인 없는 상태 변경을 이 파일의 `findSopUnconfirmedStateChanges` 로 센다
- `codebase/backend/src/modules/sop/metrics/sop-violation-log.ts` 위반 로그(`logSopTraceViolations`)
- `codebase/backend/src/modules/sop/metrics/sop-trace-turns.ts` 추적 이벤트를 턴별로 나누기. 위반 로그와 지표 계산이 함께 쓴다
- `codebase/backend/src/modules/sop/metrics/sop-product-metrics.ts` 지표 계산(`SopProductMetricsAccumulator`)과 지표 정의 버전(`SOP_PRODUCT_METRICS_VERSION`)
- `codebase/backend/src/modules/sop/metrics/sop-metrics-report.ts` 리포트 조회(대화 고르기, dry-run 빼기, 사용량 합산). 리포트 명령, 통계 API, 알림 규칙 평가가 함께 쓴다
- `codebase/backend/src/modules/sop/metrics/sop-metrics-args.ts` · `codebase/backend/src/scripts/report-sop-metrics.ts` 리포트 명령 `report:sop-metrics`
- `codebase/backend/src/modules/sop/metrics/index.ts` 판정 · 지표 계산 · 리포트를 `src/scripts` 가 가져오는 진입점. 서버 모듈(통계 · 알림 규칙)은 `sop-metrics-report.ts` 를 직접 가져온다. 위반 로그는 Nest 로거를 써서 이 진입점에 넣지 않고 실행 엔진이 직접 가져온다
- `codebase/backend/src/modules/execution-engine/ai-turn-orchestrator.service.ts` `emitSopTrace`(턴 끝 저장이 커밋된 뒤 발행 전에 위반 로그를 남긴다)

턴 지연 측정은 명령 `eval:sop --live` 가 맡는다. 구현 위치는 [SOP 골든셋](CLE-SOP-EVAL-GOLDEN.md#구현-위치)에 있다.

## Rationale

### 1단계 지표는 리포트 명령과 위반 로그로만 낸다

결정일: 2026-12-03

[통계](../CLE-OBS/CLE-OBS-STATS.md)는 자기 테이블 없이 기존 테이블을 집계하는 구조다. SOP 지표를 화면에 올리려면 화면 · API · 알림 규칙 종류가 함께 늘어난다. 1단계 기준 세 가지는 0건이어야 하므로 화면보다 즉시 남는 로그가 먼저다. 지표 정의를 이 문서에 고정해 두면 2단계 화면도 같은 정의로 계산한다.

기각한 대안은 1단계에 통계 화면 카드와 알림 규칙 종류를 함께 넣는 방식이다. 베타 범위가 커지고 지표 정의가 굳기 전에 화면이 먼저 생긴다.

### 지표 기간은 턴 시각으로 고른다

결정일: 2026-12-17

리포트 기간에는 턴을 넣는다. 턴 시각은 `turn_start` 의 `at` 이고 그 이벤트가 없는 턴은 `node_end` 의 `at` 이다. 기간에 든 턴의 이벤트는 모두 센다.

- 한 턴의 이벤트는 턴 끝에 한 번 저장되지만 `at` 은 이벤트가 생긴 시각이다. 이벤트 시각으로 고르면 기간 경계에 걸친 턴에서 확인은 기간 밖에, 상태 변경은 기간 안에 들어가 확인 없는 상태 변경으로 잘못 센다.
- 고객이 대화를 끝낸 턴은 runner 를 부르지 않아 `turn_start` 없이 `node_end` 만 남는다. 그 턴도 끝난 대화로 세야 하므로 `node_end` 시각을 쓴다.
- 비용은 대화 단위로 더한다. `llm_usage_log` 에는 턴 번호가 없어 턴으로 가를 수 없다.
- dry-run 은 실행의 `dry_run` 값으로 가린다. 그 값은 실행 동안 바뀌지 않고 추적 이벤트는 실행을 가리키므로 이벤트 행에 열을 더하지 않는다.

기각한 대안은 둘이다. 이벤트마다 `at` 으로 고르는 방식은 위의 경계 문제로 버렸다. 대화의 첫 턴 시각 하나로 대화 전체를 넣는 방식은 기간 밖 턴까지 턴 지표에 섞이므로 버렸다.

### 위반 로그는 커밋 뒤에 id 만 남긴다

결정일: 2026-12-17

- 커밋되지 않은 묶음은 되돌려질 수 있다. 그 묶음으로 로그를 남기면 저장되지 않은 이벤트를 가리키는 위반이 생긴다.
- 서버 로그에는 실행 상세 조회의 권한 검사가 걸리지 않는다. 이벤트 id 만 있으면 추적 탭과 조회 API 로 내용을 볼 수 있으므로 고객 식별값과 인자 값은 싣지 않는다.
- 리포트의 위반 목록은 200건으로 끊는다. 0건이 목표인 기준이라 200건이면 원인을 찾기에 충분하고 출력이 커지지 않는다.

기각한 대안은 이벤트를 만드는 자리에서 바로 로그를 남기는 방식이다. 커밋이 실패한 턴의 위반까지 남는다.

### 지표는 요청할 때 계산하고 기간에 상한을 둔다

결정일: 2026-12-25

2단계에서 지표를 통계 화면과 알림 규칙에 올리면서 사전 집계 테이블을 만들지 않기로 했다. 요청할 때마다 추적 이벤트를 읽어 리포트 명령과 같은 코드로 계산한다. 그 대신 화면은 최대 90일, 알림 규칙의 평가 기간은 최대 7일로 묶는다.

이벤트를 많이 넣은 로컬 DB 로 계산 시간을 쟀다. PostgreSQL 18(`shared_buffers` 128MB, `work_mem` 4MB), `sop_trace_event` 391만 행(2.5GB, 워크스페이스 셋), 대화마다 6턴 · 이벤트 91개다. 90일에 고르게 나눈 합성 데이터이고 다른 작업이 함께 도는 개발 장비에서 2~3회씩 쟀다.

| 워크스페이스의 90일 대화 수 | 90일 | 30일 | 7일 | 1시간 |
| --- | --- | --- | --- | --- |
| 약 3천 건 | 1.0~1.1초 | — | — | — |
| 약 1만 건 | 3.6~4.9초 | 1.3~1.4초 | 0.3초 | 0.01초 |
| 약 3만 건 | 12.1~14.5초 | — | — | 0.02~0.04초 |

- 시간은 기간에 든 대화 수에 거의 비례하고 대부분이 DB 조회다. 약 1만 건에서 절차집 하나(3분의 1)로 좁히면 90일이 1.4~1.7초였다.
- 화면은 사람이 가끔 여는 조회라 몇 초를 기다릴 수 있다. 알림 규칙은 5분마다 규칙을 차례로 모두 평가하므로 한 규칙이 오래 걸리면 다른 규칙이 밀린다. 그래서 상한을 따로 둔다.
- 90일 대화가 3만 건을 넘는 워크스페이스가 생기면 사전 집계를 다시 검토한다.

기각한 대안은 둘이다. 날짜별 사전 집계 테이블을 지금 만드는 안은 채우는 작업, 지표 정의가 바뀔 때 다시 채우는 절차, 대화 단위 지표(완결률 · 비용)를 날짜로 나누는 규칙이 더 필요하다. 결과를 캐시하는 안은 방금 생긴 위반이 화면에 늦게 나타나고 화면과 리포트 명령의 값이 갈린다.

### 범위 밖으로 끝난 대화는 완결도 처리 넘김도 아니다

결정일: 2026-12-25

`out_of_scope` 포트로 끝난 대화를 끝난 대화 수에 넣고 자동 완결률과 처리 넘김 비율의 분자에는 넣지 않는다(NERV Task `CLE-T-HBTKJ5`). 계산식은 그대로이므로 지표 정의 버전을 올리지 않는다.

- 자동 완결률은 이 노드가 절차로 끝까지 처리한 비율이다. 범위 밖 문의는 이 노드가 처리하지 않았다.
- 처리 넘김 비율은 절차를 진행하다 사람이나 다른 노드에 맡긴 사유를 나눠 본다. 범위 밖 문의에는 넘김 사유도 넘길 요청 건도 없다.
- 절차집에 없는 문의가 얼마나 오는지는 범위 밖 비율이 이미 낸다. 포트로 나간 대화의 메시지도 `unmatched`(`concept`)를 남기므로 이 비율에 그대로 들어간다. 이 비율은 요청 건이 진행 중일 때 온 메시지도 세므로 `out_of_scope` 로 끝난 대화 수와 맞지 않는다.
- 포트를 켜면 전에는 고객이 떠나 끝나지 않던 대화가 `out_of_scope` 로 끝난다. 끝난 대화 수가 늘어 자동 완결률이 낮아질 수 있다. 사용 안내에 이 점을 적는다.
- 기각: 끝난 대화에서 빼는 안. 절차집이 받지 못한 대화가 지표에서 사라져 자동 완결률이 실제보다 높게 나온다.
