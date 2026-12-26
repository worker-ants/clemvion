---
id: "CLE-INT-AUTH"
title: "서비스별 인증 방식과 자격 증명"
type: "design"
version: 13
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-INT"
ancestors: ["CLE-VISION", "CLE-INT"]
area: "CLE-INT"
content_hash: "f0470c8db548ab5944c555053cb01127b155621f16f05c86c803e0a1933358b3"
read_as: "approved_fallback"
task: "CLE-T-6ZE6TF"
source_paths: ["spec/2-navigation/4-integration.md"]
mirror_sha256: "642816b4d26ce97a3843925aeb7c8b9e4626f5e8ba4f16b492381c409eeabb06"
etag: "sha256-5a8cac54214ec0e7451d4e2c4606f418418ec5e39281af18b3b2be57c172738a"
---
> 구현 상태: 구현됨 · 원문: `spec/2-navigation/4-integration.md` (§5, Rationale «연결 테스트 — Database · HTTP 는 실제로 접속한다»·«SMTP 연결 테스트를 verify() 로 구현»·«SMTP SSRF 가드를 http/db 와 동일 ALLOW_PRIVATE_HOST_TARGETS 로 통일»·«연결 테스트 endpoint 를 /store 에서 /apps 로 전환») · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

이 문서는 통합(Integration, `integration`)이 연결하는 서비스마다 자격 증명(credentials)에 무엇을 저장하고, 어떤 통합 인증 유형(`auth_type`)을 쓰며, 연결 테스트(test connection)가 무엇을 확인하는지를 정한다. 대상 서비스 유형(`service_type`)은 Google, GitHub, HTTP/REST, Database, Email(SMTP), MCP 서버, Webhook(Outbound), Cafe24, MakeShop 이다.

범위 밖:

- 연결 테스트 기능 전체(엔드포인트, 결과 형식, 설치 대기 통합 거부, 연결 테스트 전용 코드 표)는 [통합 관리](CLE-INT-MANAGE.md) 가 정한다. 이 문서는 서비스마다 무엇을 확인하는지만 적는다.
- OAuth 연결·설치 흐름, 제공자별 토큰 엔드포인트, 토큰 자동 갱신은 [OAuth 연결과 토큰 갱신](CLE-INT-OAUTH.md) 이 정한다.
- 자격 증명 컬럼의 암호화와 저장 형태는 [통합 데이터와 흐름](CLE-INT-DATA.md) 이 정한다.
- MCP 서버의 도구 노출, SSRF 정책, transport 는 [MCP 클라이언트](CLE-INT-MCP.md) 가 정한다.
- Cafe24 별도 승인 명단은 [Cafe24 별도 승인 scope](CLE-C24-SCOPES), Cafe24·MakeShop API 호출 규칙은 [Cafe24 노드](../CLE-NODE-INT/CLE-NODE-CAFE24.md)·[MakeShop 노드](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md) 가 정한다.

## 공통 원칙

- 모든 서비스의 자격 증명은 `Integration.credentials` JSONB 에 저장한다.
- 표에서 🔒 로 표시한 필드는 쓰기 전용이다. API 응답에는 가린 미리보기(예: `xoxb-****4f2a`)만 싣고 원본은 복호화해 보여 주지 않는다.
- OAuth 통합은 권한 범위(OAuth scope, `credentials.scopes`)를 `scopes: string[]` 로 함께 저장한다.
- 서비스 유형과 인증 유형의 조합은 백엔드 서비스 레지스트리(`service-registry.ts`)에 등록된 것만 받는다. 등록되지 않은 조합의 거부는 [통합 관리](CLE-INT-MANAGE.md) 의 `INTEGRATION_INVALID_SERVICE` 다.
- 연결 테스트 결과 코드는 `IntegrationTestResult.code` 이름공간이다. 노드 출력의 `output.error.code`([노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md))와 다른 이름공간이며, 값 형식은 같은 UPPER_SNAKE_CASE 다.

| 서비스 유형 | 통합 인증 유형 | 연결 테스트 | 쓰는 곳 |
| --- | --- | --- | --- |
| `google` | `oauth2` | 필드 구조 검증만 | 아직 쓰는 노드 없음 |
| `github` | `oauth2`, PAT | 필드 구조 검증만 | 아직 쓰는 노드 없음 |
| `http` | `api_key`, `bearer_token`, `basic` (`none` 은 [미결](#미결-사항)) | `base_url` 로 실제 요청 | [HTTP Request 노드](../CLE-NODE-INT/CLE-NODE-HTTP.md) |
| `database` | `connection_string` | 일회성 연결 후 `SELECT 1` | [Database Query 노드](../CLE-NODE-INT/CLE-NODE-DBQUERY.md) |
| `email` | `smtp` | `nodemailer` `verify()` | [Send Email 노드](../CLE-NODE-INT/CLE-NODE-EMAIL.md), [SOP 도구 실행기](../CLE-SOP/CLE-SOP-TOOL-SERVICE-MSG.md) |
| `mcp` | `bearer_token`, `api_key`, `none` | MCP `initialize` | AI 에이전트 `mcpServers`, [SOP 도구 실행기](../CLE-SOP/CLE-SOP-TOOL-SERVICE-MCP.md) |
| `webhook` | `webhook_outbound` | `url` 로 `HEAD` 요청 | [SOP 도구 실행기](../CLE-SOP/CLE-SOP-TOOL-SERVICE-MSG.md). 쓰는 노드는 아직 없음 |
| `cafe24` | `oauth2` | 연결 뒤 `GET /apps` | [Cafe24 노드](../CLE-NODE-INT/CLE-NODE-CAFE24.md), AI 에이전트 내부 MCP 브리지 |
| `makeshop` | `oauth2` | 연결 뒤 `GET /information` | [MakeShop 노드](../CLE-NODE-INT/CLE-NODE-MAKESHOP.md), AI 에이전트 내부 MCP 브리지 |

저장 전 연결 테스트(`preview-test`)는 이 표에서 «실제 요청» 인 Email·MCP·HTTP·Database·Webhook 만 외부를 부르고, 나머지는 구조 검증만 한다. Cafe24·MakeShop 은 연결 뒤 `:id/test` 에서 실제로 부른다.

## Google (OAuth2)

| 필드 | 타입 | 필수 | 비밀 |
| --- | --- | --- | --- |
| `scopes` | string[] | ✓ | × |
| `access_token` | string | ✓ | 🔒 |
| `refresh_token` | string | ✓ | 🔒 |
| `account_email` | string | ✓ | × |

팝업 연결은 사용자가 고른 권한 범위에 `openid`·`email` 을 함께 요청한다. 토큰 교환 뒤 제공자의 userinfo 응답에서 `account_email` 을 채운다([팝업 연결과 콜백 「처리 순서」](CLE-INT-OAUTH-CALLBACK.md#처리-순서)). 저장되는 `scopes` 는 제공자가 돌려준 권한 범위라 `openid` 와 이메일 권한 범위가 함께 들어갈 수 있다.

권한 범위는 서비스 묶음 체크박스로 고른다.

| 묶음 | 권한 범위 값 |
| --- | --- |
| Drive | `https://www.googleapis.com/auth/drive` |
| Sheets | `https://www.googleapis.com/auth/spreadsheets` |
| Gmail | `https://www.googleapis.com/auth/gmail.send` |
| Calendar | `https://www.googleapis.com/auth/calendar` |

연결 테스트: 현재는 필드 구조만 검증하고 외부를 부르지 않는다. 이 통합을 쓰는 노드가 아직 없어서다. 토큰 갱신 경로도 구현돼 있지 않다([OAuth 연결과 토큰 갱신](CLE-INT-OAUTH.md)). 노드가 생길 때 `tokeninfo` 엔드포인트나 선택한 첫 묶음의 `/about` 호출 테스트를 함께 만든다.

## GitHub

GitHub 는 인증 유형 두 가지 중 하나를 고른다.

**OAuth2**

| 필드 | 타입 | 필수 | 비밀 |
| --- | --- | --- | --- |
| `scopes` | string[] | ✓ | × |
| `access_token` | string | ✓ | 🔒 |
| `login` | string | ✓ | × |

OAuth2 연결은 토큰 교환 뒤 `GET https://api.github.com/user` 응답에서 `login` 을 채운다([팝업 연결과 콜백 「처리 순서」](CLE-INT-OAUTH-CALLBACK.md#처리-순서)).

권장 권한 범위는 `repo`, `read:org` 이고 추가 선택지는 `workflow`, `gist` 다.

**Personal Access Token (PAT)**

| 필드 | 타입 | 필수 | 비밀 |
| --- | --- | --- | --- |
| `token` | string | ✓ | 🔒 |

연결 테스트: 현재는 필드 구조만 검증한다. 이 통합을 쓰는 노드가 아직 없어서다. 노드가 생길 때 `GET https://api.github.com/user` 테스트를 함께 만든다.

## HTTP/REST

인증 유형은 `api_key` / `bearer_token` / `basic` 중에서 고른다. 화면 정의는 `none` 도 고를 수 있다고 적지만 노드 쪽 정의와 갈린다. [미결 사항](#미결-사항) 참조.

| 공통 필드 | 타입 | 필수 | 비고 |
| --- | --- | --- | --- |
| `base_url` | string | | 비어 있으면 노드 설정에서 URL 전체를 적는다 |
| `default_headers` | Record<string,string>? | | 공용 헤더 |

**api_key**

| 필드 | 타입 | 필수 | 비밀 |
| --- | --- | --- | --- |
| `location` | enum `header` \| `query` | ✓ | × |
| `key_name` | string | ✓ | × |
| `value` | string | ✓ | 🔒 |

**bearer_token**

| 필드 | 타입 | 필수 | 비밀 |
| --- | --- | --- | --- |
| `token` | string | ✓ | 🔒 |

**basic**

| 필드 | 타입 | 필수 | 비밀 |
| --- | --- | --- | --- |
| `username` | string | ✓ | × |
| `password` | string | ✓ | 🔒 |

연결 테스트: `base_url` 이 있으면 HTTP Request 노드와 같은 방식으로 자격 증명을 붙여 `GET base_url` 을 보낸다. 리다이렉트는 노드와 같이 최대 5홉까지 따라가며 홉마다 SSRF 를 다시 검사한다([HTTP Request 노드](../CLE-NODE-INT/CLE-NODE-HTTP.md)). 리다이렉트 뒤에서 인증을 거부하는 서비스도 잡기 위해서다. 판정은 마지막 응답으로 한다. 응답 본문은 읽지 않는다. 대기 시간은 10초다. host 의 SSRF 가드는 노드와 같다. 요청 전 검사에 더해 연결할 때 푼 주소도 노드와 같은 대역으로 다시 판정한다([HTTP Request 노드 — 실행 로직](../CLE-NODE-INT/CLE-NODE-HTTP-EXEC.md#연결할-때-푼-주소를-다시-판정한다)). `ALLOW_PRIVATE_HOST_TARGETS` 로 둘 다 끌 수 있다.

| 결과 | 코드 |
| --- | --- |
| 2xx, 또는 `Location` 없는 3xx | `success: true` |
| 401·403 | `HTTP_AUTH_FAILED`. 서버가 자격 증명을 거부했다 |
| 그 밖의 4xx(404·405 등) | `success: true`. 다만 메시지로 «서버에는 닿았지만 `base_url` 이 이 요청을 처리하지 않아 자격 증명은 확인하지 못했다» 고 알린다. `base_url` 은 대개 API 의 뿌리라 그 자체가 자원이 아니다 |
| 5xx | `HTTP_SERVER_ERROR` |
| host(첫 요청 또는 리다이렉트 대상)가 SSRF 가드에 차단됨(연결할 때 푼 주소가 막힌 대역인 경우 포함), 또는 리다이렉트가 5홉을 넘음 | `HTTP_BLOCKED` |
| 네트워크·타임아웃·TLS 실패 | `HTTP_CONNECT_FAILED`. SSRF 가드가 차단 판정이 아닌 오류를 낸 경우(가드 고장)도 같은 코드다. 가드 고장의 메시지는 첫 요청이든 리다이렉트 홉이든 고정 문구 `The outbound address check failed.` 이고 원문은 서버 경고 로그에만 남는다. `HTTP_BLOCKED` 는 차단 판정에만 쓴다 |
| 자격 증명을 붙이기 전 실패(필수 필드 누락, 지원하지 않는 인증 유형) | `INTEGRATION_INCOMPLETE`·`INTEGRATION_AUTH_UNSUPPORTED`. 요청을 보내지 않는다. 노드와 같은 `resolveHttpCredentials` 를 쓰므로 같은 자격 증명으로 노드가 낼 코드와 같다 |

`base_url` 이 비어 있으면(노드가 URL 전체를 적는 통합) 부르지 않고 `success: true` 에 «`base_url` 이 없어 연결을 확인하지 않았다» 는 메시지를 돌려준다. 자격 증명 거부를 알 수 있는 것은 `base_url` 이 401·403 을 돌려줄 때뿐이다.

## Database

| 필드 | 타입 | 필수 | 비밀 |
| --- | --- | --- | --- |
| `driver` | enum `postgres` \| `mysql` | ✓ | × |
| `host` | string | ✓ | × |
| `port` | int | ✓ | × |
| `database` | string | ✓ | × |
| `username` | string | ✓ | × |
| `password` | string | ✓ | 🔒 |
| `ssl` | enum `disable` \| `require` \| `verify-full` | ✓ | × |

연결 테스트: 저장된(또는 입력한) 자격 증명으로 일회성 연결을 열어 `SELECT 1` 을 실행하고 닫는다. 연결과 `SELECT 1` 을 각각 10초까지 기다린다. 연결만 제한하면 인증 뒤 응답하지 않는 서버에 쿼리가 매달린다. SSL 매핑과 host 의 SSRF 가드는 [Database Query 노드](../CLE-NODE-INT/CLE-NODE-DBQUERY.md) 와 같다. 연결 전 검사에 더해 연결할 때 푼 주소도 노드와 같은 대역으로 다시 판정한다. 일회성 연결은 노드 실행의 풀과 같은 연결 옵션 빌더를 써서 pg · mysql2 의 `stream` 팩토리로 판정을 거친 소켓에 연결한다([Database Query 노드 「사설망 차단」](../CLE-NODE-INT/CLE-NODE-DBQUERY.md#사설망-차단)). `ALLOW_PRIVATE_HOST_TARGETS=true` 면 두 판정을 함께 끈다.

| 결과 | 코드 |
| --- | --- |
| 성공 | `success: true` |
| host 가 SSRF 가드에 차단됨(연결할 때 푼 주소가 막힌 대역인 경우 포함) | `DB_HOST_BLOCKED`. 메시지는 노드와 같은 고정 문구이고 차단된 host · IP 원문은 서버 경고 로그에만 남는다 |
| SSRF 가드가 차단 판정이 아닌 오류를 냄(가드 고장) | `DB_CONNECT_FAILED`. 메시지는 고정 문구 `The outbound address check failed.` 이고 원문은 서버 경고 로그에만 남는다. 연결을 열지 않는다 |
| 인증 거부(PostgreSQL SQLSTATE class 28, MySQL `ER_ACCESS_DENIED_ERROR`·`ER_DBACCESS_DENIED_ERROR`) | `DB_AUTH_FAILED` |
| 그 밖(네트워크·타임아웃·TLS·없는 database 등) | `DB_CONNECT_FAILED` |

메시지에는 드라이버 원문을 길이를 제한해 싣는다. 차단과 가드 고장은 이 규칙에 들지 않고 위 고정 문구를 싣는다. 비밀번호는 드라이버 원문에 없다. `DB_CONNECT_FAILED` 는 노드 실행의 `DB_CONNECTION_ERROR`(핸드셰이크 인증 실패까지 포함)와 모집합이 다르다. 연결 테스트는 인증 실패를 `DB_AUTH_FAILED` 로 먼저 가른다. 이 일회성 연결은 노드 실행의 커넥션 풀과 별개이며 풀에 남지 않는다.

## Email (SMTP)

| 필드 | 타입 | 필수 | 비밀 |
| --- | --- | --- | --- |
| `host` | string | ✓ | × |
| `port` | int | ✓ | × |
| `secure` | enum `none` \| `starttls` \| `tls` | ✓ | × |
| `username` | string | ✓ | × |
| `password` | string | ✓ | 🔒 |
| `default_from` | string | ✓ | × |

`secure` 의 뜻: `tls` 는 처음부터 TLS 로 연결하고, `starttls` 는 STARTTLS 를 강제한다(nodemailer `requireTLS`). `none` 은 TLS 를 강제하지 않는다. 서버가 STARTTLS 를 알리면 쓰지만, 중간자가 그 알림을 지우면 자격 증명과 메일 본문이 평문으로 나간다. 기본값은 `starttls` 이고, 통합 화면은 이 위험을 `secure` 필드 설명으로 보여 준다. `none` 을 남긴 근거는 [Rationale](#smtp-통합의-secure-none-을-남기고-위험을-알린다) 에 있다.

연결 테스트: `nodemailer` transporter 의 `verify()` 로 SMTP 연결, 인증, STARTTLS·TLS 핸드셰이크를 확인한다. 실제 메일은 보내지 않는다. 저장 전 연결 테스트, 저장 후 `:id/test`, 자격 증명 교체 세 경로 모두 실제 `verify()` 를 한다.

SMTP host 의 사설망 차단은 Send Email 노드와 같다. 막는 대역과 판정 시점은 [통합 노드 공통 — 에러 코드와 사설망 차단 「사설망 차단」](../CLE-NODE-INT/CLE-NODE-INT-COMMON-ERROR.md#사설망-차단) 이 정한다. 연결 전에 host 를 해석해 검사하고, 연결할 때 푼 주소도 같은 대역으로 다시 판정한다. 두 번째 판정은 transport 옵션 `getSocket` 으로 가드가 TCP 소켓을 직접 열어 한다([Send Email 노드 「연결 시점 판정」](../CLE-NODE-INT/CLE-NODE-EMAIL.md#연결-시점-판정)). 셀프 호스팅은 `ALLOW_PRIVATE_HOST_TARGETS=true` 로 두 판정을 함께 끈다(내부 SMTP relay 보존). 그러면 `getSocket` 을 싣지 않고 nodemailer 의 기본 연결을 쓴다. 연결 테스트와 Send Email 노드 발송에 똑같이 적용한다.

| 결과 | 코드 |
| --- | --- |
| 성공 | `success: true` |
| host 가 SSRF 가드에 차단됨(연결할 때 푼 주소가 막힌 대역인 경우 포함) | `EMAIL_HOST_BLOCKED`. 메시지는 노드와 같은 고정 문구이고 차단된 host · IP 원문은 서버 경고 로그에만 남는다 |
| SSRF 가드가 차단 판정이 아닌 오류를 냄(가드 고장) | `EMAIL_CONNECT_FAILED`. 메시지는 고정 문구 `The outbound address check failed.` 이고 원문은 서버 경고 로그에만 남는다. 연결을 열지 않는다 |
| 연결·인증·TLS 실패 | `EMAIL_CONNECT_FAILED`. 메시지에는 nodemailer 원문을 길이를 제한해 싣는다 |

## MCP 서버

외부 [Model Context Protocol](https://modelcontextprotocol.io) 서버를 워크스페이스에 등록한다. 워크플로우 노드로는 직접 쓰지 않는다. AI 에이전트 노드는 `mcpServers` 설정에서, SOP 에이전트 노드는 연결 설정 `connections.mcp` 에서 참조한다. AI 에이전트의 도구 노출 모델과 동작은 [MCP 클라이언트](CLE-INT-MCP.md) 가, SOP 의 도구 호출은 [서비스별 도구 바인딩 — MCP](../CLE-SOP/CLE-SOP-TOOL-SERVICE-MCP.md) 가 정한다.

인증 유형은 `bearer_token` / `api_key` / `none` 중에서 고른다.

| 공통 필드 | 타입 | 필수 | 비밀 | 비고 |
| --- | --- | --- | --- | --- |
| `url` | string | ✓ | × | Streamable HTTP 엔드포인트. `https://` 만 받는다 |
| `default_headers` | Record<string,string>? | | × | 모든 요청에 더하는 헤더 |

- **bearer_token**: `token`(string, 필수, 🔒). `Authorization: Bearer <token>` 을 자동으로 붙인다.
- **api_key**: `header_name`(string, 필수), `value`(string, 필수, 🔒). `<header_name>: <value>` 를 자동으로 붙인다.
- **none**: 추가 필드가 없다. 인증 없는 공용 MCP 서버용이다.

연결 테스트: 연결한 뒤 MCP `initialize` 를 불러 `capabilities` 와 `serverInfo` 를 받는다. 성공하면 응답에 `{ capabilities, serverInfo, preview: { toolCount, resourceSupported, promptSupported } }` 를 실어 등록 뒤 노드 설정 화면의 미리보기에 쓴다. 상세는 [MCP 클라이언트](CLE-INT-MCP.md).

MCP 서버는 OAuth refresh token 을 갖지 않으므로 `token_expires_at` 이 없고 만료 스캐너의 임계 알림이 적용되지 않는다. 인증 실패(401·403)는 노드 실행 시점에 `error(auth_failed)` 로 바뀌고, 사용자는 자격 증명 교체로 토큰을 바꾼다([통합 상태와 만료 알림](CLE-INT-STATUS.md)). MCP 통합을 개인 공개 범위로 등록할 수 있는지는 [통합 관리](CLE-INT-MANAGE.md) 의 미결 사항이다.

## Webhook (Outbound)

| 필드 | 타입 | 필수 | 비밀 |
| --- | --- | --- | --- |
| `url` | string | ✓ | × |
| `method` | enum `POST` \| `PUT` \| `PATCH` | ✓ | × (기본 `POST`) |
| `default_headers` | Record<string,string>? | | × |
| `signing_secret` | string? | | 🔒 |
| `signature_header` | string? | | × (기본 `X-Signature`) |

- `signing_secret` 을 지정하면 호출 페이로드를 HMAC-SHA256 으로 서명해 `signature_header` 에 붙인다. 서명할 문자열과 헤더 값의 형식은 [웹훅 요청 만들기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MSG.md#요청-만들기)가 정한다.
- 이 통합은 밖으로 보내는 호출 대상만 정한다. 들어오는 웹훅 URL 은 트리거(`type=webhook`)가 따로 관리하며 이 통합과 공유하지 않는다([웹훅](../CLE-TRIG/CLE-TRIG-WEBHOOK.md)).

연결 테스트: `url` 에 `HEAD` 요청을 한 번 보내 서버에 닿는지만 확인한다. 본문 · 서명 · `default_headers` 는 싣지 않는다. 리다이렉트는 따라가지 않는다. 대기 시간은 10초이고 host 의 SSRF 가드는 [HTTP/REST](#httprest) 와 같다.

| 결과 | 코드 |
| --- | --- |
| HTTP 응답을 받음(상태 코드와 상관없음) | `success: true`. 받은 상태 코드를 `statusCode` 로 싣는다. 화면에 상태 코드와 함께 경로와 인증이 맞는지는 확인하지 않았다고 안내한다 |
| host 가 SSRF 가드에 차단됨 | `HTTP_BLOCKED` |
| 이름 풀이 · 연결 · TLS 실패, 시간 초과, 가드 고장 | `HTTP_CONNECT_FAILED`. 가드 고장의 문구는 HTTP/REST 와 같다 |
| 웹훅 발송이 [보내기 전에 거르는 값](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MSG.md#요청-만들기)(`http` · `https` 가 아닌 `url`, 헤더로 쓸 수 없는 `default_headers` 등) | `INTEGRATION_INCOMPLETE`. 요청을 보내지 않는다 |

실패 메시지에는 `url` 의 경로와 질의를 싣지 않는다. 비밀값이 들어 있을 수 있다. `statusCode` 는 부가 정보라 웹훅 테스트가 성공했을 때만 싣고 그 밖에는 키를 생략한다([부재 표현](../CLE-API/CLE-API-CONV-RESP.md#55-부재-표현-null-과-키-생략) 기준 (b)).

## Cafe24

→ [서비스별 인증 방식과 자격 증명 — Cafe24 · MakeShop](CLE-INT-AUTH-COMMERCE.md#cafe24)

## MakeShop

→ [서비스별 인증 방식과 자격 증명 — Cafe24 · MakeShop](CLE-INT-AUTH-COMMERCE.md#makeshop)

## 하위 문서

- [서비스별 인증 방식과 자격 증명 — Cafe24 · MakeShop](CLE-INT-AUTH-COMMERCE.md): Cafe24 · MakeShop 통합의 자격 증명 스키마, 권한 범위 프리셋, 연결 테스트(401 복구와 결과 코드), rate limit, AI 에이전트 노출, 관련 Rationale. 맡는 요구사항: 없음.

## 미결 사항

- **HTTP 통합의 `none` 인증 유형**: 통합 화면 정의는 HTTP 통합에서 `none`(`base_url`·`default_headers` 만)을 고를 수 있다고 적는다. [HTTP Request 노드](../CLE-NODE-INT/CLE-NODE-HTTP.md) 정의는 `api_key`·`bearer_token`·`basic` 외의 인증 유형을 `INTEGRATION_AUTH_UNSUPPORTED` 로 처리한다. 현재 구현(`resolveHttpCredentials` 기본 분기)도 노드 정의와 같아, `none` 통합을 노드에서 쓰면 실패한다. `none` 을 허용해 노드에 행을 더할지, 화면 선택지에서 뺄지 결정이 필요하다. 같은 미결이 [HTTP Request 노드](../CLE-NODE-INT/CLE-NODE-HTTP.md#미결-사항) 에도 있어 두 문서를 함께 정한다.

## 구현 위치

- `codebase/backend/src/modules/integrations/services/service-registry.ts` (서비스와 인증 유형 조합, 서비스별 자격 증명 필드와 가림, 권한 범위 프리셋)
- `codebase/backend/src/modules/integrations/integrations.service.ts` (연결 테스트 분기, Email(SMTP) 의 `verify()`, Google · GitHub 의 구조만 검증하는 연결 테스트)
- `codebase/backend/src/modules/integrations/*-connection-tester.ts` (HTTP/REST · Database · Webhook 연결 테스트)
- `codebase/backend/src/modules/integrations/connection-test-codes.ts` (연결 테스트 결과 코드)
- `codebase/backend/src/nodes/integration/_ops/http-credentials.ts` (HTTP/REST 인증 유형별 부착)
- `codebase/backend/src/nodes/integration/database-query/database-connection.ts` (Database 연결 옵션 빌더와 연결 시점 판정 `stream` 팩토리. 노드와 연결 테스트가 함께 쓴다)
- `codebase/backend/src/nodes/integration/send-email/smtp-host-guard.ts` (Email(SMTP) 연결 전 검사와 연결 시점 판정 `getSocket`. 노드와 연결 테스트가 함께 쓴다)
- `codebase/backend/src/modules/mcp/mcp-test-connection.service.ts` (MCP 서버 연결 테스트)
- `codebase/frontend/src/app/(main)/w/[slug]/integrations/new/_components/auth-step.tsx` (인증 유형 선택, 자격 증명 입력, 권한 범위 선택과 경고)
- `codebase/frontend/src/app/(main)/w/[slug]/integrations/new/_components/test-step.tsx` (저장 전 연결 테스트 화면)
- `codebase/frontend/src/app/(main)/w/[slug]/integrations/_shared/credentials-form.tsx` (서비스별 자격 증명 입력 폼)

## Rationale

### Google·GitHub 연결은 토큰 교환 뒤 계정을 한 번 더 조회한다

결정일: 2026-11-20

Google `account_email` 과 GitHub `login` 은 저장의 필수 필드인데 두 제공자의 토큰 응답에는 이 값이 없다. 그래서 팝업 연결은 토큰 교환 뒤 받은 access token 으로 Google userinfo 와 GitHub `/user` 를 한 번 부른다(NERV Task `CLE-T-81270P`). Google 은 userinfo 에서 이메일을 받으려고 사용자가 고른 권한 범위에 `openid`·`email` 을 늘 더한다. 조회 실패 처리, 타임아웃, 토큰을 폐기하지 않는 이유는 [팝업 연결과 콜백 「계정 식별자는 토큰 교환 뒤 제공자에 묻는다」](CLE-INT-OAUTH-CALLBACK.md#계정-식별자는-토큰-교환-뒤-제공자에-묻는다) 가 정한다.

### 연결 테스트: Database·HTTP 는 실제로 접속하고 Google·GitHub·Webhook 은 구조만 검증한다

결정일: 2026-09-19

Webhook 은 2026-12-26 에 [바꿨다](#웹훅-연결-테스트는-head-로-닿는지만-본다).

통합 화면 정의는 다섯 서비스(Google·GitHub·HTTP·Database·Webhook)에 실제 연결 테스트(`tokeninfo`·`GET /user`·`GET base_url`·`SELECT 1`·`HEAD url`)를 약속했다. 그런데 `IntegrationsService.dispatchTest` 에는 그 테스터가 없었다. transport 테스터는 `mcp`·`email`, entity 테스터는 `cafe24`·`makeshop` 뿐이라 나머지는 구조만 맞으면 «Connection successful» 이었다. 틀린 비밀번호로도 연결 테스트가 성공했고, 테스트 성공을 조건으로 하는 자격 증명 교체도 통과했다.

- **범위(사용자 결정, 2026-09-19)**: 처음에는 다섯 모두 구현하기로 했다. 조사해 보니 Google·GitHub·Webhook 은 그 통합을 쓰는 노드가 없었고 Google 은 토큰 갱신 경로도 없었다. 그래서 Database·HTTP 만 구현한다. 쓰는 곳이 있는 두 서비스에 피해가 몰린다. 나머지 셋은 테스트를 붙여도 확인할 대상이 없고, Google 은 갱신이 없어 테스트가 곧 거짓 실패가 된다. 노드가 생길 때 테스터를 함께 만든다.
- **HTTP 의 4xx(401·403 제외)는 성공으로 둔다**: `base_url` 은 대개 API 의 뿌리라 404·405 가 흔하다. 실패로 두면 맞는 자격 증명의 교체가 막힌다. 메시지로 «확인하지 못했다» 를 분명히 하고 401·403 만 거부로 본다. 리다이렉트는 노드와 같이 5홉까지 따라가 리다이렉트 뒤에서 거부하는 서비스를 놓치지 않는다.
- **코드 이름**: host 차단은 노드와 같은 코드를 쓴다(`DB_HOST_BLOCKED`·`HTTP_BLOCKED`, `EMAIL_HOST_BLOCKED` 선례). 나머지 다섯(`DB_AUTH_FAILED`·`DB_CONNECT_FAILED`·`HTTP_AUTH_FAILED`·`HTTP_CONNECT_FAILED`·`HTTP_SERVER_ERROR`)은 연결 테스트 전용이다. 이름이 가까운 노드 코드와 모집합이 다를 수 있다. 연결 테스트 코드는 UPPER_SNAKE_CASE 다(통합 상태 사유의 소문자 `auth_failed` 등과 다른 층의 값이다). `INTEGRATION_INCOMPLETE`·`INTEGRATION_AUTH_UNSUPPORTED` 는 그 다섯에 들지 않는다. 노드와 공유하는 공통 코드이고(`resolveHttpCredentials`) 요청을 보내기 전에 나온다.
- **저장 전 연결 테스트의 «외부 호출 없음» 범위**: 구조 검증만 하는 서비스는 Cafe24·MakeShop(설계상, 토큰이 막 발급됐거나 설치 대기다)과 Google·GitHub·Webhook(구현 범위, 쓰는 노드가 없다)이다.
- **카운터**: 연결 테스트 실패는 연속 네트워크 실패에 합산하지 않는다. Database 연결 테스트의 일회성 연결은 노드 실행의 커넥션 풀과 별개다.

### SOP 가 웹훅 통합을 써도 연결 테스트는 따로 만든다

결정일: 2026-12-25

위 결정은 「확인할 대상이 없다」 는 이유로 웹훅 연결 테스트를 미뤘다. SOP 도구 실행기가 웹훅 통합으로 요청을 보내면서 이 이유는 사라졌다. NERV Task `CLE-T-C1GEEQ` 는 바인딩만 다루고 연결 테스트는 후속 작업으로 남긴다.

- 어떤 요청으로 확인할지부터 정해야 한다. 웹훅 수신 서버는 `POST` 만 받는 일이 많아 `HEAD url` 에 404 · 405 를 돌려준다. 실제 본문을 보내면 받는 쪽에 접수가 생긴다.
- 그때까지 틀린 URL 은 첫 발송의 활동 로그와 통합의 `last_error` 로 드러난다.

### 웹훅 연결 테스트는 `HEAD` 로 닿는지만 본다

결정일: 2026-12-26

위에서 미룬 연결 테스트를 NERV Task `CLE-T-6ZE6TF` 에서 만들었다.

- 위에 적은 404 · 405 때문에 상태 코드로 실패를 가르지 않는다. 닿지 않는 주소와 TLS 문제는 걸러지고 경로와 인증은 첫 발송에서 드러난다.
- 상태 코드가 결과를 바꾸지 않으므로 인증 값이 든 기본 헤더를 보낼 까닭이 없다. 리다이렉트도 따라가지 않는다. 발송도 [따라가지 않는다](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MSG.md).
- 코드는 HTTP/REST 연결 테스트와 함께 쓴다. 상태 코드 표시는 [받아들인 탐색 위험](CLE-INT-MANAGE-RUN.md#연결-테스트의-탐색-위험을-받아들인다) 안이다.
- 기각: 시험용 본문을 보내는 안. 받는 쪽에 접수가 생긴다.
- 기각: 이름 풀이와 TLS 까지만 확인하는 안. HTTP 로 답하지 않는 서버도 성공이 된다.

### SMTP 연결 테스트를 `verify()` 로 구현한다

예전에는 email 통합에 transport 테스터가 없어 필드 존재와 타입만 맞으면 무조건 성공을 돌려줬다. 인증에 실패하는 자격 증명도 «연결 성공» 으로 보인다는 운영 보고가 있었다. `nodemailer` 의 `verify()`(연결, 인증, TLS 핸드셰이크)로 바꿔 인증 실패를 미리 정확히 드러낸다.

저장 전 연결 테스트의 «외부 호출 없음» 원칙은 원래 Cafe24 만을 위한 것이었다. OAuth 토큰이 막 발급돼 구조 검증으로 충분해서다. Email 은 외부 네트워크 없이 SMTP 인증을 확인할 수 없으므로 명시적 예외다. 그래서 저장 전 테스트, `:id/test`, 자격 증명 교체 세 경로 모두 email 에서는 실제 `verify()` 를 한다.

### SMTP SSRF 가드를 HTTP·Database 와 같은 `ALLOW_PRIVATE_HOST_TARGETS` 로 통일한다

SMTP host 도 사설·loopback 주소를 가리킬 수 있어 SSRF 표면이 된다. 별도 opt-in 플래그(`SMTP_BLOCK_PRIVATE_HOSTS` 안)를 새로 만드는 대신 HTTP Request 와 Database Query 가 이미 쓰는 `ALLOW_PRIVATE_HOST_TARGETS` 를 다시 쓴다. 통합 노드의 SSRF 방침(기본 차단, 셀프 호스팅만 해제)이 플래그 하나로 유지된다. 연결 테스트만 막고 실제 발송은 뚫리는 비대칭을 막기 위해 Send Email 핸들러에도 같은 가드를 적용한다.

코드 이름은 `EMAIL_HOST_BLOCKED` 다. HTTP 의 `HTTP_BLOCKED` 와 같은 메커니즘이지만 차단 원인(host)과 노드 도메인(email)을 드러내려고 `EMAIL_` prefix 에 `HOST_BLOCKED` 를 붙였다. 에러 코드 enum 은 노드 카테고리별 prefix 가 기준이므로 `HTTP_BLOCKED` 와 형태가 갈리는 것은 의도한 도메인 구분이다.

채팅 채널 실패 분류표는 바꾸지 않는다. `EMAIL_HOST_BLOCKED` 는 노드 수준 `output.error.code`(또는 연결 테스트 `result.code`)로만 나온다. Send Email 실패가 워크플로우 종료로 올라가면 실행 수준 에러 코드는 이미 분류표의 INTERNAL 군에 있는 `ERROR_PORT_FALLBACK` 이 된다([채팅 채널 어댑터 규약](../CLE-CHAT/CLE-CHAT-ADAPTER.md)). 에러 enum 을 늘릴 때의 분류표 검토 의무([에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md))를 따라 검토한 결과 행을 더할 필요가 없다.

### 연결 테스트는 401 만 토큰 문제로 본다

→ [서비스별 인증 방식과 자격 증명 — Cafe24 · MakeShop](CLE-INT-AUTH-COMMERCE.md#연결-테스트는-401-만-토큰-문제로-본다)

### 연결 테스트도 가드 고장을 고정 문구로 알린다

결정일: 2026-11-20

HTTP · Database 연결 테스트에서 SSRF 가드가 차단 판정이 아닌 오류를 내면 전에는 가드 원문을 메시지에 실었다. 원문에는 host 이름이나 IP 가 들어 있을 수 있다. NERV Task `CLE-T-E991S1` 에서 코드(`HTTP_CONNECT_FAILED` · `DB_CONNECT_FAILED`)는 그대로 두고 메시지만 노드와 같은 고정 문구로 바꿨다. 결정의 근거는 [HTTP Request 노드 「가드 고장은 시점과 상관없이 같은 코드와 문구로 낸다」](../CLE-NODE-INT/CLE-NODE-HTTP.md#가드-고장은-시점과-상관없이-같은-코드와-문구로-낸다) 에 있다.

### 연결 테스트도 연결할 때 푼 주소를 판정한다

결정일: 2026-11-20

NERV Task `CLE-T-691T4G`(Database) · `CLE-T-PTCRM4`(Email) 에서 두 연결 테스트도 노드와 같은 연결 시점 판정을 쓰게 했다. 연결 테스트만 연결 전 검사에 머물면 같은 자격 증명으로 테스트는 통과하는데 노드 실행은 막힐 수 있다. 그래서 Database 는 노드와 같은 연결 옵션 빌더를, Email 은 노드와 같은 `getSocket` 을 쓴다. 방식과 기각한 대안은 [통합 노드 공통 — 에러 코드와 사설망 차단 Rationale](../CLE-NODE-INT/CLE-NODE-INT-COMMON-ERROR.md#database-query--send-email-에도-연결-시점-판정을-넣는다) 에 있다.

- Email 연결 테스트의 가드 고장은 코드를 `EMAIL_CONNECT_FAILED` 그대로 두고 메시지만 고정 문구 `The outbound address check failed.` 로 바꿨다. 2026-11-20 조율 세션에서 사람이 권장안을 골랐다. HTTP · Database 연결 테스트도 가드 고장을 각자의 연결 실패 코드로 내므로 같은 규칙을 따른다. 메시지를 고정한 이유는 [「연결 테스트도 가드 고장을 고정 문구로 알린다」](#연결-테스트도-가드-고장을-고정-문구로-알린다) 와 같다.

### SMTP 통합의 `secure: none` 을 남기고 위험을 알린다

결정일: 2026-11-27

시스템 SMTP 는 STARTTLS 를 기본으로 강제한다([계정과 워크스페이스 데이터 흐름 — 테이블 쓰기 · 배치 · 외부 의존](../CLE-ACCT/CLE-ACCT-DATA-OPS.md#시스템-smtp-는-starttls-를-기본으로-강제한다)). 워크스페이스 SMTP 통합의 `none` 은 그 강제 밖이다. NERV Task `CLE-T-JDSC37` 에서 사람이 `none` 을 남기고 필드 설명으로 위험을 알리는 안을 골랐다.

- 기각한 안: `none` 을 없애거나 `none` 에서도 STARTTLS 를 강제하는 안. TLS 를 지원하지 않는 내부 릴레이를 쓰는 통합이 끊기고, 이미 저장된 통합의 값을 말없이 바꾸게 된다.
- 받아들인 위험: `none` 을 고른 통합은 능동 중간자에게 자격 증명과 메일 본문이 드러날 수 있다. [비기능 요구사항](../CLE-PLAT/CLE-PLAT-NFR.md) REQ-NFR-010(전송 구간 TLS)의 예외다.
