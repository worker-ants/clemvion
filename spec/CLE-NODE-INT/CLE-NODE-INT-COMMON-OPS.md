---
id: "CLE-NODE-INT-COMMON-OPS"
title: "통합 노드 공통 — 통합 operation 실행 층"
type: "design"
version: 4
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-INT-COMMON"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-INT", "CLE-NODE-INT-COMMON"]
area: "CLE-NODE-INT"
content_hash: "7067284107e55081da65c25d9d5f2afac73b702ce75cda93ed7004bc40e00dff"
read_as: "approved_fallback"
task: "CLE-T-N08NBB"
source_paths: []
mirror_sha256: "1052bb39823b274f8a347142238847eb88cd5f7dedc98ab1d28ab392980390ad"
etag: "sha256-44370596b0966b315800d1c0523e2e8a2e7171d9df200ac8df2dd668b1a9aa70"
---
> 구현 상태: 부분 구현 (1단계 고정 테스트와 2단계 실행 층 · 노드 전환만 있다. 3~6단계는 미구현)

## 개요

이 문서는 통합의 operation 하나를 부르는 일을 한 곳에 모은 호출 층(이하 「실행 층」)의 경계 · 인터페이스 · dry-run 판정 · 옮기는 순서를 정한다. [통합 노드 공통](CLE-NODE-INT-COMMON.md)의 하위 설계 문서다.

실행 층을 쓰는 곳은 넷이다.

- Cafe24 · MakeShop 통합 노드([Cafe24 노드](CLE-NODE-CAFE24.md), [MakeShop 노드](CLE-NODE-MAKESHOP.md))
- AI 에이전트 브리지. Cafe24 · MakeShop operation 을 AI 에이전트 도구로 내놓는 도구 프로바이더다([MCP 도구](../CLE-INT/CLE-INT-MCP-TOOLS.md), [Cafe24 메타데이터 — 내부 MCP 브리지 매핑](CLE-C24-META-MCP)).
- [SOP 도구 실행기](../CLE-SOP/CLE-SOP-TOOL.md). 실행기 7단계 가운데 「공통 실행 층 호출」 단계가 이 층을 부른다.
- [HTTP Request 노드](CLE-NODE-HTTP.md)의 전송 경로

요구사항 번호는 두지 않는다. 노드 출력 · 에러 코드 · 활동 로그 규칙은 지금처럼 각 노드 문서와 [핸들러 계약](CLE-NODE-INT-COMMON-HANDLER.md) · [통합 노드 에러](CLE-NODE-INT-COMMON-ERROR.md)가 정한다. 이 문서는 그 동작을 코드 한 벌로 모으는 구조를 정한다.

범위 밖:

- 다른 통합 노드(Send Email · Database Query 등)는 6단계 계약을 지금처럼 직접 쓴다.
- 외부 MCP 서버 도구(`tools/call`)는 이 층을 거치지 않는다. dry-run 에서 늘 모의 응답으로 대신하는 규칙도 그대로다.
- AI 에이전트가 통합을 일반 도구로 쓰는 일은 따로 정한다(NERV Task `CLE-T-AMS5S2`).
- SOP 2단계 이후의 바인딩 종류는 [SOP 에이전트 「범위 밖」](../CLE-SOP/CLE-SOP.md#범위-밖)이 다룬다.

## 지금 구조

경로는 `codebase/backend/src/nodes/` 아래다. API 클라이언트 `Cafe24ApiClient.call` · `MakeshopApiClient.call`(토큰 갱신, 429 대기, Cafe24 요청 봉투, 호출당 시간 한도 30초, 취소 신호 연결), operation 메타데이터 표와 조건부 제약 검사(`validateCafe24Constraints` 등), dry-run 판정(공통 함수 `isDryRunMockedOperation`, `core/dry-run.util.ts`), 2xx 밖을 실패로 보는 `isHttpFailureStatus` 는 이미 함께 쓴다.

### 두 벌로 있는 것

Cafe24 와 MakeShop 마다 노드 핸들러와 브리지가 호출 조립을 따로 했다(네 벌). 2단계에서 노드 쪽을 실행 층으로 옮겼고 브리지 `ai/ai-agent/tool-providers/cafe24-mcp-tool-provider.ts` · `makeshop-mcp-tool-provider.ts` 는 3단계에서 옮긴다. 노드 흐름의 정본은 [Cafe24 노드 실행](CLE-NODE-CAFE24-EXEC.md) · [MakeShop 노드 실행](CLE-NODE-MAKESHOP-EXEC.md)이다.

두 쪽은 operation 찾기 · 요청 나누기 · 활동 로그 `api` 만들기를 따로 한다. 그중 아래 일은 동작까지 갈라졌다.

| 일 | 노드 | 브리지 |
| --- | --- | --- |
| 페이지 입력 | `pagination` 을 query 로 옮긴다. MakeShop 은 offset 을 page 로 바꾼다 | `fields` 에 있는 인자만 옮긴다 |
| 채워지지 않은 경로 자리표시자 | `INTEGRATION_CALL_FAILED` | Cafe24 는 보지 않는다. MakeShop 은 `MAKESHOP_MISSING_FIELDS` |
| 상태 코드 → 코드 | 404 · 422 · 5XX · 그 밖은 4XX | 같은 표에 401 · 403 · 429 줄이 더 있다 |
| 분류되지 않은 예외 | `*_TRANSPORT_FAILED` | `*_CALL_FAILED` |
| 쇼핑몰 식별자 형식 | 본다 | 보지 않는다 |
| 활동 로그 쓰기 | `nodeExecutionId` 가 있을 때만 쓴다 | `nodeExecutionId` 와 `workflowId` 가 다 있을 때만 쓰고 기록을 기다린다 |
| 취소 신호 | 클라이언트에 넘긴다 | 넘기지 않는다. `ProviderExecCtx` 에 신호가 없다 |

### HTTP Request 노드에만 있는 것

전송 경로는 `integration/http-request/` 의 `http-request.handler.ts` · `http-credentials.ts` · `http-redirect.ts` 에 한 벌 있다. 자격 증명 해석 · 리다이렉트 · URL · 헤더 · 본문 조립 · SSRF 차단(`common/utils/ssrf/`) · 시간 한도와 취소 신호 연결이 여기 있다. 동작의 정본은 [HTTP Request 노드 실행](CLE-NODE-HTTP-EXEC.md)이다.

## 층의 경계

호출자 넷이 실행 층 하나를 부르고 실행 층만 API 클라이언트와 `fetch` 를 부른다.

실행 층이 맡는 일:

- operation 찾기와 API 식별(활동 로그의 `api`), 필수 필드 · 조건부 제약 검사, MakeShop 페이지 변환
- 통합 확인(유형 · 연결 상태), 자격 증명 해석 · 완전성 확인, 쇼핑몰 식별자 형식 확인
- `base_url` 결합 · query · 헤더 병합 · 본문 직렬화, SSRF 차단, 리다이렉트
- Cafe24 · MakeShop 요청 조립과 페이지 처리
- 전송, 시간 한도, 취소 신호
- dry-run 판정과 모의 출력 · 모의 응답에 담을 사실(`wouldHaveCalled`)
- 응답과 예외를 에러 코드로 분류하기, 활동 로그(`integration_usage_log`) 기록
- operation 설명(부수효과 · 권한 범위 · 응답 필드)과 권한 범위 판정 값

호출자에게 남는 일:

- 통합 얻기(아래 절)와 표현식 평가
- 노드 출력 형태 · 포트 · 설정 에코, 모의 출력의 겉모양
- MCP 도구 스키마 · 도구 이름 · 도구 결과와 모의 응답의 형태, 만료 토큰 회복(`buildTools`)
- SOP 역할 · 소유권 확인, 입력 · 출력 매핑, 출력 검증, `errorClass` 분류
- 권한 범위가 없을 때 어떻게 할지, 429 재전송을 끌지

### 통합 얻기는 호출자에게 남긴다

`acquireIntegration`(6단계 계약의 1 · 2단계)은 실행 층에 넣지 않는다.

- 개인 통합 사용 판정에 `use`(노드 ID, 참조가 표현식이었는지)가 들어간다. 표현식이었는지는 평가 전 원본 설정을 아는 호출자만 안다.
- 브리지는 `buildTools` 에서 통합을 한 번 얻고 만료 토큰 회복까지 마친 뒤 도구 호출마다 다시 쓴다.
- SOP 실행기는 노드 설정의 `connections` 에서 통합을 얻는다. 어떤 `use` 로 얻는지는 SOP 도구 실행기가 정한다.

실행 층은 얻은 통합을 받는다(`attach`). 그 뒤에 난 실패는 `attach` 자신의 실패까지 실행 층이 활동 로그에 남긴다. 받기 전의 실패는 남기지 않는다. [핸들러 계약](CLE-NODE-INT-COMMON-HANDLER.md#6단계-계약)의 「얻은 통합에만 기록한다」 규칙을 한 곳에서 지킨다.

## 인터페이스

위치는 `codebase/backend/src/nodes/integration/_ops/` 의 `IntegrationOps` 다. 지금은 노드 핸들러가 만들고 브리지 · SOP 실행기가 붙는 단계에서 Nest provider 로 등록한다.

```ts
type OpTarget =
  | { service: 'cafe24' | 'makeshop'; operationId: string; resource?: string;
      params: Record<string, unknown>; pagination?: unknown;
      declaredEffect?: 'read' | 'write' }
  | { service: 'http'; request: HttpOpRequest; baseUrlOnly?: boolean;
      declaredEffect?: 'read' | 'write' };

interface OpContext {
  nodeExecutionId?: string; workflowId?: string; nodeId?: string | null;
  dryRun: 'off' | 'writes' | 'all'; signal?: AbortSignal; timeoutMs?: number;
  rateLimitRetry?: 'on' | 'off';
}

interface OpCall {
  readonly api: ApiIdentity;
  readonly effect: 'read' | 'write';
  shouldMock(): boolean;
  preview(): Record<string, unknown>;
  validate(): Promise<OpFailure | null>;
  attach(integration: Integration): Promise<OpFailure | null>;
  send(): Promise<OpResult>;
}

type OpResult =
  | { kind: 'response'; status: number; body: unknown; meta: OpMeta; durationMs: number }
  | { kind: 'mocked'; wouldHaveCalled: Record<string, unknown> }
  | OpFailure;

interface OpFailure {
  kind: 'failed'; code: string; message: string;
  requestSent: boolean; timedOut?: true;
  status?: number; response?: unknown; unclassified?: boolean;
  retryAfterMs?: number; details?: Record<string, unknown>; meta?: OpMeta;
}

interface OpDescription {
  api: ApiIdentity; effect: 'read' | 'write';
  requiredScope: string; responseFields?: string[];
}

// IntegrationOps
begin(target: OpTarget, ctx: OpContext): OpCall | OpFailure;
run(target: OpTarget, ctx: OpContext,
    acquire: () => Promise<Integration | OpFailure>): Promise<OpResult>;
describe(service: 'cafe24' | 'makeshop', operationId: string): OpDescription | null;
scopeStatus(integration: Integration, service: 'cafe24' | 'makeshop',
    operationId: string): 'granted' | 'missing' | 'unknown';
```

- `target` 은 서비스 유형, operation ID(HTTP 는 요청), 평가가 끝난 인자다. `ctx` 는 기록 · 판정 · 중단에 쓰는 맥락이고 `nodeId` 는 서버 경고 로그에만 싣는다.
- `begin` 은 통합 없이 operation 을 찾고 `api` 와 `effect` 를 정한다. 모르는 operation 은 `*_UNKNOWN_OPERATION` 실패다. `resource` 를 주면 그 resource 안에서만 찾는다.
- `validate` 는 필수 필드 · 제약 · 페이지 입력을 본다. HTTP 는 늘 통과한다.
- `attach` 는 유형 · 연결 상태를 본다(`INTEGRATION_TYPE_MISMATCH` · `INTEGRATION_NOT_CONNECTED`). HTTP 는 여기서 자격 증명도 해석한다. 노드의 모의 미리보기에 `base_url` 을 이은 URL 이 들어가기 때문이다.
- `send` 는 자격 증명 완전성 확인, 조립과 외부 호출, 활동 로그를 한다. HTTP 는 통합 없이도 보낸다(인증 `none` · `custom`). 그때는 활동 로그가 없다.
- 조립한 operation 경로에 자리표시자가 남으면 보내지 않고 `INTEGRATION_CALL_FAILED`(`requestSent: false`)를 돌려주고 활동 로그에 한 줄 남긴다. 메시지 접두 `*_UNRESOLVED_PATH_PARAM:` 는 코드가 아니다.
- `baseUrlOnly` 이면 이은 URL 의 origin 이 연결의 `base_url` origin 과 같아야 한다. 다르거나 `base_url` 이 없으면 보내지 않고 `HTTP_ORIGIN_MISMATCH`(`requestSent: false`)를 돌려준다. 통합이 붙어 있으면 활동 로그에 한 줄 남긴다. SOP 의 HTTP 바인딩이 쓴다. 4단계 구현 전이라 아직 내지 않는다(카탈로그 등재는 NERV Task `CLE-T-MBCGZ6`).
- `timeoutMs` 는 요청 한 번의 한도다(기본 30초). 429 대기와 재시도까지 묶은 한도는 호출자가 `signal` 로 건다. SOP 실행기는 `timeoutMs` 를 넘기지 않고 30초 시한을 `signal` 에 싣는다.
- `rateLimitRetry` 와 `retryAfterMs` 는 아래 「다시 보내기」가 정한다.

### 결과와 에러

- 중단은 `ctx.signal.reason` 의 이름으로 가른다. `TimeoutError` 면 호출자가 건 시한이고 그 밖이면 취소다. 엔진의 취소 · 시간 한도 · 안전 종료 이유(`ServerAbortReason`)는 이름이 `AbortError` 다.
- 취소는 결과로 돌려주지 않는다. `isAbortErrorLike` 인 예외를 그대로 다시 던지고 활동 로그를 남기지 않는다. 노드 실행을 `cancelled` 와 `failed` 가운데 무엇으로 끝낼지는 엔진이 중단 이유로 정한다([노드 취소 「취소 에러 분류」](../CLE-EXEC/CLE-EXEC-CANCEL.md#취소-에러-분류)).
- 시한은 `OpFailure` 로 돌려준다. `code` 는 `*_TRANSPORT_FAILED`(HTTP 는 `HTTP_TRANSPORT_FAILED`)이고 `timedOut: true` 다. 요청을 보낸 뒤면 활동 로그에 같은 코드로 한 줄 남기고 보내기 전이면 남기지 않는다. 통합의 연속 전송 실패 횟수에는 세지 않는다([통합 상태와 만료 알림](../CLE-INT/CLE-INT-STATUS.md)).
- `timedOut: true` 는 호출자 `signal` 의 `TimeoutError` 에만 붙는다. 요청 한 번의 한도 `timeoutMs` 를 넘긴 것은 지금처럼 전송 실패다. 같은 코드에 `timedOut` 없이 돌려주고 연속 전송 실패로 센다(REQ-INTSTAT-008 · REQ-HTTP-009).
- 그 밖의 실패도 던지지 않고 `OpFailure` 로 돌려준다. `code` 는 `IntegrationError` 코드다. 공통 코드는 [통합 노드 에러 「공통 에러 코드」](CLE-NODE-INT-COMMON-ERROR.md#공통-에러-코드), 노드 코드는 [에러 코드 카탈로그 — 통합 노드](../CLE-API/CLE-API-ERRCODES-INTNODE.md)가 정본이다.
- `requestSent` 는 요청이 나갔을 수 있는지다. 실행 층이 API 클라이언트나 `fetch` 에 요청을 넘긴 뒤면 `true` 다. 연결 시점의 사설망 차단은 연결 전에 끊으므로 `false` 이고 리다이렉트 단계의 차단은 `true` 다. 클라이언트 안의 토큰 갱신 실패처럼 실제로는 나가지 않았어도 넘긴 뒤면 `true` 다.
- `status` 는 상대 서버가 답한 HTTP 상태다. 재시도 끝의 429 와 재전송을 끈 429, 401 · 403 도 싣는다. 응답 없이 끝난 실패에는 없다.
- 그래서 쓰기 실패는 셋으로 갈린다. `requestSent: false` 면 나가지 않았다. `status` 가 있으면 서버가 그 상태로 답했다. `requestSent: true` 인데 `status` 가 없으면 결과를 모른다. 이 셋을 도구 결과로 옮기는 일은 [SOP 도구 실행기 — 호출](../CLE-SOP/CLE-SOP-TOOL-CALL.md)이 정한다.
- `run` 은 `acquire` 의 실패도 결과로 돌려준다. `acquire` 가 돌려준 `OpFailure` 는 그대로 낸다. `acquire` 가 `IntegrationError` 를 던지면 그 코드를, 그 밖의 예외면 `INTEGRATION_CALL_FAILED` 를 싣는다. 모두 `requestSent: false` 이고 활동 로그는 남기지 않는다. `acquire` 중의 중단은 위 규칙대로다.
- `OpFailure` 에는 `IntegrationError` 와 같이 통합 · 자격 증명을 싣지 않는다. `response` 에는 외부 API 가 돌려준 에러 본문만 싣는다.
- `details` 는 노드 출력 `error.details` 에 더할 서비스 사실(상태 코드, 재시도 횟수, 상대 에러 코드)이고 `meta` 는 응답 헤더의 호출 한도 값이다.
- 코드는 노드 코드 집합으로 낸다. 도구 경로 전용 대체값 `*_CALL_FAILED` 는 브리지가 `unclassified` 를 보고 붙인다.

### 권한 범위

- `describe(…).requiredScope` 는 operation 의 권한 범위 이름이다. 메타데이터의 `scopeForOperation` 을 그대로 쓴다.
- `scopeStatus` 는 통합 자격 증명의 `scopes` 목록에 그 이름이 있으면 `granted`, 없으면 `missing`, 목록이 없으면 `unknown` 이다. 브리지의 `extractGrantedScopes` 를 옮긴다.
- `send` 와 `run` 은 권한 범위를 보지 않는다. 노드는 지금처럼 보내고 403 을 분류한다.
- 브리지 `buildTools` 는 지금처럼 Cafe24 operation 가운데 `granted` 가 아닌 것을 도구에서 뺀다. MakeShop 은 거르지 않는다.
- SOP 실행기는 `acquire` 안에서 이 값을 보고 `missing` 이면 실패를 돌려준다. 처리 규칙은 [SOP 도구 실행기 「권한 범위 확인」](../CLE-SOP/CLE-SOP-TOOL-SERVICE.md#권한-범위-확인)이 정한다.

### 다시 보내기

- 실행 층은 쓰기 호출을 스스로 다시 보내지 않는다. HTTP 전송 경로에도 자동 재전송이 없다. 리다이렉트를 따라가는 요청은 재전송이 아니다.
- Cafe24 · MakeShop 클라이언트가 401 에 토큰을 갱신하고 한 번 다시 보내는 것은 쓰기에도 둔다.
- 두 클라이언트는 메서드와 상관없이 429 에 기다렸다가 최대 2번 다시 보낸다(`MAX_RATE_LIMIT_RETRIES`). 노드 · 브리지와 읽기 호출은 지금처럼 다시 보낸다.
- `ctx.rateLimitRetry` 가 `'off'` 면 Cafe24 클라이언트는 429 에 다시 보내지 않고 그 429 를 실패(`status: 429`)로 돌려준다. 이 실패의 `code` 는 재시도 끝의 429 와 같은 `CAFE24_RATE_LIMITED` 다([에러 코드 카탈로그 — 통합 노드](../CLE-API/CLE-API-ERRCODES-INTNODE.md)). `Retry-After` 는 밀리초로 바꿔 `retryAfterMs` 에 싣는다. 읽지 못하거나 음수면 싣지 않는다. 기본값은 `'on'` 이다.
- SOP 실행기는 Cafe24 바인딩의 쓰기 호출(쓰기 계약이거나 `effect` 가 쓰기인 operation)에 `rateLimitRetry: 'off'` 를 넘긴다([SOP 도구 실행기 「Cafe24 쓰기 계약」](../CLE-SOP/CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)).
- MakeShop 클라이언트에는 이 옵션이 없다. SOP 실행기가 MakeShop 쓰기 계약을 막고 있어 쓸 곳이 없다([1단계 범위](../CLE-SOP/CLE-SOP-TOOL-SERVICE.md#1단계-범위)).

### 6단계 계약과 맞물리는 방식

1 · 2단계는 호출자, 3단계는 `attach`, 4단계(자격 증명 완전성 · 쇼핑몰 식별자 형식)와 5단계는 `send`, 6단계 활동 로그는 실행 층이 맡는다.

`IntegrationHandlerBase` 의 `assertUsable` · `logUsage` 는 실행 층의 같은 규칙을 부르는 얇은 함수로 남긴다. 실행 층을 쓰지 않는 다른 통합 노드가 계속 쓰기 때문이다.

### 호출자별 순서

| 호출자 | 부르는 순서 |
| --- | --- |
| Cafe24 · MakeShop 노드 | `begin` → `shouldMock` 이면 모의 출력 → `validate` → 통합 얻기 · `attach` → `send` |
| 브리지 | `begin` → `validate` → `shouldMock` 이면 모의 응답 → `attach`(`buildTools` 에서 얻은 통합) → `send` |
| HTTP Request 노드 | `begin` → 통합 인증이면 얻기 · `attach` → dry-run 이면 모의 출력(`dryRun: 'all'`) → `send` |
| SOP 실행기 | `run` 하나. 안에서 `begin` → `validate` → 모의 판정 → `acquire` · `attach` → `send` |

기존 호출자 셋은 지금 순서를 지킨다. 그래서 필수 필드가 빠진 쓰기 operation 을 dry-run 으로 부르면 지금처럼 노드는 모의 출력을 내고 브리지는 `*_MISSING_FIELDS` 를 낸다. 새 호출자는 표준 순서인 `run` 을 쓴다.

## dry-run 판정

`effect` 는 아래 셋 가운데 하나라도 쓰기면 쓰기다.

1. Cafe24 · MakeShop 은 [재실행 — dry-run 「부수효과 판정」](../CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md#부수효과-판정) 규칙을 코드 한 곳에 둔다. 메타데이터 `method` 가 `GET` 이 아니거나 상태를 바꾸는 `GET` 예외 목록에 있으면 쓰기다. `scopeType` 은 보지 않는다.
2. HTTP 는 `GET` · `HEAD` 만 읽기다.
3. 호출자가 `declaredEffect: 'write'` 를 넘기면 쓰기다. SOP 실행기는 도구 계약의 부수효과를 넘긴다. 계약이 읽기여도 1 · 2 가 쓰기면 쓰기다.

| `dryRun` | 모의로 대신하는 호출 | 쓰는 곳 |
| --- | --- | --- |
| `off` | 없음 | dry-run 이 아닌 실행 |
| `writes` | `effect` 가 쓰기인 호출 | Cafe24 · MakeShop 노드, 브리지, SOP 실행기 |
| `all` | 모든 호출 | HTTP Request 노드. 노드 종류로 늘 부수효과로 본다 |

- SOP 실행기는 HTTP 바인딩도 `writes` 로 부른다. 그래서 GET · HEAD 읽기 바인딩은 dry-run 에서도 실제로 나간다. 상태를 바꾸는 GET 은 도구 계약에 쓰기로 적어야 한다.
- 모의로 대신하면 `OpResult` 는 `{ kind: 'mocked', wouldHaveCalled }` 이고 겉모양은 호출자가 만든다. 노드의 모의 출력은 `buildDryRunMock` 이, 브리지의 모의 응답은 `buildDryRunMockedToolResult` 가 만든다([dry-run 의 AI 에이전트 도구](../CLE-EXEC/CLE-EXEC-RERUN-AGENT.md)). SOP 실행기의 모의 응답은 [SOP 도구 실행기](../CLE-SOP/CLE-SOP-TOOL.md)가 정한다.
- 모의로 대신한 호출은 활동 로그를 남기지 않는다. `run` 과 노드 순서에서는 통합도 얻지 않는다.
- `wouldHaveCalled` 에는 자격 증명을 싣지 않는다. HTTP 는 자격 증명 query 를 붙이기 전 URL 을 `sanitizeUrlCredentials` 로 가린 값과 본문 미리보기만 싣는다.

## 응답 필드 메타데이터

지금 런타임 메타데이터(`Cafe24OperationMetadata`)에는 입력 규격과 `responseShape` 만 있다. 응답 필드는 저장소 api-catalogs 의 응답 표에만 있어서 서버가 실행 중에 읽지 못한다.

SOP 에는 응답 필드가 필요하다. 승인 검증은 출력 매핑 경로와 소유권 `owner.path` 가 응답 표에 있는지 본다. 절차집 바인딩 편집기는 출력 경로를 응답 필드 트리에서 고른다([절차집 — 화면과 API](../CLE-SOP/CLE-SOP-BOOK-UI.md)).

api-catalogs 의 응답 필드 표를 생성기로 런타임 메타데이터에 옮기고 입력 메타데이터와 같은 operation ID 로 묶는다. 필드 형식 · 생성 절차 · 대조 테스트는 [Cafe24 operation 메타데이터 「응답 필드」](CLE-C24-META#9-응답-필드)가 정한다. MakeShop 응답 필드는 1단계 범위 밖이다([MakeShop operation 메타데이터](CLE-MKS-META)). MakeShop 바인딩의 응답 경로는 승인 검증이 확인하지 못하고 경고만 낸다.

노드 정의 API(`GET /nodes/definitions`)의 공개 부가 정보는 operation 마다 `effect` 를 `describe` 에서 받아 싣는다. Cafe24(`operationsByResource`)는 `responseFields` 도 싣고 MakeShop(`PublicMakeshopExtras`)은 `effect` 만 싣는다. `effect` 는 dry-run 판정 규칙 1 의 값이고 `declaredEffect` 는 들어가지 않는다.

## 옮기는 순서와 안전장치

```mermaid
flowchart LR
  T[1 고정 테스트] --> E[2 층 추출 · 노드 전환]
  E --> B[3 브리지 전환]
  E --> H[4 HTTP 전송 경로]
  E --> M[5 응답 필드 메타데이터]
  B --> S[6 SOP 실행기 연결]
  H --> S
  M --> S
```

단계마다 PR 하나로 나눈다.

1. **고정 테스트.** 코드를 옮기기 전에 dry-run 판정과 호출자별 순서, 활동 로그 행(행이 없어야 하는 경우 포함), 에러 코드 표, 노드 출력과 도구 결과를 테스트로 고정한다(「구현 위치」). 옮기는 동안 기대값은 바꾸지 않는다.
2. **층 추출 · 노드 전환.** Cafe24 · MakeShop 노드의 조립 · 분류 코드를 `_ops/` 로 옮기고 노드가 실행 층을 부르게 바꾼다. 노드 테스트가 가장 촘촘해서 먼저 옮긴다.
3. **브리지 전환.** 브리지가 실행 층을 부른다. 도구 이름 · 세션 · 인자 JSON 검사(`*_MCP_*` 코드)는 브리지에 남는다. 권한 범위 거르기는 `scopeStatus` 를 부른다.
4. **HTTP 전송 경로.** 자격 증명 해석부터 응답 읽기까지와 `http-credentials.ts` · `http-redirect.ts` 를 실행 층으로 옮긴다.
5. **응답 필드 메타데이터.** Cafe24 operation 메타데이터 개정이 승인된 뒤 「응답 필드 메타데이터」 절의 생성기 · 런타임 표 · 부가 정보를 더한다.
6. **SOP 실행기 연결.** SOP 도구 실행기의 「공통 실행 층 호출」 단계가 `run` 을 부른다.

### 의도한 동작 변경

기존 호출자의 동작을 바꾸는 것은 하나다. 브리지 호출 맥락에 취소 신호가 생기면 실행 층이 그 신호를 클라이언트에 넘긴다. 고정 테스트의 기대값을 바꾸는 커밋을 따로 두고 관련 문서를 함께 고친다.

브리지의 경로 자리표시자 검사는 3단계에서 실행 층 조립 검사로 바뀐다. 자리표시자 필드는 모두 필수라 `validate` 가 같은 `*_MISSING_FIELDS` 로 먼저 걸러서 결과는 그대로다.

브리지 활동 로그의 기대값은 바뀌지 않는다. 기록 조건을 노드 규칙(`nodeExecutionId` 만 본다)으로 모아도 실제 실행에는 `workflowId` 가 늘 있어 행 수가 같다([MCP 클라이언트 — 에러 처리 「활동 로그」](../CLE-INT/CLE-INT-MCP-ERROR.md#활동-로그)). 시한 결과 · `requestSent` · `acquire` 실패 결과 · 429 재전송 끄기는 새 호출자에게만 걸리는 동작이라 기존 호출자의 기대값을 바꾸지 않는다.

### 회귀 위험과 확인

| 위험 | 확인 |
| --- | --- |
| 쓰기 operation 이 dry-run 에서 실제로 나간다 | 메타데이터 전수 판정 테스트, 기존 `dry-run-state-changing-get.spec.ts` · `dry-run-guard-classification.spec.ts` |
| 노드 dry-run 이 통합을 조회하거나 에러로 바뀐다 | 노드 고정 테스트에서 `getForExecution` 호출 0번과 모의 출력 비교 |
| 활동 로그 행이 빠지거나 늘어난다 | 행 고정 테스트 |
| 에러 코드가 바뀌어 워크플로우 분기가 깨진다 | 코드 표 테스트, 노드 출력 비교 |
| 자격 증명이 모의 미리보기 · 에러 · 로그에 실린다 | `http-credentials.spec.ts` · `http-request.handler.spec.ts` 의 가림 테스트를 실행 층 테스트로 옮긴다 |
| SSRF 차단이 빠진다 | `common/utils/ssrf/` 테스트, `http-request.connect-guard.spec.ts` · `http-redirect.spec.ts` |
| 시한 · 취소 · 요청 한도 초과가 뒤섞인다 | `TimeoutError` 이유, `AbortError` 이유(`ServerAbortReason` 포함), `timeoutMs` 초과로 각각 끊는 테스트. 시한은 결과와 행 한 줄이고 세지 않는다. 취소는 다시 던지고 행이 없다. 한도 초과는 전송 실패로 센다 |
| operation 을 잘못 찾는다 | 서비스마다 operation ID 가 유일하고 경로 자리표시자 필드가 필수인지 보는 메타데이터 테스트 |
| 노드 · 브리지의 429 재전송이 꺼진다 | 옵션 없이 부른 클라이언트가 429 에 2번 다시 보내는지 보는 테스트 |

기존 노드 · 브리지 테스트와 e2e 는 단계마다 그대로 통과해야 한다.

## 구현 위치

- `codebase/backend/src/nodes/integration/ops-pin/` (1단계 고정 테스트와 공용 입력)
- `codebase/backend/src/nodes/integration/_ops/` (2단계 실행 층과 단위 테스트)
- `codebase/backend/src/nodes/integration/_base/operation-node.ts` (노드 쪽 호출 순서와 출력 모양)

## Rationale

### 통합 operation 실행 층을 하나로 둔다

결정일: 2026-12-03

호출자 넷이 실행 층 하나를 쓴다.

- Cafe24 · MakeShop 호출 조립은 이미 노드와 브리지에 두 벌씩 있고 에러 코드 · 활동 로그 조건 · 검사 순서가 벌써 갈라졌다.
- SOP 실행기에 세 번째 사본을 두면 dry-run 판정과 활동 로그 규칙이 또 갈라진다. dry-run 판정이 틀리면 쓰기 호출이 실제로 나간다.
- 기각한 안: SOP 실행기에 조립을 따로 둔다.
- 기각한 안: 브리지와 SOP 실행기가 노드 핸들러를 직접 부른다. 핸들러는 `ExecutionContext` · 평가 전 원본 설정 · 노드 출력 형태에 묶여 있어 노드가 아닌 호출자가 쓰기 어렵다.

### 통합 얻기는 호출자에게 남긴다

결정일: 2026-12-03

`use` 판정에 필요한 사실, 통합을 얻는 시점, 다시 쓰는 방식이 호출자마다 다르다. 실행 층은 얻은 통합을 받아 3단계부터 맡는다.

- 기각한 안: 실행 층이 `acquireIntegration` 까지 맡는다. 층 안에 호출자별 분기가 생기고 노드의 「통합을 얻기 전에 모의 출력」 순서를 지키기 어렵다.

### 고정 순서 대신 단계로 나눈 호출 객체를 둔다

결정일: 2026-12-03

dry-run · 입력 검사 · 통합 얻기의 순서가 호출자마다 다르다. 기존 노드의 dry-run 동작은 바꾸지 않는다. 그래서 단계마다 내용은 실행 층에 한 벌 두고 순서는 호출자가 고른다.

- 기각한 안: `run` 하나만 둔다. 노드가 dry-run 에서도 필수 필드를 검사하고 통합을 얻게 되어 지금 동작이 바뀐다.
- 기각한 안: 순서를 옵션 플래그로 고른다. 플래그 조합마다 테스트가 늘고 어느 조합이 쓰이는지 호출 코드에서 보이지 않는다.

### dry-run 은 모드와 선언한 부수효과로 판정한다

결정일: 2026-12-03

- HTTP Request 노드는 노드 종류로 늘 부수효과로 본다(기존 규칙). 그래서 `all` 모드를 둔다.
- SOP 는 읽기를 실제로 불러야 dry-run 으로 다음 단계를 검증할 수 있다. HTTP 바인딩은 메서드만으로 상태를 바꾸는 GET 을 가리지 못해 도구 계약의 부수효과를 함께 본다.
- 기각한 안: `scopeType` 으로 판정한다. 메서드와 어긋나는 행이 있어 기존 판정에서도 쓰지 않는다.
- 기각한 안: SOP 의 HTTP 바인딩도 늘 모의 응답으로 대신한다. 주문 조회 같은 읽기 도구가 실제 값을 받지 못해 위 둘째 이유를 지키지 못한다.

### 시한은 결과로 돌려주고 취소는 다시 던진다

결정일: 2026-12-03

- SOP 실행기는 쓰기 호출이 시한에 걸렸을 때 요청이 나갔는지 알아야 나가지 않은 호출과 결과를 모르는 호출을 가른다. 다시 던지면 이 사실을 잃는다.
- 시한에 걸린 요청도 나간 외부 호출이다. 노드의 호출당 시간 한도 초과도 지금 활동 로그에 남는다.
- 엔진이 싣는 중단 이유는 모두 `AbortError` 라서 `TimeoutError` 로 가르면 노드와 브리지 동작은 바뀌지 않는다.
- 시한은 호출자가 정한 값이라 외부 서비스 장애로 세지 않는다. 세면 짧은 시한 몇 번으로 멀쩡한 통합이 `error(network)` 가 된다.
- 기각한 안: 시한도 다시 던진다(위 첫째 · 둘째 이유).
- 기각한 안: SOP 가 `timeoutMs` 로 시한을 건다. `timeoutMs` 는 요청 한 번의 한도라 429 대기와 재시도를 묶지 못한다.
- `timeoutMs` 초과는 상대가 요청 한 번의 한도 안에 답하지 않은 것이다. 외부 서비스 문제일 수 있어서 `timedOut` 을 붙이지 않고 지금처럼 전송 실패로 센다.

### origin 이탈에는 새 코드를 둔다

결정일: 2026-12-04

`baseUrlOnly` 의 origin 이탈과 `base_url` 없음은 `HTTP_ORIGIN_MISMATCH` 다.

- 차단 코드는 차단 판정에만 쓴다([통합 노드 공통](CLE-NODE-INT-COMMON.md) 규칙 9). origin 이탈은 주소 판정이 아니라 연결 범위를 벗어난 구성 문제라서 [에러 코드 규약](../CLE-API/CLE-API-ERRCODES.md) 규칙 6 대로 새 코드를 만든다.
- `base_url` 이 없으면 이을 origin 이 없어 어느 URL 도 연결 범위 안에 들지 못한다. 그래서 같은 코드다.
- 기각한 안: `HTTP_BLOCKED` 를 쓰고 규칙 9 에 예외를 더한다. 예외가 리다이렉트 한도 초과에 이어 둘이 되고 활동 로그에서 사설망 차단과 구성 문제가 섞인다.

### 채워지지 않은 경로 자리표시자는 조립에서 거른다

결정일: 2026-12-04

- 경로 자리표시자 필드는 모두 필수 필드다(메타데이터 테스트로 고정). 값이 비면 `validate` 가 `*_MISSING_FIELDS` 로 먼저 거른다. 조립의 검사는 메타데이터가 이 규칙을 어겼을 때만 걸린다.
- 메타데이터 결함은 입력 잘못이 아니라서 노드가 지금 내는 `INTEGRATION_CALL_FAILED` 를 그대로 쓴다.
- 기각한 안: `validate` 가 자리표시자를 따로 보고 `*_MISSING_FIELDS` 를 낸다. 필수 필드 검사와 겹치고 메타데이터 결함을 입력 잘못으로 보인다.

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

### 응답 필드는 메타데이터 규약을 고쳐 더한다

결정일: 2026-12-03

메타데이터 형식과 카탈로그 동기 규칙의 정본은 Cafe24 operation 메타데이터 규약이다. 이 문서가 형식을 정하면 정본이 둘이 된다. 공개 부가 정보의 `effect` 는 `describe` 에서 받는다. 편집기가 읽기로 보인 operation 을 dry-run 이 모의로 대신하면 운영자가 결과를 잘못 읽는다.

- 기각한 안: 실행 층이 실행 중에 api-catalogs Markdown 을 읽는다. 형식 검사와 대조 테스트 밖에 놓이고 배포물에 저장소 문서를 실어야 한다.
- 기각한 안: 편집기가 공개 메타데이터의 `scope`(`scopeType`)로 부수효과를 보인다. dry-run 판정이 `scopeType` 을 보지 않는 이유와 같다.

### 옮기기 전에 동작을 테스트로 고정한다

결정일: 2026-12-03

추출은 코드 네 벌과 HTTP 전송 경로를 함께 건드린다. dry-run 판정 · 활동 로그 행 · 에러 코드는 출력만 봐서는 차이가 드러나지 않는다.

- 기각한 안: 추출하면서 테스트를 쓴다. 바뀐 코드에 맞춰 기대값을 쓰게 되어 회귀를 잡지 못한다.

### 이름과 dry-run 용어

결정일: 2026-12-04

제목과 본문은 [용어 사전 — 통합](../CLE-GLOSSARY-INT.md) 을 따라 「통합」 으로 쓴다. dry-run 용어는 [용어 사전 — 실행](../CLE-GLOSSARY-EXEC.md) 을 따라 노드는 모의 출력, 브리지와 SOP 실행기는 모의 응답으로 쓴다.
