---
id: "CLE-INT-MCP-CONN"
title: "MCP 클라이언트 — 연결과 URL 검증"
type: "design"
version: 10
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-INT-MCP"
ancestors: ["CLE-VISION", "CLE-INT", "CLE-INT-MCP"]
area: "CLE-INT"
content_hash: "0c386280f81a8cc58caab4da97e057156e37572a7902bd830a75c0710283dc40"
read_as: "approved_fallback"
task: "CLE-T-J2CN91"
source_paths: []
mirror_sha256: "910f8013f2403752b4f149e135c4d716ade085019631fb7875fb8ad969a40dc0"
etag: "sha256-d10164e08753ae2479a74733678c53331f7aec76ba2cfbc790de4fb7d07d0cf4"
---
## 개요

이 문서는 [MCP 클라이언트](CLE-INT-MCP.md) 의 하위 문서로 외부 MCP 서버와의 연결(Streamable HTTP transport, URL 검증과 SSRF 차단, 환경 변수, 연결 수명, 연결 테스트, 도구 목록 조회)을 정한다.

## Streamable HTTP (외부 서버)

`service_type='mcp'` 통합에 적용한다. MCP 의 Streamable HTTP transport 만 지원한다.

| 항목 | 동작 |
|------|------|
| 엔드포인트 | 통합 `credentials.url` 의 단일 URL. 클라이언트 → 서버는 `POST`, 서버 → 클라이언트는 `GET` + `text/event-stream` |
| 세션 | 서버가 `Mcp-Session-Id` 응답 헤더로 발급하면 이후 모든 요청에 같은 헤더를 되돌려 보낸다. 발급하지 않으면 stateless 모드다 |
| 프로토콜 버전 | 클라이언트 SDK 가 협상한다. 서버가 지원하지 않는 버전을 거부하면 connect 단계 실패로 보고 `MCP_CONNECT_FAILED` 로 처리한다([에러 코드](CLE-INT-MCP-ERROR.md#에러-코드)) |
| 인증 | HTTP 헤더. 인증 유형별 매핑은 [서비스별 인증 방식과 자격 증명](CLE-INT-AUTH.md#mcp-서버) |

## 자격 증명과 URL 검증

자격 증명(`credentials`) 필드는 [서비스별 인증 방식과 자격 증명](CLE-INT-AUTH.md#mcp-서버) 이 정한다. 요약하면 공통 `url`(https, 필수)·`default_headers` 와 인증 유형별 `token`(🔒) 또는 `header_name`·`value`(`value` 만 🔒)다. 비밀 필드는 모두 AES-256-GCM 으로 암호화한다([통합 데이터와 흐름](CLE-INT-DATA.md#암호화)).

URL 검증과 SSRF 차단은 외부 HTTP transport 에만 적용한다. 내부 MCP 브리지는 외부 fetch 가 없어 적용하지 않는다.

1. `url` 은 HTTPS 만 받는다. 연결 테스트에서 `https://` 로 시작하는지 확인하고, 아니면 `MCP_HTTPS_REQUIRED` 를 낸다. 파싱할 수 없는 URL 도 같은 코드다.
2. 호스트가 다음 중 하나이면 `MCP_HOST_BLOCKED` 로 막는다. IP 리터럴은 SSRF 가드 넷(통합 노드 · 알림 웹훅 · MCP · LLM)이 함께 쓰는 대역표(`ip-classifier.ts`)로 판정한다.
   - loopback(`127.0.0.0/8`, `::1`, `localhost`), link-local(`169.254.0.0/16`, `fe80::/10`)
   - RFC 1918 사설 대역(`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`)
   - 그 밖의 특수 대역(통신사 공유 주소 CGNAT `100.64.0.0/10`, `0.0.0.0/8`, `192.0.0.0/24`, `198.18.0.0/15`, 멀티캐스트 `224.0.0.0/4`, 예약 `240.0.0.0/4`, IPv6 미지정 주소 `::`, 옛 site-local `fec0::/10`, 멀티캐스트 `ff00::/8`, NAT64 local-use prefix `64:ff9b:1::/48`)
   - IPv6 unique-local(`fc00::/7`)
   - IPv4 를 품은 IPv6 리터럴. IPv4-mapped(`::ffff:0:0/96`), IPv4-compatible(`::/96`), 상태 없는 변환 SIIT(`::ffff:0:0:0/96`), IPv6→IPv4 변환 NAT64 의 well-known prefix(`64:ff9b::/96`), 6to4(`2002::/16`)는 품은 IPv4 를 위 대역으로 판정한다. 공인 IPv4 를 품었으면 통과한다. 판정 범위의 기준 문서는 [알림 웹훅 「SSRF 방지」](../CLE-IX/CLE-EIA-NOTIFY-SSRF.md#ssrf-방지) 다
   - 정규화하지 못한 IPv6 모양 리터럴(판정할 수 없으면 막는다)
   - 클라우드 메타데이터 호스트 이름(`metadata.google.internal`, `metadata.azure.com` 등)
3. 호스트가 IP literal 이 아니면 연결할 때마다 connect 직전에 호스트 이름을 DNS 로 해석하고, 돌아온 주소를 모두 2항과 같은 판정으로 검사한다. 주소가 하나라도 막히는 대역이면 연결하지 않고 같은 코드(`MCP_HOST_BLOCKED`)로 막는다. AI 에이전트 노드 실행에서는 다른 connect 실패와 같이 `MCP_CONNECT_FAILED` 로 모인다([에러 코드](CLE-INT-MCP-ERROR.md#에러-코드)). SOP 도구 실행기에서는 원래 코드가 그대로 나온다.
   - 에러 message 에는 호스트 이름만 싣고 해석된 주소는 싣지 않는다. 주소는 서버 경고 로그에만 남긴다.
   - DNS 해석에는 connect 와 같은 타임아웃(`MCP_CONNECT_TIMEOUT_MS`, 기본 10s)을 따로 둔다. 그 안에 끝나지 않으면 검사를 건너뛰지 않고 `TimeoutError` 로 끝낸다. 연결 테스트와 노드 실행 모두 `MCP_TIMEOUT` 이다.
   - 시간 초과가 아닌 DNS 해석 실패(해석기가 던지는 그 밖의 예외 모두)는 막지 않고 넘긴다. 해석되지 않는 호스트에는 SDK 의 fetch 도 닿지 못하므로 connect 실패로 끝난다.
   - 실제 연결도 같은 판정을 거친다. transport 에 판정 fetch 를 넘겨, 연결할 때 푼 주소를 모두 2항과 같은 판정으로 다시 검사한다. 하나라도 막히면 연결하지 않고 같은 코드(`MCP_HOST_BLOCKED`)로 막는다. 판정을 통과한 주소로만 연결하므로 검사와 연결 사이에 DNS 응답이 바뀌어도(DNS rebinding) 막힌 대역에 닿지 않는다. SDK 가 따라가는 같은 출처 리다이렉트도 이 fetch 로 나간다. TLS 의 SNI 와 인증서 검증은 URL 의 호스트 이름으로 한다. message 와 로그 규칙은 위와 같다([Rationale](#연결할-때-푼-주소를-다시-판정한다)).
   - `MCP_ALLOW_INSECURE_URL=true` 이면 이 검사와 연결 시점 판정을 모두 건너뛴다. `ALLOW_PRIVATE_HOST_TARGETS` 는 읽지 않는다.
4. 이 규칙은 연결 테스트, 도구 목록 조회, 노드 실행, SOP 도구 실행기의 connect 에 똑같이 적용한다. 다른 아웃바운드 경로의 SSRF 가드는 [HTTP Request 노드](../CLE-NODE-INT/CLE-NODE-HTTP.md#실행-로직)와 [LLM 클라이언트](../CLE-AI/CLE-AI-LLM.md#ssrf-가드)에 있다.

**로컬 개발용 우회 플래그**: 환경 변수 `MCP_ALLOW_INSECURE_URL` 이 `true` 나 `1` 이면 다음이 바뀐다.

- `http://` URL 을 받는다. `file://`·`ws://` 같은 다른 scheme 은 여전히 거부한다.
- 위 SSRF 호스트 차단 목록 전체를 건너뛴다(loopback·RFC 1918·클라우드 메타데이터 모두 등록 가능). connect 직전 해석 주소 검사(3항)도 건너뛴다.

이 플래그는 운영 환경에서 절대 켜면 안 된다. 등록된 URL 을 그대로 믿게 되어 SSRF 방어면이 다시 열린다. 기본값은 `false` 이고 `codebase/backend/.env.example` 에 경고와 함께 적는다.

**운영 환경 가드**: `NODE_ENV=production` 에서 `MCP_ALLOW_INSECURE_URL` 이 켜져 있으면 부팅을 거부한다(`main.ts` 의 `assertProductionConfig`, `OAUTH_STUB_MODE`·`LLM_STUB_MODE` 와 같은 형태). 켜짐으로 보는 값과 가드 전체 목록은 [세션과 토큰 — 운영 환경 가드 「운영 환경 가드」](../CLE-ACCT/CLE-ACCT-SESSION-GUARD.md#운영-환경-가드) 에 있다. 셀프 호스팅(VPC 내부 호스트 등)에 정당한 용도가 있는 `ALLOW_PRIVATE_HOST_TARGETS`(HTTP Request·Database Query·Send Email 통합 노드 SSRF 가드의 공통 플래그, [HTTP Request 노드](../CLE-NODE-INT/CLE-NODE-HTTP.md#실행-로직))는 정책이 달라 throw 가 아니라 warn 으로 둔다. 운영에서 켜져 있으면 부팅은 하되 경고 로그를 남긴다([Rationale](#ssrf-우회-플래그를-throw-와-warn-으로-나눈다)).

## 환경 변수

| 변수 | 기본값 | 뜻 |
|------|--------|----|
| `MCP_MAX_CONCURRENT_CONNECTIONS` | 20 | 백엔드 프로세스 하나의 동시 connect 상한. 외부 HTTP transport 만 센다 |
| `MCP_CONNECT_TIMEOUT_MS` | 미설정 시 [타임아웃](#타임아웃) 기본값 | connect 타임아웃을 바꾼다 |
| `MCP_ALLOW_INSECURE_URL` | `false` | 로컬 개발용 우회 플래그. 운영에서 켜면 부팅 거부 |
| `MCP_CALL_TIMEOUT_MS` | 30000 | `tools/call` 타임아웃(ms). [도구 목록 조회](#도구-목록-조회) 전체의 한도로도 쓴다 |
| `MCP_LIST_TIMEOUT_MS` | 10000 | `tools/list` 타임아웃(ms) |
| `MCP_MAX_RESPONSE_BYTES` | 102400 | 도구 결과 크기 상한(byte). 넘으면 `MCP_RESPONSE_TOO_LARGE` 로 바꾼다([격리 원칙](CLE-INT-MCP-ERROR.md#격리-원칙)). SOP 의 MCP 바인딩은 같은 값을 쓰고 넘으면 `output_mismatch` 로 끝낸다([응답](../CLE-SOP/CLE-SOP-TOOL-SERVICE-MCP.md#응답)) |
| `MCP_MAX_READ_BYTES` | 5242880 | 서버의 응답을 읽는 단계의 상한(byte). [응답 읽기 한도](#응답-읽기-한도) |

`McpClientService` 는 `MCP_MAX_CONCURRENT_CONNECTIONS`·`MCP_CONNECT_TIMEOUT_MS`·`MCP_ALLOW_INSECURE_URL` 을 `process.env` 로 직접 읽지 않고 ConfigService 의 `mcp.*` namespace(`registerAs('mcp')`, `common/config/mcp.config.ts`)로 읽는다. 서비스 계층의 환경 변수 접근을 한곳에 모으기 위해서다. `MCP_MAX_RESPONSE_BYTES`·`MCP_MAX_READ_BYTES`·`MCP_CALL_TIMEOUT_MS`·`MCP_LIST_TIMEOUT_MS` 는 `mcp-limits.ts` 가 `process.env` 에서 읽고 MCP 를 부르는 모든 경로가 이 상수를 함께 쓴다. 도구 공급자(`mcp-tool-provider.ts`)는 `MCP_CONNECT_TIMEOUT_MS` 를 `process.env` 로 직접 읽는다. `MCP_ALLOW_INSECURE_URL` 의 단일 출처는 `McpClientService.allowInsecureUrl` getter 이고, `McpToolProvider` 는 주입받은 인스턴스로 같은 값을 쓴다. 부팅 시점 값이라 바꾸면 재기동해야 반영된다.

## capabilities 캐시를 두지 않는다

`credentials.cached_capabilities` 캐시는 채택하지 않는다(비채택, 2026-07-16). 노드 설정 화면의 미리보기는 매번 live `initialize` 결과([연결 테스트](#연결-테스트))를 쓰는 지금 방식이 정식 경로다. 이유와 재개 조건은 [Rationale](#capabilities-캐시를-채택하지-않는다-r-wontdo-cached-capabilities) 에 있다.

## 연결 수명

### 단위

SOP 도구 실행기는 도구를 부를 때마다 연결하고 끝나면 닫는다([보내는 순서](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MCP.md#보내는-순서)). 아래는 AI 에이전트 노드의 규칙이다.

AI 에이전트 노드 실행 1회가 MCP 세션 1회다. 노드 실행이 시작되면 `mcpServers` 에 등록된 통합마다 필요할 때 연결하고, 노드 실행이 끝나거나 멀티턴이 입력 대기(`waiting_for_input`)에 들어가면 닫는다.

| 시점 | 동작 |
|------|------|
| AI 에이전트 `execute` 진입 | `mcpServers` 목록만 조회한다. 연결은 미룬다 |
| `buildTools` 첫 호출 | 서버마다 connect → `initialize` → capability 검사 → `tools/list`. `resources`·`prompts` capability 를 보고하면 각 list 도 부른다 |
| LLM 이 `mcp_*` 도구 호출 | 같은 세션에서 `tools/call` 또는 메타 도구 RPC 를 부른다 |
| 노드 종료 또는 입력 대기 진입 | 모든 세션을 닫는다. 재개할 때 `mcpServers` 설정으로 결정적으로 다시 연결한다 |
| 같은 노드 멀티턴의 N+1 턴 | 입력 대기에 들어가지 않은 메모리 안 턴이면 같은 세션을 유지한다 |

### 재연결과 재개

멀티턴 AI 에이전트가 입력 대기로 멈추면 세션을 닫는다. 사용자 메시지를 받아 재개할 때 같은 `mcpServers` 로 새 세션을 만든다. 세션 ID 와 capability 목록은 재개 때 다시 조회해도 안전하게 설계했고, AI 에이전트 내부 상태(`messages` 등)는 영향을 받지 않는다.

### 동시성과 풀링

한 노드 실행 안에서 한 서버로의 connect 는 한 번만 일어난다(`(integrationId, executionId)` 캐시). 노드 사이나 실행 사이에는 세션을 공유하지 않는다. 사용자 격리와 세션 수명을 단순하게 두려고 일부러 풀을 키우지 않는다. 동시 connect 수는 백엔드 프로세스마다 `MCP_MAX_CONCURRENT_CONNECTIONS`(기본 20)로 제한하고 모든 워크스페이스와 SOP 도구 실행기의 연결을 함께 센다. 연결을 마치면 자리를 비운다.

내부 MCP 브리지에서는 connect·`initialize`·close 가 모두 no-op 이다. `buildTools` 는 메타데이터 테이블로 도구 목록을 메모리에서 바로 만들고, `tools/call` 은 직접 함수 호출이다. `(integrationId, executionId)` 캐시 규칙은 같이 적용한다(브리지 인스턴스가 같은 실행 안에서 한 번 lazy init). `MCP_MAX_CONCURRENT_CONNECTIONS` 는 외부 HTTP transport 만 세고 내부 MCP 브리지에는 따로 상한이 없다.

### 타임아웃

| 단계 | 기본 타임아웃 |
|------|-------------|
| connect + initialize | 10s |
| `tools/list`, `resources/list`, `prompts/list` | 10s |
| `tools/call`, `resources/read`, `prompts/get` | 30s |

타임아웃은 환경 변수로 바꿀 수 있다. 넘기면 [에러 처리](CLE-INT-MCP-ERROR.md)에 따라 격리한다. SOP 도구 실행기에서는 단계마다의 한도와 별개로 호출 전체에 [도구 시한](../CLE-SOP/CLE-SOP-TOOL-CALL.md#시한과-취소)이 걸린다.

### 응답 읽기 한도

`McpClientService` 는 서버의 응답을 `MCP_MAX_READ_BYTES`(기본 5MB)까지만 읽는다. AI 에이전트 노드 · 연결 테스트 · 도구 목록 조회 · SOP 도구 실행기에 모두 걸리고 `MCP_ALLOW_INSECURE_URL` 을 켜도 걸린다.

- 압축을 푼 바이트를 센다. JSON 응답은 본문 전체를, `text/event-stream` 응답은 메시지 하나를 센다. 오래 열린 스트림에서 받은 양을 더하지 않는다.
- 넘으면 읽기를 멈추고 그 응답의 연결을 끊는다. 그 요청만 실패하고 세션은 남는다.
- 2xx 밖 응답은 형식과 상관없이 본문 전체를 센다. 한도를 넘어도 상태 코드로 판정한다.
- 여러 쪽을 읽는 도구 목록은 쪽마다 직렬화한 크기를 더해 같은 한도로 막는다. 넘긴 쪽은 버리고 거기서 멈춘다.
- `MCP_MAX_RESPONSE_BYTES` 보다 작으면 부팅 때 경고 로그를 남기고 `MCP_MAX_RESPONSE_BYTES` 를 쓴다.

한도를 넘은 실패의 코드는 `MCP_READ_LIMIT_EXCEEDED` 다. AI 에이전트 노드만 다른 실패와 같은 코드를 쓴다([격리 원칙](CLE-INT-MCP-ERROR.md#격리-원칙)).

## 연결 테스트

[통합 관리](CLE-INT-MANAGE.md)의 저장 전 연결 테스트(`POST /api/integrations/preview-test`)와 같은 방식이다. MCP 서비스의 테스트 순서는 다음과 같다.

1. [자격 증명과 URL 검증](#자격-증명과-url-검증) 1~3항으로 URL 을 검사한다. 호스트 이름 해석이 시간을 넘기면 `MCP_TIMEOUT` 이다.
2. Streamable HTTP 클라이언트로 connect 한 뒤 `initialize` 를 부른다(10초 타임아웃).
3. 응답의 `capabilities` 와 `serverInfo` 를 메모리에 둔다.
4. (선택) `tools/list` 를 한 번 불러 도구 개수 미리보기를 만든다.
5. 세션을 닫는다.

성공하면 응답 본문에 다음을 싣는다. 화면은 이 값으로 capability 미리보기를 그린다.

```json
{
  "capabilities": { "tools": {}, "resources": {}, "prompts": {} },
  "serverInfo": { "name": "filesystem-mcp", "version": "1.2.0" },
  "preview": { "toolCount": 12, "resourceSupported": true, "promptSupported": false }
}
```

**실패 응답 형식**: `preview-test` 와 저장된 통합의 `POST /api/integrations/:id/test` 는 실패해도 예외를 던지지 않는다. HTTP 200 OK 본문에 `{ success: false, code, message }` 를 담아 돌려준다. MCP 테스트가 낸 실패의 `code` 는 [에러 코드](CLE-INT-MCP-ERROR.md#에러-코드) 중 `MCP_HTTPS_REQUIRED`·`MCP_HOST_BLOCKED`·`MCP_AUTH_FAILED`·`MCP_CONNECT_FAILED`·`MCP_LIST_FAILED`·`MCP_TIMEOUT`·`MCP_READ_LIMIT_EXCEEDED` 다. connect 나 `tools/list` 가 `TimeoutError` 로 만료되면 `MCP_TIMEOUT` 이다. 화면 문구는 [통합 관리 — 연결 테스트](CLE-INT-MANAGE-RUN.md#연결-테스트) 를 따른다. `:id/test` 가 테스트 전에 거절하는 경우(자격 증명 복호화 실패 등)의 코드는 [통합 관리 「연결 테스트」](CLE-INT-MANAGE.md#연결-테스트) 가 정한다.

**이미 저장된 통합의 자격 증명 교체**: `POST /api/integrations/:id/rotate` 도 새 값으로 같은 테스트를 먼저 돌린다. 실패하면 저장하지 않고 400 으로 거절한다([통합 관리 「에러 코드」](CLE-INT-MANAGE.md#에러-코드)).

## 도구 목록 조회

`GET /api/integrations/:id/mcp-tools` 는 저장된 MCP 통합의 도구 목록을 읽는다. 절차집 편집기가 [MCP 바인딩](../CLE-SOP/CLE-SOP-BOOK-UI.md#바인딩-편집기)의 도구와 입력 규격 사본을 채울 때 쓴다.

- 편집자 이상만 부른다. 볼 수 없는 통합(없는 통합, 다른 워크스페이스의 통합, 남의 개인 통합)은 상세 조회와 같이 404 다.
- 호출 빈도는 연결 테스트와 같다([요청 빈도 제한](../CLE-API/CLE-API-CONV-RATE.md#7-요청-빈도-제한)).
- 연결 테스트와 같은 길로 URL 검증과 SSRF 차단을 거쳐 연결한 뒤 `tools/list` 를 `nextCursor` 를 따라 읽고 세션을 닫는다. 도구는 부르지 않는다. 결과를 저장하지 않는다.
- 도구 500개나 20쪽, 또는 [읽기 한도](#응답-읽기-한도)에서 멈춘다. 남은 도구가 있으면 `truncated` 가 `true` 다. 한 쪽이 혼자 읽기 한도를 넘으면 실패다.
- 연결부터 마지막 쪽까지 전체를 `MCP_CALL_TIMEOUT_MS`(기본 30초)로 묶는다. [단계마다의 한도](#타임아웃)와 따로 걸리고 넘으면 `MCP_TIMEOUT` 이다.

```json
{
  "data": {
    "items": [
      { "name": "create_ticket", "title": "티켓 만들기", "description": "…", "inputSchema": { "type": "object" } }
    ],
    "truncated": false
  }
}
```

- `title` 과 `description` 은 서버가 알린 값이 있을 때만 싣는다. 응답에 서버 주소와 자격 증명을 싣지 않는다.
- 실패는 에러 봉투로 답한다. 코드는 연결 테스트와 같은 것을 쓴다. 다만 서버가 401 · 403 으로 답하면 연결 단계든 목록 조회 단계든 `MCP_AUTH_FAILED` 다.
- 서버가 돌려준 글은 싣지 않는다. 502 의 `message` 는 [5xx 공통 문구](../CLE-API/CLE-API-ERROR.md#21-형식)로 바뀐다. 화면은 `code` 로 안내 문구를 고른다.

| HTTP | 코드 | 경우 |
| --- | --- | --- |
| 400 | `INTEGRATION_TYPE_MISMATCH` | MCP 통합이 아니다 |
| 400 | `INTEGRATION_NOT_CONNECTED` | 연결됨 상태가 아니다 |
| 400 | `INTEGRATION_CREDENTIALS_UNREADABLE` | 저장된 자격 증명을 복호화하지 못했다 |
| 400 | `MCP_HTTPS_REQUIRED` · `MCP_HOST_BLOCKED` | 등록한 URL 을 쓸 수 없다 |
| 400 | `MCP_AUTH_FAILED` | 자격 증명이 없거나 형식이 틀리거나 서버가 거절했다 |
| 429 | `RATE_LIMITED` | 분당 한도나 동시 상한을 넘었다 |
| 502 | `MCP_CONNECT_FAILED` · `MCP_LIST_FAILED` · `MCP_TIMEOUT` · `MCP_READ_LIMIT_EXCEEDED` | 서버에 닿지 못했거나 서버가 쓸 수 있는 목록을 돌려주지 않았다 |

- 연결 테스트와 같이 활동 로그를 남기지 않고 통합 상태도 바꾸지 않는다. 동시에 도는 수의 상한도 연결 테스트와 함께 쓴다.

## 클라이언트 라이브러리

백엔드는 공식 TypeScript SDK `@modelcontextprotocol/sdk` 의 Streamable HTTP transport 모듈만 쓴다. stdio·websocket 모듈은 import 하지 않아 SDK import 범위를 줄인다. NestJS `McpClientModule` 이 SDK 를 감싸 워크스페이스 격리·로깅·타임아웃을 넣는다.

## Rationale

### 도구 목록 조회는 실패를 HTTP 상태로 돌려준다

결정일: 2026-12-26

- 연결 테스트는 실패도 확인한 결과라서 200 본문에 싣는다. 도구 목록 조회는 목록을 받지 못하면 돌려줄 결과가 없으므로 에러 봉투로 답한다.
- 상대 서버 쪽 실패는 502 다([HTTP API 규약](../CLE-API/CLE-API-CONV.md#규칙) 규칙 11). `MCP_AUTH_FAILED` 는 400 이다. 사용자가 저장한 자격 증명을 고쳐야 풀리기 때문이다. 서버의 401 · 403 을 이 코드로 내는 것도 같은 이유다. 연결 테스트가 내는 코드는 바꾸지 않았다. 채팅 채널의 [`BOT_TOKEN_INVALID`](../CLE-CHAT/CLE-CHAT-CORE-TOKEN.md) 와 기준이 같다.
- 자격 증명 교체는 연결 테스트가 어떤 이유로 실패해도 [400](CLE-INT-MANAGE-RUN.md#자격-증명-교체의-연결-테스트-실패는-400-이다)이다. 그쪽은 저장을 거절하는 응답이라 그대로 둔다.
- 기각: 모두 400 으로 답하는 안. 화면이 고칠 수 있는 설정 문제와 잠시 뒤 다시 해 볼 서버 장애를 상태 코드로 가르지 못한다.
- 쪽마다 한도가 있어도 20쪽이면 몇 분이 걸린다. 그동안 편집 화면이 기다리지 않게 전체 한도를 둔다. 값은 `MCP_CALL_TIMEOUT_MS` 를 함께 쓰고 새 환경 변수를 만들지 않았다.

### 응답을 읽는 단계에도 한도를 둔다

결정일: 2026-12-26

`MCP_MAX_RESPONSE_BYTES` 는 다 읽은 결과의 크기를 본다. 그래서 큰 응답은 버려질 것이어도 메모리에 모두 올라왔다. NERV Task `CLE-T-D5AEF6` 에서 읽는 단계의 한도를 더했다.

- 새 환경 변수로 나눴다. 기각: `MCP_MAX_RESPONSE_BYTES` 에서 바로 끊는 안. AI 에이전트의 미리보기가 사라지고 100KB 를 넘는 도구 목록도 읽지 못한다.
- 기본값 5MB 는 도구 규격이 많은 서버의 목록을 받을 만큼 크게 잡은 값이다. 실제 서버에서 재어 고른 값은 아니다.
- 스트림은 메시지마다 센다. 기각: 연결에서 받은 양을 모두 더하는 안. 오래 열린 스트림이 정상인데도 끊긴다.
- 세션은 닫지 않는다. AI 에이전트 노드는 같은 세션으로 다른 도구를 계속 부른다.

### 동시 connect 상한은 프로세스마다 센다

결정일: 2026-12-26

전에는 「워크스페이스 단위」 로 적었다. 코드는 백엔드 프로세스의 상한 하나로 세므로 본문을 코드에 맞췄다. 워크스페이스끼리 나누지 않아서 한 워크스페이스가 연결을 몰아 열면 다른 워크스페이스도 기다린다.

### stdio transport 를 지원하지 않는다

멀티테넌트 SaaS 백엔드에서 사용자마다 subprocess 를 spawn 하면 세 가지 문제가 있다. 프로세스·보안 격리 비용이 들고, 임의 명령 실행 권한이 드러나고, «워크스페이스 공용 자원» 모델과 맞지 않는다. 그래서 MVP 에서 뺐다. stdio 는 나중에 데스크톱 브리지 에이전트로 우회 노출하는 별도 스펙으로 나눈다.

### SSRF 우회 플래그를 throw 와 warn 으로 나눈다

운영 환경 부팅 차단에서 «절대 금지» 플래그(`MCP_ALLOW_INSECURE_URL`)는 부팅 throw 로, «정당한 용도가 있는» 플래그(`ALLOW_PRIVATE_HOST_TARGETS`, VPC 내부 호스트 같은 셀프 호스팅 용도)는 warn 으로 나눈다. 기준은 그 플래그에 정당한 운영 용도가 있느냐다. 잘못 나누면 정당한 셀프 호스팅 배포를 막거나(지나친 throw) SSRF 표면을 열어 둔다(지나친 warn).

### IPv4 를 품은 IPv6 리터럴을 품은 IPv4 로 판정한다

결정일: 2026-11-01

외부 MCP 서버 URL 의 호스트가 IPv4 를 품은 IPv6 리터럴이면 품은 IPv4 를 IPv4 차단 대역으로 다시 판정한다. 작업은 NERV Task `CLE-T-DCQWEB` 다.

- 그때까지 MCP 가드는 점 표기(`::ffff:127.0.0.1`)만 보는 정규식으로 IPv4-mapped 를 판정했다. 그러나 Node 의 `URL` 은 hostname 을 `[::ffff:7f00:1]` 같은 16진 표기로 바꿔 돌려준다. 그래서 그 정규식은 한 번도 맞지 않았고 loopback · 메타데이터 주소가 통과했다.
- 판정 범위는 IPv4-mapped · IPv4-compatible · SIIT · NAT64 `/96` 넷이다. 6to4 와 NAT64 local-use prefix 는 이때 판정하지 않았고, 2026-11-20 에 대역표를 합치면서 판정하게 됐다([대역표를 SSRF 가드 넷이 함께 쓴다](#대역표를-ssrf-가드-넷이-함께-쓴다)). 근거는 [알림 웹훅 Rationale 「IPv4 를 품은 IPv6 리터럴을 품은 IPv4 로 판정한다」](../CLE-IX/CLE-EIA-NOTIFY-SSRF.md#ipv4-를-품은-ipv6-리터럴을-품은-ipv4-로-판정한다) 에 있다. IPv4-mapped 만 판정하는 안은 기각했다. NAT64 망에서는 다른 표기로도 사설 IPv4 에 닿을 수 있기 때문이다.
- 이 헬퍼는 환경 변수를 읽지 않는다. MCP 의 우회 수단은 `MCP_ALLOW_INSECURE_URL` 뿐이다.

### 호스트 이름은 연결 직전에 해석해 주소를 검사한다

결정일: 2026-11-05

외부 MCP 서버 URL 의 호스트 이름을 connect 직전에 DNS 로 해석하고, 돌아온 주소를 리터럴과 같은 판정으로 검사한다. 작업은 NERV Task `CLE-T-RAPNHB` 다.

- SDK 의 Streamable HTTP transport 는 주소를 검사하지 않는다. 그래서 사설 주소로 풀리는 호스트 이름(예: `127.0.0.1` 을 돌려주는 공개 도메인)은 리터럴 검사를 통과해 그대로 연결됐다. 기각: 본문을 구현에 맞춰 이 검사를 빼는 안.
- 판정은 2항의 MCP 가드를 그대로 쓴다. IPv4 를 품은 IPv6 주소와 NAT64 도 리터럴과 같이 판정한다. HTTP Request 노드 가드(`assertSafeOutboundHostResolved`)를 가져다 쓰는 안은 기각했다. 그 가드는 `ALLOW_PRIVATE_HOST_TARGETS` 를 읽어 MCP 의 우회 수단이 둘이 된다. 그때는 판정 범위도 MCP 가드보다 좁았다(「IPv4 를 품은 IPv6 리터럴을 품은 IPv4 로 판정한다」).
- 차단 message 는 리터럴 차단과 같게 호스트 이름만 싣는다. 연결 테스트는 차단 오류의 message 를 그대로 화면에 돌려주므로, 해석된 주소를 실으면 등록 화면이 내부 DNS 를 알아보는 통로가 된다. 호스트 이름은 등록하는 사람이 직접 넣은 값이라 돌려줘도 새로 드러나는 정보가 없다. HTTP Request 노드가 차단 message 를 한 문장으로 일반화한 결정(CLE-NODE-HTTP Rationale 「사설망 차단 메시지 일반화 (2026-07-05)」)과 다른 이유다. 그 결정이 가리려던 것은 해석된 IP 와 차단 사유다.
- DNS 해석 실패는 막지 않고 넘긴다(fail-open). 해석되지 않는 호스트에는 연결도 되지 않으므로 SSRF 가 성립하지 않고, 실패는 connect 실패로 드러난다. HTTP Request 노드 가드의 구현(`assertSafeOutboundHostResolved`)도 해석 실패를 넘긴다.
- 해석 시간 초과는 넘기지 않는다. 해석은 connect 의 AbortController 타임아웃보다 앞에서 돌아서, 상한이 없으면 connect 를 따로 감싸지 않는 연결 테스트 요청은 해석이 끝날 때까지 응답 없이 기다린다. 시간 초과를 넘기는 쪽으로 정하면 DNS 응답을 늦추는 것만으로 검사를 건너뛸 수 있다. 그래서 해석에 connect 와 같은 상한을 두고, 넘기면 connect 시간 초과와 같은 `MCP_TIMEOUT` 으로 끝낸다.
- 그때는 검사와 연결 사이의 DNS rebinding 을 막지 못했다. 해석한 주소로 연결을 고정하려면 SDK 의 fetch 를 바꿔 끼워야 해서 미뤘다. 2026-11-14 에 연결 시점 판정으로 닫았다([연결할 때 푼 주소를 다시 판정한다](#연결할-때-푼-주소를-다시-판정한다)).
- 리다이렉트로 다른 호스트에 닿는 경로는 없다. `@modelcontextprotocol/sdk` 1.32 의 Streamable HTTP transport 는 `redirectPolicy` 를 주지 않으면 호스트가 같은 리다이렉트만 따라가고(같은 scheme · 포트, 또는 기본 포트의 `http` → `https`), 이 클라이언트는 그 옵션을 주지 않는다. HTTP Request 노드의 리다이렉트 홉 처리(`followRedirectsSafely`, CLE-T-FC2BWA)는 MCP transport 에 쓰지 않는다.

### 연결할 때 푼 주소를 다시 판정한다

결정일: 2026-11-14

NERV Task `CLE-T-BS1WD1` 에서 transport 의 `fetch` 옵션으로 판정 fetch 를 넘겼다. 이 fetch 는 연결에 쓰는 주소 조회(undici `Agent` 의 `connect.lookup`)에 2항의 판정을 넣은 dispatcher 로 요청을 보낸다.

- **검사 결과로 고정하지 않고 연결할 때 다시 판정한다.** 판정한 주소와 연결하는 주소가 같은 조회 결과라서 판정을 거치지 않은 주소로는 연결하지 않는다. 요청마다 dispatcher 를 만들지 않아도 되고 keep-alive 연결을 다시 쓴다. HTTP Request 노드도 같은 방식이다([HTTP Request 노드 — 실행 로직](../CLE-NODE-INT/CLE-NODE-HTTP-EXEC.md) Rationale 「연결할 때 푼 주소를 다시 판정한다」).
- **판정 함수는 2항의 MCP 가드다.** 공용 헬퍼(`createGuardedLookupDispatcher`)는 판정 함수를 받기만 하고 환경 변수를 읽지 않는다. 그래서 2026-11-05 에 HTTP Request 노드 가드를 쓰지 않기로 한 이유(우회 수단이 둘이 된다)가 그대로 지켜진다. 우회 수단은 `MCP_ALLOW_INSECURE_URL` 하나다.
- **connect 직전 검사(3항)는 남겼다.** 해석에 상한을 두고 넘기면 `MCP_TIMEOUT` 으로 끝내는 규칙이 거기에 있다. 연결 시점 판정만 두면 DNS 응답을 늦추는 공격이 connect 타임아웃까지 연결 테스트를 붙잡는다.
- 연결 시점 차단은 SDK 와 fetch 가 감싼 오류의 `cause` 에서 판정 오류를 꺼내 사전 검사와 같은 오류로 던진다. message 에는 호스트 이름만 싣고 해석된 주소는 서버 경고 로그에만 남긴다. 이때는 그 코드가 `MCP_HTTPS_REQUIRED` 였고 2026-11-20 에 `MCP_HOST_BLOCKED` 로 갈랐다([주소 차단을 `MCP_HOST_BLOCKED` 로 가른다](#주소-차단을-mcp_host_blocked-로-가른다)).
- 해석 실패는 전처럼 통과시킨다(사람 결정, 2026-11-14). 연결할 때도 풀리지 않으면 connect 실패로 끝난다. 검사 때 실패하고 연결 때 내부 주소로 풀리는 변형은 연결 시점 판정이 막는다.
- `@modelcontextprotocol/sdk` 1.32.2 는 리다이렉트를 `redirect: 'manual'` 로 받아 같은 출처일 때만 넘겨준 fetch 로 다시 보낸다. 그래서 리다이렉트 홉의 연결도 같은 판정을 거친다.

### 대역표를 SSRF 가드 넷이 함께 쓴다

결정일: 2026-11-20

2항의 IP 리터럴 판정을 공용 모듈 `ip-classifier.ts` 로 옮겼다. 작업은 NERV Task `CLE-T-753725` 이고 판정 범위는 NERV Task `CLE-T-63RSH6` 에서 정했다.

- 통합 노드 · 알림 웹훅 · MCP · LLM 가드가 같은 대역표와 품은 IPv4 판정을 쓴다. 표는 가장 넓은 알림 웹훅 표로 맞췄다. 그래서 MCP 가드는 `192.0.0.0/24` · `198.18.0.0/15` · `224.0.0.0/4` · `240.0.0.0/4` · `fec0::/10` · `ff00::/8` · NAT64 local-use prefix 를 새로 막고, 6to4 가 품은 IPv4 를 판정한다. 이 대역을 막는 근거는 [알림 웹훅 Rationale 「특수 용도 대역 · 6to4 · NAT64 local-use prefix 를 막는다」](../CLE-IX/CLE-EIA-NOTIFY-SSRF.md#특수-용도-대역--6to4--nat64-local-use-prefix-를-막는다) 에 있다. 공인 서버가 쓰지 않는 대역이라 정상 MCP 서버가 잃는 것이 없다.
- 정규화하지 못한 IPv6 모양 리터럴은 전처럼 막는다(fail-closed). 네 가드가 모두 이 처리를 따른다.
- 공용 모듈은 환경 변수와 호스트 이름을 보지 않는다. `localhost` · 메타데이터 호스트 이름 목록과 우회 플래그 `MCP_ALLOW_INSECURE_URL` 은 MCP 가드에 남는다. 그래서 `ALLOW_PRIVATE_HOST_TARGETS` 는 지금도 MCP 에 닿지 않는다.

### 주소 차단을 `MCP_HOST_BLOCKED` 로 가른다

결정일: 2026-11-20

NERV Task `CLE-T-DDN3MS` 의 변경이다. 그때까지 주소 차단(리터럴 판정 · connect 직전 해석 주소 검사 · 연결 시점 판정)은 https 위반과 같은 `MCP_HTTPS_REQUIRED` 로 나갔다. 코드 이름이 주소 차단의 뜻과 맞지 않았다. 2026-11-05 사람 답은 «이름은 두고 가를지는 후속» 이었다([에러 코드 카탈로그 — 통합 노드 · MCP](../CLE-API/CLE-API-ERRCODES-INTNODE.md) Rationale). 그 후속으로 2026-11-20 에 사람이 가르기로 정했다.

- 새 코드 이름은 `DB_HOST_BLOCKED` · `EMAIL_HOST_BLOCKED` 와 짝인 `MCP_HOST_BLOCKED` 다. 세 판정 지점이 모두 이 코드를 쓴다. message 는 전처럼 호스트 이름만 싣는다.
- `MCP_HTTPS_REQUIRED` 는 https 위반과 파싱할 수 없는 URL 에 남긴다. 파싱 실패용 새 코드 `MCP_URL_INVALID` 를 만드는 안은 기각했다(2026-11-20). 두 실패 모두 사용자가 URL 문자열을 고쳐야 해서 할 일이 같다. 이름이 파싱 실패를 담지 못한다는 사실은 [에러 코드 — 예외 등록 코드](../CLE-API/CLE-API-ERRCODES-EXCEPT.md) 에 남긴다.
- AI 에이전트 노드 실행의 도구 목록 구성은 전처럼 `MCP_CONNECT_FAILED` 로 모은다(사람 결정, 2026-11-20). 코드 값만 가르는 변경이라 `mcpDiagnostics` 의 진단 코드는 바꾸지 않았다.
- 연결 테스트(`preview-test` · `:id/test`) 응답의 `code` 값이 바뀌는 wire 변경이다. 그때는 이 코드로 분기하는 화면이 없었다.

### capabilities 캐시를 채택하지 않는다 (R-wontdo-cached-capabilities)

**결정 (2026-07-16)**: `credentials.cached_capabilities` 캐시는 채택하지 않는다. 2026-06-03 부터 «미구현(Planned)» 으로 추적해 왔으나 들이지 않기로 확정했다.

검토한 참고 설계는 서버 등록 때 `initialize` 응답의 `capabilities` 를 `credentials.cached_capabilities` 에 저장해(write-only 가 아닌 메타데이터) 설정 화면 미리보기에 쓰는 것이었다. 외부 HTTP transport 전용이다. 내부 MCP 브리지는 capability 가 정적 상수라 캐시가 필요 없다.

근거는 다음과 같다.

- **기능 결손이 아니다.** 참고 설계 스스로 «저장된 capabilities 는 힌트일 뿐, 실행 시점 재조회가 우선한다» 고 정했다. 어차피 다시 조회하므로 캐시가 없애는 것은 설정 화면 미리보기의 첫 렌더 지연뿐이다. 지금의 live `initialize` 경로([연결 테스트](#연결-테스트))는 오히려 늘 최신이라는 정확성 이점이 있다.
- **최적화의 전제인 측정된 병목이 없다.** 2026-06-03 등재 뒤로 실사용 성능 불만이 나온 적이 없다.
- **비용이 국소적이지 않다.** 통합 자격 증명 JSONB 스키마 변경은 자격 증명 저장 경로 전반에 걸친 인프라 변경이다. 여기에 캐시 무효화(서버 쪽 도구 목록 변경 감지)라는 새 문제가 더해진다.

**재개 조건**: 설정 화면 미리보기의 live `initialize` 지연이 실측으로 문제가 되면(예: 대형 카탈로그 서버에서 체감 지연) 새 NERV Task 로 다시 제안한다. 그때는 자격 증명 JSONB 확장만이 선택지가 아니므로 별도 캐시 테이블 + TTL, 노출 도구 목록 기반 지연 로딩 같은 대안도 함께 평가한다.
