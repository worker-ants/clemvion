---
id: "CLE-NODE-SOP-CARD"
title: "SOP 에이전트 노드 — 확인 카드와 선택지"
type: "design"
version: 7
status: "approved"
requirements: []
basis_superseded: false
parent: "CLE-NODE-SOP"
ancestors: ["CLE-VISION", "CLE-NODE", "CLE-NODE-AI", "CLE-NODE-SOP"]
area: "CLE-NODE-AI"
content_hash: "5e68d19f21f3d3e55e5bb7f3577ef758ef68cfb8a966800452a5c0d07b461ffe"
read_as: "approved_fallback"
task: "CLE-T-9DF775"
source_paths: []
mirror_sha256: "616b184415933637b4346c8a07aa1bcd1628908d523c98acb44f35b6add62b3c"
etag: "sha256-fd1329d56c0378cf3dee3af7622ef3988eae0b4ff8bb9df8d3050e5a0d035e57"
---
## 개요

이 문서는 [SOP 에이전트 노드](CLE-NODE-SOP.md)의 하위 문서로 확인 카드와 선택지의 대기 출력, 응답 경로, 표면별 표시를 정한다. 이 문서가 맡는 요구사항은 부모 문서의 「하위 문서」 절에 있다.

카드를 띄우는 조건과 카드 응답을 처리하는 규칙은 [확인 · 실행 · 처리 넘김](../CLE-SOP/CLE-SOP-TURN-HITL.md)이 정한다. 노드가 재개 입력을 runner 입력으로 바꾸는 순서는 [실행 「턴 처리」](CLE-NODE-SOP-EXEC.md#턴-처리)에 있다.

## 확인 카드

### 대기 출력

턴 결과가 확인 대기나 승인 대기([SOP 승인 요청 「승인 대기」](../CLE-SOP/CLE-SOP-APPROVAL.md#승인-대기), 미구현)면 대기 표면 `sop_confirmation` 으로 기다린다. `meta.interactionType` 이 `sop_confirmation` 이고 카드는 `conversationConfig.pendingConfirmations` 에 싣는다. 카드를 보여 준 요청 건이 여럿이면 요청 건을 만든 순서로 모두 싣는다.

```ts
interface SopPendingConfirmation {
  caseId: string;
  actionId: string;              // 보류 action ID. 응답 formData 의 actionId
  version: number;               // 카드를 만든 승인 버전. 정수
  procedureName: string;
  actionKind: 'create' | 'update' | 'delete';
  level: 'confirm' | 'approve';
  raisedBy?: string;             // 수준을 올린 이유
  allowedDecisions?: Array<'confirm' | 'modify' | 'cancel'>; // 받는 응답. 없으면 셋 다 (미구현)
  summary: string | null;        // null 이면 요약 없음 표시
  values: Array<{
    name: string; label: string; value: unknown; source: string;
    aiGenerated: boolean;        // llm-composed · user-classified
    needsCheck: boolean;         // 의미 검증에서 떨어진 글
    editable: boolean;
  }>;
}
```

- 카드 내용은 턴 처리가 만든 보류 action 에서 옮긴다([확인 · 실행 · 처리 넘김](../CLE-SOP/CLE-SOP-TURN-HITL.md#확인-카드)). 노드는 값을 더하거나 고치지 않는다.
- `name` 은 action 입력 이름이고 `label` 은 그 입력의 표시 이름이다. 절차집이 값에 이름을 붙였으면 `value` 에는 코드값 대신 그 이름이 실린다([권한 경계와 LLM 에 넘기는 데이터 「값 이름」](../CLE-SOP/CLE-SOP-TURN-VALID-ACCESS.md#값-이름)).
- `actionId` 는 턴 처리의 보류 action ID 다. 쓰기 action 실행 키의 `pendingActionId` 와 같은 값이다([한도 · 체크포인트 · 모듈 경계](../CLE-SOP/CLE-SOP-TURN-RESIL.md#실행-키)).
- `editable` 은 출처가 `user` · `user-classified` · `llm-composed` · `default` 인 값이다. `api` · `previous-output` 값은 고칠 수 없다.
- 승인 대기에는 고객이 이미 확정한 카드를 `allowedDecisions: ["cancel"]` 로 다시 싣는다(미구현). 승인을 기다리는 요청 건이 여럿이면 먼저 확정한 것 하나만 싣는다([SOP 승인 요청 「고객에게 보이는 것」](../CLE-SOP/CLE-SOP-APPROVAL.md#고객에게-보이는-것)).
- 카드를 기다리는 동안 메시지 입력은 열려 있다. 메시지가 오면 보통 턴으로 처리한다.

### 응답

| 항목 | 값 |
| --- | --- |
| 명령 | `execution.submit_form`. WS 페이로드는 `{ executionId, formData }` 이고 `toolCallId` 는 없다([WebSocket 명령](../CLE-API/CLE-API-WS-EVENTS-COMMANDS.md)) |
| `formData` | `{ decision: 'confirm' \| 'cancel' \| 'modify', caseId, actionId, version, changes? }`. `caseId` · `actionId` · `version` 은 응답하는 카드의 값을 그대로 싣는다. `changes` 는 `modify` 일 때만 받고 `editable` 값의 `name` 과 새 값이다. 선택형 값은 값 이름으로 보내도 runner 가 값으로 바꾼다. 빈 글이나 규격에 맞지 않는 값을 보내면 카드에 있던 값을 지운다. 값마다의 처리는 [확인 카드 「카드 응답」](../CLE-SOP/CLE-SOP-TURN-HITL-CARD.md#카드-응답)이 정한다 |
| 재개 페이로드 | `{ type: 'form_submitted', formData }` |
| `output.interaction` | `{ type: 'form_submitted', data: { decision, caseId, actionId, version, changes?, via: 'sop_confirmation' }, receivedAt }`. 노드 출력 규약의 폼 제출 형태를 따른다([노드 출력 규약 — 포트 · 흐름 상태 · 에러](../CLE-NODE/CLE-NODE-OUTPUT-FLOW.md#45-interactiondata-형태)) |

- 형식은 명령 경계에서 검사한다. `decision` 이 세 값 밖이거나 `caseId` · `actionId` · `version` 이 없거나 필드 타입이 맞지 않으면(`version` 은 정수) 명령을 거부한다.
- 어느 카드에 대한 응답인지는 `formData` 의 세 키로만 정한다. 노드와 엔진은 대기 중인 카드에서 빠진 키를 채우지 않는다.
- `output.interaction.data` 에는 카드 응답 키(`decision` · `caseId` · `actionId` · `version`, `modify` 일 때 `changes`)만 옮긴다. runner 가 받은 입력과 같은 값이다. 다음 노드와 실행 기록에서 고객의 답과 고친 값을 볼 수 있고 크래시 재구동은 이 값으로 runner 입력을 다시 만든다([크래시 재구동](../CLE-SOP/CLE-SOP-TURN-RESIL.md#크래시-재구동)).
- 보류 중인 카드가 하나도 없으면 턴을 돌리지 않는다. 응답이 없으므로 `execution.ai_message` 없이 같은 대기만 새 `execution.waiting_for_input` 으로 다시 보낸다.
- 카드는 있지만 요청 건 · 보류 action · 승인 버전 가운데 하나라도 다르면 runner 가 실행하지 않고 지금 카드를 다시 보여 준다([확인 카드 「카드 응답」](../CLE-SOP/CLE-SOP-TURN-HITL-CARD.md#카드-응답)). 노드는 응답을 그대로 넘긴다.
- `allowedDecisions` 에 없는 응답이 오면 runner 가 실행하거나 값을 바꾸지 않고 카드를 다시 보여 준다(미구현). 이 필드를 모르는 화면이 보낼 수 있다. 담당자가 이미 결정한 뒤에 온 취소도 같다.
- 고객이 고른 버튼의 문구(「확정」 · 「취소」 · 「수정」)를 `ai_user` 항목으로 남긴다.

### 표면별 표시와 응답

| 표면 | 표시 | 응답 |
| --- | --- | --- |
| 편집기 실행 패널 | 마지막 응답 말풍선 아래 카드. 값 표, AI 작성 · 확인 필요 표시, 확정 · 취소 · 수정 버튼 | 수정은 `editable` 값을 그 자리에서 고치게 한다. 모두 `submit_form` |
| 웹채팅 | EIA 상태 · SSE 의 `ai_conversation` 맥락에 실린 `pendingConfirmations` 로 같은 카드 | EIA 명령 `submit_form`. `formData` 는 위와 같다 |
| Slack · Telegram · Discord | 카드 문구와 확정 · 취소 네이티브 버튼 | 어댑터가 버튼 클릭을 위 `formData` 의 `submit_form` 으로 바꾼다. 1단계에는 수정 버튼이 없다 |
| 버튼을 보낼 수 없는 채널 | 카드 문구와 「이 채널에서는 확정할 수 없습니다」 안내 | 없음. 텍스트 답은 확정이 아니다 |

- 카드에 `allowedDecisions` 가 있으면 어느 표면이든 그 배열에 있는 버튼만 보인다(미구현). 확정하면 승인을 요청한다는 안내는 확정 버튼이 있을 때만 붙인다.
- 외부 표면(EIA 상태 조회 · SSE · 알림 웹훅)에는 대기 표면을 `ai_conversation` 으로 합쳐 내보낸다. 대기 유형 등록과 합치는 규칙은 [인터랙션 타입 레지스트리](../CLE-IX/CLE-IX-TYPES.md)에 올린다.
- 채널 렌더러가 카드를 그리는 방법은 [채팅 채널 어댑터 규약](../CLE-CHAT/CLE-CHAT-ADAPTER.md)에, 위젯 화면은 [웹채팅 아키텍처](../CLE-WEBCHAT/CLE-WEBCHAT-ARCH.md)에 올린다.
- 카드 문구의 문체는 표면마다 다르다. 웹채팅 위젯과 채팅 채널의 카드 문구는 고객에게 보이므로 합쇼체다. 편집기 실행 패널이 그리는 카드의 안내 문장은 화면 문구 규칙([다국어와 화면 문구 「규칙」](../CLE-UI/CLE-UI-I18N.md#규칙) 7)의 해요체다. 버튼 이름(확정 · 취소 · 수정 · 변경 내용 보내기 · 돌아가기)은 편집기도 위젯과 같은 문구를 쓴다. 노드가 만든 요약과 값은 어느 표면에서도 바꾸지 않는다.

## 선택지

턴 결과가 선택 대기면 `ai_conversation` 으로 기다리고 선택지를 `conversationConfig.pendingChoices` 에 싣는다. 확인 카드와 함께 뜨면 표면은 `sop_confirmation` 이다. 카드 응답은 `submit_form`, 고르기는 `submit_message` 로 온다. 턴은 먼저 온 입력으로 한 번 돌고 다음 대기는 그 결과로 정한다.

```ts
interface SopPendingChoice {
  caseId: string;
  options: Array<{ procedureId: string; label: string }>;
}
```

- 편집기 · 웹채팅 · 버튼을 지원하는 채널은 선택지를 버튼으로 보인다. 버튼을 누르면 그 문구를 보통 메시지로 보낸다.
- 노드는 메시지 원문의 앞뒤 공백을 지운 값이 보여 준 선택지 문구 하나와 같으면 `{ kind: 'choice', caseId, procedureId }` 로 넘긴다. 같은 문구가 두 요청 건에 있으면 바꾸지 않고 메시지로 넘긴다.
- 문구가 다르면 메시지로 넘긴다. runner 가 보여 준 후보 안에서만 분류한다([절차 후보와 선택](../CLE-SOP/CLE-SOP-TURN-CASE-SELECT.md#선택지와-답)).
- 버튼이 없는 채널에서도 고객이 문구를 그대로 쓰면 같은 길로 간다.

## 미결 사항

- **버튼을 보낼 수 없는 채널**: 텍스트 답은 확정이 아니다([확인 카드](../CLE-SOP/CLE-SOP-TURN-HITL-CARD.md#카드-응답)). 그런 채널에서는 상태를 바꾸는 절차를 끝낼 수 없다. 저장할 때 경고할지 정한다.
- **채팅 채널의 수정 응답**: 1단계 채팅 채널 카드에는 수정 버튼이 없다. 값을 고치는 네이티브 폼을 쓸지 정한다.
- **위젯 안의 말투 섞임**: 웹채팅 위젯 · 채팅 채널의 카드 문구는 합쇼체로 정해져 있다(2026-12-03 결정, [다국어와 화면 문구 「규칙」](../CLE-UI/CLE-UI-I18N.md#규칙) 7). 위젯 화면 틀은 해요체라 위젯 안에서는 두 말투가 함께 보인다([다국어와 화면 문구 「적용 범위」](../CLE-UI/CLE-UI-I18N.md#적용-범위)). 2026-12-12 결정은 편집기 카드만 다뤘다. 이 조합을 그대로 둘지는 사람이 정한다.

## 구현 위치

- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-prompts.ts` 턴 결과의 카드 · 선택지를 대기 출력(`pendingConfirmations` · `pendingChoices`)으로 바꾼다. 대기 표면 `SOP_CONFIRMATION_INTERACTION_TYPE`, 보류 카드 판정 `hasPendingConfirmation`, 선택지 문구 일치 `matchChoice`, 턴을 돌리지 않은 재대기 표시 `SOP_TURN_SKIPPED_FIELD`
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent-card-response.ts` 카드 응답 `formData` 의 형식 검증 `checkSopCardResponse`
- `codebase/backend/src/nodes/ai/sop-agent/sop-agent.handler.ts` 재개 입력 변환 `toTurnInput`, 누른 버튼 문구 `CONFIRMATION_LABELS`
- `codebase/backend/src/modules/execution-engine/utils/sop-agent-engine.ts` 대기 저장 출력에 카드 · 선택지를 싣는 `withSopConversationPrompts`, 재개 때 되돌려 넣는 `restoreSopPendingPrompts`, 턴을 돌리지 않은 재대기 판정 `sopTurnSkipped`
- `codebase/backend/src/modules/execution-engine/waiting-surface-guard.ts` · `codebase/backend/src/modules/execution-engine/park-entry-dispatch.ts` · `codebase/backend/src/modules/execution-engine/resume-turn-dispatch.ts` `sop_confirmation` 을 `ai_conversation` 표면으로 다룬다
- `codebase/backend/src/modules/external-interaction/external-interaction-type.ts` 외부 경로의 `ai_conversation` 합치기
- `codebase/backend/src/modules/chat-channel/shared/sop-card.ts` 채널 카드 · 선택지 버튼과 버튼 콜백(`sc:` · `sp:`), 버튼을 보낼 수 없는 채널의 안내
- `codebase/backend/src/modules/chat-channel/shared/language-hint-defaults.ts` 카드 고정 문구, `codebase/backend/src/modules/chat-channel/providers/*/*-message.renderer.ts` 채널별 렌더링
- `codebase/frontend/src/lib/conversation/sop-prompts.ts` 카드 · 선택지 읽기와 카드 응답 `formData`
- `codebase/frontend/src/components/editor/run-results/sop-pending-prompts.tsx` 편집기 카드와 선택지 버튼, `codebase/frontend/src/lib/stores/execution-store.ts` 카드 응답 뒤 카드만 내리는 `resumeFromSopConfirmation`
- `codebase/frontend/src/lib/i18n/dict/ko/editor.ts` · `codebase/frontend/src/lib/i18n/dict/en/editor.ts` 편집기 카드 문구 `sopCard`
- `codebase/channel-web-chat/src/lib/sop-prompts.ts` 카드 · 선택지 읽기와 카드 응답 `formData`, `codebase/channel-web-chat/src/widget/use-eia-session.ts` 카드 응답 `respondToSopCard`
- `codebase/channel-web-chat/src/widget/components/sop-card.tsx` 위젯 카드, `codebase/channel-web-chat/src/lib/i18n/catalog.ts` 카드 문구 `sop.*`

## Rationale

### 확인 카드는 새 대기 표면으로 둔다

결정일: 2026-12-03

확인 카드 대기를 `ai_conversation` 의 하위 상태 `sop_confirmation` 으로 둔다. AI 에이전트의 폼 렌더(`ai_form_render`)와 같은 방식이다.

- 카드 응답은 메시지와 다른 명령(`submit_form`)으로 온다. 대기 표면이 달라야 명령 허용 판정과 채널 렌더러가 카드를 알아본다.
- 외부 표면에서는 `ai_conversation` 으로 합치므로 웹채팅과 EIA 의 표면 값은 늘지 않는다.
- 기각: Presentation 노드의 버튼 응답(`click_button`). 버튼 정의와 대기 유형 `buttons` 가 노드 설정에 묶여 있고 카드의 요청 건 · 보류 action · 버전 키를 실을 자리가 없다.
- 기각: 새 명령을 만드는 안. EIA · 채널 · 웹채팅 세 곳에 명령 경로를 새로 열어야 한다.

### 카드 응답은 formData 에 카드 키를 모두 싣는다

결정일: 2026-12-03

확인 카드 응답의 `formData` 에 요청 건 ID · 보류 action ID · 승인 버전을 모두 싣는다.

- `execution.submit_form` 의 WS 페이로드에는 `toolCallId` 가 없다. 2026-06-10 에 없앴다([WebSocket 명령](../CLE-API/CLE-API-WS-EVENTS-COMMANDS.md)). 카드를 가리킬 자리는 `formData` 뿐이다.
- 카드가 여럿 떠 있으면 대기 중인 카드만 보고 어느 카드인지 정할 수 없다. 옛 카드의 응답이 새 카드에 적용되면 고객이 보지 않은 값으로 실행한다.
- 기각: `toolCallId` 에 `actionId` 를 싣는 안. WS 명령 계약에 없는 필드라 다시 들여야 하고 EIA · 채널 경로도 따라 바꿔야 한다.
- 기각: 서버가 대기 중인 카드에서 빠진 키를 채우는 안. 위 둘째 이유로 받지 않는다.

### 선택지는 문구 일치로 구조화된 응답을 만든다

결정일: 2026-12-03

선택지 버튼은 문구를 보통 메시지로 보낸다. 노드가 보여 준 문구와 똑같으면 구조화된 고르기 응답으로 바꾼다.

- 선택 대기는 입력 대기라서 표면이 `ai_conversation` 그대로다. 새 명령이나 표면이 필요 없다.
- 버튼을 누르면 문구가 정확히 같으므로 LLM 분류 없이 고른 절차가 정해진다.
- 기각: 선택지에도 `submit_form` 을 쓰는 안. 이 노드에서 `submit_form` 의 `formData` 는 확인 카드의 키와 확정 · 취소 · 수정이라는 재개 뜻을 싣는다. 선택지 응답까지 실으면 같은 명령의 뜻이 둘이 되고 버튼이 없는 채널의 텍스트 답과도 길이 갈린다.
- 기각: 버튼 문구도 늘 LLM 으로 분류하는 안. 답이 정해진 입력에 LLM 호출을 쓴다.

### 카드와 선택지가 함께 있는 대기

결정일: 2026-12-11

- 한 턴에 카드와 선택지가 함께 생길 수 있다. 대기 표면은 하나만 고를 수 있어 카드를 잃지 않도록 `sop_confirmation` 을 고른다. 선택지를 빼면 고객이 고를 수 없어 함께 싣는다(NERV Task `CLE-T-1P8H31`).
- 재개 스냅샷의 `output.interaction.data` 를 카드 응답 키로 좁혀 클라이언트가 보낸 다른 키가 다음 노드 입력과 실행 기록으로 흘러가지 않게 한다. 크래시 재구동이 만드는 runner 입력과도 같은 값이 남는다.

### 턴을 돌리지 않은 카드 응답은 응답 이벤트 없이 대기만 다시 보낸다

결정일: 2026-12-13

보류 중인 카드가 하나도 없는 카드 응답에는 `execution.ai_message` 를 보내지 않고 같은 대기의 `execution.waiting_for_input` 만 새로 보낸다(NERV Task `CLE-T-TK1TMJ`).

- 턴을 돌리지 않았으므로 새 응답이 없다. `execution.ai_message` 는 응답이 있는 턴마다 한 번 보내는 이벤트다([AI 응답 이벤트](../CLE-API/CLE-API-WS-EVENTS-AITURN.md#41-ai-응답-이벤트-executionai_message)).
- 웹채팅 위젯은 응답한 카드의 버튼을 다음 `execution.waiting_for_input` 까지 끈다([SOP 확인 카드와 선택지](../CLE-WEBCHAT/CLE-WEBCHAT-ARCH.md#sop-확인-카드와-선택지)). 같은 대기라도 새로 보내야 위젯이 대기 표면을 다시 그린다.
- 기각: 직전 응답 문장을 `execution.ai_message` 로 다시 보내는 안. 고치기 전의 동작이다. 채팅 채널에 같은 본문이 두 번 나간다.
- 기각: 대기 이벤트도 보내지 않는 안. 위 둘째 이유로 받지 않는다. 위젯은 시간이 지나도 버튼을 다시 켜지 않으므로 응답한 카드가 꺼진 채 남는다.

### 편집기 카드의 안내 문장은 해요체로 쓴다

결정일: 2026-12-12

웹채팅 위젯과 채팅 채널의 카드 문구는 합쇼체로 두고 편집기 실행 패널이 그리는 카드의 안내 문장은 해요체로 쓴다. 버튼 이름은 편집기도 위젯과 같은 문구를 쓴다. 사람이 정했고 반영 작업은 NERV Task `CLE-T-NVSCA6` 이다.

- 편집기 실행 패널을 보는 사람은 워크플로우를 시험하는 워크스페이스 사용자다. 카드를 합쇼체로 둔 근거는 문구를 받는 사람이 워크스페이스의 고객이라는 것이었다([다국어와 화면 문구](../CLE-UI/CLE-UI-I18N.md#sop-확인-카드-문구를-규칙-7-밖에-두는-이유)). 편집기에는 이 근거가 맞지 않는다.
- 같은 패널의 다른 화면 문구는 해요체다. 카드만 합쇼체면 한 패널 안에서 말투가 갈린다.
- 버튼 이름은 명사라 문체가 드러나지 않는다. 위젯과 같은 이름을 쓰면 시험하는 사람이 고객이 누를 버튼을 그대로 본다. 노드가 만든 요약과 값도 표면마다 바꾸지 않는다.
- 대가: 편집기 카드의 안내 문장은 고객이 보는 카드의 문장과 다르다.
- 기각: 편집기 카드도 합쇼체로 쓰는 안(2026-12-03 에 정한 방식). 위 첫째 · 둘째 이유로 받지 않는다.

