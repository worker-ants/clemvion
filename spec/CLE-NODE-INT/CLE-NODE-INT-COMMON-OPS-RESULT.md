---
id: "CLE-NODE-INT-COMMON-OPS-RESULT"
title: "통합 operation 실행 층 — 결과와 에러"
type: "design"
version: 6
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-INT-COMMON-OPS"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-INT", "CLE-NODE-INT-COMMON", "CLE-NODE-INT-COMMON-OPS"]
area: "CLE-NODE-INT"
content_hash: "13064b549c8d9ea16c593e73bccb40c303283d62a92f36860f50135e1c6b94b2"
read_as: "approved_fallback"
task: "CLE-T-BR5WZN"
source_paths: []
mirror_sha256: "67d5a4b3c3f1dea6fbcbb15047323d60283c8a4bdcef542a116dbb1f42014f4c"
etag: "sha256-8433089bdc9086d08b655ad77a6ccd01dfe4a0b1d1f76ba440a2e0e958fd26ea"
---
> 구현 상태: 구현됨 (Cafe24 · MakeShop 호출의 결과 · 에러 분류, HTTP 전송 경로의 결과 · 에러, 도구 경로 규칙, 권한 범위 판정, Cafe24 429 재전송 끄기(`rateLimitRetry` · `retryAfterMs`), 메일 서버의 거절(`refused`)이 있다)

## 개요

[통합 operation 실행 층](CLE-NODE-INT-COMMON-OPS.md)이 돌려주는 결과와 에러, 브리지 호출에 쓰는 도구 경로 규칙, 권한 범위 판정, 다시 보내기 규칙을 정한다. 인터페이스 형태와 호출자별 순서는 상위 문서 「인터페이스」가 정본이다.

## 결과와 에러

- 중단은 `ctx.signal.reason` 의 이름으로 가른다. `TimeoutError` 면 호출자가 건 시한이고 그 밖이면 취소다. 엔진의 취소 · 시간 한도 · 안전 종료 이유(`ServerAbortReason`)는 이름이 `AbortError` 다.
- 취소는 결과로 돌려주지 않는다. `isAbortErrorLike` 인 예외를 그대로 다시 던지고 활동 로그를 남기지 않는다. 노드 실행을 `cancelled` 와 `failed` 가운데 무엇으로 끝낼지는 엔진이 중단 이유로 정한다([노드 취소 「취소 에러 분류」](../CLE-EXEC/CLE-EXEC-CANCEL.md#취소-에러-분류)).
- 시한은 `OpFailure` 로 돌려준다. `code` 는 `*_TRANSPORT_FAILED`(HTTP · 웹훅은 `HTTP_TRANSPORT_FAILED`)이고 `timedOut: true` 다. 이메일의 `code` 는 `EMAIL_SEND_FAILED`, MCP 는 `MCP_TIMEOUT` 이다. 요청을 보낸 뒤면 활동 로그에 같은 코드로 한 줄 남기고 보내기 전이면 남기지 않는다. 통합의 연속 전송 실패 횟수에는 세지 않는다([통합 상태와 만료 알림](../CLE-INT/CLE-INT-STATUS.md)).
- `timedOut: true` 는 호출자 `signal` 의 `TimeoutError` 에만 붙는다. 요청 한 번의 한도 `timeoutMs` 를 넘긴 것은 지금처럼 전송 실패다. 같은 코드에 `timedOut` 없이 돌려준다(REQ-HTTP-009). Cafe24 · MakeShop 호출이면 연속 전송 실패로 센다(REQ-INTSTAT-008).
- 그 밖의 실패도 던지지 않고 `OpFailure` 로 돌려준다. `code` 는 `IntegrationError` 코드다. 공통 코드는 [통합 노드 에러 「공통 에러 코드」](CLE-NODE-INT-COMMON-ERROR.md#공통-에러-코드), 노드 코드는 [에러 코드 카탈로그 — 통합 노드](../CLE-API/CLE-API-ERRCODES-INTNODE.md)가 정본이다.
- `requestSent` 는 요청이 나갔을 수 있는지다. 실행 층이 API 클라이언트나 `fetch` 에 요청을 넘긴 뒤면 `true` 다. 연결 시점의 사설망 차단은 연결 전에 끊으므로 `false` 이고 리다이렉트 단계의 차단은 `true` 다. 클라이언트 안의 토큰 갱신 실패처럼 실제로는 나가지 않았어도 넘긴 뒤면 `true` 다. 이메일은 전송 라이브러리가 연결 단계에서 실패했다고 알리면 `false` 다([실패 분류](CLE-NODE-INT-COMMON-OPS-MSG.md#실패-분류)). MCP 는 `tools/call` 을 보낸 뒤에만 `true` 다. 연결과 목록 조회는 서버의 상태를 바꾸지 않는다([실패 분류](CLE-NODE-INT-COMMON-OPS-MCP.md#실패-분류)).
- `status` 는 상대 서버가 답한 HTTP 상태다. 재시도 끝의 429 와 재전송을 끈 429, 401 · 403 도 싣는다. 응답 없이 끝난 실패에는 없다. 이메일의 성공과 실패, MCP 의 성공에도 없다.
- `refused` 는 상대가 처리하지 않겠다고 답했는데 HTTP 상태로 옮길 수 없는 실패에만 있다. 메일 서버의 거절([실패 분류](CLE-NODE-INT-COMMON-OPS-MSG.md#실패-분류))과 MCP 서버의 거절([실패 분류](CLE-NODE-INT-COMMON-OPS-MCP.md#실패-분류)) 둘이다. 값은 `auth` · `temporary` · `permanent` 다.
- 그래서 쓰기 실패는 셋으로 갈린다. `requestSent: false` 면 나가지 않았다. `status` 나 `refused` 가 있으면 서버가 답했다. `requestSent: true` 인데 둘 다 없으면 결과를 모른다. 이 셋을 도구 결과로 옮기는 일은 [SOP 도구 실행기 — 호출](../CLE-SOP/CLE-SOP-TOOL-CALL.md)이 정한다.
- `run` 은 `acquire` 의 실패도 결과로 돌려준다. `acquire` 가 돌려준 `OpFailure` 는 그대로 낸다. `acquire` 가 `IntegrationError` 를 던지면 그 코드를, 그 밖의 예외면 `INTEGRATION_CALL_FAILED` 를 싣는다. 모두 `requestSent: false` 이고 활동 로그는 남기지 않는다. `acquire` 중의 중단은 위 규칙대로다.
- `OpFailure` 에는 `IntegrationError` 와 같이 통합 · 자격 증명을 싣지 않는다. `response` 에는 외부 API 가 돌려준 에러 본문만 싣는다.
- `details` 는 노드 출력 `error.details` 에 더할 서비스 사실(상태 코드, 재시도 횟수, 상대 에러 코드)이고 `meta` 는 응답 헤더의 호출 한도 값이다.
- `fromResponse: true` 는 클라이언트가 예외 없이 2xx 밖의 응답을 돌려준 실패다. 이때 `response` 는 응답 본문이다. 브리지는 이 실패를 응답 본문을 담은 도구 결과로, 다른 실패를 `error` 를 담은 도구 결과로 옮긴다.
- `invalidInput` 은 `validate` 가 필수 필드 · 조건부 제약에서 거절한 입력이다. 빠진 필드 목록(`missing`)이나 어긴 제약 문장(`violation`)을 싣는다. MCP 는 규격 사본과 맞지 않는 인자에 싣는다. 브리지는 이 값으로 도구 결과를 만든다. 페이지 입력 거절에는 싣지 않는다.
- `unclassified: true` 는 API 클라이언트가 분류하지 못한 예외다. 실행 층은 이 예외를 서버 경고 로그에 남긴다.
- HTTP 전송 경로는 2xx 밖의 응답(따라가지 않은 3xx 포함)을 실패로 돌려주고 `status` · `response`(응답 본문) · 가린 응답 헤더를 싣는다. `fromResponse` 는 붙이지 않는다. 응답에는 응답 헤더를 받기까지, 실패에는 실패가 정해지기까지 걸린 시간(`durationMs`)을 싣는다. 실패의 `details` 에는 자격 증명을 가린 URL 과 method 가 늘 있다.

### 도구 경로 규칙

`ctx.rules` 가 `'tool'` 이면 아래 세 곳의 코드만 도구 경로 규칙으로 낸다. 메시지 · `status` · `response` · `details` 는 노드 규칙과 같다. 활동 로그 행의 `error.code` 도 이 코드다.

| 일 | 노드 규칙(`'node'`) | 도구 경로 규칙(`'tool'`) |
| --- | --- | --- |
| 쇼핑몰 식별자 형식 | `send` 가 보기 전에 보고 `*_INVALID_*` 로 막는다 | 보지 않는다 |
| 2xx 밖의 응답 | 404 · 422 · 5XX · 그 밖은 4XX | 401 · 403 은 `*_AUTH_FAILED`, 429 는 `*_RATE_LIMITED`. 나머지는 노드 규칙과 같다 |
| 클라이언트 예외 | 인증 · 한도 · 전송 실패, 불완전한 자격 증명, `IntegrationError` 마다 코드가 있고 분류되지 않은 예외는 `*_TRANSPORT_FAILED` | 인증 · 한도 · 전송 실패는 같은 코드다. 나머지는 모두 `*_CALL_FAILED` |

- 기본값은 `'node'` 다. Cafe24 · MakeShop 노드와 SOP 실행기는 넘기지 않는다. 브리지만 `'tool'` 을 넘긴다.
- `begin` · `validate` · `attach` 의 실패, 조립의 `INTEGRATION_CALL_FAILED`, 시한 결과는 두 규칙이 같다.
- `*_CALL_FAILED` 는 브리지의 도구 결과와 활동 로그 행에만 나온다. 노드 출력에는 나오지 않는다.

## 권한 범위

- `describe(…).requiredScope` 는 operation 의 권한 범위 이름이다. 메타데이터의 `scopeForOperation` 을 그대로 쓴다.
- `scopeStatus` 는 통합 자격 증명의 `scopes` 목록에 그 이름이 있으면 `granted`, 없으면 `missing`, 목록이 없으면 `unknown` 이다. 모르는 operation 은 `missing` 이다.
- 판정은 순수 함수 하나(`_ops/scope-status.ts`)에 둔다. 브리지의 `extractGrantedScopes` 를 옮긴 것이다. 실행 층 인스턴스가 없는 설정 시점 경로(저장할 때의 도구 payload 경고)도 같은 함수를 쓴다.
- `send` 와 `run` 은 권한 범위를 보지 않는다. 노드는 지금처럼 보내고 403 을 분류한다.
- 브리지 `buildTools` 는 지금처럼 Cafe24 operation 가운데 `granted` 가 아닌 것을 도구에서 뺀다. 목록이 없는 통합(`unknown`)은 도구가 없다. MakeShop 은 거르지 않는다.
- SOP 실행기는 `acquire` 안에서 이 값을 보고 `missing` 이면 실패를 돌려준다. 처리 규칙은 [SOP 도구 실행기 「권한 범위 확인」](../CLE-SOP/CLE-SOP-TOOL-SERVICE.md#권한-범위-확인)이 정한다.

## 다시 보내기

- 실행 층은 쓰기 호출을 스스로 다시 보내지 않는다. HTTP 전송 경로와 이메일 · 웹훅 · MCP 에도 자동 재전송이 없다. 리다이렉트를 따라가는 요청은 재전송이 아니다.
- Cafe24 · MakeShop 클라이언트가 401 에 토큰을 갱신하고 한 번 다시 보내는 것은 쓰기에도 둔다.
- 두 클라이언트는 메서드와 상관없이 429 에 기다렸다가 최대 2번 다시 보낸다(`MAX_RATE_LIMIT_RETRIES`). 노드 · 브리지와 읽기 호출은 지금처럼 다시 보낸다.
- `ctx.rateLimitRetry` 가 `'off'` 면 Cafe24 클라이언트는 429 에 다시 보내지 않고 그 429 를 실패(`status: 429`)로 돌려준다. 이 실패의 `code` 는 재시도 끝의 429 와 같은 `CAFE24_RATE_LIMITED` 다([에러 코드 카탈로그 — 통합 노드](../CLE-API/CLE-API-ERRCODES-INTNODE.md)). `Retry-After` 는 밀리초로 바꿔 `retryAfterMs` 에 싣는다. 읽지 못하거나 음수면 싣지 않는다. 기본값은 `'on'` 이다.
- SOP 실행기는 Cafe24 바인딩의 쓰기 호출(쓰기 계약이거나 `effect` 가 쓰기인 operation)에 `rateLimitRetry: 'off'` 를 넘긴다([SOP 도구 실행기 「Cafe24 쓰기 계약」](../CLE-SOP/CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)).
- MakeShop 클라이언트에는 이 옵션이 없다. SOP 실행기가 MakeShop 쓰기 계약을 막고 있어 쓸 곳이 없다([1단계 범위](../CLE-SOP/CLE-SOP-TOOL-SERVICE.md#1단계-범위)).

## 구현 위치

- `codebase/backend/src/nodes/integration/_ops/integration-ops.ts` (결과 · 에러 분류와 도구 경로 규칙)
- `codebase/backend/src/nodes/integration/_ops/cafe24-operation.ts` (Cafe24 클라이언트 예외와 상태 코드 분류, 429 재전송 끄기 전달과 `retryAfterMs`)
- `codebase/backend/src/nodes/integration/_ops/makeshop-operation.ts` (MakeShop 클라이언트 예외와 상태 코드 분류)
- `codebase/backend/src/nodes/integration/_ops/scope-status.ts` (권한 범위 판정)
- `codebase/backend/src/nodes/integration/_ops/http-operation.ts` (HTTP 전송 경로의 결과 · 에러와 시한 · 취소 가르기)
- `codebase/backend/src/nodes/integration/_ops/smtp-failure.ts` (SMTP 실패의 `requestSent` 와 `refused`)
- `codebase/backend/src/nodes/integration/_ops/mcp-failure.ts` (MCP 실패의 코드 · `requestSent` · `refused`)
- `codebase/backend/src/nodes/integration/_ops/op-deadline.ts` (호출자 시한과 취소 가르기)
- `codebase/backend/src/nodes/integration/_ops/service-adapter.ts` (서비스 어댑터의 `call` 이 받는 429 재전송 끄기 옵션)
- `codebase/backend/src/nodes/integration/cafe24/cafe24-api.client.ts` (Cafe24 클라이언트의 429 재전송과 `rateLimitRetry: 'off'`)
- `codebase/backend/src/shared/utils/retry-after.ts` (`Retry-After` 헤더를 밀리초로 바꾸기)

## Rationale

### 시한은 결과로 돌려주고 취소는 다시 던진다

결정일: 2026-12-03

- SOP 실행기는 쓰기 호출이 시한에 걸렸을 때 요청이 나갔는지 알아야 나가지 않은 호출과 결과를 모르는 호출을 가른다. 다시 던지면 이 사실을 잃는다.
- 시한에 걸린 요청도 나간 외부 호출이다. 노드의 호출당 시간 한도 초과도 지금 활동 로그에 남는다.
- 엔진이 싣는 중단 이유는 모두 `AbortError` 라서 `TimeoutError` 로 가르면 노드와 브리지 동작은 바뀌지 않는다.
- 시한은 호출자가 정한 값이라 외부 서비스 장애로 세지 않는다. 세면 짧은 시한 몇 번으로 멀쩡한 통합이 `error(network)` 가 된다.
- 기각한 안: 시한도 다시 던진다(위 첫째 · 둘째 이유).
- 기각한 안: SOP 가 `timeoutMs` 로 시한을 건다. `timeoutMs` 는 요청 한 번의 한도라 429 대기와 재시도를 묶지 못한다.
- `timeoutMs` 초과는 상대가 요청 한 번의 한도 안에 답하지 않은 것이다. 외부 서비스 문제일 수 있어서 `timedOut` 을 붙이지 않고 지금처럼 전송 실패로 센다.

### 통합 얻기 실패도 결과로 돌려준다

결정일: 2026-12-03

- 호출자는 취소 말고는 실패를 결과 하나로 다룬다. 통합 얻기 실패만 예외로 오면 SOP 실행기가 같은 분류를 두 경로에 둬야 한다.
- `acquire` 가 `OpFailure` 를 돌려줄 수 있으면 호출자의 거절(권한 범위 등)을 예외 없이 자기 코드로 싣는다.
- 기각한 안: `acquire` 실패를 그대로 던진다.

### 권한 범위는 판정 값만 준다

결정일: 2026-12-03

- 노드는 지금 권한 범위를 보지 않고 보낸다. `send` 가 막으면 노드 동작이 바뀐다.
- 자격 증명에 `scopes` 목록이 없을 때 브리지는 operation 을 빼고 SOP 실행기는 확인을 건너뛴다. 처리가 호출자마다 달라서 실행 층은 `granted` · `missing` · `unknown` 만 준다.
- 기각한 안: `run` 이 권한 범위가 없으면 막는다.

### 쓰기는 실행 층에서도 다시 보내지 않는다

결정일: 2026-12-03

- SOP 실행기의 호출 기록은 실행 층 밖에 있어서 실행 층이 다시 보낸 요청을 막지 못한다([SOP 도구 실행기 — 호출](../CLE-SOP/CLE-SOP-TOOL-CALL.md)).
- 401 갱신 뒤 재전송은 상대가 인증 단계에서 거절한 요청이라 처리되지 않았다. 그래서 예외로 둔다.
- 노드와 브리지는 바꾸지 않는다. 노드 문서가 429 재시도를 요구하고 그 호출에는 호출 기록이 없다.
- 처음 판은 SOP 실행기가 두 서비스의 쓰기 계약을 막았다. 지금은 Cafe24 쓰기를 아래 옵션으로 지킨다([1단계 범위](../CLE-SOP/CLE-SOP-TOOL-SERVICE.md#1단계-범위)).
- 기각한 안: SOP 실행기의 쓰기 호출에도 노드처럼 429 재전송을 둔다. 호출 기록이 보지 못하는 전송이 생긴다.

### 429 재전송 끄기는 호출하는 쪽이 고른다

결정일: 2026-12-04

- 클라이언트의 429 재전송은 SOP 호출 기록 밖에서 나간다. 쓰기라면 같은 요청이 두 번 접수될 수 있다.
- 노드 · 브리지의 지금 동작은 바꾸지 않는다(위 결정과 같은 까닭). 그래서 `rateLimitRetry: 'off'` 를 넘긴 호출만 다시 보내지 않는다.
- 이 옵션은 처음에 SOP 2단계로 미뤘다. 1단계에서 Cafe24 쓰기를 열면서 Cafe24 클라이언트에만 먼저 더한다.
- 기각한 안: 쓰기 전체에서 429 재전송을 끈다. 기존 노드 동작이 바뀐다.

### 도구 경로 규칙은 실행 층이 쓴다

결정일: 2026-12-05

브리지의 도구 결과와 활동 로그 행에는 노드와 다른 코드가 나간다. 401 · 403 · 429 응답, 인증 · 한도 · 전송 실패 밖의 예외(`*_CALL_FAILED`), 쇼핑몰 식별자 형식을 보지 않는 것이다. 3단계는 이 코드를 바꾸지 않는다. LLM 이 보는 도구 결과 형식은 이 전환의 범위 밖이다. 그래서 호출하는 쪽이 `rules: 'tool'` 을 골라 넘기고 실행 층이 그 규칙으로 분류하고 기록한다.

- 처음 판(v4)은 실행 층이 노드 코드만 내고 브리지가 `unclassified` 를 보고 `*_CALL_FAILED` 로 바꾼다고 적었다. 고정 테스트를 맞춰 보니 브리지 코드는 분류되지 않은 예외만이 아니라 401 · 403 · 429 응답과 불완전한 자격 증명 예외 · `IntegrationError` 에도 갈렸다. 그 코드는 실행 층이 쓰는 활동 로그 행에도 들어간다.
- `rules` 는 `rateLimitRetry` 처럼 호출하는 쪽이 고르는 옵션이다. 실행 층은 호출자가 누구인지 보지 않고 받은 규칙으로 코드를 고른다. 기록 조건 · 기록 시점 · 기록을 기다리는 방식은 두 규칙이 같다. [MCP 클라이언트 — 에러 처리](../CLE-INT/CLE-INT-MCP-ERROR.md#내부-mcp-브리지의-활동-로그는-실행-층이-쓴다)가 기각한 「브리지 호출만 기록을 기다리지 않는다」 같은 기록 방식의 분기는 두지 않는다.
- `rules` 는 호출 순서를 고르지 않는다. 고르는 것은 코드 표와 쇼핑몰 식별자 형식 확인 여부뿐이고 값이 둘이라 조합이 늘지 않는다. 그래서 [통합 operation 실행 층 「고정 순서 대신 단계로 나눈 호출 객체를 둔다」](CLE-NODE-INT-COMMON-OPS.md#고정-순서-대신-단계로-나눈-호출-객체를-둔다)가 기각한 순서 플래그와 다르다.
- 기각한 안: 브리지가 실행 층 결과의 코드를 바꾼다. 실행 층이 쓴 활동 로그 행에는 노드 코드가 남아 행과 도구 결과의 코드가 갈린다.
- 기각한 안: 브리지 코드를 노드 코드로 맞춘다. LLM 이 보는 도구 결과가 바뀐다.
- 기각한 안: 브리지가 활동 로그를 직접 쓴다. 기록 규칙이 다시 두 벌이 된다.
