---
id: "CLE-WEBCHAT-IDENTITY-SECRET"
title: "웹채팅 고객 식별 — 고객 식별 시크릿 발급과 설치"
type: "design"
version: 4
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-WEBCHAT-IDENTITY"
ancestors: ["CLE-VISION", "CLE-IX", "CLE-WEBCHAT", "CLE-WEBCHAT-IDENTITY"]
area: "CLE-WEBCHAT"
content_hash: "5a5d251fd42127b57267cd7824579d6f1f5af2b3ba4f71840e2ce66339f78955"
read_as: "approved_fallback"
task: "CLE-T-NM50EW"
source_paths: []
mirror_sha256: "6f555a12d77ecc6234e5553f0a91486f67c338fea4def98ea4238d872663fd7f"
etag: "sha256-0c6d450d0780065038489380e3e21bf320fafd286be4a52f9e0be2c05ef55739"
---
> 구현 상태: 구현됨 · 상위: [웹채팅 고객 식별](CLE-WEBCHAT-IDENTITY.md)

## 개요

이 문서는 [웹채팅 고객 식별](CLE-WEBCHAT-IDENTITY.md)의 하위 문서로 고객 식별 시크릿의 발급 · 보관 · 교체, 콘솔 화면(회원 ID 출처 고르기 포함), 호스트 서버 예시 코드와 설치 안내를 정한다. 서명 규격 · 검증 · 회원 ID 출처의 뜻 · 트리거 출력은 부모 문서가 정한다.

## 고객 식별 시크릿

웹채팅 인스턴스(트리거) 하나에 고객 식별 시크릿 하나를 둔다. 서버가 만들고 클라이언트는 값을 정하지 않는다.

- 형식은 `wci_` 뒤에 32바이트 난수의 hex 64자다. 접두로 다른 시크릿(인증 설정 HMAC 의 `whs_`, EIA 알림 서명의 `wsk_`)과 구분한다.
- 값은 [시크릿 저장소](../CLE-INT/CLE-INT-SECRET.md)에 트리거 범위로 암호화해 둔다. 현재 시크릿의 참조는 `secret://triggers/{triggerId}/identity-signing` 이고 교체 유예 중인 직전 시크릿의 참조는 `secret://triggers/{triggerId}/identity-signing.v2` 다. 두 참조는 트리거 `config` 에 저장하지 않고 트리거 id 로 다시 만든다.
- 이 기능이 쓰는 저장소 밖 저장 위치는 트리거 `config.interaction.identity` 하나다. 키는 아래 표와 같다. 시크릿을 발급하기 전에는 `mode` · `memberSource` 만 있다.

| 키 | 쓰는 쪽 | 값 |
|---|---|---|
| `mode` | 요청 | `off` · `optional` · `required`. 뜻은 [고객 식별 검증 설정](CLE-WEBCHAT-IDENTITY.md#고객-식별-검증-설정)에 있다 |
| `memberSource` | 요청 | `{ service: 'cafe24', integrationId }` 또는 없음. 같은 워크스페이스의 조직 Cafe24 통합만 받는다. 뜻과 저장 검증은 [회원 ID 출처](CLE-WEBCHAT-IDENTITY.md#회원-id-출처)에 있다 |
| `maskedSecret` | 서버 | `***<끝 4자>` |
| `issuedAt` | 서버 | 현재 시크릿을 발급하거나 교체한 시각(ISO 8601). 이 키가 있으면 현재 시크릿이 있다 |
| `previousExpiresAt` | 서버 | 직전 시크릿의 유예 끝 시각. 유예가 없으면 `null` |

- 서버 키는 요청 본문으로 받지 않는다. 트리거 수정 요청의 `identity` 안에서는 `mode` · `memberSource` 만 받고 나머지 키는 400 으로 거부한다. `interaction` 을 바꾸는 수정 요청에 `identity` 가 없으면 저장된 값이 그대로 남는다. `identity` 객체에 없는 키(`mode` · `memberSource`)는 저장된 값이 그대로 남고 `memberSource: null` 이면 출처를 지운다. `{ mode }` 만 보내는 클라이언트가 출처를 지우지 않게 하려는 것이다. `identity: null` 은 `400 VALIDATION_ERROR` 로 거부하고 검증을 끌 때는 `{ mode: 'off' }` 를 보낸다. 본문 규칙은 [트리거 관리 API — PATCH 본문 계약](../CLE-TRIG/CLE-TRIG-MANAGE-API.md#patch-본문-계약)에 있다.
- 회원 ID 출처로 고른 통합을 지우거나 개인 통합으로 바꾸는 것은 막지 않는다. 그 참조는 통합 사용처(`GET /api/integrations/:id/usages`)에 넣지 않는다. 그 뒤 시작한 대화는 검증에 성공해도 회원 ID 출처(`source`)가 `null` 이다([트리거 출력 `identity`](CLE-WEBCHAT-IDENTITY.md#트리거-출력-identity)). SOP 도구 실행기는 그 대화의 Cafe24 소유자 도구 호출을 출처 대조에서 막는다(fail closed, [회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)). 출처 통합을 지웠으면 편집기의 그래프 경고 `sop_agent:member-source-mismatch` 로도 볼 수 있다([SOP 에이전트 노드 — 설정과 포트](../CLE-NODE-AI/CLE-NODE-SOP-CONFIG.md#그래프-경고)).
- 트리거 조회 응답의 `config.interaction.identity` 에는 위 다섯 키만 실린다. 평문과 참조는 어느 조회 응답에도 싣지 않는다.
- 평문은 발급 · 교체 응답의 `data.secret` 에만 한 번 싣는다. 그 밖의 응답과 화면에는 `***<끝 4자>` 만 보인다. 평문을 다시 보는 기능은 두지 않는다. 잃어버리면 교체한다.
- 발급 · 교체는 워크스페이스 관리자만 한다. [감사 로그](../CLE-OBS/CLE-OBS-AUDIT.md)에 `trigger.identity_secret_rotated` 를 남기고 평문은 남기지 않는다.
- 쓰기는 [트리거 설정 잠금](../CLE-TRIG/CLE-TRIG-MANAGE-WRITE.md#동시-쓰기-직렬화) 안에서 한다.
- 모드를 「끔」으로 바꿔도 시크릿은 남는다. 트리거를 지우거나 `interaction: null` 로 인터랙션 설정을 지우면 두 참조의 값을 함께 지운다.

### API

`POST /api/triggers/:id/identity/rotate-secret` 하나로 발급과 교체를 한다. 시크릿이 없으면 발급하고 있으면 교체한다.

| 항목 | 값 |
|---|---|
| 본문 | `{ revokePrevious?: boolean }`. 발급일 때는 무시한다 |
| 응답 | `{ data: { secret, maskedSecret, issuedAt, previousExpiresAt } }`. 성공 상태는 첫 발급과 교체 모두 `200` 이다. `secret` 은 새 평문이다. 나머지 셋은 교체 뒤 `config.interaction.identity` 의 같은 이름 키와 값이 같다 |
| 권한 | 워크스페이스 관리자 |
| 감사 | `trigger.identity_secret_rotated`. `details.firstIssue` 는 첫 발급이면 `true` 다. `details.revokePrevious` 는 직전 시크릿을 바로 지웠는지다 |
| 거부 | 웹채팅 인스턴스가 아닌 트리거면 `400 VALIDATION_ERROR`. 없는 트리거면 `404 RESOURCE_NOT_FOUND` |

### 시크릿 교체와 유예

교체하면 새 시크릿이 현재 시크릿이 된다. 직전 시크릿은 24시간 동안 검증에 함께 쓴다. 호스트가 서버 환경 변수를 바꿔 배포하는 동안 회원 서명이 끊기지 않게 하려는 것이다. 저장소에서는 현재 값을 `.v2` 참조로 옮긴 뒤 기본 참조에 새 값을 쓴다.

```mermaid
stateDiagram-v2
  [*] --> 현재만: 발급
  현재만 --> 유예중: 교체
  유예중 --> 현재만: 24시간 지남
  유예중 --> 유예중: 다시 교체
  유예중 --> 현재만: 교체 + revokePrevious
  현재만 --> 현재만: 교체 + revokePrevious
```

- 시크릿이 샌 것 같으면 `revokePrevious: true` 로 교체한다. 직전 시크릿을 바로 지우므로 그 시크릿으로 만든 서명은 곧바로 실패한다.
- 유예 중에 다시 교체하면 그때의 현재 시크릿이 직전 시크릿이 되고 유예가 다시 시작된다. 그 전의 직전 시크릿은 바로 지운다. 그래서 검증에 쓰는 시크릿은 늘 둘 이하다.
- 유예가 끝난 직전 시크릿은 검증에 쓰지 않는다. 저장소의 값은 다음 교체 · 트리거 삭제 · 정리 작업에서 지운다.

### 기존 장치에서 가져온 것

| 항목 | 가져온 것 | 다른 점 |
|---|---|---|
| 서명 계산 · 비교 | [웹훅 인증](../CLE-TRIG/CLE-TRIG-WEBHOOK-AUTH.md#인증) `hmac` 의 HMAC-SHA256 hex 와 `timingSafeEqual` | 서명 원본이 요청 본문이 아니라 `v1.{userId}.{issuedAt}` 다. 서명은 헤더가 아니라 본문 `identity` 로 온다 |
| 발급 · 평문 노출 | [외부 호출 인증 설정](../CLE-TRIG/CLE-TRIG-AUTHCFG.md)의 서버 생성 값, 한 번만 보이는 평문, `***<끝 4자>` 마스킹, [30초 자동 숨김](../CLE-TRIG/CLE-TRIG-AUTHCFG-REVEAL.md#평문-보기-흐름) | 워크스페이스 자원이 아니라 인스턴스 범위다. 평문 보기가 없다 |
| 암호화 보관 | [시크릿 저장소](../CLE-INT/CLE-INT-SECRET.md) | 없음 |
| 교체 | [EIA 알림 웹훅 — 시크릿 교체](../CLE-IX/CLE-EIA-NOTIFY-SECRET.md#시크릿-교체)의 24시간 유예, 트리거 설정 잠금, `<하위 자원>/rotate-secret` 경로 모양 | [인증 설정 재생성](../CLE-TRIG/CLE-TRIG-AUTHCFG-EDIT.md#재생성)은 옛 값을 바로 버린다. 여기는 유예가 기본이고 바로 폐기를 고를 수 있다 |
| 실패 응답 | 없음 | 웹훅 인증은 늘 `401 AUTH_FAILED` 다. 여기는 모드에 따라 익명 시작이나 `401 WEBCHAT_IDENTITY_INVALID` 다 |

## 콘솔 화면

[웹채팅 운영 콘솔](CLE-WEBCHAT-CONSOLE.md)의 인스턴스 편집 화면에 「고객 식별 검증」 영역을 둔다.

- **모드**: 끔 · 선택 · 필수를 설명과 함께 고른다. 시크릿이 없으면 선택 · 필수는 꺼져 있고 「시크릿을 먼저 발급하세요」를 보인다. 편집자 이상이 바꾼다.
- **회원 ID 출처**: 서명한 `userId` 가 어느 쇼핑몰의 회원 ID 인지 고른다. 목록은 이 워크스페이스의 조직 Cafe24 통합(공개 범위 `organization`)이고 개인 통합은 목록에 없다. 「없음」도 고를 수 있고 `memberSource: null` 로 저장한다. 모드와 상관없이 고를 수 있다. 모드와 같은 경로(`PATCH /api/triggers/:id` 의 `interaction.identity`)로 함께 저장하고 편집자 이상이 바꾼다. 뜻과 저장 검증은 [회원 ID 출처](CLE-WEBCHAT-IDENTITY.md#회원-id-출처)에 있다.
- **시크릿 상태**: 없음, 또는 `***<끝 4자>` 와 발급 시각을 보인다. 유예 중이면 「이전 시크릿도 <시각>까지 받습니다」를 더한다.
- **발급 · 교체 버튼**: 관리자에게만 보인다. 교체는 확인 창을 거친다. 확인 창에는 「이전 시크릿을 바로 폐기」 선택지가 있다. 유예 중이면 그 전 시크릿이 바로 지워진다는 안내를 더한다.
- **평문 창**: 발급 · 교체 직후 한 번만 보인다. 복사 버튼이 있고 30초 뒤 가린다. 창을 닫으면 다시 볼 수 없다고 알린다.
- **설치 안내**: 아래 예시 코드와 `identity` 를 넣은 설치 스크립트를 보인다. 뷰어도 볼 수 있고 시크릿 평문은 넣지 않는다.
- **라이브 미리보기**: 콘솔은 서명을 만들지 않는다. 필수 모드면 미리보기 자리에 「필수 모드에서는 미리보기를 시작할 수 없습니다. 선택 모드로 시험하세요」를 보인다.

## 호스트 서버 예시

서명은 호스트 서버에서 만든다. 시크릿을 브라우저로 보내면 누구나 서명을 만들 수 있다.

```js
// Node.js
const crypto = require('node:crypto');
const issuedAt = Math.floor(Date.now() / 1000);
const signature = crypto
  .createHmac('sha256', process.env.CLEMVION_WEBCHAT_SECRET)
  .update(`v1.${userId}.${issuedAt}`)
  .digest('hex');
```

```python
# Python
import hashlib, hmac, os, time
issued_at = int(time.time())
signature = hmac.new(os.environ["CLEMVION_WEBCHAT_SECRET"].encode(),
                     f"v1.{user_id}.{issued_at}".encode(), hashlib.sha256).hexdigest()
```

```php
// PHP
$issuedAt = time();
$signature = hash_hmac('sha256', "v1.{$userId}.{$issuedAt}", getenv('CLEMVION_WEBCHAT_SECRET'));
```

호스트 페이지는 세 값을 부팅 설정에 넣는다. 형식은 [웹채팅 SDK](CLE-WEBCHAT-SDK.md#부팅-설정-스키마)의 `BootConfig` 에 있다.

```js
ClemvionChat('boot', {
  apiBase: 'https://<api-base>',
  triggerEndpointPath: 'a1b2c3-...',
  identity: { userId: '10293', issuedAt: 1764720000, signature: '<호스트 서버가 만든 값>' }, // 로그인하지 않았으면 넣지 않는다
  profile: { name: '홍길동' },  // 서명하지 않는 표시용 값
});
```

## 설치 안내

1. 콘솔 인스턴스 화면에서 시크릿을 발급한다. 평문은 이때 한 번만 보인다.
2. 시크릿을 호스트 서버의 환경 변수(예: `CLEMVION_WEBCHAT_SECRET`)에 둔다. 브라우저 코드 · 저장소 · 설치 스크립트에는 넣지 않는다.
3. 로그인한 회원이 보는 페이지를 그릴 때 서명을 만들어 부팅 설정에 넣는다. SPA 는 서명을 돌려주는 호스트 API 를 두고 24시간이 지나기 전에 새 서명을 받아 `boot` 를 다시 보낸다.
4. 로그아웃하거나 회원이 바뀌면 바뀐 `identity` 로 `boot` 를 다시 보낸다. 로그아웃이면 `identity` 를 빼고 보낸다. 위젯이 이전 회원의 대화를 버린다([회원이 바뀔 때](CLE-WEBCHAT-IDENTITY.md#회원이-바뀔-때)).
5. 모드를 먼저 「선택」으로 켠다. 실행 기록에서 `identity.verified` 가 `true` 인지 확인한 뒤 회원만 쓰는 서비스면 「필수」로 바꾼다.
6. 시크릿을 바꿀 때는 교체한 뒤 24시간 안에 호스트 서버의 값을 바꾼다. 시크릿이 샌 경우에는 「이전 시크릿을 바로 폐기」를 고른다.

### Cafe24 쇼핑몰

Cafe24 쇼핑몰은 상점주가 서버 코드를 돌릴 수 없다. 그래서 그 쇼핑몰에 설치된 서드파티 Cafe24 앱의 서버가 호스트 서버 자리에서 서명한다. clemvion 은 Cafe24 앱을 만들지 않는다.

- 운영자는 1 에서 받은 시크릿을 서드파티 앱 개발사에 넘긴다. 시크릿은 앱 서버에만 둔다. 브라우저 코드와 쇼핑몰 테마에는 넣지 않는다([호스트 서버 예시](#호스트-서버-예시)).
- 앱 서버는 로그인한 회원의 Cafe24 `member_id` 를 `userId` 로 서명한다. 서명 규격과 예시 코드는 위와 같다.
- 콘솔의 「회원 ID 출처」에서 그 쇼핑몰의 조직 Cafe24 통합을 고른다. 개인 통합은 고를 수 없다. 고르지 않으면 SOP 에이전트가 이 위젯 고객의 Cafe24 주문을 다루지 못한다([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)).

## 구현 위치

- `codebase/backend/src/modules/triggers/webchat-identity-secret.ts` (시크릿 생성 · 마스킹 · 참조 · 교체 판정 · PATCH 병합 순수 함수)
- `codebase/backend/src/modules/triggers/webchat-identity-secret.service.ts` (`WebChatIdentitySecretService`. 잠금 안 발급 · 교체 `rotate`, `interaction: null` 해제 뒤 정리 `deleteAfterUnset`)
- `codebase/backend/src/modules/triggers/triggers.service.ts` (`rotateIdentitySecret` 감사 기록 · 오류 변환)
- `codebase/backend/src/modules/triggers/triggers.controller.ts` (`POST /api/triggers/:id/identity/rotate-secret`)
- `codebase/backend/src/modules/triggers/dto/web-chat-identity.dto.ts` (요청 DTO `WebChatIdentityRotateSecretRequestDto`)
- `codebase/backend/src/modules/triggers/dto/responses/trigger-secret-issue-response.dto.ts` (응답 DTO `WebChatIdentityRotateSecretDto`)
- `codebase/backend/src/modules/audit-logs/audit-action.const.ts` (`trigger.identity_secret_rotated`)
- `codebase/backend/test/webchat-identity-secret.e2e-spec.ts` (발급 · 교체 · 유예 · 권한 · 해제 뒤 정리 · 트리거 삭제. 상세 · 목록 · PATCH 응답에 평문과 시크릿 참조가 없음)
- `codebase/frontend/src/components/web-chat/identity-verification-card.tsx` (「고객 식별 검증」 영역. 모드 · 회원 ID 출처 저장, 시크릿 상태, 발급 · 교체 버튼, 평문 30초 가림)
- `codebase/frontend/src/components/web-chat/identity-secret-rotate-dialog.tsx` (교체 확인 창. 「이전 시크릿을 바로 폐기」 선택지)
- `codebase/frontend/src/components/web-chat/identity-secret-plaintext-dialog.tsx` (평문 창)
- `codebase/frontend/src/components/web-chat/identity-install-guide.tsx` · `identity-examples.ts` (설치 안내, 호스트 서버 예시, `identity` 를 넣은 설치 스크립트)
- `codebase/frontend/src/components/web-chat/use-web-chat-identity.ts` (식별 PATCH 본문, 발급 · 교체 호출, 조직 Cafe24 통합 목록)
- `codebase/frontend/src/components/web-chat/live-preview.tsx` (필수 모드면 미리보기 대신 안내)
- `codebase/frontend/e2e/web-chat/console.spec.ts` (발급 → 평문 → 30초 뒤 가림, 모드 · 출처 저장 본문)

## Rationale

### 시크릿을 웹채팅 인스턴스에 둔다

결정일: 2026-12-03

고객 식별 시크릿은 트리거마다 서버가 만들어 시크릿 저장소에 둔다. 웹채팅 트리거는 인증 설정을 연결하지 않는 공개 웹훅이어야 한다([웹채팅 인증과 세션](CLE-WEBCHAT-SESSION.md#공개-웹훅)). 인증 설정을 연결하면 시작 요청마다 헤더 서명이 있어야 해서 브라우저에서 시작할 수 없다. 인스턴스마다 시크릿을 두면 하나가 새도 그 인스턴스만 영향을 받는다.

기각한 대안은 인증 설정에 고객 식별 종류를 더해 여러 인스턴스가 함께 쓰게 하는 방법이다. 인스턴스가 많은 워크스페이스는 편하지만 새면 영향 범위가 넓다. 인증 설정의 연결 · 사용 내역 · 재생성 규칙도 웹채팅에 맞게 다시 정해야 한다. 함께 쓰는 방법이 필요한지는 부모 문서 [미결 사항](CLE-WEBCHAT-IDENTITY.md#미결-사항)에 남겼다.

### 교체는 유예가 기본이고 바로 폐기를 고를 수 있다

결정일: 2026-12-03

호스트는 시크릿을 바꾸려면 서버 설정을 고치고 배포해야 한다. 그동안 옛 시크릿의 서명을 받지 않으면 회원 전체가 검증에 실패한다. 필수 모드면 위젯이 모두 차단된다. 그래서 EIA 알림 서명 시크릿과 같은 24시간 유예를 둔다. 시크릿이 샌 경우에는 유예가 공격자에게 시간을 준다. 확인 창에서 직전 시크릿을 바로 지우는 선택지를 두는 이유다.

기각한 대안은 인증 설정처럼 유예 없이 바로 바꾸는 방법이다. 호스트 배포가 끝날 때까지 회원 서명이 끊긴다.

### 평문 보기를 두지 않는다

결정일: 2026-12-03

인증 설정은 비밀번호를 다시 확인한 뒤 평문을 다시 보여 준다. 고객 식별 시크릿은 호스트 서버에 한 번 넣으면 다시 볼 일이 드물다. 잃어버려도 유예가 있는 교체로 서명을 끊지 않고 바꿀 수 있다. 그래서 평문이 나가는 길을 발급 · 교체 응답 하나로 줄였다.

### 발급과 교체를 한 엔드포인트로 둔다

결정일: 2026-12-03

화면에서는 시크릿이 없을 때 발급, 있을 때 교체 버튼 하나만 보인다. 엔드포인트를 둘로 나누면 「이미 있음」 · 「아직 없음」 거부 코드가 둘 더 생긴다. 두 요청이 겹치면 한쪽이 실패하는 경합도 생긴다. 한 엔드포인트가 트리거 설정 잠금 안에서 현재 상태를 보고 처리하면 둘 다 없어진다.

트리거 수정(PATCH)에 싣지 않고 따로 둔 이유는 권한이다. 모드는 편집자도 바꾸지만 시크릿은 관리자만 발급한다. 수정 응답의 `data.secrets` 로 평문을 내보내면 편집자 요청에도 평문이 나갈 길이 생긴다.

### 경로는 `identity/rotate-secret` 이다

결정일: 2026-12-04

발급 · 교체 경로를 `POST /api/triggers/:id/identity/rotate-secret` 로 정했다. 같은 트리거의 EIA 알림 서명 시크릿 교체가 `POST /api/triggers/:id/notification/rotate-secret` 이라서 두 번째 시크릿도 `<하위 자원>/rotate-secret` 모양을 따른다. 「재생성」 대신 「교체」라고 부르는 것도 알림 시크릿과 맞추려는 것이다. 이 시크릿은 직전 값을 24시간 남기므로 옛 값을 바로 버리는 인증 설정 재생성과도 동작이 다르다.

기각한 대안은 두 가지다. 첫 초안의 명사 경로 `POST /api/triggers/:id/identity-secret` 은 동작이 경로에 드러나지 않고 알림 시크릿 경로와 모양이 달랐다. 저장 위치를 그대로 따르는 `/interaction/identity/rotate-secret` 은 경로가 길어지고 알림 시크릿과 깊이가 달라진다.

### 출처 통합의 삭제는 막지 않는다

결정일: 2026-12-04

회원 ID 출처로 고른 통합을 지우거나 개인 통합으로 바꿔도 막지 않는다. 그 참조는 통합 사용처에 넣지 않는다.

- 사용처 API 의 응답은 워크플로우와 그 노드 목록이라 트리거 설정을 실을 자리가 없다([통합 관리 — 사용처 추적과 삭제 차단](../CLE-INT/CLE-INT-MANAGE-RUN.md#사용처-추적과-삭제-차단)).
- 출처가 사라져도 남의 데이터는 보이지 않는다. 검증은 `source` 를 `null` 로 두고 SOP 도구 실행기는 출처 대조에서 호출을 막는다([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)).
- **AI 에이전트 MCP 참조와 다르게 둔다.** [통합 관리 「사용처 추적에 AI 에이전트 MCP 참조를 넣는다」](../CLE-INT/CLE-INT-MANAGE-RUN.md#사용처-추적에-ai-에이전트-mcp-참조를-넣는다)는 참조가 빠지면 쓰이는 통합이 경고 없이 지워져 AI 에이전트가 깨진다는 이유로 MCP 참조를 사용처에 넣었다. 출처 참조가 빠지면 Cafe24 소유자 도구 호출이 `SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH` 로 막히고 남의 데이터는 보이지 않는다. 동작이 멈추는 점은 같으므로 이 결정은 삭제 안전보다 사용처 응답 계약과 통합을 지울 수 있는 쪽을 앞에 둔 선택이다. 통합을 지울 때 출처로 쓰는 트리거를 알리는 경고도 이번에는 두지 않는다.
- 기각: 트리거의 출처 참조를 사용처에 넣어 삭제를 409 로 막는 안. 사용처 응답 계약이 바뀌고 출처만 쓰는 트리거 때문에 통합을 지울 수 없게 된다.
