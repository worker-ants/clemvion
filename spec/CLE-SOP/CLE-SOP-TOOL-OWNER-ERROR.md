---
id: "CLE-SOP-TOOL-OWNER-ERROR"
title: "SOP 도구 실행기 — 에러 분류 기준"
type: "design"
version: 7
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-TOOL-OWNER"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-TOOL", "CLE-SOP-TOOL-OWNER"]
area: "CLE-SOP"
content_hash: "25c4474455b5ed9a4a1056f18a9f16ffc3dd36442081bc636a23f914f7baf533"
read_as: "approved_fallback"
task: "CLE-T-H04HYM"
source_paths: []
mirror_sha256: "e35715b72738217d7c8a4649985dcf2d30f00dd7ccb6d50bf90400ef5e42503c"
etag: "sha256-9e9bab3ab711c6014884edf026870155f3017e537a89c124bb8f32ec6a189e58"
---
## 개요

[SOP 도구 실행기](CLE-SOP-TOOL.md#실행-7단계) 7단계의 에러 분류를 정한다. 실행 층 실패를 일곱 분류로 나누는 기준과 실행기 코드의 이름을 정한 결정이 있다. 코드마다의 분류와 나는 때는 상위 문서의 [실행기 코드](CLE-SOP-TOOL-OWNER.md#실행기-코드) 표에 있다. 상위 문서는 [역할 · 소유권 · 에러 분류](CLE-SOP-TOOL-OWNER.md)이고 맡는 요구사항은 그 문서의 [하위 문서](CLE-SOP-TOOL-OWNER.md#하위-문서) 절에 있다.

역할 · 소유자 확인에서 나는 `not_found` · `auth` 의 조건은 상위 문서가 정한다. runner 가 분류마다 하는 일은 [확인 · 실행 · 처리 넘김](CLE-SOP-TURN-HITL.md#실행-6단계)이 정한다.

## 에러 분류

### 분류 기준

| 분류 | 기준 |
| --- | --- |
| `not_found` | 대상이 없거나 principal 의 것이 아니다 |
| `invalid_input` | 인자가 계약 입력이나 operation 입력에 맞지 않는다. 고객에게 다시 물으면 풀릴 수 있다 |
| `rejected` | 상대가 업무 규칙으로 요청을 거절했거나 보내기 전 상태 확인에서 이미 접수된 것으로 봤다. 같은 인자로 다시 보내도 같은 결과다 |
| `auth` | 연결 · 권한 · 역할 · 바인딩 · 실행기 구성 문제다. 고객이 풀 수 없다 |
| `unavailable` | 일시 장애다. 요청이 처리되지 않았다고 볼 수 있어 같은 실행 키로 다시 불러도 된다 |
| `unknown_outcome` | 쓰기 요청이 처리됐는지 모른다 |
| `output_mismatch` | 성공 응답이 계약 출력 규격과 맞지 않는다 |

runner 가 분류마다 어떻게 반응하는지는 [확인 · 실행 · 처리 넘김](CLE-SOP-TURN-HITL.md#실행-6단계)이 정한다.

실행 층 실패 결과는 네 가지를 알린다. `requestSent` 는 요청이 나갔을 수 있는지, `status` 는 상대 서버가 답한 HTTP 상태, `refused` 는 상태 코드로 옮길 수 없는 상대의 거절 종류, `timedOut` 은 입력 신호의 시한으로 끊겼는지다([결과와 에러](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#결과와-에러)). 실행기는 아래 순서로 나눈다. 워크플로우 바인딩은 실행 층을 거치지 않아서 자식 실행이 어떻게 끝났는지로 [따로 나눈다](CLE-SOP-TOOL-SERVICE-WF.md#실패).

1. `timedOut` 이 있으면 [시한과 취소](CLE-SOP-TOOL-CALL.md#시한과-취소)의 표로 나눈다.
2. `status` 가 있으면 아래 「상태 코드가 있는 실패」로 나눈다.
3. `refused` 가 있으면 아래 「상대의 거절」로 나눈다.
4. 나머지는 「상태 코드가 없는 실패」로 나눈다.

### 상태 코드가 있는 실패

| 상태 | 읽기 계약 | 쓰기 계약 |
| --- | --- | --- |
| 404 | `not_found` | `not_found` |
| 401 · 403 | `auth` | `auth` |
| 429 | `unavailable`. `Retry-After` 가 있으면 `retryAfterMs` | 같음 |
| 그 밖의 4xx | `rejected` | `rejected` |
| 실행 층이 따라가지 않은 3xx | `rejected` | `unknown_outcome` |
| 5xx | `unavailable` | `unknown_outcome` |

- 401 · 429 는 실행 층이 서비스에 따라 토큰을 갱신하거나 기다린 뒤에도 남은 것이다. Cafe24 쓰기는 429 를 받으면 다시 보내지 않고 바로 돌아온다. 그 429 도 `unavailable` 이고 호출 기록은 `not_executed` 다([Cafe24 쓰기 계약](CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)).
- 쇼핑몰이 이미 반품을 접수한 주문에 409 · 422 같은 4xx 를 돌려주면 `rejected` 다. 실행기는 상대의 거절 사유를 따로 가리지 않는다. Cafe24 클레임 생성은 보내기 전에 품목 상태를 보고 이미 접수됐으면 `rejected`(`SOP_TOOL_ALREADY_APPLIED`)다([클레임 상태 확인](CLE-SOP-TOOL-SERVICE.md#클레임-상태-확인)).
- 403 에 권한 범위 부족 신호가 있으면 실행 층이 통합 상태를 `insufficient_scope` 로 바꾼다. Cafe24 연결이면 실행기는 이 일이 생기지 않게 보내기 전에 권한 범위를 본다([권한 범위 확인](CLE-SOP-TOOL-SERVICE.md#권한-범위-확인)).
- 쓰기의 5xx 와 3xx 는 상대가 처리한 뒤 실패를 돌려줬을 수 있다.

### 상대의 거절

이메일과 MCP 바인딩에서만 온다. `refused` 를 정하는 표는 실행 층의 [이메일 실패 분류](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MSG.md#실패-분류)와 [MCP 실패 분류](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MCP.md#실패-분류)에 있다.

| `refused` | 분류 |
| --- | --- |
| `auth` | `auth` |
| `temporary` | `unavailable` |
| `permanent` | `rejected` |

셋 다 상대가 처리하지 않았다는 뜻이라 호출 기록은 `not_executed` 다. MCP 의 `isError` 는 처리했는지 알 수 없어서 `refused` 로 오지 않는다.

### 상태 코드가 없는 실패

`status` 도 `refused` 도 없이 요청을 보낸 쓰기(`requestSent: true`)는 코드와 무관하게 `unknown_outcome` 이다. 요청이 나간 뒤 응답 없이 끝났으니 상대가 처리했는지 모른다.

그 밖의 실패는 코드로 나눈다.

| 경우 | 읽기 계약 | 보내지 않은 쓰기(`requestSent: false`) |
| --- | --- | --- |
| 실행기의 연결 얻기에서 난 실패 | `auth` | `auth` |
| `*_MISSING_FIELDS` · `*_INVALID_PAGINATION` · `INVALID_TOOL_ARGUMENTS` | `invalid_input` | `invalid_input` |
| `*_UNKNOWN_OPERATION` · `MCP_UNKNOWN_TOOL` · `MCP_TOOL_CHANGED` | `auth`(`SOP_TOOL_BINDING_INVALID`) | 같음 |
| `INTEGRATION_TYPE_MISMATCH` · `INTEGRATION_NOT_CONNECTED` · `INTEGRATION_INCOMPLETE` · `INTEGRATION_AUTH_UNSUPPORTED` · `INTEGRATION_SERVICE_UNAVAILABLE` · `*_INVALID_MALL_ID` · `*_INVALID_SHOP_UID` | `auth` | `auth` |
| `HTTP_BLOCKED` · `HTTP_ORIGIN_MISMATCH` · `EMAIL_HOST_BLOCKED` · `MCP_HTTPS_REQUIRED` · `MCP_HOST_BLOCKED` · `MCP_AUTH_FAILED` | `auth` | `auth` |
| `MCP_TOOL_ERROR` | `rejected`. 바인딩에 `owner.path` 가 있으면 `not_found` | 오지 않는다. 늘 `requestSent: true` 다 |
| `MCP_READ_LIMIT_EXCEEDED` | 도구 호출의 응답을 읽다가 끊었으면(`requestSent: true`) `output_mismatch`, 연결 · 목록 조회의 응답이면 `unavailable` | `unavailable` |
| `*_TRANSPORT_FAILED` · `EMAIL_SEND_FAILED` · `INTEGRATION_CALL_FAILED` · `*_CALL_FAILED` · `MCP_CONNECT_FAILED` · `MCP_LIST_FAILED` · `MCP_TIMEOUT` · 분류되지 않은 실패 | `unavailable` | `unavailable` |

- 연결 얻기의 실패는 코드와 무관하게 `auth` 다. 실행 층은 `acquire` 실패를 `requestSent: false` 인 결과로 돌려준다. 실행기가 넘긴 `acquire` 에서 난 실패라서 실행기가 가릴 수 있다. 권한 범위 부족은 코드가 `SOP_TOOL_SCOPE_MISSING` 이다.
- 코드 뜻은 [공통 에러 코드](../CLE-NODE-INT/CLE-NODE-INT-COMMON-ERROR.md#공통-에러-코드)와 [에러 코드 카탈로그 — 통합 노드](../CLE-API/CLE-API-ERRCODES-INTNODE.md)가 정한다.
- `HTTP_BLOCKED` 는 대개 연결 `base_url` 이 사설망을 가리키는 구성 문제다. 연결 시점에 막히면 `requestSent: false` 라서 쓰기도 `auth` 다. 리다이렉트 단계에서 막히면 `requestSent: true` 이고 앞 요청이 처리됐을 수 있어서 쓰기는 결과 모름이다.
- `HTTP_ORIGIN_MISMATCH` 는 이은 URL 이 연결 `base_url` 의 origin 을 벗어났거나 `base_url` 이 없는 구성 문제다. 실행 층이 보내기 전에 막으므로 늘 `requestSent: false` 이고 쓰기도 `auth` 다.
- `EMAIL_HOST_BLOCKED` 는 통합의 SMTP host 가 사설망을 가리키는 구성 문제다. 늘 연결 전에 막힌다.
- MCP 바인딩의 실패를 경우마다 적은 표는 [MCP 바인딩 「실패」](CLE-SOP-TOOL-SERVICE-MCP.md#실패)에 있다. 도구를 부르기 전의 연결 · 목록 조회 실패는 `requestSent: false` 다.
- operation 경로 자리표시자를 채우지 못한 실패는 `INTEGRATION_CALL_FAILED` 로 오고 보내기 전이라 `requestSent: false` 다. 그래서 쓰기도 `unavailable` 이고 기록은 `not_executed` 다. 다시 불러도 풀리지 않지만 runner 재시도 횟수 안에서 끝난다. 바인딩이 operation 경로 값을 채우는지는 승인 검사가 본다.
- 보내지 않은 쓰기 실패는 상대가 처리하지 않은 것이 확실하다. 그래서 읽기와 같은 분류를 쓰고 호출 기록은 `not_executed` 다.

## 구현 위치

- `codebase/backend/src/modules/sop/tool/classify.ts` (실행 층 실패를 분류와 코드로 나누기)
- `codebase/backend/src/modules/sop/tool/sop-tool-codes.ts` (실행기 코드와 분류 · 고정 문장)
- `codebase/backend/src/modules/sop/tool/sop-tool-codes.spec.ts` (상위 문서의 코드표와 코드가 맞는지 보는 테스트)

## Rationale

### 상태 코드 없는 쓰기 실패는 요청을 보냈는지로 나눈다

결정일: 2026-12-03

- 구성 문제는 다시 불러도 풀리지 않는다. `auth` 로 두면 runner 가 바로 처리를 넘긴다.
- 보낸 뒤 응답 없이 끝난 쓰기는 상대가 처리했을 수 있다. `unavailable` 로 두면 기록이 `not_executed` 가 되고 runner 가 같은 실행 키로 다시 불러 두 번 접수된다. 그래서 결과 모름이다.
- 보내지 않은 쓰기는 처리되지 않은 것이 확실하다. 결과 모름으로 두면 대상 잠금이 잠금 시간 동안 남고 처리가 사람에게 넘어간다.
- 실행 층이 `requestSent` 를 싣는다([결과와 에러](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#결과와-에러)). 실행기는 이 값을 믿고 코드로 보내기 전 실패를 추측하지 않는다.
- 기각: 상태 코드 없는 쓰기 실패를 모두 결과 모름으로 두는 안. 실행 층이 보냈는지를 알리지 않던 때의 규칙이다. 위 셋째 이유로 바꿨다.
- 기각: 상태 코드 없는 실패를 모두 `unavailable` 로 두는 안. 보낸 뒤 연결이 끊긴 쓰기가 다시 나간다.
- 기각: 코드로 보내기 전 실패를 가리는 안. `*_TRANSPORT_FAILED` 는 보내기 전 시한과 보낸 뒤 시한에 같은 코드로 온다.

### 도구 실행기 코드 이름은 분류 이름을 따르고 바꾸지 않는다

결정일: 2026-12-17

SOP 에이전트 0단계 스펙의 일관성 검토(2026-12-04)에서 `SOP_TOOL_AUTH_FAILED` · `SOP_TOOL_BINDING_INVALID` · `SOP_TOOL_CALL_INVALID` 의 이름이 맡는 범위와 다르다는 지적이 나왔다([에러 코드 규약과 카탈로그](../CLE-API/CLE-API-ERRCODES.md#규칙) 규칙 1 · 4 · 6). 코드마다 맡는 범위는 [실행기 코드](CLE-SOP-TOOL-OWNER.md#실행기-코드) 표와 그 아래 문장이 적는다. 이름은 [SOP 에이전트 노드 — 실행](../CLE-NODE-AI/CLE-NODE-SOP-EXEC.md)이 카탈로그에 등록하면서 정했고 2026-12-24 에 분류를 정하는 이 문서로 결정을 옮겼다. NERV Task `CLE-T-SYTHXE` 에서 이름을 그대로 두기로 했다.

- 분류마다 따로 이름을 둔 조건에 들지 않는 실패는 분류 이름의 코드가 받는다(`SOP_TOOL_NOT_FOUND` · `SOP_TOOL_INVALID_INPUT` · `SOP_TOOL_REJECTED` · `SOP_TOOL_AUTH_FAILED` · `SOP_TOOL_UNAVAILABLE` · `SOP_TOOL_UNKNOWN_OUTCOME` · `SOP_TOOL_OUTPUT_MISMATCH`). `SOP_TOOL_AUTH_FAILED` 는 `auth` 분류(연결 · 권한 · 역할 · 바인딩 · 실행기 구성 문제)의 나머지를 받고 원인은 `sourceCode` 가 가른다. runner 는 분류를 보고 반응을 고른다.
- `SOP_TOOL_BINDING_INVALID` 의 세 조건(바인딩 에러, 쓸 수 없는 조합, 없는 operation)은 모두 승인 버전의 도구 바인딩을 고쳐야 풀린다. 고칠 곳이 같아 코드 하나로 둔다.
- 2026-12-26: 바인딩이 부르는 상대의 지금 규격과 맞지 않는 인자(MCP 도구의 인자, 워크플로우의 파라미터)도 `SOP_TOOL_BINDING_INVALID` 다. 없는 operation 처럼 바인딩과 상대가 어긋난 것이다. 바인딩이나 상대 가운데 하나를 고쳐야 풀린다.
- `SOP_TOOL_CALL_INVALID` 는 쓰기 계약을 실행 키 없이 부른 호출을 거절하는 요구사항이 이름으로 부른다([SOP 도구 실행기 「요구사항」](CLE-SOP-TOOL.md#요구사항)).
- 받는 쪽은 표의 정의로 판단한다(규칙 4). 이름을 더 정확하게 하려는 목적만으로 바꾸지 않는다(규칙 5). 뜻이 갈리는 새 조건이 생기면 규칙 6 대로 새 코드를 만든다.
- 이 결정은 이름 규칙을 다 따르지 못하는 이름을 유지하는 결정이다. 그래서 세 코드를 카탈로그에 올릴 때 [에러 코드 — 예외 · 내부 분류 · 은퇴 코드](../CLE-API/CLE-API-ERRCODES-EXCEPT.md#3-예외-등록-코드) 에도 올린다(규칙 7).
- 기각: `SOP_TOOL_AUTH_FAILED` 를 원인별 코드로 나누는 안. runner 반응은 분류 하나로 같아 얻는 것이 운영자 쪽 구분뿐이고 그 구분은 `sourceCode` 가 이미 준다. 코드가 늘면 카탈로그 등재 · 화면 표기 · 평가 픽스처도 함께 는다.
- 기각: 카탈로그에 올리기 전이니 지금 이름을 바꾸는 안. 요구사항 줄 · 실행기 코드 표 · 평가 픽스처 도구 · 테스트를 함께 고쳐야 하고 얻는 것은 이름의 정확성뿐이다(규칙 5).
