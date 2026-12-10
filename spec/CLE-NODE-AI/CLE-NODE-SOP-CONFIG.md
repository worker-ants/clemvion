---
id: "CLE-NODE-SOP-CONFIG"
title: "SOP 에이전트 노드 — 설정과 포트"
type: "design"
version: 3
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-SOP"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI", "CLE-NODE-SOP"]
area: "CLE-NODE-AI"
content_hash: "19892ded7814c12c362261b02c3c06f3d41f8f888a646cc6cc831c15ba69c1d6"
read_as: "approved_fallback"
task: "CLE-T-8EA1TA"
source_paths: []
mirror_sha256: "b8959514ef65262febe9f3b8596b19176343bc79841ef98450d063d99f5f2f5d"
etag: "sha256-96d4a81762edab6f78b7baf034c4cdfa715690413485efcf492b6dbb57df8c6b"
---
> 구현 상태: 부분 구현 (설정 필드 · 저장 검증 · 노드 경고 · 통합 참조 · 포트 · 캔버스 요약 구현. 그래프 경고 네 종과 설정 화면은 미구현)

## 개요

이 문서는 [SOP 에이전트 노드](CLE-NODE-SOP.md)의 하위 문서로 설정 필드, 저장 · 실행 전 검증, 통합 참조, 설정 화면, 포트, 캔버스 요약을 정한다. 이 문서가 맡는 요구사항은 부모 문서의 「하위 문서」 절에 있다.

노드 설정은 무엇으로 처리할지(절차집 · 연결 · 모델)와 얼마나 처리할지(한도 셋)만 정한다. 어떻게 처리할지는 [절차집](../CLE-SOP/CLE-SOP-BOOK.md)에 있다.

## 설정 필드

| 필드 | 타입 · 범위 | 필수 | 기본값 | 표현식 | 설명 |
| --- | --- | --- | --- | --- | --- |
| `procedureBookId` | UUID | 예 | 없음 | 아니요 | 워크스페이스의 절차집. 버전은 고르지 않는다 |
| `procedureBookName` | 문자열 | 아니요 | 없음 | 아니요 | 고를 때 함께 저장하는 표시용 이름. 캔버스 요약에만 쓴다 |
| `connections.http` | UUID | 아니요 | 없음 | 아니요 | HTTP 바인딩이 쓰는 통합. 운영자가 자기 API 를 붙일 때 쓴다. 기준 URL(`base_url`)이 있는 통합만 받는다 |
| `connections.cafe24` | UUID | 아니요 | 없음 | 아니요 | Cafe24 통합. 1단계 첫 적용 대상인 Cafe24 쇼핑몰을 부른다 |
| `connections.makeshop` | UUID | 아니요 | 없음 | 아니요 | MakeShop 통합 |
| `llmConfigId` | UUID | 예 | 워크스페이스 기본 모델 설정 | 아니요 | 판단용 모델 설정. 분류 · 추출 · 판정에 쓴다 |
| `model` | 문자열 | 아니요 | 모델 설정의 기본 모델 | 예 | 판단용 모델 ID |
| `replyLlmConfigId` | UUID | 아니요 | 없음 | 아니요 | 응답 작성용 모델 설정. 비우면 판단용을 쓴다 |
| `replyModel` | 문자열 | 아니요 | 없음 | 예 | 응답 작성용 모델 ID |
| `maxTransitionsPerTurn` | 정수 1~50 | 아니요 | 10 | 아니요 | 턴당 이동 한도 |
| `maxTurns` | 정수 0~200 | 아니요 | 30 | 아니요 | 최대 턴. 0 은 제한 없음 |
| `toolTimeoutSec` | 정수 5~120 | 아니요 | 30 | 아니요 | 도구 호출 한 번의 시한(초) |

- `connections` 의 키는 `http` · `cafe24` · `makeshop` 셋뿐이다. 키마다 통합 하나를 고른다. 새로 넣거나 바꾼 연결의 서비스 유형이 키와 다르면 저장을 거부한다([저장 검증](#저장-검증)).
- 어느 키가 필요한지는 절차집 승인 버전의 `services`(그 버전의 바인딩이 쓰는 서비스 유형 목록)가 정한다([절차집](../CLE-SOP/CLE-SOP-BOOK.md)).
- `connections` 의 값이 실제 호출로 이어지는 길은 [연동 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)이 정한다. 도구 실행기는 이 맵에서 바인딩의 서비스 유형에 맞는 통합을 꺼낸다. HTTP 바인딩은 통합의 기준 URL 과 인증만 쓴다.
- `replyLlmConfigId` 를 비우면 `replyModel` 도 쓰지 않는다. 응답 작성에 판단용 설정과 모델을 그대로 쓴다.
- 노드를 추가할 때와 가져온 노드의 `llmConfigId` 가 비어 있을 때는 워크스페이스 기본 모델 설정으로 채운다. 다른 AI 노드와 같은 규칙이다([워크플로우 목록과 폴더](../CLE-WF/CLE-WF-LIST.md)).
- 표현식은 `model` · `replyModel` 에서만 평가한다. 나머지 필드는 리터럴만 받는다. 절차집과 연결을 실행마다 바꾸면 저장 검증과 그래프 경고가 실제로 쓰는 값을 보지 못한다.
- `toolTimeoutSec` 의 최댓값 120초는 도구 실행기의 대상 잠금 시간 `SOP_TOOL_TARGET_LOCK_MS`(기본 120초)를 넘지 않는다. 잠금 시간을 이 최댓값보다 짧게 설정하면 서버가 시작할 때 설정 에러로 멈춘다([대상 잠금](../CLE-SOP/CLE-SOP-TOOL-CALL.md#대상-잠금)). 최댓값을 올리려면 잠금 시간 기본값도 함께 올린다.
- 턴당 LLM 호출 수 · 재진입 수 · 되묻기 수 · LLM 호출 시한 같은 나머지 한도는 서버 설정 `SOP_*` 다([한도 · 체크포인트 · 모듈 경계](../CLE-SOP/CLE-SOP-TURN-RESIL.md#한도)). 노드 설정에 두지 않는다.
- 고객 식별과 대화 시작 방식에는 설정 필드가 없다. 고객 식별은 엔진이 실행 입력의 `identity` 로 만든 principal 을 쓰고 대화는 고객의 첫 메시지로 시작한다([SOP 에이전트 노드](CLE-NODE-SOP.md#고객-식별)).

## 검증

### 저장 검증

노드 스키마(zod)와 핸들러의 `validateConfig` 가 설정의 모양을 본다.

- 필드의 타입과 범위
- `connections` 에 세 키 밖의 키가 없는지
- 표현식이 허용된 두 필드에만 있는지

모양이 어긋나면 워크플로우 저장이 `400 VALIDATION_ERROR` 로 거부된다.

필드 표의 「필수」는 실행할 때 값이 정해져 있어야 한다는 뜻이고 저장은 빈 값을 거부하지 않는다. 비어 있는 `procedureBookId` 는 [노드 경고](#노드-경고)가 실행을 막고 비어 있는 `llmConfigId` 는 노드를 추가할 때와 가져올 때 워크스페이스 기본 모델 설정으로 채운다([설정 필드](#설정-필드)).

저장 서비스는 노드 생성 · 수정과 캔버스 저장에서 새로 넣거나 바꾼 값만 따로 본다. 비교 대상은 같은 id 로 이미 저장된 노드이고 새 노드는 모든 값이 새 값이다.

- `connections` 의 세 값과 `procedureBookId` 는 [통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조)의 저장 검사를 받는다. 이 워크스페이스의 자원인지 보는 규칙과 거절 응답(400 `VALIDATION_ERROR`, `INVALID_FIELD`)은 그 문서가 정본이다.
- 연결 검사는 노드 설정 검사로 따로 둔다. 바꾼 연결의 통합 서비스 유형이 키와 다르거나 `connections.http` 의 통합에 기준 URL(`base_url`)이 없으면 같은 `400 VALIDATION_ERROR` 로 거부한다.
- 바꾸지 않은 연결의 통합이 그 뒤에 지워지거나 기준 URL 을 잃은 것은 저장을 막지 않는다. 그래프 경고와 실행 때 확인이 잡는다([실행과 확인 카드](CLE-NODE-SOP-EXEC.md#첫-진입)).

### 노드 경고

| 규칙 ID | 조건 | 심각도 |
| --- | --- | --- |
| `sop_agent:no-procedure-book` | `procedureBookId` 가 비어 있다 | `blocking` |

`blocking` 이라 캔버스에 경고 아이콘이 뜨고 실행 전 검증(`handler.validate`)이 실행을 막는다([워크플로우 경고](../CLE-WF/CLE-WF-WARN.md#노드-경고-규칙의-심각도)).

### 그래프 경고

절차집의 승인 상태와 바인딩, 연결의 권한 범위는 저장 요청 밖의 데이터라 백엔드만 판정할 수 있다. 저장 서비스가 그래프 경고에 덧붙인다. 심각도는 모두 `warning` 이다. 저장은 통과하고 저장 응답에 경고가 실린다.

| 규칙 ID | 조건 | params |
| --- | --- | --- |
| `sop_agent:book-not-approved` | 절차집이 지워졌거나 승인 버전이 하나도 없다 | `procedureBookId` |
| `sop_agent:connection-missing` | 최신 승인 버전의 `services` 에 있는 서비스 유형에 연결이 없거나 그 통합이 지워졌다 | `service` |
| `sop_agent:connection-permission` | Cafe24 연결 자격 증명의 `scopes` 에 최신 승인 버전이 바인딩한 operation 의 권한 범위가 없다 | `service`, `operations` |
| `sop_agent:member-source-mismatch` | 최신 승인 버전에 소유자 확인(`owner.path` · `owner.check`)이나 값 식 `$principal.userId` 를 쓰는 Cafe24 바인딩이 있다. 그런데 같은 워크플로우의 대상 웹채팅 트리거 가운데 하나라도 `memberSource` 가 없거나 `memberSource.integrationId` 가 `connections.cafe24` 와 다르다 | 없음 |

- 백엔드 전용 규칙이라 캔버스 가드를 거치지 않는다. 규칙 ID 는 `backend-labels.test.ts` 와 `GRAPH_WARNING_KO` 에 손으로 올린다([워크플로우 경고](../CLE-WF/CLE-WF-WARN.md#등록된-규칙)).
- 저장한 뒤에 절차집이 새로 승인되면 경고가 달라질 수 있다. 그래서 노드는 처음 들어올 때와 턴마다 같은 조건을 다시 확인한다([실행과 확인 카드](CLE-NODE-SOP-EXEC.md#첫-진입)).
- `connection-permission` 은 도구 실행기가 보내기 전에 하는 권한 범위 확인과 같은 기준을 쓴다. operation 메타데이터의 권한 범위 값이 자격 증명 `scopes` 에 그대로 있어야 한다. `scopes` 목록이 없는 연결은 판정하지 않는다([권한 범위 확인](../CLE-SOP/CLE-SOP-TOOL-SERVICE.md#권한-범위-확인)). 1단계에서 권한 범위를 판정하는 서비스는 Cafe24 하나다.
- 이 경고는 실행을 막지 않는다. 권한이 모자란 호출은 실행기가 보내지 않고 `auth`(`SOP_TOOL_SCOPE_MISSING`)로 돌려주고 턴 처리가 `tool_failed` 로 넘긴다.
- `member-source-mismatch` 의 대상 트리거는 같은 워크플로우에서 웹채팅 고객 식별 모드(`config.interaction.identity.mode`)가 `off` 가 아닌 웹채팅 트리거다. 모드가 `off` 인 트리거로는 principal 이 생기지 않으므로 출처를 보지 않는다([웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md)).
- 대상 트리거가 하나도 없으면 `member-source-mismatch` 를 내지 않는다. principal 이 없을 때 소유자 도구가 `not_found` 로 끝나는 것은 기존 규칙이다([소유자 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md)). 이 경고는 출처 설정만 본다.
- 대상 트리거가 여럿이면 하나라도 `memberSource` 가 없거나 `memberSource.integrationId` 가 `connections.cafe24` 와 다를 때 경고 하나를 낸다. 어긋난 트리거가 몇 개든 노드마다 경고는 하나다.
- `member-source-mismatch` 의 경고 문구는 「웹채팅 트리거의 회원 ID 출처를 이 노드의 Cafe24 연결로 설정해 주세요. 출처가 이 쇼핑몰이 아니면 본인 확인이 필요한 도구를 쓸 수 없어요.」다. 출처 설정은 [웹채팅 고객 식별 — 회원 ID 출처](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md#회원-id-출처)가 정한다.
- `member-source-mismatch` 도 저장과 실행을 막지 않는다. 연결이 달라도 같은 쇼핑몰일 수 있다. 실행기가 호출 때 principal 의 쇼핑몰 ID 로 다시 대조한다([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)).

### 1단계 연결의 제약

1단계 첫 적용 대상은 Cafe24 쇼핑몰 CS 다([SOP 에이전트](../CLE-SOP/CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)). 고객 본인을 확인해야 하는 도구와 쓰기 계약은 Cafe24 연결로 부른다. 고객 식별은 웹채팅의 HMAC 서명으로 받는다. 서명은 그 쇼핑몰에 설치된 서드파티 Cafe24 앱의 서버가 만든다([웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md)).

- Cafe24 바인딩에는 `access: owner` 계약, 소유자 확인(`owner`), 값 식 `$principal.userId`, 쓰기 계약, 쓰기 operation 을 모두 쓸 수 있다.
- 조건은 principal 의 출처가 노드가 고른 Cafe24 연결의 쇼핑몰이라는 것이다. 실행기는 소유자 확인이나 `$principal.userId` 를 쓰는 호출 전에 principal 의 출처를 이 연결의 쇼핑몰 ID 와 견주고 다르면 외부 호출 없이 끝낸다([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)).
- 출처는 웹채팅 트리거 설정의 `memberSource` 로 정한다([회원 ID 출처](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md#회원-id-출처)). 트리거 설정이 이 연결과 맞지 않으면 [그래프 경고](#그래프-경고)가 뜬다.
- Cafe24 쓰기 계약은 429 응답에 다시 보내지 않는다([Cafe24 쓰기 계약](../CLE-SOP/CLE-SOP-TOOL-SERVICE.md#cafe24-쓰기-계약)).
- MakeShop 연결은 1단계에서 소유자 확인이 필요 없는 도구에만 쓴다. 상품 조회 · 배송 정책 안내처럼 고객을 가리지 않는 `access: public` · `access: role` 읽기 계약이다.
- MakeShop 바인딩에 `access: owner` 계약 · 소유자 확인 · `$principal.userId` · 쓰기 계약 · 쓰기 operation 을 쓴 절차집은 승인 검증에서 막힌다([절차집 — 승인 검증](../CLE-SOP/CLE-SOP-BOOK-CHECK.md)). 그래서 노드가 읽는 승인 버전에는 이 조합이 없다. 노드는 이 제약을 저장 경고로 따로 알리지 않는다.
- MakeShop 에는 서버가 검증할 수 있는 회원 확인 경로가 없다([회원 확인 조사](../CLE-RESEARCH/CLE-RESEARCH-SOP-MEMBER.md)). 실행기도 MakeShop 바인딩의 이 조합을 외부 호출 없이 `auth`(`SOP_TOOL_BINDING_INVALID`)로 끝낸다([쓸 수 없는 조합](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#쓸-수-없는-조합)).
- HTTP 연결은 운영자가 자기 API 를 붙일 때 그대로 쓴다. HTTP 바인딩은 회원 ID 출처를 대조하지 않는다.

## 통합 참조

- `connections` 의 세 값과 `procedureBookId` 는 [통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조)의 위치 목록에 있다. 저장 검사, 복제 · 가져오기 · 복원 때 비우는 규칙, `procedureBookName` 을 함께 지우는 규칙은 그 문서가 정본이다.
- 비운 노드는 경고로 드러난다. 절차집을 비우면 `sop_agent:no-procedure-book` 으로 실행이 막힌다. 연결을 비우면 최신 승인 버전이 그 서비스 유형을 쓸 때 `sop_agent:connection-missing` 경고가 뜬다.

## 설정 화면

설정 패널은 위에서부터 다섯 묶음이다. 화면 문구는 해요체다.

| 묶음 | 내용 |
| --- | --- |
| 절차집 | 워크스페이스 절차집 선택. 고르면 그 아래에 「최신 승인 버전 v{N} · {승인일}」을 읽기 전용으로 보인다. 승인 버전이 없으면 「아직 승인된 버전이 없어요」를 보인다. 절차집 편집 화면으로 가는 링크를 둔다 |
| 연결 | 최신 승인 버전의 `services` 에 있는 서비스 유형마다 통합 선택 하나. 칸 순서는 HTTP · Cafe24 · MakeShop 이고 목록에 없는 유형은 숨긴다. 워크스페이스에 그 유형의 통합이 하나뿐이면 절차집을 고를 때 채운다. HTTP 칸에는 기준 URL 이 있는 통합만 보인다. 권한이 모자라면 operation 목록과 함께 경고를 보인다 |
| 모델 | 판단용 모델 설정 · 모델, 응답 작성용 모델 설정 · 모델. 응답 작성용 아래에 「비우면 판단용 모델로 답변을 써요」를 보인다 |
| 고객 식별 | 입력 칸 없이 안내만 보인다. 「웹채팅에서 검증된 회원만 본인 주문을 조회하고 바꿀 수 있어요. 검증된 회원이 없으면 누구나 쓸 수 있는 도구만 써요.」 [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md) 설정으로 가는 링크를 둔다 |
| 한도 | 턴당 이동 한도, 최대 턴, 도구 호출 시한. 최대 턴 아래에 「0 이면 제한하지 않아요」를 보인다 |

- 절차집을 바꾸면 연결 묶음을 새 절차집 기준으로 다시 그린다. 이미 고른 연결은 지우지 않는다.
- 승인 버전이 없으면 연결 묶음에 「절차집을 승인하면 필요한 연결이 보여요」를 보인다.
- 팔레트 도움말과 노드 선택 질문은 부모 문서의 [노드 등록](CLE-NODE-SOP.md#노드-등록)이 정한다.

## 포트

| 포트 | 방향 | 종류 | 나가는 때 |
| --- | --- | --- | --- |
| `in` | 입력 | 데이터 | 노드 진입 |
| `completed` | 출력 | 시스템 | 요청 건이 하나 이상 있고 모두 끝났다 |
| `handoff` | 출력 | 시스템 | 처리 넘김 사유가 생겼다 |
| `user_ended` | 출력 | 시스템 | 고객이 대화를 끝냈거나 대화 종료 명령이 왔다 |
| `max_turns` | 출력 | 시스템 | 최대 턴이나 세션 LLM 호출 한도에 닿았다 |
| `error` | 출력 | 에러 | 설정 확인 실패, LLM 장애, 분류되지 않은 예외 |

- 출력 포트 다섯 개는 늘 보인다. 설정에 따라 늘거나 줄지 않는다. 조건 포트와 도구 포트는 없다.
- 시스템 포트는 파란색, `error` 는 빨간색으로 그린다. 색과 예약어 규칙은 [노드 출력 포트와 흐름](../CLE-NODE/CLE-NODE-OUTPUT-FLOW.md)을 따른다. `handoff` 는 이 노드와 함께 예약어에 들어갔다.
- 연결하지 않은 출력 포트로 나가면 그 경로는 끝난다. 처리 넘김을 받을 경로가 없으면 고객 응대가 끊기므로 사용 안내에서 `handoff` 연결을 권한다.

## 캔버스 요약

| 형식 | 예시 |
| --- | --- |
| `{절차집 이름} · {판단용 모델}` | `Cafe24 CS 표준 · gpt-4o-mini` |

- 노드 메타데이터의 `summaryTemplate` 로 만든다([AI 노드 공통 — 캔버스 요약](CLE-NODE-AI-COMMON-OUTPUT.md#캔버스-요약)).
- `procedureBookName` 이 없으면 절차집 ID 를 보이고 경고 색으로 그린다. 절차집이 비어 있으면 요약 대신 미설정 경고가 보인다.
- 모델 ID 가 표현식이면 표현식 원문을 줄여 보인다.

## Rationale

### 연결은 서비스 유형마다 하나만 고른다

결정일: 2026-12-03

절차집의 바인딩은 서비스 유형과 operation 만 적는다. 어느 쇼핑몰에 보낼지는 노드의 `connections` 가 정한다.

- 같은 절차집을 쇼핑몰마다 다른 워크플로우에서 쓸 수 있다. 절차집에 통합 ID 를 넣으면 쇼핑몰마다 절차집을 복사해야 한다.
- 유형마다 둘 이상을 허락하면 바인딩마다 어느 통합인지 다시 골라야 한다. 1단계 대상인 쇼핑몰 CS 는 노드 하나가 쇼핑몰 하나를 응대한다.
- 기각: 바인딩마다 통합을 고르는 안. 설정 화면이 절차집 크기만큼 길어지고 절차집이 바뀔 때마다 다시 골라야 한다.

### 승인 상태와 권한은 저장을 막지 않는다

결정일: 2026-12-03

절차집 승인 · 연결 권한 문제는 그래프 경고(`warning`)로만 알린다. 절차집이 비어 있는 것만 실행을 막는다.

- 워크플로우와 절차집은 따로 만든다. 절차집을 승인하기 전에 워크플로우를 먼저 그려 저장하는 순서를 막지 않는다.
- 저장 뒤에도 승인 상태와 권한은 바뀐다. 저장 때 막아도 실행 때 다시 봐야 하므로 막는 자리는 실행 시점 하나로 둔다.
- 기각: 그래프 경고를 `error` 로 두는 안. 위 첫째 이유로 받지 않는다.

### 응답 작성 모델이 비면 판단 모델을 쓴다

결정일: 2026-12-03

판단용 모델 설정을 필수로 두고 응답 작성용은 선택으로 둔다.

- 판단은 구조화 출력의 정확도가 결과를 바꾼다. 처음 설정할 때도 이 모델은 사용자가 직접 고르게 한다.
- 응답 작성은 대부분 판단용 모델로도 충분하다. 비용을 줄이거나 문체를 바꾸고 싶을 때만 따로 고른다.
- 두 쌍 모두 AI 노드 공통의 `llmConfigId` · `model` 모양을 따른다. AI 에이전트 노드가 모델 문자열 입력을 없애고 설정 ID 하나만 고르게 한 것은 요약 · 추출 같은 보조 호출에 한한 결정이다([AI 에이전트 노드 실행](CLE-NODE-AGENT-EXEC.md#rationale)). 응답 작성은 고객에게 보이는 주 호출이라 판단용과 같은 쌍으로 둔다.
- 기각: 응답 작성용을 필수로 두고 판단용을 선택으로 두는 안. 판단 품질을 정하는 설정이 기본값에 숨는다.

### 연결 검사는 바꾼 값만 본다

결정일: 2026-12-04

저장 서비스는 새로 넣거나 바꾼 연결과 절차집만 검사한다. 소속 검사는 [통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조)를 따르고 서비스 유형 · 기준 URL 검사도 같은 범위로 맞춘다.

- 통합 참조 문서가 바꾼 참조만 보는 이유와 같다. 캔버스 저장은 노드 전체를 보내므로 모든 값을 보면 그 노드를 건드리지 않은 사용자의 저장도 막힌다.
- 저장 뒤에 통합이 지워지거나 설정이 바뀌는 것은 저장으로 막을 수 없다. 그래프 경고와 실행 때 확인이 이 경우를 잡는다.
- 기각: 저장마다 모든 연결을 다시 검사하는 안. 사용자가 고치지 않은 통합 상태 때문에 다른 노드의 편집까지 저장되지 않는다.

### 회원 ID 출처가 맞지 않아도 경고만 한다

결정일: 2026-12-04

같은 워크플로우의 대상 웹채팅 트리거 가운데 하나라도 `memberSource` 가 없거나 노드의 Cafe24 연결과 다르면 그래프 경고(`warning`)만 낸다. 저장과 실행은 막지 않는다.

- 연결이 달라도 같은 쇼핑몰일 수 있다. 통합 ID 만으로는 쇼핑몰이 다르다고 단정할 수 없다.
- 실행기가 호출마다 principal 의 쇼핑몰 ID 를 노드 연결의 쇼핑몰 ID 와 견준다. 고객 도구를 막는 자리는 그 대조 하나로 충분하다([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)).
- 대상 트리거는 고객 식별 모드가 `off` 가 아닌 트리거로 좁힌다. 모드가 `off` 면 principal 이 생기지 않아 실행기의 출처 대조도 일어나지 않는다.
- 기각: 저장을 막는 안. 위 첫째 이유로 같은 쇼핑몰을 가리키는 설정까지 막힌다.

### Cafe24 소유자 도구는 회원 ID 출처 대조를 조건으로 연다

결정일: 2026-12-04

2026-12-03 승인본의 「1단계 연결의 제약」은 Cafe24 · MakeShop 연결을 소유자 확인이 필요 없는 도구에만 쓰게 했다. 두 서비스의 바인딩에 `access: owner` 계약이나 `$principal.userId` 를 쓴 절차집은 승인 검증에서 막혔다. 고객 본인을 확인하는 도구는 HTTP 연결로 자체 사이트 쇼핑몰 API 를 불렀다. Cafe24 호스팅 쇼핑몰은 상점주가 서버 코드를 돌릴 수 없어 고객 식별 서명을 만들지 못한다고 봤기 때문이다.

2026-12-04 사용자 결정으로 첫 적용 대상을 Cafe24 쇼핑몰로 되돌렸다([첫 적용 대상](../CLE-SOP/CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)). 쇼핑몰에 설치된 서드파티 Cafe24 앱의 서버가 회원 ID 에 서명한다. 그래서 Cafe24 연결에 소유자 확인과 쓰기 계약을 연다. 서명한 회원 ID 의 출처는 웹채팅 트리거의 `memberSource` 가 정한다. 실행기는 소유자 확인이나 `$principal.userId` 를 쓰는 호출 전에 그 출처를 노드 연결의 쇼핑몰 ID 와 대조한다([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)).

- 기각: 출처 대조 없이 Cafe24 소유자 도구를 여는 안. 서명한 회원 ID 는 그 회원이 가입한 쇼핑몰 안에서만 뜻이 있다. 출처를 보지 않으면 다른 쇼핑몰 회원의 서명으로 이 쇼핑몰에서 같은 ID 를 쓰는 회원의 주문이 열린다.
- 기각: MakeShop 소유자 도구도 함께 여는 안. MakeShop 에는 서버가 검증할 수 있는 회원 확인 경로가 없다([쓸 수 없는 조합](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#쓸-수-없는-조합)). MakeShop 클라이언트는 쓰기 요청도 429 응답에 다시 보낸다([다시 보내기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#다시-보내기)).

### 필수 필드는 저장이 아니라 실행 전에 본다

결정일: 2026-12-10

필드 표의 「필수」는 실행할 때 값이 있어야 한다는 뜻이다. 저장은 빈 `procedureBookId` · `llmConfigId` 를 받는다. 비어 있는 절차집은 노드 경고 `sop_agent:no-procedure-book` 이 실행을 막는다. 비어 있는 판단용 모델 설정은 노드를 추가할 때와 가져올 때 워크스페이스 기본 모델 설정으로 채운다.

- 팔레트에서 끌어 놓은 노드는 설정이 비어 있다. 노드 생성 API 는 `{}` 를 받는다.
- 다른 워크스페이스로 가져오거나 버전을 복원하면 절차집 · 연결 참조를 비운다([통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조)). 저장이 빈 값을 거부하면 노드 추가 · 가져오기 · 버전 복원이 모두 실패한다.
- 기각: 저장할 때 빈 필수 필드를 `400 VALIDATION_ERROR` 로 거부하는 안. 승인본 v2 의 「설정 검증」이 이렇게 적었다. 위 세 경로가 막혀서 받지 않는다.
- 이력: 2026-12-10 에 CLE-T-A5NM0S 를 구현하면서 정했다.
- `llmConfigId` 가 비어 있고 워크스페이스 기본 모델 설정도 없을 때 실행이 어떻게 되는지는 아직 정하지 않았다. 노드 실행 작업(CLE-T-EGV30Q · CLE-T-2S9SVW)이 정한다.
