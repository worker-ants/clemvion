---
id: "CLE-OBS-LOGGING"
title: "로깅과 헬스 체크"
type: "design"
version: 13
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-OBS"
ancestors: ["CLE-VISION", "CLE-OBS"]
area: "CLE-OBS"
content_hash: "a5033e66a9dd0c2b61a0cde6215624bb7203551024feab9e5a8cd620bcd426ad"
read_as: "approved_fallback"
task: "CLE-T-J1YA0X"
source_paths: ["spec/5-system/3-error-handling.md", "spec/5-system/_product-overview.md", "spec/data-flow/9-observability.md"]
mirror_sha256: "b08b468a4d2aca076fd00a4da757cea0ed6c1acd4b242598c639c0ff33d9f380"
etag: "sha256-6ad582390ec032faa58b4280c9e270f07a4b5728a1ef6f04e610eb649b7dc8b4"
---
> 구현 상태: 부분 구현 · 원문: `spec/5-system/3-error-handling.md` (§6 로깅 정책, §7 헬스 체크, Rationale 의 `Error.cause` 항목), `spec/data-flow/9-observability.md`, `spec/5-system/_product-overview.md` (§5 관측성) · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

이 문서는 서버가 운영 상태를 드러내는 방법을 정한다. 다루는 것은 다음과 같다.

- 서버 로그의 레벨·형식·마스킹, 에러를 감쌀 때 `Error.cause` 를 붙이는 기준
- 부수 기록(감사 로그, 로그인 이력, 알림 이메일 등)이 실패했을 때 주 동작을 막지 않는 방식
- 헬스 체크(health check): 준비 상태 API `/api/health` 와 생존 확인 API `/api/health/live`
- OpenTelemetry(OTel) 메트릭·트레이싱과 비즈니스 메트릭 카탈로그는 하위 문서 [메트릭과 트레이싱](CLE-OBS-LOGGING-METRICS.md) 가 맡는다
- 관측 영역 전체의 데이터 흐름(헬스 체크, 대시보드, 통계, 알림 규칙 평가, 시스템 상태)

범위 밖:

- 관측성 요구사항 목록(REQ-NFR-026, REQ-NFR-029~036): [비기능 요구사항](../CLE-PLAT/CLE-PLAT-NFR.md)
- 에러 응답 봉투와 클라이언트 처리: [에러 응답과 클라이언트 처리](../CLE-API/CLE-API-ERROR.md)
- 에러 코드 카탈로그: [에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md)
- 응답 데이터 안의 자격 증명 마스킹: [응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md)
- 큐 적체 상태 화면과 API: [시스템 상태](CLE-OBS-STATUS.md)
- 대시보드와 통계 화면: [대시보드](CLE-OBS-DASHBOARD.md), [통계](CLE-OBS-STATS.md)
- 알림 규칙과 그 평가: [알림](CLE-OBS-NOTIFY.md)
- 감사 로그와 로그인 이력의 적재: [감사 로그](CLE-OBS-AUDIT.md)

## 하위 문서

- [로깅과 헬스 체크 — 메트릭과 트레이싱](CLE-OBS-LOGGING-METRICS.md): OTel 메트릭 · 트레이싱 수집(`OTEL_ENABLED`, Prometheus 수집 주소, OTLP 엔드포인트), 비즈니스 메트릭 카탈로그와 라벨을 닫는 방법, Redis fail-open 라벨, 통계 API 와의 역할 구분과 그 Rationale. 맡는 요구사항: REQ-NFR-030(「수집」 `OTEL_ENABLED`), REQ-NFR-031(「트레이싱」), REQ-NFR-036(「비즈니스 메트릭 카탈로그」)([비기능 요구사항](../CLE-PLAT/CLE-PLAT-NFR.md) 소유)

## 관측 영역의 데이터 흐름

관측 영역은 모두 읽기 위주다. 새 행을 만드는 쪽은 다른 도메인이고 관측 영역은 그 행을 집계·평가·노출한다. 헬스 체크와 시스템 상태는 테이블을 쓰지 않는다. 알림 규칙 평가만 알림 행과 `alert_rule.last_triggered_at` 을 쓴다.

```mermaid
flowchart LR
  PG[(Postgres)] --> H[HealthController]
  RD[(Redis)] --> H
  EX[execution · workflow] --> DB[DashboardService]
  EX --> ST[StatisticsService]
  NX[node_execution] --> ST
  LU[llm_usage_log] --> ST
  SE[sop_trace_event] --> ST
  AR[alert_rule] --> AE[AlertsEvaluatorService]
  EX --> AE
  LU --> AE
  SE --> AE
  AE --> NT[인앱 알림]
  Q[(BullMQ 큐)] --> SS[SystemStatusService]
  APP[백엔드 프로세스] --> OT[OTel 메트릭 · 트레이스]
```

| 구성 요소 | 하는 일 | 기준 문서 |
| --- | --- | --- |
| 헬스 체크 | 의존성(DB·Redis) 점검. 준비 상태 API 와 생존 확인 API 를 나눈다 | 이 문서 [헬스 체크](#헬스-체크) |
| 대시보드 | 워크스페이스 첫 화면의 요약 지표(`dashboard.service.ts`) | [대시보드](CLE-OBS-DASHBOARD.md) |
| 통계 | 기간·워크플로우 필터 집계 API와 SOP 제품 지표 API(`statistics.controller.ts`) | [통계](CLE-OBS-STATS.md) |
| 알림 규칙 평가 | `alert_rule` 을 5분마다 평가해 인앱 알림을 보낸다(`alerts-evaluator.service.ts`) | [알림](CLE-OBS-NOTIFY.md) |
| 시스템 상태 | BullMQ 큐 적체 집계 | [시스템 상태](CLE-OBS-STATUS.md) |
| OTel 메트릭·트레이스 | Prometheus 수집 엔드포인트와 OTLP 트레이스 | [메트릭과 트레이싱](CLE-OBS-LOGGING-METRICS.md) |

## 로그 레벨

| 레벨 | 용도 |
| --- | --- |
| ERROR | 시스템 에러, 처리되지 않은 예외 |
| WARN | 비정상이지만 복구할 수 있는 상황(재시도, 대체 동작) |
| INFO | 주요 비즈니스 이벤트(실행 시작·완료, 로그인) |
| DEBUG | 상세 디버깅(요청·응답 데이터, 쿼리) |

## 로그 형식

운영 환경의 서버 로그는 한 줄에 JSON 객체 하나다(REQ-NFR-029). 다른 환경의 형식은 아래 「형식 고르기」가 정한다. 로거는 `AppLogger` 하나이고 NestJS `Logger` 로 남기는 모든 로그가 이 로거를 지난다.

```json
{
  "timestamp": "2026-03-26T12:00:00.000Z",
  "level": "ERROR",
  "service": "clemvion-backend",
  "requestId": "f3b6d2e0-9d4a-4b77-9d19-7a0f8f4c1e2b",
  "context": "GlobalExceptionFilter",
  "message": "Unhandled exception requestId=f3b6d2e0-9d4a-4b77-9d19-7a0f8f4c1e2b",
  "stack": "Error: Connection timeout\n    at ..."
}
```

| 필드 | 있을 때 | 내용 |
| --- | --- | --- |
| `timestamp` | 항상 | UTC ISO 8601 시각 |
| `level` | 항상 | 「로그 레벨」의 이름. 프레임워크가 남기는 `FATAL` · `VERBOSE` 도 있다 |
| `service` | 항상 | 서비스 이름. 트레이스의 서비스 이름과 같은 `OTEL_SERVICE_NAME`(기본 `clemvion-backend`) |
| `message` | 항상 | 로그 문장. 객체를 남기면 객체 그대로라 그 필드는 `message` 아래에 놓인다 |
| `context` | 로거에 이름이 있을 때 | 로그를 남긴 클래스나 기능의 이름 |
| `requestId` | HTTP 요청을 처리하는 중일 때 | 요청 ID |
| `stack` · `params` | 함께 넘겼을 때 | 스택과 추가 인자 |

필드 순서는 정하지 않는다. NestJS 가 더하는 `pid` 같은 필드도 그대로 남는다.

- **형식 고르기**: 환경 변수 `LOG_FORMAT` 이 `json` 이면 위 형식이고 `text` 면 사람이 읽는 한 줄 텍스트다. 로거는 텍스트 줄에 `requestId` 필드를 붙이지 않는다. 메시지 문장에 적은 값은 그대로 나온다. 비었거나 모르는 값이면 `NODE_ENV=production` 은 `json`, 그 밖은 `text` 다. 마스킹은 두 형식에 똑같이 적용한다.
- **요청 ID**: 요청을 받으면 본문을 읽기 전에 서버가 uuid v4 를 만든다. 그 요청을 처리하는 동안 남긴 로그와 에러 응답이 같은 값을 쓴다. 클라이언트가 보낸 요청 ID 헤더는 읽지 않는다. HTTP 요청이 아닌 일(워커, 예약 작업, WebSocket 메시지, 부팅)의 로그에는 `requestId` 가 없다. 요청을 처리하다 열린 공유 연결의 로그는 예외다(아래 Rationale).
- **요청 로그**: `LoggingInterceptor` 가 `METHOD 경로 status Nms` 를 남긴다. 쿼리 문자열은 남기지 않는다. 이름에 `token` 이 든 경로 변수와 웹훅의 `endpointPath` 는 값을 `***` 로 바꾼다.
- **범위 밖**: 별도 프로세스로 돌리는 스크립트(`dist/scripts/*`)와 데이터베이스 마이그레이션은 이 로거를 쓰지 않는다.

## 로그 마스킹

로거는 로그를 쓰기 직전에 메시지 · 스택 · 추가 인자에서 다음을 가린다.

| 대상 | 결과 |
| --- | --- |
| 응답 마스킹의 누출 패턴(`SECRET_LEAK_PATTERNS`)에 걸리는 문자열. API 키, Bearer 토큰, 비밀번호, OAuth 토큰, 접속 문자열의 비밀번호 등 | `***` |
| 객체에서 이름이 자격 증명인 필드(`password`, `apiKey`, `botToken` 등)의 문자열 · 객체 값 | `***` |
| 이메일 주소 | 로컬 파트의 첫 글자와 도메인만 남긴다(`g***@example.com`) |

개인정보 가운데 로거가 가리는 것은 이메일 주소뿐이다. 다른 개인정보는 부른 모듈이 로그에 넘기지 않는다.

크기에도 한도가 있다.

- 문자열 하나가 16,384자를 넘으면 앞부분만 남기고 잘라 낸 글자 수를 적는다.
- 객체를 가리면서 읽는 양은 글자 262,144자까지다. 항목마다 100자를 더해 센다. JSON 형식의 배열과 객체는 안쪽 항목의 몫을 열 때 한꺼번에 센다. JSON 형식은 로그 한 줄에, 텍스트 형식은 값 하나에 이 한도를 쓴다. 넘으면 그 자리에 `[Truncated]` 를 남기고 나머지는 읽지 않는다. 문자열로 남긴 로그 문장은 `stack` · `params` 보다 먼저 센다. 추가 인자가 아주 커도 문장은 남는다.
- `Map` · `Set` · `Error` 의 안쪽과 텍스트 형식의 객체는 8단계까지만 내려간다. 더 깊은 값은 `[Truncated]` 로 바꾼다.
- `Map` · `Set` · 배열은 항목 100개까지만 읽는다. JSON 형식의 객체도 필드 100개까지다. 넘으면 앞쪽만 남기고 뺀 개수를 적는다.

마스킹은 모양을 보고 가리므로 시크릿 저장소에서 푼 평문(봇 토큰 등)처럼 모양을 알 수 없는 값은 가리지 못한다. 그 값을 쓴 외부 API 호출의 실패 문장은 호출한 모듈이 로그에 남기기 전에 지운다. 대상과 의무는 [시크릿 저장소 「규칙」](../CLE-INT/CLE-INT-SECRET.md#규칙) 14 가 정한다. 로거가 가린다는 이유로 민감 정보를 로그에 넘기지 않는다.

## 에러를 감쌀 때 `Error.cause` 를 붙이는 기준

이 절은 로그가 아니라 **에러 객체 자체의 구성**을 다룬다. 노드 에러는 Activity API 로 사용자에게 보이므로 "서버에만 남으니 안전하다" 가 성립하지 않는다. 여기서 `cause` 는 JS `Error` 의 `cause` 프로퍼티다.

REST 표준 응답 경로에서는 [에러 응답과 클라이언트 처리](../CLE-API/CLE-API-ERROR.md) 의 에러 응답 형식 규칙을 먼저 본다. 그쪽은 내부 구현 원문을 응답에 싣는 것을 조건 없이 금지하므로 "원문을 이미 담은 message" 라는 아래 전제 자체가 REST 경로에서는 규칙 위반이다. 이 절은 그 적법성을 판정하지 않는다.

`catch` 한 에러를 새 에러로 감쌀 때 `{ cause: err }` 는 아래 **두 조건을 모두** 만족할 때만 붙인다.

| # | 조건 | 이유 |
| --- | --- | --- |
| 1 | 감싼 `message` 가 원본 `err.message` 를 **이미 담고 있다** | 담고 있다면 `cause` 가 message 쪽에서 새 정보를 더하지 않는다. 담고 있지 않다면 그 비노출이 **의도**이므로 `cause` 를 붙이면 그 의도가 깨진다 |
| 2 | `err` 가 message·name 밖의 민감 정보를 속성으로 들고 있지 않다 | `cause` 는 문자열이 아니라 **객체 전체**를 붙인다. pg 드라이버의 `detail`·`hint`·`where`, HTTP 응답 헤더, 커넥션 문자열 같은 것이 따라오면 조건 1 이 참이어도 새 정보가 샌다 |

붙이지 않을 때는 `eslint-disable-next-line preserve-caught-error -- <사유>` 로 규칙을 끄고 **무엇을 왜 감추는지** 주석에 남긴다. 원본 상세는 `logger` 로만 남겨 운영 가시성을 지킨다. 기준 사례는 `SecretResolverService.resolve` 다. 복호화에 실패하면 `ref` 와 `workspaceId` 만 기록하고 평문과 암호화 상세는 기록하지 않는다. 근거는 [시크릿 저장소 「규칙」](../CLE-INT/CLE-INT-SECRET.md#규칙) 18 이다.

## 부수 기록 실패 흡수

부수 기록 실패 흡수(best-effort)는 주 동작에 딸린 기록이 실패해도 주 동작을 막지 않는 방식이다. 기록 쪽에서 예외를 흡수하고 로그나 메트릭으로만 드러낸다.

| 기록 | 실패할 때 | 드러나는 방법 | 기준 문서 |
| --- | --- | --- | --- |
| 감사 로그 적재 | 예외를 흡수하고 주 동작을 계속한다 | 경고 로그(유실된 행의 식별자 포함)와 `clemvion.audit.write_failed` 카운터 | [감사 로그](CLE-OBS-AUDIT.md) |
| 로그인 이력 적재 | 예외를 흡수한다 | 에러 로그만. 카운터가 없다 | [감사 로그](CLE-OBS-AUDIT.md) |
| 로그인 이력 보존 배치 | 예외를 흡수한다 | 로그 | [감사 로그](CLE-OBS-AUDIT.md) |
| 알림 이메일 발송 | 재시도하지 않는다 | 경고 로그. `email_sent_at` 이 NULL 로 남는다 | [알림](CLE-OBS-NOTIFY.md) |
| 알림 WebSocket 전송 | 실패해도 알림 저장은 유지된다 | 없음 | [알림](CLE-OBS-NOTIFY.md) |
| LLM 사용량 기록(`llm_usage_log` 적재, `clemvion.llm.tokens` 계측) | 둘을 따로 흡수하고 LLM 호출 결과를 그대로 돌려준다. 계측이 실패해도 적재는 한다 | 경고 로그만. 카운터가 없다 | [LLM 사용량 기록](../CLE-AI/CLE-AI-USAGE.md) |
| External Interaction API(EIA) 멱등 캐시의 Redis 조회·저장 | 요청을 살리고 캐시 없이 진행한다(fail-open) | 경고 로그와 `clemvion.redis.fail_open` 카운터(`component=idempotency`) | [External Interaction API](../CLE-IX/CLE-EIA.md) |
| 그 밖의 Redis 의존 기능(rate limit · quota · 대화 상태 · 잠금 · 토큰 blacklist · pub/sub 버스 등) | Redis 명령이 실패하면 그 기능 없이 진행한다(fail-open). 무엇을 잃는지는 기능마다 다르다 | 경고 로그와 `clemvion.redis.fail_open` 카운터 | [Redis fail-open 라벨](CLE-OBS-LOGGING-METRICS.md#redis-fail-open-라벨) |

- 관측 호출(로그·메트릭) 자체가 실패해도 흡수한다. 관측이 새 실패 경로가 되면 흡수 계약을 거스르게 된다.
- 흡수해도 호출은 기다릴 수 있다. 로그인 이력처럼 바로 뒤 조회와의 읽기 경쟁을 막아야 하면 `await` 한다. 흡수는 에러 전파를 막을 뿐 순서 보장과 별개다.
- 로그만으로는 비율과 추세로 경보를 걸 수 없다. 그래서 신뢰에 직접 걸린 기록(감사 로그, Redis fail-open)에는 카운터를 둔다.

## 헬스 체크

### 엔드포인트

| 경로 | 용도 | 점검 | HTTP 상태 |
| --- | --- | --- | --- |
| `GET /api/health` | 준비 상태(readiness) probe 전용. 사용자가 직접 불러도 된다 | `database`(SELECT 1), `redis`(PING) | 전체 `status` 가 `healthy` 면 200, 그 밖(`unhealthy`. Redis 설정이 없어 구성 요소 `redis` 가 `unconfigured` 인 경우 포함)은 503 |
| `GET /api/health/live` | 생존 확인(liveness) probe 전용 | 없음. 프로세스가 살아 있는지만 본다 | 항상 200, 본문 `{ "data": { "status": "ok" } }` |

```mermaid
sequenceDiagram
  participant RP as 준비 상태 probe 또는 사용자
  participant LP as 생존 확인 probe
  participant H as HealthController
  participant PG as Postgres
  participant R as Redis
  RP->>H: GET /api/health
  H->>PG: SELECT 1
  H->>R: PING
  H-->>RP: 200 healthy 또는 503 unhealthy, 본문 status·version·uptime·checks
  LP->>H: GET /api/health/live
  H-->>LP: 200 status ok (의존성 점검 없음)
```

헬스 체크는 DB 에 아무것도 쓰지 않는다. 호출마다 독립적이다. 헬스 체크 대상은 백엔드뿐이다. 프론트엔드 헬스 체크는 외부 의존성을 점검하지 않아 나눌 필요가 없다.

### `/api/health` 응답

```json
{
  "data": {
    "status": "healthy",
    "version": "1.0.0",
    "uptime": 86400,
    "checks": {
      "database": { "status": "healthy", "latency": 5 },
      "redis": { "status": "healthy", "latency": 2 }
    }
  }
}
```

성공 응답을 감싸는 전역 `TransformInterceptor` 가 이 응답도 `{ data }` 로 감싼다([HTTP API 규약](../CLE-API/CLE-API-CONV.md)). 503 도 같다. 아래에서 `status` · `checks` 라고 쓰는 것은 `data` 안의 필드다.

현재 구현(`health.service.ts` 의 `HealthService.check()`)은 `database` 와 `redis` 두 항목만 점검한다. 전체 `status` 는 두 값(`healthy`·`unhealthy`) 중 하나다.

| 전체 상태 | 조건 |
| --- | --- |
| `healthy` | `database`·`redis` 가 모두 `healthy` |
| `unhealthy` | `database` 나 `redis` 가 비정상. Redis 설정이 없으면 `redis` 는 `unconfigured` 로 표시하고 전체는 `unhealthy` 로 내린다. 외부 모니터가 미설정 상태를 알아채게 하려는 것이다 |

- 준비 상태 probe(httpGet)는 2xx 만 성공으로 본다. 의존성 장애 때 503 을 받으면 Pod 가 Service endpoint 에서 빠지고 의존성이 돌아오면 200 으로 다시 들어간다.
- 503 응답 본문도 정상일 때와 같은 `{ data: { status, version, uptime, checks } }` 구조다. 예외를 던지지 않고 응답 상태 코드만 바꾸므로 전역 예외 필터의 에러 응답 봉투(`{ error: { code, message, requestId } }`)로 바뀌지 않는다. 이 503 은 에러 응답 봉투 규칙의 예외이고 [에러 응답과 클라이언트 처리](../CLE-API/CLE-API-ERROR.md) 규칙 1 에 등록돼 있다. 본문 `status` 어휘는 두 값 그대로다.

### `/api/health/live`

의존성(DB·Redis)을 점검하지 않고 프로세스가 살아 있는지만 확인한다. 항상 200 과 `{ "data": { "status": "ok" } }` 를 돌려준다. 생존 확인이 외부 의존성을 보면 안 되는 이유는 [Rationale](#준비-상태와-생존-확인-probe-를-나눈다) 에 있다.

### 로그 게이팅

probe 는 자주 불린다(준비 상태 10초, 생존 확인 30초). 성공 로그가 많이 쌓이므로 `LoggingInterceptor` 는 헬스 체크 경로(`/api/health`, `/api/health/live`)만 따로 다룬다.

| 경우 | 로그 |
| --- | --- |
| 성공(HTTP < 400) | `HEALTH_CHECK_LOG === true` 일 때만 INFO 로 남긴다 |
| 실패(HTTP ≥ 400, 준비 상태 503) | 항상 WARN 으로 남긴다 |
| 헬스 체크가 아닌 경로 | 항상 INFO |

`HEALTH_CHECK_LOG` 기본값은 `false` 다. 기본은 실패만 남겨 소음을 줄이고 켜면 성공과 실패를 모두 남긴다.

### 예정 항목

아래는 아직 구현하지 않았다.

| 항목 | 내용 |
| --- | --- |
| 파일 저장소(S3) ping | 추가한다면 준비 상태 API(`/api/health`)에 넣는다. 생존 확인 API 는 의존성을 점검하지 않는다. 외부 네트워크 의존이 커서 헬스 체크가 느려질 수 있으므로 짧은 timeout 을 권한다 |
| `vectorDb` 점검 항목 | 벡터 DB 점검 |
| 세 번째 전체 상태 | 필수가 아닌 점검 일부가 실패했을 때의 상태. 지금은 필수 점검(`database`·`redis`)만 보는 두 값 판정이다. 이름은 정하지 않았다. 큐 건강도와 발송 건강도가 `degraded` 를 다른 뜻으로 쓰므로 그 이름은 피한다(아래 「헬스 어휘」) |

### 헬스 어휘

"건강도(health)" 값 집합은 표면마다 다르다. 섞어 쓰지 않는다.

| 표면 | 값 | 용어 | 기준 문서 |
| --- | --- | --- | --- |
| 헬스 체크 `status` | `healthy`, `unhealthy`(구성 요소 `redis` 는 Redis 미설정이면 `unconfigured`) | 헬스 체크 | 이 문서 |
| 생존 확인 `status` | `ok` 하나 | 생존 확인 | 이 문서 |
| 큐 건강도 `health` | `healthy`, `degraded`, `down` | 큐 건강도 | [시스템 상태](CLE-OBS-STATUS.md) |
| EIA 알림 웹훅의 발송 건강도 | `unknown`, `healthy`, `degraded` | 발송 건강도 | [EIA 알림 웹훅](../CLE-IX/CLE-EIA-NOTIFY.md) |
| 채팅 채널의 채널 건강도 | `unknown`, `healthy`, `degraded` | 채널 건강도 | [채팅 채널](../CLE-CHAT/CLE-CHAT-CORE.md) |

큐 건강도가 `unhealthy` 를 `degraded`·`down` 두 단계로 나눈 이유는 [시스템 상태](CLE-OBS-STATUS.md) 에 있다.

## 구현 위치

- `codebase/backend/src/modules/health/health.controller.ts` (준비 상태 · 생존 확인 엔드포인트, 503 상태 코드 설정)
- `codebase/backend/src/modules/health/health.service.ts` (`HealthService.check()`: `database` · `redis` 점검)
- `codebase/backend/src/common/logging/app-logger.ts` (`AppLogger`: JSON · 텍스트 형식, `LOG_FORMAT`)
- `codebase/backend/src/common/logging/mask-log-value.ts` (객체 값 마스킹), `codebase/backend/src/common/logging/mask-log-text.ts` (로그 문자열 마스킹), `codebase/backend/src/shared/utils/mask-email.ts` (이메일 마스킹)
- `codebase/backend/src/common/logging/service-name.ts` (`service` 값)
- `codebase/backend/src/common/logging/request-context.ts` (요청 ID 발급과 요청 문맥)
- `codebase/backend/src/bootstrap/request-pipeline.ts` (요청 ID 미들웨어와 본문 파서 등록)
- `codebase/backend/src/main.ts` (로거 교체)
- `codebase/backend/src/common/interceptors/logging.interceptor.ts` (요청 로그와 헬스 체크 로그 게이팅, `HEALTH_CHECK_LOG`)
- `codebase/backend/src/common/filters/http-exception.filter.ts` (에러 응답과 에러 로그의 요청 ID)
- `codebase/backend/src/common/interceptors/transform.interceptor.ts` (성공 응답과 헬스 체크 503 의 `{ data }` 래핑)
- `codebase/backend/src/modules/audit-logs/audit-logs.service.ts` (감사 로그 적재 실패 흡수)
- `codebase/backend/src/modules/auth/login-history.service.ts` (로그인 이력 적재 실패 흡수)
- `codebase/backend/src/modules/llm/llm-usage-log.service.ts` (LLM 사용량 기록 실패 흡수)

## Rationale

### 로그 형식과 마스킹을 NestJS 로거 위에 얹는다

결정일: 2027-01-02

- **새 로깅 라이브러리를 넣지 않는다.** NestJS `ConsoleLogger` 가 JSON 출력을 지원하고 필드와 직렬화를 바꿀 자리를 열어 둔다. pino · winston 을 넣으면 의존성과 설정이 늘지만 이 문서가 정한 필드는 그것 없이도 낼 수 있다.
- **요청 ID 는 서버만 만든다.** 클라이언트 헤더를 받으면 로그를 잇는 값을 밖에서 정할 수 있다. 앞단 프록시의 값과 이어야 하는 요구는 아직 없다.
- **`userId` · `workspaceId` · `workflowId` · `executionId` · `nodeId` 는 넣지 않는다.** 옛 목표 형식에는 있었다. 인증 전의 로그와 워커 로그, 실행과 무관한 로그에는 값이 없고 공용 로거가 모듈마다 다른 출처에서 이 값을 모을 수 없어서 늘 비거나 일부만 채워진다. 필요한 로그는 문장에 식별자를 적는다.
- **개발 환경은 텍스트가 기본이다.** 터미널에서 읽는 로그라 JSON 이면 읽기 어렵다.
- **여러 요청이 함께 쓰는 연결의 로그**: 요청을 처리하다 처음 열린 공유 연결이 나중에 남기는 로그에는 그 연결을 연 요청의 ID 가 붙을 수 있다. 연결마다 문맥을 끊는 코드를 두지 않고 받아들인다. 그런 로그는 `context` 와 문장으로 연결 로그임을 알 수 있다.
- **개인정보는 이메일만 가린다.** 이메일은 모양이 분명하다. 전화번호는 실행 번호나 시각과 모양이 겹쳐서 가리면 장애를 찾을 때 쓰는 식별자까지 지워진다. 이름과 주소는 모양으로 알아낼 수 없다.
- **문자열을 자른다.** 마스킹 비용이 문자열 길이에 따라 커진다. 자르지 않고 마스킹만 건너뛰면 긴 문자열이 가려지지 않은 채 남는다. 마스킹은 동기로 돌아서 큰 객체 하나가 다른 요청을 멈추게 할 수 있다. 그래서 객체를 읽는 양과 항목 수에도 한도를 둔다. 항목 수는 텍스트 형식이 배열을 찍는 개수에 맞췄다.
- **요청 로그에는 경로를 남긴다.** [트레이스](CLE-OBS-LOGGING-METRICS.md)는 받는 URL 의 쿼리와 나가는 호출의 경로에 비밀값이 실려서 경로를 남기지 않는다. 요청 로그는 쿼리를 빼고 남기고 경로는 우리 라우트가 정하므로 비밀값을 싣는 변수를 이름으로 가려낼 수 있다. 그런 라우트를 새로 만들면 변수 이름에 `token` 을 넣는다. 웹훅의 `endpointPath` 는 [비밀 키 역할](../CLE-TRIG/CLE-TRIG-WEBHOOK-API.md#비밀성)을 하지만 이미 공개된 이름이라 따로 가린다.
- **응답 마스킹과 같은 패턴을 쓴다.** 로그용 목록을 따로 두면 새 자격 증명 모양을 한쪽에만 더하기 쉽다. 객체를 글자로 찍은 모양과 이메일은 로그에만 나오므로 로거가 따로 다룬다.

### 준비 상태와 생존 확인 probe 를 나눈다

처음에는 `/api/health` 하나를 readinessProbe 와 livenessProbe 가 모두 불렀다. 문제가 둘 있었다. `/api/health` 는 의존성 장애 때도 HTTP 200 을 돌려주고 본문 `status` 로만 `unhealthy` 를 알려 준비 상태 probe 가 무력했다(Pod 가 Service 에서 빠지지 않았다). 그렇다고 503 을 돌려주게 바꾸면 DB 장애 한 번에 모든 replica 의 생존 확인이 동시에 실패해 kubelet 이 모든 Pod 를 동시에 재시작하는 크래시 루프가 생길 위험이 있었다.

그래서 이렇게 바꿨다.

- `/api/health` 는 준비 상태 probe 전용이다. 503 은 "이 Pod 는 지금 트래픽을 받을 준비가 안 됐다" 는 뜻이고 의존성이 돌아오면 저절로 200 으로 돌아온다.
- `/api/health/live` 는 생존 확인 probe 전용이다. 생존 확인은 "프로세스가 살아 응답하는가" 만 답해야 한다. 외부 의존성을 보면 외부 장애가 Pod 재시작으로 번져 상황이 더 나빠지고, 재시작으로 외부 DB 를 고칠 수 없다. 이를 구조적으로 막는다.
- 503 도 예외를 던지지 않고 상태 코드만 바꿔 정상 응답과 같은 `{ data }` 본문을 지킨다. probe 와 외부 모니터는 상태 코드로 판정하고 운영자는 본문의 `checks` 로 어느 의존성이 비정상인지 본다. 이 예외는 [에러 응답과 클라이언트 처리](../CLE-API/CLE-API-ERROR.md) 규칙 1 에 적었다(2026-11-12).

### 파일 저장소 ping 은 아직 넣지 않았다

S3 ping 은 외부 네트워크에 크게 기대 헬스 체크가 느려질 수 있다. 넣는다면 위 분리에 따라 준비 상태 probe 단계에 짧은 timeout 으로 넣는다(「예정 항목」).

### `Error.cause` 부착 기준을 에러 객체의 성질에 건다

eslint 10 으로 올리면서 켜진 `preserve-caught-error` 규칙에 대응하면서 처분이 갈렸다. `expression-resolver`·`code.handler` 는 `cause` 를 붙였고 `SecretResolverService.resolve` 는 붙이지 않았다. 그 기준을 정리한 것이 `Error.cause` 부착 기준 절이다(2026-08-29).

기각한 기준은 "지금 `.cause` 가 클라이언트로 직렬화되는가" 다. 그때 직렬화 경로는 0곳이었다(`GlobalExceptionFilter` 등. 로그 전용으로 풀어 보는 `describeFetchError` 는 별개다). 하지만 그 기준은 소비하는 쪽이 바뀌면 무너진다. 누가 `.cause` 를 응답 봉투에 실으면 과거의 모든 부착이 한꺼번에 노출된다. SSRF 에러 메시지 일반화가 그 함정이었다. "서버 로그니까 안전하다" 는 전제가 Activity API 노출로 반증됐다. 그래서 기준을 소비하는 쪽과 무관한 에러 객체 자신의 성질(조건 1 의 message 포함 여부, 조건 2 의 부가 속성 유무)에 걸었다.

조건 2 는 나중에 더했다. 초안은 조건 1 만 두었는데 `cause` 는 `err` 객체 전체를 붙이므로 pg 의 `detail`·`hint`·`where` 처럼 message 밖 속성이 따라오면 조건 1 이 참이어도 새 정보가 샌다. SSRF 에러 메시지 일반화가 세운 "필드가 아니라 원문 내용이 판단 기준" 을 message 텍스트 하나로 어림한 것이 초안의 결함이었다.

