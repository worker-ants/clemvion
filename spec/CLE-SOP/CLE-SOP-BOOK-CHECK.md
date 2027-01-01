---
id: "CLE-SOP-BOOK-CHECK"
title: "절차집 — 승인 검증"
type: "design"
version: 17
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-BOOK"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-BOOK"]
area: "CLE-SOP"
content_hash: "916888ca8ccf0df4ffd6f17bf85f4821ee48c8f8467ac7767515e36ab299c0de"
read_as: "approved_fallback"
task: "CLE-T-3EXKX8"
source_paths: []
mirror_sha256: "f6d3e3f8219e61632ad2d4bb51a6442c199bc888ae8ae29df2c427c2d28490d6"
etag: "sha256-940a99c4813a269a53d1f185d61e96def5e602186dbedbef48a57ed8923c1c2b"
---
## 개요

[절차집](CLE-SOP-BOOK.md)의 승인 검증 항목과 결과 형식을 정한다. 승인 검증은 승인 전에 정의를 검사해 오류와 경고를 낸다. 오류가 하나라도 있으면 승인하지 못하고 경고는 승인을 막지 않는다. 이 문서에는 요구사항 번호가 없고 부모 문서의 승인 검증 요구사항을 자세히 적는다.

검사 대상 필드의 뜻은 [정의 형식](CLE-SOP-BOOK-SCHEMA.md)에 있다. 원형은 agent-demo 의 승인 검증(`AGE-VALIDATION`)이다. 실행기가 실행 때 다시 막는 조합은 [SOP 도구 실행기](CLE-SOP-TOOL.md)가 정한다. 승인 검증은 같은 조합을 승인 전에 먼저 막는다.

## 하위 문서

| 문서 | 다루는 것 | 자세히 적는 요구사항 |
| --- | --- | --- |
| 이 문서 | 언제 도는가, 입력과 범위, 결과 형식, 바인딩 검사 | 검증 입력, 승인 거절, 바인딩 검사 |
| [정의 검사](CLE-SOP-BOOK-CHECK-DEFINITION.md) | 정의 검사의 오류 · 경고 코드, agent-demo 와 다른 점 | ID · 예약어 · 절차 ID, 상태를 바꾸는 action 의 자동화 수준, 엄격한 참조값의 획득 단계, 안내 문서 임베딩 길이, 검색 계약을 가리키는 자리, 검색 계약의 출처와 접근 제한 |

요구사항 번호는 [절차집 「하위 문서」](CLE-SOP-BOOK.md#하위-문서)에 있다.

## 언제 도는가

| 때 | 대상 | 결과 |
| --- | --- | --- |
| 초안 저장 · 가져오기 · 버전 불러오기 | 저장한 초안 | 응답에 싣는다. 저장을 막지 않는다 |
| 검증 요청 | 요청 본문의 정의. 본문이 없으면 지금 초안 | 결과만 돌려주고 저장하지 않는다 |
| 승인 | 지금 초안 | 오류가 있으면 422 `PROCEDURE_BOOK_CHECK_FAILED` 와 결과로 거절한다 |

세 경우 모두 같은 검사를 돌리고 같은 형식으로 답한다. 요청 경로는 [화면과 API 「API」](CLE-SOP-BOOK-UI.md#api)가 정한다.

## 입력과 범위

- 입력은 정의, 서버의 operation 메타데이터, 서버 설정 `SOP_RELATION_MAX_HOPS` 뿐이다. 연결 · 외부 API · LLM · 임베딩 모델을 부르지 않는다. 정의와 서버 버전과 이 설정이 같으면 결과도 같다.
- 개념 · 절차 · 안내 문서 임베딩은 승인 검증에서 계산하지 않는다. 검증을 통과한 뒤 승인 단계가 계산한다([임베딩 저장](CLE-SOP-BOOK.md#임베딩-저장)).
- 노드 설정은 보지 않는다. 연결에 관한 경고도 내지 않는다. 연결이 있는지와 그 권한 범위는 노드 저장 때 그래프 경고(`sop_agent:connection-missing` · `sop_agent:connection-permission`)가 본다([설정과 포트](../CLE-NODE-AI/CLE-NODE-SOP-CONFIG.md#그래프-경고)). 승인 검증은 연결과 무관한 operation 성질(별도 승인이 필요한 권한 범위)만 경고한다.
- 정의 검사와 바인딩 검사는 따로 부를 수 있게 나눈다. SOP 골든셋 재생이 어느 쪽을 돌리는지는 [SOP 추적과 평가](CLE-SOP-EVAL.md)가 정한다.
- 상속을 푼 뒤에 보는 항목은 컴파일 결과로 본다. 상속 순환에 걸린 절차는 컴파일에서 빠지고 그 절차의 컴파일 뒤 항목은 보지 않는다.
- 개념에서 관계를 따라가는 깊이는 턴 처리의 `SOP_RELATION_MAX_HOPS`(기본 2)와 같은 값을 쓴다([서버 설정의 값](CLE-SOP-TURN-RESIL.md#서버-설정의-값)). 값이 다르면 승인 검증이 본 개념과 runner 가 찾는 절차가 어긋난다.
- `SOP_RELATION_MAX_HOPS` 를 바꿔도 이미 승인한 버전은 다시 검사하지 않는다. 값을 바꾼 뒤에는 워크스페이스 편집자가 쓰고 있는 승인 버전의 정의를 담아 검증 요청으로 다시 확인한다.
- 「1단계」라고 적은 검사는 1단계 범위의 제약이다. 뒤 단계에서 풀 때 이 문서와 도구 실행기 문서를 함께 고친다.

## 결과 형식

```json
{
  "ok": false,
  "errorCount": 2,
  "warningCount": 1,
  "issues": [
    { "severity": "warning", "code": "output-unspecified", "kind": "tool", "target": "stock.get", "path": "output", "message": "The contract has no output specification (output or rows), so its result isn't checked. Add the fields it returns." },
    { "severity": "error", "code": "binding-missing", "kind": "tool", "target": "stock.get", "path": "binding", "message": "The contract has no binding." },
    { "severity": "error", "code": "binding-output-unmapped", "kind": "tool", "target": "orders.get", "path": "binding.output", "message": "A required output is not mapped: status.", "params": { "reason": "output", "field": "status" } }
  ]
}
```

| 필드 | 뜻 |
| --- | --- |
| `ok` | 오류가 없으면 `true` |
| `errorCount` · `warningCount` | 찾은 오류 · 경고의 전체 수. `issues` 에서 뺀 문제도 센다 |
| `issues[].severity` | `error` · `warning` |
| `issues[].code` | [정의 검사](CLE-SOP-BOOK-CHECK-DEFINITION.md)와 아래 「바인딩 검사」 표의 코드. [에러 코드 카탈로그의 대상이 아니다](../CLE-API/CLE-API-ERRCODES.md#절차집-항목-코드) |
| `issues[].kind` | 대상 종류. `class` · `instance` · `relation` · `edge` · `procedure` · `tool` · `guide` |
| `issues[].target` | 대상 ID. 간선은 `<from>-<name>-><to>`, 순환은 `a → b → a` |
| `issues[].path` | 문제가 있는 자리. 대상 안의 필드 경로이고 정확히 알 때만 싣는다 |
| `issues[].targetTruncated` · `issues[].pathTruncated` | `target` · `path` 를 잘랐으면 `true` |
| `issues[].message` | 영문 설명. 끼울 값을 넣어 완성한 문장이다 |
| `issues[].params` | 설명에 끼운 값. 이름마다 문자열이나 숫자 하나다. 끼울 값도 `reason` 도 없으면 싣지 않는다(그래프 경고의 `{ message, params? }` 와 같은 모양이다). 바인딩에 적는 `params` 와는 다른 값이다 |

- `issues` 에는 오류를 먼저 담고 남은 자리에 경고를 담아 200건까지 싣는다. 자르는 길이와 전체 크기는 [승인 검증 결과의 한도](CLE-SOP-BOOK-UI-API.md#승인-검증-결과의-한도)가 정한다. `ok` 와 승인 거절은 뺀 문제까지 모두 보고 정한다.
- `path` · `params` · `targetTruncated` · `pathTruncated` 는 값이 없으면 키를 생략한다. 자리를 정확히 모르거나 끼울 값이 없거나 자르지 않은 문제가 정상 경로라서 [부재 표현 규약](../CLE-API/CLE-API-CONV-RESP.md#55-부재-표현-null-과-키-생략)의 (b) 를 따른다.
- `severity` 의 `error` · `warning` 은 화면에 「오류」 · 「경고」로 보인다. 이 문서의 「오류」 · 「경고」는 이 수준 이름이다.
- 실은 문제의 순서는 정의 검사 다음 바인딩 검사다. 각 검사 안에서는 정의의 순서를 따른다.
- 화면은 `kind` · `target` · `path` 로 편집 위치를 찾는다. `path` 가 없거나 잘렸으면 대상까지만 옮긴다.
- `params.path` 는 문장에 끼우는 값이고 편집 위치가 아니다. 응답 예시 안의 경로이거나 상위 절차에서 물려받은 자리일 수 있다. 화면을 옮길 때는 `issues[].path` 만 쓴다.
- 한 코드에 설명 문장이 여럿이면 `params.reason` 에 어느 문장인지 적는다. 문장이 하나인 코드에는 `reason` 이 없다. 같은 문제를 문장만 달리 적은 것이라 `reason` 이 달라도 심각도와 판정은 같다. `reason` 은 문장을 고르는 값이라 문장에 끼우지 않는다. 문장과 `reason` 값의 정본은 백엔드 영문 표(`procedure-book-check-messages.ts`)다.
- 절차 ID · 필드 이름처럼 절차집에 적은 값은 번역하지 않고 그대로 싣는다. 값이 여럿이면 `, ` 로 이은 문자열 하나로 싣는다.
- 한국어 화면은 `code` 와 `params` 로 한국어 문장을 고르고 다른 언어의 화면은 `message` 를 보인다. 고를 문장이 없거나 끼울 값이 빠졌으면 한국어 화면에도 `message` 가 보인다([백엔드 문구 매핑](../CLE-UI/CLE-UI-I18N-BACKEND.md#코드와-동적-메시지-매핑-규칙-5)).
- 승인할 때 남은 경고는 이 형식과 한도 그대로 버전에 저장하고 전체 수도 함께 저장한다. 저장한 경고는 나중에 고치지 않는다.

## 정의 검사

정의 검사의 오류 · 경고 코드와 agent-demo 와 다른 점은 [정의 검사](CLE-SOP-BOOK-CHECK-DEFINITION.md)에 있다.

## 바인딩 검사

### 오류

| 코드 | 걸리는 것 |
| --- | --- |
| `binding-missing` | `returns: data` 계약에 바인딩이 없다 |
| `binding-not-allowed` | `returns: guides` 계약에 바인딩이 있다 |
| `binding-unknown-operation` | Cafe24 · MakeShop `operation` 이 메타데이터에 없다 |
| `binding-unknown-field` | `params` 키가 그 operation 의 입력 필드에 없다. MCP 는 규격 사본이 `additionalProperties: false` 이고 `properties` 에 없는 인자를 적었을 때 걸린다 |
| `binding-field-kind-mismatch` | `params` 값의 모양이 operation 입력의 필드 종류와 맞지 않는다. 스칼라 입력에 JSON 배열 · 객체를 적었거나 배열 · 객체 입력에 단일 값 식을 적었다. MCP 는 아래 「MCP」대로 값의 종류와 선택지를 본다 |
| `binding-missing-required` | operation 의 필수 입력 · 경로 입력(`location: path`) · 조건부 필수 입력(한 개 이상 · 전부 아니면 없음)을 매핑하지 않았다. 경로 입력을 선택 계약 입력(`optional: true`)으로 매핑한 것과 이메일의 제목 · 본문을 선택 계약 입력으로 매핑한 것도 걸린다. MCP 는 규격 사본의 `required` 인자를 매핑하지 않았거나 선택 계약 입력으로 매핑했을 때 걸린다 |
| `binding-side-effect` | `read` 계약이 부수효과가 있는 호출에 바인딩됐다. Cafe24 · MakeShop 은 operation 의 `effect` 가 `write` 일 때, HTTP 는 메서드가 `GET` · `HEAD` 가 아닐 때, 이메일 · 웹훅은 늘 걸린다. MCP 와 워크플로우는 걸리지 않고 경고를 낸다 |
| `binding-bad-expression` | `$` 로 시작하는 값이 `$input.<필드>` · `$principal.userId` 가 아니고 `$$` 로 시작하지도 않는다. 배열 · 객체 입력과 HTTP · 웹훅 본문, MCP 인자, 워크플로우 파라미터는 잎 값마다 본다 |
| `binding-unknown-input` | `$input.<필드>` 의 필드가 계약 입력에 없다 |
| `binding-output-unmapped` | 계약 `output` · `rows` 의 필수 필드를 매핑하지 않았다 |
| `binding-output-unknown` | 매핑한 필드가 계약 `output` · `rows` 에 없다 |
| `binding-owner-missing` | `access: owner` 계약에 `owner.path` 와 `owner.check` 가 모두 없다 |
| `binding-owner-path-on-write` | 상태를 바꾸는 계약의 바인딩에 `owner.path` 가 있다(`access` 는 보지 않는다). 또는 상태를 바꾸는 `access: owner` 계약에 `owner.check` 가 없다 |
| `binding-owner-check-invalid` | `owner.check` 가 없는 계약 · 자기 자신 · `read` 가 아닌 계약 · 바인딩에 `owner.path` 가 없는 계약 · 바인딩에 다시 `owner.check` 가 있는 계약을 가리킨다. 또는 `params` 키가 대상 계약 입력에 없거나 대상 계약의 필수 입력을 채우지 않는다 |
| `binding-owner-service` | 1단계. MakeShop 바인딩이 `access: owner` 계약에 쓰였거나 `owner` 가 있거나 값 식 `$principal.userId` 를 쓴다 |
| `binding-write-service` | 1단계. MakeShop 바인딩이 상태를 바꾸는 계약에 쓰였거나 operation 의 `effect` 가 `write` 다. 실행 때는 도구 실행기가 같은 조합을 `auth` 로 막는다([SOP 도구 실행기](CLE-SOP-TOOL.md)) |
| `binding-http-path` | HTTP `path` 가 `/` 로 시작하지 않거나 스킴 · 호스트 · 쿼리 문자열 · `..` 을 담았다. 자리표시자와 `params.path` 가 어긋난다. `GET` · `HEAD` 에 `params.body` 가 있다 |
| `binding-email-recipient` | 이메일의 고정 받는 주소가 주소 형식이 아니거나 숫자 · 불리언이다. `$principal.userId` 를 받는 주소로 썼거나 `$input` 이 `number` · `boolean` 종류의 입력을 가리킨다 |
| `binding-mcp-schema` | MCP 바인딩에 `inputSchema` 가 없거나 최상위 `type` 이 `object` 가 아니거나 크기가 32KB 를 넘는다 |
| `binding-http-no-example` | HTTP 바인딩이나 `output` · `rows` 가 있는 웹훅 바인딩, `output` · `rows` · `owner.path` 가 있는 MCP · 워크플로우 바인딩에 `responseExample` 이 없다 |
| `binding-path-not-in-example` | HTTP · 웹훅 · MCP · 워크플로우 바인딩의 `output` · `rows` · `owner.path` 경로가 `responseExample` 에 없다. 이메일은 정해진 응답 모양에서 찾는다. `rows` 가 있으면 `rows.fields` 와 `owner.path` 는 예시 목록의 항목에서 찾는다 |

### 경고

| 코드 | 걸리는 것 |
| --- | --- |
| `binding-write-no-side-effect` | 상태를 바꾸는 계약이 부수효과가 없는 operation 이나 HTTP `GET` · `HEAD` 에 바인딩됐다 |
| `binding-path-unverified` | Cafe24 · MakeShop operation 에 응답 필드 목록(`responseFields`)이 없거나 출력 · 행 · `owner.path` 경로가 그 목록에 없다 |
| `binding-restricted-operation` | operation 이 별도 승인이 필요한 권한 범위에 속한다. 연결에 그 승인이 없으면 실행 때 실패한다 |
| `binding-mcp-read-unverified` | `read` 계약이 MCP 도구에 바인딩됐다. 도구가 조회만 하는지 확인할 수 없고 dry-run 에서는 모의 응답으로 대신한다 |
| `binding-workflow-read-unverified` | `read` 계약이 워크플로우에 바인딩됐다. 워크플로우가 조회만 하는지 확인할 수 없고 dry-run 에서는 모의 응답으로 대신한다 |

### Cafe24 와 MakeShop

- `binding-owner-service` · `binding-write-service` 는 MakeShop 바인딩에만 낸다. Cafe24 바인딩은 1단계에서 `access: owner` 계약 · `owner` · `$principal.userId` · 상태를 바꾸는 계약 · 쓰기 operation 을 모두 쓸 수 있다.
- Cafe24 바인딩의 `owner` 도 `binding-owner-missing` · `binding-owner-path-on-write` · `binding-owner-check-invalid` 를 HTTP 바인딩과 같이 받는다. 소유자 경로와 사전 조회 대상은 [Cafe24 소유자 도구](CLE-SOP-TOOL-SERVICE.md#cafe24-소유자-도구)에 있다.
- Cafe24 쓰기 계약은 도구 실행기가 429 재전송을 끄고 부른다([Cafe24 쓰기 계약](CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)). 승인 검증이 따로 보는 것은 없다.
- 회원 ID 출처 대조는 승인 때 하지 않고 실행 때 도구 실행기가 한다([회원 ID 출처 확인](CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)). 웹채팅 트리거의 회원 ID 출처와 맞는지는 노드 그래프 경고로 알린다([그래프 경고](../CLE-NODE-AI/CLE-NODE-SOP-CONFIG.md#그래프-경고)).

### 배열 · 객체 입력

Cafe24 · MakeShop 바인딩의 배열 · 객체 종류 입력은 JSON 값으로 적고 잎 값은 값 식이다([배열 · 객체 입력](CLE-SOP-BOOK-SCHEMA-BINDING.md#배열--객체-입력)).

- 승인 검증은 잎 값이 올바른 값 식인지만 본다. 잎마다 `binding-bad-expression` · `binding-unknown-input` 을 내고 MakeShop 바인딩의 잎에 쓴 `$principal.userId` 는 `binding-owner-service` 를 낸다.
- 원소 안의 필드 이름 · 형식은 operation 메타데이터에 없어서 보지 않는다. 실행 층이 operation 정의로 검사한다.
- 값의 모양과 필드 종류가 어긋나면 `binding-field-kind-mismatch` 다.

### 이메일과 웹훅

- 받는 주소는 `이름@도메인` 하나여야 한다. 표시 이름, 쉼표로 이은 주소, 큰따옴표로 묶은 이름은 오류다. 실행기도 같은 함수로 본다([받는 주소](CLE-SOP-TOOL-SERVICE-MSG.md#받는-주소)).
- `$input` 으로 적은 받는 주소의 값 출처는 실행 때만 알 수 있다. 승인 검증은 입력 종류만 본다.
- 이메일의 응답 모양은 `{ messageId, accepted, rejected }` 하나다. `accepted[0]` 처럼 목록 안을 가리키는 경로도 쓸 수 있다.
- 웹훅에 출력이 없으면 `responseExample` 이 있어도 보지 않는다.

### MCP

서버를 부르지 않고 바인딩에 적은 규격 사본(`inputSchema`)으로 본다([MCP](CLE-SOP-BOOK-SCHEMA-BINDING.md#mcp)).

- `binding-mcp-schema` 가 있으면 `binding-unknown-field` · `binding-field-kind-mismatch` · `binding-missing-required` 는 보지 않는다. 견줄 규격이 없기 때문이다.
- 값의 종류는 리터럴이면 적힌 값의 종류, `$input` 이면 계약 입력의 `kind`, `$principal.userId` 면 문자열이다. `string` · `text` · `enum` 입력은 문자열이다. 이 종류가 인자의 `type` 에 없으면 `binding-field-kind-mismatch` 다. 실행기가 종류를 바꾸지 않아서 그대로 두면 실행 때마다 실패한다.
- 인자에 `enum` 이 있으면 리터럴과 `enum` 입력의 `values` 가 모두 그 안에 있어야 한다. 아니면 같은 코드다.
- `type` 이 없거나 `$ref` · `anyOf` · `oneOf` · `allOf` 로 적은 인자는 종류와 선택지를 보지 않는다. JSON 값의 안쪽 필드도 보지 않는다. 읽는 항목은 실행 층의 [인자 대조](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MCP.md#인자-대조)와 같고 함수도 함께 쓴다.
- `responseExample` 은 도구 결과에서 고른 뿌리의 예시다. 응답에서 읽는 것이 없으면 있어도 보지 않는다.
- 사본이 서버의 지금 규격과 같은지는 보지 않는다. 편집자가 「가져오기」로 확인하고 실행 때 실행 층이 다시 본다.

### 워크플로우

- 절차집에는 이름표만 있어 실제 워크플로우를 보지 않는다. 파라미터의 이름 · 종류 · 필수 여부와 입력을 기다리는 노드가 있는지는 노드의 [그래프 경고](../CLE-NODE-AI/CLE-NODE-SOP-WF.md#그래프-경고)와 실행 때의 확인이 본다([워크플로우 바인딩](CLE-SOP-TOOL-SERVICE-WF.md#부르기-전)).
- `responseExample` 은 워크플로우 최종 출력의 예시다. 응답에서 읽는 것이 없으면 있어도 보지 않는다.

### 부수효과 판정

부수효과는 [공통 실행 층 「dry-run 판정」](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-DRYRUN.md#dry-run-판정)의 `effect` 규칙 1 · 2 로 정한다. Cafe24 · MakeShop 은 operation 메타데이터의 `effect` 가 `write` 면 부수효과가 있다. 메서드가 `GET` 이 아닌 operation, 상태를 바꾸는 `GET` 예외, MakeShop 의 읽기 의도 `POST` 가 여기에 든다. 메타데이터의 권한 종류(`scopeType`)는 보지 않는다. HTTP 는 `GET` · `HEAD` 만 부수효과가 없다. 이메일 · 웹훅은 늘 부수효과가 있다. MCP 는 규칙 5 때문에 dry-run 에서 늘 모의 응답이지만 읽기 계약에 쓰는 것을 막지 않는다. 워크플로우도 같다.

HTTP 바인딩으로 붙이는 조회 API 는 `GET` 이어야 한다. `POST` 로 조회하는 API 는 읽기 계약으로 묶지 못한다(`binding-side-effect`).

### 메타데이터

- 입력 필드 · 필드 종류 · 위치(`location`) · 필수 입력 · 조건부 필수 입력 · 별도 승인 표시(Cafe24 `restrictedApproval`)는 지금 operation 메타데이터([Cafe24 메타데이터](CLE-C24-META) · [MakeShop 메타데이터](CLE-MKS-META))에서 읽는다.
- 부수효과 `effect` 와 응답 필드 목록 `responseFields` 는 공통 실행 층의 operation 설명에서 읽는다([응답 필드 메타데이터](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-DRYRUN.md#응답-필드-메타데이터)). 화면은 같은 값을 노드 정의 API 의 `operationsByResource` 에서 받는다.
- `responseFields` 는 Cafe24 에만 있다. MakeShop 은 1단계에 없다. 출력 · 행 · `owner.path` 경로가 `responseFields` 에 있으면 통과한다. 목록이 없는 operation(1단계 MakeShop 전부)이나 목록에 없는 경로는 `binding-path-unverified` 경고만 내고 승인을 막지 않는다. 경로를 견주는 표기는 [Cafe24 응답 필드](CLE-C24-META#9-응답-필드)를 따른다.
- 서버를 올려 메타데이터가 바뀌어도 이미 저장한 승인 버전은 다시 검사하지 않는다. 새 버전을 만드는 승인 때 지금 메타데이터로 검사한다.

## 구현 위치

- `codebase/backend/src/modules/sop/book/procedure-book-check.ts` `checkProcedureBookDefinition` · `checkProcedureBook`(정의 검사 다음 바인딩 검사)
- `codebase/backend/src/modules/sop/book/procedure-book-check-bindings.ts` 바인딩 검사 진입점(`checkProcedureBookBindings`)
- `codebase/backend/src/modules/sop/book/procedure-book-check-binding-context.ts` 바인딩 검사 코드 목록과 공용 타입
- `codebase/backend/src/modules/sop/book/procedure-book-check-binding-common.ts` 값 식 · 부수효과 · 출력 매핑 검사
- `codebase/backend/src/modules/sop/book/procedure-book-check-binding-operation.ts` Cafe24 · MakeShop 바인딩 검사
- `codebase/backend/src/modules/sop/book/procedure-book-check-binding-http.ts` HTTP 바인딩 검사
- `codebase/backend/src/modules/sop/book/procedure-book-check-binding-notify.ts` 이메일 · 웹훅 바인딩 검사
- `codebase/backend/src/modules/sop/book/procedure-book-check-binding-mcp.ts` MCP 바인딩 검사
- `codebase/backend/src/modules/sop/book/procedure-book-check-binding-workflow.ts` 워크플로우 바인딩 검사
- `codebase/backend/src/modules/mcp/mcp-input-schema.ts` 도구 규격 읽기와 인자 대조(실행 층과 함께 쓴다)
- `codebase/backend/src/modules/sop/book/email-recipient.ts` 받는 주소 형식 검사
- `codebase/backend/src/modules/sop/book/procedure-book-check-binding-owner.ts` 소유자 확인 검사
- `codebase/backend/src/modules/sop/book/procedure-book-binding-operations.ts` 검사가 보는 operation 메타데이터 인터페이스
- `codebase/backend/src/modules/sop/book/procedure-book-binding-metadata.ts` 서버 메타데이터로 만든 구현
- `codebase/backend/src/modules/sop/book/procedure-book-response-path.ts` `responseExample` 경로 찾기와 바인딩이 응답에서 읽는 경로 모으기
- `codebase/backend/src/modules/sop/book/procedure-book-check-issues.ts` 결과 형식, 문제를 한도까지 모으고 나머지를 세는 수집기
- `codebase/backend/src/modules/sop/book/procedure-book-check-messages.ts` 코드별 영문 설명 표
- `codebase/backend/src/modules/sop/procedure-books/procedure-book-checker.ts` 서버 메타데이터와 관계 깊이 설정을 넣어 검사를 부르는 곳

## Rationale

### 설명은 영문으로 보내고 한국어 문장은 화면이 고른다

결정일: 2026-12-25

- 앞 버전은 `message` 를 한국어로 보냈다. 영어 화면에도 한국어가 보였고 백엔드 응답에 한국어를 넣지 않는 [규칙](../CLE-UI/CLE-UI-I18N-BACKEND.md#백엔드-영문-원문과-정적-매핑-규칙-3)과 어긋났다.
- 끼운 값을 `params` 로 따로 보내면 화면이 같은 값으로 한국어 문장을 만들 수 있다. 워크플로우 그래프 경고가 이미 이 방식을 쓴다([그래프 경고 규칙](../CLE-WF/CLE-WF-WARN.md)).
- 이미 저장된 한국어 경고는 옮기지 않는다. 승인된 버전은 고치지 않는 기록이고 문장에서 값을 되찾으려면 코드마다 변환을 만들어야 한다. 그래서 2026-12-25 전에 승인한 버전의 경고는 영어 화면에도 한국어로 보일 수 있다. 초안을 다시 저장한 뒤 승인하면 새 버전의 경고는 영문으로 저장된다. 초안과 임베딩 설정이 그대로면 다시 승인해도 [새 버전을 만들지 않으므로](CLE-SOP-BOOK.md#승인) 저장된 경고도 그대로다.
- 기각: 한국어를 유지하고 다국어 규칙의 예외로 적는 안. 영어 화면에 한국어가 계속 보인다.
- 기각: 문장마다 코드를 나누는 안. 코드는 판정의 이름이라 화면과 테스트가 코드로 문제를 가린다. 판정이 같은데 코드를 나누면 코드 표와 이미 저장된 경고의 코드가 어긋난다.
- 기각: 어느 문장인지를 `issues[].reason` 으로 따로 두는 안. 문장을 고를 때만 쓰는 값이고 그래프 경고의 `{ message, params? }` 모양과 달라진다.

### 바인딩이 없는 계약은 승인하지 않는다

결정일: 2026-12-03

- 바인딩이 없으면 그 계약을 부르는 절차는 실행 때 늘 실패한다. 승인 뒤에 처음 알게 되면 고객 대화가 처리 넘김으로 끝난다.
- agent-demo 형식을 가져오면 바인딩이 없다. 저장은 받아 두고 승인에서 막아야 운영자가 가져온 정의를 고쳐 나갈 수 있다.
- 기각: 바인딩 없는 계약을 경고로 두고 실행 때 `tool_failed` 로 넘기는 안. 위 첫째 이유로 받지 않는다.

### 부수효과는 dry-run 판정으로 본다

결정일: 2026-12-03

- 승인 검증이 「읽기」로 본 operation 과 dry-run 에서 실제로 부르는 operation 이 같아야 한다. 규칙이 둘이면 읽기 계약이 dry-run 에서 모의 응답으로 바뀌거나 쓰기가 실제로 나간다.
- 도구 실행기는 읽기 계약을 확인 카드 없이 보내고 호출 기록도 남기지 않는다. 실행 층은 계약과 상관없이 operation 이나 메서드가 쓰기면 쓰기로 보고 dry-run 에서 모의 응답으로 바꾼다. 둘이 어긋나면 dry-run 으로 다음 단계를 검증하지 못하고 실제 실행에서는 쓰기가 기록 없이 나간다.
- `scopeType` 은 OAuth 권한 범위의 분류다. 같은 읽기 권한 안에도 상태를 바꾸는 호출이 있어 부수효과의 기준이 되지 못한다.
- 기각: 메타데이터 `scopeType` 으로 판정하는 안. 위 이유로 받지 않는다.
- 기각: HTTP 읽기 계약의 `GET` 아닌 메서드를 경고로 두는 안. 이 문서의 앞 초안이 그렇게 적었다. 위 둘째 이유로 받지 않는다.
- 2026-12-26: MCP 와 워크플로우의 읽기 계약은 이 결정의 예외다. 아래 「MCP 읽기 계약은 경고로 둔다」에 까닭을 적었다.

### MCP 읽기 계약은 경고로 둔다

결정일: 2026-12-26

- 이메일 · 웹훅은 늘 상태를 바꾸고 HTTP 는 메서드로 가른다. MCP 도구에는 믿을 수 있는 표시가 없다. 서버가 알리는 `readOnlyHint` 는 힌트일 뿐이다.
- 오류로 막으면 조회 도구를 하나도 쓰지 못한다. 그래서 조회만 하는 도구인지 작성자가 확인하게 경고한다.
- 대가: 작성자가 쓰기 도구를 읽기 계약에 이으면 실제 실행에서 확인 카드와 호출 기록 없이 나간다. dry-run 에서는 읽기 계약도 모의 응답이라 나가지 않는다([dry-run 에서는 읽기 계약도 부르지 않는다](CLE-SOP-TOOL-SERVICE-MCP.md#dry-run-에서는-읽기-계약도-부르지-않는다)).
- 기각: `readOnlyHint` 가 있는 도구만 통과시키는 안. 힌트가 틀려도 막지 못하고 힌트를 적지 않는 서버의 조회 도구는 쓰지 못한다.
- 2026-12-26: 워크플로우 읽기 계약도 같은 까닭으로 경고한다. 노드가 고를 워크플로우를 승인할 때는 알 수 없고 고른 뒤에도 바뀔 수 있다.

### Cafe24 · MakeShop 경로는 경고로 둔다

결정일: 2026-12-03

- HTTP 바인딩은 작성자가 응답 예시를 함께 적으므로 경로를 확실히 확인할 수 있다. 그래서 오류로 막는다.
- Cafe24 응답 필드 목록(`responseFields`)은 이번에 새로 만든다. 처음에는 빠진 필드가 있을 수 있다. 오류로 막으면 맞는 경로도 목록이 채워질 때까지 승인하지 못한다.
- MakeShop 은 1단계에 응답 필드 목록이 없다. 오류로 막으면 MakeShop 바인딩은 하나도 승인하지 못한다. 그래서 편집기는 경로를 직접 적게 하고 승인 검증은 경고만 낸다.
- 실행 때는 도구 실행기가 계약 출력 규격으로 응답을 다시 대조한다. 경로가 틀리면 `output_mismatch` 로 드러난다.
- 기각: 목록이 갖춰질 때까지 Cafe24 · MakeShop 바인딩을 막는 안. 고객을 가리지 않는 조회 계약(상품 조회 등)은 1단계에서도 쓴다. 1단계 템플릿은 데이터 계약(`returns: data`)이 모두 Cafe24 바인딩이다([템플릿](CLE-SOP-BOOK.md#템플릿)).
- 2026-12-04: 기각 근거에 1단계 템플릿의 데이터 계약이 모두 Cafe24 바인딩이라는 점을 더했다. 첫 적용 대상이 Cafe24 쇼핑몰로 바뀌었다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)).

### 검증은 연결을 보지 않는다

결정일: 2026-12-03

- 절차집에는 연결이 없다. 연결은 노드가 고르므로 같은 승인 버전이 연결마다 다른 결과를 내면 승인의 의미가 흐려진다.
- 연결을 부르지 않아야 결과가 결정적이다. 저장할 때마다 외부 API 를 부르지도 않는다.
- 연결의 권한 범위 · `base_url` 은 노드를 저장할 때 본다. 그 시점에 어느 연결을 쓸지 정해진다.
- 서버 설정은 `SOP_RELATION_MAX_HOPS` 하나만 입력에 넣는다(2026-12-25). runner 와 같은 깊이로 걸어야 개념에서 절차에 닿는지 맞게 판정한다. 이 값이 바뀌어도 operation 메타데이터가 바뀔 때처럼 승인 버전을 자동으로 다시 검사하지 않는다.
- 그래서 승인 검증은 연결 경고를 내지 않는다. 승인할 때는 어느 연결이 쓰일지 몰라 경고가 맞는지 알 수 없다. 같은 경고를 노드 그래프 경고와 두 곳에서 내면 운영자가 어느 쪽을 고칠지 헷갈린다.

### 1단계에서 MakeShop 바인딩으로 고객을 가리지 않는다

결정일: 2026-12-04

- 소유자 확인은 principal 의 회원 ID 가 그 쇼핑몰의 회원 ID 와 같을 때만 뜻이 있다. MakeShop 에는 서버가 검증할 회원 확인 경로가 없다([회원 확인 조사](../CLE-RESEARCH/CLE-RESEARCH-SOP-MEMBER.md)).
- 실행기도 같은 조합을 `auth` 로 막는다([쓸 수 없는 조합](CLE-SOP-TOOL-OWNER.md#쓸-수-없는-조합)). 승인에서 먼저 막아야 운영자가 고객 대화 전에 안다.
- 이력: 2026-12-03 에는 Cafe24 바인딩도 막았다. Cafe24 호스팅 쇼핑몰은 상점주가 서버 코드를 돌릴 수 없어 고객 식별 서명을 만들지 못한다고 봤다. 2026-12-04 Cafe24 를 풀었다. 쇼핑몰에 설치된 서드파티 Cafe24 앱의 서버가 회원 `member_id` 에 서명한다([첫 적용 대상](CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)).
- 서명한 회원 ID 가 노드가 고른 쇼핑몰의 회원인지는 실행 때 출처 대조로 확인한다. 대조할 쇼핑몰 ID 가 연결에 있어서 승인 검증에 두지 않는다(위 「검증은 연결을 보지 않는다」).
- 기각: 경고로 두고 승인을 받는 안. 승인한 계약이 실행 때마다 `auth` 로 실패하고 대화가 처리 넘김으로 끝난다.
- 기각: Cafe24 를 계속 막고 Front SDK 회원 JWT(`method: 'cafe24'`)가 생길 때 여는 안. clemvion 공개 앱과 실측 세 건이 있어야 한다.

### 1단계에서 MakeShop 바인딩은 읽기 계약에만 쓴다

결정일: 2026-12-04

- 공통 실행 층은 401 토큰 갱신 말고는 쓰기를 다시 보내지 않는다. 그런데 MakeShop 클라이언트는 그 아래에서 메서드와 상관없이 429 응답에 최대 2번 다시 보낸다([다시 보내기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-RESULT.md#다시-보내기)). 1단계의 429 재전송 끄기 옵션은 Cafe24 쓰기에만 쓴다.
- 클라이언트가 다시 보낸 요청은 도구 실행기의 호출 기록에 남지 않는다. 고객이 한 번 확인한 쓰기가 실행기가 모르는 사이 여러 번 나갈 수 있다.
- 계약 `type` 만 보지 않고 operation 의 `effect` 도 본다. 읽기 계약을 쓰기 operation 에 묶어도 나가는 요청은 쓰기다.
- 이력: 2026-12-03 에는 Cafe24 바인딩도 읽기 계약에만 썼다. 재전송 끄기 옵션이 2단계였고 1단계 쓰기 계약은 HTTP 바인딩으로 적었다. 2026-12-04 첫 적용 대상을 Cafe24 쇼핑몰로 바꾸면서 옵션을 1단계로 당기고 Cafe24 쓰기 계약을 열었다([Cafe24 쓰기 계약](CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)). 템플릿의 취소 · 반품 · 교환 요청이 Cafe24 쓰기 계약이다([템플릿](CLE-SOP-BOOK.md#템플릿)).
- 이 제한은 MakeShop 바인딩에만 건다. 워크플로우 바인딩이 부른 워크플로우 안의 MakeShop 노드에는 걸리지 않는다. 받아들인 까닭은 [자식 실행 안의 쓰기는 워크플로우 작성자가 맡는다](CLE-SOP-TOOL-SERVICE-WF.md#자식-실행-안의-쓰기는-워크플로우-작성자가-맡는다)에 있다.
- 기각: 경고로 두고 승인을 받는 안. 다시 보내기를 끌 수 없는 동안에는 경고를 본 운영자도 막을 방법이 없다.

### 배열 · 객체 입력은 잎 값만 검사한다

결정일: 2026-12-04

- 2026-12-03 에는 배열 · 객체 종류의 operation 입력을 매핑하지 못하게 막았다(`binding-field-not-scalar`). Cafe24 취소 · 반품 · 교환 요청 API 는 품목 목록 `items` 를 배열로 받는다. 템플릿의 요청 계약을 바인딩하려고 이 제한을 풀었다.
- 값의 모양이 필드 종류와 어긋나는지는 메타데이터의 필드 종류로 가릴 수 있다. 그래서 승인에서 막는다.
- 기각: 원소 안의 필드 이름 · 형식까지 승인 검증에서 검사하는 안. operation 메타데이터에 원소 규격이 없어 견줄 기준이 없다.
- 배열 · 객체 입력을 JSON 값으로 적는 형식의 근거와 기각한 대안은 [배열 · 객체 입력을 JSON 값으로 적는다](CLE-SOP-BOOK-SCHEMA-BINDING.md#배열--객체-입력을-json-값으로-적는다)에 있다.

### 쓰기 계약의 소유자는 사전 조회로만 확인한다

결정일: 2026-12-03

- 쓰기 응답에서 소유자를 읽으면 이미 상태를 바꾼 뒤다. 소유자가 달라도 되돌릴 수 없다.
- 사전 조회는 보내기 전에 대상의 소유자를 읽는다. 맞지 않으면 쓰기를 보내지 않는다([사전 조회](CLE-SOP-TOOL-OWNER.md#사전-조회)).
- 기각: `owner.path` 만으로 쓰기 계약을 승인하는 안. 남의 주문에 반품이 접수된 뒤에야 불일치를 안다.
- `access: owner` 가 아닌 쓰기 계약의 `owner.path` 도 같은 코드로 막는다(2026-12-10). 그대로 두면 실행기가 쓰기를 보낸 뒤에 대조한다. 실행기도 같은 조합을 외부 호출 없이 막는다([쓸 수 없는 조합](CLE-SOP-TOOL-OWNER.md#쓸-수-없는-조합)).
