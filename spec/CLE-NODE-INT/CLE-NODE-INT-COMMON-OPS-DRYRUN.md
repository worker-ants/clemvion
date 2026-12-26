---
id: "CLE-NODE-INT-COMMON-OPS-DRYRUN"
title: "통합 operation 실행 층 — dry-run 과 응답 필드"
type: "design"
version: 7
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-INT-COMMON-OPS"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-INT", "CLE-NODE-INT-COMMON", "CLE-NODE-INT-COMMON-OPS"]
area: "CLE-NODE-INT"
content_hash: "928762b14a9cb2c0fba467c1e5105613bc16e135d30de96647f54fa51b52471f"
read_as: "approved_fallback"
task: "CLE-T-BR5WZN"
source_paths: []
mirror_sha256: "e4d786a629c26f5f6394579da2bca1c5eb5ce68fa972af11fde3013f3c9e834e"
etag: "sha256-ae83740a12ae3046c0a21e532606a231178a18bfc63d3933863e3f5eb1fd3f6c"
---
> 구현 상태: 구현됨

## 개요

[통합 operation 실행 층](CLE-NODE-INT-COMMON-OPS.md)이 dry-run 에서 어느 호출을 모의로 대신할지 정하는 규칙과, SOP 가 쓸 응답 필드 메타데이터를 정한다. 호출자별 순서는 상위 문서 「호출자별 순서」가 정본이다.

## dry-run 판정

`effect` 는 아래 다섯 가운데 하나라도 쓰기면 쓰기다.

1. Cafe24 · MakeShop 은 [재실행 — dry-run 「부수효과 판정」](../CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md#부수효과-판정) 규칙을 코드 한 곳에 둔다. 메타데이터 `method` 가 `GET` 이 아니거나 상태를 바꾸는 `GET` 예외 목록에 있으면 쓰기다. `scopeType` 은 보지 않는다.
2. HTTP 는 `GET` · `HEAD` 만 읽기다.
3. 호출자가 `declaredEffect: 'write'` 를 넘기면 쓰기다. SOP 실행기는 도구 계약의 부수효과를 넘긴다. 계약이 읽기여도 1 · 2 가 쓰기면 쓰기다.
4. 이메일 · 웹훅은 늘 쓰기다.
5. 외부 MCP 서버의 도구는 늘 쓰기다. 도구 계약이 읽기여도 같다. 도구가 상태를 바꾸는지 서버 밖에서 알 수 없기 때문이다([부수효과 판정](../CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md#부수효과-판정)).

| `dryRun` | 모의로 대신하는 호출 | 쓰는 곳 |
| --- | --- | --- |
| `off` | 없음 | dry-run 이 아닌 실행 |
| `writes` | `effect` 가 쓰기인 호출 | Cafe24 · MakeShop 노드, 브리지, Send Email 노드, SOP 실행기 |
| `all` | 모든 호출 | HTTP Request 노드. 노드 종류로 늘 부수효과로 본다 |

- SOP 실행기는 HTTP 바인딩도 `writes` 로 부른다. 그래서 GET · HEAD 읽기 바인딩은 dry-run 에서도 실제로 나간다. 상태를 바꾸는 GET 은 도구 계약에 쓰기로 적어야 한다. MCP 바인딩은 `writes` 로 불러도 위 5번 때문에 읽기 계약까지 모의 응답이다.
- 모의로 대신하면 `OpResult` 는 `{ kind: 'mocked', wouldHaveCalled }` 이고 겉모양은 호출자가 만든다. 노드의 모의 출력은 `buildDryRunMock` 이, 브리지의 모의 응답은 `buildDryRunMockedToolResult` 가 만든다([dry-run 의 AI 에이전트 도구](../CLE-EXEC/CLE-EXEC-RERUN-AGENT.md)). SOP 실행기의 모의 응답은 [SOP 도구 실행기](../CLE-SOP/CLE-SOP-TOOL.md)가 정한다.
- 모의로 대신한 호출은 활동 로그를 남기지 않는다. `run` 과 노드 순서에서는 통합도 얻지 않는다.
- `wouldHaveCalled` 에는 자격 증명을 싣지 않는다. HTTP 는 자격 증명 query 를 붙이기 전 URL 을 `sanitizeUrlCredentials` 로 가린 값과 본문 미리보기만 싣는다. 이메일은 받는 주소와 제목만, 웹훅은 본문 미리보기만 싣는다([대상 형식](CLE-NODE-INT-COMMON-OPS-MSG.md#대상-형식)). MCP 는 도구 이름과 인자 이름만 싣는다([대상 형식](CLE-NODE-INT-COMMON-OPS-MCP.md#대상-형식)).

## 응답 필드 메타데이터

SOP 에는 응답 필드가 필요하다. 승인 검증은 출력 매핑 경로와 소유권 `owner.path` 가 응답 표에 있는지 본다. 절차집 바인딩 편집기는 출력 경로를 응답 필드 트리에서 고른다([절차집 — 화면과 API](../CLE-SOP/CLE-SOP-BOOK-UI.md)).

생성기 `generate-cafe24-response-fields.ts` 가 api-catalogs 의 응답 필드 표를 런타임 표 `cafe24/metadata/response-fields.generated.ts` 로 옮긴다. 표의 키는 카탈로그 키(`cafe24.<resource>.<operation>`)다. 실행 층 `describe` 가 이 표에서 `responseFields` 를 낸다. 표에 그 operation 의 키가 없으면 `responseFields` 도 없다. 필드 형식 · 생성 절차 · 대조 테스트는 [Cafe24 operation 메타데이터 「응답 필드」](CLE-C24-META#9-응답-필드)가 정한다. MakeShop 응답 필드는 SOP 1단계 범위 밖이라 `describe` 가 `responseFields` 를 내지 않는다([MakeShop operation 메타데이터](CLE-MKS-META)). MakeShop 바인딩의 응답 경로는 승인 검증이 확인하지 못하고 경고만 낸다.

노드 정의 API(`GET /nodes/definitions`)의 공개 부가 정보는 operation 마다 `effect` 를 `describe` 에서 받아 싣는다. Cafe24(`operationsByResource`)는 `responseFields` 도 싣고 MakeShop(`PublicMakeshopExtras`)은 `effect` 만 싣는다. `effect` 는 dry-run 판정 규칙 1 의 값이고 `declaredEffect` 는 들어가지 않는다.

## 구현 위치

- `codebase/backend/src/nodes/integration/_ops/integration-ops.ts` (`effect` 와 `shouldMock` 판정, `describe` 의 `responseFields`)
- `codebase/backend/src/nodes/integration/_ops/cafe24-operation.ts` (Cafe24 operation 의 응답 필드 찾기)
- `codebase/backend/src/nodes/integration/_ops/http-operation.ts` (HTTP 의 `effect` 판정)
- `codebase/backend/src/nodes/integration/_ops/email-operation.ts` · `codebase/backend/src/nodes/integration/_ops/webhook-operation.ts` (이메일 · 웹훅의 `effect` 와 `wouldHaveCalled`)
- `codebase/backend/src/nodes/integration/_ops/mcp-operation.ts` (MCP 의 `effect` 와 `wouldHaveCalled`)
- `codebase/backend/src/nodes/core/dry-run.util.ts` (공통 부수효과 판정 함수 `isDryRunMockedOperation`)
- `codebase/backend/src/scripts/generate-cafe24-response-fields.ts` (응답 필드 생성기)
- `codebase/backend/src/nodes/integration/cafe24/metadata/response-fields.generated.ts` (생성한 응답 필드 표)
- `codebase/backend/src/nodes/integration/cafe24/metadata/public-meta.ts` (Cafe24 부가 정보의 `effect` · `responseFields`)
- `codebase/backend/src/nodes/integration/makeshop/metadata/public-meta.ts` (MakeShop 부가 정보의 `effect`)

## Rationale

### dry-run 은 모드와 선언한 부수효과로 판정한다

결정일: 2026-12-03

- HTTP Request 노드는 노드 종류로 늘 부수효과로 본다(기존 규칙). 그래서 `all` 모드를 둔다.
- SOP 는 읽기를 실제로 불러야 dry-run 으로 다음 단계를 검증할 수 있다. HTTP 바인딩은 메서드만으로 상태를 바꾸는 GET 을 가리지 못해 도구 계약의 부수효과를 함께 본다.
- 기각한 안: `scopeType` 으로 판정한다. 메서드와 어긋나는 행이 있어 기존 판정에서도 쓰지 않는다.
- 기각한 안: SOP 의 HTTP 바인딩도 늘 모의 응답으로 대신한다. 주문 조회 같은 읽기 도구가 실제 값을 받지 못해 위 둘째 이유를 지키지 못한다.
- 2026-12-26: MCP 바인딩은 읽기 계약도 모의 응답으로 대신한다. 위 둘째 이유를 지키지 못하는 예외다. HTTP 의 `GET` 처럼 읽기임을 알리는 표시가 없어 계약을 잘못 적으면 dry-run 이 실제 상태를 바꾼다. 대가와 기각한 안은 [MCP 바인딩](../CLE-SOP/CLE-SOP-TOOL-SERVICE-MCP.md#dry-run-에서는-읽기-계약도-부르지-않는다)에 있다.

### 응답 필드는 메타데이터 규약을 고쳐 더한다

결정일: 2026-12-03

5단계 전에는 런타임 메타데이터(`Cafe24OperationMetadata`)에 입력 규격과 `responseShape` 만 있었다. 응답 필드는 api-catalogs 의 응답 표에만 있어서 서버가 실행 중에 읽지 못했다.

메타데이터 형식과 카탈로그 동기 규칙의 정본은 Cafe24 operation 메타데이터 규약이다. 이 문서가 형식을 정하면 정본이 둘이 된다. 공개 부가 정보의 `effect` 는 `describe` 에서 받는다. 편집기가 읽기로 보인 operation 을 dry-run 이 모의로 대신하면 운영자가 결과를 잘못 읽는다.

- 기각한 안: 실행 층이 실행 중에 api-catalogs Markdown 을 읽는다. 형식 검사와 대조 테스트 밖에 놓이고 배포물에 저장소 문서를 실어야 한다.
- 기각한 안: 편집기가 공개 메타데이터의 `scope`(`scopeType`)로 부수효과를 보인다. dry-run 판정이 `scopeType` 을 보지 않는 이유와 같다.
