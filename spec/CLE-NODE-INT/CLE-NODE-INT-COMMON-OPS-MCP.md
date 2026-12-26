---
id: "CLE-NODE-INT-COMMON-OPS-MCP"
title: "통합 operation 실행 층 — MCP 대상"
type: "design"
version: 2
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-INT-COMMON-OPS"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-INT", "CLE-NODE-INT-COMMON", "CLE-NODE-INT-COMMON-OPS"]
area: "CLE-NODE-INT"
content_hash: "5b4824d2120ca74bc994c851d5569e4d428947577cc8d4ba8912c0245a536b32"
read_as: "approved_fallback"
task: "CLE-T-D5AEF6"
source_paths: []
mirror_sha256: "2c6e5c3bf78b5e22128b0b3406c7cae87c8b8002770abfbadacba6169ec3b614"
etag: "sha256-afed9ffc093d9dca63690853e0d5547540bdb305b85a49614dc419175a7d4d9e"
---
## 개요

[통합 operation 실행 층](CLE-NODE-INT-COMMON-OPS.md)이 외부 MCP 서버의 도구 하나를 부르는 규칙을 정한다. 인터페이스 형태와 호출자별 순서는 상위 문서가 정본이다.

- MCP 대상은 [SOP 도구 실행기](../CLE-SOP/CLE-SOP-TOOL.md)만 쓴다.
- AI 에이전트 노드가 외부 MCP 서버를 부르는 길은 실행 층을 거치지 않는다. 그 동작은 [MCP 클라이언트](../CLE-INT/CLE-INT-MCP.md)가 정하고 이 문서가 바꾸지 않는다.
- 연결 · URL 검증 · SSRF 차단은 두 길이 `McpClientService` 하나를 함께 쓴다([연결과 URL 검증](../CLE-INT/CLE-INT-MCP-CONN.md#자격-증명과-url-검증)).

SOP 쪽 규칙(바인딩 값, 응답에서 출력을 읽는 법, 도구 결과)은 [MCP 바인딩](../CLE-SOP/CLE-SOP-TOOL-SERVICE-MCP.md)이 정한다.

## 대상 형식

```ts
type McpOpTarget = {
  service: 'mcp';
  tool: string;
  args: Record<string, unknown>;
  inputSchema: Record<string, unknown>;
};
```

- `tool` 은 서버가 알린 원래 도구 이름이다. AI 에이전트가 LLM 에 보이는 `mcp_<sid>__` 접두 이름이 아니다.
- `inputSchema` 는 호출자가 저장해 둔 도구 입력 규격의 사본이다.
- `effect` 는 늘 쓰기다. `declaredEffect` 는 두지 않는다. 까닭은 [dry-run 판정](CLE-NODE-INT-COMMON-OPS-DRYRUN.md#dry-run-판정) 규칙 5에 있다.
- `dryRun` 이 `writes` 나 `all` 이면 연결하지 않는다. `wouldHaveCalled` 에는 도구 이름과 인자 이름만 싣고 인자 값은 싣지 않는다.
- `api` 는 `label` 이 도구 이름이고 `method` 와 `path` 는 null 이다. AI 에이전트의 외부 MCP 호출과 같다([외부 MCP 도구 호출의 `api_label` 은 도구 이름이다](../CLE-INT/CLE-INT-MCP-ERROR.md#외부-mcp-도구-호출의-api_label-은-도구-이름이다)).

## 보내는 순서

1. `validate` 는 인자를 `inputSchema` 사본과 대조한다. 맞지 않으면 `INVALID_TOOL_ARGUMENTS` 이고 `invalidInput` 을 싣는다. dry-run 에서도 본다.
2. `attach` 는 통합 유형(`mcp`)과 연결 상태를 본다.
3. `send` 는 자격 증명 완전성을 본 뒤 서버에 연결한다(connect 와 `initialize`).
4. `tools/list` 로 도구를 찾는다.
5. 찾은 도구의 지금 규격과 인자를 대조한다.
6. `tools/call` 을 한 번 부른다.
7. 세션을 닫고 활동 로그에 한 줄 남긴 뒤 결과를 돌려준다. 세션을 닫다가 난 실패는 결과를 바꾸지 않고 서버 경고 로그에만 남긴다.

호출마다 새로 연결하고 목록도 새로 받는다. 연결도 규격도 다음 호출에 넘기지 않는다.

### 도구 찾기

- `nextCursor` 가 있으면 다음 쪽을 이어 받는다. 이름이 같은 도구를 찾으면 멈춘다.
- 20쪽까지만 받는다. 그 안에 없으면 없는 도구로 본다. 같은 `nextCursor` 가 다시 와도 거기서 멈춘다.
- 쪽을 합친 크기가 [읽기 한도](../CLE-INT/CLE-INT-MCP-CONN.md#응답-읽기-한도)를 넘으면 넘긴 쪽을 버리고 멈춘다. 앞에서 받은 쪽에 없으면 없는 도구로 본다. 편집기의 [도구 목록 조회](../CLE-INT/CLE-INT-MCP-CONN.md#도구-목록-조회)도 같은 쪽까지만 보여 준다.
- 도구가 없으면 `MCP_UNKNOWN_TOOL`(`requestSent: false`)이다.

### 인자 대조

사본과 지금 규격에 같은 검사를 쓴다. 규격 최상위의 아래 항목만 본다.

| 항목 | 검사 |
| --- | --- |
| `required` | 이름마다 인자가 있어야 한다 |
| `properties` 와 `additionalProperties: false` | `properties` 에 없는 인자가 있으면 안 된다. `additionalProperties` 가 `false` 가 아니면 보지 않는다 |
| 인자마다의 `type` | `string` · `number` · `integer` · `boolean` · `array` · `object` · `null` 과 그 배열. 값의 종류가 그 가운데 하나여야 한다 |
| 인자마다의 `enum` | 단일 값 인자면 목록에 있는 값이어야 한다 |

- `$ref` · `anyOf` · `oneOf` · `allOf` 로 적은 인자는 종류와 선택지를 보지 않는다. 서버가 본다.
- `$ref` 를 따라가지 않는다. 외부 주소도 읽지 않는다.
- `pattern` 은 실행하지 않는다. 배열 원소와 객체 안쪽 필드도 보지 않는다.
- 사본과 맞지 않으면 `INVALID_TOOL_ARGUMENTS` 다. 사본과 맞는데 지금 규격과 맞지 않으면 규격이 바뀐 것이므로 `MCP_TOOL_CHANGED` 다. 두 실패 모두 `requestSent: false` 다.
- 설명이 바뀌었거나 선택 인자가 늘어난 것처럼 지금 인자를 그대로 받는 변경이면 보낸다.
- 태스크로만 부를 수 있다고 알린 도구(`execution.taskSupport: 'required'`)도 `MCP_TOOL_CHANGED` 다. 실행 층은 MCP 태스크를 쓰지 않는다.

### 시한과 다시 보내기

- `ctx.signal` 은 연결 · 목록 조회 · 도구 호출에 모두 걸린다. 동시 연결 수 제한에 걸려 기다리는 시간도 든다.
- 단계마다의 한도는 [타임아웃](../CLE-INT/CLE-INT-MCP-CONN.md#타임아웃)의 값이다. `ctx.timeoutMs` 를 넘기면 `tools/call` 의 한도를 그 값으로 바꾼다.
- 도구를 부른 뒤 신호로 끊으면 `notifications/cancelled` 를 보낸다. 서버가 실제로 멈췄는지는 알 수 없다.
- 실행 층은 어느 단계도 다시 보내지 않는다.

## 성공 응답

- JSON-RPC 결과가 왔고 `isError` 가 `true` 가 아니면 성공이다.
- `body` 는 `{ content, structuredContent? }` 다. 서버가 돌려준 값 그대로다. 응답을 읽는 단계의 한도는 `McpClientService` 가 걸고([응답 읽기 한도](../CLE-INT/CLE-INT-MCP-CONN.md#응답-읽기-한도)) `MCP_MAX_RESPONSE_BYTES` 판정과 내용을 읽는 일은 호출자가 한다.
- 응답에 `status` 가 없다.
- 도구가 알린 `outputSchema` 로 결과를 검사하지 않는다.

## 실패 분류

| 실패 | 코드 | `requestSent` | 함께 싣는 값 |
| --- | --- | --- | --- |
| 인자가 규격 사본과 맞지 않음 | `INVALID_TOOL_ARGUMENTS` | `false` | `invalidInput` |
| 통합 유형 · 연결 상태 · 자격 증명 문제 | [공통 에러 코드](CLE-NODE-INT-COMMON-ERROR.md#공통-에러-코드) | `false` | 없음 |
| 통합의 기본 헤더나 인증 헤더를 HTTP 헤더로 쓸 수 없음 | `INTEGRATION_INCOMPLETE` | `false` | 없음 |
| URL 이 https 가 아님 | `MCP_HTTPS_REQUIRED` | `false` | 없음 |
| 연결할 주소가 사설망 · 메타데이터 주소 | `MCP_HOST_BLOCKED` | `false` | 없음 |
| 연결 · 목록 조회에서 401 · 403 | `MCP_AUTH_FAILED` | `false` | 없음 |
| 그 밖의 연결 실패 | `MCP_CONNECT_FAILED` | `false` | 없음 |
| 그 밖의 목록 조회 실패 | `MCP_LIST_FAILED` | `false` | 없음 |
| 연결 · 목록 조회의 단계 한도 초과 | `MCP_TIMEOUT` | `false` | 없음 |
| 연결 · 목록 조회의 2xx 응답이 읽기 한도를 넘음 | `MCP_READ_LIMIT_EXCEEDED` | `false` | 없음 |
| 도구가 없음 | `MCP_UNKNOWN_TOOL` | `false` | 없음 |
| 지금 규격이 인자를 받지 않음, 태스크로만 부르는 도구 | `MCP_TOOL_CHANGED` | `false` | 없음 |
| `tools/call` 에 HTTP 401 · 403 | `MCP_AUTH_FAILED` | `true` | `status` |
| `tools/call` 에 HTTP 404 | `MCP_CALL_FAILED` | `true` | `refused: 'temporary'` |
| `tools/call` 에 그 밖의 2xx 밖 상태 | `MCP_CALL_FAILED` | `true` | `status` |
| JSON-RPC 에러 `-32601` · `-32602` | `MCP_CALL_FAILED` | `true` | `refused: 'permanent'` |
| 그 밖의 JSON-RPC 에러 | `MCP_CALL_FAILED` | `true` | 없음 |
| 결과가 `isError: true` | `MCP_TOOL_ERROR` | `true` | 없음 |
| `tools/call` 의 단계 한도 초과 | `MCP_TIMEOUT` | `true` | 없음 |
| `tools/call` 의 2xx 응답이 읽기 한도를 넘음 | `MCP_READ_LIMIT_EXCEEDED` | `true` | 없음 |
| 응답 없이 끊김, 읽을 수 없는 응답, 그 밖의 예외 | `MCP_CALL_FAILED` | `true` | 없음 |

- 호출자 시한이면 코드는 `MCP_TIMEOUT` 이고 `timedOut: true` 다. `requestSent` 는 `tools/call` 을 SDK 에 넘겼으면 `true`, 그 전이면 `false` 다. 취소는 다른 서비스와 같이 다시 던진다([결과와 에러](CLE-NODE-INT-COMMON-OPS-RESULT.md#결과와-에러)).
- 429 에 `Retry-After` 가 있어도 `retryAfterMs` 를 싣지 않는다. MCP SDK 가 응답 헤더를 넘겨주지 않는다.
- 연결 · 목록 조회의 실패에는 `status` 를 싣지 않는다. 이 단계의 404 는 URL 이 틀렸다는 뜻이고 도구의 대상이 없다는 뜻이 아니다.
- JSON-RPC 에러 코드와 `isError` 는 HTTP 상태가 아니므로 `status` 에 싣지 않는다.
- 읽기 한도를 넘겨 끊은 응답이 2xx 였어도 그 상태를 `status` 에 싣지 않는다. 2xx 밖 응답은 본문이 한도를 넘어도 상태 코드의 행을 따른다.
- 메시지는 [`sanitizeMcpErrorMessage`](../CLE-INT/CLE-INT-MCP-ERROR.md#활동-로그) 로 가린다. `MCP_TOOL_ERROR` 의 메시지는 고정 문구이고 서버가 돌려준 글은 결과 · 활동 로그 · 서버 로그에 싣지 않는다.
- `attach` 부터 난 실패는 활동 로그에 한 줄 남긴다. `tools/call` 전에 걸린 호출자 시한과 취소는 다른 서비스처럼 남기지 않는다. 코드가 `MCP_AUTH_FAILED` 면 통합 상태를 바꾸고 알린다([인증 실패 상태 전환](../CLE-INT/CLE-INT-MCP-ERROR.md#인증-실패-상태-전환)). 헤더로 쓸 수 없는 값은 서버에 보내기 전에 걸리므로 상태를 바꾸지 않는다.

## 구현 위치

- `codebase/backend/src/nodes/integration/_ops/mcp-operation.ts` (MCP 대상의 단계와 활동 로그)
- `codebase/backend/src/nodes/integration/_ops/mcp-failure.ts` (MCP 실패 분류)
- `codebase/backend/src/modules/mcp/mcp-input-schema.ts` (인자 대조. 승인 검증도 함께 쓴다)
- `codebase/backend/src/modules/mcp/mcp-connect-params.ts` (통합 자격 증명을 연결 값으로 바꾸기)
- `codebase/backend/src/modules/mcp/mcp-client.service.ts` (신호를 받는 연결 · 목록 · 도구 호출)

## Rationale

### 호출마다 연결하고 도구 목록을 받는다

결정일: 2026-12-26

- 인자를 지금 규격과 대조해야 바뀐 도구에 옛 인자를 보내지 않는다. 특히 쓰기는 보낸 뒤에는 되돌릴 수 없다.
- 실행기 호출은 서로 독립이다. 연결을 다음 호출에 넘기려면 고객 확인을 기다리거나 턴이 끝날 때 닫을 주체가 따로 있어야 한다.
- 늘어난 왕복 시간은 실행기 시한 안에서 쓴다. 시한이 도구를 부르기 전에 걸리면 `requestSent: false` 라서 쓰기도 다시 불러도 된다.
- 기각: 한 턴 안에서 연결과 목록을 다시 쓰는 안. 왕복이 줄지만 실행기에 턴 단위 상태와 닫는 규칙이 생긴다. 느린 서버가 실측으로 나오면 다시 본다.
- 기각: 도구 목록을 통합이나 프로세스에 저장하는 안. 저장한 규격이 낡으면 대조가 뜻이 없다. [capabilities 캐시를 두지 않는 결정](../CLE-INT/CLE-INT-MCP-CONN.md#capabilities-캐시를-채택하지-않는다-r-wontdo-cached-capabilities)과도 어긋난다.

### 규격이 달라져도 인자가 맞으면 보낸다

결정일: 2026-12-26

- 서버는 설명을 고치거나 선택 인자를 더하는 일이 잦다. 사본과 글자가 다르다고 막으면 멀쩡한 도구가 멈춘다.
- 막아야 하는 것은 지금 보내는 인자를 서버가 받지 못하는 경우다.
- 기각: 규격의 지문을 견주는 안. 위 첫째 이유로 버렸다.
- 기각: 견주지 않고 서버의 검증에 맡기는 안. 서버가 인자를 어떻게 다루는지는 서버마다 다르고 인자 오류를 `isError` 로 돌려주는 서버도 많다. 쓰기면 결과 모름이 되어 상담이 사람에게 넘어간다.

### 인자는 최상위 항목만 대조한다

결정일: 2026-12-26

- 도구가 바뀌어 생기는 어긋남은 대개 인자 이름 · 필수 여부 · 종류 · 선택지에서 드러난다.
- `pattern` 은 서버가 준 정규식이다. 실행하면 일부러 느리게 만든 식에 서버가 멈출 수 있다. 외부 `$ref` 를 읽으면 SSRF 길이 하나 더 생긴다.
- 기각: JSON Schema 검증 라이브러리를 새로 넣는 안. 위 두 위험을 따로 막아야 하고 얻는 것은 안쪽 필드 검사뿐이다.

### HTTP 404 와 JSON-RPC 에러 둘은 거절로 본다

결정일: 2026-12-26

- MCP 규격은 세션이 끝난 서버가 404 로 답하게 한다. 요청을 처리하지 않았다는 뜻이고 새로 연결하면 풀린다. `status` 로 실으면 호출자가 고객의 대상이 없다고 읽는다.
- `-32601`(메서드 없음)과 `-32602`(인자 오류)는 도구를 실행하기 전에 돌려주는 코드다. 나머지 코드는 실행 도중에도 올 수 있다.
- `refused` 의 뜻은 이메일과 같다. 상대가 처리하지 않겠다고 답했다는 표시다.
- 기각: JSON-RPC 에러를 모두 거절로 보는 안. `-32603`(내부 오류)은 일부를 처리한 뒤에도 온다.

### `isError` 는 거절로 보지 않는다

결정일: 2026-12-26

- 널리 쓰는 서버 라이브러리는 업무 거절, 인자 오류, 처리 도중의 예외를 모두 `isError: true` 로 돌려준다. 응답만 보고 셋을 가를 수 없다.
- 실행 층은 사실만 알린다. 읽기와 쓰기에서 어떻게 다룰지는 [MCP 바인딩](../CLE-SOP/CLE-SOP-TOOL-SERVICE-MCP.md#실패)이 정한다.

### 읽는 중에 끊은 도구 호출은 보낸 것으로 본다

결정일: 2026-12-26

NERV Task `CLE-T-D5AEF6` 에서 정했다.

- 응답이 오기 시작했으면 서버는 요청을 받았다. 쓰기를 다시 보내면 두 번 처리될 수 있어 `requestSent: true` 로 알린다.
- 2xx 를 `status` 로 실으면 호출자가 결과를 받은 호출로 읽는다. 받은 결과가 없으므로 싣지 않는다.
- 기각: `MCP_CALL_FAILED` 로 합치는 안. 활동 로그에서 네트워크 끊김과 가를 수 없어 한도를 늘려야 하는지 알기 어렵다.

### 헤더로 쓸 수 없는 값은 통합 상태를 바꾸지 않는다

결정일: 2026-12-26

NERV Task `CLE-T-R552S8` 에서 정했다. 전에는 `MCP_AUTH_FAILED` 로 끝나 통합이 `error(auth_failed)` 로 바뀌고 조치 필요 알림이 나갔다.

- 서버가 자격 증명을 거절한 적이 없다. 이름이나 값에 HTTP 헤더에 쓸 수 없는 글자가 들어 보내기 전에 멈춘 것이다.
- [웹훅 발송](CLE-NODE-INT-COMMON-OPS-MSG.md#요청-만들기)은 같은 실패를 `INTEGRATION_INCOMPLETE` 로 낸다. 두 서비스를 맞췄다. SOP 의 분류는 전과 같이 `auth` 다.
- [연결 테스트](../CLE-INT/CLE-INT-MCP-CONN.md#연결-테스트)와 도구 목록 조회는 그대로 `MCP_AUTH_FAILED` 를 낸다. 두 경로는 상태를 바꾸지 않는다.
- AI 에이전트 노드는 전부터 이 실패로 상태를 바꾸지 않는다. 연결 단계의 실패라 `MCP_CONNECT_FAILED` 진단만 남는다.
- 기각: `MCP_AUTH_FAILED` 를 두고 `logUsage` 에서 예외를 두는 안. 같은 코드가 상태를 바꿀 때와 바꾸지 않을 때로 갈린다.
