---
id: "CLE-NODE-INT-COMMON-OPS-MSG"
title: "통합 operation 실행 층 — 이메일 · 웹훅 대상"
type: "design"
version: 5
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-INT-COMMON-OPS"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-INT", "CLE-NODE-INT-COMMON", "CLE-NODE-INT-COMMON-OPS"]
area: "CLE-NODE-INT"
content_hash: "53945144ba19f0ff1f0414a2b4d0aac311940b60ff25f230221cfb7416476d05"
read_as: "approved_fallback"
task: "CLE-T-6ZE6TF"
source_paths: []
mirror_sha256: "ebafdec08bb75c9aa9437ff62f89b1bed6ab2d366eac7a6d3e26412b63cb3e7c"
etag: "sha256-72da8dce6677a788a30f1a9b9e953c74e71d6435192e50935910c5135af87bd6"
---
> 구현 상태: 구현됨

## 개요

[통합 operation 실행 층](CLE-NODE-INT-COMMON-OPS.md)이 이메일 한 통과 웹훅 통합 요청 하나를 보내는 규칙을 정한다. 인터페이스 형태와 호출자별 순서는 상위 문서가 정본이다.

- 이메일 대상은 [Send Email 노드](CLE-NODE-EMAIL.md)와 [SOP 도구 실행기](../CLE-SOP/CLE-SOP-TOOL.md)가 쓴다.
- 웹훅 대상은 SOP 도구 실행기만 쓴다. 워크플로우에는 웹훅을 보내는 노드가 없다.

이 문서의 「웹훅」은 웹훅 통합(`service_type=webhook`)으로 밖에 보내는 요청이다. 워크플로우를 시작하는 [웹훅](../CLE-TRIG/CLE-TRIG-WEBHOOK.md) 트리거와 다르다.

SOP 쪽 규칙(바인딩 값, 받는 주소의 출처, 도구 결과)은 [이메일 · 웹훅 바인딩](../CLE-SOP/CLE-SOP-TOOL-SERVICE-MSG.md)이 정한다.

## 대상 형식

```ts
type EmailOpTarget = {
  service: 'email';
  message: {
    to: string[]; cc?: string[]; bcc?: string[];
    subject: string; text?: string; html?: string;
    attachments?: EmailAttachment[]; messageId?: string;
  };
};

type WebhookOpTarget = {
  service: 'webhook';
  body: Record<string, unknown>;
  idempotencyKey?: string;
  readResponseBody: boolean;
};
```

- 두 대상의 `effect` 는 늘 쓰기다. `declaredEffect` 는 두지 않는다.
- 보내는 주소 · 웹훅 URL · 메서드 · 기본 헤더 · 서명 키는 대상에 싣지 않는다. 붙인 통합에서만 읽는다.
- `dryRun` 이 `writes` 나 `all` 이면 보내지 않는다. `wouldHaveCalled` 에는 이메일이면 `to` 와 `subject` 만, 웹훅이면 본문 앞부분 200자(`bodyPreview`)만 싣는다. 메일 본문은 싣지 않는다.
- 활동 로그에 실패를 남기면 통합의 `last_error` 도 고친다. 통합 상태와 연속 전송 실패 카운터는 고치지 않는다. 카운터는 Cafe24 · MakeShop 호출에만 있다. 401 · 403 응답이 통합 상태를 바꾸는 범위는 아직 정하지 않았다([통합 상태와 만료 알림 「미결 사항」](../CLE-INT/CLE-INT-STATUS.md#미결-사항)).

## 이메일

### 보내는 순서

1. `validate` 는 `to` 가 비었는지 본다. 비었으면 `EMAIL_NO_RECIPIENTS`(`requestSent: false`)다.
2. `attach` 는 통합 유형(`email`)과 연결 상태를 본다. 활동 로그의 `path` 는 이때부터 SMTP host 다.
3. `send` 는 자격 증명 완전성(`INTEGRATION_INCOMPLETE`), SMTP host 의 사설망 차단(`EMAIL_HOST_BLOCKED`) 순으로 본다. 그 뒤 통합의 `default_from` 으로 메일 한 통을 보내고 활동 로그에 한 줄 남긴다.

- 사설망 차단은 보내기 전에 한 번, 소켓을 연결할 때 한 번 더 본다. 두 차단 모두 `requestSent: false` 다. 판정 원문은 서버 경고 로그에만 남긴다([사설망 차단](CLE-NODE-INT-COMMON-ERROR.md#사설망-차단)).
- `messageId` 를 넘기면 그 값을 `Message-ID` 헤더로 쓴다. 넘기지 않으면 전송 라이브러리가 만든다. Send Email 노드는 넘기지 않는다.
- 파일 경로와 URL 로 첨부를 읽는 기능은 늘 끈다.
- `ctx.signal` 을 넘기면 중단할 때 그 메일을 보내던 연결 하나만 닫는다. 같은 풀의 다른 전송은 이어진다. 끊긴 메일은 다시 보내지 않는다.
- Send Email 노드는 `ctx.signal` 을 넘기지 않는다. 노드의 취소 규칙은 [Send Email 노드](CLE-NODE-EMAIL.md)가 정한다.

### SMTP 연결 풀

- SMTP 연결 풀은 실행 층 인스턴스마다 하나다. 통합마다 연결을 다시 쓰고 자격 증명이 바뀌면 새로 만든다.
- 풀은 속도만 바꾼다. 어느 인스턴스로 보내도 결과는 같다.
- 서버를 내릴 때 공용 인스턴스의 풀을 닫는다. Send Email 노드 핸들러가 직접 만든 인스턴스의 풀은 핸들러의 `shutdown()` 이 닫는다. 서버를 내릴 때 이 메서드를 부르지는 않는다. 옮기기 전과 같고 연결은 프로세스가 끝나면서 끊긴다.
- 전송 라이브러리는 메시지를 한 바이트도 보내기 전에 끊긴 연결에서만 새 연결로 다시 시도한다. 메시지를 보내기 시작한 뒤에는 다시 보내지 않는다.

### 성공 응답

- 받는 주소 가운데 하나라도 서버가 받으면 성공이다.
- `body` 는 `{ messageId, accepted, rejected }` 다. `accepted` 와 `rejected` 는 주소 목록이다.
- 응답에 `status` 가 없다. SMTP 응답 코드는 HTTP 상태가 아니다.

### 실패 분류

코드는 `EMAIL_SEND_FAILED` 하나다. `EMAIL_NO_RECIPIENTS` · `EMAIL_HOST_BLOCKED` 와 통합 확인 · 자격 증명 코드만 따로 있다. 사설망 차단 검사가 고장 나면 노드와 같은 고정 문구를 쓴다. 어느 실패인지는 `requestSent` 와 `refused` 로 가른다.

`refused` 는 상대 서버가 메시지를 처리하지 않겠다고 답했다는 뜻이다. 값은 `auth` · `temporary` · `permanent` 다. 이 값이 있으면 메일은 접수되지 않았다.

| 실패 | `requestSent` | `refused` |
| --- | --- | --- |
| host 를 찾지 못함, 연결 거부, 연결 · 인사말 · TLS 전환 시한 초과 | `false` | 없음 |
| 인사말 · `EHLO` · `HELO` 를 서버가 거절함, TLS 를 맺지 못함 | `false` | 없음 |
| 사설망 차단, 사설망 차단 검사의 고장(보내기 전 · 연결할 때) | `false` | 없음 |
| 로그인 거절(응답 코드가 5xx 이거나 없음) | `true` | `auth` |
| 로그인 임시 거절(4xx) | `true` | `temporary` |
| 보내는 주소 거절, 받는 주소 전부 거절, 본문 보내기 전 거절, 본문을 받은 뒤 거절(4xx) | `true` | `temporary` |
| 같은 단계의 5xx 거절, 서버가 알린 크기 한도를 넘음, 전송 라이브러리가 주소를 거절함 | `true` | `permanent` |
| 받는 주소가 여럿이고 임시 거절과 영구 거절이 섞여 전부 거절됨 | `true` | `temporary` |
| 응답 없이 끊김, 연결한 뒤 응답 시한 초과, 어느 단계인지 알 수 없는 421 | `true` | 없음 |
| 호출자 시한(`timedOut: true`)이 전송을 시작한 뒤에 걸림 | `true` | 없음 |
| 호출자 시한이 전송을 시작하기 전에 걸림 | `false` | 없음 |
| 그 밖의 예외 | `true` | 없음 |

- 전송 라이브러리의 에러만으로 단계를 알 수 없으면 `requestSent: true` 로 둔다. 접수됐을 수 있는 메일을 나가지 않았다고 보지 않는다.
- 자격 증명이 풀리지 않거나 통합이 없는 실패는 다른 서비스와 같다([결과와 에러](CLE-NODE-INT-COMMON-OPS-RESULT.md#결과와-에러)).
- 실행 층은 이메일을 다시 보내지 않는다.
- Send Email 노드는 `requestSent` 와 `refused` 를 출력에 싣지 않는다. 노드의 에러 코드는 그대로다.

## 웹훅

### 요청 만들기

| 부분 | 값 |
| --- | --- |
| URL | 통합의 `url` |
| 메서드 | 통합의 `method`(`POST` · `PUT` · `PATCH`). 없으면 `POST` |
| 본문 | `body` 를 `JSON.stringify` 한 문자열 |
| 기본 헤더 | 통합의 `default_headers` |
| `Content-Type` | `application/json` |
| `Idempotency-Key` | `idempotencyKey` 를 넘겼을 때 그 값 |
| 서명 헤더 | `signing_secret` 이 있을 때. 이름은 `signature_header`(없으면 `X-Signature`) |

- 이름이 같으면 아래 세 헤더가 기본 헤더를 덮는다. 대소문자는 가리지 않는다.
- 서명 값은 `t=<유닉스 초>,v1=<16진수>` 다. `{유닉스 초}.{본문}` 을 `signing_secret` 으로 HMAC-SHA256 한 값이고 외부 알림의 서명과 같은 함수로 만든다([EIA 알림 웹훅 — 서명과 발송](../CLE-IX/CLE-EIA-NOTIFY-DELIVERY.md#헤더와-서명)). 본문은 실제로 보내는 문자열 그대로다.
- 서명 헤더 이름이 `Content-Type` 이나 `Idempotency-Key` 와 같거나 서명 헤더 · 기본 헤더에 HTTP 헤더로 쓸 수 없는 문자가 있으면 보내지 않고 `INTEGRATION_INCOMPLETE`(`requestSent: false`)를 돌려준다. `url` 이 없거나 `http` · `https` 가 아닌 경우, `url` 에 사용자 정보(`user:pass@`)가 든 경우, `method` 가 위의 셋이 아닌 경우도 같다.
- `fetch` 가 보내기 전에 거절하는 헤더도 `INTEGRATION_INCOMPLETE`(`requestSent: false`)다. `Transfer-Encoding` · `Keep-Alive` · `Upgrade` · `Expect`, 토큰 목록이 아닌 `Connection`, 숫자가 아닌 `Content-Length` 가 여기에 든다. 서명 값은 토큰 목록도 숫자도 아니어서 여섯 이름 모두 서명 헤더로 쓸 수 없다.
- 기본 헤더의 `Content-Length` 가 본문의 바이트 수와 다르면 보내지 않고 같은 코드로 끝낸다. 본문이 있어야 알 수 있어서 통합의 연결 테스트에서는 걸리지 않는다.

### 보내기와 응답

- 전송은 HTTP 전송 경로와 같은 코드를 쓴다. 사설망 차단(`HTTP_BLOCKED`), 요청 한도 30초, 시한과 취소 규칙이 HTTP 와 같다.
- 리다이렉트는 따라가지 않는다. 3xx 는 `HTTP_4XX` 실패이고 `status` 를 싣는다.
- 자동으로 다시 보내지 않는다. 429 도 다시 보내지 않고 `Retry-After` 를 밀리초로 바꿔 `retryAfterMs` 에 싣는다. 바꾸는 규칙은 [HTTP 바인딩](../CLE-SOP/CLE-SOP-TOOL-SERVICE-HTTP.md)과 같다.
- `readResponseBody: false` 면 응답 본문을 읽지 않고 버린다. 2xx 면 성공이고 `body` 는 빈 객체다.
- `readResponseBody: true` 면 2xx 응답 본문을 글자로 읽어 `body` 에 싣는다. JSON 으로 읽는 일은 호출자가 한다.
- 실패 응답의 본문은 읽지 않는다.
- 실패의 `details` 와 메시지에는 URL 의 origin 만 싣는다. 경로와 질의는 싣지 않는다.
- 활동 로그의 `api` 는 메서드와 host 다. 경로는 남기지 않는다.

## 구현 위치

- `codebase/backend/src/nodes/integration/_ops/email-operation.ts` (이메일 대상의 단계와 활동 로그)
- `codebase/backend/src/nodes/integration/_ops/email-transport.ts` (SMTP 연결 풀)
- `codebase/backend/src/nodes/integration/_ops/smtp-failure.ts` (SMTP 실패 분류)
- `codebase/backend/src/nodes/integration/_ops/webhook-operation.ts` (웹훅 요청 조립과 전송)
- `codebase/backend/src/nodes/integration/_ops/webhook-settings.ts` (웹훅 통합의 저장된 값 읽기와 보내기 전 검사. 통합의 연결 테스트와 함께 쓴다)
- `codebase/backend/src/nodes/integration/_ops/http-transport.ts` (웹훅과 HTTP 전송 경로가 함께 쓰는 전송 코드)
- `codebase/backend/src/modules/external-interaction/notification-signature.util.ts` (외부 알림과 함께 쓰는 서명 함수)
- `codebase/backend/src/nodes/integration/send-email/send-email.handler.ts` (이메일 대상을 쓰는 노드)

## Rationale

### Send Email 노드와 SOP 가 같은 전송 코드를 쓴다

결정일: 2026-12-25

- 사설망 차단 · 자격 증명 확인 · 활동 로그 규칙을 두 벌로 두면 한쪽만 고치는 일이 생긴다. Cafe24 · MakeShop 에서 이미 겪었다([통합 operation 실행 층을 하나로 둔다](CLE-NODE-INT-COMMON-OPS.md#통합-operation-실행-층을-하나로-둔다)).
- 노드의 출력 · 포트 · 에러 코드 · 활동 로그는 바꾸지 않는다. 기존 노드 테스트가 기대를 고치지 않고 통과해야 한다.
- 기각: SOP 실행기가 노드 핸들러를 부르는 안. 핸들러는 노드 출력 모양과 평가 전 설정에 묶여 있다.

### 거절은 `status` 대신 `refused` 에 싣는다

결정일: 2026-12-25

- SMTP 응답 코드 550 과 HTTP 상태 550 은 뜻이 다르다. `status` 에 실으면 상태 코드로 분류하는 호출자가 5xx 쓰기를 결과 모름으로 본다.
- SMTP 의 4xx · 5xx 응답은 메시지를 받지 않았다는 확답이다. 나가지 않은 것과 같이 다시 해도 두 번 가지 않는다.
- 분류표는 전송을 아는 실행 층에 둔다. 호출자는 세 값만 본다.
- 기각: 단계마다 에러 코드를 새로 만드는 안. 노드의 에러 코드가 바뀌어 워크플로우 분기가 깨진다.
- 기각: 거절을 `requestSent: false` 로 돌려주는 안. 서버에 연결해 로그인이나 주소를 보낸 뒤라 사실과 다르고 로그인 · 임시 · 영구 거절을 가를 수 없다. `EHLO` 까지의 거절은 보낸 내용이 없어 `false` 로 둔다.

### 단계를 알 수 없는 끊김은 결과 모름이다

결정일: 2026-12-25

- 본문을 다 보낸 뒤 응답을 받기 전에 끊기면 서버가 접수했는지 알 수 없다. 전송 라이브러리의 에러는 이 경우와 그 앞 단계의 끊김을 가르지 않는다.
- 나가지 않았다고 보면 다시 보내서 메일이 두 통 갈 수 있다.
- 기각: 에러 문구로 단계를 추측하는 안. 라이브러리 버전이 바뀌면 조용히 틀린다.

### SMTP 연결 풀은 실행 층 인스턴스마다 둔다

결정일: 2026-12-25

- 풀은 Send Email 노드 핸들러에 있었다. 전송 코드를 실행 층으로 옮기면서 함께 옮겼다.
- 그 전까지 실행 층에는 상태가 없었다. 풀이 생겨도 인스턴스마다 결과는 같다. 보낼 때마다 자격 증명을 견주고 메일의 내용은 풀에 남지 않는다.
- 기각: 풀을 모듈 전역에 하나만 두는 안. 노드와 SOP 가 연결 수 한도를 나눠 쓰게 되고 테스트끼리 연결이 섞인다.

### 이메일 전송은 호출자가 신호를 넘길 때만 끊는다

결정일: 2026-12-25

- [노드 취소](../CLE-EXEC/CLE-EXEC-CANCEL.md)는 진행 중인 메일을 끊지 않기로 했다. `transporter.close()` 는 풀 전체를 닫아 메일이 일부만 가거나 두 번 갈 수 있어서다. 노드는 이 결정을 그대로 따른다.
- SOP 도구 호출에는 시한이 있다. 끊지 않으면 실행기가 시한을 넘겨 기다린다.
- 신호로 끊으면 그 메일을 보내던 연결만 닫힌다. 결과는 `requestSent: true` 인 결과 모름이고 실행기는 다시 보내지 않는다. 그래서 두 번 가지 않는다.

### 웹훅은 경로를 기록에 남기지 않는다

결정일: 2026-12-25

- 받는 쪽이 URL 경로에 비밀 토큰을 넣는 웹훅 서비스가 많다. 활동 로그와 에러 메시지는 통합을 고칠 수 없는 구성원도 본다.
- host 만 있어도 어느 서버를 불렀는지 알 수 있고 통합 하나에 URL 이 하나라 경로로 가를 것이 없다. SMTP 도 host 만 남긴다.
- 기각: HTTP 와 같이 `host` + 경로를 남기는 안.

### 보낼 수 없는 헤더는 보내기 전에 거른다

결정일: 2026-12-26

- `fetch` 가 거절하면 요청은 나가지 않는다. 그런데 전송 실패(`requestSent: true`)로 끝나서 쓰기 도구의 결과를 알 수 없게 된다.
- 연결 테스트는 기본 헤더를 싣지 않는다. 미리 거르지 않으면 테스트는 성공하고 발송은 늘 실패한다. `Content-Length` 가 본문 길이와 다른 경우만 이 상태로 남는다.
- 이름만 보고 거르는 것은 `fetch` 가 값과 상관없이 거절하는 넷뿐이다. `Connection` 과 `Content-Length` 는 `fetch` 가 거절하는 값일 때만 거른다. 지금 나가는 헤더를 새로 막지 않는다.
- 기각: `Content-Length` 를 이름으로 막는 안. 길이가 맞으면 정상으로 나간다.

### 웹훅 3xx 는 따라가지 않는다

결정일: 2026-12-25

- 서명한 본문이 통합에 적지 않은 주소로 간다. 301 · 302 를 따라가면 `POST` 가 `GET` 으로 바뀌어 본문이 빠진다.
- 받는 쪽이 주소를 옮기면 통합의 URL 을 고친다.
- 기각: 같은 origin 안의 리다이렉트만 따라가는 안. 쓰기 요청이 두 번 나갈 수 있고 호출 기록은 한 번만 남는다.
