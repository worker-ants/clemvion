---
id: "CLE-EXEC-PREVIEW-STORE"
title: "대화 미리보기 — store 변환과 변환 함수"
type: "design"
version: 17
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-EXEC-PREVIEW"
ancestors: ["CLE-VISION", "CLE-EXEC", "CLE-EXEC-PREVIEW"]
area: "CLE-EXEC"
content_hash: "4f92cdff8a5f847373391dac6f935866a64051dedecfcdf42b22fbb9938f94f0"
read_as: "approved_fallback"
task: "CLE-T-FJ0T8K"
source_paths: []
mirror_sha256: "aef80cc2627118b06da9d4fa78a157b89bb2ac6c3c560083b2eec520bc445713"
etag: "sha256-36c910781a388c5e078d2bdc976567bf63a6c0d749ad956eb4cb81d63512fed1"
---
## 개요

이 문서는 [대화 미리보기](CLE-EXEC-PREVIEW.md) 의 하위 문서로 실시간 이벤트가 프런트 store 를 바꾸는 규칙, 실행 단계별 store 초기화, 변환 함수 계약을 정한다. `Inv-N` 불변량은 [대화 미리보기 §UI 불변량](CLE-EXEC-PREVIEW.md#ui-불변량) 이 정한다.

## 한 턴이 표시되는 흐름

멀티턴 AI 에이전트의 한 턴에서 실행 트리 항목은 아래 순서로 바뀐다. `conversationThread` 는 백엔드가 입력 대기 이벤트에 골라서 함께 싣는다.

```mermaid
sequenceDiagram
  participant U as 사용자
  participant FE as 프런트 store
  participant BE as 백엔드
  participant LLM
  U->>BE: 사용자 메시지 전송
  BE->>FE: ai_message (user 항목)
  BE->>LLM: 턴 N 호출
  LLM-->>BE: 빈 content 와 도구 호출 A, B
  loop 도구 실행
    BE->>FE: tool_call_started (toolCallId)
    Note over FE: 도구 항목 pending
    BE->>FE: tool_call_completed (상태, 결과)
    Note over FE: 도구 항목 success
  end
  BE->>LLM: 도구 결과를 넣어 다시 호출
  LLM-->>BE: 최종 응답
  BE->>FE: ai_message (전체 스냅샷)
  Note over FE: user, 도구 묶음(A, B), 최종 응답
  BE->>FE: waiting_for_input (conversationThread 선택)
  Note over FE: 스레드로 교체하고 빠진 도구 항목을 합침
```

최종 응답의 `ai_message` 전체 스냅샷에서 빈 content 의 중간 assistant 는 도구 묶음의 부모가 된다.

## 이벤트별 store 변환

`useExecutionStore.conversationMessages` 를 바꾸는 규칙이다. 모든 이벤트의 의미는 [WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md) 을 따른다. 표의 이벤트 이름은 `execution.` 접두를 뺐다(정식 이름은 `execution.tool_call_started` 등).

| 이벤트 | store 변경 | 목적 |
| --- | --- | --- |
| `tool_call_started` | `toolCallId` 로 UPSERT(status=pending). 턴 번호는 이벤트의 값(노드가 센 번호)이 아니라 화면의 지금 턴 번호다 | 라이브 표시 시작 |
| `tool_call_completed` | `toolCallId` 로 UPDATE(status, result, durationMs, error). 항목이 없으면 화면의 지금 턴 번호로 새로 넣는다 | 라이브 상태 전이 |
| `user_message` | optimistic `ai_user` 항목(`text=payload.message`)을 APPEND 한다. `receivedAt` 으로 중복(재전송·재구독)을 막는다. **단, 같은 발화의 말풍선이 이미 있으면**(클라이언트가 직접 보내 즉시 optimistic 말풍선을 띄운 경우) 새 항목을 붙이지 않고 그 말풍선에 권위 `receivedAt` 을 찍어 맞춘다. 이 찍기는 턴 종료 `ai_message` 교체의 보조 준비 단계다. 말풍선이 없을 때(채널 텍스트 수신 등)만 붙인다 | 사용자 발화를 일찍 보여 주기 |
| `ai_message` | `messagesToConversationItems(payload.messages, …)` 로 REPLACE 한다. 단 `toolStatus`·`durationMs`·`error` 는 이전 목록의 같은 `toolCallId` 항목에서 이어받는다. 교체는 직전 `user_message` 의 optimistic 말풍선을 권위 스냅샷의 같은 user 메시지로 자연스럽게 대신한다 | 스냅샷 정합 |
| `waiting_for_input`(`ai_conversation`) | `threadTurnsToConversationItems(payload.conversationThread.turns, ownRow)` 로 REPLACE 하고 **남은 도구·중간 assistant 항목을 MERGE** 한다([변환 함수 계약](#변환-함수-계약)). `lastAppliedThreadSeqRef` 로 같은 `nextSeq` 재전송은 건너뛴다. SOP 에이전트 노드의 대기에 선택지 `conversationConfig.pendingChoices` 가 실리면 store 의 `waitingConversationConfig.pendingChoices` 에 저장하고, 이 값이 있는 동안 라이브 대화 미리보기는 마지막 응답 아래에 선택지 버튼을 보인다 | lean 스레드 보존 |
| `waiting_for_input`(`ai_form_render`) | 위 `ai_conversation` 행과 같은 REPLACE·MERGE 에 더해 `conversationConfig.pendingFormToolCall: { toolCallId, formConfig }` 를 store 의 `waitingConversationConfig.pendingFormToolCall` 에 저장한다. 이 값이 있는 동안 `SummaryView`·`SelectedItemDetail` 의 `AssistantPresentationsBlock` 은 `payload.toolCallId` 가 맞는 폼을 인터랙티브로 렌더한다. 이 이벤트를 받지 못한 화면은 저장된 노드 출력에서 같은 값을 채운다([실행 화면 복원 규약](CLE-EXEC-HYDRATION.md#출력-필드별-복원-매트릭스)) | AI 에이전트 멀티턴의 `render_form` 블로킹 |
| `waiting_for_input`(`sop_confirmation`) | 위 `ai_conversation` 행과 같은 REPLACE·MERGE 에 더해 `conversationConfig.pendingConfirmations`(확인 카드)를 store 의 `waitingConversationConfig.pendingConfirmations` 에 저장한다. 이 값이 있는 동안 라이브 대화 미리보기는 마지막 응답 아래에 카드를 보인다. 선택지가 함께 실리면 `ai_conversation` 행처럼 저장한다 | SOP 에이전트의 확인 카드 대기 |
| `waiting_for_input`(`form`·`buttons`) | `conversationThread` 가 함께 실려 왔을 때만 위 `ai_conversation` 행과 같이 적용한다. 라이브 도구 행 보존 의무도 같다(Inv-4) | Form·버튼 노드 |
| `node.failed`(`ai_conversation` 맥락의 대화 노드: AI 에이전트 멀티턴 · 정보 추출기 멀티턴 · SOP 에이전트) | `system_error` 항목을 `conversationMessages` 끝에 APPEND 한다. 단일 턴(설정 에코 `config.mode: 'single_turn'`)에는 붙이지 않는다. 항목의 `nodeExecutionId` 는 마지막 턴 재시도를 받는 노드(AI 에이전트 · SOP 에이전트)일 때만 싣는다. 에러가 난 노드 실행 행의 ID 는 노드와 상관없이 `rowId` 로 싣는다. **전송 데이터 최상위 `error` 는 문자열(메시지만)이다**([WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md)). 구조화된 에러 객체는 **`payload.output.output.error`** 에만 있고 `output` 이 함께 실리는 두 경로(에러 포트 종료, AI 턴 종료)에서만 닿는다. 그것을 `system_error` 의 `data` 모양으로 옮긴다. 정보 추출기와 SOP 에이전트의 에러 출력 모양은 [정보 추출기 노드 — 출력 구조와 에러 「에러」](../CLE-NODE-AI/CLE-NODE-EXTRACTOR-OUTPUT.md#에러-error) 와 [SOP 에이전트 노드 — 출력과 절차 추적 「출력 케이스」](../CLE-NODE-AI/CLE-NODE-SOP-OUTPUT.md#출력-케이스) 에 있다. 기존 항목은 바꾸지 않는다(Inv-6). 화면의 대화가 다른 노드 실행의 것일 때는 아래 [다른 노드의 대화가 떠 있을 때의 에러](#다른-노드의-대화가-떠-있을-때의-에러)를 따른다 | 에러 인라인 표시 |
| `node.completed`(멀티턴 `port: 'error'` 와 `output.error` 있음) | 위 `node.failed` 와 같다. `system_error` 를 APPEND 하고 에러 정보는 **`output.output.error`** 에서 꺼낸다. 전송 데이터의 `output` 은 노드 출력(`NodeHandlerOutput`) 전체라 도메인 값이 한 겹 아래에 있다([AI 에이전트 노드 출력과 디버그](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT.md) 의 `buildMultiTurnFinalOutput` 에러 종료 형태). 정보 추출기 재개 턴의 LLM 호출 실패는 이 경로로 온다. 엔진이 그 노드 실행을 `completed` 로 마감하기 때문이다([재개 턴 에러 마감 §정보 추출기는 LLM 호출 실패를 턴 결과로 돌려준다](CLE-EXEC-STATE-TURNFAIL.md#정보-추출기는-llm-호출-실패를-턴-결과로-돌려준다), [정보 추출기 노드 — 출력 구조와 에러 「에러」](../CLE-NODE-AI/CLE-NODE-EXTRACTOR-OUTPUT.md#에러-error)). SOP 에이전트의 재개 턴 에러는 `node.failed` 로 온다([SOP 에이전트 노드 — 출력과 절차 추적 「출력 케이스」](../CLE-NODE-AI/CLE-NODE-SOP-OUTPUT.md#출력-케이스)) | 에러 인라인 표시 |

REPLACE 는 배열을 무조건 바꾸는 것이 아니라 **이어받을 값이 정해진 교체**다. Inv-1·Inv-4 를 깨지 않도록 이전 목록의 일부 상태를 보존한다. 이어받는 필드(`toolStatus`, `durationMs`, `error`)는 store 안 `ConversationItem` 의 런타임 필드(`codebase/frontend/src/lib/stores/execution-store.ts`)이고 대화 기록 항목 전송 스키마를 넓힌 것이 아니다. 이어받기는 먼저 도착한 라이브 이벤트 정보를 빈 스냅샷이 덮어쓰지 않게 하려는 규칙이다.

`ai_message` 와 AI 대화 노드의 `waiting_for_input` 으로 대화를 바꿀 때는 어느 노드 실행 행의 메시지를 어디까지 반영했는지 `conversationCoverage` 에 함께 적는다. 소켓이 끊겨 이벤트를 받지 못한 턴은 폴링 응답이나 재연결 스냅샷의 저장된 대화에서 그 뒤의 메시지만 붙인다([실행 화면 복원 규약](CLE-EXEC-HYDRATION.md#저장된-대화의-새-턴)).

노드 출력 래퍼와 도메인 값의 구분은 [노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md) 이 정한다. 위 두 에러 행은 그 계약을 다시 적지 않고 인용한다. 현재 구현의 `use-execution-events.ts` `extractNodeErrorPayload` 는 문자열 `error` 를 보지 않고 `output.output.error` 만 읽는다.

### 다른 노드의 대화가 떠 있을 때의 에러

앞 노드가 넘긴 메시지로 시작한 [첫 턴](../CLE-NODE-AI/CLE-NODE-SOP-CARRY.md#첫-턴)은 입력 대기 없이 돈다. 이 턴이 `ai_message` 없이 에러로 끝나면 화면에는 아직 앞 노드의 대화가 있다. 에러를 붙일 「대화」는 에러가 난 노드의 대화다. 그래서 위 두 에러 행은 화면의 대화가 어느 노드 실행의 것인지 `conversationCoverage` 로 가린다.

| 화면의 대화 | `system_error` 처리 |
| --- | --- |
| 같은 노드 실행의 것이다. 어느 실행의 것인지 모를 때도 같다 | 끝에 APPEND 한다 |
| 같은 노드에서 `failed` 로 끝난 행의 것이다(마지막 턴 재시도) | 끝에 APPEND 한다. 재시도한 행은 그 대화를 이어 간다 |
| 다른 노드 실행의 것이고 에러 출력에 `output.result.messages` 가 있다 | `ai_message` 처럼 이 노드의 메시지로 REPLACE 하고 끝에 APPEND 한다. 그 노드를 결과 상세에서 고른다 |
| 다른 노드 실행의 것이고 에러 출력에 대화가 없다 | 붙이지 않는다. 턴을 시작하기 전의 실패라 오류 탭에 보인다 |

앞 노드의 대화는 사라지지 않는다. 실행 트리에서 그 노드를 고르면 저장된 노드 출력으로 다시 그린다.

### 노드 에러 코드

노드 결과(`NodeResult`)와 노드 상태(`NodeStatusInfo`)에는 에러 메시지 `error` 와 그 코드 `errorCode` 가 있다. `errorCode` 는 화면이 한국어 문구를 고르는 키다. 문구를 고르는 규칙은 [백엔드 문구 매핑](../CLE-UI/CLE-UI-I18N-BACKEND.md#코드와-동적-메시지-매핑-규칙-5) 의 「노드 에러 문구」가 정한다.

- 실시간 노드 이벤트와 REST 스냅샷은 `error` 를 쓸 때 `extractNodeErrorCode` 로 꺼낸 코드를 `errorCode` 에 함께 쓴다. 코드가 없으면 비워 둔다.
- `execution.failed` 를 받으면 `failed` 노드 가운데 `errorCode` 가 비어 있고 `error` 가 실행 에러 메시지와 같은 노드에 실행 에러의 코드를 채운다. 여럿이면 모두 채운다. 실행 에러의 코드가 `ERROR_PORT_FALLBACK` 이면 채우지 않는다. 노드가 낸 코드가 아니라 실행 정책의 코드이기 때문이다.

### store 초기화 정책

`useExecutionStore` 의 실행 단계 액션마다 두 묶음을 따로 초기화한다.

| 묶음 | 대상 필드 |
| --- | --- |
| **입력 대기 UI 초기화** | 사용자 입력 대기 UI 상태: `waitingNodeId`, `waitingFormConfig`, `waitingInteractionType`, `waitingButtonConfig`, `waitingConversationConfig`, `conversationWait`(화면에 띄운 AI 대화 대기의 노드 실행 행과 턴 수), `isWaitingAiResponse`, `selectedConversationItemIndex` |
| **대화 스냅샷 초기화** | `conversationMessages` 배열(라이브 대화 스레드의 store 쪽 권위 사본), `conversationCoverage`(저장된 대화를 화면에 어디까지 반영했는지) |

| 단계 액션 | 입력 대기 UI 초기화 | 대화 스냅샷 초기화 |
| --- | --- | --- |
| `startExecution`(새 실행 시작) | 적용 | 적용(이전 실행의 대화는 의미가 없다) |
| `startHistoryView`(지난 실행 열기), `reset`(store 초기화) | 적용 | 적용(다른 실행의 대화가 남지 않게 한다) |
| `completeExecution`(정상 종료) | 적용 | **적용 안 함, 대화 보존** |
| `failExecution`(실행 실패), `cancelExecution`(실행 취소) | 적용 | **적용 안 함, 대화 보존**(Inv-6) |
| `resumeFromForm`, `resumeFromButtons`, `resumeFromConversation`(입력 대기 해제) | 적용 | 적용 안 함, 대화 진행 중 |
| `resumeFromAiRenderForm`(`render_form` 제출 뒤) | **적용 안 함, 대화·AI 응답 대기 상태 보존** | 적용 안 함, 대화 진행 중 |
| `resumeFromSopConfirmation`(확인 카드 응답 뒤) | **적용 안 함, 대화·AI 응답 대기 상태 보존** | 적용 안 함, 대화 진행 중 |

`failExecution` 과 `cancelExecution` 은 아직 결과를 받지 못한 도구 항목도 같은 액션에서 에러로 닫는다. 실행이 끝난 것을 이벤트 · 폴링 응답 · 스냅샷 · 중지 응답 가운데 무엇으로 알았든 같다.

`resumeFromAiRenderForm` 을 따로 두는 것은 의도한 비대칭이다. `render_form` 제출은 멀티턴 AI 대화 도중의 폼 입력 한 건이 끝난 것이지 입력 대기 자체가 풀린 것이 아니다. `waitingNodeId`, `waitingInteractionType: 'ai_form_render'`, `waitingConversationConfig`, `isWaitingAiResponse: true` 는 보존하고 `waitingConversationConfig.pendingFormToolCall` 만 null 로 비운다(중첩 patch). 그러면 UI 가 폼 페이로드를 `FormSubmittedContent` 로 자연스럽게 바꾸면서 AI 응답 대기 스피너가 유지된다. `resumeFromForm` 처럼 입력 대기 UI 전체를 비우면 서버에서는 대기 중(`result.status !== 'completed'`)인데 대화 미리보기가 라이브에서 완료 분기로 떨어져 타임라인이 null 로 깜빡인다([AI 에이전트 노드](../CLE-NODE-AI/CLE-NODE-AGENT.md) 의 `render_form` 타임라인 인라인 표현).

`resumeFromSopConfirmation` 도 같은 이유로 따로 둔다. 확인 카드 응답은 SOP 에이전트 대화 도중의 응답 한 건이고 다음 턴이 끝나면 노드가 다시 입력을 기다린다. `waitingNodeId`, `waitingInteractionType: 'sop_confirmation'`, `isWaitingAiResponse: true` 와 `waitingConversationConfig` 의 나머지 값은 보존하고 `waitingConversationConfig.pendingConfirmations` 만 null 로 비운다(중첩 patch). 그래서 카드는 내려가고 AI 응답 대기 표시는 유지된다.

두 액션이 내린 카드와 폼, `resumeFromForm` 이 내린 그래프 Form 노드의 폼은 보낸 응답이 실패하면 [보낸 카드 응답과 폼이 실패했을 때](#보낸-카드-응답과-폼이-실패했을-때) 의 규칙으로 다시 띄운다.

store 초기화 정책의 기준은 이 절이다. [에디터 실행과 디버깅](CLE-EXEC-RUN.md) 의 라이프사이클 표는 이 정책을 가리킨다. 두 묶음의 프런트 구현 식별자(상수 이름 등)는 구현 세부라 여기 적지 않는다. 스펙과 코드가 어긋나는 것을 피하려는 것이다.

### 보낸 카드 응답과 폼이 실패했을 때

`resumeFromSopConfirmation` 과 `resumeFromAiRenderForm` 은 서버의 답을 기다리지 않고 카드와 폼을 내린다. 보낸 응답이 실패하면 아래 규칙으로 다시 띄운다. 에디터와 실행 상세 화면이 같게 동작한다. 그래프 Form 노드의 제출(`resumeFromForm`)도 같은 규칙을 쓰고 다른 점은 [그래프 Form 노드의 폼](#그래프-form-노드의-폼) 에 적는다.

| 결과 | 서버 신호 | 카드 · 폼 |
| --- | --- | --- |
| 입력 대기가 아니라는 것 말고 다른 이유로 실패했다 | `INVALID_EXECUTION_STATE` 가 아닌 WebSocket 실패 ack(`VALIDATION_ERROR`, `EXECUTION_INTERNAL_ERROR`, 재개 큐 적재 실패처럼 `errorCode` 가 없는 ack). 422 `INVALID_STATE` 가 아닌 REST 실패 응답 | 다시 띄운다 |
| REST 응답을 받지 못했다(네트워크 에러) | 없음 | 다시 띄운다. 서버가 받았는지는 알 수 없다 |
| 실행이 입력 대기가 아니다. 이미 끝났거나 다음 턴을 처리하는 중이다 | WebSocket `INVALID_EXECUTION_STATE`, REST 422 `INVALID_STATE`. 같은 코드는 대기 노드나 대기 표면이 명령과 맞지 않을 때도 온다([큐 워커 — 재개 큐와 사전 검증 「발행 전 사전 검증」](CLE-EXEC-WORKER-RESUME.md#발행-전-사전-검증)). 카드 응답과 폼 제출에는 노드 ID 가 실리지 않으므로 대기 표면만 검사한다 | 다시 띄우지 않는다 |
| 카드가 낡았다. 요청 건 · 보류 action · 승인 버전이 지금 카드와 다르다 | 실패가 아니다. 서버가 응답을 받고 지금 카드를 새 입력 대기로 보낸다([SOP 에이전트 노드 — 확인 카드와 선택지 「응답」](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#응답)) | 새 입력 대기의 카드를 그린다 |
| WebSocket 명령을 보낸 뒤 ack 를 받지 못했다 | 없음 | 다시 띄우지 않는다. 시간 제한도 두지 않는다 |

소켓이 끊겨 있을 때 누른 응답은 폼 제출과 같은 명령(`execution.submit_form`)이라 REST 로 보낸다([실행 이벤트와 명령](CLE-EXEC-RUN-SYNC.md#실행-이벤트와-명령) 의 「소켓이 끊겼을 때」). 이때는 위 표의 REST 결과를 따른다. 실행 ID 가 없어 보내지 못했으면 카드와 폼을 내리지 않고 고치던 값도 그대로 둔다.

카드와 `render_form` 폼은 실패를 알았을 때 화면이 응답을 보낸 직후 그대로일 때만 다시 띄운다. 같은 실행이 같은 입력 대기 노드에서 기다리고 있고 그 사이 새 입력 대기가 오지 않았어야 한다. 이 조건이 맞지 않으면 카드 · 폼 · 대화 항목을 바꾸지 않고 실패 토스트만 띄운다.

다시 띄울 때는 다음과 같이 한다.

- **카드 · 폼**: `pendingConfirmations` · `pendingFormToolCall` 을 내리기 전 값으로 되돌린다. 카드가 여럿이었으면 모두 되돌린다.
- **고치던 값**: 카드는 수정 칸을 열어 두었으면 연 채로, 고치던 글을 채워 그린다. 폼은 제출한 값을 채워 그린다. 폼의 파일 필드만 비운다. 화면에는 파일 정보만 남아 있어서 파일 선택 칸을 다시 채울 수 없다.
- **보낸 항목**: 보낼 때 대화에 넣은 항목(누른 버튼 이름의 사용자 메시지, 폼 제출 항목)을 뺀다.

다시 띄우지 않는 실패에서는 보낸 항목을 남긴다. AI 응답 대기 표시를 끄고 실패 토스트를 띄우는 것은 다시 띄울 때와 같다. 토스트 문구는 [실행 이벤트와 명령](CLE-EXEC-RUN-SYNC.md#실행-이벤트와-명령) 의 「소켓이 끊겼을 때」 와 [WebSocket 이벤트와 명령](../CLE-API/CLE-API-WS-EVENTS.md) 이 정한다.

새 입력 대기로 온 카드와 폼은 처음 모습으로 그린다. 키가 같은 카드여도 고치던 값을 이어받지 않는다. 새 입력 대기가 폴링 응답이나 재연결 스냅샷으로 와도 같다. 응답에 실린 대기가 새 입력 대기인지는 [실행 화면 복원 규약](CLE-EXEC-HYDRATION.md#같은-노드의-다음-입력-대기) 이 가린다.

이 규칙은 Inv-6 · Inv-7 을 바꾸지 않는다. Inv-7 은 제출한 직후의 상태를 정하고 이 절은 그 제출이 실패한 뒤를 정한다. Inv-6 은 노드나 실행이 실패했을 때 대화를 남기는 규칙이다. 여기서 빼는 것은 보낼 때 화면이 넣은 항목 하나뿐이고 대화 스냅샷은 비우지 않는다.

#### 그래프 Form 노드의 폼

그래프 Form 노드의 폼을 제출하면 입력 대기 UI 를 모두 비우고 실행 중으로 표시한다. 그래서 다시 띄우는 조건과 되돌리는 값이 카드 · `render_form` 폼과 다르다.

- **다시 띄우는 조건**: 같은 실행이고, 그 Form 노드의 실행 행이 아직 끝나지 않았고, 제출한 뒤 다른 입력 대기가 오지 않았어야 한다. 폴링 응답이 같은 노드 실행 행의 폼을 먼저 다시 띄웠으면 그 폼에 제출한 값을 채운다.
- **되돌리는 값**: 실행 상태를 입력 대기로, `waitingNodeId` · `waitingFormConfig` · `waitingInteractionType: 'form'` 을 제출하기 전 값으로 되돌린다. 제출한 값과 보낸 항목은 위와 같게 다룬다.
- **필드별 에러**: 400 `VALIDATION_ERROR` REST 응답의 `details` 에 이 폼의 필드가 있으면 서버가 준 문구를 그 필드 아래에 보인다. 그 필드를 고치면 지운다. WebSocket ack 에는 필드 정보가 없어 토스트만 띄운다.
- **다시 띄우지 않을 때**: 입력 대기가 아니라는 거절이면 보낸 항목을 남긴다. 응답 대기 표시는 다른 입력 대기가 오지 않았을 때만 끈다. 조건이 맞지 않으면 화면을 바꾸지 않고 토스트만 띄운다. 이때 실행 상세 화면은 다음 조회 응답을 한 번 다시 반영한다([실행 이벤트와 명령](CLE-EXEC-RUN-SYNC.md#실행-이벤트와-명령)).

## 변환 함수 계약

두 1차 변환 함수는 **같은 턴의 `ConversationItem` 다중집합으로서 동치**여야 한다.

```text
threadTurnsToConversationItems(turns, ownRow) ⊆ messagesToConversationItems(messages)
```

- 두 쪽의 차이는 **lean 스레드(`includeToolTurns: false`)인 경우에만** 생긴다. 스레드는 `ai_tool` 과 중간 `ai_assistant` 를 뺄 수 있고 messages 에는 항상 모든 항목이 있다.
- 빠진 항목은 `mergeOrphanToolItems(threadItems, prev)` 가 채운다. `prev` 는 직전 `ai_message` 가 채워 둔 messages 기반 스냅샷이다.
- 두 목록의 턴 번호는 다르다. 스레드는 실행 전체의 사용자 메시지로 세고 `prev` 는 노드 실행 하나의 메시지로 센다. 그래서 합치기 전에 `prev` 의 마지막 답과 같은 스레드의 답을 찾아 두 번호의 차이만큼 `prev` 의 번호를 옮긴다.
- 다른 노드 실행의 항목 표시(`isFromOtherRow`)는 동치를 견줄 때 보지 않는다.
- 두 함수의 **공통 불변량**: 같은 턴 안 항목의 부분 순서(user → 중간 assistant → tool → 최종 assistant)를 보존한다.

| 함수 | 입력 | 쓰는 곳 |
| --- | --- | --- |
| `messagesToConversationItems(messages, opts)` | `ai_message.messages[]`(전체 대화 기록) | `handleAiMessage`(라이브), `parseHistoryMessages`(내역 재구성) |
| `threadTurnsToConversationItems(turns, ownRow)` | `conversationThread.turns` 스냅샷과 대기 행의 노드 · 시작 시각 → [표시](#다른-노드-실행의-항목)를 단 항목 | `handleWaitingForInput`(라이브 1차 소스) |
| `mergeOrphanToolItems(threadItems, prev)` | 스레드 항목과 store 이전 목록 → 합친 항목 | `handleWaitingForInput` 안, REPLACE 직전 |
| `appendStoredMessages(prev, applied, outputData)` | store 이전 목록, 반영 판정, 저장된 노드 출력 → 새 턴을 뒤에 붙인 항목. 반영 판정은 `appliedConversationFor` 가 store 의 `conversationCoverage` 와 응답의 노드 실행 행을 견줘 만든다(`all` · `newRow` · `after`) | `applyExecutionSnapshot` 의 대기 분기(REST 응답 · `execution.snapshot`) |
| `mergeRagRetrievalItems(items, ragDeltas)` | 항목과 `meta.turnDebug[]` 의 `TurnRagDelta[]` → 선택한 노드 실행의 답 앞에 🔎 `rag` 항목을 끼운 항목. 기록의 턴 번호는 `ragDeltasByShownTurn` 이 화면의 턴 번호로 바꿔 둔다 | `ResultDetail` 의 항목 배선. 미리보기와 실행 트리 두 화면에 공급하기 직전 |

새 변환 경로를 도입하면 이 표를 갱신하고 위 등가성 정의를 만족하는지 검토한다.

**`mergeRagRetrievalItems` 는 1차 변환이 아니다.** 위 등가성 정의는 같은 턴을 표현하는 두 1차 변환의 관계다. `mergeRagRetrievalItems` 는 `mergeOrphanToolItems` 와 같은 **후처리 병합** 계열이다. 대화 턴을 만들지 않고 보조 관찰성 레인의 🔎 줄을 끼워 넣는다. 그래서 등가성 정의의 양쪽에 들어가지 않고 대신 Inv-9(참조 표면들과 `sources[]` 동일성)가 정합성을 정한다.

**`appendStoredMessages` 도 1차 변환이 아니다.** 저장된 메시지를 항목으로 바꾸는 일은 `parseHistoryMessages` 가 맡고 이 함수는 그 결과에서 새 턴만 골라 붙인다. 화면의 도구 항목을 지우지 않으므로 Inv-2 · Inv-4 를 지킨다.

### 다른 노드 실행의 항목

스레드에는 실행 전체의 대화가 있어서 지금 대기하는 노드 실행 행이 만들지 않은 항목이 섞인다. 변환할 때 이런 항목에 `isFromOtherRow: true` 를 단다. 자기 행의 항목에는 필드를 두지 않는다.

| 스레드의 턴 | 표시 |
| --- | --- |
| `nodeId` 가 대기 노드와 다르다 | 단다 |
| 같은 노드이고 `timestamp` 가 대기 행의 `startedAt` 보다 이르다(반복 안의 앞 회차) | 단다 |
| 같은 노드의 앞 행이 만들었고 대기 행이 그 대화를 이어 간다(마지막 턴 재시도) | 달지 않는다 |
| `nodeId` 가 없거나, 같은 노드인데 대기 행의 `startedAt` 이 없다 | 달지 않는다 |

- **이어 가는 행**: 대기의 메시지(`conversationConfig.messages`, 주입된 메시지 제외)에서 도구를 부르지 않은 AI 답을 센다. 이 수가 대기 행이 시작한 뒤에 같은 노드가 스레드에 쌓은 같은 종류의 답보다 많으면 앞 행의 대화를 이어 간 행이다. 도구를 부른 AI 메시지는 `includeToolTurns` 를 켠 노드만 스레드에 쌓으므로 양쪽에서 모두 뺀다. 두 수가 같아질 때까지 같은 노드에서 `failed` 로 끝난 앞 행을 가까운 것부터 거슬러 간다. 마지막으로 본 앞 행의 `startedAt` 부터 자기 항목으로 본다. 그래서 재시도를 되풀이한 행에서도 첫 행의 답까지 자기 항목이고 반복의 앞 회차는 아니다.
- **합칠 때**: `mergeOrphanToolItems` 는 `prev` 가 다른 행의 대화면 거기서 가져온 항목에 표시를 단다. `appendStoredMessages` 는 새 행의 메시지를 붙일 때 화면에 남긴 앞 행의 항목에 표시를 단다([저장된 대화의 새 턴](CLE-EXEC-HYDRATION.md#저장된-대화의-새-턴)). 마지막 턴을 재시도한 행은 앞 행의 대화를 이어 가므로 앞 행의 에러 줄에만 단다.
- **쓰는 곳**: 검색 기록을 붙일 답을 고를 때 다른 행의 사용자 메시지는 화면의 턴 번호만 올리고 다른 행의 답은 세지 않는다. 주입된 메시지(`isInjected`)의 답도 다른 행의 답으로 본다. 스레드 항목과 `prev` 를 합칠 때는 자기 행의 턴과 다른 행의 턴을 따로 맞춘다. 에러 줄이 고른 행의 것인지도 이 표시로 가린다(아래 「끝난 앞 행」). 응답 · 요청 · LLM 사용량 탭은 자기 행의 호출만 보인다. 말풍선의 모양은 같다.
- **끝난 앞 행**: 대기하는 노드의 끝난 앞 행(반복의 앞 회차 · 재시도하기 전의 행)을 고르면 실시간 대화가 아니라 그 행에 저장된 결과를 그린다. 대화가 에러로 끝나 실시간 대화가 화면에 남아 있을 때도 에러 줄이 고른 행의 것이 아니면 저장된 결과를 그린다. 에러 줄의 `rowId` 가 고른 행과 다르거나 에러 줄에 `isFromOtherRow` 가 있으면 고른 행의 것이 아니다. 다음 행의 턴을 폴링으로 받으면 앞 행의 에러 줄이 표시를 달고 남는다.
- **시각**: 견주는 두 값은 모두 서버가 앱 시각으로 적는다([노드 실행](CLE-EXEC-DATA-MODEL.md#노드-실행)).

## 구현 위치

- `codebase/frontend/src/lib/conversation/conversation-utils.ts` (`isAssistantContentBlank`, `groupToolCallItems`, 변환 함수)
- `codebase/frontend/src/lib/conversation/append-stored-messages.ts` (`appendStoredMessages`)
- `codebase/frontend/src/lib/conversation/node-turns.ts` (노드의 턴을 세고 턴 기록을 맞춘다)
- `codebase/frontend/src/lib/conversation/continues-failed-row.ts` (마지막 턴 재시도의 새 행이 앞 행의 대화를 이어 가는지 판정)
- `codebase/frontend/src/lib/conversation/waiting-thread-items.ts` (대기에 실린 스레드를 화면 항목으로 바꾸기)
- `codebase/frontend/src/lib/stores/execution-store.ts` (`conversationMessages`, `conversationCoverage`, 노드 결과의 `errorCode`, 단계 액션과 초기화)
- `codebase/frontend/src/lib/websocket/use-execution-events.ts` (이벤트별 store 변환)
- `codebase/frontend/src/lib/websocket/apply-execution-snapshot.ts` (스냅샷 · REST 응답의 store 변환)
- `codebase/frontend/src/lib/websocket/use-execution-interaction-commands.ts` (카드 응답 · 폼 제출과 실패 처리)
- `codebase/frontend/src/lib/websocket/execution-event-payload.ts` (`extractNodeErrorCode`, `system_error` 항목)
- `codebase/frontend/src/lib/node-definitions/node-types.ts` (대화 노드 · 마지막 턴 재시도를 받는 노드 판정)

## Rationale

### 에러 줄은 그 노드의 대화에만 붙인다

결정일: 2026-12-26 (NERV Task `CLE-T-JQQC4T`)

전에는 화면에 어느 노드의 대화가 있든 끝에 `system_error` 를 붙였다. 노드마다 입력 대기나 AI 응답을 거쳐 화면의 대화가 바뀐 뒤에 에러가 온다는 전제였다. 이어받은 첫 턴은 둘 다 없이 실패할 수 있어 그 에러가 앞 노드의 대화에 붙었다.

- **기각: 앞 노드의 대화 뒤에 두고 노드 이름만 붙인다**: [다시 시도] 버튼이 앞 노드의 대화 아래에 놓이고 고객 메시지가 어느 노드의 입력이었는지 알 수 없다.
- **기각: 노드가 시작할 때 대화를 비운다**: 대화를 쓰지 않는 노드가 시작해도 앞 대화가 사라진다. 노드나 실행이 실패해도 대화를 비우지 않는다는 Inv-6 과도 맞지 않는다.

### 전송 데이터의 래퍼와 도메인 값을 구분해 적는다

`node.failed` 전송 데이터 최상위 `error` 는 문자열이고 구조화 객체는 `output.output.error` 에만 있다. 예전 규약 문구는 최상위 `error` 를 객체처럼 적었고 그 문구가 그대로 파싱 규칙(`extractNodeErrorPayload`)으로 옮겨져 라이브 경로에서 `system_error` 배너가 한 번도 뜨지 않는 결함이 생겼다(2026-08-24 발견). 스펙 문장이 곧 파싱 규칙으로 옮겨 적히는 자리라는 증거다. 그래서 이 문서는 래퍼와 도메인 값을 구분해 적고 그 구분의 기준은 [노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md) 을 인용한다.

### 실패한 카드 응답과 폼 제출은 고치던 값까지 다시 띄운다

결정일: 2026-12-20 (NERV Task `CLE-T-HTCA4X`)

전에는 보낸 응답을 서버가 거절해도 토스트만 뜨고 카드와 고치던 값이 사라졌다. 서버는 그 카드를 계속 기다리는데 화면에는 답할 곳이 없었다. 폴링과 재연결 스냅샷은 이미 띄운 입력 대기를 다시 채우지 않아서 기다려도 카드가 돌아오지 않았다.

- **입력 대기가 아니라는 거절만 뺀다**: 실행이 끝났거나 다음 턴을 처리하는 중이면 다시 눌러도 같은 이유로 거절된다. 대기 표면이 명령과 맞지 않는 거절도 같은 코드로 오고 다시 눌러도 결과가 같다. 다음 턴이 카드를 남기면 새 입력 대기로 온다. 그 밖의 실패는 다시 누르면 될 수 있다. 에러 코드를 하나씩 고르지 않고 이 거절 하나만 빼면 코드가 없는 ack 와 나중에 늘어날 코드에도 같은 규칙이 적용된다.
- **접수 여부를 모르는 네트워크 에러에서도 다시 띄운다**: 서버가 받았다면 곧 새 입력 대기가 와서 카드와 폼을 바꾼다. 그 전에 카드 응답을 다시 보내도 같은 action 이 두 번 실행되지 않는다. 보류 중인 카드가 없거나 키가 다르면 실행하지 않는다([SOP 에이전트 노드 — 확인 카드와 선택지 「응답」](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#응답)). `render_form` 폼은 워커가 첫 제출을 이어 받기 전에 다시 내면 같은 값이 일반 메시지로 한 번 더 들어갈 수 있다. 그래도 입력한 값을 모두 잃는 것보다 낫다고 보았다. 다시 보낼지는 토스트를 본 사용자가 정하고 자동으로 다시 보내지 않는다.
- **보낸 항목을 뺀다**: 남기면 대화 기록에 없는 「확정」 이 화면에만 남고 다시 누르면 같은 메시지가 두 번 보인다. 웹채팅 위젯이 실패한 메시지의 말풍선을 거두는 것과 같은 이유다([웹채팅 위젯 — 대화 상태](../CLE-WEBCHAT/CLE-WEBCHAT-WIDGET-STATE.md#명령이-실패하면-보낸-입력을-되돌리고-사용자가-다시-보낸다)).
- **ack 를 받지 못하면 그대로 둔다**: 명령이 서버에 닿았는지 알 수 없다. 재연결 스냅샷이 입력 대기여도 워커가 이어 받기 전의 상태일 수 있어 근거가 되지 않는다. 웹채팅 위젯도 시간이 지났다고 카드 버튼을 다시 켜지 않는다([웹채팅 구조 「SOP 확인 카드와 선택지」](../CLE-WEBCHAT/CLE-WEBCHAT-ARCH.md#sop-확인-카드와-선택지)). 확인 카드와 `render_form` 폼은 실행 상세 화면을 새로 열면 저장된 입력 대기에서 다시 그려진다.
- **`render_form` 폼도 같은 규칙을 쓴다**: 카드와 같은 명령(`execution.submit_form`)을 쓰고 보낸 직후 폼을 내리는 구조도 같다. 잃는 값은 폼이 더 많다.
- **웹채팅 위젯과 다른 점**: 위젯은 카드를 둔 채 버튼만 끈다. 에디터는 카드를 내리는 지금 동작을 유지하고 실패했을 때만 되돌린다. 성공했을 때의 화면은 바뀌지 않는다. 입력 대기가 아니라는 거절(`409 STATE_MISMATCH`)에서 위젯은 상태를 다시 조회해 화면을 맞춘다. 에디터는 카드를 다시 띄우지 않고 다음 실행 이벤트나 폴링 응답을 따른다.
- **그래프 Form 폼에도 같은 규칙을 쓴다**(2026-12-24, NERV Task `CLE-T-RVMRYB`): 전에는 실패하면 토스트만 뜨고 폼이 내려간 채로 남았다. 폴링이 도는 화면에서는 다음 응답에 빈 폼이 다시 떠서 적은 값을 잃었고, 소켓이 이어진 에디터에서는 폼이 돌아오지 않았다. 네트워크 에러 뒤 다시 제출했는데 서버가 첫 제출을 이미 처리했으면 대개 입력 대기가 아니라는 거절이 온다. 그 사이 다음 노드도 폼을 기다리면 다시 낸 값이 그 폼의 제출이 될 수 있다. 제출 명령에 노드 ID 가 없어 서버가 가리지 못한다. 같은 대화 안에 머무는 `render_form` 폼보다 영향이 크지만 자동으로 다시 보내지 않고 사용자가 실패 토스트를 보고 직접 다시 낼 때만 생기므로 알려진 한계로 받아들인다. **기각: 다음 폴링 응답까지 기다렸다가 값만 채우는 안.** 폴링이 없는 화면에서는 폼이 돌아오지 않는다.
