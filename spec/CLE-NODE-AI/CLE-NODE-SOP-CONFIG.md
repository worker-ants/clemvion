---
id: "CLE-NODE-SOP-CONFIG"
title: "SOP 에이전트 노드 — 설정과 포트"
type: "design"
version: 20
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-SOP"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI", "CLE-NODE-SOP"]
area: "CLE-NODE-AI"
content_hash: "2157a70b1698983a6c21e5577f6ac5c618e01f03f356c7efc6d609e5c27dac53"
read_as: "approved_fallback"
task: "CLE-T-9DF775"
source_paths: []
mirror_sha256: "851f60a4c8dde7335159bfc5f26a07d33d1cabe6b6f31799bffa4c1708892d7d"
etag: "sha256-f66e311770cb6293679c734d10849099b23487bd332292c750367e3308f2dab5"
---
> 구현 상태: 부분 구현(승인 처리 설정은 미구현)

## 개요

이 문서는 [SOP 에이전트 노드](CLE-NODE-SOP.md)의 하위 문서로 설정 필드, 저장 · 실행 전 검증, 통합 참조, 설정 화면, 포트, 캔버스 요약을 정한다. 이 문서가 맡는 요구사항은 부모 문서의 「하위 문서」 절에 있다.

노드 설정은 무엇으로 처리할지(절차집 · 연결 · 워크플로우 · 지식 저장소 · 모델)와 얼마나 처리할지(한도 셋), 앞뒤 노드와 고객 메시지를 주고받을지(켜고 끄는 설정 둘), 승인이 필요한 요청을 넘길지 기다릴지(승인 처리 설정 셋)만 정한다. 어떻게 처리할지는 [절차집](../CLE-SOP/CLE-SOP-BOOK.md)에 있다.

## 설정 필드

| 필드 | 타입 · 범위 | 필수 | 기본값 | 표현식 | 설명 |
| --- | --- | --- | --- | --- | --- |
| `procedureBookId` | UUID | 예 | 없음 | 아니요 | 워크스페이스의 절차집. 버전은 고르지 않는다 |
| `procedureBookName` | 문자열 | 아니요 | 없음 | 아니요 | 고를 때 함께 저장하는 표시용 이름. 캔버스 요약에만 쓴다 |
| `connections.http` | UUID | 아니요 | 없음 | 아니요 | HTTP 바인딩이 쓰는 통합. 운영자가 자기 API 를 붙일 때 쓴다. 기준 URL(`base_url`)이 있는 통합만 받는다 |
| `connections.cafe24` | UUID | 아니요 | 없음 | 아니요 | Cafe24 통합. 1단계 첫 적용 대상인 Cafe24 쇼핑몰을 부른다 |
| `connections.makeshop` | UUID | 아니요 | 없음 | 아니요 | MakeShop 통합 |
| `connections.email` | UUID | 아니요 | 없음 | 아니요 | 이메일(SMTP) 통합. 메일은 이 통합의 기본 주소로 보낸다 |
| `connections.webhook` | UUID | 아니요 | 없음 | 아니요 | 웹훅 통합. URL · 메서드 · 헤더 · 서명 키를 모두 이 통합에서 읽는다 |
| `connections.mcp` | UUID | 아니요 | 없음 | 아니요 | 외부 MCP 서버 통합. 서버 주소와 자격 증명을 이 통합에서 읽는다 |
| `knowledgeBaseId` · `ragThreshold` | UUID · 0~1 | 아니요 | 없음 · 0.7 | 아니요 | 안내 문서를 찾을 지식 저장소와 점수 하한([지식 저장소](CLE-NODE-SOP-KB.md)) |
| `workflows` | 이름표 → UUID 또는 null | 아니요 | 없음 | 아니요 | 워크플로우 바인딩의 이름표마다 부를 워크플로우([워크플로우](CLE-NODE-SOP-WF.md)) |
| `llmConfigId` | UUID | 예 | 워크스페이스 기본 모델 설정 | 아니요 | 판단용 모델 설정. 분류 · 추출 · 판정에 쓴다 |
| `model` | 문자열 | 아니요 | 모델 설정의 기본 모델 | 예 | 판단용 모델 ID |
| `replyLlmConfigId` | UUID | 아니요 | 없음 | 아니요 | 응답 작성용 모델 설정. 비우면 판단용을 쓴다 |
| `replyModel` | 문자열 | 아니요 | 없음 | 예 | 응답 작성용 모델 ID |
| `maxTransitionsPerTurn` | 정수 1~50 | 아니요 | 10 | 아니요 | 턴당 이동 한도 |
| `maxTurns` | 정수 0~200 | 아니요 | 30 | 아니요 | 최대 턴. 고객 턴만 센다. 0 은 제한 없음 |
| `toolTimeoutSec` | 정수 5~120 | 아니요 | 30 | 아니요 | 도구 호출 한 번의 시한(초) |
| `outOfScopePort` | 참 · 거짓 | 아니요 | `false` | 아니요 | 범위 밖 문의 넘기기. 켜면 `out_of_scope` 포트가 생긴다([범위 밖 문의 넘기기](CLE-NODE-SOP-CARRY.md#범위-밖-문의-넘기기)) |
| `carryOverMessage` | 참 · 거짓 | 아니요 | `false` | 아니요 | 앞 노드가 넘긴 고객 메시지로 첫 턴을 시작하기([고객 메시지 이어받기](CLE-NODE-SOP-CARRY.md#고객-메시지-이어받기)) |
| `approvalAction` | `handoff` · `wait` | 아니요 | `handoff` | 아니요 | 고객이 확정한 승인 수준 action 을 넘길지 승인을 기다릴지([SOP 승인 요청 「노드 설정」](../CLE-SOP/CLE-SOP-APPROVAL.md#노드-설정), 미구현) |
| `approvalTimeoutHours` | 정수 1~72 | 아니요 | 24 | 아니요 | 승인 시한(시간). `wait` 일 때만 쓴다(미구현) |
| `approverRole` | `editor` · `admin` | 아니요 | `editor` | 아니요 | 승인을 결정할 수 있는 역할. `wait` 일 때만 쓴다(미구현) |

- `connections` 의 키는 `http` · `cafe24` · `makeshop` · `email` · `webhook` · `mcp` 여섯뿐이다. 키마다 통합 하나를 고른다. 새로 넣거나 바꾼 연결의 서비스 유형이 키와 다르면 저장을 거부한다([저장 검증](#저장-검증)).
- 어느 키가 필요한지는 절차집 승인 버전의 `services`(그 버전의 바인딩이 쓰는 서비스 유형 목록)가 정한다([절차집](../CLE-SOP/CLE-SOP-BOOK.md)).
- `connections` 의 값이 실제 호출로 이어지는 길은 [통합 operation 실행 층](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md)이 정한다. 도구 실행기는 이 맵에서 바인딩의 서비스 유형에 맞는 통합을 꺼낸다. HTTP 바인딩은 통합의 기준 URL 과 인증만 쓴다. 이메일 · 웹훅 바인딩이 통합에서 읽는 값은 [이메일 · 웹훅 대상](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MSG.md)이, MCP 바인딩은 [MCP 대상](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS-MCP.md)이 정한다.
- `replyLlmConfigId` 를 비우면 `replyModel` 도 쓰지 않는다. 응답 작성에 판단용 설정과 모델을 그대로 쓴다.
- 노드를 추가할 때와 가져온 노드의 `llmConfigId` 가 비어 있을 때는 워크스페이스 기본 모델 설정으로 채운다. 다른 AI 노드와 같은 규칙이다([워크플로우 목록과 폴더](../CLE-WF/CLE-WF-LIST.md)).
- 표현식은 `model` · `replyModel` 에서만 평가한다. 나머지 필드는 리터럴만 받는다. 절차집과 연결을 실행마다 바꾸면 저장 검증과 그래프 경고가 실제로 쓰는 값을 보지 못한다.
- `toolTimeoutSec` 의 최댓값 120초는 도구 실행기의 대상 잠금 시간 `SOP_TOOL_TARGET_LOCK_MS`(기본 120초)를 넘지 않는다. 잠금 시간을 이 최댓값보다 짧게 설정하면 서버가 시작할 때 설정 에러로 멈춘다([대상 잠금](../CLE-SOP/CLE-SOP-TOOL-CALL-DEDUP.md#대상-잠금)). 최댓값을 올리려면 잠금 시간 기본값도 함께 올린다.
- 턴당 LLM 호출 수 · 재진입 수 · 되묻기 수 · LLM 호출 시한 같은 나머지 한도는 서버 설정 `SOP_*` 다([한도 · 체크포인트 · 모듈 경계](../CLE-SOP/CLE-SOP-TURN-RESIL.md#한도)). 노드 설정에 두지 않는다.
- 고객 식별에는 설정 필드가 없다. 엔진이 실행 입력의 `identity` 로 만든 principal 을 쓴다([SOP 에이전트 노드](CLE-NODE-SOP.md#고객-식별)).

## 검증

### 저장 검증

노드 스키마(zod)와 핸들러의 `validateConfig` 가 설정의 모양을 본다.

- 필드의 타입과 범위
- `connections` 에 정해진 키 밖의 키가 없는지, `workflows` 의 키가 이름표 형식인지
- 표현식이 허용된 두 필드에만 있는지

모양이 어긋나면 워크플로우 저장이 `400 VALIDATION_ERROR` 로 거부된다.

필드 표의 「필수」는 실행할 때 값이 정해져 있어야 한다는 뜻이고 저장은 빈 값을 거부하지 않는다. 비어 있는 `procedureBookId` 는 [노드 경고](#노드-경고)가 실행을 막고 비어 있는 `llmConfigId` 는 노드를 추가할 때와 가져올 때 워크스페이스 기본 모델 설정으로 채운다([설정 필드](#설정-필드)).

저장 서비스는 노드 생성 · 수정과 캔버스 저장에서 새로 넣거나 바꾼 값만 따로 본다. 비교 대상은 같은 id 로 이미 저장된 노드이고 새 노드는 모든 값이 새 값이다.

- `connections` 의 값과 `procedureBookId` 는 [통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조)의 저장 검사를 받는다. 이 워크스페이스의 자원인지 보는 규칙과 거절 응답(400 `VALIDATION_ERROR`, `INVALID_FIELD`)은 그 문서가 정본이다.
- 연결 검사는 노드 설정 검사로 따로 둔다. 바꾼 연결의 통합 서비스 유형이 키와 다르거나 `connections.http` 의 통합에 기준 URL(`base_url`)이 없으면 같은 `400 VALIDATION_ERROR` 로 거부한다.
- 통합 참조의 저장 검사를 먼저 하고 통과한 요청만 모양 검사와 연결 검사로 넘긴다. 모양과 연결의 문제는 모아서 한 번에 거부한다. 그래서 연결 검사는 저장자가 쓸 수 있다고 확인된 통합만 본다([「연결 검사는 바꾼 값만 본다」](#연결-검사는-바꾼-값만-본다)).
- 바꾸지 않은 연결의 통합이 그 뒤에 지워지거나 기준 URL 을 잃은 것은 저장을 막지 않는다. 그래프 경고와 실행 때 확인이 잡는다([SOP 에이전트 노드 — 실행](CLE-NODE-SOP-EXEC.md#첫-진입)).

### 노드 경고

| 규칙 ID | 조건 | 심각도 |
| --- | --- | --- |
| `sop_agent:no-procedure-book` | `procedureBookId` 가 비어 있다 | `blocking` |

`blocking` 이라 캔버스에 경고 아이콘이 뜨고 실행 전 검증(`handler.validate`)이 실행을 막는다([워크플로우 경고](../CLE-WF/CLE-WF-WARN.md#노드-경고-규칙의-심각도)).

### 그래프 경고

심각도는 모두 `warning` 이고 저장과 실행을 막지 않는다. 판정하는 곳은 둘로 나뉜다.

**설정과 연결선만 보는 경고**

`sop_agent:out-of-scope-not-connected` 는 `outOfScopePort` 를 켰는데 `out_of_scope` 포트에 연결선이 없을 때 뜬다. 공유 패키지 규칙이라 편집기가 그래프를 고칠 때마다 판정하고 저장 응답의 `data.graphWarnings` 에는 싣지 않는다. 그래프 경고 조회 결과에는 실린다. 경고 원문(영문)은 「Connect the out-of-scope port to another node. Until it's connected, out-of-scope inquiries aren't passed on and the agent keeps asking the customer to clarify.」이고 한국어 문구는 「범위 밖 포트를 다른 노드에 연결해 주세요. 연결하기 전에는 범위 밖 문의를 넘기지 않고 고객에게 계속 되물어요.」다.

**백엔드 전용 경고**

절차집의 승인 상태와 바인딩, 연결의 권한 범위는 저장 요청 밖의 데이터라 백엔드만 판정할 수 있다. 저장 서비스가 그래프 경고에 덧붙인다. 캔버스 저장 · 버전 복원 응답의 `data.graphWarnings` 에 경고가 실린다. 그래프 경고 조회(`GET /api/workflows/:id/graph-warnings`) 결과에도 덧붙는다. 응답 모양은 [그래프 경고 규칙 「평가 시점과 3중 가드」](../CLE-WF/CLE-WF-WARN.md#평가-시점과-3중-가드)가 정한다. 편집기는 이 경고를 캔버스 노드 배지에 보인다([그래프 경고 규칙 「편집기의 백엔드 전용 경고 표시」](../CLE-WF/CLE-WF-WARN.md#편집기의-백엔드-전용-경고-표시)).

| 규칙 ID | 조건 | params |
| --- | --- | --- |
| `sop_agent:book-not-approved` | 절차집이 지워졌거나 승인 버전이 하나도 없다 | `procedureBookId` |
| `sop_agent:connection-missing` | 최신 승인 버전의 `services` 에 있는 서비스 유형에 연결이 없거나 그 통합이 지워졌다 | `service` |
| `sop_agent:connection-permission` | Cafe24 연결 자격 증명의 `scopes` 에 최신 승인 버전이 바인딩한 operation 의 권한 범위가 없다 | `service`, `operations`(operation ID 를 `, ` 로 이은 문자열) |
| `sop_agent:member-source-mismatch` | 최신 승인 버전에 소유자 확인(`owner.path` · `owner.check`)이나 값 식 `$principal.userId` 를 쓰는 Cafe24 바인딩이 있다. 그런데 같은 워크플로우의 대상 웹채팅 트리거 가운데 하나라도 `memberSource` 가 없거나 `memberSource.integrationId` 가 `connections.cafe24` 와 다르다 | 없음 |
| `sop_agent:knowledge-base-missing` | [지식 저장소 「그래프 경고」](CLE-NODE-SOP-KB.md#그래프-경고)가 정한다 | 없음 |
| `sop_agent:workflow-missing` · `-waits-input` · `-params` | [워크플로우 「그래프 경고」](CLE-NODE-SOP-WF.md#그래프-경고)가 정한다 | `workflow` 등 |

- 백엔드 전용 규칙이라 캔버스 가드를 거치지 않는다. 규칙 ID 는 `backend-labels.test.ts` 와 `GRAPH_WARNING_KO` 에 손으로 올린다([워크플로우 경고](../CLE-WF/CLE-WF-WARN.md#등록된-규칙)).
- 절차집을 고르지 않은 노드는 판정하지 않는다. 노드 경고 `sop_agent:no-procedure-book` 이 그 경우를 잡는다.
- 판정은 저장 트랜잭션이 커밋된 뒤에 한다. 절차집의 최신 승인 버전, 고른 연결의 자격 증명, 고른 지식 저장소와 워크플로우, 같은 워크플로우의 웹채팅 트리거를 노드 수와 상관없이 종류마다 한 번씩 묶어 읽는다. 연결은 최신 승인 버전이 쓰는 서비스 유형에 고른 연결이 있을 때만, 트리거는 소유자 확인이나 `$principal.userId` 를 쓰는 Cafe24 바인딩이 있을 때만 읽는다.
- 조회가 실패하면 저장은 그대로 성공하고 `graphWarnings` 에서 이 경고들이 빠진다. 서버는 로그에 경고를 남긴다. 실행할 때 노드와 도구 실행기가 같은 조건을 다시 확인하므로 경고가 빠져도 잘못된 호출은 나가지 않는다.
- 「절차집이 지워졌다」 · 「통합이 지워졌다」는 이 워크스페이스에 그 id 의 행이 없다는 뜻이다. UUID 모양이 아닌 값은 조회하지 않고 없는 것으로 본다. 개인 통합을 쓸 수 있는지는 이 경고가 보지 않는다. 저장 검증과 실행 때 확인이 본다.
- 저장한 뒤에 절차집이 새로 승인되면 경고가 달라질 수 있다. 그래서 노드는 처음 들어올 때와 턴마다 같은 조건을 다시 확인한다([SOP 에이전트 노드 — 실행](CLE-NODE-SOP-EXEC.md#첫-진입)). 지식 저장소와 고른 워크플로우의 내용은 도구 실행기가 부를 때 확인한다.
- `connection-permission` 은 도구 실행기가 보내기 전에 하는 권한 범위 확인과 같은 기준을 쓴다. operation 메타데이터의 권한 범위 값이 자격 증명 `scopes` 에 그대로 있어야 한다. `scopes` 목록이 없는 연결은 판정하지 않는다([권한 범위 확인](../CLE-SOP/CLE-SOP-TOOL-SERVICE.md#권한-범위-확인)). 1단계에서 권한 범위를 판정하는 서비스는 Cafe24 하나다.
- 권한이 모자란 호출은 실행기가 보내지 않고 `auth`(`SOP_TOOL_SCOPE_MISSING`)로 돌려주고 턴 처리가 `tool_failed` 로 넘긴다.
- `member-source-mismatch` 의 대상 트리거는 같은 워크플로우에서 웹채팅 고객 식별 모드(`config.interaction.identity.mode`)가 `off` 가 아닌 웹채팅 트리거다. 모드가 `off` 인 트리거로는 principal 이 생기지 않으므로 출처를 보지 않는다([웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md)).
- 대상 트리거가 하나도 없으면 `member-source-mismatch` 를 내지 않는다. principal 이 없을 때 소유자 도구가 `not_found` 로 끝나는 것은 기존 규칙이다([소유자 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md)). 이 경고는 출처 설정만 본다.
- 어긋난 트리거가 몇 개든 노드마다 경고는 하나다.
- `member-source-mismatch` 의 경고 원문(영문)은 「Set the web chat trigger's member ID source to this node's Cafe24 connection. If the source isn't this store, tools that need identity verification can't be used.」다. 한국어 표시 문구는 `GRAPH_WARNING_KO` 의 값 「웹채팅 트리거의 회원 ID 출처를 이 노드의 Cafe24 연결로 설정해 주세요. 출처가 이 쇼핑몰이 아니면 본인 확인이 필요한 도구를 쓸 수 없어요.」다. 출처 설정은 [웹채팅 고객 식별 — 회원 ID 출처](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md#회원-id-출처)가 정한다.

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

- `connections` 의 값과 `procedureBookId` 는 [통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조)의 위치 목록에 있다. 저장 검사, 복제 · 가져오기 · 복원 때 비우는 규칙, `procedureBookName` 을 함께 지우는 규칙은 그 문서가 정본이다.
- 비운 노드는 경고로 드러난다. 절차집을 비우면 `sop_agent:no-procedure-book` 으로 실행이 막힌다. 연결을 비우면 최신 승인 버전이 그 서비스 유형을 쓸 때 `sop_agent:connection-missing` 경고가 뜬다.

## 설정 화면

설정 패널은 위에서부터 아홉 묶음이다. 화면 문구는 해요체다.

| 묶음 | 내용 |
| --- | --- |
| 절차집 | 워크스페이스 절차집 선택. 고르면 그 아래에 「최신 승인 버전 v{N} · {승인일}」을 읽기 전용으로 보인다. 승인 버전이 없으면 「아직 승인된 버전이 없어요」를 보인다. 절차집 화면으로 가는 링크를 새 탭으로 연다. 저장된 절차집을 찾을 수 없으면 링크를 숨긴다 |
| 연결 | 최신 승인 버전의 `services` 에 있는 서비스 유형마다 통합 선택 하나. 칸 순서는 HTTP · Cafe24 · MakeShop · 이메일 · 웹훅 · MCP 이고 목록에 없는 유형은 숨긴다. 워크스페이스에 그 유형의 통합이 하나뿐이면 절차집을 고를 때 채운다. HTTP 칸에는 기준 URL 이 있는 통합만 보인다. 권한이 모자라면 그 연결 칸 아래에 operation 목록과 함께 경고를 보인다 |
| 워크플로우 | 최신 승인 버전에 워크플로우 바인딩이 있을 때만 보인다([설정 화면](CLE-NODE-SOP-WF.md#설정-화면)) |
| 지식 저장소 | 최신 승인 버전이 지식 저장소에서 찾을 때만 보인다([설정 화면](CLE-NODE-SOP-KB.md#설정-화면)) |
| 모델 | 판단용 모델 설정 · 모델, 응답 작성용 모델 설정 · 모델. 응답 작성용 아래에 「비우면 판단용 모델로 답변을 써요」를 보인다 |
| 고객 식별 | 입력 칸 없이 안내만 보인다. 「웹채팅에서 검증된 회원만 본인 주문을 조회하고 바꿀 수 있어요. 검증된 회원이 없으면 누구나 쓸 수 있는 도구만 써요.」 [웹채팅 고객 식별](../CLE-WEBCHAT/CLE-WEBCHAT-IDENTITY.md) 설정으로 가는 링크를 둔다 |
| 한도 | 턴당 이동 한도, 최대 턴, 도구 호출 시한. 최대 턴 아래에 「0 이면 제한하지 않아요」를 보인다 |
| 대화 넘기기 | 스위치 둘. 「범위 밖 문의를 다른 노드로 넘기기」 아래에 「절차집에 없는 문의가 두 번 이어지면 답하지 않고 범위 밖 포트로 나가요. 답은 이어진 노드가 해요.」를, 「앞 노드가 넘긴 메시지로 바로 시작하기」 아래에 「앞 노드가 답하지 않고 넘긴 고객 메시지가 있으면 고객이 다시 적지 않아도 바로 처리해요.」를 보인다 |
| 승인 처리(미구현) | `approvalAction` 선택. `wait` 를 고르면 승인 시한과 결정할 역할을 보이고 아래에 「웹채팅 고객이 자리를 비우면 결과를 보지 못할 수 있어요.」를 보인다 |

- 절차집을 바꾸면 연결 묶음을 새 절차집 기준으로 다시 그린다. 이미 고른 연결은 지우거나 덮어쓰지 않는다. 절차집을 고를 때 채우는 것은 빈 칸뿐이다.
- 승인 버전이 없으면 연결 묶음에 「절차집을 승인하면 필요한 연결이 보여요」를 보인다.
- 절차집을 고르지 않았으면 연결 묶음에 「절차집을 고르면 필요한 연결이 보여요」를, 최신 승인 버전의 `services` 가 비었으면 「이 절차집은 연결이 필요 없어요」를 보인다.
- 저장된 절차집이 목록에 없으면(지워졌거나 볼 수 없다) 선택 칸에 「{저장된 이름} (찾을 수 없음)」을 보이고 연결 묶음에 「절차집을 찾을 수 없어서 필요한 연결을 알 수 없어요」를 보인다. 저장된 이름이 없으면 ID 앞 8자를 쓴다.
- 절차집을 고르면 `procedureBookName` 을 함께 저장하고 절차집을 비우면 지운다.
- 절차집 링크는 [절차집 상세 화면](../CLE-SOP/CLE-SOP-BOOK-UI.md#상세)으로 간다.
- 권한 부족 경고는 그래프 경고 `sop_agent:connection-permission` 이다. 편집기의 백엔드 전용 경고([그래프 경고 규칙 「편집기의 백엔드 전용 경고 표시」](../CLE-WF/CLE-WF-WARN.md#편집기의-백엔드-전용-경고-표시))에 이 노드의 그 경고가 있으면 `params.service` 의 연결 칸 아래에 보인다. 문구는 그 규칙의 경고 문구이고 operation 목록(`params.operations`)이 들어간다.
- 패널에서 그 연결 칸을 다른 통합으로 바꾸면 `변경 저장` 전이어도 경고를 숨긴다. 경고는 판정한 연결 기준이라 새 연결에는 맞지 않는다. 변경을 적용하고 워크플로우를 저장하면 새 연결로 다시 판정한다.
- 권한 부족 경고를 뺀 나머지 그래프 경고는 설정 패널에 따로 보이지 않고 캔버스 노드 배지에 보인다.
- 팔레트 도움말과 노드 선택 질문은 부모 문서의 [노드 등록](CLE-NODE-SOP.md#노드-등록)이 정한다.

## 포트

| 포트 | 방향 | 종류 | 나가는 때 |
| --- | --- | --- | --- |
| `in` | 입력 | 데이터 | 노드 진입 |
| `completed` | 출력 | 시스템 | 요청 건이 하나 이상 있고 모두 끝났다 |
| `handoff` | 출력 | 시스템 | 처리 넘김 사유가 생겼다 |
| `user_ended` | 출력 | 시스템 | 고객이 대화를 끝냈거나 대화 종료 명령이 왔다 |
| `max_turns` | 출력 | 시스템 | 최대 턴이나 세션 LLM 호출 한도에 닿았다. 승인을 기다리는 요청 건이 있으면 `handoff` 로 나간다([SOP 승인 요청 「턴 번호와 한도」](../CLE-SOP/CLE-SOP-APPROVAL.md#턴-번호와-한도)). 다만 처리 넘김 · 모두 끝남 · 대화 끝 · 범위 밖 문의가 이미 정해진 턴은 한도에 닿아도 정해진 포트로 나간다([응답 작성에서 LLM 호출 한도에 닿은 턴](../CLE-SOP/CLE-SOP-TURN-RESIL.md#응답-작성에서-llm-호출-한도에-닿은-턴)) |
| `out_of_scope` | 출력 | 시스템 | 범위 밖 문의가 이어졌다. `outOfScopePort` 를 켠 노드에만 있다([범위 밖 문의](../CLE-SOP/CLE-SOP-TURN-CASE.md#범위-밖-문의)) |
| `error` | 출력 | 에러 | 설정 확인 실패, LLM 장애, 분류되지 않은 예외 |

- `out_of_scope` 를 뺀 출력 포트 다섯 개는 늘 보인다. `out_of_scope` 는 `outOfScopePort` 를 켜면 `max_turns` 와 `error` 사이에 생기고 끄면 사라진다. 조건 포트와 도구 포트는 없다.
- 시스템 포트는 파란색, `error` 는 빨간색으로 그린다. 색과 예약어 규칙은 [노드 출력 포트와 흐름](../CLE-NODE/CLE-NODE-OUTPUT-FLOW.md)을 따른다. `handoff` 는 이 노드와 함께 예약어에 들어갔다.
- 연결하지 않은 출력 포트로 나가면 그 경로는 끝난다. `out_of_scope` 만 예외로 연결선이 없으면 이 포트로 나가지 않는다([근거](CLE-NODE-SOP-CARRY.md#연결하지-않은-out_of_scope-포트는-끈-것으로-본다)). 처리 넘김을 받을 경로가 없으면 고객 응대가 끊기므로 사용 안내에서 `handoff` 연결을 권한다.

## 캔버스 요약

| 형식 | 예시 |
| --- | --- |
| `{절차집 이름} · {판단용 모델}` | `Cafe24 CS 표준 · gpt-4o-mini` |

- 노드 메타데이터의 `summaryTemplate` 로 만든다([AI 노드 공통 — 캔버스 요약](CLE-NODE-AI-COMMON-OUTPUT.md#캔버스-요약)).
- `procedureBookName` 이 없으면 절차집 ID 를 보이고 경고 색으로 그린다. 절차집이 비어 있으면 요약 대신 미설정 경고가 보인다.
- 모델 ID 가 표현식이면 표현식 원문을 줄여 보인다.

## 구현 위치

- `codebase/backend/src/nodes/ai/sop-agent/sop-agent.schema.ts` 설정 스키마, 노드 경고 `sop_agent:no-procedure-book`, 출력 포트, 캔버스 요약
- `codebase/packages/graph-warning-rules/` 의 `sop_agent:out-of-scope-not-connected`
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-graph-warnings.ts` 백엔드 전용 그래프 경고 판정. 평가기 · 등록부 · 판정용 값 조회는 [그래프 경고 규칙 「구현 위치」](../CLE-WF/CLE-WF-WARN.md#구현-위치)에 있다
- `codebase/backend/src/modules/integrations/sop-agent-config-check.ts` 저장 검증(설정 모양, 새로 넣거나 바꾼 연결의 서비스 유형 · 기준 URL)
- `codebase/backend/src/modules/integrations/node-integration-refs.ts` 통합 참조 목록, `codebase/frontend/src/lib/integrations/node-integration-refs.ts` 프런트 사본
- `codebase/backend/src/modules/integrations/node-integration-ref-check.ts` 절차집 참조 판정. 절차집 조회 위치는 [통합 참조 「구현 위치」](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#구현-위치)에 있다
- `codebase/backend/src/modules/sop/sop-connections.ts` 연결 키
- 설정 화면은 수작업 폼 트랙이고 경로는 [트랙 배정 현황](../CLE-WF/CLE-WF-NODEPANEL-AUTOFORM.md#트랙-배정-현황)이 모은다. 절차집 목록은 `codebase/frontend/src/lib/api/procedure-books.ts` 로 읽는다
- `codebase/frontend/src/lib/i18n/backend-labels.ts` 필드 라벨, 노드 경고 문구, 그래프 경고의 한국어 문구(`GRAPH_WARNING_KO`)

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
- 연결 검사는 통합 참조의 저장 검사 뒤에 한다. 연결 검사의 거절 문구에는 그 통합의 서비스 유형이 키와 다르거나 기준 URL 이 없다는 사실이 드러난다. 순서를 바꾸면 남의 개인 통합 ID 를 넣어 보고 그 통합의 서비스 유형을 알아낼 수 있다.

### 회원 ID 출처가 맞지 않아도 경고만 한다

결정일: 2026-12-04

같은 워크플로우의 대상 웹채팅 트리거 가운데 하나라도 `memberSource` 가 없거나 노드의 Cafe24 연결과 다르면 그래프 경고(`warning`)만 낸다. 저장과 실행은 막지 않는다.

- 연결이 달라도 같은 쇼핑몰일 수 있다. 통합 ID 만으로는 쇼핑몰이 다르다고 단정할 수 없다.
- 실행기가 호출마다 principal 의 쇼핑몰 ID 를 노드 연결의 쇼핑몰 ID 와 견준다. Cafe24 바인딩의 고객 도구를 막는 자리는 그 대조 하나로 충분하다([회원 ID 출처 확인](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#회원-id-출처-확인)). [워크플로우 바인딩](../CLE-SOP/CLE-SOP-TOOL-SERVICE-WF.md#회원-id-출처를-대조하지-않는다)은 이 대조를 하지 않는다.
- 대상 트리거는 고객 식별 모드가 `off` 가 아닌 트리거로 좁힌다. 모드가 `off` 면 principal 이 생기지 않아 실행기의 출처 대조도 일어나지 않는다.
- 기각: 저장을 막는 안. 위 첫째 이유로 같은 쇼핑몰을 가리키는 설정까지 막힌다.

### Cafe24 소유자 도구는 회원 ID 출처 대조를 조건으로 연다

결정일: 2026-12-04

2026-12-03 에는 Cafe24 · MakeShop 연결을 소유자 확인이 필요 없는 도구에만 쓰게 했다. Cafe24 호스팅 쇼핑몰은 상점주가 서버 코드를 돌릴 수 없어 고객 식별 서명을 만들지 못한다고 봤기 때문이다.

2026-12-04 사용자 결정으로 첫 적용 대상을 Cafe24 쇼핑몰로 되돌렸다([첫 적용 대상](../CLE-SOP/CLE-SOP.md#첫-적용-대상은-cafe24-쇼핑몰-cs-다)). 쇼핑몰에 설치된 서드파티 Cafe24 앱의 서버가 회원 ID 에 서명한다. 그래서 Cafe24 연결에 소유자 확인과 쓰기 계약을 연다. 출처 대조는 [1단계 연결의 제약](#1단계-연결의-제약)에 있다.

- 기각: 출처 대조 없이 Cafe24 소유자 도구를 여는 안. 서명한 회원 ID 는 그 회원이 가입한 쇼핑몰 안에서만 뜻이 있다. 출처를 보지 않으면 다른 쇼핑몰 회원의 서명으로 이 쇼핑몰에서 같은 ID 를 쓰는 회원의 주문이 열린다.
- 기각: MakeShop 소유자 도구도 함께 여는 안. MakeShop 에는 서버가 검증할 수 있는 회원 확인 경로가 없다([쓸 수 없는 조합](../CLE-SOP/CLE-SOP-TOOL-OWNER.md#쓸-수-없는-조합)). MakeShop 클라이언트는 쓰기 요청도 429 응답에 다시 보낸다([다시 보내기](../CLE-NODE-INT/CLE-NODE-INT-COMMON-OPS.md#다시-보내기)).

### 필수 필드는 저장이 아니라 실행 전에 본다

결정일: 2026-12-10

저장은 빈 `procedureBookId` · `llmConfigId` 를 받는다. 비어 있는 값을 막거나 채우는 자리는 [저장 검증](#저장-검증)에 있다.

- 팔레트에서 끌어 놓은 노드는 설정이 비어 있다. 노드 생성 API 는 `{}` 를 받는다.
- 다른 워크스페이스로 가져오거나 버전을 복원하면 절차집 · 연결 참조를 비운다([통합 참조](../CLE-PLAT/CLE-PLAT-DATA-INTREF.md#통합-참조)). 저장이 빈 값을 거부하면 노드 추가 · 가져오기 · 버전 복원이 모두 실패한다.
- 기각: 저장할 때 빈 필수 필드를 `400 VALIDATION_ERROR` 로 거부하는 안. 승인본 v2 의 「설정 검증」이 이렇게 적었다. 위 세 경로가 막혀서 받지 않는다.
- `llmConfigId` 가 비어 있고 워크스페이스 기본 모델 설정도 없으면 그 턴의 첫 LLM 호출이 모델 설정을 읽지 못한다. 노드는 재시도할 수 없는 `LLM_CALL_FAILED`(`details.llmErrorClass` 는 `auth`)로 실패하고 고정 안내를 남긴다([실행 — 에러 코드](CLE-NODE-SOP-EXEC.md#에러-코드)).

### 절차집을 고를 때 빈 연결 칸만 채운다

결정일: 2026-12-10

절차집을 고르거나 바꿀 때 채우는 것은 비어 있는 연결 칸뿐이다. 이미 고른 연결은 지우거나 덮어쓰지 않는다([설정 화면](#설정-화면)).

- 이미 고른 연결을 덮으면 노드가 부르는 쇼핑몰이나 자격 증명이 사용자 모르게 바뀔 수 있다.
- 기각: 절차집을 바꿀 때마다 연결을 새로 채우는 안. 사용자가 고른 연결을 덮는다.

저장된 절차집이 목록에 없으면 선택 칸에 저장해 둔 이름과 「(찾을 수 없음)」을 보인다. 저장해 둔 이름이 없으면 ID 앞 8자를 보인다.

- 빈 선택으로 보이면 사용자는 설정이 사라진 줄 알고 원인을 알 수 없다. 이름과 「(찾을 수 없음)」이 보이면 고른 절차집이 지워졌거나 볼 수 없다는 것을 알 수 있다.
- 기각: 저장된 절차집이 목록에 없을 때 빈 선택으로 보이는 안. 위 이유로 받지 않는다.

### 권한 부족 경고만 연결 칸 아래에 보인다

결정일: 2026-12-10

백엔드 전용 그래프 경고 네 종 가운데 설정 패널에 보이는 것은 권한 부족 경고(`sop_agent:connection-permission`) 하나다([설정 화면](#설정-화면)).

- 권한 부족은 서버가 연결의 자격 증명을 읽어야 알 수 있다. 패널은 이것을 스스로 판정할 수 없다. 고칠 곳은 그 서비스의 연결 칸이다. 그래서 `params.service` 의 연결 칸 아래에 보인다.
- 나머지 세 경고는 고칠 곳이 연결 칸 하나로 정해지지 않는다. 회원 ID 출처 불일치는 웹채팅 트리거를 고쳐야 풀린다. 그래서 캔버스 노드 배지에만 보인다.
- 경고는 판정한 연결을 기준으로 한다. 패널에서 그 칸을 다른 통합으로 바꾸면 `변경 저장` 전이어도 경고를 숨긴다. 새 연결의 판정은 워크플로우를 저장해야 알 수 있다.
- 받는 때와 숨기는 때의 정본은 [그래프 경고 규칙 「편집기는 백엔드 전용 경고를 따로 두고 설정을 바꾼 노드의 경고만 숨긴다」](../CLE-WF/CLE-WF-WARN.md#편집기는-백엔드-전용-경고를-따로-두고-설정을-바꾼-노드의-경고만-숨긴다) 다.
- 기각: 네 경고를 패널 위쪽에 모두 모아 보이는 안. 고칠 곳이 이 패널이 아닌 경고까지 패널에 쌓인다.
- 기각: `변경 저장` 을 누른 뒤에야 숨기는 안. 칸을 바꾼 뒤에도 옛 연결의 경고가 남아서 새 연결에 권한이 모자란 것처럼 보인다.
- 2026-12-26: 새로 더한 지식 저장소 · 워크플로우 경고도 배지에만 보인다. 고칠 곳의 칸이 비었거나 「(찾을 수 없음)」으로 보여 같은 말을 한 번 더 적게 된다. 입력 대기와 파라미터 경고는 고른 워크플로우나 절차집을 고쳐야 풀린다.

