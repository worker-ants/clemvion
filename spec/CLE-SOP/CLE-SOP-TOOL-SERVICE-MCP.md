---
id: "CLE-SOP-TOOL-SERVICE-MCP"
title: "SOP 도구 실행기 — MCP 바인딩"
type: "design"
version: 3
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-TOOL-SERVICE"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-TOOL", "CLE-SOP-TOOL-SERVICE"]
area: "CLE-SOP"
content_hash: "91f9ca872e4ef0a5755df3a24e01ec5b99ec6db31b6289a24a3bfc377dc5aa1b"
read_as: "approved_fallback"
task: "CLE-T-D5AEF6"
source_paths: []
mirror_sha256: "91c3c6693b2d29960848157914ab345130748a8489d8d2e06955155a9ff26b50"
etag: "sha256-cd1ec4aa2b079e8b7bc16793c133ad39e5e41eb33a71065cc48b0b4d0db4629e"
---
## 개요

[SOP 도구 실행기](CLE-SOP-TOOL.md)가 외부 MCP 서버의 도구를 부르는 MCP 바인딩을 처리하는 규칙을 정한다. 상위 문서는 [통합별 규칙 · 안내 문서 검색](CLE-SOP-TOOL-SERVICE.md)이고 맡는 요구사항은 그 문서의 [하위 문서](CLE-SOP-TOOL-SERVICE.md#하위-문서) 절에 있다.

MCP 바인딩은 2단계에서 더했다. 운영자가 이미 쓰는 MCP 서버의 도구를 절차의 조회나 접수에 쓸 때 고른다. 어느 도구를 어떤 인자로 부를지는 승인된 절차집이 정한다. LLM 이 도구를 고르는 [AI 에이전트 노드의 MCP](../CLE-INT/CLE-INT-MCP.md)와 다르다.

연결하고 도구를 부르는 일은 [실행 층의 MCP 대상](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MCP.md)이 한다. 바인딩 형식은 [MCP](CLE-SOP-BOOK-SCHEMA-BINDING.md#mcp)가 정한다.

## 함께 걸리는 규칙

- 읽기 계약과 쓰기 계약에 모두 쓴다. 읽기 계약에 쓰면 승인 검증이 경고를 낸다([승인 검증 「MCP」](CLE-SOP-BOOK-CHECK.md#mcp)).
- 연결은 `mcp` 서비스 유형의 통합이고 노드의 `connections.mcp` 로 고른다. 한 노드에서 하나만 고른다. 서버 주소와 자격 증명은 통합에서만 읽는다.
- 소유자 확인은 HTTP 바인딩과 같다. 읽기 계약은 `owner.path` 나 `owner.check`, 쓰기 계약은 `owner.check` 만 쓴다([소유권](CLE-SOP-TOOL-OWNER.md#소유권)).
- `$principal.userId` 를 쓸 수 있다. 회원 ID 출처는 대조하지 않는다. 출처 대조는 Cafe24 바인딩에만 한다. 서버의 회원 ID 와 서명한 회원 ID 를 맞추는 일은 그 서버 쪽이 한다([소유자 값과 서명한 회원 ID](CLE-SOP-TOOL-OWNER.md#소유자-값과-서명한-회원-id)).
- 쓰기 계약의 호출 기록과 대상 잠금은 다른 쓰기와 같다. operation 이름은 도구 이름이다([중복 실행 방지](CLE-SOP-TOOL-CALL-DEDUP.md#중복-실행-방지)).

## 규격 사본

바인딩의 `inputSchema` 는 편집자가 편집기에서 「가져오기」를 누를 때 받은 도구 입력 규격의 사본이다. 승인한 버전에 함께 남는다.

- 승인 검증은 이 사본으로 인자를 본다. 서버를 부르지 않는다.
- 실행 때는 사본과 서버의 지금 규격을 차례로 본다. 규칙은 [인자 대조](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MCP.md#인자-대조)에 있다.
- 사본은 저절로 바뀌지 않는다. 서버의 규격이 바뀌면 편집자가 다시 가져와 승인한다.
- 사본에 든 설명 글은 편집 화면에만 보인다. LLM 입력에 넣지 않는다.

## 요청 만들기

인자는 `params` 의 이름마다 값 식을 푼 것이다. JSON 값이면 잎마다 푼다. 푸는 규칙은 [HTTP 본문](CLE-SOP-TOOL-SERVICE-HTTP.md#요청-조립)과 같다.

- 값이 없는 선택 입력은 그 인자를 뺀다.
- 값의 종류를 바꾸지 않는다. 규격이 숫자인 인자에 문자열이 오면 `invalid_input` 이다.
- 실행 키나 멱등 키는 싣지 않는다.

연결 · 목록 조회 · 도구 호출과 그 사이에 기다린 시간은 모두 [도구 시한](CLE-SOP-TOOL-CALL.md#시한과-취소) 하나에 든다. 사전 조회가 있으면 조회도 자기 연결을 따로 맺고 같은 시한을 쓴다.

## 응답

계약에 `output` · `rows` · `owner.path` 가 모두 없으면 응답을 읽지 않고 성공이다. 하나라도 있으면 아래 차례로 응답 경로의 뿌리를 정한다.

1. `structuredContent` 가 있으면 그 객체다.
2. 없으면 `type: 'text'` 인 content 의 글을 차례대로 줄바꿈으로 잇는다. 이은 글이 JSON 객체나 배열이면 그 값이고 아니면 이은 글 그대로다. 글 전체를 쓰려면 경로를 빈 문자열로 적는다.
3. 글도 없으면 빈 객체 `{}` 다.

- 이미지 · 오디오 · 리소스 · 리소스 링크 content 는 읽지 않는다. 종류마다의 개수를 [외부 호출 기록](CLE-SOP-TOOL-IFACE.md#외부-호출-기록)의 `droppedContent` 에 남긴다. 내용은 남기지 않는다.
- 뿌리로 쓸 값의 크기가 `MCP_MAX_RESPONSE_BYTES`(기본 102,400바이트)를 넘으면 `output_mismatch` 다. 자르지 않는다. 크기는 `structuredContent` 면 JSON 으로 적은 글의, 아니면 이은 글의 UTF-8 바이트 수다.
- 쓰기 계약의 `output_mismatch` 는 다른 바인딩처럼 호출 기록을 `unknown` 으로 둔다.

## 실패

실행 층의 코드와 `requestSent` · `status` · `refused` 는 [실패 분류](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MCP.md#실패-분류)가 정한다. 실행기는 그 값을 아래처럼 나눈다.

| 실패 | 읽기 계약 | 쓰기 계약 | 쓰기의 호출 기록 |
| --- | --- | --- | --- |
| 인자가 규격 사본과 맞지 않음 | `invalid_input` | `invalid_input` | `not_executed` |
| 도구가 없거나 지금 규격이 인자를 받지 않음 | `auth`(`SOP_TOOL_BINDING_INVALID`) | 같음 | `not_executed` |
| 통합 확인 · 자격 증명 · 주소 차단 · 인증 실패 | `auth` | `auth` | `not_executed` |
| 연결 · 목록 조회의 그 밖의 실패와 시한. 읽기 한도를 넘어 끊은 것도 같다 | `unavailable` | `unavailable` | `not_executed` |
| 도구 호출에 끝난 세션(HTTP 404)이라고 답함 | `unavailable` | `unavailable` | `not_executed` |
| 도구 호출에 HTTP 429 | `unavailable` | `unavailable` | `not_executed` |
| 도구 호출에 그 밖의 4xx | `rejected` | `rejected` | `not_executed` |
| 도구 호출에 JSON-RPC `-32601` · `-32602` | `rejected` | `rejected` | `not_executed` |
| 도구 호출에 5xx | `unavailable` | `unknown_outcome` | `unknown` |
| 도구 호출에 다른 origin 으로 보내는 3xx | `rejected` | `unknown_outcome` | `unknown` |
| 도구가 `isError: true` 로 답함 | `rejected`. 바인딩에 `owner.path` 가 있으면 `not_found` | `unknown_outcome` | `unknown` |
| 도구 호출에 그 밖의 JSON-RPC 에러, 보낸 뒤 시한 · 끊김 | `unavailable` | `unknown_outcome` | `unknown` |
| 도구 호출의 응답이 [읽기 한도](../CLE-INT/CLE-INT-MCP-CONN.md#응답-읽기-한도)를 넘어 끊음 | `output_mismatch` | `unknown_outcome` | `unknown` |

- 도구를 부르기 전에 끝난 쓰기는 `unknown_outcome` 이 아니다. runner 가 같은 실행 키로 다시 불러도 된다.
- `unknown_outcome` 이면 다시 보내지 않는다. action 에 `outcomeCheck` 가 있으면 runner 가 결과를 조회하고 없으면 사람에게 넘긴다([결과를 모르는 호출](CLE-SOP-TOOL-CALL-DEDUP.md#결과를-모르는-호출)).
- `owner.path` 가 있는 읽기 계약의 `isError` 는 주 호출이든 사전 조회든, 목록(`rows`)이든 하나든 `not_found` 다. 결과에 `sourceCode` 를 싣지 않고 `owner.result` 는 null 이다. 원인은 외부 호출 기록과 활동 로그의 `MCP_TOOL_ERROR` 로 본다.
- 서버가 돌려준 에러 글은 결과의 메시지에 넣지 않는다. LLM 입력과 고객에게 보내는 말에도 쓰지 않는다.

## dry-run

- 읽기 계약도 부르지 않고 모의 응답을 돌려준다. 연결도 하지 않는다. 사본과 인자의 대조는 dry-run 에서도 한다.
- 다른 계약의 사전 조회로 쓰인 MCP 조회도 모의 응답으로 대신한다. 이때 소유자는 확인되지 않는다. 주 호출도 모의 응답으로 대신할 호출이면 이어 가고 실제로 나갈 호출이면 `not_found` 로 끝낸다([사전 조회](CLE-SOP-TOOL-OWNER.md#사전-조회)).
- 모의 응답의 출력은 계약 출력 규격으로 만든 고정 값이다([모의 응답](CLE-SOP-TOOL-STEPS.md#모의-응답)). 그 값으로 갈리는 절차 단계는 dry-run 으로 다 볼 수 없다. 절차의 흐름은 [시나리오 테스트](CLE-SOP-SCENARIO.md)로 본다.

## 기록에 남기지 않는 것

- 서버가 돌려준 에러 글, 읽지 않은 content, 규격 사본의 설명 글은 추적 이벤트 · 활동 로그 · 서버 로그에 싣지 않는다.
- 자격 증명과 서버 주소의 질의 문자열도 싣지 않는다([활동 로그](../CLE-INT/CLE-INT-MCP-ERROR.md#활동-로그)).
- 계약 인자는 추적 이벤트의 지금 규칙을 따른다([추적 이벤트](CLE-SOP-EVAL-TRACE.md)).
- 활동 로그의 API 라벨은 도구 이름이고 메서드와 경로는 비운다([호출 API 식별 채우기 규칙](../CLE-INT/CLE-INT-DATA-ENTITY.md#호출-api-식별-채우기-규칙)).

## 조립 예시

`tickets.get` 은 도구 `get_ticket` 을, `tickets.create` 는 도구 `create_ticket` 을 부른다. `create_ticket` 의 사본은 `title`(문자열)과 `priority`(`low` · `high`)를 필수로 적었다.

| 계약과 상황 | 결과 |
| --- | --- |
| `tickets.get`, 결과의 `structuredContent` 가 `{ "status": "open" }`, `output: { 상태: status }` | 성공. 출력은 `{ "상태": "open" }` 이다 |
| `tickets.get`, 결과가 글 `{"status":"open"}` 하나 | 같은 출력 |
| `tickets.get`, 결과가 글 `처리 중입니다`, `output: { 안내: '' }` | 성공. 출력은 `{ "안내": "처리 중입니다" }` 이다 |
| `tickets.get`, `isError: true` | `rejected`. 서버의 글은 결과에 없다 |
| `owner.path` 를 적은 `tickets.get`, `isError: true` | `not_found`. 남의 문의를 물었을 때와 결과가 같다 |
| `tickets.create`, `priority` 에 `urgent` | 연결하지 않고 `invalid_input` |
| `tickets.create`, 서버가 `assignee` 를 새 필수 인자로 더함 | `create_ticket` 을 부르지 않고 `auth`(`SOP_TOOL_BINDING_INVALID`) |
| `tickets.create`, 서버에 연결하지 못함 | `unavailable`. 다시 불러도 된다 |
| `tickets.create`, 부른 뒤 응답이 없음 | `unknown_outcome`. 같은 실행 키로 다시 불러도 보내지 않는다 |

## 구현 위치

- `codebase/backend/src/modules/sop/tool/mcp-binding.ts` (MCP 어댑터와 응답 읽기)
- `codebase/backend/src/modules/sop/tool/classify.ts` (실행 층 코드를 분류로 바꾸기)
- `codebase/backend/src/modules/sop/tool/sop-tool-executor.ts` (모의로 끝난 사전 조회)
- `codebase/backend/src/modules/mcp/mcp-input-schema.ts` (승인 검증과 실행 층이 함께 쓰는 인자 대조)
- `codebase/backend/test/sop-tool-mcp.e2e-spec.ts` (로컬 가짜 MCP 서버로 본 호출)

## Rationale

### 도구 규격의 사본을 절차집에 둔다

결정일: 2026-12-26

- 승인 검증은 외부를 부르지 않는다. 같은 정의가 늘 같은 결과를 내야 승인의 뜻이 있다. 견줄 규격이 정의 안에 있어야 한다.
- 승인한 사람이 어떤 규격을 보고 승인했는지 버전에 남는다.
- MCP 클라이언트는 서버 capabilities 를 [저장하지 않기로 했다](../CLE-INT/CLE-INT-MCP-CONN.md#capabilities-캐시를-채택하지-않는다-r-wontdo-cached-capabilities). 그 결정은 실행 때 쓸 캐시에 관한 것이다. 여기의 사본은 편집자가 가져와 승인하는 정의의 일부이고 실행 때는 서버의 지금 규격을 다시 본다.
- 기각: 승인할 때 서버에서 규격을 받는 안. 절차집에는 연결이 없어 어느 서버를 부를지 정할 수 없고 서버가 멈추면 승인도 멈춘다.
- 기각: 규격 없이 인자 이름만 적는 안. 빠진 필수 인자를 고객 대화에서 처음 알게 된다.

### 쓰기 계약의 `isError` 는 결과 모름이다

결정일: 2026-12-26

- `isError: true` 는 업무 거절, 인자 오류, 처리 도중의 예외에 모두 쓰인다. 앞의 둘은 처리되지 않은 것이고 마지막은 일부가 처리됐을 수 있다. 응답에는 둘을 가르는 표시가 없다.
- 거절로 보면 기록이 `not_executed` 가 되어 고객이 다시 요청할 때 두 번 접수될 수 있다. [상태 코드 없는 쓰기 실패를 요청을 보냈는지로 나누는 규칙](CLE-SOP-TOOL-OWNER-ERROR.md#상태-코드-없는-쓰기-실패는-요청을-보냈는지로-나눈다)과도 맞는다.
- 대가: 서버가 분명히 거절한 업무 요청도 결과 확인 조회나 상담원 연결로 간다. 그래서 MCP 쓰기 action 에는 `outcomeCheck` 를 두는 편이 낫다.
- 이번에 하지 않는 대안: 바인딩에 거절을 알아보는 규칙(예: `structuredContent` 의 특정 값)을 적는 안. 서버마다 모양이 다르고 틀리게 적으면 두 번 접수된다. 실제 서버에서 거절이 자주 나오면 다시 본다.
- 읽기는 두 번 불러도 바뀌는 것이 없으므로 `rejected` 로 둔다. 같은 인자로 다시 불러도 같은 답일 때가 많다. 소유자를 확인하는 조회는 아래 절을 따른다.

### 소유자를 확인하는 조회의 `isError` 는 없는 대상과 같다

결정일: 2026-12-26

- MCP 도구 호출에는 404 가 없다. 많은 서버가 없는 대상을 `isError` 로 알린다. 이것이 `rejected` 이고 있는 남의 대상이 `not_found` 면 고객이 두 답을 견주어 남의 번호가 있는지 알아낼 수 있다. [남의 대상은 없는 대상처럼 답한다](CLE-SOP-TOOL-OWNER.md#남의-대상은-없는-대상처럼-답한다)는 결정과 어긋난다.
- 목록 조회에도 같게 둔다. 바인딩마다 규칙이 다르면 작성자가 결과를 짐작하기 어렵다.
- 대가: 도구가 다른 이유로 실패해도 고객은 대상이 없다는 답을 듣는다. 운영자는 활동 로그의 `MCP_TOOL_ERROR` 로 가른다.
- 대가: 이 `isError` 는 `failure.onBusiness` 대체 절차로 가지 않는다. 없는 대상일 때처럼 값을 버리고 다시 얻는다.
- 받아들이는 한계: 없는 대상을 JSON-RPC `-32602` 로 알리는 서버면 `rejected` 라서 남의 대상과 갈린다. 규격이 이 코드를 잘못된 인자에 쓰므로 뜻을 넓히지 않는다.
- 기각: `rejected` 로 두고 한계만 적는 안. 남의 번호를 확인하는 길이 남는다.
- 기각: 서버의 글을 읽어 없는 대상인지 가리는 안. 글의 모양이 서버마다 다르다.

### dry-run 에서는 읽기 계약도 부르지 않는다

결정일: 2026-12-26

- 도구가 상태를 바꾸는지 서버 밖에서 알 방법이 없다. 서버가 알리는 `readOnlyHint` 는 MCP 규격도 믿지 말라고 적은 힌트다.
- AI 에이전트 노드도 외부 MCP 도구를 늘 모의 응답으로 대신한다([부수효과 판정](../CLE-EXEC/CLE-EXEC-RERUN-DRYRUN.md#부수효과-판정)). 같은 도구가 노드에 따라 dry-run 에서 나가거나 나가지 않으면 안 된다.
- 서버에 연결하지도 않는다. AI 에이전트 노드는 dry-run 에서도 [도구 목록을 조회한다](../CLE-INT/CLE-INT-MCP-DRYRUN.md#dry-run-에서도-도구-목록-구성과-인증-처리는-평소처럼-한다). LLM 에 보여 줄 도구를 알아야 해서다. 절차집은 부를 도구를 이미 정해 두었으므로 목록이 필요 없다.
- 대가: 조회까지 모의라서 dry-run 으로 절차 흐름을 끝까지 보기 어렵다. 시나리오 테스트가 그 자리를 맡고 사용자 가이드에도 적는다.
- 기각: 계약이 읽기면 부르는 안. 작성자가 쓰기 도구를 읽기 계약에 잘못 이으면 dry-run 이 실제 상태를 바꾼다.

### 읽기 계약은 경고만 내고 받는다

결정일: 2026-12-26

- 조회 도구를 쓰지 못하면 MCP 바인딩의 쓸모가 크게 준다. 이메일 · 웹훅은 늘 상태를 바꾸지만 MCP 도구는 조회인 것이 많다.
- 도구가 조회만 하는지는 작성자만 안다. 경고로 확인을 맡긴다.
- 기각: `readOnlyHint` 가 있는 도구만 읽기 계약에 쓰게 하는 안. 힌트를 적지 않는 서버가 많고 적은 값도 보장이 아니다.

### 글 응답은 이어서 읽는다

결정일: 2026-12-26

- `structuredContent` 를 돌려주지 않는 서버가 많다. 이런 서버는 JSON 을 글 하나에 적어 준다.
- JSON 으로 읽은 값이 숫자나 불리언이면 글 그대로 둔다. `123` 이라는 접수번호가 숫자로 바뀌지 않는다.
- 한계: 목록을 항목마다 다른 글로 나눠 주는 서버는 이은 글이 JSON 이 아니어서 행으로 읽지 못한다.
- 기각: 첫 글만 읽는 안. 나머지가 있어도 버린 줄 모른다.
- 기각: 큰 응답을 잘라서 읽는 안. 잘린 JSON 은 깨지고 잘린 목록은 빠진 행이 드러나지 않는다.

### 멱등 키를 싣지 않는다

결정일: 2026-12-26

- MCP 에는 멱등 키 규격이 없다. 두 번 보내지 않는 일은 호출 기록이 맡는다.
- 기각: 요청의 `_meta` 에 실행 키 해시를 싣는 안. 읽는 서버가 없고 지켜진다고 오해하기 쉽다. 서버가 멱등 키를 인자로 받으면 절차집이 접수번호 같은 값을 그 인자에 매핑한다.
