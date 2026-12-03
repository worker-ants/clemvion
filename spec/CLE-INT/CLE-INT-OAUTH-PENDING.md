---
id: "CLE-INT-OAUTH-PENDING"
title: "OAuth 연결과 토큰 갱신 — 설치 대기 행 재사용"
type: "design"
version: 4
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-INT-OAUTH"
ancestors: ["CLE-VISION", "CLE-INT", "CLE-INT-OAUTH"]
area: "CLE-INT"
content_hash: "94a681106ed2822b084c57023ec743676242b2b3777855f43cf90f7a7e285fb5"
read_as: "approved_fallback"
task: "CLE-T-TQ9Q0H"
source_paths: []
mirror_sha256: "800531b4d7f6ebcb1b7d2a4e2b19b91a07c8b2ed07aa128b007a54a2419c1de9"
etag: "sha256-09f700cc7d545f5bf6da255e572b05c376f61343d231167db72c8a64eb180cba"
---
## 개요

이 문서는 [OAuth 연결과 토큰 갱신](CLE-INT-OAUTH.md) 의 하위 문서로 `oauth/begin`(`new`)이 Cafe24 Private·MakeShop 의 설치 대기 행을 다시 쓰는 권한 · 잠금 · 경합 규칙과, 설치 기한이 지나 만료된 행이 상점 자리를 놓는 규칙을 정한다.

## 설치 대기 행 재사용의 권한

`oauth/begin`(`new`)이 다시 쓸 설치 대기 행(Cafe24 Private 은 같은 상점의 `app_type='private'` 행, MakeShop 은 같은 `client_id` 의 행)을 찾으면 요청자가 그 행을 바꿀 수 있는지 먼저 본다. 바꿀 수 있는 사람은 [통합 관리](CLE-INT-MANAGE.md#권한) 의 별칭 수정과 같다. 개인 행은 통합 소유자(`created_by`)이고 조직 행은 관리자 이상이다.

| 다시 쓸 행 | 요청자 | 결과 |
| --- | --- | --- |
| 개인 | 통합 소유자 | 재사용한다. 자격 증명·권한 범위를 덮는다. 설치 토큰을 새로 발급하는지는 [`oauth/begin` 요청과 응답](CLE-INT-OAUTH-BEGIN.md#oauthbegin-요청과-응답) 의 서비스별 규칙을 따른다 |
| 개인 | 그 밖의 멤버 | 409. Cafe24 Private 은 `CAFE24_PRIVATE_APP_INSTALL_PENDING`, MakeShop 은 `MAKESHOP_INSTALL_PENDING` |
| 조직 | 관리자 이상 | 재사용한다 |
| 조직 | 관리자 미만 | `403 ADMIN_REQUIRED` |

- 409 응답은 그 행의 통합 ID 와 App URL(`appUrl`)을 싣지 않는다. App URL 에는 설치 토큰이 들어 있어 받은 사람이 남의 설치 흐름에 끼어들 수 있다. 대신 `details.pendingInstallExpiresAt`(ISO 8601)에 그 행의 설치 기한을 싣는다. 기한은 `COALESCE(install_token_issued_at, created_at)` 에 24시간을 더한 값이고 만료 스캐너가 쓰는 기준과 같다([통합 상태와 만료 알림](CLE-INT-STATUS.md)).
- 기한이 지났지만 만료 스캐너가 아직 만료됨으로 바꾸지 않은 행도 설치 대기 행이다. 그래서 같은 409 가 나고 지난 기한이 그대로 실린다.
- 판정 순서는 뷰어 거절, 관리자 미만의 조직 공개 범위 거절, 이 표다. 앞의 둘은 요청 본문만 보므로 다시 쓸 행이 있어도 먼저 걸린다.
- 이 표는 요청 본문의 공개 범위를 보지 않는다. 다시 쓸 행의 공개 범위와 통합 소유자만 본다. 재사용해도 그 행의 공개 범위와 통합 소유자(`created_by`)는 바뀌지 않는다. 그래서 관리자가 개인 공개 범위로 요청해도 다시 쓸 행이 조직 행이면 결과는 조직 통합이다. 응답의 `scope` 는 만들거나 다시 쓴 행의 공개 범위라서 요청과 다른지 클라이언트가 알 수 있다. 이때 개인으로 쓰려던 `client_secret` 이 조직 통합에 들어가지만 재사용은 그대로 한다(2026-10-29 사용자 결정). 화면은 응답 `scope` 가 요청과 다르면 설치를 기다리던 기존 통합을 이어 쓰고 공개 범위는 그 통합의 값 그대로라는 안내를 info 토스트로 띄운다.
- MakeShop 은 같은 `(workspace_id, client_id)` 의 설치 대기 행이 여럿일 수 있다. 여럿이면 요청자가 바꿀 수 있는 행을 먼저 고르고, 같은 조건 안에서는 `created_at`·`id` 가 앞선 행을 고른다. 바꿀 수 있는 행이 없으면 같은 순서의 첫 행으로 위 표의 거절을 정한다. Cafe24 Private 은 상점 식별자 UNIQUE(V072) 때문에 다시 쓸 행이 하나뿐이다.
- 설치 대기 행을 만들거나 다시 쓰는 begin 의 트랜잭션은 워크스페이스, 멤버십, 통합 순으로 잠근다. 멤버십은 요청 공개 범위가 개인일 때만 잠근다. 다시 쓸 후보 행의 `FOR UPDATE` 는 그 뒤이고 MakeShop 은 그 사이에 advisory lock 을 잡는다. 후보 행을 먼저 잠그면 멤버십을 지운 뒤 통합을 지우는 나가기·제거와 교착한다. 잠금 범위는 2026-10-30 에 사용자가 정했고 잠금 방식과 근거는 [통합 관리](CLE-INT-MANAGE.md#나간-멤버의-개인-통합은-나갈-때-지운다) 가 정한다.
- 이 트랜잭션은 첫 문장으로 잠금 대기 상한 5초(`SET LOCAL lock_timeout`)를 건다. 워크스페이스 · 멤버십 · advisory lock · 후보 행의 잠금 대기가 모두 이 상한 안에 든다. 넘기면 PostgreSQL `55P03` 이 나고 응답은 503 `SERVICE_UNAVAILABLE` 이다. 응답 규칙은 [계정과 워크스페이스 데이터 흐름 「잠금 대기 초과는 503 `SERVICE_UNAVAILABLE` 로 낸다」](../CLE-ACCT/CLE-ACCT-DATA.md#잠금-대기-초과는-503-service_unavailable-로-낸다) 를 따른다. 전역 예외 필터를 거치지 않는 설치 엔드포인트(App URL)도 같은 503 으로 답한다.
- 만료 스캐너의 일괄 UPDATE 와 begin 은 행을 잠그는 순서가 달라 드물게 교착(`40P01`)이 난다. 그러면 begin 은 쓰기 트랜잭션을 한 번 다시 연다. Cafe24 Private 은 아래 `23505` 경합의 재시도와 합쳐 한 번이다. 다시 해도 교착이면 그 에러를 그대로 던져 500 이 된다. `55P03` 은 다시 하지 않는다.
- MakeShop 설치 콜백(App URL)이 HMAC 검증 뒤 상점 식별자(`shop_uid`)를 쓸 때도 begin 과 같은 잠금을 쓴다. 한 트랜잭션에서 5초 상한, 같은 advisory lock, 행 `FOR UPDATE` 순으로 잠그고 행을 다시 읽는다. 판정은 다시 읽은 행으로 한다.
  - 행이 없거나 설치 토큰이 다르면 404 `MAKESHOP_INSTALL_INVALID_TOKEN` 이다.
  - `client_secret` 이 HMAC 검증에 쓴 값과 다르거나 행이 다른 `shop_uid` 에 묶였으면 403 `MAKESHOP_INSTALL_INVALID_HMAC` 이다.
  - 행이 이미 설치 대기가 아니면 쓰지 않고 상세 화면으로 보낸다.
  - 그 밖에는 `mall_id` 와 `credentials.shop_uid` 만 바꾼다. 이어지는 OAuth 시작은 다시 읽은 행의 `client_id` · 권한 범위 · `client_secret` 을 state 에 싣는다.
- 판정과 덮어쓰기는 한 트랜잭션에서 한다. 다시 쓸 후보 행들의 ID 를 `status='pending_install'` 조건과 함께 `FOR UPDATE` 로 한 번에 잠근다. 잠금을 기다리는 사이 설치를 마쳤거나 만료된 행은 PostgreSQL 이 WHERE 를 다시 평가해 결과에서 빠진다(READ COMMITTED). 남은 행 안에서 위 표로 다시 골라 판정하고 그 행을 덮는다. 남은 행이 없으면 새 행을 만든다. 잠금을 기다린 뒤 다시 고르는 일은 한 트랜잭션에서 한 번이고 되풀이하지 않는다. Cafe24 Private 의 INSERT 가 동시 begin 과 부딪혀 트랜잭션을 한 번 더 여는 경우는 아래 항목이 정한다. MakeShop 은 행을 고르기 전에 같은 `(workspace_id, client_id)` 의 begin 을 트랜잭션 advisory lock 으로 줄 세운다. 잠금 키의 모양과 해시 함수는 [Redis 키 명명 규약 「Redis 키가 아닌 인접 이름」](../CLE-ENG/CLE-ENG-REDIS.md#redis-키가-아닌-인접-이름) 표가 정본이다. 이 잠금이 없으면 동시에 들어온 두 begin 이 모두 다시 쓸 행이 없다고 보고 설치 대기 행을 둘 만든다.
- Cafe24 Private 은 같은 상점의 설치 대기 행을 두 begin 이 동시에 만들면 늦은 쪽 INSERT 가 `23505` 로 막힌다. 걸리는 제약은 상점 식별자 UNIQUE(V072)다. 같은 화면에서 온 두 begin 은 이름도 같아서 이름 UNIQUE(`integration_workspace_name_unique`)가 먼저 걸리기도 한다. 늦은 쪽은 어느 제약에 걸렸든 트랜잭션을 한 번만 더 열어 행 선택과 판정을 다시 한다. 그때는 앞선 begin 이 만든 행이 보여서 위 표대로 재사용하거나 409 `CAFE24_PRIVATE_APP_INSTALL_PENDING` 등으로 거절한다.
  - 다시 해도 상점 식별자 UNIQUE 에 걸리면 begin 이 다시 쓰지 않는 같은 상점의 행(만료됨·오류)이 있는 것이다. 이때는 409 `CAFE24_PRIVATE_APP_ALREADY_CONNECTED` 로 바꾼다. 코드와 문구는 `throwIfUniqueViolation` 과 같다.
  - 다시 해도 이름 UNIQUE 에 걸리면 다른 통합이 그 이름을 쓰는 것이라 다시 판정하지 않고 409 `INTEGRATION_NAME_TAKEN` 으로 바꾼다([통합 관리](CLE-INT-MANAGE.md#에러-코드)). MakeShop 도 설치 대기 행을 만들다 이름 UNIQUE 에 걸리면 같은 코드다.
  - 만료된 설치 대기 행은 상점 자리를 놓아도 이름은 그대로 남아서 같은 상점을 같은 이름으로 다시 등록하면 이 코드가 난다.
  - 호환성: 이 경로가 내던 `RESOURCE_CONFLICT` 가 `INTEGRATION_NAME_TAKEN` 으로 바뀐다. 코드 값으로 분기하던 클라이언트는 새 코드를 처리해야 한다. 이 코드는 생성과 별칭 수정이 이미 내는 코드다. 자사 프런트엔드는 옛 코드 `RESOURCE_CONFLICT` 로 이 경우를 가르지 않았다(저장소 검색으로 확인).
  - 곧바로 409 를 내지 않는 이유는 [남의 개인 설치 대기 행은 409 로 거절한다](#남의-개인-설치-대기-행은-409-로-거절한다) 의 2026-10-29 보완에 있다.
- 남의 개인 설치 대기 행은 목록에 보이지 않는데 409 는 그 행이 있다는 것을 드러낸다. 받아들인 근거는 아래 Rationale 에 있다([남의 개인 설치 대기 행은 409 로 거절한다](#남의-개인-설치-대기-행은-409-로-거절한다)).

## 미결 사항

- **설치 대기 행 재사용에서 설치 토큰을 다시 발급하는 조건이 서비스마다 다르다**: Cafe24 Private 은 `client_id`·`client_secret` 가운데 하나라도 바뀌면 새로 발급하고 MakeShop 은 `client_secret` 이 바뀌어도 그대로 둔다(2026-10-24 코드 확인). Cafe24 쪽 보존은 begin 을 다시 부르면 처음 등록한 App URL 이 무효가 되던 문제(2026-05-15 운영 보고) 때문에 들어갔다. MakeShop 쪽 차이를 정한 기록은 찾지 못했다. 맞출지 정해야 한다.

## 구현 위치

- `codebase/backend/migrations/V154__integration_install_timeout_release_mall_id.sql` (이미 만료된 설치 대기 행의 상점 식별자를 비운다)
- `codebase/backend/src/modules/integrations/pending-install-writer.ts` (설치 대기 행 쓰기 `PendingInstallWriter` 의 `writeCafe24Private`·`writeMakeshop`. 후보 조회, 잠금과 잠금 대기 상한, 재사용 판정, 쓰기, 경합 · 교착 때 한 번 다시 하기를 맡는다)
- `codebase/backend/src/modules/integrations/cafe24-store-rows.ts` (같은 상점의 Cafe24 행 조회 `findAllCafe24RowsForMall`, 같은 상점 판정의 만료 행 제외 `hasReleasedStoreSlot`)
- `codebase/backend/src/modules/integrations/integration-owner-write-lock.ts` (통합 쓰기 잠금 도우미 `lockForIntegrationWrite`·`throwUnlessIntegrationCreateLocked`. 설치 대기 행을 만드는 begin 이 트랜잭션 첫 문장으로 부른다)
- `codebase/backend/src/modules/integrations/pending-install-reuse.ts` (설치 대기 행 재사용 판정 `pickPendingToReuse`·`resolvePendingReuse`, 설치 기한 `pendingInstallExpiresAt`, MakeShop 잠금 키 `makeshopPendingLockKey`, 잠금 대기 상한 `PENDING_INSTALL_LOCK_TIMEOUT_MS`)
- `codebase/backend/src/common/db/lock-timeout.ts` (트랜잭션에 `SET LOCAL lock_timeout` 을 거는 `setLocalLockTimeout`)
- `codebase/backend/src/modules/integrations/integration-oauth.service.ts` (MakeShop 설치 콜백의 `shop_uid` 쓰기 `projectMakeshopShopUid`)
- `codebase/backend/src/modules/integrations/install-failure-response.ts` (설치 엔드포인트의 실패 응답 `resolveInstallFailure`. `55P03` 을 전역 예외 필터와 같은 503 으로 바꾼다)
- `codebase/frontend/src/app/(main)/w/[slug]/integrations/new/_components/auth-step.tsx` (이름 칸과 이름 칸 에러 표시)
- `codebase/frontend/src/lib/api/integration-error-codes.ts` (통합 에러 코드의 사전 문구 매핑, `isIntegrationNameTaken`·`formatIntegrationErrorToast`)
- e2e: `codebase/backend/test/integration-pending-install-reuse.e2e-spec.ts` (설치 대기 행 재사용의 권한과 잠금), `codebase/backend/test/integration-makeshop-install.e2e-spec.ts` (설치 콜백이 begin 과 같은 잠금을 쓰는지와 잠금 대기 초과의 503)

## Rationale

### 남의 개인 설치 대기 행은 409 로 거절한다

결정일: 2026-10-24

Cafe24 Private·MakeShop 의 `oauth/begin`(`new`)은 같은 상점(MakeShop 은 같은 `client_id`)의 설치 대기 행을 다시 쓴다. 같은 사용자가 설정 안내 화면을 다시 열어도 설치 토큰과 App URL 이 바뀌지 않게 하려는 멱등 처리다. 그런데 다시 쓸 행을 고를 때 통합 소유자를 보지 않았다. 그래서 다른 멤버가 남의 개인 설치 대기 행의 `client_id`·`client_secret`·권한 범위를 덮어쓰고 그 행의 `integrationId` 와 App URL 을 받았다. App URL 에는 설치 토큰이 들어 있다. 받은 사람은 그 행의 설치 흐름을 끝까지 탈 수 있다. 연결된 통합은 원래 소유자의 개인 통합으로 남는다. Cafe24 Private 은 자격 증명이 바뀌면 설치 토큰을 새로 발급하므로 원래 소유자가 외부 콘솔에 등록한 App URL 을 쓸 수 없게 된다. MakeShop 은 설치 토큰을 그대로 두므로 원래 App URL 로 들어온 설치가 덮어쓴 `client_secret` 으로 진행된다. 2026-10-24 에 사용자가 정했다(NERV Task `CLE-T-MG0EQZ`).

결정:

- 재사용은 요청자가 그 행을 바꿀 수 있을 때만 한다. 기준은 [통합 관리](CLE-INT-MANAGE.md#권한) 의 별칭 수정과 같다.
- 남의 개인 설치 대기 행이면 409 다. 코드는 서비스별로 `CAFE24_PRIVATE_APP_INSTALL_PENDING`·`MAKESHOP_INSTALL_PENDING` 이다. 이 영역의 설치 코드가 이미 서비스별 이름이라 맞췄다. 이름의 `INSTALL_PENDING` 은 통합 상태 값 `pending_install` 과 다르다. 상태 값은 통합 하나의 상태이고 이 코드는 남의 설치 대기 행 때문에 요청을 거절했다는 뜻이다. 요청자 자신의 설치 대기 행이면 같은 begin 이 재사용해 성공한다.
- 응답에는 통합 ID 와 App URL 을 싣지 않고 설치 기한만 싣는다. 요청자가 할 수 있는 일은 기다리거나 그 멤버에게 묻는 것이다. 언제까지 기다리면 되는지만 알면 된다.
- 조직 설치 대기 행에 관리자 미만이 오면 `403 ADMIN_REQUIRED` 다. 조직 행은 누구에게나 보이므로 404 나 409 로 숨길 이유가 없다. 조직 통합을 바꾸는 다른 경로와 같은 코드다.

기각한 안:

- 공용 코드 하나(`INTEGRATION_INSTALL_PENDING`): 설치 흐름의 다른 코드가 모두 서비스별 접두를 쓰는데 이것만 어긋난다.
- 404: 이 요청은 새 통합을 만드는 요청이라 «없다» 는 응답의 뜻이 맞지 않는다.
- 넘겨받기(요청자의 새 행으로 바꿔 쓰기): 원래 소유자의 설치가 알림 없이 깨진다.

받아들인 잔여:

- 409 는 같은 상점(MakeShop 은 같은 `client_id`)의 설치 대기 행이 있다는 것을 드러낸다.
  - Cafe24 Private 은 상점 식별자 유일성이 이미 드러내는 정도다([통합 관리](CLE-INT-MANAGE.md) Rationale «개인 통합 소유자를 강제한다» 의 받아들인 잔여).
  - MakeShop 설치 대기 행은 begin 직후에는 `shop_uid` 를 몰라 상점 식별자 UNIQUE 에 걸리지 않으므로 이 근거가 맞지 않는다. MakeShop 의 근거는 따로 있다. 요청자는 그 `client_id`(MakeShop 앱 하나에 발급된 자격 증명)를 이미 알고 입력한 같은 워크스페이스 멤버다. 그래서 409 가 더 드러내는 것은 같은 워크스페이스의 동료가 같은 앱을 설치하는 중이라는 사실과 설치 기한뿐이다. 2026-10-29 에 사용자가 이 근거로 MakeShop 도 409 와 설치 기한을 그대로 내기로 정했다.
  - 2026-09-25 에 기각한 «403 과 새 에러 코드» 는 목록에서 숨긴 통합의 존재를 `:id` 경로가 확인해 주는 문제였다. 이 409 는 새 통합을 만드는 요청의 충돌이다. 중복 사전 감지가 이미 알리는 충돌 여부와 상태에 설치 기한만 더한다. 상태 코드는 같은 흐름의 `*_ALREADY_CONNECTED` 와 같은 409 다.
  - 설치 기한 시각은 2026-09-25 에 «precheck 가 식별자(ID, 이름)를 싣지 않는 데서 멈춘다» 고 정한 경계보다 하나를 더 싣는다. 식별자가 아닌 시각이고 요청자가 언제까지 기다릴지 알려면 필요해서 받아들였다.
- 기한이 지났지만 만료 스캐너가 아직 돌지 않은 행에도 409 가 나고 지난 기한이 실린다. 스캐너가 돌 때까지만 생기는 일이라 받아들였다.
- 설치 기한이 지난 설치 대기 행은 만료 스캐너가 만료됨으로 바꿀 뿐 지우지 않아 상점 식별자 UNIQUE 를 계속 잡았다. 그 행은 통합 소유자만 지울 수 있어서 같은 상점을 다른 멤버가 바로 다시 등록할 수 없었다. Cafe24 Private 행과, App URL 까지 와서 `shop_uid` 를 받은 MakeShop 행이 그랬다. 2026-10-29 에 만료할 때 상점 식별자를 비우기로 정했고 2026-10-30 에 구현해 이 잔여가 풀렸다(NERV Task `CLE-T-PS7JQY`, [만료된 설치 대기 행은 상점 자리를 놓는다](#만료된-설치-대기-행은-상점-자리를-놓는다)). 이 항목은 처음에 MakeShop 설치 대기 행은 `shop_uid` 를 몰라 이 제약에 걸리지 않는다고 적었는데, App URL 을 거친 행은 그때 상점 식별자를 받는다.

같은 결정에서 정한 것:

- 409 `*_ALREADY_CONNECTED` 는 겹친 행의 통합 ID 를 싣지 않는다. 그 ID 는 예외 객체에만 있고 응답에는 나가지 않았다(전역 예외 필터와 설치 엔드포인트가 그 값을 옮기지 않는다). 그래서 볼 수 있는 행이면 싣는 규칙을 새로 두지 않고 지금 응답 모양을 요구사항으로 고정했다. 기존 통합으로 가는 링크는 중복 사전 감지(precheck)가 맡는다.
- `oauth/begin` 의 역할 판정. 뷰어 거절과 조직 공개 범위의 관리자 판정을 설치 대기 행을 만들기 전에 한다. 팝업 흐름도 최종 생성에서 막히던 것을 begin 에서 미리 막는다. 같은 요청을 동의 화면까지 보냈다가 거절하는 것보다 낫다.
- 두 역할 판정은 다시 쓸 행을 고르기 전에 한다. 다시 쓸 행이 있으면 그 행만 보고 본문의 공개 범위는 무시하는 순서도 검토했다. 그 순서에서는 조직 통합을 만들어 달라는 편집자의 요청이 자기 개인 설치 대기 행을 다시 쓰며 성공한다. 요청과 다른 개인 통합이 생기고 거절 이유도 보이지 않는다. 본문을 먼저 보면 그 요청은 `403 ADMIN_REQUIRED` 로 끝난다.

**2026-10-25 보완**: 코드 리뷰가 재사용 판정에 세 가지 빈틈을 짚었다.

- 다시 쓸 행이 여럿일 수 있다. MakeShop 설치 대기 행은 App URL 을 거치기 전에는 `mall_id` 가 NULL 이라 상점 식별자 UNIQUE(V072, `WHERE mall_id IS NOT NULL`)에 걸리지 않는다. `client_id` 는 암호화된 `credentials` 안에 있어 인덱스로 막을 수도 없다. 그때 코드는 순서 없이 읽어 첫 행을 골랐다. 남의 개인 행이 먼저 나오면 자기 행이 있는데도 409 를 받게 된다. 그래서 요청자가 바꿀 수 있는 행을 먼저 고르게 했다.
- 판정과 쓰기 사이에 잠금이 없었다. 그때 코드는 행을 읽고 엔티티 전체를 저장했다. 판정 뒤 통합 소유자가 공개 범위를 개인으로 바꾸면 관리자가 남의 개인 행을 덮을 수 있었다. 같은 파일의 콜백 경로가 이미 `pessimistic_write` 트랜잭션을 쓰므로 같은 방식으로 잠근 뒤 판정한다. 동시 begin 이 MakeShop 행을 둘 만드는 것은 advisory lock 으로 막는다. [토큰 갱신](CLE-INT-OAUTH-REFRESH.md#여러-인스턴스의-갱신-경쟁은-bullmq-jobid-중복-제거로-푼다)에서 advisory lock 을 뺀 이유는 잠금을 쥔 채 외부 HTTP 요청을 하게 되는 것이었다. begin 의 재사용은 트랜잭션 안에서 외부를 부르지 않는다.
- 요청 본문의 공개 범위와 다른 행을 다시 써도 요청자는 그 사실을 모른다. 응답에 그 행의 `scope` 를 싣는다. 409 로 바꾸지 않은 것은 요청자에게 그 행을 바꿀 권한이 있어서다. 개인 행이면 통합 소유자이고 조직 행이면 관리자 이상이다.

기각한 안:

- 조건부 UPDATE(`WHERE created_by = … OR scope = 'organization'`) 뒤 0행이면 다시 판정: 0행일 때 409 와 403 을 가르려면 그 행을 다시 읽어야 한다. 잠근 뒤 판정하는 것보다 단계가 많다.
- 공개 범위가 다르면 409: 권한이 있는 요청자가 자기 행을 다시 쓰지 못하고 새로 만들 수도 없다. Cafe24 Private 은 같은 상점의 행이 하나뿐이기 때문이다.
- 공개 범위가 다르면 확인 플래그를 받아야 재사용: 2026-10-29 에 다시 검토했다. 요청 DTO, 화면 흐름, 새 에러 코드가 더 필요해 기각했다.

받아들인 잔여:

- 이미 생긴 MakeShop 중복 설치 대기 행은 정리하지 않는다. 고르는 순서가 정해져 있고 남은 행은 설치 기한이 지나면 만료 스캐너가 만료됨으로 바꾼다.
- 개인 공개 범위로 시작한 begin 이 조직 설치 대기 행을 다시 쓰면 결과 통합은 조직 통합이 된다. 요청보다 공개 범위가 넓어지는 것이다. 요청자가 개인 통합에 쓰려던 `client_secret` 도 조직 통합에 들어간다. 그 행을 다시 쓸 수 있는 사람은 관리자 이상뿐이다. 응답 `scope` 와 화면의 info 토스트로 이 사실을 알린다. [통합 관리](CLE-INT-MANAGE.md) 의 위험 영역 탭은 공개 범위를 바꿀 때 확인을 거치게 한다. 이 경우는 그 확인 규칙 밖의 예외다. 2026-10-29 에 사용자가 정했다.

**2026-10-29 보완**: Cafe24 Private 의 동시 begin 처리를 바꿨다. 앞서는 두 begin 의 INSERT 가 부딪혀 `23505` 가 나면 늦은 쪽을 곧바로 409 로 거절했다. 이제 늦은 쪽은 행 선택과 판정을 한 번 다시 한다.

- Cafe24 Private 은 begin 때 상점(`mall_id`)을 안다. 그래서 상점 식별자 UNIQUE(V072, `(workspace_id, service_type, mall_id)`)가 동시 INSERT 를 막는다. 같은 화면에서 온 두 begin 은 이름도 같아서 워크스페이스 이름 UNIQUE(`integration_workspace_name_unique`)가 먼저 걸리기도 한다. 그래서 두 제약 위반을 모두 경합으로 본다.
- 늦은 쪽이 다시 고를 때는 앞선 begin 이 만든 행이 보인다. 그래서 [설치 대기 행 재사용의 권한](#설치-대기-행-재사용의-권한) 표대로 재사용하거나 409 로 끝난다. 곧바로 409 를 내면 조금만 늦게 왔어도 재사용됐을 요청을 거절하게 된다.
- 다시 고르는 일은 한 번뿐이다. 다시 판정해도 상점 식별자 UNIQUE 에 걸리면 begin 이 다시 쓰지 않는 같은 상점의 행(만료됨·오류)이 있는 것이다. 그래서 409 `CAFE24_PRIVATE_APP_ALREADY_CONNECTED` 로 바꾼다. 다시 이름 UNIQUE 에 걸리면 다른 통합이 그 이름을 쓰는 것이라 원래 에러를 그대로 냈다. 2026-10-29 에 이 에러를 409 `INTEGRATION_NAME_TAKEN` 으로 바꾸기로 했다([만료된 설치 대기 행은 상점 자리를 놓는다](#만료된-설치-대기-행은-상점-자리를-놓는다)).
- MakeShop 은 begin 때 `shop_uid` 를 몰라 상점 식별자가 비어 있다. 그래서 상점 식별자 UNIQUE 가 동시 INSERT 를 막지 못하고 설치 대기 행이 둘 생긴다. MakeShop 은 다시 판정하는 대신 `(workspace_id, client_id)` 마다 트랜잭션 advisory lock 으로 begin 을 줄 세운다.
- 위에서 기각한 «조건부 UPDATE 뒤 0행이면 다시 판정» 과는 다루는 경우가 다르다. 그 안은 읽은 행이 쓰기 전에 바뀌는 경우였고 그 경우는 행을 `FOR UPDATE` 로 잠가 풀었다. 이번은 잠글 행이 아직 없는 INSERT 경합이다.

### 만료된 설치 대기 행은 상점 자리를 놓는다

결정일: 2026-10-29

설치 기한이 지난 설치 대기 행은 만료됨(`install_timeout`)이 될 뿐 지워지지 않는다([통합 상태와 만료 알림](CLE-INT-STATUS.md#설치-대기는-24시간-뒤-만료된다)). 그런데 그 행에 상점 식별자(`mall_id`)가 그대로 남아 있어 상점 식별자 UNIQUE(V072)를 잡았다. 같은 상점을 다시 등록하려면 그 행을 지워야 했다. 남의 개인 행이면 지울 수 있는 사람은 통합 소유자뿐이었다. 2026-10-29 에 사용자가 정했다(NERV Task `CLE-T-TGZGM9`).

결정:

- 만료할 때 상점 식별자를 비운다([통합 상태와 만료 알림](CLE-INT-STATUS.md#상태-전이)). 행은 남긴다. 설치가 왜 안 됐는지 진단할 단서로 행을 남긴다는 이유는 그대로다. 이미 만료된 행은 배포 때 한 번 비운다.
- 상점 식별자를 비운 행은 상점 중복 판정의 후보가 아니다. 컬럼으로 찾는 경로에서는 저절로 빠진다. `mall_id` 컬럼이 빈 옛 행을 `credentials.mall_id` 로 맞추는 대체 경로는 만료 행을 따로 뺀다. 빼지 않으면 그 경로가 만료 행을 같은 상점으로 다시 찾아서 중복 사전 감지가 계속 충돌을 알린다. 네 지점과 대체 경로는 조회 함수 하나를 거치고 제외는 그 함수에만 둔다([통합 데이터와 흐름](CLE-INT-DATA.md#통합-integration) 의 상점 식별자 유일성).
- `mall_id` 컬럼의 NULL 은 세 뜻(V045 이전 행, `shop_uid` 를 아직 모르는 MakeShop 설치 대기 행, 만료 행)이 된다. 그래서 같은 상점을 찾을 때 NULL 로 가르지 않고 위 조회 함수가 상태로 가른다. Cafe24·MakeShop 행의 `mall_id` 를 NOT NULL 로 강화하지 않는다.
- `credentials` 안의 `mall_id`·`shop_uid` 는 지우지 않는다. 어느 상점의 통합이었는지 상세 화면에 보이고 진단에 쓴다.
- 만료 행은 설치 토큰이 지워져 통합 재인증으로 되살릴 수 없다([통합 상태와 만료 알림](CLE-INT-STATUS.md#상태-전이)). 그래서 비운 상점 식별자를 다시 채울 일도 없다. MakeShop 설치 엔드포인트도 설치 대기가 아닌 행에는 `shop_uid` 를 쓰지 않고 상세 화면으로 보낸다. 만료됨 행에서 이 동작은 테스트로 고정돼 있다. 콜백도 만료 행을 되살리지 않는다. 콜백 트랜잭션은 행을 잠그고 요청자를 먼저 다시 판정한다(행이 보이지 않으면 404, 역할을 잃었으면 403 역할 에러로 지금과 같다). 그 판정을 통과한 행이 설치 기한이 지나 만료된 행(`status='expired'`, `status_reason='install_timeout'`)이면 400 `INTEGRATION_INSTALL_EXPIRED` 로 거절한다. 만료 직전에 App URL 이 만든 state 의 콜백이 만료 뒤에 도착하는 경우다. state 는 유효하므로 state 유효 시간이 지난 경우의 `OAUTH_STATE_EXPIRED` 와 조건이 다르고 `last_error` 를 남기는지도 다르다. 그래서 코드를 따로 둔다([에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md#규칙) 규칙 6). 만료된 설치 대기 행에는 콜백 실패를 기록하지 않는다. 상태 · 상태 사유 · `mall_id` 와 만료 전의 `last_error` 가 그대로 남아 설치가 왜 안 됐는지 보는 단서를 잃지 않는다. 이 동작은 Cafe24 와 MakeShop 단위 테스트로 고정돼 있다(NERV Task `CLE-T-PS7JQY`).
- 이름은 놓지 않는다. 같은 상점을 같은 이름으로 다시 등록하면 만료 행의 이름과 겹친다. Cafe24 Private 의 기본 이름은 상점 식별자로 만들어서 이 일이 흔하다. 그때 추가 화면은 409 `INTEGRATION_NAME_TAKEN` 을 이름 칸의 에러 표시와 토스트로 알리고 이름을 고치면 이름 칸의 에러 표시를 지운다. 사용자는 이름을 바꿔 다시 등록한다([통합 관리](CLE-INT-MANAGE.md#에러-코드)).
- 화면 안내 문구는 이 행을 지우지 않고 같은 상점을 새로 등록하라고 안내하고 이름이 겹치면 다른 이름을 쓰라고 덧붙인다([통합 관리](CLE-INT-MANAGE.md) 의 통합 재인증 비활성 이유 `install_timeout` 안내, [재인증과 추가 권한 요청](CLE-INT-OAUTH-REAUTH.md#권한-탭-oauth-통합만) 권한 탭 요소 표의 같은 이유 안내, 추가 화면의 설치 대기 단계가 기한을 넘겼을 때 보이는 안내(사전 키 `integrations.cafe24PrivatePendingExpired` · `integrations.makeshopPendingExpired`)). 지우지 않은 만료 행은 지울 때까지 주의 필요에 남는다([통합 상태와 만료 알림](CLE-INT-STATUS.md#주의-필요-판정)). 처음에는 «삭제한 뒤 다시 등록» 을 그대로 두었다가 2026-10-30 에 뒤집었다. 이유는 아래 번복에 있다.

기각한 안:

- 만료 때 행을 지우는 안: [통합 상태와 만료 알림](CLE-INT-STATUS.md#설치-대기는-24시간-뒤-만료된다) 이 행을 지우던 정의를 만료됨으로 번복한 이유(진단 단서와 감사)를 되돌린다.
- begin 이 만료 행을 다시 쓰는 안: 남의 개인 행이면 넘겨받기와 같다. 넘겨받기는 위 「남의 개인 설치 대기 행은 409 로 거절한다」 에서 기각했다.
- 늦게 온 콜백의 거절에 `OAUTH_STATE_EXPIRED` 를 다시 쓰는 안(2026-10-30, NERV Task `CLE-T-PS7JQY` 리뷰): 팝업은 서버 문구를 그대로 보이므로 화면만 보면 차이가 없다. 그러나 state 유효 시간이 지난 경우는 행에 사유와 `last_error` 를 남기고 이 거절은 남기지 않는다. 한 코드가 조건이 다른 두 경우를 가리키게 되어 기각했다.
- V072 부분 인덱스 조건에 상태를 넣는 안: 인덱스를 다시 만들어야 하고 상점 자리를 잡는지가 상태 두 컬럼에 달린다. 비우면 «상점 자리를 잡는 행은 `mall_id` 가 있는 행» 하나로 끝난다. 조회 쪽의 만료 행 제외는 `credentials.mall_id` 대체 경로 때문에 어느 안이든 필요하다. 그래서 그 제외는 조회 함수 하나에 둔다(2026-10-29 보정, NERV Task `CLE-T-G56XCH`. 처음에는 «조회마다 같은 상태 조건을 따로 걸어야 한다» 를 이 안만의 비용으로 적었다).

받아들인 잔여:

- 만료 행의 옛 Cafe24 App URL 은 상세 화면으로 가지 않고 404 안내가 된다. 설치 토큰 불일치 회복은 상점 식별자 컬럼으로 후보를 찾는데 그 행은 비어 있다. 사용자는 만료 행으로 되돌아오지 않고 같은 상점을 새로 등록하거나 행을 지우므로 상세 화면으로 보낼 이유가 적다. 2026-10-30 번복 뒤에도 이 결론은 그대로다.
- 같은 상점을 다시 등록하는 사람이 남의 만료 행과 이름이 겹치면 `INTEGRATION_NAME_TAKEN` 이 그 행이 있다는 것을 드러낸다. 이름 유일성의 기존 잔여와 같은 정도다([통합 관리](CLE-INT-MANAGE.md) Rationale «개인 통합 소유자를 강제한다» 의 받아들인 잔여).

**2026-10-30 번복(NERV Task `CLE-T-395HK2`)**: 화면 안내 문구를 «삭제한 뒤 다시 등록» 으로 두던 위 결정을 뒤집었다. 그 결정은 상점 자리를 놓는 목적을 그 행을 지울 수 없는 다른 멤버로 보고 통합 소유자에게는 삭제를 안내했다. 뒤집은 이유는 둘이다.

- 통합 소유자에게도 삭제는 필요 없는 단계다. 상점 자리는 만료할 때 이미 비었다. «삭제한 뒤» 는 하지 않아도 되는 일을 먼저 하라고 안내한다. 이름이 겹치는 경우는 안내 문구가 다른 이름을 쓰라고 미리 알리고 추가 화면이 409 `INTEGRATION_NAME_TAKEN` 을 이름 칸에 표시한다.
- 유저 가이드(Cafe24 · MakeShop · 통합 관리)는 이미 «만료된 통합은 지우지 않아도 같은 상점을 새로 등록할 수 있다» 고 안내했다. 화면과 가이드가 서로 다른 복구 방법을 알렸다.

만료 행이 남는 것은 위 결정의 결과다. 이 번복이 새로 만든 비용은 이것이다. 안내가 삭제를 시키지 않으므로 같은 상점을 새로 등록해 연결한 뒤에도 만료 행이 지울 때까지 주의 필요(배너 · 사이드바 배지 · 목록 카운트)에 남는다([통합 상태와 만료 알림](CLE-INT-STATUS.md#주의-필요-판정)). 해결된 문제가 주의 필요에 남는 것은 주의 필요가 거짓 양성을 줄이려는 원칙([통합 상태와 만료 알림 「자동 갱신 통합을 주의 필요에서 뺀다」](CLE-INT-STATUS.md#자동-갱신-통합을-주의-필요에서-뺀다))과 거리가 있다. 그래도 받아들인다. 사용자가 지우면 바로 빠지고 유저 가이드는 필요 없으면 직접 지우라고 안내한다. 새로 등록한 뒤 만료 행을 주의 필요에서 빼는 방법은 [통합 상태와 만료 알림](CLE-INT-STATUS.md#미결-사항) 의 미결 사항에 올렸다. 그 밖의 비용도 있다. Cafe24 Private 의 기본 이름은 상점 식별자라서 지우지 않은 만료 행과 이름이 겹쳐 409 `INTEGRATION_NAME_TAKEN` 을 만나기 쉽다. 안내가 다른 이름을 쓰라고 덧붙이는 이유다. 만료 행을 쓰던 노드와 AI 에이전트는 새로 등록한 통합을 다시 골라야 한다. 삭제 후 재등록과 같은 일이고 삭제 전에 참조를 비우는 단계만 없다. 같은 Task 에서 권한 탭의 추가 권한 요청 비활성 이유에 설치 기한 만료(`install_timeout`)를 더했다. 그 전에는 이 행에 App URL 이 없다는 이유(`no_app_url`)로 «삭제한 뒤 다시 등록» 을 보였다(권한 탭의 `[Request scopes]` 버튼 행).

### 설치 대기 행 잠금에 대기 상한을 걸고 설치 콜백도 같은 잠금을 쓴다

결정일: 2026-11-28

begin 의 설치 대기 행 쓰기 트랜잭션에는 잠금 대기 상한이 없었다. 잠금을 쥔 쪽이 늦으면 기다리는 begin 이 풀 커넥션을 쥔 채 끝없이 기다렸다. MakeShop 설치 콜백은 잠금 없이 읽은 행 전체를 저장했다. 그 사이 begin 이 권한 범위나 `client_secret` 을 바꾸면 콜백이 옛 값으로 되돌렸다(lost update). 2026-11-28 25차 조율 세션에서 사용자가 권장안으로 정했다(NERV Task `CLE-T-TQ9Q0H`). 잠금 대기 상한을 넘긴 요청의 응답은 같은 세션의 질문 Q1 에 사용자가 고른 답 A(503 `SERVICE_UNAVAILABLE`)다.

결정:

- begin 쓰기 트랜잭션과 설치 콜백의 `shop_uid` 쓰기에 잠금 대기 상한 5초를 건다. 잠금을 쥔 쪽은 외부 호출 없이 몇 문장만 실행해서 잠금을 쥐는 시간이 짧다. 상한을 넘긴 요청은 끝없이 기다리지 않고 다시 시도할 수 있는 503 으로 끝난다.
- 만료 스캐너와의 교착은 begin 쪽에서 한 번 다시 한다. 진 쪽 트랜잭션은 롤백되어 남는 쓰기가 없다. 스캐너가 지면 다음 주기에 다시 돈다.
- 설치 콜백은 begin 과 같은 advisory lock 과 행 잠금 아래에서 행을 다시 읽고 `shop_uid` 만 쓴다.

기각한 안:

- 409 `MAKESHOP_INSTALL_PENDING`: 요청 내용과 무관한 잠금 경합이라 409 에 맞지 않는다. 남의 개인 설치 대기 행을 알리는 기존 409 와 뜻도 섞인다.
- 만료 스캐너의 잠금 순서를 begin 에 맞추는 안: 스캐너는 조건 UPDATE 한 문장이다. 순서를 강제하려면 `SELECT … FOR UPDATE` 로 나눠야 하고 그래도 다른 쓰기 경로와의 순서는 맞출 수 없다. begin 쪽 한 번 재시도가 바꾸는 범위가 좁다.
- 설치 콜백에 잠금을 걸지 않는 안: begin 이 바꾼 권한 범위와 `client_secret` 을 콜백이 덮어쓴다.
