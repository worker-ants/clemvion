---
id: "CLE-OBS-LOGGING-METRICS"
title: "로깅과 헬스 체크 — 메트릭과 트레이싱"
type: "design"
version: 11
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-OBS-LOGGING"
ancestors: ["CLE-VISION", "CLE-OBS", "CLE-OBS-LOGGING"]
area: "CLE-OBS"
content_hash: "625bf2849c8e74dfcf7713327f17b34f8678727ef12c1f167bc4459a9085700f"
read_as: "approved_fallback"
task: "CLE-T-DNQE7J"
source_paths: ["spec/5-system/3-error-handling.md", "spec/5-system/_product-overview.md", "spec/data-flow/9-observability.md"]
mirror_sha256: "26876a14419a9cb4d17052f7fab9b9e355c5b077be1f7bf05243860b9a5eeb84"
etag: "sha256-338566d5351c5db3ee89000494ebf597cf897bc9f93c56decd88c060b9d29084"
---
> 구현 상태: 부분 구현 · 원문: `spec/5-system/3-error-handling.md`, `spec/data-flow/9-observability.md`, `spec/5-system/_product-overview.md` (§5 관측성) · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

이 문서는 [로깅과 헬스 체크](CLE-OBS-LOGGING.md) 의 하위 문서로 OTel 메트릭 · 트레이싱 수집, Redis 스팬과 HTTP 스팬에 남기는 값, 비즈니스 메트릭(`clemvion.*`) 카탈로그와 라벨 규칙, `clemvion.redis.fail_open` 의 (component, reason) 쌍을 정한다. 부수 기록 실패를 흡수하는 방식은 부모 문서의 「부수 기록 실패 흡수」가 정한다.

## 수집

- `OTEL_ENABLED=true` 일 때 켜진다.
- OTel MeterProvider 와 `@opentelemetry/exporter-prometheus`(`instrumentation.ts`)가 Prometheus 수집 서버의 `/metrics` 로 내보낸다. 주소는 `OTEL_PROMETHEUS_HOST`·`OTEL_PROMETHEUS_PORT` 이고 기본값은 `127.0.0.1:9464` 다. 수집 주소와 아래 트레이스 엔드포인트의 기본값은 이 문서가 기준이다. [비기능 요구사항](../CLE-PLAT/CLE-PLAT-NFR.md) 은 요구사항만 정한다.
- 자동 수집: auto-instrumentation 의 HTTP 서버 메트릭과 `instrumentation-runtime-node` 의 런타임 메트릭(event loop, GC, heap).
- 도메인·비즈니스 메트릭은 아래 카탈로그다.

## 트레이싱

`OTEL_ENABLED=true` 일 때 분산 트레이싱이 켜진다. OTLP HTTP exporter 의 기본 엔드포인트는 `/v1/traces` 다.

### Redis 스팬에 남기는 값

Redis 스팬의 `db.query.text` 에는 명령 이름과 BullMQ 큐 이름만 남긴다.

| 명령 | `db.query.text` | 예 |
| --- | --- | --- |
| [BullMQ 키](../CLE-ENG/CLE-ENG-REDIS.md#라이브러리가-이름을-정하는-것)(`bull:<큐 이름>:…`)를 쓰는 명령 | `<명령 이름> bull:<큐 이름>` | `evalsha bull:execution-run` |
| 그 밖의 명령 | `<명령 이름>` | `get` |

- 큐 이름은 명령의 첫 인자에서 읽는다. `EVAL` · `EVALSHA` 는 `numkeys` 개의 키(KEYS)에서만 찾는다. `XREAD` 처럼 키가 첫 인자가 아닌 명령에는 큐 이름을 붙이지 않는다.
- 키의 나머지 부분(BullMQ 작업 id 포함), 인자 값, Lua 스크립트 본문은 남기지 않는다.
- 자동 계측 묶음에 든 ioredis 계측과 node-redis 계측에 같은 규칙을 쓴다. 서버가 쓰는 클라이언트는 ioredis 다.
- Redis 가 에러로 답하면 계측은 에러 메시지를 스팬에 그대로 남긴다. Redis 가 모르는 명령이라고 답하는 메시지에는 인자 일부가 들어간다. 이 규칙은 에러 메시지를 다루지 않는다.

### HTTP 스팬에 남기는 값

HTTP 스팬에서 URL 의 경로와 쿼리, 클라이언트 IP 를 지운다. 요청이 어느 라우트로 들어왔고 어느 호스트로 나갔는지는 남긴다.

| 스팬 | 구분에 쓰는 값 | 지우는 속성 |
| --- | --- | --- |
| 받는 요청 | `http.route`(예: `/api/auth/oauth/:provider/callback`), 메서드, 상태 코드 | `url.path` · `url.query` · `client.address` · `network.peer.address` · `network.peer.port` |
| 보내는 요청(`fetch` 포함) | `server.address` 와 줄인 `url.full`(예: `https://api.telegram.org`), 메서드, 상태 코드 | `url.path` · `url.query` |
| 컨트롤러 | `http.route`, 메서드 | `url.full`(호스트가 없는 주소라 줄일 수 없다) |

- 스팬을 트레이스 저장소로 내보내기 직전에 모든 스팬에 적용한다. 계측마다 따로 설정하지 않는다.
- `url.` 로 시작하는 속성은 `url.scheme` 과 줄인 `url.full` 만 남긴다. `url.full` 은 스킴 · 호스트 · 포트까지다. 사용자 이름과 비밀번호는 남기지 않는다.
- `client.` 로 시작하는 속성은 모든 스팬에서 지운다. `network.peer.*` 는 받는 요청에서만 지운다. 보내는 요청과 Redis 스팬의 같은 속성은 이 서버가 연결한 상대의 주소다.
- 위 규칙이 지우지 않는 속성(스킴, 서버 주소, User-Agent, 프로토콜 버전)은 그대로 남는다.
- 맞는 라우트가 없는 요청(404)의 스팬에는 `http.route` 가 없다. 어느 주소로 들어온 요청인지는 스팬만으로 알 수 없다.
- 스팬에 남는 에러 메시지는 거르지 않는다. 보내는 요청의 연결 실패 메시지에는 호스트와 포트만 있고 경로와 쿼리는 없다. 컨트롤러가 던진 에러의 메시지는 그대로 남는다.
- HTTP 서버 메트릭의 이름과 라벨은 바뀌지 않는다.

## 비즈니스 메트릭 카탈로그

`OTEL_ENABLED=true` 일 때 `BusinessMetricsService` 가 `metrics.getMeter('clemvion.business')` 로 계측한다(`business-metrics.service.ts`). OTel instrument 이름은 점 표기(`clemvion.*`)이고 Prometheus exporter 가 `clemvion_*` 로 바꾼다. 모든 라벨은 값의 가짓수가 제한돼야 한다(enum, 등록된 모델 수, 노드 유형, 표준 에러 코드).

라벨을 닫는 방법은 셋이다.

1. 소스에 코드 리터럴 유니온이 있으면 그 유니온으로 **타입에서** 닫는다(`clemvion.redis.fail_open` 의 `component` 와 component 별 `reason`).
2. 소스 시그니처가 이미 `string` 이라 컴파일러가 닫힘을 증명하지 못하는 라벨(`error_code`, `resource_type`)은 값 길이를 64자로 **잘라** 방어한다. 증명되지 않은 닫힘을 타입으로 주장하지 않는다.
3. 저장된 문자열이지만 받을 수 있는 값의 목록이 코드에 있는 라벨은 그 목록과 대조해 목록 밖의 값을 `other` 하나로 **접는다**. 저장된 값을 그대로 라벨에 넣지 않는다. 채팅 채널 지표의 `provider` 가 이 방법이고 `CHAT_CHANNEL_PROVIDERS` 와 대조한다(`business-metrics.service.ts` 의 `chatChannelProviderLabel`).

| 메트릭 | 종류 | 라벨 | 뜻 |
| --- | --- | --- | --- |
| `clemvion.execution.total` | Counter | `status`(`completed`·`failed`·`cancelled`) | 워크플로우 실행이 종료 상태로 바뀐 수. 에러율 = `rate(...{status="failed"}) / rate(...)` |
| `clemvion.execution.errors` | Counter | `error_code` | 실패 종료를 에러 코드별로 나눈다. `status` 라벨만으로는 원인을 나눌 수 없어서 둔다 |
| `clemvion.queue.depth` | ObservableGauge | `queue`, `state`(`waiting`·`active`·`delayed`·`failed`) | BullMQ 큐 깊이. 주기적인 observable callback 이 `getJobCounts` 로 관측한다. BullMQ 6 부터 일시 정지된 큐의 대기 job 도 `state=waiting` 으로 센다. 시스템 상태 API 와 달리 `paused` 를 합성하지 않는다([시스템 상태](CLE-OBS-STATUS.md#bullmq-6-에서-paused-를-합성한다)) |
| `clemvion.llm.tokens` | Counter | `model`, `type`(`input`·`output`·`thinking`) | LLM 토큰 사용량. 모든 `LlmService.chat`·`chatStream` 이 거치는 `LlmUsageLogService.record` 한 곳에서 계측한다([LLM 사용량 기록](../CLE-AI/CLE-AI-USAGE.md)) |
| `clemvion.node.duration` | Histogram(ms) | `node_type`, `status` | 노드 실행 지연. 실행이 끝날 때 그 실행의 `node_execution.duration_ms` 로 기록한다 |
| `clemvion.redis.fail_open` | Counter | `component`, `reason`(쌍은 [Redis fail-open 라벨](#redis-fail-open-라벨)) | Redis 에 기대는 기능이 fail-open 으로 물러난 횟수. fail-open 은 "요청을 살린다" 와 "장애를 보이게 한다" 가 한 쌍인데 경고 로그만으로는 비율·추세로 경보를 걸 수 없어 둔다. 경보 예: `rate(clemvion_redis_fail_open[5m]) > 0` |
| `clemvion.audit.write_failed` | Counter | `resource_type`(감사 대상 리소스 종류. 코드가 정하는 값이고 실측으로 서로 다른 값 10종: `user`·`trigger`·`workflow`·`schedule`·`member`·`workspace`·`integration`·`model_config`·`auth_config`·`execution`. 감사 기록 위치 파일 수 12 와 다른 수치다. 소스 시그니처가 `string` 이라 64자로 잘라 방어한다) | 감사 로그 적재가 실패해 흡수된 횟수. `AuditLogsService.record()` 는 감사 실패가 본 요청(교체·삭제 같은 특권 작업)을 깨지 않도록 예외를 흡수한다. 경고 로그만으로는 "작업은 200 으로 성공했는데 감사 행만 조용히 비어 있음" 이 보이지 않는다. 감사 로그가 지탱하는 "계정 탈취 뒤 조용한 시크릿 교체를 재구성한다" 는 신뢰는 적재가 실제로 됐을 때만 성립한다. 경보 예: `rate(clemvion_audit_write_failed[5m]) > 0` |
| `clemvion.chat_channel.signature_failure_limit` | Counter | `provider`(`telegram`·`slack`·`discord`. 트리거 설정에 문자열로 저장된 값이라 이 셋 밖의 값은 `other` 로 접는다), `event`(`reached`·`rejected`) | 채팅 채널 인바운드의 [서명 검증 실패 한도](../CLE-CHAT/CLE-CHAT-CORE-GATE.md#서명-검증-실패-한도) 에 걸린 횟수. `reached` 는 (트리거, 클라이언트 IP) 쌍의 실패가 이번 60초 창에서 한도 20회에 닿은 순간이고 창마다 한 번 센다. `rejected` 는 한도에 닿은 쌍의 요청을 서명 검증 없이 `401` 로 돌려보낸 수이고 요청마다 센다. Redis 가 없거나 IP 를 읽지 못해 한도를 적용하지 않은 요청은 세지 않는다. Redis 에러로 한도를 적용하지 못한 경우는 `clemvion.redis.fail_open`(`component=chat_signature_failure_limit`)이 센다. 트리거 id 와 IP 는 라벨에 넣지 않는다. 어느 트리거인지는 같은 시각의 경고 로그(`trigger=<id>`)로 찾는다. 경보 예: `rate(clemvion_chat_channel_signature_failure_limit{event="reached"}[5m]) > 0` |
| `clemvion.chat_channel.inbound_error_absorbed` | Counter | `provider`(값은 `clemvion.chat_channel.signature_failure_limit` 과 같다) | 채팅 채널 인바운드가 서명 검증 뒤 처리에서 예상하지 못한 오류(DB · Redis 장애 등)를 잡아 `202` 로 답하고 버린 update 로 끝낸 횟수([채팅 채널](../CLE-CHAT/CLE-CHAT-CORE.md) REQ-CHAT-056, [인바운드 관문](../CLE-CHAT/CLE-CHAT-CORE-GATE.md#관문-목록)). 5xx 는 프로바이더의 재전송과 웹훅 자동 비활성화를 불러 오류를 응답에 드러내지 않는다. 에러 로그만으로는 비율 · 추세로 경보를 걸 수 없어 둔다. `/start` 의 기존 실행 취소 실패(REQ-CHAT-064)는 그 에러로 답하므로 세지 않는다. 어느 트리거인지는 같은 시각의 에러 로그(`trigger=<id>`)로 찾는다. 경보 예: `rate(clemvion_chat_channel_inbound_error_absorbed[5m]) > 0` |

### Redis fail-open 라벨

`clemvion.redis.fail_open` 은 Redis 명령이 실패해 그 기능이 Redis 없이 진행한 경우를 센다. 동작 하나가 물러날 때 한 번 센다. 한 요청 안에서 명령 여러 개가 실패해도 한 번이다. Redis 가 설정되지 않아 기능이 처음부터 꺼진 경우(클라이언트 없음)와 연결 초기화 실패는 장애가 아니라 구성 상태라서 세지 않는다. Redis 와 무관한 실패(저장된 값의 JSON 파싱 실패, 이벤트 핸들러 오류, 연결 종료 실패)도 세지 않는다. 캐시 내용의 손상을 전용 reason 으로 세는 것은 EIA 멱등 캐시뿐이다.

| `component` | 기능 | `reason` |
| --- | --- | --- |
| `idempotency` | EIA 멱등 캐시 | `get_failed` · `set_failed` · `serialize_failed` · `entry_corrupt` · `payload_corrupt` |
| `chat_conversation` | 채팅 채널 대화 상태와 폼 제출 잠금 | `get_failed` · `set_failed` · `del_failed` · `cas_failed` · `lock_failed` · `unlock_failed` |
| `chat_dedup` | 채팅 채널 update 중복 억제 | `set_failed` · `del_failed` |
| `chat_rate_limit` | 채팅 채널 대화별 rate limit | `incr_failed` |
| `chat_signature_failure_limit` | 채팅 채널 인바운드 서명 검증 실패 한도([인바운드 관문 「서명 검증 실패 한도」](../CLE-CHAT/CLE-CHAT-CORE-GATE.md#서명-검증-실패-한도)) | `get_failed` · `incr_failed` |
| `chat_listener_bus` | 채팅 채널 리스너 등록을 인스턴스 사이에 알리는 pub/sub | `publish_failed` · `subscribe_failed` |
| `interaction_rate_limit` | EIA 인터랙션 rate limit | `incr_failed` |
| `token_blacklist` | EIA 인터랙션 토큰 blacklist | `get_failed` · `set_failed` |
| `outbound_rate_limit` | EIA 외부 알림 발송 rate limit | `incr_failed` |
| `sse_fanout` | EIA SSE 이벤트 버퍼와 인스턴스 사이 전달 | `write_failed` · `read_failed` · `slot_failed` · `publish_failed` · `subscribe_failed` |
| `public_webhook_quota` | 공개 웹훅 quota | `incr_failed` |
| `cafe24_install_lockout` | Cafe24 앱 설치 실패 잠금 | `get_failed` · `incr_failed` |
| `cafe24_install_nonce` | Cafe24 앱 설치 nonce | `set_failed` |
| `password_recheck_failure_limit` | 비밀번호 재확인 실패 한도([HTTP API 규약 — 요청 빈도 제한 「비밀번호 재확인 실패 한도」](../CLE-API/CLE-API-CONV-RATE.md#7-요청-빈도-제한)) | `get_failed` · `incr_failed` |
| `throttler` | API 전역 요청 빈도 제한 저장소([HTTP API 규약 — 요청 빈도 제한 「저장소」](../CLE-API/CLE-API-CONV-RATE.md#7-요청-빈도-제한)). Redis 대신 메모리로 세고 제한은 유지한다 | `incr_failed` |
| `execution_seq` | WebSocket 실행 이벤트 순번 할당 | `incr_failed` · `del_failed` |
| `integration_cache_bus` | 통합 캐시 무효화를 인스턴스 사이에 알리는 pub/sub | `publish_failed` · `subscribe_failed` |

`reason` 은 실패한 Redis 동작이고 component 사이에 같은 이름을 쓴다.

- `get_failed` · `set_failed` · `del_failed`: 값 조회 · 저장 · 삭제
- `incr_failed`: 고정 창 카운터 증가. 창 TTL 설정과 조회도 포함한다. 증가는 됐고 TTL 설정만 실패한 경우는 기능이 Redis 없이 진행한 것이 아니라서 세지 않는다
- `cas_failed`: 비교 후 교체
- `lock_failed` · `unlock_failed`: 잠금 획득 · 해제
- `publish_failed` · `subscribe_failed`: pub/sub 발행 · 구독. 구독 연결 오류, 재구독 실패, 구독 해제 실패도 `subscribe_failed` 다
- `write_failed` · `read_failed` · `slot_failed`: SSE 버퍼 쓰기(TTL 설정 포함), 버퍼와 순번 읽기, 연결 상한 슬롯의 획득 · 갱신 · 해제. 버퍼 쓰기와 함께 보내는 live 발행이 실패하면 `publish_failed` 다
- `serialize_failed` · `entry_corrupt` · `payload_corrupt`: EIA 멱등 캐시에만 있다. 응답 직렬화 실패, 캐시 엔트리 손상, 캐시 payload 손상이다

- component 마다 낼 수 있는 `reason` 이 정해져 있다. 표에 없는 쌍은 나오지 않는다.
- SSE fanout 은 같은 동작의 경고 로그를 복구될 때까지 한 번만 남긴다. 카운터는 실패마다 센다.
- 구독 연결의 오류는 오류 이벤트마다 센다. ioredis 는 재연결을 시도할 때마다 오류를 내고, 같은 장애로 SUBSCRIBE 가 거부되면 그것도 센다. 그래서 장애 한 번이 여러 번 세질 수 있다. `subscribe_failed` 는 건수보다 증가율로 본다.
- 보안 판단이 함께 물러나는 쌍이 있다. `token_blacklist`/`get_failed` 이면 취소한 인터랙션 토큰이 통과하고, `cafe24_install_lockout`/`get_failed` 이면 설치 실패 잠금이 풀린다. `password_recheck_failure_limit` 이면(두 reason 모두) 비밀번호 추측을 라우트별 요청 빈도 제한만 막는다. 이 셋은 component 를 지정한 경보를 따로 두는 편이 낫다. 경보 예: `rate(clemvion_redis_fail_open{component="token_blacklist"}[5m]) > 0`
- `throttler` 는 Redis 없이 진행해도 제한을 끄지 않는다. 서버 인스턴스마다 메모리로 세어 한도를 유지하므로 보안 판단이 물러나는 쌍이 아니다.
- `throttler` 는 Redis 명령이 250ms 안에 답하지 않은 경우도 실패로 센다. 실패 뒤 5초 동안은 Redis 를 부르지 않으므로 그동안의 요청은 세지 않는다.

## 통계 API 와 역할을 나눈다

실행 수와 LLM 사용량은 DB 집계 기반 [통계](CLE-OBS-STATS.md) API 에서도 볼 수 있다. 둘은 서로 보완하고 역할이 다르다.

- OTel·Prometheus 는 실시간 운영 감시와 경보(Grafana 대시보드, Prometheus 경보 규칙)에 쓰는 rate·gauge 지표다.
- 통계 API 는 제품 분석과 과거 추세의 기준이다. 워크스페이스 단위 정확 집계, 기간 필터, 차트를 준다.

OTel 메트릭은 운영 관측을 돕는 보조 노출이며 제품 데이터의 기준이 아니다.

## 구현 위치

- `codebase/backend/src/instrumentation.ts` (OTel 메트릭 · 트레이스 수집, Redis 스팬의 `db.query.text` 를 만드는 `serializeRedisCommand`)
- `codebase/backend/src/instrumentation.http-spans.ts` (HTTP 스팬의 URL 과 클라이언트 IP 를 지우는 `redactUrlAttributes`, 모든 스팬에 적용하는 `withRedactedUrls`)
- `codebase/backend/src/modules/metrics/business-metrics.service.ts` (비즈니스 메트릭 카탈로그, `RedisFailOpenReasonMap`)
- Redis fail-open 기록 호출부(`recordRedisFailOpen`):
  - `codebase/backend/src/modules/external-interaction/idempotency.interceptor.ts` · `codebase/backend/src/modules/external-interaction/interaction-rate-limiter.service.ts` · `codebase/backend/src/modules/external-interaction/interaction-token.service.ts` · `codebase/backend/src/modules/external-interaction/outbound-notification-rate-limiter.service.ts` · `codebase/backend/src/modules/external-interaction/sse-replay-buffer.ts` · `codebase/backend/src/modules/external-interaction/sse-signal-bus.ts` · `codebase/backend/src/modules/external-interaction/sse-connection-slots.ts`
  - `codebase/backend/src/modules/chat-channel/channel-conversation.service.ts` · `codebase/backend/src/modules/chat-channel/chat-channel-dedup.service.ts` · `codebase/backend/src/modules/chat-channel/chat-channel-rate-limiter.service.ts` · `codebase/backend/src/modules/chat-channel/chat-channel-signature-failure-limiter.service.ts` · `codebase/backend/src/modules/chat-channel/channel-listener.bus.ts`
  - `codebase/backend/src/modules/hooks/public-webhook-quota.service.ts`
  - `codebase/backend/src/modules/integrations/cafe24-install-rate-limit.service.ts` · `codebase/backend/src/modules/integrations/cafe24-install-nonce-cache.service.ts`
  - `codebase/backend/src/modules/auth/password-recheck-failure-limiter.service.ts`
  - `codebase/backend/src/modules/websocket/execution-seq-allocator.service.ts`
  - `codebase/backend/src/common/redis/integration-cache-bus.service.ts`
  - `codebase/backend/src/common/throttler/redis-throttler.storage.ts`
- 채팅 채널 인바운드 지표 기록 호출부:
  - `codebase/backend/src/modules/chat-channel/chat-channel-inbound-authenticator.ts`: `recordChatChannelSignatureFailureLimit`. 한도에 닿았는지는 `codebase/backend/src/modules/chat-channel/chat-channel-signature-failure-limiter.service.ts` 의 `recordFailure` 가 돌려준다
  - `codebase/backend/src/modules/hooks/hooks.service.ts`: `recordChatChannelInboundErrorAbsorbed`

## Rationale

### `clemvion.redis.fail_open` 의 `component` 는 실제로 연결한 값만 둔다

연결하지 않은 소비자를 라벨에 미리 적으면 문서가 구현보다 넓어진다. 경보를 거는 사람이 영원히 오르지 않는 시계열을 감시하게 되고 "이 값이 0 이다" 가 정상인지 계측이 없는 것인지 구분되지 않는다.

그래서 라벨 값 집합은 코드의 선언(`RedisFailOpenReasonMap`, component 별 reason)이 정하는 닫힌 집합과 1:1 로 맞춘다. 새 소비자를 연결할 때는 선언과 [Redis fail-open 라벨](#redis-fail-open-라벨) 표를 **함께** 넓힌다. 이 "함께" 는 기계가 확인하지 않는다. 코드 가드(`redis-fail-open-catalog.spec.ts`)는 선언한 (component, reason) 쌍마다 호출부가 있는지만 보고 이 표를 읽지 않는다. 표와 코드의 정합은 구현을 마친 뒤의 일관성 검토가 보며 강제하지는 않는다. 라벨을 `string` 으로 열어 두지 않는 이유도 같다. 외부 문자열이 라벨에 실리면 Prometheus 시계열 가짓수가 폭발한다.

이 원칙은 코드 유니온이 있는 라벨에 적용한다. 소스 시그니처가 이미 `string` 인 라벨(`clemvion.execution.errors` 의 `error_code`, `clemvion.audit.write_failed` 의 `resource_type`)은 유니온을 주장하지 않고 값 길이를 64자로 잘라 가짓수를 방어한다. 증명되지 않은 닫힘을 타입으로 적으면 다음 사람이 그것을 믿고 길이 제한을 지운다.

### Redis fail-open 을 13곳 더 연결하고 reason 을 동작 이름으로 정했다

결정일: 2026-11-12

대상은 Redis 명령이 실패하면 잡고 계속 진행하는 서비스다. 처음에는 EIA 멱등 캐시 하나만 연결돼 있었다. 직접 fail-open 하는 서비스를 찾아 13곳을 연결했고 범위는 사람이 정했다(전부 이번에 연결, NERV Task `CLE-T-7ER0Y0`).

- **세는 기준.** Redis 명령의 런타임 실패만 센다. Redis 미설정으로 기능이 꺼진 상태는 배포마다 고정이라 비율 경보의 대상이 아니다. 그 상태까지 세면 설정하지 않은 환경에서 카운터가 요청마다 올라 장애 신호와 섞인다.
- **reason 은 실패한 동작 이름이다.** component 마다 고유한 이름을 붙이면 "조회가 실패한 곳 전부" 처럼 동작으로 묶는 질의를 쓸 수 없다. EIA 멱등 캐시의 `serialize_failed` · `entry_corrupt` · `payload_corrupt` 는 Redis 동작이 아니라 캐시 내용의 문제라 그대로 둔다.
- **reason 집합은 component 마다 따로 닫는다.** 한 유니온에 모든 reason 을 두면 rate limiter 가 `lock_failed` 를 내도 타입이 막지 못해 "호출부가 없는 라벨" 이 다시 생길 수 있다.
- **가드는 (component, reason) 쌍 단위로 본다.** component 단위로만 보면 reason 하나를 빠뜨린 배선이 통과한다.
- **가드는 이 표를 읽지 않는다.** 가드가 이 문서 미러의 표를 읽게 되살리는 안을 기각했다. 사람 결정이다(NERV Task `CLE-T-DM3AXQ` 항목 14, 2026-11-12). 미러는 구현 PR 이 받은 스냅샷이라 승인 시점과 코드 머지 시점을 맞춰야 하고 표기도 사람이 쓰는 문서 형식에 묶인다.
- **구독 오류는 장애 건수가 아니라 이벤트 수로 센다.** 장애 건수를 세려면 구독 연결의 상태를 따로 추적해야 한다. 경보는 증가율로 걸므로 이벤트 수로 충분하다.
- **기각: 서비스마다 카운터를 따로 둔다.** 경보 규칙이 서비스 수만큼 늘고 새 서비스를 연결할 때마다 경보를 새로 걸어야 한다. 카운터 하나에 `component` 라벨을 두면 `rate(clemvion_redis_fail_open[5m]) > 0` 하나로 전부를 본다.

13곳은 그날 연결한 수다. 2026-11-15 에 채팅 채널 서명 검증 실패 한도(`chat_signature_failure_limit`, `get_failed` · `incr_failed`)를 같은 방법으로 더 연결했다. 같은 영역의 `chat_rate_limit` · `chat_dedup` 은 이미 세고 있었는데 이 한도는 경고 로그만 남기고 있었다(NERV Task `CLE-T-TB33HY`). 2026-11-19 에 비밀번호 재확인 실패 한도(`password_recheck_failure_limit`)도 같은 방법으로 연결했다. 한도가 물러나면 탈취한 토큰으로 비밀번호를 추측하는 예산이 라우트별 한도로 돌아가서 보안 판단이 물러나는 쌍에 올렸다(NERV Task `CLE-T-0KZ7S3`). 2026-11-21 에 요청 빈도 제한 저장소(`throttler`, `incr_failed`)를 연결했다. 이 component 는 제한을 끄지 않고 메모리 저장소로 내려가므로 보안 판단이 물러나는 쌍에 넣지 않았다(NERV Task `CLE-T-JK1JFZ`).

`throttler` 의 Redis 명령은 250ms 안에 답하지 않으면 실패로 본다. 요청마다 도는 경로라 지연에 상한이 필요하다. 공유 연결은 `maxRetriesPerRequest` 가 3 이라 장애 때 명령이 재연결을 기다리며 멈춘다. 실패 뒤 5초 대기는 장애 중 요청마다 250ms 를 기다리지 않게 하려고 둔다. 대기 중 요청은 Redis 를 부르지 않으므로 세지 않는다. 그래도 장애가 이어지면 대기가 끝날 때마다 다시 실패해 카운터가 계속 오른다. 그래서 `rate(clemvion_redis_fail_open[5m]) > 0` 경보는 그대로 걸린다.

### 채팅 채널 인바운드의 한도 도달과 오류 흡수를 카운터로 센다

결정일: 2026-11-14

14차 4번 묶음(NERV Task `CLE-T-A5T8D6`)은 서명 검증 실패 한도 도달과 `202` 로 흡수한 오류를 로그로만 남겼다. 로그로는 비율 · 추세 경보를 걸 수 없어 카운터 두 개를 더했다(NERV Task `CLE-T-5GVB9N`). 라벨은 `provider` 와 `event` 만 둔다. 트리거 id 는 가짓수가 끝없이 늘고 클라이언트 IP 는 남기지 않기로 했기 때문이다. 어느 트리거인지는 같은 시각의 로그로 찾는다.

`provider` 는 받을 수 있는 값의 목록(`CHAT_CHANNEL_PROVIDERS`)과 대조해 목록 밖의 값을 `other` 로 접는다. 저장값을 그대로 라벨에 넣는 안은 기각했다. `provider` 는 트리거 설정 jsonb 에 문자열로 저장된다. 그래서 DTO 검증을 거치지 않은 옛 행이나 손으로 고친 행이 있으면 가짓수가 열린다. 64자로 자르는 안도 기각했다. 길이만 막고 가짓수는 막지 못한다. 목록이 코드에 있으므로 새 프로바이더를 더하면 목록이 함께 늘고 라벨도 따라간다.

### Redis 스팬에는 명령 이름과 큐 이름만 남긴다

결정일: 2026-12-24

계측 라이브러리의 기본 직렬화는 `EVAL` · `EVALSHA` 의 인자를 모두 적는다. BullMQ 는 작업을 Lua 스크립트로 넣으므로 실행 입력과 웹채팅 고객 식별값이 스팬에 실린다. 2026-12-24 에 Redis 7 과 BullMQ 6 을 띄우고 자동 계측이 만든 스팬을 메모리에 모아 확인했다. 작업 진행률(`updateProgress`)과 작업 데이터 갱신(`updateData`)의 값도 남았다(NERV Task `CLE-T-FBATXM`).

- **키를 남기지 않는다.** 키에도 개인 식별값과 서명이 들어간다. 채팅 채널 서명 검증 실패 한도와 Cafe24 설치 실패 잠금의 키에는 클라이언트 IP 가 있고, Cafe24 설치 nonce 의 키에는 쇼핑몰 id 와 HMAC 앞부분이 있다. BullMQ 작업 키에는 작업 id 가 있다. 인자 값만 빼고 키를 남기는 안은 그래서 기각했다.
- **큐 이름은 남긴다.** BullMQ 명령은 대부분 `evalsha` 라서 큐 이름이 없으면 어느 큐의 명령인지 구분할 수 없다. 큐 이름은 코드가 정하는 상수라 사용자 값이 섞이지 않는다.
- **기각: ioredis 계측을 끈다.** Redis 지연과 에러를 트레이스에서 볼 수 없다.
- **node-redis 계측에도 같은 규칙을 준다.** 지금은 그 클라이언트를 쓰지 않아 스팬이 나오지 않는다. 자동 계측 묶음에서 기본으로 켜져 있고 기본 직렬화도 같아서, 나중에 그 클라이언트가 들어오면 같은 문제가 다시 생긴다.
- **에러 메시지는 그대로 둔다.** ioredis 계측에는 에러 메시지를 바꾸는 설정이 없다. 확인한 에러 가운데 인자가 들어간 것은 Redis 가 모르는 명령을 받았을 때뿐이다.
- **HTTP 스팬은 따로 정했다.** [HTTP 스팬에는 URL 의 경로와 쿼리를 남기지 않는다](#http-스팬에는-url-의-경로와-쿼리를-남기지-않는다)를 본다.

### HTTP 스팬에는 URL 의 경로와 쿼리를 남기지 않는다

결정일: 2026-12-26

자동 계측은 URL 을 쿼리 문자열까지 스팬에 적는다. 2026-12-24 에 계측을 켜고 메모리에 모은 스팬에서 `token` · `code` · `api_key` 의 값이 그대로 남는 것을 확인했다(NERV Task `CLE-T-MS03K7`). 이 서버의 URL 에는 인터랙션 토큰, 소셜 로그인과 통합 OAuth 의 인가 코드, Telegram 봇 토큰이 실린다. [시크릿 저장소 「규칙」](../CLE-INT/CLE-INT-SECRET.md#규칙) 14 는 시크릿 저장소의 평문을 로그와 메트릭에 내보내지 않게 한다. 같은 원칙을 트레이스와 URL 의 토큰에도 적용한다.

- **URL 에서 온 값은 남겨도 되는 것만 남긴다.** 라우트 이름은 코드가 정한 값이고 호스트는 상대를 구분하는 데 필요하다. 경로에는 Telegram 봇 토큰, 메신저 웹훅 주소의 비밀값, 고객 주문 번호가 들어갈 수 있다.
- **기각: 비밀값이 실리는 쿼리 이름을 목록으로 가린다.** 경로에 있는 토큰을 막지 못한다. 워크플로우의 HTTP 노드는 사용자가 정한 주소를 부르므로 이름을 미리 알 수 없다. `fetch` 와 컨트롤러 계측에는 목록을 바꾸는 설정도 없다.
- **기각: 계측마다 훅으로 덮어쓴다.** 컨트롤러 계측에는 훅이 없다. 계측이 늘 때마다 빠진 곳을 다시 찾아야 한다. 내보내기 직전 한 곳에서 거르면 나중에 더한 계측에도 적용된다.
- **에러 메시지는 거르지 않는다.** `http` 와 `fetch` 의 연결 실패를 실제 계측으로 확인했고 메시지에 URL 의 경로와 쿼리가 없었다. 에러 메시지까지 지우면 실패 원인을 스팬에서 볼 수 없다.
- **보내는 요청의 경로를 잃는다.** 같은 호스트의 어느 API 를 불렀는지는 스팬만으로 알 수 없다. API 요청 안에서 부른 것은 부모 스팬의 라우트로, 노드와 SOP 도구가 Cafe24 · MakeShop · HTTP 연결로 부른 것은 통합 활동 로그의 `api_path` 로 찾는다. 큐 워커가 그 밖의 경로로 부른 요청은 호스트까지만 알 수 있다.
- **URL 과 IP 밖의 속성은 남긴다.** 스킴, 서버 주소, 프로토콜 버전에는 요청마다 달라지는 비밀값이 없다. User-Agent 는 클라이언트가 보낸 값이지만 비밀값을 싣는 자리가 아니고 특정 클라이언트에서만 나는 문제를 찾는 데 쓴다.
- **클라이언트 IP 를 남기지 않는다.** 지연과 에러를 찾는 데 쓰지 않는다. 로그인 세션과 로그인 이력의 IP 는 [계정과 워크스페이스 데이터 흐름 — 사용자 · 인증 엔티티](../CLE-ACCT/CLE-ACCT-DATA-MODEL.md)에, 감사 로그의 IP 는 [감사 로그 — 기록과 조회](CLE-OBS-AUDIT-RECORD.md)에 있는 테이블에 따로 저장한다.
