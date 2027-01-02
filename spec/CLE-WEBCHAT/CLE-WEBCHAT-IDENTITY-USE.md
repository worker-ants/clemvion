---
id: "CLE-WEBCHAT-IDENTITY-USE"
title: "웹채팅 고객 식별 — 트리거 출력과 위젯 처리"
type: "design"
version: 2
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-WEBCHAT-IDENTITY"
ancestors: ["CLE-VISION", "CLE-IX", "CLE-WEBCHAT", "CLE-WEBCHAT-IDENTITY"]
area: "CLE-WEBCHAT"
content_hash: "977191d56f9f8513d2e97cc4c9118b247f9e5954d0006c8857cef91b7bfb3ee1"
read_as: "approved_fallback"
task: "CLE-T-G5QQ0X"
source_paths: []
mirror_sha256: "268824de5483a8ea4f1ce290a84b496aa28f749855a8ada2800201cda2a3ab6f"
etag: "sha256-542942325754f4c9a5f3b330b48f896a267e059e229b13a2e1698064693b0146"
---
> 구현 상태: 구현됨 · 상위: [웹채팅 고객 식별](CLE-WEBCHAT-IDENTITY.md)

## 개요

이 문서는 [웹채팅 고객 식별](CLE-WEBCHAT-IDENTITY.md)의 하위 문서로 검증한 결과를 쓰는 쪽을 정한다. 트리거 출력 `identity` 의 필드와 읽는 법, 이 값이 없는 실행, 위젯이 `identity` 를 보내고 차단과 회원 변경을 처리하는 방법이다. 서명 규격 · 검증 모드 · 회원 ID 출처 · 검증 순서는 부모 문서가 정한다.

맡는 요구사항은 부모 문서의 [하위 문서](CLE-WEBCHAT-IDENTITY.md#하위-문서) 절에 있다.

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
- 검증에 성공했고 인스턴스에 [회원 ID 출처](CLE-WEBCHAT-IDENTITY.md#회원-id-출처)가 있으면 `source` 를 채운다. 서버는 그 통합을 읽어 Cafe24 쇼핑몰 ID(`mall_id`)를 `mallId` 에 싣는다. 출처가 없거나 통합이 지워졌거나 조직 통합이 아니거나 쇼핑몰 ID 를 읽지 못하면 `null` 이고 검증 성공은 그대로다.
- `identity.method` 는 검증 방식이다. 같은 입력의 최상위 `method`(웹훅 요청의 HTTP 메서드)와 이름만 같다. 채팅 채널 어댑터의 `SetupResult.identity`(봇 계정 정보)와도 다른 값이다.
- 트리거 노드는 이 값을 출력 `identity` 로 내보낸다([수동 트리거 노드](../CLE-NODE-TRIG/CLE-NODE-MANUAL.md)). 표현식에서는 `$trigger.identity` 로 읽는다([표현식 변수](../CLE-WF/CLE-WF-EXPR-VARS.md)).
- 요청 페이로드로 덮어쓸 수 없다. `profile` 안에 같은 이름의 키가 있어도 `profile` 의 값으로 남을 뿐이다.
- 웹채팅이 아닌 경로(인증 웹훅 · 스케줄 · 채팅 채널 · 수동 실행 · [재실행](../CLE-EXEC/CLE-EXEC-RERUN-POLICY.md#고객-식별을-이어받지-않는다))로 시작한 실행의 입력에는 `identity` 가 없다. 서브 워크플로우 안의 노드는 동기 호출이어도 바깥 실행의 `identity` 를 보지 않는다([고객 식별](../CLE-NODE-FLOW/CLE-NODE-SUBWF.md#고객-식별)). 하류는 이때 검증된 고객이 없는 것으로 본다.
- [단일 노드 실행](../CLE-EXEC/CLE-EXEC-RUN-START.md#단일-노드-실행)은 이전 실행의 직속 상류 출력을 되살리므로 `$input.identity` 와 `$node[…].output.identity` 에 이전 실행의 값이 있을 수 있다. `$trigger.identity` 는 없고 SOP 에이전트 노드의 principal 도 만들지 않는다.
- 권한 판단(소유권 확인, 본인만 할 수 있는 조회 · 변경)에는 `verified` 가 `true` 인 `userId` 만 쓴다. `profile` 의 값은 어떤 것도 권한 판단에 쓰지 않는다. 권한 판단에 `source` 를 쓰는 곳은 SOP 도구 실행기다([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)).
- [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md#고객-식별)는 실행 입력을 직접 읽지 않고 엔진이 이 값으로 만든 principal 만 권한 판단에 쓴다. 이 값은 추적에만 싣는다([턴 맥락](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md#턴-맥락)). 소유자 대조는 [SOP 도구 실행기](../CLE-SOP/CLE-SOP-TOOL.md)가 한다.

## 위젯 처리

### 부팅과 차단

- 위젯은 부팅 설정의 마지막 `identity` 를 시작 요청에만 싣는다. 메시지 · 명령 · 상태 조회 요청에는 싣지 않는다.
- 임베드 설정 조회(`GET /api/hooks/:path/embed-config`) 응답에 `data.identityRequired` 를 더한다. 모드가 `required` 일 때만 `true` 다. 없는 경로 · DB 에러 · 인증 웹훅처럼 똑같이 답하는 경우에는 `false` 다([임베드 검증](CLE-WEBCHAT-SECURITY-ORIGIN.md#임베드-검증)).
- `identityRequired` 인데 부팅 설정에 `identity` 가 없으면 위젯은 런처를 그리지 않고 `blocked` 가 된다.
- 시작 요청이 `401 WEBCHAT_IDENTITY_INVALID` 를 받아도 `blocked` 가 된다. `blocked` 는 [웹채팅 위젯 상태](CLE-WEBCHAT-WIDGET-STATE.md#가시성profile-갱신차단)의 그 상태이고 호스트 `show` 로 풀리지 않는다. 호스트는 `shutdown` 뒤 올바른 `identity` 로 다시 `boot` 한다.
- 위젯의 차단 사유 코드(`identity_required` · `identity_invalid`)는 화면 상태를 가르는 값이다. 서버 응답의 `details.reason`(검증 실패 사유)과는 다른 값이다.
- 임베드 설정은 최대 5분 캐시된다. 모드를 바꾼 직후에는 위젯이 옛 값을 볼 수 있지만 서버 검증은 새 모드를 따른다.

### 회원이 바뀔 때

위젯 세션(sessionStorage)에 시작 때 보낸 `identity.userId` 를 함께 둔다. `identity` 없이 시작했으면 `null` 이다. `wc:boot`(첫 부팅과 재전송)를 받으면 그 `userId`(없으면 `null`)를 세션의 값과 비교한다. iframe 주소 쿼리만으로 먼저 뜬 부팅은 `identity` 를 모르므로 비교하지 않고 뒤이은 `wc:boot` 이 정한다([재로드 복원](CLE-WEBCHAT-SESSION-RESTORE.md#재로드-복원)).

| 비교 | 처리 |
|---|---|
| 같다 | 세션을 복원하거나 진행 중인 대화를 유지한다. 새 `issuedAt` · `signature` 는 다음 시작에 쓴다 |
| 다르다 | 세션을 복원하지 않는다. 확립된 대화면 이전 실행에 best-effort `cancel` 을 보내고 SSE 를 닫은 뒤 세션을 비운다. 패널이 열려 있으면 바로 새로 시작하고 접혀 있으면 다음에 열 때 시작한다 |

- 로그아웃(`userId` 에서 `null`), 로그인(`null` 에서 `userId`), 다른 회원으로 바뀜이 모두 「다르다」다.
- 호스트는 로그아웃 · 회원 변경 때 바뀐 `identity` 로 `boot` 를 다시 보내면 된다. 페이지를 새로 그리는 호스트는 새 부팅이 같은 일을 한다. `resetSession` 은 부르지 않아도 된다.
- SPA 는 24시간이 지나기 전에 새 서명을 받아 같은 `userId` 로 `boot` 를 다시 보낸다.
- 이 규칙은 [웹채팅 SDK](CLE-WEBCHAT-SDK.md#postmessage-프로토콜)의 `wc:boot` 재전송 규칙 「같은 경로면 중복 시작하지 않는다」의 예외다. `apiBase` 가 바뀐 재부팅과 같은 자리에 둔다.

## 구현 위치

- `codebase/backend/src/nodes/core/trigger-identity.ts` (입력 `identity` 타입)
- `codebase/backend/src/modules/execution-engine/expression/trigger-data.util.ts` · `codebase/backend/src/modules/execution-engine/expression/expression-resolver.service.ts` (`$trigger.identity`)
- `codebase/backend/src/modules/execution-engine/utils/sub-workflow-identity.ts` (서브 워크플로우 안의 `identity` 제거)
- `codebase/backend/src/modules/execution-engine/utils/sop-agent-engine.ts` (SOP 노드의 principal)
- `codebase/backend/src/modules/workflows/workflows.controller.ts` (수동 실행 입력의 `identity` 제거)
- `codebase/backend/src/modules/executions/executions.service.ts` (재실행 입력의 `identity` 제거)
- `codebase/backend/src/modules/hooks/embed-config.service.ts` (`identityRequired`)
- `codebase/channel-web-chat/src/lib/eia-client.ts` (시작 본문 · `isIdentityInvalidError`), `codebase/channel-web-chat/src/lib/session-store.ts` (위젯 세션 `userId`), `codebase/channel-web-chat/src/lib/widget-state.ts` (`blocked` 사유 · `IDENTITY_CHANGED`)
- `codebase/channel-web-chat/src/widget/use-boot-config.ts` (회원 비교), `codebase/channel-web-chat/src/widget/use-conversation.ts` (차단 · 시작 본문 · 대화의 회원 키), `codebase/channel-web-chat/src/widget/eia-session-helpers.ts` (`checkEmbed`), `codebase/channel-web-chat/src/widget/use-widget.ts` (부팅 출처), `codebase/channel-web-chat/src/widget/host-bridge.ts`
- `codebase/packages/web-chat-sdk/src/types.ts` (`BootIdentity`)

## Rationale

### 회원이 바뀌면 위젯이 세션을 버린다

결정일: 2026-12-03

위젯 세션은 탭이 살아 있는 동안 sessionStorage 에 남는다. 같은 탭에서 로그아웃하거나 다른 회원으로 로그인해도 이전 회원의 대화가 복원될 수 있다.

기각한 대안은 호스트가 로그아웃 때 `resetSession` 을 부르게 하는 방법이다. `resetSession` 은 `wc:command` 전용이라 설치 스크립트 호스트는 부를 수 없다. 부를 수 있는 호스트도 빠뜨리기 쉽고 빠뜨리면 다른 회원의 대화가 보인다.

### 임베드 설정에 필수 여부를 싣는다

결정일: 2026-12-03

필수 모드에서 비회원이 런처를 누른 뒤에야 차단되면 누른 런처가 바로 사라진다. 부팅 때 필수 여부를 알면 런처를 처음부터 그리지 않는다. 더 드러나는 정보는 인스턴스가 회원 전용인지 하나다. `false` 는 없는 경로에도 오므로 `false` 만으로는 경로가 있는지 알 수 없다. 시작할 때만 판단하는 안은 이 화면 문제 때문에 기각했다.

### 재실행은 고객 식별을 옮기지 않는다

결정일: 2026-12-18

재실행은 서명을 다시 받지 않는다. 옮기면 허용 시간이 지난 고객으로 소유자 도구를 부를 수 있다. 근거와 기각한 대안(서명 시각으로 다시 확인 · 그대로 복사)은 [재실행 — 정책](../CLE-EXEC/CLE-EXEC-RERUN-POLICY.md#재실행은-원본의-고객-식별을-옮기지-않는다)에 있다.

### 단일 노드 실행은 되살린 고객 식별을 지우지 않는다

결정일: 2026-12-24

SOP 노드의 principal 은 실행 입력으로만 만들므로 재실행과 달리 지난 고객으로 SOP 소유자 도구를 부를 위험이 없다. 다른 노드는 되살린 `identity.userId` 를 표현식으로 읽어 지난 고객의 ID 로 호출할 수 있다. 이 실행은 편집자 이상만 하고 편집자는 노드 설정에 그 ID 를 직접 적어 실행할 수도 있어 새로 열리는 권한은 없다. 상류 출력에서 `identity` 를 지우는 안은 대상 노드의 입력이 정상 실행과 달라져 기각했다(NERV Task `CLE-T-D1GSRM`).
