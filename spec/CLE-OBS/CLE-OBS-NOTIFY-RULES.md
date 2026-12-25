---
id: "CLE-OBS-NOTIFY-RULES"
title: "알림 — 알림 규칙"
type: "design"
version: 4
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-OBS-NOTIFY"
ancestors: ["CLE-VISION", "CLE-OBS", "CLE-OBS-NOTIFY"]
area: "CLE-OBS"
content_hash: "12758fc92dc20a391776eaf69406e1a2e535dc340056ebe2ebad6ded43cb1cfa"
read_as: "approved_fallback"
task: "CLE-T-4ZCVS4"
source_paths: []
mirror_sha256: "1c1141731d122a9689be2461c95a0ae7536b0f6070827205e001f014d7db30a9"
etag: "sha256-cac75e9f9a8ee4dceff4a3d277948c946b3153c60030146f563644072ce2e078"
---
## 개요

이 문서는 [알림](CLE-OBS-NOTIFY.md) 의 하위 문서로 알림 규칙(Alert Rule, `AlertRule`)의 화면, API, 평가, 엔티티를 정한다. 알림 규칙은 워크스페이스 단위 규칙이다. 실행 실패율·평균 전체 경과·LLM 비용과 SOP 에이전트의 1단계 위반 건수·도구 호출 실패율이 임계치를 넘으면 인앱 알림을 보낸다. SOP 두 지표의 정의는 [제품 지표](../CLE-SOP/CLE-SOP-EVAL-METRIC.md#제품-지표)에 있다. [알림 설정](CLE-OBS-NOTIFY-SETTINGS.md) 의 이메일 토글과는 별개다(NF-OB-05).

## 알림 규칙

### 화면 (`/profile/alerts`)

| 항목 | 내용 |
| --- | --- |
| 규칙 목록 | 현재 워크스페이스의 모든 규칙. 유형(실패율·평균 전체 경과·LLM 비용·SOP 위반 건수·SOP 도구 호출 실패율), 대상, 임계치, 평가 기간, 활성 상태 열. 대상은 절차집 이름, 특정 워크플로우, 워크스페이스 전체 가운데 하나다. 멤버 누구나 볼 수 있다 |
| 생성 폼 | 관리자 이상에게만 보인다(`useHasRole("admin")`). 유형 선택, 임계치 숫자 입력, 평가 기간(ISO 8601 기간, 폼 기본값 `PT1H`). SOP 유형을 고르면 절차집 선택이 나타나고 비워 두면 워크스페이스 전체다. 임계치 기본값은 유형을 바꿀 때 함께 바뀐다. SOP 위반 건수는 0, 나머지는 10 이다 |
| 활성 토글·삭제 | 관리자 이상 전용 행 동작. 관리자 미만에게는 활성 상태를 읽기 전용 배지로만 보인다 |

### API

`codebase/backend/src/modules/alerts/` 가 제공한다.

| 메서드 | 경로 | 권한 | 설명 |
| --- | --- | --- | --- |
| GET | `/api/alerts` | 멤버 | 현재 워크스페이스의 알림 규칙 목록 |
| POST | `/api/alerts` | 관리자 이상 | 규칙 생성. 본문: `type`(`failure_rate` 실패율 %, `duration` 평균 전체 경과 ms(완료 실행의 `duration_ms` 평균. 입력 대기 시간이 들어간다), `llm_cost` 누적 LLM 비용 USD, `sop_violation` SOP 1단계 위반 건수, `sop_tool_failure_rate` SOP 도구 호출 실패율 %), `threshold`(number, 0 이상, 단위는 유형별), `window?`(ISO 8601 기간, 예 `PT1H`. 없으면 모듈 기본값), `channel?`(`in_app` 또는 `email`, 기본 `in_app`), `workflowId?`(UUID. 없으면 워크스페이스 전체 감시), `procedureBookId?`(UUID. SOP 유형만. 없으면 워크스페이스의 모든 절차집), `enabled?`(기본 `true`). `workflowId` 가 같은 워크스페이스의 워크플로우가 아니면 400 `VALIDATION_ERROR`(`details[].field='workflowId'`, `details[].code='INVALID_FIELD'`)다([참조의 소속](../CLE-PLAT/CLE-PLAT-DATA.md#참조의-소속)) |
| PATCH | `/api/alerts/:id` | 관리자 이상 | 부분 수정(`threshold`·`window`·`channel`·`enabled`). 현재 워크스페이스에 없으면 404 `ALERT_RULE_NOT_FOUND` |
| DELETE | `/api/alerts/:id` | 관리자 이상 | 영구 삭제(204 No Content). 현재 워크스페이스에 없으면 404 `ALERT_RULE_NOT_FOUND` |

- **대상과 유형**: `workflowId` 는 `failure_rate`·`duration`·`llm_cost` 에만, `procedureBookId` 는 SOP 유형 둘에만 쓴다. 어긋나면 400 `VALIDATION_ERROR` 이고 `details[]` 에 그 필드와 `INVALID_FIELD` 를 싣는다. `procedureBookId` 가 같은 워크스페이스의 절차집이 아니어도 같은 응답이다([참조의 소속](../CLE-PLAT/CLE-PLAT-DATA-REFSCOPE.md#참조의-소속)).
- **SOP 유형의 평가 기간**: 최대 7일이다. 생성과 수정에서 더 긴 값을 주면 400 `VALIDATION_ERROR`(`details[].field='window'`, `code='INVALID_FIELD'`)다. 해석할 수 없는 문자열은 다른 유형과 같이 저장되고 1시간으로 평가한다.
- `ALERT_RULE_NOT_FOUND` 는 `where: { id, workspaceId }` 로 찾으므로 다른 워크스페이스의 규칙에 접근해도 같은 404 다([에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md)).
- DTO 의 `window` 는 `@IsString` 만 검사한다. 그래서 아무 문자열이나 저장될 수 있다. 그때는 평가의 1시간 대체값이 실제 동작을 정한다(아래).
- 응답의 `threshold` 는 문자열이다. 쓰기는 `number` 로 받는다([AlertRule](#alertrule)).

### 알림 규칙 평가

```mermaid
sequenceDiagram
  autonumber
  participant Sched as BullMQ 반복 작업(5분)
  participant Q as alerts-evaluator 큐
  participant Eval as AlertsEvaluatorService
  participant PG as Postgres
  participant Noti as NotificationsService
  Sched->>Q: 작업 1개 evaluate(triggeredAt)
  Q-->>Eval: 작업 전달
  Eval->>PG: SELECT alert_rule WHERE enabled=true
  loop 규칙마다
    Eval->>PG: 평가 기간 안 지표 집계
    alt 임계치 초과이고 재발사 억제 기간이 아님
      Eval->>Noti: createMany(관리자별, in_app 또는 both)
      Eval->>PG: UPDATE alert_rule SET last_triggered_at=now
    end
  end
```

- `onModuleInit` 이 `queue.upsertJobScheduler` 로 반복 작업 **하나**를 등록한다. 이름은 `'alerts-evaluator-5min'`, 작업 이름은 `'evaluate'`, payload 는 `{ triggeredAt }` 이다. 주기는 `*/5 * * * *`(UTC)다. 규칙마다 큐에 넣지 않는다. 처리기의 `run()` 이 `enabled=true` 규칙 전체를 직접 읽어 차례로 평가한다(`alerts-evaluator.service.ts`). 큐 등록 정보는 [비동기 큐와 Redis 키 목록](../CLE-PLAT/CLE-PLAT-QUEUE.md) 에 있다.
- 지표는 `execution`(실패율, 평균 전체 경과), `llm_usage_log`(LLM 비용), `sop_trace_event`(SOP 유형 둘)에서 집계한다. `duration` 은 완료(`completed`) 실행의 `duration_ms` 평균이다(`computeAvgDuration`). 수신자인 워크스페이스 관리자는 워크스페이스 멤버에서 찾는다.
- 발사하면 알림 저장(`notificationsService.createMany`, `type=alert_<type>`, `resource_type='alert_rule'`)과 `last_triggered_at` 갱신만 한다. 감사 로그는 남기지 않는다(`dispatchBreach`).

평가와 발사의 세부 규칙:

- **최소 표본**: `failure_rate` 는 평가 기간 안 전체 실행이 **5건 미만**이면 평가하지 않는다(`computeFailureRate` 에서 `total < 5` 면 `null`). 1건 중 1건 실패가 50% 규칙을 울리지 않게 한다. 사용자에게는 "알림이 안 온다" 로 보일 수 있다.
- **초과 판정은 엄격하다**: `observed <= threshold` 면 보내지 않는다(`evaluateRule`). 임계치와 정확히 같은 관측값은 알림을 보내지 않는다.
- **평가 기간 해석**: `rule.window` 는 자체 최소 정규식 파서(`parseIso8601Duration`)로 해석한다. `P?D` 와 `PT?H?M?S` 조합을 지원한다. 해석할 수 없는 문자열이면 알리지 않고 1시간(`PT1H`)으로 평가한다.
- **채널 매핑**: 규칙의 `channel='email'` 은 발사 때 알림 채널 `both`(인앱 + 이메일)가 된다. 이메일만 보내는 경로는 없다.
- **재발사 억제**: 규칙의 `last_triggered_at` 이 평가 기간 안이면 다시 보내지 않는다(`isInCooldown`). 규칙에 상태 머신은 없고 `enabled` 토글만 있다.

### SOP 유형의 평가

| 유형 | 관측값 | 평가하지 않는 때 |
| --- | --- | --- |
| `sop_violation` | 평가 기간의 [1단계 위반](../CLE-SOP/CLE-SOP-EVAL-METRIC.md#1단계-위반) 세 종류의 건수 합. 임계치 0 이면 하나라도 있을 때 알린다 | — |
| `sop_tool_failure_rate` | 평가 기간의 모든 도구 계약 · operation 의 실패 호출 수 합 ÷ 호출 수 합 × 100 | 호출이 5건 미만 |

- 통계 화면의 SOP 탭 · 리포트 명령과 같은 계산(`buildSopMetricsReport`)을 쓴다. 그래서 dry-run 실행이 빠지고 기간은 턴 시각으로 고른다.
- 미판정은 위반 건수에 넣지 않는다. [SOP 탭](CLE-OBS-STATS.md#sop-탭)에서 본다.
- 재발사 억제 기간인 규칙은 지표를 계산하지 않고 건너뛴다. 한 번의 평가 안에서 워크스페이스 · 절차집 · 평가 기간이 같은 규칙은 계산 결과를 함께 쓴다. 다른 세 유형의 순서는 그대로다.
- 알림 본문에는 유형, 대상(절차집 id 또는 워크스페이스 전체), 평가 기간, 관측값, 임계치만 싣는다. 고객 식별값과 실행 id 는 싣지 않는다.
- **알림이 놓칠 수 있는 위반**: 턴의 이벤트는 턴이 끝날 때 저장되고 기간은 턴이 시작한 시각으로 고른다. 그래서 평가 기간보다 오래 걸린 턴이나 재발사 억제 기간이 끝나는 때에 걸친 턴은 어느 평가에도 들지 않을 수 있다. 빠짐없이 보려면 위반 로그와 SOP 탭을 쓴다.

## AlertRule

워크스페이스 단위 알림 규칙이다(V016, `procedure_book_id` 와 SOP 유형은 V162 · V163).

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| id | UUID | PK |
| workspace_id | UUID | FK → Workspace (CASCADE) |
| workflow_id | UUID? | FK → Workflow (CASCADE, 같은 워크스페이스). **NULL 이면 워크스페이스 전체 규칙**. 값이 있으면 같은 워크스페이스의 워크플로우만 가리킨다([데이터 모델 개요 §참조의 소속](../CLE-PLAT/CLE-PLAT-DATA.md#참조의-소속)) |
| procedure_book_id | UUID? | FK → ProcedureBook (CASCADE, 같은 워크스페이스). SOP 유형의 대상 절차집이다. NULL 이면 워크스페이스의 모든 절차집이다. 절차집을 지우면 규칙도 지워진다 |
| type | Enum | `failure_rate` / `duration` / `llm_cost` / `sop_violation` / `sop_tool_failure_rate` |
| threshold | Numeric(12,4) | 임계치. **응답에는 문자열로 실린다.** 엔티티를 그대로 내보내는 경로라 TypeORM 의 numeric 표현이 그대로 나간다([OpenAPI 문서화](../CLE-API/CLE-API-SWAGGER.md)). 쓰기는 `number` 를 받는다 |
| window_iso | String | 평가 기간(window, ISO 8601 기간). 기본 `PT1H` |
| channel | Enum | `in_app` / `email`. 기본 `in_app`. **`Notification.channel` 과 값 범위가 다르다.** 그쪽은 `both` 를 포함한 세 값이라 그대로 대응하지 않는다 |
| enabled | Boolean | 평가 대상 여부. 기본 true |
| last_triggered_at | Timestamp? | 마지막 발사 시각. 재발사 억제에 쓴다 |
| created_by | UUID? | FK → User (**SET NULL**). 만든 사람이 지워져도 규칙은 남는다 |
| created_at | Timestamp | 생성 시각 |
| updated_at | Timestamp | 수정 시각 |

- 인덱스: `idx_alert_rule_workspace (workspace_id)`, `idx_alert_rule_enabled (enabled) WHERE enabled = true`. 평가가 켜진 규칙만 전부 읽으므로 부분 인덱스가 그 조회를 바로 받는다.
- 발사한 알림의 유형은 `alert_` + 이 표의 `type` 이다.

### 외부 의존

| 의존 | 방향 | 내용 |
| --- | --- | --- |
| 실행·LLM 사용량 | 알림 규칙 평가가 읽음 | `execution`, `llm_usage_log` |
| SOP 추적 | 알림 규칙 평가가 읽음 | `sop_trace_event` 로 계산한 [제품 지표](../CLE-SOP/CLE-SOP-EVAL-METRIC.md#제품-지표) |
| 절차집 | 알림 규칙이 가리킴 | `procedure_book_id`. 생성할 때 소속을 검사한다 |
| 워크스페이스 | 알림 규칙 평가가 읽음 | 수신자(관리자) 조회 |

## 구현 위치

- `codebase/backend/src/modules/alerts/alerts.service.ts` (알림 규칙 CRUD)
- `codebase/backend/src/modules/alerts/alerts-evaluator.service.ts` (알림 규칙 평가)
- `codebase/backend/src/modules/sop/metrics/sop-metrics-report.ts` (SOP 유형의 지표 계산)
- `codebase/backend/migrations/V162__alert_rule_sop.sql` · `V163__alert_rule_sop_validate.sql` (`procedure_book_id` · 유형 CHECK)
- `codebase/frontend/src/app/(main)/w/[slug]/profile/alerts/**` (알림 규칙 화면)

## Rationale

### 알림 규칙 컬럼 정의를 한 곳에 둔다

결정일: 2026-08-31

V016 이 만든 `alert_rule` 의 컬럼 정의가 데이터 모델 문서에 없는데도 다른 문서는 거기 있다고 가리켰다. "컬럼이 어딘가에는 적혀 있다" 는 것은 기준이 아니고 링크만 지우는 것도 문제를 숨길 뿐이다. 그래서 엔티티 정의를 한 곳에 등재했다. 지금은 이 문서의 [AlertRule](#alertrule) 이 그 자리다.

같은 편집에서 `Notification.type` 의 닫힌 목록도 고쳤다. 평가가 실제로 넣는 `alert_failure_rate`·`alert_duration`·`alert_llm_cost` 세 값이 빠져 있어 "이 목록이 전부다" 라는 서술이 거짓이었다.

### 평가 기간을 ISO 8601 기간으로 둔다

`PT1H`, `PT15M`, `P1D` 처럼 직관적이고 시간대의 영향을 받지 않는다. 나중에 더 복잡한 기간(예: 업무 시간)이 필요해지면 표준 위에서 넓힐 수 있다. 다만 현재 구현은 외부 라이브러리가 아니라 자체 최소 정규식 파서(`parseIso8601Duration`)로 일·시·분·초 조합만 해석한다. 해석에 실패하면 `PT1H` 로 대신한다. 입력 DTO 에서 ISO 8601 형식을 검사할지는 따로 계획한다.

### `failure_rate` 에 최소 표본 5건을 둔다

평가 기간 안 실행이 아주 적으면 비율 지표는 흔들림이 크다. 1건 중 1건 실패(100%)가 50% 규칙을 울리면 알림을 믿을 수 없게 된다. 표본이 5건 미만이면 평가하지 않아 이런 흔들림을 누른다. 대가로 실행이 드문 워크플로우의 실패는 비율 규칙으로 잡히지 않을 수 있다.

### 「평균 실행 시간」을 「평균 전체 경과」로 바꿨다

결정일: 2026-11-14

`duration` 유형의 이름만 바꿨다. 값은 그대로 완료(`completed`) 실행의 `duration_ms` 평균이라 입력 대기 시간이 들어간다. 실행 화면의 「실행 시간」은 입력 대기를 뺀 시간이라 옛 이름으로는 기준이 달라 보였다. 알림 제목과 본문도 같은 이름을 쓴다(제목 「평균 전체 경과 임계값 초과」). 이름은 [통계](CLE-OBS-STATS.md) 와 [용어 사전 — 관측과 운영](../CLE-GLOSSARY-OBS.md) 을 따른다.

### SOP 유형은 둘만 더하고 제품 지표와 같은 계산을 쓴다

결정일: 2026-12-25

- **두 유형**: 1단계 위반은 0건이어야 하는 기준이라 하나라도 생기면 알아야 한다. 도구 호출 실패율은 쇼핑몰이나 외부 API 의 장애를 드러낸다. 완결률 · 범위 밖 비율 · 비용은 절차집을 고치며 추세로 보는 값이라 화면에만 둔다.
- **같은 계산**: 알림 전용 조회를 따로 쓰면 화면에는 위반이 있는데 알림이 오지 않는 식으로 두 값이 갈릴 수 있다.
- **실패율의 최소 표본 5건**: `failure_rate` 와 같은 이유다. 위반 건수는 비율이 아니라서 표본 조건을 두지 않는다.
- **미판정을 세지 않는다**: 미판정은 위반이 확인된 것이 아니라 판정할 필드가 지워진 것이다. 임계치 0 인 규칙이 확인되지 않은 일로 울리면 알림을 믿기 어렵다. 화면에서 위반과 따로 보인다.
- **평가 기간 최대 7일**: 5분마다 모든 규칙을 차례로 평가하므로 긴 기간의 계산이 쌓이면 다른 규칙이 밀린다([잰 시간](../CLE-SOP/CLE-SOP-EVAL-METRIC.md#지표는-요청할-때-계산하고-기간에-상한을-둔다)). 평가 기간은 재발사 억제 기간이기도 해서 길게 두면 다음 위반의 알림도 그만큼 늦는다.
- **억제 중에는 계산하지 않는다**: 보내지 않을 알림의 지표를 5분마다 다시 계산할 이유가 없다. 조회가 가벼운 기존 세 유형은 바꾸지 않았다.
- **절차집을 지우면 규칙도 지운다**: 참조만 비우면 워크스페이스 전체를 감시하는 규칙으로 넓어진다. 워크플로우를 지울 때와 같은 동작이다.

기각한 대안:

- 위반을 저장하는 순간에 바로 알린다. 규칙의 임계치 · 평가 기간 · 재발사 억제를 거치지 않는 경로가 하나 더 생긴다. 바로 남는 기록은 위반 로그가 맡는다.
- SOP 유형을 워크플로우로도 좁힌다. 지표를 워크플로우로 나누는 정의가 없다([제품 지표](../CLE-SOP/CLE-SOP-EVAL-METRIC.md#제품-지표)).
