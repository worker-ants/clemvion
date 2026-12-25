---
id: "CLE-NODE-INT-COMMON-OPS"
title: "통합 노드 공통 — 통합 operation 실행 층"
type: "design"
version: 10
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-INT-COMMON"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-INT", "CLE-NODE-INT-COMMON"]
area: "CLE-NODE-INT"
content_hash: "34b1542b5737fc3eceb630bedcd7aec51364a90a0b7e299aad78076b6cf25ce0"
read_as: "approved_fallback"
task: "CLE-T-C1GEEQ"
source_paths: []
mirror_sha256: "808b782dd5c1df686d17ca5624f4d7c3ee21187d2c6fd8d5597f31cca31fbbd0"
etag: "sha256-58b0614ff9ae4b08dc005d93200b658a8f0ef4b9ae2aacd8e03be10fe53b92da"
---
> 구현 상태: 구현됨 (1단계 고정 테스트, 2단계 실행 층 · 노드 전환, 3단계 브리지 전환, 4단계 HTTP 전송 경로, 5단계 응답 필드 메타데이터, 6단계 SOP 실행기 연결). 이메일 · 웹훅 대상은 미구현 (NERV Task `CLE-T-C1GEEQ`)

## 개요

이 문서는 통합의 operation 하나를 부르는 일을 한 곳에 모은 호출 층(이하 「실행 층」)의 경계 · 인터페이스 · 옮기는 순서를 정한다. [통합 노드 공통](CLE-NODE-INT-COMMON.md)의 하위 설계 문서다.

실행 층을 쓰는 곳은 다섯이다.

- Cafe24 · MakeShop 통합 노드([Cafe24 노드](CLE-NODE-CAFE24.md), [MakeShop 노드](CLE-NODE-MAKESHOP.md))
- AI 에이전트 브리지. Cafe24 · MakeShop operation 을 AI 에이전트 도구로 내놓는 도구 프로바이더다([MCP 도구](../CLE-INT/CLE-INT-MCP-TOOLS.md), [Cafe24 메타데이터 — 내부 MCP 브리지 매핑](CLE-C24-META-MCP)).
- [SOP 도구 실행기](../CLE-SOP/CLE-SOP-TOOL.md). 실행기 7단계 가운데 「공통 실행 층 호출」 단계가 이 층을 부른다.
- [HTTP Request 노드](CLE-NODE-HTTP.md)의 전송 경로
- [Send Email 노드](CLE-NODE-EMAIL.md)의 전송 경로

세부 규칙은 하위 문서 셋이 정한다.

- [결과와 에러](CLE-NODE-INT-COMMON-OPS-RESULT.md): 실패 결과의 필드, 시한과 취소, 도구 경로 규칙, 권한 범위 판정, 다시 보내기
- [dry-run 과 응답 필드](CLE-NODE-INT-COMMON-OPS-DRYRUN.md): dry-run 판정, 응답 필드 메타데이터
- [이메일 · 웹훅 대상](CLE-NODE-INT-COMMON-OPS-MSG.md): 두 대상의 형식, SMTP 연결 풀과 실패 분류, 웹훅 요청과 서명

요구사항 번호는 두지 않는다. 노드 출력 · 에러 코드 · 활동 로그 규칙은 지금처럼 각 노드 문서와 [핸들러 계약](CLE-NODE-INT-COMMON-HANDLER.md) · [통합 노드 에러](CLE-NODE-INT-COMMON-ERROR.md)가 정한다. 이 문서는 그 동작을 코드 한 벌로 모으는 구조를 정한다.

범위 밖:

- 다른 통합 노드(Database Query 등)는 6단계 계약을 지금처럼 직접 쓴다.
- 외부 MCP 서버 도구(`tools/call`)는 이 층을 거치지 않는다. dry-run 에서 늘 모의 응답으로 대신하는 규칙도 그대로다.
- AI 에이전트가 통합을 일반 도구로 쓰는 일은 따로 정한다(NERV Task `CLE-T-AMS5S2`).
- SOP 의 남은 바인딩 종류(MCP 등)는 [SOP 에이전트 「범위 밖」](../CLE-SOP/CLE-SOP.md#범위-밖)이 다룬다.

## 지금 구조

경로는 `codebase/backend/src/nodes/` 아래다. API 클라이언트 `Cafe24ApiClient.call` · `MakeshopApiClient.call`(토큰 갱신, 429 대기, Cafe24 요청 봉투, 호출당 시간 한도 30초, 취소 신호 연결), operation 메타데이터 표와 조건부 제약 검사(`validateCafe24Constraints` 등), dry-run 판정(공통 함수 `isDryRunMockedOperation`, `core/dry-run.util.ts`), 2xx 밖을 실패로 보는 `isHttpFailureStatus` 는 이미 함께 쓴다.

### 두 벌로 있던 것

Cafe24 와 MakeShop 마다 노드 핸들러와 브리지가 호출 조립을 따로 했다(네 벌). 2단계에서 노드 쪽을, 3단계에서 브리지 `ai/ai-agent/tool-providers/cafe24-mcp-tool-provider.ts` · `makeshop-mcp-tool-provider.ts` 를 실행 층으로 옮겼다. 노드 흐름의 정본은 [Cafe24 노드 실행](CLE-NODE-CAFE24-EXEC.md) · [MakeShop 노드 실행](CLE-NODE-MAKESHOP-EXEC.md)이다.

옮기기 전 두 쪽은 operation 찾기 · 요청 나누기 · 활동 로그 `api` 만들기를 따로 했고 아래 일은 동작까지 갈라졌다. 3단계 뒤 브리지 열은 실행 층이 브리지 호출을 처리하는 방식이다.

| 일 | 노드 | 옮기기 전 브리지 | 3단계 뒤 브리지 |
| --- | --- | --- | --- |
| 페이지 입력 | `pagination` 을 query 로 옮긴다. MakeShop 은 offset 을 page 로 바꾼다 | `fields` 에 있는 인자만 옮긴다 | 그대로다. 브리지는 `pagination` 을 넘기지 않는다 |
| 채워지지 않은 경로 자리표시자 | `INTEGRATION_CALL_FAILED` | Cafe24 는 보지 않는다. MakeShop 은 `MAKESHOP_MISSING_FIELDS` | 노드와 같다. 자리표시자 필드는 모두 필수라 `validate` 가 먼저 거른다 |
| 상태 코드 → 코드 | 404 · 422 · 5XX · 그 밖은 4XX | 같은 표에 401 · 403 · 429 줄이 더 있다 | 그대로다(도구 경로 규칙) |
| 그 밖의 예외 | 클라이언트 에러 종류마다 코드가 있고 분류되지 않은 예외는 `*_TRANSPORT_FAILED` | 인증 · 한도 · 전송 실패 밖은 모두 `*_CALL_FAILED` | 그대로다(도구 경로 규칙) |
| 쇼핑몰 식별자 형식 | 본다 | 보지 않는다 | 그대로다(도구 경로 규칙) |
| 연결 상태 확인 | 호출마다 본다 | `buildTools` 에서 한 번 본다 | 호출마다 본다 |
| 활동 로그 쓰기 | `nodeExecutionId` 가 있을 때만 쓴다 | `nodeExecutionId` 와 `workflowId` 가 다 있을 때만 쓰고 기록을 기다린다 | 노드와 같은 조건으로 쓰고 기록을 기다린다 |
| 취소 신호 | 클라이언트에 넘긴다 | 넘기지 않는다. `ProviderExecCtx` 에 신호가 없다 | 넘긴다 |

도구 경로 규칙은 [결과와 에러 「도구 경로 규칙」](CLE-NODE-INT-COMMON-OPS-RESULT.md#도구-경로-규칙)이 정한다.

### HTTP Request 노드에만 있는 것

4단계 전에는 전송 경로가 `integration/http-request/` 의 `http-request.handler.ts` · `http-credentials.ts` · `http-redirect.ts` 에 한 벌 있었다. 자격 증명 해석 · 리다이렉트 · URL · 헤더 · 본문 조립 · SSRF 차단(`common/utils/ssrf/`) · 시간 한도와 취소 신호 연결이 거기 있었다. 4단계에서 이 일을 `_ops/http-operation.ts` 로 옮기고 `http-credentials.ts` · `http-redirect.ts` 를 `_ops/` 로 옮겼다. 노드 핸들러에는 설정 해석과 출력 조립이 남는다. 동작의 정본은 [HTTP Request 노드 실행](CLE-NODE-HTTP-EXEC.md)이다.

## 층의 경계

호출자 다섯이 실행 층 하나를 부르고 실행 층만 API 클라이언트와 `fetch`, SMTP 전송 라이브러리를 부른다.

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
- 권한 범위가 없을 때 어떻게 할지, 429 재전송을 끌지, 도구 경로 규칙을 쓸지

### 통합 얻기는 호출자에게 남긴다

`acquireIntegration`(6단계 계약의 1 · 2단계)은 실행 층에 넣지 않는다.

- 개인 통합 사용 판정에 `use`(노드 ID, 참조가 표현식이었는지)가 들어간다. 표현식이었는지는 평가 전 원본 설정을 아는 호출자만 안다.
- 브리지는 `buildTools` 에서 통합을 한 번 얻고 만료 토큰 회복까지 마친 뒤 도구 호출마다 다시 쓴다.
- SOP 실행기는 노드 설정의 `connections` 에서 통합을 얻는다. 어떤 `use` 로 얻는지는 SOP 도구 실행기가 정한다.

실행 층은 얻은 통합을 받는다(`attach`). 그 뒤에 난 실패는 `attach` 자신의 실패까지 실행 층이 활동 로그에 남긴다. 받기 전의 실패는 남기지 않는다. [핸들러 계약](CLE-NODE-INT-COMMON-HANDLER.md#6단계-계약)의 「얻은 통합에만 기록한다」 규칙을 한 곳에서 지킨다.

## 인터페이스

위치는 `codebase/backend/src/nodes/integration/_ops/` 의 `IntegrationOps` 다. `IntegrationOpsModule` 이 Nest provider 로 한 번 등록해 내보낸다. 실행 층을 주입받는 모듈은 provider 를 따로 등록하지 않고 이 모듈을 import 한다. 지금은 실행 엔진 모듈과 SOP 도구 실행기 모듈 둘이다. 그래서 AI 에이전트 브리지와 SOP 도구 실행기가 같은 인스턴스를 쓴다. 브리지에는 노드 핸들러 의존성(`HandlerDependencies.integrationOps`)으로 넘긴다. 노드 핸들러는 같은 클래스의 인스턴스를 직접 만든다. 실행 층이 들고 있는 것은 SMTP 연결 풀뿐이라 어느 인스턴스로 불러도 결과가 같다.

```ts
type OpTarget =
  | { service: 'cafe24' | 'makeshop'; operationId: string; resource?: string;
      params: Record<string, unknown>; pagination?: unknown;
      declaredEffect?: 'read' | 'write' }
  | { service: 'http'; request: HttpOpRequest; baseUrlOnly?: boolean;
      declaredEffect?: 'read' | 'write' }
  | EmailOpTarget | WebhookOpTarget;  // 하위 문서 「이메일 · 웹훅 대상」

interface HttpOpRequest {
  method: string; url: string; query?: Record<string, string>;
  headers?: Record<string, string>; body?: unknown;
  bodyType?: string; responseType?: string; followRedirects?: boolean;
}

interface OpContext {
  nodeExecutionId?: string; workflowId?: string; nodeId?: string | null;
  dryRun: 'off' | 'writes' | 'all'; signal?: AbortSignal; timeoutMs?: number;
  rateLimitRetry?: 'on' | 'off'; rules?: 'node' | 'tool';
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
  | { kind: 'response'; status?: number; body: unknown; meta: OpMeta; durationMs: number }
  | { kind: 'mocked'; wouldHaveCalled: Record<string, unknown> }
  | OpFailure;

interface OpFailure {
  kind: 'failed'; code: string; message: string;
  requestSent: boolean; timedOut?: true; fromResponse?: true;
  status?: number; refused?: 'auth' | 'temporary' | 'permanent';
  response?: unknown; unclassified?: true;
  invalidInput?: { missing: string[] } | { violation: string };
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
- `validate` 는 필수 필드 · 제약 · 페이지 입력을 본다. 필수 필드 · 제약 실패에는 `invalidInput` 을 싣는다. HTTP 는 늘 통과한다.
- `attach` 는 유형 · 연결 상태를 본다(`INTEGRATION_TYPE_MISMATCH` · `INTEGRATION_NOT_CONNECTED`). HTTP 는 여기서 자격 증명을 해석하고 완전성도 본다. 노드의 모의 미리보기에 `base_url` 을 이은 URL 이 들어가기 때문이다.
- `send` 는 자격 증명 완전성 확인, 조립과 외부 호출, 활동 로그를 한다. HTTP 는 통합 없이도 보낸다(인증 `none` · `custom`). 그때는 `attach` 를 부르지 않고 활동 로그도 없다.
- `HttpOpRequest` 는 평가가 끝난 요청이다. `url` 이 상대 경로면 붙인 통합의 `base_url` 에 잇는다. `headers` 는 통합의 `default_headers` 위, 자격 증명 헤더 아래에 놓인다. `GET` · `HEAD` 에는 본문을 싣지 않는다. `followRedirects` 가 없으면 통합을 붙였을 때만 리다이렉트를 따라간다. HTTP 호출의 `api` 는 `label` 이 없고 `path` 가 query 를 뺀 `host+path` 다.
- 조립한 operation 경로에 자리표시자가 남으면 보내지 않고 `INTEGRATION_CALL_FAILED`(`requestSent: false`)를 돌려주고 활동 로그에 한 줄 남긴다. 메시지 접두 `*_UNRESOLVED_PATH_PARAM:` 는 코드가 아니다.
- `baseUrlOnly` 이면 이은 URL 의 origin 이 연결의 `base_url` origin 과 같아야 한다. 다르거나 `base_url` 이 없으면 보내지 않고 `HTTP_ORIGIN_MISMATCH`(`requestSent: false`)를 돌려준다. 통합이 붙어 있으면 활동 로그에 한 줄 남긴다. SOP 의 HTTP 바인딩이 쓴다. 판정은 `send` 에서 하므로 모의로 대신한 호출은 판정하지 않는다. 리다이렉트 홉의 origin 은 보지 않고 홉마다 사설망 차단만 다시 본다. 코드는 [에러 코드 카탈로그 — 통합 노드](../CLE-API/CLE-API-ERRCODES-INTNODE.md)에 있다.
- `timeoutMs` 는 요청 한 번의 한도다(기본 30초). 429 대기와 재시도까지 묶은 한도는 호출자가 `signal` 로 건다. SOP 실행기는 `timeoutMs` 를 넘기지 않고 30초 시한을 `signal` 에 싣는다.
- `rules` 는 에러 코드 규칙이다. 기본값은 `'node'` 이고 브리지만 `'tool'` 을 넘긴다([결과와 에러 「도구 경로 규칙」](CLE-NODE-INT-COMMON-OPS-RESULT.md#도구-경로-규칙)).
- `rateLimitRetry` 와 `retryAfterMs` 는 [결과와 에러 「다시 보내기」](CLE-NODE-INT-COMMON-OPS-RESULT.md#다시-보내기)가 정한다.

### 결과와 에러

취소는 다시 던지고 그 밖의 실패는 `OpFailure` 로 돌려준다. 호출자가 건 시한은 `timedOut` 을 붙인 결과다. `requestSent` · `status` · `fromResponse` · `invalidInput` 의 뜻과 도구 경로 규칙은 [결과와 에러](CLE-NODE-INT-COMMON-OPS-RESULT.md#결과와-에러)가 정한다.

### 권한 범위

`describe(…).requiredScope` 와 `scopeStatus` 는 판정 값만 준다. `send` 와 `run` 은 권한 범위를 보지 않는다. 판정 규칙과 호출자별 처리는 [결과와 에러 「권한 범위」](CLE-NODE-INT-COMMON-OPS-RESULT.md#권한-범위)가 정한다.

### 다시 보내기

실행 층은 쓰기 호출을 스스로 다시 보내지 않는다. 클라이언트의 401 재전송과 429 재전송, `rateLimitRetry: 'off'` 는 [결과와 에러 「다시 보내기」](CLE-NODE-INT-COMMON-OPS-RESULT.md#다시-보내기)가 정한다.

### 6단계 계약과 맞물리는 방식

1 · 2단계는 호출자, 3단계는 `attach`, 4단계(자격 증명 완전성 · 쇼핑몰 식별자 형식)와 5단계는 `send`, 6단계 활동 로그는 실행 층이 맡는다. HTTP 는 자격 증명 완전성을 `attach` 에서 본다.

`IntegrationHandlerBase` 의 `assertUsable` · `logUsage` 는 실행 층의 같은 규칙을 부르는 얇은 함수로 남긴다. 실행 층을 쓰지 않는 다른 통합 노드가 계속 쓰기 때문이다.

### 호출자별 순서

| 호출자 | 부르는 순서 |
| --- | --- |
| Cafe24 · MakeShop 노드 | `begin` → `shouldMock` 이면 모의 출력 → `validate` → 통합 얻기 · `attach` → `send` |
| 브리지 | `begin`(`rules: 'tool'`) → `validate` → `shouldMock` 이면 모의 응답 → `attach`(`buildTools` 에서 얻은 통합) → `send` |
| HTTP Request 노드 | `begin` → 통합 인증이면 얻기 · `attach` → dry-run 이면 모의 출력(`dryRun: 'all'`) → `send` |
| Send Email 노드 | `begin` → `validate` → `shouldMock` 이면 모의 출력 → 통합 얻기 · `attach` → `send` |
| SOP 실행기 | `run` 하나. 안에서 `begin` → `validate` → 모의 판정 → `acquire` · `attach` → `send` |

노드와 브리지는 옮기기 전 순서를 지킨다. 그래서 필수 필드가 빠진 쓰기 operation 을 dry-run 으로 부르면 지금처럼 노드는 모의 출력을 내고 브리지는 `*_MISSING_FIELDS` 를 낸다. 새 호출자는 표준 순서인 `run` 을 쓴다.

## dry-run 판정

`effect` 는 operation 메타데이터 규칙(HTTP 는 메서드)과 호출자가 선언한 부수효과로 정하고, `dryRun` 모드(`off` · `writes` · `all`)가 어느 호출을 모의로 대신할지 정한다. 모의로 대신한 호출은 활동 로그를 남기지 않는다. 규칙은 [dry-run 과 응답 필드 「dry-run 판정」](CLE-NODE-INT-COMMON-OPS-DRYRUN.md#dry-run-판정)이 정한다.

## 응답 필드 메타데이터

SOP 승인 검증과 바인딩 편집기가 쓸 응답 필드는 생성기가 api-catalogs 의 응답 표에서 런타임 표로 옮기고 `describe` 가 `responseFields` 로 낸다(5단계). 범위와 공개 부가 정보는 [dry-run 과 응답 필드 「응답 필드 메타데이터」](CLE-NODE-INT-COMMON-OPS-DRYRUN.md#응답-필드-메타데이터)가 정한다.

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

단계마다 PR 하나로 나눈다. 단계별 구현 여부는 문서 첫머리의 「구현 상태」를 본다.

1. **고정 테스트.** 코드를 옮기기 전에 dry-run 판정과 호출자별 순서, 활동 로그 행(행이 없어야 하는 경우 포함), 에러 코드 표, 노드 출력과 도구 결과를 테스트로 고정한다(「구현 위치」). 옮기는 동안 기대값은 바꾸지 않는다.
2. **층 추출 · 노드 전환.** Cafe24 · MakeShop 노드의 조립 · 분류 코드를 `_ops/` 로 옮기고 노드가 실행 층을 부르게 바꾼다. 노드 테스트가 가장 촘촘해서 먼저 옮긴다.
3. **브리지 전환.** 브리지가 Nest provider 로 받은 실행 층을 `rules: 'tool'` 로 부른다. 도구 이름 · 세션 · 인자 JSON 검사(`*_MCP_*` 코드)는 브리지에 남는다. 권한 범위 거르기는 실행 층의 판정 함수를 쓴다.
4. **HTTP 전송 경로.** 자격 증명 해석부터 응답 읽기까지와 `http-credentials.ts` · `http-redirect.ts` 를 실행 층으로 옮긴다.
5. **응답 필드 메타데이터.** [Cafe24 operation 메타데이터 「응답 필드」](CLE-C24-META#9-응답-필드)를 따라 [dry-run 과 응답 필드 「응답 필드 메타데이터」](CLE-NODE-INT-COMMON-OPS-DRYRUN.md#응답-필드-메타데이터)의 생성기 · 런타임 표 · 부가 정보를 더한다.
6. **SOP 실행기 연결.** SOP 도구 실행기의 「공통 실행 층 호출」 단계가 `run` 을 부른다.

### 의도한 동작 변경

기존 호출자의 동작을 바꾸는 것은 브리지 둘이다. 고정 테스트의 기대값을 바꾸는 커밋을 따로 두고 관련 문서를 함께 고친다.

- **취소 신호.** 브리지 호출 맥락(`ProviderExecCtx`)에 취소 신호를 더하고 실행 층이 그 신호를 클라이언트에 넘긴다. 실행이 취소되면 도구 호출도 요청 한도를 기다리지 않고 끊긴다.
- **연결 상태 확인.** 브리지도 도구 호출마다 `attach` 로 통합의 연결 상태를 본다. 같은 실행 안에서 앞선 호출의 인증 실패로 통합이 `error` 가 되면 뒤 호출은 보내지 않고 `INTEGRATION_NOT_CONNECTED` 를 낸다. 이 호출은 활동 로그에 한 줄 남는다. 상태는 다시 조회하지 않고 `buildTools` 에서 얻은 통합 객체에서 읽는다. API 클라이언트가 인증 실패를 기록하면서 그 객체의 상태도 `error` 로 바꾸기 때문이다. 그래서 도구를 실행할 때 통합을 다시 조회하지 않는다는 [통합 노드 공통 — 핸들러 실행 계약](CLE-NODE-INT-COMMON-HANDLER.md) 규칙은 그대로다. `buildTools` 는 연결된 통합만 도구로 내놓으므로 첫 호출의 결과는 바뀌지 않는다.

브리지 활동 로그의 기대값은 바뀌지 않는다. 기록 조건을 노드 규칙(`nodeExecutionId` 만 본다)으로 모아도 실제 실행에는 `workflowId` 가 늘 있어 행 수가 같다([MCP 클라이언트 — 에러 처리 「활동 로그」](../CLE-INT/CLE-INT-MCP-ERROR.md#활동-로그)). 실행 층도 기록을 기다린 뒤 결과를 돌려주므로 브리지가 도구 결과를 돌려주는 시점도 같다. 고정 테스트가 성공 · HTTP 실패 · 전송 실패마다 기록이 끝나기 전에는 도구 결과가 나오지 않는지 본다. 브리지의 에러 코드와 도구 결과도 바뀌지 않는다. 실행 층이 브리지 호출에 도구 경로 규칙을 쓰기 때문이다.

브리지의 경로 자리표시자 검사는 3단계에서 실행 층 조립 검사로 바뀐다. 자리표시자 필드는 모두 필수라 `validate` 가 같은 `*_MISSING_FIELDS` 로 먼저 걸러서 결과는 그대로다.

시한 결과 · `requestSent` · `acquire` 실패 결과 · 429 재전송 끄기는 새 호출자에게만 걸리는 동작이라 기존 호출자의 기대값을 바꾸지 않는다.

### 회귀 위험과 확인

| 위험 | 확인 |
| --- | --- |
| 쓰기 operation 이 dry-run 에서 실제로 나간다 | 메타데이터 전수 판정 테스트, 기존 `dry-run-state-changing-get.spec.ts` · `dry-run-guard-classification.spec.ts` |
| 노드 dry-run 이 통합을 조회하거나 에러로 바뀐다 | 노드 고정 테스트에서 `getForExecution` 호출 0번과 모의 출력 비교 |
| 활동 로그 행이 빠지거나 늘어난다 | 행 고정 테스트 |
| 브리지가 기록을 기다리지 않고 도구 결과를 돌려준다 | 브리지 고정 테스트의 기록 대기 확인(성공 · HTTP 실패 · 전송 실패) |
| 에러 코드가 바뀌어 워크플로우 분기가 깨진다 | 코드 표 테스트, 노드 출력 비교 |
| 브리지의 도구 경로 코드가 노드 코드로 바뀐다 | 브리지 고정 테스트의 코드 표(401 · 403 · 429 응답, 분류되지 않은 예외)와 도구 결과 비교 |
| 자격 증명이 모의 미리보기 · 에러 · 로그에 실린다 | `_ops/http-operation.spec.ts` · `_ops/http-credentials.spec.ts` 의 가림 테스트. 4단계에서 노드 테스트의 것을 옮겼다 |
| SSRF 차단이 빠진다 | `common/utils/ssrf/` 테스트, `http-request.connect-guard.spec.ts` · `_ops/http-redirect.spec.ts` |
| 시한 · 취소 · 요청 한도 초과가 뒤섞인다 | `TimeoutError` 이유, `AbortError` 이유(`ServerAbortReason` 포함), `timeoutMs` 초과로 각각 끊는 테스트. 시한은 결과와 행 한 줄이고 세지 않는다. 취소는 다시 던지고 행이 없다. 한도 초과는 전송 실패로 센다 |
| operation 을 잘못 찾는다 | 서비스마다 operation ID 가 유일하고 경로 자리표시자 필드가 필수인지 보는 메타데이터 테스트 |
| 노드 · 브리지의 429 재전송이 꺼진다 | 옵션 없이 부른 클라이언트가 429 에 2번 다시 보내는지 보는 테스트 |

기존 노드 · 브리지 테스트와 e2e 는 단계마다 그대로 통과해야 한다.

## 구현 위치

- `codebase/backend/src/nodes/integration/ops-pin/` (1단계 고정 테스트와 공용 입력)
- `codebase/backend/src/nodes/integration/_ops/` (2단계 실행 층과 단위 테스트, 3단계 Nest provider, 4단계 HTTP 전송 경로 `http-operation.ts` · `http-credentials.ts` · `http-redirect.ts`, 5단계 `describe` 의 `responseFields`)
- `codebase/backend/src/nodes/integration/send-email/send-email.handler.ts` (Send Email 노드의 설정 해석과 출력 조립)
- `codebase/backend/src/nodes/integration/_ops/integration-ops.module.ts` (실행 층 provider 를 등록하고 내보내는 `IntegrationOpsModule`)
- `codebase/backend/src/nodes/integration/http-request/http-request.handler.ts` (4단계 HTTP Request 노드의 설정 해석과 출력 조립)
- `codebase/backend/src/nodes/integration/_base/operation-node.ts` (노드 쪽 호출 순서와 출력 모양)
- `codebase/backend/src/nodes/ai/ai-agent/tool-providers/` (3단계 브리지 쪽 호출 순서와 도구 결과 모양)
- `codebase/backend/src/modules/execution-engine/handlers/node-handler-dependencies.provider.ts` (3단계 실행 층을 브리지에 넘기는 곳)
- `codebase/backend/src/nodes/ai/ai-agent/ai-turn-executor.ts` (3단계 도구 호출 맥락의 취소 신호)
- `codebase/backend/src/scripts/generate-cafe24-response-fields.ts` (5단계 응답 필드 생성기)
- `codebase/backend/src/nodes/integration/cafe24/metadata/response-fields.generated.ts` (5단계 생성한 응답 필드 표)
- `codebase/backend/src/nodes/integration/cafe24/metadata/public-meta.ts` (5단계 노드 정의 API 부가 정보의 `effect` · `responseFields`)
- `codebase/backend/src/nodes/integration/makeshop/metadata/public-meta.ts` (5단계 노드 정의 API 부가 정보의 `effect`)
- `codebase/backend/src/modules/sop/tool/sop-tool-executor.ts` · `codebase/backend/src/modules/sop/tool/sop-tool.module.ts` (6단계 `run` 을 부르는 SOP 도구 실행기와 실행 층 모듈 import)

## Rationale

### 통합 operation 실행 층을 하나로 둔다

결정일: 2026-12-03

호출자마다 조립을 두지 않고 실행 층 하나를 쓴다.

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

### origin 이탈에는 새 코드를 둔다

결정일: 2026-12-04

`baseUrlOnly` 의 origin 이탈과 `base_url` 없음은 `HTTP_ORIGIN_MISMATCH` 다.

- 차단 코드는 차단 판정에만 쓴다([통합 노드 공통](CLE-NODE-INT-COMMON.md) 규칙 9). origin 이탈은 주소 판정이 아니라 연결 범위를 벗어난 구성 문제라서 [에러 코드 규약](../CLE-API/CLE-API-ERRCODES.md) 규칙 6 대로 새 코드를 만든다.
- `base_url` 이 없으면 이을 origin 이 없어 어느 URL 도 연결 범위 안에 들지 못한다. 그래서 같은 코드다.
- 기각한 안: `HTTP_BLOCKED` 를 쓰고 규칙 9 에 예외를 더한다. 예외가 리다이렉트 한도 초과에 이어 둘이 되고 활동 로그에서 사설망 차단과 구성 문제가 섞인다.

### HTTP 는 자격 증명 완전성을 `attach` 에서 본다

결정일: 2026-12-05

Cafe24 · MakeShop 은 자격 증명 완전성을 `send` 에서 보지만 HTTP 는 `attach` 에서 본다.

- HTTP Request 노드는 dry-run 모의 출력 전에 `attach` 한다. 모의 미리보기에 `base_url` 을 이은 URL 이 들어가서 자격 증명을 그때 해석해야 한다.
- 자격 증명 해석과 완전성 확인은 옮기기 전부터 한 함수(`resolveHttpCredentials`)가 한다. 값이 빠지면 해석 결과 대신 실패를 돌려주므로 둘을 나눌 수 없다.
- 노드 출력 코드와 활동 로그 행은 그대로다(1단계 고정 테스트).

### 채워지지 않은 경로 자리표시자는 조립에서 거른다

결정일: 2026-12-04

- 경로 자리표시자 필드는 모두 필수 필드다(메타데이터 테스트로 고정). 값이 비면 `validate` 가 `*_MISSING_FIELDS` 로 먼저 거른다. 조립의 검사는 메타데이터가 이 규칙을 어겼을 때만 걸린다.
- 메타데이터 결함은 입력 잘못이 아니라서 노드가 지금 내는 `INTEGRATION_CALL_FAILED` 를 그대로 쓴다.
- 기각한 안: `validate` 가 자리표시자를 따로 보고 `*_MISSING_FIELDS` 를 낸다. 필수 필드 검사와 겹치고 메타데이터 결함을 입력 잘못으로 보인다.

### 옮기기 전에 동작을 테스트로 고정한다

결정일: 2026-12-03

추출은 코드 네 벌과 HTTP 전송 경로를 함께 건드린다. dry-run 판정 · 활동 로그 행 · 에러 코드는 출력만 봐서는 차이가 드러나지 않는다.

- 기각한 안: 추출하면서 테스트를 쓴다. 바뀐 코드에 맞춰 기대값을 쓰게 되어 회귀를 잡지 못한다.

### 이름과 dry-run 용어

결정일: 2026-12-04

제목과 본문은 [용어 사전 — 통합](../CLE-GLOSSARY-INT.md) 을 따라 「통합」 으로 쓴다. dry-run 용어는 [용어 사전 — 실행](../CLE-GLOSSARY-EXEC.md) 을 따라 노드는 모의 출력, 브리지와 SOP 실행기는 모의 응답으로 쓴다.

### 본문을 하위 문서로 나눈다

결정일: 2026-12-05

3단계를 반영하기 전 본문이 19,991자로 한도(20,000자)에 닿았다. 실패 결과 · 권한 범위 · 다시 보내기는 [결과와 에러](CLE-NODE-INT-COMMON-OPS-RESULT.md)로, dry-run 판정과 응답 필드 메타데이터는 [dry-run 과 응답 필드](CLE-NODE-INT-COMMON-OPS-DRYRUN.md)로 옮겼다. 두 덩어리는 SOP 문서들이 따로 가리킨다. 옮긴 절의 결정 근거도 같은 문서로 옮기고 결정일은 그대로 두었다. 2026-12-25 에 더한 이메일 · 웹훅 대상은 처음부터 [하위 문서](CLE-NODE-INT-COMMON-OPS-MSG.md)에 둔다.

- 이 문서의 「결과와 에러」 · 「권한 범위」 · 「다시 보내기」 · 「dry-run 판정」 · 「응답 필드 메타데이터」 제목은 요약과 링크로 남긴다. 다른 문서가 이 제목들의 앵커를 가리킨다.
- 기각한 안: 중복 서술을 걷어내 한 문서에 둔다. 걷어낼 중복이 적어 4~6단계를 반영하면 다시 한도에 닿는다.

### 브리지도 도구 호출마다 연결 상태를 본다

결정일: 2026-12-05

브리지 호출 순서에 `attach` 를 둔다. 실행 층은 `attach` 가 성공한 호출만 보내고 활동 로그 기록 대상도 `attach` 로 정한다. 브리지만 `attach` 를 건너뛰면 실행 층 안에 호출자별 경로가 생긴다.

- 앞선 호출이 인증 실패로 통합을 `error` 로 바꾼 뒤에도 같은 토큰으로 다시 보내는 것은 실패가 뻔한 외부 호출이다. 노드는 이미 호출마다 연결 상태를 본다.
- 기각한 안: 브리지만 연결 상태 확인을 건너뛰는 옵션을 둔다. 옵션 하나가 3단계 계약의 한 단계를 끄게 되고 그 호출의 활동 로그 규칙을 따로 정해야 한다.

### 실행 층은 Nest provider 로 넘긴다

결정일: 2026-12-05

브리지는 노드 핸들러 의존성에서 실행 층을 받는다. 브리지를 만드는 AI 에이전트 노드는 의존성 묶음(`HandlerDependencies`)만 받고 Nest 컨테이너를 직접 보지 않는다. 실행 층을 provider 로 두면 브리지 테스트가 실행 층 대역을 넣을 수 있고 API 클라이언트 주입도 한 곳에서 한다.

- 노드 핸들러는 지금처럼 인스턴스를 직접 만든다. 실행 층은 상태가 없어서 인스턴스가 둘이어도 동작이 같고, 노드까지 바꾸면 2단계에서 고정한 노드 테스트의 조립 코드가 함께 바뀐다.
- 2026-12-19: SOP 도구 실행기가 붙으면서 provider 등록을 `IntegrationOpsModule` 한 곳에 모았다. API 클라이언트를 잇는 코드가 한 벌로 남는다.
- 2026-12-25: SMTP 연결 풀이 들어왔지만 인스턴스마다 결과가 같아 그대로 둔다([근거](CLE-NODE-INT-COMMON-OPS-MSG.md#smtp-연결-풀은-실행-층-인스턴스마다-둔다)).
- 기각한 안: 실행 층을 쓰는 모듈마다 provider 를 등록한다. 인스턴스와 클라이언트를 잇는 코드가 모듈 수만큼 생긴다.
- 기각한 안: 브리지가 실행 층 인스턴스를 직접 만든다. 클라이언트 주입이 브리지 생성자마다 흩어지고 SOP 실행기가 붙을 때 같은 일을 또 한다.
