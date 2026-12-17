---
id: "CLE-WEBCHAT-IDENTITY"
title: "웹채팅 고객 식별"
type: "feature"
version: 8
status: "approved"
requirements: ["REQ-WCIDENT-001", "REQ-WCIDENT-002", "REQ-WCIDENT-003", "REQ-WCIDENT-004", "REQ-WCIDENT-005", "REQ-WCIDENT-006", "REQ-WCIDENT-007", "REQ-WCIDENT-008", "REQ-WCIDENT-009", "REQ-WCIDENT-010", "REQ-WCIDENT-011", "REQ-WCIDENT-012", "REQ-WCIDENT-013", "REQ-WCIDENT-014", "REQ-WCIDENT-015", "REQ-WCIDENT-016", "REQ-WCIDENT-017", "REQ-WCIDENT-018", "REQ-WCIDENT-019", "REQ-WCIDENT-020", "REQ-WCIDENT-021", "REQ-WCIDENT-022", "REQ-WCIDENT-023", "REQ-WCIDENT-024", "REQ-WCIDENT-025", "REQ-WCIDENT-026", "REQ-WCIDENT-027", "REQ-WCIDENT-028", "REQ-WCIDENT-029", "REQ-WCIDENT-030", "REQ-WCIDENT-031", "REQ-WCIDENT-032", "REQ-WCIDENT-033", "REQ-WCIDENT-034", "REQ-WCIDENT-035", "REQ-WCIDENT-036"]
basis_superseded: false
parent: "CLE-WEBCHAT"
ancestors: ["CLE-VISION", "CLE-IX", "CLE-WEBCHAT"]
area: "CLE-WEBCHAT"
content_hash: "1a40bbfaefadd85bb8cb15e555c4e62a496ac5de3d3af78d2257919e28e51b9d"
read_as: "approved_fallback"
task: "CLE-T-GXGSNX"
source_paths: []
mirror_sha256: "8c7039eb8e8b0c99e992b9d1c4a0d811ad379f5c662dac35e14a14e8b8bcd5b9"
etag: "sha256-e0d5857e979dd2242e2a836dff9834704b7b61aa57d967a234f7d4028155e9c1"
---
> 구현 상태: 구현됨 · 상위: [웹채팅](CLE-WEBCHAT.md)

## 개요

이 문서는 [웹채팅](CLE-WEBCHAT.md) 영역의 기능 문서로 호스트 사이트가 로그인한 회원을 위젯에 알리는 고객 식별(identity)을 정한다. 호스트 서버가 회원 ID 와 발급 시각에 서명하고 clemvion 서버가 대화를 시작할 때 그 서명을 검증한다. 결과는 트리거 출력 `identity` 로 워크플로우에 들어간다. [SOP 에이전트](../CLE-SOP/CLE-SOP.md)는 이 값으로 고객 본인의 주문 같은 데이터를 다룰지 정한다.

위젯은 웹훅 인증 없이 `profile` 을 실어 대화를 시작한다([웹채팅 인증과 세션](CLE-WEBCHAT-SESSION.md#공개-웹훅)). `profile` 은 브라우저에서 넘기는 값이라 방문자 누구나 바꿀 수 있다. 고객 식별은 고객 식별 시크릿을 아는 서버만 만들 수 있는 서명으로 회원 ID 를 보증한다.

범위 밖:

- Slack · Telegram · Discord 계정을 쇼핑몰 회원과 잇는 일. 채팅 채널은 메신저 계정만 알고 그 계정이 어느 회원인지는 모른다.
- 플랫폼이 주는 회원 증명을 서버가 검증하는 흐름. 조사한 후보는 [플랫폼 회원 확인](#플랫폼-회원-확인)에 적었다.
- 비회원 확인(주문번호와 휴대폰 OTP). SOP 1단계의 범위 밖이다. 고객 식별이 없는 고객의 소유자 도구 호출은 없는 대상으로 끝난다([비회원 주문](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#비회원-주문)).
- 회원별 대화 목록. [웹채팅](CLE-WEBCHAT.md)의 비목표다.

## 흐름

```mermaid
sequenceDiagram
  autonumber
  participant HS as 호스트 서버
  participant HP as 호스트 페이지
  participant W as 위젯
  participant API as 공개 웹훅
  participant WF as 워크플로우
  HS->>HP: userId · issuedAt · signature
  HP->>W: boot { triggerEndpointPath, identity, profile }
  W->>API: POST /api/hooks/:path { profile, identity }
  API->>API: 시작 한도, 모드 확인, 서명 · 시각 검증
  alt 검증 성공
    API->>WF: 입력 identity (verified: true)
    API-->>W: 202 실행 ID · 토큰
  else 선택 모드에서 실패
    API->>WF: 입력 identity (verified: false, reason)
    API-->>W: 202 실행 ID · 토큰
  else 필수 모드에서 실패
    API-->>W: 401 WEBCHAT_IDENTITY_INVALID
    W->>W: blocked
  end
  W->>API: 이후 턴은 실행 토큰만 쓴다
```

호스트 서버는 로그인한 회원이 보는 페이지를 그릴 때 서명을 만든다. 호스트 페이지는 그 값을 부팅 설정 `identity` 로 위젯에 넘긴다([웹채팅 SDK](CLE-WEBCHAT-SDK.md#부팅-설정-스키마)).

Cafe24 쇼핑몰에서는 설치된 서드파티 Cafe24 앱의 서버가 호스트 서버 자리에서 서명한다([플랫폼 회원 확인](#플랫폼-회원-확인)).

## 서명 규격

| 항목 | 값 |
|---|---|
| 서명할 문자열 | `v1.{userId}.{issuedAt}` 의 UTF-8 바이트 |
| 알고리즘 | HMAC-SHA256. 키는 고객 식별 시크릿 문자열 전체(접두 포함)다 |
| `signature` | hex 64자. 대소문자를 가리지 않는다 |
| `userId` | 1~128자 문자열. 제어 문자는 받지 않는다. 숫자 회원 번호도 문자열로 보낸다 |
| `issuedAt` | 서명한 시각의 unix 초(정수). 밀리초를 넣으면 미래 시각으로 걸린다 |

- `v1` 은 규격 버전이다. 규격이 바뀌면 이 접두를 올린다.
- `issuedAt` 은 숫자만 받으므로 마지막 `.` 뒤가 늘 발급 시각이다. `userId` 에 `.` 이 있어도 문자열의 뜻은 하나로 정해진다.
- `profile` 의 다른 속성은 서명하지 않는다. 이름 · 등급 같은 값은 표시와 안내에만 쓴다.
- `userId` 에는 바뀌지 않는 회원 ID 를 쓴다. Cafe24 쇼핑몰은 `member_id` 를 쓴다. 검증된 값은 실행 기록에 남으므로 이메일 · 전화번호는 넣지 않는다.
- 검증한 `userId` 는 받은 문자열 그대로 `identity.userId` 에 둔다. 대소문자 · 앞뒤 공백을 바꾸지 않는다. SOP 도구 실행기가 글자 그대로 견주므로 서명에 넣는 회원 ID 는 쇼핑몰 응답의 소유자 값과 같은 문자열이어야 한다([소유자 값과 서명한 회원 ID](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#소유자-값과-서명한-회원-id)).

## 고객 식별 검증 설정

웹채팅 인스턴스마다 정한다. 값은 `config.interaction.identity.mode` 이고 없으면 `off` 다.

| 모드 | 값 | 검증에 실패하면 | 맞는 곳 |
|---|---|---|---|
| 끔(기본) | `off` | 서명을 보지 않고 지금처럼 익명으로 시작한다 | 회원과 상관없는 FAQ 위젯 |
| 선택 | `optional` | 익명으로 시작하고 `identity.verified=false` 와 사유를 남긴다 | 비회원도 응대하는 쇼핑몰 CS |
| 필수 | `required` | 시작을 거부한다. 위젯은 `blocked` 가 된다 | 회원만 쓰는 서비스 |

- 운영 콘솔은 외형과 같은 경로(`PATCH /api/triggers/:id` 의 `interaction`)로 저장한다([웹채팅 운영 콘솔](CLE-WEBCHAT-CONSOLE.md#웹채팅-인스턴스-모델)). 모드는 편집자 이상이 바꾼다.
- `interaction` 을 바꾸는 요청에 `identity` 가 없으면 모드 · [회원 ID 출처](#회원-id-출처) · 서버가 쓰는 시크릿 상태 필드를 그대로 둔다. 외형만 고치는 화면이 설정을 지우지 않게 하려는 것이다.
- `identity: null` 은 `400 VALIDATION_ERROR` 다. 검증을 끌 때는 `{ mode: 'off' }` 를 보낸다. `interaction: null` 은 고객 식별 설정과 시크릿도 지운다. 본문 규칙은 [트리거 관리 API — PATCH 본문 계약](../CLE-TRIG/CLE-TRIG-MANAGE-API.md#patch-본문-계약)에 있다.
- 고객 식별 시크릿이 없으면 `optional` · `required` 로 바꿀 수 없다. 시크릿과 화면은 [시크릿 발급과 설치](CLE-WEBCHAT-IDENTITY-SECRET.md)가 정한다.

## 회원 ID 출처

웹채팅 인스턴스마다 서명한 `userId` 가 어느 쇼핑몰의 회원 ID 인지 정할 수 있다. 값은 `config.interaction.identity.memberSource` 이고 꼴은 `{ service: 'cafe24', integrationId }` 다. 뜻은 「이 위젯이 받는 서명 `userId` 는 이 Cafe24 통합 쇼핑몰의 `member_id` 다」이다. 값이 `null` 이거나 키가 없으면 출처가 없다.

- 저장할 때 `integrationId` 가 같은 워크스페이스의 조직 Cafe24 통합(공개 범위 `organization`)인지 본다. 아니면 `400 VALIDATION_ERROR`(`details[].field='interaction.identity.memberSource.integrationId'`, `code: 'INVALID_FIELD'`)로 거부한다. 없는 통합, 다른 워크스페이스의 통합, 개인 통합을 구분하지 않는다([참조의 소속](../CLE-PLAT/CLE-PLAT-DATA-REFSCOPE.md#참조의-소속)).
- 모드가 `off` 여도 저장할 수 있다. 출처만으로는 검증을 켜지 않는다.
- `identity` 를 뺀 `interaction` 수정은 출처를 그대로 둔다. `identity` 객체에 없는 키(`mode` · `memberSource`)도 그대로 두고 `memberSource: null` 이면 지운다. `{ mode }` 만 보내는 클라이언트가 출처를 지우지 않게 하려는 것이다. 본문 규칙은 [트리거 관리 API — PATCH 본문 계약](../CLE-TRIG/CLE-TRIG-MANAGE-API.md#patch-본문-계약)에 있다.
- 바꾸는 권한과 저장 경로는 모드와 같다(편집자 이상, `PATCH /api/triggers/:id`).
- 출처는 검증 결과를 바꾸지 않는다. 검증에 성공했을 때 [트리거 출력 `identity`](#트리거-출력-identity)의 `source` 를 정할 뿐이다.

## 검증

### 검증 순서

시작 요청 본문은 `{ profile?, identity? }` 이고 `identity` 는 `{ userId, issuedAt, signature }` 다. 서버는 웹채팅 인스턴스의 시작 요청을 이 순서로 처리한다.

1. 공개 웹훅 시작 한도와 본문 크기 한도를 적용한다([웹채팅 보안](CLE-WEBCHAT-SECURITY.md#공개-웹훅-남용-방어)). 검증에 실패할 요청도 한도에 센다.
2. 모드가 `off` 면 검증하지 않는다. 사유는 `disabled` 다.
3. `body.identity` 가 없으면 `missing`, 형식이 서명 규격과 맞지 않으면 `malformed` 다. 서명은 계산하지 않는다.
4. 현재 시크릿과 유예 중인 직전 시크릿으로 서명을 계산한다. 받은 값을 32바이트로 풀어 상수 시간으로 비교한다(`crypto.timingSafeEqual`). 하나도 맞지 않으면 `bad_signature` 다. 시크릿을 읽지 못하면 `secret_unavailable` 이다.
5. 서명이 맞으면 시각을 본다. 서버 시각보다 86,400초 넘게 지났으면 `expired`, 300초 넘게 앞서면 `future` 다.
6. 여기까지 통과하면 검증에 성공한다.
7. 실행 입력을 저장하기 전에 `body.identity` 를 지운다. 모드와 결과에 상관없이 지우므로 서명 값은 실행 기록과 실행 입력 화면에 남지 않는다.

서명을 시각보다 먼저 본다. 그래서 `expired` 는 「서명은 맞지만 오래됐다」는 뜻이고 호스트는 페이지 캐시나 서버 시계를 먼저 살필 수 있다.

### 실패 처리

| 모드 | 처리 | 응답 |
|---|---|---|
| `optional` | 익명으로 실행을 시작하고 입력 `identity` 에 사유를 남긴다 | `202` |
| `required` | 실행을 만들지 않는다 | `401 WEBCHAT_IDENTITY_INVALID`, `details.reason` 에 사유 |

- 따로 세는 실패 횟수 한도는 없다. 시작 한도가 실패한 시도에도 걸린다.
- 실패하면 트리거 ID 와 사유를 `warn` 로그로 남긴다. `secret_unavailable` 은 운영자가 고쳐야 하므로 `error` 다. 서명 값 · 시크릿 · `userId` 는 로그에 남기지 않는다.
- 에러 코드 `WEBCHAT_IDENTITY_INVALID` 는 [에러 코드 카탈로그 — 웹훅 · 트리거 · 채팅 채널](../CLE-API/CLE-API-ERRCODES-TRIGGER.md) §6.10 에 있다.

### 시작 뒤

검증은 실행을 시작할 때 한 번만 한다. 결과는 실행 입력에 묶여 실행이 끝날 때까지 바뀌지 않는다. 이후 턴과 새로고침 복원은 기존 실행을 이으므로 다시 검증하지 않는다. 새 대화(`[ended]` CTA · 헤더 「새 대화」 · `resetSession`)는 새 실행이므로 부팅 설정의 마지막 `identity` 로 다시 검증한다.

## 트리거 출력 `identity`

웹채팅 인스턴스로 시작한 실행의 입력에는 최상위 `identity` 가 있다. 웹훅 입력의 `body` · `headers` · `query` · `method`([웹훅 인증](../CLE-TRIG/CLE-TRIG-WEBHOOK-AUTH.md#워크플로우-입력-구조))와 나란히 놓이고 서버가 검증 결과로만 채운다.

```ts
interface TriggerIdentity {
  userId: string | null;   // verified 가 true 일 때만 값이 있다
  verified: boolean;
  method: 'hmac' | null;   // 검증 방식. 'cafe24' 는 이름만 예약. 검증하지 않았으면 null
  source: { service: 'cafe24'; mallId: string } | null;  // 회원 ID 출처. verified 가 true 일 때만 값이 있을 수 있다
  reason?: 'disabled' | 'missing' | 'malformed' | 'bad_signature'
    | 'expired' | 'future' | 'secret_unavailable';  // verified 가 false 일 때만
}
```

- `userId` · `method` · `source` 는 성공과 실패 모두에 있는 칸이라 값이 없으면 `null` 이다. `reason` 은 실패에만 있는 값이라 성공한 `identity` 에는 키를 두지 않는다.
- 검증에 성공했고 인스턴스에 [회원 ID 출처](#회원-id-출처)가 있으면 `source` 를 채운다. 서버는 그 통합을 읽어 Cafe24 쇼핑몰 ID(`mall_id`)를 `mallId` 에 싣는다. 출처가 없거나 통합이 지워졌거나 조직 통합이 아니거나 쇼핑몰 ID 를 읽지 못하면 `null` 이고 검증 성공은 그대로다.
- `identity.method` 는 검증 방식이다. 같은 입력의 최상위 `method`(웹훅 요청의 HTTP 메서드)와 이름만 같다. 채팅 채널 어댑터의 `SetupResult.identity`(봇 계정 정보)와도 다른 값이다.
- 트리거 노드는 이 값을 출력 `identity` 로 내보낸다([수동 트리거 노드](../CLE-NODE-TRIG/CLE-NODE-MANUAL.md)). 표현식에서는 `$trigger.identity` 로 읽는다([표현식 변수](../CLE-WF/CLE-WF-EXPR-VARS.md)).
- 요청 페이로드로 덮어쓸 수 없다. `body.identity` 는 저장 전에 지운다. `profile` 안에 같은 이름의 키가 있어도 `profile` 의 값으로 남을 뿐이다.
- 웹채팅이 아닌 경로(인증 웹훅 · 스케줄 · 채팅 채널 · 수동 실행 · [재실행](../CLE-EXEC/CLE-EXEC-RERUN-POLICY.md#고객-식별을-이어받지-않는다))로 시작한 실행에는 `identity` 가 없다. 서브 워크플로우 안의 노드는 동기 호출이어도 바깥 실행의 `identity` 를 보지 않는다([고객 식별](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md#고객-식별)). 하류는 이때 검증된 고객이 없는 것으로 본다.
- 권한 판단(소유권 확인, 본인만 할 수 있는 조회 · 변경)에는 `verified` 가 `true` 인 `userId` 만 쓴다. `profile` 의 값은 어떤 것도 권한 판단에 쓰지 않는다. 권한 판단에 `source` 를 쓰는 곳은 SOP 도구 실행기다([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)).
- [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md#고객-식별)는 실행 입력을 직접 읽지 않고 엔진이 이 값으로 만든 principal 만 권한 판단에 쓴다. 이 값은 추적에만 싣는다([턴 맥락](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#턴-맥락)). 소유자 대조는 [SOP 도구 실행기](../CLE-SOP/CLE-SOP-TOOL.md)가 한다.

## 위젯 처리

### 부팅과 차단

- 위젯은 부팅 설정의 마지막 `identity` 를 시작 요청에만 싣는다. 메시지 · 명령 · 상태 조회 요청에는 싣지 않는다.
- 임베드 설정 조회(`GET /api/hooks/:path/embed-config`) 응답에 `data.identityRequired` 를 더한다. 모드가 `required` 일 때만 `true` 다. 없는 경로 · DB 에러 · 인증 웹훅처럼 똑같이 답하는 경우에는 `false` 다([임베드 검증](CLE-WEBCHAT-SECURITY-ORIGIN.md#임베드-검증)).
- `identityRequired` 인데 부팅 설정에 `identity` 가 없으면 위젯은 런처를 그리지 않고 `blocked` 가 된다.
- 시작 요청이 `401 WEBCHAT_IDENTITY_INVALID` 를 받아도 `blocked` 가 된다. `blocked` 는 [웹채팅 위젯 상태](CLE-WEBCHAT-WIDGET-STATE.md#가시성profile-갱신차단)의 그 상태이고 호스트 `show` 로 풀리지 않는다. 호스트는 `shutdown` 뒤 올바른 `identity` 로 다시 `boot` 한다.
- 임베드 설정은 최대 5분 캐시된다. 모드를 바꾼 직후에는 위젯이 옛 값을 볼 수 있지만 서버 검증은 새 모드를 따른다.

### 회원이 바뀔 때

위젯 세션(sessionStorage)에 시작 때 보낸 `identity.userId` 를 함께 둔다. `identity` 없이 시작했으면 `null` 이다. 부팅이나 `wc:boot` 재전송을 받으면 그 `userId`(없으면 `null`)를 세션의 값과 비교한다. iframe 주소 쿼리만으로 먼저 뜬 부팅은 `identity` 를 모르므로 비교하지 않고 뒤이은 `wc:boot` 이 정한다([재로드 복원](CLE-WEBCHAT-SESSION-RESTORE.md#재로드-복원)).

| 비교 | 처리 |
|---|---|
| 같다 | 세션을 복원하거나 진행 중인 대화를 유지한다. 새 `issuedAt` · `signature` 는 다음 시작에 쓴다 |
| 다르다 | 세션을 복원하지 않는다. 확립된 대화면 이전 실행에 best-effort `cancel` 을 보내고 SSE 를 닫은 뒤 세션을 비운다. 패널이 열려 있으면 바로 새로 시작하고 접혀 있으면 다음에 열 때 시작한다 |

- 로그아웃(`userId` 에서 `null`), 로그인(`null` 에서 `userId`), 다른 회원으로 바뀜이 모두 「다르다」다.
- 호스트는 로그아웃 · 회원 변경 때 바뀐 `identity` 로 `boot` 를 다시 보내면 된다. 페이지를 새로 그리는 호스트는 새 부팅이 같은 일을 한다. `resetSession` 은 부르지 않아도 된다.
- SPA 는 24시간이 지나기 전에 새 서명을 받아 같은 `userId` 로 `boot` 를 다시 보낸다.
- 이 규칙은 [웹채팅 SDK](CLE-WEBCHAT-SDK.md#postmessage-프로토콜)의 `wc:boot` 재전송 규칙 「같은 경로면 중복 시작하지 않는다」의 예외다. `apiBase` 가 바뀐 재부팅과 같은 자리에 둔다.

## 플랫폼 회원 확인

1단계는 `hmac` 하나만 연다. Cafe24 쇼핑몰은 쇼핑몰에 설치된 서드파티 Cafe24 앱의 서버가 로그인한 회원의 `member_id` 를 `userId` 로 서명한다. Cafe24 Front SDK 회원 JWT 는 `method: 'cafe24'` 로 이름만 예약한다. Cafe24 회원 인증 OAuth 는 대안으로만 둔다. MakeShop 용 `method` 는 두지 않는다. 판단 근거는 [「1단계는 호스트 서버 서명 하나만 연다」](#1단계는-호스트-서버-서명-하나만-연다)에, 출처와 확인 날짜는 [회원 확인 조사](../CLE-RESEARCH/CLE-RESEARCH-SOP-MEMBER.md)에 있다. 단계 구분은 [SOP 에이전트](../CLE-SOP/CLE-SOP.md)가 정한다.

## 미결 사항

- **시크릿을 둘 곳**: 인스턴스마다 둔다고 정했다. 인스턴스가 여럿인 쇼핑몰이 고객 식별 시크릿 하나를 함께 쓰게 할지는 정하지 않았다([시크릿 발급과 설치](CLE-WEBCHAT-IDENTITY-SECRET.md#시크릿을-웹채팅-인스턴스에-둔다)).
- **미래 허용 300초**: 제안값이다. 운영하며 시계 차이 실패가 보이면 다시 정한다.
- **호스트 알림**: 필수 모드 거부를 호스트가 알 수 있게 `wc:event` 에 이벤트를 더할지 정한다. 지금 이벤트 목록은 닫혀 있다.
- **`method: 'cafe24'`**: Front SDK JWT 의 만료(`exp`) · 대상(`aud`) 클레임이 있는지, JWT 의 회원 아이디가 주문 API 의 `member_id` 와 같은지, 공개 앱에 App Store 심사가 필요한지를 확인한 뒤 2단계에서 정한다([회원 확인 조사](../CLE-RESEARCH/CLE-RESEARCH-SOP-MEMBER.md)).
- **서브 워크플로우**: 안쪽 노드가 바깥 실행의 `identity` 를 이어받을지는 [워크플로우 호출 노드](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md#미결-사항)에서 정한다. 정하기 전까지는 동기 호출이어도 보이지 않는다.
- **편집기 시험 실행의 고객**: 검증된 고객이 있어야 하는 흐름을 편집기에서 시험하는 방법은 [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md#미결-사항) · [SOP 추적과 평가](../CLE-SOP/CLE-SOP-EVAL.md)와 함께 정한다.

## 구현 위치

- `codebase/backend/src/modules/triggers/triggers.service.ts` (`assertMemberSourceInWorkspace`, `settleWebChatIdentity`)
- `codebase/backend/src/modules/triggers/dto/web-chat-identity.dto.ts`
- `codebase/backend/src/modules/triggers/webchat-identity-secret.ts`
- `codebase/backend/src/modules/hooks/`: `webchat-identity.service.ts`(서명 · 사유 판정 · `source`), `hooks.service.ts`(`verifyWebChatIdentity`), `embed-config.service.ts`(`identityRequired`)
- `codebase/backend/src/nodes/core/trigger-identity.ts`(입력 `identity` 타입)
- `codebase/backend/src/modules/execution-engine/`: `expression/trigger-data.util.ts` · `expression/expression-resolver.service.ts`(`$trigger.identity`), `utils/sub-workflow-identity.ts`(서브 워크플로우 안의 `identity` 제거)
- `codebase/backend/src/modules/`: `workflows/workflows.controller.ts`(수동 실행 입력의 `identity` 제거), `executions/executions.service.ts`(재실행 입력의 `identity` 제거)
- `codebase/channel-web-chat/src/lib/`: `eia-client.ts`(시작 본문 · `isIdentityInvalidError`), `session-store.ts`(위젯 세션 `userId`), `widget-state.ts`(`blocked` 사유 · `IDENTITY_CHANGED`)
- `codebase/channel-web-chat/src/widget/`: `use-eia-session.ts`(회원 비교 · 차단), `eia-session-helpers.ts`(`checkEmbed`), `use-widget.ts`(부팅 출처), `host-bridge.ts`
- `codebase/packages/web-chat-sdk/src/types.ts`(`BootIdentity`)

## 요구사항

- REQ-WCIDENT-001 WHEN 웹채팅 인스턴스의 고객 식별 검증 모드를 저장하면 THE SYSTEM SHALL `config.interaction.identity.mode` 에 `off` · `optional` · `required` 가운데 하나를 두고 값이 없으면 `off` 로 본다.
- REQ-WCIDENT-002 IF 고객 식별 시크릿이 없는 인스턴스의 모드를 `optional` 이나 `required` 로 바꾸려 하면 THE SYSTEM SHALL `400 VALIDATION_ERROR` 로 거부한다.
- REQ-WCIDENT-003 WHEN `POST /api/triggers/:id/identity/rotate-secret` 요청이 오면 THE SYSTEM SHALL 워크스페이스 관리자의 요청만 받아 고객 식별 시크릿이 없으면 발급하고 있으면 교체한다.
- REQ-WCIDENT-004 WHEN 고객 식별 시크릿을 발급하거나 교체하면 THE SYSTEM SHALL `wci_` 와 32바이트 난수의 hex 64자로 값을 만들어 시크릿 저장소에 트리거 범위로 두고 평문은 그 응답의 `data.secret` 에만 싣는다.
- REQ-WCIDENT-005 WHEN 응답이나 화면에 고객 식별 시크릿을 보이면 THE SYSTEM SHALL `***<끝 4자>` 만 보이고 평문을 다시 보는 경로를 두지 않는다.
- REQ-WCIDENT-006 WHEN 고객 식별 시크릿을 교체하면 THE SYSTEM SHALL 직전 시크릿을 24시간 동안 검증에 함께 쓰고 그 뒤에는 쓰지 않는다.
- REQ-WCIDENT-007 WHEN 시크릿 교체 요청의 `revokePrevious` 가 `true` 면 THE SYSTEM SHALL 직전 시크릿을 유예 없이 바로 지운다.
- REQ-WCIDENT-008 WHEN 유예 중에 다시 시크릿을 교체하면 THE SYSTEM SHALL 그때의 현재 시크릿을 직전 시크릿으로 두고 유예를 다시 시작하며 그 전 직전 시크릿은 바로 지운다.
- REQ-WCIDENT-009 WHEN 고객 식별 시크릿을 발급하거나 교체하면 THE SYSTEM SHALL 트리거 설정 잠금 안에서 쓰고 평문을 뺀 감사 로그 `trigger.identity_secret_rotated` 를 남긴다.
- REQ-WCIDENT-010 WHEN 트리거 수정 요청이 `interaction` 을 바꾸면 THE SYSTEM SHALL 서버가 쓰는 고객 식별 시크릿 상태 필드를 그대로 두고 요청 본문의 같은 필드는 받지 않는다.
- REQ-WCIDENT-011 WHEN 웹채팅 트리거를 지우면 THE SYSTEM SHALL 그 트리거의 고객 식별 시크릿을 시크릿 저장소에서 함께 지운다.
- REQ-WCIDENT-012 WHEN 콘솔이 발급하거나 교체한 고객 식별 시크릿의 평문을 보이면 THE SYSTEM SHALL 복사 버튼과 함께 한 번만 보이고 30초 뒤 가린다.
- REQ-WCIDENT-013 WHEN 웹채팅 인스턴스에 시작 요청이 오면 THE SYSTEM SHALL 공개 웹훅 시작 한도를 검증보다 먼저 적용해 검증에 실패하는 요청도 한도에 센다.
- REQ-WCIDENT-014 WHEN 모드가 `off` 인 인스턴스에 시작 요청이 오면 THE SYSTEM SHALL 서명을 보지 않고 입력 `identity` 를 사유 `disabled` 인 미검증 값으로 채운다.
- REQ-WCIDENT-015 IF 모드가 `off` 가 아니고 `body.identity` 가 없거나 서명 규격의 형식과 다르면 THE SYSTEM SHALL 서명을 계산하지 않고 사유 `missing` 이나 `malformed` 로 검증에 실패한다.
- REQ-WCIDENT-016 WHEN 형식에 맞는 `identity` 를 검증하면 THE SYSTEM SHALL `v1.{userId}.{issuedAt}` 의 HMAC-SHA256 을 현재 시크릿과 유예 중인 직전 시크릿으로 계산해 상수 시간으로 비교하고 하나도 맞지 않으면 사유 `bad_signature` 로 실패한다.
- REQ-WCIDENT-017 IF 검증할 때 고객 식별 시크릿을 읽지 못하면 THE SYSTEM SHALL 사유 `secret_unavailable` 로 검증에 실패하고 `error` 로그를 남긴다.
- REQ-WCIDENT-018 IF 서명이 맞고 `issuedAt` 이 서버 시각보다 86,400초 넘게 지났으면 THE SYSTEM SHALL 사유 `expired` 로 검증에 실패한다.
- REQ-WCIDENT-019 IF 서명이 맞고 `issuedAt` 이 서버 시각보다 300초 넘게 앞서면 THE SYSTEM SHALL 사유 `future` 로 검증에 실패한다.
- REQ-WCIDENT-020 WHEN 검증에 성공하면 THE SYSTEM SHALL 입력 `identity` 를 `{ userId, verified: true, method: 'hmac', source }` 로 채운다.
- REQ-WCIDENT-021 IF 모드가 `optional` 이고 검증에 실패하면 THE SYSTEM SHALL 실행을 시작하고 입력 `identity` 를 `{ userId: null, verified: false, method: null, source: null, reason }` 으로 채운다.
- REQ-WCIDENT-022 IF 모드가 `required` 이고 검증에 실패하면 THE SYSTEM SHALL 실행을 만들지 않고 `401 WEBCHAT_IDENTITY_INVALID` 와 `details.reason` 으로 응답한다.
- REQ-WCIDENT-023 WHEN 웹채팅 시작 요청을 실행 입력으로 저장하면 THE SYSTEM SHALL 모드와 검증 결과에 상관없이 `body.identity` 를 지운 뒤 저장한다.
- REQ-WCIDENT-024 WHEN 검증에 실패하면 THE SYSTEM SHALL 트리거 ID 와 사유를 로그로 남기고 서명 값 · 시크릿 · `userId` 는 남기지 않는다.
- REQ-WCIDENT-025 WHEN 실행 입력을 만들면 THE SYSTEM SHALL 최상위 `identity` 를 웹채팅 시작 검증의 결과로만 채우고 요청 페이로드 · `profile` · 재실행을 비롯한 다른 실행 생성 경로의 값으로 채우지 않는다.
- REQ-WCIDENT-026 WHEN 시작한 실행의 턴이나 새로고침 복원이 이어지면 THE SYSTEM SHALL 서명을 다시 검증하지 않고 시작 때의 `identity` 를 실행이 끝날 때까지 유지한다.
- REQ-WCIDENT-027 WHEN 하류가 고객 본인만 할 수 있는 조회 · 변경을 허락할지 판단하면 THE SYSTEM SHALL `identity.verified` 가 `true` 인 `identity.userId` 만 쓰고 `profile` 값은 쓰지 않는다.
- REQ-WCIDENT-028 WHEN 위젯이 대화를 시작하면 THE SYSTEM SHALL 부팅 설정의 마지막 `identity` 를 시작 요청 본문에 `profile` 과 함께 싣고 다른 요청에는 싣지 않는다.
- REQ-WCIDENT-029 WHEN 위젯이 실행을 시작하면 THE SYSTEM SHALL 보낸 `identity.userId` 를 위젯 세션에 함께 두고 `identity` 가 없었으면 `null` 을 둔다.
- REQ-WCIDENT-030 IF 부팅이나 `wc:boot` 재전송의 `userId` 가 위젯 세션의 값과 다르면 THE SYSTEM SHALL 세션을 복원하지 않고 확립된 대화면 이전 실행에 best-effort `cancel` 을 보낸 뒤 세션을 비운다.
- REQ-WCIDENT-031 WHEN 같은 `userId` 로 `wc:boot` 을 다시 받으면 THE SYSTEM SHALL 진행 중인 대화를 유지하고 새 `issuedAt` · `signature` 를 다음 시작에 쓴다.
- REQ-WCIDENT-032 WHEN 임베드 설정 조회에 응답하면 THE SYSTEM SHALL 모드가 `required` 인 인스턴스에만 `data.identityRequired: true` 를 싣고 그 밖의 응답에는 `false` 를 싣는다.
- REQ-WCIDENT-033 IF `identityRequired` 가 `true` 인데 부팅 설정에 `identity` 가 없으면 THE SYSTEM SHALL 런처를 그리지 않고 위젯을 `blocked` 로 둔다.
- REQ-WCIDENT-034 IF 시작 요청이 `401 WEBCHAT_IDENTITY_INVALID` 를 받으면 THE SYSTEM SHALL 위젯을 `blocked` 로 바꾼다.
- REQ-WCIDENT-035 IF 트리거 생성 · 수정 요청의 `interaction.identity.memberSource` 가 같은 워크스페이스의 조직 Cafe24 통합을 가리키지 않으면 THE SYSTEM SHALL 모드와 상관없이 `400 VALIDATION_ERROR` 로 거부한다.
- REQ-WCIDENT-036 WHEN 검증에 성공하면 THE SYSTEM SHALL 인스턴스의 `memberSource` 통합에서 읽은 Cafe24 쇼핑몰 ID 로 `identity.source` 를 `{ service: 'cafe24', mallId }` 로 채우고 출처가 없거나 통합을 읽지 못하면 `null` 로 두며 검증 결과는 바꾸지 않는다.

## 하위 문서

- [웹채팅 고객 식별 — secret 발급과 설치](CLE-WEBCHAT-IDENTITY-SECRET.md) 고객 식별 시크릿의 형식 · 보관 · 교체와 유예, 기존 장치에서 가져온 것, 콘솔 화면(회원 ID 출처 고르기 포함), 호스트 서버 예시 코드와 설치 안내. 요구사항: REQ-WCIDENT-003 ~ REQ-WCIDENT-012.

## Rationale

### 서명은 회원 ID 와 발급 시각만 덮는다

결정일: 2026-12-03

권한 판단에 필요한 값은 회원 ID 하나다. 발급 시각은 서명이 새었을 때 쓸 수 있는 기간을 줄인다. 어느 언어든 표준 라이브러리 몇 줄로 만들 수 있어 호스트의 설치 부담이 작다.

기각한 대안:

- `profile` 전체에 서명: 호스트와 서버가 JSON 을 똑같이 직렬화해야 한다. 키 순서나 숫자 표기 하나만 달라도 실패한다. `profile` 은 표시용이라 서명할 이유도 적다.
- JWT: 필요한 값이 둘뿐인데 호스트가 라이브러리와 알고리즘 · 만료 설정을 맞게 골라야 한다. 잘못 고르기 쉬운 선택지(`alg`)도 생긴다.
- 발급 시각 없는 서명: 한 번 샌 서명을 기한 없이 쓸 수 있다.
- 한 번만 쓰는 nonce: 같은 부팅 설정으로 새 대화를 시작하는 경로가 깨진다. 서버가 쓴 nonce 를 기억해야 한다.

### 허용 시간은 24시간이다

결정일: 2026-12-03

위젯은 패널을 열 때 대화를 시작한다. 페이지를 그리고 한참 뒤에 채팅을 여는 방문자가 많다. 5분이나 1시간 같은 짧은 창은 이런 정상 사용을 실패로 만들어 기각했다. 24시간 안에서는 샌 서명을 다시 쓸 수 있다. 서명은 그 회원이 보는 페이지에만 실리므로 새려면 호스트 페이지나 회원 브라우저가 이미 뚫려 있어야 한다. 미래 300초 허용은 두 서버의 시계 차이를 감안한 값이다.

### 1단계는 호스트 서버 서명 하나만 연다

결정일: 2026-12-04

첫 적용 대상은 Cafe24 쇼핑몰 CS 다([SOP 에이전트](../CLE-SOP/CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)). 서버 코드를 돌릴 수 있는 사이트는 HMAC 서명 하나로 1단계를 열 수 있고 검증 규칙도 단순하다.

Cafe24 호스팅 쇼핑몰은 상점주가 서버 코드를 돌릴 수 없어 2026-12-03 에는 2단계 후보로 미뤘다. 2026-12-04 에 쇼핑몰에 설치된 서드파티 Cafe24 앱의 서버가 회원의 `member_id` 로 서명하는 경우를 1단계에 더했다. 서명 규격 · 시크릿 · 검증은 같다. clemvion 은 Cafe24 앱을 만들지 않는다.

기각한 대안:

- Cafe24 Front SDK 회원 JWT(`method: 'cafe24'`): clemvion 공개 앱이 새로 있어야 하고 확인하지 못한 점이 셋 남았다. 값만 예약한다.
- Cafe24 회원 인증 OAuth: 고객이 팝업에서 동의해야 해서 패널을 열자마자 대화하는 흐름이 끊긴다.

MakeShop 은 서버가 검증할 수 있는 회원 식별 경로를 찾지 못해 예약 값도 두지 않는다.

### 회원 ID 출처는 트리거 설정에 둔다

결정일: 2026-12-04

서명한 `userId` 가 어느 쇼핑몰의 회원 ID 인지는 위젯을 설치한 쪽이 안다. 그래서 출처를 웹채팅 인스턴스 설정에 둔다([회원 ID 출처](#회원-id-출처)). SOP 노드는 통합 ID 가 아닌 쇼핑몰 ID 로 대조한다([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)). 회원 ID 체계는 쇼핑몰마다 정해지기 때문이다.

기각한 대안은 출처 없이 SOP 노드가 자기 Cafe24 통합을 믿는 안이다. 다른 쇼핑몰에 설치한 위젯이 서명한 회원 ID 가 이 쇼핑몰의 `member_id` 로 쓰여 남의 주문이 열린다.

### 회원 ID 출처는 조직 통합만 받는다

결정일: 2026-12-04

트리거는 워크스페이스 자원이다. 개인 통합 사용 판정은 워크플로우 작성자 · 저장자 · 통합 소유자를 기준으로 노드 참조에만 정의돼 있다([개인 통합 사용 판정](../CLE-INT/CLE-INT-MANAGE-USE.md)). 판정을 부르는 곳을 늘리지 않으려고 조직 통합만 받는다.

기각한 대안은 트리거 저장에도 개인 통합 사용 판정을 부르는 안이다. 판정을 부르는 곳이 늘고 통합 소유자가 떠나면 출처가 조용히 사라지는 경로가 생긴다.

### 검증은 시작 때 한 번 하고 실행에 묶는다

결정일: 2026-12-03

이후 턴은 실행 단위 토큰으로 오고 그 토큰은 시작 응답으로만 받는다. 토큰이 이미 실행에 묶여 있어 턴마다 서명을 다시 확인해도 막는 공격이 늘지 않는다. 턴마다 서명하면 호스트가 대화 중에도 새 서명을 계속 넘겨야 한다. 익명으로 시작한 실행을 대화 중에 검증된 고객으로 바꾸는 방법도 기각했다. 시작 뒤에는 실행 입력을 바꾸는 표면이 없고 앞서 한 소유권 판단을 다시 봐야 한다.

### 회원이 바뀌면 위젯이 세션을 버린다

결정일: 2026-12-03

위젯 세션은 탭이 살아 있는 동안 sessionStorage 에 남는다. 같은 탭에서 로그아웃하거나 다른 회원으로 로그인해도 이전 회원의 대화가 복원될 수 있다. 위젯은 시작 때 보낸 `userId` 를 세션에 두고 `wc:boot` 때 비교해 다르면 버린다. 주소 쿼리만으로 먼저 뜬 부팅은 회원을 모르므로 비교하지 않는다.

기각한 대안은 호스트가 로그아웃 때 `resetSession` 을 부르게 하는 방법이다. `resetSession` 은 `wc:command` 전용이라 설치 스크립트 호스트는 부를 수 없다. 부를 수 있는 호스트도 빠뜨리기 쉽고 빠뜨리면 다른 회원의 대화가 보인다.

### 실패 횟수 한도를 따로 두지 않는다

결정일: 2026-12-03

HMAC-SHA256 서명은 추측으로 맞힐 수 없다. 한도는 서버 비용을 지키는 장치다. 공개 웹훅 시작 한도는 처리기보다 먼저 돌아 실패한 시도도 센다. 그 한도(IP 당 분당 10)는 채팅 채널 서명 실패 한도(분당 20)보다 이미 좁다. 따로 세는 카운터는 같은 요청을 두 번 셀 뿐이라 기각했다.

### 필수 모드 거부는 전용 코드와 사유로 답한다

결정일: 2026-12-03

웹훅 인증은 모든 실패를 `401 AUTH_FAILED` 하나로 답한다. 위젯은 `WEBCHAT_IDENTITY_INVALID` 로 차단할 실패와 다른 시작 실패를 가른다. 필수 모드에서는 실행이 남지 않아 호스트 개발자가 원인을 볼 곳이 응답뿐이다. 사유는 형식 · 서명 · 시각 가운데 무엇이 틀렸는지만 알리고 시크릿은 드러내지 않는다. `AUTH_FAILED` 를 그대로 쓰는 안은 위젯이 다른 401 과 구분하지 못해 기각했다.

### 재실행은 고객 식별을 옮기지 않는다

결정일: 2026-12-18

재실행은 서명을 다시 받지 않는다. 옮기면 허용 시간이 지난 고객으로 소유자 도구를 부를 수 있다. 근거와 기각한 대안(서명 시각으로 다시 확인 · 그대로 복사)은 [재실행 — 정책](../CLE-EXEC/CLE-EXEC-RERUN-POLICY.md#재실행은-원본의-고객-식별을-옮기지-않는다)에 있다.

### 임베드 설정에 필수 여부를 싣는다

결정일: 2026-12-03

필수 모드에서 비회원이 런처를 누른 뒤에야 차단되면 누른 런처가 바로 사라진다. 부팅 때 필수 여부를 알면 런처를 처음부터 그리지 않는다. 더 드러나는 정보는 인스턴스가 회원 전용인지 하나다. `false` 는 없는 경로에도 오므로 `false` 만으로는 경로가 있는지 알 수 없다. 시작할 때만 판단하는 안은 이 화면 문제 때문에 기각했다.
