---
id: "CLE-SOP-TOOL-SERVICE-MSG"
title: "SOP 도구 실행기 — 이메일 · 웹훅 바인딩"
type: "design"
version: 2
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-SOP-TOOL-SERVICE"
ancestors: ["CLE-VISION", "CLE-SOP", "CLE-SOP-TOOL", "CLE-SOP-TOOL-SERVICE"]
area: "CLE-SOP"
content_hash: "e815dcfb06d986b8ff8c494a1caad1b2725024c3b5269aa83ff8151160693410"
read_as: "approved_fallback"
task: "CLE-T-C1GEEQ"
source_paths: []
mirror_sha256: "aaad250c476a3dcfa4a217f1df96df4963c2219af91daf2c085f4b318fcdcb0d"
etag: "sha256-8ff304a1818bd660d227fd2685802943b1478de0a5d2565c8aa9b3b6b4d92d69"
---
## 개요

[SOP 도구 실행기](CLE-SOP-TOOL.md)가 이메일 바인딩과 웹훅 바인딩을 처리하는 규칙을 정한다. 상위 문서는 [통합별 규칙 · 안내 문서 검색](CLE-SOP-TOOL-SERVICE.md)이고 맡는 요구사항은 그 문서의 [하위 문서](CLE-SOP-TOOL-SERVICE.md#하위-문서) 절에 있다.

두 바인딩은 2단계에서 더했다. 이메일 바인딩은 정해 둔 부서나 조회 응답에서 읽은 고객 주소에 알림을 보낼 때 쓴다. 웹훅 바인딩은 운영자의 다른 시스템에 접수 사실을 알릴 때 쓴다.

메일과 웹훅 요청을 실제로 보내는 일은 [실행 층의 이메일 · 웹훅 대상](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MSG.md)이 한다. 바인딩 형식은 [이메일](CLE-SOP-BOOK-SCHEMA-BINDING.md#이메일)과 [웹훅](CLE-SOP-BOOK-SCHEMA-BINDING.md#웹훅)이 정한다.

## 함께 걸리는 규칙

- 쓰기 계약에만 쓴다. 읽기 계약에 두면 승인 검증이 오류를 내고 실행기도 외부 호출 없이 `auth`(`SOP_TOOL_BINDING_INVALID`)를 돌려준다([쓸 수 없는 조합](CLE-SOP-TOOL-OWNER.md#쓸-수-없는-조합)).
- `access: owner` 계약이면 `owner.check` 로 대상의 소유자를 먼저 확인한다. `owner.path` 는 쓰지 못한다.
- `$principal.userId` 를 써도 회원 ID 출처를 대조하지 않는다. 출처 대조는 Cafe24 바인딩에만 한다. 다만 `owner.check` 가 Cafe24 조회 계약을 가리키면 그 계약을 부르기 전에 대조한다.
- 호출 기록과 대상 잠금은 다른 쓰기와 같다. operation 이름은 두 바인딩 모두 `send` 다([중복 실행 방지](CLE-SOP-TOOL-CALL-DEDUP.md#중복-실행-방지)).
- dry-run 에서는 보내지 않고 모의 응답을 돌려준다. 받는 주소와 본문 검사는 dry-run 에서도 한다.
- 연결은 노드의 `connections.email` 과 `connections.webhook` 이다. 한 노드에서 서비스마다 하나만 고른다.

## 이메일 바인딩

연결은 `email` 서비스 유형의 통합이다. 보내는 주소는 통합의 기본 주소(`default_from`)다. 바인딩이나 인자로 바꾸지 못한다.

### 메일 만들기

| 부분 | 만드는 법 |
| --- | --- |
| 받는 주소 | `params.to` 의 원소마다 값 식을 푼다. 아래 「받는 주소」 검사를 거친다 |
| 제목 | `params.subject` 의 값 식을 풀어 문자열로 바꾼다. 줄바꿈은 빈칸 하나로 바꾼다 |
| 본문 | `params.text` 의 값 식을 풀어 문자열로 바꾼다. 일반 글로만 보낸다 |
| `Message-ID` | `<{실행 키의 SHA-256 16진 문자열}@sop.clemvion>` |

- 숫자는 10진 문자열로, 불리언은 `true` · `false` 로 바꾼다.
- 제목이나 본문이 비면 보내지 않고 `invalid_input` 이다.
- HTML 본문 · 첨부 파일 · 참조 · 숨은 참조는 없다.

### 받는 주소

원소는 고정 주소이거나 `$input.<필드>` 다.

- 고정 주소는 승인 검증이 형식을 본다([승인 검증 「바인딩 검사」](CLE-SOP-BOOK-CHECK.md#바인딩-검사)).
- `$input` 이 가리킨 인자는 조회 응답에서 읽은 값이어야 한다. 출처가 `api` 이고 `readFromResponse` 표시가 있는 인자다([참조값 확인](CLE-SOP-TURN-VALID-ACCESS.md#참조값-확인)). 아니면 보내지 않고 `invalid_input` 이다.
- 고객이 말한 값을 조회로 확인해 `api` 로 올린 것은 이 표시가 없으므로 보내지 않는다. 다른 출처(`user` · `user-classified` · `previous-output` · `llm-composed` · `default`)도 보내지 않는다.
- 응답에서 읽은 값이어도 주소 형식을 다시 본다. 형식이 틀리면 `invalid_input` 이다.
- 값이 없는 선택 입력은 그 원소를 뺀다. 남은 주소가 없으면 `invalid_input` 이다.
- 같은 주소가 두 번 나오면 하나로 줄인다.

절차집 작성자는 조회 계약의 출력에 이메일을 두고 필요 값이 그 경로에서 주소를 읽게 한다. 조회할 때 넣은 값을 그대로 돌려주는 응답 필드는 받는 주소로 쓰지 않는다. 그 필드를 읽으면 고객이 적은 주소에도 표시가 붙는다. 실행기는 응답 필드가 입력을 되돌려 준 것인지 가려내지 못한다.

이 검사는 입력 매핑과 함께 한다. 실패하면 사전 조회도 하지 않고 호출 기록도 남기지 않는다. 결과의 코드는 `SOP_TOOL_INVALID_INPUT` 이고 서버 로그에는 입력 필드 이름만 남긴다.

주소는 `이름@도메인` 하나만 받는다. 표시 이름, 쉼표로 이은 여러 주소, 큰따옴표로 묶은 이름은 받지 않는다.

### 응답과 결과

응답 경로의 뿌리는 `{ messageId, accepted, rejected }` 다. `accepted` 와 `rejected` 는 주소 목록이다. 계약에 출력이 없으면 매핑하지 않고 성공이다.

- 받는 주소 가운데 일부만 거절되면 성공이다. 거절된 주소는 출력에 `rejected` 를 매핑해 읽는다.
- 전부 거절되면 실패다.

실패는 아래처럼 나눈다. SMTP 응답 코드를 `refused` 와 `requestSent` 로 바꾸는 표는 [실패 분류](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MSG.md#실패-분류)가 정한다.

| 실행 층 결과 | 분류 | 호출 기록 |
| --- | --- | --- |
| `EMAIL_HOST_BLOCKED`, 통합 확인 · 자격 증명 실패 | `auth` | `not_executed` |
| `refused: 'auth'`(로그인 거절) | `auth` | `not_executed` |
| `refused: 'temporary'`(SMTP 4xx) | `unavailable` | `not_executed` |
| `refused: 'permanent'`(SMTP 5xx, 크기 초과) | `rejected` | `not_executed` |
| 메시지를 보내기 전에 끝남(`requestSent: false`) | `unavailable` | `not_executed` |
| 보내기 시작한 뒤 시한 초과 · 끊김 | `unknown_outcome` | `unknown` |

`unknown_outcome` 이면 다시 보내지 않는다. 같은 실행 키로 다시 불러도 호출 기록이 막는다. 메일에는 결과를 확인할 조회가 없으므로 `outcomeCheck` 가 없는 action 은 사람에게 넘어간다.

## 웹훅 바인딩

연결은 `webhook` 서비스 유형의 통합이다. URL · 메서드 · 기본 헤더 · 서명 키는 통합에서만 읽는다. 바인딩에 이 값을 적는 자리가 없고 인자로도 바꾸지 못한다.

### 요청 만들기

- 본문은 `params.body` 의 JSON 객체에서 잎 값마다 값 식을 푼 것이다. 푸는 규칙은 [HTTP 본문](CLE-SOP-TOOL-SERVICE-HTTP.md#요청-조립)과 같다.
- `Idempotency-Key` 는 실행 키의 SHA-256 16진 문자열이다. HTTP 바인딩과 같은 값을 만든다.
- 통합에 서명 키가 있으면 서명 헤더를 싣는다. 헤더 이름은 통합의 `signature_header` 다. 서명 형식은 [웹훅 요청 만들기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MSG.md#요청-만들기)가 정한다.
- 서명 키가 없으면 서명 없이 보낸다.

### 웹훅 응답

- 계약에 출력이 없으면 응답 본문을 읽지 않는다. 2xx 면 성공이다.
- 계약에 출력이 있으면 본문을 [HTTP 응답](CLE-SOP-TOOL-SERVICE-HTTP.md#응답)과 같은 규칙으로 읽는다. JSON 이 아니면 `output_mismatch` 이고 호출 기록은 `unknown` 이다.
- 실패는 [상태 코드가 있는 실패](CLE-SOP-TOOL-OWNER-ERROR.md#상태-코드가-있는-실패)의 쓰기 계약 열을 따른다. 리다이렉트를 따라가지 않으므로 3xx 는 `unknown_outcome` 이다.

## 기록에 남기지 않는 것

- 조립한 메일 제목과 본문, 웹훅 본문, 서명 키, 서명 값은 추적 이벤트 · 활동 로그 · 서버 로그에 싣지 않는다.
- 계약 인자는 추적 이벤트의 지금 규칙을 따른다([추적 이벤트](CLE-SOP-EVAL-TRACE.md)). 이메일 · 웹훅 바인딩이라고 달리 다루지 않는다.
- 활동 로그에는 이메일이면 `SEND` 와 SMTP host 를, 웹훅이면 메서드와 host 를 남긴다([호출 API 식별 채우기 규칙](../CLE-INT/CLE-INT-DATA-ENTITY.md#호출-api-식별-채우기-규칙)).

## 조립 예시

통합의 `default_from` 이 `cs@shop.example` 이고 실행 키 해시를 `<해시>` 로 적었다.

| 계약과 입력 | 결과 |
| --- | --- |
| `notify.team`, `to: ['cs-team@shop.example']`, 인자 `요약` | `cs-team@shop.example` 로 한 통 보낸다. `Message-ID` 는 `<<해시>@sop.clemvion>` 이다 |
| `notify.customer`, `to: ['$input.이메일']`, 회원 조회의 응답에서 읽은 `kim@example.com` | `kim@example.com` 으로 한 통 보낸다 |
| 같은 계약, 고객이 대화에 적은 `kim@example.com`(출처 `user`) | 보내지 않고 `invalid_input` |
| 같은 계약, 고객이 적은 `kim@example.com` 으로 조회가 성공해 `api` 가 된 값(`readFromResponse` 없음) | 보내지 않고 `invalid_input` |
| 같은 계약, 조회 응답에서 읽은 `홍길동` | 보내지 않고 `invalid_input` |
| 같은 action 을 다시 부름 | 보내지 않는다. 앞선 호출의 결과를 돌려준다 |
| `tickets.notify`, `body: { ticket: '$input.접수번호' }` | 통합의 URL 로 `{"ticket":"T-1"}` 을 보낸다. `Idempotency-Key: <해시>` 와 서명 헤더가 붙는다 |

## 구현 위치

- `codebase/backend/src/modules/sop/tool/email-binding.ts` (이메일 어댑터)
- `codebase/backend/src/modules/sop/tool/webhook-binding.ts` (웹훅 어댑터)
- `codebase/backend/src/modules/sop/tool/classify.ts` (`refused` 를 분류로 바꾸기)
- `codebase/backend/src/modules/sop/tool/sop-tool-owner.ts` (읽기 계약 제한)
- `codebase/backend/src/modules/sop/book/email-recipient.ts` (승인 검증과 실행기가 함께 쓰는 주소 형식 검사)
- `codebase/backend/test/sop-tool-message.e2e-spec.ts` (가짜 SMTP · HTTP 서버로 본 발송)

## Rationale

### 고객이 적은 주소로는 보내지 않는다

결정일: 2026-12-25

- 대화 상대가 받는 주소를 정할 수 있으면 남의 주문 내용을 자기 주소로 받거나 쇼핑몰 이름으로 스팸을 보낼 수 있다.
- 모델이 만든 값도 같다. 대화 내용에 섞인 지시가 주소를 바꿀 수 있다.
- 조회 응답에서 읽은 주소는 쇼핑몰이 이미 저장해 둔 고객 정보다.
- 출처가 `api` 인 것만으로는 부족하다. 고객이 적은 값도 그 값을 넣은 조회가 성공하면 `api` 가 된다. 주소로 주문을 찾는 조회가 빈 목록으로 성공해도 그렇다.
- 기각: 고객에게 주소를 확인받고 보내는 안. 확인하는 사람이 주소를 적은 사람과 같다.
- 기각: 허용할 도메인 목록을 두는 안. 고객 메일은 도메인을 미리 정할 수 없다.
- 기각: 출처가 `api` 이면 보내는 안. 위의 조회 확인을 거치면 고객이 적은 주소로 나간다.
- 기각: 확인만 된 값에 표시를 붙이는 안. 표시를 빠뜨린 자리가 생기면 그 값으로 보낸다. 응답에서 읽은 값에 붙이면 빠뜨려도 보내지 않는 쪽으로 틀린다.
- 남는 한계: 조회가 입력을 그대로 돌려주는 필드를 읽으면 고객이 적은 주소에도 표시가 붙는다. 승인 검증은 외부 응답이 어떤 값을 돌려주는지 모르므로 작성자 안내로만 막는다.
- 기각: 응답에서 읽은 값이 조회 입력과 같으면 표시를 붙이지 않는 안. 고객이 자기 주소를 적고 쇼핑몰에 저장된 주소도 같은 경우까지 막는다. 대소문자나 공백이 바뀌어 돌아온 값은 걸러 내지 못한다.

### 제목과 본문은 값 하나로 적는다

결정일: 2026-12-25

- 값 식은 값 하나 전체를 차지한다([값 식은 두 가지만 둔다](CLE-SOP-BOOK-SCHEMA-BINDING.md#값-식은-두-가지만-둔다)). 이메일만 문장 안에 값을 끼워 넣게 하면 바인딩마다 규칙이 갈린다.
- 문장을 만드는 일은 절차의 필요한 값 단계가 한다.
- 기각: 제목과 본문에만 템플릿 식을 허용하는 안.

### Message-ID 는 실행 키로 만들고 도메인을 고정한다

결정일: 2026-12-25

- 같은 action 이면 늘 같은 값이라야 받는 쪽 메일 서버가 중복을 알아볼 수 있다.
- 보내는 주소의 도메인을 쓰면 통합 설정을 고친 뒤 같은 action 의 값이 달라진다.
- 실행 키를 그대로 싣지 않는 까닭은 [Idempotency-Key 와 같다](CLE-SOP-TOOL-SERVICE-HTTP.md#idempotency-key-는-실행-키의-해시다).
- 실행기는 이 값에 기대지 않는다. 두 번 보내지 않는 일은 호출 기록이 맡는다.

### SMTP 거절은 결과 모름으로 두지 않는다

결정일: 2026-12-25

- SMTP 서버가 4xx · 5xx 로 답하면 메시지를 받지 않았다는 뜻이다. HTTP 의 5xx 는 상대가 처리한 뒤 실패를 돌려줬을 수 있어 다르다.
- 결과 모름으로 두면 잠깐 바쁜 메일 서버 때문에 상담이 사람에게 넘어간다.
- 기각: HTTP 와 같이 5xx 를 `unknown_outcome` 으로 두는 안.

### 웹훅은 출력이 없으면 응답을 읽지 않는다

결정일: 2026-12-25

- 알림을 받는 서버는 대개 빈 본문이나 `ok` 같은 글자를 돌려준다. 읽어서 JSON 으로 풀면 성공한 요청이 `output_mismatch` 가 된다.
- 출력이 있는 계약은 값을 쓰려는 것이므로 HTTP 와 같은 규칙으로 읽는다.
- 기각: 늘 읽고 풀리지 않으면 빈 객체로 보는 안. 출력이 있는 계약에서 형식 오류를 숨긴다.

### 웹훅의 주소와 헤더는 통합에만 둔다

결정일: 2026-12-25

- 절차집은 워크스페이스 사이에서 복제한다. 주소와 서명 키가 절차집에 있으면 함께 복제된다.
- 인자로 주소를 만들면 대화에서 온 값이 받는 서버를 바꾼다. HTTP 바인딩이 [인자로 헤더를 만들지 않는](CLE-SOP-TOOL-SERVICE-HTTP.md#인자로-헤더를-만들지-않는다) 까닭과 같다.
- 기각: 바인딩에 경로를 더하는 안. 경로가 필요하면 HTTP 바인딩을 쓴다.
