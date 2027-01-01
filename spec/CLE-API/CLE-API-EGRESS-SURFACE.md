---
id: "CLE-API-EGRESS-SURFACE"
title: "응답 자격 증명 마스킹 — 실행 표면"
type: "convention"
version: 20
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-API-EGRESS"
ancestors: ["CLE-VISION", "CLE-API", "CLE-API-EGRESS"]
area: "CLE-API"
content_hash: "8a568adc7fe7a77b40559cbc44793ceae24eb8f5e35d62b1e30f0b733eab485e"
read_as: "approved_fallback"
task: "CLE-T-XZ601P"
source_paths: []
mirror_sha256: "3b406c4362b881a1f49c05e7ff6855451c38b548de9c31036360c0ca410f2bd3"
etag: "sha256-6445a978a8f800b70f4b77ade67c219098144352e6ba93d81391e3186d2601c1"
---
## 개요

이 문서는 [응답 자격 증명 마스킹](CLE-API-EGRESS.md) 의 하위 문서로 실행·노드 데이터가 나가는 표면마다 무엇을 어떻게 가리는지 이름으로 열거해 정한다. §N 은 옛 스펙 절 번호이고 「규칙 N」 · §1 · §2 는 부모에, 나머지 절은 부모의 [하위 문서](CLE-API-EGRESS.md#하위-문서) 가 가리키는 문서에 있다.

하위 문서: [응답 자격 증명 마스킹 — 노드 출력과 설정](CLE-API-EGRESS-NODEOUTPUT.md) (§3.8 · §3.9 와 그 Rationale).

## 3.1 대화 스레드 (`conversationThread`)

EIA 단발 상태 조회(`GET /api/external/executions/:id`)와 SSE `waiting_for_input` 은 대화 스레드를 싣는다. 노드 핸들러는 대화 기록 항목 텍스트에 민감 정보(API 키, Bearer 토큰, Authorization 헤더 등)를 남기지 않는다는 불변식이 있고 이 불변식을 런타임에 강제한다.

- REST 와 SSE 가 **같은 헬퍼 `redactThreadForPublic`** 를 거쳐 두 경로가 같게 가려진다.
- 자유 텍스트 `turns[].text`, `runningSummary` 는 `redactSecrets`(값 패턴)로 가린다.
- 구조화 필드 `turns[].data`, `presentations[].payload` 는 `deepRedactSecrets`(문자열 leaf 값 패턴과 자격 증명 키 이름)로 가린다.
- `turns[].toolCalls[].arguments`(원문 JSON 문자열)는 `redactSecretsInJsonString` 으로 **JSON 을 깨지 않고** 가린다.
- 외부 수신자에게는 `ai_tool` 항목과 남은 항목의 `toolCalls` 를 싣지 않는다(§3.13).
- 내부 소비처(LLM 주입, park 스냅샷, Background 본문)는 원문을 유지한다(§1.1).

## 3.2 AI 응답 이벤트 `execution.ai_message`

같은 AI 턴 텍스트가 `message`·`messages[]`·`presentations[]` 로도 나가고 SSE·EIA 알림 웹훅·채팅 채널(Telegram 등 능동 발송)로 흘러간다.

- 두 발행 지점(`ai-turn-orchestrator` 의 입력 대기 분기와 종결 분기)에서 `redactSecrets`(`message`)와 `deepRedactSecrets`(`messages`, `presentations`)로 가린다.
- `messages[].toolCalls[].arguments`(중첩 JSON 문자열)도 `deepRedactSecrets` 의 JSON 안전 leaf 처리로 깨지지 않게 가린다.
- 이 마스킹은 발행 지점에 걸려 **내부 WebSocket(에디터)과 채팅 채널 능동 발송에도 적용된다.** 이 trade-off 를 받아들인 이유는 부모 Rationale [「내부 WebSocket 과 채팅 채널도 가리는 이유」](CLE-API-EGRESS.md#내부-websocket-과-채팅-채널도-가리는-이유) 에 있다.

## 3.3 입력 대기 `nodeOutput.conversationConfig` 와 종결 `result`·`error`

입력 대기 발행과 EIA 단발 상태 조회는 `nodeOutput.conversationConfig.{message,messages,presentations}` 로 위 §3.1·§3.2 와 **같은 AI 텍스트**를 싣는다. 이 표면이 마스킹을 우회하지 않도록 한다.

- `ai-turn-orchestrator` 의 두 입력 대기 발행은 `conversationConfig` 를 `deepRedactSecrets` 로 가린다(에디터 전용 `turnDebug.llmCalls` 는 건드리지 않는다).
- [SOP 에이전트 노드](../CLE-NODE-AI/CLE-NODE-SOP.md)의 입력 대기 발행도 `conversationConfig` 를 같은 `deepRedactSecrets` 로 가린다. 확인 카드와 선택지는 `nodeOutput.conversationConfig.pendingConfirmations` · `nodeOutput.conversationConfig.pendingChoices` 에 실려 함께 가려진다. EIA 단발 상태 조회 응답에서는 `context.nodeOutput` 아래에 같은 경로로 실리고 SSE · 알림 웹훅 `waiting_for_input` 에서도 `nodeOutput` 안에 있다. §3.8 허용 목록은 `nodeOutput` 최상위 키만 보므로 두 필드는 `conversationConfig` 키로 지난다. 새 허용 키는 없다.
- EIA 단발 상태 조회는 세 출구(입력 대기 `nodeOutput`, 종결 `result`(COMPLETED), 종결 `error`(FAILED)) **모두**에 필드 제거와 값 마스킹을 함께 건다. `stripExternalOnlyFields` 로 디버그 전용 필드를 깊이와 무관하게 빼고 `deepRedactSecrets` 로 자격 증명 모양 값·키를 바꾼다. 종결 `error`(FAILED)는 에러 표면이라 `deepRedactErrorSecrets` 를 써서 DB 연결 문자열도 가린다(부모 §1.3, 2026-11-28).
- REST 는 `sanitizePayloadForWs` 를 거치지 않는 경로라 둘 다 필요하다. WebSocket fanout 과 같은 필드 목록·같은 깊이 정책을 쓰는 공용 유틸을 쓴다(값 마스킹만 걸려 `llmCalls` 가 세 출구로 새던 경위는 [재제출 거부와 마스커 좌표계 문서](CLE-API-EGRESS-PIPELINE.md#llmcalls-를-strip-only-로-정한-이유) 의 2026-08-14 갱신).

## 3.4 종결 이벤트 `execution.failed` 의 `error`

`execution.failed` 의 `error.message`·`error.details` 는 DB `Execution.error` 원문에서 온다. §3.3 의 종결 `error`(FAILED)와 **다른 컬럼**이다. 그쪽은 EIA 단발 상태 조회가 `Execution.outputData` 로 조립하는 값이다(이름이 같아 혼동하기 쉽다).

- 이 payload 는 내부 WebSocket 뿐 아니라 SSE 와 EIA 알림 웹훅으로 **외부 제3자**에게 나간다. 키 이름 기반 `sanitizePayloadForWs` 와 `llmCalls` 만 지우는 `stripExternalOnlyFields` 로는 자유 텍스트 안의 토큰을 못 잡아 이 필드에는 값 패턴 방어가 없었다.
- `terminal-error-payload.ts` 의 `toTerminalErrorPayload` 가 발행 관문에서 `message`·`details` 를 가린다(2026-08-16). 2026-11-28 부터 에러 표면 전용 `deepRedactErrorSecrets` 를 써서 DB 연결 문자열도 가린다(부모 §1.3). 종결 발행 4곳과 채팅 채널 재정규화 1곳이 **모두 이 함수를 거치므로**(DB 쓰기 경로는 0) 새 발행 경로가 생겨도 마스킹이 빠지지 않는다.
- `code`·`nodeId` 는 대상이 아니다. enum 문자열과 uuid 라 값 공간이 닫혀 있다.
- **`execution.cancelled` 의 `error` 는 이 마스킹 대상이 아니다.** 시스템 취소 경로는 `{code, message}` 를 손으로 조립하고 `toTerminalErrorPayload` 를 거치지 않는다. 지금은 모두 정적 상수 문자열이라 샐 위험이 없지만 구조적 보장은 아니다. [EIA 알림 웹훅](../CLE-IX/CLE-EIA-NOTIFY.md) 의 종결 이벤트 필드 집합 표가 두 이벤트의 `error` 를 한 행에 묶으므로 이 비대칭을 여기 적는다.
- DB 는 원문을 보존한다(§1.1).

## 3.5 내부 읽기 경로

결정일: 2026-08-16

같은 `Execution.error` 를 내부 표면은 원문으로 보여 주던 비대칭을 없앴다. 형태는 바꾸지 않고 값만 가린다.

- `error` 는 `redact-stored-error.ts` 의 `redactStoredErrorForResponse`(`deepRedactErrorSecrets` 위임, 형태 보존, DB 연결 문자열도 가린다. 부모 §1.3)가, `outputData` 는 `redactStoredDataForResponse` 가 맡는다. `inputData` 도 대상이다(2026-08-20, §4).
- 걸리는 표면은 다음 **여섯**이다. 소스 정본은 `ExecutionsService.toResponseExecution` 의 표다.
  1. `findById`
  2. `getChain`(`GET /executions/:id/chain`)
  3. `stop`
  4. `findByWorkflow`(목록)
  5. `findById` 의 `nodeExecutions[]`
  6. `BackgroundRunsService.toNodeExecutionDto`(Background 본문 노드, [Background 노드](../CLE-NODE-LOGIC/CLE-NODE-BACKGROUND.md))
- `POST /executions/:id/re-run` 과 WebSocket `execution.snapshot` 은 `findById` 를 다시 쓰므로 함께 덮인다.
- SOP 절차 추적 · 보강함 · 시나리오 결과 · 승인 요청 조회도 내부 읽기 경로지만 `toResponseExecution` 을 지나지 않아 위 여섯에 들지 않는다(§3.12).
- **`nodeExecutions[].error` 도 함께 가린다.** 실행 데이터 문서가 `Execution.error` 를 "최초 failed 노드 실행의 에러 정보를 복사" 로 정의하므로([실행 데이터와 흐름](../CLE-EXEC/CLE-EXEC-DATA.md)), 최상위만 가리면 같은 문자열이 같은 응답 안에 원문으로 남아 방어가 통째로 우회된다.
- **형태는 바꾸지 않는다.** `toTerminalErrorPayload`(종결 wire 형태로 정규화)를 다시 쓰지 않는다. 내부 응답 계약(`Record<string, unknown> | null`)은 그대로 두고 값만 가린다.
- **HTTP 에러 응답 봉투와 다른 층이다.** [에러 응답과 클라이언트 처리](CLE-API-ERROR.md) 의 `message` 비노출 원칙은 요청 실패 응답의 메시지 구성 규칙이다. 여기는 도메인 데이터(`Execution.error` 컬럼 값)의 나가는 시점 마스킹이고 자격 증명 패턴만 겨냥한다. 같은 CWE-209 동기를 공유하지만 강도와 대상이 다르므로 한쪽을 근거로 다른 쪽을 판정하지 않는다.

## 3.6 실행·노드 이벤트 발행의 자유 텍스트

결정일: 2026-08-16

§3.4 와 **또 다른 층**이다. 노드 수준 이벤트(`execution.node.*`) payload 와 `ai_message` 같은 비종결 실행 이벤트의 자유 텍스트다.

- **왜 샜나**: `sanitizePayloadForWs` 는 키 이름 기반이라 문자열 값을 그대로 넘기고 `stripExternalOnlyFields` 는 `llmCalls` 필드 제거 전용이다. 종결 이벤트만 `toTerminalErrorPayload` 가 막고 있었다. 수정하지 않은 상태의 프로브로 `error: 'Authorization: Bearer eyJ…'` 가 fanout 이벤트 봉투까지 원문으로 가는 것을 실증했다.
- **처방**: `WebsocketService` 의 두 발행(`emitExecutionEvent`, `emitNodeEvent`)이 함께 쓰는 관문에서 가린다. `executionEventSubject.next` 호출부가 정확히 둘이라 한 곳만 고치면 자매가 갈린다. 두 경로가 같은 문을 지나게 했다. 대상은 필드 이름과 무관하게 **payload 전체**다. 대표 예시는 `error`(node.failed·completed), `output`·`input`(node.completed), `message`(ai_message)다.
- **노드 이벤트의 `error` 는 에러 표면이다**(2027-01-01). `emitNodeEvent` 가 `error` 에만 `deepRedactErrorSecrets` 를 먼저 걸어 DB 연결 문자열도 가린다(부모 §1.3). 실행 REST 의 `nodeExecutions[].error`(§3.5)와 같은 마스커다. `input` · `output` 을 비롯한 다른 필드에는 걸지 않는다.
- **내부 WebSocket wire 와 외부 fanout 양쪽**에 건다(§2.1).
- **예외는 `llmCalls` 하나다.** 에디터 전용 원문 디버그 탈출구라 wire 에서는 원문을 유지한다(`WIRE_PRESERVED_FIELDS`). fanout 에서는 필드째 빠지므로 외부 노출은 늘지 않는다(§5).
- 앞선 키 이름 마스킹의 키 마커 `[REDACTED]` 는 덮이지 않는다. 값 마스커가 마스킹 마커에 대해 멱등하다(헤더 값 검증 에러의 예외는 규칙 5).
- WebSocket 마스커의 깊이 상한 `MAX_SANITIZE_DEPTH` 는 REST 값 마스커의 상한과 별개 불변식이다(§7).
- **도달 범위도 열거다.** `execution.node.*` 는 SSE 구독자에게 간다(`SseAdapter` 는 이벤트 종류를 거르지 않는다). `execution.node.completed` 만 채팅 채널이 추가로 구독한다. **EIA 알림 웹훅은 `FANOUT_EVENTS` 허용 목록 밖이라 받지 않는다.**
- **부작용(수용)**: 워크플로우가 정당하게 자격 증명을 다루면 그 값이 발행·읽기 표면에서 `***` 로 보인다. §3.2 와 같은 판단이며 외부 EIA 단발 상태 조회는 이미 같은 마스킹을 걸고 있었다(내부에만 없었다). 참여자와 관찰자를 나눠 가리는 방식은 실제 요구가 관측되면 검토한다.
- **설정 에코와도 충돌하지 않는다.** [노드 출력 규약 — 설정 에코 「Principle 7. 설정 에코 원칙」](../CLE-NODE/CLE-NODE-OUTPUT-ECHO.md#principle-7-설정-에코-원칙) 이 설정 에코의 자격 증명 echo 를 이미 금지하므로 이 마스킹은 그 규칙의 나가는 시점 backstop 이다. 자격 증명이 아닌 설정은 바뀌지 않는다(외부 수신자에게 보내지 않는 AI 노드의 `config` 는 [§3.13](#313-외부로-나가는-ai-노드의-설정과-시스템-메시지) 이 정한다). 설정 에코에 자격 증명 패턴이 박혀 있으면 원본 그대로 echo 하는 계약보다 값 마스킹이 우선한다.

## 3.7 워크플로우 AI 어시스턴트 도구

결정일: 2026-08-23

워크플로우 AI 어시스턴트의 LLM 도구(`explore-tools.service.ts`)는 실행의 `inputData`·`outputData`·`error` 세 필드를 내보낸다. 원래는 `maskSensitiveFields`(키 이름 기반)만 걸어 자유 텍스트 안의 자격 증명이 통과했다.

- 값 패턴 마스킹(`deepRedactSecrets`)을 겹쳐 닫았다. **유출 차단을 우선했다.** 식별 힌트(`****9876` 의 끝 네 글자)는 잃지만 자유 텍스트 안의 자격 증명을 막는다. 키 이름은 응답에 그대로 남으므로 어떤 키가 가려졌는지는 여전히 읽을 수 있다.
- `maskSensitiveFields` 자체의 형식은 바뀌지 않는다. 겹치는 것은 그 도구의 로컬 합성이다. 형식 기준은 [워크플로우 AI 어시스턴트 도구](../CLE-WF/CLE-WF-ASSIST-TOOLS.md) 다.
- 이 합성으로 `CREDENTIAL_KEY_PATTERN` 이 그 표면에도 적용돼 `token` 접두 계열이 함께 닫혔다.

## 3.8 외부 `nodeOutput` 의 fail-closed 허용 목록

외부로 나가는 `nodeOutput` 과 `execution.node.completed` · `.failed` 의 `output` 은 최상위 키를 fail-closed 허용 목록으로 좁힌다. 표면별 적용과 허용 키는 [응답 자격 증명 마스킹 — 노드 출력과 설정](CLE-API-EGRESS-NODEOUTPUT.md#38-외부-nodeoutput-의-fail-closed-허용-목록) 이 정한다.

## 3.9 노드 설정 에코 `config`

설정 에코 `config` 는 DB 에 원문으로 저장하고 나가는 자리에서만 가린다. 대가와 남는 표면은 [응답 자격 증명 마스킹 — 노드 출력과 설정](CLE-API-EGRESS-NODEOUTPUT.md#39-노드-설정-에코-config) 에 있다.

## 3.11 지식 저장소 · Background 채널 발행

결정일: 2026-11-06

`execution:` 밖의 두 구독 채널에도 내부 WebSocket wire 와 같은 값 마스킹을 건다(NERV Task `CLE-T-7ZYES5`).

| 구독 채널 | 발행 관문 | 이벤트 정의 |
|---|---|---|
| `kb:<documentId>` | `WebsocketService.emitKbEvent` | [WebSocket 이벤트와 명령](CLE-API-WS-EVENTS.md) 의 지식 저장소 문서 이벤트 절, [지식 저장소 데이터](../CLE-KB/CLE-KB-DATA.md) |
| `background:run:<id>` | `WebsocketService.emitBackgroundRunEvent` | [WebSocket 이벤트와 명령 — 채널별 부가 이벤트 「8. Background 본문 실행 이벤트」](CLE-API-WS-EVENTS-CHANNELS.md#8-background-본문-실행-이벤트-server--client) |

- **수신 인구**: 구독 인가가 역할을 보지 않아 뷰어도 받는다. `execution:<id>` 와 같다(§2.1).
- **처방**: 그래서 `execution:` wire 와 같은 `maskWireEnvelope` 를 건다. 값 패턴과 키 이름을 함께 본다. 키 이름 마스킹(`sanitizePayloadForWs`) 뒤에 건다.
- **지금 wire 값은 바뀌지 않는다.** 두 채널에 실리는 값은 발행처가 이미 정제한다. kb 의 `error` 는 [고정 문구](../CLE-KB/CLE-KB-EMBED-REPROC.md#실패-문구)다. background 의 `errorMessage` 는 `sanitizeErrorMessage` 를 거친다. 나머지는 숫자 · UUID · 시각과 상태 값(`completed`·`failed`)이다. 바뀌는 것은 발행처가 정제를 잊었을 때 관문이 막는다는 점이다(규칙 4).
- **fanout 이 없다.** 두 채널은 외부 fanout 으로 가지 않아 `stripExternalOnlyFields` 와 허용 목록은 걸지 않는다.
- **키 마커를 덮지 않는다.** 앞선 키 이름 마스킹이 남긴 `[REDACTED]` 는 그대로 남는다(규칙 5). 헤더 값 검증 에러의 예외도 §3.6 과 같다.
- **깊이 상한을 넘는 payload 는 `[REDACTED_DEPTH]` 가 아니라 값 마커 `***` 로 끝난다.** 값 마스커(`deepRedactSecretsPreserving`, 상한 `MAX_REDACT_DEPTH`, `depth >= N`, 이벤트 봉투 최상위부터 센다)가 키 마스커(`sanitizePayloadForWs`, 상한 `MAX_SANITIZE_DEPTH`, `depth > N`, payload 최상위부터 센다)보다 얕은 곳에서 하위 트리를 자르기 때문이다(§7.1). 마커를 덮는 것(규칙 5)이 아니고 원문은 어느 쪽이든 나가지 않는다. §3.6 과 같은 동작이다. 지금 두 채널의 payload 는 한 겹이라 이 상한에 닿지 않는다.
- **대상 밖 두 채널**: `notifications:<userId>` 는 본인만 받아 수신 인구가 다르다. `workflow:<id>` 는 구독 인가만 있고 서버 발행처가 없다.

## 3.12 SOP 절차 추적

결정일: 2026-12-04

[SOP 에이전트](../CLE-SOP/CLE-SOP.md) 노드가 턴마다 남기는 절차 추적 이벤트([추적 이벤트](../CLE-SOP/CLE-SOP-EVAL-TRACE.md))가 나가는 표면이다. 이벤트 `data` 에는 고객 메시지, 받은 값, 도구 인자, 고객에게 보낸 응답이 들어 있다. [시나리오 테스트](../CLE-SOP/CLE-SOP-SCENARIO.md) 결과의 `turns` 와 [승인 요청](../CLE-SOP/CLE-SOP-APPROVAL-DATA.md)의 `action` 사본에도 같은 종류의 값이 들어 있어 이 절이 함께 다룬다. 구현 위치는 각 문서에 있다([보강함](../CLE-SOP/CLE-SOP-INBOX.md#구현-위치) 포함).

| 표면 | 관문 | 마스킹 |
|---|---|---|
| `GET /api/executions/:executionId/sop-trace` 응답 | `SopTraceService.list` | `items[].data` 에 [이름으로 가리는 값](../CLE-SOP/CLE-SOP-EVAL-TRACE-STORE.md#이름으로-가리는-값)의 규칙과 `deepRedactSecrets` |
| WebSocket `execution.sop_trace` | `WebsocketService.emitSopTraceEvent` | `sanitizePayloadForWs` 뒤 `maskWireEnvelope`. `execution:` wire(§3.6)와 같다 |
| `GET /api/procedure-books/:id/inbox` 응답 | `presentInboxGroup` | 고객 발화에 추적 조회와 같은 마스킹 |
| `GET /api/procedure-books/:id/scenario-results/:resultId` 응답 | `presentScenarioResult` | `turns` 에 추적 조회와 같은 마스킹 |
| `/api/procedure-books/:id/approval-requests` 의 목록과 결정 응답 | `redactSopApprovalAction` | `action` 에 추적 조회와 같은 마스킹 |

- **수신 인구**: 추적 조회 권한은 실행 상세 조회와 같고 발행 채널은 `execution:<id>` 다. 나머지 조회도 뷰어까지 읽는다. 모두 `GET /api/executions/:id` 와 같다(§2.1).
- **fanout 이 없다.** `execution.sop_trace` 는 SSE · EIA 알림 웹훅으로 나가지 않는다([WebSocket 이벤트와 명령](CLE-API-WS-EVENTS.md#7-외부-표면-매핑-external-interaction-api)). 그래서 `stripExternalOnlyFields` 와 §3.8 허용 목록은 걸지 않는다(§3.11 과 같다).
- **규칙 7 과의 관계**: 추적 이벤트에는 LLM 요청 · 응답 본문이 없다. 본문은 노드 출력 `meta.turnDebug[].llmCalls` 에 남고 규칙 7 과 §5 를 그대로 따른다. 추적의 값 마스킹은 `llmCalls` 를 건드리지 않는다. 그래서 같은 턴의 고객 메시지가 추적에서는 가려지고 에디터의 `llmCalls` 프롬프트에서는 원문으로 보일 수 있다.
- **DB `sop_trace_event` 에는 가린 값이 남는다.** 추적 이벤트 `data` 는 저장 전에 같은 규칙으로 가린다. 그래서 이 표면은 §1.1 egress-only 의 예외다([Rationale](#절차-추적은-저장-전에도-가린다)). `sop_scenario_result.turns` 와 `sop_approval_request.action` 도 같다.
- **시나리오 정의와 작성 실행의 제안은 가리지 않는다.** 시나리오 정의는 편집자가 적은 설정이고 [제안](../CLE-SOP/CLE-SOP-AUTHOR.md#제안의-글은-가리지-않는다)은 편집자 이상만 읽는 절차집 초안의 재료다.
- **관문은 이미 가린 값을 다시 가린다.** 값 패턴 마커는 그대로다. 필드의 키 이름이 자격 증명이라 가린 값(`***`)은 조회 응답에서는 그대로이고 WebSocket 발행에서는 `sanitizePayloadForWs` 가 `[REDACTED]` 로 바꾼다.

## 3.13 외부로 나가는 AI 노드의 설정과 시스템 메시지

결정일: 2027-01-01

작성자가 AI 노드에 적은 설정과 시스템 프롬프트는 외부 수신자에게 보내지 않는다. 외부로 나가는 값에서 다음 두 가지를 뺀다(NERV Task `CLE-T-1E6YFR`). 이 절의 AI 노드는 노드 카테고리가 AI 인 노드이고 SOP 에이전트도 들어간다.

| 빼는 것 | 찾는 기준 | 구현 |
|---|---|---|
| AI 노드 출력의 `config` | 노드 종류 | `narrowExternalNodeOutput` |
| 대화 기록의 시스템 메시지 | 값의 모양 | `stripExternalOnlyFields` |

- **외부 수신자**는 SSE(재전송 포함) · 채팅 채널 · EIA 알림 웹훅 · EIA 단발 상태 조회다. fanout 과 상태 조회가 같은 두 함수를 쓴다. 재전송 버퍼에도 두 가지를 뺀 값이 저장된다.
- **에디터와 저장 값은 대상이 아니다.** 내부 WebSocket, 실행 상세 REST, `NodeExecution.outputData` · `Execution.outputData`, 표현식이 읽는 값은 바뀌지 않는다.
- **외부 수신자에게는 동작 변경이다.** 알려진 소비처(웹채팅 위젯, 채팅 채널 렌더러, SDK)는 두 값을 읽지 않는다. 제3자 구독자는 확인 범위 밖이라 배포 안내에 적는다.

위 두 가지와 별도로 대화 스레드의 도구 항목도 같은 외부 수신자에게 싣지 않는다. `omitToolTurnsForExternal` 이 `ai_tool` 항목과 남은 항목의 `toolCalls` 를 뺀다. 대화 스레드에만 적용한다([근거](../CLE-IX/CLE-IX-THREAD-STORE.md#외부-사본에는-도구-항목을-싣지-않는다)).

### 노드 출력의 `config`

| 노드 | 외부 노드 출력의 `config` |
|---|---|
| 노드 카테고리가 `ai` 인 노드(AI 에이전트 · 텍스트 분류기 · 정보 추출기 · SOP 에이전트) | 키째 뺀다 |
| 그 밖의 노드 카테고리(폼 · 캐러셀 · 표 · 차트 · 템플릿이 든 `presentation` 포함) | 그대로 싣는다 |
| 노드 종류가 없거나 등록되지 않은 종류 | 키째 뺀다(fail-closed) |

- **적용 자리는 [§3.8 허용 목록](CLE-API-EGRESS-NODEOUTPUT.md#38-외부-nodeoutput-의-fail-closed-허용-목록)과 같다.** `narrowExternalNodeOutput` 은 허용 목록으로 키를 좁힌 뒤 위 표대로 `config` 를 뺀다.
- **노드 카테고리는 노드 종류로 등록 정보(`NodeComponentRegistry`)에서 찾는다.** 노드 이름을 나열하지 않는다. 카테고리가 `ai` 인 노드를 새로 등록하면 이 함수를 고치지 않아도 `config` 가 빠진다. 노드 행에 저장된 `category` 는 등록 정보와 다를 수 있어 쓰지 않는다.
- **노드 종류를 읽는 곳**은 표면마다 다르다. 입력 대기 이벤트는 `waitingNodeType`, 노드 이벤트는 `nodeType`, 상태 조회는 대기 중인 노드의 종류를 쓴다. 노드 출력을 싣는 새 발행 지점은 노드 종류를 함께 싣는다. 빠뜨리면 화면을 그리는 노드의 `config` 도 빠진다.
- 대화 화면은 `conversationConfig` 로 그린다. 진행률의 최대 턴 수도 `conversationConfig.maxTurns` 에 있다. AI 답변의 표시물(`presentations[]`)은 노드 출력의 `config` 와 다른 값이라 대상이 아니다.

### 대화 기록의 시스템 메시지

`result` 객체 바로 아래 `messages` 배열에서 `role` 이 `system` 인 항목만 뺀다. 나머지 항목의 내용과 순서, `result` 의 다른 키는 그대로다. 뺀 뒤 남는 항목이 없으면 빈 배열이다.

- **깊이와 상관없이 뺀다.** 노드 이벤트의 `input` · `output`, 입력 대기 `nodeOutput`, 상태 조회의 종결 `result` 와 `error` 가 모두 대상이다. AI 노드의 `output` 은 다음 노드의 입력이 되고 반복 · 병합 · 서브 워크플로우의 결과에도 들어간다. 이벤트에 실린 노드 종류는 그 이벤트를 낸 노드의 것이라 안에 든 값이 AI 노드에서 왔는지 알 수 없다. 그래서 모양으로 찾는다.
- **`messages` 라는 이름만으로는 빼지 않는다.** `result` 밖의 `messages` 배열은 그대로 싣는다. `conversationConfig.messages` 와 `execution.ai_message` 의 `messages` 는 발행할 때 이미 시스템 메시지를 뺀다.
- **대화 스레드의 롤링 요약(`conversationThread.runningSummary`)은 대상이 아니다.** 작성자가 쓴 글이 아니라 대화 턴을 줄인 글이다. 상태 조회와 입력 대기 이벤트가 대화 스레드를 싣는 [기존 결정](../CLE-IX/CLE-EIA-INBOUND-STATUS.md#상태-조회가-현재-대기-표면과-대화-스레드를-싣는다)을 따른다.
- **작성자가 만든 값도 모양이 같으면 시스템 항목이 빠진다.** 다른 모양으로 옮겨 담은 값은 대상이 아니다([Rationale](#ai-노드의-설정과-시스템-메시지를-외부에서-뺀-이유)).

## Rationale

### 내부 읽기 경로에도 마스킹을 건 이유

결정일: 2026-08-16

옛 서술은 이 틈을 REST 표면의 미결 비대칭으로 적었지만 WebSocket `execution.snapshot` 도 같은 원문을 싣고 있었다. 실제로 갈리는 축은 **종결 발행과 그 밖의 모든 읽기 경로**였다. "`ExecutionsService` 4경로" 라는 수도 실측하니 낡아 있었다(`toResponseExecution` 의 `...rest` 가 엔티티를 펼쳐 세 표면이 한 관문을 함께 쓰고 `nodeExecutions[]` 가 따로였다). 그래서 표면을 수가 아니라 이름으로 열거한다(§3.5).

### 워크플로우 AI 어시스턴트 도구: 유출 차단을 우선한 결정

결정일: 2026-08-23

처음에는 "값 패턴 마스킹을 단순 합성하면 안 된다" 고 적었다. `maskSensitiveFields` 는 자격 증명 키를 `****9876` 처럼 끝 네 글자 힌트를 남겨 어떤 키가 가려졌는지 알게 하는데 값 마스킹을 겹치면 그 힌트가 사라지기 때문이다. 결정은 유출 차단 우선이다. 잃는 것은 값의 끝 네 글자뿐이고 키 이름은 남는다.

### 지식 저장소 · Background 채널에도 값 마스킹을 건 이유

결정일: 2026-11-06

두 채널은 뷰어도 받는다. 수신 인구가 `execution:` 과 같아 규칙 2 에 따라 같은 마스킹을 건다(§3.11). 지금 새는 값은 없다. 발행처가 이미 정제하기 때문이다.

기각한 대안은 «걸지 않고 발행처 정제에 맡긴다» 이다. NERV Task `CLE-T-7ZYES5` 가 걸지 않을 경우 그 근거를 남기라고 열어 둔 선택지였다. 이 형태는 발행처마다 정제를 기억해야 한다. 규칙 4 가 피하려는 형태라 기각했다. payload 가 필드 몇 개라 비용은 작다.

### 절차 추적을 노드 실행 출력과 같은 기준으로 가리는 이유

결정일: 2026-12-04

추적 이벤트는 디버깅을 위해 고객 메시지와 도구 인자를 원문으로 싣는다. 받는 사람은 실행 상세와 같아 뷰어도 포함된다. 그래서 규칙 2 에 따라 노드 실행 출력과 같은 값 마스킹을 건다(§3.12). SOP 기록에만 거는 이름 규칙은 규칙 2 의 예외다(2026-12-27, §3.12).

- 기각: 추적에 값을 싣지 않고 id 만 남기는 안. 그때 무엇을 받고 보냈는지 볼 수 없어 [추적 이벤트](../CLE-SOP/CLE-SOP-EVAL-TRACE.md)가 값을 싣기로 한 이유가 사라진다.
- 기각: 절차 추적 탭을 편집 권한자에게만 보이는 안. 규칙 2 가 피하려는 역할 게이트이고 WebSocket 채널은 역할을 보지 않는다.

### 절차 추적은 저장 전에도 가린다

결정일: 2026-12-11

NERV Task `CLE-T-684HF0` 의 작업 경계 「이벤트에 비밀 값 · 자격 증명을 싣지 않는다」를 따른다. §1.1 의 예외다(§3.12).

- §1.1 이 저장 시점 마스킹을 기각한 근거는 LLM 에 다시 넣는 대화 스레드가 오탐으로 망가진다는 것이다. 추적은 대화를 이어 가는 컨텍스트에 넣지 않는다. 저장한 추적의 글은 조회 API 와 보강함이 쓴다. 제품 지표도 추적을 읽지만 집계만 낸다. 시나리오 결과는 대화에 다시 넣지 않고 기대와 견주는 일은 가리기 전 값으로 한다(2026-12-25).
- 대가: 보강함의 임베딩과 다시 분류는 가린 글을 모델에 넘긴다(2026-12-25). 오탐으로 가린 글은 원래 턴과 판정이 다를 수 있다. 고객 응답에 쓰지 않는 판정이라 받아들인다.
- 대가: DB 의 추적만으로는 가리기 전 값을 알 수 없다. 같은 턴의 원문은 노드 출력 `meta.turnDebug[].llmCalls` 에 남는다(§3.12 「규칙 7 과의 관계」).
- 대가: 키 이름으로 가린 값이 조회에는 `***`, WebSocket 에는 `[REDACTED]` 로 보인다(규칙 5 의 예외).
- 기각: 원문으로 저장하고 발행 · 조회 때만 가리는 안(§1.1 그대로). 추적은 턴마다 쌓이는 기록이라 자격 증명이 DB 에 오래 남는다. 위 작업 경계와도 맞지 않는다.

### AI 노드의 설정과 시스템 메시지를 외부에서 뺀 이유

결정일: 2027-01-01

허용 목록은 최상위 키만 보고 값 마스킹은 자격 증명 모양만 가린다. 그래서 작성자가 AI 노드에 적은 글은 두 장치로 걸러지지 않는다. 이 글은 외부 화면을 그리는 데 쓰이지 않고 외부 수신자에는 웹채팅처럼 고객의 브라우저도 있다. 2026-12-31 에 AI 노드도 [모든 필드를 에코](../CLE-NODE/CLE-NODE-OUTPUT-ECHO.md#ai-노드도-모든-출력에-모든-필드를-싣는다)하기로 하면서 외부로 내보낼 범위를 에코 규칙과 나눠 정해야 했다. 사용자가 AI 노드의 `config` 를 외부에서 빼기로 정했다. 대화 기록의 시스템 메시지에는 작성자가 쓴 같은 글이 들어가므로 함께 뺀다.

`config` 에서 기각한 대안은 다음과 같다.

- **전부 싣는 방식을 둔다.** 에코 필드가 늘 때마다 외부 계약이 함께 넓어진다.
- **AI 노드 `config` 에 필드별 허용 목록을 둔다.** 외부에서 읽는 필드가 없어서 남길 것이 없다.
- **모든 노드의 `config` 를 뺀다.** 채팅 채널 렌더러와 위젯은 폼 · 캐러셀 같은 노드의 `config` 를 읽어 화면을 그린다.
- **뺄 노드의 이름을 나열한다.** 새 AI 노드를 목록에 넣지 않으면 그 노드의 `config` 가 나간다.
- **에코 자체를 줄인다.** 에디터의 설정 탭과 다음 노드의 표현식이 읽는 값까지 줄어든다.

시스템 메시지에서 기각한 대안은 다음과 같다.

- **AI 노드 자신의 출력에서만 뺀다.** 같은 기록이 다음 노드의 입력과 실행 결과에 남는다.
- **노드 이벤트의 `input` 을 외부에서 모두 뺀다.** 시스템 메시지와 무관한 값까지 사라져 외부 계약이 필요한 것보다 크게 줄어든다.
- **이름이 `messages` 인 배열을 모두 본다.** AI 노드와 무관한 업무 데이터의 `messages` 까지 바뀐다.
- **`turnCount` 처럼 옆에 있는 키까지 함께 보고 좁힌다.** 지금 AI 노드의 출력에는 함께 있지만 이를 보장하는 규칙이 없다. 그 키가 없는 출력이 생기면 시스템 메시지가 다시 나간다.
- **AI 노드가 시스템 메시지를 출력에 담지 않는다.** 에디터와 실행 내역, 표현식이 읽는 값이 바뀐다.

모양으로 찾는 방식의 대가는 두 가지다.

- 작성자가 `result.messages` 모양의 값을 직접 만들면 그 값의 시스템 항목도 외부에서 빠진다. 내부 값은 그대로다.
- 작성자가 시스템 메시지를 다른 모양으로 옮겨 담은 값(변환 · 코드 노드의 결과, 표현식으로 꺼낸 문자열)은 빠지지 않는다. 작성자가 고른 출력이라 막지 않는다.

모르는 노드 종류에서 `config` 를 빼는 것은 §3.8 과 같은 fail-closed 기준이다.
