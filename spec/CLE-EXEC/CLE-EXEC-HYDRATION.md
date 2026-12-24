---
id: "CLE-EXEC-HYDRATION"
title: "실행 화면 복원 규약"
type: "convention"
version: 7
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-EXEC"
ancestors: ["CLE-VISION", "CLE-EXEC"]
area: "CLE-EXEC"
content_hash: "832bcde9aa020480806aa2490d828eae2d475e485b156dde0fb267a2c85bbdf2"
read_as: "approved"
task: null
source_paths: ["spec/conventions/data-hydration-surfaces.md"]
mirror_sha256: "9262973cde0b447e99483b4e40f943c3d797c32cdfc8e8534cc4c882b200f30c"
etag: "sha256-ef189a82ce47df16fc2e1430c2ce216a36b9b49a800831924b1f773924f98947"
---
> 구현 상태: 구현됨 · 원문: `spec/conventions/data-hydration-surfaces.md` · 용어: [용어 사전](../CLE-GLOSSARY.md)

## 개요

실행 화면 복원(hydration)은 저장되거나 전송된 노드 출력을 프런트 화면에 되살리는 동작이다. 같은 노드 출력 필드가 여러 화면에서 서로 다른 복원 함수를 거친다. 이 규약은 필드마다 어느 화면에서 어느 함수로 복원되는지를 매트릭스로 정하고 새 필드를 더할 때 모든 복원 함수를 함께 고치게 강제한다.

화면은 네 가지다.

| 화면 | 뜻 |
| --- | --- |
| 라이브(Live) | 실행 중 실시간 이벤트로 채우는 에디터 실행 결과 드로어 |
| 대기 맞추기(Waiting reconcile) | 입력 대기 실행을 페이지 진입이나 재구독 때 REST·스냅샷으로 다시 채우는 경우 |
| 완료 내역(Completed history) | 실행 내역 화면처럼 라이브 스레드 없이 저장된 노드 출력으로 채우는 경우 |
| Replay(v2) | 여러 노드를 가로지르는 대화 스레드 재구성 보기. 아직 없다 |

이 규약이 막으려는 회귀는 "실행 내역 화면에서 presentations 인라인 렌더가 사라지는" 종류다. 한 화면만 고치고 다른 화면을 빠뜨리는 실수를 스펙과 하네스 양쪽에서 막는다.

범위 밖:

- 노드 출력 다섯 필드의 뜻과 배치는 [노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md), AI 에이전트 노드 출력 필드는 [AI 에이전트 노드 출력과 디버그](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT.md) 가 정한다.
- 실시간 이벤트 정의는 [WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md) 이 정한다.
- 대화 기록의 1차 데이터 소스와 이벤트별 store 변환 규칙은 [대화 미리보기](CLE-EXEC-PREVIEW.md) 가 정한다. 이 문서는 그 규칙을 어느 함수가 맡는지 목록으로 정리한다.
- 엔진이 DB 에서 실행 컨텍스트를 되살리는 rehydration 은 이 문서와 다른 개념이다([실행 상태 머신과 대기·재개](CLE-EXEC-STATE.md)).

## 규칙

1. 노드 출력 필드를 새로 더하면 이 문서의 [출력 필드별 복원 매트릭스](#출력-필드별-복원-매트릭스) 에 행을 더한다. 백엔드가 그 필드를 싣는 위치와 프런트 복원 함수 N개를 모두 적는다.
2. 백엔드는 핸들러의 모든 종료 분기(single-turn `out`, 멀티턴 `user_ended`·`max_turns`·`condition`·`error`, 에러 출력)에 같은 필드를 함께 더한다. 재개 상태(`_resumeState`)에 누적이 필요하면 이어받는 패턴(`state.allFoo`)도 함께 더한다.
3. 프런트는 매트릭스가 가리키는 모든 복원 함수에 처리를 함께 더한다. 누락을 알리려면 exhaustive 패턴(TypeScript `assertNever`)을 쓰거나 필드 optional chaining 과 경고 로그를 쓴다.
4. 단위 테스트 `codebase/frontend/src/lib/conversation/__tests__/hydration-coverage.test.ts` 가 매트릭스 행과 코드 검색 결과를 자동으로 비교한다. 빠지면 실패한다.
5. 매트릭스가 가리키는 함수는 이 규약에 등록된 경로만 쓴다. 대화 기록 변환 함수의 등가성과 목록은 [대화 미리보기](CLE-EXEC-PREVIEW.md) 의 변환 함수 계약이 정한다.

## 출력 필드별 복원 매트릭스

### AI 에이전트 멀티턴·single-turn

| 필드 | 백엔드가 싣는 위치 | 프런트 복원 함수(필수 N개) |
| --- | --- | --- |
| `output.result.response` | single-turn `out`, 멀티턴 `user_ended`·`max_turns`·`condition`·`error` | (a) `messagesToConversationItems` (b) `parseHistoryMessages` (c) `applyExecutionSnapshot` 대기 분기 |
| `output.result.messages` | 모든 멀티턴 종료와 대기 틱 | (a)~(c)와 (d) `threadTurnsToConversationItems`(라이브 스레드 스냅샷의 대체 경로) |
| `output.result.turnCount`(와 `config.maxTurns`) | 위와 같다 | (a)~(c)에 더해 두 곳. `SummaryView`(`ConversationInspector`)의 라이브 턴 카운터는 분모 `M` 을 별도 prop `conversationConfig.maxTurns`(종료 노드 출력의 최상위 `config.maxTurns`)에서 읽는다. `ResultTimeline` 의 "Turn N/M" 은 구조화 출력(`{config, output}`)이면 `buildConvConfigFromStructured`(`apply-execution-snapshot.ts` 와 공유하는 헬퍼)로 최상위 `config.maxTurns` 와 `output.result.turnCount` 를 합쳐 분모 `M` 을 표시한다. 옛 형태만 `output.conversationConfig` 를 직접 읽는다. `maxTurns` 는 정적 설정 값이라 `output.result.*` 에 싣지 않는다([노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md) 원칙 1.1) |
| `output.result.presentations` | AI 에이전트 출력 규약의 presentations 싣기. single-turn `out`, 멀티턴 최종, 조건 경로(`buildMultiTurnFinalOutput`·`buildConditionOutput` 의 `metadata.allPresentations`) | (a) `parseHistoryMessages` 의 마지막 assistant 부착 (b) `threadTurnsToConversationItems` 의 턴 단위 presentations 부착 (c) `AssistantPresentationsBlock` 렌더 (d) `applyExecutionSnapshot` 의 대화 채우기 경로 |
| `output.interaction`(resumed · `render_form` 대기) | 멀티턴 `resumed` 일시 스냅샷(AI 메시지 턴 `message_received`, AI 폼 제출 턴 `form_submitted`, form·buttons 재개 틱), `ai_form_render` 대기. AI 경로의 형식과 저장 범위는 [AI 에이전트 노드 출력과 디버그](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT.md) 의 재개 절이 정한다. `render_form` 대기는 `{ type: 'ai_form_render', data: { toolCallId, formConfig }, receivedAt }` 을 싣고 형식은 [AI 에이전트 노드 출력 — 멀티턴](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-MULTI.md) 의 입력 대기 절이 정한다 | (a) `pauseForConversation` 의 대화 설정 부착 (b) WebSocket `handleAiMessage` (c) `buildConvConfigFromStructured`. `type` 이 `ai_form_render` 이면 `data` 의 `toolCallId` 와 `formConfig` 를 `waitingConversationConfig.pendingFormToolCall` 로 옮기고 대기 유형을 `ai_form_render` 로 둔다 |
| 최상위 `conversationConfig` 의 `pendingConfirmations`, `pendingChoices` | SOP 에이전트 노드의 대기 출력([SOP 에이전트 노드 — 확인 카드와 선택지 「확인 카드」](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#확인-카드)) | (a) `buildConvConfigFromStructured` → `pauseForConversation` (b) `applyExecutionSnapshot` 대기 분기. 화면에 띄운 대기와 같은 노드이면 [새 입력 대기](#같은-노드의-다음-입력-대기)일 때만 (a) 를 부른다 |
| `output.error`(멀티턴 에러 종료) | 멀티턴 `port: 'error'`. `buildMultiTurnFinalOutput` 의 `errorPayload` 경로(단일 출처 `codebase/backend/src/nodes/ai/ai-agent/ai-agent.handler.ts`). `details.retryable`·`retryAfterSec` 표준 필드는 [노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md) 의 LLM 계열 `details` 공통 필드가 정한다 | (a) `parseHistoryMessages` 가 `output.error` 가 있는 멀티턴 종료 노드의 스레드 끝에 `system_error` 항목 합성 (b) `threadTurnsToConversationItems` 의 `system_error` 출처 매핑 (c) `applyExecutionSnapshot` 의 종료 분기 (d) WebSocket `execution.node.failed`·에러가 있는 `node.completed` → `useExecutionStore` APPEND([대화 미리보기](CLE-EXEC-PREVIEW.md) 의 이벤트별 store 변환) |
| `meta.interactionType` | 모든 멀티턴 대기 | (a) `isConversationOutput` (b) `inferInteractionTypeFromNodeType` 대체 경로 (c) `applyExecutionSnapshot` 의 interactionType 분기 |
| `meta.presentationCalls`, `meta.presentationSchemaViolations` | AI 에이전트의 `render_*` 호출 기록 | 디버그 패널만(대화 미리보기의 도구 항목) |

### Presentation 노드 (Carousel·Table·Chart·Form·Template)

| 필드 | 백엔드가 싣는 위치 | 프런트 복원 |
| --- | --- | --- |
| `output.items`, `output.rows`, `output.data`, `output.rendered` | Presentation 핸들러의 대기·재개 출력 | `PresentationContent`(미리보기 탭) |
| `output.interaction`(`form_submitted`, `button_click`, `button_continue`) | 재개 틱 | `inferInteractionTypeFromData`(`conversation-utils.ts`)와 `submitForm`(`use-execution-interaction-commands.ts`)의 인라인 `addConversationMessage` 로 optimistic `presentation_user` 항목을 넣는다. 그 뒤 WebSocket 권위 스레드 스냅샷이 덮어쓴다 |

## 화면별 복원 함수

### 라이브 (실행 중 실시간 이벤트)

| 트리거 | 함수 |
| --- | --- |
| `execution.ai_message` 이벤트 | `handleAiMessage` → `messagesToConversationItems` |
| `execution.user_message` 이벤트 | 현재 구현은 `handleUserMessage`. store 반영 규칙(같은 발화의 말풍선이 있으면 `receivedAt` 만 찍고 없을 때만 `ai_user` 항목을 붙임)은 [대화 미리보기](CLE-EXEC-PREVIEW.md) 가 정한다 |
| `execution.waiting_for_input` 이벤트(`ai_conversation`, `ai_form_render`, `sop_confirmation`) | `handleWaitingForInput` → `threadTurnsToConversationItems` 와 `mergeOrphanToolItems`(스레드 스냅샷 우선) |
| `execution.tool_call_started`, `execution.tool_call_completed` 이벤트 | `upsertToolItem`, `updateToolItem` |

### 대기 맞추기 (페이지 진입·재구독)

| 트리거 | 함수 |
| --- | --- |
| REST `/executions/:id` 응답 | `applyExecutionSnapshot` 대기 분기 → `seedAiConversation` 과 `pauseForConversation`. 대화는 store 의 대화가 비어 있을 때만 채운다. 카드 · 선택지 · 폼은 [같은 노드의 다음 입력 대기](#같은-노드의-다음-입력-대기) 의 규칙으로 띄운다 |
| 에디터 REST 폴링 대체 경로의 `/executions/:id` 응답 | `applyExecutionSnapshot`(`refreshConversation: true`) 대기 분기 → `refreshAiConversation`. 카드 · 선택지 · 폼의 규칙은 REST 응답 행과 같다. 저장된 대화의 확정된 사용자·AI 메시지 수가 store 보다 많으면 store 의 대화를 바꾸고, 노드가 다시 입력을 기다리는 출력이면 AI 응답 대기 표시를 끈다. 같은 노드가 다음 턴을 처리하는 중인 응답도 이 함수에 닿는다. 이때 실행은 `running` 이고 그 노드 행의 출력은 `status: 'resumed'` · `meta.interactionType: 'ai_conversation'` 인 재개 스냅샷이다. 서버 조회의 대기 정규화(`reconcilePreParkWaitingStatus`)가 이 행의 상태를 `waiting_for_input` 으로 바꿔 보내고 프런트 `isNodeWaitingForInput` 도 같은 조건으로 이 행을 대기 행으로 본다. 그래서 store 가 같은 노드(`waitingNodeId`)의 AI 대화 대기(`ai_conversation` · `ai_form_render`)를 가리키면 `refreshAiConversation` 이 불린다. 대화는 같은 규칙으로 바꾸고 응답이 아직 오는 중이라 AI 응답 대기 표시는 그대로 둔다. 재개 스냅샷인지는 행 상태가 아니라 출력의 `status` 로 가린다(`isAiResumedWaitingEnvelope`). 근거는 [에디터 실행과 디버깅 — 실시간 수신·내역·Background](CLE-EXEC-RUN-SYNC.md#노드-결과-수집) 의 「입력 대기」 에 있다 |
| `execution.snapshot` 이벤트 | REST 응답 행과 같다 |

#### 같은 노드의 다음 입력 대기

AI 대화 대기(`ai_conversation` · `ai_form_render` · `sop_confirmation`)는 턴이 끝날 때마다 같은 노드에서 다시 온다. `execution.waiting_for_input` 이벤트를 받지 못한 화면은 위 표의 응답으로 다음 대기를 알게 된다. `applyExecutionSnapshot` 은 응답에 실린 대기가 화면에 띄운 대기보다 새것일 때만 확인 카드 · 선택지 · 폼을 바꾼다.

| 응답의 대기 | 새 입력 대기로 보는 조건 |
| --- | --- |
| 화면에 띄운 대기와 같은 노드 실행 행이다 | 저장된 턴 수(`output.result.turnCount`)가 화면에 띄운 대기의 턴 수보다 크다 |
| 다른 노드 실행 행이다(반복 안의 다음 회차 등) | 그 행이 더 늦게 시작했다(`startedAt`) |
| 재개 스냅샷이다(`status: 'resumed'`) | 새 입력 대기로 보지 않는다. 노드가 턴을 처리하는 중이고 저장된 카드는 이미 답한 것일 수 있다 |
| 견줄 값이 없다 | 새 입력 대기로 보지 않는다 |

- 새 입력 대기면 `execution.waiting_for_input` 이벤트를 받았을 때처럼 카드 · 선택지 · 폼을 처음 모습으로 그리고 AI 응답 대기 표시를 끈다.
- 같은 대기면 카드 · 선택지 · 폼을 바꾸지 않는다. 사용자가 고치던 값과 응답을 보내 내린 카드의 상태가 그대로 남는다.
- 화면에 띄운 대기의 턴 수는 대기를 띄울 때 store 에 적어 둔 값이다. `waitingConversationConfig.turnCount` 는 `execution.ai_message` 가 다음 대기보다 먼저 올리므로 견주는 데 쓰지 않는다.
- 이 규칙은 대화(`conversationMessages`)를 바꾸는 규칙에 영향을 주지 않는다. 대화는 위 표를 따른다.

### 완료 내역 (실행 내역 화면)

| 트리거 | 함수 |
| --- | --- |
| 노드 실행 `outputData`(REST 조회, 라이브 스레드 없음) | `parseHistoryMessages` → `messagesToConversationItems` 와 마지막 assistant presentations 부착. **`output.error` 가 있는 멀티턴**이면 끝에 `system_error` 항목을 합성한다([대화 미리보기](CLE-EXEC-PREVIEW.md) 의 CT-S9) |

### Replay (예정, v2)

| 트리거 | 함수 |
| --- | --- |
| 대화 스레드 재구성 보기 | [REQ-EXHIST-034](CLE-EXEC-HISTORY.md). 실행 내역의 여러 노드 대화 재구성(v2, [실행 내역](CLE-EXEC-HISTORY.md)) |

## 구현 위치

- `codebase/frontend/src/lib/conversation/__tests__/hydration-coverage.test.ts` (매트릭스와 코드 비교 가드)
- `codebase/frontend/src/lib/conversation/conversation-utils.ts` (변환 함수)
- `codebase/frontend/src/lib/websocket/apply-execution-snapshot.ts` (대기 맞추기, 새 입력 대기 판정)
- `codebase/frontend/src/lib/stores/execution-store.ts` (`conversationWait`: 화면에 띄운 대기의 노드 실행 행과 턴 수)
- `codebase/frontend/src/components/editor/run-results/result-timeline.tsx` ("Turn N/M" 표기)

## Rationale

### 매트릭스와 가드로 여러 화면을 함께 고치게 한다

"실행 내역 화면에서 presentations 가 안 보인다" 는 회귀의 원인은 단순했다. 백엔드가 presentations 를 대화 기록 항목(`ConversationTurn.presentations`)에만 저장했고 실행 내역 화면은 스레드 스냅샷을 가져오지 않아 프런트가 볼 수 없었다.

근본 원인은 같은 데이터가 화면마다 다른 복원 경로를 거치는데 새 필드를 더할 때 "어느 경로에서 어떻게 보여야 하는지" 가 스펙에 없었던 것이다. 그래서 개발자가 한 화면만 고치고 다른 화면을 빠뜨렸다. 이 규약은 매트릭스와 가드로 N개 화면을 함께 고치게 강제한다. `output.result.presentations` 행이 첫 적용 사례다.

### 에디터 폴링 대체 경로는 저장된 대화가 앞설 때만 바꾼다

결정일: 2026-11-14

대체 경로에서는 `execution.ai_message` 가 오지 않으므로 폴링 응답의 저장된 대화가 AI 응답을 보여 줄 유일한 길이다. 비어 있을 때만 채우는 기존 규칙으로는 첫 응답 뒤로 대화가 멈춘다. 그래서 확정된 사용자·AI 메시지 수가 앞설 때만 바꾼다. 실시간 경로와 실행 상세 화면은 WebSocket 이 대화를 채우므로 기존 규칙(비어 있을 때만 채운다)을 그대로 둔다. 이 결정은 NERV Task `CLE-T-5P1ADY` 에서 내렸다.

- **기각: 응답마다 덮기**: 폴링 응답이 올 때마다 저장된 대화로 바꾸면 사용자가 방금 보낸 낙관적 메시지가 사라졌다가 다시 나타난다. 같은 근거가 [에디터 실행과 디버깅 — 실시간 수신·내역·Background 의 Rationale](CLE-EXEC-RUN-SYNC.md#소켓이-끊긴-입력-대기는-폼만-rest-로-보낸다) 의 「AI 대화는 저장된 대화가 앞설 때만 바꾼다」 에 있다.

### 같은 노드의 다음 입력 대기는 저장된 턴 수로 가린다

결정일: 2026-12-20

소켓이 끊긴 채 SOP 확인 카드에 답하면 노드가 다음 카드를 남겨도 화면에 뜨지 않았다. 응답의 대기 노드가 화면의 대기 노드와 같으면 대화만 맞추고 카드는 옮기지 않았기 때문이다. 이 결정은 NERV Task `CLE-T-G4RZ2Y` 에서 내렸다.

- **턴 수를 고른 이유**: 대기 이벤트와 저장 출력에 모두 있고 턴이 끝나 다시 기다릴 때마다 늘어난다. 같은 대기를 다시 받은 응답에서는 그대로다.
- **기각: 노드 실행 행의 갱신 시각**: `NodeExecution` 에 갱신 시각 열이 없다. 열을 만들어도 재개 스냅샷을 저장할 때 함께 바뀌어 새 대기인지 가릴 수 없다.
- **기각: 카드 내용 비교**: 응답을 보낸 화면에는 카드가 없다. 그때 같은 대기를 다시 받으면 방금 답한 카드가 새 카드로 보인다. 같은 내용의 선택지가 다음 턴에 또 나오는 경우도 가릴 수 없다.
- **기각: 응답마다 바꾸기**: 2초마다 오는 폴링 응답이 사용자가 고치던 카드 값을 지운다.
- **폼 대기인지는 `output.interaction` 으로 가린다**: `render_form` 이 첫 턴에 폼을 띄우면 저장된 `meta.interactionType` 은 `ai_form_render` 이지만 다음 턴부터는 `ai_conversation` 이다. 저장 유형만 보면 다음 턴의 폼을 놓친다.
- **저장 형태는 바꾸지 않았다**: 폼 정보는 이미 대기 출력에 저장돼 있었고 프런트가 읽지 않았을 뿐이다. 조회 응답의 `outputData` 는 대기 이벤트와 같은 마스킹을 거친다([응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md)).
- **알려진 한계 (a)**: 노드가 턴을 돌리지 않고 같은 대기를 다시 보내면 턴 수가 그대로다. 보류 중인 카드가 없는데 온 카드 응답이 그렇다([SOP 에이전트 노드 — 확인 카드와 선택지 「응답」](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#응답)). 소켓이 끊긴 화면은 이 대기를 알아채지 못해 AI 응답 대기 표시가 남는다. 화면을 새로 열면 맞는다.
- **알려진 한계 (b)**: 실행 상세 화면은 대화를 비어 있을 때만 채운다. 소켓이 끊긴 사이에 다음 턴이 끝나면 새 카드와 선택지는 뜨지만 그 턴의 AI 응답 글은 보이지 않는다. `render_form` 폼은 AI 응답 안에 그려지므로 함께 보이지 않는다. 화면을 새로 열면 모두 보인다. 실행 상세 화면에서도 대화를 바꾸는 것은 위 「에디터 폴링 대체 경로는 저장된 대화가 앞설 때만 바꾼다」 의 결정을 바꾸는 일이라 여기서 정하지 않았다.
