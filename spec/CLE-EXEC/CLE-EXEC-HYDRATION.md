---
id: "CLE-EXEC-HYDRATION"
title: "실행 화면 복원 규약"
type: "convention"
version: 21
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-EXEC"
ancestors: ["CLE-VISION", "CLE-EXEC"]
area: "CLE-EXEC"
content_hash: "758a4eacad4401986b8c4532a30e7fce65f3540997d81623f0aaade400eb404e"
read_as: "approved_fallback"
task: "CLE-T-040MTP"
source_paths: ["spec/conventions/data-hydration-surfaces.md"]
mirror_sha256: "f5eff010a97651c3d79ab36f3af5807bb04de5bcd34f9dc6f9ff6a9fdb182620"
etag: "sha256-bec0a04b16a8196f492ea7e2a5866e52628f89ed2d20e20ebeca631549220ef5"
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
| `output.result.messages` | 모든 멀티턴 종료와 대기 틱 | (a)~(c), (d) `threadTurnsToConversationItems`(라이브 스레드 스냅샷의 대체 경로), (e) `appendStoredMessages`([저장된 대화의 새 턴](#저장된-대화의-새-턴)) |
| `output.result.turnCount`(와 `config.maxTurns`) | 위와 같다 | (a) `applyExecutionSnapshot`(`buildConvConfigFromStructured`, [새 입력 대기](#같은-노드의-다음-입력-대기) 판정, [저장된 대화의 새 턴](#저장된-대화의-새-턴)) (b) 종료 노드의 턴 수를 그리는 `ConversationInspector` (c) `ResultTimeline`. `messagesToConversationItems` 와 `parseHistoryMessages` 는 이 값을 읽지 않고 메시지를 세어 턴 번호를 매긴다. (b) 가운데 `SummaryView` 의 라이브 턴 카운터는 분모 `M` 을 별도 prop `conversationConfig.maxTurns`(종료 노드 출력의 최상위 `config.maxTurns`)에서 읽는다. `ResultTimeline` 의 "Turn N/M" 은 구조화 출력(`{config, output}`)이면 `buildConvConfigFromStructured`(`apply-execution-snapshot.ts` 와 공유하는 헬퍼)로 최상위 `config.maxTurns` 와 `output.result.turnCount` 를 합쳐 분모 `M` 을 표시한다. 옛 형태만 `output.conversationConfig` 를 직접 읽는다. `maxTurns` 는 정적 설정 값이라 `output.result.*` 에 싣지 않는다([노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md) 원칙 1.1) |
| `output.result.presentations` | AI 에이전트 출력 규약의 presentations 싣기. single-turn `out`, 멀티턴 최종, 조건 경로(`buildMultiTurnFinalOutput`·`buildConditionOutput` 의 `metadata.allPresentations`) | (a) `parseHistoryMessages` 의 턴별 부착([표시물과 턴 기록을 붙일 메시지](#표시물과-턴-기록을-붙일-메시지)) (b) `threadTurnsToConversationItems` 의 턴 단위 presentations 부착 (c) `AssistantPresentationsBlock` 렌더 (d) `applyExecutionSnapshot` 의 대화 채우기 경로와 `appendStoredMessages` |
| `output.interaction`(resumed · `render_form` 대기) | 멀티턴 `resumed` 일시 스냅샷(AI 메시지 턴 `message_received`, AI 폼 제출 턴 `form_submitted`, form·buttons 재개 틱), `ai_form_render` 대기. AI 경로의 형식과 저장 범위는 [AI 에이전트 노드 출력과 디버그](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT.md) 의 재개 절이 정한다. `render_form` 대기는 `{ type: 'ai_form_render', data: { toolCallId, formConfig }, receivedAt }` 을 싣고 형식은 [AI 에이전트 노드 출력 — 멀티턴](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-MULTI.md) 의 입력 대기 절이 정한다 | (a) `pauseForConversation` 의 대화 설정 부착 (b) WebSocket `handleAiMessage` (c) `buildConvConfigFromStructured`. `type` 이 `ai_form_render` 이면 `data` 의 `toolCallId` 와 `formConfig` 를 `waitingConversationConfig.pendingFormToolCall` 로 옮기고 대기 유형을 `ai_form_render` 로 둔다 |
| 최상위 `conversationConfig` 의 `pendingConfirmations`, `pendingChoices` | SOP 에이전트 노드의 대기 출력([SOP 에이전트 노드 — 확인 카드와 선택지 「확인 카드」](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#확인-카드)) | (a) `buildConvConfigFromStructured` → `pauseForConversation` (b) `applyExecutionSnapshot` 대기 분기. 화면에 띄운 대기와 같은 노드이면 [새 입력 대기](#같은-노드의-다음-입력-대기)일 때만 (a) 를 부른다 |
| `output.error`(멀티턴 에러 종료) | 멀티턴 `port: 'error'`. `buildMultiTurnFinalOutput` 의 `errorPayload` 경로(단일 출처 `codebase/backend/src/nodes/ai/ai-agent/ai-agent.handler.ts`). `details.retryable`·`retryAfterSec` 표준 필드는 [노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md) 의 LLM 계열 `details` 공통 필드가 정한다 | (a) `parseHistoryMessages` 가 `output.error` 가 있는 멀티턴 종료 노드의 스레드 끝에 `system_error` 항목 합성. 소켓이 끊긴 사이 끝난 턴이면 `appendStoredMessages` 가 이 결과에서 새 항목을 골라 화면의 대화에 붙인다 (b) `threadTurnsToConversationItems` 의 `system_error` 출처 매핑 (c) `applyExecutionSnapshot` 의 종료 분기 (d) WebSocket `execution.node.failed`·에러가 있는 `node.completed` → `useExecutionStore` APPEND([대화 미리보기](CLE-EXEC-PREVIEW.md) 의 이벤트별 store 변환) |
| `output.result.carriedMessage`, `config.carryOverMessage` | 앞의 값은 이어받은 적이 있는 노드의 종결 출력, 뒤의 값은 모든 출력([고객 메시지 이어받기](../CLE-NODE-AI/CLE-NODE-AGENT-CARRY.md#출력과-상태)) | 없음. 백엔드가 이어받을지 정할 때만 쓴다. 화면은 [넘겨받은 고객 메시지](#넘겨받은-고객-메시지)를 글로 가린다 |
| `meta.turnDebug` | 멀티턴 대기와 종료([멀티턴 기록의 보관 범위](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-DEBUG.md#멀티턴-기록의-보관-범위)) | (a) `parseHistoryMessages` 의 LLM 호출 기록과 도구 상태 (b) `ragDeltasByShownTurn` 의 검색 기록([표시물과 턴 기록을 붙일 메시지](#표시물과-턴-기록을-붙일-메시지)) (c) 대기 이벤트를 받으면 `itemsOfWaitingThread` 가 답에 채우는 LLM 호출 기록 |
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
| `execution.user_message` 이벤트 | `handleUserMessage`. [이어받은 첫 턴](../CLE-NODE-AI/CLE-NODE-SOP-CARRY.md#첫-턴)에는 이 이벤트가 오지 않는다. 앞 노드가 메시지를 받을 때 이미 왔다. store 반영 규칙(같은 발화의 말풍선이 있으면 `receivedAt` 만 찍고 없을 때만 `ai_user` 항목을 붙임)은 [대화 미리보기](CLE-EXEC-PREVIEW.md) 가 정한다 |
| `execution.waiting_for_input` 이벤트(`ai_conversation`, `ai_form_render`, `sop_confirmation`) | `handleWaitingForInput` → `threadTurnsToConversationItems` 와 `mergeOrphanToolItems`(스레드 스냅샷 우선) |
| `execution.tool_call_started`, `execution.tool_call_completed` 이벤트 | `upsertToolItem`, `updateToolItem` |

### 대기 맞추기 (페이지 진입·재구독)

| 트리거 | 함수 |
| --- | --- |
| REST `/executions/:id` 응답(실행 상세 화면의 폴링, 에디터의 [REST 폴링 대체 경로](CLE-EXEC-RUN-SYNC.md#노드-결과-수집)) | `applyExecutionSnapshot` 대기 분기 → `pauseForConversation` 과 `syncStoredConversation`. 카드 · 선택지 · 폼은 [같은 노드의 다음 입력 대기](#같은-노드의-다음-입력-대기) 의 규칙으로 띄우고 대화는 [저장된 대화의 새 턴](#저장된-대화의-새-턴) 의 규칙으로 맞춘다 |
| `execution.snapshot` 이벤트 | REST 응답 행과 같다 |

실행은 `running` 인데 대기 행이 함께 온 응답도 이 분기에서 다룬다. 세 경우가 있다.

- **같은 노드가 다음 턴을 처리하는 중이다**: 그 노드 행의 출력은 `status: 'resumed'` · `meta.interactionType: 'ai_conversation'` 인 재개 스냅샷이다. 서버 조회의 대기 정규화(`reconcilePreParkWaitingStatus`)가 이 행의 상태를 `waiting_for_input` 으로 바꿔 보내고 프런트 `isNodeWaitingForInput` 도 같은 조건으로 이 행을 대기 행으로 본다. 재개 스냅샷인지는 행 상태가 아니라 출력의 `status` 로 가린다(`isAiResumedWaitingEnvelope`). 이때는 카드 · 선택지 · 폼을 바꾸지 않고 대화만 맞춘다.
- **더 늦게 시작한 다른 노드가 이어받은 첫 턴을 처리하는 중이다**: 출력은 위와 같은 재개 스냅샷이지만 이 노드는 입력 대기에 들어간 적이 없다([첫 턴](../CLE-NODE-AI/CLE-NODE-SOP-CARRY.md#첫-턴)). 화면의 입력 대기를 이 노드로 옮기고 AI 응답 대기 표시를 켠다. 카드 · 선택지 · 폼은 띄우지 않는다. 화면의 대기가 언제 시작했는지 모르면 노드가 다른지만 본다.
- **턴이 끝나 대기 출력은 저장됐는데 실행 상태가 아직 바뀌지 않았다**: 그 대기가 새 입력 대기면 `waiting_for_input` 응답을 받았을 때와 같이 띄운다.

#### 같은 노드의 다음 입력 대기

AI 대화 대기(`ai_conversation` · `ai_form_render` · `sop_confirmation`)는 턴이 끝날 때마다 같은 노드에서 다시 온다. `execution.waiting_for_input` 이벤트를 받지 못한 화면은 위 표의 응답으로 다음 대기를 알게 된다. `applyExecutionSnapshot` 은 응답에 실린 대기가 화면에 띄운 대기보다 새것일 때만 확인 카드 · 선택지 · 폼을 바꾼다.

| 응답의 대기 | 새 입력 대기로 보는 조건 |
| --- | --- |
| 화면에 띄운 대기와 같은 노드 실행 행이다 | 저장된 턴 수(`output.result.turnCount`)가 화면에 띄운 대기의 턴 수보다 크다 |
| 다른 노드 실행 행이다(반복 안의 다음 회차 등) | 그 행이 더 늦게 시작했다(`startedAt`) |
| 재개 스냅샷이다(`status: 'resumed'`) | 위 두 행보다 먼저 본다. 새 입력 대기로 보지 않는다. 노드가 턴을 처리하는 중이고 저장된 카드는 이미 답한 것일 수 있다. 더 늦게 시작한 다른 행이면 [대기 맞추기](#대기-맞추기-페이지-진입재구독)대로 대기 표시만 옮긴다 |
| 견줄 값이 없다 | 새 입력 대기로 보지 않는다 |

- 새 입력 대기면 `execution.waiting_for_input` 이벤트를 받았을 때처럼 카드 · 선택지 · 폼을 처음 모습으로 그리고 AI 응답 대기 표시를 끈다.
- 같은 대기면 카드 · 선택지 · 폼을 바꾸지 않는다. 사용자가 고치던 값과 응답을 보내 내린 카드의 상태가 그대로 남는다.
- 화면에 띄운 대기의 턴 수는 대기를 띄울 때 store 에 적어 둔 값이다. `waitingConversationConfig.turnCount` 는 `execution.ai_message` 가 다음 대기보다 먼저 올리므로 견주는 데 쓰지 않는다.
- 대화(`conversationMessages`)는 이 판정과 별개로 [저장된 대화의 새 턴](#저장된-대화의-새-턴) 의 규칙으로 맞춘다. 같은 대기를 다시 받은 응답에도 그 규칙을 쓴다.

#### 저장된 대화의 새 턴

소켓이 끊긴 동안에는 `execution.ai_message` 와 `execution.waiting_for_input` 이벤트가 오지 않는다. 그 사이 끝난 턴의 메시지는 응답에 실린 노드 출력(`output.result.messages`)에만 있다. `syncStoredConversation` 은 화면의 대화를 그대로 두고 저장된 대화에서 아직 반영하지 않은 메시지만 뒤에 붙인다. 실행 상세 화면, `execution.snapshot` 이벤트, 에디터 REST 폴링 대체 경로가 같은 규칙을 쓴다. 붙일 메시지를 고르고 합치는 일은 `appendStoredMessages`([이벤트별 store 변환](CLE-EXEC-PREVIEW-STORE.md#이벤트별-store-변환))가 맡고 `syncStoredConversation` 은 그 결과를 store 에 넣는다.

어디까지 반영했는지는 store 의 `conversationCoverage` 에 적는다. 마지막으로 반영한 노드 실행 행(ID · `startedAt`), 그 행의 턴 수와 메시지 목록, 그때의 화면 항목 수를 담는다. 이벤트로 대화를 바꿀 때와 저장된 대화를 반영할 때 함께 갱신한다. 시스템 메시지는 화면에 그리지 않으므로 목록에서 뺀다. 아래 표는 위에서부터 처음 맞는 행을 따른다.

| 응답의 대기 행 | 붙이는 메시지 |
| --- | --- |
| 화면의 대화가 비어 있다 | 저장된 메시지 전부 |
| 화면에 이 행의 에러 줄이 이미 있다 | 없음. 행이 끝나기 전에 뜬 늦은 응답이다 |
| 마지막으로 반영한 행이고 저장된 턴 수가 더 작다 | 없음. 늦게 온 옛 응답이다 |
| 마지막으로 반영한 행이고 저장된 턴 수가 더 작지 않다 | 적어 둔 메시지 목록의 끝이 저장된 메시지의 어디까지인지 찾아 그 뒤의 메시지. 같은 대기를 다시 받은 응답이면 붙일 것이 없다. 메모리 압축으로 앞쪽 메시지가 지워졌어도 찾을 수 있다. 겹치는 메시지가 하나도 없으면 전부 |
| 같은 노드에서 더 늦게 시작한 다른 행이고 마지막으로 반영한 행이 `failed` 다(마지막 턴 재시도) | 바로 위 행처럼 이어지는 자리를 찾되 적어 둔 메시지의 마지막 고객 메시지까지만 겹쳐도 된다. 실패한 턴이 부른 도구는 재시도한 행의 메시지에 없다. 이때는 처음 달라지는 메시지부터 붙이고 화면에 있던 실패한 턴의 항목은 그대로 둔다 |
| 그 밖에 더 늦게 시작한 다른 행이거나 반영한 행이 아직 없다(반복 안의 다음 회차, 다음 AI 노드, 첫 턴) | 앞 노드에서 주입한 메시지(`source: 'injected'`)를 뺀 전부. 화면에 이미 있는 [넘겨받은 고객 메시지](#넘겨받은-고객-메시지)도 뺀다. 화면에 남는 앞 항목에는 [다른 노드 실행의 항목](CLE-EXEC-PREVIEW-STORE.md#다른-노드-실행의-항목) 표시를 단다 |
| 다른 행인데 더 늦게 시작하지 않았거나 견줄 `startedAt` 이 없다 | 없음 |

앞 노드에서 주입한 메시지의 `source: 'injected'` 표시는 저장된 노드 출력에도 남는다([AI 대화 턴 이벤트](../CLE-API/CLE-API-WS-EVENTS-AITURN.md) §4.6).

##### 넘겨받은 고객 메시지

앞 노드는 처리하지 못한 고객 메시지들을 줄바꿈으로 이어 다음 노드의 첫 메시지로 넘긴다([이어받은 첫 턴](../CLE-NODE-AI/CLE-NODE-SOP-CARRY.md#첫-턴)). 새 행에서 주입한 메시지를 뺀 첫 메시지가 화면 뒤쪽의 고객 메시지(여럿이면 줄바꿈으로 이은 글)와 같으면 화면에 이미 있는 것으로 보고 붙이지 않는다. 화면의 마지막 고객 메시지 뒤에 AI 응답이 있으면 넘길 메시지가 남아 있지 않으므로 고객이 다시 쓴 것으로 보고 붙인다. 마지막으로 반영한 행이 조건 포트로 끝났으면(`output.result.endReason` 이 `condition`) 그 행이 남긴 AI 응답은 세지 않는다. 고객 메시지에 답하지 않고 넘긴 것이기 때문이다([이어받는 메시지](../CLE-NODE-AI/CLE-NODE-SOP-CARRY.md#이어받는-메시지)). 붙일 메시지가 없어도 `conversationCoverage` 는 새 행으로 옮긴다.

##### 합치는 방법

메시지가 같은지는 도구 결과면 `toolCallId` 로, 사용자 · AI 메시지면 역할과 글로 견준다. 두 AI 메시지에 모두 도구 호출이 있으면 호출 ID 도 같아야 한다. 도구만 부른 메시지는 글이 비어 있어 글로는 가를 수 없다. `render_form` 폼을 제출하면 같은 `toolCallId` 의 도구 결과가 그 자리에서 바뀐다.

마지막으로 반영한 뒤 화면에만 더해진 항목은 지우지 않고 다음과 같이 합친다.

- **도구 항목**: 붙일 메시지에 같은 `toolCallId` 가 있으면 저장된 항목으로 바꾸고 `toolStatus` · `durationMs` · `error` 를 이어받는다.
- **사용자 메시지**: 붙일 메시지에 글이 같은 것이 있으면 화면의 항목을 두고 또 붙이지 않는다. 확인 카드에 답한 항목은 화면 언어에 따라 저장된 글과 다를 수 있어 글 대신 순서로 짝을 찾고 저장된 글로 바꾼다.
- **그 밖의 항목**(폼 제출 `presentation` · `system` · `system_error`): 앞선 항목 가운데 짝을 찾은 것이 있으면 그 짝 바로 뒤에 두고, 없으면 새로 붙인 메시지 앞에 둔다. 화면에 보이던 순서가 그대로 남는다.
- **짝이 없는 사용자 메시지**: 아직 처리되지 않은 입력이다. 새로 붙인 메시지 뒤에 두고 그 뒤에 있던 항목도 함께 옮긴다.

붙인 항목의 턴 번호는 화면의 번호에 이어서 매긴다. 메모리 압축 뒤에는 저장된 메시지를 처음부터 센 번호가 화면보다 작다.

이미 반영한 항목은 바꾸지 않는다. 예외는 하나다. 저장된 대기 출력의 `output.result.presentations` 가운데 화면에 없는 것(`toolCallId` 로 견준다)은 [표시물과 턴 기록을 붙일 메시지](#표시물과-턴-기록을-붙일-메시지) 규칙대로 붙인다. `execution.ai_message` 를 받은 직후 소켓이 끊기면 글은 있고 폼은 없기 때문이다.

새 메시지를 붙였고 노드가 다시 입력을 기다리는 출력이면 AI 응답 대기 표시를 끈다. 재개 스냅샷이면 응답이 아직 오는 중이라 표시를 둔다. 재개 스냅샷에서 붙인 사용자 메시지에 `execution.user_message` 이벤트가 뒤늦게 오면 같은 항목으로 맞추고 새로 붙이지 않는다.

### 완료 내역 (실행 내역 화면)

| 트리거 | 함수 |
| --- | --- |
| 노드 실행 `outputData`(REST 조회, 라이브 스레드 없음) | `parseHistoryMessages` → `messagesToConversationItems` 와 presentations 턴별 부착([표시물과 턴 기록을 붙일 메시지](#표시물과-턴-기록을-붙일-메시지)). **`output.error` 가 있는 멀티턴**이면 끝에 `system_error` 항목을 합성한다([대화 미리보기](CLE-EXEC-PREVIEW.md) 의 CT-S9) |

### 표시물과 턴 기록을 붙일 메시지

종결 출력의 `output.result.presentations` 와 `meta.turnDebug` 에는 대화 전체의 표시물과 턴별 기록이 들어 있다. 화면은 저장된 메시지에서 붙일 자리를 찾는다.

- **표시물**: `toolCallId` 가 같은 도구 항목을 찾아 그 턴의 마지막 AI 메시지에 붙인다. 턴은 다음 사용자 메시지 전까지다. `render_form` 으로 폼을 띄운 턴은 폼을 부른 AI 메시지에서 끝난다. 화면에 이미 있는 표시물은 다시 붙이지 않는다.
- **짝이 없는 표시물**: 메모리 압축으로 도구 항목이 지워지면 짝이 없다. 압축은 앞 메시지부터 지우므로 저장된 대화의 첫 AI 메시지에 붙인다. 이미 그린 화면에 더할 때는 마지막 AI 메시지에 붙인다.
- **턴별 기록**: 노드의 턴은 사용자 메시지와 폼 제출마다 하나씩 는다. SOP 에이전트에서는 승인 결정도 턴을 시작한다. 저장된 메시지에서 이렇게 센 순서가 기록의 `turnIndex` 다. 마지막 기록의 번호가 남은 턴 수보다 크면 앞 메시지가 지워진 대화이므로 마지막 기록을 마지막 턴에 맞추고 거꾸로 센다. 짝이 없는 기록은 메시지에 붙이지 않는다.
- **답이 없는 마지막 턴**: 입력 대기 중이거나 재개된 출력에서는 아직 처리하는 중인 턴이므로 세지 않는다. 끝난 출력에서는 조건으로 끝난 턴일 수 있으므로 센다. 그 기록을 앞 답에 붙이지 않는다.
- **다른 노드 실행의 메시지**: 노드의 턴으로 세지 않는다([다른 노드 실행의 항목](CLE-EXEC-PREVIEW-STORE.md#다른-노드-실행의-항목)). 사용자 메시지는 화면의 턴 번호만 올린다.
- **화면의 턴 번호**: 사용자 메시지로만 센다. 폼 제출이나 승인 결정으로 시작한 턴의 기록은 앞 사용자 메시지의 턴에 이어 붙이고 검색 기록은 청크를 중복 없이 합친다.

### Replay (예정, v2)

| 트리거 | 함수 |
| --- | --- |
| 대화 스레드 재구성 보기 | [REQ-EXHIST-034](CLE-EXEC-HISTORY.md). 실행 내역의 여러 노드 대화 재구성(v2, [실행 내역](CLE-EXEC-HISTORY.md)) |

## 구현 위치

- `codebase/frontend/src/lib/conversation/__tests__/hydration-coverage.test.ts` (매트릭스와 코드 비교 가드)
- `codebase/frontend/src/lib/conversation/conversation-utils.ts` (변환 함수)
- `codebase/frontend/src/lib/conversation/node-turns.ts` (노드의 턴 세기, 표시물과 턴 기록을 붙일 메시지 찾기)
- `codebase/frontend/src/lib/conversation/waiting-thread-items.ts` (대기 이벤트의 스레드를 항목으로 바꾸고 LLM 호출 기록 채우기)
- `codebase/frontend/src/lib/conversation/append-stored-messages.ts` (저장된 메시지 붙이기: `appendStoredMessages`, `ConversationCoverage`)
- `codebase/frontend/src/lib/websocket/apply-execution-snapshot.ts` (대기 맞추기, 새 입력 대기 판정, `syncStoredConversation`)
- `codebase/frontend/src/lib/stores/execution-store.ts` (`conversationWait`: 화면에 띄운 대기의 노드 실행 행과 턴 수, `conversationCoverage`: 저장된 대화를 어디까지 반영했는지)
- `codebase/frontend/src/components/editor/run-results/result-timeline.tsx` ("Turn N/M" 표기, 검색 기록을 화면의 턴에 맞추기)
- `codebase/frontend/src/components/editor/run-results/result-detail.tsx` (검색 기록을 화면의 턴에 맞추기)
- `codebase/frontend/src/lib/websocket/use-execution-events.ts` (이벤트로 대화를 바꿀 때 `conversationCoverage` 갱신)

## Rationale

### 매트릭스와 가드로 여러 화면을 함께 고치게 한다

"실행 내역 화면에서 presentations 가 안 보인다" 는 회귀의 원인은 단순했다. 백엔드가 presentations 를 대화 기록 항목(`ConversationTurn.presentations`)에만 저장했고 실행 내역 화면은 스레드 스냅샷을 가져오지 않아 프런트가 볼 수 없었다.

근본 원인은 같은 데이터가 화면마다 다른 복원 경로를 거치는데 새 필드를 더할 때 "어느 경로에서 어떻게 보여야 하는지" 가 스펙에 없었던 것이다. 그래서 개발자가 한 화면만 고치고 다른 화면을 빠뜨렸다. 이 규약은 매트릭스와 가드로 N개 화면을 함께 고치게 강제한다. `output.result.presentations` 행이 첫 적용 사례다.

### 저장된 대화는 새 턴만 뒤에 붙인다

결정일: 2026-12-24 (NERV Task `CLE-T-RSXC52`)

소켓이 끊긴 사이에 다음 턴이 끝나면 실행 상세 화면에는 새 카드만 뜨고 그 턴의 AI 응답 글이 보이지 않았다. `render_form` 폼은 AI 응답 안에 그려지므로 함께 보이지 않았고 화면을 새로 열어야 제출할 수 있었다. 에디터도 10초 안에 다시 연결하면 `execution.snapshot` 만 받아 결과가 같았다. 사용자가 이 한계를 없애기로 결정했다.

- **바꾼 결정**: 2026-11-14 결정(NERV Task `CLE-T-5P1ADY`)에서는 에디터 폴링 대체 경로만 확정된 메시지 수가 앞설 때 저장된 대화로 통째로 바꿨다. 나머지 경로는 대화가 비어 있을 때만 채웠다. WebSocket 이 대화를 채운다는 전제였는데 소켓이 끊긴 동안에는 맞지 않는다. 이제 세 경로가 새 턴만 붙이는 한 규칙을 쓴다.
- **기각: 응답마다 덮기**: 사용자가 방금 보낸 낙관적 메시지가 사라졌다가 다시 나타난다.
- **기각: 앞설 때 통째로 바꾸기**: 저장된 메시지에는 폼 제출 항목과 시스템 항목이 없다. 통째로 바꾸면 화면에 있던 이 항목들이 사라진다. 에디터 대체 경로에서 실제로 그랬다.
- **기각: 화면 항목의 턴 번호로 경계 찾기**: `render_form` 을 제출한 턴은 사용자 메시지를 더하지 않는다. 그래서 화면의 턴 번호와 저장된 턴 수가 어긋난다.
- **기각: 메시지 수만 견주기**: 메모리 압축이 앞쪽 메시지를 지우면 새 턴이 있어도 저장된 수가 화면보다 적을 수 있다.
- **대화 턴의 1차 출처는 스레드 스냅샷이라는 결정은 그대로다**: 대화 화면은 입력 대기 이벤트의 스레드 스냅샷을 먼저 쓴다([대화 미리보기 「렌더 규칙을 데이터 모델과 분리한다」](CLE-EXEC-PREVIEW.md#렌더-규칙을-데이터-모델과-분리한다)). 저장된 메시지는 아직 반영하지 않은 턴을 채우고 스냅샷이 오면 스냅샷으로 바꾼다. 사용자 입력 마커와 출처 접두는 `messagesToConversationItems` 가 지운다. 주입된 메시지는 화면의 대화가 비었거나 겹치는 메시지가 없을 때만 함께 붙는다. 앞 노드의 폼 제출 · 버튼 클릭은 카드로, 그 밖의 메시지는 사용자 · AI 말풍선으로 보인다. 내역 화면과 빈 화면 채우기도 같은 방식이다.
- **확인 카드에 답한 항목은 순서로 짝을 찾는다**: 화면에는 화면 언어의 버튼 이름이 보이고 서버는 고정된 한국어 이름을 저장한다. 글로 견주면 영어 화면에서 같은 답이 두 번 보인다. 카드로 답할 때 화면 항목에 카드 응답 표시를 달아 직접 쓴 메시지와 가린다.
- **재시도한 행의 대화를 붙일 때 실패한 턴의 도구 항목은 지우지 않는다**(결정일: 2026-12-31, NERV Task `CLE-T-A4AF6S`): 실제로 실행한 도구라 기록으로 남긴다. 재시도한 턴이 같은 도구를 다시 부르면 호출 ID 가 달라 두 번 보인다. 재시도한 턴의 `ai_message` 를 실시간으로 받으면 목록이 그 행의 메시지로 바뀌어 이 항목도 사라진다.
- **저장 형태와 이벤트는 바꾸지 않았다**: 필요한 값이 이미 대기 출력과 이벤트에 있다.
- **알려진 한계 (a)**: 다른 화면이나 채널에서 답해 소켓이 끊긴 사이 두 턴 이상 지나면 글은 모두 붙지만 `presentations` 는 마지막 턴 것만 그려진다. 대기 출력에는 그 턴 것만 저장된다. 빠진 표시물은 대화가 끝난 출력이 오면 채운다.
- **알려진 한계 (b)**: 보낸 메시지에 자격 증명이 있으면 저장된 글은 마스킹돼 화면의 글과 다르다. 이때는 같은 메시지가 두 번 보일 수 있고 다음 실시간 이벤트에서 맞는다.
- **알려진 한계 (c)**: 저장된 메시지나 `execution.ai_message` 의 메시지 목록으로 채운 대화에서는 앞 노드의 폼 제출 카드에 필드 표 대신 한 줄 글이 보인다. 저장된 메시지에는 폼의 `data` 가 없기 때문이다([주입된 메시지의 표시](CLE-EXEC-PREVIEW-RENDER.md#주입된-메시지의-표시)). 이 카드는 2026-12-24 NERV Task `CLE-T-8GAWWA` 에서 들였다. 그 전에는 출처 접두가 붙은 사용자 말풍선이었다.

### 표시물과 턴 기록은 만든 턴의 메시지에 붙인다

결정일: 2026-12-31 (NERV Task `CLE-T-G26ZXA`)

종결 출력에는 마지막 턴의 표시물만 남아서 마지막 AI 메시지에 붙여도 됐다. 이제 [대화 전체의 표시물](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-DEBUG.md#멀티턴-표시물-모으기)을 싣는다. 한 메시지에 모두 붙이면 앞 턴에 보여 준 표와 차트가 마지막 답변에 몰린다. 표시물과 도구 호출에는 같은 `toolCallId` 가 있어 저장 형태를 바꾸지 않고 턴을 찾을 수 있다.

턴별 기록의 `turnIndex` 를 화면의 턴 번호로 바로 쓰지 않는다. 폼 제출은 사용자 메시지를 남기지 않고 메모리 압축은 앞 메시지를 지워서 두 번호가 어긋난다. 마지막 턴의 기록만 있을 때는 짝을 찾지 못하고 끝났지만 앞 턴의 기록까지 있으면 다른 메시지에 붙는다. 마지막 기록을 늘 마지막 턴에 맞추지도 않는다. 정보 추출기의 턴이 [끝난 호출 없이 실패하면](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-DEBUG.md#실패한-턴의-기록) 사용자 메시지는 남고 그 턴의 기록은 없어서 앞 턴의 기록이 한 칸씩 밀린다.

### 이어받은 첫 턴의 재개 스냅샷은 대기 표시를 옮긴다

결정일: 2026-12-26 (NERV Task `CLE-T-JQQC4T`)

이어받은 첫 턴은 입력 대기 없이 돌아서 폴링 화면이 이 노드를 처음 보는 모습이 재개 스냅샷이다. 전에는 재개 스냅샷이면 모두 대화만 맞췄다. 그래서 첫 턴이 끝날 때까지 대기 표시가 이미 끝난 앞 노드에 남았고 고객 메시지는 앞 노드의 것과 새 행의 것이 함께 보였다.

- **카드를 띄우지 않는다**: 재개 스냅샷의 카드는 이미 답한 것일 수 있다는 기존 규칙을 그대로 쓴다.
- **고객 메시지를 글로 견준다**: 저장된 메시지에 넘겨받았다는 표시가 없다. 저장 형태와 이벤트를 바꾸지 않으려고 글과 순서로 가린다.
- **조건 포트로 나가며 남긴 응답은 답으로 세지 않는다**: 멀티턴 AI 에이전트는 조건 포트로 나가는 턴에도 응답을 남기고 글이 비어도 남긴다. 이것을 답으로 세면 AI 에이전트가 SOP 에이전트로 넘긴 메시지가 두 번 보인다.
- **기각: 새 행의 첫 고객 메시지를 늘 뺀다**: 화면을 늦게 열어 앞 메시지를 보지 못했으면 고객이 무엇을 물었는지 보이지 않는다.
- **알려진 한계**: 고객이 서로 다른 두 노드에 같은 글을 연달아 보내고 그 사이에 AI 응답이 없거나 조건 포트로 나가며 남긴 응답뿐이면 한 번만 보일 수 있다.

### 같은 노드의 다음 입력 대기는 저장된 턴 수로 가린다

결정일: 2026-12-20

소켓이 끊긴 채 SOP 확인 카드에 답하면 노드가 다음 카드를 남겨도 화면에 뜨지 않았다. 응답의 대기 노드가 화면의 대기 노드와 같으면 대화만 맞추고 카드는 옮기지 않았기 때문이다. 이 결정은 NERV Task `CLE-T-G4RZ2Y` 에서 내렸다.

- **턴 수를 고른 이유**: 대기 이벤트와 저장 출력에 모두 있고 턴이 끝나 다시 기다릴 때마다 늘어난다. 같은 대기를 다시 받은 응답에서는 그대로다.
- **기각: 노드 실행 행의 갱신 시각**: `NodeExecution` 에 갱신 시각 열이 없다. 열을 만들어도 재개 스냅샷을 저장할 때 함께 바뀌어 새 대기인지 가릴 수 없다.
- **기각: 카드 내용 비교**: 응답을 보낸 화면에는 카드가 없다. 그때 같은 대기를 다시 받으면 방금 답한 카드가 새 카드로 보인다. 같은 내용의 선택지가 다음 턴에 또 나오는 경우도 가릴 수 없다.
- **기각: 응답마다 바꾸기**: 2초마다 오는 폴링 응답이 사용자가 고치던 카드 값을 지운다.
- **폼 대기인지는 `output.interaction` 으로 가린다**: `render_form` 이 첫 턴에 폼을 띄우면 저장된 `meta.interactionType` 은 `ai_form_render` 이지만 다음 턴부터는 `ai_conversation` 이다. 저장 유형만 보면 다음 턴의 폼을 놓친다.
- **저장 형태는 바꾸지 않았다**: 폼 정보는 이미 대기 출력에 저장돼 있었고 프런트가 읽지 않았을 뿐이다. 조회 응답의 `outputData` 는 대기 이벤트와 같은 마스킹을 거친다([응답 자격 증명 마스킹](../CLE-API/CLE-API-EGRESS.md)).
- **`running` 응답의 새 대기도 띄운다** (2026-12-24, NERV Task `CLE-T-RSXC52`): 턴 출력 저장과 실행 상태 전이는 따로 커밋될 수 있다. 전에는 그 사이에 조회한 응답의 새 대기를 넘겨서 카드가 다음 응답에서야 떴다.
- **알려진 한계**: 노드가 턴을 돌리지 않고 같은 대기를 다시 보내면 턴 수가 그대로다. 보류 중인 카드가 없는데 온 카드 응답이 그렇다([SOP 에이전트 노드 — 확인 카드와 선택지 「응답」](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#응답)). 소켓이 끊긴 화면은 이 대기를 알아채지 못해 AI 응답 대기 표시가 남는다. 화면을 새로 열면 맞는다.
