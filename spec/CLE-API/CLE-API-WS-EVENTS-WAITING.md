---
id: "CLE-API-WS-EVENTS-WAITING"
title: "WebSocket 이벤트와 명령 — 입력 대기 이벤트"
type: "design"
version: 14
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-API-WS-EVENTS"
ancestors: ["CLE-VISION", "CLE-API", "CLE-API-WS-EVENTS"]
area: "CLE-API"
content_hash: "a9e8aafd9b296eb32b1a1b7ff8005f986f98b017c64f6218a222a254a8bff084"
read_as: "approved_fallback"
task: "CLE-T-4EGBWV"
source_paths: []
mirror_sha256: "6223939bb51f4e56a0ce2058007acb64c413cb884a07f78475753fdd900d3ec7"
etag: "sha256-f2b5e8c087bc3f3e93b923fa762aa732fc8d49273f4892bf7af90d2db2faf830"
---
> 구현 상태: 구현됨 · 상위: [WebSocket 이벤트와 명령](CLE-API-WS-EVENTS.md)

## 개요

이 문서는 [WebSocket 이벤트와 명령](CLE-API-WS-EVENTS.md) 의 하위 문서로 입력 대기 이벤트 `execution.waiting_for_input` 의 대기 표면별 payload, wire 필드 주의, 대화 스레드 스냅샷을 정한다. AI 에이전트 멀티턴의 턴 이벤트는 [WebSocket 이벤트와 명령 — AI 대화 턴 이벤트](CLE-API-WS-EVENTS-AITURN.md) 가 정한다. SOP 에이전트 노드의 확인 카드 · 선택지 대기도 이 문서가 정한다.

## 4. 입력 대기 이벤트 상세 (`execution.waiting_for_input`)

원문 §4 의 번호를 그대로 쓴다. §4.1~§4.4 와 §4.6 은 [WebSocket 이벤트와 명령 — AI 대화 턴 이벤트](CLE-API-WS-EVENTS-AITURN.md) 에 있다.

`interactionType`(대기 표면, `WaitingInteractionType`) 필드로 Form 노드, 버튼 Presentation 노드, AI 에이전트 멀티턴, SOP 에이전트 노드를 가른다. 엔진 값은 다섯 개다. `ai_form_render` 와 `sop_confirmation` 은 외부 세 경로(상태 조회 · SSE · 알림 웹훅)에서 `ai_conversation` 으로 합친다([엔진 다섯 값과 외부 세 값](../CLE-IX/CLE-IX-TYPES.md#엔진-다섯-값과-외부-세-값)).

**실제 wire 필드 이름 주의 (fanout 봉투)**: 아래 JSON 은 논리 구조 표기다.

- 서버가 보내는 평면 wire 는 대기 노드 ID 를 `nodeId` 가 아니라 **`waitingNodeId`**(대기 노드 ID)로 싣고 `waitingNodeType`·`waitingNodeLabel`·`nodeExecutionId`·`startedAt`(에디터 타임라인 관측용)을 평면으로 합친다.
- Form·AI·SOP 노드 설정은 최상위 `formConfig`·`conversationConfig` 가 아니라 **`nodeOutput`** 안에 중첩된다(예: `nodeOutput.conversationConfig`, SOP 확인 카드는 `nodeOutput.conversationConfig.pendingConfirmations`). `buttons` 는 최상위 `buttonConfig` 를 유지한다.
- 이 fanout 봉투는 내부 WebSocket store 와 EIA SSE 스트림이 함께 쓴다. 단 `nodeOutput`(과 `buttonConfig.nodeOutput`)의 키 집합은 함께 쓰지 않는다. 외부로 나가는 복제본에만 fail-closed 허용 목록이 걸려 엔진 내부 필드(`_retryState` 등)가 빠진다(2026-08-23). AI 노드의 `config` 와 대화 기록의 시스템 메시지도 그 복제본에서만 빠진다([실행 표면 §3.13](CLE-API-EGRESS-SURFACE.md#313-외부로-나가는-ai-노드의-설정과-시스템-메시지)). 내부 WebSocket 은 원문 그대로다. `execution.node.*` 의 `envelope.output` 도 2026-08-24 에 같은 목록으로 닫혔다. 허용 목록 표는 [응답 자격 증명 마스킹](CLE-API-EGRESS.md) 이 정본이다.
- **외부 클라이언트가 읽는 필드 매핑의 기준은 [EIA 수신 API와 SSE](../CLE-IX/CLE-EIA-INBOUND.md)**(와 위젯 파서 `parseWaitingForInput`)다. WebSocket 내부 부가 식별자(`waitingNodeType`, `waitingNodeLabel`, `nodeExecutionId`, `startedAt`)는 이 절이 정한다. 발행 기준은 `form-interaction`·`button-interaction`·`ai-turn-orchestrator` 서비스의 `emitExecution(EXECUTION_WAITING_FOR_INPUT, …)` 이다.

**Form 노드 (`interactionType: "form"`)**

```json
{
  "type": "execution.waiting_for_input",
  "payload": {
    "executionId": "uuid",
    "nodeId": "uuid",
    "nodeType": "form",
    "interactionType": "form",
    "formConfig": {
      "title": "Approval Request",
      "description": "Please review...",
      "fields": [ ... ],
      "submitLabel": "Submit",
      "timeout": 300
    }
  }
}
```

**버튼 Presentation 노드 (`interactionType: "buttons"`)**

```json
{
  "type": "execution.waiting_for_input",
  "payload": {
    "executionId": "uuid",
    "nodeId": "uuid",
    "nodeType": "carousel",
    "interactionType": "buttons",
    "buttonConfig": {
      "buttons": [
        { "id": "uuid-1", "label": "승인", "type": "port", "style": "primary" },
        { "id": "uuid-2", "label": "상세보기", "type": "link", "url": "https://...", "style": "outline" }
      ],
      "nodeOutput": {
        "config": { "items": [ "..." ], "buttonConfig": { "...": "..." } },
        "output": { "items": [ "..." ] },
        "status": "waiting_for_input"
      }
    }
  }
}
```

| 필드 | 설명 |
|------|------|
| `interactionType` | `form`: Form 노드. `buttons`: 버튼이 설정된 Presentation 노드. `ai_conversation`: AI 에이전트 멀티턴 일반 대화와 SOP 에이전트 노드의 확인 카드 밖 대기. `ai_form_render`: AI 에이전트가 `render_form` 도구로 사용자 폼 제출을 기다림. `sop_confirmation`: SOP 에이전트 노드가 확인 카드를 보이고 기다림. `ai_form_render` 와 `sop_confirmation` 은 `ai_conversation` 의 하위 상태이고 외부 세 경로에서는 `ai_conversation` 으로 합친다. 값 집합의 기준은 [인터랙션 타입 레지스트리](../CLE-IX/CLE-IX-TYPES.md) |
| `formConfig` | **`interactionType = form` 한정** 최상위 필드. 그래프 Form 노드의 폼 설정. `ai_form_render` 는 최상위에 없고 `conversationConfig.pendingFormToolCall.formConfig` 에 중첩된다(아래 행). 화면이 폼 출처를 한 위치에서 읽게 한다 |
| `buttonConfig` | `interactionType = buttons` 일 때 있다. 버튼 정의와 노드 렌더링 출력(`{ buttons, nodeOutput }`). 버튼을 누를 때까지 제한 없이 기다리며 타임아웃 필드가 없다([Presentation 노드 공통](../CLE-NODE-PRES/CLE-NODE-PRES-COMMON.md)) |
| `buttonConfig.nodeOutput` | 노드의 구조화 출력(노드 출력 `{ config, output, meta?, port?, status }`). 클라이언트가 콘텐츠와 버튼을 함께 보인다. 노드 종류는 상위 `payload.nodeType` 으로 식별하고 `nodeOutput` 에 `type` 판별자 래퍼를 두지 않는다([노드 출력 규약](../CLE-NODE/CLE-NODE-OUTPUT.md)). `nodeOutput.nodeType` 도 이 금지 대상이다(아래) |
| `conversationConfig` | `interactionType ∈ {ai_conversation, ai_form_render, sop_confirmation}` 일 때 있다. AI 에이전트 멀티턴 대화 설정. SOP 에이전트 노드도 같은 자리에 대화 필드와 카드 · 선택지를 싣는다(아래 「SOP 에이전트 노드」) |
| `nodeOutput.meta.turnDebug` | `interactionType ∈ {ai_conversation, ai_form_render, sop_confirmation}` 일 때 있다. **지금까지 쌓인 턴 기록 전체**다. `_resumeState` 의 누적치를 `meta.*` 로 펼쳐 실행 결과 화면의 참조·LLM 사용량 탭이 **대기 중에도** 동작하게 한다(`_resumeState` 자체는 시스템 프롬프트·`llmConfigId` 같은 내부 필드를 담아 클라이언트로 보내지 않는다). 항목 형태: `{ turnIndex, ragSources[], ragDiagnostics?, llmCalls?, toolCalls?, totalDurationMs? }`. 남기는 턴과 크기는 [멀티턴 기록의 보관 범위](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-DEBUG.md#멀티턴-기록의-보관-범위) 를 따른다. **소비 경계**: `ragSources` 는 대화 미리보기의 보조 관측 레인(🔎 `rag` 행, 📚 칩)도 쓸 수 있고([대화 스레드](../CLE-IX/CLE-IX-THREAD.md)), **`llmCalls` 는 디버그 탭 전용**(원본 요청·응답)이다. AI 에이전트의 발행 기준은 `ai-turn-orchestrator.service.ts` 의 `buildConversationMetaFromResumeState` 이고 내역 대응물은 영속된 `outputData.meta` 다. 두 표면이 같은 형태라 화면이 분기하지 않는다. SOP 에이전트 노드의 항목은 `{ turnIndex, llmCalls, totalDurationMs }` 이고 `toolCalls` · `ragSources` · MCP 진단이 없다([SOP 에이전트 노드 — 출력과 절차 추적](../CLE-NODE-AI/CLE-NODE-SOP-OUTPUT.md)) |
| `conversationConfig.pendingFormToolCall` | **`interactionType = ai_form_render` 한정**. 형태 `{ toolCallId: string, formConfig: object }`. `toolCallId` 는 화면이 렌더할 폼 페이로드를 찾는 매칭 키다(제출 때 클라이언트가 되돌려 보내는 필드가 아니다. `submit_form` payload 는 `{ executionId, formData }` 뿐이고 서버가 보관한 값으로 맞춘다). `formConfig` 는 LLM 페이로드에 `presentationTools[*].defaults` 를 덮어쓴 결과(Form 노드 입력 스키마 형태)다. 화면의 `AssistantPresentationsBlock` 이 assistant 턴의 `presentations[*]` 중 `payload.toolCallId === pendingFormToolCall.toolCallId` 인 폼 페이로드를 입력 가능한 `DynamicFormUI` 로 렌더한다([AI 에이전트 노드](../CLE-NODE-AI/CLE-NODE-AGENT.md)) |
| `conversationConfig.pendingConfirmations` | **`interactionType = sop_confirmation` 한정**. 확인 카드 목록 `SopPendingConfirmation[]`. 카드를 보여 준 요청 건이 여럿이면 요청 건을 만든 순서로 모두 싣는다. 형태의 정본은 [SOP 에이전트 노드 — 확인 카드와 선택지](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#확인-카드) |
| `conversationConfig.pendingChoices` | SOP 에이전트 노드의 대기에서 선택지가 있을 때만 있다. 카드가 없으면 `ai_conversation`, 카드와 함께 있으면 `sop_confirmation` 대기에 실린다. 선택지 목록 `SopPendingChoice[]`. 형태의 정본은 [SOP 에이전트 노드 — 확인 카드와 선택지](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#선택지) |

**`nodeOutput.nodeType` 에 대해 (2026-08-24)**: 엔진은 `nodeType` 을 `nodeOutput` 안에 넣지 않는다. `nodeOutput` 안의 `nodeType` 은 값 공간이 `chart`·`table`·`carousel` 로 payload 의 노드 종류와 같다. 즉 Rationale "`buttonConfig` 예시 정정" 의 `nodeOutput` 판별자 폐지 결정이 "상위에서 이미 식별되므로 불필요하고 중복" 이라며 기각한 바로 그 판별자다.

| 층 | 상태 |
|---|---|
| 엔진(발행·영속) | `nodeOutput` 안에 `nodeType` 을 **넣지 않는다**(`nodeOutput` 판별자 폐지 규칙을 지킨다). `nodeType:` 대입은 모두 봉투 수준이고 실 DB 조회(e2e 285건, `node_execution.output_data` object 84행)에서도 최상위 `nodeType` 은 0행이다 |
| 채팅 채널 렌더러 | `nodeOutput?.nodeType` 을 **읽는다**(프로바이더 셋). 옛 평탄 형태를 만나도 죽지 않으려는 방어적 읽기다 |
| fanout 허용 목록 | `nodeType` 을 통과 목록에 둔다. 그 방어를 깨지 않으려는 예방적 허용이지 계약 편입이 아니다 |

읽는 쪽이 있다고 넣어도 된다는 뜻은 아니다. 새 코드가 `nodeOutput.nodeType` 을 **쓰는** 것은 여전히 `nodeOutput` 판별자 폐지 규칙을 어긴다. 노드 종류를 읽어야 하면 봉투 쪽을 쓰되 소비자에 따라 갈린다.

- **내부(에디터 WebSocket 타임라인)**: 입력 대기 이벤트의 실제 wire 필드 `waitingNodeType`.
- **외부 클라이언트(SSE, 채팅 채널, SDK)**: **`interactionType` 으로 분기한다.** [External Interaction API](../CLE-IX/CLE-EIA.md) 는 `node.type` 에 외부 소비 매핑이 없고 `waitingNodeType` 은 WebSocket 내부 부가 식별자라고 정한다.

**AI 에이전트 멀티턴 노드 (`interactionType: "ai_conversation"`)**

```json
{
  "type": "execution.waiting_for_input",
  "payload": {
    "executionId": "uuid",
    "nodeId": "uuid",
    "nodeType": "ai_agent",
    "interactionType": "ai_conversation",
    "conversationConfig": {
      "message": "안녕하세요! 무엇을 도와드릴까요?",
      "messages": [
        { "role": "user", "content": "[from Template] clicked: 시작", "source": "injected" },
        { "role": "user", "content": "첫 번째 사용자 메시지", "source": "live" },
        { "role": "assistant", "content": "안녕하세요! 무엇을 도와드릴까요?", "source": "live" }
      ],
      "turnCount": 1,
      "maxTurns": 20
    }
  }
}
```

사용자 메시지 전송(`execution.submit_message`)과 대화 종료 요청(`execution.end_conversation`)의 payload 는 [실행 제어 명령](CLE-API-WS-EVENTS-COMMANDS.md#2-실행-제어-명령-client--server) 표에 있다.

**SOP 에이전트 노드 (`interactionType: "sop_confirmation"` · `"ai_conversation"`)**

SOP 에이전트 노드는 두 표면으로 기다린다. 확인 카드를 보일 때는 `sop_confirmation` 이고 그 밖의 대기는 `ai_conversation` 이다. 발행 위치는 AI 대화 대기와 같은 `AiTurnOrchestrator` 의 입력 대기 발행이다. 대기 표면 값은 SOP 에이전트 핸들러의 턴 결과로 정한다([처리 분기 매트릭스](../CLE-IX/CLE-IX-TYPES.md#처리-분기-매트릭스)).

- 두 표면 모두 `conversationConfig` 에 대화 필드(`message` · `messages` · `turnCount`)를 싣는다. 이름과 형식은 AI 에이전트 멀티턴과 같다. 값은 노드 출력 `output.result` 의 같은 이름 필드다([SOP 에이전트 노드 — 출력과 절차 추적](../CLE-NODE-AI/CLE-NODE-SOP-OUTPUT.md)).
- 첫 진입 대기는 `ai_conversation` 이고 `message` 가 빈 문자열이며 `turnCount` 가 0 이다.
- 확인 카드는 `conversationConfig.pendingConfirmations` 에 싣는다. 형태는 `SopPendingConfirmation` 이다.
- 승인 대기([SOP 승인 요청 「고객에게 보이는 것」](../CLE-SOP/CLE-SOP-APPROVAL.md#고객에게-보이는-것))도 `sop_confirmation` 으로 기다린다. 카드의 `allowedDecisions` 가 받을 수 있는 응답을 알리고 이때는 취소만 받는다.
- 선택지는 `conversationConfig.pendingChoices` 에 싣는다. 형태는 `SopPendingChoice` 이다. 카드 없이 선택지만 있으면 표면을 바꾸지 않고 `ai_conversation` 으로 기다린다.
- 카드와 선택지가 한 턴에 함께 있으면 `sop_confirmation` 으로 기다리고 `pendingConfirmations` · `pendingChoices` 를 함께 싣는다.

```json
{
  "type": "execution.waiting_for_input",
  "payload": {
    "executionId": "uuid",
    "nodeId": "uuid",
    "nodeType": "sop_agent",
    "interactionType": "sop_confirmation",
    "conversationConfig": {
      "message": "아래 내용으로 반품을 접수하시겠습니까?",
      "messages": [ "..." ],
      "turnCount": 3,
      "pendingConfirmations": [
        {
          "caseId": "c-1",
          "actionId": "a-3",
          "version": 12,
          "procedureName": "반품 접수",
          "actionKind": "create",
          "level": "confirm",
          "summary": "주문 A1001 의 상품을 하자 사유로 반품 접수합니다.",
          "values": [
            { "name": "주문번호", "label": "주문 번호", "value": "A1001", "source": "api", "aiGenerated": false, "needsCheck": false, "editable": false },
            { "name": "반품사유", "label": "반품 사유", "value": "하자", "source": "user-classified", "aiGenerated": true, "needsCheck": false, "editable": true }
          ]
        }
      ]
    }
  }
}
```

선택 대기의 `conversationConfig` 일부다.

```json
{
  "message": "교환과 반품 가운데 어느 쪽으로 도와드릴까요?",
  "turnCount": 1,
  "pendingChoices": [
    {
      "caseId": "c-2",
      "options": [
        { "procedureId": "proc.exchange.create", "label": "교환 신청" },
        { "procedureId": "proc.return.create", "label": "반품 신청" }
      ]
    }
  ]
}
```

응답 경로는 다음과 같다.

- 카드 응답은 `execution.submit_form` 으로 보낸다. `formData` 의 필드와 재개 페이로드는 [SOP 에이전트 노드 — 확인 카드와 선택지](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#응답)가 정한다.
- 카드를 기다리는 동안에도 `execution.submit_message` 를 받는다. 메시지는 보통 턴으로 처리된다.
- 선택지 버튼은 문구를 `execution.submit_message` 로 보낸다. 문구가 선택지와 같으면 노드가 고르기 응답으로 바꾼다([선택지](../CLE-NODE-AI/CLE-NODE-SOP-CARD.md#선택지)).

표면 값은 받는 쪽에 따라 다르다.

| 받는 쪽 | `sop_confirmation` 대기의 `interactionType` | 카드 위치 |
|---|---|---|
| 내부 WebSocket(에디터) | `sop_confirmation` 그대로 | `nodeOutput.conversationConfig.pendingConfirmations` |
| EIA 상태 조회 · SSE · 알림 웹훅 | `ai_conversation` 으로 합친다 | `nodeOutput.conversationConfig.pendingConfirmations` · `pendingChoices`. 상태 조회는 `context.nodeOutput` 아래다 |
| 채팅 채널 디스패처(서버 안 소비자) | `sop_confirmation` 그대로 | 어댑터가 받는 대기 이벤트 |

- 외부 세 경로의 합침 규칙은 [엔진 다섯 값과 외부 세 값](../CLE-IX/CLE-IX-TYPES.md#엔진-다섯-값과-외부-세-값)이, 외부 필드 매핑은 [EIA 수신 API와 SSE](../CLE-IX/CLE-EIA-INBOUND.md)가 정한다. 두 키의 외부 위치는 [EIA 수신 API — 상태 조회](../CLE-IX/CLE-EIA-INBOUND-STATUS.md)와 [EIA 알림 웹훅 — 이벤트와 payload](../CLE-IX/CLE-EIA-NOTIFY-EVENTS.md)에도 적혀 있다.
- 채팅 채널이 다섯 값을 받는 규칙은 [서버 안 소비자: 채팅 채널](../CLE-IX/CLE-IX-TYPES.md#서버-안-소비자-채팅-채널)에 있다.
- 외부 복제본의 `nodeOutput` 허용 목록에 `pendingConfirmations` · `pendingChoices` 를 두는 규칙은 [응답 자격 증명 마스킹](CLE-API-EGRESS.md)이 정한다.
- 도구 호출은 `turnDebug` 에 없고 추적 이벤트 `execution.sop_trace` 로 온다. 이 이벤트는 내부 WebSocket 전용이다([WebSocket 이벤트와 명령](CLE-API-WS-EVENTS.md)).

### 4.5 대화 스레드 스냅샷 (`conversationThread`)

`conversationThread` 는 모든 대기 표면(`form`, `buttons`, `ai_conversation`, `ai_form_render`, `sop_confirmation`)의 payload 에 선택적으로 실린다. 화면의 라이브 대화 패널이 워크플로우 실행 도중 쌓이는 대화 스레드를 보일 때 쓴다.

```json
{
  "type": "execution.waiting_for_input",
  "payload": {
    "executionId": "uuid",
    "nodeId": "uuid",
    "interactionType": "ai_conversation",
    "conversationConfig": { },
    "conversationThread": {
      "id": "default",
      "nextSeq": 4,
      "turns": [
        { "seq": 0, "nodeId": "...", "nodeType": "form", "source": "presentation_user", "text": "name=Alice", "timestamp": "..." },
        { "seq": 1, "nodeId": "...", "nodeType": "ai_agent", "source": "ai_user", "text": "주문 상태 확인해줘", "timestamp": "..." },
        { "seq": 2, "nodeId": "...", "nodeType": "ai_agent", "source": "ai_assistant", "text": "어떤 주문 번호인가요?", "timestamp": "..." },
        { "seq": 3, "nodeId": "...", "nodeType": "ai_agent", "source": "ai_user", "text": "ORD-12345", "timestamp": "..." }
      ],
      "totalChars": 142
    }
  }
}
```

| 필드 | 설명 |
|------|------|
| `conversationThread.id` | v1 은 늘 `"default"` |
| `conversationThread.nextSeq` | 다음 항목에 붙을 순번. 평소에는 `turns.length` 와 같고 저장 상한 때문에 오래된 항목을 지운 뒤에는 더 클 수 있다(순번을 다시 쓰지 않으려고). [도구 항목을 뺀](../CLE-IX/CLE-IX-THREAD-STORE.md#외부-사본에는-도구-항목을-싣지-않는다) 외부 사본에서도 더 클 수 있다. 클라이언트는 `turns.length` 로 순번을 추정하지 않는다. 기준은 [대화 스레드](../CLE-IX/CLE-IX-THREAD.md) |
| `conversationThread.turns[i]` | 대화 기록 항목(`ConversationTurn`). 형태 기준은 [대화 스레드](../CLE-IX/CLE-IX-THREAD.md) |
| `conversationThread.totalChars` | 누적 글자 수(상한 판정용 빠른 경로. 외부 사본에서는 뺀 도구 항목의 글자 수도 들어 있다. 클라이언트는 표시할 때 무시해도 된다) |

Background 본문에는 따로 떨어진 대화 스레드가 있다. 메인 흐름의 `execution.waiting_for_input` payload 에는 Background 본문의 항목이 들어가지 않는다([대화 스레드](../CLE-IX/CLE-IX-THREAD.md)).

## Rationale

### `buttonConfig` 예시 정정: 타임아웃 제거와 `nodeOutput` 판별자 폐지 (C2·C3)

결정일: 2026-06-03

초기 §4 `buttonConfig` 예시는 `timeout: 300`·`timeoutAction: "cancel"` 과 `nodeOutput: { "type": "carousel", ... }` 를 담았다. 둘 다 다른 기준과 모순되는 낡은 예시였다.

- **C2 타임아웃 제거**: [Presentation 노드 공통](../CLE-NODE-PRES/CLE-NODE-PRES-COMMON.md) 은 버튼 클릭까지 "외부 취소·종료 외에는 제한 없이 대기" 를 정하고 엔진(`waitForButtonInteraction`)도 타이머 없이 무한 대기한다(`timeoutAction` 은 코드에 없다). 예시의 두 필드만 낡았으므로 지웠다. 기각한 대안: 공통 규약에 타임아웃 정책을 정식으로 들이기. 현 구현과 다른 문서가 모두 무제한 대기라 기각했다.
- **C3 `nodeOutput` 판별자 폐지**: 노드 출력 규약의 `type` 판별자 래퍼 금지에 따라 엔진은 `buttonConfig.nodeOutput` 으로 노드 출력(`{ config, output, meta?, port?, status }`)을 그대로 싣는다(`nodeOutputForEvent = structured ?? flatNodeOutput`). 노드 종류는 상위 `payload.nodeType` 으로 이미 식별되므로 `nodeOutput` 안의 `type` 판별자는 불필요하고 중복이다. 예시를 실제 다섯 필드 구조로 바꿨다. 기각한 대안: `nodeOutput` 전용 스키마를 따로 적기. 판별자 래퍼 금지와 충돌해 기각했다.
- 2026-08-24: `nodeOutput.nodeType` 을 "렌더 서브타입" 으로 따로 보는 구분은 코드에 없고 폐지한 `nodeOutput` 판별자를 되살리는 해석이라 §4 의 층별 사실 표로 적었다. 외부 클라이언트용 노드 종류는 EIA 정책에 맞춰 소비자별로 갈라 적었다.

### 입력 대기 wire 필드: 예시를 다시 쓰지 않고 주의 문구와 소유 분리로

결정일: 2026-07-14

§4 JSON 예시(`nodeId`, 최상위 `formConfig`·`conversationConfig`)는 논리 구조 표기인데 실제 fanout wire 는 `waitingNodeId` 와 `nodeOutput` 중첩이라 어긋나 있었다. JSON 전체를 실제 wire 로 바꾸지 않고(가독성 저하, 두 문서 불일치) 머리에 wire 필드 주의 문구를 두었다. 메시지 형식 절과 EIA 쪽이 이미 쓰던 방식이다. 전체 매핑을 세 문서에 복제하지 않도록 외부 소비 매핑은 EIA 쪽에, WebSocket 내부 부가 식별자는 §4 에 두었다. EIA 쪽 서술은 외부 소비 필드만 다루도록 범위를 좁혔으므로 "전체 기준" 으로 올리지 않았다.

2026-08-13 갱신: 채널별 봉투의 일반 규칙은 [EIA 알림 웹훅](../CLE-IX/CLE-EIA-NOTIFY.md) 으로 올라갔고 입력 대기 쪽에는 필드 이름 매핑만 남았다. 종결 셋은 WebSocket 전용 부가 필드가 없어 단일 기준으로 모였다. 같은 규칙이 입력에 따라 다른 결론을 낸 것이지 번복이 아니다.

### `ai_form_render` 의 `formConfig` 위치를 하나로 모은 이유

`formConfig` 최상위 필드는 그래프 Form 노드(`interactionType: 'form'`)의 폼 설정을 싣는 자리다. AI 에이전트 멀티턴의 `render_form` 블로킹 흐름에서는 `interactionType: 'ai_form_render'` 의 폼 페이로드를 `conversationConfig.pendingFormToolCall.formConfig` 에 중첩한다(`execution-engine.service.ts` 발행, 프론트엔드도 같은 위치에서 읽는다). 화면이 폼 출처를 한 위치에서 읽게 하려는 것이고 [대화 미리보기](../CLE-EXEC/CLE-EXEC-PREVIEW.md) 의 store 변환 표와 맞는다. `pendingFormToolCall.formConfig` 로 중첩하면 `toolCallId` 와 함께 하나의 원자 단위로 운반돼 뜻이 분명하다. 근거는 [AI 에이전트 노드](../CLE-NODE-AI/CLE-NODE-AGENT.md) 의 `render_form` 타임라인 인라인 표현 절이다.

### 대기 이벤트마다 `turnDebug` 누적 기록을 모두 싣는다

결정일: 2027-01-02

대기 이벤트는 턴마다 지금까지의 `meta.turnDebug` 를 모두 싣는다. 새 턴의 기록만 보내는 안을 검토하면서 `WebsocketService` 가 내부 채널로 보내는 이벤트의 JSON 길이를 쟀다. 시스템 프롬프트는 2,000자, 질문은 60자, 답은 200자다.

| 턴 | 도구를 쓰지 않는 대화 | 그중 `turnDebug` | 턴마다 지식 저장소를 한 번 검색하는 대화 | 그중 `turnDebug` |
| --- | --- | --- | --- | --- |
| 10 | 37,592자 | 33,757자 | 261,516자 | 230,108자 |
| 20 | 106,887자 | 99,822자 | 381,523자 | 317,096자 |
| 40 | 279,697자 | 266,172자 | 514,581자 | 380,982자 |
| 80 | 303,431자 | 276,986자 | 680,431자 | 407,573자 |

LLM 호출 기록마다 그때까지의 대화가 통째로 들어가서 처음에는 턴 수보다 빠르게 는다. [멀티턴 기록의 보관 범위](../CLE-NODE-AI/CLE-NODE-AGENT-OUTPUT-DEBUG.md#멀티턴-기록의-보관-범위) 에 닿은 뒤로는 완만하게 는다. 크기의 대부분은 그 보관 범위가 정한 상한 안에 있으므로 지금처럼 모두 싣는다.

- 기각한 대안은 새 턴의 기록만 싣고 화면이 이어 붙이는 안이다. 소켓이 끊긴 사이 지나간 턴은 빠진다. 화면을 늦게 연 사용자에게는 앞 턴의 기록이 없다. 그러면 빠진 턴을 조회 응답에서 채우는 경로를 따로 만들어야 한다.
- 이 크기가 문제가 되면 보관 범위의 상한을 먼저 낮춘다. 저장 크기도 함께 준다.

### SOP 확인 카드와 선택지는 `conversationConfig` 안에 싣는다

결정일: 2026-12-03

카드는 `conversationConfig.pendingConfirmations` 에, 선택지는 `conversationConfig.pendingChoices` 에 싣는다. `ai_form_render` 의 `pendingFormToolCall` 과 같은 자리다.

- `sop_confirmation` 은 `ai_conversation` 의 하위 상태다. 화면은 같은 hydration 경로로 대화를 복원하고 카드 필드만 더 읽는다.
- 카드에 응답하면 화면은 `pendingConfirmations` 만 비우고 나머지 대화 필드는 그대로 둔다. `ai_form_render` 가 `pendingFormToolCall` 만 비우는 방식과 같다.
- 기각: 최상위에 `confirmationConfig` 를 새로 두는 안. 화면이 대기 표면마다 다른 위치를 읽어야 하고 wire 의 `nodeOutput` 중첩 규칙에 `buttonConfig` 말고 예외가 하나 더 생긴다.
- 기각: 선택지를 `buttons` 표면의 `buttonConfig` 로 보내는 안. `buttons` 는 Presentation 노드의 버튼 응답(`click_button`)만 받아 선택 대기 중 메시지를 받지 못한다.

