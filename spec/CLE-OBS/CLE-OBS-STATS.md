---
id: "CLE-OBS-STATS"
title: "통계"
type: "feature"
version: 13
status: "approved"
requirements: ["REQ-STATS-001", "REQ-STATS-002", "REQ-STATS-003", "REQ-STATS-004", "REQ-STATS-005", "REQ-STATS-006", "REQ-STATS-007", "REQ-STATS-008", "REQ-STATS-009", "REQ-STATS-010", "REQ-STATS-011", "REQ-STATS-012", "REQ-STATS-013", "REQ-STATS-014", "REQ-STATS-015", "REQ-STATS-016", "REQ-STATS-017", "REQ-STATS-018", "REQ-STATS-019", "REQ-STATS-020", "REQ-STATS-021", "REQ-STATS-022", "REQ-STATS-023", "REQ-STATS-024", "REQ-STATS-025", "REQ-STATS-026", "REQ-STATS-027", "REQ-STATS-028", "REQ-STATS-029", "REQ-STATS-030", "REQ-STATS-031", "REQ-STATS-032", "REQ-STATS-033"]
basis_superseded: false
parent: "CLE-OBS"
ancestors: ["CLE-VISION", "CLE-OBS"]
area: "CLE-OBS"
content_hash: "afc97e3101c7e098ffe4e6a9a384a523c4cc25d300ac3321ae034de337e085b4"
read_as: "approved_fallback"
task: "CLE-T-HH38FW"
source_paths: ["spec/2-navigation/0-dashboard.md", "spec/2-navigation/7-statistics.md", "spec/2-navigation/_product-overview.md", "spec/data-flow/9-observability.md"]
mirror_sha256: "83d0ac748400356ba9c4c1740fbb50cec91a25db3cfbd0781b14021be335cc81"
etag: "sha256-1ab8af4e8c31c088bcf5515b27ace2cbbc18370f629883e823526d283c303afc"
---
> 구현 상태: 부분 구현 · 원문: `spec/2-navigation/7-statistics.md`, `spec/2-navigation/_product-overview.md` (§3.8), `spec/2-navigation/0-dashboard.md` (Rationale 의 지표 정의), `spec/data-flow/9-observability.md` (§1.2·§2.1·Rationale 의 통계 부분) · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

통계(Statistics) 화면은 현재 워크스페이스의 워크플로우 실행을 기간과 워크플로우로 걸러 집계해 보여 준다. 경로는 `/statistics` 이고 실제 URL 은 `/w/<slug>/statistics` 다([레이아웃과 내비게이션](../CLE-UI/CLE-UI-LAYOUT.md)). 실행 횟수·성공률·실패율·평균 전체 경과 요약, 실행 추이·오류 분포·상위 워크플로우 차트, 노드 통계, LLM 토큰 사용량을 보여 주고 내보내기를 제공한다. [SOP 탭](#sop-탭)은 SOP 에이전트의 제품 지표를 보여 준다. 「오류 분포」는 화면 라벨이라 용어 사전 표기 원칙 8 의 화면 문구 인용으로 그대로 쓴다. 본문의 표준 표기는 「에러」다.

이 문서는 대시보드 · 통계 · 알림 규칙이 함께 쓰는 실행 지표(성공률, 실패율, 평균 전체 경과, 증감률)의 정의도 정한다.

범위 밖:

- 대시보드 요약 카드와 최근 목록: [대시보드](CLE-OBS-DASHBOARD.md)
- 개별 실행의 원인 분석(실행 상세): [실행 내역](../CLE-EXEC/CLE-EXEC-HISTORY.md)
- LLM 사용량 적재와 비용 계산: [LLM 사용량 기록](../CLE-AI/CLE-AI-USAGE.md)
- SOP 제품 지표의 정의와 위반 판정: [제품 지표](../CLE-SOP/CLE-SOP-EVAL-METRIC.md#제품-지표). 이 문서는 화면과 API 만 정한다
- 운영 관측용 OTel 메트릭과 통계 API 의 역할 구분: [로깅과 헬스 체크](CLE-OBS-LOGGING.md)
- 역할별 조회 권한(모든 역할이 조회 가능): [워크스페이스와 멤버](../CLE-ACCT/CLE-ACCT-WS.md)

## 요구사항

REQ-STATS-001~021 은 실행 탭과 `/api/statistics/sop` 을 뺀 통계 API 에 적용한다. SOP 탭과 `/api/statistics/sop` 은 REQ-STATS-022~029 를 따른다. REQ-STATS-030~033 은 두 탭과 모든 통계 API 에 적용한다. 기간 필터는 두 탭이 함께 쓴다.

- REQ-STATS-001 WHEN 사용자가 통계 화면을 열면 THE SYSTEM SHALL 현재 워크스페이스의 워크플로우 실행 통계를 보여 준다. (원본: NAV-ST-01)
- REQ-STATS-002 WHEN 사용자가 기간을 고르면 THE SYSTEM SHALL 그 기간의 실행 횟수와 성공·실패 비율을 보여 준다. (원본: NAV-ST-02)
- REQ-STATS-003 WHEN 사용자가 기간 필터를 열면 THE SYSTEM SHALL 오늘·최근 7일·최근 30일·최근 90일 프리셋과 사용자 지정 범위를 제공한다. (원본: 7-statistics §2.1)
- REQ-STATS-004 WHEN 사용자가 기간을 고르지 않으면 THE SYSTEM SHALL 최근 7일을 기본으로 집계한다. (원본: 7-statistics §2.1)
- REQ-STATS-005 WHEN 사용자가 워크플로우 필터에서 특정 워크플로우를 고르면 THE SYSTEM SHALL 집계를 그 워크플로우로 좁힌다. (원본: 7-statistics §2.1)
- REQ-STATS-006 WHEN 요약을 보여 주면 THE SYSTEM SHALL 총 실행 횟수와 직전 같은 길이 기간 대비 증감률을 함께 보인다. (원본: 7-statistics §2.2)
- REQ-STATS-007 WHEN 평균 전체 경과를 계산하면 THE SYSTEM SHALL 상태가 `completed` 인 실행만 넣는다. (원본: 7-statistics R-0)
- REQ-STATS-008 WHEN 통계를 보여 주면 THE SYSTEM SHALL 워크플로우별 평균 전체 경과를 제공한다. (원본: NAV-ST-03)
- REQ-STATS-009 WHEN 실행 추이 차트를 보이면 THE SYSTEM SHALL 기간 안 일자별 실행 횟수를 성공·실패·취소로 나눈 스택 막대로 보인다. (원본: 7-statistics §2.3)
- REQ-STATS-010 WHEN 오류 분포 차트를 보이면 THE SYSTEM SHALL 실패 실행을 워크플로우별로 나눈 비율을 파이 또는 도넛 차트로 보인다. (원본: NAV-ST-04)
- REQ-STATS-011 WHEN 오류 분포 API 를 부르면 THE SYSTEM SHALL 실패 건수 내림차순으로 상위 20개 워크플로우를 돌려준다. (원본: 7-statistics §3)
- REQ-STATS-012 WHEN 상위 워크플로우 차트를 보이면 THE SYSTEM SHALL 실행 횟수 기준 상위 10개 워크플로우를 수평 막대로 보인다. (원본: 7-statistics §2.3)
- REQ-STATS-013 WHEN 워크플로우 필터로 특정 워크플로우를 고르면 THE SYSTEM SHALL 그 워크플로우의 노드별 평균 전체 경과와 에러율을 보인다. (원본: NAV-ST-05)
- REQ-STATS-014 WHEN 노드별 통계를 보이면 THE SYSTEM SHALL 평균 전체 경과가 가장 긴 노드를 병목으로 강조한다. (원본: 7-statistics §2.4)
- REQ-STATS-015 WHEN LLM 토큰 사용량을 보이면 THE SYSTEM SHALL 모델 프로바이더별·모델별 입력 토큰과 출력 토큰을 나눠 보인다. (원본: NAV-ST-06)
- REQ-STATS-016 WHEN LLM 토큰 사용량을 보이면 THE SYSTEM SHALL 공개 가격 기준 예상 비용을 참고용으로 함께 보인다. (원본: 7-statistics §2.5)
- REQ-STATS-017 WHEN LLM 토큰 사용량을 보이면 THE SYSTEM SHALL 기간 안 일별 토큰 사용량 추이를 차트로 보인다. (원본: 7-statistics §2.5)
- REQ-STATS-018 WHEN 사용자가 CSV 내보내기를 고르면 THE SYSTEM SHALL 통계 데이터를 CSV 파일로 내려준다. (원본: NAV-ST-07)
- REQ-STATS-019 WHEN 사용자가 JSON 내보내기를 고르면 THE SYSTEM SHALL 통계 요약 데이터를 JSON 파일로 내려준다. (원본: NAV-ST-07)
- REQ-STATS-020 WHEN 통계 API 가 쿼리를 받으면 THE SYSTEM SHALL `period`·`workflowId`·`startDate`·`endDate` 를 camelCase 이름으로 받는다. (원본: 7-statistics §3)
- REQ-STATS-021 WHEN `period` 가 `custom` 이면 THE SYSTEM SHALL `startDate`·`endDate` 로 집계 범위를 정한다. (원본: 7-statistics §2.1)
- REQ-STATS-022 WHEN 사용자가 SOP 탭을 열면 THE SYSTEM SHALL 현재 워크스페이스에서 고른 기간의 SOP 제품 지표 전부와 지표 정의 버전을 보인다
- REQ-STATS-023 WHEN 사용자가 SOP 탭에서 절차집을 고르면 THE SYSTEM SHALL 그 절차집의 턴만 집계하고 고르지 않으면 워크스페이스의 모든 절차집을 집계한다
- REQ-STATS-024 WHEN SOP 통계를 집계하면 THE SYSTEM SHALL dry-run 실행을 빼고 리포트 명령 `report:sop-metrics` 와 같은 정의로 계산한다
- REQ-STATS-025 IF SOP 지표에 분모나 표본이 없어 값이 비면 THE SYSTEM SHALL 0 과 다른 「값 없음」으로 보인다
- REQ-STATS-026 WHEN 고른 기간에 미판정이 있으면 THE SYSTEM SHALL 미판정 건수를 위반 건수와 따로 보이고 위반이 0건이어도 문제가 없다고 표시하지 않는다
- REQ-STATS-027 WHEN SOP 탭에 위반 목록을 보이면 THE SYSTEM SHALL 위반 종류와 실행 · 노드 실행 · 이벤트 id 만 싣고 항목에서 실행 상세로 이동하게 한다
- REQ-STATS-028 IF SOP 통계의 사용자 지정 기간이 90일보다 길면 THE SYSTEM SHALL 400 `VALIDATION_ERROR` 로 거부한다
- REQ-STATS-029 WHEN 사용자가 SOP 탭에서 내보내기를 고르면 THE SYSTEM SHALL 화면에 보이는 SOP 리포트를 JSON 파일로 내려준다
- REQ-STATS-030 WHEN 통계 API 의 `startDate` 나 `endDate` 에 날짜만 오면 THE SYSTEM SHALL 워크스페이스 시간대로 시작일은 그날 0시부터, 종료일은 다음 날 0시 전까지 집계한다
- REQ-STATS-031 WHEN 일별 실행 추이나 일별 토큰 사용량을 집계하면 THE SYSTEM SHALL 워크스페이스 시간대의 날짜로 묶는다
- REQ-STATS-032 IF `startDate` 나 `endDate` 가 달력에 없는 날짜이거나 받는 형식이 아니면 THE SYSTEM SHALL 400 `VALIDATION_ERROR` 로 거부한다
- REQ-STATS-033 WHEN 통계 화면을 보이면 THE SYSTEM SHALL 날짜를 나누는 기준 시간대를 함께 보인다

## 지표 정의

대시보드 · 통계 · 알림 규칙이 함께 쓰는 실행 지표다. 이름이 같은 지표는 같은 식으로 계산한다.

| 지표 | 정의 | 쓰는 곳 |
| --- | --- | --- |
| 성공률(success rate, `successRate`) | 완료(`completed`) 실행 수 ÷ 기간 안 전체 실행 수 × 100. 분모에는 상태와 상관없이 기간 안의 모든 실행이 들어간다(실행 중·대기 중·취소됨 포함) | 대시보드 성공률 카드(최근 7일), 통계 요약 |
| 실패율(failure rate) | 실패(`failed`) 실행 수 ÷ 기간 안 전체 실행 수 × 100. 취소된(`cancelled`) 실행은 실패로 세지 않고 분모에만 들어간다. 실행이 없으면 0 이다 | 통계 요약, [알림 규칙](CLE-OBS-NOTIFY-RULES.md)의 `failure_rate`(최소 표본은 그 문서가 정한다) |
| 평균 전체 경과(average total elapsed) | 완료(`completed`) 실행의 `duration_ms`(전체 경과) 평균. 입력 대기 시간이 들어간다. 단위는 밀리초다. 실행이 없으면 0 이다 | 대시보드 요약 응답(`avgExecutionTime`), 통계 요약(`avgDurationMs`), 상위 워크플로우 집계 |
| 노드 평균 전체 경과 | 노드 실행의 `node_execution.duration_ms` 평균. 폼 · 버튼 · AI 멀티턴처럼 입력을 기다리는 노드는 대기 시간이 들어간다. 컨테이너(Loop · ForEach · Map)와 Parallel 노드는 본문 · 병렬 분기까지 포함한 노드 전체 시간이다 | 통계 노드별 통계(`avgDurationMs`) |
| 증감률 | 직전 같은 길이 구간 대비 총 실행 수의 변화율(%). 직전 구간이 0건이면 값이 없다(`null`) | 대시보드 `runs7dChangePercent`, 통계 `totalExecutionsChangeRate` |

- 성공률과 실패율을 더해도 100%보다 작을 수 있다. 취소된 실행과 아직 끝나지 않은 실행은 분모에만 들어간다.
- 평균 전체 경과의 `completed` 한정은 요약과 상위 워크플로우 두 집계에 걸린다. 노드 평균 전체 경과는 상태와 상관없이 `node_execution.duration_ms` 가 있는 행을 모두 평균한다.
- 증감률은 두 화면 모두 소수 둘째 자리로 반올림한다.

## 화면

탭은 「실행」(기본)과 「SOP」 둘이다. 고른 탭은 주소의 쿼리 `tab=sop` 으로 남아 새로 고치거나 링크로 열어도 같다. 기간 필터는 두 탭이 함께 쓴다. 아래 표부터 [데이터 내보내기](#데이터-내보내기)까지는 실행 탭이다.

| 영역 | 위치 | 들어가는 요소 | 동작 |
| --- | --- | --- | --- |
| 머리 | 맨 위 | 제목, 기간 필터, 워크플로우 필터, 기준 시간대 한 줄 | 필터를 바꾸면 모든 집계를 다시 불러온다 |
| 요약 카드 | 머리 아래, 가로 4개 | 총 실행(Total Runs), 성공률(Success Rate), 실패율(Failure Rate), 평균 전체 경과(Avg Total Elapsed) | 읽기 전용 |
| 실행 추이 | 요약 아래, 전체 폭 | 일자별 스택 막대 차트 | 읽기 전용 |
| 오류 분포 · 상위 워크플로우 | 실행 추이 아래, 2열 | 왼쪽 파이·도넛 차트, 오른쪽 수평 막대 차트 | 읽기 전용 |
| LLM 토큰 사용량 | 맨 아래, 전체 폭 | 프로바이더·모델·토큰·예상 비용 표, 일별 추이 차트, 내보내기 메뉴 | 내보내기 형식 선택 |
| 노드별 통계 | 워크플로우 필터로 특정 워크플로우를 골랐을 때 | 노드별 평균 전체 경과·에러율, 병목 노드 강조 | 읽기 전용 |

### 필터

| 필터 | 옵션 |
| --- | --- |
| 기간 | 오늘(`1d`), 최근 7일(`7d`, 기본), 최근 30일(`30d`), 최근 90일(`90d`). 프리셋 버튼과 사용자 지정 범위 선택기를 모두 제공한다. 백엔드 `QueryStatisticsDto` 의 `period` 는 `1d`·`7d`·`30d`·`90d`·`custom` 이다. `custom` 은 `startDate`·`endDate` 와 함께 쓴다 |
| 워크플로우 | 전체 또는 특정 워크플로우. 실행 탭에만 있다 |
| 절차집 | 전체 또는 특정 절차집. SOP 탭에서 워크플로우 필터 자리에 둔다 |

### 요약 카드

| 카드 | 내용 |
| --- | --- |
| Total Runs | 선택 기간의 총 실행 횟수. 직전 같은 길이 기간 대비 증감률(`totalExecutionsChangeRate`)을 함께 보인다(`StatisticsSummaryDto` 필드를 프런트엔드 카드가 그린다) |
| Success Rate | 성공률(%). 정의는 [지표 정의](#지표-정의) |
| Failure Rate | 실패율(%). 화면이 응답의 `failedCount`·`totalExecutions` 로 계산한다. 정의는 [지표 정의](#지표-정의) |
| Avg Total Elapsed | 평균 전체 경과. 정의는 [지표 정의](#지표-정의) |

### 차트

| 차트 | 내용 |
| --- | --- |
| 실행 추이(Executions Over Time) | 기간 안 일자별 실행 횟수. 성공(초록)·실패(빨강)·취소(회색)의 스택 막대 차트. 아직 끝나지 않은 실행은 막대에 없다 |
| 오류 분포(Error Distribution) | 실패 건수의 **워크플로우별** 비율(파이·도넛 차트). `GET /api/statistics/errors` 가 실패 실행을 워크플로우별로 집계(`workflowId`·`workflowName`·`errorCount`·`lastErrorAt`)하고 차트는 `workflowName` 을 분류 키로 쓴다. 에러 유형이나 에러 코드별 분류가 아니다 |
| 상위 워크플로우(Top Workflows) | 실행 횟수 기준 상위 워크플로우(수평 막대 차트). 현재 구현의 API 응답에는 워크플로우별 성공률과 평균 전체 경과도 들어 있다 |

### 노드별 통계

워크플로우 필터로 특정 워크플로우를 골랐을 때 보인다.

| 항목 | 내용 |
| --- | --- |
| 노드별 평균 전체 경과(Avg Total Elapsed) | 워크플로우 안 각 노드의 `duration_ms` 평균. 정의는 [지표 정의](#지표-정의) |
| 노드별 에러율 | 노드별 실패 비율 |
| 병목 노드 표시 | 평균 전체 경과가 가장 긴 노드를 강조한다 |

### LLM 토큰 사용량

| 항목 | 내용 |
| --- | --- |
| 모델 프로바이더별 토큰 사용량 | 입력·출력 토큰을 나눠 보인다 |
| 모델별 토큰 사용량 | 모델별 상세 |
| 예상 비용 | 공개 가격 기준 추정 비용(참고용). 단가표와 비용 계산은 [LLM 사용량 기록](../CLE-AI/CLE-AI-USAGE.md) 이 정한다 |
| 일별 추이 | 기간 안 일별 토큰 사용량 추이 차트 |

### 데이터 내보내기

| 형식 | 내용 |
| --- | --- |
| CSV | 원문은 실행 내역의 행 단위 원시 데이터로 정한다. 현재 구현과 정의가 갈린다. [미결 사항](#미결-사항) 참조 |
| JSON | 통계 요약 데이터. 현재 구현은 요약·일자별 추이·워크플로우별 실패 집계·상위 워크플로우를 한 파일(`statistics-<period>.json`)에 담는다 |

### SOP 탭

SOP 에이전트 노드의 운영 품질을 보인다. 지표의 정의와 기간에 넣는 규칙은 [제품 지표](../CLE-SOP/CLE-SOP-EVAL-METRIC.md#제품-지표)가 정한다. 화면은 API 가 돌려준 값을 다시 계산하지 않고 표시만 한다.

| 영역 | 내용 |
| --- | --- |
| 1단계 위반 | 위반 건수 합계와 종류별 건수. 1건이라도 있으면 경고로 표시한다. 미판정이 있으면 건수를 옆에 따로 보이고 「판정하지 못한 이벤트가 있어 0건으로 볼 수 없다」는 안내를 붙인다 |
| 요약 카드 | 대화 수(끝난 대화 수), 자동 완결률, 확인 없는 상태 변경 비율(절차 준수율의 계산값), 범위 밖 비율, AI 작성 값 비율, 대화당 비용. 비율은 분자 · 분모도 함께 보인다. 비용이 비어 있는 LLM 호출이 있으면 그 수를 함께 보인다 |
| 처리 넘김 사유 | 사유별 대화 수와 끝난 대화 대비 비율. 사유 이름은 절차 추적 탭과 같은 라벨을 쓴다 |
| 도구 호출 | 도구 계약 · operation 별 호출 수, 실패율, 에러 분류별 실패 수, p95 지연 |
| 위반 목록 | 위반 종류와 실행 · 노드 실행 · 이벤트 id. 최대 200건이고 넘으면 잘렸다고 표시한다. 항목을 누르면 그 실행의 상세로 이동한다. 고객 식별값과 인자 값은 싣지 않는다 |
| 집계 기준 | 실제로 집계한 시작 · 끝 시각, 지표 정의 버전, dry-run 실행을 뺐다는 안내. 지운 필드 때문에 지표에서 뺀 것이 있으면 그 수 |

- **값 없음**: 분모가 0 인 비율과 표본이 없는 지연 · 비용은 「—」로 보인다. 0% 나 0ms 로 바꾸지 않는다.
- **빈 기간**: 기간에 대화가 없으면 지표 대신 빈 상태 안내를 보인다.
- **기간**: 최대 90일이다. 프리셋은 모두 이 안이다. 사용자 지정 범위가 90일보다 길면 화면이 조회하지 않고 안내한다. 사용자 지정 범위는 실행 탭과 같이 읽고 종료일 당일도 집계에 든다([기간 해석](#기간-해석)).
- **내보내기**: SOP 탭에서는 화면이 받은 리포트를 `sop-metrics-<period>.json` 으로 저장한다. CSV 는 없다. 실행 탭의 통계 데이터를 내려주지 않는다.
- **권한**: 다른 통계와 같다. 워크스페이스 멤버면 누구나 본다.

## 기간 해석

실행 탭의 모든 집계와 내보내기, LLM 토큰 사용량, SOP 탭, 절차집의 [보강함](../CLE-SOP/CLE-SOP-INBOX.md)은 기간을 같은 방법으로 읽는다. 하루는 워크스페이스 시간대로 나눈다. 워크스페이스 시간대는 `settings.timezone` 이고 값이 없거나 올바르지 않으면 제품 기본 시간대다([기본 시간대](../CLE-ACCT/CLE-ACCT-WS.md#기본-시간대)). 서버가 이 값을 읽으므로 요청에 시간대를 싣지 않는다.

| 요청 값 | 시작 | 끝 |
| --- | --- | --- |
| 날짜(`2026-12-25`) | 그날 0시부터 | 다음 날 0시 전까지. 종료일 당일이 모두 들어간다 |
| 시각(`2026-12-25T09:00:00Z`) | 그 시각부터 | 실행 탭은 그 시각까지 넣고 SOP 탭과 보강함은 그 시각을 뺀다 |
| 종료일이 없는 `custom` | 시작일 규칙대로 | 요청한 때까지 |
| 프리셋 | 끝에서 1 · 7 · 30 · 90일 전부터 | 요청한 때까지. `endDate` 를 함께 보내면 그 끝을 쓴다 |

- **같은 날**: 시작일과 종료일이 같으면 그 하루를 집계한다.
- **서머타임**: 시간대에 서머타임이 있으면 하루가 23시간이나 25시간인 날이 있다. 0시가 없는 날은 그날의 첫 시각부터 센다.
- **형식**: 날짜는 `YYYY-MM-DD` 다. 시각은 그 뒤에 시각을 붙인 ISO 8601 이고 시간대(`Z` · `+09:00`)를 붙인다. 시간대가 없는 시각은 서버 프로세스의 시간대로 읽으므로 외부 호출은 시간대를 붙인다. 연도나 연월만 적은 값, 주 번호 · 연중 일수로 적은 값은 받지 않는다.
- **일별 집계**: 실행 추이, 일별 토큰 사용량, CSV 의 `date` 는 워크스페이스 시간대의 날짜다. 프리셋은 0시에 시작하지 않으므로 첫날 값은 그날의 일부다. 요청할 때 집계하므로 워크스페이스 시간대를 바꾸면 지난 날짜의 값도 새 시간대로 다시 나뉜다.
- **SOP 탭과 보강함의 90일 상한**: 시작일과 종료일이 모두 날짜면 두 날을 넣어 센 날 수가 90일까지다. 하나라도 시각이거나 종료일이 없으면 구간 길이가 90 × 24시간까지다.
- **화면**: 필터 아래에 기준 시간대의 이름을 보인다. 두 탭과 보강함에 같은 줄을 둔다.
- **리포트 명령과의 차이**: `report:sop-metrics` 는 `--from` · `--to` 의 날짜를 UTC 0시로 읽고 `--to` 날짜를 넣지 않는다. 같은 날짜를 적어도 화면과 구간이 다르다. 화면의 값과 대조할 때는 응답의 `scope.from` · `scope.to` 를 그대로 넣는다.

## API

응답은 공통 응답 봉투(`{ "data": ... }`)로 감싼다([HTTP API 규약](../CLE-API/CLE-API-CONV.md)). `/export` 만 봉투 없이 파일 내용을 그대로 보낸다([파일 내려받기 응답](../CLE-API/CLE-API-CONV-RESP.md#56-파일-내려받기-응답)). 에러는 `/export` 도 봉투를 쓴다.

| 메서드 | 경로 | 설명 |
| --- | --- | --- |
| GET | `/api/statistics/summary` | 요약 카드 데이터(쿼리 `period`, `workflowId`) |
| GET | `/api/statistics/executions` | 기간 안 일자별 실행 집계 |
| GET | `/api/statistics/errors` | **워크플로우별** 실패 집계. 실패 건수 내림차순, 상위 20건 |
| GET | `/api/statistics/top-workflows` | 실행 횟수 기준 상위 10개 워크플로우 |
| GET | `/api/statistics/node-stats` | 노드별 통계(쿼리 `workflowId`) |
| GET | `/api/statistics/llm-usage/summary` | LLM 토큰 사용량 요약. 모델 프로바이더 × 모델별 합계와 추정 비용 |
| GET | `/api/statistics/llm-usage/timeseries` | LLM 토큰 사용량 시계열. 일자 × 모델 프로바이더별. 응답 `data` 는 `LlmUsageTimeseriesItemDto` 배열이다(`{ items: [...] }` 래퍼 없음) |
| GET | `/api/statistics/export` | 데이터 내보내기(쿼리 `format=csv` 또는 `json`) |
| GET | `/api/statistics/sop` | SOP 제품 지표 리포트. 리포트 명령 `report:sop-metrics` 의 출력과 같은 구조다 |

`/sop` 을 뺀 엔드포인트는 쿼리 파라미터 `QueryStatisticsDto`(`period`·`workflowId`·`startDate`·`endDate`)를 함께 쓴다.

`startDate` · `endDate` 가 달력에 없는 날짜(`2026-02-30`)이거나 받는 형식이 아니면 모든 엔드포인트가 400 `VALIDATION_ERROR` 로 거부한다. `details[].field` 에 그 필드가, `details[].code` 에 `INVALID_FIELD` 가 온다. 형식은 [기간 해석](#기간-해석)에 있다.

`/sop` 은 `period`·`startDate`·`endDate`·`procedureBookId`(UUID)를 받는다. 다른 엔드포인트와 규칙이 다른 점은 다음과 같다.

- `workflowId` 는 받지 않는다. 보내면 400 `VALIDATION_ERROR` 다.
- `period=custom` 의 범위가 90일보다 길면([기간 해석](#기간-해석)) 400 `VALIDATION_ERROR`(`details[].field='startDate'`, `details[].code='INVALID_FIELD'`)다.
- 집계 구간은 시작 시각을 넣고 끝 시각을 뺀다([제품 지표](../CLE-SOP/CLE-SOP-EVAL-METRIC.md#제품-지표)). 실제로 쓴 시각을 응답의 `scope.from`·`scope.to` 에 싣는다.
- `procedureBookId` 가 없는 절차집이나 다른 워크스페이스의 절차집이면 에러가 아니라 대화 0건인 리포트를 돌려준다. 두 경우를 구분하지 않는다.

## 읽는 데이터

통계는 자기 테이블이 없다. 다른 도메인이 쌓은 행을 읽어 집계만 한다.

| 원천 테이블 | 집계 |
| --- | --- |
| `execution` | 전체·완료·실패·취소 실행 수, 성공률, 평균 전체 경과 |
| `node_execution` | 노드별 실행 횟수·평균 전체 경과·에러율 |
| `llm_usage_log` | 모델·기간별 토큰과 비용([LLM 사용량 기록](../CLE-AI/CLE-AI-USAGE.md)) |
| `workflow` | 워크스페이스 범위 필터와 워크플로우 이름 join |
| `sop_trace_event` | SOP 제품 지표([제품 지표](../CLE-SOP/CLE-SOP-EVAL-METRIC.md#제품-지표)). dry-run 은 `execution.dry_run` 으로 가리고 비용은 `llm_usage_log` 에서 더한다 |

`integration` 테이블은 읽지 않는다. 같은 실행 수와 LLM 사용량을 OTel 메트릭으로도 볼 수 있지만 역할이 다르다. 통계 API 가 제품 분석과 과거 추세의 기준이다([로깅과 헬스 체크](CLE-OBS-LOGGING.md)).

## 미결 사항

- **CSV 내보내기의 내용**: 옮기기 전 화면 정의는 CSV 를 실행 내역의 행 단위 원시 데이터로 정한다. 현재 구현(`statistics.service.ts` 의 `exportData`)은 일자별 집계 행(`date,total,completed,failed,cancelled`)을 낸다. 실행 한 건마다 한 행을 내는 원문대로 구현할지, 일자별 집계를 CSV 정의로 바꿀지 결정이 필요하다. 이 결정 전까지 머리 줄 구현 상태는 「부분 구현」이다(REQ-STATS-018).

## 구현 위치

- `codebase/frontend/src/app/(main)/w/[slug]/statistics/page.tsx`
- `codebase/frontend/src/components/statistics/**`
- `codebase/backend/src/modules/statistics/**`
- SOP 지표 계산: [제품 지표 「구현 위치」](../CLE-SOP/CLE-SOP-EVAL-METRIC.md#구현-위치)

## Rationale

### 평균 실행 시간은 완료된 실행만 집계한다

결정일: 2026-08-15

`avgExecutionTime`(대시보드)과 `avgDurationMs`(통계 요약, 상위 워크플로우)는 예전에 `duration_ms IS NOT NULL` 로만 걸렀다. 취소·타임아웃 종료 경로가 이 컬럼을 비워 두어 우연히 빠졌을 뿐이다. EIA 종결 이벤트에 `durationMs` 를 싣기 시작하면서 그 다섯 경로가 값을 채운다([EIA 알림 웹훅 §종결 이벤트 필드 집합](../CLE-IX/CLE-EIA-NOTIFY.md#종결-이벤트-필드-집합)). 필터가 없으면 입력 대기 중 취소(상한 24.8일)의 **대기 시간**이 평균에 들어간다.

`completed` 만 남긴 이유: `finalizeStalledExhausted` 가 `FAILED` 로 끝나서 실패 상태도 오염된다. 오염되지 않은 상태는 `completed` 하나뿐이다.

이 결정으로 예전에 들어가던 정상 실패와 사용자 중단(stop) 취소의 실제 소요 시간도 평균에서 빠진다.

### 평균은 「전체 경과」로 부른다

결정일: 2026-11-14

- 2026-11-14 부터 실행 화면의 「실행 시간」은 입력 대기를 뺀 순수 실행 시간(`activeRunningMs`)이고 「전체 경과」는 `duration_ms` 다([실행 내역](../CLE-EXEC/CLE-EXEC-HISTORY.md#api)). 이 문서의 평균은 `duration_ms` 평균인데 이름이 「평균 실행 시간」이라 새 용어와 기준이 갈렸다.
- 값은 그대로 두고 이름과 라벨만 「평균 전체 경과」로 바꿨다. 완료(`completed`) 실행만 넣으므로 입력 대기 중 취소 · 시간 초과의 긴 대기는 이미 빠져 있고 기존 수치의 뜻이 그대로 이어진다. 응답 필드 이름(`avgExecutionTime` · `avgDurationMs`)도 그대로다.
- 기각한 대안: 값을 순수 실행 시간(`active_running_ms`) 평균으로 바꾸고 「평균 실행 시간」을 유지한다. 사용자에게 보이는 수치가 바뀌고, 측정되지 않은 0(V083 이전 실행 등)을 평균에서 빼는 규칙을 새로 정해야 한다.

### 성공률 분모는 기간 안 전체 실행 수다

성공률 분모는 상태와 상관없는 기간 안 전체 실행 수다(실행 중·대기 중·취소됨 포함). 초기 대시보드 명세 초안은 분모를 `completed + failed` 로 적었지만 채택하지 않았다. "최근 활동 대비 성공 비율" 이라는 카드의 뜻에 맞게 진행 중·취소 건도 분모에 넣는다.

### 취소는 실패로 세지 않는다

결정일: 2027-01-01 (NERV Task `CLE-T-HH38FW`)

- **고친 문제**: 통계 요약의 실패율은 실패와 취소를 더해서 셌고 알림 규칙은 실패만 셌다. 통계를 보고 임계치를 정하면 취소가 많은 워크스페이스에서는 두 값이 어긋났다.
- **실패만 세는 이유**: 취소에는 사람이 일부러 멈춘 실행이 들어간다. 멈춘 실행이 많다고 실패율이 오르면 워크플로우에 문제가 있다고 읽힌다.
- **상태만 본다**: `cancelled` 에는 재개 실패나 큐 대기 초과처럼 시스템 사유로 끝난 실행도 있다. 사유를 나누지 않고 모두 실패로 세지 않는다. 취소 건수는 실행 추이 차트에서 본다.
- **분모는 그대로다**: 성공률과 분모가 같아야 두 값을 나란히 볼 수 있다.
- **달라지는 값**: 취소가 있는 기간은 지난 기간까지 실패율이 전보다 낮게 나온다. 건수와 API 응답은 바뀌지 않는다.

### LLM 사용량 API 를 `summary` 와 `timeseries` 두 엔드포인트로 나눈다

LLM 토큰 사용량 위젯에는 집계 축이 다른 두 뷰가 있다. 표는 모델 프로바이더 × 모델 축의 기간 합계(추정 비용 포함)이고 추이 차트는 일자 × 모델 프로바이더 축의 시계열이다. 한 엔드포인트로 합치면 한쪽 뷰만 갱신해도 다른 축의 집계를 다시 계산해 보내야 하고 클라이언트가 한 응답을 두 축으로 다시 집계해야 한다. 그래서 다른 차트(`/executions`, `/errors`, `/top-workflows`)처럼 엔드포인트를 나눠 위젯마다 따로 불러오고 캐시한다.

### 쿼리 파라미터를 camelCase `workflowId` 로 둔다

쿼리 파라미터가 NestJS `QueryStatisticsDto` 프로퍼티에 이름 그대로 바인딩된다. DTO·응답 본문과 같은 camelCase 로 맞추면 이름 변환 계층이 필요 없다. snake_case 쿼리(`workflow_id`)를 받으면 응답(camelCase)과 표기가 갈라져 프런트엔드 호출부에서 섞어 쓰는 실수가 생긴다.

### 오류 분포를 에러 유형이 아니라 워크플로우별 실패로 집계한다

이 화면의 진단 단위는 "어느 워크플로우가 자주 실패하는가" 다. 사용자가 할 행동(그 워크플로우의 실행 내역에 들어가 원인 확인)이 워크플로우 단위이기 때문이다. 에러 유형·코드 축은 노드와 통합마다 형식이 달라 안정된 분류 축이 되지 못한다. 개별 실패의 원인 분석은 [실행 내역](../CLE-EXEC/CLE-EXEC-HISTORY.md) 의 실행 상세가 맡는다. 그래서 `GET /api/statistics/errors` 는 `workflowName` 을 분류 키로 집계한다.

### 사전 집계 테이블을 두지 않는다

지금 워크스페이스 규모에서는 요청마다 원본 테이블을 집계해도 충분하다. 대시보드는 `workflow`·`execution` 을, 통계는 여기에 `node_execution`·`llm_usage_log` 를 더 읽는다. 데이터가 커지면 시간 단위 사전 집계 테이블(`statistics_hourly`)을 두고 일일 배치로 채우는 방향을 검토한다.

### 노드 평균도 「전체 경과」로 부른다

결정일: 2026-11-14

- 노드별 통계의 평균(응답 필드 `avgDurationMs`)은 `node_execution.duration_ms` 평균이다. 폼 · 버튼 · AI 멀티턴처럼 입력을 기다리는 노드는 재개할 때 `duration_ms = finished_at − started_at` 으로 저장한다(`form-interaction.service.ts` · `button-interaction.service.ts` · `ai-turn-orchestrator.service.ts`). `started_at` 은 노드가 대기에 들어간 시각이라 입력 대기 시간이 값에 들어간다.
- 실행 화면의 「실행 시간」은 입력 대기를 뺀 시간이다([실행 내역](../CLE-EXEC/CLE-EXEC-HISTORY.md#api)). 그래서 요약 · 상위 워크플로우 평균처럼 노드 평균도 「평균 전체 경과」(영문 라벨 Avg Total Elapsed)로 부른다. 값 · 계산식 · 응답 필드 이름(`avgDurationMs`)은 그대로다.
- 기각한 대안: 「평균 실행 시간」을 유지한다. 입력 대기 노드는 대기 시간이 들어가서 실행 화면의 「실행 시간」과 기준이 갈린다.
- 기각한 대안: 값을 순수 실행 시간으로 바꾼다. 노드 실행 기록에는 입력 대기를 뺀 시간을 따로 저장하지 않아서 새 컬럼과 측정 코드가 필요하다.
- 컨테이너(Loop · ForEach · Map)와 Parallel 노드의 `duration_ms` 는 2026-11-15 부터 본문 · 병렬 분기까지 포함한 노드 전체 시간이다(NERV Task CLE-T-JXD0W5, [컨테이너 실행](../CLE-EXEC/CLE-EXEC-CONTAINER.md#노드-실행-행은-본문이-끝난-뒤-한-번-마감한다)). 그 전 실행의 행은 핸들러 실행 시간이라 기간에 걸친 평균은 섞인 값이다.

### SOP 지표는 통계 화면의 탭으로 두고 요청할 때 계산한다

결정일: 2026-12-25

- **자리**: SOP 지표는 기간을 골라 추세와 품질을 보는 화면이라 통계와 쓰임이 같다. 기간 필터와 조회 권한도 그대로 쓴다. 다만 집계 단위가 워크플로우가 아닌 절차집이라 탭을 나누고 필터를 바꾼다.
- **엔드포인트 하나**: 이 문서는 축이 다른 집계의 엔드포인트를 나눈다([LLM 사용량 API](#llm-사용량-api-를-summary-와-timeseries-두-엔드포인트로-나눈다)). SOP 지표는 하나로 둔다. 모든 지표가 같은 이벤트를 한 번 읽어 나오므로 나누면 같은 조회를 되풀이한다. 응답을 리포트 명령과 같은 구조로 두면 두 값이 갈리지 않는지 그대로 대조할 수 있다.
- **요청 시 계산과 90일 상한**: 위의 [사전 집계 테이블을 두지 않는다](#사전-집계-테이블을-두지-않는다)를 따른다. 잰 시간과 다시 검토할 기준은 [제품 지표의 결정](../CLE-SOP/CLE-SOP-EVAL-METRIC.md#지표는-요청할-때-계산하고-기간에-상한을-둔다)에 있다.
- **지표 이름**: 정의 문서의 「절차 준수율」은 위반 쪽으로 세어 0 이 가장 좋은 값이다. 화면에 그 이름과 0% 를 함께 보이면 하나도 지키지 않았다고 읽히므로 「확인 없는 상태 변경 비율」로 보인다.
- **미판정**: 미판정이 있는 기간은 위반 0건 기준을 채운 것으로 보지 않는다([1단계 위반](../CLE-SOP/CLE-SOP-EVAL-METRIC.md#1단계-위반)). 0건만 크게 보이면 문제가 없다고 읽히므로 따로 보인다.
- **없는 절차집에 빈 리포트를 준다**: 이 값은 저장하지 않는 조회 필터다. 집계는 늘 워크스페이스로 먼저 거르므로 다른 워크스페이스의 데이터가 나오지 않는다. `workflowId` 필터도 없는 워크플로우면 0건을 돌려준다.

기각한 대안:

- SOP 전용 메뉴를 새로 만든다. 기간 필터와 내보내기를 한 벌 더 만들어야 하고 통계와 자리가 나뉜다.
- 내보내기를 서버의 `/export` 에 더한다. 화면이 이미 같은 리포트를 받았으므로 몇 초 걸리는 계산을 한 번 더 하게 된다.

### 하루는 워크스페이스 시간대로 나눈다

결정일: 2026-12-25

- **고친 문제**: 날짜만 온 값을 UTC 0시로 읽어 종료일 당일이 빠지고 같은 날을 고르면 0건이 나왔다. 일별 집계는 데이터베이스 세션 시간대를 따라서 환경 설정에 따라 날짜가 달라질 수 있었다.
- **워크스페이스 시간대를 쓰는 이유**: 스케줄과 AI 노드가 이미 같은 값을 쓴다. 한 워크스페이스에서 하루의 기준이 둘로 갈리지 않는다([기본 시간대의 결정](../CLE-ACCT/CLE-ACCT-WS.md#워크스페이스-시간대가-없으면-제품-기본-시간대를-쓴다)).
- **끝은 다음 날 0시 전까지로 둔다**: 23:59:59 로 만들면 마지막 1초에 시작한 실행이 빠질 수 있다.
- **구간 조건은 저장한 시각에 그대로 건다**: 시간대 변환은 날짜로 묶는 식에만 쓴다. 조건에 변환을 넣으면 시작 시각 인덱스를 쓰지 못한다.
- **시각까지 온 값은 바꾸지 않는다**: 외부 호출이 이미 그 시각을 기준으로 값을 받고 있다. 시간대가 없는 시각도 지금처럼 읽는다. 워크스페이스 시간대로 바꾸거나 400 으로 막으면 지금 되는 호출의 구간이 옮겨지거나 막힌다. 화면은 날짜만 보내므로 이 값이 생기지 않는다.
- **프리셋은 요청한 때부터 거꾸로 센다**: 「오늘」은 최근 24시간이다. 이 결정은 날짜를 고른 구간과 일별 집계에만 적용하고 프리셋의 뜻은 바꾸지 않는다.
- **리포트 명령은 UTC 를 유지한다**: 명령의 인자는 [지표 문서](../CLE-SOP/CLE-SOP-EVAL-METRIC.md#리포트-명령)가 정하고 이 결정에서 바꾸지 않았다. 시작과 끝 시각을 똑같이 넣으면 화면과 값이 같다.

기각한 대안:

- UTC 로 고정하고 화면에 안내한다. 한국 워크스페이스의 하루가 오전 9시에 바뀌어 화면의 날짜와 사용자의 하루가 다르다.
- 브라우저 시간대를 파라미터로 받는다. 같은 워크스페이스를 보는 두 사람의 값이 달라지고 외부 호출마다 기준을 따로 넘겨야 한다.

