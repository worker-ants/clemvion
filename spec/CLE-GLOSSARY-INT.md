---
id: "CLE-GLOSSARY-INT"
title: "용어 사전 — 통합"
type: "convention"
version: 19
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-GLOSSARY"
ancestors: ["CLE-VISION", "CLE-GLOSSARY"]
area: null
content_hash: "397c5983e52d063927692b19d9591a39eef28dd6f4c08b2f4f0cba7cf7b73f57"
read_as: "approved_fallback"
task: "CLE-T-J1YA0X"
source_paths: []
mirror_sha256: "4397c3c64b447994210d552d47d4610564452fbee3e4a3df92f26242710c672a"
etag: "sha256-07ac6de5ea6bc8977e9417c12f78fddbd63aada43c861f486b20e2fd60a102db"
---
## 개요

[용어 사전](CLE-GLOSSARY.md) 의 「통합」 영역 용어다. 표기 원칙 · 약어와 표의 열 순서는 [용어 사전](CLE-GLOSSARY.md) 에, 상태값 표기는 [용어 사전 — 상태값과 enum 표기](CLE-GLOSSARY-STATUS.md) 에 있다. 여러 영역에 걸친 같은 말은 [용어 사전 — 다의어 구분](CLE-GLOSSARY-POLY.md) 이 가른다.

표의 카탈로그 키 링크(`CLE-C24*` · `CLE-MKS*`)는 저장소 미러에 없는 NERV 문서다. 카탈로그 정본은 저장소 `codebase/api-catalogs/` 이고 NERV 문서는 그 사본이다.

## 용어

| 표준 용어 | 영문 · 코드 식별자 | 정의 | 쓰지 않는 표기 | 기준 문서 |
| --- | --- | --- | --- | --- |
| 통합 | Integration, `integration` | 외부 서비스 자격 증명과 연결 상태를 워크스페이스에 저장한 것. 노드와 AI 에이전트가 참조한다. | 연동, 외부 통합, Integration(본문) | [통합 관리](CLE-INT/CLE-INT-MANAGE.md) |
| 서비스 유형 | `service_type` | 통합이 연결하는 외부 서비스의 유형(google, github, http, database, email, webhook, mcp, cafe24, makeshop). 화면 라벨은 "서비스" 다. | serviceType(본문), 서비스 종류 | [서비스별 인증 방식과 자격 증명](CLE-INT/CLE-INT-AUTH.md) |
| 통합 인증 유형 | `auth_type` | 서비스별 인증 방식(oauth2, api_key, bearer_token, basic, connection_string, smtp, webhook_outbound, none). 화면 라벨은 "인증 유형" 이다. | 인증 방식(이 뜻으로) | [서비스별 인증 방식과 자격 증명](CLE-INT/CLE-INT-AUTH.md) |
| 자격 증명 | credentials | 외부 시스템에 접근하는 비밀 값 묶음. 통합은 이를 암호화해 저장하고 응답에서 가린다. | 자격증명, 인증 정보, credential(s)(본문) | [서비스별 인증 방식과 자격 증명](CLE-INT/CLE-INT-AUTH.md) |
| 공개 범위 | `Integration.scope` | 통합을 누가 보고 쓸 수 있는지 정하는 값. 개인(`personal`)은 통합 소유자 한 사람의 통합이고 조직(`organization`)은 워크스페이스 멤버가 함께 쓰는 통합이다. 개인 통합을 노드에서 쓰는 조건은 [통합 관리 「개인 통합 사용 판정」](CLE-INT/CLE-INT-MANAGE.md#개인-통합-사용-판정) 이 정한다. | scope(본문), 공유 범위, 범위 전환, Organization-scope, (Org) | [통합 관리](CLE-INT/CLE-INT-MANAGE.md) |
| 권한 범위 | OAuth scope, `credentials.scopes` | OAuth 동의로 받은 권한 목록. 화면 탭 이름은 "권한" 이다. | scope(본문), 사용 권한 scope | [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md) |
| 통합 소유자 | `created_by` | 개인 통합을 보고 바꿀 수 있는 유일한 사용자. 역할이 높아도 남의 개인 통합은 다루지 못한다. | 본인, 생성자 | [통합 관리](CLE-INT/CLE-INT-MANAGE.md) |
| 저장자 | saver | 캔버스 저장이나 노드 생성·설정 수정을 요청한 사용자. 워크플로우 작성자와 같을 수도 다를 수도 있다. 역할 이름 편집자(Editor)로 쓰는 것은 막지 않는다. | 편집자(이 뜻으로) | [통합 관리 「개인 통합 사용 판정」](CLE-INT/CLE-INT-MANAGE.md#개인-통합-사용-판정) |
| 워크플로우 작성자 | `workflow.created_by` | 워크플로우를 만든 사용자. 복제·가져오기로 만든 워크플로우는 요청한 사용자가 작성자다. 버전 목록의 작성자(그 버전을 저장한 사람, `workflow_version.created_by`)와 다르다. | 실행자(이 뜻으로), 워크플로우 소유자(이 뜻으로) | [통합 관리 「개인 통합 사용 판정」](CLE-INT/CLE-INT-MANAGE.md#개인-통합-사용-판정) |
| 통합 상태 | `Integration.status` | 통합의 연결 상태. 값과 화면 라벨은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | 없음 | [통합 상태와 만료 알림](CLE-INT/CLE-INT-STATUS.md) |
| 상태 사유 | `status_reason` | 상태의 이유를 남기는 snake_case 코드. 값은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. | 없음 | [통합 상태와 만료 알림](CLE-INT/CLE-INT-STATUS.md) |
| 만료 임박·주의 필요 | `expiring`, `attention` | DB 에 없는 화면 필터 값. 만료 임박은 만료가 가까운 연결이다. 주의 필요는 만료됨·오류·만료 임박을 합친 것이다. | Need attention(본문) | [통합 상태와 만료 알림](CLE-INT/CLE-INT-STATUS.md) |
| 연결 테스트 | test connection | 저장한 자격 증명으로 외부 서비스 접속을 확인하는 기능. 저장하기 전에 하는 것은 "저장 전 연결 테스트(`preview-test`)" 다. | ping, 사전 검증(이 뜻으로) | [통합 관리](CLE-INT/CLE-INT-MANAGE.md) |
| 통합 재인증 | reauthorize | OAuth 통합의 토큰을 새로 받아 되살리는 동작. OAuth 가 아닌 통합은 바로 연결됨으로 되돌린다. | 재인가, Reauthorize(본문), 재연결, 재인증(단독) | [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md) |
| 자격 증명 교체 | rotate credentials, `rotate` | OAuth 가 아닌 통합의 자격 증명을 새 값으로 바꾸는 동작. 연결 테스트를 통과해야 저장한다. | 자격 증명 회전, Rotate credentials, 회전(이 뜻으로) | [통합 관리](CLE-INT/CLE-INT-MANAGE.md) |
| 추가 권한 요청 | request scopes, `request-scopes` | 이미 있는 통합에 OAuth 권한을 더 받는 흐름. | Scope 추가 요청 | [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md) |
| 사용처 | usages, `usageKind` | 통합을 참조하는 워크플로우 노드 목록. 직접 참조(`direct`), MCP 참조(`mcp`), SOP 에이전트 연결 참조(`connection`, 노드 `config.connections` 에 서비스 유형마다 고른 통합)를 합친다. 화면 탭 이름은 "사용" 이다. | Usage 탭(개념 이름으로) | [통합 관리](CLE-INT/CLE-INT-MANAGE.md) |
| 삭제 차단 | delete blocked | 사용처가 남은 통합을 지우지 못하게 막는 규칙. | 없음 | [통합 관리](CLE-INT/CLE-INT-MANAGE.md) |
| 활동 로그 | activity log, `IntegrationUsageLog` | 노드가 통합을 부를 때마다 남기는 성공·실패·소요 시간 기록. 보존 기간이 있다. 화면 탭 이름은 "활동" 이다. dry-run 재실행의 모의 출력 · 모의 응답은 활동 로그를 남기지 않는다([재실행](CLE-EXEC/CLE-EXEC-RERUN.md) 의 REQ-RERUN-053, [부수효과 판정](CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md#부수효과-판정)). | 사용 로그, usage log, Recent activity, 최근 호출 이력 | [통합 데이터와 흐름](CLE-INT/CLE-INT-DATA.md) |
| 호출 API 라벨 | `api_label` | 활동 로그에 남기는 호출 대상 식별자. Cafe24·MakeShop 은 카탈로그 키를 쓴다. | 없음 | [통합 데이터와 흐름](CLE-INT/CLE-INT-DATA.md) |
| OAuth 연결 흐름 | OAuth begin, callback | 팝업에서 OAuth 제공자 동의를 받고 콜백으로 토큰을 받는 흐름. | 없음 | [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md) |
| OAuth 제공자 | OAuth provider | 통합이 OAuth 동의를 받는 외부 서비스. 화면 라벨은 "제공자" 다. | 프로바이더(이 뜻으로) | [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md) |
| 통합 OAuth state | `integration_oauth_state` | 통합 연결의 인가 요청과 콜백을 짝짓는 일회용 행. 수명이 짧다. 소셜 로그인의 `auth_oauth_state` 와 다른 테이블이다. | OAuth state(단독) | [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md) |
| 미리보기 토큰 | `previewToken`, `integration_oauth_preview` | 새 OAuth 연결이 통합을 만들기 전까지 토큰을 맡겨 두는 수명이 짧은 참조. | integrationPreviewId, oauth_preview | [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md) |
| 토큰 자동 갱신 | token refresh | 만료가 다가오거나 401 을 받으면 OAuth 토큰을 새로 받는 동작. 갱신 경로는 `proactive`, `background`, `reactive_401` 세 가지다. | 401 자가 회복, 401 자동 회복 | [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md) |
| 자동 갱신 표시 | `autoRefresh` | 화면에 "Auto-renews" 를 보일지 정하는 응답 전용 값. 만료 스캐너의 갱신 가능 판정(`isRefreshCapable`)과 대상이 다르다(결정 항목 D41). | 없음 | [통합 상태와 만료 알림](CLE-INT/CLE-INT-STATUS.md) |
| 만료 스캐너 | `integration-expiry-scanner` | 토큰 만료·설치 기한·활동 로그 보존·Cafe24 백그라운드 갱신을 주기적으로 처리하는 작업 묶음. | 일일 스캐너, 매일 스캐너 | [통합 상태와 만료 알림](CLE-INT/CLE-INT-STATUS.md) |
| 만료 알림·조치 필요 알림 | `integration_expired`, `integration_action_required` | 통합이 만료 임계에 닿을 때와 오류로 바뀔 때 보내는 인앱 알림 두 종류. | passive 알림, active 알림 | [통합 상태와 만료 알림](CLE-INT/CLE-INT-STATUS.md) |
| 연속 네트워크 실패 | `consecutive_network_failures` | 노드 실행 중 연결 실패가 이어진 횟수. 정한 횟수에 이르면 통합 상태가 오류로 바뀐다. | 없음 | [통합 상태와 만료 알림](CLE-INT/CLE-INT-STATUS.md) |
| 설치 우선 흐름 | install-first | Cafe24 Private 앱과 MakeShop 이 외부 마켓 앱 설치로 연결을 시작하는 흐름. 통합은 설치 대기 상태로 먼저 생긴다. | 없음 | [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md) |
| 설치 대기 행 | pending install row | 설치 우선 흐름이 설치를 마치기 전에 만들어 두는 설치 대기(`pending_install`) 상태의 통합 행. 이름이 비슷한 409 `CAFE24_PRIVATE_APP_INSTALL_PENDING` · `MAKESHOP_INSTALL_PENDING` 은 상태 값이 아니다. | 없음 | [OAuth 연결과 토큰 갱신 「설치 대기 행 재사용의 권한」](CLE-INT/CLE-INT-OAUTH.md#설치-대기-행-재사용의-권한) |
| 설치 토큰 | `install_token` | App URL 경로에 들어가 설치 대기 통합을 가리키는 토큰. | 없음 | [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md) |
| App URL·Redirect URI | `appUrl`, `callbackUrl` | 외부 마켓이 설치할 때 부르는 우리 서버 주소와 OAuth 콜백 주소. | 앱 URL | [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md) |
| 설치 시간 초과 | `install_timeout` | 정한 기한 안에 설치가 끝나지 않아 만료된 사유. Cafe24 Private 앱과 MakeShop 에 모두 적용한다. | 없음 | [통합 상태와 만료 알림](CLE-INT/CLE-INT-STATUS.md) |
| Cafe24 앱 유형 | `app_type`: public, private | Public 앱은 서버가 가진 공용 클라이언트를, Private 앱은 사용자가 입력한 클라이언트를 쓴다. | 미심사 앱, 비공개 앱, 앱스토어 등록 앱 | [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md) |
| 테스트 실행(Cafe24) | Test run | Cafe24 개발자 센터에서 Private 앱 설치를 시작하는 버튼. 에디터의 실행과 다르다. | 없음 | [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md) |
| 재설치 대기 표시 | reinstall request mark, `reinstall_requested_at` | 설치를 마친 Cafe24 Private 통합에 통합 재인증이나 추가 권한 요청을 하면 남기는 시각 값. 표시가 유효한 동안 App URL 이 OAuth 인가로 보낸다. 정한 기간이 지나면 없는 것으로 본다. 통합 상태 값이 아니고 설치 대기(`pending_install`)와 다르다. | 재설치 요청 표시 | [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md) |
| 상점 식별자 | store identifier, `mall_id` | 외부 쇼핑몰의 상점 ID. Cafe24 는 `mall_id`, MakeShop 은 `shop_uid` 값을 같은 `mall_id` 컬럼에 둔다. | store-identifier, 매장 식별자 | [통합 데이터와 흐름](CLE-INT/CLE-INT-DATA.md) |
| 중복 사전 감지 | precheck | 상점 식별자를 입력할 때 같은 상점 통합이 이미 있는지 미리 알려 주는 조회. | 없음 | [통합 관리](CLE-INT/CLE-INT-MANAGE.md) |
| 통합을 얻는다 | `acquireIntegration`, `getForExecution` | 노드를 실행할 때 통합 조회가 성공해 통합을 돌려받는 것. 유형 · 상태 검증은 그 뒤 단계라서 검증 실패는 통합을 얻은 뒤의 실패다. | 없음 | [통합 노드 공통 — 핸들러 실행 계약](CLE-NODE-INT/CLE-NODE-INT-COMMON-HANDLER.md#6단계-계약) |
| 통합 선택기 | `IntegrationSelector` | 노드 설정 패널의 통합 선택 드롭다운. | Integration 선택 드롭다운 | [통합 노드 공통](CLE-NODE-INT/CLE-NODE-INT-COMMON.md) |
| 삭제된 통합 표시 | Missing integration | 지워진 통합을 참조하는 노드에 캔버스가 붙이는 경고. | 없음 | [통합 노드 공통](CLE-NODE-INT/CLE-NODE-INT-COMMON.md) |
| 통합 암호화 키 | `INTEGRATION_ENCRYPTION_KEY` | 통합 자격 증명과 인증 설정을 비롯해 [통합 데이터와 흐름 「암호화」](CLE-INT/CLE-INT-DATA.md#암호화) 표의 컬럼을 모두 암호화하는 키. 마스터키(`ENCRYPTION_KEY`)와 다른 키다. 두 키를 따로 두는 결정은 [시크릿 저장소 「R13. 통합 암호화 키를 마스터키와 따로 둔다」](CLE-INT/CLE-INT-SECRET.md#r13-통합-암호화-키-integration_encryption_key-를-마스터키와-따로-두고-production-에서-키-없이-기동하지-않는다-2026-10-10) 에 있다. 운영 환경 가드가 기동을 막는 기준은 [세션과 토큰 — 운영 환경 가드 「암호화 키 검사」](CLE-ACCT/CLE-ACCT-SESSION-GUARD.md#암호화-키-검사) 에 있다. | 없음 | [통합 데이터와 흐름 「암호화」](CLE-INT/CLE-INT-DATA.md#암호화) |
| 마스터키 | master key, `ENCRYPTION_KEY` | 시크릿 저장소(`secret_store`) 값과 모델 설정의 API 키를 암호화하는 키. 통합 암호화 키(`INTEGRATION_ENCRYPTION_KEY`)와 다른 키다. | 없음 | [시크릿 저장소 「마스터키」](CLE-INT/CLE-INT-SECRET.md#마스터키) |
| 복호화 불가 표식 | `__unreadable` | 통합 암호화 키로 암호화한 컬럼을 복호화하지 못할 때(키 교체 등) 컬럼 transformer 가 값 대신 돌려주는 저장 층의 표식 객체. 응답 층의 상태값과 다르다. | 없음 | [통합 데이터와 흐름 「암호화」](CLE-INT/CLE-INT-DATA.md#암호화) |
| 사설망 허용 플래그 | `ALLOW_PRIVATE_HOST_TARGETS` | 셀프 호스팅에서 사설망 주소 차단을 끄는 설정. MCP 는 `MCP_ALLOW_INSECURE_URL` 을 따로 쓴다. | 없음 | [통합 노드 공통](CLE-NODE-INT/CLE-NODE-INT-COMMON.md) |
| 시크릿 저장소 | SecretStore, `secret_store` | 비밀을 AES-256-GCM 으로 암호화해 보관하고 `secret://` 참조로 가리키는 저장소. 통합 자격 증명과 인증 설정은 여기 두지 않는다. | Secret Store, secret store(본문) | [시크릿 저장소](CLE-INT/CLE-INT-SECRET.md) |
| 시크릿 참조 | secret ref, `secret://<scope>/<resourceId>/<name>` | 시크릿 저장소 값을 가리키는 문자열. | ref(단독) | [시크릿 저장소](CLE-INT/CLE-INT-SECRET.md) |
| 시크릿 참조 읽기 관문 | `readTriggerChatChannelConfig`, `notification-signing-secret-ref.ts` | 저장된 트리거 설정으로 비밀을 쓰기 전에 시크릿 참조를 그 트리거 id 로 다시 만드는 자리. 시크릿 저장소 문서에서는 「읽기 관문」 으로 줄여 쓴다. 실행을 읽는 `findById` 의 읽기 관문([WebSocket 이벤트와 명령](CLE-API/CLE-API-WS-EVENTS.md))과 다르다. | 없음 | [시크릿 저장소 「규칙」](CLE-INT/CLE-INT-SECRET.md#규칙) 24 |
| 알려진 비밀 치환 | `replaceKnownSecret` | 외부 API 호출이 실패했을 때 그 호출에 쓴 비밀을 실패 문장에서 찾아 값 마커로 바꾸는 일. 나가는 시점의 마스킹과 달리 문장을 만든 자리에서 한다. | 없음 | [응답 자격 증명 마스킹](CLE-API/CLE-API-EGRESS.md#11-egress-only) |
| 값 마커 | `VALUE_MASK_MARKER`, `***` | 값 패턴 마스킹과 알려진 비밀 치환이 남기는 마스킹 마커. `deepRedactSecrets` · `deepRedactObject` 가 자격 증명 이름의 키를 가릴 때도 이 마커를 남긴다. | 없음 | [응답 자격 증명 마스킹](CLE-API/CLE-API-EGRESS.md#13-마스커의-종류) |
| 키 마커 | `KEY_MASK_MARKER`, `[REDACTED]` | WebSocket payload 와 웹훅 수신에서 키 이름으로 가린 자리에 남는 마스킹 마커. | 없음 | [응답 자격 증명 마스킹](CLE-API/CLE-API-EGRESS.md#13-마스커의-종류) |
| 트리거 마지막 오류 | `chat_channel_last_error`, `notification_last_error` | 채팅 채널 동작이나 EIA 알림 웹훅 발송이 마지막으로 실패한 원인을 트리거에 남긴 진단 문장. 화면 라벨과 트리거 문서에서는 「마지막 오류」 로 쓴다. 통합의 `last_error`, 지식 저장소 문서의 「마지막 오류」 와 다르다. | 없음 | [트리거 응답의 마지막 오류](CLE-API/CLE-API-EGRESS-TRIGGER.md#310-트리거-응답의-마지막-오류) |
| SecretResolver | `SecretResolver` | 시크릿 저장소를 읽고 쓰는 유일한 서비스. | 없음 | [시크릿 저장소](CLE-INT/CLE-INT-SECRET.md) |
| 저장소 예외 필드 | non-target fields | 시크릿 저장소 밖에 두기로 정한 비밀. 저장 위치의 예외이고 응답 노출의 예외는 아니다. 일회성 평문 응답은 [시크릿 저장소 규칙 4](CLE-INT/CLE-INT-SECRET.md#규칙) 가 정한다. | 비대상(단독) | [시크릿 저장소](CLE-INT/CLE-INT-SECRET.md#저장소-예외-필드) |
| 24시간 유예 | 24h grace | 비밀을 바꾼 뒤 옛 값과 새 값을 함께 받는 기간. 이름의 시간은 기준 문서의 값이다. | 없음 | [시크릿 저장소](CLE-INT/CLE-INT-SECRET.md) |
| MCP | Model Context Protocol | LLM 이 쓸 도구·리소스를 외부 서버가 제공하는 프로토콜. 번역하지 않는다. | 없음 | [MCP 클라이언트](CLE-INT/CLE-INT-MCP.md) |
| 외부 MCP 서버 | MCP server, `service_type=mcp` | Streamable HTTP 로 연결하는 외부 MCP 통합. | Generic MCP server | [MCP 클라이언트](CLE-INT/CLE-INT-MCP.md) |
| 내부 MCP 브리지 | Internal MCP Bridge | Cafe24·MakeShop 통합을 외부 서버 없이 서버 프로세스 안에서 MCP 도구로 노출하는 방식. | Internal Bridge, MCP Bridge, MCP bridge, in-process bridge | [MCP 클라이언트](CLE-INT/CLE-INT-MCP.md) |
| MCP 지원 통합 | MCP-capable Integration | AI 에이전트 `mcpServers` 가 받는 통합. 외부 MCP 서버와 내부 MCP 브리지 통합을 함께 이른다. | MCP 서버(이 뜻으로) | [MCP 클라이언트](CLE-INT/CLE-INT-MCP.md) |
| 노출 도구 목록 | `enabledTools` | MCP 지원 통합마다 AI 에이전트에 보여 줄 도구를 좁히는 목록. 비어 있으면 전부 노출한다. | allowlist(본문) | [MCP 클라이언트](CLE-INT/CLE-INT-MCP.md) |
| 도구 설명 덮어쓰기 | `mcpServers[].toolOverrides` | MCP 도구의 설명을 바꾸는 설정. AI 에이전트 최상위의 옛 `toolOverrides` 는 제거했다. | 없음 | [MCP 클라이언트](CLE-INT/CLE-INT-MCP.md) |
| 도구 프로바이더 | `AgentToolProvider` | AI 에이전트 안에서 도구를 만들고 실행하는 구현 단위(지식 저장소·MCP·Cafe24·MakeShop). | provider(이 뜻으로 단독) | [MCP 클라이언트](CLE-INT/CLE-INT-MCP.md) |
| MCP 진단 | `meta.mcpDiagnostics` | AI 노드 출력에 남는 MCP 서버별 연결·호출 진단. | 없음 | [MCP 클라이언트](CLE-INT/CLE-INT-MCP.md) |
| Cafe24 | Cafe24, `cafe24` | Cafe24 쇼핑몰의 Admin API 통합. | 카페24(본문) | [Cafe24](CLE-C24) |
| MakeShop | MakeShop, `makeshop` | MakeShop 쇼핑몰의 Shop API 통합. | Makeshop, 메이크샵(본문) | [MakeShop](CLE-MKS) |
| Cafe24 리소스 | `Cafe24Resource` | Cafe24 Admin API 의 최상위 분류(store, product, order 등). | 카테고리(이 뜻으로), 18 카테고리 | [Cafe24 operation 메타데이터](CLE-C24-META) |
| MakeShop 섹션 | `MakeshopResource` | MakeShop Shop API 의 최상위 분류. 노드 설정에서는 resource 값이다. | 없음 | [MakeShop operation 메타데이터](CLE-MKS-META) |
| operation | operation, `Cafe24OperationMetadata` | 외부 API 호출 하나(메서드와 경로). 노드의 Operation 드롭다운 값이자 MCP 도구 하나다. | endpoint(같은 뜻으로), op(약어로) | [Cafe24 operation 메타데이터](CLE-C24-META) |
| operation ID | `id`, `operationId` | operation 식별자. Cafe24 는 우리가 정한 snake_case, MakeShop 은 공식 원형을 쓴다. | 없음 | [Cafe24 operation 메타데이터](CLE-C24-META) |
| 통합 operation 실행 층 | `IntegrationOps`, `_ops/` | 통합의 operation 하나를 부르는 일을 한 곳에 모은 서버 내부 호출 층. 통합 노드 · 내부 MCP 브리지 · SOP 도구 실행기 · HTTP Request 노드가 함께 쓴다. dry-run 에서 호출을 모의로 대신할지도 이 층이 판정한다. 노드는 모의 출력을, 내부 MCP 브리지와 SOP 도구 실행기는 모의 응답을 받는다. 기준 문서를 링크하거나 이 이름을 정의한 문서는 그 뒤로 「실행 층」 으로 줄여 쓸 수 있다. | 연동 operation 실행 층 | [통합 노드 공통 — 통합 operation 실행 층](CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md) |
| 카탈로그 키 | catalog key, `cafe24.<resource>.<operation>` | 활동 로그와 드롭다운 라벨 조회에 쓰는 operation 문자열. | labelKey(본문) | [Cafe24 operation 메타데이터](CLE-C24-META) |
| API 카탈로그 | API catalog | 외부 쇼핑몰 API 의 operation 을 전부 적은 참조 문서 묶음. 행 목록 파일과 필드 수준 파일 두 층이다. | API 레퍼런스 카탈로그 | [Cafe24](CLE-C24) |
| 카탈로그 상태 | catalog status | 카탈로그 행의 구현 상태. 값은 [용어 사전](CLE-GLOSSARY.md) 의 「상태값과 enum 표기」 에 있다. 스펙 문서 상태와 다른 값이다. | 없음 | [Cafe24 operation 메타데이터](CLE-C24-META) |
| 카탈로그 동기 검사 | `catalog-sync` | 카탈로그 행과 백엔드 operation 메타데이터가 서로 맞는지 빌드에서 확인하는 검사. | 동기 보호, Sync Contract | [Cafe24 operation 메타데이터](CLE-C24-META) |
| 별도 승인 | restricted approval, `restrictedApproval` | Cafe24 가 따로 승인한 클라이언트만 쓸 수 있는 권한·operation 표시. 막지 않고 경고만 한다. | restricted scope, 본사 승인, partner approval | [Cafe24 별도 승인 scope](CLE-C24-SCOPES) |
| 조건부 필수 제약 | `constraints` | 필수 필드 목록으로 표현하지 못하는 OR·짝·함의 제약. | conditional constraints | [Cafe24 operation 메타데이터](CLE-C24-META) |
| Cafe24 요청 봉투 | request envelope | Cafe24 POST·PUT 본문을 `{ shop_no, request }` 로 감싸는 규칙. 노드 출력과 무관하다. | envelope(단독) | [Cafe24 operation 메타데이터](CLE-C24-META) |
| x-scope | `x-scope` | MakeShop operation 이 속한 권한 그룹(한글 그룹명). 실제 권한 토큰(`store.read` 등)과 다르다. | 없음 | [MakeShop operation 메타데이터](CLE-MKS-META) |
| 적립금·예치금 | points, credits, reserve, emoney | 쇼핑몰 회원 혜택 금액. Cafe24 는 mileage 리소스의 points·credits, MakeShop 은 reserve·emoney 다. MakeShop 의 "포인트" 는 적립금과 다른 개념이다. | 포인트(Cafe24 points 번역으로) | [Cafe24](CLE-C24) |

## Rationale

2026-10-02 에 [용어 사전](CLE-GLOSSARY.md) 한 문서의 「통합」 절에서 옮겼다. 나눈 이유와 표준을 고른 기준은 그 문서의 Rationale 에 있다.

### 정의 보정

결정일: 2026-10-03

NERV Task `CLE-T-V22XN8` 가 정한 정의 보정을 반영했다.

- 금지어를 정의에서 뺐다. 「서비스 유형」 의 「서비스 종류」, 「Cafe24」 · 「MakeShop」 의 한국어 서비스명, 「별도 승인」 의 「본사 승인」 이다(표기 원칙 6 · 12).
- 「자동 갱신 표시」 · 「통합 암호화 키」 의 결정 항목에 번호를 붙였다. D41(「자동 갱신」 의 두 판정), D40(통합 자격 증명 암호화 키 이름)이다.
- 정의에서 기준 문서의 수치(만료 임계 · 보존 기간 · 수명 · 횟수 · 토큰 길이 · 분류 개수)를 뺐다(색인 표기 원칙 14).
- 「통합 상태」 · 「상태 사유」 · 「카탈로그 상태」: 값 목록을 지우고 색인 「상태값과 enum 표기」 를 가리킨다.
- 개요에 카탈로그 키 링크가 저장소 미러에 없는 NERV 사본을 가리킨다고 적었다.

### 「재설치 대기 표시」 를 더했다

결정일: 2026-10-10

NERV Task `CLE-T-NNENG8` 에서 Cafe24 Private 통합의 재인증과 추가 권한 요청이 행에 시각 값을 남기게 되어 「재설치 대기 표시」 를 더했다.

- 설치 대기(`pending_install`)와 이름이 비슷해 정의에 둘이 다르다고 적었다. 설치 대기는 통합 상태 값이고 재설치 대기 표시는 상태와 따로 두는 컬럼이다.
- 유효 기간은 정의에 적지 않았다(색인 표기 원칙 14). 값은 기준 문서 [OAuth 연결과 토큰 갱신](CLE-INT/CLE-INT-OAUTH.md#재설치-대기-표시) 에 있다.

### 「저장소 예외 필드」 에 일회성 평문 응답 예외를 함께 적었다

결정일: 2026-10-17

NERV Task `CLE-T-6YY7KY` 가 고쳤다. 옛 정의는 «응답 노출 예외는 아니다» 로 끝나 이 필드의 평문이 어떤 응답에도 실리지 않는다고 읽혔다. [시크릿 저장소 「규칙」](CLE-INT/CLE-INT-SECRET.md#규칙) 규칙 4 는 값을 만든 바로 그 응답에 평문을 한 번 싣는 예외를 둔다. 같은 날 사용자 결정으로 트리거 단위 토큰도 발급 응답의 `data.secrets.interactionToken` 에 싣는다. 그래서 정의에 이 예외와 목록의 위치를 함께 적었다.

- 기각한 대안: 규칙 4 의 목록이나 대표 응답 몇 개를 정의 칸에 옮기는 안. 목록은 예외 응답이 늘 때마다 바뀌고 정의 칸이 기준 문서와 어긋나도 잡아 줄 가드가 없다. 색인 표기 원칙 14 가 수치를 정의에 적지 않는 이유와 같다. 아래 항목들이 기준 문서의 규칙이나 목록을 정의 칸에 옮기지 않은 것도 이 이유다.

### 「저장자」 · 「워크플로우 작성자」 를 더했다

결정일: 2026-10-24

NERV Task `CLE-T-MG0EQZ` 가 [통합 관리 「개인 통합 사용 판정」](CLE-INT/CLE-INT-MANAGE.md#개인-통합-사용-판정) 을 정하면서 더했다. 처음에는 정의 칸에 판정 규칙을 한 문장씩 넣었다가 2026-10-25 에 뺐다. 규칙은 통합 관리가 정하고 이 사전은 뜻만 적는다.

- 판정에는 통합을 가진 사람(통합 소유자), 워크플로우를 만든 사람(워크플로우 작성자), 저장을 요청한 사람(저장자)이 나온다. 셋이 같은 사람일 때가 많아 이름을 나누지 않으면 판정 문장이 누구를 가리키는지 흐려진다.
- 「소유자」 대신 「작성자」 를 골라 「통합 소유자」 와 겹치지 않게 했다. [알림](CLE-OBS/CLE-OBS-NOTIFY.md) 이 쓰던 «워크플로우 소유자» 는 같은 컬럼(`workflow.createdBy`)이라 이 뜻으로는 쓰지 않는 표기에 올렸다.
- 「저장자」 는 역할 이름 「편집자(Editor)」 와 다르다. 관리자도 저장자가 된다. 그래서 «편집자» 를 이 뜻으로는 쓰지 않는 표기에 올렸다.
- «워크플로우를 만드는 사람» 이라는 일반어 쓰임은 막지 않는다. [버전 기록](CLE-WF/CLE-WF-VERSION.md) 의 버전 목록은 그 버전을 저장한 사람을 «작성자» 로 보여 주므로 정의에 둘이 다르다고 적었다(2026-10-25).
- 남은 용례는 NERV Task `CLE-T-KD2AZ2` 가 정리했다. [AI 에이전트 노드 출력 — 표시물과 LLM 호출 기록](CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-DEBUG.md) 의 «워크플로우 소유자만 실행 결과를 조회할 수 있어» 는 이 용어와 뜻이 달라서 실제 권한(같은 워크스페이스 멤버면 Viewer 도 실행 상세를 조회한다)대로 고쳐 썼다.

### 「통합 암호화 키」 정의를 넓히고 두 용어를 더했다

결정일: 2026-10-31

NERV Task `CLE-T-KQ37NJ` 가 고쳤다. 운영 환경 가드가 통합 암호화 키를 검사하게 한 NERV Task `CLE-T-2V7SBC` 의 후속이다.

- 결정 항목 D40(통합 자격 증명 암호화 키 이름)은 [시크릿 저장소 「R13. 통합 암호화 키를 마스터키와 따로 둔다」](CLE-INT/CLE-INT-SECRET.md#r13-통합-암호화-키-integration_encryption_key-를-마스터키와-따로-두고-production-에서-키-없이-기동하지-않는다-2026-10-10) 에서 결정됐다. 그래서 정의에서 번호를 지우고 그 항목을 가리킨다.
- 옛 정의는 대상을 통합 자격 증명 컬럼으로만 적었다. 이 키는 [통합 데이터와 흐름 「암호화」](CLE-INT/CLE-INT-DATA.md#암호화) 표의 컬럼을 모두 암호화한다. 정의에는 통합 자격 증명과 인증 설정만 적고 나머지는 그 표를 가리킨다. 키와 transformer 동작의 규범이 그 절에 있어 기준 문서 칸도 그 절로 옮겼다.
- 「마스터키」: 「통합 암호화 키」 정의가 마스터키와 다른 키라고 적는데 마스터키를 정의한 행이 없어 더했다.
- 「복호화 불가 표식」: 저장 층의 표식과 응답 층의 `needs_reauth` · `credentials_unreadable` 을 같은 것으로 읽기 쉬워서 정의에는 층이 다르다는 것만 적었다. 표식에 원래 값을 담는 조건과 컬럼마다 드러나는 모양은 원인과 컬럼에 따라 갈려서 기준 문서에 맡긴다.

### 「공개 범위」 정의를 고치고 「설치 대기 행」 을 더했다

결정일: 2026-11-07

NERV Task `CLE-T-B4WH9N` 가 고쳤다. 개인 통합의 노드 사용 기준을 정한 NERV Task `CLE-T-MG0EQZ` 의 후속이다.

- 옛 「공개 범위」 정의는 개인 통합을 «만든 사람만» 쓴다고 적어 통합 소유자가 실행하기만 하면 쓸 수 있다고 읽혔다. [통합 관리 「개인 통합 사용 판정」](CLE-INT/CLE-INT-MANAGE.md#개인-통합-사용-판정) 은 실행한 사람이 아니라 워크플로우 작성자로 가린다. 정의에는 개인 통합이 누구의 것인지만 적고 사용 조건은 그 절을 가리킨다.
- 「설치 대기 행」: 설치 대기(`pending_install`)는 통합 상태 값인데 `oauth/begin` 의 409 `CAFE24_PRIVATE_APP_INSTALL_PENDING` · `MAKESHOP_INSTALL_PENDING` 도 이름에 «설치 대기» 가 들어 있어 상태 값으로 읽히기 쉽다. 두 코드는 `oauth/begin` 이 다시 쓸 설치 대기 행이 남의 개인 통합일 때 내는 거절 코드다. 그래서 정의에 상태 값이 아니라고 적었다. 행을 다시 쓰는 규칙과 409 의 조건은 기준 문서 칸의 [OAuth 연결과 토큰 갱신 「설치 대기 행 재사용의 권한」](CLE-INT/CLE-INT-OAUTH.md#설치-대기-행-재사용의-권한) 이 정한다.

### 「재설치 대기 표시」 의 쓰지 않는 표기에 「재설치 요청 표시」 를 올렸다

결정일: 2026-11-13

NERV Task `CLE-T-10N47M` 가 고쳤다. 백엔드 주석 · 테스트 이름 · 마이그레이션 V151 이 같은 값을 «재설치 요청 표시» · «재설치 요청 시각» 으로 불러 서로 다른 값으로 읽혔다. 주석과 테스트 이름은 같은 Task 가 「재설치 대기 표시」 로 맞춘다.

- 예외: 이미 적용된 마이그레이션 V151(`V151__integration_reinstall_requested_at.sql`)의 컬럼 COMMENT «Cafe24 Private 재설치 요청 시각» 은 고치지 않는다. 파일을 고쳐도 이미 적용한 DB 의 COMMENT 는 바뀌지 않아 둘이 어긋난다. COMMENT 만 바꾸는 새 마이그레이션도 두지 않는다(2026-11-13 사용자 결정).

### 「활동 로그」 에 dry-run 단서를 달았다

결정일: 2026-11-20

NERV Task `CLE-T-M6W7RE` 가 고쳤다. 기준은 [재실행](CLE-EXEC/CLE-EXEC-RERUN.md) 의 REQ-RERUN-053 이고 정의의 기준 문서는 그대로 둔다.

### 「통합 암호화 키」 에 운영 환경 가드의 기준을 가리켰다

결정일: 2026-11-27

NERV Task `CLE-T-2JG0HW` 8번 항목이다. 운영 환경 가드가 기동을 막는 기준은 기준 문서 칸의 절에 없고 [세션과 토큰 — 운영 환경 가드 「암호화 키 검사」](CLE-ACCT/CLE-ACCT-SESSION-GUARD.md#암호화-키-검사) 한 곳에 있다. 그래서 정의에 그 절을 가리키는 한 줄을 더했다.

### 「통합 operation 실행 층」 을 더하고 이름을 고쳤다

결정일: 2026-12-03

[SOP 에이전트](CLE-SOP/CLE-SOP.md) 영역과 [통합 노드 공통 — 통합 operation 실행 층](CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md) 이 새로 쓰는 말이라 올렸다. 표준 용어는 기준 문서 제목을 따랐다.

- 처음 이름은 「연동 operation 실행 층」 이었다. 「연동」 은 「통합」 행의 쓰지 않는 표기지만 문서 제목을 따른 고유 이름이라 예외로 두었다(2026-12-04 결정). 그 뒤 기준 문서 제목이 「통합 operation 실행 층」 으로 바뀌어 예외의 근거가 없어졌다. 2026-12-24 에 예외를 없애고 표준 용어를 새 제목에 맞췄다(NERV Task `CLE-T-S56K6B`). 본문의 다른 「연동」 은 뜻에 따라 「통합」 · 「서비스」 로 쓰고 「연동 종류」 는 「서비스 유형」 으로 쓴다.
- 줄임 「실행 층」 을 허용한다. 통합 · SOP 에이전트 · 실행 영역의 여러 문서가 이미 그렇게 쓴다. 단독 「실행 층」 은 모델 호출 팩토리나 실행 상태를 가리키기도 해서 줄여 쓰는 조건을 정의 칸에 적었다(2026-12-24).
- dry-run 판정을 정의에 적은 이유: SOP 도구 실행기와 SOP 에이전트 노드가 호출을 모의로 대신할지 판정하는 일을 이 층에 맡긴다. 판정 위치를 모르면 두 곳에 같은 판정을 만들기 쉽다.
- 「모의 출력」 은 노드 출력에만 쓰고 도구 결과는 「모의 응답」 이다([용어 사전 — 실행](CLE-GLOSSARY-EXEC.md), 2026-12-04 결정). 그래서 정의에서 호출자에 따라 둘을 나눴다.
- 정의의 노드 이름은 표기 원칙 13 에 따라 문서 제목 표기인 「HTTP Request 노드」 로 쓴다.

### 통합 조회와 비밀 가림에 쓰는 여섯 용어를 더했다

결정일: 2027-01-02

「통합을 얻는다」 · 「시크릿 참조 읽기 관문」 · 「알려진 비밀 치환」 · 「값 마커」 · 「키 마커」 · 「트리거 마지막 오류」 다. 여러 문서가 정의 없이 쓰던 말이다.

- 「읽기 관문」 은 실행을 읽는 `findById` 에도 쓰여 앞에 「시크릿 참조」 를 붙였다.
- 마스킹 마커는 남기는 표면에 따라 문자열이 달라 둘로 나눴다. 키 이름으로 가린 자리에 값 마커를 남기는 표면도 있어 가리는 방법으로는 나누지 않았다.
- 「마지막 오류」 는 통합과 지식 저장소 문서에도 있어 앞에 「트리거」 를 붙였다.
